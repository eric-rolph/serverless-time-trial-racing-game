# Apex audio · Four generation studies

R40 (`a6c362db`) was the control for the following four recipes. The trial log below records the results and identifies which changes entered the live graph.

## What each critique must deliver

Give the clip and time, what is audible, which cue is lost, one change to try, what to hold fixed and how to tell whether it helped. Label the suspected cause as a hypothesis until an isolated playback confirms it. For a generated sound, include a usable prompt. For a live sound, name the signal and control that should change. Give suggestions after blind scores are locked so they cannot tip off the next listener.

## 1 · Hear the car keep rolling after a lift

**Listen** to the practice launch at 10.60–10.90 s and 11.10–11.90 s. R39 retained a little more fine grain. R40 kept the crank close while reducing upper clatter. Test whether the missing detail belongs to the tyres by soloing the road, gears and intake buses in succession.

**Sound prompt · 8.0 s**

> Record only the rolling contact of loaded racing slicks on fine, dry asphalt at steady high speed, heard low through the front footwell of an open single-seater. A soft continuous rumble carries a fine, uneven sandy texture. Tiny contacts overlap irregularly. Keep the apparent speed and microphone position fixed. Clean loop with matching start and end texture. Exclude squeal, gravel strikes, engine, gear changes, wind, voices and music.

**Try** the existing clean asphalt layer first. In `sound-field.js`, compare the stock `Field.contact` level with +1 dB and +2 dB on the fine rolling texture at the same wheel load and speed. Keep the layer continuous before and after the pedal closes. Never trigger it from the pedal. Keep R40’s engine and valve settings fixed. Audition any generated alternative privately at the same loudness before considering it for use.

**Keep it if** the driver can follow the falling note over a moving road, with no renewed metallic ticking. Recheck the Austria excerpt at 7.7–9.3 s. Compare the practice coast’s tracked orders with R40’s +3.57 dB above nearby bands. If a louder road hides the pitch or a radio cue, back off and test a different texture.

## 2 · Separate the gear changes without repeating a sample

**Listen** to engagements at 7.18, 7.97, 8.92 and 10.27 s. The concern is a similar attack after each pitch drop. Solo the pressure pulse, paddle and dog engagement to find which repeats.

**Sound prompt · 5.0 s**

> Close, dry contact microphone on a racing gearbox casing. Three separated, single metallic take-up sounds at about 0.7, 2.2 and 3.8 seconds. First a firm compact knock, second a lighter cluster with one brief ring, third a subdued catch under preload. Very short decay and quiet space between each. Exclude engine revs, paddle clicks, air tools, cinematic impacts, speech and music.

**Try** a live change first. In `engine-voice.js`, vary only the mount pulse on returning combustion. Compare the existing strength of `open * crack * (1 - charge)` with the same pulse 20% lower on close-ratio changes. Use the measured shaft energy loss already computed for the catch. Leave crank pitch, cut time, gear engagement and the continuous road bed untouched. Treat generated knocks as timbre references. Measure their actual attacks before use.

**Keep it if** a close shift sounds lighter than a wide shift on the same gear pair. Check for one cut and one catch, with no late pop after an aborted shift. Recheck the four R40 dips of 3.69, 3.48, 2.68 and 2.38 dB. Use them as baselines for comparison.

## 3 · Give the idle a location without a ticking loop

**Listen** at 0.50–3.90 s. Both starting and revised mixes scored 5/10 for place on the short idle comparison. Check the mount channel alone for a regularly returning tap.

**Sound prompt · 12.0 s**

> Stationary driver’s ear inside an open carbon racing cockpit on a quiet outdoor grid. Only the faint vibration of a close body panel, occasional soft dry settling and distant open-air movement. Long unequal gaps between tiny contact sounds, no regular tick. Constant perspective. Start and end with the same quiet air for looping. Exclude revving, chatter from people, announcements, music and prominent gusts.

**Try** lowering the `mount` layer in `Field.motor` by 2 dB while holding the engine fixed. Separately test a quiet air-only excerpt on the exterior ambience path. Match total idle loudness. Keep hard taps out of a repeated bed.

**Keep it if** the seat feels occupied at rest, no repeating accent can be counted over 30 seconds and two equal pedal taps still sound immediate. On a separate six-second stationary trace, apply 200 ms pedal taps at 1 and 3 s and listen for a clean return to idle from 4 to 6 s.

