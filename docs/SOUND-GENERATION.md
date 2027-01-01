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

## Load, idle and pit lane studies, 30 December 2026

The three private OpenAI Sound prompts are reproduced here to make the listening tests repeatable. The source table gives the identifiers and hashes. Regeneration can yield different audio.

### Gearbox, 22:49 Mountain time

> Original onboard sound effect. Clean continuous miniature contact mic fixed to a single seater racing gearbox casing, at speed on an empty asphalt circuit. Start under hard drive in fourth gear, close fast coarse-grained steel gear whine rising through two very quick seamless upshifts. Sharp mechanical unload and tooth contact at each change with distinct pitch drops. After a moment the throttle closes and the car coasts for two seconds, the thin high turbine tone winds down and the lower shaft whine stays strong as the deceleration side of the teeth takes up load. Underneath is the faint rough high pulse of a 1.6 litre racing turbo V6 near 11500 rpm. Dry gritty vibrating metal, plausible small irregularities from the road, no big impact. Isolated source. No speech, voices, music, cinematic effects, camera moves or edits.

The sustained high tone establishes the gear but blurs the two changes. Next time isolate a single shift and leave the shaft turning below it. For the game, check unload, speed drop and the first returning cylinder against telemetry before judging the upper tone.

### Idle, 23:02 Mountain time

> Unprocessed trackside location SFX, a continuous recording fixed at a driver's right shoulder on the grid of an open racing circuit. A small six-cylinder race engine is already idling very fast, an uneven metallic serrated mechanical chatter, sharp alternating combustion pulses, short thin dry timing chain ticks, small changes in effort and a quiet transmission rattle, almost stalling but catching itself. Hold this same idle throughout ten seconds. In the middle distance a vague crowd rustle leaks through the coarse motor. A weak slap from a concrete wall a few metres to the right. The camera and car are stationary from beginning to end. Pure sound effects. No acceleration, no revving, no moving vehicles, no voices, no melody, no music, no processing or editing.

In seconds 3–9, the 3.9–9 kHz band was 23.5 dB below the total power. The strongest slow modulation in 5 ms band envelopes was near 13 Hz. The study suggested changing the strength of an existing fire, leaving the spark count alone. A separate 4.32 kHz resonator made the prototype sound as if a relay was ticking in front of the engine. Compare an excitation of the same cover on a stronger following stroke with a strictly periodic train, then listen for at least 15 seconds.

### Single-sided reflection, 23:31 Mountain time

> Original nonmusical game sound effect, ten seconds of one stationary onboard grand prix car recorded at the driver's helmet, no wind. The 1.6 litre turbocharged racing V6 is running fast at a rough fluttering idle the whole time. At roughly two seconds the driver squeezes the pedal once very lightly and immediately lets go, then waits in that irregular low metallic flutter. At six seconds a firmer, longer rev, rising and falling into the same idle. A bank of concrete garages across the pit lane returns the actual engine note faintly from the side after each squeeze, with a short hollow tail over the next few firings. The two taps are very different lengths. Emphasise real engine pulses and the sense of enclosure on just one side. Faint track ambience. Uncut location SFX only, no other cars, no speech, no people, no pneumatic releases, no clicking, no dramatic edit, no music, no melody, no fade.

The low rumble and the sharper rattle exchange prominence over several seconds. The two pedal events are too indistinct for an echo timing reference. A better isolation test would use one very short opening, a pause and a single sustained opening, with a second microphone by the same wall. In the game the wall delay comes from track geometry. Vary the radiating pressure with the crank. Do not insert a separate breath on each pedal release.

## Three location references, 31 December 2026

Generated with OpenAI Sound for listening and measurement. All three are original sound effects. No waveform from them enters the runtime.

### Stationary at a garage

One continuous stereo field recording of the space around a helmet microphone inside a stationary open-cockpit race car just outside the concrete garage on a warm dry afternoon. A hushed wide cushion of air blowing across grandstand seats far to the left. Up close to the right, the steady dry churn of an industrial cooling fan just inside the garage mouth trembles faintly with the tin roof. A brief distant pneumatic rattle at four seconds reflects off the concrete pit wall; one muted hollow knock from the right at nine seconds. Bare trackside acoustic ambience with natural dynamic contrast, helmet perspective fixed and level, soft distant crowd wash at the edge of hearing, natural short returns from the right, open air on the left. All foreground engines are stopped, no vehicle passing, no speech, music, singing, chanting, announcers, cinematic sweeps or changes of scene. Sound effect reference.

