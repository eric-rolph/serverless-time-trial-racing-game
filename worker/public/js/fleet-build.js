/**
 * fleet-build.js: the cars. fire pickup, medical car and course car stand on the same kind of body: a skinned lower part and a glasshouse.
 * Measures, hinges, bones and wheels come from SPECS in rescue-models.js: people, doors and paths rely on them.
 */
import { AMBER, BLUE, C, CLEAR, GREEN, both, clamp, curve, mix, tinted } from "./fleet-kit.js";
import { LOOK } from "./fleet-look.js";
import { bag, bottle, dome, hung, jerry, longTools, sandBoards, sceneLight, wedge } from "./fleet-gear.js";
import { apron, arch, cabin, doorIron, glazing, grille, grip, headLamp, lid, lining, mirrorPod, pocket, rocker, shell, spline, tailLamp, upper } from "./fleet-body.js";
import { SUIT, aerial, arrows, archFlare, battenburg, beaconPot, bumper, cab, chevrons, doorCard, doorHandle, doorMirror, extinguisher, firstAid, flasher, glasshouse, hull, lampUnit, lightBar, marker, mud, mudFlap, numberPlate, paneSeal, shut, sticker, strapOver, underbody, wheel, wiper, workLight, cones } from "./fleet-parts.js";

const sides = (fn) => { fn("L", -1, 1); fn("R", 1, -1); }; // face, sign of u against z, side

