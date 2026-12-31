/**
 * fleet-gear.js: what service vehicles carry in the open: straps on hooks, boards for soft ground, wedges, tools, cans, bags, bottles, lashing rings,
 * scene lights, camera domes. Each is a few dozen triangles; from the distance most of it is left out (Kit.fine).
 */
import { C, CODE, TAU, both, mix, paint, tinted } from "./fleet-kit.js";

Object.assign(C, {
  strapGreen: paint(0x1c7a3e, 0.75, 0, { dirt: 0.4 }), strapBlue: paint(0x23489a, 0.75, 0, { dirt: 0.4 }), board: paint(0xe25a0c, 0.7, 0, { dirt: 0.8 }), wedge: paint(0xe0b20a, 0.65, 0, { dirt: 0.8 }), can: paint(0x3d4a2c, 0.5, 0.2, { dirt: 0.6 }), shaft: paint(0xb98a4c, 0.7, 0, { dirt: 0.5 }), blade: paint(0x5d6468, 0.45, 0.85), bristle: paint(0x9a2a1a, 0.95, 0, { dirt: 0.6 }),
  bagBlue: paint(0x1d3f7c, 0.85, 0, { dirt: 0, ao: 0.8 }), bagBand: paint(0xd8dc4a, 0.4, 0, { retro: 1, dirt: 0 }), ledText: paint(0xf08a10, 0.3, 0, { lamp: 2, dirt: 0 }), tint: paint(0x030506, 0.04, 0, { code: CODE.GLASS, dirt: 0, ao: 0.60 }),
});

