#!/usr/bin/env python3
"""The surface map of a circuit: what lies where, for the kernel, the picture and the sound.

Track version 3 carries it as the SRF1 chunk (docs/CONTRACTS.md section 8, docs/DRIVING-NEXT.md section 5). The
generator decides and everybody else reads: the kernel in physics/src/surface.c, the game in
worker/public/js/surface-map.js.

Until the looks of the road are drawn from this map, plan() lays the bands the way the game draws a circuit today
(worker/public/js/track.js, trackside-edge.js, surface-looks.js, ambience.js), so that grip and picture agree.
tools/surface-agree.mjs measures how well.

    python trackgen/surface_map.py upgrade track.bin out.bin [--controls]   a version 2 file as version 3
    python trackgen/surface_map.py show track.bin                          what a version 3 file holds
    python trackgen/surface_map.py folds track.bin [--depth 30]            where bands of that depth fold
    python trackgen/surface_map.py fixture club rot-916939                 the stored chunks of tools/fixtures/surface
"""

from __future__ import annotations

import argparse
import gzip
import json
import math
import pathlib
import struct

import numpy as np

HERE = pathlib.Path(__file__).resolve().parent
TABLE = json.loads((HERE / "materials.json").read_text(encoding="utf-8"))
MATERIAL = {m["name"]: m["id"] for m in TABLE["materials"]}
NAMES = [m["name"] for m in TABLE["materials"]]
FORMAT, EDITION, MAX_BANDS = TABLE["format"], TABLE["edition"], TABLE["maxBands"]

ROOT = HERE.parent
FIXTURES = ROOT / "tools" / "fixtures" / "surface"
SRF1_MAGIC = 0x31465253
TRX1_MAGIC = 0x31585254
TYR1_MAGIC = 0x31525954
LIF1_MAGIC = 0x3146494C
FEATURE_CONTROLS, FEATURE_SURFACE, FEATURE_CAR2, FEATURE_TYRE2 = 1, 2, 4, 8
FEATURE_TYRELIFE = 64     # wear by zone, graining, blistering (package 7); needs the tyre
FEATURE_RELIEF = 16       # the living road: unevenness by material and age, single things, four kinds of kerb (package 4)
FEATURE_ROADSTATE = 32    # the road that changes: rubber, marbles and dust on a grid (package 6); needs the map
FEATURE_DRIVELINE = 512   # launch revs held on the grid, a clutch that slips until the speeds meet, upshifts without a pause
# The road every ranked lap of a circuit with that bit starts on (docs/DRIVING-NEXT.md section 9): rubbered in as late
# in a weekend, so that its line grips as the fixed groove did, and as dusty as the land around it [choices].
RUBBER_LEVEL = 0.58
DUST_LEVEL = {"alpine": 0.08, "eifel": 0.10, "moab": 0.30}
# Tread life of the compounds C1 to C5 against C3 (physics/src/compounds.inc).
COMPOUND_LIFE = (1.56, 1.25, 1.00, 0.80, 0.64)
# The circuit's tyres (docs/DRIVING-NEXT.md section 8, package 3b): three of the five dry compounds C1 (hardest) to C5,
# and the minimum starting pressures in hundredths of a bar at 70 degrees. The reference is Barcelona 2026.
TYRE_REFERENCE = dict(hard=2, medium=3, soft=4, min_front=172, min_rear=165)
KERB_FLAT, KERB_TEETH, KERB_RUMBLE, KERB_SAUSAGE = 0, 1, 2, 3
KERB_SOUND = ["flatKerb", "rampedKerb", "rumbleKerb", "sausageKerb"]

# The kernel's road (physics/src/road.h) and the game's picture of its edge.
KERB_KAPPA = 0.022          # a raised kerb lies where the smoothed curvature is above this (1/m)
KERB_WIDTH = 1.1
SHOULDER = 8.0              # the kernel's corridor ends this far beyond the edge
LINE_IN, LINE_OUT = 0.345, 0.135   # the white line, m inside the edge (trackside-edge.js, eLine)
MARGIN = 0.30               # paved beyond the edge before soil begins (eSoil)
SOIL_END = 1.30             # where the bare soil has thinned out into the grass
TURF_KERB, TURF_PAINT = 1.0, 0.92  # artificial turf behind a raised and behind a painted kerb (track.js, layTurf)
CELL = 2.0                  # outer ground, m
GRID_MARGIN = 40.0
CROWN_01MM = 250            # today's 25 mm crown on every road


# ----------------------------------------------------------------------------------------------------------------------
# The circuit as the kernel and the game see it
# ----------------------------------------------------------------------------------------------------------------------

def geometry(pos, up, tan, width):
    """Arrays the rules below need: cumulative distance, left-hand side vectors, smoothed curvature."""
    # As the file holds them: 32-bit floats. The map must not depend on whether it is made before or after packing.
    pos, up, tan, width = (np.asarray(a, dtype=np.float32).astype(np.float64) for a in (pos, up, tan, width))
    n = len(pos)
    seg = np.linalg.norm(np.roll(pos, -1, 0) - pos, axis=1)
    distance = np.concatenate([[0.0], np.cumsum(seg)])
    side = np.cross(up, tan)
    side /= np.maximum(1e-9, np.linalg.norm(side, axis=1))[:, None]
    nxt = np.roll(tan, -1, 0)
    raw = (tan[:, 0] * nxt[:, 2] - tan[:, 2] * nxt[:, 0]) / np.maximum(0.001, seg)
    kappa = np.zeros(n)
    for k in range(-7, 8):                                   # road.c and track.js: a mean over 15 samples
        kappa += np.roll(raw, -k)
    kappa /= 15.0
    return dict(n=n, pos=pos, up=up, tan=tan, width=width, half=width / 2, seg=seg, distance=distance, side=side,
                kappa=kappa.astype(np.float32).astype(np.float64))


