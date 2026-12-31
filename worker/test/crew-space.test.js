import fs from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { GLTFLoader } from "../public/vendor/GLTFLoader.js";
import { buildCar } from "../public/js/car.js";
import { armTo, bodyCapsules, BODY_KINDS, CAP_NAMES, CAR_PIECES, CAR_RIDE, carDistance, CrewSpace, groundOutline, shoulderAt, _test } from "../public/js/crew-space.js";

// Room at a rescue: the outlines of the car, places, ways round things, and people passing each other.

const RIDE = { x: 0, y: CAR_RIDE, z: 0 }, LEVEL = { x: 0, y: 0, z: 0, w: 1 };
const quat = (x, y, z, order = "YXZ") => new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z, order));
const make = (o) => { const s = new CrewSpace(o); s.field(0, 0, 0); return s; };

describe("the car's outline", () => {
  let verts, tris;
  beforeAll(async () => {
    const b = fs.readFileSync(new URL("../public/models/ar01_body.glb", import.meta.url)); // the car as it is raced, not the plain one without its file
    const ar01Body = await new Promise((done, fail) => new GLTFLoader().parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), "", done, fail));
    const car = buildCar(0xed3b31, 1, true, false, { ar01Body }, { rival: true }), v = new THREE.Vector3(), m = new THREE.Matrix4();
    car.updateMatrixWorld(true); verts = []; tris = [];
    const seen = (o) => { for (let p = o; p; p = p.parent) if (!p.visible) return false; return true; };
    car.traverse((o) => {
      const pos = o.isMesh && seen(o) && o.geometry.attributes.position;
      if (!pos) return;
      for (let i = 0; i < (o.isInstancedMesh ? o.count : 1); i++) {
        if (o.isInstancedMesh) { o.getMatrixAt(i, m); m.premultiply(o.matrixWorld); } else m.copy(o.matrixWorld);
        const first = verts.length / 3, ix = o.geometry.index;
        for (let k = 0; k < pos.count; k++) { v.fromBufferAttribute(pos, k).applyMatrix4(m); verts.push(v.x, v.y, v.z); }
        for (let k = 0; k < (ix ? ix.count : pos.count); k++) tris.push(first + (ix ? ix.getX(k) : k));
      }
    });
  }, 60_000);

  it("holds the whole drawn car", () => {
    let out = 0, worst = 0; const n = verts.length / 3;
    for (let i = 0; i < verts.length; i += 3) { const d = carDistance(verts[i], verts[i + 1], verts[i + 2]); if (d > 0.02) out++; worst = Math.max(worst, d); }
    expect(n).toBeGreaterThan(20_000);
    expect(out / n).toBeLessThan(0.01);
    expect(worst).toBeLessThan(0.07); // aerials and strakes
  });

  it("is no bigger than the car where people reach for it", () => {
    // the nearest point of the outline must lie on drawn bodywork, or almost
    const t = new THREE.Triangle(), c = new THREE.Vector3(), q = new THREE.Vector3();
    const near = (x, y, z) => {
      let b = 9; q.set(x, y, z);
      for (let i = 0; i < tris.length; i += 3) { t.setFromAttributeAndIndices({ getX: (k) => verts[k * 3], getY: (k) => verts[k * 3 + 1], getZ: (k) => verts[k * 3 + 2] }, tris[i], tris[i + 1], tris[i + 2]); b = Math.min(b, t.closestPointToPoint(q, c).distanceTo(q)); }
      return b;
    };
    const s = new CrewSpace(), o = new Float64Array(8); s.wreck(0, RIDE, LEVEL);
    for (const [x, y, z] of [[1.4, 0.6, 0.1], [-1.4, 0.8, 0.3], [1.2, 0.95, 0.2], [0.9, 1.2, 0], [1.6, 0.5, 1.3], [-1.6, 0.5, -1.3], [0.8, 1.1, 1.25], [1, 0.9, -2], [0.5, 1.4, 0.3]]) {
      s.surface(0, x, y, z, o);
      expect(near(o[0], o[1] - CAR_RIDE, o[2])).toBeLessThan(0.06);
    }
  });

  it("drops the parts that came off", () => {
    expect(carDistance(0.84, 0, 1.6)).toBeLessThan(0);
    expect(carDistance(0.84, 0, 1.6, 1 << 11)).toBeGreaterThan(0.05);
    expect(carDistance(0, 0.6, -1.95, 1 << 3)).toBeGreaterThan(0.1);
    expect(carDistance(0.8, 0, 2.1, 1 << 2)).toBeGreaterThan(0.3); // the wings go with the nose
  });

  it("turns with the wreck: upside down, on its side, nose up", () => {
    const o = new Float64Array(8), s = new CrewSpace();
    for (const [q, y] of [[quat(0, 0.6, Math.PI), 0.85], [quat(0, -1, Math.PI / 2), 0.9], [quat(-0.7, 2, 0), 1.4]]) {
      s.wreck(0, { x: 5, y, z: -3 }, q);
      const m = new THREE.Matrix4().compose(new THREE.Vector3(5, y, -3), q, new THREE.Vector3(1, 1, 1)), inv = m.clone().invert();
      for (let k = 0; k < 40; k++) {
        const p = new THREE.Vector3(5 + Math.sin(k) * 3, (k % 7) * 0.3, -3 + Math.cos(k * 1.7) * 3), l = p.clone().applyMatrix4(inv);
        const d = s.surface(0, p.x, p.y, p.z, o);
        expect(d).toBeCloseTo(carDistance(l.x, l.y, l.z), 9);
        expect(Math.hypot(o[3], o[4], o[5])).toBeCloseTo(1, 6);
        // the normal leads from the surface to the point
        expect(Math.hypot(o[0] + o[3] * d - p.x, o[1] + o[4] * d - p.y, o[2] + o[5] * d - p.z)).toBeLessThan(d < 0 ? 0.35 : 1e-6);
      }
    }
  });

  it("leaves the ground free under a car on the hook", () => {
    const s = make();
    s.wreck(0, RIDE, LEVEL); expect(s.clear(0, 0, 0.3)).toBe(false);
    s.wreck(0, { x: 0, y: 2.6, z: 0 }, LEVEL); expect(s.clear(0, 0, 0.3)).toBe(true);
  });
});

