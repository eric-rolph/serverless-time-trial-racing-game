#!/usr/bin/env python3
"""Circuit designer, part 3: places for people, barriers, the mesh, the gates (numpy only).

generate_designer(seed, variant, character) returns a track dict in the usual track.json layout
plus "ext", the content of the TRX1 chunk (docs/CONTRACTS.md section 8). Candidates are tried best
first until one passes every gate, so the result depends only on the arguments.
"""
from __future__ import annotations

import math

import numpy as np

import circuit_designer as D
import circuit_quality as Q
import corner_features as features
import surface_map
from check_apron import Rays, check_grid
from circuit_designer import DS, START_HALF, smooth
from terrain import CELL, DROP, SHOULDER, SIDE_SLOPE, Bank, Land, Level, Mesh, vertical_limits

APRON_FR = (.15, .40, .70, 1.)
CHECKPOINTS = (.25, .5, .75)
KERB_KAPPA, KERB_WIDTH, KERB_TOOTH = .022, 1.1, .02       # mirrors of generate_track.py
KERB_FALL = DROP * KERB_WIDTH / SHOULDER                  # the shoulder's height where a kerb ends
TYRE, RAIL, WALL = (1.1, .55, 1.1), (2.0, .38, .15), (2.5, .60, .22)
PROP_CLEAR = 1.25; FENCE = 8.85                       # metres from the road edge to the game's own perimeter fence
START_DEEP = 34.0
PAD_LEN, PAD_DEEP = 40.0, 18.0
GRID_MAX, GRID_TRIS = 27000, 51000                    # the most among 30 circuits: 24 300 and about 44 000


# ---------------------------------------------------------------- places for people
def _beside(land, i, side, s, d):
    """Points s metres along the lap from sample i and d metres outside the road edge."""
    s, d = np.broadcast_arrays(np.asarray(s, float), np.asarray(d, float)); u = s / land.ds
    a = np.floor(u).astype(int); f = (u - a)[..., None]; j = (i + a) % land.n; k = (j + 1) % land.n
    q = land.q[j] * (1 - f) + land.q[k] * f; sd = land.side[j] * (1 - f) + land.side[k] * f
    hw = land.half[j] * (1 - f[..., 0]) + land.half[k] * f[..., 0]
    return (q + sd * (side * (hw + d))[..., None]).reshape(-1, 2)


def _lap(land, P, i, t):
    """Lap position in samples of points whose closest centreline point is (i, t), read off the same
    turning side direction as _beside. The closest point itself will not do: outside a bend a whole
    wedge of ground shares one, and a gap a car fits through measures as nothing."""
    lo, hi = i + t - .75, i + t + .75
    for _ in range(26):
        u = (lo + hi) / 2; a = np.floor(u).astype(int); f = (u - a)[:, None]; j, k = a % land.n, (a + 1) % land.n
        r = P - land.q[j] * (1 - f) - land.q[k] * f; sd = land.side[j] * (1 - f) + land.side[k] * f
        way = land.q[k] - land.q[j]; along = np.column_stack([-sd[:, 1], sd[:, 0]]); along *= np.sign((along * way).sum(1))[:, None]
        ahead = (r * along).sum(1) > 0; lo, hi = np.where(ahead, u, lo), np.where(ahead, hi, u)
    return ((lo + hi) / 2).round(6)


def _to_outline(P, K):
    """Distance from points to a polygon, 0 inside it."""
    A = K; E = np.roll(K, -1, 0) - K; r = P[:, None] - A[None]
    t = np.clip((r * E).sum(-1) / (E * E).sum(1), 0, 1); d = np.sqrt(((r - E * t[..., None]) ** 2).sum(-1)).min(1)
    up = (r[..., 1] >= 0) != (r[..., 1] - E[:, 1] >= 0)
    x = r[..., 0] - r[..., 1] * E[:, 0] / np.where(E[:, 1] == 0, 1, E[:, 1])
    return np.where((up & (x < 0)).sum(1) % 2 == 1, 0., d)


def _gap(A, B):
    return float(np.sqrt(((A[:, None] - B[None]) ** 2).sum(-1).min())) if len(A) and len(B) else 1e9


