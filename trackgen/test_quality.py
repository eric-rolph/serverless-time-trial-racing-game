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


class Quality(unittest.TestCase):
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
        text = (HERE.parent / "worker/public/js/car-data.js").read_text(encoding="utf-8")
        self.assertIn(f'export const KERNEL = "{Q.KERNEL}";', text)
        self.assertIn(f"export const SPEED_STEP = {Q.STEP};", text)
        self.assertEqual(Q.VMAX, float(text.split("topSpeed: ", 1)[1].split(",", 1)[0]))
        for name, table in (("export const ACCEL = ", Q.ACCEL), ("dry: ", Q.BRAKE), ("LATERAL = {\n  dry: ", Q.LATERAL)):
            at = text.replace("\r\n", "\n").split(name, 1)[1]
            self.assertEqual(tuple(json.loads(at[:at.index("]") + 1])), tuple(float(x) for x in table), name)

    def test_score_prefers_the_better_lap(self):
        """The old circuits were made for a slower car; the oval has nothing to offer at all."""
        q, corners = stadium_oval()
        oval = Q.score(Q.measure(q, np.zeros(len(q)), np.full(len(q), 13.0), corners), "flowing")[0]
        real = Q.judge(TRACKS / "rot-916937" / "track.bin")[1]
        self.assertLess(oval + 20, real)
        self.assertTrue(0 <= oval < real <= 100)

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

            def run():
                out = subprocess.run([sys.executable, str(HERE / "circuit_quality.py"), "--pick", "--before", str(old),
                                      str(t / "v0" / "rot-1"), str(t / "v1" / "rot-1")], check=True, capture_output=True, text=True, encoding="utf-8").stdout
                return [json.loads(x) for x in out.splitlines()]

            rows = run()
            self.assertEqual([Path(r["folder"]).parent.name for r in rows], ["v0", "v1"])
            shutil.copytree(t / "v0" / "rot-1", old / "rot-00")
            again = run()
            mine = next(r for r in again if Path(r["folder"]).parent.name == "v0")
            self.assertGreater(mine["less"], 15)
            self.assertAlmostEqual(mine["total"], mine["points"] - mine["less"], places=1)

    def test_every_character_has_targets(self):
        self.assertEqual(set(Q.TARGETS), set(D.CHARACTERS))
        self.assertEqual(sum(Q.WEIGHTS.values()), 100)


if __name__ == "__main__":
    unittest.main()
