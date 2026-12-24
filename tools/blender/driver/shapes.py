"""Signed distance shapes of the driver figure, standing with the arms a little out, metres, y up, +z ahead, +x the figure's left.

Pure numpy, no three.js and no Blender. figure.py turns them into meshes.
"""
import numpy as np

# Joints of the standing rest pose. The same table is written into the generated data, so mesh and skeleton agree.
ARM = np.array([0.669, -0.743, 0.0])
JOINTS = {
    "pelvis": (0, 1.000, 0.000), "spine": (0, 1.090, 0.000), "chest": (0, 1.235, 0.000), "neck": (0, 1.470, -0.020), "head": (0, 1.565, -0.008),
    "clavicle": (0.030, 1.430, 0.012), "shoulder": (0.178, 1.425, -0.010),
    "hip": (0.092, 0.940, 0.000), "knee": (0.096, 0.510, 0.012), "ankle": (0.096, 0.092, -0.012), "ball": (0.103, 0.026, 0.108),
}
HUMERUS, FOREARM = 0.316, 0.270
S0 = np.array(JOINTS["shoulder"]); E0 = S0 + ARM * HUMERUS; W0 = E0 + ARM * FOREARM
PALM = np.array([-0.743, -0.669, 0.0])  # the way the left palm faces
THUMB = np.array([0.0, 0.0, 1.0])

def smin(a, b, k):
    h = np.maximum(k - np.abs(a - b), 0.0) / k
    return np.minimum(a, b) - h * h * k * 0.25
def smax(a, b, k): return -smin(-a, -b, k)
def ell(p, c, r):
    q = (p - np.asarray(c)) / np.asarray(r); k0 = np.linalg.norm(q, axis=-1); k1 = np.linalg.norm(q / np.asarray(r), axis=-1)
    return k0 * (k0 - 1.0) / np.maximum(k1, 1e-6)
def cone(p, a, b, ra, rb):
    a = np.asarray(a, float); b = np.asarray(b, float); d = b - a; t = np.clip(((p - a) @ d) / (d @ d), 0, 1)
    return np.linalg.norm(p - a - t[..., None] * d, axis=-1) - (ra + (rb - ra) * t)
def table(x, xs, ys):
    """Smooth curve through the points (monotone cubic)."""
    xs = np.asarray(xs, float); ys = np.asarray(ys, float); h = np.diff(xs); dl = np.diff(ys) / h; m = np.empty_like(ys); m[0], m[-1] = dl[0], dl[-1]
    m[1:-1] = np.where(dl[:-1] * dl[1:] > 0, 2 * dl[:-1] * dl[1:] / (dl[:-1] + dl[1:] + 1e-12), 0)
    x = np.clip(x, xs[0], xs[-1]); i = np.clip(np.searchsorted(xs, x) - 1, 0, len(h) - 1); t = (x - xs[i]) / h[i]
    return ys[i] * (1 + 2 * t) * (1 - t) ** 2 + m[i] * h[i] * t * (1 - t) ** 2 + ys[i + 1] * t * t * (3 - 2 * t) + m[i + 1] * h[i] * t * t * (t - 1)
def limb(p, a, b, ts, rs, side, front, flat=1.0, bulge=None):
    """Tapered limb from a to b; `front` is the forward axis, `flat` squeezes it, `bulge(t)` pushes the cross-section along it."""
    a = np.asarray(a, float); b = np.asarray(b, float); d = b - a; L = np.linalg.norm(d); d = d / L
    q = p - a; s = q @ d; t = s / L; tc = np.clip(t, ts[0], ts[-1]); r = table(tc, ts, rs)
    f = q @ front - (bulge(tc) if bulge else 0.0); w = q @ side; radial = np.sqrt(w * w + (f / flat) ** 2) - r
    end = np.maximum(np.maximum(ts[0] - t, t - ts[-1]) * L, 0.0)
    return np.where(end > 0, np.sqrt(np.maximum(radial, 0) ** 2 + end * end) + np.minimum(radial, 0), radial)

def folds(p, axis, across, amp, wave, seed, lo, hi, centre):
    """Cloth folds running across a limb, strongest at a joint."""
    s = (p - centre) @ axis; w = (p - centre) @ across
    k = np.exp(-((s / np.where(s < 0, lo, hi)) ** 2)); ph = seed * 1.7
    n = np.sin(s * 6.283 / wave + 2.4 * np.sin(w * 21 + ph) + ph) + 0.6 * np.sin(s * 6.283 / (wave * 0.61) - 1.9 * np.sin(w * 15 - ph) + 2.1 * ph)
    return amp * k * n

