#!/usr/bin/env python3
"""Tests of circuit_import.py: what it tells an author, and that the example becomes a circuit. Needs numpy only; the
checks with the game's own code (Node.js) run in the last test when Node.js is there."""
import json
import math
import pathlib
import shutil
import struct
import sys
import unittest

import numpy as np

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import circuit_import as I
import surface_map as S
from pack_track import pack

EXAMPLE = pathlib.Path(__file__).resolve().parent / "examples" / "larkfold.json"


def drawing(**other):
    return {**json.loads(EXAMPLE.read_text(encoding="utf-8")), **other}


def said(d):
    """The problems of a drawing, as one text. Empty: there are none."""
    try:
        I.road(I.read(d if isinstance(d, str) else json.dumps(d)))
    except I.Problems as e:
        return "\n".join(e.args)
    return ""


def moved(work):
    """The example with its points changed: work(array [n, 5])."""
    p = np.array(drawing()["points"]); return drawing(points=np.round(work(p), 3).tolist())


class TheFile(unittest.TestCase):
    def test_the_example_is_fine(self):
        self.assertEqual(said(drawing()), "")

    def test_other_files(self):
        for text in ("", "[]", "null", "{}", '{"format":"apex-circuit/2"}', "[" * 100_000, "\x00"):
            self.assertTrue(said(text), text[:20])

    def test_settings(self):
        for other, word in ((dict(name=""), "name"), (dict(name="x" * 27), "26"), (dict(name="<b>"), "name"), (dict(landscape="moon"), "landscape"), (dict(character="street"), "character"),
                            (dict(pits="up"), "pits"), (dict(width=3), "width"), (dict(start=[1]), "start"), (dict(corners=[dict(at=[0, 0], kerb="high")]), "kerb"), (dict(corners=[7]), "Corner 0"),
                            (dict(points=[[0, 0, 0, 12, 0]] * 3), "points"), (dict(points=[[0, 0, 0, 12]] * 30), "Point 0")):
            self.assertIn(word, said(drawing(**other)))

    def test_numbers(self):
        for v in (float("nan"), float("inf"), 1e300, "1", None, True):
            d = drawing(); d["points"][5][2] = v
            self.assertIn("Point 5", said(d))


class TheRoad(unittest.TestCase):
    """Each message names the place and what to change."""

    def test_length_and_closing(self):
        self.assertIn("between 2,000 and 6,000 m", said(moved(lambda p: p * [.1, .1, 1, 1, 1])))
        self.assertIn("not closed", said(moved(lambda p: p[:1500])))

    def test_width(self):
        def narrow(p):
            p[900:910, 3] = 8; return p
        self.assertRegex(said(moved(narrow)), r"The road at [\d,]+ m is 8\.0 m wide, which is too narrow\. It needs 10 m\.")

    def test_tight_corner(self):
        def kink(p):
            p[900:904, :2] += 7; return p
        text = said(moved(kink))
        self.assertRegex(text, r"The corner at [\d,]+ m is tighter than 1\d m: its radius is \d+ m\. Open it")

    def test_steep_and_banked(self):
        self.assertRegex(said(moved(lambda p: p * [1, 1, 5, 1, 1])), r"The road at [\d,]+ m (climbs|falls) \d+ %\. The most is 13 %\.")
        self.assertRegex(said(moved(lambda p: p * [1, 1, 1, 1, 3])), r"The banking at [\d,]+ m is 12\.0 degrees\. The most is 7\.")

    def test_start(self):
        self.assertIn("straight for 135 m", said(drawing(start=[530, 190])))
        self.assertIn("away from the road", said(drawing(start=[-900, 0])))

    def test_crossing(self):
        t = np.linspace(0, 2 * math.pi, 1200, endpoint=False)
        eight = np.column_stack([500 * np.sin(t), 400 * np.sin(2 * t), 0 * t, 12 + 0 * t, 0 * t])
        self.assertIn("crosses itself", said(drawing(points=np.round(eight, 3).tolist(), corners=[], start=None)))


class TheTrack(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.node = bool(shutil.which("node"))
        game = I._game if cls.node else lambda track: (pack(track), [], {})
        cls.blob, cls.track, cls.notes, cls.report = I.build(I.read(EXAMPLE.read_text(encoding="utf-8")), game=game)
        cls.back = S.read_track(cls.blob); cls.map = S.decode(cls.back["chunks"][S.SRF1_MAGIC])

    def test_it_is_a_version_3_circuit_with_the_authors_words(self):
        self.assertEqual(struct.unpack_from("<H", self.blob, 4)[0], 3)
        ext = self.back["track"]["ext"]
        self.assertEqual((ext["name"], ext["biome"], ext["pits"]), ("Larkfold", "eifel", -1))
        self.assertEqual({c["name"] for c in ext["corners"] if "name" in c}, {"Millstone", "High Fold", "Sheepwash", "Lark Bend"})
        self.assertLess(len(ext["name"]), 27); self.assertEqual(self.notes, ["The start straight was widened to 15 m for the grid."])

    def test_the_road_is_the_drawn_one(self):
        rows = np.array(drawing()["points"]); road = np.array(self.track["centerline"]["pos"])[:, [0, 2]] * [1, -1]
        # the game puts the middle of the lap at its origin: compare around the middle of each
        line = rows[:, :2]; step = np.hypot(*(np.roll(line, -1, 0) - line).T); mid = ((line + np.roll(line, -1, 0)) / 2 * step[:, None]).sum(0) / step.sum()
        far = np.sqrt((((road - road.mean(0))[::10, None] - (line - mid)[None]) ** 2).sum(-1)).min(1)
        self.assertLess(far.max(), 1.6)

    def test_banking_leans_as_drawn(self):
        """+4 degrees at High Fold lowers the right edge, on the inside of that right-hander."""
        c = next(c for c in self.back["track"]["ext"]["corners"] if c.get("name") == "High Fold"); cl = self.track["centerline"]
        side = np.cross(cl["up"][c["apex"]], cl["tangent"][c["apex"]])              # to the left
        self.assertEqual(c["dir"], -1); self.assertAlmostEqual(math.degrees(math.asin(side[1])), 4, delta=.3)

    def test_kerbs_and_gravel_lie_where_they_were_asked_for(self):
        corners = {c["name"]: c for c in self.back["track"]["ext"]["corners"] if "name" in c}; n = self.back["samples"]
        def kinds(name):
            c = corners[name]; out = set(); gravel = False
            for i in range(c["i0"], c["i1"]):
                for _, m, p in self.map["stations"][i % n]["bands"]:
                    out |= {p} if m == S.MATERIAL["kerb"] else set(); gravel |= m == S.MATERIAL["gravel"]
            return out, gravel
        self.assertEqual(kinds("High Fold"), ({S.KERB_RUMBLE}, True)); self.assertEqual(kinds("Lark Bend")[1], False)
        self.assertIn(S.KERB_SAUSAGE, kinds("Sheepwash")[0]); self.assertEqual(kinds("Millstone")[1], True)

    def test_the_game_takes_it(self):
        if not self.node:
            self.skipTest("Node.js is not here")
        self.assertTrue(self.report["ok"]); self.assertTrue(self.report["replay"]["same"])


if __name__ == "__main__":
    unittest.main()
