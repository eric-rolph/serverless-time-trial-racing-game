/**
 * wreck-view.js — where the camera stands while the crews work round a car whose driver needs no doctor.
 *
 *   const view = new WreckView(stage)           rescue-medical.js makes it; stage lends the line of sight
 *   view.camera(camera, dt, place)              places the camera and returns true, or false when there is nothing to look at
 *
 * A small television director: wide while they come, close when he opens the belts, with him while he walks, wide again for the
 * crane. Twice and more a second it looks whether something has come between, and goes on to a free side when it has. Never in
 * a tree, never through a fence, never with a vehicle or somebody's back before the lens.
 */
import { BONES } from "./driver-figure.js";
import { clamp, ease, mix } from "./medical-people.js";
import { ahead } from "./medical-ride.js";

const PARKED = 2, OUT = 3, LIFT_FIRST = 1, LIFT_LAST = 8, FLATBED = 4;
const LOOK_AGAIN = 0.25, PATIENCE = 0.48, SHORTEST = 4, RINGS = [1, 0.8, 1.25, 0.65, 1.5], HIGH = [0, 0.8, 2.2, 4.0];
// Replay boom offsets in metres (rise, sideways). Look around narrow
// obstacles before resorting to a steep overhead view.
const CHASE = [[0, 0], [.95, 0], [2.1, 0], [2.1, 3.25], [2.1, -3.25], [3.7, 0], [5.8, 0]];
const boomPull = (up, side) => Math.min(.8, up * .138 + Math.abs(side) * .1);
// what is shown: metres of height in the picture, distance, height of the lens, how long at most from one side
const SHOTS = {
  arrive: { tall: 4.6, d: 11, up: 2.1, long: 22 }, cockpit: { tall: 2.7, d: 6.6, up: 1.9, long: 15 }, with: { tall: 3.3, d: 8.5, up: 1.8, long: 16 },
  ride: { tall: 3.3, d: 8.5, up: 1.8, long: 12 }, car: { tall: 5.2, d: 13, up: 2.6, long: 18 }, crane: { tall: 8.2, d: 18, up: 2.6, long: 16 }, leaving: { tall: 6.4, d: 15, up: 2.6, long: 1e9 }, gone: { tall: 6.4, d: 14, up: 2.6, long: 1e9 },
};

const ALONG = 7, LOOK = { x: 0, y: 0, z: 0 }; // s beside the car that takes him away

export class WreckView {
  constructor(stage) {
    this.stage = stage; this.R = stage.rescue;
    this.eye = { x: 0, y: 0, z: 0, fov: 35 }; this.c = [0, 0, 0]; this.want = [0, 0, 0]; this.face = 0; this.best = {};
    this.reset();
  }
  reset() { this.helmet = this.alternate = this.boom = null; this.kind = ""; this.t = this.since = this.shut = this.wait = 0; this.on = false; this.had = null; this.fov = 0; this.age = 0; this.cuts = 0; this.home = this.homeOf = this.through = this.taxi = null; this.along = 0; this.seated = false; this.away = 0; this._dx = this._dz = undefined; }

