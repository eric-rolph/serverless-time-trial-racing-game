// The inside of the garages: walls with tools, shelves and the name of the team, a floor with its marks, and the light of the lamps on all of it.
import * as THREE from "../vendor/three.module.js";
import { TEAM_LIVERIES, LETTERING, NUMERALS } from "./liveries.js";
import { letter, trimOf } from "./pit-suits.js";

const SHEET = 2048, DEPTH = 4.95, HIGH = 3.62, css = (hex) => "#" + (hex & 0xffffff).toString(16).padStart(6, "0");
const light = (hex) => ((hex >> 16) * 0.3 + ((hex >> 8) & 255) * 0.59 + (hex & 255) * 0.11) / 255;
const PLAIN = Object.freeze({ w: 1.25, r: 1.1, s: 0, t: 1.15 });

/** Light of the lamps on something in a garage, 0 to 1: the raft under the ceiling, and the strips under the roof outside. */
export function lampAt(x, y, z, nx, ny, nz, bay, half) {
  if (z > 0.12 && z < 5.5 && y < HIGH) { // inside
    let e = 0; const c = (Math.floor((x + half) / bay) + 0.5) * bay - half, px = c + Math.max(-1.6, Math.min(1.6, x - c)), pz = Math.max(1.2, Math.min(3.5, z)), dx = px - x, dy = 3.2 - y, dz = pz - z, d2 = dx * dx + dy * dy + dz * dz, d = Math.sqrt(d2) || 1;
    e = Math.max(0, (nx * dx + ny * dy + nz * dz) / d + 0.25) / (1 + 0.35 * d2);
    return Math.min(1, 1.9 * e + 0.10);
  }
  if (z > -4.6 && z <= 0.12 && y < 4.1) { const dy = 4.16 - y, dz = -1.15 - z, d = Math.hypot(dy, dz) || 1; return Math.min(0.7, 0.62 * Math.max(0, (ny * dy + nz * dz) / d + 0.18) / (1 + 0.42 * d)); }
  return 0;
}

/** Lets a material with colours per vertex glow by the light that is stored in `aLamp`. */
export function lampLit(mat) {
  const before = mat.onBeforeCompile, key = mat.customProgramCacheKey;
  mat.customProgramCacheKey = () => key.call(mat) + "|lamp";
  mat.onBeforeCompile = (s, r) => {
    before.call(mat, s, r);
    s.vertexShader = "attribute float aLamp;\nvarying float vLamp;\n" + s.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\nvLamp = aLamp;");
    s.fragmentShader = "varying float vLamp;\n" + s.fragmentShader.replace("#include <emissivemap_fragment>", "#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * vec3(0.95, 0.98, 1.0) * vLamp;");
  };
  return mat;
}

const noise = (seed) => () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0), seed / 4294967296);

function panels(g, w, h, seam, tone) { // painted sheets, brighter below the lamps
  g.fillStyle = tone; g.fillRect(0, 0, w, h);
  for (let x = 0; x < w; x += seam) { g.fillStyle = "rgba(10,14,20,0.55)"; g.fillRect(x, 0, 2, h); g.fillStyle = "rgba(255,255,255,0.14)"; g.fillRect(x + 2, 0, 1, h); }
  g.fillStyle = "rgba(12,16,22,0.5)"; g.fillRect(0, h * 0.585, w, 3); g.fillStyle = "rgba(255,255,255,0.12)"; g.fillRect(0, h * 0.585 + 3, w, 1);
}

/** What the lamps do to a wall: a bright upper middle, dark corners, a dark foot. */
function shade(g, w, h) {
  g.globalCompositeOperation = "multiply";
  const v = g.createLinearGradient(0, 0, 0, h); v.addColorStop(0, "#8a8f98"); v.addColorStop(0.13, "#ffffff"); v.addColorStop(0.45, "#d4d8de"); v.addColorStop(0.86, "#7c828c"); v.addColorStop(1, "#3a3f47"); g.fillStyle = v; g.fillRect(0, 0, w, h);
  const s = g.createLinearGradient(0, 0, w, 0); s.addColorStop(0, "#6d737c"); s.addColorStop(0.22, "#f2f4f6"); s.addColorStop(0.78, "#f2f4f6"); s.addColorStop(1, "#6d737c"); g.fillStyle = s; g.fillRect(0, 0, w, h);
  g.globalCompositeOperation = "source-over";
}

const steel = (g, y, h) => { const l = g.createLinearGradient(0, y, 0, y + h); l.addColorStop(0, "#e9edf1"); l.addColorStop(1, "#8f98a3"); return l; };

