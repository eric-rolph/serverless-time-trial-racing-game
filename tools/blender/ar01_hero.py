"""Build the AR-01 body and write the files that the game loads.

    blender -b --factory-startup -P tools/blender/ar01_hero.py -- [--preview FOLDER]

Car space: +X left, +Y up, +Z to the nose, in metres. Every part is a smooth loft or a
rounded plate that is computed at two levels: "near" for the player's car and "far" for
rivals, with the same outline. The game splits the body into loose parts by position
(sideDamageParts in car.js), so parts have to stay inside their boxes.
"""
import base64
from collections import defaultdict
import json
import math
from pathlib import Path
import struct
import sys

import bmesh
import bpy
from mathutils import Vector
import numpy as np

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
OUT_GLB = REPO / "worker/public/models/ar01_body.glb"
HELMET_GLB = REPO / "worker/public/models/f1_helmet.glb"
OUT_REAR_JS = REPO / "worker/public/js/ar01-mesh.js"
OUT_BLEND = HERE / "AR-01-Hero.blend"

COLOURS = {
    "scarlet": "b3122f", "obsidian": "0e1117", "carbon": "22262e", "carbon_matte": "14171d",
    "ceramic": "f4f6f9", "titanium": "b6c0ca", "heat_titanium": "5a6584", "lining": "14161c",
    "radiator": "1b2029", "brake": "ff1a14", "rain": "ff1418", "drl": "e2f8ff", "tcam_accent": "f2cf1d",
}
SIDES = (-1, 1)
# Anchors, the same names and numbers as in worker/public/js/car-size.js: parts are tied to these.
HUB_F, HUB_R, HUB_X = 1.30, -1.30, 0.84
HUB_Y = 0.026  # height of the front wheels while the car stands still


class Level:
    """One level of detail: how finely lofts and plates are cut, and which small parts exist."""

    def __init__(self, name, scale, small_parts):
        self.name, self.scale, self.small_parts = name, scale, small_parts

    def n(self, count, least=6, even=False):
        value = max(least, round(count * self.scale))
        return value + value % 2 if even else value


NEAR, FAR = Level("near", 1.0, True), Level("far", 0.52, False)
level = NEAR


# --- Curves -----------------------------------------------------------------

def smooth(a, b, v):
    t = min(1.0, max(0.0, (v - a) / (b - a)))
    return t * t * (3 - 2 * t)


class Table:
    """Rows of numbers over z, joined by a curve without corners."""

    def __init__(self, columns, rows):
        self.columns = columns.split()
        self.z = np.array([r[0] for r in rows], float)
        self.v = np.array([r[1:] for r in rows], float)
        if self.z[0] > self.z[-1]:
            self.z, self.v = self.z[::-1], self.v[::-1]
        step = np.diff(self.z)[:, None]
        slope = np.diff(self.v, axis=0) / step
        self.m = np.empty_like(self.v)
        self.m[0], self.m[-1] = slope[0], slope[-1]
        self.m[1:-1] = (slope[:-1] * step[1:] + slope[1:] * step[:-1]) / (step[1:] + step[:-1])

    def __call__(self, z):
        i = int(np.clip(np.searchsorted(self.z, z) - 1, 0, len(self.z) - 2))
        h = self.z[i + 1] - self.z[i]
        t = min(1.0, max(0.0, (z - self.z[i]) / h))
        a, b = self.v[i], self.v[i + 1]
        value = ((1 + 2 * t) * (1 - t) ** 2 * a + t * (1 - t) ** 2 * h * self.m[i]
                 + t * t * (3 - 2 * t) * b + t * t * (t - 1) * h * self.m[i + 1])
        return dict(zip(self.columns, value))


def spline(points, count):
    """Even points along a smooth curve through the given ones."""
    p = np.array(points, float)
    p = np.vstack([2 * p[0] - p[1], p, 2 * p[-1] - p[-2]])
    out = []
    for i in range(1, len(p) - 2):
        for t in np.linspace(0, 1, 24, endpoint=False):
            a, b, c, d = p[i - 1], p[i], p[i + 1], p[i + 2]
            out.append(0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t ** 3))
    out = np.array(out + [p[-2]])
    s = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(out, axis=0), axis=1))])
    at = np.linspace(0, s[-1], count)
    return np.stack([np.interp(at, s, out[:, k]) for k in range(out.shape[1])], axis=1)


def outline(corners, arc_step=0.30):
    """Closed polygon with a round corner of the given radius at every point (a, b, radius)."""
    pts = []
    n = len(corners)
    arc_step /= level.scale ** 0.8
    for i in range(n):
        p = np.array(corners[i][:2], float)
        a, b = np.array(corners[i - 1][:2], float) - p, np.array(corners[(i + 1) % n][:2], float) - p
        la, lb = np.linalg.norm(a), np.linalg.norm(b)
        a, b = a / la, b / lb
        half = math.acos(max(-1.0, min(1.0, float(a @ b)))) / 2
        cut = min(corners[i][2] / math.tan(half), 0.48 * la, 0.48 * lb)
        turn = math.pi - 2 * half
        radius = cut * math.tan(half)
        steps = max(2 if radius > 0.03 else 1, round(turn / arc_step))
        centre = p + (a + b) / np.linalg.norm(a + b) * (radius / math.sin(half))
        start = p + a * cut - centre
        sign = math.copysign(1.0, a[0] * b[1] - a[1] * b[0])
        for k in range(steps + 1):
            w = -sign * turn * k / steps
            pts.append(centre + np.array([start[0] * math.cos(w) - start[1] * math.sin(w), start[0] * math.sin(w) + start[1] * math.cos(w)]))
    return np.array(pts)


# --- Meshes -----------------------------------------------------------------

def to_bl(p):
    return Vector((p[0], -p[2], p[1]))


def add_mesh(name, mat, verts, faces, group="Body", outward=None):
    data = bpy.data.meshes.new(name)
    bm = bmesh.new()
    vs = [bm.verts.new(to_bl(p)) for p in verts]
    for f in faces:
        try:
            bm.faces.new([vs[i] for i in f])
        except ValueError:
            pass
    bmesh.ops.remove_doubles(bm, verts=bm.verts[:], dist=2e-5)
    bmesh.ops.dissolve_degenerate(bm, dist=1e-5, edges=bm.edges[:])
    if outward is None:
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    else:
        want = to_bl(outward)
        for f in bm.faces:
            f.normal_update()
            if f.normal.dot(want) < 0:
                f.normal_flip()
    bmesh.ops.triangulate(bm, faces=bm.faces[:], quad_method="SHORT_EDGE", ngon_method="BEAUTY")
    bm.to_mesh(data)
    bm.free()
    data.polygons.foreach_set("use_smooth", [True] * len(data.polygons))
    data.materials.append(bpy.data.materials[mat])
    coll_name = f"{group}_{level.name}"
    coll = bpy.data.collections.get(coll_name)
    if coll is None:
        coll = bpy.data.collections.new(coll_name)
        bpy.context.scene.collection.children.link(coll)
    obj = bpy.data.objects.new(f"{name}_{level.name}", data)
    coll.objects.link(obj)
    return obj


def loft(name, mat, rings, front=True, back=True, group="Body"):
    count = len(rings[0])
    verts = [tuple(p) for r in rings for p in r]
    faces = []
    for r in range(len(rings) - 1):
        a, b = r * count, (r + 1) * count
        faces += [(a + k, a + (k + 1) % count, b + (k + 1) % count, b + k) for k in range(count)]
    for on, r in ((front, 0), (back, len(rings) - 1)):
        if on:
            verts.append(tuple(np.mean(np.array(rings[r], float), axis=0)))
            faces += [(len(verts) - 1, r * count + k, r * count + (k + 1) % count) for k in range(count)]
    return add_mesh(name, mat, verts, faces, group)


