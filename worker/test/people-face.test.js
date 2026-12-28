import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import assert from "node:assert/strict";
import { it } from "vitest";
import { blink, faceCue, LID_INDICES, LID_POINTS } from "../public/js/people-face.js";
import * as THREE from "../public/vendor/three.module.js";
import { FACES, readPeople, createNearPeople } from "../public/js/people-near.js";

const b = gunzipSync(readFileSync(new URL("../public/models/people.bin", import.meta.url)));
const mesh = readPeople(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));

it("keeps each blink paired, brief, deterministic and out of step with neighbours", () => {
  const events = new Set();
  for (let i = 0; i < 96; ++i) {
    const seed = (i * 0.19674) % 1;
    let shut = false, first = 0, opens = 0, start = 0;
    for (let frame = 0; frame < 60 * 60; ++frame) {
      const t = frame / 60, f = blink(seed, t);
      assert.ok(f >= 0 && f <= 1);
      assert.equal(Math.round(i % FACES.length + 0.25 * f), i % FACES.length);
      if (f > 0.05 && !shut) {
        start = frame;
        if (!first) first = frame;
        shut = true;
      }
      if (f <= 0.05 && shut) {
        if (start) assert.ok(frame - start >= 7 && frame - start <= 15);
        ++opens;
        shut = false;
      }
    }
    events.add(first);
    assert.ok(opens >= 9 && opens < 26);
  }
  assert.ok(events.size > 55);
  assert.equal(blink(0.5, undefined), 0);
});

it("works the jaw only for a matching action, never with a straw against the lips", () => {
  const pose = new Float32Array(12).fill(1);
  const a = { seed: 0.4, actT: 0.31, act: 73 };
  const ask = (values = {}, prop) => {
    faceCue({ ...a, ...values }, prop, pose, 0);
    return pose[3];
  };
  assert.ok(ask() > 0.04);
  assert.ok(ask({ act: 3 }) > 0.25);
  assert.equal(ask({ act: 33 }), 0);
  assert.ok(pose[7] > 0.9);
  assert.equal(ask({ act: 33, f_ground: true }), 0);
  assert.equal(pose[7], 0);
  assert.equal(ask({ act: 0 }), 0);
  assert.equal(pose[7], 0);
  assert.equal(ask({ panicStage: 2 }), 0);
  assert.equal(ask({ actT: undefined }), 0);
  assert.ok(ask({ act: 0, actT: 65, react: 18, reactT: 1.44, replyDur: 1.6 }) > 0.7);
  assert.equal(ask({ act: 0, actT: 65, react: 18, reactT: 0.2, replyDur: 1.6 }), 0);
  assert.equal(ask({ act: 0, busy: true, react: 3 }), 0);
  const seller = { ...a, sale: { release: false } };
  seller.sale.staff = seller;
  faceCue(seller, null, pose, 0);
  assert.equal(pose[3], 0);
  assert.ok(ask({ sale: seller.sale }) > 0.04);
  seller.sale.release = true;
  faceCue(seller, null, pose, 0);
  assert.ok(pose[3] > 0.04);
  seller.actT = 1.15;
  faceCue(seller, null, pose, 0);
  assert.equal(pose[3], 0);
  const chew = { act: 51, sipDelay: 0, actT: 3.51 };
  assert.equal(ask(chew), 0);
  assert.ok(ask(chew, { bite: 0.008 }) > 0);
  assert.equal(ask({ ...chew, sip: 1 }, { bite: 0.008 }), 0);
  assert.equal(ask({ ...chew, actT: 3.51 + 3 * (6.5 + a.seed * 4.3) }, { bite: 0.024 }), 0);
  assert.equal(ask({ sip: 0.01 }), 0);
});