X = np.array([1.0, 0, 0]); Y = np.array([0, 1.0, 0]); Z = np.array([0, 0, 1.0])
def mirrored(fn, p, k):
    """fn for the left limb, joined with its mirror image."""
    q = p.copy(); q[..., 0] = -q[..., 0]
    return smin(fn(p, 1), fn(q, -1), k)

def suit(p):
    x, y, z = p[..., 0], p[..., 1], p[..., 2]
    ys = [0.80, 0.86, 0.92, 0.99, 1.045, 1.075, 1.14, 1.24, 1.34, 1.40, 1.445, 1.480, 1.510]
    a = table(y, ys, [0.120, 0.158, 0.182, 0.176, 0.156, 0.153, 0.160, 0.174, 0.186, 0.180, 0.146, 0.092, 0.070])
    b = table(y, ys, [0.060, 0.104, 0.124, 0.120, 0.106, 0.103, 0.108, 0.117, 0.122, 0.112, 0.092, 0.076, 0.070])
    c = table(y, ys, [-0.01, -0.010, -0.016, -0.010, 0.000, 0.003, 0.004, 0.006, 0.002, -0.006, -0.014, -0.018, -0.018])
    n = 2.35; e = (np.abs(x / a) ** n + np.abs((z - c) / b) ** n) ** (1 / n)
    tr = (e - 1.0) * np.minimum(a, b) * 0.92; tr = smax(tr, y - 1.500, 0.02); tr = smax(tr, 0.83 - y, 0.05)
    # shoulder blades and chest, a hollow along the spine
    tr = smin(tr, np.minimum(ell(p, (0.070, 1.345, 0.082), (0.074, 0.060, 0.048)), ell(p, (-0.070, 1.345, 0.082), (0.074, 0.060, 0.048))), 0.05)
    tr = smin(tr, np.minimum(ell(p, (0.078, 1.335, -0.080), (0.066, 0.085, 0.045)), ell(p, (-0.078, 1.335, -0.080), (0.066, 0.085, 0.045))), 0.05)
    tr = tr + 0.006 * np.exp(-(x / 0.018) ** 2) * (z < 0) * np.exp(-((y - 1.24) / 0.17) ** 2)
    tr = smin(tr, np.minimum(ell(p, (0.070, 0.925, -0.075), (0.080, 0.085, 0.070)), ell(p, (-0.070, 0.925, -0.075), (0.080, 0.085, 0.070))), 0.05)
    # cloth pulled in by the belt: small pleats above and below it
    ang = np.arctan2(x, z - c)
    pleat = np.exp(-((y - 1.118) / 0.034) ** 2) + 0.7 * np.exp(-((y - 1.018) / 0.030) ** 2)
    tr = tr - 0.0040 * pleat * (np.sin(ang * 13 + 1.3 * np.sin(ang * 3 + 1)) + 0.5 * np.sin(ang * 21 + 2)) - 0.004 * pleat
    tr = tr - 0.0045 * np.exp(-((y - 1.062) / 0.020) ** 4)  # the belt itself
    tr = tr - folds(p, Y, X, 0.0030, 0.075, 2.0, 0.05, 0.10, np.array([0, 1.19, 0]))
    side_f = np.array([0.743, 0.669, 0.0])
    def arm(q, s):
        ts = [-0.10, 0.02, 0.16, 0.34, 0.47, 0.54, 0.60, 0.72, 0.86, 0.985]
        r = limb(q, S0, W0, ts, [0.050, 0.064, 0.063, 0.056, 0.0505, 0.0500, 0.0500, 0.0470, 0.0405, 0.0355], side_f, Z, 1.0)
        elbow = E0
        r = r - folds(q, ARM, Z, 0.0034, 0.043, 1.0 + s, 0.085, 0.085, elbow) - folds(q, ARM, side_f, 0.0026, 0.050, 3.0 + s, 0.05, 0.08, S0 + ARM * 0.10)
        r = r - folds(q, ARM, Z, 0.0024, 0.030, 5.0 + s, 0.09, 0.05, W0 - ARM * 0.045)
        return r
    def leg(q, s):
        hip, knee, ank = (np.array(JOINTS[k]) for k in ("hip", "knee", "ankle"))
        up = limb(q, hip, knee, [-0.10, 0.10, 0.35, 0.65, 0.90, 1.0], [0.086, 0.091, 0.086, 0.073, 0.0645, 0.0635], X, Z, 1.04, lambda t: 0.004 + 0.008 * np.sin(np.pi * np.clip(t, 0, 1)))
        lo = limb(q, knee, ank, [0.0, 0.10, 0.30, 0.55, 0.78, 0.92], [0.0635, 0.0625, 0.0640, 0.0580, 0.0515, 0.0500], X, Z, 1.06, lambda t: -0.014 * np.sin(np.pi * np.clip(t * 1.25, 0, 1)))
        r = smin(up, lo, 0.03)
        r = r - folds(q, Y, X, 0.0042, 0.052, 1.5 + s, 0.10, 0.085, knee) - folds(q, Y, X, 0.0048, 0.042, 4.0 + s, 0.055, 0.11, np.array([0.096, 0.165, 0]))
        return r - folds(q, np.array([0.45, 0.89, 0]), X, 0.0038, 0.062, 2.5 + s, 0.07, 0.07, np.array([0.05, 0.86, 0.05]))
    d = smin(tr, mirrored(leg, p, 0.012), 0.045)
    d = smin(d, mirrored(arm, p, 0.01), 0.055)
    # stand-up collar
    col = np.maximum(np.abs(np.sqrt((x / 0.071) ** 2 + ((z + 0.017) / 0.070) ** 2) - 1.0) * 0.070 - 0.0055, np.abs(y - 1.512 - 0.012 * (z < 0)) - 0.026)
    d = smin(d, col, 0.012)
    # epaulettes, for pulling a driver out by the shoulders
    def ep(q, s):
        u = (q - np.array([0.128, 1.466, -0.012])) @ np.array([0.90, -0.436, 0]); v = (q - np.array([0.128, 1.466, -0.012])) @ np.array([0.436, 0.90, 0]); w = q[..., 2] + 0.012
        return np.maximum(np.maximum(np.abs(u) - 0.045, np.abs(w) - 0.021), np.abs(v) - 0.0075)
    return smin(d, mirrored(ep, p, 0.001), 0.006)

