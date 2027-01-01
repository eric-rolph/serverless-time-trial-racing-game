# CONTRACTS — binding interfaces between subsystems

Every subsystem (physics kernel, Rust client, edge validator, track generator) is
built against this document. Changes here require an ADR in `DECISIONS.md` and a
version bump of the affected format.

## 1. The deterministic kernel: `sim.wasm`

One wasm32 binary, compiled by Emscripten from `physics/`, is the **only** physics
authority. The Rust client executes it via `wasmtime`; the Cloudflare Worker
executes it via V8. WebAssembly mandates bit-exact IEEE-754 semantics (no FMA
contraction, no fast-math, deterministic rounding), so:

> identical `sim.wasm` + identical quantized input log ⇒ bit-identical final state.

Native (clang) builds of the kernel exist **only** for unit testing and debugging.
Only wasm-vs-wasm identity is load-bearing.

Build constraints (enforced in `build_wasm.sh` and CI):

- `-O2`. **Never** `-ffast-math`, `-funsafe-math-optimizations`, or `-ffp-contract=fast`
  (`-ffp-contract=off` explicitly).
- `-sSTANDALONE_WASM=1 --no-entry`, no Emscripten JS glue required at runtime.
- Single-threaded. `BOX3D_DISABLE_SIMD=ON` for native test builds; wasm build has no
  x86 SIMD and must not enable wasm SIMD128.
- No `time()`, no `rand()`, no I/O inside the kernel.

### 1.1 Exports

