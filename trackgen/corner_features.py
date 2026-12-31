"""Seeded combinations of corner geometry, road width, crossfall and local relief.

The horizontal solver has already fixed the tangent points. Fit the remaining
changes to the actual approach, leave the pit straight alone, and describe
only effects present after the terrain and road constraints have been applied.
"""
import numpy as np

# A preference, not a required turn sequence.
PREFER = {
    "power": ("fan", "compression", "unwind"),
    "technical": ("switchback", "fallaway", "cutback"),
    "flowing": ("rhythm", "compression", "bowl"),
    "stadium": ("bowl", "fan", "cutback"),
    "mountain": ("switchback", "compression", "fallaway"),
    "street": ("cutback", "switchback", "fan"),
}


def design(style, sections, speeds, ds, width, bank, guide_k, rng):
    """Apply at most three separated sequences. Distances in metres."""
    turns = [s for s in sections if s["dir"]]
    s = np.arange(len(width)) * ds
    length = len(s) * ds
    # The turn selector in track.js needs a sustained .30 rad change
    # above .006/m with a .007/m peak. Leave margin for the final grade.
    def visible(t):
        a, b = round(t["s0"] / ds), round(t["s1"] / ds)
        bend = guide_k[a:b+1] * t["dir"]
        return bend.max() > .0073 and bend[bend > .0062].sum() * ds > .325

    offers = []
    for j, a in enumerate(turns):
        start, end = a["s0"], a["s1"]
        if start < 230 or end > length - 190 or end <= start or not visible(a):
            continue
        following = turns[(j + 1) % len(turns)]
        link = following["s0"] - end
        reverse = a["dir"] != following["dir"] and 0 <= link <= 72 and following["s1"] < length - 190
        entry = speeds[int(start / ds)]
        lead = speeds[int((start - 145) / ds)]
        slow = min(speeds[int(start / ds):int(end / ds) + 1])

        def offer(kind, weight, last=end):
            weight += .8 * (kind in PREFER[style]) + rng.uniform(0, 1.8)
            offers.append((float(weight), kind, a, last))

        if a["kind"] in ("late_double", "early_double"):
            offer(a["kind"], 4)
        if reverse and visible(following):
            third = turns[(j + 2) % len(turns)]
            if (third["dir"] == a["dir"] and 0 <= third["s0"] - following["s1"] < 75 and
                    third["s1"] < length - 190 and third["s1"] - start < 460 and visible(third)):
                offer("rhythm", 2.2, third["s1"])
            offer("switchback", 1.7, following["s1"])
        if lead - slow > 17 and a["deg"] >= 60:
            offer("fan", 1.35 + min(.6, (lead - slow) / 60))
        if a["deg"] >= 90 and slow < 31:
            offer("cutback", 1.55)
        if a["kind"] == "opening" or a["r"] > 80 and a["deg"] > 56:
            offer("unwind", 1.3)
        if style != "street" and a["deg"] > 76 and end - start > 105 and 34 < a["r"] < 150:
            offer("bowl", 2.2)
        if style != "street" and entry > 35 and a["deg"] > 25 and start > 340:
            offer("compression", 1.55)
        if style != "street" and 32 < a["deg"] < 116 and 40 < a["r"] < 120:
            offer("fallaway", 1.25)
    plans = []
    for _, kind, a, end in sorted(offers, key=lambda item: -item[0]):
        start = a["s0"]
        if any(p["shape"] == kind or start < p["end"] + 175 and p["start"] < end + 175 for p in plans):
            continue
        u = np.clip((s - start) / (end - start), 0, 1)
        # Keep enough width for a car that has committed to the outside.
        # Limits are smoothed and rate-limited again by the plan solver.
        w = np.clip((s - start + 88) / 68, 0, 1) * np.clip((end + 89 - s) / 67, 0, 1)
        lean = bank
        if kind == "fan":
            target = 15 - .95 * u
        elif kind == "cutback":
            target = 12.1 + 2.8 * u
        elif kind in ("rhythm", "switchback"):
            target = 12.65 - 1.4 * np.sin(np.pi * u) + .7 * u
            if style != "street":
                lean = .02 + .064 * u
        elif kind == "bowl":
            target = 13.9 + .85 * np.sin(np.pi * u)
            lean = .038 + .079 * np.sin(np.pi * u ** 1.25)
        elif kind == "fallaway":
            target = 13.8 - 1.95 * u
            lean = .043 - .073 * np.clip(u * 1.55, 0, 1)
        elif kind == "compression":
            target = 12.25 + 1.45 * u
            lean = .04 + .053 * np.sin(np.pi * u)
        else:
            phase = 1 - u if kind == "late_double" else u
            target = 12.1 + 2.25 * phase
            if style != "street":
                lean = .025 + .062 * (1 - phase)
        width += (target - width) * w
        bank += (lean - bank) * w
        plans.append(dict(shape=kind, start=start, end=end, first_end=a["s1"], direction=a["dir"]))
        if len(plans) == (2 if style == "street" else 3):
            break
    return sorted(plans, key=lambda p: p["start"])


def measure(plans, k, w, land):
    """Evidence for the turn guide, in driving order. Measure the final surface."""
    result = []
    y, ds = land.y, land.ds
    grade = 100 * (np.roll(y, -8) - np.roll(y, 8)) / (16 * ds)
    for p in plans:
        a, b, end = [round(p[v] / ds) for v in ("start", "first_end", "end")]
        mid = np.abs(k[a:b+1])
        peak = np.flatnonzero(mid > .97 * mid.max())
        apex = a + int(peak[len(peak) // 2])
        bank = -p["direction"] * np.degrees(land.bank[a:b+1])
        approach = float(grade[a-32:a].mean())
        descent = float(grade[a:end+1].min())
        hollow = max(0., float(grade[a:a+23].max() - grade[a-43:a].min()))
        kind = p["shape"]
        if kind == "fan" and approach >= 3.5:
            kind = "uphill_fan"
        if kind in ("switchback", "rhythm") and descent <= -4 and y[end] < y[a] - 2:
            kind = "descending_" + kind
        if kind == "fallaway" and bank.min() > -.5:
            kind = "narrowing"
        if kind == "bowl" and bank.max() < 2.5:
            kind = "wide_arc"
        if kind == "compression" and not (hollow >= 5 and grade[a-43:a].min() < -1 and grade[a:a+23].max() > 1):
            kind = "unwind"
        result.append(dict(kind=kind, i0=int(a), apex=int(apex), i1=int(end), dir=int(-p["direction"]),
                           entryM=round(float(w[a-10]), 2), exitM=round(float(w[end+10]), 2),
                           bankMinDeg=round(float(bank.min()), 2), bankMaxDeg=round(float(bank.max()), 2),
                           approachPct=round(approach, 2), gradeMinPct=round(descent, 2),
                           riseM=round(float(y[end] - y[a]), 2), recoveryPct=round(hollow, 2)))
    return result
