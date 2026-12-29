"""Compare known future calendars offline. All choices remain advisory.

    python trackgen/sequence_calendar.py out.json observations*.jsonl.gz
    python trackgen/sequence_calendar.py --packed out.json road1/track.bin road2/track.bin ...
"""
import argparse
from collections import Counter
import gzip
import hashlib
import json
from pathlib import Path

import numpy as np

import circuit_quality as Q
import sequence_sample as S

HISTORY = 6


def observations(files):
    """A truncated shard, repeated seed or different recipe must not change the comparison silently."""
    expected, recipe = None, S.provenance()
    variants = None
    for path in files:
        with gzip.open(path, "rt", encoding="utf8") as stream:
            head = json.loads(stream.readline())
            if any(head[k] != v for k, v in recipe.items()):
                raise ValueError(f"{path}: sample recipe changed")
            if expected is None:
                expected, variants = head["start"], head["variants"]
            if head["start"] != expected or variants != head["variants"] or min(variants, head["count"]) < 1:
                raise ValueError(f"{path}: expected next seed {expected} with {variants} variants")
            for seed in range(expected, expected + head["count"]):
                for variant in range(variants):
                    row = json.loads(stream.readline())
                    if (row["seed"], row["variant"]) != (seed, variant):
                        raise ValueError(f"{path}: expected seed {seed} variant {variant}")
                    yield row
            expected += head["count"]
            if stream.readline():
                raise ValueError(f"{path}: extra rows")


def packed(files):
    """Use only circuits that passed the actual eligibility gates. Input order breaks ties."""
    seen = set()
    for path in files:
        m, points, _, ext = Q.judge(path)
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        if digest in seen or not ext.get("corners") or ext.get("character") not in Q.TARGETS:
            raise ValueError(f"{path}: duplicate or missing designer metadata")
        seen.add(digest)
        yield dict(seed=ext["seed"], variant=str(path), character=ext["character"], biome=ext["biome"],
                   points=points, frameHash=digest, flags=S.screen(m), **S.features(m, Q.read_bin(path)[0]))


def row_metrics(row, previous):
    """Match the ordinary and --sequences-v1 picker. Previous is oldest first."""
    recent = previous[-HISTORY:][::-1]
    gaps = [Q.likeness(row["outline"], p["outline"]) for p in recent]
    landscape = sum(cost for cost, p in zip((3., 1.5), recent) if row["biome"] == p["biome"])
    penalty = sum(60 * max(0., .28 - d) for d in gaps) + landscape
    pairs = row["pairs"]
    repeat, match = Q.repetition(pairs, [q for p in recent for q in p["pairs"]])
    return dict(seed=row["seed"], variant=row["variant"], points=round(row["points"], 2),
                passing=row["passing"], total=round(row["points"] - penalty, 2),
                similar=min(gaps, default=1) < .28, landscape=landscape, pairs=len(pairs),
                matched=round(repeat * len(pairs)), repetition=round(repeat, 5), traceMatch=round(match, 5))


def sequential(groups, sequences=False):
    chosen = []
    for group in groups:
        metrics = [row_metrics(row, chosen) for row in group]
        if sequences:
            Q.credit_variety(metrics)
        chosen.append(group[max(range(len(group)), key=lambda i: metrics[i]["total"])])
    return chosen


def window(chosen, at):
    # Only this road and at most six subsequent choices can see it.
    return [row_metrics(chosen[j], chosen[max(0, j-HISTORY):j])
            for j in range(at, min(len(chosen), at + HISTORY + 1))]


def gains(before, after):
    """Rank admissible replacements or give the first reason for keeping the incumbent."""
    a, b = before[0], after[0]
    if min(a["pairs"], b["pairs"]) < 2 or b["pairs"] < a["pairs"]:
        return "coverage"
    if b["passing"] < a["passing"]:
        return "passing"
    if b["points"] < a["points"] - 2:
        return "quality"
    if any(y["similar"] and not x["similar"] for x, y in zip(before, after)):
        return "outline"

    def reduction(key):
        return round(sum(x[key] - y[key] for x, y in zip(before, after)), 5)

    if reduction("landscape") < 0:
        return "biome"
    if reduction("total") > 3:
        return "calendar_quality"
    improvement = tuple(reduction(k) for k in ("matched", "repetition", "traceMatch"))
    if min(improvement) <= 0:
        return "sequence"
    return (*improvement, -reduction("total"))


def plan(groups, original):
    """One left-to-right pass. Keep future selections fixed while testing a substitution."""
    chosen, decisions = original.copy(), []
    for i, group in enumerate(groups):
        incumbent = chosen[i]
        if len(group) < 2:
            continue
        before = window(chosen, i)
        best, winner = (), incumbent
        for trial in group:
            if trial is incumbent:
                continue
            chosen[i] = trial
            delta = gains(before, window(chosen, i))
            decisions.append(dict(seed=trial["seed"], variant=trial["variant"], assessment=delta))
            if isinstance(delta, tuple) and delta > best:
                best, winner = delta, trial
        chosen[i] = winner
    return chosen, decisions


