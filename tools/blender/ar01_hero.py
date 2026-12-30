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
    "radiator": "1b2029", "brake": "ff1a14", "rain": "ff1418", "drl": "e2f8ff", "tcam_accent": "f2cf1d", "suit": "8a1a22", "suit_dark": "17191e",
}
SIDES = (-1, 1)
# Anchors, the same names and numbers as in worker/public/js/car-size.js: parts are tied to these.
HUB_F, HUB_R, HUB_X = 1.30, -1.30, 0.84
HUB_Y = 0.026  # height of the front wheels while the car stands still
# The front wing hangs this far below the height its numbers are written for (FW_DROP in car-size.js): 0.11 m above the
# road instead of 0.16. At top speed the nose sinks about 0.07 m on its springs and tyres, so it cannot hang lower.
FW_DROP = 0.045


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


def add_mesh(name, mat, verts, faces, group="Body", outward=None, seen=None):
    """`outward` turns every face that way; `seen` turns an open piece as a whole towards the place it is looked at from."""
    data = bpy.data.meshes.new(name)
    bm = bmesh.new()
    if name.startswith("FW_") and not name.startswith(("FW_Pylon", "FW_Actuator")):  # those two reach from the wing to the nose
        verts = [(p[0], p[1] - FW_DROP, p[2]) for p in verts]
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
        if seen is not None:
            eye = to_bl(seen)
            if sum(f.calc_area() * f.normal.dot((eye - f.calc_center_median()).normalized()) for f in bm.faces) < 0:
                bmesh.ops.reverse_faces(bm, faces=bm.faces[:])
    else:
        want = to_bl(outward)
        for f in bm.faces:
            f.normal_update()
            if f.normal.dot(want) < 0:
                f.normal_flip()
    bmesh.ops.triangulate(bm, faces=bm.faces[:], quad_method="FIXED", ngon_method="BEAUTY")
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


def loft(name, mat, rings, front=True, back=True, group="Body", seen=None):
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
    return add_mesh(name, mat, verts, faces, group, seen=seen)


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


def closer(edge, step):
    """The same outline with corners at most `step` apart, for a sheet that bends."""
    out = []
    for p, q in zip(edge, list(edge[1:]) + [edge[0]]):
        n = max(1, math.ceil(math.dist(p, q) / step))
        out += [tuple(a + (b - a) * i / n for a, b in zip(p, q)) for i in range(n)]
    return out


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


def sheet(name, mat, edge, at, thick, rows, cols, rim=0.005, also=(), group="Body"):
    """A thin panel cut from a curved surface, as an even grid, so that light runs over it without facets. Its rims are
    chamfered. A line across the outline at any height (its second coordinate) may cut it only twice; `also` are heights
    of corners that need a row of their own."""
    edge = np.array(edge, float)
    low, high = edge[:, 1].min(), edge[:, 1].max()

    def cut(v):
        hits = [p[0] + (q[0] - p[0]) * (v - p[1]) / (q[1] - p[1]) for p, q in zip(edge, np.roll(edge, -1, axis=0))
                if (p[1] - v) * (q[1] - v) <= 0 and p[1] != q[1]]
        return min(hits), max(hits)

    def place(u, v, h):
        e = 1e-3
        m = np.array(at(u, v), float)
        n = np.cross(np.array(at(u + e, v)) - m, np.array(at(u, v + e)) - m)
        return m + n / max(1e-12, np.linalg.norm(n)) * (thick * 0.5 * h)

    vs = [low + 1e-4, *sorted([*np.linspace(low + rim, high - rim, rows), *also]), high - 1e-4]
    wide = cols + 2
    verts, faces = [], []
    for face in (1, -1):
        for j, v in enumerate(vs):
            a, b = cut(v)
            r = min(rim, (b - a) * 0.3)
            us = [a, *np.linspace(a + r, b - r, cols), b]
            verts += [tuple(place(u, v, face * (0.35 if j in (0, len(vs) - 1) or i in (0, wide - 1) else 1.0))) for i, u in enumerate(us)]
    back = len(vs) * wide
    for base in (0, back):
        faces += [(base + j * wide + i, base + j * wide + i + 1, base + (j + 1) * wide + i + 1, base + (j + 1) * wide + i) for j in range(len(vs) - 1) for i in range(wide - 1)]
    loop = [i for i in range(wide)] + [j * wide + wide - 1 for j in range(1, len(vs))] + [(len(vs) - 1) * wide + i for i in range(wide - 2, -1, -1)] + [j * wide for j in range(len(vs) - 2, 0, -1)]
    faces += [(a, b, back + b, back + a) for a, b in zip(loop, loop[1:] + loop[:1])]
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
    (HUB_F + 1.080, -0.042, 0.070, 0.0300, 0.0260, 2.3, 2.3, 0.03, 0.000),  # the tip droops to the wing
    (HUB_F + 0.900, -0.002, 0.102, 0.0520, 0.0400, 2.5, 2.6, 0.06, 0.001),
    (HUB_F + 0.680, 0.052, 0.134, 0.0720, 0.0570, 2.8, 3.0, 0.08, 0.003),
    (HUB_F + 0.440, 0.106, 0.162, 0.0900, 0.0780, 3.0, 3.4, 0.09, 0.004),
    (HUB_F + 0.200, 0.146, 0.184, 0.1130, 0.1020, 3.2, 3.8, 0.09, 0.005),
    (HUB_F, 0.160, 0.208, 0.1400, 0.1240, 3.3, 4.2, 0.08, 0.005),
    (1.120, 0.161, 0.254, 0.1715, 0.1610, 3.4, 4.6, 0.07, 0.006),
    (0.960, 0.168, 0.299, 0.2003, 0.2133, 3.5, 4.7, 0.06, 0.005),
    (0.840, 0.182, 0.318, 0.2140, 0.2550, 3.6, 4.8, 0.05, 0.004),
    (0.660, 0.192, 0.338, 0.2180, 0.2680, 3.6, 4.8, 0.04, 0.002),
])
NOSE_ROUND, NOSE_TIP = HUB_F + 1.080, HUB_F + 1.158
NOSE_JOINT = HUB_F + 0.200  # the nose cone comes off here (nose_cone in car.js)


def nose_ring(z, segs, inset=0.0):
    s = NOSE(min(z, NOSE_ROUND))
    for k in ("rx", "top", "bot"):
        s[k] -= inset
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
    zs = [(z, 0.0) for z in tip + list(np.linspace(NOSE_ROUND, 0.660, level.n(36, 18)))[1:]]
    if level.small_parts:  # the joint of the nose cone: a gap of 2 mm between two panels
        gap = [(NOSE_JOINT + 0.0018, 0.0), (NOSE_JOINT + 0.0010, 0.0022), (NOSE_JOINT - 0.0010, 0.0022), (NOSE_JOINT - 0.0018, 0.0)]
        zs = sorted([q for q in zs if abs(q[0] - NOSE_JOINT) > 0.008] + gap, reverse=True)
    loft("Nose_Monocoque", "scarlet", [nose_ring(z, segs, inset) for z, inset in zs])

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
    # The short nose taper makes the cubic overshoot on the long side
    # of the tub. Keep its half-width inside the widest control section.
    widths = keel.v[:, keel.columns.index("rx")]
    shoulder = widths.argmax()

    def keel_section(z):
        shape = keel(z)
        if z > keel.z[shoulder]:
            shape["rx"] = min(shape["rx"], widths[shoulder])
        return ring(z, segs=level.n(28, 16, True), **shape)

    stations = [*np.linspace(0.985, 0.80, level.n(7, 5)), *np.linspace(0.80, -0.48, level.n(9, 6))[1:]]
    loft("Survival_Keel", "carbon", [keel_section(z) for z in stations])


# --- Cockpit rim, headrest, driver of the far car ----------------------------

