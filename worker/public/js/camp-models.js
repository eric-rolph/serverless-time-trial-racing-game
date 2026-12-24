/**
 * camp-models.js: what stands and lies about in a camp, for eyes two metres away. Loaded late by race-day-world.js, which swaps these in for
 * its plain models. Each model names the same parts, in the same order and places, as the plain one: that is what breaking and mending rely on.
 */
import { CELLS, SHEET } from "./camp-atlas.js";
import { clamp, kitOf, mix, noise } from "./camp-kit.js";
import { dogBones, drawDog } from "./camp-dog.js";
import { FIRE, PHOTO, SCREEN } from "./camp-look.js";

const TAU = Math.PI * 2, PI = Math.PI;

export function campModels(base) {
  const { VenueKit, THREE, K_SOLID, K_CLOTH, K_GLOW, K_NIGHT, plain } = base;
  const Base = kitOf(VenueKit, THREE, { K_SOLID, K_CLOTH });
  class Kit extends Base { constructor() { super(); this.food = FOOD; this.fine = Object.create(COACH); } }
  const at4 = (n, f) => Array.from({ length: n }, (_, i) => f(i));

  // ---------------------------------------------------------------- food, y = what it lies on
  const lump = (R, h, n, wob, seed) => { // round, a little uneven: rows for a lathe with an uneven rim
    const rim = at4(n, (k) => 1 + wob * (noise(k * 3.1 + seed) - 0.5) * 2);
    return (x, y, z, rows) => rows.map(([r, e]) => at4(n, (k) => { const a = (k / n) * TAU; return [x + Math.cos(a) * r * R * mix(1, rim[k], r), y + e * h, z + Math.sin(a) * r * R * mix(1, rim[k], r)]; }));
  };
  /** Place on a round picture: share of its radius, share of the turn. */
  const spot = (r, t, turn = 0) => [0.5 + 0.48 * r * Math.cos(t * TAU + turn), 0.5 + 0.48 * r * Math.sin(t * TAU + turn)];
  const FOOD = {
    bunBottom(k, x, y, z, R = 0.053) {
      k.paint(0xc07a34, 0.72).clean(); k.loft(lump(R, 0.018, 12, 0.02, x * 7)(x, y, z, [[0.80, 0], [0.97, 0.3], [1, 0.62], [0.96, 1]]), { closed: true, flip: true });
      k.round("toast", x, z, R * 0.98); k.loft(lump(R, 0.018, 12, 0.02, x * 7)(x, y, z, [[0.96, 1], [0.5, 1.08], [0.001, 1.1]]), { closed: true, flip: true });
    },
    bunTop(k, x, y, z, R = 0.054, turn = 0) {
      const own = noise(x * 47 + z * 31), lean = 0.10 * (noise(x * 13 - z * 7) - 0.5); R *= 0.95 + 0.08 * own; k.photo("bun", { hex: own < 0.4 ? 0xe6f6ee : own < 0.75 ? 0xd8ecde : 0xf0fcf6, gain: 1.12 }); k.loft(at4(6, (i) => [Math.cos((i / 5) * PI * 0.5) ** 0.72, Math.sin((i / 5) * PI * 0.5)]).map(([r, e]) => at4(14, (q) => { const a = (q / 14) * TAU, f = Math.max(0.0005, r) * R * (1 + 0.035 * Math.sin(a * 2 + own * 9) + 0.02 * Math.sin(a * 3 + own * 5)); return [x + Math.cos(a) * f, y + 0.004 + e * (0.031 + 0.006 * own) + Math.cos(a) * f * lean * e, z + Math.sin(a) * f]; })), { closed: true, flip: true, uv: (i, j) => spot(0.98 * (1 - i / 5) ** 0.85, j / 14, turn) });
      k.paint(0xd9a45c, 0.8).clean(); k.lathe(x, y, z, [[R * 0.90, 0], [R * 1.0, 0.0045]], 16); k.round("toast", x, z, R); k.loft([0.0005, R * 0.9].map((r) => at4(16, (q) => [x + Math.cos((q / 16) * TAU) * r, y, z + Math.sin((q / 16) * TAU) * r])), { closed: true, flip: true });
    },
    patty(k, x, y, z, raw = 0, R = 0.052, turn = 0) {
      const L = lump(R, 0.021, 14, 0.05, x * 31 + z * 17), wide = [0, 0.62, 0.80, 0.97, 0.86, 0.55, 0]; k.photo(raw === 1 ? "raw" : "done", { gain: raw > 1 ? 0.3 : 1.05 });
      k.loft(L(x, y, z, [[0.0005, 0], [0.85, 0.02], [0.99, 0.28], [1, 0.66], [0.93, 0.95], [0.6, 1.04], [0.0005, 1.0]]), { closed: true, flip: true, uv: (i, j) => spot(wide[i], j / 14, turn) });
    },
    /** A leaf of something laid on top, drooping at the rim. */
    drape(k, name, x, y, z, R, droop, n = 14, wave = 0, turn = 0, sides = [true, false]) {
      k.round(name, x, z, R, { cut: true, turn, in: 0.97 });
      for (const flip of sides) k.loft([0.0005, 0.55, 1].map((r) => at4(n, (q) => { const a = (q / n) * TAU; return [x + Math.cos(a) * r * R, y - droop * r * r * r + wave * r * r * Math.sin(q * 2.4 + turn), z + Math.sin(a) * r * R]; })), { closed: true, flip: !flip });
    },
    cheese(k, x, y, z, turn = 0) { const c = Math.cos(turn), s = Math.sin(turn), H = 0.05; k.photo("cheese", { cut: true, map: (a) => { const u = (a[0] - x) * c - (a[2] - z) * s, v = (a[0] - x) * s + (a[2] - z) * c; return [0.5 + u / H / 2.1, 0.5 + v / H / 2.1]; } }); for (const flip of [true, false]) k.loft(at4(5, (i) => at4(5, (j) => { const u = (i / 2 - 1) * H, v = (j / 2 - 1) * H, r = Math.hypot(u, v) / H; return [x + u * c + v * s, y - 0.012 * Math.max(0, r - 0.75) * 2, z - u * s + v * c]; })), { flip }); },
    burger(k, x, y, z) {
      const t = noise(x * 13 + z * 29) * 6; FOOD.bunBottom(k, x, y, z); FOOD.drape(k, "lettuce", x + 0.003, y + 0.026, z, 0.064, 0.004, 16, 0.004, t); FOOD.patty(k, x, y + 0.022, z, 0, 0.054, t);
      if (noise(x * 5 + z) < 0.7) FOOD.cheese(k, x, y + 0.046, z, t); FOOD.drape(k, "tomato", x + 0.006, y + 0.047, z - 0.004, 0.042, 0, 12, 0, t, [true]); FOOD.bunTop(k, x, y + 0.049, z, 0.055, t);
    },
    /** Something long, lying from a to b, bent a little sideways. */
    long(k, name, x, y, z, half, R, ry = 0, { bend = 0.008, n = 8, gain = 1, blunt = 0.35, lift = 0, squash = 1, span = [0.05, 0.95, 0.10, 0.90] } = {}) {
      const c = Math.cos(ry), s = Math.sin(ry), N = 9, P = at4(N + 1, (i) => { const t = (i / N) * 2 - 1, e = Math.sign(t) * (1 - (1 - Math.abs(t)) ** 1.35), b = bend * (1 - e * e); return [x + e * half * c - b * s, y + R * squash + lift * e * e, z + e * half * s + b * c]; });
      k.photo(name, { gain, cut: false }); k.tube(P, (t) => R * Math.max(0.12, Math.min(1, (1 - Math.abs(t * 2 - 1) ** (2 / blunt)) ** 0.5 + 0.05)), n, { squash, map: (t, a) => [mix(span[0], span[1], t), mix(span[2], span[3], a)] });
    },
    sausage(k, x, y, z, ry = 0, raw = 0) { FOOD.long(k, raw ? "wurstRaw" : "wurst", x, y, z, 0.079, 0.0185, ry, { bend: 0.006 + 0.006 * noise(x * 7 + z * 3) }); },
    corn(k, x, y, z, ry = 0, raw = 0) { FOOD.long(k, raw ? "cornRaw" : "corn", x, y, z, 0.085, 0.024, ry, { bend: 0, n: 10 }); },
    skewer(k, x, y, z, ry = 0, raw = 0) {
      const c = Math.cos(ry), s = Math.sin(ry); k.paint(0xc9a064, 0.7).clean().rod([x - c * 0.135, y + 0.016, z - s * 0.135], [x + c * 0.135, y + 0.016, z + s * 0.135], 0.0022, 0.0018, 5);
      const cut = [[0.155, 0.285, 1], [0.285, 0.355, 0.86], [0.355, 0.435, 0.95], [0.435, 0.55, 1], [0.55, 0.615, 0.84], [0.615, 0.735, 1], [0.735, 0.80, 0.93], [0.80, 0.86, 0.84], [0.86, 0.965, 0.98]].map(([a, b, r]) => [(a - 0.10) / 0.93, (b - 0.10) / 0.93, r]);
      cut.forEach(([a, b, r], q) => { const m = ((a + b) / 2 - 0.5) * 0.235, w = (b - a) * 0.232, X = x + c * m, Z = z + s * m; k.photo(raw ? "kebabRaw" : "kebab", { map: (p) => { const d = ((p[0] - x) * c + (p[2] - z) * s) / 0.235 + 0.5; return [clamp(d * 0.93 + 0.10, 0.02, 0.98), clamp(0.5 + (-(p[0] - x) * s + (p[2] - z) * c) / 0.040 + (p[1] - y - 0.017) * 4, 0.12, 0.88)]; } }); k.box(X, y + 0.016, Z, w, 0.032 * r, 0.034 * r, { ry: -ry, rx: noise(q * 3 + x) * 0.5 - 0.25, r: 0.006 }); });
    },
    dog(k, x, y, z, ry = 0) {
      const c = Math.cos(ry), s = Math.sin(ry); for (const e of [-1, 1]) FOOD.long(k, "dogbun", x - s * e * 0.017, y, z + c * e * 0.017, 0.080, 0.019, ry, { bend: 0, span: [0.04, 0.96, e > 0 ? 0.08 : 0.92, 0.45], blunt: 0.5 });
      FOOD.long(k, "wurst", x, y + 0.012, z, 0.088, 0.0165, ry, { bend: 0.003 });
      k.paint(0xe0a81c, 0.3).clean(); k.tube(at4(15, (i) => { const t = i / 14 - 0.5, w = Math.sin(i * 1.9) * 0.007; return [x + t * 0.14 * c - w * s, y + 0.0465, z + t * 0.14 * s + w * c]; }), 0.0032, 5);
    },
    /** A heap, as photographed from above, with real lumps. */
    heap(k, name, x, y, z, R, h, lumps = 0.3, turn = 0) {
      const n = R < 0.07 ? 12 : 16, S = x * 11 + z * 5; k.round(name, x, z, R, { turn, in: 0.92 });
      k.loft([1, 0.84, 0.60, 0.32, 0.0005].map((r) => at4(n, (q) => { const a = (q / n) * TAU, b = r > 0.98 || r < 0.01 ? 0 : (noise(q * 5.3 + r * 77 + S) - 0.5) * lumps; return [x + Math.cos(a) * r * R, y + h * (Math.sqrt(1 - r * r * 0.98) + b), z + Math.sin(a) * r * R]; })), { closed: true, flip: true });
    },
    bowl(k, x, y, z, hex, what = null) {
      const name = what || (hex === 0x4f8a34 ? "salad" : hex === 0xe0b24a ? (noise(x * 9 + z) < 0.5 ? "nacho" : "crisps") : noise(x * 3 + z * 7) < 0.5 ? "potato" : "pasta");
      const tone = [0xf1efe8, 0x7fa6b8, 0xe7dcc2, 0x9c5a3a][Math.floor(noise(x * 17 + z * 5 + 2) * 4)]; k.paint(tone, 0.32).clean();
      k.lathe(x, y, z, [[0.05, 0], [0.066, 0.002], [0.070, 0.010], [0.098, 0.034], [0.122, 0.066], [0.129, 0.082], [0.126, 0.084], [0.118, 0.068], [0.095, 0.045]], 24); FOOD.heap(k, name, x, y + 0.058, z, 0.118, 0.052, name === "nacho" || name === "crisps" ? 0.5 : 0.3, x * 9);
    },
    /** Squeeze bottle for sauce: soft shoulders, a nozzle, no label. */
    bottle(k, x, y, z, hex, h = 0.17) {
      k.paint(hex, 0.36).clean(); const g = h / 0.17, white = hex === 0xf0ede4; k.lathe(x, y, z, [[0.024, 0], [0.0290, 0.003], [0.0300, 0.012], [0.0290, 0.05], [0.0300, 0.098 * g], [0.0290, 0.112 * g], [0.0210, 0.122 * g], [0.0190, 0.124 * g]], 16);
      k.paint(white ? 0xb8281c : hex === 0xd9a51a ? 0xb8281c : 0xf2efe6, 0.45).clean(); k.lathe(x, y, z, [[0.0205, 0.121 * g], [0.0212, 0.123 * g], [0.0212, 0.134 * g], [0.0170, 0.138 * g], [0.0085, 0.150 * g], [0.0042, 0.170 * g], [0.0008, 0.171 * g]], 14);
    },
    /** Long neck, crown cap, drops of water on brown or green glass. */
    beer(k, x, y, z, green = false, o = null) {
      if (o) k.at(x, y, z, o[0], o[1], o[2]); const X = o ? 0 : x, Y = o ? 0 : y, Z = o ? 0 : z; k.paint(green ? 0x24542c : 0x4a2712, 0.10, 0.12).clean();
      k.lathe(X, Y, Z, [[0.024, 0], [0.0300, 0.003], [0.0305, 0.012], [0.0305, 0.118], [0.0270, 0.140], [0.0170, 0.172], [0.0135, 0.196], [0.0130, 0.218], [0.0148, 0.220], [0.0148, 0.229]], 16);
      k.photo("cans", { fit: null, map: (a) => { const i = green ? 2 : 4, t = Math.acos(clamp((a[2] - Z) / 0.031, -1, 1)) / PI; return [(i % 4) / 4 + 0.01 + t * 0.23, (i >> 2) / 2 + 0.01 + clamp(1 - (a[1] - Y - 0.035) / 0.065, 0, 1) * 0.48]; } }); k.lathe(X, Y, Z, [[0.0309, 0.035], [0.0309, 0.100]], 16);
      k.paint(0xc9a23a, 0.35, 0.7).clean(); k.lathe(X, Y, Z, [[0.0158, 0.224], [0.0158, 0.231], [0.0120, 0.236], [0.0005, 0.2365]], 14); if (o) k.home();
    },
    can(k, x, y, z, hex, o = null) {
      const i = hex === 0xb8281c ? 0 : hex === 0x1f5f9a ? 1 : hex === 0x2f7a52 ? 2 : hex === 0xd9a51a ? 6 : 7; if (o) k.at(x, y, z, o[0], o[1], o[2]); const X = o ? 0 : x, Y = o ? 0 : y, Z = o ? 0 : z;
      k.photo("cans", { metal: 0.35, map: (a) => { const t = Math.acos(clamp((a[2] - Z) / 0.033, -1, 1)) / PI; return [(i % 4) / 4 + 0.008 + t * 0.234, (i >> 2) / 2 + 0.01 + clamp(1 - (a[1] - Y - 0.008) / 0.102, 0, 1) * 0.48]; } }); k.lathe(X, Y, Z, [[0.0290, 0.006], [0.0328, 0.014], [0.0330, 0.100], [0.0285, 0.112]], 16);
      k.paint(0xc6cbd0, 0.3, 0.85).clean(); k.lathe(X, Y, Z, [[0.0240, 0.003], [0.0262, 0.0], [0.0290, 0.006]], 16); k.lathe(X, Y, Z, [[0.0285, 0.112], [0.0282, 0.1165], [0.0265, 0.1165], [0.0255, 0.1125], [0.0005, 0.1125]], 16); k.box(X + 0.006, Y + 0.1142, Z, 0.022, 0.0014, 0.012, { sharp: true }); k.paint(0x1a1c1e, 0.8).box(X - 0.013, Y + 0.1132, Z, 0.012, 0.001, 0.014, { sharp: true }); if (o) k.home();
    },
    cup(k, x, y, z, hex = 0xc0281e) {
      k.paint(hex, 0.42).clean(); k.lathe(x, y, z, [[0.026, 0.0], [0.0290, 0.001], [0.0300, 0.006], [0.0362, 0.075], [0.0368, 0.076], [0.0392, 0.108], [0.0412, 0.110], [0.0412, 0.1125], [0.0385, 0.1125]], 18); k.paint(0xf4f2ec, 0.42).clean(); k.loft([[0.0365, 0.086], [0.0385, 0.1125]].map(([r, e]) => at4(18, (q) => [x + Math.cos((q / 18) * TAU) * r, y + e, z + Math.sin((q / 18) * TAU) * r])), { closed: true, flip: false });
      k.paint(noise(x * 3 + z) < 0.5 ? 0x5a2410 : 0xd99a2a, 0.06).clean(); k.loft([0.037, 0.0005].map((r) => at4(18, (q) => [x + Math.cos((q / 18) * TAU) * r, y + 0.087, z + Math.sin((q / 18) * TAU) * r])), { closed: true, flip: true });
    },
    disc(k, x, y, z, R = 0.115) { k.paint(0xf3f1ea, 0.34).clean(); k.lathe(x, y, z, [[R * 0.58, 0.0005], [R * 0.62, 0.0], [R * 0.86, 0.007], [R, 0.0145], [R * 1.0, 0.0165], [R * 0.95, 0.0155], [R * 0.80, 0.0085], [R * 0.66, 0.0058], [0.0005, 0.0052]], 20); },
    plate(k, x, y, z, what = 0, ry = 0) {
      FOOD.disc(k, x, y, z);
      if (what === 0) { FOOD.burger(k, x - 0.028, y + 0.006, z); FOOD.fries(k, x + 0.052, y + 0.006, z + 0.006, 0.036); }
      else if (what === 1) { FOOD.dog(k, x, y + 0.006, z - 0.018, ry); FOOD.heap(k, "slaw", x + 0.02, y + 0.004, z + 0.055, 0.036, 0.022, 0.4); }
      else { FOOD.heap(k, "beans", x - 0.035, y + 0.004, z + 0.02, 0.040, 0.014, 0.3); FOOD.heap(k, "salad", x + 0.040, y + 0.004, z + 0.026, 0.040, 0.026, 0.4); FOOD.sausage(k, x, y + 0.008, z - 0.040, 0.1); }
    },
    fries(k, x, y, z, R) { FOOD.heap(k, "fries", x, y, z, R, R * 0.45, 0.5); k.paint(0xdfa63e, 0.55).clean(); for (let q = 0; q < 9; q++) { const a = q * 2.4, r = R * (0.25 + 0.6 * noise(q * 3 + x)); k.box(x + Math.cos(a) * r, y + R * 0.42 * (1.15 - r / R), z + Math.sin(a) * r, 0.040 + 0.016 * noise(q), 0.0062, 0.0062, { ry: a * 1.7 + 1, rz: noise(q + 5) * 0.6 - 0.3, sharp: true }); } },
    tray(k, x, y, z, w, d, fill) {
      k.steel(0xd2d6da, { metres: 0.9 }); k.box(x, y + 0.006, z, w - 0.02, 0.010, d - 0.02, { r: 0.004 });
      const e = 0.032, o = 0.010, a = w / 2, b = d / 2, R = (x0, z0, x1, z1) => { const n = [z1 - z0, 0, x0 - x1], l = Math.hypot(n[0], n[2]), u = [-n[0] / l * o, 0, -n[2] / l * o]; k.sheet([x + x0, y + 0.006, z + z0], [x + x1, y + 0.006, z + z1], [x + x1 + u[0], y + e, z + z1 + u[2]], [x + x0 + u[0], y + e, z + z0 + u[2]]); };
      R(-a, b, a, b); R(a, b, a, -b); R(a, -b, -a, -b); R(-a, -b, -a, b); k.tube([[x - a - o, y + e, z - b - o], [x + a + o, y + e, z - b - o], [x + a + o, y + e, z + b + o], [x - a - o, y + e, z + b + o], [x - a - o, y + e, z - b - o]], 0.0035, 6, { caps: false }); fill(x, y + 0.011, z);
    },
    /** Smoked brisket on its board, cut from the front: the slices lie one against the other. */
    brisket(k, x, y, z, w = 0.40, d = 0.42) {
      k.wood(0x8a5a32).box(x, y + 0.012, z, w + 0.03, 0.024, d + 0.03, { r: 0.006 });
      const N = 16; k.photo("brisket", { map: (a) => [(a[0] - x) / w + 0.5, (a[2] - z) / d + 0.5] });
      const H = (s, t) => { const u = s * 2 - 1, inX = Math.max(0, 1 - Math.abs(u * 1.18 + 0.02) ** 5); if (t < 0.06 || t > 0.985) return 0; if (t < 0.40) return 0.062 * inX * Math.min(1, (t - 0.06) * 16) ** 0.5; const q = ((t - 0.40) / 0.115) % 1; return Math.max(0, 1 - Math.abs(u * 1.42) ** 6) * (0.034 - 0.022 * q); };
      k.loft(at4(N * 2 + 1, (i) => at4(N + 1, (j) => [x + (j / N - 0.5) * w, y + 0.0245 + H(j / N, i / N / 2), z + (i / N / 2 - 0.5) * d])), { flip: true });
    },
    bread(k, x, y, z, ry = 0) {
      const c = Math.cos(ry), s = Math.sin(ry); k.wood(0xa9794a).box(x, y + 0.010, z, 0.40, 0.020, 0.17, { ry: -ry, r: 0.005 }); FOOD.long(k, "baguette", x - c * 0.05, y + 0.02, z - s * 0.05, 0.13, 0.034, ry, { bend: 0, blunt: 0.6, squash: 0.8, span: [0.03, 0.72, 0.08, 0.92] });
      for (let q = 0; q < 4; q++) { const u = 0.10 + q * 0.022; k.at(x + c * u, y + 0.045 - q * 0.003, z + s * u, -ry, 0, -0.25 - q * 0.16); k.photo("toast", { map: (a) => [0.5 + a[2] / 0.075, 0.5 - a[1] / 0.062], gain: 1.3 }); k.box(0, 0, 0, 0.011, 0.046, 0.062, { r: 0.004 }); k.home(); }
    },
  };

  // ---------------------------------------------------------------- lids: the origin is the hinge (kettle: middle of the rim)
  const LIDS = {
    barrel(k) {
      const map = (a) => [clamp(0.5 + a[0] / 1.2, 0.02, 0.98), clamp(1 - Math.atan2(a[1], -(a[2] + 0.30)) / PI, 0.02, 0.98)];
      k.photo("enamel", { metal: 0.2, map, gain: 1.15 }); k.trough(0, 0, -0.30, 0.304, 1.15, PI / 2, PI * 1.5, 20);
      k.paint(0x1c1d1f, 0.55, 0.4); k.tube([[-0.578, 0.004, -0.604], [0.578, 0.004, -0.604]], 0.007, 6); for (const s of [-1, 1]) k.tube(at4(11, (i) => { const a = (i / 10) * PI; return [s * 0.576, Math.sin(a) * 0.305, -0.30 - Math.cos(a) * 0.305]; }), 0.006, 6);
      k.box(0, -0.022, -0.608, 1.175, 0.062, 0.010, { r: 0.003 }); k.box(0, -0.022, 0.006, 1.175, 0.05, 0.010, { r: 0.003 }); for (const s of [-1, 1]) k.box(s * 0.582, -0.022, -0.305, 0.010, 0.062, 0.60, { r: 0.003 });
      k.steel(0xc6cace); for (const x of [-0.33, 0.33]) k.tube([[x, 0.125, -0.578], [x, 0.150, -0.620], [x, 0.163, -0.645]], 0.008, 8); // the wooden grip stands off the hot steel
      k.wood(0x6d4526).rod([-0.37, 0.165, -0.648], [0.37, 0.165, -0.648], 0.0165, 0.0165, 12); k.paint(0x8e959b, 0.35, 0.8); for (const x of [-0.375, 0.375]) k.rod([x - 0.008, 0.165, -0.648], [x + 0.008, 0.165, -0.648], 0.019, 0.019, 12);
      // thermometer
      k.at(0.2, 0.2135, -0.5195, 0, -0.77).paint(0x8e959b, 0.25, 0.85).lathe(0, 0, 0, [[0.050, -0.012], [0.050, 0.010], [0.046, 0.014], [0.042, 0.012]], 24); k.paint(0xeeece4, 0.35).clean().lathe(0, 0, 0, [[0.043, 0.011], [0.0005, 0.011]], 24);
      for (let q = 0; q < 11; q++) { const a = 2.3 - (q / 10) * 4.6 + PI / 2, r = 0.034; k.paint(q > 7 ? 0xb8241c : q > 3 ? 0x2f7a3a : 0x2a2e33, 0.6).clean().box(Math.cos(a) * r, 0.0118, -Math.sin(a) * r, 0.0085, 0.0008, 0.0026, { ry: a, sharp: true }); }
      k.paint(0xb8241c, 0.5).clean().box(0.008, 0.0135, -0.010, 0.036, 0.0012, 0.0032, { ry: 0.9, sharp: true }); k.paint(0x2a2e33, 0.4, 0.5).lathe(0, 0, 0, [[0.005, 0.011], [0.005, 0.0155], [0.0005, 0.016]], 10); k.home();
    },
    gas(k) {
      k.steel(0xc9cdd1, { metres: 1.1, rough: 0.95 }); k.trough(0, 0, -0.26, 0.264, 0.79, PI / 2, PI * 1.5, 18);
      k.paint(0x24272b, 0.45, 0.5); for (const s of [-1, 1]) { k.tube(at4(11, (i) => { const a = (i / 10) * PI; return [s * 0.395, Math.sin(a) * 0.266, -0.26 - Math.cos(a) * 0.266]; }), 0.008, 6); k.steel(0xc6cace); k.tube([[s * 0.24, 0.165, -0.468], [s * 0.24, 0.185, -0.480], [s * 0.24, 0.200, -0.490]], 0.009, 8); k.paint(0x24272b, 0.45, 0.5); }
      k.box(0, 0.006, -0.524, 0.79, 0.022, 0.012, { r: 0.004 }); k.rod([-0.29, 0.203, -0.492], [0.29, 0.203, -0.492], 0.0155, 0.0155, 12); for (const x of [-0.29, 0.29]) k.dome(x, 0.203, -0.492, 0.0165);
      k.at(0, 0.232, -0.402, 0, -0.55).paint(0x8e959b, 0.25, 0.85).lathe(0, 0, 0, [[0.036, -0.01], [0.036, 0.008], [0.031, 0.009]], 20); k.paint(0xeeece4, 0.35).clean().lathe(0, 0, 0, [[0.032, 0.0082], [0.0005, 0.0082]], 20); k.paint(0xb8241c, 0.5).clean().box(0.006, 0.0098, -0.006, 0.026, 0.001, 0.0026, { ry: 0.8, sharp: true }); k.home();
    },
    kettle(k, hex = 0x23272b, tint = 0) {
      const shell = (r) => at4(8, (i) => { const a = (i / 7) * PI / 2; return [Math.max(0.0005, Math.cos(a) * r), Math.sin(a) * r * 0.72]; });
      k.paint(hex, 0.16, 0.08, { tint }); k.lathe(0, 0, 0, shell(0.304), 32); k.paint(0x15171a, 0.5, 0.2); k.loft(shell(0.299).map(([r, h]) => at4(32, (q) => [Math.cos((q / 32) * TAU) * r, h, Math.sin((q / 32) * TAU) * r])), { closed: true, flip: false });
      k.paint(0x6a7076, 0.3, 0.85); k.tube(at4(33, (i) => [Math.cos((i / 32) * TAU) * 0.3055, 0.002, Math.sin((i / 32) * TAU) * 0.3055]), 0.0055, 6, { caps: false });
      k.steel(0xc6cace); for (const s of [-1, 1]) k.tube([[s * 0.055, 0.205, 0], [s * 0.056, 0.235, 0], [s * 0.050, 0.254, 0]], 0.005, 8); k.wood(0x6d4526).box(0, 0.258, 0, 0.145, 0.022, 0.032, { r: 0.009 });
      // vent with its turning cover, and a bolt or two
      k.at(0.13, 0.176, 0.09, 0.6, 0.35, -0.42).steel(0xd2d6da, { metres: 0.2 }).lathe(0, 0.012, 0, [[0.040, 0], [0.040, 0.004], [0.0005, 0.006]], 18); k.paint(0x0e0f10, 0.9).clean(); for (let q = 0; q < 3; q++) k.lathe(Math.cos(q * 2.09) * 0.022, 0.0165, Math.sin(q * 2.09) * 0.022, [[0.008, 0], [0.0005, 0.0006]], 10); k.home();
    },
  };

  // ---------------------------------------------------------------- the three kitchens
  /** Coals as they lie: an uneven bed of the picture, a few lumps on top. */
  const embers = (k, x, y, z, w, d, round) => {
    k.use("bowl"); k.paint(0x1a1512, 0.95); const RB = w / 2; // round: the edge of the bed, well inside the bowl
    if (round) k.lathe(x, y - 0.040, z, [[RB * 0.90, 0], [RB * 0.92, 0.006], [0.0005, 0.008]], 24); else k.box(x, y - 0.035, z, w * 0.98, 0.012, d * 0.94, { sharp: true }); k.part("coals", [x, y, z], [w / 2, 0.05, d / 2], { coals: true });
    const o = (m, turn = 0) => ({ kind: K_GLOW, glow: 0.42, fire: true, gain: 0.8, map: (a) => [clamp(0.5 + (a[0] - x) / m, 0.01, 0.99), clamp(0.5 + (a[2] - z) / m + (a[1] - y) * 0.8 + turn, 0.01, 0.99)] });
    const N = 18, M = 10, m = Math.max(w, d) * 1.02, E = (s, t) => { return (noise(Math.round(s * N) * 7.7 + Math.round(t * M) * 13.3) - 0.5) * 0.026; };
    k.photo("embers", o(m)); if (round) k.loft([1, 0.97, 0.80, 0.60, 0.40, 0.20, 0.002].map((r, i) => at4(26, (j) => { const a = (j / 26) * TAU, e = i ? 0 : 0.012 * noise(j * 3.3); return [x + Math.cos(a) * (r * RB - e), y + (i ? (noise(i * 7.7 + j * 13.3) - 0.5) * 0.024 * (i < 6 ? 1 : 0) : -0.034), z + Math.sin(a) * (r * RB - e)]; })), { closed: true, flip: true }); else k.loft(at4(M + 1, (i) => at4(N + 1, (j) => [x + (j / N - 0.5) * w, y + E(j / N, i / M), z + (i / M - 0.5) * d])), { flip: true });
    for (let q = 0; q < 24; q++) { const a = q * 2.399, r = Math.sqrt((q + 0.5) / 24) * (round ? 0.86 : 0.92), X = x + Math.cos(a) * r * w * 0.46, Z = z + Math.sin(a) * r * d * 0.46, e = 0.040 + 0.022 * noise(q * 3.7); k.photo("embers", o(m * 0.8, (noise(q) - 0.5) * 0.3)); k.box(X, y + 0.012 + 0.012 * noise(q + 9), Z, e * 1.2, e * 0.72, e, { ry: a * 3, rx: noise(q * 5) - 0.5, rz: noise(q * 9) - 0.5, r: e * 0.24 }); }
  };
  /** Tongues of flame, each two crossed quads; the shader cuts them out. lasting: they burn on, otherwise only while fat drips. */
  const flames = (k, list, lasting) => { k.paint(0x000000, lasting ? 1 : 0.2, 0, { kind: K_GLOW, glow: lasting ? 0.62 : 0.5 }).clean(); k._surf[3] |= FIRE; list.forEach(([x, y, z, w, h], i) => { for (let e = 0; e < 2; e++) { const a = i * 1.1 + e * PI / 2 + 0.4, c = Math.cos(a) * w / 2, q = Math.sin(a) * w / 2, u = (i * 2 + e) % 8, n = [-Math.sin(a), 0, Math.cos(a)], P = [[x - c, y, z - q], [x + c, y, z + q], [x + c, y + h, z + q], [x - c, y + h, z - q]], uv = [[u, 0], [u + 0.999, 0], [u + 0.999, 1], [u, 1]]; for (const s of [1, -1]) { const I = P.map((p, j) => k.vert(p, n.map((v) => v * s), uv[j][0] / 8, uv[j][1])); s > 0 ? (k.face(I[0], I[1], I[2]), k.face(I[0], I[2], I[3])) : (k.face(I[0], I[2], I[1]), k.face(I[0], I[3], I[2])); } } }); };
  const greasy = (k) => k.paint(0x2b2522, 0.42, 0.55).clean();
  const grateBars = (k, y, w, d, step = 0.026) => { greasy(k); const n = Math.round(w / step); for (let q = 0; q <= n; q++) { const x = -w / 2 + (q / n) * w; k.rod([x, y, -d / 2], [x, y, d / 2], 0.0042, 0.0042, 6, { exact: true }); } for (const z of [-d / 2, -d * 0.17, d * 0.17, d / 2]) k.rod([-w / 2 - 0.004, y - 0.006, z], [w / 2 + 0.004, y - 0.006, z], 0.005, 0.005, 6, { exact: true }); };
  const cooking = (k, y, spots) => { k.part("food", [0, y + 0.02, 0], [0.45, 0.04, 0.2], { scatter: true }).small(); for (const [f, x, z, a, r] of spots) FOOD[f](k, x, y, z, a, r); k.small(false); };
  const tongs = (k, a, b, open = 0.03) => { const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], l = Math.hypot(...d), n = [-d[2] / l, 0, d[0] / l]; k.paint(0x767c82, 0.42, 0.6); for (const s of [-1, 1]) k.tube([0, 0.3, 0.7, 0.93, 1].map((t) => [a[0] + d[0] * t + n[0] * s * open * (0.12 + Math.sin(t * 2.4)), a[1] + d[1] * t, a[2] + d[2] * t + n[2] * s * open * (0.12 + Math.sin(t * 2.4))]), (t) => (t > 0.85 ? 0.011 : 0.006), 7, { squash: 0.45 }); };
  const wheelSmall = (k, x, y, z, r, w = 0.05) => { k.paint(0x1c1e20, 0.8); k.loft([[r * 0.7, -0.5], [r * 0.95, -0.42], [r, 0], [r * 0.95, 0.42], [r * 0.7, 0.5]].map(([q, t]) => at4(16, (i) => [x + t * w, y + Math.sin((i / 16) * TAU) * q, z + Math.cos((i / 16) * TAU) * q])), { closed: true, flip: true }); k.paint(0x9aa0a6, 0.4, 0.5).rod([x - w * 0.42, y, z], [x + w * 0.42, y, z], r * 0.72, r * 0.72, 16); k.paint(0x2a2e32, 0.5).rod([x - w * 0.62, y, z], [x + w * 0.62, y, z], r * 0.16, r * 0.16, 8); };
  const gasBottle = (k, x, y, z, R, H, hex) => { k.paint(hex, 0.42, 0.08); k.lathe(x, y, z, [[R * 0.86, 0], [R * 0.90, 0.004], [R * 0.90, 0.035], [R * 0.82, 0.04], [R * 0.96, 0.06], [R, 0.09], [R, H * 0.72], [R * 0.95, H * 0.82], [R * 0.72, H * 0.92], [R * 0.34, H * 0.965], [R * 0.2, H * 0.97]], 28); k.paint(0xb9b4a6, 0.45, 0.3); k.lathe(x, y, z, [[R * 0.60, H * 0.93], [R * 0.60, H * 1.16], [R * 0.56, H * 1.17], [R * 0.56, H * 0.95]], 22); k.paint(0xb58a3a, 0.3, 0.85); k.lathe(x, y, z, [[0.016, H * 0.96], [0.016, H * 1.06], [0.022, H * 1.07], [0.022, H * 1.11], [0.0005, H * 1.12]], 12); k.paint(0x6a7278, 0.4, 0.6).rod([x, y + H * 1.03, z], [x + R * 0.42, y + H * 1.03, z], 0.018, 0.022, 10); };

  function grill(k, w, h, d, variant) {
    const kind = variant % 3; k.seed = 11 + variant;
    k.part("stand", [0, 0.4, 0], [0.55, 0.4, 0.28], { main: true, off: 0.3 });
    const steel = () => k.steel(0xc6cace), iron = () => k.paint(0x26282b, 0.5, 0.45);
    if (kind === 0) {
      iron(); for (const x of [-0.42, 0.42]) { for (const s of [-1, 1]) k.tube([[x, 0.74, s * 0.15], [x, 0.40, s * 0.225], [x, -0.35, s * 0.31]], 0.019, 10, { caps: false }); k.rod([x, 0.235, -0.255], [x, 0.235, 0.255], 0.013, 0.013, 8); }
      for (const s of [-1, 1]) k.rod([-0.42, 0.235, s * 0.235], [0.42, 0.235, s * 0.235], 0.011, 0.011, 8); for (let q = 0; q < 9; q++) k.rod([-0.42 + q * 0.105, 0.243, -0.235], [-0.42 + q * 0.105, 0.243, 0.235], 0.0045, 0.0045, 6, { exact: true });
      for (const s of [-1, 1]) wheelSmall(k, 0.47, 0.085, s * 0.262, 0.085);
      for (let q = 0; q < 6; q++) { const y = 0.292 + (q > 3 ? 0.078 : 0), z = -0.145 + (q % 4) * 0.094 + (q > 3 ? 0.047 : 0), r = 0.042 + 0.006 * noise(q), L = 0.30 + 0.03 * noise(q + 3); k.photo("bark", { map: (a) => [Math.abs(Math.atan2(a[1] - y, a[2] - z)) / PI, 0.5 + a[0] / 0.7] }); k.tube([[-L, y, z], [0, y + 0.004, z + 0.004], [L, y, z]], r, 10, { caps: false }); k.photo("logEnd", { map: (a) => [0.5 + (a[2] - z) / r / 2.1, 0.5 - (a[1] - y) / r / 2.1] }); for (const s of [-1, 1]) k.rod([s * L, y, z], [s * (L + 0.001), y, z], r, r, 10, { exact: true }); }
      k.part("bowl", [0, 0.8, 0], [0.58, 0.2, 0.3], { main: true, off: 0.45, heavy: true });
      const shell = (a) => [clamp(0.5 + a[0] / 1.2, 0.02, 0.98), clamp(Math.acos(clamp((0.92 - a[1]) / 0.302, -1, 1)) < 0 ? 0 : 1 - Math.acos(clamp((0.92 - a[1]) / 0.302, -1, 1)) / (PI / 2), 0.03, 0.97)]; k.photo("enamel", { metal: 0.2, gain: 1.15, map: (a) => { const [s, t] = shell(a); return [s, 1 - t]; } });
      k.trough(0, 0.92, 0, 0.302, 1.15, -PI / 2, PI / 2, 20); k.paint(0x17181a, 0.9); k.trough(0, 0.925, 0, 0.294, 1.13, -PI / 2 + 0.03, PI / 2 - 0.03, 18);
      iron(); for (const z of [-0.302, 0.302]) k.tube([[-0.578, 0.921, z], [0.578, 0.921, z]], 0.007, 6); for (const s of [-1, 1]) { k.tube(at4(13, (i) => { const a = -PI / 2 + (i / 12) * PI; return [s * 0.576, 0.92 - Math.cos(a) * 0.303, Math.sin(a) * 0.303]; }), 0.006, 6); k.steel(0xb9bdc1, { metres: 0.3 }); k.at(s * 0.578, 0.79, 0, 0, 0, -s * PI / 2).lathe(0, 0, 0, [[0.062, 0], [0.062, 0.005], [0.0005, 0.007]], 20); k.paint(0x0c0d0e, 0.9); for (let q = 0; q < 4; q++) k.lathe(Math.cos(q * 1.57 + 0.4) * 0.036, 0.0068, Math.sin(q * 1.57 + 0.4) * 0.036, [[0.011, 0], [0.0005, 0.0004]], 10); k.home(); }
      steel(); k.tube([[-0.45, 0.86, -0.298], [-0.45, 0.82, -0.318], [-0.45, 0.80, -0.325], [0.45, 0.80, -0.325], [0.45, 0.82, -0.318], [0.45, 0.86, -0.298]], 0.011, 10);
      for (const [x, l] of [[-0.12, 0.15], [0.02, 0.12]]) { k.steel(0xc6cace); k.tube([[x, 0.812, -0.340], [x, 0.822, -0.326], [x, 0.808, -0.316]], 0.0028, 6); k.tube([[x, 0.812, -0.340], [x, 0.72, -0.342], [x, 0.72 - l, -0.342]], 0.0045, 6); if (l > 0.13) { k.wood(0x6d4526).box(x, 0.72 - l, -0.342, 0.05, 0.035, 0.02); k.paint(0x8a6a3a, 0.9).box(x, 0.695 - l, -0.342, 0.046, 0.022, 0.016); } else k.box(x, 0.70 - l, -0.342, 0.075, 0.09, 0.003, { sharp: true }); }
      const pipe = (a) => [clamp(Math.abs(Math.atan2(a[2] - 0.18, a[0] + 0.50)) / PI, 0.02, 0.98), clamp(1 - (a[1] - 0.95) / 0.75, 0.02, 0.98)]; k.photo("enamel", { metal: 0.2, map: pipe }); k.lathe(-0.50, 0, 0.18, [[0.052, 0.94], [0.050, 1.60]], 18); k.lathe(-0.50, 0, 0.18, [[0.054, 1.18], [0.056, 1.19], [0.054, 1.20]], 18); iron(); for (let q = 0; q < 3; q++) k.rod([-0.50 + Math.cos(q * 2.1) * 0.046, 1.595, 0.18 + Math.sin(q * 2.1) * 0.046], [-0.50 + Math.cos(q * 2.1) * 0.046, 1.635, 0.18 + Math.sin(q * 2.1) * 0.046], 0.004, 0.004, 6); k.lathe(-0.50, 1.632, 0.18, [[0.082, 0], [0.084, 0.004], [0.02, 0.034], [0.0005, 0.036]], 20); k.loft([0.0005, 0.082].map((r) => at4(20, (q) => [-0.50 + Math.cos((q / 20) * TAU) * r, 1.632, 0.18 + Math.sin((q / 20) * TAU) * r])), { closed: true, flip: true });
      for (let q = 0; q < 4; q++) k.wood(0x9a7146).box(0.78, 0.900, -0.180 + q * 0.108, 0.38, 0.022, 0.100); iron(); for (const z of [-0.16, 0.14]) k.tube([[0.575, 0.72, z], [0.80, 0.82, z], [0.95, 0.885, z]], 0.008, 8);
      grateBars(k, 0.928, 1.06, 0.53); embers(k, 0, 0.862, 0, 1.00, 0.46); flames(k, [[-0.30, 0.86, 0.05, 0.12, 0.24], [-0.12, 0.86, -0.08, 0.15, 0.30], [0.10, 0.86, 0.06, 0.13, 0.26], [0.28, 0.86, -0.04, 0.10, 0.20]], false);
      cooking(k, 0.935, [["sausage", -0.40, -0.11, 1.4], ["sausage", -0.30, -0.10, 1.5], ["skewer", -0.13, -0.10, 1.45], ["skewer", -0.03, -0.11, 1.55], ["sausage", 0.10, -0.10, 1.35], ["sausage", 0.20, -0.11, 1.5], ["corn", 0.33, -0.10, 1.45], ["corn", 0.42, -0.09, 1.55], ["sausage", -0.36, 0.11, 1.5], ["skewer", -0.20, 0.10, 1.5], ["sausage", -0.05, 0.11, 1.6], ["sausage", 0.06, 0.10, 1.45], ["skewer", 0.22, 0.11, 1.5], ["sausage", 0.38, 0.10, 1.4]]);
      k.part("lid", [0, 0.92, 0.30], [0.58, 0.2, 0.3], { off: 0.2, heavy: true }); k._lift = [0, 0.92, 0.30, 0, 1.62]; hung(k, LIDS.barrel);
      k.part("tools", [0.80, 0.93, 0], [0.16, 0.02, 0.18], { scatter: true }).small(); tongs(k, [0.68, 0.920, -0.17], [0.73, 0.920, 0.14]); FOOD.bottle(k, 0.90, 0.912, 0.10, 0x8d1a14); FOOD.beer(k, 0.90, 0.912, -0.02); k.wood(0x8a5a32).tube([[0.80, 0.918, -0.17], [0.82, 0.918, 0.0]], 0.010, 8); k.paint(0xb8a47a, 0.9).box(0.832, 0.924, 0.055, 0.05, 0.028, 0.11, { ry: 0.12, r: 0.008 }); k.small(false);
    } else if (kind === 1) {
      k.steel(0xb9bdc1, { metres: 0.6 }); for (let q = 0; q < 3; q++) { const a = q * 2.094 + 0.5; k.tube([[Math.cos(a) * 0.19, 0.64, Math.sin(a) * 0.19], [Math.cos(a) * 0.26, 0.30, Math.sin(a) * 0.26], [Math.cos(a) * 0.33, -0.3, Math.sin(a) * 0.33]], 0.012, 10, { caps: false }); if (q < 2) k.at(Math.cos(a) * 0.30, 0.075, Math.sin(a) * 0.30, -a), wheelSmall(k, 0.03, 0, 0, 0.075, 0.04), k.home(), k.steel(0xb9bdc1, { metres: 0.6 }); }
      k.tube(at4(4, (q) => { const a = (q % 3) * 2.094 + 0.5; return [Math.cos(a) * 0.262, 0.29, Math.sin(a) * 0.262]; }), 0.006, 6, { caps: false }); k.paint(0x7d8287, 0.62, 0.45); k.lathe(0, 0.300, 0, [[0.05, 0], [0.17, 0.004], [0.20, 0.022], [0.204, 0.024], [0.20, 0.026], [0.168, 0.009], [0.0005, 0.006]], 26); k.paint(0x9a958c, 0.98).lathe(0.02, 0.308, 0.01, [[0.09, 0], [0.05, 0.012], [0.0005, 0.016]], 14); // ash
      k.part("bowl", [0, 0.74, 0], [0.3, 0.16, 0.3], { main: true, off: 0.35, heavy: true });
      const cup = (r) => at4(10, (i) => { const a = PI / 2 * (i / 9); return [Math.max(0.0005, Math.sin(a) * r), 0.80 - Math.cos(a) * r * 0.85]; }); k.paint(0xffffff, 0.15, 0.06, { tint: 1 }); k.lathe(0, 0, 0, cup(0.301), 34); k.paint(0x17181a, 0.85); k.loft(cup(0.294).map(([r, y]) => at4(34, (q) => [Math.cos((q / 34) * TAU) * r, y, Math.sin((q / 34) * TAU) * r])), { closed: true, flip: false });
      k.paint(0x7a8086, 0.3, 0.85); k.tube(at4(35, (i) => [Math.cos((i / 34) * TAU) * 0.299, 0.801, Math.sin((i / 34) * TAU) * 0.299]), 0.005, 6, { caps: false });
      for (const s of [-1, 1]) { k.steel(0xc6cace); k.tube([[s * 0.288, 0.755, -0.075], [s * 0.345, 0.768, -0.075], [s * 0.372, 0.785, -0.075]], 0.005, 7); k.tube([[s * 0.288, 0.755, 0.075], [s * 0.345, 0.768, 0.075], [s * 0.372, 0.785, 0.075]], 0.005, 7); k.wood(0x6d4526).tube([[s * 0.376, 0.788, -0.09], [s * 0.380, 0.790, 0], [s * 0.376, 0.788, 0.09]], 0.0135, 10); }
      greasy(k); k.tube(at4(33, (i) => [Math.cos((i / 32) * TAU) * 0.284, 0.808, Math.sin((i / 32) * TAU) * 0.284]), 0.0048, 6, { caps: false }); for (let q = -9; q <= 9; q++) { const x = q * 0.0295, e = Math.sqrt(0.283 * 0.283 - x * x); k.rod([x, 0.808, -e], [x, 0.808, e], 0.0036, 0.0036, 6, { exact: true }); } k.rod([-0.283, 0.802, 0.09], [0.283, 0.802, 0.09], 0.004, 0.004, 6, { exact: true }); k.rod([-0.283, 0.802, -0.09], [0.283, 0.802, -0.09], 0.004, 0.004, 6, { exact: true });
      embers(k, 0, 0.748, 0, 0.525, 0.525, true); flames(k, [[-0.07, 0.74, 0.03, 0.12, 0.24], [0.06, 0.74, -0.06, 0.14, 0.28], [0.09, 0.74, 0.08, 0.10, 0.20]], false);
      cooking(k, 0.8125, [["patty", 0, 0, 0], ["patty", 0.13, 0.03, 0], ["patty", -0.13, 0.02, 0], ["corn", 0.075, -0.14, 0.3], ["corn", -0.10, -0.13, -0.2], ["patty", 0.07, 0.15, 0], ["patty", -0.07, 0.14, 0]]);
      k.part("lid", [0, 0.82, 0.30], [0.3, 0.3, 0.1], { off: 0.15, heavy: true }); k._lift = [0, 0.80, 0.30, 0, 1.45, 0, -0.30]; hung(k, (q) => LIDS.kettle(q, 0xffffff, 1));
      k.part("tools", [0.55, 0.6, 0], [0.2, 0.3, 0.2], { off: 0.2 }).small(); for (let q = 0; q < 4; q++) k.wood(0x9a7146).box(0.66, 0.600, -0.150 + q * 0.100, 0.42, 0.020, 0.093); iron(); for (const s of [-1, 1]) { k.tube([[0.66 - 0.17, 0.59, s * 0.16], [0.66 + 0.19, -0.3, s * 0.17]], 0.009, 8, { caps: false }); k.tube([[0.66 + 0.17, 0.59, s * 0.16], [0.66 - 0.19, -0.3, s * 0.17]], 0.009, 8, { caps: false }); }
      FOOD.bottle(k, 0.80, 0.611, 0.13, 0x8d1a14); FOOD.bottle(k, 0.73, 0.611, 0.145, 0xd9a51a); tongs(k, [0.50, 0.619, -0.15], [0.80, 0.619, -0.11]); FOOD.cup(k, 0.56, 0.611, 0.10, 0x1f4a72); k.small(false);
      // the sack of charcoal beside it, half used
      k.use("stand").small(); k.photo("paper", { map: (a) => [clamp(0.5 + (a[0] + 0.52) * 2.6, 0.02, 0.98), clamp(0.96 - a[1] * 2.4, 0.03, 0.97)] }); for (const flip of [true, false]) k.loft((flip ? [[0.13, 0.075, 0], [0.155, 0.098, 0.02], [0.165, 0.105, 0.12], [0.158, 0.098, 0.24], [0.160, 0.092, 0.33], [0.166, 0.096, 0.335], [0.168, 0.097, 0.375], [0.158, 0.088, 0.380]] : [[0.140, 0.080, 0.26], [0.150, 0.082, 0.34], [0.158, 0.088, 0.380]]).map(([a, b, y]) => at4(20, (q) => { const t = (q / 20) * TAU, e = 1 + 0.10 * (noise(q * 3 + Math.round(y * 9) * 31) - 0.5); return [-0.52 + Math.sign(Math.cos(t)) * Math.abs(Math.cos(t)) ** 0.6 * a * e, y, 0.18 + Math.sign(Math.sin(t)) * Math.abs(Math.sin(t)) ** 0.6 * b * e]; })), { closed: true, flip: true }); k.paint(0x121314, 0.95); for (let q = 0; q < 14; q++) k.box(-0.52 + (((q % 5) - 2) + (noise(q) - 0.5) * 0.7) * 0.046, 0.302 + noise(q + 4) * 0.035, 0.18 + ((Math.floor(q / 5) - 1) + (noise(q + 8) - 0.5) * 0.6) * 0.045, 0.062, 0.042, 0.050, { ry: q, rx: q * 2 }); k.small(false);
    } else {
      k.use("stand"); k.paint(0x2c3034, 0.45, 0.25).box(0, 0.42, 0, 0.74, 0.60, 0.46, { r: 0.012 }); for (const s of [-1, 1]) { k.steel(0xc9cdd1, { metres: 0.8 }).box(s * 0.183, 0.42, -0.236, 0.345, 0.565, 0.018, { r: 0.006 }); k.steel(0xdfe2e5); k.tube([[s * 0.045, 0.40, -0.246], [s * 0.045, 0.41, -0.272], [s * 0.045, 0.60, -0.272], [s * 0.045, 0.61, -0.246]], 0.0065, 8); }
      for (const [x, z] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { k.paint(0x1c1e20, 0.7).box(x * 0.33, 0.105, z * 0.19, 0.03, 0.05, 0.05); wheelSmall(k, x * 0.33, 0.045, z * 0.19, 0.045, 0.032); k.rod([x * 0.33, 0.1, z * 0.19], [x * 0.33, -0.2, z * 0.19], 0.012, 0.012, 6, { caps: false }); }
      k.part("bowl", [0, 0.82, 0], [0.62, 0.12, 0.27], { main: true, off: 0.45, heavy: true });
      k.steel(0xc4c8cc, { metres: 0.9 }); k.box(0, 0.792, -0.246, 0.80, 0.185, 0.028, { r: 0.008 }); k.box(0, 0.792, 0.246, 0.80, 0.185, 0.028, { r: 0.008 }); for (const s of [-1, 1]) k.box(s * 0.386, 0.792, 0, 0.028, 0.185, 0.48, { r: 0.008 }); k.paint(0x101112, 0.9).box(0, 0.715, 0, 0.74, 0.02, 0.46, { sharp: true }); for (const s of [-1, 1]) { k.quad([-0.372, 0.70, s * -0.231], [0.372, 0.70, s * -0.231], [0.372, 0.885, s * -0.231], [-0.372, 0.885, s * -0.231]); k.quad([0.372, 0.70, s * 0.231], [-0.372, 0.70, s * 0.231], [-0.372, 0.885, s * 0.231], [0.372, 0.885, s * 0.231]); }
      for (const s of [-1, 1]) { k.steel(0xc9cdd1, { metres: 0.6 }).box(s * 0.56, 0.872, 0, 0.315, 0.026, 0.44, { r: 0.008 }); k.paint(0x24272b, 0.5, 0.4); for (const z of [-0.17, 0.17]) k.tube([[s * 0.39, 0.77, z], [s * 0.50, 0.815, z], [s * 0.66, 0.862, z]], 0.008, 8); }
      for (let q = 0; q < 4; q++) { const x = -0.27 + q * 0.18; k.steel(0xdfe2e5, { metres: 0.2 }); k.at(x, 0.795, -0.260, 0, -PI / 2).lathe(0, 0, 0, [[0.034, 0], [0.034, 0.004], [0.030, 0.006]], 20); k.paint(0x17191b, 0.4).lathe(0, 0, 0, [[0.027, 0.004], [0.025, 0.030], [0.022, 0.034], [0.0005, 0.035]], 18); k.paint(0xe9e6dd, 0.5).clean().box(0, 0.0355, -0.012, 0.003, 0.001, 0.016, { ry: 0.4 * q, sharp: true }); k.home(); }
      greasy(k); for (let q = 0; q <= 24; q++) k.box(-0.36 + q * 0.03, 0.927, 0, 0.0115, 0.012, 0.455, { r: 0.003 }); for (const z of [-0.222, 0, 0.222]) k.box(0, 0.922, z, 0.735, 0.012, 0.014, { sharp: true });
      k.paint(0x3a3430, 0.5, 0.5); for (let q = 0; q < 4; q++) k.box(-0.27 + q * 0.18, 0.845, 0, 0.15, 0.03, 0.42, { tx: 0.12, sharp: true });
      k.use("bowl"); k.part("coals", [0, 0.885, 0], [0.3, 0.05, 0.18], { coals: true }); for (let q = 0; q < 4; q++) for (const s of [-1, 1]) { k.paint(0x3a62ff, 1, 0, { kind: K_GLOW, glow: 0.35 }); for (let e = 0; e < 9; e++) k.rod([-0.27 + q * 0.18 + s * 0.055, 0.833, -0.17 + e * 0.0425], [-0.27 + q * 0.18 + s * 0.064, 0.852, -0.17 + e * 0.0425], 0.004, 0.0006, 5, { exact: true, caps: false }); }
      cooking(k, 0.934, [["patty", -0.29, -0.11, 0], ["patty", -0.17, -0.11, 0], ["patty", -0.05, -0.10, 0], ["patty", 0.07, -0.11, 0], ["sausage", 0.20, -0.11, 1.4], ["sausage", 0.27, -0.10, 1.5], ["patty", -0.29, 0.06, 0], ["patty", -0.17, 0.07, 0], ["patty", -0.05, 0.06, 0], ["corn", 0.09, 0.08, 1.5], ["corn", 0.17, 0.08, 1.6], ["sausage", 0.28, 0.08, 1.5]]);
      k.part("lid", [0, 0.92, 0.26], [0.4, 0.14, 0.26], { off: 0.2, heavy: true }); k._lift = [0, 0.91, 0.26, 0, 1.4]; hung(k, LIDS.gas);
      k.part("bottle", [0.62, 0.26, 0.05], [0.15, 0.26, 0.15], { off: 0.1, round: true }); gasBottle(k, 0.62, 0.005, 0.05, 0.15, 0.46, 0xd6cfbd);
      k.use("stand"); k.paint(0xc8541c, 0.55); k.tube([[0.683, 0.482, 0.05], [0.735, 0.47, 0.06], [0.735, 0.30, 0.10], [0.66, 0.20, 0.17], [0.50, 0.24, 0.16], [0.42, 0.42, 0.10], [0.368, 0.55, 0.06]], 0.0055, 7);
      k.part("tools", [-0.56, 0.9, 0], [0.14, 0.03, 0.2], { scatter: true }).small(); tongs(k, [-0.66, 0.893, -0.17], [-0.62, 0.893, 0.14]); FOOD.bottle(k, -0.46, 0.885, 0.13, 0xd9a51a); FOOD.disc(k, -0.52, 0.885, -0.05, 0.075); k.paint(0xe9e4d6, 0.9).box(-0.55, 0.89, 0.15, 0.09, 0.012, 0.07, { ry: 0.3 }); k.small(false);
    }
  }
  /** A lid as it hangs open: what draws it knows only its own hinge. */
  function hung(k, draw) {
    const [x, y, z, ry, rx, dy = 0, dz = 0] = k._lift, at = k.at, outer = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, 0, "YXZ")), new THREE.Vector3(1, 1, 1)).multiply(new THREE.Matrix4().makeTranslation(0, dy, dz));
    k.home = function () { this._m = outer.clone(); return this; }; k.at = function (...a) { at.apply(this, a); this._m = outer.clone().multiply(this._m); return this; };
    k.home(); draw(k); delete k.home; delete k.at; k.home();
  }

  // ---------------------------------------------------------------- tables, cool box, chairs
  function folding(k, w, d, top, hex) {
    k.part("top", [0, top - 0.02, 0], [w / 2, 0.03, d / 2], { main: true, off: 0.2, table: true });
    k.paint(0xe6e5df, 0.42).box(0, top - 0.016, 0, w, 0.032, d, { r: 0.012 }); k.paint(0xb9bab6, 0.6).box(0, top - 0.001, 0, 0.004, 0.003, d - 0.03, { sharp: true });
    k.steel(0x8e949a, { metres: 0.6 }); for (const s of [-1, 1]) { const x = s * (w / 2 - 0.16); for (const z of [-1, 1]) k.tube([[x, top - 0.035, z * (d / 2 - 0.09)], [x + s * 0.03, 0.34, z * (d / 2 - 0.075)], [x + s * 0.05, -0.42, z * (d / 2 - 0.07)]], 0.0135, 10, { caps: false }); k.rod([x + s * 0.03, 0.32, -d / 2 + 0.076], [x + s * 0.03, 0.32, d / 2 - 0.076], 0.010, 0.010, 8); k.tube([[x, top - 0.045, 0], [x - s * 0.16, top - 0.20, 0], [x + s * 0.03, 0.32, 0]], 0.007, 6); k.paint(0x2a2e32, 0.7).box(x, top - 0.042, 0, 0.05, 0.02, d - 0.12); k.steel(0x8e949a, { metres: 0.6 }); }
    if (!hex) return;
    // table cloth: flat on top, hanging in folds, longer at the corners
    k.part("cloth", [0, top - 0.1, 0], [w / 2, 0.2, d / 2], { cloth: true, drape: true }); k.paint(hex, 0.9, 0, { kind: K_CLOTH }); const hx = w / 2 + 0.008, hz = d / 2 + 0.008, y = top + 0.0035;
    k.loft(at4(5, (i) => at4(9, (j) => [mix(-hx, hx, j / 8), y + (i % 4 && j % 8 ? 0.0015 * noise(i * 9 + j) : 0), mix(-hz, hz, i / 4)])), { flip: true });
    const N = [22, 10], R = [], push = (ax, az, bx, bz, n, nx, nz) => { for (let q = 0; q < n; q++) R.push([mix(ax, bx, q / n), mix(az, bz, q / n), nx, nz, q / n]); }; push(-hx, hz, hx, hz, N[0], 0, 1); push(hx, hz, hx, -hz, N[1], 1, 0); push(hx, -hz, -hx, -hz, N[0], 0, -1); push(-hx, -hz, -hx, hz, N[1], -1, 0);
    const P = R.length, ring = (t) => R.map(([x, z, nx, nz, u], q) => { if (t < 0) return [x - nx * 0.006, y - 0.0012, z - nz * 0.006]; const near = Math.min(u, 1 - u), corner = Math.max(0, 1 - near * 9), f = Math.sin(q * 2.05) * 0.5 + Math.sin(q * 0.83 + 1) * 0.5, out = t * (0.012 + 0.026 * f + corner * 0.045); const p = R[(q + P - 1) % P]; const mx = u === 0 ? (nx + p[2]) * 0.5 : nx, mz = u === 0 ? (nz + p[3]) * 0.5 : nz; return [x + mx * out, y - t * (0.40 + 0.018 * f + corner * 0.05), z + mz * out]; });
    for (const flip of [false, true]) k.loft([1, 0.72, 0.42, 0.16, 0.03, 0, -1].map(ring), { closed: true, flip, loose: (i) => [0.14, 0.10, 0.05, 0.02, 0, 0, 0][i] });
  }
  function prep(k, w, h, d) {
    const top = 0.88; w = clamp(w, 1.5, 2.1); d = clamp(d, 0.62, 0.85); folding(k, w, d, top, 0);
    k.part("ware0", [-0.45, top + 0.04, 0], [0.3, 0.06, 0.2], { scatter: true }).small(); k.wood(0xa8784a).box(-0.30, top + 0.013, -0.06, 0.42, 0.026, 0.30, { r: 0.007 }); k.paint(0x3a2412, 0.9).lathe(-0.12, top + 0.0265, -0.06, [[0.012, 0], [0.0005, 0.0003]], 10);
    for (let q = 0; q < 6; q++) { const x = -0.44 + q * 0.026; k.at(x, top + 0.030 + q * 0.0025, 0.03, 0, 0, -0.30).paint(0xb8281c, 0.3).clean().lathe(0, 0, 0, [[0.034, 0], [0.036, 0.003], [0.034, 0.006]], 16); k.round("tomato", 0, 0, 0.035, { cut: true, turn: q }); k.lathe(0, 0, 0, [[0.034, 0.0062], [0.0005, 0.0066]], 16); k.home(); }
    for (let q = 0; q < 3; q++) FOOD.drape(k, "lettuce", -0.205 + (q % 2) * 0.018, top + 0.034 + q * 0.011, -0.13 + q * 0.008, 0.062, 0.010, 18, 0.007, q * 2); FOOD.drape(k, "onion", -0.33, top + 0.0275, -0.15, 0.045, 0, 12, 0, 1);
    for (let q = 0; q < 5; q++) FOOD.cheese(k, -0.62 + q * 0.006, top + 0.006 + q * 0.0045, 0.12 + (q % 2) * 0.004, 0.1 * q); k.wood(0x8a5a32).box(-0.62, top + 0.002, 0.12, 0.17, 0.004, 0.14, { sharp: true });
    k.part("ware1", [0.15, top + 0.07, 0], [0.2, 0.1, 0.2], { scatter: true }); FOOD.bowl(k, 0.13, top, 0.12, 0x4f8a34, "salad"); FOOD.bowl(k, 0.16, top, -0.17, 0xd9c8a0, "potato"); for (const [x, z, a] of [[0.13, 0.12, 0.5], [0.16, -0.17, 2.6]]) k.wood(0x9a7146).tube([[x + Math.cos(a) * 0.05, top + 0.085, z + Math.sin(a) * 0.05], [x + Math.cos(a) * 0.12, top + 0.115, z + Math.sin(a) * 0.12], [x + Math.cos(a) * 0.19, top + 0.165, z + Math.sin(a) * 0.19]], 0.0055, 7);
    k.part("ware2", [0.6, top + 0.05, 0], [0.25, 0.06, 0.2], { scatter: true }); FOOD.tray(k, 0.58, top, 0.02, 0.45, 0.30, (x, y, z) => { for (let q = 0; q < 8; q++) { const X = x - 0.165 + (q % 4) * 0.11, Z = z - 0.07 + (q > 3 ? 0.14 : 0); FOOD.bunBottom(k, X, y, Z); FOOD.bunTop(k, X + 0.002, y + 0.020, Z, 0.054, q * 1.3); } });
    FOOD.bottle(k, 0.36, top, 0.26, 0xb8281c); FOOD.bottle(k, 0.43, top, 0.27, 0xd9a51a);
    k.paint(0xf4f2ec, 0.95).clean(); k.lathe(-0.74, top, -0.2, [[0.022, 0.006], [0.056, 0.004], [0.060, 0.008], [0.060, 0.236], [0.056, 0.240], [0.022, 0.238]], 24); k.paint(0xa88a62, 0.9).lathe(-0.74, top, -0.2, [[0.022, 0.0], [0.022, 0.27]], 12); k.paint(0xf4f2ec, 0.95).clean().sheet([-0.681, top + 0.012, -0.19], [-0.655, top + 0.012, -0.13], [-0.66, top + 0.232, -0.135], [-0.681, top + 0.232, -0.19]); k.small(false);
  }
  function serving(k, w, h, d, variant) {
    const top = 0.80, red = [0xa8231c, 0x1f4a72, 0x2f6b3f, 0xa8231c][variant % 4]; w = clamp(w, 1.5, 2.1); d = clamp(d, 0.62, 0.85); folding(k, w, d, top, red); const t = top + 0.006;
    [0, 1, 2].forEach((i) => { const x = [-0.52, -0.12, 0.28][i]; k.part("ware" + i, [x, t + 0.04, 0.03], [0.18, 0.05, 0.14], { scatter: true }).small(); if (i === 2) FOOD.brisket(k, x, t, 0.02, 0.32, 0.32); else FOOD.tray(k, x, t, 0.03, 0.34, 0.26, (a, y, z) => { for (let q = 0; q < 4; q++) if (i) FOOD.dog(k, a, y, z - 0.09 + q * 0.058, 0); else FOOD.burger(k, a - 0.075 + (q % 2) * 0.13, y, z - 0.062 + (q > 1 ? 0.124 : 0)); }); });
    k.part("ware3", [0.68, t + 0.06, 0], [0.16, 0.08, 0.2], { scatter: true }); for (let q = 0; q < 8; q++) { k.paint(q % 3 ? 0xf5f3ec : 0xe9e5da, 0.4).clean(); k.lathe(0.66 + 0.002 * Math.sin(q * 2), t + q * 0.0055, 0.10, [[0.066, 0], [0.095, 0.006], [0.113, 0.014], [0.1135, 0.016], [0.108, 0.015], [0.085, 0.007], ...(q > 6 ? [[0.066, 0.0055], [0.0005, 0.005]] : [])], 26); }
    k.canvas({ hex: 0xf4f2ec }).box(0.66, t + 0.02, -0.16, 0.16, 0.04, 0.16, { ry: 0.2, r: 0.006 }); k.steel(0xd2d6da, { metres: 0.3 }); for (let q = 0; q < 5; q++) k.tube([[0.60 + q * 0.012, t + 0.044, -0.215], [0.605 + q * 0.012, t + 0.046, -0.12]], (e) => (e > 0.75 ? 0.006 : 0.0028), 6, { squash: 0.4 });
    FOOD.bottle(k, 0.80, t, 0.02, 0xb8281c); FOOD.bottle(k, 0.80, t, -0.06, 0xd9a51a); FOOD.bottle(k, 0.80, t, -0.14, 0xf0ede4); for (let q = 0; q < 4; q++) FOOD.cup(k, -0.78, t, -0.22 + q * 0.1, q % 2 ? 0xc0281e : 0x1f4a72); k.small(false);
  }
  function cooler(k, w, h, d, variant) {
    const c = [0x1f5f9a, 0xb8281c, 0x2f7a52, 0x1f5f9a][variant % 4]; k.part("crate", [0, 0.12, 0], [0.38, 0.12, 0.22], { main: true, off: 0.3 });
    for (const y of [0.045, 0.125, 0.205]) for (const s of [-1, 1]) { k.wood(0x9a7146).box(0, y, s * 0.2, 0.74, 0.062, 0.016); k.wood(0x9a7146).box(s * 0.36, y, 0, 0.016, 0.062, 0.385); } for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) k.wood(0x8a6238).box(x * 0.340, 0.0, z * 0.180, 0.03, 0.49, 0.03); for (let q = 0; q < 4; q++) k.wood(0x9a7146).box(0, 0.243, -0.15 + q * 0.1, 0.735, 0.014, 0.092);
    k.part("tub", [0, 0.44, 0], [0.37, 0.19, 0.21], { main: true, off: 0.12 });
    const ring = (a, b, y, r) => at4(32, (q) => { const t = (q / 32) * TAU, cs = Math.cos(t), sn = Math.sin(t), e = 0.32; return [Math.sign(cs) * Math.abs(cs) ** e * a, y, Math.sign(sn) * Math.abs(sn) ** e * b + r * 0]; });
    k.paint(c, 0.42); k.loft([ring(0.335, 0.178, 0.252, 0), ring(0.350, 0.190, 0.262, 0), ring(0.366, 0.207, 0.57, 0), ring(0.370, 0.211, 0.585, 0)], { closed: true, flip: true }); k.paint(0xf0eee8, 0.4); k.loft([ring(0.370, 0.211, 0.585, 0), ring(0.374, 0.215, 0.590, 0), ring(0.374, 0.215, 0.618, 0), ring(0.366, 0.207, 0.625, 0), ring(0.334, 0.176, 0.625, 0), ring(0.326, 0.168, 0.612, 0), ring(0.318, 0.160, 0.50, 0)], { closed: true, flip: true });
    k.photo("ice", { map: (a) => [0.5 + a[0] / 0.67, 0.5 - a[2] / 0.36], cut: false }); k.loft(at4(9, (i) => at4(15, (j) => { const x = (j / 14 - 0.5) * 0.65, z = (i / 8 - 0.5) * 0.335; return [x, 0.542 + (noise(i * 7 + j * 3.3) - 0.5) * 0.030, z]; })), { flip: true });
    k.paint(0xf0eee8, 0.4); for (const s of [-1, 1]) { k.box(s * 0.378, 0.545, 0, 0.022, 0.03, 0.17, { r: 0.008 }); k.steel(0xd2d6da, { metres: 0.3 }); k.tube([[s * 0.386, 0.545, -0.095], [s * 0.402, 0.52, -0.095], [s * 0.404, 0.50, 0], [s * 0.402, 0.52, 0.095], [s * 0.386, 0.545, 0.095]], 0.005, 7); k.paint(0xf0eee8, 0.4); } k.at(0.27, 0.295, -0.196, 0, -PI / 2).lathe(0, 0, 0, [[0.019, 0], [0.019, 0.016], [0.015, 0.02], [0.0005, 0.02]], 14); k.home();
    k.part("cans", [0, 0.56, 0], [0.3, 0.06, 0.14], { scatter: true }).small(); [0xb8281c, 0x1f5f9a, 0xd9dde0, 0x2f7a52, 0xd9a51a].forEach((hex, q) => FOOD.can(k, -0.24 + q * 0.12, 0.505, q % 2 ? 0.07 : -0.06, hex, [q, (q % 2 ? -1 : 1) * 0.22, 0.18 * (q - 2)])); FOOD.beer(k, -0.17, 0.50, 0.07, false, [0.3, 0.35, 0.3]); FOOD.beer(k, 0.17, 0.51, 0.02, true, [2, 0.4, -0.35]); k.small(false);
    k.part("lid", [0, 0.63, 0.21], [0.37, 0.03, 0.21], { off: 0.05 }); k.at(0, 0.63, 0.21, 0, 1.15).paint(0xf0eee8, 0.4).box(0, 0.024, -0.21, 0.76, 0.048, 0.43, { r: 0.016 }); k.paint(0xdcdad2, 0.45).box(0, -0.004, -0.21, 0.62, 0.012, 0.31, { r: 0.005 }); k.paint(c, 0.42).box(0, 0.050, -0.21, 0.60, 0.008, 0.29, { r: 0.004 }); k.home();
  }
  function picnic(k, w, h, d, variant) {
    const L = clamp(w, 1.6, 2.1), dress = Math.floor(variant / 4) % 3, bare = dress === 2, hex = [0xa07a4c, 0x8a6238, 0xa98a5c, 0x7d5a3a][variant % 4]; k.seed = 5 + variant;
    const plank = () => (bare ? k.paint(0xdfe2e3, 0.42) : k.wood(hex)); k.part("table", [0, 0.6, 0], [L / 2, 0.16, 0.7], { main: true, off: 0.25, table: true, tip: true });
    for (let q = 0; q < 5; q++) plank().box(0, 0.735, -0.32 + q * 0.16, L + 0.016 * (noise(q + variant) - 0.5), 0.035, 0.150, { r: 0.007 }); for (const s of [-1, 1]) for (const q of [0, 1]) plank().box(0, 0.425, s * (0.60 + q * 0.145), L + 0.016 * (noise(q + s + 4) - 0.5), 0.035, 0.138, { r: 0.007 });
    if (dress === 1) {
      const X = L / 2 - 0.05, Z = 0.418, c = variant % 2 ? "ginghamB" : "ginghamR", y1 = 0.7545, n = 18, m = 8; k.paint(0xffffff, 0.92); k._surf[3] = 0; k.quad([-X, y1, Z], [X, y1, Z], [X, y1, -Z], [-X, y1, -Z], c);
      const side = (ax, az, bx, bz, nx, nz, N) => { for (const flip of [false, true]) k.loft([1, 0.5, 0].map((t) => at4(N + 1, (q) => { const u = q / N, f = Math.sin(q * 1.9 + ax) * 0.5 + 0.5, corner = Math.max(0, 1 - Math.min(u, 1 - u) * 8); const o = t * (0.012 + 0.022 * f + 0.02 * corner); return [mix(ax, bx, u) + nx * o, y1 - 0.001 - t * (0.15 + 0.02 * corner), mix(az, bz, u) + nz * o]; })), { flip, cell: c }); };
      side(-X, Z, X, Z, 0, 1, n); side(X, -Z, -X, -Z, 0, -1, n); side(X, Z, X, -Z, 1, 0, m); side(-X, -Z, -X, Z, -1, 0, m);
    }
    for (const x of [-1, 1]) { const px = x * (L / 2 - 0.3), leg = () => (bare ? k.steel(0x9aa1a7) : k.wood(hex)); for (const s of [-1, 1]) { const P = [[px, 0.72, s * 0.20], [px, 0.15, s * 0.61], [px, -0.42, s * 1.02 * 0.80]]; if (bare) { leg(); k.tube(P, 0.018, 10, { caps: false }); } else { leg().box(px, 0.325, s * 0.505, 0.042, 0.90, 0.092, { rx: -s * 0.62, r: 0.006 }); } } leg().box(px + x * 0.042, 0.385, 0, 0.040, 0.092, 1.52, { r: 0.006 }); leg().box(px + x * 0.042, 0.69, 0, 0.040, 0.075, 0.72, { r: 0.006 }); leg().box(px * 0.68, 0.555, 0, Math.abs(px) * 0.72, 0.075, 0.035, { rz: -x * 0.42, r: 0.005 }); k.paint(0x6a6e72, 0.4, 0.8); for (const s of [-1, 1]) for (const y of [0.385, 0.69]) k.rod([px + x * 0.06, y, s * (y > 0.5 ? 0.24 : 0.47)], [px + x * 0.068, y, s * (y > 0.5 ? 0.24 : 0.47)], 0.010, 0.008, 6, { exact: true }); }
    const t = 0.7555; k.part("ware0", [-0.45, t + 0.03, 0], [0.3, 0.05, 0.3], { scatter: true }).small(); FOOD.plate(k, -0.5, t, 0.24, 0); FOOD.plate(k, -0.5, t, -0.24, 1, 0.6); FOOD.cup(k, -0.26, t, 0.2); FOOD.cup(k, -0.28, t, -0.18, 0x1f4a72);
    k.part("ware1", [0.45, t + 0.03, 0], [0.3, 0.05, 0.3], { scatter: true }); FOOD.plate(k, 0.5, t, 0.24, variant % 2 ? 1 : 2, 0.3); FOOD.plate(k, 0.5, t, -0.24, 0); FOOD.cup(k, 0.72, t, 0.18, 0x1f4a72); FOOD.cup(k, 0.28, t, -0.2);
    k.part("ware2", [0, t + 0.05, 0], [0.15, 0.08, 0.15], { scatter: true }); FOOD.bottle(k, 0.055, t, 0.10, 0xb8281c); FOOD.bottle(k, 0.115, t, 0.07, 0xd9a51a); FOOD.bowl(k, -0.04, t, -0.06, 0xe0b24a); k.small(false);
  }

  // ---------------------------------------------------------------- the rest
  function telly(k) {
    k.part("table", [0, 0.6, 0], [0.5, 0.12, 0.28], { main: true, table: true }); k.paint(0xe6e5df, 0.42).box(0, 0.70, 0, 1.0, 0.030, 0.52, { r: 0.011 }); k.steel(0x8e949a); for (const s of [-1, 1]) { k.tube([[s * 0.42, 0.69, -0.2], [s * 0.30, 0.35, 0], [s * 0.42, -0.25, 0.22]], 0.011, 8, { caps: false }); k.tube([[s * 0.42, 0.69, 0.2], [s * 0.36, 0.35, 0], [s * 0.42, -0.25, -0.22]], 0.011, 8, { caps: false }); }
    k.part("telly", [0, 1.02, -0.05], [0.42, 0.27, 0.05], { off: 0.12 }); k.paint(0x101214, 0.32).box(0, 1.03, -0.05, 0.86, 0.52, 0.045, { r: 0.008 }); k.paint(0x17191b, 0.5).box(0, 1.0, -0.085, 0.5, 0.32, 0.05, { tx: 0.86, r: 0.012 }); k.box(0, 0.722, -0.05, 0.36, 0.014, 0.2, { r: 0.005 }); k.box(0, 0.75, -0.05, 0.07, 0.09, 0.03);
    k.photo("tv", { kind: K_GLOW, glow: 0.16 }); k._surf[3] |= SCREEN; k.quad([-0.412, 0.795, -0.0265], [0.412, 0.795, -0.0265], [0.412, 1.268, -0.0265], [-0.412, 1.268, -0.0265]);
    k.small(); k.paint(0x22262a, 0.6).box(0.38, 0.79, 0.08, 0.15, 0.14, 0.11, { r: 0.012 }); k.steel(0x8e949a).tube([[0.33, 0.855, 0.08], [0.33, 1.05, 0.05]], 0.0025, 6); k.paint(0x0d0e10, 0.8).rod([0.38, 0.78, 0.136], [0.38, 0.78, 0.139], 0.045, 0.045, 18); FOOD.cup(k, -0.36, 0.715, 0.14); FOOD.bowl(k, 0.12, 0.715, 0.14, 0xe0b24a, "nacho"); k.paint(0x15171a, 0.7).tube([[0.1, 0.72, -0.12], [0.3, 0.70, -0.26], [0.36, 0.40, -0.28], [0.30, 0.02, -0.34], [0.05, 0.012, -0.5]], 0.004, 6); k.small(false);
  }
  /** Leaves cut from photographs, set crosswise and leaning out, so that a pot is full from every side. */
  function plant(k, name, x, y, z, w, h, n = 3, lean = 0.12) { for (let q = 0; q < n; q++) { const a = (q / n) * PI + 0.3, c = Math.cos(a) * w / 2, s = Math.sin(a) * w / 2, l = lean * (q % 2 ? 1 : -1), lx = -Math.sin(a) * l * h, lz = Math.cos(a) * l * h; k.photo(name, { cut: true, gain: 1.1 }); k.leaf([x - c, y, z - s], [x + c, y, z + s], [x + c + lx, y + h, z + s + lz], [x - c + lx, y + h, z - s + lz], 0.03, 1); } }
  function planter(k, w, h, d, variant) {
    const gnome = variant % 2 === 1, x = gnome ? -0.13 : 0, pots = Math.floor(variant / 2); k.part("pot", [x, 0.28, 0], [0.24, 0.3, 0.24], { main: true, round: true }); k.paint([0xa8583a, 0x5a6b78, 0x8a7a5a][pots % 3], 0.85); k.lathe(x, 0, 0, [[0.13, 0], [0.145, 0.004], [0.192, 0.215], [0.212, 0.218], [0.216, 0.275], [0.210, 0.282], [0.196, 0.280], [0.192, 0.25]], 28); k.photo("ground", { map: (a) => [0.5 + (a[0] - x) / 0.9, 0.5 + a[2] / 0.9], gain: 0.5 }); k.lathe(x, 0, 0, [[0.196, 0.258], [0.1, 0.266], [0.0005, 0.268]], 20);
    k.small(); plant(k, ["geranium", "petunia", "herbs", "rosemary"][pots % 4], x, 0.22, 0, 0.50, 0.44, 4, 0.10); k.small(false);
    if (gnome) { const g = 0.25, z = 0.06; k.part("gnome", [g, 0.22, 0.06], [0.09, 0.22, 0.09], { off: 0.08, round: true }); k.paint(0x4a3526, 0.6); for (const s of [-1, 1]) k.dome(g + s * 0.040, 0.012, z + 0.035, 0.034, { sz: 1.6, sy: 0.9 }); k.paint(0x3a4450, 0.6).lathe(g, 0.02, z, [[0.076, 0], [0.080, 0.05], [0.072, 0.075]], 18); k.paint(0x2f5d8a, 0.5).lathe(g, 0.02, z, [[0.084, 0.055], [0.090, 0.07], [0.086, 0.12], [0.060, 0.19], [0.045, 0.205]], 20); k.paint(0x2a1c12, 0.5).lathe(g, 0.02, z, [[0.0885, 0.085], [0.0895, 0.10]], 20); k.paint(0xc9a23a, 0.3, 0.7).box(g, 0.112, z + 0.090, 0.03, 0.022, 0.006); k.paint(0x2f5d8a, 0.5); for (const s of [-1, 1]) k.tube([[g + s * 0.062, 0.20, z], [g + s * 0.095, 0.155, z + 0.03], [g + s * 0.040, 0.125, z + 0.085]], 0.020, 10); k.paint(0xe0b090, 0.5); for (const s of [-1, 1]) k.dome(g + s * 0.030, 0.125, z + 0.092, 0.018); k.dome(g, 0.265, z, 0.056); k.dome(g, 0.262, z + 0.058, 0.014); k.paint(0xf2efe6, 0.85); k.dome(g, 0.222, z + 0.034, 0.050, { sy: 1.35, sz: 0.7 }); k.paint(0xb8281c, 0.5); k.tube([[g, 0.285, z], [g + 0.004, 0.36, z - 0.006], [g + 0.012, 0.425, z - 0.02], [g + 0.03, 0.465, z - 0.035]], (t) => mix(0.066, 0.006, t ** 0.8), 18); k.paint(0x16181b, 0.4); for (const s of [-1, 1]) k.dome(g + s * 0.019, 0.277, z + 0.050, 0.006); }
  }
  function firebowl(k) {
    k.part("bowl", [0, 0.27, 0], [0.36, 0.27, 0.36], { main: true, heavy: true, round: true }); const S = (r) => at4(9, (i) => { const a = PI * mix(0.9, 0.55, i / 8); return [Math.sin(a) * r, 0.52 + Math.cos(a) * r * 0.9]; }); k.enamel({ y0: 0.18, high: 0.3, gain: 0.9 }); k._map = (a) => [Math.abs(Math.atan2(a[2], a[0])) / PI, clamp(1 - (a[1] - 0.2) / 0.28, 0.02, 0.98)]; k.lathe(0, 0, 0, S(0.36), 30); k.paint(0x1a1512, 0.95); k.loft(S(0.353).map(([r, y]) => at4(30, (q) => [Math.cos((q / 30) * TAU) * r, y, Math.sin((q / 30) * TAU) * r])), { closed: true, flip: false }); k.paint(0x3a2c26, 0.6, 0.5); k.tube(at4(31, (i) => [Math.cos((i / 30) * TAU) * 0.356, 0.470, Math.sin((i / 30) * TAU) * 0.356]), 0.006, 6, { caps: false });
    for (let q = 0; q < 3; q++) { const a = q * 2.094; k.tube([[Math.cos(a) * 0.17, 0.27, Math.sin(a) * 0.17], [Math.cos(a) * 0.27, 0.16, Math.sin(a) * 0.27], [Math.cos(a) * 0.32, -0.05, Math.sin(a) * 0.32]], 0.016, 8, { caps: false }); }
    k.part("embers", [0, 0.36, 0], [0.2, 0.05, 0.2], { coals: true }); k.photo("embers", { kind: K_GLOW, glow: 0.55, fire: true, gain: 0.8, map: (a) => [0.5 + a[0] / 0.62, 0.5 + a[2] / 0.62] }); k.loft([0.27, 0.20, 0.12, 0.0005].map((r, i) => at4(18, (q) => [Math.cos((q / 18) * TAU) * r, 0.335 + i * 0.008 + (noise(q * 3 + i * 17) - 0.5) * 0.028, Math.sin((q / 18) * TAU) * r])), { closed: true, flip: true });
    for (let q = 0; q < 5; q++) { const a = q * 0.68, r = 0.030 + 0.006 * noise(q), y = 0.372 + q * 0.016, A = [-Math.cos(a) * 0.25, y, -Math.sin(a) * 0.25], B = [Math.cos(a) * 0.22, y + 0.05, Math.sin(a) * 0.22]; k.photo(q % 2 ? "embers" : "bark", q % 2 ? { kind: K_GLOW, glow: 0.35, fire: true, gain: 0.6, map: (p) => [0.5 + (p[0] * Math.cos(a) + p[2] * Math.sin(a)) / 0.6, 0.3 + p[1]] } : { gain: 0.45, map: (p) => [0.5 + (p[0] * Math.sin(a) - p[2] * Math.cos(a)) / 0.12, 0.5 + (p[0] * Math.cos(a) + p[2] * Math.sin(a)) / 0.6] }); k.tube([A, [0, y + 0.028, 0.006], B], r, 9); }
    k.small(); flames(k, [[0.02, 0.36, 0.0, 0.26, 0.42], [-0.10, 0.36, 0.06, 0.18, 0.32], [0.11, 0.36, -0.05, 0.18, 0.34], [0.03, 0.36, 0.12, 0.15, 0.26]], true); k.small(false);
  }
  function log(k, w, h, d, variant) {
    const L = w / 2, r = h / 2, n = 18; k.part("log", [0, r, 0], [L, r, r], { main: true, heavy: true, round: true }); const R = (x, m, e = 0) => at4(n, (q) => { const a = (q / n) * TAU, b = r * m * (0.95 + 0.07 * noise(Math.round((q / n) * 9) * 3.1 + variant % 7)); return [x + e, r * 0.96 + Math.sin(a) * b, Math.cos(a) * b]; });
    k.photo("bark", { map: (a) => [fold01(Math.abs(Math.atan2(a[1] - r * 0.96, a[2])) / PI * 1.0), 0.5 + a[0] / (L * 2.15)] }); k.loft([R(-L, 1), R(-L * 0.6, 0.98), R(-L * 0.3, 0.955), R(L * 0.1, 0.96), R(L * 0.4, 0.97), R(L * 0.7, 0.95), R(L, 0.92)], { closed: true, flip: true });
    k.photo("logEnd", { map: (a) => [0.5 + a[2] / r / 2.05, 0.5 - (a[1] - r * 0.96) / r / 2.05] }); for (const e of [-1, 1]) k.loft([R(e * L, e < 0 ? 1 : 0.92), at4(n, () => [e * L * 1.004, r * 0.96, 0])], { closed: true, flip: e > 0 });
  }
  const fold01 = (v) => clamp(v, 0.01, 0.99);
  function beanbags(k) {
    for (const [q, x, z] of [[0, -0.55, 0], [1, 0.55, 0.1]]) {
      k.part("bag" + q, [x, 0.25, z], [0.38, 0.28, 0.38], { off: 0.1, round: true }); k.paint(0xffffff, 0.92, 0, { tint: 1 + q }); const n = 28;
      k.loft([[0.22, 0.0], [0.34, 0.025], [0.405, 0.09], [0.42, 0.18], [0.39, 0.28], [0.32, 0.37], [0.22, 0.45], [0.11, 0.515], [0.035, 0.545], [0.001, 0.555]].map(([r, y], i) => at4(n, (j) => { const a = (j / n) * TAU, back = clamp(-Math.sin(a), 0, 1) * i * 0.020, sag = clamp(Math.sin(a), 0, 1) * (i > 3 && i < 8 ? 0.055 : 0), pucker = 1 + 0.030 * Math.sin(j * 3.1 + i * 1.7) * Math.min(1, i / 3) + (j % 7 === 0 ? -0.045 : 0); return [x + Math.cos(a) * r * pucker, y + back - sag, z + Math.sin(a) * r * pucker - i * 0.014]; })), { closed: true, flip: true }); k.tube([[x, 0.53, z - 0.13], [x + 0.03, 0.60, z - 0.17], [x + 0.06, 0.56, z - 0.20]], 0.009, 8);
    }
    k.part("crate", [0, 0.16, 0.5], [0.2, 0.16, 0.15], { off: 0.1 }); for (const s of [-1, 1]) for (const y of [0.045, 0.155, 0.265]) { k.wood(0x9a7146).box(0, y, 0.5 + s * 0.135, 0.40, 0.085, 0.014); k.wood(0x9a7146).box(s * 0.193, y, 0.5, 0.014, 0.085, 0.256); } for (let q = 0; q < 3; q++) k.wood(0xa07a4c).box(0, 0.314, 0.41 + q * 0.09, 0.41, 0.012, 0.084); k.small(); FOOD.can(k, 0.08, 0.32, 0.5, 0x2f7a52); FOOD.beer(k, -0.08, 0.32, 0.48, true); FOOD.bowl(k, 0.0, 0.32, 0.43, 0xe0b24a, "crisps"); k.small(false);
  }
  function chair(k, w, h, d, variant, opt) {
    if (variant % 4 === 2 || variant % 4 === 3) { plain.camp_chair(k, w, h, d, variant, opt); return; }
    k.part("chair", [0, 0.45, 0], [0.3, 0.42, 0.28], { main: true, off: 0.1 }); const pole = () => k.paint(0x2a2e32, 0.38, 0.35), foot = (x, z) => k.paint(0x17191b, 0.8).lathe(x, -0.002, z, [[0.022, -0.05], [0.022, 0.006], [0.013, 0.022]], 10);
    pole(); for (const [a, b] of [[[-0.27, -0.12, 0.23], [0.25, 0.46, -0.22]], [[0.27, -0.12, 0.23], [-0.25, 0.46, -0.22]], [[-0.27, -0.12, -0.23], [0.27, 0.46, 0.22]], [[0.27, -0.12, -0.23], [-0.27, 0.46, 0.22]]]) k.rod(a, b, 0.009, 0.009, 10); k.rod([0, 0.165, -0.03], [0, 0.165, 0.03], 0.012, 0.012, 8);
    for (const s of [-1, 1]) { k.tube([[s * 0.285, 0.0, 0.24], [s * 0.292, 0.35, 0.235], [s * 0.292, 0.655, 0.22]], 0.0095, 10); k.tube([[s * 0.272, 0.0, -0.235], [s * 0.280, 0.42, -0.205], [s * 0.278, 0.72, -0.285], [s * 0.270, 1.00, -0.365]], 0.0095, 10); }
    for (const [x, z] of [[-0.285, 0.24], [0.285, 0.24], [-0.272, -0.235], [0.272, -0.235]]) foot(x, z);
    const tint = 1 + (variant % 2), sag = (x) => 1 - (x / 0.27) ** 2, seat = [[0.462, 0.262], [0.452, 0.245], [0.430, 0.15], [0.418, 0.04], [0.420, -0.08], [0.440, -0.18], [0.470, -0.225]], back = [[0.470, -0.225], [0.56, -0.258], [0.68, -0.295], [0.80, -0.325], [0.92, -0.345], [0.985, -0.357]], X = [-0.272, -0.20, -0.10, 0, 0.10, 0.20, 0.272];
    for (const [g, e] of [[seat, 0], [back, 1]]) for (const [flip, off] of [[false, 0], [true, 0.006]]) { k.paint(0xffffff, 0.92, 0, { tint }); k.loft(g.map(([y, z], i) => X.map((x) => [x, y - (e ? 0.010 : 0.030) * sag(x) * Math.sin((i / (g.length - 1)) * PI) - (e ? 0 : off), z - (e ? 0.032 : 0) * sag(x) - (e ? off : 0)])), { flip, paintAt: (i) => { k.paint(e && i > 3 ? 0x23262a : 0xffffff, 0.92, 0, { tint: e && i > 3 ? 0 : tint }); return true; } }); }
    k.canvas({ hex: 0x23262a }); for (const s of [-1, 1]) { k.box(s * 0.292, 0.662, -0.03, 0.085, 0.016, 0.50, { rx: -0.03, r: 0.007 }); } k.loft([[0.036, 0.566], [0.040, 0.655], [0.043, 0.664]].map(([r, y]) => at4(14, (q) => [0.302 + Math.cos((q / 14) * TAU) * r, y, 0.165 + Math.sin((q / 14) * TAU) * r])), { closed: true, flip: true }); k.paint(0x111214, 0.9).lathe(0.302, 0, 0.165, [[0.036, 0.664], [0.0005, 0.660]], 14);
  }

  const shoe = (k, x, y0z, turn, hex, size) => { k.at(x, 0.0, y0z, turn); const S = size; k.paint(hex, 0.75); k.loft([[-0.125, 0.030, 0.062], [-0.115, 0.038, 0.082], [-0.06, 0.036, 0.085], [-0.01, 0.040, 0.062], [0.05, 0.047, 0.045], [0.10, 0.044, 0.038], [0.135, 0.028, 0.028], [0.145, 0.006, 0.018]].map(([z, a, h]) => at4(9, (q) => { const t = (q / 9) * TAU, c = Math.cos(t), n = Math.sin(t); return [c * a * S, (0.018 + Math.max(0, n) ** 0.7 * h - (n < 0 ? 0.004 : 0)) * S, z * S]; })), { closed: true, flip: false }); k.paint(0x2a2420, 0.9).loft([[0.018, 0.001], [0.026, 0.028]].map(([r, e]) => at4(9, (q) => [Math.cos((q / 9) * TAU) * r * S, (0.094 + (e > 0.01 ? 0.002 : 0)) * S, (-0.075 + Math.sin((q / 9) * TAU) * r * 1.5) * S])), { closed: true, flip: false }); k.paint(0xe9e5da, 0.7).box(0, 0.010 * S, 0.008, 0.082 * S, 0.018 * S, 0.27 * S, { r: 0.006 }); k.home(); };
  /** A full rubbish bag with a knot. */
  const bag = (k, x, y, z, R, H, seed) => { const n = 20; k.photo("bag", { rough: 0.8, map: (a) => [0.5 + Math.sin(Math.atan2(a[2] - z, a[0] - x) * 1.0) * 0.46, clamp(1 - (a[1] - y) / H, 0.02, 0.98)] }); k.loft([[0.6, 0], [0.92, 0.03], [1.04, 0.18], [1.0, 0.38], [0.84, 0.58], [0.55, 0.76], [0.20, 0.86], [0.13, 0.90], [0.20, 0.97], [0.26, 1.0]].map(([r, h], i) => at4(n, (q) => { const a = (q / n) * TAU, e = 1 + 0.10 * (noise(q * 3.1 + i * 7.7 + seed) - 0.5) + 0.05 * Math.sin(a * 3 + seed); return [x + Math.cos(a) * r * R * e, y + h * H + 0.012 * noise(q + i * 5) * (i ? 1 : 0), z + Math.sin(a) * r * R * e]; })), { closed: true, flip: true }); };
  function bin(k, w, h, d, variant) {
    k.part("bin", [0, 0.45, 0], [0.28, 0.45, 0.28], { main: true, off: 0.1, round: true });
    if (variant % 2 === 0) { k.steel(0x8d9499); k.lathe(0, 0, 0, [[0.235, 0], [0.24, 0.004], [0.246, 0.10], [0.250, 0.105], [0.246, 0.11], [0.262, 0.50], [0.266, 0.505], [0.262, 0.51], [0.272, 0.78], [0.281, 0.785], [0.281, 0.80], [0.268, 0.80]], 28); for (const s of [-1, 1]) k.tube([[s * 0.262, 0.60, -0.07], [s * 0.305, 0.59, -0.06], [s * 0.305, 0.59, 0.06], [s * 0.262, 0.60, 0.07]], 0.007, 8); bag(k, 0, 0.62, 0, 0.255, 0.34, 2); k.photo("bag", { rough: 0.8 }); k._map = (a) => [Math.abs(Math.atan2(a[2], a[0])) / PI, 0.3 + (0.82 - a[1]) * 2]; k.loft([[0.283, 0.70], [0.292, 0.74], [0.289, 0.80], [0.272, 0.812]].map(([r, y], i) => at4(26, (q) => { const a = (q / 26) * TAU; return [Math.cos(a) * r, y + (i ? 0 : 0.05 * (noise(q * 3) - 0.5)), Math.sin(a) * r]; })), { closed: true, flip: true }); }
    else { const R = (a, b, y, z = 0) => outline4([-a, y, b + z], [a, y, b + z], [a, y, -b + z], [-a, y, -b + z], 0.05, 4); k.paint(0x2b3034, 0.55); k.loft([R(0.225, 0.225, 0.05), R(0.235, 0.24, 0.06), R(0.272, 0.292, 0.86), R(0.292, 0.312, 0.87), R(0.292, 0.312, 0.90)], { closed: true }); k.paint(0xd0a01c, 0.5); k.loft([R(0.298, 0.318, 0.90), R(0.300, 0.322, 0.925), R(0.27, 0.29, 0.965), R(0.16, 0.18, 0.982), R(0.0005, 0.0005, 0.984)], { closed: true }); k.paint(0x2b3034, 0.55).tube([[-0.24, 0.87, -0.312], [-0.24, 0.875, -0.352], [0.24, 0.875, -0.352], [0.24, 0.87, -0.312]], 0.015, 8); for (const s of [-1, 1]) wheelSmall(k, s * 0.235, 0.095, -0.24, 0.095, 0.05); k.paint(0xe9e5da, 0.6).box(0, 0.55, 0.283, 0.20, 0.14, 0.004, { rx: 0.06, sharp: true }); }
  }

  // ---------------------------------------------------------------- trim of the motorhomes. `coach` is filled in by the body that calls these
  const WINDOWS = ["winLamp", "winDrawn", "winMugs", "winBlind", "winNet", "winOpen"];
  /** Rounded outline between four corners, for frames and doors. */
  const outline4 = (a, b, c, d, r, n = 4) => { const lu = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]), lv = Math.hypot(d[0] - a[0], d[1] - a[1], d[2] - a[2]), P = (s, t) => [0, 1, 2].map((i) => mix(mix(a[i], b[i], s), mix(d[i], c[i], s), t)), out = [], ru = r / lu, rv = r / lv; for (const [s, t, f] of [[1 - ru, rv, -PI / 2], [1 - ru, 1 - rv, 0], [ru, 1 - rv, PI / 2], [ru, rv, PI]]) for (let q = 0; q <= n; q++) { const e = f + (q / n) * PI / 2; out.push(P(s + Math.cos(e) * ru, t + Math.sin(e) * rv)); } return out; };
  const nrm = (a, b, c) => { const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]], n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], l = Math.hypot(...n) || 1; return n.map((q) => q / l); };
  const off = (p, n, d) => [p[0] + n[0] * d, p[1] + n[1] * d, p[2] + n[2] * d];
  /** A picture set into the wall: cut to its outline, standing a little proud, with a rubber edge round it. */
  function inset(k, a, b, c, d, name, { out = 0.020, r = 0.05, edge = 0x1b1e21, ...o } = {}) {
    const n = nrm(a, b, c), F = outline4(a, b, c, d, r), J = off([0, 1, 2].map((i) => (a[i] + c[i]) / 2), n, 0), S = (p, e) => [0, 1, 2].map((i) => mix(J[i], p[i], e)); k.paint(edge, 0.6); k.loft([F.map((p) => off(p, n, -0.004)), F.map((p) => off(S(p, 0.995), n, out * 0.7)), F.map((p) => off(S(p, 0.975), n, out))], { closed: true }); k.photo(name, { cut: true, ...o }); k.quad(off(a, n, out + 0.001), off(b, n, out + 0.001), off(c, n, out + 0.001), off(d, n, out + 0.001));
  }
  const sideFace = (s, x, y0, y1, z0, z1) => (s > 0 ? [[x, y0, z1], [x, y0, z0], [x, y1, z0], [x, y1, z1]] : [[x, y0, z0], [x, y0, z1], [x, y1, z1], [x, y1, z0]]);
  const COACH = {
    /** A bicycle: tyres, spokes, a frame that could be ridden, bars, saddle, chain. */
    bicycle(k, x, y, z, hex, axis = "x") {
      const P = (a, b, c = 0) => (axis === "x" ? [x + a, y + b, z + c] : [x + c, y + b, z + a]), r = 0.33, line = (R, pts, n = 6, o) => k.tube(pts.map((q) => P(...q)), R, n, o), wheel = (R, w, n, c, m = 5) => line(w, at4(n + 1, (i) => { const a = (i / n) * TAU; return [c + Math.cos(a) * R, r + Math.sin(a) * R]; }), m, { caps: false });
      for (const c of [-0.52, 0.52]) { k.paint(0x17191b, 0.9); wheel(r, 0.0175, 20, c); k.paint(0xaeb4b9, 0.28, 0.85).clean(); wheel(r - 0.024, 0.008, 20, c, 3); for (let q = 0; q < 9; q++) { const a = (q / 9) * TAU, e = q % 2 ? 0.02 : -0.02; k.rod(P(c, r, e), P(c + Math.cos(a) * 0.305, r + Math.sin(a) * 0.305), 0.0016, 0.0016, 3, { caps: false, exact: true }); } k.rod(P(c, r, -0.05), P(c, r, 0.05), 0.018, 0.018, 9); }
      k.paint(hex, 0.30, 0.2); const bb = [-0.10, 0.29], st = [-0.225, 0.74], ht = [0.345, 0.80], hb = [0.385, 0.68]; line(0.0175, [bb, hb], 6); line(0.0155, [st, ht], 6); line(0.0155, [bb, st], 6); line(0.0195, [hb, ht], 6); for (const e of [-1, 1]) { line(0.0085, [[bb[0], bb[1], e * 0.03], [-0.52, r, e * 0.052]], 5); line(0.0075, [[st[0] + 0.01, st[1] - 0.03, e * 0.018], [-0.52, r, e * 0.052]], 5); line(0.0095, [[hb[0], hb[1], e * 0.03], [0.425, 0.56, e * 0.048], [0.52, r, e * 0.05]], 6); }
      k.paint(0xaeb4b9, 0.28, 0.85); line(0.0125, [st, [-0.262, 0.875]], 6); line(0.0125, [ht, [0.325, 0.90], [0.365, 0.935]], 6); k.rod(P(bb[0], bb[1], 0.036), P(bb[0], bb[1], 0.041), 0.088, 0.088, 14); for (const e of [-1, 1]) { line(0.0095, [[bb[0], bb[1], e * 0.05], [bb[0] + e * 0.10, bb[1] - e * 0.135, e * 0.062]], 6); }
      k.paint(0x15171a, 0.75); for (const e of [-1, 1]) k.box(...P(bb[0] + e * 0.10, bb[1] - e * 0.135, e * 0.10), axis === "x" ? 0.09 : 0.075, 0.022, axis === "x" ? 0.075 : 0.09, { sharp: true }); line(0.0045, [[bb[0], bb[1] + 0.086, 0.040], [-0.52, r + 0.036, 0.040]], 4); line(0.0045, [[bb[0], bb[1] - 0.086, 0.040], [-0.52, r - 0.036, 0.040]], 4);
      line(0.0115, [[0.33, 0.965, -0.30], [0.355, 0.955, -0.16], [0.365, 0.935, 0], [0.355, 0.955, 0.16], [0.33, 0.965, 0.30]], 7); for (const e of [-1, 1]) line(0.0165, [[0.33, 0.965, e * 0.20], [0.327, 0.966, e * 0.31]], 6); k.paint(0x2a1d14, 0.55); k.loft([[-0.395, 0.066, 0.905], [-0.37, 0.078, 0.915], [-0.30, 0.062, 0.905], [-0.22, 0.028, 0.90], [-0.13, 0.016, 0.892], [-0.115, 0.008, 0.885]].map(([a, w, h]) => at4(9, (q) => { const t = (q / 9) * TAU; return P(a, h + Math.sin(t) * (Math.sin(t) > 0 ? 0.010 : 0.030), Math.cos(t) * w); })), { closed: true, flip: axis !== "x" });
      k.photo("tailRound", { kind: K_NIGHT, glow: 0.12 }); const L = P(-0.262, 0.78); k.box(L[0], L[1], L[2], 0.03, 0.045, 0.03, { sharp: true });
    },
    /** A rubber seam round a pane that lies flush in the wall. */
    seam(k, pts) { k.paint(0x131518, 0.7).tube([...pts, pts[0], pts[1]], 0.011, 5, { caps: false }); },
    /** Doors of a driver's cab: window rubber, the gap round the door, handle, sill. */
    cabDoors(k) {
      const c = this.coach, own = this.cab, hv = !own; if (hv && !c.hivan) return; const low = c.expo ? 0.80 : hv ? 0.52 : 0.50, wy = hv ? [c.belt, c.winTop] : own.wy, P = (s, y, z) => [s * ((hv ? c.hw : own.hw)(y, z) + 0.003), y, z], top = hv ? c.top : own.top, skin = c.kind === "alcove" ? c.base : c.first;
      for (const s of [-1, 1]) (hv ? [[c.nose - 1.94, c.nose - 1.52]] : own.wz).forEach(([z0, z1], i, all) => {
        k.use("body"); if (!hv) this.seam(k, [P(s, wy[0], z0), P(s, wy[0], z1), ...at4(7, (q) => { const z = mix(z1, z0, q / 6); return P(s, Math.max(wy[0] + 0.05, Math.min(wy[1], top(z) - 0.10)), z); })]);
        const front = i === all.length - 1, b0 = z0 - 0.06, b1 = z1 + (hv ? 0.34 : front ? 0.12 : 0.04), high = (z) => Math.min(wy[1] + 0.045, top(z) - 0.075), edge = [...at4(7, (q) => [mix(high(b0), low, q / 6), b0]), ...at4(9, (q) => [low, mix(b0, b1, (q + 1) / 10)]), ...at4(7, (q) => [mix(low, high(b1), q / 6), b1]), ...at4(7, (q) => { const z = mix(b1, b0, (q + 1) / 8); return [high(z), z]; })];
        const path = edge.map(([y, z]) => { for (const a of c.arches) { const dy = y - a.y, dz = z - a.z, l = Math.hypot(dy, dz), R = a.r + 0.07; if (l < R && l > 0.01) return P(s, a.y + (Math.abs(dy) / l) * R, a.z + (dz / l) * R); } return P(s, y, z); });
        skin(); k.shade(0.16).near(); k.tube([...path, path[0], path[1]], 0.0048, 4, { caps: false });
        k.paint(0x17191c, 0.55); const h = P(s, wy[0] - 0.11, z0 + 0.13); k.box(h[0] + s * 0.012, h[1], h[2], 0.028, 0.036, 0.20, { r: 0.010 }); k.paint(0x2a2d30, 0.75); k.tube([P(s, low - 0.05, b0), P(s, low - 0.05, Math.min(b1, c.arches[0].z - c.arches[0].r - 0.08))].map((p) => [p[0] + s * 0.004, p[1], p[2]]), 0.017, 6);
        { // through the pane: back and headrest of the seat, as bright as things look behind tinted glass
          const y0 = wy[0] + 0.015, za = z0 + 0.05, tall = Math.min(wy[1] - 0.05, top(za + 0.1) - 0.16) - y0;
          const pane = (ya, yb, a0, a1, b0_, b1_) => { const q = [P(s, ya, a1), P(s, ya, a0), P(s, yb, b0_), P(s, yb, b1_)].map((p) => [p[0] + s * 0.002, p[1], p[2]]); k.quad(...(s > 0 ? q : q.reverse())); };
          k.use("body"); k.paint([0x6b6257, 0x555c68, 0x75644e][(c.opt.name | 0) % 3], 0.12); pane(y0, y0 + tall * 0.52, za, za + 0.20, za - 0.03, za + 0.13); pane(y0 + tall * 0.52, y0 + tall * 0.62, za - 0.03, za + 0.13, za, za + 0.09); pane(y0 + tall * 0.70, y0 + tall, za - 0.03, za + 0.09, za - 0.03, za + 0.06);
        }
        if (front) { const t = P(s, wy[0] - 0.13, b1 + 0.07); k.paint(0xff9a22, 0.35, 0, { kind: K_NIGHT, glow: 0.2 }).box(t[0] + s * 0.004, t[1], t[2], 0.014, 0.035, 0.075, { r: 0.005 }); }
      });
      if (!hv && !c.expo) { // bonnet: gap all round, air inlets below the glass
        const z0 = own.a + (c.kind === "alcove" ? 1.22 : 1.66), z1 = c.nose - 0.13, x = c.cabHw - 0.21, at = (e, z, o = 0.001) => [e, top(z) + o, z]; k.use("body"); skin(); k.shade(0.16).near(); for (const s of [-1, 1]) k.tube(at4(8, (i) => at(s * (x - 0.07 * (i / 7) ** 2), mix(z0, z1, i / 7))), 0.005, 4, { caps: false }); k.tube([at(-x, z0), at(0, z0 + 0.02), at(x, z0)], 0.005, 4, { caps: false });
        k.paint(0x141618, 0.7); for (const s of [-1, 1]) for (let q = 0; q < 4; q++) k.box(s * (0.24 + q * 0.09), top(z0 - 0.06) + 0.004, z0 - 0.055, 0.07, 0.008, 0.018, { sharp: true, rx: 0.5 });
      }
      if (!c.expo) { const y = 0.51, z = c.nose + 0.084; k.use("body"); k.paint(0x15171a, 0.6).box(0, y + 0.055, z - 0.006, 0.54, 0.13, 0.012, { sharp: true }); k.paint(0xffffff, 0.6).clean().quad([-0.255, y, z + 0.002], [0.255, y, z + 0.002], [0.255, y + 0.11, z + 0.002], [-0.255, y + 0.11, z + 0.002], "plate" + ((c.opt.name | 0) % 2)); }
      if (c.carrier) for (const [z, g] of [[c.bodyZ1 - 0.012, 1], [c.tail + 0.012, -1]]) for (const s of [-1, 1]) { // the box is wider than the tub below it: close the step at its ends
        const x = c.hwBase - 0.002, m = c.hwBase - 0.30, y0 = 1.125, y1 = c.roof - 0.09, q = [[s * m, y0, z], [s * x, y0, z], [s * x, y1, z], [s * m, y1, z]]; k.use("body"); c.base(); k.quad(...(s * g > 0 ? q : q.reverse()));
      }
    },
    /** End windows. What drives itself has wipers, or for the weekend a quilted cover against the sun; a caravan has panes with bars between them. */
    front(k) {
      const c = this.coach, cab = this.cab, scan = (f, from, g = 1) => (y) => { const e = g > 0 ? c.nose : c.tail; for (let d = -0.02; d < from; d += 0.004) if (f(e - g * d) >= y) return e - g * d; return e - g * from; };
      const steep = (g) => { let y = 0; const e = g > 0 ? c.nose : c.tail; for (let d = 0.01; d < 1.6; d += 0.01) { const z = e - g * d; if (Math.abs(c.top(z + 0.01) - c.top(z - 0.01)) / 0.02 > (c.silver ? 0.75 : 0.72)) y = Math.max(y, c.top(z)); } return Math.min(y, c.roof - 0.1); };
      const ends = cab ? [[scan(cab.top, 3), cab.wy[0] + 0.02, cab.top(cab.a + 0.1) - 0.07, c.cabHw - 0.12]] : c.kind === "classA" ? [[scan(c.top, 2), 1.34, c.roof - 0.16, c.W / 2 - 0.20]] : c.hivan ? [[scan(c.top, 3), 1.50, c.roof - 0.16, c.hw(1.6, c.nose - 0.9) - 0.16]]
        : c.bus ? [[scan((z) => (z > c.bz + 0.02 ? 0 : c.top(z)), 2.4), 1.66, c.roof - 0.12, c.W / 2 - 0.26]] : c.retro || c.silver ? [1, -1].map((g) => [scan(c.top, 1.6, g), c.silver ? 1.53 : 1.47, steep(g), c.hw(1.8, (g > 0 ? c.nose : c.tail) - g * 0.05) - (c.silver ? 0.20 : 0.12), g]) : [];
      for (const [Z, y0, y1, hx, g = 1] of ends) {
        if (y1 - y0 < 0.25) continue; k.use("body"); const n = 8, at = (s, t, o) => { const y = mix(y0, y1, t), z = Z(y), e = 0.02, dz = g * (Z(Math.min(y1, y + e)) - Z(Math.max(y0, y - e))), l = Math.hypot(dz, 2 * e), w = hx * (1 - (camping ? 0 : 0.06) * t); return [s * w, y - (dz / l) * o, z + g * ((2 * e / l) * o - (camping ? 0 : 0.05 * Math.max(0, Math.abs(s) - 0.86) * 4))]; }, camping = c.retro || c.silver;
        k.paint(0x131518, 0.7); const rim = [...at4(n + 1, (i) => at(-1 + (2 * i) / n, 0, 0.006)), ...at4(5, (i) => at(1, (i + 1) / 5, 0.006)), ...at4(n, (i) => at(1 - (2 * (i + 1)) / n, 1, 0.006)), ...at4(5, (i) => at(-1, 1 - (i + 1) / 5, 0.006))]; k.tube(rim, camping ? 0.017 : 0.013, 6, { caps: false });
        if (camping) { for (const s of [-0.36, 0.36]) k.tube(at4(6, (i) => at(s, i / 5, 0.006)), 0.014, 5); k.paint(0xc9ced2, 0.3, 0.8); for (const s of [-0.68, 0, 0.68]) k.box(...at(s, 0.05, 0.022), 0.09, 0.022, 0.016, { sharp: true }); continue; }
        if ((c.opt.name | 0) % 5 < 2 && !c.bus) { // cover: silver outside, held by straps
          k.canvas({ hex: 0xaab0b5, rough: 0.8, metal: 0.25 }); const puff = (s, t) => 0.022 + 0.012 * Math.abs(Math.sin(s * 9.4)) * Math.abs(Math.sin(t * 9.4)); k.loft(at4(13, (i) => at4(17, (j) => at(-0.97 + (1.94 * j) / 16, 0.02 + (0.96 * i) / 12, puff(-1 + j / 8, i / 12)))), {}); k.paint(0x3a4046, 0.8); for (const t of [0.02, 0.98]) k.tube(at4(9, (j) => at(-0.97 + (1.94 * j) / 8, t, 0.024)), 0.008, 5); for (const s of [-1, 1]) k.tube(at4(4, (j) => at(s * 0.97, 0.02 + (0.96 * j) / 3, 0.024)), 0.008, 5);
        } else {
          { // the driver's place behind the glass: dashboard with what lies on it, two seats, steering wheel
            const o = 0.004, flat = (s0, s1, t0, s2, s3, t1) => k.quad(at(s0, t0, o), at(s1, t0, o), at(s3, t1, o), at(s2, t1, o)), v = c.opt.name | 0;
            k.paint([0x6b6257, 0x555c68, 0x75644e][v % 3], 0.12); for (const s of c.bus ? [0.5] : [-0.46, 0.46]) { flat(s - 0.19, s + 0.19, 0.14, s - 0.18, s + 0.18, 0.52); flat(s - 0.18, s + 0.18, 0.52, s - 0.11, s + 0.11, 0.60); flat(s - 0.09, s + 0.09, 0.66, s - 0.08, s + 0.08, 0.82); }
            k.paint(0x3a3d40, 0.2); flat(-0.95, 0.95, 0.02, -0.95, 0.95, 0.15); k.paint(0xd9d6c8, 0.3); flat(-0.30, -0.06, 0.05, -0.27, -0.05, 0.12); k.paint([0xc33b2e, 0x2f6da8, 0xe0a92c][v % 3], 0.3); flat(-0.74, -0.60, 0.10, -0.72, -0.62, 0.20);
            k.paint(0x1c1e21, 0.3); k.tube(at4(13, (i) => at(0.46 + 0.17 * Math.cos((i / 12) * TAU), 0.24 + 0.17 * Math.sin((i / 12) * TAU), 0.007)), 0.011, 4, { caps: false }); k.tube([at(0.30, 0.25, 0.006), at(0.62, 0.25, 0.006)], 0.009, 4, { caps: false });
          }
          k.paint(0x15171a, 0.6); if (hx > 0.95) k.tube(at4(5, (i) => at(0, i / 4, 0.008)), 0.012, 6); for (const s of [-0.62, 0.30]) { k.tube([at(s, 0.0, 0.02), at(s + 0.10, 0.22, 0.022), at(s + 0.34, 0.42, 0.018)], 0.007, 5); k.tube([at(s + 0.04, 0.36, 0.012), at(s + 0.52, 0.46, 0.012)], 0.0055, 4); } k.paint(0x20262b, 0.9); }
      }
      if (c.kind === "trailer") this.bow(k, scan(c.top, 2)); else this.cabDoors(k);
    },
    /** Nose of a towed caravan: one wide window, a band in its colour, sheet metal against stones, strips over the seams, handles for pushing it. */
    bow(k, Z) {
      const c = this.coach, w = c.hwBase - 0.13, at = (x, y, o) => { const a = Z(y - 0.03), b = Z(y + 0.03), l = Math.hypot(b - a, 0.06); return [x, y - ((b - a) / l) * o, (a + b) / 2 + (0.06 / l) * o]; }, foot = c.floor - 0.02, high = c.roof - 0.12, plate = (y0, y1, o, x = w) => k.loft(at4(5, (i) => at4(2, (q) => at((q * 2 - 1) * x, mix(y0, y1, i / 4), o))), {});
      k.use("body"); c.second(); plate(1.53, 1.63, 0.013); plate(high - 0.26, high - 0.14, 0.013);
      this.window(k, at(-0.70, 1.72, 0.004), at(0.70, 1.72, 0.004), at(0.70, Math.min(2.30, high - 0.34), 0.004), at(-0.70, Math.min(2.30, high - 0.34), 0.004), (c.opt.name | 0) + 3);
      k.paint(0xaeb4b8, 0.42, 0.75).clean(); plate(foot + 0.10, 1.02, 0.007); k.paint(0x9da3a7, 0.6, 0.25); for (let q = 0; q < 6; q++) { const y = foot + 0.18 + q * (0.94 - foot - 0.10) / 6; k.tube([at(-w + 0.03, y, 0.008), at(w - 0.03, y, 0.008)], 0.009, 5); }
      k.paint(0xc6cacd, 0.6, 0.15); for (const s of [-1, 1]) k.tube(at4(9, (i) => at(s * w, mix(foot + 0.06, high, i / 8), 0.004)), 0.014, 6); for (const y of [1.04]) k.tube([at(-w, y, 0.006), at(w, y, 0.006)], 0.010, 5);
      for (const s of [-1, 1]) { k.paint(0x2a2e32, 0.6).tube([at(s * (w - 0.16), 1.18, 0.0), at(s * (w - 0.16), 1.20, 0.05), at(s * (w - 0.16), 1.38, 0.05), at(s * (w - 0.16), 1.40, 0.0)], 0.013, 7); k.paint(0xffa22a, 0.35, 0, { kind: K_NIGHT, glow: 0.5 }).box(...at(s * (w - 0.10), high - 0.07, 0.014), 0.10, 0.035, 0.025, { sharp: true }); k.paint(0xf2f2ee, 0.35).box(...at(s * (w - 0.10), 1.09, 0.012), 0.07, 0.05, 0.02, { sharp: true }); }
    },
    window(k, a, b, c, d, i) { inset(k, a, b, c, d, WINDOWS[((i % 6) + 6) % 6], { r: 0.075, kind: K_NIGHT, glow: 0.30 }); },
    door(k, dm, y0, y1, x) {
      const c = this.coach, s = c.door, open = c.opt.open, z0 = c.doorZ[0], z1 = c.doorZ[1], w = z1 - z0, X = s * (Math.abs(x) - 0.012);
      if (!open) inset(k, ...sideFace(s, X, y0, y1, z0, z1), "door", { r: 0.08, out: 0.016 });
      else { // held back against the wall
        k.paint(0x3a3e42, 0.5); const F = outline4(...sideFace(s, X, y0, y1, z0, z1), 0.05); k.loft([F.map((p) => off(p, [s, 0, 0], 0.014)), F.map((p, i) => { const q = [p[0], mix((y0 + y1) / 2, p[1], 0.965), mix((z0 + z1) / 2, p[2], 0.93)]; return off(q, [s, 0, 0], 0.014); }), F.map((p) => [p[0] - s * 0.05, mix((y0 + y1) / 2, p[1], 0.965), mix((z0 + z1) / 2, p[2], 0.93)])], { closed: true, flip: true });
        const an = 2.02, hz = z1 + 0.01, ux = Math.sin(an) * s, uz = -Math.cos(an), H = (q, y, o) => [X + s * 0.022 + ux * q * w - uz * o * s, y, hz + uz * q * w + ux * o * s], T = 0.032, sn = s;
        const A = [H(0, y0, 0), H(1, y0, 0), H(1, y1, 0), H(0, y1, 0)], B = [H(0, y0, T), H(1, y0, T), H(1, y1, T), H(0, y1, T)], G = (P) => outline4(P[0], P[1], P[2], P[3], 0.08);
        k.paint(0xd9d6cc, 0.5); for (const flip of [false, true]) k.loft([G(A), G(B)], { closed: true, flip }); const face = (P, name, turn) => { k.photo(name, { cut: true }); const n = nrm(P[0], P[1], P[2]); k.quad(...(turn ? [P[1], P[0], P[3], P[2]] : P).map((p) => off(p, n, turn ? -0.001 : 0.001))); }; face(A, sn > 0 ? "door" : "doorIn", false); face(A, sn > 0 ? "door" : "doorIn", true); face(B, sn > 0 ? "doorIn" : "door", true); face(B, sn > 0 ? "doorIn" : "door", false);
      }
      k.paint(0xffe2ae, 0.4, 0, { kind: K_NIGHT, glow: 1.1 }).box(x + s * 0.024, y1 + 0.10, dm, 0.045, 0.075, 0.20, { r: 0.012 }); k.paint(0x9aa0a6, 0.5).box(x + s * 0.008, y1 + 0.10, dm, 0.02, 0.095, 0.23, { r: 0.006 });
    },
    headlamps(k, fw, ly) {
      const c = this.coach, z = c.nose + 0.004, round = c.bus || c.expo; for (const s of [-1, 1]) { const x = s * (round ? fw - 0.14 : c.boxed || c.hivan ? fw - 0.18 : c.W / 2 - 0.40), w = round ? 0.13 : 0.19, h = round ? 0.13 : 0.115; inset(k, [x - w, ly - h, z], [x + w, ly - h, z], [x + w, ly + h, z], [x - w, ly + h, z], round ? "lampRound" : "lampSquare", { r: round ? 0.128 : 0.05, out: 0.03, edge: 0x15181b, rough: 1, metal: 0.25, fit: s > 0 ? [0, 0, 1, 1] : [1, 0, 0, 1], kind: K_NIGHT, glow: 0.12 }); }
      if (!c.bus) { const w = fw * 0.44, y = ly - 0.02; inset(k, [-w, y - 0.12, z], [w, y - 0.12, z], [w, y + 0.12, z], [-w, y + 0.12, z], "grilleBars", { r: 0.03, out: 0.026 }); }
    },
    tail(k, tw) {
      const c = this.coach, z = c.tail - 0.004; for (const s of [-1, 1]) { const x = s * (tw - 0.17); if (c.retro || c.silver || c.bus) for (const y of [0.92, 1.13]) inset(k, [x + 0.085, y - 0.085, z], [x - 0.085, y - 0.085, z], [x - 0.085, y + 0.085, z], [x + 0.085, y + 0.085, z], "tailRound", { r: 0.084, out: 0.028, metal: 0.2, kind: K_NIGHT, glow: 0.2 }); else { const y = c.expo ? 1.16 : 1.0; inset(k, [x + 0.085, y - 0.17, z], [x - 0.085, y - 0.17, z], [x - 0.085, y + 0.17, z], [x + 0.085, y + 0.17, z], "tailTall", { r: 0.03, out: 0.030, kind: K_NIGHT, glow: 0.2 }); } }
    },
    /** Rear bumper with rubber ends and a tow ball, lamp over the number plate, and on lorries the spare wheel on its carrier. */
    stern(k, tw) { k.ground();
      const c = this.coach, z = c.tail - 0.05, w = Math.min(c.W * 0.86, tw * 1.9) / 2, bar = (x0, x1, h, d, y) => k.box((x0 + x1) / 2, y, z, x1 - x0, h, d, { r: 0.028 });
      k.paint(0xa4a9ad, 0.45, 0.6); bar(-w + 0.10, w - 0.10, 0.145, 0.115, 0.62); k.paint(0x1c1f22, 0.8); for (const s of [-1, 1]) k.box(s * (w - 0.055), 0.62, z, 0.13, 0.165, 0.135, { r: 0.035 }); k.box(0, 0.655, z - 0.062, w * 1.5, 0.032, 0.02, { sharp: true });
      k.paint(0x3a3f44, 0.5, 0.5).rod([0, 0.52, z - 0.02], [0, 0.52, z - 0.17], 0.03, 0.03, 8); k.paint(0xb9bfc4, 0.25, 0.9).rod([0, 0.53, z - 0.15], [0, 0.59, z - 0.15], 0.016, 0.016, 8, { exact: true }); k.lathe(0, 0.575, z - 0.15, [[0.002, 0], [0.022, 0.012], [0.026, 0.026], [0.018, 0.044], [0.002, 0.052]], 12);
      k.paint(0xfff2d8, 0.4, 0, { kind: K_NIGHT, glow: 0.7 }).box(0.35, 0.925, c.tail - 0.02, 0.10, 0.022, 0.03, { sharp: true });
      if (c.expo) { k.at(0.42, 1.14, c.tail - 0.13, PI / 2); k.wheel(0, 0.48, 0, 0.24, 1, { rim: 0x3a3f45 }); k.home(); k.paint(0x2a2e32, 0.6, 0.3); for (const e of [-0.16, 0.16]) k.box(0.42 + e, 1.62, c.tail - 0.012, 0.05, 0.66, 0.03, { sharp: true }); }
    },
    locker(k, s, x, y0, y1, z0, z1) { const c = this.coach;
      const F = outline4(...sideFace(s, x, y0, y1, z0, z1), 0.035), n = [s, 0, 0], m = [x, (y0 + y1) / 2, (z0 + z1) / 2], S = (p, e) => [p[0], m[1] + (p[1] - m[1]) * (1 - e / (y1 - y0) * 2), m[2] + (p[2] - m[2]) * (1 - e / (z1 - z0) * 2)]; const skin = c.bus || c.carrier || c.expo ? c.first : c.base; skin(); k.shade(0.30).near().loft([F.map((p) => off(p, n, 0.001)), F.map((p) => off(S(p, 0.010), n, 0.001))], { closed: true });
      skin(); k.loft([F.map((p) => off(S(p, 0.010), n, -0.002)), F.map((p) => off(S(p, 0.012), n, 0.007)), F.map((p) => off(S(p, 0.017), n, 0.010)), F.map((p) => off([p[0], m[1], m[2]], n, 0.010))], { closed: true });
      for (const t of [0.18, 0.82]) { const z = mix(z0, z1, t), y = y1 - 0.055; k.paint(0x23272b, 0.45).rod([x + s * 0.009, y, z], [x + s * 0.016, y, z], 0.017, 0.016, 14); k.paint(0x9aa0a6, 0.3, 0.8).rod([x + s * 0.016, y, z], [x + s * 0.0175, y, z], 0.008, 0.008, 10); }
    },
    fridge(k, s, x, z) { inset(k, ...sideFace(s, x, 0.72, 1.00, z - 0.21, z + 0.21), "vent", { r: 0.02, out: 0.012 }); inset(k, ...sideFace(s, x, 1.32, 1.58, z - 0.20, z + 0.20), "vent", { r: 0.02, out: 0.012 }); inset(k, ...sideFace(s, x, 0.78, 0.95, z + 0.32, z + 0.55), "flaps", { r: 0.02, out: 0.010 }); inset(k, ...sideFace(s, x, 0.72, 1.02, z - 0.72, z - 0.42), "hatch", { r: 0.04, out: 0.010 }); },
    /** One long wall of a lived-in room, seen through the door, and through the side once that has gone. */
    room(k, iw, wall, wy, in0, in1) {
      const c = this.coach, { floor, roof, door, top } = c, L = 3.35, dm = (c.doorZ[0] + c.doorZ[1]) / 2; let a = in0, b = in1; const mid = (in0 + in1) / 2;
      // sloping ends and round roofs leave less room than the floor has
      while (a < mid && top(a) < roof - 0.30) a += 0.02; while (b > mid && top(b) < roof - 0.30) b -= 0.02;
      const len = Math.min(L, b - a - 0.12), z0 = clamp(dm - L * 0.60, a + 0.06, b - len - 0.06), z1 = z0 + len, x = -door * (iw / 2 - 0.42), y0 = floor + 0.03, y1 = Math.min(roof, top(z0 - 0.03), top(z1 + 0.03)) - 0.07; wall = y1 - floor - 0.05; wy = floor + wall / 2;
      const fl = in1 - in0 - 0.2; for (let q = 0; q < 4; q++) k.wood(0x7a5a3c).box((q - 1.5) * iw / 4, floor, (in0 + in1) / 2, iw / 4, 0.06, fl, { sharp: true }); k.paint(0xece7da, 0.8).box(0, y1 - 0.005, (z0 + z1) / 2, iw, 0.02, len, { sharp: true });
      k.photo("interior", { kind: K_NIGHT, glow: 0.34, fit: [0, 0, len / L, 1] }).quad(...sideFace(door, x, y0, y1, z0, z1)); k.paint(0xcfc7b4, 0.8).quad(...sideFace(-door, x - door * 0.02, y0, y1, z0, z1));
      k.photo("interior", { kind: K_NIGHT, glow: 0.12, fit: [0.775, 0.16, 0.875, 0.88] }); for (const z of [z0, z1]) k.box(0, wy, z, iw, wall, 0.04, { sharp: true }); k.photo("cushion", { metres: 0.6 }).box(door * (iw / 2 - 0.36), floor + 0.40, z0 + 0.42, 0.55, 0.16, 0.72, { r: 0.04 }); k.photo("interior", { fit: [0.775, 0.16, 0.875, 0.55] }).box(door * (iw / 2 - 0.36), floor + 0.18, z0 + 0.42, 0.55, 0.30, 0.72);
      k.paint(0xffdca6, 0.6, 0, { kind: K_NIGHT, glow: 0.8 }).box(0, y1 - 0.03, dm, 0.22, 0.03, 0.6);
    },
    /** What hangs, leans and lies about a motorhome: rails, seams, cable and hoses, gas bottles, a little generator. */
    extras(k, dm) { k.ground();
      const c = this.coach, { door, hw, hwBase, roof, tail, nose, len, W, u, top, bodyZ1, bz, opt, L } = c, end = c.bus ? bz - 0.3 : c.hivan ? nose - 1.9 : bodyZ1 - 0.05; k.use("body");
      if (!c.silver && !c.retro) { k.paint(0xc6c9ca, 0.62, 0.1); for (const s of [-1, 1]) { const y = roof - (c.bus ? 0.16 : 0.09), P = at4(9, (i) => { const z = mix(tail + 0.12, end - 0.1, i / 8); return [s * (hw(y, z) + 0.008), Math.min(y, top(z) - 0.09), z]; }); k.tube(P, 0.014, 8); } }
      if (!c.bus && !c.hivan && !c.silver) for (const s of [-1, 1]) for (const t of [0.26, 0.5, 0.75]) { const z = mix(tail, bodyZ1, t); if (s === door && z > c.doorZ[0] - 0.08 && z < c.doorZ[1] + 0.08) continue; const y1 = Math.min(roof, top(z)) - 0.16; (c.camper && (c.bus || c.carrier || c.expo) ? c.first : c.base)(); k.shade(0.62).near().quad(...sideFace(s, s * (hwBase + 0.0025), 0.64, y1, z - 0.005, z + 0.005)); }
      if (!c.camper) { // draw bar: bottles, regulator, jockey wheel
        for (const s of [-1, 1]) gasBottle(k, s * 0.17, 0.50, nose + 0.22, 0.135, 0.40, s > 0 ? 0xc9541f : 0xb9c0c4); k.paint(0x1b1d20, 0.6); k.tube([[0.17, 0.92, nose + 0.22], [0.05, 0.98, nose + 0.20], [-0.03, 0.92, nose + 0.12], [0, 0.75, nose + 0.05], [0, 0.62, nose - 0.02]], 0.0055, 7); k.paint(0x6a7278, 0.4, 0.6).rod([0, 0.80, L / 2 - 0.16], [0, 0.10, L / 2 - 0.16], 0.024, 0.024, 10); wheelSmall(k, 0, 0.10, L / 2 - 0.16, 0.10, 0.06); k.tube([[0, 0.80, L / 2 - 0.16], [0.10, 0.83, L / 2 - 0.16]], 0.007, 7);
      }
      { // where people live out of the door
        const s = door, q = (n) => noise((opt.name | 0) * 7.3 + n), wz = dm + 0.78 + q(1) * 0.2, wx = s * (W / 2 + 0.17); k.use("steps").small();
        k.photo("cushion", { metres: 0.7, gain: 0.55, worn: true }).box(s * (W / 2 + 0.80), 0.010, dm, 0.42, 0.016, 0.66, { r: 0.005 });
        for (const [i, o] of [[0, 0], [1, 0.10], [2, 0.27], [3, 0.36]]) shoe(k, wx, wz + o, -s * PI / 2 + (q(i + 2) - 0.5) * 0.5, [0x7a4a2a, 0x7a4a2a, 0xd8d4c8, 0xd8d4c8][i], i > 1 ? 0.8 : 1);
        if (q(9) < 0.6) bag(k, s * (W / 2 + 0.30), 0, dm - 1.05, 0.21, 0.46, q(10) * 6); if (q(9) < 0.3) bag(k, s * (W / 2 + 0.36), 0, dm - 1.45, 0.17, 0.36, q(11) * 6);
        if (q(12) < 0.6) { k.paint(0xa8adb2, 0.3, 0.8); k.lathe(s * (W / 2 + 0.42), 0, wz + 0.62, [[0.095, 0], [0.105, 0.004], [0.085, 0.052], [0.080, 0.054], [0.072, 0.020], [0.0005, 0.018]], 20); k.paint(0x5a7f92, 0.04, 0.2).clean().lathe(s * (W / 2 + 0.42), 0, wz + 0.62, [[0.078, 0.038], [0.0005, 0.038]], 20); }
        k.small(false).use("body");
      }
      const back = -door, z = u(0.36) + 0.44, out = back * (W / 2); if (!c.retro && !c.silver) { k.small(); // on the far side: power lead, water can, waste bucket
        k.paint(0xd9641f, 0.55); const g = c.opt.name % 2 === 0, gz = u(0.16), gx = out + back * 0.62; k.tube([[out - back * 0.05, 0.86, z], [out + back * 0.05, 0.72, z], [out + back * 0.12, 0.10, z - 0.05], [out + back * 0.25, 0.018, z - 0.3], [out + back * 0.38, 0.016, mix(z, gz, 0.6)], [gx, 0.018, gz + 0.45], [gx, 0.10, gz + 0.26], [gx, 0.22, gz + 0.235]], 0.0062, 7);
        if (g) { k.paint(0xb4281f, 0.42).box(gx, 0.27, gz, 0.30, 0.36, 0.46, { r: 0.05 }); k.paint(0x1b1d20, 0.6).box(gx, 0.27, gz, 0.305, 0.14, 0.34, { r: 0.02 }); k.box(gx, 0.07, gz, 0.26, 0.06, 0.40); k.tube([[gx, 0.44, gz - 0.14], [gx, 0.50, gz - 0.12], [gx, 0.50, gz + 0.12], [gx, 0.44, gz + 0.14]], 0.013, 8); inset(k, ...sideFace(back, gx + back * 0.150, 0.20, 0.34, gz - 0.10, gz + 0.10), "vent", { r: 0.01, out: 0.006 }); } else { k.paint(0x24272b, 0.5).box(gx, 0.14, gz + 0.2, 0.22, 0.26, 0.16, { r: 0.02 }); }
        k.paint(0x7f9cab, 0.4).lathe(out + back * 0.16, 0, u(0.36) - 0.5, [[0.10, 0.004], [0.115, 0.01], [0.140, 0.25], [0.146, 0.255], [0.140, 0.26], [0.132, 0.24], [0.112, 0.03], [0.0005, 0.028]], 22); k.paint(0x9aa1a7, 0.6); k.tube([[out - back * 0.2, 0.46, u(0.36) - 0.5], [out + back * 0.08, 0.42, u(0.36) - 0.5], [out + back * 0.15, 0.22, u(0.36) - 0.5]], 0.014, 9); k.small(false); }
    },
  };


  // ---------------------------------------------------------------- what camp-life.js moves about, one model per kind and in its order
  /** A long body skinned over ellipses: rows [y, z, half width, half height, lean]. */
  const gripped = (k, name) => k.paint(name, 0.5).clean();
  const THINGS = [
    [(k) => FOOD.disc(k, 0, 0, 0, 0.122)],
    [(k) => FOOD.bunBottom(k, 0, 0, 0, 0.055)],
    [0, 2.1, 4.2].map((t) => (k) => FOOD.bunTop(k, 0, 0, 0, 0.057, t)),
    [(k) => FOOD.long(k, "wurst", 0, -0.0195, 0, 0.0785, 0.0195, PI / 2, { bend: 0.007 }), (k) => FOOD.long(k, "wurst", 0, -0.0195, 0, 0.0785, 0.0195, -PI / 2, { bend: 0.010 })],
    [(k) => FOOD.skewer(k, 0, -0.017, 0, PI / 2)],
    [0, 1.9, 4.4].map((t) => (k) => FOOD.patty(k, 0.001 * t, -0.0105, 0, 0, 0.054, t)),
    [(k) => { FOOD.long(k, "corn", 0, -0.0235, 0, 0.078, 0.0235, PI / 2, { bend: 0, n: 12 }); k.paint(0xa9b56a, 0.7).clean().rod([0, 0, -0.072], [0, 0, -0.112], 0.008, 0.006, 8); }],
    [(k) => { k.round("egg", 0, 0, 0.055, { cut: true, in: 0.98 }); for (const flip of [true, false]) k.loft([0.0005, 0.35, 0.5, 0.7, 1].map((r, i) => at4(16, (q) => [Math.cos((q / 16) * TAU) * r * 0.055, [0.012, 0.0095, 0.003, 0.0015, -0.003][i] - (flip ? 0 : 0.003), Math.sin((q / 16) * TAU) * r * 0.055])), { closed: true, flip: !flip }); }],
    ["salad", "slaw", "salad", "beans"].map((name, i) => (k) => { FOOD.heap(k, name, 0.004, 0, 0.004, 0.040, 0.024, 0.45, i); if (name === "salad") FOOD.drape(k, "lettuce", -0.006, 0.010, -0.010, 0.040, 0.008, 12, 0.006, i); }),
    [(k) => { k.paint(0xffffff, 0.16, 0, { tint: 1 }).clean(); k.lathe(0, -0.0035, 0, [[0.030, 0], [0.036, 0.0015], [0.034, 0.005], [0.022, 0.0075], [0.010, 0.0068], [0.0005, 0.009]], 14); }],
    [0xb8281c, 0x1f5f9a, 0x2f7a52, 0xd9dde0, 0xd9a51a].map((hex) => (k) => FOOD.can(k, 0, 0, 0, hex)),
    [(k) => FOOD.tray(k, 0, 0, 0, 0.42, 0.29, () => {})],
    [(k) => { k.paint(0xf0efe9, 0.28).clean(); const R = (a, b, y) => outline4([-a, y, b], [a, y, b], [a, y, -b], [-a, y, -b], 0.03, 5); k.loft([R(0.186, 0.126, 0.0), R(0.192, 0.132, 0.004), R(0.199, 0.139, 0.027), R(0.203, 0.143, 0.029), R(0.203, 0.143, 0.026)], { closed: true }); k.loft([R(0.198, 0.138, 0.0285), R(0.188, 0.128, 0.008), R(0.18, 0.12, 0.0065)], { closed: true }); k.quad([-0.183, 0.0067, 0.123], [0.183, 0.0067, 0.123], [0.183, 0.0067, -0.123], [-0.183, 0.0067, -0.123]); k.paint(0x27466e, 0.3).clean(); const F = R(0.2015, 0.1415, 0.0292); k.tube([...F, F[0]], 0.0026, 5, { caps: false }); }],
    [(k) => { k.photo("wicker", { metres: 0.34 }).box(0, 0.007, 0, 0.42, 0.012, 0.28, { r: 0.004 }); const R = (a, b, y) => outline4([-a, y, b], [a, y, b], [a, y, -b], [-a, y, -b], 0.04, 5); k.photo("wicker", { map: (p) => [Math.abs(((p[0] - p[2]) * 3 + 40) % 2 - 1), 0.1 + p[1] * 3.2] }); k.loft([R(0.204, 0.134, 0.0), R(0.214, 0.144, 0.05)], { closed: true }); k.loft([R(0.208, 0.138, 0.052), R(0.198, 0.128, 0.006)], { closed: true }); const F = R(0.212, 0.142, 0.052); k.photo("wicker", { map: (p) => [Math.abs(((p[0] + p[2]) * 6 + 40) % 2 - 1), 0.5 + p[1]] }); k.tube([...F, F[0]], 0.0075, 7, { caps: false }); k.canvas({ hex: 0xf1ede2 }); k.loft(at4(7, (i) => at4(9, (j) => { const u = j / 8 * 2 - 1, v = i / 6 * 2 - 1, e = Math.max(Math.abs(u), Math.abs(v)) ** 5; return [u * 0.222, 0.014 + 0.045 * e + 0.004 * (noise(i * 5 + j) - 0.5), v * 0.152]; })), { flip: true }); }],
    [(k) => { const R = (a, b, y) => outline4([-a, y, b], [a, y, b], [a, y, -b], [-a, y, -b], 0.045, 5); k.paint(0x2461a0, 0.42).clean(); k.loft([R(0.195, 0.12, 0.0), R(0.205, 0.13, 0.008), R(0.228, 0.148, 0.238), R(0.232, 0.152, 0.242)], { closed: true }); k.paint(0xf0eee8, 0.4).clean(); k.loft([R(0.234, 0.154, 0.242), R(0.24, 0.16, 0.25), R(0.24, 0.16, 0.275), R(0.225, 0.145, 0.288), R(0.12, 0.08, 0.291), R(0.0005, 0.0005, 0.291)], { closed: true }); k.paint(0x3a3f46, 0.5).clean(); k.tube([[-0.236, 0.235, 0], [-0.248, 0.27, 0], [-0.2, 0.315, 0], [0.2, 0.315, 0], [0.248, 0.27, 0], [0.236, 0.235, 0]], 0.009, 8); }],
    [(k) => { for (const s of [-1, 1]) { k.steel(0xa4aab0); k.tube([0, 0.2, 0.55, 0.85, 1].map((t) => [s * (0.004 + 0.022 * Math.sin(t * 2.6)), 0, -0.035 + t * 0.355]), (t) => (t > 0.7 ? 0.0105 : 0.0075), 8, { squash: 0.35 }); k.lathe(s * 0.0125, 0, 0.342, [[0.0005, -0.0135], [0.012, -0.010], [0.0145, 0], [0.012, 0.010], [0.0005, 0.0135]], 10, { sx: 0.32 }); gripped(k, 0xa8261c).tube([[s * 0.016, 0, 0.0], [s * 0.025, 0, 0.05], [s * 0.028, 0, 0.12]], 0.0105, 8, { squash: 0.55 }); } k.steel(0xd2d6da, { worn: false }).rod([-0.008, 0, -0.036], [0.008, 0, -0.036], 0.008, 0.008, 10); }],
    [(k) => { gripped(k, 0x17191d).tube([[0, 0, -0.07], [0, 0.001, -0.03], [0, 0, 0.03], [0, 0, 0.10]], (t) => 0.0125 - 0.003 * Math.sin(t * PI), 10, { squash: 0.75 }); k.steel(0xd6dade, { metres: 0.4, worn: false }); k.tube([[0, 0, 0.09], [0, 0.002, 0.18], [0, -0.006, 0.265]], 0.0065, 8, { squash: 0.5 }); for (let q = 0; q < 5; q++) k.box(-0.036 + q * 0.018, -0.0065, 0.312, 0.0115, 0.0022, 0.094, { sharp: true }); k.box(0, -0.0065, 0.267, 0.0835, 0.0026, 0.014, { sharp: true }); k.box(0, -0.0065, 0.359, 0.0835, 0.0022, 0.012, { sharp: true }); }],
    [(k) => { gripped(k, 0x1b1d20).box(0, 0, 0, 0.018, 0.027, 0.112, { r: 0.006 }); k.paint(0xb9bec3, 0.35, 0.8).clean(); for (const z of [-0.035, 0, 0.035]) k.rod([-0.0098, 0, z], [0.0098, 0, z], 0.0035, 0.0035, 8); const B = [[0.056, 0.014, -0.022], [0.12, 0.014, -0.024], [0.18, 0.011, -0.020], [0.222, 0.002, -0.010], [0.236, -0.006, -0.007]]; k.steel(0xe2e6ea, { metres: 0.4, worn: false }); k.loft(B.map(([z, a, b]) => [[0.0017, a, z], [0.0003, b, z], [-0.0017, a, z], [0.0017, a, z]]), { flip: true }); }],
    [(k) => { k.wood(0xb08850, { worn: false }).tube([[0, 0, -0.02], [0, 0.001, 0.10], [0, 0, 0.22], [0, -0.003, 0.285]], (t) => 0.0065 + 0.0015 * Math.cos(t * 5), 9); k.loft([[0.0005, 0.010], [0.5, 0.0085], [1, 0.001], [0.96, -0.004], [0.6, -0.014], [0.0005, -0.018]].map(([r, y], i) => at4(14, (q) => [Math.cos((q / 14) * TAU) * r * 0.033, y - 0.004 - (i === 0 ? 0.012 : i === 1 ? 0.009 : 0), 0.318 + Math.sin((q / 14) * TAU) * r * 0.044])), { closed: true, flip: true }); }],
    [(k) => { k.paint(0xffffff, 0.34, 0, { tint: 1 }).clean(); k.lathe(0, -0.066, 0, [[0.024, 0], [0.0290, 0.003], [0.0300, 0.012], [0.0290, 0.05], [0.0300, 0.098], [0.0290, 0.112], [0.0210, 0.122], [0.0190, 0.124]], 16); k.paint(0xf2efe6, 0.42).clean(); k.lathe(0, -0.066, 0, [[0.0205, 0.121], [0.0212, 0.123], [0.0212, 0.134], [0.0170, 0.138], [0.0085, 0.150], [0.0042, 0.178], [0.0008, 0.179]], 14); }],
    [(k) => LIDS.barrel(k)], [(k) => LIDS.kettle(k)], [(k) => LIDS.gas(k)],
    [(k) => { k.paint(0xffffff, 0.55, 0, { tint: 1 }).clean().dome(0, 0, 0, 0.1, { n: 18, m: 10 }); k.paint(0x1d1f23, 0.8).clean(); const ring = (f) => k.tube(at4(17, (i) => f((i / 16) * TAU)), 0.0028, 4, { caps: false }), r = 0.0996; ring((a) => [Math.cos(a) * r, Math.sin(a) * r, 0]); ring((a) => [0, Math.cos(a) * r, Math.sin(a) * r]); for (const s of [-1, 1]) ring((a) => { const x = s * (0.052 + 0.022 * Math.cos(2 * a)), q = Math.sqrt(r * r - x * x); return [x, Math.cos(a) * q, Math.sin(a) * q]; }); }],
    [(k) => { for (let q = 0; q < 14; q++) { k.paint(q % 4 ? 0xf5f3ec : 0xe6e2d7, 0.4).clean(); k.lathe(0.0022 * Math.sin(q * 2.1), q * 0.0062, 0.002 * Math.cos(q * 3.7), [[0.100, 0.0065], [0.120, 0.0145], [0.1205, 0.0165], [0.115, 0.0155]], 16); } k.paint(0xf5f3ec, 0.36).clean().lathe(0, 13 * 0.0062, 0, [[0.115, 0.0155], [0.09, 0.0065], [0.075, 0.0055], [0.0005, 0.0050]], 22); }],
    [(k) => { k.wood(0x9a6238, { worn: false, map: (a) => [Math.abs(Math.atan2(a[2], a[0]) / PI), 0.40 + a[1] * 1.6] }); k._board = false; k.lathe(0, 0, 0, [[0.070, 0], [0.080, 0.002], [0.112, 0.030], [0.134, 0.066], [0.141, 0.084], [0.137, 0.087], [0.129, 0.072]], 24); FOOD.heap(k, "salad", 0, 0.056, 0, 0.131, 0.052, 0.42, 1); }],
    [(k) => { FOOD.heap(k, "salad", 0, 0, 0, 0.046, 0.026, 0.7, 2); const C = [0xf0ece0, 0xc7392c, 0x5f9a3c]; for (let q = 0; q < 14; q++) { const a = q * 2.4, r = 0.017 * q ** 0.55; k.paint(C[q % 3], 0.45).clean().box(Math.cos(a) * r, 0.006 + 0.012 * noise(q), Math.sin(a) * r, 0.013, 0.008, 0.012, { ry: q, rz: noise(q) - 0.5, sharp: true }); } }],
    [
      (k) => { k.paint(0xb8241c, 0.2).clean().lathe(0, 0, 0, [[0.012, 0], [0.030, 0.010], [0.037, 0.030], [0.031, 0.049], [0.014, 0.058], [0.0005, 0.055]], 18); k.paint(0x4a6b2a, 0.8).clean(); for (let q = 0; q < 5; q++) { const a = q * 1.257; k.tri([Math.cos(a) * 0.004, 0.0585, Math.sin(a) * 0.004], [Math.cos(a + 0.5) * 0.004, 0.0585, Math.sin(a + 0.5) * 0.004], [Math.cos(a + 0.25) * 0.020, 0.0575, Math.sin(a + 0.25) * 0.020]); } k.rod([0, 0.055, 0], [0.003, 0.070, 0], 0.0028, 0.002, 6); },
      (k) => { k.paint(0xb9773a, 0.42).clean().lathe(0, 0, 0, [[0.006, 0], [0.026, 0.007], [0.037, 0.028], [0.032, 0.048], [0.014, 0.060], [0.005, 0.070], [0.0035, 0.082]], 18); k.paint(0xcab28a, 0.9).clean(); for (let q = 0; q < 6; q++) k.rod([Math.cos(q) * 0.004, 0.002, Math.sin(q) * 0.004], [Math.cos(q) * 0.011, -0.001, Math.sin(q) * 0.011], 0.0008, 0.0004, 5); },
      (k) => { k.paint(0x3a7d2c, 0.18).clean(); k.loft([[0.014, 0], [0.030, 0.004], [0.036, 0.022], [0.038, 0.048], [0.033, 0.066], [0.018, 0.074], [0.008, 0.067]].map(([r, y]) => at4(24, (q) => { const a = (q / 24) * TAU, e = 1 - 0.13 * Math.abs(Math.sin(a * 2)) ** 0.7; return [Math.cos(a) * r * e, y, Math.sin(a) * r * e]; })), { closed: true, flip: true }); k.paint(0x587a34, 0.7).clean().tube([[0, 0.064, 0], [0.002, 0.078, 0.001], [0.009, 0.088, 0.003]], 0.0045, 8); },
    ],
    [(k) => { for (let q = 0; q < 4; q++) k.wood(0x9a6b42).box(0, -0.009, -0.1275 + q * 0.085, 0.46, 0.018, 0.0815, { r: 0.004 }); k.paint(0x3f444a, 0.42, 0.5); for (const s of [-1, 1]) { k.tube([[s * 0.19, -0.026, -0.135], [s * 0.19, -0.42, 0.0], [s * 0.19, -1.22, 0.27]], 0.0105, 9, { caps: false }); k.tube([[s * 0.168, -0.026, 0.135], [s * 0.168, -0.42, 0.0], [s * 0.168, -1.22, -0.27]], 0.0105, 9, { caps: false }); k.rod([s * 0.160, -0.42, 0], [s * 0.198, -0.42, 0], 0.013, 0.013, 10); } for (const [z, y] of [[-0.135, -0.026], [0.135, -0.026]]) k.rod([-0.19, y, z], [0.19, y, z], 0.0095, 0.0095, 8); for (const s of [-1, 1]) k.rod([-0.18, -0.70, s * 0.095], [0.18, -0.70, s * 0.095], 0.008, 0.008, 8); }],
    [(k) => { k.paint(0x101114, 0.22).clean().box(0, 0, 0, 0.0735, 0.150, 0.0085, { r: 0.0035 }); k.paint(0x2a2d33, 0.35, 0.3).clean().box(-0.018, 0.050, -0.0052, 0.027, 0.030, 0.003, { sharp: true }); k.paint(0x05060a, 0.05).clean(); for (const [x, y] of [[-0.024, 0.057], [-0.012, 0.057], [-0.024, 0.044]]) k.rod([x, y, -0.0062], [x, y, -0.0078], 0.0045, 0.0045, 10); k.paint(0x6f97b8, 0.12, 0, { kind: K_GLOW, glow: 0.12 }).clean().quad([-0.033, -0.070, 0.0046], [0.033, -0.070, 0.0046], [0.033, 0.070, 0.0046], [-0.033, 0.070, 0.0046]); }],
    // the dog is one skin (camp-dog.js), drawn with its body; head, tail, legs and paws only bend it
    [drawDog], [() => {}], [() => {}], [() => {}], [() => {}],
    [(k) => { greasy(k).box(0, 0, -0.03, 0.70, 0.012, 0.42, { r: 0.004 }); for (const s of [-1, 1]) k.box(0, 0.008, -0.03 + s * 0.206, 0.70, 0.024, 0.010, { r: 0.003 }); for (const s of [-1, 1]) k.box(s * 0.346, 0.008, -0.03, 0.010, 0.024, 0.412, { r: 0.003 }); }],
    [() => {}],
    [(k) => { // the big umbrella for the rain: eight fields, every other one in the colour of the family
      const N = 8, R = 1.55, ring = (r, y, sag) => (j, m, s) => { const a = ((j + (s * 1) / m) / N) * TAU, q = 1 - sag * Math.sin((s / m) * PI); return [Math.cos(a) * r * q, y, Math.sin(a) * r * q]; };
      const rows = [ring(0.03, 2.70, 0), ring(0.45, 2.60, 0.02), ring(1.0, 2.42, 0.03), ring(R, 2.21, 0.05), ring(R + 0.01, 2.06, 0.05)];
      for (let j = 0; j < N; j++) { k.paint(j % 2 ? 0xe9e6dd : 0xffffff, 0.8, 0, { tint: j % 2 ? 0 : 1, kind: K_CLOTH }); k.loft(rows.map((f) => at4(4, (s) => f(j, 3, s)))); }
      k.paint(0x9ba0a4, 0.35, 0.7).tube([[0, 0.02, 0], [0, 2.72, 0]], 0.021, 7);
      for (let j = 0; j < N; j++) { const a = (j / N) * TAU, c = Math.cos(a), s = Math.sin(a); k.tube([[c * 0.03, 2.05, s * 0.03], [c * 0.78, 2.47, s * 0.78]], 0.006, 4); }
      k.paint(0x3a3e42, 0.7).box(0, 0.04, 0, 0.46, 0.08, 0.46, { r: 0.012 });
    }],
  ];
  function beastY(k, rows, n = 12) { k.loft(rows.map(([y, z, a, b]) => at4(n, (q) => { const t = (q / n) * TAU; return [Math.cos(t) * a, y, z + Math.sin(t) * b]; })), { closed: true, flip: false }); }

  /** Ropes with a slider and a bent peg, for tents of every shape. */
  const guys = (k, hx, hz, H) => { k.part("ropes", [0, 0.3, 0], [hx, 0.3, hz], { hang: true }).small(); for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) { const a = [x * hx * 0.7, H * 0.55, z * hz * 0.7], b = [x * (hx + 0.45), 0.02, z * (hz + 0.35)]; k.paint(0xe0861f, 0.7).tube([a, [mix(a[0], b[0], 0.5), mix(a[1], b[1], 0.5) - 0.012, mix(a[2], b[2], 0.5)], b], 0.0028, 4); k.paint(0x2a2e32, 0.6).box(mix(a[0], b[0], 0.72), mix(a[1], b[1], 0.72), mix(a[2], b[2], 0.72), 0.014, 0.045, 0.012, { sharp: true }); k.paint(0xaab0b5, 0.35, 0.8).tube([[b[0] - x * 0.05, 0.075, b[2] - z * 0.04], [b[0] - x * 0.012, 0.082, b[2] - z * 0.01], [b[0], 0.06, b[2]], [b[0] - x * 0.06, -0.12, b[2] - z * 0.04]], 0.0042, 5); } k.small(false); };
  function smallTent(k, w, h, d, variant, opt) {
    const hx = w / 2, hz = d / 2, H = clamp(h, 1.0, 1.7), cloth = (tint, hex = 0xffffff) => k.paint(hex, 0.8, 0, { tint, kind: K_CLOTH }), dark = () => { k.paint(0x15181b, 0.55, 0, { kind: K_CLOTH }); }; k.part("canopy", [0, H * 0.4, 0], [hx, H / 2, hz], { cloth: true });
    if (variant === 0 || (variant % 2 === 0 && variant !== 2)) { // dome on two crossed poles, a second skin over the top, the door rolled half up
      const n = 32, m = 10, S = (a, t, e = 1) => { const c = Math.pow(Math.max(0, Math.cos(t)), 0.75), C = Math.cos(a), N = Math.sin(a), sq = 1 / Math.max(Math.abs(C), Math.abs(N), 0.80), pole = 1 + 0.035 * Math.max(0, Math.cos(4 * a - PI)) ** 6 - 0.028 * Math.max(0, Math.cos(4 * a)) * Math.sin(2 * t); return [C * c * hx * mix(sq, 1, 0.4) * 0.92 * pole * e, Math.sin(t) * H * e - (t ? 0 : 0.12), N * c * hz * mix(sq, 1, 0.4) * 0.92 * pole * e]; };
      const at = (i) => (i / m) * PI * 0.5; cloth(1); k.loft(at4(m + 1, (i) => at4(n, (q) => S((q / n) * TAU, at(i)))), { closed: true, flip: true, loose: (i) => (i && i < m ? 0.3 : 0) }); cloth(2); k.loft([0.50, 0.505, 0.62, 0.75, 0.88, 1].map((t, i) => at4(n, (q) => S((q / n) * TAU, t * PI * 0.5, i ? 1.022 : 1.0))), { closed: true, flip: true, loose: (i) => (i && i < 5 ? 0.3 : 0) });
      const door = (e, tt) => { const a = PI / 2 + e * 0.40 * (1 - 0.35 * tt ** 2), p = S(a, 0.02 + tt * 0.92, 1.012); return p; }; dark(); k.loft(at4(8, (i) => at4(9, (j) => door((j / 8) * 2 - 1, i / 7 * 0.96))), { flip: false, loose: () => 0.15 }); k.loft(at4(8, (i) => at4(9, (j) => door((j / 8) * 2 - 1, i / 7 * 0.96))), { flip: true, loose: () => 0.15 });
      cloth(1); for (const flip of [false, true]) k.loft(at4(6, (i) => at4(5, (j) => { const p = door(-1 + 0.55 * (j / 4) * (1 - i / 7), i / 5 * 0.96); return [p[0], p[1], p[2] + 0.014 + 0.02 * Math.sin(j * 1.6 + i)]; })), { flip, loose: () => 0.3 }); k.paint(0xe9e6dd, 0.7, 0, { kind: K_CLOTH }); for (const e of [-1, 1]) k.tube(at4(7, (i) => door(e, i / 6 * 0.96)), 0.006, 5); k.tube(at4(7, (i) => door(-1 + i / 3, 0.96)), 0.006, 5);
      k.paint(0x3a4046, 0.5, 0.3, { kind: K_CLOTH }); for (const a of [PI / 4, 3 * PI / 4]) k.tube(at4(17, (i) => { const t = (i / 16) * PI, u = t > PI / 2; return S(u ? a + PI : a, u ? PI - t : t, 1.008); }), 0.0055, 5);
    } else if (variant === 2) { // tunnel on hoops
      const Lz = [-1, -0.93, -0.82, -0.64, -0.45, -0.22, 0, 0.22, 0.45, 0.66, 0.86], R0 = [[-1, 0.30], [-0.82, 0.78], [-0.45, 0.97], [0, 1], [0.45, 0.94], [0.86, 0.86]], R = (z) => { let q = 1; while (q < 5 && z > R0[q][0]) q++; const [a, b] = [R0[q - 1], R0[q]]; return mix(a[1], b[1], clamp((z - a[0]) / (b[0] - a[0]), 0, 1)); }, hoop = (z) => [-0.82, -0.45, 0, 0.45, 0.86].some((e) => Math.abs(e - z) < 0.01), a = 21, S = (z, t, e = 1) => { const r = R(z) * e * (hoop(z) || z === -1 ? 1 : 0.972); return [Math.cos(t) * hx * 0.94 * mix(1, r, 0.6), Math.sin(t) * H * 0.98 * r - (t > 0.01 && t < PI - 0.01 ? 0 : 0.1), z * hz]; };
      for (const [i0, i1, tint] of [[0, 2, 2], [2, 6, 1], [6, 8, 2], [8, 10, 1]]) for (const flip of [false, true]) { cloth(tint); k.loft(Lz.slice(i0, i1 + 1).map((z) => at4(a, (q) => S(z, (q / (a - 1)) * PI))), { flip, loose: (i, j) => (j % (a - 1) ? 0.25 : 0) }); }
      cloth(1); k.loft([[-1, 1], [-1.02, 0.5], [-1.02, 0.001]].map(([z, e]) => at4(a, (q) => { const p = S(-1, (q / (a - 1)) * PI); return [p[0] * e, p[1] * e, z * hz]; })), { flip: true }); dark(); for (const flip of [false, true]) k.loft([1, 0.5, 0.001].map((e) => at4(a, (q) => { const p = S(0.86, (q / (a - 1)) * PI, 0.985); return [p[0] * e, Math.max(-0.1, p[1] * e), 0.83 * hz]; })), { flip });
      k.paint(0x3a4046, 0.5, 0.3, { kind: K_CLOTH }); for (const z of [-0.82, -0.45, 0, 0.45, 0.86]) k.tube(at4(15, (q) => S(z, (q / 14) * PI, 1.006)), 0.0055, 5);
      cloth(1); for (const flip of [false, true]) k.loft(at4(4, (i) => at4(9, (j) => { const p = S(0.86, 0.22 + (j / 8) * (PI - 0.44), 1); return [p[0] * (1 - i * 0.03), p[1] - i * 0.02 - 0.04 * Math.sin(i * 2) * Math.sin(j / 8 * PI), 0.86 * hz + i * 0.10]; })), { flip, loose: (i) => i * 0.15 });
    } else if (variant === 3) { // bell tent: canvas in twelve gores round one pole, a wall below the eaves, the door tied open
      const n = 48, wall = H * 0.30, S = (a, r, y, sag = 0, e = 0) => { const q = r * (1 - sag * Math.abs(Math.sin(a * 6))) + e; return [Math.cos(a) * hx * q, y, Math.sin(a) * hz * q]; }, roofY = (t) => wall + (H - wall) * (t - 0.09 * Math.sin(PI * t)), turn = (f) => at4(n, (q) => f((q / n) * TAU));
      cloth(1); k.loft([turn((a) => S(a, 0.955, -0.1, 0.012)), turn((a) => S(a, 0.955, 0.04, 0.012)), turn((a) => S(a, 0.975, wall, 0.030))], { closed: true, flip: true, loose: (i) => (i === 1 ? 0.2 : 0) });
      cloth(0, 0xe6dcc2); k.loft([turn((a) => S(a, 0.985, wall - 0.075 + 0.02 * Math.abs(Math.sin(a * 12)), 0.030)), ...[0, 0.14, 0.30, 0.48, 0.66, 0.84, 0.98].map((t) => turn((a) => S(a, 1 - t, roofY(t), 0.045 * (1 - t))))], { closed: true, flip: true, loose: (i) => (i && i < 6 ? 0.3 : 0) });
      const gate = (e, t, o = 0) => { const r = t < 0.45 ? mix(0.965, 1.01, t / 0.45) : 1.01 - (t - 0.45) * 0.62, y = t < 0.45 ? mix(-0.02, wall, t / 0.45) : roofY((t - 0.45) * 0.62); return S(PI / 2 + e * 0.30 * (1 - 0.55 * t ** 3), r, y, 0, 0.020 + o); };
      dark(); for (const flip of [true, false]) k.loft(at4(9, (i) => at4(9, (j) => gate(j / 4 - 1, i / 8))), { flip, loose: () => 0.12 });
      for (const s of [-1, 1]) { cloth(0, 0xe6dcc2); for (const flip of [false, true]) k.loft(at4(9, (i) => at4(8, (j) => { const t = i / 8, tie = 0.35 + 0.65 * Math.abs(t - 0.42) / 0.58; return gate(s * (1 + 0.62 * (j / 7) * tie * (1 - 0.6 * t)), t * 0.985, 0.012 + 0.022 * Math.abs(Math.sin(j * 1.35 + 0.4)) * (1 - 0.5 * t)); })), { flip, loose: () => 0.25 }); k.paint(0x9a7a4a, 0.8, 0, { kind: K_CLOTH }).tube([gate(s * 1.02, 0.42, 0.04), gate(s * 1.13, 0.42, 0.052), gate(s * 1.24, 0.42, 0.04)], 0.007, 5); }
      cloth(0, 0xd2c39c); k.lathe(0, H * 0.985, 0, [[0.085, -0.055], [0.05, 0.0], [0.024, 0.02]], 16); k.part("pole", [0, H * 0.5, 0], [0.03, H / 2, 0.03], { off: 0.2, falls: true }); k.wood(0x8a6238).rod([0, -0.1, 0], [0, H + 0.12, 0], 0.020, 0.018, 10); k.paint(0xb23a2a, 0.5).lathe(0, H + 0.12, 0, [[0.018, 0], [0.026, 0.018], [0.018, 0.04], [0.0005, 0.045]], 12);
    } else { // ridge tent on two poles, open in front: groundsheet and sleeping bags inside
      const side = (s, t, z) => { const g = Math.sin((z * 0.5 + 0.5) * PI); return [s * (hx * (1 - t) * (1 - 0.13 * Math.sin(t * PI)) - (t < 0.02 ? 0.025 * Math.abs(Math.sin((z + 1) * PI * 1.5)) : 0)), t ? H * t - 0.05 * g * t * t : -0.08, z * hz]; };
      for (const s of [-1, 1]) for (const flip of [false, true]) { cloth(1); k.loft([0, 0.02, 0.2, 0.4, 0.6, 0.8, 0.97, 1].map((t) => at4(13, (q) => side(s, t, q / 6 - 1))), { flip, loose: (i, j) => (i > 1 && i < 6 && j % 12 ? 0.35 : 0) }); }
      for (const flip of [false, true]) { cloth(2); k.loft(at4(7, (i) => at4(7, (j) => { const t = i / 6, e = j / 3 - 1, p = side(1, t, -1); return [p[0] * e, p[1], p[2] + 0.05 * Math.sin(t * PI) * Math.cos(e * PI / 2)]; })), { flip }); }
      for (const s of [-1, 1]) for (const flip of [false, true]) { cloth(2); k.loft(at4(9, (i) => at4(6, (j) => { const t = i / 8, p = side(s, t, 1), tie = 0.10 + 0.55 * Math.abs(t - 0.38), w1 = (j / 5) * tie * (1 - t) * hx * 1.5; return [p[0] - s * Math.min(w1, Math.abs(p[0])), p[1], p[2] + 0.015 + 0.03 * Math.abs(Math.sin(j * 1.9 + 0.5)) * (1 - t)]; })), { flip, loose: () => 0.2 }); }
      k.paint(0x2d4a4a, 0.75, 0, { kind: K_CLOTH }).box(0, 0.012, 0, hx * 1.86, 0.02, hz * 1.94, { sharp: true }); for (const [x, hex] of [[-hx * 0.40, 0x7a2f2a], [hx * 0.36, 0x2f5470]]) { k.paint(hex, 0.75, 0, { kind: K_CLOTH }).box(x, 0.075, -0.05, hx * 0.58, 0.11, hz * 1.62, { r: 0.05 }); k.paint(0xe4dfd2, 0.8, 0, { kind: K_CLOTH }).box(x, 0.14, -hz * 0.70, hx * 0.44, 0.09, 0.24, { r: 0.04 }); }
      k.paint(0xb9bec2, 0.4, 0.6, { kind: K_CLOTH }); for (const z of [-1, 1]) k.rod([0, -0.1, z * (hz - 0.015)], [0, H + 0.07, z * (hz - 0.015)], 0.011, 0.011, 8);
    }
    guys(k, hx, hz, H);
  }
  /** Scooter for the paddock: pressed-steel body, leg shield, footboard, a saddle for two. */
  function moped(k) {
    k.part("moped", [0, 0.5, 0], [0.32, 0.5, 0.85], { main: true }); const r = 0.22, F = 0.62, B = -0.58, body = () => k.paint(0xffffff, 0.24, 0.05, { tint: 1 }), skin = (rows, n = 16, sq = 2.6) => k.loft(rows.map(([z, y, a, b]) => at4(n, (q) => { const t = (q / n) * TAU, c = Math.cos(t), e = Math.sin(t), p = 2 / sq; return [Math.sign(c) * Math.abs(c) ** p * a, y + Math.sign(e) * Math.abs(e) ** p * b, z]; })), { closed: true });
    k.at(0, 0, 0, 0, 0, 0.09); for (const z of [F, B]) { k.paint(0x17191b, 0.9); k.tube(at4(23, (i) => { const a = (i / 22) * TAU; return [0, r + Math.sin(a) * (r - 0.045), z + Math.cos(a) * (r - 0.045)]; }), 0.045, 8, { caps: false }); for (const s of [-1, 1]) inset(k, ...(s > 0 ? [[0.022, r - 0.13, z + 0.13], [0.022, r - 0.13, z - 0.13], [0.022, r + 0.13, z - 0.13], [0.022, r + 0.13, z + 0.13]] : [[-0.022, r - 0.13, z - 0.13], [-0.022, r - 0.13, z + 0.13], [-0.022, r + 0.13, z + 0.13], [-0.022, r + 0.13, z - 0.13]]), "steelWheel", { r: 0.128, out: 0.012, metal: 0.4 }); }
    body(); skin([[-0.90, 0.56, 0.02, 0.03], [-0.88, 0.56, 0.085, 0.09], [-0.78, 0.53, 0.145, 0.15], [-0.58, 0.52, 0.175, 0.17], [-0.34, 0.52, 0.165, 0.17], [-0.14, 0.50, 0.135, 0.17], [-0.06, 0.48, 0.10, 0.16], [-0.05, 0.47, 0.02, 0.05]]); skin([[-0.16, 0.265, 0.14, 0.03], [-0.10, 0.265, 0.165, 0.035], [0.22, 0.265, 0.175, 0.035], [0.32, 0.29, 0.17, 0.045], [0.36, 0.31, 0.10, 0.03]]);
    // leg shield, curved round the knees
    for (const f of [0, 1]) k.loft(at4(8, (i) => { const t = i / 7, y = mix(0.28, 0.90, t), z = mix(0.36, 0.49, t), w = 0.19 * (0.72 + 0.28 * Math.sin((0.15 + t * 0.8) * PI)); return at4(9, (j) => { const u = (j / 8) * 2 - 1; return [u * w, y, z - 0.055 * u * u + (f ? 0.018 : 0)]; }); }), { flip: !f }); body(); k.loft(at4(9, (i) => { const a = mix(-0.25, PI * 0.86, i / 8); return at4(7, (j) => { const t = (j / 6) * PI; return [Math.cos(t) * 0.075, r + Math.sin(a) * (r + 0.025 + Math.sin(t) * 0.022), F + Math.cos(a) * (r + 0.025 + Math.sin(t) * 0.022)]; }); }), { flip: true }); k.tube([[0, 0.62, 0.52], [0, 0.95, 0.44]], 0.045, 10);
    skin([[0.36, 1.0, 0.05, 0.03], [0.39, 1.0, 0.115, 0.055], [0.47, 0.985, 0.10, 0.075], [0.53, 0.97, 0.082, 0.078]], 14, 2.2); inset(k, [-0.07, 0.90, 0.532], [0.07, 0.90, 0.532], [0.07, 1.04, 0.532], [-0.07, 1.04, 0.532], "lampRound", { r: 0.069, out: 0.014, edge: 0xb9c0c6, kind: K_NIGHT, glow: 0.1 });
    k.paint(0x1b1713, 0.55); skin([[-0.82, 0.735, 0.03, 0.015], [-0.80, 0.735, 0.105, 0.035], [-0.55, 0.735, 0.135, 0.050], [-0.42, 0.720, 0.130, 0.045], [-0.24, 0.735, 0.115, 0.050], [-0.12, 0.730, 0.075, 0.035], [-0.10, 0.725, 0.02, 0.012]]); k.paint(0x17191b, 0.7).box(0, 0.303, 0.10, 0.27, 0.010, 0.36, { sharp: true });
    k.paint(0xb9c0c6, 0.22, 0.88); k.tube([[-0.31, 1.0, 0.36], [-0.12, 1.02, 0.42], [0.12, 1.02, 0.42], [0.31, 1.0, 0.36]], 0.011, 8); for (const s of [-1, 1]) { k.tube([[s * 0.20, 1.02, 0.41], [s * 0.27, 1.12, 0.40], [s * 0.33, 1.19, 0.38]], 0.0045, 5); k.tube([[s * 0.15, 0.40, -0.30], [s * 0.18, 0.42, -0.50], [s * 0.16, 0.44, -0.72]], 0.009, 7); k.paint(0x17191b, 0.75).rod([s * 0.21, 1.013, 0.392], [s * 0.325, 0.998, 0.356], 0.0175, 0.0165, 10); k.dome(s * 0.34, 1.215, 0.38, 0.055, { sz: 0.35 }); k.paint(0x8fa0ac, 0.04, 0.9).clean().at(s * 0.34, 1.215, 0.36, 0, -PI / 2).lathe(0, 0, 0, [[0.046, 0.0], [0.0005, 0.004]], 14); k.at(0, 0, 0, 0, 0, 0.09); k.paint(0xb9c0c6, 0.22, 0.88); }
    k.tube([[0.10, 0.20, -0.10], [0.15, 0.17, -0.35], [0.17, 0.20, -0.62], [0.175, 0.21, -0.82]], (t) => 0.018 + 0.022 * clamp(t * 3 - 0.8, 0, 1), 10); inset(k, [0.045, 0.555, -0.888], [-0.045, 0.555, -0.888], [-0.045, 0.625, -0.888], [0.045, 0.625, -0.888], "tailRound", { r: 0.034, out: 0.014, kind: K_NIGHT, glow: 0.15 }); k.paint(0xffffff, 0.6).box(0, 0.42, -0.86, 0.18, 0.12, 0.006, { sharp: true }); k.home(); k.steel(0x8d9499).tube([[-0.08, 0.24, -0.1], [-0.24, -0.01, -0.12], [-0.28, 0.0, -0.12]], 0.011, 7);
  }
  /** A line from the front post to the coach with the day's washing on it. Falls with the arm of the awning. */
  function awning(k, w, h, d, variant, opt) {
    base.VENUE_MODELS.awning.build(k, w, h, d, variant, opt); if ((opt.look | 0) % 5 === 3 || noise(w * 3 + (opt.seed | 0)) < 0.45) return;
    const s = (opt.seed | 0) % 2 ? 1 : -1, x = s * (w / 2 + 0.05), z0 = d / 2 - 0.05, z1 = -d / 2 + 0.12, line = (t) => [x, 1.93 - 0.10 * Math.sin(t * PI), mix(z0, z1, t)]; k.use(s > 0 ? "armR" : "armL").small(); if (k.row < 0) { k.use("body"); return; }
    k.paint(0xe9e6dd, 0.8).tube(at4(9, (i) => line(i / 8)), 0.003, 5);
    const W = [["towelBlue", 0.52, 0.80], ["shirtRed", 0.52, 0.56], ["dress", 0.42, 0.52], ["towelOrange", 0.50, 0.68], ["shirtBand", 0.52, 0.54], ["jeans", 0.38, 0.66], ["socks", 0.22, 0.30], ["cloth", 0.45, 0.60]]; let t = 0.06, q = (opt.seed | 0) % 8;
    for (let n = 0; n < 5; n++, q += 3) { const [name, a, b] = W[q % 8], t1 = t + a / d; if (t1 > 0.95) break; const A = line(t), B = line(t1), m = 5, j = 4; k.photo(name, { kind: K_CLOTH, cut: true }); for (const flip of [false, true]) k.loft(at4(j + 1, (i) => at4(m + 1, (e) => { const u = e / m, f = i / j; return [mix(A[0], B[0], u) + s * 0.022 * Math.sin(u * 7 + n * 2) * f, mix(A[1], B[1], u) + 0.006 - f * b, mix(A[2], B[2], u)]; })), { flip, uv: (i, e) => [e / m, i / j], loose: (i) => 0.55 * i / j }); k.paint(0xc9a064, 0.8); for (const p of [A, B]) k.box(p[0], p[1] - 0.004, p[2] + (p === A ? -0.03 : 0.03), 0.014, 0.055, 0.010, { sharp: true }); t = t1 + 0.05; }
    k.small(false).use("body");
  }
  const build = { awning, small_tent: smallTent, moped, grill, prep_table: prep, serving_table: serving, cooler, table: picnic, telly, planter, firebowl, log, beanbags, camp_chair: chair, bin };
  return { Kit, build, FOOD, LIDS, THINGS };
}

