# Stock AR-01 reference laps

C.1a and H.1a, 30 December 2026. [Current v5](../tools/fixtures/stock-ar01-v5.json) · [Archived v4](../tools/fixtures/stock-ar01-v4.json) · [Archived v3](../tools/fixtures/stock-ar01-v3.json) · [Archived v2](../tools/fixtures/stock-ar01-v2.json) · [Archived v1](../tools/fixtures/stock-ar01-v1.json) · [Verifier](../tools/stock-ar01.mjs) · [Acceptance matrix](../APEX-QUALITY-SCORECARD.md)

These solo CPU checks exercise the AR-01 practice kernel and fixed inputs. **C8 remains open** until rendered grid measurements establish which scene produces the highest load. These laps provide no evidence of physical accuracy, human driving or target hardware performance.

## Version 5: the kernel that knows track version 3

Kernel `e6f79146` at `49533f0` (30 December 2026) adds track version 3, feature bits and live controls ([DRIVING-NEXT](DRIVING-NEXT.md) §14, package 0). On version 1 and 2 tracks it takes the code of kernel `d26622ba`. Version 5 of this corpus is version 4 with the new kernel hash, date and revision: no track, command, tick count or final hash changed. Checked on 30 December with `node tools/stock-ar01.mjs C1 C2 C3 C5 C6 C7`: the ten solo laps of those six cases were driven again from scratch in the new kernel and ended on the tick counts and state hashes of version 4. **C4 and C8 were not run** (they need the generated street venue). The first build of that day was kernel `d7240349` at `6e45dbc`; a review found two faults in the live controls of version 3 tracks, their repair changed the kernel bytes, and the six cases were driven again in `e6f79146` with the same result. The branch is local: nothing is live and no leaderboard event has started.

### The kernel with the surface map

Kernel `d9061ec5` at `9fef47d` (30 December 2026) adds the surface map, the materials and the track limit of a version 3 file ([DRIVING-NEXT](DRIVING-NEXT.md) §14, package 1). On version 1 and 2 tracks it still takes the code of kernel `d26622ba`. Version 5 keeps its number, because it was never live, and now names this kernel and revision: no track, command, tick count or final hash changed. Checked on 30 December with all eight cases: `node tools/stock-ar01.mjs C1 C2 C3 C5 C6 C7`, and `node tools/stock-ar01.mjs C4 C8 --street street-v2/track.bin`, first driven from scratch and then replayed from the saved logs. The twelve solo laps ended on the tick counts and state hashes of version 4, the street venue among them (35,521 ticks dry, 46,943 wet). **C4 and C8 are run for the first time since version 4**: the street venue was generated with the generator of `673b87b` taken out of the repository's history, and its bytes have the pinned SHA-256 `66a3ed4a…`. C8's rendering question stays open as before: these are solo CPU replays.

### The kernel after the review of the surface map

Kernel `226ce214` at `f234d33` (30 December 2026) repairs how gravel and sand treat a car under power ([DRIVING-NEXT](DRIVING-NEXT.md) §6 and §14). The change lies behind the surface bit of a version 3 file; on version 1 and 2 tracks the kernel still takes the code of `d26622ba`. Version 5 keeps its number and now names this kernel and revision: no track, command, tick count or final hash changed. Checked on 30 December with all eight cases, driven from scratch, and C4 and C8 replayed from the saved logs as well; the street venue is the file with the pinned SHA-256 `66a3ed4a…` made for the check before. C8's rendering question stays open.

### The kernel with the car of track version 3

Kernel `f7067da4` at `50f27ff` (30 December 2026) adds the car of a version 3 file: heave element, energy rule, brake migration and three more live controls ([DRIVING-NEXT](DRIVING-NEXT.md) §11 and §14, package 2). All of it lies behind feature bit 2; on version 1 and 2 tracks the kernel still takes the code of `d26622ba`. Version 5 keeps its number and now names this kernel and revision: no track, command, tick count or final hash changed. Checked on 30 December with all eight cases driven from scratch (`node tools/stock-ar01.mjs C1 C2 C3 C5 C6 C7`, and C4 and C8 with the street venue of the pinned SHA-256 `66a3ed4a…`). C8's rendering question stays open. After the repair of that package the kernel is `24fd6c1e` at `dba994e`: the same eight cases, driven again from scratch, end on the same ticks and hashes.