def ahead(now, later):
    """A place between the cockpit and the front axle: for the axle at 1.30, and for the long car with it at 1.70."""
    return now + (later - now) * (HUB_F - 1.30) / 0.40


def astern(now, later):
    """The same behind the cockpit, for the rear axle at -1.30 and at -1.70."""
    return now + (later - now) * (-1.30 - HUB_R) / 0.40


def cull(obj, hidden):
    """Takes out the faces of which every corner lies where nobody can see it."""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    gone = [f for f in bm.faces if all(hidden(v.co.x, v.co.z, -v.co.y) for v in f.verts)]
    bmesh.ops.delete(bm, geom=gone, context="FACES")
    bm.to_mesh(obj.data)
    bm.free()
    return obj


# The cockpit side: low beside the wheel, up to the height of the chin beside the head, then into the engine cover.
RIM = Table("cx cy rx top bot nt nb", [
    (1.020, 0.185, 0.195, 0.042, 0.100, 0.120, 3.0, 3.6), (0.780, 0.262, 0.238, 0.055, 0.130, 0.175, 3.0, 3.8),
    (0.480, 0.318, 0.258, 0.060, 0.150, 0.185, 3.0, 3.8), (0.200, 0.328, 0.274, 0.058, 0.164, 0.190, 3.0, 3.8),
    (0.000, 0.326, 0.288, 0.057, 0.184, 0.195, 3.0, 3.8), (-0.160, 0.310, 0.298, 0.057, 0.212, 0.190, 3.0, 3.8),
    (-0.320, 0.284, 0.304, 0.058, 0.226, 0.190, 2.9, 3.8), (-0.500, 0.240, 0.284, 0.056, 0.194, 0.170, 2.6, 3.6),
    (-0.700, 0.200, 0.250, 0.050, 0.136, 0.140, 2.4, 3.4), (-0.880, 0.170, 0.215, 0.040, 0.080, 0.110, 2.3, 3.2),
])


def rim_ring(z, s, segs):
    k = RIM(z)
    k["cx"] *= s
    return ring(z, pinch=0.06, skew=-s * 0.015, segs=segs, **k)


