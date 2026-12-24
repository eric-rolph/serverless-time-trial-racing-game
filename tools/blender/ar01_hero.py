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
# Front and rear axle, as in worker/public/js/car-size.js. Parts are tied to them, never to a bare number.
HUB_F, HUB_R = 1.30, -1.30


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
    (2.300, -0.054, 0.106, 0.034, 0.024, 2.4, 2.4, 0.02, 0.000),
    (2.140, -0.028, 0.134, 0.056, 0.044, 2.5, 2.6, 0.05, 0.001),
    (1.920, 0.013, 0.166, 0.082, 0.068, 2.7, 3.0, 0.07, 0.005),
    (1.720, 0.048, 0.191, 0.106, 0.098, 2.9, 3.6, 0.08, 0.007),
    (1.520, 0.086, 0.218, 0.130, 0.134, 3.2, 4.2, 0.08, 0.007),
    (1.120, 0.146, 0.276, 0.184, 0.205, 3.4, 4.6, 0.07, 0.006),
    (0.840, 0.182, 0.318, 0.214, 0.255, 3.6, 4.8, 0.05, 0.004),
    (0.660, 0.192, 0.338, 0.218, 0.268, 3.6, 4.8, 0.04, 0.002),
])
NOSE_TIP = 2.392


def nose_ring(z, segs):
    s = NOSE(min(z, 2.300))
    if z > 2.300:  # the last centimetres close like the end of an egg
        f = math.sqrt(max(0.0, 1 - ((z - 2.300) / (NOSE_TIP - 2.300)) ** 2))
        s["cy"] += -0.004 * (1 - f)
        for k in ("rx", "top", "bot"):
            s[k] *= max(0.02, f)
    return ring(z, segs=segs, **s)


def build_nose():
    segs = level.n(44, 20, True)
    tip = [NOSE_TIP - 0.092 * (1 - math.sin(a)) for a in np.linspace(math.pi / 2, 0, level.n(9, 5))]
    zs = tip + list(np.linspace(2.300, 0.660, level.n(36, 18)))[1:]
    loft("Nose_Monocoque", "scarlet", [nose_ring(z, segs) for z in zs])

    # The lip: a thin blade under the tip with an open slot above it.
    def lip(x, z):
        return (x, -0.103 - 0.010 * smooth(2.36, 2.10, z) + 0.16 * x * x, z)
    plate("Nose_Lip", "carbon", outline([
        (0.118, 2.300, 0.07), (0.052, 2.392, 0.05), (-0.052, 2.392, 0.05), (-0.118, 2.300, 0.07), (-0.106, 2.060, 0.02), (0.106, 2.060, 0.02),
    ], 0.22), lip, 0.011, soft=True)

    for s in SIDES:
        rows = [(1.672, 0.198, 0.137, 0.020, 0.007), (1.655, 0.206, 0.140, 0.034, 0.013), (1.600, 0.218, 0.146, 0.044, 0.017),
                (1.530, 0.228, 0.151, 0.047, 0.018), (1.450, 0.234, 0.154, 0.040, 0.015), (1.395, 0.236, 0.155, 0.018, 0.006)]
        shape = Table("cx cy rx top", rows)
        loft(f"Nose_CamPod_{s}", "carbon", [
            ring(z, s * k["cx"], k["cy"], k["rx"], k["top"], k["top"] * 0.85, 2.4, 2.4, segs=level.n(18, 10))
            for z in np.linspace(1.672, 1.395, level.n(12, 6)) for k in (shape(z),)])
        tube(f"Nose_DRL_{s}", "drl", [(s * 0.184, 0.145, 1.655), (s * 0.228, 0.154, 1.595), (s * 0.264, 0.158, 1.525)],
             (0.007, 0.0045), segs=8, steps=level.n(8, 4))

    keel = Table("cy rx top bot nt nb", [
        (1.68, -0.022, 0.088, 0.055, 0.088, 3.0, 3.4), (1.24, -0.032, 0.215, 0.115, 0.118, 3.4, 4.6),
        (0.80, -0.008, 0.312, 0.165, 0.148, 3.6, 4.8), (0.15, -0.008, 0.348, 0.165, 0.152, 3.6, 5.0),
        (-0.48, 0.005, 0.342, 0.205, 0.158, 3.6, 4.8)])
    loft("Survival_Keel", "carbon", [ring(z, segs=level.n(28, 16, True), **keel(z)) for z in np.linspace(1.68, -0.48, level.n(15, 9))])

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

