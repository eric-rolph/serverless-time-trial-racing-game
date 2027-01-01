#!/usr/bin/env python3
"""The living road of a circuit: how old each stretch is, every single thing on it, and the kind of every kerb.

The generator decides and everybody else reads (docs/DRIVING-NEXT.md section 7 and package 4, docs/ROAD-SURFACE.md
section 8). surface_map.py writes what lay() returns into the SRF1 chunk: two level bytes per station, the kind of
each kerb in its band, and the list of single things. The kernel builds the road's height from them
(physics/src/surface_relief.c), the game draws and sounds the same list (worker/public/js/road-things.js). So a
joint, a patch or a drain cover that is felt is also seen, at the same place.

Every circuit gets a character of its own from the kind of circuit it is:

    modern     laid in one piece not long ago: smooth, few joints, hardly a patch
    classic    an old fast circuit: long waves, bumps where everybody brakes, a trench now and then
    patched    old and mended many times: patches, trenches, joints, rough stretches beside smooth ones
    street     a town: drain covers, joints at every crossing, patches, bumps, paint
    slabs      stretches of concrete slabs with a joint every six metres
    mountain   settled outer edges, humps where the frost lifted the road, few patches

Nothing here is random at run time: every choice comes from a hash of the circuit's own geometry, so the same
circuit always gets the same road.
"""

from __future__ import annotations

import math

import numpy as np

KERB_FLAT, KERB_TEETH, KERB_RUMBLE, KERB_SAUSAGE = 0, 1, 2, 3

# fine: texture and washboard, shorter than 4 m. wave: the bumps a car's body answers to, 5 to 20 m.
# spread: how far single stretches differ from the circuit's own level. The rest: single things per kilometre;
# swells are the few big ones a driver names: a rise or a dip of two to three centimetres over three to eight metres.
# [E: the levels are set so that a guide lap shakes inside the range of laser-scanned circuits on the smoothest and
# on the roughest character, that the two differ by at least a factor of two, and that a single thing stands out of
# the road around it (scratch tools of the lane).]
CHARACTERS = {
    "modern":   dict(fine=0.72, wave=0.77, spread=0.06, joints=1.5, patches=0.5, trenches=0.0, humps=0.3, covers=0.0, bumps=0.5, slabs=0.0, edges=0.0, swells=0.7),
    "classic":  dict(fine=0.80, wave=1.00, spread=0.35, joints=2.0, patches=1.2, trenches=0.8, humps=1.0, covers=0.0, bumps=1.2, slabs=0.0, edges=0.0, swells=1.7),
    "patched":  dict(fine=1.00, wave=1.75, spread=0.50, joints=3.5, patches=4.0, trenches=1.6, humps=0.6, covers=0.3, bumps=1.0, slabs=0.0, edges=0.0, swells=3.4),
    "street":   dict(fine=0.88, wave=1.15, spread=0.40, joints=4.0, patches=3.0, trenches=1.6, humps=0.8, covers=4.0, bumps=1.0, slabs=0.0, edges=0.0, swells=2.0),
    "slabs":    dict(fine=0.84, wave=1.05, spread=0.15, joints=1.5, patches=1.2, trenches=0.5, humps=0.5, covers=0.0, bumps=0.8, slabs=0.22, edges=0.0, swells=1.6),
    "mountain": dict(fine=0.80, wave=0.90, spread=0.30, joints=1.5, patches=0.8, trenches=0.5, humps=2.2, covers=0.0, bumps=0.9, slabs=0.0, edges=2.0, swells=1.4),
}
# A single thing lies alone: this much road (m) before it and behind it without another one, so that the car has come
# to rest again (the body swings for about half a second after a bump) and the thing is felt for itself. A row of
# braking bumps and a stretch of slabs count as one.
APART = 38.0
# The road around it is laid smoother, from this far before to this far behind (m) [choice: contrast].
AROUND, CALM = 14.0, 0.60

# Which character a circuit of each kind gets; one without a kind gets one by its own geometry.
BY_KIND = {"street": "street", "mountain": "mountain", "stadium": "slabs", "power": "classic", "technical": "patched", "flowing": "modern"}
ORDER = ("classic", "patched", "modern", "slabs", "mountain", "street")


def _mix(a, b=0, c=0):
    x = (a * 0x9E3779B1 ^ (b + 0x7F4A7C15) * 0x85EBCA6B ^ (c + 0x165667B1) * 0xC2B2AE35) & 0xFFFFFFFF
    x ^= x >> 15; x = x * 0x2C1B3C6D & 0xFFFFFFFF
    x ^= x >> 12; x = x * 0x297A2D39 & 0xFFFFFFFF
    return x ^ (x >> 15)


