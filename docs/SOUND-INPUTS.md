# Apex audio integration

Audio 001, local implementation. The listening room supplies the proposed fields directly. Live coverage depends on which fields the running car, replay and weather systems supply.

## Call site

Keep calling `EngineAudio.update(state, throttle, sim, dtMs, idle, offTrack, brake, camera, wetness, eye, rate, brakeHeat, wallProx, damageAudio, extras)` from the render frame. Reuse the state, extras and arrays. New values go on the **last argument**. Array indices follow the physics wheels, including replays. Audio reorders into driver left front, right front, left rear, right rear using orientation and hub positions when present.

```js
// Example of a future producer at one instant. Send measured values.
Object.assign(extras, {
  materials: ["freshAsphalt", "gravel", "paint", "oldAsphalt"],
  looseness: [0, .86, 0, .04],
  tyres: Array.from({length: 4}, () => ({
    temperature: 88, wear: .25, graining: .04, blistering: 0
  })),
  weather: {rain: .32, waterDepth: .46, wind: 12, direction: -.8,
    stormDistance: 1210, flash: 4, spray: .25},
  redlineRpm: 7500,
  deploy: .7, recover: 0, manifold: .85, vent: 0,
  rimAngle: -.46, drs: 0,
  control: {kind: "thumb", side: -1, id: 75}
});
```

## Surface and grip

`surface({material,speed,load,slip,looseness,wetness,side}, out?)` in `worker/public/js/sound-detail.js` computes two frequency bands, gain, grain share, spatial pan, loose share and ridge rate. Speed in m/s, magnitude 0–125. Load in N, gain saturates at 3,200. Slip magnitude relative to peak, 0–4 with the surface response saturated at 1. Looseness and wetness 0–1. Side from −1 left to +1 right. A missing load or stopped wheel produces no rolling layer. Supply a side explicitly. Use the same output object repeatedly.

The 16 original names in listening order are freshAsphalt, oldAsphalt, coarseAsphalt, concrete, paint, flatKerb, rampedKerb, rumbleKerb, sausageKerb, artificialTurf, grass, gravel, sand, dirt, pavedRunoff and abrasiveRunoff. Legacy road, kerb and grass work. The optional material identifier is read from `extras.materials[i]`, then `state.wheels[i].surfaceMaterial`, then `sim.tireMaterial(i)`. Omit it to retain track geometry, measured kerb proximity, surface codes 0/1/2, sand, grass, gravel and paved runoff. Leave `wheelSurfaces` for the old continuous off-track weights. A missing looseness takes the material default. Gravel and dirt shed short impacts after returning to a hard surface. Teleporting, replay seeks and sleep reset the pickup.

`tread({temperature, wear, graining, blistering, load, speed, slip, wetness, side, rear, bite, preLock, lock, spin}, out?)` computes the additional tread layer. Rear is boolean. The last four signals are normalized 0–1 and derived in audio. Direct temperature defaults to 85 °C. In the car the fallback is 80 °C via the existing measured range 20–140 °C. Cold contribution fades by 72 °C, hot begins above 104 °C. Wear, graining and blistering use fractions 0–1, 0 healthy. Optional per-wheel condition overrides `sim.tireTemp(i)`, `tireWear(i)`, `tireGraining(i)`, `tireBlistering(i)`. Missing damage is zero. Confirm wear convention before wiring a new producer.

Keep signed slipAngle in radians, slipRatio dimensionless, compression in m, wheel spin angle in radians, speed in m/s and tick at 400 Hz. Positive travelling ratio drives spin, negative ratio under braking drives pre-lock. Use `extras.tireLoad[i]` in N or `sim.tireLoad(i)`, else spring compression. Use explicit zero load, `contact:false` or the same-tick unloaded rotor mask for lift. Existing `sim.tireFlat(i)` 0–1 and wheel spin drive the once-per-turn thump. Explicit zero clears it. Keep the existing marble map. Do not substitute a timed thump for a missing rotation sample. ABS flags, pressure and per-corner bite remain independent of tread damage.

## Dirt and loose rubber at the wheel

On a changing road (feature bit 32), `RotorTelemetry.observe` samples `sim.tireDirt(i, channel)` alongside each wheel's rotation at the accepted simulation tick. Use the simulation index. Pass that sample through `extras.rotors`. A stale tick, reset, service or missing API invalidates the road reading. The fallback uses mapped rubber where available, then the lateral estimate. Do not replay a fresh strike from a stopped car at the garage.

