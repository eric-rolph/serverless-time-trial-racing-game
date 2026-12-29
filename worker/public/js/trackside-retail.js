// Store fixtures use the existing venue atlas and break away with their own
// backing, stock or counter. The gap below the flags fits eight kit numbers,
// a price strip, a programme and a face towel without enlarging the texture.
import { TEAM_LIVERIES } from "./liveries.js";

export const BOOTHS = ["grill", "merch", "drinks", "taco", "cafe"];
export const TRUCKS = ["taco", "grill", "cafe"];
export const RETAIL = {
  grill: [0x8d1f1b, "#efc05a", "APEX GRILL", "BURGERS   FRIES   HOT DOGS", "OFF THE GRILL",
    [["BURGER", 9], ["DOUBLE", 12], ["HOT DOG", 6], ["FRIES", 5], ["COLA", 4]]],
  cafe: [0x26364a, "#efcf98", "PIT STOP CAFE", "ESPRESSO   PASTRIES", "PIT STOP",
    [["ESPRESSO", 3], ["LATTE", 5], ["ICED COFFEE", 5], ["CROISSANT", 4], ["MUFFIN", 4]]],
  drinks: [0x0f5f7f, "#bfe6ee", "COLD DRINKS", "DRAFT   SODA   WATER", "ICE COLD",
    [["DRAFT", 8], ["COLA", 4], ["WATER", 3], ["ICED TEA", 4], ["SLUSH", 5]]],
  taco: [0xb43b1a, "#ffda65", "TRACKSIDE TACOS", "CARNITAS   POLLO   VEG", "TAQUERIA",
    [["TACOS x3", 11], ["BURRITO", 12], ["NACHOS", 8], ["LIMEADE", 4], ["CORN", 5]]],
  merch: [0x202531, "#f3b52c", "APEX TEAM STORE", "CAPS   TEES   PROGRAMMES"],
};
export const RETAIL_CELLS = {
  grillMenu: [0, 256, 256, 256], tacoMenu: [256, 256, 256, 256],
  drinksMenu: [512, 256, 256, 256], cafeMenu: [768, 256, 256, 256],
  collect: [0, 673, 384, 124], order: [384, 673, 384, 124],
  merchMenu: [1600, 416, 220, 96], programme: [1820, 416, 72, 96], towel: [1892, 416, 156, 96],
};
const teams = TEAM_LIVERIES.slice(0, 8);
teams.forEach((_, i) => { RETAIL_CELLS["tee" + i] = [1024 + i * 72, 416, 72, 96]; });
const css = (hex) => "#" + hex.toString(16).padStart(6, "0");

export function retailPrint(ctx, cell, text) {
  const rect = (fill, x, y, w, h) => { ctx.fillStyle = fill; ctx.fillRect(x, y, w, h); };
  const paper = "#fff8e9", ink = "#171d25";
  for (const [id, [hex, accent, name, sub, head, rows]] of Object.entries(RETAIL)) {
    const bg = css(hex);
    cell(id, (w, h) => {
      rect(bg, 0, 0, w, h);
      rect(accent, 0, h - 37, w, 37);
      text(name, w / 2, 47, 62, paper, w - 42);
      text(sub, w / 2, h - 18, 24, ink, w - 42, 800);
    });
    if (rows) cell(id + "Menu", (w, h) => {
      rect(ink, 0, 0, w, h);
      rect(bg, 0, 0, w, 56);
      rect(accent, 0, 56, w, 5);
      text(head, w / 2, 31, 30, paper, w - 32);
      rows.forEach(([item, price], i) => {
        const y = 84 + i * 36;
        ctx.textAlign = "left"; text(item, 16, y, 23, paper, 158, 700);
        ctx.textAlign = "right"; text(price, w - 16, y, 25, accent, 48);
      });
    });
  }
  for (const [key, word, fill] of [["collect", "PICK UP", "#56d7b7"], ["order", "ORDER", "#ffd063"]]) {
    cell(key, (w, h) => {
      rect(ink, 0, 0, w, h);
      rect(fill, 0, 0, 21, h);
      for (let j = 0; j < 6; j++) rect(ink, j % 2 * 20, j * 21, 20, 21);
      text(word, w / 2 + 12, h / 2, 73, paper, w - 73);
    });
  }
  cell("merchMenu", (w, h) => {
    rect(ink, 0, 0, w, h);
    text("CAPS   25   /   TEES   45", w / 2, 29, 23, "#ffbd36", w - 20);
    text("TOWELS   18   /   GUIDE   10", w / 2, 65, 21, paper, w - 20);
  });
  cell("programme", (w, h) => {
    rect("#a91d11", 0, 0, w, h);
    rect(ink, 0, 54, w, 42);
    text("APEX", w / 2, 17, 24, paper, w - 14);
    text("RACE GUIDE", w / 2, 81, 14, paper, w - 14);
    for (let i = 0; i < 6; i++) rect(paper, 4 + i * 12, 54 - (i % 2) * 12, 12, 12);
  });
  cell("towel", (w, h) => {
    rect(ink, 0, 0, w, h);
    for (const x of [10, w - 20]) rect("#ffbd36", x, 0, 10, h);
    text("APEX", w / 2, 50, 46, paper, w - 56);
  });
  teams.forEach((t, i) => cell("tee" + i, (w, h) => {
    rect(css(t.primaryHex), 0, 0, w, h);
    rect(css(t.secondaryHex), 0, 0, w, 6);
    rect(css(t.accentHex), 0, h - 9, w, 3);
    const p = t.primaryHex, light = 0.21 * (p >> 16) + 0.72 * (p >> 8 & 255) + 0.07 * (p & 255);
    const mark = css(light > 145 ? t.secondaryHex : t.highlightHex);
    text(t.titleSponsor, w / 2, 20, 12, mark, w - 12);
    text(t.number, w / 2, 54, 56, mark, w - 16);
  }));
}