The distant wash is plausible. A hollow knock near 7.4 s helps mark a hard surface but draws the ear to a one-off event. For a quieter take, isolate the fan, move the microphone toward the opening and remove the impact. Use a fan only while those tools are running and position it away from the car. WAV SHA-256 `9b3b6a18e7f1a35a2be3a5048e56af8c96172eba90e26c6c6f88f34b28400760`.

### Reflections during short throttle openings

Unedited outdoor motorsport field recording sound effect, one live open-cockpit turbo V6 formula race car already idling unevenly at 3850 RPM on the concrete edge of a paddock. A stationary binaural mic beneath the right roll hoop picks up the raw rattling cylinders behind, a subdued radiator fan outside left, subtle clack of a distant lug wrench. Three tiny unequal throttle blips, then one long harder rev. Hear the same bright combustion transients bounce off a concrete building to the left tens of milliseconds later and diffuse away, no distinct second breath. The engine continues chattering until the end. Authentic overloaded little onboard microphone, unprocessed dynamics, narrow mechanical midrange, no voice no music, no cinematic treatment.

Clear differences in attack and decay. The lower sustained note sounds like a road car. Use the onset contrast for comparison only. The 2026 onboard and its matched RPM trace remain the tonal reference. A better take would use a high stationary idle, a low-amplitude tap and a longer push against the same hard wall. WAV SHA-256 `0165b5f454322dbd007731bc3fde1a4cf4822ae010b20f633668ba7a6a2c3095`.

### Acceleration past a stand

One uninterrupted location sound effect from a miniature stereo microphone bolted to the roll hoop of a modern turbo hybrid open-wheel racing car accelerating at full throttle out of a corner and past an empty aluminum grandstand. Start already at extremely high revs in fourth gear, close behind the ear, a fine rasp over a very fast rising howl, three sequential upshifts with a very brief, dry torque break and a smaller pitch drop each time. Narrow high-pitched straight-cut gears cut clearly through the midrange. Engine stays loud and present through a brief lift just before the end. Rough air around the helmet builds steadily, tiny irregular jolts heard through the carbon tub, an audible short hard reflection arrives at right as the grandstand flashes past and disappears. Dry, detailed, raw motorsport camera sound. No other vehicle, no speech, no vocals or music, no cinematic treatment or artificial bass.

The sound grows louder, passes the listener near 8 s and recedes. That change of perspective rules it out for onboard gear timing. The change from a thin, distant pitch to more broadly distributed exhaust energy is useful for an exterior camera. For an onboard example, isolate the fixed mechanical path first, with constant microphone gain and no passing objects. Test any generated trajectory against the real RPM data before using it as a timing reference. WAV SHA-256 `ba5e6ba75c6265aeb330cf2a4a7479ccacf8cd7298efe813da73d4262e29bd4f`.

### Gearbox studies, 31 December 2026

Two more isolated OpenAI Sound examples for listening only. Neither provides measurements of a real transmission.

Isolated racing transmission sound effect, extremely close contact microphone on a sequential racing gearbox casing, moving with the box for the full ten seconds. Nothing passes the microphone. A razor-thin high rushing metallic whine climbing continuously in pitch, with the roughness of straight-cut gears and a lower hollow mechanical snarl. Three hard pulls back to back. After two seconds a single dry click and a momentary loss of torque, then a slightly different gear whine rises for three seconds, another click and tiny pitch drop, the final gear is noticeably higher and smoother, still accelerating at the cut. A second faint metallic singing harmonic tracks road speed continuously across both changes. The recording is bright and detailed, slightly distorted by vibration, dry, consistent perspective. Only the transmission. No speech, music, other vehicles, crowd or fly-by.

A sustained thin squeal with no convincing engagement. Reject it as a reference for the shift itself. Separate the whine and the moving collar in the next prompt, or retain the measured shaft frequencies in the procedural path. WAV SHA-256 `9da3cfa7875ddf31254acf66d7df20728cf32f33dfd3746d0ed038e4bda238e6`.

