// The eight invented teams and the painter of their liveries.
//
// A livery is two pictures laid over the car in object space: one from above (x, z) and one
// with two strips from the sides (z, y), one strip per flank, so text is never mirrored.
// Shapes are drawn in metres. Every printed mark has one fixed place in LIVERY_ZONES that
// lies on a single panel, clear of the edge where the two pictures meet. All lettering is
// drawn from the stroke alphabet below, so it looks the same on every device.

import * as THREE from "../vendor/three.module.js";
import { FW_DROP, HUB_F, HUB_R } from "./car-size.js";
import { podPaintLine, teamZones } from "./car-shape.js";
import { DRAWINGS } from "./paint-designs.js";
import { LOW_PICTURES } from "./loader.js";
import { packLater } from "./texture-pack.js";

const team = (t) => Object.freeze({
  ...t,
  partners: Object.freeze(t.partners),
  coat: Object.freeze(t.coat),
  flakeTint: Object.freeze(t.flakeTint),
  flopTint: Object.freeze(t.flopTint),
});

/** Ids are stored in players' settings and results: never change them. */
export const TEAM_LIVERIES = Object.freeze([
  team({
    id: "valenza", name: "Rossavel Racing", shortName: "Rossavel", code: "ROS", number: 27,
    driver: "Lorenzo Conti", driverShort: "L. CONTI",
    titleSponsor: "ROSSAVEL", secondarySponsor: "BRENNMARK", wingSponsor: "GRIPSTONE",
    partners: ["TORQWELL", "FIZZWICK", "HALLOWAVE", "GRIPSTONE"],
    primaryHex: 0xb0160a, secondaryHex: 0x2a0d0c, accentHex: 0xf1e4d0, highlightHex: 0xfff6e8,
    tcamHex: 0xf1e4d0, rimLipHex: 0xf1e4d0, helmetHex: 0xb0160a, suitPipingHex: 0xb0160a,
    flakeTint: [1.0, 0.70, 0.58], flopTint: [0.30, 0.014, 0.006], flopStrength: 0.50,
    finish: "gloss_metallic", coat: [0.46, 0.18, 1.0],
    swatch: "linear-gradient(115deg, #b0160a 0%, #b0160a 58%, #2a0d0c 58%, #2a0d0c 64%, #f1e4d0 64%, #f1e4d0 100%)",
    tagline: "Racing red and bone with rose petals",
  }),
  team({
    id: "kronos", name: "Norvane Racing", shortName: "Norvane", code: "NOR", number: 11,
    driver: "Lukas Brenner", driverShort: "L. BRENNER",
    titleSponsor: "NORVANE", secondarySponsor: "BITHARROW", wingSponsor: "MILLERFEN",
    partners: ["AMPERLINE", "OLDERGATE", "TINTHOLM", "TORQWELL"],
    primaryHex: 0xe9edec, secondaryHex: 0x0e3f4c, accentHex: 0xff6250, highlightHex: 0xffffff,
    tcamHex: 0xff6250, rimLipHex: 0xff6250, helmetHex: 0xe9edec, suitPipingHex: 0x1c6275,
    flakeTint: [0.90, 0.96, 1.0], flopTint: [0.62, 0.70, 0.74], flopStrength: 0.20,
    finish: "gloss_pearl", coat: [0.13, 0.17, 1.0],
    swatch: "linear-gradient(115deg, #e9edec 0%, #e9edec 54%, #ff6250 54%, #ff6250 61%, #0e3f4c 61%, #0e3f4c 100%)",
    tagline: "Chalk and petrol with a mountain map",
  }),
  team({
    id: "solara", name: "Solmira Racing", shortName: "Solmira", code: "SOL", number: 4,
    driver: "Mateo Alvarez", driverShort: "M. ALVAREZ",
    titleSponsor: "SOLMIRA", secondarySponsor: "FIZZWICK", wingSponsor: "LUMENFOX",
    partners: ["OLDERGATE", "HALLOWAVE", "MILLERFEN", "BRENNMARK"],
    primaryHex: 0xf6b012, secondaryHex: 0x5a1442, accentHex: 0xfff0cf, highlightHex: 0xffffff,
    tcamHex: 0x5a1442, rimLipHex: 0xf6b012, helmetHex: 0xf6b012, suitPipingHex: 0xf6b012,
    flakeTint: [1.0, 0.84, 0.40], flopTint: [0.66, 0.30, 0.02], flopStrength: 0.34,
    finish: "gloss_metallic", coat: [0.24, 0.16, 1.0],
    swatch: "conic-gradient(from 200deg at 12% 100%, #f6b012 0 12%, #5a1442 0 15%, #f6b012 0 18%, #5a1442 0 21.5%, #f6b012 0 24%, #5a1442 0 28%, #f6b012 0 100%), linear-gradient(#f6b012, #f6b012)",
    tagline: "Saffron with plum sun rays",
  }),
  team({
    id: "marlin", name: "Tidemere Racing", shortName: "Tidemere", code: "TID", number: 14,
    driver: "Claire Moreau", driverShort: "C. MOREAU",
    titleSponsor: "TIDEMERE", secondarySponsor: "HALLOWAVE", wingSponsor: "TINTHOLM",
    partners: ["LUMENFOX", "TORQWELL", "BRENNMARK", "AMPERLINE"],
    primaryHex: 0x0b6470, secondaryHex: 0x062a33, accentHex: 0xc6f3df, highlightHex: 0xf4e3bf,
    tcamHex: 0xc6f3df, rimLipHex: 0xc6f3df, helmetHex: 0x0b6470, suitPipingHex: 0x139a9a,
    flakeTint: [0.56, 0.96, 0.92], flopTint: [0.02, 0.18, 0.24], flopStrength: 0.44,
    finish: "deep_metallic", coat: [0.34, 0.15, 1.0],
    swatch: "radial-gradient(circle at 78% 128%, #f4e3bf 0 34%, #c6f3df 34% 44%, #3aa7a2 44% 58%, #0b6470 58%), linear-gradient(#0b6470, #0b6470)",
    tagline: "Deep teal with breaking waves",
  }),
  team({
    id: "thornhill", name: "Fernlow Racing", shortName: "Fernlow", code: "FER", number: 18,
    driver: "Callum Fraser", driverShort: "C. FRASER",
    titleSponsor: "FERNLOW", secondarySponsor: "TINTHOLM", wingSponsor: "TORQWELL",
    partners: ["GRIPSTONE", "AMPERLINE", "OLDERGATE", "BITHARROW"],
    primaryHex: 0x3f7d2c, secondaryHex: 0x18301b, accentHex: 0xf2ead2, highlightHex: 0xa9cf63,
    tcamHex: 0xa9cf63, rimLipHex: 0xf2ead2, helmetHex: 0x3f7d2c, suitPipingHex: 0x57a03c,
    flakeTint: [0.78, 1.0, 0.52], flopTint: [0.06, 0.20, 0.05], flopStrength: 0.16,
    finish: "gloss_solid", coat: [0.06, 0.14, 1.0],
    swatch: "radial-gradient(ellipse 34% 90% at 70% 100%, #f2ead2 0 99%, transparent 100%), radial-gradient(ellipse 26% 80% at 100% 60%, #a9cf63 0 99%, transparent 100%), linear-gradient(#3f7d2c, #3f7d2c)",
    tagline: "Fern green with birch leaves",
  }),
  team({
    id: "kurokawa", name: "Amahoshi Racing", shortName: "Amahoshi", code: "AMA", number: 63,
    driver: "Kenji Sato", driverShort: "K. SATO",
    titleSponsor: "AMAHOSHI", secondarySponsor: "LUMENFOX", wingSponsor: "HALLOWAVE",
    partners: ["BITHARROW", "GRIPSTONE", "FIZZWICK", "MILLERFEN"],
    primaryHex: 0x1f36b4, secondaryHex: 0x0c1440, accentHex: 0xf3f5fb, highlightHex: 0xffc4d6,
    tcamHex: 0xffc4d6, rimLipHex: 0xf3f5fb, helmetHex: 0x1f36b4, suitPipingHex: 0x3f5cf0,
    flakeTint: [0.62, 0.72, 1.0], flopTint: [0.04, 0.05, 0.30], flopStrength: 0.44,
    finish: "deep_metallic", coat: [0.32, 0.15, 1.0],
    swatch: "radial-gradient(circle at 50% 50%, #f3f5fb 0 38%, transparent 41%) 50% 0 / 8px 8px, linear-gradient(100deg, #1f36b4 0 55%, #7f8fe0 78%, #f3f5fb 100%)",
    tagline: "Ultramarine fading into white stars",
  }),
  team({
    id: "nocturne", name: "Noxlight Racing", shortName: "Noxlight", code: "NOX", number: 77,
    driver: "Soren Lindqvist", driverShort: "S. LINDQVIST",
    titleSponsor: "NOXLIGHT", secondarySponsor: "AMPERLINE", wingSponsor: "BITHARROW",
    partners: ["MILLERFEN", "BRENNMARK", "GRIPSTONE", "LUMENFOX"],
    primaryHex: 0x24262d, secondaryHex: 0x131419, accentHex: 0xff2f7d, highlightHex: 0xf6f3f7,
    tcamHex: 0xff2f7d, rimLipHex: 0xff2f7d, helmetHex: 0x2c2f38, suitPipingHex: 0xff2f7d,
    flakeTint: [1.0, 0.62, 0.80], flopTint: [0.05, 0.05, 0.08], flopStrength: 0.12,
    finish: "satin", coat: [0.06, 0.60, 0.08], // matte
    swatch: "linear-gradient(170deg, #24262d 0 36%, #ff2f7d 37% 66%, #24262d 67% 72%, #ff2f7d 72% 77%, #24262d 77%)",
    tagline: "Charcoal with a magenta light beam",
  }),
  team({
    id: "hyperion", name: "Ametrine Racing", shortName: "Ametrine", code: "AME", number: 31,
    driver: "Marco Bellandi", driverShort: "M. BELLANDI",
    titleSponsor: "AMETRINE", secondarySponsor: "OLDERGATE", wingSponsor: "FIZZWICK",
    partners: ["HALLOWAVE", "LUMENFOX", "TORQWELL", "TINTHOLM"],
    primaryHex: 0x5b2a96, secondaryHex: 0x26103f, accentHex: 0xffb347, highlightHex: 0xf3e9ff,
    tcamHex: 0xffb347, rimLipHex: 0xffb347, helmetHex: 0x5b2a96, suitPipingHex: 0x8a4fd0,
    flakeTint: [0.86, 0.70, 1.0], flopTint: [0.16, 0.04, 0.26], flopStrength: 0.40,
    finish: "satin", coat: [0.26, 0.36, 0.42],
    swatch: "conic-gradient(from 30deg at 46% 54%, #7a44bd 0 14%, #5b2a96 0 30%, #ffb347 0 43%, #e08a2a 0 52%, #431a75 0 70%, #6a35a8 0 86%, #9566d6 0), linear-gradient(#5b2a96, #5b2a96)",
    tagline: "Violet and amber cut like a gem",
  }),
]);

export const DEFAULT_TEAM_ID = TEAM_LIVERIES[0].id;
const TEAM_BY_ID = new Map(TEAM_LIVERIES.map((t) => [t.id, t]));

/** Main colours the teams had in stored results and replays before they were renamed. */
const EARLIER_HEX = new Map([
  [0xb3122f, "valenza"], [0xed3b31, "valenza"], [0xb80d14, "valenza"], [0xa4060b, "valenza"], [0xeef2f8, "kronos"],
  [0xf26a10, "solara"], [0x4eb8e8, "marlin"], [0x09583e, "thornhill"], [0xf4f5f8, "kurokawa"],
  [0x0d1016, "nocturne"], [0xcfd6e0, "hyperion"],
]);

