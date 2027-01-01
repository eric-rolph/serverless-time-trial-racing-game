#!/usr/bin/env python3
"""How good is a circuit to drive? Measured on the finished road, with the car of the game (numpy only).

  python trackgen/circuit_quality.py assets/tracks/*/track.bin            one line for each circuit
  python trackgen/circuit_quality.py --pick DIR... [--before DIR]         the best of several variants
  python trackgen/circuit_quality.py --pick --sequences-v1 --before DIR DIR...  offline comparison

measure() lays a racing line, drives it with the grip, brakes and power of worker/public/js/car-data.js
and reads off what a circuit designer looks at: the mix of slow, medium and fast corners, places to
pass, rhythm, hills that can be felt, corners worth a name. score() turns that into 0 to 100.
"""
from __future__ import annotations

import argparse
import json
import math
import pathlib
import struct
import sys

import numpy as np

G = 9.81
# Generated with the game tables by tools/car_table.mjs. No boost or DRS.
_car = json.loads(pathlib.Path(__file__).with_name("ar01-dry.json").read_text(encoding="utf-8"))
KERNEL, STEP, VMAX = _car["kernel"], _car["step"], _car["vmax"]
ACCEL, BRAKE, LATERAL = (tuple(_car[key]) for key in ("accel", "brake", "lateral"))
# How much of the car's grip and brakes a quick lap uses. Set so that the lap comes out as long as the quickest clean
# lap anything has driven in the game: the guide's controller pushed until it slides off, on 15 circuits, which is 4 %
# quicker than the lap the rivals' levels are measured against. A model of the limit alone would be 11 % quicker still.
DRIVER = .70
SLOW, FAST = 95., 147.                         # km/h: corners taken below the first are slow, above the second fast
_V = np.arange(0, 86, .5)
_A, _B, _Y = (np.interp(_V, np.arange(len(t)) * STEP, t) for t in (ACCEL, BRAKE, LATERAL))
_AL, _BL, _YL = _A.tolist(), (_B * DRIVER).tolist(), (_Y * DRIVER).tolist()


# ---------------------------------------------------------------- the line and the lap
def racing_line(q, side, room, norm=4., late=.8):
    """Offsets along `side` of a quick line inside +/- room. q is closed and evenly spaced. The first round
    looks for the least bending in the mean of squares, a quadratic problem with limits, solved by splitting.
    That line turns in too early and winds the corner tighter and tighter, which no driver does: the next
    rounds weigh each place by its bending, towards the least mean of its `norm`-th power. On finished
    circuits the car of the game laps 4 % quicker that way, and corners come out as even as on driven laps.
    `late` makes bending dearer behind an apex than before it: turn in later, open the exit. It costs a tenth
    of a per cent in this model, and one corner in three opens, as on laps of real circuits, not one in five."""
    n = len(q); i = np.arange(n); cols = ((i - 1) % n, i, (i + 1) % n); a, _, b = cols
    bend = q[a] - 2 * q + q[b]; parts = (side[a], -2 * side, side[b]); step = float(np.hypot(*(q[b] - q).T).mean())
    rho = 2e-3; z = np.zeros(n); w = np.ones(n)
    for turn in range(5 if norm > 2 else 1):
        if turn:
            k = np.abs(soft(bending(q + side * z[:, None], step), 5)); w = (np.maximum(k, .0025) / .01) ** (norm - 2)
            m = max(1, int(40 / step)); s = soft(k, 2 * m + 1); s, ahead = np.roll(s, m), np.roll(s, -m)
            w = w * np.exp(late * (s - ahead) / np.maximum(s + ahead, .002))
        K = rho * np.eye(n); g = np.zeros(n)
        for x, u in zip(cols, parts):
            g[x] += w * (u * bend).sum(1)
            for y, v in zip(cols, parts):
                K[x, y] += w * (u * v).sum(1)
        K = np.linalg.inv(K); y = z.copy(); u = np.zeros(n)
        for _ in range(140):
            x = 1.7 * (K @ (rho * (y - u) - g)) - .7 * y; y = np.clip(x + u, -room, room); u += x - y
        z = (z + y) / 2 if turn > 1 else y
    return z


def bending(p, ds=None):
    """Signed curvature of a closed polyline (positive: heading increases)."""
    d = np.roll(p, -1, 0) - p; h = np.arctan2(d[:, 1], d[:, 0]); L = np.hypot(*d.T)
    return ((h - np.roll(h, 1) + math.pi) % (2 * math.pi) - math.pi) / ((L + np.roll(L, 1)) / 2)


