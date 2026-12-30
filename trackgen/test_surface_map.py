"""Run python trackgen/test_surface_map.py. The surface map the generator writes into a version 3 track."""

import gzip
import os
import struct
import unittest
from pathlib import Path

import numpy as np

import surface_map as S
from generate_practice import generate
from pack_track import pack

ROOT = Path(__file__).resolve().parents[1]
TRACKS = ROOT / "assets" / "tracks"
STORED = ("club", "gp", "rot-916936", "rot-916937", "rot-916938", "rot-916939")
BINDING = ["asphalt", "asphalt-new", "asphalt-coarse", "asphalt-polished", "concrete", "paint", "kerb", "turf", "run-off",
           "run-off-abrasive", "grass", "gravel", "sand", "dirt", "grass-grid", "cobbles", "metal", "paint-road"]


def stored(name):
    return gzip.decompress((S.FIXTURES / f"{name}.srf1.gz").read_bytes())


class Materials(unittest.TestCase):
    def test_names_are_the_binding_ones(self):
        self.assertEqual(S.NAMES, BINDING)

    def test_every_material_can_be_shown_and_heard(self):
        looks = (ROOT / "worker/public/js/surface-looks.js").read_text(encoding="utf-8")
        known = set(looks.split("const LOOKS = {")[1].split("};")[0].replace('"', " ").replace(":", " ").split()) | {"marking", "kerb"}
        stand_ins = []
        for m in S.TABLE["materials"]:
            with self.subTest(material=m["name"]):
                self.assertIn(m["picture"], known)
                self.assertTrue(m["sound"] and all(m["sound"]))
                stand_ins += [f"{m['name']}: picture {m['picture']}"] * m["pictureStandIn"] + [f"{m['name']}: sound {m['sound'][0]}"] * m["soundStandIn"]
        # The stand-ins are a list to work off, and nothing may join it unseen.
        self.assertEqual(stand_ins, [
            "asphalt-polished: picture asphalt-new", "asphalt-polished: sound freshAsphalt", "run-off-abrasive: picture run-off",
            "grass-grid: picture grass", "grass-grid: sound concrete", "cobbles: picture concrete", "cobbles: sound coarseAsphalt",
            "metal: picture concrete", "metal: sound paint", "paint-road: picture marking", "paint-road: sound paint"])

    def test_grip_follows_the_texture_where_the_table_says_so(self):
        law = S.TABLE["textureLaw"]
        for m in S.TABLE["materials"]:
            if m["law"]:
                self.assertAlmostEqual(m["grip"], 1 + law["slope"] * (m["texture"] - law["reference"]), delta=0.0051, msg=m["name"])


class Chunks(unittest.TestCase):
    def test_the_stored_chunks_are_what_the_generator_writes(self):
        for name in STORED:
            with self.subTest(name=name):
                raw = (TRACKS / name / "track.bin").read_bytes()
                self.assertEqual(S.upgrade(raw)[len(raw):], stored(name))

    def test_every_map_is_one_the_kernel_takes(self):
        for name in STORED:
            with self.subTest(name=name):
                raw = (TRACKS / name / "track.bin").read_bytes()
                width = S.read_track(raw)["track"]["centerline"]["width"]
                m = S.decode(S.read_track(S.upgrade(raw))["chunks"][S.SRF1_MAGIC])
                self.assertEqual(m["features"], S.FEATURE_SURFACE)
                self.assertEqual(len(m["stations"]), len(width))
                used = set()
                for i, st in enumerate(m["stations"]):
                    half = float(width[i]) / 2
                    edges = [st["left"]] + [b[0] for b in st["bands"]]
                    self.assertTrue(1 <= len(st["bands"]) <= S.MAX_BANDS)
                    self.assertTrue(all(a - b >= 0.0099 for a, b in zip(edges, edges[1:])), f"station {i}: {edges}")
                    # The road itself is asphalt and paint, the limits lie on the line or behind a kerb
                    for (right, mat, _), left in zip(st["bands"], edges):
                        used.add(S.NAMES[mat])
                        if left <= half - 0.33 and right >= -(half - 0.33):
                            self.assertIn(S.NAMES[mat], ("asphalt", "asphalt-new", "asphalt-coarse"), f"station {i}")
                    for limit in (st["limit_left"], st["limit_right"]):
                        self.assertTrue(abs(limit - (half - S.LINE_OUT)) < 0.011 or abs(limit - (half + S.KERB_WIDTH)) < 0.011)
                    self.assertGreaterEqual(st["left"], st["limit_left"] + 0.49)
                    self.assertLessEqual(edges[-1], -st["limit_right"] - 0.49)
                    self.assertLessEqual(st["left"], half + S.SHOULDER + 0.011)
                self.assertTrue({"asphalt", "paint", "kerb", "turf"} <= used, used)
                self.assertTrue(set(np.unique(m["grid"]["cells"])) <= set(range(len(S.NAMES))))

    def test_bands_of_eight_metres_never_fold_on_the_stored_circuits(self):
        for name in ("rot-916936", "rot-916939"):
            with self.subTest(name=name):
                cl = S.read_track((TRACKS / name / "track.bin").read_bytes())["track"]["centerline"]
                g = S.geometry(cl["pos"], cl["up"], cl["tangent"], cl["width"])
                self.assertEqual(float(S.fold_depth(g, S.SHOULDER, 0.5).min()), S.SHOULDER)
                self.assertLess(float(S.fold_depth(g, 30.0, 1.0).min()), 20.0)      # deeper bands would