class Dice:
    """Numbers 0..1 from a seed and a running count: the same circuit, the same road."""

    def __init__(self, seed, stream):
        self.seed, self.stream, self.k = seed, stream, 0

    def __call__(self, lo=0.0, hi=1.0):
        self.k += 1
        return lo + (hi - lo) * (_mix(self.seed, self.stream, self.k) >> 8) / 16777216.0


def seed_of(g):
    """A whole number from the circuit's own shape, as the file holds it."""
    pos = np.asarray(g["pos"], dtype=np.float32)
    h = 2166136261
    for i in range(0, len(pos), 7):
        a, b = np.frombuffer(pos[i, [0, 2]].tobytes(), dtype="<u4")
        h = _mix(h, int(a), int(b))
    return h


def character_of(track, g):
    kind = (track.get("ext") or {}).get("character")
    return BY_KIND.get(kind) or ORDER[seed_of(g) % len(ORDER)]


def pace(g, lateral=26.0, braking=34.0, drive=9.0, top=88.0):
    """A racing car's speed round the circuit (m/s), and from it where it brakes and where it pulls away, each 0..1.
    Lateral and braking are what the car of 2026 does at speed [existing: docs/DRIVING-NEXT.md section 11]."""
    n, seg = g["n"], g["seg"]
    kappa = np.maximum(1e-4, np.abs(g["kappa"]))
    corner = np.minimum(top, np.sqrt(lateral / kappa))
    v = corner.copy()
    for _ in range(2):
        for i in range(n - 1, -1, -1):
            v[i] = min(v[i], math.sqrt(v[(i + 1) % n] ** 2 + 2 * braking * seg[i]))
    back = v.copy()
    for _ in range(2):
        for i in range(n):
            j = (i + 1) % n
            v[j] = min(v[j], math.sqrt(v[i] ** 2 + 2 * drive * seg[i]))
    brake, pull = np.zeros(n), np.zeros(n)
    for i in range(n):
        j = (i + 1) % n
        if back[i] < corner[i] - 0.5 and v[j] < v[i] - 1e-6:          # held by the corner ahead
            brake[i] = min(1.0, (v[i] - v[j]) / max(1e-6, seg[i]) * v[i] / braking)
        if v[j] > v[i] + 1e-6 and v[i] < 55.0:
            pull[i] = min(1.0, (55.0 - v[i]) / 30.0)
    smooth = lambda a: np.convolve(np.concatenate([a[-3:], a, a[:3]]), np.ones(7) / 7, "valid")
    return v, np.clip(smooth(brake), 0, 1), np.clip(smooth(pull), 0, 1)


def kerbs(plan_, g):
    """The kind of each kerb, per station: (left, right), None where the band keeps what it has. A painted kerb on the
    way out of a corner is a rumble strip. A kerb with teeth on the inside of a slow corner has a sausage behind it
    through the middle of the corner [C: tighter than 25 m of radius]."""
    n, kappa, roles, raised = g["n"], g["kappa"], plan_["roles"], plan_["raised"]
    out = [[None, None] for _ in range(n)]
    for i in range(n):
        for k in (0, 1):                                      # 0 right, 1 left, as painted_kerbs counts
            if plan_["painted"][i][k] and roles[k][i] == 2 and not raised[i]:
                out[i][1 - k] = KERB_RUMBLE
    i = 0
    while i < n:
        if not raised[i]:
            i += 1; continue
        j = i
        while j < n and raised[j]:
            j += 1
        peak = float(np.abs(kappa[i:j]).max())
        if peak > 0.040 and j - i >= 5:
            inside = 0 if kappa[i + int(np.abs(kappa[i:j]).argmax())] > 0 else 1     # which side the corner turns to
            third = (j - i) // 3
            for s in range(i + third, j - third):
                out[s][1 - inside] = KERB_SAUSAGE
        i = j
    for x in plan_.get("asked", []):                         # a circuit drawn by hand names the kerb of a tight corner
        if x["kind"] in ("ramped", "sausage"):
            j = [(x["i0"] + s) % n for s in range(x["n"]) if raised[(x["i0"] + s) % n]]
            turn = sum(float(kappa[s]) for s in j); third = len(j) // 3
            for s in j:
                out[s][1 if turn > 0 else 0] = None
            for s in j[third:len(j) - third] if x["kind"] == "sausage" else []:
                out[s][1 if turn > 0 else 0] = KERB_SAUSAGE
    return [tuple(x) for x in out]


