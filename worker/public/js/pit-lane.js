// Realistic simulator-style Pit Lane Controller:
//   - Projects car into pitLane coordinates (along, zOff) at 400 Hz
//   - Auto-engages 80 km/h (22.22 m/s) Pit Speed Limiter at Pit In gantry (+ manual 'K' toggle)
//   - Guides driver into Box #27 (APEX), runs timed tyre and structural repair service,
//     triggers pneumatic wheel-gun audio + animated pit crew lollipop, and auto-releases at Pit Out!
//   - Strictly preserves bit-exact Time Trial determinism (sim_pit_repair / sim_set_pit_surface
//     are ONLY called when serviceEnabled is true, i.e., AI Race or Practice!).

import { TEAM_LIVERIES, DEFAULT_TEAM_ID } from "./liveries.js";
import { onPitApproach } from "./pit-route.js";

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/** Whose garage is behind which box, as ids of teams in the order of `boxes`: the house team at the box of the player, the others in turn. */
export function boxTeams(boxes) {
  const others = TEAM_LIVERIES.filter((t) => t.id !== DEFAULT_TEAM_ID); let n = 0;
  return boxes.map((b) => (b.isPlayer ? DEFAULT_TEAM_ID : others[n++ % others.length].id));
}

export const PIT_WING_SWAP_SEC = 2.4;
export const PIT_SERVICE_DURATION_SEC = 5.6;
const PIT_TIRE_BASE_MAX_SEC = 2.75;
export const GOOD_STOP_SEC = 2.45;
const LANE_GAP_M = 6.4; // middle to middle, behind a car that stands in the lane
const RIVAL_PIT_BRAKE = 9.5; // m/s² in AIRaceManager's normal approach to the box
const FOLLOW_RESPONSE = 0.25; // seconds of allowance for the limiter to build brake pressure

// Match the single-precision damage returned by the simulation at the boundary.
const FRONT_REPAIR_THRESHOLD = Math.fround(0.12);
const BODY_REPAIR_THRESHOLD = Math.fround(0.08);

// vehicle_pit_service clears all damage. Every service includes any
// necessary repair. Minor knocks fit in the tyre window. Use the same
// assessment for the crew, predicted loss and radio confirmation.
export function pitRepairs(out, sim, fallback = null) {
  const total = sim?.damage?.(0);
  const damage = Number.isFinite(total) ? total : (Number.isFinite(fallback?.damage) ? fallback.damage : 0);
  const parts = sim?.partFlags?.() ?? fallback?.partFlags ?? 0;
  const front = Math.max(sim?.zoneDamage?.(0) ?? 0, sim?.zoneDamage?.(1) ?? 0, sim?.zoneDamage?.(2) ?? 0);
  out.wingSwapActive = front >= FRONT_REPAIR_THRESHOLD || (parts & 7) !== 0;
  out.repairSec = 0;
  if (out.wingSwapActive || damage >= BODY_REPAIR_THRESHOLD || parts !== 0) {
    const extra = clamp(Math.max((damage - 0.08) / 0.65, parts !== 0 ? 0.35 : 0) * 0.45, 0, 0.45);
    out.repairSec = Math.round((PIT_WING_SWAP_SEC + extra) * 100) / 100;
  }
  return out;
}

// Realistic ±0.10 s pneumatic wheel-gun corner staggers [FL, FR, RL, RR] (seconds)
const CORNER_STAGGER_S = Object.freeze([-0.09, 0.06, -0.04, 0.10]);

// Module-level zero-GC scratch objects for standalone computePitLossAndRejoin()
const _modAhead = { code: "", gapSec: 0 };
const _modBehind = { code: "", gapSec: 0 };
const _modRejoin = {
  pitLossSec: 0,
  rejoinTotalDist: 0,
  rejoinS: 0,
  rejoinPos: 1,
  aheadRival: null,
  behindRival: null,
};

function measurePitLaneLength(pitLane) {
  const wps = pitLane?.waypoints;
  if (Array.isArray(wps) && wps.length >= 2) {
    let total = 0;
    for (let i = 1; i < wps.length; i++) {
      const a = wps[i - 1];
      const b = wps[i];
      total += Math.hypot(b[0] - a[0], b[2] - a[2]);
    }
    if (total > 20) return total;
  }
  if (Number.isFinite(pitLane?.pitL) && pitLane.pitL > 10) {
    return pitLane.pitL + 68;
  }
  return 130;
}