it("attaches two pairs of mobile lids to each fine body without adding a draw or changing the other levels", () => {
  const { idx, wt, bone, ex, uv, pos } = mesh;
  const lids = j => ex[j] === 7 || ex[j] === 8;
  for (const [index, r] of mesh.ranges.entries()) {
    const ids = idx.subarray(r.start, r.start + r.count);
    if (index % 3) {
      assert.ok(!ids.some(v => lids(4 * v)));
      continue;
    }
    assert.ok(r.triangles < 8200);
    const eye = [...new Set(ids)].filter(v => lids(v * 4));
    assert.equal(eye.length, LID_POINTS);
    assert.equal(ids.filter(v => lids(4 * v)).length, LID_INDICES);
    const upper = [], lower = [];
    for (const v of eye) {
      const j = v * 4;
      assert.equal(bone[j], 2);
      assert.equal(bone[j + 1], 1);
      assert.equal(wt[j] + wt[j + 1] + wt[j + 2] + wt[j + 3], 255);
      if (!ex[j + 2]) continue;
      const dx = (ex[j + 1] - 128) / 10000;
      const dy = (uv[j + 2] - 32768) / 1000000;
      const dz = (uv[j + 3] - 32768) / 1000000;
      assert.ok(Math.hypot(dx, dy, dz) < 0.024);
      const p = [dx, dy, dz].map((d, k) => d + 2 * pos[j + k] / 32767);
      (ex[j] === 7 ? upper : lower).push(p);
    }
    assert.equal(upper.length * 4, LID_POINTS);
    for (const [i, p] of upper.entries()) assert.ok(Math.hypot(...p.map((x, k) => x - lower[i][k])) < 0.00018);
  }
});

// Interpolate the authored eye from its atlas coordinates. Project the
// closed lids in bind space and check the depth over each pupil and iris.
it("covers both eyes without sinking into any of the seven sockets", () => {
  const { idx, pos, ex, bone, uv } = mesh;
  function project(triangles, x, y) {
    for (const [a, b, c] of triangles) {
      const u = b[0] - a[0], v = b[1] - a[1], s = c[0] - a[0], t = c[1] - a[1];
      const d = u * t - v * s;
      if (!d) continue;
      const B = ((x - a[0]) * t - (y - a[1]) * s) / d;
      const C = ((y - a[1]) * u - (x - a[0]) * v) / d;
      const A = 1 - B - C;
      if (Math.min(A, B, C) >= -1e-5) return a.slice(2).map((p, k) => A * p + B * b[k + 2] + C * c[k + 2]);
    }
    assert.fail("eye landmark outside its surface");
  }
  for (let body = 0; body < mesh.bodies.length; ++body) {
    const { start, count } = mesh.ranges[3 * body], skin = [], lids = [];
    for (let i = start; i < start + count; i += 3) {
      const tri = [idx[i] * 4, idx[i + 1] * 4, idx[i + 2] * 4];
      if (tri.some(j => bone[j] !== 2 || pos[j + 2] < 0)) continue;
      const xyz = j => [0, 1, 2].map(k => 2 * pos[j + k] / 32767);
      if (ex[tri[0]] === 0) {
        skin.push(tri.map(j => [256 * uv[j + 2] / 65535, 504 - 672 * uv[j + 3] / 65535, ...xyz(j)]));
      } else if (ex[tri[0]] === 7 || ex[tri[0]] === 8) {
        lids.push(tri.map(j => {
          const [x, y, z] = xyz(j);
          if (!ex[j + 2]) return [x, y, z];
          return [x + (ex[j + 1] - 128) / 10000, y + (uv[j + 2] - 32768) / 1e6, z + (uv[j + 3] - 32768) / 1e6];
        }));
      }
    }
    for (const u of [82, 174]) for (const dx of [-18, -9, 0, 9, 18]) for (const v of [154, 157, 161]) {
      const [x, y, z] = project(skin, u + dx, v);
      const [cover] = project(lids, x, y);
      assert.ok(cover > z && cover - z < 0.010);
    }
  }
});