function spanner(g, x, y, l) { g.fillStyle = steel(g, y, l); g.fillRect(x - l * 0.045, y + l * 0.1, l * 0.09, l * 0.8); for (const [v, a] of [[y + l * 0.07, 1], [y + l * 0.93, -1]]) { g.beginPath(); g.arc(x, v, l * 0.10, 0, 7); g.fill(); g.fillStyle = "#20262e"; g.fillRect(x - l * 0.035, v - (a > 0 ? l * 0.11 : 0), l * 0.07, l * 0.11); g.fillStyle = steel(g, y, l); } }
function driver(g, x, y, l, c) { g.fillStyle = c; g.fillRect(x - l * 0.07, y, l * 0.14, l * 0.38); g.fillStyle = "rgba(255,255,255,0.3)"; g.fillRect(x - l * 0.04, y, l * 0.03, l * 0.38); g.fillStyle = steel(g, y + l * 0.38, l * 0.62); g.fillRect(x - l * 0.022, y + l * 0.38, l * 0.044, l * 0.62); }
function hammer(g, x, y, l) { g.fillStyle = "#8f5d34"; g.fillRect(x - l * 0.04, y + l * 0.1, l * 0.08, l * 0.9); g.fillStyle = steel(g, y, l * 0.2); g.fillRect(x - l * 0.22, y, l * 0.44, l * 0.17); }
function gun(g, x, y, l, c) { g.fillStyle = "#2a3038"; g.fillRect(x - l * 0.5, y, l * 0.8, l * 0.3); g.fillStyle = c; g.fillRect(x - l * 0.5, y + l * 0.08, l * 0.3, l * 0.14); g.fillStyle = "#171b21"; g.fillRect(x - l * 0.12, y + l * 0.3, l * 0.2, l * 0.45); g.fillStyle = "#c3cad2"; g.fillRect(x + l * 0.3, y + l * 0.07, l * 0.2, l * 0.16); }

function board(g, x, y, w, h, rnd, marks) { // tools in their places, each with its painted shadow
  g.fillStyle = "#0b0e12"; g.fillRect(x - 4, y - 4, w + 8, h + 9); g.fillStyle = "#39424d"; g.fillRect(x, y, w, h);
  g.fillStyle = "rgba(8,11,15,0.6)"; for (let v = y + 6; v < y + h - 2; v += 9) for (let u = x + 6; u < x + w - 2; u += 9) g.fillRect(u, v, 2, 2);
  let u = x + 16; const row = h * 0.46;
  while (u < x + w * 0.52) { const l = row * (0.95 - 0.55 * (u - x) / (w * 0.52)); if (rnd() > 0.08) spanner(g, u, y + 10, l); u += 9 + l * 0.16; }
  for (u = x + w * 0.57; u < x + w - 14; u += 17) driver(g, u, y + 10, row * (0.66 + 0.25 * rnd()), marks[(rnd() * marks.length) | 0]);
  for (let k = 0; k < 3; k++) hammer(g, x + 26 + k * 38, y + row + 16, h * 0.40);
  gun(g, x + w * 0.52, y + row + 20, h * 0.34, marks[0]); gun(g, x + w * 0.74, y + row + 20, h * 0.34, marks[0]);
  g.fillStyle = steel(g, y + h - 24, 16); for (u = x + w * 0.42; u < x + w - 12; u += 13) { g.beginPath(); g.arc(u, y + h - 13, 3.5 + 2.4 * (((u - x) % 57) / 57), 0, 7); g.fill(); }
}

function drawers(g, x, y, w, h, columns) { // steel cabinets with handles and a worktop
  const wide = w / columns; g.fillStyle = "rgba(0,0,0,0.55)"; g.fillRect(x - 8, y + h - 6, w + 16, 14);
  for (let c = 0; c < columns; c++) {
    const l = g.createLinearGradient(x + c * wide, 0, x + (c + 1) * wide, 0); l.addColorStop(0, "#39414c"); l.addColorStop(0.25, "#5a6470"); l.addColorStop(1, "#303843"); g.fillStyle = l; g.fillRect(x + c * wide, y, wide - 2, h);
    const n = c % 3 === 1 ? 1 : c % 2 ? 4 : 6; for (let k = 0; k < n; k++) { const v = y + 5 + k * (h - 8) / n, e = (h - 8) / n; g.fillStyle = "rgba(8,11,15,0.75)"; g.fillRect(x + c * wide + 4, v + e - 2, wide - 10, 2); g.fillStyle = "#b9c1ca"; if (n === 1) g.fillRect(x + (c + 1) * wide - 14, v + e * 0.35, 3, e * 0.22); else g.fillRect(x + c * wide + wide * 0.24, v + 4, wide * 0.5, 3); }
  }
  g.fillStyle = "#c9cfd6"; g.fillRect(x - 5, y - 8, w + 8, 8); g.fillStyle = "#7f8892"; g.fillRect(x - 5, y - 2, w + 8, 2);
}

