// Paint for the player's own car: a design, a set of colours and a finish, each chosen on its own, on the body of any team.
// Everything is drawn here with a pen that works in metres: from the side in [along, up], from above in [across, along],
// where "along" runs from -2.25 (tail) to 2.45 (nose tip). Names, crests and numbers are printed on top by liveries.js,
// in whichever of the car's colours reads best on what was painted below.

const BOTTOM = -0.25, TOP = 1.02, TAIL = -2.4, TIP = 2.6;
const chance = (i, j = 0) => { const s = Math.sin(i * 127.1 + j * 311.7) * 43758.5453; return s - Math.floor(s); };
const steps = (n, f) => Array.from({ length: n + 1 }, (_, i) => f(i / n));
const css = (hex) => `#${(hex >>> 0).toString(16).padStart(6, "0")}`;
export function mix(a, b, t) {
  const p = parseInt(a.slice(1), 16), q = parseInt(b.slice(1), 16), k = (s) => Math.round(((p >> s) & 255) * (1 - t) + ((q >> s) & 255) * t);
  return css((k(16) << 16) | (k(8) << 8) | k(0));
}

/** One area seen in both views: `path` gives corners [along, h], h = height on the side, and distance from the middle above. */
const area = (pen, side, path, colour, finish) => {
  if (side) pen.fill(path, colour, finish);
  else for (const s of [-1, 1]) pen.fill(path.map(([u, h]) => [h * s, u]), colour, finish);
};
const stroke = (pen, side, path, width, colour, finish) => {
  if (side) pen.line(path, width, colour, finish);
  else for (const s of [-1, 1]) pen.line(path.map(([u, h]) => [h * s, u]), width * 0.5, colour, finish);
};
/** The shoulder of the car, where the side view hands over to the view from above. */
const SHOULDER = [0.36, 0.58];
/** A band across the car between two places along it; it leans by `lean` and meets itself on the shoulder. */
const band = (pen, side, from, to, lean, colour, finish) => {
  const [lo, hi, at] = side ? [BOTTOM, TOP, SHOULDER[0]] : [0, 1.05, SHOULDER[1]], k = side ? -lean : lean, z = (u, h) => u + k * (h - at);
  area(pen, side, [[z(from, lo), lo], [z(to, lo), lo], [z(to, hi), hi], [z(from, hi), hi]], colour, finish);
};
/** Everything below a line that runs along the car: `line(u)` from the side, `above(u)` as distance from the middle. */
const below = (pen, side, line, above, colour, finish) => {
  if (side) pen.fill([...steps(60, (t) => { const u = TAIL + t * (TIP - TAIL); return [u, line(u)]; }), [TIP, BOTTOM], [TAIL, BOTTOM]], colour, finish);
  else area(pen, false, [...steps(60, (t) => { const u = TAIL + t * (TIP - TAIL); return [u, above(u)]; }), [TIP, 1.05], [TAIL, 1.05]], colour, finish);
};
const bump = (u, at, wide) => Math.exp(-(((u - at) / wide) ** 2));

