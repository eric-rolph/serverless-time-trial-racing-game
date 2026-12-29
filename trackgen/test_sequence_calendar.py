"""Offline regression tests. Run via the shared queue with python trackgen/test_sequence_calendar.py."""
import gzip
import json
from pathlib import Path
import tempfile
import unittest

import numpy as np

import circuit_designer as D
import circuit_quality as Q
import sequence_calendar as calendar
import sequence_sample as sample


def road(seed, signal, variant=0):
    # Two stops with the same directions, speed bands and times only for equal signals.
    pairs = [((1, direction, 0, signal, True), 5., np.full((3, 29), float(signal))) for direction in (1, -1)]
    return dict(seed=seed, variant=variant, character="power", biome="same", flags=[], frameHash=str(seed),
                points=87-variant, passing=2, pairs=pairs, exits=[np.full((4, 17), float(signal))],
                outline=np.array([1., 0., 0., 0.]))


class Calendar(unittest.TestCase):
    def test_a_single_week_can_push_the_repeat_to_the_following_week(self):
        result = calendar.compare([road(0, 0), road(1, 0), road(1, 1, 1), road(2, 1)])
        self.assertEqual([r["matched"] for r in result["ordinary"]], [0, 2, 0])
        self.assertEqual([r["matched"] for r in result["sequential"]], [0, 0, 2])
        self.assertEqual(result["planned"], result["ordinary"])
        self.assertEqual(result["decisions"][0]["assessment"], "sequence")

    def test_one_replacement_changes_only_six_following_histories(self):
        data = [road(0, 1), road(1, 1), road(1, 0, 1), *[road(i, 2) for i in range(2, 10)]]
        result = calendar.compare(data)
        original, trial = result["ordinary"], result["planned"]
        self.assertEqual([original[1]["variant"], trial[1]["variant"]], [0, 1])
        self.assertEqual(sum(r["matched"] for r in original) - sum(r["matched"] for r in trial), 2)
        self.assertEqual(original[8:], trial[8:])
        self.assertEqual(result, calendar.compare(data))

    def test_scores_do_not_hide_lost_passing_space_or_a_new_outline_flag(self):
        a = dict(points=80, total=79, passing=2, similar=False, landscape=0, pairs=3,
                 matched=2, repetition=2/3, traceMatch=.75)
        b = dict(a, matched=1, repetition=1/3, traceMatch=.68)
        for why, change in [("coverage", dict(pairs=2)), ("quality", dict(points=77.99)),
                            ("passing", dict(passing=1)), ("sequence", dict(traceMatch=.76))]:
            self.assertEqual(calendar.gains([a], [dict(b, **change)]), why)
        for why, change in [("outline", dict(similar=True)), ("biome", dict(landscape=1.5)),
                            ("calendar_quality", dict(total=75.99))]:
            self.assertEqual(calendar.gains([a, a], [b, dict(a, **change)]), why)

    def test_rejected_slot_resets_history_and_preserves_reasons(self):
        rejected = dict(seed=10, variant=0, flags=["terrain_load", "braking_range"], rejected=["lap", "lap"])
        result = calendar.compare([road(9, 1), rejected, road(11, 1)])
        self.assertEqual(result["holes"], [10])
        self.assertEqual(result["planRejects"], {"lap": 2})
        self.assertEqual(result["rejected"][0]["flags"], rejected["flags"])
        self.assertIsNone(result["ordinary"][-1]["exitDistance"])
        self.assertEqual(result["ordinary"][-1]["matched"], 0)

    def test_unassigned_heavy_stop_still_has_a_wrapped_exit_trace(self):
        trace = dict(v=np.full(30, 20.), mean=5, k=np.zeros(30), flat=np.arange(30) == 0, braking=np.arange(30) == 3)
        zones = [dict(at=26, len=3, v0=157, v1=72), dict(at=10, len=4, v0=156, v1=72)]
        clip, = sample.exits(dict(trace=trace, zones=zones))
        self.assertEqual(clip.shape, (4, 17))
        self.assertEqual((clip[2, 1], clip[3, 4]), (1., 1.))

    def test_paired_assessment_keeps_holes_and_requires_corroboration(self):
        ordinary = [dict(seed=i, matched=1, pairs=4, passing=2, points=87., similar=False, variant=0,
                         exitDistance=.3) for i in range(1, 84)]
        trial = [dict(r, matched=0, variant=1) for r in ordinary]
        result = dict(holes=[0], ordinary=ordinary, planned=trial)
        check = calendar.assessment(result, "planned")
        self.assertEqual(check["interval95"], [.25, .25])
        self.assertEqual(check["halves"], [.25, .25])
        self.assertTrue(check["screensMet"])
        for r in trial:
            r["exitDistance"] = None
        self.assertFalse(calendar.assessment(result, "planned")["screensMet"])
        with self.assertRaises(ValueError):
            calendar.assessment(dict(result, planned=trial[1:]), "planned")

    def test_unrelated_seed_ranges_do_not_form_one_calendar(self):
        result = calendar.compare([road(10, 1), road(100, 1)])
        with self.assertRaisesRegex(ValueError, "contiguous"):
            calendar.assessment(result, "planned")

    def test_rejects_truncated_or_duplicated_batches(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "observations.gz"
            with gzip.open(path, "wt") as file:
                print(json.dumps(dict(sample.provenance(), start=8, count=1, variants=1)), file=file)
            with self.assertRaises(ValueError):
                list(calendar.observations([path]))
            with gzip.open(path, "at") as file:
                print(json.dumps(dict(seed=8, variant=0, flags=["terrain"])), file=file)
            with self.assertRaises(ValueError):
                list(calendar.observations([path, path]))

    def test_first_admission_and_packed_score_use_the_existing_models(self):
        seed, variant = 926004, 0
        kind = D.character_for(seed)
        reference, info = D.ranked(seed, variant, kind, 0, want=1, tries=96, keep=1, driven=1)
        first, reject = sample.first_plan(seed, variant, kind)
        self.assertEqual(first["try"], reference[0]["try"])
        self.assertEqual(len(reject) + 1, info["tried"])
        root = Path(__file__).resolve().parent.parent / "assets/tracks"
        paths = [root / f"rot-{n}" / "track.bin" for n in (916937, 916938)]
        with self.assertRaisesRegex(ValueError, "duplicate"):
            list(calendar.packed([paths[0], paths[0]]))
        older, newer = list(calendar.packed(paths))
        for row in (older, newer):
            row["outline"] = row["outline"].view(complex)
        measured = calendar.row_metrics(newer, [older])
        ordinary = Q.pick([paths[1].parent], paths[:1], sequences=True)[0]
        for key in ("points", "passing", "pairs", "total", "repetition", "traceMatch", "similar"):
            self.assertEqual(measured[key], ordinary[key], key)


if __name__ == "__main__":
    unittest.main()
