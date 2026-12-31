#!/usr/bin/env python3
"""Circuit designer, part 2: the land (numpy only).

`Land` is one height function for the whole site. It starts as one large shape (a hillside, a ridge, a
valley or a knoll) that carries most of the height, with a hill or two made for one place on the lap
and small waves on top. The road is laid over it as a smoothed profile, and every earthwork (the road's own cutting or embankment, the
paddock, camp terraces, spectator banks) is a limit on how far the hills may differ from a target
height: nothing at the target, then a little more with every metre away from it. So a cutting
exists only where the hill is in the way, side slopes stay walkable and there are no hard edges.

`Mesh` turns that function into the terrain grid: cells of 25 m far from the road, 12.5 m near it, split
to 6.25 and 3.125 m where the land bends, joined without cracks, open where the road ribbon and its aprons already cover it.
"""
from __future__ import annotations

import math

import numpy as np

import circuit_quality as Q
from circuit_designer import DS, START_HALF, rate_limit, smooth

SHOULDER, DROP, GROUND_DROP = 8.0, 1.2, 1.35       # mirrors of generate_track.py
FLOOR = .05                                        # land stays this far above ground_y
VERGE = 1.0                                        # natural land lies this far below the road
CELL = 12.5
EDGE = 28.0                                        # plain this far inside the terrain's edge
RIM = 118.0                                        # terrain ends this far outside maxR (quad: +120)
CONE = .22                                         # hills fall to the plain at this slope at most
SIDE_SLOPE = .32                                   # cuttings and embankments beside the road
# The large shape that makes a principle of the seed's signature (circuit_designer.LAND_MARKS), and the
# places on the lap it can be laid through.
MARK_SITES = dict(compression=("hollow",), crest=("brow",), falling=("downhill braking", "falling"), uphill=("uphill braking",), plunge=("plunge",))
MARK_FORM = dict(compression="valley", crest="ridge", falling="slope", uphill="slope", plunge="slope")
STEEP = .42                                        # share of the large shape's height in its steep piece
FORMS = ("slope", "slope", "ridge", "valley", "knoll")
PAD_SLOPE = .27


def smootherstep(x):
    x = np.clip(x, 0, 1)
    return x * x * x * (x * (6 * x - 15) + 10)


def softmin(a, b, k):
    m = np.minimum(a, b)
    return m - k * np.log1p(np.exp(-np.abs(a - b) / k))


def allow(q, slope, r=2.0):
    """Height difference allowed q metres away from an earthwork: flat start, then `slope`."""
    q = np.maximum(q, 0)
    return slope * (np.sqrt(q * q + r * r) - r)


def pull(x, target, room):
    """Limit x to target +/- room with a smooth shoulder (almost exact while well inside)."""
    room = np.maximum(room, 1e-6); t = (x - target) / room
    return target + room * t / (1 + np.minimum(np.abs(t), 1e3) ** 6) ** (1 / 6)


# ---------------------------------------------------------------- road profile
_SIGMAS = (22., 30., 41., 56., 76., 103., 140., 190.)