  /** What there is to see now: the kind of picture, its middle in this.want, and the side it is best seen from in this.face. */
  _subject(sc, place) {
    this.helmet = null;
    const w = this.want, R = this.R;
    if (!sc) { if (!place) return ""; w[0] = place.x; w[1] = place.y + 0.9; w[2] = place.z; this.face = NaN; return "arrive"; }
    const D = sc.begun ? sc.drv : null, held = R.wreckPose[sc.index], car = held?.active ? sc.P : sc.pos, van = sc.vehicles[FLATBED], y = sc.gy;
    if (this.homeOf !== sc) { this.homeOf = sc; this.home = [sc.pos.x, y + 0.9, sc.pos.z]; if (this.kind === "gone") this.kind = ""; this.away = 0; this.seated = false; }
    const H = this.home; this.through = null;
    const q = held?.active ? held.quat : null, ux = q ? 2 * (q.x * q.y - q.w * q.z) : 0, uz = q ? 2 * (q.y * q.z + q.w * q.x) : 0, onSide = ux * ux + uz * uz > 0.36, open = onSide ? Math.atan2(ux, uz) : NaN; // where the cockpit looks when it lies on its side
    if (D && !sc.driverDone && D.phase !== "in the car") {
      if (!D.out) {
        w[0] = car.x; w[1] = y + 0.95; w[2] = car.z; this.face = onSide ? open : sc.yaw;
        this.seated ||= sc.t > 5 && (D.seated === false || /belt|wheel|stand|out|help|cut|crawl|jump/.test(D.phase)); // from now on it is about him
        // The cockpit can be well above the ground on an inclined wreck. Follow the
        // helmet over the halo and along the nose, keeping the car in the lower frame.
        const head = R.drivers?.actors[sc.index]?.m?.body?.pos[BONES.head];
        if (this.seated && head && Math.hypot(head[0] - car.x, head[2] - car.z) < 4) {
          this.helmet = head;
          w[0] = mix(car.x, head[0], .68);
          w[1] = Math.max(w[1], head[1] - .64);
          w[2] = mix(car.z, head[2], .68);
        }
        return this.seated ? "cockpit" : "arrive";
      }
      const vx = D.x - (this._dx ?? D.x), vz = D.z - (this._dz ?? D.z); if (vx * vx + vz * vz > 0.04) { this.face = Math.atan2(vx, vz); this._dx = D.x; this._dz = D.z; } else if (this._dx === undefined) { this._dx = D.x; this._dz = D.z; }
      // Keep a standing driver's upper body clear, and come down
      // with him as he crouches, sits down or gets into a response car.
      const head = R.drivers?.actors[sc.index]?.m?.body?.pos[BONES.head];
      const ground = R.ground(D.x, D.z), floor = Number.isFinite(ground) ? ground : y;
      const height = head && Math.hypot(head[0] - D.x, head[2] - D.z) < 1 ? head[1] - floor : 1.55;
      w[0] = D.x; w[1] = floor + clamp(height * .79, .42, 1.36); w[2] = D.z;
      if (!/gets in/.test(D.phase)) return "with";
      let near = 36; for (const v of R.vehicles) if (v.state) { const e = (v.x - D.x) ** 2 + (v.z - D.z) ** 2; if (e < near) { near = e; this.through = v; } }
      return "ride";
    }
    if (van?.state && sc.lift >= LIFT_FIRST) this.through = van; // the car hangs over it or stands on it
    if (van?.state === PARKED && sc.lift >= LIFT_FIRST && sc.lift <= LIFT_LAST) { w[0] = mix(car.x, van.x, 0.42); w[1] = y + 1.7; w[2] = mix(car.z, van.z, 0.42); this.face = NaN; return "crane"; }
    if (held?.removed) return "";
    w[0] = car.x; w[1] = Math.max(y, car.y - 0.3) + 0.9; w[2] = car.z; this.face = open;
    const far = Math.hypot(w[0] - H[0], w[2] - H[2]); // on the truck and away: one picture follows it, then the place is empty
    return far > 45 || this.kind === "gone" ? "" : this.kind === "leaving" || far > 4 && van?.state === OUT ? "leaving" : "car";
  }
  /** Somebody close in front of the lens, or his back in most of the picture? */
  _people(x, z, lx, lz, tall = 3, near = 3.2) {
    const gx = lx - x, gz = lz - z, g = Math.hypot(gx, gz) || 1, A = this.R.crew, wide = tall * 0.88 / g; let cut = 0;
    for (let i = 0; i < A.length; i++) {
      const c = A[i]; if (c.phase < 2 || c.phase > 4) continue;
      const ex = c.px - x, ez = c.pz - z, e = ex * ex + ez * ez; if (e < near) return 2;
      const on = (ex * gx + ez * gz) / g, off = Math.abs(ex * gz - ez * gx) / g; if (on > 0 && on < g - 1.1 && off < 0.34) return 1;
      if (on > 0 && on < g * 0.72 && Math.abs(off / on - wide) * on < 0.45) cut = 0.7; // half of him at the edge of the picture
    }
    const all = this.stage.crowd._actors; // whoever stands about there
    for (let i = 0; i < all.length; i++) { const a = all[i]; if (!a.active || a.taken || a.cast) continue; const ex = a.x - x, ez = a.z - z, e = ex * ex + ez * ez; if (e < 3.2) return 2; if (e < 40) { const on = (ex * gx + ez * gz) / g; if (on > 0 && on < g - 1.1 && Math.abs(ex * gz - ez * gx) / g < 0.34) return 1; } }
    return cut;
  }
  /** 1 free, 0 shut, from there to what is shown. */
  _free(x, y, z, S) {
    const w = this.want, G = this.through;
    const a = this.stage.sight(x, y, z, w[0], w[1], w[2], false, G);
    if (a <= 0) return 0;
    const cover = this.stage.foreground.cover(x, y, z, w[0], w[1], w[2], Math.min(.65, S.tall * .085));
    const high = this.stage.sight(x, y, z, w[0], w[1] + S.tall * .16, w[2], false, G);
    let clear = .8 * Math.min(a, 1 - cover) + .2 * high;
    if (this.helmet) {
      const [hx, hy, hz] = this.helmet;
      const sight = this.stage.sight(x, y, z, hx, hy, hz, false, G);
      clear = Math.min(clear, sight, 1 - this.stage.foreground.cover(x, y, z, hx, hy, hz, .2));
    }
    if (this.wings) {
      // A low rail can leave the roll hoop visible while hiding both
      // wings. Inspect the full projected width and length of the car.
      let lost = 0;
      for (const p of this.wings) {
        const free = this.stage.sight(x, y, z, p.x, p.y, p.z, false, G);
        lost += 1 - Math.min(free, 1 - this.stage.foreground.cover(x, y, z, p.x, p.y, p.z, .35));
        if (lost > 3) break;
      }
      clear = Math.min(clear, Math.max(.1, 1 - .26 * lost));
    }
    return clear;
  }
  _choose(kind, from, sampled = false) {
    const S = SHOTS[kind], G = this.stage, w = this.want, B = this.best, solids = G.crowd.casualties?.solids, base = Number.isFinite(this.face) ? this.face : from;
    if (!sampled) G.foreground.sample(G, w[0], w[2]);
    let top = -9;
    for (let k = 0; k < 20; k++) for (let r = 0; r < RINGS.length; r++) for (let h = 0; h < HIGH.length; h++) {
      const yaw = base + (k & 1 ? -1 : 1) * Math.ceil(k / 2) * Math.PI / 10, d = S.d * RINGS[r], x = w[0] + Math.sin(yaw) * d, z = w[2] + Math.cos(yaw) * d;
      const off = Math.abs(yaw - base), far = Math.abs(Math.atan2(Math.sin(yaw - from), Math.cos(yaw - from)));
      let v = 1 - 0.05 * off - 0.03 * far - 0.09 * r - 0.07 * h + (off > 0.35 && off < 1.2 ? 0.05 : 0);
      if (this.on && !this.fresh && far < 0.5) v -= 0.12; // the next picture from the same side is a jump, not a cut
      if (v <= top) continue;
      const g = this.R.ground(x, z); if (!Number.isFinite(g)) continue;
      const y = Math.max(g + 1.5, w[1] - 0.9 + S.up) + HIGH[h] + (kind === "with" ? .55 : 0);
      if (solids?.hit(x, z, 0.5) || G._toppled(x, z, 0.8) || G._inTree(x, z) || this._vanAt(x, z)) continue;
      const p = this._people(x, z, w[0], w[2], S.tall, 8); if (p === 2) continue;
      v -= 0.14 * p + (G._vanBefore(x, z, w[0], w[2], 30) ? 0.3 : 0) + (G._leaves(x, z, w[0], w[2]) ? 1.2 : 0); if (v <= top) continue;
      if (G._crosses(x, z, w[0], w[2])) v -= 0.5; if (v <= top) continue;
      const f = this._free(x, y, z, S); v -= 0.9 * (1 - f); if (v <= top) continue;
      if (kind === "with" && Number.isFinite(this.face)) {
        // He will walk into the next patch of road before this shot ends.
        // Prefer a clear route past a van or a group of marshals.
        const X = w[0] + Math.sin(this.face) * 1.8, Z = w[2] + Math.cos(this.face) * 1.8;
        const clear = G.sight(x, y, z, X, w[1], Z, false, this.through);
        v -= .4 * Math.max(1 - clear, G.foreground.cover(x, y, z, X, w[1], Z, .2));
        if (v <= top) continue;
      }
      v -= 0.8 * G._covered(x, y, z, w[0], w[1], w[2], 2 * Math.atan(S.tall / 2 / d) * 57.3); if (v <= top) continue;
      top = v; B.x = x; B.y = y; B.z = z; B.d = d; B.v = v; B.f = f;
    }
    return top > -9;
  }
  _vanAt(x, z) { for (const v of this.R.vehicles) if (v.state && Math.hypot(v.x - x, v.z - z) < v.spec.L / 2 + 1.4) return true; return false; }

