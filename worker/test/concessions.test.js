import { it } from "vitest";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { cupContact, handPoints, lipPoint, skinHand } from "../../tools/cup-contact.mjs";
import { readPeople } from "../public/js/people-near.js";
import { lifeLip } from "../public/js/people-lips.js";
import * as THREE from "../public/vendor/three.module.js";
import { snackLow } from "../public/js/aisle-snacks.js";
import { filledWrap } from "../public/js/concession-food.js";
import { CrowdLife } from "../public/js/crowd-life.js";
import { approachWindow, pickupRow, pickupWindow, walkRows } from "../public/js/concession-windows.js";

function fixture(kind, seed = 7, yaw = 0.3, grade = 0, variant = 2, dt = 1 / 60) {
  const s = Math.sin(yaw), c = Math.cos(yaw), origin = [0, 0, 0];
  const at = (x, y, z) => [s * z + c * x, y, c * z - s * x];
  const stand = { base: origin, right: [c, 0, -s], fwdOut: [s, 0, c], aisleXs: [0], tiers: 6, L: 20 };
  const model = { tag: kind, opt: { flip: seed % 2 === 1 }, w: 4, d: 2.5, it: { index: 4 }, variant };
  const stairs = kind === "aisle", ground = (x, z) => grade * Math.max(0, Math.min(1, s * x + c * z - 0.68));
  const booth = stairs ? null : pickupWindow(model, at, yaw, ground);
  if (booth) approachWindow(booth, ground, { walk: () => true }, () => true);
  const ambience = { userData: {
    raceDaySites: {}, sampleGroundHeight: ground, raceDayWorld: { concessions: booth ? [booth] : [] },
    crowdStands: stairs ? [stand] : [],
  } };
  const cl = new CrowdLife({ scene: new THREE.Scene(), ambience, THREE, seed, layout: {} });
  cl._camPos.set(0, 2, 0);
  cl._camFwd.set(s, 0, c);
  const tick = () => {
    cl._frame++;
    cl._stepVignettes(dt);
    cl._stepActors(dt);
    cl._stepProps(dt);
  };
  return { cl, model, booth, tick, dt };
}

const norm = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
const xyz = p => [p.x, p.y, p.z];
function palmGap(a, p, side = -1, dx, y, dz) {
  const s = Math.sin(a.yaw), c = Math.cos(a.yaw);
  const f = a.fr.subarray(side > 0 ? 48 : 60);
  if (dx != null) return norm(f.subarray(9), [p.x + c * dx + s * dz, p.y + y, p.z + c * dz - s * dx]);
  // Apply the two rotations written to the hand shader. The centre of
  // the grip meets the middle of the drink. The hand reaching over
  // a tray's lip takes it closer to the top.
  const roll = a.cupWrist[2], bend = a.cupWrist[3];
  const radial = 0.0775 * (0.58 / a.scale + 0.42);
  const x = radial * Math.cos(roll) - 0.090 * Math.sin(bend) * Math.sin(roll);
  const z = -radial * Math.sin(roll) - 0.090 * Math.sin(bend) * Math.cos(roll);
  const point = [0, 1, 2].map(k => f[9 + k] + x * f[k] + (0.049 - 0.090 * Math.cos(bend)) * f[k + 3] + z * f[k + 6]);
  const height = a === a.sale?.staff ? a.sale.tray ? 0.098 : 0.073 + 0.027 * (1 - a.sale.offer) : 0.073;
  return norm(point, [p.x + s * height * Math.sin(p.rx), p.y + height * Math.cos(p.rx), p.z + c * height * Math.sin(p.rx)]);
}
// Compare the actual straw tip or moving edge of the filling in the
// submitted draw buffer against the head, independent of item targeting.
function lipGap(cl, a, p) {
  const f = a.fr, m = cl._propArr[p.kind], o = p.idx * 16;
  const lips = [0, 1, 2].map(k => f[45 + k] + a.lipY * f[39 + k] + a.lipZ * f[42 + k]);
  const { position, aAux, iKit } = cl._propMesh[p.kind].geometry.attributes;
  let gap = Infinity;
  for (let i = 0; i < position.count; ++i) {
    if (aAux.getX(i) !== p.sub || position.getY(i) < (p.sub ? 0.17 : 0.204)) continue;
    const x = position.getX(i), z = position.getZ(i);
    const y = position.getY(i) - aAux.getZ(i) * iKit.getY(p.idx);
    const point = [0, 1, 2].map(k => m[o + 12 + k] + m[o + k] * x + m[o + 4 + k] * y + m[o + 8 + k] * z);
    gap = Math.min(gap, norm(point, lips));
  }
  return gap;
}

