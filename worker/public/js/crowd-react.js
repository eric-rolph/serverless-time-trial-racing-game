// Decision logic between the race and the crowd: which crashes really hit a stand, how hard the crowd takes
// them, and which position changes are real. Pure functions and small state holders (no three.js, no DOM,
// no per-call allocation), so app.js wires them up and the tests can drive them directly.

// Collider kinds 0 tyre stack, 1 armco / catch fence, 2 concrete wall are the barriers in front of spectators.
// 5 foam board, 6 flex bollard, 7 breakable post are trackside furniture: a clipped sign is not a crash.
const isBarrierKind = (k) => k === 0 || k === 1 || k === 2;
const isBreakableKind = (k) => k === 5 || k === 6 || k === 7;

/** A bigger hit may cut a cooldown short when it is this much harder than the one being reacted to. */
export const ESCALATE = 1.35;

const FAN_ZONE_R = 22;

/** Flatten the ambience's stand and fan-zone descriptions once at boot. */
export function buildCrowdZones(track, crowdStands, fanZones) {
  const stands = (crowdStands || []).map((s) => ({
    x: s.base[0], y: s.base[1], z: s.base[2],
    rx: s.right[0], rz: s.right[2],
    fx: s.fwdOut[0], fz: s.fwdOut[2], // away from the track
    halfL: s.L * 0.5, depth: s.depth, isMain: !!s.isMain,
    tiers: s.tiers, stepD: s.stepD, stepH: s.stepH,
    radius: Math.max(24, s.L * 0.55 + 14),
  }));
  const fans = (fanZones || []).filter((f) => f?.pos).map((f) => ({
    x: Array.isArray(f.pos) ? f.pos[0] : f.pos.x,
    z: Array.isArray(f.pos) ? f.pos[2] : f.pos.z,
  }));
  return { center: track?.center || [], width: track?.width || [], stands, fans };
}

export function makeStandHit() {
  return { near: false, prox: 0, dist: Infinity, isMain: false, fanZone: false, stand: null, lat: 0 };
}

/** Is `pos` off the tarmac, on the side of the track that direction (dx, dz) points to? */
function offTrackToward(zones, pos, dx, dz) {
  const c = zones.center;
  let best = Infinity, bi = -1;
  for (let i = 0; i < c.length; i++) {
    const ex = pos.x - c[i][0], ez = pos.z - c[i][2];
    const d2 = ex * ex + ez * ez;
    if (d2 < best) { best = d2; bi = i; }
  }
  if (bi < 0) return true;
  if (Math.sqrt(best) < (zones.width[bi] ?? 12) * 0.5) return false;
  return (pos.x - c[bi][0]) * dx + (pos.z - c[bi][2]) * dz > 0;
}

/**
 * Where `pos` lies relative to the spectators. `near` means the strip between the tarmac and a stand (or fan
 * zone) on the stand's own side of the track; `prox` (0..1) is only a loudness measure and ignores sides.
 */
export function probeCrowd(zones, pos, out) {
  out.near = false; out.prox = 0; out.dist = Infinity; out.isMain = false; out.fanZone = false;
  out.stand = null; out.lat = 0;
  let ownWall = false;
  for (let i = 0; i < zones.stands.length; i++) {
    const st = zones.stands[i];
    const dx = pos.x - st.x, dz = pos.z - st.z;
    const d = Math.hypot(dx, dz);
    const p = Math.max(0, Math.min(1, 1 - (d - st.radius * 0.5) / (st.radius + 120)));
    if (p > out.prox) out.prox = p;
    const along = dx * st.rx + dz * st.rz, lat = dx * st.fx + dz * st.fz;
    if (Math.abs(along) > st.halfL + 4 || lat > st.depth + 3 || lat < -40 || d >= out.dist) continue;
    if (!offTrackToward(zones, pos, st.fx, st.fz)) continue;
    out.near = true; out.dist = d; out.isMain = st.isMain; out.stand = st; out.lat = lat;
    ownWall = lat > -1.5 && Math.abs(along) <= st.halfL + 0.5; // a stand's own wall beats a fan zone beside it
  }
  for (let i = 0; i < zones.fans.length && !ownWall; i++) {
    const f = zones.fans[i];
    const dx = f.x - pos.x, dz = f.z - pos.z;
    const d = Math.hypot(dx, dz);
    if (d >= FAN_ZONE_R || d >= out.dist || !offTrackToward(zones, pos, dx, dz)) continue;
    out.near = true; out.dist = d; out.isMain = false; out.fanZone = true; out.stand = null; out.lat = 0;
    if (out.prox < 0.6) out.prox = 0.6;
  }
  return out.near;
}