function resolveByText(text) {
  const low = text.trim().toLowerCase();
  if (TEAM_BY_ID.has(low)) return TEAM_BY_ID.get(low);
  for (const t of TEAM_LIVERIES) {
    if (low === t.code.toLowerCase() || low.includes(t.id) || low.includes(t.shortName.toLowerCase())) return t;
  }
  return null;
}

/** Resolve a team from an id or name, an object that carries one, or a stored main colour. */
export function resolveTeamLivery(input) {
  const first = TEAM_LIVERIES[0];
  if (!input) return first;
  if (typeof input === "string") return resolveByText(input) ?? first;
  if (typeof input === "number") return resolveTeamByHex(input);
  if (typeof input !== "object") return first;
  if (input.custom) return input; // the player's own paint (paint-designs.js)
  if (TEAM_BY_ID.has(input.teamId)) return TEAM_BY_ID.get(input.teamId);
  if (TEAM_BY_ID.has(input.id)) return TEAM_BY_ID.get(input.id);
  const named = typeof input.team === "string" ? resolveByText(input.team) : null;
  if (named) return named;
  return typeof input.colorHex === "number" ? resolveTeamByHex(input.colorHex) : first;
}

function resolveTeamByHex(hex) {
  if (EARLIER_HEX.has(hex)) return TEAM_BY_ID.get(EARLIER_HEX.get(hex));
  let best = TEAM_LIVERIES[0];
  let bestD = Infinity;
  for (const t of TEAM_LIVERIES) {
    const p = t.primaryHex;
    const d = (((hex >> 16) & 255) - ((p >> 16) & 255)) ** 2
      + (((hex >> 8) & 255) - ((p >> 8) & 255)) ** 2
      + ((hex & 255) - (p & 255)) ** 2;
    if (d < bestD) {
      bestD = d;
      best = t;
    }
  }
  return best;
}

/** The seven other teams, so that every car on the grid is a different one. */
export function getRivalTeamLiveries(playerTeamId = DEFAULT_TEAM_ID) {
  const pid = resolveTeamLivery(playerTeamId).id;
  return TEAM_LIVERIES.filter((t) => t.id !== pid);
}

// ---------------------------------------------------------------------------
// Pictures and where they lie on the car
// ---------------------------------------------------------------------------

const TOP_W = 1024;
const TOP_H = 2048;
const SIDE_W = 2048;
const SIDE_H = 1024;
const STRIP_H = SIDE_H / 2;
const Z_FRONT = 2.45, Z_REAR = -2.25, Y_TOP = 0.96, Y_BOTTOM = -0.18;
const LENGTH = Z_FRONT - Z_REAR, HEIGHT = Y_TOP - Y_BOTTOM;

/** Height at which the front endplates are read from the side map (the shader adds the same). */
export const PLATE_LIFT = 0.45;

/**
 * Fixed places of all printed marks, in metres of the car. Side: z and y of the middle, `tilt`
 * is how far the line falls per metre towards the rear. Top: x and z of the middle; marks with
 * `both` are repeated on the other half of the car.
 */
export const LIVERY_ZONES = Object.freeze({
  side: Object.freeze({
    title: { z: -0.075, y: 0.199, len: 1.00, cap: 0.124, tilt: 0.132 },
    number: { z: -0.62, y: 0.622, len: 0.36, cap: 0.150, tilt: 0 },
    driver: { z: 0.31, y: 0.388, len: 0.26, cap: 0.026, tilt: -0.03 },
    second: { z: -0.03, y: 0.405, len: 0.325, cap: 0.032, tilt: -0.03 },
    crest: { z: 0.910, y: 0.203, len: 0.13, cap: 0.130, tilt: 0 },
    nose: { z: 1.725, y: 0.112, len: 0.32, cap: 0.036, tilt: -0.155 }, // ahead of the arms
    // On the flank of the spine, under its falling crest. The odd last digits keep the place inside a pixel of the side
    // picture that the mark had on the old fin: there the widest sign clears the rim of its plate on both faces.
    fin: { z: -1.0045, y: 0.4662, len: 0.21, cap: 0.038, tilt: 0.17 },
    // Ahead of the inboard flap tip and above the outboard dive plane.
    frontPlate: { z: HUB_F + 0.765, y: 0.052 - FW_DROP + PLATE_LIFT, len: 0.19, cap: 0.028, tilt: -0.28 },
    // The fasteners at y 0.577 separate the partner from the number and safety mark.
    // Stay aft of the sloping carbon edge and below the cut at the top of the plate.
    rearNumber: { z: HUB_R - 0.390, y: 0.506, len: 0.204, cap: 0.115, tilt: 0 },
    rearPlate: { z: HUB_R - 0.501, y: 0.623, len: 0.380, cap: 0.046, tilt: 0 },
    safety: { z: HUB_R - 0.612, y: 0.506, len: 0.200, cap: 0.020, tilt: 0 },
  }),
  top: Object.freeze({
    noseCrest: { x: 0, z: 1.92, len: 0.13, cap: 0.13 },
    noseNumber: { x: 0, z: 1.615, len: 0.235, cap: 0.142 },
    noseText: { x: 0, z: 1.18, len: 0.30, cap: 0.034 },
    deck: { x: 0.52, z: 0.02, len: 0.62, cap: 0.075, both: true },
    frontWing: { x: 0.385, z: 2.112, len: 0.30, cap: 0.052, tilt: 0.260, both: true }, // on the lower flap alone
    rearWing: { x: 0, z: -1.99, len: 0.82, cap: 0.114 },
  }),
});

const hexCss = (hex) => `#${(hex >>> 0).toString(16).padStart(6, "0")}`;

function mixHex(a, b, t) {
  const ch = (s) => Math.round(((a >> s) & 255) * (1 - t) + ((b >> s) & 255) * t);
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
}

function makeCanvas(w, h, options) {
  if (typeof document === "undefined") return null;
  const cv = document.createElement("canvas");
  cv.width = w;
  cv.height = h;
  const ctx = cv.getContext("2d", options);
  return ctx ? { cv, ctx } : null;
}

/**
 * Finish pictures hold metalness, roughness and clear coat in RGB. Bare carbon is written as
 * missing alpha: a canvas loses the colour under low alpha, and carbon needs it least.
 */
const finishCss = ([metal, rough, coat, carbon = 0]) =>
  `rgba(${Math.round(metal * 255)},${Math.round(rough * 255)},${Math.round(coat * 255)},${(1 - 0.8 * carbon).toFixed(3)})`;

const PRINT = [0.04, 0.26, 0.62]; // printed film: no metal in it, so no flakes, and it mirrors less sky
const PRINT_SATIN = [0.04, 0.34, 0.45];
const CARBON = [0.16, 0.44, 0.24, 1];

// ---------------------------------------------------------------------------
// Stroke alphabet: centre lines on a grid 6 high, [x, y, rounding]
// ---------------------------------------------------------------------------

const R = 1;
const GLYPHS = {
  A: [4.7, [[0, 0], [2.35, 6], [4.7, 0]], [[0.95, 1.75], [3.75, 1.75]]],
  B: [4, [[0, 3.1], [3.7, 3.1, R], [3.7, 6, R], [0, 6], [0, 0], [4, 0, R], [4, 3.1, R], [3, 3.1]]],
  C: [4, [[4, 4.5], [4, 6, R], [0, 6, R], [0, 0, R], [4, 0, R], [4, 1.5]]],
  D: [4.1, [[0, 3], [0, 6], [4.1, 6, 1.6], [4.1, 0, 1.6], [0, 0], [0, 3.1]]],
  E: [3.5, [[3.6, 6], [0, 6], [0, 0], [3.6, 0]], [[0, 3.05], [3.2, 3.05]]],
  F: [3.4, [[3.6, 6], [0, 6], [0, -0.55]], [[0, 2.9], [3.1, 2.9]]],
  G: [4.1, [[4.1, 4.6], [4.1, 6, R], [0, 6, R], [0, 0, R], [4.1, 0, R], [4.1, 2.8], [2.1, 2.8]]],
  H: [4.1, [[0, 6.55], [0, -0.55]], [[4.1, 6.55], [4.1, -0.55]], [[0, 3], [4.1, 3]]],
  I: [0, [[0, 6.55], [0, -0.55]]],
  J: [3.4, [[3.4, 6.55], [3.4, 0, R], [0, 0, R], [0, 1.7]]],
  K: [4.1, [[0, 6.55], [0, -0.55]], [[4, 6.55], [0.3, 2.6]], [[1.5, 3.8], [4.3, -0.55]]],
  L: [3.4, [[0, 6.55], [0, 0], [3.6, 0]]],
  M: [5.2, [[0, -0.55], [0, 6], [2.6, 1.9], [5.2, 6], [5.2, -0.55]]],
  N: [4.3, [[0, -0.55], [0, 6], [4.3, 0], [4.3, 6.55]]],
  O: [4.2, [[2, 0], [4.2, 0, R], [4.2, 6, R], [0, 6, R], [0, 0, R], [2.1, 0]]],
  P: [4, [[0, -0.55], [0, 6], [4, 6, R], [4, 2.5, R], [0, 2.5]]],
  Q: [4.2, [[2, 0], [4.2, 0, R], [4.2, 6, R], [0, 6, R], [0, 0, R], [2.1, 0]], [[2.6, 2.0], [4.4, -2.1]]],
  R: [4.1, [[0, -0.55], [0, 6], [4, 6, R], [4, 2.6, R], [0, 2.6]], [[2, 2.6], [4.2, -0.55]]],
  S: [4, [[3.9, 4.8], [3.9, 6, R], [0, 6, R], [0, 3.1, R], [4, 3.1, R], [4, 0, R], [0, 0, R], [0, 1.2]]],
  T: [4.2, [[-0.3, 6], [4.5, 6]], [[2.1, 6], [2.1, -0.55]]],
  U: [4.1, [[0, 6.55], [0, 0, 1.3], [4.1, 0, 1.3], [4.1, 6.55]]],
  V: [4.6, [[-0.2, 6.55], [2.3, 0], [4.8, 6.55]]],
  W: [6.4, [[-0.15, 6.55], [1.5, 0], [3.2, 5.2], [4.9, 0], [6.55, 6.55]]],
  X: [4.3, [[-0.2, 6.55], [4.5, -0.55]], [[4.5, 6.55], [-0.2, -0.55]]],
  Y: [4.4, [[-0.2, 6.55], [2.2, 2.9], [4.6, 6.55]], [[2.2, 2.9], [2.2, -0.55]]],
  Z: [4, [[0, 6], [4, 6], [0, 0], [4.1, 0]]],
  0: [4, [[2, 0], [4, 0, R], [4, 6, R], [0, 6, R], [0, 0, R], [2.1, 0]]],
  1: [1.9, [[-0.2, 4.5], [1.6, 6], [1.6, -0.55]]],
  2: [4, [[0, 4.6], [0, 6, R], [4, 6, R], [4, 3.3, R], [0, 0], [4.2, 0]]],
  3: [4, [[0, 6], [4, 6, R], [4, 0, R], [0, 0]], [[1.1, 3.1], [4, 3.1]]],
  4: [4.5, [[3.4, -0.55], [3.4, 6], [0, 1.6], [4.7, 1.6]]],
  5: [4, [[3.8, 6], [0, 6], [0, 3.4], [4, 3.4, R], [4, 0, R], [0, 0]]],
  6: [4, [[3.7, 6], [0, 6, R], [0, 0, R], [4, 0, R], [4, 3.3, R], [0, 3.3]]],
  7: [4, [[0, 6], [4.1, 6], [1.5, -0.55]]],
  8: [4, [[2, 3.1], [0, 3.1, 0.7], [0, 0, R], [4, 0, R], [4, 3.1, 0.7], [2, 3.1]], [[2, 3.1], [0.2, 3.1, 0.7], [0.2, 6, R], [3.8, 6, R], [3.8, 3.1, 0.7], [2, 3.1]]],
  9: [4, [[0.3, 0], [4, 0, R], [4, 6, R], [0, 6, R], [0, 2.7, R], [4, 2.7]]],
  "-": [2.4, [[0, 3], [2.4, 3]]],
  ".": [0, [[0, -0.55], [0, 0.55]]],
};