// ---------------------------------------------------------------- 1. fire pickup
export function firePickup(M, S) {
  const r = S.wheelR, side = spline([[0.40, 0.905], [0.56, 0.932], [0.70, 0.940], [0.90, 0.946], [1.028, 0.958], [1.054, 0.957], [1.14, 0.940], [1.24, 0.915]]);
  const plan = (z) => (z > 1.2 ? 1 - 0.045 * ((z - 1.2) / 1.02) ** 2 : z < -1.2 ? 1 - 0.022 * ((-1.2 - z) / 1.1) ** 2 : 1), hip = (z, a) => 0.012 * Math.exp(-(((z - a) / 0.52) ** 2)), hw = (y, z) => side(y) * plan(z) + (hip(z, S.axF) + hip(z, S.axR)) * clamp((y - 0.45) * 3, 0, 1);
  const top = spline([[-2.3, 1.216], [-1.0, 1.222], [1.02, 1.212], [1.5, 1.200], [2.22, 1.150]]), line = spline([[-2.3, 1.040], [0, 1.028], [1.2, 1.020], [2.22, 0.985]]);
  const doors = [{ front: 0.98, rear: -0.04, y: 0.56, row: 1, left: 5, right: 6, pane: 0 }, { front: -0.04, rear: -0.94, y: 0.56, row: 1, left: 7, right: 8, pane: 1 }], own = LOOK.fire, W = own.body, INK = own.letter, F = 2.22, B = -2.30; M.zones = doors;
  const lamp = [0.40, 1.24], tail = [0.18, 0.92], holes = (j, u) => (j >= 4 && j < 6 && u > F + lamp[0]) || (j >= 3 && j < 7 && u < B - tail[0] && u > B - tail[1]);
  const sh = shell(M, {
    hw, rx: (u) => (u > F ? mix(0.05, 0.11, clamp(u - F, 0, 1)) : 0.05), ry: (u) => (u > F ? 0.060 : 0.042), z: [2.22, 1.67, 1.30, 0.98, 0.47, -0.04, -0.49, -0.94, -1.06, -1.42, -1.80, -2.30], arches: [{ z: S.axF, y: 0.41, r: 0.475, m: 0.02, mr: 0.05 }, { z: S.axR, y: 0.41, r: 0.475, m: 0.005, mr: 0.03 }], doors, frame: W,
    rows: (z) => { const l = line(z); return [z < -2 ? 0.52 : 0.47, 0.56, 0.695, 0.718, 0.90, l, l + 0.026, top(z) - 0.042]; },
    nose: { c: F, z: 2.62, flat: 0.68, bow: 0.050, k: 0.78, prof: spline([[0.55, -0.01], [0.70, 0.022], [0.74, 0.018], [0.98, 0.0], [1.05, -0.03]]), ts: [0.20, 0.40, 0.62, 0.82, 1, 1.24, 1.55, 2], rows: [[0.56, 0.60, 0.60], [0.615, 0.645, 0.645], [0.700, 0.705, 0.705], [0.722, 0.727, 0.727], [0.80, 0.765, 0.760], [0.93, 0.880, 0.870], [1.010, 0.985, 0.978], [1.075, 1.035, 1.022]] },
    tail: { c: B, z: -2.655, flat: 0.86, bow: 0.010, k: 0.66, prof: () => 0, ts: [0.18, 0.45, 0.72, 0.92, 1, 2], rows: [[0.52, 0.52, 0.52], [0.565, 0.565, 0.565], [0.695, 0.695, 0.695], [0.718, 0.718, 0.718], [0.90, 0.90, 0.90], [1.04, 1.04, 1.04], [1.10, 1.10, 1.10], [1.174, 1.174, 1.174]] },
    paint: (i, j, q) => (!M.far && holes(j, q.u) ? null : q.arch ? (q.y < 0.695 ? (q.z > 1.9 ? C.plastic : own.band) : W) : j === 0 || (j === 1 && q.u > 1.9) ? C.plastic : j === 1 ? own.band : j === 2 ? C.reflYellow : W),
  });
  const bonnet = spline([[0.95, 1.248], [1.5, 1.232], [2.0, 1.190], [2.4, 1.125], [2.62, 1.082]]); lid(M, sh, 0.98, bonnet, W, { crest: 0.016 }); apron(M, sh, -1.06, 1.02, W, doors);
  for (const k of [0, 1]) arch(M, sh, k, { w: 0.075, out: 0.034, pt: C.plastic }); rocker(M, sh, 1.13, -0.94, { y0: 0.43, y1: 0.56 });
  underbody(M, 1.1, 0.34, 0.50, -2.55, 2.45, [{ z: S.axF, r: 0.50 }, { z: S.axR, r: 0.50 }], 0.86);
  const g = { levels: [{ y: 1.17, zF: 1.135, zR: -1.085, w: 0.888 }, { y: 1.248, zF: 1.050, zR: -1.085, w: 0.872 }, { y: 1.46, zF: 0.780, zR: -1.085, w: 0.818 }, { y: 1.655, zF: 0.520, zR: -1.085, w: 0.756 }, { y: 1.690, zF: 0.470, zR: -1.085, w: 0.742 }], glass: [1, 3], roof: { r: 0.115, crown: 0.028, b: 0.20 }, front: { x: 0.105, z: 0.16 }, rear: { x: 0.05, z: 0.03 }, bow: 0.065, bowR: 0.015, posts: [-0.04, -0.975], post: 0.085, panes: ["door", "door"], pillar: C.blackGloss, doors, paint: () => W, frame: W };
  const up = upper(M, g); M.shell(0);
  if (!M.far) {
    cabin(M, S, { w: 0.86, wf: 0.84, fire: 1.14, dash: { z: 0.71, y: 1.150, h: 0.30 }, foot: [1.03, 1.236], back: -1.06, wall: 1.20, belt: 1.215, frame: W, drive: 1, wheelBox: [-0.90, 0.90, 0.60], benchTall: 0.56, crew: "fire", cap: "yellow" });
    lining(M, doors[0], 0.860, 0.62, 1.20, 0.02, 0.92); lining(M, doors[1], 0.860, 0.62, 1.20, -0.89, -0.10); for (const d of doors) doorIron(M, d, 0.945, [0.70, 1.08], 0.94);
    // face: square lamps with one big bowl, broad bars, blue flashers between them
    const L = [sh.i(F + lamp[1]), sh.i(F + lamp[0]), 4, 6], G = [sh.i(F + 2), sh.i(F + lamp[1]), 4, 6];
    headLamp(M, sh, L, { depth: 0.065, bowls: [[0.24, 0.50, 0.080, 0.42], [0.60, 0.62, 0.045, 0.60]], strips: [[0.44, 0.22, 0.86, 0.22, 0.026, C.amberIn, 0.02], [0.47, 0.88, 0.96, 0.88, 0.014, C.drl], [0.955, 0.30, 0.965, 0.86, 0.014, C.drl]], trim: false });
    grille(M, sh, G, { n: 3, h: 0.036, depth: 0.09, pt: C.plastic, frame: C.plastic, fw: 0.026, posts: 2 }); for (const s of [0.42, -0.42]) { const q = sh.loc(G, 0.42, 0.5, -0.012).p; flasher(M, Math.sign(s) * q[0], q[1], q[2], 0.16, 0.046, BLUE, s > 0 ? 0 : 1); }
    tailLamp(M, sh, [sh.i(B - tail[0]), sh.i(B - tail[1]), 3, 7], { bars: [[0.10, 0.84, 0.90, 0.84, 0.060, C.bar], [0.10, 0.63, 0.90, 0.63, 0.060, C.bar], [0.10, 0.40, 0.90, 0.40, 0.050, C.amberIn], [0.10, 0.16, 0.90, 0.16, 0.055, C.reverse]] });
  }
  M.shell(0); glazing(M, up, g, { wipers: [[[0.52, 1.252], [0.36, 1.39], 1.1], [[-0.12, 1.252], [-0.26, 1.39], 1.1]], cowl: [bonnet, 0.10] });
  sides((f, d, s) => {
    shut(M, f, [[d * 0.98, 1.205], [d * 0.98, 0.562], [d * -0.62, 0.562]]); shut(M, f, [[d * -0.04, 0.562], [d * -0.04, 1.215]]); shut(M, f, [[d * -0.94, 0.88], [d * -0.94, 1.215]]); shut(M, f, [[d * -1.08, 0.92], [d * -1.08, 1.215]]);
    grip(M, f, d * 0.13, 1.112, 0.22); grip(M, f, d * -0.76, 1.112, 0.22);
    M.decals(3, () => { M.text(f, "FIRE", d * 0.46, 0.755, 0.23, INK, { gap: 2 }); M.text(f, "RESCUE", d * -0.47, 0.775, 0.125, INK, { gap: 1.5 }); M.text(f, "F1", d * 1.28, 0.945, 0.13, INK, { gap: 2 }); M.text(f, LOOK.circuit, d * -1.80, 1.015, 0.060, INK, { gap: 1, fit: 0.86 }); M.text(f, LOOK.service, d * -1.80, 0.955, 0.034, C.letterInk, { gap: 1, fit: 0.80 }); });
    battenburg(M, f, d > 0 ? -2.42 : 1.95, d > 0 ? -1.95 : 2.42, 0.735, 0.13, ...own.blocks, 0.235);
    mud(M, f, d * 0.80, 0.68, 0.34, 0.24, d); mud(M, f, d * -2.10, 0.70, 0.36, 0.28, d);
    shut(M, f, [[d * -1.32, 1.075], [d * -1.17, 1.075], [d * -1.17, 1.185], [d * -1.32, 1.185]], { closed: true });
    sticker(M, f, d * -2.18, 1.115, 0.12, "tow"); marker(M, f, d * 2.20, 0.86, 0.030, "roundAmber", C.lensTurnPic);
  });
  shut(M, "H", [[-0.80, -1.12], [-0.80, -1.70], [-0.77, -2.10], [-0.70, -2.32], [-0.58, -2.42], [-0.30, -2.46], [0.30, -2.46], [0.58, -2.42], [0.70, -2.32], [0.77, -2.10], [0.80, -1.70], [0.80, -1.12]], { miss: 1.15 });
  M.decals(3, () => M.text("H", "FIRE", 0, -1.93, 0.26, INK, { miss: 1.2, gap: 3, cut: 2 })); M.decals(3, () => M.text("T", "F1", 0, -0.80, 0.40, INK, { miss: 1.69, gap: 4 }));
  // bumper with winch, plate on its face, step bars, flaps
  bumper(M, 2.775, 0.44, 0.72, 0.925, 0.62, C.plastic); bumper(M, -2.76, 0.50, 0.68, 0.905, 0.36, C.plastic, -1);
  both((s) => {
    M.smooth().cyl(s * 0.66, 0.60, 2.72, 0.062, 0.05, "z", C.plastic, 14, { ch: 0.008 }); M.flat(); M.decals(1, () => M.sheet([s * 0.66, 0.60, 2.7465], [1, 0, 0], [0, 1, 0], 0.105, 0.105, C.work, "roundClear"));
    M.smooth().tube([[s * 0.84, 0.49, 1.02], [s * 0.965, 0.44, 0.92], [s * 0.965, 0.44, -0.72], [s * 0.84, 0.49, -0.82]], 0.036, C.plastic, 8); M.flat(); if (!M.far) M.tiled([s * 0.965, 0.4765, 0.10], [0, 0, s], [s, 0, 0], 1.3, 0.05, C.step, "checker", 0.05);
    mudFlap(M, s * 0.80, 0.30, -1.965, 0.27, 0.32); M.box(s * 0.44, 0.47, 2.79, 0.05, 0.06, 0.07, C.red, { ch: 0.012 });
  });
  if (!M.far) M.tiled([0, 0.6845, -2.71], [-1, 0, 0], [0, 0, 1], 1.5, 0.10, C.step, "checker", 0.10);
  M.flat().box(0, 0.655, 2.775, 0.54, 0.13, 0.05, C.chassis, { ch: 0.01 }); M.smooth().cyl(0, 0.660, 2.795, 0.045, 0.30, "x", C.rope, 12); M.flat(); both((s) => M.box(s * 0.185, 0.660, 2.79, 0.05, 0.11, 0.09, C.ink, { ch: 0.012 }));
  M.box(0, 0.530, 2.782, 0.50, 0.125, 0.020, C.ink, { skip: "Z" }); M.onPlane(2.794, () => numberPlate(M, "F", 0, 0.530, "F1"));
  // tail
  chevrons(M, 0, 0.74, 0.735, 0.900, C.reflRed, C.reflYellow, { miss: 2.66, size: 0.12 }); M.decals(3, () => { M.text("B", "FIRE AND RESCUE", 0, 0.972, 0.080, INK, { miss: 2.66, gap: 1, fit: 1.10 }); M.text("B", LOOK.circuit, 0, 0.918, 0.038, C.letterInk, { miss: 2.66, gap: 1, fit: 1.2 }); }); grip(M, "B", 0, 1.112, 0.20); shut(M, "B", [[-0.765, 0.72], [-0.765, 1.20]], { miss: 2.66 }); shut(M, "B", [[0.765, 0.72], [0.765, 1.20]], { miss: 2.66 });
  M.flat().box(0, 0.42, -2.75, 0.09, 0.06, 0.12, C.steel); M.smooth().cyl(0, 0.475, -2.80, 0.025, 0.05, "y", C.chrome, 10); M.flat(); M.onPlane(2.762, () => numberPlate(M, "B", 0, 0.60, "F1"));
  // load bed: floor, sides, wheel boxes, rails
  M.flat(); M.tiled([0, 0.835, -1.84], [1, 0, 0], [0, 0, -1], 1.64, 1.48, C.bed, "rib", 0.30); M.quad([0.862, 1.226, -1.10], [0.835, 0.83, -1.10], [0.835, 0.83, -2.58], [0.862, 1.222, -2.58], C.bedSide); M.quad([-0.862, 1.222, -2.58], [-0.835, 0.83, -2.58], [-0.835, 0.83, -1.10], [-0.862, 1.226, -1.10], C.bedSide);
  M.quad([0.862, 1.222, -2.58], [0.835, 0.83, -2.58], [-0.835, 0.83, -2.58], [-0.862, 1.222, -2.58], C.bedSide); M.quad([-0.862, 1.226, -1.10], [-0.835, 0.83, -1.10], [0.835, 0.83, -1.10], [0.862, 1.226, -1.10], C.bedSide);
  both((s) => { M.box(s * 0.868, 1.236, -1.84, 0.075, 0.025, 1.54, C.plastic, { ch: 0.006 }); M.box(s * 0.74, 0.96, S.axR, 0.20, 0.25, 0.90, C.bedSide, { ch: 0.03 }); });
  // skid unit: tank, pump, hose reel
  M.box(0, 1.17, -1.50, 1.30, 0.56, 0.46, C.red, { ch: 0.05 }); M.smooth().cyl(-0.42, 1.465, -1.50, 0.085, 0.05, "y", C.ink, 14, { ch: 0.01 }); M.flat(); both((s) => strapOver(M, [[s * 0.46, 0.86, -1.264], [s * 0.46, 1.43, -1.264], [s * 0.46, 1.455, -1.28], [s * 0.46, 1.455, -1.72], [s * 0.46, 1.43, -1.736], [s * 0.46, 0.86, -1.736]], 0.045, C.strap));
  M.box(-0.36, 0.87, -2.12, 0.64, 0.05, 0.60, C.ink); M.box(-0.36, 1.05, -2.08, 0.44, 0.30, 0.42, C.red, { ch: 0.02 }); M.box(-0.36, 1.26, -2.02, 0.32, 0.12, 0.26, C.ink, { ch: 0.03 });
  if (!M.far) {
    M.decals(1, () => M.sheet([-0.36, 1.05, -2.2915], [-1, 0, 0], [0, 1, 0], 0.34, 0.20, C.louvrePic, "louvre", { crop: [0, 0, 0.21, 1] })); M.smooth(); for (const s of [1, -1]) M.tube([[-0.36 + s * 0.31, 0.88, -1.84], [-0.36 + s * 0.31, 1.40, -1.84], [-0.36 + s * 0.31, 1.40, -2.40], [-0.36 + s * 0.31, 0.88, -2.40]], 0.016, C.ink, 6); M.tube([[-0.67, 1.40, -2.40], [-0.05, 1.40, -2.40]], 0.016, C.ink, 6);
    M.cyl(-0.18, 1.10, -2.36, 0.045, 0.10, "z", C.alu, 12, { ch: 0.008 }); M.cyl(-0.54, 1.10, -2.36, 0.045, 0.10, "z", C.alu, 12, { ch: 0.008 }); M.tube([[-0.18, 1.10, -2.41], [-0.10, 1.09, -2.50], [0.02, 1.0, -2.48], [0.06, 0.88, -2.36]], 0.030, C.hoseRed, 6);
  }
  M.smooth().cyl(0.33, 1.60, -1.50, 0.10, 0.46, "x", C.ink, 12); if (M.far) M.cyl(0.33, 1.60, -1.50, 0.25, 0.44, "x", C.hose, 10); else { for (let k = 0; k < 6; k++) M.round().lathe(0.33 - 0.1925 + k * 0.077, 1.60, -1.50, "x", [[0.228, -0.0395], [0.258, 0], [0.228, 0.0395]], 14, C.hose); }
  for (const x of [0.33 - 0.25, 0.33 + 0.25]) { M.smooth().lathe(x, 1.60, -1.50, "x", [[0.302, -0.010], [0.330, 0], [0.302, 0.010]], 18, C.alu); M.flat(); if (!M.far) for (let k = 0; k < 3; k++) M.box(x, 1.60, -1.50, 0.012, 0.60, 0.032, C.alu, { rx: (k * Math.PI) / 3 }); }
  M.flat().box(0.33, 1.47, -1.50, 0.62, 0.05, 0.30, C.ink, { ch: 0.01 }); both((s) => M.box(0.33 + s * 0.285, 1.53, -1.50, 0.02, 0.17, 0.10, C.ink));
  extinguisher(M, 0.20, 0.84, -2.36); extinguisher(M, 0.43, 0.84, -2.36); extinguisher(M, 0.66, 0.84, -2.36); if (!M.far) { M.box(0.43, 1.06, -2.452, 0.68, 0.035, 0.012, C.ink); cones(M, 0.50, 0.84, -1.95, 3, 0.9); }
  if (!M.far) {
    M.decals(1, () => M.tiled([0, 1.450, -1.118], [-1, 0, 0], [0, 1, 0], 1.36, 0.40, C.guard, "mesh", 0.0385 * 2)); sandBoards(M, -0.800, 1.15, -1.90, 1.22, 0.30); longTools(M, 0.795, 1.275, -1.30, -2.28); jerry(M, 0.06, 0.845, -1.95); wedge(M, 0.72, 1.085, -1.30, 1); wedge(M, 0.72, 1.085, -1.56, 1);
    M.smooth(); both((s) => M.tube([[s * 0.60, 1.05, -2.50], [s * 0.62, 1.195, -2.585], [s * 0.625, 1.205, -2.660], [s * 0.62, 1.10, -2.690], [s * 0.58, 0.80, -2.705], [s * 0.40, 0.66, -2.790], [s * 0.24, 0.50, -2.785]], 0.020, C.strapGreen, 5, "strap")); M.flat(); // ready for whoever has to pull a car
    M.fine(() => { M.smooth().tube([[-0.10, 0.655, 2.835], [0, 0.615, 2.845], [0.05, 0.64, 2.84]], 0.012, C.steel, 5); M.flat().box(0.09, 0.655, 2.838, 0.06, 0.05, 0.025, C.red, { ch: 0.01 }); }); both((s) => sceneLight(M, s * 0.40, 1.800, -1.158, 0.24, 0));
  }
  // roll frame, lamps, light bar
  M.smooth(); both((s) => { M.tube([[s * 0.80, 1.22, -1.13], [s * 0.76, 1.78, -1.13], [s * 0.735, 1.835, -1.13], [s * 0.68, 1.86, -1.13], [0, 1.865, -1.13]], 0.030, C.blackGloss, 9); M.tube([[s * 0.77, 1.72, -1.13], [s * 0.83, 1.24, -1.80]], 0.024, C.blackGloss, 8); beaconPot(M, s * 0.62, 1.885, -1.13, BLUE, s > 0 ? 1 : 0, 0.055, 0.10); });
  workLight(M, 0.16, 1.945, -1.16, 0.20, 0.10, -1); workLight(M, -0.16, 1.945, -1.16, 0.20, 0.10, -1); aerial(M, 0.52, 1.79, -0.72, 0.36); aerial(M, -0.52, 1.79, -0.80, 0.22, 0.05); dome(M, 0, 1.765, 0.24);
  lightBar(M, 1.835, -0.02, 1.24, [BLUE, BLUE, AMBER, CLEAR, AMBER, BLUE, BLUE]); mirrorPod(M, doors[0], 0.890, 1.322, 0.80, { w: 0.195, h: 0.18 });
  for (const [b, x, z] of [[1, 1, S.axF], [2, -1, S.axF], [3, 1, S.axR], [4, -1, S.axR]]) wheel(M, b, x * S.track / 2, r, z, 0.265, { rimR: 0.232, style: "steel", rim: C.rimDark, nuts: 6 });
}
Object.assign(C, {
  guard: tinted(C.white2, { rough: 0.5, r: 0.10, g: 0.105, b: 0.11 }),
  gapInk: tinted(C.black, { rough: 0.6 }), lensTurnPic: tinted(C.white2, { lamp: 3, rough: 0.12 }), step: tinted(C.white2, { r: 0.10, g: 0.105, b: 0.11, rough: 0.6, dirt: 1 }), alloyStep: tinted(C.white2, { r: 0.55, g: 0.56, b: 0.57, rough: 0.5, metal: 0.8 }),
  rope: tinted(C.white2, { r: 0.75, g: 0.18, b: 0.04, rough: 0.8 }), bed: tinted(C.ink, { ao: 0.6, dirt: 0.6 }), bedSide: tinted(C.ink, { ao: 0.7, dirt: 0.5 }), louvrePic: tinted(C.white2, { r: 0.5, g: 0.5, b: 0.5 }),
});