Isolated mechanical sound effect, raw close contact microphone clamped rigidly to a racing sequential gearbox casing on a rolling road. Three successive positive gear changes under load. Thin fine metal gear tooth mesh whir rising quickly in pitch. A dry hard little dog-ring knock as it is unloaded at 1.6 seconds, gear sound sinks a step in pitch instantly then pulls again under load. Shorter lighter knock at 3.5 seconds, fast catch and whine, third faint thock at 6 seconds with a smaller pitch change. Mechanical bearing rumble and dry granular casing vibration carry right through the gaps. Same close microphone the whole time, no passing car, absolutely no revving engine or exhaust, no vocals, no speech, no music, no cinematic effects, no ambience, no reverb.

This take has the opposite problem. Three dry knocks with little continuous sound peak at 0.976, 3.110 and 6.752 s. The central 80% of each short transient lasts about 5.5–7.7 ms in a window from 6 ms before to 46 ms after the peak. The first and last ring most clearly around 780 and 1340 Hz. The middle strike has a brighter attack. Use this contrast to check for an overly long single thud and repeated timing. For a continuous take, ask for a driven gear pair under constant load first and add just one interruption. Use measured speed, gear and load to time the procedural return. WAV SHA-256 `5a70be5462895485c98b63f8e7805b408c360d59f9925f3527a493f48d046e17`.

### One interruption under load

OpenAI Sound, 7.5 seconds. WAV SHA-256 `b355d2b9c242cbee711b6a1f5692e4623fa584942589c66ccad2f748b707ba28`.

A single continuous mechanical sound effect, live dry racing gearbox on a high speed test stand, contact microphone bolted to its case. For the full seven seconds a closely meshed straight-cut gear pair runs at very high speed under load, with a fine high-frequency tooth whine that climbs slowly above a rough end-bearing hiss and a vibrating coarse undertone. At about three seconds the torque briefly eases for one lightning-fast gear change. The case ticks once, almost buried in the running sound. The whir dips slightly in pitch and continues rising immediately. Never stops. Abrasive, up close, restrained and industrial. No people or voices, no music, no melody, no room echo, no vehicle pass or engine exhaust, no score or sci-fi effect.

This take maintains a continuous bearing noise. Its persistent high ring nearly masks the change. The principal narrow peaks stay near 1.33, 2.66 and 3.98 kHz in half-second windows. The low background is close to 59 Hz. Reject the pitch trajectory and the fixed level of the whine. Keep the idea of a quieter continuous bed underneath an interruption. Use the measured shaft rates for motion and retest the resulting dips under load. No generated audio enters the game assets.

## Further onboard sound effects · 31 December 2026

These OpenAI Sound studies are private listening references. The game uses the procedural engine and cleared recordings. The file names below identify the source experiments.

### The covered onboard

OpenAI Sound · `music-8s-f6b9c73f01e1.wav` · SHA-256 `e7e93d8b02c436a0a4f6e6c68300bc01c399ba78ff56de7c4b132379319b297b`

Single uninterrupted dry onboard mechanical sound effect. A close chassis microphone under the carbon roll hoop of a current hybrid open-wheel race car at speed. Six very small cylinders at very high revs, a tight bright sawing metallic buzz, intricate and ragged like tearing cloth, layered over a throaty vibrating engine roar and a close compressed air whir. Already around 10000 rpm at the start. Accelerates hard in one gear for two seconds. A very small step down in pitch and a muted tick during one nearly seamless upshift. It pulls upwards again for two seconds. Then a sharp throttle lift at 5 seconds with the engine still spinning very fast, snarling on overrun for the remaining three seconds. A fixed perspective inside the car. No fade, no drive-by, no external exhaust, no voices, no radio, no music or musical tones.

Use only the relative texture as a listening check. Preserve the measured rate of load change.

### Carbon enclosure

OpenAI Sound · `music-7s-c0bfcbcee122.wav` · SHA-256 `51051b32f82383dfbcb67bc0d34c9aabe8eed0a5243ff90e9fe2627343c2c66f`

One isolated motorsport mechanical sound effect for reference. Inside a low carbon racing tub, very close, a small pressurized turbo intake bypass snaps shut then flutters with a ragged low granular hiss. A tiny one eighth second intake cough at one second, a second even smaller one at two seconds, followed at four seconds by a single longer 0.45 second chattering lift after much greater boost. Extremely short, dry, broken noisy discharges, different lengths and uneven stuttering texture. The sound lives underneath the dashboard. Quiet irregular vibration of composite bodywork for the entire seven seconds, like a microphone bolted to a hollow panel. Otherwise quiet. No engine notes or revving, no pneumatic impact wrench, no people or breath, no rain, no music, no echo or tail effect.

