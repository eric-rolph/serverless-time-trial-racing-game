"""Make optional banks from HQ previews. Point at the directory of SOUND-SOURCES masters.
Requires ffmpeg, numpy and scipy. No downloads. Pin hashes before selecting by time.
"""
from pathlib import Path
from hashlib import sha256
import json
import re
import subprocess
import sys

import numpy as np
from scipy import signal

root = Path(__file__).resolve().parents[1]
public = root / "worker/public"
source = Path(sys.argv[1])
hz = 48000
cuts = {}
docs = (root / "docs/SOUND-SOURCES.md").read_text(encoding="utf8")
inputs = dict(re.findall(r"/sounds/(\d+)/\).*?([0-9a-f]{64})", docs))


def sample(number, start, stop, lo, hi, channel):
    path = next(p for p in source.rglob("*.mp3") if re.match(rf"(fs-)?{number}([_.])", p.name))
    if sha256(path.read_bytes()).hexdigest() != inputs[str(number)]:
        raise ValueError(f"Wrong master for {number}")
    pcm = subprocess.check_output([
        "ffmpeg", "-v", "error", "-threads", "1", "-i", str(path), "-ss", str(start),
        "-t", str(stop-start), "-ar", str(hz), "-ac", "1" if channel is None else "2", "-f", "f32le", "-"
    ])
    x = np.frombuffer(pcm, "<f4").astype(float)
    if channel is not None:
        x = x.reshape(-1, 2)[:, channel]
    if abs(len(x) - round((stop-start)*hz)) > 2:
        raise ValueError(f"Short read for {number}")
    return signal.sosfiltfilt(signal.butter(3, (lo, hi), "bandpass", fs=hz, output="sos"), x)


def steady(x, origin, rate):
    # Integrate the measured order ridge through the launch. Re-grid at
    # constant order so the game supplies the acceleration and Doppler.
    t = origin + np.arange(len(x))/hz
    inst = np.interp(t,
        [18.84,18.98,19.12,19.25,19.34,19.48,19.58,19.69,19.81,19.95,20.07,20.16],
        [215,224,238,252,271,286,294,287,298,309,319,333])
    phase = np.cumsum(inst/rate)
    return np.interp(np.arange(int(phase[-1])), phase, x)


def idle_texture(x, seconds, overlap, seed):
    """Assemble longer stretches without repeating an entire cough on each turn."""
    rng = np.random.default_rng(seed)
    n = round(overlap * hz)
    out = np.empty(round(seconds * hz))
    filled = 0
    # Each edit keeps several firing cycles intact. Move the splice by
    # up to one low-order period to line up the waveforms before blending.
    weight = .5 - .5 * np.cos(np.linspace(0, np.pi, n))
    while filled < len(out):
        size = min(len(out)-filled, round(hz*rng.uniform(.126, .255)))
        start = rng.integers(0, len(x)-size-n-1600)
        if filled:
            tail = out[filled-n:filled]
            region = x[start:start+n+1600]
            energy = np.insert(np.cumsum(region*region), 0, 0.)
            scores = np.correlate(region, tail) / np.sqrt(np.maximum(1e-14, energy[n:]-energy[:-n]))
            start += int(scores.argmax())
            tail += weight * (x[start:start+n]-tail)
            start += n
        out[filled:filled+size] = x[start:start+size]
        filled += size
    return out


