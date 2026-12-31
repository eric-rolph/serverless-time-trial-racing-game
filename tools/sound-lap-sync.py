"""Estimate a constant audio offset for one qualifying lap using crank harmonics.

Needs scipy and numpy. Inputs stay local. The WAV clock reads offset + t at
t seconds into the fastest timed lap in the supplied OpenF1 session. Compare
the two independent estimates before relying on a full-lap match.
"""

import argparse
import json
import wave
from datetime import datetime
from pathlib import Path

import numpy as np
from scipy.ndimage import gaussian_filter1d
from scipy.signal import resample_poly


def spectrogram(path):
    with wave.open(str(path), "rb") as stream:
        if (stream.getframerate(), stream.getsampwidth(), stream.getnchannels()) != (44100, 2, 2):
            raise ValueError("Expected stereo PCM16 at 44.1 kHz")
        seconds = stream.getnframes() / 44100
        if not 1 < seconds < 180:
            raise ValueError("Supply a single onboard lap")
        pcm = np.frombuffer(stream.readframes(stream.getnframes()), "<i2")
    mono = pcm.reshape(-1, 2).mean(axis=1) / 32768
    views = np.lib.stride_tricks.sliding_window_view(resample_poly(mono, 1, 3), 1176)[::147]
    # 80 ms Hann windows, 10 ms stride. Remove the broad spectral envelope.
    log_amp = np.log(np.abs(np.fft.rfft(views * np.hanning(1176), n=4096))[:, :960] + 1e-6)
    peaks = gaussian_filter1d(log_amp, 1.5, axis=1) - gaussian_filter1d(log_amp, 14, axis=1)
    return np.clip(peaks, -2, 2), seconds


def estimate(wav, laps, data):
    lap = min((v for v in laps if (v.get("lap_duration") or 0) > 0), key=lambda v: v["lap_duration"])
    start = datetime.fromisoformat(lap["date_start"])
    duration = lap["lap_duration"]
    samples = []
    for row in data:
        if any(row[key] != lap[key] for key in ("session_key", "driver_number")):
            continue
        time = (datetime.fromisoformat(row["date"]) - start).total_seconds()
        if 0 < time < duration and row["throttle"] > 94 and 6600 < row["rpm"] <= 15000:
            samples.append((time, row["rpm"]))
    if not samples:
        raise ValueError("No matched high-load samples")
    times, rpm = np.array(samples).T
    peaks, seconds = spectrogram(wav)
    if abs(seconds - duration) > 45:
        raise ValueError("Use a single lap with short handles")
    # Test third and sixth crank orders plus lighter bank and ninth orders.
    orders = np.array([3, 6, 1.5, 9])
    bins = np.rint(4096 / 14700 * rpm[:, None] * orders / 60).astype(int)
    offsets = np.arange(-5, seconds - duration + 6, .01)
    if not len(offsets):
        raise ValueError("The lap is truncated")

    def fit(mask):
        if mask.sum() < 15:
            raise ValueError("Too few qualifying samples in one segment")
        frames = np.rint(100 * (times[mask, None] + offsets - .04)).astype(int)
        values = peaks[frames.clip(0, len(peaks)-1)[:, :, None], bins[mask, None, :]].mean(axis=0)
        best = (values @ [1, 1, .5, .5]).argmax()
        return round(float(offsets[best]), 2)

    early = times < .6 * duration
    return dict(lap=lap["lap_number"], duration=duration, samples=len(times),
                early=fit(early), late=fit(~early), offset=fit(np.ones_like(early)))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("wav", type=Path)
    parser.add_argument("laps", type=Path)
    parser.add_argument("car_data", type=Path)
    args = parser.parse_args()
    result = estimate(args.wav, json.loads(args.laps.read_text(encoding="utf-8")),
                      json.loads(args.car_data.read_text(encoding="utf-8")))
    print(json.dumps(result))
