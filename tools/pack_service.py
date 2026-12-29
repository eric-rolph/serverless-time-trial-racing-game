"""Pack the reviewed pit events from the prepared impact banks.

Run with Python 3.10+, numpy, soundfile and FFmpeg with libmp3lame.
By default reuse the public preview banks. An optional original prepared
directory must contain impact/index.json and impact-audit.json.
"""

import argparse
import io
import json
from pathlib import Path
import subprocess
import tempfile

import numpy as np
import soundfile as sf

from pack_contacts import FFMPEG, GAP, RATE, verify


# Duration and four source-relative starts in ms. Isolate the socket,
# latch or tool attack. The existing motor and chassis carry the decay.
TRANSIENTS = {
    "gunoff": (105, (7, 7, 59, 66)),
    "gunon": (101, (7, 9, 7, 34)),
    "wheeloff": (71, (15, 25, 5, 33)),
    "wheelon": (57, (85, 24, 23, 5)),
    "socket": (51, (0, 5, 6, 6)),
    "noseoff": (52, (9, 40, 7, 97)),
    "noseon": (67, (49, 53, 38, 72)),
    "torque": (51, (5, 11, 9, 9)),
    "ratchet": (55, (15, 42, 47, 75)),
    "jackup": (59, (98, 4, 42, 5)),
    "rearjack": (57, (72, 54, 65, 72)),
    "jackdrop": (67, (30, 23, 14, 6)),
    "pitstep": (54, (14, 6, 7, 9)),
    "airout": (54, (7, 8, 6, 8)),
}
CUTS = {
    f"s_{family}_{i}": (start * 48, length * 48)
    for family, (length, starts) in TRANSIENTS.items()
    for i, start in enumerate(starts, 1)
}


def mono_rms(audio):
    return np.sqrt(np.mean(audio.mean(axis=1) ** 2))


def inputs(prepared, library):
    if prepared:
        index = json.loads((prepared / "impact/index.json").read_text("utf8"))
        audit = json.loads((prepared / "impact-audit.json").read_text("utf8"))
        hashes = {row["name"]: row["sha256"] for row in audit if row["group"] == "impact"}
        if index["samplerate"] != RATE:
            raise ValueError("Unexpected source sample rate")
        return prepared / "impact", index["banks"], hashes

    catalog = json.loads((library / "catalog.json").read_text("utf8"))
    banks = {}
    for row in catalog:
        if row["id"] not in CUTS:
            continue
        key = row["bank"]
        if row["group"] != "Pit" or row["kind"] != "Shots" or row["id"].rsplit("_", 1)[0] != key:
            raise ValueError(f"Unexpected service source {key}")
        entry = banks.setdefault(key, {"ids": [], "takes": [], "bytes": row["bytes"]})
        entry["ids"].append(row["id"])
        entry["takes"].append((row["start"], row["frames"]))
    return library / "banks", banks, None


def source_cuts(prepared, library):
    root, banks, hashes = inputs(prepared, library)
    result = {}
    for key in sorted({name.rsplit("_", 1)[0] for name in CUTS}):
        entry = banks[key]
        path = root / (key + ".mp3")
        if hashes is not None:
            verify(path, hashes[key])
        elif path.stat().st_size != entry["bytes"]:
            raise ValueError(f"Wrong size for {key}")
        source, rate = sf.read(path, always_2d=True)
        if rate != RATE or source.shape != (entry.get("frames", len(source)), 2):
            raise ValueError(f"Unexpected decoded length or format for {key}")
        for name, (at, frames) in zip(entry["ids"], entry["takes"], strict=True):
            if name not in CUTS:
                continue
            start, length = CUTS[name]
            if (at < 0 or at + frames > len(source) or start + length > frames
                    or not name.startswith(key + "_") or name in result):
                raise ValueError(f"Invalid take {name}")
            clip = source[at + start:at + start + length].copy()
            clip[:72] *= np.sin(np.linspace(0, np.pi / 2, 72)[:, None]) ** 2
            clip[-480:] *= np.cos(np.linspace(0, np.pi / 2, 480)[:, None]) ** 2
            if not np.isfinite(clip).all() or mono_rms(clip) < 1e-5:
                raise ValueError(f"Silent or invalid take {name}")
            clip *= min(.74 / np.max(abs(clip)), .145 / mono_rms(clip))
            result[name] = clip
    if result.keys() != CUTS.keys():
        raise ValueError(f"Missing clips {CUTS.keys() - result.keys()}")
    return result