// ---------------------------------------------------------------- 2. medical car
export function medicalCar(M, S) {
  M.clean = 0.75;
  const side = spline([[0.20, 0.872], [0.36, 0.918], [0.50, 0.938], [0.68, 0.948], [0.86, 0.954], [0.922, 0.967], [0.946, 0.966], [1.07, 0.940], [1.2, 0.90]]);
  const plan = (z) => (z > 1.1 ? 1 - 0.050 * ((z - 1.1) / 0.9) ** 2 : z < -1.2 ? 1 - 0.040 * ((-1.2 - z) / 0.8) ** 2 : 1), hip = (z, a) => 0.010 * Math.exp(-(((z - a) / 0.50) ** 2)), hw = (y, z) => side(y) * plan(z) + (hip(z, S.axF) + hip(z, S.axR)) * clamp((y - 0.4) * 3, 0, 1);
  const top = spline([[-2.0, 1.092], [-1.0, 1.102], [1.05, 1.105], [1.5, 1.085], [2.0, 1.030]]), low = spline([[-2.0, 0.40], [-1.0, 0.36], [1.0, 0.36], [2.0, 0.30]]), line = spline([[-2.0, 0.945], [0, 0.930], [1.2, 0.918], [2.0, 0.880]]);
  const doors = [{ front: 1.04, rear: -0.03, y: 0.50, row: 1, left: 5, right: 6, pane: 0 }, { front: -0.03, rear: -0.92, y: 0.50, row: 1, left: 7, right: 8, pane: 1 }], W = C.white, MED = tinted(LOOK.medical, { rough: 0.35 }); M.zones = doors;
  const lamp = [0.35, 1.18], tail = [0.18, 1.30], F = 2.0, B = -2.0, holes = (j, u) => (j >= 3 && j < 6 && ((u > F + lamp[0] && u < F + lamp[1]) || u > F + lamp[1] || (u < B - tail[0] && u > B - tail[1]))) || (j === 1 && u > F + 1.18);
  const sh = shell(M, {
    hw, rx: (u) => (u > F ? mix(0.05, 0.10, clamp(u - F, 0, 1)) : 0.05), ry: (u) => (u > F ? 0.050 : 0.035), z: [2.0, 1.55, 1.32, 1.04, 0.52, -0.03, -0.48, -0.92, -1.18, -1.40, -1.62, -2.0], arches: [{ z: S.axF, y: 0.39, r: 0.44, m: 0.012, mr: 0.05 }, { z: S.axR, y: 0.39, r: 0.44, m: 0.005, mr: 0.03 }], doors, frame: W,
    rows: (z) => { const t = top(z) - 0.035, l = line(z); return [low(z), 0.50, 0.68, 0.856, l, l + 0.024, t]; },
    nose: { c: F, z: 2.41, flat: 0.56, bow: 0.075, k: 0.84, prof: spline([[0.22, -0.045], [0.33, 0.012], [0.42, 0.020], [0.52, 0.012], [0.64, -0.008], [0.80, -0.045], [0.92, -0.10]]), ts: [0.18, 0.35, 0.55, 0.78, 1, 1.18, 1.5, 2], rows: [[0.245, 0.235, 0.235], [0.375, 0.365, 0.36], [0.55, 0.515, 0.505], [0.735, 0.665, 0.645], [0.79, 0.718, 0.698], [0.845, 0.771, 0.751], [0.905, 0.826, 0.806]] },
    tail: { c: B, z: -2.42, flat: 0.70, bow: 0.045, k: 0.80, prof: spline([[0.28, -0.03], [0.42, 0.020], [0.58, 0.022], [0.64, -0.004], [0.85, -0.012], [1.05, -0.045]]), ts: [0.18, 0.42, 0.70, 1, 1.30, 2], rows: [[0.33, 0.32, 0.32], [0.45, 0.445, 0.445], [0.625, 0.62, 0.62], [0.80, 0.795, 0.795], [0.885, 0.88, 0.88], [0.955, 0.95, 0.95], [1.040, 1.035, 1.030]] },
    paint: (i, j, q) => (!M.far && holes(j, q.u) ? null : q.arch ? W : j === 0 || (j < 2 && q.u < B - 0.02 && q.y < 0.44) ? C.plastic : W),
  });
  const bonnet = spline([[1.04, 1.128], [1.5, 1.112], [2.0, 1.050], [2.4, 0.875]]); lid(M, sh, 1.04, bonnet, W); apron(M, sh, B - 2, 1.10, W, doors);
  for (const k of [0, 1]) arch(M, sh, k, { w: 0.050, out: 0.012, pt: C.plastic }); rocker(M, sh, 1.10, -0.915, { y0: 0.33, y1: 0.50 });
  underbody(M, 1.1, 0.22, 0.38, -2.28, 2.24, [{ z: S.axF, r: 0.47 }, { z: S.axR, r: 0.47 }], 0.86);
  const g = { levels: [{ y: 1.07, zF: 1.225, zR: -2.385, w: 0.895 }, { y: 1.128, zF: 1.145, zR: -2.365, w: 0.885 }, { y: 1.37, zF: 0.805, zR: -2.285, w: 0.827 }, { y: 1.598, zF: 0.475, zR: -2.165, w: 0.750 }, { y: 1.632, zF: 0.420, zR: -2.14, w: 0.736 }], glass: [1, 3], roof: { r: 0.105, crown: 0.028 }, front: { x: 0.105, z: 0.16 }, rear: { x: 0.12, z: 0.17 }, bow: 0.07, rearGlass: C.tint, posts: [-0.03, -0.98], post: 0.085, panes: ["door", "door", "glass"], pillar: C.blackGloss, doors, paint: () => W, frame: W };
  const up = upper(M, g); M.shell(0);
  if (!M.far) {
    cabin(M, S, { w: 0.86, wf: 0.84, fire: 1.12, dash: { z: 0.85, y: 1.035, h: 0.21 }, foot: [1.13, 1.118], back: -1.12, wall: 0, belt: 1.10, frame: W, drive: 1, wheelBox: [-0.95, 0.88, 0.60], crew: "medic", cap: "hair" });
    lining(M, doors[0], 0.868, 0.56, 1.09, 0.02, 0.98); lining(M, doors[1], 0.868, 0.56, 1.09, -0.88, -0.09); for (const d of doors) doorIron(M, d, 0.95, [0.62, 0.98], 0.86);
    // A safety-yellow stop on each front door takes the medical bag by
    // its handle. The two mounts rotate with the inner door trim.
    both((s) => M.on_(s > 0 ? doors[0].left : doors[0].right, () => {
      M.flat().box(s * .775, .904, .462, .134, .018, .048, C.steel, { ch: .004 });
      M.box(s * .714, .933, .462, .024, .074, .059, C.plantYellow, { ch: .005 });
      M.box(s * .825, .916, .462, .026, .064, .121, C.ink, { ch: .005 });
      // Interior pull ahead of the bag and just below the glazing.
      for (const z of [.703, .863]) M.box(s * .805, 1.043, z, .136, .045, .039, C.dashTop, { ch: .007 });
      M.box(s * .743, 1.043, .783, .035, .035, .188, C.ink, { ch: .011 });
    }));
    // luggage floor behind the bench: bags and oxygen
    M.flat().sheet([0, 0.80, -1.70], [1, 0, 0], [0, 0, -1], 1.70, 1.24, C.carpet); M.quad([-0.86, 0.40, -1.10], [0.86, 0.40, -1.10], [0.86, 0.82, -1.08], [-0.86, 0.82, -1.08], C.carpet); bag(M, 0.40, 0.81, -1.55, 0.54, 0.31, 0.40, C.bagRed); bag(M, -0.22, 0.81, -1.50, 0.50, 0.30, 0.36, C.bagGreen); bag(M, 0.30, 0.81, -1.98, 0.62, 0.22, 0.30, C.bagBlue); bottle(M, -0.66, 0.885, -1.70, 0.52); bottle(M, -0.50, 0.885, -1.94, 0.40, 0.055);
    M.box(-0.12, 0.90, -1.95, 0.30, 0.19, 0.24, C.plantYellow, { ch: 0.03 }); M.box(-0.12, 0.91, -2.075, 0.20, 0.10, 0.012, C.blackGloss); M.decals(1, () => M.sheet([-0.12, 0.915, -2.083], [-1, 0, 0], [0, 1, 0], 0.09, 0.05, C.letterWhite, "aid")); M.fine(() => { for (const x of [-0.70, -0.22, 0.22, 0.70]) M.box(x, 0.808, -1.78, 0.030, 0.012, 1.02, C.alu, { skip: "y" }); M.box(0, 0.955, -2.235, 1.50, 0.05, 0.03, C.scuff, { ch: 0.008 }); }); // shock box, bottles, bags on rails
    // front: lamps with two bowls and a strip of daylight, bars in the grille, a duct below it
    const L = [sh.i(F + lamp[1]), sh.i(F + lamp[0]), 3, 6], G = [sh.i(F + 2), sh.i(F + lamp[1]), 3, 6];
    headLamp(M, sh, L, { bowls: [[0.24, 0.50, 0.046, 0.62], [0.55, 0.50, 0.042, 0.40]], strips: [[0.05, 0.13, 0.80, 0.13, 0.014, C.drl], [0.80, 0.13, 0.93, 0.80, 0.014, C.drl], [0.76, 0.48, 0.88, 0.50, 0.050, C.amberIn, 0.02]] });
    grille(M, sh, G, { n: 5, h: 0.017, pt: C.slats, frame: C.chrome, fw: 0.014 }); grille(M, sh, [G[0], G[1], 1, 2], { n: 3, h: 0.012, depth: 0.05, fw: 0 });
    tailLamp(M, sh, [sh.i(B - tail[0]), sh.i(B - tail[1]), 3, 6], { bars: [[0.06, 0.80, 0.94, 0.80, 0.022, C.bar], [0.06, 0.52, 0.60, 0.52, 0.022, C.bar], [0.06, 0.22, 0.45, 0.22, 0.040, C.amberIn], [0.55, 0.22, 0.92, 0.22, 0.040, C.reverse]] });
  }
  M.shell(0); glazing(M, up, g, { wipers: [[[0.55, 1.128], [0.38, 1.27], 1.05], [[-0.12, 1.128], [-0.28, 1.27], 1.05]], missB: 2.2, len: 0.6, cowl: [bonnet, 0.12] });
  sides((f, d, s) => {
    shut(M, f, [[d * 1.04, 1.10], [d * 1.04, 0.502], [d * -0.60, 0.502]]); shut(M, f, [[d * -0.03, 0.502], [d * -0.03, 1.105]]); shut(M, f, [[d * -0.92, 0.86], [d * -0.92, 1.105]]);
    grip(M, f, d * 0.13, 0.99, 0.21, W); grip(M, f, d * -0.76, 0.99, 0.21, W);
    M.decals(1, () => { M.rect(f, d * 0.505, 0.715, 1.05, 0.13, LOOK.medical, { cut: 2 }); M.rect(f, d * -0.47, 0.715, 0.875, 0.13, LOOK.medical, { cut: 2 }); M.rect(f, d * 0.505, 0.788, 1.05, 0.014, C.reflYellow, { cut: 2 }); M.rect(f, d * -0.47, 0.788, 0.875, 0.014, C.reflYellow, { cut: 2 }); M.rect(f, d * 0.505, 0.522, 1.05, 0.020, C.reflYellow, { cut: 2 }); M.rect(f, d * -0.475, 0.522, 0.87, 0.020, C.reflYellow, { cut: 2 }); });
    M.decals(3, () => { M.text(f, "MEDICAL", d * 0.52, 0.665, 0.098, C.letterWhite, { gap: 1.5 }); M.text(f, "DOCTOR", d * -0.46, 0.665, 0.098, C.letterWhite, { gap: 1.5 }); M.text(f, "M1", d * 1.30, 0.905, 0.12, MED, { gap: 2 }); M.text(f, LOOK.circuit, d * 0.52, 0.830, 0.050, C.letterInk, { gap: 1, fit: 0.94 }); M.text(f, LOOK.service, d * -0.47, 0.835, 0.036, C.letterInk, { gap: 1, fit: 0.78 }); }); firstAid(M, f, d * -1.90, 0.985, 0.12);
    mud(M, f, d * 0.83, 0.62, 0.42, 0.24, d); mud(M, f, d * -1.93, 0.56, 0.22, 0.24, d); if (s < 0) shut(M, f, [[-1.62, 0.955], [-1.47, 0.955], [-1.47, 1.065], [-1.62, 1.065]], { closed: true });
  });
  shut(M, "H", [[-0.80, -1.16], [-0.785, -1.60], [-0.75, -1.95], [-0.68, -2.14], [-0.56, -2.22], [-0.30, -2.26], [0.30, -2.26], [0.56, -2.22], [0.68, -2.14], [0.75, -1.95], [0.785, -1.60], [0.80, -1.16]], { miss: 1.0 }); M.decals(3, () => M.text("H", "MEDICAL", 0, -1.80, 0.17, MED, { miss: 1.08, gap: 2, cut: 2 })); M.decals(3, () => { M.text("T", "M1", 0, -1.22, 0.46, MED, { miss: 1.65, gap: 4 }); M.text("B", "MEDICAL CAR", 0, 0.975, 0.052, MED, { miss: 2.38, gap: 2 }); });
  both((s) => { flasher(M, s * 0.33, 0.585, 2.415, 0.15, 0.036, BLUE, s > 0 ? 0 : 1); M.smooth().tube([[s * 0.655, 1.70, 0.08], [s * 0.675, 1.765, -0.02], [s * 0.665, 1.775, -0.9], [s * 0.65, 1.755, -1.72], [s * 0.63, 1.69, -1.84]], 0.015, C.blackGloss, 6); M.flat(); mudFlap(M, s * 0.82, 0.27, -1.84, 0.22, 0.22); M.smooth().cyl(s * 0.52, 0.33, -2.36, 0.040, 0.12, "z", C.chrome, 10, { cap: C.well, ch: 0.004 }); M.flat(); });
  chevrons(M, 0, 0.70, 0.645, 0.785, C.reflRed, C.reflYellow, { miss: 2.40, size: 0.10 }); shut(M, "B", [[-0.72, 1.05], [-0.72, 0.632], [0.72, 0.632], [0.72, 1.05]], { miss: 2.38 }); M.onPlane(2.424, () => numberPlate(M, "B", 0, 0.90, "M1")); M.onPlane(2.446, () => numberPlate(M, "F", 0, 0.435, "M1")); M.box(0, 0.435, 2.425, 0.48, 0.12, 0.036, C.ink, { skip: "Z" });
  M.flat().box(0, 1.690, -2.09, 1.12, 0.032, 0.22, C.blackGloss, { ch: 0.012 }); M.box(0, 1.695, -2.205, 0.40, 0.020, 0.012, C.lensRed); aerial(M, 0.30, 1.735, -1.62, 0.16); aerial(M, -0.30, 1.735, -1.50, 0.34); dome(M, 0, 1.69, 0.14);
  lightBar(M, 1.785, -0.18, 1.18, [AMBER, BLUE, AMBER, GREEN, AMBER, BLUE, AMBER]); mirrorPod(M, doors[0], 0.895, 1.215, 0.86, { w: 0.19, pt: W, n: 18 });
  for (const [b, x, z] of [[1, 1, S.axF], [2, -1, S.axF], [3, 1, S.axR], [4, -1, S.axR]]) wheel(M, b, x * S.track / 2, S.wheelR, z, 0.255, { rimR: 0.262, rim: C.rim });
}
Object.assign(C, { bagRed: tinted(C.red, { rough: 0.85, dirt: 0 }), bagGreen: tinted(C.green, { rough: 0.85, dirt: 0, retro: 0 }) });

