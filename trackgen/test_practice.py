"""Run python trackgen/test_practice.py. Stage worker/assets/sim.wasm for replay tests."""

import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

import numpy as np

from generate_practice import generate
from pack_track import fnv1a64, pack


ROOT = Path(__file__).resolve().parents[1]
TRACKS = ROOT / "assets" / "tracks"
WASM = ROOT / "worker" / "assets" / "sim.wasm"


class PracticeCircuits(unittest.TestCase):
    def test_geometry(self):
        for name, direction, low, high in (("club", 1, 1700, 2300), ("gp", -1, 4000, 4400)):
            with self.subTest(name=name), tempfile.TemporaryDirectory() as scratch:
                track = generate(name)
                self.assertTrue(low <= track["length_m"] <= high)
                self.assertEqual(len(track["checkpoints"]), 3)

                # Include the seam in spacing, grade and curvature checks.
                pos = np.asarray(track["centerline"]["pos"])
                step = np.roll(pos, -1, axis=0) - pos
                np.testing.assert_allclose(np.linalg.norm(step, axis=1), 2.5, atol=0.01)
                horizontal = np.hypot(step[:, 0], step[:, 2])
                self.assertLess(np.max(np.abs(step[:, 1]) / horizontal), 0.045)
                heading = np.arctan2(step[:, 2], step[:, 0])
                turns = np.diff(np.unwrap(np.append(heading, heading[0])))
                self.assertAlmostEqual(turns.sum(), direction * 2 * np.pi)
                self.assertLess(np.abs(turns).max(), np.radians(9))
                np.testing.assert_allclose(turns[[-1, 0]], 0, atol=0.0001)

                # Check the same road, apron and prop geometry we ship.
                binary = (TRACKS / name / "track.bin").read_bytes()
                self.assertTrue(binary == pack(track), f"{name} needs regeneration")
                meta = json.loads((TRACKS / name / "track.meta.json").read_text(encoding="utf-8"))
                self.assertEqual(meta["track_hash"], f"{fnv1a64(binary):016x}")
                self.assertEqual(meta["bytes"], len(binary))
                self.assertAlmostEqual(meta["length_m"], track["length_m"])
                mesh = Path(scratch) / "track.json"
                mesh.write_text(json.dumps(track), encoding="utf-8")
                subprocess.run([sys.executable, ROOT / "trackgen" / "check_apron.py", mesh],
                               check=True)

    @unittest.skipUnless(WASM.is_file(), "Stage worker/assets/sim.wasm to verify replays")
    def test_autopilot_replay(self):
        # Give the long circuit a higher cruise target under the 180-second lap limit.
        for name, speed in (("club", "22"), ("gp", "29")):
            with self.subTest(name=name), tempfile.TemporaryDirectory() as scratch:
                subprocess.run([
                    "node", ROOT / "tools" / "autopilot_lap.mjs",
                    "--wasm", WASM, "--track", TRACKS / name / "track.bin",
                    "--target-speed", speed, "--verify-replay",
                    "--out", Path(scratch) / "practice.laplog",
                ], check=True)


if __name__ == "__main__":
    unittest.main()