def ring(z, cx=0.0, cy=0.0, rx=0.1, top=0.1, bot=0.1, nt=2.6, nb=3.0, pinch=0.0, dip=0.0, skew=0.0,
         ridge=0.0, foot=0.0, segs=32, shear=None):
    """Cross-section with its own height and squareness above and below the widest line."""
    pts = []
    for k in range(segs):
        a = k / segs * math.tau
        c, s = math.cos(a), math.sin(a)
        n, h = (nt, top) if s >= 0 else (nb, bot)
        sx = math.copysign(abs(c) ** (2 / n), c)
        sy = math.copysign(abs(s) ** (2 / n), s)
        up = max(0.0, sy)
        x = sx * rx * (1 - pinch * up)
        y = cy + sy * h - dip * (1 - min(1.0, (sx / 0.85) ** 2)) * up
        y += ridge * math.exp(-(x / 0.034) ** 2) * up
        x += math.copysign(foot * math.exp(-(sy + 1) * h / 0.030), sx) if s < 0 else 0.0
        x += cx + skew * sy
        pts.append((x, y, z + (shear(x, y) if shear else 0.0)))
    return pts


def plate(name, mat, edge, at, thick, rim=None, inner=(0.66, 0.33), group="Body", centre=None, soft=False):
    """A sheet with rounded rims (two steps when `soft`). `edge` is its outline, `at` puts it in space."""
    edge = np.array(edge, float)
    if (edge[:, 0] * np.roll(edge[:, 1], -1) - edge[:, 1] * np.roll(edge[:, 0], -1)).sum() < 0:
        edge = edge[::-1]
    rim = thick * 0.5 if rim is None else rim
    side = np.roll(edge, -1, axis=0) - np.roll(edge, 1, axis=0)
    inward = np.stack([-side[:, 1], side[:, 0]], axis=1)
    inward /= np.maximum(1e-9, np.linalg.norm(inward, axis=1))[:, None]
    mid = edge.mean(axis=0) if centre is None else np.array(centre, float)
    loops = [(edge, 0.0)]
    for d, h in (((0.25, 0.66), (1.0, 1.0)) if soft and level.scale > 0.8 else ((1.0, 1.0),)):
        loops.append((edge + inward * rim * d, h))
    flat = loops[-1][0]
    loops += [(mid + (flat - mid) * f, 1.0) for f in inner] + [(mid[None, :], 1.0)]

    def place(p, h, face):
        e = 1e-3
        m = np.array(at(p[0], p[1]), float)
        n = np.cross(np.array(at(p[0] + e, p[1])) - m, np.array(at(p[0], p[1] + e)) - m)
        return tuple(m + n / max(1e-12, np.linalg.norm(n)) * (thick * 0.5 * h * face))

    count = len(edge)
    verts, faces = [], []
    for face in (1, -1):
        base = []
        for pts, h in loops:
            base.append(len(verts))
            verts += [place(p, h, face) for p in pts]
        for a, b in zip(base[:-2], base[1:-1]):
            faces += [(a + k, a + (k + 1) % count, b + (k + 1) % count, b + k) for k in range(count)]
        faces += [(base[-2] + k, base[-2] + (k + 1) % count, base[-1]) for k in range(count)]
    return add_mesh(name, mat, verts, faces, group)


def tube(name, mat, path, radii, segs=16, steps=None, group="Body"):
    count = steps or len(path)
    p = spline(path, count) if steps else np.array(path, float)
    r = np.array(radii, float)
    if r.ndim == 1:
        r = np.tile(r, (2, 1))
    r = np.stack([np.interp(np.linspace(0, 1, count), np.linspace(0, 1, len(r)), r[:, k]) for k in (0, 1)], axis=1)
    rings = []
    for i in range(count):
        t = p[min(i + 1, count - 1)] - p[max(i - 1, 0)]
        t /= np.linalg.norm(t)
        right = np.cross(t, (0, 1, 0) if abs(t[1]) < 0.92 else (0, 0, 1))
        right /= np.linalg.norm(right)
        up = np.cross(right, t)
        rings.append([tuple(p[i] + right * r[i][0] * math.cos(a) + up * r[i][1] * math.sin(a))
                      for a in np.linspace(0, math.tau, segs, endpoint=False)])
    return loft(name, mat, rings, group=group)


def foil(half_points, thick, camber):
    """Wing section, chord 1: leading edge at 0, trailing edge at 1, y up."""
    f = (1 - np.cos(np.linspace(0, math.pi, half_points))) / 2
    f = 0.6 * f + 0.4 * np.linspace(0, 1, half_points) ** 1.35
    t = 5 * thick * (0.2969 * np.sqrt(f) - 0.126 * f - 0.3516 * f ** 2 + 0.2843 * f ** 3 - 0.1036 * f ** 4) + 0.006 * f
    c = camber * 4 * f * (1 - f)
    return np.concatenate([np.stack([f, c + t], 1), np.stack([f, c - t], 1)[::-1][:-1]])


def wing(name, mat, stations, thick, camber, group="Body"):
    """Loft along x. A station is (x, z and y of the leading edge, chord, angle in radians)."""
    section = foil(level.n(11, 6), 1.0, 0.0)
    rings = []
    for x, z, y, chord, angle in stations:
        body = section[:, 1] * thick + camber * 4 * section[:, 0] * (1 - section[:, 0])
        back, up = section[:, 0] * chord, body * chord
        c, s = math.cos(angle), math.sin(angle)
        rings.append([(x, y + b * s + u * c, z - b * c + u * s) for b, u in zip(back, up)])
    return loft(name, mat, rings, group=group)


def mark(name, mat, points, outward, group="Rear"):
    return add_mesh(name, mat, points, [tuple(range(len(points)))], group, outward)


# --- Nose, cockpit rim and lower tub ----------------------------------------

NOSE = Table("cy rx top bot nt nb pinch dip", [
    (HUB_F + 1.080, -0.006, 0.112, 0.0280, 0.0280, 2.5, 2.4, 0.03, 0.000),
    (HUB_F + 0.900, 0.026, 0.130, 0.0500, 0.0380, 2.6, 2.6, 0.06, 0.001),
    (HUB_F + 0.680, 0.068, 0.146, 0.0710, 0.0560, 2.8, 3.0, 0.08, 0.003),
    (HUB_F + 0.440, 0.112, 0.162, 0.0900, 0.0780, 3.0, 3.4, 0.09, 0.004),
    (HUB_F + 0.200, 0.146, 0.184, 0.1130, 0.1020, 3.2, 3.8, 0.09, 0.005),
    (HUB_F, 0.160, 0.208, 0.1400, 0.1240, 3.3, 4.2, 0.08, 0.005),
    (1.120, 0.161, 0.254, 0.1715, 0.1610, 3.4, 4.6, 0.07, 0.006),
    (0.960, 0.168, 0.299, 0.2003, 0.2133, 3.5, 4.7, 0.06, 0.005),
    (0.840, 0.182, 0.318, 0.2140, 0.2550, 3.6, 4.8, 0.05, 0.004),
    (0.660, 0.192, 0.338, 0.2180, 0.2680, 3.6, 4.8, 0.04, 0.002),
])
NOSE_ROUND, NOSE_TIP = HUB_F + 1.080, HUB_F + 1.158


def nose_ring(z, segs):
    s = NOSE(min(z, NOSE_ROUND))
    if z > NOSE_ROUND:  # the last centimetres close like the end of an egg
        f = math.sqrt(max(0.0, 1 - ((z - NOSE_ROUND) / (NOSE_TIP - NOSE_ROUND)) ** 2))
        s["cy"] += -0.004 * (1 - f)
        for k in ("rx", "top", "bot"):
            s[k] *= max(0.02, f)
    return ring(z, segs=segs, **s)


def in_nose(p):
    """Whether a point lies inside the nose or the tub behind it."""
    s = NOSE(p[2])
    up = p[1] >= s["cy"]
    h, n = (abs(p[1] - s["cy"]) / s["top" if up else "bot"], s["nt" if up else "nb"])
    if h >= 1:
        return False
    return abs(p[0]) < s["rx"] * (1 - h ** n) ** (1 / n) * (1 - (s["pinch"] * h if up else 0))


def nose_under(x, z):
    """Height of the underside of the nose."""
    s = NOSE(z)
    return s["cy"] - s["bot"] * max(0.0, 1 - (abs(x) / s["rx"]) ** s["nb"]) ** (1 / s["nb"])