function normalizeCompound(c) {
  const s = typeof c === "string" ? c.toUpperCase() : "";
  return (s === "S" || s === "M" || s === "H") ? s : "M";
}

// Integrate the unregulated approach to a speed line. A short approach
// may only accommodate the speed change, a longer one also has a cruise
// section. Count braking or recovery outside the merge only once.
function approachSaving(route, speed, straight, cap, accel) {
  if (!route || !route.distance || straight <= speed || route.name === "bend") return 0;
  const metres = route.distance;
  const tip = Math.min(straight, cap, Math.sqrt(speed * speed + 2 * accel * metres));
  if (tip <= speed) return 0;
  const changing = (tip * tip - speed * speed) / (2 * accel);
  const passage = (tip - speed) / accel + (metres - changing) / tip;
  const outside = ((straight - speed) ** 2 - (straight - tip) ** 2) / (2 * accel * straight);
  return metres / speed - passage + outside;
}

function evalPitLossAndRejoin(
  playerTotalDist,
  trackLen,
  avgSpeedMps,
  rivalSnapshots,
  estStopSec,
  pitLenM,
  pitLane,
  out,
  aheadBuf,
  behindBuf,
  projectedLossSec,
) {
  const pDist = Number.isFinite(playerTotalDist) ? playerTotalDist : 0;
  const tLen = Number.isFinite(trackLen) && trackLen > 50 ? trackLen : 3000;
  const vTrack = clamp(Number.isFinite(avgSpeedMps) && avgSpeedMps > 5 ? avgSpeedMps : 48, 12, 95);
  const stopSec = Number.isFinite(estStopSec) ? Math.max(0, estStopSec) : 2.8;
  const pitSpeedMps = pitLane?.speedLimitMps;
  const pSpeed = clamp(Number.isFinite(pitSpeedMps) && pitSpeedMps > 5 ? pitSpeedMps : (80 / 3.6), 10, 40);
  const pLen = Number.isFinite(pitLenM) && pitLenM > 20 ? pitLenM : 130;

  // Kinematic pit-lane time loss vs. staying on the racing straight
  const vStraight = Math.max(vTrack, Math.min(72, vTrack * 1.18));
  const dv = Math.max(0, vStraight - pSpeed);
  const crawlLoss = pLen * Math.max(0, (1 / pSpeed) - (1 / vStraight));
  const entryDecelLoss = (0.5 * dv * dv) / (12.0 * vStraight);
  const boxStopLaunchLoss = (0.5 * pSpeed / 10.0) + (0.5 * pSpeed / 8.5);
  const exitAccelLoss = (0.5 * dv * dv) / (7.5 * vStraight);
  const saving = approachSaving(pitLane?.entry, pSpeed, vStraight, 30, 12) +
    approachSaving(pitLane?.exit, pSpeed, vStraight, 32, 7.5);
  const pitLossSec = projectedLossSec ?? Math.max(stopSec,
    crawlLoss + entryDecelLoss + boxStopLaunchLoss + exitAccelLoss + stopSec - saving);

  const rejoinTotalDist = pDist - pitLossSec * vTrack;
  const rejoinS = ((rejoinTotalDist % tLen) + tLen) % tLen;

  let aheadCount = 0;
  let bestAheadDelta = Infinity;
  let bestAheadCode = "";
  let bestBehindDelta = Infinity;
  let bestBehindCode = "";

  if (rivalSnapshots && rivalSnapshots.length) {
    for (let i = 0; i < rivalSnapshots.length; i++) {
      const r = rivalSnapshots[i];
      if (!r || r.isPlayer || r.retired) continue;
      // Count positions using race distance, as in getStandings. A car
      // in its box still counts and a finisher stops at its timing line.
      const distance = r.finished && Number.isFinite(r.lapsDone) ? r.lapsDone * tLen : r.totalDist;
      if (!Number.isFinite(distance)) continue;
      const lead = distance - rejoinTotalDist;
      if (lead > 0) aheadCount++;

      // Track traffic is physical. A lapped car can be right alongside.
      if (r.finished || r.inPit || (r.pitPhase && r.pitPhase !== "track")) continue;
      const offset = lead - tLen * Math.round(lead / tLen);
      const code = r.code || r.profile?.code || r.id || "AI";
      if (offset >= 0 && offset < bestAheadDelta) {
        bestAheadDelta = offset;
        bestAheadCode = code;
      } else if (offset < 0 && -offset < bestBehindDelta) {
        bestBehindDelta = -offset;
        bestBehindCode = code;
      }
    }
  }

  out.pitLossSec = pitLossSec;
  out.rejoinTotalDist = rejoinTotalDist;
  out.rejoinS = rejoinS;
  out.rejoinPos = 1 + aheadCount;
  if (bestAheadDelta < Infinity) {
    aheadBuf.code = bestAheadCode;
    aheadBuf.gapSec = bestAheadDelta / vTrack;
    out.aheadRival = aheadBuf;
  } else {
    out.aheadRival = null;
  }
  if (bestBehindDelta < Infinity) {
    behindBuf.code = bestBehindCode;
    behindBuf.gapSec = bestBehindDelta / vTrack;
    out.behindRival = behindBuf;
  } else {
    out.behindRival = null;
  }
  return out;
}