// ---------------------------------------------------------------- 7. course car
export function courseCar(M, S) {
  M.clean = 0.55; const { body: PACE, letter: INK, band: BAND } = LOOK.pace;
  const side = spline([[0.18, 0.865], [0.30, 0.905], [0.50, 0.930], [0.60, 0.930], [0.72, 0.934], [0.795, 0.957], [0.815, 0.956], [0.86, 0.926], [0.90, 0.912], [1.0, 0.865]]), plan = (z) => (z > 1.0 ? 1 - 0.060 * ((z - 1.0) / 0.98) ** 2 : z < -1.2 ? 1 - 0.050 * ((-1.2 - z) / 0.78) ** 2 : 1);
  const hip = (z, a, k) => k * Math.exp(-(((z - a) / 0.46) ** 2)), hw = (y, z) => side(y) * plan(z) + (hip(z, S.axF, 0.016) + hip(z, S.axR, 0.030)) * clamp((y - 0.3) * 3, 0, 1), W = PACE, F = 1.96, B = -1.96;
  const top = spline([[-1.96, 0.958], [-1.2, 0.952], [1.0, 0.910], [1.5, 0.868], [1.96, 0.790]]), line = spline([[-1.96, 0.845], [-1.0, 0.818], [1.0, 0.790], [1.96, 0.690]]), low = (z) => mix(0.21, 0.235, clamp((-z - 1) / 1, 0, 1)), lamp = [0.24, 1.06], tail = [0.14, 1.0];
  const sh = shell(M, {
    hw, rx: (u) => (u > F ? mix(0.055, 0.10, clamp(u - F, 0, 1)) : 0.055), rollF: 0.74, ry: (u) => (u > F ? 0.045 : 0.040), z: [F, 1.46, 1.02, 0.5, -0.18, -0.94, -1.39, B], arches: [{ z: S.axF, y: 0.35, r: 0.395, m: 0.02, mr: 0.03 }, { z: S.axR, y: 0.35, r: 0.40, m: 0.02, mr: 0.03 }], frame: W,
    rows: (z) => { const l = line(z); return [low(z), 0.30, 0.50, Math.min(0.60, l - 0.09), l - 0.055, l, l + 0.018, top(z) - 0.040]; },
    nose: { c: F, z: 2.385, flat: 0.52, bow: 0.105, k: 0.86, prof: spline([[0.18, 0.012], [0.26, 0.020], [0.40, 0.012], [0.50, -0.005], [0.58, -0.045], [0.66, -0.105]]), ts: [0.24, 0.42, 0.60, 0.80, 1.06, 1.28, 1.5, 1.75, 2], rows: [[0.20, 0.185, 0.185], [0.285, 0.255, 0.255], [0.45, 0.405, 0.390], [0.545, 0.495, 0.480], [0.592, 0.540, 0.520], [0.660, 0.608, 0.578], [0.675, 0.622, 0.592], [0.705, 0.648, 0.616]] },
    tail: { c: B, z: -2.375, flat: 0.68, bow: 0.050, k: 0.80, prof: spline([[0.25, -0.035], [0.45, 0.012], [0.62, 0.015], [0.75, 0.0], [0.92, 0.008]]), ts: [0.14, 0.40, 0.70, 1, 1.5, 2], rows: [[0.27, 0.27, 0.27], [0.36, 0.36, 0.36], [0.52, 0.52, 0.52], [0.63, 0.63, 0.63], [0.735, 0.735, 0.735], [0.835, 0.835, 0.835], [0.853, 0.853, 0.853], [0.905, 0.900, 0.898]] },
    paint: (i, j, q) => (!M.far && ((j === 4 && q.u > F + lamp[0] && q.u < F + lamp[1]) || (j === 1 && (q.u > F + 0.60 || (q.u > F + 0.24 && q.u < F + 0.42))) || (j === 4 && q.u < B - tail[0] && q.u > B - tail[1])) ? null : q.arch ? W : j === 0 || (j === 1 && q.u < B) ? C.blackGloss : W),
  });
  const bonnet = spline([[0.95, 0.962], [1.5, 0.925], [1.96, 0.824], [2.2, 0.718], [2.38, 0.604]]); lid(M, sh, 1.02, bonnet, W, { crest: 0.006 }); lid(M, sh, -1.39, spline([[-2.38, 0.955], [-2.0, 1.012], [-1.3, 1.020]]), W, { dir: -1, crest: 0.004 }); apron(M, sh, -1.42, 1.06, W);
  arch(M, sh, 0, { w: 0.052, out: 0.024, pt: W }); arch(M, sh, 1, { w: 0.056, out: 0.026, pt: W }); rocker(M, sh, 1.04, -0.965, { y0: 0.175, y1: 0.292, out: 0.022, pt: C.blackGloss }); underbody(M, 1.1, 0.15, 0.30, -2.2, 2.15, [{ z: S.axF, r: 0.42 }, { z: S.axR, r: 0.42 }], 0.82);
  const g = { levels: [{ y: 0.885, zF: 1.180, zR: -1.985, w: 0.862 }, { y: 0.955, zF: 1.055, zR: -1.850, w: 0.846 }, { y: 1.12, zF: 0.760, zR: -1.560, w: 0.784 }, { y: 1.272, zF: 0.465, zR: -1.255, w: 0.712 }], glass: [1, 3], roof: { r: 0.115, crown: 0.030, f: 2.4, b: 2.4 }, front: { x: 0.12, z: 0.20 }, rear: { x: 0.15, z: 0.26 }, bow: 0.075, rearGlass: C.tint, posts: [-0.18], post: 0.085, panes: ["glass", "glass"], pillar: C.blackGloss, paint: () => W, frame: W }, up = upper(M, g); M.shell(0);
  if (!M.far) {
    cabin(M, S, { w: 0.80, wf: 0.76, fire: 1.12, dash: { z: 0.62, y: 0.880, h: 0.24 }, foot: [1.06, 0.950], back: -1.50, wall: 0, belt: 0.94, frame: W, drive: 1, reach: 0.40, reachY: 0.34, tilt: 0.36, wheelR: 0.175, hump: 0.2 });
    M.flat().sheet([0, 0.86, -1.62], [1, 0, 0], [0, 0.10, -1], 1.52, 0.70, C.carpet); M.quad([-0.80, 0.24, -1.30], [0.80, 0.24, -1.30], [0.78, 0.86, -1.30], [-0.78, 0.86, -1.30], C.carpet); both((s) => { const q = [[s * 0.80, 0.24, 1.0], [s * 0.80, 0.24, -1.5], [s * 0.84, 0.90, -1.5], [s * 0.84, 0.90, 1.0]]; if (s > 0) q.reverse(); M.quad(...q, C.dashLow); });
    // slim lamps, a wide mouth with a net of bars, a band of light across the tail
    headLamp(M, sh, [sh.i(F + lamp[1]), sh.i(F + lamp[0]), 4, 5], { depth: 0.085, trim: false, bowls: [[0.20, 0.46, 0.026, 0.62], [0.40, 0.48, 0.026, 0.62], [0.60, 0.50, 0.026, 0.62]], strips: [[0.05, 0.90, 0.95, 0.90, 0.010, C.drl], [0.76, 0.46, 0.93, 0.50, 0.026, C.amberIn, 0.015]] });
    grille(M, sh, [sh.i(F + 2), sh.i(F + 0.60), 1, 2], { n: 4, h: 0.013, depth: 0.12, back: 0.030, pt: C.slats, frame: C.aluDull, fw: 0.022, posts: 3 });
    pocket(M, sh, [sh.i(F + 0.42), sh.i(F + 0.24), 1, 2], 0.07, C.slot, C.slot, { shrink: 0.90 }); // the duct to the brakes at each corner
    tailLamp(M, sh, [sh.i(B - tail[0]), sh.i(B - tail[1]), 4, 5], { depth: 0.035, bars: [[0.05, 0.72, 0.98, 0.72, 0.016, C.bar], [0.05, 0.30, 0.50, 0.30, 0.024, C.bar], [0.52, 0.30, 0.66, 0.30, 0.024, C.amberIn]] });
  }
  M.shell(0); glazing(M, up, g, { wipers: [[[0.55, 0.975], [0.34, 1.075], 0.70], [[-0.10, 0.975], [-0.30, 1.075], 0.70]], cowl: [bonnet, 0.13], missB: 1.6, len: 0.6 });
  sides((f, d) => {
    shut(M, f, [[d * 0.94, 0.90], [d * 0.94, 0.302], [d * -0.88, 0.302], [d * -0.98, 0.56], [d * -1.00, 0.93]]); shut(M, f, [[d * -0.18, 0.302], [d * -0.18, 0.92]]);
    grip(M, f, d * -0.04, 0.852, 0.18, W); grip(M, f, d * -0.84, 0.862, 0.18, W); M.decals(1, () => { M.rect(f, d * -0.02, 0.548, 1.90, 0.115, BAND, { cut: 5 }); M.rect(f, d * -0.02, 0.613, 1.90, 0.012, INK, { cut: 5 }); }); M.decals(3, () => { M.text(f, "SAFETY CAR", d * -0.02, 0.652, 0.120, INK, { gap: 1.5 }); M.text(f, LOOK.circuit, d * -0.02, 0.422, 0.048, INK, { gap: 1, fit: 1.3 }); }); arrows(M, f, d > 0 ? -0.86 : -0.90, d > 0 ? 0.90 : 0.86, 0.330, 0.075, C.letterInk, C.reflYellow, d);
    mud(M, f, d * 0.86, 0.42, 0.34, 0.20, d); mud(M, f, d * -1.90, 0.44, 0.24, 0.20, d); shut(M, f, [[d * -1.42, 0.835], [d * -1.29, 0.835], [d * -1.29, 0.930], [d * -1.42, 0.930]], { closed: true });
  });
  shut(M, "H", [[-0.76, -1.16], [-0.74, -1.60], [-0.68, -1.95], [-0.56, -2.13], [-0.30, -2.20], [0.30, -2.20], [0.56, -2.13], [0.68, -1.95], [0.74, -1.60], [0.76, -1.16]], { miss: 0.85 }); M.decals(3, () => { M.text("H", "SAFETY", 0, -1.90, 0.19, INK, { miss: 0.85, gap: 2, cut: 3, cutV: 3, lift: 0.005 }); M.text("T", "S1", 0, -0.98, 0.40, INK, { miss: 1.33, gap: 4 }); }); if (!M.far) both((s) => { M.decals(2, () => M.patch("H", [[s * 0.30, -1.62], [s * 0.56, -1.56], [s * 0.56, -1.44], [s * 0.30, -1.50]], tinted(C.black, { rough: 0.6 }), { cut: 2, miss: 0.86 })); M.frame("H", [[s * 0.30, -1.62], [s * 0.56, -1.56], [s * 0.56, -1.44], [s * 0.30, -1.50]], 0.012, 0.010, C.blackGloss, { miss: 0.86, step: 0.3 }); });
  both((s) => {
    flasher(M, s * 0.34, 0.462, 2.385, 0.15, 0.03, AMBER, s > 0 ? 0 : 1);
    M.flat().box(s * 0.52, 1.09, -2.16, 0.022, 0.24, 0.12, C.blackGloss, { tz: 0.8, dz: -0.06 }); M.box(s * 0.80, 1.235, -2.24, 0.016, 0.13, 0.32, C.blackGloss, { ch: 0.005 }); M.smooth().lathe(s * 0.44, 0.33, -2.44, "z", [[0.036, 0.10], [0.036, 0.004], [0.046, 0], [0.050, 0.02], [0.050, 0.12]], 16, C.chrome); M.cyl(s * 0.44, 0.33, -2.36, 0.040, 0.02, "z", C.well, 12); M.flat();
  });
  bumper(M, 2.45, 0.150, 0.190, 0.88, 0.58, C.blackGloss, 1, 0.14); M.flat().box(0, 0.30, -2.36, 1.16, 0.18, 0.10, C.blackGloss, { ch: 0.02 }); for (let k = -2; k <= 2; k++) M.box(k * 0.17, 0.25, -2.40, 0.016, 0.15, 0.12, C.blackGloss);
  M.box(0, 1.235, -2.24, 1.60, 0.028, 0.28, C.blackGloss, { ch: 0.008, rx: -0.12 }); numberPlate(M, "B", 0, 0.60, "S1", { miss: 2.38 }); M.onPlane(2.394, () => chevrons(M, 0.27, 0.62, 0.52, 0.62, C.reflOrange, C.reflYellow, { size: 0.10 })); shut(M, "B", [[-0.86, 0.72], [0.86, 0.72]], { miss: 2.38 }); shut(M, "B", [[-0.60, 0.93], [-0.60, 0.72]], { miss: 2.38 }); shut(M, "B", [[0.60, 0.93], [0.60, 0.72]], { miss: 2.38 });
  lightBar(M, 1.455, -0.30, 1.12, [AMBER, AMBER, GREEN, CLEAR, GREEN, AMBER, AMBER], { d: 0.24 }); aerial(M, 0.42, 1.355, -0.98, 0.12); aerial(M, -0.42, 1.355, -0.98, 0.12); dome(M, 0, 1.335, 0.06, 0.042);
  if (!M.far) M.onPlane(2.394, () => { M.decals(1, () => M.rect("B", 0, 0.778, 0.86, 0.082, tinted(C.black, { rough: 0.25 }), { lift: 0.002 })); M.decals(3, () => M.text("B", "SAFETY CAR", 0, 0.752, 0.054, C.ledText, { gap: 3, lift: 0.004 })); }); M.fine(() => { M.smooth().tube([[0.50, 0.21, 2.33], [0.50, 0.215, 2.47], [0.50, 0.185, 2.49], [0.50, 0.175, 2.36]], 0.012, C.red, 5); M.flat(); }); mirrorPod(M, { left: 0, right: 0 }, 0.868, 1.020, 0.74, { w: 0.180, h: 0.115, deep: 0.13, arm: 0.105, drop: 0.030, pt: W });
  for (const [b, x, z] of [[1, 1, S.axF], [2, -1, S.axF], [3, 1, S.axR], [4, -1, S.axR]]) wheel(M, b, x * S.track / 2, S.wheelR, z, 0.265, { rimR: 0.248, rim: C.rimDark });
}
