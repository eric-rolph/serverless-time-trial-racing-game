#!/usr/bin/env python3
"""Build the two original, fixed practice circuits with the existing TRK1 composer.

Run python trackgen/generate_practice.py from the repository root to rebuild.
For check_apron.py use --with-json --out-dir <scratch> to emit the full meshes.
"""

import argparse
import json
from pathlib import Path

import numpy as np

import generate_track as gen
from pack_track import fnv1a64, pack


def rail(side):
    """A short guardrail on the outer shoulder, clear of the section ends."""
    return {"props": [dict(kind="armco", side=side, f0=0.09, f1=0.91)]}


def tires(side):
    return {"props": [dict(kind="tires", side=side, f0=0.22, count=7)]}


def club(lengths):
    """Clockwise. A climbing dogleg, a quick switch and a descending double hairpin."""
    start = gen.arch_straight(lengths["main"] / 2)
    return [
        ("main_b", start, {}),
        ("hook", gen.arch_turn(1, 36, 106), rail(1)),
        ("flick", gen.arch_turn(-1, 42, 62), tires(-1)),
        ("link1", gen.arch_straight(lengths["link1"]), {}),
        ("elbow", gen.arch_turn(1, 29, 136), rail(1)),
        ("back", gen.arch_straight(lengths["back"]), {}),
        ("switch", gen.arch_esses([(-1, 39, 60), (1, 42, 60)], link=15, ramp=16), {}),
        ("brake", gen.arch_straight(lengths["brake"]), {}),
        ("hollow", gen.arch_turn(1, 35, 135), tires(1)),
        ("settle", gen.arch_straight(lengths["settle"]), {}),
        ("bank", gen.arch_turn(-1, 30, 120), rail(-1)),
        ("link_hp", gen.arch_straight(lengths["link_hp"]), {}),
        ("ridge", gen.arch_turn(1, 44, 80), {}),
        ("drift", gen.arch_turn(-1, 55, 45), {}),
        ("run_home", gen.arch_straight(lengths["run_home"]), {}),
        ("final", gen.arch_turn(1, 48, 130), rail(1)),
        ("main_a", start, {}),
    ]


def gp(lengths):
    """Counterclockwise. Tightening entry, double apex, fast esses and opening exit."""
    start = gen.arch_straight(lengths["main"] / 2)
    return [
        ("main_b", start, {}),
        ("entry", gen.arch_spiral(-1, 97, 38, 145), rail(-1)),
        ("link1", gen.arch_straight(lengths["link1"]), {}),
        ("sweep", gen.arch_esses([(1, 126, 32), (-1, 128, 43)], link=28, ramp=28), {}),
        ("brake", gen.arch_straight(lengths["brake"]), {}),
        ("hairpin", gen.arch_turn(1, 53, 161), tires(1)),
        ("back", gen.arch_straight(lengths["back"]), {}),
        ("double", gen.arch_double_apex(-1, 166, 61, 150), rail(-1)),
        ("link_hp", gen.arch_straight(lengths["link_hp"]), {}),
        ("esses", gen.arch_esses([(1, 102, 55), (-1, 88, 107), (1, 126, 33)],
                                 link=24, ramp=30), {}),
        ("settle", gen.arch_straight(lengths["settle"]), {}),
        ("hook", gen.arch_turn(-1, 82, 100), tires(-1)),
        ("swoop", gen.arch_turn(1, 134, 44), {}),
        ("run_home", gen.arch_straight(lengths["run_home"]), {}),
        ("final", gen.arch_spiral(-1, 76, 136, 124, 35, 50), rail(-1)),
        ("main_a", start, {}),
    ]


# Straight targets in metres. The solver adjusts these to close the loop.
# Elevations are metres at each named section's midpoint. Keep the timing
# line and grid level, including the final approach across the loop seam.
RECIPES = {
    "club": (
        club, 0x434C5542,
        dict(main=368, link1=226, back=170, brake=160, settle=30, link_hp=65, run_home=45),
        dict(main_b=0, flick=2, elbow=8, switch=3, hollow=5, bank=0, drift=-3, main_a=0),
    ),
    "gp": (
        gp, 0x47503031,
        dict(main=865, link1=25, brake=165, back=388, link_hp=45, settle=395, run_home=452),
        dict(main_b=0, entry=5, sweep=10, hairpin=4, double=18, esses=12,
             hook=-4, swoop=-1, final=6, main_a=0),
    ),
}


def generate(name):
    layout, seed, lengths, heights = RECIPES[name]
    bounds = {k: (0.8 * v, 1.2 * v) for k, v in lengths.items()}
    _, dense, _, sections = gen.close_loop(layout, lengths, bounds, adjustable=tuple(lengths))
    pos = gen.resample_by_arclength(
        np.column_stack((dense[:, 0], np.zeros(len(dense)), dense[:, 1])),
        gen.SAMPLE_SPACING_M,
    )
    total = sections[-1]["s1"]
    anchors = [((s["s0"] + s["s1"]) / 2, heights[s["name"]])
               for s in sections if s["name"] in heights]
    pos[:, 1] = gen.elevation_from_anchors(
        anchors, total, np.arange(len(pos)) * (total / len(pos)), sigma_m=22,
    )
    track = gen.assemble_circuit(pos, sections, seed)
    if gen.self_intersects(pos, np.array(track["centerline"]["width"])):
        raise ValueError(f"{name} road intersects itself")
    if not gen._verify_v2_gates(track):
        raise ValueError(f"{name} has a folded mesh or insufficient prop clearance")
    return track


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out-dir", type=Path,
                        default=Path(__file__).resolve().parents[1] / "assets" / "tracks")
    parser.add_argument("--with-json", action="store_true")
    args = parser.parse_args()
    for name in RECIPES:
        track = generate(name)
        blob = pack(track)
        out = args.out_dir / name
        out.mkdir(parents=True, exist_ok=True)
        meta = dict(track_hash=f"{fnv1a64(blob):016x}", seed=track["seed"], bytes=len(blob),
                    sample_count=track["sample_count"], length_m=track["length_m"])
        (out / "track.bin").write_bytes(blob)
        (out / "track.meta.json").write_text(json.dumps(meta, indent=2), encoding="utf-8")
        if args.with_json:
            (out / "track.json").write_text(json.dumps(track), encoding="utf-8")
        print(f"{name}: {track['length_m']:.1f} m, hash {meta['track_hash']}")


if __name__ == "__main__":
    main()