class Places:
    """Chooses sites and shapes the land for them. `taken` holds the ground already given away."""

    def __init__(self, land, c, corners, rng):
        self.land, self.c, self.corners, self.rng = land, c, corners, rng; self.style = c["style"]
        self.taken = []; self.banks = []; self.pads = []; self.spoiled = []
        hw = float(land.half[0]); g = np.linspace(-START_HALF, START_HALF, 28); w = np.linspace(-hw - START_DEEP, hw + START_DEEP, 12)
        G, W = (a.ravel() for a in np.meshgrid(g, w))
        self.start = land.q[0] + land.t[0] * G[:, None] + land.side[0] * W[:, None]
        self.taken.append((self.start, land.y0 - 1.1))
        land.features.append(Level(land.q[0], land.t[0], START_HALF, hw + START_DEEP, land.y0 - 1.1))

    def _free(self, P, top):
        """Far enough from other places for the ground between them to stay walkable."""
        return all(_gap(P, Q) > max(17., 6 + abs(top - h) / .20) for Q, h in self.taken)

    def outlines(self):
        """Edge polygon of everything placed, for keeping barriers out."""
        land, out = self.land, []; hw = float(land.half[0]) + START_DEEP
        out.append(land.q[0] + land.t[0] * START_HALF * np.array([[-1], [1], [1], [-1]]) + land.side[0] * hw * np.array([[-1], [-1], [1], [1]]))
        for b in self.banks:
            s = np.linspace(-.5, .5, 13) * b.len
            out.append(np.concatenate([_beside(land, b.i, b.side, s, b.toe), _beside(land, b.i, b.side, s[::-1], b.toe + b.depth + b.CROWN)]))
        for p in self.pads:
            u, w = np.array([[-1], [1], [1], [-1]]) * p["len"] / 2, np.array([[-1], [-1], [1], [1]]) * p["depth"] / 2
            out.append(p["centre"] + land.t[p["i"]] * u + land.side[p["i"]] * w)
        return out

    def add(self):
        """Banks and terraces take turns, so neither uses up the good ground."""
        most = self.rng.integers(7, 10, 2)
        self._find_banks(); self._place_banks(5); self.add_pads(6); self._place_banks(int(most[0])); self.add_pads(int(most[1]))
        for _ in range(3):                               # give up sites the land would not take, and look again
            if not self._drop_spoiled():
                break
            self._place_banks(int(most[0])); self.add_pads(int(most[1]))

    def _drop_spoiled(self):
        """Remove banks and terraces that a neighbour or another leg keeps from their shape."""
        land, bad = self.land, []
        for b in self.banks:
            P = np.concatenate([_beside(land, b.i, b.side, np.linspace(-.5, .5, 7) * b.len, x) for x in (b.toe, b.toe + b.depth)])
            h = land.height(P).reshape(2, 7); rise = h[1] - h[0]
            if rise.min() < max(3.7, .80 * b.rise) or np.median(rise) < .93 * b.rise:
                bad.append(b)
        for p in self.pads:
            if np.ptp(land.height(p["ground"])) > .08:
                bad.append(p)
        for x in bad:
            isbank = isinstance(x, Bank); feature, i = (x, x.i) if isbank else (x["level"], x["i"])
            k = next(k for k, f in enumerate(land.features) if f is feature)
            del land.features[k]; del self.taken[k]; self.spoiled.append((isbank, i, x.side if isbank else x["side"]))
            group = self.banks if isbank else self.pads; del group[next(k for k, y in enumerate(group) if y is x)]
        return bad

    def _spoilt(self, isbank, i, side):
        n = self.land.n
        return any(k == isbank and s == side and min((i - j) % n, (j - i) % n) < 9 for k, j, s in self.spoiled)

    def behind_crests(self):
        """Corners that begin where a crest still hides them: (corner, the side a driver would look at)."""
        n, ds = self.land.n, self.land.ds; out = []
        for a, k in self.c.get("blind", ()):
            o = min(self.corners, key=lambda o: (o["i0"] - a + int(30 / ds)) % n)
            if (o["i0"] - a + int(30 / ds)) % n * ds < 190 and o["deg"] > 25 and not any(o is x for x, _ in out):
                out.append((o, -o["dir"]))
        return out

    def landmarks(self, rays):
        """How many of those corners have a bank of people that is seen over the crest: from 25 m before the
        crest hides the road, an eye 1.05 m up looks for heads 1.5 m above the crown."""
        land, n, ds = self.land, self.land.n, self.land.ds; seen = 0; crests = self.behind_crests()
        for o, side in crests:
            a = next(a for a, k in self.c["blind"] if (o["i0"] - a + int(30 / ds)) % n * ds < 190); i = (a - int(25 / ds)) % n
            eye = np.array([land.q[i][0], land.y[i] + 1.05, land.q[i][1]])
            for b in self.banks:
                if min((b.i - o["i0"]) % n, (o["i0"] - b.i) % n) * ds > 170:
                    continue
                P = _beside(land, b.i, b.side, np.array([-.3, 0, .3]) * b.len, b.toe + b.depth); y = rays.down(P) + 1.5; t = np.linspace(.03, .97, 60)
                clear = [bool((land.surface(eye[[0, 2]] + (p - eye[[0, 2]]) * t[:, None])[0] < eye[1] + (h - eye[1]) * t).all()) for p, h in zip(P, y)]
                if any(clear):
                    seen += 1; break
        return seen, len(crests)

    def _find_banks(self):
        land, c, n = self.land, self.c, self.land.n; ds = land.ds
        want = np.zeros((n, 2))
        for o in self.corners:
            if o["type"] == "bend" or o["vApex"] > 50:
                continue
            m = (o["i1"] - o["i0"]) % n; drop = max(0., o["vIn"] - o["vApex"])
            idx = np.arange(-int(30 / ds), m + int(20 / ds)); out = 1 if o["dir"] < 0 else 0
            w = (1 + drop / 20.) * np.exp(-.5 * ((idx - .45 * m) / (.55 * m + 10)) ** 2)
            j = (o["i0"] + idx) % n
            want[j, out] = np.maximum(want[j, out], w); want[j, 1 - out] = np.maximum(want[j, 1 - out], .38 * w)
        for a, m, v0, v1, run in c["passing"]:
            j = (a + np.arange(-8, m)) % n; want[j] = np.maximum(want[j], .8 + (v0 - v1) / 60)
        for o, side in self.behind_crests():               # a bank full of people over the crest shows where the road goes
            m = (o["i1"] - o["i0"]) % n; want[(o["i0"] + np.arange(-int(15 / ds), int(.7 * m) + 6)) % n, (side + 1) // 2] = 4.
        # Sites of every length; the hill behind is worth something because it needs less earth.
        cand = []
        for length in (68., 60., 52., 44., 36.):
            for i in range(0, n, 4):
                for side in (-1, 1):
                    w = want[i, (side + 1) // 2]
                    if w > .30:
                        cand.append((i, side, length, w))
        self.good = []
        if not cand:
            return
        toe, crown = 13.2, Bank.CROWN; deep = 17.
        S = np.array([-.5, -.25, 0, .25, .5]); spots = []
        for i, side, length, w in cand:
            spots.append(np.concatenate([_beside(land, i, side, S * (length + 8), x) for x in (toe, toe + deep * .5, toe + deep, toe + deep + crown + 1)]))
        d = land.nearest(np.concatenate(spots))[0].reshape(len(cand), 4, 5)
        ok = (d[:, 0] > toe - .8).all(1) & (d[:, 1] > toe + deep * .5 - 1.6).all(1) & (d[:, 2] > toe + deep - 3.5).all(1) & (d[:, 3] > 21).all(1)
        good = []
        for x in np.flatnonzero(ok):
            i, side, length, w = cand[x]; P = spots[x]
            if np.hypot(*(P - land.c0).T).max() > land.r1 - 50:
                continue
            h = land.hills(P).reshape(4, 5).mean(1); e = float(land.edge[i, (side + 1) // 2]); natural = float(h[2] - e)
            j = (i + np.arange(-int(length / 2 / ds) - 4, int(length / 2 / ds) + 5)) % n
            if (land.kappa[j] * -side).max() > 1 / 120.:   # inside of a bend: the back would be cramped
                continue
            good.append((w * (.75 + length / 250) + .05 * float(np.clip(natural, -4, 6)), -x, i, side, length, natural, P))
        self.good = sorted(good, key=lambda t: t[:2], reverse=True)

    def _place_banks(self, limit):
        """Each bank asks for a length of its own and takes the best corner that has room for it."""
        failed = set()
        while len(self.banks) < limit:
            wish = self.rng.uniform(34, 74)
            for longest in (wish + 4, 99.):                # the length asked for or a little less, then any
                pick = next((g for g in self.good if wish - 14 < g[4] < longest or longest == 99. if g[1] not in failed and self._bank(g, failed)), None)
                if pick:
                    break
            if not pick:
                return

    def _bank(self, site, failed):
        """Build one bank if its ground is still free and the land can carry it."""
        land = self.land; toe, crown = 13.2, Bank.CROWN; _, x, i, side, length, natural, _ = site; failed.add(x)
        if self._spoilt(True, i, side):
            return False
        rise = float(np.clip(4.6 + .35 * natural + self.rng.uniform(-.4, .6), 4.85, 6.3)); slope = self.rng.uniform(16.8, 18.)       # rounding the land takes a degree off
        depth = rise / math.tan(slope * D.DEG); e = float(land.outer[i, (side + 1) // 2]); top = e + rise
        P = np.concatenate([_beside(land, i, side, np.linspace(-.5, .5, 9) * length, x) for x in np.linspace(toe, toe + depth + crown, 6)])
        if not self._free(P, top) or not land.fits(P[-9:], top).all() or not land.fits(P[-27:-18], e + .5 * rise).all():
            return False
        t = round(self.rng.uniform(12.7, 14.6), 1); b = Bank(land, i, side, length, t, depth, rise)
        self.banks.append(b); land.features.append(b); self.taken.append((P, top))
        return True

    def add_pads(self, limit):
        land, n, ds = self.land, self.land.n, self.land.ds; k = np.abs(smooth(land.kappa, 9)); v = self.c["v"]
        hl, hd = PAD_LEN / 2, PAD_DEEP / 2; rows = []
        g = (np.roll(land.y, -8) - np.roll(land.y, 8)) / (16 * ds)
        gx, gz = (a.ravel() for a in np.meshgrid(np.linspace(-hl - 1, hl + 1, 6), np.linspace(-hd - 1, hd + 1, 4)))
        span = np.arange(-8, 9)
        speeding = np.clip((np.roll(v, -12) - v) / 8, 0, 1)              # pulling out of a corner
        for i in range(0, n, 3):
            if abs(g[i]) > .05 or k[i] > 1 / 75.:
                continue
            for side in (-1, 1):
                col = (side + 1) // 2; e = float(land.edge[i, col]); P0 = land.q[i] + land.side[i] * side * (land.half[i] + 16 + hd)
                nat = float(land.hills(P0[None])[0]) - 1.0
                y = e + float(np.clip(nat - e + 1.7, .50, 1.20)); need = y - float(land.outer[(i + span) % n, col].min())
                front = 8 + 1.0 + math.sqrt((need / .79 / SIDE_SLOPE + 2.5) ** 2 - 6.25)
                if front > 19.6:
                    continue
                front = max(13.2, front + .3)
                P = land.q[i] + land.side[i] * side * (land.half[i] + front + hd) + land.t[i] * gx[:, None] + land.side[i] * gz[:, None]
                rows.append((i, side, front, y, P, .9 * speeding[i] + .5 * (k[i] < 1 / 400.) - abs(nat - y) * .16 - abs(g[i]) * 12))
        if not rows:
            return
        P = np.concatenate([r[4] for r in rows]); near = land.nearest(P); d = near[0].reshape(len(rows), -1)
        fit = land.fits(P, np.repeat([r[3] for r in rows], len(gx)), near).reshape(len(rows), -1).all(1)
        rows = [r for r, x, f in zip(rows, d, fit) if f and x.min() > 12.45 and np.hypot(*(r[4] - land.c0).T).max() < land.r1 - 45]
        at = [p["i"] for p in self.pads]
        while rows and len(self.pads) < limit:
            def value(r):
                gap = min([min((r[0] - a) % n, (a - r[0]) % n) * ds for a in at] or [400.])
                return r[5] + 2.2 * min(gap, 420.) / 420. - (3 if gap < 60 else 0)
            r = max(rows, key=value); rows.remove(r); i, side, front, y, P, _ = r
            if self._spoilt(False, i, side) or not self._free(P, y):
                continue
            centre = P.mean(0); level = Level(centre, land.t[i], hl, hd, y); land.features.append(level); self.taken.append((P, y))
            self.pads.append(dict(i=int(i), side=int(side), len=PAD_LEN, front=round(front, 2), depth=PAD_DEEP, y=y, centre=centre, level=level, ground=P)); at.append(i)


# ---------------------------------------------------------------- barriers
class Barriers:
    """Props by corner data: run-off and tyres where cars arrive too fast, rails on fast bends and
    between close legs, concrete and catch fence on street circuits."""

    def __init__(self, land, c, corners, places, street, rng, rays):
        self.land, self.c, self.corners, self.rng, self.rays = land, c, corners, rng, rays; self.rows = []
        self.keep = places.outlines(); self.street = street; self.row = 0
        self.crowds = [(b.i, b.side, b.len) for b in places.banks] + [(p["i"], p["side"], p["len"]) for p in places.pads]
        n, ds = land.n, land.ds; near_start = int((START_HALF + 5) / ds)
        self.open = np.ones(n, bool); self.open[np.arange(-near_start, near_start + 1)] = False
        if street:
            self._walls()
        self._tyres(); self._rails(); self._divide(); self._check(); self._plug()

    def _curve(self, i0, m, side, off):
        """Offset curve from sample i0 over m samples; off = metres from the road edge."""
        j = (i0 + np.arange(m + 1)) % self.land.n; o = np.broadcast_to(np.asarray(off, float), m + 1)
        return j, self.land.q[j] + self.land.side[j] * (side * (self.land.half[j] + o))[:, None]

    def _along(self, kind, half, i0, m, side, off, pitch, limit=999):
        """Boxes end to end along an offset curve, each a chord of it."""
        self.row += 1
        if m < 2:
            return
        j, p = self._curve(i0, m, side, off); s = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(p, axis=0).T))])
        k = min(int(s[-1] // pitch), limit); start = (s[-1] - k * pitch) / 2
        a = start + pitch * np.arange(k); at = lambda x: np.column_stack([np.interp(x, s, p[:, 0]), np.interp(x, s, p[:, 1])])
        A, B = at(a), at(a + pitch); lap = j[np.minimum(np.searchsorted(s, a + pitch / 2), m)]
        for x, y, l in zip(A, B, lap):
            if self.open[l]:
                self.rows.append((kind, half, x, y, self.row))

    def _tyres(self):
        land, n, ds = self.land, self.land.n, self.land.ds
        for o in self.corners:
            drop = o["vIn"] - o["vApex"]
            if o["type"] == "bend" or o["vApex"] > 44 or (drop < 12 and o["r"] > 30):
                continue
            m = (o["i1"] - o["i0"]) % n; side = -o["dir"]; heavy = drop > 26
            off = 9.9 if heavy and not self.street else 7.4   # nearer, and the game's floodlights behind a street's tyres stand in its fence
            first = int(.22 * m); count = int(np.clip((m - first) * ds / 3.7 + (4 if heavy else 1), 5, 16))
            self._along(0, TYRE, (o["i0"] + first) % n, min(m - first + 14, n // 8), side, off, 3.7, count)

    def _rails(self):
        n = self.land.n
        for o in self.corners:
            if o["vApex"] < 38 or o["deg"] < 26 or (self.street and o["type"] != "bend"):
                continue
            m = (o["i1"] - o["i0"]) % n
            self._along(1, RAIL, (o["i0"] - 4) % n, m + 12, -o["dir"], 4.4 if o["vApex"] < 52 else 5.6, 4.15)

    def _walls(self):
        """Concrete from each corner's exit to well before the next braking point, with openings. Outside a
        corner it begins at the apex and stands as close as a kerb allows, where the car runs out to."""
        n, ds = self.land.n, self.land.ds; cs = [o for o in self.corners if o["type"] != "bend"]
        if self.c.get("blind wall"):                         # and inside one fast bend, so that nobody sees round it
            i0, m, side = self.c["blind wall"]; self._along(2, WALL, (i0 - 4) % n, m + 8, side, PROP_CLEAR + WALL[2] + .4, 2 * WALL[0])
        for a, b in zip(cs, cs[1:] + cs[:1]):
            m = min((a["i1"] - a["apex"]) % n + int(45 / ds), (b["i0"] - a["apex"]) % n - int(12 / ds))
            if m > int(15 / ds):
                self._along(2, WALL, a["apex"], m, -a["dir"], PROP_CLEAR + WALL[2] + .18, 2 * WALL[0])
            i0 = (a["i1"] - int(8 / ds)) % n; span = (b["i0"] - i0) % n
            stop = int((18 + .8 * max(0, b["vIn"] - b["vApex"])) / ds)
            for side in (-1, 1):
                if self.rng.uniform() < .12:
                    continue
                m = span - (stop if side == -b["dir"] else stop // 2)
                off = self.rng.uniform(1.75, 2.7)
                if m < 2:
                    continue
                shut = ~self.open[(i0 + np.arange(m)) % n]; ends = np.flatnonzero(np.diff(np.concatenate([[1], shut, [1]])))
                for a0, a1 in zip(ends[::2], ends[1::2]):    # both ends swing away from the road
                    if (a1 - a0) * ds >= 30:
                        x = np.arange(a1 - a0) * ds; x = np.minimum(x, x[-1] - x)
                        self._along(2, WALL, (i0 + int(a0)) % n, int(a1 - a0) - 1, side, off + 2.6 * np.clip(1 - x / 11, 0, 1), 2 * WALL[0])

    def _divide(self):
        """One rail half way between legs that run close together."""
        land, n, ds = self.land, self.land.n, self.land.ds; q = land.q[::2]; m = len(q)
        d = np.sqrt(((q[:, None] - q[None]) ** 2).sum(-1)); lap = np.abs(np.arange(m)[:, None] - np.arange(m)[None]); lap = np.minimum(lap, m - lap) * 2 * ds
        d[lap < 110] = 1e9; j = d.argmin(1); best = d[np.arange(m), j]
        side = np.where(((q[j] - q) * land.side[::2]).sum(1) > 0, 1, -1)
        close = (best < 64) & (np.arange(m) < j)
        for a, k in D.runs(close):
            for sg in (-1, 1):
                part = [x for x in range(k) if side[(a + x) % m] == sg]
                if len(part) < 6:
                    continue
                idx = (a + np.arange(part[0], part[-1] + 1)) % m
                off = np.interp(np.arange(2 * len(idx) - 1), 2 * np.arange(len(idx)), best[idx] / 2 - land.half[2 * idx])
                off = np.convolve(np.pad(off, 6, "edge"), np.ones(13) / 13, "valid")
                self._along(1, RAIL, int(2 * idx[0]) % n, len(off) - 1, sg, off, 4.15)

    def _check(self):
        """Drop anything too close to a road, a place for people or an earlier barrier."""
        self.props = []; self.lines = []
        if not self.rows:
            return
        land = self.land; A = np.array([r[2] for r in self.rows]); B = np.array([r[3] for r in self.rows]); H = np.array([r[1] for r in self.rows])
        M = (A + B) / 2; u = B - A; u /= np.hypot(*u.T)[:, None]; w = np.column_stack([-u[:, 1], u[:, 0]])
        P = np.concatenate([M + u * (sx * H[:, 0])[:, None] + w * (sz * H[:, 2])[:, None] for sx in (-1, 0, 1) for sz in (-1, 1)])
        clear = land.nearest(P)[0].reshape(6, -1).min(0)
        foot = self.rays.down(P).reshape(6, -1); fall = foot.reshape(3, 2, -1).mean(1)
        room = np.min([_to_outline(M, K) for K in self.keep], 0); row = np.array([r[4] for r in self.rows])
        kinds = np.array([r[0] for r in self.rows]); steep = np.ptp(fall, axis=0) > np.where(kinds == 1, .45, .8); core = np.maximum(H[:, 0] - H[:, 2], 0)       # a barrier is a thick line
        line = M[:, None] + u[:, None] * (core[:, None] * np.linspace(-1, 1, 5))[..., None]; done = []
        for i in range(len(M)):
            if clear[i] < PROP_CLEAR or steep[i] or room[i] < H[i, 2] + (.45 if kinds[i] == 0 else 2.4):
                continue
            if done:
                k = np.array(done); other = k[row[k] != row[i]]; same = k[row[k] == row[i]]
                if len(same) and (np.abs(M[same] - M[i]).max(1) < H[i, 0] * .9).any():
                    continue
                if len(other):
                    if (np.hypot(*(M[other] - M[i]).T) < H[i, 0] * .9).any():      # a second rail along the first
                        continue
                    gap = np.sqrt(((line[other][:, :, None] - line[i][None, None]) ** 2).sum(-1)).min((1, 2))
                    if (gap < H[other, 2] + H[i, 2] + .1).any():
                        continue
            done.append(i); self._put(int(kinds[i]), self.rows[i][1], M[i], u[i], float(foot[:, i].min()), line[i])

    def _put(self, kind, half, at, u, ground, line):
        y = ground + half[1] + (.04 if kind == 0 else -.05)     # down on the lowest corner, nearly
        self.lines.append((line, half[2]))
        self.props.append(dict(type=kind, pos=[_round(at[0], 5), _round(y, 5), _round(at[1], 5)], yaw=_round(math.atan2(-u[1], u[0]), 6), half=list(half)))

    def _covered(self, fine, cells):
        """Along the lap and per side: which barrier stands there, how far out it is, and where one stands
        so near the line of the game's perimeter fence that the fence leaves a gap."""
        land, n, ds = self.land, self.land.n, self.land.ds; lap = n * ds
        own = np.full((cells, 2), -1); off = np.full((cells, 2), np.nan); cut = np.zeros((cells, 2), bool)
        M = np.array([p["pos"] for p in self.props])[:, [0, 2]]; H = np.array([p["half"] for p in self.props]); a = np.array([p["yaw"] for p in self.props])
        u = np.column_stack([np.cos(a), -np.sin(a)]); w = np.column_stack([-u[:, 1], u[:, 0]])
        P = np.concatenate([M + u * (x * H[:, 0])[:, None] + w * (z * H[:, 2])[:, None] for x in (-1, 1) for z in (-1, 1)] + [M])
        d, i, t, sd = land.nearest(P); s = (_lap(land, P, i, t) * ds).reshape(5, -1); d, sd = d.reshape(5, -1), sd.reshape(5, -1)
        for k in range(len(M)):
            if d[4, k] > 12.5:                             # behind the crowd, or on another leg
                continue
            r = (s[:, k] - s[4, k] + lap / 2) % lap - lap / 2; c = int(sd[4, k] > 0); x0, x1 = s[4, k] + r.min(), s[4, k] + r.max()
            j = np.arange(round(x0 / fine), round(x1 / fine)) % cells; own[j, c] = k; off[j, c] = d[4, k]
            if d[:, k].max() > FENCE - 2.3 and d[:, k].min() < FENCE + 2.3:
                cut[np.arange(round((x0 - 5) / fine), round((x1 + 5) / fine)) % cells, c] = True
        return own, off, cut, M, H[:, 0]

    def _plug(self):
        """Where tyres stand before part of a crowd, let them cover all of its front. The game fences in
        the rest of the lap, but its fence keeps clear of props, and a car fits through that join."""
        land, n, ds = self.land, self.land.n, self.land.ds; self.holes = 0; lap = n * ds
        if not self.props:
            return
        cells = int(round(lap / .25)); fine = lap / cells; bend = np.interp(np.arange(cells) * fine / ds, np.arange(n), land.kappa); half = np.interp(np.arange(cells) * fine / ds, np.arange(n), land.half)
        for last in (False, False, False, True):
            self.holes = 0; before = len(self.props); own, off, cut, M, H = self._covered(fine, cells); full = own >= 0
            for i, side, length in self.crowds:
                c = int(side > 0); m = int((length / 2 + 3) / fine); j = (int(i * ds / fine) + np.arange(-m, m + 1)) % cells
                if not cut[j, c].any():
                    continue
                wall = np.flatnonzero(full[j, c]); more = 0       # reach out to the row this crowd's front belongs to
                if not len(wall):
                    more = int(12 / fine); j = (int(i * ds / fine) + np.arange(-m - more, m + more + 1)) % cells; wall = np.flatnonzero(full[j, c])
                    if not len(wall):
                        continue
                o = np.clip(np.interp(np.arange(len(j)), wall, off[j[wall], c]), 4.6, 9.9)
                real = np.concatenate([[0], np.cumsum(np.maximum(1 + side * bend[j] * (half[j] + o + .5), .3) * fine)])
                for a, b in self._gaps(full[j, c]):
                    left, right = a > 0, b < len(j)
                    a, b = max(a, 0 if left else more), min(b, len(j) if right else len(j) - more)
                    long = real[b] - real[a]
                    if left and right:
                        p, q = own[j[a - 1], c], own[j[b], c]; between = np.hypot(*(M[p] - M[q])) - H[p] - H[q]
                    if (between if left and right else long - .15) < 1.65:      # the usual joint within a row is no hole
                        continue
                    self.holes += 1
                    if last:
                        continue
                    if left and right:
                        k = max(1, min(math.ceil((long - 1.3) / 3.5), int((long - .3) / 2.35))); x = real[a] + (np.arange(k) + .5) / k * long
                    else:
                        k = max(1, math.ceil((long - 1.4) / 3.6)); x = 2.45 + 3.55 * np.arange(k); x = real[a] + x if left else real[b] - x
                    for y in np.interp(x, real, np.arange(len(real))):
                        q = int(np.clip(y, 0, len(j) - 1)); s = ((j[0] + y) * fine) % lap
                        any(self._stack(s, side, o[q] + shift) for shift in (0., -1.2, -2.4, 1.2, 2.4))   # beside its neighbours, or staggered
            if len(self.props) == before and not last:
                break

    @staticmethod
    def _gaps(full):
        e = np.flatnonzero(np.diff(np.concatenate([[1], full.astype(int), [1]])))
        return list(zip(e[::2], e[1::2]))

    def _stack(self, s, side, off):
        """One tyre stack, if it stands clear of the road, the crowd and its neighbours."""
        land = self.land; h = TYRE[0]; i = int(s // land.ds) % land.n
        if not self.open[i]:
            return False
        at, ahead = _beside(land, i, side, [s % land.ds, s % land.ds + .5], off); u = (ahead - at) / np.hypot(*(ahead - at)); w = np.array([-u[1], u[0]])
        P = np.array([at + u * x * h + w * z * h for x in (-1, 0, 1) for z in (-1, 1)]); ground = self.rays.down(P)
        if land.nearest(P)[0].min() < PROP_CLEAR or np.ptp(ground) > .9 or min(_to_outline(at[None], K)[0] for K in self.keep) < h + .45:
            return False
        if any(np.hypot(*(line - at).T).min() < z + h + .1 for line, z in self.lines):
            return False
        self._put(0, TYRE, at, u, float(ground.min()), np.repeat(at[None], 5, 0)); return True


# ---------------------------------------------------------------- mesh
def _strip(a, b, c, d):
    """Triangles of quads with inner edge a->c, outer edge b->d (vectorised, facing up)."""
    return np.stack([np.column_stack([a, c, b]), np.column_stack([b, c, d])], 1).reshape(-1, 3)


def _aprons(land, grid, rows, flat, W):
    """Four rows per side from the shoulder's edge to the land; the last lies on the grid itself."""
    n = land.n; apron = np.empty((n, 8, 3))
    for col, sg in ((0, -1.), (1, 1.)):
        edge = rows[0] if col == 0 else rows[3]
        P = np.stack([edge[:, [0, 2]] + sg * flat * (np.maximum(f * W[:, col], .05))[:, None] for f in (0.,) + APRON_FR])
        key = ('apron', col); h = grid.memo.get(key)
        if h is None:
            h = grid.memo[key] = land.height(P.reshape(-1, 2)).reshape(5, n)
        h = h.copy(); miss = edge[:, 1] - h[0]
        for r, f in enumerate(APRON_FR):
            w = np.clip((f * W[:, col] - 1.5) / 3, 0, 1); h[r + 1] = h[r + 1] * (1 - w) + grid.smooth_height(P[r + 1]) * w
            y = h[r + 1] + miss * (1 - f) ** 2 + .05 * f       # a touch above the grid it overlaps
            if r == 3:                                   # the outer edge lies on the grid's own triangles
                g = grid.sample(P[4]); y = np.where(np.isnan(g), h[4], g)
            else:                                        # inner rows cover whatever the grid does there
                y = np.fmax(y, grid.sample(P[r + 1]) + .03 * (f > .2))
            apron[:, col * 4 + r] = np.column_stack([P[r + 1, :, 0], y, P[r + 1, :, 1]])
        o = apron[:, col * 4 + 3]; o2 = np.roll(o, -1, 0)     # share what is left between neighbours
        e = np.nan_to_num(np.stack([grid.sample((o * (1 - t) + o2 * t)[:, [0, 2]]) - (o * (1 - t) + o2 * t)[:, 1] for t in (.2, .4, .6, .8)]))
        e = ((np.maximum(e.max(0), 0) + np.minimum(e.min(0), 0)) / 2).round(6); e = np.stack([e, np.roll(e, 1)])
        o[:, 1] += np.clip(np.where(np.abs(e[0]) > np.abs(e[1]), e[0], e[1]), -.045, .045)
        a, b = apron[:, col * 4 + 2], apron[:, col * 4 + 3]   # where the land bulges between the last two rows, lift the inner
        e = grid.smooth_height(((a + b) / 2)[:, [0, 2]]) - (a + b)[:, 1] / 2; e = np.maximum(np.maximum(e, np.roll(e, 1)), np.roll(e, -1))
        a[:, 1] += 1.6 * np.clip(e - .01, 0, .12)
    for _ in range(2):                                    # and wherever a grid point under it would show
        _cover(land, grid, apron, W)
    return apron


def _cover(land, grid, apron, W):
    """Lift the inner apron rows over grid points that would stick out between them."""
    got = grid.memo.get("under")
    if got is None:
        near = land.nearest(grid.verts[:, [0, 2]]); c = (near[3] > 0).astype(int); n = land.n
        w = W[near[1], c] * (1 - near[2]) + W[(near[1] + 1) % n, c] * near[2]; f = ((near[0] - SHOULDER) / w).round(9)
        i = np.flatnonzero((f > APRON_FR[0]) & (f < .985)); r = np.clip(np.searchsorted(APRON_FR, f[i]) - 1, 0, 2)
        fr = np.array(APRON_FR); got = grid.memo["under"] = i, near[1][i], near[2][i], c[i], r, (f[i] - fr[r]) / (fr[r + 1] - fr[r])
    i, j, t, c, r, x = got; k = (j + 1) % land.n; col = 4 * c + r
    y = lambda a: apron[j, a, 1] * (1 - t) + apron[k, a, 1] * t
    over = grid.verts[i, 1] + .015 - y(col) * (1 - x) - y(col + 1) * x; m = over > 1e-7
    lift = np.zeros(apron.shape[:2]); add = np.minimum(over / np.maximum(1 - x, .4), .15)[m]
    for a in (j[m], k[m]):
        np.maximum.at(lift, (a, col[m]), add)
    apron[:, :, 1] += lift


def _mismatch(grid, apron, W, limit=.036):
    """Places where the grid and an apron are visibly apart: along the outer edge either way, further
    in only where the grid is on top. The grid ends 3 to 5 m in, under the inner rows if W is small."""
    out = []; fr = np.array(APRON_FR)
    for col in (0, 1):
        for r in (0, 1):
            for t in (0, .1, .2, .35, .5, .65, .8):
                k = (1 - fr[r] * (1 - t) - fr[r + 1] * t) * W[:, col] < 5.5
                line = apron[:, col * 4 + r] * (1 - t) + apron[:, col * 4 + r + 1] * t; ahead = np.roll(line, -1, 0)
                p = np.concatenate([(line * (1 - x) + ahead * x)[k] for x in (0, .25, .5, .75)])
                out.append(p[np.nan_to_num(grid.sample(p[:, [0, 2]]) - p[:, 1], nan=0.).round(6) > limit][:, [0, 2]])
        a, b = apron[:, col * 4 + 2], apron[:, col * 4 + 3]; b2 = np.roll(b, -1, 0)
        for p, sign in [(b * (1 - t) + b2 * t, 0) for t in (0, .25, .5, .75)] + [(a * (1 - t) + b * t, 1) for t in (.2, .5, .8)]:
            e = np.nan_to_num(grid.sample(p[:, [0, 2]]) - p[:, 1], nan=0.).round(6)      # the same choice on every processor
            out.append(p[(e if sign else np.abs(e)) > limit][:, [0, 2]])
    return np.concatenate(out)


def _packed(a):
    return np.round(a * 256) / 256


def build_mesh(land):
    n = land.n; pos, up, tan, side = land.frames(); w = np.array([0., 1., 0.]); half = land.half[:, None]
    rows = [pos - side * (half + SHOULDER) - w * DROP, pos - side * half, pos + side * half, pos + side * (half + SHOULDER) - w * DROP]
    ribbon = np.stack(rows, 1).reshape(-1, 3); i = np.arange(n); j = (i + 1) % n
    tris = [np.stack([_strip(i * 4 + r, i * 4 + r + 1, j * 4 + r, j * 4 + r + 1) for r in range(3)], 1).reshape(-1, 3)]
    W = land.apron; reach = land.half[:, None] + SHOULDER + W
    grid = Mesh(land, reach)
    if len(grid.verts) >= GRID_MAX:                       # a very spread-out lap: too much land to draw
        return None
    flat = side[:, [0, 2]] / np.linalg.norm(side[:, [0, 2]], axis=1, keepdims=True)
    for again in range(12):                               # soften the land where the two surfaces disagree
        apron = _aprons(land, grid, rows, flat, W); off = _mismatch(grid, apron, W, .034 if again < 6 else .040)
        if again == 11 or not len(off):
            break
        grid.soften(off)
    # Two millimetres are fine enough for land, and round numbers pack to a tenth less in the download.
    apron = _packed(apron); grid.verts = _packed(grid.verts); grid.H = _packed(grid.H)
    base = 4 * n; ap = []
    for col in (0, 1):
        a, c = i * 4 + 3 * col, j * 4 + 3 * col
        for r in range(4):
            b, d = base + i * 8 + col * 4 + r, base + j * 8 + col * 4 + r
            ap.append(_strip(a, b, c, d) if col else np.stack([np.column_stack([a, b, c]), np.column_stack([b, d, c])], 1).reshape(-1, 3))
            a, c = b, d
    tris += ap; verts = [ribbon, apron.reshape(-1, 3)]; base = 12 * n
    # Kerb strips, physics only: wheels use the kernel's own kerb shape, the body slides on these. They
    # lie on the shoulder, because a level strip would leave an edge that throws returning cars.
    zone = np.abs(land.kappa) > KERB_KAPPA
    for sign in (-1., 1.):
        for a, m in sorted(D.runs(zone)):
            if m < 4:
                continue
            k = (a + np.arange(m)) % n; tooth = up[k] * (KERB_TOOTH * (k % 2))[:, None]
            e = pos[k] + side[k] * (sign * land.half[k])[:, None]
            verts.append(np.stack([e + tooth, e + side[k] * sign * KERB_WIDTH + tooth - w * KERB_FALL], 1).reshape(-1, 3))
            x = base + 2 * np.arange(m - 1); a, b, c, d = x, x + 1, x + 2, x + 3
            tris.append(_strip(a, b, c, d) if sign > 0 else np.stack([np.column_stack([a, b, c]), np.column_stack([b, d, c])], 1).reshape(-1, 3))
            base += 2 * m
    verts.append(grid.verts); tris.append(grid.tris + base); base += len(grid.verts)
    r = land.maxR + 120.; (x, z), y = land.c0, land.ground
    verts.append(np.array([[x - r, y, z - r], [x + r, y, z - r], [x - r, y, z + r], [x + r, y, z + r]]))
    tris.append(np.array([[base, base + 2, base + 1], [base + 1, base + 2, base + 3]]))
    return dict(steps=len(_mismatch(grid, apron, W, .045)), pos=pos, up=up, tan=tan, side=side, W=W, grid=grid, apron=apron, verts=np.vstack(verts), tris=np.vstack(tris))


# ---------------------------------------------------------------- gates
def gates(land, c, C, m, places, props, rays):
    """Every rule a finished track must meet. Returns (failures, measurements)."""
    bad, info = [], {}; n, ds, q, y, v = land.n, land.ds, land.q, land.y, c["v"]

    def need(name, value, ok):
        info[name] = round(float(value), 4)
        if not ok:
            bad.append(f"{name}={value:.4g}")

    # plan
    need("length_m", c["L"], 3400 <= c["L"] <= 5250); need("lap_s", c["lap"], 55 <= c["lap"] <= D.LAP_MAX + 2)
    need("closure_m", c["err"], c["err"] < .01)
    d = np.roll(q, -1, 0) - q; h = np.arctan2(d[:, 1], d[:, 0]); turn = np.abs((np.roll(h, -1) - h + math.pi) % (2 * math.pi) - math.pi) / D.DEG
    need("turn_deg_per_sample", turn.max(), turn.max() < 9.)
    dist = np.sqrt(((q[:, None] - q[None]) ** 2).sum(-1)); lap = np.abs(np.arange(n)[:, None] - np.arange(n)[None]); lap = np.minimum(lap, n - lap)
    legs = dist[lap * ds > 110].min(); need("leg_gap_m", legs, legs >= 44)
    cross = (dist - land.half[:, None] - land.half[None])[lap > 15].min(); need("road_gap_m", cross, cross > 4)
    s = np.arange(n) * ds; s = np.where(s > s[-1] / 2, s - s[-1] - ds, s); st = np.abs(s) <= 112
    off = np.abs((q[st] - q[0]) @ land.side[0]).max(); need("start_bend_m", off, off < .05)
    r = q[np.abs(s) > c["main"] / 2 + 60] - q[0]; inb = np.abs(r @ land.t[0]) < START_HALF; lat = (r @ land.side[0])[inb]
    need("pit_clear_m", -(lat[lat < 0].max(initial=-999)) - land.half[0], -(lat[lat < 0].max(initial=-999)) > land.half[0] + 34)
    need("stand_clear_m", lat[lat > 0].min(initial=999) - land.half[0], lat[lat > 0].min(initial=999) > land.half[0] + 30)
    need("open_runs", D.long_runs(smooth(land.curvature_raw(), 7), ds), D.long_runs(smooth(land.curvature_raw(), 7), ds) >= 2)
    need("land_steps", m["steps"], not m["steps"])        # places where apron and land stay visibly apart
    need("passing_spots", len(c["passing"]), len(c["passing"]) >= 2)
    sharp = min(x["r"] / D.least_radius(x["deg"] * D.DEG, x["tag"]) for x in c["sec"] if x["dir"])
    need("corner_flow", sharp, sharp > .97)               # no short kink that reads as a broken line
    need("turn1_m", c["first"], 225 <= c["first"] <= 640)
    rate = np.abs(np.roll(c["width"], -1) - c["width"]).max() / ds; need("width_rate", rate, rate <= .05)
    least = D.NARROW if c["street"] == "narrows" else D.LEAST.get(places.style, 12.); need("width_least", c["width"].min(), c["width"].min() >= least - 1e-6)
    # heights
    low, high = C["relief"]; need("relief_m", np.ptp(y), .8 * low <= np.ptp(y) <= 1.25 * high)
    g = (np.roll(y, -1) - y) / ds; cu = (g - np.roll(g, 1)) / ds
    need("grade", np.abs(g).max(), np.abs(g).max() <= C["grade"] * 1.01)
    need("grid_grade", np.abs(g[(s > -130) & (s < 130)]).max(), np.abs(g[(s > -130) & (s < 130)]).max() <= .02)
    crest, dip = vertical_limits(v); need("crest", (-cu / crest).max(), (-cu / crest).max() < 1.06); need("dip", (cu / dip).max(), (cu / dip).max() < 1.06)
    need("bank_rad", np.abs(land.bank).max(), np.abs(land.bank).max() <= .125)
    # mesh
    V, T = m["verts"], m["tris"]; a, b, e = V[T[:, 0]], V[T[:, 1]], V[T[:, 2]]; N = np.cross(b - a, e - a); A = np.linalg.norm(N, axis=1)
    need("tri_min_area2", A.min(), A.min() > 1e-6); up = N[:, 1] / np.maximum(A, 1e-12); need("normal_y_min", up.min(), up.min() > .2)
    grid, ap = m["grid"], m["apron"]
    need("grid_verts", len(grid.verts), len(grid.verts) < GRID_MAX); need("grid_tris", len(grid.tris), len(grid.tris) < GRID_TRIS)
    need("land_above_ground", grid.verts[:, 1].min() - land.ground, grid.verts[:, 1].min() >= land.ground + .005)
    need("rim_step_m", rim_step(grid) - land.ground, rim_step(grid) - land.ground < .08)
    # seam: walk along the aprons' outer edge and look at both surfaces
    step, hole, poke = 0., 0, -9.
    for col in (0, 1):
        sg = 2 * col - 1; o = ap[:, col * 4 + 3]; o2 = np.roll(o, -1, 0); inner = ap[:, col * 4 + 2]
        for t in (0., .25, .5, .75):
            p = o * (1 - t) + o2 * t; z = grid.sample(p[:, [0, 2]]); hole += int(np.isnan(z).sum()); step = max(step, float(np.nanmax(np.abs(z - p[:, 1]))))
            for x in (.05, .6, 1.6):
                w = p[:, [0, 2]] + land.side * sg * x; z2 = grid.sample(w); near = land.nearest(w)
                spare = m["W"][near[1], (near[3] > 0).astype(int)] + SHOULDER - near[0]
                hole += int((np.isnan(z2) & (spare < -.02)).sum())
        rows = [m["verts"][:4 * n].reshape(n, 4, 3)[:, 3 * col]] + [ap[:, col * 4 + r] for r in range(4)]
        for r in range(4):
            for t in (.2, .5, .8):
                p = rows[r] * (1 - t) + rows[r + 1] * t; z = grid.sample(p[:, [0, 2]]); z = z[~np.isnan(z)] - p[~np.isnan(z), 1]
                poke = max(poke, float(z.max(initial=-9)))
    need("seam_step_m", step, step < .05); need("seam_holes", hole, hole == 0); need("grid_over_apron_m", poke, poke < .05)
    rb = m["verts"][:4 * n].reshape(n, 4, 3); over = -9.
    for t in np.linspace(0, 3, 13):
        r0 = min(int(t), 2); p = rb[:, r0] * (1 - t + r0) + rb[:, r0 + 1] * (t - r0); z = grid.sample(p[:, [0, 2]]); k = ~np.isnan(z)
        over = max(over, float((z[k] - p[k, 1]).max(initial=-9)))
    need("grid_over_road_m", over, over < -.02)
    walk = check_grid(dict(sample_count=n, ext=dict(terrain=dict(verts=len(grid.verts))), centerline=dict(width=c["width"])), V, T,
                      m["side"][:, [0, 2]] / np.linalg.norm(m["side"][:, [0, 2]], axis=1, keepdims=True), rays)
    need("lip_m", walk["jump"], walk["jump"] < .049); need("gaps", walk["holes"], walk["holes"] == 0)
    for r in range(8):                                    # aprons against every other part of the road
        p = ap[:, r]; near = land.nearest(p[:, [0, 2]]); k = near[0] < SHOULDER - .1
        if k.any():
            bad.append(f"apron inside a corridor ({int(k.sum())})")
    # slopes outside the shoulder strip
    A3 = np.concatenate([up[6 * n:6 * n + 16 * n], up[-2 - len(grid.tris):-2]]); size = np.concatenate([A[6 * n:22 * n], A[-2 - len(grid.tris):-2]])
    vis = np.concatenate([np.ones(16 * n, bool), ~np.isin(np.arange(len(grid.tris)), np.flatnonzero((_cov(grid) > .5)))])
    deg = np.degrees(np.arccos(np.clip(A3, -1, 1))); steep = float(size[(deg > 20.5) & vis].sum() / size[vis].sum())
    need("steep_share", steep, steep < .002); need("slope_max_deg", deg[vis].max(), deg[vis].max() < 25)
    # places
    out = measure_places(land, rays, places); info.update(out[1]); bad += out[0]
    # props
    if props:
        P = np.array([p["pos"] for p in props]); H = np.array([p["half"] for p in props]); yaw = np.array([p["yaw"] for p in props])
        cs, sn = np.cos(yaw), np.sin(yaw); near = min(float(land.nearest(np.column_stack([P[:, 0] + sx * H[:, 0] * cs + sz * H[:, 2] * sn, P[:, 2] - sx * H[:, 0] * sn + sz * H[:, 2] * cs]))[0].min()) for sx in (-1, 0, 1) for sz in (-1, 1))
        need("prop_clear_m", near, near >= 1.2); need("props", len(props), len(props) <= 1800)
    return bad, info


def rim_step(grid):
    """Highest vertex on the terrain's outer outline."""
    e = np.sort(np.concatenate([grid.tris[:, [0, 1]], grid.tris[:, [1, 2]], grid.tris[:, [2, 0]]]), 1)
    e, k = np.unique(e, axis=0, return_counts=True); v = grid.verts[np.unique(e[k == 1])]
    r = np.hypot(*(v[:, [0, 2]] - grid.land.c0).T)
    return float(v[r > grid.land.r1 - 40, 1].max())


def _cov(grid):
    """Depth of each grid triangle under the apron (from its centre)."""
    i = np.rint((grid.verts[:, [0, 2]] - grid.o) / grid.h).astype(int); c = grid.cov[i[:, 0], i[:, 1]]
    return c[grid.tris].min(1)


def measure_places(land, rays, places):
    """Banks and pads as built, read from the finished triangles."""
    bad, info, low = [], {}, 99.; nb, np_ = len(places.banks), len(places.pads)
    if not 5 <= nb <= 9:
        bad.append(f"banks={nb}")
    if not 6 <= np_ <= 9:
        bad.append(f"pads={np_}")
    slopes, worst, rises, least = [], 0., [], 99.
    for b in places.banks:
        x = np.linspace(0, b.depth, 9); S = np.linspace(-.5, .5, 9) * b.len
        h = np.stack([rays.down(_beside(land, b.i, b.side, S, b.toe + d)) for d in x])
        rise = h[-1] - h[0]; slopes.append(float(np.degrees(np.arctan(np.median(rise) / b.depth)))); low = min(low, float(np.degrees(np.arctan(rise.min() / b.depth)))); rises.append(float(np.median(rise))); least = min(least, float(rise.min()))
        worst = max(worst, float(np.degrees(np.arctan(np.diff(h, axis=0) / (b.depth / 8))).max())); b.built = float(np.median(rise))
    if slopes:
        info.update(bank_slope_min=round(min(slopes), 2), bank_slope_max=round(max(slopes), 2), bank_steepest=round(worst, 2), bank_rise=[round(min(rises), 2), round(max(rises), 2)], bank_rise_ends=round(least, 2))
        if low < 11 or min(slopes) < 13 or max(slopes) > 19 or worst > 20 or min(rises) < 3.5 or least < 3.45 or max(rises) > 6.1:
            bad.append(f"bank shape {min(slopes):.1f}..{max(slopes):.1f}/{worst:.1f} deg, rise {min(rises):.2f}..{max(rises):.2f}")
    relief, lift = 0., []
    for p in places.pads:
        g, w = (a.ravel() for a in np.meshgrid(np.linspace(-.5, .5, 21) * p["len"], np.linspace(-.5, .5, 13) * p["depth"]))
        h = rays.down(p["centre"] + land.t[p["i"]] * g[:, None] + land.side[p["i"]] * w[:, None])
        relief = max(relief, float(np.ptp(h))); lift.append(float(np.median(h)) - float(land.edge[p["i"], (p["side"] + 1) // 2]))
    if lift:
        info.update(pad_relief=round(relief, 3), pad_lift=[round(min(lift), 2), round(max(lift), 2)])
        if relief > .25 or min(lift) < .4 or max(lift) > 1.4:
            bad.append(f"pad shape relief {relief:.2f}, lift {min(lift):.2f}..{max(lift):.2f}")
    hw = float(land.half[0]); g, w = (a.ravel() for a in np.meshgrid(np.linspace(-130, 130, 53), np.linspace(hw + SHOULDER + .2, hw + START_DEEP, 10)))
    h = np.concatenate([rays.down(land.q[0] + land.t[0] * g[:, None] + land.side[0] * (sg * w)[:, None]) for sg in (-1, 1)])
    info["start_relief"] = round(float(np.ptp(h)), 3)
    if np.ptp(h) > .4:
        bad.append(f"start area relief {np.ptp(h):.2f}")
    return bad, info


# ---------------------------------------------------------------- one track
def _round(x, k=4):
    return round(float(x), k) + 0.


def _listed(a, k):
    """Rounded for the file. Adding zero turns -0.0 into 0.0, whose sign depends on the processor."""
    return (a.round(k) + 0.).tolist()


def _braking_point(zone, corners, n):
    """Does the braking end at a listed corner, before its apex, that turns enough to pass into?"""
    end = zone[0] + zone[1]; turned = 0.
    for k, o in enumerate(corners):
        if o["type"] == "bend" or (end - o["i0"] + 7) % n > (o["i1"] - o["i0"]) % n + 14 or (o["apex"] - end + 5) % n > n / 2:
            continue
        b = corners[(k + 1) % len(corners)]; pair = o["type"] == b["type"] == "chicane" and o["dir"] != b["dir"]
        turned = max(turned, o["deg"] + (b["deg"] if pair else 0))
    return turned >= 46


ARRIVE = 125 / 3.6        # m/s: the rules let a corner lean the wrong way only where cars arrive at this speed or less


def _level_fast(c, v, n):
    """Take the wrong lean out of corners that are reached faster than the rules allow on the finished road: its hills
    were not known when the lean was planned. v: speeds of the driven lap at every second sample."""
    ds, secs, changed = c["ds"], [s for s in c["sec"] if s["dir"]], False
    for a, s in zip(secs[-1:] + secs[:-1], secs):
        i0, m = int(s["s0"] / ds), int(((s["s1"] - s["s0"]) % c["L"]) / ds); j = (i0 + np.arange(m + 1)) % n
        if c["bank"][j].min() >= 0:
            continue
        back = int(np.clip(((s["s0"] - a["s1"]) % c["L"]) / ds, 10, 60)); before = (i0 - np.arange(back + 1)) % n
        if v[np.minimum(before // 2, len(v) - 1)].max() > ARRIVE - .3:
            k = (i0 + np.arange(-14, m + 15)) % n; c["bank"][k] = np.maximum(c["bank"][k], .02); s["bank"] = max(s["bank"], .02); changed = True
    return changed


def lay(cand, seed, variant, name, biome, salt=0):
    """Put a plan into its hills and drive it: (circuit, land, corners, measurements, quality)."""
    C = D.CHARACTERS[name]; c = D.finish(cand, seed, variant, name)
    land = Land(c, C, D.stream(seed, variant, 3, cand["try"], salt), biome)
    if not land.ok:
        return None
    corners = D.corner_list(c, land.n); bends = [(o["i0"] - 8, o["i1"] + 8) for o in corners if o["r"] > 150]
    land.set_bank(c["bank"], C["cross"], bends); land.frames()
    m = Q.measure(c["xz"], land.y, c["width"], corners); points, parts = Q.score(m, name)
    if _level_fast(c, m["trace"]["v"], land.n):
        land.set_bank(c["bank"], C["cross"], bends); land.frames()
    c["features"] = features.measure(c["plans"], c["k"], c["width"], land)
    made = Q.principles(m); made -= {x for x in D.LAND_MARKS if x not in c["marks"] or land.mark_at is None or not Q.signature_held(m, x, land.mark_at * land.ds)}
    if c["steep"] and np.abs(land.bank[(int(c["steep"]["s0"] / c["ds"]) + np.arange(int((c["steep"]["s1"] - c["steep"]["s0"]) / c["ds"]) + 1)) % land.n]).max() > .10:
        made.add("banked")
    c["signature"] = [x for x in c["marks"] if x in made]     # what the seed asked for, and the finished road has as its strongest of the kind
    c["ambush"] = Q.blind_stops(m) > 0
    c["blind"] = [(2 * a, 2 * k) for a, k in m["trace"]["blind"]]
    c["pair"] = D.taste_for(seed, variant, name)["pair"] and m["pairs"] > 0      # looked at again, because hills change the speeds
    return c, land, corners, m, round(points, 3), parts


def build(laid, cand, seed, variant, name, biome, salt=0, names=True, waive=(), character=None):
    """`waive`, `names` and `character` are for circuits drawn by hand (circuit_import.py): gates that only ask for
    variety, no invented corner names, and limits of their own."""
    c, land, corners, drive, points, parts = laid; C = character or D.CHARACTERS[name]
    c["passing"] = [q for q in c["passing"] if _braking_point(q, corners, land.n)]
    rng = D.stream(seed, variant, 4, cand["try"], salt); places = Places(land, c, corners, rng)
    places.add()
    if "banks" not in waive and (len(places.banks) < 5 or len(places.pads) < 6):
        return None, [f"places {len(places.banks)}/{len(places.pads)}"], {}
    for p in places.pads:
        land.narrow(p["i"], (p["side"] + 1) // 2, p["len"], p["front"] - Level.MARGIN - .3)
    m = build_mesh(land)
    if m is None:
        return None, ["too much land"], {}
    rays = Rays(m["verts"], m["tris"][:-2]); land.stats["landmarks"] = places.landmarks(rays)
    barriers = Barriers(land, c, corners, places, name == "street", rng, rays); props = barriers.props
    bad, info = gates(land, c, C, m, places, props, rays)
    if barriers.holes:
        bad.append(f"crowd_holes={barriers.holes}")
    bad = [x for x in bad if x.split("=")[0] not in waive]
    if bad:
        return None, bad, info
    if names:
        D.name_corners(corners, drive, seed, variant, name, biome)
    return dict(c=c, land=land, corners=corners, places=places, m=m, props=props, drive=drive, points=points, parts=parts), [], info


def export(b, seed, variant, name, biome, info, attempt, title=None):
    c, land, m = b["c"], b["land"], b["m"]; n = land.n; pos, tan = m["pos"], m["tan"]; pl = b["places"]
    title = title or D.name_for(seed, variant, name, biome); N = len(m["grid"].verts)
    corners = [{k: v for k, v in o.items() if k != "tag"} for o in b["corners"]]
    zones = []
    for a, k, *_ in c["passing"]:
        zones.append(dict(i0=int(a), i1=int((a + k) % n)))
    ext = dict(
        v=1, seed=int(seed), name=title, character=name, biome=biome,
        terrain=dict(verts=N, cell=CELL, r0=_round(land.maxR + 60, 2), r1=_round(land.r1, 2)),
        corners=corners, zones=zones, features=c["features"],
        banks=[dict(i=int(x.i), side=int(x.side), len=_round(x.len, 1), toe=_round(x.toe, 2), depth=_round(x.depth, 2), rise=_round(x.built, 2)) for x in pl.banks],
        pads=[dict(i=x["i"], side=x["side"], len=x["len"], front=x["front"], depth=x["depth"], y=_round(x["y"], 3)) for x in pl.pads])
    seg = np.linalg.norm(np.roll(pos, -1, 0) - pos, axis=1); w = c["width"]
    return {
        "format": "sttr-track-json/1", "seed": int(seed), "attempt": attempt, "name": title, "character": name, "biome": biome,
        "sample_count": n, "length_m": _round(seg.sum(), 6), "width_min_m": float(w.min()), "width_max_m": float(w.max()),
        "elevation_range_m": _round(np.ptp(land.y)),
        "centerline": {"pos": _listed(pos, 5), "up": _listed(m["up"], 6), "tangent": _listed(tan, 6), "width": w.round(4).tolist()},
        "checkpoints": sorted(int(f * n) for f in CHECKPOINTS),
        "terrain": {"vertices": _listed(m["verts"], 5), "triangles": m["tris"].tolist()},
        "spawn": {"index": 0, "yaw": _round(math.atan2(tan[0][0], tan[0][2]), 6)},
        "ground_y": float(pos[:, 1].round(5).min()) - 1.35,
        "apron": {"width_min_m": _round(m["W"].min()), "width_max_m": _round(m["W"].max()), "width_mean_m": _round(m["W"].mean()), "outer_edge_step_m": info["seam_step_m"]},
        "props": b["props"],
        "sections": [{"name": f"T{k + 1}-{o['type']}", "i0": o["i0"], "i1": o["i1"]} for k, o in enumerate(corners)],
        "circuit": dict(name=title, character=name, variant=int(variant), quality=b["points"], parts={k: round(float(x), 3) for k, x in b["parts"].items()},
                        remarkable=sorted(Q.remarkable(b["drive"])), marks=list(c["marks"]), signature=c["signature"], pair=bool(c["pair"]), street=c["street"], **c["info"], **land.stats, gates=info),
        "ext": ext,
        **surface_map.request(),                            # version 3 with a surface map, when asked for
    }


ENOUGH = 10         # circuits with everything the seed promises, to choose from; the plans come best first
SEARCH = 3          # batches of plans looked through for a circuit that has everything its seed promises


def _worth(laid, cand, wanted):
    """Points of a plan in its hills, and whether it has everything its seed promises."""
    c, land, _, m, points, _ = laid; hills = D.CHARACTERS[wanted["name"]]["climb"] > 0
    # A dip or crest of over a g at the racing speed throws the car about: the last choice
    rough = 30 * (round(m["press"], 2) > .95 or round(m["light"], 2) < -1.1)
    rough += 12 * (len(m["passing"]) < 2) + 4 * max(0, m["same"] - 6)      # a climb can take the second passing place away
    rough += 6 * max(0, m["blind"] - wanted["blind"]) + 1. * m["blind"] * (wanted["blind"] < 3) + 1.5 * max(0, m["hollows"] - 4)      # few surprises are remembered
    rough += 12 * Q.blind_stops(m) + 5 * D.drags(m) + 4 * hills * max(0., 1. - m["waves"]) + 25 * max(0., 1 - m["relief"] / D.CHARACTERS[wanted["name"]]["relief"][0])
    rough += 2 * max(0, len(Q.principles(m) & set(D.LAND_MARKS) - set(c["marks"])) - 1)          # the hill of the signature among five others is nothing special
    felt = wanted["name"] not in ("flowing", "mountain") or np.abs(np.roll(land.y, -16) - land.y).max() > .078 * 16 * c["ds"]        # steep somewhere, for 40 m
    whole = felt and len(c["signature"]) == len(c["marks"]) and len(m["passing"]) >= 2 and m["blind"] <= wanted["blind"]
    return points + D.LOOKS * cand["score"] + D.MARK * len(c["signature"]) + D.PAIR * c["pair"] - rough, whole


def generate_designer(seed: int, variant: int = 0, character: str | None = None, log=None, check=None) -> dict:
    """The best plans of a batch are laid into several landscapes each and driven; those that have both
    principles of the seed's signature are built in the order of what that showed, until one passes every gate and,
    if there is one, `check`: a function that takes the finished track and returns what is wrong with it. If no plan of
    the first batches has both, the best of the others is taken; one with a heavy first stop behind a crest comes last."""
    name = character or D.character_for(seed); biome = D.biome_for(seed, variant, name); attempt = 0; spare = []
    marks = D.signature_for(seed, name); wanted = dict(name=name, blind=3 if "crest" in marks else 2)
    for batch in range(8):
        tries = []; plans = D.ranked(seed, variant, name, batch)[0]; whole = [p for p in plans if p["whole"]]
        for cand, salt in ((c, s) for c in whole or plans[:4] for s in range(5 if marks[1] in D.LAND_MARKS else 3)):
            if sum(not x[0] for x in tries) < ENOUGH:
                laid = lay(cand, seed, variant, name, biome, salt)
                if laid:
                    worth, good = _worth(laid, cand, wanted)
                    tries.append((not good, (laid[0].get("ambush", False), -len(laid[0]["signature"])), -round(worth, 3), cand["try"], salt, laid, cand))
        spare = sorted(spare + [x for x in tries if x[0]], key=lambda x: x[1:3])[:24]
        dead = set(); order = sorted((x for x in tries if not x[0]), key=lambda x: (x[1][0], *x[2:5])) + (spare if batch >= SEARCH - 1 else [])
        if batch >= SEARCH - 1:
            spare = []
        for _, _, _, at, salt, laid, cand in order:
            if id(cand) in dead:
                continue
            b, bad, info = build(laid, cand, seed, variant, name, biome, salt)
            if b:
                track = export(b, seed, variant, name, biome, info, attempt); bad = check(track) if check else []
                if not bad:
                    return track
            attempt += 1
            if log:
                log(f"seed {seed} batch {batch} try {at}.{salt}: {', '.join(bad)}")
            if bad == ["too much land"]:                     # other hills would not help
                dead.add(id(cand))
    raise SystemExit(f"no valid designer circuit found for seed {seed}")