  _sampleCar(car, rivals, player) {
    const pos = car.position, W = this.want, G = this.stage;
    W[0] = pos.x; W[1] = pos.y + .42; W[2] = pos.z;
    this.wings ??= Array.from({ length: 6 }, () => pos.clone());
    for (let i = 0; i < 6; i++) {
      this.wings[i].set((i & 1) ? -.72 : .72, .27, (Math.floor(i / 2) - 1) * 1.8)
        .applyQuaternion(car.quaternion).add(pos);
    }
    G.foreground.sample(G, W[0], W[2], rivals, player);
  }

  /** A replay chase is still a chase. Keep the heading, pull the boom
   * up and in when blocked, then let it settle back more slowly. */
  chase(eye, aim, car, dt, rivals, player, snap, incident) {
    if (!incident && !this.boom) return;
    const state = this.boom ??= { last: car.position.clone(), car: null, wait: 0, up: 0, target: 0, side: 0, offset: 0 };
    const pos = car.position, moved = state.last.distanceToSquared(pos);
    const jump = snap || state.car !== car || moved > 35 * 35;
    const dx = eye.z - pos.z, dz = pos.x - eye.x, span = Math.max(1, Math.hypot(dx, dz));
    if (!incident) {
      state.target = state.offset = 0; state.wait = 0;
      if (jump || Math.max(state.up, Math.abs(state.side)) < .001) { this.boom = null; return; }
    } else if (jump || (state.wait -= dt) <= 0 || moved > 3 * 3) {
      state.wait = .15; state.car = car; state.last.copy(pos);
      this._sampleCar(car, rivals, player);
      const preferred = !jump && state.side < 0 ? -1 : 1;
      let best = -1;
      for (const [up, side] of CHASE) {
        const pull = boomPull(up, side), shift = preferred * side / span;
        const x = mix(eye.x, pos.x, pull) + shift * dx, y = eye.y + up, z = mix(eye.z, pos.z, pull) + shift * dz;
        let clear = y > pos.y + .8 ? this._free(x, y, z, SHOTS.car) : 0;
        // A free ray above the Armco can still pass through catch fencing.
        if (clear && this.stage._crosses(x, z, pos.x, pos.z)) clear *= .5;
        if (clear > best) { state.target = up; state.offset = preferred * side; best = clear; }
        if (clear >= .7) break;
      }
    }
    let step = jump ? 1 : 1 - Math.exp(-(state.target > state.up ? 19 : 4) * dt);
    // Share the return rate between the sideways pan and the drop.
    // Dropping the arm moves the aim point as well as the eye.
    if (!jump && !state.offset && state.side && state.up >= state.target) {
      const travel = Math.hypot(state.side, 1.5 * (state.up - state.target));
      step = Math.min(step, 4.5 * dt / travel);
    }
    state.up += (state.target - state.up) * step;
    state.side += (state.offset - state.side) * step;
    if (Math.max(state.up, Math.abs(state.side)) < .001) return;
    const pull = boomPull(state.up, state.side), shift = state.side / span;
    eye.x = mix(eye.x, pos.x, pull) + shift * dx; eye.z = mix(eye.z, pos.z, pull) + shift * dz; eye.y += state.up;
    // Keep the rear wing in frame as the elevated lens gets closer.
    const centre = Math.min(1, state.up * .45);
    aim.x = mix(aim.x, pos.x, centre); aim.z = mix(aim.z, pos.z, centre); aim.y = mix(aim.y, pos.y + .35, centre);
  }

