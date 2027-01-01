// Browser host for sim.wasm — the same canonical binary the referee replays
// (the deployed page names the exact kernel and its referee hash).

import { get } from "./loader.js";
import { carYear, useCar } from "./car-data.js";
import { FIELDS3, isSetup3 } from "./car-setup.js";

export const STATUS = { RUNNING: 0x1, LAP_COMPLETE: 0x2, OFF_TRACK: 0x4, LAP_INVALID: 0x8, LIMITS: 0x10, ERROR: 0x80000000 };
// Bits of the flags word of step(). DRS and BOOST are requests: the kernel
// decides whether the wing opens and whether there is energy left.
export const FLAG = { HANDBRAKE: 0x1, SHIFT_UP: 0x2, SHIFT_DOWN: 0x4, DRS: 0x8, BOOST: 0x10 };
export const COMPOUND = { SOFT: 0, MEDIUM: 1, HARD: 2 };
export const TICK_RATE = 400;
export const DT_MS = 2.5; // dyadic (2^1 + 2^-1) — accumulator subtraction is exact

export const COLLIDER_KIND = {
  TIRE_STACK: 0,
  ARMCO_RAIL: 1,
  CONCRETE_WALL: 2,
  TREE_TRUNK: 3,
  BOULDER: 4,
  FOAM_BOARD: 5,
  FLEX_BOLLARD: 6,
  BREAKABLE_POST: 7,
  FLOODLIGHT_MAST: 8,
  CAR: 9,
  MOVABLE: 10, // ABI 1.8: solid until hit hard, then a loose rigid body
  TERRAIN: 0xFFFF,
};

export const COLLIDER_MAT = {
  RUBBER: 0,
  STEEL: 1,
  CONCRETE: 2,
  WOOD: 3,
  ROCK: 4,
  FOAM: 5,
  PLASTIC: 6,
};

export const IMPACT_FLAG = {
  BROKEN: 0x1,
  DEFORMED: 0x2,
  WHEEL_OFF: 0x4,
  PART_OFF: 0x8,
  REMOTE: 0x10, // ABI 1.8: a loose object hit this one, not the car
};

export const PART_FLAG = {
  FRONT_WING_L: 1 << 0,
  FRONT_WING_R: 1 << 1,
  NOSE_CONE: 1 << 2,
  REAR_WING: 1 << 3,
  SIDEPOD_L: 1 << 4,
  SIDEPOD_R: 1 << 5,
  MIRROR_L: 1 << 6,
  MIRROR_R: 1 << 7,
  ENGINE_COVER: 1 << 8,
  DIFFUSER: 1 << 9,
  WHEEL_FR: 1 << 10,
  WHEEL_FL: 1 << 11,
  WHEEL_RR: 1 << 12,
  WHEEL_RL: 1 << 13,
};

const MAX_WORLD_COLLIDERS = 4096;
const WORLD_COLLIDER_STRIDE = 48;
const MAX_IMPACTS = 32;
const IMPACT_STRIDE = 56;
const MOVED_STRIDE = 48;
const MOVED_AWAKE = 0x1;
const MOVED_JUST = 0x2;

let cachedModule = null;

