// What is printed on the suits of the crews: one picture for all teams, as coverage only. Its colour comes from the team.
import { TEAM_LIVERIES, LETTERING, NUMERALS, letteringWidth, traceGlyph } from "./liveries.js";

// Every team has a cell of 512 x 256: its name, below it a partner, below that the digits 0 to 9.
export const CELL = Object.freeze({ W: 512, H: 256, NAME: 112, PARTNER: 56, DIGITS: 88 });
const SMALL = Object.freeze({ w: 1.25, r: 1.1, s: 0, t: 1.15 });

export function letter(c, text, style, x, y, wide, high) { // in the middle of x, y
  const units = letteringWidth(text, style) + 6 * style.s, k = Math.min(wide / units, high / (6 + style.w));
  c.save(); c.translate(x - (units * k) / 2 + (style.w * k) / 2, y + 3 * k); c.scale(k, k); c.lineWidth = style.w; c.lineJoin = "round"; c.beginPath();
  let at = 0; for (let i = 0; i < text.length; i++) { traceGlyph(c, text[i], at, style); at += letteringWidth(text.slice(i, i + 2), style) - (text[i + 1] ? letteringWidth(text[i + 1], style) : 0); }
  c.stroke(); c.restore();
}

export const teamCell = (livery) => Math.max(0, TEAM_LIVERIES.findIndex((t) => t.id === livery?.id));

export function paintSuits(size = 1024) {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  // This one-use mask is copied to the suit array. Rasterise the vector
  // paths once at the layer resolution, without reading back a large canvas.
  const c = canvas.getContext("2d", { willReadFrequently: true });
  if (!c) return null;
  c.fillStyle = "#000"; c.fillRect(0, 0, size, size); c.strokeStyle = "#fff";
  c.scale(size / (2 * CELL.W), size / (4 * CELL.H));
  TEAM_LIVERIES.forEach((t, i) => {
    const x = (i % 2) * CELL.W, y = (i >> 1) * CELL.H;
    letter(c, t.titleSponsor, LETTERING[t.id] ?? SMALL, x + CELL.W / 2, y + CELL.NAME / 2, CELL.W - 28, CELL.NAME - 30);
    letter(c, t.secondarySponsor, SMALL, x + CELL.W / 2, y + CELL.NAME + CELL.PARTNER / 2, CELL.W - 40, CELL.PARTNER - 18);
    for (let d = 0; d < 10; d++) letter(c, String(d), NUMERALS[t.id] ?? SMALL, x + (d + 0.5) * CELL.W / 10, y + CELL.H - CELL.DIGITS / 2, CELL.W / 10 - 9, CELL.DIGITS - 14);
  });
  return canvas;
}

const light = (hex) => { const f = (s) => ((hex >> s) & 255) / 255; return 0.2126 * f(16) ** 2.2 + 0.7152 * f(8) ** 2.2 + 0.0722 * f(0) ** 2.2; };
const contrast = (a, b) => { const x = light(a) + 0.05, y = light(b) + 0.05; return x > y ? x / y : y / x; };
/** The second colour of a suit: the one of the team that stands out most from the first. */
export function trimOf(livery) {
  if (!livery) return 0xf2f2f2; const own = livery.primaryHex; let best = livery.accentHex ?? 0xf2f2f2;
  for (const c of [livery.secondaryHex, livery.suitPipingHex]) if (c !== undefined && contrast(own, c) > contrast(own, best) * 1.25) best = c;
  return best;
}