  /** Reuse the wreck sightlines for a pinned broadcast camera. A car
   * can finish a spin behind the barrier or the stand its usual tripod
   * overlooks. Keep filmPass in control of cuts, the lens and pan. */
  trackside(shot, car, dt, incident, rivals, player, reset = false, station = shot.anchor) {
    const pos = car.position, W = this.want, G = this.stage;
    const moved = Math.hypot(pos.x - W[0], pos.z - W[2]);
    if (reset || this.had !== car || moved > 20 || !incident) {
      this.reset();
      if (!incident) return shot;
      this.had = car;
    }
    this.wait -= dt;
    if (this.wait > 0 && moved < 3) return this.alternate ?? shot;
    this.wait = .2;
    this._sampleCar(car, rivals, player);
    const lens = this.alternate ?? shot;
    const p = lens.pos, d = p.distanceTo(pos);
    const blocked = d < 4 || d > (this.alternate ? 29 : 112)
      || G._leaves(p.x, p.z, W[0], W[2]) || this._vanAt(p.x, p.z)
      || this._free(p.x, p.y, p.z, SHOTS.car) < .75;
    if (!blocked) {
      this.on = true; this.shut = 0;
      return lens;
    }
    // Let passing cars clear the frame. Static obstacles and a first
    // look at a new subject warrant finding a good view immediately.
    if (this.on && moved < 3 && d > 4 && d < (this.alternate ? 29 : 112) && this.shut++ === 0) return lens;
    this.on = true;
    this.shut = 0;
    const from = this.face = Math.atan2(shot.pos.x - pos.x, shot.pos.z - pos.z);
    if (!this._choose("car", from, true) || this.best.f < .6) return lens;
    const b = this.best;
    this.alternate = { pos: shot.pos.clone().set(b.x, b.y, b.z), archetype: "telephoto",
      anchor: station, cornerTag: shot.cornerTag, camTag: "Trackside" };
    return this.alternate;
  }