export class Sim {
  static async load() {
    if (!cachedModule) {
      const circuit = globalThis.apexCircuit;
      const resp = await get(circuit?.sim ?? "/api/sim/current");
      if (!resp.ok) throw new Error(`sim fetch failed: ${resp.status}`);
      Sim.build = circuit?.simHash ?? resp.headers.get("x-sim-hash") ?? "legacy";
      // Streaming compile overlaps download and compilation, but the engine
      // requires content-type application/wasm. Branch BEFORE touching the
      // body — a Response body is single-use.
      const mime = (resp.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
      cachedModule = mime === "application/wasm" && typeof WebAssembly.compileStreaming === "function"
        ? await WebAssembly.compileStreaming(resp)
        : await WebAssembly.compile(await resp.arrayBuffer());
    }
    return Sim.instantiate();
  }

  // Share compiled code with the replay worker, never live WASM memory.
  static get module() { return cachedModule; }

  static async instantiate(module = cachedModule) {
    const imports = {};
    for (const im of WebAssembly.Module.imports(module)) {
      if (im.kind !== "function") continue;
      (imports[im.module] ??= {})[im.name] = () => 0;
    }
    const instance = await WebAssembly.instantiate(module, imports);
    const sim = new Sim(instance.exports);
    if (sim.e.sim_abi_version() !== 1) throw new Error("sim ABI mismatch");
    return sim;
  }

  constructor(exports) {
    this.e = exports;
    // Two persistent snapshot buffers for state() — the app holds exactly a
    // prev/curr pair, so alternating between two reusable objects avoids
    // rebuilding the whole object graph 400×/s without ever aliasing the
    // caller's pair. Read-side copy only: wasm memory, stepping and logs are
    // untouched, so determinism/replay are unaffected.
    this._stateBufs = [Sim._blankState(), Sim._blankState()];
    this._stateFlip = 0;
    // Preallocated scratch pool for impacts() — zero per-tick allocations.
    this._impactPool = Array.from({ length: MAX_IMPACTS }, Sim._blankImpact);
    this._remotePool = Array.from({ length: MAX_IMPACTS }, Sim._blankImpact);
    this._impactOut = [];
    this._remoteOut = [];
    this._impactView = null;
    // movedObjects() pool: grows to the most objects ever loose in a session.
    this._movedPool = [];
    this._movedOut = [];
    this._movedOut.count = 0;
    this._movedView = null;
    this._trackPtr = 0;
    this._trackCap = 0;
    this._colliderPtr = 0;
    this._colliderCap = 0;
  }

  static _blankImpact() {
    return {
      worldPos: [0, 0, 0],
      localPos: [0, 0, 0],
      worldNormal: [0, 0, 0],
      approachSpeed: 0,
      impulse: 0,
      colliderId: 0,
      colliderKind: 0,
      material: 0,
      flags: 0,
    };
  }

  /** One reusable SimStateV1 snapshot object (field names/shapes are the
   *  public contract — keep in lockstep with state() below). */
  static _blankState() {
    const wheels = [];
    for (let w = 0; w < 4; w++) {
      wheels.push({ pos: [0, 0, 0], spin: 0, steer: 0, compression: 0, slipRatio: 0, slipAngle: 0 });
    }
    return {
      tick: 0,
      pos: [0, 0, 0],
      quat: [0, 0, 0, 0],
      linVel: [0, 0, 0],
      angVel: [0, 0, 0],
      wheels,
      speed: 0,
      lapProgress: 0,
      checkpoints: 0,
      lapTicks: 0,
    };
  }

  loadTrack(trackBytes, wet = false) {
    if (trackBytes.length > 0 && trackBytes.length > this._trackCap) {
      const ptr = this.e.sim_alloc(trackBytes.length);
      if (!ptr) throw new Error("track buffer alloc failed");
      this._trackPtr = ptr;
      this._trackCap = trackBytes.length;
    }
    if (trackBytes.length > 0) {
      new Uint8Array(this.e.memory.buffer, this._trackPtr, trackBytes.length).set(trackBytes);
    }
    if (this.e.sim_load_track(this._trackPtr, trackBytes.length) !== 0) throw new Error("track load failed");
    useCar(carYear(this.features())); // rivals, guide lap and driving help reckon with the car of this circuit
    if (wet && !this.e.sim_set_wetness) throw new Error("Wet sessions require the latest practice physics");
    this.wet = wet;
    this.wetness = Math.max(0, Math.min(1, Number(wet) || 0)); // the share the kernel was told
    this.e.sim_set_wetness?.(Number(wet));
    this.e.sim_reset();
  }

  reset() { this.e.sim_reset(); }

  /** Setup is a grid operation. Refuse to silently replay a different car. */
  setSetup(setup) {
    if (isSetup3(setup)) {
      // LAPLOG 3: twelve signed bytes, in the order of the log (CONTRACTS section 3).
      if (!this.e.sim_set_setup3) throw new Error("This setup needs the next physics kernel");
      this._setupPtr ||= this.e.sim_alloc(12);
      const bytes = new Int8Array(this.e.memory.buffer, this._setupPtr, 12);
      FIELDS3.forEach((k, i) => { bytes[i] = setup[k]; });
      bytes[11] = 0;
      if (!this.e.sim_set_setup3(this._setupPtr)) throw new Error("Setup unavailable outside the grid, or not on this circuit");
      return;
    }
    const { wing, bias, gearing } = setup;
    if (!this.e.sim_set_setup?.(wing, bias, gearing)) throw new Error("Setup unavailable outside the grid");
  }

  /** Feature bits of the loaded circuit (bit 0: live controls). 0 on older kernels and old circuits. */
  features() { return this.e.sim_features?.() ?? 0; }
  /** Torque of each front brake at full pressure in the last tick (N·m) on a circuit with the car bit or the
   *  tyre bit, else 0. The kernel reports it with the car bit only. With the tyre bit alone it is the fixed
   *  split of vehicle.c (2,250 and 1,630 N·m, one per cent of both per point of balance) times TYRE2_BRAKE:
   *  a pedal reference worked out for 2,250 N·m locks the front wheels there. */
  brakeFront() {
    const mapped = this.e.sim_brake_front?.() ?? 0;
    if (mapped > 0 || !(this.features() & 8)) return mapped;
    return 1.18 * (2250 + .01 * (2250 + 1630) * this.control(1));
  }
  /** Tyre of track version 3 (feature bit 3), 0 without it. Layer 0 inner, 1 middle, 2 outer zone of the tread,
   *  3 tread bulk, 4 carcass, 5 gas and rim, in deg C; pressure in bar (gauge). Outputs only. */
  tireLayer(wheel, layer) { return this.e.sim_tire_layer?.(wheel, layer) ?? 0; }
  tirePressure(wheel) { return this.e.sim_tire_pressure?.(wheel) ?? 0; }
  /** The pressure a tyre was set to at 70 deg C (bar): the circuit's minimum plus the steps of the setup. */
  tireSetPressure(wheel) { return this.e.sim_tire_set_pressure?.(wheel) ?? 0; }
  /** Which of the five dry compounds C1 (hardest) to C5 a slot (0 soft, 1 medium, 2 hard) is on this circuit:
   *  1..5, 0 without the tyre of track version 3. */
  compoundName(slot) { return this.e.sim_compound_name?.(slot >>> 0) ?? 0; }
  /** A puncture: the tyre loses `rate` of its air per second from now on (0.005 is a slow one, 0 stops it).
   *  A pit stop and a reset fit tight tyres. Not part of a lap log: never in a ranked lap. */
  tireLeak(wheel, rate) { return !!this.e.sim_tire_leak?.(wheel >>> 0, rate); }
  /** Where a live control stands now (CONTROL in car-setup.js), in steps from stock. */
  control(which) { return this.e.sim_control?.(which) ?? 0; }

  step(steer, throttle, brake, flags) {
    return this.e.sim_step(steer, throttle, brake, flags) >>> 0;
  }

  /** Copy SimStateV1 (200 bytes, CONTRACTS §1.2) out of wasm memory.
   *  Fills one of two persistent buffers in place, alternating per call —
   *  each returned object stays valid until the call after next. */
  state() {
    const buffer = this.e.memory.buffer, ptr = this.e.sim_state_ptr();
    if (this._view?.buffer !== buffer || this._view.byteOffset !== ptr) {
      this._view = new DataView(buffer, ptr, 200);
    }
    const dv = this._view;
    this._stateFlip ^= 1;
    return Sim.readFrame(dv, this._stateBufs[this._stateFlip]);
  }

  /** Decode a recorded snapshot without mutating a live WASM instance. */
  static readFrame(dv, s) {
    s.tick = dv.getUint32(0, true);
    const p = s.pos;
    p[0] = dv.getFloat32(4, true); p[1] = dv.getFloat32(8, true); p[2] = dv.getFloat32(12, true);
    const q = s.quat;
    q[0] = dv.getFloat32(16, true); q[1] = dv.getFloat32(20, true); q[2] = dv.getFloat32(24, true); q[3] = dv.getFloat32(28, true);
    // Chassis linear velocity (world frame, m/s). Read for the cosmetic
    // crash-deformation trigger only — never fed back into the sim, so
    // determinism/replay are untouched (CONTRACTS §1.2, offset 32).
    const v = s.linVel;
    v[0] = dv.getFloat32(32, true); v[1] = dv.getFloat32(36, true); v[2] = dv.getFloat32(40, true);
    if (s.angVel) {
      const av = s.angVel;
      av[0] = dv.getFloat32(44, true); av[1] = dv.getFloat32(48, true); av[2] = dv.getFloat32(52, true);
    }
    for (let w = 0; w < 4; w++) {
      const o = 56 + w * 32;
      const wh = s.wheels[w];
      const wp = wh.pos;
      wp[0] = dv.getFloat32(o, true); wp[1] = dv.getFloat32(o + 4, true); wp[2] = dv.getFloat32(o + 8, true);
      wh.spin = dv.getFloat32(o + 12, true);
      wh.steer = dv.getFloat32(o + 16, true);
      wh.compression = dv.getFloat32(o + 20, true);
      wh.slipRatio = dv.getFloat32(o + 24, true);
      wh.slipAngle = dv.getFloat32(o + 28, true);
    }
    s.speed = dv.getFloat32(184, true);
    s.lapProgress = dv.getFloat32(188, true);
    s.checkpoints = dv.getUint32(192, true);
    s.lapTicks = dv.getUint32(196, true);
    return s;
  }

  stateHash() {
    const lo = BigInt(this.e.sim_state_hash_lo() >>> 0);
    const hi = BigInt(this.e.sim_state_hash_hi() >>> 0);
    return (hi << 32n) | lo;
  }

  lapTimeTicks() { return this.e.sim_lap_time_ticks(); }

  /** Steering rack torque (Nm) — ABI 1.1 export; 0 on older binaries. */
  ffbTorque() { return this.e.sim_ffb_torque ? this.e.sim_ffb_torque() : 0; }

  /** Tire surface temperature °C (ABI 1.2 export; null on older binaries). */
  tireTemp(i) { return this.e.sim_tire_temp ? this.e.sim_tire_temp(i) : null; }

  // Wheel-level forces come from the last integrated contact, in newtons.
  // Absent channels on older kernels stay null instead of indicating no grip.
  tireLoad(i) { return this.e.sim_tire_load?.(i) ?? null; }
  // SIM_SURFACE_ROAD = 0, KERB = 1, GRASS = 2. Older modules may omit it.
  tireSurface(i) { return this.e.sim_tire_surface?.(i) ?? null; }
  // On a circuit with a surface map: the material under the tyre, bits 0-7 its number in materials.js, bits 8-15 the
  // kind of a kerb (surface-map.js, materialOf). 0 = bedded-in asphalt, also on every older circuit. Output only.
  tireMaterial(i) { return this.e.sim_tire_material?.(i) ?? 0; }
  // On a circuit with a living road (feature bit 4): how rough the ground under the tyre is to the hand, 1 = bedded-in
  // asphalt of middle age, 0 off the road, in the air and on every older circuit. For the fine channel of wheel, pad and
  // sound. Output only. Marbles under the tyre roughen it by up to a half (a choice: nobody has measured it in a hand).
  tireTexture(i) { const rough = this.e.sim_tire_texture?.(i) ?? 0; return rough > 0 ? rough * (1 + 0.5 * this.tireDirt(i, 0)) : 0; }
  // On a circuit whose road changes (feature bit 5, docs/DRIVING-NEXT.md §9): 0 marbles and stones under the tyre, 1 dust
  // and mud on it, 2 marbles on it, each 0..1; all 0 on every older circuit. Output only.
  tireDirt(i, which) { return this.e.sim_tire_dirt?.(i, which) ?? 0; }
  /** The grid of such a road: a row per centreline sample, 40 cells from right to left, each { rubber, loose, fine } as
   *  f32 (road-state.js). A view of the kernel's memory, good until its next call; null on older circuits. */
  roadState() {
    const rows = this.e.sim_road_state_rows?.() ?? 0;
    return rows ? new Float32Array(this.e.memory.buffer, this.e.sim_road_state_ptr(), rows * 120) : null;
  }
  roadHash() {
    return this.e.sim_road_hash_lo ? (BigInt(this.e.sim_road_hash_hi() >>> 0) << 32n) | BigInt(this.e.sim_road_hash_lo() >>> 0) : 0n;
  }
  /** A rival of a local race drove over `rows` rows from `row` on, its middle from `from` to `to` cm across the road. */
  roadPass(row, rows, from, to, work) { return this.e.sim_road_pass?.(row, rows, from, to, work) === 1; }
  tireCore(i) { return this.e.sim_tire_core?.(i) ?? null; }
  tireUtilization(i) { return this.e.sim_tire_utilization?.(i) ?? null; }
  tireGrip(i) { return this.e.sim_tire_grip?.(i) ?? null; }
  tireFx(i) { return this.e.sim_tire_fx?.(i) ?? null; }
  tireFy(i) { return this.e.sim_tire_fy?.(i) ?? null; }

  /** Crash-damage scalar (ABI 1.3 export; null on older binaries). Component
   *  0 = overall [0,1], 1 = steer loss [0,1], 2 = |front toe| rad,
   *  3 = |rear toe| rad. Output-only — this is the SAME deterministic value the
   *  referee recomputes from the input log, so it can drive cosmetics that must
   *  agree with the physics. Never fed back into the sim (determinism intact). */
  damage(component) { return this.e.sim_damage ? this.e.sim_damage(component) : null; }

  /** Engine speed in rpm (ABI 1.4 export; null on older binaries). Output-only
   *  and unhashed (DRIVETRAIN.md §4) — any divergence would surface in the
   *  chassis hash within ticks because gearing scales forces. */
  rpm() { return this.e.sim_rpm ? this.e.sim_rpm() : null; }

  /** Engaged gear: 0 = reverse, 1..8 (ABI 1.4 export; null on older binaries).
   *  Reports the OUTGOING gear during a shift in progress (DRIVETRAIN.md
   *  §6.5 item 10), so the HUD numeral flips at engagement, not request. */
  gear() { return this.e.sim_gear ? this.e.sim_gear() : null; }

  /** Stretches of this track where the wing may open:
   *  `[{ detectS, startS, endS, length }]` in metres from the line, going
   *  round past it when endS < startS. Empty on older binaries. */
  drsZones() {
    if (!this.e.sim_drs_zone_count) return [];
    const n = this.e.sim_drs_zone_count() >>> 0;
    if (n === 0) return [];
    const dv = new DataView(this.e.memory.buffer, this.e.sim_drs_zone_ptr(), n * 16);
    return Array.from({ length: n }, (_, i) => ({
      detectS: dv.getFloat32(i * 16, true),
      startS: dv.getFloat32(i * 16 + 4, true),
      endS: dv.getFloat32(i * 16 + 8, true),
      length: dv.getFloat32(i * 16 + 12, true),
    }));
  }

  /** How far the rear wing is open, 0..1 (0 on older binaries). */
  drsOpen() { return this.e.sim_drs_open ? this.e.sim_drs_open() : 0; }

  /** Charge of the hybrid battery, 0..1 (0 on older binaries). */
  energy() { return this.e.sim_energy ? this.e.sim_energy() : 0; }

  /** How hard the electric motor pushes right now, 0..1. */
  boost() { return this.e.sim_boost ? this.e.sim_boost() : 0; }

  /** Tyre compound for the session: 0 soft, 1 medium, 2 hard. Ranked laps are
   *  replayed on medium; pitRepair() fits a new set of the chosen one. */
  setCompound(c) { this.e.sim_set_compound?.(c >>> 0); }

  /** Tyre wear for the session: false or 0 = none (ranked laps), true or 1 =
   *  real, above 1 = faster. On a circuit with the tyre-life bit (64) this is the one factor of tyre life:
   *  1 is real and what a loaded circuit starts with, so what ranked laps use there; up to 6 in a short race
   *  (tyre-life.js). It is part of the state hash. */
  setWear(on) { this.e.sim_set_wear?.(Number(on)); }
  /** What a stint has done to tyre 0..3 on a circuit with the tyre-life bit, 0 without it. `which` 0..2: share of
   *  the tread worn off the inner, middle and outer zone; 3..5 graining and 6..8 blistering of those zones (0..1);
   *  9 graining and 10 blistering of the tyre; 11 depth of the flat spot (mm); 12 damage to the carcass (1 = it has
   *  come apart); 13 share of the grip that graining and blistering hold back; 14 grip left by the tread that is
   *  left; 15 the life factor of the session; 16 tread worn off (mm). Outputs only. */
  tireLife(wheel, which) { return this.e.sim_tire_life?.(wheel >>> 0, which >>> 0) ?? 0; }
  tireGraining(wheel) { return this.tireLife(wheel, 9); }
  tireBlistering(wheel) { return this.tireLife(wheel, 10); }

  /** Wear of tyre 0..3 (FR FL RR RL), 0 = new, 1 = worn out. */
  tireWear(i) { return this.e.sim_tire_wear ? this.e.sim_tire_wear(i) : 0; }

  /** Flat spot on tyre 0..3 from a long lock-up, 0..1. */
  tireFlat(i) { return this.e.sim_tire_flat ? this.e.sim_tire_flat(i) : 0; }

  /** Brake rotor temperature in deg C (25 if unavailable). */
  brakeTemp(i) { return this.e.sim_brake_temp?.(i) ?? 25; }

  /** Hydraulic brake line pressure, 0..1. */
  brakePressure() { return this.e.sim_brake_pressure?.() ?? 0; }

  /** Wheel angular speed in rad/s. */
  wheelOmega(i) { return this.e.sim_wheel_omega?.(i) ?? 0; }

  /** 1 if wheel is in road contact, else 0. */
  wheelContact(i) { return this.e.sim_wheel_contact?.(i) ?? 0; }

  /** Cumulative energy harvested this lap in Joules. */
  harvested() { return this.e.sim_harvested?.() ?? 0; }

  /** Track limits of this lap: how many excursions, the longest one, and the
   *  one under way (0 while a wheel is on the track). STATUS.LIMITS tells
   *  whether the lap still counts. */
  limits(out = {}) {
    const f = this.e.sim_limits;
    out.count = f ? f(0) >>> 0 : 0;
    out.longestMs = f ? (f(1) >>> 0) * DT_MS : 0;
    out.currentMs = f ? (f(2) >>> 0) * DT_MS : 0;
    return out;
  }

  /** Register collidable / destructible world objects (ABI 1.6; no-op on
   *  older binaries). Packs 48-byte SimWorldCollider records into a reusable
   *  WASM heap buffer and calls sim_register_colliders. */
  registerColliders(list) {
    if (!this.e.sim_register_colliders) return 0;
    if (!list || list.length === 0) return this.e.sim_register_colliders(0, 0);
    const count = Math.min(list.length, MAX_WORLD_COLLIDERS);
    if (!this._colliderPtr) {
      this._colliderPtr = this.e.sim_alloc(MAX_WORLD_COLLIDERS * WORLD_COLLIDER_STRIDE);
      if (!this._colliderPtr) throw new Error("collider buffer alloc failed");
      this._colliderCap = MAX_WORLD_COLLIDERS;
    }
    const dv = new DataView(this.e.memory.buffer, this._colliderPtr, count * WORLD_COLLIDER_STRIDE);
    for (let i = 0; i < count; i++) {
      const c = list[i];
      const o = i * WORLD_COLLIDER_STRIDE;
      const pos = c.pos;
      const half = c.half;
      dv.setUint32(o + 0, (c.id ?? i) >>> 0, true);
      dv.setUint16(o + 4, (c.kind ?? 0) & 0xFFFF, true);
      dv.setUint16(o + 6, (c.material ?? 0) & 0xFFFF, true);
      dv.setFloat32(o + 8, pos[0], true);
      dv.setFloat32(o + 12, pos[1], true);
      dv.setFloat32(o + 16, pos[2], true);
      dv.setFloat32(o + 20, c.yaw ?? 0, true);
      dv.setFloat32(o + 24, half[0], true);
      dv.setFloat32(o + 28, half[1], true);
      dv.setFloat32(o + 32, half[2], true);
      dv.setFloat32(o + 36, c.mass ?? 0, true);
      dv.setFloat32(o + 40, c.break_speed ?? c.breakSpeed ?? 0, true);
      dv.setFloat32(o + 44, c.deform_max ?? c.deformMax ?? 0, true);
    }
    return this.e.sim_register_colliders(this._colliderPtr, count);
  }

  /** What the car hit during the most recent step() (ABI 1.6; [] on older
   *  binaries). Reuses preallocated objects — zero per-tick allocations. */
  impacts() { return this._readImpacts(this._impactOut, this._impactPool, 0); }

  /** What loose objects knocked over during the most recent step() (ABI 1.8):
   *  same records, but the car was not involved, so localPos means nothing and
   *  approachSpeed is the object's. Kept apart so that nobody mistakes a
   *  toppling sign for a hit on the car. */
  secondaryImpacts() { return this._readImpacts(this._remoteOut, this._remotePool, IMPACT_FLAG.REMOTE); }

  _readImpacts(out, pool, remote) {
    out.length = 0;
    if (!this.e.sim_impact_count || !this.e.sim_impact_ptr) return out;
    const n = Math.min(this.e.sim_impact_count() >>> 0, MAX_IMPACTS);
    if (n === 0) return out;
    const buffer = this.e.memory.buffer;
    const ptr = this.e.sim_impact_ptr();
    if (this._impactView?.buffer !== buffer || this._impactView.byteOffset !== ptr) {
      this._impactView = new DataView(buffer, ptr, MAX_IMPACTS * IMPACT_STRIDE);
    }
    const dv = this._impactView;
    for (let i = 0; i < n; i++) {
      const o = i * IMPACT_STRIDE;
      const flags = dv.getUint32(o + 52, true);
      if ((flags & IMPACT_FLAG.REMOTE) !== remote) continue;
      const ev = pool[out.length];
      const wp = ev.worldPos;
      wp[0] = dv.getFloat32(o + 0, true);
      wp[1] = dv.getFloat32(o + 4, true);
      wp[2] = dv.getFloat32(o + 8, true);
      const lp = ev.localPos;
      lp[0] = dv.getFloat32(o + 12, true);
      lp[1] = dv.getFloat32(o + 16, true);
      lp[2] = dv.getFloat32(o + 20, true);
      const wn = ev.worldNormal;
      wn[0] = dv.getFloat32(o + 24, true);
      wn[1] = dv.getFloat32(o + 28, true);
      wn[2] = dv.getFloat32(o + 32, true);
      ev.approachSpeed = dv.getFloat32(o + 36, true);
      ev.impulse = dv.getFloat32(o + 40, true);
      ev.colliderId = dv.getUint32(o + 44, true);
      ev.colliderKind = dv.getUint16(o + 48, true);
      ev.material = dv.getUint16(o + 50, true);
      ev.flags = flags;
      out.push(ev);
    }
    return out;
  }

  /** Every MOVABLE collider that has left its place since the last reset
   *  (ABI 1.8; empty on older binaries): `{ id, awake, justMoved, pos, quat,
   *  vel }`, `pos` = world centre of its box, `quat` = [x, y, z, w]. The array
   *  and its objects are reused by the next call; `.count` equals `.length`. */
  movedObjects() {
    const out = this._movedOut;
    const n = this.e.sim_moved_count && this.e.sim_moved_ptr
      ? Math.min(this.e.sim_moved_count() >>> 0, MAX_WORLD_COLLIDERS)
      : 0;
    out.length = n;
    out.count = n;
    if (n === 0) return out;
    const buffer = this.e.memory.buffer;
    const ptr = this.e.sim_moved_ptr();
    if (this._movedView?.buffer !== buffer || this._movedView.byteOffset !== ptr) {
      this._movedView = new DataView(buffer, ptr, MAX_WORLD_COLLIDERS * MOVED_STRIDE);
    }
    const dv = this._movedView;
    const pool = this._movedPool;
    while (pool.length < n) {
      pool.push({ id: 0, awake: false, justMoved: false, pos: [0, 0, 0], quat: [0, 0, 0, 1], vel: [0, 0, 0] });
    }
    for (let i = 0; i < n; i++) {
      const o = i * MOVED_STRIDE;
      const m = pool[i];
      const flags = dv.getUint32(o + 4, true);
      m.id = dv.getUint32(o, true);
      m.awake = (flags & MOVED_AWAKE) !== 0;
      m.justMoved = (flags & MOVED_JUST) !== 0;
      for (let k = 0; k < 3; k++) {
        m.pos[k] = dv.getFloat32(o + 8 + 4 * k, true);
        m.vel[k] = dv.getFloat32(o + 36 + 4 * k, true);
      }
      for (let k = 0; k < 4; k++) m.quat[k] = dv.getFloat32(o + 20 + 4 * k, true);
      out[i] = m;
    }
    return out;
  }

  /** Per-zone structural damage [0..1] for zone 0..9 (ABI 1.6; 0 on legacy). */
  zoneDamage(z) { return this.e.sim_zone_damage ? this.e.sim_zone_damage(z) : 0; }

  /** Detached bodywork & sheared wheel bitmask (ABI 1.6; 0 on legacy). */
  partFlags() { return this.e.sim_part_flags ? (this.e.sim_part_flags() >>> 0) : 0; }

  /** Per-wheel mechanical damage [0..1] for wheel 0..3 (FR FL RR RL). */
  wheelDamage(w) { return this.e.sim_wheel_damage ? this.e.sim_wheel_damage(w) : 0; }

  /** Per-wheel bent toe angle in radians (signed, ABI 1.6; 0 on legacy). */
  wheelToe(w) { return this.e.sim_wheel_toe ? this.e.sim_wheel_toe(w) : 0; }

  /** Per-wheel bent camber angle in radians (signed, ABI 1.6; 0 on legacy). */
  wheelCamber(w) { return this.e.sim_wheel_camber ? this.e.sim_wheel_camber(w) : 0; }

  /** Engine/radiator damage [0..1] (ABI 1.6; 0 on legacy). */
  engineDamage() { return this.e.sim_engine_damage ? this.e.sim_engine_damage() : 0; }

  /** Per-tick metal-on-asphalt scrape intensity [0..1] (ABI 1.6; 0 on legacy). */
  scrapeIntensity() { return this.e.sim_scrape_intensity ? this.e.sim_scrape_intensity() : 0; }

  /** Returns 1 if registered collider `id` is currently broken, else 0. */
  colliderBroken(id) { return this.e.sim_collider_broken ? (this.e.sim_collider_broken(id >>> 0) >>> 0) : 0; }

  /** ABI 1.7 (AI Race Mode): spawn cleanly in any standing grid slot. */
  setGridPose(x, y, z, yaw) {
    if (this.e.sim_set_grid_pose) this.e.sim_set_grid_pose(x, y, z, yaw);
    else this.reset();
  }

  /** Borrowed x, y, z, yaw until the next preview. Only the local AI race uses this. */
  rejoinPose(opposite) {
    if (!this.e.sim_rejoin_pose) return null;
    const p = this.e.sim_rejoin_pose(+opposite);
    return p ? new Float32Array(this.e.memory.buffer, p, 4) : null;
  }

  /** null means the older kernel lacks this operation. */
  rejoin(opposite) {
    return this.e.sim_rejoin ? this.e.sim_rejoin(+opposite) === 1 : null;
  }

  /** ABI 1.7 (AI Race Mode): apply 3D Box3D car-to-car impulse + tuned wheel-to-wheel damage. */
  applyCarContact(wx, wy, wz, nx, ny, nz, approachSpeed, impulseMag, otherId = 0) {
    if (this.e.sim_apply_car_contact) {
      this.e.sim_apply_car_contact(wx, wy, wz, nx, ny, nz, approachSpeed, impulseMag, otherId >>> 0);
    }
  }

  /** ABI 1.7 (AI Race Mode): slipstream drag [0.80..1.0] & dirty-air front downforce [0.82..1.0]. */
  setDraftFactor(dragScale = 1.0, frontAeroScale = 1.0) {
    if (this.e.sim_set_draft_factor) this.e.sim_set_draft_factor(dragScale, frontAeroScale);
  }

  /** ABI 1.7 (Pit Stop): repair all chassis/wheel/aero damage & fit fresh warm 85 C slicks. */
  pitRepair() {
    if (this.e.sim_pit_repair) this.e.sim_pit_repair();
  }

  /** ABI 1.7 (Pit Lane): treat pit-lane apron as paved asphalt (no grass drag). */
  setPitSurface(onPitAsphalt) {
    if (this.e.sim_set_pit_surface) this.e.sim_set_pit_surface(onPitAsphalt ? 1 : 0);
  }
}

const SPACING = 2.5; // metres between two centre line samples

/** Says in plain words why a lap does not count, and warns before it is lost.
 *  It only reads the kernel. Call reset() with every new start and step() after
 *  every sim.step(). An event comes back once; the fields hold what a chip or a
 *  label shows. No allocation per step. */
export class LapWatch {
  constructor(track) {
    this.track = track;
    this._limits = {};
    this._event = { cause: "", sector: 0, text: "" };
    this.reset();
  }