```
memory                                    exported linear memory
sim_abi_version() -> u32                  // = 1
sim_alloc(len: u32) -> u32                // allocate buffer for host→wasm data
sim_load_track(ptr: u32, len: u32) -> i32 // parse TRK1 blob; 0 = ok, <0 = error
sim_reset() -> void                       // car to spawn pose, tick = 0
sim_set_setup(wing, bias, gearing) -> i32  // signed detents (§3), 1 on success at tick 0, else 0
sim_set_setup3(ptr: u32) -> i32           // ABI 1.11: the 12 setup bytes of LAPLOG v3 (§3) at ptr;
                                          // same moment and answer as sim_set_setup. A control off
                                          // stock needs a track with live controls (§8)
sim_features() -> u32                     // ABI 1.11: feature bits of the loaded track (§8), 0 for
                                          // versions 1 and 2
sim_control(which: u32) -> i32            // ABI 1.11: where live control 1..7 stands (§2), output-only
sim_brake_front() -> f32                  // additive: N·m each front brake gives at full pressure in the
                                          // last tick on a track with the car bit (§8), else 0;
                                          // output-only, not hashed, for the client's pedal reference
sim_tire_layer(wheel: u32, layer: u32) -> f32 // ABI 1.13: a temperature of one tyre (deg C) on a track with
                                          // the tyre bit (§8), else 0: layer 0 inner, 1 middle, 2 outer zone
                                          // of the tread, 3 tread bulk, 4 carcass, 5 gas and rim; output-only
sim_tire_pressure(wheel: u32) -> f32      // ABI 1.13: inflation pressure now (bar, gauge), 0 without the
                                          // tyre bit; output-only
sim_tire_set_pressure(wheel: u32) -> f32  // ABI 1.14: the pressure the tyre was set to at 70 deg C (bar):
                                          // the circuit's minimum plus the steps of the setup; output-only
sim_compound_name(slot: u32) -> u32       // ABI 1.14: which of the five dry compounds C1 (hardest) to C5 the
                                          // slot of sim_set_compound is on this circuit (1..5; §8, TYR1),
                                          // 0 without the tyre bit; output-only
sim_tire_leak(wheel: u32, rate: f32) -> i32 // ABI 1.14: a puncture: from now on the tyre loses `rate` of its
                                          // air per second (0.005 is a slow one, at most 0.5; 0 stops it).
                                          // The air left is state and hashed. A pit stop and a reset fit
                                          // tight tyres. A session event like the wetness: not in a lap
                                          // log, so a lap with one does not replay at the referee.
                                          // 1 = taken, 0 without the tyre bit
sim_step(steer: i32, throttle: u32, brake: u32, flags: u32) -> u32
                                          // one 400 Hz tick; quantized args (§2)
                                          // returns status bits (§1.3)
sim_replay(log_ptr: u32, tick_count: u32) -> u32
                                          // ticks[] is 8-byte records (§3), runs at
                                          // max speed; returns final status bits
sim_state_ptr() -> u32                    // pointer to SimStateV1 (§1.2)
sim_state_size() -> u32
sim_state_hash_lo() -> u32                // FNV-1a-64 over dynamic state, low half
sim_state_hash_hi() -> u32                // high half (avoids u64 at JS boundary)
sim_lap_time_ticks() -> u32               // valid when LAP_COMPLETE set
sim_ffb_torque() -> f32                   // ABI 1.1: steering rack torque (Nm)
                                          // for FFB — output-only, never affects
                                          // simulation state or hashes
sim_tire_temp(wheel: u32) -> f32          // ABI 1.2: tire surface temp (°C),
                                          // wheel 0-3 (same slots as SimStateV1); output-only
sim_damage(component: u32) -> f32         // ABI 1.3: deterministic crash damage,
                                          // component 0 = overall [0,1],
                                          // 1 = steer loss [0,1], 2 = |front toe| rad,
                                          // 3 = |rear toe| rad. Additive export;
                                          // derived purely from the input log, so
                                          // replays stay honest. Output-only read —
                                          // out-of-range/no-world → 0.
sim_rpm() -> f32                          // ABI 1.4: engine speed (rpm) for HUD/
                                          // auto-shifter/audio. Output-only; the
                                          // engine state itself is deterministic
                                          // dynamics (never hashed directly — it
                                          // feeds forces). No world → 0.
sim_gear() -> i32                         // ABI 1.4: engaged gear, 0 = reverse,
                                          // 1..8. Reports the outgoing gear during
                                          // a shift. Output-only. No world → 1.
sim_set_wetness(wetness: f32)            // ABI 1.5: 0 dry to 1 wet, practice
sim_tire_load(wheel: u32) -> f32         // normal load, N
sim_tire_fx(wheel: u32) -> f32           // mean forward force, N
sim_tire_fy(wheel: u32) -> f32           // mean leftward force, N
sim_tire_utilization(wheel: u32) -> f32  // fraction of local peak, 0..1
sim_tire_grip(wheel: u32) -> f32         // thermal multiplier alone, 0.88..1
sim_tire_core(wheel: u32) -> f32         // carcass temperature, °C
sim_register_colliders(ptr: u32, count: u32) -> i32
                                          // ABI 1.6: replace the world colliders
                                          // (§1.5), at most 4096; returns the count
sim_impact_count() -> u32                 // events of the last sim_step, at most 32
sim_impact_ptr() -> u32                   // SimImpactEvent[] (§1.5)
sim_collider_broken(id: u32) -> u32       // 1 = snapped, flattened or displaced
sim_zone_damage(zone: u32) -> f32         // 10 body zones, 0..1
sim_part_flags() -> u32                   // bodywork and wheels that came off
sim_wheel_damage / sim_wheel_toe / sim_wheel_camber(wheel: u32) -> f32
sim_engine_damage() / sim_scrape_intensity() -> f32
sim_set_grid_pose(x, y, z, yaw: f32)      // ABI 1.7: reset, then stand here
sim_apply_car_contact(wx, wy, wz, nx, ny, nz, approach, impulse: f32, other: u32)
sim_set_draft_factor(drag, front_aero: f32), sim_pit_repair(), sim_set_pit_surface(on: u32)
sim_moved_count() -> u32                  // ABI 1.8: colliders of kind 10 that have
                                          // left their place since the last reset
sim_moved_ptr() -> u32                    // SimMovedObject[] (§1.5)
sim_drs_zone_count() / sim_drs_zone_ptr() -> u32
                                          // ABI 1.9: at most 2 zones of f32[4]:
                                          // detection, start, end, length in metres
                                          // from the line; end < start crosses it
sim_drs_open() -> f32                     // both wings, 0 shut .. 1 open
sim_energy() -> f32                       // battery charge 0..1, full at reset
sim_boost() -> f32                        // how hard the motor pushes, 0..1. On a track with feature
                                          // bit 2 (§8) it also pushes without flag bit 4, by a map
sim_set_compound(c: u32)                  // 0 soft, 1 medium, 2 hard: on a track with the tyre bit the three
                                          // compounds the circuit names (sim_compound_name)
sim_set_wear(rate: f32)                   // 0 none, 1 normal, 2 twice that. On a track with feature bit 6
                                          // (§8) it is the one factor of tyre life: 1 real life, what a
                                          // loaded track starts with and what ranked laps use; up to 6
                                          // in a short race; 0 switches the life off. Hashed there
sim_tire_wear(wheel: u32) -> f32          // 0 new .. 1 worn out (bit 6: the zone that is furthest gone)
sim_tire_flat(wheel: u32) -> f32          // flat spot, 0..1 (bit 6: its depth against 4 mm)
sim_tire_texture(wheel: u32) -> f32       // ABI 1.16: how rough the ground under a tyre is to the hand on a
                                          // track with feature bit 4: 1 on bedded-in asphalt of middle age,
                                          // 0.55 on new asphalt, 1.55 on coarse, times the stretch's own
                                          // level; 0 off the road, in the air and without the bit. Output only
sim_road_pass(row: u32, rows: u32, from_cm: i32, to_cm: i32, work: u32) -> i32
                                          // ABI 1.17, feature bit 5: another car of a local race drove over
                                          // `rows` rows (1..64, a row per centreline sample) from `row` on, its
                                          // middle going from..to cm across the road (+ = left), the tyres of
                                          // one side sliding `work` J/m into it together (at most 20000).
                                          // Called between two steps and kept with its tick beside the race's
                                          // inputs (worker/public/js/road-state.js, RoadPasses): the same
                                          // inputs and calls give the same road. Never in a ranked lap. 1 = taken
sim_road_state_ptr() -> ptr               // the grid: rows x 40 cells of 3 f32 (rubber, loose, fine, 0..1),
sim_road_state_rows() -> u32              // a row from 3 m beyond the right edge to 3 m beyond the left. Valid
                                          // until the next sim_load_track. 0 without the bit
sim_road_hash_lo() -> u32                 // FNV-1a-64 over the grid (by 64-bit words) and the dirt on the four
sim_road_hash_hi() -> u32                 // tyres; also part of the state hash of such a track
sim_tire_dirt(wheel: u32, which: u32) -> f32 // 0 marbles under the tyre, 1 dust and mud on it, 2 marbles on it,
                                          // 0..1. Output only
sim_tire_life(wheel: u32, which: u32) -> f32 // ABI 1.15: what a stint has done to a tyre on a track with
                                          // feature bit 6, else 0. which 0..2: share of the tread worn off
                                          // the inner, middle and outer zone; 3..5 graining and 6..8
                                          // blistering of those zones (0..1); 9 graining and 10 blistering
                                          // of the tyre (mean of the zones); 11 depth of the flat spot (mm);
                                          // 12 damage to the carcass by heat, by running without air or by a
                                          // tread worn through (1 = it has come apart); 13 share of
                                          // the grip that graining and blistering hold back; 14 grip left by
                                          // the tread that is left; 15 the life factor of the session;
                                          // 16 tread worn off (mm). Output only, outside the state hash
sim_tire_surface(wheel: u32) -> u32       // 0 road, 1 kerb, 2 grass (on a surface map: by material)
sim_tire_material(wheel: u32) -> u32      // ABI 1.12: on a track with a surface map (§8), bits 0-7
                                          // the material's number in physics/src/materials.inc,
                                          // bits 8-15 the band's own byte (the kind of a kerb).
                                          // 0 = bedded-in asphalt, also on every other track.
                                          // Output only, outside the state hash
sim_limits(which: u32) -> u32             // excursions this lap, longest one, the one
                                          // under way (both in ticks), all since reset
sim_brake_temp(wheel: u32) -> f32         // rotor temperature (°C; 25 if unavailable)
sim_brake_pressure() -> f32               // hydraulic brake line pressure, 0..1
sim_wheel_omega(wheel: u32) -> f32        // wheel angular speed (rad/s)
sim_wheel_contact(wheel: u32) -> u32      // 1 if wheel is in road contact, else 0
sim_harvested() -> f32                    // cumulative energy harvested this lap (J)
```