def turns_of(g):
    """track.js buildGuide: the bends that count as turns."""
    n, kappa, distance = g["n"], g["kappa"], g["distance"]
    bend = lambda k: (1 if k > 0 else -1) if abs(k) >= 0.006 else 0
    turns = []
    for start in range(n):
        direction = bend(kappa[start])
        if not direction or bend(kappa[(start - 1) % n]) == direction:
            continue
        angle = peak = 0.0; peak_idx = start; count = 0
        while count < n:
            i = (start + count) % n
            if bend(kappa[i]) != direction:
                break
            c = abs(kappa[i])
            if c > peak:
                peak, peak_idx = c, i
            angle += c * (distance[i + 1] - distance[i]); count += 1
        if peak < 0.007 or angle < 0.30:
            continue
        turns.append(dict(start=start, end=min(n, start + count), peak=peak, peakIdx=peak_idx, direction=direction))
    return turns


def painted_kerbs(g, turns, roles=None):
    """trackside-edge.js paintedKerbs: flat painted kerbs of the faster corners. Returns [n, 2] of 0/1: right, left.
    `roles`, a [2, n] array, is filled with what each painted station is: 1 inside at the apex, 2 outside on the way
    out, 3 outside at the turn-in."""
    n, kappa, distance = g["n"], g["kappa"], g["distance"]
    step = distance[n] / n
    st = lambda m: int(math.floor(m / step + 0.5))           # Math.round
    on = np.zeros((2, n), dtype=np.uint8)
    for t in turns:
        start, peak, direction = t["start"], t["peak"], t["direction"]
        inside = 0 if direction > 0 else 1
        top = (t["peakIdx"] - start) % n
        bend = lambda j: direction * kappa[(start + j) % n]
        length = top + 1
        while length < n / 2 and bend(length) > 0.006:
            length += 1

        def mark(k, a, b, role=1):
            for j in range(a, b + 1):
                on[k][(start + j + 2 * n) % n] = 1
                if roles is not None:
                    roles[k][(start + j + 2 * n) % n] = role
        a = b = top
        while a > 0 and top - a < st(45) and bend(a - 1) > 0.62 * peak:
            a -= 1
        while b < length - 1 and b - top < st(45) and bend(b + 1) > 0.62 * peak:
            b += 1
        mark(inside, min(a, top - st(8)), max(b, top + st(8)))
        if peak < 0.009:
            continue
        mark(1 - inside, max(b, length - st(22)), max(b, length - st(22)) + st(52), 2)
        if peak > 0.012:
            mark(1 - inside, -st(20), st(6), 3)
    away = st(14)
    raised = np.abs(kappa) > KERB_KAPPA
    total = distance[n]
    for s in range(n):
        if distance[s] < 90 or total - distance[s] < 90:     # the pit lane leaves and joins there
            on[0][s] = on[1][s] = 0
    for s in np.nonzero(raised)[0]:
        for j in range(-away, away + 1):
            on[0][(s + j) % n] = on[1][(s + j) % n] = 0
    out = np.zeros((n, 2), dtype=np.uint8)
    for k in (0, 1):                                          # runs shorter than 12 m are not painted
        first = 0
        while first < n and on[k][first]:
            first += 1
        if first == n:
            continue
        start = -1
        for i in range(1, n + 1):
            here = i < n and on[k][(first + i) % n]
            if here and start < 0:
                start = i
            elif not here and start >= 0:
                if i - start >= st(12):
                    for j in range(start, i):
                        out[(first + j) % n][k] = 1
                start = -1
    return out


def rim_rule(g, painted, city):
    """trackside-edge.js rimRule: where the edging beside the road is concrete. [n, 2]: right, left."""
    n, kappa, distance = g["n"], g["kappa"], g["distance"]
    step = distance[n] / n
    pad, start = math.ceil(9 / step), math.ceil(120 / step)
    out = np.zeros((n, 2), dtype=np.uint8)
    for s in range(n):
        for k in (0, 1):
            if city or s < start * 0.6 or s > n - start:
                out[s][k] = 1
            if abs(kappa[s]) > KERB_KAPPA or painted[s][k]:
                for j in range(-pad, pad + 1):
                    out[(s + j) % n][k] = 1
    return out


