# What the player hears in the pits

The [pit catalog](../worker/public/js/service-catalog.js) contains 21 cuts from the prepared effects library. A single optional file adds 138,864 bytes over the network and 1,974,104 bytes of decoded stereo samples at 48 kHz. The motor, socket, hammering, jack and tyre contact still have procedural sources. They continue when the file is missing or the driver requests reduced data.

| Trigger | Variations | Clock |
| --- | ---: | --- |
| Front lift, rear lift, release | 3 | Actual lift start and the release after traffic clears |
| Wheel gun loosens and tightens | 6 | Each corner's work phase |
| Wheel leaves or seats on its hub | 4 | The same corner's pull and fit phases |
| Nose comes off, seats and locks | 6 | Repair crew progress, accounting for a missing nose |
| Pit footsteps | 2 | The carrying crew's foot contacts |

The bank warms only on an eligible approach with sound enabled. If it arrives late the player hears only future actions. The driver hears the corner on the appropriate side. An external camera hears the location of the working hub. A hosted visit remembers the highest presented progress through rollback. The traffic hold suspends the drop. Joining late skips the initial jack sounds.

## Reproduce the checks

Build the optional bank from the authorized local library with `python tools/pack_service.py <prepared-directory>`. This writes the file and catalog, so use a separate working copy to compare hashes. Run `node tools/sound-regression.mjs 8788` with Chrome and the practice server. [The offline test](../tools/service-check.mjs) measures the full tool mix, the recorded component, the warning, the processed impact bus and up to ten simultaneous tools separately. A single loud gun can no longer conceal a silent second recording in this check. It exercises normal and damaged cars, late release, alternate repair takes and a deliberate first-word overlap.

On 28 December the candidate produced all 21 individual signals at both 44.1 and 48 kHz. Each rate covered five stops. The cold-cache and warm tyre-only paths produced 19 service events apiece. The scripted repair produced 29. A simulated listener preferred the additional contact sounds on four of four level-matched pairs. The first warning was partly masked, and one offline comparison disconnected the radio before rendering. A corrected comparison kept the intercom connected and applied the real urgent priority without extra clicks. The warning was clear to that listener in both versions of all four pairs. We discarded an extra 4.5 dB reduction because it obscured some of the work. These are limited listening observations. Test on real equipment and compare full stops with actual traffic.

## Remaining checks

Check pit-lane entry, repeat stops, nose removal, final jack movement, haptics and warning cancellation in the combined game. Check real network conditions and the audio timeline after replay seeks. Neither unit tests nor an offline browser render establishes those results.
