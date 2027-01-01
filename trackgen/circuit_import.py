#!/usr/bin/env python3
"""A circuit drawn by hand, as a track.bin the game can drive (docs/CIRCUIT-IMPORT.md).

    python trackgen/circuit_import.py my-circuit.json [--out my-circuit.bin]

The JSON comes from tools/blender/apex_circuit.py or from any other program. This file only reads it and checks it: the
land, the barriers, the mesh, the surfaces and the gates are those of the three-day circuits (circuit_build.py,
surface_map.py, check_apron.py, tools/venue-check.mjs, tools/track_gate.mjs). Problems are told in metres from the start
line, all at once. Exit 0: written. Exit 1: something has to change first. Exit 2: the checks could not run.
"""
from __future__ import annotations

import argparse
import contextlib
import io
import json
import math
import pathlib
import re
import subprocess
import sys
import tempfile

import numpy as np

import check_apron
import circuit_build as B
import circuit_designer as D
import circuit_quality as Q
from circuit_designer import DS, START_HALF, smooth
from pack_track import fnv1a64, pack
from terrain import CONE, EDGE, GROUND_DROP, SHOULDER, Land, road_profile, smootherstep

ROOT = pathlib.Path(__file__).resolve().parents[1]
KERNEL = ROOT / "assets" / "practice" / "ar01.wasm"       # the physics that belong to this folder
FORMAT = "apex-circuit/1"
CHARACTERS = [x for x in D.NAMES if x != "street"]       # a town needs a street plan around the road
KERBS = ("auto", "none", "flat", "rumble", "ramped", "sausage")
RUNOFFS = ("auto", "gravel", "grass")
WIDE, NARROW, GRID = 15., 10., 15.                       # metres of road
LENGTH = (2000., 6000.)
GRADE = .13
BANK = 7.                                                # degrees
LEGS, PIT_ROOM, STAND_ROOM = 44., 34., 30.               # circuit_build.gates asks for these
MAX_BYTES, MAX_POINTS = 4_000_000, 20_000
TRIES = 14


LETTERS = re.compile(r"[^\W_][\w .,'’()!?+\-–]*")          # what the game shows (worker/public/js/own-circuit-file.js)


class Problems(Exception):
    """What the author has to change, one sentence each."""


# ---------------------------------------------------------------- the file
def _number(x, what, low, high, bad):
    if isinstance(x, bool) or not isinstance(x, (int, float)) or not math.isfinite(x):
        bad.append(f"{what} is not a number."); return None
    if not low <= x <= high:
        bad.append(f"{what} is {x:g}. It has to be between {low:g} and {high:g}."); return None
    return float(x)


def _place(x, what, bad):
    if not isinstance(x, list) or len(x) != 2:
        bad.append(f"{what} needs a place: [x, y] in metres."); return None
    got = [_number(v, what, -20000, 20000, bad) for v in x]
    return None if None in got else np.array(got)


