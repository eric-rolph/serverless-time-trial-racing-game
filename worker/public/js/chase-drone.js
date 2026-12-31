// A racing drone that films the race for television, as in the live pictures of 2026: small, very fast, loud. It takes one
// stretch of road, drops in from above in front of the cars, lets them pass beneath and chases them: a good fight, or the
// leader. Then it pulls up and away. Only the picture and the sound read it; nothing in the race knows of it.
//
// It flies by force, not on rails: the wanted place gives a wanted acceleration, limited by what the rotors can pull, and
// the body leans into the thrust it needs against weight and air. So it is flat out behind a car on a straight and has to
// cut corners to keep up, which is how the real ones look.
import * as THREE from "../vendor/three.module.js";

const clamp = (v, a, b) => Math.min(b, Math.max(a, v)), smooth = (t) => { const x = clamp(t, 0, 1); return x * x * (3 - 2 * x); };
const G = 9.81;
export const LIMITS = Object.freeze({ speed: 97, pull: 46, drag: 0.0036 }); // m/s (350 km/h); m/s² of thrust beyond its weight (300 km/h in 4 s with the air against it); 1/m
const LOW = 2.9, UNDER = 3.0, GANTRY = 130, FLOOR = 2.3; // m above the road at least; height beneath the start bridge (its lamps hang at 4.5 m), and how far before it the drone comes down; m it never goes below while it films
const NEAR = 1.15; // s: two cars this close are a fight

/** 0.46 m from motor to motor: carbon cross, four rotors, a camera under a clear dome in front, a battery on top. */
function body() {
  const position = [], normal = [], color = [];
  const part = (g, hex, x, y, z, rx = 0, ry = 0, rz = 0, gain = 1) => {
    g = g.index ? g.toNonIndexed() : g;
    g.rotateZ(rz).rotateX(rx).rotateY(ry).translate(x, y, z);
    const c = new THREE.Color(hex), p = g.attributes.position.array, n = g.attributes.normal.array;
    for (let i = 0; i < p.length; i += 3) { position.push(p[i], p[i + 1], p[i + 2]); normal.push(n[i], n[i + 1], n[i + 2]); color.push(c.r * gain, c.g * gain, c.b * gain); }
    g.dispose();
  };
  const carbon = 0x17191c, alloy = 0x8f979f;
  part(new THREE.CapsuleGeometry(0.046, 0.17, 4, 10), 0x24282d, 0, 0.016, -0.005, Math.PI / 2); // fairing
  part(new THREE.BoxGeometry(0.056, 0.036, 0.14), 0xd43a1f, 0, 0.066, -0.012); // battery
  part(new THREE.BoxGeometry(0.062, 0.006, 0.030), 0x101214, 0, 0.086, -0.012); // its strap
  part(new THREE.SphereGeometry(0.036, 12, 8), 0x0b0d10, 0, 0.000, 0.128); // camera ball
  part(new THREE.CylinderGeometry(0.017, 0.019, 0.020, 12), 0x2d4a66, 0, -0.004, 0.163, Math.PI / 2 + 0.15);
  part(new THREE.CylinderGeometry(0.0035, 0.0035, 0.085, 5), carbon, 0.020, 0.080, -0.118, -0.55); part(new THREE.CylinderGeometry(0.0035, 0.0035, 0.085, 5), carbon, -0.020, 0.080, -0.118, -0.55);
  for (const x of [-1, 1]) for (const z of [-1, 1]) {
    const px = x * 0.165, pz = z * 0.160;
    part(new THREE.BoxGeometry(0.024, 0.011, 0.232), carbon, px / 2, 0.004, pz / 2, 0, Math.atan2(px, pz));
    part(new THREE.CylinderGeometry(0.0155, 0.0165, 0.024, 10), alloy, px, 0.020, pz);
    // the blades turn far too fast to be seen: a thin dark ring where their tips go and a hint of the disc
    part(new THREE.TorusGeometry(0.066, 0.0028, 4, 22), 0x2b2f34, px, 0.036, pz, Math.PI / 2);
    part(new THREE.BoxGeometry(0.126, 0.0022, 0.011), 0x4a5056, px, 0.036, pz, 0, x * z * 0.7); part(new THREE.BoxGeometry(0.126, 0.0022, 0.011), 0x4a5056, px, 0.0365, pz, 0, x * z * 0.7 + 1.5708);
    part(new THREE.BoxGeometry(0.014, 0.008, 0.014), z > 0 ? 0xe8fff0 : 0xff2a12, px, -0.004, pz, 0, 0, 0, 5); // position lamps, brighter than paper
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(position, 3)); g.setAttribute("normal", new THREE.Float32BufferAttribute(normal, 3)); g.setAttribute("color", new THREE.Float32BufferAttribute(color, 3));
  g.computeBoundingSphere();
  const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.45, metalness: 0.2 }));
  m.scale.setScalar(1.25); m.name = "Chase drone"; m.visible = false; m.castShadow = true;
  return m;
}

