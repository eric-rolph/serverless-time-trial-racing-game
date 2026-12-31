"""Measure cut depth on a dry cockpit audition and an optional rally reference.

Run with Python and NumPy. The optional local 193679 MP3 needs FFmpeg.
Each input must be an audition directory or the exact credited rally preview.
Writes CSV to stdout. No download, resynthesis or speaker output.
"""
import csv
from hashlib import sha256
import json
from pathlib import Path
import subprocess
import sys
import wave

import numpy as np

RATE = 48000
# Heard by ear in the 10.1–24.6 s voice-free passage. No gear telemetry.
RALLY = (12.96, 14.44, 15.53, 18.71, 20.54)
HASH = "b62a97d971a2726468e32fa53f8166695bb83f7a38b2b77fc90152f22c503930"


def read(path):
    if path.is_dir():
        with wave.open(str(path / "launch.wav"), "rb") as track:
            if (track.getframerate(), track.getnchannels(), track.getsampwidth()) != (RATE, 2, 2):
                raise ValueError("Expected a 48 kHz stereo PCM16 audition")
            x = np.frombuffer(track.readframes(track.getnframes()), "<i2").astype(float) / 32768
        rows = json.loads((path / "launch-trace.json").read_text(encoding="utf8"))
        if len(rows) != 720 or len(x) != 2 * RATE * len(rows) // 60:
            raise ValueError("Need the matching 12 s practice launch")
        times = [i/60 for i in range(1, len(rows)) if rows[i]["gear"] > rows[i-1]["gear"]]
        if len(times) != 4:
            raise ValueError("Expected four upshifts")
        return x.reshape(-1, 2), times, 0
    if sha256(path.read_bytes()).hexdigest() != HASH:
        raise ValueError("Expected the credited efksound preview from SOUND-SOURCES.md")
    raw = subprocess.check_output([
        "ffmpeg", "-v", "error", "-threads", "1", "-ss", "10.1", "-i", str(path),
        "-t", "14.5", "-ar", str(RATE), "-ac", "2", "-f", "f32le", "-"
    ])
    return np.frombuffer(raw, "<f4").reshape(-1, 2).astype(float), RALLY, 10.1


def depth(power):
    # Compare the quietest 20 ms from -140 to +80 ms with the mean
    # of seven dB readings from -300 to -160 ms before engagement.
    db = 10 * np.log10(np.maximum(power, 1e-12))
    return round(float(db[8:19].min() - db[:7].mean()), 2)


def measure(x, time):
    centre = round(time * RATE)
    if centre < 14400 or centre + 14400 > len(x):
        raise ValueError("Truncated shift window")
    window = x[centre-14400:centre+14400].reshape(30, 960, 2)
    frequency = np.fft.rfftfreq(960, 1 / RATE)
    spec = np.abs(np.fft.rfft(np.hanning(960) * window.mean(axis=-1))) ** 2
    yield depth(np.mean(window**2, axis=(1, 2)))
    for lo, hi in [(55, 510), (600, 2500)]:
        yield depth(spec[:, (frequency >= lo) & (frequency < hi)].sum(axis=1))


if __name__ == "__main__":
    output = csv.writer(sys.stdout, lineterminator="\n")
    output.writerow(["Source", "Event", "Source seconds", "Stereo dB", "Mid 55-510 Hz dB", "Mid 600-2500 Hz dB"])
    for arg in sys.argv[1:]:
        path = Path(arg)
        samples, times, offset = read(path)
        for i, time in enumerate(times, 1):
            label = f"Apparent shift {i}" if offset else f"{i} to {i+1}"
            output.writerow([path.name, label, round(time, 4), *measure(samples, time - offset)])
