# What the player hears in the pits

The [pit catalog](../worker/public/js/service-catalog.js) contains 56 short attacks from 14 families of prepared effects. One optional file adds 131,904 bytes over the network and 2,084,352 bytes of decoded stereo samples at 48 kHz. The motor, hammering, jack and tyre contact retain their procedural sources. If the file is missing or reduced data is enabled, service continues with those sources alone.

| Trigger | Variations | Clock |
| --- | ---: | --- |
| Front lift and rear lift | 8 | Four takes per jack at lift start |
| Release | 8 | A jack touchdown or the pneumatic vent 25 ms later, after traffic clears |
| Loosen and tighten | 12 | Four gun and two socket alternatives per phase, at each corner |
| Wheel removal and seating | 8 | Four takes per phase at that hub |
| Nose removal and seating | 8 | Four takes per phase, skipping removal when the nose is missing |
| Repair fastening | 8 | Torque or ratchet at the final tightening phase |
| Pit footsteps | 4 | The carrying crew's foot contacts |

Each action starts at most one recording. The socket replaces a gun accent and the pressure release replaces a drop accent. The procedural mechanism continues underneath. The separate pit horn is outside the service clock. Blanket handling, dry gun tests, airline coupling, loose wheel set-down and trolley movement do not have verified service callbacks. The four horn takes use the separate event system. The other five families, 20 recordings, remain available for preview.

The bank warms only on an eligible approach with sound enabled. If it arrives late the player hears only future actions. Above 48 kHz a separate 48 kHz offline decoder keeps the resident buffer small. If that decoder is unavailable, native decoding is allowed only when the expected stereo allocation fits the 4 MiB limit. This admits 96 kHz but skips the fetch at 176.4 or 192 kHz. The driver hears the corner on the appropriate side. An external camera hears the location of the working hub. A hosted visit remembers the highest presented progress through rollback. The traffic hold suspends the drop. Joining late skips the initial jack sounds.

## Reproduce the checks

Run `python tools/pack_service.py` to reproduce the bank from the repository's preview catalog and compressed sources. An optional prepared-directory argument retains the original audited input path. Use `--public <output-directory>` to write a separate copy. The 48 kHz packer checks the 144 KiB transfer and 2 MiB decode budgets, verifies quiet guards, and measures the first two-millisecond window reaching 16% of each mono peak RMS. It requires onset within eight milliseconds and the strongest window before the final ten-millisecond fade.

On 28 December 2026 the local 56-cut pack measured a maximum onset of 6.48 ms, decoded peak 0.782 or lower and loudest guard below −63 dBFS. All 14 [service checks](../worker/test/service-recordings.test.js) passed, including four simultaneous corners, all variant IDs, high-rate decoder selection and unavailable-bank fallback. These checks cover the source and scheduled voices. The combined browser regression subsequently traced all 56 cuts at both 44.1 and 48 kHz, including fallback and repair visits. Listening checks in traffic remain open.

Run `node tools/sound-regression.mjs 8788` with Chrome and the practice server. [The offline test](../tools/service-check.mjs) measures the full tool mix, the recorded component, the warning, the processed impact bus and up to ten simultaneous tools separately. A single loud gun can no longer conceal a silent second recording in this check. It exercises normal and damaged cars, late release, alternate repair takes and a deliberate first-word overlap.

On 28 December the earlier 138,864-byte bank produced all 21 individual signals at both 44.1 and 48 kHz. Each rate covered five stops. The cold-cache and warm tyre-only paths produced 19 service events apiece. The scripted repair produced 29. A simulated listener preferred the additional contact sounds on four of four level-matched pairs. The first warning was partly masked, and one offline comparison disconnected the radio before rendering. A corrected comparison kept the intercom connected and applied the real urgent priority without extra clicks. The warning was clear to that listener in both versions of all four pairs. We discarded an extra 4.5 dB reduction because it obscured some of the work. These are limited listening observations. Test on real equipment and compare full stops with actual traffic.

## Remaining checks

Check pit-lane entry, repeat stops, nose removal, final jack movement, haptics and warning cancellation in the combined game. Check real network conditions and the audio timeline after replay seeks. Neither unit tests nor an offline browser render establishes those results.