def gravel_beds(g, city, asked=None):
    """ambience.js: raked gravel outside the four hardest corners. Returns {station: (side, inner, outer)} in m from
    the edge, side +1 = left. `asked`: the beds a circuit drawn by hand names itself (ext.gravel), instead of those four."""
    n, kappa, tan, side = g["n"], g["kappa"], g["tan"], g["side"]
    beds = {}
    if city:
        return beds
    hard = np.abs(kappa) > KERB_KAPPA
    a = 0
    while a < n and hard[a]:
        a += 1
    if a >= n and asked is None:
        return beds
    zones, run = [], -1
    for s in range(1, n + 1 if asked is None else 1):
        inz = s < n and hard[(a + s) % n]
        if inz and run < 0:
            run = s
        elif not inz and run >= 0:
            peak, peak_idx = 0.0, (a + run) % n
            for k in range(run, s):
                if abs(kappa[(a + k) % n]) > peak:
                    peak, peak_idx = abs(kappa[(a + k) % n]), (a + k) % n
            zones.append(dict(start=(a + run) % n, len=s - run, peak=peak, peakIdx=peak_idx))
            run = -1
    zones.sort(key=lambda z: -z["peak"])
    step = float(np.hypot(*(np.roll(g["pos"], -1, 0) - g["pos"])[:, [0, 2]].T).mean())
    for z in zones[:4] if asked is None else [dict(start=x["i0"], len=x["n"], peakIdx=x["apex"]) for x in asked]:
        p = z["peakIdx"]
        inside = float(np.dot(tan[(p + 1) % n] - tan[p], side[p]))
        out = -(1 if inside > 0 else -1 if inside < 0 else 1)
        i0, length = (z["start"] - 3) % n, min(n, z["len"] + 6)
        for s in range(length):
            i = (i0 + s) % n
            near_kerb = any(hard[(i + dk) % n] for dk in range(-2, 3))
            d_in = min(SHOULDER * 0.45, 2.08 if near_kerb else 0.50)
            d_out = max(d_in + 1.2, SHOULDER * 0.94)
            to_end = min(s, length - 1 - s) * step - 1.5
            half, middle = max(0.3, (d_out - d_in) * 0.5), (d_in + d_out) * 0.5
            rnd = 0.0 if to_end <= 0 else math.sqrt(max(0.0, 1 - (1 - min(1.0, to_end / (half + 7))) ** 2))
            reach = half * rnd - (-to_end if to_end < 0 else 0.0) + 0.14      # where the stones cover half the ground
            if reach >= 0.15:
                beds[i] = (out, middle - reach, middle + reach)
    return beds


def _hash(a, b=0.0):
    x = math.sin(a * 127.1 + b * 311.7 + 9.3) * 43758.5453
    return x - math.floor(x)


def road_surfaces(length, seed):
    """surface-looks.js roadSurfaces: which asphalt lies in each of three lanes. Returns f(metres, lane) -> name."""
    lanes = []
    for lane in range(3):
        cuts, s, k = [], -40 * _hash(seed, lane), 0
        while s < length:
            long, what = 130 + 330 * _hash(k, seed + lane * 7.3), _hash(k + 0.5, seed + lane * 3.1)
            cuts.append((s, "asphalt-new" if what < 0.24 else "asphalt-coarse" if what > 0.86 else "asphalt"))
            s += long; k += 1                                # a patch is a repair laid in new asphalt
        lanes.append(cuts)
    wide, s, k = [], 260 + 420 * _hash(seed, 41), 0
    while s < length - 200:
        long = 90 + 230 * _hash(k, seed + 43)
        wide.append((s, min(s + long, length - 60)))
        s += long + 1100 + 900 * _hash(k, seed + 53); k += 1

    def at(s, lane):
        if any(a <= s < b for a, b in wide):
            return "asphalt-new"
        cuts, k = lanes[lane], len(lanes[lane]) - 1
        while k > 0 and cuts[k][0] > s:
            k -= 1
        return cuts[k][1]
    return at


BOOK_CELLS = 2048


# ----------------------------------------------------------------------------------------------------------------------
# Where bands fold
# ----------------------------------------------------------------------------------------------------------------------

def fold_depth(g, depth, step=0.25):
    """For each station and side (0 right, 1 left): how far a band measured sideways stays the nearest piece of
    road, up to `depth` m beyond the edge. Beyond that the ground belongs to another stretch, or to the far side of
    the corner's centre."""
    n, half = g["n"], g["half"]
    xz, side = g["pos"][:, [0, 2]].astype(np.float32), g["side"][:, [0, 2]].astype(np.float32)
    out = np.full((n, 2), float(depth))
    alive = np.ones((n, 2), dtype=bool)
    idx = np.arange(n)
    for d in np.arange(step, depth + step / 2, step):
        for k, sign in ((0, -1.0), (1, 1.0)):
            rows = idx[alive[:, k]]
            if not len(rows):
                continue
            lat = (half[rows] + d).astype(np.float32)
            pts = xz[rows] + side[rows] * (sign * lat)[:, None]
            for a in range(0, len(rows), 512):                # in pieces, to keep the table of distances small
                r, p = rows[a:a + 512], pts[a:a + 512]
                d2 = ((p[:, None, :] - xz[None, :, :]) ** 2).sum(-1)
                best = d2.argmin(1)
                gap = np.abs(best - r); gap = np.minimum(gap, n - gap)
                # Nearer to another piece of road than to its own
                folded = (gap > 3) & (d2[np.arange(len(r)), best] < lat[a:a + 512] ** 2 * (1 - 1e-5) - 1e-3)
                out[r[folded], k] = d - step
                alive[r[folded], k] = False
    return out


# ----------------------------------------------------------------------------------------------------------------------
# The plan: bands per station
# ----------------------------------------------------------------------------------------------------------------------