/**
 * Zero-allocation pit-loss & track rejoin position predictor.
 * Reuses a module scratch result object; read properties before the next call.
 */
export function computePitLossAndRejoin(
  playerTotalDist,
  trackLen,
  avgSpeedMps,
  rivalSnapshots,
  estStopSec = 2.8,
  pitLane = null,
) {
  const pitLenM = measurePitLaneLength(pitLane);
  return evalPitLossAndRejoin(
    playerTotalDist,
    trackLen,
    avgSpeedMps,
    rivalSnapshots,
    estStopSec,
    pitLenM,
    pitLane,
    _modRejoin,
    _modAhead,
    _modBehind,
  );
}

const VISIT_STATE = [
  "state", "manualLimiterOn", "autoLimiter", "wingSwapActive", "repairSec", "serviceCompound",
  "onPitAsphalt", "inPitZone", "along", "zOff", "distToBox", "serviceDuration", "serviceRemaining",
  "serviceProgress", "stopPrecisionGrade", "servicedThisVisit", "speedingWarn", "speedingPenaltyCount",
  "unsafeReleaseHold", "unsafeHoldElapsed", "boxRequested", "pitVisits", "lastSurfaceSent",
  "penaltySec", "penaltyLeft", "penaltyWork", "_penaltyDone", "_passing",
  "_aheadGapM", "_aheadSpeed", "_localPitBrake", "_lastStateEmitted", "_prevInPitZone", "_prevAlong", "_speedingCheckedThisVisit",
];

export class PitLaneManager {
  constructor(pitLane, {
    serviceEnabled = false,
    nextCompound = "M",
    manualLimiter = false,
    onServiceStart = null,
    onServiceComplete = null,
    onPitStateChange = null,
    onPitSpeeding = null,
    onLaneEntry = null,      // () over the line where the limit begins
    onLanePassed = null,     // () out of the limit again without having stopped at the box
    penaltyAtBox = null,     // () => { sec, work }: how long he stands before the work, and whether there is any
    onPenaltyServed = null,  // ({ sec, work })
  } = {}) {
    Object.assign(this, { onLaneEntry, onLanePassed, penaltyAtBox, onPenaltyServed });
    this.pitLane = pitLane || null;
    this._pitLenM = measurePitLaneLength(this.pitLane);
    this.serviceEnabled = Boolean(serviceEnabled);
    // Pre-stop configurable strategy flags (preserved across reset())
    this.nextCompound = normalizeCompound(nextCompound);
    this.manualLimiter = Boolean(manualLimiter);
    this.onServiceStart = onServiceStart;
    this.onServiceComplete = onServiceComplete;
    this.onPitStateChange = onPitStateChange;
    this.onPitSpeeding = onPitSpeeding;

    // Preallocated 400 Hz hot-path scratch buffers (zero per-tick heap allocations)
    this.cornerProg = [0, 0, 0, 0]; // [fl, fr, rl, rr], each 0..1
    this._cornerStart = [0, 0, 0, 0];
    this._cornerDur = [1, 1, 1, 1];
    this._rejoinAhead = { code: "", gapSec: 0 };
    this._rejoinBehind = { code: "", gapSec: 0 };
    this._rejoinOut = {
      pitLossSec: 0,
      rejoinTotalDist: 0,
      rejoinS: 0,
      rejoinPos: 1,
      aheadRival: null,
      behindRival: null,
    };
    this._proj = { along: 0, zOff: -999, inPitZone: false, onPitAsphalt: false, approaching: false };
    this._snap = {
      state: "track",
      inPitZone: false,
      onPitAsphalt: false,
      limiterActive: false,
      speedLimitKmh: this.pitLane?.speedLimitKmh ?? 80,
      speedingWarn: false,
      speedingPenaltyCount: 0,
      along: 0,
      zOff: -999,
      boxDeltaAlong: 0,
      boxDeltaZ: 0,
      distToBox: Infinity,
      distToLimitIn: 0,
      serviceDuration: PIT_TIRE_BASE_MAX_SEC,
      serviceRemaining: 0,
      serviceElapsed: 0,
      stoppedSeconds: 0,
      serviceProgress: 0,
      stopPrecisionGrade: "",
      unsafeReleaseHold: false,
      unsafeHoldText: "",
      boxRequested: false,
      serviceEnabled: this.serviceEnabled,
      pitVisits: 0,
      sideOut: this.pitLane?.sideOut ?? 1,
      nextCompound: this.nextCompound,
      repairSec: 0,
      wingSwapActive: false,
      manualLimiter: this.manualLimiter,
      manualLimiterOn: false,
      cornerProg: this.cornerProg,
    };

    this.reset();
  }