def drive(k, slope, dip, step):
    """Speeds of one flying lap. k: curvature of the line, slope: climb per metre, dip: vertical
    curvature (positive in a hollow, where the tyres carry more), step: metres to the next sample."""
    n = len(k); k = np.abs(k); lo, hi = np.full(n, 4.), np.full(n, VMAX); grip = np.array(_YL)
    for _ in range(10):
        v = (lo + hi) / 2; ok = grip[(v * 2).astype(int)] + DRIVER * 1.2 * dip * v * v > k * v * v; lo, hi = np.where(ok, v, lo), np.where(ok, hi, v)
    top = lo; z = int(np.argmin(lo)); v = lo.tolist(); k = k.tolist(); up = (G * slope).tolist(); dip = dip.tolist(); step = step.tolist()
    for m in range(z, z + 2 * n):                                # out of every corner
        i, j = m % n, (m + 1) % n; x = v[i]; y = _YL[int(x * 2)] + DRIVER * 1.2 * dip[i] * x * x
        used = min(1., k[i] * x * x / max(y, .5)); w = _AL[int(x * 2)]
        w = min(w, 11. * math.sqrt(1 - used * used)) if used < 1 else 0.
        x = math.sqrt(max(16., x * x + 2 * step[i] * (w - up[i])))
        if x < v[j]:
            v[j] = x
    free = v[:]
    for m in range(z + 2 * n, z, -1):                            # and back from every braking point
        i, j = (m - 1) % n, m % n; x = v[j]; y = _YL[int(x * 2)] + DRIVER * 1.2 * dip[i] * x * x
        used = min(1., k[i] * x * x / max(y, .5)); w = _BL[int(x * 2)] * math.sqrt(1 - used * used) if used < 1 else 0.
        x = math.sqrt(x * x + 2 * step[i] * (w + up[i]))
        if x < v[i]:
            v[i] = x
    return np.array(v), np.array(free), top


def runs(f):
    """Circular runs of True as (start, length)."""
    n = len(f)
    if f.all() or not f.any():
        return []
    z = int(np.argmin(f)); e = np.diff(np.concatenate([[0], np.roll(f, -z).astype(int), [0]]))
    return [((int(a) + z) % n, int(b - a)) for a, b in zip(np.flatnonzero(e == 1), np.flatnonzero(e == -1))]


def soft(a, w):
    """Circular moving average over an odd number of samples."""
    n = len(a); c = np.cumsum(np.concatenate([[0.], a, a, a])); h = w // 2; i = np.arange(n, 2 * n)
    return (c[i + h + 1] - c[i - h]) / (2 * h + 1)


# ---------------------------------------------------------------- what the driver meets
def measure(xz, y, width, corners):
    """Everything score() needs. corners: dicts with i0, i1, dir, type, deg, r (samples of xz). Works on
    every second sample."""
    n0 = len(xz); n = n0 // 2 * 2; q, z, w = xz[:n:2], soft(np.asarray(y, float), 5)[:n:2], np.asarray(width)[:n:2]
    t = np.roll(q, -1, 0) - np.roll(q, 1, 0); t /= np.hypot(*t.T)[:, None]; side = np.column_stack([t[:, 1], -t[:, 0]])
    off = racing_line(q, side, w / 2 - 1.3); p = q + side * off[:, None]
    ds = np.hypot(*(np.roll(p, -1, 0) - p).T); step = np.hypot(*(np.roll(q, -1, 0) - q).T)
    m = read(soft(bending(p), 3), soft(bending(q), 3), z, w, ds, step, corners, n0); m["trace"].update(line=p, q=q)
    return m