def front_wing_station(x):
    """Leading edge, chord and angle of the four elements at one place along the span."""
    a = abs(x)
    t = a / 0.905
    curl = max(0.0, (a - 0.720) / 0.185)
    z = 2.296 - 0.135 * t ** 1.8
    y = -0.126 - 0.016 * smooth(0.12, 0.36, a) * (1 - smooth(0.52, 0.80, a)) + 0.050 * curl ** 2.2
    inboard = 0.45 + 0.55 * smooth(0.10, 0.40, a)
    tip = 1 - 0.30 * smooth(0.66, 0.90, a)
    out = [(z, y, 0.286 - 0.050 * t * t, 0.055)]
    for chord, angle in ((0.148, 0.24), (0.110, 0.45), (0.082, 0.68)):
        pz, py, pc, pa = out[-1]
        ang = angle * inboard * tip
        out.append((pz - pc * math.cos(pa) + 0.017, py + pc * math.sin(pa) + 0.013 + 0.006 * ang, chord * (0.80 + 0.20 * inboard), ang))
    return out


def endplate_x(z, y):
    back = max(0.0, (2.17 - z) / 0.52)
    lean = (y + 0.06 + math.hypot(y + 0.06, 0.07)) / 2  # sets in softly: no crease across the plate
    return 0.906 + 0.040 * back ** 2 - 0.045 * lean


def build_front_wing():
    span = np.sin(np.linspace(-math.pi / 2, math.pi / 2, level.n(46, 22, True) + 1)) * 0.35 + np.linspace(-1, 1, level.n(46, 22, True) + 1) * 0.65
    wing("FW_Mainplane", "carbon", [(x, *front_wing_station(x)[0]) for x in span * 0.905], 0.086, -0.030)
    for i, (mat, thick) in enumerate((("scarlet", 0.105), ("scarlet", 0.115), ("carbon", 0.120)), 1):
        for s in SIDES:
            u = np.linspace(0, 1, level.n(19, 10))
            xs = s * (0.095 + (0.905 - 0.095) * (0.5 * u + 0.5 * np.sin(u * math.pi / 2)))
            wing(f"FW_Flap{i}_{s}", mat, [(x, *front_wing_station(x)[i]) for x in xs], thick, -0.040)

    for s in SIDES:
        plate(f"FW_Endplate_{s}", "scarlet", outline([
            (2.166, -0.128, 0.020), (2.176, -0.080, 0.09), (2.060, 0.012, 0.22), (1.900, 0.112, 0.20), (1.745, 0.152, 0.10),
            (1.652, 0.146, 0.020), (1.632, 0.020, 0.10), (1.660, -0.128, 0.012)], 0.16),
            lambda z, y: (s * endplate_x(z, y), y, z), 0.013, inner=(0.78, 0.52, 0.26), soft=True)

        def foot(x, z):
            out = (x - 0.905) / 0.070
            back = max(0.0, (2.15 - z) / 0.49)
            return (s * (x + 0.012 * back), -0.126 + (0.006 + 0.030 * back) * math.sin(min(1.0, max(0.0, out)) * math.pi * 0.62), z)
        plate(f"FW_Footplate_{s}", "carbon", outline([
            (0.900, 2.150, 0.01), (0.934, 2.130, 0.04), (0.966, 2.000, 0.10), (0.968, 1.720, 0.05), (0.940, 1.660, 0.02), (0.900, 1.660, 0.01)], 0.25),
            foot, 0.009)

        def canard(x, z):
            back = max(0.0, (2.050 - z) / 0.30)
            return (s * x, -0.038 + 0.105 * back ** 1.7 + 0.010 * (x - 0.90) / 0.05, z)
        if level.small_parts:
            plate(f"FW_Canard_{s}", "carbon", outline([
                (0.905, 2.050, 0.02), (0.945, 1.960, 0.06), (0.964, 1.800, 0.03), (0.956, 1.745, 0.02), (0.915, 1.750, 0.01)], 0.3), canard, 0.007)
            for x in (0.30, 0.60):
                rows = front_wing_station(x)
                for i in (1, 2, 3):
                    z, y, _, ang = rows[i]
                    plate(f"FW_Bracket_{s}_{x}_{i}", "titanium", outline([
                        (z + 0.028, y - 0.004, 0.003), (z - 0.012, y + 0.006 + 0.012 * ang, 0.003), (z - 0.016, y + 0.016 + 0.012 * ang, 0.003), (z + 0.022, y + 0.009, 0.003)], 0.8),
                        lambda q, h, x=x: (s * x, h, q), 0.0045, inner=())
        plate(f"FW_Pylon_{s}", "carbon", outline([
            (2.272, -0.118, 0.02), (2.232, -0.052, 0.03), (2.040, -0.006, 0.02), (2.030, -0.108, 0.02)], 0.35),
            lambda z, y: (s * (0.084 + 0.10 * (y + 0.118)), y, z), 0.013)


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