it("splits the lip crease only on fine heads with no gap while shut or loose edges on the lining", () => {
  const { idx, ex, bone, wt, uv, pos, nrm } = mesh;
  for (const [i, r] of mesh.ranges.entries()) {
    const ids = [...new Set(idx.subarray(r.start, r.start + r.count))];
    const lining = ids.filter(v => ex[4 * v] === 9);
    if (i % 3) { assert.equal(lining.length, 0); continue; }
    const stations = new Set(lining.map(v => uv[4 * v + 2]));
    assert.ok(stations.size >= 4 && stations.size <= 7);
    // Two cheek neighbours plus four faces per span (two surface
    // triangles and two for the inner lining) beyond the original count.
    assert.equal(r.triangles, 8116 + LID_INDICES / 3 + 2 + (stations.size - 1) * 4);
    let left = 256, right = 0;
    for (const v of lining) {
      const j = 4 * v;
      const u = uv[j + 2] * 256 / 65535;
      left = Math.min(left, u);
      right = Math.max(right, u);
      assert.ok(Math.abs(uv[j + 3] * 672 / 65535 - (504 - 251.5)) < 0.006);
      // Each point has one exterior twin and the closed edge of the
      // opposite lip. All three are on the same skinned point.
      assert.equal(ex[j - 8], 0);
      assert.equal(ex[j - 6], ex[j + 2]);
      const pair = j + (ex[j + 2] === 254 ? 4 : -4);
      assert.equal(ex[pair], 9);
      assert.equal(ex[j + 2] + ex[pair + 2], 509);
      for (const data of [pos, nrm, uv, wt, bone]) {
        for (let k = 0; k < 4; ++k) {
          assert.equal(data[j + k], data[j - 8 + k]);
          assert.equal(data[j + k], data[pair + k]);
        }
      }
    }
    assert.ok(left <= 105 && right >= 151);
  }
});

it("re-selects a face for a new visitor in the same slot and clears the prior head pose", () => {
  const pool = { array: new Float32Array(20), count: 0, cap: 1 };
  pool.buffer = new THREE.InstancedInterleavedBuffer(pool.array, 20, 1);
  const near = createNearPeople({
    pool, REC: 20, crowdVertex: "", atmosphere: null,
    uniforms: { uCrowdWet: { value: 0 }, uCrowdNight: { value: 0 }, uWindTime: { value: 7 } },
  });
  near.use(mesh, {});
  const cam = new THREE.PerspectiveCamera(120);
  near.choose(cam, 12, 1, 1);
  const shader = { uniforms: {}, vertexShader: "", fragmentShader: "" };
  near.mesh.material.onBeforeCompile(shader);
  const rows = shader.uniforms.uPeople.value.image.data, pose = shader.uniforms.uPoseLife.value.image.data;
  const mult = [1, 1, 1, 1, 2, 2, 2, 2];
  function actor(seed, act) {
    const a = { i: 0, mi: 0, role: 0, gen: 1, active: true, shown: true, x: 0, y: 0, z: -3, scale: 1, seed, act, actT: 0.43 };
    near.adopt({
      _actors: [a], _bodyMult: mult,
      _bodyArr: mult.map(n => Float32Array.from({ length: n * 16 }, (_, i) => (i % 16) % 5 === 0 ? 1 : 0)),
      _body: mult.map(n => ({ instanceColor: { array: new Float32Array(n * 3).fill(0.4) }, instanceMatrix: {} })),
      _trim: mult.map(n => ({ array: new Float32Array(n * 4).fill(0.4) })),
    });
    near.choose(cam, 12, 1, 1);
    assert.equal(rows[12], -1);
    return FACES[Math.round(rows[13])];
  }
  const first = actor(0, 73);
  assert.ok(first.women);
  assert.ok(pose[27] > 0);
  assert.equal(actor(0, 33), first);
  assert.equal(pose[27], 0);
  assert.equal(pose[31], 1);
  assert.ok(actor(0.005, 0).men);
  assert.equal(pose[27] + pose[31], 0);
});
