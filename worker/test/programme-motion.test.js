import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import * as THREE from "../public/vendor/three.module.js";
import { CrowdLife } from "../public/js/crowd-life.js";
import { readPeople } from "../public/js/people-near.js";

const V = THREE.Vector3;
const joint = (a, j) => new V().fromArray(a.fr, j + 9);
const at = m => new V().setFromMatrixPosition(m);

function autograph(seed, grade = 0, hz = 60) {
  const yaw = .52 * (seed % 13), c = Math.cos(yaw), s = Math.sin(yaw);
  const layout = { sampleGroundHeight: (x, z) => grade * (x * c - z * s), worldColliders: [] };
  const fanZones = [{ pos: [0, 0, 0], right: [c, 0, -s], fwdOut: [-s, 0, -c] }];
  const ambience = { userData: { layout, sampleGroundHeight: layout.sampleGroundHeight, raceDaySites: { fanZones } } };
  const cl = new CrowdLife({ THREE, scene: new THREE.Scene(), ambience, layout, seed });
  cl.externalRescue = cl.externalCamps = true;
  cl._dirTimer = cl._pitCd = cl._figWait = 1e7;
  const ctx = { carPos: new V(400, 0, 400), carSpeed: 0, rivals: null, flagMode: 0, caution: false, paused: false,
    camPos: new V(5 * s, 1, 5 * c), camFwd: new V(-s, 0, -c) };
  expect(cl.triggerVignette("autograph", new V())).toBe(true);
  const v = cl._vigs.find(v => v.active), book = cl._props[v.f[1]];
  const driver = cl._actors[v.a[0]], kid = cl._actors[v.a[1]], pen = cl._props[driver.propR];
  const matrix = p => new THREE.Matrix4().fromArray(cl._propArr[p.kind], 16 * p.idx);
  const ink = () => cl._propKit[book.kind].array[4 * book.idx + 1];
  const tick = (n = 1) => { for (let i = 0; i < n; ++i) cl.update(1 / hz, ctx); };
  return { cl, v, book, pen, driver, kid, matrix, ink, tick, ctx };
}

// The skin rotates 49 mm behind the rig hand. Measure the pad in the
// rendered frame, including the signed wrist bend, on both sides.
function support(a, left, inverse, close) {
  const j = left ? 48 : 60, k = left ? 0 : 2, w = a.cupWrist;
  const frame = new THREE.Matrix4().makeBasis(...[0, 3, 6].map(i => new V().fromArray(a.fr, j + i)));
  frame.setPosition(joint(a, j));
  frame.multiply(new THREE.Matrix4().makeTranslation(0, .049, 0));
  frame.multiply(new THREE.Matrix4().makeRotationY(w[k]));
  frame.multiply(new THREE.Matrix4().makeRotationZ(w[k + 1]));
  const pad = !close ? .027 : left ? .060 : .0605;
  return new V(left ? -pad : pad, -.049, 0).applyMatrix4(frame).applyMatrix4(inverse);
}