def diffuser_roof(d):
    """Height of the diffuser's roof, d metres ahead of the rear axle. It stays below the engine cover, whose underside is at -0.112."""
    t = min(1.0, max(0.0, (0.45 - d) / 0.87))
    return -0.146 + 0.150 * t ** 2.3


def build_diffuser():
    """Roof and side walls are one open channel; the strakes hang from the roof and end above the floor plane."""
    ds = np.concatenate([np.linspace(0.45, 0.10, level.n(5, 3)), np.linspace(0.10, -0.40, level.n(9, 5))[1:], [-0.418]])
    rings = []
    for d in ds:
        top, wide = diffuser_roof(d) + (0.004 if d < -0.41 else 0.0), 0.352 + 0.020 * smooth(0.45, -0.42, d)
        foot, thick = -0.163 + 0.022 * smooth(-0.05, -0.42, d), 0.0045
        foot = min(foot, top - 0.006)
        bend = min(0.045, (top - foot) * 0.6)
        turn = np.linspace(0, math.pi / 2, level.n(5, 3))
        half = [(wide, foot)] + [(wide - bend + bend * math.cos(a), top - bend + bend * math.sin(a)) for a in turn] + [(0.18, top + 0.002)]
        out = [(x + thick * math.cos(a), y + thick * math.sin(a)) for (x, y), a in zip(half, [0.0] + list(turn) + [math.pi / 2])]
        inn = [(x - thick * math.cos(a), y - thick * math.sin(a)) for (x, y), a in zip(half, [0.0] + list(turn) + [math.pi / 2])]
        rings.append([(x, y, HUB_R + d) for x, y in out + [(-x, y) for x, y in out[::-1]] + [(-x, y) for x, y in inn] + inn[::-1]])
    n, last = len(rings[0]), (len(rings) - 1) * len(rings[0])
    faces = [(a + k, a + (k + 1) % n, a + n + (k + 1) % n, a + n + k) for a in range(0, last, n) for k in range(n)]
    faces += [(a + k, a + k + 1, a + n - 2 - k, a + n - 1 - k) for a in (0, last) for k in range(n // 2 - 1)]  # the edge of the sheet at both ends
    add_mesh("Rear_Diffuser", "carbon_matte", [p for r in rings for p in r], faces)
    for s in SIDES:
        for i, x0 in enumerate((0.118, 0.238)):
            rings = []
            for d in np.linspace(0.16, -0.396, level.n(9, 5)):
                x, roof = s * (x0 + 0.012 * smooth(0.16, -0.40, d)), diffuser_roof(d) + 0.001
                foot = min(roof - 0.004, -0.160 + 0.030 * smooth(-0.10, -0.40, d) + 0.02 * smooth(0.02, 0.16, d))
                w = 0.0035
                rings.append([(x - w, foot, HUB_R + d), (x + w, foot, HUB_R + d), (x + w, roof, HUB_R + d), (x - w, roof, HUB_R + d)])
            loft(f"Diffuser_Strake_{s}_{i}", "carbon", rings)


# The gearbox and behind it the crash structure that carries the wing, the tailpipe and the lamp.
TAIL = Table("cy rx top bot nt nb", [
    (0.300, 0.085, 0.150, 0.215, 0.200, 3.4, 4.0), (0.120, 0.085, 0.150, 0.210, 0.186, 3.4, 4.0), (-0.020, 0.088, 0.143, 0.124, 0.170, 3.2, 3.8),
    (-0.200, 0.103, 0.125, 0.104, 0.122, 3.0, 3.4), (-0.400, 0.118, 0.100, 0.086, 0.090, 2.9, 3.0), (-0.600, 0.128, 0.077, 0.074, 0.075, 2.8, 2.8),
    (-0.735, 0.130, 0.062, 0.072, 0.072, 2.8, 2.8),
])


def build_tail():
    segs = level.n(32, 18, True)
    rings = [ring(HUB_R + d, segs=segs, **TAIL(d)) for d in np.linspace(0.300, -0.735, level.n(20, 11))]
    end = TAIL(-0.735)
    for d, k in ((-0.744, 0.95), (-0.748, 0.86)):  # a rounded rim, then the glass of the lamp lies in a shallow tray
        rings.append(ring(HUB_R + d, segs=segs, **{**end, **{q: end[q] * k for q in ("rx", "top", "bot")}}))
    rings.append(ring(HUB_R - 0.742, segs=segs, **{**end, **{q: end[q] * 0.80 for q in ("rx", "top", "bot")}}))
    loft("Tail_Structure", "carbon", rings)

    # One pipe on the middle line. It turns in at its end, so that the thin wall is seen from behind.
    loft("Exhaust_Barrel", "heat_titanium", [ring(HUB_R + d, 0, 0.272, r, r, r, 2, 2, segs=level.n(32, 18, True)) for d, r in (
        (0.060, 0.0560), (-0.170, 0.0560), (-0.366, 0.0555), (-0.372, 0.0580), (-0.390, 0.0580), (-0.3945, 0.0565), (-0.3950, 0.0545), (-0.392, 0.0530), (-0.250, 0.0520))],
         front=False, back=False)
    plate("Exhaust_Bracket", "titanium", outline([(-0.038, 0.190, 0.004), (0.038, 0.190, 0.004), (0.041, 0.2320, 0.002), (0.036, 0.2317, 0.001), (0.018, 0.2211, 0.001), (0, 0.218, 0.001),
                                                 (-0.018, 0.2211, 0.001), (-0.036, 0.2317, 0.001), (-0.041, 0.2320, 0.002)], 0.8),
          lambda x, y: (x, y, HUB_R - 0.335), 0.010, 0.002, inner=(), centre=(0, 0.200))


def build_running_gear():
    front = [(0.21, 0.155, 1.48), (0.26, 0.145, 1.12), (0.19, -0.105, 1.46), (0.25, -0.110, 1.10), (0.24, 0.205, 1.24)]
    for s in SIDES:
        for i, (x, y, z) in enumerate(front):
            tube(f"Clevis_{s}_{i}", "titanium", [(s * (x - 0.080), y, z), (s * (x + 0.006), y, z)], (0.015, 0.015), segs=level.n(10, 6))


# --- Rear wing (its own file, because it leaves the car as one part) --------

# Leading edge behind the axle and height, chord, angle, thickness and camber of the three elements.
RW_HALF, RW_MOVE = 0.575, 0.530  # half span, and how far out the moving flaps go
RW_MAIN = (-0.170, 0.566, 0.280, 0.045, 0.085, -0.062)
RW_FLAPS = ((-0.440, 0.592, 0.085, 0.25, 0.105, -0.050), (-0.519, 0.6205, 0.100, 0.92, 0.080, -0.045))
RW_HINGE = (0.6815, HUB_R - 0.5693)  # height and z of the line about which both flaps turn as one
RW_ROD = ((0.604, HUB_R - 0.372), (0.600, HUB_R - 0.424))  # actuator rod: its joint in the fairing, and on the shut flap


def rw_point(part, f):
    """Middle line of a wing element at the fraction f of its chord: metres ahead of the axle, height."""
    z, y, chord, angle, _, camber = part
    b, u = f * chord, camber * 4 * f * (1 - f) * chord
    return z - b * math.cos(angle) + u * math.sin(angle), y + b * math.sin(angle) + u * math.cos(angle)


def rw_element(name, mat, part, xs):
    z, y, chord, angle, thick, camber = part
    wing(name, mat, [(x, HUB_R + z, y, chord, angle) for x in xs], thick, camber, "Rear")


def standing_blade(name, mat, rows, thick, group, sharp=0.35, points=7):
    """A thin upright blade, lofted upwards. A row is (y, middle x, front z, rear z, shift): shift(z) moves the height."""
    f = (1 - np.cos(np.linspace(0, math.pi, points))) / 2
    rings = []
    for i, (y, x, z0, z1, shift) in enumerate(rows):
        a, b = rows[max(0, i - 1)], rows[min(len(rows) - 1, i + 1)]
        lean = math.hypot(1.0, (b[1] - a[1]) / max(1e-6, b[0] - a[0]))
        half = [thick * 0.5 * lean * min(1.0, 2.6 * math.sqrt(max(0.0, min(q, (1 - q) / sharp)))) for q in f]
        z = z0 + (z1 - z0) * f
        side = [(x + h, y + (shift(q) if shift else 0.0), q) for h, q in zip(half, z)]
        back = [(x - h, y + (shift(q) if shift else 0.0), q) for h, q in zip(half, z)][::-1][1:-1]
        rings.append(side + back)
    return loft(name, mat, rings, group=group)


# The endplate: upright beside the wing, then slanting in to the line of the diffuser. Columns: middle x, front and rear edge.
RW_PLATE = Table("x front rear", [
    (0.085, 0.358, -0.372, -0.618), (0.095, 0.358, -0.362, -0.630), (0.160, 0.358, -0.350, -0.640), (0.225, 0.364, -0.330, -0.652), (0.270, 0.392, -0.312, -0.665),
    (0.400, 0.487, -0.236, -0.706), (0.470, 0.538, -0.196, -0.728), (0.520, 0.563, -0.177, -0.740), (0.580, 0.569, -0.168, -0.746), (0.650, 0.569, -0.170, -0.748),
    (0.680, 0.568, -0.180, -0.745), (0.696, 0.5665, -0.197, -0.736), (0.704, 0.565, -0.222, -0.718),
])


def build_rear_wing():
    xs = np.linspace(-0.570, 0.570, 19)
    z, y, chord, angle, thick, camber = RW_MAIN
    rise = [0.024 * smooth(0.30, 0.575, abs(x)) for x in xs]
    wing("RW_Mainplane", "carbon", [(x, HUB_R + z, y - 0.010 * math.exp(-(x / 0.17) ** 2) + r, chord, angle - r / chord) for x, r in zip(xs, rise)], thick, camber, "Rear")
    for i, part in enumerate(RW_FLAPS):
        rw_element(f"RW_DRS_Flap{i}", "scarlet", part, np.linspace(-RW_MOVE, RW_MOVE, 9))
        for s in SIDES:  # the last 40 mm stay with the endplate
            rw_element(f"RW_FlapTip_{s}_{i}", "scarlet", part, (s * (RW_MOVE + 0.0035), s * 0.569))
    a, b = rw_point(RW_FLAPS[0], 0.80), rw_point(RW_FLAPS[1], 0.22)
    for x in (-0.265, 0.265):  # small plates across the slot make one piece of the two flaps
        plate(f"RW_DRS_Link_{x}", "scarlet", outline([(a[0] + 0.020, a[1] - 0.006, 0.004), (b[0] + 0.004, b[1] + 0.004, 0.004), (b[0] - 0.020, b[1] + 0.012, 0.004),
                                                     (a[0] - 0.008, a[1] - 0.004, 0.004)], 1.0), lambda d, y, x=x: (x, y, HUB_R + d), 0.004, 0.001, inner=(), group="Rear")
    for s in SIDES:  # the pins on which they turn
        tube(f"RW_DRS_Pin_{s}", "scarlet", [(s * (RW_MOVE - 0.012), RW_HINGE[0], RW_HINGE[1]), (s * (RW_MOVE + 0.016), RW_HINGE[0], RW_HINGE[1])], (0.0036, 0.0036), segs=6, group="Rear")
    (rod_y, rod_z), (d, y) = RW_ROD[1], rw_point(RW_FLAPS[0], 0.0)
    rod_z -= HUB_R
    for x in (-0.0095, 0.0095):  # the ears ahead of the first flap take the rod of the actuator: it never crosses the flap
        plate(f"RW_DRS_Horn_{x}", "scarlet", outline([(d - 0.030, y + 0.002, 0.002), (d - 0.026, y + 0.012, 0.004), (rod_z + 0.002, rod_y + 0.0065, 0.006), (rod_z + 0.0065, rod_y - 0.004, 0.005),
                                                     (rod_z - 0.004, rod_y - 0.0065, 0.004), (d - 0.004, y - 0.002, 0.002)], 0.9),
              lambda d, y, x=x: (x, y, HUB_R + d), 0.004, 0.001, inner=(), group="Rear")
    pod = Table("cy rx top bot", [(-0.186, 0.568, 0.004, 0.005, 0.005), (-0.200, 0.567, 0.011, 0.016, 0.012), (-0.250, 0.564, 0.021, 0.036, 0.018), (-0.315, 0.563, 0.0245, 0.054, 0.018),
                                  (-0.365, 0.567, 0.0225, 0.060, 0.018), (-0.392, 0.571, 0.017, 0.056, 0.014), (-0.400, 0.573, 0.011, 0.048, 0.010)])
    loft("RW_Actuator", "carbon", [ring(HUB_R + d, nt=2.3, nb=2.6, segs=16, **pod(d)) for d in np.linspace(-0.186, -0.400, 12)], group="Rear")

    def main_line(z):  # height of the main plane's middle line above its leading edge
        f = np.linspace(0, 1, 21)
        pts = [rw_point(RW_MAIN, q) for q in f]
        return float(np.interp(HUB_R - z, [-p[0] for p in pts], [p[1] for p in pts]))
    top = 0.556
    for s in SIDES:
        rows = [(y, s * x, HUB_R - f, HUB_R - f - c, None) for y, x, f, c in (
            (0.105, 0.078, 0.128, 0.176), (0.200, 0.078, 0.130, 0.170), (0.300, 0.078, 0.144, 0.162), (0.400, 0.078, 0.168, 0.160), (0.480, 0.078, 0.190, 0.168), (0.530, 0.078, 0.200, 0.182))]
        rows.append((top, s * 0.078, HUB_R - 0.202, HUB_R - 0.202 - 0.196, lambda z: main_line(z) - 0.006 - top))
        standing_blade(f"RW_Pylon_{s}", "carbon", rows, 0.015, "Rear")
        ys = [0.085, 0.095, 0.150, 0.195, 0.220, 0.243, 0.266, 0.300, 0.350, 0.400, 0.440, 0.470, 0.495, 0.520, 0.550, 0.600, 0.650, 0.680, 0.696, 0.704]
        rows = [(y, s * k["x"], HUB_R + k["front"], HUB_R + k["rear"], None) for y, k in ((y, RW_PLATE(y)) for y in ys)]
        standing_blade(f"RW_Endplate_{s}", "scarlet", rows, 0.011, "Rear", sharp=1.0, points=8)
        x = RW_PLATE(0.6)["x"]
        plate(f"RW_LampRail_{s}", "carbon", outline([(-0.738, 0.698, 0.004), (-0.755, 0.692, 0.005), (-0.755, 0.528, 0.005), (-0.736, 0.522, 0.004)], 0.8),
              lambda d, y: (s * x, y, HUB_R + d), 0.018, 0.003, inner=(), group="Rear")
        for i in range(8):
            y = 0.534 + 0.0195 * i
            mark(f"RW_BrakeLED_{s}_{i}", "brake", [(s * x + u, y + v, HUB_R - 0.7562) for u, v in ((-0.0062, 0), (0.0062, 0), (0.0062, 0.0168), (-0.0062, 0.0168))], (0, 0, -1))
        a, b = rw_point(RW_FLAPS[1], 0.30), rw_point(RW_FLAPS[1], 0.92)
        off, turn = 0.0058, RW_FLAPS[1][3]
        for x0, w in ((0.380, 0.020), (0.415, 0.060)):  # two slashes on the flap, only seen on ghosts
            mark(f"RW_DRS_Slash_{s}_{x0}", "ceramic", [(s * u, y - off * math.cos(turn), HUB_R + d - off * math.sin(turn)) for u, (d, y) in ((x0, a), (x0 + w, a), (x0 + w + 0.030, b), (x0 + 0.030, b))], (0, 0, -1))
    # One low bar ties the feet of the endplates to the tail. It carries no air: a flat section without camber.
    wing("RW_Brace", "carbon", [(x, HUB_R - 0.425, 0.158, 0.078, 0.0) for x in np.linspace(-0.358, 0.358, 5)], 0.17, 0.0, "Rear")

    for i in range(5):  # the lamp in the end of the tail
        for j in (-1, 0, 1):
            cx, cy = j * 0.0245, 0.130 + (i - 2) * 0.0225
            mark(f"RW_RainLED_{i}_{j}", "rain", [(cx + u, cy + v, HUB_R - 0.7434) for u, v in (
                (-0.0100, -0.0060), (-0.0070, -0.0090), (0.0070, -0.0090), (0.0100, -0.0060), (0.0100, 0.0060), (0.0070, 0.0090), (-0.0070, 0.0090), (-0.0100, 0.0060))], (0, 0, -1))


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
    """The wing leaves the car as one part and its flaps turn, so both have their own entry. The lamp stays in the tail."""
    sets = {"rearAero": lambda n: not n.startswith("RW_DRS"), "rearFlap": lambda n: n.startswith("RW_DRS")}
    lines = ["// Generated by tools/blender/ar01_hero.py. Do not edit.",
             "/** Height and z of the flaps' hinge line, and the two joints of the actuator rod while the flaps are shut. */",
             f"export const rearHinge = [{RW_HINGE[0]:.4f}, {RW_HINGE[1]:.4f}], rearRod = [{', '.join(f'{v:.4f}' for q in RW_ROD for v in q)}];"]
    for export, wanted in sets.items():
        lines.append(f"export const {export} = {{")
        for mat, parts in sorted(triangles("Rear_near").items()):
            verts, index = {}, []
            for name, co, tri in parts:
                if not wanted(name):
                    continue
                normals = corner_normals(co, tri)
                for t, f in enumerate(tri):
                    if len({tuple(np.round(10000 * co[v]).astype(int)) for v in f}) < 3:
                        continue  # too small for the steps of the file
                    for k, v in enumerate(f):
                        packed = struct.pack("<hhhbbb", *(round(10000 * q) for q in co[v]), *(round(127 * q) for q in normals[t, k]))
                        index.append(verts.setdefault(packed, len(verts)))
            if not index:
                continue
            raw = b"".join(verts) + struct.pack(f"<{len(index)}H", *index)
            lines.append(f'  {mat}: [{len(verts)}, "{base64.b64encode(raw).decode("ascii")}"],')
            print(f"  {export} {mat}: {len(verts)} vertices, {len(index) // 3} triangles")
        lines.append("};")
    OUT_REAR_JS.write_text("\n".join(lines + [""]), encoding="ascii", newline="\r\n")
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
        build_floor()
        build_running_gear()
        build_diffuser()
        build_tail()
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
