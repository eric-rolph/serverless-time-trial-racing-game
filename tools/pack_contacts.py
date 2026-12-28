"""Build only the collision banks from the approved edits and prepared impact takes."""

import argparse
import hashlib
import json
import math
from pathlib import Path
import subprocess
import tempfile
import wave


# The first four banks cover the core impacts, at least one sustained rub
# per material and falling debris on small devices. Do not include raw takes.
BANKS = {
    "strike": ("s_armco_1", "s_armco_2", "s_concrete_1", "s_concrete_2",
               "s_tyrestack_1", "s_tyrestack_2", "s_sidepod_1", "s_sidepod_3",
               "s_punt_2", "s_touch_1", "s_touch_2", "s_touch_3"),
    "duel": (*[f"kiss_{n}" for n in range(1, 9)], *[f"tangle_{n}" for n in range(1, 5)]),
    "rub": ("rail_loop_1", "wall_loop_1", "panel_loop_1", "rail_3", "wall_3", "panel_1"),
    "pieces": ("s_wheelbounce_1", "s_wheelbounce_2", "s_shard_1", "s_shard_2", "s_bolts_1", "s_bolts_2"),
    "rough": ("rail_loop_2", "wall_loop_2", "panel_loop_2"),
    "steel": ("rail_1", "rail_2", "rail_4", "rail_5"),
    "wall": ("wall_1", "wall_2", "wall_4", "wall_5"),
    "body": ("panel_2", "panel_3", "panel_4"),
}
RATE = 48000
STRIDE = 6  # two 24-bit PCM channels
GAP = 1536
GUARD = 2400
FFMPEG = ["ffmpeg", "-nostdin", "-v", "error", "-threads", "1", "-filter_threads", "1"]
RAW = ["-f", "s24le", "-ar", str(RATE), "-ac", "2"]


def verify(path, checksum):
    if hashlib.sha256(path.read_bytes()).hexdigest() != checksum:
        raise ValueError(f"Checksum mismatch for {path.name}")


def decode(path):
    return subprocess.check_output([*FFMPEG, "-i", str(path), *RAW, "-"])