export const DRAWINGS = {
  sweep(pen, side, c, t) { // three bands that rise from the nose over the pod to the tail
    const y = (u, k) => 0.11 - 0.055 * k + 0.30 * (1 / (1 + Math.exp((u + 0.72) * 5))), x = (u, k) => 0.70 - 0.075 * k - 0.42 * (1 / (1 + Math.exp((u + 0.80) * 4))) - 0.46 / (1 + Math.exp((1.05 - u) * 6));
    [[0, c.sec, 0.075], [1, c.acc, 0.050], [2, c.hi, 0.028]].forEach(([k, col, w]) => stroke(pen, side, steps(70, (q) => { const u = TAIL + q * (TIP - TAIL); return [u, side ? y(u, k * 1.35) : x(u, k)]; }), side ? w : w * 1.6, col, t.coat));
  },
  halves(pen, side, c, t) { // dark below, light above, parted by one long wave
    const line = (u) => 0.19 + 0.10 * Math.sin((u + 0.4) * 1.5), top = (u) => 0.56 - 0.12 * Math.sin((u + 0.4) * 1.5) - 0.42 / (1 + Math.exp((0.95 - u) * 6));
    below(pen, side, (u) => line(u) + 0.028, (u) => top(u) - 0.035, c.acc, t.coat);
    below(pen, side, line, top, c.sec, t.coat);
  },
  fade(pen, side, c, t) { // one colour runs into the next from nose to tail
    const n = 72;
    for (let i = 0; i < n; i++) { const a = i / n, u = TIP - a * (TIP - TAIL); band(pen, side, u, u - (TIP - TAIL) / n - 0.012, 0.45, a < 0.55 ? mix(c.pri, c.acc, a / 0.55) : mix(c.acc, c.sec, (a - 0.55) / 0.45), t.coat); }
  },
  camouflage(pen, side, c, t) { // the swirls of a car on secret test, which hide its shape
    const n = side ? 26 : 22;
    for (let i = 0; i < n; i++) for (const [k, col, w] of [[0, c.sec, 0.026], [0.5, i % 4 === 1 ? c.acc : c.hi, 0.012]]) {
      const h0 = (side ? BOTTOM : 0) + ((i + k) / n) * (side ? 1.27 : 1.05);
      stroke(pen, side, steps(110, (q) => { const u = TAIL + q * (TIP - TAIL); return [u, h0 + 0.050 * Math.sin(u * 5.1 + 3 * Math.sin(h0 * 6)) + 0.030 * Math.sin(u * 11.7 + h0 * 15)]; }), side ? w : w * 2, col, t.coat);
    }
  },
  neon(pen, side, c, t) { // bare carbon with glowing edges
    const carbon = [0.16, 0.40, 0.42, 0.85];
    area(pen, side, [[TAIL, side ? BOTTOM : 0], [TIP, side ? BOTTOM : 0], [TIP, side ? TOP : 1.05], [TAIL, side ? TOP : 1.05]], "#15171c", carbon);
    for (const [w, col] of [[0.030, mix("#15171c", c.acc, 0.35)], [0.013, c.acc]]) {
      stroke(pen, side, side ? [[2.6, 0.045], [1.45, 0.205], [0.62, 0.322], [-0.25, 0.268], [-0.80, 0.180], [-1.30, 0.110]] : [[2.6, 0.085], [1.30, 0.155], [0.70, 0.62], [-0.10, 0.655], [-0.70, 0.50], [-1.25, 0.17]], side ? w : w * 1.7, col, t.coat);
      stroke(pen, side, side ? [[-0.42, 0.500], [-0.80, 0.440], [-1.25, 0.395]] : [[-0.42, 0.20], [-0.85, 0.12], [-1.25, 0.055]], side ? w : w * 1.7, col, t.coat);
    }
    band(pen, side, -1.12, -1.17, 0.5, c.acc, t.coat);
  },
  hazard(pen, side, c, t) { // warning stripes at both ends
    for (let i = 0; i < 9; i++) band(pen, side, -0.90 - i * 0.17, -0.985 - i * 0.17, 0.75, c.sec, t.coat);
    band(pen, side, -0.80, -0.84, 0.75, c.sec, t.coat);
    for (let i = 0; i < 4; i++) band(pen, side, 1.62 + i * 0.17, 1.705 + i * 0.17, 0.75, c.sec, t.coat);
  },
  splatter(pen, side, c, t) { // paint thrown from the front that flies back along the car
    for (const [seed, col, many, start] of [[1, c.sec, 210, 1.9], [2, c.acc, 170, 1.4], [3, c.hi, 80, 0.6]]) {
      const drops = [];
      for (let i = 0; i < many; i++) {
        const u = start - 3.6 * chance(i, seed) ** 1.5, h = (side ? BOTTOM : 0) + chance(i, seed + 7) * (side ? 1.1 : 0.9), r = 0.004 + 0.034 * chance(i, seed + 3) ** 4;
        for (let k = 0; k < 5; k++) drops.push([u - k * r * 0.95, h, r * (1 - k * 0.19)]);
      }
      if (side) pen.discs(drops, col, t.coat); else for (const s of [-1, 1]) pen.discs(drops.map(([u, h, r]) => [h * s, u, r]), col, t.coat);
    }
  },
  sash(pen, side, c, t) { // one broad ribbon over the waist
    band(pen, side, -0.52, -1.06, 1.15, c.acc, t.coat);
    band(pen, side, -0.42, -0.475, 1.15, c.hi, t.coat);
    band(pen, side, -1.10, -1.155, 1.15, c.hi, t.coat);
    band(pen, side, 2.02, TIP + 0.4, 0.4, c.acc, t.coat);
    band(pen, side, 1.95, 1.985, 0.4, c.hi, t.coat);
  },
  chequer(pen, side, c, t) { // a flag that breaks up towards the front
    const q = 0.105, n = 17;
    for (let i = 0; i < n; i++) for (let j = 0; j < 13; j++) {
      if ((i + j) % 2) continue;
      const u = -1.40 + i * q, h = (side ? BOTTOM : 0) + j * q, small = Math.min(1, Math.max(0, 1.25 - i / 11 - 0.35 * chance(i, j)));
      if (small < 0.12) continue;
      const m = q * small / 2, [a, b] = [u + q / 2, h + q / 2];
      area(pen, side, [[a - m, b - m], [a + m, b - m], [a + m, b + m], [a - m, b + m]], c.sec, t.coat);
    }
    band(pen, side, -1.40, TAIL, 0, c.acc, t.coat);
  },
  pinstripe(pen, side, c, t) { // the classic: a broad stripe in the middle, fine lines beside it
    if (!side) pen.fill([[-0.075, TAIL], [0.075, TAIL], [0.075, TIP], [-0.075, TIP]], c.sec, t.coat);
    for (const d of [0, 0.026]) stroke(pen, side, side ? [[TIP, 0.02 + d], [1.40, 0.20 + d], [0.60, 0.300 + d], [0, 0.284 + d], [-0.62, 0.196 + d], [-1.30, 0.100 + d], [TAIL, 0.05 + d]] : [[TIP, 0.095 + d], [TAIL, 0.095 + d]], side ? 0.008 : 0.016, c.acc, t.coat);
    if (side) pen.fill([[-0.34, 0.80], [-0.34, 0.86], [-1.5, 0.80], [-1.5, 0.71]], c.sec, t.coat);
  },
  flames(pen, side, c, t) { // tongues of fire from the nose
    for (const [k, col] of [[0, c.acc], [1, mix(c.acc, c.hi, 0.5)], [2, c.hi]]) {
      const n = side ? 6 : 5, tall = side ? 1.27 : 1.05, h0 = side ? BOTTOM : 0, front = 0.95 + k * 0.52, path = [[TIP, h0]];
      for (let i = 0; i < n; i++) {
        const a = h0 + (i / n) * tall, w = tall / n, long = (1.15 + 0.85 * chance(i, 4)) * (1 - k * 0.12);
        path.push([front + 0.18, a], ...steps(9, (q) => [front - long * Math.sin(q * Math.PI / 2) ** 1.4, a + w * (0.12 + 0.46 * q + 0.08 * Math.sin(q * 6))]), ...steps(9, (q) => [front - long * Math.cos(q * Math.PI / 2) ** 1.4, a + w * (0.60 + 0.40 * q)]));
      }
      path.push([TIP, h0 + tall]);
      area(pen, side, path, col, t.coat);
    }
  },
  brush(pen, side, c, t) { // broad strokes with a dry brush
    for (const [seed, col, from, long, h0, tall] of [[1, c.sec, 0.55, 2.3, side ? 0.02 : 0.30, side ? 0.30 : 0.42], [2, c.acc, -0.25, 1.5, side ? 0.24 : 0.12, side ? 0.16 : 0.24], [3, c.sec, 2.5, 0.75, side ? -0.05 : 0, side ? 0.32 : 0.24]]) {
      const n = 46;
      for (let i = 0; i < n; i++) {
        const h = h0 + tall * (i + 0.5) / n, edge = Math.abs(i / n - 0.5) * 2, a = from + 0.10 * chance(i, seed) - 0.16 * edge, b = from - long * (0.72 + 0.34 * chance(i, seed + 5)) + 0.2 * edge;
        if (chance(i, seed + 9) < 0.10 + 0.15 * edge) continue;
        stroke(pen, side, steps(8, (q) => [a + (b - a) * q, h + (side ? 0.07 : -0.03) * Math.sin(q * 2.4)]), tall / n * (side ? 1.25 : 2.5), col, t.coat);
      }
    }
  },
  shards(pen, side, c, t) { // splinters that burst from the cockpit
    const from = side ? [0.15, 0.42] : [0.15, 0];
    for (let i = 0; i < 26; i++) {
      const a = (i + 0.7 * chance(i, 2)) / 26 * Math.PI * (side ? 2 : 1), w = 0.035 + 0.07 * chance(i, 5), near = 0.55 + 0.45 * chance(i, 8), far = 2.9, p = (r, q) => [from[0] + r * Math.cos(q), from[1] + r * 0.55 * Math.sin(q)];
      area(pen, side, [p(near, a), p(far, a - w), p(far, a + w)], [c.sec, c.acc, c.sec, mix(c.pri, c.sec, 0.5), c.hi][i % 5], t.coat);
    }
  },
  honeycomb(pen, side, c, t) { // cells that grow towards the tail
    const r = 0.052, dx = r * Math.sqrt(3), dy = r * 1.5;
    for (let j = 0; j < (side ? 17 : 14); j++) for (let i = 0; i < 32; i++) {
      const u = 0.55 - (i + (j % 2) / 2) * dx, h = (side ? BOTTOM : 0) + j * dy, size = Math.min(0.93, Math.max(0, (0.75 - u) / 1.9 - 0.25 * chance(i, j)));
      if (size < 0.10) continue;
      area(pen, side, steps(5, (q) => [u + r * size * Math.sin(q * 5 * Math.PI / 3), h + r * size * Math.cos(q * 5 * Math.PI / 3)]), chance(j, i) > 0.86 ? c.acc : c.sec, t.coat);
    }
  },
  layers(pen, side, c, t) { // hills behind hills
    const tones = [mix(c.pri, c.sec, 0.35), mix(c.pri, c.sec, 0.7), c.sec, c.acc];
    tones.forEach((col, k) => below(pen, side,
      (u) => 0.33 - 0.105 * k + 0.055 * Math.sin(u * 3.1 + k * 1.9) + 0.025 * Math.sin(u * 7.3 + k) + 0.16 * bump(u, -1.6, 0.7),
      (u) => 0.40 + 0.13 * k + 0.05 * Math.sin(u * 3.1 + k * 1.9) - 0.30 / (1 + Math.exp((1.0 - u) * 6)), col, t.coat));
  },
  blocks(pen, side, c, t) { // plain fields of colour with dark joints
    const cuts = [TIP, 1.72, 1.02, 0.52, -0.66, -1.18, TAIL], cols = [c.sec, c.hi, c.acc, c.pri, c.sec, c.acc];
    for (let i = 0; i < 6; i++) band(pen, side, cuts[i], cuts[i + 1], 0, cols[i], t.coat);
    if (side) pen.fill([[-0.36, 0.47], [-0.66, 0.47], [-0.66, 1.0], [-0.36, 1.0]], c.hi, t.coat);
    for (const u of cuts.slice(1, -1)) band(pen, side, u + 0.013, u - 0.013, 0, "#0c0e12", t.coat);
  },
};