def read(k, road, z, w, ds, step, corners=(), n0=0):
    """What a lap along one line is like. k: curvature of the driven line, road: of the middle of the road,
    z: height, w: width, ds: metres to the next point of the line, step: of the road. A lap of which only
    the driven line is known (a real one) is read the same way, with `road` = k and without corners."""
    n = len(k); slope = (np.roll(z, -1) - z) / step; dip = soft((slope - np.roll(slope, 1)) / step, 3)
    v, free, top = drive(k, slope, dip, ds); kmh = 3.6; L = float(step.sum()); mean = float(step.mean())
    lap = float((ds / v).sum()); acc = (np.roll(v, -1) ** 2 - v ** 2) / (2 * ds); clock = np.concatenate([[0.], np.cumsum(ds / v)])
    braking = acc < -3.; flat = ~braking & (acc > .55 * np.interp(v, _V, _A) - G * slope - .3) | (v > VMAX - 2.5)
    # corners: how fast, and does anyone lift for them?
    cs = []
    for c in corners:
        a = c["i0"] // 2; m = max(2, ((c["i1"] - c["i0"]) % n0) // 2); j = (a + np.arange(m + 1)) % n; low = float(v[j].min())
        before = (a - np.arange(1, int(110 / mean))) % n
        lift = float(max(v[before].max(), v[j[0]])) - low
        cs.append(dict(v=low * kmh, drop=lift * kmh, dir=c["dir"], deg=c["deg"], r=c["r"], type=c["type"], at=int(j[int(np.argmin(v[j]))]),
                       flat=bool(flat[j].mean() > .85), s=float(m * mean), g=float((k[j] * v[j] ** 2).__abs__().max() / G)))
    # braking zones, with the run before them
    zones = []
    for a, m in runs(braking):
        v0, v1 = float(v[a]), float(v[(a + m) % n]); run, i = 0, (a - 1) % n
        while run < n and abs(k[i]) * v[i] ** 2 < 11. and not braking[i]:
            run += 1; i = (i - 1) % n
        j = (a + np.arange(m)) % n; end = (a + m) % n
        if (v0 - v1) * kmh > 40:
            zones.append(dict(v0=v0 * kmh, v1=v1 * kmh, run=run * mean, at=a, len=m, climb=float(slope[j].mean()), width=float(w[end]), t=float(clock[end])))
    passing = [x for x in zones if x["v0"] - x["v1"] > 95 and x["run"] > 230 and x["v0"] > 210]
    # a pass and an answer: two such stops in a row, 5 to 13 s from the end of one to the end of the next
    order = sorted(passing, key=lambda x: x["at"])
    pairs = sum(5. <= (b["t"] - a["t"]) % lap <= 13. for a, b in zip(order, order[1:] + order[:1])) if len(order) > 1 else 0
    # hills: what the eye loses behind a crest, what the car feels in a hollow
    hidden = unseen(z, mean); blind, hollows, press = surprises(hidden, dip, v, mean)
    long = int(100 / mean); g100 = soft(slope, long | 1)
    uphill = [x for x in zones if x["climb"] > .035 and x["v0"] - x["v1"] > 60]; downhill = [x for x in zones if x["climb"] < -.035 and x["v0"] - x["v1"] > 60]
    sh = lap_shape(v, k, slope, mean); sc = sh["cs"]
    for c in sc:
        c["i"] = int(round(c["s"] / mean)) % n
    fast_drop = [c for c in sc if c["deg"] > 20 and slope[(c["i"] + np.arange(-6, 7)) % n].mean() < -.035]
    # rhythm: neighbours that ask for something different
    order = [c for c in sc if c["deg"] > 20 or c["drop"] > 25]
    kind = ["slow" if c["v"] < SLOW else "medium" if c["v"] < FAST else "fast" for c in order]
    change = float(np.mean([abs(order[i]["v"] - order[i - 1]["v"]) for i in range(len(order))])) if order else 0.
    same = max([m for x in ("slow", "medium", "fast") for _, m in runs(np.array([y == x for y in kind]))] or [len(kind)])
    straight = max((m * mean for _, m in runs(np.abs(road) < 1 / 700.)), default=0.)
    dull = max((m * mean for _, m in runs(flat & (np.abs(k) < 1 / 900.) & (np.abs(slope - soft(slope, 9)) < .004))), default=0.)
    return dict(length=L, lap=lap, mean=L / lap * kmh, top=float(v.max()) * kmh, slowest=float(v.min()) * kmh, full=float((flat * ds / v).sum() / lap),
                brake=float((braking * ds / v).sum() / lap), corners=cs, slow=kind.count("slow"), medium=kind.count("medium"), fast=kind.count("fast"),
                kinks=len(sc) - len(order), zones=zones, passing=passing, pairs=int(pairs), straight=straight, dull=dull, change=change, same=same, relief=float(np.ptp(z)),
                climb=float(np.maximum(np.diff(np.append(z, z[0])), 0).sum()), steepest=float(np.abs(g100).max()), up=float(g100.max()), down=float(-g100.min()),
                blind=len(blind), hollows=len(hollows), press=float(press.max()), light=float(press.min()), uphill=len(uphill), downhill=len(downhill),
                falling=len(fast_drop), swings=swings(slope, mean) / L * 1000, waves=waves(z) / L * 1000, shape1=one_shape(z), g=float(max((c["g"] for c in sc), default=0)), flips=sh["flip"],
                wide=float(w.max() - w.min()), loaded=[c for c in sc if c["len"] > 110 and c["g"] > 1.7 and c["deg"] > 80 and c["v"] > 110], shape=sh,
                trace=dict(hidden=hidden, press=press, v=v, z=z, k=k, slope=slope, mean=mean, blind=blind, hollows=hollows, braking=braking, flat=flat, clock=clock))


def unseen(z, step):
    """Metres of the next 170 m of road that a driver's eye does not see over a crest, from every sample."""
    n = len(z)
    if np.ptp(z) < .5:
        return np.zeros(n)
    s = np.arange(1, int(170 / step)); a = (z[(np.arange(n)[:, None] + s) % n] - z[:, None] - 1.05) / (s * step)
    lost = a + .25 / (s * step) < np.maximum.accumulate(a, 1) - 1e-9
    return lost[:, int(35 / step):].sum(1) * step


def surprises(hidden, dip, v, step):
    """Blind places and hollows of a lap as (start, length), and the extra load in g from the road's shape."""
    press = dip * v * v / G
    return ([r for r in runs((hidden > 45) & (v > 24)) if r[1] * step > 12], [r for r in runs(press > .24) if r[1] * step > 14], press)


def swings(slope, step):
    """Changes of slope that a driver feels: how often the grade over 60 m turns round after 2 % or more."""
    return _swings(soft(slope, int(60 / step) | 1), .02)


def one_shape(z):
    """How much of the height of a lap is one large shape: the share of its two longest waves. Well-known
    circuits have 0.61 to 0.95, 0.89 in the middle: one hillside, valley or ridge with small things on top."""
    f = np.abs(np.fft.rfft(z - z.mean())[1:]) ** 2
    return float(f[:2].sum() / max(f.sum(), 1e-9))


def waves(z):
    """How often the road goes from climbing to falling and back by 3 m or more: the small ups and downs on the
    large shape. Laps of real circuits have 0.6 to 1.6 of these per km, 1.0 in the middle."""
    return _swings(z, 3.)


def blind_stops(m):
    """How many of the first two heavy stops of a lap begin where a crest hides the road. A field that brakes there on
    the first lap, side by side, runs into itself."""
    T = m["trace"]; n = len(T["v"]); near = int(20 / T["mean"]); hidden = np.zeros(n, bool)
    for a, k in T["blind"]:
        hidden[(a + np.arange(k)) % n] = True
    stops = sorted((x for x in m["zones"] if x["v0"] - x["v1"] > 95), key=lambda x: x["at"])[:2]
    return sum(bool(hidden[(x["at"] + np.arange(-near, x["len"])) % n].any()) for x in stops)