describe("places", () => {
  it("belong to one person until they are given back", () => {
    const s = make();
    expect(s.reserve(1, 2, 2, 0.3)).toBe(true);
    expect(s.reserve(2, 2.3, 2.1, 0.3)).toBe(false);
    expect(s.reserve(2, 2.7, 2, 0.3)).toBe(true);
    expect(s.reserve(1, 2, 2, 0.3)).toBe(true); // asking again is fine
    s.release(1); s.body(1, -5, 0);
    expect(s.reserve(3, 2, 2, 0.3)).toBe(true);
    s.drop(3); expect(s.clear(2, 2, 0.3)).toBe(true);
  });

  it("are never in a wreck, a vehicle, a wall or somebody, and at least 55 cm apart", () => {
    const wall = (x, z, m) => (x > 6 - m ? 1 : 0), s = make({ hit: wall }), out = [0, 0], got = [];
    s.wreck(0, { x: 0, y: CAR_RIDE, z: 0 }, quat(0, 0.7, 0));
    s.box("truck", 5, -6, 0.3, 3.4, 1.1);
    s.body(99, 1.6, 0.6, 0.3, "stand", 0);
    for (let i = 0; i < 14; i++) if (s.place(i, 1.5, 0.5, 0.3, 3, out)) got.push([...out]);
    expect(got.length).toBe(14);
    for (let i = 0; i < 14; i++) {
      for (let j = 0; j < i; j++) expect(Math.hypot(got[i][0] - got[j][0], got[i][1] - got[j][1])).toBeGreaterThan(0.549);
      expect(Math.hypot(got[i][0] - 1.6, got[i][1] - 0.6)).toBeGreaterThan(0.549);
      expect(s.thing(got[i][0], got[i][1])).toBeGreaterThan(0.29);
      expect(got[i][0]).toBeLessThan(5.71);
    }
  });

  it("stay out of a way that has to be free", () => {
    const s = make(), out = [0, 0];
    s.keep("out", 0, 0, 0, 5, 0.6);
    for (let i = 0; i < 6; i++) { expect(s.place(i, 0, 2, 0.3, 4, out)).toBe(true); expect(Math.abs(out[0]) > 0.85 || out[1] < -0.85 || out[1] > 5.85).toBe(true); }
    s.unkeep("out"); expect(s.place(9, 0, 2, 0.3, 4, out)).toBe(true); expect(out[0]).toBeCloseTo(0, 5);
  });
});