/** What can be chosen. Ids are stored in players' settings: never change them. The first eight are the teams' own designs. */
export const PAINT_DESIGNS = Object.freeze([
  ["valenza", "Petals"], ["kronos", "Contour lines"], ["solara", "Sunrise"], ["marlin", "Breaking waves"], ["thornhill", "Leaf"], ["kurokawa", "Star dust"], ["nocturne", "Light beam"], ["hyperion", "Cut gem"],
  ["sweep", "Retro sweep"], ["halves", "Two halves"], ["fade", "Colour fade"], ["camouflage", "Test car"], ["neon", "Neon carbon"], ["hazard", "Warning stripes"], ["splatter", "Splatter"], ["sash", "Ribbon"],
  ["chequer", "Broken flag"], ["pinstripe", "Pinstripe"], ["flames", "Flames"], ["brush", "Dry brush"], ["shards", "Shards"], ["honeycomb", "Honeycomb"], ["layers", "Hills"], ["blocks", "Colour blocks"],
].map(([id, name]) => Object.freeze({ id, name })));

/** Colours: body, second, accent, light. */
export const PAINT_COLOURS = Object.freeze([
  ["ember", "Ember", 0xc4260e, 0x1b1113, 0xffa41b, 0xfff1d6], ["polar", "Polar", 0xf1f4f6, 0x12283f, 0x1fb3e6, 0xffffff], ["midnight", "Midnight gold", 0x101c3a, 0x070b18, 0xe3b04b, 0xfff4d8],
  ["lagoon", "Lagoon", 0x0fb5ae, 0x0b2440, 0xff5fa2, 0xf2fffd], ["papaya", "Papaya", 0xff7a12, 0x15181f, 0x35b6ff, 0xffffff], ["mint", "Mint and coal", 0x9fe8c8, 0x1d2529, 0xff5a4e, 0xf7fff9],
  ["acid", "Acid", 0xc8f000, 0x15171b, 0xff2d9b, 0xffffff], ["forest", "Forest and cream", 0x123f2c, 0x0a1d15, 0xe9d9ab, 0xfffaea], ["royal", "Royal", 0x1c3fd0, 0x0b1338, 0xffcf1f, 0xffffff],
  ["blossom", "Blossom", 0xf7b6cc, 0x54203f, 0xe5407d, 0xfff7fa], ["steel", "Steel", 0x9aa4ad, 0x20262c, 0xe2231a, 0xf7f9fa], ["violet", "Ultraviolet", 0x4a1fb8, 0x160a3a, 0x27e6d0, 0xf4efff],
  ["sand", "Desert sand", 0xd8b57a, 0x4b2c18, 0xc8452a, 0xfff3dc], ["ice", "Glacier", 0xaadcf2, 0x0f3a63, 0xff7043, 0xffffff], ["cherry", "Cherry cola", 0x5c0b1c, 0x1a0509, 0xf3e6d8, 0xffffff],
  ["taxi", "Signal yellow", 0xffc800, 0x16171a, 0xe1261c, 0xffffff], ["coal", "Coal and coral", 0x1f2329, 0x0d0f12, 0xff6f59, 0xf4f1ec], ["sky", "Retro sky", 0x7cc4ea, 0xf26a21, 0x14284b, 0xffffff],
  ["copper", "Copper", 0xa8552c, 0x231512, 0x5fd3c0, 0xfff0e4],
].map(([id, name, primaryHex, secondaryHex, accentHex, highlightHex]) => Object.freeze({ id, name, primaryHex, secondaryHex, accentHex, highlightHex })));

