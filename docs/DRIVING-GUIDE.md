# Driving guide

How to get more out of Apex once you can get round a lap. For the main controls and the play link, see the [README](../README.md).

| I want to | Go to |
| --- | --- |
| Look up a key | [All keys](#all-keys) |
| Race other cars | [AI Race](#ai-race) |
| Drive better with a keyboard | [Drive with the keyboard](#drive-with-the-keyboard) |
| Learn a circuit turn by turn | [Learn a turn](#learn-a-turn) |
| See where I lost time | [Review a lap](#review-a-lap) |
| Set up a wheel, pedals or force feedback | [Calibrate a wheel and pedals](#calibrate-a-wheel-and-pedals) |
| Fix a low frame rate | [Frame pacing](#frame-pacing) |
| Change the sound | [Tune the sound](#tune-the-sound) |
| Take a picture | [Photograph a lap](#photograph-a-lap) |

Rain, corner practice, the guide lap and the choice of circuits are only in [local practice](../README.md#drive-the-browser-build-locally).

## All keys

### On the track

| Action | Key |
| --- | --- |
| Throttle, brake | `W` `S` or `↑` `↓` |
| Steer | `A` `D` or `←` `→` |
| Fine steering, half pedals | Hold `Shift` |
| Shift down, up | `Q` `E` |
| Automatic or manual gears | `G` |
| Handbrake | `Space` |
| Restart | `R` |
| Session menu | `Esc` |

### View and screen

| Action | Key |
| --- | --- |
| Next camera | `C` |
| Pick a camera: chase, cockpit, helmet, T-Cam, bumper, trackside, rear wing | `1` to `7` |
| Look left, right, back | `[` `]` `B` |
| Virtual mirror | `V` |
| Reference line | `Shift+V` |
| Halo: hidden, ghosted, solid | `H` |
| HUD layout: full, cockpit, broadcast | `U` |
| Telemetry | `T` |
| Performance display | `F` |
| Lighting: auto, golden hour, midday, hazy, overcast, night | `L` |
| Steering wheel display page | `N` |
| Visor tear-off, in the cockpit | `O` |
| Seat position | `Alt` with arrows or `[` `]` |
| Driver setup | `I` |
| Mute | `M` |
| Export lap CSV | `X` |

### AI Race and pits

| Action | Key |
| --- | --- |
| Pit menu, on circuits with a pit lane | `P` |
| Call a pit stop | `Shift+P` |
| Pit speed limiter | `K` |
| ERS mode: balanced, overtake, harvest | `X` |
| Gaps to nearby cars | `F2` |
| Ask the race engineer | `F3` |
| Next car, with the trackside camera | `Tab` |

### In a lap replay

| Action | Key |
| --- | --- |
| Play or pause | `Space` |
| Skip five seconds | `←` `→` |
| Step one frame | `,` `.` |
| Hide or show the controls | `H` |
| Show the ghost | `G` |
| Photo mode | `P` |
| Leave | `Esc` |

## AI Race

Choose **AI Race** on the grid, set it up and press **Start Race**.

| Setting | Choices |
| --- | --- |
| Skill | Adaptive, Rookie, Club, Pro or Alien |
| Grid | 4, 6 or 8 cars |
| Laps | 3, 5 or 10 |
| Format | **Race** starts at once. **Qualify** gives you a lap first |
| Start, under **Race rules** | Random, or a grid slot you pick |
| Style, under **Race rules** | Mixed, Clean, Balanced or Hard |

- **DRS** opens by itself when you are allowed to use it. It stays shut in the rain and under the virtual safety car.
- **Pit stops** change tires (soft, medium or hard in the dry) and repair the car. The limit in the pit lane is 80 km/h.
- **Penalties** are added at the finish: two seconds for a jump start and five for speeding in the pit lane.

Race laps are never sent to the leaderboard. On the live site, the lap you drive under **Qualify** counts as a time trial and is sent.

## Drive with the keyboard

**Tap A/D** for a correction or hold to build up steering angle. The same applies to the arrow keys. **Hold either Shift** for finer steering and a 50% limit on the gas and brake pedals. On the grid, Shift holds slightly more throttle for a clean launch. Pressing brake takes priority over throttle. A held key builds pedal pressure progressively. With assists on, tire slip determines when to back off.

Under **I → Driving**, start at **100% turn speed**. Lower that for gentler turn-in or raise it for a faster response. If a connected rig or gamepad takes over, enable **Keyboard only**. This pauses force feedback and keeps bindings for your next wheel session.

## Drive in the wet

On the practice grid choose **Surface** to switch between **Dry** and **Wet**. This reloads the session and disarms force feedback. Wet laps have separate records, sectors and ghosts. The referee's circuit is always dry.

Brake earlier in rain. The polished line, white edge paint, kerbs and standing water reduce grip by different amounts at each contact patch. The rain guide uses an earlier braking point. The water pattern is fixed during a session. See [surface equations and limits](ROAD-SURFACE.md#7-wet-practice) and [tire dynamics](TIRE-MODEL.md).

![Wet track with reflected scenery](assets/ar01-rain.jpg)

## Choose a practice circuit

**Circuits** opens the local practice layouts.

| Circuit | Length | Character |
| --- | --- | --- |
| Falcon Park | 1.876 km, clockwise | Club circuit with a tight double hairpin |
| Summit Crest, or the circuit you staged | 3.105 km | National circuit |
| Copper Ridge | 4.159 km, counterclockwise | Long straight and flowing esses |

Each layout has a separate personal best, splits and ghost. Practice allows five minutes per lap. A lap for the leaderboard keeps its three-minute limit.

![Three practice layouts](assets/practice-circuits.jpg)

## Learn a turn

1. **Pick a turn.** Choose **Corners** on the local grid, or **Practice turns** in the session menu. Pick a numbered bend on the map or use `←` `→`. The teal trace shows guide speed over the entire run. Orange shows braking. Compare entry, apex and exit speeds before choosing **Watch** or **Drive**.
2. **Drive it.** **Drive T8**, for example, puts you in the car up to 2.5 seconds before turn eight. The clock stops about 60 metres past the bend or at the finish line. Check your three speeds against the reference at the same points on the road. Press `R` to restore the approach, including gear, tire temperatures and suspension state, or choose the next turn after a clean run.
3. **Watch a whole lap.** Choose **Guide**. The AR-01 drives in a separate simulation. Use **Corner** to jump to an approach. Try ¼ speed to study brake release.
4. **Chase it.** Choose **Race ghost** in a replay to run a full lap. `Shift+V` toggles the reference path while you drive. Amber and red arrows show light and heavy braking.

After a lap, click a turn in **Time lost by turn** to inspect the approach. These gaps include adjoining straights, divided halfway between apexes.

Guide-based turn bests are stored in this browser by circuit, surface and physics build. Attempts from other replays stay with that session. Turn practice never submits a lap or changes your full-lap or sector records.

**I → Display → Turn cues** controls practice prompts for direction, distance to apex, target speed and braking. They use your current speed and the dry or wet guide pace. They never apply the brakes or steer.

| Guide lap | Turn eight practice |
| --- | --- |
| ![Following the AR-01 from trackside](assets/apex-replay.jpg) | ![Cockpit view on the wet approach to turn eight](assets/apex-turn.jpg) |

## Review a lap

The white ticks on the pedal bars show reference inputs at the same distance. Hiding the ghost keeps the timing reference active. A clean finish shows sector times against earlier sector records. Drag the cursor across the speed and brake graph or use the arrow keys to compare a point on the circuit with your reference. The dotted lines show the previous personal best or the chosen leaderboard driver.

![Comparing speed and brake pressure against the guide lap](assets/apex-analysis.jpg)

### Telemetry

`T` toggles telemetry and remembers your choice. On larger screens the four plots show tire force direction, surface temperature and vertical load. A dot near the rim means high use of estimated peak grip. Watch slip separately for a locked wheel. The overlay shows **LOCK** when braking above 10 km/h with any loaded wheel at a slip ratio of −0.45 or lower, or −0.35 in the wet.

`X` exports metric CSV data at 20 Hz of simulation time plus a final sample at the finish. In an AI Race, use **Export CSV** in the session menu instead. Recording and export work with the plots hidden.

The file has 55 columns, including the track condition, per-wheel load, longitudinal and lateral force, thermal grip, force utilization and core temperature. Each tire has separate slip angle, slip ratio, temperature and suspension compression channels. Positive steering wheel degrees mean left. `ffb_nm` is simulated steering torque. `ffb_command` is the last signed normalized output, and `ffb_saturated` means demand reached full scale. Both output fields are blank without a connected device.

## Calibrate a wheel and pedals

1. **Prepare.** Open **Setup** with `I` and select **Controller & wheel**. Move each control once, then center the wheel and release both pedals. Select the actual lock-to-lock rotation configured on the base. In **Display**, uncheck **Virtual wheel** to hide the rim and hands in cockpit view.
2. **Steering.** Choose **Detect**. Wait for the prompt and save each stop separately. The game preserves your previous binding until you finish. At zero center dead zone, steering tracks the rim degree for degree up to ±390° on bases with at least 780° rotation. Shorter ranges scale to full lock. The **Auto** wheel range uses the steering gain instead.
3. **Pedals.** Detect each pedal separately. For a load cell, apply your usual maximum braking pressure when prompted. **Brake rest** removes initial input and **Full brake** sets the point that produces 100% braking. **Brake curve** at 1.0 is linear between them.
4. **Shifters.** Map **Shift up** and **Shift down** to your paddles.

![Physical rig cockpit view at Copper Ridge with the virtual wheel hidden](assets/copper-ridge-cockpit.jpg)

### Force feedback

Force feedback is experimental and off until you connect a wheel. It uses WebHID, which needs Chrome or Edge.

> [!WARNING]
> Move **Gain** to zero before connecting, and keep a way to switch the wheel base off by hand. The game cannot measure or limit torque at the physical rim.

1. Open **Feedback** and choose **Connect DD wheel**. The code covers Fanatec, Logitech and wheels that follow the USB force feedback standard (PID). Firmware support varies.
2. Raise **Gain** slowly.
3. Watch the **F** bar. It shows the magnitude of the last normalized command and turns red when demand reaches full scale before compression. If red is frequent, increase **Torque scale** from 18 toward 50 N·m.

Changing circuits reloads the page and requires a fresh connection.

**Setup → Feedback** also works without a wheel. The graph shows the last five seconds of simulated steering torque before output filtering. **Export CSV** saves every 400 Hz tick of the current or last driven run, including steering angle, speed and torque. Starting another run clears the trace.

The browser filters signed steering torque at 400 Hz and averages samples over each output interval. This keeps short kerb impulses and reduces false steady pull from vibration. **Run peak** shows the largest magnitude of this average before gain. **Clip** shows how much of the active signal reached full scale before compression, weighted by simulation time. Both reset on the next run.

While you drive, commands go out on their own timer rather than with each picture. A slow write blocks new force commands while release commands take priority. Pausing clears pending samples. If reports stop, a browser timer attempts to release the wheel after 100 ms. This depends on a responsive page and a working connection. See [force feedback design](FFB.md).

## Frame pacing

Use **Setup → Display → Frame target** to choose 60 (default), 90, 120, 144 or 165 fps, or lock the render scale. This is a time budget, not a frame limiter. During driving and replay, sustained load can reduce each 3D dimension to 60% of the chosen scale. The HUD stays at full resolution. Without post effects the scale stays fixed.

Press `F` to show fps, smoothed GPU time where available, the 95th percentile of recent frame intervals and the current 3D resolution. The compact phone display shows just fps and GPU time. A graphics interruption pauses a live lap while WebGL resources are rebuilt.

Physics still runs at 400 Hz. The client recovers up to 250 ms of simulation per frame after a hitch. Guide generation and replay checks use a background worker with the same compiled WebAssembly module as the game. A time-sliced fallback supports browsers that block workers. Reopening a guide reuses its verified recording for the current session.

See [engine measurements and reproduction steps](ENGINE.md) for the before/after tests.

## Tune the sound

Open **I → Sound → Preview** to hear a launch, shifts, braking and tire slip without moving your car. Adjust exhaust, intake, gearbox, tires and brakes, road and wind, crowd, and master level. Levels and mute persist in this browser.

The camera changes the perspective, from the exhaust in chase view to the intake and gearbox in the cockpit. Trackside cameras hear the car approach and recede.

**Race engineer** in the same tab turns on spoken radio. It is off by default.

## Photograph a lap

In a replay, cycle `C` to **Trackside** for automatically changing viewpoints. Press `H` for an unobstructed view. Press it again or tap the scene to bring the controls back.

Choose **Photo** or press `P` to pause on a frame.

| Control | What it does |
| --- | --- |
| Drag | Orbits the car |
| Scroll wheel or **Lens** | Zooms |
| **Aim** | Moves the subject along the car from rear to nose |
| **EV** | Adjusts exposure |
| **Blur** | Uses scene depth and requires post effects |
| **Save PNG** | Exports the frame without overlays at the current drawing buffer resolution |
| `Esc` or `P` | Returns to the same paused frame and camera |

With post effects, exports up to nine megapixels average eight subpixel views in linear light for smoother edges and lens blur. Larger exports and the direct renderer use regular rendering.

![An in-game AR-01 photograph at Summit Crest](assets/apex-photo.jpg)

## About the car and circuits

The cockpit uses a single rear camera shared between the mirrors. The update rate drops under load and narrow screens skip the camera. The front halo post is hidden by default for a clear single-screen view. Tire bulge and shear are visual estimates driven by the simulated load and slip.

Generated circuits carry their own fictional name. Older track files get a stable one from the circuit hash. The map, length and sector boundaries come from the track file. Turn counts, braking boards and visible rubber buildup use curvature estimates. Weather and the added perimeter fencing are visual effects, except that wet practice also reduces grip.

| Driver's view in the rain | Floodlit straight at night |
| --- | --- |
| ![AR-01 driver view in the rain](assets/ar01-driver.jpg) | ![Floodlit straight at night](assets/apex-night.jpg) |
