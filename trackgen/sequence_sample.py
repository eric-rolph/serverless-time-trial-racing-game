"""Retain reproducible first-plan observations for offline calendar comparisons.

No venue build or eligibility decision. Example in docs/CORNER-SEQUENCES.md.
"""
import argparse
from concurrent.futures import ProcessPoolExecutor
import gzip
import hashlib
import json
from pathlib import Path

import numpy as np

import circuit_build as B
import circuit_designer as D
import circuit_quality as Q

FORMAT = "apex-sequence-sample-v1"


def first_plan(seed, variant, character):
    """The first admission of ranked(..., want=1, tries=96), with each rejected try in order."""
    reasons = []
    taste = D.taste_for(seed, variant, character)
    for attempt in range(96):
        rng = D.stream(seed, variant, 1, 0, attempt)
        plan, reason = D.candidate(rng, D.CHARACTERS[character], taste)
        if plan is not None:
            plan["try"] = attempt
            return plan, reasons
        reasons.append(reason)
    return None, reasons


def screen(m):
    flags = []
    if m["light"] < -1.25 or m["press"] > 1.05:
        flags.append("terrain_load")
    if sum(m[k] > 0 for k in ("slow", "medium", "fast")) < 2:
        flags.append("corner_range")
    if len({int((z["v0"] - z["v1"]) // 25) for z in m["zones"]}) < 2:
        flags.append("braking_range")
    if not m["passing"]:
        flags.append("no_passing_zone")
    return flags


def exits(m):
    """Corroborating measure only. Ignore corner names, pair assignment and the choice of calendar."""
    t = m["trace"]
    v = t["v"]
    clock = np.r_[0., np.cumsum(t["mean"] / v)]
    clips = []
    for z in m["zones"]:
        if z["v0"] - z["v1"] < 85:
            continue
        end = (z["at"] + z["len"]) % len(v)
        times = (clock[end] + np.arange(17) / 4) % clock[-1]
        i = np.searchsorted(clock, times, side="right") - 1
        speed = np.interp(times, clock, np.r_[v, v[0]])
        clips.append(np.array([(speed - speed[0]) / 10, v[i] * t["k"][i], t["flat"][i], t["braking"][i]]))
    return clips


def features(m, xz):
    return dict(outline=Q.outline(xz).view(float), pairs=Q.braking_pairs(m), exits=exits(m),
                passing=len(m["passing"]), widths=[p["width"] for p in m["passing"]],
                corners=[[c["r"], c["v"]] for c in m["corners"] if c["deg"] >= 30],
                drops=[z["v0"] - z["v1"] for z in m["zones"]],
                mean=m["mean"], relief=m["relief"], light=m["light"], press=m["press"])


def sample(key):
    seed, variant = key
    name = D.character_for(seed)
    biome = D.biome_for(seed, variant, name)
    plan, rejected = first_plan(seed, variant, name)
    row = dict(seed=seed, variant=variant, character=name, biome=biome, rejected=rejected)
    if plan is None:
        return dict(row, flags=["plan"])
    laid = B.lay(plan, seed, variant, name, biome)
    if not laid:
        return dict(row, flags=["terrain"])
    path, land, _, m, points, _ = laid
    pos, _, tangent, right = land.frames()
    data = np.column_stack((pos, tangent, right, path["width"], path["k"]))
    steps = np.linalg.norm(pos - np.roll(pos, 1, axis=0), axis=1)
    if not np.isfinite(data).all() or steps.max() > D.DS * 1.25 or steps.min() < D.DS * .75:
        return dict(row, flags=["geometry"])
    return dict(row, flags=screen(m), points=points, frameHash=hashlib.sha256(data.astype("<f4").tobytes()).hexdigest(),
                **features(m, path["xz"]))


def provenance():
    return dict(format=FORMAT, kernel=Q.KERNEL, numpy=np.__version__,
                sources={n: hashlib.sha256(Path(__file__).with_name(n).read_bytes()).hexdigest()
                         for n in ("circuit_build.py", "circuit_designer.py", "circuit_quality.py",
                                   "corner_features.py", "terrain.py", "sequence_sample.py")})


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("path", type=Path)
    p.add_argument("start", type=int)
    p.add_argument("count", type=int)
    p.add_argument("--variants", type=int, default=2)
    p.add_argument("--workers", type=int, default=1)
    args = p.parse_args()
    if args.start < 0 or min(args.count, args.variants, args.workers) < 1:
        p.error("Use a nonnegative seed and positive counts.")
    keys = [(s, v) for s in range(args.start, args.start + args.count) for v in range(args.variants)]
    with args.path.open("xb") as output, gzip.GzipFile(fileobj=output, mode="wb", mtime=0, compresslevel=3) as stream:
        def emit(obj):
            stream.write((json.dumps(obj, default=lambda a: a.tolist(), separators=(",", ":"), allow_nan=False) + "\n").encode())
        emit(dict(provenance(), start=args.start, count=args.count, variants=args.variants))
        with ProcessPoolExecutor(max_workers=args.workers) as pool:
            for row in pool.map(sample, keys):
                emit(row)
    print(f"Recorded {len(keys)} streams in {args.path}")


if __name__ == "__main__":
    main()