const steel = 0x90979b, cream = 0xefe9dc, black = 0x22262e;
const label = (k, x, y, z, w, h, print) =>
  k.quad([x - w / 2, y - h / 2, z], [x + w / 2, y - h / 2, z], [x + w / 2, y + h / 2, z], [x - w / 2, y + h / 2, z], print);

// Wider shoulders, eased sleeves, a dropped hem and the hanger above the collar.
function shirt(k, x, y, z, i) {
  const team = teams[i];
  k.paint(black).rod([x, y, z], [x, y - 0.13, z], 0.008, 0.008, 4, { caps: false });
  k.paint(0x8e795e).sheet([x - 0.22, y - 0.17, z], [x + 0.22, y - 0.17, z], [x + 0.04, y - 0.09, z], [x - 0.04, y - 0.09, z]);
  k.paint(team.secondaryHex, 0.84).tri([x - 0.09, y - 0.16, z + 0.01],
    [x, y - 0.208, z + 0.017], [x + 0.09, y - 0.16, z + 0.01]);
  k.paint(0xffffff, 0.85).sheet([x - 0.25, y - 0.85, z + 0.045], [x + 0.25, y - 0.84, z + 0.05],
    [x + 0.216, y - 0.16, z + 0.009], [x - 0.216, y - 0.16, z + 0.009], "tee" + i);
  for (const s of [-1, 1]) {
    const at = (u, v, d) => [x + s * u, y - v, z + d];
    const a = at(0.216, 0.16, 0.009), b = at(0.31, 0.21, 0.004), c = at(0.362, 0.397, -0.023), d = at(0.221, 0.432, -0.018);
    k.paint(team.primaryHex, 0.85).sheet(a, b, c, d);
    k.paint(team.secondaryHex, 0.85).sheet(d, c, at(0.37, 0.43, -0.027), at(0.222, 0.465, -0.022));
  }
}

function storeRack(k, hx, y, z, rack) {
  // Mount the rail and lower shelf into the back panel. Leave room for
  // the price board to the left of the shirts, visible above the queue.
  const x = hx - 1.23;
  k.paint(steel, 0.44, 0.5).box(x, y, z, 2.28, 0.032, 0.045);
  k.paint(0x593f30).box(x, y - 1.024, z - 0.025, 2.28, 0.042, 0.39);
  k.small();
  for (const s of [-1, 1]) k.paint(steel, 0.44, 0.5).box(x + s * 1.12, y, z - 0.111, 0.036, 0.036, 0.22);
  for (let j = 0; j < 3; j++) shirt(k, x + (j - 1) * 0.75, y, z, rack[j]);
  for (let i = 0; i < 3; i++) {
    const px = x + (i - 1) * 0.58;
    k.paint(teams[rack[i]].secondaryHex, 0.84).box(px, y - 0.975, z, 0.39, 0.056, 0.24);
    k.paint(teams[rack[i]].primaryHex, 0.84).box(px + 0.01, y - 0.914, z, 0.383, 0.066, 0.248);
  }
  k.small(false);
}

