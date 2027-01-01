/**
 * fleet-trucks.js: ambulance, rescue truck, crane lorry and telehandler. Measures, hinges, bones and wheels come from SPECS in
 * rescue-models.js: people, doors, crane and paths rely on them.
 */
import { AMBER, BLUE, C, CLEAR, CODE, SHUTTER_TOP, beacon, both, clamp, curve, mix, paint, tinted } from "./fleet-kit.js";
import { LOOK } from "./fleet-look.js";
import { dome, hung, lashRing, sceneLight, wedge } from "./fleet-gear.js";
import { SUIT, aerial, arrows, bars, archFlare, battenburg, beaconPot, bumper, cab, chevrons, cones, cornerLamp, doorCard, doorHandle, doorLeaf, doorMirror, firstAid, flasher, hull, lampUnit, lightBar, marker, mud, mudFlap, numberPlate, paneSeal, shut, sticker, underbody, wheel, wiper, workLight } from "./fleet-parts.js";
import { apron, arch, cabin, lampBox, doorIron, glazing, grille, grip, headLamp, lid, lining, mirrorPod, rocker, shell, spline, tailStack, upper } from "./fleet-body.js";
import "./fleet-build.js"; // shares its paints

const sides = (fn) => { fn("L", -1, 1); fn("R", 1, -1); };
Object.assign(C, {
  slat: tinted(C.white2, { r: 0.62, g: 0.64, b: 0.66, rough: 0.4, metal: 0.85, code: CODE.SHUTTER }), slatFix: tinted(C.white2, { r: 0.62, g: 0.64, b: 0.66, rough: 0.4, metal: 0.85 }), slatBar: tinted(C.ink, { code: CODE.SHUTTER }), slatSeal: tinted(C.rubber, { code: CODE.SHUTTER }),
  locker: tinted(C.photo, { dirt: 0, ao: 0.95, rough: 0.6 }), bay: tinted(C.aluDull, { dirt: 0, ao: 0.5, r: 0.30, g: 0.31, b: 0.32 }), stretcher: tinted(C.orange, { dirt: 0, rough: 0.7 }), sheet: tinted(C.white, { dirt: 0, rough: 0.85 }),
  drlWork: tinted(C.white2, { lamp: 4, dirt: 0 }), meshInk: tinted(C.white2, { rough: 0.6, r: 0.24, g: 0.24, b: 0.25 }), deckPlate: tinted(C.white2, { r: 0.42, g: 0.44, b: 0.45, rough: 0.5, metal: 0.7 }), warn: tinted(C.letterInk, { rough: 0.4 }), ribPlate: tinted(C.white2, { r: 0.36, g: 0.38, b: 0.39, rough: 0.5, metal: 0.6 }),
  stripeRed: tinted(C.reflRed, { code: CODE.LETTER }), frost: tinted(C.photo, { r: 0.24, g: 0.29, b: 0.33, rough: 0.6, dirt: 0, ao: 1 }), milk: tinted(C.glass, { r: 0.115, g: 0.150, b: 0.180, rough: 0.55, dirt: 0, ao: 0.86 }), bayBack: tinted(C.aluDull, { dirt: 0, ao: 0.4, r: 0.012, g: 0.012, b: 0.013, rough: 0.9, metal: 0 }), bayWall: tinted(C.aluDull, { dirt: 0, ao: 0.5, r: 0.16, g: 0.155, b: 0.15, rough: 0.8, metal: 0 }),
});

/**
 * Bonneted van front with everything behind it down to zEnd: shared by the ambulance and the rescue truck. F: where the corners of the nose begin, zN its tip;
 * open: the tail stays open for doors. Returns the lower body, the upper one, its levels and the line of the bonnet.
 */
function van(M, S, { F, zN, zEnd, doors, arches, stations, W, levels, glass, screenTop, roof, posts, panes, open = false, hood = 0, fire, dash }) {
  const side = spline([[0.34, 0.945], [0.58, 0.972], [0.84, 0.985], [1.06, 0.990], [1.215, 0.999], [1.245, 0.995], [1.42, 0.984]]), T = zEnd + 0.06, foot = levels[0].zF, plan = (z) => (z > foot - 0.6 ? 1 - 0.052 * ((z - foot + 0.6) / (F - foot + 0.6)) ** 2 : 1), hip = (z) => 0.010 * Math.exp(-(((z - S.axF) / 0.5) ** 2)), hw = (y, z) => side(y) * plan(z) + hip(z) * clamp((y - 0.4) * 3, 0, 1);
  const top = spline([[-3.4, 1.420], [foot - 0.26, 1.420], [foot - 0.02, 1.385 + hood], [F, 1.255 + hood]]), line = spline([[-3.4, 1.215], [foot - 0.3, 1.215], [F, 1.120 + hood]]), mid = spline([[-3.4, 1.06], [foot - 0.3, 1.06], [F, 0.985 + hood]]), up0 = (u) => clamp((u - foot + 0.10) / (F - foot + 0.10), 0, 1), rise = (u) => mix(0.020, 0.052, up0(u));
  const lampT = [0.26, 1.14], h = hood, sh = shell(M, {
    hw, rx: (u) => (u > F ? mix(0.075, 0.12, clamp(u - F, 0, 1)) : mix(0.012, 0.075, up0(u))), ry: rise, z: [F, foot - 0.03, ...stations, T], arches, doors, frame: W, arc: [0, 30, 60, 90],
    rows: (z) => { const l = line(z); return [0.40, 0.58, 0.84, mid(z), l, l + 0.028, top(z) - rise(z)]; },
    nose: { c: F, z: zN, flat: 0.62, bow: 0.085, k: 0.80, prof: spline([[0.28, -0.05], [0.40, 0.030], [0.60, 0.034], [0.66, 0.012], [0.78, 0.0], [0.95, -0.035], [1.10, -0.10]]), ts: [0.26, 0.46, 0.66, 0.85, 1, 1.14, 1.5, 2], rows: [[0.34, 0.31, 0.31], [0.50, 0.47, 0.46], [0.74, 0.665, 0.655], [0.895 + h, 0.765 + h, 0.725 + h], [1.085 + h, 1.015 + h, 0.935 + h], [1.110 + h, 1.040 + h, 0.960 + h], [1.150 + h, 1.070 + h, 0.990 + h]] },
    tail: { c: T, z: zEnd, flat: 0.935, bow: 0, k: 0.9, prof: () => 0, ts: [0.34, 0.67, 1, 2], rows: [0.40, 0.58, 0.84, 1.06, 1.215, 1.243, 1.40].map((y) => [y, y, y]) },
    paint: (i, j, q) => (open && q.u < T - 1 ? null : !M.far && ((j === 3 && q.u > F + lampT[0]) || (j === 0 && q.u > F + lampT[1])) ? null : q.arch ? W : j === 0 || (j === 1 && q.u > F - 0.1) ? C.plastic : W),
  });
  const bonnet = spline([[foot - 0.2, 1.425 + hood], [foot, 1.402 + hood], [F, 1.300 + hood], [mix(F, zN, 0.5), 1.195 + hood], [zN, 1.052 + hood]]); lid(M, sh, foot - 0.03, bonnet, W, { crest: 0.012 });
  // Stop the seam at the same station as the sides when the tail is open.
  apron(M, sh, open ? T - 1 : zEnd - 2, foot + 0.02, W, doors);
  const g = { levels, glass, screenTop, roof, front: { x: 0.105, z: 0.16 }, rear: { x: 0.06, z: 0.06 }, bow: 0.065, bowR: 0, posts, post: 0.08, panes, doors, back: false, frameW: 0.060, framePaint: W, frame: W, innerTo: 7, paint: (i, j, q) => (q.tail && open ? null : W) };
  const up = upper(M, g); for (let k = 0; k < arches.length; k++) arch(M, sh, k, { w: 0.050, out: 0.022, pt: C.plastic });
  M.shell(0); return { sh, up, g, bonnet, hw, W, F, zN, doors, foot, lamp: [sh.i(F + lampT[1]), sh.i(F + lampT[0]), 3, 4], mouth: [sh.i(F + 2), sh.i(F + lampT[1]), 3, 4], low: [sh.i(F + 2), sh.i(F + lampT[1]), 0, 1], fire, dash };
}
/** Cab of a van: seats, floor, box over the wheel, wall behind the seats up to the roof. back: z of that wall. */
function vanCab(M, S, v, back, crew, cap) {
  if (M.far) return; const d = v.doors[0], a = S.axF, r = 0.455;
  if (!M.far) { const D = M.zones[0]; M.smooth(); both((s) => { for (const [x, z] of [[0.905, D.front - 0.14], [0.985, D.rear - 0.07]]) M.tube([[s * (x - 0.05), 1.22, z], [s * x, 1.26, z], [s * x, 1.60, z], [s * (x - 0.05), 1.64, z]], 0.013, C.plantYellow, 5); }); M.flat(); } // the bars they pull themselves up by (WAYS_IN)
  cabin(M, S, { w: 0.90, wf: 0.86, fire: v.fire, dash: { z: v.dash, y: 1.360, h: 0.30 }, foot: [v.foot - 0.07, 1.402], back, wall: 0, belt: 1.42, frame: v.W, drive: 1, frontArc: { z: a, y: 0.42, r: r - 0.005, x: 0.70 }, reach: 0.44, tilt: 0.70, wheelR: 0.195, crew, cap });
  const L = [[0.66, 0.955], [1.40, 0.965], ...v.g.levels.slice(1).map((l) => [l.y, l.w - 0.012])], e = L[L.length - 1]; L.push([e[0] + v.g.roof.r * 0.55, e[1] - v.g.roof.r * 0.7]); for (let i = 0; i + 1 < L.length; i++) { const [y, x] = L[i], [t, b] = L[i + 1]; M.quad([-x, y, back], [x, y, back], [b, t, back], [-b, t, back], C.cabin); } M.quad([-0.985, 0.605, back], [0.985, 0.605, back], [0.955, 0.66, back], [-0.955, 0.66, back], C.cabin);
  lining(M, d, 0.918, 0.90, 1.40, d.rear + 0.08, d.front - 0.06); M.on_(5, () => M.box(0.890, 0.73, mix(d.rear, a - r, 0.5), 0.05, 0.22, a - r - d.rear - 0.12, C.dashLow, { skip: "X" })); M.on_(6, () => M.box(-0.890, 0.73, mix(d.rear, a - r, 0.5), 0.05, 0.22, a - r - d.rear - 0.12, C.dashLow, { skip: "x" })); doorIron(M, d, 0.985, [0.98, 1.30], 1.12);
}
/** Lamps, grille and bumper of a van front. kind 0: two bowls over a line of daylight; 1: one big round lamp in a ring of light, coarse bars. */
function vanFace(M, v, kind, name) {
  const { sh, zN } = v;
  if (!M.far) {
    if (kind) headLamp(M, sh, v.lamp, { depth: 0.07, trim: false, bowls: [[0.40, 0.50, 0.082, 0.46]], strips: [[0.06, 0.10, 0.62, 0.10, 0.016, C.drl], [0.665, 0.12, 0.70, 0.88, 0.016, C.drl], [0.76, 0.50, 0.94, 0.50, 0.090, C.amberIn, 0.02]] });
    else headLamp(M, sh, v.lamp, { depth: 0.065, bowls: [[0.24, 0.56, 0.058, 0.60], [0.55, 0.60, 0.062, 0.40]], strips: [[0.05, 0.13, 0.92, 0.10, 0.018, C.drl], [0.78, 0.62, 0.92, 0.66, 0.060, C.amberIn, 0.02]] });
    if (kind) grille(M, sh, v.mouth, { n: 3, h: 0.034, depth: 0.08, pt: C.plastic, frame: C.chrome, fw: 0.016 }); else grille(M, sh, v.mouth, { n: 4, h: 0.020, depth: 0.08, pt: C.slats, frame: C.plastic, fw: 0.022 });
    grille(M, sh, v.low, { n: 3, h: 0.014, depth: 0.05, fw: 0 });
  }
  both((s) => { flasher(M, s * 0.36, 0.600, zN + 0.032, 0.16, 0.045, BLUE, s > 0 ? 0 : 1); M.smooth().cyl(s * 0.585, 0.560, zN - 0.052, 0.054, 0.05, "z", C.ink, 12, { ch: 0.008 }); M.flat(); M.decals(1, () => M.sheet([s * 0.585, 0.560, zN - 0.0255], [1, 0, 0], [0, 1, 0], 0.092, 0.092, C.work, "roundClear")); });
  M.box(0, 0.555, zN + 0.028, 0.48, 0.12, 0.030, C.ink, { skip: "Z" }); M.onPlane(zN + 0.046, () => numberPlate(M, "F", 0, 0.555, name));
}