Compare pressure changes above the helmet with the direct exhaust. Do not loop a steady breath under the pedals.

### Open stand

OpenAI Sound · `music-9s-dbd5fb704953.wav` · SHA-256 `093fe444515e5ac5a772a5b4cbf9070b5d646714c63d0d1641e8de6ca63b21c8`

Field recording, dry sound effects only. Listen from an empty outdoor concrete grandstand beside a long sweeping racing circuit corner. A single modern turbocharged six cylinder hybrid racing car approaches on the far left, lifts sharply, runs through two irregular gritty downshifts with turbo chirr, then loads up and accelerates away around the right hand bend. A deep, uneven, coarse rasp that changes between intake and tailpipe as it passes, fluttering hard against the nearby short concrete wall, with rolling tyre contact and a thin air wake. Natural changing loudness, light outdoor air before and after, unprocessed documentary microphone. No music, voice, commentary, people, horns, sirens, other vehicles or artificial stingers.

Keep the audience and the room separate from the engine. The stand must stay behind as the car moves.

### Combustion pulse

OpenAI Sound · `music-11s-7f47d3fd82ef.wav` · SHA-256 `33e3e15012c2e1370b9517ee6dd90a5c3af943671dae61a61eed16bd6e07576e`

Continuous original motorsports field-recording sound effect only, a lap heard from the little onboard broadcast microphone immediately behind the driver's helmet in a modern single-seat racing car. Rear-mounted compact 1.6 litre V6 turbo hybrid, under full torque. Hear very close, unevenly rasping exhaust pulses filtered by the intake and carbon seat, fine hard cam chatter, an abrasive rushing pressure wall, faint wind under the airbox. Start at 9000 RPM already on a straight, spin up rapidly past twelve thousand, a tiny quick upshift cut at 1.5 s with gearbox clack and only a small drop in pitch, longer pull on the next ratio, another shorter cut at 4 s, still constantly thrashing, run out high gear, abrupt throttle lift at 7 s and compressive growl with two uneven, very brief auto-blips while braking to 9 s, then dig in and accelerate again. One stationary mic bolted to the moving car, tight physical perspective, naturally saturated thin broadcast transients and broad engine tone. No music, talking, commentary, cheering, spectators, radio, tyres squealing, other cars, whooshes, outside pass-by or added effects.

Use the car’s shaft speed to drive combustion. A generated lap has no synchronized telemetry.

### Meshing gears

OpenAI Sound · `music-7s-d61b7bc64d27.wav` · SHA-256 `447f12373f6a8907530abc03d8fd77c3aed8de7332ee486875d48e7db77b19c8`

An original mechanical sound effect, extremely close to the transmission casing of a Formula race car driving, tiny straight-cut teeth spinning incredibly fast. A dense, fine-grained dry metallic ripping sound with an unmistakable high, narrow, rough gear whine that climbs steadily with speed. Begin already fast, one single sharp mechanical clack in the middle, the whine briefly drops a little in pitch and climbs again. A hint of violent vibration and grit. Sound from a contact microphone. Isolate the gear train. No bass rumbling, air or wind, no engine exhaust, no external pass-by, no echo, no other vehicles, no voices or music.

Keep road speed independent of the selected gear.

### Gear engagement

OpenAI Sound · `music-6s-66d71fa9f5d5.wav` · SHA-256 `150483cd73a7851b8ddd3db32e792252575fcbe2040c06d8ca3c5b0877d79f42`

A series of six isolated short mechanical impact sound effects from the sequential gearbox of an open wheel race car changing gear. A stuck-on microphone on carbon fibre, very close, captures the dry muted knock of the pneumatic gear actuator shifting into engagement as loaded dogs snap against the working face, followed by a tiny high hard tick. Each is less than one tenth of a second. Small brittle, taut, precise impacts of slightly different strength. Hear separate single knocks with silence between, clean studio Foley recording, no background engine, no ambient bed, no music or speech. The first two of the six have a heavier double contact with a short metallic scrape, the rest are progressively faster and lighter.

The short metal events suggested activity around 435, 1085 and 2890 Hz. Treat those as hypotheses for a casing, not fixed tones for every engagement.