Kernel `2cf54ccd` at `0e961fe` (30 December 2026) adds the tyre of a version 3 file: friction level, pressure, tread zones and layers, growth and compounds ([DRIVING-NEXT](DRIVING-NEXT.md) §8 and §14, package 3). All of it lies behind feature bit 3; on version 1 and 2 tracks the kernel still takes the code of `d26622ba`. Version 5 keeps its number and names this kernel and revision: no track, command, tick count or final hash changed. Checked on 30 December with all eight cases driven from scratch, as above. C8's rendering question stays open.

Kernel `039e6be7` at `2dac0cb` (30 December 2026) repairs that tyre after its review: a pit stop fits a new set in every layer, the friction level counts on dry, firm ground alone, the standing car holds on the same tyre, and the brake map for the tyre has new rows for a wet road ([DRIVING-NEXT](DRIVING-NEXT.md) §8 item 14 and §14). All of it lies behind feature bit 3. Version 5 keeps its number and names this kernel and revision: no track, command, tick count or final hash changed. Checked on 30 December: C1, C2, C3, C5, C6 and C7 driven from scratch and verified; C4 and C8 with the street venue of the note above.

Kernel `10cd1d32` at `07263ad` (30 December 2026) brings the data of package 3b: gravel and sand from measurements, plain road paint, the minimum pressure as a rule, a puncture, five compounds with three named per circuit, and brakes that grew with the tyre ([DRIVING-NEXT](DRIVING-NEXT.md) §6, §8 and §14). All of it lies behind feature bits 1 and 3; on version 1 and 2 tracks the kernel still takes the path it took, so version 5 keeps its number and its laps: all eight cases were driven again and verified with this kernel.

Kernel `03231035` at `433404b` (30 December 2026) gives the tyre of a version 3 file a life: wear by zone, graining, blistering, flat spots by sliding power, a carcass that fails, and one factor of tyre life for the session ([DRIVING-NEXT](DRIVING-NEXT.md) §8 item 17). All of it lies behind feature bit 6; on version 1 and 2 tracks the kernel takes the path it took, so version 5 keeps its number and its laps: all eight cases were driven again and verified with this kernel.

Kernel `fcc17645` at `2bb69d8` (30 December 2026) repairs that life after its review: the wear by heat turns at one temperature for every compound, a tread that is worn through takes the carcass with it, loose ground rubs a tyre a fifth as much as asphalt, and the life factor of a session stops at 6 ([DRIVING-NEXT](DRIVING-NEXT.md) §8 item 17). All of it lies behind feature bit 6; on version 1 and 2 tracks the kernel takes the path it took, so version 5 keeps its number and its laps: all eight cases were driven again and verified with this kernel.

Kernel `b2bbbdca` at `cdef072c` (30 December 2026) changes one row of the version 3 materials, grass ([DRIVING-NEXT](DRIVING-NEXT.md) question 20). Version 1 and 2 tracks do not read it, so version 5 keeps its numbers.

Kernel `7f064029` at `7ddbdb3f` (30 December 2026) gives the pit lane of a version 3 circuit the water film of open asphalt; it gripped as a dry road in the rain. Version 1 and 2 tracks do not take this path, so version 5 keeps its numbers.

Kernel `b250cda5` at `21cda0f5` (31 December 2026) lays the living road of a version 3 file: unevenness of every length by the material and the age of each stretch, single things from the file, four kinds of kerb, and the air under the floor that takes the swing out of the car's body ([ROAD-SURFACE](ROAD-SURFACE.md) §8, [DRIVING-NEXT](DRIVING-NEXT.md) §7 and §14). All of it lies behind feature bit 4; on version 1 and 2 tracks, and on a version 3 track without the bit, the kernel takes the path it took, so version 5 keeps its number and its cases replay to the same states.

Kernel `4976e4f3` at `c882e756` (31 December 2026) adds the road that changes: rubber, marbles and dust on a grid over the road, and the dirt each tyre carries ([DRIVING-NEXT](DRIVING-NEXT.md) §9 and §14, package 6). All of it lies behind feature bit 5; on version 1 and 2 tracks, and on a version 3 track without the bit, the kernel takes the path it took, so version 5 keeps its number. Checked with C1, C2, C3, C5, C6 and C7 driven from scratch.

Kernel `6f3e7bf3` (1 January 2027) adds the launch revs, the slipping clutch and the shorter upshift of feature bit 9 ([DRIVETRAIN](DRIVETRAIN.md) §6.10). On a track without the bit the car drives bit for bit as before; the stock corpus is unchanged.