/** Finishes: how much metal, how rough, how much clear coat; flop is how far the colour turns at a flat angle. */
export const PAINT_FINISHES = Object.freeze([
  { id: "gloss", name: "Gloss", finish: "gloss", coat: [0.04, 0.15, 1.0], flop: 0.10 }, { id: "metallic", name: "Metallic", finish: "gloss_metallic", coat: [0.46, 0.17, 1.0], flop: 0.46 },
  { id: "pearl", name: "Pearl", finish: "gloss_metallic", coat: [0.30, 0.13, 1.0], flop: 0.85 }, { id: "satin", name: "Satin", finish: "satin", coat: [0.14, 0.40, 0.34], flop: 0.30 },
  { id: "matte", name: "Matte", finish: "satin", coat: [0.03, 0.62, 0.06], flop: 0.08 },
].map((f) => Object.freeze(f)));

const find = (list, id) => list.find((x) => x.id === id) ?? null;
/** What was chosen, with everything unknown put back to the team's own ("team"). */
export function cleanPaint(p) {
  return { design: find(PAINT_DESIGNS, p?.design)?.id ?? "team", colours: find(PAINT_COLOURS, p?.colours)?.id ?? "team", finish: find(PAINT_FINISHES, p?.finish)?.id ?? "team" };
}
const rgb = (hex) => [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255];