def rolling_steel(raw, start_ms, end_ms, cross_ms, stagger_ms=0):
    """Splice the steady run between squeals. Times are on the approved loop."""
    def at(ms):
        return (ms * RATE // 1000) * STRIDE

    start, end, width = map(at, (start_ms, end_ms, cross_ms))
    bed = raw[start:end] if end > start else raw[start:] + raw[:end]
    if len(bed) <= 2 * width:
        raise ValueError("Not enough continuous rail contact")
    joined = bytearray(bed[width:-width])
    for i in range(0, width, STRIDE):
        phase = i / (width - STRIDE) * math.pi / 2
        for channel in (0, 3):
            head = i + channel
            tail = len(bed) - width + head
            a = int.from_bytes(bed[tail:tail+3], "little", signed=True)
            b = int.from_bytes(bed[head:head+3], "little", signed=True)
            value = round(a * math.cos(phase) + b * math.sin(phase))
            joined.extend(value.to_bytes(3, "little", signed=True))
    if stagger_ms:
        # The short rough take has a pronounced pulse. Overlap two passes
        # through that same strip so its swells fall in different places.
        original = bytes(joined)
        for i in range(0, len(original), 3):
            j = (i + at(stagger_ms)) % len(original)
            a = int.from_bytes(original[i:i+3], "little", signed=True)
            b = int.from_bytes(original[j:j+3], "little", signed=True)
            value = round((a + .88 * b) * .75)
            joined[i:i+3] = value.to_bytes(3, "little", signed=True)
    return joined


def read_sources(contacts, prepared):
    index = json.loads((contacts / "index.json").read_text("utf8"))
    banks = json.loads((prepared / "impact/index.json").read_text("utf8"))
    audit = json.loads((prepared / "impact-audit.json").read_text("utf8"))
    hashes = {row["name"]: row["sha256"] for row in audit if row["group"] == "impact"}
    wanted = {clip for group in BANKS.values() for clip in group}
    edits = wanted - {name for name in wanted if name.startswith("s_")}
    if (len(edits) != 32 or set(index["items"]) != edits or index["channels"] != 2
            or index["samplerate"] != RATE or banks["samplerate"] != RATE):
        raise ValueError("Unexpected contact edit set or format")
    output = {}
    for name, item in index["items"].items():
        path = contacts / (name + ".wav")
        verify(path, item["sha256"])
        with wave.open(str(path), "rb") as wav:
            if ((wav.getframerate(), wav.getnchannels(), wav.getsampwidth()) != (RATE, 2, 3)
                    or wav.getnframes() != item["frames"] or item["loop"] != ("_loop_" in name)):
                raise ValueError(f"Invalid edit {name}")
            output[name] = wav.readframes(wav.getnframes())

    for key in sorted({name.rsplit("_", 1)[0] for name in wanted - edits}):
        bank = banks["banks"][key]
        path = prepared / "impact" / (key + ".mp3")
        verify(path, hashes[key])
        raw = decode(path)
        if len(raw) != bank["frames"] * STRIDE:
            raise ValueError(f"Unexpected decoded length of {key}")
        for clip, (start, frames) in zip(bank["ids"], bank["takes"], strict=True):
            if clip in wanted and clip.startswith(key + "_"):
                output[clip] = raw[start * STRIDE:(start + frames) * STRIDE]
    if set(output) != wanted or len(wanted) != sum(map(len, BANKS.values())):
        raise ValueError("Missing or duplicate recording")
    # A bell at the start of the first edit and the hitch in the middle
    # of the second belong to initial contact. Leave those accents to the
    # onset clips so they do not ring at fixed intervals on a long slide.
    output["rail_loop_1"] = rolling_steel(output["rail_loop_1"], 490, 2660, 190)
    output["rail_loop_2"] = rolling_steel(output["rail_loop_2"], 1800, 530, 170, 477)
    return output


def pack(output, sources):
    root = output / "contacts"
    root.mkdir(parents=True, exist_ok=True)
    catalog = ["// Generated by tools/pack_contacts.py. Start and length in 48 kHz stereo frames.",
               "export const CONTACTS = {"]
    for key, names in BANKS.items():
        samples = bytearray()
        clips = []
        for name in names:
            raw = sources[name]
            if samples:
                samples.extend(bytes(GAP * STRIDE))
            # Wrap the already crossfaded edits on both sides of the loop.
            # This keeps MP3 and resampling fringes outside the playing range.
            guard = GUARD * STRIDE if "_loop_" in name else 0
            if guard:
                samples.extend(raw[-guard:])
            clips.append(f"    {name}: [{len(samples) // STRIDE}, {len(raw) // STRIDE}],")
            samples.extend(raw)
            samples.extend(raw[:guard])
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / (key + ".mp3")
            subprocess.run([*FFMPEG, *RAW, "-i", "-", "-map_metadata", "-1", "-id3v2_version", "0",
                            "-codec:a", "libmp3lame", "-b:a", "224k", str(path)], input=samples, check=True)
            if len(decode(path)) != len(samples):
                raise ValueError(f"Unexpected gapless duration of {key}")
            data = path.read_bytes()
        (root / (key + ".mp3")).write_bytes(data)
        catalog.extend([f"  {key}: {{ bytes: {len(data)}, frames: {len(samples) // STRIDE}, clips: {{",
                        *clips, "  } },"])
    (output / "js").mkdir(exist_ok=True)
    (output / "js/contact-catalog.js").write_text("\n".join([*catalog, "};", ""]), "utf8", newline="\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("contacts", type=Path, help="approved Contacts folder with index.json")
    parser.add_argument("prepared", type=Path, help="prepared collection containing impact/ and impact-audit.json")
    parser.add_argument("--output", type=Path, default=Path(__file__).resolve().parents[1] / "worker/public")
    args = parser.parse_args()
    pack(args.output, read_sources(args.contacts, args.prepared))