// ---------------------------------------------------------------- 3. ambulance
export function ambulance(M, S) {
  M.clean = 0.65;
  const zN = 2.95, zT = -2.96, arches = [{ z: S.axF, y: 0.37, r: 0.43, m: 0.015, mr: 0.02, xi: 0.70 }, { z: S.axR, y: 0.37, r: 0.43, m: 0.02, mr: 0.03 }], doors = [{ front: 2.02, rear: 0.98, y: 0.58, row: 1, top: 2.17, left: 5, right: 6, pane: 0 }], own = LOOK.ambulance, W = own.body, INK = own.letter;
  M.zones = doors; M.back = { x: 0.835, y: 0.60, top: 2.30 };
  const v = van(M, S, { F: 2.46, zN, zEnd: zT, doors, arches, W, open: true, fire: 2.26, dash: 1.97, stations: [2.02, 0.98, 0.54, -0.66, -1.72, -2.30],
    levels: [{ y: 1.40, zF: 2.215, zR: zT, w: 0.974 }, { y: 1.50, zF: 2.145, zR: zT, w: 0.972 }, { y: 1.80, zF: 1.940, zR: zT, w: 0.958 }, { y: 2.14, zF: 1.700, zR: zT, w: 0.932 }, { y: 2.36, zF: 1.540, zR: zT, w: 0.908 }, { y: 2.46, zF: 1.450, zR: zT, w: 0.892 }], glass: [1, 3], screenTop: 4, roof: { r: 0.12, crown: 0.036, b: 0 }, posts: [0.935, 0.54, -0.66], panes: ["door", W, "glass", W] }), { hw, sh, up } = v;
  rocker(M, sh, S.axF - 0.455, S.axR + 0.455, { y0: 0.36, y1: 0.575, out: 0.010 }); rocker(M, sh, S.axR - 0.455, -2.90, { y0: 0.36, y1: 0.575, out: 0.010 });
  underbody(M, 1.2, 0.24, 0.46, -2.9, 2.7, [{ z: S.axF, r: 0.46 }, { z: S.axR, r: 0.46 }], 0.90);
  // tail: a frame round two doors on their own hinges
  const X = 0.84, Y0 = 0.60, Y1 = 2.32, end = sh.cols[sh.i(zT + 0.06 - 1)], out = [...end.slice(0, -1).map((p) => [p[0], p[1]]), ...up.rows.slice(1, up.L.length).map((q) => [q[up.last][0], q[up.last][1]]), [0.40, up.L[up.L.length - 1].y + 0.018], [0, up.L[up.L.length - 1].y + 0.020]], hwT = (y) => { let i = 0; while (i + 2 < out.length && y > out[i + 1][1]) i++; return mix(out[i][0], out[i + 1][0], clamp((y - out[i][1]) / (out[i + 1][1] - out[i][1] || 1), 0, 1)); };
  M.flat(); const inn = ([x, y]) => [Math.min(X, x), clamp(y, Y0, Y1)]; for (let k = 0; k + 1 < out.length; k++) { const a = out[k], b = out[k + 1], c = inn(b), d = inn(a), P = (s, p, z = zT) => [s * p[0], p[1], z]; M.quad(P(1, a), P(1, d), P(1, c), P(1, b), W); M.quad(P(-1, a), P(-1, b), P(-1, c), P(-1, d), W); if (!M.far) for (const s of [1, -1]) { const q = [P(s, d), P(s, d, zT + 0.10), P(s, c, zT + 0.10), P(s, c)]; if (s > 0) M.quad(q[0], q[1], q[2], q[3], C.trim); else M.quad(q[3], q[2], q[1], q[0], C.trim); } }
  M.quad([X, 0.40, zT], [-X, 0.40, zT], [-X, Y0, zT], [X, Y0, zT], W); M.quad([hwT(0.4), 0.40, zT], [X, 0.40, zT], [X, Y0, zT], [hwT(0.6), Y0, zT], W); M.quad([-X, 0.40, zT], [-hwT(0.4), 0.40, zT], [-hwT(0.6), Y0, zT], [-X, Y0, zT], W);
  if (M.far) M.quad([X, Y0, zT], [-X, Y0, zT], [-X, Y1, zT], [X, Y1, zT], W);
  else { // a rubber stop behind the edge of the doors
    const stop = (x1, x0, y0, y1) => M.quad([x1, y0, zT + 0.057], [x0, y0, zT + 0.057], [x0, y1, zT + 0.057], [x1, y1, zT + 0.057], C.rubber); stop(X, X - 0.035, Y0, Y1); stop(-X + 0.035, -X, Y0, Y1); stop(X - 0.035, -X + 0.035, Y1 - 0.035, Y1);
  }
  if (!M.far) both((s) => M.on_(s > 0 ? 7 : 8, () => {
    const xs = [0.008, 0.12, 0.72, X - 0.006], ys = [Y0 + 0.006, 1.46, 1.98, Y1 - 0.006], z0 = zT - 0.004, z1 = zT + 0.052, P = (i, j, z) => [s * xs[i], ys[j], z];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) { const win = i === 1 && j === 1, q = [P(i + 1, j, z0), P(i, j, z0), P(i, j + 1, z0), P(i + 1, j + 1, z0)], w = [P(i, j, z1), P(i + 1, j, z1), P(i + 1, j + 1, z1), P(i, j + 1, z1)]; if (s < 0) { q.reverse(); w.reverse(); } M.quad(...q, win ? C.glass : W); M.quad(...w, win ? C.glass : C.grey); }
    const rim = (a, b, c) => { const q = [[...a, z0], [...b, z0], [...b, z1], [...a, z1]].map(([x, y, z]) => [s * x, y, z]); if ((s > 0) !== c) q.reverse(); const [q0, q1, q2, q3] = q, h0 = q0.map((v, i) => mix(v, q3[i], 0.6)), h1 = q1.map((v, i) => mix(v, q2[i], 0.6)), [fa, fb] = Math.abs(q0[2] - z0) < 1e-6 ? [W, C.rubber] : [C.rubber, W]; M.quad(q0, q1, h1, h0, fa); M.quad(h0, h1, q2, q3, fb); }; rim([xs[0], ys[0]], [xs[3], ys[0]], true); rim([xs[3], ys[0]], [xs[3], ys[3]], true); rim([xs[3], ys[3]], [xs[0], ys[3]], true); rim([xs[0], ys[3]], [xs[0], ys[0]], true);
    M.box(s * 0.095, 1.22, z0 - 0.026, 0.028, 0.30, 0.020, C.ink, { ch: 0.007 }); M.box(s * 0.095, 1.09, z0 - 0.010, 0.05, 0.05, 0.026, C.ink, { ch: 0.006 }); M.box(s * 0.095, 1.35, z0 - 0.010, 0.05, 0.05, 0.026, C.ink, { ch: 0.006 });
    for (const y of [0.84, 1.42, 2.14]) M.box(s * (X - 0.012), y, z0 - 0.008, 0.075, 0.085, 0.028, C.trim, { ch: 0.008 });
    M.decals(1, () => M.sheet([s * 0.42, 1.02, z1 + 0.003], [1, 0, 0], [0, 1, 0], 0.60, 0.58, C.photoIn, "card", { flip: s < 0 }));
  }));
  M.shell(0); vanCab(M, S, v, 0.82, "medic", "hair");
  if (!M.far) { // the treatment room behind the rear doors, with a box over the left wheel
    const zb = -2.9, zf = 0.8, za = S.axR + 0.46, ze = S.axR - 0.46; M.flat().sheet([0, 0.64, -1.05], [-1, 0, 0], [0, 0, 1], 1.04, 3.7, C.roomFloor); for (const [a, b] of [[zb, ze], [za, zf]]) M.sheet([-0.71, 0.64, (a + b) / 2], [-1, 0, 0], [0, 0, 1], 0.38, b - a, C.roomFloor); M.box(-0.70, 0.745, S.axR, 0.36, 0.21, 0.92, C.sheet, { skip: "xy" }); M.box(0, 0.628, -2.90, 1.68, 0.04, 0.12, C.alloyStep); M.sheet([0, 1.46, 0.74], [-1, 0, 0], [0, 1, 0], 1.78, 1.66, C.photoIn, "cabin");
    M.sheet([0.888, 1.46, -1.05], [0, 0, 1], [0, 1, 0], 3.7, 1.66, C.sheet); M.sheet([-0.888, 1.46, -1.05], [0, 0, -1], [0, 1, 0], 3.7, 1.66, C.sheet); M.sheet([0, 2.29, -1.05], [1, 0, 0], [0, 0, 1], 1.78, 3.7, C.sheet); M.box(0.70, 1.02, -1.05, 0.36, 0.76, 3.0, C.sheet, { skip: "Xy" }); M.box(0.74, 2.02, -1.05, 0.30, 0.42, 3.0, C.sheet, { ch: 0.03 }); M.box(-0.78, 2.02, -1.05, 0.22, 0.42, 3.0, C.sheet, { ch: 0.03 }); M.decals(1, () => { for (const z of [-0.45, -1.75]) { M.sheet([0.519, 1.03, z], [0, 0, 1], [0, 1, 0], 1.2, 0.72, C.photoIn, "cabin", { crop: [0.02, 0.55, 0.40, 0.90] }); M.sheet([0.589, 2.02, z], [0, 0, 1], [0, 1, 0], 1.2, 0.36, C.photoIn, "cabin", { crop: [0.03, 0.13, 0.92, 0.30] }); } });
    // Loading table for the stretcher, which is a thing of its own (medical-kit.js): it rolls in here with its frame folded.
    // The feet of the frame stand at 0.955 on the deck, between two guides; a stop at the head end, a lock lever at the foot.
    M.box(-0.20, 0.915, -1.60, 0.68, 0.050, 2.36, C.aluDull, { ch: 0.012 }); M.box(-0.20, 0.766, -1.60, 0.42, 0.250, 1.96, C.sheet, { ch: 0.02 });
    both((s) => { M.box(-0.20 + s * 0.328, 0.958, -1.60, 0.018, 0.050, 2.36, C.alu, { ch: 0.005 }); for (const z of [-2.52, -0.68]) M.box(-0.20 + s * 0.27, 0.766, z, 0.06, 0.250, 0.06, C.aluDull, { ch: 0.008 }); });
    M.box(-0.20, 0.972, -0.40, 0.60, 0.075, 0.034, C.ink, { ch: 0.010 }); M.smooth(); M.cyl(-0.20, 0.925, -2.772, 0.024, 0.60, "x", C.ink, 12, { ch: 0.004 }); M.flat(); M.box(0.115, 0.880, -2.735, 0.05, 0.03, 0.10, C.stretcher, { ch: 0.008 });
  }
  sides((f, d, s) => {
    shut(M, f, [[d * 2.02, 1.42], [d * 2.02, 0.842], [d * (S.axF - 0.45), 0.842], [d * (S.axF - 0.45), 0.585], [d * 0.98, 0.585], [d * 0.98, 2.165], [d * 1.47, 2.165]]); grip(M, f, d * 1.14, 1.13, 0.22);
    // sliding door with its rail and a frosted window
    shut(M, f, [[d * 0.86, 0.56], [d * 0.86, 2.18], [d * -0.86, 2.18], [d * -0.86, 0.82]], { closed: false }); M.decals(2, () => M.rect(f, d * -1.80, 1.115, 1.86, 0.045, tinted(C.black, { rough: 0.5 }), { cut: 3 })); M.frame(f, [[d * -0.88, 1.09], [d * -2.72, 1.09]], 0.010, 0.006, C.aluDull, { open: true, step: 1.4 }); grip(M, f, d * 0.72, 1.32, 0.22);
    // frosted glass with the cupboards behind it
    if (!M.far) { M.sheet([s * 0.905, 1.815, -0.06], [0, 0, -s], [0, 1, 0], 1.10, 0.62, C.frost, "cabin", { crop: [0.03, 0.13, 0.92, 0.30] }); M.sheet([s * 0.936, 1.745, -0.06], [0, 0, -s], [0, 1, 0], 1.04, 0.42, C.milk); }
    battenburg(M, f, d > 0 ? -2.80 : -2.40, d > 0 ? 2.40 : 2.80, 0.865, 0.11, ...own.blocks, 0.30);
    M.decals(3, () => { M.text(f, "AMBULANCE", d * -1.78, 1.30, 0.17, INK, { gap: 2 }); M.text(f, LOOK.circuit, d * -1.78, 1.195, 0.066, C.letterInk, { gap: 1, fit: 1.6 }); M.text(f, "A1", d * 1.50, 1.255, 0.12, INK, { gap: 2 }); M.text(f, LOOK.service, d * -1.62, 2.095, 0.050, INK, { gap: 1, fit: 1.9 }); }); firstAid(M, f, d * -1.62, 1.82, 0.40);
    mud(M, f, d * 1.24, 0.62, 0.55, 0.30, d); mud(M, f, d * -2.45, 0.64, 0.58, 0.34, d); sticker(M, f, d * -0.70, 1.36, 0.10, "aid"); if (s < 0) { shut(M, f, [[2.15, 0.94], [2.29, 0.94], [2.29, 1.08], [2.15, 1.08]], { closed: true }); sticker(M, f, 2.22, 1.012, 0.07, "diesel"); }
    marker(M, f, d * 2.42, 0.80, 0.03, "roundAmber", C.lensTurnPic); marker(M, f, d * -0.10, 0.50, 0.03, "roundAmber", C.lensTurnPic); marker(M, f, d * -2.52, 0.50, 0.03, "roundAmber", C.lensTurnPic); M.decals(1, () => M.line(f, [[d * -0.95, 2.20], [d * -2.75, 2.20]], 0.018, C.gap, "gap"));
    if (!M.far) for (const z of [0.55, -0.85, -2.45]) flasher2(M, s, hw(2.32, z), 2.30, z, s > 0 ? 0 : 1);
  });
  shut(M, "H", [[-0.84, -2.28], [-0.82, -2.48], [-0.76, -2.64], [-0.64, -2.74], [-0.36, -2.79], [0.36, -2.79], [0.64, -2.74], [0.76, -2.64], [0.82, -2.48], [0.84, -2.28]], { miss: 1.2 }); M.decals(3, () => M.text("H", "AMBULANCE", 0, -2.58, 0.125, INK, { miss: 1.2, gap: 2, cut: 2 })); M.decals(3, () => { M.text("T", "A1", 0, -2.62, 0.62, INK, { miss: 2.55, gap: 4 }); M.text("F", "AMBULANCE", 0, 2.385, 0.075, INK, { miss: 1.5, gap: 3 }); });
  vanFace(M, v, 0, "A1"); M.shell(0); glazing(M, up, v.g, { wipers: [[[0.58, 1.44], [0.38, 1.70], 1.1], [[-0.10, 1.44], [-0.30, 1.70], 1.1]], cowl: [v.bonnet, 0.09], len: 0.66 });
  both((s) => {
    cornerLamp(M, s * 0.72, 2.40, -2.990, 0.23, 0.080, 0.060, BLUE, s > 0 ? 1 : 0, -1);
    M.box(s * 0.94, 0.36, 0.325, 0.14, 0.05, 2.27, C.plastic, { ch: 0.015 }); if (!M.far) M.tiled([s * 0.945, 0.387, 0.325], [0, 0, s], [s, 0, 0], 2.21, 0.10, C.alloyStep, "checker", 0.1); mudFlap(M, s * 0.85, 0.28, -2.20, 0.25, 0.26);
  });
  both((s) => { for (const z of [-0.10, -1.75]) sceneLight(M, s * (hw(2.10, z) - 0.066), 2.245, z, 0.30, s); }); sceneLight(M, 0, 2.425, -2.972, 0.46, 0); dome(M, 0, 2.545, -2.55, 0.05);
  tailStack(M, 0.888, 1.08, -2.972, 0.088, 0.60);
  bumper(M, -3.02, 0.40, 0.56, 0.97, 0.30, C.plastic, -1); if (!M.far) M.tiled([0, 0.5645, -2.955], [-1, 0, 0], [0, 0, 1], 1.5, 0.11, C.alloyStep, "checker", 0.11);
  // rear doors: glass, chevrons, writing
  const doorsOut = M.back; both((s) => { M.back = doorsOut; paneSeal(M, "B", [[s * 0.13, 1.47], [s * 0.71, 1.47], [s * 0.71, 1.97], [s * 0.13, 1.97]], 0.034, { miss: 2.96 }); M.back = null; M.decals(2, () => M.line("B", [[s * 0.835, 0.60], [s * 0.835, 2.315], [s * 0.01, 2.315]], 0.019, C.gap, "gap", { miss: 2.96 })); }); M.back = doorsOut;
  M.onPlane(2.964, () => chevrons(M, 0.012, 0.83, 0.64, 1.40, C.reflRed, C.reflYellow)); M.decals(3, () => { M.text("B", "AMBU", -0.375, 2.065, 0.125, INK, { miss: 2.966, gap: 3 }); M.text("B", "LANCE", 0.395, 2.065, 0.125, INK, { miss: 2.966, gap: 3 }); });
  M.on_(7, () => M.decals(2, () => M.line("B", [[0, 0.61], [0, 2.31]], 0.026, C.gap, "gap", { miss: 2.966, lift: 0.004 }))); M.onPlane(3.022, () => numberPlate(M, "B", 0, 0.485, "A1"));
  M.flat().box(0, 2.64, -1.2, 0.46, 0.09, 0.62, C.trim, { ch: 0.03, tx: 0.86, tz: 0.9 }); aerial(M, 0.45, 2.60, 0.2, 0.34); aerial(M, -0.45, 2.60, -0.4, 0.26);
  lightBar(M, 2.625, 0.92, 1.52, [BLUE, BLUE, CLEAR, BLUE, BLUE], { d: 0.30 }); mirrorPod(M, doors[0], 0.965, 1.70, 1.86, { w: 0.21, h: 0.34, deep: 0.13, arm: 0.07, n: 16 });
  for (const [b, x, z] of [[1, 1, S.axF], [2, -1, S.axF], [3, 1, S.axR], [4, -1, S.axR]]) wheel(M, b, x * S.track / 2, S.wheelR, z, 0.235, { rimR: 0.21, style: "steel", rim: C.rim, nuts: 6 });
}
C.roomFloor = tinted(C.floor, { r: 0.10, g: 0.13, b: 0.16, rough: 0.5 });
/** Slim side flasher under the roof edge. */
function flasher2(M, s, x, y, z, n) { M.flat().box(s * (x + 0.004), y, z, 0.022, 0.05, 0.16, C.blackGloss, { ch: 0.005 }); M.box(s * (x + 0.014), y, z, 0.012, 0.036, 0.142, C.bucketDark); if (M.far) M.box(s * (x + 0.02), y, z, 0.004, 0.03, 0.13, beacon(BLUE, n)); else M.decals(1, () => M.sheet([s * (x + 0.0215), y, z], [0, 0, -s], [0, 1, 0], 0.136, 0.032, beacon(BLUE, n), "beacon", { crop: [0, 0, 1, 0.34] })); }