/** The team as it looks in the chosen paint: name, number, lettering and body stay, colours, design and finish change. */
export function paintTeam(team, choice) {
  const p = cleanPaint(choice);
  if (p.design === "team" && p.colours === "team" && p.finish === "team") return team;
  const col = find(PAINT_COLOURS, p.colours) ?? team, fin = find(PAINT_FINISHES, p.finish), own = p.design === "team" || p.design === team.id, out = { ...team };
  const { primaryHex, secondaryHex, accentHex, highlightHex } = col;
  Object.assign(out, { custom: true, paint: p, paintKey: [team.id, p.design, p.colours, p.finish].join("."), design: own ? team.id : p.design, primaryHex, secondaryHex, accentHex, highlightHex, inks: {} });
  if (p.colours !== "team") {
    const body = rgb(primaryHex), glow = rgb(accentHex);
    Object.assign(out, { tcamHex: accentHex, rimLipHex: accentHex, helmetHex: primaryHex, suitPipingHex: accentHex, flakeTint: body.map((v) => 0.55 + 0.45 * v), flopTint: body.map((v, i) => v * 0.18 + glow[i] * 0.10) });
  }
  if (fin) Object.assign(out, { finish: fin.finish, coat: fin.coat, flopStrength: fin.flop });
  if (!own || p.colours !== "team") out.wings = { rear: "sec", rearPlate: p.design === "neon" ? "sec" : "acc", front: "sec", frontPlate: "acc", mirror: "acc" };
  return Object.freeze(out);
}

/** Anything goes, but never the plain team paint and never the same again. */
export function randomPaint(last, random = Math.random) {
  const pick = (list, not) => { const l = list.filter((x) => x.id !== not); return l[Math.floor(random() * l.length)].id; };
  return { design: pick(PAINT_DESIGNS, last?.design), colours: pick(PAINT_COLOURS, last?.colours), finish: pick(PAINT_FINISHES, last?.finish) };
}