  setServiceEnabled(enabled) {
    this.serviceEnabled = Boolean(enabled);
  }

  setNextCompound(compound) {
    if (this.state === "servicing") return this.nextCompound;
    this.nextCompound = normalizeCompound(compound);
    return this.nextCompound;
  }

  setManualLimiterMode(enabled) {
    this.manualLimiter = Boolean(enabled);
    if (this.manualLimiter) this.autoLimiter = false;
    return this.manualLimiter;
  }

  setManualLimiterOn(on) {
    this.manualLimiterOn = Boolean(on);
    return this.manualLimiterOn;
  }

  /** Zero-GC pit-loss & rejoin predictor bound to this circuit's pit-lane geometry. */
  computePitLossAndRejoin(playerTotalDist, trackLen, avgSpeedMps, rivalSnapshots, estStopSec = GOOD_STOP_SEC, projectedLossSec) {
    return evalPitLossAndRejoin(
      playerTotalDist,
      trackLen,
      avgSpeedMps,
      rivalSnapshots,
      estStopSec,
      this._pitLenM,
      this.pitLane,
      this._rejoinOut,
      this._rejoinAhead,
      this._rejoinBehind,
      projectedLossSec,
    );
  }

  /** Pre-allocated 4-corner wheel-service progress array [fl, fr, rl, rr] in [0..1]. */
  getCornerProgress() {
    return this.cornerProg;
  }

  cornerSeconds(k) { return this._cornerDur[k]; }

  setBoxRequested(requested = true) {
    if (this.state === "servicing") return this.boxRequested;
    this.boxRequested = Boolean(requested);
    return this.boxRequested;
  }

  toggleBoxRequest() {
    return this.setBoxRequested(!this.boxRequested);
  }

  reset() {
    this.state = "track"; // "track" | "approaching" | "in_pit_lane" | "in_box" | "servicing" | "released"
    this.manualLimiterOn = false;
    this.autoLimiter = false;
    this.wingSwapActive = false;
    this.repairSec = 0;
    this.serviceCompound = null;
    this.onPitAsphalt = false;
    this.inPitZone = false;
    this.along = 0;
    this.zOff = -999;
    this.distToBox = Infinity;
    this.serviceDuration = PIT_TIRE_BASE_MAX_SEC;
    this.serviceRemaining = 0;
    this.serviceProgress = 0;
    this.cornerProg[0] = this.cornerProg[1] = this.cornerProg[2] = this.cornerProg[3] = 0;
    this.stopPrecisionGrade = "";
    this.servicedThisVisit = false;
    this.speedingWarn = false;
    this.speedingPenaltyCount = 0;
    this.unsafeReleaseHold = false;
    this.unsafeHoldElapsed = 0;
    this.boxRequested = false;
    this.pitVisits = 0;
    this.lastSurfaceSent = -1;
    this.setCarAhead(null);
    this._lastStateEmitted = "track";
    this._prevInPitZone = false;
    this._prevAlong = -Infinity;
    this._speedingCheckedThisVisit = false;
    this._noPenalty();
    this._passing = false;
  }

  _noPenalty() {
    this.penaltySec = this.penaltyLeft = 0;
    this.penaltyWork = true;
    this._penaltyDone = false;
  }

