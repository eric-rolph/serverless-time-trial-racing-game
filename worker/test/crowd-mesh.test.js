import { beforeAll, describe, expect, it, vi } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { spilledItem } from "../public/js/concessions.js";
import { CROWD_GLSL, createCrowdSystem, flagTexel, standAisles, standColumns, standWheelAdvance } from "../public/js/crowd-mesh.js";

beforeAll(() => {
  // No 2D canvas here: the banners fall back to plain cloth.
  globalThis.document ??= { createElement: () => ({ getContext: () => null }) };
});

const STAND = { base: [10, 2, -5], th: [1, 0, 0], sh: [0, 0, 1], out: 1, L: 64, tiers: 16, isMain: true, roof: true };
const WING = { base: [140, 0, 30], th: [0.6, 0, 0.8], sh: [0.8, 0, -0.6], out: -1, L: 30, tiers: 8, isMain: false, roof: false };
const BANK = { id: 0, base: [-90, 1, 40], th: [1, 0, 0], sh: [0, 0, 1], out: 1, L: 36, depth: 10, rise: 2.8, rows: 7 };
const RAIL = { id: 0, base: [-160, 1, 0], th: [1, 0, 0], sh: [0, 0, 1], out: 1, L: 24, rows: 3 };
const ground = (x, z) => 1 + Math.max(0, z - 40) * 0.28 + (x + 90) * 0.01;
const REC = 20, FLAGS = 6;

function world() {
  const wind = { value: 0 }, cheer = { value: 0 }, wet = { value: 0 }, car = { value: new THREE.Vector3(0, -9999, 0) };
  const crowd = createCrowdSystem({ windUniform: wind, cheerUniform: cheer, wetUniform: wet, carPosUniform: car });
  const stand = crowd.seatStand(STAND, { seed: 5 }), wing = crowd.seatStand(WING, { seed: 6 });
  const bank = crowd.fillBank(BANK, { seed: 7, groundAt: ground }), rail = crowd.fillRail(RAIL, { seed: 8, groundAt: () => 1.5 });
  const step = (dt = 1 / 60, n = 1) => { for (let i = 0; i < n; i++) { wind.value += dt; crowd.update(); } };
  let seen = 1e6; // every look comes a second after the last, however slow the computer is: a cut, not a camera that rushes past
  const see = (pos, look, fov = 50) => {
    const cam = new THREE.PerspectiveCamera(fov, 16 / 9, 0.1, 3000);
    cam.position.set(...pos); cam.lookAt(...look); cam.updateMatrixWorld();
    const clock = vi.spyOn(performance, "now").mockReturnValue(seen += 1000);
    try { crowd.group.update(cam); } finally { clock.mockRestore(); }
    return { ...crowd.stats };
  };
  return { wind, cheer, wet, car, crowd, stand, wing, bank, rail, step, see };
}
const recordsOf = (group) => ({ array: group.userData.records });
const compile = (mat) => {
  const sh = { vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader, uniforms: {} };
  mat.onBeforeCompile(sh);
  return sh;
};