function shelf(g, x, y, w, h, rnd, marks) { // boxes, bottles, folded cloths
  g.fillStyle = "#161b22"; g.fillRect(x, y, w, h); const rows = 3, e = h / rows;
  for (let r = 0; r < rows; r++) {
    for (let u = x + 5; u < x + w - 22;) { const wide = 14 + rnd() * 34, high = e * (0.42 + rnd() * 0.42), c = rnd(); g.fillStyle = c < 0.30 ? marks[(rnd() * marks.length) | 0] : c < 0.6 ? "#4a545f" : c < 0.8 ? "#b9bfc6" : "#8a6d4d"; if (u + wide > x + w - 4) break; g.fillRect(u, y + (r + 1) * e - 5 - high, wide, high); g.fillStyle = "rgba(255,255,255,0.18)"; g.fillRect(u, y + (r + 1) * e - 5 - high, wide, 2); g.fillStyle = "rgba(240,243,246,0.8)"; if (c < 0.6 && wide > 22) g.fillRect(u + 5, y + (r + 1) * e - 5 - high * 0.7, wide * 0.45, high * 0.26); u += wide + 3 + rnd() * 8; }
    g.fillStyle = "#aeb6bf"; g.fillRect(x, y + (r + 1) * e - 5, w, 5);
  }
  for (const u of [x - 3, x + w - 2]) { g.fillStyle = "#aeb6bf"; g.fillRect(u, y - 4, 5, h + 4); }
}

function sheet(width, height, draw) {
  const canvas = document.createElement("canvas"); canvas.width = width; canvas.height = height; draw(canvas.getContext("2d"), width, height);
  const map = new THREE.CanvasTexture(canvas); map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = 8; return map;
}

const at = (g, x, y, w, h, draw) => { g.save(); g.translate(x, y); g.beginPath(); g.rect(0, 0, w, h); g.clip(); draw(w, h); g.restore(); };