def build_nose():
    segs = level.n(44, 20, True)
    tip = [NOSE_ROUND + (NOSE_TIP - NOSE_ROUND) * math.sin(a) for a in np.linspace(math.pi / 2, 0, level.n(9, 5))]
    zs = tip + list(np.linspace(NOSE_ROUND, 0.660, level.n(36, 18)))[1:]
    loft("Nose_Monocoque", "scarlet", [nose_ring(z, segs) for z in zs])

    # The two small cameras at its sides, each on a stub that grows out of the skin.
    for s in SIDES:
        z0, y0, x0 = HUB_F + 0.275, 0.196, 0.205
        loft(f"Nose_CamPod_{s}", "obsidian", [ring(z0 + z, s * x0, y0, r * 0.86, r, r, 2.3, 2.3, segs=level.n(14, 8))
                                              for z, r in ((0.056, 0.004), (0.050, 0.010), (0.036, 0.0155), (0.008, 0.018), (-0.028, 0.0165), (-0.052, 0.012), (-0.055, 0.007))])
        section = foil(level.n(7, 5), 0.20, 0.0)
        loft(f"Nose_CamStub_{s}", "obsidian", [[(s * x, y0 - 0.012 * (x0 - x) / 0.06 + t * c, z0 + 0.026 - f * c) for f, t in section]
                                               for x, c in ((0.128, 0.078), (0.160, 0.064), (0.176, 0.052), (x0, 0.048))])

    keel = Table("cy rx top bot nt nb", [
        (0.985, -0.142, 0.070, 0.010, 0.012, 2.6, 2.6), (0.930, -0.136, 0.180, 0.026, 0.020, 3.0, 3.4), (0.870, -0.095, 0.272, 0.082, 0.061, 3.4, 4.6),
        (0.80, -0.008, 0.312, 0.165, 0.148, 3.6, 4.8), (0.15, -0.008, 0.348, 0.165, 0.152, 3.6, 5.0),
        (-0.48, 0.005, 0.342, 0.205, 0.158, 3.6, 4.8)])
    loft("Survival_Keel", "carbon", [ring(z, segs=level.n(28, 16, True), **keel(z)) for z in [*np.linspace(0.985, 0.80, level.n(7, 5)), *np.linspace(0.80, -0.48, level.n(9, 6))[1:]]])

    rim = Table("cx cy rx top bot nt nb", [
        (1.02, 0.165, 0.195, 0.042, 0.105, 0.120, 3.0, 3.6), (0.78, 0.258, 0.238, 0.058, 0.145, 0.175, 3.2, 3.8),
        (0.48, 0.318, 0.258, 0.060, 0.148, 0.185, 3.0, 3.8), (0.06, 0.330, 0.285, 0.058, 0.152, 0.192, 3.0, 3.8),
        (-0.32, 0.260, 0.302, 0.056, 0.134, 0.190, 2.8, 3.8), (-0.62, 0.196, 0.246, 0.044, 0.084, 0.135, 2.6, 3.6), (-0.82, 0.150, 0.210, 0.032, 0.045, 0.095, 2.4, 3.2)])
    for s in SIDES:
        rings = []
        for z in np.linspace(1.02, -0.82, level.n(32, 14)):
            k = rim(z)
            k["cx"] *= s
            rings.append(ring(z, pinch=0.06, skew=-s * 0.015, segs=level.n(28, 16, True), **k))
        loft(f"Cockpit_Coaming_{s}", "scarlet", rings)
        pad = Table("cx cy rx top bot", [(0.04, 0.270, 0.275, 0.031, 0.130, 0.18), (-0.24, 0.272, 0.280, 0.036, 0.145, 0.17)])
        rings = []
        for z in np.linspace(0.04, -0.24, 5):
            k = pad(z)
            k["cx"] *= s
            rings.append(ring(z, nt=3.0, nb=3.0, segs=14, **k))
        loft(f"Cockpit_Pad_{s}", "lining", rings)
    plate("Cockpit_Floor", "lining", outline([(-0.28, 0.04, 0.01), (0.28, 0.04, 0.01), (0.28, 0.76, 0.01), (-0.28, 0.76, 0.01)]),
          lambda x, z: (x, 0.170, z), 0.060, 0.005, inner=())


# --- Sidepods ---------------------------------------------------------------

POD = Table("cx cy rx top bot nt nb pinch dip", [
    (0.585, 0.505, 0.230, 0.253, 0.114, 0.060, 4.4, 2.7, 0.04, 0.003),
    (0.300, 0.528, 0.214, 0.272, 0.147, 0.112, 4.2, 2.6, 0.06, 0.016),
    (-0.140, 0.502, 0.178, 0.266, 0.147, 0.150, 3.7, 2.6, 0.10, 0.026),
    (-0.660, 0.405, 0.118, 0.217, 0.129, 0.152, 3.3, 2.7, 0.14, 0.022),
    (-1.180, 0.252, 0.078, 0.140, 0.095, 0.128, 2.9, 2.8, 0.12, 0.008),
    (-1.480, 0.160, 0.072, 0.082, 0.070, 0.100, 2.6, 2.6, 0.08, 0.002),
    (-1.780, 0.090, 0.068, 0.030, 0.034, 0.050, 2.4, 2.4, 0.04, 0.000),
])
# The dark body below the pod. It stands well inside the painted flank and runs out into the floor.
LOWER = Table("outer top nt", [
    (0.520, 0.440, 0.100, 2.4), (0.470, 0.535, 0.105, 2.6), (0.380, 0.602, 0.110, 2.8), (0.240, 0.645, 0.110, 3.0),
    (0.050, 0.655, 0.105, 3.0), (-0.200, 0.652, 0.095, 3.0), (-0.450, 0.628, 0.080, 3.0), (-0.800, 0.500, 0.065, 3.0),
    (-1.240, 0.350, 0.050, 3.0), (-1.680, 0.165, 0.030, 3.0),
])


def pod_ring(z, s, segs):
    k = POD(z)
    k["cx"] *= s
    return ring(z, skew=-s * 0.030, segs=segs, **k)


def pod_top(x, z):
    pts = [p for p in pod_ring(z, 1, 96) if p[1] >= POD(z)["cy"]]
    pts.sort()
    return float(np.interp(x, [p[0] for p in pts], [p[1] for p in pts]))


def inlet_rings(s, segs):
    """Outer edge, rolled lip, then the duct that narrows to the radiator."""
    k = POD(0.585)
    path = [(0.560, 0.0015, 0.0), (0.590, 0.0035, 0.3), (0.612, 0.0030, 0.8), (0.626, -0.001, 1.0), (0.633, -0.008, 1.0),
            (0.632, -0.016, 1.0), (0.622, -0.024, 1.0), (0.602, -0.032, 0.7), (0.555, -0.0485, 0.0)]
    if level.scale < 0.8:
        path = path[::2]
    out = []
    for z, grow, lean in path:
        f = min(1.0, max(0.0, -grow / 0.0485))
        out.append(ring(
            z, s * k["cx"], k["cy"] + (0.246 - k["cy"]) * f, k["rx"] + grow, k["top"] + grow * 1.05,
            k["bot"] + (grow if grow > 0 else 0.0), k["nt"] + (2.8 - k["nt"]) * f, 2.7, 0.04 * (1 - f), 0.0, -s * 0.030 * (1 - f),
            segs=segs, shear=lambda x, y, lean=lean: lean * (0.30 * (y - 0.245) - 0.13 * (abs(x) - 0.505))))
    return out