/** Lettering of a team or partner: weight, corner rounding, slant, spacing. */
const PLAIN = Object.freeze({ w: 1.25, r: 1.1, s: 0, t: 1.15 });
export const LETTERING = Object.freeze({
  valenza: { w: 1.45, r: 2.0, s: 0.12, t: 1.05 },
  kronos: { w: 1.05, r: 0.3, s: 0, t: 1.9 },
  solara: { w: 1.55, r: 2.6, s: 0, t: 1.0 },
  marlin: { w: 1.30, r: 2.2, s: 0.20, t: 1.2 },
  thornhill: { w: 1.35, r: 1.2, s: 0, t: 1.35 },
  kurokawa: { w: 1.25, r: 0.9, s: 0.16, t: 1.35 },
  nocturne: { w: 0.95, r: 1.6, s: 0, t: 2.1 },
  hyperion: { w: 1.40, r: 0.0, s: 0.10, t: 1.2 },
});
export const NUMERALS = Object.freeze({
  valenza: { w: 1.75, r: 2.0, s: 0.12, t: 1.0 },
  kronos: { w: 1.55, r: 0.3, s: 0, t: 1.2 },
  solara: { w: 1.90, r: 2.8, s: 0, t: 1.0 },
  marlin: { w: 1.60, r: 2.2, s: 0.18, t: 1.0 },
  thornhill: { w: 1.70, r: 1.0, s: 0, t: 1.1 },
  kurokawa: { w: 1.60, r: 0.9, s: 0.16, t: 1.1 },
  nocturne: { w: 1.20, r: 1.6, s: 0, t: 1.4 },
  hyperion: { w: 1.75, r: 0.0, s: 0.10, t: 1.1 },
});

// Letters without an upright on that side leave a hole in the word; leaning pairs leave a wider one
const OPEN_RIGHT = "EFLTZ", OPEN_LEFT = "TZ";
const LEANING = new Set(["AV", "VA", "AT", "TA", "AW", "WA", "AY", "YA", "LT", "LV", "LY", "TJ", "FA"]);

/** From the start of one letter to the start of the next. */
function letterStep(ch, next, style) {
  if (ch === " ") return 2.2 + style.t;
  let step = (GLYPHS[ch]?.[0] ?? 0) + style.w + style.t;
  if (!next || next === " ") return step;
  if (OPEN_RIGHT.includes(ch)) step -= style.w * 0.4;
  if (OPEN_LEFT.includes(next)) step -= style.w * 0.4;
  if (LEANING.has(ch + next)) step -= 0.8;
  return step;
}

export function letteringWidth(text, style = PLAIN) {
  let x = 0;
  for (let i = 0; i < text.length; i++) x += letterStep(text[i], text[i + 1], style);
  return Math.max(0, x - style.t);
}

/** Lines of one letter, `ox` units to the right. Two rounded corners share the stroke between them. */
export function traceGlyph(ctx, char, ox, style) {
  const lines = GLYPHS[char];
  const px = (p) => ox + p[0] + p[1] * style.s;
  const reach = (p, q) => Math.hypot(px(q) - px(p), q[1] - p[1]) * (q[2] ? 0.5 : 0.98);
  for (let k = 1; k < lines.length; k++) {
    const l = lines[k];
    ctx.moveTo(px(l[0]), -l[0][1]);
    for (let i = 1; i < l.length; i++) {
      const p = l[i], n = l[i + 1];
      if (!(p[2] && n && style.r > 0)) { ctx.lineTo(px(p), -p[1]); continue; }
      const b = l[i - 1];
      const turn = Math.abs(Math.atan2(b[1] - p[1], px(b) - px(p)) - Math.atan2(n[1] - p[1], px(n) - px(p)));
      const half = Math.min(turn, 2 * Math.PI - turn) / 2;
      const room = Math.min(reach(p, b), reach(p, n)) * Math.tan(half);
      ctx.arcTo(px(p), -p[1], px(n), -n[1], Math.min(p[2] * style.r, room));
    }
  }
}

// ---------------------------------------------------------------------------
// Drawing in metres
// ---------------------------------------------------------------------------

/** One view of the car. Colour goes to `ctx`, finish to `sCtx`; both are scaled to the same base pixels. */
class Pen {
  constructor(ctx, sCtx, kx, ky, map, dir) {
    this.ctx = ctx;
    this.sCtx = sCtx;
    this.kx = kx;
    this.ky = ky;
    this.map = map;
    this.dir = dir; // +1: reading direction runs to the rear, -1: to the front
    this.print = PRINT;
  }

  both(draw, colour, finish) {
    for (const [c, style] of [[this.ctx, colour], [this.sCtx, finish && finishCss(finish)]]) {
      if (!c || !style) continue;
      c.save();
      // Finish values replace what lies below, also where the alpha differs.
      if (c === this.sCtx) {
        c.globalCompositeOperation = "destination-out";
        c.fillStyle = c.strokeStyle = "#000";
        draw(c);
        c.globalCompositeOperation = "lighter";
      }
      c.fillStyle = style;
      c.strokeStyle = style;
      draw(c);
      c.restore();
    }
  }

  trace(c, pts) {
    c.beginPath();
    for (let i = 0; i < pts.length; i++) {
      const [x, y] = this.map(pts[i][0], pts[i][1]);
      if (i) c.lineTo(x, y);
      else c.moveTo(x, y);
    }
  }

  fill(pts, colour, finish = null) {
    this.both((c) => {
      this.trace(c, pts);
      c.closePath();
      c.fill();
    }, colour, finish);
  }

  line(pts, width, colour, finish = null) {
    this.both((c) => {
      c.lineWidth = width * this.ky;
      c.lineJoin = "round";
      c.lineCap = "butt";
      this.trace(c, pts);
      c.stroke();
    }, colour, finish);
  }

  disc(u, v, r, colour, finish = null) {
    const [x, y] = this.map(u, v);
    this.both((c) => {
      c.beginPath();
      c.ellipse(x, y, r * this.kx, r * this.ky, 0, 0, Math.PI * 2);
      c.fill();
    }, colour, finish);
  }

  /** Many discs of one colour in one path. `items` holds [u, v, r]. */
  discs(items, colour, finish = null) {
    this.both((c) => {
      c.beginPath();
      for (const [u, v, r] of items) {
        const [x, y] = this.map(u, v);
        c.moveTo(x + r * this.kx, y);
        c.ellipse(x, y, r * this.kx, r * this.ky, 0, 0, Math.PI * 2);
      }
      c.fill();
    }, colour, finish);
  }

  /** Run `draw` in a local frame, 1 unit = 1 m, y downwards, turned by `angle`. */
  local(u, v, angle, draw, colour, finish) {
    const [x, y] = this.map(u, v);
    this.both((c) => {
      c.translate(x, y);
      c.scale(this.kx, this.ky);
      c.rotate(angle);
      draw(c);
    }, colour, finish);
  }

  /** Lettering centred on a point. Shrinks to `len`, never grows past `cap`. */
  text(text, u, v, len, cap, angle, colour, style = PLAIN, outline = null) {
    const wide = letteringWidth(text, style) + 6 * style.s;
    const k = Math.min(cap / (6 + style.w), len / wide);
    const draw = (extra) => (c) => {
      c.scale(k, k);
      c.translate(-wide / 2, 3);
      c.lineWidth = style.w + extra;
      c.lineCap = extra ? "square" : "butt";
      c.lineJoin = extra ? "round" : "miter";
      c.miterLimit = 1.6;
      let x = style.w / 2;
      c.beginPath();
      for (let i = 0; i < text.length; i++) {
        if (GLYPHS[text[i]]) traceGlyph(c, text[i], x, style);
        x += letterStep(text[i], text[i + 1], style);
      }
      c.stroke();
    };
    if (outline) this.local(u, v, angle, draw(outline.w), outline.colour, this.print);
    this.local(u, v, angle, draw(0), colour, this.print);
    return wide * k;
  }
}

const path = (c, pts, close = true) => {
  c.beginPath();
  pts.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
  if (close) c.closePath();
};
const ring = (c, x, y, r) => {
  c.moveTo(x + r, y);
  c.arc(x, y, r, 0, Math.PI * 2);
};
/** Lens-shaped leaf between two points. */
const leaf = (c, x0, y0, x1, y1, w, half = 0) => {
  const mx = (x0 + x1) / 2, my = (y0 + y1) / 2, nx = -(y1 - y0) * w, ny = (x1 - x0) * w;
  c.moveTo(x0, y0);
  if (half <= 0) c.quadraticCurveTo(mx + nx, my + ny, x1, y1);
  else c.lineTo(x1, y1);
  if (half >= 0) c.quadraticCurveTo(mx - nx, my - ny, x0, y0);
  else c.lineTo(x0, y0);
};