/** One picture for all garages: two rear walls, two side walls, and for every team its sign, its partners and its mat. */
function paint() {
  return sheet(SHEET, SHEET, (g) => {
    const tones = [["#e23a30", "#f0b428", "#3f8fd2"], ["#3f8fd2", "#e6e9ec", "#58b368"]];
    for (let k = 0; k < 2; k++) at(g, k * 1024, 0, 1024, 512, (w, h) => { // rear wall, 7.5 m wide: wide screens hang at 60..345 and 680..965, 100..196
      const rnd = noise(77 + k * 1931); panels(g, w, h, 128, k ? "#8d97a3" : "#9aa3ad");
      board(g, 52, 226, 306, 122, rnd, tones[k]); if (k) shelf(g, 668, 218, 304, 138, rnd, tones[k]); else { board(g, 668, 226, 180, 122, rnd, tones[1]); shelf(g, 866, 218, 112, 138, rnd, tones[k]); }
      drawers(g, 30, 388, 350, 118, 5); drawers(g, 646, 388, 352, 118, 5);
      g.fillStyle = "#11151b"; g.fillRect(438, 236, 148, 276); g.fillStyle = "#3b4450"; g.fillRect(446, 244, 132, 268); g.fillStyle = "#9fc4dc"; g.fillRect(462, 262, 100, 74); g.fillStyle = "rgba(255,255,255,0.35)"; g.beginPath(); g.moveTo(470, 336); g.lineTo(500, 262); g.lineTo(518, 262); g.lineTo(488, 336); g.fill(); g.fillStyle = "#cfd5dc"; g.fillRect(452, 384, 34, 5); // the door to the paddock
      g.fillStyle = "#1f8a4c"; g.fillRect(482, 214, 60, 17); g.fillStyle = "#e9f6ee"; g.font = "bold 13px Arial, sans-serif"; g.textAlign = "center"; g.fillText("EXIT", 512, 227);
      shade(g, w, h);
      g.fillStyle = "#e8f2fb"; for (const x of [70, 690]) g.fillRect(x, 74, 266, 6); // light above the screens
    });
    for (let k = 0; k < 2; k++) at(g, k * 1024, 512, 1024, 512, (w, h) => { // side wall, 4.95 m deep, 3.05 m high; the mouth is on the left
      const rnd = noise(4211 + k * 977); panels(g, w, h, 128, "#929ba6");
      if (k) { shelf(g, 560, 232, 400, 150, rnd, tones[0]); board(g, 150, 236, 330, 130, rnd, tones[0]); drawers(g, 130, 404, 470, 102, 6); } else {
        board(g, 470, 232, 470, 140, rnd, tones[1]); drawers(g, 440, 404, 540, 102, 7);
        g.fillStyle = "#eef1f4"; g.fillRect(150, 236, 236, 140); g.strokeStyle = "#5b6570"; g.lineWidth = 5; g.strokeRect(150, 236, 236, 140); // the plan of the race on a white board
        g.lineWidth = 2; for (let r = 0; r < 6; r++) { g.fillStyle = "#59636e"; g.fillRect(164, 254 + r * 19, 34 + rnd() * 12, 5); for (let c = 0; c < 6; c++) { g.fillStyle = [ "#d8342a", "#e2b21e", "#8a939d"][(rnd() * 3) | 0]; g.fillRect(212 + c * 26, 252 + r * 19, 20, 9); } }
        g.fillStyle = "#c22a22"; g.fillRect(60, 260, 44, 62); g.fillStyle = "#f4f6f8"; g.fillRect(74, 272, 16, 26); }
      g.strokeStyle = "#1b2027"; g.lineWidth = 7; g.beginPath(); g.moveTo(0, 212); g.lineTo(w, 212); g.stroke(); g.fillStyle = "#c9cfd6"; for (let x = 40; x < w; x += 160) g.fillRect(x, 206, 8, 14); // the duct for cables
      shade(g, w, h);
    });
    TEAM_LIVERIES.forEach((t, i) => at(g, (i % 4) * 512, 1024 + (i >> 2) * 512, 512, 512, () => {
      const own = [t.primaryHex, t.accentHex, t.secondaryHex].find((c) => light(c) > 0.12 && light(c) < 0.62) ?? t.primaryHex, trim = trimOf({ ...t, primaryHex: own }), ink = light(own) > 0.5 ? "#12161c" : "#f5f7f9", L = LETTERING[t.id] ?? PLAIN;
      g.fillStyle = css(own); g.fillRect(0, 0, 512, 256); g.fillStyle = css(trim); g.beginPath(); g.moveTo(0, 214); g.lineTo(512, 178); g.lineTo(512, 196); g.lineTo(0, 232); g.fill();
      g.strokeStyle = ink; letter(g, String(t.number), NUMERALS[t.id] ?? PLAIN, 256, 66, 190, 92); letter(g, t.titleSponsor, L, 256, 150, 440, 50); g.strokeStyle = "rgba(0,0,0,0.35)"; g.lineWidth = 6; g.strokeRect(0, 0, 512, 256);
      g.fillStyle = "#eef1f4"; g.fillRect(0, 256, 512, 96); g.strokeStyle = "#1a1f26"; letter(g, t.secondarySponsor, PLAIN, 128, 304, 210, 34); letter(g, t.wingSponsor, PLAIN, 384, 304, 210, 34); g.fillStyle = css(own); g.fillRect(0, 344, 512, 8); g.fillRect(254, 268, 4, 66);
      g.fillStyle = "#20252c"; g.fillRect(0, 352, 512, 160); g.fillStyle = css(own); g.fillRect(8, 360, 496, 5); g.fillRect(8, 499, 496, 5); g.strokeStyle = css(light(own) > 0.2 ? own : trim); letter(g, t.titleSponsor, L, 256, 432, 400, 66); g.strokeStyle = "rgba(210,216,222,0.10)"; g.lineWidth = 1; for (let y = 368; y < 498; y += 6) { g.beginPath(); g.moveTo(0, y); g.lineTo(512, y); g.stroke(); }
    }));
  });
}

const BARE = [1, 1, 1];
/** Walls, signs and mats of all open garages in one mesh, in the frame of the paddock (the mouth looks to -z). `bays` are { x, wide, team, tint }: tint colours the panels, not the signs. */
export function garageWalls(bays) {
  const pos = [], nrm = [], uv = [], col = [], S = 1 / SHEET;
  const quad = (o, a, b, n, x, y, w, h, c = BARE) => { // corner, along, up; the part of the picture it shows; its tint
    for (const [s, t] of [[0, 0], [1, 0], [1, 1], [0, 0], [1, 1], [0, 1]]) { pos.push(o[0] + a[0] * s + b[0] * t, o[1] + a[1] * s + b[1] * t, o[2] + a[2] * s + b[2] * t); nrm.push(...n); uv.push((x + w * s) * S, 1 - (y + h * (1 - t)) * S); col.push(...c); }
  };
  bays.forEach(({ x, wide, team, tint = BARE }, i) => {
    const k = i % 2, i0 = Math.max(0, team), cx = (i0 % 4) * 512, cy = 1024 + (i0 >> 2) * 512, e = 2, inner = Math.max(2.2, wide / 2 - 0.36) - 0.09;
    quad([x + inner, 0.03, 5.29], [-2 * inner, 0, 0], [0, HIGH, 0], [0, 0, -1], k * 1024 + e, e, 1024 - 2 * e, 512 - 2 * e, tint);
    quad([x + 1.10, 2.16, 5.275], [-2.2, 0, 0], [0, 1.1, 0], [0, 0, -1], cx, cy, 512, 256);
    // seen from inside, the wall on the +x side runs from the mouth to the right, the other one to the left
    quad([x + inner, 0.03, 0.24], [0, 0, DEPTH], [0, 3.05, 0], [-1, 0, 0], k * 1024 + e, 512 + e, 1024 - 2 * e, 512 - 2 * e, tint);
    quad([x - inner, 0.03, 0.24 + DEPTH], [0, 0, -DEPTH], [0, 3.05, 0], [1, 0, 0], (1 - k) * 1024 + 1024 - e, 512 + e, 2 * e - 1024, 512 - 2 * e, tint);
    quad([x + inner - 0.02, 2.30, 1.1], [0, 0, 3.0], [0, 0.5625, 0], [-1, 0, 0], cx, cy + 256, 512, 96); quad([x - inner + 0.02, 2.30, 4.1], [0, 0, -3.0], [0, 0.5625, 0], [1, 0, 0], cx, cy + 256, 512, 96);
    quad([x + 1.6, 0.046, 0.30], [-3.2, 0, 0], [0, 0, 1.0], [0, 1, 0], cx, cy + 352, 512, 160);
  });
  const geo = new THREE.BufferGeometry(); geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); geo.setAttribute("normal", new THREE.Float32BufferAttribute(nrm, 3)); geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2)); geo.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  const map = paint(); return { geo, map };
}