def encode(bank, offsets, *, bitrate="192k"):
    with tempfile.TemporaryDirectory() as folder:
        target = Path(folder) / "service.mp3"
        subprocess.run([*FFMPEG, "-f", "f32le", "-ar", str(RATE), "-ac", str(bank.shape[1]), "-i", "-",
                        "-map_metadata", "-1", "-c:a", "libmp3lame", "-b:a", bitrate,
                        "-id3v2_version", "0", "-write_xing", "1", "-threads", "1", str(target)],
                       input=bank.astype("<f4").tobytes(), check=True)
        audio, rate = sf.read(target, always_2d=True)
        if (audio.shape != bank.shape or rate != RATE or not np.isfinite(audio).all()
                or np.max(abs(audio)) >= .96):
            raise ValueError("Check gapless length and decoded peak")
        for name, (start, frames) in offsets.items():
            end = start + frames
            ratio = mono_rms(audio[start:end]) / mono_rms(bank[start:end])
            if not 10 ** (-1.8 / 20) < ratio < 10 ** (1.8 / 20):
                raise ValueError(f"Mono level changed by at least 1.8 dB in {name}")
            if np.max(abs(audio[end + 480:end + GAP - 480])) >= 10 ** (-62 / 20):
                raise ValueError(f"Leakage in the guard after {name}")
        return target.read_bytes()


def verify_attacks(data, offsets):
    # This is specific to mechanical events. Speech and longer effects
    # can use the shared encoder without meeting tool onset constraints.
    audio, _ = sf.read(io.BytesIO(data), always_2d=True)
    for name, (start, frames) in offsets.items():
        mono = audio[start:start + frames].mean(axis=1)
        power = np.convolve(mono ** 2, np.ones(96) / 96, mode="valid")
        peak = np.argmax(power)
        onset = np.flatnonzero(power >= power[peak] * .16 ** 2)[0]
        if onset > RATE * .008 or peak + 96 > frames - 480:
            raise ValueError(f"Late attack or clipped peak in {name}")


def pack(prepared, public):
    sources = source_cuts(prepared, Path(__file__).resolve().parents[1] / "worker/public/listen")
    pad = np.zeros((GAP, 2))
    chunks, offsets, at = [pad], {}, GAP
    for name in CUTS:
        clip = sources[name]
        offsets[name] = (at, len(clip))
        chunks.extend([clip, pad])
        at += len(clip) + GAP
    bank = np.concatenate(chunks)
    data = encode(bank, offsets)
    verify_attacks(data, offsets)
    if len(bank) * 2 * 4 > 2 * 1024 * 1024 or len(data) > 144 * 1024:
        raise ValueError(f"Check budgets for {len(bank)} frames and {len(data)} bytes")
    lines = [
        "// Generated by tools/pack_service.py. Positions and lengths are 48 kHz frames.",
        "export const SERVICE = {",
        f"  service: {{ bytes: {len(data)}, frames: {len(bank)}, clips: {{",
        *(f"    {name}: [{start}, {frames}]," for name, (start, frames) in offsets.items()),
        "  } },", "};", "",
    ]
    (public / "pit").mkdir(exist_ok=True, parents=True)
    (public / "js").mkdir(exist_ok=True, parents=True)
    (public / "pit/service.mp3").write_bytes(data)
    (public / "js/service-catalog.js").write_text("\n".join(lines), encoding="utf8", newline="\n")
    print(f"{len(offsets)} cuts, {len(bank)} frames, {len(data)} bytes")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("prepared", nargs="?", type=Path)
    parser.add_argument("--public", type=Path, default=Path(__file__).resolve().parents[1] / "worker/public")
    args = parser.parse_args()
    pack(args.prepared, args.public)
