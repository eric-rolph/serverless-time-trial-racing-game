// Decision logic between the race and the crowd: which crashes really hit a stand, how hard the crowd takes
// them, and which position changes are real. Pure functions and small state holders (no three.js, no DOM,
// no per-call allocation), so app.js wires them up and the tests can drive them directly.

// Collider kinds 0 tyre stack, 1 armco / catch fence, 2 concrete wall are the barriers in front of spectators.
// 5 foam board, 6 flex bollard, 7 breakable post are trackside furniture: a clipped sign is not a crash.
// Things people live or stand among (an awning, a grill, a coach, a stand panel) carry an owner such as
// "camp:1" or "stand:0" and are judged by that, whatever they are made of: a folding table weighs nothing,
// but a car arriving through one is the worst thing the people sitting at it will ever see.
const isBarrierKind = (k) => k === 0 || k === 1 || k === 2;
const isBreakableKind = (k) => k === 5 || k === 6 || k === 7;

/** A bigger hit may cut a cooldown short when it is this much harder than the one being reacted to. */
export const ESCALATE = 1.35;

// Signal the crossing itself. Classification can arrive much later, after
// the car has driven out of earshot or retired without reaching the line.
export function finishReaction(audio, pos, place) {
  if (!Number.isInteger(place) || place < 1) return;
  const podium = place === 2 || place === 3;
  const level = place === 1 ? 1.3 : podium ? 1 : Math.max(.4, .75 - .03 * (place - 4));
  audio.triggerCrowdCheer(place === 1 ? "victory" : podium ? "beat_ghost" : "finish", level, 0, pos);
}

// Each section greets a leader once per lap. A pass between adjacent
// stands, or a driver reversing past the same stand, is still one visit.
export class LeaderStands {
  constructor() {
    this.seen = new Set();
    this.reset();
  }
  reset() {
    this.seen.clear();
    this.next = 0;
    this.lap = 0;
  }
  flag(now) {
    this.seen.clear();
    this.lap = -1;
    this.next = now + 6;
  }
  visit(stand, proximity, now, lap, victory) {
    if (stand < 0 || proximity < .65 || !Number.isFinite(now)) return false;
    const phase = victory ? -1 : lap;
    if (this.lap !== phase) {
      this.seen.clear();
      this.lap = phase;
    }
    if (this.seen.has(stand)) return false;
    // A nearby section that saw the same pass does not wait in a queue.
    this.seen.add(stand);
    if (now < this.next) return false;
    this.next = now + (victory ? 4.5 : 9);
    return true;
  }
}

export function lapReaction(clean, ticks, rival, rank, own, pb) {
  if (!clean) return null;
  if (rival && ticks < rival.lapTicks) return rank === 1 ? "record" : "beat_ghost";
  if (!rival && own && ticks < own.lapTicks) return "beat_ghost";
  return pb ? "pb" : "finish";
}

const FAN_ZONE_R = 22;
const CAMP_R = 19;

/** Crash grades: how much the crowd makes of it. */
export const GRADE = Object.freeze({ NOTHING: -1, TAP: 0, HARD: 1, SERIOUS: 2, HORROR: 3 });

/** Slowest contact (m/s) with something of theirs that makes the people beside it run. */
const PEOPLE_SCARE_V = 4;
/** At this speed among people, or through something this heavy, it is a disaster whatever the car felt. */
const PEOPLE_HORROR_V = 14;
const HEAVY_KG = 700;

/** Which spectators an owner string belongs to: "camp:2" gives "camp". Empty for everything else. */
export function crowdOwner(owner) {
  if (typeof owner !== "string") return "";
  const cut = owner.indexOf(":");
  const k = cut < 0 ? owner : owner.slice(0, cut);
  return k === "camp" || k === "fan" || k === "stand" || k === "bank" || k === "rail" ? k : "";
}

/** People on a bank or behind the perimeter rail: the same frame as a stand, but with nothing to break. */
function softZone(d, depth) {
  const fx = d.sh[0] * d.out, fz = d.sh[2] * d.out;
  const l = Math.hypot(fx, fz) || 1;
  return {
    x: d.base[0], y: d.base[1], z: d.base[2],
    rx: -fz / l, rz: fx / l, fx: fx / l, fz: fz / l,
    halfL: d.L * 0.5, depth, isMain: false, tiers: d.rows || 1, stepD: 1, stepH: 0,
    radius: Math.max(24, d.L * 0.5 + 10), soft: true,
  };
}

