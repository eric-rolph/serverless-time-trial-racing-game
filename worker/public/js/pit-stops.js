// Pit stops: the crew of the player at his box, one more crew for a rival that comes in, their wheels and air hoses.
//
//   const stops = new PitStops({ THREE, buildWheel, applyWorldAtmosphere, frame, sideX, reels, boxes })
//   parent.add(stops.group)                    in the frame of the player's box: +z the way the cars drive, +x to their left
//   stops.state(active, serving, released, prog, corners, compound)       as the pit lane reports it
//   stops.update(timeSec)                      once a frame, after the wheels of the car have been placed
//
// The old wheel in a mechanic's hands is the wheel of the car itself; once the new one sits, the two change roles, so
// that nothing is drawn twice. Timing and rules belong to pit-lane.js and ai-race.js. Without its files nothing appears
// and `ready` stays false, so that whoever calls can keep what he showed before.
import { PitFigures } from "./pit-figures.js";
import { PitCrew, HUB_X, HUB_Z, NUT, SPARE_Y, STAND_YAW } from "./pit-crew.js";
import { PitStaff } from "./pit-staff.js";
import { THICK } from "./pit-room.js";
import { warmTyre } from "./pit-garage.js";
import { PitBoard } from "./pit-board.js";
import { teamCell, trimOf } from "./pit-suits.js";

const FAR = 170;                                 // metres from the eye beyond which nobody moves or is drawn
const PROPS = 90;                                // the same for loose wheels and hoses
const HOSES = 8, RINGS = 20, SIDES = 6, HOSE_R = 0.0115;
const WHEELS = 8, NARROW = 0.29 / 0.365;          // loose wheels at once, and a front wheel against a rear one
const RACK = 0.62;                                // height of the stand of the spare nose, before it is fitted to the car
const LIVE = ["position", "normal", "aStrain"];   // what a crash changes in the shape of a part
const RIVAL_STOP = 3.0;                          // seconds, as ai-race.js counts them
const NAMES = { S: "soft", M: "medium", H: "hard", W: "wet", I: "inter" };
const TINT = { soft: [0.90, 0.09, 0.08], medium: [0.96, 0.72, 0.06], hard: [0.92, 0.94, 0.96], inter: [0.08, 0.76, 0.28], wet: [0.09, 0.44, 0.92] };
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

function blankCar() {
  return { near: false, x: 0, y: 0, z: -99, yaw: 0, v: 0, lift: 0, hurt: false, coming: false, serving: false, released: false, unseen: true, prog: 0, corner: [0, 0, 0, 0], wheels: [0, 1, 2, 3].map(() => new Float64Array(3)) };
}

export class PitStops {
  #T;
  constructor({ THREE, buildWheel, applyWorldAtmosphere = null, frame, sideX = 1, reels = null, boxes = [], night = null, files }) {
    const T = this.#T = THREE;
    this.frame = { x: frame.x, y: frame.y, z: frame.z, yaw: frame.yaw, c: Math.cos(frame.yaw), s: Math.sin(frame.yaw) };
    this.side = sideX; this.boxes = boxes;
    this.group = new T.Group(); this.group.name = "Pit stops"; this.group.userData.dynamicTransform = true; this.group.userData.skipProbe = true;
    this.group.position.set(frame.x, frame.y, frame.z); this.group.rotation.y = frame.yaw;
    this.figures = new PitFigures({ THREE, applyWorldAtmosphere, ...(files ? { files } : {}) });
    this.group.add(this.figures.mesh); this.night = night;
    this.eye = new T.Vector3(1e6, 0, 0); this.ready = false; this._last = null; this._begun = 0;
    this.crews = [new PitCrew(1, sideX, true), new PitCrew(2, sideX)];
    this.cars = [blankCar(), blankCar()]; this.place = [[0, 0], [0, 0]]; this.out = [true, false];
    this.box = { active: false, serving: false, released: false, prog: 0, corner: [0, 0, 0, 0], compound: "medium" };
    this.worn = ["medium", "medium", "medium", "medium"]; this.fitted = [false, false, false, false];
    this._v3 = new T.Vector3(); this._wheels(buildWheel); this._hoses(applyWorldAtmosphere, reels);
    this._m = new T.Matrix4(); this._n = new T.Matrix4(); this._q = new T.Quaternion(); this._r = new T.Quaternion(); this._p = new T.Vector3(); this._one = new T.Vector3(1, 1, 1); this._up = new T.Vector3(0, 1, 0); this._across = new T.Vector3(1, 0, 0); this._ahead = new T.Vector3(0, 0, 1); this._size = new T.Vector3();
    this._base = Array.from({ length: 8 }, () => ({ q: new T.Quaternion(), p: new T.Vector3() })); // the wheels of both cars as they stand on them
    this._face = { q: new T.Quaternion() }; this._half = new T.Quaternion(0, 1, 0, 0); // the crew's wheels have their face at +x: on the right they stand turned round
    // the engine asks every LOD before it draws: a place to learn where the eye is
    const ear = new T.Object3D(); ear.name = "Pit stops eye"; ear.isLOD = true; ear.autoUpdate = true; ear.levels = [];
    ear.update = (camera) => { if (camera.isPerspectiveCamera) this.eye.setFromMatrixPosition(camera.matrixWorld); };
    this.group.add(ear);
    this.board = new PitBoard({ THREE, applyWorldAtmosphere, sideX }); this.group.add(this.board.mesh); this.held = false; // whether somebody holds it
    this.player = null; this.playerWheels = null; this.rivals = []; this._seek = 0; this.rival = null;
  }