### High inlet

OpenAI Sound · `music-8s-e03b4a7bb5b6.wav` · SHA-256 `cc12f7e89e7a48653b3da642f8f6b736fb9600e51797089548d4ae4421f9108a`

A single continuous nonmusical onboard motorsport recording from just over the driver's helmet, inches in front of the air intake in a 2026 hybrid V6 single seater at full speed. Close contact microphone inside the hollow carbon roll hoop. Isolate the compressed air induction sound, not the low engine note. For two seconds a thin, dry, fast turbulent suction grows in pitch and air flow with the motor, tense and bristling. Two very brief small hollow coughs as torque cuts momentarily during seamless shifts a second apart, breathy hard-edged rush resumes instantly and grows in pace. At five seconds the driver lifts and the intake air peels away in a short descending chirrup with a thin, spinning turbo whir on coast, decaying through the final two seconds. Authentic noisy on-car broadcast mic recording with a brittle 2 to 4 kilohertz edge. Only the physical sound of air and rotating machinery. No spectators, speech or music. No pass by, no distant Doppler.

Reject the moving external viewpoint. Driver sound needs a stable source position on the car.

### Duct noise

OpenAI Sound · `music-6s-3956db2668c3.wav` · SHA-256 `cf9047c140729536ad7bd9e6ca0f0752f53a4849c5cc4fdf219c75820da343ff`

Sound effect of compressed air roaring through a small aluminium pipe into a hollow carbon intake, recorded with a stationary close mic just at the mouth. ONLY a rough pressurised turbulent high hissing suction texture with a little bright, grainy whistle inside it. Constant steady pressure and constant volume for the whole take apart from two very short, slightly uneven hiccups when a small pneumatic gate snaps shut for a split second then immediately opens on full air pressure. Fine clattering vibration of the thin wall under the hiss. Dry, realistic, layered industrial foley recorded in isolation in an anechoic room. No engine. No motors. No music, voices, narration or beat. No pass by. No reverb.

Broad casing peaks around 2.0 and 4.8 kHz. Check whether they obscure the throttle edge before using that colour.

### Loaded change

OpenAI Sound · `music-8s-3f81a9df38f2.wav` · SHA-256 `06cc9683317c4002969cf5c70992be842ba547cdfaff545d3660f3a8b98220a0`

Original sound effect only, documentary racing sound. One continuous raw mono onboard recording from a contact microphone on the inside of a thin carbon race-car tub, mounted beside the driver's seat at the start of a straight. Four seconds of a close, high-revving turbocharged hybrid 1.6-litre V6 racing engine smoothly accelerating at full load through two distinct rapid sequential upshifts. At each change hear a barely perceptible engine cut with a short dry hollow metallic tick then the torque returns, slightly different each time. Driver lifts and the revs wind down under compression for the remaining seconds. The same mechanically linked rotating sound stays clearly audible and changes timbre under engine braking. A muted seat vibration, thin reduction gear hiss, small incidental sounds of the cockpit and broad airflow in the background. Tight interior capture. No passing cars, no perspective changes, no voices, no music or sound design sweetening, no dramatic whooshes.

The intended shifts were absent. The fall from about 375 to 316 Hz suggested an envelope only. Reject as a timing reference.

### Trailing throttle

OpenAI Sound · `music-9s-c28b73db3aff.wav` · SHA-256 `40590053618aca3e4d68bf68b5ffd1e77bd1a6c16566d09173a42327b90cfc3f`

Single-location sound effect recorded on a tiny protected mono camera mic inside the cockpit of a modern turbocharged V6 single-seater racing car, engine directly behind the mic. Onboard driving, crystal clear details. One continuous take while the driver abruptly lifts from eleven thousand rpm, brakes hard, snaps down three sequential gears with the motor still under strong back torque, then opens up exiting the bend. Very close dry metallic rasp of the valvetrain and sharp breathy harmonic hiss on the overrun, fluttering thumb-width interruptions and unequal ratchety transmission ticks under load. Mild broadband wind and rubber vibration behind that. No exterior pass, no fades, no orchestra, no music, no voices or scene changes. Field recording character, no cinematic effects.

Time the decay against the measured crank and vehicle, not a fixed release sample.

### A cut under power

