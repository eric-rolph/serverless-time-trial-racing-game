"""Run python trackgen/test_designer.py. Needs numpy only; tracks are built in parallel."""

import concurrent.futures as futures
import hashlib
import json
import math
import os
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

import numpy as np

import circuit_build as B
import circuit_designer as D
import circuit_quality as Q
from check_apron import check_grid
from circuit_build import generate_designer
from pack_track import TRX1_MAGIC, pack
from surface_map import LIF1_MAGIC, SRF1_MAGIC, TYR1_MAGIC

HERE = Path(__file__).resolve().parent
SEEDS = list(range(941000, 941012))                       # twelve in a row: every character at least once
CORNER_TYPES = {"hairpin", "single", "tightening", "opening", "double", "chicane", "ess", "bend"}

# sha256 of track.bin from the older modes, recorded before the designer existed. The same on Windows
# and Ubuntu, with and without AVX-512.
OLD = {
    "circuit1": "7884888c00634e0a906fab31b66ffb28a992ad6ce477ac7a4cea3a3220e41c82",
    "seeded-902651": "351f1e713a3dbaba6918c033f7f4049ba4fb08506e3833e43880389205e7a387",
    "v1-202627": "adf48beeefa8ed3bf2193f85f7bce6005aa329c6acc75d207266f82f27f4f787",
    "practice-club": "60a9d1d40e970b061a9bf1458f251c53924d7bac994fbd21221dbdb404008be9",
}