function souvenirs(k, hx, y, z, rack) {
  for (let j = 0; j < 3; j++) {
    const x = -hx + 0.24 + j * 0.30, t = teams[rack[j]];
    k.paint(t.primaryHex, 0.85).dome(x, y, z, 0.104, { n: 7, m: 2, sy: 1.17, t1: Math.PI / 2 });
    k.paint(t.secondaryHex, 0.85).box(x, y + 0.007, z + 0.11, 0.165, 0.014, 0.103, { tx: 0.92 });
    k.paint(t.accentHex, 0.8);
    label(k, x, y + 0.047, z + 0.099, 0.046, 0.012);
  }
  // Pile of paper programmes and a cloth folded over the lip.
  const x = hx - 0.49;
  k.paint(cream).box(x, y + 0.029, z, 0.18, 0.058, 0.24);
  k.paint(0xffffff).quad([x - 0.09, y + 0.059, z + 0.12], [x + 0.09, y + 0.059, z + 0.12],
    [x + 0.09, y + 0.059, z - 0.12], [x - 0.09, y + 0.059, z - 0.12], "programme");
  k.paint(black, 0.9).box(x - 0.43, y + 0.008, z + 0.048, 0.498, 0.016, 0.41);
  k.paint(0xffffff, 0.9); label(k, x - 0.43, y - 0.14, z + 0.253, 0.498, 0.31, "towel");
}

// A folded tortilla with a curved rim. Fillings sit between the two flaps.
function tacos(k, x, y, z) {
  for (const row of [-1, 0, 1]) {
    const X = x + row * 0.087;
    k.paint(0xe9ac42, 0.84);
    for (const s of [1, -1]) {
      const at = (u, v) => [X + s * u, y + v, z];
      const a = at(0.013, 0), b = at(0.032, 0.066);
      k.sheet([a[0], a[1], z - 0.058], [a[0], a[1], z + 0.058],
        [b[0], b[1], z + 0.044], [b[0], b[1], z - 0.044]);
      for (const d of [-1, 1]) k.tri([a[0], a[1], z + d * 0.058],
        [b[0], b[1], z + d * 0.044], [X + s * 0.024, y + 0.032, z + d * 0.081]);
    }
    k.paint(0x793e22).box(X, y + 0.025, z, 0.027, 0.050, 0.112, { tx: 1.38, tz: 0.89 });
    // Overlapping leaves, with their stems tucked down into the filling.
    for (const j of [-1, 0, 1]) {
      const root = z + j * 0.031, s = (j + row) % 2 ? 1 : -1;
      k.paint(j === 0 ? 0x547e25 : 0x86a938).sheet(
        [X - s * 0.013, y + 0.046, root - 0.016], [X - s * 0.011, y + 0.047, root + 0.019],
        [X + s * 0.021, y + 0.059, root + 0.022], [X + s * 0.015, y + 0.071, root - 0.015]);
    }
    k.paint(0xbc361d).dome(X, y + 0.057, z + row * 0.022, 0.015, { n: 5, m: 1, sy: 0.78, t1: Math.PI / 2 });
  }
}

function pastry(k, x, y, z) {
  k.paint(0x945124).can(x, y, z, 0.029, 0.048, 8, 0.04);
  k.paint(0xd58b39).dome(x, y + 0.048, z, 0.045, { n: 7, m: 2, sy: 0.65, t1: Math.PI / 2 });
  for (let i = -1; i <= 1; i++) k.paint(0x543327).can(x + i * 0.016, y + 0.067, z + (i ? 0 : 0.011), 0.005, 0.008, 4);
}

function paperCup(k, x, y, z, hex, hot) {
  const h = hot ? 0.116 : 0.152;
  k.paint(hex).can(x, y, z, 0.033, h, 8, 0.048);
  k.paint(hot ? black : cream).can(x, y + h, z, 0.05, 0.013, 8, 0.046);
  if (hot) k.paint(0xb48352).can(x, y + 0.042, z, 0.04, 0.038, 8, 0.045);
  else k.paint(0xbe291e).rod([x, y + h + 0.013, z], [x - 0.019, y + h + 0.102, z], 0.004, 0.004, 4);
}