def read(text: str) -> dict:
    """The checked content of a circuit file: points [n, 5] (x, y, z, width, bank in degrees) and the settings."""
    try:
        d = json.loads(text)
    except (ValueError, RecursionError) as e:
        raise Problems(f"The file is not valid JSON: {e}.") from None
    if not isinstance(d, dict) or d.get("format") != FORMAT:
        raise Problems(f'The file is not a circuit: "format" has to be "{FORMAT}".')
    bad = []
    for key in sorted(set(d) - {"format", "name", "landscape", "character", "pits", "start", "points", "corners"}):
        bad.append(f'"{key}" is not a setting of a circuit file.')
    name = d.get("name")
    if not isinstance(name, str) or len(name.strip()) > 26 or not LETTERS.fullmatch(name.strip()):
        bad.append('"name" needs 1 to 26 letters, digits or plain marks such as - and \'.')
    pick = lambda key, known, usual: d.get(key, usual) if d.get(key, usual) in known else bad.append(f'"{key}" has to be one of: {", ".join(known)}.')
    out = dict(name=name.strip() if isinstance(name, str) else "", landscape=pick("landscape", D.BIOMES, "alpine"),
               character=pick("character", CHARACTERS, "flowing"), pits=pick("pits", ("right", "left"), "right"), corners=[])
    rows = d.get("points")
    if not isinstance(rows, list) or not 8 <= len(rows) <= MAX_POINTS:
        raise Problems(*bad, f'"points" needs 8 to {MAX_POINTS} points.')
    points = []
    for i, r in enumerate(rows):
        if not isinstance(r, list) or len(r) != 5:
            raise Problems(*bad, f"Point {i} needs five numbers: x, y, height, width, banking.")
        limits = (("x", 20000), ("y", 20000), ("height", 5000), ("width", 1000), ("banking", 90))
        points.append([_number(v, f"Point {i}: {what}", -top, top, bad) for v, (what, top) in zip(r, limits)])
        if len(bad) > 8:
            break
    out["start"] = None if d.get("start") is None else _place(d["start"], '"start"', bad)
    listed = d.get("corners", [])
    if not isinstance(listed, list) or len(listed) > 60:
        bad.append('"corners" has to be a list of at most 60 corners.'); listed = []
    for i, c in enumerate(listed):
        if not isinstance(c, dict) or set(c) - {"at", "name", "kerb", "runoff"}:
            bad.append(f'Corner {i} of the list may have "at", "name", "kerb" and "runoff", nothing else.'); continue
        title = c.get("name", "")
        if not isinstance(title, str) or len(title.strip()) > 32 or title.strip() and not LETTERS.fullmatch(title.strip()):
            bad.append(f"Corner {i} of the list: a name has at most 32 letters, digits or plain marks such as - and '."); title = ""
        if c.get("kerb", "auto") not in KERBS:
            bad.append(f'Corner {i} of the list: "kerb" has to be one of: {", ".join(KERBS)}.')
        if c.get("runoff", "auto") not in RUNOFFS:
            bad.append(f'Corner {i} of the list: "runoff" has to be one of: {", ".join(RUNOFFS)}.')
        out["corners"].append(dict(at=_place(c.get("at"), f"Corner {i} of the list", bad), name=title.strip(), kerb=c.get("kerb", "auto"), runoff=c.get("runoff", "auto")))
    if bad:
        raise Problems(*bad)
    out["points"] = np.array(points)
    return out


# ---------------------------------------------------------------- the road
def _worst(over):
    """(sample, value) of the worst place of every stretch where `over` is above zero, worst first, at most three."""
    got = [(a + np.arange(m)) % len(over) for a, m in D.runs(over > 0)] if (over <= 0).any() else [np.arange(len(over))]
    top = [int(j[np.argmax(over[j])]) for j in got]
    return sorted(top, key=lambda i: -over[i])[:3]


def sections(k, ds, n):
    """The corners of a curve in the words of circuit_designer: [dict(s0, s1, dir, deg, r, kind, tag)]."""
    soft = smooth(k, 7); turn = np.sign(soft) * (np.abs(soft) > 1 / 420.); found = []
    for sign in (1, -1):
        found += [[a, m, sign] for a, m in D.runs(turn == sign)]
    found.sort(); joined = []
    for a, m, sign in found:                              # a corner that opens for a moment is one corner
        last = joined[-1] if joined else None
        if last and last[2] == sign and (a - last[0] - last[1]) * ds < 22:
            last[1] = a + m - last[0]; last[3] = True
        else:
            joined.append([a, m, sign, False])
    out = []
    for a, m, sign, double in joined:
        j = (a + np.arange(m)) % n; deg = abs(float(k[j].sum())) * ds / D.DEG; r = 1 / max(float(np.abs(smooth(k, 5))[j].max()), 1e-6)
        if deg >= 12:
            out.append(dict(s0=a * ds, s1=(a + m) % n * ds, dir=sign, deg=deg, r=r, kind="triple" if double else "single", tag=""))
    return out