def make(seed: int):
    track = generate_designer(seed)
    blob = pack(track)
    verts, tris = np.array(track["terrain"]["vertices"]), np.array(track["terrain"]["triangles"])
    n = track["sample_count"]
    up, tan = np.array(track["centerline"]["up"]), np.array(track["centerline"]["tangent"])
    side = np.cross(up, tan)[:, [0, 2]]
    side /= np.linalg.norm(side, axis=1, keepdims=True)
    seam = check_grid(track, verts, tris, side)
    a, b, c = verts[tris[:, 0]], verts[tris[:, 1]], verts[tris[:, 2]]
    normal = np.cross(b - a, c - a)
    area = np.linalg.norm(normal, axis=1)
    count = track["ext"]["terrain"]["verts"]
    kerb = verts[12 * n:-4 - count].reshape(-1, 2, 3)      # pairs across a kerb strip: road side, outer side
    ribbon = verts[:4 * n].reshape(n, 4, 3)[:, 1:3].reshape(-1, 3)
    at = np.array([np.hypot(*(ribbon - k)[:, [0, 2]].T).argmin() // 2 for k in kerb[:, 0]])
    track["measured"] = dict(
        seam=seam, area=float(area.min()), up=float((normal[:, 1] / area).min()),
        kerb_fall=float(((kerb[:, 0] - kerb[:, 1]) * up[at]).sum(1).min()), tris=len(tris), verts=len(verts), land_min=float(verts[-4 - count:-4, 1].min()),
        quad=verts[-4:, 1].tolist(), grid_reach=float(np.hypot(*(verts[-4 - count:-4][:, [0, 2]]
             - np.array(track["centerline"]["pos"])[:, [0, 2]].mean(0)).T).max()))
    track["terrain"] = None                               # large, and already measured
    return track, blob


def old_mode(name: str) -> str:
    with tempfile.TemporaryDirectory() as out:
        if name.startswith("practice-"):
            from generate_practice import generate
            return hashlib.sha256(pack(generate(name[9:]))).hexdigest()
        kind, _, seed = name.partition("-")
        args = [] if kind == "v1" else ["--circuit", kind]
        args += ["--seed", seed] if seed else []
        subprocess.run([sys.executable, str(HERE / "generate_track.py"), *args, "--out-dir", out], check=True, capture_output=True)
        return hashlib.sha256(pack(json.loads((Path(out) / "track.json").read_text(encoding="utf-8")))).hexdigest()


def outline(track, m=256):
    p = np.array(track["centerline"]["pos"])[:, [0, 2]]
    z = np.interp(np.arange(m) * len(p) / m, np.arange(len(p) + 1), np.append(p[:, 0], p[0, 0])) \
        + 1j * np.interp(np.arange(m) * len(p) / m, np.arange(len(p) + 1), np.append(p[:, 1], p[0, 1]))
    z -= z.mean()
    return z / np.linalg.norm(z)


def corners_of(track):
    """Degrees turned and radius of every listed corner, measured on the centreline."""
    pos, n = np.array(track["centerline"]["pos"])[:, [0, 2]], track["sample_count"]
    step = np.roll(pos, -1, 0) - pos
    heading = np.arctan2(step[:, 1], step[:, 0])
    turn = (np.roll(heading, -1) - heading + math.pi) % (2 * math.pi) - math.pi
    even = sum(np.roll(turn, k) for k in range(-3, 4)) / 7
    for c in track["ext"]["corners"]:
        i = (c["i0"] + np.arange((c["i1"] - c["i0"]) % n + 1)) % n
        yield c, abs(math.degrees(turn[i].sum())), 2.5 / max(np.abs(even[i]).max(), 1e-9)


def openings(track, car=1.9):
    """Slots between two barriers, as wide as a car and straight out from the road, in front of a bank or
    terrace. Looked for every 20 cm: one metre steps over a slot barely wider than the car. Only
    barriers that reach the game's own perimeter fence count, since that is where the fence is left open."""
    pos, n = np.array(track["centerline"]["pos"])[:, [0, 2]], track["sample_count"]
    tan = np.array(track["centerline"]["tangent"])[:, [0, 2]]
    out, half = np.column_stack([tan[:, 1], -tan[:, 0]]), np.array(track["centerline"]["width"]) / 2
    at = np.array([p["pos"] for p in track["props"]])[:, [0, 2]]
    size = np.array([p["half"] for p in track["props"]])
    yaw = np.array([p["yaw"] for p in track["props"]])
    u = np.column_stack([np.cos(yaw), -np.sin(yaw)]) * size[:, :1]
    w = np.column_stack([np.sin(yaw), np.cos(yaw)]) * size[:, 2:]
    box = np.stack([at + a * u + b * w for a in (-1, 1) for b in (-1, 1)], 1)
    found = []
    for x in track["ext"]["banks"] + track["ext"]["pads"]:
        reach = x["len"] / 2 / 2.5
        for s in np.arange(x["i"] - reach, x["i"] + reach, .08):
            j, f = int(s // 1) % n, s % 1
            k = (j + 1) % n
            d = (out[j] * (1 - f) + out[k] * f) * x["side"]
            d /= np.hypot(*d)
            edge = pos[j] * (1 - f) + pos[k] * f + d * (half[j] * (1 - f) + half[k] * f)
            near = box[np.hypot(*(at - edge - 7 * d).T) < 14] - edge
            far, along = near @ d, near @ np.array([-d[1], d[0]])
            here = (far.max(1) > 0) & (far.min(1) < 12.5)
            low, high, far = along[here].min(1), along[here].max(1), far[here].max(1)
            left, right = high < 0, low > 0
            if (~left & ~right).any() or not left.any() or not right.any():
                continue
            a, b = np.flatnonzero(left)[high[left].argmax()], np.flatnonzero(right)[low[right].argmin()]
            if car <= low[b] - high[a] < 12 and max(far[a], far[b]) > 6.6:
                found.append((x["i"], round(float(s) * 2.5), round(float(low[b] - high[a]), 2)))
                break
    return found


def shape_distance(a, b):
    """0 = same outline under rotation, scale, mirror image, start point and direction; 1 = unrelated."""
    best = max(float(np.abs(np.fft.ifft(np.fft.fft(a) * np.conj(np.fft.fft(x)))).max())
               for x in (b, b.conj(), b[::-1], b.conj()[::-1]))
    return math.sqrt(max(0.0, 1 - best * best))


class DesignerCircuits(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # The first seed is built twice, in different processes: once more after all the others.
        with futures.ProcessPoolExecutor(int(os.environ.get("JOBS", 0)) or min(16, os.cpu_count() or 1)) as pool:
            built = [pool.submit(make, s) for s in SEEDS + SEEDS[:1]]
            old = {k: pool.submit(old_mode, k) for k in OLD}
            results = [f.result() for f in built]
            cls.old = {k: f.result() for k, f in old.items()}
        cls.tracks = {s: r[0] for s, r in zip(SEEDS, results)}
        cls.blobs = {s: r[1] for s, r in zip(SEEDS, results)}
        cls.again = results[-1]

    def test_asymmetric_double_geometry(self):
        for deg in (92, 120, 145, 160):
            th = math.radians(deg)
            for ramp in (.35, .5, .8):
                late = D.template("late_double", th, ramp)
                early = D.template("early_double", th, ramp)
                self.assertEqual(early, [(b, a, length) for a, b, length in reversed(late)])
                for profile in (early, late):
                    self.assertTrue(all(length > 0 and 0 <= a <= 1 and 0 <= b <= 1 for a, b, length in profile))
                    self.assertEqual([p[0] for p in profile] + [0], [0] + [p[1] for p in profile])
                    self.assertAlmostEqual(sum((a + b) * length / 2 for a, b, length in profile), th, places=10)
                self.assertLess(late[1][0], late[-2][0])
                self.assertLess(late[3][0], late[1][0])

    def test_driving_features_match_the_built_surface(self):
        kinds = set()
        for seed, t in self.tracks.items():
            with self.subTest(seed=seed):
                line = t["centerline"]
                w = np.array(line["width"])
                pos = np.array(line["pos"])
                y = pos[:, 1]
                up, tangents = np.array(line["up"]), np.array(line["tangent"])
                side = np.cross([0, 1, 0], tangents)
                side /= np.linalg.norm(side, axis=1, keepdims=True)
                bank = np.degrees(np.arcsin(np.sum(side * up, axis=1)))
                last = 0
                plans = t["ext"]["features"]
                self.assertTrue(1 <= len(plans) <= 3)
                for f in plans:
                    kind, i, peak, end = f["kind"], f["i0"], f["apex"], f["i1"]
                    kinds.add(kind)
                    self.assertTrue(last + 68 <= i <= peak <= end < len(w) - 74)
                    last = end
                    self.assertAlmostEqual(w[i-10], f["entryM"], delta=.0051)
                    self.assertAlmostEqual(w[end+10], f["exitM"], delta=.0051)
                    self.assertAlmostEqual(y[end]-y[i], f["riseM"], delta=.0051)
                    self.assertIn(f["dir"], (-1, 1))
                    self.assertTrue(any(abs(c["apex"] - peak) <= 14 and c["dir"] == f["dir"]
                                        or c["i0"] <= peak <= c["i1"] and c["dir"] == f["dir"] for c in t["ext"]["corners"]))
                    if kind.startswith("descending_"):
                        self.assertLessEqual(f["gradeMinPct"], -4)
                        self.assertLessEqual(f["riseM"], -2)
                    if kind == "compression":
                        self.assertGreaterEqual(f["recoveryPct"], 5)
                    if kind == "uphill_fan":
                        self.assertGreaterEqual(f["approachPct"], 3.5)
                    if kind == "bowl":
                        self.assertGreaterEqual((bank[i:end+1] * f["dir"]).max(), 2.49)
                    if kind == "fallaway":
                        self.assertLessEqual((bank[i:end+1] * f["dir"]).min(), -.49)
        self.assertGreaterEqual(len(kinds), 8)

    def test_same_seed_same_bytes(self):
        self.assertEqual(self.blobs[SEEDS[0]], self.again[1])

    def test_lap(self):
        for seed, t in self.tracks.items():
            with self.subTest(seed=seed):
                g = t["circuit"]["gates"]
                self.assertTrue(3400 <= t["length_m"] <= 5250)
                self.assertTrue(55 <= g["lap_s"] <= D.LAP_MAX + 2)
                pos, width = np.array(t["centerline"]["pos"]), np.array(t["centerline"]["width"])
                step = np.roll(pos, -1, 0) - pos
                flat = np.hypot(step[:, 0], step[:, 2])
                np.testing.assert_allclose(flat, 2.5, atol=.03)
                heading = np.arctan2(step[:, 2], step[:, 0])
                turns = np.diff(np.unwrap(np.append(heading, heading[0])))
                self.assertAlmostEqual(abs(turns.sum()), 2 * math.pi, places=6)
                self.assertLess(np.abs(turns).max(), math.radians(9))
                self.assertLess(np.abs(np.roll(width, -1) - width).max() / 2.5, .0501)
                least = D.NARROW if t["circuit"]["street"] == "narrows" else D.LEAST.get(t["character"], 12.)
                self.assertGreaterEqual(width.min(), least - 1e-4)       # the rules: 12 m, except on old and on street circuits
                grade = step[:, 1] / flat
                self.assertLess(np.abs(grade).max(), 1.011 * D.CHARACTERS[t["character"]]["grade"])
                n = len(pos)
                grid = np.arange(-44, 45) % n                  # 110 m each side of the line
                self.assertLess(np.abs(grade[grid]).max(), .02)
                lateral = (pos[grid] - pos[0])[:, [0, 2]] @ [step[0, 2] / flat[0], -step[0, 0] / flat[0]]
                self.assertLess(np.abs(lateral).max(), .06)
                i = np.arange(0, n, 2)
                apart = np.linalg.norm(pos[i][:, None, [0, 2]] - pos[i][None][:, :, [0, 2]], axis=2)
                along = np.abs(i[:, None] - i[None])
                self.assertGreaterEqual(apart[np.minimum(along, n - along) > 44].min(), 43.9)

    def test_corners_are_real(self):
        for seed, t in self.tracks.items():
            with self.subTest(seed=seed):
                n, listed = t["sample_count"], list(corners_of(t))
                for c, deg, radius in listed:
                    self.assertFalse(c["type"] != "bend" and deg < 28 and radius < 45, (c, deg, radius))
                zones = t["ext"]["zones"]
                self.assertGreaterEqual(len(zones), 2)
                for z in zones:                           # braking ends in a corner worth passing into
                    ends = [(k, c, deg) for k, (c, deg, _) in enumerate(listed) if c["type"] != "bend" and (c["apex"] - z["i1"] + 6) % n <= n / 2
                            and (z["i1"] - c["i0"] + 8) % n <= (c["i1"] - c["i0"]) % n + 16]
                    turned = [deg + (listed[(k + 1) % len(listed)][1] if c["type"] == "chicane" else 0) for k, c, deg in ends]
                    self.assertGreaterEqual(max(turned, default=0), 44.5, z)

    def test_two_or_three_real_straights(self):
        """Measured on the road itself, like the laps of real circuits: stretches that bend by less than 1/900 per metre."""
        second = []
        for seed, t in self.tracks.items():
            with self.subTest(seed=seed):
                pos = np.array(t["centerline"]["pos"])[:, [0, 2]]
                dead = sorted(m * 2.5 for _, m in Q.runs(np.abs(Q.soft(Q.bending(pos), 7)) < 1 / 900.))
                self.assertGreaterEqual(len(dead), 2)
                self.assertGreater(dead[-2], 250)
                second.append(dead[-2])
        self.assertGreater(np.median(second), 350)

    def test_links_are_not_drawn_with_a_ruler(self):
        """On laps of real circuits a fifth of the road bends too gently to be called a corner."""
        gentle = []
        for t in self.tracks.values():
            k = np.abs(Q.soft(Q.bending(np.array(t["centerline"]["pos"])[:, [0, 2]]), 7))
            gentle.append(np.mean((k > 1 / 2500.) & (k < 1 / 500.)))
        self.assertGreater(np.median(gentle), .12)

    def test_no_fast_corner_leans_the_wrong_way(self):
        """Measured on the finished road with its hills: cars arrive at 125 km/h or less where the road leans out."""
        for seed, t in self.tracks.items():
            with self.subTest(seed=seed):
                line, n, cs = t["centerline"], t["sample_count"], t["ext"]["corners"]
                pos, up, tan = (np.array(line[k]) for k in ("pos", "up", "tangent"))
                v = Q.measure(pos[:, [0, 2]], pos[:, 1], np.array(line["width"]), cs)["trace"]["v"] * 3.6
                fall = np.cross(up, tan)[:, 1]
                for a, c in zip(cs[-1:] + cs[:-1], cs):
                    j = (c["i0"] + np.arange((c["i1"] - c["i0"]) % n + 1)) % n
                    if np.median(fall[j]) * c["dir"] > .005 and c["deg"] > 20:
                        before = (c["i0"] - np.arange(np.clip((c["i0"] - a["i1"]) % n, 10, 60) + 1)) % n
                        self.assertLessEqual(v[np.minimum(before // 2, len(v) - 1)].max(), 126, (c["i0"], c["deg"]))

    def test_the_road_drains_and_banks_by_the_rules(self):
        """Straights fall 1.5 to 3 % to one side, except near the lap's lowest ground and across the start
        area; no corner is banked above 10 %, except the one a seed with "banked" in its signature has."""
        share = []
        for seed, t in self.tracks.items():
            with self.subTest(seed=seed):
                line, n = t["centerline"], t["sample_count"]
                pos, up, tan, w = (np.array(line[k]) for k in ("pos", "up", "tangent", "width"))
                side = np.cross(up, tan)
                bank = np.arcsin(side[:, 1] / np.linalg.norm(side, axis=1))
                bend = np.abs(Q.soft(Q.bending(pos[:, [0, 2]]), 15))
                s = np.arange(n) * 2.5
                near = np.lib.stride_tricks.sliding_window_view(np.concatenate([bend[-40:], bend, bend[:40]]), 81).max(1)
                straight = (near < 1 / 2000.) & (np.minimum(s, s[-1] - s) > 260) & (pos[:, 1] - pos[:, 1].min() > 1.)
                if straight.any():                             # 100 m clear of every bend: it takes the crossfall over well before it shows
                    share.append(np.mean(np.abs(bank[straight]) > .0145))
                    self.assertGreater(share[-1], .8)
                    self.assertGreater(np.median(np.abs(bank[straight])), .0175)
                    self.assertLess(np.abs(bank[straight]).max(), .0305)
                self.assertLess(np.abs(bank[np.minimum(s, s[-1] - s) < 100]).max(), .004)
                self.assertLess(np.abs(bank).max(), .124 if "banked" in t["circuit"]["signature"] else .1005)
                self.assertEqual(w[0], 15)
                self.assertEqual(w[:t["ext"]["corners"][0]["i1"]].min(), 15)       # through the first corner
        self.assertGreater(np.mean(share), .93)

    def test_a_pass_and_an_answer(self):
        """Two stops in a row, each after a real straight, on most of the circuits whose seed wants them."""
        wanted = [t["circuit"]["pair"] for s, t in self.tracks.items() if D.taste_for(s, 0, t["character"])["pair"]]
        self.assertGreaterEqual(sum(wanted), .6 * len(wanted))

    def test_a_corner_that_leans_the_wrong_way(self):
        """Only behind another slow corner, by 1.8 to 3.2 %, and on some circuits, not on all."""
        found = 0
        for seed in range(941000, 941012):
            name = D.character_for(seed)
            for c in D.ranked(seed, 0, name, 0, want=12, tries=600, keep=2)[0]:
                f = D.finish(c, seed, 0, name)
                for s in f["sec"]:
                    if s["dir"] and s["bank"] < 0:
                        found += 1
                        self.assertTrue(-.0325 < s["bank"] < -.0175)
                        self.assertLess(f["v"][int(s["s0"] / f["ds"])] * 3.6, 125.1)
        self.assertTrue(2 <= found <= 16, found)

    def test_signatures(self):
        """Two principles per seed, never both shared with the seed before; most circuits have both."""
        last, made = None, []
        for seed in range(900000, 900600):
            name = D.character_for(seed)
            marks = D.signature_for(seed, name)
            self.assertEqual(len(set(marks)), 2)
            self.assertIn(marks[0], D.PLAN_MARKS)
            self.assertIn(marks[1], D.LAND_MARKS if D.CHARACTERS[name]["climb"] >= .07 else D.PLAN_MARKS)
            self.assertNotEqual(set(marks), last)
            last = set(marks)
        for seed, t in self.tracks.items():
            c = t["circuit"]
            self.assertEqual(tuple(c["marks"]), D.signature_for(seed, t["character"]))
            self.assertLessEqual(set(c["signature"]), set(c["marks"]))
            made.append(len(c["signature"]))
        self.assertGreaterEqual(min(made), 1)
        self.assertGreaterEqual(made.count(2), 11)              # a circuit without both is the last resort

    def test_hills_can_be_felt(self):
        for seed, t in self.tracks.items():
            if t["character"] in ("mountain", "flowing"):
                with self.subTest(seed=seed):
                    y = np.array(t["centerline"]["pos"])[:, 1]
                    self.assertGreater(np.abs(np.roll(y, -16) - y).max() / 40, .070)     # over 40 m; .075 before the hills were drawn for the speeds of the 2026 car

    def test_a_lap_worth_driving(self):
        """Measured with the car of the game: a mix of corners, places to pass, corners to remember."""
        points = [t["circuit"]["quality"] for t in self.tracks.values()]
        self.assertGreater(min(points), 72)
        self.assertGreater(np.median(points), 85)
        for seed, t in self.tracks.items():
            with self.subTest(seed=seed):
                e, line = t["ext"], t["centerline"]
                pos = np.array(line["pos"])
                m = Q.measure(pos[:, [0, 2]], pos[:, 1], np.array(line["width"]), e["corners"])
                self.assertTrue(any(c["v"] >= Q.FAST for c in m["corners"]))     # a fast bend, also one that is flat out
                self.assertLess(m["slow"], .67 * (m["slow"] + m["medium"] + m["fast"]))
                self.assertGreaterEqual(len(m["passing"]), 2)
                self.assertGreater(m["shape"]["st2"], 200)                    # also on the line that is driven
                self.assertLessEqual(m["same"], 7)
                self.assertGreaterEqual(len(Q.remarkable(m)), 3)

    def test_named_corners(self):
        for seed, t in self.tracks.items():
            with self.subTest(seed=seed):
                names = [c["name"] for c in t["ext"]["corners"] if "name" in c]
                self.assertTrue(3 <= len(names) <= 7, names)
                self.assertEqual(len(set(names)), len(names))
                self.assertLessEqual(max(map(len, names)), 32)

    def test_relief(self):
        for seed, t in self.tracks.items():
            with self.subTest(seed=seed):
                y = np.array(t["centerline"]["pos"])[:, 1]
                low, high = D.CHARACTERS[t["character"]]["relief"]
                self.assertTrue(.8 * low <= np.ptp(y) <= 1.25 * high, np.ptp(y))

    def test_one_large_shape_and_few_surprises(self):
        """Most of the height of a lap is one hillside, ridge or valley, and few corners hide behind a crest."""
        share, blind, seen, crests = [], [], 0, 0
        for t in self.tracks.values():
            pos = np.array(t["centerline"]["pos"])
            m = Q.measure(pos[:, [0, 2]], pos[:, 1], np.array(t["centerline"]["width"]), t["ext"]["corners"])
            share.append(m["shape1"]); blind.append(m["blind"])
            seen += t["circuit"]["landmarks"][0]; crests += t["circuit"]["landmarks"][1]
            self.assertLessEqual(m["blind"], 7)
            self.assertLessEqual(Q.blind_stops(m), 1)
        self.assertGreater(np.median(share), .80)
        self.assertGreater(min(share), .55)
        self.assertLessEqual(np.median(blind), 2)
        self.assertGreater(seen, .6 * crests)                   # a bank of people shows where the road goes on

    def test_vertical_loads(self):
        for seed, t in self.tracks.items():
            with self.subTest(seed=seed):
                g = t["circuit"]["gates"]
                self.assertLess(g["crest"], 1.06)               # shares of terrain.vertical_limits()
                self.assertLess(g["dip"], 1.06)

    def test_mesh(self):
        for seed, t in self.tracks.items():
            with self.subTest(seed=seed):
                m, n, e = t["measured"], t["sample_count"], t["ext"]["terrain"]
                self.assertGreater(m["area"], 1e-6)
                self.assertGreater(m["up"], .2)
                self.assertGreater(m["kerb_fall"], .02)         # no level strip end to trip a sliding car
                self.assertLess(e["verts"], 27000)
                self.assertLess(m["tris"] - 22 * n, 52500)      # terrain grid, kerbs and ground quad
                self.assertGreater(m["land_min"], t["ground_y"] + .005)
                np.testing.assert_allclose(m["quad"], t["ground_y"], atol=1e-4)
                pos = np.array(t["centerline"]["pos"])[:, [0, 2]]
                far = np.hypot(*(pos - pos.mean(0)).T).max()
                self.assertLessEqual(e["r1"], far + 135)
                self.assertLessEqual(m["grid_reach"], e["r1"] + .01)

    def test_seam(self):
        for seed, t in self.tracks.items():
            with self.subTest(seed=seed):
                seam = t["measured"]["seam"]
                self.assertEqual(seam["holes"], 0)
                self.assertLess(seam["jump"], .05)
                self.assertLess(seam["over"], 0)

    def test_places_for_people(self):
        for seed, t in self.tracks.items():
            with self.subTest(seed=seed):
                g, e, n = t["circuit"]["gates"], t["ext"], t["sample_count"]
                self.assertTrue(5 <= len(e["banks"]) <= 9)
                self.assertTrue(6 <= len(e["pads"]) <= 9)
                self.assertGreaterEqual(g["bank_slope_min"], 13)
                self.assertLessEqual(g["bank_slope_max"], 19)
                self.assertLess(g["bank_steepest"], 20)
                for b in e["banks"]:
                    self.assertTrue(12.4 <= b["toe"] <= 15 and 30 <= b["len"] <= 70 and 3.5 <= b["rise"] <= 6.1)
                self.assertLess(g["pad_relief"], .2501)
                for p in e["pads"]:
                    self.assertTrue(12.4 <= p["front"] <= 20 and p["len"] >= 40 and p["depth"] >= 18)
                self.assertLess(g["start_relief"], .4)
                for x in e["banks"] + e["pads"]:
                    self.assertTrue(isinstance(x["i"], int) and 0 <= x["i"] < n and x["side"] in (-1, 1))

    def test_barriers_keep_clear(self):
        for seed, t in self.tracks.items():
            with self.subTest(seed=seed):
                self.assertGreaterEqual(t["circuit"]["gates"]["prop_clear_m"], 1.2)
                kinds = {p["type"] for p in t["props"]}
                self.assertIn(0, kinds)
                self.assertEqual(2 in kinds, t["character"] == "street")
                self.assertEqual(openings(t), [])
                at = np.array([p["pos"] for p in t["props"]])[:, [0, 2]]
                apart = np.hypot(*(at[:, None] - at[None]).transpose(2, 0, 1)) + 99 * np.eye(len(at))
                self.assertGreater(apart.min(), 1.0)            # no barrier inside another

    def test_every_place_is_different(self):
        shapes = [outline(t) for t in self.tracks.values()]
        d = [shape_distance(a, b) for i, a in enumerate(shapes) for b in shapes[:i]]
        self.assertGreaterEqual(np.median(d), .28)
        self.assertGreaterEqual(min(d), .12)
        self.assertEqual(len({t["name"] for t in self.tracks.values()}), len(SEEDS))
        self.assertEqual({t["character"] for t in self.tracks.values()}, set(D.CHARACTERS))

    def test_identity(self):
        names, biomes = [], {}
        last = None
        for seed in range(900000, 900600):
            c = D.character_for(seed)
            self.assertNotEqual(c, last)
            last = c
            b = D.biome_for(seed, 0, c)
            biomes.setdefault(c, []).append(b)
            names.append(D.name_for(seed, 0, c, b))
            for word in ("birken", "horst", "eichen"):
                self.assertNotIn(word, names[-1].lower())
        self.assertLessEqual(max(map(len, names)), 26)
        self.assertGreater(len(set(names)), 500)
        everything = sum(biomes.values(), [])
        for b in ("alpine", "eifel", "moab"):
            self.assertGreater(everything.count(b) / len(everything), .15)
        self.assertGreater(biomes["flowing"].count("eifel") / len(biomes["flowing"]), .4)
        self.assertLess(biomes["mountain"].count("eifel") / len(biomes["mountain"]), .25)

    @staticmethod
    def surface_at(blob, at):
        """Where the surface chunk begins: behind the circuit's own data. The tyres' and their life's follow, and the file ends."""
        seen, o = [], at
        while o + 8 <= len(blob):
            magic, size = struct.unpack_from("<II", blob, o)
            seen.append(magic)
            o += 8 + size
        return at if seen == [SRF1_MAGIC, TYR1_MAGIC, LIF1_MAGIC] and o == len(blob) else -1

    def test_chunk(self):
        for seed, t in self.tracks.items():
            with self.subTest(seed=seed):
                blob = self.blobs[seed]
                s, v, f = struct.unpack_from("<III", blob, 16)
                checkpoints = struct.unpack_from("<H", blob, 6)[0]
                at = 28 + 40 * s + 4 * checkpoints + 12 * v + 12 * f + 12
                props = struct.unpack_from("<I", blob, at)[0]
                at += 4 + 36 * props
                magic, size = struct.unpack_from("<II", blob, at)
                self.assertEqual((struct.unpack_from("<H", blob, 4)[0], magic, at + 8 + size), (3, TRX1_MAGIC, self.surface_at(blob, at + 8 + size)))
                self.assertEqual(size % 4, 0)
                self.assertLessEqual(size, 262144)
                e = json.loads(blob[at + 8:at + 8 + size].decode("utf-8"))
                self.assertEqual(e, t["ext"])
                self.assertEqual((e["v"], e["seed"], e["terrain"]["cell"]), (1, seed, 12.5))
                self.assertLess(e["terrain"]["r0"], e["terrain"]["r1"])
                self.assertTrue(e["zones"] and e["corners"])
                for c in e["corners"]:
                    self.assertIn(c["type"], CORNER_TYPES)
                    self.assertIn(c["dir"], (-1, 1))
                    self.assertTrue(all(isinstance(c[k], int) and 0 <= c[k] < s for k in ("i0", "apex", "i1")))
                    self.assertLessEqual((c["apex"] - c["i0"]) % s, (c["i1"] - c["i0"]) % s)

    def test_tracks_without_the_chunk_pack_as_before(self):
        t = dict(self.tracks[SEEDS[0]], terrain=dict(vertices=[[0, 0, 0]] * 3, triangles=[[0, 1, 2]]))
        whole = pack(t)
        t.pop("ext")
        whole = whole[:4] + struct.pack("<H", 2) + whole[6:]     # but for its format number
        t.pop("surface")
        self.assertTrue(whole.startswith(pack(t)))
        self.assertEqual(len(pack(t)), 28 + 40 * t["sample_count"] + 12 + 36 + 12 + 12 + 4 + 36 * len(t["props"]))

    def test_a_circuit_that_lacks_something_is_the_last_resort(self):
        """Candidates with both principles are built first, those that the game's own check rejects are passed over, and
        only after SEARCH batches without success comes one that lacks a principle."""
        def search(whole, faults, blind=()):
            asked = []
            plan = lambda batch, t: dict(batch=batch, whole=True, score=0., **{"try": t})
            both = lambda cand: cand["try"] in whole.get(cand["batch"], ())
            with mock.patch.multiple(
                    B, lay=lambda cand, *rest: (dict(signature=["mark"] * (1 + both(cand)), ambush=cand["try"] in blind),) if rest[-1] == 0 else None,
                    _worth=lambda laid, cand, wanted: (float(cand["try"]), both(cand)),
                    build=lambda laid, cand, *rest: ((cand["batch"], cand["try"]), [], {}), export=lambda built, *rest: built), \
                    mock.patch.object(D, "ranked", lambda seed, variant, name, batch: ([plan(batch, t) for t in range(3)], {})):
                got = B.generate_designer(1, 0, "flowing", check=lambda t: asked.append(t) or faults.get(t, []))
            return got, asked
        self.assertEqual(search({0: (0, 1)}, {}), ((0, 1), [(0, 1)]))
        self.assertEqual(search({0: (0, 1)}, {(0, 1): ["a post in a board"]}), ((0, 0), [(0, 1), (0, 0)]))
        self.assertEqual(search({2: (0,)}, {})[0], (2, 0))
        self.assertEqual(search({}, {})[0], (0, 2))
        self.assertEqual(search({0: (0, 1)}, {}, blind=(1,))[0], (0, 0))      # a first stop behind a crest comes after better ones

    def test_older_modes_are_unchanged(self):
        self.assertEqual(self.old, OLD)


if __name__ == "__main__":
    unittest.main()