def plan(track):
    """Lays out a circuit. `track` is the track.json dictionary (centerline, ext). Returns the map as a dictionary:
    bands per station from left to right as (right edge m, material id, parameter), limits, the outer ground."""
    cl = track["centerline"]
    g = geometry(cl["pos"], cl["up"], cl["tangent"], cl["width"])
    n, half, distance = g["n"], g["half"], g["distance"]
    ext = track.get("ext") or {}
    city = ext.get("character") == "street"
    desert = ext.get("biome") == "moab"
    ground = MATERIAL["dirt"] if desert else MATERIAL["grass"]

    turns = turns_of(g)
    roles = np.zeros((2, n), dtype=np.uint8)
    painted = painted_kerbs(g, turns, roles)
    raised = np.abs(g["kappa"]) > KERB_KAPPA
    asked = (track.get("surface") or {}).get("kerbs", [])   # a circuit drawn by hand: [dict(i0, n, kind)]
    for x in asked:
        j = (x["i0"] + np.arange(x["n"])) % n
        if x["kind"] == "none":
            painted[j] = 0
        elif x["kind"] in ("flat", "rumble"):               # surface_relief.kerbs turns role 2 into a rumble strip
            roles[:, j] = np.where(painted[j].T, 2 if x["kind"] == "rumble" else 1, roles[:, j])
    rim = rim_rule(g, painted, city)
    beds = gravel_beds(g, city, ext.get("gravel"))
    lanes = road_surfaces(distance[n], n)
    folds = fold_depth(g, SHOULDER)

    stations, limits = [], np.zeros((n, 2))
    for i in range(n):
        h = half[i]
        s_book = (min(BOOK_CELLS - 1, int(distance[i] / distance[n] * BOOK_CELLS)) + 0.5) / BOOK_CELLS * distance[n]
        sides = []
        for k, sign in ((1, 1), (0, -1)):                     # left, then right: strips from the edge outwards
            strips = []                                       # (from, to, material, parameter), m from the edge
            kerb = KERB_TEETH if raised[i] else KERB_FLAT if painted[i][k] else None
            if kerb is not None:
                strips.append((0.0, KERB_WIDTH, MATERIAL["kerb"], kerb))
                if kerb == KERB_TEETH or not city:
                    width = TURF_KERB if kerb == KERB_TEETH else TURF_PAINT
                    strips.append((KERB_WIDTH, KERB_WIDTH + width, MATERIAL["turf"], 0))
                limits[i][k] = h + KERB_WIDTH                # the outer edge of the kerb
            else:
                strips.append((0.0, MARGIN, MATERIAL["concrete"] if rim[i][k] else MATERIAL["asphalt"], 0))
                strips.append((MARGIN, SOIL_END, MATERIAL["cobbles"] if city else MATERIAL["dirt"], 0))
                limits[i][k] = h - LINE_OUT                  # the outer edge of the white line
            if i in beds and beds[i][0] == sign:
                _, a, b = beds[i]
                strips = [s for s in ((f, min(t, a), m, p) for f, t, m, p in strips) if s[1] - s[0] >= 0.05]
                a = strips[-1][1] if strips and a - strips[-1][1] < 0.30 else a   # no sliver between two strips
                strips.append((a, b, MATERIAL["gravel"], 0))
            reach = max(limits[i][k] - h + 0.5, min(SHOULDER, folds[i][k]))
            flat = []
            at = 0.0
            for f, t, m, p in strips:
                f, t = max(f, at), min(t, reach)
                if t - f < 0.05:
                    continue
                if f - at >= 0.05:
                    flat.append((at, f, MATERIAL["cobbles"] if city else ground, 0))
                flat.append((f, t, m, p)); at = t
            if reach - at >= 0.05:
                flat.append((at, reach, MATERIAL["cobbles"] if city else ground, 0))
            elif flat:
                flat[-1] = (flat[-1][0], reach, flat[-1][2], flat[-1][3])
            sides.append((reach, flat))
        (reach_l, left), (reach_r, right) = sides
        # From the left: the verge, the road with its two white lines and three lanes of asphalt, the other verge.
        bands = [(h + f, m, p) for f, t, m, p in reversed(left)]          # right edge of each = where it begins
        bands.append((h - LINE_OUT, MATERIAL["asphalt"], 0))
        bands.append((h - LINE_IN, MATERIAL["paint"], 0))
        for lane, right_edge in ((2, h / 3), (1, -h / 3), (0, -(h - LINE_IN))):
            bands.append((right_edge, MATERIAL[lanes(s_book, lane)], 0))
        bands.append((-(h - LINE_OUT), MATERIAL["paint"], 0))
        bands.append((-h, MATERIAL["asphalt"], 0))
        bands += [(-(h + t), m, p) for f, t, m, p in right]
        merged = []
        for right_edge, m, p in bands:                        # neighbours of one material are one band
            if merged and merged[-1][1] == m and merged[-1][2] == p:
                merged[-1] = (right_edge, m, p)
            else:
                merged.append((right_edge, m, p))
        if len(merged) > MAX_BANDS:
            raise SystemExit(f"station {i} needs {len(merged)} bands, the kernel reads {MAX_BANDS}")
        stations.append(dict(left=h + reach_l, bands=merged))
    return dict(stations=stations, limit_left=limits[:, 1], limit_right=limits[:, 0], grid=_outer_ground(g, stations, ground),
                geometry=g, turns=turns, roles=roles, painted=painted, raised=raised, city=city, asked=asked,
                session=dict(air=25.0, road=30.0, rubber=0.5, dust=0.0), ground=ground,
                counts=dict(turns=len(turns), painted=int(painted.sum()), raised=int(raised.sum()), gravel=len(beds)))


