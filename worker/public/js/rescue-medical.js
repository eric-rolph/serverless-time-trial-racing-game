/**
 * rescue-medical.js — what happens to a hurt driver: he is helped out, carried to the ambulance, cut free, or is lost.
 *
 *   const medical = new MedicalStage({ THREE, rescue, crowdLife, applyWorldAtmosphere })      rescue.js makes it
 *   medical.takes(sc)             rescue.js, for every scene and frame: true while the scene is played here
 *   medical.step(dt)              crowd-life.js, once a frame before the people are posed
 *   medical.camera(camera, dt, place)  app.js, when the player has left his car: places the camera and returns true, or leaves it alone.
 *                                 place: another accident to look at first. Without a hurt driver wreck-view.js does it
 *   medical.lampMoved()           app.js, once a frame: 1 after a cut (the floodlight belongs to medical.lamp now), 2 when it is over
 *   medical.quiet                 true while nothing but one plain line belongs on the screen
 *   medical.reset()               a restart, at any moment
 *
 * A scene is a row of shots, as a television director cuts them (medical-scenes.js). Between two shots time may have
 * passed and people stand where they are needed; within a shot nobody appears, vanishes or jumps. Presentation only:
 * nothing in here is read by the simulation, and the same crash always leads to the same scene.
 */
import { AT, BONES, kit as K3 } from "./driver-figure.js";
import { bodyCapsules, nearCar } from "./crew-space.js";
import { Person, clamp, ease, mix } from "./medical-people.js";
import { MedicalKit, PARTS } from "./medical-kit.js";
import { SCENES } from "./medical-scenes.js";
import { ahead } from "./medical-ride.js";
import { BodyRoom } from "./medical-room.js";
import { glovePose, seatHelmet } from "./medical-gloves.js";
import { WreckView } from "./wreck-view.js";
import { IncidentSight } from "./rescue-sight.js";
import { Withdrawal } from "./rescue-withdrawal.js";

export const KIND = Object.freeze({ SHAKEN: "shaken", HELPED: "helped", CARRIED: "carried", UNCONSCIOUS: "unconscious", LOST: "lost" });
const RIDE = 0.30;                 // the origin of a racing car above the ground
const V_IDLE = 0, V_IN = 1, V_PARKED = 2, V_OUT = 3;
const FIRE_LIMIT = 75, FLARE = 3.5;  // s: how long the medics wait for a fire at most, and how long a new one lives while they are there
const _from = [0, 0, 0], _jet = [0, 0, 0];
const SENT = [1.0, 0.4, 1.6, 0.8]; // the medical car first
const CROWD_KINDS = { shaken: 0, helped: 1, carried: 1, unconscious: 1, lost: 2 };
const _helmet = [0, 0, 0], SHELL_CENTER = [0, 0.045, 0.005];