class Files(unittest.TestCase):
    def test_upgrade_keeps_every_byte_of_version_2(self):
        raw = (TRACKS / "rot-916939" / "track.bin").read_bytes()
        v3 = S.upgrade(raw, S.FEATURE_SURFACE | S.FEATURE_CONTROLS)
        self.assertEqual(v3[:4] + v3[6:len(raw)], raw[:4] + raw[6:])
        self.assertEqual(struct.unpack_from("<H", v3, 4)[0], 3)
        r = S.read_track(v3)
        self.assertEqual(list(r["chunks"]), [S.TRX1_MAGIC, S.SRF1_MAGIC])          # the game reads TRX1 first
        self.assertEqual(struct.unpack_from("<HHI", r["chunks"][S.SRF1_MAGIC], 0), (S.FORMAT, S.EDITION, 3))
        self.assertTrue(all(len(c) % 4 == 0 for c in r["chunks"].values()))
        with self.assertRaises(SystemExit):
            S.upgrade(v3)

    def test_a_track_with_the_tyre_of_version_3_names_its_tyres(self):
        raw = (TRACKS / "rot-916939" / "track.bin").read_bytes()
        every = S.FEATURE_SURFACE | S.FEATURE_CONTROLS | S.FEATURE_CAR2 | S.FEATURE_TYRE2
        r = S.read_track(S.upgrade(raw, every))
        self.assertEqual(list(r["chunks"]), [S.TRX1_MAGIC, S.SRF1_MAGIC, S.TYR1_MAGIC])
        t = S.read_tyres(r["chunks"][S.TYR1_MAGIC])
        self.assertTrue(1 <= t["hard"] < t["medium"] < t["soft"] <= 5)
        # A quarter of this mountain road is old, open asphalt: the harder three, at a higher minimum.
        self.assertEqual(t, dict(hard=1, medium=2, soft=3, min_front=182, min_rear=172))
        gp = (TRACKS / "gp" / "track.bin").read_bytes()
        self.assertEqual(S.read_tyres(S.read_track(S.upgrade(gp, every))["chunks"][S.TYR1_MAGIC]), S.TYRE_REFERENCE)
        # Without the tyre bit the file names no tyres, and its other bytes are the same.
        plain = S.upgrade(raw, every & ~S.FEATURE_TYRE2)
        self.assertNotIn(S.TYR1_MAGIC, S.read_track(plain)["chunks"])
        # The rule: the harder three where the road is hot or rough, the softer three on a street circuit.
        track = S.read_track(S.upgrade(gp, every))["track"]
        plan = S.plan(track)
        self.assertEqual({k: S.tyres(track, plan)[k] for k in S.TYRE_REFERENCE}, S.TYRE_REFERENCE)
        hot = dict(plan, session=dict(plan["session"], road=45.0))
        self.assertEqual([S.tyres(track, hot)[k] for k in ("hard", "medium", "soft")], [1, 2, 3])
        self.assertGreater(S.tyres(track, hot)["min_front"], S.TYRE_REFERENCE["min_front"])
        street = dict(track, ext=dict(track.get("ext") or {}, character="street"))
        self.assertEqual([S.tyres(street, plan)[k] for k in ("hard", "medium", "soft")], [3, 4, 5])
        with self.assertRaises(SystemExit):
            S.tyre_chunk(dict(hard=2, medium=2, soft=3, min_front=172, min_rear=165))

    def test_a_circuit_without_a_landscape_gets_the_one_its_old_file_had(self):
        raw = (TRACKS / "gp" / "track.bin").read_bytes()
        self.assertNotIn(S.TRX1_MAGIC, S.read_track(raw)["chunks"])
        r = S.read_track(S.upgrade(raw))
        self.assertEqual(list(r["chunks"]), [S.TRX1_MAGIC, S.SRF1_MAGIC])
        self.assertEqual(r["track"]["ext"], {"v": 1, "biome": S.landscape(raw, r["samples"])})
        self.assertIn(r["track"]["ext"]["biome"], S.BIOMES)

    def test_the_generator_writes_version_3_when_asked(self):
        # The practice generator, from nothing to bytes. (Its club is no longer the committed club file, which
        # test_practice.py reports; the chunk of the committed file is held by the stored chunks above.)
        track = generate("club")
        v2 = pack(track)
        self.assertEqual(struct.unpack_from("<H", v2, 4)[0], 2)
        self.assertEqual(S.request(), {})                                          # live circuits stay version 2
        os.environ["APEX_TRACK_VERSION"] = "3"
        try:
            asked = S.request()
        finally:
            del os.environ["APEX_TRACK_VERSION"]
        self.assertEqual(asked, {"surface": {"features": ["surface"]}})
        v3 = pack({**track, **asked})
        self.assertEqual(v3, S.upgrade(v2))
        m = S.decode(S.read_track(v3)["chunks"][S.SRF1_MAGIC])
        self.assertEqual(len(m["stations"]), track["sample_count"])


if __name__ == "__main__":
    unittest.main()