def build_cockpit():
    for s in SIDES:
        loft(f"Cockpit_Coaming_{s}", "scarlet", [rim_ring(z, s, level.n(26, 16, True)) for z in np.linspace(1.02, -0.88, level.n(30, 15))])

        # A thin black edge where the paint ends and the lining begins.
        path = []
        for z in np.linspace(0.700, -0.340, level.n(18, 10)):
            pts = [p for p in rim_ring(z, 1, 72) if p[1] > RIM(z)["cy"]]
            x, y, _ = min(pts, key=lambda p: p[0] * 0.80 - p[1] * 0.60)
            path.append((s * (x - 0.0005), y - 0.0015, z))
        tube(f"Cockpit_Edge_{s}", "carbon", path, [(0.0045, 0.0070)] * 2, segs=level.n(8, 5))

    # One horseshoe round the head: low at the arms, and beside and behind the helmet as high as the middle of the visor, so
    # that from the side the chin is hidden and only the upper half of the helmet shows. It stands inside the legs of the halo.
    half = [(0.262, 0.399, 0.245, 0.018, 0.014), (0.250, 0.426, 0.180, 0.028, 0.034), (0.238, 0.4485, 0.060, 0.036, 0.0565), (0.230, 0.4755, -0.080, 0.040, 0.0795),
            (0.208, 0.494, -0.205, 0.038, 0.096), (0.150, 0.503, -0.302, 0.032, 0.102), (0.070, 0.506, -0.340, 0.027, 0.104)]
    line = spline(half + [(0.0, 0.507, -0.347, 0.026, 0.105)] + [(-x, y, z, w, h) for x, y, z, w, h in half[::-1]], level.n(33, 19) // 2 * 2 + 1)
    rings, segs = [], level.n(18, 10, True)
    for i, (x, y, z, w, h) in enumerate(line):
        t = line[min(i + 1, len(line) - 1)][:3] - line[max(i - 1, 0)][:3]
        out = np.array([t[2], -t[0]]) / math.hypot(t[0], t[2])
        pts = []
        for k in range(segs):
            a = k / segs * math.tau
            u = math.copysign(abs(math.cos(a)) ** 0.72, math.cos(a)) * w
            v = math.copysign(abs(math.sin(a)) ** 0.72, math.sin(a)) * h
            pts.append((x + out[0] * u, y + v, z + out[1] * u))
        rings.append(pts)
    loft("Cockpit_Headrest", "lining", rings)
    plate("Cockpit_Floor", "lining", outline([(-0.28, 0.04, 0.01), (0.28, 0.04, 0.01), (0.28, 0.76, 0.01), (-0.28, 0.76, 0.01)]),
          lambda x, z: (x, 0.170, z), 0.060, 0.005, inner=())
    if not level.small_parts:
        build_far_driver()


def build_far_driver():
    """What one sees of a rival below the helmet: lined walls, chest, arms, gloves on a wheel, thighs, belts. The suit has
    materials of its own, because the game takes the driver away when he has got out."""
    for s in SIDES:
        wall = [[(s * (x + 0.004), y, z) for x, y in ((k["cx"] - k["rx"] * 0.98, 0.19), (k["cx"] - k["rx"] * 0.99, 0.32), (k["cx"] - k["rx"] * 0.94, k["cy"] + k["top"] * 0.80))]
                for z in (0.66, 0.44, 0.22, 0.0, -0.16, -0.32) for k in (RIM(z),)]
        verts = [p for row in wall for p in row]
        faces = [(r * 3 + k, r * 3 + k + 1, r * 3 + k + 4, r * 3 + k + 3) for r in range(5) for k in range(2)]
        add_mesh(f"Cockpit_Wall_{s}", "lining", verts, faces, outward=(-s, 0, 0))
        tube(f"Driver_Upper_{s}", "suit", [(s * 0.165, 0.440, -0.150), (s * 0.215, 0.395, -0.060), (s * 0.232, 0.335, 0.075)], [(0.052, 0.052), (0.044, 0.046)], segs=7)
        tube(f"Driver_Fore_{s}", "suit", [(s * 0.234, 0.330, 0.060), (s * 0.205, 0.345, 0.200), (s * 0.158, 0.368, 0.330)], [(0.043, 0.043), (0.030, 0.031)], segs=7)
        tube(f"Driver_Glove_{s}", "suit_dark", [(s * 0.160, 0.368, 0.322), (s * 0.140, 0.374, 0.372), (s * 0.128, 0.368, 0.412)], [(0.031, 0.034), (0.026, 0.040)], segs=7)
        tube(f"Driver_Thigh_{s}", "suit", [(s * 0.085, 0.245, 0.060), (s * 0.090, 0.275, 0.300), (s * 0.095, 0.262, 0.560)], [(0.070, 0.066), (0.056, 0.058)], segs=7)
    add_mesh("Cockpit_Bulkhead", "lining", [(-0.30, 0.190, 0.655), (0.30, 0.190, 0.655), (0.29, 0.350, 0.655), (0.20, 0.390, 0.655), (-0.20, 0.390, 0.655), (-0.29, 0.350, 0.655)],
             [(0, 1, 2, 3, 4, 5)], outward=(0, 0, -1))
    chest = Table("cy rx top bot", [(0.130, 0.270, 0.120, 0.070, 0.09), (0.020, 0.320, 0.165, 0.090, 0.12), (-0.120, 0.370, 0.190, 0.095, 0.16), (-0.250, 0.390, 0.190, 0.085, 0.18)])
    loft("Driver_Chest", "suit", [ring(z, nt=2.4, nb=2.4, segs=12, **chest(z)) for z in (0.130, 0.080, 0.0, -0.120, -0.250)], back=False)
    def on_chest(x, z):
        pts = [p for p in ring(z, nt=2.4, nb=2.4, segs=48, **chest(z)) if p[1] >= chest(z)["cy"]]
        pts.sort()
        return float(np.interp(x, [p[0] for p in pts], [p[1] for p in pts]))
    for s in SIDES:
        zs = np.linspace(0.105, -0.235, 6)
        verts = [(s * x, on_chest(x, z) + 0.004, z) for z in zs for x in (0.052 + 0.10 * (0.105 - z), 0.094 + 0.10 * (0.105 - z))]
        add_mesh(f"Driver_Belt_{s}", "suit_dark", verts, [(2 * k, 2 * k + 1, 2 * k + 3, 2 * k + 2) for k in range(5)], outward=(0, 1, 0))
    wheel = outline([(-0.138, -0.052, 0.03), (-0.128, 0.050, 0.03), (-0.050, 0.066, 0.03), (0.050, 0.066, 0.03), (0.128, 0.050, 0.03), (0.138, -0.052, 0.03),
                     (0.060, -0.070, 0.03), (-0.060, -0.070, 0.03)], 0.7)
    lean = 0.42
    plate("Driver_Wheel", "carbon", wheel, lambda u, v: (u, 0.362 + v * math.cos(lean), 0.428 + v * math.sin(lean)), 0.030, 0.008, inner=())
    tube("Driver_Column", "carbon", [(0, 0.360, 0.430), (0, 0.315, 0.660)], (0.022, 0.022), segs=6)


# --- Sidepods ---------------------------------------------------------------

# Outer and inner side, roof, height of the widest line, underside. The underside lies high beside the driver and runs down
# to the floor behind him; the outer side draws in before the rear wheel and ends inside the engine cover.
POD = Table("out in roof cy low nt nb", [
    (0.585, 0.702, 0.300, 0.345, 0.236, 0.112, 3.7, 2.5), (0.300, 0.736, 0.300, 0.350, 0.230, 0.086, 3.7, 2.5),
    (0.000, 0.738, 0.290, 0.331, 0.200, 0.034, 3.5, 2.5), (astern(-0.300, -0.340), 0.702, 0.260, 0.290, 0.156, -0.040, 3.2, 2.6),
    (astern(-0.600, -0.760), 0.602, 0.210, 0.238, 0.102, -0.110, 3.0, 2.7), (astern(-0.850, -1.120), 0.446, 0.180, 0.198, 0.062, -0.142, 2.7, 2.8),
    (astern(-0.950, -1.260), 0.366, 0.140, 0.180, 0.053, -0.130, 2.5, 2.7), (HUB_R + 0.250, 0.298, 0.100, 0.164, 0.044, -0.108, 2.4, 2.6),
    (HUB_R + 0.170, 0.258, 0.080, 0.148, 0.040, -0.086, 2.3, 2.5), (HUB_R + 0.120, 0.232, 0.060, 0.138, 0.040, -0.074, 2.3, 2.5),
])
# The dark body under the pod: it leaves the tub behind the inlet and swells into the floor.
LOWER = Table("out top", [
    (0.565, 0.300, 0.170), (0.500, 0.345, 0.170), (0.400, 0.392, 0.160), (0.250, 0.430, 0.145), (0.000, 0.472, 0.100),
    (astern(-0.250, -0.290), 0.502, 0.030), (astern(-0.500, -0.640), 0.472, -0.030), (astern(-0.750, -0.990), 0.380, -0.060), (astern(-0.950, -1.250), 0.270, -0.070),
])
POD_FRONT = 0.585


def pod_front(x, y):
    """How far the edge of the inlet lies ahead of its plane: roof before underside, swept back outwards, and drawn
    forward along the tub, so that both lips run out into it."""
    x = abs(x)
    return 0.24 * (y - 0.235) - 0.17 * max(0.0, x - 0.44) + 0.075 * min(1.0, max(0.0, (0.46 - x) / 0.12)) ** 2


def pod_ring(z, s, segs, inset=0.0, duct=0.0):
    """`inset` draws the outline in; `duct` (0 to 1) brings the inner side out of the tub."""
    k = POD(min(z, POD_FRONT))
    out, inner = k["out"] - inset, k["in"] + (0.392 - k["in"]) * duct + inset * 0.4
    follow = smooth(0.24, POD_FRONT, z)
    return ring(z, s * (out + inner) / 2, k["cy"], (out - inner) / 2, k["roof"] - k["cy"] - inset, k["cy"] - k["low"] - inset, k["nt"], k["nb"],
                segs=segs, skew=s * 0.010, shear=lambda x, y: pod_front(x, y) * follow)


def pod_top(x, z):
    pts = [p for p in pod_ring(z, 1, 96) if p[1] >= POD(z)["cy"]]
    pts.sort()
    return float(np.interp(x, [p[0] for p in pts], [p[1] for p in pts]))


def build_sidepods():
    segs = level.n(42, 22, True)
    inside = lambda x, y, z: abs(x) < (0.312 if z > -0.45 else COVER(z)["b"] - 0.045) and z < 0.52
    for s in SIDES:
        zs = np.concatenate([np.linspace(POD_FRONT, 0.30, level.n(8, 5)), np.linspace(0.30, HUB_R + 0.450, level.n(24, 11))[1:], np.linspace(HUB_R + 0.450, HUB_R + 0.120, level.n(12, 6))[1:]])
        cull(loft(f"Sidepod_Body_{s}", "scarlet", [pod_ring(z, s, segs) for z in zs], front=False), inside)

        # The lip starts on the edge of the paint, turns round in 8 mm and becomes the duct.
        turn = np.linspace(0, math.pi, level.n(7, 4))
        lip = [(POD_FRONT + 0.013 * math.sin(a), 0.0085 * (1 - math.cos(a)), 0.0) for a in turn] + [(POD_FRONT - 0.035, 0.0205, 0.20)]
        duct = [lip[-1], (POD_FRONT - 0.080, 0.026, 0.85), (POD_FRONT - 0.150, 0.034, 1.0), (POD_FRONT - 0.270, 0.046, 1.0)]

        def inlet(rows):
            rings = []
            for z, inset, out in rows:
                r = pod_ring(POD_FRONT, s, segs, inset, out)
                back = smooth(POD_FRONT - 0.270, POD_FRONT, z)
                rings.append([(x, y - 0.030 * (1 - back), z + (q - POD_FRONT) * (0.35 + 0.65 * back)) for x, y, q in r])
            return rings
        mouth = (s * 0.54, 0.235, POD_FRONT - 0.02)
        loft(f"Sidepod_Inlet_{s}", "carbon", inlet(lip), front=False, back=False, seen=(s * 0.54, 0.235, POD_FRONT + 0.5))
        # Bare matte carbon, which takes the daylight at its mouth and the pod's shadow further in: the cloth of the cockpit stayed black.
        loft(f"Sidepod_Duct_{s}", "carbon_matte", inlet(duct), front=False, back=False, seen=mouth)
        loft(f"Sidepod_Core_{s}", "radiator", inlet([duct[-1], (duct[-1][0] - 0.004, 0.046, 1.0)]), front=False, seen=mouth)

        rings = []
        zs = [0.565] + list(np.linspace(0.520, LOWER.z[0], level.n(20, 11)))
        for z in zs:
            k = LOWER(z)
            inner, low = 0.180, -0.144
            half, mid = (k["out"] - inner) / 2, (k["top"] + low) / 2
            rings.append(ring(z, s * (inner + half), mid, half, k["top"] - mid, mid - low, 3.0, 4.0, foot=0.045 * smooth(0.56, 0.35, z), segs=level.n(26, 14, True)))
        cull(loft(f"Sidepod_Undercut_{s}", "obsidian", rings), lambda x, y, z: abs(x) < 0.26)
        # Cooling louvres in the roof, where gillSlots in car-shape.js says: each a low closed body that grows out of the skin, rises
        # 6 mm to the rear and falls to the skin again behind a lip, with both ends inside the panel. The paint darkens the fall
        # into an opening (car.js, apexGill). Open blades twice as high showed their torn ends from the car behind.
        for g in range(6 if level.small_parts else 0):
            z0, x0, wide = -0.345 - 0.062 * g, POD(-0.345 - 0.062 * g)["out"] - 0.215 + 0.010 * g, 0.066 - 0.004 * g
            us = (-1.0, -0.86, -0.45, 0.0, 0.45, 0.86, 1.0)
            rows = ((0.0, -0.0012), (0.030, 0.0056), (0.036, 0.0065), (0.0445, -0.0012))  # distance behind the front edge, height
            verts = [(s * (x0 + wide * u), pod_top(x0 + wide * u, z0 - back) + (up if up < 0 else up * (1 - abs(u) ** 3)), z0 - back)
                     for back, up in rows for u in us]
            n = len(us)
            faces = [(r * n + k, r * n + k + 1, r * n + n + k + 1, r * n + n + k) for r in range(len(rows) - 1) for k in range(n - 1)]
            add_mesh(f"Sidepod_Gill_{s}_{g}", "scarlet", verts, faces, outward=(0, 1, -0.4))


# --- Engine cover, air intake, spine and camera -----------------------------

# One skin: a low wide body, the tall narrow duct behind the intake and the fin, joined by soft fillets.
# Body: half width, widest line, top, squareness; duct: half width, widest line, top; fin: crest, half thickness; and how
# far the round roof of the duct has become a slope that runs out into the fin. Duct and crest fall in one line from the
# intake to the tail, the crest a few centimetres over the duct: a spine, not a board. BASE.duct and BASE.fin in car-shape.js
# follow these numbers.
COVER = Table("b cb tb nt d yd td fin w slope", [
    (-0.388, 0.296, 0.200, 0.478, 2.7, 0.1265, 0.660, 0.805, 0.800, 0.0120, 0.0), (-0.425, 0.326, 0.200, 0.508, 2.7, 0.128, 0.658, 0.805, 0.800, 0.0120, 0.0),
    (astern(-0.500, -0.520), 0.334, 0.200, 0.500, 2.6, 0.129, 0.645, 0.804, 0.800, 0.0120, 0.10),
    (astern(-0.640, -0.760), 0.332, 0.190, 0.462, 2.5, 0.112, 0.560, 0.745, 0.752, 0.0120, 0.55), (astern(-0.825, -1.180), 0.322, 0.170, 0.412, 2.4, 0.084, 0.450, 0.640, 0.664, 0.0120, 1.0),
    (astern(-1.000, -1.390), 0.294, 0.130, 0.376, 2.3, 0.060, 0.390, 0.530, 0.566, 0.0110, 1.0), (HUB_R + 0.150, 0.252, 0.100, 0.350, 2.3, 0.040, 0.350, 0.440, 0.482, 0.0090, 1.0),
    (HUB_R + 0.112, 0.240, 0.092, 0.345, 2.3, 0.032, 0.345, 0.412, 0.452, 0.0078, 1.0), (HUB_R + 0.082, 0.230, 0.086, 0.340, 2.3, 0.023, 0.340, 0.370, 0.398, 0.0066, 1.0),
    # Behind the partner's mark the spine draws in and runs out into the round roof: while a neck stood on it to the end, the edge
    # of the opening was a crooked, stepped line.
    (HUB_R + 0.050, 0.220, 0.080, 0.336, 2.3, 0.012, 0.330, 0.336, 0.338, 0.0055, 1.0),
])
COVER_LOW = -0.112
INTAKE = dict(cy=0.672, rx=0.124, top=0.131, bot=0.104, nt=2.3, nb=2.6, pinch=0.24)
INTAKE_Z = -0.366


def soft_max(a, b, k):
    k = np.minimum(k, 2 * np.maximum(a, b) + 1e-6)
    return np.maximum(a, b) + np.maximum(k - np.abs(a - b), 0) ** 2 / (4 * k)


FILL_STEP = 0.00025  # fine enough that the rounded corner has no steps for the lacquer to mirror


def fill_corner(x, r=0.045):
    """Rounds the hollow corners of a side x(y), given on even steps of FILL_STEP, with a ball of radius r. Bulges stay as they are."""
    n = round(r / FILL_STEP)
    if n < 1:
        return x
    wide = np.concatenate([np.full(n, -9.0), x, np.full(n, -9.0)])
    ball = [math.sqrt(max(0.0, r * r - (i * FILL_STEP) ** 2)) for i in range(-n, n + 1)]
    over = np.max([wide[n + i:len(wide) - n + i] + ball[i + n] for i in range(-n, n + 1)], axis=0)
    wide = np.concatenate([np.full(n, 9.0), over, np.full(n, 9.0)])
    return np.maximum(x, np.min([wide[n + i:len(wide) - n + i] - ball[i + n] for i in range(-n, n + 1)], axis=0))


def even_half(x, y, count):
    """`count` points on half an outline from the bottom to the top, closer together where it turns."""
    step = np.hypot(np.diff(x), np.diff(y))
    keep = np.concatenate([[True], step > 1e-7])
    x, y = x[keep], y[keep]
    run = np.concatenate([[0], np.cumsum(np.hypot(np.diff(x), np.diff(y)))])
    # The turning is read every 2 mm: on the fine outline itself it is mostly rounding, and differs from ring to ring.
    far = np.linspace(0, run[-1], max(48, round(run[-1] / 0.002)))
    dx, dy = np.diff(np.interp(far, run, x)), np.diff(np.interp(far, run, y))
    way = np.unwrap(np.arctan2(dy, dx))
    turn = np.abs(np.diff(way, prepend=way[0])) + np.abs(np.diff(way, append=way[-1]))
    s = np.concatenate([[0], np.cumsum(1 / len(dx) + 0.42 * turn / turn.sum())])
    at = np.interp(np.linspace(0, s[-1], count), s, far)
    return np.interp(at, run, x), np.interp(at, run, y)


def cover_ring(z, count):
    k = COVER(z)
    top = max(k["tb"], k["td"], k["fin"])
    y = COVER_LOW + (top - COVER_LOW) * (1 - np.cos(np.linspace(0, math.pi, 3600))) / 2
    bulge = lambda t, n: np.maximum(0.0, 1 - np.clip(np.abs(t), 0, 1) ** n) ** (1 / n)
    body = k["b"] * np.where(y > k["cb"], bulge((y - k["cb"]) / (k["tb"] - k["cb"]), k["nt"]), bulge((k["cb"] - y) / (k["cb"] - COVER_LOW), 4.0))
    t = np.clip((y - k["yd"]) / (k["td"] - k["yd"]), 0, 1)
    duct = (1 - k["slope"]) * k["d"] * bulge(t, 2.4) + k["slope"] * (k["w"] + (k["d"] - k["w"]) * (1 - t * t * (3 - 2 * t)))
    fin = k["w"] * bulge((y - k["fin"] + 0.014) / 0.014, 2.0) * (y > k["fin"] - 0.014) + k["w"] * (y <= k["fin"] - 0.014)
    cap = bulge((y - top + 0.012) / 0.012, 2.0) * (y > top - 0.012) + (y <= top - 0.012)
    x = np.maximum(soft_max(body, duct, 0.075), fin * (y < k["fin"])) * cap
    even = np.arange(COVER_LOW, top, FILL_STEP)
    # The ball must fit below the crest. Where the spine runs out it did not, and its fill ended as a flat shelf with a sharp edge.
    fill = max(0.0, min(0.045, 0.9 * (top - 0.014 - k["tb"])))
    x = np.maximum(x, np.interp(y, even, fill_corner(np.interp(even, y, x), fill)) * (y < top - 0.014))
    x[0] = x[-1] = 0.0
    x, y = even_half(x, y, count // 2 + 1)
    z = z - 0.10 * (np.clip(y, 0.567, 0.803) - 0.672) * smooth(-0.66, -0.40, z)
    return [(a, b, c) for a, b, c in zip(x, y, z)] + [(-a, b, c) for a, b, c in zip(x[-2:0:-1], y[-2:0:-1], z[-2:0:-1])]


def intake_ring(count, inset=0.0, back=0.0, drop=0.0):
    k = {**INTAKE, **{q: INTAKE[q] - inset for q in ("rx", "top", "bot")}}
    pts = np.array(ring(0.0, segs=720, **k))
    half = pts[pts[:, 0] >= -1e-9]
    half = half[np.argsort(np.arctan2(half[:, 0], -(half[:, 1] - k["cy"])))]
    x, y = even_half(half[:, 0], half[:, 1], count // 2 + 1)
    x[0] = x[-1] = 0.0
    z = INTAKE_Z - back - 0.10 * (y - 0.672)  # the roof of the mouth stands a little behind its floor
    y = y - drop
    return [(a, b, c) for a, b, c in zip(x, y, z)] + [(-a, b, c) for a, b, c in zip(x[-2:0:-1], y[-2:0:-1], z[-2:0:-1])]


def intake_behind(cover, grow, back):
    """The edge of the intake with one corner for each corner of the first ring of the cover, seen from the middle of the mouth."""
    dense = np.array(intake_ring(720, -grow, back)[:361])
    way = lambda x, y: np.arctan2(x, -(y - INTAKE["cy"]))
    n = len(cover) // 2 + 1
    half = np.array(cover[:n])
    at = np.maximum.accumulate(way(half[:, 0], half[:, 1]))
    at = np.linspace(0, 1, n) * 1e-3 + at * (1 - 1e-3 / math.pi)
    pts = [tuple(np.interp(a, way(dense[:, 0], dense[:, 1]), dense[:, i]) for i in range(3)) for a in at]
    return pts + [(-x, y, z) for x, y, z in pts[-2:0:-1]]


def build_engine_cover():
    segs = 72 if level is NEAR else level.n(56, 28, True)  # the near skin needs the corners for the hollow between body and duct
    # Closer rings behind the hoop, where the round duct turns into the spine: with even steps the back of the intake showed flat faces.
    zs = np.concatenate([[-0.388], np.linspace(-0.405, -0.800, level.n(19 if level is NEAR else 12, 6)), np.linspace(-0.800, HUB_R + 0.150, level.n(11, 6))[1:],
                         np.linspace(HUB_R + 0.150, HUB_R + 0.050, level.n(8, 5))[1:]])
    rings = [cover_ring(z, segs) for z in zs]
    loft("Engine_Cover", "scarlet", [intake_behind(rings[0], 0.0, 0.0), intake_behind(rings[0], 0.0025, 0.014)] + rings, front=False, back=False)
    end = np.array(cover_ring(HUB_R + 0.050, segs))
    mid = np.array([0.0, 0.110, 0.0])
    inset = lambda rows: [[tuple(mid + (p - mid) * (f, f, 1) + (0, 0, dz)) for p in end] for f, dz in rows]
    # The skin turns inwards over 7 mm and keeps its paint there: a rim with a thickness. The lining went up to the very edge and
    # drew it as a crooked black line round a skin as thin as paper.
    loft("Engine_Exit_Lip", "scarlet", inset(((1.0, 0.0), (0.988, -0.004), (0.968, 0.0))), front=False, back=False, seen=(0, 0.12, HUB_R - 0.4))
    loft("Engine_Exit", "lining", inset(((0.968, 0.0), (0.945, 0.055))), front=False, seen=(0, 0.12, HUB_R - 0.4))

    turn = np.linspace(0, math.pi, level.n(7, 4))
    segs = level.n(56, 20, True)  # the hoop is seen from the car behind and from the cockpit camera: no corners in its rim
    edge = [intake_ring(segs, 0.0085 * (1 - math.cos(a)), -0.012 * math.sin(a)) for a in turn] + [intake_ring(segs, 0.0185, 0.030)]
    loft("Airbox_Lip", "carbon", edge, front=False, back=False, seen=(0, 0.68, 0.2))
    loft("Airbox_Duct", "lining", [edge[-1], intake_ring(segs, 0.022, 0.090, 0.006), intake_ring(segs, 0.030, 0.200, 0.030)], front=False, seen=(0, 0.68, INTAKE_Z))
    plate("Airbox_Divider", "carbon", outline([(INTAKE_Z - 0.026, 0.578, 0.004), (INTAKE_Z - 0.100, 0.572, 0.004), (INTAKE_Z - 0.114, 0.782, 0.004), (INTAKE_Z - 0.040, 0.788, 0.004)], 0.8),
          lambda z, y: (0, y, z), 0.011, inner=())

    # The camera: a short foot and a small wing-like body with the lens in its nose.
    plate("TCam_Stem", "carbon", outline([(-0.438, 0.786, 0.01), (-0.528, 0.786, 0.01), (-0.512, 0.850, 0.01), (-0.456, 0.850, 0.01)], 0.5),
          lambda z, y: (0, y, z), 0.022, 0.008, inner=())
    half = 0.086
    wing("TCam_Bar", "tcam_accent", [(half * math.sin(a), -0.436 - 0.014 * math.sin(a) ** 2, 0.857, 0.088 - 0.020 * math.sin(a) ** 2, 0.0) for a in np.linspace(-1.42, 1.42, level.n(13, 7))], 0.40, 0.0)
    loft("TCam_Lens", "obsidian", [ring(z, 0, 0.857, r, r, r, 2.0, 2.0, segs=12) for z, r in ((-0.440, 0.0120), (-0.4335, 0.0120), (-0.4320, 0.0100))], back=False)
    if level.small_parts:
        tube("Antenna", "carbon", [(0, 0.755, -0.600), (0, 0.850, -0.612)], [(0.0030, 0.0030), (0.0014, 0.0014)], segs=6)


# --- Front wing -------------------------------------------------------------

WING_TIP = 0.62   # where the four elements meet the wall at the end


def front_wing_station(x):
    """Leading edge, chord and angle of the four elements at one place along the span: main plane, second plane, two flaps."""
    a = abs(x)
    t = a / WING_TIP
    load = smooth(0.08, 0.40, a)
    mid = load * (1 - 0.62 * smooth(0.45, WING_TIP, a))  # the flaps lie down again before the wall, so they meet it low
    # The line of the two planes together: leading edge of the first, trailing edge of the second.
    z0, y0 = HUB_F + 1.190 - 0.200 * t ** 1.7, -0.118 + 0.040 * smooth(0.12, WING_TIP, a)
    span, rake = 0.270 - 0.050 * t, 0.040 + 0.030 * load * (1 - 0.30 * smooth(0.44, WING_TIP, a))
    zt, yt = z0 - span * math.cos(rake), y0 + span * math.sin(rake)
    cb, wb = 0.128 - 0.020 * t, 0.050 + 0.080 * mid
    zb, yb = zt + cb * math.cos(wb), yt - cb * math.sin(wb)
    za, ya, yl = zb - 0.012, yb - 0.018, yb - 0.015  # the first plane ends under the nose of the second
    out = [(z0, yl, math.hypot(z0 - za, yl - ya), math.atan2(ya - yl, z0 - za)), (zb, yb, cb, wb)]
    for chord, angle in ((0.158 - 0.008 * t, 0.10 + 0.24 * mid), (0.122 - 0.010 * t, 0.17 + 0.42 * mid)):
        z, y, c, w = out[-1]
        out.append((z - c * math.cos(w) + 0.015, y + c * math.sin(w) + 0.019, chord, angle))
    return out


FW_PARTS = (("FW_Mainplane", "carbon", 0.100, -0.035), ("FW_Plane2", "carbon", 0.095, -0.045),
            ("FW_Flap1", "scarlet", 0.100, -0.045), ("FW_Flap2", "scarlet", 0.105, -0.050))  # name, material, thickness, camber


def fw_on(x, i, f, side=1):
    """A point on the upper (or lower) side of element i, f along its chord: (z, y)."""
    z, y, c, w = front_wing_station(x)[i]
    thick, camber = FW_PARTS[i][2:]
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
    for i, (name, mat, thick, camber) in enumerate(FW_PARTS):
        # The painted flaps are bent by every house (car-shape.js): closer sections let their edges flow.
        count = level.n(38 if level is NEAR and mat == "scarlet" else 32, 18, True) + 1
        u = np.linspace(-1, 1, count)
        span = (0.72 * u + 0.28 * np.sin(u * math.pi / 2)) * WING_TIP
        section = foil(level.n(10, 6), 1.0, 0.0)
        rings = []
        for x in span:
            z, y, c, w = front_wing_station(x)[i]
            out = smooth(0.42, WING_TIP, abs(x))
            row = []
            for f, t in section:
                h = (t * thick + camber * 4 * f * (1 - f)) * c
                q, p = z - f * c * math.cos(w) + h * math.sin(w), y + f * c * math.sin(w) + h * math.cos(w)
                row.append((x + math.copysign(1.0, x) * out * (endplate_x(q, p) - 0.003 - WING_TIP), p, q))  # ends inside the wall, short of its outer face
            rings.append(row)
        loft(name, mat, rings)

    last = len(FW_PARTS) - 1

    def upper(x, z):
        return wing_top(x, z) - FW_DROP

    def wing_top(x, z):  # upper side of the wing under the nose, at the height its numbers are written for
        for i in range(last + 1):
            le, _, c, w = front_wing_station(x)[i]
            f = (le - z) / (c * math.cos(w))
            if f <= (0.94 if i < last else 1.0):
                return fw_on(x, i, min(1.0, max(0.0, f)))[1]
        return fw_on(x, last, 1.0)[1]

    for s in SIDES:
        blade(f"FW_Pylon_{s}", "carbon", s * 0.058, (HUB_F + 1.122, HUB_F + 1.070), (HUB_F + 0.972, HUB_F + 0.860), upper, nose_under, 0.014)
    blade("FW_Actuator", "carbon", 0.0, (HUB_F + 0.892, HUB_F + 0.905), (HUB_F + 0.735, HUB_F + 0.700), upper, nose_under, 0.036)

    front, rear = HUB_F + 1.048, HUB_F + 0.540
    for s in SIDES:
        # The wall: raked at the front, a long swept top, and cut away low at the rear, where the air leaves round the tyre.
        sheet(f"FW_Endplate_{s}", "scarlet", outline([
            (front, -0.104, 0.010), (front + 0.014, -0.066, 0.030), (HUB_F + 0.960, 0.018, 0.16), (HUB_F + 0.790, 0.096, 0.25),
            (HUB_F + 0.640, 0.118, 0.16), (HUB_F + 0.546, 0.112, 0.020), (HUB_F + 0.532, 0.030, 0.030), (HUB_F + 0.598, -0.034, 0.045),
            (HUB_F + 0.606, -0.104, 0.008)], 0.16),
            lambda z, y: (s * endplate_x(z, y), y, z), 0.009, level.n(12, 6), level.n(18, 8))

        # The foot outside of the wall: a thin shelf with a round nose, which arches up into a short tunnel at the rear.
        rings = []
        for k in np.linspace(0, 1, level.n(13, 8)):
            z = front - 0.002 - (front - rear - 0.002) * k
            wall = endplate_x(z, -0.10) - 0.003
            wide = 0.103 * max(0.10, math.sqrt(max(0.0, 1 - (1 - min(1.0, k / 0.34)) ** 2))) * (1 - 0.10 * smooth(0.85, 1.0, k))
            arch = 0.030 * smooth(0.25, 1.0, k)
            top = [(wall + wide * q, -0.100 + arch * math.sin(math.pi * q ** 0.9) ** 1.2) for q in np.linspace(0, 1, level.n(8, 5))]
            rings.append([(s * x, y + 0.003, z) for x, y in top] + [(s * x, y - 0.003, z) for x, y in top[::-1]])
        loft(f"FW_Footplate_{s}", "carbon", rings)

        # The dive plane grows out of the wall.
        def canard(x, z):
            back = max(0.0, (HUB_F + 0.900 - z) / 0.300)
            return (s * x, -0.018 + 0.070 * back ** 1.7 - 0.6 * max(0.0, x - 0.68) ** 2, z)
        plate(f"FW_Canard_{s}", "carbon", outline([
            (0.616, HUB_F + 0.900, 0.004), (0.682, HUB_F + 0.800, 0.10), (0.728, HUB_F + 0.660, 0.04), (0.726, HUB_F + 0.616, 0.012), (0.648, HUB_F + 0.606, 0.004)], 0.30), canard, 0.005,
            inner=(0.5,))

        if level.small_parts:
            # Thin metal-thin fairings that hold the three slots open.
            for x in (0.215, 0.440):
                for i in range(last):
                    a, b, c, d, e = fw_on(x, i, 0.86), fw_on(x, i + 1, 0.10), fw_on(x, i + 1, 0.30), fw_on(x, i + 1, 0.22, 0), fw_on(x, i, 0.94, 0)
                    plate(f"FW_Bracket_{s}_{x}_{i}", "carbon", outline([
                        (a[0], a[1] - 0.003, 0.003), (b[0] + 0.003, b[1] + 0.008, 0.012), (c[0], c[1] - 0.003, 0.003), (d[0], d[1], 0.003), (e[0], e[1], 0.003)], 1.7),  # corners of 3 mm need no arc
                        lambda q, h, x=x: (s * x, h, q), 0.004, 0.0015, inner=())
            # The housing of the adjuster, where the part of the upper flap that moves begins.
            x = 0.160
            # It is no bigger than the fairings of the slots, and carries the screw with which the angle is set.
            a, b, c = fw_on(x, 2, 0.86), fw_on(x, 3, 0.10), fw_on(x, 3, 0.32)
            plate(f"FW_Adjuster_{s}", "carbon", outline([
                (a[0] + 0.004, a[1] - 0.003, 0.003), (b[0] + 0.006, b[1] + 0.011, 0.010), (c[0], c[1] + 0.006, 0.005), (c[0] - 0.003, c[1] - 0.003, 0.003),
                (b[0], b[1] - 0.008, 0.003)], 0.6),
                lambda q, h: (s * x, h, q), 0.007, 0.002, inner=())
            tube(f"FW_AdjusterScrew_{s}", "titanium", [(s * x, b[1] + 0.006, b[0] - 0.004), (s * x, b[1] + 0.0165, b[0] - 0.006)], (0.0036, 0.0036), segs=8)


# --- Front suspension -------------------------------------------------------

# Where the six members of a front wheel begin inside the nose (left side) and where they end in the drum,
# with chord and thickness. FRONT_ROOTS in worker/public/js/car-corners.js has the same numbers.
FRONT_LINKS = [
    ((0.146, 0.222, HUB_F + 0.120), (HUB_X - 0.140, HUB_Y + 0.112, HUB_F), 0.092, 0.0245),
    ((0.230, 0.152, HUB_F - 0.160), (HUB_X - 0.140, HUB_Y + 0.112, HUB_F), 0.092, 0.0245),
    ((0.158, 0.080, HUB_F + 0.112), (HUB_X - 0.140, HUB_Y - 0.105, HUB_F), 0.092, 0.0245),
    ((0.236, 0.048, HUB_F - 0.215), (HUB_X - 0.140, HUB_Y - 0.105, HUB_F), 0.092, 0.0245),
    ((0.176, 0.250, HUB_F - 0.070), (HUB_X - 0.140, HUB_Y - 0.085, HUB_F), 0.066, 0.0200),
    ((0.158, 0.136, HUB_F + 0.156), (HUB_X - 0.105, HUB_Y + 0.075, HUB_F + 0.097), 0.066, 0.0200),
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
        out.append((back * (-math.cos(w) * chord * 0.5) + up * (math.sin(w) * thick * 0.5 * (0.66 + 0.44 * math.cos(w)))))
    return out


def root_fairing(name, inside, a, b, chord, thick, tall=0.013, segs=14, steps=((1.42, 2.10, -0.003), (1.22, 1.52, 0.004), (1.10, 1.22, 1.0), (1.02, 1.04, 1.15), (0.5, 0.4, 0.85))):
    """The gaiter where a link goes into the body: spread on the skin, tight round the link. A step is the growth of the chord
    and of the thickness, and how far it stands off the skin (metres if below 0.01, else a share of `tall`)."""
    a, b = np.array(a, float), np.array(b, float)
    d = (b - a) / np.linalg.norm(b - a)

    def skin(offset):  # how far along the link its line leaves the body
        low, high = -0.12, 0.35
        for _ in range(26):
            mid = (low + high) / 2
            low, high = (mid, high) if inside(a + offset + d * mid) else (low, mid)
        return low

    rings = []
    for grow, wide, up in steps:
        section = link_section(a, b, chord * grow, thick * wide, level.n(segs, 12))
        rings.append([tuple(a + o + d * (skin(o) + (up if abs(up) < 0.01 else up * tall))) for o in section])
    return loft(name, "carbon", rings, front=False)


def build_front_roots():
    for s in SIDES:
        for i, (a, b, chord, thick) in enumerate(FRONT_LINKS):
            side = np.array((s, 1, 1))
            root_fairing(f"Susp_Root_{s}_{i}", in_nose, side * a, side * b, chord, thick)


# --- Floor ------------------------------------------------------------------

FLOOR_Y = -0.150


def build_floor():
    """The flat floor with the narrow bib ahead of it, its curled edge, the board on each side, the plank with its skids."""
    half = [(0.270, ahead(0.930, 1.340), 0.08), (0.335, ahead(0.780, 1.000), 0.14), (0.352, 0.652, 0.05), (0.700, 0.622, 0.05), (0.776, 0.540, 0.08),
            (0.776, -0.100, 0.40), (0.764, astern(-0.560, -0.900), 0.30), (0.705, HUB_R + 0.372, 0.03), (0.440, HUB_R + 0.360, 0.05), (0.385, HUB_R + 0.415, 0.03)]

    def floor(x, z):
        curl = smooth(0.725, 0.776, abs(x)) * smooth(0.64, 0.48, z)
        return (x, FLOOR_Y + 0.024 * curl, z)
    plate("Venturi_Floor", "carbon_matte", outline(half + [(-x, z, r) for x, z, r in half[::-1]], 0.16), floor, 0.022, 0.010, soft=True,
          inner=(0.93, 0.86, 0.50), centre=(0, -0.10))
    plate("Floor_Plank", "lining", outline([(-0.125, HUB_F - 0.43, 0.06), (0.125, HUB_F - 0.43, 0.06), (0.125, HUB_R + 0.35, 0.02), (-0.125, HUB_R + 0.35, 0.02)], 0.6),
          lambda x, z: (x, FLOOR_Y - 0.0155, z), 0.013, 0.003, inner=())
    for x, z, wide in ((0.0, HUB_F - 0.52, 0.085), (0.075, HUB_R + 0.44, 0.030), (-0.075, HUB_R + 0.44, 0.030)):
        plate(f"Floor_Skid_{x}", "titanium", outline([(x - wide, z + 0.045, 0.01), (x + wide, z + 0.045, 0.01), (x + wide, z - 0.045, 0.01), (x - wide, z - 0.045, 0.01)], 0.8),
              lambda u, v: (u, FLOOR_Y - 0.0215, v), 0.004, 0.001, inner=())

    z0 = ahead(0.800, 1.050)
    for s in SIDES:
        # The board behind the front wheel: three slats that turn the air inwards, on one foot, held by one brace.
        for i, (d, top, x0) in enumerate(((0.0, 0.232, 0.862), (0.205, 0.172, 0.852), (0.400, 0.090, 0.840))):  # crew-space.js has their outline
            front = z0 - d

            def slat(z, y, x0=x0, front=front):
                q = max(0.0, front - z)
                return (s * (x0 - 0.20 * q - 0.55 * q * q + 0.025 * (math.hypot(y, 0.03) + y)), y, z)  # flares out towards its top, without a fold where the flare begins
            sheet(f"Floor_Board_{s}_{i}", "carbon", outline([
                (front, -0.114, 0.006), (front - 0.012, top - 0.120, 0.10), (front - 0.060, top, 0.035), (front - 0.225, top - 0.040, 0.020), (front - 0.250, -0.114, 0.006)], 0.30),
                slat, 0.006, level.n(7, 4), level.n(8, 5), rim=0.004, also=(top - 0.046, *((top - 0.026, top - 0.013) if level.small_parts else ())))  # near: rows for the round upper corners
        plate(f"Floor_Foot_{s}", "carbon", outline([
            (0.748, 0.560, 0.02), (0.792, z0 - 0.120, 0.05), (0.836, z0 + 0.012, 0.03), (0.882, z0 + 0.006, 0.02), (0.884, z0 - 0.200, 0.10), (0.862, z0 - 0.655, 0.03), (0.748, z0 - 0.690, 0.03)], 0.3),
            lambda x, z: (s * x, FLOOR_Y + 0.030, z), 0.011, inner=(0.5,))
        tube(f"Floor_Brace_{s}", "carbon", [(s * 0.833, 0.020, z0 - 0.110), (s * 0.560, 0.010, z0 - 0.140), (s * 0.290, -0.010, z0 - 0.170)], [(0.019, 0.0045)] * 2, segs=level.n(10, 6), steps=level.n(6, 3))
        # A narrow wing stands off the edge of the floor on three feet: its rolled rim is what catches the light low on the car.
        # It begins behind the last board, with a gap, so that the two never run through each other.
        zs = np.linspace(z0 - 0.690, astern(-0.540, -0.860), level.n(13, 7))
        rings = []
        for z in zs:
            k = (zs[0] - z) / (zs[0] - zs[-1])
            wide = 0.052 * math.sin(math.pi * min(1.0, max(0.0, 0.06 + 0.94 * k)) ** 0.55) ** 0.5
            x0 = 0.770 - 0.016 * smooth(0.55, 1.0, k)
            top = [(x0 + wide * q, -0.106 + 0.004 * k + 0.014 * q ** 2.4) for q in (0.0, 0.35, 0.65, 0.85, 1.0)]
            rings.append([(s * x, y + 0.0025, z) for x, y in top] + [(s * x, y - 0.0025, z) for x, y in top[::-1]])
        loft(f"Floor_EdgeWing_{s}", "carbon", rings)
        for i, z in enumerate((z0 - 0.760, -0.160, astern(-0.400, -0.660)) if level.small_parts else ()):
            plate(f"Floor_EdgeFoot_{s}_{i}", "carbon", outline([(z + 0.020, -0.132, 0.003), (z + 0.012, -0.104, 0.004), (z - 0.012, -0.104, 0.004), (z - 0.020, -0.132, 0.003)], 0.8),
                  lambda q, y: (s * 0.781, y, q), 0.004, 0.0015, inner=())
        for i, x0 in enumerate((0.395, 0.475) if level.small_parts else ()):  # two low fences on the leading edge
            def fence(z, y, x0=x0):
                return (s * (x0 + 0.35 * max(0.0, 0.66 - z) ** 2 + 0.18 * (0.66 - z)), y, z)
            plate(f"Floor_Fence_{s}_{i}", "carbon_matte", outline([
                (0.645, -0.146, 0.006), (0.600, -0.050, 0.05), (0.480, -0.034, 0.04), (0.400, -0.146, 0.006)], 0.35), fence, 0.007, inner=())
        for i, x0 in enumerate((0.560, 0.618, 0.676) if level.small_parts else ()):  # small fins ahead of the rear wheel
            z1 = HUB_R + 0.545
            plate(f"Floor_Fin_{s}_{i}", "carbon", outline([(z1, -0.144, 0.004), (z1 - 0.045, -0.086, 0.03), (z1 - 0.128, -0.086, 0.012), (z1 - 0.138, -0.144, 0.004)], 0.5),
                  lambda z, y, x0=x0: (s * (x0 + 0.16 * (z1 - z)), y, z), 0.005, inner=())
        for i, (a, b) in enumerate((((0.540, 0.055, -0.620), (0.735, -0.132, -0.520)), ((0.430, 0.050, -0.820), (0.690, -0.146, -0.700)))):
            shift = astern(0.0, -0.20)
            tube(f"Floor_Stay_{s}_{i}", "carbon", [(s * p[0], p[1], p[2] + shift) for p in (a, b)], (0.0040, 0.0040), segs=level.n(6, 4))  # 8 mm rods: thinner ones break up into dots a few metres away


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
        # A lip stands on the trailing edge, outside of the tail, which has its own box in car.js. It follows the roof
        # round the corner and runs out on the side wall, so no end of it hangs in the air.
        top, wide, bend = diffuser_roof(-0.418) + 0.004, 0.372, 0.045
        turn = np.linspace(0, math.pi / 2, level.n(7, 4))
        line = [(0.212, top, 0.0, 1.0), (0.232, top, 0.0, 1.0)] + [(wide - bend + bend * math.sin(a), top - bend + bend * math.cos(a), math.sin(a), math.cos(a)) for a in turn]
        line += [(wide, top - bend - 0.022, 1.0, 0.0), (wide, top - bend - 0.050, 1.0, 0.0)]
        tall = [0.0, 1.0] + [1.0] * len(turn) + [0.55, 0.0]
        rings = []
        for (x, y, nx, ny), k in zip(line, tall):
            low, high = 0.002, 0.0045 + 0.001 + 0.015 * k
            rings.append([(s * (x + nx * h), y + ny * h, HUB_R - 0.418 + dz - 0.25 * h) for h, dz in ((low, 0.002), (high, 0.002), (high, -0.002), (low, -0.002))])
        loft(f"Diffuser_Lip_{s}", "carbon", rings)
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


# The rear links where they enter the housing of the gearbox, and their joints at the wheel: as hardpoints and jointX in car.js.
REAR_LINKS = [
    ((0.070, 0.150, HUB_R - 0.185), (HUB_X - 0.165, HUB_Y + 0.112, HUB_R), 0.092, 0.0245),
    ((0.050, 0.022, HUB_R - 0.205), (HUB_X - 0.165, HUB_Y - 0.105, HUB_R), 0.092, 0.0245),
    ((0.070, 0.085, HUB_R - 0.265), (HUB_X - 0.165, HUB_Y + 0.012, HUB_R - 0.125), 0.066, 0.0200),
]


def in_tail(p):
    d = p[2] - HUB_R
    if not -0.735 < d < 0.300:
        return False
    k = TAIL(d)
    up = p[1] - k["cy"]
    tall, n = (k["top"], k["nt"]) if up >= 0 else (k["bot"], k["nb"])
    return abs(p[0] / k["rx"]) ** n + abs(up / tall) ** n < 1.0


def link_foot(name, inside, a, b, chord, thick, tall=0.028, segs=12, steps=((1.24, 2.10, 0.0), (1.10, 1.40, 0.40), (1.035, 1.15, 1.0), (0.70, 0.50, 0.97))):
    """The foot of a link on the body: a fillet that begins on the skin, wider than the link, and ends square across the link as
    a sleeve 2 mm thick. A step is the growth of chord and thickness and how far from the skin to that square end it lies.
    A collar that kept the slant of the skin to its end, and whose corners missed the body, stood round the link like bent foil."""
    a, b = np.array(a, float), np.array(b, float)
    d = (b - a) / np.linalg.norm(b - a)

    def skin(offset):  # the corner of the section and how far along the link it leaves the body
        hits = lambda o: any(inside(a + o + d * t) for t in np.linspace(-0.06, 0.20, 27))
        low, high = (1.0, 1.0) if hits(offset) else (0.0, 1.0)
        for _ in range(12 if high > low else 0):  # a corner that would pass beside the body comes in to its outline
            mid = (low + high) / 2
            low, high = (mid, high) if hits(offset * mid) else (low, mid)
        offset = offset * low
        t = max(t for t in np.linspace(-0.06, 0.20, 105) if inside(a + offset + d * t))
        low, high = t, t + 0.0025
        for _ in range(12):
            mid = (low + high) / 2
            low, high = (mid, high) if inside(a + offset + d * mid) else (low, mid)
        return offset, low

    n = level.n(segs, 12)
    feet = [[skin(o) for o in link_section(a, b, chord * grow, thick * wide, n)] for grow, wide, _ in steps]
    end = max(t for _, t in feet[0]) + tall
    rings = [[tuple(a + o + d * ((t - 0.003) * (1 - w) + end * w)) for o, t in ring] for ring, (_, _, w) in zip(feet, steps)]
    return loft(name, "carbon", rings, front=False, back=False)


def build_tail():
    if level.small_parts:  # a link that pierces the bare housing looks like a blade that ends in the air
        for s in SIDES:
            for i, (a, b, chord, thick) in enumerate(REAR_LINKS):
                side = np.array((s, 1, 1))
                link_foot(f"Tail_Root_{s}_{i}", in_tail, side * a, side * b, chord, thick)
    segs = level.n(32, 18, True)
    rings = [ring(HUB_R + d, segs=segs, **TAIL(d)) for d in np.linspace(0.300, -0.735, level.n(20, 11))]
    end = TAIL(-0.735)
    for d, k in ((-0.744, 0.95), (-0.748, 0.86)):  # a rounded rim, then the glass of the lamp lies in a shallow tray
        rings.append(ring(HUB_R + d, segs=segs, **{**end, **{q: end[q] * k for q in ("rx", "top", "bot")}}))
    rings.append(ring(HUB_R - 0.742, segs=segs, **{**end, **{q: end[q] * 0.80 for q in ("rx", "top", "bot")}}))
    loft("Tail_Structure", "carbon", rings)

    # One pipe on the middle line. It turns in at its end, so that the thin wall is seen from behind.
    loft("Exhaust_Barrel", "heat_titanium", [ring(HUB_R + d, 0, 0.272, r, r, r, 2, 2, segs=level.n(28, 18, True)) for d, r in (
        (0.125, 0.0820), (0.085, 0.0820), (0.045, 0.0560), (-0.170, 0.0560), (-0.366, 0.0555), (-0.372, 0.0580), (-0.390, 0.0580), (-0.3945, 0.0565), (-0.3950, 0.0545), (-0.392, 0.0530), (-0.250, 0.0520))],
         front=False, back=False)
    plate("Exhaust_Bracket", "titanium", outline([(-0.038, 0.190, 0.004), (0.038, 0.190, 0.004), (0.041, 0.2320, 0.002), (0.036, 0.2317, 0.001), (0.018, 0.2211, 0.001), (0, 0.218, 0.001),
                                                 (-0.018, 0.2211, 0.001), (-0.036, 0.2317, 0.001), (-0.041, 0.2320, 0.002)], 0.8),
          lambda x, y: (x, y, HUB_R - 0.335), 0.010, 0.002, inner=(), centre=(0, 0.200))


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
        build_cockpit()
        build_sidepods()
        build_engine_cover()
        build_front_wing()
        build_front_roots()
        build_floor()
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