def build_sidepods():
    segs = level.n(44, 22, True)
    for s in SIDES:
        zs = np.concatenate([np.linspace(0.585, 0.30, level.n(7, 4)), np.linspace(0.30, -1.78, level.n(36, 18))[1:]])
        loft(f"Sidepod_Body_{s}", "scarlet", [pod_ring(z, s, segs) for z in zs], front=False)
        loft(f"Sidepod_Inlet_{s}", "carbon", inlet_rings(s, segs), front=False, back=False)

        rings = []
        for z in [0.524, 0.518, 0.505] + list(np.linspace(0.480, -1.680, level.n(23, 12))):
            k = LOWER(min(z, 0.520))
            squeeze = {0.524: 0.10, 0.518: 0.55, 0.505: 0.85}.get(z, 1.0)
            inner = 0.200 if z > -1.0 else 0.200 - (-1.0 - z) * 0.18
            half = (k["outer"] - inner) / 2
            rings.append(ring(z, s * (inner + half), -0.030, half * squeeze, k["top"] + 0.030, 0.104, k["nt"], 5.0,
                              foot=0.020 * squeeze, segs=level.n(26, 14, True)))
        loft(f"Sidepod_Undercut_{s}", "obsidian", rings)

        if not level.small_parts:
            continue
        for g in range(6):  # cooling slats behind the lettering on the deck
            z0 = -0.400 - g * 0.070
            wide = 0.150 - g * 0.010
            x0 = POD(z0)["cx"] + 0.030

            def slat(x, z, z0=z0):
                back = (z0 + 0.022 - z) / 0.044
                return (s * x, pod_top(x, z) - 0.004 + 0.013 * back, z)
            plate(f"Sidepod_Slat_{s}_{g}", "obsidian", outline([
                (x0 - wide / 2, z0 + 0.026, 0.008), (x0 + wide / 2, z0 + 0.012, 0.008),
                (x0 + wide / 2 - 0.006, z0 - 0.018, 0.012), (x0 - wide / 2 + 0.006, z0 - 0.022, 0.012)], 0.5), slat, 0.004, inner=())


# --- Engine cover, air intake, spine and camera -----------------------------

ENGINE = Table("cy rx top bot nt nb pinch ridge", [
    (-0.34, 0.24, 0.332, 0.538, 0.34, 2.40, 4.0, 0.56, 0.000), (-0.62, 0.23, 0.312, 0.540, 0.34, 2.30, 4.0, 0.58, 0.004),
    (-1.06, 0.18, 0.248, 0.415, 0.28, 2.20, 3.6, 0.54, 0.014), (-1.54, 0.13, 0.168, 0.258, 0.23, 2.35, 3.2, 0.40, 0.012),
    (-1.92, 0.12, 0.114, 0.152, 0.18, 2.50, 3.0, 0.22, 0.004), (-2.13, 0.12, 0.070, 0.086, 0.11, 2.50, 2.8, 0.10, 0.000),
])


def build_engine_cover():
    segs = level.n(44, 22, True)
    loft("Engine_Cover", "scarlet", [ring(z, segs=segs, **ENGINE(z)) for z in np.linspace(-0.34, -2.13, level.n(40, 18))])

    # The spine: a blade that grows out of the cover in one curve and has a soft root.
    crest = spline([(-0.50, 0.764), (-0.72, 0.768), (-1.02, 0.746), (-1.30, 0.700), (-1.55, 0.628), (-1.73, 0.532), (-1.835, 0.420), (-1.860, 0.330)], level.n(34, 14))
    rings = []
    for z, y in crest:
        k = ENGINE(z)
        root = min(y - 0.004, k["cy"] + k["top"] - 0.035)
        h, ring_pts = y - root, []
        levels = np.linspace(0, 1, level.n(9, 5))
        width = lambda t: 0.0068 + 0.034 * (1 - t) ** 3.2
        for t in levels:
            ring_pts.append((width(t), root + h * t * 0.985, z))
        ring_pts += [(0.0050, y - 0.0012, z), (0.0, y, z), (-0.0050, y - 0.0012, z)]
        for t in levels[::-1]:
            ring_pts.append((-width(t), root + h * t * 0.985, z))
        rings.append(ring_pts)
    loft("Engine_Spine", "scarlet", rings)

    hoop = dict(nt=2.2, nb=3.0)
    segs = level.n(32, 18, True)
    loft("Airbox_Lip", "carbon", [
        ring(-0.495, 0, 0.648, 0.096, 0.110, 0.064, pinch=0.40, segs=segs, **hoop),
        ring(-0.400, 0, 0.655, 0.118, 0.115, 0.069, pinch=0.39, segs=segs, **hoop),
        ring(-0.345, 0, 0.658, 0.128, 0.115, 0.070, pinch=0.38, segs=segs, **hoop),
        ring(-0.318, 0, 0.658, 0.125, 0.112, 0.069, pinch=0.38, segs=segs, **hoop),
        ring(-0.304, 0, 0.658, 0.118, 0.106, 0.065, pinch=0.38, segs=segs, **hoop),
        ring(-0.302, 0, 0.658, 0.110, 0.099, 0.060, pinch=0.38, segs=segs, **hoop),
        ring(-0.316, 0, 0.658, 0.104, 0.094, 0.055, pinch=0.38, segs=segs, **hoop),
        ring(-0.390, 0, 0.657, 0.098, 0.089, 0.051, pinch=0.38, segs=segs, **hoop),
    ], front=False, back=False)
    loft("Airbox_Core", "radiator", [
        ring(-0.372, 0, 0.657, 0.101, 0.092, 0.054, pinch=0.37, segs=16, **hoop),
        ring(-0.400, 0, 0.656, 0.099, 0.090, 0.052, pinch=0.37, segs=16, **hoop)])
    plate("Airbox_Divider", "carbon", outline([(-0.318, 0.598, 0.006), (-0.392, 0.598, 0.006), (-0.392, 0.750, 0.006), (-0.318, 0.750, 0.006)], 0.6),
          lambda z, y: (0, y, z), 0.012, inner=())
    plate("TCam_Stem", "carbon", outline([(-0.455, 0.745, 0.01), (-0.575, 0.745, 0.01), (-0.552, 0.888, 0.01), (-0.482, 0.888, 0.01)], 0.5),
          lambda z, y: (0, y, z), 0.026, 0.010, inner=())
    wing("TCam_Bar", "tcam_accent", [(x, -0.483 - 0.012 * (x / 0.15) ** 2, 0.888, 0.066 - 0.010 * (x / 0.15) ** 2, 0.0)
                                     for x in np.linspace(-0.150, 0.150, level.n(12, 6))], 0.34, 0.0)
    for s in SIDES:
        loft(f"TCam_Lens_{s}", "obsidian", [ring(z, s * 0.132, 0.888, r, r, r, 2.0, 2.0, segs=12)
                                            for z, r in ((-0.468, 0.007), (-0.472, 0.013), (-0.548, 0.013), (-0.552, 0.007))])


# --- Front wing -------------------------------------------------------------

WING_TIP = 0.62   # where the three elements meet the wall at the end


def front_wing_station(x):
    """Leading edge, chord and angle of the three elements at one place along the span."""
    a = abs(x)
    t = a / WING_TIP
    mid = smooth(0.08, 0.40, a) * (1 - 0.30 * smooth(0.44, WING_TIP, a))
    out = [(HUB_F + 1.190 - 0.200 * t ** 1.7, -0.118 + 0.040 * smooth(0.12, WING_TIP, a), 0.270 - 0.050 * t, 0.040 + 0.030 * mid)]
    for chord, angle, rise in ((0.158 - 0.008 * t, 0.10 + 0.24 * mid, 0.0165), (0.122 - 0.010 * t, 0.17 + 0.42 * mid, 0.0145)):
        z, y, c, w = out[-1]
        out.append((z - c * math.cos(w) + 0.015, y + c * math.sin(w) + rise, chord, angle))
    return out


FW_SECTION = ((0.088, -0.030), (0.100, -0.045), (0.105, -0.050))  # thickness and camber of the three


def fw_on(x, i, f, side=1):
    """A point on the upper (or lower) side of element i, f along its chord: (z, y)."""
    z, y, c, w = front_wing_station(x)[i]
    thick, camber = FW_SECTION[i]
    t = 5 * thick * (0.2969 * math.sqrt(f) - 0.126 * f - 0.3516 * f ** 2 + 0.2843 * f ** 3 - 0.1036 * f ** 4)
    u = side * t + camber * 4 * f * (1 - f)
    return z - (f * math.cos(w) - u * math.sin(w)) * c, y + (f * math.sin(w) + u * math.cos(w)) * c


def endplate_x(z, y):
    """The wall at the end of the wing: it turns the air outwards round the tyre."""
    back = min(1.0, max(0.0, (HUB_F + 1.060 - z) / 0.530))
    return 0.602 + 0.060 * back ** 1.6 + 0.9 * max(0.0, y + 0.04) ** 2


