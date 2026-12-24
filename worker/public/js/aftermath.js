/**
 * aftermath.js — from a blow to what the game does about it. The app feeds it and reads `out`; nothing here touches
 * the page, the picture or the simulation, so a lap that counts is never changed by it.
 *
 *   const after = new Aftermath();
 *   after.start({ track: trackId, race: false })           every new run
 *   after.tick(tick, prev, curr, impacts, narrowOf, massOf)      every tick of the kernel, live or replayed
 *   after.frame(dt, { speed, flames, smoke, out, care })   every frame; returns `after.out`
 *   after.people(info)                                     casualties.js: onHurt
 *   after.rival(index, { v, nx, nz, yaw, kind })           a rival has crashed
 *   after.lines()                                          at most two lines for the result page
 *
 * out: cut (nobody steers any more) · over (this run has ended) · wide (0 camera as usual, 1 it steps back, 2 far back)
 *      narrow (0..1: engine and music away, breath and wind remain) · silent (0..1: the crowd) · solemn (nothing cheerful,
 *      no slow motion, no highlight) · red ("" or why the race stops) · say (one line for the radio, for one frame)
 *      fire (0..3, for one frame: what the hit did to the tank) · end ("" or "people") · black (0..1: edge of the picture)
 */
import { CARE, CrashRecorder, Harm, chance, conditionOf, fuelFire, injuriesShown, makeBlow, mildCondition, newsOf, seedOf, verdict } from "./injury.js";

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const RIVALS = 24;

export const SESSION_OVER = Object.freeze({ title: "Session over", line: "You drove into people. The marshals have stopped the session" });
export const RED = Object.freeze({ driver: "a driver is badly hurt", you: "you are badly hurt", people: "people have been hurt beside the track", accident: "there has been a bad accident" });

/**
 * Fire and smoke where the driver sits, from the fires that are drawn. The engine burns a good metre behind the seat and
 * the wind of the flames goes up, not forward: it takes minutes there, not seconds. `fires`: { active, pos, radius, strength }.
 */
export function heatAt(x, y, z, engine, fires, out = { flames: 0, smoke: 0 }) {
  let f = 0.34 * clamp(engine, 0, 1) ** 1.5, s = 0.5 * clamp(engine, 0, 1);
  for (let i = 0; fires && i < fires.length; i++) {
    const q = fires[i]; if (!q || q.active === false || !q.pos) continue;
    const d = Math.hypot(q.pos.x - x, (q.pos.y - y) * 0.5, q.pos.z - z), r = q.radius || 1.5, k = clamp(q.strength ?? 1, 0, 1);
    f = Math.max(f, k * clamp((r + 0.6 - d) / 1.2, 0, 1)); s = Math.max(s, k * clamp((r + 3 - d) / 3.5, 0, 1) * 0.8);
  }
  out.flames = f; out.smoke = s;
  return out;
}

/** Keeps a camera at a respectful distance from a place, on the side it is on. Works on anything with x, y and z. */
export function keepAway(cam, at, min = 18) {
  if (!at || !at.active) return false;
  let dx = cam.x - at.x, dz = cam.z - at.z; const d = Math.hypot(dx, dz);
  if (d >= min) return false;
  if (d < 0.1) { dx = 1; dz = 0; } else { dx /= d; dz /= d; }
  cam.x = at.x + dx * min; cam.z = at.z + dz * min; cam.y = Math.max(cam.y, at.y + 2.6 + (min - d) * 0.14);
  return true;
}

export class Aftermath {
  constructor() {
    this.recorder = new CrashRecorder(); this.you = new Harm(); this.shown = injuriesShown();
    this.rivals = Array.from({ length: RIVALS }, () => new Harm());
    this.condition = {}; this._rc = Array.from({ length: RIVALS }, () => ({}));
    this.out = { cut: false, over: false, wide: 0, narrow: 0, silent: 0, solemn: false, red: "", say: "", fire: 0, end: "", black: 0 };
    this._blow = makeBlow(); this._queue = [];
    this.start({});
  }
  /** "Serious injuries: shown / not shown". What a crash means for the race stays as it is. */
  setShown(on) { this.shown = on !== false; }

