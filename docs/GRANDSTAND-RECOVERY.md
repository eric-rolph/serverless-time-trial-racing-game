# Grandstand catch and emergency response

The player screenshot showed a car above the first row beside a fence and crew clustered at the rail. Its circuit, launch height, path and timing are unknown. These controlled GP reproductions isolate distinct failure modes. They cannot establish which combination produced the screenshot.

## Repeat the boundary cases

From `worker`, run `npx vitest run --maxWorkers=1 test/catch-fence.test.js test/wreck-view.test.js` with the checked-in kernel. Run the native crash suite and the [stock replay checks](STOCK-AR01.md) separately. Use an unranked local GP start for visual review. A new board is required for [world version 6](CONTRACTS.md).

| Time or setup | What went wrong | Cause | Change and check |
|---|---|---|---|
| GP bay 2240, 36 m/s, 2.45 m above grade | Front of the car entered the stand | Physics. The original steel stopped near waist height. The wire above it had no collision surface. | One height profile drives the drawn wire and steel contacts, including grades and low openings. In Chrome, board 16 at tick 80 and stand 17 at tick 133 became rail 939 at tick 53 and terrain at tick 222. |
| Wet GP 2272 and Club 908, 96 m/s at −0.24 radians to the normal, 2.60 m | The first hit held, then the wreck crossed the next section | Physics. A rotating car could present the wrong face of a bent joint. | Spend remaining closing energy over the available distance. Preserve the contact side at connected panels. Follow for 2,400 ticks, check that the cabin stays within the 0.80 m stroke, finishes in front and replays identically. |
| Two panels with a 0.32 m step and an independent free end | An initial correction turned a landing into a side hit. A 0.01° angle change moved the final position 159 mm. | Physics. The approach side was imposed before the contact face was known. | Classify the face first. Apply extra support only to a fixed broad side. The second panel now catches the floor from below. End separation at tick 90 fell to 0.3 mm. |
| GP 2240, 5.90 m launch | Real overflight can leave the car between the mesh and the first row | Geometry limit. The car cleared the top. | Preserve the open air above the wire. Expect stand 17 first. Inspect responders on the stand side, an unobstructed driver exit and restart. |
| 6–40 s after a stand hit | Responders shuttled, blocked one another or jumped to a fallback | Navigation and animation. Unreachable work positions and abrupt changes of assignment. | Reachable posts, braking before turning, continuous routes through handoffs. Exercise an occupied aisle at 24, 30, 36, 48, 60 and 120 Hz. Check the blocked set-down, retry, next AI incident and restart. |
| 21–34 s, tilted cockpit | The driver climbed out of shot | Camera. Ground-relative framing followed the stationary tub. | Follow the helmet and its sightline. Track the vertical drop faster than small head movement. Project both climb and landing at 36 and 120 Hz. |
| After a successful catch | A large, clean hole appeared in the steel | Visual. The same circular cut was applied to the cloth and the load-bearing mesh. | Retain stretched wire underneath damaged fabric. Review from both sides and after reset. Severe local strand failure is separate work. |

## Evidence and limits

On 29 December 2026, 34 track files contained 16 distinct packed worlds. No misses were found at 15,899 distinct full-height bay midpoints, including 1,933 beside stands. On steep transitions the conservative boxes reached up to 0.60 m above the local wire. The 3,900 collider budget can omit up to 133 distant trees and rocks together with their visuals. Verify any changes to that budget against saved ghosts and performance.

A six-second sweep covered 1,116 dry and 1,458 wet starts on six circuits. Of the 2,329 usable at-height runs none reached the target seat collider. Maximum cabin offset was 0.146 m beyond the undeformed face and 88 runs involved an advertising panel. The other 220 crossings were above the fence, and 25 starts already touched an object. These two groups are excluded from the containment count.

The 36 additional angle and speed combinations within the dry set use 62 km/h normal and 122 km/h at 20° to the fence as reference conditions from [FIA Standard 3502-2018, articles 7 and 8](https://api.fia.com/sites/default/files/fia_standard_3502-2018_debris_fences.pdf). The AR-01, impulse fixture, contact geometry and observation metrics differ from the standard's impactors and acceptance procedure. The checks establish game regression coverage only.

Chrome results on the development machine are proxies. A projected head can still be hidden. Check visual occlusion, hand support, feet and balance, moving debris, spectator response and timing separately. An obstructed player rescue holds a safe shot and retries until clearance or restart. Keep the hardware, human perception, performance and end-to-end acceptance rows open.
