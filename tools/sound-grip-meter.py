"""Measure the rendered stereo warning relative to the clear pass.

python tools/sound-grip-meter.py path/to/Grip.html [report.json] [--check-radio]
Checking radio presence needs ffmpeg and the game's original radio clip.
These are matched acoustic differences, never listener answers or latencies.
"""
import base64
from collections import defaultdict
import io
import json
from pathlib import Path
import sys
import subprocess
import wave

import numpy as np


def radio_spectrum(x):
    # First 560 ms after the call, before the player's 1.808 s fade.
    n = 26880
    spectrum = np.fft.rfft(x[:n] * np.hanning(n))
    hz = np.fft.rfftfreq(n, 1/48000)
    spectrum[(hz < 900) | (hz > 3600)] = 0
    return spectrum / max(np.linalg.norm(spectrum), 1e-12)


def check_radio(trials):
    clip = Path(__file__).resolve().parents[1] / "worker/public/radio/v_immediate_1.mp3"
    original = subprocess.check_output(["ffmpeg", "-v", "error", "-threads", "1", "-i", str(clip),
                                        "-ac", "1", "-ar", "48000", "-f", "f32le", "-"])
    reference = radio_spectrum(np.frombuffer(original, "<f4"))
    matches = []
    for row in trials:
        pcm = samples(row["src"]).reshape(-1, 2).mean(axis=1)
        spectrum = radio_spectrum(pcm[57600:])  # line begins at 1.2 s
        corr = np.abs(np.fft.irfft(spectrum * reference.conj()))
        # Allow 10 ms for the intercom path and browser audio blocks.
        matches.append(len(corr)/2 * np.roll(corr, 480)[:961].max())
    # Detect absent calls. This does not establish intelligibility.
    print("Radio present", sum(v > .2 for v in matches), "/", len(matches),
          "minimum correlation", round(float(min(matches)), 3))
    if min(matches) <= .2:
        raise ValueError("Missing radio in masked grip trial")


def samples(encoded):
    with wave.open(io.BytesIO(base64.b64decode(encoded))) as audio:
        assert audio.getparams()[:3] == (2, 2, 48000)
        assert audio.getnframes() == 120000
        return np.frombuffer(audio.readframes(audio.getnframes()), dtype="<i2")


def measure(encoded):
    raw = samples(encoded)
    # The driver is asked to pick before the release at 2.00 s. Stop
    # before the player fade at 1.808 s. Include the voice and traffic.
    frames = raw.reshape(-1, 2)[55200:86400].reshape(-1, 2400, 2)
    power = np.abs(np.fft.rfft(frames * np.hanning(2400)[None, :, None], axis=1))**2
    hz = np.fft.rfftfreq(2400, 1/48000)

    def band(low, high):
        energy = power[:, (hz >= low) & (hz < high)].sum(axis=(0, 1))
        if not np.all(np.isfinite(energy) & (energy > 0)):
            raise ValueError("Empty channel")
        return 10 * np.log10(energy)

    # The front contact has the brighter cluster and the higher noise band.
    return np.array([band(250, 5000), band(300, 680), band(680, 3000)])


def examine(path, radio=False):
    page = Path(path).read_text(encoding="utf8")
    trials, _ = json.JSONDecoder().raw_decode(page.split("const data=", 1)[1])
    if radio:
        check_radio(trials)
    groups = defaultdict(dict)
    for row in trials:
        key = row["speed"], row["sky"], row["abs"]
        assert row["corner"] not in groups[key]
        groups[key][row["corner"]] = measure(row["src"])
    assert len(groups) == 8
    out = []
    for (speed, sky, abs_on), data in groups.items():
        assert set(data) == set(range(5))
        for c in range(4):
            delta = data[c] - data[4]
            own = c % 2
            side = delta[0, own] - delta[0, 1-own]
            tilt = delta[2, own] - delta[1, own]
            out.append(dict(speed=speed, sky=sky, abs=abs_on, corner=c, side=round(float(side), 4),
                            tilt=round(float(tilt), 4)))
    return out


if __name__ == "__main__":
    args = [s for s in sys.argv[1:] if s != "--check-radio"]
    rows = examine(args[0], "--check-radio" in sys.argv)
    print("Side shifts toward loaded corner", sum(r["side"] > 0 for r in rows), "/32")
    for i, name in enumerate(("FL", "FR", "RL", "RR")):
        part = [row for row in rows if row["corner"] == i]
        print(name, "median side change and spectral tilt in dB",
              *(round(float(np.median([r[k] for r in part])), 3) for k in ("side", "tilt")))
    print("Brighter front than matched rear", sum(
        rows[i]["tilt"] > rows[i+2]["tilt"] for i in range(len(rows)) if i % 4 < 2), "/16")
    if len(args) == 2:
        Path(args[1]).write_text(json.dumps(rows, indent=2) + "\n", encoding="utf8")