  start({ track = 0, race = false, gear = undefined } = {}) {
    this.track = track; this.race = race;
    this.recorder.reset(); this.you.reset(track, 0, gear);
    for (let i = 0; i < RIVALS; i++) this.rivals[i].reset(track, i + 1);
    this.t = 0; this.since = -1; this.still = 0; this.flash = 0; this.hurtPeople = 0; this.deadPeople = 0; this.worstRival = 0; this._fire = 0; this._queue.length = 0; this.endT = 0;
    this._shut = this._let = false;
    const o = this.out; o.cut = o.over = o.solemn = false; o.wide = o.narrow = o.silent = o.black = o.fire = 0; o.red = o.say = o.end = "";
    return this;
  }

  /** One tick of the kernel. Returns the blow if one has just ended. */
  tick(tick, prev, curr, impacts, narrowOf = null, massOf = null) {
    if (!this.recorder.open && !(impacts && impacts.length)) return null;
    const b = this.recorder.step(tick, prev, curr, impacts, narrowOf, massOf);
    if (b) this._hit(b);
    return b;
  }
  _hit(b) {
    const h = this.you, was = h.rank;
    h.hit(b);
    const f = fuelFire(b, this.track, 0, h.gear);
    if (f > this._fire) { this._fire = f; this.out.fire = f; if (f === 3) this.flash = 3.2; }
    if (h.rank > was || !h.awake) this.since = Math.min(this.since < 0 ? Infinity : this.since, this.t);
  }

  /** Somebody beside the track has been hurt (casualties.js, onHurt). */
  people(info) {
    if (!this.shown) return;
    if (info.state >= 3) this.hurtPeople++;
    if (info.dead) this.deadPeople++;
    if (info.byPlayer && info.deliberate && info.state >= 3 && !this.out.end) { this.out.end = "people"; this.endT = 0; }
    if (info.state >= 3) this._stop(RED.people, "People have been hurt beside the track. Take it slowly back to the pits.", 2.2);
  }

  /**
   * A rival has crashed at v [m/s] against something whose surface points along (nx, nz), away from it. Returns
   * { rank, level, condition, fire }: rank 3 and more is for markHurt() and the next race.
   */
  rival(index, { v = 0, nx = 0, nz = 0, yaw = 0, kind = 1, tick = 0, z = 0, narrow = false, name = "" } = {}) {
    const h = this.rivals[index % RIVALS], b = this._blow, s = Math.sin(yaw), c = Math.cos(yaw), l = Math.hypot(nx, nz);
    let ahead = (nx * s + nz * c) / (l || 1) * v, left = (nx * c - nz * s) / (l || 1) * v; // the change of velocity points along the normal
    if (l < 0.05) { const u = this._u(tick + 7, index) * 2 - 1; ahead = -0.55 * v * Math.cos(u * 1.3); left = 0.55 * v * Math.sin(u * 1.3); kind = 9; } // two cars: each takes about half, somewhere at the front or the flank
    Object.assign(b, { tick, front: Math.max(0, -ahead), rear: Math.max(0, ahead), side: Math.abs(left), left: left < 0, up: 0, roof: 0, kind, z, narrow, high: false, mass: 0 });
    h.hit(b);
    const cond = this._rc[index % RIVALS]; (this.shown ? conditionOf : mildCondition)(h, cond);
    // Nobody knows anything before the medics have looked at him
    if (name && h.rank >= 2 && this.shown) this._queue.push({ at: this.t + 34 + 20 * this._u(tick, index), line: "", who: h, name });
    this.worstRival = Math.max(this.worstRival, h.rank);
    if (h.rank >= 3) this._stop(this.shown ? RED.driver : RED.accident, "There has been a bad accident. Take it slowly back to the pits.", 1.8);
    return { rank: h.rank, level: h.level, condition: cond, fire: fuelFire(b, this.track, index + 1) };
  }
  _u(tick, index) { return chance(seedOf(this.track), tick, index + 1, 60); }
  /** For rescue.notify("wreck", ...) once his car has stopped. */
  rivalCondition(index) { const h = this.rivals[index % RIVALS]; return h.blows ? this._rc[index % RIVALS] : undefined; }
  /** What the radio says about him once the medics have seen him. "" if nobody would ask. */
  news(index, name) { const h = this.rivals[index % RIVALS]; return this.shown && h.blows && h.speed > 9 ? newsOf(h, name) : ""; }