def _swings(g, least):
    """How often a circular profile turns round after moving by `least` or more."""
    n = len(g); z = int(np.argmin(g)); lo = hi = float(g[z]); way = 0; count = 0
    for x in np.roll(g, -z).tolist() + [float(g[z])]:
        if way >= 0 and x < hi - least:
            count += way > 0; way = -1; lo = x
        elif way <= 0 and x > lo + least:
            count += way < 0; way = 1; hi = x
        hi = max(hi, x) if way > 0 else hi; lo = min(lo, x) if way < 0 else lo
    return count


def lap_shape(v, k, slope, step, grid=2.):
    """The lap as corners, straights and stops, read off the driven line on a 2 m grid: speed in m/s,
    signed curvature of the line, climb per metre, at `step` metres. The laps of fourteen well-known real
    circuits were read the same way; TARGETS holds what their families have in common. A corner is a run
    that bends one way more tightly than 500 m and turns 9 degrees or more."""
    L = len(v) * step; g = np.arange(0, L - 1, grid); s = np.arange(len(v) + 1) * step
    v, k, slope = (np.interp(g, s, np.append(x, x[0])) for x in (v, k, slope)); n = len(v)
    sm = lambda x, m: soft(x, 2 * max(1, int(m / grid / 2)) + 1)
    k = sm(k, 14); slope = sm(slope, 20); t = grid / v; lap = float(t.sum()); clock = np.concatenate([[0.], np.cumsum(t)])
    lat = k * v * v / G; acc = sm((np.roll(v, -1) ** 2 - np.roll(v, 1) ** 2) / (4 * grid), 10) / G; cs = []
    for sg in (1, -1):
        for a, m in runs(sg * k > 1 / 500.):
            j = (a + np.arange(m)) % n; kk = np.abs(k[j]); deg = float(np.degrees(kk.sum() * grid))
            if deg < 9:
                continue
            i = int(j[np.argmin(v[j])]); pk = float(kk.max()); half = m // 2
            # apexes: peaks of the bending with a real unwinding between them
            top = [x for x in range(4, m - 4) if kk[x] == kk[x - 4:x + 5].max() and kk[x] > .45 * pk]
            peaks = 1 + sum(any(kk[x:y].min() < .72 * min(kk[x], kk[y]) for y in top if y >= x + 6) for x in top)
            before = (a - np.arange(1, int(130 / grid))) % n
            cs.append(dict(a=a, m=m, s=float(i * grid), dir=sg, deg=deg, len=m * grid, t=float(t[j].sum()), v=float(v[j].min() * 3.6), r=1 / pk,
                           even=float(kk.mean() / pk), peaks=peaks, drop=float(max(v[before].max(), v[a]) - v[j].min()) * 3.6,
                           slope=float(slope[(i + np.arange(-8, 9)) % n].mean()), g=float(np.abs(lat[j]).max()),
                           tight=float(kk[:half].mean() / max(1e-6, kk[half:].mean())), at=float(clock[i])))
    cs.sort(key=lambda c: c["a"]); gaps = []; N = len(cs)
    for c, b in zip(cs, cs[1:] + cs[:1]):
        gap = (b["a"] - c["a"] - c["m"]) % n; c["gap"] = float(t[(c["a"] + c["m"] + np.arange(gap)) % n].sum()) if gap < .9 * n else 0.; gaps.append(c["gap"])
    linked = np.array([x < 1. for x in gaps]); stops = 0; brakes = 0
    for a, m in runs(acc < -.55):
        j = (a + np.arange(m)) % n; d = float(v[j].max() - v[j].min()) * 3.6; brakes += d >= 30; stops += d > 130
    st = sorted((m * grid for _, m in runs(np.abs(k) < 1 / 900.)), reverse=True) + [0., 0., 0.]
    X = np.array([[c["v"] / 60, math.log(c["deg"] / 20), c["tight"], c["slope"] / .04, c["t"] / 2.] for c in cs]).reshape(N, 5)
    D = np.sqrt(((X[:, None] - X[None]) ** 2).sum(-1)) + 9 * np.eye(N); big = [c for c in cs if c["deg"] > 25]
    q = lambda key, p: float(np.percentile([c[key] for c in cs], p)) if cs else 0.
    return dict(L=L, lap=lap, n=N, per_km=N / L * 1000, turn_km=sum(c["deg"] for c in cs) / L * 1000, v10=q("v", 10), v50=q("v", 50), v90=q("v", 90),
                deg50=q("deg", 50), t50=q("t", 50), t90=q("t", 90), even=float(np.mean([c["even"] for c in big])) if big else 0.,
                multi=sum(c["peaks"] > 1 for c in big) / max(1, len(big)), linked=float(linked.mean()) if N else 0.,
                chain=max([m for _, m in runs(linked)] or [N - 1 if N and linked.all() else 0]) + 1, flip=float(np.mean([c["dir"] != b["dir"] for c, b in zip(cs, cs[1:] + cs[:1])])) if N else 0.,
                stops=int(stops), brakes=int(brakes), fastcor=sum(c["v"] > 170 and c["g"] > 1.9 for c in cs), straight=st[0], st2=st[1], st3=st[2],
                busy=float(t[(np.abs(lat) > 1.) | (acc < -.4)].sum() / lap), rest=float(max([t[(a + np.arange(m)) % n].sum() for a, m in runs((np.abs(lat) < .7) & (acc > -.3))] or [0.])),
                rests=sum(t[(a + np.arange(m)) % n].sum() >= 4. for a, m in runs((np.abs(lat) < .7) & (acc > -.3))),
                alone=float(np.median(D.min(1))) if N > 1 else 0., cs=cs)


