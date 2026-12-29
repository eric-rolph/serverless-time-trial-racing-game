"""Build the optional sound library from Apex's prepared banks and coverage audit."""
import argparse
import csv
import json
import re
import shutil
from pathlib import Path

PUBLIC = Path(__file__).resolve().parents[1] / "worker" / "public"


def routes():
    result = {}
    for group in ("radio", "field", "contact", "surface", "service", "event", "advice"):
        body = (PUBLIC / "js" / f"{group}-catalog.js").read_text(encoding="utf8")
        for name, entries in re.findall(r"(\w+): \{ bytes: \d+, frames: \d+, (?:channels: 1, )?clips: \{(.*?)\n  \} \}", body, re.S):
            for key, start, length in re.findall(r"(\w+): \[(\d+), (\d+)\]", entries):
                if key in result:
                    raise ValueError(f"Duplicate ID {key}")
                result[key] = (group, name, int(start), int(length))
    return result


def pack(prepared, audit):
    with audit.open(encoding="utf-8-sig", newline="") as f:
        labels = list(csv.DictReader(f))
    info = {r["Catalog ID"]: r for r in labels}
    if len(info) != 1257 or len(info) != len(labels):
        raise ValueError("Expected all 1,257 distinct IDs")
    release = routes()
    dest = PUBLIC / "listen"
    (dest / "banks").mkdir(parents=True, exist_ok=True)
    catalog, sources = [], {}
    for folder in ("voice", "impact", "bed"):
        root = prepared / folder
        data = json.loads((root / "index.json").read_text(encoding="utf8"))
        if data["samplerate"] != 48000:
            raise ValueError(folder)
        for bank, part in data["banks"].items():
            if not re.fullmatch("[a-z0-9_]+", bank) or bank in sources:
                raise ValueError(bank)
            source = root / f"{bank}.mp3"
            size = source.stat().st_size
            if size != part["bytes"] or size > 700000:
                raise ValueError(source)
            sources[bank] = source
            if folder == "voice":
                cuts = list(part["clips"].values())
                lines = [part["lines"][k] for k in part["clips"]]
            elif folder == "bed":
                guard = part["guard"]
                cuts = [(guard, part["frames"] - 2 * guard)]
            else:
                cuts = part["takes"]
            for i, (key, (start, length)) in enumerate(zip(part["ids"], cuts, strict=True)):
                if start < 0 or length <= 0 or start + length > part["frames"]:
                    raise ValueError(key)
                row = info.pop(key)
                if row["System"] and row["System"] != release.get(key, [""])[0]:
                    raise ValueError(f"Missing gameplay route for {key}")
                group, used, at, frames = release.get(key, ("", "", "", ""))
                catalog.append(dict(id=key, title=row["Title"], kind=row["Type"], group=row["Group"],
                                    family=row["Family"], cue=row["Cue"], variant=row["Variant"],
                                    text=lines[i] if folder == "voice" else "",
                                    route=group, raceBank=used, raceStart=at, raceFrames=frames,
                                    bank=bank, start=start, frames=length, bytes=size))
    if info or len(sources) != 406:
        raise ValueError("Incomplete bank inventory")
    catalog.sort(key=lambda r: (not r["route"], r["group"], r["family"], r["id"]))
    for source in sources.values():
        shutil.copyfile(source, dest / "banks" / source.name)
    (dest / "catalog.json").write_text(json.dumps(catalog, separators=(",", ":"), ensure_ascii=False), encoding="utf8")
    with (dest / "coverage.csv").open("w", encoding="utf-8-sig", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=list(catalog[0]), lineterminator="\n")
        writer.writeheader()
        for item in catalog:
            writer.writerow({k: "'" + v if isinstance(v, str) and v.lstrip().startswith(("=", "+", "-", "@")) else v
                             for k, v in item.items()})
    print(len(catalog), "previews,", len(sources), "banks,", sum(bool(r["route"]) for r in catalog), "direct IDs")


if __name__ == "__main__":
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("prepared", type=Path)
    args.add_argument("audit", type=Path)
    opt = args.parse_args()
    pack(opt.prepared, opt.audit)