| Channel | Measurement, 0 to 1 | Effect |
|---|---|---|
| 0 | Loose material under the contact | Excites short, irregular strikes on the loaded side. |
| 1 | Earth carried in the tread | Softens high scrub and road texture. Independent lock, flat spot and release signals remain available. |
| 2 | Rubber or stones carried by the wheel | Keeps material shedding on the way back to the line. |

The audio corner order is FL, FR, RL, RR. Use `driverWheelIndices(state)` to map from simulation order exactly once when wheel positions are available. Keep the given order in captures without positions. On-road bursts require a loaded contact, a speed over 18 m/s and a marble signal over 0.12. Wetness reduces the signal. Off-road contacts and kerbs have their own voices. The tyre worklet accepts `dirtFL`, `dirtFR`, `dirtRL` and `dirtRR` at control rate, default 0. Time to clean comes from the road and tyre model. See [listen and measure](SOUND-ROAD.md) for the two road conditions.

## Weather and placement

`weather(state, out?)` accepts rain and retained waterDepth independently, both normalized 0–1. No implicit millimetre conversion. Drizzle above zero, steady at .23, heavy at .58, cloudburst at .86. In the live call each omitted value falls back to the positional wetness argument. Wind magnitude in m/s saturates at 30, direction in car-relative radians with zero ahead and positive to the right. No wind by default. Optional spray 0–1 falls back to draftLevel with draftPan −1…1. Optional stands 0–1 falls back to proximity and pan from `updateCrowd`. Use a new non-null flash ID per strike and stormDistance in metres, nonnegative, for propagation at 343 m/s. The six pending slots advance on playback time. Missing distance or ID gives no thunder. The old road processor still shares some spray and rain texture with water depth. The additional drops and wind are independent.

## Power unit and wheel

Pass `sim.rpm()`, `gridRpm`, `shiftCueRpm`, and `redlineRpm` in the same kernel units. Leave `physicalRpm` unset in the game, including replays. The kernel default is 7,500. A producer already using physical RPM must explicitly set `physicalRpm: true` and provide its matching redline. This is how the listening room feeds real car data without a second conversion. Inputs to `updateRivals` stay in kernel units.

`sound-rpm.js` imports the display scale, without rounding. The acoustic crank at kernel 900 is 3,600 rpm. A stationary test tap to 2,050 reaches about 4,463 rpm. The pitch blends smoothly into the display scale at 3,200, above which every 1,000 kernel units adds 1,600 rpm. The sound intentionally runs faster than the displayed idle. A 7,500 limit becomes 12,000, or 8,125 becomes 13,000. Both processors use the scaled crank and limiter. Doppler and replay rate change the sound after this step. They do not trigger a limiter. The powertrain, dash, ratios and gear choice are unchanged.

| Unit | Signals and decisions |
| --- | --- |
| Kernel | Gear-pair matching, wheel speeds, clutch slip, grid smoothing, shift and over-rev warnings, pit control, lift/pop gates, stationary detection, idle texture history and opponent cut selection |
| Acoustic rpm | Combustion, third order, fixed-ratio motor whine, fuel cut in either engine processor, synthesized opponent loop anchors, nearby recorded motor rate |
| Playback | Listener motion, replay speed, source playback rates. The structural rattle stays near its measured band. Neither engine speed nor the user’s shift setting is multiplied by replay speed. |

Deploy, recover, manifold pressure fraction and vent opening are 0–1. Deployment and recovery infer from load or existing boost and rotor channels when absent. Send explicit zero for inactive controls.

Use `audio.playControl(kind, side = 0)` for an audible cockpit or helmet event, or pass `extras.control = {kind, side, id}`. Id changes once per event, even for two identical detents. Side is −1…1. Kinds in listening order are button, thumb, rotary, paddle, glove, belt, release, visor, raise, radio, drink. An accepted event returns true. Regular cooldown 36 ms, glove 620 ms and drink 800 ms. Maximum five simultaneous voices. A late bank uses filtered noise for the missed event. No delayed double click. Positive gear changes already trigger a paddle, DRS rising over .5 a button and accumulated rim movement above .82 radians a glove rub. Avoid duplicating those. The pump is a filtered oil pump edit. Keep radio speech on the engineer bus.