  _stop(why, line, wait) {
    if (this.out.red) return;
    this.out.red = why; if (this.race) this._queue.push({ at: this.t + wait, line });
  }

  /**
   * s: speed [m/s], flames and smoke at the seat (heatAt), out: the driver has left the car, care: CARE of injury.js for
   * whoever is with him, upsideDown.
   */
  frame(dt, s = {}) {
    const h = this.you, o = this.out;
    this.t += dt; o.say = "";
    o.fire = this._shut ? 0 : o.fire; this._shut = o.fire > 0; // given for one frame
    if (this.flash > 0) this.flash -= dt;
    const inside = !s.out, flames = Math.max(s.flames || 0, this.flash > 0 ? Math.min(1, this.flash / 1.5) * 0.9 : 0);
    const was = h.rank;
    if (inside && dt > 0) h.heat(dt, flames, s.smoke || 0);
    if (h.blows || h.burn > 0) h.time(dt, s.care ?? CARE.NONE);
    if (h.rank > was && this.since < 0) this.since = this.t;
    (this.shown ? conditionOf : mildCondition)(h, this.condition);

    this.still = (s.speed || 0) < 1.2 ? this.still + dt : 0;
    const rank = h.rank, since = this.since < 0 ? 0 : this.t - this.since, grave = rank >= 3 || !h.awake && h.blows > 0;
    // Nobody drives on with a broken arm; whoever is unconscious lets go at once, not when the car has stopped
    // and stays off the pedals if the car rolls on once more.
    this._let ||= h.blows > 0 && rank >= 2 && this.still > 0.3;
    o.cut = !!o.end || h.blows > 0 && (!h.awake || rank >= 4 || this._let);
    o.over = !!o.end || rank >= 2 && (this.still > 1 || since > 6) || !h.awake && h.out === Infinity && since > 3;
    o.wide = !this.shown || !grave && !o.end ? 0 : o.end ? 1 : since < 0.9 ? 0 : since < 7 ? 1 : 2;
    const want = !this.shown ? 0 : o.end ? 1 : !h.awake && h.blows ? 1 : grave ? clamp(1.2 - since / 14, 0.35, 1) : 0;
    o.narrow += clamp(want - o.narrow, -0.4 * dt, 4 * dt);
    const hush = this.shown && (grave || this.hurtPeople > 0 || this.worstRival >= 3) ? 1 : 0;
    o.silent += clamp(hush - o.silent, -0.2 * dt, 0.6 * dt);
    o.solemn = grave || this.hurtPeople > 0 || this.worstRival >= 3 || !!o.end;
    if (rank >= 3) this._stop(this.shown ? RED.you : RED.accident, "", 0);
    // The picture closes from the edges: a little when he passes out, altogether when the session is over
    if (o.end) this.endT += dt;
    const dark = o.end ? clamp(this.endT / 1.2, 0, 1) : this.shown && h.blows && !h.awake && since < 9 ? 0.55 : 0;
    o.black = o.end ? dark : o.black + clamp(dark - o.black, -0.5 * dt, 2.5 * dt);
    for (let i = 0; i < this._queue.length; i++) if (this.t >= this._queue[i].at) { const q = this._queue[i]; o.say = q.who ? newsOf(q.who, q.name) : o.over || rank >= 3 ? q.line.replace(/ Take it slowly.*$/, "") : q.line; /* he drives nowhere himself */ this._queue.splice(i, 1); break; }
    return o;
  }

  /** At most two lines about you, for the result page or beside the car. */
  lines() {
    if (this.out.end) return [SESSION_OVER.line];
    const l = verdict(this.you, { race: this.race, shown: this.shown });
    if (l.length < 2 && this.race && this.out.red && this.out.red !== RED.you) l.push(`The race was stopped because ${this.out.red}`);
    return l.slice(0, 2);
  }
}
