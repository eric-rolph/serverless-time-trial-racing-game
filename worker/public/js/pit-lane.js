// Realistic iRacing-style Pit Lane Controller:
//   - Projects car into pitLane coordinates (along, zOff) at 400 Hz
//   - Auto-engages 80 km/h (22.22 m/s) Pit Speed Limiter at Pit In gantry (+ manual 'K' toggle)
//   - Guides driver into Box #27 (APEX), runs 3.2 s tire & structural repair service,
//     triggers pneumatic wheel-gun audio + animated pit crew lollipop, and auto-releases at Pit Out!
//   - Strictly preserves bit-exact Time Trial determinism (sim_pit_repair / sim_set_pit_surface
//     are ONLY called when serviceEnabled is true, i.e., AI Race or Practice!).

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export const PIT_SERVICE_DURATION_SEC = 3.2;

export class PitLaneManager {
  constructor(pitLane, {
    serviceEnabled = false,
    onServiceStart = null,
    onServiceComplete = null,
    onPitStateChange = null,
  } = {}) {
    this.pitLane = pitLane || null;
    this.serviceEnabled = Boolean(serviceEnabled);
    this.onServiceStart = onServiceStart;
    this.onServiceComplete = onServiceComplete;
    this.onPitStateChange = onPitStateChange;

    // Preallocated 400 Hz hot-path scratch buffers (zero per-tick heap allocations)
    this._proj = { along: 0, zOff: -999, inPitZone: false, onPitAsphalt: false, approaching: false };
    this._snap = {
      state: "track",
      inPitZone: false,
      onPitAsphalt: false,
      limiterActive: false,
      speedLimitKmh: this.pitLane?.speedLimitKmh ?? 80,
      speedingWarn: false,
      along: 0,
      zOff: -999,
      boxDeltaAlong: 0,
      boxDeltaZ: 0,
      distToBox: Infinity,
      distToLimitIn: 0,
      serviceRemaining: 0,
      serviceElapsed: 0,
      serviceProgress: 0,
      serviceEnabled: this.serviceEnabled,
      pitVisits: 0,
      sideOut: this.pitLane?.sideOut ?? 1,
    };

    this.reset();
  }

  setServiceEnabled(enabled) {
    this.serviceEnabled = Boolean(enabled);
  }

  reset() {
    this.state = "track"; // "track" | "approaching" | "in_pit_lane" | "in_box" | "servicing" | "released"
    this.manualLimiter = false;
    this.autoLimiter = false;
    this.onPitAsphalt = false;
    this.inPitZone = false;
    this.along = 0;
    this.zOff = -999;
    this.distToBox = Infinity;
    this.serviceRemaining = 0;
    this.serviceProgress = 0;
    this.servicedThisVisit = false;
    this.speedingWarn = false;
    this.pitVisits = 0;
    this.lastSurfaceSent = -1;
    this._lastStateEmitted = "track";
  }

  get limiterActive() {
    return this.manualLimiter || this.autoLimiter;
  }

  toggleManualLimiter() {
    this.manualLimiter = !this.manualLimiter;
    return this.manualLimiter;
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

    const inPitZone = (
      along >= pl.limitInAlong - 1.5 &&
      along <= pl.limitOutAlong + 1.5 &&
      zOff >= -5.95 &&
      zOff <= 0.45
    );

    let onPitAsphalt = inPitZone;
    if (!onPitAsphalt && zOff >= -11.2 && zOff <= 0.65 && Math.abs(along) <= pl.pitL * 0.5 + 36.0) {
      const wps = pl.waypoints;
      for (let i = 1; i < wps.length - 1; i++) {
        const d2 = (pos[0] - wps[i][0]) ** 2 + (pos[2] - wps[i][2]) ** 2;
        if (d2 <= 3.35 * 3.35) {
          onPitAsphalt = true;
          break;
        }
      }
    }

    const approaching = (
      !inPitZone &&
      onPitAsphalt &&
      along < pl.limitInAlong &&
      along >= pl.limitInAlong - 28.0
    );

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
    if (this.state === "servicing") {
      raw.throttle = 0;
      raw.brake = 1.0;
      return raw;
    }
    if (!this.limiterActive) return raw;
    const limit = this.pitLane.speedLimitMps; // 22.222 m/s (80 km/h)
    const err = limit - speedMps;
    if (err < -0.6) {
      raw.throttle = 0;
      raw.brake = Math.max(raw.brake, clamp((-err - 0.5) * 0.28, 0, 0.72));
    } else if (err < 1.8) {
      const cap = clamp((err + 0.6) / 2.4, 0, 1);
      raw.throttle = Math.min(raw.throttle, cap * 0.34);
    }
    return raw;
  }

  /** Advance pit-lane state machine at physics tick rate (400 Hz) or render step. */
  step(dt, carState, sim = null) {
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

    // Auto-engage pit speed limiter inside speed-limit zone (in AI Race / Practice), auto-release past Pit Out!
    if (this.serviceEnabled && proj.inPitZone) {
      this.autoLimiter = true;
    } else if (!proj.inPitZone && (proj.along > pl.limitOutAlong + 1.0 || !proj.onPitAsphalt)) {
      this.autoLimiter = false;
      if (this.manualLimiter && proj.along > pl.limitOutAlong + 6.0) {
        this.manualLimiter = false;
      }
    }

    this.speedingWarn = proj.inPitZone && speed > pl.speedLimitMps + 1.6;

    // Reset per-visit flag once driver cleanly exits the pit corridor
    if (!proj.inPitZone && !proj.onPitAsphalt) {
      this.servicedThisVisit = false;
      this.serviceRemaining = 0;
      this.serviceProgress = 0;
      this.state = "track";
    } else if (this.state === "servicing") {
      this.serviceRemaining = Math.max(0, this.serviceRemaining - dt);
      this.serviceProgress = clamp(1 - this.serviceRemaining / PIT_SERVICE_DURATION_SEC, 0, 1);
      if (this.serviceRemaining <= 0) {
        this.servicedThisVisit = true;
        this.pitVisits++;
        this.state = "released";
        if (this.serviceEnabled && sim?.pitRepair) {
          sim.pitRepair();
        }
        this.onServiceComplete?.(this.snapshot());
      }
    } else if (proj.inPitZone) {
      const insideStopPocket = Boolean(box) && Math.abs(dAlong) <= 4.2 && dZ <= 2.35;
      if (this.servicedThisVisit) {
        this.state = "released";
      } else if (insideStopPocket) {
        if (this.serviceEnabled && speed < 1.35) {
          this.state = "servicing";
          this.serviceRemaining = PIT_SERVICE_DURATION_SEC;
          this.serviceProgress = 0;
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
    snap.along = this.along;
    snap.zOff = this.zOff;
    snap.boxDeltaAlong = box ? (box.along - this.along) : 0;
    snap.boxDeltaZ = box ? (box.zOff - this.zOff) : 0;
    snap.distToBox = this.distToBox;
    snap.distToLimitIn = pl ? Math.max(0, pl.limitInAlong - this.along) : 0;
    snap.serviceRemaining = this.serviceRemaining;
    snap.serviceElapsed = this.state === "servicing"
      ? Math.max(0, PIT_SERVICE_DURATION_SEC - this.serviceRemaining)
      : (this.servicedThisVisit ? PIT_SERVICE_DURATION_SEC : 0);
    snap.serviceProgress = this.serviceProgress;
    snap.serviceEnabled = this.serviceEnabled;
    snap.pitVisits = this.pitVisits;
    snap.sideOut = pl?.sideOut ?? 1;
    return snap;
  }
}