## Listening and checks

From the repository root run `node tools/sound-studio.mjs` and visit the printed loopback address. Use a low volume first. Set Road, 105 km/h and road focus before changing materials. Then compare left and right under slight slip. Try Power, Stands with TV, the controls inside the car, then Stress. Night is the quieter listening preset. Replay uses 0.58× playback. The room uses scripted inputs and the production graph. Compare Night to Power for the same input through the quieter preset. It does not exercise the whole game.

Use the shared PC queue for rendering and builds. With the tools dependencies and local Chrome available, `node tools/sound-audition.mjs <directory>` writes stereo clips at 48 kHz. Add `--grip` to write the standalone Grip.html instead. `node tools/sound-scenes.mjs` checks score cuts, silence, the real settings controller and the results engine gate. `python tools/sound-controls.py` rebuilds the wheel sprite from the project library using ffmpeg. Keep frame offsets synchronized with its printed JSON.

Audit B uses randomized 32 events plus 8 controls, two speeds, wet and dry, ABS selected on and off, an opponent and an engineer warning. The local page checks left, centre and right, records equipment with consent, hides answers and offers a second timing round. The first clips end at 1.83 s before the scripted threshold at 2 s. ABS selection has no valve cue in this window. Timing uses a separate continuous no-ABS stimulus with simulated slip, including device and human response time. Do not equate it to instrumented live lock or use it to certify people who have not listened. Required thresholds are 26/32 sides, 24/32 wheels, 5/8 per wheel, zero clean false alarms and 300 ms median lead. Mono, physical devices, CPU limits, full race masking, long-session fatigue and final user listening remain open.

## Additional materials and recordings

See [the physics table](SURFACE-AUDIO.md#surface-and-weather-handoff) for all 20 materials, per-wheel water and the alternative wind vector and flash names. The last four in listening order are polished asphalt, grass grid, cobbles and metal.

The optional motion bank adds short loops for overrun, high gear, wheelspin and lock. Engine load, rpm, speed, side, wetness, tyre contact and slip drive their level and playback rate. The engine layer uses the exhaust channel, transmission the gear channel, and spin and lock the individual tyre channels. Run `python tools/sound-motion.py` in the queue to rebuild the 118,317-byte sprite from four existing bank cuts. Each loop lasts two seconds, with 50 ms guards, and starts only on demand after decoding. The module skips this bank on data saver. Missing banks leave the existing synthesized signals available.

## Optional field recordings

The field banks in [SOUND-SOURCES](SOUND-SOURCES.md) use the existing audio inputs. No new car or weather fields are required. They load on demand after audio unlock. Light mode and data saver skip new field downloads. Under sustained audio load the light mode can reuse one already decoded engine voice. If a download is unavailable the synthesized inputs still operate. The local audition tool deliberately warms all banks first, so an audition does not check first-drive fetch timing.

An engine order at 300 Hz corresponds to 6,000 rpm at three firing events per crank revolution. The engine controls a normalized layer at half that playback duration for 12,000 rpm. Approach and replay use the existing pitch target. The cockpit layer follows the lower orders. Tyre cues use measured slip, wheel load, wheel side and contact independently. The wear texture integrates road speed. The axle cue changes pitch and the left/right pan stays on the wheel's side. The model does not infer tyre temperature or grip from the sound.

Keep the same classification and finish sequence. The optional loops clear on menu, classification, seek and replay transitions. A score change by itself does not start a motor or repeat a missed control event.

## 004 follow-up

The field layer uses existing telemetry only. For tyre rotation, use the absolute angular speed in rad/s from `extras.rotors.omega[i]` only when its tick matches the car. Preserve a measured zero. With no matching sample, estimate rotation from speed and the existing signed wheel slip. The first loaded lock edge and the sustained abrasion are separate sounds. Slip does not bend the four warnings together.

A hard impact uses the existing approach speed, material, severity and direction. The engine sound briefly unloads and takes up shaft lash in the engaged gear. This never changes the vehicle's RPM, throttle, grip, damage or motion. On lift-off the residual exhaust layer follows recent load in playback time. A motion reset clears both envelopes.