def glove(p):
    """Left glove: cuff over the sleeve, palm, four fingers a little apart, thumb."""
    f, n, t = ARM, PALM, THUMB; at = lambda s, w, h: W0 + f * s + t * w + n * h
    q = p - W0; s = q @ f; w = q @ t; h = q @ n
    cuff = limb(p, W0 - f * 0.078, W0 + f * 0.012, [0.0, 0.25, 0.62, 1.0], [0.0455, 0.0425, 0.0345, 0.0300], t, n, 0.92)
    a = table(s, [-0.02, 0.01, 0.045, 0.085, 0.100], [0.026, 0.031, 0.0415, 0.0430, 0.0400]); b = table(s, [-0.02, 0.01, 0.045, 0.085, 0.100], [0.0235, 0.0210, 0.0175, 0.0150, 0.0135])
    e = (np.abs(w / a) ** 2.6 + np.abs((h - 0.002) / b) ** 2.6) ** (1 / 2.6); palm = smax((e - 1) * b, np.maximum(-0.02 - s, s - 0.096), 0.010)
    d = smin(cuff, palm, 0.014)
    d = smin(d, ell(p, at(0.036, 0.022, 0.012), (0.030, 0.022, 0.018)), 0.016)  # ball of the thumb
    d = smin(d, ell(p, at(0.050, -0.026, 0.009), (0.030, 0.014, 0.012)), 0.014)
    for (w0, w1, w2, w3, l1, l2, l3, r) in [(0.0300, 0.0345, 0.0355, 0.0350, 0.040, 0.026, 0.022, 0.0098), (0.0100, 0.0120, 0.0125, 0.0120, 0.045, 0.029, 0.023, 0.0101),
                                            (-0.0105, -0.0112, -0.0110, -0.0105, 0.041, 0.027, 0.023, 0.0097), (-0.0300, -0.0335, -0.0340, -0.0335, 0.032, 0.021, 0.020, 0.0088)]:
        k0 = 0.088 - 0.12 * abs(w0 - 0.008); k1 = k0 + l1; k2 = k1 + l2; k3 = k2 + l3 - 0.008
        g = smin(cone(p, at(k0 - 0.014, w0, 0.0), at(k1, w1, 0.006), r * 1.06, r), cone(p, at(k1, w1, 0.006), at(k2, w2, 0.014), r, r * 0.95), 0.003)
        g = smin(g, cone(p, at(k2, w2, 0.014), at(k3, w3, 0.022), r * 0.95, r * 0.84), 0.003)
        d = smin(d, g, 0.0045)
    a0, a1, a2, a3 = at(0.024, 0.030, 0.010), at(0.056, 0.055, 0.018), at(0.083, 0.068, 0.022), at(0.102, 0.073, 0.024)
    th = smin(cone(p, a0, a1, 0.0150, 0.0118), cone(p, a1, a2, 0.0118, 0.0106), 0.004); th = smin(th, cone(p, a2, a3, 0.0106, 0.0088), 0.003)
    d = smin(d, th, 0.012)
    return d - 0.0010 * np.exp(-((s + 0.012) / 0.010) ** 2) * np.sin(s * 900)

