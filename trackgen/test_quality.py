"""Run python trackgen/test_quality.py. Needs numpy only; a few seconds."""

import json
import math
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

import numpy as np

import circuit_designer as D
import circuit_quality as Q

HERE = Path(__file__).resolve().parent
TRACKS = HERE.parent / "assets" / "tracks"
QUICKEST_916939 = 80.5                        # seconds: tools/crest-check.mjs assets/tracks/rot-916939/track.bin


def stadium_oval(straight=700.0, radius=60.0, step=2.5):
    """Two straights and two half circles, with its two corners."""
    arc = math.pi * radius
    lap = 2 * (straight + arc)
    n = int(round(lap / step))
    s = np.arange(n) * lap / n
    p = np.zeros((n, 2))
    for k, t in enumerate(s):
        way, t = (1, t) if t < straight + arc else (-1, t - straight - arc)
        turn = max(0.0, t - straight) / radius
        x, z = min(t, straight) - straight / 2 + radius * math.sin(turn), -radius * math.cos(turn)
        p[k] = way * x, way * z
    a, b = int(straight / step), int((straight + math.pi * radius) / step)
    corner = dict(dir=1, deg=180.0, r=radius, type="single")
    return p, [dict(corner, i0=a, i1=b), dict(corner, i0=2 * a + (b - a), i1=n - 1)]


def stadium_oval_lap():
    q, corners = stadium_oval()
    return q, 12 * np.sin(np.arange(len(q)) / len(q) * 2 * math.pi), np.full(len(q), 13.0), corners