describe("crowd-mesh", () => {
  it("matches the 49-sample cloth filter at every flag texel, including clamped borders", () => {
    const { crowd } = world();
    const { data, width } = compile(findMesh(crowd.group, /near bodies/).material).uniforms.uCrowdAtlas.value.image;
    const rgb = [0, 0, 0];
    const sample = (x, i) => Math.max(0.001, Math.min(0.999, (x + 0.5) / 128 + (i / 6 - 0.5) * (6 / 128)));
    for (let k = 0; k < 4; k++) for (let y = 0; y < 128; y++) for (let x = 0; x < 128; x++) {
      let r = 0, g = 0;
      for (let j = 0; j < 7; j++) for (let i = 0; i < 7; i++) {
        flagTexel(k, sample(x, i), sample(y, j), rgb);
        r += rgb[0]; g += rgb[1];
      }
      const o = ((512 + (k >> 1) * 128 + y) * width + 768 + (k & 1) * 128 + x) * 4;
      if (data[o] !== Math.round(255 * (r / 49)) || data[o + 1] !== Math.round(255 * (g / 49)) ||
          data[o + 2] !== 0 || data[o + 3] !== 255) throw Error(`Flag ${k} changed at ${x},${y}`);
    }
  });

  it("prints fan flags in two colours, never as three level stripes or a disc on a plain field", () => {
    const at = (k, u, v) => { const o = [0, 0, 0]; flagTexel(k, u, v, o); expect(o[2]).toBe(0); return o[1]; }; // the third mask would add white
    for (let k = 0; k < 4; k++) {
      let first = 0, level = 0;
      for (let y = 0; y < 32; y++) {
        const row = Array.from({ length: 48 }, (_, x) => at(k, (x + 0.5) / 48, (y + 0.5) / 32));
        for (const g of row) { expect(g === 0 || g === 1).toBe(true); first += g; }
        if (row.every((g) => g === row[0])) level++;
      }
      expect(first / (48 * 32)).toBeGreaterThan(0.1); expect(first / (48 * 32)).toBeLessThan(0.9); // both colours are there
      if (k < 3) expect(level).toBe(0); // no stripe runs level from edge to edge
    }
    let ring = 0; // the plain field of the last design has nothing in its middle
    for (let i = 0; i < 64; i++) for (const r of [0.05, 0.12, 0.2]) ring += at(3, 0.5 + r * Math.cos(i), 0.5 + r * Math.sin(i));
    expect(ring).toBe(0);
  });

  it("fills stands on the seat grid of the layout contract and leaves the stairs free", () => {
    const { crowd, stand, wing } = world();
    expect(standColumns(64)).toBe(98);
    expect(stand.columns).toBe(98);
    expect(stand.aisleXs).toEqual(standAisles(64));
    for (const x of stand.aisleXs) for (const s of stand.seats) expect(Math.abs(s.x - x)).toBeGreaterThan(0.6);
    // About 8 % free seats, and those are where CrowdLife may put its own people
    expect(stand.emptySeats.length / stand.seats.length).toBeGreaterThan(0.05);
    expect(stand.emptySeats.length / stand.seats.length).toBeLessThan(0.12);
    const seats = new Set(stand.seats.map((s) => `${s.x.toFixed(3)}|${Math.round(s.y / 0.49) - 1}`));
    for (const e of stand.emptySeats) {
      expect(e.row).toBeGreaterThanOrEqual(0);
      expect(e.row).toBeLessThan(STAND.tiers);
      expect(seats.has(`${e.x.toFixed(3)}|${e.row}`)).toBe(true);
    }
    expect(stand.group.parent).toBe(crowd.group);
    expect(crowd.stats.people).toBeGreaterThan(stand.count + wing.count);
    expect(stand.count).toBeGreaterThan(1150);

    // Records are in world space, on the right tread, and look at the track
    const a = recordsOf(stand.group).array;
    for (let o = 0; o < a.length; o += REC) {
      const z = a[o + 2] - STAND.base[2], tier = Math.round((a[o + 1] - STAND.base[1]) / 0.49);
      expect(tier).toBeGreaterThanOrEqual(1);
      expect(z).toBeCloseTo((tier - 1 + 0.56) * 1.06, 3);
      expect(Math.cos(a[o + 3])).toBeCloseTo(-1, 5); // forward = -Z here
      expect(a[o + FLAGS]).toBeLessThan(2 ** 24);
      for (let k = 0; k < REC; k++) if (!Number.isFinite(a[o + k])) throw new Error(`record ${o / REC} field ${k}`);
    }
  });

  it("keeps waving flags out of both stair approaches without emptying the stands", () => {
    const { stand, wing } = world();
    let count = 0;
    for (const venue of [stand, wing]) {
      const records = recordsOf(venue.group).array;
      for (let i = 0; i < records.length; i += REC) {
        if (!(records[i + FLAGS] & 1024)) continue;
        count++;
        const x = records[i + 13]; // stand-local, including the mirrored wing
        for (const aisle of venue.aisleXs) {
          // Full flag reach plus half of the two-seat stairway.
          expect(Math.abs(x - aisle)).toBeGreaterThan(1.4 + 0.635);
        }
      }
    }
    expect(count).toBeGreaterThan(10);
  });

  it("keeps the standing bays empty in the same seats at every viewing distance", () => {
    const { crowd, stand, see } = world();
    const bays = stand.emptySeats.filter(s => Number.isFinite(s.frontX));
    expect(bays.length).toBeGreaterThan(0);
    const records = stand.group.userData.records;
    const key = (x, row) => `${Math.round(x / .635 + stand.columns / 2 - .5)}|${row}`;
    const vacancies = new Set(stand.emptySeats.map(s => key(s.x, s.row)));
    expect(vacancies.size).toBe(stand.emptySeats.length);
    let people = 0;
    const gaps = new Set(), reserved = new Set();
    for (let i = 0; i < records.length; i += REC) {
      const flags = records[i + FLAGS];
      const x = records[i + 13], row = Math.round((records[i + 1] - STAND.base[1]) / .49) - 1;
      if (flags & 4) people++;
      else if (flags & 8) gaps.add(key(x, row));
      // The two chairs under a banner are intentionally off limits.
      if ((flags & 2048) && records[i + 5] === 1) {
        reserved.add(key(x + .635, row));
        reserved.add(key(x + 1.27, row));
      }
    }
    expect(people).toBe(stand.count);
    expect(gaps).toEqual(new Set([...vacancies, ...reserved]));
    for (const slot of reserved) expect(vacancies.has(slot)).toBe(false);
    for (const bay of bays) {
      expect(bay.row).toBe(0);
      for (const offset of [-1, -1 / 3, 1 / 3, 1]) {
        const x = bay.frontX + offset * bay.frontHalf;
        expect(gaps.has(key(x, 0))).toBe(true);
        for (const aisle of stand.aisleXs) expect(Math.abs(x - aisle)).toBeGreaterThan(1.4);
      }
    }
    see([10, 10, -320], [10, 4, 5]);
    const far = findMesh(crowd.group, /^Stand crowd far$/);
    expect(far.visible).toBe(true);
    expect(far.geometry.attributes.iA.data.array).toBe(records);
  });

  it("only turns to talk to an occupied neighbour facing back across the same seat gap", () => {
    const { stand, wing, bank, rail } = world();
    for (const venue of [stand, wing, bank, rail]) {
      const { array } = recordsOf(venue.group), paired = [];
      for (let k = 0; k < array.length; k += REC) {
        if (!(array[k + 17] & (1 << 18))) continue;
        expect(array[k + FLAGS] & (4 | 2048)).toBe(4);
        expect((array[k + 17] >> 10) & 31).toBeGreaterThan(0);
        paired.push(k);
      }
      expect(paired.length).toBeGreaterThan(8);
      for (const k of paired) {
        const left = array[k + FLAGS] & 65536;
        const partner = paired.filter(p => {
          const gap = (array[p + 13] - array[k + 13]) * (left ? -1 : 1);
          return array[p + 5] === array[k + 5] && (array[p + FLAGS] & 65536) !== left && gap > 0 && gap < 1.05;
        });
        expect(partner).toHaveLength(1);
        const p = partner[0], aim = (array[k + 17] >> 19) & 15;
        expect(aim).toBeGreaterThan(0);
        expect(aim + ((array[p + 17] >> 19) & 15)).toBe(16);
        // A standing adult looks down to speak to a seated neighbour.
        if ((array[k + FLAGS] & 8195) === 1 && (array[p + FLAGS] & 3) === 0 &&
            array[k + 7] >= array[p + 7] && array[k + 1] >= array[p + 1]) expect(aim).toBeGreaterThan(8);
        expect(Math.trunc(Math.fround(array[k + 17] + .5))).toBe(array[k + 17]);
      }
    }
  });

  it("settles spilled drinks on the actual stair tops or the clear landing", () => {
    const { stand } = world();
    const mesh = new THREE.Mesh(findMesh(stand.group, /stair nosings/).geometry,
      new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    const ray = new THREE.Raycaster();
    const layout = { ox: -21, oy: 3, oz: 18, fx: 0.8, fz: -0.6, tiers: STAND.tiers, stepH: .49, stepD: 1.06 };
    const x = stand.aisleXs[0];
    for (const row of [0, 1, 6, STAND.tiers - 1]) for (let i = 0; i <= 50; ++i) {
      const z = row * layout.stepD + .041 + i * .020;
      ray.set(new THREE.Vector3(x, 12, z), new THREE.Vector3(0, -1, 0));
      const hit = ray.intersectObject(mesh, false)[0];
      const top = hit ? hit.point.y : (row + 1) * layout.stepH;
      const cup = {
        x: layout.ox + z * layout.fx, y: layout.oy, z: layout.oz + z * layout.fz,
        rx: 0, ry: 0, vx: 0, vy: 0, vz: 0, wx: 0, still: 0,
      };
      spilledItem(cup, 1 / 60, layout);
      expect(Math.abs(cup.y - layout.oy - top)).toBeLessThan(.002);
    }
    mesh.material.dispose();
  });

  it("opens a level crossing at every row without narrowing the stairs", () => {
    const { stand } = world();
    const p = findMesh(stand.group, /stair nosings/).geometry.attributes.position;
    let first = Infinity, rail = Infinity, width = Infinity, crossing = Infinity;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
      const row = Math.round(z / 1.06), rise = (row + 1) * 0.49;
      if (row === 0 && y <= 0.492) continue; // flush stripe
      first = Math.min(first, z);
      crossing = Math.min(crossing, Math.abs(z - Math.floor(z / 1.06) * 1.06 - 0.36));
      if (y <= rise + 0.01) continue;
      rail = Math.min(rail, z);
      for (const ax of stand.aisleXs) width = Math.min(width, 2 * Math.abs(x - ax));
    }
    expect(first).toBeGreaterThan(0.75);
    expect(rail).toBeGreaterThan(0.83);
    expect(width).toBeGreaterThan(1.02);
    expect(width).toBeLessThan(1.1);
    expect(crossing).toBeGreaterThan(0.295);
  });

  it("sweeps the chair through both turns between real pans, stair ends and the next riser", () => {
    const { crowd, stand } = world(), a = recordsOf(stand.group).array;
    const bays = [];
    for (let i = 0; i < a.length; i += REC) if (a[i + FLAGS] & 8192) bays.push(a[i] - STAND.base[0]);
    expect([stand.count, stand.seats.length, stand.emptySeats.length, bays.length]).toEqual([1263, 1370, 104, 3]);
    const base = 0.56 * 1.06;
    const { position: seat, aPart } = findMesh(crowd.group, /near bodies/).geometry.attributes;
    const wheel = findMesh(crowd.group, /wheelchairs/).geometry.attributes.position;
    let lip = Infinity, half = 0, corner = Infinity;
    for (let i = 0; i < seat.count; i++) if (aPart.getX(i) === 8) {
      lip = Math.min(lip, base - seat.getZ(i));
      half = Math.max(half, Math.abs(seat.getX(i)));
    }
    expect(lip).toBeGreaterThan(0.72);
    for (const bay of bays) {
      for (const s of stand.seats) if (s.y === 0.49) corner = Math.min(corner, Math.abs(bay - s.x) - half + lip);
      for (const ax of stand.aisleXs) corner = Math.min(corner, Math.abs(bay - ax) - 0.595 + 0.75);
    }
    // Separating planes across the two bay corners also catch edges spanning
    // the corner. Include the shoes above the front of the footplate.
    let gap = Infinity, lane = Infinity;
    for (const side of [-1, 1]) for (let mm = 0; mm <= 260; mm += 2) {
      const shift = mm / 1000, depth = base - standWheelAdvance(shift);
      const angle = Math.PI / 2 * THREE.MathUtils.smoothstep(shift, 0, 0.26);
      const c = Math.cos(angle), s = side * Math.sin(angle);
      for (let i = 0; i < wheel.count + 2; i++) {
        const u = i < wheel.count ? wheel.getX(i) : i === wheel.count ? -0.175 : 0.175;
        const v = i < wheel.count ? wheel.getZ(i) : 0.53;
        const x = side * shift - c * u + s * v, z = depth - s * u - c * v;
        gap = Math.min(gap, z, 1.06 - z, (corner - Math.abs(x) - z) / Math.SQRT2);
        if (mm === 260) lane = Math.min(lane, z, lip - z);
      }
    }
    expect(gap).toBeGreaterThan(0.008);
    expect(lane).toBeGreaterThan(0.03);
    expect(standWheelAdvance(5)).toBe(standWheelAdvance(0.26));
  });

  it("is the same crowd for the same seed", () => {
    const a = world(), b = world();
    expect([...recordsOf(a.stand.group).array]).toEqual([...recordsOf(b.stand.group).array]);
  });

  it("puts bank and rail people on the real ground", () => {
    const { bank, rail } = world();
    expect(bank.count).toBeGreaterThan(120);
    expect(rail.count).toBeGreaterThan(40);
    const a = recordsOf(bank.group).array;
    for (let o = 0; o < a.length; o += REC) expect(a[o + 1]).toBeCloseTo(ground(a[o], a[o + 2]), 4);
    const r = recordsOf(rail.group).array;
    for (let o = 0; o < r.length; o += REC) {
      expect(r[o + 1]).toBeCloseTo(1.5, 5);
      expect(r[o + 2]).toBeGreaterThan(0.2); // behind the barrier line
    }
    // Without a ground function the plane of the bank is used
    const { crowd } = world(), flat = crowd.fillBank({ ...BANK, base: [400, 0, 0] }, {});
    expect(flat.count).toBeGreaterThan(100);
  });

  it("draws flags and umbrellas using their actual carrier's build", () => {
    const { crowd, wet, stand, wing, bank, rail, step, see } = world();
    const carriers = new Map();
    for (const {group} of [stand, wing, bank, rail]) {
      const a = recordsOf(group).array;
      for (let i = 0; i < a.length; i += REC) {
        if (a[i+FLAGS] & (1024 | 4096)) carriers.set(a[i+4], (a[i+17] >> 15) & 7);
      }
    }
    wet.value = 1;
    step(1 / 30, 3);
    for (const [pattern, base] of [[/Crowd flags/, STAND.base], [/Crowd umbrellas/, WING.base]]) {
      see([base[0], base[1] + 5, base[2] - 20], base);
      const g = findMesh(crowd.group, pattern).geometry;
      const props = g.attributes.iA.data.array;
      const shown = new Set();
      for (let i = 0; i < g.instanceCount * REC; i += REC) {
        const code = carriers.get(props[i+4]);
        expect((props[i+17] >> 15) & 7).toBe(code);
        shown.add(code);
      }
      expect(shown.size).toBeGreaterThan(1);
    }
  });

  it("pins four banner hem vertices to the carriers across changes in hand span", () => {
    const { crowd, stand, see } = world();
    see([10, 5, -25], [10, 3, 0]);
    const g = findMesh(crowd.group, /Crowd banners/).geometry;
    const { iA, aUv, aPart, position } = g.attributes, props = iA.data.array;
    const people = recordsOf(stand.group).array, holders = [];
    for (let i = 0; i < people.length; i += REC) if (people[i + FLAGS] & 2048) holders.push(i);
    expect(g.instanceCount).toBeGreaterThan(0);
    expect(g.index.count / 3).toBeLessThanOrEqual(40);
    for (let n = 0; n < g.instanceCount; n++) {
      const p = n * REC;
      const pair = holders.filter(i => people[i + 4] === props[p + 4]);
      expect(pair).toHaveLength(2);
      expect(props[p + 5]).toBe(0.5);
      // Car proximity must be sampled at the same point for both holders.
      const seats = pair.map(i => {
        const dx = people[i + 13] - props[p + 13];
        expect(dx + (people[i + 5] - 0.5) * 1.905).toBeCloseTo(0, 4);
        expect(people[i + 7]).toBe(1);
        expect(people[i + FLAGS] & (256 | 512 | 1024 | 4096)).toBe(0); // no cup, child, flag or umbrella
        return dx;
      });
      // Local +x is the spectator's left, the opposite of seat order.
      for (const reach of [0.18, 0.21, 0.23, 0.26]) {
        const hem = [];
        for (let i = 0; i < position.count; i++) if (aUv.getY(i) === 0) {
          hem.push(position.getX(i) + aPart.getY(i) * (reach - 0.22));
        }
        for (const seat of seats) for (const side of [-1, 1]) {
          expect(Math.min(...hem.map(x => Math.abs(x + seat - side * reach)))).toBeLessThan(0.001);
        }
        for (let i = 1; i < hem.length; i++) expect(hem[i]).toBeGreaterThan(hem[i - 1]);
      }
    }
  });

  it("keeps every concession with its owner through a lens cut, evacuation and reset", () => {
    const { crowd, see, step } = world();
    const pairs = [[/near bodies/, /Crowd food and drink/], [/middle bodies/, /Crowd distant concessions/]];
    const check = (pos) => {
      step();
      see(pos, [10, 4, 5]);
      let servings = 0;
      for (const [people, meals] of pairs) {
        const body = findMesh(crowd.group, people).geometry;
        const prop = findMesh(crowd.group, meals).geometry;
        const a = body.attributes.iA.data.array, b = prop.attributes.iA.data.array;
        let count = 0;
        for (let i = 0; i < body.instanceCount * REC; i += REC) {
          const flags = a[i+FLAGS];
          if (!(flags & 256) || !(flags & 4)) continue;
          expect(flags & (1024 | 2048 | 4096)).toBe(0);
          const start = count++ * REC;
          expect(b.subarray(start, start + REC)).toEqual(a.subarray(i, i + REC));
        }
        expect(prop.instanceCount).toBe(count);
        servings += count;
      }
      expect(servings).toBeGreaterThan(0);
    };
    check([10,4,-11]);
    check([10,4,-45]);
    crowd.smashArea(10,3,-3,6);
    step(1/60, 100);
    check([10,4,-11]);
    crowd.restore();
    check([10,4,-11]);
  });

  it("has watertight indexed bodies within their triangle budgets, facing outward", () => {
    const { crowd } = world(), seen = {};
    crowd.group.traverse((o) => {
      if (!o.isMesh || !o.geometry.attributes.aPart) return;
      const key = /near bodies/.test(o.name) ? "near" : /middle bodies/.test(o.name) ? "mid" : / far/.test(o.name) ? "far" : o.name;
      seen[key] = o.geometry;
    });
    const tris = (k) => seen[k].index.count / 3;
    expect(tris("near")).toBeLessThanOrEqual(1050);
    expect(tris("mid")).toBeLessThanOrEqual(180);
    expect(tris("far")).toBeLessThanOrEqual(22);
    for (const g of Object.values(seen)) {
      const p = g.attributes.position, n = g.attributes.normal, idx = g.index.array;
      expect(Math.max(...idx)).toBeLessThan(p.count);
      for (const v of p.array) if (!Number.isFinite(v)) throw new Error("bad vertex");
      if (g === seen.far || Object.keys(seen).some((k) => /shadows/.test(k) && seen[k] === g)) continue; // shaped in the shader
      const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), m = new THREE.Vector3();
      let bad = 0;
      for (let i = 0; i < idx.length; i += 3) {
        a.fromBufferAttribute(p, idx[i]); b.fromBufferAttribute(p, idx[i + 1]); c.fromBufferAttribute(p, idx[i + 2]);
        b.sub(a); c.sub(a); b.cross(c);
        if (b.lengthSq() < 1e-14) continue;
        m.fromBufferAttribute(n, idx[i]);
        if (b.normalize().dot(m) < -0.05) bad++;
      }
      expect(bad).toBe(0);
    }
  });

  it("chooses near, middle and far bodies by distance and lens, within the budget", () => {
    const { crowd, see, step } = world();
    step();
    const close = see([10, 4, -11], [10, 4, 5]);
    expect(close.near).toBeGreaterThan(60);
    expect(close.near).toBeLessThanOrEqual(218);
    expect(close.triangles).toBeLessThan(330000);
    const across = see([10, 4, -45], [10, 4, 5]);
    expect(across.near).toBe(0);
    expect(across.mid).toBeGreaterThan(300);
    const far = see([10, 10, -320], [10, 4, 5]);
    expect(far.near + far.mid).toBe(0);
    expect(far.far).toBeGreaterThan(1000);
    expect(far.draws).toBeLessThanOrEqual(8);
    expect(far.triangles).toBeLessThan(40000);
    // A long lens brings the better bodies back
    expect(see([10, 10, -320], [10, 4, 5], 9).mid).toBeGreaterThan(300);
    // Looking away: nothing is copied for people behind the camera
    expect(see([10, 4, -11], [10, 4, -60]).near).toBe(0);
    expect(crowd.group.isLOD).toBe(true);
    expect(crowd.group.isGroup).toBeUndefined(); // three.js would not call update(camera) otherwise
  });

  it("draws the same crowd more simply on the lower steps and exactly as before on the high one", () => {
    const { crowd, see, step } = world();
    step();
    const view = [[10, 4, -20], [10, 4, 5]], high = see(...view);
    crowd.setDetail("medium"); step();
    const medium = see(...view);
    crowd.setDetail("low"); step();
    const low = see(...view);
    expect(medium.triangles).toBeLessThan(high.triangles);
    expect(low.triangles).toBeLessThan(medium.triangles * 0.8);
    expect(low.near + low.mid + low.far).toBeGreaterThan(100); // nobody goes home
    crowd.setDetail("high"); step();
    expect(see(...view)).toEqual(high);
  });

  it("draws fewer detailed people for a camera that rushes past, and all of them again when it stops or cuts", () => {
    const { crowd } = world();
    let t = 1000;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => t);
    const cam = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 3000);
    const run = (speed, seconds) => { // back and forth in front of the stand, ending in the middle
      const n = Math.round(seconds * 60);
      for (let i = 0; i <= n; i++) {
        t += 1000 / 60;
        cam.position.set(10 + ((i - n) / 60) * speed, 4, -14); cam.lookAt(cam.position.x, 4, 5); cam.updateMatrixWorld();
        crowd.group.update(cam);
      }
      return { ...crowd.stats };
    };
    const parked = run(0, 3), fast = run(60, 3);
    expect(parked.near).toBeGreaterThan(20);
    expect(fast.near).toBeLessThan(parked.near * 0.7);
    expect(fast.triangles).toBeLessThan(parked.triangles);
    expect(run(0, 3).near).toBe(parked.near);
    clock.mockRestore();
  });

  it("leaves the handrails of a stand out when they are too far away to see", () => {
    const { crowd, see } = world(), rails = [];
    crowd.group.traverse((o) => { if (o.name === "Stand stairs") rails.push(o); });
    expect(rails).toHaveLength(2);
    see([10, 4, -60], [10, 4, 5]);
    expect(rails.every((r) => r.visible)).toBe(true);
    see([10, 10, -420], [10, 4, 5]);
    expect(rails.some((r) => r.visible)).toBe(false);
    see([10, 10, -420], [10, 4, 5], 15); // a long lens
    expect(rails.every((r) => r.visible)).toBe(true);
  });

  it("shows mirrors the far bodies only and keeps the paint probe free of people", () => {
    const { crowd } = world();
    const visible = () => { const v = []; crowd.group.traverse((o) => { if (o.isMesh && o.visible && / far$/.test(o.name)) v.push(o); }); return v.length; };
    const cam = new THREE.PerspectiveCamera(30, 2, 0.1, 2000);
    cam.layers.set(29);
    cam.updateMatrixWorld();
    crowd.group.update(cam);
    expect(visible()).toBe(3); // two stands; the bank and the rail near it share one draw
    cam.fov = 90;
    crowd.group.update(cam);
    expect(visible()).toBe(0);
    cam.fov = 30;
    crowd.group.update(cam);
    expect(visible()).toBe(3);
    cam.fov = -90; // the faces of a THREE.CubeCamera
    crowd.group.update(cam);
    expect(visible()).toBe(0);
    crowd.group.traverse((o) => { if (o.isMesh && o.geometry.attributes.aPart && !/ far$/.test(o.name)) expect(o.userData.skipProbe).toBe(true); });
  });

  it("does not create objects while it runs", () => {
    const { crowd, step, wind } = world();
    const cam = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 3000), flat = new Float32Array(16).fill(-1);
    const run = (n) => {
      for (let i = 0; i < n; i++) {
        wind.value += 1 / 60;
        flat[0] = -60 + (i % 200) * 0.9; flat[1] = 1; flat[2] = -14; flat[3] = 55;
        crowd.setCars(flat, 1);
        crowd.update();
        cam.position.set(flat[0] - 6, 3, -14); cam.lookAt(flat[0] + 20, 3, 0); cam.updateMatrixWorld();
        crowd.group.update(cam);
      }
    };
    step(1 / 60, 5);
    run(600);
    globalThis.gc?.();
    const before = process.memoryUsage().heapUsed;
    run(6000);
    const grown = process.memoryUsage().heapUsed - before;
    // Boxed numbers of the interpreter only: far below one object per frame and block.
    expect(grown / 6000).toBeLessThan(globalThis.gc ? 400 : 6000);
  });

  it("passes cars, cheer, hush, shock and clear circles on, and ignores bad numbers", () => {
    const { crowd, cheer, step } = world();
    crowd.setCheer(-0.7); expect(cheer.value).toBeCloseTo(-0.7);
    crowd.setCheer(-9); expect(cheer.value).toBe(-1);
    crowd.setCheer(9); expect(cheer.value).toBe(1.5);
    crowd.setCheer(NaN); expect(cheer.value).toBe(0);
    crowd.setReaction({ shock: 0.5, panicPos: [1, 2, 3], panicRadius: 12, panicIntensity: 1.1 });
    crowd.setReaction({ slot: 1, panicPos: { x: 50, y: 0, z: 9 }, panicRadius: 9, panicIntensity: 0.6 });
    crowd.setReaction({ shock: NaN, panicRadius: Infinity, panicPos: [NaN, 0, 0] });
    const { react, cars, clear, carVel } = crowd.uniforms;
    expect(react.uCrowdShock.value).toBe(0.5);
    expect(react.uCrowdPanic.value.toArray()).toEqual([1, 2, 3, 12]);
    expect(react.uCrowdPanicAmt.value).toBe(1.1);
    expect(react.uCrowdPanic2.value.toArray()).toEqual([50, 0, 9, 9]);
    crowd.setClear(1, 0, 2, 5, 3, 0); expect(clear.value[0].toArray()).toEqual([1, 2, 5, 1]);
    crowd.setClear(NaN, 0, 2, 5, 1, 1); expect(clear.value[1].w).toBe(0);
    // Speeds come from the movement of each car, also when the caller sorts the list differently
    const f = new Float32Array(16);
    for (let i = 0; i < 40; i++) {
      const a = [i * 0.5, 0, 0, 30], b = [0, 0, 80 - i * 0.25, 15];
      f.set(i % 2 ? [...a, ...b] : [...b, ...a]);
      step(1 / 60);
      crowd.setCars(f, 2);
    }
    const first = cars.value[0].x > 1 ? 0 : 1;
    expect(carVel.value[first].x).toBeGreaterThan(24);
    expect(carVel.value[1 - first].z).toBeLessThan(-12);
    crowd.setCars(f, 0);
    for (const c of cars.value) expect(c.w).toBe(-1);
  });

  it("keeps wrecked seats empty until restore()", () => {
    const { crowd, stand, bank, rail, step, see } = world();
    const buf = recordsOf(stand.group), before = Float32Array.from(buf.array), at = [16, 3, -3];
    const n = crowd.smashArea(...at, 4);
    expect(n).toBeGreaterThan(10);
    expect(crowd.smashArea(...at, 4)).toBe(0); // already gone
    let changed = 0;
    for (let i = 0; i < before.length; i++) if (before[i] !== buf.array[i]) { changed++; expect(i % REC).toBe(FLAGS); }
    expect(changed).toBeGreaterThanOrEqual(n);
    step(1 / 60, 90);
    const mat = compile(findMesh(crowd.group, /near bodies/).material), evac = mat.uniforms.uCrowdEvac.value;
    expect(evac.some((e) => e.w > 0.98 && Math.abs(e.x - at[0]) < 1e-6)).toBe(true);
    see([10, 4, -11], [10, 4, 5]);
    crowd.restore();
    expect([...buf.array]).toEqual([...before]);
    step();
    expect(evac.every((e) => e.w === 0)).toBe(true);
    // Clustered open-air people: the shared far copy follows the venue's own records
    const units = [], b = recordsOf(bank.group), r = recordsOf(rail.group);
    crowd.group.children.forEach((o) => { if (o.isMesh && / far$/.test(o.name)) units.push(o.geometry.attributes.iA.data); });
    const shared = units.find((u) => u.array.length === b.array.length + r.array.length);
    expect(shared).toBeDefined();
    const k = Math.floor(r.array.length / REC / 2) * REC;
    const was = Float32Array.from(r.array);
    expect(crowd.smashArea(r.array[k], r.array[k + 1] + 0.8, r.array[k + 2], 2)).toBe(0); // no seats there, but the people leave
    expect(r.array.some((v, i) => v !== was[i])).toBe(true);
    expect([...shared.array]).toEqual([...b.array, ...r.array]);
    crowd.restore();
    expect([...shared.array]).toEqual([...b.array, ...r.array]);
    expect(crowd.smashArea(NaN, 0, 0, 4)).toBe(0);
    expect(crowd.smashArea(9999, 0, 9999, 4)).toBe(0);
  });

  it("shares one lit program at all distances, uses legal smoothsteps and gives other modules the same rules", () => {
    const { crowd } = world(), keys = new Set(), sources = new Set(), kinds = new Set(), lit = new Set();
    crowd.group.traverse((o) => {
      if (!o.isMesh || !o.geometry.attributes.aPart) return;
      keys.add(o.material.customProgramCacheKey());
      const sh = compile(o.material);
      sources.add(sh.vertexShader); sources.add(sh.fragmentShader);
      if (sh.uniforms.uCrowdKind) {
        kinds.add(sh.uniforms.uCrowdKind.value);
        lit.add(JSON.stringify([o.material.defines, sh.vertexShader, sh.fragmentShader]));
      }
      if (!/^Crowd shadows/.test(o.name)) for (const u of ["uWindTime", "uCrowdFlagPhase", "uCrowdCheer", "uCrowdCars", "uCrowdClear", "uCrowdZone", "uCrowdLod", "uCrowdAtlas"]) expect(sh.uniforms[u], u).toBeDefined();
      // Every uniform a program declares has a value
      for (const m of sh.vertexShader.matchAll(/uniform \w+ (uCrowd\w+|uWind\w+|uFlag\w+)/g)) expect(sh.uniforms[m[1]], m[1]).toBeDefined();
      if (sh.uniforms.uCrowdCars) expect(sh.uniforms.uCrowdCars).toBe(crowd.uniforms.cars);
      expect(sh.uniforms.uCrowdClear).toBe(crowd.uniforms.clear);
      expect(o.castShadow).toBe(false);
    });
    expect(kinds).toEqual(new Set([0, 1, 2, 3]));
    expect(lit.size).toBe(1);
    expect(crowd.slow).toHaveLength(1);
    expect(keys.size).toBe(2); // plus the small one for shadows on open ground
    for (const src of sources) for (const m of src.matchAll(/smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g)) expect(Number(m[1])).toBeLessThan(Number(m[2]));
    const other = { uniforms: {} };
    crowd.bind(other);
    for (const m of CROWD_GLSL.pars.matchAll(/uniform \w+ (\w+)/g)) expect(other.uniforms[m[1]], m[1]).toBeDefined();
    expect(CROWD_GLSL.clear).toContain("crowdGone");
    expect(crowd.glsl).toBe(CROWD_GLSL);
  });
});

function findMesh(root, re) {
  let hit = null;
  root.traverse((o) => { if (!hit && o.isMesh && re.test(o.name)) hit = o; });
  return hit;
}