The five brake, wheel and harvesting reads are additive and read-only; they do not affect simulation state or hashes.

`sim_set_compound` and `sim_set_wear` are session settings like the wetness. Set
them after loading a track. Reset keeps them, loading a track restores medium
tires without wear. The referee never calls either, so a ranked lap is always
driven on medium tires that do not wear. On a track with feature bit 6 (§8)
loading restores the life factor 1 instead: there a ranked lap is driven on
medium tires at real tyre life, and a race may set a factor up to 6.

Set the practice condition after loading a track and before the first tick.
Reset and replay preserve the setting. Loading any track restores dry
conditions. Neither LAPLOG version encodes wetness, so practice must store that
context separately. The referee uses the default dry condition.
The additional telemetry functions return zero before loading a world or
for an invalid wheel. The packed state layout is unchanged.

### 1.2 `SimStateV1` (packed, little-endian, fixed offsets)

| offset | type      | field |
|-------:|-----------|-------|
| 0      | u32       | tick |
| 4      | f32[3]    | chassis position (m) |
| 16     | f32[4]    | chassis orientation quat (x,y,z,w) |
| 32     | f32[3]    | linear velocity |
| 44     | f32[3]    | angular velocity |
| 56     | f32[4][8] | per wheel: pos[3], spin_angle, steer_angle, susp_compression, slip_ratio, slip_angle |
| 184    | f32       | speed (m/s) |
| 188    | f32       | lap progress [0,1] |
| 192    | u32       | checkpoint mask |
| 196    | u32       | lap_time_ticks (valid on completion) |

**Driver-relative wheel labels.** The two front hubs precede the two rear hubs. The ABI order is FR, FL, RR, RL. Local +X points left when looking along +Z with +Y up. The browser projects the front axle onto that axis to label the HUD and CSV. Keep raw state, temperature and replay slots in their original order. Toe, camber and split-grip rack torque now follow this same convention. The correction changes replay hashes, so record keys include the physics build.

Total size: 200 bytes. The client copies this out every tick and keeps
previous+current for α-interpolation.

### 1.3 Status bits

```
0x00000001 RUNNING          sim active, no fault
0x00000002 LAP_COMPLETE     all checkpoints hit, start line re-crossed
0x00000004 OFF_TRACK        car left drivable surface this tick (informational)
0x00000008 LAP_INVALID      checkpoint order violated / corner cut
0x00000010 LIMITS           this lap broke the track limits: it may be finished,
                            it cannot be ranked (ABI 1.9)
0x80000000 ERROR            internal fault (bad track, not initialized)
```

An excursion is all four wheels beyond the road edge plus the kerb band for more
than 0.25 s. LIMITS is set by one longer than a second or by the third in a lap,
and stays set until the car crosses the start line again. Excursions within two
seconds of a contact with another car do not count.

### 1.4 State hash

FNV-1a 64-bit over the raw bytes of: tick, chassis pos/quat/vel/angvel, all wheel
state, checkpoint mask. Recomputed on demand. This is the determinism fingerprint:
the client submits it, the validator recomputes it after replay; mismatch ⇒ reject.