function order(k, food, cell, x, y, z) {
  if (cell === "grill") return food.plate(k, x, y, z, 0);
  if (cell === "drinks") {
    paperCup(k, x, y, z, 0xc42b25, false);
    return paperCup(k, x + 0.122, y, z - 0.039, 0x166989, false);
  }
  k.paint(cream).box(x, y + 0.006, z, 0.292, 0.012, 0.182);
  if (cell === "taco") return tacos(k, x, y + 0.012, z);
  pastry(k, x - 0.063, y + 0.012, z);
  paperCup(k, x + 0.06, y + 0.012, z, 0x20314c, true);
}

// Dedicated back bar. Keep the walkway clear between equipment and staff.
function backBar(k, food, cell, x, y, z, night) {
  const cold = cell === "drinks", coffee = cell === "cafe";
  const accent = RETAIL[cell][0];
  k.paint(0x454a50).box(x, 0.65, z, 2.1, 1.3, 0.39);
  k.small();
  k.paint(steel, 0.4, 0.45).box(x, 1.32, z, 2.13, 0.04, 0.43);
  k.paint(0x4a4f54).box(x, y, z - 0.014, 2.12, 0.048, 0.412);
  k.paint(0xffedcf, 0.65, 0, { kind: night, glow: 0.44 }).box(x, y - 0.03, z + 0.14, 1.8, 0.012, 0.04);
  const shelf = y + 0.024;
  if (cold || coffee) {
    k.paint(black).box(x - 0.42, 1.578, z - 0.075, 0.91, 0.48, 0.22);
    k.paint(accent).box(x - 0.42, 1.776, z + 0.06, 0.96, 0.163, 0.26);
    k.paint(steel, 0.36, 0.6).box(x - 0.42, 1.365, z + 0.11, 0.95, 0.05, 0.19);
    for (let j = 0; j < 3; j++) {
      const a = x - 0.72 + j * 0.30;
      k.paint(black).can(a, 1.628, z + 0.115, 0.029, 0.067, 6);
      k.paint(cold ? [0xc23327, 0x47a357, 0xf2a936][j] : cream).box(a, 1.78, z + 0.199, 0.174, 0.087, 0.018);
      k.paint(cream).can(x + 0.18 + 0.145 * j, 1.34, z, 0.052, 0.24 + 0.055 * j, 7, 0.06);
    }
  } else {
    k.paint(black).box(x - 0.48, 1.402, z, 0.92, 0.124, 0.38);
    k.paint(steel, 0.48, 0.36).box(x - 0.48, 1.478, z, 0.91, 0.028, 0.37);
    for (let j = 0; j < 3; j++) {
      k.paint(0x4d555b).can(x + 0.136 + j * 0.23, 1.34, z, 0.09, 0.136, 8);
      k.paint(steel).can(x + 0.136 + j * 0.23, 1.476, z, 0.097, 0.03, 8);
    }
    if (cell === "taco") tacos(k, x - 0.45, 1.492, z);
    else for (let i = 0; i < 3; i++) food.patty(k, x - 0.68 + i * 0.19, 1.492, z);
  }
  for (let j = 0; j < 6; j++) {
    const X = x + j * 0.27 - 0.72;
    if (coffee) k.paint(j % 2 ? black : 0xb48352).box(X, shelf + 0.114, z, 0.151, 0.228, 0.113, { tx: 0.76 });
    else if (cold) food.can(k, X, shelf, z, [0xc23327, 0x47a357, 0xf2a936][j % 3]);
    else food.bottle(k, X, shelf, z, [0xaf2918, 0xc69320, 0x386b32][j % 3], 0.215);
  }
  k.small(false);
}