## Containment and scoring in v4

[World version 6](CONTRACTS.md) includes the wire above the steel fence. Kernel `d26622ba` at `e7e04ac` limits closing speed as a rail folds and preserves the contact side as a wreck slides across a joint. The change starts a fresh leaderboard event.

All seven layouts retain the v3 track bytes. On 29 December the verifier replayed all 12 saved inputs against this world and then drove them again from scratch. The 12 command files and 12 traces matched byte for byte. All tick counts and final state hashes below are unchanged. The solo guide does not test contact at speed. Use `worker/test/catch-fence.test.js` and the native crash tests for that.

## Heat exchange and rejoining in v3

Kernel `7729201e` at `40fdea4` transfers heat between brake, core and tread in equal and opposite amounts. The brake now cools as the core warms. The [thermal model](TIRE-MODEL.md) explains the remaining limits of the power estimates. Rejoining in a local AI race preserves that history. The solo guide never calls the rejoin path. V2 remains reproducible at `e41ea07`. The published event key includes the physics hash, so compare ranked laps within their original event.

The layout bytes, collision geometry, setup, tyre, wear rate, weather, guide and mixed-surface instructions are unchanged. The guide issued different commands on all 12 laps. The two independent runs, one reading the saved inputs and one generating them again, produced identical STLG and sampled CSV bytes for each v3 entry. Browser-kernel command logs agreed with the Worker referee on GP, Club, week-902651, rot-916936, circuit1 and rot-916938. The additional circuit1 lap took 33,649 ticks and finished at `5252ae8921b5012d`.

| Solo control | v2 ticks | v3 ticks | Change in ms | v3 final state |
| --- | ---: | ---: | ---: | --- |
| gp-dry | 36,019 | 36,018 | -2.5 | `73ef56f9109c385a` |
| rot-916937-dry | 33,694 | 33,688 | -15.0 | `c0d3ed2d019140a5` |
| rot-916938-dry | 32,636 | 32,635 | -2.5 | `89088fd177ac6e7a` |
| street-916942-v2-dry | 35,523 | 35,521 | -5.0 | `cda7086d161ba645` |
| week-902651-dry | 34,052 | 34,051 | -2.5 | `86436ee7afe41b53` |
| week-902651-wet | 44,630 | 44,612 | -45.0 | `f272aef1145e2d1f` |
| club-dry | 24,862 | 24,858 | -10.0 | `e22e357c66115710` |
| club-wet | 31,965 | 31,952 | -32.5 | `871f2641328b2aa9` |
| rot-916936-dry | 39,712 | 39,706 | -15.0 | `8642782d7d77a263` |
| rot-916936-wet | 52,044 | 52,023 | -52.5 | `de004fece9dda574` |
| street-916942-v2-wet | 46,957 | 46,943 | -35.0 | `25421088b318d17d` |
| club-mixed | 47,561 | 47,561 | 0.0 | `706d03688bef0f23` |

The C5 stop spans 24,578–26,226 ticks, four ticks earlier at the start of the same uninterrupted braking zone. Speed fell by 213.07 km/h. The 5% minimum pressure and 80 km/h minimum drop remain in force. C6 still has 394 ticks outside, 101 on left grass and 42 on left kerb, followed by 41,524 consecutive ticks on the road. The dry and wet Club starts reached 100 km/h at 2,567.5 and 4,957.5 ms respectively. These are assisted guide starts. The [full-pedal experiments](LIMITS-TESTS.md) use different inputs.

## Unassisted braking from 200 to 80 km/h

Run `npm test -- test/wet-stops.test.js` from `worker`. The [400 Hz check](../worker/test/wet-stops.test.js) starts each approach in dry or fully wet conditions on the test oval, with stock setup, medium tyres and wear disabled. It checks road contact, fifth gear and zero initial pressure, then ramps the pedal over 120 ms without ABS. It checks settled pressure and integrates speed between the two crossings. Tyre temperatures reflect each approach.

On kernel `7729201e`, dry and wet distances were 88.71 and 91.29 m at 50% pedal, 75.25 and 89.83 m at 60%, and 59.64 and 99.72 m at 100%. At 60% both fronts locked for 960 ms each in rain and kept rolling in the dry. Lock requires 20 consecutive milliseconds with load above 250 N, slip at or below −0.9 and rim speed at most 10% of car speed.

