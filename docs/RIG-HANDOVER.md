# Handing control back to a gamepad

A calibrated rig and a separate gamepad can stay connected at the same
time. When both are at rest the rig can take over. Previously this froze
the gamepad's last steering and digital pedal positions. The next stick
movement could briefly revive a pedal released a second earlier.

[Input sampling](../worker/public/js/input.js) now clears the old stick
and pedal history when the idle rig takes over. The next stick turn ramps
from centre. Steering on the wheel stays direct. The traction indicator
follows the accelerator in use, including a keyboard sharing a wheel.
Calibration, assist choices and command format are unchanged.

## Reproduce with synthetic snapshots

Run the [handover tests](../worker/test/rig-handover.test.js) from
`worker` with `node node_modules/vitest/vitest.mjs run --maxWorkers=1 --no-file-parallelism test/rig-handover.test.js`.

Hold one input for 200 samples, release it for 400 and steer right.
Use 2.5 ms input steps, constant 34 m/s telemetry and a centred wheel.
Compare the first quantized command and count samples with unwanted input.
Apex steering is positive to the left. The following measurements compare
the local correction with `086d5bb` on 29 December 2026.

| Previous gamepad action | First command before | Wrong samples before | First command after | Wrong samples after |
|---|---:|---:|---:|---:|
| Digital gas | 63,241 / 65,535 | 28 | 0 | 0 |
| Digital brake | 62,914 / 65,535 | 24 | 0 | 0 |
| Left, Normal | +7,407 | 9 | −208 | 0 |
| Left, Pro | +31,155 | 34 | −450 | 0 |

For the indicator, reduce delivered throttle with rear slip and switch to
a wheel with no accelerator. Previously all 400 subsequent clean samples
still showed traction control. Now none do. A genuine cut below 94% of
demand still lights the indicator on the rig or a shared keyboard.

A second synthetic comparison varied speed, assist level, trigger mapping,
steering direction, rig type and connection timing. Unwanted pedal or
opposite steering commands appeared in 252 of 540 sequences before the
change and none after. The recorded checkpoints matched in the 288
previously clean sequences.

These tests exercise the command path with injected readings. They cannot
measure physical input lag, actual force feedback, driving feel or how often
players encounter this handover. Repeat on real hardware and check the
display and force release through disconnect and reconnect.

## Repeat on a built race

Run `node tools/rig-handover-check.mjs PORT app-HASH.js` through the GPU
queue against a built local practice server. Supply the exact bundle name.
[The check](../tools/rig-handover-check.mjs) starts eighth, holds the gamepad
accelerator, coasts on the idle wheel for a second, then steers right.
It disconnects the virtual wheel while braking and reconnects it for
another second of coasting. A left turn and a return to the right test both
directions. No physical controller is polled.

On loopback the observer reads every quantized input to the car. The
`--live` option in place of the port uses a private, read-only browser and
examines the local race replay. This lower sampling rate can miss brief
pedal pulses. The values represent commands before the hydraulic response.
