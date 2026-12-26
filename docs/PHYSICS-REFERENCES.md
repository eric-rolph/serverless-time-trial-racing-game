# Comparing steering, braking and suspension

The [library](../physics/references/) records small, repeatable manoeuvres. A historic FISI 2012 is useful for diagnosing response shapes. Its acceleration, braking limits, grip and steering loads do not set 2026 Formula One performance targets.

**Edition 1 contains Apex measurements only.** Its rFactor 2 manifest describes the planned build, car and tracks. The reference list is intentionally empty. An audit can verify the Apex runs in this state. A requested calibration fails until an edition has compatible measurements from both tracks.

## Run a comparison

Choose **Simulation checks → audit** in GitHub Actions for the portable checks, or **reference** to require measurements. The public Linux jobs have read-only permissions, use the checked-in WebAssembly binary and publish a table in the summary and a single JSON object in the job log. The reference job has no package installation, service, cache or artifact upload. Git contains the permanent experiment history. No game installation is required by the verifier.

For local verification on Node 22, run the following through the shared PC queue when applicable. Paths for generated reports should point outside the library.

```sh
node --test tools/reference/*.test.mjs
node tools/reference/verify.mjs --out /tmp/result.json --report /tmp/result.md
node tools/reference/verify.mjs --require-reference
```

Use `--kernel path/to/experimental.wasm` for an isolated development sample. The CLI checks the stock binary against the car data digest by default. A kernel variant must retain the state ABI and setup protocol. Only a checked-in release kernel can be used for a baseline or acceptance.

## What a run measures

* The probe prepares a dry car on medium tyres at stock wing, gearing and brake balance. No wear, boost, DRS, control aids or mid-test gear changes. Entry requires a settled 200 ms speed window within 0.25 km/h. Only preparation uses a speed controller. Measurement uses explicit quantised commands.
* Three fresh 400 Hz runs must agree exactly, including the command and vehicle-state digests. The ordinary fixtures run left and right at 100 and 150 km/h, 40% and 70% braking from 180 to 80 km/h, and a 20 mm rise paired with a flat control on identical commands. The v2 road uses the production contact model and road texture.
* Steering uses the actual mean front wheel angle. Positive yaw and lateral acceleration mean left. The final half-second captures transient response after the ramp. Peak acceleration is the most extreme signed 200 ms moving mean. Horizontal distance integrates speed between interpolated downward crossings. Average deceleration uses the same interval and 9.81 m/s².
* A synthetic rise cannot establish real-world kerb accuracy. Compare spring travel to the settled position. Keep suspension and vertical peaks out of scoring until surface profile and bandwidth match. The FFB column measures torque at the Apex rim before device processing. A steering shaft reading and a normalised force command cannot substitute for that channel.

## Admitting a measured edition

Use controlled offline sessions. Keep recordings, screenshots, player details, installation paths, game files, tools that operate the game and plug-ins outside the repository. Add only a reviewed `physics/references/rf2-vN.json` and its associated numeric experiment records. The schema in [library.mjs](../tools/reference/library.mjs) restricts every key, unit and label. A new edition starts with a fresh baseline. Existing records are append-only on pull requests.

1. Record the simulator build, car, package versions, [telemetry interface](https://github.com/TheIronWolfModding/rF2SharedMemoryMapPlugin), extractor version, controls and conditions. Prove the surface is dry and level, the wing closed, and assists disabled apart from any documented auto clutch. Verify steering lock and range independently. Use filtered steering, pedal and achieved speed. Wheel range alone does not establish a road-wheel angle.
2. Select the protocol on Portland, freeze it and repeat independently at Zandvoort. Never use the holdout to optimise a candidate. Each track needs 3–12 trials per input, consecutive telemetry, matching controls, the same selected gear and comparable setup, surface, fuel and temperature. Treat unknown channels as missing. Withhold the case if the mandatory inputs are unavailable.
3. Store only the sanitised per-trial summaries and uncertainty in physical units. State measurement error separately from observed dispersion. The effective noise band is the maximum of the declared uncertainty, farthest repeat from the median and a conservative resolution floor. Bounds and floors are in `CHANNELS`. They are engineering guardrails, not estimates of statistical confidence.
4. Verify the candidate on both tracks using the same edition, Apex protocol, test road and verifier as the original and prior accepted runs. The result reports reference ranges, medians, signed candidate error and the reduction in absolute error since each baseline. A positive gain means closer. Rank a gap only when it exceeds noise in the same direction on both tracks. Stopping distance, yaw and lateral response take priority over their secondary measures. Break ties by the smaller noise multiple across the tracks. Investigate car design differences before changing physics.

## Record every decision

Run the comparison from the exact committed Apex revision. Review the proposed JSON before staging the numbered record. Never commit a raw local report or a game installation folder.

```sh
node tools/reference/verify.mjs --record baseline
node tools/reference/verify.mjs --record observed
node tools/reference/verify.mjs --kernel path/to/experimental.wasm --record rejected
node tools/reference/verify.mjs --require-reference --record accepted
```

These are separate decisions. Use `baseline` once per edition, `observed` when a trial is inconclusive, and `rejected` for failed experiments. A regression still returns a failing exit code after saving the rejected result. Retain that record when reverting the experimental physics. Each numbered record includes the previous record digest, immutable reference and verifier digests, original and last accepted revisions, candidate revision, binary, command and state digests, comparisons, exclusions and disposition. A rejected or observed run never becomes the next baseline. A `check` is a preview only.

A gain must exceed noise at both sites on the same measure. A regression beyond noise on either site against either baseline fails the comparison. A passing comparison only makes the change eligible for review. Require the independent vehicle, brake, grid, delay, replay, determinism, referee and safety checks before merging. A measured edition or method change needs a new baseline and a new identifier. Do not splice improvement percentages across editions.