// ---------------------------------------------------------------- which scene
const mixBits = (h, v) => { h = Math.imul(h ^ (v | 0), 0x5bd1e995); h ^= h >>> 15; return Math.imul(h, 0x27d4eb2d) >>> 0; };
/** 0..1 from what the simulation left behind: where the car lies. The same crash gives the same numbers. */
export function dice(seed, x, z) {
  let h = mixBits(mixBits(seed >>> 0 || 7, Math.round(x * 64)), Math.round(z * 64));
  return () => { h = (h + 0x6D2B79F5) >>> 0; let t = Math.imul(h ^ h >>> 15, 1 | h); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}
/**
 * What happens to somebody in this condition (conditionOf() of injury.js). Nobody who may have hurt his neck or his back is
 * pulled out: he waits for the stretcher. Returns null when he needs no help.
 */
export function chooseScene(c, u = Math.random, o = {}) {
  if (!c || typeof c !== "object" || !c.level || c.level === "unhurt") return null;
  const k = { kind: KIND.SHAKEN, arm: c.arm | 0, leg: c.leg | 0, dizzy: false, chest: false, trapped: !!c.trapped, burned: !!c.burned, upside: !!o.upside, fire: !!o.fire, take: 0, thumb: false,
    part: c.part || "", first: c.first || "", later: !!c.later, bleeds: !!c.bleeds, quick: false };
  const a = u(), b = u();
  k.dizzy = c.name === "dizzy"; k.chest = c.name === "winded";
  if (c.level === "dead" || c.name === "dead") k.kind = KIND.LOST;
  else if (c.awake === false) k.kind = KIND.UNCONSCIOUS;
  else if (c.exit && c.level !== "bruised") { // injury.js says how he leaves the car
    k.kind = c.exit === "cut" || c.exit === "at once" || c.exit === "board" ? KIND.CARRIED : c.exit === "helped" || k.arm || k.leg || k.dizzy ? KIND.HELPED : KIND.SHAKEN;
    k.quick = c.exit === "at once"; k.trapped = c.exit === "cut" || k.trapped;
  } else if (c.level === "critical") k.kind = KIND.UNCONSCIOUS;
  else if (c.level === "serious" || c.collar && !k.dizzy || c.trapped) k.kind = KIND.CARRIED;
  else if (c.level === "hurt") k.kind = c.walk === false && !k.leg && !k.arm ? KIND.CARRIED : KIND.HELPED;
  k.take = a < 0.5 ? 0 : 1;
  k.thumb = b < 0.45 && (k.kind === KIND.CARRIED || k.kind === KIND.HELPED && !k.dizzy);
  if (k.arm === 1 && k.leg === 0 && k.thumb) k.thumb = b < 0.3;
  return k;
}

// ---------------------------------------------------------------- small arithmetic
const RB = [0.12, 0.15, 0.16, 0.09]; // head, chest, hips, between the knees
const _v = new Float64Array(3), _w = new Float64Array(3), MOUTH = [0, 0.035, 0.115], PIECE = PARTS.indexOf("PIECE"),
  HULL = [[-0.70, -0.22], [0.70, -0.22], [0.74, 0.12], [0.62, 0.30], [0.33, 0.74], [-0.33, 0.74], [-0.62, 0.30], [-0.74, 0.12]]; // across the car, for hands

const APART = [[1, 0], [0, 1.2], [0, -1.2], [-0.8, 1.2], [-0.8, -1.2], [-1, 0]]; // where else to start when somebody is there already: along the way, to the side
export class MedicalStage {
  constructor({ THREE = null, rescue, crowdLife, applyWorldAtmosphere = null }) {
    this.rescue = rescue; this.crowd = crowdLife; this.T = THREE;
    this.kit = THREE ? new MedicalKit({ THREE, applyWorldAtmosphere }) : null;
    if (this.kit) rescue.root?.add(this.kit.mesh);
    this.people = Array.from({ length: 12 }, (_, i) => new Person(i)); this.cast = new Map();
    this.bed = { on: false, x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0, cover: false, sheet: false, blocks: false };
    this.eye = { on: false, x: 0, y: 0, z: 0, lx: 0, ly: 0, lz: 0, fov: 40, cut: false, name: "" };
    this.lamp = { x: 0, y: 0, z: 0, lx: 0, ly: 0, lz: 0 }; this._lit = 0;
    this.at = { ox: 0, oy: 0, oz: 0, yaw: 0, c: 1, s: 0, side: 1 };
    this.home = { ...this.at };
    this.events = []; this.each = []; this._eventAt = 0;
    this.room = { ground: (x, z) => this.ground(x, z), out: () => {}, keeps: (x, z) => this.at.oz !== this.home.oz || this.at.ox !== this.home.ox || Math.abs(x) > (Math.abs(z) < 0.85 ? 0.74 : 1.0) || Math.abs(z) > 2.9,
      way: (p) => this._way(p), inside: (p, P, x, z, arm = -1) => this._inside(p, P, x, z, arm), knee: (p) => this._inWreck(p.x + 0.32 * Math.sin(p.yaw), p.z + 0.32 * Math.cos(p.yaw), 0.05), near: (p) => { this.world(p.x, 0, p.z, _v); return Math.hypot(_v[0] - this.sc.pos.x, _v[2] - this.sc.pos.z) < 3.4; } };
    this._caps = new Float64Array(16 * 7); this._path = new Float64Array(24); this._spots = Array.from({ length: 13 }, () => new Float64Array(16)); this._set = 0;
    /** The app is told what is said: { who: "doctor" | "marshal" | "driver" | "pit", text }. */
    this.onSay = null;
    this.bodies = new BodyRoom(this); this.camOn = false; this.view2 = new WreckView(this);
    this.incident = new WreckView(this); this.foreground = new IncidentSight(); this._clear();
  }
  _clear() {
    this.wheelAt = null; this.landingRetries = 0;
    this.withdrawal = null; this._spray = 0;
    this.live = false; this.sc = null; this.van = null; this.pick = null; this.shots = null; this.k = -1; this.t = 0; this.age = 0; this.over = false; this.d = 0;
    this.actor = null; this.m = null; this.hidden = false; this.collar = false; this.mask = false; this.seated = true;
    this.lies = null; this.line = ""; this.told = this.near = this.due = false; this.starts = null; this.hush = 0; this.leaving = null; this.staged = false; this.vans = null; this.waited = 0;
    this.events.length = this.each.length = 0; this._eventAt = 0; this.seatedIn = null; this.rescue?.riders?.guest(null);
    this._still = -1; this._look = this._shut = 0;
    this.eye.on = false; this.bed.on = this.bed.cover = this.bed.sheet = this.bed.blocks = false;
  }
  get active() { return this.live; }
  get quiet() { return this.live && this.sc?.byPlayer === true && this.pick.kind !== KIND.SHAKEN || this.live && this.camOn; }
  get kind() { return this.live ? this.pick.kind : ""; }
  setPrewarm(on, at) { this.kit?.setPrewarm(on, at); }
  /**
   * The line that stands on the screen: only what somebody can know by now. Nobody has a diagnosis while he still sits in
   * the wreck, and nobody is in hospital before the ambulance has left. after: the Aftermath of this car.
   */
  word(after) { return this.known(after)?.join(". ") ?? ""; }
  /** The same line by line, for the pause page. null: no accident is being looked after. */
  known(after) {
    const sc = this.live ? this.sc : this.rescue.scenes?.find((s) => s.on && s.byPlayer);
    if (!sc) return null;
    if (this.live) {
      if (this.k === 0 && !this.near) for (const p of this.people) if (p.actor && p.used && p.shown && p.v < 0.3 && Math.hypot(p.x, p.z) < 2.1) this.near = true; // seen, not only heard
      this.near ||= this.said === sc; // it stood there already
      if (this.shot?.later && this.t < 3.4) return [this.shot.later];
      this.told ||= (this.shot?.tells ?? (this.k > 2 ? 2 : 1)) >= 2; // once known it stands, whatever the next picture shows
      const you = after?.you, lost = you?.rank === 5 || you?.rank === 4 && you.cause === "blow"; // the result knows it from the hit on, the doctors fight on until the ambulance has left
      if (!this.told || lost && this.pick.kind !== KIND.LOST) return [this.k > 0 ? "The doctors are with you" : this.near ? "The marshals are with you" : "Help is on the way"];
    }
    else if (!sc.medicalDone && !sc.driverOut) { if (sc.arrived) this.said = sc; return [sc.arrived ? "The marshals are with you" : "Help is on the way"]; }
    const all = after?.lines?.() ?? [], left = !this.live && sc.medicalDone;
    const list = (left ? all : all.map((s) => s.replace(/\.?\s*You are in hospital.*$/i, ""))).filter(Boolean);
    return list.length || !this.live ? list : ["The doctors are with you"];
  }

  // ---------------------------------------------------------------- beginning and end
  /** Is this scene of rescue.js played here? Asked every frame before it does anything itself. */
  takes(sc, dt) {
    if (this.starts) { if (this.starts !== sc) return false; if (this.seen-- > 0) return true; this._cut(); return this.live; }
    if (this.live) {
      if (this.sc !== sc) return false;
      if (sc.standDown) { this.reset(); return false; }
      if (this.over) { this._release(); return false; }
      if (sc.burning) this._flare(sc, dt);
      else this._spray = 0;
      this._vehicles(dt);
      return true;
    }
    if (sc.medicalDone > 0 && sc.t < sc.medicalDone) sc.medicalDone = 0; // the same object, another accident
    if (sc.medicalDone || !sc.hasCar || sc.pack || sc.begun || sc.driverDone || !this.crowd?.casualties?.shown) return false;
    if (sc.byPlayer && !this.rescue.runOverNow || sc.t < 0.3) return false;
    const c = sc.condition;
    if (!c || !c.level || c.level === "unhurt" || this.waits(sc)) return false;
    if (sc.byPlayer && this.camOn && this.seen > 0) { this.due = true; this.starts = sc; return true; } // with the next picture
    return this._begin(sc);
  }
  /** The fire first: nobody is lifted out of flames, and nobody may start anything else with him meanwhile. */
  waits(sc) {
    const c = sc.condition;
    if (sc.medicalDone || !(sc.burning || sc.damp > 0) || sc.t > FIRE_LIMIT || !c?.level || c.level === "unhurt" || c.level === "bruised") return false;
    return !!this.crowd?.casualties?.shown && (!sc.byPlayer || this.rescue.runOverNow);
  }
  // A crew can already be beside the ambulance beyond the wreck's
  // search radius. Keep both the active route and its return point safe.
  byFire(f) {
    const r = Math.max(4, (f.radius || 1.4) + 1.5);
    for (const p of this.people) if (p.used && p.shown && p.actor && Math.hypot(p.actor.x - f.pos.x, p.actor.z - f.pos.z) < r) return true;
    if (this.withdrawal) for (const q of this.withdrawal.team) {
      this.world(q.x, q.y, q.z);
      if (Math.hypot(_w[0] - f.pos.x, _w[2] - f.pos.z) < r) return true;
    }
    return false;
  }
  /**
   * It burns (again) while people are with him: another car hit the wreck, or fuel reached something hot. The car's own
   * extinguisher goes off over the engine, whoever stands by with one in his hands uses it, and the flames are out in seconds.
   */
  _flare(sc, dt) {
    const fx = this.rescue.effects;
    this._spray += dt;
    // Never let go of a patient mid-transfer. Keep the team moving
    // together and give a fire under a loaded team priority knockdown.
    const f = sc.fireAt;
    let carrying = this.shot?.steadyHands || this.shot?.pushers || this.actor?.st.out && !this.lain && !this.hidden;
    let threatened = false, exposed = false;
    for (const p of this.people) if (p.actor && p.used && p.shown) {
      carrying ||= p.liftingBed || p.supportsShoulder || p.beside;
      for (const h of sc.flames) {
        const d = Math.hypot(p.actor.x - h.pos.x, p.actor.z - h.pos.z);
        exposed ||= d < (h.radius || 1.4) + .65;
        threatened ||= d < Math.max(4, (h.radius || 1.4) + 1.5);
      }
    }
    if (this.withdrawal || !carrying && threatened) {
      this.due = false;
      (this.withdrawal ??= new Withdrawal(this)).alert(this, sc);
    }
    const duration = carrying && exposed ? .55 : FLARE;
    if (!sc.fireId) sc.sprayT += dt * 14 / duration; // rescue.js puts out a car without an engine bay of its own after 14
    const step = this._spray;
    if (step < 0.045) return; // effects.js has its own limit
    this._spray = 0;
    if (sc.fireId) fx?.suppressWorldFire?.(sc.fireId, step / duration); else if (sc.byPlayer) fx?.suppressEngineFire?.(step / duration);
    if (carrying && exposed) for (const h of sc.flames) if (h.id !== sc.fireId && this.byFire(h)) {
      if (h.id) fx?.suppressWorldFire?.(h.id, step / duration);
      else if (sc.byPlayer) fx?.suppressEngineFire?.(step / duration);
    }
    if (!fx?.emitExtinguisherSpray) return;
    const s = Math.sin(sc.yaw), c = Math.cos(sc.yaw); let by = null, near = 7.5;
    for (const p of this.people) if (p.actor && p.used && p.shown && p.load && p.holds === "EXTINGUISHER") { this.world(p.x, p.y, p.z); const d = Math.hypot(_w[0] - f.x, _w[2] - f.z); if (d < near) { near = d; by = p; } }
    if (by && (this._turn = !this._turn)) {
      this.world(by.x, by.y + 1.02, by.z); const k = 0.45 / Math.max(near, 0.6); _w[0] += (f.x - _w[0]) * k; _w[2] += (f.z - _w[2]) * k; // the nozzle, an arm's length before him
      _from[0] = _w[0]; _from[1] = _w[1]; _from[2] = _w[2]; _jet[0] = f.x - _w[0]; _jet[1] = f.y - _w[1]; _jet[2] = f.z - _w[2];
      fx.emitExtinguisherSpray(_from, _jet, 1.15, sc.gy);
    } else {
      _from[0] = f.x + s * 0.35; _from[1] = f.y + 0.1; _from[2] = f.z + c * 0.35; _jet[0] = -s * 0.5; _jet[1] = 0.35; _jet[2] = -c * 0.5;
      fx.emitExtinguisherSpray(_from, _jet, 0.7, sc.gy);
    }
  }
  /** He has tried and cannot get out of this car by himself, whatever is wrong with him: he is fetched. False: nobody can come. */
  fetch(sc) {
    if (!this.live && (sc.burning || sc.damp > 0) && sc.t < FIRE_LIMIT) return true; // not into the flames: they are put out first
    if (this.live) return this.sc === sc || sc.t < 400; // one after the other
    if (sc.medicalDone || !sc.hasCar || sc.pack || !this.crowd?.casualties?.shown) return false;
    const c = sc.condition, R = this.rescue;
    R.drivers.end(sc.index); sc.begun = false; sc.drv = null;
    if (!c?.level || c.level === "unhurt" || c.level === "bruised") sc.condition = { ...c, level: "hurt", name: "hurt", awake: true, walk: true, arm: 0, leg: 0 };
    if (this._begin(sc)) return true;
    R._begin(sc); return false;
  }
  _begin(sc) {
    const R = this.rescue, D = R.drivers;
    if (!D?.actors || !this.crowd) return false;
    // There is one close-up team. Keep ordinary responders with an
    // inaccessible rival rather than reserving that team for the whole race.
    if (!sc.byPlayer) {
      const h = this._hangs(sc);
      if (h && !this._landing(sc, h)) return false;
    }
    const u = dice(this.crowd.casualties?.trackId || 1, sc.pos.x, sc.pos.z), pick = chooseScene(sc.condition, u, { upside: sc.upside, fire: sc.burning || sc.carFire });
    if (!pick || !SCENES[pick.kind]) return false;
    R._begin(sc);
    if (!sc.begun) return false;
    this._clear(); this.live = true; this.sc = sc; this.pick = pick; this.u = u; this.seed = 1 + Math.floor(u() * 9973);
    sc.staged = true; // rescue.js keeps its own people away
    for (const c of R.crew) if (c.scene === sc && c.phase !== 0) { if (c.h >= 0) R.cast?.castRelease?.(c.h, true); R.space.drop?.(c.id); c.clear(); }
    sc.jobs.fill(null);
    // the driver: his own body goes on being drawn by driver-scene.js, but he does what is said here
    const a = this.actor = D.actors[sc.index]; this.m = a.m;
    a.it = null; a.update = () => {}; this._owned = a;
    this._frameOfCar(); this.side = this._roomBeside(a.side); this._frameOfCar(); this.home = { ...this.at };
    a.side = a.st.side = this.side; a.st.phase = "with the medics"; a.st.wants = "nothing";
    this.shots = SCENES[pick.kind](this, pick, u);
    const dead = pick.kind === KIND.LOST, F = this.crowd.figures; if (F && !F.ready) F.load?.(); // the faces, before the camera comes close
    if (CROWD_KINDS[pick.kind]) this.crowd._somebodyHurt?.(sc.pos.x, sc.gy, sc.pos.z, false);
    this._dead = dead;
    this._next();
    return true;
  }
  /** Back to rescue.js: he is on his way to the hospital, the car can be fetched. */
  _release() {
    const sc = this.sc, R = this.rescue, w = R.wreckPose[sc.index];
    this._sendHome();
    for (const p of this.people) this._drop(p);
    this.kit?.hideAll();
    sc.staged = false; sc.medicalDone = sc.t; sc.medDone = sc.driverDone = sc.driverOut = true; sc.driver = 3; sc.driverT = 0; sc.okSent = true;
    w.driverOut = true; w.carIndex = sc.carIndex; w.byPlayer = sc.byPlayer;
    for (const v of sc.vehicles) if (v) { v.staged = false; if (v.kind === "firePickup" && v.state === V_PARKED) v.crewOut = 0; }
    if (this.actor) { const a = this.actor; a.absent = true; a.draw = () => { if (a.fig) a.fig.mesh.visible = false; }; Object.assign(a.st, { out: true, clearOfCar: true, done: true, phase: "in the car" }); this._gone = a; this._owned = null; }
    this._lit = 2; if (this._dead) this.crowd._somebodyHurt?.(sc.pos.x, sc.gy, sc.pos.z, true); else this.crowd._hurtOver?.();
    const g = this._gone; this._clear(); this._gone = g; this.camOn = false;
  }
  /** The driver belongs to driver-scene.js again. */
  _handBack() {
    for (const a of [this._owned, this._gone]) if (a) { delete a.update; delete a.draw; a.absent = false; }
    this._owned = this._gone = null;
  }
  /** rescue.js lets go of this scene. */
  leave(sc) { if (this.live && this.sc === sc) this.reset(); else if (this._gone && this._gone.slot === sc.index) this._handBack(); }
  /** Everything gone at once: a restart in the middle of any shot. */
  reset() {
    this.said = null;
    for (const p of this.people) this._drop(p);
    this.kit?.hideAll(); this._handBack();
    for (const v of this.rescue.vehicles) v.staged = false;
    this._clear(); this.camOn = false; this.view2.reset(); this.incident.reset();
  }

  // ---------------------------------------------------------------- places
  _setFrame(ox, oy, oz, yaw, side = 1) { const A = this.at; A.ox = ox; A.oy = oy; A.oz = oz; A.yaw = yaw; A.c = Math.cos(yaw); A.s = Math.sin(yaw); A.side = side; }
  _frameOfCar() { const sc = this.sc; this._setFrame(sc.pos.x, sc.gy, sc.pos.z, sc.yaw, this.side || 1); }
  /** From the scene to the world: a place, into `o`. */
  world(x, y, z, o = _w) { const A = this.at, X = x * A.side; o[0] = A.ox + A.c * X + A.s * z; o[1] = A.oy + y; o[2] = A.oz - A.s * X + A.c * z; return o; }
  local(p, o = [0, 0, 0]) { const A = this.at, dx = p[0] - A.ox, dz = p[2] - A.oz; o[0] = (dx * A.c - dz * A.s) * A.side; o[1] = p[1] - A.oy; o[2] = dx * A.s + dz * A.c; return o; }
  worldYaw(yaw) { return this.at.yaw + yaw * this.at.side; }
  ground(x, z) { this.world(x, 0, z, _v); const y = this.rescue.ground(_v[0], _v[2]); return (Number.isFinite(y) ? y : this.at.oy) - this.at.oy; }
  /** Is there room to stand? Things of the circuit, not people. */
  free(x, z, r = 0.32) { this.world(x, 0, z, _v); return !this.rescue.plan.hit(_v[0], _v[2], r) && !this.crowd.casualties?.solids?.hit(_v[0], _v[2], r); }
  /** The side he comes out on: where most people find a place, else the one he had chosen himself. */
  _roomBeside(own) {
    let best = own || 1, most = -1;
    for (const s of [own || 1, -(own || 1)]) {
      this._setFrame(this.sc.pos.x, this.sc.gy, this.sc.pos.z, this.sc.yaw, s); let n = 0;
      for (const x of [1.0, 1.6, 2.4, 3.2]) for (const z of [-1.4, -0.5, 0.4, 1.3, 2.4]) if (this.free(x, z)) n++;
      if (n > most + 2) { most = n; best = s; }
    }
    return best;
  }

  // ---------------------------------------------------------------- people
  /** Somebody by name. The same name is the same person all through the scene. */
  who(name, role = "MARSHAL", look = -1) {
    let p = this.cast.get(name);
    if (!p) {
      p = this.people.find((q) => !q.actor && !q.name0); if (!p) return this._nobody ??= new Person(99);
      const seed = this.seed * 13 + this.cast.size * 7 + 1;
      this.world(0, 0, 0); const a = this.crowd._care(role, _w[0], _w[1], _w[2], 0, seed, look);
      p.clear(); if (a) { this.crowd._take(a, 2); a.shown = false; } p.join(a, (seed * 0.6180339) % 1); p.name0 = name; p.role = role; this.cast.set(name, p);
    }
    p.used = true;
    return p;
  }
  _drop(p) {
    if (p.actor?.active && p.actor.taken) {
      p.actor.brace = false;
      this.crowd._giveBack(p.actor, true);
    }
    if (p.name0) this.cast.delete(p.name0);
    p.name0 = ""; p.clear();
  }
  prop(p, name) { p.load = !!name; p.holds = name || ""; if (p.actor) this.crowd._handProp(p.actor, name ? this.crowd.casualties.props[name] : null, false); return p; }
  _write(p) {
    const a = p.actor;
    if (!a || !a.active) return;
    const A = this.at, m = A.side < 0; this.world(p.x, p.y, p.z);
    a.x = _w[0]; a.y = _w[1]; a.z = _w[2]; a.yaw = a.faceYaw = this.worldYaw(p.yaw); a.lift = 0; a.spin = 0; a.moving = false; a.speed = 0; a.lookMode = 0; a.shown = p.shown;
    // Resolve a moving target once per step. The face will finish
    // tracking it after the body, feet and neck have all been posed.
    a.balance = p.balance;
    a.fixation = p.looking ? this.world(p.sight[0], p.sight[1], p.sight[2],
      p.eyes ??= new Float64Array(3)) : null;
    if (a.tread) {
      a.tread.fixedLift = p.onCar || p.liftingBed;
      a.tread.liftingBed = !!p.liftingBed;
      a.tread.openKnee = p.onCar ? (m ? p.openKnee : -p.openKnee) : 0;
    }
    p.write(p.out, m, this.bodies.C[p.id]);
    a.own = true; a.posed = false; a.ownPose.set(p.out); a.ownRate = 1e5; a.exact = p.tight;
    // The pushers already lean in with their steps. Another swing of the
    // shoulders after solving the grips would pull each palm off its bar.
    if (this.shot?.pushers?.includes(p)) a.brace = p.hands[0].on || p.hands[1].on;
    for (let i = 0; i < 2; ++i) {
      const h = p.hands[i];
      const center = this.helmetCenter(h);
      const body = h.shape === "RIM" ? this.crowd.figures?.rows[a.fig]?.body : undefined;
      p.shapes[m ? 1 - i : i] = glovePose(p, i, this._shape(p, i), center, body, this);
    }
    a.hands = p.shapes;
  }

  // ---------------------------------------------------------------- the driver, told for a car he leaves to the left
  supportHelmet(a, torso) {
    const p = this.cast.get("aid");
    if (a !== p?.actor) return;
    for (let i = 0; i < 2; i++) {
      const h = p.hands[i];
      if (this.holdsHelmet(h)) seatHelmet(a, torso, this._i(i), this.m.frames[AT.HELMET], h, p.dt);
    }
  }
  holdsHelmet(h) {
    return h.on && h.fn?.anchor === AT.HEAD && h.shape === "FLAT" &&
      this.m?.props.helmet.on && this.m.props.helmet.f === AT.HEAD;
  }
  helmetCenter(h) {
    if (!this.holdsHelmet(h)) return null;
    this.m.frames[AT.HELMET].out(_v, SHELL_CENTER);
    return this.local(_v, _helmet);
  }
  _flip(p) { const s = this.at.side; return s > 0 ? p : [-p[0], p[1], p[2]]; }
  _mate(f) { if (this.at.side > 0) return f; return f === AT.HAND_L ? AT.HAND_R : f === AT.HAND_R ? AT.HAND_L : f === AT.HANG_L ? AT.HANG_R : f === AT.HANG_R ? AT.HANG_L : f === AT.KNEE_L ? AT.KNEE_R : f === AT.KNEE_R ? AT.KNEE_L : f; }
  _i(i) { return this.at.side > 0 ? i : 1 - i; }
  /** Places given for AT.WORLD are places of the scene. */
  _p(f, p) { if (f !== AT.WORLD) return this._flip(p); this.world(p[0], p[1], p[2], _v); return [_v[0], _v[1], _v[2]]; }
  _dir(f, d) { if (f !== AT.WORLD) return this._flip(d); const A = this.at, X = d[0] * A.side; return [A.c * X + A.s * d[2], d[1], -A.s * X + A.c * d[2]]; }
  dHand(i, f, p, fingers, palm, d = 0.6, o = {}) {
    const k = this._i(i), q = { ...o }; if (o.pole) q.pole = this._flip(o.pole); if (o.arc) q.arc = this._dir(f, o.arc);
    this.m.hand(k, this._mate(f), this._p(f, p), this._dir(f, fingers), this._dir(f, palm), d, q);
  }
  dRest(i, d) { this.m.rest(this._i(i), d); }
  dFoot(i, f, p, yaw, d = 0.6, o = {}) {
    const k = this._i(i), q = { ...o }; if (o.knee) q.knee = this._flip(o.knee); if (o.arc) q.arc = this._dir(f, o.arc); if (o.roll) q.roll = o.roll * this.at.side;
    this.m.foot(k, f, this._p(f, p), f === AT.WORLD ? this.worldYaw(yaw) : yaw * this.at.side, d, q);
  }
  dHips(f, p, yaw, lean, side = 0, d = 0.6, o = {}) { const q = { ...o }; if (o.arc) q.arc = this._dir(f, o.arc); this.m.pelvis(f, this._p(f, p), f === AT.WORLD ? this.worldYaw(yaw) : yaw * this.at.side, lean, side * this.at.side, d, q); }
  dBend(lean, side = 0, twist = 0, d = 0.6) { this.m.bend(lean, side * this.at.side, twist * this.at.side, d); }
  dLook(f, x, y, z, fast = 4, limit) { const p = this._p(f, [x, y, z]); this.m.lookAt(f, p[0], p[1], p[2], fast, limit); }
  dTilt(a, d) { this.m.tilt.to(a * this.at.side, d); }
  /** As he sits after the crash. bare: without wheel and head surround, belts open. */
  dSeat({ bare = false, awake = true, hands = "lap" } = {}) {
    const a = this.actor, m = this.m;
    a._car(); a.st.seated = true; a.st.out = false; m.hipsAuto = false; m.body.stiff = false; a._seat(); this.seated = true; this.lain = false;
    m.props.helmet.on = true; m.props.helmet.f = AT.HEAD; m.hood.to(1, 0); m.belts.to(bare ? 0 : 1, 0); m.lookFree(5); m.tilt.to(0, 0); m.eyes.to(awake ? 1 : 0, 0); m.alert.to(awake ? 1 : 0, 0); m.air.to(awake ? 0.8 : 0.05, 0);
    if (bare) { this._wheelDown(); m.props.headrest.on = false; }
    if (hands === "lap") a.lap(0); else if (hands === "chest") this.dArmsIn(0);
    if (!awake) { m.lookAt(AT.CAR, this.side * 0.5, -0.35, 1.0, 8); m.tilt.to(this.side * -0.16, 0); }
    this.warmDriver(24);
  }
  /** Arms laid across him, so that nobody has to hold them. */
  dArmsIn(d = 0.6, low = false) {
    const y = low ? -0.10 : 0.02;
    this.dHand(1, AT.CHEST, [0.055, y + 0.02, 0.150], [0.92, 0.18, 0.1], [0, -0.1, -1], d, { grip: "soft", pole: [-0.9, -0.6, -0.1], arc: [0, 0, 0.06] });
    this.dHand(0, AT.CHEST, [-0.050, y - 0.055, 0.165], [-0.92, 0.12, 0.1], [0, -0.1, -1], d + 0.05, { grip: "soft", pole: [0.9, -0.6, -0.1], arc: [0, 0, 0.08] });
  }
  /** On the bed, on his back. face: the helmet is off. */
  dLie({ face = false, arms = "in", awake = true, d = 0 } = {}) {
    const m = this.m, a = this.actor; a.st.seated = false; a.st.out = true; this.seated = false; this.lain = true;
    m.tuck.to(0, 0); m.anchor.to(0, 0); m.belts.to(0, 0); m.limp = 0; m.flight = null; m.crouch.to(0, 0);
    this._wheelDown(); m.props.headrest.on = m.props.cloth.on = false; this.bare(face);
    this._bedFrame();
    m.pelvis(AT.OTHER, [0, 0.112, 0.02], 0, -Math.PI / 2 + 0.03, 0, d); m.bend(0.04, 0, 0, d);
    for (let i = 0; i < 2; i++) { const s = i ? -1 : 1; m.foot(i, AT.OTHER, [s * 0.105, 0.085, 0.99], s * 0.0, d, { pitch: -Math.PI / 2 + 0.16, roll: -s * 0.26, knee: [s * 0.25, 0.1, 1] }); }
    if (arms === "in") this.dArmsIn(d, true);
    m.lookFree(3); m.alert.to(0, 0); m.eyes.to(awake ? 1 : 0, 0); m.air.to(awake ? 0.55 : 0.15, 0); m.tilt.to(0, 0);
    if (d <= 0) this.warmDriver(30);
  }
  // Only leave the wheel on the cockpit when it was set down there.
  // After the handoff it left with the marshal, even across camera cuts.
  _wheelDown() {
    const w = this.m.props.wheel, s = -this.side;
    w.on = !this.wheelAt;
    if (!w.on) return;
    w.f = AT.CAR;
    w.p[0] = s * 0.228; w.p[1] = 0.455; w.p[2] = 0.630;
    K3.euler(w.q, s * 0.35, 1.15, 0);
  }
  bare(on) { const m = this.m; if (on) { m.props.helmet.on = false; m.props.helmet.f = AT.WORLD; m.hood.to(0, 0); } else { m.props.helmet.on = true; m.props.helmet.f = AT.HEAD; m.hood.to(1, 0); } }
  /** On his feet at a place of the scene. */
  dStand(x, z, yaw, face = false) {
    const m = this.m, a = this.actor; a.st.seated = false; a.st.out = true; this.seated = this.lain = false;
    m.tuck.to(0, 0); m.anchor.to(0, 0); m.belts.to(0, 0); m.body.stiff = m.body.tight = m.body.close = false; m.flight = null; m.bend(0.05, 0, 0, 0); m.lookFree(5); m.tilt.to(0, 0); m.alert.to(1, 0); m.eyes.to(1, 0);
    this._wheelDown(); m.props.headrest.on = m.props.cloth.on = false; this.bare(face);
    this.world(x, 0, z, _v); m.place(_v[0], _v[2], this.worldYaw(yaw)); this.go = null; this.warmDriver(20);
  }
  /** He walks (or is walked) to a place at this speed. */
  dWalk(x, z, v) { this.world(x, 0, z, _v); this.go = { x: _v[0], z: _v[2], v, now: 0 }; }
  warmDriver(n) { for (let k = 0; k < n; k++) { this.actor._car(); this.m.update(1 / 60); } }
  _bedFrame() {
    const b = this.bed, F = this.m.frames[AT.OTHER], yaw = this.worldYaw(b.yaw), p = b.pitch * 0.5, h = yaw * 0.5; this.world(b.x, b.y, b.z, F.p);
    const sy = Math.sin(h), cy = Math.cos(h), sp = Math.sin(p), cp = Math.cos(p); const x = cy * sp, y = sy * cp, z = -sy * sp, w = cy * cp, r = b.roll * this.at.side * 0.5, sr = Math.sin(r), cr = Math.cos(r); F.q[0] = x * cr + y * sr; F.q[1] = y * cr - x * sr; F.q[2] = z * cr + w * sr; F.q[3] = w * cr - z * sr;
  }
  /** The bed as the ground lies there. */
  /** Is there room for a screen of 1.8 m on this line: nothing of the circuit, not the car, no piece of it? */
  screenFits(x, z, yaw) {
    const s = Math.sin(yaw), c = Math.cos(yaw), L = this.rescue._bits;
    for (let k = -3; k <= 3; k++) { const X = x + c * k * 0.3, Z = z - s * k * 0.3; if (!this.free(X, Z, 0.10) || this._inWreck(X, Z, 0.10)) return false; }
    if (L) for (let k = 0; k < L.length; k++) {
      const o = L[k]; if (!o || o.on === false || !Number.isFinite(o.x + o.z)) continue;
      const p = this.local([o.x, this.at.oy, o.z], this._l ??= [0, 0, 0]), dx = p[0] - x, dz = p[2] - z, a = Math.abs(dx * c - dz * s), b = Math.abs(dx * s + dz * c), r = Math.max(o.halfL || 0.3, o.halfW || 0.3);
      if (a < 0.95 + r && b < 0.12 + r) return false;
    }
    return true;
  }
  bedOnGround(x, z, up) { const b = this.bed, l = this.ground(x + 0.3, z), r = this.ground(x - 0.3, z), f = this.ground(x, z + 0.7), h = this.ground(x, z - 0.7); b.x = x; b.z = z; b.y = (l + r + f + h) / 4 + up; b.roll = Math.atan2(l - r, 0.6); b.pitch = -Math.atan2(f - h, 1.4); return b; }
  /** A place on the driver, for the hands of others: fn for Person.hand(). */
  on(f, x, y, z) {
    const o = [0, 0, 0], p = this._flip([x, y, z]), k = this._mate(f);
    const target = () => { this.m.frames[k].out(_v, p); return this.local(_v, o); };
    target.anchor = k;
    return target;
  }
  onBed(x, y, z) { const o = [0, 0, 0]; return () => { const b = this.bed, c = Math.cos(b.yaw), s = Math.sin(b.yaw); o[0] = b.x + c * x + s * z; o[1] = b.y + y - Math.sin(b.pitch) * z + Math.sin(b.roll) * x; o[2] = b.z - s * x + c * z; return o; }; }
  put(x, y, z) { const o = [x, y, z]; return () => o; }
  onCar(x, y, z) { return this.on(AT.CAR, x, y, z); } // a place on the car as it lies there, in its own axes
  bone(name) { const o = [0, 0, 0], b = BONES[name]; return () => this.local(this.m.body.pos[b], o); }
  face_() { return this.bone("head"); }

  // ---------------------------------------------------------------- what is told by the scenes
  do(t, fn) { this.events.push({ t, fn }); this.events.sort((a, b) => a.t - b.t); }
  every(fn) { this.each.push(fn); }
  say(who, text) { if (who !== "driver") this.near = true; const e = { who, text, byPlayer: this.sc?.byPlayer === true }; this.onSay?.(e); if (!this.onSay && e.byPlayer) this.rescue.drivers?.onRadio?.({ byPlayer: true, who: who === "driver" ? "driver" : "pit", text }); this.lastSaid = e; }
  /** The bent bar that lies over the cockpit: height, place and heading in the scene, kept from shot to shot. */
  wreckage() { this.piece = [0, 1.075, 0.10, 0]; this.pieceOn = true; return [...this.piece]; }
  onPiece(x, z, y = 0.02) { const o = [0, 0, 0]; return () => { const p = this.piece; o[0] = p[0] + x; o[1] = p[1] + y; o[2] = p[2] + z; return o; }; }
  /** His helmet between the hands of somebody who stands there. */
  helmetIn(p) { this.keeper = p; }
  kitSet(name, x, y, z, yaw = 0, size = 1) { this.world(x, y, z); this.kit?.set(name, _w[0], _w[1], _w[2], this.worldYaw(yaw), size); }

  _next() {
    // A set-down is only allowed between shots. If the second shot has
    // nowhere to go, keep the attendants at their posts and try again.
    const h = this.k === 0 && this.shots.length > 1 && this._hangs();
    if (h && !this._landing(this.sc, h)) {
      if (!this.sc.byPlayer && ++this.landingRetries >= 6) {
        // A new blockage since dispatch. Hand the still-seated rival
        // back to the ordinary scene without claiming a successful lift.
        const sc = this.sc, R = this.rescue;
        sc.staged = false;
        for (const v of sc.vehicles) if (v) v.crewOut = 0;
        R._endDriver(sc); // includes leave() and releases this cast
        R._begin(sc);
        return;
      }
      this.d = this.t + 1.5;
      return;
    }
    if (this.shot?.pushers) for (const p of this.shot.pushers) if (p.actor) p.actor.brace = false;
    this.k++;
    if (this.k >= this.shots.length) { this.over = true; return; }
    for (let k = 0; k < 4; k++) if (this.sc.vehicles[k]?.state === V_IN && (k !== 3 || this.k > 1)) this.arrive(k);
    if (this.k > 1 && this.sc.upside) this._onWheels(); else if (h) this._setDown(h);
    this.t = 0; this.events.length = this.each.length = 0; this._eventAt = 0; this.go = this.seatedIn = null;
    for (const p of this.people) { p.liftingBed = p.bracing = p.supportsShoulder = p.besideSill = p.used = p.behind = p.late = p.beside = false; if (p.actor) this.prop(p, null); for (const h of p.hands) h.clear(); p.lookFn = null; p.onEnd = null; }
    this.kit?.hideAll(); this.bed.on = this.bed.cover = this.bed.sheet = this.bed.blocks = this.collar = this.mask = this.pieceOn = false; this.sparks = 0; this.drip = this.keeper = null; this.bed.pitch = this.bed.roll = 0; this.dYaw = undefined; if (this.m) this.m.gazeX = 0;
    Object.assign(this.at, this.home); this._set = 0;
    const shot = this.shots[this.k], r = shot.play(this) || {};
    this.d = r.d ?? shot.d ?? 8; this.shot = r; r.name = shot.name;
    this.room.steadyHands = !!r.steadyHands;
    for (let k = 0; k < this.each.length; k++) this.each[k](0, 1e-3);
    if (!this.hidden) this.warmDriver(3); // he sits or lies as this shot wants him before anybody reaches for him
    if (this.lain) this._bedFrame();
    this._kit();
    this._himself();
    for (const p of this.people) if (p.actor) { if (p.used) { this._keepOff(p); p.settle(this.room); if (!p.late && p.shown) this._placed(p); } else { p.shown = false; p.actor.shown = false; } }
    this.bodies.settle(this.people);
    for (const p of this.people) if (p.actor && p.used) { p.actor.tread?.reset(); this._write(p); if (p.v > 0.6 && p.wayN) this._onTheMove(p); } // everybody stands anew: no feet left where the last shot had them
    this._aim(r);
    this._since(r);
  }
  /** He walks or runs when the picture begins: his feet are in the middle of a stride, not together under a body that has left already. */
  _onTheMove(p) {
    const dx = p.way[p.wayI * 2] - p.x, dz = p.way[p.wayI * 2 + 1] - p.z, d = Math.hypot(dx, dz); if (!(d > 0.05) || !this.crowd._runIn || !p.actor.tread) return;
    const a = p.actor, x = a.x, z = a.z; this.world(p.x + dx / d, 0, p.z + dz / d); this.crowd._runIn(a, (_w[0] - x) * p.v, (_w[2] - z) * p.v);
  }
  /** The side they push from, in the scene: the car comes over away from it. */
  pushSide() { if (!(this.sc.righting > 0)) this._readyToRoll(); return this.sc.push * this.at.side; }
  /** A barrier can be exactly where the four people need to stand.
   * Keep the roll itself unchanged. On the open side they must have room
   * to step back together, clear of the wheels as the car comes over. */
  braceLine() {
    const push = this.pushSide(), room = (side, pitch, back) => {
      const near = this.reachOf(side) + (back ? 0.54 : 0.44);
      for (const slot of [-1.5, -0.5, 0.5, 1.5]) {
        for (let i = 0; i <= (back ? 7 : 0); i++) {
          if (!this.stands(side * (near + i * 0.18), slot * pitch, back ? 0.27 : 0.22)) return false;
        }
      }
      return true;
    };
    // On the roof _roll already chooses the accessible side. That longer
    // arc needs a different path than the retreat from a side-resting car.
    if (Math.abs(this.sc.phi) <= 2.3 && !room(push, 0.62, false)) {
      for (const pitch of [0.69, 0.66, 0.62]) if (room(-push, pitch, true)) return { side: -push, pitch, pull: true };
    }
    return { side: push, pitch: 0.62, pull: false };
  }
  /** How far the car reaches out to that side now. */
  reachOf(side) { const A = this.at, X = side * A.side; return this.rescue.space.reaches(this.sc.Q0, A.c * X, -A.s * X); }
  /** Nearest place on the outside of the car, at the height of his chest: for hands that push, in every position of it. */
  onSide(p, dz) {
    const surface = new Float64Array(8);
    const o = [0, 0, 0], v = this.rescue._v0.clone(), q = this.sc.Q.clone(), sc = this.sc;
    const approach = v.clone(), path = v.clone();
    return () => {
      const s = Math.sin(p.yaw), c = Math.cos(p.yaw); this.world(p.x + s * 0.30 + c * dz, p.y + 0.98, p.z + c * 0.30 - s * dz, _v);
      const P = sc.posed ? sc.P : sc.P0, Q = sc.posed ? sc.Q : sc.Q0; v.set(_v[0] - P.x, _v[1] - P.y, _v[2] - P.z).applyQuaternion(q.copy(Q).invert());
      let bx = 0, by = 0, best = 1e9;
      for (let i = 0; i < HULL.length; i++) { const a = HULL[i], b = HULL[(i + 1) % HULL.length], ex = b[0] - a[0], ey = b[1] - a[1], u = clamp(((v.x - a[0]) * ex + (v.y - a[1]) * ey) / (ex * ex + ey * ey), 0, 1), x = a[0] + ex * u, y = a[1] + ey * u, d = (x - v.x) ** 2 + (y - v.y) ** 2; if (d < best) { const e = Math.sqrt(d) || 1; best = d; bx = x + (v.x - x) / e * 0.045; by = y + (v.y - y) / e * 0.045; } } // the palm lies on it, the bones of the hand do not
      // The cross-section misses protrusions such as the air intake.
      // Leave room for the palm at the local surface of the actual part.
      v.set(bx, by, v.z);
      if (p.bracing) {
        // Approach from the shoulder. A thin panel can have a second,
        // closer surface on the far side, beyond the fingers' reach.
        this.world(p.x + c * dz, p.y + 1.02, p.z - s * dz, _v);
        approach.set(_v[0] - P.x, _v[1] - P.y, _v[2] - P.z).applyQuaternion(q);
        path.subVectors(v, approach);
        const len = path.length() + 0.12 * p.scale;
        path.normalize();
        // The hand turns with the forearm when stepping backwards under
        // load. Leave a fingertip of room for that sweep against the floor.
        const palm = p.back ? 0.044 : 0.030;
        for (let d = 0, j = 0; j < 8 && d <= len; j++) {
          const room = nearCar(approach.x + path.x * d, approach.y + path.y * d, approach.z + path.z * d, sc.flags, surface);
          const cosine = Math.max(0, -(path.x * surface[3] + path.y * surface[4] + path.z * surface[5]));
          const gap = room - (palm + 0.026 * cosine) * p.scale;
          if (gap <= 0.001) { v.copy(approach).addScaledVector(path, d); break; }
          d += gap;
        }
      }
      const room = nearCar(v.x, v.y, v.z, sc.flags, surface);
      // If the ray went through a recess, reach towards the nearest
      // facing panel by at most the length of the hand.
      let move = Math.max(0, 0.035 - room);
      if (p.bracing && room > 0.060 && path.x * surface[3] + path.y * surface[4] + path.z * surface[5] < 0) {
        move = Math.max(-0.095 * p.scale, 0.060 - room);
      }
      v.x += surface[3] * move;
      v.y += surface[4] * move;
      v.z += surface[5] * move;
      v.applyQuaternion(Q); _v[0] = P.x + v.x; _v[1] = P.y + v.y; _v[2] = P.z + v.z; return this.local(_v, o);
    };
  }
  /** The car part of the way over, 0 to 1. */
  roll(u) {
    const sc = this.sc, R = this.rescue; if (sc.righted || u <= 0) return;
    if (!(sc.righting > 0)) this._readyToRoll();
    sc.righting = Math.max(u, 1e-3); R._rolled(sc, u);
    const L = this.lies; if (L) { if (!L.on) { L.on = true; L.x -= sc.P.x; L.z -= sc.P.z; } const k = 1 - ease(u / 0.4); sc.P.x += L.x * k; sc.P.z += L.z * k; sc.P.y = R._restsAt(sc.Q, sc.P.x, sc.P.z) - (sc.byPlayer ? 0 : 0.30); } // from where it lay
    R._pushPose(sc);
    // The crew solves its arms later in this frame. Update the rolling
    // panels now, before a hand can follow the previous frame's surface.
    if (u >= 1) this._isUp();
    else R.space.wreck(sc.index, R._origin(sc, R._v0), sc.Q, sc.flags);
  }
  /** Down on its wheels it still rocks a little. */
  settle(dt) {
    const sc = this.sc, R = this.rescue; if (!sc.righted || sc.settled >= 1.2) return;
    sc.settled = Math.min(1.2, sc.settled + dt); R._rolled(sc, 1);
    const e = sc.settled < 1.2 ? Math.exp(-4.2 * sc.settled) : 0;
    sc.Q.multiply(R._q0.setFromAxisAngle(R._v1.set(0, 0, 1), 0.045 * e * Math.sin(13 * sc.settled) * sc.push)); sc.P.y -= 0.035 * e * Math.sin(17 * sc.settled); R._pushPose(sc);
  }
  /** Between two pictures they have put the car back on its wheels. */
  _onWheels() {
    const sc = this.sc, R = this.rescue;
    if (!(sc.righting > 0)) this._readyToRoll();
    sc.righting = 1; R._rolled(sc, 1); R._pushPose(sc); this._isUp();
  }
  /** Its nose hangs on a barrier or on another car: nobody can kneel on that. Between two pictures they have pulled it back and set it down. */
  /** How it stands: null when as good as level, else what is needed to set it down. */
  _hangs(sc = this.sc) {
    const R = this.rescue, mine = sc.byPlayer && R.hasCar; if (sc.upside || sc.posed || !sc.hasCar) return null;
    const q = mine ? R.carQuat : sc.Q0, p = mine ? R.carPos : sc.P0, f = new sc.P0.constructor(0, 0, 1).applyQuaternion(q), u = new sc.P0.constructor(0, 1, 0).applyQuaternion(q), l = Math.hypot(f.x, f.z);
    if (u.y < 0.3 || l < 0.3) return null;
    const to = q.clone().setFromAxisAngle(R._up, Math.atan2(f.x, f.z)); R._pitchTo(to, sc);
    const v = R._v0.set(0, 1, 0).applyQuaternion(to), low = sc.byPlayer ? 0 : 0.30;
    return u.dot(v) > 0.965 && p.y + low - R._restsAt(to, p.x, p.z) < 0.35 ? null : { q, p, f, l, to, low, mine };
  }
  _landing(sc, H) {
    const { p, f, l } = H, R = this.rescue, dx = f.x / l, dz = f.z / l, back = f.y > 0 ? -1 : 1;
    const solids = this.crowd.casualties?.solids, yaw = Math.atan2(dx, dz);
    // A car spanning the rail and the front row may have to be pulled back
    // a whole car length. Leave room at the trailing end to walk around it.
    for (let i = 2; i <= 31; i++) {
      const x = p.x + dx * back * (i / 5), z = p.z + dz * back * (i / 5);
      let blocked = false;
      for (let k = -2.2; k <= 2.7 && !blocked; k += 0.35) blocked = !!solids?.hit(x + dx * k, z + dz * k, 0.75);
      if (blocked) continue;
      if (i > 15) {
        if (R.plan.boxHits(x, z, yaw, 2.92, 1.05) || solids?.hit(x - back * dx * 2.65, z - back * dz * 2.65, 0.55)) continue;
        for (let k = -2.3; k <= 2.7 && !blocked; k += 0.35) {
          const X = x + dx * k, Z = z + dz * k;
          blocked = R.space.thing(X, Z, 1.05) < Math.min(1.05, R.space.beyond(sc.index, X, Z));
        }
        if (blocked) continue;
      }
      H.x = x; H.z = z;
      return true;
    }
    return false;
  }
  _setDown({ q, p, to, low, mine, x, z }) {
    const sc = this.sc, R = this.rescue;
    if (mine) { sc.P0.copy(p); sc.Q0.copy(q); }
    sc.Q1.copy(to); sc.Q.copy(to); sc.P.set(x, R._restsAt(to, x, z) - low, z); sc.posed = true; sc.righting = 1; sc.away = 0; R._pushPose(sc); this._isUp(); sc.settled = 1.2;
  }
  _readyToRoll() {
    const sc = this.sc, R = this.rescue; sc.righting = 1e-3; sc.away = 0; sc.posed = true; sc.settled = 0;
    if (sc.byPlayer && R.hasCar) { sc.P0.copy(R.carPos); sc.Q0.copy(R.carQuat); }
    sc.P.copy(sc.P0); sc.Q.copy(sc.Q0); this._lieDown();
    const v = R._v0.set(0, 0, 1).applyQuaternion(sc.Q0); sc.Q1.setFromAxisAngle(R._up, Math.hypot(v.x, v.z) > 0.2 ? Math.atan2(v.x, v.z) : sc.yaw);
    R._pitchTo(sc.Q1, sc); const q = sc.Q0.clone(); sc.Q0.copy(sc.Q); R._roll(sc); sc.Q0.copy(q); // it is turned from the way it lies
  }
  /** On its side or its roof nothing of it hangs in the air: the car that is drawn touches the ground in other places than the one that is reckoned with. */
  _lieDown() {
    const sc = this.sc, R = this.rescue, { x, z } = sc.P, low = sc.byPlayer ? 0 : 0.30; let at = R._restsAt(sc.Q, x, z); this.lies = null;
    if (!sc.upside || !Number.isFinite(at) || Math.abs(sc.P.y + low - at) > 0.7) return; // it lies on something
    const q = sc.Q.clone(), e = q.clone(), d = q.clone(), a = sc.P.clone(), as = at;
    if (!this.crowd.casualties?.solids?.hit(x, z, 1.5)) for (let s = 0.1, n = 0; s > 0.004 && n < 60; n++) {
      let hit = false; for (let k = 0; k < 4 && !hit; k++) { d.setFromAxisAngle(a.set(k < 2 ? 1 - 2 * k : 0, 0, k < 2 ? 0 : 5 - 2 * k), s); e.copy(d).multiply(q); const h = R._restsAt(e, x, z); if (h < at - 1e-4) { at = h; q.copy(e); hit = true; } }
      if (!hit) s /= 2;
    }
    if (Math.abs(q.dot(sc.Q)) > Math.cos(0.3)) sc.Q.copy(q); else at = as; // more than that would be another way to lie
    sc.P.y = at - low; this.lies = { x, z, on: false }; R._pushPose(sc); R.space.wreck(sc.index, R._origin(sc, R._v0), sc.Q, sc.flags);
  }
  _isUp() {
    const sc = this.sc, R = this.rescue, A = { ...this.at }, v = R._v0.set(0, 0, 1).applyQuaternion(sc.Q);
    sc.upside = false; sc.righted = true; sc.settled = this.k > 0 && this.t > 0.1 ? 0.01 : 1.2; sc.pos.x = sc.P.x; sc.pos.z = sc.P.z; sc.yaw = Math.atan2(v.x, v.z); const g = R.ground(sc.pos.x, sc.pos.z); if (Number.isFinite(g)) sc.gy = g;
    sc.block.x = sc.pos.x; sc.block.z = sc.pos.z; sc.block.yaw = sc.yaw;
    R.space.wreck(sc.index, R._origin(sc, R._v0), sc.Q, sc.flags); this._frameOfCar(); this.home = { ...this.at }; if (this.k > 0 && this.t > 0) Object.assign(this.at, A); // the picture that is running keeps its axes
    // the car is drawn there from the next picture on; those who touch it need to know now
    const a = this.actor; if (a?.model?.matrixWorld && sc.byPlayer) { const T = R._stage ??= { p: new sc.P.constructor(), q: new sc.Q.constructor(), m: a.model.matrixWorld.clone() }; a.model.matrixWorld.decompose(T.p, T.q, R._v1); a.model.matrixWorld.compose(sc.P, sc.Q, R._v1); }
  }
  /** His way as it was ordered, or round what stands on it. */
  _way(p) {
    if (p.up || p.beside || !this.sc) return; // who walks with him keeps step with him, his way has been looked at for all of them
    this._wayOf(p);
    // two who were put on this side of the same thing do not start in the same place
    if (this.t < 0.02 && p.wayN) for (const q of this.people) if (q !== p && q.used && q.actor && !q.late && Math.hypot(q.x - p.x, q.z - p.z) < 1.4) {
      const dx = p.way[0] - p.x, dz = p.way[1] - p.z, l = Math.hypot(dx, dz) || 1, on = p.vmax > q.vmax && l > 2.6 ? 1.4 : -1.4; // the faster one is ahead
      const off = (q.x - p.x) * dz - (q.z - p.z) * dx > 0 ? -1 : 1; // not across his way
      for (const [a, b] of APART) { const f = a * on, g = b * off, x = p.x + dx / l * f + dz / l * g, z = p.z + dz / l * f - dx / l * g; if (l > f + 0.5 && this.stands(x, z, 0.3) && Math.hypot(q.x - x, q.z - z) > 0.95 && !this._inWreck(x, z, 0.2) && this._open(x, z, p.way[0], p.way[1], 0.3) < 0) { p.x = x; p.z = z; break; } }
    }
    if (this.t < 0.02 && p.wayN && p.load) for (const q of this.people) if (q !== p && q.used && q.actor && !q.late && q.wayN && q.vmax > p.vmax) for (let k = 0; k < 3 && this._meet(p, q); k++) p.v = p.vmax *= 0.8; // he lets the faster one pass
  }
  /** Do the two come close to each other on the first part of their ways? */
  _meet(p, q) {
    const a = p.way[0] - p.x, b = p.way[1] - p.z, c = q.way[0] - q.x, d = q.way[1] - q.z, l = Math.hypot(a, b) || 1, m = Math.hypot(c, d) || 1;
    for (let t = 0; t < 2.6; t += 0.1) { const u = Math.min(1, p.vmax * t / l), w = Math.min(1, q.vmax * t / m); if (w < 1 && Math.hypot(p.x + a * u - q.x - c * w, p.z + b * u - q.z - d * w) < 1.0) return true; }
    return false;
  }
  _wayOf(p) {
    const n = p.wayN, S = this.rescue.space, out = this._path; let x = p.x, z = p.z, shut = false;
    // A bag swings out beyond the hip. Keep its allowance when we
    // shorten the walk around a parked service vehicle, too.
    const vehicleRoom = p.holds === "BAG" ? 0.68 : 0.28;
    for (let k = p.wayI; k < n && !shut; k++) { const X = p.way[k * 2], Z = p.way[k * 2 + 1], m = Math.max(1, Math.ceil(Math.hypot(X - x, Z - z) / 0.25)); for (let i = 1; i <= m; i++) if (!this.stands(x + (X - x) * i / m, z + (Z - z) * i / m, k === n - 1 && i > m - 2 ? 0.2 : p.load ? 0.50 : 0.28)) { shut = true; break; } x = X; z = Z; }
    if (!shut) return;
    if (this.t < 0.02 && !p.back) { // at a cut he is already on this side of whatever stands there
      const X = p.way[n * 2 - 2], Z = p.way[n * 2 - 1], d = Math.hypot(p.x - X, p.z - Z), a = Math.max(1, Math.ceil(d / 0.2)); let k = 0; while (k < a && this.stands(X + (p.x - X) * k / a, Z + (p.z - Z) * k / a, 0.28, vehicleRoom)) k++;
      // Stand at the last clear sample if it already leaves a full bag's
      // width in every direction. Otherwise allow one more step.
      k = Math.max(0, k - 1);
      if (k && (p.holds !== "BAG" || !this.stands(X + (p.x - X) * k / a, Z + (p.z - Z) * k / a, 0.58))) k--;
      if (k * 0.2 > 1.8) { p.x = X + (p.x - X) * k / a; p.z = Z + (p.z - Z) * k / a; p.way[0] = X; p.way[1] = Z; p.wayN = 1; p.wayI = 0; if (p.v > 0.3) p.yaw = p.want = Math.atan2(X - p.x, Z - p.z); return; }
    }
    this.world(p.x, 0, p.z, _v); const x0 = _v[0], z0 = _v[2]; let ex = p.way[n * 2 - 2], ez = p.way[n * 2 - 1];
    for (let k = 0; k < 40 && !this.stands(ex, ez, 0.28); k++) { ex += (p.x - ex) * 0.04; ez += (p.z - ez) * 0.04; } // no farther than there is room
    this.world(ex, 0, ez, _v); let got = S.path(x0, z0, _v[0], _v[2], 0.3, -1, out);
    if (got === 1 && this.t < 0.02 && !p.back) { // no way from there: at a cut he is already on this side of it
      const d = Math.hypot(p.x - ex, p.z - ez), a = Math.max(1, Math.ceil(d / 0.2)); let k = 0; while (k < a && this.stands(ex + (p.x - ex) * k / a, ez + (p.z - ez) * k / a, 0.28, vehicleRoom)) k++;
      if (k < a) { k = Math.max(0, k - 2); p.x = ex + (p.x - ex) * k / a; p.z = ez + (p.z - ez) * k / a; got = 0; }
    }
    if (!got) { p.way[0] = ex; p.way[1] = ez; p.wayN = 1; p.wayI = 0; if (!this.stands((p.x + ex) / 2, (p.z + ez) / 2, 0.2)) { p.wayN = 0; p.v = 0; const f = p.onEnd; p.onEnd = null; if (Math.hypot(p.x - ex, p.z - ez) < 0.8) f?.(); else p.shut = true; } else this._around(p); return; }
    const m = Math.min(got, 8); for (let k = 0; k < m; k++) { _v[0] = out[(k < m - 1 ? k : got - 1) * 2]; _v[1] = 0; _v[2] = out[(k < m - 1 ? k : got - 1) * 2 + 1]; const l = this.local(_v, this._l ??= [0, 0, 0]); p.way[k * 2] = l[0]; p.way[k * 2 + 1] = l[2]; }
    p.wayN = m; p.wayI = 0; this._around(p);
    if (p.v > 0.3 && this.t < 0.02 && !p.back) p.yaw = p.want = Math.atan2(p.way[0] - p.x, p.way[1] - p.z);
  }
  /** How far along the line from (a, b) to (c, d) something stands [0..1], -1: it is free. */
  _open(a, b, c, d, r) {
    const m = Math.max(1, Math.ceil(Math.hypot(c - a, d - b) / 0.2));
    for (let i = 1; i < m; i++) if (!this.stands(a + (c - a) * i / m, b + (d - b) * i / m, r)) return i / m;
    return -1;
  }
  /** The way still leads through something small that the map of the ground does not know: one step to the side of it. */
  _around(p) {
    let x = p.x, z = p.z; if (p.wayN > 6) return; const r = p.load ? 0.48 : 0.26, open = (a, b, c, d) => this._open(a, b, c, d, r);
    for (let k = 0; k < p.wayN; k++) {
      const X = p.way[k * 2], Z = p.way[k * 2 + 1], at = open(x, z, X, Z), l = Math.hypot(X - x, Z - z) || 1;
      if (at >= 0) for (let n = 0; n < 12; n++) {
        const s = (n & 1 ? -1 : 1) * (0.5 + 0.3 * (n >> 1)), on = Math.min(l, at * l + 0.35), a = x + (X - x) / l * on + (Z - z) / l * s, b = z + (Z - z) / l * on - (X - x) / l * s;
        if (!this.stands(a, b, r + 0.02) || this._inWreck(a, b, 0.2) || open(x, z, a, b) >= 0 || open(a, b, X, Z) >= 0) continue;
        p.way.copyWithin(k * 2 + 2, k * 2, p.wayN * 2); p.way[k * 2] = a; p.way[k * 2 + 1] = b; p.wayN++; return;
      }
      if (at >= 0) { // too long to go round: he comes from this side of it, or stops before it
        let d = l; while (d > 0.2 && this.stands(X + (x - X) / l * (l - d + 0.2), Z + (z - Z) / l * (l - d + 0.2), 0.3)) d -= 0.2;
        if (this.t < 0.02 && !p.back) { p.x = X + (x - X) / l * (l - d); p.z = Z + (z - Z) / l * (l - d); p.v = Math.min(p.v, Math.sqrt(3 * (l - d)) + 0.1); if (k) { p.way.copyWithin(0, k * 2, p.wayN * 2); p.wayN -= k; } return; }
        p.way[k * 2] = x + (X - x) / l * Math.max(0, at * l - 0.4); p.way[k * 2 + 1] = z + (Z - z) / l * Math.max(0, at * l - 0.4); p.wayN = k + 1; return;
      }
      x = X; z = Z;
    }
  }
  /** A hand that lies on something level bends back at the wrist only as far as the forearm comes down on it. */
  _shape(p, i) {
    const h = p.hands[i], C = this.bodies.C[p.id], o = (5 + i * 3) * 7; if (h.shape !== "LAY") return h.shape;
    const x = C[o + 3] - C[o], y = C[o + 4] - C[o + 1], z = C[o + 5] - C[o + 2], down = -y / (Math.hypot(x, y, z) || 1);
    return down > 0.75 ? "FLAT" : down > 0.35 ? "PRESS" : "PALM";
  }
  /** The outline of the wreck on the ground, so that nobody is put into it when a picture begins: nose, wheels, side boxes, tail. */
  _inWreck(x, z, r) {
    const sc = this.sc, C = this.home; if (!sc || !C || sc.upside || sc.removed) return false;
    this.world(x, 0, z, _v); const dx = _v[0] - sc.pos.x, dz = _v[2] - sc.pos.z, c = Math.cos(sc.yaw), s = Math.sin(sc.yaw), X = Math.abs(dx * c - dz * s), Z = dx * s + dz * c;
    return X < 0.98 + r && Z > 1.67 - r && Z < 2.35 + r || X < 0.28 + r && Z > 0.6 && Z < 2.4 || X < 1.03 + r && Math.abs(Math.abs(Z) - 1.3) < 0.34 + r || X < 0.79 + r * 0.3 && Z > -0.8 - r && Z < 0.75 + r || X < 0.5 + r && Z > -1.9 && Z < -0.7 || X < 0.63 + r && Z > -2.2 - r && Z < -1.6;
  }
  /** Room for somebody on foot: nothing of the circuit, nothing the crash has left there and no vehicle. */
  stands(x, z, r = 0.28, vehicleRoom = r) {
    if (!this.free(x, z, r) || this._toppled(_v[0], _v[2], r)) return false;
    for (const v of this.rescue.vehicles) {
      if (v.state === V_IDLE || v === this.leaving && !this.withdrawal) continue;
      const ex = _v[0] - v.x, ez = _v[2] - v.z, c = Math.cos(v.yaw), s = Math.sin(v.yaw);
      if (Math.abs(ex * c - ez * s) >= v.spec.W / 2 + vehicleRoom) continue;
      const half = v.spec.L / 2 + vehicleRoom, along = ex * s + ez * c;
      const approach = this.withdrawal ? Math.min(1.5, v.v * .3) : 0;
      if (along > -half && along < half + approach) return false;
    }
    return true;
  }
  /** How much of somebody in this pose would be in the car, in the driver or in somebody who is there already [m]. arm: only this one, its elbow is in question. */
  _inside(p, P, x, z, arm = -1) {
    const sc = this.sc, C = this._caps, S = this.rescue.space, W = S.wrecks[sc.index]; let c = 0;
    this.world(x, 0, z, _v); const near = W?.on && Math.hypot(_v[0] - W.x, _v[2] - W.z) < 3.2;
    if (!near && arm >= 0) return 0;
    bodyCapsules(P, x, p.y, z, p.yaw, p.scale, C, p.balance);
    if (near) for (let k = arm < 0 ? 0 : 4 + arm * 3, to = arm < 0 ? 16 : k + 2; k < to; k++) {
      if (arm < 0 && k > 3 && k < 10) continue;
      const o = k * 7, m = k > 9 ? 3 : arm >= 0 ? 4 : 2; let deep = 0;
      for (let i = 0; i < m; i++) {
        const u = i / (m - 1); this.world(C[o] + (C[o + 3] - C[o]) * u, C[o + 1] + (C[o + 4] - C[o + 1]) * u, C[o + 2] + (C[o + 5] - C[o + 2]) * u, _v);
        if (arm >= 0) { const q = S.toCar(sc.index, _v[0], _v[1], _v[2], this._q ??= new Float64Array(3)); const X = Math.abs(q[0]); if (q[2] > -0.45 && q[2] < 0.64 && (X < 0.31 && q[1] > 0.02 && q[1] < 0.62 || X < 0.40 && q[1] > 0.36 && q[1] < 0.62 || X < 0.27 && q[1] >= 0.62 && q[2] < 0.42)) continue; } // an arm in the open cockpit is where it should be
        const d = C[o + 6] + 0.012 - S.surface(sc.index, _v[0], _v[1], _v[2], null); if (d > deep) deep = d;
      }
      c += k ? deep : deep * 3;
    }
    if (arm >= 0) return c;
    // people: head, chest, hips and knees as balls
    const B = this._balls ??= new Float64Array(16); this._ball(C, B);
    for (let n = 0; n < this._set; n++) { const A = this._spots[n]; if (A[15] === p.id) continue; for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { const d = RB[i] + RB[j] - Math.hypot(B[i * 3] - A[j * 3], B[i * 3 + 1] - A[j * 3 + 1], B[i * 3 + 2] - A[j * 3 + 2]); if (d > 0) c += d * (A[15] >= 0 ? 0.6 : i === 0 && j < 2 ? 1.2 : 0.2); } }
    return c;
  }
  _ball(C, B) { const mid = (k, i) => { const o = k * 7; for (let a = 0; a < 3; a++) B[i * 3 + a] = (C[o + a] + C[o + 3 + a]) / 2; }; mid(0, 0); mid(1, 1); mid(3, 2); for (let a = 0; a < 3; a++) B[9 + a] = (C[70 + 3 + a] + C[91 + 3 + a]) / 2; }
  /** He has found his place: the next ones keep off him. */
  _placed(p) { const A = this._spots[this._set++]; bodyCapsules(p.P, p.x, p.y, p.z, p.yaw, p.scale, this._caps, p.balance); this._ball(this._caps, A); A[15] = p.id; }
  /** Where they all are by now: whoever bends down keeps off where somebody is, not off where he was at the cut. */
  _where() {
    this._set = 0; this._himself(); const L = this.bodies.list;
    for (let k = 0; k < L.length && this._set < this._spots.length; k++) { const A = this._spots[this._set++]; this._ball(this.bodies.C[L[k].id], A); A[15] = L[k].id; }
  }
  /** The driver takes up room as well. */
  _himself() {
    if (this.hidden || !this.m) return;
    const A = this._spots[this._set++], b = this.m.body.pos, put = (i, n) => { const l = this.local(b[BONES[n]], this._l ??= [0, 0, 0]); A[i * 3] = l[0]; A[i * 3 + 1] = l[1]; A[i * 3 + 2] = l[2]; };
    put(0, "head"); put(1, "chest"); put(2, "pelvis"); put(3, "pelvis"); A[15] = -1;
  }
  /** Nobody stands in a wall or in a vehicle. */
  _keepOff(p) {
    const r = p.load ? 0.48 : p.hands[0].on || p.hands[1].on || p.wayN ? 0.22 : 0.38; // what he carries needs room as well, and so do arms that hang down
    if (p.up || p.behind || this.stands(p.x, p.z, r) && !this._inWreck(p.x, p.z, 0.10)) return;
    for (let k = 1; k < 60; k++) { const a = k * 2.4, d = 0.19 * Math.sqrt(k), x = p.x + Math.sin(a) * d, z = p.z + Math.cos(a) * d; if (this.stands(x, z, r + 0.02) && !this._inWreck(x, z, 0.14)) { p.x = x; p.z = z; return; } }
    p.shown = false;
  }

  /** Once a frame, before the crowd is posed. */
  step(dt) {
    if (!this.live || !(dt > 0)) return;
    if (this.sc && !this.sc.on) { this.reset(); return; }
    dt = Math.min(dt, 0.05); this.age += dt;
    if (this.withdrawal) {
      // Interrupt here, before advancing the shot clock, contact events,
      // driver animation or camera cuts. No re-spawning the original cast.
      if (this.withdrawal.step(this, dt)) this.withdrawal = null;
      if (this.keeper) {
        this._kit();
        const h = this.m.props.helmet;
        this.m.show("helmet", h.f, h.p, h.q);
      }
      this.kit?.hide("SPARK");
      return;
    }
    this.t += dt;
    if (this.t >= this.d && !this.over && !this.due && this._mayCut(dt)) { if (this.camOn && this.seen > 0) this.due = true; else this._next(); } else if (this.due && !(this.seen > 0)) this._cut(); // the camera has been placed for this frame already: people who move on now would be seen from the old side
    this.seen = Math.max(0, this.seen - 1);
    if (!this.live || this.over) return;
    while (this._eventAt < this.events.length && this.events[this._eventAt].t <= this.t) this.events[this._eventAt++].fn();
    for (let k = 0; k < this.each.length; k++) this.each[k](this.t, dt);
    this._drive(dt); this._where();
    for (const p of this.people) if (p.actor && p.used) p.step(dt, this.room);
    this.bodies.step(this.people, dt);
    for (const p of this.people) if (p.actor && p.used) this._write(p);
    this._kit();
    this.eye.cut = false;
  }
  _cut() { this.due = false; const s = this.starts; this.starts = null; if (s) { if (s.on && !this.live && !s.burning && !(s.damp > 0)) this._begin(s); } else this._next(); }
  /** A cut is free when the player looks through this camera. For anybody else it waits until nobody sees the place. */
  _mayCut(dt) {
    if (this.camOn || this.sc.byPlayer && this.rescue.runOverNow) return true;
    this.waited += dt; const sc = this.sc, R = this.rescue;
    if (R.unseen(sc.pos.x, sc.pos.z, 6) || Math.hypot(R.camPos.x - sc.pos.x, R.camPos.z - sc.pos.z) > 170 || this.waited > 45) { this.waited = 0; return true; }
    return false;
  }
  _drive(dt) {
    const a = this.actor, m = this.m;
    a.absent = this.hidden; if (this.hidden) { a.draw = this._hide ??= () => { const f = this.actor?.fig; if (f) f.mesh.visible = false; }; return; }
    if (a.draw !== a.constructor.prototype.draw) delete a.draw;
    a.dt = dt; a.time += dt; a._car();
    if (this.lain) this._bedFrame();
    if (m.hipsAuto) {
      const g = this.go; let vx = 0, vz = 0, yaw = m.yaw;
      if (g) { const dx = g.x - m.x, dz = g.z - m.z, d = Math.hypot(dx, dz); if (d > 0.05) { const v = Math.min(g.v, 0.1 + d * 1.2); vx = dx / d * v; vz = dz / d * v; if (d > 0.3) yaw = Math.atan2(dx, dz); } else { this.go = null; } }
      m.walk(dt, vx, vz, this.dYaw ?? yaw);
    }
    m.update(dt);
    const st = a.st; st.x = m.body.pelvis[0]; st.z = m.body.pelvis[2];
    if (st.out && !this.sc.driverOut) { const w = this.rescue.wreckPose[this.sc.index]; this.sc.driverOut = w.driverOut = true; w.carIndex = this.sc.carIndex; w.byPlayer = this.sc.byPlayer; }
  }
  _mirror(K) { return (this._m1 ??= new K.T.Vector3()).set(this.at.side, 1, 1); }
  _kit() {
    const K = this.kit, b = this.bed; if (!K || !this.m) return;
    if (this.shot?.board) {
      const F = this.m.frames[AT.CHEST];
      K.set("BOARD", F.p[0], F.p[1], F.p[2], F.q);
    }
    if (b.on) {
      this._bedFrame(); const F = this.m.frames[AT.OTHER], p = F.p, q = F.q;
      K.set("BED", p[0], p[1], p[2], q); if (b.cover) K.set("COVER", p[0], p[1], p[2], q); else K.hide("COVER"); if (b.sheet) K.set("SHEET", p[0], p[1], p[2], q); else K.hide("SHEET"); if (b.blocks) K.set("BLOCKS", p[0], p[1], p[2], q);
    }
    const B = this.m.body;
    if (this.collar) { const n = B.pos[BONES.neck], h = B.pos[BONES.head]; K.set("COLLAR", mix(n[0], h[0], 0.42), mix(n[1], h[1], 0.42), mix(n[2], h[2], 0.42), B.rot[BONES.neck]); }
    if (this.mask) { const F = this.m.frames[AT.HEAD]; F.out(_v, MOUTH); K.set("MASK", _v[0], _v[1], _v[2], F.q); }
    if (this.pieceOn) { const p = this.piece; this.world(p[0], p[1], p[2]); K.set("PIECE", _w[0], _w[1], _w[2], this.worldYaw(p[3])); K.bones[PIECE].matrixWorld.scale(this._mirror(K)); }
    if (this.sparks) { const p = this.sparkAt; this.world(p[0], p[1], p[2]); K.set("SPARK", _w[0], _w[1], _w[2], this.t * 37 % 6.28, 0.7 + 0.5 * Math.abs(Math.sin(this.t * 53))); } else K.hide("SPARK");
    if (this.drip) { const p = this.drip; this.world(p[0], p[1], p[2]); K.set("DRIP", _w[0], _w[1], _w[2], this.worldYaw(1.2)); }
    if (this.keeper) { const p = this.keeper, H = this.m.props.helmet, s = Math.sin(p.yaw), c = Math.cos(p.yaw); this.world(p.x + s * 0.36, p.y + 0.90, p.z + c * 0.36); H.on = true; H.f = AT.WORLD; H.p[0] = _w[0]; H.p[1] = _w[1]; H.p[2] = _w[2]; const h = this.worldYaw(p.yaw) * 0.5; H.q[0] = H.q[2] = 0; H.q[1] = Math.sin(h); H.q[3] = Math.cos(h); }
  }

  // ---------------------------------------------------------------- vehicles
  need(slots) { this.vans = slots; }
  _vehicles(dt) {
    const sc = this.sc, R = this.rescue, want = this.wanted;
    for (let k = 0; k < 4; k++) {
      if (sc.sent[k] || R._planned || !want?.includes(k) || this.age < SENT[k]) continue;
      sc.retry[k] -= dt; if (sc.retry[k] > 0) continue;
      R._planned = true; R._stopped(true);
      if (R._send(sc, k)) { sc.sent[k] = 1; sc.vehicles[k].staged = true; } else { sc.retry[k] = 0.7; if (++sc.tries[k] > 9) sc.sent[k] = 2; }
      R._stopped(false);
    }
    R._planned = false;
    for (let k = 0; k < 4; k++) { const v = sc.vehicles[k]; if (v?.state === V_PARKED) { v.crewOut = 1; if (!sc.arrived) { sc.arrived = true; this.crowd.notify?.("rescue_arrived", sc.data); } } }
  }
  /** At a cut: whoever is still on the way has arrived. Returns the vehicle or null. */
  arrive(k) {
    const sc = this.sc, R = this.rescue; let v = sc.vehicles[k];
    if (!v && sc.sent[k] !== 1) { R._stopped(true); if (R._send(sc, k)) { sc.sent[k] = 1; v = sc.vehicles[k]; } R._stopped(false); }
    if (!v || v.state === V_IDLE) return null;
    v.staged = true;
    if (v.state === V_IN) { v.place(v.sB); v.state = V_PARKED; v.v = v.a = 0; v.fade = 0; v.fading = false; v._ground(); v.pitch = v.roll = v.heave = v.vp = v.vr = v.vh = 0; R.syncBlock(v); v.block.on = true; }
    v.stopT = Math.max(v.stopT, 4); v.crewOut = 1;
    return v.state === V_PARKED ? v : null;
  }
  /** The scene is told in the axes of this vehicle from now on. */
  atVehicle(v) { this._setFrame(v.x, v.y, v.z, v.yaw, 1); }
  /** It cannot get past whoever stopped before it: those have driven on between two pictures. Only at a cut. */
  clearRoad(v) {
    const R = this.rescue, P = R.plan, mine = this.sc.vehicles;
    for (let k = 0; k < mine.length; k++) { const o = mine[k]; if (!o || o === v || o.state !== V_PARKED) continue; const d = P.gap(v.s, o.s); if (d > 0 && d < 60) { o.block.on = false; R.syncBlock?.(o); R.space.unkeep?.(10 + o.index); o.clear(); mine[k] = null; } }
  }
  depart(v, slow = false) { if (!v || v.state !== V_PARKED) return false; v.solemn = slow; v.patient = !slow; v.doorT.fill(0); v.doors.fill(0); v.staged = false; this.rescue._stopped(true); const ok = this.rescue._depart(v); this.rescue._stopped(false); if (ok) this.leaving = v; return ok; }
  _sendHome() { for (const v of this.sc.vehicles) if (v && v.state === V_PARKED) { v.doorT.fill(0); v.wait = 0; } }

  // ---------------------------------------------------------------- camera
  /** Nothing of the circuit, no vehicle and nobody's back between two places of the world? 1 is free, 0 is shut. */
  sight(ax, ay, az, bx, by, bz, people = true, through = this.shot?.through) {
    const dx = bx - ax, dy = by - ay, dz = bz - az, d = Math.hypot(dx, dy, dz), n = Math.max(2, Math.ceil(d / 0.3)), R = this.rescue, S = this.crowd.casualties?.solids;
    let free = 1, W = this.sc ? R.space.wrecks[this.sc.index] : null; if (!W?.on || this.sc.upside || Math.hypot(bx - W.x, bz - W.z) < 0.75) W = null; // whoever sits in it is seen over its edge
    for (let k = 0; k < n; k++) {
      const u = k / n, x = ax + dx * u, y = ay + dy * u, z = az + dz * u;
      if (R.ground(x, z) > y - 0.06) return 0;
      if (S?.between(x, z, x + dx / n, z + dz / n, y) || this._toppled(x, z, 0.1, y)) return 0;
      if (W && y < W.y + 1.25 && Math.hypot(x - W.x, z - W.z) < 2.9 && R.space.surface(this.sc.index, x, y, z, null) < -0.03) return 0;
      for (const v of R.vehicles) {
        if (v.state === V_IDLE || v === through) continue;
        const ex = x - v.x, ez = z - v.z, c = Math.cos(v.yaw), s = Math.sin(v.yaw);
        if (y < v.y + v.spec.H && Math.abs(ex * c - ez * s) < v.spec.W / 2 + 0.12 && Math.abs(ex * s + ez * c) < v.spec.L / 2 + 0.12) return 0;
      }
    }
    if (this._leafy(ax, ay, az, bx, by, bz)) free = 0.15;
    if (people) {
      this.foreground.sample(this, bx, bz);
      free = Math.min(free, 1 - this.foreground.cover(ax, ay, az, bx, by, bz));
    }
    return free;
  }
  /** Has the crash left a panel, a table or a wing there, as high as y? */
  _toppled(x, z, r, y = -1e9) {
    const L = this.rescue._bits;
    if (L) for (let k = 0; k < L.length; k++) { const o = L[k]; if (!o || o.on === false || !(o.height > 0.5) || y > o.y + o.height) continue; const dx = x - o.x, dz = z - o.z, c = Math.cos(o.yaw), s = Math.sin(o.yaw); if (Math.abs(dx * c - dz * s) < o.halfW + r && Math.abs(dx * s + dz * c) < o.halfL + r) return true; }
    return false;
  }
  /** Does a vehicle stand in the foreground of a picture taken from (x, z) towards (lx, lz)? */
  _vanBefore(x, z, lx, lz, fov) {
    const gx = lx - x, gz = lz - z, g = Math.hypot(gx, gz) || 1, wide = Math.tan(fov * Math.PI / 360) * 1.8;
    for (const v of this.rescue.vehicles) if (v.state !== V_IDLE) { const ex = v.x - x, ez = v.z - z, on = (ex * gx + ez * gz) / g; if (on > 0 && on < g - 1 && Math.abs(ex * gz - ez * gx) / g < on * wide + v.spec.L / 2) return true; }
    return false;
  }
  /** What part of the picture a board, a wall or a post close to the lens takes away, though he himself can be seen: 0 to 1. */
  _covered(x, y, z, lx, ly, lz, fov) {
    const gx = lx - x, gz = lz - z, g = Math.hypot(gx, gz) || 1, w = g * Math.tan(fov * Math.PI / 360) * 1.7, S = this.crowd.casualties?.solids; let shut = 0; if (!S) return 0;
    // Sample the centre band and lower third. A waist-high wall may
    // hide a whole stretcher even when the centre ray clears it.
    const n = Math.ceil(g / .3);
    for (const q of [-.88, -.6, -.32, 0, .32, .6, .88]) {
      const dx = (gx + gz / g * w * q) * .8, dz = (gz - gx / g * w * q) * .8;
      let low = false;
      for (let k = 0; k < n; k++) {
        const u = k / n, ax = x + dx * u, az = z + dz * u, bx = ax + dx / n, bz = az + dz / n;
        const level = y + (ly - y) * u * .8;
        if (S.between(ax, az, bx, bz, level)) { shut++; low = false; break; }
        if (!low && S.between(ax, az, bx, bz, level - w * .24 * u)) low = true;
      }
      if (low) shut += .42;
    }
    return shut / 7;
  }
  /** Somebody cut in half by the edge of the picture, large and close. */
  _edges(c, L, f) {
    const gx = L[0] - f[0], gz = L[2] - f[2], g = Math.hypot(gx, gz) || 1, wide = Math.tan(c.fov * Math.PI / 360) * 1.78; let v = 0;
    for (const p of this.people) if (p.actor && p.used && p.shown) { const ex = p.x - f[0], ez = p.z - f[2], on = (ex * gx + ez * gz) / g, q = Math.abs(ex * gz - ez * gx) / g / Math.max(0.1, on * wide); if (on > 0 && on < g * 0.86 && q > 0.66 && q < 1.2) v += 0.16; }
    return Math.min(v, 0.3);
  }
  /** Is there a rail or a wall between? Where a rail stands there is a fence above it, and nobody films through a fence. */
  _crosses(ax, az, bx, bz) {
    const S = this.crowd.casualties?.solids, n = Math.ceil(Math.hypot(bx - ax, bz - az) / 0.25);
    if (S) for (let k = 0; k < n - 2; k++) if (S.hit(ax + (bx - ax) * k / n, az + (bz - az) * k / n, 0.13)) return true; // a fence is thinner than the steps
    return false;
  }
  /** The drawn trees round here. Those behind the fence are no obstacle for a car, but they hang before a lens like all others. */
  _wood(x, z) {
    const W = this._grove ??= { x: 1e9, z: 1e9, n: 0, list: [] }, all = this.rescue.ambience?.userData?.forest?.planted, n = all?.length ?? 0;
    if (n !== W.n || Math.abs(x - W.x) + Math.abs(z - W.z) > 12) {
      W.x = x; W.z = z; W.n = n; W.list.length = 0;
      if (n) for (const t of all) if (t.H > 1.2 && Math.hypot(t.x - x, t.z - z) < 48 + t.R) W.list.push(t);
    }
    return W.list;
  }
  /** Among the leaves of a drawn tree or bush? */
  _leaves(x, z, tx = this.at.ox, tz = this.at.oz) { for (const t of this._wood(tx, tz)) if (Math.hypot(t.x - x, t.z - z) < t.R * 0.95 + 0.5) return true; return false; }
  /** Does a crown hang between two places? One that covers the far place itself does not count: from no side would it be better. */
  _leafy(ax, ay, az, bx, by, bz) {
    const dx = bx - ax, dz = bz - az, l = dx * dx + dz * dz || 1;
    for (const t of this._wood(bx, bz)) {
      const ex = t.x - ax, ez = t.z - az, u = (ex * dx + ez * dz) / l; if (u < -0.05 || u > 0.97) continue;
      const m = Math.hypot(ex - dx * u, ez - dz * u); if (m > t.R * 0.7) continue;
      const h = (ay + (by - ay) * u - t.y) / t.H; if (h < 0.1 || h > 0.97 || m > t.R * (h < 0.6 ? 0.7 : 0.45)) continue;
      if (Math.hypot(t.x - bx, t.z - bz) > t.R * 0.7) return true;
    }
    return false;
  }
  /** Under the branches of a tree, or beside a mast? */
  _inTree(x, z) {
    const S = this.crowd.casualties?.solids;
    if (S?._cell) for (let i = -1; i <= 1; i++) for (let k = -1; k <= 1; k++) { const L = S._cell(x + i * 3.2, z + k * 3.2); if (L) for (const b of L) if (b.y1 - b.y0 > 3.2 && b.hx < 0.9 && b.hz < 0.9 && Math.hypot(b.x - x, b.z - z) < 3.2) return true; }
    return false;
  }
  /** Would somebody stand or walk close in front of the lens? In the axes of the scene, along everybody's way. */
  _inFront(c, L, f) {
    const gx = L[0] - f[0], gz = L[2] - f[2], g = Math.hypot(gx, gz) || 1, wide = Math.tan((c.fovTo ? Math.max(c.fov, c.fovTo) : c.fov) * Math.PI / 360) * 1.78;
    for (const p of this.people) if (p.actor && p.used && p.shown) {
      let x = p.x, z = p.z;
      for (let k = p.wayI; k <= p.wayN; k++) {
        const X = k < p.wayN ? p.way[k * 2] : x, Z = k < p.wayN ? p.way[k * 2 + 1] : z, n = k < p.wayN ? Math.min(12, Math.ceil(Math.hypot(X - x, Z - z) / 0.5)) : 1;
        for (let i = 0; i < n; i++) {
          const ex = x + (X - x) * i / n - f[0], ez = z + (Z - z) * i / n - f[2]; if (Math.hypot(ex, ez) < 2) return true;
          const on = (ex * gx + ez * gz) / g, side = Math.abs(ex * gz - ez * gx) / g; if (on > 0 && on < Math.min(4.2, g * 0.55) && side < on * wide + 0.35 && !p.behind) return true;
        }
        x = X; z = Z;
      }
    }
    return false;
  }
  /** The first of the places a shot asks for from where everything in it can be seen; if there is none, the best of many round it. */
  _aim(r, recut = false) {
    const E = this.eye, list = r.cams ?? [], see = r.see ?? [[0, 0.9, 0]], pts = see.map((p) => { const q = typeof p === "function" ? p() : p; return [...this.world(q[0], q[1], q[2])]; });
    const end = r.end, mask = this.foreground, seeAt = this.local(pts[0]);
    const carrying = this.bed.on && !!end, loading = this.bed.on && !!this.van?.tail;
    const rise = carrying ? this.ground(end[0], end[2]) - this.ground(this.bed.x, this.bed.z) : 0;
    const [px, py, pz] = pts[0];
    mask.sample(this, px, pz);
    if (r.front && !r.then) mask.approaches(this);
    let best = -9, pick = null;
    if (!recut) {
      this._look = .28; this._shut = 0; this._reframed = this.age;
    }
    const test = (c, turn, near, up, cost) => {
      const L = typeof c.at === "function" ? c.at() : c.at, dx = c.from[0] - L[0], dz = c.from[2] - L[2], cs = Math.cos(turn), sn = Math.sin(turn);
      const f = [L[0] + (dx * cs + dz * sn) * near, c.from[1] + up, L[2] + (-dx * sn + dz * cs) * near], g = this.ground(f[0], f[2]);
      f[1] = Math.max(f[1], g + 1.25); this.world(f[0], f[1], f[2]); const x = _w[0], y = _w[1], z = _w[2];
      if (this.crowd.casualties?.solids?.hit(x, z, 0.35) || this._toppled(x, z, 0.8)) return;
      for (const v of this.rescue.vehicles) if (v.state !== V_IDLE && Math.hypot(v.x - x, v.z - z) < v.spec.L / 2 + 1.0) return;
      this.world(L[0], L[1], L[2]); if (this._vanBefore(x, z, _w[0], _w[2], c.fov)) cost += 0.35;
      if (this._inFront(c, L, f) || this._inTree(x, z)) return;
      if (this._leaves(x, z)) cost += 1.2; // only if there is no other place
      if (this._crosses(x, z, pts[0][0], pts[0][2])) cost += 0.45;
      if (r.front) cost += 0.5 * clamp((-1.0 - f[2]) / 3, 0, 1);
      if (1 - cost <= best) return;
      if (end) { // where they walk to
        const e = this.world(end[0], end[1], end[2], _v), ex = e[0], ey = e[1], ez = e[2]; cost += 0.5 * (1 - this.sight(x, y, z, ex, ey, ez, false)); if (this._vanBefore(x, z, ex, ez, c.fov)) cost += 0.35;
      }
      let s = 0;
      for (const p of pts) s += this.sight(x, y, z, p[0], p[1], p[2], false);
      s /= pts.length;
      if (s - cost <= best) return;
      let cover = mask.cover(x, y, z, px, py, pz);
      // On a walk or carry, the same shot needs a sightline at the far
      // end and in the middle. The bearers move with the focus of the shot.
      if (end) {
        this.world(end[0] - L[0] + seeAt[0], seeAt[1], end[2] - L[2] + seeAt[2], _v);
        const dx = _v[0] - px, dz = _v[2] - pz;
        let body = 0;
        for (const u of [0, .25, .5, .75, 1]) {
          // Keep the lens at its actual height above a sloping path.
          const X = px + dx * u, Y = y - rise * u, Z = pz + dz * u;
          cover = Math.max(cover, mask.cover(x, Y, z, X, py, Z, .15, u));
          if (carrying) {
            // The face can be clear between two bearers even when a
            // white helmet hides the rest of the stretcher.
            for (const along of [.38, .75, 1.15, 1.5]) {
              body += mask.cover(x, Y, z, X + this.at.s * along, py - .06, Z + this.at.c * along, .17, u);
            }
          }
        }
        if (carrying) {
          cost += .85 * body / 20;
          const far = Math.max(Math.hypot(px - x, pz - z), Math.hypot(px + dx - x, pz + dz - z));
          cost += .55 * Math.max(0, .32 - (y - py - Math.max(0, rise)) / far);
        }
      }
      if (loading) {
        // Look between the two pushers and through the rear opening.
        // Too far to the side, a door masks the bed as it goes in.
        const d = Math.max(1, L[2] - f[2]);
        cost += .6 * Math.abs((f[0] - L[0]) / d) + .75 * Math.abs((f[1] - L[1]) / d - .31);
      }
      if (this.hidden) {
        // The ambulance is about to pull away. Keep its rear doors
        // visible above the line of people who stay by the roadside.
        cost += .04 * Math.abs(f[0]);
        for (const advance of [0, 4, 10]) {
          const p = this.world(0, 1.12, advance);
          cover = Math.max(cover, mask.cover(x, y, z, p[0], p[1], p[2], .45));
        }
      }
      if (c.to) {
        const tx = c.to[0] - L[0], tz = c.to[2] - L[2];
        const [X, Y, Z] = this.world(L[0] + (tx * cs + tz * sn) * near, c.to[1] + up, L[2] + (-tx * sn + tz * cs) * near);
        const h = Math.max(Y, this.rescue.ground(X, Z) + 1.25);
        if (this._crosses(x, z, X, Z)) cost += .6;
        if (this.crowd.casualties?.solids?.hit(X, Z, .35)) s *= .5;
        for (const u of [.25, .5, .75, 1]) if (this._leaves(mix(x, X, u), mix(z, Z, u))) { cost += 1.2; break; }
        for (const p of pts) s = Math.min(s, .2 + this.sight(X, h, Z, p[0], p[1], p[2], false));
        cover = Math.max(cover, mask.cover(X, h, Z, px, py, pz));
      }
      cost += cover * .88;
      let v = s - cost;
      if (v > best) { this.world(L[0], L[1], L[2]); v -= this._covered(x, y, z, _w[0], _w[1], _w[2], c.fov * (c.fovTo ? 0.5 * (1 + c.fovTo / c.fov) : 1)) + this._edges(c, L, f); }
      if (v > best) { best = v; pick = { c, turn, near, up, clear: s, cover }; }
    };
    list.forEach((c, i) => test(c, 0, 1, 0, 0.04 * i));
    // Leave the original height range on privacy-screen shots.
    const levels = carrying ? [0, .9, 2.1, 3.6] : r.then && !loading ? [0, .9] : [0, .9, 2.1];
    if (best < .93) list.forEach((c, i) => {
      for (const q of [.25, -.25, .5, -.5, .8, -.8, 1.2, -1.2, 1.7, -1.7, 2.3, -2.3, 3.1]) {
        if (Math.abs(q) > (r.swing ?? 9)) continue;
        for (const n of [1, .75, .55]) for (const up of levels) {
          const penalty = .08 + .04 * i + .05 * Math.abs(q) + .1 * (1 - n) + .03 * up;
          if (1 - penalty > best) test(c, q, n, up, penalty);
        }
      }
    });
    if (recut && (!pick || pick.cover > .45 || pick.clear < .7)) return;
    this.view = pick ?? { c: list[0], turn: 0, near: 1, up: 0, clear: 0 };
    { const c = this.view.c, L = typeof c.at === "function" ? c.at() : c.at, cs = Math.cos(this.view.turn), sn = Math.sin(this.view.turn), dx = c.from[0] - L[0], dz = c.from[2] - L[2]; this.world(L[0] + (dx * cs + dz * sn) * this.view.near, c.from[1], L[2] + (-dx * sn + dz * cs) * this.view.near); E.x = _w[0]; E.y = _w[1]; E.z = _w[2]; }
    E.y = Math.max(E.y + this.view.up, this.rescue.ground(E.x, E.z) + 1.25);
    this._still = -1; this._reframed = this.age;
    E.on = true; E.cut = true; E.name = r.name; if (this.sc.byPlayer || this.camOn) this._lit = 1;
    { const c = this.view.c, l = typeof c.at === "function" ? c.at() : c.at, m = this.lamp; this.world(l[0], l[1], l[2]); m.lx = _w[0]; m.ly = _w[1] - 0.3; m.lz = _w[2]; const a = Math.atan2(E.x - m.lx, E.z - m.lz) + 0.62; m.x = m.lx + Math.sin(a) * 11; m.y = m.ly + 6.8; m.z = m.lz + Math.cos(a) * 11; }
  }
  /** What depends on where the camera stands: who leaves its line, and where the screens go. */
  _since(r) {
    if (!r.then) return;
    const e = this.local([this.eye.x, this.eye.y, this.eye.z]); r.then(e[0] > 0 ? 1 : -1, e);
    for (const p of this.people) if (p.actor && p.used && p.late) {
      p.late = false;
      p.shown = true;
      if (!p.behind) this._keepOff(p);
      p.settle(this.room);
      if (!p.behind) this.bodies.placeObserver(p, this.people);
    }
    this._overScreens(r);
  }
  /** Heads show above the screens, also where he lies in a hollow: the camera goes up as far as that takes. */
  _overScreens(r) {
    const E = this.eye; let up = 0;
    for (const s of r.see ?? []) {
      const q = typeof s === "function" ? s() : s, w = this.world(q[0], q[1], q[2]), x = w[0], y = w[1], z = w[2], dx = x - E.x, dz = z - E.z, l = dx * dx + dz * dz || 1;
      for (const p of this.people) if (p.used && p.shown && p.behind) {
        const v = this.world(p.x, 0, p.z, _v), ex = v[0] - E.x, ez = v[2] - E.z, u = (ex * dx + ez * dz) / l; if (u < 0.2 || u > 0.97 || Math.hypot(ex - dx * u, ez - dz * u) > 1.1) continue;
        const edge = this.rescue.ground(v[0], v[2]) + 2.0; up = Math.max(up, (edge - y * u) / (1 - u) - E.y);
      }
    }
    if (up > 0) { up = Math.min(up, 3.2); this.view.up += up; E.y += up; }
  }
  /** A passing elbow is transient. A vehicle, or somebody who stops
   * in the sightline, may need a new angle without replaying the scene. */
  _watch(dt) {
    const r = this.shot;
    this._look -= dt;
    if (this._look > 0 || !r?.see?.length || !this.view || this.hidden || r.then) return;
    this._look = .25;
    if (this.age - this._reframed < 1.4 || this.d - this.t < .85) { this._shut = 0; return; }
    const E = this.eye, first = r.see[0], q = typeof first === "function" ? first() : first;
    const [x, y, z] = this.world(q[0], q[1], q[2]);
    this.foreground.sample(this, x, z);
    const cover = this.foreground.cover(E.x, E.y, E.z, x, y, z);
    const closed = this.sight(E.x, E.y, E.z, x, y, z, false) < .5;
    this._shut = closed || cover > .51 ? this._shut + .25 : 0;
    if (this._shut >= .5) {
      this._shut = 0;
      this._aim(r, true);
    }
  }
  lampMoved() { const l = this._lit; this._lit = 0; return l; }
  /** The app's camera, if the player watches. Slow, a little alive, and never in a cut's way. */
  camera(cam, dt, place = null) {
    this.seen = 2;
    if (this.due) this._cut();
    const E = this.eye, W = this.view2;
    const watching = place ? this.sc?.pos === place : this.sc?.byPlayer;
    if (!this.live || this.over || !this.view || !watching) {
      this.camOn = W.camera(cam, dt, place);
      if (this.camOn) E.fov = W.eye.fov;
      return this.camOn;
    }
    this.camOn = true; W.on = false; if (this.shot.rides) this.atVehicle(ahead(this.shot.rides, dt)); this._watch(dt); // the camera drives along
    const V = this.view;
    const c = V.c, u = ease(clamp(this.t / Math.max(1, this.d), 0, 1)), L0 = typeof c.at === "function" ? c.at() : c.at, cs = Math.cos(V.turn), sn = Math.sin(V.turn);
    const A = this._still === this.k ? this._anchor : (this._still = this.k, this._anchor = [...L0], this._soft = [...L0], this._anchor); // the place it turns about stays, the look may follow
    const from = c.to ? [mix(c.from[0], c.to[0], u), mix(c.from[1], c.to[1], u), mix(c.from[2], c.to[2], u)] : c.from, dx = from[0] - A[0], dz = from[2] - A[2];
    const f = [A[0] + (dx * cs + dz * sn) * V.near, from[1] + V.up, A[2] + (-dx * sn + dz * cs) * V.near];
    f[1] = Math.max(f[1], this.ground(f[0], f[2]) + 1.25);
    // Start on the team. Ease the pan onto the departing vehicle as it
    // gathers speed so even a side angle keeps the ambulance in frame.
    const v = this.leaving;
    let aim = L0;
    if (v?.state && this.hidden) {
      const to = this.local([v.x, v.y + 1.1, v.z], _v);
      const follow = ease(clamp(Math.hypot(to[0], to[2]) / 5, 0, 1));
      for (let i = 0; i < 3; i++) to[i] = mix(L0[i], to[i], follow);
      aim = to;
    }
    const S = this._soft, k = 1 - Math.exp(-(this.shot.follow ?? 3.2) * (dt || 0));
    for (let i = 0; i < 3; i++) S[i] += (aim[i] - S[i]) * k;
    const t = this.age, w = 0.006 * Math.hypot(f[0] - S[0], f[2] - S[2]) / 8; // a hand on the tripod
    this.world(f[0], f[1], f[2]); cam.position.set(_w[0], _w[1], _w[2]); E.x = _w[0]; E.y = _w[1]; E.z = _w[2];
    this.world(S[0] + w * (Math.sin(t * 0.83) + 0.5 * Math.sin(t * 2.1)), S[1] + w * (Math.sin(t * 0.71 + 2) + 0.4 * Math.sin(t * 1.9)), S[2] + w * Math.sin(t * 0.63 + 4));
    E.lx = _w[0]; E.ly = _w[1]; E.lz = _w[2]; E.fov = Math.atan(Math.tan(c.fov * (c.fovTo ? mix(1, c.fovTo / c.fov, u) : 1) * Math.PI / 360) / V.near) * 360 / Math.PI; // nearer, and the picture as wide
    if (this.shot.end && this.bed.on) {
      // Follow the size of the group with a gentle optical zoom. Keep
      // the long end of the walk from receding into the background.
      const distance = Math.hypot(E.x - E.lx, E.y - E.ly, E.z - E.lz);
      const group = 2 * Math.atan(2.28 / Math.max(1, distance)) * 180 / Math.PI;
      E.fov = Math.min(E.fov, Math.max(14, group));
    }
    cam.up.set(0, 1, 0); cam.lookAt(_w[0], _w[1], _w[2]);
    if (cam.isPerspectiveCamera && Math.abs(cam.fov - E.fov) > 0.01) { cam.fov = E.fov; cam.updateProjectionMatrix(); }
    return true;
  }
}

