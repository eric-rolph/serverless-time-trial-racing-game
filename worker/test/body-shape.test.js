import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { bones, HANDS, standing, unfold } from "../public/js/crew-figures.js";
import { POSES } from "../public/js/medical-people.js";
import { CH } from "../public/js/crew-space.js";
import { Gait } from "../public/js/gait.js";
import { BONES, readFigure } from "../public/js/driver-figure.js";

const NB = 31, NONE = [0, 0, 0, 0, 0], UP = [0, 1, 0], ZERO = [0, 0, 0];
const raw = gunzipSync(readFileSync(new URL("../public/models/crew.bin", import.meta.url))), kit = unfold(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength)), rest = standing();
const pose = (P) => { const f = new Float64Array(NB * 12); f[0] = f[4] = f[8] = 1; f[10] = 0.9; bones(f, P, NONE, NONE, ZERO, UP, null); return f; };
const skin = (f) => { const M = new Float64Array(NB * 12); for (let b = 0; b < NB; b++) for (let c = 0; c < 4; c++) for (let r = 0; r < 3; r++) M[b * 12 + c * 3 + r] = f[b * 12 + r] * rest[b * 12 + c * 3] + f[b * 12 + 3 + r] * rest[b * 12 + c * 3 + 1] + f[b * 12 + 6 + r] * rest[b * 12 + c * 3 + 2] + (c === 3 ? f[b * 12 + 9 + r] : 0); return M; };
const at = (M, v, o) => { o.fill(0); for (let k = 0; k < 4; k++) { const w = kit.weight[v * 4 + k] / 255, a = kit.skin[v * 4 + k] * 12; if (w) for (let c = 0; c < 3; c++) o[c] += w * (M[a + c] * kit.position[v * 4] / 4096 + M[a + 3 + c] * kit.position[v * 4 + 1] / 4096 + M[a + 6 + c] * kit.position[v * 4 + 2] / 4096 + M[a + 9 + c]); } return o; };
const edges = [0, 3, 12, 21].map((p) => { const E = [], { start, count } = kit.parts[p + 1]; for (let i = start; i < start + count; i += 3 * 5) { const a = kit.index[i], b = kit.index[i + 1], l = Math.hypot(...[0, 1, 2].map((c) => (kit.position[a * 4 + c] - kit.position[b * 4 + c]) / 4096)); if (l > 0.01) E.push([a, b, l]); } return E; });
/** How far the most stretched edge of four bodies is pulled apart. */
const worst = (P) => { const M = skin(pose(P)), p = [0, 0, 0], q = [0, 0, 0]; let most = 0; for (const E of edges) for (const [a, b, l] of E) { at(M, a, p); at(M, b, q); most = Math.max(most, Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) / l); } return most; };
const table = (o) => { const P = Float32Array.from(POSES.STAND); for (const k in o) P[CH[k]] = o[k]; return P; };