  reset() {
    this.offTrack = false;  // after 0.3 s beyond the road edge, until 0.5 s after the return
    this.wrongWay = false;
    this.hint = "";         // what to do now, while offTrack
    this.lost = null;       // { cause, sector, text } once the lap does not count or is not ranked
    this._mask = 0;
    this._count = 0;
    this._near = 0;
    this._out = this._in = this._against = this._along = 0;
  }

  /** `sim` after its step, the status it returned and sim.state(). Returns null or
   *  { cause, sector, text }, valid until the next event. Causes: "gate", "order"
   *  (the lap is void), "limits" (not ranked), "warning", "wrong_way". */
  step(sim, status, state) {
    const { track } = this, last = this._mask, mask = state.checkpoints;
    const station = state.lapProgress * track.S;
    this._mask = mask;
    if (!(status & (STATUS.LAP_INVALID | STATUS.LIMITS))) this.lost = null; // a new lap has begun
    let event = null;

    if (status & STATUS.OFF_TRACK) { this._out++; this._in = 0; } else { this._in++; if (this._in >= 200) this._out = 0; }
    this.offTrack = this._out > 120;
    let near = 0;
    if (this.offTrack) {
      const gates = track.checkpoints;
      for (let i = 0; i < gates.length && !near; i++) {
        if (!(mask & (1 << i)) && gates[i] > station) near = (gates[i] - station) * SPACING < 150 ? i + 2 : -1;
      }
    }
    if (near !== this._near) {
      this._near = near;
      this.hint = near > 0 ? `Get back on the track before the Sector ${near} line.` : "";
    }

    const tangent = track.tangent[Math.floor(station) % track.S], velocity = state.linVel;
    const along = (velocity[0] * tangent[0] + velocity[2] * tangent[2]) / Math.max(.1, state.speed);
    if (state.speed > 5 && along < -.3) { this._against++; this._along = 0; }
    else if (along > 0 && ++this._along >= 120) this._against = 0;
    const wrong = this._against > 480;
    if (wrong && !this.wrongWay) event = this._say("wrong_way", 0, "Wrong way. Turn around.");
    this.wrongWay = wrong;

    const { count } = sim.limits(this._limits);
    if (count > this._count && !(status & STATUS.LIMITS)) {
      event = this._say("warning", 0, `All four wheels off the track: ${count} of 2 allowed.`);
    }
    this._count = count;
    if (status & STATUS.LIMITS && !this.lost) {
      event = this._lose("limits", 0, count > 2
        ? "Lap not ranked: off the track three times."
        : "Lap not ranked: off the track for more than a second.");
    }

    if (status & STATUS.LAP_INVALID && this.lost?.cause !== "gate" && this.lost?.cause !== "order") {
      const gained = mask & ~last;
      let missed = 0;
      if (gained || mask < last) {
        while ((mask < last ? last : mask) & (1 << missed)) missed++;
        event = this._lose("order", missed + 2, `Lap not counted: you missed the Sector ${missed + 2} line.`);
      } else {
        track.checkpoints.forEach((cp, i) => {
          if (Math.abs(cp - station) < Math.abs(track.checkpoints[missed] - station)) missed = i;
        });
        event = this._lose("gate", missed + 2, `Lap not counted: you were off the track at the Sector ${missed + 2} line.`);
      }
    }
    return event;
  }

  _say(cause, sector, text) {
    const e = this._event;
    e.cause = cause; e.sector = sector; e.text = text;
    return e;
  }

  _lose(cause, sector, text) {
    this.lost = { cause, sector, text };
    return this.lost;
  }
}