def blade(name, mat, x, front, back, foot, head, thick):
    """An upright fairing between the wing below and the nose above, spread where it meets them."""
    section = foil(level.n(9, 6), 1.0, 0.0)
    rings = []
    for h, wide, grow in ((-0.05, 1.5, 0.010), (0.10, 1.05, 0.0), (0.5, 0.95, 0.0), (0.80, 1.0, 0.0), (0.93, 1.35, 0.006), (1.06, 2.2, 0.016)):
        z0, z1 = (front[0] + (front[1] - front[0]) * h + grow, back[0] + (back[1] - back[0]) * h - grow)
        row = []
        for f, t in section:
            z, dx = z0 + (z1 - z0) * f, t * thick * wide
            low, high = foot(x, z), head(x + dx, z)
            row.append((x + dx, low + (high - low) * h, z))
        rings.append(row)
    return loft(name, mat, rings)


def build_front_wing():
    count = level.n(38, 20, True) + 1
    u = np.linspace(-1, 1, count)
    span = (0.72 * u + 0.28 * np.sin(u * math.pi / 2)) * WING_TIP
    for i, (name, mat) in enumerate((("FW_Mainplane", "carbon"), ("FW_Flap1", "scarlet"), ("FW_Flap2", "scarlet"))):
        section = foil(level.n(11, 6), 1.0, 0.0)
        thick, camber = FW_SECTION[i]
        rings = []
        for x in span:
            z, y, c, w = front_wing_station(x)[i]
            out = smooth(0.42, WING_TIP, abs(x))
            row = []
            for f, t in section:
                h = (t * thick + camber * 4 * f * (1 - f)) * c
                q, p = z - f * c * math.cos(w) + h * math.sin(w), y + f * c * math.sin(w) + h * math.cos(w)
                row.append((x + math.copysign(out * (endplate_x(q, p) - WING_TIP), x), p, q))  # ends in the middle of the wall
            rings.append(row)
        loft(name, mat, rings)

    def upper(x, z):  # upper side of the wing under the nose
        for i in (0, 1, 2):
            le, _, c, w = front_wing_station(x)[i]
            f = (le - z) / (c * math.cos(w))
            if f <= (0.94 if i < 2 else 1.0):
                return fw_on(x, i, min(1.0, max(0.0, f)))[1]
        return fw_on(x, 2, 1.0)[1]

    for s in SIDES:
        blade(f"FW_Pylon_{s}", "carbon", s * 0.074, (HUB_F + 1.118, HUB_F + 1.060), (HUB_F + 0.958, HUB_F + 0.840), upper, nose_under, 0.017)
    blade("FW_Actuator", "carbon", 0.0, (HUB_F + 0.892, HUB_F + 0.905), (HUB_F + 0.735, HUB_F + 0.700), upper, nose_under, 0.036)

    for s in SIDES:
        plate(f"FW_Endplate_{s}", "scarlet", outline([
            (HUB_F + 1.048, -0.104, 0.010), (HUB_F + 1.062, -0.066, 0.030), (HUB_F + 0.960, 0.018, 0.16), (HUB_F + 0.790, 0.096, 0.25),
            (HUB_F + 0.640, 0.118, 0.16), (HUB_F + 0.546, 0.112, 0.020), (HUB_F + 0.530, 0.020, 0.10), (HUB_F + 0.545, -0.104, 0.012)], 0.16),
            lambda z, y: (s * endplate_x(z, y), y, z), 0.012, inner=(0.72, 0.36), soft=True)

        # The shelf outside of the wall: a tunnel that opens to the rear and curls down at its rim.
        rings = []
        for k in np.linspace(0, 1, level.n(15, 9)):
            z = HUB_F + 1.046 - 0.514 * k
            wall = endplate_x(z, -0.06)
            rim = wall + (0.900 - wall) * max(0.10, math.sqrt(max(0.0, 1 - (1 - min(1.0, k / 0.42)) ** 2)))
            rise = 0.006 + 0.050 * smooth(0.10, 1.0, k)
            line = [(wall + (rim - wall) * q, -0.072 + rise * math.sin(math.pi * q ** 0.85) - 0.030 * q ** 3, 0.0036 + 0.007 * (1 - min(1.0, q / 0.16)) ** 2)
                    for q in np.linspace(0, 1, level.n(9, 6))]
            top = [(x, y + h) for x, y, h in line]
            low = [(x - 0.004 * (n == len(line) - 1), y - h) for n, (x, y, h) in enumerate(line)]
            rings.append([(s * x, y, z) for x, y in top + low[::-1]])
        loft(f"FW_Footplate_{s}", "carbon", rings)

        # The dive plane grows out of the wall.
        def canard(x, z):
            back = max(0.0, (HUB_F + 0.900 - z) / 0.300)
            return (s * x, -0.018 + 0.070 * back ** 1.7 - 0.6 * max(0.0, x - 0.68) ** 2, z)
        plate(f"FW_Canard_{s}", "carbon", outline([
            (0.616, HUB_F + 0.900, 0.004), (0.690, HUB_F + 0.800, 0.10), (0.752, HUB_F + 0.660, 0.04), (0.750, HUB_F + 0.612, 0.015), (0.648, HUB_F + 0.606, 0.004)], 0.25), canard, 0.006)

        if level.small_parts:
            # Fairings that hold the slots open.
            for x in (0.215, 0.440):
                for i in (0, 1):
                    a, b, c, d, e = fw_on(x, i, 0.84), fw_on(x, i + 1, 0.10), fw_on(x, i + 1, 0.34), fw_on(x, i + 1, 0.24, 0), fw_on(x, i, 0.93, 0)
                    plate(f"FW_Bracket_{s}_{x}_{i}", "carbon", outline([
                        (a[0], a[1] - 0.003, 0.004), (b[0] + 0.004, b[1] + 0.0105, 0.018), (c[0], c[1] - 0.003, 0.004), (d[0], d[1], 0.003), (e[0], e[1], 0.003)], 0.5),
                        lambda q, h, x=x: (s * x, h, q), 0.0075, inner=())


# --- Front suspension -------------------------------------------------------

# Where the six members of a front wheel begin inside the nose (left side) and where they end in the drum,
# with chord and thickness. FRONT_ROOTS in worker/public/js/car-corners.js has the same numbers.
FRONT_LINKS = [
    ((0.146, 0.222, HUB_F + 0.120), (HUB_X - 0.140, HUB_Y + 0.112, HUB_F), 0.076, 0.0230),
    ((0.230, 0.152, HUB_F - 0.160), (HUB_X - 0.140, HUB_Y + 0.112, HUB_F), 0.076, 0.0230),
    ((0.158, 0.080, HUB_F + 0.112), (HUB_X - 0.140, HUB_Y - 0.105, HUB_F), 0.076, 0.0230),
    ((0.236, 0.048, HUB_F - 0.215), (HUB_X - 0.140, HUB_Y - 0.105, HUB_F), 0.076, 0.0230),
    ((0.176, 0.250, HUB_F - 0.070), (HUB_X - 0.140, HUB_Y - 0.085, HUB_F), 0.056, 0.0180),
    ((0.158, 0.136, HUB_F + 0.156), (HUB_X - 0.105, HUB_Y + 0.075, HUB_F + 0.097), 0.056, 0.0180),
]


def link_section(a, b, chord, thick, segs):
    """Points of the faired section across a link from a to b, blunt side to the front. As in car-corners.js."""
    d = (b - a) / np.linalg.norm(b - a)
    back = np.cross((0.0, 1.0, 0.07), d) * (1 if d[0] > 0 else -1)
    back /= np.linalg.norm(back)
    up = np.cross(d, back)
    out = []
    for k in range(segs):
        w = k / segs * math.tau
        out.append((back * (-math.cos(w) * chord * 0.5) + up * (math.sin(w) * thick * 0.5 * (0.80 + 0.30 * math.cos(w)))))
    return out


