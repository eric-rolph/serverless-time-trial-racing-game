"""Make the Apex score edits from the original Signal Arcade WAV library.

python tools/pack_score.py PATH_TO_SIGNAL_ARCADE FRESH_OUTPUT_DIRECTORY
Needs ffmpeg with libmp3lame. Check proof.json before publishing the MP3s.
"""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import zipfile
import zlib


# First two are also in the Encore Apex game kit. The other two are
# instrumental and vocal masters from the same local collection.
SOURCES = {
    "home": ("Encore/Music/01_last_turn.wav", 0x6370b2b7),
    "roll": ("Encore/Loops/lp_grid.wav", 0x22866216),
    "noon": ("Music/01_taillights_at_noon.wav", "1abffacba123bc1619ef54f121a5206b561650164d4954031468e7308a271cf2"),
    "motion": ("Vocals/Masters/song_motion.wav", "a36897a4c5bbe3fd7ff8020d0e268f300aa8058fd2e465a47a0191ba0a180dd1"),
}
# Source, start, end, fade in and fade out, all in seconds.
CUTS = {
    "opening": ("home", 102.84, 110.44, .18, 1.64),
    "classified": ("home", 79.20, 106.92, 1.02, 2.50),
    "win": ("home", 110.47, 146.30, .62, .48),
    "grid": ("roll", 0, None, 0, 0),
    "noon": ("noon", 15.94, 47.94, 0, 0),
    "credits": ("motion", 30.34, 64.34, .66, 2.1),
}
HZ = 48000


def ff(*args):
    cmd = ["ffmpeg", "-hide_banner", "-nostdin", "-threads", "1", "-filter_threads", "1",
           "-filter_complex_threads", "1", *args]
    result = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if result.returncode:
        raise RuntimeError(result.stderr[-1500:])
    return result.stderr


def loud(path, filters="anull"):
    text = ff("-i", str(path), "-vn", "-af", filters + ",ebur128=peak=true", "-f", "null", "-")
    summary = text.split("Summary:")[-1]
    return tuple(float(re.search(pattern, summary)[1]) for pattern in
                 (r"I:\s+(-?\d+\.\d+) LUFS", r"Peak:\s+(-?\d+\.\d+) dBFS"))


def identify(root):
    records = {}
    with zipfile.ZipFile(root / "Encore/Game-kits/apex.zip") as kit:
        for key, (name, fingerprint) in SOURCES.items():
            source = root / name
            data = source.read_bytes()
            sha = hashlib.sha256(data).hexdigest()
            if isinstance(fingerprint, int):
                ok = zlib.crc32(data) == fingerprint and any(
                    c.CRC == fingerprint and Path(c.filename).name.lower() == source.name for c in kit.infolist())
            else:
                ok = sha == fingerprint
            if not ok:
                raise ValueError(f"Unexpected master {name}")
            records[key] = sha
    return records


def edit(root, out, name, cut):
    track, start, end, attack, release = cut
    source = root / SOURCES[track][0]
    off = round(start * HZ)
    frames = round(end * HZ) - off if end is not None else 1645715
    length = frames / HZ
    filters = f"atrim=start_sample={off}:end_sample={off + frames},asetpts=PTS-STARTPTS"
    if attack:
        filters += f",afade=t=in:st=0:d={attack},afade=t=out:st={length-release:.5f}:d={release}"
    if name == "noon":
        # The master repeats its beat grid every eight seconds. Wrap the
        # tail over the lead-in just before the downbeat, at exact samples.
        overlap = round(.62 * HZ)
        filters = (f"atrim=start_sample={off - overlap}:end_sample={off + frames},asetpts=PTS-STARTPTS,"
                   f"asplit=2[body][lead];[body]atrim=start_sample={overlap},asetpts=PTS-STARTPTS[play];"
                   f"[lead]atrim=end_sample={overlap},asetpts=PTS-STARTPTS[head];"
                   f"[play][head]acrossfade=ns={overlap}:c1=qsin:c2=qsin")
    if name == "win":
        filters += ",treble=g=-2.1:f=4400"
    mean, peak = loud(source, filters)
    delta = min(-17 - mean, -1.8 - peak)
    target = out / (name + ".mp3")
    for _ in range(2):
        ff("-y", "-i", str(source), "-vn", "-map_metadata", "-1",
           "-af", filters + f",volume={delta:.2f}dB", "-ar", str(HZ), "-ac", "2",
           "-c:a", "libmp3lame", "-q:a", "2", "-write_xing", "1",
           "-id3v2_version", "0", "-threads", "1", str(target))
        level, peak = loud(target)
        if peak < -.6:
            break
        delta -= peak + 1.5
    data = target.read_bytes()
    if peak > -.5 or b"ID3" in data[:20] or b"Signal-Arcade" in data:
        raise ValueError(f"Rejected audio or unexpected metadata in {target}")
    return dict(track=track, frames=frames, off=off, seconds=length, trim=round(delta, 3),
                LUFS=level, peak=peak, bytes=len(data), sha=hashlib.sha256(data).hexdigest())


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("masters", type=Path)
    p.add_argument("folder", type=Path)
    args = p.parse_args()
    hashes = identify(args.masters)
    args.folder.mkdir(exist_ok=False, parents=True)
    report = {}
    for name, cut in CUTS.items():
        report[name] = edit(args.masters, args.folder, name, cut)
        print(name, report[name], flush=True)
    (args.folder / "proof.json").write_text(
        json.dumps(dict(sources=hashes, cuts=report), indent=2) + "\n", encoding="utf-8")