# ---------------------------------------------------------------- a verdict
# What each kind of circuit should come out as. Each character has a family of real circuits; their laps
# were read by lap_shape() with the car of the game on the line that was really driven, and these ranges
# hold what the family has in common (averages only: no lap, no outline and no telemetry is kept here).
#   mean: km/h of a good lap.  mix: slow, medium and fast corners.  passing: places to pass.
#   relief: metres of height.  steep: steepest 100 m.  straight: metres of the longest one, st2 and st3: the
#   least the second and third longest should have (line bending under 1/900 per metre).
#   turn: degrees turned per km.  per_km: corners per km.  fast: corners above 170 km/h with 1.9 g.
#   linked: share of corners that follow within a second.  pair: a pass and an answer belongs to it.
TARGETS = {
    "power": dict(mean=(186, 222), mix=((1, 4), (3, 6), (3, 6)), passing=3.0, relief=22, steep=.065, straight=(700, 1250), st2=450, st3=240,
                  turn=(140, 225), per_km=(1.8, 2.6), fast=(2, 9), linked=(.20, .50), pair=True),
    "technical": dict(mean=(158, 196), mix=((3, 5), (5, 8), (1, 4)), passing=2.0, relief=28, steep=.085, straight=(450, 800), st2=250, st3=180,
                      turn=(200, 330), per_km=(2.6, 3.4), fast=(1, 5), linked=(.30, .58), pair=False),
    "flowing": dict(mean=(184, 214), mix=((1, 4), (3, 6), (4, 9)), passing=2.0, relief=32, steep=.085, straight=(550, 900), st2=420, st3=160,
                    turn=(215, 300), per_km=(2.3, 3.1), fast=(4, 10), linked=(.40, .62), pair=False),
    "stadium": dict(mean=(170, 203), mix=((3, 6), (3, 8), (2, 5)), passing=2.8, relief=15, steep=.040, straight=(650, 1250), st2=300, st3=240,
                    turn=(235, 295), per_km=(2.1, 2.9), fast=(1, 5), linked=(.28, .64), pair=True),
    "mountain": dict(mean=(170, 205), mix=((2, 5), (3, 6), (1, 5)), passing=2.0, relief=40, steep=.105, straight=(450, 750), st2=380, st3=180,
                     turn=(185, 330), per_km=(1.8, 2.8), fast=(1, 5), linked=(.15, .55), pair=False),
    "street": dict(mean=(150, 188), mix=((3, 6), (5, 9), (0, 3)), passing=2.8, relief=7, steep=.018, straight=(480, 1000), st2=300, st3=250,
                   turn=(225, 325), per_km=(2.9, 3.7), fast=(0, 3), linked=(.40, .62), pair=False),
}
# Shares of the score. Straights, turning, corners and variety, which the old laps lacked, are half of it.
WEIGHTS = dict(pace=5, mix=7, passing=12, rhythm=6, variety=14, memory=5, hills=14, flow=4, straights=17, turning=10, corners=12)


def _near(x, lo, hi, soft):
    """1 inside lo..hi, falling to 0 at `soft` outside it."""
    return max(0., 1 - max(0., lo - x, x - hi) / soft)


def remarkable(m):
    """The kinds of corner on this lap that people would talk about, read off the driven line."""
    cs = m["shape"]["cs"]; got = set(); n = len(cs); T = m["trace"]; N = len(T["v"])
    for i, c in enumerate(cs):
        b = cs[(i + 1) % n]; a = cs[i - 1]; turn = c["dir"] != b["dir"] and c["gap"] < 1.
        if c["deg"] > 128 and c["v"] < 80:
            got.add("hairpin")
        if c["deg"] > 85 and c["len"] > 170 and c["v"] > 100:
            got.add("long corner")
        if c["deg"] > 95 and c["len"] > 110 and (c["peaks"] > 1 or not .62 < c["tight"] < 1.6):
            got.add("changing radius")
        if turn and a["dir"] != c["dir"] and a["gap"] < 1. and min(a["v"], b["v"], c["v"]) > 105:
            got.add("fast esses")
        if turn and max(c["v"], b["v"]) < 105 and max(c["deg"], b["deg"]) < 100 and c["drop"] > 60:
            got.add("chicane")
        if c["v"] > 170 and c["deg"] > 32 and c["g"] > 1.85:
            got.add("flat or not")
        if abs(c["slope"]) > .07 and c["deg"] > 40 and c["v"] < 118:
            got.add("corner on a steep hill")
    for a, _ in T["blind"]:
        for c in cs:                                             # the road turns where nobody can see it
            if c["deg"] > 25 and 0 <= (c["i"] - a) % N * T["mean"] < 130:
                got.add("blind corner")
    if m["press"] > .42:
        got.add("compression")
    return got


