# Wheel and surface recordings

Each loaded tyre has a rolling voice and an optional water voice. They feed the normal road channel in driving and replay. The [mixer](../worker/public/js/surface-recordings.js) follows contact pressure, tread speed, travel, side slip and suspension movement. The tyre synthesizer continues to produce grip cues and the 42 cm kerb rhythm. It backs off its ground and spray layers only where a recording plays. Grip warnings, nearby rivals and radio calls reduce the level of the recordings.

## Where contact happens

The [geometry sampler](../worker/public/js/surface-geometry.js) projects each hub onto the adjacent road segments. The signed racing line determines how much shed rubber lies under the tyre. A wet wheel can reach a low spot in the road. On a short crossing, the rear tyre still throws spray through the channel cleared by the front, with a single bow wave on that side.

The first strip past the white line is still paved. A tyre can touch the visible verge before reaching the simulation's 1.35 m grip boundary. The sampler follows the painted apron, raised kerb, cobbles, soil border and gravel triangles, including their edge fades. It cannot change grip, forces, race limits or timing. Older replays can reconstruct hubs from the chassis pose. Their suspension and load are estimates when telemetry is missing.

A tyre briefly lifted by a kerb goes quiet and can resume at the same point in the recording. A landing needs a measured interval off the ground followed by load. Steady motion through a material continues without replaying its entry hit. Changing tracks or seeking clears moving voices, hit history and the audio mixer’s short pickup envelope.

On mapped dry asphalt each measured hub can carry a quiet rolling texture. It needs vehicle motion and tread rotation together. Load and suspension motion shape it. Warnings can silence it without restarting its playhead. A tyre on the verge or kerb ducks the other wheels’ asphalt sound. Chassis-only replays keep the synthesized road. No new asphalt grade is inferred.

## Loose rubber in a local race

The player’s four tread textures accumulate dirt and loose rubber independently. The same signed racing line and loaded contact drive fresh rubber, spray and floor sounds. Fresh rubber needs a speed above 26.5 m/s, less than 35% wetness and a tyre on the asphalt away from the groove. Rubber already on the tread wears away over distance. A wheel in the air or missing from the car cannot collect or shed it. These deposits are visual and acoustic. They do not change grip or simulate graining.

A tyre on a raised kerb can extend into the region where the road map predicts soil. The recorded wheel material takes precedence there. A local race saves two 8-bit amounts per hub and packs four material codes into the existing motion flag. That costs 28,800 extra bytes in the two-minute player ring or 52,096 bytes with eight full incident windows. The shared lap and network formats are unchanged. A replay holds the previous set and sidewall colour until the first captured frame with replacement tyres. Ending review restores the live tyres.

To reproduce, run the surface, audio and local race motion tests under `worker` and use `node tools/race-review-check.mjs` in the GPU queue. The latter starts local practice, records a synthetic tyre change on an actual grid, rolls the history past it, then checks rewind, pause, double speed, sidewall changes and exit. The wrong-side audio check compares identical worklet inputs with and without rubber while two wheels are in grass. It measures the change in the road channel. Engine, radio and opponent masking still need separate listening tests.

## Pack the approved effects

The [catalog](../worker/public/js/surface-catalog.js) lists 23 playable slices in nine MP3 banks. The only inputs are the prepared Apex effects in `bed/`, `impact/` and their associated audits.

| Prepared input | Use |
| --- | --- |
| `l_roadmid_b` | Loaded tyres turning on dry asphalt |
| `l_grass_b`, `l_gravel_a`, `l_sand_a` | Turf, loose stones and desert sand |
| `l_roadrough_b`, `l_kerb_b` | City paving and slower kerb pulses |
| `l_rain_a`, `l_mud_b` | Water under the tread and wet turf |
| `s_sod` 1–2, `s_gravelhit` 1–3, `s_ground` 1 | Entering or disturbing loose ground |
| `s_kerbin` 1 and 3, `s_kerbout` 2, `s_bump` 1–2 | Striking a raised edge, dropping off it or landing |
| `l_puddles_a` | Four short splashes, with independent fades |

With Python 3.11 or later and FFmpeg on PATH, run `python tools/pack_surfaces.py PREPARED_DIR`. The packer verifies digests and decoded frame counts before publishing. Six loops retain their original encoded bytes. The sand edit skips three splash-like passages with 60 ms crossfades. Loop guards stay outside the playable region. The edge bank holds all short effects, separated by gaps.

The asphalt edit takes 2.000–7.280 s of the prepared bank with an 80 ms equal-power overlap. Its 5.2 s loop has 50 ms of guard at each end. The MP3 adds 149,856 bytes and decodes to 2,035,200 bytes at 48 kHz stereo.

After audio unlock the browser can load one bank at a time for the current circuit and conditions. A dry session needs no water banks. The decoded budget is 20 MiB, reduced to 12 MiB for small-memory or data-saving devices. A higher sample rate may leave fewer banks in that budget. Asphalt loads last if it fits. When rain needs the space, asphalt can yield its slot. A missing recording leaves its procedural fallback available.

## Check the result

Run `worker/test/surface-recordings.test.js` with Vitest from the worker package. The tests cover edge interpolation, stereo mapping, unloading, material changes, replay discontinuities, priority, loading limits and unchanged tyre output.

For a silent browser check, install the tools dependencies and Chrome. From the repository root run the following commands under the shared render queue.

```sh
node tools/surface-review.mjs
node tools/surface-review.mjs --fallback
```