/**
 * Flatten the descriptions of everywhere people watch from once at boot. `extra` = { camps, banks, rails }
 * as in raceDaySites.rvCamps, layout.banks and layout.railCrowds.
 */
export function buildCrowdZones(track, crowdStands, fanZones, extra = null) {
  const stands = (crowdStands || []).map((s) => ({
    x: s.base[0], y: s.base[1], z: s.base[2],
    rx: s.right[0], rz: s.right[2],
    fx: s.fwdOut[0], fz: s.fwdOut[2], // away from the track
    halfL: s.L * 0.5, depth: s.depth, isMain: !!s.isMain,
    tiers: s.tiers, stepD: s.stepD, stepH: s.stepH,
    radius: Math.max(24, s.L * 0.55 + 14), soft: false,
  }));
  for (const b of extra?.banks || []) if (b?.base && b.sh) stands.push(softZone(b, b.depth || 8));
  for (const r of extra?.rails || []) if (r?.base && r.sh) stands.push(softZone(r, Math.max(2, (r.rows || 1) * 1.1)));
  const center = track?.center || [];
  const spot = (o) => {
    const x = Array.isArray(o.pos) ? o.pos[0] : o.pos.x, z = Array.isArray(o.pos) ? o.pos[2] : o.pos.z;
    const i = nearestSample(center, x, z);
    const y = (Array.isArray(o.pos) ? o.pos[1] : o.pos.y) ?? center[i]?.[1] ?? 0;
    return { x, y, z, ox: i < 0 ? 0 : x - center[i][0], oz: i < 0 ? 0 : z - center[i][2] }; // o = away from the track
  };
  const fans = (fanZones || []).filter((f) => f?.pos).map(spot);
  const camps = (extra?.camps || []).filter((c) => c?.pos).map(spot);
  return { center, width: track?.width || [], stands, fans, camps };
}

export function makeStandHit() {
  return { near: false, prox: 0, dist: Infinity, isMain: false, fanZone: false, stand: null, lat: 0, camp: -1 };
}

function nearestSample(center, x, z) {
  let best = Infinity, bi = -1;
  for (let i = 0; i < center.length; i++) {
    const ex = x - center[i][0], ez = z - center[i][2];
    const d2 = ex * ex + ez * ez;
    if (d2 < best) { best = d2; bi = i; }
  }
  return bi;
}

/** Is `pos` off the tarmac, on the side of the track that direction (dx, dz) points to? */
function offTrackToward(zones, pos, dx, dz) {
  const c = zones.center;
  const bi = nearestSample(c, pos.x, pos.z);
  if (bi < 0) return true;
  const ex = pos.x - c[bi][0], ez = pos.z - c[bi][2];
  if (Math.hypot(ex, ez) < (zones.width[bi] ?? 12) * 0.5) return false;
  return ex * dx + ez * dz > 0;
}

/**
 * Where `pos` lies relative to the spectators. `near` means the strip between the tarmac and a stand (or fan
 * zone) on the stand's own side of the track; `prox` (0..1) is only a loudness measure and ignores sides.
 */
export function probeCrowd(zones, pos, out) {
  out.near = false; out.prox = 0; out.dist = Infinity; out.isMain = false; out.fanZone = false;
  out.stand = null; out.lat = 0; out.camp = -1;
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
    if (d >= FAN_ZONE_R || d >= out.dist || !offTrackToward(zones, pos, f.ox, f.oz)) continue;
    out.near = true; out.dist = d; out.isMain = false; out.fanZone = true; out.stand = null; out.lat = 0;
    if (out.prox < 0.6) out.prox = 0.6;
  }
  const camps = zones.camps;
  for (let i = 0; camps && i < camps.length && !ownWall; i++) {
    const c = camps[i];
    const dx = c.x - pos.x, dz = c.z - pos.z;
    const d = Math.hypot(dx, dz);
    if (d >= CAMP_R || d >= out.dist || !offTrackToward(zones, pos, c.ox, c.oz)) continue;
    out.near = true; out.dist = d; out.isMain = false; out.fanZone = false; out.stand = null; out.lat = 0;
    out.camp = i;
    if (out.prox < 0.35) out.prox = 0.35; // a few families, not a grandstand
  }
  return out.near;
}