def boot(p):
    q = p - np.array([0.096, 0.0, 0.0]); a = np.radians(6.0); c, sn = np.cos(a), np.sin(a); q = np.stack([q[..., 0] * c - q[..., 2] * sn, q[..., 1], q[..., 0] * sn + q[..., 2] * c], -1)
    d = smin(ell(q, (0, 0.046, -0.044), (0.0385, 0.052, 0.046)), ell(q, (0.002, 0.050, 0.030), (0.041, 0.047, 0.092)), 0.03)
    d = smin(d, ell(q, (0.004, 0.030, 0.122), (0.0465, 0.034, 0.078)), 0.03)
    shaft = limb(q, (0, 0.070, -0.014), (0, 0.178, -0.018), [0, 0.3, 0.7, 1.0], [0.041, 0.0415, 0.0455, 0.0475], X, Z, 1.10)
    d = smin(d, shaft, 0.03) - 0.0016 * np.exp(-((q[..., 1] - 0.098) / 0.03) ** 2) * np.sin(q[..., 1] * 260 + 2 * np.sin(q[..., 0] * 40))
    sole = np.maximum(np.abs(q[..., 1] - 0.008) - 0.008, table(q[..., 2], [-0.09, -0.075, -0.03, 0.04, 0.115, 0.17, 0.198], [-0.03, 0.020, 0.037, 0.036, 0.048, 0.036, -0.02]) * -1 + np.abs(q[..., 0] - 0.003))
    d = smin(d, sole, 0.006)
    return smax(d, -q[..., 1], 0.004)