/**
 * Detailed models for the objects of one place: { tag, w, h, d, variant, opt, seed, row, tints, plain } each, ready for joinModels.
 * A detailed model that lacks a part of the plain one, or has another, is left out: then the whole place stays plain (kept names it).
 */
const COARSE = new Set(["paddling_pool", "tyres", "pickup", "parked_car"]); // round enough as they are
export function detailer(base) {
  const M = campModels(base), cache = new Map();
  const model = (o) => {
    const opt = { ...o.opt, open: o.tag === "coach" && noise((o.seed % 811) + 0.5) < 0.55 }, key = [o.tag, o.w.toFixed(2), o.h.toFixed(2), o.d.toFixed(2), o.variant, JSON.stringify({ ...opt, seed: o.tag === "coach" ? 0 : (o.opt.seed | 0) % 6 })].join("|");
    let t = cache.get(key); if (t) return t;
    const k = new M.Kit(); k.seed = 1 + (o.opt.seed | 0); k.coarse = COARSE.has(o.tag);
    (M.build[o.tag] || base.VENUE_MODELS[o.tag].build)(k, o.w, o.h, o.d, o.variant, opt); k.home(); t = k.done();
    const names = new Set(o.plain.map((p) => p.name));
    if (t.parts.some((p) => !names.has(p.name)) || o.plain.some((p) => !t.parts.some((q) => q.name === p.name))) throw new Error(`${o.tag}: other parts`);
    cache.set(key, t); return t;
  };
  return { model, ...M };
}