describe("ways", () => {
  it("lead round the wreck with corners, and keep their distance", () => {
    const s = make(), out = new Float64Array(24);
    s.wreck(0, RIDE, quat(0, 0.3, 0));
    const n = s.path(-3, 0.2, 3, -0.2, 0.3, 1, out);
    expect(n).toBeGreaterThan(1); expect(n).toBeLessThan(6);
    let x = -3, z = 0.2, len = 0;
    for (let k = 0; k < n; k++) {
      const X = out[k * 2], Z = out[k * 2 + 1], d = Math.hypot(X - x, Z - z); len += d;
      for (let q = 0; q <= 1; q += 0.02) expect(s.thing(x + (X - x) * q, z + (Z - z) * q)).toBeGreaterThan(0.2);
      x = X; z = Z;
    }
    expect([x, z]).toEqual([3, -0.2]); expect(len).toBeLessThan(10);
  });

  it("say so when there is none, and take the way round a wall", () => {
    const out = new Float64Array(24);
    const cage = make({ hit: (x, z, m) => (Math.abs(Math.max(Math.abs(x), Math.abs(z)) - 5) < 0.2 + m ? 1 : 0) });
    expect(cage.path(0, 0, 9, 0, 0.3, 1, out)).toBe(0);
    const wall = make({ hit: (x, z, m) => (Math.abs(x) < 0.1 + m && z < 8 + m && z > -30 ? 1 : 0) });
    const n = wall.path(-3, 0, 3, 0, 0.3, 1, out);
    expect(n).toBeGreaterThanOrEqual(2); expect(out[1]).toBeGreaterThan(8);
  });

  it("go round people who stand and work", () => {
    const s = make(), out = new Float64Array(24);
    for (let i = 0; i < 4; i++) s.body(i, 0, -0.9 + i * 0.6, 0.3, "kneel", 0);
    const n = s.path(-3, 0, 3, 0, 0.3, 9, out);
    expect(n).toBeGreaterThan(1);
    expect(Math.abs(out[1])).toBeGreaterThan(1);
  });
});

describe("walking among others", () => {
  /** Everybody walks to their goal; returns the smallest gap between any two and the time the last one took. */
  function walk(s, people, dt = 1 / 60, limit = 40) {
    const v = [0, 0]; let least = 9, wall = 9, t = 0;
    people.forEach((p, i) => { p.id = i; p.yaw = Math.atan2(p.gx - p.x, p.gz - p.z); s.body(i, p.x, p.z, 0.3, "walk", p.yaw); });
    for (; t < limit; t += dt) {
      let left = 0;
      for (const p of people) {
        const dx = p.gx - p.x, dz = p.gz - p.z, d = Math.hypot(dx, dz);
        if (d < 0.05) { s.body(p.id, p.x, p.z, 0.3, "stand", p.yaw); continue; }
        left++;
        const w = Math.min(1.5, d * 3); s.steer(p.id, dx / d * w, dz / d * w, dt, v);
        const m = Math.hypot(v[0], v[1]); if (m > 0.05) { let q = Math.atan2(v[0], v[1]) - p.yaw; q = Math.atan2(Math.sin(q), Math.cos(q)); p.yaw += Math.max(-7 * dt, Math.min(7 * dt, q)); }
        p.x += v[0] * dt; p.z += v[1] * dt; s.body(p.id, p.x, p.z, 0.3, "walk", p.yaw);
      }
      for (let i = 0; i < people.length; i++) { for (let j = 0; j < i; j++) least = Math.min(least, Math.hypot(people[i].x - people[j].x, people[i].z - people[j].z)); wall = Math.min(wall, s.thing(people[i].x, people[i].z)); }
      if (!left) break;
    }
    return { least, wall, t };
  }

  it("two people coming at each other pass", () => {
    const r = walk(make(), [{ x: -4, z: 0, gx: 4, gz: 0 }, { x: 4, z: 0, gx: -4, gz: 0 }]);
    expect(r.t).toBeLessThan(9); expect(r.least).toBeGreaterThan(0.55);
  });

  it("eight people crossing a ring all get to the other side", () => {
    for (const dt of [1 / 30, 1 / 60]) {
      const P = Array.from({ length: 8 }, (_, i) => { const a = i / 8 * Math.PI * 2 + 0.1 * (i % 3); return { x: Math.sin(a) * 5, z: Math.cos(a) * 5, gx: -Math.sin(a) * 5, gz: -Math.cos(a) * 5 }; });
      const r = walk(make(), P, dt);
      expect(r.t).toBeLessThan(25); expect(r.least).toBeGreaterThan(0.5);
    }
  });

  it("nobody walks into the wreck, even if they want to", () => {
    const s = make(); s.wreck(0, RIDE, LEVEL);
    const r = walk(s, [{ x: -3, z: 0, gx: 3, gz: 0 }], 1 / 60, 6);
    expect(r.wall).toBeGreaterThan(0.2);
  });
});

