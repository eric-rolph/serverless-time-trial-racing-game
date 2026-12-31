# Comparing corner sequences before choosing a rotation

The [2,016-seed calendar check](CALENDAR-CHECKS.md) follows changes into subsequent races and records construction and venue rejections. Keep the default picker unchanged.

The standard picker scores each lap against its character. It also compares its map to the previous six outlines and its landscape to the last two biomes. That leaves room for very different maps to ask for the same braking and turning sequence.

This offline option is for comparing **already eligible** variants. It changes neither the generator nor the weekly workflow. The seed, variant, circuit binary, identity, guide, standings and replay stay untouched. Run from the repository root with the prepared variant folders and recent rotation files.

```sh
python trackgen/circuit_quality.py --pick --before assets/tracks work/v*/rot-930000
python trackgen/circuit_quality.py --pick --before assets/tracks --sequences-v1 work/v*/rot-930000
python trackgen/test_quality.py
```

The example paths stand for folders containing `track.bin`. Pass only variants that cleared the usual gates. Compare the first JSON row of each run. Inspect any different choice before considering it for a future rotation.

## What earns credit

A single braking manoeuvre sometimes covers several named corners. One early street plan, seed 924000 variant 0, lists adjacent turns with speed losses of 111 and 189 km/h. The model predicts one braking zone from 255 to 67 km/h there. Each qualifying zone contributes at most one pair.

1. Use the dry generator model. For each stop losing at least 85 km/h, find the nearest corner speed minimum within 60 m of brake release. Use a turn of at least 30° and skip flat bends. Pair it with the next substantial turn, including across the line.
2. A repeated pair has the same steering directions, the same speed bands at release and at the following turn (below 110, 110 to below 175, 175 km/h or higher when this was written; since the judge was set to the pace of the game they are `SLOW` and `FAST` in `circuit_quality.py`, 95 and 147 km/h), and the same side of a 150 km/h speed-loss threshold. The shorter interval between minima must be at least 75% of the longer. `repetition` is the fraction matching any of the previous six circuits.
3. Check the driving trace separately. Every quarter second from two seconds before brake release to five seconds after, compare speed, signed racing-line curvature and road gradient. Elapsed time uses mean station spacing and modeled speed. The nearest earlier trace scores exp(−mean squared scaled difference). `traceMatch` gives 60% weight to the average nearest match and 40% to the strongest. A perfect match scores one. The scales are design choices. No driver measurements calibrated them.
4. A challenger needs lower repetition and a lower trace match. Both circuits need at least two pairs. Keep at least the incumbent’s predicted passing-zone count, stay within two raw quality points or better and never introduce an outline flag below 0.28 for a previously unflagged choice. An already flagged map keeps its existing shape penalty.
5. `sequenceCredit` adds 18 times the reduction in repetition to the old total, capped at three points. For example a reduction from 40% to 30% earns 1.8 points when the other checks hold. Missing history gives no credit.

## Decision record, 29 December 2026

Keep the option offline. The first continuous corner-descriptor experiment ranked four choices differently among 72 seed groups. An independent check using direction, speed classes and timing found **more** repeated pairs, 17.93% to 18.83% with a common history. Requiring both fewer repeated pairs and less similar timed traces helped, but allowed an extra similar map. That led to the outline safeguard above.

The initial exploration used 924000–924017. The rejected experiment used 925002–925073. The trace development set used 926004–926075. The final independent screen used 926076–926147. Each seed had six variants, for 1,404 streams across 234 distinct seeds. On each stream use the first admitted plan in 96 tries, batch and terrain salt zero. Keep rejected plans. Exclude missing or invalid geometry, vertical proxies below −1.25 or above +1.05 g, fewer than two speed bands or braking loss bands of 25 km/h and zero predicted passing zones. These screens precede construction and full eligibility checks.