describe("Signing a race programme", () => {
  it.each([20, 24, 60, 120])("brings up the phone before the pass and cushions the landing at %i Hz", hz => {
    const { cl, v, book, kid, tick, matrix } = autograph(137, .04, hz);
    const parent = cl._actors[v.a[2]], phone = cl._props[parent.propR];
    let prev, high, low, peak = 0, near, far, first;
    try {
      for (let i = 0; i < 9 * hz; i++) {
        tick();
        const p = at(matrix(phone));
        if (prev) peak = Math.max(peak, p.distanceTo(prev) * hz);
        prev = p;
        if (i === 0) first = p.y;
        if (i === Math.floor(hz / 4)) low = p.y;
        if (i === hz) high = p.y;
        if (v.phase === 3 && kid.hop >= 0) {
          const n = new V().setFromMatrixColumn(matrix(book), 1);
          if (kid.spring < -.07 && !near) near = n;
          if (kid.clearance > .06 && !far) far = n;
        }
      }
      expect(peak).toBeLessThan(2.6);
      expect(low - first).toBeLessThan(.27);
      expect(high - first).toBeGreaterThan(.65);
      expect(near.angleTo(far)).toBeGreaterThan(.08);
      expect(near.angleTo(far)).toBeLessThan(.23);
    } finally { cl.dispose(); }
  });

  it("pinches the marker with three pads and keeps the shorter skin on the barrel", () => {
    const bin = gunzipSync(readFileSync(new URL("../public/models/people.bin", import.meta.url)));
    const mesh = readPeople(bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.length));
    const bind = new THREE.Matrix4().set(...mesh.frames.subarray(6 * 12, 7 * 12), 0, 0, 0, 1);
    const { cl, driver, kid, pen, matrix, tick, ink } = autograph(137, .065);
    try {
      tick(180);
      for (const level of [0, 1, 2]) {
        driver.coarseHand = level === 2;
        for (let j = 0; j < 15; j++) {
          driver.skinBody = 0; driver.skinGirth = .16;
          tick();
        }
        expect(ink()).toBeGreaterThan(0);
        expect(ink()).toBeLessThan(1);
        const w = driver.cupWrist;
        expect(w[4] & 6).toBe(6);
        expect(kid.cupWrist[4] & 4).toBe(0);
        // Pose the packed hand in the actual marker's frame, including
        // the cuff pivot, wrist and palm offset used by nearVertex.
        const arm = new THREE.Matrix4().makeBasis(...[60, 63, 66].map(i => new V().fromArray(driver.fr, i)));
        const toPen = matrix(pen).invert().multiply(arm.setPosition(joint(driver, 60)))
          .multiply(new THREE.Matrix4().makeTranslation(0, .049, 0))
          .multiply(new THREE.Matrix4().makeRotationY(w[2])).multiply(new THREE.Matrix4().makeRotationZ(w[3]))
          .multiply(new THREE.Matrix4().makeTranslation(-.010, .241, 0));
        const { start, count } = mesh.ranges[level], points = [], pads = [];
        let ring = 0, little = 0;
        for (const i of new Set(mesh.idx.subarray(start, start + count))) {
          const j = i * 4;
          if (mesh.bone[j] !== 6 || mesh.ex[j + 1] < 176) continue;
          const rest = new V().fromArray(mesh.pos, j).multiplyScalar(2 / 32767).applyMatrix4(bind);
          if (rest.y > -.30) continue;
          const p = new V().fromArray(mesh.poses, 4 * mesh.uv[j + 2]);
          if (rest.y < -.4 && rest.z < -.05) little = Math.max(little, p.y - rest.y);
          else if (rest.y < -.4 && rest.z < -.032) ring = Math.max(ring, p.y - rest.y);
          points[i] = { rest, pen: p.applyMatrix4(toPen) };
        }
        // Project skin triangles perpendicular to the barrel. Checking
        // only the tips can miss a shaft cutting through the knuckles.
        const origin = new V(), triangle = new THREE.Triangle();
        for (let j = start; j < start + count; j += 3) {
          const face = [points[mesh.idx[j]], points[mesh.idx[j + 1]], points[mesh.idx[j + 2]]];
          if (face.some(p => !p)) continue;
          if (face.every(p => p.pen.y < .014) || face.every(p => p.pen.y > .146)) continue;
          const mid = triangle.set(...face.map(p => p.rest)).getMidpoint(new V());
          const near = triangle.set(...face.map(p => p.pen.clone().setY(0))).closestPointToPoint(origin, new V());
          const id = level === 2 || mid.z > .018 ? 0 : mid.z > -.007 ? 1 : 2;
          if (!pads[id] || near.lengthSq() < pads[id].lengthSq()) pads[id] = near;
        }
        expect(pads.length).toBe(level === 2 ? 1 : 3);
        for (const p of pads) expect(Math.abs(p.length() - .008)).toBeLessThan(.0012);
        if (level < 2) {
          expect(pads[0].angleTo(pads[1])).toBeGreaterThan(2.3);
          expect(pads[1].angleTo(pads[2])).toBeGreaterThan(1.2);
          expect(Math.min(ring, little)).toBeGreaterThan(.05);
        }
      }
    } finally { cl.dispose(); }
  });

  it.each([[137, 0, 60, false], [141, -.064, 120, false], [552, .096, 24, false],
    [141, -.064, 120, true], [552, .096, 24, true]])(
    "shares both grips, writes, waves and lands once, seed %i grade %f at %i Hz close=%s", (seed, grade, hz, close) => {
      const { cl, v, book, pen, driver, kid, matrix, ink, tick } = autograph(seed, grade, hz);
      const lastInkPoint = new V(), events = [], peak = [0, 0, 0, 0];
      let phase = 0, last, oldBook, lastInk = 0, jumps = 0, airborne = false, high = 0;
      let wave = 0, release = 0, lift = 0, grip = 0, nib = 0, travel = 0, crossing = 0, overlap = 0;
      try {
        expect(pen?.owner).toBe(driver.i);
        expect(cl._props[cl._actors[v.a[2]].propR].portrait).toBe(true);
        // Read the centre of the actual ink ribbon, independently of the hand target.
        const { position, aAux } = cl._propMesh[book.kind].geometry.attributes;
        const line = new Map();
        for (let i = 0; i < position.count; i++) if (aAux.getX(i) === book.sub && aAux.getY(i) === 8) {
          const t = aAux.getZ(i), z = new V().fromBufferAttribute(position, i);
          if (!line.has(t)) line.set(t, z);
          else if (line.get(t).distanceTo(z) > .002) line.get(t).lerp(z, .5);
        }
        const points = [...line.values()];
        expect(points.length).toBeGreaterThan(30);
        for (let i = 1; i <= 10 * hz; i++) {
          // Supply the previous frame's body selection without loading the optional people mesh.
          if (close) {
            driver.skinBody = 0; driver.skinGirth = .16;
            kid.skinBody = 2; kid.skinGirth = .03;
          }
          tick();
          const page = matrix(book), inverse = page.clone().invert();
          const hands = [joint(driver, 48), joint(driver, 60), joint(kid, 48), joint(kid, 60)];
          if (last) hands.forEach((p, j) => { peak[j] = Math.max(peak[j], p.distanceTo(last[j]) * hz); });
          last = hands;
          const fromDriver = v.phase === 1 || v.phase === 2;
          expect(book.owner).toBe(fromDriver ? driver.i : kid.i);
          if (phase !== v.phase) {
            phase = v.phase;
            events.push(i);
            if (phase === 1 || phase === 3) {
              expect(at(page).distanceTo(at(oldBook))).toBeLessThan(.001);
              expect(page.elements).toEqual(oldBook.elements);
              expect(overlap).toBeGreaterThan(.1);
              overlap = 0;
            }
          }
          oldBook = page;
          const left = support(driver, true, inverse, close), right = support(kid, false, inverse, close);
          const pad = fromDriver ? left : right;
          grip = Math.max(grip, Math.abs(pad.y + .006));
          expect(Math.abs(pad.x)).toBeLessThan(.075);
          expect(Math.abs(pad.z)).toBeLessThan(.105);
          if (Math.abs(left.y + .006) < .005 && Math.abs(right.y + .006) < .005 &&
              left.x > 0 && left.x < .075 && right.x < 0 && right.x > -.075) overlap += 1 / hz;
          const progress = ink();
          expect(progress).toBeGreaterThanOrEqual(lastInk);
          const marker = inverse.clone().multiply(matrix(pen));
          if (progress > 0 && progress < 1) {
            const index = progress * (points.length - 1), j = Math.floor(index);
            const point = points[j].clone().lerp(points[j + 1], index - j);
            nib = Math.max(nib, point.distanceTo(at(marker)));
            if (lastInk) travel += at(marker).distanceTo(lastInkPoint);
            lastInkPoint.copy(at(marker));
          }
          lastInk = progress;
          if (v.phase === 1) {
            // No reaching up through the paper from underneath on entry or exit.
            for (let j = 0; j <= 14; j++) {
              const point = new V(0, .01 * j, 0).applyMatrix4(marker);
              if (Math.abs(point.x) < .075 && Math.abs(point.z) < .105)
                crossing = Math.max(crossing, Math.min(.01 - point.y, point.y + .006));
            }
          }
          if (v.phase === 3 && v.t > .7) {
            wave = Math.max(wave, (hands[1].y - driver.y) / driver.scale);
            release = Math.max(release, (hands[0].y - driver.y) / driver.scale);
            lift = Math.max(lift, hands[2].y - kid.y);
          }
          if (kid.clearance > 0 && !airborne) { jumps++; expect(kid.propR).toBe(book.gi); }
          airborne = kid.clearance > 0;
          high = Math.max(high, kid.clearance * kid.scale);
        }
        if (hz === 60) expect(events).toEqual([78, 319, 373, 530]);
        expect(events.length).toBe(4);
        expect(grip).toBeLessThan(.006);
        expect(ink()).toBe(1);
        expect(nib).toBeLessThan(.0015);
        expect(travel).toBeGreaterThan(.18);
        expect(crossing).toBe(0);
        expect(wave).toBeGreaterThan(1.45);
        expect(release).toBeLessThan(1.05);
        expect(lift).toBeGreaterThan(1.4 * kid.scale);
        expect(jumps).toBe(1);
        expect(high).toBeGreaterThan(.05);
        expect(high).toBeLessThan(.11);
        expect(kid.hop).toBe(-1);
        expect(kid.spring).toBe(0);
        expect(Math.max(peak[0], peak[1], peak[3])).toBeLessThan(2.7);
        expect(peak[2]).toBeLessThan(4.3);
      } finally { cl.dispose(); }
    });

  it.each(["simple", "coarse"])("keeps the pen and wrists continuous across switches to the %s hands", (skin) => {
    const hz = 120;
    const { cl, v, book, pen, driver, kid, matrix, tick } = autograph(137, .065, hz);
    let previous, wrist = 0, marker = 0, error = 0, writing = 0;
    try {
      for (let i = 1; i <= hz * 8; i++) {
        const close = Math.floor(i / (hz * .69)) % 2 === 0;
        const detailed = close || skin === "coarse";
        driver.skinBody = detailed ? 0 : -1;
        driver.skinGirth = .16;
        kid.skinBody = detailed ? 2 : -1;
        kid.coarseHand = driver.coarseHand = !close && detailed;
        tick();
        if (i === hz) {
          // The simplified fingers fall short of the adult and child
          // palm surfaces by different amounts.
          const hand = driver.signFit * (.03 + .019 * driver.skinGirth);
          const child = kid.signFit * .0335;
          expect(Math.abs(hand - (detailed ? .018 : 0))).toBeLessThan(.002);
          expect(Math.abs(child - (detailed ? .004 : 0))).toBeLessThan(.002);
        }
        const tip = at(matrix(pen));
        const pose = [joint(driver, 48), joint(driver, 60), joint(kid, 60), tip];
        if (previous && i > hz * .12) {
          for (let j = 0; j < 3; j++) wrist = Math.max(wrist, pose[j].distanceTo(previous[j]) * hz);
          marker = Math.max(marker, tip.distanceTo(previous[3]) * hz);
        }
        previous = pose;
        const e = v.signing;
        if (e.write > .999) {
          writing++;
          const page = new V(e.px, e.py, e.pz).applyMatrix4(matrix(book));
          error = Math.max(error, page.distanceTo(tip));
        }
      }
      expect(writing).toBeGreaterThan(hz);
      expect(error).toBeLessThan(.0015);
      expect(wrist).toBeLessThan(2.6);
      expect(marker).toBeLessThan(3.5);
    } finally {
      cl.dispose();
    }
  });

  it("keeps the same page and ink on redraw, then clears both for a new pair", () => {
    const { cl, v, book, kid, matrix, ink, tick, ctx } = autograph(137);
    try {
      tick(210);
      const partial = ink(), time = v.total, pose = matrix(book);
      ctx.paused = true;
      tick(30);
      expect(v.total).toBe(time);
      expect(ink()).toBe(partial);
      expect(matrix(book).elements).toEqual(pose.elements);
      ctx.paused = false;
      tick(232);
      expect(kid.clearance).toBeGreaterThan(0);
      const page = v.signing.page.slice(), held = matrix(book);
      for (let j = 0; j < 3; j++) {
        cl._rig(kid);
        cl._writeAttached(book, kid, cl._propArr[book.kind], book.idx * 16);
      }
      expect(v.signing.page).toEqual(page);
      expect(matrix(book).elements).toEqual(held.elements);
      cl.reset();
      expect(cl.triggerVignette("autograph", new V())).toBe(true);
      expect(ink()).toBe(0);
      expect(kid.hop).toBe(-1);
    } finally { cl.dispose(); }
  });

  it("respects a subdued child's idle action and never starts a jump", () => {
    const { cl, v, kid, tick } = autograph(141);
    try {
      tick(357);
      cl._quiet.on = true;
      let lift = 0;
      for (let i = 0; i < 190; i++) { tick(); lift = Math.max(lift, kid.clearance); }
      expect(v.phase).toBe(4);
      expect(lift).toBe(0);
    } finally { cl.dispose(); }
  });

  it("keeps the ink and the current hand transform when the signer takes cover", () => {
    const { cl, v, book, driver, matrix, ink, tick } = autograph(137);
    try {
      tick(194);
      const before = matrix(book), partial = ink();
      cl._scare(driver, driver.x - 2, driver.y, driver.z - 5, 6, .1);
      tick();
      expect(v.active).toBe(false);
      expect(driver.panicStage).toBeGreaterThan(0);
      expect(driver.propL).toBe(book.gi);
      expect(at(matrix(book)).distanceTo(at(before))).toBeLessThan(.03);
      expect(ink()).toBe(partial);
    } finally { cl.dispose(); }
  });

  it.each([50, 438])("drops the book from its last visible pose on a dodge at frame %i", frame => {
    const { cl, v, book, kid, matrix, tick } = autograph(137);
    try {
      tick(frame);
      const before = matrix(book);
      cl._jumpClear(kid, { x: kid.x - .25, z: kid.z - 6, vx: 0, vz: 26, speed: 26, turn: 0 }, .22);
      tick();
      expect(v.active).toBe(false);
      expect(book.owner).toBe(-1);
      expect(book.sim).toBe(2);
      expect(kid.dodge).toBeGreaterThan(0);
      const after = matrix(book);
      expect(at(after).distanceTo(at(before))).toBeLessThan(.04);
      expect(new V().setFromMatrixColumn(after, 1).angleTo(new V().setFromMatrixColumn(before, 1))).toBeLessThan(.01);
    } finally { cl.dispose(); }
  });
});