def road(d):
    """The plan of circuit_designer.finish() from the author's points: samples every 2.5 m from the start line, widths,
    speeds, corners. Raises Problems with everything that is wrong with the line; returns (plan, notes)."""
    bad, notes = [], []; P = d["points"]
    if np.allclose(P[0, :2], P[-1, :2], atol=.01):
        P = P[:-1]
    step = np.hypot(*(np.roll(P, -1, 0) - P)[:, :2].T)
    P = P[step > 1e-3]; step = step[step > 1e-3]
    if len(P) < 8:
        raise Problems("All points lie on one place.")
    L = float(step.sum()); gap = float(step[-1])
    if gap > max(60., 4 * float(np.median(step))) and gap > .02 * L:
        raise Problems(f"The line is not closed: its last point is {gap:.0f} m from the first.")
    if not LENGTH[0] <= L <= LENGTH[1]:
        raise Problems(f"The lap is {L:,.0f} m long. It has to be between {LENGTH[0]:,.0f} and {LENGTH[1]:,.0f} m. Scale the curve; one Blender unit is one metre.")
    P = P * [1, -1, 1, 1, 1]                                # the game's z axis points to -y of the drawing
    s = np.concatenate([[0], np.cumsum(step)]); loop = np.vstack([P, P[:1]])

    def along(place):
        """Metres along the line of the point of it that is nearest to a place, and how far away that is."""
        t = np.arange(0, L, .5); line = np.column_stack([np.interp(t, s, loop[:, i]) for i in (0, 1)]); far = np.hypot(*(line - place * [1, -1]).T)
        i = int(far.argmin()); return float(t[i]), float(far[i])

    s0, far = (0., 0.) if d["start"] is None else along(d["start"])
    if far > 60:
        bad.append(f"The start is {far:.0f} m away from the road. Put it on the line.")
    n = int(round(L / DS)); ds = L / n; t = (np.arange(n) * ds + s0) % L
    q, z, w, bank = np.column_stack([np.interp(t, s, loop[:, i]) for i in (0, 1)]), *(np.interp(t, s, loop[:, i]) for i in (2, 3, 4))
    q -= q.mean(0); at = np.arange(n) * ds; near = np.where(at > L / 2, at - L, at); metres = lambda i: f"{at[int(i) % n]:,.0f} m"

    # the start straight: a wobble of the hand is taken out, a bend is not
    way = q[int(100 / ds)] - q[-int(100 / ds)]; way /= np.hypot(*way); out = np.array([way[1], -way[0]])
    off = (q - q[0]) @ out; side = np.abs(near) <= START_HALF + 5; i = int(np.argmax(np.abs(off) * side))
    if abs(off[i]) > 1.5:
        bad.append(f"The road has to be straight for {START_HALF:.0f} m on both sides of the start line, for the grid and the pits. At {metres(i)} it is {abs(off[i]):.0f} m beside that straight. "
                   "Straighten it or move the start.")
    else:
        q = q - out * (off * (1 - smootherstep((np.abs(near) - START_HALF - 5) / 60.)))[:, None]
    k = D.heading_rate(q, ds); half = w / 2
    for what, over, say in (("narrow", NARROW - w, f"It needs {NARROW:.0f} m"), ("wide", w - WIDE, f"The most is {WIDE:.0f} m")):
        for i in _worst(over - .01):
            bad.append(f"The road at {metres(i)} is {w[i]:.1f} m wide, which is too {what}. {say}.")
    w = np.clip(w, NARROW, WIDE); need = np.maximum(16.5, w / 2 + 9.5); tight = np.abs(smooth(k, 3))
    for i in _worst(tight - 1 / need):
        bad.append(f"The corner at {metres(i)} is tighter than {need[i]:.0f} m: its radius is {1 / tight[i]:.0f} m. Open it, or make the road narrower there.")
    for i in _worst(np.abs(bank) - BANK - .01):
        bad.append(f"The banking at {metres(i)} is {abs(bank[i]):.1f} degrees. The most is {BANK:.0f}.")
    dist = np.sqrt(((q[:, None] - q[None]) ** 2).sum(-1)); lap = np.abs(np.arange(n)[:, None] - np.arange(n)[None]); lap = np.minimum(lap, n - lap) * ds; dist[lap <= 112] = 1e9
    close = dist.min(1); other = dist.argmin(1); told = []
    for i in _worst(LEGS + .5 - close):
        if not any(abs(other[i] - x) * ds < 60 for x in told):
            told.append(i)
            bad.append(f"The road crosses itself near {metres(i)} and {metres(other[i])}. There are no bridges." if close[i] < 5 else
                       f"The road at {metres(i)} is only {close[i]:.0f} m from the road at {metres(other[i])}, measured between the middles. It needs {LEGS + 1:.0f} m.")
    R = q - q[0]; inb = (np.abs(near) > 260) & (np.abs(R @ way) < START_HALF); lat = R @ out; pits = -1 if d["pits"] == "right" else 1
    for sign in (1, -1):
        room = (PIT_ROOM if sign == pits else STAND_ROOM) + GRID / 2 + w / 2 + 1; over = np.where(inb & (lat * sign > 0), room - lat * sign, -1.)
        for i in _worst(over)[:1]:
            bad.append(f"The road at {metres(i)} is {abs(lat[i]):.0f} m beside the start straight, where the {'pits' if sign == pits else 'main stand'} are. Keep {room[i]:.0f} m free there.")
    r = np.hypot(*(q - q.mean(0)).T)
    if r.max() > D.SPREAD:
        bad.append(f"The circuit is too spread out: {metres(r.argmax())} is {r.max():.0f} m from its middle. The most is {D.SPREAD:.0f} m.")
    if bad:
        raise Problems(*bad)

    # widths: the grid and the change along the road
    if (w[np.abs(near) < START_HALF] < GRID - .05).any():
        notes.append(f"The start straight was widened to {GRID:.0f} m for the grid.")
    w = np.where(np.abs(near) < START_HALF + 5, GRID, w)
    w = np.clip(D.rate_limit(w, .040 * ds), NARROW, WIDE)
    sec = sections(k, ds, n); v, brk, seconds = D.speeds(k, ds); zones = D.braking_zones(v, brk, k, ds)
    if not sec:
        raise Problems("The circuit has no corners.")
    first = next((x["s0"] for x in sec if x["deg"] > 20), L); last = max((x["s1"] for x in sec if x["deg"] > 20 and x["s1"] > x["s0"]), default=0)
    if first < 225:
        notes.append(f"The first corner comes {first:.0f} m after the line. 225 m or more make a better start.")
    C = D.CHARACTERS[d["character"]]
    c = dict(xz=q, L=L, ds=ds, k=k, v=v, brk=brk, lap=seconds, zones=zones, passing=D.passing_zones(zones, sec, L, ds), sec=sec, bank=np.full(n, C["bank"]), width=w, err=0.,
             main=max(2 * START_HALF, L - last + first), first=first, plans=[], marks=[], steep=None, street=None, style=d["character"], features=[], signature=[], pair=False, info={}, blind=[], **{"try": 0})
    lean = np.where(np.abs(near) < START_HALF + 20, 0., -bank) * D.DEG      # the game counts + as falling to the left
    c["lean"] = np.where(np.abs(lean) > .3 * D.DEG, smooth(lean, 9), 0.); c["z"] = _heights(z, lean, c, near, metres, notes, C)
    c["author"] = [dict(x, at=along(x["at"])) for x in d["corners"]]
    for x in c["author"]:
        x["at"] = ((x["at"][0] - s0) % L, x["at"][1])
    return c, notes