def head(p):
    """Bare head with neck, ears and face. Hair comes on top of it."""
    x, y, z = p[..., 0], p[..., 1], p[..., 2]; ax = np.stack([np.abs(x), y, z], -1); el = lambda c, r: ell(ax, c, r)
    d = el((0, 1.700, -0.010), (0.0765, 0.0800, 0.0960))
    d = smin(d, el((0, 1.628, 0.022), (0.0600, 0.0700, 0.0700)), 0.035)
    d = smin(d, el((0.0, 1.570, 0.066), (0.0225, 0.0170, 0.0200)), 0.032)          # chin
    d = smin(d, el((0.044, 1.602, 0.020), (0.0150, 0.0240, 0.0300)), 0.030)         # angle of the jaw
    d = smin(d, el((0.043, 1.652, 0.057), (0.0200, 0.0140, 0.0180)), 0.026)         # cheekbone
    d = smin(d, cone(ax, (0.010, 1.694, 0.0830), (0.046, 1.693, 0.0660), 0.0095, 0.0080), 0.016)  # brow
    d = smax(d, -el((0.0315, 1.676, 0.0985), (0.0180, 0.0125, 0.0200)), 0.012)      # eye sockets
    d = np.minimum(d, el((0.0310, 1.675, 0.0735), (0.0130, 0.0125, 0.0130)))        # eyes
    d = smin(d, el((0.0310, 1.6815, 0.0745), (0.0155, 0.0060, 0.0132)), 0.004)       # upper lid
    d = smin(d, el((0.0310, 1.6680, 0.0730), (0.0150, 0.0045, 0.0125)), 0.004)       # lower lid
    d = smin(d, cone(ax, (0, 1.684, 0.0850), (0, 1.6420, 0.1080), 0.0070, 0.0088), 0.010)  # nose
    d = smin(d, el((0.0098, 1.6365, 0.0975), (0.0072, 0.0062, 0.0095)), 0.006)
    d = smax(d, -el((0.0065, 1.6300, 0.1000), (0.0032, 0.0030, 0.0055)), 0.003)
    d = smin(d, el((0, 1.6120, 0.0830), (0.0240, 0.0062, 0.0105)), 0.007)           # lips
    d = smin(d, el((0, 1.6010, 0.0825), (0.0205, 0.0068, 0.0100)), 0.007)
    d = smax(d, -cone(ax, (0, 1.6068, 0.0960), (0.0230, 1.6060, 0.0850), 0.0014, 0.0010), 0.003)
    d = smin(d, -(-el((0, 1.5895, 0.0790), (0.0200, 0.0055, 0.0060)) - 0.004), 0.01)
    # ears
    q = ax - np.array([0.0775, 1.654, -0.010]); a = 0.35; q = np.stack([q[..., 0] * np.cos(a) - q[..., 2] * np.sin(a) * -1, q[..., 1], q[..., 2] * np.cos(a) - q[..., 0] * np.sin(a)], -1)
    ear = ell(q, (0, 0, 0), (0.0052, 0.0310, 0.0185)); ear = smax(ear, -ell(q, (0.006, 0.004, 0.002), (0.0050, 0.0190, 0.0105)), 0.004)
    d = smin(d, ear, 0.006)
    neck = limb(p, (0, 1.455, -0.022), (0, 1.625, -0.016), [0, 0.45, 1.0], [0.0600, 0.0545, 0.0560], X, Z, 1.05)
    d = smin(d, neck, 0.022)
    return smax(d, 1.470 - y, 0.004)

def scalp(p): return smin(ell(p, (0, 1.700, -0.010), (0.0765, 0.0800, 0.0960)), ell(p, (0, 1.628, 0.022), (0.0600, 0.0700, 0.0700)), 0.035)
def strands(p, k): x, y, z = p[..., 0], p[..., 1], p[..., 2]; return np.sin(np.arctan2(x, y - 1.62) * k + 5 * np.sin(z * 26) + 3 * np.sin(y * 31))
def hair_short(p):
    """Cropped at the sides, longer on top, brushed forward."""
    x, y, z = p[..., 0], p[..., 1], p[..., 2]; top = np.clip((y - 1.735) / 0.040, 0, 1); front = np.clip((z - 0.01) / 0.07, 0, 1)
    d = scalp(p) - 0.0045 - top * (0.013 + 0.010 * front) - 0.0022 * (0.4 + top) * strands(p, 34)
    line = np.where(z > 0.02, 1.722 + 0.012 * np.clip((0.078 - z) / 0.05, -1, 0) - 0.050 * np.clip((np.abs(x) - 0.050) / 0.022, 0, 1), 0)
    side = 1.668 - 0.075 * np.clip((-z - 0.012) / 0.055, 0, 1); keep = np.maximum(np.where(z > 0.02, line - y, side - y), z - 0.094)
    d = smax(d, keep * 0.85, 0.006)
    return smax(d, -(np.abs(np.abs(x) - 0.078) - 0.012) * 0 - 1, 0.001)
def hair_tied(p):
    """Drawn back tight, with a short plait at the neck."""
    x, y, z = p[..., 0], p[..., 1], p[..., 2]
    d = scalp(p) - 0.0075 - 0.0016 * strands(p, 30)
    line = np.where(z > 0.02, 1.728 - 0.050 * np.clip((np.abs(x) - 0.040) / 0.03, 0, 1), 1.678 - 0.092 * np.clip((-z - 0.006) / 0.050, 0, 1))
    d = smax(d, (line - y) * 0.85, 0.006)
    d = smin(d, ell(p, (0, 1.690, -0.112), (0.0260, 0.0250, 0.0220)), 0.012)
    for i in range(6): d = smin(d, ell(p, (0.004 * (-1) ** i, 1.665 - 0.026 * i, -0.122 - 0.004 * np.sin(i)), (0.0185 - 0.0016 * i, 0.0190, 0.0165 - 0.0012 * i)), 0.006)
    return d