def cut(key, number, start, end, lo, hi, blend=0, rate=0, channel=None):
    x = sample(number, start, end, lo, hi, channel)
    if rate:
        x = steady(x, start, rate)
    if key == "road":
        # Remove the travelling 218-234 Hz whine and retain broadband
        # tyre texture. The engine supplies its own rotating orders.
        from scipy.ndimage import median_filter
        f, _, z = signal.stft(x, hz, nperseg=6144, noverlap=4608)
        floor = median_filter(abs(z), size=(25, 1))
        band = (f > 90) & (f < 540)
        z[band] *= np.minimum(1, 1.28 * floor[band] / (abs(z[band]) + 1e-9))
        x = signal.istft(z, hz, nperseg=6144, noverlap=4608)[1][:len(x)]
        x += 1.8 * signal.sosfiltfilt(signal.butter(2, 690, "highpass", fs=hz, output="sos"), x)
    if key == "drag":
        # A microphone hears a passing car come and go. Flatten that
        # broad swell so wheel load, not the sample loop, sets the level.
        from scipy.ndimage import uniform_filter1d
        rms = np.sqrt(np.maximum(0, uniform_filter1d(x*x, round(.079*hz))))
        x /= np.maximum(rms, .14*rms.max())**.94
        # The pass has two stable ringing bands. Suppress only their
        # coherent energy, keeping the fast, irregular tread impacts.
        for centre, q, depth in [(1560, 3.2, .62), (900, 3.1, .36)]:
            b, a = signal.iirpeak(centre, q, fs=hz)
            x -= depth * signal.filtfilt(b, a, x)
    if key == "rest":
        # Keep individual strokes, taking the broad, repeating surge
        # out of the short stationary microphone excerpt.
        from scipy.ndimage import uniform_filter1d
        energy = uniform_filter1d(x*x, round(.086*hz))
        x /= np.maximum(energy, .08*energy.max())**.4
        x = idle_texture(x, 5.214, .036, 185152)
    if key == "mount":
        x = idle_texture(x, 4.534, .016, 669622)
    if key == "case":
        # Remove the donor's acceleration envelope and strongest moving
        # lines. Keep only the broadband strain above the firing orders.
        from scipy.ndimage import uniform_filter1d
        scale = np.sqrt(np.maximum(0, uniform_filter1d(x*x, round(.05*hz))))
        x /= np.maximum(scale, .1*scale.max())
        f, _, z = signal.stft(x, hz, nperseg=2048, noverlap=1536)
        from scipy.ndimage import median_filter
        floor = median_filter(abs(z), size=(23,1))
        z *= np.minimum(1, 1.6*floor/(abs(z)+1e-9))
        x = signal.istft(z, hz, nperseg=2048, noverlap=1536)[1][:len(x)]
    if key == "rasp":
        # Retain the launch's irregular exhaust pulses between harmonic
        # peaks. Leave the strong pitched orders to the engine worklet.
        from scipy.ndimage import gaussian_filter1d
        z = np.fft.rfft(x)
        envelope = gaussian_filter1d(abs(z)**2, 21)**.5
        x = np.fft.irfft(z / np.maximum(envelope, .012*envelope.max())**.86, n=len(x))
        x = signal.sosfiltfilt(signal.butter(2, 3550, fs=hz, output="sos"), x)
    pad = round(.04*hz)
    n = round(blend*hz)
    if n:
        # Constant-power seam. Wrap both sides beyond the loop to keep
        # decoder pre-echo and fractional interpolation off the boundary.
        u = np.linspace(0, np.pi/2, n)
        x[:n] = x[-n:]*np.cos(u) + x[:n]*np.sin(u)
        x = x[:-n]
    else:
        x[:96] *= np.linspace(0, 1, 96)
        x[-1200:] *= np.linspace(1, 0, 1200)
    x *= min(.91/abs(x).max(), .17/x.std() if n else .28/x.std())
    cuts[key] = [bank, sum(map(len, parts)) + pad, len(x)]
    parts.append(np.pad(x, pad, "wrap" if n else "constant"))


def write():
    path = public / f"sound-controls/{bank}.mp3"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-threads", "1", "-f", "f32le",
        "-ar", str(hz), "-ac", "1", "-i", "-", "-map_metadata", "-1", "-b:a", "112k",
        "-c:a", "libmp3lame", str(path)], input=np.concatenate(parts).astype("<f4").tobytes(), check=True)
    print(bank, path.stat().st_size, "bytes", sum(map(len, parts))/hz, "s")


bank, parts = "contact", []
cut("power", 185152, 18.84, 20.15, 124, 5800, .114, 300)
cut("rasp", 185152, 18.98, 20.135, 175, 6200, .152, 300)
cut("shift", 669623, 9.355, 9.661, 71, 1890)
cut("vent", 659544, .994, 1.793, 1580, 8900)
cut("block", 185152, 16.48, 17.17, 51, 1560, .093)
cut("drag", 71738, 8.14, 9.84, 335, 7800, .208)
cut("scrub", 71738, 9.57, 10.40, 500, 5800, .139)
cut("lock", 104026, .175, .82, 365, 7500, .115)
cut("crumple", 675475, .074, .951, 78, 2860)
cut("visor", 328103, .015, .31, 165, 9600)
cut("rotary", 788043, 1.922, 2.19, 370, 9600)
cut("rest", 185152, 2.07, 3.79, 53, 1600, .127)
cut("case", 669622, 2.55, 4.32, 580, 3500, .109)
cut("mount", 669622, .058, 1.442, 195, 3140, .137, channel=0)
write()

bank, parts = "ground", []
cut("rattle", 675475, .52, .906, 200, 6200)
cut("stones", 251662, 8.17, 10.96, 117, 8800, .28)
cut("chips", 529225, 10.23, 12.99, 595, 9900, .24)
cut("stalks", 340197, 6.46, 7.86, 655, 9500, .17)
cut("road", 685074, 121.12, 124.45, 55, 4100, .31)
cut("strip", 176215, 5.923, 6.84, 75, 3200, .12)
# Store the two ears as synchronous loops in the existing mono bank.
for channel, key in enumerate(("windL", "windR")):
    cut(key, 685078, 32.5, 37.15, 280, 5700, .29, channel=channel)
write()

bank, parts = "storm", []
cut("drops", 535868, 1.19, 5.31, 330, 9800, .33)
cut("sheet", 399822, 17.11, 18.79, 730, 10600, .25)
cut("roll", 717845, .21, 6.12, 44, 3200)
write()

bank, parts = "stands", []
cut("ovation", 528799, 1.63, 9.81, 179, 8200)
cut("whistle", 410868, .075, 3.34, 285, 8400)
cut("claps", 198320, .14, 6.59, 165, 8400)
write()

lines = [f"  {k}:{json.dumps(v)}," for k,v in cuts.items()]
(public / "js/sound-cuts.js").write_text(
    "// Generated by tools/sound-field.py. Bank, offset and length in 48 kHz frames.\n"
    "export const cuts = {\n" + "\n".join(lines) + "\n};\n", encoding="utf8", newline="\n")