// ---------------------------------------------------------------- 4. rescue truck
/**
 * What stands in the lockers, cut out of the two photographs: [u0, v0, u1, v1] in the picture, how far it stands off the back wall, the paint of its sides,
 * and how it bulges: "v" about an upright axis, "h" about a lying one.
 */
const STUFF = {
  lockA: { shelves: [0.212, 0.425, 0.675], back: [], things: [
    [0.03, 0.045, 0.98, 0.203, 0.12], [0.47, 0.088, 0.735, 0.182, 0.24, "aluDull", "h"], [0.03, 0.238, 0.98, 0.413, 0.12], [0.47, 0.29, 0.735, 0.378, 0.24, "aluDull", "h"],
    [0.05, 0.452, 0.245, 0.662, 0.32, "deepRed", "h"], [0.28, 0.452, 0.47, 0.662, 0.32, "cable", "h"], [0.51, 0.445, 0.955, 0.655, 0.30, "ink"],
    [0.035, 0.725, 0.415, 0.825, 0.27, "orange"], [0.015, 0.825, 0.435, 0.982, 0.33, "orange"], [0.45, 0.722, 0.54, 0.975, 0.25, "plantYellow", "v"], [0.56, 0.738, 0.66, 0.975, 0.25, "orange", "v"],
    [0.69, 0.690, 0.99, 0.742, 0.14], [0.703, 0.742, 0.818, 0.985, 0.26, "red", "v"], [0.858, 0.742, 0.972, 0.985, 0.26, "red", "v"]] },
  lockB: { shelves: [0.405, 0.630, 0.805], back: [0.57, 0.0, 1.0, 0.395], cone: true, things: [
    [0.225, 0.178, 0.565, 0.392, 0.30, "wood"], [0.0, 0.422, 0.435, 0.618, 0.33, "sack"], [0.452, 0.432, 0.712, 0.618, 0.35, "crate"], [0.732, 0.432, 0.99, 0.618, 0.31, "crate"],
    [0.03, 0.655, 0.53, 0.796, 0.28, "bayBack", "h"], [0.578, 0.652, 0.99, 0.796, 0.34, "crate"], [0.015, 0.828, 0.985, 0.965, 0.34, "orange", "h"]] },
};
Object.assign(C, { wood: tinted(C.white, { dirt: 0, r: 0.42, g: 0.26, b: 0.12, rough: 0.9, ao: 0.6 }), sack: tinted(C.white, { dirt: 0, r: 0.45, g: 0.41, b: 0.35, rough: 0.95, ao: 0.6 }), crate: tinted(C.white, { dirt: 0, r: 0.17, g: 0.20, b: 0.23, rough: 0.6, ao: 0.6 }) });
function shelves(M, s, X, z, w, y0, h, pic, crop = [0, 0, 1, 1]) {
  const D = 0.44, xi = X - D, R = [0, 0, -s], U = [0, 1, 0], S = STUFF[pic], out = s > 0 ? "x" : "X", zAt = (u) => z - s * w * ((u - crop[0]) / (crop[2] - crop[0]) - 0.5), yAt = (v) => y0 + h * (1 - (v - crop[1]) / (crop[3] - crop[1]));
  const cut = (x, u0, v0, u1, v1) => M.sheet([s * x, (yAt(v0) + yAt(v1)) / 2, (zAt(u0) + zAt(u1)) / 2], R, U, Math.abs(zAt(u1) - zAt(u0)), yAt(v0) - yAt(v1), C.locker, pic, { crop: [u0, v0, u1, v1] });
  M.flat().sheet([s * xi, y0 + h / 2, z], R, U, w, h, C.bayBack);
  if (S.back.length) { const y = yAt(S.back[3]); M.sheet([s * (xi + 0.004), (y + y0 + h) / 2, z], R, U, w, y0 + h - y, C.bayWall); cut(xi + 0.008, ...S.back); }
  for (const v of S.shelves) if (v < crop[3] - 0.02) M.box(s * (xi + 0.20), yAt(v), z, 0.40, 0.024, w - 0.004, C.alu, { skip: "zZ" + out });
  if (S.cone) { const y = yAt(0.392), H = yAt(0.045) - y, x = s * (xi + 0.20), zc = zAt(0.105), a = 0.088 * w / 0.9; M.smooth().lathe(x, y, zc, "y", [[a, 0], [a, H * 0.28], [a * 0.72, H * 0.47], [a * 0.52, H * 0.63], [a * 0.36, H * 0.80], [a * 0.16, H]], 8, (i) => (i === 2 || i === 4 ? C.reflWhite : C.orange)); M.flat(); }
  for (const [u0, v0, u1, v1, d, pt, bulge] of S.things) {
    if (v1 > crop[3] + 0.01) continue;
    const W = Math.abs(zAt(u1) - zAt(u0)), H = yAt(v0) - yAt(v1), side = C[pt] && tinted(C[pt], { dirt: 0, ao: 0.55, rough: 0.7 });
    if (!bulge) { cut(xi + d, u0, v0, u1, v1); if (side) M.box(s * (xi + d / 2), (yAt(v0) + yAt(v1)) / 2, (zAt(u0) + zAt(u1)) / 2, d, H, W, side, { skip: "xXy" }); continue; }
    const n = 6, up = bulge === "v", r = Math.min((up ? W : H) / 2, d), P = [];
    for (let i = 0; i <= n; i++) { const a = (i / n - 0.5) * 2.9, t = 0.5 + 0.5 * Math.sin(a) / Math.sin(1.45); P.push([xi + d - r * (1 - Math.cos(a)), up ? mix(u0, u1, t) : mix(v0, v1, t)]); }
    M.smooth(); for (let i = 0; i < n; i++) { const [xa, a] = P[i], [xb, b] = P[i + 1], q = up ? [[xa, a, v1], [xb, b, v1], [xb, b, v0], [xa, a, v0]] : [[xb, u0, b], [xb, u1, b], [xa, u1, a], [xa, u0, a]]; M.quad(...q.map(([x, u, v]) => [s * x, yAt(v), zAt(u)]), C.locker, ...q.map(([, u, v]) => M.uv(pic, u, v))); }
    M.flat(); for (const e of up ? [0] : [0, 1]) for (let i = 1; i < n; i++) { const at = ([x, c]) => (up ? [s * x, yAt(v0), zAt(c)] : [s * x, yAt(c), zAt(e ? u1 : u0)]), t = [at(P[0]), at(P[i]), at(P[i + 1])]; if (up ? s > 0 : (s > 0) === !e) t.reverse(); M.tri(...t, side); }
  }
}
/** A locker behind a roller shutter, 0.44 m deep: shelves with their things, side walls, slats that roll up, a bar with a strap. */
function locker(M, s, X, z, w, y0, pic, crop) {
  const y1 = SHUTTER_TOP, h = y1 - y0, yc = (y0 + y1) / 2, x = s * X, R = [0, 0, -s], U = [0, 1, 0];
  if (M.far) { M.flat().sheet([x - s * 0.02, yc, z], R, U, w, h, C.aluDull); return; }
  shelves(M, s, X, z, w, y0, h, pic, crop);
  for (const e of [1, -1]) M.sheet([s * (X - 0.22), yc, z + e * w / 2], [-e, 0, 0], U, 0.44, h, C.bay); M.sheet([s * (X - 0.22), y0, z], [0, 0, 1], [1, 0, 0], w, 0.44, C.ribPlate, "rib", { crop: [0, 0, 0.5, 1] }); M.sheet([s * (X - 0.22), y1, z], [0, 0, 1], [-1, 0, 0], w, 0.44, C.bay);
  // side channels and frame
  for (const e of [1, -1]) M.box(x - s * 0.004, yc, z + e * (w / 2 + 0.018), 0.022, h + 0.07, 0.036, C.alu, { ch: 0.004 }); M.box(x - s * 0.004, y1 + 0.017, z, 0.022, 0.034, w + 0.072, C.alu, { ch: 0.004 }); M.box(x - s * 0.002, y0 - 0.017, z, 0.026, 0.034, w + 0.072, C.alu, { ch: 0.004 });
  // the shutter
  const xs = x - s * 0.022; M.tiled([xs, yc + 0.03, z], R, U, w, h - 0.06, C.slat, "slat", 0.075); M.tiled([xs - s * 0.016, yc, z], [0, 0, s], U, w, h, C.slatSeal, "slat", h);
  M.box(xs + s * 0.004, y0 + 0.035, z, 0.030, 0.066, w - 0.004, C.slatBar, { ch: 0.006 }); M.box(xs + s * 0.026, y0 + 0.045, z, 0.016, 0.026, 0.34, C.slatBar, { ch: 0.006 }); for (const e of [1, -1]) M.box(xs + s * 0.018, y0 + 0.045, z + e * 0.15, 0.022, 0.034, 0.03, C.slatBar);
}
export function rescueTruck(M, S) {
  const zN = 3.27, arches = [{ z: S.axF, y: 0.39, r: 0.445, m: 0.03, mr: 0.02, xi: 0.70 }], doors = [{ front: 2.24, rear: 1.16, y: 0.58, row: 1, top: 2.05, left: 5, right: 6, pane: 0 }], own = LOOK.truck, W = own.body, INK = own.letter;
  M.zones = doors;
  const v = van(M, S, { F: 2.70, zN, zEnd: 1.03, doors, arches, W, hood: 0.02, fire: 2.48, dash: 2.17, stations: [2.24, 1.16],
    levels: [{ y: 1.40, zF: 2.470, zR: 1.03, w: 0.974 }, { y: 1.50, zF: 2.385, zR: 1.03, w: 0.970 }, { y: 1.76, zF: 2.165, zR: 1.03, w: 0.955 }, { y: 2.02, zF: 1.945, zR: 1.03, w: 0.934 }, { y: 2.15, zF: 1.830, zR: 1.03, w: 0.920 }, { y: 2.22, zF: 1.760, zR: 1.03, w: 0.908 }], glass: [1, 3], screenTop: 4, roof: { r: 0.11, crown: 0.032, b: 0.1 }, posts: [1.12], panes: ["door"] }), { sh, up } = v;
  rocker(M, sh, S.axF - 0.47, 1.03, { y0: 0.38, y1: 0.575, out: 0.010 }); underbody(M, 1.2, 0.30, 0.50, 1.0, 3.0, [{ z: S.axF, r: 0.48 }], 0.90); vanCab(M, S, v, 1.055, "recovery", "white");
  sides((f, d) => { shut(M, f, [[d * 2.24, 1.42], [d * 2.24, 0.842], [d * (S.axF - 0.465), 0.842], [d * (S.axF - 0.465), 0.585], [d * 1.16, 0.585], [d * 1.16, 2.045], [d * 1.72, 2.045]]); grip(M, f, d * 1.32, 1.13, 0.22); mud(M, f, d * 1.41, 0.64, 0.55, 0.30, d); marker(M, f, d * 2.78, 0.88, 0.03, "roundAmber", C.lensTurnPic); M.decals(3, () => { M.text(f, "R1", d * 1.86, 1.245, 0.13, INK, { gap: 2 }); M.text(f, LOOK.circuit, d * 1.72, 1.165, 0.050, INK, { gap: 1, fit: 0.84 }); }); M.decals(1, () => { M.rect(f, d * 1.70, 1.045, 1.06, 0.11, C.reflYellow, { cut: 2 }); M.rect(f, d * 2.46, 1.045, 0.42, 0.11, C.reflYellow, { cut: 2 }); }); });
  shut(M, "H", [[-0.84, -2.54], [-0.82, -2.76], [-0.76, -2.93], [-0.64, -3.04], [-0.36, -3.10], [0.36, -3.10], [0.64, -3.04], [0.76, -2.93], [0.82, -2.76], [0.84, -2.54]], { miss: 1.2 }); M.decals(3, () => M.text("H", "RESCUE", 0, -2.89, 0.15, INK, { miss: 1.2, gap: 2, cut: 2 })); 
  vanFace(M, v, 1, "R1"); M.shell(0); glazing(M, up, v.g, { wipers: [[[0.58, 1.44], [0.38, 1.68], 1.1], [[-0.10, 1.44], [-0.30, 1.68], 1.1]], cowl: [v.bonnet, 0.09], len: 0.6 });
  // locker body: posts, sills and roof rail round the bays, chamfered corners, a skirt cut away over the wheels
  const X = 1.092, z1 = 0.98, z0 = -3.28, yb = 0.62, yt = 2.74, aw = S.axR, k = 0.045, bays = [[0.38, 0.98, 0.74, "lockA"], [-0.66, 0.90, 0.74, "lockB"], [aw, 1.02, 1.20, "lockA", [0, 0, 1, 0.66]], [-2.80, 0.80, 0.74, "lockB"]];
  both((s) => {
    const Q = (za, zb, ya, yc, pt = W) => { if (za - zb < 0.004 || yc - ya < 0.004) return; const q = [[s * X, ya, za], [s * X, ya, zb], [s * X, yc, zb], [s * X, yc, za]]; if (s < 0) q.reverse(); M.flat().quad(...q, pt); };
    const g = 0.036, holes = bays.map(([z, w, y]) => [z + w / 2 + g, z - w / 2 - g, y - 0.034]).sort((a, b) => b[0] - a[0]), wheelY = (z) => { const q = Math.abs(z - aw), r = 0.58; return q < r ? Math.max(yb, 0.42 + Math.sqrt(r * r - q * q)) : yb; };
    let z = z1 - k; for (const [a, b, y] of holes) { Q(z, a, yb, SHUTTER_TOP + 0.034); const n = Math.abs((a + b) / 2 - aw) < 0.1 ? 16 : 1; for (let i = 0; i < n; i++) { const p = mix(a, b, i / n), q = mix(a, b, (i + 1) / n), yp = wheelY(p), yq = wheelY(q); const c = [[s * X, yp, p], [s * X, yq, q], [s * X, y, q], [s * X, y, p]]; if (s < 0) c.reverse(); M.quad(...c, W); } z = b; } Q(z, z0 + k, yb, SHUTTER_TOP + 0.034); Q(z1 - k, z0 + k, SHUTTER_TOP + 0.034, yt - k);
    M.smooth(); const cor = (zc, dz) => [0, 30, 60, 90].map((a) => { const c = Math.cos(a * Math.PI / 180) * k, e = Math.sin(a * Math.PI / 180) * k; return [[s * (X - k + c), yb, zc + dz * e], [s * (X - k + c), yt - k, zc + dz * e]]; }); M.loft(cor(z1 - k, 1), W, { flip: s < 0 }); M.loft(cor(z0 + k, -1), W, { flip: s > 0 });
    M.loft([0, 30, 60, 90].map((a) => { const c = Math.cos(a * Math.PI / 180) * k, e = Math.sin(a * Math.PI / 180) * k; return [[s * (X - k + c), yt - k + e, z1 - k], [s * (X - k + c), yt - k + e, z0 + k]]; }), W, { flip: s < 0 }); M.flat();
    for (const b of bays) locker(M, s, X, ...b);
  });
  M.flat().quad([X - k, yt, z1 - k], [X - k, yt, z0 + k], [-(X - k), yt, z0 + k], [-(X - k), yt, z1 - k], W); M.quad([-X + k, yb, z1], [X - k, yb, z1], [X - k, yt - k, z1], [-X + k, yt - k, z1], W); M.quad([X - k, yt - k, z1], [X - k, yt, z1 - k], [-X + k, yt, z1 - k], [-X + k, yt - k, z1], W); M.quad([X - k, yt, z0 + k], [X - k, yt - k, z0], [-X + k, yt - k, z0], [-X + k, yt, z0 + k], W);
  M.box(0, 0.56, -0.9, 1.0, 0.24, 4.6, C.chassis); M.box(0, 1.66, -1.15, 1.28, 2.0, 4.0, C.well, { skip: "Y" }); if (!M.far) M.quad([X - 0.06, yb + 0.02, z1 - 0.02], [-X + 0.06, yb + 0.02, z1 - 0.02], [-X + 0.06, yb + 0.02, z0 + 0.02], [X - 0.06, yb + 0.02, z0 + 0.02], C.well);
  M.shell(0);
  sides((f, d, s) => {
    M.decals(1, () => M.rect(f, d * -1.15, 2.555, 4.10, 0.215, C.reflYellow, { miss: X })); M.decals(3, () => M.text(f, LOOK.service, d * -1.15, 2.487, 0.142, C.letterRed, { miss: X, gap: 4, fit: 3.7 }));
    M.smooth(); const lip = [], well = [], nn = M.far ? 6 : 16; for (let i = 0; i <= nn; i++) { const t = (i / nn) * Math.PI, c = Math.cos(t), q = Math.max(0, Math.sin(t)), P = (r, xx) => [s * xx, Math.max(yb - 0.02, 0.42 + q * r), aw + c * r]; lip.push([P(0.535, X - 0.06), P(0.535, X + 0.030), P(0.545, X + 0.036), P(0.59, X + 0.036), P(0.605, X + 0.026), P(0.605, X - 0.004)]); well.push([P(0.55, X - 0.01), P(0.55, 0.50)]); }
    M.loft(lip, C.plastic, { flip: s < 0 }); M.loft(well, C.well, { flip: s < 0 }); M.flat(); M.sheet([s * 0.52, 0.80, aw], [0, 0, -s], [0, 1, 0], 1.1, 0.40, C.well);
    for (const z of [0.93, -1.17, -3.22]) { M.box(s * (X + 0.005), 2.415, z, 0.02, 0.045, 0.10, C.lensTurn, { ch: 0.005 }); marker(M, f, d * z, 0.67, 0.028, "roundAmber", C.lensTurnPic, X); }
    sticker(M, f, d * -2.33, 1.45, 0.075, "extinguisher", { miss: X }); sticker(M, f, d * -0.16, 1.45, 0.075, "aid", { miss: X }); sticker(M, f, d * -1.175, 1.45, 0.075, "ears", { miss: X });
    mud(M, f, d * -2.62, 0.70, 0.56, 0.30, d, { miss: X });
    M.box(s * 0.98, 2.80, 0.80, 0.18, 0.02, 0.26, C.plastic); cornerLamp(M, s * 0.98, 2.835, 0.80, 0.17, 0.085, 0.24, BLUE, s > 0 ? 0 : 1); M.box(s * 0.98, 2.80, -3.12, 0.18, 0.02, 0.26, C.plastic); cornerLamp(M, s * 0.98, 2.835, -3.12, 0.17, 0.085, 0.24, BLUE, s > 0 ? 1 : 0);
    M.box(s * 0.95, 0.42, 1.42, 0.15, 0.05, 0.48, C.plastic, { ch: 0.012 }); if (!M.far) M.tiled([s * 0.955, 0.4465, 1.42], [0, 0, s], [s, 0, 0], 0.46, 0.10, C.alloyStep, "checker", 0.11);
    mudFlap(M, s * 0.93, 0.30, -2.32, 0.42, 0.34);
  });
  both((s) => { for (const z of [0.38, -1.66]) sceneLight(M, s * (X + 0.012), 2.700, z, 0.46, s); wedge(M, s * 1.00, 0.49, -0.13, 1, 0.9); wedge(M, s * 1.00, 0.49, -0.36, -1, 0.9); if (!M.far) M.box(s * 1.00, 0.48, -0.245, 0.12, 0.016, 0.50, C.chassis); }); sceneLight(M, 0, 2.678, -3.290, 0.60, 0); dome(M, 0.62, 2.745, -3.10, 0.055);
  tailStack(M, 1.0, 0.95, -3.292, 0.115, 0.44);
  // tail: roller shutter between chevron panels, step, ladder up the side
  M.flat(); const tq = (x0, x1, y0, y1, pt) => M.quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], pt); tq(0.69, X - k, yb, yt - k, W); tq(-X + k, -0.69, yb, yt - k, W); tq(-0.69, 0.69, yb, 0.88, W); tq(-0.69, 0.69, 2.44, yt - k, W);
  if (M.far) tq(-0.69, 0.69, 0.88, 2.44, C.aluDull); else {
    M.tiled([0, 1.69, z0 + 0.03], [-1, 0, 0], [0, 1, 0], 1.34, 1.44, C.slatFix, "slat", 0.075); for (const e of [1, -1]) M.box(e * 0.68, 1.66, z0 + 0.002, 0.036, 1.58, 0.05, C.alu, { ch: 0.004 }); M.box(0, 2.43, z0 + 0.002, 1.39, 0.034, 0.05, C.alu, { ch: 0.004 }); M.box(0, 0.895, z0 + 0.002, 1.39, 0.034, 0.05, C.alu, { ch: 0.004 }); M.box(0, 0.95, z0 + 0.01, 1.32, 0.07, 0.03, C.ink, { ch: 0.006 }); M.box(0, 0.962, z0 - 0.018, 0.42, 0.026, 0.016, C.ink, { ch: 0.006 });
    M.smooth().tube([[-0.86, 1.18, z0], [-0.86, 1.18, z0 - 0.045], [-0.86, 2.3, z0 - 0.045], [-0.86, 2.3, z0]], 0.013, C.alu, 7); M.flat();
  }
  M.shell(0); M.decals(3, () => M.text("T", "R1", 0, -3.21, 0.24, INK, { miss: 2.74, gap: 4 })); chevrons(M, 0.705, 1.045, 1.18, 2.66, C.reflRed, C.reflYellow, { miss: 3.28 }); M.decals(3, () => M.text("B", "RESCUE", 0, 2.492, 0.118, INK, { miss: 3.28, gap: 5 })); numberPlate(M, "B", 0.42, 0.775, "R1", { miss: 3.28 }); sticker(M, "B", -0.42, 0.76, 0.14, "keepClear", { miss: 3.28 });
  M.box(0, 0.56, -3.36, 2.10, 0.12, 0.22, C.chassis, { ch: 0.015 }); if (!M.far) M.tiled([0, 0.6215, -3.36], [-1, 0, 0], [0, 0, 1], 2.06, 0.20, C.alloyStep, "checker", 0.10); M.decals(1, () => M.sheet([0, 0.56, -3.4715], [-1, 0, 0], [0, 1, 0], 2.0, 0.07, C.reflWhite)); if (!M.far) M.decals(2, () => M.sheet([0, 0.56, -3.4725], [-1, 0, 0], [0, 1, 0], 2.0, 0.07, C.stripeRed, "diag", { crop: [0, 0, 0.9, 1] }));
  // roof: rail, ladder, box, floodlight mast
  both((s) => { M.smooth().tube([[s * 1.0, 2.74, 0.5], [s * 1.0, 2.80, 0.45], [s * 1.0, 2.80, -2.75], [s * 1.0, 2.74, -2.8]], 0.016, C.alu, 6); M.flat().box(s * 0.22 - 0.40, 2.83, -1.2, 0.045, 0.07, 3.5, C.alu, { ch: 0.008 }); }); if (!M.far) for (let i = 0; i < 9; i++) M.box(-0.40, 2.83, -2.75 + i * 0.40, 0.42, 0.03, 0.03, C.alu);
  M.box(0.42, 2.86, -1.55, 0.62, 0.22, 1.5, C.aluDull, { ch: 0.02 }); if (!M.far) for (const z of [-1.1, -2.0]) M.box(0.42, 2.975, z, 0.64, 0.012, 0.05, C.ink); M.smooth().cyl(0.62, 2.83, 0.40, 0.045, 0.20, "y", C.black, 10); workLight(M, 0.45, 2.96, 0.40, 0.30, 0.15); workLight(M, 0.79, 2.96, 0.40, 0.30, 0.15);
  lightBar(M, 2.375, 1.36, 1.44, [BLUE, BLUE, AMBER, BLUE, BLUE], { d: 0.28 }); mirrorPod(M, doors[0], 0.965, 1.70, 2.09, { w: 0.21, h: 0.34, deep: 0.13, arm: 0.07, n: 16 });
  for (const [b, x, z] of [[1, 1, S.axF], [2, -1, S.axF]]) wheel(M, b, x * S.track / 2, S.wheelR, z, 0.235, { rimR: 0.215, style: "steel", rim: C.rimWhite }); for (const [b, x] of [[3, 1], [4, -1]]) wheel(M, b, x * (S.track / 2 + 0.06), S.wheelR, S.axR, 0.225, { rimR: 0.215, style: "steel", rim: C.rimWhite, dual: 0.26 });
}