/**
 * Whom to film. rows: { total (m driven since the start), speed, out, player } in any order. Returns the index of the car
 * to follow, or -1. A fight counts more the further ahead in the race it is and the nearer to the player; it is filmed from
 * behind, so the second of the two is the one to follow.
 */
export function pickSubject(rows, random = Math.random) {
  const on = rows.map((r, i) => i).filter((i) => rows[i] && !rows[i].out && rows[i].speed > 14).sort((a, b) => rows[b].total - rows[a].total);
  if (!on.length) return -1;
  const me = rows.find((r) => r?.player && !r.out);
  let best = -1, most = 0;
  for (let k = 0; k + 1 < on.length; k++) {
    const a = rows[on[k]], b = rows[on[k + 1]], gap = (a.total - b.total) / Math.max(20, b.speed);
    if (gap > NEAR) continue;
    const seen = me ? Math.exp(-(((me.total - b.total) / 420) ** 2)) : 0; // within sight of the player
    const score = (1.25 - gap) * (1 + 1.2 / (k + 1)) + 2 * seen + 0.4 * random();
    if (score > most) { most = score; best = on[k + 1]; }
  }
  return best >= 0 && random() < 0.75 ? best : on[0];
}

export class ChaseDrone {
  constructor(track, seed = 1) {
    const S = track.S; this.track = track; this.S = S;
    this.cum = new Float64Array(S + 1);
    for (let i = 0; i < S; i++) { const a = track.center[i], b = track.center[(i + 1) % S]; this.cum[i + 1] = this.cum[i] + Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]); }
    this.length = this.cum[S];
    this.mesh = body();
    this.p = new THREE.Vector3(); this.v = new THREE.Vector3(); this.a = new THREE.Vector3(); this.goal = new THREE.Vector3(); this.was = new THREE.Vector3(); this.pace = new THREE.Vector3();
    this.thrust = new THREE.Vector3(0, 1, 0); this.look = new THREE.Vector3(0, 0, 1);
    this._x = new THREE.Vector3(); this._z = new THREE.Vector3(); this._m = new THREE.Matrix4(); this._q = new THREE.Quaternion();
    this.emitter = { active: false, kind: "drone", x: 0, y: 0, z: 0, level: 0, rate: 0 };
    this.seed = seed >>> 0 || 1;
    this.reset();
  }

  reset() { this.state = "away"; this.t = 0; this.wait = 32 + 26 * this._u(); this.subject = -1; this.mesh.visible = false; this.emitter.active = false; this.emitter.level = 0; }
  _u() { let x = this.seed; x ^= x << 13; x ^= x >>> 17; x ^= x << 5; this.seed = x >>> 0; return this.seed / 4294967296; }
  get flying() { return this.state !== "away"; }

  /** The road at a distance s along the lap: place, direction and half its width. */
  _road(s, out) {
    const L = this.length, S = this.S, c = this.cum; s = ((s % L) + L) % L;
    let lo = 0, hi = S; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (c[m] <= s) lo = m; else hi = m; }
    const j = (lo + 1) % S, u = (s - c[lo]) / Math.max(1e-6, c[lo + 1] - c[lo]), A = this.track.center[lo], B = this.track.center[j], T = this.track.tangent, w = this.track.width;
    out.x = A[0] + (B[0] - A[0]) * u; out.y = A[1] + (B[1] - A[1]) * u; out.z = A[2] + (B[2] - A[2]) * u;
    const tx = T[lo][0] + (T[j][0] - T[lo][0]) * u, tz = T[lo][2] + (T[j][2] - T[lo][2]) * u, l = Math.hypot(tx, tz) || 1;
    out.tx = tx / l; out.tz = tz / l; out.half = (w[lo] + (w[j] - w[lo]) * u) * 0.5; out.s = s;
    return out;
  }

  /** Where it wants to be: `ahead` metres before the car along the road, `side` to the left of the middle, `up` above the road. */
  _aim(s, ahead, side, up) {
    const r = this._road(s + ahead, (this._r ??= {})), across = clamp(side, -r.half - 1.5, r.half + 1.5), home = Math.min(r.s, this.length - r.s);
    // Beneath the start bridge it goes low and to the middle
    const under = 1 - smooth((home - 8) / GANTRY), h = Math.max(LOW, up) * (1 - under) + Math.min(up, UNDER) * under, x = across * (1 - 0.7 * under);
    this.goal.set(r.x + r.tz * x, r.y + h, r.z - r.tx * x); this.seat = s + ahead;
    return r;
  }

  /** Fills s, lateral and at of a row from where its car is drawn: `near` is about where it is along the lap. */
  place(row, near, position) {
    const r = this._road(near, (this._w ??= {})), dx = position.x - r.x, dz = position.z - r.z;
    row.s = near + clamp(dx * r.tx + dz * r.tz, -12, 12); row.lateral = clamp(dx * r.tz - dz * r.tx, -12, 12); (row.at ??= new THREE.Vector3()).copy(position);
    return row;
  }

  /** Settled behind its car: television may take its picture. */
  get onAir() { return this.state === "chase" && this.t > 4.4 && (this.shown = this.gap < (this.shown ? 34 : 19)); }

  /** The picture of its own camera, which hangs level in the nose. Returns the angle of view. */
  film(camera, car, station, cut) {
    const u = camera.userData, side = this._x.crossVectors(this.look, THREE.Object3D.DEFAULT_UP);
    camera.position.copy(this.p); camera.up.copy(THREE.Object3D.DEFAULT_UP).addScaledVector(side, clamp(this.thrust.dot(side) / 60, -0.16, 0.16)).normalize(); // it leans a little into the bends
    const aim = (this._f ??= new THREE.Vector3()).copy(car.position).addScaledVector(this._z.copy(this.v).setY(0), 0.045); aim.y += 0.35;
    camera.lookAt(aim); camera.up.set(0, 1, 0);
    u.tvFocusObj = car; u.tvStation = station; u.tvShot = null; u.tvArchetype = "drone"; u.tvLabel = "Drone"; u.tvDidCut = !!cut;
    return Math.max(47, Math.atan(0.42 / Math.max(0.32, camera.aspect)) * 360 / Math.PI);
  }

  /**
   * Once a picture. rows as in pickSubject, each with s (m along the lap) and lateral (m left of the middle).
   * race.on: cars are racing; race.calm: no safety car, no accident near, not too wet.
   */
  update(dt, rows, race) {
    dt = clamp(dt || 0, 0, 0.1);
    if (!race?.on) { if (this.state !== "away" || this.wait > 60) this.reset(); return; }
    this.t += dt;
    if (this.state === "away") {
      if (!race.calm || this.t < this.wait) return;
      const k = pickSubject(rows, () => this._u()); if (k < 0) return;
      if (this.length - rows[k].s < 620 || rows[k].s < 60) { this.t = this.wait; this.wait = this.t; return; } // not down onto the start bridge: a little later
      this.t = 0; this.wait = 50 + 60 * this._u();
      this.subject = k; this.state = "join"; this.shown = false; this.gap = 99; this.far = 650 + 750 * this._u(); this.flown = 0; this.last = rows[k].total;
      this.back = 5.5 + 3.5 * this._u(); this.high = 3 + 1.3 * this._u(); this.sway = this._u() * 6.28; this.hand = this._u() < 0.5 ? -1 : 1; this.style = this._u();
      // it comes in over the road ahead of them, already fast
      const r = this._aim(rows[k].s, 95 + 45 * this._u(), 3 * this.hand, 17);
      this.p.copy(this.goal); this.was.copy(this.goal); this.v.set(r.tx, -0.05, r.tz).multiplyScalar(0.62 * rows[k].speed); this.pace.copy(this.v); this.a.set(0, 0, 0); this.look.set(-r.tx, -0.2, -r.tz);
      this.mesh.visible = true; this.under = r.y + FLOOR;
    }
    const c = rows[this.subject];
    if (!c || c.out || !race.calm || c.speed < 8) this._leave();
    if (this.state === "join" || this.state === "chase") {
      this.flown += Math.max(0, c.total - this.last); this.last = c.total;
      const u = smooth(this.t / 3.6), pass = this.state === "join" ? u : 1;
      if (this.state === "join" && this.t > 3.6) this.state = "chase";
      // Behind, mostly; for a while beside or in front of them, which is the picture with both cars in it. A player who is filmed sees it ahead or beside him.
      const turn = Math.sin(this.t * 0.42 + this.sway), beside = c.player ? 1 : smooth((this.style - 0.45) * 5) * smooth(turn * 2);
      const ahead = (1 - pass) * 60 + pass * (-this.back * (1 - beside) + (c.player ? 13 : 4) * beside), side = c.lateral * 0.6 + 1.1 * turn + 4.6 * this.hand * beside;
      this._aim(c.s, ahead, side, (1 - pass) * 9 + this.high + 0.5 * Math.sin(this.t * 0.9));
      if (this.flown > this.far) this._leave();
    } else { // up and away, off to the side it came from
      this.goal.copy(this.p).addScaledVector(this.pace, 0.9); this.goal.y = this.p.y + 9 + 7 * this.t; this.goal.x += this.off.x * 14; this.goal.z += this.off.z * 14;
      this.pace.multiplyScalar(Math.exp(-dt * 0.5));
      if (this.t > 6) { this.state = "away"; this.t = 0; this.mesh.visible = false; this.emitter.active = false; this.emitter.level = 0; return; }
    }
    if (dt > 0) this._fly(dt);
    this.gap = c?.at ? this.p.distanceTo(c.at) : 99;
    this._pose(dt, c);
    const e = this.emitter; e.active = true; e.x = this.p.x; e.y = this.p.y; e.z = this.p.z; e.rate = clamp(this.thrust.length() / (G + LIMITS.pull), 0.2, 1.2); e.level = 0.35 + 0.65 * Math.min(1, e.rate);
  }

  _leave() {
    if (this.state === "leave" || this.state === "away") return;
    this.state = "leave"; this.t = 0; const l = Math.hypot(this.v.x, this.v.z) || 1; this.off = { x: this.hand * this.v.z / l, z: -this.hand * this.v.x / l }; this.pace.copy(this.v);
  }

  _fly(dt) {
    // The pace of the wanted place, calmed, and the pull towards it: as a pilot leads his shot
    if (this.state !== "leave") { this._x.copy(this.goal).sub(this.was).multiplyScalar(1 / dt); if (this._x.lengthSq() < 150 * 150) this.pace.lerp(this._x, 1 - Math.exp(-dt * 9)); this.was.copy(this.goal); }
    for (let n = Math.max(1, Math.ceil(dt / 0.012)), h = dt / n; n-- > 0;) {
      this.a.copy(this.goal).sub(this.p).multiplyScalar(7).addScaledVector(this._z.copy(this.pace).sub(this.v), 4.6);
      if (this.state !== "leave" && n % 2 === 0) { // the road under it, not under the place it wants: a crest or a dip lies between
        const g = this._r, back = (this.goal.x - this.p.x) * g.tx + (this.goal.z - this.p.z) * g.tz; this.under = this._road(this.seat - back, (this._g ??= {})).y + FLOOR;
      }
      if (this.state !== "leave" && this.p.y < this.under + 0.5) this.a.y = Math.max(this.a.y, 30 * (this.under + 0.5 - this.p.y) - 9 * this.v.y);
      if (this.state !== "leave") this.goal.addScaledVector(this.pace, h); // it moves on during this picture
      const speed = this.v.length(), drag = LIMITS.drag * speed;
      // thrust = what is wanted + weight + air; the rotors only give so much
      this.thrust.copy(this.a).addScaledVector(this.v, drag); this.thrust.y += G;
      const most = G + LIMITS.pull, f = this.thrust.length(); if (f > most) this.thrust.multiplyScalar(most / f);
      if (this.thrust.y < 1.5) this.thrust.y = 1.5; // it does not turn over
      this.a.copy(this.thrust).addScaledVector(this.v, -drag); this.a.y -= G;
      this.v.addScaledVector(this.a, h); const v = this.v.length(); if (v > LIMITS.speed) this.v.multiplyScalar(LIMITS.speed / v);
      this.p.addScaledVector(this.v, h);
      if (this.state !== "leave" && this.p.y < this.under) { this.p.y += (this.under - this.p.y) * Math.min(1, 25 * h); this.v.y = Math.max(this.v.y, 0); }
    }
  }

  _pose(dt, c) {
    // Nose towards the car it films, or along the flight; the rotors point where the thrust goes
    const k = 1 - Math.exp(-dt * 7);
    if (this.state !== "leave" && c?.at) this._z.copy(c.at).sub(this.p).setY(0); else this._z.copy(this.v).setY(0);
    if (this._z.lengthSq() > 1) this.look.lerp(this._z.normalize(), k).normalize();
    const y = this._x.copy(this.thrust).normalize(), up = (this.up ??= new THREE.Vector3(0, 1, 0)); up.lerp(y, 1 - Math.exp(-dt * 14)).normalize();
    const right = this._x.crossVectors(up, this.look); if (right.lengthSq() < 1e-4) return; right.normalize();
    this._z.crossVectors(right, up); this._m.makeBasis(right, up, this._z); this.mesh.quaternion.setFromRotationMatrix(this._m); this.mesh.position.copy(this.p);
  }
}