def _gauss(y, sigma, ds):
    m = int(3.2 * sigma / ds); x = np.arange(-m, m + 1) * ds
    g = np.exp(-.5 * (x / sigma) ** 2); n = len(y)
    reps = 1 + 2 * (m // n + 1); mid = reps // 2
    return np.convolve(np.tile(y, reps), g / g.sum(), "same")[mid * n:(mid + 1) * n]


def vertical_limits(v):
    """Largest crest and dip curvature for a lap that is 15% faster than the estimate, which nobody has driven yet. The wings press
    the car down, so a crest may take a third of its weight and half of that downforce away; a dip
    may add four fifths of its weight. The caps keep slow hills round enough for the mesh."""
    f = 1.15 * np.maximum(v, 12.); wing = np.interp(f, np.arange(len(Q.LATERAL)) * 5., Q.LATERAL) / Q.LATERAL[0] - 1
    return np.minimum(.0052, (.34 + .50 * wing) * Q.G / f ** 2), np.minimum(.0062, .80 * Q.G / f ** 2)


def road_profile(f, v, ds, gmax, flat, calm=0.):
    """Road height from land height f along the lap: smooth each place just enough for its speed, and more where
    `calm` asks for it. `flat` is (mask, height) of the level start area."""
    n = len(f); levels = np.stack([_gauss(f, s, ds) for s in _SIGMAS]); j = np.arange(n); m = 41
    crest, dip = vertical_limits(v); mask, y0 = flat; top = len(_SIGMAS) - 1.001
    for base in (0., .8, 1.6, 2.4, 3.2, 4.2):       # start smoother when local smoothing is not enough
        lev = np.minimum(np.full(n, base) + calm, top)
        for _ in range(24):
            i = lev.astype(int); t = lev - i
            y = levels[i, j] * (1 - t) + levels[i + 1, j] * t
            y = y * (1 - mask) + y0 * mask
            g = (np.roll(y, -1) - y) / ds; c = (g - np.roll(g, 1)) / ds
            over = np.maximum(np.abs(g) / gmax, np.maximum(-c / crest, c / dip))
            if over.max() <= 1:
                return y, True
            need = np.maximum(over - .97, 0); need = np.concatenate([need[-20:], need, need[:20]])
            w = np.lib.stride_tricks.sliding_window_view(need, m).max(1)
            lev = np.minimum(lev + smooth(np.minimum(.08 + 1.2 * w, .6) * (w > 0), 41), top)
    return y, False


# ---------------------------------------------------------------- the land
class Land:
    def __init__(self, c, C, rng, biome):
        self.q = c["xz"]; self.n = len(self.q); self.ds = c["ds"]; self.half = c["width"] / 2
        self.c0 = self.q.mean(0); self.maxR = float(np.hypot(*(self.q - self.c0).T).max())
        self.r1 = self.maxR + RIM; self.biome = biome
        t = np.roll(self.q, -1, 0) - np.roll(self.q, 1, 0); self.t = t / np.hypot(*t.T)[:, None]
        self.side = np.column_stack([self.t[:, 1], -self.t[:, 0]])
        self.features = []
        self.apron = apron_width(self); w = 2.5 + 3.5 * np.clip((9 - self.apron) / 6, 0, 1)
        self.round = np.column_stack([smooth(w[:, c], 15) for c in (0, 1)])
        self._hills(c, C, rng)

    # ---- hills and road profile
    def _raw(self, P, W):
        d, k, ph, a = W
        h = (a * np.sin(P @ (d * k[:, None]).T + ph)).sum(1)
        if self.biome == "moab":                   # benches: flatter tops and floors, steeper sides
            h = .55 * h + .75 * np.tanh(1.5 * h)
        return h

    def _large(self, P):
        """The shape most of the height comes from. Its axis d points up a slope and across a ridge or valley;
        the two flanks have widths of their own, so a climb and the way down differ, and contours wave. Part of
        the height is gained over a stretch four to six times as wide: a long drag with one steep piece in it."""
        kind, p, d, w0, w1, height, wave, ph, tilt = self.form
        r = P - p; v = r @ np.array([d[1], -d[0]]); u = r @ d + wave * (np.sin(v / 210. + ph) - math.sin(ph))
        if kind == "slope":
            h = .5 + .5 * (STEEP * np.tanh(2 * u / w0) + (1 - STEEP) * np.tanh(2 * u / w1))
        else:
            far = (v / (1.7 * max(w0, w1))) ** 2 if kind == "knoll" else 0; u = u / np.where(u < 0, w0, w1)
            h = STEEP * np.exp(-u * u - far) + (1 - STEEP) * np.exp(-u * u / 16 - far / 4)
            if kind == "valley":
                h = 1 - h
        return height * h + (P - self.c0) @ tilt

    def _spurs(self, P):
        """Small hills made for one place on the lap: a brow across the road, or (height < 0) a dip in it."""
        h = np.zeros(len(P))
        for p, d, height, width in self.spurs:
            r = P - p; h += height * np.exp(-(r @ d / width) ** 2 - (r @ np.array([d[1], -d[0]]) / 170.) ** 2)
        return h

    def _hill_sites(self, c, climb):
        """Where a designer would want a hill: (kind, sample, direction up along the road, width). Braking
        uphill or down a slope, a pair of bends that falls away, a drop down a long straight, a dip before a
        fast corner and a brow that hides one. All on road that is close to straight and clear of the start."""
        n, ds = self.n, self.ds; v = c["v"]; h = np.unwrap(np.arctan2(self.t[:, 1], self.t[:, 0])); out = []

        def add(kind, i, up, width):
            i = int(i); j = (i + np.arange(-26, 27)) % n; turn = np.abs((h[j] - h[i % n] + math.pi) % (2 * math.pi) - math.pi)
            if min(i % n, n - i % n) * ds >= START_HALF + 85 + .5 * width and turn.max() <= (1.5 if kind == "falling" else .8):
                out.append((kind, i % n, up, width))

        for p in c["plans"]:                       # the road treatments of corner_features suit certain hills
            entry = p["start"] / ds
            if p["shape"] == "fan":
                add("uphill braking", entry - 58 / ds, 1, 155.)
            elif p["shape"] in ("switchback", "rhythm"):
                add("falling", p["first_end"] / ds, -1, 146.)
            elif p["shape"] == "compression":
                add("hollow", entry - 10 / ds, 1, 78.)
        for a, m, v0, v1, run in c["zones"]:
            if v0 - v1 < 17:
                continue
            width = float(np.clip(m * ds + 70, 125, 190)); mid = a + m / 2 - 12 / ds
            add("uphill braking", mid, 1, width); add("downhill braking", mid, -1, width)
        secs = [s for s in c["sec"] if s["dir"]]
        for s in c["sec"]:
            if not s["dir"] and s["s1"] - s["s0"] > 330 and s["kind"] != "main":
                add("plunge", (s["s0"] + s["s1"]) / 2 / ds, -1, 230.)
        for k, s in enumerate(secs):
            i0 = s["s0"] / ds; near = float(v[int(i0) % n]); after = secs[(k + 1) % len(secs)]
            if s["tag"] == "flick" and after["tag"] == "flick":
                add("falling", s["s1"] / ds, -1, 125.)
            elif s["tag"] in ("ess", "sweep") and secs[k - 1]["tag"] != s["tag"] or s["deg"] > 25 and s["r"] > 85:
                add("hollow", i0 - 10 / ds, 1, 78.)
            if s["deg"] > 28 and near > 30 and s["tag"] != "flick":
                add("brow", i0 - 26 / ds, 1, float(np.clip(1.4 * near, 48, 74)))
        return out

    def _felt(self, site, y, v, climb):
        """How much of a planned hill the finished road really has, 0 to 1."""
        kind, i, _, _ = site; n, ds = self.n, self.ds
        if kind in ("hollow", "brow"):
            cu = (np.roll(y, -6) - 2 * y + np.roll(y, 6)) / (6 * ds) ** 2; j = (i + np.arange(-24, 25)) % n
            x = float((cu[j] * v[j] ** 2).max()) / (.42 * Q.G) if kind == "hollow" else float((-cu[j] * v[j] ** 2).max()) / (.38 * Q.G)
        else:
            g = (np.roll(y, -8) - np.roll(y, 8)) / (16 * ds)
            x = float(g[(i + np.arange(-16, 17)) % n].mean()) * (1 if kind == "uphill braking" else -1) / (.85 * climb)
        return min(max(x, 0.), 1.)

    def _shape(self, rng, C, relief, sites, mark):
        """One large shape and the few small hills on it. With a hill in its signature the shape is laid
        through a place on the lap that can have it; otherwise any place, or none in particular."""
        climb = max(C["climb"], .02); used = []; kind = None; pick = [x for x in sites if x[0] in MARK_SITES.get(mark, ())]
        if pick and rng.uniform() < .85:
            site = pick[int(rng.integers(len(pick)))]; kind = MARK_FORM[mark]; used.append(site)
        elif sites and rng.uniform() < .5:         # nothing asked for, but a shape that meets the road somewhere is better
            faces = [x for x in sites if x[0] not in ("hollow", "brow")] or sites; site = faces[int(rng.integers(len(faces)))]
            kind = "slope" if site[0] not in ("hollow", "brow") else "valley" if site[0] == "hollow" else "ridge"
        if kind:
            p, d = self.q[site[1]], self.t[site[1]] * site[2]
            if kind != "slope":
                d = d * (1 if rng.uniform() < .5 else -1)
        else:
            kind = FORMS[int(rng.integers(len(FORMS)))]; a = rng.uniform(0, 2 * math.pi); d = np.array([math.cos(a), math.sin(a)])
            p = self.c0 + rng.uniform(-.45, .45, 2) * self.maxR
        # a slope is steepest in the middle, with about .54 of height / width, a flank with .46 of it
        w = relief / climb * rng.uniform(.42, .70) * (1. if kind == "slope" else .86)
        w0 = max(w, 90.); w1 = w0 * (rng.uniform(4., 6.) if kind == "slope" else rng.uniform(1., 2.6)); a = rng.uniform(0, 2 * math.pi); lean = relief * rng.uniform(.15, .50) / (2 * self.maxR)
        self.form = (kind, p, d, w0, w1, relief, rng.uniform(15, 60), rng.uniform(0, 6.28), lean * np.array([math.cos(a), math.sin(a)]))
        self.spurs = []; few = int(rng.integers(0, C["hills"] + 1)) if C["climb"] else 0
        order = [x for x in used if x[0] in ("hollow", "brow")] + [sites[int(x)] for x in rng.permutation(len(sites)) if sites[int(x)][0] in ("hollow", "brow")]
        small = []
        for x in order:                            # one of a kind, never two close together
            if len(small) >= few + (x in used) or any(x[0] == y[0] for y in small) or any(abs((x[1] - y[1] + self.n // 2) % self.n - self.n // 2) * self.ds < 420 for y in small + used if y is not x):
                continue
            small.append(x); kind_, i, _, width = x
            self.spurs.append((self.q[i], self.t[i], (.60 if kind_ == "brow" else -.52) * climb * width, width))
        if self.rise is not None:                  # the bridge of a street circuit: up and over in 150 m, just before a corner
            self.spurs.append((self.q[self.rise], self.t[self.rise], rng.uniform(4.4, 5.4), rng.uniform(52, 64)))
        return used + [x for x in small if x not in used]

    def _hills(self, c, C, rng):
        """Try a few lands and keep the one the lap sits on best."""
        s = np.arange(self.n) * self.ds; s = np.where(s > s[-1] / 2, s - s[-1] - self.ds, s)
        mask = 1 - smootherstep((np.abs(s) - START_HALF) / 75.)
        rows = np.concatenate([self.q + self.side * d for d in (-45, 0, 45)]); lap = self.n * self.ds / 1000
        lon0, lat0 = self._start_frame(rows); climb = C["climb"]; low, high = C["relief"]
        best = None; sites = self._hill_sites(c, climb) if climb else []; self.rise = c.get("rise")
        most = 3 if "crest" in c.get("marks", ()) else 2 if climb else 1        # a crest stays special where the lap is known for it
        mark = next((m for m in c.get("marks", ()) if m in MARK_SITES), None) if climb else None
        for trial in range(44):
            if trial > 31 and best[6]:
                break
            relief = rng.uniform(low, high) * (1 if trial < 32 else .8); plan = self._shape(rng, C, relief, sites, mark)
            lam = rng.uniform(*C["wave"]); axis = rng.uniform(0, math.pi)
            spread = rng.uniform(.5, 1.6); d, k, ph, a = [], [], [], []
            for octave, amp, m in ((1., 1., 5), (.52, .30, 6), (.27, .07, 7)):
                th = axis + rng.normal(0, spread, m) + math.pi * rng.integers(0, 2, m)
                d.append(np.column_stack([np.cos(th), np.sin(th)])); k.append(2 * math.pi / (lam * octave * rng.uniform(.8, 1.3, m)))
                ph.append(rng.uniform(0, 2 * math.pi, m)); a.append(amp * rng.uniform(.5, 1., m) / math.sqrt(m))
            W = (np.vstack(d), np.concatenate(k), np.concatenate(ph), np.concatenate(a))
            h = self._raw(rows, W); lo, hi = np.percentile(h, [1, 99]); gain = max(rng.uniform(.15, .42 if climb else .28) * relief, 1.2) / (hi - lo)
            self.W, self.gain, self.off = W, gain, 0.; self.off = -float((h * gain + self._large(rows) + self._spurs(rows))[self.n:2 * self.n].min())
            self.y0 = 0.; self.level = False
            h = self.hills(rows[(np.abs(lon0) < START_HALF) & (np.abs(lat0) < 60)])
            self.y0 = float(np.median(h)); self.levelling = float(np.ptp(h)); self.level = True
            f = self.hills(self.q); y, ok = road_profile(f, c["v"], self.ds, C["grade"], (mask, self.y0)); known = [p[1] for p in plan if p[0] == "brow" and mark == "crest"] + [self.rise] * (self.rise is not None); calm = np.zeros(self.n)
            for _ in range(5):                     # too many crests that hide the road: cut through the smallest, as a road builder would
                blind, hollows = self._surprises(y, c["v"])
                if not ok or len(blind) <= most:
                    break
                again, sure = road_profile(f, c["v"], self.ds, C["grade"], (mask, self.y0), self._calm(y, blind, most, known, calm))
                if not sure:
                    break
                y = again
            cut = np.abs(y - f); rough = float(np.percentile(cut, 95)); span = float(np.ptp(y)); slope = (np.roll(y, -1) - y) / self.ds; g = np.abs(slope)
            blind, hollows = self._surprises(y, c["v"])
            one, turns = Q.one_shape(y), Q.swings(slope, self.ds) / lap
            cost = rough + .6 * float(cut.max()) + 100 * (not ok) + .08 * self.levelling
            cost += 130 * max(0., low - span) / low + 16 * max(0., span - high) / high
            # One large shape with small things on top, few surprises: a driver remembers three, not ten.
            # But the road goes up and down on it, as on real circuits, only never so that it hides what comes.
            cost += 24 * max(0., .80 - one) + 5 * max(0., turns - 3.) + 30 * max(0, len(blind) - most) + 1.5 * (len(blind) if most < 3 else 0) + 3 * max(0, len(hollows) - 4)
            cost += 9 * max(0., (1. if climb else 0.) - Q.waves(y) / lap)
            if c["steep"]:                         # a banked corner needs its low side clear of the ground plane
                i0, i1 = int(c["steep"]["s0"] / self.ds), int(c["steep"]["s1"] / self.ds)
                cost += 8 * max(0., 2. - float(y[np.arange(i0, i1 + 1) % self.n].min() - y.min()))
            # High road close to the rim would leave a cliff between it and the plain.
            cost += 2.5 * max(0., float((y - y.min() - 1.3 * CONE * (self.r1 - EDGE - SHOULDER - self.half - np.hypot(*(self.q - self.c0).T))).max()))
            felt = [self._felt(x, y, c["v"], climb) for x in plan]
            if climb:                              # a hill that is really there beats a long gentle one
                cost -= 5. * min(float((g > .85 * climb).sum()) * self.ds, 170.) / 170.
                cost -= 1.5 * sum(felt) + 15. * max([x for p, x in zip(plan, felt) if p[0] in MARK_SITES.get(mark, ())] or [0.])
            if best is None or cost < best[0]:
                at = next((p[1] for p in plan if p[0] in MARK_SITES.get(mark, ())), None)
                best = (cost, W, gain, self.off, self.y0, y, ok, self.form, self.spurs, at,
                        dict(land=self.form[0], hills=[p[0] for p, x in zip(plan, felt) if x > .6], shape=round(one, 3), cut95=round(rough, 2), cutmax=round(float(cut.max()), 2)))
        cost, self.W, self.gain, self.off, self.y0, y, self.ok, self.form, self.spurs, self.mark_at, self.stats = best
        shift = float(y.min()); self.off -= shift; self.y0 -= shift; self.y = y - shift
        self.ground = -GROUND_DROP

    def _surprises(self, y, v):
        """Blind places and hollows of a road: Q.surprises() on every second sample."""
        self.hidden = Q.unseen(y[::2], 2 * self.ds)
        return Q.surprises(self.hidden, (np.roll(y, -4) - 2 * y + np.roll(y, 4))[::2] / (4 * self.ds) ** 2, v[::2], 2 * self.ds)[:2]

    def _calm(self, y, blind, most, known, calm):
        """More smoothing over the crests that hide the least, all but `most` of them. Those in `known` stay: the lap
        is remembered for them."""
        n = self.n; near = lambda i: any(abs((i - k + n // 2) % n - n // 2) * self.ds < 170 for k in known); bow = np.roll(y, -6) - 2 * y + np.roll(y, 6)
        order = sorted(blind, key=lambda r: (near(2 * r[0]), self.hidden[(r[0] + np.arange(r[1])) % len(self.hidden)].max()))
        for a, m in order[:len(blind) - most]:
            j = (2 * a + np.arange(2 * m + int(90 / self.ds))) % n; top = j[int(np.argmin(bow[j]))]
            calm += 2.4 * np.exp(-(((np.arange(n) - top + n // 2) % n - n // 2) * self.ds / 75) ** 2)
        return calm

    def _start_frame(self, P):
        r = P - self.q[0]
        return r @ self.t[0], r @ self.side[0]

    def hills(self, P):
        """Natural land, as a height of the road that would lie on it."""
        h = self._raw(P, self.W) * self.gain + self._large(P) + self._spurs(P) + self.off
        r = np.hypot(*(P - self.c0).T); base = -GROUND_DROP + VERGE
        cone = CONE * np.maximum(self.r1 - EDGE - r, 0)
        h = base + softmin(np.maximum(h - base, -5), cone, 1.5)
        if self.level:                             # broad plateau under the paddock
            lon, lat = self._start_frame(P)
            q = np.hypot(np.maximum(np.abs(lon) - 150, 0), np.maximum(np.abs(lat) - 48, 0))
            m = 1 - smootherstep(q / 110.)
            h = h * (1 - m) + self.y0 * m
        return h

    # ---- road surface
    def set_bank(self, limit, cross=0., bends=()):
        """Bank toward the inside, less where the low shoulder would sink under the ground plane. No part
        of the road lies level across, so that water runs off: a straight falls `cross` toward the lower
        side of the land and keeps that side, and a gentle bend falls at least as much toward its inside.
        `bends`: (first sample, one past the last) of gentle bends within straights; each falls to its own inside,
        whichever way the straight around it falls. Only the start area stays level: the grid, the pit lane and the boxes stand on one plateau."""
        kap = self.curvature(); kb = smooth(kap, 25); lean = np.tanh(kb / .015); bend = np.abs(lean)
        cap = np.maximum((self.y + .10) / (self.half + SHOULDER), .0045)
        cap = -_soft_cap(-cap, 13); lim = np.minimum(limit, cap); fall = np.minimum(cross, cap)
        low = self.hills(self.q - self.side * 24) - self.hills(self.q + self.side * 24)      # > 0: the land falls toward +side
        s = np.arange(self.n) * self.ds; way = np.zeros(self.n)
        for a, m in Q.runs(bend <= .15):
            j = (a + np.arange(m)) % self.n; turned = kb[j].sum() * self.ds
            way[j] = -np.sign(turned) if abs(turned) > .06 else 1. if low[j].sum() >= 0 else -1.       # a straight that bends at all falls to its inside
        for a, e in bends:
            j = (a + np.arange((e - a) % self.n)) % self.n; way[j] = np.where(bend[j] <= .15, -np.sign(kb[j].sum()), way[j])
        way[np.minimum(s, s[-1] + self.ds - s) < START_HALF + 60] = 0.
        inside = np.where(lim > 0, np.maximum(lim * bend, fall), lim * bend)                 # a corner that leans the wrong way stays as it is
        self.bank = smooth(np.where(bend > .15, -np.sign(lean) * inside, fall * way), 17)    # sides change over 40 m
        self.kappa = kap

    def curvature(self):
        """The kernel's 15-sample curvature, which decides where kerbs appear."""
        return smooth(self.curvature_raw(), 15)

    def curvature_raw(self):
        t = self.t3(); u = np.roll(t, -1, 0)
        return (t[:, 0] * u[:, 2] - t[:, 2] * u[:, 0]) / DS

    def t3(self):
        p = np.column_stack([self.q[:, 0], self.y, self.q[:, 1]]); t = np.roll(p, -1, 0) - np.roll(p, 1, 0)
        return t / np.linalg.norm(t, axis=1, keepdims=True)

    def frames(self):
        """pos, up, tangent, side exactly as generate_track.assemble_circuit builds them."""
        pos = np.column_stack([self.q[:, 0], self.y, self.q[:, 1]]); t = self.t3(); w = np.array([0., 1., 0.])
        up = w - t * (t @ w)[:, None]; up /= np.linalg.norm(up, axis=1, keepdims=True)
        side = np.cross(up, t); side /= np.linalg.norm(side, axis=1, keepdims=True)
        ub = up * np.cos(self.bank)[:, None] + side * np.sin(self.bank)[:, None]
        side = np.cross(ub, t); side /= np.linalg.norm(side, axis=1, keepdims=True)
        up = ub / np.linalg.norm(ub, axis=1, keepdims=True)
        self.edge = np.column_stack([pos[:, 1] - side[:, 1] * self.half, pos[:, 1] + side[:, 1] * self.half])
        reach = self.half + SHOULDER
        self.outer = np.column_stack([pos[:, 1] - side[:, 1] * reach, pos[:, 1] + side[:, 1] * reach]) - DROP
        self.sy = side[:, 1]
        return pos, up, t, side

    def narrow(self, i, col, length, reach):
        """End the apron `reach` metres outside the road edge beside sample i, so that a terrace is
        drawn by the fine terrain grid alone and not by the apron's few wide rows."""
        m = int((length / 2 + 6) / self.ds); j = (i + np.arange(-m, m + 1)) % self.n; w = self.apron[:, col].copy()
        w[j] = np.minimum(w[j], max(reach - SHOULDER, 3.))
        self.apron[:, col] = np.minimum(w, 99 - rate_limit(99 - w, .9))

    # ---- queries
    def nearest(self, P, chunk=4000):
        """Closest point on the centreline: distance to the road edge, sample, fraction, side sign."""
        q, n = self.q, self.n; s = q[::2].astype(np.float32); out = [np.empty(len(P)), np.empty(len(P), int), np.empty(len(P)), np.empty(len(P))]
        for a in range(0, len(P), chunk):
            p = P[a:a + chunk]; f = p.astype(np.float32)
            j = 2 * ((f[:, :1] - s[:, 0]) ** 2 + (f[:, 1:] - s[:, 1]) ** 2).argmin(1); best = None
            for b in ((j - 2) % n, (j - 1) % n, j, (j + 1) % n):
                e = q[(b + 1) % n] - q[b]; r = p - q[b]
                t = np.clip((r * e).sum(1) / (e * e).sum(1), 0, 1).round(9); d = np.hypot(*(r - e * t[:, None]).T).round(9)     # ties fall alike everywhere
                if best is None:
                    best = [d, b, t]
                else:
                    w = d < best[0]; best = [np.where(w, d, best[0]), np.where(w, b, best[1]), np.where(w, t, best[2])]
            d, b, t = best; hw = self.half[b] * (1 - t) + self.half[(b + 1) % n] * t
            sg = np.where(((p - q[b]) * self.side[b]).sum(1) >= 0, 1., -1.)
            for o, v in zip(out, (d - hw, b, t, sg)):
                o[a:a + chunk] = v
        return out

    def _road_target(self, P, near, chunk=4000):
        """Height the shoulders ask for: an inverse-distance mean over the lap, led by the closest
        point near a shoulder, so it is exact there and ramps smoothly from one leg to the next."""
        d, j, t, sg = near; c = (sg > 0).astype(int); k = (j + 1) % self.n
        lead = self.outer[j, c] * (1 - t) + self.outer[k, c] * t; e = np.maximum(d - SHOULDER + 1, .5)
        w0 = 1.5 / e ** 3 * np.minimum(1, 2.5 / e) ** 4; num = w0 * lead; den = w0.copy()
        q, sd = self.q[::3], self.side[::3]; hw = self.half[::3] + SHOULDER - 1; o0, o1 = self.outer[::3].T
        for a in range(0, len(P), chunk):
            p = P[a:a + chunk]; dx = p[:, :1] - q[:, 0]; dz = p[:, 1:] - q[:, 1]
            w = np.maximum(np.sqrt(dx * dx + dz * dz) - hw, .5); w = 1 / (w * w * w)
            y = np.where(dx * sd[:, 0] + dz * sd[:, 1] >= 0, o1, o0)
            num[a:a + chunk] += (w * y).sum(1); den[a:a + chunk] += w.sum(1)
        return num / den

    def _verge(self, near):
        """Height difference allowed beside the shoulders; rounder where the apron has to be narrow."""
        d, j, t, sg = near; r = self.round[j, (sg > 0).astype(int)]
        return allow(d - SHOULDER, SIDE_SLOPE, r)

    def fits(self, P, y, near=None):
        """Can the ground at P stand at height y without fighting the shoulders of any leg?"""
        near = near or self.nearest(P)
        return np.abs(y - self._road_target(P, near)) <= .80 * self._verge(near)

    def height(self, P, near=None):
        """Finished ground outside the shoulders. Under the road and shoulders it returns a height
        safely below them."""
        P = np.asarray(P, float); near = near or self.nearest(P); d = near[0]
        h = self.hills(P) - VERGE; self.ease = np.zeros(len(P))
        for f in self.features:
            h = f(self, P, h)
        i = np.flatnonzero(d < 72); ni = [x[i] for x in near]; T = self._road_target(P[i], ni)
        T = T - .60 * np.maximum(1 - d[i] / SHOULDER, 0) - .10 * (d[i] < SHOULDER)
        h[i] = pull(h[i], T, self._verge(ni) * (1 + .4 * self.ease[i]))    # built ground keeps its shape
        r = np.hypot(*(P - self.c0).T)
        h = np.minimum(h, self.ground + FLOOR + .30 * np.maximum(self.r1 - EDGE - r, 0))
        return self.ground + FLOOR + np.maximum(_soft_pos(h - self.ground - FLOOR, .12), 0)

    def surface(self, P):
        """What a wheel or a barrier foot stands on: ribbon, shoulder or land."""
        near = self.nearest(P); d, j, t, sg = near
        h = self.height(P, near); i = np.flatnonzero(d < SHOULDER); c = (sg[i] > 0).astype(int); k = (j[i] + 1) % self.n
        e = self.edge[j[i], c] * (1 - t[i]) + self.edge[k, c] * t[i]
        o = self.outer[j[i], c] * (1 - t[i]) + self.outer[k, c] * t[i]
        h[i] = np.where(d[i] > 0, e + (o - e) * d[i] / SHOULDER, e)
        return h, near


def _soft_pos(x, k):
    """Smooth max(x, 0) that adds almost nothing once x is a few k."""
    return np.where(x > 12 * k, x, k * np.log1p(np.exp(np.clip(x / k, -40, 12))))


def _soft_cap(x, m):
    """Circular running maximum followed by a moving average (stays above x)."""
    n = len(x); w = np.lib.stride_tricks.sliding_window_view(np.concatenate([x[-m:], x, x[:m]]), 2 * m + 1).max(1)
    return smooth(w[:n], 2 * m + 1)


# ---------------------------------------------------------------- earthworks
class Level:
    """A level rectangle: centre, unit axis along it, half length, half depth, height."""

    MARGIN = 4.4                               # level this far past the edges

    def __init__(self, centre, axis, hl, hd, y, slope=PAD_SLOPE):
        self.c, self.a, self.hl, self.hd, self.y, self.m, self.s = np.asarray(centre), np.asarray(axis), hl, hd, y, self.MARGIN, slope
        self.b = np.array([self.a[1], -self.a[0]])

    def inside(self, P, more=3.6):
        r = P - self.c
        return (np.abs(r @ self.a) < self.hl + more) & (np.abs(r @ self.b) < self.hd + more)

    def __call__(self, land, P, h):
        r = P - self.c; u = np.maximum(np.abs(r @ self.a) - self.hl - self.m, 0); w = np.maximum(np.abs(r @ self.b) - self.hd - self.m, 0)
        i = np.flatnonzero((u < 95) & (w < 95))
        q = allow(np.hypot(u[i], w[i]), self.s); h[i] = pull(h[i], self.y, q)
        land.ease[i] = np.maximum(land.ease[i], np.clip(1 - q, 0, 1))
        return h


class Bank:
    """A grass amphitheatre: level toe, slope, flat crown, then eased down behind."""
    CROWN = 5.0; ROUND = 1.5; SPARE = 3.5      # full height this far past both ends

    def __init__(self, land, i, side, length, toe, depth, rise):
        self.i, self.side, self.len, self.toe, self.depth, self.rise = i, side, length, toe, depth, rise
        m = int((length / 2 + self.SPARE) / land.ds); j = (i + np.arange(-m, m + 1)) % land.n; q = land.q[j]
        out = 160.; Q = np.vstack([q[0] - land.t[j[0]] * out, q, q[-1] + land.t[j[-1]] * out])
        s = np.arange(-m, m + 1) * land.ds; h = land.half[j]
        self.path = Q, np.concatenate([[s[0] - out], s, [s[-1] + out]]), np.concatenate([h[:1], h, h[-1:]])
        self.mid = land.q[i]; self.foot = smooth(land.outer[:, 1 if side > 0 else 0], 9) + .12

    def profile(self, x):
        """0 at the toe, 1 at the crown, rounded at both; steepest in the middle."""
        r = self.ROUND / self.depth; x = np.clip(x, 0, 1); s = 1 / (1 - r)
        return np.where(x < r, s * x * x / (2 * r), np.where(x > 1 - r, 1 - s * (1 - x) ** 2 / (2 * r), s * (x - r / 2)))

    def local(self, land, P):
        """(s, d) beside the road. The lap is followed over the bank's length only and carried on
        straight at both ends, so the frame has no fold on the outside of a corner."""
        Q, s, hw = self.path; A, E = Q[:-1], np.diff(Q, axis=0); L2 = (E * E).sum(1)
        r = P[:, None] - A[None]; t = np.clip((r * E).sum(-1) / L2, 0, 1); d = np.sqrt(((r - E * t[..., None]) ** 2).sum(-1))
        k = d.argmin(1); i = np.arange(len(P)); t = t[i, k]
        sg = np.sign(r[i, k, 0] * E[k, 1] - r[i, k, 1] * E[k, 0])
        return s[k] * (1 - t) + s[k + 1] * t, d[i, k] * sg * self.side - (hw[k] * (1 - t) + hw[k + 1] * t)

    def target(self, land, s, d):
        k = (self.i + np.rint(np.clip(s, -self.len / 2 - self.SPARE, self.len / 2 + self.SPARE) / land.ds).astype(int)) % land.n
        return self.foot[k] + self.rise * self.profile((d - self.toe) / self.depth)

    def __call__(self, land, P, h):
        i = np.flatnonzero(np.hypot(*(P - self.mid).T) < self.len / 2 + 120)
        if not len(i):
            return h
        s, d = self.local(land, P[i]); ok = d > 1; i, s, d = i[ok], s[ok], d[ok]
        q = np.hypot(np.maximum(np.abs(s) - self.len / 2 - self.SPARE, 0), np.maximum(d - self.toe - self.depth - self.CROWN, 0))
        room = allow(q, .25, 4.) + allow(np.maximum(self.toe - d, 0), .27, 1.)
        h[i] = pull(h[i], self.target(land, s, d), room); land.ease[i] = np.maximum(land.ease[i], np.clip(1 - room, 0, 1))
        return h


# ---------------------------------------------------------------- apron and grid
def _blur(H):
    B = np.pad(H, 1, "edge"); B = (B[:-2] + 2 * B[1:-1] + B[2:]) / 4
    return (B[:, :-2] + 2 * B[:, 1:-1] + B[:, 2:]) / 4


def apron_width(land, wmax=13.0):
    """Per sample and side: how far the apron may reach before another part of the road is nearer.
    Following the medial axis covers hairpin insides, tight corners and parallel legs alike."""
    n, q = land.n, land.q; steps = np.concatenate([np.arange(.5, 4, .5), np.arange(4, wmax / .88 + 1, 1.5)])
    W = np.zeros((n, 2)); far = q[::2].astype(np.float32)
    for col, sg in ((0, -1), (1, 1)):
        free = np.ones(n, bool); w = np.zeros(n)
        for x in steps:
            own = land.half + SHOULDER + x; p = (q + land.side * (sg * own)[:, None]).astype(np.float32)
            d = np.sqrt(((p[:, :1] - far[:, 0]) ** 2 + (p[:, 1:] - far[:, 1]) ** 2).min(1))
            free &= own - d < .02 + .004 * x
            w[free] = x
        t = land.t; u = np.roll(t, -1, 0); k = -sg * (t[:, 0] * u[:, 1] - t[:, 1] * u[:, 0]) / land.ds
        k = np.maximum(np.max([np.roll(k, x) for x in range(-3, 4)], 0), 1e-6)   # turning toward this side
        w = np.clip(np.minimum(.88 * w, .8 * (1 / k - land.half - SHOULDER)), .6, wmax)
        w = 99 - rate_limit(99 - w, .9)
        W[:, col] = np.maximum(-_soft_cap(-w, 3), .6)     # smooth, never above the free width
    return W


class Mesh:
    """Adaptive terrain grid. Lattice spacing is CELL/4; leaves are 8, 4, 2 or 1 steps wide."""

    def __init__(self, land, reach, budget=21500):
        """reach[i, side] = distance from the centreline to the apron's outer edge."""
        self.land = land; h = CELL / 4
        k0 = np.floor((land.c0 - land.r1) / CELL).astype(int); k1 = np.ceil((land.c0 + land.r1) / CELL).astype(int)
        self.o = k0 * CELL; self.nc = k1 - k0; self.nc += self.nc % 2; nx, nz = self.nc * 4 + 1; self.h = h
        X, Z = np.meshgrid(self.o[0] + h * np.arange(nx), self.o[1] + h * np.arange(nz), indexing="ij")
        P = np.column_stack([X.ravel(), Z.ravel()]); r = np.hypot(*(P - land.c0).T)
        far = r > land.r1 + CELL
        # Coarse distance first: only lattice points near the road need the full query.
        near = [np.full(len(P), 1e3), np.zeros(len(P), int), np.zeros(len(P)), np.ones(len(P))]
        C = np.column_stack([a.ravel() for a in np.meshgrid(self.o[0] + CELL * (np.arange(self.nc[0]) + .5),
                                                            self.o[1] + CELL * (np.arange(self.nc[1]) + .5), indexing="ij")])
        s = land.q[::6]; dc = np.sqrt(((C[:, None] - s[None]) ** 2).sum(-1)).min(1).reshape(self.nc)
        pick = np.zeros((nx, nz), bool); a, b = np.nonzero(dc < 122)
        for u in range(5):
            for w in range(5):
                pick[a * 4 + u, b * 4 + w] = True
        i = np.flatnonzero(pick.ravel() & ~far)
        for dst, src in zip(near, land.nearest(P[i])):
            dst[i] = src
        H = np.full(len(P), land.ground); keep = np.flatnonzero(~far)
        H[keep] = land.height(P[keep], [x[keep] for x in near])
        # Depth inside the apron outline (positive = covered by apron or ribbon).
        # Round off every crease a little so the grid's triangles and the aprons can follow it alike.
        H = H.reshape(nx, nz); d = near[0]; w = np.clip((d - 9) / 4, 0, 1).reshape(nx, nz) * ~far.reshape(nx, nz); self.round_off = w
        self.flat = np.zeros((nx, nz), bool)         # terraces stay level however tight the vertex budget is
        for f in land.features:
            if isinstance(f, Level):
                w = w * (1 - .85 * f.inside(P)).reshape(nx, nz); self.flat |= f.inside(P, 0.).reshape(nx, nz)
        for _ in range(3):
            H = H + (_blur(H) - H) * w
        H = H.ravel(); j, sg = near[1], near[3]; col = (sg > 0).astype(int)
        spare = reach - land.half[:, None]           # neighbours guard against a changing width
        cov = np.minimum(np.minimum(spare[j, col], spare[(j - 2) % land.n, col]), spare[(j + 3) % land.n, col]) - d
        self.tight = ((spare[j, col] - SHOULDER < 5) & (d < 20)).reshape(nx, nz)   # narrow aprons need the finest cells
        rim = np.clip((land.r1 - r) / 40, .12, 1)    # the last cells end 1 to 7 cm above the ground quad
        H = land.ground + (H - land.ground) * rim
        # Rounded before anything is decided from it: processors differ in the last bits of sin and exp.
        self.true = H.reshape(nx, nz).round(6)
        self.cov = cov.reshape(nx, nz); self.R = r.reshape(nx, nz); self.D = d.reshape(nx, nz)
        self.X, self.Z = X, Z; self.memo = {}; self._sink()
        scale = 1.0
        for _ in range(8):
            self._split(scale); self._leaves()
            if self.used.sum() <= budget:
                break
            scale *= 1.3
        self.scale = scale; self._build()
        self._index()

    def _sink(self):
        """Drawn heights: the land, but sinking under the apron once well inside it."""
        H = self.true - np.clip(self.cov - 2.5, 0, 5) * .10
        self.H = np.maximum(H, np.minimum(self.true, self.land.ground + .02))

    def soften(self, P):
        """Round the land a little more around the points P; the cells stay as they are."""
        g = np.rint((P - self.o) / self.h).astype(int); w = np.zeros_like(self.true); nx, nz = w.shape
        for u in range(-4, 5):
            for v in range(-4, 5):
                f = max(0., 1 - math.hypot(u, v) / 5.) ** .5; a, b = np.clip(g[:, 0] + u, 0, nx - 1), np.clip(g[:, 1] + v, 0, nz - 1)
                np.maximum.at(w, (a, b), f)
        self.true += (_blur(self.true) - self.true) * w * self.round_off
        self.true = self.true.round(6)
        self._sink(); self.verts[:, 1] = self.H[self.at]

    def smooth_height(self, P):
        """The rounded land height, bilinear between lattice points."""
        g = (P - self.o) / self.h; i = np.clip(np.floor(g).astype(int), 0, np.array(self.true.shape) - 2); f = g - i
        a, b = i.T; x, z = f.T; T = self.true
        return (T[a, b] * (1 - x) + T[a + 1, b] * x) * (1 - z) + (T[a, b + 1] * (1 - x) + T[a + 1, b + 1] * x) * z

    def _err(self, H, k):
        """Worst difference between the lattice and cells of k steps drawn as two triangles."""
        nx, nz = H.shape; e = np.zeros(((nx - 1) // k, (nz - 1) // k))
        a, b, c, d = H[:-1:k, :-1:k], H[k::k, :-1:k], H[:-1:k, k::k], H[k::k, k::k]
        for u in range(k + 1):
            for w in range(k + 1):
                x, z = u / k, w / k
                f = (a + x * (b - a) + z * (d - b)) if x >= z else (a + z * (c - a) + x * (d - c))
                e = np.maximum(e, np.abs(H[u:nx - k + u:k, w:nz - k + w:k] - f))
        return e

    def _pool(self, A, k, fn):
        """fn over the (k+1)x(k+1) lattice points of every k-step cell."""
        nx, nz = A.shape
        return fn(np.stack([A[u:nx - k + u:k, w:nz - k + w:k] for u in range(k + 1) for w in range(k + 1)]), 0)

    def _split(self, scale):
        up = lambda A: A.repeat(2, 0).repeat(2, 1)
        any4 = lambda A: A[::2, ::2] | A[1::2, ::2] | A[::2, 1::2] | A[1::2, 1::2]
        dn = {k: self._pool(self.D, k, np.min) for k in (4, 2)}
        cmax = {k: self._pool(self.cov, k, np.max) for k in (4, 2)}
        cmin = {k: self._pool(self.cov, k, np.min) for k in (4, 2)}
        s4 = self._err(self.true, 4) > scale * np.where(dn[4] < 45, .10, np.where(dn[4] < 75, .22, .55))
        s4 |= (cmax[4] > -.5) & (cmin[4] < 2.45)             # the seam band is always fine
        s4 |= self._pool(self.flat, 4, np.max) & (self._err(self.true, 4) > .04)
        s2 = self._err(self.true, 2) > scale * np.where(dn[2] < 45, .075, .30)
        s2 |= self._pool(self.flat, 2, np.max) & (self._err(self.true, 2) > .04)
        seam = (cmax[2] > -.5) & (cmin[2] < 2.4)
        s2 |= seam & ((self._err(self.H, 2) > .03) | self._pool(self.tight, 2, np.max))
        hid = cmin[2] > 2.45
        s2 &= ~hid
        s4 |= any4(s2); s2 &= up(s4)

        def beside(coarse, fine):                            # neighbours differ by at most one level
            n = np.zeros_like(coarse)
            n[1:] |= (fine[1:-1:2, ::2] | fine[1:-1:2, 1::2])[:coarse.shape[0] - 1]
            n[:-1] |= fine[2::2, ::2] | fine[2::2, 1::2]
            n[:, 1:] |= (fine[::2, 1:-1:2] | fine[1::2, 1:-1:2])[:, :coarse.shape[1] - 1]
            n[:, :-1] |= fine[::2, 2::2] | fine[1::2, 2::2]
            return coarse | n

        s4 = beside(s4, s2)
        s8 = self._err(self.true, 8) > .45 * scale           # far from the road, and never at the rim or a terrace
        s8 |= (self._pool(self.D, 8, np.min) < 75) | self._pool(self.flat, 8, np.max) | (self._pool(self.R, 8, np.max) >= self.land.r1 - 2)
        self.s8, self.s4, self.s2 = beside(s8 | any4(s4), s4), s4, s2

    def _leaves(self):
        """Cells to draw, the lattice points they use and which of their edges are split."""
        up = lambda A: A.repeat(2, 0).repeat(2, 1)
        nx, nz = self.H.shape; r1 = self.land.r1 - 2; leaves = []
        cov1 = self._pool(self.cov, 1, np.min)
        for k, sel in ((8, ~self.s8), (4, up(self.s8) & ~self.s4), (2, up(self.s4) & ~self.s2),
                       (1, up(self.s2))):
            inside = self._pool(self.R, k, np.max) < r1
            cov = self._pool(self.cov, k, np.min) if k > 1 else cov1
            a, b = np.nonzero(sel & inside & (cov < 2.45)); leaves.append(np.column_stack([a * k, b * k, np.full(len(a), k)]))
        L = np.vstack(leaves); used = np.zeros((nx, nz), bool)
        a, b, k = L.T
        for u, w in ((0, 0), (1, 0), (0, 1), (1, 1)):
            used[a + u * k, b + w * k] = True
        h = k // 2; big = k > 1
        mids = np.zeros((len(L), 4), bool)                   # split edges: z-, x+, z+, x-
        m = np.flatnonzero(big)
        for e, (u, w) in enumerate(((1, 0), (2, 1), (1, 2), (0, 1))):
            mids[m, e] = used[a[m] + u * h[m], b[m] + w * h[m]]
        fan = mids.any(1); used[a[fan] + h[fan], b[fan] + h[fan]] = True
        self.leaves, self.used, self.mids, self.fan = L, used, mids, fan

    def _build(self):
        """Shared vertices and triangles; cells with split edges fan out from their centre."""
        L, used, mids, fan, H = self.leaves, self.used, self.mids, self.fan, self.H
        vid = np.full(H.shape, -1); g = np.nonzero(used); vid[g] = np.arange(len(g[0])); self.at = g
        self.verts = np.column_stack([self.X[g], H[g], self.Z[g]])
        p = np.flatnonzero(~fan); a0, b0, k0 = L[p].T
        v00, v10, v01, v11 = vid[a0, b0], vid[a0 + k0, b0], vid[a0, b0 + k0], vid[a0 + k0, b0 + k0]
        hm = np.where(k0 > 1, self.true[a0 + k0 // 2, b0 + k0 // 2], 0)
        y = self.verts[:, 1]
        d1, d2 = np.abs((y[v00] + y[v11]) / 2 - hm), np.abs((y[v10] + y[v01]) / 2 - hm)
        flip = np.where(k0 > 1, d2 < d1, np.abs(y[v10] - y[v01]) < np.abs(y[v00] - y[v11]))
        A = np.where(flip[:, None], np.column_stack([v00, v01, v10]), np.column_stack([v00, v01, v11]))
        B = np.where(flip[:, None], np.column_stack([v10, v01, v11]), np.column_stack([v00, v11, v10]))
        tris = [np.stack([A, B], 1).reshape(-1, 3)]; owner = [np.repeat(p, 2)]
        p = np.flatnonzero(fan); a0, b0, k0 = L[p].T; h0 = k0 // 2; c = vid[a0 + h0, b0 + h0]
        ring = ((0, 0), (1, 0), (2, 0), (2, 1), (2, 2), (1, 2), (0, 2), (0, 1))
        r = [vid[a0 + u * h0, b0 + w * h0] for u, w in ring] + [vid[a0, b0]]
        for e in range(4):                                   # clockwise seen from above
            m = mids[p, e]; x, y0, z = r[2 * e], r[2 * e + 1], r[2 * e + 2]
            for sel, lo, hi in ((~m, x, z), (m, x, y0), (m, y0, z)):
                tris.append(np.column_stack([c, hi, lo])[sel]); owner.append(p[sel])
        self.tris = np.vstack(tris); self.owner = np.concatenate(owner)

    def _index(self):
        """Lookup from lattice cell to the triangles of the leaf that covers it."""
        nx, nz = self.H.shape; cell = np.full((nx - 1, nz - 1), -1); a, b, k = self.leaves.T
        for u in range(8):
            for w in range(8):
                m = (u < k) & (w < k); cell[a[m] + u, b[m] + w] = np.flatnonzero(m)
        o = np.argsort(self.owner, kind="stable"); cnt = np.bincount(self.owner, minlength=len(a)); st = np.cumsum(cnt) - cnt
        tab = np.full((len(a), 8), -1)
        for x in range(8):
            m = cnt > x; tab[m, x] = o[st[m] + x]
        self.cell, self.tab = cell, tab

    def sample(self, P):
        """Height of the triangle grid at P (nan where it is open)."""
        P = np.asarray(P, float); g = np.floor((P - self.o) / self.h).astype(int)
        ok = ((g >= 0) & (g < np.array(self.cell.shape))).all(1); lf = np.full(len(P), -1); lf[ok] = self.cell[g[ok, 0], g[ok, 1]]
        out = np.full(len(P), np.nan); bad = np.full(len(P), 1e-6)
        for x in range(8):
            t = np.where(lf >= 0, self.tab[lf, x], -1); i = np.flatnonzero(t >= 0)
            A, B, C = (self.verts[self.tris[t[i], c]] for c in range(3)); p = P[i]
            e1, e2 = B - A, C - A; det = e1[:, 0] * e2[:, 2] - e1[:, 2] * e2[:, 0]
            dx, dz = p[:, 0] - A[:, 0], p[:, 1] - A[:, 2]
            u = (dx * e2[:, 2] - dz * e2[:, 0]) / det; w = (e1[:, 0] * dz - e1[:, 2] * dx) / det
            miss = np.maximum(np.maximum(-u, -w), u + w - 1); m = miss < bad[i]
            k = i[m]; out[k] = (A[:, 1] + u * e1[:, 1] + w * e2[:, 1])[m]; bad[k] = miss[m]
        return out