describe("the body", () => {
  it("stands on the ground, and bends its arms to a point", () => {
    const P = new Float32Array(20), C = new Float64Array(CAP_NAMES.length * 7), at = [0, 0, 0];
    expect(bodyCapsules(P, 1, 2, 3, 0.4, 1, C)).toBe(CAP_NAMES.length);
    let lo = 9, hi = -9;
    for (let k = 0; k < CAP_NAMES.length; k++) { lo = Math.min(lo, C[k * 7 + 1] - C[k * 7 + 6], C[k * 7 + 4] - C[k * 7 + 6]); hi = Math.max(hi, C[k * 7 + 4] + C[k * 7 + 6]); }
    expect(lo).toBeCloseTo(2, 1); expect(hi).toBeGreaterThan(3.75); expect(hi).toBeLessThan(3.95);
    for (let q = 0; q < 200; q++) {
      const side = q & 1 ? 1 : -1, yaw = q * 0.7, s = 0.95 + (q % 5) * 0.03;
      P[0] = (q % 7) * 0.12; P[2] = Math.sin(q) * 0.3;
      shoulderAt(P, side, 1, 0, 2, yaw, s, at);
      const a = yaw + side * 0.5 * Math.sin(q * 3), r = 0.25 + 0.3 * ((q * 0.37) % 1), h = -0.25 * Math.cos(q * 1.3);
      const tx = at[0] + Math.sin(a) * r, ty = at[1] + h, tz = at[2] + Math.cos(a) * r, miss = armTo(P, side, 1, 0, 2, yaw, s, tx, ty, tz, 0.4);
      bodyCapsules(P, 1, 0, 2, yaw, s, C);
      const o = (side > 0 ? 5 : 8) * 7, l = 0.29 / 0.23, wx = C[o] + (C[o + 3] - C[o]) * l, wy = C[o + 1] + (C[o + 4] - C[o + 1]) * l, wz = C[o + 2] + (C[o + 5] - C[o + 2]) * l;
      expect(Math.hypot(wx - tx, wy - ty, wz - tz)).toBeLessThan(miss + 0.012);
    }
  });
  it("lets the elbow swing under a palm braced across the body", () => {
    const P = new Float32Array(20), C = new Float64Array(CAP_NAMES.length * 7), at = [0, 0, 0];
    for (const side of [1, -1]) for (const yaw of [-1.4, 0, 2.4]) for (const scale of [.93, 1.05]) {
      shoulderAt(P, side, 0, 0, 0, yaw, scale, at);
      for (let i = 0; i <= 40; i++) {
        // The car rolls another 8 cm toward the other shoulder.
        const across = -side * (.39 + i * .002);
        const x = at[0] + scale * (Math.cos(yaw) * across + Math.sin(yaw) * .20);
        const y = at[1] - scale * .10;
        const z = at[2] + scale * (Math.cos(yaw) * .20 - Math.sin(yaw) * across);
        const k = side > 0 ? 5 : 8;
        expect(armTo(P, side, 0, 0, 0, yaw, scale, x, y, z, .35, true)).toBe(0);
        expect(P[k + 1]).toBeGreaterThan(-.8);
        bodyCapsules(P, 0, 0, 0, yaw, scale, C);
        const wrist = (c) => C[c] + (C[c + 3] - C[c]) * .29 / .23;
        const o = k * 7;
        expect(Math.hypot(wrist(o) - x, wrist(o + 1) - y, wrist(o + 2) - z)).toBeLessThan(.001);
      }
    }
  });
  it("knows how much room every pose takes", () => { expect(BODY_KINDS).toContain("kneel"); expect(BODY_KINDS.length).toBeGreaterThan(8); });
});