// ---------------------------------------------------------------- 5. crane flatbed
export function craneFlatbed(M, S) {
  const y0 = 0.62, zF = 4.22, zR = 2.32, W = 1.12, D = { front: 3.94, rear: 2.92, y: 0.86, left: 5, right: 6, pane: 0, foot: 2, low: 3 }, own = LOOK.crane, O = own.body, INK = own.letter;
  const arch = { z: S.axF, y: 0.42, r: 0.55 }, low = (z) => { const q = Math.abs(z - arch.z); return q < arch.r ? Math.max(y0, arch.y + Math.sqrt(arch.r * arch.r - q * q)) : y0; };
  M.zones = [D];
  const g = { levels: [{ y: y0, zF: zF - 0.05, zR, w: W - 0.02 }, { y: 0.86, zF, zR, w: W }, { y: 1.02, zF: zF + 0.004, zR, w: W }, { y: 1.53, zF: zF - 0.004, zR, w: W }, { y: 1.60, zF: zF - 0.018, zR, w: W - 0.004 }, { y: 1.98, zF: zF - 0.095, zR, w: W - 0.022 }, { y: 2.33, zF: zF - 0.17, zR, w: W - 0.045 }, { y: 2.55, zF: zF - 0.225, zR, w: W - 0.065 }], glass: [4, 6], roof: { r: 0.17, crown: 0.035, f: 1.7, b: 0.5 }, front: { x: 0.18, z: 0.235 }, rear: { x: 0.05, z: 0.05 }, bow: 0.045, bowR: 0, posts: [2.88], post: 0.08, panes: ["door"], doors: [D], back: false, frame: O, framePaint: O, frameW: 0.055, paint: (i, j) => (i < 2 && j >= 6 && j < 9 ? null : i === 0 ? C.plastic : j < 5 && (i === 3 || i === 6) ? C.blackGloss : O) }, up = upper(M, g), rows = up.rows;
  // the wing round the wheel, partly door, partly body
  both((s) => {
    const zs = new Set([3.94, 2.92, zR + 0.05]); for (let k = 0; k <= 18; k++) zs.add(arch.z + Math.cos((k / 18) * Math.PI) * arch.r); for (const q of [3.38, 2.72]) zs.add(q); const Z = [...zs].filter((z) => z <= 3.94 + 1e-6 && z >= zR + 0.05).sort((a, b) => b - a), wx = (y) => (y < 0.86 ? mix(W - 0.02, W, (y - y0) / 0.24) : W);
    const strip = (a, b, ya, yb2, yc, bone, pt) => { if (yc - Math.min(ya, yb2) < 0.003) return; const q = [[s * wx(ya), ya, a], [s * wx(yb2), yb2, b], [s * wx(yc), yc, b], [s * wx(yc), yc, a]]; if (s < 0) q.reverse(); M.on_(bone, () => { M.flat().quad(...q, pt); if (bone && !M.far) { const w = q.map((v) => [v[0] - s * 0.055, v[1], v[2]]).reverse(); M.quad(...w, C.trim); } }); };
    for (let i = 0; i + 1 < Z.length; i++) { const a = Z[i], b = Z[i + 1], m = (a + b) / 2, la = low(a), lb = low(b); if (m > 2.92) { strip(a, b, Math.max(0.86, la), Math.max(0.86, lb), 1.02, s > 0 ? 5 : 6, O); strip(a, b, Math.min(0.86, la), Math.min(0.86, lb), 0.86, 0, C.plastic); } else strip(a, b, la, lb, 1.02, 0, O); }
    M.smooth(); const rr = [], well = [], n = M.far ? 6 : 18; for (let k = 0; k <= n; k++) { const t = Math.PI * mix(0.09, 0.91, k / n), c = Math.cos(t), q = Math.sin(t), P = (r, x) => [s * x, arch.y + q * r, arch.z + c * r]; rr.push([P(0.535, W - 0.05), P(0.535, W + 0.040), P(0.545, W + 0.05), P(0.595, W + 0.05), P(0.615, W + 0.035), P(0.63, W - 0.01)]); well.push([P(0.55, W - 0.01), P(0.55, 0.55)]); } M.loft(rr, C.plastic, { flip: s < 0 }); M.loft(well, C.well, { flip: s < 0 }); M.flat(); M.sheet([s * 0.56, 0.70, arch.z], [0, 0, -s], [0, 1, 0], 1.12, 0.60, C.well);
  });
  M.flat().box(0, 0.86, 3.24, 1.10, 0.36, 1.80, C.well); M.box(0, 0.83, 3.80, 2.16, 0.10, 0.62, C.well); M.box(0, 0.80, -0.3, 0.86, 0.24, 7.6, C.chassis);
  M.shell(0);
  cabin(M, S, { w: 1.02, wf: 0.98, fire: 4.09, dash: { z: 3.70, y: 1.555, h: 0.46 }, foot: [4.10, 1.585], back: 2.40, wall: 0, belt: 1.60, frame: O, drive: 1, wheelBox: [3.42, 1.0, 0.54], reach: 0.47, tilt: 0.85, wheelR: 0.215, crew: "recovery", cap: "white" });
  if (!M.far) { const L = [[0.92, 1.02], [1.60, 1.09], ...g.levels.slice(5).map((l) => [l.y, l.w - 0.012]), [2.645, 0.93]]; for (let i = 0; i + 1 < L.length; i++) { const [y, x] = L[i], [t, b] = L[i + 1]; M.quad([-x, y, 2.40], [x, y, 2.40], [b, t, 2.40], [-b, t, 2.40], C.cabin); } lining(M, D, 1.046, 1.04, 1.52, 3.0, 3.88); doorIron(M, D, W, [1.10, 1.44], 1.22); }
  sides((f, d, s) => {
    shut(M, f, [[d * 3.93, 2.36], [d * 3.94, 0.87], [d * 3.39, 0.87]], { miss: W }); shut(M, f, [[d * 2.92, 0.98], [d * 2.92, 2.36], [d * 3.76, 2.36]], { miss: W }); grip(M, f, d * 3.10, 1.40, 0.24); M.decals(1, () => M.rect(f, d * 3.43, 1.075, 0.98, 0.045, C.reflYellow, { miss: W })); M.decals(3, () => { M.text(f, "RECOVERY", d * 3.44, 1.155, 0.125, INK, { miss: W, gap: 2 }); M.text(f, LOOK.circuit, d * 3.52, 1.315, 0.046, INK, { miss: W, gap: 1, fit: 0.70 }); M.text(f, "C1", d * 3.66, 1.395, 0.13, INK, { miss: W, gap: 2 }); }); bars(M, f, d * 2.60, 1.50, 0.36, 0.96, C.reflRed, C.reflWhite, 0.16, { miss: W }); marker(M, f, d * 4.0, 0.94, 0.03, "roundAmber", C.lensTurnPic, W);     M.box(s * 1.05, 0.52, 3.86, 0.22, 0.05, 0.34, C.aluDull, { ch: 0.01 }); if (!M.far) M.tiled([s * 1.05, 0.5465, 3.86], [0, 0, s], [s, 0, 0], 0.32, 0.20, C.alloyStep, "checker", 0.10); for (const e of [1, -1]) M.box(s * 1.0, 0.60, 3.86 + e * 0.15, 0.03, 0.16, 0.03, C.chassis);
    M.smooth().tube([[s * (W + 0.02), 1.12, 2.86], [s * (W + 0.045), 1.14, 2.86], [s * (W + 0.045), 2.02, 2.86], [s * (W + 0.0), 2.04, 2.86]], 0.014, C.ink, 7); M.flat();
  });
  // face
  const scr = [4, 5, 6].map((i) => [rows[i][2][0], rows[i][0][1]]); if (!M.far) paneSeal(M, "F", [...scr, ...scr.slice().reverse().map(([x, y]) => [-x, y])], 0.04, { miss: zF }); for (const x of [0.60, -0.22]) wiper(M, [x, 1.545], [x - 0.12, 1.82], 0.74, zF, 1.05);
  const gr = [[-0.84, 0.98], [0.84, 0.98], [0.84, 1.385], [-0.84, 1.385]]; M.decals(2, () => M.patch("F", gr, C.meshInk, { cell: "mesh", cut: 8, cutV: 2, miss: zF, lift: 0.002, uv: [[0, 0.1894], [1.6, 0.1894], [1.6, 0.1506], [0, 0.1506]] })); M.frame("F", gr, 0.034, 0.026, C.plastic, { miss: zF, step: 0.3 }); for (let k = 0; k < 4; k++) M.frame("F", [[-0.82, 1.05 + k * 0.085], [0.82, 1.05 + k * 0.085]], 0.040, 0.026, k === 3 ? C.chrome : C.plastic, { miss: zF, step: 0.3, open: true });
  bumper(M, zF + 0.10, 0.46, 0.90, W + 0.01, 0.42, C.plastic); M.onPlane(zF + 0.104, () => numberPlate(M, "F", 0, 0.60, "C1")); M.decals(2, () => M.sheet([0, 0.79, zF + 0.1015], [1, 0, 0], [0, 1, 0], 0.80, 0.12, C.meshInk, "louvre", { crop: [0, 0, 0.55, 1] }));
  both((s) => {
    flasher(M, s * 0.40, 1.44, zF + 0.012, 0.17, 0.045, AMBER, s > 0 ? 0 : 1);
    M.smooth().tube([[s * (W - 0.10), 2.40, 3.84], [s * (W + 0.17), 2.37, 4.08], [s * (W + 0.17), 1.72, 4.10], [s * (W - 0.02), 1.60, 4.00]], 0.016, C.ink, 7); M.flat();
  });
  lampBox(M, 0.80, 0.70, zF + 0.075, 0.44, 0.25, [[-0.10, 0.015, 0.082, 0.42], [0.075, 0.03, 0.055, 0.60]]); mirrorPod(M, { left: 0, right: 0 }, W + 0.02, 2.06, 4.09, { w: 0.21, h: 0.48, deep: 0.12, arm: 0.045 });
  M.decals(3, () => M.text("F", "RECOVERY", 0, 1.430, 0.070, INK, { miss: zF, gap: 2, fit: 0.58 })); aerial(M, 0.60, 2.70, 2.70, 0.55, 0.18); aerial(M, -0.60, 2.70, 2.66, 0.30, 0.08); dome(M, -0.30, 2.715, 2.60, 0.05); M.flat().box(0, 2.505, zF - 0.12, 1.74, 0.030, 0.24, C.shade, { ch: 0.012, rx: 0.32 }); both((s) => M.box(s * 0.78, 2.49, zF - 0.16, 0.04, 0.08, 0.14, C.ink));
  // deck
  const D0 = 1.62, D1 = -4.24, dy = 1.02, L = D0 - D1, zc = (D0 + D1) / 2; M.box(0, dy - 0.004, zc, 2.30, 0.10, L, C.deck); if (!M.far) M.tiled([0, dy + 0.0475, zc], [0, 0, 1], [1, 0, 0], L, 2.26, C.deckPlate, "checker", 0.113); for (let k = 0; k < (M.far ? 0 : 8); k++) M.box(0, dy + 0.052, D0 - 0.42 - k * 0.72, 2.18, 0.014, 0.05, C.steel, { skip: "y" });
  M.box(0, 1.46, D0 + 0.03, 2.30, 0.84, 0.045, O, { ch: 0.012 }); for (let k = -3; k <= 3; k++) M.box(k * 0.33, 1.46, D0 + 0.075, 0.05, 0.80, 0.03, O, { skip: "z", tz: 0.8 }); if (!M.far) { M.tiled([0, 1.60, D0 + 0.0065], [1, 0, 0], [0, 1, 0], 1.9, 0.46, C.meshInk, "mesh", 0.0385 * 2); M.smooth(); for (const s of [1, -1]) M.tube([[s * 1.12, 1.06, D0 + 0.03], [s * 1.12, 1.90, D0 + 0.03], [0, 1.905, D0 + 0.03]], 0.026, O, 7); M.flat(); }
  if (!M.far) { // straps, slings and chains on hooks, the name of the place, bars that say how wide it is
    const z = D0 + 0.006; M.decals(1, () => { M.tiled([0, 1.735, z], [-1, 0, 0], [0, 1, 0], 2.06, 0.23, C.guard, "mesh", 0.0385 * 2); M.sheet([0, 1.575, z], [-1, 0, 0], [0, 1, 0], 2.10, 0.012, C.steel); M.sheet([0.42, 1.480, z], [-1, 0, 0], [0, 1, 0], 1.16, 0.13, C.ink); });
    M.decals(3, () => M.words([0.42, 1.462, z - 0.001], [-1, 0, 0], [0, 1, 0], LOOK.circuit || "RECOVERY", 0.070, C.letterWhite, 1.06)); hung(M, -0.98, 1.560, z, [[C.strap, 0.40], [C.strapGreen, 0.36], [C.strap, 0.38], [C.strapBlue, 0.34], [C.steel, 0.42, 0.011], [C.steel, 0.36, 0.011]]);
    for (const s of [1, -1]) M.decals(1, () => M.sheet([s * 1.095, 1.46, z], [-1, 0, 0], [0, 1, 0], 0.075, 0.80, C.reflYellow)); for (const s of [1, -1]) M.decals(2, () => M.sheet([s * 1.095, 1.46, z - 0.001], [0, 1, 0], [s, 0, 0], 0.80, 0.075, { ...C.warn, code: CODE.LETTER }, "diag", { crop: [0, 0, 0.33, 1] }));
  }
  both((s) => {
    const f = s > 0 ? "L" : "R", d = s > 0 ? -1 : 1; M.box(s * 1.17, dy, zc, 0.055, 0.15, L, O, { ch: 0.012 }); for (let k = 0; k < (M.far ? 0 : 10); k++) M.sheet([s * 1.200, dy, D0 - 0.32 - k * 0.585], [0, 0, -s], [0, 1, 0], 0.30, 0.055, k % 2 ? C.reflWhite : C.reflRed); if (!M.far) for (let k = 0; k < 9; k++) M.box(s * 1.20, dy + 0.012, D0 - 0.612 - k * 0.585, 0.012, 0.085, 0.055, C.steel, { skip: s > 0 ? "xy" : "Xy" });
    // underslung lockers, wheel guards
    M.box(s * 0.92, 0.70, 0.62, 0.46, 0.46, 1.10, C.aluDull, { ch: 0.02 }); M.box(s * 0.92, 0.72, -2.90, 0.46, 0.40, 0.96, C.aluDull, { ch: 0.02 }); M.shell(0);
    if (!M.far) { for (const [zz, w, yy, h] of [[0.895, 0.50, 0.70, 0.40], [0.345, 0.50, 0.70, 0.40], [-2.90, 0.90, 0.72, 0.34]]) { shut(M, f, [[d * zz - w / 2, yy - h / 2], [d * zz + w / 2, yy - h / 2], [d * zz + w / 2, yy + h / 2], [d * zz - w / 2, yy + h / 2]], { closed: true, miss: 1.15 }); M.box(s * 1.158, yy + 0.09, zz, 0.018, 0.034, 0.12, C.ink); } sticker(M, f, d * -2.62, 0.63, 0.10, "bar", { miss: 1.15 }); sticker(M, f, d * 0.90, 0.60, 0.10, "extinguisher", { miss: 1.15 }); }
    M.smooth(); const w2 = [], nn = M.far ? 4 : 12; for (let k = 0; k <= nn; k++) { const t = mix(0.14, 0.86, k / nn) * Math.PI, c = Math.cos(t), q = Math.sin(t), P = (r, x) => [s * x, 0.42 + q * r, S.axR + c * r]; w2.push([P(0.47, 0.60), P(0.50, 0.60), P(0.50, 1.16), P(0.485, 1.185), P(0.45, 1.19), P(0.45, 1.175), P(0.47, 1.16), P(0.47, 0.60)]); } M.loft(w2, C.plastic, { flip: s < 0 }); M.flat(); mudFlap(M, s * 0.92, 0.30, S.axR - 0.60, 0.46, 0.34); if (!M.far) M.decals(1, () => M.sheet([s * 0.92, 0.30, S.axR - 0.612], [-1, 0, 0], [0, 1, 0.07], 0.30, 0.10, C.letterInk));
    for (let k = 0; k < 7; k++) lashRing(M, s * 1.165, dy + 0.076, D0 - 0.90 - k * 0.80); workLight(M, s * 0.98, 1.955, D0 + 0.01, 0.17, 0.10, -1); flasher(M, s * 1.10, 0.945, D1 - 0.020, 0.10, 0.034, AMBER, s > 0 ? 0 : 1, -1);
    M.box(s * 0.88, 0.84, D1 - 0.012, 0.44, 0.15, 0.04, C.plastic, { ch: 0.01 }); M.decals(1, () => M.sheet([s * 0.88, 0.84, D1 - 0.0335], [-1, 0, 0], [0, 1, 0], 0.42, 0.13, C.tail, "tailH"));
    // folded ramps
    M.box(s * 0.62, 1.12, -3.78, 0.42, 0.055, 0.66, C.steel, { ch: 0.012 }); if (!M.far) M.tiled([s * 0.62, 1.1485, -3.78], [0, 0, 1], [1, 0, 0], 0.64, 0.40, C.ribPlate, "rib", 0.2); for (const e of [1, -1]) M.box(s * 0.62 + e * 0.195, 1.155, -3.78, 0.02, 0.03, 0.66, C.steel);
  });
  M.smooth().cyl(-0.93, 0.70, -0.36, 0.23, 0.62, "z", C.alu, 16, { ch: 0.02 }); M.cyl(-1.0, 0.92, -0.20, 0.05, 0.05, "y", C.ink, 8); M.flat(); if (!M.far) { for (const z of [-0.18, -0.54]) M.box(-0.93, 0.70, z, 0.475, 0.475, 0.03, C.ink); M.smooth(); for (const [y, x] of [[0.60, 0.80], [0.60, 1.02]]) M.cyl(x, y + 0.02, -0.45, 0.10, 0.62, "z", C.ink, 12, { ch: 0.03 }); M.flat(); }
  M.box(0, 0.88, D1 - 0.004, 2.26, 0.20, 0.05, C.chassis, { ch: 0.01 }); M.shell(0); chevrons(M, 0, 0.64, 0.80, 0.965, C.reflRed, C.reflYellow, { miss: 4.28, size: 0.11 }); M.box(0, 0.50, D1 + 0.06, 2.2, 0.12, 0.10, C.chassis, { ch: 0.012 }); M.decals(1, () => { for (const s of [1, -1]) M.sheet([s * 0.68, 0.50, D1 + 0.0085], [-1, 0, 0], [0, 1, 0], 0.80, 0.07, C.reflRed); }); M.onPlane(4.232, () => numberPlate(M, "B", 0, 0.50, "C1")); M.box(0, 0.68, D1 + 0.01, 0.14, 0.14, 0.05, C.ink, { ch: 0.01 }); M.smooth().cyl(0, 0.68, D1 - 0.03, 0.035, 0.07, "y", C.steel, 10); M.flat();
  if (!M.far) { cones(M, 0.88, 1.075, 1.38, 4, 0.9); M.box(-0.80, 1.17, 1.34, 0.50, 0.20, 0.36, C.aluDull, { ch: 0.02 }); M.smooth().tube([[0.52, 1.10, 1.28], [0.36, 1.10, 1.40], [0.52, 1.10, 1.52], [0.68, 1.10, 1.40], [0.54, 1.12, 1.30], [0.40, 1.13, 1.40], [0.53, 1.13, 1.49]], 0.018, C.steel, 6); M.flat(); }
  // outriggers: the beam slides out, the leg comes down (bones 9 and 10); drawn squat, the bone stretches 2.33 times downward from y 0.80
  M.box(0, 0.80, 1.98, 1.90, 0.20, 0.30, C.chassis, { ch: 0.012 });
  both((s) => M.on_(s > 0 ? 9 : 10, () => { M.box(s * 0.76, 0.80, 1.98, 0.78, 0.066, 0.17, C.steel); M.box(s * 1.10, 0.695, 1.98, 0.13, 0.33, 0.15, C.red, { ch: 0.012 }); if (!M.far) { M.box(s * 1.169, 0.74, 1.98, 0.004, 0.05, 0.13, C.reflWhite); M.box(s * 1.169, 0.66, 1.98, 0.004, 0.05, 0.13, C.reflRed); } M.smooth().cyl(s * 1.10, 0.60, 1.98, 0.045, 0.24, "y", C.chrome, 12); M.cyl(s * 1.10, 0.482, 1.98, 0.135, 0.034, "y", C.black, 14, { ch: 0.006 }); M.flat(); }));
  craneArm(M, S.crane, own.arm);
  craneStand(M, S.crane, O);
  lightBar(M, 2.79, 3.30, 1.60, [AMBER, AMBER, CLEAR, AMBER, AMBER], { d: 0.28 }); beaconPot(M, 0.0, 2.755, 2.46, AMBER, 2, 0.07, 0.14); both((s) => workLight(M, s * 0.62, 2.60, 2.28, 0.20, 0.13, -1));
  for (const [b, x, z] of [[1, 1, S.axF], [2, -1, S.axF]]) wheel(M, b, x * S.track / 2, S.wheelR, z, 0.25, { rimR: 0.245, style: "steel", rim: C.rimWhite, nuts: 8 }); for (const [b, x] of [[3, 1], [4, -1]]) wheel(M, b, x * (S.track / 2 + 0.03), S.wheelR, S.axR, 0.24, { rimR: 0.245, style: "steel", rim: C.rimWhite, dual: 0.28, nuts: 8 });
}
/**
 * What the crew needs on both sides behind the cab: the control stand, a row of four levers under a hood (bones 18 to 21, linked across the truck, so
 * that both rows move) with the plate of symbols, the stop button and a lamp; the lid of the locker the strap comes out of (22 left, 23 right); two
 * steps up to the deck. rescue-rig.js and the hands of the crew rely on the measures in CRANE.stand, .locker and .climb of rescue-models.js.
 */