def describe(chosen):
    """Measure exit separation *after* all decisions, against this calendar's own history."""
    for i, row in enumerate(chosen):
        recent = chosen[max(0, i-HISTORY):i]
        previous = np.array([x for p in recent for x in p["exits"]])
        distances = [np.sqrt(np.square(previous - clip).mean(axis=(1, 2)).min())
                     for clip in row["exits"]] if len(previous) else []
        yield dict(row_metrics(row, recent), frameHash=row["frameHash"], character=row["character"],
                   exits=len(row["exits"]), exitDistance=float(np.mean(distances)) if distances else None)


def compare(rows):
    groups, rejected, reasons = {}, [], Counter()
    for row in rows:
        group = groups.setdefault(row["seed"], [])
        reasons.update(row.get("rejected", []))
        if row["flags"]:
            rejected.append({k: row[k] for k in ("seed", "variant", "flags")})
            continue
        group.append(dict(row, outline=np.asarray(row["outline"], dtype=float).view(complex)))

    result = dict(seeds=len(groups), planRejects=reasons, rejected=rejected, holes=[], decisions=[],
                  ordinary=[], sequential=[], planned=[])

    def compare_run(run):
        original = sequential(run)
        trial, decisions = plan(run, original)
        result["decisions"].extend(decisions)
        result["ordinary"].extend(describe(original))
        result["sequential"].extend(describe(sequential(run, True)))
        result["planned"].extend(describe(trial))

    run = []
    for seed, group in sorted(groups.items()):
        if run and (not group or seed != run[-1][0]["seed"] + 1):
            compare_run(run)
            run = []
        if group:
            run.append(group)
        else:
            result["holes"].append(seed)
    if run:
        compare_run(run)
    return result


def assessment(result, key):
    """Paired calendar test. Retain holes on the time axis and give each selected circuit equal weight."""
    ordinary, trial = result["ordinary"], result[key]
    if not ordinary:
        return {"screensMet": False, "roads": 0}
    first = min(ordinary[0]["seed"], *result["holes"]) if result["holes"] else ordinary[0]["seed"]
    last = max(ordinary[-1]["seed"], *result["holes"]) if result["holes"] else ordinary[-1]["seed"]
    # Packed roads may have unrelated, widely separated identifiers. Never allocate that gap.
    if last - first + 1 != len(ordinary) + len(result["holes"]):
        raise ValueError("Use contiguous seeds for each calendar")
    delta = np.full(last - first + 1, np.nan)
    for a, b in zip(ordinary, trial, strict=True):
        if a["seed"] != b["seed"]:
            raise ValueError("Different calendar slots")
        delta[a["seed"] - first] = a["matched"] / max(a["pairs"], 1) - b["matched"] / max(b["pairs"], 1)

    def available_mean(values):
        finite = [v for v in values if v is not None and np.isfinite(v)]
        return float(np.mean(finite)) if finite else None

    halves = [available_mean(part) for part in np.array_split(delta, 2)]
    interval = None
    if len(delta) >= 84 and len(delta) % 42 == 0:
        # Resample contiguous six-history-length blocks, without resetting the underlying calendar.
        blocks = delta.reshape(-1, 42)
        counts = np.isfinite(blocks).sum(axis=1)
        rng = np.random.default_rng(258)
        index = rng.integers(len(blocks), size=(10_000, len(blocks)))
        n = counts[index].sum(axis=1)
        if n.min() > 0:
            means = np.nansum(blocks, axis=1)[index].sum(axis=1) / n
            interval = np.percentile(means, [2.5, 97.5]).tolist()

    def total(rows, field):
        return sum(r[field] for r in rows)

    exits = [available_mean(r["exitDistance"] for r in rows) for rows in (ordinary, trial)]
    reduction = available_mean(delta)
    quality_cost = (total(ordinary, "points") - total(trial, "points")) / len(trial)
    checks = dict(repetition=reduction >= .005, halves=all(h is not None and h > 0 for h in halves),
                  interval=interval is not None and interval[0] > 0, quality=quality_cost <= .2,
                  matched=total(trial, "matched") <= total(ordinary, "matched"),
                  passing=total(trial, "passing") >= total(ordinary, "passing"),
                  outline=total(trial, "similar") <= total(ordinary, "similar"),
                  exits=None not in exits and exits[1] >= exits[0])
    return dict(screensMet=all(checks.values()), checks=checks, roads=len(trial),
                changed=sum(a["variant"] != b["variant"] for a, b in zip(ordinary, trial)),
                reduction=reduction, halves=halves, interval95=interval, qualityCost=quality_cost, exits=exits)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("out", type=Path)
    parser.add_argument("files", nargs="+", type=Path)
    parser.add_argument("--packed", action="store_true", help="read eligible track.bin files")
    args = parser.parse_args()
    mode = packed if args.packed else observations
    result = compare(mode(args.files))
    result.update(source=mode.__name__, kernel=Q.KERNEL,
                  comparison={k: assessment(result, k) for k in ("sequential", "planned")})
    with args.out.open("x", encoding="utf8") as f:
        json.dump(result, f, allow_nan=False, separators=(",", ":"))
    for key in ("ordinary", "sequential", "planned"):
        chosen = result[key]
        print(key, len(chosen), "roads", sum(c["matched"] for c in chosen),
              "repeats in", sum(c["pairs"] for c in chosen), "pairs")
        if key in result["comparison"]:
            print(json.dumps(result["comparison"][key]))


if __name__ == "__main__":
    main()
