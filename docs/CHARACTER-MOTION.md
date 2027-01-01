# Apex character motion

## What to watch

Watch the glove as a medic runs. The elbow opens on the backswing and the fingers curl more as the runner accelerates. Compare it to the hand around a bag handle. The bag hand keeps its grip while the free arm counterbalances the weight. A person walking a queued path glances into the next turn unless they already have a look target.

After a stop, the rib cage and shoulders settle over several breaths. The speaker turns a palm outward and nods with a gesture. Both palms signal when asking people to stand back. The lightweight crowd uses four finger shapes, a thumb and a bending wrist on the existing forearm mesh. The detailed crew use their original skinned models. The distant grandstand crowd uses its own animation and is outside this change.

In the pits, the shoulder and free arm respond to footfalls. The wrist turns on a continuous rotation and the fingers close as the hand reaches the equipment. A crew member walking on a platform keeps a supporting foot on its surface. During a run the feet may leave the ground together.

Check the boot of a medic getting out of the response car. The leg solver keeps its contact in world space while the hips turn. The other boot follows the path over the sill. The inside hand now clears the knee.

## Reactions to the leader and the flag

Watch a busy section as a car passes, then add a cheer before the first reaction finishes. The first spectators to stand should keep moving through the second cue. Other groups should clap, wave, keep talking or stay seated. A person holding a phone can start filming later or miss that pass. Check the pit wall from above the team sign so the wall does not hide the arms. In a danger scene, follow the people already raising their hands to see whether the celebration stops.

The controlled 120-seat shader test reduced the largest rise in 100 ms from 30 people to five on a local pass, and from 43 to 19 with the broadcast cue alone. Peak standing counts changed from 115 to 36 and 120 to 56 respectively. The stimulus, seating and seed matter. These counts are regression checks, not target percentages for a real audience. Six people at the wall started their gestures over 1.09 seconds in the eight-car browser fixture. The pit wall can still obscure those hands from a low camera. Check other circuits, detail levels, replay speeds and real gameplay before generalising.

## What the measurements mean

| Check | Earlier build | Updated build |
| --- | ---: | ---: |
| Hand travel at 1.35 m/s | 33.0 cm | 39.4 cm |
| Hand travel at 2.65 m/s | 19.6 cm | 41.1 cm |
| Hand travel at 4.30 m/s | 23.7 cm | 50.3 cm |
| Wrist excursion at those speeds | 0° each | 12.2°, 17.8°, 20.5° |
| Knuckle excursion at those speeds | 0° each | 6.4°, 6.9°, 8.0° |
| Foot slide per stance, 95th percentile | 3.0 cm | 1.5 cm |
| Stances with over 3 cm of slide | 5.0% | 3.1% |
| Largest foot slide | 67.3 cm | 34.0 cm |

The driver reaches up outside the door, takes the weight on the roof edge and then releases the hand before sitting. The other hand tucks the helmet closer. A separate check exercises both rear doors. Across eight rescue simulations the collision checker flagged zero sustained overlaps for crew or drivers. It uses approximate body volumes and duration thresholds, so short contacts are still possible. A trace of the driver entering the rear seat showed a momentary knee overlap in one case.

The arm check follows six unencumbered medics on level ground. Each trial settles for one second, then samples both arms at 60 Hz for 2.5 seconds. Swing is the front-to-back range of the palm anchor relative to the body. Wrist excursion is an approximation using the combined range of forearm rotation and wrist bend. A hand in a fixed grip should have much less excursion. The test measures the rig, so it cannot establish that a person's choices make sense.

The gait check covers sixteen simulated incidents on Club and GP. It samples heel, midsole and toe contacts across a stance. Different contact timing changes the number of steps. All sixteen rescues finished. The worst slip still needs review. Two stationary episodes over 12 seconds and six waits without a task over 20 seconds remain.

## Reproduce the checks

Run from the repository root through the shared PC queue on a shared workstation. For a comparison, run each command against both checkouts. Use the same tracks and scenario count.