class Quality(unittest.TestCase):
    def test_a_guest_counts_for_the_days_it_was_on(self):
        files = [Path(f"rot-{n}/track.bin") for n in (916939, 970009, 916937, 916941, 916938, 916940)]
        names = lambda count: [f.parent.name[4:] for f in Q.latest(files, count, "916939 970009\r\n")]
        self.assertEqual(names(3), ["916941", "916940", "970009"])
        self.assertEqual(names(9), ["916941", "916940", "970009", "916939", "916938", "916937"])

    def test_the_line_is_quicker_than_the_middle_of_the_road(self):
        for q, room in ((stadium_oval()[0], 5.0), (Q.read_bin(TRACKS / "rot-916937" / "track.bin")[0], 4.5)):
            q = q[:len(q) // 2 * 2:2]
            t = np.roll(q, -1, 0) - np.roll(q, 1, 0)
            t /= np.hypot(*t.T)[:, None]
            side = np.column_stack([t[:, 1], -t[:, 0]])

            def lap(off):
                p = q + side * off[:, None]
                step = np.hypot(*(np.roll(p, -1, 0) - p).T)
                v = Q.drive(Q.soft(Q.bending(p), 3), np.zeros(len(q)), np.zeros(len(q)), step)[0]
                return (step / v).sum()

            off = Q.racing_line(q, side, np.full(len(q), room))
            self.assertLessEqual(np.abs(off).max(), room + 1e-9)
            self.assertGreater(np.abs(off).max(), .9 * room)
            self.assertLess(lap(off), .96 * lap(np.zeros(len(q))))
            least = Q.racing_line(q, side, np.full(len(q), room), norm=2.)          # the line of least bending turns in too early
            self.assertLess(lap(off), lap(least) * (.99 if len(q) > 600 else 1.001))

    def test_one_large_shape_or_many_hills(self):
        s = np.linspace(0, 2 * math.pi, 800, endpoint=False)
        self.assertGreater(Q.one_shape(20 * np.sin(s) + np.sin(9 * s)), .95)
        self.assertLess(Q.one_shape(5 * np.sin(s) + 5 * np.sin(7 * s)), .55)
        slope = np.full(800, 5.)                                                   # 4 km, a 5 m step
        z = .4 * np.sin(8 * s)
        self.assertEqual(Q.swings((np.roll(z, -1) - z) / slope, 5.), 0)            # a swing of 1 % is not felt
        z = 12 * np.sin(8 * s)
        self.assertAlmostEqual(Q.swings((np.roll(z, -1) - z) / slope, 5.), 16, delta=1)
        self.assertAlmostEqual(Q.waves(z), 16, delta=1)                            # eight hills of 24 m
        self.assertLessEqual(Q.waves(20 * np.sin(s) + 1.2 * np.sin(20 * s)), 2)       # small waves on a hillside are not counted
        crest = 8 * np.exp(-((np.arange(800) - 400) * 5. / 60) ** 2)               # a brow of 8 m hides what lies behind it
        hidden = Q.unseen(crest, 5.)
        self.assertGreater(hidden[380:396].max(), 60)
        self.assertEqual(hidden[:350].max(), 0)
        self.assertEqual(hidden[420:].max(), 0)

    def test_a_stop_behind_a_crest_is_noticed(self):
        """Of the first two heavy stops only: that is where a full field arrives side by side."""
        q, corners = stadium_oval()
        n = len(q)
        flat = Q.measure(q, np.zeros(n), np.full(n, 13.), corners)
        self.assertEqual(Q.blind_stops(flat), 0)
        at = 2 * flat["zones"][0]["at"]
        brow = 7 * np.exp(-(((np.arange(n) - at + n // 2) % n - n // 2) * 2.5 / 55) ** 2)
        self.assertGreaterEqual(Q.blind_stops(Q.measure(q, brow, np.full(n, 13.), corners)), 1)

    def test_the_judge_is_as_quick_as_the_quickest_lap_in_the_game(self):
        """tools/crest-check.mjs drove the live circuit of the 2026 car as hard as the controller can hold it on the
        road. The judge's lap is within 5 % of that, so its speeds are speeds that a player meets."""
        m = Q.judge(TRACKS / "rot-916939" / "track.bin")[0]
        self.assertAlmostEqual(m["lap"] / QUICKEST_916939, 1., delta=.05)

    def test_speeds_follow_the_car(self):
        q, corners = stadium_oval()
        m = Q.measure(q, np.zeros(len(q)), np.full(len(q), 13.0), corners)
        apex = m["corners"][0]["v"] / 3.6
        # v = sqrt(grip * r) for a line that keeps inside the road
        grip = np.interp(apex, np.arange(len(Q.LATERAL)) * 5.0, Q.LATERAL) * Q.DRIVER
        self.assertTrue(math.sqrt(grip * 54) < apex < math.sqrt(grip * 66), apex)
        self.assertEqual(len(m["passing"]), 2)
        self.assertGreater(m["top"], 240)
        hill = 12 * np.sin(np.arange(len(q)) / len(q) * 2 * math.pi)
        self.assertGreater(Q.measure(q, hill, np.full(len(q), 13.0), corners)["relief"], 23)

    def test_tables_match_the_game(self):
        # The generator draws circuits for the car of 2026, the second one of the game's file
        text = (HERE.parent / "worker/public/js/car-data.js").read_text(encoding="utf-8")
        self.assertIn(f'export const KERNEL = "{Q.KERNEL}";', text)
        self.assertIn(f"export const SPEED_STEP = {Q.STEP};", text)
        self.assertEqual(Q.VMAX, float(text.split("  2026: {", 1)[1].split("topSpeed: ", 1)[1].split(",", 1)[0]))
        for name, table in (("    accel: ", Q.ACCEL), ("    braking: {\n      dry: ", Q.BRAKE), ("    lateral: {\n      dry: ", Q.LATERAL)):
            at = text.replace("\r\n", "\n").split("  2026: {", 1)[1].split(name, 1)[1]
            self.assertEqual(tuple(json.loads(at[:at.index("]") + 1])), tuple(float(x) for x in table), name)

    def test_score_prefers_the_better_lap(self):
        """A lap told as a story beats the circuits of the old generator, whose links all bend, and the oval,
        which has nothing to offer at all. Half of the points are for what laps of real circuits have."""
        q, corners = stadium_oval()
        oval = Q.score(Q.measure(q, np.zeros(len(q)), np.full(len(q), 13.0), corners), "flowing", hills=False)[0]
        old = Q.judge(TRACKS / "rot-916938" / "track.bin")
        laps = []
        for seed in (941000, 941001, 941002):               # few candidates each, so the one in the middle counts
            plan = D.ranked(seed, 0, "flowing", 0, want=12, tries=400, keep=1, driven=6)[0][0]
            told = Q.measure(plan["q"], np.zeros(len(plan["q"])), np.full(len(plan["q"]), 13.0), [])
            laps.append((*Q.score(told, "flowing", hills=False), told))
        new, parts, told = sorted(laps, key=lambda x: x[0])[1]
        self.assertLess(max(oval, Q.score(old[0], "flowing", hills=False)[0]) + 12, new)
        self.assertTrue(0 <= oval < new <= 100)
        self.assertGreater(parts["straights"], old[2]["straights"] + .3)
        self.assertGreater(told["shape"]["st2"], 300)
        self.assertLess(old[0]["shape"]["st2"], 150)

    def test_the_lap_is_read_as_corners_and_straights(self):
        """lap_shape() on a lap whose numbers are known: two half circles of 60 m and two straights of 700 m."""
        q, corners = stadium_oval()
        sh = Q.measure(q, np.zeros(len(q)), np.full(len(q), 13.0), corners)["shape"]
        self.assertEqual((sh["n"], sh["stops"], sh["fastcor"]), (2, 2, 0))
        self.assertAlmostEqual(sh["turn_km"], 360 / 1.777, delta=12)
        self.assertTrue(540 < sh["st2"] <= sh["straight"] < 700)
        self.assertEqual(sh["st3"], 0)
        self.assertEqual(sh["flip"], 0)
        for c in sh["cs"]:
            self.assertAlmostEqual(c["deg"], 190, delta=12)      # the line turns in a little early and unwinds late
            self.assertTrue(95 < c["v"] < 122 and .55 < c["even"] < .75)

    def test_a_pass_and_an_answer(self):
        """Two heavy stops in a row count as a pair when the second comes 5 to 13 s after the first."""
        def lap(between):
            turn, n = math.pi * 30, int(between / 2.5)
            p, h, pts = np.zeros(2), 0., []
            for run, bend in ((900, 1), (between, 1), (900, 1), (between, 1)):
                for length, k in ((run, 0.), (turn, 1 / 60.)):
                    for _ in range(int(round(length / 2.5))):
                        pts.append(p.copy()); h += k * 2.5; p = p + 2.5 * np.array([math.cos(h), math.sin(h)])
            q = np.array(pts); q = q[:len(q) // 2 * 2]
            return Q.measure(q, np.zeros(len(q)), np.full(len(q), 13.), [])
        self.assertEqual(lap(380)["pairs"], 2)
        self.assertNotIn("answer", Q.principles(lap(110)))
        self.assertIn("answer", Q.principles(lap(380)))

    def test_the_nearest_likeness_is_the_same_map(self):
        q, _ = stadium_oval()
        a = np.array([[.6, -.8], [.8, .6]])
        self.assertLess(Q.likeness(Q.outline(q), Q.outline(3 * q @ a)), 1e-3)
        other = Q.read_bin(TRACKS / "rot-916937" / "track.bin")[0]
        self.assertGreater(Q.likeness(Q.outline(q), Q.outline(other)), .1)

    def test_pick(self):
        """The rotation's comparison: best first, less for a map that was just used, and no old file stops it."""
        with tempfile.TemporaryDirectory() as t:
            t = Path(t)
            for v, name in (("v0", "rot-916937"), ("v1", "gp")):
                (t / v / "rot-1").mkdir(parents=True)
                shutil.copy(TRACKS / name / "track.bin", t / v / "rot-1" / "track.bin")
            old = t / "old"
            (old / "rot-0").mkdir(parents=True)
            (old / "rot-0" / "track.bin").write_bytes(b"broken")

            def run(*flags):
                out = subprocess.run([sys.executable, str(HERE / "circuit_quality.py"), "--pick", "--before", str(old),
                                      *flags, str(t / "v0" / "rot-1"), str(t / "v1" / "rot-1")], check=True, capture_output=True, text=True, encoding="utf-8").stdout
                return [json.loads(x) for x in out.splitlines()]

            rows = run()
            self.assertEqual([Path(r["folder"]).parent.name for r in rows], ["v0", "v1"])
            shutil.copytree(t / "v0" / "rot-1", old / "rot-00")
            again = run()
            mine = next(r for r in again if Path(r["folder"]).parent.name == "v0")
            self.assertGreater(mine["less"], 15)
            self.assertAlmostEqual(mine["total"], mine["points"] - mine["less"], places=1)
            self.assertNotIn("sequenceCredit", mine)
            comparison = run("--sequences-v1")
            same = next(r for r in comparison if r["folder"] == mine["folder"])
            self.assertGreaterEqual(same["pairs"], 2)
            self.assertEqual((same["repetition"], same["traceMatch"], same["sequenceCredit"]), (1., 1., 0.))
            self.assertTrue(same["similar"])
            self.assertEqual(run(), again)

    def test_every_character_has_targets(self):
        self.assertEqual(set(Q.TARGETS), set(D.CHARACTERS))
        self.assertEqual({k for k in Q.score(Q.measure(*stadium_oval_lap()), "power")[1]}, set(Q.WEIGHTS))      # shares: score() divides by their sum
        for part in Q.score(Q.measure(*stadium_oval_lap()), "power")[1].values():
            self.assertTrue(0 <= part <= 1)

    def test_braking_pairs_use_the_road_and_wrap_at_the_line(self):
        def turn(at, direction, degrees=90):
            return dict(at=at, dir=direction, deg=degrees, r=40, type="single", flat=False, v=96)

        def brake(at, speed):
            return dict(at=at, len=4, v0=speed, v1=96, climb=-.05)

        m = dict(corners=[turn(5, 1), turn(30, -1), turn(48, -1), turn(91, 1, 15), turn(95, -1)],
                 zones=[brake(26, 240), brake(28, 230), brake(44, 140), brake(91, 255)],
                 trace=dict(v=np.full(100, 25.), mean=5., k=np.sin(np.arange(100) / 10.) / 40, slope=np.zeros(100)))
        pairs = Q.braking_pairs(m)
        self.assertEqual(len(pairs), 2)   # one anchor per turn, ignore the lift and the small kink
        self.assertEqual(pairs[-1][0][:2], (-1, 1))
        self.assertAlmostEqual(pairs[-1][1], 2.)  # 50 m across the line
        self.assertEqual(Q.repetition(pairs, pairs[::-1]), (1., 1.))
        self.assertEqual(Q.repetition(pairs, [pairs[0]])[0], .5)
        self.assertEqual(Q.repetition(pairs, []), (0., 0.))
        kind, gap, trace = pairs[-1]
        self.assertEqual(Q.repetition([(kind, gap * 2, trace)], pairs), (0., 1.))
        m["corners"][0]["dir"] *= -1
        self.assertEqual(Q.repetition(Q.braking_pairs(m), pairs), (.5, 1.))
        m["corners"][0]["dir"] *= -1
        m["trace"]["slope"] += .08
        repeated, match = Q.repetition(Q.braking_pairs(m), pairs)
        self.assertEqual(repeated, 1.)
        self.assertLess(match, 1.)

    def test_only_a_close_alternative_can_earn_a_sequence_credit(self):
        def row(name, total, repeat, points=85, passing=2, pairs=4, trace=.4, similar=False):
            return dict(name=name, total=total, points=points, passing=passing,
                        repetition=repeat, pairs=pairs, traceMatch=trace, similar=similar)

        best = row("familiar", 83, .75, trace=.8)
        change = row("different", 82, .40)
        rows = [best, change, row("weaker", 82.9, 0, points=82.9),
                row("lost pass", 82.8, .0, passing=1), row("unknown", 82.7, 0, pairs=1),
                row("same driving trace", 82.6, .2, trace=.8), row("repeated map", 82.5, .1, similar=True)]
        Q.credit_variety(rows)
        self.assertEqual(max(rows, key=lambda r: r["total"])["name"], "different")
        self.assertEqual(change["sequenceCredit"], 3.)
        self.assertEqual([r["sequenceCredit"] for r in rows if r is not change], [0.] * 6)


if __name__ == "__main__":
    unittest.main()