/** Crests, drawn in a circle of radius 1. Layers are [colour, draw]. */
const CRESTS = {
  valenza: (a, b) => [
    [a, (c) => {
      c.beginPath();
      for (let i = 0; i < 5; i++) {
        const q = -Math.PI / 2 + (i * Math.PI * 2) / 5;
        ring(c, Math.cos(q) * 0.55, Math.sin(q) * 0.55, 0.45);
      }
      c.fill();
    }],
    [b, (c) => {
      c.lineWidth = 0.09;
      c.beginPath();
      for (let i = 0; i < 5; i++) {
        const q = -Math.PI / 2 + (i * Math.PI * 2) / 5;
        c.moveTo(Math.cos(q + 0.63) * 0.92, Math.sin(q + 0.63) * 0.92);
        c.quadraticCurveTo(Math.cos(q + 0.5) * 0.4, Math.sin(q + 0.5) * 0.4, Math.cos(q - 0.3) * 0.34, Math.sin(q - 0.3) * 0.34);
      }
      c.stroke();
      c.beginPath();
      ring(c, 0, 0, 0.17);
      c.fill();
    }],
  ],
  kronos: (a, b, m) => [
    [m, (c) => {
      c.lineWidth = 0.13;
      c.beginPath();
      c.arc(0, 0, 0.9, -2.0, 0.42);
      c.moveTo(Math.cos(1.14) * 0.9, Math.sin(1.14) * 0.9);
      c.arc(0, 0, 0.9, 1.14, 3.56);
      c.stroke();
    }],
    [a, (c) => {
      path(c, [[0.82, -0.82], [0.34, 0.52], [0, 0]]);
      c.fill();
    }],
    [b, (c) => {
      path(c, [[0.82, -0.82], [-0.52, -0.34], [0, 0]]);
      c.fill();
      path(c, [[-0.62, 0.62], [-0.16, 0.44], [-0.44, 0.16]]);
      c.fill();
    }],
  ],
  solara: (a) => [
    [a, (c) => {
      c.beginPath();
      c.arc(0, 0.42, 0.42, Math.PI, 0);
      c.fill();
      for (let i = 0; i < 7; i++) {
        const q = Math.PI + (i * Math.PI) / 6;
        const n = q + Math.PI / 2;
        const p = (r, w) => [Math.cos(q) * r + Math.cos(n) * w, 0.42 + Math.sin(q) * r + Math.sin(n) * w];
        path(c, [p(0.55, -0.055), p(1.2 - 0.18 * (i % 2), -0.13), p(1.2 - 0.18 * (i % 2), 0.13), p(0.55, 0.055)]);
        c.fill();
      }
      c.fillRect(-1, 0.56, 2, 0.13);
      c.fillRect(-0.62, 0.78, 1.24, 0.11);
    }],
  ],
  marlin: (a, b) => [
    [a, (c) => {
      c.beginPath();
      ring(c, 0, 0, 1);
      c.fill();
    }],
    [b, (c) => {
      for (const y of [-0.34, 0.12, 0.58]) {
        c.beginPath();
        const e = Math.sqrt(0.9 - y * y) * 0.92;
        c.moveTo(-e, y + 0.08);
        c.bezierCurveTo(-e * 0.4, y + 0.1, -e * 0.3, y - 0.38, e * 0.28, y - 0.26);
        c.bezierCurveTo(e * 0.02, y - 0.16, e * 0.14, y + 0.1, e, y + 0.03);
        c.lineTo(e * 0.96, y + 0.15);
        c.bezierCurveTo(e * 0.2, y + 0.26, -e * 0.3, y + 0.2, -e, y + 0.08);
        c.fill();
      }
    }],
  ],
  thornhill: (a, b) => [
    [a, (c) => {
      c.lineWidth = 0.08;
      c.beginPath();
      c.moveTo(-0.1, 1);
      c.quadraticCurveTo(-0.06, 0, 0.1, -0.7);
      c.stroke();
      c.beginPath();
      leaf(c, 0.07, -0.55, 0.16, -1.02, 0.22);
      for (let i = 0; i < 4; i++) {
        const y = 0.62 - i * 0.36, l = 0.86 - i * 0.16, x = -0.07 + i * 0.035;
        leaf(c, x, y, x - l, y - 0.42, 0.2);
        leaf(c, x, y, x + l, y - 0.42, 0.2, -1);
      }
      c.fill();
    }],
    [b, (c) => {
      c.beginPath();
      for (let i = 0; i < 4; i++) {
        const y = 0.62 - i * 0.36, l = 0.86 - i * 0.16, x = -0.07 + i * 0.035;
        leaf(c, x, y, x + l, y - 0.42, 0.2, 1);
      }
      c.fill();
    }],
  ],
  kurokawa: (a, b) => [
    [a, (c) => {
      const star = (x, y, r, k) => {
        c.moveTo(x, y - r);
        for (let i = 0; i < 4; i++) {
          const q = -Math.PI / 2 + ((i + 1) * Math.PI) / 2, h = q - Math.PI / 4;
          c.quadraticCurveTo(x + Math.cos(h) * r * k, y + Math.sin(h) * r * k, x + Math.cos(q) * r, y + Math.sin(q) * r);
        }
      };
      c.beginPath();
      star(-0.14, 0.12, 0.88, 0.16);
      c.fill();
    }],
    [b, (c) => {
      c.beginPath();
      for (const [x, y, r] of [[0.66, -0.62, 0.17], [0.36, -0.86, 0.09], [0.9, -0.3, 0.09], [0.62, 0.72, 0.08]]) ring(c, x, y, r);
      c.fill();
    }],
  ],
  nocturne: (a, b) => [
    [a, (c) => {
      path(c, [[-0.36, -0.16], [1.02, -0.62], [1.02, 0.62], [-0.36, 0.16]]);
      c.fill();
    }],
    [b, (c) => {
      c.beginPath();
      c.arc(-0.42, 0, 0.58, -0.62, 0.62, true);
      c.quadraticCurveTo(-0.42, 0, 0.05, -0.34);
      c.fill();
    }],
  ],
  hyperion: (a, b, m) => [
    [a, (c) => {
      path(c, [[0, -1], [0.87, -0.5], [0.3, -0.3], [-0.3, -0.42], [-0.87, -0.5]]);
      c.fill();
      path(c, [[-0.87, 0.5], [-0.38, 0.28], [0, 1]]);
      c.fill();
    }],
    [m, (c) => {
      path(c, [[-0.87, -0.5], [-0.3, -0.42], [-0.38, 0.28], [-0.87, 0.5]]);
      c.fill();
      path(c, [[-0.3, -0.42], [0.3, -0.3], [0.42, 0.34], [-0.38, 0.28]]);
      c.fill();
    }],
    [b, (c) => {
      path(c, [[0.87, -0.5], [0.87, 0.5], [0.42, 0.34], [0.3, -0.3]]);
      c.fill();
      path(c, [[0, 1], [-0.38, 0.28], [0.42, 0.34], [0.87, 0.5]]);
      c.fill();
    }],
  ],
};

/** Partners: their lettering and a small sign in a square of side 2. */
const PARTNERS = {
  BRENNMARK: [{ w: 1.5, r: 0.4, s: 0, t: 1.0 }, (c) => {
    c.beginPath();
    c.moveTo(0.1, -1);
    c.bezierCurveTo(1.1, -0.1, 0.9, 1, 0, 1);
    c.bezierCurveTo(-0.95, 1, -0.95, 0.1, -0.35, -0.3);
    c.bezierCurveTo(-0.25, 0.1, 0, 0.1, 0.1, -0.1);
    c.bezierCurveTo(0.25, -0.4, 0.2, -0.7, 0.1, -1);
    c.fill();
  }],
  GRIPSTONE: [{ w: 1.6, r: 0.9, s: 0.14, t: 0.95 }, (c) => {
    c.lineWidth = 0.62;
    c.beginPath();
    c.arc(0, 0.55, 1.05, Math.PI * 1.08, Math.PI * 1.44);
    c.moveTo(Math.cos(Math.PI * 1.56) * 1.05, 0.55 + Math.sin(Math.PI * 1.56) * 1.05);
    c.arc(0, 0.55, 1.05, Math.PI * 1.56, Math.PI * 1.92);
    c.stroke();
    c.fillRect(-0.2, 0.3, 0.4, 0.4);
  }],
  AMPERLINE: [{ w: 1.1, r: 1.4, s: 0, t: 1.5 }, (c) => {
    c.lineWidth = 0.36;
    c.lineJoin = "miter";
    path(c, [[-1, 0.1], [-0.45, 0.1], [-0.1, -0.85], [0.3, 0.85], [0.6, 0.1], [1, 0.1]], false);
    c.stroke();
  }],
  TORQWELL: [{ w: 1.7, r: 0, s: 0, t: 0.9 }, (c) => {
    c.beginPath();
    for (let i = 0; i < 6; i++) c.lineTo(Math.cos((i * Math.PI) / 3), Math.sin((i * Math.PI) / 3));
    c.closePath();
    c.moveTo(0.42, 0);
    c.arc(0, 0, 0.42, 0, Math.PI * 2, true);
    c.fill();
  }],
  HALLOWAVE: [{ w: 1.05, r: 2.2, s: 0, t: 1.6 }, (c) => {
    c.lineWidth = 0.27;
    c.beginPath();
    for (const r of [0.45, 0.95, 1.45]) {
      c.moveTo(-0.7 + Math.cos(-0.8) * r, 0.05 + Math.sin(-0.8) * r);
      c.arc(-0.7, 0.05, r, -0.8, 0.8);
    }
    c.stroke();
    c.beginPath();
    ring(c, -0.72, 0.05, 0.2);
    c.fill();
  }],
  TINTHOLM: [{ w: 1.35, r: 1.8, s: 0, t: 1.2 }, (c) => {
    c.beginPath();
    c.moveTo(-0.3, -1);
    c.bezierCurveTo(0.6, 0, 0.45, 0.9, -0.3, 0.9);
    c.bezierCurveTo(-1.05, 0.9, -1.2, 0, -0.3, -1);
    ring(c, 0.62, 0.5, 0.36);
    c.fill();
  }],
  LUMENFOX: [{ w: 1.3, r: 0.8, s: 0.1, t: 1.15 }, (c) => {
    path(c, [[-1, -0.95], [-0.42, -0.45], [0.42, -0.45], [1, -0.95], [0.78, 0.2], [0, 1], [-0.78, 0.2]]);
    c.fill();
  }],
  BITHARROW: [{ w: 1.45, r: 0, s: 0, t: 1.3 }, (c) => {
    for (const [x, y] of [[-1, -0.16], [-0.62, -0.16], [-0.24, -0.16], [0.14, -0.16], [0.52, -0.16], [0.14, -0.54], [0.14, 0.22], [-0.24, -0.92], [-0.24, 0.6]]) {
      c.fillRect(x, y, 0.33, 0.33);
    }
  }],
  FIZZWICK: [{ w: 1.6, r: 2.6, s: 0.2, t: 0.9 }, (c) => {
    c.beginPath();
    ring(c, -0.3, 0.35, 0.6);
    ring(c, 0.6, -0.15, 0.36);
    ring(c, 0.05, -0.75, 0.24);
    c.fill();
  }],
  OLDERGATE: [{ w: 1.0, r: 0.2, s: 0, t: 1.8 }, (c) => {
    c.beginPath();
    c.moveTo(-0.95, 1);
    c.lineTo(-0.95, -0.1);
    c.arc(0, -0.1, 0.95, Math.PI, 0);
    c.lineTo(0.95, 1);
    c.lineTo(0.5, 1);
    c.lineTo(0.5, 0);
    c.arc(0, 0, 0.5, 0, Math.PI, true);
    c.lineTo(-0.5, 1);
    c.closePath();
    c.fill();
  }],
  MILLERFEN: [{ w: 1.25, r: 1.2, s: 0, t: 1.4 }, (c) => {
    c.beginPath();
    for (let i = 0; i < 4; i++) {
      const q = (i * Math.PI) / 2 + 0.35, n = q + 0.5;
      c.moveTo(0, 0);
      c.lineTo(Math.cos(q) * 1.05, Math.sin(q) * 1.05);
      c.lineTo(Math.cos(n) * 0.95, Math.sin(n) * 0.95);
      c.closePath();
    }
    c.fill();
  }],
};

const _icon = 1.35; // sign size against the letter height

function drawPartner(pen, name, zone, u, v, angle, colour, signColour = colour) {
  const [style, sign] = PARTNERS[name] ?? [PLAIN, null];
  const units = letteringWidth(name, style) + 6 * style.s, tall = 6 + style.w;
  const signW = sign ? tall * _icon : 0;
  const gap = sign ? tall * 0.35 : 0;
  const k = Math.min(zone.cap / tall, zone.len / (units + signW + gap));
  const total = (units + signW + gap) * k;
  // Offsets run along the turned baseline.
  const at = (s) => {
    const [x, y] = pen.map(u, v);
    return pen.unmap(x + Math.cos(angle) * s * pen.kx, y + Math.sin(angle) * s * pen.ky);
  };
  if (sign) {
    const [su, sv] = at(-total / 2 + (signW * k) / 2);
    pen.local(su, sv, angle, (c) => {
      c.scale((signW * k) / 2, (signW * k) / 2);
      sign(c);
    }, signColour, pen.print);
  }
  const [tu, tv] = at(total / 2 - (units * k) / 2);
  pen.text(name, tu, tv, units * k + 1e-6, zone.cap, angle, colour, style);
}

