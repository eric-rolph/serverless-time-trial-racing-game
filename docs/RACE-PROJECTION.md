# Race position on the circuit

D18.1c, D14.1 and C.1b · 28 December 2026 · Steward, simulated engineering review · local branch on `3f4b79a`.

The race manager searches ±24 samples around its last track position. Each closer point used to move the origin of the remaining search. The search could then skip the closest point, even while stationary. The correction holds the origin fixed. It preserves wrapping, the 45 m fallback to a full search, the tie rule and the existing projection onto the local tangent.

## Repeatable checks

Run `npx vitest run test/ai-projection.test.js` in `worker` with the project dependencies installed. All five [checks](../worker/test/ai-projection.test.js) failed on the previous search. The corrected version passed them and all 198 checks across 21 selected suites including rival behavior, pit traffic and race replays. Run the [stock controls](STOCK-AR01.md) separately.

| Local CPU check | Previous search | Fixed origin |
|---|---:|---:|
| Stationary P8, rotation 916938, repeated query starting on sample 1441 | 7 distinct indices | 1441 throughout |
| Parked rescue vehicle on sample 164, 56 calls at 60 Hz | 55 nonzero speeds, peak 11.77 m/s | 0 nonzero speeds |
| Wrong nearest center sample, dry and wet starts | 1,443 of 1,680 | 0 of 1,680 |
| Gap replies differing at a tenth of a second | 145 of 1,680 | 0 of 1,680 |

The starts used the stock AR-01, P8, seven Club rivals and seed 19366. Each 8,400-tick drive used the same recorded controls on both revisions, with either zero or five stationary 60 Hz calls before green. Every 20 ticks the reference scanned all 1,465 points for the horizontally closest center. It then used that point’s tangent and the live timing table. The gap check used the staged engineer text from `19d5172`. It tested the car ahead, without audio playback.

With the correction the two starts per surface gave identical player state, rival motion and replay sample hashes. The previous starts differed. Corrected wake and rival decisions can change new race outcomes. Saved race clips use recorded poses. Copies of the 600-frame recordings matched when sampled backward at 125 ms intervals. All twelve solo input logs and their CSV traces matched across 459,483 ticks. No kernel or replay format changed.

The checks cover a synthetic crossing with a valid recent position. Reacquiring the correct route after a reset directly on a crossing remains unverified. Check full races, overtakes and deployed replay controls separately. No physical latency or performance result is implied.