def principles(m):
    """Which principles of well-loved circuits this lap really has (docs/GREAT-TRACKS.md): the plan's
    and, when the lap has heights, the land's."""
    sh = m["shape"]; cs = sh["cs"]; n = len(cs); got = set(); T = m["trace"]; N = len(T["v"])
    for i, c in enumerate(cs):
        chain = [c]
        while len(chain) < n and chain[-1]["gap"] < 1. and cs[(i + len(chain)) % n]["dir"] != chain[-1]["dir"]:
            chain.append(cs[(i + len(chain)) % n])
        r = [x["r"] for x in chain]                             # linked fast bends, and no slalom: the radii change
        if len(chain) >= 3 and min(x["v"] for x in chain) > 105 and max(r) > 1.25 * min(r):
            got.add("rhythm")
        if 280 <= c["len"] <= 680 and c["v"] > 156 and c["g"] > 1.7 and c["deg"] > 75:
            got.add("great")
    if m["pairs"]:
        got.add("answer")
    if cs:                                                      # the corner before the longest straight can be got wrong
        c = max(cs, key=lambda c: c["gap"])
        if c["deg"] > 45 and c["v"] < 180 and (c["tight"] > 1.25 or c["slope"] > .03):
            got.add("decider")
    if m["press"] > .38 and m["up"] > .04:
        got.add("compression")
    if any(c["deg"] > 25 and 0 <= (c["i"] - a) % N * T["mean"] < 130 for a, _ in T["blind"] for c in cs):
        got.add("crest")
    if m["downhill"]:
        got.add("falling")
    if m["uphill"]:
        got.add("uphill")
    if m["down"] > .075 and m["blind"]:
        got.add("plunge")
    return got


def signature_held(m, mark, at):
    """Is the hill made for the seed's signature, `at` metres from the line, the strongest of its kind on the
    lap? Otherwise the lap is known for something else."""
    T = m["trace"]; step = T["mean"]; n = len(T["v"]); L = n * step
    away = lambda i, reach: abs((i * step - at + L / 2) % L - L / 2) <= reach
    if mark in ("uphill", "falling"):
        sign = 1 if mark == "uphill" else -1; stops = [x for x in m["zones"] if x["v0"] - x["v1"] > 60 and sign * x["climb"] > .035]
        top = max(stops, key=lambda x: sign * x["climb"], default=None)
        return top is not None and away(top["at"] + top["len"] / 2, 160)
    if mark == "plunge":
        g = soft(T["slope"], int(150 / step) | 1); i = int(np.argmin(g)); return g[i] < -.05 and away(i, 260)
    if mark == "compression":
        i = int(np.argmax(T["press"])); return T["press"][i] > .34 and away(i, 200)
    if mark == "crest":
        top = max(T["blind"], key=lambda r: T["hidden"][(r[0] + np.arange(r[1])) % n].max(), default=None)
        return top is not None and away(top[0] + top[1] / 2, 170)
    return False


def score(m, character, hills=True):
    """0 to 100, and the parts it is made of (each 0 to 1)."""
    T = TARGETS[character]; mix = (m["slow"], m["medium"], m["fast"]); zones = sorted(m["passing"], key=lambda x: x["v1"] - x["v0"]); sh = m["shape"]
    worth = [min(1., (x["v0"] - x["v1"]) / 200) * min(1., .4 + x["run"] / 700) * min(1.1, .55 + x["width"] / 28) for x in zones]
    part = dict(
        pace=_near(m["mean"], *T["mean"], 30),
        mix=.75 * float(np.mean([_near(x, lo, hi, 3) for x, (lo, hi) in zip(mix, T["mix"])])) + .25 * _near(sh["fastcor"], *T["fast"], 3),
        passing=min(1., (sum(worth) + .5 * (T["pair"] and m["pairs"] > 0)) / (T["passing"] * .8)) * (1. if len(zones) > 1 else .6),
        rhythm=.35 * min(1., m["change"] / 53) + .20 * _near(m["same"], 0, 4, 3) + .20 * _near(sh["flip"], .45, .82, .15) + .25 * _near(sh["linked"], *T["linked"], .18),
        # how much the corners of the lap differ in speed, angle, shape, slope and length
        variety=_near(sh["alone"], 1.15 if hills else .95, 9, .6),
        memory=min(1., len(remarkable(m) - ({"blind corner", "compression", "corner on a steep hill"} if not hills else set())) / (4 if hills else 3)),
        flow=.4 * _near(m["full"], .43, .71, .12) + .3 * _near(m["brake"], .15, .29, .08) + .3 * _near(sh["rests"], 2, 9, 2),
        # two or three real straights, and somewhere to breathe
        straights=.50 * _near(sh["st2"], T["st2"], 1e9, .75 * T["st2"]) + .20 * _near(sh["st3"], T["st3"], 1e9, .8 * T["st3"]) + .30 * _near(sh["straight"], *T["straight"], 300),
        # how much the lap turns, with how many corners, over what distance
        turning=.5 * _near(sh["turn_km"], *T["turn"], 70) + .3 * _near(sh["per_km"], *T["per_km"], .8) + .2 * _near(m["length"], 3900, 7000, 900),
        # corners that are over in four seconds, that keep one radius, that are not taken at a crawl
        corners=.35 * _near(sh["t50"], 0, 4.0, 1.4) + .35 * _near(sh["even"], .58, 1, .09) + .15 * _near(sh["v10"], 67, 999, 17) + .15 * _near(sh["t90"], 0, 7.7, 2.9))
    w = dict(WEIGHTS)
    if hills:
        # One large shape with a few small things on top, as real circuits have it. A lap that rolls over
        # hill after hill has every kind of surprise and none that anybody remembers.
        street = character == "street"
        part["hills"] = (.18 * min(1., m["relief"] / T["relief"]) + .16 * min(1., max(m["up"], m["down"]) / T["steep"]) + .06 * min(1., m["press"] / .38)
                         + .14 * min(1., (m["uphill"] > 0) + (m["falling"] > 0) + (m["downhill"] > 0) + street) + .20 * _near(m["shape1"], .78, 1, .4)
                         + .05 * _near(m["swings"], 0 if street else 1., 3.2, 1.2) + .05 * _near(m["waves"], 0 if street else .8, 2., .8) + .16 * _near(m["blind"], 0, 3, 2) / (1 + .1 * max(0, m["hollows"] - 4)))
    else:
        w.pop("hills")
    return 100 * sum(w[k] * part[k] for k in w) / sum(w.values()), part