function drawCrest(pen, t, u, v, r, angle, a, b, m) {
  const turn = t.id === "nocturne" ? pen.dir : 1; // the lamp shines to the rear on both flanks
  for (const [colour, draw] of CRESTS[t.id](a, b, m)) {
    pen.local(u, v, angle, (c) => {
      c.scale(r * turn, r);
      draw(c);
    }, colour, pen.print);
  }
}

/** The game's own approval mark: a peak over a bar. */
function drawSafetyMark(pen, zone, u, v, colour) {
  const units = letteringWidth("APEX SAFETY", PLAIN), k = Math.min(zone.cap / 7.25, zone.len / (units + 12));
  const total = (units + 12) * k;
  const step = pen.dir * -1;
  pen.local(u - step * (total / 2 - 4.5 * k), v, 0, (c) => {
    c.scale(k * 4.5, k * 4.5);
    path(c, [[-1, 0.45], [0, -1], [1, 0.45], [0.42, 0.45], [0, -0.2], [-0.42, 0.45]]);
    c.fill();
    c.fillRect(-1, 0.65, 2, 0.32);
  }, colour, pen.print);
  pen.text("APEX SAFETY", u + step * (total / 2 - (units * k) / 2), v, units * k + 1e-6, zone.cap, 0, colour, PLAIN);
}

// ---------------------------------------------------------------------------
// Patterns
// ---------------------------------------------------------------------------

const clamp01 = (t) => Math.max(0, Math.min(1, t));
const smooth = (a, b, t) => {
  const k = clamp01((t - a) / (b - a));
  return k * k * (3 - 2 * k);
};
const curve = (a, b, n, f) => Array.from({ length: n + 1 }, (_, i) => f(a + ((b - a) * i) / n));
function hash2(i, j) {
  const s = Math.sin(i * 127.1 + j * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

/** Region behind a front edge: `edge(v)` gives z for each v. Works in both views. */
function behind(pen, side, edge, colour, finish) {
  const [a, b] = side ? [Y_BOTTOM - 0.05, Y_TOP + 0.05] : [-1.02, 1.02];
  const pts = curve(a, b, 48, (v) => (side ? [edge(v), v] : [v, edge(v)]));
  pts.push(side ? [Z_REAR - 0.1, b] : [b, Z_REAR - 0.1], side ? [Z_REAR - 0.1, a] : [a, Z_REAR - 0.1]);
  pen.fill(pts, colour, finish);
}

/** Region ahead of an edge. */
function ahead(pen, side, edge, colour, finish) {
  const [a, b] = side ? [Y_BOTTOM - 0.05, Y_TOP + 0.05] : [-1.02, 1.02];
  const pts = curve(a, b, 48, (v) => (side ? [edge(v), v] : [v, edge(v)]));
  pts.push(side ? [Z_FRONT + 0.1, b] : [b, Z_FRONT + 0.1], side ? [Z_FRONT + 0.1, a] : [a, Z_FRONT + 0.1]);
  pen.fill(pts, colour, finish);
}

/** Lines of equal height of a made-up mountain range. */
function contours(pen, side, colour, finish) {
  const hills = side
    ? [[0.55, 0.05, 0.42, 1], [-0.45, 0.34, 0.36, 0.9], [-1.15, 0.05, 0.40, 1.1], [1.25, 0.25, 0.34, 0.8], [-1.6, 0.6, 0.35, 0.8]]
    : [[0.62, 0.35, 0.34, 1], [0.55, -0.55, 0.40, 1], [-0.58, 0.05, 0.38, 1.05], [-0.5, -0.85, 0.34, 0.9], [0.02, 1.55, 0.22, 0.8], [0.1, 0.85, 0.20, 0.6], [-0.75, 1.9, 0.2, 0.5], [0.75, 1.85, 0.2, 0.5]];
  const h = (u, v) => {
    let s = 0;
    for (const [a, b, r, k] of hills) s += k * Math.exp(-((u - a) ** 2 + (v - b) ** 2 * 1.4) / (r * r));
    return s + 0.05 * Math.sin(u * 9 + v * 4) + 0.04 * Math.sin(v * 13 - u * 5);
  };
  const [u0, u1, v0, v1] = side ? [Z_REAR, Z_FRONT, Y_BOTTOM, Y_TOP] : [-1, 1, Z_REAR, Z_FRONT];
  const d = 0.03, nu = Math.round((u1 - u0) / d), nv = Math.round((v1 - v0) / d);
  const g = [];
  for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) g.push(h(u0 + i * d, v0 + j * d));
  for (const fat of [false, true]) {
    pen.both((c) => {
      c.lineWidth = (fat ? 0.0075 : 0.0042) * pen.ky;
      c.lineCap = "round";
      c.beginPath();
      for (let l = 1; l <= 12; l++) {
        if ((l % 4 === 0) !== fat) continue;
        const L = l * 0.095;
        for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
          const k = j * (nu + 1) + i, q = [g[k], g[k + 1], g[k + nu + 2], g[k + nu + 1]];
          const hit = [];
          for (let e = 0; e < 4; e++) {
            const a = q[e] - L, b = q[(e + 1) & 3] - L;
            if (a < 0 === b < 0) continue;
            const t = a / (a - b);
            hit.push([[i + t, j], [i + 1, j + t], [i + 1 - t, j + 1], [i, j + 1 - t]][e]);
          }
          for (let e = 0; e + 1 < hit.length; e += 2) {
            const a = pen.map(u0 + hit[e][0] * d, v0 + hit[e][1] * d), b = pen.map(u0 + hit[e + 1][0] * d, v0 + hit[e + 1][1] * d);
            c.moveTo(a[0], a[1]);
            c.lineTo(b[0], b[1]);
          }
        }
      }
      c.stroke();
    }, colour, finish);
  }
}

/** Dots that grow from `from` until they close into one surface at `to`. Same rule in both views. */
function starDots(pen, side, from, to, colour, finish) {
  const d = 0.036, items = [];
  const lo = Math.min(to, from), hi = Math.max(to, from);
  const [v0, v1] = side ? [Y_BOTTOM, Y_TOP] : [-1, 1];
  for (let i = Math.floor(lo / d); i <= Math.ceil(hi / d); i++) {
    const z = i * d, s = clamp01((z - from) / (to - from));
    if (s <= 0.02) continue;
    const r = d * 0.76 * Math.sqrt(s) * (0.35 + 0.65 * s);
    for (let v = v0 + ((i & 1) * d) / 2; v <= v1; v += d) items.push(side ? [z, v, r] : [v, z, r]);
  }
  pen.discs(items, colour, finish);
}

/** Cut-gem facets: a shaken triangle grid, coloured by `pick(u, v, chance)`. */
function facets(pen, side, pick, finish) {
  const du = 0.29, dv = 0.19;
  const [u0, u1, v0, v1] = side ? [Z_REAR - 0.3, Z_FRONT + 0.3, Y_BOTTOM - 0.2, Y_TOP + 0.2] : [Z_REAR - 0.3, Z_FRONT + 0.3, 0, 1.2];
  const nu = Math.ceil((u1 - u0) / du), nv = Math.ceil((v1 - v0) / dv);
  const node = (i, j) => {
    const fixed = !side && j === 0; // the middle line of the car stays straight
    return [u0 + (i + (hash2(i, j) - 0.5) * 0.7) * du, v0 + (j + (fixed ? 0 : (hash2(j + 9, i) - 0.5) * 0.7)) * dv];
  };
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    const a = node(i, j), b = node(i + 1, j), c = node(i + 1, j + 1), e = node(i, j + 1);
    const flip = hash2(i * 3 + 1, j * 7) > 0.5;
    (flip ? [[a, b, c], [a, c, e]] : [[a, b, e], [b, c, e]]).forEach((tri, k) => {
      const mu = (tri[0][0] + tri[1][0] + tri[2][0]) / 3, mv = (tri[0][1] + tri[1][1] + tri[2][1]) / 3;
      const colour = pick(mu, mv, hash2(i * 2 + k + 31, j + 17));
      // A hair wider than the facet, or the paint below shows in the joints.
      const grow = tri.map(([u, v]) => [mu + (u - mu) * 1.012, mv + (v - mv) * 1.012]);
      if (side) pen.fill(grow, colour, finish);
      else for (const s of [-1, 1]) pen.fill(grow.map(([u, v]) => [v * s, u]), colour, finish);
    });
  }
}

/** Two-tone leaf on the car. Points are [u, v]. */
function carLeaf(pen, [u0, v0], [u1, v1], w, light, dark, finish) {
  const du = u1 - u0, dv = v1 - v0;
  const arc = (k) => curve(0, 1, 16, (t) => {
    const b = 2 * t * (1 - t) * w * k * (1.25 - 0.5 * t);
    return [u0 + du * t - dv * b, v0 + dv * t + du * b];
  });
  pen.fill([...arc(1), [u0, v0]], light, finish);
  pen.fill([...arc(-1), [u0, v0]], dark, finish);
}

/**
 * The eight designs. Each paints one view: `side` is true for a flank, false from above.
 * Edges that run across the car depend on z alone where the two views meet.
 */