At the 2014 Australian GP, Lewis Hamilton estimated that rain could lengthen braking distances by roughly a third or even nearly double them. [FIA qualifying press conference](https://www.fia.com/news/australian-grand-prix-qualifying-press-conference-0). His car and conditions differed. The test checks relative distances and wheel lock without imposing a real-world ratio.

## Recovery change and event boundary in v2

Revision `3143795` limits motor recovery and changes the heat left in the discs. This changes stored energy, later deployment and the guide's inputs. The v2 kernel starts with `9fce52b4`. Use v2 with revision `e41ea07`. For v1, use the unmodified verifier, commands and kernel `0decbe14` from revision `141cad6`. Keep submitted laps attached to the event that includes their original physics hash. A time that stayed the same can still have a different final state.

The layouts, colliders, setup, mixed script, tyre, weather and 400 Hz rate stayed fixed. The guide generated different commands in 11 of 12 runs. The Club verge control retained identical commands, telemetry and state. We independently drove and refereed GP, Club, week-902651, rot-916936, circuit1 and rot-916938 in both modules. The separate circuit1 guide test changed from 33,648 ticks and `e4ad4252ef27a3a3` to 33,651 and `094e3aed392d7242`. The full v2 suite replayed saved logs and separately regenerated all twelve. Each log and sampled CSV matched byte for byte.

| Solo control | v1 ticks | v2 ticks | Change in ms | v2 final state |
| --- | ---: | ---: | ---: | --- |
| gp-dry | 35,954 | 36,019 | 162.5 | `7105cddfdabba335` |
| rot-916937-dry | 33,690 | 33,694 | 10.0 | `398f99827d42c791` |
| rot-916938-dry | 32,560 | 32,636 | 190.0 | `3a52ead03d51114a` |
| street-916942-v2-dry | 35,515 | 35,523 | 20.0 | `0ad55cd2de917fa4` |
| week-902651-dry | 34,048 | 34,052 | 10.0 | `056acc6a26945414` |
| week-902651-wet | 44,630 | 44,630 | 0.0 | `f3ec39bb064fb820` |
| club-dry | 24,859 | 24,862 | 7.5 | `70d716f8f5565e8f` |
| club-wet | 31,965 | 31,965 | 0.0 | `ffc34484ef1d1686` |
| rot-916936-dry | 39,700 | 39,712 | 30.0 | `b203d950ec2f6f18` |
| rot-916936-wet | 52,044 | 52,044 | 0.0 | `cc70005fd32a31b1` |
| street-916942-v2-wet | 46,957 | 46,957 | 0.0 | `7ea2aead4e8a2b39` |
| club-mixed | 47,561 | 47,561 | 0.0 | `621df920dc8fe7fc` |

On C5 the guide brakes continuously from ticks 24,582 to 26,226, dropping 213.02 km/h. The old interval started four ticks early. The same 5% minimum brake and 80 km/h minimum speed reduction still apply. C6 recorded 394 ticks off the asphalt with no track-limit events, 101 ticks on the left grass and 42 on the left kerb. Street variant 2 again passed the eight venue rules. Both saved adverse variants still failed the floodlight clearance check described below.

## Repeat a check

Use the repository root, Node 26.15.0 and the pinned files in this checkout. On a shared machine reserve the full run through the queue. The first two commands require only Node. Choose new output directories with existing parents.

```sh
node --test tools/stock-ar01.test.mjs
node tools/stock-ar01.mjs C1 C2 C3 C5 C6 C7 --out first-run
node tools/stock-ar01.mjs C5 C6 --from first-run --out independent-replay
```

C4 and C8 also require a generated street venue. Use Python 3.13.17 and NumPy 2.2.6 with the generator from `673b87b`. Use an empty scratch path outside the tracked venues. Keep both the track and reports. Never replace an existing fixture.

```sh
python trackgen/generate_track.py --circuit designer --seed 916942 --variant 2 --out-dir street-v2
python trackgen/pack_track.py street-v2/track.json
node tools/stock-ar01.mjs --street street-v2/track.bin --out suite-v4
node tools/stock-ar01.mjs --street street-v2/track.bin --from suite-v4
```

Omitting case IDs selects all eight. Each unique solo control runs once. With no `--from`, a separate simulator rebuilds the input log for each control. The reader checks every header, command digest, setup and expected finish before replay. With `--from` it reads the saved logs unchanged. The same checks apply. Always record the checkout revision beside a result. The manifest identifies the reference revision. Use fresh evidence paths when comparing revisions.

The optional output contains one STLG v2 command log and CSV per unique lap. A completed suite writes `report.json` last. Failure leaves any preceding evidence in place and returns a nonzero exit code. Raw files stay outside git. The 400 Hz little-endian command stream contains signed 16-bit steering, unsigned 16-bit throttle, brake and flags. Each CSV captures state after the first tick, every twentieth tick and the last tick. C6 also records every tick between 6.2% and 17.6% progress. CSV labels use the verified right-first hub order FR, FL, RR, RL and preserve raw signed slip. Capture cameras are planned separately.

## Original v1 conditions and cases

This table preserves the original observations. The v3 table above also gives the v4 solo results.

All solo inputs start from rest with the stock wing, bias and gearing detents at zero. Medium tyre code 1, wear disabled, 400 Hz physics and world layout version 5. Rain changes the physical surface and also changes the guide's line, braking and pace. Compare these wet runs as closed-loop scenarios. They cannot isolate a friction coefficient. Each exact lap includes its own immutable command, state and telemetry expectations. No automatic rebaseline is provided.

| ID | Primary route and weather | Reference ticks | Final state | Future camera | Recorded event |
|---|---|---:|---|---|---|
| C1 | GP dry | 35,954 | `fe3bcf660d4dcc13` | Cockpit | Six stretches ≥200 km/h for at least a second each, 26.5525 s combined |
| C2 | rot-916937 dry | 33,690 | `bcbe39bc226c50c7` | Cockpit | Seven stretches ≤90 km/h for ≥200 ms after the first 10 s |
| C3 | rot-916938 dry | 32,560 | `b1b2807adf80ea57` | Chase | 30.69 m relief, 11.13% maximum absolute grade |
| C4 | street-916942-v2 dry | 35,515 | `cf9848bf9892e4ff` | Cockpit | Cutler Landing Grand Prix, city layout with 1,018 city colliders |
| C5 | week-902651 dry | 34,048 | `1d6dc40202f81f8e` | Cockpit | Ticks 24,578–26,224, speed fell by 213.18 km/h under braking |
| C6 | Club left verge | 47,561 | `621df920dc8fe7fc` | Chase | Both left tyres on grass for 101 ticks and later on kerb for 42 continuous ticks |
| C7 | rot-916936 wet | 52,044 | `63048e562b85d15f` | Cockpit | 130.11 s wet and 99.25 s dry |
| C8 | street-916942-v2 wet | 46,957 | `b73f5f6de49da9fc` | Chase | Solo control for a prospective rendering test |

C6 intentionally crosses the left edge using a deterministic steering and speed script. Chassis center beyond asphalt for 394 ticks, zero track-limit events, impacts or invalid ticks. Inside wheels can unload. Surface windows require contact and at least 60 N per wheel. No right-side grass or kerb contact and all four return to the road. This case is unsuitable as a clean pace lap. The dry and wet Club controls use the ordinary guide. The separate Club performance tool uses a different pilot and command log.

### C8 · Future rendering test

Compare the street scene with the stadium at rot-916936, vegetation at Club and terrain at rot-916938. Start a local eight-car AI race in P8 with fixed Club skill, realistic aggression, pace order, three laps, no qualifying and fresh settings. Test rain on wet practice and night on dry separately. Select High at 1920 × 1080, target 60 Hz. Record actual internal resolution and adaptive changes. Keep native and adaptive results separate. Use both chase and cockpit and retain the highest measured load per subsystem.

A real grid sets a different spawn, tyre and wear policy. Record the exact grid, AI settings and random seed, lights hold, track and world identities, actual wear and compound, inputs and replay before making comparisons. A solo STLG starts in a different place and cannot substitute. Repeat representative scenarios under E.1 on the physical target with raw frame intervals, full physics and startup separated.

## Reproducibility and rejected references

The inventory contained 34 packaged track directories and 16 distinct binary layouts. The manifest pins exact track and collider digests alongside the layout ID. Six packaged routes were reproduced byte-for-byte from their original generator snapshots using Python 3.13.17 and NumPy 2.2.6. The additional street route reproduced at `673b87b`. Raw track files in `assets/tracks` remain the authoritative inputs.

| Venue | Original generator revision | Variant | Reference hash | Same recipe on 673b87b |
|---|---|---:|---|---|
| GP | 129b678 | fixed | `a536a86bb2ea2e20` | `3fe099e3126ff41b` |
| Club | 129b678 | fixed | `1af3d34e95b4c727` | `dc6618541e03fc0c` |
| week-902651 | c8ae688 | seeded | `5cfd08055b56a1e8` | `9d402ad741d90879` |
| rot-916936 | 45e5436 | 1 | `a344126f3554b2a8` | `f9ffc8f320f1a432` |
| rot-916937 | 0759c6b | 0 | `76254e5178f0a52f` | `068cf172db86f820` |
| rot-916938 | 98199e8 | 1 | `82b76602d8a3ce3b` | `9d2092e4e583d265` |
| street-916942-v2 | 673b87b | 2 | `6d39e16a8d8ced2d` | `6d39e16a8d8ced2d` |

GP, Club and week-902651 retained their station positions. Widths changed by up to 4.6 m after the grid widening in `19953f3`. Station counts for 916936, 916937 and 916938 changed from 1,349, 1,264 and 1,465 to 1,323, 1,521 and 1,797. The first trial of 916936 used variant 0 because its historical metadata omitted the variant. It produced `6595be52b083d629` on the original generator. Variant 1 exactly restored the packaged bytes. Always match the full digest before deciding two runs are comparable.

Street seed 916942 variants 0 and 1 passed the dry guide, quick lap and referee checks but failed the venue layout tests. Variant 0 (`7d901086b8dacc97`) had three overlapping floodlight and perimeter terminal boxes. Mast 171 and terminal 1005 overlapped by up to 155.0 mm in the horizontal separating-axis test. Variant 1 (`d5ec4d8f2d01cda0`) had four overlapping pairs. Mast 173 and terminal 1072 overlapped by up to 279.1 mm. These are collider box measurements. Visible mesh penetration and racing line obstruction are unverified. Variant 2 passed all eight selected venue rules. Keep the failures for a separately versioned collider review.

For a generator or kernel change, preserve v1 and the matching logs. Record the old and new versions, changed geometry and behavior, affected historical inputs and rationale. Recheck dry and wet controls, collider overlap, reference replay and the original adverse cases before introducing a new manifest. Review the scorecard's C, H and J requirements with the integration owner.

## Manual gear comparisons

Run `node tools/gear-coaching.mjs` with the stock practice kernel, colliders and course bytes. The local test replays seven pinned guides. At each eligible turn it requests one early upshift and holds that ratio into the exit. Steering and pedals keep following the guide. Only the gear the simulation actually engages counts. An ignored request or a faster wet exit should stay quiet.

On 2026-12-29 all 35 clean laps (1,253,613 ticks) matched on gear at every station and at the final state hash. The debrief identified the tested turn in 13 cases, including one wet run. The 15 remaining interventions, all seven baselines and all 35 automatic-mode comparisons had no gear tip. At Club turn five the dry intervention lost 142.5 ms on the straight. The wet one gained 50 ms there. An earlier channel check on 31 braking runs gave zero gears in every replay until the sampler read the engaged gear. Retesting those laps matched 19,840 live samples, including gears one through eight. The first station at tick zero remains empty.

The tip compares a difference of one gear held for three stations around the geometric apex. It requires similar minimum speeds, over 80 ms lost from exit to the next braking window and an eligible matched reference. Rebuild v2 distance graphs once from the existing lap commands. Lap times, input bytes and the kernel are unchanged. The difference is a practice suggestion. The test cannot establish which gear is optimal for a particular driver.

## First wet lap

When a driver has no matching recorded lap, the debrief uses a pace estimate. Its wet corner and braking limits now come from the same speed-dependent wet curves as the guide. The old estimate supplied slower base values, then used the dry curves to scale them up at speed. On the normalized 150 m radius bend in [guidance.test.js](../worker/test/guidance.test.js) this gave 43.63 m/s against the wet guide's 39.50 m/s.

For each layout compare `plannedReference(track, circuitGuide(track), true, track.S)` against `speedPlan(track, lateral, braking, true)` using the parameters from `guidePace(true)`. At stations 0 through S−1 the estimate can be slower because it starts from rest. Flag speeds exceeding the envelope by 0.1 km/h. On 2026-12-29 the number of flagged stations dropped from 2,880 of 6,470 to zero on Club, GP, rotations 916938 and 916936, and week 902651. Their prior largest overshoots were 1.84, 10.65, 22.36, 11.41 and 10.41 km/h. All five dry speed and tick arrays remained identical. These are reference estimates. They do not set physical grip limits or constrain a player's speed.