describe("what they carry and how they stand", () => {
  it("a bag at the side needs room of its own, one before the chest needs it there", () => {
    const s = make(); s.box("wall", 0.62, 0, 0, 3, 0.1); // to their left when they look along +z
    expect(s.burden(0, 0, Math.PI, false)).toBeLessThan(0.02); // looking back, the right hand is at the wall
    expect(s.burden(0, 0, 0, false)).toBeGreaterThan(0.03);
    expect(s.burden(0, 0, Math.PI, true)).toBeGreaterThan(0.03);
    expect(s.burden(0, 0, Math.PI / 2, true)).toBeLessThan(0.02);
  });

  it("nobody turns into a neighbour with it", () => {
    const s = make(); s.body(1, 0, 0, 0.3, "stand", 0); s.holding(1, 0.3, 0.53); s.body(2, 0.72, 0, 0.3, "stand", 0);
    let y = 0; while (y < Math.PI && s.turns(1, y + 0.05)) { y += 0.05; s.body(1, 0, 0, 0.3, "stand", y); s.holding(1, 0.3, 0.53); }
    expect(y).toBeGreaterThan(0.3); expect(y).toBeLessThan(2.6); // stops before the bag points at them
    s.drop(2); expect(s.turns(1, Math.PI)).toBe(true);
  });

  it("a pose is only free where the whole of it fits", () => {
    const s = make(); s.wreck(0, RIDE, LEVEL);
    expect(s.free(1, 1.6, 0, 0, "stand")).toBe(true);
    s.body(2, 2.3, 0, 0.3, "stand", 0);
    expect(s.free(1, 1.6, 0, 0, "sweep")).toBe(false); // no brooms between two people
    expect(s.free(1, 5, 5, 0, "sweep")).toBe(true);
    s.body(2, 2.05, 0, 0.3, "walk", 0); // somebody who only comes past
    expect(s.free(1, 1.6, 0, 0, "stand")).toBe(true); expect(s.free(1, 1.6, 0, 0, "stand", 0, true)).toBe(false);
  });

  it("a booked place counts with the pose it is meant for", () => {
    const s = make();
    expect(s.reserve(1, 0, 0, 0.3, 0.3, "kneel", 0)).toBe(true);
    const reach = _test.FORMS.kneel[0] + _test.FORMS.stand[1]; // from the hips to whoever stands before their knees
    expect(s.free(2, 0, reach + 0.06, 0, "stand")).toBe(true);
    expect(s.free(2, 0, reach - 0.06, 0, "stand")).toBe(false);
  });

  it("knows how a car lies: on its wheels, on its roof, on its side", () => {
    const s = make(); expect(s.stands(LEVEL)).toBeCloseTo(CAR_RIDE, 1);
    expect(s.stands(LEVEL, 0xf << 10)).toBeLessThan(s.stands(LEVEL) - 0.05); // lower with all four wheels gone
    for (const q of [LEVEL, quat(0, 0.4, Math.PI), quat(0, 1, Math.PI / 2), quat(-0.4, 0, 0)]) {
      const y = s.stands(q); let lo = 9; s.wreck(0, { x: 0, y, z: 0 }, q);
      for (const p of s.wrecks[0].polys) if (p.on) lo = Math.min(lo, p.y0);
      expect(lo).toBeCloseTo(0, 1);
      const r = s.reaches(q, 1, 0); expect(s.beyond(0, r + 0.5, 0)).toBeGreaterThan(0.44); expect(r).toBeGreaterThan(0.4); expect(r).toBeLessThan(2.8);
    }
  });

  it("lays a palm on the bodywork, neither in it nor above it", () => {
    const s = make(), P = new Float64Array(20), o = new Float64Array(8); let laid = 0; s.wreck(0, RIDE, LEVEL);
    for (let q = 0; q < 12; q++) {
      const z = -0.6 + q * 0.1, x = 0.95 + (q % 3) * 0.03, side = q & 1 ? 1 : -1, yaw = -Math.PI / 2;
      P.fill(0); P[0] = 0.8;
      s.surface(0, x - 0.3, 1.0, z - side * 0.16, o);
      const miss = s.press(0, P, side, x, 0, z, yaw, 1, o[0], o[1], o[2], o[3], o[4], o[5]);
      if (miss < 0.05) { laid++; const d = s.palm(0, P, side, x, 0, z, yaw, 1); expect(d).toBeGreaterThan(-0.02); expect(d).toBeLessThan(0.05); }
    }
    expect(laid).toBeGreaterThan(5);
  });

  it("whoever starts beside a wall walks away from it, not along it", () => {
    const s = make({ hit: (x, z, m) => (Math.abs(x) < 0.05 + m && Math.abs(z) < 20 ? 1 : 0) }), out = new Float64Array(24);
    const n = s.path(0.24, 0, 0.9, 9, 0.47, 1, out);
    expect(n).toBeGreaterThan(0);
    let near = 9; for (let k = 0; k < n; k++) near = Math.min(near, Math.abs(out[k * 2]));
    expect(near).toBeGreaterThan(0.4);
  });
});