On a version 3 track each feature bit (§8) adds the state it owns behind those
bytes. Live controls add eight signed bytes: a zero and the positions of
controls 1 to 7 (§2). The tyre's life (bit 6) adds, behind the tyre's own
block, twelve floats per wheel (wear, graining and blistering of three zones,
flat spot, carcass, the sliding power since the wheel's last slow step), the
phase of that slow step and the life factor of the session. A track without
features hashes as above, and a track without bit 6 as it did before that bit
existed.

### 1.5 World colliders, impact events and loose objects

`sim_register_colliders` takes 48-byte records. Register before the first
tick, or call `sim_reset` or `sim_set_grid_pose` right after it: the call puts every
object back, and if any object had moved the car returns to the spawn point as well.
Colliders are not part of the state hash; a lap that touches nothing hashes the same with or without them.

| offset | type   | `SimWorldCollider` |
|-------:|--------|-------|
| 0      | u32    | id |
| 4      | u16    | kind: 0 tyre stack, 1 armco, 2 concrete, 3 tree, 4 boulder, 5 foam board, 6 flexible bollard, 7 breakable post, 8 floodlight mast, 10 movable |
| 6      | u16    | material: 0 rubber, 1 steel, 2 concrete, 3 wood, 4 rock, 5 foam, 6 plastic |
| 8      | f32[3] | box centre (m) |
| 20     | f32    | yaw (rad) |
| 24     | f32[3] | half extents (m) |
| 36     | f32    | mass (kg), for kinds that can move or break |
| 40     | f32    | break_speed (m/s), closing speed that breaks or dislodges it |
| 44     | f32    | deform_max (m), how far the object itself folds |

| offset | type   | `SimImpactEvent` (56 bytes) |
|-------:|--------|-------|
| 0      | f32[3] | world position |
| 12     | f32[3] | position on the car, chassis frame |
| 24     | f32[3] | world normal, towards the car |
| 36     | f32    | closing speed (m/s) |
| 40     | f32    | impulse estimate (N s) |
| 44     | u32    | collider id (0xFFFFFFFF = landscape, 0x80000000 + i = track prop i) |
| 48     | u16    | collider kind (9 = another car, 0xFFFF = landscape) |
| 50     | u16    | material |
| 52     | u32    | flags: 1 broken or dislodged, 2 deformed, 4 wheel off, 8 part off, 0x10 remote |

A `remote` event (ABI 1.8) is one loose object hitting another. The car was not
involved and the position on the car is zero.

A **movable** (kind 10) is solid until something closes on it at `break_speed`
or more. It is then a rigid body of its own mass, pushed by the car, the
landscape and the other colliders, until it comes to rest; there it is solid
again and can be hit again, with a lower threshold. The first hit that dislodges
it reports flag 1, once. At most 32 are loose at a time, the oldest settles
first. `sim_reset`, `sim_set_grid_pose` and `sim_register_colliders` restore all
of them, and a run after a reset is bit-identical to a run after a fresh load.

| offset | type   | `SimMovedObject` (48 bytes) |
|-------:|--------|-------|
| 0      | u32    | id |
| 4      | u32    | flags: 1 awake, 2 dislodged during the last tick |
| 8      | f32[3] | box centre (m) |
| 20     | f32[4] | orientation quat (x,y,z,w) |
| 36     | f32[3] | linear velocity (m/s) |

## 2. Tick rate & input quantization

- `TICK_RATE = 400` Hz. `DT = 0.0025f` — a single float literal defined once in
  `physics/include/sim/sim.h`. Never computed as `1.0/400.0` at runtime.
- `steer`: i16, −32767..32767 ⇒ −1.0..1.0 (full right..full left at max lock)
- `throttle`: u16, 0..65535 ⇒ 0.0..1.0
- `brake`: u16, 0..65535 ⇒ 0.0..1.0
- `flags`: u16 bitfield — bit 0 = handbrake; bit 1 = shift up; bit 2 = shift
  down (docs/DRIVETRAIN.md §1: the kernel EDGE-DETECTS bits 1–2 — a rising
  edge vs the previous tick is one shift request, holding the bit does nothing
  further, so replays are bit-honest by construction); bit 3 = open both
  wings; bit 4 = spend the battery; bits 8–12 = one live control command (below,
  LAPLOG v3 only); bits 5–7 and 13–15 reserved (must be 0). The kernel
  decides whether bits 3 and 4 do anything: both wings open in a dry zone only,
  close on the brake or a closed throttle and stay shut until the bit is
  released. An empty battery ignores bit 4. A request that does nothing leaves
  the state hash as it is.

**Live controls** (ABI 1.11). On a track whose feature bits include live controls
(§8) the driver can change seven settings while driving, as on a real wheel.
A change is an input like steering: it is in the tick's flags, in the lap log,
and the referee replays it.

| Bits 8–11 | Control | Range, steps from stock | Effect |
|---|---|---|---|
| 1 | Brake balance | −4…4 | one point of front share per step, the same value as the setup's |
| 2 | Brake migration | −3…3 | with feature bit 2 (the car): 0.4 points of rear share per step as the pedal comes off, none at full pedal. Without it: none (stored, hashed, replayed) |
| 3 | Differential, entry | −3…3 | coast-ramp locking 0.12…0.32, stock 0.22 |
| 4 | Differential, middle | −3…3 | preload 14…62 Nm, stock 38 |
| 5 | Differential, exit | −3…3 | power-ramp locking 0.25…0.55, stock 0.40 |
| 6 | Recovery | −3…3 | with feature bit 2: the motor holds the car back off the throttle, 25 Nm at the crank and at most 20 kW per step above −3, stock 75 Nm and 60 kW. Without it: none |
| 7 | Deployment mode | −2…2 | with feature bit 2: 50, 75, 100, 120, 140 % of the deployment map. Without it: none |

Bit 12 is the direction: 0 one step up, 1 one step down. The kernel acts when
bits 8–12 differ from the previous tick's: one step per change, holding does
nothing further, so a client sends the command for one tick and zero in the
next. The step counts in the tick of the command, for every control alike: the
kernel reads the command before anything in that tick reads a setting, so the
tyre forces of that tick are already those of the new position. A step beyond a limit,
control 0 and controls 8–15 do nothing and leave the state hash as it is; the
referee refuses controls 8–15 and a direction bit without a control. On a
track without the feature (every version 1 and 2 track) the kernel ignores
bits 8–12 altogether, and the referee refuses a log that uses them. `sim_reset`
puts every control back to stock; `sim_rejoin` keeps them, and a command still
held across the rejoin stays held and does not step a second time. On a track with
live controls the state hash also covers the seven positions (§1.4).

The client polls hardware at ~1 kHz; each 400 Hz tick consumes the **latest**
sample, quantizes it, feeds the sim, and appends the quantized record to the log.
The quantized values are the canonical truth — both executions consume exactly
these integers, so no analog nuance is lost between client run and validator replay.

## 3. Input log format: `LAPLOG` v1, v2 and v3 (little-endian)

```
offset      size  field
0           4     magic "STLG" (0x53544C47 as bytes S,T,L,G)
4           2     version = 1, 2 or 3
6           2     tick_rate = 400
8           8     track_hash — FNV-1a-64 of the exact track.bin bytes
16          4     tick_count N  (1 ≤ N ≤ 72000, i.e. ≤ 3 minutes)
20          8·N   tick records: { i16 steer, u16 throttle, u16 brake, u16 flags }
20+8N       S     setup, S = 0 for v1, 4 for v2, 12 for v3
20+8N+S     8     final_state_hash (sim_state_hash after last tick)
28+8N+S     4     claimed_lap_ticks (u32)
```

A stock v1 log occupies 32 + 8N bytes. A v2 log occupies 36 + 8N bytes.
Its setup is signed i8 wing trim (−3…3), i8 front brake offset (−4…4
percentage points from 58%), i8 final drive (−3…3 steps of 2% from 100%)
and one reserved u8 equal to zero. Reject invalid ranges, padding and lengths.
The signature covers the setup along with all other bytes. Reset restores
stock. Apply the recorded setup after reset or grid placement, before tick one.

A v3 log occupies 44 + 8N bytes. Its setup is twelve bytes: the three of v2
(i8 wing, i8 front brake offset, i8 final drive), i8 front and i8 rear tyre
pressure (0..8 steps of 0.05 bar above the circuit's minimum starting pressure,
1.72 bar front and 1.65 bar rear at 70 °C unless the track names its own (§8,
`TYR1`); a step below the minimum is refused, as it is against the rules of the
sport; must be 0 on a track without feature bit 3), then the starting
positions of the live controls of §2 in their order from 2 to 7 (i8 brake
migration, differential entry, middle and exit, recovery, deployment mode,
each within its range), and one reserved u8 equal to zero. The brake balance
of the wheel is the v2 byte. Only a v3 log may carry bits 8–12 in its flags.
The referee hands the twelve bytes to `sim_set_setup3` as they were signed. A
v3 log that sets no control off stock and sends no command is valid on any
track and replays to the state of the v2 log with the same three bytes; one
that does is valid only on a track with live controls.

Max size ≈ 576 KiB — fits one WebSocket binary message (< 1 MiB Workers limit).

## 4. Signing (Ed25519)

- Client generates a keypair on first launch, stored in the OS config dir
  (never transmitted). **Identity = public key.**
- Signed message: ASCII domain tag `"sttr-lap-v1"` ‖ the exact LAPLOG bytes as
  transmitted. Signature: Ed25519 (64 bytes).
- Client: `ed25519-dalek`. Worker: WebCrypto `{ name: "Ed25519" }`.
- Scope honesty: the signature proves log integrity and authorship by a keypair —
  it does **not** prove the inputs came from physical hardware. That is the
  heuristic gate's job (§6).

## 5. WebSocket protocol — `wss://…/api/submit` & `GET /api/session`

The browser starts with **Ranked** off. Only a ranked attempt needs a fresh HMAC-signed
challenge from `GET /api/session?pk=<pubkey16>` → `{ token, sid, issuedAtMs, track, sim, event, rotation }`.
If the challenge is unavailable or mismatched, the browser starts a local run.
A late response cannot promote a lap already underway. Production requires all
three proof fields below.

Client sends one JSON text frame, then one binary frame:

```json
{ "type": "submit", "pubkey": "<base64 32B>", "sig": "<base64 64B>",
  "name": "<display name ≤ 24 chars>", "logBytes": 123456,
  "sessionToken": "<HMAC session token>",
  "behaviorJson": "<canonical JSON string of RuntimeBehaviorV1>",
  "behaviorSig": "<base64 64B Ed25519 over sttr-behavior-v1 || behaviorJson>" }
```

Server responses (JSON text frames):

```json
{ "type": "ack", "stage": "received" | "verified" | "heuristics" | "replayed" }
{ "type": "result", "status": "accepted", "lapTimeMs": 83452, "rank": 4,
  "trust": "verified" | "legacy" | "flagged", "flags": ["…"] }
   // "flags" is omitted when empty
{ "type": "result", "status": "pending", "lapTimeMs": 83452 }
   // VALIDATE_MODE=queue (free tier): signature+heuristics passed; replay
   // validation happens in the Actions sweeper within ~30 min
{ "type": "result", "status": "rejected",
  "reason": "bad_signature" | "heuristics_failed" | "telemetry_tampered" | "replay_mismatch" |
            "track_mismatch" | "log_malformed" | "too_large",
  "detail": "…" }
```

- Session tokens are **single-use**. The production ledger can return the original
  result for the same key and log. Using that token for another log is rejected
  with `reason: "telemetry_tampered"`, `detail: "session_token_reused"`.
- Logs exceeding `MAX_LOG_BYTES` (1 MiB) — whether declared in `header.logBytes`
  or observed on the binary frame — reject with `reason: "too_large"`.

### 5.1 Online room WebSocket — `wss://…/api/room/<CODE>`

Multi-driver rooms (2–8 humans) connect to the `RaceRoom` SQLite Durable Object (WebSocket Hibernation) using a 6-character code matching `/^[2-9A-HJ-NP-Z]{6}$/`. The shared state machine and binary codecs live in `worker/public/js/online-room-protocol.js` (also hosted locally by `tools/multi-hub.mjs`). Control messages are JSON text frames capped at `1024` bytes (`ROOM_MAX_TEXT_BYTES`). During racing, each client sends 12-byte little-endian binary input frames at 40 Hz (one per 25 ms / 10-tick group):

| offset | type | field |
| ---: | --- | --- |
| 0 | u32 | input group index |
| 4 | i16 | steering (−32767..32767) |
| 6 | u16 | throttle (0..65535) |
| 8 | u16 | brake (0..65535) |
| 10 | u16 | flags (control and assist bits) |

## 6. Heuristic & behavioral gate (anti-TAS telemetry analysis — ADR-006 / ADR-009)

Runs across all four LAPLOG channels (`steer`, `throttle`, `brake`, `flags`),
signed `RuntimeBehaviorV1` telemetry + server session challenge, and top leaderboard
behavioral fingerprints before the expensive replay:

- **Input-stream forensics**: `flat_runs` (sustained ≥ 16-tick plateaus),
  `spline_smooth`, `value_grid`, `no_sensor_noise` (excluding legitimate
  verified keyboard/deadzone/rail holds and 60 Hz ADC noise), `inhuman_slew`,
  `pedal_staircase`, `sync_macro`, `pwm_micro_pulse` (< 22.5 ms binary PWM
  macro bursts), `hf_bot_oscillation` (> 16 Hz sustained steering hunting),
  `synthetic_dither` (multi-channel injected white noise), and `shift_bot_spam`.
- **Runtime behavioral & real-time proofs**: `no_session_proof` (missing live
  session token), `session_clock_impossible` (wall time elapsed < lap time),
  `timescale_manipulation` (slow-motion / speedhack sector ratios, client wall
  clock exceeding server elapsed time, or 60 Hz 1-tick/frame advance),
  `synthetic_dom_events` (`isTrusted === false`), `subhuman_key_dwell` (< 22 ms
  keystroke dwell biometrics), `synthetic_frame_clock` (zero-jitter headless
  tick loop), and `telemetry_log_mismatch`.
- **Cross-replay deduplication**: `replay_clone` (128-byte normalized steer+pedal
  fingerprint trimmed of leading idle ticks via sustained launch-activity
  detection — earliest active tick with ≥ 20 active ticks in its 40-tick
  lookahead window — and compared independently per channel across bin lags
  {-3..+3} against other pubkeys on the active leaderboard; severe clones
  hard-reject immediately).

Verdict `{ score, flags[] }`; reject on ≥ 2 independent flags (or immediately on
cryptographic telemetry tampering or severe replay cloning). Flags, verification
tier (`trust`), and compact behavioral fingerprints (`fp`) are stored with the
leaderboard entry for audit.

## 7. Leaderboard (Cloudflare KV, binding `LEADERBOARD`)

- The event key is `{track_hash_hex}-{sim_hash_hex}-w{WORLD_LAYOUT_VERSION}` on the current referee. `WORLD_LAYOUT_VERSION` (`worker/public/js/world-colliders.js`) goes up whenever anything solid beside the road moves, so that laps driven in different worlds never share a board. Version 6 includes the catch mesh above perimeter rails, with the same tapered sightlines and grades as the visible fence. Version 5 reserves the full track-dependent pit entry and exit, including the wall nose and entry bollard. A lap from an earlier event gets the detail `session_event_mismatch` and is asked to reload. The `x-event-hash` header identifies the active key for queued replay validation. Older track-only records stay separate.
- Entry: `lb:{event}:{lap_ticks zero-padded to 8}:{pubkey_hex[:16]}`
  → JSON `{ pubkey, name, ticks, ms, submittedAt, flags, fp, trust }`, mirrored
  in KV entry `metadata` so `kv.list()` can return laps in time order without
  reading each value. Legacy entries can require extra reads. When the ledger
  is enabled, the referee merges verified results from both stores and keeps
  the fastest time per driver.
- Personal best: `best:{event}:{pubkey_hex}` → ticks. New entry written
  only on improvement; the superseded `lb:` key is deleted.
- Replay input is stored at `log:{event}:{pubkey_hex[:16]}` (30-day TTL).
- Single-use session markers are stored at `sid:{session_id}` (TTL 6h + 5m;
  written only on validated submission, 0 KV writes on `GET /api/session`).
- `GET /api/leaderboard?track=<hex>` returns up to 100 verified standings with
  `event`, `track`, `sim`, `generatedAtMs`, `digest` and `stale`. The edge can reuse
  a snapshot for 60 seconds. On an upstream failure, it can serve a snapshot
  younger than five minutes within the same rotation, marked stale and
  `no-store`. Without one, the response is 503 with `Retry-After`. A different
  circuit returns 409 and the live hashes without a storage read.
- A matching build may include a static `/f/<hash>/standings.json`. All snapshots
  are display data. The referee uses current verified records for decisions.
- The deployed browser loads `/f/<track_hash>/track.bin` and `/f/<sim_hash>/sim.wasm`
  from the page's `apexCircuit` manifest. The legacy `/api/track/current` and
  `/api/sim/current` endpoints remain available to other clients.

## 8. Track data: `TRK1` (little-endian)

```
offset  size  field
0       4     magic "STRK"
4       2     version = 1
6       2     checkpoint_count C
8       8     seed (u64, generator provenance)
16      4     centerline sample count S
20      4     terrain vertex count V
24      4     terrain triangle count T
28      40·S  centerline: pos f32[3], up f32[3], tangent f32[3], width f32
28+40S  4·C   checkpoint sample indices (u32, ascending; index into centerline)
…       12·V  terrain vertices f32[3]
…       12·T  triangle indices u32[3]
…       12    spawn pose: position index u32, yaw f32, reserved f32
```

- `track_hash = FNV-1a-64(track.bin bytes)` — used in LAPLOG, KV keys, and URLs.
- The kernel builds static collision geometry from the triangle soup; the exact
  Box3D shape mapping (mesh vs. hull decomposition) is `physics/`-internal.
- Binary floats are consumed as IEEE bit patterns — no text parsing in C.

### TRK1 v2 — static props (additive)

Everything in v1 is unchanged through the trailing
(`spawn_index u32, spawn_yaw f32, reserved f32`). A v2 blob sets the version
field (u16 at offset 4) to **2** and APPENDS after the v1 tail:

```
prop_count u32   (0..4096)
then prop_count records of 36 bytes each, packed little-endian:
  offset 0   type u16     (0 = tire_stack, 1 = armco_segment, 2 = wall_generic;
                           renderer picks style, collision identical)
  offset 2   _pad u16     (zero)
  offset 4   pos f32[3]   (world-space center of the collision box)
  offset 16  yaw f32      (rotation about +Y, radians)
  offset 20  half f32[3]  (box half-extents, meters)
  offset 32  reserved u32 (zero — pads the record to its 36-byte stride)
```

Kernel: version 1 parses exactly as today (bit-identical behavior, forever —
archived v1 replays depend on it). Any version other than 1 or 2 →
`SIM_ERR_BAD_VERSION`. Version 2 parses the v1 payload then the props
(prop_count is included in the total size check BEFORE any allocation;
prop_count > 4096 → `SIM_ERR_BAD_COUNTS`, truncated records →
`SIM_ERR_TRUNCATED`, non-positive/NaN half extents or non-finite pose →
`SIM_ERR_BAD_GEOMETRY`); each prop becomes ONE static Box3D box body (box hull
from the half extents, positioned at pos and rotated by yaw about +Y),
collision category = the same terrain/world category the track mesh uses, so
chassis contact → hit events → damage all work. Props never move.

**Ground rule (shared formula)**:
`ground_y = (min over centerline samples of pos.y) − 1.35`.
trackgen bakes a large ground quad into the COLLISION MESH at ground_y (so the
mesh itself is the catch-all floor) AND the kernel road query falls back to a
flat grass plane at ground_y off-corridor **on v2 tracks**
(docs/ROAD-SURFACE.md §6). The client visual ground disc
(worker/public/js/ambience.js) already uses this exact formula — all three
must agree. On v1 tracks the kernel keeps the legacy off-corridor behavior
(mesh raycast only) so existing lap hashes never change.

### TRX1 — circuit data for the game world (additive, v2 only)

Circuits from `generate_track.py --circuit designer` carry one more block after
the last v2 prop record. The kernel ignores bytes there, so nothing changes in
the physics, but `track_hash` covers the whole file, chunk included.

```
magic  u32  0x31585254 ("TRX1")
length u32  JSON bytes, a multiple of 4 (padded with spaces), at most 262144
json   u8[length]  UTF-8, finite numbers with at most 4 decimals
```

```
{ "v":1, "seed":int, "name":str (at most 26 characters),
  "character":"power|technical|flowing|stadium|mountain|street",
  "biome":"alpine|eifel|moab",
  "terrain":{"verts":N, "cell":12.5, "r0":m, "r1":m},
  "corners":[{"i0","apex","i1","dir":±1 (side the corner turns toward),
              "type":"hairpin|single|tightening|opening|double|chicane|ess|bend",
              "deg","r","vIn","vApex",
              "name":str (only the 3 to 7 corners worth one, at most 32 characters)}],
  "zones":[{"i0","i1"}],                         overtaking spots, best first
  "features":[{"i0","apex","i1","dir","kind","entryM","exitM","approachPct",
               "gradeMinPct","riseM","bankMinDeg","bankMaxDeg","recoveryPct"}],  optional
  "banks":[{"i","side","len","toe","depth","rise"}],
  "pads":[{"i","side","len","front","depth","y"}],
  "gravel":[{"i0","n","apex"}], "pits":±1 }     optional, only on circuits drawn by hand
```

Sample indices run from 0 to S−1, and `i0..i1` may wrap past the line. `side` is ±1 along
`side = (tangent.z, −tangent.x)`. Speeds are m/s from the generator's estimate.
`toe` and `front` are metres outside the road edge. A bank is a grass slope for
spectators, `rise` metres high over `depth` metres, with a 5 m crown behind it.
A pad is a level terrace at height `y`.

The optional `features` describe up to three non-overlapping sequences in lap order.
They stay clear of the grid and never wrap. `apex` and `dir` belong to the first bend.
The widths are measured 10 samples before and after the sequence. Grades use a centred
16-sample window. `approachPct` averages the previous 32 grades. `gradeMinPct` and
`riseM` cover the sequence. `recoveryPct` is the non-negative grade change from the
minimum on the approach (43 samples) to the maximum at entry (23 samples).
Bank angles cover the first bend, positive toward its inside. The guide matches the
closest peak in the same direction and uses local copy for recognised `kind` values.
A missing feature or unknown kind needs no special handling by existing readers.

`gravel` and `pits` come from `trackgen/circuit_import.py` ([guide](CIRCUIT-IMPORT.md)). `gravel` lists
the beds (first sample, count, sample of the apex) in place of the four tightest corners, for the picture
and for the surface map. `pits` is the side of the pits, +1 along `side`. Without it they are at −1.
Both change the world colliders, so a circuit with them is another circuit with another hash.

Vertex order on these tracks: ribbon `[0, 4S)`, aprons `[4S, 12S)`, kerbs, the
terrain grid `[V−4−N, V−4)`, then the 4 ground-quad vertices. Grid cells are
12.5 m, split to 6.25 or 3.125 m near the road and where the land bends, so take
the triangles from the index list and not from a row and column rule. The land
eases down to the ground quad at `r1`, measured from the plain mean of the
centreline's x and z. A reader that finds no chunk, or an unknown `v`, treats the
file as an ordinary v2 track. Packing a track without this data gives the same
bytes as before.

### TRK1 v3 — chunks and feature bits (additive)

Version 3 is version 2 with the version field set to **3** and, after the last
prop record, a list of chunks to the end of the file:

```
magic  u32
length u32   bytes that follow, a multiple of 4
bytes  u8[length]
```

`TRX1` above already has this shape and stays as it is. The kernel walks the
list before it allocates anything and skips every magic it does not know. At
most 64 chunks. A chunk cut short, a length that is no multiple of 4 or that
runs past the file, and a second `SRF1` give `SIM_ERR_BAD_CHUNK` (−7).

`TYR1` (0x31525954) names the circuit's tyres (docs/DRIVING-NEXT.md §8, package
3b; written by `trackgen/surface_map.py` behind `SRF1` on a track with feature
bit 3, read by `physics/src/sim.c`):