## 4 · Separate visor wind, road contact and passing walls

**Listen** to the middle of the telemetry replays. A uniform rush can mask the motion of the car. Those straight, dry inputs cannot establish what a specific circuit sounds like.

**Sound prompt · 10.0 s**

> Air passing over the upper rim of an open racing helmet at steady speed, recorded at the driver’s ears. Low pressure flutter moves softly across both ears with a finer diffuse rush above. Irregular small eddies, no repeating swell. Stable head position. Same air pressure and colour at the loop seam. No vehicle motor, road rumble, whistle, crowd, reverb, speech or music.

**Try** holding road speed constant and switching the existing `windL` and `windR` pair off, then back at −2 dB. Keep their common clock. Test wake direction separately with equal and opposite `draftPan` values. For reflections, use the existing left and right `wallProx` inputs and `wallRefl` in `audio.js`. Compare an open section with identical-speed passes beside a wall on each side. Try a 1 dB increase only in the near-side reflection during approach. Do not bake walls into the wind recording.

**Keep it if** a listener can distinguish left wall, right wall and open track in shuffled clips without the engine itself jumping sideways. Check stereo and mono, then repeat with a real cornering trace. Avoid claiming circuit identity from a dry straight-line replay.

## Blind critic prompt

> Listen without knowing the versions. Score realism and sense of place separately out of ten. A tie is valid. Lock both scores before offering fixes. For each problem, identify the clip, exact time and sound you heard. Name the cue it masks or contradicts. Give one specific generation or mixing change, one sound to preserve and a listening test that could disprove your suggestion. If you cannot isolate the cause, say which layer to solo first. Avoid guessing clip identity.

Balance A-first and B-first assignments within each comparison. Repeat decisive pairs in reverse order after intervening clips. Include a hidden identical pair. Loudness-match the actual playback files, keep the same stereo format and log every score. Treat a difference that changes sign with order or falls inside repeat variation as inconclusive.

In the R40 comparison against R39, R40 played first in all six pairs. Three tied and three differed by only 0.2 points on place. That is insufficient evidence to prefer one tail. Retest the pair before using it as a generation target. Use real onboards to check pitch, timing and texture. Keep restricted recordings out of generation inputs and deliverables. Preserve source and rights records for any proposed new bank.

## What we heard on 30 December 2026

The source files and SHA-256 digests are in [the sound ledger](SOUND-SOURCES.md). The four Sound renders were 48 kHz stereo. We kept the WAV and generation data private. No model received an onboard recording. The posted mixes use the game's existing recordings and synthesis.

| Study | What happened | Change and listening test |
| --- | --- | --- |
| Slicks | The generated road swells like a passing motor near 2.5–4.0 and 5.8–7.0 s. The quarter-second RMS span is about 10 dB. | Use the clean road recording instead. Compare +1 and +2 dB against R40 with the engine fixed. Vary the two fronts by distance at unchanged load through 10.60–11.90 s. Reject a pitch-like swell or a lost coast note. |
| Gearbox | The strongest 5 ms windows occurred at 0.715, 1.890 and 3.640 s. The second attack was about 7 dB stronger than the first. | Preserve one live catch. Allow up to 20% less mount pulse on a close ratio. After separating the intake, maintain some flow across the cut and reduce the returning port resonance according to energy loss. Check the same pair of gears with different shaft drops. |
| Resting cockpit | Two conspicuous contacts open the render. Much of the longer take sits below useful bass. A private check routed 4.1–11.1 s through the exterior bus with a 95–3800 Hz band pass. | Drop the existing mount 2 dB and use the actual crosswind at rest. Carry load history through the 1 and 3 s pedal taps. Reject a second trigger or a predictable accent over 30 s. |
| Helmet | The 10 s take has pressure fluctuations concentrated around 200 Hz. Its 250 ms level varies by roughly 6 dB. | We listened with the visor pair muted and at −2 dB, then restored most of the air for speed cues. Keep the ears synchronized and mirror the wake. Use wall proximity for lateral 32/41 ms reflections and fold the mix to mono to check for cancellation. |

### Repeat the controls