/** The floor of one garage, repeated along the building: joints, the light of the raft, tyre marks and tape for the car. The top of the picture is the rear wall. */
export function garageFloor(bays) {
  const map = sheet(512, 512, (g, W, H) => {
    g.translate(0, H); g.scale(1, -1); // the picture begins at the mouth
    const rnd = noise(9091), l = g.createLinearGradient(0, 0, 0, H); l.addColorStop(0, "#4a5058"); l.addColorStop(0.2, "#868d96"); l.addColorStop(0.6, "#a4abb3"); l.addColorStop(0.95, "#8a9199"); l.addColorStop(1, "#7a8189"); g.fillStyle = l; g.fillRect(0, 0, W, H);
    g.fillStyle = "rgba(40,46,54,0.35)"; for (let x = 0; x < W; x += 128) g.fillRect(x, 0, 2, H); for (let y = 64; y < H; y += 128) g.fillRect(0, y, W, 2);
    for (let k = 0; k < 70; k++) { g.fillStyle = `rgba(30,34,40,${0.03 + rnd() * 0.07})`; g.beginPath(); g.ellipse(rnd() * W, rnd() * H, 3 + rnd() * 22, 2 + rnd() * 9, rnd() * 3, 0, 7); g.fill(); }
    const m = W / 7.5, z = H / 5.8, cx = W / 2; // tape around the place of the car, and what its tyres leave
    g.fillStyle = "rgba(22,25,30,0.22)"; for (const s of [-1, 1]) for (let k = 0; k < 7; k++) g.fillRect(cx + s * 0.80 * m - 0.16 * m + (rnd() - 0.5) * 7, H * 0.18, (0.1 + 0.22 * rnd()) * m, H * 0.82);
    g.fillStyle = "#e8c22e"; for (const s of [-1, 1]) { g.fillRect(cx + s * 1.25 * m - 2, 1.0 * z, 4, 3.5 * z); g.fillRect(cx + s * 1.25 * m - (s > 0 ? 30 : 0), 1.0 * z, 30, 4); }
    const b = g.createRadialGradient(cx, H * 0.56, 10, cx, H * 0.56, W * 0.52); b.addColorStop(0, "rgba(255,255,255,0.42)"); b.addColorStop(0.45, "rgba(250,252,255,0.20)"); b.addColorStop(1, "rgba(255,255,255,0)"); g.fillStyle = b; g.fillRect(0, 0, W, H);
    for (const x of [0, W - 34]) { const d = g.createLinearGradient(x, 0, x + 34, 0); d.addColorStop(x ? 1 : 0, "rgba(10,13,17,0.65)"); d.addColorStop(x ? 0 : 1, "rgba(10,13,17,0)"); g.fillStyle = d; g.fillRect(x, 0, 34, H); }
    g.fillStyle = "#e6e9ec"; g.fillRect(0, H - 24, W, 3); g.fillStyle = "#c22a22"; g.fillRect(0, H - 21, W, 12); g.fillStyle = "#e6e9ec"; g.fillRect(0, H - 9, W, 3);
  });
  map.wrapS = THREE.RepeatWrapping; map.repeat.x = bays; return map;
}

/** Sixteen screens in one picture, four beside each other: eight views of the race, then one for every team with the number of its car. */
export const SCREEN = Object.freeze({ TIMES: 0, MAP: 1, TRACES: 2, TYRES: 3, RADAR: 4, SECTORS: 5, PLAN: 6, WIND: 7, TEAM: 8 });
export const screenAt = (n) => [(n % 4) / 4, (n % 4 + 1) / 4, 1 - ((n >> 2) + 1) / 4, 1 - (n >> 2) / 4]; // u0, u1, v0, v1