# ---------------------------------------------------------------- files
def read_bin(path):
    """Centreline, heights, widths and the circuit's own data from a track.bin."""
    b = pathlib.Path(path).read_bytes(); ver, nc = struct.unpack_from("<HH", b, 4); s, v, t = struct.unpack_from("<III", b, 16)
    a = np.frombuffer(b, "<f4", 10 * s, 28).reshape(s, 10).astype(float); at = 28 + 40 * s + 4 * nc + 12 * v + 12 * t + 12; ext = None
    if ver >= 2:
        at += 4 + 36 * struct.unpack_from("<I", b, at)[0]
        if len(b) > at + 8 and struct.unpack_from("<I", b, at)[0] == 0x31585254:
            ext = json.loads(b[at + 8:at + 8 + struct.unpack_from("<I", b, at + 4)[0]])
    return a[:, [0, 2]], a[:, 1], a[:, 9], ext


def judge(path):
    """A finished track.bin: (measurements, points, parts, the circuit's own data)."""
    xz, y, w, ext = read_bin(path); ext = ext or {}; m = measure(xz, y, w, ext.get("corners", []))
    points, parts = score(m, ext["character"]) if ext.get("character") in TARGETS else (0., {})
    return m, points, parts, ext


# ---------------------------------------------------------------- the best of several variants
def outline(xz, m=256):
    n = len(xz); at = np.arange(m) * n / m; z = sum(f * np.interp(at, np.arange(n + 1), np.append(xz[:, k], xz[0, k])) for k, f in ((0, 1), (1, 1j)))
    z = z - z.mean()
    return z / np.linalg.norm(z)


def likeness(a, b):
    """0: the same outline when turned, scaled, mirrored or driven the other way. 1: nothing in common."""
    best = max(float(np.abs(np.fft.ifft(np.fft.fft(a) * np.conj(np.fft.fft(x)))).max()) for x in (b, b.conj(), b[::-1], b.conj()[::-1]))
    return math.sqrt(max(0., 1 - best * best))


