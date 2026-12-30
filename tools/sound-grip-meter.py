"""Measure the rendered stereo warning relative to the clear pass.

python tools/sound-grip-meter.py path/to/Grip.html [report.json]
These are matched acoustic differences, never listener answers or latencies.
"""
import base64
from collections import defaultdict
import io
import json
from pathlib import Path
import sys
import wave

import numpy as np


def measure(encoded):
    with wave.open(io.BytesIO(base64.b64decode(encoded))) as audio:
        assert audio.getparams()[:3] == (2, 2, 48000)
        assert audio.getnframes() == 120000
        raw = np.frombuffer(audio.readframes(audio.getnframes()), dtype="<i2")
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


def examine(path):
    page = Path(path).read_text(encoding="utf8")
    trials, _ = json.JSONDecoder().raw_decode(page.split("const data=", 1)[1])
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
    rows = examine(sys.argv[1])
    print("Side shifts toward loaded corner", sum(r["side"] > 0 for r in rows), "/32")
    for i, name in enumerate(("FL", "FR", "RL", "RR")):
        part = [row for row in rows if row["corner"] == i]
        print(name, "median side change and spectral tilt in dB",
              *(round(float(np.median([r[k] for r in part])), 3) for k in ("side", "tilt")))
    print("Brighter front than matched rear", sum(
        rows[i]["tilt"] > rows[i+2]["tilt"] for i in range(len(rows)) if i % 4 < 2), "/16")
    if len(sys.argv) == 3:
        Path(sys.argv[2]).write_text(json.dumps(rows, indent=2) + "\n", encoding="utf8")