function craneStand(M, P, O) {
  const f = !M.far, S = P.stand, K = P.locker;
  both((s) => {
    M.flat().box(s * (S.x - 0.075), S.y - 0.10, S.z, 0.10, 0.30, 0.36, C.ink, { ch: 0.015 }); M.box(s * (S.x - 0.13), S.y - 0.30, S.z, 0.05, 0.36, 0.08, C.steel);
    if (f) {
      M.box(s * (S.x - 0.07), S.y + 0.378, S.z, 0.19, 0.006, 0.40, O); M.box(s * (S.x + 0.024), S.y + 0.362, S.z, 0.005, 0.034, 0.40, O, { rz: s * 0.25 }); for (const e of [1, -1]) M.box(s * (S.x - 0.07), S.y + 0.362, S.z + e * 0.199, 0.19, 0.034, 0.005, O); M.box(s * (S.x - 0.07), S.y + 0.347, S.z, 0.05, 0.010, 0.30, C.drlWork); for (const e of [1, -1]) M.box(s * (S.x - 0.12), S.y + 0.20, S.z + e * 0.182, 0.05, 0.31, 0.012, O); // the hood, a hand's height over the knobs
      M.box(s * (S.x - 0.022), S.y - 0.13, S.z, 0.008, 0.11, 0.31, C.letterWhite); for (let k = 0; k < 4; k++) M.box(s * (S.x - 0.016), S.y - 0.13, S.z + (1.5 - k) * S.pitch, 0.006, k & 1 ? 0.06 : 0.022, k & 1 ? 0.018 : 0.045, C.ink);
      M.box(s * (S.x - 0.018), S.y - 0.215, S.z - 0.12, 0.014, 0.055, 0.055, C.plantYellow); M.smooth().cyl(s * (S.x + 0.004), S.y - 0.215, S.z - 0.12, 0.021, 0.034, "x", C.red, 8); M.cyl(s * (S.x - 0.012), S.y - 0.215, S.z + 0.11, 0.014, 0.022, "x", C.lensTurnPic ?? C.plantYellow, 6); M.flat();
      M.fine(() => { M.smooth(); for (const e of [0.055, -0.035]) { M.cyl(s * (S.x - 0.012), S.y - 0.055, S.z + e, 0.030, 0.026, "x", C.chrome, 12); M.cyl(s * (S.x + 0.0015), S.y - 0.055, S.z + e, 0.025, 0.002, "x", C.white2, 12); } M.tube([[s * (S.x - 0.08), S.y - 0.24, S.z + 0.10], [s * (S.x - 0.07), S.y - 0.42, S.z + 0.08], [s * (S.x - 0.20), S.y - 0.56, S.z - 0.02]], 0.014, C.cable, 5); M.tube([[s * (S.x - 0.08), S.y - 0.24, S.z + 0.05], [s * (S.x - 0.08), S.y - 0.44, S.z + 0.04], [s * (S.x - 0.20), S.y - 0.60, S.z - 0.05]], 0.012, C.cable, 5); M.flat(); both((e) => M.box(s * (S.x + 0.0030), S.y - 0.052 + e * 0.003, S.z + 0.010 + e * 0.045, 0.002, 0.004, 0.018, C.red, { rx: 0.7 * e })); }); // two gauges, hoses down to the pump
    }
    M.box(s * 1.13, 0.30, P.climb.z, 0.16, 0.03, 0.34, C.aluDull); M.box(s * 1.15, 0.66, P.climb.z, 0.12, 0.03, 0.34, C.aluDull); for (const e of [1, -1]) M.box(s * 1.10, 0.64, P.climb.z + e * 0.165, 0.035, 0.72, 0.018, C.steel);
    if (f) for (const y of [0.3165, 0.6765]) M.tiled([s * 1.14, y, P.climb.z], [0, 0, s], [s, 0, 0], 0.31, 0.11, C.alloyStep, "checker", 0.08);
    M.on_(s > 0 ? 22 : 23, () => { M.box(s * (K.x + 0.010), K.y - 0.19, K.z, 0.016, 0.36, 0.46, C.aluDull, { ch: 0.005 }); if (f) M.box(s * (K.x + 0.024), K.y - 0.33, K.z, 0.012, 0.028, 0.10, C.ink); });
  });
  for (let k = 0; k < 4; k++) M.on_(18 + k, () => both((s) => { const z = S.z + (1.5 - k) * S.pitch; M.smooth().tube([[s * (S.x - 0.06), S.y, z], [s * (S.x + 0.015), S.y + 0.09, z], [s * S.knob[0], S.knob[1] - 0.02, z]], 0.007, C.steel, 4); M.cyl(s * S.knob[0], S.knob[1], z, 0.017, 0.045, "y", k === 3 ? C.red : C.ink, 7); M.flat(); }));
}
Object.assign(C, { rod: paint(0xdfe4e8, 0.06, 1, { dirt: 0 }), grease: tinted(C.mudCol, { r: 0.006, g: 0.005, b: 0.004, rough: 0.28, dirt: 0 }) });
/** Grease that has been pressed out of a joint and has run down the side plate. */
function greased(M, x, y, z, s) { M.decals(3, () => M.sheet([x + s * 0.0015, y - 0.05, z], [0, 0, -s], [0, 1, 0], 0.34, 0.24, C.grease, "mud")); }
/** Loader crane folded along the deck: post, column (11), main boom (12), jib (13), two extensions (14, 15), hook (16), slings (17). */
function craneArm(M, P, RED) {
  const f = !M.far; M.flat().box(0, 1.12, 1.98, 0.56, 0.44, 0.42, C.deepRed, { ch: 0.03 }); if (f) for (const [x, z] of [[0.24, 0.17], [-0.24, 0.17], [0.24, -0.17], [-0.24, -0.17]]) M.cyl(x, 1.35, 1.98 + z, 0.022, 0.03, "y", C.steel, 6); M.smooth().cyl(0, 1.44, 1.98, 0.17, 0.26, "y", C.steel, 18);
  M.on_(11, () => {
    M.flat().box(0, 1.98, 1.98, 0.34, 0.92, 0.36, RED, { ch: 0.03, tx: 0.88 }); if (!f) M.box(0.25, 1.86, 1.98, 0.16, 0.44, 0.26, C.ink); else { for (let k = 0; k < 6; k++) M.box(0.245, 1.87, 1.870 + k * 0.045, 0.14, 0.20, 0.040, k === 0 || k === 5 ? C.steel : C.galv, { ch: 0.006 }); M.box(0.20, 1.87, 1.98, 0.06, 0.24, 0.34, C.chassis); M.smooth(); for (let k = 0; k < 4; k++) { const z0 = 1.915 + k * 0.045; M.cyl(0.25, 1.76, z0, 0.013, 0.03, "y", C.brass, 6); M.tube([[0.25, 1.75, z0], [0.262, 1.62, z0 - 0.01], [0.235, 1.52, z0 - 0.02], [0.15, 1.46, z0 - 0.02]], 0.011, C.cable, 5); M.cyl(0.25, 1.98, z0, 0.013, 0.03, "y", C.brass, 6); M.tube([[0.25, 1.99, z0], [0.265, 2.12, z0 + 0.01], [0.235, 2.28, 1.95 + k * 0.03], [0.17 - k * 0.012, 2.45, 1.97 + k * 0.022]], 0.011, C.cable, 5); } M.flat(); } if (f) { for (let k = 0; k < 5; k++) { M.box(0.345, 1.98, 1.89 + k * 0.045, 0.05, 0.012, 0.012, C.steel); M.smooth().cyl(0.372, 1.98, 1.89 + k * 0.045, 0.013, 0.03, "x", k === 2 ? C.red : C.ink, 6); M.flat(); } M.smooth(); for (const o of [0, 0.045, 0.09]) M.tube([[-0.18, 1.60, 1.88 + o], [-0.24 - o * 0.3, 1.95, 1.84 + o], [-0.24, 2.25, 1.86 + o], [-0.15, 2.46, 1.92 + o]], 0.016, C.cable, 6); }
    M.smooth().cyl(0, P.shoulder[1], P.shoulder[2], 0.12, 0.44, "x", C.chassis, 16, { ch: 0.02 }); if (f) { M.cyl(0, P.shoulder[1], P.shoulder[2], 0.06, 0.475, "x", C.steel, 8, { ch: 0.006 }); } M.flat();
  });
  M.on_(12, () => { // main boom lies back along the deck, -Z
    const y = P.shoulder[1] + 0.02, z = P.shoulder[2] - P.main / 2; M.flat().box(0, y, z, 0.24, 0.32, P.main + 0.22, RED, { ch: 0.03 });
    if (f) for (const s of [1, -1]) { M.box(s * 0.120, y, z, 0.012, 0.20, P.main - 0.30, tinted(RED, { ao: 0.8 }), { ch: 0.004 }); M.decals(1, () => M.sheet([s * 0.1275, y - 0.035, z + 0.05], [0, 0, -s], [0, 1, 0], 1.1, 0.165, C.letterWhite)); M.decals(2, () => M.words([s * 0.129, y - 0.085, z + 0.05], [0, 0, -s], [0, 1, 0], "MAX 1200 KG", 0.085, C.letterInk)); M.decals(2, () => M.sheet([s * 0.1215, y - 0.02, P.shoulder[2] - 0.05], [0, 0, -s], [0, 1, 0], 0.15, 0.087, tinted(C.photo, { rough: 0.35 }), "keepClear")); greased(M, s * 0.1225, P.shoulder[1], P.shoulder[2] - 0.05, s); greased(M, s * 0.1225, P.elbow[1], P.elbow[2] + 0.04, s);
      M.fine(() => { M.smooth(); for (const o of [0, 0.030]) M.tube([[s * 0.128, y + 0.118 - o, P.shoulder[2] - 0.20], [s * 0.130, y + 0.118 - o, P.elbow[2] + 0.18]], 0.0075, C.steel, 5); M.flat(); for (let k = 0; k < 4; k++) M.box(s * 0.130, y + 0.103, P.shoulder[2] - 0.35 - k * 0.52, 0.020, 0.062, 0.026, C.ink); }); }
    M.smooth().cyl(0, P.shoulder[1] - 0.22, P.shoulder[2] - 0.62, 0.062, 0.76, "z", C.ink, 12, { ch: 0.01 }); M.cyl(0, P.shoulder[1] - 0.22, P.shoulder[2] - 1.22, 0.036, 0.46, "z", C.rod, 14); if (f) { M.cyl(0, P.shoulder[1] - 0.22, P.shoulder[2] - 1.005, 0.070, 0.05, "z", C.steel, 12, { ch: 0.008 }); M.tube([[0.045, P.shoulder[1] - 0.17, P.shoulder[2] - 0.34], [0.07, P.shoulder[1] - 0.10, P.shoulder[2] - 0.24], [0.06, P.shoulder[1] + 0.02, P.shoulder[2] - 0.16]], 0.011, C.cable, 5); M.tube([[0.045, P.shoulder[1] - 0.17, P.shoulder[2] - 0.93], [0.075, P.shoulder[1] - 0.12, P.shoulder[2] - 0.60], [0.075, P.shoulder[1] - 0.13, P.shoulder[2] - 0.30]], 0.011, C.cable, 5); } M.flat(); if (f) M.box(0, P.shoulder[1] - 0.20, P.shoulder[2] - 1.45, 0.12, 0.16, 0.12, C.red, { ch: 0.02 }); M.smooth().cyl(0, P.elbow[1], P.elbow[2], 0.11, 0.42, "x", C.chassis, 16, { ch: 0.02 }); if (f) { M.cyl(0, P.elbow[1], P.elbow[2], 0.055, 0.45, "x", C.steel, 8, { ch: 0.006 }); for (const o of [0.03, 0.07]) M.tube([[o, y + 0.175, P.shoulder[2] - 0.15], [o, y + 0.185, z], [o, y + 0.21, P.elbow[2] + 0.06], [o, y + 0.17, P.elbow[2] - 0.16]], 0.013, C.cable, 6); } M.flat();
  });
  M.on_(13, () => { const z = P.elbow[2] - P.jib / 2; M.flat().box(0, P.elbow[1], z, 0.20, 0.26, P.jib, RED, { ch: 0.025 }); if (f) { for (const s of [1, -1]) { M.decals(1, () => M.sheet([s * 0.1015, P.elbow[1], P.elbow[2] - P.jib + 0.22], [0, 0, -s], [0, 1, 0], 0.36, 0.19, C.reflYellow)); M.decals(2, () => M.sheet([s * 0.1025, P.elbow[1], P.elbow[2] - P.jib + 0.22], [0, 0, -s], [0, 1, 0], 0.36, 0.19, { ...C.warn, code: CODE.LETTER }, "diag", { crop: [0, 0, 0.055, 1] })); } M.box(0, P.elbow[1], P.elbow[2] - P.jib + 0.03, 0.225, 0.285, 0.06, C.deepRed, { ch: 0.02 }); M.smooth().cyl(0.0, P.elbow[1] + 0.165, z + 0.1, 0.034, 1.3, "z", C.ink, 10, { ch: 0.008 }); M.cyl(0.0, P.elbow[1] + 0.165, z - 0.78, 0.020, 0.50, "z", C.rod, 12); both((s) => greased(M, s * 0.1025, P.elbow[1], P.elbow[2] - 0.06, s)); } M.smooth().tube([[0.12, P.elbow[1] + 0.12, P.elbow[2] - 0.1], [0.13, P.elbow[1] + 0.17, P.elbow[2] - 0.9], [0.12, P.elbow[1] + 0.12, P.elbow[2] - P.jib + 0.1]], 0.016, C.cable, 6); M.flat(); });
  M.on_(14, () => { M.flat().box(0, P.elbow[1], P.elbow[2] - P.jib / 2 - 0.06, 0.15, 0.19, P.jib, C.aluDull, { ch: 0.02 }); if (f) M.box(0, P.elbow[1], P.elbow[2] - P.jib - 0.035, 0.17, 0.21, 0.05, C.ink, { ch: 0.015 }); });
  M.on_(15, () => { M.flat().box(0, P.elbow[1], P.elbow[2] - P.jib / 2 - 0.12, 0.105, 0.135, P.jib, C.steel, { ch: 0.015 }); if (f) both((s) => M.box(s * 0.045, P.tip[1], P.tip[2] + 0.04, 0.016, 0.14, 0.20, C.red, { ch: 0.006 })); M.smooth().cyl(0, P.tip[1], P.tip[2], 0.055, 0.13, "x", C.chassis, 14, { ch: 0.012 }); M.cyl(0, P.tip[1], P.tip[2], 0.022, 0.20, "x", C.steel, 8); M.flat(); });
  const [, ty, tz] = P.tip;
  M.on_(16, () => { // hook block hanging from the tip
    M.smooth(); if (f) both((s) => M.tube([[s * 0.022, ty, tz], [s * 0.022, ty - 0.15, tz]], 0.007, C.cable, 5)); else M.tube([[0, ty, tz], [0, ty - 0.16, tz]], 0.021, C.steel, 5); M.flat().box(0, ty - 0.20, tz, 0.10, 0.14, 0.07, C.plantYellow, { ch: 0.02 }); if (f) { M.smooth().cyl(0, ty - 0.18, tz, 0.052, 0.085, "z", C.ink, 14, { ch: 0.008 }); M.cyl(0, ty - 0.18, tz, 0.018, 0.10, "z", C.steel, 8); M.cyl(0, ty - 0.285, tz, 0.022, 0.05, "y", C.steel, 10); }
    const h = []; for (let k = 0; k <= (f ? 9 : 3); k++) { const a = mix(1.35, -3.6, k / (f ? 9 : 3)); h.push([Math.cos(a) * 0.045, ty - 0.355 + Math.sin(a) * 0.045, tz]); } M.smooth().tube(h, 0.0135, C.steel, 7); M.flat();
  });
  M.on_(17, () => { M.smooth().tube([[0.047, ty - 0.318, tz], [0.012, ty - 0.322, tz], [-0.034, ty - 0.350, tz]], 0.0065, C.red, 6); M.flat(); }); // the latch, hinged at the shank: it gives way inwards and snaps back
}