- Of the last 432 streams, 431 yielded terrain and 408 met the screen. All six characters had 12 seeds. Only one choice changed. With a common history for each decision, repeated pairs fell from 63/368 to 62/369. With each picker carrying its own choices forward they rose to 64/369. Both rotations had 44 outline flags and 132 predicted passing opportunities. The evidence for a sustained improvement is mixed.
- Across 926004–926147 including development cases, ten of 144 choices changed using each picker’s own history. Repeated pairs went from 145/729 to 135/730 and outline flags from 86 to 82. Predicted passing zones went from 254 to 256. These counts include the effect of an earlier change on later rankings.
- On that 144-seed baseline the 10th, median and 90th percentiles of substantial turn radii were 21.4, 53.0 and 135.5 m. The corresponding modeled speeds were 65, 115 and 214 km/h. The 734 major stops lost 97, 142 and 206 km/h, with mean gradients of −6.2%, −0.2% and +5.0% respectively across the gradient distribution.

### Reproduce the changed comparison

The initial comparison included a third historical reference. Seed 926076 variant 2, attempt 4, hash `1888fc79d885e216` passed the solo gate but failed the venue clearance check. A rock fin came within 6.20 m of the road against a requirement of over 9 m. Keep it rejected. The two remaining references and both candidates passed all eight venue tests. Repeating the comparison without the rejected reference left the decision unchanged. The values below use only the four survivors.

Use generator revision `f026f6e` plus this optional picker, NumPy 2.2.6 and the dry car table for kernel `7729201e`. The commands below rebuild first-admitted research cases. Run from the repository root in a fresh output folder. All material stays local.

```sh
OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 python - <<'PY'
from pathlib import Path
import sys
sys.path.insert(0, 'trackgen')
import circuit_build as B, circuit_designer as D
from pack_track import pack, fnv1a64

for seed, v in [(926077,2), (926078,3), (926079,1), (926079,5)]:
    kind = D.character_for(seed)
    biome = D.biome_for(seed, v, kind)
    plan = D.ranked(seed, v, kind, 0, want=1, tries=96, keep=1, driven=1)[0][0]
    laid = B.lay(plan, seed, v, kind, biome)
    built, bad, info = B.build(laid, plan, seed, v, kind, biome)
    assert built, bad
    data = pack(B.export(built, seed, v, kind, biome, info, 0))
    dest = Path('work/compare') / f'rot-{seed}-v{v}'
    dest.mkdir(parents=True, exist_ok=False)
    (dest/'track.bin').write_bytes(data)
    print(dest, f'{fnv1a64(data):016x}')
PY
for road in work/compare/*/track.bin
do
    node tools/track_gate.mjs "$road" --wasm assets/practice/ar01.wasm --json || exit 1
done
EXTRA_TRACKS="$PWD/work/compare" npm test --prefix worker -- test/race-day-and-pits.test.ts -t "Venue layout rules" --maxWorkers=1
python trackgen/circuit_quality.py --pick --before work/compare work/compare/rot-926079-*
python trackgen/circuit_quality.py --pick --sequences-v1 --before work/compare work/compare/rot-926079-*
```

| Seed 926079 | Circuit de Rivolet, variant 1 | Circuit de Lunouse, variant 5 |
| --- | ---: | ---: |
| Packed hash | `8b539c7511710012` | `9b79594f7b5c77d1` |
| Quality before penalties | 88.85 | 87.19 |
| Ordinary total | 87.35 | 85.69 |
| Repeated pairs | 1/4 | 0/5 |
| Trace match | 0.77096 | 0.73480 |
| Optional total | 87.35 | 88.69 |
| Predicted passing zones | 2 | 2 |
| Stock guide lap | 79.98 s | 84.66 s |
| Quick guide lap | 74.74 s | 78.42 s |

All four binary fixtures passed `node tools/track_gate.mjs PATH/track.bin --wasm assets/practice/ar01.wasm --json`, including referee replay. A separate check used speed, steering, throttle and brake inputs from the actual guides. At each brake release after losing at least 85 km/h, compare a window from one second before to four seconds after at 50 Hz. Identify brake commands of at least 10% and combine gaps shorter than 0.3 s. Divide speed in m/s by 20 and multiply normalized steering by four. Compute the lowest root mean square difference across the four channels against any earlier window at the same pace, then average across stops. The difference increased from 0.268 to 0.278 at standard pace and 0.271 to 0.300 at quick pace. This indicates distinct actions in this example. It cannot establish enjoyment or a general improvement.

Before considering a change to rotation, rerun the full weekly search, apron and eligibility checks. Compare larger untouched seed sets, wet and dry AI fields, passing lines and driver feedback. The standard picker and its 34 archived circuit reports remained unchanged in this check.