```sh
node tools/arm_check.mjs
node tools/arm_check.mjs --root ../baseline
node tools/gait_check.mjs --runs 16 --tracks club,gp
node tools/crew_clip.mjs --runs 8 --tracks club,gp
```

In the worker directory, the focused tests cover turns, loaded hands, mouth movement, the two character rigs, pit work, foot placement and vehicle clearance.

```sh
node node_modules/vitest/vitest.mjs run --maxWorkers=2 test/crew-figures.test.js test/crowd-life.test.js test/gait.test.js test/rescue-boarding.test.js test/pit-crew.test.js test/driver-scene.test.js
```

Use a WebGL camera as well. Compare matching seeds at normal speed, then frame-step the hands, shoulders and soles. Check the lightweight spectator with fog enabled, the detailed crew after their models load, a grip before and after release, and the door from both sides.

## Driver exits

At the head surround, follow the elbow as the driver sets the steering wheel on the nose. The elbow should travel below the hand and the palm should arrive on the near edge without crossing the other arm. Watch the next palm transfer as the driver stands on the seat. Check both exit sides and the first wave from a relaxed arm. For a roof escape, watch the trailing palm turn from the waist toward the ground.

A locked hand can cross the signed angle boundary while the elbow turns. The sleeve follows the shorter rotation across that boundary. Only the two intermediate sleeve bones limit the rotation per step. The hands, props and grip targets keep their original timing. The tests also cover repeated turns and reuse of an actor.

The stand collar rises gradually at each side of the neck. The fit pass rounds the edge in the mesh before distribution. To check the adjustment on an existing fitted mesh, run `python tools/fit-suits.py --collar-only out` from the repository root. The command needs NumPy. A second pass on the rounded mesh should leave the bytes unchanged. Inspect the edge from both sides when the driver takes off the balaclava.

## Walking through turns and handing off a wheel gun

Start with a spectator walking up to a right turn. The gaze leads into the turn, the torso follows and the feet gather before a tight pivot. A shallow bend keeps some momentum. A straight waypoint leaves walking speed unchanged. The route still ends on the original mark. The first sight of a hazard takes precedence over the ordinary walk. Stairs, counter service, timed rescue paths and the security run keep their own clocks.

To test the same turn at four frame rates, run these checks from the repository root.

```sh
node tools/walk-turns.mjs
node tools/arm_check.mjs
node tools/gait_check.mjs --runs 60 --tracks club,gp
node tools/gait_check.mjs --runs 60 --from 60 --tracks club,gp
node tools/pit-transitions.mjs
node tools/pit-transitions.mjs --reserve
node tools/pit-transitions.mjs --interrupted
node tools/pit-contact-check.mjs
```

The [walk survey](../tools/walk-turns.mjs) records the largest accumulated slide during one supporting step on each of 1,080 flat paths. It uses three roles, three seeds, three speeds, ten angles and 24, 30, 60 and 120 Hz. Use `--json observations.json` for individual results or `--root other-checkout --observe` to measure a previous build. The [route tests](../worker/test/gait-route.test.js) also repeat a waypoint and interrupt the walk.

| Measurement | PR 243 | First contact revision |
| --- | ---: | ---: |
| Walking routes with a slide over 30 mm | 111 | 0 |
| Largest walk slide | 1,087.5 mm | 26.3 mm |
| Fastest combined head yaw | 10.09 rad/s | 6.58 rad/s |
| Peak knee rotation | 30 rad/s | 30 rad/s |
| Supporting steps over 30 mm in 120 Club and GP rescues | 21 of 156,775 | 0 of 157,114 |
| Peak slide during those rescues | 2,364 mm | 28 mm |

The rescue survey used Club first and GP second with seeds 5 and 6. At Club incident 6 from 19 to 26 seconds, watch the firefighter turn with the extinguisher. The outside leg used to overextend. It now takes a step before that happens. Cut away while the responder moves and return during the last step. The carried object and stride should stay together. Four visible road support gaps at vehicle doors in incidents 78, 102 and 107 remain open on this revision.

