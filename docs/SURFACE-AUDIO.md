# Wheel and surface recordings

Each loaded tyre has a rolling voice and an optional water voice. They feed the normal road channel in driving and replay. The [mixer](../worker/public/js/surface-recordings.js) follows contact pressure, tread speed, travel, side slip and suspension movement. The tyre synthesizer continues to produce grip cues and the 42 cm kerb rhythm. It backs off its ground and spray layers only where a recording plays. Grip warnings, nearby rivals and radio calls reduce the level of the recordings.

## Where contact happens

The [geometry sampler](../worker/public/js/surface-geometry.js) projects each hub onto the adjacent road segments. The signed racing line determines how much shed rubber lies under the tyre. A wet wheel can reach a low spot in the road. On a short crossing, the rear tyre still throws spray through the channel cleared by the front, with a single bow wave on that side.

The first strip past the white line is still paved. A tyre can touch the visible verge before reaching the simulation's 1.35 m grip boundary. The sampler follows the painted apron, raised kerb, cobbles, soil border and gravel triangles, including their edge fades. It cannot change grip, forces, race limits or timing. Older replays can reconstruct hubs from the chassis pose. Their suspension and load are estimates when telemetry is missing.

A tyre briefly lifted by a kerb goes quiet and can resume at the same point in the recording. A landing needs a measured interval off the ground followed by load. Steady motion through a material continues without replaying its entry hit. Changing tracks or seeking clears moving voices, hit history and rubber pickup.

## Pack the approved effects

The [catalog](../worker/public/js/surface-catalog.js) lists 22 playable slices in eight MP3 banks. The only inputs are the prepared Apex effects in `bed/`, `impact/` and their associated audits.

| Prepared input | Use |
| --- | --- |
| `l_grass_b`, `l_gravel_a`, `l_sand_a` | Turf, loose stones and desert sand |
| `l_roadrough_b`, `l_kerb_b` | City paving and slower kerb pulses |
| `l_rain_a`, `l_mud_b` | Water under the tread and wet turf |
| `s_sod` 1–2, `s_gravelhit` 1–3, `s_ground` 1 | Entering or disturbing loose ground |
| `s_kerbin` 1 and 3, `s_kerbout` 2, `s_bump` 1–2 | Striking a raised edge, dropping off it or landing |
| `l_puddles_a` | Four short splashes, with independent fades |

With Python 3.11 or later and FFmpeg on PATH, run `python tools/pack_surfaces.py PREPARED_DIR`. The packer verifies digests and decoded frame counts before publishing. Six loops retain their original encoded bytes. The sand edit skips three splash-like passages with 60 ms crossfades. Loop guards stay outside the playable region. The edge bank holds all short effects, separated by gaps.

After audio unlock the browser can load one bank at a time for the current circuit and conditions. A dry session needs no water banks. The decoded budget is 20 MiB, reduced to 12 MiB for small-memory or data-saving devices. A higher sample rate may leave fewer banks in that budget. A missing recording leaves its procedural fallback available.

## Check the result

Run `worker/test/surface-recordings.test.js` with Vitest from the worker package. The tests cover edge interpolation, stereo mapping, unloading, material changes, replay discontinuities, priority, loading limits and unchanged tyre output.

For a silent browser check, install the tools dependencies and Chrome. From the repository root run the following commands under the shared render queue.

```sh
node tools/surface-review.mjs
node tools/surface-review.mjs --fallback
```

The tool steers the practice WASM car on the club and GP opening straights. It renders the same measured runs through the 48 kHz worklet and the 44.1 kHz fallback in separate invocations. It checks that the middle and hard margin stay clear, each one-sided excursion favors the correct channel, the return to asphalt ends the rolling sound and the wet pass crosses water. Two additional checks reuse those positions with a pit asphalt override and a chassis-only replay.

The reported left and right levels are measured after each recording's filters and pan, before the road bus. These checks do not establish how clearly listeners can identify a surface in the full mix.
