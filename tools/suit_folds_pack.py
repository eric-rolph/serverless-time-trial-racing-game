# Packs the heights that tools/blender/suit_folds.py measured into worker/public/textures/suit_folds.webp.
#   python tools/suit_folds_pack.py <folder with sleeve_0.npy, sleeve_1.npy, leg_0.npy, leg2_0.npy> <out.webp> [--look folder]
# One strip, 256 wide, of eight tiles 512 high, two for each cloth: sleeve at 38 and at 67 degrees of elbow, left leg,
# right leg. A lossy picture keeps brightness at full size and colour at half, so the tiles are written as brightness
# and colour (suit-folds.js reads them back the same way):
#   first tile of a cloth   brightness: slope round the limb    blue-yellow: height    red-green: shade in the folds
#   second tile             brightness: slope along the limb
import sys, os
import numpy as np
from PIL import Image

src, dst = sys.argv[1], sys.argv[2]
look = sys.argv[sys.argv.index("--look") + 1] if "--look" in sys.argv else None
W, H = 256, 512
LOW, HIGH = -0.003, 0.009       # heights, metres
SLOPE = 1.2                     # slopes of -1.2..1.2
Y_SPAN, CB_SPAN, CR_SPAN = 0.6, 0.22, 0.28   # how much of each channel is used, so that every colour can be shown
# Way round the limb and along it that a tile stands for, metres: the sleeve's and the leg's (suit-folds.js has the same)
SIZE = {"sleeve": (0.270, 0.52892), "leg": (0.380, 0.758)}

def blur(a, n=1):
    for _ in range(n):
        a = (np.roll(a, 1, 1) + 2 * a + np.roll(a, -1, 1)) / 4
        up = np.vstack([a[:1], a[:-1]]); down = np.vstack([a[1:], a[-1:]])
        a = (up + 2 * a + down) / 4
    return a

def fill(h):
    """Rays that met no cloth: take what lies around them."""
    h = h.copy()
    for _ in range(64):
        bad = np.isnan(h)
        if not bad.any():
            break
        near = np.stack([np.roll(h, s, a) for a in (0, 1) for s in (1, -1)])
        count = np.sum(~np.isnan(near), axis=0)
        mean = np.where(count > 0, np.nansum(near, axis=0) / np.maximum(count, 1), np.nan)
        h[bad] = mean[bad]
    return np.nan_to_num(h, nan=0.0)

def unring(h):
    """A tube pushed together along its length buckles in even rings, like a hose; cloth on a seated leg does not.
    Take out what runs straight round the limb and repeats along it faster than every 6 cm, and keep the slanting folds."""
    f = np.fft.fft2(h)
    kv = np.abs(np.fft.fftfreq(h.shape[0]) * h.shape[0])[:, None]
    ku = np.abs(np.fft.fftfreq(h.shape[1]) * h.shape[1])[None, :]
    ringlike = np.clip((kv - 8) / 6, 0, 1) * np.clip(1.6 - ku / np.maximum(kv, 1) * 4.0, 0, 1)
    return np.real(np.fft.ifft2(f * (1 - 0.92 * ringlike)))

def shade(h, du, dv):
    """How much of the sky a place in the folds sees: the horizon in eight directions, to 14 mm away."""
    seen = np.zeros_like(h)
    dirs = [(1, 0), (1, 1), (0, 1), (-1, 1), (-1, 0), (-1, -1), (0, -1), (1, -1)]
    for dx, dy in dirs:
        top = np.zeros_like(h)
        for step in (1, 2, 3, 5, 8, 13):
            moved = np.roll(h, -dx * step, 1)
            if dy:
                moved = np.roll(moved, -dy * step, 0)
                if dy > 0: moved[-step:] = h[-step:]
                else: moved[:step] = h[:step]
            far = step * np.hypot(dx * du, dy * dv)
            top = np.maximum(top, (moved - h) / far)
        seen += 1 - top / np.sqrt(1 + top * top)       # 1 - sine of the horizon's height
    return seen / len(dirs)

def rgb(y, cb, cr):
    """Brightness and the two colour differences (all 0..1, grey at 0.5) as red, green, blue bytes."""
    r, g, b = y + 1.402 * (cr - 0.5), y - 0.344136 * (cb - 0.5) - 0.714136 * (cr - 0.5), y + 1.772 * (cb - 0.5)
    return np.clip(np.round(np.dstack([r, g, b]) * 255), 0, 255).astype(np.uint8)

def tiles(kind, name):
    file = os.path.join(src, name + ".npy")
    h = fill(np.load(file).astype(np.float64)) if os.path.exists(file) else np.zeros((H, W))
    if kind == "leg":
        h = unring(h)
        if look: np.save(os.path.join(look, name + "_unringed.npy"), h)
    # In the crook of a joint the cloth stands centimetres off the pinched limb, in a heap that no height can tell:
    # there it is drawn as a soft bulge, 8 mm at the most
    crook = np.clip((blur(h, 6) - 0.005) / 0.004, 0, 1)
    h = h * (1 - crook) + blur(h, 10) * crook
    h = np.where(h > 0.005, 0.005 + 0.003 * np.tanh((h - 0.005) / 0.003), h)
    # A leg's tile is coarser (1.5 mm a point) and its folds lie further from the eye: a little softer
    h = blur(h, 3 if kind == "leg" else 1)
    round_, along = SIZE[kind]
    du, dv = round_ / W, along / H
    su = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) / (2 * du)
    sv = np.gradient(h, dv, axis=0)
    open_ = shade(blur(h), du, dv) ** 1.5
    print(name, "height mm: mean %.2f, 1%% %.2f, 99%% %.2f; slope beyond range %.2f%%; shade mean %.2f" % (h.mean() * 1e3, np.percentile(h, 1) * 1e3, np.percentile(h, 99) * 1e3,
          100 * np.mean((np.abs(su) > SLOPE) | (np.abs(sv) > SLOPE)), open_.mean()))
    bright = lambda s: 0.5 + np.clip(s / SLOPE, -1, 1) * Y_SPAN / 2
    cb = 0.5 + (np.clip((h - LOW) / (HIGH - LOW), 0, 1) - 0.5) * CB_SPAN
    cr = 0.5 + (np.clip(open_, 0, 1) - 0.5) * CR_SPAN
    return [rgb(bright(su), cb, cr), rgb(bright(sv), cb, cr)]

strip = np.vstack([t for kind, name in (("sleeve", "sleeve_0"), ("sleeve", "sleeve_1"), ("leg", "leg_0"), ("leg", "leg2_0")) for t in tiles(kind, name)])
Image.fromarray(strip, "RGB").save(dst, "WEBP", quality=int(os.environ.get("FOLD_QUALITY", "84")), method=6)
print(dst, strip.shape, os.path.getsize(dst), "bytes")
if look:
    os.makedirs(look, exist_ok=True)
    back = np.asarray(Image.open(dst).convert("RGB")).astype(np.float64) / 255
    y = back @ np.array([0.299, 0.587, 0.114])
    err = np.abs(y - (strip.astype(np.float64) / 255) @ np.array([0.299, 0.587, 0.114]))
    print("slope lost in packing: mean %.4f, 99%% %.4f" % (err.mean() * 2 * SLOPE / Y_SPAN, np.percentile(err, 99) * 2 * SLOPE / Y_SPAN))
    for n in range(strip.shape[0] // H):
        Image.fromarray((np.clip(y[n * H:(n + 1) * H], 0, 1) * 255).astype(np.uint8)).resize((W * 2, H * 2)).save(os.path.join(look, f"tile{n}.png"))