const DESIGNS = {
  valenza(pen, side, c, t) {
    const deep = hexCss(mixHex(t.primaryHex, t.secondaryHex, 0.34)), light = hexCss(mixHex(t.primaryHex, 0xff5a6c, 0.26));
    // Overlapping petals in three tones of the main colour.
    if (side) {
      for (const [z, y, r, col] of [[-0.62, -0.16, 0.34, deep], [-0.86, 0.02, 0.34, light], [-1.06, 0.24, 0.36, deep]]) pen.disc(z, y, r, col, t.coat);
      for (const [z, y, r, col] of [[1.02, -0.20, 0.34, deep], [1.28, -0.12, 0.28, light]]) pen.disc(z, y, r, col, t.coat);
    } else {
      for (const s of [-1, 1]) for (const [x, z, r, col] of [[0.78, -0.42, 0.34, deep], [0.62, -0.72, 0.34, light], [0.40, -1.00, 0.36, deep], [0.86, 0.62, 0.24, deep], [0.20, 1.28, 0.10, light]]) {
        pen.disc(x * s, z, r, col, t.coat);
      }
    }
    const petal = side ? (y) => -1.10 + 0.26 * Math.sin((y - 0.30) * 3.0) : (x) => -1.02 - 0.42 * Math.abs(x) ** 1.4;
    behind(pen, side, (v) => petal(v) + 0.045, c.sec, t.coat);
    behind(pen, side, petal, c.acc, t.coat);
    const tip = side ? (y) => 2.09 - 0.5 * (y - 0.03) : (x) => 2.08 + 1.6 * x * x;
    if (side) {
      ahead(pen, side, (v) => tip(v) - 0.04, c.sec, t.coat);
      ahead(pen, side, tip, c.acc, t.coat);
    } else {
      pen.fill([...curve(-0.17, 0.17, 20, (x) => [x, tip(x) - 0.04]), [0.17, 2.6], [-0.17, 2.6]], c.sec, t.coat);
      pen.fill([...curve(-0.17, 0.17, 20, (x) => [x, tip(x)]), [0.17, 2.6], [-0.17, 2.6]], c.acc, t.coat);
    }
  },
  kronos(pen, side, c, t) {
    contours(pen, side, hexCss(mixHex(t.primaryHex, t.secondaryHex, 0.30)), t.coat);
    const ridge = side
      ? (y) => -0.98 - 0.42 * (y - 0.3) + 0.035 * Math.sin(y * 17)
      : (x) => -0.98 - 0.30 * Math.abs(x) + 0.035 * Math.sin(Math.abs(x) * 17);
    behind(pen, side, (v) => ridge(v) + 0.05, c.acc, t.coat);
    behind(pen, side, ridge, c.sec, t.coat);
    if (side) ahead(pen, side, () => 2.08, c.sec, t.coat);
    else pen.fill([[-0.17, 2.08], [0.17, 2.08], [0.17, 2.6], [-0.17, 2.6]], c.sec, t.coat);
  },
  solara(pen, side, c, t) {
    const pale = hexCss(mixHex(t.primaryHex, 0xffffff, 0.34));
    if (side) {
      // The rear wheel is the sun, rays stand around it.
      const o = [-1.30, 0.035];
      pen.disc(o[0], o[1], 0.445, pale, t.coat);
      pen.disc(o[0], o[1], 0.400, c.sec, t.coat);
      for (let i = -1; i < 12; i++) {
        const a = i * 0.262 + 0.03, r = i % 2 ? 0.75 : 0.66;
        const at = (q, k) => [o[0] + Math.cos(q) * k, o[1] + Math.sin(q) * k];
        pen.fill([at(a - 0.040, 0.485), at(a - 0.072, r), at(a + 0.072, r), at(a + 0.040, 0.485)], c.sec, t.coat);
      }
    } else {
      for (const s of [-1, 1]) for (const [x0, x1, w, z0] of [[0.27, 0.10, 0.030, -0.42], [0.42, 0.20, 0.036, -0.50], [0.57, 0.31, 0.040, -0.42], [0.72, 0.43, 0.044, -0.50]]) {
        pen.fill([[(x0 - w * 0.55) * s, z0], [(x0 + w * 0.55) * s, z0], [(x1 + w) * s, -1.75], [(x1 - w) * s, -1.75]], c.sec, t.coat);
      }
      for (const x of [-0.085, 0, 0.085]) pen.fill([[x * 0.62 - 0.010, 2.03], [x * 0.62 + 0.010, 2.03], [x * 1.3 + 0.024, 2.6], [x * 1.3 - 0.024, 2.6]], c.sec, t.coat);
    }
  },
  marlin(pen, side, c, t) {
    const mid = hexCss(mixHex(t.primaryHex, t.accentHex, 0.40));
    const wave = (off, amp) => (side
      ? (z) => off + 0.36 * smooth(-0.60, -1.18, z) + amp * Math.sin(z * 9.5 + off * 30) - 0.10
      : null);
    if (side) {
      for (const [off, amp, col] of [[0.13, 0.030, mid], [0.045, 0.034, c.acc], [-0.03, 0.030, c.hi]]) {
        const f = wave(off, amp);
        pen.fill([...curve(1.1, Z_REAR - 0.1, 90, (z) => [z, f(z) - 0.12 * smooth(-0.1, 1.0, z)]), [Z_REAR - 0.1, -0.3], [1.1, -0.3]], col, t.coat);
      }
    } else {
      const edge = (off, k) => (x) => -0.92 - off - 0.55 * Math.abs(x) + 0.045 * Math.sin(Math.abs(x) * 21 + k);
      behind(pen, side, edge(0, 0), mid, t.coat);
      behind(pen, side, edge(0.13, 1.2), c.acc, t.coat);
      behind(pen, side, edge(0.25, 2.4), c.hi, t.coat);
      const bow = (off, k) => curve(-0.18, 0.18, 24, (x) => [x, 2.06 + off + 0.028 * Math.sin(x * 34 + k)]);
      for (const [off, k, col] of [[0, 0, mid], [0.07, 1.4, c.acc]]) pen.fill([...bow(off, k), [0.18, 2.6], [-0.18, 2.6]], col, t.coat);
    }
  },
  thornhill(pen, side, c, t) {
    const dark = hexCss(mixHex(t.accentHex, t.primaryHex, 0.30)), lime = c.hi, limeDark = hexCss(mixHex(t.highlightHex, t.primaryHex, 0.38));
    const f = t.coat;
    if (side) {
      for (const [a, b, w, l, d] of [
        [[-0.62, -0.16], [-1.52, 0.30], 0.30, lime, limeDark], [[-0.70, -0.16], [-1.10, 0.50], 0.26, c.acc, dark],
        [[-0.95, -0.12], [-1.95, 0.12], 0.26, c.acc, dark], [[-1.02, 0.02], [-1.80, 0.40], 0.24, lime, limeDark],
        [[-1.20, 0.05], [-2.15, 0.30], 0.24, c.acc, dark],
      ]) carLeaf(pen, a, b, w, l, d, f);
      carLeaf(pen, [0.52, -0.13], [1.12, -0.02], 0.18, lime, limeDark, f);
      carLeaf(pen, [1.98, -0.03], [2.46, -0.07], 0.17, c.acc, dark, f);
    } else {
      for (const s of [-1, 1]) for (const [a, b, w, l, d] of [
        [[0.74, -0.30], [0.34, -1.06], 0.24, lime, limeDark], [[0.68, -0.52], [0.10, -1.22], 0.22, c.acc, dark],
        [[0.50, -0.80], [0.06, -1.62], 0.20, lime, limeDark],
      ]) carLeaf(pen, [a[0] * s, a[1]], [b[0] * s, b[1]], w * s, l, d, f);
      carLeaf(pen, [0, 2.02], [0, 2.46], 0.26, c.acc, dark, f);
    }
  },
  kurokawa(pen, side, c, t) {
    starDots(pen, side, -0.80, -1.22, c.acc, t.coat);
    behind(pen, side, () => -1.20, c.acc, t.coat);
    if (side) {
      starDots(pen, side, 2.00, 2.30, c.acc, t.coat);
      ahead(pen, side, () => 2.28, c.acc, t.coat);
    } else {
      starDots(pen, side, 2.00, 2.30, c.acc, t.coat);
      ahead(pen, side, () => 2.28, c.acc, t.coat);
    }
  },
  nocturne(pen, side, c, t) {
    const lit = [0.12, 0.26, 0.8];
    if (side) {
      // From the lamp on the nose across the pod, with thinner rays above and below.
      const ray = (y0, w0, y1, w1) => pen.fill([[0.700, y0 - w0], [-2.4, y1 - w1], [-2.4, y1 + w1], [0.700, y0 + w0]], c.acc, lit);
      pen.fill([[0.700, 0.150], [0.30, 0.030], [-0.10, -0.06], [-2.4, -0.20], [-2.4, 0.33], [0.700, 0.283]], c.acc, lit);
      ray(0.297, 0.004, 0.360, 0.014);
      ray(0.309, 0.002, 0.398, 0.007);
      pen.fill([[0.700, 0.132], [0.30, 0.004], [0.10, -0.06], [0.04, -0.06], [0.30, 0.018], [0.700, 0.139]], c.acc, lit);
    } else {
      for (const s of [-1, 1]) for (const [a, b, d, e] of [[0.655, 0.80, 0.18, 0.80], [0.630, 0.638, 0.115, 0.145], [0.612, 0.616, 0.075, 0.088]]) {
        pen.fill([[a * s, 0.62], [d * s, -1.9], [e * s, -1.9], [b * s, 0.62]], c.acc, lit);
      }
      for (const s of [-1, 1]) {
        pen.fill([[0.128 * s, 0.98], [0.150 * s, 0.98], [0.100 * s, 2.6], [0.062 * s, 2.6]], c.acc, lit);
        pen.fill([[0.116 * s, 0.98], [0.121 * s, 0.98], [0.050 * s, 2.6], [0.036 * s, 2.6]], c.acc, lit);
      }
    }
  },
  hyperion(pen, side, c, t) {
    const violet = [mixHex(t.primaryHex, 0x000000, 0.42), mixHex(t.primaryHex, 0x000000, 0.20), t.primaryHex, mixHex(t.primaryHex, 0xc79bff, 0.22), mixHex(t.primaryHex, 0xc79bff, 0.42)];
    const amber = [mixHex(t.accentHex, 0x7a3000, 0.40), mixHex(t.accentHex, 0x7a3000, 0.18), t.accentHex, mixHex(t.accentHex, 0xffffff, 0.30)];
    facets(pen, side, (z, v, q) => {
      const calm = side && z < 0.5 && z > -0.75 && v < 0.62; // quiet ground below the lettering
      const heat = smooth(-0.85, -1.55, z) + smooth(1.75, 2.15, z);
      if (hash2(z * 7, v * 5) < heat) return hexCss(amber[Math.min(3, Math.floor(q * 4))]);
      return hexCss(calm ? violet[1 + Math.floor(q * 2)] : violet[Math.min(4, Math.floor(q * 5))]);
    }, t.coat);
  },
};

/** Text colours: on the main colour, at the tail, on wings and on the nose. */
const INKS = {
  valenza: { body: "acc", fin: "sec", plate: "sec", wing: "acc", front: "acc", tip: "pri", number: "acc", rear: "pri" },
  kronos: { body: "sec", fin: "hi", plate: "hi", wing: "hi", front: "hi", tip: "acc", number: "sec", rear: "acc" },
  solara: { body: "sec", fin: null, plate: "pri", wing: "pri", front: "pri", tip: "sec", number: "sec", rear: "pri" },
  marlin: { body: "acc", fin: "acc", plate: "sec", wing: "hi", front: "acc", tip: "sec", number: "hi", rear: "sec" },
  thornhill: { body: "acc", fin: "acc", plate: "pri", wing: "acc", front: "pri", tip: "acc", number: "acc", rear: "pri" },
  kurokawa: { body: "acc", fin: "pri", plate: "pri", wing: "pri", front: "pri", tip: "pri", number: "acc", rear: "pri" },
  nocturne: { body: "hi", fin: "hi", plate: "hi", wing: "hi", front: "hi", tip: "hi", number: "acc", rear: "acc" },
  hyperion: { body: "hi", fin: null, plate: "sec", wing: "acc", front: "hi", tip: "hi", number: "acc", rear: "sec" },
};
/** Colours of the wings and of the plates at their ends. */
const WINGS = {
  valenza: { rear: "pri", rearPlate: "acc", front: "pri", frontPlate: "acc", mirror: "acc" },
  kronos: { rear: "sec", rearPlate: "sec", front: "sec", frontPlate: "acc", mirror: "acc" },
  solara: { rear: "sec", rearPlate: "sec", front: "sec", frontPlate: "sec", mirror: "sec" },
  marlin: { rear: "pri", rearPlate: "acc", front: "pri", frontPlate: "acc", mirror: "hi" },
  thornhill: { rear: "pri", rearPlate: "acc", front: "acc", frontPlate: "acc", mirror: "hi" },
  kurokawa: { rear: "acc", rearPlate: "acc", front: "acc", frontPlate: "acc", mirror: "hi" },
  nocturne: { rear: "pri", rearPlate: "pri", front: "pri", frontPlate: "acc", mirror: "acc" },
  hyperion: { rear: "sec", rearPlate: "acc", front: "pri", frontPlate: "acc", mirror: "acc" },
};

/**
 * Where a house leaves the carbon bare to save the weight of the paint: outlines in the side view (z, y) and from above (x, z, on
 * both sides). They keep clear of the name, the number and the partners' marks. `rim` is the same outline a little larger, in the
 * accent colour: a painted line closes the edge, so that the carbon reads as left bare and not as paint that is missing.
 */
const BARE = {
  kronos: { side: [[[2.55, -0.30], [2.55, -0.10], [0.75, 0.020], [0.40, 0.050], [-1.30, 0.030], [-1.30, -0.30]]], top: [] },
  hyperion: { rim: [[[-0.86, 0.96], [-0.86, 0.560], [-1.32, 0.330], [-1.32, 0.96]]], side: [[[-0.872, 0.96], [-0.872, 0.566], [-1.32, 0.342], [-1.32, 0.96]]], top: [] },
};