```
format     u16   1
hard       u8    which of the five dry compounds C1 (1, the hardest) to C5 (5) is the hard here,
medium     u8    the medium,
soft       u8    and the soft: each softer than the one before
min_front  u8    minimum starting pressure of the front tyres at 70 °C, 0.01 bar (140..220)
min_rear   u8    and of the rear tyres
reserved   u8    0
```

Without the chunk the compounds are C2, C3 and C4 and the minimum is 1.72 bar
front and 1.65 bar rear. Another format, a second `TYR1`, compounds out of order
or out of range and a pressure outside 1.40 to 2.20 bar give `SIM_ERR_BAD_CHUNK`;
a `TYR1` in a file without feature bit 3 gives `SIM_ERR_BAD_FEATURES`
(`physics/tests/test_tyre2.c`). The JavaScript readers skip the chunk.

`LIF1` (0x3146494C) says how long the circuit's medium lasts (docs/DRIVING-NEXT.md
question 60; written by `trackgen/surface_map.py` on a track with feature bit 6, read
by `mediumLaps` in `worker/public/js/surface-map.js` for the rivals, the engineer and
the pit window). The kernel skips it:

```
format     u16   1
laps       u16   laps at real life to three quarters of the tread, in hundredths
reserved   u32   0
```

`SRF1` (0x31465253) is the surface chunk:

```
format   u16   1: the header alone. 2: the surface map follows
edition  u16   edition of the materials table the map was made for: 0 with format 1, 1 with format 2
features u32   feature bits
```

Format 2 continues with the surface map (docs/DRIVING-NEXT.md §5; written by
`trackgen/surface_map.py`, read by `physics/src/surface.c` and
`worker/public/js/surface-map.js`). Lengths in centimetres from the centreline,
positive to the left, unless said otherwise:

```
session   16 bytes
  air      i16   air temperature, 0.1 °C
  road     i16   road temperature, 0.1 °C
  rubber   u8    session level of rubber, 0..255, and
  dust     u8    of dust: the road bit 5 starts from. Nothing reads them without it
  weather  u8    0 (a timeline is package 9's)
  reserved u8    0
  samples  u32   must equal the track's sample count
  things   u32   single things of the road behind the cells; 0 unless bit 4 is set
ground    16 bytes: the outer ground
  x0, z0   f32   world position of the corner of cell (0, 0), m
  nx, nz   u16   cells along x and z, nx · nz at most 4096²
  cell     u16   side of a cell, cm (at least 50; the generator writes 200)
  reserved u16   0
per sample, 12 bytes and its bands:
  bands    u8    1..16
  reserved u8    0
  left     i16   where the first band begins
  limit_l  i16   track limit on the left, > 0, at most `left`
  limit_r  i16   track limit on the right, > 0, as a distance
  crown    i16   0.1 mm (stored; nothing reads it: the drawn road has one crown of 25 mm)
  fine     u8    how rough this stretch lies in waves shorter than 4 m, in 1/64 of bedded-in asphalt
  wave     u8    the same for the bumps of 5 to 20 m; the longer settlement goes by its root.
                 Both 0 unless bit 4 is set. With bit 4, both 0 on every sample: the file says
                 nothing, and every stretch lies as at 64
  bands × { right i16, material u8, parameter u8 }
                 from left to right: each band runs from the right edge of the one
                 before it (the first from `left`) to its own `right`, at least 1 cm.
                 The last must reach -limit_r. `parameter` is the kind of a kerb:
                 0 flat painted, 1 ramp with teeth, 2 sunk rumble strip, 3 sausage
cells     nx · nz bytes, one material each, row by row along x; padded with zeros to 4
things    things × 16 bytes, with bit 4 only (docs/ROAD-SURFACE.md §8):
  kind     u8    1 joint across the road, 2 patch, 3 settled trench, 4 hump, 5 drain cover,
                 6 slab joint, 7 bump of a braking zone
  edge     u8    width of the ramp at its borders, cm (0 = 40)
  height   i16   0.01 mm, + = proud of the road
  at       u32   cm along the centreline from the first sample, its middle
  lateral  i16   its middle, cm left of the centreline
  length   u16   cm along the road, > 0
  width    u16   cm across it; 0xffff = the whole road
  skew     i8    cm it lies further on per metre to the left
  zero     u8    0
```