The tool steers the practice WASM car on the club and GP opening straights. It renders the same measured runs through the 48 kHz worklet and the 44.1 kHz fallback in separate invocations. It checks that the middle and hard margin stay clear, each one-sided excursion favors the correct channel, the return to asphalt ends the rolling sound and the wet pass crosses water. Two additional checks reuse those positions with a pit asphalt override and a chassis-only replay.

The dry column measures asphalt separately so the left and right readings still isolate the other surfaces. Levels are measured after each recording's filters and pan, before the road bus. These checks do not establish how clearly listeners can identify a surface in the full mix.

## Surface and weather handoff

Use the existing final `extras` object on EngineAudio.update. Each tyre entry shares the same index as the corresponding physics wheel. Keep values synchronized to state.tick, including on replay. No independent audio weather timeline is needed.

```js
extras.tyres = [
  { material: "kerb", kerb: "ramped", waterDepth: .1, temperature: 73 },
  { material: "asphalt", waterDepth: .12, temperature: 76 },
  { material: "metal", stepMm: 4, temperature: 91 },
  { material: "grass-grid", looseness: .3, temperature: 92 }
];
extras.weather = {
  rain: .18, waterDepth: .12, wind: { right: -9, forward: 12 },
  lightningDistance: 343, lightningId: 5, spray: .33
};
```

### Material names

| Physics | Audio | Detail |
| --- | --- | --- |
| asphalt | oldAsphalt | Irregular aggregate |
| asphalt-new | freshAsphalt | Fine, subdued |
| asphalt-coarse | coarseAsphalt | Raised upper band |
| asphalt-polished | polishedAsphalt | Thin hiss over a lower base |
| concrete | concrete | 4.8 m seams |
| paint | paint | Bright contact patch |
| kerb-flat | flatKerb | Short-grain roll |
| kerb-ramped | rampedKerb | Entry and suspension return |
| kerb-rumble | rumbleKerb | Measured teeth when mapped |
| kerb-sausage | sausageKerb | Deeper entry and longer rebound |
| turf | artificialTurf | Close-set ribs |
| run-off | pavedRunoff | Hard paving seams |
| run-off-abrasive | abrasiveRunoff | Rough grain and loose fragments |
| grass | grass | Irregular low-frequency roll |
| gravel | gravel | Continuous crunch with floor hits and pickup |
| sand | sand | Moving low band |
| dirt | dirt | Coarse dragging and debris |
| grass-grid | grassGrid | Broken 36 cm grid |
| cobbles | cobbles | 6 mm blocks every 12 cm, repetition at speed in m/s divided by .12 |
| metal | metal | One 3–5 mm step on entry, then sheet resonance |

Use `material: "kerb"` with `kerb` set to flat, ramped, rumble or sausage as an alternative. Bare kerb defaults to rumble. Audio names, road, and 0/1/2 stay valid. An unknown explicit name warns once per name per module load and uses asphalt. Omission preserves existing track detection. The light tier keeps independent material and weather events, cockpit controls and the existing grip voice. It drops the extra continuous tread, motion and secondary spray layers.

### Per-wheel object

| Key | Units and range | If omitted |
| --- | --- | --- |
| material | Table name | `wheel.surfaceMaterial`, then `sim.tireMaterial(i)`, then geometry and legacy surface detection. `extras.materials[i]` takes priority over this object. |
| kerb | String shape | Rumble for bare kerb |
| stepMm | Millimetres, 3–5 | 4 for metal, 6 fixed for cobbles |
| looseness | Fraction 0–1 | Material default. `extras.looseness[i]` takes priority. |
| waterDepth | Normalized local water 0–1, dry to saturated | Shared water depth. Only detailed rolling and tread layers use this per-wheel override. |
| temperature | °C, 20–140 | `sim.tireTemp(i)`, then 80 |
| wear | Fraction 0–1, 0 fresh | `sim.tireWear(i)`, then 0 |
| graining | Severity 0–1 | `sim.tireGraining(i)`, then 0 |
| blistering | Severity 0–1 | `sim.tireBlistering(i)`, then 0 |

Do not duplicate load, slip, contact, spin, flat spots or speed inside this object. Use the existing channels documented in SOUND-INPUTS.md. For direct sound design calls `surface` also accepts the optional kerb shape and stepMm. Zero load or speed mutes rolling noise.

### Weather object

| Key | Units and range | If omitted |
| --- | --- | --- |
| rain | Intensity 0–1 | Positional wetness, else dry |
| waterDepth | Normalized road water 0–1 | Positional wetness, else dry |
| wind | Object with signed right and forward components in m/s, car-relative direction of arrival, strength capped at 30 m/s | Calm. A scalar magnitude in m/s plus direction in radians also works. |
| direction | Radians positive right, zero ahead | 0, ignored with complete vector |
| lightningDistance | Nonnegative metres | stormDistance, otherwise no roll |
| lightningId | Unique non-null string or number per flash | flash, otherwise no roll |
| spray | Normalized nearby car spray 0–1 | draftLevel, then 0 |
| draftPan | −1 left through +1 right | Existing draftPan, then centre |
| stands | Nearby canopy amount 0–1 | Active crowd proximity, otherwise zero |

Use both lightning fields together. Repeating the same ID does not schedule another roll. The delay is distance divided by 343, in simulated seconds. The cockpit rain hits decay independently from tyre wash. Keep normalized depths distinct from physical millimetres until the weather and physics teams agree on a conversion.

### Verification

The sound-detail test checks all 20 names and distinct bands, collision-free aliases, one warning per unknown, block spacing, metal entry count and height response, vector pan, speed and propagation. The local listening room enumerates all profiles from the same table. The extra inputs have been exercised with synthetic telemetry. Live producer wiring and blind human discrimination remain open.
