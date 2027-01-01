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
        # The stored chunks carry the living road (the relief bit); tools/v3-twin.mjs takes it out again for a twin
        # without the bit, and what is left must be the map the generator writes without it, byte for byte.
        for name in STORED:
            with self.subTest(name=name):
                raw = S.version2(name).read_bytes()
                living = S.upgrade(raw, S.FEATURE_SURFACE | S.FEATURE_RELIEF)[len(raw):]
                self.assertEqual(living, stored(name))
                plain = S.read_track(S.upgrade(raw))["chunks"][S.SRF1_MAGIC]
                body = bytearray(S.strip_relief(S.read_track(raw + living)["chunks"][S.SRF1_MAGIC]))
                struct.pack_into("<I", body, 4, S.FEATURE_SURFACE)
                self.assertEqual(bytes(body), plain)


class LivingRoad(unittest.TestCase):
    """What trackgen/surface_relief.py lays on a circuit (docs/ROAD-SURFACE.md section 8)."""

    @classmethod
    def setUpClass(cls):
        cls.maps = {}
        for name in STORED:
            raw = S.version2(name).read_bytes()
            r = S.read_track(raw + stored(name))
            c = r["track"]["centerline"]
            cls.maps[name] = (S.decode(r["chunks"][S.SRF1_MAGIC]), S.geometry(c["pos"], c["up"], c["tangent"], c["width"]))

    def test_every_single_thing_lies_on_the_road(self):
        for name, (m, g) in self.maps.items():
            with self.subTest(name=name):
                length = g["distance"][-1]
                self.assertTrue(20 < len(m["single"]) <= 4096)
                self.assertEqual([t["at"] for t in m["single"]], sorted(t["at"] for t in m["single"]))
                for t in m["single"]:
                    i = int(np.searchsorted(g["distance"], t["at"], side="right") - 1) % g["n"]
                    wide = t["width"] if t["width"] is not None else 0.0
                    self.assertIn(t["kind"], S.THINGS[1:])
                    self.assertTrue(5 < t["at"] < length - 5, t)
                    # At most 0.6 m of it beyond the edge: a settled edge reaches the white line and a little over.
                    self.assertLessEqual(abs(t["lateral"]) + wide / 2, g["half"][i] + 0.6, t)
                    self.assertTrue(0.001 <= abs(t["height"]) <= 0.035 and 0.25 <= t["length"] <= 45, t)

    def test_levels_are_those_of_a_road(self):
        for name, (m, _) in self.maps.items():
            with self.subTest(name=name):
                fine = np.array([s["fine"] for s in m["stations"]]); wave = np.array([s["wave"] for s in m["stations"]])
                self.assertTrue(0.29 <= fine.min() and fine.max() <= 3.2 and 0.40 <= wave.min() and wave.max() <= 3.0, (fine.min(), fine.max(), wave.min(), wave.max()))
                self.assertGreater(len(np.unique(fine)), 5)           # stretches of different age

    def test_a_single_thing_lies_alone(self):
        import surface_relief as R
        for name, (m, g) in self.maps.items():
            with self.subTest(name=name):
                # A row of braking bumps and a stretch of slabs count as one thing.
                big = [t for t in m["single"] if t["kind"] not in ("bump", "slab-joint")]
                for a, b in zip(big, big[1:]):
                    self.assertGreater(b["at"] - b["length"] / 2 - a["at"] - a["length"] / 2, R.APART - 1.0, (a, b))
                fine = np.array([s["fine"] for s in m["stations"]])
                at = np.array([int(np.searchsorted(g["distance"], t["at"], side="right") - 1) for t in big if t["length"] < 10])
                beside = np.concatenate([fine[(at - 12) % g["n"]], fine[(at + 12) % g["n"]]])   # 30 m away
                self.assertLess(np.mean(fine[at % g["n"]]), 0.92 * beside.mean(), "the road around it is calmer than elsewhere")

    def test_where_the_front_wheels_are_light_the_road_is_calm(self):
        import surface_relief as R
        for name, (m, g) in self.maps.items():
            with self.subTest(name=name):
                fine = np.array([s["fine"] for s in m["stations"]])
                speed, brake, pull = R.pace(g)
                out = (pull > 0.5) & (brake < 0.05)
                self.assertGreater(out.sum(), 5)
                self.assertLess(fine[out].mean(), 0.75 * fine[pull < 0.1].mean())

    def test_circuits_have_characters_of_their_own(self):
        import surface_relief as R
        named = {}
        for name in STORED:
            raw = S.version2(name).read_bytes()
            t = S.read_track(raw + stored(name))["track"]
            named[name] = R.character_of(t, self.maps[name][1])
        self.assertGreaterEqual(len(set(named.values())), 4, named)
        level = {name: float(np.mean([s["wave"] for s in m["stations"]])) for name, (m, _) in self.maps.items()}
        self.assertGreater(max(level.values()) / min(level.values()), 1.5, level)
        self.assertEqual(R.character_of(dict(ext=dict(character="street")), self.maps["gp"][1]), "street")
        self.assertEqual(set(R.BY_KIND.values()) | set(R.ORDER), set(R.CHARACTERS))

    def test_kerbs_come_in_their_kinds(self):
        kinds = set()
        for name, (m, _) in self.maps.items():
            here = {p for s in m["stations"] for _, mat, p in s["bands"] if mat == S.MATERIAL["kerb"]}
            self.assertTrue(here <= {S.KERB_FLAT, S.KERB_TEETH, S.KERB_RUMBLE, S.KERB_SAUSAGE}, name)
            self.assertIn(S.KERB_RUMBLE, here, name)
            kinds |= here
        self.assertEqual(kinds, {S.KERB_FLAT, S.KERB_TEETH, S.KERB_RUMBLE, S.KERB_SAUSAGE})

    def test_bumps_lie_where_cars_brake(self):
        import surface_relief as R
        for name in ("gp", "rot-916937"):
            m, g = self.maps[name]
            _, brake, _ = R.pace(g)
            bumps = [t for t in m["single"] if t["kind"] == "bump"]
            self.assertGreater(len(bumps), 8, name)
            at = [float(brake[int(np.searchsorted(g["distance"], t["at"], side="right") - 1) % g["n"]]) for t in bumps]
            self.assertGreater(np.mean(at), 3 * float(brake.mean()), name)
            self.assertGreater(np.mean(np.array(at) > 0.2), 0.8, name)

    def test_a_thing_keeps_its_numbers_through_the_file(self):
        t = dict(kind="cover", at=1234.56, lateral=-3.21, length=0.7, width=0.7, edge=0.08, height=-0.0061, skew=0.0)
        self.assertEqual(S.unpack_thing(S.pack_thing(t)), t)
        whole = dict(kind="joint", at=10.0, lateral=0.0, length=0.5, width=None, edge=0.4, height=0.0025, skew=-0.12)
        self.assertEqual(S.unpack_thing(S.pack_thing(whole)), whole)

    def test_every_map_is_one_the_kernel_takes(self):
        for name in STORED:
            with self.subTest(name=name):
                raw = S.version2(name).read_bytes()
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
                cl = S.read_track(S.version2(name).read_bytes())["track"]["centerline"]
                g = S.geometry(cl["pos"], cl["up"], cl["tangent"], cl["width"])
                self.assertEqual(float(S.fold_depth(g, S.SHOULDER, 0.5).min()), S.SHOULDER)
                self.assertLess(float(S.fold_depth(g, 30.0, 1.0).min()), 20.0)      # deeper bands would