def root_fairing(name, inside, a, b, chord, thick, tall=0.013):
    """The gaiter where a link goes into the body: spread on the skin, tight round the link."""
    a, b = np.array(a, float), np.array(b, float)
    d = (b - a) / np.linalg.norm(b - a)

    def skin(offset):  # how far along the link its line leaves the body
        low, high = -0.12, 0.35
        for _ in range(26):
            mid = (low + high) / 2
            low, high = (mid, high) if inside(a + offset + d * mid) else (low, mid)
        return low

    rings = []
    for grow, wide, up in ((1.42, 2.10, -0.003), (1.22, 1.52, 0.004), (1.10, 1.22, tall), (1.02, 1.04, tall + 0.002), (0.5, 0.4, tall - 0.002)):
        section = link_section(a, b, chord * grow, thick * wide, level.n(18, 12))
        rings.append([tuple(a + o + d * (skin(o) + up)) for o in section])
    return loft(name, "carbon", rings, front=False)


def build_front_roots():
    for s in SIDES:
        for i, (a, b, chord, thick) in enumerate(FRONT_LINKS):
            side = np.array((s, 1, 1))
            root_fairing(f"Susp_Root_{s}_{i}", in_nose, side * a, side * b, chord, thick)


# --- Floor ------------------------------------------------------------------

def build_floor():
    half = [(0.340, 0.880, 0.10), (0.600, 0.700, 0.16), (0.770, 0.430, 0.20), (0.812, 0.200, 0.25), (0.812, -0.560, 0.14),
            (0.590, -0.880, 0.16), (0.542, -1.200, 0.30), (0.542, -1.780, 0.15), (0.460, -2.060, 0.05)]

    def floor(x, z):
        return (x, -0.150 + 0.014 * smooth(0.60, 0.82, abs(x)) - 0.006 * smooth(0.75, 0.90, z), z)
    plate("Venturi_Floor", "carbon_matte", outline(half + [(-x, z, r) for x, z, r in half[::-1]], 0.16), floor, 0.034, 0.012, soft=True,
          inner=(0.86, 0.62, 0.30), centre=(0, -0.55))

    fences = ((0.400, 0.800, 0.300, 0.020), (0.520, 0.745, 0.250, 0.048), (0.640, 0.670, 0.180, 0.062), (0.742, 0.545, 0.080, 0.034))
    for s in SIDES:
        for i, (x0, z0, z1, top) in enumerate(fences):
            long = z0 - z1

            def fence(z, y, x0=x0, z0=z0, long=long):
                back = max(0.0, (z0 - z) / long)
                return (s * (x0 + 0.050 * back ** 2 + 0.10 * (y + 0.15) * back), y, z)
            plate(f"Floor_Fence_{s}_{i}", "carbon_matte", outline([
                (z0, -0.150, 0.008), (z0 - 0.012, -0.100, 0.10), (z0 - 0.120, top - 0.012, 0.22), (z1 + 0.060, top, 0.11),
                (z1, top - 0.060, 0.11), (z1 + 0.010, -0.150, 0.008)], 0.30), fence, 0.009, inner=(0.55,))
        edge = [(s * 0.745, -0.124, 0.500), (s * 0.812, -0.114, 0.300), (s * 0.836, -0.110, 0.050), (s * 0.838, -0.110, -0.300),
                (s * 0.812, -0.113, -0.560), (s * 0.700, -0.120, -0.760), (s * 0.618, -0.124, -0.880)]
        tube(f"Floor_Edge_Wing_{s}", "carbon", edge, [(0.010, 0.004), (0.026, 0.0065), (0.026, 0.0065), (0.010, 0.004)],
             segs=level.n(8, 6), steps=level.n(28, 14))

    def ramp(x, z):
        back = smooth(-1.62, -2.18, z)
        return (x, -0.142 + 0.155 * back ** 1.25 - 0.020 * (abs(x) / 0.51) ** 4 * back, z)
    plate("Rear_Diffuser", "carbon_matte", outline([(-0.500, -1.660, 0.03), (0.500, -1.660, 0.03), (0.512, -2.120, 0.05), (0.400, -2.165, 0.12),
                                                    (-0.400, -2.165, 0.12), (-0.512, -2.120, 0.05)], 0.22), ramp, 0.016, inner=(0.86, 0.72, 0.55, 0.35))
    for x in (-0.470, -0.300, -0.130, 0.130, 0.300, 0.470):
        plate(f"Diffuser_Strake_{x}", "carbon", outline([
            (-1.680, -0.158, 0.01), (-2.080, -0.150, 0.08), (-2.150, -0.090, 0.06), (-2.140, 0.012, 0.03), (-1.900, -0.060, 0.30), (-1.700, -0.120, 0.05)], 0.45),
            lambda z, y, x=x: (x * (1 + 0.10 * smooth(-1.70, -2.15, z)), y, z), 0.010, inner=())


def build_running_gear():
    for s in SIDES:
        segs = level.n(28, 14)
        loft(f"Exhaust_Barrel_{s}", "heat_titanium", [ring(z, s * 0.092, 0.215, r, r, r, 2, 2, segs=segs) for z, r in
             ((-1.86, 0.048), (-1.95, 0.0475), (-2.04, 0.046), (-2.13, 0.044))], front=False, back=False)
        loft(f"Exhaust_Lip_{s}", "titanium", [ring(z, s * 0.092, 0.215, r, r, r, 2, 2, segs=segs) for z, r in
             ((-2.124, 0.0455), (-2.142, 0.0458), (-2.149, 0.0440), (-2.150, 0.0405), (-2.145, 0.0375), (-2.020, 0.030))], front=False)
    rear = [(0.26, 0.125, -1.06), (0.18, 0.130, -1.52), (0.25, -0.115, -1.08), (0.17, -0.110, -1.54), (0.20, 0.195, -1.24)]
    for s in SIDES:
        for i, (x, y, z) in enumerate(rear):
            tube(f"Clevis_{s}_{i}", "titanium", [(s * (x - 0.080), y, z), (s * (x + 0.006), y, z)], (0.015, 0.015), segs=level.n(10, 6))


# --- Rear wing (its own file, because it leaves the car as one part) --------

