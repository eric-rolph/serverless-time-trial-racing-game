"""Make four phase-continuous mono layers from the local project bank."""
import array
import csv
import math
from pathlib import Path
import subprocess

root = Path(__file__).resolve().parents[1] / "worker/public"
with (root / "listen/coverage.csv").open(encoding="utf-8-sig") as f:
    cuts = {row["id"]: row for row in csv.DictReader(f)}
hz = 48000
samples = array.array("h")
ff = ["ffmpeg", "-nostdin", "-v", "error", "-threads", "1"]
for name in ["over", "gearhigh", "spin", "lock"]:
    row = cuts["l_" + name + "_a"]
    path = root / "listen/banks" / (row["bank"] + ".mp3")
    assert path.stat().st_size == int(row["bytes"])
    raw = subprocess.check_output(ff + ["-i", str(path), "-ar", str(hz), "-ac", "1", "-f", "s16le", "-"])
    a = int(row["start"]) + 6000
    length, overlap, guard = 96000, 9600, 2400
    take = array.array("h", raw)[a:a+length+overlap]
    assert len(take) == length+overlap and length+overlap+6000 <= int(row["frames"])
    sound = list(take[:length])
    for i in range(overlap):
        angle = i/(overlap-1)*math.pi/2
        sound[i] = math.cos(angle)*take[length+i] + math.sin(angle)*take[i]
    scale = min(29000/max(map(abs,sound)), 4400/math.sqrt(sum(v*v for v in sound)/length))
    loop = array.array("h", (round(v*scale) for v in sound))
    samples.extend(loop[-guard:])
    samples.extend(loop)
    samples.extend(loop[:guard])
dst = root/"sound-controls/motion.mp3"
subprocess.run(ff + ["-y", "-ar", str(hz), "-ac", "1", "-f", "s16le", "-i", "-",
                     "-codec:a", "libmp3lame", "-b:a", "112k", str(dst)], input=samples.tobytes(),check=True)
print(dst.name, dst.stat().st_size)