Under each tyre the kernel takes the bands of the nearer sample and blends the
materials over the 23 cm of the tread. Beyond the bands, and off the corridor of
the road, it reads the outer ground: four cells weighted by distance. The
materials, their numbers and names are `physics/src/materials.inc`; the build
writes the table to `trackgen/materials.json` and `worker/public/js/materials.js`
and the test `materials` fails when a copy differs. A lap is off the track when
all four wheels are beyond `limit_l` or `limit_r` (§1.3 for how long); the pit
lane is exempt as before.

| Bit | Feature | Kernel has it |
|---|---|---|
| 0 | live controls (§2) | yes |
| 1 | surface map, materials, track limit from the file (needs format 2) | yes |
| 2 | the car: heave element, energy rule, brake migration, the effect of brake migration, recovery and deployment mode (§2; docs/DRIVING-NEXT.md §11). Its own state is not hashed: like the store and the engine speed it follows from the inputs | yes |
| 3 | the tyre: friction level and load law, inflation pressure, three tread zones and four layers, growth with speed, the compounds and minimum pressures the circuit names (`TYR1`), a puncture, brakes 1.18 times as strong (docs/DRIVING-NEXT.md §8). Its temperatures, the air left in each tyre and the two pressure settings are part of the state hash. With bit 2 the brake migration map is the one made for this tyre | yes |
| 4 | the living road: unevenness by the material of each band and the two level bytes of each sample, the single things of the list, four kinds of kerb by the band's parameter, and the damping of the air under the floor, on the road only (docs/ROAD-SURFACE.md §8). Without a map (format 1) the road lies as plain asphalt of middle age. Nothing of it is state, so the hash has no block for it. Level bytes or things in a file without the bit are refused | yes |
| 5 | the road that changes: a grid of rubber, marbles and dust that starts from the session levels of the map and the driven line, and changes with every tyre, and the dirt each tyre carries (docs/DRIVING-NEXT.md §9). Needs bit 1 with a map: without it the file is refused. A reset lays the road again. Grid and tyres are part of the state hash | yes |
| 6 | the tyre's life: wear by zone, graining, blistering, flat spots by sliding power, a carcass that fails, one factor of tyre life for the session (`sim_set_wear`; docs/DRIVING-NEXT.md §8). Needs bit 3: without it the file is refused. With the factor at 0 the track drives tick for tick as without the bit (`physics/tests/test_tyre2_life.c`) | yes |
| 7 | water on the road, rain tyres | no |
| 8 | weather timeline, wind | no |
| 9 | the driveline: launch revs held on the grid, a clutch that slips until the speeds meet, upshifts of 30 ms (docs/DRIVETRAIN.md §6.10). No chunk, no state of its own, needs no other bit |