def build_rear_wing():
    half = 0.58
    xs = np.linspace(-half, half, 27)

    def tip(a):
        return max(0.0, (a - 0.72) / 0.28) ** 2.1
    wing("RW_Mainplane", "carbon", [(x, -1.695 - 0.022 * (abs(x) / half) ** 1.7,
                                     0.575 - 0.034 * math.exp(-(x / 0.16) ** 2) + 0.062 * tip(abs(x) / half),
                                     0.330 - 0.028 * (abs(x) / half) ** 1.4, 0.14) for x in xs], 0.100, -0.10, "Rear")
    for i, (z, y, chord, ang) in enumerate(((-1.800, 0.292, 0.170, 0.16), (-1.950, 0.334, 0.110, 0.42))):
        wing(f"RW_BeamWing_{i}", "carbon", [(x, z - 0.015 * (x / half) ** 2, y + 0.018 * (1 - (x / half) ** 2), chord, ang)
                                            for x in np.linspace(-half * 0.97, half * 0.97, 17)], 0.11, -0.09, "Rear")
    section = outline([(-1.972, 0.704, 0.004), (-1.968, 0.724, 0.02), (-1.996, 0.790, 0.18), (-2.052, 0.866, 0.14), (-2.104, 0.911, 0.004),
                       (-2.122, 0.908, 0.003), (-2.072, 0.812, 0.6), (-2.024, 0.718, 0.03)], 0.16)
    loft("RW_DRS_Flap", "scarlet", [[(x, y, z) for z, y in section] for x in np.linspace(-half, half, 13)], group="Rear")
    pod = Table("cy rx top bot", [(-1.70, 0.668, 0.004, 0.006, 0.006), (-1.73, 0.676, 0.020, 0.030, 0.022), (-1.82, 0.706, 0.027, 0.041, 0.030),
                                  (-1.92, 0.744, 0.025, 0.040, 0.028), (-2.00, 0.785, 0.016, 0.024, 0.016)])
    loft("RW_DRS_Pod", "carbon", [ring(z, nt=2.4, nb=2.4, segs=18, **pod(z)) for z in np.linspace(-1.70, -2.00, 12)], group="Rear")

    for s in SIDES:
        plate(f"RW_SwanNeck_{s}", "carbon", outline([
            (-1.790, 0.180, 0.01), (-1.848, 0.440, 0.20), (-1.832, 0.560, 0.10), (-1.905, 0.640, 0.02), (-1.880, 0.658, 0.02),
            (-1.780, 0.600, 0.08), (-1.752, 0.430, 0.30), (-1.715, 0.180, 0.01)], 0.22),
            lambda z, y: (s * 0.065, y, z), 0.014, inner=(), group="Rear")
        x = half + 0.008
        plate(f"RW_Endplate_{s}", "scarlet", outline([
            (-1.690, 0.600, 0.16), (-1.712, 0.780, 0.11), (-1.850, 0.876, 0.16), (-2.110, 0.926, 0.020), (-2.150, 0.914, 0.014),
            (-2.152, 0.330, 0.030), (-2.090, 0.262, 0.060), (-1.950, 0.262, 0.120), (-1.800, 0.345, 0.200), (-1.722, 0.470, 0.140)], 0.14),
            lambda z, y: (s * x, y, z), 0.022, 0.007, group="Rear", soft=True)
        plate(f"RW_LampRail_{s}", "carbon", outline([(-2.132, 0.898, 0.004), (-2.162, 0.892, 0.004), (-2.162, 0.352, 0.004), (-2.132, 0.358, 0.004)], 0.8),
              lambda z, y: (s * x, y, z), 0.036, 0.004, inner=(), group="Rear")
        for i in range(3):
            z, y = -1.830 - 0.030 * i, 0.420 - 0.034 * i
            plate(f"RW_Louvre_{s}_{i}", "titanium", outline([(z, y, 0.003), (z - 0.215, y - 0.026, 0.003), (z - 0.222, y - 0.036, 0.003), (z - 0.010, y - 0.013, 0.003)], 0.8),
                  lambda q, h: (s * (half + 0.0195), h, q), 0.005, inner=(), group="Rear")
        for z, y in ((-1.760, 0.720), (-2.085, 0.862), (-2.090, 0.440)):
            mark(f"RW_Bolt_{s}_{z}", "titanium", [(s * (half + 0.0198), y + 0.008 * math.cos(k * math.pi / 4), z + 0.008 * math.sin(k * math.pi / 4)) for k in range(8)], (s, 0, 0))
        for i in range(10):
            y = 0.390 + 0.047 * i
            mark(f"RW_BrakeLED_{s}_{i}", "brake", [(s * (x + u), y + v, -2.1645) for u, v in ((-0.011, 0), (0.011, 0.004), (0.011, 0.038), (-0.011, 0.034))], (0, 0, -1))
        for x0, w in ((0.418, 0.022), (0.456, 0.072)):  # two slashes on the flap, only seen on ghosts
            def face(u, v):
                return (s * u, v, -2.1250 + (0.908 - v) * 0.52)
            mark(f"RW_Slash_{s}_{x0}", "ceramic", [face(x0, 0.735), face(x0 + w, 0.735), face(x0 + w + 0.034, 0.896), face(x0 + 0.034, 0.896)], (0, 0, -1))

    plate("RW_RainHousing", "carbon", outline([(-2.080, 0.022, 0.008), (-2.156, 0.022, 0.008), (-2.156, 0.198, 0.008), (-2.080, 0.198, 0.008)], 0.6),
          lambda z, y: (0, y, z), 0.105, 0.008, inner=(), group="Rear")
    for i in range(5):
        for j in (-1, 0, 1):
            cx, cy = j * 0.027, 0.048 + i * 0.031
            mark(f"RW_RainLED_{i}_{j}", "rain", [(cx + u, cy + v, -2.1575) for u, v in (
                (-0.010, -0.007), (-0.007, -0.010), (0.007, -0.010), (0.010, -0.007), (0.010, 0.007), (0.007, 0.010), (-0.007, 0.010), (-0.010, 0.007))], (0, 0, -1))


def build_far_helmet():
    """The driver's helmet with a quarter of the triangles, for rivals. It keeps the picture coordinates."""
    bpy.ops.import_scene.gltf(filepath=str(HELMET_GLB))
    obj = next(o for o in bpy.context.selected_objects if o.type == "MESH")
    bpy.context.view_layer.objects.active = obj
    thin = obj.modifiers.new("Thin", "DECIMATE")
    thin.ratio = 0.24
    thin.use_collapse_triangulate = True
    bpy.ops.object.modifier_apply(modifier=thin.name)
    me = obj.data
    co = np.empty(len(me.vertices) * 3)
    me.vertices.foreach_get("co", co)
    co = co.reshape(-1, 3)[:, (0, 2, 1)] * (1, 1, -1)
    layer = me.uv_layers.active.data
    verts, index = {}, []
    for f in me.polygons:
        for loop in f.loop_indices:
            u, v = layer[loop].uv
            key = (*np.round(co[me.loops[loop].vertex_index] * 12000).astype(int).tolist(),
                   round(min(1, max(0, u)) * 65535), round(min(1, max(0, 1 - v)) * 65535))
            index.append(verts.setdefault(key, len(verts)))
    bpy.data.objects.remove(obj, do_unlink=True)
    return np.array(list(verts)), np.array(index)


# --- Files ------------------------------------------------------------------

def triangles(collection):
    """Triangles by material, back in car space."""
    out = defaultdict(list)
    for ob in bpy.data.collections[collection].objects:
        me = ob.data
        co = np.empty(len(me.vertices) * 3)
        me.vertices.foreach_get("co", co)
        co = co.reshape(-1, 3)[:, (0, 2, 1)] * (1, 1, -1)
        tri = np.empty(len(me.polygons) * 3, int)
        me.polygons.foreach_get("vertices", tri)
        out[me.materials[0].name].append((ob.name, co, tri.reshape(-1, 3)))
    return out


def corner_normals(co, tri, crease=38):
    """Normals per corner, smooth except across sharp edges."""
    n = np.cross(co[tri[:, 1]] - co[tri[:, 0]], co[tri[:, 2]] - co[tri[:, 0]])
    unit = n / np.maximum(1e-12, np.linalg.norm(n, axis=1))[:, None]
    at = defaultdict(list)
    for t, f in enumerate(tri):
        for v in f:
            at[v].append(t)
    limit = math.cos(math.radians(crease))
    out = np.empty((len(tri), 3, 3))
    for t, f in enumerate(tri):
        for k, v in enumerate(f):
            near = [q for q in at[v] if unit[q] @ unit[t] > limit]
            m = n[near].sum(axis=0)
            out[t, k] = m / max(1e-12, np.linalg.norm(m))
    return out


def write_rear_js():
    lines = ["// Generated by tools/blender/ar01_hero.py. Do not edit.", "export const rearAero = {"]
    for mat, parts in sorted(triangles("Rear_near").items()):
        verts, index = {}, []
        for _, co, tri in parts:
            normals = corner_normals(co, tri)
            for t, f in enumerate(tri):
                for k, v in enumerate(f):
                    packed = struct.pack("<hhhbbb", *(round(10000 * q) for q in co[v]), *(round(127 * q) for q in normals[t, k]))
                    index.append(verts.setdefault(packed, len(verts)))
        raw = b"".join(verts) + struct.pack(f"<{len(index)}H", *index)
        lines.append(f'  {mat}: [{len(verts)}, "{base64.b64encode(raw).decode("ascii")}"],')
        print(f"  rear {mat}: {len(verts)} vertices, {len(index) // 3} triangles")
    OUT_REAR_JS.write_text("\n".join(lines + ["};", ""]), encoding="ascii", newline="\r\n")
    print(f"Wrote {OUT_REAR_JS.name}: {OUT_REAR_JS.stat().st_size} bytes")


