# Telephoto passes in an eight-car race

A fast approach could force the TV lens to widen in one frame when the car reached the edge of its safety margin. During a continuous telephoto shot, `filmPass` now estimates the range 100 ms ahead from the driver's approach speed. It limits that allowance to 30% of the current range. The actual car still determines the minimum field of view. Cuts, stationary subjects, departing cars, camera aim and other mounts keep their previous rules.

## Local check on 29 December 2026

Compare with `ea78dee`. Use the local practice server, stock practice AR-01 (`7729201e`), midday, dry conditions, the eighth grid slot and automatic TV direction. The two races below used scripted pedals and the actual client at 400 physics ticks per second. The harness advanced the client at the listed display rates. GPU performance was outside this check.

| Track and race seed | Copper Ridge GP 213 | Club 407 |
| --- | ---: | ---: |
| Capture | 960 × 540, 25 Hz | 854 × 480, 30 Hz |
| Matched frames | 400 | 450 |
| Continuous telephoto frame pairs | 287 | 270 |
| Largest vertical FOV step on those pairs | 11.60° → 10.07° | 4.63° → 4.63° |
| Largest proportional FOV step | 34.94% → 25.96% | 10.51% → 10.44% |
| 95th percentile proportional step | 14.64% → 13.63% | 4.41% → 4.61% |
| Largest centre offset on either axis, fraction of half-screen | .503 → .473 | .466 → .440 |

For each frame compare physics tick, player position, speed, gear, all seven rival distances, driver code and camera station. All matched. Exclude the first frame and changes of station or driver from the step measurements. Divide absolute change by the preceding FOV for the proportional step.

At 8.80 s on GP, car 18 stayed in view and the lens opened earlier. Median projected body width across continuous telephoto views went from 30.1% to 27.3% of the screen on GP and 28.1% to 26.5% on Club. A nearby rival could still leave the picture. The Club result was mixed. The yellow foreground car still partly hid car 31 at 6.50 s and the sharpest kerbside zoom at 10.53 s remained. Test foreground occlusion and real-time viewing comfort separately.

For the GP launch hold first gear. Apply 55% throttle for 3 s, 87% until 4.6 s, 64% brake through 6.3 s and 36% throttle from 7.1 s. Repeat the first eight seconds on Chase at 40% motion. All 200 Chase samples matched on car state. The car braked from 106.7 to 17.6 km/h, the lens stayed within 56–56.34° and camera distance varied by 39 mm across the run.

The Club control uses 66% throttle through 2.5 s and 92% until 6.25 s, then 75% brake through 8.55 s and 25% throttle from 9 s. Shift up at 6,950 rpm and down at 4,200 rpm on Club.

The [TV director tests](../worker/test/tv-director.test.js) reproduce two opposing camera positions at 25, 30, 60 and 120 Hz. The test uses the absolute log change per second in the tangent of the half angle. Its limit of 7.25 is a regression threshold for this fixture. The subject must also stay inside the lens bounds. Existing moving-car tests cover portrait and ultrawide projections. Human review, replay sessions and production verification remain open.