After rendering a practice run with `--cockpit` and producing the Spain control trace, run the following in the shared queue. The diagnostic files hold a single speed and use artificial wall and wake envelopes. They make no claim about the landmarks at a specific circuit.

```sh
node tools/sound-cockpit-probes.mjs probes cockpit/launch-trace.json laps/spain.trace.json
node tools/sound-audition.mjs checks --laps probes
```

In each 10 s run, the two 200 ms pedal commands start at 1 and 3 s. In the moving controls, a left interval runs from 1.8 to 4.3 s and a right interval from 6.1 to 8.6 s. Compare the middle of each interval with the initial open track. The separate steering test uses a simulated car moving at 31.90–32.31 m/s with no artificial lateral reflections.

For each revision, two independent critics heard the ten unique comparisons in different orders. Within each comparison the revision played first for one critic and second for the other. A hidden identical pair and two reversed repeats were excluded from the means. We retained both sides of every comparison, including unfavorable results. The first round used equal formats within each pair but some playback rates differed across pairs. Subsequent panels used a common 16 kHz stereo listening feed. This limits assessment above 8 kHz. Distribution and measurement files remain at 48 kHz. A separate direction check with one channel at a time cannot certify real headphone localization.

## 30 December 2026 · pressure, sustained throttle and track reflections

These three original OpenAI Sound studies are private listening references. [Exact source hashes](SOUND-SOURCES.md) identify them. None became a game asset.

### Throttle taps

> Sound effects recording. In the driver's seat of a stationary warm open-wheel V6 race car. Exhaust behind the driver, mechanical airbox beside the ear. Low uneven loping idle for one second, then two very short unloaded throttle taps at 1.1 and 3.2 seconds, with the second rev falling back more slowly. Hear the different clatter and intake flutter run down as the pedal snaps shut. A continuous microphone take, no editing, no starter, no wheel motion, no voices, no music.

Only one distinct burst came through around 2.25 s. The middle 80% of the energy lay around 73–405 Hz. Use that weight as a reference. Keep timing, stroke count and pedal motion in the worklet. Let the first tap launch a sharper low exhaust pulse and let the second take longer to stop vibrating the case. R48 overdid that return. A blind critic consistently preferred the original after reversing the pair. Reduce the warm case excitation and the pipe tail separately.

For a replacement study request **one** 200 ms unloaded tap after a two-second idle, a fully released pedal, then three seconds settling, with the microphone fixed just ahead of the intake. Request a second take with a warm exhaust and unchanged mic position. Reject takes that move the microphone, add a shift, double the tap or shift the idle pitch. Test identical telemetry in both versions. Mark the release time and ask which rev sounds played back twice.

### Intake under sustained load

> Dry close microphone in the carbon tub of an open single-seater running flat out in top gear on a dyno, a sustained high-RPM modern turbocharged V6. Fierce broken granular combustion, a small mechanical whine, turbulent intakes and uneven pulse clusters shifting over a stable fundamental. Hold one pitch and throttle for all nine seconds, no gearshift. No electric organ tone, no synthesized riser, no voice or music.

The generated engine climbed in pitch. Only the first 0.5–2.5 s helped judge the granularity of the intake. Never time cylinders from a generated engine. R48 bus captures at about 11,446 rpm identified narrow intake peaks around 287 and 381 Hz and road peaks around 258 and 275 Hz. A louder road layer made the two worse together.

For the next generation, isolate the airbox under steady flow with the exhaust behind a closed test-cell door, no acceleration and no electrical whine. Compare tiny gaps in the air noise, independently of the crank tone. For the live mix, couple the strength of the two banks over several firings, ease the intake resonances as charge rises and change contact spacing gradually along the two front wheel paths. Check a 13,000 rpm plateau and a lift. Reject audible pitch hunting, an increase in sustained peaks or a release louder than the preceding pull.

### Hearing the track

> Isolated stereo sound effect of an open race circuit heard from a helmet. There is no car close to this mic. A distant field of very fast race cars on a parallel stretch of track behind a low barrier, faint low echoes outdoors from concrete and a roofed grandstand fifty metres away. One indistinct distant pass across the far side, a slight breeze against the helmet. Quiet spacious track ambience at the start and end. No close engine, no PA, voices, applause, radio or music.