def _outer_ground(g, stations, ground):
    """Cells of CELL m over the circuit's box: the default ground, with the bands stamped in so that the cells are
    right where bands end (inside a hairpin, between two near stretches). The road goes in last and wins."""
    xz, side = g["pos"][:, [0, 2]], g["side"][:, [0, 2]]
    lo = np.floor((xz.min(0) - GRID_MARGIN) / CELL) * CELL
    hi = np.ceil((xz.max(0) + GRID_MARGIN) / CELL) * CELL
    nx, nz = int(round((hi[0] - lo[0]) / CELL)), int(round((hi[1] - lo[1]) / CELL))
    if nx > 4096 or nz > 4096:
        raise SystemExit(f"outer ground of {nx} x {nz} cells is larger than the kernel reads")
    cells = np.full((nz, nx), ground, dtype=np.uint8)
    n = g["n"]
    hard = {MATERIAL[k] for k in ("asphalt", "asphalt-new", "asphalt-coarse", "asphalt-polished", "concrete", "paint")}
    for road in (False, True):
        for i, st in enumerate(stations):
            mid = 0.5 * (xz[i] + xz[(i + 1) % n])
            left = st["left"]
            for right, m, _ in st["bands"]:
                if (m in hard) == road:
                    for lat in np.arange(right + 0.25, left, 0.5):
                        for base in (xz[i], mid):
                            p = base + side[i] * lat
                            cx, cz = int((p[0] - lo[0]) / CELL), int((p[1] - lo[1]) / CELL)
                            if 0 <= cx < nx and 0 <= cz < nz:
                                cells[cz, cx] = m
                left = right
    return dict(x0=float(lo[0]), z0=float(lo[1]), nx=nx, nz=nz, cell=CELL, cells=cells)


# ----------------------------------------------------------------------------------------------------------------------
# Bytes
# ----------------------------------------------------------------------------------------------------------------------

def _cm(m):
    return int(math.floor(m * 100.0 + 0.5))


def encode(plan_, features=FEATURE_SURFACE):
    """The body of the SRF1 chunk: 8 bytes of header, then the map (CONTRACTS section 8)."""
    st, grid, ses = plan_["stations"], plan_["grid"], plan_["session"]
    road = plan_.get("relief") if features & FEATURE_RELIEF else None
    things = road["features"] if road else []
    out = bytearray(struct.pack("<HHI", FORMAT, EDITION, features))
    out += struct.pack("<hhBBBBII", _cm(ses["air"] / 10), _cm(ses["road"] / 10), int(round(ses["rubber"] * 255)),
                       int(round(ses["dust"] * 255)), 0, 0, len(st), len(things))
    out += struct.pack("<ffHHHH", grid["x0"], grid["z0"], grid["nx"], grid["nz"], _cm(grid["cell"]), 0)
    for i, s in enumerate(st):
        left = _cm(s["left"])
        limit_l, limit_r = _cm(plan_["limit_left"][i]), _cm(plan_["limit_right"][i])
        edges, last = [], left
        for right, m, p in s["bands"]:
            r = min(_cm(right), last - 1)                     # every band at least 1 cm wide
            edges.append((r, m, p)); last = r
        if last > -limit_r or left < limit_l:
            raise SystemExit(f"station {i}: the bands do not reach the track limits")
        fine, wave = (int(road["fine"][i]), int(road["wave"][i])) if road else (0, 0)
        out += struct.pack("<BBhhhhBB", len(edges), 0, left, limit_l, limit_r, CROWN_01MM, fine, wave)
        kinds = road["kerb"][i] if road else None
        for k, (r, m, p) in enumerate(edges):
            if kinds is not None and m == MATERIAL["kerb"]:
                q = kinds[0] if r >= 0 else kinds[1]          # the kerb on the left, the kerb on the right
                p = p if q is None else q
            out += struct.pack("<hBB", r, m, p)
    cells = grid["cells"].astype(np.uint8).tobytes()
    out += cells + b"\0" * (-len(cells) % 4)
    for t in things:
        out += pack_thing(t)
    return bytes(out)


def strip_relief(body):
    """An SRF1 body without what the living road added: level bytes zero, rumble kerbs flat and sausages plain teeth
    again, no single things. What is left is, byte for byte, the map of a circuit without the relief bit."""
    out = bytearray(body)
    count, things = struct.unpack_from("<II", out, 16)
    struct.pack_into("<I", out, 20, 0)
    at = 40
    for _ in range(count):
        k = out[at]
        out[at + 10] = out[at + 11] = 0
        for j in range(k):
            o = at + 12 + 4 * j
            if out[o + 2] == MATERIAL["kerb"]:
                out[o + 3] = {KERB_RUMBLE: KERB_FLAT, KERB_SAUSAGE: KERB_TEETH}.get(out[o + 3], out[o + 3])
        at += 12 + 4 * k
    return bytes(out[:len(out) - 16 * things])


def decode(body):
    """What an SRF1 chunk body holds, for the checks and the scoring."""
    fmt, edition, features = struct.unpack_from("<HHI", body, 0)
    if fmt != FORMAT or edition != EDITION:
        raise ValueError(f"surface map of format {fmt}, edition {edition}")
    air, road, rubber, dust, weather, _, count, things = struct.unpack_from("<hhBBBBII", body, 8)
    x0, z0, nx, nz, cell, _ = struct.unpack_from("<ffHHHH", body, 24)
    at, stations = 40, []
    for _ in range(count):
        k, _, left, limit_l, limit_r, crown, fine, wave = struct.unpack_from("<BBhhhhBB", body, at); at += 12
        bands = [struct.unpack_from("<hBB", body, at + 4 * j) for j in range(k)]; at += 4 * k
        stations.append(dict(left=left / 100, limit_left=limit_l / 100, limit_right=limit_r / 100, crown=crown / 10000,
                             fine=fine / 64, wave=wave / 64,
                             bands=[(r / 100, m, p) for r, m, p in bands]))
    cells = np.frombuffer(body, dtype=np.uint8, count=nx * nz, offset=at).reshape(nz, nx)
    at += (nx * nz + 3) & ~3
    listed = [unpack_thing(body[at + 16 * j:at + 16 * j + 16]) for j in range(things)]
    return dict(features=features, single=listed, session=dict(air=air / 10, road=road / 10, rubber=rubber / 255, dust=dust / 255),
                stations=stations, grid=dict(x0=x0, z0=z0, nx=nx, nz=nz, cell=cell / 100, cells=cells), things=things)