  // Copy only visit state. Geometry, callbacks and all scratch storage
  // belong to the receiving car. Used when reconciling a predicted race.
  copyVisit(src) {
    for (const key of VISIT_STATE) this[key] = src[key];
    for (let i = 0; i < 4; ++i) {
      this.cornerProg[i] = src.cornerProg[i];
      this._cornerStart[i] = src._cornerStart[i];
      this._cornerDur[i] = src._cornerDur[i];
    }
  }

  get limiterActive() {
    return this.manualLimiter ? this.manualLimiterOn : (this.manualLimiterOn || this.autoLimiter);
  }

  toggleManualLimiter() {
    this.manualLimiterOn = !this.manualLimiterOn;
    return this.manualLimiterOn;
  }

  /** Project world XZ into pit-lane local coordinates (along = +th0, zOff = +fwdOut). Zero-alloc. */
  project(pos) {
    const out = this._proj;
    const pl = this.pitLane;
    if (!pl || !pos) {
      out.along = 0;
      out.zOff = -999;
      out.inPitZone = false;
      out.onPitAsphalt = false;
      out.approaching = false;
      return out;
    }
    const dx = pos[0] - pl.base[0];
    const dz = pos[2] - pl.base[2];
    const along = dx * pl.th0[0] + dz * pl.th0[2];
    const zOff = dx * pl.fwdOut[0] + dz * pl.fwdOut[2];

    const ws = pl.wallShift ?? 0;
    const inPitZone = (
      along >= pl.limitInAlong &&
      along <= pl.limitOutAlong &&
      zOff >= -5.78 + ws &&
      zOff <= 0.55
    );

    const onPitAsphalt = inPitZone || (
      along < (pl.mouthInAlong ?? pl.limitInAlong) ? onPitApproach(pl.entry, along, zOff) :
      along > (pl.mouthOutAlong ?? pl.limitOutAlong) ? onPitApproach(pl.exit, along, zOff) :
      zOff >= -5.78 + ws && zOff <= .55
    );
    const approaching = !inPitZone && onPitAsphalt && along < pl.limitInAlong;

    out.along = along;
    out.zOff = zOff;
    out.inPitZone = inPitZone;
    out.onPitAsphalt = onPitAsphalt;
    out.approaching = approaching;
    return out;
  }

  /**
   * Apply pit speed limiter (80 km/h) or box service brake-hold to raw inputs BEFORE quantize().
   * Because this runs upstream of quantize(), recorded inputs always match physics 100%.
   */
  filterInputs(raw, speedMps) {
    if (!raw || !this.pitLane) return raw;
    if (this.state === "servicing" || this.state === "penalty") {
      raw.throttle = 0;
      raw.brake = 1.0;
      return raw;
    }
    let limit = this.limiterActive ? this.pitLane.speedLimitMps : Infinity; // 22.222 m/s (80 km/h)
    // With the automatic limiter the car also keeps its distance to one that stops ahead in the lane
    let hold = 0.72;
    if (this.serviceEnabled && !this.manualLimiter && this.onPitAsphalt && this._aheadGapM < 60) {
      const room = Math.max(0, this._aheadGapM - LANE_GAP_M);
      const v2 = this._aheadSpeed * this._aheadSpeed;
      const decel = this._localPitBrake;
      let safe, pressure = 1;
      if (decel) {
        // The rival may keep braking to a stop. Count its stopping distance
        // once and start our lift early enough for the proportional limiter.
        const available = room + v2 / (2 * RIVAL_PIT_BRAKE);
        const approach = Math.sqrt(2 * decel * available);
        safe = Math.max(0, approach - decel * FOLLOW_RESPONSE);
        // Above the planned stopping curve by more than 1 m/s, allow
        // another 10% of pedal travel per excess m/s. Never cap a harder
        // driver input or limit braking inside the gap or over lane speed.
        if (room > 0 && speedMps <= this.pitLane.speedLimitMps) {
          const excess = Math.max(0, speedMps - approach - 1);
          pressure = Math.min(0.45, decel / 20 + 0.10 * excess);
        }
      } else {
        safe = Math.sqrt(v2 + 20 * room); // existing shared race protocol
      }
      if (safe < limit) { limit = safe; hold = pressure; }
      if (room < 0.4 && this._aheadSpeed < 1 && speedMps < 2) {
        raw.throttle = 0;
        raw.brake = Math.max(raw.brake, 0.6);
        return raw;
      }
    }
    if (limit === Infinity) return raw;
    const err = limit - speedMps;
    if (err < -0.6) {
      raw.throttle = 0;
      raw.brake = Math.max(raw.brake, clamp((-err - 0.5) * 0.28, 0, hold));
    } else if (err < 1.8) {
      const cap = clamp((err + 0.6) / 2.4, 0, 1);
      raw.throttle = Math.min(raw.throttle, cap * 0.34);
    }
    return raw;
  }

