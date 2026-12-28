# AR-01 panel index check

2026-12-28 · E.1c, D06.1, D14.1, K01 · Steward · local branch from `673b87b`

[The player’s damage skin](../worker/public/js/crumple.js) stores four lattice references per body vertex. There are 220 possible nodes. A byte holds every index from 0 to 219 exactly. Lattices with more than 256 nodes still allocate four bytes per reference. The index is separate from the four displacement weights, four strain weights and the node state. Only the index changes width. During deformation the skin reads the four offsets together and accumulates in the previous order.

## How to repeat

Use a trusted local checkout of `673b87b` for the previous implementation. The [optional comparison](../tools/bench-crumple.mjs) imports JavaScript from that checkout. Both versions use the current car builder and the same local AR-01 body file. The tool checks the Three and car-size source hashes and reports the loaded source and model fingerprints.

From the candidate repository root, pass the checkout directory as the first argument. Use the shared PC queue when applicable. Run each timing comparison alone, with a short exclusive reservation. The test needs no browser, renderer, audio device, network or game session.

```text
node --v8-pool-size=1 tools/bench-crumple.mjs ../StockReferences
node --v8-pool-size=1 tools/bench-crumple.mjs ../StockReferences --time
```

The first command checks every node index after widening to 32 bits. It compares state digests on the packed body and procedural fallback. The four strikes cover the nose at 24 Hz, right side at 30 Hz, tail at 60 Hz and left flank at 120 Hz. On the packed body use Valenza, Kronos, Marlin and Nocturne respectively. Each run includes 18 updates, detached parts on updates two and four, a save, reset and restore after update nine, and the remaining motion. The digest includes the bound positions and normals, tears, strain, mesh flags and node motion. Keep the full report with the revision and environment.

The second command uses the packed Valenza model at 60 Hz. Give each implementation its usual rehearsal. Pair each strike with the other implementation, reverse their order on alternate strikes and repeats, and report the first four separately. Each of the following twelve repetitions includes all four strikes. Timings include the impact, part removals and 36 updates. They exclude construction, reset, hashing, replay checks and presentation. A negative delta means the candidate took less time. A slow update or a regression on one strike still counts even when the mean improves.

## Branch checks on 2026-12-28

The [unit checks](../worker/test/crumple-impact.test.js) caught 384 bytes instead of 96 on the original small panel. All three now pass. They exercise reference counts of 256, 257 and 300, the ends of the actual lattice, independently reconstructed four-node deformation, fixed cockpit strain, a later position-only update and reset.

The comparison on Windows 11 build 26300, Node 26.15.0 and a Ryzen 7 9800X3D matched all eight state digests. Model SHA-256 starts with `2ce33c755296262b`. The measured savings below count index buffers in the player mesh. They exclude allocator overhead, all other buffers and GPU memory.

| Model | Vertices | References | Original bytes | Branch bytes | Saved | Expanded reference hash prefix |
|---|---:|---:|---:|---:|---:|---|
| Packed | 51,563 | 206,252 | 825,008 | 206,252 | 618,756 | `e4e998e16d539891` |
| Fallback | 21,938 | 87,752 | 351,008 | 87,752 | 263,256 | `d5cde00a235fef14` |

An extra local stress check loaded source copies with 11, 13 and 15 longitudinal slices. A synthetic mesh touched all 220, 260 and 300 nodes respectively. The largest observed references were 219, 259 and 299. Every expanded index and deformed position, normal and strain digest matched through three successive movements, including the roof, and a save, reset and restore. The stock lattice dimensions are unchanged.

## Preliminary timing and limits

A separate queue-exclusive trial on the same CPU compared four in-memory prototypes before the branch change. It used one V8 worker, the packed body and the four strike inputs above, rotating and reversing treatment order. The machine also had memory pressure from work outside the queue. These numbers describe that experiment. The opt-in command above instead compares the actual implementations in two local checkouts.

| Prototype | Mean of first four strikes, ms | Mean of next 48, ms | Paired wins out of 48 |
|---|---:|---:|---:|
| Original | 47.87 | 35.63 | — |
| Narrow indices | 50.76 | 33.48 | 36 |
| Four offset reads | 43.48 | 33.13 | 34 |
| Both | 47.71 | 31.46 | 39 |

The combined version saved a mean 4.17 ms **over the entire 36-update sequence**. Nine pairs were slower. The first four averaged nearly the same and their separate medians were 41.23 ms original and 46.08 ms combined. The four-read variant alone barely changed the mean tail strike, 34.33 to 34.24 ms. Another run of that variant lost 0.74 ms on the median tail strike. Recheck the two checkout versions on an unconstrained host before drawing conclusions about speed.

This CPU check does not measure in-game frame timing, the first visible impact, streaming, graphics driver stalls or input latency. Keep the native 1080p traffic and incident runs on the i7-4790K and GTX 1080 open.

## Follow-up on malformed impact inputs

On 2026-12-28 a pointed hit with a nonfinite normal exposed a regression in `7fe4d73`. The original mesh lost 16 mobile vertices and the first change lost 8 fixed vertices too. A zero weight multiplied by a nonfinite displacement can still produce a nonfinite coordinate. Both impact entry points now reject malformed vectors. The skin skips displacement for each zero weight while retaining independent strain.

Two new tests failed before correction and all five passed after it. Both models still matched all eight valid strike cases. The optional check now requires four distinct in-range indices and positive strain weights on every vertex. The 220, 260 and 300-node controls repeated without a change in output. The preliminary timing above predates the restored zero-weight branches. Remeasure before claiming any speedup.