  // ---------------------------------------------------------------- wheels nobody has fitted yet, or has taken off
  _wheels(buildWheel) {
    const T = this.#T; this.sets = []; this.wheelParts = []; this.reach = new T.Sphere(); // around everything that is out: outside of the picture it is not drawn
    if (!buildWheel) return;
    { // one kind for both axles: a front wheel is a rear one made narrower
      const proto = buildWheel(1, null, true, true), accent = new T.InstancedBufferAttribute(new Float32Array(WHEELS * 4), 4), meshes = [];
      proto.updateMatrixWorld(true);
      for (const o of [...proto.children]) {
        if (!o.isMesh || !o.visible || /blur|clip|accent/.test(o.name)) continue;
        const geometry = o.geometry.clone();
        for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
          if (!/sidewall/.test(m.customProgramCacheKey?.() ?? "")) continue;
          const old = m.onBeforeCompile; geometry.setAttribute("aPitTint", accent);
          m.onBeforeCompile = function (s, r) { // every wheel has the colour of its own tyre
            old.call(this, s, r);
            s.vertexShader = s.vertexShader.replace("#include <common>", "#include <common>\nattribute vec4 aPitTint; varying vec4 vPitTint;").replace("#include <begin_vertex>", "#include <begin_vertex>\nvPitTint = aPitTint;");
            s.fragmentShader = s.fragmentShader.replace("uniform vec4 uSidewallAccent;", "varying vec4 vPitTint;").replaceAll("uSidewallAccent", "vPitTint");
          };
          m.customProgramCacheKey = () => "pit-sidewall-1";
        }
        const mesh = new T.InstancedMesh(geometry, o.material, WHEELS);
        mesh.instanceMatrix.setUsage(T.DynamicDrawUsage); mesh.boundingSphere = this.reach; mesh.castShadow = /carcass/.test(o.name); mesh.receiveShadow = true; mesh.visible = false; mesh.count = 0;
        mesh.name = `pit wheel ${o.name.split("/").pop().trim()}`; mesh.userData.skipProbe = true;
        meshes.push(mesh); this.group.add(mesh);
      }
      this.sets.push({ meshes, accent, count: 0, proto });
    }
    this._wet = 0;
  }

  _tread(wet) { // rain tyres have another tread
    if (this._wet === wet) return; this._wet = wet;
    for (const s of this.sets) s.proto.userData.flex?.(0, 0, 0, 0, 0, 2, 0, wet);
  }

  /** One more loose wheel in this frame. */
  _loose(rear, matrix, compound) {
    const s = this.sets[0]; if (!s || s.count >= WHEELS) return;
    if (!rear) { const a = matrix.elements; a[0] *= NARROW; a[1] *= NARROW; a[2] *= NARROW; }
    const c = TINT[compound] ?? TINT.medium; s.accent.setXYZW(s.count, c[0], c[1], c[2], 1);
    for (const m of s.meshes) m.setMatrixAt(s.count, matrix);
    s.count++;
  }

  // ---------------------------------------------------------------- air hoses, one mesh for all
  _hoses(atmosphere, reels) {
    const T = this.#T, g = new T.BufferGeometry(), n = HOSES * RINGS * SIDES, index = [];
    this.reels = reels ?? [0, 1, 2, 3].map((k) => [(k % 2 ? -1 : 1) * 1.55, 3.05, k < 2 ? HUB_Z : -HUB_Z]);
    this.hoseP = new Float32Array(n * 3); this.hoseN = new Float32Array(n * 3);
    for (let h = 0; h < HOSES; h++) for (let i = 0; i < RINGS - 1; i++) for (let j = 0; j < SIDES; j++) {
      const a = (h * RINGS + i) * SIDES + j, b = (h * RINGS + i) * SIDES + (j + 1) % SIDES; index.push(a, a + SIDES, b, b, a + SIDES, b + SIDES);
    }
    g.setAttribute("position", new T.BufferAttribute(this.hoseP, 3).setUsage(T.DynamicDrawUsage)); g.setAttribute("normal", new T.BufferAttribute(this.hoseN, 3).setUsage(T.DynamicDrawUsage)); g.setIndex(index);
    g.boundingSphere = this.reach;
    const m = new T.MeshStandardMaterial({ color: 0x23262b, roughness: 0.48, metalness: 0.05 });
    m.onBeforeCompile = (s) => atmosphere?.(s, { cloudShadows: true, dualCascade: true, aerialPerspective: true, wetSurface: true, cloudStrength: 0.6 }); m.customProgramCacheKey = () => "pit-hose-1";
    this.hose = new T.Mesh(g, m); this.hose.name = "pit air hoses"; this.hose.castShadow = this.hose.receiveShadow = true; this.hose.visible = false; this.hose.userData.skipProbe = true;
    this.group.add(this.hose);
    this._stand(atmosphere); this._bells(); this._blankets(atmosphere);
    this.bends = Array.from({ length: HOSES }, () => ({ p: new Float64Array(6), v: new Float64Array(6), on: false }));
  }

  /** A stand of tubes on four castors for the spare nose; it lies on two padded bars across the lane. */
  _stand(atmosphere) {
    const T = this.#T, P = [], N = [], C = [], v = new T.Vector3(), q = new T.Quaternion(), up = new T.Vector3(0, 1, 0), d = new T.Vector3(), add = (g, c) => { const n = g.toNonIndexed(), a = n.attributes; P.push(...a.position.array); N.push(...a.normal.array); for (let i = 0; i < a.position.count; i++) C.push(...c); g.dispose(); n.dispose(); };
    const tube = (a, b, r, c = [0.62, 0.64, 0.67]) => { d.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]); const l = d.length(), g = new T.CylinderGeometry(r, r, l, 8, 1); q.setFromUnitVectors(up, d.normalize()); g.applyQuaternion(q); v.set((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2); g.translate(v.x, v.y, v.z); add(g, c); };
    const dark = [0.018, 0.018, 0.02], red = [0.42, 0.02, 0.02];
    for (const z of [-0.45, 0.45]) {
      tube([-0.24, RACK - 0.022, z], [0.24, RACK - 0.022, z], 0.022, dark); tube([-0.18, RACK - 0.05, z], [-0.27, 0.11, z], 0.014); tube([0.18, RACK - 0.05, z], [0.27, 0.11, z], 0.014); tube([-0.225, 0.36, z], [0.225, 0.36, z], 0.011);
      for (const x of [-0.27, 0.27]) { tube([x - 0.016, 0.045, z], [x + 0.016, 0.045, z], 0.045, dark); tube([x, 0.05, z], [x, 0.13, z], 0.012, red); }
    }
    for (const x of [-0.27, 0.27]) tube([x, 0.12, -0.47], [x, 0.12, 0.47], 0.014); tube([-0.225, 0.36, -0.45], [0.225, 0.36, 0.45], 0.009); tube([0.225, 0.36, -0.45], [-0.225, 0.36, 0.45], 0.009);
    const g = new T.BufferGeometry(); g.setAttribute("position", new T.Float32BufferAttribute(P, 3)); g.setAttribute("normal", new T.Float32BufferAttribute(N, 3)); g.setAttribute("color", new T.Float32BufferAttribute(C, 3));
    const m = new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.38, metalness: 0.45 }); m.onBeforeCompile = (s) => atmosphere?.(s, { cloudShadows: true, dualCascade: true, aerialPerspective: true, wetSurface: true, cloudStrength: 0.6 }); m.customProgramCacheKey = () => "pit-stand-1";
    this.rack = new T.Mesh(g, m); this.rack.name = "pit nose stand"; this.rack.receiveShadow = true; this.rack.visible = false; this.rack.matrixAutoUpdate = false; this.rack.userData.skipProbe = true; this.group.add(this.rack);
  }

  /** From a reel above (or a socket on the ground) to the inlet of a gun; the two bends between follow late, as a heavy hose does. */
  _hose(h, dt, gun, ox, oz, ax, ay, az, sx, sz, ground) {
    const P = this.hoseP, N = this.hoseN, B = this.bends[h]; let w = h * RINGS * SIDES * 3;
    if (!gun) { if (B.on) { P.fill(0, w, w + RINGS * SIDES * 3); B.on = false; } return; }
    const X = (x, y, z, k) => gun[k] * x + gun[3 + k] * y + gun[6 + k] * z + gun[9 + k] + (k === 0 ? ox : k === 2 ? oz : 0);
    const ex = X(0, -0.255, -0.219, 0), ey = X(0, -0.255, -0.219, 1), ez = X(0, -0.255, -0.219, 2), fx = X(0, -0.62, -0.26, 0), fz = X(0, -0.62, -0.26, 2);
    const to0 = ground ? ax + (fx - ax) * 0.45 : ax + sx * 0.10, to1 = ground ? -0.10 : 1.15, to2 = ground ? az + (fz - az) * 0.3 : az + sz * 0.55, to3 = fx * 0.65 + (ax + sx * 0.05) * 0.35, to4 = Math.min(ey - 0.32, 0.10) - 0.12, to5 = fz + sz * 0.34;
    for (let k = 0; k < 6; k++) {
      const to = k === 0 ? to0 : k === 1 ? to1 : k === 2 ? to2 : k === 3 ? to3 : k === 4 ? to4 : to5;
      if (!B.on || dt <= 0) { B.p[k] = to; B.v[k] = 0; continue; }
      const st = Math.min(dt, 0.033); B.v[k] += (130 * (to - B.p[k]) - 7.5 * B.v[k]) * st; B.p[k] += B.v[k] * st;
    }
    B.on = true;
    let px = 0, py = 1, pz = 0;
    for (let i = 0; i < RINGS; i++) {
      const t = i / (RINGS - 1), u = 1 - t, a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
      let x = a * ax + b * B.p[0] + c * B.p[3] + d * ex, y = a * ay + b * B.p[1] + c * B.p[4] + d * ey, z = a * az + b * B.p[2] + c * B.p[5] + d * ez;
      if (y < HOSE_R + 0.004) y = HOSE_R + 0.004;
      let dx = 3 * u * u * (B.p[0] - ax) + 6 * u * t * (B.p[3] - B.p[0]) + 3 * t * t * (ex - B.p[3]), dy = 3 * u * u * (B.p[1] - ay) + 6 * u * t * (B.p[4] - B.p[1]) + 3 * t * t * (ey - B.p[4]), dz = 3 * u * u * (B.p[2] - az) + 6 * u * t * (B.p[5] - B.p[2]) + 3 * t * t * (ez - B.p[5]);
      let l = 1 / (Math.hypot(dx, dy, dz) || 1); dx *= l; dy *= l; dz *= l;
      if (i === 0) { px = Math.abs(dy) > 0.8 ? 1 : 0; py = 0; pz = px ? 0 : 1; }
      let k = px * dx + py * dy + pz * dz; px -= k * dx; py -= k * dy; pz -= k * dz; l = 1 / (Math.hypot(px, py, pz) || 1); px *= l; py *= l; pz *= l;
      const qx = dy * pz - dz * py, qy = dz * px - dx * pz, qz = dx * py - dy * px;
      for (let j = 0; j < SIDES; j++) { const e = j / SIDES * Math.PI * 2, ce = Math.cos(e), se = Math.sin(e), nx = px * ce + qx * se, ny = py * ce + qy * se, nz = pz * ce + qz * se; P[w] = x + nx * HOSE_R; P[w + 1] = y + ny * HOSE_R; P[w + 2] = z + nz * HOSE_R; N[w] = nx; N[w + 1] = ny; N[w + 2] = nz; w += 3; }
    }
  }

  // ---------------------------------------------------------------- what the game reports
  state(active, serving, released, prog, corners, compound, job) {
    const b = this.box; b.active = !!active; b.serving = !!serving; b.released = !!released; b.prog = prog;
    b.duration = serving ? job?.serviceDuration : undefined;
    b.wingSwap = !released ? job?.wingSwapActive : undefined;
    for (let k = 0; k < 4; k++) b.corner[k] = corners?.[k] ?? prog;
    if (typeof compound === "string") b.compound = NAMES[compound.toUpperCase()] ?? compound.toLowerCase();
  }

  /** What the info boards of the circuit show: place, lap and times of the player. */
  tell(state) { this.board.tell(state); this.box.called = !!state.boxCalled; }

  /** The cars and wheels of the scene; looked for again now and then, since rivals come later. */
  _scene() { let s = this.group; while (s.parent) s = s.parent; return s; }
  _look() {
    const scene = this._scene();
    const wheels = []; this.rivals.length = 0; let car = null;
    for (const o of scene.children) {
      const u = o.userData; if (u.isPlayerWheel) wheels.push(o); else if (u.isAICar) this.rivals.push(o); else if (!car && u.teamLivery && u.detachableParts && u.setRaceWear) car = o;
    }
    if (!this.staff) scene.traverse((o) => { // the people of the building, who were simple shapes so far
      if (o.name !== "Pit staff" || !o.userData.people) return;
      const v = this._p, t = [0, 0, 0]; o.updateWorldMatrix(true, false); const turn = Math.atan2(o.matrixWorld.elements[8], o.matrixWorld.elements[10]) - this.frame.yaw;
      this.staff = new PitStaff(o.userData.people.map((p) => { v.set(p.x, p.y, p.z).applyMatrix4(o.matrixWorld); this._into(v, t); return { ...p, x: t[0], y: t[1], z: t[2], yaw: p.yaw + turn }; }).filter((p) => Math.abs(p.z) < 70)); this.staffOld = o;
      const R = o.userData.room; if (R) { v.set(R.x, 0, R.z).applyMatrix4(o.matrixWorld); this._into(v, t); const m = this.crews[0].room; m.open = Math.hypot(t[0] - this.side * R.at[0], t[2] - R.at[1]) < 0.15; m.base = t[1]; this.crews[0].settle(); } // the stools are where the crew looks for them
      const w = this.staff.people.find((p) => p.board); if (w) { const at = this._v3.set(0, w.board, 0).applyMatrix4(o.matrixWorld).y - this.frame.y; this.board.at = { x: w.x, y: w.y, z: w.z, wall: at }; this.held = true; this.staff.give(this.board); }
    });
    if (car && (this.spare?.of !== car || this.spare.shape !== car.userData.shape)) this._spareNose(car); // each team has its own nose
    this.player = car; this.playerWheels = wheels.length === 4 ? wheels : null;
  }

  _into(p, o) { // a place of the world in the frame of the box
    const F = this.frame, x = p.x - F.x, z = p.z - F.z; o[0] = x * F.c - z * F.s; o[1] = p.y - F.y; o[2] = x * F.s + z * F.c;
  }

  _track(car, object, dt, ox, oz) { // place, yaw and speed of a car, ox and oz: where its box is
    const t = this._t ??= new Float64Array(3), e = object.matrixWorld.elements; this._into(object.position, t);
    object.getWorldDirection?.(this._p); void e;
    const yaw = wrap(Math.atan2(this._p.x, this._p.z) - this.frame.yaw), x = t[0] - ox, z = t[2] - oz, near = object.visible && Math.abs(z) < 16 && Math.abs(x) < 3.5;
    if (dt > 0) { const v = Math.hypot(x - car.x, z - car.z) / dt; car.v = v > 120 ? 0 : car.v + (v - car.v) * (1 - Math.exp(-30 * dt)); }
    car.x = x; car.z = z; car.y = t[1]; car.yaw = yaw; car.near = near; car.far = Math.hypot(x, z);
  }

  update(time) {
    const last = this._last; this._last = time; if (last === null) { this._begun = time; return; }
    let dt = time - last; if (!(dt >= 0) || dt > 1.5) dt = 0;
    if (!this._coming && time - this._begun > 2.5) this._coming = this.figures.load();
    if (this.figures.ready !== this.ready) { this.ready = this.figures.ready; if (!this.ready) { for (const c of this.crews) c.rows = null; this.staff?.forget(); if (this.staffOld) this.staffOld.visible = true; } }
    this.figures.finish();
    if (!this.ready) { if (!this.spare && (this._seek -= dt) <= 0) { this._seek = 0.5; this._look(); } return; } // the shape of the nose is needed before the first crash
    if ((this._seek -= dt) <= 0 || !this.player) { this._seek = 2; this._look(); }
    this.figures.uniforms.uFigTubes.value = 0.55 * clamp(this.night?.value ?? 0, 0, 1);
    const F = this.frame, eye = Math.hypot(this.eye.x - F.x, this.eye.z - F.z);
    for (const s of this.sets) s.count = 0; this.bell.count = this.cover.count = 0;
    this._playerStop(dt, eye); this._rivalStop(dt);
    if (this.staff) {
      if (this.staffOld.visible) { this.staffOld.visible = false; const c = new (this.#T.Color)(), T = c; this.staff.dress(this.figures, (p) => { T.set(p.color); const s = [T.r, T.g, T.b]; return { suit: s, trim: [0.86, 0.87, 0.88], hat: s }; }); }
      const e = this._eyeAt ??= [0, 0]; this._into(this.eye, this._t3 ??= [0, 0, 0]); e[0] = this._t3[0]; e[1] = this._t3[2]; const car = this.cars[0], at = this._carAt ??= [0, 0]; at[0] = car.x; at[1] = car.z;
      if (this.held) { let seen = null; if (this.player?.visible) { this._into(this.player.position, this._t5 ??= [0, 0, 0]); seen = this._seen ??= [0, 0]; seen[0] = this._t5[0]; seen[1] = this._t5[2]; } this.board.update(dt, seen); this.board.mesh.visible = Math.hypot(e[0] - this.board.at.x, e[1] - this.board.at.z) < 260; }
      this.staff.update(dt, this.figures, e, this.player ? at : null);
    }
    const mine = this.out[0] && eye < PROPS, his = this.out[1] && this.hisNear, R = this.reach, q = this.place[1];
    if (mine && his) { R.center.set(q[0] / 2, 1, q[1] / 2); R.radius = 9 + Math.hypot(q[0], q[1]) / 2; } else { R.center.set(his ? q[0] : 0, 1, his ? q[1] : 0); R.radius = 9; }
    this.hose.visible = mine || his;
    if (this.hose.visible) { this.hose.geometry.attributes.position.needsUpdate = true; this.hose.geometry.attributes.normal.needsUpdate = true; }
    for (const s of this.sets) for (const m of s.meshes) { m.count = s.count; m.visible = s.count > 0; if (s.count) { m.instanceMatrix.needsUpdate = true; } }
    for (const s of this.sets) if (s.count) s.accent.needsUpdate = true;
    this.bell.visible = this.bell.count > 0; if (this.bell.visible) this.bell.instanceMatrix.needsUpdate = true;
    this.cover.visible = this.cover.count > 0; if (this.cover.visible) this.cover.instanceMatrix.needsUpdate = true;
    this.figures.finish();
  }

  /** A nose with its wing as it was made, from the parts of the car before anything has happened to it: one mesh. It waits on its stand. */
  _spareNose(car) {
    const T = this.#T, P = car.userData.detachableParts, had = this.spare; if (had?.mesh) for (const o of [had.mesh, had.wreck]) { o.removeFromParent(); o.geometry.dispose(); }
    const S = this.spare = { of: car, shape: car.userData.shape }, own = [P?.front_wing_L, P?.front_wing_R, P?.nose_cone]; if (own.some((p) => !p?.userData.bodyMeshes.length)) return;
    S.own = own; S.moved = S.bent = false; S.next = 0; S.parts = []; let total = 0;
    own.forEach((part, k) => part.userData.bodyMeshes.forEach((m) => { S.parts.push({ k, from: m.geometry, mesh: m, at: total }); total += m.geometry.attributes.position.count; }));
    const g = new T.BufferGeometry(), materials = [], lists = [], common = Object.keys(S.parts[0].from.attributes).filter((n) => S.parts.every((q) => q.from.attributes[n]));
    for (const n of common) { const a = S.parts[0].from.attributes[n], all = new a.array.constructor(total * a.itemSize); for (const q of S.parts) all.set(q.from.attributes[n].array, q.at * a.itemSize); g.setAttribute(n, new T.BufferAttribute(all, a.itemSize, a.normalized)); }
    for (const q of S.parts) { // the same materials one after the other: a draw for each, not one for each part
      const mats = Array.isArray(q.mesh.material) ? q.mesh.material : [q.mesh.material], ix = q.from.index, groups = q.from.groups.length ? q.from.groups : [{ start: 0, count: ix ? ix.count : q.from.attributes.position.count, materialIndex: 0 }];
      for (const u of groups) { const m = mats[u.materialIndex]; let i = materials.indexOf(m); if (i < 0) { i = materials.push(m) - 1; lists.push([]); } for (let e = u.start, end = Math.min(u.start + u.count, ix ? ix.count : 1e9); e < end; e++) lists[i].push((ix ? ix.getX(e) : e) + q.at); }
    }
    g.setIndex(new T.BufferAttribute(new Uint32Array(lists.flat()), 1)); let start = 0; lists.forEach((l, i) => { g.addGroup(start, l.length, i); start += l.length; });
    S.made = g.attributes.position.array;
    const o = S.mesh = new T.Mesh(g, materials); o.name = "pit spare nose"; o.castShadow = o.receiveShadow = true; o.matrixAutoUpdate = false; o.visible = false; o.userData.skipProbe = true; this.group.add(o); g.computeBoundingSphere(); g.boundingSphere.radius += 0.4;
    const w = new T.BufferGeometry(); for (const n of common) w.setAttribute(n, LIVE.includes(n) ? g.attributes[n].clone() : g.attributes[n]); w.setIndex(new T.BufferAttribute(g.index.array.slice(), 1)); w.groups = g.groups; w.boundingSphere = g.boundingSphere;
    const e = S.wreck = o.clone(); e.geometry = w; e.name = "pit broken nose"; this.group.add(e); // the one that comes off the car
    let low = 9; const a = S.made, end = S.parts.find((q) => q.k > 0).at * 3; for (let i = 0; i < end; i += 3) if (a[i] > 0.38 && a[i] < 0.52 && a[i + 1] < low) low = a[i + 1]; // what the bars of the stand carry
    const v = own[0].userData.pivot, crew = this.crews[0]; crew.wing.pivot = [Math.abs(v.x), v.y, v.z];
    this.rack.position.set(this.side * crew.stand[0], crew.room.floor(this.side * crew.stand[0]), crew.stand[1]); this.rack.rotation.y = -this.side * STAND_YAW; this.rack.scale.y = clamp((SPARE_Y + (low < 9 ? low - v.y : -0.1)) / RACK, 0.5, 1.6); this.rack.updateMatrix();
  }

  /** Whether the nose or the wing of the player's car is bent or gone, as anybody at the box can see when it comes. */
  _hurt() {
    const S = this.spare; if (!S?.mesh) return false;
    for (const q of S.parts) {
      if (S.own[q.k].parent !== this.player || !S.own[q.k].visible) return true;
      const a = q.from.attributes.position.array, b = S.made, n = a.length / 3 | 0, step = Math.max(1, n / 90 | 0) * 3, d = q.at * 3; for (let i = 0; i < n * 3; i += step) { const x = a[i] - b[d + i], y = a[i + 1] - b[d + i + 1], z = a[i + 2] - b[d + i + 2]; if (x * x + y * y + z * z > 4e-4) return true; }
    }
    return false;
  }

  _place(U, out) { // from the frame of the car to the frame of the box, for a nose at U
    const V = this.crews[0].wing.pivot; this._r.setFromAxisAngle(this._up, U.yaw); if (U.tilt) this._r.multiply(this._q.setFromAxisAngle(this._across, -U.tilt)); out.compose(this._p.set(U.x, U.y, U.z), this._r, this._one); this._n.makeTranslation(0, -V[1], -V[2]); return out.multiply(this._n);
  }

  /**
   * What comes off the car after a crash. The damage of the car bends its skin point by point, which looks like torn
   * paper in somebody's hands: carbon stays stiff and breaks. So each half of the wing hangs as one piece, by as much as
   * it was hit, and the harder one has lost its end, with a clean jagged edge.
   */
  _break() {
    const S = this.spare, W = this.crews[0].wing, A = S.wreck.geometry.attributes, p = A.position.array, n = A.normal.array, e = A.aStrain, made = S.made, flat = S.mesh.geometry.attributes.normal.array, hit = [0, 0, 0], V = W.pivot;
    for (const q of S.parts) { // how far each part has been pushed, on the whole
      const b = q.from.attributes.position.array, d = q.at * 3; let m = 0, k = 0; for (let i = 0; i < b.length; i += 27) { m += Math.hypot(b[i] - made[d + i], b[i + 1] - made[d + i + 1], b[i + 2] - made[d + i + 2]); k++; } hit[q.k] = Math.max(hit[q.k], m / (k || 1));
    }
    const worse = hit[0] >= hit[1] ? 0 : 1, much = clamp((Math.max(hit[0], hit[1]) - 0.012) / 0.05, 0, 1), cut = much > 0.3 && !W.torn[worse];
    for (let k = 0; k < 2; k++) W.half[k] = W.torn[k] ? 0.30 : cut && k === worse ? 0.58 : V[0] + 0.40;
    const saw = (t) => Math.abs(t - Math.floor(t) - 0.5) * 2, noise = (x, y, z) => 0.5 + 0.5 * Math.sin(x * 9.1 + 1.7 * Math.sin(z * 11.3 + y * 7)) * Math.sin(z * 13.7 + 2.1 * Math.sin(x * 6.1 - y * 9));
    for (const q of S.parts) {
      const k = q.k, g = k === 0 ? 1 : k === 1 ? -1 : 0, m = clamp((hit[k] - 0.008) / 0.05, 0.12, 1), end = (q.at + q.from.attributes.position.count) * 3, lost = W.torn[k];
      const az = g ? -g * (0.020 + 0.045 * m) : 0, ay = g ? g * 0.055 * m : 0.02 * m * (worse ? -1 : 1), ax = g ? 0.07 * m : 0.035 * m, x0 = g * 0.19, y0 = V[1], z0 = g ? V[2] : V[2] - 0.36; // hangs, swept back, turned
      for (let i = q.at * 3; i < end; i += 3) {
        if (lost) { p[i] = p[i + 1] = p[i + 2] = 0; continue; }
        let x = made[i], y = made[i + 1], z = made[i + 2], nx = flat[i], ny = flat[i + 1], nz = flat[i + 2], worn = 0;
        const patch = noise(x, y, z); worn = (g ? 0.25 * m : 0.17 * much) * clamp((patch - 0.48) * 4, 0, 1) * clamp((z - (g ? 1.95 : 2.15)) * 6, 0, 1); if (g) worn = Math.max(worn, 0.34 * m * clamp((V[1] - 0.045 - y) / 0.03, 0, 1) * (0.4 + 0.6 * patch)); // it has been dragged along the ground
        if (cut && k === worse) {
          const edge = 0.655 + 0.045 * saw(z * 4.3 + 0.2) + 0.022 * saw(z * 13.1 + y * 5) + 0.05 * (y - V[1]), far = g * x - edge;
          if (far > 0) { x = g * edge; if (far > 0.004) { nx = g; ny = nz = 0; } worn = 1; } else worn = Math.max(worn, 0.30 * clamp(1 + far / 0.035, 0, 1));
        }
        x -= x0; y -= y0; z -= z0; let c = Math.cos(ax), v = Math.sin(ax), t = y * c - z * v; z = y * v + z * c; y = t; t = ny * c - nz * v; nz = ny * v + nz * c; ny = t;
        c = Math.cos(ay); v = Math.sin(ay); t = x * c + z * v; z = z * c - x * v; x = t; t = nx * c + nz * v; nz = nz * c - nx * v; nx = t;
        c = Math.cos(az); v = Math.sin(az); t = x * c - y * v; y = x * v + y * c; x = t; t = nx * c - ny * v; ny = nx * v + ny * c; nx = t;
        p[i] = x + x0; p[i + 1] = y + y0; p[i + 2] = z + z0; n[i] = nx; n[i + 1] = ny; n[i + 2] = nz; if (e) e.array[i / 3] = worn;
      }
    }
    // what was beyond the break is gone; a little of it stays, pressed flat, as the end of the hollow wing
    const all = S.mesh.geometry.index.array, ix = S.wreck.geometry.index, g = worse ? -1 : 1, gone = (i) => made[i * 3] * g > 0.86;
    for (let i = 0; i < all.length; i += 3) { const off = cut && gone(all[i]) && gone(all[i + 1]) && gone(all[i + 2]); for (let k = 0; k < 3; k++) ix.array[i + k] = all[off ? i : i + k]; } ix.needsUpdate = true;
    A.position.needsUpdate = A.normal.needsUpdate = true; if (e) e.needsUpdate = true;
  }

  _nose(crew, near) {
    const S = this.spare; if (!S?.mesh) return; const W = crew.wing, serve = crew.mode === "serve", go = crew.mode === "go", change = W.side && (W.on || (serve && crew.serve < 0.25));
    if (serve && change) {
      if (!S.bent) { S.bent = true; for (let k = 0; k < 3; k++) W.torn[k] = S.own[k].parent !== this.player || !S.own[k].visible; this._break(); }
      // the nose of the car is repaired with the car: until then its parts, which the car places every frame, are put where nobody sees them
      this._m.makeTranslation(0, -9999, 0); for (const q of S.parts) { q.mesh.matrixWorldAutoUpdate = false; q.mesh.matrixWorld.copy(this._m); } S.moved = true;
    } else if (S.moved) { S.moved = false; for (const q of S.parts) { q.mesh.matrixWorldAutoUpdate = true; q.mesh.matrixWorldNeedsUpdate = true; } }
    if (!serve && !(go && change)) S.bent = false;
    const o = S.mesh, e = S.wreck; this.rack.visible = near || change; o.visible = (near || change) && !(go && change); e.visible = S.bent;
    if (o.visible) { this._place(W.neu, o.matrix); o.matrix.elements[13] += this.rack.position.y * (1 - clamp((W.neu.a || 0) * 3, 0, 1)); o.matrixWorldNeedsUpdate = true; }
    if (e.visible) { this._place(W.old, e.matrix); e.matrixWorldNeedsUpdate = true; }
  }

  _look3(livery, lead = false) { // the colours of a team: suit, second colour, helmet; those who lift and release the car wear the second colour on the head
    const T = this.#T, c = this._c ??= new T.Color(), rgb = (h, d) => { c.set(h ?? d); return [c.r, c.g, c.b]; };
    return { suit: rgb(livery?.primaryHex, 0xc01818), trim: rgb(trimOf(livery)), team: teamCell(livery), hat: rgb(lead ? livery?.accentHex : livery?.helmetHex ?? livery?.primaryHex, 0xc01818) };
  }

  _playerStop(dt, eye) {
    const crew = this.crews[0], car = this.cars[0], b = this.box, near = eye < FAR * (this.out[0] ? 1 : 0.94);
    if (!near) { if (this.out[0]) { crew.hide(this.figures); for (let h = 0; h < 4; h++) this._hose(h, 0, null); crew.settle(); crew.mode = "wait"; this.out[0] = false; crew.wing.on = false; this._nose(crew, false); } this._home(car); return; }
    const livery = this.player?.userData.teamLivery;
    if (!crew.rows || livery !== this._livery) { this._livery = livery; crew.dress(this.figures, this._look3(livery), this._look3(livery, true)); }
    this.out[0] = true;
    if (this.player) this._track(car, this.player, dt, 0, 0);
    if (this.welcome) {
      this.welcome.draw(dt, crew, this.figures);
      for (let h = 0; h < 4; h++) this._hose(h, 0, null);
      return;
    }
    if (b.serving && !car.serving) { car.rest = car.y; for (let k = 0; k < 4; k++) this.fitted[k] = false; this._base0(); }
    if (!b.serving && !b.released) { car.rest = car.y; }
    car.lift = Math.max(0, car.y - (car.rest ?? car.y));
    car.coming = b.active && !b.released && car.z < 6; car.serving = b.serving; car.released = b.released; car.prog = b.prog; car.unseen = car.far > 60 && eye > 40;
    car.hurry = car.z > -170 && car.z < 8 && Math.abs(car.x) < 7 && car.v > 4; car.home = !b.active && !b.called && !car.hurry; // or he comes without a word
    for (let k = 0; k < 4; k++) car.corner[k] = b.corner[k];
    if (this.spare?.mesh && !b.serving && !b.released && (this.spare.next -= dt) <= 0) { this.spare.next = 0.4; car.hurt = car.z > -170 && car.z < 20 && Math.abs(car.x) < 9 && this._hurt(); } // they see it from far
    const order = this._order ?? [1, 0, 3, 2], W = this.playerWheels;
    if (b.serving && W) for (let k = 0; k < 4; k++) { const w = W[order[k]], B = this._base[k]; B.p.copy(w.position); B.q.copy(w.quaternion); this._into(w.position, car.wheels[k]); }
    car.serviceDuration = b.duration;
    car.wingSwap = b.wingSwap;
    // Losing only a wing end still leaves a nose for the outgoing pair.
    const nose = this.spare?.own?.[2];
    car.missingNose = !!nose && (nose.parent !== this.player || !nose.visible);
    crew.update(dt, car); crew.draw(this.figures, 0, 0);
    for (let k = 0; k < 4; k++) { const r = this.reels[k]; this._hose(k, dt, crew.corners[k].gun, 0, 0, r[0], r[1], r[2], 0, crew.corners[k].e, false); }
    const dark = this.blob ??= this._scene().children.find((o) => o.name === "Contact shadow patch") ?? null; if (dark && b.serving) dark.material.opacity = Math.min(dark.material.opacity, 1 - 0.72 * clamp(car.lift / 0.08, 0, 1)); // the dark spots below the wheels belong to a car that stands on them
    this._playerWheels(crew, car, eye < PROPS); this._nose(crew, eye < 45); if (this.spare?.mesh) this.spare.mesh.castShadow = this.spare.wreck.castShadow = eye < 16;
  }

  // Called after the wheels have been posed and before the handoff.
  // Use the moving hub even when the driver missed the painted marks.
  nozzle(k, position, direction) {
    const wheel = this.playerWheels?.[this._order?.[k]];
    if (!this.box.serving || !wheel || !this.player || !position?.copy || !direction?.set) return false;
    direction.set(k & 1 ? -1 : 1, 0, 0).applyQuaternion(this.player.quaternion);
    position.copy(wheel.position).addScaledVector(direction, NUT);
    direction.y += .28;
    direction.normalize();
    return true;
  }

  _base0() { // which of the four wheels stands where
    const W = this.playerWheels, o = [1, 0, 3, 2], t = [0, 0, 0]; if (!W) return;
    const c = this.cars[0];
    W.forEach((w, i) => { this._into(w.position, t); const x = t[0] - c.x, z = t[2] - c.z; o[(z > 0 ? 0 : 2) + (x > 0 ? 0 : 1)] = i; });
    this._order = o;
  }

  _pose(q, B, out) { // a wheel of the crew as a matrix in the frame of the box: turned as the wheel of the car was
    this._r.setFromAxisAngle(this._up, (q.yaw || 0) - this.frame.yaw); this._q.copy(this._r).multiply(B.q);
    if (q.flat > 0) { this._q.setFromAxisAngle(this._up, -this.frame.yaw).multiply(B.q); this._r.setFromAxisAngle(this._ahead, q.flat * Math.PI / 2).multiply(this._q); this._q.setFromAxisAngle(this._up, q.yaw || 0).multiply(this._r); } // it lies on its side
    out.compose(this._p.set(q.x, q.y, q.z), this._q, this._one); return out;
  }

  _playerWheels(crew, car, near) {
    const W = this.playerWheels, order = this._order ?? [1, 0, 3, 2], serve = crew.mode === "serve", F = this.frame, next = this.box.compound;
    this._tread(next === "wet" ? 1 : 0);
    for (let k = 0; k < 4; k++) {
      const q = crew.corners[k], B = this._base[k], w = W?.[order[k]], swapped = crew.mode === "go" || (serve && q.fresh.on);
      if (crew.mode === "wait" || crew.mode === "ready") { B.q.setFromAxisAngle(this._up, F.yaw + (k % 2 ? Math.PI : 0)); this.worn[k] = this._own ?? "medium"; }
      let L = B; if (serve && k % 2) { L = this._face; L.q.copy(B.q).multiply(this._half); }
      const loose = swapped ? q.old : q.fresh; if (near) this._wrap(q.cover, k > 1, q.warm); if (near && (swapped || q.warm < 1)) this._loose(k > 1, this._pose(loose, L, this._m), swapped ? this.worn[k] : next);
      if (!w || !serve) continue;
      if (swapped) { if (!this.fitted[k]) { this.fitted[k] = true; w.userData.setCompound?.(next); this._own = next; } }
      else if (q.old.away > 0) { // his own wheel leaves the car; the drum stays
        this._r.setFromAxisAngle(this._up, q.old.yaw); w.quaternion.copy(B.q).premultiply(this._r);
        w.position.set(F.x + q.old.x * F.c + q.old.z * F.s, F.y + q.old.y, F.z - q.old.x * F.s + q.old.z * F.c); w.updateMatrix(); w.updateMatrixWorld(true);
        if (near) this._bare(k, q, crew.ayaw, 0, 0, 0);
      }
    }
  }

  _bare(k, q, yaw, x, y, z) {
    if (this.bell.count >= WHEELS) return; this._r.setFromAxisAngle(this._up, (k % 2 ? Math.PI : 0) + yaw); this.bell.setMatrixAt(this.bell.count++, this._m.compose(this._p.set(q.x + x, q.y + y, q.z + z), this._r, this._one));
  }

  /** What the wheel hides: the bell between upright and disc, the face with its five drive pins, the axle with its thread and the arms of the calliper. x outwards from the middle of the wheel. */
  _bells() {
    const T = this.#T, P = [], N = [], C = [], add = (g, c) => { const n = g.index ? g.toNonIndexed() : g, a = n.attributes; P.push(...a.position.array); N.push(...a.normal.array); for (let i = 0; i < a.position.count; i++) C.push(...c); g.dispose(); n.dispose(); };
    const round = (r0, r1, x0, x1, c, sides = 28) => { const g = new T.CylinderGeometry(r1, r0, x1 - x0, sides, 1); g.rotateZ(-Math.PI / 2); g.translate((x0 + x1) / 2, 0, 0); add(g, c); };
    const carbon = [0.016, 0.017, 0.019], alloy = [0.30, 0.31, 0.33], steel = [0.52, 0.52, 0.50], gold = [0.46, 0.30, 0.08];
    round(0.092, 0.104, -0.150, -0.070, carbon); round(0.104, 0.098, -0.070, -0.004, carbon); round(0.098, 0.074, -0.004, 0.014, alloy);
    round(0.078, 0.074, 0.046, 0.058, alloy); round(0.050, 0.044, 0.058, 0.072, alloy); round(0.029, 0.029, 0.072, 0.126, steel, 18); round(0.022, 0.017, 0.126, 0.140, steel, 18);
    for (let i = 0; i < 6; i++) round(0.0325, 0.0325, 0.077 + i * 0.008, 0.081 + i * 0.008, gold, 18); // the thread
    for (let i = 0; i < 5; i++) { const a = i / 5 * Math.PI * 2, g = new T.CylinderGeometry(0.0055, 0.0075, 0.030, 8); g.rotateZ(-Math.PI / 2); g.translate(0.073, Math.cos(a) * 0.061, Math.sin(a) * 0.061); add(g, steel); }
    for (const e of [-1, 1]) for (const y of [-0.036, 0.036]) { const g = new T.BoxGeometry(0.150, 0.018, 0.030); g.rotateX(e * y * 3); g.translate(-0.078, y, e * 0.118); add(g, carbon); }
    const g = new T.BufferGeometry(); g.setAttribute("position", new T.Float32BufferAttribute(P, 3)); g.setAttribute("normal", new T.Float32BufferAttribute(N, 3)); g.setAttribute("color", new T.Float32BufferAttribute(C, 3)); g.boundingSphere = this.reach;
    const o = this.bell = new T.InstancedMesh(g, this.rack.material, WHEELS); o.name = "pit bare hubs"; o.instanceMatrix.setUsage(T.DynamicDrawUsage); o.boundingSphere = this.reach; o.castShadow = o.receiveShadow = true; o.visible = false; o.count = 0; o.userData.skipProbe = true; this.group.add(o);
  }

  /** The electric blankets of the four wheels that wait: one draw. Off the wheel they lie flat on the ground. */
  _blankets(atmosphere) {
    const T = this.#T, P = [], N = [], C = [], add = (g, c) => { const n = g.index ? g.toNonIndexed() : g, a = n.attributes; P.push(...a.position.array); N.push(...a.normal.array); for (let i = 0; i < a.position.count; i++) C.push(...c); g.dispose(); n.dispose(); };
    const t = warmTyre(0); t.body.forEach((g, i) => add(g, i === 1 ? [0.012, 0.013, 0.015] : i ? [0.42, 0.43, 0.45] : [0.045, 0.050, 0.062])); t.seams.forEach((g) => add(g, [0.13, 0.14, 0.16])); add(t.band, [0.50, 0.03, 0.025]);
    const g = new T.BufferGeometry(); g.setAttribute("position", new T.Float32BufferAttribute(P, 3)); g.setAttribute("normal", new T.Float32BufferAttribute(N, 3)); g.setAttribute("color", new T.Float32BufferAttribute(C, 3)); g.rotateZ(Math.PI / 2); g.boundingSphere = this.reach; // the axle along x, as the wheels have it
    const m = new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.82, metalness: 0 }); m.onBeforeCompile = (s) => atmosphere?.(s, { cloudShadows: true, dualCascade: true, aerialPerspective: true, wetSurface: true, cloudStrength: 0.6 }); m.customProgramCacheKey = () => "pit-stand-1"; // the same shader as the stand and the hubs
    const o = this.cover = new T.InstancedMesh(g, m, 4); o.name = "pit tyre blankets"; o.instanceMatrix.setUsage(T.DynamicDrawUsage); o.boundingSphere = this.reach; o.castShadow = o.receiveShadow = true; o.visible = false; o.count = 0; o.userData.skipProbe = true; this.group.add(o);
  }
  _wrap(c, rear, warm) {
    if (this.cover.count >= 4) return; const off = 1 - warm, thick = THICK[rear ? 1 : 0] / 0.292;
    this._r.setFromAxisAngle(this._ahead, c.flat * Math.PI / 2); this._q.setFromAxisAngle(this._up, c.yaw || 0).multiply(this._r);
    this.cover.setMatrixAt(this.cover.count++, this._m.compose(this._p.set(c.x, c.y, c.z), this._q, this._size.set(thick * (1 - 0.72 * off), 1 + 0.10 * off, 1 - 0.12 * off)));
  }

  // ---------------------------------------------------------------- a rival
  _home(car) { car.v = 0; car.near = false; }

  _rivalStop(dt) {
    const crew = this.crews[1], car = this.cars[1]; let r = this.rival;
    if (r && !(r.userData.pitCar && r.visible && r.userData.pitCar.pitPhase !== "track") && (car.far > 30 || !r.visible)) r = null;
    if (!r) for (const o of this.rivals) { const c = o.userData.pitCar; if (o.visible && c && ((c.pitPhase === "entering" && !c.pitThrough) || c.pitPhase === "pitting") && c.pitBox?.pos) { r = o; break; } }
    if (r !== this.rival) {
      if (this.rival) { this.rival.userData.pitPose = null; }
      this.rival = r;
      if (!r) { crew.hide(this.figures); crew.undress(this.figures); for (let h = 4; h < 8; h++) this._hose(h, 0, null); this.out[1] = false; return; }
      const t = [0, 0, 0], p = r.userData.pitCar.pitBox.pos; this._into({ x: p[0], y: p[1], z: p[2] }, t); this.place[1][0] = t[0]; this.place[1][1] = t[2]; this.place[1][2] = t[1];
      crew.settle(); crew.mode = "wait"; car.rest = undefined;
      if (!crew.dress(this.figures, this._look3(r.userData.teamLivery), this._look3(r.userData.teamLivery, true))) { this.rival = null; return; }
      r.userData.pitPose = (mesh) => this._rivalWheels(mesh);
    }
    if (!r) return;
    const [ox, oz, oy] = this.place[1], c = r.userData.pitCar, F = this.frame, eye = Math.hypot(this.eye.x - F.x - ox * F.c - oz * F.s, this.eye.z - F.z + ox * F.s - oz * F.c);
    if (eye > FAR) { crew.hide(this.figures); for (let h = 4; h < 8; h++) this._hose(h, 0, null); this.out[1] = false; return; }
    this.out[1] = true; this.hisNear = eye < PROPS;
    this._track(car, r, dt, ox, oz);
    const stop = c.pitPhase === "pitting", e = stop ? clamp(RIVAL_STOP - c.pitTimer, 0, RIVAL_STOP) : 0;
    // Nobody touches a car that serves a penalty
    car.serving = stop && car.v < 1.5 && c.pitWork !== false && !(c.pitHold > 0);
    car.released = c.pitPhase === "exiting"; car.coming = (c.pitPhase === "entering" && car.z < 4) || (stop && !car.serving); car.unseen = car.far > 60;
    car.prog = car.serving ? e / RIVAL_STOP : 0; for (let k = 0; k < 4; k++) car.corner[k] = clamp((e - 0.30 - 0.05 * k) / 2.15, 0, 1);
    car.lift = car.serving ? 0.095 * clamp((e - 0.05) / 0.2, 0, 1) * (1 - clamp((e - RIVAL_STOP + 0.22) / 0.08, 0, 1)) : 0;
    if (car.serving) for (let k = 0; k < 4; k++) { const g = k % 2 ? -1 : 1, d = k < 2 ? 1 : -1, cy = Math.cos(car.yaw), sy = Math.sin(car.yaw), w = car.wheels[k]; w[0] = car.x + cy * g * HUB_X + sy * d * HUB_Z; w[1] = 0.33 + car.lift; w[2] = car.z - sy * g * HUB_X + cy * d * HUB_Z; }
    crew.update(dt, car); crew.draw(this.figures, ox, oz, oy);
    for (let k = 0; k < 4; k++) { const q = crew.corners[k]; this._hose(4 + k, dt, q.gun, ox, oz, ox + q.g * (q.g === this.side ? 2.15 : 2.0), 0.02, oz + q.e * 2.6, 0, q.e, true); }
    const next = "hard";
    for (let k = 0; k < 4; k++) { const q = crew.corners[k], B = this._base[4 + k], swapped = crew.mode === "go" || q.fresh.on, w = swapped ? q.old : q.fresh; B.q.setFromAxisAngle(this._up, F.yaw + (k % 2 ? Math.PI : 0)); const m = this._pose(w, B, this._m), a = m.elements; a[12] += ox; a[13] += oy; a[14] += oz; if (this.hisNear) this._loose(k > 1, m, swapped ? "medium" : next); if (this.hisNear && crew.mode === "serve" && !swapped && q.old.away > 0) this._bare(k, q, crew.ayaw, ox, oy, oz); }
  }

  /** Called by the race once it has placed the car: its wheels are where the crew has them, and it stands on its jacks. */
  _rivalWheels(mesh) {
    const crew = this.crews[1], car = this.cars[1], P = mesh.userData.attachedWheels; if (!this.out[1] || !P) return;
    const serve = crew.mode === "serve"; if (serve) mesh.position.y += car.lift;
    if (!this._homes || this._homes.of !== mesh) this._homes = { of: mesh, at: P.map((o) => o.position.clone()), moved: false };
    const H = this._homes, order = [1, 0, 3, 2], F = this.frame; if (!serve && !H.moved) return;
    H.moved = false; mesh.updateMatrix(); this._n.copy(mesh.matrix).invert();
    for (let k = 0; k < 4; k++) {
      const q = crew.corners[k], o = P[order[k]], home = H.at[order[k]]; o.position.copy(home); if (o.userData.pitTurn) { o.rotation.y = 0; o.userData.pitTurn = false; }
      if (!serve || q.fresh.on || q.old.away <= 0) continue;
      const x = q.old.x + this.place[1][0], z = q.old.z + this.place[1][1]; H.moved = true;
      o.position.set(F.x + x * F.c + z * F.s, F.y + q.old.y + this.place[1][2], F.z - x * F.s + z * F.c).applyMatrix4(this._n); o.rotation.y = q.old.yaw; o.userData.pitTurn = true;
    }
  }

  /** While the game loads: everything once in view, so that no shader is built later. */
  setPrewarm(on) { this.figures.setPrewarm(on); this.hose.visible = this.rack.visible = this.bell.visible = this.cover.visible = this.board.mesh.visible = !!on; this.bell.count = this.cover.count = on ? 1 : 0; for (const s of this.sets) for (const m of s.meshes) { m.visible = !!on; m.count = on ? 1 : 0; } }
}