def _heights(z, lean, c, near, metres, notes, C):
    """The author's heights, rounded just enough for the speed of each place, level at the start."""
    ds, n, half, v = c["ds"], len(z), c["width"] / 2, c["v"]; y = z - z.min()
    grade = (np.roll(y, -4) - y) / (4 * ds); bad = []
    for i in _worst(np.abs(grade) - 1.25 * GRADE):
        bad.append(f"The road at {metres(i)} {'climbs' if grade[i] > 0 else 'falls'} {abs(grade[i]) * 100:.0f} %. The most is {GRADE * 100:.0f} %.")
    r = np.hypot(*(c["xz"] - c["xz"].mean(0)).T); room = 1.2 * CONE * (r.max() + 118. - EDGE - SHOULDER - half - r)
    for i in _worst(y - room):
        bad.append(f"The road at {metres(i)} is {y[i]:.0f} m above the lowest point. So near the edge of the land the most is {room[i]:.0f} m.")
    if bad:
        raise Problems(*bad)
    mask = 1 - smootherstep((np.abs(near) - START_HALF) / 75.); y0 = float(np.median(y[np.abs(near) < START_HALF]))
    if np.abs(y - y0)[np.abs(near) < START_HALF].max() > .5:
        notes.append("The start area was made level, for the grid and the pits.")
    # A banked place at the very bottom would dip its low edge under the plain: lift it
    low = np.maximum(np.abs(lean) * (half + SHOULDER) + .05 - y, 0) * (1 - mask); m = int(30 / ds)
    low = np.lib.stride_tricks.sliding_window_view(np.concatenate([low[-m:], low, low[:m]]), 2 * m + 1).max(1)
    f = y + smooth(smooth(low, 2 * m + 1), 9); got, ok = road_profile(f, v, ds, GRADE * .97, (mask, y0))
    if not ok:
        i = int(np.argmax(np.abs(got - f)))
        raise Problems(f"The hills around {metres(i)} are too sharp for the speed there. Make them longer or lower.")
    moved = np.abs(got - f) * (1 - mask)
    for i in _worst(moved - .6):
        notes.append(f"The road at {metres(i)} was {'lowered' if got[i] < f[i] else 'raised'} by {moved[i]:.1f} m, so that a car at {v[i] * 3.6:.0f} km/h stays on it.")
    return got