OpenAI Sound · `music-8s-f92da4c4a756.wav` · SHA-256 `7666d3cd000f92ec4c0a4b5fa7ce9cebcfc89a6235bb572a5e98140646e51c4a`

Single non-musical racing mechanical sound effect. A small, slightly overloaded onboard camera microphone fixed to an open cockpit, very close to the inlet of a flat-out turbo hybrid V6 single-seater as it pulls through three short gears. It is already fast at the start. Strongly pulsing bright, gritty induction at 11200 to 12700 rpm. Two quick upshifts at 1.4 seconds and 3.6 seconds, each goes from a pinched hard rasp through a very short, distinct hollow air gulp in the torque cut back onto the power at a lower pitch. The car remains fast as the driver lifts abruptly for a sweeping bend at 5.8 seconds and coasts. Listen for the continuous fine mechanical shimmer and rushing air over the microphone beneath the gear changes, broken high-pressure spits and rattling body panels on lift. Narrow and slightly congested documentary mono. No pass by, no idling, no cinematic effects, no crowd, no speech or radio, no music or melody, no artificial beeps.

This take sounds like a rattling idle with two handling knocks. Reject it as a high-load or shift reference.

## 1 January 2027 UTC · Pit and on-board studies

These original OpenAI Sound effects are private listening studies. The game uses its existing sources and synthesis. The study numbers identify the experiments. The output of a study is never a recording of the real car.

### 102 · Pit lane

> A raw stereo onboard sound effects study of a modern 1.6 litre six cylinder turbo hybrid single seater, standing still on a concrete garage apron, recorded by two miniature headrest microphones just behind a driver's ears. One continuous unprocessed handheld field recording with a very present dry mechanical core. An erratic warm fast idle at 3500 rpm with a 175 Hz firing beat, tiny valve lash taps and uneven crackling pulses. A very short sharp stab of throttle at 2 seconds barely opens the turbo, settles back. A harder longer blip at 4.3 seconds climbs to 9700 rpm with tight harmonic bark and bright intake resonance, small hard metallic reflections from a concrete wall at the right, then a natural short staggered return to the warm rough idle. A last paired stutter of light throttle at 8.0 seconds. Prominent carbon tub vibration coupled into the mic mount, subtle intake beside the ear, dry ticking at the tail as the exhaust edge dies away. Pit lane, empty, sunny still air. No other cars, no crowd, no hiss bed, no speech or music.

The first four seconds are a string of isolated ticks. There is too little motor sound to judge pressure or pitch.

### 103 · Throttle at rest

> Realistic engine sound effect. Ferocious turbocharged open-wheel racing car, six-cylinder engine at steady fast idle, rough and densely rattling, then three quick sharp throttle blips. Uneven rough idle returns between blips. Close onboard pit garage recording, intake rasp at the driver's ear and a little resonance off the open garage. Continuous unmistakable loud engine throbbing from first sample to last. No music or voices.

A low rumble breaks into three nearly identical short attacks. Use this to test how much each attack should depend on stored charge.

### 104 · Outdoor idle

> Raw documentary sound effect from a racing driver's helmet microphones in the open pit lane. Already running. Through every second, a clear high-strung modern single-seat hybrid race car idles at 3600 rpm right behind the helmet. Dry, taut, uneven motor pulses with a subtle cam-drive ticking, a faint airy whistle in the intake, clean low end. One quick sharp crack of gas after two seconds, a smaller dab one second later. Hear the exhaust bounce briefly from one concrete wall to the left, continuing to hear the idling engine point blank. Near the end, a different race car in the distance runs through the gears and recedes down the straight. Realistic unprocessed stereo location sound, no voices, no music, no edits.

The long, quiet rattle after one strong hit suggests a way to separate case vibration from the exhaust.

### 106 · Accelerating in gear

> A single unedited nine-second sound effect in stereo from the ear plugs of a driver accelerating flat out down a race circuit in a current 1.6 litre turbocharged V6 hybrid single seater. Engine behind the head, hard dry high rasp at 11,500 to 12,800 rpm with a clear metallic gear note rising beneath it. Accelerating from the first instant. Two very brief, unevenly spaced torque interruptions as the paddle snaps up gears and the exhaust catches again. Wind over the helmet and a ringing concrete pit wall to the right, receding into open grass. Around the sixth second, the driver lifts fully and coasts under light cornering, hearing the taut low exhaust pulse fade into the buzzing engine brake and falling transmission whine over the steady sound of tyre contact. An authentic unclipped onboard microphone recording. No voices, crowd chants, radio or music.