export function makeCrashGrade() {
  return { ignore: true, standCrash: false, smash: false, devastating: false, level: GRADE.NOTHING, into: "" };
}

/**
 * Grade one contact for the crowd. `hit` comes from probeCrowd() at the contact, `normal` points from the
 * struck surface back onto the car. `info` says what was struck when that is known:
 * { owner, mass (kg), broken, approach (m/s) }. Returns the reused `out`:
 *   ignore      nothing worth reacting to
 *   standCrash  something in front of or among spectators was hit: people there duck and run
 *   smash       hard enough to break seats and railings
 *   devastating evacuation, marshals, perhaps a fire
 *   level       GRADE of the crash itself, from a tap to horror
 *   into        "stand" | "camp" | "fan" | "bank" | "rail" when the car went in among people, else ""
 */
export function gradeCrash(hit, normal, sev, kind, byPlayer, out, info = null) {
  const owner = info ? crowdOwner(info.owner) : "";
  const v = info?.approach ?? 0;
  const held = owner === "stand" && !info.broken; // a front panel of the stand that stood firm is still a wall
  const among = owner !== "" && !held && v >= PEOPLE_SCARE_V; // in amongst them, not just near a barrier
  out.ignore = (!(sev >= 0.3) || isBreakableKind(kind)) && !among;
  // Concrete well out in front of the seats is a start gantry leg, not the wall of the stand
  let faces = !(hit.stand && !hit.stand.soft && kind === 2 && hit.lat < -3);
  if (faces && hit.stand && normal) {
    const l = Math.hypot(normal.x, normal.z);
    faces = l > 0.3 && (normal.x * hit.stand.fx + normal.z * hit.stand.fz) / l < -0.1;
  }
  // A catch in front of the spectators can be loud enough to make them
  // duck, but it cannot throw seats, cups or foam out of an intact stand.
  const wall = !info?.heldBarrier && !out.ignore && hit.near && (isBarrierKind(kind) || held) && faces;
  out.standCrash = wall || among;
  const seats = hit.fanZone || (!!hit.stand && !hit.stand.soft);
  out.smash = !!byPlayer && seats && (wall ? sev >= (held ? 0.75 : 0.5) : among && owner === "stand");
  out.devastating = !!byPlayer && ((wall && sev >= 1.05)
    || (among && (v >= PEOPLE_HORROR_V || (!!info.broken && (info.mass ?? 0) >= HEAVY_KG))));
  out.into = among ? owner : "";
  out.level = out.ignore ? GRADE.NOTHING
    : out.devastating ? GRADE.HORROR
      : sev >= 0.8 || among ? GRADE.SERIOUS
        : sev >= 0.5 ? GRADE.HARD : GRADE.TAP;
  return out;
}

/**
 * Chance that a crash starts a fire: fuel and hot parts after a very hard hit, or a lit grill or a kitchen
 * truck knocked over. Most crashes do not burn: tanks are made not to split. `fuel` is what fuelFire()
 * in injury.js says about this very hit (0 nothing, 1 smoke, 2 fire, 3 flash fire); without it, a small chance.
 */
export function fireChance(level, sev, tag, broken, fuel = NaN) {
  if (broken && (tag === "grill" || tag === "food_truck")) return tag === "grill" ? 0.55 : 0.45;
  if (Number.isFinite(fuel)) return fuel >= 2 ? 1 : 0;
  if (level < GRADE.HORROR) return 0;
  return Math.max(0, Math.min(0.12, 0.02 + (sev - 1.05) * 0.12));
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

/** The player's move into first already has its own roar and PA call.
 * Losing first gets the same announcement as a change between rivals,
 * but the local stand has already reacted to the place lost. */
export function leadChange(held, leader, now, quiet) {
  if (!leader || !held.value) { held.reset(leader); return null; }
  if (!held.update(leader, now, quiet) || held.quiet || leader === "__player__") return null;
  return held.prev === "__player__" ? "loss" : "rivals";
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
