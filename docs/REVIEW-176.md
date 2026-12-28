# Apex verification notes for release 176

[Pull request and original test notes](https://github.com/eric-rolph/serverless-time-trial-racing-game/pull/176) · [CI on e7db230](https://github.com/eric-rolph/serverless-time-trial-racing-game/actions/runs/52353886962) · [Scorecard](../APEX-QUALITY-SCORECARD.md)

## D01.1 and D13.1 · Match direction at each contact patch

High priority. A backwards-moving car could report driven-wheel spin as braking, while genuine front wheel locks were silent. The old sign convention assumed forward motion. Selecting first while still rolling backwards exposes a fix based only on gear. The corrected observer projects travel onto the steered wheel, uses measured support and retains a fallback for older feeds without wheel data.

Use [travel-slip](../worker/test/travel-slip.test.js), [road feedback](../worker/test/road-feedback.test.js) and [audio](../worker/test/audio.test.js). From `worker`, run `npx vitest run test/travel-slip.test.js test/road-feedback.test.js test/audio.test.js`. On the development host, first apply the shared queue requirements.

A separate instrumented stock-car comparison read values at 400 Hz on a straight. Reverse acceleration produced 1,018 dry and 732 wet rear false lock cues before the fix and zero after. Braking in reverse restored 347 dry and 351 wet supported front-lock samples. A shift back to first during rollback restored another 498. The controlled runs preserved all eight compared physical state hashes. Concurrent channels and adjacent ticks are correlated. This is a signal check. It cannot establish how accurately a person identifies the wheel or how a physical brake pedal feels.

## D06.1, D07.1, D11.1 and D20.1 · See and recover the car

- [Keyboard](../worker/test/keyboard.test.js), [touch](../worker/test/touch.test.js) and [online controls](../worker/test/online-controls.test.js) cover selection, neutral input and release. Reproduce from a standstill in first, with the throttle released. Press downshift, reverse, hold upshift during braking and confirm the car stays in reverse until a fresh press near rest.
- [TV direction](../worker/test/tv-director.test.js) covers race and replay selection. Run an AI race, switch to TV, follow a rival, let the director resume and review a replay. Check both camera focus and the microphone orientation. Incident occlusion has a separate D07.2 review.
- [Floor contact](../worker/test/spark-contact.test.js) covers ground, speed, load and frame cadence. Run the GP guide through a loaded section, then replay from chase at normal and reduced speed. Compare chip motion, wet suppression and soft ground.
- Local Chrome on the RTX 5090 showed −16 km/h on keyboard and −11 km/h on emulated touch. A fresh upshift was required. Automatic TV held a valid subject for 264 sampled frames and four station types appeared in replay. A strongest-frame comparison showed 1,076 changed pixels with 111 bright ones. This checks for a visible effect. It cannot establish physically correct intensity.

## Production check on December 28, 2026

[Deployment 52357385403](https://github.com/eric-rolph/serverless-time-trial-racing-game/actions/runs/52357385403) served be8aaee at 18:25:20 UTC. The first tree comparison stopped because the unmerged checkout lacked two concurrent documentation changes. We compared their hashes to 58e58f1, verified no other differences from the tested pull request, then reran against the exact merged checkout. All 244 normalized source entries and 56 media files (9,844,971 bytes) matched. Rotation 916938 and its physics binary matched too.

In a new muted desktop Chrome profile the production app showed R and −11 km/h with keyboard input. Touch emulation showed R and −10. Both required the stop and new upshift. The first script had expected a local-only countdown shortcut. The deployed test waited for the lights. The automatic TV director tracked a rival in 288 of 288 sampled foreground frames across 39 stations. The selected rival stayed inside 0.283 of the normalized screen centre on both axes. Manual selection and return to automatic coverage worked. The guide lap through Practice showed pit wall, telephoto, kerbside and aerial coverage. Eleven sampled replay views each showed at least 2,109 changed pixels normalized to 640 × 360 when the subject was hidden.

For the same production guide, the contact signal was positive in 1,134 sampled frames and up to 18 chips were active at once. The strongest image difference also contained other visible changes. Do not use that count as a spark size measurement. Isolate a single layer against a repeated-render control, then compare daylight and wet visibility. No driving session was posted. These are functional checks on a development system, with no assertion about real-time frame rates.

## A.1 and J.1 · Reconciliation

A read-only scan against 58e58f1 found 336 local branches and 162 linked checkouts. 78 checkouts had local changes. Logical size was 48.94 GB excluding the object database and links. Shared files can count more than once. Fourteen groups had identical committed diffs from their merge base. Squash merges, working edits and repeated patches make ahead counts unsuitable as a release index. Private paths and the detailed file list stay local.

- The release branch was based on 2947c20 with twelve unique commits. The only concurrent changes on main were the two goal documents. Both were preserved through the merge. All other files matched the tested head.
- The rescue tree includes earlier TV edits. Integrate only the remaining incident and contact changes, then rerun the TV tests. The assisted exit work shares medical animation code and needs a combined motion review.
- The recording and engineering trees share a common mix. Apply its common commits once. Reconcile observer, replay and radio changes against current main before judging the combined audio. Separate work on the score predates the reverse update. Check every scene transition after joining.
- The old [feature list](MUST-HAVES.md) described setup and player racing as open. The [driving guide](DRIVING-GUIDE.md), [setup tests](../worker/test/car-setup.test.js), [room tests](../worker/test/race-room.test.js) and [online guide](ONLINE.md) document the supported scope. Hosted codes and direct replies are distinct. The latter remains manual. Local practice with a checkout is a separate case from an installed site's offline update and restart.

## Confidence and open checks

| Review dimension | Evidence and remaining work |
|---|---|
| Completeness | Partial. Real control hardware, simultaneous incidents, busy replay cuts and extended sessions remain open. |
| Realism | Simulated review. Chip timing and path were inspected. Compare density with calibrated references and test steering feel with drivers. |
| Correctness | High confidence for the named traces. Repeat on mixed wheel travel, airborne recontact and low-speed pivots. |
| Player experience | Limited confidence. Verify reverse discoverability and gaze comfort in first-time sessions. |
| Performance | Unverified. Run E.1 on target with full simulation in each preset. |
| Reliability | A shared-host run exceeded a medical animation test timeout. Preserve that result and rerun unchanged under normal load. |
| Integration | Check deployment bytes and browser behavior independently, including the unchanged track, physics and existing banks. |
| Evidence quality | Automated and simulated observations. Physical wheel, latency, consenting human audio and independent device measurements remain open. |