const RAW = { wurst: "wurstRaw", kebab: "kebabRaw", done: "raw", corn: "cornRaw", egg: "egg" }; // cooked picture -> raw picture
/**
 * Everything camp-life.js moves, in one set of arrays: counts[kind] copies of each kind. Q holds two places on the sheet, cooked and raw.
 * L: roughness, metal, what the shader does (16 = one of these), and whose colour counts: 0 its own, 128 the one it is given, 255 how done it is.
 */
export function joinThings(base, counts) {
  const M = campModels(base), use = [], raws = Object.entries(RAW).map(([a, b]) => [CELLS[a], CELLS[b]]); let nv = 0, ni = 0, slot = 0;
  const first = []; counts.forEach((count, kind) => {
    first[kind] = slot;
    const made = M.THINGS[kind].map((f) => { const k = new M.Kit(); k.seed = 3 + kind; f(k); return k.done(); });
    for (let c = 0; c < count; c++) { const t = made[c % made.length], idx = t.big.concat(t.small); use.push([t, idx, slot++, M.THINGS[kind][0] === drawDog]); nv += t.n; ni += idx.length; }
  });
  const P = new Float32Array(nv * 3), N = new Int8Array(nv * 4), C = new Uint8Array(nv * 4), Q = new Uint16Array(nv * 4), L = new Uint8Array(nv * 4), S = new Uint16Array(nv), I = new Uint32Array(ni), byte = (v) => Math.round(255 * clamp(v, 0, 1));
  let v = 0, w = 0;
  for (const [t, idx, at, dog] of use) {
    for (const i of idx) I[w++] = v + i;
    for (let i = 0; i < t.n; i++, v++) {
      const code = t.s[i * 4 + 3], u = t.u[i * 2], y = t.u[i * 2 + 1]; let ru = u, rv = y, food = 0;
      if (code & PHOTO) for (const [d, r] of raws) { const a = u * SHEET - d[0], b = y * SHEET - d[1]; if (a >= 0 && b >= 0 && a <= d[2] && b <= d[3]) { ru = (r[0] + (a / d[2]) * r[2]) / SHEET; rv = (r[1] + (b / d[3]) * r[3]) / SHEET; food = 1; break; } }
      for (let q = 0; q < 3; q++) { P[v * 3 + q] = t.p[i * 3 + q]; N[v * 4 + q] = Math.round(clamp(t.nrm[i * 3 + q], -1, 1) * 127); C[v * 4 + q] = Math.round(255 * Math.sqrt(clamp(t.c[i * 3 + q], 0, 1))); }
      C[v * 4 + 3] = 255; Q[v * 4] = Math.round(clamp(u, 0, 1) * 65535); Q[v * 4 + 1] = Math.round(clamp(y, 0, 1) * 65535); Q[v * 4 + 2] = Math.round(clamp(ru, 0, 1) * 65535); Q[v * 4 + 3] = Math.round(clamp(rv, 0, 1) * 65535);
      L[v * 4] = byte(t.s[i * 4]); L[v * 4 + 1] = byte(t.s[i * 4 + 1]); L[v * 4 + 2] = (code >> 3) & 3 | 16; L[v * 4 + 3] = food ? 255 : t.t[i] ? 128 : 0; S[v] = at;
      if (dog) { // hangs on two joints: aSlot is the first, two of the places on the sheet hold the second and its share
        const [a, b, share] = dogBones([t.p[i * 3], t.p[i * 3 + 1], t.p[i * 3 + 2]]), joint = (n) => (n < 11 ? at + n : first[36] + n - 11);
        S[v] = joint(a); Q[v * 4 + 2] = joint(b); Q[v * 4 + 3] = Math.round(share * 65535); L[v * 4 + 2] |= 32;
      }
    }
  }
  return { P, N, C, Q, L, S, I };
}