  /** He sits in the doctor's car and it drives off: the picture goes along beside his window for a while. */
  _along(sc, cam, dt) {
    const D = sc?.begun ? sc.drv : null; if (!D) { this.taxi = null; return false; }
    if (D.phase !== "in the car") { this.taxi = null; this.along = 0; return false; }
    if (!this.taxi && !this.along) for (const v of sc.vehicles) if (v?.guest) this.taxi = v;
    const v = this.taxi; if (!v || v.state !== OUT || v.v < 0.4) { if (v && this.along) { this.taxi = null; } return false; }
    const p = ahead(v, dt), r = v.side > 0 ? -1 : 1, u = ease(clamp(this.along / ALONG, 0, 1)), s = Math.sin(p.yaw), k = Math.cos(p.yaw), E = this.eye, c = this.c, first = this.along === 0;
    const at = (x, y, z, o) => { o.x = p.x + k * x + s * z; o.y = p.y + y; o.z = p.z - s * x + k * z; };
    at(r * mix(4.6, 3.7, u), mix(1.6, 1.5, u), mix(2.7, 0.2, u), E); const g = this.R.ground(E.x, E.z); if (g === g) E.y = Math.max(E.y, g + 1.2); at(r * 0.3, 1.1, -0.45, LOOK); c[0] = LOOK.x; c[1] = LOOK.y; c[2] = LOOK.z;
    this.along += dt; this.blind = this.stage.sight(E.x, E.y, E.z, LOOK.x, LOOK.y, LOOK.z, false, v) < 0.4 ? (this.blind || 0) + dt : 0;
    if (this.along > ALONG || this.blind > 0.4 || first && this.blind) { this.taxi = null; this.along = 99; this.on = false; return false; } // back to the car, from a new place
    E.fov = this.fov = 36; this.on = true; this.kind = "aboard"; this.had = sc; this.t = 9; if (first) this.cuts++;
    cam.position.set(E.x, E.y, E.z); cam.up.set(0, 1, 0); cam.lookAt(LOOK.x, LOOK.y, LOOK.z); if (cam.isPerspectiveCamera && Math.abs(cam.fov - 36) > 0.01) { cam.fov = 36; cam.updateProjectionMatrix(); }
    return true;
  }