/** Second colour of a crest, where it needs one that reads on the first. */
const CREST_INK = { marlin: "pri", thornhill: "hi", kurokawa: "hi", valenza: "pri", solara: "pri" };

const colours = (t) => ({
  pri: hexCss(t.primaryHex), sec: hexCss(t.secondaryHex), acc: hexCss(t.accentHex), hi: hexCss(t.highlightHex),
});

/** Driver cards, partner marks and safety signs take ink that reads on the ground below. */
const luma = (css) => {
  const h = parseInt(css.slice(1), 16);
  return 0.299 * ((h >> 16) & 255) + 0.587 * ((h >> 8) & 255) + 0.114 * (h & 255);
};

const drawDesign = (pen, side, c, t) => (DESIGNS[t.design ?? t.id] ?? DRAWINGS[t.design])(pen, side, c, t);

// The panel follows the same baseline as the name and its taller symbol.
function finPanel(pen, zone, colour, coat) {
  const angle = Math.atan(zone.tilt * pen.ky / pen.kx) * pen.dir;
  pen.local(zone.z, zone.y, angle, g => {
    g.fillRect(-zone.len * .55, -zone.cap * .86, zone.len * 1.10, zone.cap * 1.72);
  }, colour, coat);
}

/**
 * Ink of a printed mark. The teams' own paint has it by hand; on the player's own paint it is the colour of the car that
 * reads best on what lies below, and where the ground is busy the mark gets a plate of its own, as on real cars.
 * Worked out once for each paint on the whole picture; the fine picture is painted in tiles and takes the same.
 */