describe("bodies keep the shape of a body", () => {
  it("bends a glove without stretching the back across two knuckles", () => {
    const pose = table({}), p = [0, 0, 0], q = [0, 0, 0];
    for (const grip of [HANDS.GRIP, HANDS.FIST, [1.55, -0.27, 0.93, 1.07, 0.38]]) {
      const f = new Float64Array(NB * 12);
      f[0] = f[4] = f[8] = 1; f[10] = 0.9;
      bones(f, pose, grip, grip, ZERO, UP, null);
      const M = skin(f);
      for (let body = 0; body < 8; body++) {
        const { start, count } = kit.parts[3 * body];
        let longest = 0, n = 0;
        for (let i = start; i < start + count; i += 3) {
          for (let j = 0; j < 3; j++) {
            const a = kit.index[i + j], b = kit.index[i + (j + 1) % 3];
            if (a === b || kit.info[4 * a + 3] < 242 || kit.info[4 * b + 3] < 242) continue;
            const length = Math.hypot(...[0, 1, 2].map(c => kit.position[a * 4 + c] - kit.position[b * 4 + c])) / 4096;
            at(M, a, p); at(M, b, q);
            longest = Math.max(longest, Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) - length);
            n++;
          }
        }
        expect(n).toBeGreaterThan(400);
        expect(longest, `body ${body}, grip ${grip}`).toBeLessThan(0.030);
      }
    }
  });

  it("turns the head over a bent shoulder without tipping the gaze or rolling the ear onto the shoulder", () => {
    for (const turn of [-0.65, 0.65]) {
      const p = table({ SB: 1.05, HY: turn, HP: -0.43 });
      const original = pose(p), f = original.slice(), h = 4 * 12;
      bones(f, p, NONE, NONE, ZERO, UP, null, null, null, 0, true);
      const roll = a => Math.abs(Math.atan2(a[h+1], a[h+4]));
      expect(roll(f)).toBeLessThan(roll(original) * 0.6);
      for (let i = h+6; i < h+12; i++) expect(f[i]).toBeCloseTo(original[i], 7);
    }
  });
  it("in every pose the medics know", () => { for (const k in POSES) expect(worst(POSES[k]), k).toBeLessThan(2.8); });
  it("with the arms overhead, far ahead, across and behind", () => {
    for (const o of [{ LR: 3.0, RR: 3.0, LA: 0.1, RA: 0.1 }, { SB: 1.05, LR: 3.0, RR: 2.9 }, { LA: 1.5, RA: 1.5 }, { LR: 1.3, LA: -0.5, LE: 1.2 }, { LR: -0.9, RR: -0.9, LE: 0.6, RE: 0.6 }, { SB: 0.45, LR: 2.49, RR: 2.2, HL: 0.85, KL: 0.73 }]) expect(worst(table(o)), JSON.stringify(o)).toBeLessThan(3.2);
  });
  it("the same place of an arm is the same body, however often the angles went round", () => {
    const a = pose(table({ LR: 2.6, LA: 0.3, LE: 0.5, LT: 0.4 })), b = pose(table({ LR: 2.6 - 2 * Math.PI, LA: 0.3, LE: 0.5, LT: 0.4 + 2 * Math.PI })); for (let k = 0; k < a.length; k++) expect(b[k]).toBeCloseTo(a[k], 5);
  });
  it("no part of an arm flips while the arm moves on a little", () => {
    const turn = (f, g, b) => { let t = 0; for (let k = 0; k < 9; k++) t += f[b * 12 + k] * g[b * 12 + k]; return Math.acos(Math.max(-1, Math.min(1, (t - 1) / 2))); };
    for (const [c, from, to, o] of [["LT", 2.9, 3.4, { LR: 1.7, LE: 1.6 }], ["LR", -1.8, -1.2, { LA: 1.52, LE: 1 }], ["LR", 2.8, 3.6, { LA: 0.1 }], ["LA", 1.2, 2.0, { LR: 0.6 }], ["RT", -3.4, -2.8, { RR: 0.4, RE: 2 }]]) {
      let last = null; for (let v = from; v <= to; v += 0.02) { const f = pose(table({ ...o, [c]: v })); if (last) for (const b of [5, 6, 7, 8, 18, 19, 20, 21]) expect(turn(last, f, b), `${c} ${v.toFixed(2)} bone ${b}`).toBeLessThan(0.16); last = f; }
    }
  });
  it("the driver's overalls stay whole when he takes a long step or sits with his knees apart", () => {
    const f = readFigure(), n = Object.keys(BONES), hip = [0.092, 0.94, 0], side = (v) => { let b = 0; for (let k = 1; k < 4; k++) if (f.skinWeight[v * 4 + k] > f.skinWeight[v * 4 + b]) b = k; return n[f.skinIndex[v * 4 + b]]; };
    for (const [l, r, out] of [[1.3, -0.35, 0.05], [1.5, 1.5, 0.35], [-0.3, 0.9, 0.2]]) {
      const turn = (p, a, g) => { const x = p[0] - g * hip[0], y = p[1] - hip[1], z = p[2], c = Math.cos(a), t = Math.sin(a), Y = c * y + t * z, Z = -t * y + c * z, q = g * out; return [g * hip[0] + Math.cos(q) * x - Math.sin(q) * Y, hip[1] + Math.sin(q) * x + Math.cos(q) * Y, Z]; };
      const at = (v) => { const p = [0, 1, 2].map((c) => f.position[v * 3 + c]), o = [0, 0, 0]; for (let k = 0; k < 4; k++) { const w = f.skinWeight[v * 4 + k], b = n[f.skinIndex[v * 4 + k]]; if (!w) continue; const q = /^(thigh|shin|foot|toe)L/.test(b) ? turn(p, l, 1) : /^(thigh|shin|foot|toe)R/.test(b) ? turn(p, r, -1) : p; for (let c = 0; c < 3; c++) o[c] += w * q[c]; } return o; };
      let most = 0; for (let i = 0; i < f.index.length; i += 3) { const a = f.index[i], b = f.index[i + 1]; if (f.position[a * 3 + 1] > 1.1 || !/pelvis|thigh|spine/.test(side(a)) || !/pelvis|thigh|spine/.test(side(b))) continue; const d = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]), e = d([0, 1, 2].map((c) => f.position[a * 3 + c]), [0, 1, 2].map((c) => f.position[b * 3 + c])); if (e > 0.01) most = Math.max(most, d(at(a), at(b)) / e); }
      expect(most, `${l} ${r}`).toBeLessThan(4.2);
    }
  });
});

describe("legs", () => {
  it("never jump, whatever the body does all of a sudden", () => {
    const g = new Gait(0.37), P = POSES.STAND, ground = { under: () => 0, slope: () => 0 }, f = new Float64Array(24); let x = 0, z = 0, yaw = 0, v = 0, last = null;
    for (let i = 0; i < 1400; i++) {
      const dt = 1 / 60, s = Math.floor(i / 70) % 5; v += (([0, 1.4, 3.2, 0.3, 2][s]) - v) * 0.2; yaw += [0, 0.02, -0.03, 0.08, -0.06][s]; x += Math.sin(yaw) * v * dt; z += Math.cos(yaw) * v * dt;
      g.clock(x, z, yaw, 1, dt); g.home(P, CH.HL, CH.KL, CH.HR, CH.KR, CH.HA, CH.BOB); g.solve(0, 0.9, ground); f.fill(0); f[12] = Math.cos(yaw); f[14] = -Math.sin(yaw); f[16] = 1; f[18] = Math.sin(yaw); f[20] = Math.cos(yaw); f[21] = x; f[22] = g.up; f[23] = z;
      g.legs(f, 12, P, CH.HL, CH.KL, CH.HR, CH.KR, CH.HA); if (last) for (let k = 0; k < 12; k++) if (k % 6 !== 5) expect(Math.abs(g.leg[k] - last[k]), `angle ${k} at ${i}`).toBeLessThan([14, 12, 20, 30, 30][k % 6] * 1.001 * dt); last = Float64Array.from(g.leg.subarray(0, 12));
    }
  });
});