The distant take was very quiet, with most energy in the lower band and side energy 8.83 dB below mid. A driver in solo practice must never hear a made-up opponent. Use this as a width comparison only. The game already knows which walls are present and which way the driver faces. Let each side return the car sound according to distance. The narrow early reflections must agree with that side. Check the onset and exit in mono too.

For another study ask for a single stationary microphone under an empty concrete canopy with an isolated non-musical impulse from the left. Separately request a matching free-field take. Reject fake second impacts, voices, crowd beds or obvious modulation. Use the audible difference to judge the tail. Keep the actual in-game delay calculated from geometry. For validation, use fresh positions and directions, include open-road controls, and ask the listener to identify the nearer wall without showing a map.

### A single throttle tap · 30 December 2026

> Isolated vehicle sound effect, uninterrupted fixed close cockpit microphone just ahead of the airbox of a stationary 1.6 litre turbocharged V6 single-seater. Warm quick idle for two seconds, one delicate 200 millisecond throttle tap with a small rise in pitch and a sharp breath of induction, pedal immediately released. Inertia carries the engine back down to its original uneven mechanical idle with a soft case rattle. Hold the settled idle until the end. No additional revs, driving, edits, speech, music or other cars.

The new Sound take had a single abrupt thump about 2.705 s in, a very faint background and little audible engine decay. Its strongest band was around 211 Hz. Its middle 80% of spectral power fell between 105 and 243 Hz. Keep the idea of a single close attack. Reject the missing connecting idle and the near-mono sound as cockpit references. The live system carries one rotating source through the blip. The R54 clutch curve raises the note by about 24% during this test and returns to the same idle. The revised attacks retain less of the fixed pipe sample.

For a further recording seek a hot grid idle followed by a light throttle squeeze, a longer squeeze, then an explicit coast back to idle. Keep the same mic and exposure throughout. Measure pulse spacing against crank speed, reject a hard edit or isolated thud and check whether throttle duration changes the time of the intake peak. At 1.2 and 3.2 s in the current pedal test, isolate the mount and early reflection in turn. Reduce whichever repeats the same tail, then check with both stereo and mono playback. Keep the original low pulses from the 3,600 rpm idle in that comparison.

### Fast idle and response from a wall · 30 December 2026

The two OpenAI Sound studies above are listening exercises. The [ledger](SOUND-SOURCES.md#melbourne-listening-reference-and-idle-studies--30-december-2026) identifies the local results. Neither uses recorded reference input.

> Single uninterrupted field recording of a small turbocharged V6 single-seater race car at fast idle in pit lane, close stereo mics inside the cockpit fixed to the headrest. The engine is already running loudly from the first instant and continues to idle throughout all eight seconds. Very rapid uneven low exhaust pulses right behind the driver, gentle fluctuations of combustion pressure between the banks, the dry ticking and metallic chatter of the valve train transmitted through the tub, a quieter open airbox hiss. Stable engine speed around 3600 RPM, no throttle blip. The idling engine completely fills the recording. Dry open air, no voices, other cars, music, movement, gear change or fade.

Listen for a low rate change in the amount of charge across several firings. Judge its rhythm separately from its pitch. The study has a low rumble near 64 Hz and a comparatively quiet mechanical top. Keep the 3,600 rpm sound clock and vary pressure across complete cycles. Confirm 180 sparks per second at nominal idle.

> Unedited stereo cockpit microphone recording, inside a stationary modern 1.6 litre turbo V6 single-seater on an open pit apron. Loud busy rough metallic fast idle from frame one. The driver feathers a short throttle squeeze and releases it into the already idling engine. Then a later, longer rev rises much higher before backing off, with a dry wastegate chuff and brief rattle from the attached transmission. Immediate uneven firing at high idle comes back under both tails. A weak early lateral reflection off a concrete pit wall dies away very quickly while the engine continues. Same car same fixed mic all the way. Pure location sound without other vehicles, speech, melody, music, cinematic reverb, edits or fade.

The result contains the sharp edge and the rush of a long open throttle, with little time at rest. A future take should start and end in closed-throttle idle, with two modest pedal touches separated by at least 1.5 seconds and no boost surge. Check the response with the track path and the contact mic muted separately. A pit wall should reflect the rev with its actual position and delay. Its response must stay separate from any pneumatic release.