/** Ratchet straps, slings or chains in loops on a rail. x, y, z of the first hook; they hang against a wall, out: towards -Z (-1) or +Z. */
export function hung(M, x, y, z, list, { step = 0.115, out = -1 } = {}) {
  if (M.far) return; const n = list.length; M.fine(() => {
    M.box(x + ((n - 1) * step) / 2, y + 0.018, z + out * 0.012, n * step + 0.04, 0.028, 0.024, C.steel); M.smooth();
    list.forEach(([pt, len, r = 0.014], k) => { const X = x + k * step, w = 0.030, p = [], Z = z + out * 0.032; for (let i = 0; i <= 10; i++) { const a = (i / 10) * TAU, s = Math.sin(a), c = Math.cos(a); p.push([X + s * w * (0.6 + 0.4 * (1 - c) / 2), y - len / 2 + (c * len) / 2, Z + out * 0.010 * Math.abs(s)]); } M.tube(p, r, pt, 4, pt === C.steel ? null : "strap"); });
    M.flat(); for (let k = 0; k < n; k++) M.box(x + k * step, y + 0.004, z + out * 0.030, 0.012, 0.014, 0.05, C.ink);
  });
}
/** Two boards to drive out of soft ground on, upright against a rail that runs along Z. */
export function sandBoards(M, x, y, z, len = 1.25, h = 0.30) { if (M.far) return; for (const e of [0, 0.028]) { M.flat().box(x + e, y, z, 0.022, h, len, C.board, { ch: 0.008 }); if (e) M.fine(() => { for (let k = 0; k < 5; k++) M.box(x + e + 0.012, y, z + (k - 2) * len * 0.18, 0.006, h * 0.62, 0.05, C.ink, { skip: "x" }); }); } }
/** Wheel wedge, its slope towards dir along Z. */
export function wedge(M, x, y, z, dir = 1, k = 1) { if (M.far) return; M.fine(() => { M.flat().plate("x", [[z - dir * 0.11 * k, y], [z + dir * 0.11 * k, y], [z - dir * 0.09 * k, y + 0.12 * k]], x - 0.05 * k, x + 0.05 * k, C.wedge); }); }
/** Shovel and broom side by side along Z, from z0 (handle) to z1. */
export function longTools(M, x, y, z0, z1) {
  if (M.far) return; M.fine(() => {
    M.smooth().tube([[x, y, z0], [x, y, z1]], 0.016, C.shaft, 5); M.tube([[x - 0.09, y, z0], [x - 0.09, y, z1 - 0.05]], 0.013, C.shaft, 5); M.flat(); const s = Math.sign(z1 - z0);
    M.box(x, y + 0.004, z1 + s * 0.13, 0.20, 0.014, 0.28, C.blade, { ch: 0.005 }); M.box(x - 0.09, y - 0.01, z1 + s * 0.02, 0.10, 0.05, 0.34, C.shaft, { ch: 0.01 }); M.box(x - 0.09, y - 0.06, z1 + s * 0.02, 0.085, 0.07, 0.33, C.bristle);
    for (const t of [0.2, 0.75]) M.box(x - 0.045, y, mix(z0, z1, t), 0.16, 0.045, 0.03, C.ink);
  });
}
/** Fuel can with its spout and pressed cross. */
export function jerry(M, x, y, z, pt = C.can) { if (M.far) return; M.flat().box(x, y + 0.20, z, 0.15, 0.38, 0.30, pt, { ch: 0.03 }); M.fine(() => { M.box(x, y + 0.42, z, 0.03, 0.03, 0.20, pt); M.smooth().cyl(x, y + 0.41, z + 0.11, 0.028, 0.06, "y", C.ink, 7); M.flat(); }); }
/** Crew bag with a reflecting band, handles and a white tag. */
export function bag(M, x, y, z, w, h, d, pt) {
  M.flat().box(x, y + h / 2, z, w, h, d, pt, { ch: Math.min(0.06, h * 0.25), tx: 0.94, tz: 0.90 }); if (M.far) return;
  M.fine(() => { M.box(x, y + h * 0.40, z, w * 1.006, h * 0.17, d * 1.006, C.bagBand, { skip: "yY" }); both((s) => { const X = x + s * w * 0.24; M.smooth().tube([[X, y + h * 0.95, z - d * 0.20], [X, y + h + 0.045, z - d * 0.10], [X, y + h + 0.045, z + d * 0.10], [X, y + h * 0.95, z + d * 0.20]], 0.010, C.ink, 4); }); M.flat().box(x, y + h * 0.72, z - d * 0.475, w * 0.24, h * 0.18, 0.008, C.white2); });
}
/** Oxygen bottle lying along Z, white shoulder, valve. */
export function bottle(M, x, y, z, len = 0.5, r = 0.065, pt = C.alu) { if (M.far) return; M.smooth().lathe(x, y, z, "z", [[0, -len / 2], [r, -len / 2 + 0.02], [r, len * 0.30], [r * 0.5, len * 0.44], [r * 0.3, len * 0.47]], 10, (i) => (i < 2 ? pt : C.white)); M.fine(() => M.cyl(x, y, z + len * 0.52, 0.018, 0.05, "z", C.brass, 6)); M.flat(); }
/** Ring to lash things to, lying on a deck edge. */
export function lashRing(M, x, y, z) { if (M.far) return; M.fine(() => { const p = []; for (let k = 0; k <= 6; k++) { const a = (k / 6) * TAU; p.push([x + Math.cos(a) * 0.026, y + 0.012 + Math.max(0, Math.cos(a)) * 0.010, z + Math.sin(a) * 0.036]); } M.smooth().tube(p, 0.0065, C.steel, 4); M.flat(); }); }
/** Row of white diodes that lights up the ground beside a vehicle. s: side; f: along Z when the light stands on a side, else on the tail. */
export function sceneLight(M, x, y, z, w, side) { const L = side ? [[0, 0, -side], [x + side * 0.0145, y, z]] : [[-1, 0, 0], [x, y, z - 0.0145]]; M.flat().box(x, y, z, side ? 0.026 : w, 0.055, side ? w : 0.026, C.blackGloss, { ch: 0.006 }); if (!M.far) M.decals(1, () => M.sheet(L[1], L[0], [0, 1, 0], w * 0.94, 0.042, C.work, "work", { crop: [0.04, 0.14, 0.96, 0.46] })); }
/** Camera in a dark dome on a white foot. */
export function dome(M, x, y, z, r = 0.05) { if (M.far) return; M.fine(() => { M.smooth().lathe(x, y - 0.01, z, "y", [[r * 1.25, 0], [r * 1.15, 0.022], [r * 0.95, 0.030]], 10, C.white); M.lathe(x, y + 0.016, z, "y", [[r * 0.95, 0], [r * 0.80, r * 0.62], [r * 0.42, r * 0.92], [0, r]], 10, C.blackGloss); M.flat(); }); }