export function outfitBooth(k, food, cell, hx, hz, H, variant, night) {
  const shop = cell === "merch", top = 1.025, wall = -hz + 0.067, bar = wall + 0.217;
  const x = -hx + 0.738, y = Math.min(2.26, H - 0.785), width = 1.157, height = shop ? 0.505 : width;
  const rack = [[0, 1, 2], [3, 6, 5], [4, 7, 1]][Math.floor(variant / BOOTHS.length) % 3];
  k.part("board", [x, y, wall + 0.028], [width / 2 + 0.03, height / 2 + 0.03, 0.028], { off: 0.15, panel: true, n: [0, 0, 1] });
  k.paint(black).box(x, y, wall + 0.028, width + 0.06, height + 0.06, 0.056);
  k.paint(0xffffff, 0.7, 0, { kind: night, glow: 0.275 });
  label(k, x, y, wall + 0.063, width, height, cell + "Menu");
  k.part("stock", [hx - 1.23, 1.58, bar], [1.146, 1.28, 0.218], { off: 0.25 });
  if (shop) storeRack(k, hx, y + 0.245, bar, rack);
  else backBar(k, food, cell, hx - 1.23, Math.max(1.96, y - 0.17), bar, night);
  // Leave the left pickup lane, centre queue and the clerks' reaches open.
  // Use the right end for a sample order and the payment terminal.
  k.use("counter").paint(0xffffff, 0.6, 0, { kind: night, glow: 0.18 });
  if (shop) label(k, 0, 0.49, hz + 0.012, 0.721, 0.394, "flagCheck");
  else {
    label(k, -hx * 0.74, 0.49, hz + 0.012, 0.748, 0.244, "collect");
    label(k, 0, 0.49, hz + 0.012, 0.748, 0.244, "order");
  }
  k.small();
  const pos = hx - 0.259;
  k.paint(black).box(pos, top + 0.062, hz - 0.141, 0.097, 0.124, 0.074);
  k.paint(0x30363b).box(pos, top + 0.163, hz - 0.119, 0.228, 0.138, 0.05, { rx: -0.17 });
  // Keep the glass and tap indicator flush with the sloped reader.
  const glass = (w, h, depth) => {
    const point = (x, y) => [pos + x, top + 0.163 + y * Math.cos(0.17) + depth * Math.sin(0.17),
      hz - 0.119 + depth * Math.cos(0.17) - y * Math.sin(0.17)];
    k.quad(point(-w, -h), point(w, -h), point(w, h), point(-w, h));
  };
  k.paint(0x134253, 0.4, 0.1, { kind: night, glow: 0.44 });
  glass(0.099, 0.051, 0.027);
  k.paint(0x93e4dc); glass(0.052, 0.009, 0.029);
  k.part("ware0", [shop ? 0 : hx - 0.60, top + 0.033, hz - 0.07], [shop ? hx - 0.11 : 0.22, 0.09, 0.219], { scatter: true });
  if (shop) souvenirs(k, hx, top, hz - 0.068, rack);
  else order(k, food, cell, hx - 0.574, top, hz - 0.019);
  k.small(false);
}

export function truckGalley(k, food, cell, m, W) {
  // Galley worktop on the opposite side. The hatch remains entirely clear.
  const x = -m * (W / 2 - 0.44);
  k.small();
  if (cell === "cafe") {
    k.paint(black).box(x - m * 0.083, 1.66, -0.73, 0.227, 0.52, 0.74);
    k.paint(steel, 0.35, 0.56).box(x, 1.85, -0.73, 0.42, 0.18, 0.77);
    k.box(x + m * 0.116, 1.426, -0.73, 0.2, 0.052, 0.73);
    for (const z of [-0.875, -0.585]) {
      k.paint(black).can(x + m * 0.12, 1.69, z, 0.033, 0.07, 6);
      k.paint(cream).can(x + m * 0.12, 1.452, z, 0.039, 0.08, 6, 0.048);
    }
    for (const z of [0.147, 0.286]) k.paint(cream).can(x, 1.4, z, 0.042, 0.185 + z * 0.275, 7, 0.057);
  } else {
    k.paint(black).box(x, 1.476, -0.69, 0.419, 0.152, 0.857);
    k.paint(steel, 0.48, 0.43).box(x, 1.565, -0.69, 0.434, 0.026, 0.866);
    for (const z of [0.07, 0.32]) {
      k.paint(steel, 0.35, 0.55).can(x, 1.4, z, 0.106, 0.15, 8);
      k.paint(0x676d72).can(x, 1.55, z, 0.11, 0.023, 8);
    }
    food.bottle(k, x, 1.40, 0.605, 0x386b32, 0.206);
  }
  k.small(false);
}

export function truckOrder(k, food, cell, m, W, y) {
  // The truck's local +Z is along its service hatch. The pickup tray travels
  // over z = -1.025. Leave that entire side of the ledge clear on both hands.
  const x = m * (W / 2 + 0.129);
  order(k, food, cell, x, y, -0.295);
  if (cell === "cafe") {
    paperCup(k, x, y, 0.20, 0x20314c, true);
    k.paint(0xb68451).box(x, y + 0.075, 0.35, 0.09, 0.15, 0.115, { tx: 0.60 });
  } else {
    food.bottle(k, x, y, 0.246, 0xb8281c);
    food.bottle(k, x, y, 0.326, cell === "taco" ? 0x468642 : 0xd9a51a);
  }
  k.paint(cream).box(x, y + 0.039, 0.574, 0.138, 0.078, 0.148);
}