const bytes = gunzipSync(readFileSync(new URL("../public/models/people.bin", import.meta.url)));
const people = readPeople(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
it("aims at the lip texture on each detailed head, including head proportions", () => {
  const mouth = {};
  for (let i = 0; i < people.bodies.length; i++) {
    const [x, y, z] = lipPoint(people, i);
    for (const seed of [0.13, 0.46, 0.62, 0.94]) {
      const scale = k => 1 + 0.05 * (seed * k % 1 - 0.5);
      lifeLip(i, seed, mouth);
      assert.ok(Math.hypot(x, y * scale(91.9) - mouth.lipY, z * scale(23.7) - mouth.lipZ) < 0.0001);
    }
  }
});

it("folds the wrap sleeve below the bite and keeps the filling on one draw", () => {
  const food = filledWrap(THREE);
  const { aAux, position, normal } = food.attributes;
  let near = 0, far = 0, hem = 0;
  assert.ok(position.count <= 240 * 3);
  for (let i = 0; i < position.count; ++i) {
    const x = position.getX(i), y = position.getY(i), z = position.getZ(i);
    const retreat = aAux.getZ(i);
    assert.equal(aAux.getX(i), 1);
    assert.equal(aAux.getY(i), 7);
    assert.ok(retreat >= 0 && retreat <= 1);
    assert.ok(Math.hypot(x, z) <= 0.047);
    assert.ok(Math.hypot(normal.getX(i), normal.getY(i), normal.getZ(i)) > 0.99);
    if (y < 0.128) {
      assert.equal(retreat, 0);
      hem++;
    } else if (y > 0.174 && z < -0.015 && retreat > 0.9) near++;
    else if (y > 0.174 && z > 0.020 && retreat < 0.1) far++;
  }
  assert.ok(Math.min(near, far, hem) > 0);
  food.dispose();
});

const handsAt = right => [0, 1].flatMap(level => people.bodies.map((_, i) => handPoints(people, i, right, level)));
const hands = handsAt(true);
function checkFingers(a, item) {
  const axis = [Math.sin(item.ry) * Math.sin(item.rx), Math.cos(item.rx), Math.cos(item.ry) * Math.sin(item.rx)];
  for (const hand of hands) {
    const result = cupContact(hand, {
      forearm: a.fr.subarray(60), fromElbow: 0.29, elbow: a.fin[10], base: xyz(item), axis, wrap: item.sub === 1,
      curl: Math.sin(a.rightHand[2]), roll: a.cupWrist[2], bend: a.cupWrist[3],
    });
    assert.ok(result.vertices > 100);
    assert.ok(result.contact > 0 && result.gap < 0.005, `${hand.body} gap ${result.gap} m`);
    assert.ok(result.thumbGap > -0.0025 && result.thumbGap < 0.007, `${hand.body} thumb gap ${result.thumbGap} m`);
    assert.ok(result.webGap > -0.005, `${hand.body} thumb web inside item by ${-result.webGap} m`);
    assert.ok(result.opposition > 2.2, `${hand.body} thumb-to-fingertip contact arc ${result.opposition}`);
    assert.equal(result.pierced, 0, `${hand.body} fingers inside item by ${-result.gap} m`);
  }
}

const trayHands = hands.concat(handsAt(false));

// Deform the shipped mesh for a tilted bite, a carry and a tray.
// The thumb web must stretch, but no knuckle edges may collapse together.
it("retains the wrist and individual fingertip edges on both hands", () => {
  const unit = { forearm: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], elbow: 1.65, base: [0, 0, 0] };
  for (const hand of trayHands) {
    const { range } = hand;
    const pose = options => {
      const positions = new Map();
      skinHand(hand, { ...unit, ...options }, (x, y, z, p) => positions.set(p.vertex, [x, y, z]));
      return positions;
    };
    const bind = pose({});
    const poses = hand.right
      ? [[-1.133, 0.519], [0.4, 0.72], [-0.98, 0.98]]
      : [[1.22, 0.84]];
    for (const [roll, bend] of poses) {
      const moved = pose({ roll, bend, curl: hand.right ? Math.sin(1.02) : 0.04, palmUp: !hand.right });
      let max = 0, min = Infinity, checked = 0;
      for (let j = range.start; j < range.start + range.count; j += 3) {
        for (let k = 0; k < 3; ++k) {
          const a = people.idx[j + k], b = people.idx[j + (k + 1) % 3];
          if (!bind.has(a) || !bind.has(b)) continue;
          const before = norm(bind.get(a), bind.get(b));
          if (before < 0.002) continue;
          const ratio = norm(moved.get(a), moved.get(b)) / before;
          max = Math.max(max, ratio);
          min = Math.min(min, ratio);
          ++checked;
        }
      }
      assert.ok(checked > (hand.level ? 390 : 500));
      assert.ok(min > 0.06 && max < 3.0, `${hand.body} hand edge length factors ${min}–${max}`);
    }
  }
});

function fingersAt(a, p, hand, visit) {
  const k = hand.right ? 2 : 0;
  skinHand(hand, {
    forearm: a.fr.subarray(hand.right ? 60 : 48), fromElbow: 0.29,
    elbow: a.fin[hand.right ? 10 : 7], base: xyz(p),
    curl: Math.sin((hand.right ? a.rightHand : a.leftHand)[2]),
    roll: a.cupWrist[k], bend: a.cupWrist[k + 1], palmUp: a.cupWrist[4] & (hand.right ? 2 : 1),
  }, visit);
}

