import { it } from "vitest";
import assert from "node:assert/strict";
import { CAMP_KIT } from "../public/js/race-day-world.js";
import { detailer } from "../public/js/camp-models.js";
import { pickupWindow } from "../public/js/concession-windows.js";
import { RETAIL_CELLS, retailPrint } from "../public/js/trackside-retail.js";
import { TEAM_LIVERIES } from "../public/js/liveries.js";

class Printed extends CAMP_KIT.VenueKit {
  marks = new Set();
  quad(a, b, c, d, cell, loose) {
    if (cell) this.marks.add(cell);
    return super.quad(a, b, c, d, cell, loose);
  }
}

const detail = detailer(CAMP_KIT);
const cases = [
  ["booth", ["grill", "merch", "drinks", "taco", "cafe"], [4, 3.6, 2.5]],
  ["food_truck", ["taco", "grill", "cafe"], [5.6, 2.46, 2.3]],
];
const menu = { grill: "BURGER", merch: "TEES", drinks: "ICED TEA", taco: "TACOS", cafe: "ESPRESSO" };

it("prints the right menu and team numbers without expanding the venue sheet", () => {
  const words = {};
  let active;
  retailPrint({ fillRect() {} }, (name, paint) => {
    const [,, w, h] = RETAIL_CELLS[name] ?? [0, 0, 512, 128];
    active = words[name] = [];
    paint(w, h);
  }, text => active.push(String(text)));
  for (const [vendor, item] of Object.entries(menu)) assert.ok(words[vendor + "Menu"].join(" ").includes(item));
  for (const [i, team] of TEAM_LIVERIES.slice(0, 8).entries()) {
    assert.deepEqual(words["tee" + i], [team.titleSponsor, String(team.number)]);
  }
  const tiles = Object.values(RETAIL_CELLS);
  tiles.forEach(([x, y, w, h], i) => {
    assert.ok(y >= 256 && y + h <= 512 && (x + w <= 1024 || x >= 1024 && y >= 416 && x + w <= 2048)
      || x + w <= 1024 && y >= 672 && y + h <= 800);
    for (const [u, v, a, b] of tiles.slice(i + 1)) assert.ok(x >= u + a || y >= v + b || u >= x + w || v >= y + h);
  });
});

// Preserve the service aperture at the cashier's end of the counter, on
// both mirrored trucks. Check triangle extents, including the upgraded kit.
function checkPickup(t, slot) {
  const [px, py, pz] = slot.shelf;
  const left = Math.min(px, slot.staff[0]) - 0.26, right = Math.max(px, slot.staff[0]) + 0.26;
  const triangles = [...t.big, ...t.small];
  for (let q = 0; q < triangles.length; q += 3) {
    let edges = 63;
    for (let j = 0; j < 3; j++) {
      const v = triangles[q + j], base = t.parts[t.r[v]].pivot;
      const x = base[0] + t.p[v * 3], y = base[1] + t.p[v * 3 + 1], z = base[2] + t.p[v * 3 + 2];
      assert.ok(Number.isFinite(x + y + z));
      const outside = (x < left ? 1 : x > right ? 2 : 0)
        | (y < py + 0.008 ? 4 : y > py + 0.56 ? 8 : 0)
        | (z < pz - 0.43 ? 16 : z > pz + 0.44 ? 32 : 0);
      edges &= outside;
    }
    assert.ok(edges, "pickup obstructed by " + t.parts[t.r[triangles[q]]].name);
  }
}

for (const [tag, signs, [w, h, d]] of cases) for (const [variant, sign] of signs.entries()) {
  it(tag + " " + sign + " keeps its product, aperture and breakaway parts as detail changes", () => {
    const truck = tag === "food_truck", shop = sign === "merch";
    for (const flip of truck ? [false, true] : [false]) {
      const opt = { flip, seed: 1 }, k = new Printed();
      CAMP_KIT.VENUE_MODELS[tag].build(k, w, h, d, variant, opt);
      const t = k.home().done();
      assert.ok(k.marks.has(sign) && k.marks.has(sign + "Menu"));
      assert.deepEqual([...k.marks].filter(k => k.endsWith("Menu")), [sign + "Menu"]);
      if (shop) {
        assert.ok(k.marks.has("programme") && k.marks.has("towel"));
        assert.equal([...k.marks].filter(k => k.startsWith("tee")).length, 3);
      } else assert.ok(k.marks.has("collect") && k.marks.has("order"));
      const model = { tag, w, h, d, variant, opt, seed: 1, it: { index: 7 }, plain: t.parts };
      const refined = detail.model(model);
      assert.ok(refined);
      assert.deepEqual(refined.parts.map(p => p.name), t.parts.map(p => p.name));
      const slot = pickupWindow(model, (x, y, z) => [x, y, z], 0, () => 0);
      assert.equal(slot === null, shop);
      if (slot) for (const stage of [t, refined]) checkPickup(stage, slot);
      const distant = new Printed();
      CAMP_KIT.VENUE_MODELS[tag].build(distant, w, h, d, variant, { ...opt, far: true });
      const far = distant.home().done();
      assert.deepEqual([...distant.marks], [sign]);
      // Stock GP triangle and vertex ceilings, including small meshes.
      assert.equal(far.small.length, 0);
      assert.ok(far.big.length / 3 <= (truck ? 328 : 76));
      assert.ok(far.n <= (truck ? 412 : 152));
      assert.ok(t.n <= (truck ? 3191 : shop ? 1068 : 1834));
      assert.ok(refined.n <= (truck ? 7013 : shop ? 1420 : 6576));
      assert.equal(t.parts.length, truck ? 6 : 10);
      assert.ok((t.small.length + t.big.length) / 3 <= (truck ? 2859 : shop ? 644 : 1382));
      assert.ok((refined.small.length + refined.big.length) / 3 <= (truck ? 8439 : shop ? 2148 : 8381));
    }
  });
}

it("rotates team stock without scheduling a food handover at any shop", () => {
  const numbers = new Set();
  for (const variant of [1, 6, 11]) {
    const display = new Printed();
    CAMP_KIT.VENUE_MODELS.booth.build(display, 4, 3.6, 2.5, variant, {});
    assert.ok(display.marks.has("merch"));
    for (const id of display.marks) if (id.startsWith("tee")) numbers.add(id);
    assert.equal(pickupWindow({ tag: "booth", variant, opt: {} }), null);
  }
  assert.equal(numbers.size, 8);
});
