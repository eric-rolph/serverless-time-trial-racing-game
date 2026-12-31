"""Make blind pairs from two sound-audition runs and the credited previews.

Usage: python tools/sound-pairs.py <candidate> <baseline> <source tree> <new folder> [--onboard | --cockpit]
Run in the shared queue. Requires ffmpeg, numpy and pyloudnorm. No downloads.
Keep the key and credit sheet outside the audition folder until scoring.
"""
import hashlib
import json
from pathlib import Path
import re
import secrets
import subprocess
import sys
import wave

import numpy as np
import pyloudnorm

candidate, baseline, sources, dest = map(Path, sys.argv[1:5])
onboard = sys.argv[5:] == ["--onboard"]
sheet = Path(__file__).resolve().parents[1] / "docs/SOUND-SOURCES.md"
credits = sheet.read_text(encoding="utf8")
masters = dict(re.findall(r"/sounds/(\d+)/\).*?([0-9a-f]{64})", credits))
masters.update(re.findall(r"\[([\w.-]+\.(?:ogg|webm))\]\(\S+\) `([0-9a-f]{64})`", credits))
meter = pyloudnorm.Meter(48000, block_size=.26)
selection = [
    ("accel", "power", 0, 6),
    ("wear", "rubber", 0, 9),
    ("skid", "rubber", 9, 6),
    ("storm", "rain", 9, 9),
    ("trackside", "crowd", 0, 8),
    ("spectators", "terrace", 0, 8),
    ("load", "mix", 0, 6),
    ("switches", "switches", 0, 7.6),
    ("camera", "cameras", 0, 6),
    ("offtrack", "surfaces", 11.5, 4.6),
    ("paving", "surfaces", 19.55, 3.45),
    ("onset", "onset", 0, 5),
    ("night", "night", 0, 6),
    # Candidate scene, offset, span, recording id, original offset in seconds.
    ("R1", "power", .1, 5.55, 185152, 15.2),
    ("R2", "rubber", 10.6, 1.34, 71738, 8.12),
    ("R3", "surfaces", 12.69, 1.06, 251662, 11.13),
    ("R4", "rain", 3, 2.9, 535868, 5.39),
    ("R5", "terrace", 3.48, 4.48, 528799, 2.65),
    ("R6", "crowd", 1.12, 4.42, 400130, 3.01),
    ("R7", "switches", 4.76, .4, 328103, 0),
]


if onboard:
    selection = [(name, name, 0, 6) for name in ("bend", "coast", "braking", "barrier", "traffic", "shifts")] + [
        row for row in selection if row[0] in {"skid", "accel", "load", "R1", "R2"}
    ]
    # Keep old audition directories usable. A wall comparison requires
    # one identical, independently reproduced kernel trace on both sides.
    if any((root / "wetwall.wav").exists() for root in (candidate, baseline)):
        trace = "wetwall-trace.json"
        if (candidate / trace).read_bytes() != (baseline / trace).read_bytes():
            raise ValueError("Wet impact inputs differ")
        selection.append(("wetwall", "wetwall", 0, 6))


if sys.argv[5:] == ["--cockpit"]:
    trace = "launch-trace.json"
    if (candidate / trace).read_bytes() != (baseline / trace).read_bytes():
        raise ValueError("Practice launch inputs differ")
    clio = "clio-240p.webm"
    selection = [
        ("idle", "launch", .5, 3.4),
        ("start", "launch", 3.15, 4.45),
        ("pull", "launch", 6.45, 4.10),
        ("lift", "launch", 9.45, 2.55),
        ("high", "power", .1, 5.8),
        ("drive", "launch", 0, 12),
        ("R1", "launch", .65, 2.4, clio, 15),
        ("R2", "launch", .65, 2.4, 185152, 12.95),
        ("R3", "launch", 4, 5.5, 669622, 1.8),
        ("R4", "launch", 6.7, 3.2, "Regera_Goodwood_2018.ogg", 1.7),
        ("R5", "launch", 9.45, 2.55, clio, 183.5),
        ("R6", "launch", 6.85, 3.84, clio, 343.06),
        ("R7", "launch", 5.9, 4.70, 193679, 12.1),
    ]


def load(path, offset, seconds):
    data = subprocess.check_output([
        "ffmpeg", "-v", "error", "-threads", "1", "-ss", str(offset), "-i", str(path),
        "-t", str(seconds), "-ar", "48000", "-ac", "2", "-f", "f32le", "-"
    ])
    x = np.frombuffer(data, "<f4").astype(float).reshape(-1, 2)
    if len(x) < 48000 * seconds - 48 or np.max(abs(x)) == 0:
        raise ValueError(f"Silent or truncated input: {path}")
    return x


def field(number):
    if isinstance(number, str):
        path = next(sources.rglob(number))
    else:
        path = next(p for p in sources.rglob("*.mp3") if re.match(rf"(fs-)?{number}([_.])", p.name))
    if hashlib.sha256(path.read_bytes()).hexdigest() != masters[str(number)]:
        raise ValueError(f"Unexpected file for {number}")
    return path


def pair(name, scene, offset, seconds, ref=None, start=0):
    filename = scene + ".wav"
    a = load(candidate / filename, offset, seconds)
    b = load(field(ref), start, seconds) if ref else load(baseline / filename, offset, seconds)
    n = min(len(a), len(b))
    order = secrets.randbelow(2)
    sounds = [a[:n], b[:n]][::1-2*order]
    target = [x * 10**((-21-meter.integrated_loudness(x))/20) for x in sounds]
    # One common attenuation preserves the loudness match through high peaks.
    trim = max(1, max(np.max(abs(x)) for x in target)/.889)
    if not np.isfinite(trim):
        raise ValueError(f"Unmeasurable loudness for {name}")
    for side, x in zip("AB", target):
        with wave.open(str(dest / (name+side+".wav")), "wb") as out:
            out.setparams((2, 2, 48000, len(x), "NONE", "NONE"))
            out.writeframes(np.rint(x/trim*32767).astype("<i2").tobytes())
    return "AB"[order]


dest.mkdir(parents=True, exist_ok=False)
key = {args[0]: pair(*args) for args in selection}
dest.with_name(dest.name+"-key.json").write_text(json.dumps(key, indent=2), encoding="utf8")
dest.with_name(dest.name+"-credits.md").write_text(credits, encoding="utf8")
print(f"{len(key)} pairs. Keep the credit sheet with any shared material, including all CC BY excerpts.")