THINGS = ("", "joint", "patch", "trench", "hump", "cover", "slab-joint", "bump")


def pack_thing(t):
    """One single thing of the road, 16 bytes (CONTRACTS section 8): kind, ramp at its borders in cm, height in
    0.01 mm, place along the centreline in cm, place across in cm, length and width in cm (width 0xffff = the whole
    road), lean in cm per metre, zero."""
    wide = 0xFFFF if t.get("width") is None else max(1, min(0xFFFE, _cm(t["width"])))
    return struct.pack("<BBhIhHHbB", THINGS.index(t["kind"]), max(1, min(255, _cm(t.get("edge", 0.40)))),
                       max(-32767, min(32767, int(round(t["height"] * 1e5)))), _cm(t["at"]), _cm(t.get("lateral", 0.0)),
                       max(1, min(0xFFFF, _cm(t["length"]))), wide, max(-127, min(127, _cm(t.get("skew", 0.0)))), 0)


def unpack_thing(b):
    kind, edge, height, at, lateral, length, wide, skew, _ = struct.unpack("<BBhIhHHbB", b)
    return dict(kind=THINGS[kind], edge=edge / 100, height=height / 1e5, at=at / 100, lateral=lateral / 100, length=length / 100,
                width=None if wide == 0xFFFF else wide / 100, skew=skew / 100)


def tyres(track, plan_):
    """Which three compounds a circuit gets, and its minimum starting pressures. As the supplier does: the harder
    three on a rough, hot circuit, the softer three on the smooth, slow roads of a street circuit [choice in every
    limit; the reference pressures are Barcelona's of 2026, the higher ones are a choice]."""
    ext = track.get("ext") or {}
    road = {MATERIAL[k]: k for k in ("asphalt", "asphalt-new", "asphalt-coarse")}
    width = dict.fromkeys(road.values(), 0.0)
    for st in plan_["stations"]:
        left = st["left"]
        for right, m, _ in st["bands"]:
            if m in road:
                width[road[m]] += left - right
            left = right
    coarse = width["asphalt-coarse"] / max(1e-9, sum(width.values()))
    hot = plan_["session"]["road"]
    severity = min(1.0, max(0.0, (hot - 30.0) / 20.0)) + min(1.0, max(0.0, (coarse - 0.15) / 0.20))
    if ext.get("character") == "street":
        return dict(hard=3, medium=4, soft=5, min_front=172, min_rear=165, coarse=coarse, severity=severity)
    if severity >= 0.5:
        return dict(hard=1, medium=2, soft=3, min_front=182, min_rear=172, coarse=coarse, severity=severity)
    return dict(TYRE_REFERENCE, coarse=coarse, severity=severity)


def tyre_chunk(t):
    """The TYR1 chunk (CONTRACTS section 8): format 1, hard, medium, soft, minimum front and rear, zero."""
    if not (1 <= t["hard"] < t["medium"] < t["soft"] <= 5 and 140 <= t["min_front"] <= 220 and 140 <= t["min_rear"] <= 220):
        raise SystemExit(f"tyres the kernel refuses: {t}")
    return struct.pack("<IIHBBBBBB", TYR1_MAGIC, 8, 1, t["hard"], t["medium"], t["soft"], t["min_front"], t["min_rear"], 0)


def read_tyres(body):
    fmt, hard, medium, soft, front, rear, zero = struct.unpack("<HBBBBBB", body)
    if fmt != 1 or zero:
        raise SystemExit("an unknown TYR1 chunk")
    return dict(hard=hard, medium=medium, soft=soft, min_front=front, min_rear=rear)


def medium_laps(track, plan_, compound):
    """How many laps the circuit's medium lasts at real life, to three quarters of its tread: what the rivals, the
    engineer and the pit window count with (worker/public/js/rival-pace.js, docs/DRIVING-NEXT.md question 60).

    From what the circuit has: a lap of the game's car along the middle of the road, the energy its tyres slide into the
    road on the side that carries the corners (30 J/m rolling, more with the square of the acceleration, as the kernel's
    own laps do), the abrasion of the asphalt (the law of physics/src/surface.c) and the life of the compound. The two
    constants are fitted to stints of the guide in the kernel on sixteen circuits whose wear differs by eight times:
    within 16 % on each, 9 % in the mean of squares (tools/tyre-laps.mjs measures a circuit)."""
    import circuit_quality as Q
    cl = track["centerline"]
    # As the file holds them, so that the same circuit gives the same figure from either.
    pos = np.asarray(cl["pos"], np.float32).astype(np.float64)
    xz, y = pos[:, [0, 2]], pos[:, 1]
    ds = np.hypot(*(np.roll(xz, -1, 0) - xz).T)
    slope = Q.soft((np.roll(y, -1) - y) / ds, 5)
    k = Q.soft(Q.bending(xz), 7)
    v, _, _ = Q.drive(k / 1.2, slope, np.zeros(len(k)), ds)         # the guide asks a fifth more of the tyres than that lap
    across, along = k * v * v, (np.roll(v, -1) ** 2 - v * v) / (2 * ds)
    work = across ** 2 + np.where(along > 0, 0.5, 0.25) * along ** 2
    energy = max(float(((30 + 0.84 * work * (0.5 + 0.5 * np.clip(side * across / 20, -1, 1))) * ds).sum()) for side in (1, -1))
    wide = worn = 0.0
    for st in plan_["stations"]:
        left = st["left"]
        for right, m, _ in st["bands"]:
            if NAMES[m] in ("asphalt", "asphalt-new", "asphalt-coarse"):
                wide += left - right
                worn += (left - right) * (1 + 3.6 * (TABLE["materials"][m]["texture"] - 0.25))
            left = right
    lost = 1.17 * 0.00278 * (energy / 1e4) ** 1.665 * (worn / wide) / COMPOUND_LIFE[compound - 1]   # per cent of the tread a lap
    return min(600.0, round(75.0 / lost, 1))