def hans(p):
    """Head restraint: a collar round the neck and two legs over the chest, under the belts."""
    x, y, z = p[..., 0], p[..., 1], p[..., 2]; ax = np.stack([np.abs(x), y, z], -1)
    ring = np.sqrt((x / 0.118) ** 2 + ((z + 0.020) / 0.105) ** 2) - 1.0; h = 1.500 + 0.022 * np.clip(-(z + 0.02) / 0.09, 0, 1)
    d = np.maximum(np.abs(ring) * 0.105 - 0.0085, np.abs(y - h) - 0.030 - 0.018 * np.clip(-(z + 0.02) / 0.09, 0, 1)); d = np.maximum(d, z - 0.035)
    ctrl = np.array([(0.114, 1.500, -0.020), (0.112, 1.497, 0.030), (0.102, 1.462, 0.082), (0.092, 1.412, 0.116), (0.086, 1.362, 0.128)])
    t = np.linspace(0, 1, 25); arc = np.stack([table(t, np.linspace(0, 1, 5), ctrl[:, i]) for i in range(3)], 1)
    for a, b in zip(arc[:-1], arc[1:]):
        u = b - a; L = np.linalg.norm(u); u = u / L; n = np.cross(u, X); n /= np.linalg.norm(n); q = ax - a; t = np.clip(q @ u, 0, L); r = q - t[..., None] * u
        d = np.minimum(d, np.maximum(np.maximum(np.abs(r @ n) - 0.0065, np.abs(r @ np.cross(n, u)) - 0.0230), np.linalg.norm(r, axis=-1) - 0.026))
    return d

def wheel(p):
    """Steering wheel of a car that has none of its own, centred on the hub, the driver on the -z side."""
    x, y, z = np.abs(p[..., 0]), p[..., 1], p[..., 2]; q = np.stack([x, y, z], -1)
    grip = limb(q, (0.140, -0.062, -0.002), (0.134, 0.052, 0.000), [0, 0.5, 1.0], [0.0160, 0.0140, 0.0150], Z, X, 0.9)
    body = np.maximum(np.maximum(x - 0.106, np.abs(y + 0.004) - 0.056), np.abs(z - 0.002) - 0.0135) - 0.004
    d = smin(grip, body, 0.022); d = smin(d, cone(q, (0.100, 0.072, 0.0), (0.0, 0.080, 0.0), 0.0100, 0.0095), 0.016); d = smin(d, cone(q, (0.105, -0.070, 0.0), (0.060, -0.074, 0.0), 0.0095, 0.0090), 0.016)
    d = np.minimum(d, np.maximum(np.maximum(x - 0.062, np.abs(y - 0.010) - 0.030), np.abs(z + 0.018) - 0.0035))
    for cx, cy in ((0.030, -0.040), (0.074, 0.022), (0.078, -0.022), (0.0, -0.044)): d = np.minimum(d, np.maximum(np.hypot(x - cx, y - cy) - 0.0105, np.abs(z + 0.020) - 0.008))
    return np.minimum(d, np.maximum(np.hypot(p[..., 0], y) - 0.026, np.abs(z - 0.035) - 0.026))
def headrest(p):
    """The padded surround behind and beside the helmet, lifted out before the driver can get up. Origin in the middle of its rear."""
    x, y, z = np.abs(p[..., 0]), p[..., 1], p[..., 2]; r = np.where(z < 0, np.sqrt(x * x + (z * 1.0) ** 2) - 0.165, x - 0.165 - 0.045 * np.clip(z / 0.36, 0, 1))
    tall = 0.060 - 0.020 * np.clip(z / 0.36, 0, 1); d = np.maximum(np.maximum(np.abs(r) - 0.024, np.abs(y) - tall), z - 0.36)
    return d - 0.008
def cloth(p):
    """A balaclava or a pair of gloves, bunched in a fist."""
    x, y, z = p[..., 0], p[..., 1], p[..., 2]; d = smin(ell(p, (0, 0, 0), (0.034, 0.030, 0.050)), ell(p, (0.008, -0.045, 0.012), (0.030, 0.052, 0.026)), 0.03); d = smin(d, ell(p, (-0.012, -0.055, -0.018), (0.024, 0.048, 0.020)), 0.02)
    return d - 0.0035 * np.sin(x * 130 + 3 * np.sin(y * 60)) * np.sin(y * 90 + z * 70)