Kernel: a file that asks for a bit the kernel has not built, or names another
materials edition, is refused with `SIM_ERR_BAD_FEATURES` (−8), so a bit never
means two things; bit 1 with format 1 is refused the same way. Another `format`,
bytes behind the header of format 1, and a map of format 2 that is cut short,
names a material the table does not have, has bands that do not run from left
to right or do not reach both limits, give `SIM_ERR_BAD_CHUNK`
(`physics/tests/test_surface.c`). Without an `SRF1` chunk the track has no features.
**A version 3 track with every feature bit off drives tick for tick, hash for
hash, like the same bytes marked version 2** (`physics/tests/test_gen3_gate.c`).
Versions 1 and 2 parse and drive exactly as before: bytes behind the props of
a version 2 file stay unread, chunk or not. `sim_features()` returns the bits.

`pack_track.py` writes version 3 for a track that asks for it
(`"surface": {"features": [...]}`), with `TRX1` in front of `SRF1`, and
`surface_map.py upgrade` turns a version 2 file into version 3 without touching
its other bytes. The JavaScript readers (`track.js`, `world-colliders.js`), the
track gate and the referee read version 3: they find `TRX1` by walking the
chunks. A file without `TRX1` takes its landscape from the hash of its bytes,
and version 3 is another file: the generator therefore writes a `TRX1` of
`{"v":1,"biome":…}` into such a file, with the landscape its version 2 bytes
had. The world beside the road is seeded by the file's hash as before, so a
version 3 file has its own scenery, the same in the game and at the referee.
The generator writes version 3 for every circuit since 30 December 2026, with
bits 0 to 6 since this ABI and bit 9 since 1 January 2027; `APEX_TRACK_VERSION=2` makes an old one.

## 9. Versioning

ABI 1 gains an additive setup export. LAPLOG v2 preserves the v1 input
layout. ABI 1.11 adds TRK1 v3 with feature bits, LAPLOG v3 and the live
controls, all additive: version 1 and 2 tracks and logs are read and driven
as before (`tools/golden-laps.mjs`). A change of kernel bytes changes the
event key (§7), keeping old and new standings separate even on the same road.
ABI 1.14 adds the `TYR1` chunk of a version 3 track and three calls for the
tyre of feature bit 3 (compound names, set pressure, a puncture), all additive.
ABI 1.15 adds feature bit 6 (the tyre's life) and `sim_tire_life`, additive: a
track without the bit drives and hashes as before.
ABI 1.16 adds feature bit 4 (the living road) and `sim_tire_texture`, additive
in the same way (`tools/golden-laps.mjs`, also with `--as-v3`).
ABI 1.17 adds feature bit 5 (the road that changes), `sim_road_*` and
`sim_tire_dirt`, additive in the same way.