def life_chunk(laps):
    """The LIF1 chunk (CONTRACTS section 8): format 1, laps of the medium in hundredths, zero."""
    return struct.pack("<IIHHI", LIF1_MAGIC, 8, 1, int(round(100 * laps)), 0)


def chunk(track, features=FEATURE_SURFACE):
    """The SRF1 chunk for a track.json dictionary, and behind it the TYR1 chunk on a track with the tyre of version 3
    and the LIF1 chunk on one whose tyres have a life."""
    plan_ = plan(track)
    if features & FEATURE_ROADSTATE:
        plan_["session"].update(rubber=RUBBER_LEVEL, dust=DUST_LEVEL.get((track.get("ext") or {}).get("biome"), 0.10))
    if features & FEATURE_RELIEF:
        import surface_relief
        plan_["relief"] = surface_relief.lay(track, plan_)
    body = encode(plan_, features)
    made = struct.pack("<II", SRF1_MAGIC, len(body)) + body
    if features & FEATURE_TYRE2:
        t = tyres(track, plan_)
        made += tyre_chunk(t)
        if features & FEATURE_TYRELIFE:
            made += life_chunk(medium_laps(track, plan_, t["medium"]))
    return made


def version2(name):
    """The version 2 file of a stored circuit. One that has gone over to version 3 keeps its old file among the fixtures."""
    kept = ROOT / "tools" / "fixtures" / "tracks" / name / "track.bin"
    return kept if kept.exists() else ROOT / "assets" / "tracks" / name / "track.bin"


def request(features=("surface", "controls", "car2", "tyre2", "relief", "life", "road", "driveline")):
    """What circuit_build.export puts into track.json so that pack_track writes version 3: every circuit made from now on
    has the surfaces, the controls on the wheel, the car and the tyre of 2026 with its life, the road that changes, and the launch and gear changes of a racing gearbox.
    APEX_TRACK_VERSION=2 makes an old one."""
    import os
    return {} if os.environ.get("APEX_TRACK_VERSION") == "2" else {"surface": {"features": list(features)}}


def feature_bits(names):
    bits = {"surface": FEATURE_SURFACE, "controls": FEATURE_CONTROLS, "car2": FEATURE_CAR2, "tyre2": FEATURE_TYRE2,
            "relief": FEATURE_SURFACE | FEATURE_RELIEF,
            "road": FEATURE_SURFACE | FEATURE_ROADSTATE,
            "life": FEATURE_TYRE2 | FEATURE_TYRELIFE, "driveline": FEATURE_DRIVELINE}
    out = 0
    for x in set(names):
        out |= bits[x]
    return out


# ----------------------------------------------------------------------------------------------------------------------
# Files
# ----------------------------------------------------------------------------------------------------------------------

def read_track(blob):
    """The parts of a TRK1 file the map needs, and where its chunks begin."""
    if blob[:4] != b"STRK":
        raise ValueError("not a TRK1 file")
    version, c = struct.unpack_from("<HH", blob, 4)
    s, v, t = struct.unpack_from("<III", blob, 16)
    rows = np.frombuffer(blob, dtype="<f4", count=s * 10, offset=28).reshape(s, 10)
    at = 28 + 40 * s + 4 * c + 12 * v + 12 * t + 12
    props = 0
    if version >= 2:
        props = struct.unpack_from("<I", blob, at)[0]
        at += 4 + 36 * props
    chunks, o = {}, at
    while o + 8 <= len(blob):
        magic, length = struct.unpack_from("<II", blob, o)
        if o + 8 + length > len(blob):
            break
        chunks[magic] = blob[o + 8:o + 8 + length]
        o += 8 + length
    ext = None
    if TRX1_MAGIC in chunks:
        ext = json.loads(chunks[TRX1_MAGIC].decode("utf-8"))
    track = dict(centerline=dict(pos=rows[:, 0:3], up=rows[:, 3:6], tangent=rows[:, 6:9], width=rows[:, 9]), ext=ext)
    return dict(version=version, track=track, tail=at, chunks=chunks, samples=s)


BIOMES = ("alpine", "eifel", "moab")


def landscape(v2, samples):
    """world-colliders.js inferCircuitBiome for a file without a TRX1 chunk: the game takes the landscape from the
    hash of the file. A version 3 file is another file with another hash, so the landscape its version 2 bytes had
    must be written down, or the map would say grass where the game draws desert."""
    h = _fnv(v2)
    known = {0x1AF3D34E95B4C727: "eifel", 0xA536A86BB2EA2E20: "moab", 0x5CFD08055B56A1E8: "alpine"}
    return known.get(h) or (BIOMES[(h >> 16) % 3] if samples >= 600 else "alpine")


def ext_chunk(ext):
    text = json.dumps(ext, separators=(",", ":"), allow_nan=False).encode("utf-8")
    text += b" " * (-len(text) % 4)
    return struct.pack("<II", TRX1_MAGIC, len(text)) + text