def lay(track, plan_):
    """Levels per station, kinds of kerb, single things. `plan_` is surface_map.plan()'s answer."""
    g = plan_["geometry"]
    n, half, distance, kappa = g["n"], g["half"], g["distance"], g["kappa"]
    length = float(distance[n])
    name = character_of(track, g)
    c = CHARACTERS[name]
    seed = seed_of(g)
    speed, brake, pull = pace(g)
    km = length / 1000.0
    station = lambda s: int(np.searchsorted(distance, s % length, side="right") - 1) % n
    things, taken, slabs = [], [], []                        # taken: stretches of road (m) that hold something already
    free = lambda s, gap=APART: all(s < a - gap or s > b + gap for a, b in taken)

    # --- Stretches laid or mended at different times: 150 to 600 m each, with a joint where two meet ---
    dice = Dice(seed, 1)
    fine, wave = np.zeros(n), np.zeros(n)
    s = 0.0
    while s < length:
        long = dice(150, 600)
        if length - (s + long) < 120:
            long = length - s
        f = c["fine"] * (1 + c["spread"] * dice(-1, 1.2)); w = c["wave"] * (1 + c["spread"] * dice(-1, 1.4))
        a, b = station(s), station(s + long - 0.01)
        idx = np.arange(a, b + 1) if b >= a else np.arange(a, n)
        fine[idx], wave[idx] = f, w
        if s > 0:
            things.append(dict(kind="joint", at=s, length=dice(0.50, 0.90), height=-dice(0.0070, 0.0120), skew=dice(-0.12, 0.12)))
        s += long
    # Braking pushes the surface into short waves. Where a car pulls away out of a corner the inside front wheel carries
    # about 1 kN, and short waves would lift it: those stretches are laid smoother.
    bend = np.convolve(np.concatenate([np.abs(kappa[-4:]), np.abs(kappa), np.abs(kappa[:4])]), np.ones(9) / 9, "valid")
    light = np.minimum(1.0, 1.6 * pull) * np.clip(0.70 + bend / 0.012, 0, 1)
    light = np.where(distance[:n] < 160.0, np.maximum(light, 0.8), light)       # and behind the line they start from rest
    fine = np.minimum(fine * (1 + 0.35 * brake) * (1 - 0.65 * light), 0.32 + 1.6 * (1 - light))
    wave = np.minimum(wave * (1 + 0.20 * brake) * (1 - 0.45 * light), 0.52 + 2.0 * (1 - light))

    # Bumps where everybody brakes: a short row in the last part of each braking zone, on the side the cars are on.
    d = Dice(seed, 9)
    rows = []
    i = 0
    while i < n:
        if brake[i] < 0.35:
            i += 1; continue
        j = i
        while j < n and brake[j] >= 0.35:
            j += 1
        zone = float(distance[j] - distance[i])
        hard = float(brake[i:j].max()) * min(1.0, zone / 60.0)
        count = min(4, int(c["bumps"] * (0.8 + 2.2 * hard) + d()))
        turn = kappa[min(n - 1, j + 4)]                       # the corner the zone leads into
        outside = -1 if turn > 0 else 1                       # the cars brake along the outside
        s = last = float(distance[j]) - d(8, 20)
        for b in range(count):
            wide = d(2.6, 4.2)
            k = station(s)
            rows.append(dict(kind="bump", at=s, length=d(1.8, 3.4), width=wide, lateral=outside * (half[k] - wide / 2 - d(0.4, 1.4)),
                             height=(1 if b % 2 == 0 else -0.7) * d(0.010, 0.019) * (0.6 + 0.6 * hard)))
            taken.append((s - 2, s + 2))
            s -= d(6.0, 10.0)
            if s < float(distance[i]):
                break
        i = j
    things = [t for t in things if free(t["at"])]             # a seam in a braking zone is lost among its bumps
    taken += [(t["at"], t["at"]) for t in things]
    things += rows

    # Concrete slabs: one or two stretches with a joint every six metres, each slab a hair higher or lower.
    if c["slabs"] > 0:
        d = Dice(seed, 8)
        left = c["slabs"] * length
        while left > 60:
            long = min(left, d(180, 420)); start = d(60, length - long - 60)
            s = start
            while s < start + long:
                if free(s, 12.0):
                    things.append(dict(kind="slab-joint", at=s, length=0.30, edge=0.10, height=-d(0.0035, 0.0060)))
                s += 6.0
            slabs.append((start, start + long))
            left -= long
    taken += slabs

    # --- Single things, each kind from its own run of numbers, the big ones first ---
    def spread(kind, per_km, stream, make, where=lambda s: True):
        d = Dice(seed, stream)
        count = int(per_km * km + d())
        for _ in range(count):
            for _try in range(24):
                s = d(30, length - 30)
                if not where(s):
                    continue
                t = dict(kind=kind, at=s, **make(d, station(s)))
                reach = t["length"] / 2
                if free(s, APART + reach):
                    things.append(t)
                    taken.append((s - reach, s + reach))
                    break

    fast = lambda s: speed[station(s)] > 45 and light[station(s)] < 0.4
    calm = lambda s: light[station(s)] < 0.5
    tame = lambda i: min(1.0, 72.0 / speed[i])               # where cars are fastest a big one gets planed down
    spread("hump", c["swells"] * 0.55, 10, lambda d, i: dict(length=d(4.5, 9.0), height=tame(i) * d(0.0195, 0.0305), skew=d(-0.15, 0.15)), fast)
    spread("trench", c["swells"] * 0.45, 11, lambda d, i: dict(length=d(4.5, 8.5), height=-tame(i) * d(0.016, 0.024), skew=d(-0.15, 0.15)), fast)
    across = lambda d, i, wide: d(-(half[i] - wide / 2 - 0.3), half[i] - wide / 2 - 0.3)
    spread("trench", c["trenches"], 4, lambda d, i: dict(length=d(1.6, 3.2), skew=d(-0.30, 0.30), height=-d(0.010, 0.017),
           **({} if d() < 0.6 else dict(width=half[i] + 1.0, lateral=(1 if d() < 0.5 else -1) * half[i] / 2))), calm)
    spread("hump", c["humps"], 5, lambda d, i: dict(length=d(1.8, 4.5), height=d(0.010, 0.017), skew=d(-0.2, 0.2),
           **({} if d() < 0.5 else dict(width=d(3.0, 5.0), lateral=d(-half[i] / 2, half[i] / 2)))), calm)

    def patch(d, i):
        wide = d(2.8, 5.5)
        return dict(length=d(4, 24), width=wide, lateral=across(d, i, wide), edge=0.20, skew=d(-0.05, 0.05),
                    height=(1 if d() < 0.6 else -1) * d(0.0075, 0.0130))
    spread("patch", c["patches"], 3, patch, calm)
    spread("joint", c["joints"], 2, lambda d, i: dict(length=d(0.50, 0.90), skew=d(-0.12, 0.12),
           height=(-d(0.0080, 0.0130) if d() < 0.65 else d(0.0060, 0.0100))), calm)
    # Drain covers lie in the gutter line of a street, 1.2 to 2.6 m in from the edge: where a wheel runs in a corner.
    spread("cover", c["covers"], 6, lambda d, i: dict(length=0.70, width=0.70, edge=0.08, height=-d(0.008, 0.015),
           lateral=(1 if d() < 0.5 else -1) * (half[i] - d(1.2, 2.6))))

    # Settled outer edges of a mountain road: the valley side sinks over 15 to 40 m.
    def settled(d, i):
        wide = d(2.2, 3.4)
        side = -1 if kappa[i] > 0 else 1                     # the outside of the bend, or either on a straight
        side = side if abs(kappa[i]) > 0.002 else (1 if d() < 0.5 else -1)
        return dict(length=d(15, 40), width=wide, edge=1.2, lateral=side * (half[i] - wide / 2 + 0.3), height=-d(0.010, 0.022))
    spread("patch", c["edges"], 7, settled)

    # The road around a single thing is laid smoother than elsewhere.
    middle = (distance[:n] + distance[1:n + 1]) / 2
    near = np.zeros(n)
    for t in things:
        if t["kind"] != "slab-joint":
            off = np.abs((middle - t["at"] + length / 2) % length - length / 2) - t["length"] / 2
            near = np.maximum(near, np.clip((AROUND + 5.0 - off) / 5.0, 0, 1))
    fine = np.maximum(fine * (1 - (1 - CALM) * near), 0.30)                      # no road is glass: the hands still feel it
    wave = np.maximum(wave, 0.42)

    things = [t for t in things if 5.0 < t["at"] < length - 5.0]
    things.sort(key=lambda t: t["at"])
    if len(things) > 4096:
        raise SystemExit(f"{len(things)} single things, the kernel reads 4096")
    byte = lambda a: np.clip(np.round(a * 64), 1, 255).astype(np.uint8)
    return dict(character=name, fine=byte(fine), wave=byte(wave), kerb=kerbs(plan_, g), features=things,
                brake=brake, pull=pull, speed=speed)