function printer(pen, t, view, c, ink) {
  if (!t.custom) return (key) => c[ink[key]];
  const known = (t.inks[view] ??= {});
  return (key, zone, u = 0, v = 0, along = [1, 0], plate = true) => {
    if (!zone) return c.hi;
    const name = `${key} ${u.toFixed(2)} ${v.toFixed(2)}`;
    if (!known[name]) {
      const m = pen.ctx.getTransform(), tones = [];
      for (const q of [-0.42, -0.21, 0, 0.21, 0.42]) for (const h of [-0.3, 0.3]) {
        const [x, y] = pen.map(u + along[0] * q * zone.len + along[1] * h * zone.cap, v + along[1] * q * zone.len + along[0] * h * zone.cap);
        const d = pen.ctx.getImageData(Math.round(m.a * x + m.e), Math.round(m.d * y + m.f), 1, 1).data;
        tones.push([0.299 * d[0] + 0.587 * d[1] + 0.114 * d[2], `#${[d[0], d[1], d[2]].map((n) => n.toString(16).padStart(2, "0")).join("")}`]);
      }
      const worst = (col, all) => Math.min(...all.map(([l]) => Math.abs(l - luma(col))));
      const inks = [c.hi, c.acc, c.sec, c.pri, "#ffffff", "#0b0d12"], best = (all) => inks.find((i) => worst(i, all) > 105) ?? inks.reduce((a, b) => (worst(b, all) > worst(a, all) ? b : a));
      const colour = best(tones);
      // Fine dots or lines can cross a fin mark between all ten samples.
      // Reserve a solid field for both the partner and the side number.
      const onFin = key === "fin" || (key === "number" && view !== "top");
      if (!onFin && worst(colour, tones) > 62) known[name] = { colour };
      else { const ground = tones.sort((a, b) => a[0] - b[0])[tones.length >> 1]; known[name] = { colour: best([ground]), ground: ground[1] }; }
    }
    const { colour, ground } = known[name];
    if (ground && plate && key === "fin") finPanel(pen, zone, ground, t.coat);
    else if (ground && plate) pen.fill([[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([q, h]) => { const a = q * zone.len * 0.54, b = h * zone.cap * 0.85, k = zone.tilt ?? 0; return along[0] ? [u + a, v + b + a * k] : [u + b, v + a]; }), ground, t.coat);
    return colour;
  };
}

/** Second colour of a crest on the player's own paint: whichever of the car's colours stands out most from the first. */
const against = (first, c) => [c.pri, c.sec, c.acc, c.hi].reduce((a, b) => (Math.abs(luma(b) - luma(first)) > Math.abs(luma(a) - luma(first)) + 12 ? b : a));

function paintTop(ctx, sCtx, t) {
  const pen = new Pen(ctx, sCtx, TOP_W / 2, TOP_H / LENGTH, (x, z) => [(0.5 - x / 2) * TOP_W, ((Z_FRONT - z) / LENGTH) * TOP_H], 1);
  pen.unmap = (px, py) => [(0.5 - px / TOP_W) * 2, Z_FRONT - (py / TOP_H) * LENGTH];
  const c = colours(t), ink = INKS[t.id], wing = t.wings ?? WINGS[t.id], Z = teamZones(t.id, LIVERY_ZONES).top, say = printer(pen, t, "top", c, ink);
  pen.print = t.finish === "satin" ? PRINT_SATIN : PRINT;
  const rect = (x0, x1, z0, z1, col, finish = t.coat) => pen.fill([[x0, z0], [x1, z0], [x1, z1], [x0, z1]], col, finish);
  rect(-1.02, 1.02, Z_REAR - 0.1, Z_FRONT + 0.1, c.pri);
  drawDesign(pen, false, c, t);
  if (!t.custom) for (const area of BARE[t.id]?.top ?? []) for (const s of [-1, 1]) pen.fill(area.map(([x, z]) => [x * s, z]), "#14161b", CARBON);
  for (const s of [-1, 1]) {
    rect(0.16 * s, 1.02 * s, 1.80, 2.30, c[wing.front]);
    // A line along the trailing edge, which runs back towards the endplates.
    pen.fill([[0.16, 1.990], [0.35, 1.977], [0.45, 1.950], [0.55, 1.906], [0.64, 1.862], [0.64, 1.800], [0.16, 1.800]].map(([x, z]) => [x * s, z]), c[wing.frontPlate], t.coat);
    rect(0.44 * s, 0.61 * s, 0.608, 0.74, c[wing.mirror]); // ends short of the inlet's lip below it
    rect(0.61 * s, 0.70 * s, 0.575, 0.74, c[wing.mirror]);
  }
  rect(-0.66, 0.66, -1.80, -2.30, c[wing.rear]);

  // Nose marks are read from the front.
  const back = Math.PI;
  drawCrest(pen, t, Z.noseCrest.x, Z.noseCrest.z, Z.noseCrest.cap / 2, t.id === "nocturne" ? -back / 2 : back, say("body", Z.noseCrest, 0, Z.noseCrest.z), t.custom ? against(say("body", Z.noseCrest, 0, Z.noseCrest.z, [1, 0], false), c) : c[CREST_INK[t.id] ?? ink.number], say("body", Z.noseCrest, 0, Z.noseCrest.z, [1, 0], false));
  const num = Z.noseNumber;
  pen.text(String(t.number), 0, num.z, num.len, num.cap, back, say("number", num, 0, num.z), NUMERALS[t.id],
    t.id === "nocturne" && !t.custom ? { colour: c.pri, w: 1.1 } : null);
  drawPartner(pen, t.partners[2], Z.noseText, 0, Z.noseText.z, back, say("body", Z.noseText, 0, Z.noseText.z));
  for (const s of [-1, 1]) {
    drawPartner(pen, t.partners[1], Z.deck, Z.deck.x * s, Z.deck.z, (s * Math.PI) / 2, say("body", Z.deck, Z.deck.x * s, Z.deck.z, [0, 1]));
    drawPartner(pen, t.partners[0], Z.frontWing, Z.frontWing.x * s, Z.frontWing.z, back - Math.atan(Z.frontWing.tilt) * s, say("front", Z.frontWing, Z.frontWing.x * s, Z.frontWing.z, [1, 0], false));
  }
  const banner = Z.rearWing, lettering = say("wing", banner, 0, banner.z);
  pen.text(t.titleSponsor, 0, banner.z, banner.len, banner.cap, 0, lettering, LETTERING[t.id]);
  // Keep the signwriter's cuts between the word and the hinges on the 1.06 m flap.
  for (const s of [-1, 1]) {
    for (const [u, w] of [[.442, .014], [.472, .026]]) {
      pen.fill([[u, -.047], [u + w, -.047], [u + w + .021, .047], [u + .021, .047]]
        .map(([x, z]) => [x * s, banner.z + z]), lettering, pen.print);
    }
  }
  paintRescueSigns(pen);
}

/** Signs a rescue crew looks for: fire extinguisher and battery switch, on the cowl ahead of the screen. */
function paintRescueSigns(pen) {
  pen.disc(0.150, 0.775, 0.0205, "#d81b18", PRINT);
  pen.disc(0.150, 0.775, 0.0170, "#f4f6fa", PRINT);
  pen.text("E", 0.150, 0.775, 0.03, 0.020, 0, "#d81b18", { w: 1.5, r: 0, s: 0, t: 0 });
  pen.fill([[-0.150, 0.800], [-0.174, 0.757], [-0.126, 0.757]], "#1262d6", PRINT);
  pen.local(-0.150, 0.773, 0, (c) => {
    path(c, [[0.003, -0.015], [-0.007, 0.002], [0, 0.002], [-0.004, 0.013], [0.007, -0.003], [0.001, -0.003]]);
    c.fill();
  }, "#ffffff", PRINT);
}

function paintSide(ctx, sCtx, t, dir) {
  const y0 = dir > 0 ? 0 : STRIP_H;
  const map = dir > 0
    ? (z, y) => [((Z_FRONT - z) / LENGTH) * SIDE_W, y0 + ((Y_TOP - y) / HEIGHT) * STRIP_H]
    : (z, y) => [((z - Z_REAR) / LENGTH) * SIDE_W, y0 + ((Y_TOP - y) / HEIGHT) * STRIP_H];
  const pen = new Pen(ctx, sCtx, SIDE_W / LENGTH, STRIP_H / HEIGHT, map, dir);
  pen.unmap = dir > 0
    ? (px, py) => [Z_FRONT - (px / SIDE_W) * LENGTH, Y_TOP - ((py - y0) / STRIP_H) * HEIGHT]
    : (px, py) => [Z_REAR + (px / SIDE_W) * LENGTH, Y_TOP - ((py - y0) / STRIP_H) * HEIGHT];
  const c = colours(t), ink = INKS[t.id], wing = t.wings ?? WINGS[t.id], Z = teamZones(t.id, LIVERY_ZONES).side, say = printer(pen, t, `side${dir}`, c, ink), on = (key, z) => say(key, z, z.z, z.y);
  pen.print = t.finish === "satin" ? PRINT_SATIN : PRINT;
  for (const g of [ctx, sCtx]) {
    if (!g) continue;
    g.save();
    g.beginPath();
    g.rect(0, y0, SIDE_W, STRIP_H);
    g.clip();
  }
  const rect = (z0, z1, a, b, col, finish = t.coat) => pen.fill([[z0, a], [z1, a], [z1, b], [z0, b]], col, finish);
  rect(Z_REAR - 0.1, Z_FRONT + 0.1, Y_BOTTOM - 0.1, Y_TOP + 0.1, c.pri);
  drawDesign(pen, true, c, t);
  if (!t.custom) for (const area of BARE[t.id]?.rim ?? []) pen.fill(area, c.acc, t.coat);
  if (!t.custom) for (const area of BARE[t.id]?.side ?? []) pen.fill(area, "#14161b", CARBON);
  const under = t.custom ? null : podPaintLine(t.id);
  if (under) {
    pen.fill([[0.60, -0.30], ...under, [under.at(-1)[0], -0.30]], "#14161b", CARBON);
    pen.line(under, 0.007, c.acc, t.coat); // a pinstripe closes the paint off: a bare cut edge there looked like a strip of tape
  }
  pen.fill([[2.55, -0.30], [2.55, -0.12], [0.75, -0.065], [0.40, -0.050], [-2.35, -0.050], [-2.35, -0.30]], "#14161b", CARBON);
  // Plates of both wings and the mirror housings stand clear of the body in this view.
  rect(HUB_R - 0.155, Z_REAR - 0.1, Y_BOTTOM - 0.1, Y_TOP + 0.1, c[wing.rearPlate]);
  // Bare carbon where the plate slants in to the diffuser.
  pen.fill([[HUB_R - 0.155, 0.475], [Z_REAR - 0.1, 0.225], [Z_REAR - 0.1, Y_BOTTOM - 0.1], [HUB_R - 0.155, Y_BOTTOM - 0.1]], "#14161b", CARBON);
  rect(1.80, 2.42, 0.32 - FW_DROP - 0.005, 0.62, c[wing.frontPlate]); // down to the foot of the lowered plate
  rect(0.575, 0.74, 0.47, 0.56, c[wing.mirror]);

  const tilt = (z) => Math.atan(z.tilt * ((STRIP_H / HEIGHT) / (SIDE_W / LENGTH))) * dir;
  const L = LETTERING[t.id], N = NUMERALS[t.id], num = String(t.number);
  pen.text(t.titleSponsor, Z.title.z, Z.title.y, Z.title.len, Z.title.cap, tilt(Z.title), on("body", Z.title), L);
  pen.text(num, Z.number.z, Z.number.y, Z.number.len, Z.number.cap, 0, on("number", Z.number), N);
  pen.text(t.driverShort, Z.driver.z, Z.driver.y, Z.driver.len, Z.driver.cap, tilt(Z.driver), on("body", Z.driver), PLAIN);
  drawPartner(pen, t.secondarySponsor, Z.second, Z.second.z, Z.second.y, tilt(Z.second), on("body", Z.second));
  drawCrest(pen, t, Z.crest.z, Z.crest.y, Z.crest.cap / 2, 0, on("body", Z.crest), t.custom ? against(on("body", Z.crest), c) : c[CREST_INK[t.id] ?? ink.number], on("body", Z.crest));
  drawPartner(pen, t.partners[3], Z.nose, Z.nose.z, Z.nose.y, tilt(Z.nose), on("body", Z.nose));
  if (ink.fin) {
    // Clear the contour lines on Norvane, the dots on Amahoshi, the edge of the tail on Rossavel and the arrow on Fernlow.
    const plate = t.custom ? null : { kronos: c.sec, kurokawa: c.acc, valenza: c.acc, thornhill: c.pri }[t.id];
    if (plate) finPanel(pen, Z.fin, plate, t.coat);
    drawPartner(pen, t.partners[1], Z.fin, Z.fin.z, Z.fin.y, tilt(Z.fin), on("fin", Z.fin));
  }
  const plateInk = (ground, wanted) => {
    const base = luma(c[ground]);
    const palette = [c[wanted], c.sec, c.hi, c.pri, "#ffffff", "#0b0d12"];
    return palette.find(col => Math.abs(luma(col) - base) >= 106);
  };
  drawPartner(pen, t.partners[0], Z.frontPlate, Z.frontPlate.z, Z.frontPlate.y, tilt(Z.frontPlate), plateInk(wing.frontPlate, ink.plate));
  pen.text(num, Z.rearNumber.z, Z.rearNumber.y, Z.rearNumber.len, Z.rearNumber.cap, 0, plateInk(wing.rearPlate, ink.rear), N);
  drawPartner(pen, t.wingSponsor, Z.rearPlate, Z.rearPlate.z, Z.rearPlate.y, 0, plateInk(wing.rearPlate, ink.plate));
  drawSafetyMark(pen, Z.safety, Z.safety.z, Z.safety.y, plateInk(wing.rearPlate, ink.plate));
  for (const g of [ctx, sCtx]) g?.restore();
}

/** Helmet: the team's crest shape at the crown, a broad band and the number at both ears. */
function createTeamHelmetTexture(t) {
  const res = makeCanvas(768, 384);
  if (!res) return null;
  const { cv, ctx } = res;
  const c = colours({ ...t, primaryHex: t.helmetHex });
  ctx.fillStyle = c.pri;
  ctx.fillRect(0, 0, 768, 384);
  ctx.fillStyle = c.sec;
  ctx.fillRect(0, 316, 768, 68);
  const band = (y, w, col, amp) => {
    ctx.beginPath();
    for (let x = 0; x <= 768; x += 6) ctx.lineTo(x, y + amp * Math.cos((x * Math.PI) / 192));
    ctx.strokeStyle = col;
    ctx.lineWidth = w;
    ctx.stroke();
  };
  band(118, 60, c.acc, 26);
  band(160, 8, c.sec, 26);
  band(304, 12, c.acc, 0);
  const pen = new Pen(ctx, null, 1, 1, (x, y) => [x, y], 1);
  const ink = luma(c.pri) > 130 ? c.sec : c.hi;
  for (const x of [192, 576]) pen.text(String(t.number), x, 236, 90, 44, 0, ink, NUMERALS[t.id]);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 6;
  return tex;
}

const _teamTexCache = new Map();
let _fallbackNeutralSpecTex = null;

/** One plain finish pixel, so the shared paint program always has something to read. */
export function getNeutralLiveryFallbackTexture() {
  if (_fallbackNeutralSpecTex) return _fallbackNeutralSpecTex;
  const tex = new THREE.DataTexture(new Uint8Array([61, 41, 255, 255]), 1, 1);
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  _fallbackNeutralSpecTex = tex;
  return tex;
}

/** The pictures of a team, painted once. Without a canvas (tests, tools) all of them are null. */
export function getTeamLiveryTextures(teamInput) {
  const t = resolveTeamLivery(teamInput);
  const key = t.paintKey ?? t.id;
  if (_teamTexCache.has(key)) return _teamTexCache.get(key);
  if (t.custom) for (const [k, old] of _teamTexCache) if (old.team.custom) { // only the paint on the car is kept, not every one that was tried
    for (const x of [old.topMap, old.sideMap, old.topSpecMap, old.sideSpecMap, old.helmetMap]) x?.dispose();
    _teamTexCache.delete(k);
  }

  const k = LOW_PICTURES ? 0.5 : 1, sheet = (w, h, scale) => { const c = makeCanvas(w * scale, h * scale); c?.ctx.scale(scale, scale); return c; };
  const top = sheet(TOP_W, TOP_H, k), side = sheet(SIDE_W, SIDE_H, k);
  const topFinish = sheet(TOP_W, TOP_H, k / 2), sideFinish = sheet(SIDE_W, SIDE_H, k / 2);
  if (!top || !side || !topFinish || !sideFinish) {
    const empty = { team: t, topMap: null, sideMap: null, topSpecMap: null, sideSpecMap: null, helmetMap: null };
    _teamTexCache.set(key, empty);
    return empty;
  }
  paintTop(top.ctx, topFinish.ctx, t);
  paintSide(side.ctx, sideFinish.ctx, t, 1);
  paintSide(side.ctx, sideFinish.ctx, t, -1);

  const texture = (cv, colour) => {
    const x = new THREE.CanvasTexture(cv);
    x.colorSpace = colour ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    x.wrapS = x.wrapT = THREE.ClampToEdgeWrapping;
    x.anisotropy = 8;
    return x;
  };
  const pack = {
    team: t,
    topMap: texture(top.cv, true),
    sideMap: texture(side.cv, true),
    topSpecMap: texture(topFinish.cv, false),
    sideSpecMap: texture(sideFinish.cv, false),
    helmetMap: createTeamHelmetTexture(t),
  };
  _teamTexCache.set(key, pack);
  return pack;
}

const FINE = 1.5; // 3072 x 1536, under 2 mm a pixel
const TILE_W = 768, TILE_H = 384;

/**
 * A larger side picture for the player's own car. It is painted and handed to the
 * graphics card in 16 small tiles, one per call of `step`, so no frame has to wait for it.
 */
export class FineSideMap {
  constructor() {
    this.texture = null;
    this.team = null;
    this.next = 0;
    this.tile = this.job = null;
    this.small = false; // packed
  }

  /** Begin again for a team. Returns false where the pictures cannot be made. */
  start(teamInput, renderer) {
    const t = resolveTeamLivery(teamInput);
    this.team = t;
    this.next = 0;
    const size = renderer?.capabilities?.maxTextureSize ?? 0;
    if (size < SIDE_W * FINE || typeof renderer.copyTextureToTexture !== "function") return false;
    if (!this.tile) {
      const res = makeCanvas(TILE_W, TILE_H, { willReadFrequently: true });
      if (!res) return false;
      const src = new THREE.CanvasTexture(res.cv);
      src.colorSpace = THREE.SRGBColorSpace;
      src.generateMipmaps = false;
      src.minFilter = THREE.LinearFilter;
      this.tile = { ...res, src };
    }
    if (this.small) this.dispose(false); // no tile fits into a packed picture
    this.job = null;
    this.texture ??= this._room(renderer);
    return true;
  }

  _room(renderer) {
    const x = new THREE.DataTexture(null, SIDE_W * FINE, SIDE_H * FINE);
    x.colorSpace = THREE.SRGBColorSpace;
    x.wrapS = x.wrapT = THREE.ClampToEdgeWrapping;
    x.magFilter = THREE.LinearFilter;
    x.minFilter = THREE.LinearMipmapLinearFilter;
    x.generateMipmaps = true;
    x.flipY = true;
    x.anisotropy = 8;
    x.source.dataReady = false; // room on the card only, the tiles bring the picture
    x.needsUpdate = true;
    renderer.initTexture(x);
    return x;
  }

  get done() {
    return this.next >= 17;
  }

  /** Once all tiles are there the picture is packed (texture-pack.js). True when nothing is left to do. */
  _pack(renderer) {
    if (!this.job) {
      this.job = packLater(renderer, this.texture);
      if (this.job) return false;
    } else {
      if (!this.job.ready) return false;
      const small = this.job.into(() => this._room(renderer));
      this.texture.dispose();
      this.texture = small;
      this.job = null;
      this.small = true;
    }
    this.next++;
    return true;
  }

  /** Paint one tile. True when the last one is on the card. */
  step(renderer) {
    if (this.done || !this.texture) return this.done;
    if (this.next === 16) return this._pack(renderer);
    const cols = (SIDE_W * FINE) / TILE_W, rows = (SIDE_H * FINE) / TILE_H;
    const i = this.next % cols, j = Math.floor(this.next / cols);
    const { ctx, src } = this.tile;
    ctx.setTransform(FINE, 0, 0, FINE, -i * TILE_W, -j * TILE_H);
    paintSide(ctx, null, this.team, j < rows / 2 ? 1 : -1);
    this.next++;
    this.texture.generateMipmaps = this.next === 16;
    // Rows of the picture run downwards, rows of the texture upwards.
    renderer.copyTextureToTexture(src, this.texture, null, _tileAt.set(i * TILE_W, (rows - 1 - j) * TILE_H));
    return this.next === 16 && this._pack(renderer);
  }

  dispose(all = true) {
    this.texture?.dispose();
    this.texture = this.job = null;
    this.small = false;
    this.next = 0;
    if (!all) return;
    this.tile?.src.dispose();
    this.tile = null;
  }
}
const _tileAt = new THREE.Vector2();