In the garage, follow the gun from rest to the glove, then check the final walking step, kneeling pad, rear toe and return. The contact correction uses the existing arm and equipment timings and projects the drawn feet onto the garage surface. At all three detail levels on the flat test garage, the worst moving gap between the glove and handle in the 80 calls was 4 mm. Check displaced buildings, oblique cameras and the other side of the car separately. The numerical checks cannot show whether the shoulders look relaxed or knees pass through one another.

[Anticipatory gaze](https://pubmed.ncbi.nlm.nih.gov/9774163/), [coordination of the head and trunk](https://pubmed.ncbi.nlm.nih.gov/18688604/) and [speed through a bend](https://arxiv.org/abs/2001.02287) informed the sequence of movements. The timings and thresholds above are game measurements. The game uses its own poses and contact logic. There is no external motion model or example clip in the player.

## Capture priorities

[walk_fit](https://github.com/syrma0001-ui/walk_fit#what-it-cannot-do) can fit a straight walk on flat ground to a different body offline. Its solver covers leg movement and hip height. Apex already has captured gait curves. This pass uses those curves and the current game rigs. It adds no clip downloads, inference service, model training or new runtime library.

For the next capture session, use licensed or original footage of stopping, turning through 90° and 180°, stepping sideways with equipment and transferring a load between people. Capture a close view of the grip and an unobstructed full-body view together. Mark first contact, load transfer, release, planted feet and gaze target. Inspect whether the source actually records finger motion. A skeleton can contain finger bones with no animated channels.

Keep decisions separately observable. When somebody waits or reaches in the wrong direction, record their action, goal, current waypoint, obstruction and hand target alongside the pose. That distinguishes a task assignment or path problem from a bad pose. Use hand and foot constraints for contact, and judge a captured or learned replacement on unseen turns and carries before integrating it.

### People leaving the stands

In a close shot, shoulders lead the arms and the fingers close as a runner braces or takes a step. The response depends on build, urgency, room to move and the person's phase in the run. The existing pose texture carries finger curl in the unused fourth component of the bone origin. The wrist and carried objects follow the same pose. Distant spectators keep the simpler animation.

The camera now tests where a fleeing spectator has moved. For active escapes only, the CPU estimates displacement along the row and across the slope for visibility and detail selection. The vertex shader still owns movement. Distance to the original seat still controls the change between rendering tiers. Test both directions of escape by following a front row until its original seats leave the frame, then return to the seats as the alarm clears. See [the movement and visibility checks](QUALITY.md#spectators-in-a-moving-camera).

### Boarding on a bank and returning to the garage

A pickup can stop across a bank. The step still follows the cab while the outside foot reaches for lower ground. Compute the height a loaded leg can support at its existing horizontal reach. Ease the hips down as the foot takes weight. Bend the free knee and adjust the hip to keep its ankle on the fitted path over the sill. The turn at the garage uses a related rule. Follow the supporting shoe through a change of direction, give the other leg room to pass, then let the body turn further as the first shoe lifts.

In [the boarding regression](../worker/test/gait-boarding.test.js), switching the loaded leg and varying the body scale must leave the free ankle at the same target. The second half checks two actual doors. Use Club case 78 and GP case 107 at seeds 5 and 6. Watch the last supporting boot in the first 25 seconds. The highest minimum sole gap during full support dropped from 126 to 29 mm on Club and 163 to 19 mm on GP. A first attempt that moved both legs down put a shin into the pickup. The corrected version also checks how long the other boot obstructs the sill.

For the wheel gun, watch the front-left operator on the return at 20.67 seconds in the urgent call, seed 1, garage offset +1, 60 Hz. The knees passed within 19 mm and the two lower legs crossed. The gap at that instant is now 413 mm. **Watch the next step too.** The quickest reverse call used to twist the planted shoe by nearly 180 degrees relative to the hips. Keep [the interruption checks](../worker/test/pit-transition.test.js) with [the contact checks](../tools/pit-contact-check.mjs). At 30 Hz an urgent reserve call still changes the knee angle by 46.94 degrees in one frame at 3.97 seconds. Retest side 1, corner 1, leg 1 with seed 1 at normal and half speed.

The wheel operator slides to the front edge of the stool before standing. On the way back, both feet settle before the operator sits. The free hand passes outside the ribs until there is room to reach in front. An urgent change of direction can release the supporting foot. On a narrow approach the rear heel stays down while the front knee passes.

Check [the drawn knees, shins and shoes](../worker/test/pit-legs.test.js) as well as [the gloves](../worker/test/pit-gloves.test.js) and [stool support](../worker/test/pit-seat.test.js). The old centre-distance check passed even with a shoe inside a knee pad. At 60 Hz, inspect frames 216, 238 and 239 of the urgent front-left call. Repeat the other wheels and the opposite bay at 30 and 120 Hz. The grip and firing records must stay identical through service. When the operator settles, check the centre and rear of the cushion. A single point near the rim can pass a closest-distance check while most of the seat remains empty.

At frames 290 through 295 of the urgent front-left pickup, follow the left fingertips. Keeping the lead boot planted brings the knee towards the wrist. Once the knee is in place, the free hand sweeps around the outside of the pad and comes back as the torso straightens. Its offset fades before the next grasp. Compare both suit sizes, both sides of the garage and all four guns. The [glove check](../worker/test/pit-gloves.test.js) uses the fingers of the skinned hand. Contact while resting a hand on the knee, the trigger hand and the other seven seats still need separate review.

Use the same two-track sweep as above with the Club test first. Repeat the second half with `--from 60`. For collision evidence, run `tools/crew_clip.mjs` on the same layouts, seeds and frame rates. The rig tests cover the planted foot, the free ankle, the shoe geometry and the hand targets. They do not establish sight lines through a full team or performance on a minimum-spec GPU.

## A driver crosses a working area

The driver brakes for a standing person before planting the last foot. A moving driver can pass a little closer by turning the shoulder. During glove removal the stationary driver draws both hands back with the chest when someone passes in front. The empty glove follows the solved fingertips, which can be several centimetres away from the requested hand target.

Use the [driver crossing tests](../worker/test/driver-passing.test.js) at 24, 30, 60, 90 and 120 Hz. Repeat the ordered `crew_clip` sweep on Club and GP, running cases 0–59 and then 60–119. Reinitialise the layouts between halves. A single case without its predecessors can produce different bystanders.

* In GP 41, watch the toe and the medic’s shoe between 36.13 and 38.50 seconds. Verify that a planted foot stays put and that the driver has room to turn. Look at the other person’s balance as well.
* In GP 77, watch the moving driver's right arm near 49.33 seconds. Inspect the glove, fingers and sleeve from above as the first glove changes hands. Count contact with a passer separately from contact with the hand that holds the glove.
* On the bank, compare the lowest point on both skinned boots with the road beneath each vertex. Check the height of the pelvis relative to the road. Clean contact alone can hide an abrupt change in height.

The first combined comparison on `a2ec70b6` and `8bfa3459` removed both person-to-person contacts in 120 incidents. The 30 Hz mesh replays removed 38 intersecting poses in GP 41 and eight in GP 77. They also exposed four frames of the bare hand intersecting its own loose glove, two handovers with a large gap to the new holder and a downhill step with a 164 mm dip. Keep these cases in the retest.

### The cuff changes hands

Watch the right glove first. The fingers close over its seam and the cuff swings below them. The withdrawing wrist appears while the sleeve still covers the opening. The hold follows the solved index finger, middle finger and thumb of each hand. As the wrist rolls, a folded middle finger already supplies part of the drop. During the exchange both hands contribute to that correction.

Use the glove test at 20, 24, 25, 30, 36, 48, 50, 60, 75, 90, 120 and 144 Hz. In GP 77, examine 49.10–49.14 seconds and 50.70 seconds from above as well as from the front. Treat the closest hand and the new owner of the prop as separate measurements. A version that passed the standing test left a 19.7 mm gap with the wrist turned. A version that passed at 60 Hz still kicked the glove at 144 Hz.

The replay of `c8276fd3` against `f98b7c29` found no contacts with the passing driver in 145 frames and no intersections with the withdrawing hand after it appeared. Across 150 visible glove samples, the largest gap between the nearest sampled glove and hand vertices was 7.7 mm. At both handover samples when the incoming hand was over 10 mm away, the previous hand was within 6.4 mm. The sleeve remains stiff, the switch to the bare wrist still occurs within one update and the gripping fingertips can overlap the loose fabric.

The ordered 120-case replay has no stalls or reported collisions. Seven driver times changed, at most 0.60 s later, and eight road clearance times changed, at most 6.80 s later. Check timing alongside contact after changes to steering, the response crews or road grades. A separate slope trial smoothed the GP 77 dip but introduced contact in GP 41. The dip remains open.

### High-refresh starts and returning to a planted pose

A very short first frame can leave the driver's initial push below the rig's 0.02 m/s rest threshold. The free-walking actor now supplies the missing fraction on a nonzero step. During a change to a manual pose the bank stays with the supporting boot. A lift eases it out over 0.16 s. Check the ankle and toe separately when the automatic gait resumes.

Follow two real DriverScene actors through CrewSpace, including a head-on approach. Use offsets of 0, 0.15, 0.35, 0.50 and 0.80 m, the twelve rates above plus 140, 165 and 240 Hz, and a repeating uneven sequence of 16, 20, 43, 17, 25, 67 and 12 ms. On `f98b7c29` both drivers failed to leave their marks in 20 of these 80 trials. On `2c6e47ce` all 80 completed within 3.48 s and the smallest distance between their roots was 0.674 m. A pair of roots alone cannot establish mesh clearance. The new tests also pass uneven updates to DriverScene across the glove exchange. The earlier twelve-rate checks call the actor directly. At 20–25 Hz the scene subdivides those display intervals.

In the ordered GP 49 replay the driver finished 3.5 s sooner while the full response took 6.8 s longer. Outrigger deployment started 4.13 s later, the hook phase lasted 11.23 s instead of 6.50 s and packing began 9.03 s later. The reported end time includes vehicle departure. Repeat both the clearance and timing checks after any changes to the rescue sequence.

### Ordinary turns and stops

A spectator turning around has to move weight off the trailing foot before the next step. For ordinary routes the pelvis begins descending before the next heel arrives. The foot rolls from the ball to the toe while the knee still has room to bend. During the swing, some of the vertical clearance can smooth the bend. Reserve enough height for the sole to come clear before the foot travels forward. The stance solver uses the preceding joint angles and the actual update interval. A short frame after a long one otherwise looks like a kick backwards.

Run `node tools/walk-turns.mjs --extend --json walk-turns.json` from the repository root. The standard 1,080 approaches exercise spectators, children and guards. The other 2,200 include parents, vendors, photographers, mechanics and engineers, with a separate set of unfamiliar seeds and refresh rates. For an earlier checkout, pass `--root` and `--observe`. The extra measurements cover knee speed, vertical speed, lowest sole, the gap between the lower shoe and the ground, and the duration of that gap during a walk. A running stride includes flight. A foot that briefly leaves the ground can still look wrong at low frame rates.

Use `worker/test/gait-route.test.js` to repeat the long to short frame transitions and the 48 Hz changes of direction. Inspect the forward-facing spectator, the child from the side, the parent and mechanic from behind, and the final weight transfer at a stop. Check heel, toe and both knees separately. Keep the previous path for timed responses, assigned stances, seats, stand aisles and the pit wall.

### A signature and a high five

From `worker`, run `npx vitest run test/programme-motion.test.js test/spectator-high-five.test.js test/people-near.test.js`. Use seed 137 in a fan zone to follow the programme from the child's right hand to the driver's left and back. Watch the parent's phone from the first frame. It should reach eye level before the book changes hands. Check the page from above as the pen touches down, finishes its stroke and lifts clear. Lower the camera as the child jumps. The book should tip slightly after the knees and follow the palm without tipping through the forearm.

Both grips solve against one page frame. The same curve drives the ink and marker tip. The pen grip uses two extra texels per fitted hand vertex in the existing table. Check the thumb against the index finger on both close models. Only the silhouette and barrel fit can be checked on the coarsest hand, whose fingers share a single surface. Change distance during writing, pause, resume and interrupt a handover with a warning.

For the high five, face the pair in fan zone seed 1 from behind the woman. Check the other spectator's right elbow against the blue shirt as the forearm rises. In bank seed 14 watch the receiving hip give as the palms come together and the fingers let go. In aisle seeds 9 and 76 check the tread, post and handrail. Watch both cups as a car interrupts. Compare at 24, 60 and 120 Hz. A palm target alone cannot rule out a gap between hands or clipping on an individual mesh.

### Reply and recovery

Use the three test files above. Repeat the greeting in a bank with seed 14. Start the camera behind the red shirt and keep filming until both shoes return. One spectator should answer a fraction later, then turn back to the track first. The shared strike stays on the same tick. Check a second greeting during a cheer and a short warning during the reach. Look for a hand rising twice or a cup tilting. Repeat in the aisle with seed 10 to inspect the post and handrail.

In the fan zone, view seed 137 from above the child’s right wrist. The child holds the near corner of the programme with the thumb on top. The driver supports the opposite edge before the thumb slides off. The reverse exchange should begin with the child reaching while the driver still supports the book. Check the phone framing during the stroke, the writing hand from the side and the clearance to the visor. At 60 Hz sample frames 60–85, 226, 254, 350–380 and 442. Replay with a warning during the handover and confirm there is no prop left on an opening palm.

The directed comparison checks interaction at a known distance. Follow the same people at race speed and during replay, including a first cut from far to near. In the rear view the raised sleeve still pinches at the shoulder. The coarsest hand shape can leave a small palm gap and the fingers beside the marker can look too straight.

### Stepping out of a turn

The walker first slows onto one boot. If the route pauses for one update, that boot still carries the weight. On a tight reversal the inside foot must pass the planted toe, and the outside heel cannot reach so far forward that turning the pelvis swings the leg out to the side. Check both legs. Straightening one knee to get clearance can leave the other foot hanging as the runner pulls away.

From `worker`, run `npx vitest run test/stride-pivot.test.js test/gait-route.test.js test/people-near.test.js`. At the repository root run `node tools/walk-turns.mjs --extend --json <output.json>`. The gait tests include these fixtures.

- Let a vendor wait half a second and walk away at 1.96 m/s. At the greatest separation of the first step the hand opposite the forward boot should lead. Repeat at 24, 60 and 120 Hz. A previous update started the gait before deciding whether this was a fresh step. The vendor could move the arm on the same side as the stepping foot.
- From the front, compare the adult turns for seeds 43, 212, 93 and 1031. Watch how far apart the ankles spread across the hips. Follow the inside foot from the back as well. Repeat with a child and an adult at a run. A tight exit must leave room between the shins and between the shoes.
- For seed 43, use 1.53 m/s, a 176° left turn and 21 Hz. Add a 57 mm rise under the approach. Sample the sole at four positions including the tip of the toe as the heel comes up. A slope evaluated only at the ball of the foot can miss the lip. Repeat in the other direction and on camber. A vertical stair edge is a separate test.

### Overhead greetings and clothing

Repeat the bank 14 greeting above from behind the red shirt. Look between the shoulder blades as the palms part and the arms come down. The jacket lining belongs inside the front opening. It used to leave a short white line across a folded back. Switch to the side. The sleeve should turn around the shoulder as the arm rises, the hair should stay outside the collar and the skin of the thigh should stay inside the shorts.

Use a short and a tall body and compare all three detail levels. Pause as both upper arms approach vertical, where an elbow crease can become a point. Face orientation and edge length are useful checks for a folded surface. Neither proves there is room between layers of cloth. Recheck the silhouette in motion and on a cut to a wider camera.

### The last step and the ground under a shoe

Watch separately for a knee that rises too quickly and a shoe that seems to move while it carries weight. A low recovery step can solve the first and worsen the second. In an ordinary walk, a short step begun just after the character stops now has a separate arc. The pelvis transfers towards the supporting leg. The free heel rolls off the ground and the ankle turns through the swing. A short backward or sideways step also clears the sole. A foot already in flight keeps its planned stride. Steps on equipment, supported actions and rescue timing use their own controller.

For a reproducible check, start with the level-ground cases in [stride-pivot.test.js](../worker/test/stride-pivot.test.js). Walk four metres, turn, walk four metres again and allow both feet to settle. Compare at 60 Hz, then repeat at low and high rates, from the front, back and both sides. Measure steps **started after the route ends** separately from the longer stride that was in flight at the time. `Feet` follows heel, midsole, ball and toe. Contact displacement is measured while a step is loaded.

| Role | Seed | Turn | Speed | Greatest clearance after stopping, before → after | Peak knee speed, before → after | Most loaded slide in the route, before → after |
|---|---:|---:|---:|---:|---:|---:|
| Young spectator | 39 | 180° | 1.55 m/s | 43.5 → 18.7 mm | 18.14 → 7.30 rad/s | 3.15 → 4.96 mm |
| Security | 39 | 180° | 2.20 m/s | 71.0 → 34.9 mm | 13.51 → 6.40 rad/s | 2.56 → 2.97 mm |
| Engineer | 17 | 0° | 1.55 m/s | 71.4 → 31.1 mm | 14.80 → 8.25 rad/s | 2.08 → 2.78 mm |

The lower rise trades a little loaded displacement for much smaller knee excursions in these three cases. Watch the trailing shoe from the engineer's left, especially at half speed. An earlier version stayed too flat and looked like a slide. Also retest seed 174151 at 2.94 m/s, −15°, 3.5 m and 120 Hz on a grade. Peak knee acceleration increased slightly there.

Near the camera, each ordinary walker's ankle projects a contact shadow onto the same sloped plane as the body. The contact narrows toward the end of the shoe that stays down. At 46 mm of clearance the opacity must be below a quarter of the planted value. Check the lift and return on a cross slope of 8% in either direction at 20, 30, 60 and 120 Hz. Test the actual ground and the rendered shoe separately. A shadow can make an airborne boot look planted. The additional contacts use the existing instanced draw. A group of 96 walkers must retain its body shadows and leave enough slots for the stands.

### First visit and stand continuity, 1 January 2027

The lit crowd now uses one program. The level of detail belongs to the draw, so a camera can move from bodies to distant strips or show both in the same picture. Prop draws keep their own uniform. The head on a strip follows the incident and passing cars even when the nearer person would glance down at a phone. The detailed pose texture still has a separate program. The palette assigns a colour and exits once. That change alone reduced the two-program total in a simplified WebGL test from 7.19 to 4.72 s.

The measurements below compare decb473b with e779cfeb. Chrome 159, Windows, D3D11, RTX 5090, shared queue in exclusive full-speed mode. The browser shader disk cache was disabled for cold runs. The GPU driver could already have seen the programs. These numbers do not establish performance on the required lower-end PC.

| Test | Two lit programs | Shared |
| --- | ---: | ---: |
| Production shader sources, first compile, link and point readback, trial first | 7.181 s | 2.868 s |
| Same test, control first | 7.260 s | 2.859 s |
| Dry 1080p, Drive ready, A B B A | 16.567 / 17.299 s | 15.230 / 15.273 s |
| First physics tick including countdown | 19.345 / 20.085 s | 18.042 / 18.054 s |
| Programs at first tick | 292 | 291 |
| Paired frames, median / p95 / p99 | 7.2 / 9.8 / 12.6 ms | 7.2 / 9.8 / 12.2 ms |
| Mean slowest percent | 15.52 ms | 14.48 ms |

Use `node tools/startup-benchmark.mjs --first-tick --no-shader-cache` and `node tools/frame-cost.mjs <empty-folder> --size 1920x1080 --picture high --grid 8` in each tree. Compiler times here come from replaying the exact high-preset sources seen by WebGL in isolation. Fragment compilation ran before timing. Shader work in the app overlaps other setup. Count the measured whole-page saving separately.

The independent grid runs had different triangle counts. Wet chase p99 went from 21.2 to 27.3 ms in one pair. To separate the material change, a local probe switched the lit materials every eight frames in the same seeded eight-car start and reversed the order. It stepped the clock by 16.7 ms, read back a pixel, and recorded 4,304 warm frames per version across chase, cockpit and TV, dry and wet, including Club. Mean 7.485 to 7.441 ms. The exploratory paired block bootstrap interval for the mean difference was −0.128 to +0.036 ms. Wet p99 alone rose from 12.8 to 13.4 ms, while the mean of the slowest wet percent fell from 16.84 to 16.27 ms. No clear overall slowdown. Recheck wet tails with a longer foreground drive. These are synchronized draw costs, not displayed frame intervals.

The first review caught a gap. A near-face normal after 13 seconds could pass while distant strips stayed turned forever. `node tools/crowd-escape.mjs --guests` now checks both edges of those strips at 2.5 and 13 seconds and the fixed-time transition at 12 seconds. All 120 turned and 117 turned back. The largest change in the sampled colour, normal component, arm and hip at the handoff was zero. The middle and footing checks also passed. Run graphics checks in the GPU queue.

A separate probe checked the active WebGL program and read the kind uniform after real draws. All four kinds shared the program, including far draws in the 512 × 128 mirror and 512 × 288 wet reflection passes. A transform feedback comparison covered ten states and 2,826,010 vertices. No nonfinite outputs or changed UVs. Maximum position component difference 0.954 µm. At five fixed Club camera distances from 3.8 to 102 m, three pairs of 1280 × 720 RGB images matched exactly. At 3.8 m the maximum channel difference was one. At 102 m, 16 pixels differed by more than three levels, compared with 11 on a second render using the same shader. The direct camera at the longest distance partly sees intervening scenery. High and low practice drives each sampled eight views without reported graphics failures. Local evidence in Apex-Character-Motion/Crowd-loading, including Checks.json and dry-probes.json.

## Loading the medical kit

On the way back from a wreck, follow the white cross on the bag. The front-seat responders carry it in the right hand. Each raises it as the door opens, turns the long side parallel to the door, puts the handle on the yellow stop, then braces and ducks under the roof. Watch from behind on each side. The arm nearer the post follows a different path from the one reaching across the chest.

On track `rot-916939`, use the barrier fixtures at 14 and 30. In `worker`, run `npx vitest run test/rescue-taken.test.js -t "same medical bag"`. The test checks both front doors. Follow the prop slot from the walk until the hand reaches the open door. Measure the last grip and the resting point in the hinge frame. Through closing and acceleration the handle should stay within 1 mm of the stop. After the trip the slot must be free.

The order of updates matters. CrowdLife poses the hand before the vehicles move. After the vehicle and its door advance, update both the simple mesh and the matching detailed crew row for this frame. On reuse of a car, a changed trip number ends the previous attachment. In close view, check for a jump on release, a glove reaching behind the neck or a knee passing through the case. Verify these through a full approach and departure. An open door with a hand nearby still needs a separate pulling motion.