export function paintScreens() {
  const W = 512, H = 288, C = { bg: "#0a0f16", line: "#1d2836", dim: "#6f8193", text: "#dfe7ef", green: "#3ccf74", yellow: "#e3bd3a", violet: "#a765e8", cyan: "#4fb9dc", red: "#e14a3f" }, F = (s, b = 600) => `${b} ${s}px "Segoe UI", Roboto, Arial, sans-serif`;
  return sheet(W * 4, H * 4, (g) => {
    const cell = (n, title, draw) => at(g, (n % 4) * W, (n >> 2) * H, W, H, () => {
      g.fillStyle = "#05070a"; g.fillRect(0, 0, W, H); g.fillStyle = C.bg; g.fillRect(5, 5, W - 10, H - 10); g.fillStyle = "#121b27"; g.fillRect(5, 5, W - 10, 26); g.textBaseline = "middle"; g.textAlign = "left"; g.font = F(14, 700); g.fillStyle = C.text; g.fillText(title, 16, 19); g.textAlign = "right"; g.fillStyle = C.dim; g.fillText("LIVE", W - 16, 19); g.textAlign = "left"; draw();
    });
    const grid = (x, y, w, h, nx, ny) => { g.strokeStyle = C.line; g.lineWidth = 1; g.beginPath(); for (let k = 0; k <= nx; k++) { g.moveTo(x + (w * k) / nx, y); g.lineTo(x + (w * k) / nx, y + h); } for (let k = 0; k <= ny; k++) { g.moveTo(x, y + (h * k) / ny); g.lineTo(x + w, y + (h * k) / ny); } g.stroke(); };
    const curve = (x, y, w, h, colour, f, width = 1.6) => { g.save(); g.beginPath(); g.rect(x, y, w, h); g.clip(); g.strokeStyle = colour; g.lineWidth = width; g.beginPath(); for (let k = 0; k <= 160; k++) { const v = Math.max(0.03, Math.min(0.97, f(k / 160))); if (k) g.lineTo(x + (w * k) / 160, y + h * (1 - v)); else g.moveTo(x, y + h * (1 - v)); } g.stroke(); g.restore(); };
    const speed = (t) => 0.55 + 0.36 * Math.sin(t * 17 + 1.4 * Math.sin(t * 9)) * (0.6 + 0.4 * Math.sin(t * 5));
    cell(SCREEN.TIMES, "TIMES", () => TEAM_LIVERIES.forEach((t, r) => {
      const y = 48 + r * 29; if (r % 2) { g.fillStyle = "#0f1620"; g.fillRect(8, y - 14, W - 16, 29); } g.font = F(17, 700); g.fillStyle = C.dim; g.fillText(String(r + 1), 16, y); g.fillStyle = css(t.primaryHex); g.fillRect(42, y - 9, 5, 18); g.fillStyle = C.text; g.fillText(t.code, 56, y); g.font = F(16, 500); g.fillStyle = r ? C.text : C.violet; g.fillText(r ? "+" + (r * 0.74 + (r * r % 5) * 0.131).toFixed(3) : "1:18.412", 116, y);
      for (let k = 0; k < 18; k++) { const c = (k * 7 + r * 5) % 11; g.fillStyle = c < 1 ? C.violet : c < 5 ? C.green : C.yellow; g.fillRect(214 + k * 13, y - 6, 10, 12); } g.fillStyle = ["#e14a3f", "#e3bd3a", "#dfe7ef"][(r * 5) % 3]; g.beginPath(); g.arc(476, y, 7, 0, 7); g.lineWidth = 3; g.strokeStyle = g.fillStyle; g.stroke();
    }));
    cell(SCREEN.MAP, "TRACK", () => {
      const p = (t) => { const a = t * Math.PI * 2, r = 1 + 0.26 * Math.cos(2 * a + 0.6) + 0.15 * Math.sin(3 * a) + 0.07 * Math.cos(5 * a + 1); return [246 + 152 * r * Math.cos(a), 162 + 72 * r * Math.sin(a)]; };
      const run = (a, b, c, w) => { g.strokeStyle = c; g.lineWidth = w; g.beginPath(); for (let k = 0; k <= 90; k++) { const q = p(a + ((b - a) * k) / 90); if (k) g.lineTo(...q); else g.moveTo(...q); } g.stroke(); };
      g.lineJoin = g.lineCap = "round"; run(0, 1, "#1b2634", 13); run(0, 0.34, C.red, 3); run(0.34, 0.68, C.cyan, 3); run(0.68, 1, C.yellow, 3); TEAM_LIVERIES.forEach((t, i) => { const q = p((0.06 + i * 0.043 + (i > 4 ? 0.21 : 0)) % 1); g.fillStyle = "#0a0f16"; g.beginPath(); g.arc(q[0], q[1], 9, 0, 7); g.fill(); g.fillStyle = css(t.primaryHex); g.beginPath(); g.arc(q[0], q[1], 7, 0, 7); g.fill(); g.font = F(12, 700); g.fillStyle = C.text; g.fillText(t.code, q[0] + 12, q[1] - 7); });
    });
    cell(SCREEN.TRACES, "CAR", () => { // the shader lets a cursor run over it
      for (const [y, h, c, name, f] of [[40, 92, C.cyan, "SPEED", speed], [140, 40, C.green, "THROTTLE", (t) => (Math.sin(t * 17 + 1.4 * Math.sin(t * 9) + 0.7) > -0.15 ? 0.92 : 0.06)], [186, 40, C.red, "BRAKE", (t) => (Math.sin(t * 17 + 1.4 * Math.sin(t * 9) + 0.7) < -0.55 ? 0.85 : 0.05)], [232, 44, C.yellow, "STEERING", (t) => 0.5 + 0.38 * Math.sin(t * 23 + 2 * Math.sin(t * 6))]]) { grid(92, y, W - 108, h, 9, 2); g.font = F(12, 600); g.fillStyle = c; g.fillText(name, 14, y + 12); curve(92, y, W - 108, h, c, f); if (name === "SPEED") curve(92, y, W - 108, h, "rgba(223,231,239,0.45)", (t) => speed(t * 0.992 + 0.012) * 0.97, 1.2); }
    });
    cell(SCREEN.TYRES, "TYRES", () => { [[118, 44, "FL", 94], [262, 44, "FR", 97], [118, 164, "RL", 91], [262, 164, "RR", 93]].forEach(([x, y, n, t], i) => { for (let k = 0; k < 5; k++) { g.fillStyle = ["#3ccf74", "#8fd05a", "#e3bd3a", "#e08a3a", "#d9653a"][Math.min(4, Math.abs(k - (i % 2 ? 3 : 1)) < 1 ? 3 + (i % 2) : (k + i) % 3)]; g.fillRect(x + k * 14, y, 13, 104); } g.font = F(20, 700); g.fillStyle = C.text; g.textAlign = i % 2 ? "left" : "right"; g.fillText(`${t}°`, i % 2 ? x + 84 : x - 14, y + 44); g.font = F(13, 600); g.fillStyle = C.dim; g.fillText(n, i % 2 ? x + 84 : x - 14, y + 66); g.textAlign = "left"; }); g.font = F(13, 600); g.fillStyle = C.dim; g.fillText("WEAR", 400, 60); for (let k = 0; k < 4; k++) { g.fillStyle = C.line; g.fillRect(400, 76 + k * 24, 90, 12); g.fillStyle = k > 1 ? C.yellow : C.green; g.fillRect(400, 76 + k * 24, 66 - k * 9, 12); } });
    cell(SCREEN.RADAR, "WEATHER", () => { g.save(); g.beginPath(); g.arc(150, 160, 112, 0, 7); g.clip(); g.fillStyle = "#0e1a22"; g.fillRect(0, 0, W, H); const r = noise(313); for (let k = 0; k < 46; k++) { g.fillStyle = `rgba(${k % 5 ? "70,150,190" : "90,190,120"},${0.10 + r() * 0.15})`; g.beginPath(); g.ellipse(62 + r() * 130, 76 + r() * 90, 12 + r() * 30, 8 + r() * 18, r() * 3, 0, 7); g.fill(); } g.restore(); g.strokeStyle = C.line; g.lineWidth = 1.5; for (const q of [38, 75, 112]) { g.beginPath(); g.arc(150, 160, q, 0, 7); g.stroke(); } g.beginPath(); g.moveTo(38, 160); g.lineTo(262, 160); g.moveTo(150, 48); g.lineTo(150, 272); g.stroke(); [["AIR", "24°"], ["TRACK", "38°"], ["RAIN", "10 %"], ["HUMIDITY", "46 %"]].forEach(([a, b], k) => { g.font = F(14, 600); g.fillStyle = C.dim; g.fillText(a, 300, 66 + k * 54); g.font = F(27, 700); g.fillStyle = C.text; g.fillText(b, 400, 66 + k * 54); }); });
    cell(SCREEN.SECTORS, "LAP TIMES", () => { grid(46, 44, W - 66, 206, 8, 5); TEAM_LIVERIES.slice(0, 4).forEach((t, i) => { const r = noise(91 + i * 37), v = Array.from({ length: 24 }, () => r()); curve(46, 44, W - 66, 206, css(light(t.primaryHex) > 0.15 ? t.primaryHex : t.accentHex), (q) => { const k = q * 22, a = k | 0; return 0.28 + i * 0.13 + 0.16 * (v[a] + (v[a + 1] - v[a]) * (k - a)) - 0.12 * q; }, 2); }); g.font = F(12, 600); g.fillStyle = C.dim; ["1:22", "1:21", "1:20", "1:19", "1:18"].forEach((t, k) => g.fillText(t, 12, 52 + k * 46)); for (let k = 0; k < 5; k++) g.fillText(String(1 + k * 5), 48 + k * 106, 264); });
    cell(SCREEN.PLAN, "STOPS", () => TEAM_LIVERIES.forEach((t, r) => { const y = 48 + r * 29, a = 0.32 + ((r * 7) % 5) * 0.05; g.font = F(15, 700); g.fillStyle = C.text; g.fillText(t.code, 16, y); g.fillStyle = ["#c9453b", "#d0ae36"][r % 2]; g.fillRect(66, y - 8, 420 * a, 16); g.fillStyle = ["#d3d9df", "#c9453b"][(r * 3) % 2]; g.fillRect(69 + 420 * a, y - 8, 417 * (1 - a), 16); g.fillStyle = "rgba(5,7,10,0.55)"; g.fillRect(66 + 420 * 0.46, y - 8, 420 * 0.54, 16); g.fillStyle = C.text; g.fillRect(66 + 420 * 0.46, y - 12, 2, 24); }));
    cell(SCREEN.WIND, "FUEL", () => { g.font = F(54, 700); g.fillStyle = C.text; g.fillText("41.6", 24, 92); g.font = F(16, 600); g.fillStyle = C.dim; g.fillText("KG LEFT", 160, 100); g.fillText("+0.4 LAPS", 24, 136); grid(24, 160, 464, 106, 10, 4); for (let k = 0; k < 30; k++) { g.fillStyle = k < 17 ? C.cyan : "#1d2f3d"; const v = 96 - k * 2.9; g.fillRect(27 + k * 15.4, 264 - v, 11, v); } });
    TEAM_LIVERIES.forEach((t, i) => cell(SCREEN.TEAM + i, t.shortName.toUpperCase(), () => {
      const own = light(t.primaryHex) > 0.10 ? t.primaryHex : t.accentHex; g.fillStyle = css(own); g.fillRect(5, 31, 9, H - 36); g.font = F(104, 800); g.fillStyle = C.text; g.fillText(String(t.number), 34, 100); g.font = F(15, 600); g.fillStyle = C.dim; g.fillText("LAST", 210, 58); g.fillText("BEST", 210, 98); g.fillText("GAP", 210, 138); g.font = F(24, 700); g.fillStyle = C.text; g.fillText(`1:${19 + (i % 3)}.${String(104 + ((i * 377) % 880))}`, 282, 58); g.fillStyle = i % 3 ? C.green : C.violet; g.fillText(`1:${18 + (i % 3)}.${String(112 + ((i * 541) % 860))}`, 282, 98); g.fillStyle = C.text; g.fillText(`+${(0.4 + ((i * 7) % 9) * 0.83).toFixed(1)}`, 282, 138);
      grid(34, 172, W - 56, 94, 12, 3); curve(34, 172, W - 56, 94, css(own), (u) => speed(u + i * 0.09), 2);
    }));
  });
}