The rise sounds like a car moving past the microphone. Keep the real gear transitions as the timing guide.

### 112 · Helmet and airbox

> Original isolated motorsport sound effect recorded INSIDE the helmet of a seated racing driver. Very close, dry, immediate mechanical sound. Helmet mic, both ears in the cockpit. A modern V6 single seater already under power at speed. For two seconds smoothly build from a tight hard buzz toward a bright strained high exhaust rasp, then a single very short torque gap and a clack felt through carbon. A lower, darker note grows and hardens again. After five seconds close the throttle and hear the engine stay connected to the driven wheels as the gears come down twice, gaps uneven, soft thump of the chassis and a shortening intake breath. At the end the taut motor and thin accelerating electric whine are still audible. Constant air buffeting at speed, brief reflection from a close wall in the right ear. One perspective throughout. No pass by, no crowd, no speech, no music, no edits.

The fine high note is audible above the rumble. The source seems to approach the listener. This gives no evidence of actual levels at the ear.

### 114 · Transmission case

> Original close contact-microphone sound effect, carbon tub vibration and gearbox tunnel of a single-seat racing car on a rolling road. Fixed microphone physically bolted to the gearbox housing right behind the seat. Just the mechanical layer as the V6 turns the shaft under steady heavy load. Strong coarse buzz with clearly pitched cutting-gear sound growing steadily higher, then a short clonk and rough chatter as the dogs re-engage, revs drop one gear step, full pressure builds and bites again. One more shift a little later. Finish with motor-braking chatter under closed throttle. Close, dry and compact throughout, slight rattling resonance of the casing, all mechanical. No voices, music, wind, vehicle passing, road or crowd.

The rattle changes density before its pitch moves. Try exciting the housing with torque changes. The pitch stays too low to represent a full-throttle straight.

### 116 · Pit canopy

> An original racing simulator sound effect for a driver in an open formula car stationary under a concrete pit canopy. One very close, firmly positioned microphone just beside the driver's ear behind the wind deflector. Highly strung modern 1.6 litre turbo six idles at a rapid, uneven 3600 rpm. Dry metallic chatter with gritty low vibration transmitted through the seat. The driver flicks the throttle, short fierce gritty snarl rising an interval of a third, then crisp ticking as the revs immediately fall away. A second softer dab catches the crank before it settles. A longer third dab with much higher revs, then the engine stumbles smoothly back into its busy rattling idle. Short subtle asymmetric returns off the hard garage wall to the right. Continuous close onboard perspective with readable mechanical changes and textured exhaust pulses, no passing traffic, no wind, no speech and no music.

The air rush begins before the main attack. The lower rattle returns between taps with a different envelope. Compare immediate pressure at the mounts with the slower return of inlet air.

### 120 · Load on the straight

> Original dry recording-style racing game sound effect. Onboard a 2026-style open cockpit electric hybrid and 1.6 litre turbo V6 single-seater, microphone anchored to the roll hoop just behind a helmet in the slipstream along a concrete pit straight. We accelerate from ninety to nearly three hundred kilometres per hour with two lightning fast sequential upshifts. Hear a sharp compact cut and lower catch at 1.5 and 3.55 seconds, then at six seconds a brief lift into a bend with a trailing mechanical whir under the engine. Very high singing mechanical pitch rising smoothly, like the teeth on two gears meshing under load, over a coarse chesty irregular rasp, a fine whistling turbo spool blooms a split second behind each surge. A brief wall reflection with the broad rush of a grandstand rushing past on the right. The seat vibration and hiss flow continuously underneath the cuts. Intimate bone-conducted textured open-air perspective from inside the moving car, entirely nonmusical with no other vehicles, no voices, no commentary and no music.

A coherent rising line, but one uninterrupted note. Keep its weight while restoring the two changes of load.

### 122 · The first firing

