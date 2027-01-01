"""Build the seven approved radio slices from their lossless prepared banks."""

import argparse
import hashlib
from pathlib import Path
import subprocess
import tempfile


# Verified 48 kHz stereo frame ranges in each prepared FLAC. Pin the banks
# before cutting so a later edit cannot silently change a compound or order.
SOURCES = {
    "v_strategy": ("13a1d8d6d3160a7e15149c45e38d3bf000966947d176c737e630aa40c9da3d68", [
        ("v_strategy_box_soft", 162767, 100523),
        ("v_strategy_box_medium", 264826, 100260),
        ("v_strategy_box_hard", 366622, 111098),
        ("v_strategy_box_wet", 536998, 68608),
        ("v_strategy_plan_off_b", 766374, 73946),
    ]),
    "v_stint": ("d84b37e444cf4b9005c687a24741036efc44164397e8cf3649d2fa292c07d903", [
        ("v_stint_leader", 773373, 121113),
        ("v_stint_leader_b", 896022, 110397),
    ]),
}
FFMPEG = ["ffmpeg", "-nostdin", "-v", "error", "-threads", "1", "-filter_threads", "1"]
PCM = ["-f", "s24le", "-ar", "48000", "-ac", "2"]
STRIDE = 6
GAP = 1536


def pack(runtime):
    pcm = bytearray()
    clips = []
    for name, (digest, cuts) in SOURCES.items():
        path = runtime / (name + ".flac")
        if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
            raise ValueError(f"Unexpected source for {name}")
        raw = subprocess.check_output([*FFMPEG, "-i", str(path), *PCM, "-"])
        for key, start, count in cuts:
            if pcm:
                pcm.extend(bytes(GAP * STRIDE))
            if (start + count) * STRIDE > len(raw):
                raise ValueError(f"Incomplete take {key}")
            clips.append(f"    {key}: [{len(pcm) // STRIDE}, {count}],")
            pcm.extend(raw[start * STRIDE:(start + count) * STRIDE])
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "v_strategy.mp3"
        subprocess.run([*FFMPEG, *PCM, "-i", "-", "-map_metadata", "-1", "-id3v2_version", "0",
                        "-codec:a", "libmp3lame", "-b:a", "192k", str(path)], input=pcm, check=True)
        if len(subprocess.check_output([*FFMPEG, "-i", str(path), *PCM, "-"])) != len(pcm):
            raise ValueError("Unexpected gapless length")
        data = path.read_bytes()
    head = f"  v_strategy: {{ bytes: {len(data)}, frames: {len(pcm) // STRIDE}, clips: {{"
    return data, "\n".join([head, *clips, "  } },"])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("runtime", type=Path, help="prepared voice FLAC directory")
    parser.add_argument("--output", type=Path, default=Path(__file__).resolve().parents[1] / "worker/public")
    parser.add_argument("--check", action="store_true", help="verify the shipped bank and its radio-catalog.js entry")
    args = parser.parse_args()
    index = args.output / "js/radio-catalog.js"
    if index.exists() and "tools/pack_cast.py" in index.read_text("utf8"):
        raise SystemExit("This tree uses the race radio cast. Rebuild both sets with tools/pack_cast.py.")
    audio, entry = pack(args.runtime)
    bank = args.output / "radio/v_strategy.mp3"
    if args.check:
        catalog = (args.output / "js/radio-catalog.js").read_text("utf8")
        if bank.read_bytes() != audio or entry not in catalog:
            raise SystemExit("Strategy bank or catalog differs")
    else:
        bank.parent.mkdir(parents=True, exist_ok=True)
        bank.write_bytes(audio)
        print(entry)