class Files(unittest.TestCase):
    def test_upgrade_keeps_every_byte_of_version_2(self):
        raw = S.version2("rot-916939").read_bytes()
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
        raw = S.version2("rot-916939").read_bytes()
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

    def test_the_generator_writes_version_3(self):
        # The practice generator, from nothing to bytes. (Its club is no longer the committed club file, which
        # test_practice.py reports; the chunk of the committed file is held by the stored chunks above.)
        track = generate("club")
        v2 = pack(track)
        self.assertEqual(struct.unpack_from("<H", v2, 4)[0], 2)
        os.environ["APEX_TRACK_VERSION"] = "2"
        try:
            self.assertEqual(S.request(), {})
        finally:
            del os.environ["APEX_TRACK_VERSION"]
        names = ["surface", "controls", "car2", "tyre2", "relief", "life", "road", "driveline"]
        self.assertEqual(S.request(), {"surface": {"features": names}})            # every new circuit
        v3 = pack({**track, **S.request()})
        self.assertEqual(v3, S.upgrade(v2, S.feature_bits(names)))
        m = S.decode(S.read_track(v3)["chunks"][S.SRF1_MAGIC])
        self.assertEqual(len(m["stations"]), track["sample_count"])
        self.assertAlmostEqual(m["session"]["rubber"], S.RUBBER_LEVEL, 2)           # the road every ranked lap starts on

    def test_a_circuit_whose_tyres_have_a_life_says_how_long_they_last(self):
        def laps(name):
            r = S.read_track(S.upgrade(S.version2(name).read_bytes(), S.feature_bits(["life"]) | S.FEATURE_SURFACE))
            self.assertEqual(list(r["chunks"])[-2:], [S.TYR1_MAGIC, S.LIF1_MAGIC])
            fmt, hundredths, zero = struct.unpack("<HHI", r["chunks"][S.LIF1_MAGIC])
            self.assertEqual((fmt, zero), (1, 0))
            return hundredths / 100
        # Stints of the guide in the kernel, C3, at 12 m/s2 and the factor of a race of ten laps: 23.9, 40.0 and 23.4
        # laps to three quarters of the tread, and far over a hundred on the club circuit (tools/tyre-laps.mjs).
        for name, kernel in (("gp", 23.9), ("rot-916936", 40.0), ("rot-916938", 23.4)):
            self.assertLess(abs(laps(name) / kernel - 1), 0.15, name)
        self.assertGreater(laps("club"), 100)
        # Without the life the file says nothing, and a harder medium lasts longer.
        self.assertNotIn(S.LIF1_MAGIC, S.read_track(S.upgrade(S.version2("gp").read_bytes(), S.feature_bits(["tyre2"]) | S.FEATURE_SURFACE))["chunks"])
        track = S.read_track(S.version2("gp").read_bytes())["track"]
        plan = S.plan(track)
        self.assertAlmostEqual(S.medium_laps(track, plan, 2) / S.medium_laps(track, plan, 3), 1.25, 1)


if __name__ == "__main__":
    unittest.main()