/**
 * Grade one contact for the crowd. `hit` comes from probeCrowd() at the contact, `normal` points from the
 * struck surface back onto the car. Returns the reused `out`:
 *   ignore      nothing worth reacting to
 *   standCrash  the barrier in front of spectators was hit: people there duck and run
 *   smash       hard enough to break seats and railings
 *   devastating fire, evacuation, marshals
 */
export function gradeCrash(hit, normal, sev, kind, byPlayer, out) {
  out.ignore = !(sev >= 0.3) || isBreakableKind(kind);
  // Concrete well out in front of the seats is a start gantry leg, not the wall of the stand
  let faces = !(hit.stand && kind === 2 && hit.lat < -3);
  if (faces && hit.stand && normal) {
    const l = Math.hypot(normal.x, normal.z);
    faces = l > 0.3 && (normal.x * hit.stand.fx + normal.z * hit.stand.fz) / l < -0.1;
  }
  out.standCrash = !out.ignore && hit.near && isBarrierKind(kind) && faces;
  out.smash = out.standCrash && !!byPlayer && sev >= 0.5;
  out.devastating = out.standCrash && !!byPlayer && sev >= 1.05;
  return out;
}

/** Cooldown that a clearly harder event may break through. */
export class EscalatingCooldown {
  constructor(sec) { this.sec = sec; this.reset(); }
  reset() { this.until = -Infinity; this.last = 0; }
  allow(t, sev) {
    if (t < this.until && !(sev > this.last * ESCALATE)) return false;
    this.until = t + this.sec;
    this.last = sev;
    return true;
  }
}

/**
 * A value that only counts once it has held for `hold` seconds, so two cars swapping places side by side do
 * not make the crowd cheer and groan every frame. `quiet` (e.g. a pit stop in progress) is remembered from
 * the moment the change began.
 */
export class HeldValue {
  constructor(hold) { this.hold = hold; this.value = null; this.prev = null; this.reset(null); }
  reset(value) {
    this.value = value; this.prev = value;
    this.pending = value; this.since = 0; this.quiet = false;
  }
  /** Returns true on the update that commits a new value (`prev` then holds the old one). */
  update(value, t, quiet = false) {
    if (value === this.value) { this.pending = value; return false; }
    if (value !== this.pending) { this.pending = value; this.since = t; this.quiet = quiet; return false; }
    if (quiet) this.quiet = true;
    if (t - this.since < this.hold) return false;
    this.prev = this.value;
    this.value = value;
    return true;
  }
}

/** A big slide or a brushed wall in front of spectators that does not end in a crash. */
export class NearMissWatch {
  constructor() { this.reset(); }
  reset() { this.fireAt = Infinity; this.after = -Infinity; this.was = false; }
  crash() { this.fireAt = Infinity; }
  /** `risky` = sliding or centimetres from a wall right now. Returns true once, 0.4 s after a clean save. */
  update(t, risky, nearSpectators) {
    if (risky && !this.was && nearSpectators && t >= this.after && this.fireAt === Infinity) this.fireAt = t + 0.4;
    this.was = risky;
    if (t < this.fireAt) return false;
    this.fireAt = Infinity;
    this.after = t + 6;
    return true;
  }
}
