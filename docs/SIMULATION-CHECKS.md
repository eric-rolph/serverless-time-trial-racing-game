# Run the CPU checks on GitHub

Use **Actions → Simulation checks → Run workflow** in the public repository. Select the branch to verify and a suite. The job checks out that revision and uses the tracks and physics binary from the checkout. The workflow accepts only fixed suite names. It has read-only contents access, limits concurrency and time per job and saves results in the job log and summary. It uses [standard GitHub-hosted runners](https://docs.github.com/en/actions/concepts/billing-and-usage) for a public repository and skips this workflow for a private repository. No custom cache or artifact is uploaded.

| Choice | Coverage |
| --- | --- |
| `regression` | Run the next three jobs in parallel. |
| `people` | Both exit sides at 30, 48 and 60 Hz, fire, missing panels and 24 assisted reach cases. |
| `assist` | Twenty exits on both sides of the car. Check the helpers’ reach as the driver rises, crosses the sill and walks off. Log the largest gap per wrist, with a time and location. Also replay 54 assisted transfers at 30, 48 and 60 Hz, measuring glove contact and arm motion. |
| `gloves`, `gloves-extra` | Measure hands on the helmet, both boots during the loaded squat and the four grips while walking. Check the transfer to the board in a separate set of 18 rescues per job. The first group runs at 30, 48 and 60 Hz. The second changes crash sites and uses 24, 45 and 72 Hz. The first job also checks every frame of five rescues. The second adds 57 board lifts on uneven ground from 24 to 120 Hz. |
| `vehicle` | Live and replay force traces, wheel loads and bump stops. Three repeated launch, speed, cornering and brake trials. A bounded Club setup search rechecks the winning dry and wet laps against fresh physics and a ghost. |
| `grid` | Two software inputs and two AI cars over three laps. Save and read the local review in memory, rewind it into a fresh world and check its events, lap poses and final state. |
| `medical`, `crew` | 100 medical cases across two jobs, or arm checks and 32 mixed rescue scenes. Driver-only observations are counted separately. Check the patient against the drawn walls and doors in 30 ambulance scenes. |
| `setup-web` | Check an isolated setup in Chrome, compare a full Club lap to Node, export both CSV files and test recovery and ranked isolation. |
| `balance` | 20 matched steering runs and 40 power or lift-off runs on the optional setup car. Check fixed inputs, steering matches, direction of change and the return to stock after reset. |
| `brakes`, `club` | Pedals, handling and an extended four-car study. Inspect the summary for unmet research targets even on a passing job. |
| `links`, `duel` | Four-car delay and outage profiles or two-car refresh and jitter tests with a virtual clock. |
| `launch`, `response` | Two seeds with late launch probes on a mixed grid. Use `response` for launch, links and duel together. Each job logs both seats, with times in milliseconds. |
| `audit` | Check the [physics reference library](PHYSICS-REFERENCES.md), real Apex repeats and any matched measurements. Calibration can be pending. |
| `reference` | Require a measured cross-simulator comparison. Fails when the paired data is missing. |
| `grid-web` | Drive all 16 Club and GP variations in Node. Check the Chrome controls for local practice, pause, exit, a four-car replay, rematch and retention of an earlier online review. |
| `review-web` | Rewind a local incident after its original frames have rolled off. Check the reverse gear, throttle and brake for the selected car, camera changes, touch targets and return to results. |
| `layout` | Load saved Race settings in desktop and touch Chrome. Check the active tab, race rules, access to practice and setup, keyboard focus, hit areas and controller navigation across 14 viewport sizes. |
| `browsers` | Chrome and Firefox on one Linux runner. Check a two-car retirement and a complete four-car race with real local WebRTC, matching outcomes, state and incident replays. |
| `pits` | 24 ten-lap, seven-rival fields across Club, GP, rotation 916937 and the latest checked-in rotation. Check swept car bodies at pit entry, in the lane and on rejoin. Require stationary service, speed compliance and lap counts. |
| `feedback` | GP guide lap with simulated force feedback and pad motors, speed response, neutral after pause and crash recovery. No input devices required. |
| `feet` | Two independent sets of 16 rescue scenes. Require enough visible door transitions and check midsole jumps, speed, height and penetration against [the measured baselines](QUALITY.md#foot-placement-at-vehicle-doors). |
| `baseline`, `all` | The established seven jobs or all twenty-four jobs including `audit`. |

Use `node tools/cpu-regression.mjs people`, `vehicle`, `grid` or `all` on Node 22 to reproduce the three portable checks. On a shared test PC submit these as simulation jobs through its resource queue. The searches never edit setups, push changes or contact the live game. Preserve the candidate revision and verifier version when comparing results. A passing workflow alone cannot approve a change to a research target. Check each trial, the held-out cases and the original regression limits.

Browser interaction jobs use a local practice server and a software WebGL context with triangle draws disabled. These checks exercise the game, the DOM and the real simulation. Test image quality and frame timing separately on hardware.

The normal CI workflow splits the Worker tests across six jobs. The existing **Worker (typecheck + tests)** result requires all six. A change to the simulation workflow runs all twenty-four groups. Reference and physics changes also run braking, vehicle and multiplayer checks. Changes to the portable guard run its three groups. Selected crew, medical, vehicle and multiplayer files trigger the relevant groups automatically. The exact paths and mapping live in `.github/workflows/simulation-checks.yml`. You can also run any suite manually. Rendering, actual input devices, real Internet links and frame pacing still need a separate test machine.