  /** Who is ahead in the pit lane: { gapM, speed }, middle to middle, from AIRaceManager.pitCarAhead(). */
  setCarAhead(ahead) {
    this._aheadGapM = ahead?.gapM ?? Infinity;
    this._aheadSpeed = ahead?.speed ?? 0;
    this._localPitBrake = 0;
  }

  /** Local AI races only. Use the loaded car surface, independent of visual rain. */
  setLocalCarAhead(ahead, wet) {
    this.setCarAhead(ahead);
    this._localPitBrake = wet ? 5 : 8; // planned deceleration, m/s²
  }

  /** Alias for step() supporting optional fastLaneBlocked flag. */
  update(dt, carState, sim = null, fastLaneBlocked = false) {
    return this.step(dt, carState, sim, fastLaneBlocked);
  }

  /** Advance pit-lane state machine at physics tick rate (400 Hz) or render step. */
  step(dt, carState, sim = null, fastLaneBlocked = false, raceCompound = null) {
    const pl = this.pitLane;
    if (!pl || !carState?.pos) return this.snapshot();

    const proj = this.project(carState.pos);
    this.along = proj.along;
    this.zOff = proj.zOff;
    this.inPitZone = proj.inPitZone;
    this.onPitAsphalt = proj.onPitAsphalt;

    // Inform physics engine of smooth paved pit asphalt ONLY when serviceEnabled (AI Race / Practice)
    const wantSurface = (this.serviceEnabled && this.onPitAsphalt) ? 1 : 0;
    if (sim?.setPitSurface && wantSurface !== this.lastSurfaceSent) {
      sim.setPitSurface(wantSurface);
      this.lastSurfaceSent = wantSurface;
    }

    const box = pl.playerBox;
    const dAlong = box ? (box.along - proj.along) : 999;
    const dZ = box ? Math.abs(proj.zOff - box.zOff) : 999;
    this.distToBox = box ? Math.hypot(dAlong, dZ) : Infinity;

    const speed = Number.isFinite(carState.speed) ? carState.speed : 0;

    // Pit-entry speeding detection across limitInAlong (> speedLimitMps + 2.2 m/s, ~88 km/h) BEFORE autoLimiter engages
    const crossedLimitIn = proj.inPitZone
      && !this._speedingCheckedThisVisit
      && (
        (this._prevAlong < pl.limitInAlong && proj.along >= pl.limitInAlong)
        || (!this._prevInPitZone && proj.along >= pl.limitInAlong && proj.along <= pl.limitInAlong + 12.0)
      );
    if (crossedLimitIn) {
      this._speedingCheckedThisVisit = true;
      this._passing = true;
      this.onLaneEntry?.();
      if (this.serviceEnabled && speed > pl.speedLimitMps + 2.2) {
        this.speedingPenaltyCount++;
        this.speedingWarn = true;
        this.onPitSpeeding?.(this.snapshot(), speed * 3.6);
      }
    }

    if (this._passing && !proj.inPitZone) {
      this._passing = false;
      if (proj.along > pl.limitOutAlong && !this.servicedThisVisit) this.onLanePassed?.();
    }

    // Auto-engage pit speed limiter inside speed-limit zone unless Pro manualLimiter mode is enabled
    if (this.manualLimiter) {
      this.autoLimiter = false;
    } else if (this.serviceEnabled && proj.inPitZone) {
      this.autoLimiter = true;
    } else if (!proj.inPitZone && (proj.along > pl.limitOutAlong || !proj.onPitAsphalt)) {
      this.autoLimiter = false;
      if (this.manualLimiterOn && proj.along > pl.limitOutAlong + 6.0) {
        this.manualLimiterOn = false;
      }
    }

    this.speedingWarn = proj.inPitZone && speed > pl.speedLimitMps + 1.6;

    const blocked = typeof fastLaneBlocked === "object" && fastLaneBlocked !== null
      ? Boolean(fastLaneBlocked.fastLaneBlocked)
      : Boolean(fastLaneBlocked);

    // Reset per-visit flag once driver cleanly exits the pit corridor
    if (!proj.inPitZone && !proj.onPitAsphalt) {
      this.servicedThisVisit = false;
      this.serviceRemaining = 0;
      this.serviceProgress = 0;
      this.wingSwapActive = false;
      this.repairSec = 0;
      this.serviceCompound = null;
      this.cornerProg[0] = this.cornerProg[1] = this.cornerProg[2] = this.cornerProg[3] = 0;
      this.unsafeReleaseHold = false;
      this.unsafeHoldElapsed = 0;
      this._speedingCheckedThisVisit = false;
      this._noPenalty();
      this.state = "track";
    } else if (this.state === "penalty") {
      // He stands, and nobody touches the car. The crew begins once the time is up.
      this.penaltyLeft = Math.max(0, this.penaltyLeft - (Number.isFinite(dt) ? Math.max(0, dt) : 0));
      if (this.penaltyLeft <= 1e-8) {
        this.penaltyLeft = 0;
        this._penaltyDone = true;
        if (this.penaltyWork) this.state = "in_box";
        else {
          this.state = "released";
          this.servicedThisVisit = true;
          this.boxRequested = false;
          this.serviceDuration = this.penaltySec;
        }
        this.onPenaltyServed?.({ sec: this.penaltySec, work: this.penaltyWork });
      }
    } else if (this.state === "servicing") {
      // Only the first part of a long tick can precede the traffic check.
      // Waiting advances the stopwatch, never the jack or the service clock.
      // Re-check clearance all the way through release, even after a brief gap.
      const frame = Number.isFinite(dt) ? Math.max(0, dt) : 0;
      const beforeGate = Math.max(0, this.serviceRemaining - 0.30);
      const work = blocked ? Math.min(frame, beforeGate) : frame;
      this.unsafeHoldElapsed += frame - work;
      this.serviceRemaining = Math.max(0, this.serviceRemaining - work);
      this.unsafeReleaseHold = blocked && this.serviceRemaining <= 0.30 + 1e-8;
      if (!blocked && this.serviceRemaining < 1e-8) this.serviceRemaining = 0;
      const elapsed = Math.max(0, this.serviceDuration - this.serviceRemaining);
      this.serviceProgress = clamp(1 - this.serviceRemaining / Math.max(0.1, this.serviceDuration), 0, 1);
      for (let k = 0; k < 4; k++) {
        this.cornerProg[k] = clamp((elapsed - this._cornerStart[k]) / this._cornerDur[k], 0, 1);
      }
      if (this.serviceRemaining <= 0) {
        this.unsafeReleaseHold = false;
        this.servicedThisVisit = true;
        this.boxRequested = false;
        this.pitVisits++;
        this.cornerProg[0] = this.cornerProg[1] = this.cornerProg[2] = this.cornerProg[3] = 1;
        this.state = "released";
        if (this.serviceEnabled && sim?.pitRepair) {
          // A fresh rear tyre may still read zero wear. Use the order taken
          // at entry, even if the driver presses the shortcut during service.
          if (this.serviceCompound) {
            const c = this.serviceCompound;
            sim.setCompound?.(c === "S" ? 0 : c === "H" ? 2 : 1);
          }
          sim.pitRepair();
        }
        this.onServiceComplete?.(this.snapshot());
      }
    } else if (proj.inPitZone) {
      const insideStopPocket = Boolean(box) && Math.abs(dAlong) <= 4.2 && dZ <= 2.35;
      if (this.servicedThisVisit) {
        this.state = "released";
      } else if (insideStopPocket) {
        const stand = this.serviceEnabled && speed < 1.35 && !this._penaltyDone ? this.penaltyAtBox?.() : null;
        if (stand?.sec > 0) {
          this.penaltySec = this.penaltyLeft = stand.sec;
          this.penaltyWork = stand.work;
          this.stopPrecisionGrade = "";
          this.state = "penalty";
        } else if (this.serviceEnabled && speed < 1.35) {
          const err = Math.hypot(dAlong, dZ);
          pitRepairs(this, sim, carState);
          this.serviceCompound = raceCompound ?? (sim?.tireWear?.(2) > 0 ? this.nextCompound : null);
          const grade = err <= 0.55 ? "pinpoint" : err <= 1.6 ? "good" : "long";
          const baseTireDur = grade === "pinpoint" ? 2.20 : grade === "good" ? GOOD_STOP_SEC : PIT_TIRE_BASE_MAX_SEC;
          const dur = Math.min(PIT_SERVICE_DURATION_SEC, baseTireDur + this.repairSec);
          this.state = "servicing";
          this.stopPrecisionGrade = grade;
          this.serviceDuration = +dur.toFixed(2);
          this.serviceRemaining = this.serviceDuration;
          this.serviceProgress = 0;
          // Configure realistic ±0.10 s staggered 4-corner wheel-gun windows [FL, FR, RL, RR]
          const tireWindow = Math.max(1.15, baseTireDur - 0.52);
          const maxCornerEnd = Math.max(1.2, this.serviceDuration - 0.16);
          const rot = this.pitVisits & 3;
          for (let k = 0; k < 4; k++) {
            const stag = CORNER_STAGGER_S[(k + rot) & 3];
            const tStart = clamp(0.22 + (k & 1) * 0.03 + stag * 0.35, 0.14, 0.36);
            const cDur = clamp(tireWindow + stag, 0.85, Math.max(0.85, maxCornerEnd - tStart));
            this._cornerStart[k] = tStart;
            this._cornerDur[k] = cDur;
            this.cornerProg[k] = 0;
          }
          this.unsafeReleaseHold = false;
          this.unsafeHoldElapsed = 0;
          this.onServiceStart?.(this.snapshot());
        } else {
          this.state = "in_box";
        }
      } else {
        this.state = "in_pit_lane";
      }
    } else if (proj.approaching) {
      this.state = "approaching";
    } else if (this.servicedThisVisit && proj.onPitAsphalt) {
      this.state = "released";
    } else {
      this.state = "track";
    }

    this._prevInPitZone = proj.inPitZone;
    this._prevAlong = proj.along;

    if (this.state !== this._lastStateEmitted) {
      const prev = this._lastStateEmitted;
      this._lastStateEmitted = this.state;
      this.onPitStateChange?.(this.state, prev, this.snapshot());
    }

    return this.snapshot();
  }