// ---------------------------------------------------------------- 6. telehandler
export function telehandler(M, S) {
  const B = S.boom, f = !M.far; M.flat();
  M.plate("x", [[1.66, 0.50], [1.74, 0.70], [1.60, 0.92], [0.70, 0.86], [0.52, 1.02], [-1.40, 1.06], [-1.86, 0.98], [-1.96, 0.66], [-1.82, 0.48], [-0.6, 0.40], [0.7, 0.40]], -0.40, 0.40, C.plantYellow);
  for (const z of [S.axF, S.axR]) { M.box(0, 0.485, z, 1.30, 0.16, 0.20, C.chassis, { ch: 0.02 }); if (f) { M.smooth().cyl(0, 0.485, z, 0.15, 0.24, "z", C.chassis, 10, { ch: 0.04 }); both((s) => M.cyl(s * 0.60, 0.485, z, 0.17, 0.10, "x", C.ink, 12, { ch: 0.02 })); M.flat(); } }
  // engine pod on the right
  M.box(-0.64, 0.88, -0.02, 0.50, 0.62, 1.30, C.plantYellow, { ch: 0.06, tz: 0.88, tx: 0.92 }); M.smooth().tube([[-0.62, 1.15, -0.45], [-0.62, 1.52, -0.45], [-0.62, 1.60, -0.53]], 0.035, C.ink, 9); if (f) M.cyl(-0.62, 1.32, -0.45, 0.052, 0.20, "y", C.aluDull, 12, { ch: 0.01 }); M.flat(); M.shell(0);
  if (f) { M.decals(2, () => M.rect("R", 0.10, 0.955, 0.74, 0.26, C.meshInk, { cell: "mesh", miss: 0.89, uv: [[0, 0.1894], [0.8, 0.1894], [0.8, 0.1506], [0, 0.1506]] })); M.frame("R", [[-0.28, 0.82], [0.48, 0.82], [0.48, 1.09], [-0.28, 1.09]], 0.020, 0.012, C.ink, { miss: 0.89, step: 1 }); shut(M, "R", [[-0.52, 0.64], [0.56, 0.64], [0.56, 1.13], [-0.52, 1.13]], { closed: true, miss: 0.89 }); doorHandle(M, "R", -0.42, 1.0, 0.09); sticker(M, "R", 0.0, 1.135, 0.09, "ears", { miss: 0.88 }); }
  // cab on the left: a frame of posts with glass between them, one seat inside
  const cz = 0.15, cx = 0.60, cw = 0.33, x0 = cx - cw + 0.03, x1 = cx + cw - 0.03, zf = cz + 0.61, zb = cz - 0.61, yb = 1.12, yt = 1.80;
  M.box(cx, 0.82, cz, cw * 2, 0.62, 1.34, C.ink, { ch: 0.03 }); M.box(cx, 1.835, cz, cw * 2 + 0.05, 0.07, 1.42, C.plantYellow, { ch: 0.025 });
  if (!f) M.box(cx, 1.46, cz, cw * 2 - 0.05, 0.68, 1.22, C.shade); else {
    for (const x of [x0, x1]) for (const z of [zf, zb, cz - 0.02]) M.box(x, (yb + yt) / 2, z, 0.045, yt - yb, 0.05, C.ink); const pane = (a, b, c, d) => { M.quad(a, b, c, d, C.glass); }; for (const [x, s] of [[x1 + 0.016, 1], [x0 - 0.016, -1]]) for (const [a, b] of [[zf, cz - 0.02], [cz - 0.02, zb]]) { const q = [[x, yb, a], [x, yb, b], [x, yt, b], [x, yt, a]]; if (s < 0) q.reverse(); pane(...q); } pane([x0, yb, zf + 0.018], [x1, yb, zf + 0.018], [x1, yt, zf + 0.018], [x0, yt, zf + 0.018]); pane([x1, yb, zb - 0.018], [x0, yb, zb - 0.018], [x0, yt, zb - 0.018], [x1, yt, zb - 0.018]);
    M.box(cx, 1.02, cz - 0.20, 0.44, 0.14, 0.44, C.seatSide, { ch: 0.04 }); M.box(cx, 1.34, cz - 0.44, 0.42, 0.56, 0.11, C.seatSide, { ch: 0.04, rx: -0.12 }); M.decals(1, () => M.sheet([cx, 1.35, cz - 0.381], [1, 0, 0], [0, 1, -0.12], 0.38, 0.50, C.seatCloth, "seat", { crop: [0, 0.26, 1, 1] })); M.box(cx, 1.13, zf - 0.10, 0.52, 0.16, 0.16, C.cabin, { ch: 0.03 }); const w = []; for (let k = 0; k <= 14; k++) { const a = (k / 14) * Math.PI * 2; w.push([cx + Math.cos(a) * 0.15, 1.30 + Math.sin(a) * 0.09, zf - 0.22 + Math.sin(a) * 0.11]); } M.smooth().tube(w, 0.012, C.ink, 5); M.tube([[cx, 1.30, zf - 0.22], [cx, 1.18, zf - 0.10]], 0.022, C.ink, 6); M.tube([[cx - 0.2, 1.08, cz - 0.02], [cx - 0.2, 1.22, cz + 0.02]], 0.010, C.ink, 5); M.cyl(cx - 0.2, 1.235, cz + 0.022, 0.02, 0.04, "y", C.ink, 8, { ch: 0.008 }); M.flat();
    M.shell(0); shut(M, "L", [[-(cz + 0.60), 0.58], [-(cz - 0.02), 0.58], [-(cz - 0.02), 1.11], [-(cz + 0.60), 1.11]], { closed: true, miss: 0.93 }); doorHandle(M, "L", -(cz + 0.10), 1.03, 0.12); sticker(M, "L", -(cz - 0.30), 0.98, 0.13, "noStep", { miss: 0.93 }); M.decals(1, () => M.rect("L", -(cz + 0.29), 0.79, 0.50, 0.30, C.plantYellow, { miss: 0.93 })); M.decals(3, () => M.text("L", "T1", -(cz + 0.29), 0.71, 0.16, C.letterInk, { miss: 0.93 })); wiper(M, [cx, 1.14], [cx + 0.05, 1.36], 0.42, zf + 0.018, -0.2);
  }
  M.box(cx, 0.42, cz + 0.26, 0.60, 0.05, 0.40, C.chassis, { ch: 0.01 }); if (f) { M.tiled([cx, 0.4465, cz + 0.26], [0, 0, 1], [1, 0, 0], 0.38, 0.58, C.alloyStep, "checker", 0.1); M.smooth().tube([[x1 + 0.03, 1.18, zf - 0.05], [x1 + 0.07, 1.20, zf - 0.05], [x1 + 0.07, 1.66, zf - 0.05], [x1 + 0.03, 1.68, zf - 0.05]], 0.011, C.ink, 6); M.flat(); } both((s) => workLight(M, cx + s * 0.22, 1.83, cz + 0.72, 0.14, 0.08));
  for (const z of [S.axF, S.axR]) for (const s of [1, -1]) { M.smooth(); const rows = [], n = f ? 9 : 4; for (let k = 0; k <= n; k++) { const t = mix(0.16, 0.86, k / n) * Math.PI, c = Math.cos(t), q = Math.sin(t), P = (r, x) => [s * x, S.wheelR + q * r, z + c * r]; rows.push([P(0.56, 0.58), P(0.59, 0.58), P(0.59, 0.925), P(0.575, 0.95), P(0.53, 0.955), P(0.53, 0.94), P(0.56, 0.925), P(0.56, 0.58)]); } M.loft(rows, C.plastic, { flip: s < 0 }); }
  M.flat().box(0, 0.80, -1.975, 0.86, 0.36, 0.06, C.plantYellow, { ch: 0.02 }); M.shell(0); chevrons(M, 0, 0.40, 0.64, 0.96, C.reflRed, C.reflYellow, { miss: 2.0, size: 0.12 }); M.decals(3, () => M.text("R", "RECOVERY", 0.05, 0.672, 0.085, C.letterInk, { miss: 0.89, gap: 1.5 }));
  both((s) => { M.box(s * 0.60, 0.78, -1.90, 0.20, 0.12, 0.05, C.ink, { ch: 0.01 }); M.decals(1, () => M.sheet([s * 0.60, 0.78, -1.9265], [-1, 0, 0], [0, 1, 0], 0.18, 0.10, C.tail, "tailH")); M.box(s * 0.30, 0.80, 1.69, 0.18, 0.12, 0.07, C.ink, { ch: 0.012 }); M.decals(1, () => M.sheet([s * 0.30, 0.80, 1.7265], [1, 0, 0], [0, 1, 0], 0.165, 0.105, C.head, "headB", { flip: s < 0 })); M.box(s * 0.30, 1.16, B.pivot[2], 0.09, 0.42, 0.30, C.plantYellow, { ch: 0.02 }); });
  beaconPot(M, cx, 1.88, cz - 0.42, AMBER, 2, 0.065, 0.13); doorMirror(M, 0.90, 1.52, cz + 0.74, 0.9, C.plastic, { one: true });
  const [, by, bz] = B.pivot, hz = B.head[2];
  M.on_(9, () => { M.flat().box(0, by, bz + B.outer / 2 - 0.1, 0.28, 0.34, B.outer + 0.2, C.plantYellow, { ch: 0.03 }); if (f) { for (const s of [1, -1]) { M.box(s * 0.141, by, bz + 1.4, 0.012, 0.19, 2.2, C.plantYellow, { ch: 0.004 }); M.decals(1, () => M.sheet([s * 0.1485, by, bz + 1.5], [0, 0, -s], [0, 1, 0], 1.1, 0.13, C.letterInk)); M.decals(2, () => M.words([s * 0.150, by - 0.042, bz + 1.5], [0, 0, -s], [0, 1, 0], "RECOVERY", 0.085, { ...C.letterWhite, r: 0.80, g: 0.55, b: 0.03 })); } M.smooth(); for (const x of [0.04, 0.08, -0.04]) M.tube([[x, by + 0.19, bz + 0.1], [x, by + 0.195, bz + 1.6], [x, by + 0.185, bz + 2.9]], 0.014, C.cable, 6); M.flat(); M.box(0, by + 0.19, bz + 1.4, 0.24, 0.05, 0.08, C.ink, { ch: 0.01 }); M.box(0, by, bz + 2.98, 0.31, 0.37, 0.07, C.ink, { ch: 0.02 }); } M.smooth().cyl(0, by, bz, 0.10, 0.74, "x", C.steel, 14, { ch: 0.01 }); if (f) { M.cyl(0, by - 0.27, bz + 0.72, 0.055, 0.62, "z", C.ink, 12, { ch: 0.01 }); M.cyl(0, by - 0.27, bz + 1.22, 0.032, 0.44, "z", C.chrome, 12); } M.flat(); });
  M.on_(10, () => { M.flat().box(0, by, bz + B.outer / 2 + 0.22, 0.21, 0.26, B.outer, C.aluDull, { ch: 0.02 }); M.box(0, by - 0.20, hz - 0.06, 0.26, 0.62, 0.24, C.ink, { ch: 0.03 }); if (f) { M.smooth().cyl(0, by - 0.02, hz - 0.06, 0.05, 0.30, "x", C.steel, 10, { ch: 0.006 }); M.cyl(0, by - 0.42, hz - 0.06, 0.05, 0.30, "x", C.steel, 10, { ch: 0.006 }); M.flat(); } });
  M.on_(11, () => { M.box(0, by - 0.50, hz + 0.10, 0.98, 0.12, 0.09, C.ink, { ch: 0.01 }); M.box(0, by - 0.12, hz + 0.10, 0.98, 0.08, 0.07, C.ink, { ch: 0.01 }); both((s) => { for (const x of [0.46, 0.16]) M.box(s * x, by - 0.30, hz + 0.10, 0.05, 0.46, 0.06, C.ink); M.box(s * 0.30, by - 0.38, hz + 0.16, 0.11, 0.42, 0.05, C.steel); M.box(s * 0.30, by - 0.575, hz + 0.68, 0.11, 0.045, 1.08, C.steel, { tz: 0.96 }); }); });
  M.on_(12, () => { M.smooth(); for (const [x, z] of [[0.42, 0.5], [-0.42, 0.5], [0.42, -0.5], [-0.42, -0.5]]) M.tube([[0, by - 0.60, hz + 0.7], [x, by - 1.5, hz + 0.7 + z]], 0.016, C.strap, 6, "strap"); M.flat(); });
  for (const [b, x, z] of [[1, 1, S.axF], [2, -1, S.axF], [3, 1, S.axR], [4, -1, S.axR]]) wheel(M, b, x * S.track / 2, S.wheelR, z, 0.31, { rimR: 0.255, style: "plant", rim: C.rimYellow, lugs: 12 });
}
