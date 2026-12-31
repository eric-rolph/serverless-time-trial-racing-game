/**
 * fleet-buggy.js: the open four-wheeler of the marshals. It brings two people and what they need to their post: extinguishers, brooms, powder, cones.
 * fleet-posts.js puts one behind the barrier near a post.
 */
import { AMBER, C, CODE, both, tinted } from "./fleet-kit.js";
import { LOOK } from "./fleet-look.js";
import { bag, jerry, longTools, wedge } from "./fleet-gear.js";
import { beaconPot, cones, extinguisher, mudFlap, numberPlate, shut, underbody, wheel, workLight } from "./fleet-parts.js";

export function marshalBuggy(M, S) {
  const { body: W, letter: INK } = LOOK.truck, f = !M.far, cage = C.blackGloss, X = 0.66; M.clean = 1.15;
  // nose: a wedge of plastic between the wheels, its lid, a bar before it
  const nose = [[1.42, 0.52], [1.44, 0.78], [1.30, 0.94], [0.62, 1.06], [0.52, 0.98], [0.52, 0.40], [1.24, 0.38]];
  M.flat().plate("x", nose, -0.44, 0.44, W); both((s) => { // wings over the front wheels
    const q = [[1.38, 0.76], [1.30, 0.86], [0.98, 0.93], [0.70, 0.90], [0.56, 0.78]], rows = q.map(([z, y]) => [[s * 0.43, y + 0.035, z], [s * 0.62, y + 0.020, z], [s * 0.735, y - 0.030, z], [s * 0.75, y - 0.080, z]]); M.smooth(); M.loft(rows, W, { flip: s > 0 }); M.loft(rows.map((r) => r.map(([x, y, z]) => [x, y - 0.012, z])), C.plastic, { flip: s < 0 }); M.flat();
  });
  M.shell(0);
  if (f) {
    M.decals(2, () => { M.patch("F", [[-0.30, 0.60], [0.30, 0.60], [0.34, 0.76], [-0.34, 0.76]], tinted(C.black, { rough: 0.6 }), { miss: 1.44 }); }); for (let k = 0; k < 3; k++) M.frame("F", [[-0.29, 0.635 + k * 0.045], [0.29, 0.635 + k * 0.045]], 0.018, 0.012, C.plastic, { miss: 1.44, open: true, step: 1 });
    shut(M, "H", [[-0.40, -0.66], [-0.40, -1.24], [0.40, -1.24], [0.40, -0.66]], { miss: 1.0 }); M.decals(3, () => M.text("H", "MARSHAL", 0, -1.06, 0.105, INK, { miss: 1.0, gap: 1.5, fit: 0.74 })); numberPlate(M, "F", 0, 0.48, "Q1", { miss: 1.44 });
  }
  both((s) => { M.flat().box(s * 0.385, 0.845, 1.352, 0.13, 0.085, 0.06, C.blackGloss, { ch: 0.012, rx: -0.5 }); if (f) M.decals(1, () => M.sheet([s * 0.385, 0.852, 1.388], [1, 0, 0], [0, 1, -0.55], 0.115, 0.070, C.head, "headB", { flip: s < 0, crop: [0, 0, 0.8, 1] })); });
  M.smooth().tube([[0.40, 0.42, 1.36], [0.40, 0.56, 1.50], [0.38, 0.74, 1.52], [-0.38, 0.74, 1.52], [-0.40, 0.56, 1.50], [-0.40, 0.42, 1.36]], 0.022, cage, 7); M.flat();
  if (f) { M.box(0, 0.50, 1.47, 0.32, 0.10, 0.07, C.chassis, { ch: 0.01 }); M.smooth().cyl(0, 0.50, 1.485, 0.034, 0.18, "x", C.rope, 10); M.flat(); }
  // floor, sills, seats, wheel
  underbody(M, 0.70, 0.26, 0.40, -1.36, 1.24, [{ z: S.axF, r: 0.40 }, { z: S.axR, r: 0.40 }], 0.58); M.flat().box(0, 0.405, 0.05, 1.22, 0.030, 0.98, C.step); if (f) M.tiled([0, 0.4225, 0.16], [0, 0, 1], [1, 0, 0], 0.74, 1.18, C.step, "checker", 0.12);
  both((s) => { M.box(s * 0.62, 0.40, 0.04, 0.10, 0.12, 1.04, C.plastic, { ch: 0.02 }); });
  M.box(0, 0.86, 0.50, 1.16, 0.22, 0.10, C.cabin, { ch: 0.03 });
  for (const x of [0.31, -0.31]) { M.box(x, 0.60, -0.20, 0.46, 0.12, 0.46, C.seatSide, { ch: 0.035 }); M.box(x, 0.52, -0.20, 0.40, 0.16, 0.40, C.dashLow); M.box(x, 0.90, -0.45, 0.44, 0.58, 0.10, C.seatSide, { ch: 0.035, rx: -0.16, tx: 0.88 }); if (f) M.box(x + 0.06, 0.92, -0.388, 0.045, 0.52, 0.008, C.belt, { rx: -0.16, rz: 0.35 }); }
  if (f) { const w = []; for (let k = 0; k <= 12; k++) { const a = (k / 12) * Math.PI * 2; w.push([0.31 + Math.cos(a) * 0.16, 0.98 + Math.sin(a) * 0.12, 0.24 + Math.sin(a) * 0.10]); } M.smooth().tube(w, 0.013, C.ink, 5); M.tube([[0.31, 0.98, 0.24], [0.31, 0.86, 0.44]], 0.020, C.ink, 5); M.tube([[0.16, 0.98, 0.24], [0.46, 0.98, 0.24]], 0.011, C.ink, 4); M.flat(); }
  // cage with its roof, half a screen
  M.smooth(); both((s) => { M.tube([[s * 0.60, 0.98, 0.56], [s * 0.60, 1.72, 0.16], [s * 0.58, 1.80, 0.04], [s * 0.58, 1.82, -0.50], [s * 0.60, 1.76, -0.60], [s * 0.62, 0.62, -0.64]], 0.024, cage, 7); M.tube([[s * 0.60, 1.62, -0.61], [s * 0.60, 0.90, -1.30]], 0.020, cage, 6); }); for (const [y, z] of [[1.80, 0.04], [1.82, -0.50], [1.20, -0.63]]) M.tube([[-0.58, y, z], [0.58, y, z]], 0.020, cage, 6); M.flat();
  M.box(0, 1.855, -0.24, 1.26, 0.035, 0.78, W, { ch: 0.012 }); M.shell(0); M.decals(3, () => M.text("T", "Q1", 0, -0.40, 0.30, INK, { miss: 1.87, gap: 3 }));
  if (f) { const P = [[-0.575, 1.06, 0.515], [0.575, 1.06, 0.515], [0.575, 1.40, 0.330], [-0.575, 1.40, 0.330]]; M.quad(...P, C.glass); M.quad(...P.slice().reverse(), C.glass); M.box(0, 1.405, 0.328, 1.16, 0.022, 0.018, C.rubber); }
  both((s) => { if (!f) return; M.smooth().tube([[s * 0.60, 1.18, 0.45], [s * 0.72, 1.22, 0.46]], 0.010, C.ink, 5); M.flat().box(s * 0.78, 1.24, 0.46, 0.14, 0.10, 0.04, C.plastic, { ch: 0.014 }); M.sheet([s * 0.78, 1.24, 0.438], [-1, 0, 0], [0, 1, 0], 0.12, 0.08, C.mirror); });
  // bed: floor, sides, what is in it
  const y0 = 0.80, zF = -0.70, zB = -1.42, zm = (zF + zB) / 2, L = zF - zB; M.box(0, y0 - 0.03, zm, 1.24, 0.05, L, C.bed); if (f) M.tiled([0, y0 - 0.004, zm], [1, 0, 0], [0, 0, -1], 1.18, L - 0.04, C.bed, "rib", 0.24);
  both((s) => { M.box(s * 0.62, y0 + 0.09, zm, 0.035, 0.24, L, W, { ch: 0.010 }); }); M.box(0, y0 + 0.09, zB, 1.24, 0.24, 0.035, W, { ch: 0.010 }); M.box(0, y0 + 0.09, zF, 1.20, 0.24, 0.03, C.plastic); M.box(0, 0.62, -1.05, 0.62, 0.30, 0.60, C.chassis);
  M.shell(0); extinguisher(M, 0.46, y0, -0.86, 0.95); extinguisher(M, 0.24, y0, -0.86, 0.95); extinguisher(M, 0.46, y0, -1.08, 0.95, C.ink); cones(M, -0.42, y0, -0.92, 4, 0.72); jerry(M, 0.02, y0, -0.94, C.red); bag(M, -0.10, y0, -1.26, 0.44, 0.24, 0.24, C.bagBlue); wedge(M, 0.50, y0, -1.28); longTools(M, -0.555, 1.005, -0.52, -1.42);
  // tail: lamps, bars, plate, flaps
  both((s) => { M.flat().box(s * 0.53, 0.70, -1.430, 0.12, 0.09, 0.03, C.ink); M.decals(1, () => M.sheet([s * 0.53, 0.70, -1.447], [-1, 0, 0], [0, 1, 0], 0.105, 0.075, C.tail, "roundRed")); mudFlap(M, s * S.track / 2, 0.42, -1.44, 0.24, 0.26); });
  if (f) { M.decals(1, () => M.sheet([0, y0 + 0.09, zB - 0.0185], [-1, 0, 0], [0, 1, 0], 1.18, 0.10, C.reflYellow)); M.decals(2, () => M.sheet([0, y0 + 0.09, zB - 0.0190], [-1, 0, 0], [0, 1, 0], 1.18, 0.10, { ...C.warn, code: CODE.LETTER }, "diag", { crop: [0, 0, 0.34, 1] })); M.box(0, 0.42, -1.45, 0.08, 0.06, 0.12, C.steel); for (const s of [1, -1]) M.decals(3, () => { const at = [s > 0 ? "L" : "R", (s > 0 ? -1 : 1) * zm]; M.text(at[0], "MARSHAL", at[1], y0 + 0.070, 0.085, INK, { miss: 0.64, gap: 1.5, fit: 0.62 }); M.text(at[0], LOOK.circuit, at[1], y0 + 0.010, 0.036, INK, { miss: 0.64, gap: 1, fit: 0.62 }); }); }
  beaconPot(M, 0, 1.895, -0.52, AMBER, 2, 0.055, 0.11); both((s) => workLight(M, s * 0.36, 1.835, 0.175, 0.15, 0.07));
  for (const [b, x, z] of [[1, 1, S.axF], [2, -1, S.axF], [3, 1, S.axR], [4, -1, S.axR]]) {
    if (f) M.fine(() => { M.smooth(); const s = x; M.cyl(s * (S.track / 2 - 0.22), S.wheelR, z, 0.035, 0.22, "x", C.chassis, 8); M.tube([[s * 0.36, 0.80, z - 0.04], [s * 0.46, S.wheelR + 0.03, z]], 0.030, C.red, 7); M.flat(); });
    wheel(M, b, x * S.track / 2, S.wheelR, z, 0.24, { rimR: 0.165, style: "steel", rim: C.rimDark, nuts: 4, lugs: 0 });
  }
}