def write_glb(helmet):
    """Positions as 16-bit steps of a twelfth of a millimetre; the game computes the normals."""
    step = 1 / 12000
    blob, views, accessors, meshes, nodes, names = bytearray(), [], [], [], [], []
    for lod in (NEAR, FAR):
        total = 0
        for mat, parts in sorted(triangles(f"Body_{lod.name}").items()):
            verts, faces, base = [], [], 0
            for _, co, tri in parts:
                verts.append(co)
                faces.append(tri + base)
                base += len(co)
            co = np.round(np.concatenate(verts) / step).astype("<i2")
            idx = np.concatenate(faces).astype("<u2" if base < 65536 else "<u4").ravel()
            total += len(idx) // 3
            if mat not in names:
                names.append(mat)
            pad = np.zeros((len(co), 4), "<i2")
            pad[:, :3] = co
            for data, target, stride in ((pad.tobytes(), 34962, 8), (idx.tobytes(), 34963, None)):
                while len(blob) % 4:
                    blob.append(0)
                view = {"buffer": 0, "byteOffset": len(blob), "byteLength": len(data), "target": target}
                if stride:
                    view["byteStride"] = stride
                views.append(view)
                blob += data
            accessors.append({"bufferView": len(views) - 2, "componentType": 5122, "count": len(co), "type": "VEC3",
                              "min": co.min(axis=0).tolist(), "max": co.max(axis=0).tolist()})
            accessors.append({"bufferView": len(views) - 1, "componentType": 5123 if base < 65536 else 5125, "count": len(idx), "type": "SCALAR"})
            nodes.append({"name": f"{lod.name}_{mat}", "mesh": len(meshes), "scale": [step] * 3})
            meshes.append({"name": f"{lod.name}_{mat}", "primitives": [{
                "attributes": {"POSITION": len(accessors) - 2}, "indices": len(accessors) - 1, "material": names.index(mat)}]})
        print(f"  body {lod.name}: {total} triangles")
    points, index = helmet
    packed = np.zeros((len(points), 6), "<u2")
    packed[:, :3] = points[:, :3].astype("<i2").view("<u2")
    packed[:, 4:] = points[:, 3:].astype("<u2")
    for data, target, stride in ((packed.tobytes(), 34962, 12), (index.astype("<u2").tobytes(), 34963, None)):
        while len(blob) % 4:
            blob.append(0)
        view = {"buffer": 0, "byteOffset": len(blob), "byteLength": len(data), "target": target}
        if stride:
            view["byteStride"] = stride
        views.append(view)
        blob += data
    low, high = points[:, :3].min(axis=0), points[:, :3].max(axis=0)
    accessors += [
        {"bufferView": len(views) - 2, "componentType": 5122, "count": len(points), "type": "VEC3", "min": low.tolist(), "max": high.tolist()},
        {"bufferView": len(views) - 2, "byteOffset": 8, "componentType": 5123, "normalized": True, "count": len(points), "type": "VEC2"},
        {"bufferView": len(views) - 1, "componentType": 5123, "count": len(index), "type": "SCALAR"}]
    nodes.append({"name": "helmet_far", "mesh": len(meshes), "scale": [step] * 3})
    meshes.append({"name": "helmet_far", "primitives": [{
        "attributes": {"POSITION": len(accessors) - 3, "TEXCOORD_0": len(accessors) - 2}, "indices": len(accessors) - 1, "material": 0}]})
    print(f"  helmet far: {len(index) // 3} triangles")
    while len(blob) % 4:
        blob.append(0)
    doc = {"asset": {"version": "2.0"}, "extensionsUsed": ["KHR_mesh_quantization"], "extensionsRequired": ["KHR_mesh_quantization"],
           "scene": 0, "scenes": [{"nodes": list(range(len(nodes)))}], "nodes": nodes, "meshes": meshes,
           "materials": [{"name": n} for n in names], "accessors": accessors, "bufferViews": views, "buffers": [{"byteLength": len(blob)}]}
    text = json.dumps(doc, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    OUT_GLB.write_bytes(struct.pack("<III", 0x46546C67, 2, 28 + len(text) + len(blob)) + struct.pack("<II", len(text), 0x4E4F534A) + text
                        + struct.pack("<II", len(blob), 0x004E4942) + bytes(blob))
    print(f"Wrote {OUT_GLB.name}: {OUT_GLB.stat().st_size} bytes")


def print_parts():
    for coll in ("Body_near", "Body_far", "Rear_near"):
        table = defaultdict(int)
        for mat, parts in triangles(coll).items():
            for name, _, tri in parts:
                table[name.split("_")[0] + "_" + name.split("_")[1]] += len(tri)
        print(coll, ", ".join(f"{k} {v}" for k, v in sorted(table.items(), key=lambda q: -q[1])))


def preview(folder, lod="near"):
    """Plain studio pictures, to judge the shapes without the game."""
    scene = bpy.context.scene
    for name in ("Body_near", "Body_far"):
        bpy.data.collections[name].hide_render = not name.endswith(lod)
    for s in SIDES:
        for z, r, w in ((1.62 - 0.32, 0.33, 0.31), (-1.30, 0.33, 0.36)):
            bpy.ops.mesh.primitive_cylinder_add(vertices=64, radius=r, depth=w, location=to_bl((s * 0.84, -0.02, z)), rotation=(0, math.pi / 2, 0))
            bpy.context.active_object.data.materials.append(bpy.data.materials["carbon_matte"])
    scene.render.engine = "BLENDER_WORKBENCH"
    shade = scene.display.shading
    shade.light, shade.studio_light = "MATCAP", "basic_1.exr"
    shade.background_type, shade.background_color = "VIEWPORT", (0.35, 0.38, 0.42)
    shade.color_type = "MATERIAL"
    shade.show_cavity, shade.cavity_type = True, "BOTH"
    scene.display.render_aa = "16"
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.exposure = 1.2
    scene.render.resolution_x, scene.render.resolution_y = 1600, 900
    cam = bpy.data.objects.new("Cam", bpy.data.cameras.new("Cam"))
    scene.collection.objects.link(cam)
    scene.camera = cam
    views = {
        "front34": ((3.2, 0.90, 5.6), (0, 0.1, 0.6), 32), "fwing": ((1.5, 0.45, 4.1), (0.2, 0.0, 2.2), 34), "nose": ((1.3, 0.65, 3.7), (0.05, 0.05, 1.9), 30),
        "pod": ((2.6, 0.75, 1.0), (0.4, 0.15, -0.5), 32), "podIn": ((1.5, 0.42, 2.0), (0.45, 0.08, 0.4), 30), "floor": ((2.4, 0.05, -0.1), (0.4, -0.05, -0.1), 38),
        "engine": ((-1.4, 1.35, -2.6), (0, 0.35, -1.0), 34), "rwing": ((-1.6, 1.05, -4.6), (0, 0.45, -1.9), 28), "top": ((0.01, 8.7, 0.2), (0, 0, 0.2), 36),
        "side": ((8.5, 0.7, 0.0), (0, 0.2, 0.0), 36), "under": ((2.2, -0.6, 3.4), (0.2, 0.0, 1.0), 40)}
    for name, (eye, at, fov) in views.items():
        cam.data.sensor_fit, cam.data.angle = "VERTICAL", math.radians(fov)
        cam.location = to_bl(eye)
        cam.rotation_euler = (to_bl(at) - to_bl(eye)).to_track_quat("-Z", "Y").to_euler()
        scene.render.filepath = str(Path(folder) / f"{lod}_{name}.png")
        bpy.ops.render.render(write_still=True)


def main():
    global level
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.preferences.filepaths.save_version = 0
    for name, hexcode in COLOURS.items():
        mat = bpy.data.materials.new(name)
        lin = [((int(hexcode[i:i + 2], 16) / 255 + 0.055) / 1.055) ** 2.4 for i in (0, 2, 4)]
        mat.diffuse_color = (*lin, 1.0)
    for level in (NEAR, FAR):
        build_nose()
        build_sidepods()
        build_engine_cover()
        build_front_wing()
        build_front_roots()
        build_floor()
        build_running_gear()
    level = NEAR
    build_rear_wing()
    print_parts()
    write_rear_js()
    write_glb(build_far_helmet())
    # The scene alone: a whole session would also hold the folders of the computer it ran on.
    bpy.data.libraries.write(str(OUT_BLEND), {bpy.context.scene}, compress=True)
    args = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    if "--preview" in args:
        folder = args[args.index("--preview") + 1]
        preview(folder)
        preview(folder, "far")


if __name__ == "__main__":
    main()