def upgrade(blob, features=FEATURE_SURFACE):
    """A version 2 file as version 3 with a surface map: the same bytes, the version field, and the chunk. A file
    without a TRX1 chunk gets one that names its landscape."""
    r = read_track(blob)
    if r["version"] != 2:
        raise SystemExit(f"upgrade takes a version 2 file, this is version {r['version']}")
    if len(blob) != r["tail"] and TRX1_MAGIC not in r["chunks"]:
        raise SystemExit("bytes behind the props that are no chunk")
    out = bytearray(blob)
    struct.pack_into("<H", out, 4, 3)
    if r["track"]["ext"] is None:
        r["track"]["ext"] = dict(v=1, biome=landscape(blob, r["samples"]))
        out += ext_chunk(r["track"]["ext"])
    return bytes(out) + chunk(r["track"], features)


def _fnv(data):
    h = 0xCBF29CE484222325
    for b in data:
        h = ((h ^ b) * 0x100000001B3) & 0xFFFFFFFFFFFFFFFF
    return h


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    u = sub.add_parser("upgrade"); u.add_argument("src", type=pathlib.Path); u.add_argument("out", type=pathlib.Path)
    u.add_argument("--controls", action="store_true"); u.add_argument("--car2", action="store_true")
    u.add_argument("--tyre2", action="store_true", help="the tyre of version 3; the file then names its compounds and pressures")
    u.add_argument("--life", action="store_true", help="the life of that tyre: wear, graining, blistering (sets --tyre2 too)")
    u.add_argument("--relief", action="store_true", help="the living road: unevenness, single things, four kinds of kerb")
    u.add_argument("--road", action="store_true", help="the road that changes: rubber, marbles and dust")
    u.add_argument("--driveline", action="store_true", help="launch revs, slipping clutch, upshifts without a pause")
    s = sub.add_parser("show"); s.add_argument("src", type=pathlib.Path)
    f = sub.add_parser("folds"); f.add_argument("src", type=pathlib.Path); f.add_argument("--depth", type=float, default=30.0)
    x = sub.add_parser("fixture"); x.add_argument("names", nargs="+")
    a = ap.parse_args()
    if a.cmd == "fixture":
        FIXTURES.mkdir(parents=True, exist_ok=True)
        for name in a.names:
            raw = version2(name).read_bytes()
            # Every chunk the version 3 file has behind the version 2 bytes. The stored map carries the living road;
            # tools/v3-twin.mjs takes it out again for a twin without the relief bit (strip_relief).
            made = upgrade(raw, FEATURE_SURFACE | FEATURE_RELIEF)[len(raw):]
            (FIXTURES / f"{name}.srf1.gz").write_bytes(gzip.compress(made, 9, mtime=0))
            print(f"{name}: chunks of {len(made)} bytes, stored as {(FIXTURES / (name + '.srf1.gz')).stat().st_size}")
        return
    blob = a.src.read_bytes()
    if a.cmd == "upgrade":
        out = upgrade(blob, FEATURE_SURFACE | (FEATURE_CONTROLS if a.controls else 0) | (FEATURE_CAR2 if a.car2 else 0) |
                      (FEATURE_TYRE2 if a.tyre2 or a.life else 0) | (FEATURE_TYRELIFE if a.life else 0) |
                      (FEATURE_RELIEF if a.relief else 0) | (FEATURE_ROADSTATE if a.road else 0) |
                      (FEATURE_DRIVELINE if a.driveline else 0))
        a.out.parent.mkdir(parents=True, exist_ok=True)
        a.out.write_bytes(out)
        print(f"{a.src} ({len(blob)} bytes) -> {a.out} ({len(out)} bytes, version 3, track_hash={_fnv(out):016x})")
    elif a.cmd == "show":
        r = read_track(blob)
        if SRF1_MAGIC not in r["chunks"]:
            raise SystemExit(f"version {r['version']}, no surface map")
        m = decode(r["chunks"][SRF1_MAGIC])
        g = geometry(**{k if k != "tangent" else "tan": v for k, v in r["track"]["centerline"].items()})
        area = {}
        for i, st in enumerate(m["stations"]):
            left = st["left"]
            for right, mat, _ in st["bands"]:
                area[mat] = area.get(mat, 0.0) + (left - right) * g["seg"][i]; left = right
        total = sum(area.values())
        print(f"version {r['version']}, features {m['features']:#x}, {len(m['stations'])} stations, "
              f"{max(len(s['bands']) for s in m['stations'])} bands at most, outer ground {m['grid']['nx']} x {m['grid']['nz']}, "
              f"chunk {len(r['chunks'][SRF1_MAGIC])} bytes")
        print(f"  session: rubber {m['session']['rubber']:.2f}, dust {m['session']['dust']:.2f}" + (
            f"; the medium lasts {struct.unpack_from('<H', r['chunks'][LIF1_MAGIC], 2)[0] / 100:.1f} laps" if LIF1_MAGIC in r["chunks"] else ""))
        for mat, x in sorted(area.items(), key=lambda kv: -kv[1]):
            print(f"  {NAMES[mat]:18s} {x:9.0f} m2  {100 * x / total:5.1f} %")
    else:
        r = read_track(blob)
        g = geometry(**{k if k != "tangent" else "tan": v for k, v in r["track"]["centerline"].items()})
        d = fold_depth(g, a.depth, 0.5)
        for depth in (8.0, 15.0, a.depth):
            c = np.minimum(d, depth)
            print(f"bands {depth:4.0f} m deep: {100 * (c >= depth - 1e-6).mean():5.1f} % of the stations whole, "
                  f"{100 * c.sum() / (depth * c.size):5.1f} % of the area unambiguous, shallowest {c.min():.1f} m")


if __name__ == "__main__":
    main()