  snapshot() {
    const pl = this.pitLane;
    const box = pl?.playerBox;
    const snap = this._snap;
    snap.state = this.state;
    snap.inPitZone = this.inPitZone;
    snap.onPitAsphalt = this.onPitAsphalt;
    snap.limiterActive = this.limiterActive;
    snap.speedLimitKmh = pl?.speedLimitKmh ?? 80;
    snap.speedingWarn = this.speedingWarn;
    snap.speedingPenaltyCount = this.speedingPenaltyCount;
    snap.along = this.along;
    snap.zOff = this.zOff;
    snap.boxDeltaAlong = box ? (box.along - this.along) : 0;
    snap.boxDeltaZ = box ? (box.zOff - this.zOff) : 0;
    snap.distToBox = this.distToBox;
    snap.distToLimitIn = pl ? Math.max(0, pl.limitInAlong - this.along) : 0;
    snap.serviceDuration = this.serviceDuration;
    snap.serviceRemaining = this.serviceRemaining;
    snap.serviceElapsed = this.state === "servicing"
      ? Math.max(0, this.serviceDuration - this.serviceRemaining)
      : (this.servicedThisVisit ? this.serviceDuration : 0);
    snap.stoppedSeconds = snap.serviceElapsed + this.unsafeHoldElapsed;
    snap.serviceProgress = this.serviceProgress;
    snap.stopPrecisionGrade = this.stopPrecisionGrade;
    snap.unsafeReleaseHold = this.unsafeReleaseHold;
    snap.unsafeHoldText = this.unsafeReleaseHold ? "HOLD — TRAFFIC" : "";
    snap.boxRequested = this.boxRequested;
    snap.penaltyLeft = this.penaltyLeft;
    snap.penaltySec = this.penaltySec;
    snap.penaltyWork = this.penaltyWork;
    snap.serviceEnabled = this.serviceEnabled;
    snap.servicedThisVisit = this.servicedThisVisit;
    snap.pitVisits = this.pitVisits;
    snap.sideOut = pl?.sideOut ?? 1;
    snap.nextCompound = this.serviceCompound ?? this.nextCompound;
    snap.repairSec = this.repairSec;
    snap.wingSwapActive = this.wingSwapActive;
    snap.manualLimiter = this.manualLimiter;
    snap.manualLimiterOn = this.manualLimiterOn;
    snap.cornerProg = this.cornerProg;
    return snap;
  }
}