> An original nonmusical motorsport engine sound effect, no score, no music, no talking, no commentary. Ultra-close mono microphone six inches from the open air intake above a stationary mid-engined modern 1.6 L four-stroke turbocharged V6 racing car. The crank turns fast continuously at a rough 3600 rpm idle throughout, about 180 exhaust pulses per second. Loose fine metallic ticking from the valve train, a volatile airy burr of rotating parts, the occasional spit and short irregular chatter interrupting a low dense raspy body resonance. A light short brake-side mechanical rattle appears around two seconds then dies down. One small touch of gas in the fifth second and a prominent uneven tail as the compressor sighs and catches back at its high idle. Dry carbon tub, dim reflections off the surrounding concrete garage, no exterior traffic, close, factual field recording.

Several dry mechanical noises precede a rough sustained rattle. The rattle is too exposed to sit above the crank at idle.

### 124 · Garage opening

> Dry realistic sound effect from a miniature stereo mic inside a modern single-seat turbocharged hybrid race car parked in a partly open pit garage. No music, no voices, no commentary. Short, rough, powerful combustion pulses stay low and steady in the background. Engine already running at a 3,600 rpm high idle. One small tap of gas at one second, a second similar tiny tap near four seconds. Each rises fast and falls cleanly without a second rev or drumlike echo. The first tap gives a brief bright rasp, drops quickly and breathes out a little air. The second has a rounded, slightly deeper body and a lazy dry airbox sigh spilling off to the right, fading over half a second. A distant other car passes across the concrete opening at six seconds while our close V6 idles unevenly. No sustained buzzing rattle, no electronic beeps. Single real-time unedited natural cockpit perspective.

Mostly quiet with a small early click. Rejected as an engine reference.

### 125 · Unequal applications of throttle

> A loud turbo V6 racing engine repeatedly revving in a concrete garage. Pure engine sound effect, continuous close raw onboard motor roar. High racing idle. Two short aggressive rising snarls of throttle separated by an uneven low rumble. The first ends in an abrupt exhaust cough, the second falls away into a dry turbo hiss and rough idle. Realistic, sharp, visceral. No music, no voices, no impacts.

Uneven gaps and different attack lengths. The rough breath after the last one works better than repeated copies of the same tail.

### 126 · Upper gears between walls

> Realistic raw binaural racing cockpit sound effect. Single continuous unedited take from beside the driver's helmet inside an open wheel racing car on a concrete-walled straight. The turbo six-cylinder engine accelerates at full load. The hard, grainy exhaust wail climbs in pitch then cuts torque for an instant with a small sharp mechanical clack and catches in the next gear. Two more faster upshifts, briefly interrupting the rising engine whine, each with a slightly different impact. The engine is dominant and close, rough vibrating under the listener. The wall reflections fall away at the end into open air. No crowd, no voices, no music.

One large sweep with a hard ending. It lacks three distinct shifts. Use telemetry for the timing and check the relationship between the noise floor and the upper note.

### 136 · Gear engagement

> Original close contact microphone sound effect for a modern open-wheel racing game. Only a carbon gearbox and its selector being cycled under torque. Dry and quiet inside the chassis. At 0.6 seconds a crisp pneumatic snick almost immediately followed by a dense hollow metallic thunk that shudders the casing and dies away in a tenth of a second. At 2.1 seconds an appreciably shorter, lighter and brighter selection. At 3.5 seconds a small low double knock from the teeth taking load. Brief mechanical resonance and a tiny rush of compressed air. No instrumental sounds, motor, revving, music, talking, beeps or extraneous ambience.

Two close mechanical hits and a short loose rattle. The spacing is unsuitable for clocking the gearbox. Keep the short, dry contact and let shaft speed time the recovery in the model.

### 141 · Two changes under full load

> An isolated eight-second motorsport sound effect with two gear changes. A tiny racing microphone is bolted to a rigid carbon airbox directly above the driver's head. Exceptionally close turbo V6 sprinting through the top gears at high revs. On board, continuous acceleration. A bright rough urgent vowel rising over an uneven mechanical howl at full throttle. The high edge drops away abruptly at 2.3 seconds with a very short clack, resumes at a lower pitch and climbs again. A second quicker and quieter catch at 3.5 seconds. The heavy engine vibration stays present. The car eases off the throttle at 6 seconds, breezy hiss of wind and a distant concrete reflection emerge as the engine runs down. No talking or music. No other vehicles. Realistic raw location recording, no cinematic embellishment.

The generated sound climbs as a single narrow vowel, then fades very quickly. The short rattle across the fall is a useful idea for re-engagement. Keep shaft speed and torque timing in the worklet. No sample used.