class DrawnLand(Land):
    """Hills that go through the author's road, with waves of their own further away."""

    def _nearby(self, P):
        high, far = np.empty(len(P)), np.empty(len(P)); q, y = self.q[::4], self.drawn[::4]
        for a in range(0, len(P), 4000):
            r = ((P[a:a + 4000, None] - q[None]) ** 2).sum(-1); w = 1 / (r + 30. ** 2) ** 2
            high[a:a + 4000] = (w * y).sum(1) / w.sum(1); far[a:a + 4000] = np.sqrt(r.min(1))
        return high, far

    def _raw(self, P, W):
        return super()._raw(P, W) * smootherstep((self._nearby(P)[1] - 25) / 160.)

    def _large(self, P):
        return self._nearby(P)[0]

    def _spurs(self, P):
        return np.zeros(len(P))

    def _hills(self, c, C, rng):
        self.drawn = c["z"] - c["z"].min(); m = 12; turn = rng.uniform(0, 2 * math.pi, m); wave = rng.uniform(*C["wave"], m) * np.repeat([1., .5], m // 2)
        self.W = (np.column_stack([np.cos(turn), np.sin(turn)]), 2 * math.pi / wave, rng.uniform(0, 2 * math.pi, m), np.repeat([1., .35], m // 2) / math.sqrt(m))
        self.gain = rng.uniform(.06, .16) * D.CHARACTERS[c["style"]]["relief"][1]; self.off = 0.; self.level = True; self.y0 = float(self.drawn[0]); self.y = self.drawn
        self.ok = True; self.mark_at = self.rise = None; self.form = ("drawn",); self.spurs = []; self.ground = -GROUND_DROP; self.stats = dict(land="drawn", hills=[])


# ---------------------------------------------------------------- the track
def corner_settings(c, corners, notes):
    """Names into the corner list; kerbs and run-off as circuit_build.export() hands them on."""
    n, ds = len(c["xz"]), c["ds"]; kerbs, gravel, plain = [], [], []; tight = np.abs(smooth(c["k"], 15))
    for x in c["author"]:
        at, far = x["at"]; i = at / ds; what = x["name"] or f"{at:,.0f} m"
        away = lambda o: 0. if (i - o["i0"]) % n <= (o["i1"] - o["i0"]) % n else min((o["i0"] - i) % n, (i - o["i1"]) % n)
        o = min(corners, key=away)
        if away(o) * ds > 80 or far > 80:
            notes.append(f"There is no corner near the marker at {what}. It was left out."); continue
        if x["name"]:
            o["name"] = x["name"]
        a, m = (o["i0"] - int(25 / ds)) % n, (o["i1"] - o["i0"]) % n + int(75 / ds); peak = tight[(o["i0"] + np.arange((o["i1"] - o["i0"]) % n + 1)) % n].max()
        if x["kerb"] != "auto":
            raised = peak > B.KERB_KAPPA
            if raised != (x["kerb"] in ("ramped", "sausage")):
                notes.append(f"The corner at {what} is {'tighter' if raised else 'wider'} than 45 m: its kerb can be {'ramped or sausage' if raised else 'flat, rumble or none'}, not {x['kerb']}.")
            else:
                kerbs.append(dict(i0=a, n=m, kind=x["kerb"]))
        if x["runoff"] == "gravel":
            gravel.append(dict(i0=o["i0"], n=max(8, (o["i1"] - o["i0"]) % n), apex=o["apex"]))
        elif x["runoff"] == "grass":
            plain.append(dict(i0=o["i0"], n=(o["i1"] - o["i0"]) % n))
    return kerbs, gravel, plain


def _beds(c, gravel, plain):
    """Every gravel bed of the circuit: those asked for, and those of the usual rule (the four tightest corners)
    that the author did not turn into grass. Samples, as the game and the surface map read them."""
    n = len(c["xz"]); hard = [(a, m) for a, m in D.runs(np.abs(c["kappa"]) > B.KERB_KAPPA)]; peak = lambda z: np.abs(c["kappa"][(z[0] + np.arange(z[1])) % n])
    usual = [dict(i0=a, n=m, apex=int((a + peak((a, m)).argmax()) % n)) for a, m in sorted(hard, key=lambda z: -peak(z).max())[:4]]
    meets = lambda p, q: (p["i0"] - q["i0"]) % n <= q["n"] + 4 or (q["i0"] - p["i0"]) % n <= p["n"] + 4
    out = list(gravel)
    for z in usual:
        if not any(meets(z, x) for x in out + plain):
            out.append(z)
    return [dict(i0=int(z["i0"]), n=int(z["n"]), apex=int(z["apex"])) for z in sorted(out, key=lambda z: z["i0"])[:24]]


PLAIN = {   # what a failed gate of circuit_build.gates() means to somebody who draws
    "open_runs": "The circuit needs two straights of 190 m or more, for overtaking.",
    "turn_deg_per_sample": "A corner has a sharp point. Make the curve smooth there.",
    "land_steps": "The land beside the road is too steep. Move parts of the road that differ in height further apart.",
    "slope_max_deg": "The land beside the road is too steep. Move parts of the road that differ in height further apart.",
    "steep_share": "The land beside the road is too steep. Move parts of the road that differ in height further apart.",
    "crest": "A crest is too sharp for the speed there. Make the hill longer.", "dip": "A dip is too sharp for the speed there. Make the valley longer.",
    "grade": f"The road is steeper than {GRADE * 100:.0f} %.", "grid_grade": "The start area is not level.",
    "length_m": f"The lap has to be {LENGTH[0]:,.0f} to {LENGTH[1]:,.0f} m long.",
}
TASTE = ("relief_m", "passing_spots", "corner_flow", "turn1_m", "lap_s", "length_m", "width_least", "banks", "pads")     # rules of the three-day circuits that only concern variety; the track gate has the last word on the lap


def _told(bad):
    said = []
    for x in bad:
        line = PLAIN.get(x.split("=")[0], f"The land around this road could not be built ({x}). Give parts of the road that lie close together more room or a more equal height.")
        if line not in said:
            said.append(line)
    return said


def _game(track):
    """The checks with the game's own code: (track.bin, what is wrong, warnings)."""
    blob = pack(track)
    with tempfile.TemporaryDirectory() as folder:
        file = pathlib.Path(folder) / "track.bin"; file.write_bytes(blob)
        run = lambda tool, *more: subprocess.run(["node", str(ROOT / "tools" / tool), str(file), *more], capture_output=True, text=True, encoding="utf-8")
        try:
            venue = run("venue-check.mjs"); gate = run("track_gate.mjs", "--json", "--wasm", str(KERNEL))
        except FileNotFoundError:
            raise SystemExit("Node.js is missing. Install it, then run this again.") from None
    if venue.returncode not in (0, 1) or gate.returncode not in (0, 1) or not gate.stdout.strip():
        raise SystemExit(f"The checks could not run: {(venue.stderr + gate.stderr)[-1500:]}")
    got = json.loads(gate.stdout.strip().splitlines()[-1])
    if any("track load failed" in x for x in got["failures"]):
        raise SystemExit("The checks could not run: assets/practice/ar01.wasm does not belong to this folder. Get the whole repository again.")
    return blob, [x for x in venue.stdout.splitlines() if x] + got["failures"], got


def _apron(track):
    said = io.StringIO()
    with tempfile.TemporaryDirectory() as folder, contextlib.redirect_stdout(said):
        file = pathlib.Path(folder) / "track.json"; file.write_text(json.dumps(track), encoding="utf-8"); before = sys.argv
        try:
            sys.argv = ["check_apron", str(file)]; check_apron.main()
        except SystemExit as e:
            return [str(e.code)] if e.code else []
        finally:
            sys.argv = before
    return []


def build(d, game=_game, log=lambda line: None, tries=TRIES):
    """(track.bin, track.json dictionary, notes, report of the track gate) of a circuit that read() returned."""
    plan, notes = road(d); name, biome = d["character"], d["landscape"]
    seed = fnv1a64(d["name"].encode() + np.round(d["points"], 3).tobytes()) & 0x3FFFFFFF; C = dict(D.CHARACTERS[name], grade=GRADE, relief=(0., 400.)); last = []
    for salt in range(tries):
        c = dict(plan, passing=list(plan["passing"])); hints = []; land = DrawnLand(c, C, D.stream(seed, salt, 3), biome)
        corners = D.corner_list(c, land.n)
        land.set_bank(c["bank"], C["cross"], [(o["i0"] - 8, o["i1"] + 8) for o in corners if o["r"] > 150])
        land.bank = smooth(np.where(c["lean"] != 0, c["lean"], land.bank), 9); land.frames(); c["kappa"] = land.kappa
        drive = Q.measure(c["xz"], land.y, c["width"], corners); points, parts = Q.score(drive, name); c["blind"] = [(2 * a, 2 * k) for a, k in drive["trace"]["blind"]]
        b, bad, info = B.build((c, land, corners, drive, points, parts), c, seed, salt, name, biome, salt, names=False, waive=TASTE, character=C)
        if b:
            kerbs, gravel, plain = corner_settings(c, b["corners"], hints)
            track = B.export(b, seed, salt, name, biome, info, salt, title=d["name"])
            track["ext"]["gravel"] = _beds(c, gravel, plain); track["ext"]["pits"] = -1 if d["pits"] == "right" else 1
            track["surface"]["kerbs"] = kerbs
            bad = _apron(track)
            if not bad:
                blob, bad, report = game(track)
                if not bad:
                    return blob, track, notes + hints, report
                last = [x[0].upper() + x[1:] + "." for x in bad]
            else:
                last = last or _told(bad)
        else:
            last = last or _told(bad)
        log(f"try {salt + 1}: {', '.join(bad)}")
    raise Problems(*last)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("circuit", type=pathlib.Path); ap.add_argument("--out", type=pathlib.Path, default=None); ap.add_argument("--verbose", action="store_true")
    a = ap.parse_args(); sys.stdout.reconfigure(encoding="utf-8")
    try:
        if a.circuit.stat().st_size > MAX_BYTES:
            raise Problems("The file is larger than 4 MB. Export the curve with fewer points.")
        blob, track, notes, report = build(read(a.circuit.read_text(encoding="utf-8-sig")), log=(lambda x: print(x, file=sys.stderr)) if a.verbose else lambda x: None)
    except (OSError, UnicodeDecodeError) as e:
        sys.exit(f"The file could not be read: {e}")
    except Problems as e:
        print("The circuit cannot be built yet. All places are metres from the start line.")
        for line in e.args:
            print(f"  - {line}")
        sys.exit(1)
    out = a.out or a.circuit.with_suffix(".bin"); out.write_bytes(blob)
    for line in notes + [x[0].upper() + x[1:] + "." for x in report.get("warnings", [])]:
        print(f"Note: {line}")
    print(f"{track['name']}: {track['length_m']:,.0f} m, {len(track['ext']['corners'])} corners, a steady lap takes {report['lap']['seconds']:.0f} s.")
    print(f"Written: {out} ({len(blob) / 1e6:.1f} MB). Open it in the game: Practice, More circuits.")


if __name__ == "__main__":
    main()