  camera(cam, dt, place = null) {
    const R = this.R; let sc = null;
    for (const s of R.scenes) if (s.on && (place ? s.pos === place : s.byPlayer)) sc = s;
    if (this._along(sc, cam, dt)) return true;
    let kind = this._subject(sc, place);
    if (!kind) { if (!this.on) return false; kind = "gone"; if (this.kind !== "gone") { this.kind = kind; } } // the place stays in the picture
    this.t += dt; this.age += dt; this.wait -= dt;
    const w = this.want, c = this.c, E = this.eye, S = SHOTS[kind], who = place ?? sc;
    let cut = !this.on || kind !== "gone" && who !== this.had;
    if (kind === "gone") { this.away += dt; if (this.home && this.away > 2.5) { w[0] = this.home[0]; w[1] = this.home[1]; w[2] = this.home[2]; } } // a slow look back to where it stood
    if (kind === "leaving" && this.kind !== "leaving" && !cut) this.kind = kind;
    if (kind !== "gone" && kind !== "leaving" && !cut) {
      if (kind !== this.kind) { if (kind === "with" && this.kind === "cockpit" && this.shut === 0 && Math.hypot(E.x - w[0], E.z - w[2]) < 11) this.kind = kind; else cut = this.t > SHORTEST; } // over the side in one picture
      if (this.wait <= 0) {
        this.wait = LOOK_AGAIN;
        this.stage.foreground.sample(this.stage, w[0], w[2]);
        const p = Math.floor(this._people(E.x, E.z, w[0], w[2])), hit = p === 2 || this._vanAt(E.x, E.z) || kind !== "ride" && Math.hypot(E.x - w[0], E.z - w[2]) < 3.4;
        this.shut = hit ? 9 : p === 1 || this._free(E.x, E.y, E.z, S) < 0.5 ? this.shut + LOOK_AGAIN : 0; // somebody walks into the lens: at once
      }
      if (this.shut > PATIENCE && this.t > (this.shut >= 9 ? 0.8 : 2.2) || this.t > S.long || Math.hypot(E.x - w[0], E.z - w[2]) > S.d * 1.9 && this.t > SHORTEST) cut = true;
    }
    if (cut) {
      const from = this.on ? Math.atan2(E.x - w[0], E.z - w[2]) : Math.atan2(cam.position.x - w[0], cam.position.z - w[2]); this.fresh = !this.on;
      if (this._choose(kind, from) && (!this.on || this.kind !== kind || who !== this.had || (this.shut > 0 ? this.shut >= 9 || this.best.f > 0.5 : this.best.v > 0.45))) {
        const B = this.best; E.x = B.x; E.y = B.y; E.z = B.z; c[0] = w[0]; c[1] = w[1]; c[2] = w[2]; this.fov = 0; this.cuts++;
        const m = this.stage.lamp, a = Math.atan2(E.x - w[0], E.z - w[2]) + 0.62; m.lx = w[0]; m.ly = w[1] - 0.3; m.lz = w[2]; m.x = m.lx + Math.sin(a) * 11; m.y = m.ly + 6.8; m.z = m.lz + Math.cos(a) * 11; this.stage._lit = 1;
      } else if (!this.on) return false;
      this.on = true; this.kind = kind; this.had = who; this.t = 0; this.shut = 0; this.wait = LOOK_AGAIN;
    }
    const k = 1 - Math.exp(-(kind === "gone" ? 0.45 : 2.6) * dt);
    // Pan calmly, but follow the drop from an elevated cockpit before the
    // driver lands. Do not speed up lateral tracking or chase small head bob.
    const drop = this.helmet ? clamp((c[1] - w[1] - .10) * 2, 0, 1) : 0;
    const tilt = drop > 0 ? 1 - Math.exp(-(2.6 + 2.4 * drop) * dt) : k;
    c[0] += (w[0] - c[0]) * k;
    c[1] += (w[1] - c[1]) * tilt;
    c[2] += (w[2] - c[2]) * k;
    const d = Math.max(3, Math.hypot(E.x - c[0], E.y - c[1], E.z - c[2])), shown = SHOTS[this.kind].tall, u = ease(clamp(this.t / 9, 0, 1)), f = 2 * Math.atan(shown * (1.12 - 0.12 * u) / 2 / d) * 180 / Math.PI;
    this.fov = this.fov ? this.fov + (clamp(f, 14, 52) - this.fov) * (1 - Math.exp(-1.6 * dt)) : clamp(f, 14, 52); E.fov = this.fov;
    const t = this.age, q = 0.0007 * d; cam.position.set(E.x, E.y, E.z); cam.up.set(0, 1, 0);
    cam.lookAt(c[0] + q * (Math.sin(t * 0.83) + 0.5 * Math.sin(t * 2.1)), c[1] + q * (Math.sin(t * 0.71 + 2) + 0.4 * Math.sin(t * 1.9)), c[2] + q * Math.sin(t * 0.63 + 4));
    if (cam.isPerspectiveCamera && Math.abs(cam.fov - E.fov) > 0.01) { cam.fov = E.fov; cam.updateProjectionMatrix(); }
    return true;
  }
}