/** A tyre in its electric blanket, lying on its side: round shoulders, a hole in the middle, straps around it. The band with the colour of the team covers only the side towards `face` (radians). */
export function warmTyre(face = 0) {
  const P = [[0.150, 0.060], [0.175, 0.118], [0.235, 0.146], [0.300, 0.140], [0.338, 0.098], [0.350, 0.040]], line = [...P.map(([r, y]) => new THREE.Vector2(r, -y)), ...P.slice().reverse().map(([r, y]) => new THREE.Vector2(r, y))];
  const body = [new THREE.LatheGeometry(line, 20), new THREE.CircleGeometry(0.16, 14).rotateX(-Math.PI / 2).translate(0, 0.055, 0)];
  for (let k = 0; k < 4; k++) { const a = face + 0.75 + k * 1.571; body.push(new THREE.BoxGeometry(0.045, 0.19, 0.016).translate(0, 0, 0.349).rotateY(a), new THREE.BoxGeometry(0.045, 0.012, 0.12).translate(0, 0.143, 0.265).rotateY(a)); }
  const seams = [-0.052, 0.052].map((y) => new THREE.CylinderGeometry(0.3515, 0.3515, 0.007, 20, 1, true).translate(0, y, 0)); // where the quilt is stitched
  return { body, seams, band: new THREE.CylinderGeometry(0.3535, 0.3535, 0.062, 8, 1, true, face - 0.5, 1.0) };
}