it("asks for no memory while people walk", () => {
  // the arrays the space works on are all made once
  const s = make(), before = Object.values(s).filter((v) => ArrayBuffer.isView(v)).length, out = new Float64Array(24), v = [0, 0];
  s.wreck(0, RIDE, LEVEL);
  for (let i = 0; i < 14; i++) s.body(i, Math.sin(i) * 4, Math.cos(i) * 4, 0.3, "walk", i);
  const t = performance.now();
  for (let k = 0; k < 600; k++) for (let i = 0; i < 14; i++) s.steer(i, 1, 0.3, 1 / 60, v);
  expect((performance.now() - t) / 600).toBeLessThan(2); // 14 people, one step; far less on a quiet machine
  expect(s.path(-3, 0, 3, 0, 0.3, 1, out)).toBeGreaterThan(0);
  expect(Object.values(s).filter((q) => ArrayBuffer.isView(q)).length).toBe(before);
});

it("gives anything that lies about its outline on the ground", () => {
  const h = [2.9, 1.04, 0.19], v = new THREE.Vector3();
  for (const [x, y, z] of [[0, 0, 0], [Math.PI / 2, 0.7, 0], [0.9, -1.2, 0], [0, 2.5, Math.PI / 2], [1.4, 0.3, 0.8], [Math.PI / 2, 0, 0.6]]) {
    const q = quat(x, y, z), o = groundOutline({}, 12, 3, -7, q, ...h), s = Math.sin(o.yaw), c = Math.cos(o.yaw);
    let l = 0, w = 0, top = -9, low = 9;
    for (let k = 0; k < 8; k++) {
      v.set(k & 1 ? h[0] : -h[0], k & 2 ? h[1] : -h[1], k & 4 ? h[2] : -h[2]).applyQuaternion(q);
      l = Math.max(l, Math.abs(v.x * s + v.z * c)); w = Math.max(w, Math.abs(v.x * c - v.z * s)); top = Math.max(top, v.y); low = Math.min(low, v.y);
    }
    expect([o.x, o.z, o.halfL, o.halfW, o.y, o.height].map((n) => Math.round(n * 1e4))).toEqual([12, -7, l, w, 3 + low, top - low].map((n) => Math.round(n * 1e4)));
    expect(groundOutline({}, 12, 3, -7, [q.x, q.y, q.z, q.w], ...h)).toEqual(o);
  }
});
void _test; void CAR_PIECES;