function passage(a, b, item) {
  // At the shared grip, check both sets of curled fingertips, including
  // unlike body shapes. Also test the clearance between the two palms.
  const at = actor => {
    const points = [];
    for (const hand of hands) fingersAt(actor, item, hand, (x, y, z) => {
      if (x * x + z * z < 0.095 ** 2) points.push([x, y, z]);
    });
    return points;
  };
  const server = at(a), buyer = at(b);
  let min = Infinity;
  for (const p of server) for (const q of buyer) {
    if (Math.abs(p[1] - q[1]) > 0.01) continue;
    min = Math.min(min, (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2);
  }
  assert.ok(min > 0.004 ** 2, `hands separated by ${Math.sqrt(min)} m`);
}

// Both the steel ledge of the raised galley and the wooden counter
// are solids. The ledge starts 55 mm closer to the customer.
function checkShelf(a, counter, brace = false) {
  const c = Math.cos(counter.yaw), s = Math.sin(counter.yaw);
  const [x, y, z] = counter.staff;
  for (const hand of trayHands) {
    let min = Infinity, touch = 0;
    fingersAt(a, { x, y, z }, hand, (dx, dy, dz) => {
      const h = dy + y - counter.shelf[1], depth = s * dx + c * dz;
      if (counter.truck) {
        min = Math.min(min, Math.max(h, -h - 0.04, Math.abs(depth - 0.40) - 0.19),
          Math.max(h, -h - 0.72, Math.abs(depth - 0.22) - 0.015));
      } else {
        min = Math.min(min, Math.max(h, -h - 0.05, Math.abs(depth - 0.495) - 0.26),
          Math.max(h + 0.055, -h - 1.025, Math.abs(depth - 0.425) - 0.15));
        if (depth > 0.25 && depth < 0.74 && Math.abs(h) < 0.005) ++touch;
      }
    });
    assert.ok(min > -0.005, `${hand.body} inside counter by ${-min} m`);
    if (brace && !hand.right) assert.ok(touch, `${hand.body} hand off worktop by ${min} m`);
  }
}

function trayDistance(x, y, z) {
  const X = Math.abs(x), Z = Math.abs(z);
  return Math.min(
    Math.max(X - 0.212, Math.abs(y) - 0.012, Z - 0.133),
    Math.max(X - 0.212, Math.abs(y - 0.022) - 0.0205, Math.abs(Z - 0.127) - 0.0075),
    Math.max(Math.abs(X - 0.188) - 0.018, Math.abs(y - 0.025) - 0.026, Z - 0.125));
}

// A hand can be exactly on the underside while the back corner of the
// tray intersects the shirt. Extend the hand checks up the arms, using
// the nominal shirt and sleeve vertices and all four shipped weights.
function sleeves() {
  const points = [];
  for (const hand of hands) {
    const base = people.bodies.indexOf(hand.body) * (people.frames.length / people.bodies.length);
    const { start, count } = hand.range;
    for (const v of new Set(people.idx.subarray(start, start + count))) {
      const j = 4 * v, arm = people.ex[j + 1] / 80;
      if (people.ex[j] || arm > 1.55) continue;
      const p = [0, 1, 2].map(k => people.pos[j + k] * 2 / 32767);
      if (p[1] < 0.85) continue;
      const joints = [];
      let sum = 0;
      for (let k = j; k < j + 4; k++) {
        const b = people.bone[k], w = people.wt[k];
        if (w < 2 || b === 0 || b === 2 || b > 6) continue;
        const m = people.frames, bind = base + 12 * b;
        const local = [bind, bind + 4, bind + 8].map(i => m[i] * p[0] + m[i + 1] * p[1] + m[i + 2] * p[2] + m[i + 3]);
        const t = b === 4 || b === 6 ? Math.max(0, (arm - 1.27) / 0.86) : 0;
        joints.push({ b, w, local, roll: t * t * (3 - 2 * t) });
        sum += w;
      }
      if (sum > 250) points.push({ body: hand.body, joints, sum });
    }
  }
  return points;
}

function sleeveClearance(points, a, tray, distance = trayDistance) {
  const c = Math.cos(tray.ry), s = Math.sin(tray.ry), frames = [];
  frames[1] = a.fr.subarray(24, 36);
  // The rendered hand frame is at the wrist. Work back to the elbow,
  // then undo the elbow bend to recover the upper arm and shoulder.
  for (const b of [4, 6]) {
    const i = b === 4 ? 48 : 60, bend = a.fin[b === 4 ? 7 : 10];
    const fore = frames[b] = a.fr.slice(i, i + 12);
    const upper = frames[b - 1] = fore.slice();
    for (let k = 0; k < 3; k++) {
      fore[k + 9] += 0.29 * fore[k + 3];
      upper[k + 3] = Math.cos(bend) * fore[k + 3] + Math.sin(bend) * fore[k + 6];
      upper[k + 6] = Math.cos(bend) * fore[k + 6] - Math.sin(bend) * fore[k + 3];
      upper[k + 9] = fore[k + 9] + 0.28 * upper[k + 3];
    }
  }
  let min = Infinity, body;
  for (const pt of points) {
    let u = -tray.x, y = -tray.y, v = -tray.z;
    for (const { b, local: [x, h, z], w, roll } of pt.joints) {
      const m = frames[b], r = roll * a.cupWrist[b === 4 ? 0 : 2];
      const dx = x * Math.cos(r) + z * Math.sin(r), dz = z * Math.cos(r) - x * Math.sin(r);
      u += w / pt.sum * (m[9] + m[0] * dx + m[3] * h + m[6] * dz);
      y += w / pt.sum * (m[10] + m[1] * dx + m[4] * h + m[7] * dz);
      v += w / pt.sum * (m[11] + m[2] * dx + m[5] * h + m[8] * dz);
    }
    const gap = distance(u * c - v * s, y, u * s + v * c);
    if (gap < min) { min = gap; body = pt.body; }
  }
  assert.ok(min > 0.003, `${body} sleeve clearance ${min} m`);
}

function checkTray(a, tray, both = false) {
  const s = Math.sin(tray.ry), c = Math.cos(tray.ry);
  let left = Infinity, right = -Infinity;
  for (const hand of trayHands) {
    let stock = Infinity, board = Infinity;
    fingersAt(a, tray, hand, (u, y, w, p) => {
      const x = u * c - w * s, z = u * s + w * c;
      if (both && p.cuff > 0.2) {
        if (hand.right) right = Math.max(right, x);
        else left = Math.min(left, x);
      }
      const cups = Math.min(Math.hypot(x - 0.008, z - 0.026), Math.hypot(x - 0.108, z + 0.060), Math.hypot(x - 0.108, z - 0.061));
      const radius = y >= 0.128 ? 0.042 : 0.033 + 0.007 * Math.max(0, (y - 0.012) / 0.116);
      stock = Math.min(stock, Math.max(cups - radius, y - 0.138, 0.012 - y));
      board = Math.min(board, trayDistance(x, y, z));
    });
    assert.ok(stock >= -0.003, `${hand.body} fingers inside spare drink by ${-stock} m`);
    if (!hand.right || both) assert.ok(board < (hand.right ? 0.005 : 0.004), `${hand.body} palm below tray by ${board} m`);
    assert.ok(board > (hand.right ? -0.005 : -0.004), `${hand.body} fingers inside tray by ${-board} m`);
  }
  if (both) assert.ok(left - right > 0.008, `gap between supporting palms ${left - right} m`);
}

it("keeps the tray clear of both shirts and the receiving hand as the server leans over", () => {
  const points = sleeves();
  assert.ok(points.length > 1000);
  for (const [kind, seed] of [["food_truck", 146], ["aisle", 1]]) {
    const { cl, tick } = fixture(kind, seed, 1.237 * seed, 0.127 * Math.sin(seed * 0.743), 2, 1 / 60);
    assert.ok(cl.triggerVignette("vendor", new THREE.Vector3()));
    const v = cl._vigs.find(v => v.active);
    const { staff, buyer, tray } = v.sale;
    let checked = 0;
    for (let i = 0; i < 1200 && v.phase < 2; i++) {
      tick();
      if (v.phase !== 1) continue;
      if (i % 12 === 0) {
        sleeveClearance(points, staff, tray);
        sleeveClearance(points, buyer, tray);
      }
      // A fingertip can catch the rim for just two frames on approach.
      const t = (v.t - v.sale.wait) * v.sale.pace;
      if (t < 0.9 || t > 1.95) continue;
      const c = Math.cos(tray.ry), s = Math.sin(tray.ry);
      for (const hand of hands) {
        let gap = Infinity;
        fingersAt(buyer, tray, hand, (u, y, w) => {
          gap = Math.min(gap, trayDistance(u * c - w * s, y, u * s + w * c));
        });
        assert.ok(gap > 0.001, `${hand.body} receiver to tray clearance ${gap} m`);
      }
      checked++;
    }
    assert.ok(checked > 50);
    cl.dispose();
  }
});

it("keeps the service steps off the paths of walkers, leaving every second aisle open", () => {
  for (const tiers of [6, 8, 9, 10, 12, 14, 16]) for (const main of [false, true]) {
    if (main && tiers < 8) continue;
    for (const from of [1, 2]) for (const short of [0, 1, 2]) {
      const first = walkRows(tiers, 0, main, 0, from, short);
      const last = walkRows(tiers, 0, main, main ? 2 : 1, from, short);
      for (const [low, high] of [first, last, walkRows(tiers, 0, main, 1, from, short)]) {
        assert.ok(low > 0 && low < high);
        assert.ok(high <= pickupRow(tiers, 0));
      }
      if (main) assert.ok(first[1] + 1 < last[0]);
      assert.equal(pickupRow(tiers, 1), -1);
      assert.equal(walkRows(tiers, 1, main, 1, from, 0)[1], tiers - 1);
    }
  }
});

// The standing rails run from post to post in standStairs. Bring the
// sloped line into tray coordinates before testing the board and lips.
function railClearance(tray, st, aisle) {
  const s = Math.sin(tray.ry), c = Math.cos(tray.ry);
  const x = tray.x - st.ox, z = tray.z - st.oz;
  const along = x * st.fx + z * st.fz, end = (st.tiers - 1) * st.stepD;
  let gap = Infinity;
  for (let t = Math.max(0, along - 0.33); t < Math.min(end, along + 0.33); t += 0.015) {
    const y = st.oy + (t / st.stepD + 1) * st.stepH + 0.93 - tray.y;
    for (const side of [-0.55, 0.55]) {
      const dx = (aisle + side) * st.rx + t * st.fx - x;
      const dz = (aisle + side) * st.rz + t * st.fz - z;
      gap = Math.min(gap, Math.hypot(
        Math.max(0, Math.abs(dx * c - dz * s) - 0.212),
        Math.max(0, Math.abs(y - 0.018) - 0.033),
        Math.max(0, Math.abs(dx * s + dz * c) - 0.133)) - 0.038);
    }
  }
  return gap;
}

// Use the actual foot and hand solvers, including opposite window orientations,
// short people on a grade, and both the tall cup and the paper-wrapped snack.
it.each([
  ["aisle", 4, -0.6, 0, 0, 0], ["aisle", 2, 1.2, 0, 0, 1],
  ["booth", 5, 2.7, -0.10, 3, 1], ["booth", 7, 0, 0.10, 2, 0],
  ["food_truck", 4, 1.06, -0.11, 2, 0], ["food_truck", 3, -2.9, 0.1, 2, 1],
])("passes one item from the %s stock into both hands and on to the mouth (seed %i)", (kind, seed, yaw, grade, variant, shape) => {
  const { cl, tick, dt, booth } = fixture(kind, seed, yaw, grade, variant, seed % 2 ? 1 / 30 : 1 / 60);
  assert.ok(cl.triggerVignette("vendor", new THREE.Vector3()));
  const v = cl._vigs.find(v => v.active), sale = v.sale;
  const { staff: a, buyer: b, item: p, tray } = sale;
  lifeLip(seed % people.bodies.length, b.seed, b);
  const matrix = cl._propArr[p.kind], offset = p.idx * 16;
  let seen = 0, held = 0, shared = 0, contacts = 0, transfers = 0, speed = 0, rate = 0;
  let previous = null, owner = p.owner, arms = null;
  assert.equal(p.sub, shape);
  for (let n = 0; n < 40 / dt && v.active; ++n) {
    tick();
    assert.equal(sale.item, p);
    assert.equal(p.active, true);
    assert.ok(norm(xyz(p), matrix.subarray(offset + 12)) < 0.0001);
    assert.ok(Math.abs(matrix[offset + 5] - Math.cos(p.rx)) < 0.0001);
    if (v.phase === 0) {
      if (tray) {
        assert.equal(a.cupWrist[4], 3);
        assert.ok(norm(a.fr.subarray(69), xyz(tray)) < 0.20);
        assert.ok(Math.abs(p.y - tray.y - 0.012) < 0.001);
      } else assert.ok(norm(xyz(p), booth.shelf) < 0.001);
      seen += dt;
    }
    if (tray) {
      const dx = (a.fr[57] - tray.x) * Math.cos(tray.ry) - (a.fr[59] - tray.z) * Math.sin(tray.ry);
      assert.ok(dx > -0.070 && dx < 0.104);
      assert.ok(palmGap(a, tray, 1, dx, -0.070 * a.scale - 0.049 * a.fr[52], -0.102) < 0.01);
      assert.equal(a.cupWrist[4] & 1, 1);
      if (!booth) assert.ok(railClearance(tray, cl._stands[v.stand], v.lx) > 0.005);
      if (v.phase === 1 ? n % 4 === 0 : n % 50 === 0) checkTray(a, tray, v.phase === 0 || v.phase === 1 && sale.staffUp <= 0);
    }
    if (booth && n % 8 === 0) {
      if (!tray) checkShelf(a, booth, true);
      checkShelf(b, booth);
    }
    if (p.owner !== owner) {
      assert.equal(owner, a.i);
      assert.equal(p.owner, b.i);
      assert.equal(a.propR, -1);
      assert.equal(b.propR, p.gi);
      assert.equal(sale.close, 1);
      passage(a, b, p);
      checkFingers(a, p);
      checkFingers(b, p);
      owner = p.owner;
      ++transfers;
    }
    if (sale.pull === 1 && !sale.release) {
      assert.ok(palmGap(a, p) < 0.012);
      held += dt;
      if (sale.meet === 1) {
        assert.ok(palmGap(b, p) < 0.012);
        assert.ok(norm(a.fr.subarray(69), b.fr.subarray(69)) > 0.085);
        shared += dt;
      }
    }
    if (sale.take === 1) {
      assert.ok(palmGap(b, p) < 0.012);
      if (b.sip === 1) {
        assert.ok(lipGap(cl, b, p) < 0.001, `lip gap ${lipGap(cl, b, p)}`);
        if (!contacts) checkFingers(b, p);
        contacts += dt;
      }
    }
    if (previous && v.phase === 1) speed = Math.max(speed, norm(previous, xyz(p)) / dt);
    if (arms && sale.ready && v.phase === 1) {
      for (let i = 5; i < 11; ++i) rate = Math.max(rate, Math.abs(arms[i] - a.fin[i]) / dt);
    }
    previous = xyz(p);
    arms = a.fin.slice();
  }
  assert.equal(v.active, false);
  assert.equal(transfers, 1);
  assert.ok(shape ? p.bite >= 0.008 : p.bite === 0);
  assert.ok(seen > 1 && held > 1.25 && shared > 0.2 && contacts > 0.21);
  assert.ok(speed < 1.9 && rate < 12, `prop ${speed} m/s, shoulder ${rate} rad/s`);
  cl.dispose();
});

// The customer can stand still before either actor reaches. Sample arms
// at normal cadence, including the frame in which the sale releases them
// back to the walking or standing idle pose.
it.each([["booth", 133], ["booth", 81], ["food_truck", 65], ["food_truck", 82], ["food_truck", 86], ["aisle", 79]])(
  "rests before and after serving at the %s without a snap through the ledge (seed %i)", (kind, seed) => {
    const { cl, tick, dt, booth } = fixture(kind, seed, seed * 1.237, Math.sin(seed * 0.743) * 0.127);
    assert.ok(cl.triggerVignette("vendor", new THREE.Vector3()));
    const v = cl._vigs.find(v => v.active), sale = v.sale;
    const { staff: a, buyer: b, item, tray } = sale;
    const pose = r => [r.fin[8], r.fin[9], r.fin[10], r.fin[19], r.cupWrist[2], r.cupWrist[3]];
    const hanging = r => {
      assert.ok(r.fr[70] < r.y + 0.91 * r.scale);
      assert.ok(r.fin[10] < 0.46);
    };
    let before = 0, after = 0, held = 0, prior = null;
    for (let n = 0; n < 1100 && v.active; n++) {
      tick();
      if (!v.phase) continue;
      const t = v.phase === 1 ? (v.t - sale.wait) * sale.pace : 4;
      const now = [...pose(a), ...(booth ? pose(b) : [])];
      if (prior) for (let i = 0; i < now.length; i++) {
        const rate = Math.abs(now[i] - prior[i]) / dt;
        assert.ok(rate < 12, `arm or wrist ${i} moves at ${rate} rad/s`);
      }
      prior = now;
      if (booth && t < 0.4) hanging(b);
      if (t < -0.68 || t >= 3.54) {
        if (t < 0) ++before;
        else ++after;
        if (tray) {
          assert.equal(a.cupWrist[4], 3);
          if (n % 6 === 0) checkTray(a, tray, true);
        } else hanging(a);
      }
      // Check the approach as well as the completed grip. A fingertip
      // can cross the cup and come back out as the hand closes.
      const approaching = !tray && t > -0.30 && t < 0.50 ? a
        : booth?.truck && t > 1.25 && t < 1.98 ? b : null;
      if (approaching && n % 2 === 0) for (const hand of hands) {
        const { gap } = cupContact(hand, {
          forearm: approaching.fr.subarray(60), fromElbow: 0.29, elbow: approaching.fin[10],
          base: xyz(item), axis: [0, 1, 0], wrap: item.sub === 1, curl: Math.sin(approaching.rightHand[2]),
          roll: approaching.cupWrist[2], bend: approaching.cupWrist[3],
        });
        assert.ok(gap > -0.007, `${hand.body} through item by ${-gap} m at ${t} s`);
      }
      if (sale.meet === 1 && !sale.release) {
        assert.ok(a.fin[10] > 0.25 && b.fin[10] > 0.40);
        assert.ok(palmGap(a, item) < 0.005 && palmGap(b, item) < 0.005);
        ++held;
      }
      if (booth && n % 3 === 0) {
        checkShelf(b, booth);
        if (!tray) checkShelf(a, booth, true);
      }
      if (v.phase === 2 && v.t > 1.05) break;
    }
    assert.ok(before && after > 40 && held > 10);
    cl.dispose();
  });

it("keeps merchandise, blocked approaches and damaged counters out of food sales", () => {
  const { cl, booth, model } = fixture("food_truck", 7);
  model.broken = true;
  assert.equal(cl.triggerVignette("vendor", new THREE.Vector3()), false);
  model.broken = false;
  model.moved = true;
  assert.equal(cl.triggerVignette("vendor", new THREE.Vector3()), false);
  assert.equal(approachWindow(booth, () => 0, { walk: () => false }, () => true), false);
  assert.equal(approachWindow(booth, () => 0, { walk: () => true }, () => false), false);
  assert.equal(pickupWindow({ tag: "booth", variant: 1, opt: {} }), null);
  cl.dispose();
});

// An interruption drops the order, but the server may still have a tray.
// Include the tick when the handoff loses its arm and wrist targets.
it.each([["aisle", 24], ["food_truck", 60], ["booth", 120]])(
  "withdraws both hands from an interrupted %s order at %i Hz", (kind, hz) => {
    const { cl, tick, dt, booth } = fixture(kind, 7, 0.3, 0, 2, 1 / hz);
    assert.ok(cl.triggerVignette("vendor", new THREE.Vector3()));
    const v = cl._vigs.find(v => v.active), sale = v.sale;
    const { staff, buyer, item, tray } = sale;
    for (let i = 0; i < 20 * hz && (!v.phase || (v.t - sale.wait) * sale.pace < 2.15); i++) tick();
    assert.ok(v.phase === 1 && sale.close === 1 && !sale.release);
    const wrists = () => [staff, buyer].flatMap(a => [a.fr.slice(57, 60), a.fr.slice(69, 72)]);
    let arms = wrists(), board = tray && xyz(tray);
    cl._scare(buyer, buyer.x - 1, buyer.y, buyer.z, 1);
    for (let n = 0; n < hz; n++) {
      tick();
      const now = wrists();
      // The buyer runs for cover after the initial withdrawal.
      for (let i = 0; i < (n ? 2 : 4); i++) {
        const speed = norm(now[i], arms[i]) / dt;
        assert.ok(speed < 7, `wrist ${i} at ${n} moved at ${speed} m/s`);
      }
      if (tray) {
        assert.equal(tray.owner, staff.i);
        assert.ok(norm(xyz(tray), board) / dt < 2.5);
        if (n % 4 === 0) checkTray(staff, tray, n * dt > .8);
        board = xyz(tray);
      } else if (n % 4 === 0) checkShelf(staff, booth, true);
      arms = now;
    }
    assert.ok(!v.active && !staff.sale && !buyer.sale && buyer.panicStage);
    assert.equal(item.owner, -1);
    cl.dispose();
  });

// Check the buyer as well as the server. The ordinary duck leans into
// the counter just as the reaching arm crosses the edge on its way down.
it.each(["booth", "food_truck"])("pulls the buyer clear of the %s ledge on an alarm", kind => {
  const seed = 7;
  const { cl, tick, dt, booth } = fixture(kind, seed, seed * 1.237, Math.sin(seed * 0.743) * 0.127);
  cl.externalRescue = true;
  assert.ok(cl.triggerVignette("vendor", new THREE.Vector3()));
  const v = cl._vigs.find(v => v.active), sale = v.sale, { buyer } = sale;
  for (let n = 0; n < 900 && (!v.phase || (v.t - sale.wait) * sale.pace < 2.15); n++) tick();
  assert.ok(v.phase === 1 && sale.close === 1 && !sale.release);
  const start = xyz(buyer);
  const points = booth.truck && sleeves();
  const edge = { x: booth.staff[0], y: booth.shelf[1], z: booth.staff[2], ry: booth.yaw };
  const steel = (_, y, z) => Math.max(y, -y - .04, Math.abs(z - .40) - .19);
  if (booth.truck) cl.notify("fire", { id: 3, pos: new THREE.Vector3(buyer.x, buyer.y, buyer.z), radius: 2 });
  else cl._scare(buyer, buyer.x - 1, buyer.y, buyer.z, 1);
  for (let n = 0; n < 54; n++) {
    if (booth.truck) { cl._stepFires(dt); cl._keepBack(); }
    tick();
    checkShelf(buyer, booth);
    if (points && n < 12) sleeveClearance(points, buyer, edge, steel);
  }
  assert.ok(!v.active && buyer.panicStage && norm(xyz(buyer), start) > .20);
  cl.dispose();
});

it.each([0.75, 2.15])("keeps the tray supported when fire interrupts the galley order at %f seconds", t => {
  const { cl, tick, dt, booth } = fixture("food_truck", 7);
  cl.externalRescue = true;
  assert.ok(cl.triggerVignette("vendor", new THREE.Vector3()));
  const v = cl._vigs.find(v => v.active), sale = v.sale;
  const { staff, buyer, tray } = sale;
  for (let n = 0; n < 900 && (!v.phase || (v.t - sale.wait) * sale.pace < t); n++) tick();
  assert.equal(v.phase, 1);
  cl.notify("fire", { id: 3, pos: new THREE.Vector3(buyer.x, buyer.y, buyer.z), radius: 2 });
  const points = sleeves();
  let board = xyz(tray);
  for (let n = 0; n < 60; n++) {
    cl._stepFires(dt); cl._keepBack(); tick();
    assert.equal(tray.owner, staff.i);
    assert.ok(norm(board, xyz(tray)) / dt < 6);
    checkTray(staff, tray, n * dt > .8);
    checkShelf(staff, booth);
    if (n % 4 === 0) sleeveClearance(points, staff, tray);
    board = xyz(tray);
  }
  assert.ok(!v.active && staff.react && buyer.panicStage);
  cl.dispose();
});

it.each([0.50, 1.48, 2.76])("releases the tray and stock from the last hand pose when startled at %f seconds", t => {
  const { cl, tick } = fixture("food_truck");
  assert.ok(cl.triggerVignette("vendor", new THREE.Vector3()));
  const v = cl._vigs.find(v => v.active), sale = v.sale;
  const { staff: a, buyer: b, item, tray } = sale;
  for (let n = 0; n < 900 && (!v.phase || v.t < sale.wait + t / sale.pace); ++n) tick();
  assert.equal(v.phase, 1);
  const before = xyz(item);
  cl._scare(a, a.x - 1, a.y, a.z, 1);
  tick(); tick();
  assert.ok(a.panicStage && !a.sale && !b.sale && !v.active);
  assert.equal(item.owner, -1);
  assert.equal(tray.owner, -1);
  assert.ok(norm(before, xyz(item)) < 0.05);
  cl.dispose();
});

it.each([0, 1, 2])("brings the server down with a moving truck during, just after or long after the pass (stage %i)", stage => {
  const { cl, tick, model } = fixture("food_truck", 4);
  assert.ok(cl.triggerVignette("vendor", new THREE.Vector3()));
  const v = cl._vigs.find(v => v.active);
  const { staff, item, tray } = v.sale;
  for (let n = 0; n < 1600 && v.active && (stage === 2 || v.phase < stage + 1 || v.t < 0.8); ++n) tick();
  assert.equal(v.active, stage < 2);
  const deck = staff.y;
  assert.ok(deck > 0.55);
  model.moved = true;
  tick();
  assert.ok(staff.panicStage && !staff.sale && !v.active);
  assert.ok(Number.isNaN(staff.deck));
  assert.ok(Math.abs(staff.y + staff.lift - deck) < 0.01);
  assert.ok(tray.owner < 0);
  if (!stage) assert.equal(item.owner, -1);
  let height = deck;
  for (let n = 0; n < 40; ++n) {
    tick();
    assert.ok(staff.y + staff.lift <= height + 0.001);
    height = staff.y + staff.lift;
  }
  assert.ok(Math.abs(height) < 0.001 && tray.y < 0.23);
  cl.dispose();
});

it("ducks in a raised galley when fire interrupts service and releases abandoned stock when a booth breaks", () => {
  for (const kind of ["food_truck", "booth"]) {
    const { cl, tick, model, dt } = fixture(kind);
    cl.externalRescue = true;
    assert.ok(cl.triggerVignette("vendor", new THREE.Vector3()));
    const v = cl._vigs.find(v => v.active);
    const { staff, buyer, item, counter } = v.sale;
    for (let n = 0; n < 400 && !v.phase; ++n) tick();
    cl.notify("fire", { id: 3, pos: new THREE.Vector3(buyer.x, buyer.y, buyer.z), radius: 2 });
    for (let n = 0; n < 20; ++n) { cl._stepFires(dt); cl._keepBack(); tick(); }
    assert.ok(!staff.sale && !v.active && buyer.panicStage);
    if (counter.truck) {
      assert.ok(staff.react && staff.deck > 0.55 && !staff.moving);
      assert.ok(Math.abs(staff.y - staff.deck) < 0.001);
    } else {
      assert.ok(staff.panicStage);
      assert.ok(norm(xyz(item), counter.shelf) < 0.001);
      model.broken = true;
      for (let n = 0; n < 45; ++n) tick();
      assert.ok(item.y < 0.25);
    }
    cl.dispose();
  }
});

it("spills toward the other fan's shirt and leaves the cup on its rim on the tread", () => {
  const { cl, tick } = fixture("aisle", 4, -2.9);
  assert.ok(cl.triggerVignette("spill", new THREE.Vector3()));
  const v = cl._vigs.find(v => v.active), b = cl._actors[v.a[1]], cup = cl._props[v.p[0]];
  let splash = Infinity, airborne = 0;
  for (let i = 0; i < 480; ++i) {
    tick();
    const drops = cl._props[v.p[1]];
    if (drops?.active && drops.sim === 4) {
      const chest = [0, 1, 2].map(k => b.fr[33 + k] + 0.26 * b.fr[27 + k] + 0.125 * b.fr[30 + k]);
      splash = Math.min(splash, norm(chest, xyz(drops)));
    }
    if (cup.sim === 2) {
      const up = Math.cos(cup.rx), side = Math.abs(Math.sin(cup.rx));
      const low = Math.min(-0.033 * side, 0.136 * up - 0.044 * side, 0.205 * up - 0.004 * side);
      assert.ok(cup.y + low > cup.floorY - 0.001);
      ++airborne;
    }
  }
  assert.ok(splash < 0.05 && airborne > 30);
  assert.equal(cup.sim, 3);
  assert.ok(Math.abs(cup.y - cup.floorY - 0.044) < 0.002);
  cl.dispose();
});

it("takes one snack order down the stairs, then loses only the loose parts", () => {
  for (const [name, pieces] of [["hotdog", 1], ["popcorn", 4], ["soda", 5]]) {
    for (const hz of [24, 36, 60, 120]) {
      const { cl, tick } = fixture("aisle", 17 + hz, hz === 24 ? -2.9 : .88, 0, 2, 1 / hz);
      cl._stands[0].emptySeats = [{ x: 1.1, row: 3 }];
      assert.ok(cl.triggerVignette(name, new THREE.Vector3()));
      const v = cl._vigs.find(v => v.active), a = cl._actors[v.a[0]];
      const held = cl._props[v.p[0]], loose = Array.from(v.p.slice(1, v.np), gi => cl._props[gi]);
      assert.equal(loose.length, pieces);
      const start = xyz(a), at = new Set();
      let separated = false, checked = false, grip = 0, landed = 0;
      for (let i = 0; i < hz * 10; ++i) {
        tick();
        if (held.owner !== a.i || !a.active) break;
        if (!held.placed) continue;
        grip = Math.max(grip, palmGap(a, held));
        if (!checked && v.phase === 1 && held.rx > .45 && hz === 60) {
          checkFingers(a, held);
          checked = true;
        }
        for (const p of loose) {
          if (!p.active) continue;
          if (p.owner === a.i) {
            assert.ok(!separated);
            assert.equal(p.link, held.gi);
            assert.ok(norm(xyz(p), xyz(held)) < .235);
            continue;
          }
          if (!separated) {
            assert.ok(a.moving);
            assert.ok(norm(xyz(a), start) > .8);
            assert.ok(norm(xyz(p), xyz(held)) < .32);
            separated = true;
          }
          if (p.sim === 3 || p.still > 0) {
            assert.ok(p.y + snackLow(p.sub, p.rx) >= p.floorY - .0001);
            if (p.sim === 3) {
              at.add(p.gi);
              landed = Math.max(landed, Math.abs(p.y + snackLow(p.sub, p.rx) - p.floorY));
            }
          }
        }
      }
      assert.ok(separated, name);
      if (hz === 60) assert.ok(checked);
      assert.ok(grip < .005, `${name} at ${hz} Hz palm missed by ${grip} m`);
      assert.equal(at.size, name === "soda" ? 3 : pieces);
      assert.ok(landed < .0001);
      assert.equal(held.owner, a.i);
      assert.ok(cl._vCooldown[v.type] > 150);
      const st = cl._stands[0];
      assert.ok(Math.abs(a.x * st.rx + a.z * st.rz - 1.1) < .01);
      cl.reset();
      assert.ok(cl._props.every(p => !p.active));
      cl.dispose();
    }
  }
});

// Sample the soles actually drawn by the instanced shoe, including
// its rotation about the ankle. A ramp would hide missed half treads.
it.each([24, 60, 120])("lands on full and half treads in either direction at %i Hz", hz => {
  for (const up of [false, true]) {
    const { cl, tick } = fixture("aisle", 77, .345, 0, 2, 1 / hz);
    const st = cl._stands[0], height = row => (row + 1) * .49;
    const from = up ? 0 : 5, to = up ? 5 : 0;
    const start = from * 1.06 + .34, end = to * 1.06 + .34;
    const id = cl.castClaim("GUEST", st.fx * start, height(from), st.fz * start,
      .345 + (up ? 0 : Math.PI), { seed: 77, scale: 1 });
    const a = cl._castOf(id);
    a.stand = 0;
    a.deck = NaN;
    cl.castWalk(id, st.fx * end, st.fz * end, .9);
    a.ty = height(to);
    const mesh = cl._body[7], { position, aAux } = mesh.geometry.attributes;
    const sole = [];
    for (let j = 0; j < position.count; j++) {
      if (aAux.getX(j) < .5) continue;
      const p = new THREE.Vector3().fromBufferAttribute(position, j);
      p.y += .36;
      if (!sole.some(v => v.equals(p))) sole.push(p);
    }
    assert.ok(sole.length > 3);
    const shin = new THREE.Matrix4(), ankle = new THREE.Quaternion(), pt = new THREE.Vector3();
    let sink = 0, lift = 0, frames = 0;
    const touched = new Set();
    while (a.moving && frames < 12 * hz) {
      tick();
      frames++;
      let lowest = Infinity;
      for (let side = 0; side < 2; side++) {
        const index = a.mi * 2 + side;
        mesh.getMatrixAt(index, shin);
        ankle.fromArray(cl._ankle.array, index * 4);
        for (const v of sole) {
          pt.copy(v).applyQuaternion(ankle);
          pt.y -= .36;
          pt.applyMatrix4(shin);
          const z = pt.x * st.fx + pt.z * st.fz;
          const row = Math.max(0, Math.min(5, Math.floor(z / 1.06)));
          const half = row < 5 && z >= (row + 1) * 1.06 - (row ? .34 : .30);
          const gap = pt.y - height(row) - (half ? .298 : 0);
          lowest = Math.min(lowest, gap);
          if (Math.abs(gap) < .005) touched.add(2 * row + Number(half));
        }
      }
      sink = Math.max(sink, -lowest);
      lift = Math.max(lift, lowest);
    }
    assert.ok(!a.moving && frames > 5 * hz);
    assert.equal(touched.size, 11);
    assert.ok(sink < .001 && lift < .020, `uphill=${up} sink=${sink} lift=${lift}`);
    assert.equal(a.tread.miss, 0);
  }
});

it("keeps snack mishaps out of alarms, catches and emergency scenes", () => {
  const { cl, tick } = fixture("aisle");
  for (const name of ["hotdog", "popcorn", "soda", "spill"]) {
    cl._quiet.on = true;
    assert.ok(!cl.triggerVignette(name));
    cl._quiet.on = false; cl._inc.on = true;
    assert.ok(!cl.triggerVignette(name));
    cl._inc.on = false;
  }
  assert.ok(cl.triggerVignette("popcorn"));
  for (let i = 0; i < 35; i++) tick();
  const v = cl._vigs.find(v => v.active);
  cl._cautionCtx = true;
  cl._applySubdued();
  assert.ok(!v.active && !cl.triggerVignette("hotdog"));
  assert.ok(cl._props.every(p => !p.active || p.owner >= 0));
  cl.dispose();
});