def braking_pairs(m):
    """Heavy stops and their next substantial turn, with a timed section of the flying lap."""
    corners = [c for c in m["corners"] if c["deg"] >= 30 and not (c["flat"] and c["type"] == "bend")]
    if len(corners) < 3:
        return []
    t = m["trace"]
    step, v = t["mean"], t["v"]
    n = len(v)
    clock = np.r_[0., np.cumsum(step / v)]
    # Compare speed, signed line curvature and grade on similar scales.
    # atan compresses very tight radii. These are design scales, not telemetry.
    signals = [v / 10, np.arctan(50 * t["k"]) / .55, t["slope"] / .10]

    def band(speed):
        return 0 if speed < SLOW else 1 if speed < FAST else 2

    pairs = {}
    for zone in m["zones"]:
        loss = zone["v0"] - zone["v1"]
        if loss < 85:
            continue
        # A single stop can span several nominal bends. Associate its end
        # with the nearest speed minimum, including across the timing line.
        end = (zone["at"] + zone["len"]) % n
        distance = [abs((c["at"] - end + n // 2) % n - n // 2) for c in corners]
        i = distance.index(min(distance))
        if distance[i] * step > 60 or i in pairs:
            continue
        a, b = corners[i], corners[(i + 1) % len(corners)]
        gap = float((clock[b["at"]] - clock[a["at"]]) % clock[-1])
        if gap <= 0:
            continue
        kind = (a["dir"], b["dir"], band(zone["v1"]), band(b["v"]), loss >= 150)
        at = (clock[end] + np.linspace(-2., 5., 29)) % clock[-1]
        trace = np.array([np.interp(at, clock, np.r_[x, x[0]]) for x in signals])
        pairs[i] = (kind, gap, trace)
    return list(pairs.values())


def repetition(pairs, previous):
    """Return the fraction of repeated pairs and the similarity of the timed approaches and exits."""
    if not pairs or not previous:
        return 0., 0.
    repeated = sum(any(kind == other and min(gap, dt) >= .75 * max(gap, dt) for other, dt, _ in previous)
                   for kind, gap, _ in pairs)
    history = np.array([trace for _, _, trace in previous])
    nearest = [math.exp(-float(np.square(history - trace).mean(axis=(1, 2)).min())) for _, _, trace in pairs]
    return repeated / len(pairs), .6 * float(np.mean(nearest)) + .4 * max(nearest)


def credit_variety(rows):
    """Opt-in tie-break. Keep the incumbent's passing opportunities and stay within two quality points."""
    if not rows:
        return
    best = max(rows, key=lambda r: r["total"])
    for row in rows:
        credit = 0.
        if (min(best["pairs"], row["pairs"]) >= 2 and row["points"] >= best["points"] - 2
                and (best["similar"] or not row["similar"])
                and row["passing"] >= best["passing"] and row["traceMatch"] < best["traceMatch"]):
            credit = round(min(3., 18 * max(0., best["repetition"] - row["repetition"])), 2)
        row["sequenceCredit"] = credit
        row["total"] = round(row["total"] + credit, 2)


def pick(folders, before, *, sequences=False):
    """Ranks finished variants, best first: points for the lap, less for a map or a country that the last
    circuits already had. before: track.bin files of earlier circuits, newest first."""
    old, previous = [], []
    for f in before:
        try:
            xz, y, width, ext = read_bin(f)
            old.append((outline(xz), (ext or {}).get("biome")))
            if sequences and len(old) <= 6 and ext and ext.get("corners"):
                previous.extend(braking_pairs(measure(xz, y, width, ext["corners"])))
        except (OSError, ValueError, KeyError, IndexError, TypeError, struct.error) as error:  # historical file
            print(f"skipped {f}: {error}", file=sys.stderr)
    rows = []
    for d in folders:
        xz = read_bin(d / "track.bin")[0]; m, points, parts, ext = judge(d / "track.bin"); less = []
        current = outline(xz) if old else None
        similar = False
        for k, (shape, biome) in enumerate(old[:6]):
            distance = likeness(current, shape)
            similar |= distance < .28
            less.append(60 * max(0., .28 - distance))
            if k < 2 and biome and biome == ext.get("biome"):
                less.append((3., 1.5)[k])
        rows.append(dict(folder=str(d), name=ext.get("name"), biome=ext.get("biome"), points=round(points, 2), less=round(sum(less), 2), total=round(points - sum(less), 2),
                         parts={k: round(float(v), 2) for k, v in parts.items()}, remarkable=sorted(remarkable(m)), mean=round(m["mean"]), passing=len(m["passing"])))
        if sequences:
            pairs = braking_pairs(m)
            repeats, match = repetition(pairs, previous)
            rows[-1].update(pairs=len(pairs), repetition=round(repeats, 5), traceMatch=round(match, 5), similar=similar)
    if sequences:
        credit_variety(rows)
    return sorted(rows, key=lambda r: -r["total"])


def _line(f):
    m, s, part, ext = judge(f)
    return (f"{f.parent.name:12s} {ext.get('character', '-'):10s} {s:4.0f} {m['length']:5.0f} m lap {m['lap']:5.1f} mean {m['mean']:3.0f} top {m['top']:3.0f} slowest {m['slowest']:3.0f}"
            f" full {m['full']:.2f} brake {m['brake']:.2f} | s/m/f/kink {m['slow']}/{m['medium']}/{m['fast']}/{m['kinks']} pass {len(m['passing'])} straight {m['straight']:4.0f}"
            f" change {m['change']:3.0f} same {m['same']} | relief {m['relief']:4.1f} up {m['up'] * 100:4.1f} down {m['down'] * 100:4.1f} blind {m['blind']} hollow {m['hollows']}"
            f" press {m['press']:.2f} light {m['light']:.2f} uphill {m['uphill']} downhill {m['downhill']} falling {m['falling']} g {m['g']:.1f} | "
            + " ".join(f"{k} {v:.2f}" for k, v in part.items()) + " | " + ", ".join(sorted(remarkable(m))))


def latest(files, count, guests=None):
    """The circuits that were on last, newest first. A guest counts for the days it stood in, not by its high number."""
    if guests is None:
        guests = (pathlib.Path(__file__).resolve().parent.parent / "assets" / "guest-circuits.txt").read_text(encoding="utf-8")
    period = {guest: seed for seed, guest in (line.split()[:2] for line in guests.splitlines() if line.strip())}
    number = lambda f: f.parent.name[4:]
    turn = lambda f: (int(period.get(number(f), number(f))), number(f) in period)
    return sorted(files, key=turn, reverse=True)[:count]


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("tracks", nargs="+", type=pathlib.Path, help="track.bin files, or with --pick the folders of the variants")
    ap.add_argument("--pick", action="store_true", help="print the variants best first, as one JSON line each")
    ap.add_argument("--sequences-v1", action="store_true", help="offline comparison of heavy braking and corner sequences")
    ap.add_argument("--before", type=pathlib.Path, help="folder with the earlier circuits (rot-*/track.bin)")
    args = ap.parse_args()
    if args.sequences_v1 and not (args.pick and args.before):
        ap.error("--sequences-v1 needs --pick and --before")
    if not args.pick:
        for f in args.tracks:
            print(_line(f))
        return
    here = {f.name for f in args.tracks}
    before = latest([f for f in args.before.glob("rot-*/track.bin") if f.parent.name not in here], 6) if args.before else []
    for row in pick(args.tracks, before, sequences=args.sequences_v1):
        print(json.dumps(row))


if __name__ == "__main__":
    main()
