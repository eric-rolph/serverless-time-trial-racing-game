import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { applyMeadowTurfShader, fnv1a64, parseTrack, smoothedCurvature, KERB_KAPPA } from "../public/js/track.js";
import { buildAmbience } from "../public/js/ambience.js";
import { BARKS, CARD, CELL_NAMES, HERBS, KINDS, MID_RINGS, NEAR_CARDS, RING, RINGS, footOf, growAll } from "../public/js/nature-grow.js";
import { FAR_SHEETS, SHAPES } from "../public/js/nature-far.js";
import { createForest, grownBy, handOver, HERB_KINDS, MID_CARDS, OWN_FROM, OWN_SHAPE, TREE_KINDS, WIRE_HIGH, WIRE_ROOM } from "../public/js/nature-trees.js";
import { TRUNK, fenceBetween } from "../public/js/nature-forest.js";
import { createGround, exclusions, skyOnGround, TONES } from "../public/js/nature-ground.js";
import { Lighting } from "../public/js/lighting.js";
import { MOODS } from "../public/js/track-moods.js";
import { COLLIDER_KIND } from "../public/js/world-colliders.js";

const HEAVY = 600_000;
const CIRCUITS = ["week-902651", "gp", "club"];
const load = (name) => {
  const b = readFileSync(new URL(`../../assets/tracks/${name}/track.bin`, import.meta.url));
  return parseTrack(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
};
const camera = (x, y, z, tx, ty, tz) => {
  const c = new THREE.PerspectiveCamera(62, 16 / 9, 0.1, 4000);
  c.position.set(x, y, z);
  c.lookAt(tx, ty, tz);
  c.updateMatrixWorld();
  return c;
};

/** A canvas that takes every call and shows nothing. */
const canvas = () => {
  const image = (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }), blend = () => ({ addColorStop() {} });
  const base = { createImageData: image, getImageData: (_x, _y, w, h) => image(w, h), createLinearGradient: blend, createRadialGradient: blend, measureText: () => ({ width: 20 }), createPattern: () => ({}) };
  return { width: 256, height: 256, getContext: () => new Proxy(base, { get: (t, k) => t[k] ?? (() => {}) }) };
};
beforeEach(() => { vi.stubGlobal("document", { createElement: canvas }); });
afterEach(() => { vi.unstubAllGlobals(); });

describe("trees grown by code", () => {
  const all = growAll();

  it("grows the same trees every time, and the far pictures were taken from exactly these", () => {
    let h = 7;
    for (const g of all) for (const d of [g.data, g.rings.data]) for (let i = 0; i < d.length; i += 5) h = (Math.imul(h, 31) + Math.round(d[i] * 200)) | 0;
    expect(h).toBe(SHAPES);
    for (const kind of TREE_KINDS) KINDS[kind].list.forEach((_, at) => {
      expect(Object.values(FAR_SHEETS).some((s) => s.list.some((e) => e[0] === kind && e[1] === at)), `${kind} ${at} has far pictures`).toBe(true);
    });
  });

  it("has several individuals of every tree, no two the same height and width", () => {
    for (const kind of ["spruce", "beech"]) expect(KINDS[kind].list.length).toBeGreaterThanOrEqual(4);
    for (const kind of TREE_KINDS) {
      expect(KINDS[kind].list.length).toBeGreaterThanOrEqual(2);
      const shapes = KINDS[kind].list.map((s) => `${s.seed}`);
      expect(new Set(shapes).size).toBe(shapes.length);
    }
    expect(HERB_KINDS).toEqual(Object.keys(HERBS));
  });

  it("keeps every card finite, inside the budget and on a known picture", () => {
    for (const g of all) {
      expect(g.n).toBeGreaterThan(0);
      expect(g.n).toBeLessThanOrEqual(NEAR_CARDS);
      for (let i = 0; i < g.n; i++) {
        const c = g.data.subarray(i * CARD, i * CARD + CARD);
        expect(c.every(Number.isFinite)).toBe(true);
        expect(c[3] >= 0 && c[3] < CELL_NAMES.length).toBe(true);
        expect(c[1]).toBeGreaterThan(-1);
        expect(c[1]).toBeLessThan(g.H * 1.1 + 0.8);
      }
    }
  });

  it("holds every spray on wood that leads back to the trunk", () => {
    for (const g of all) {
      if (g.herb) continue;
      const R = g.rings.data, chains = [[]];
      expect(g.rings.n).toBeLessThanOrEqual(RINGS);
      for (let i = 0; i < g.rings.n; i++) {
        const q = R.subarray(i * RING, i * RING + RING);
        expect(q.every(Number.isFinite)).toBe(true);
        expect(q[3]).toBeGreaterThan(0);
        expect(q[11] % 16).toBeLessThan(BARKS.length);
        chains.at(-1).push(q);
        if (q[11] >= 2048 && i + 1 < g.rings.n) chains.push([]);
      }
      const near = (p, list) => {
        let best = Infinity;
        for (const c of list) for (let i = 0; i + 1 < c.length; i++) {
          const a = c[i], b = c[i + 1], x = b[0] - a[0], y = b[1] - a[1], z = b[2] - a[2], t = Math.max(0, Math.min(1, (x * (p[0] - a[0]) + y * (p[1] - a[1]) + z * (p[2] - a[2])) / (x * x + y * y + z * z || 1)));
          best = Math.min(best, Math.hypot(p[0] - a[0] - x * t, p[1] - a[1] - y * t, p[2] - a[2] - z * t) - (a[3] + (b[3] - a[3]) * t));
        }
        return best;
      };
      // A bough's thick end lies in a piece of wood that stands already; a trunk's in the ground
      const held = chains.filter((c) => c[0][1] < 0.05), rest = chains.filter((c) => c[0][1] >= 0.05);
      expect(held.length).toBeGreaterThan(0);
      for (let more = true; more && rest.length;) { more = false; for (let i = rest.length - 1; i >= 0; i--) if (near(rest[i][0], held) < 0.15) { held.push(...rest.splice(i, 1)); more = true; } }
      expect(rest.length, `${g.kind} ${g.at}: boughs without a tree`).toBe(0);
      let loose = 0;
      for (let i = 0; i < g.n; i++) if (near(footOf(g.data, i), held) > 0.05) loose++;
      expect(loose, `${g.kind} ${g.at}: sprays in the air`).toBe(0);
      // No blunt ends: wood runs out thin, unless a storm took the top
      if (KINDS[g.kind].list[g.at].form !== "broken") for (const c of chains) expect(c.at(-1)[3], `${g.kind} ${g.at}`).toBeLessThan(0.05);
      for (const c of chains) for (let i = 1; i < c.length; i++) expect(c[i][3]).toBeLessThanOrEqual(c[i - 1][3] * 1.45);
    }
  });

  it("never draws a spray without the wood it hangs on, near by, far off or in between", () => {
    for (const g of all) {
      if (g.herb) continue;
      const R = g.rings.data, end = Math.min(1, MID_CARDS / g.n), wood = Math.min(1, MID_RINGS / g.rings.n);
      // way: 0 every card is drawn, 1 only those of the middle distance. The same sums as in the shaders
      for (const way of [0, 0.2, 0.4, 0.6, 0.8, 0.9, 1]) {
        const cards = 1 - (1 - end) * way, rings = 1 - (1 - wood) * way * way;
        let free = 0;
        for (let i = 0; i < g.n && (i + 0.5) / g.n < cards - (cards < 1 && way < 1 ? 0.02 : 0); i++) {
          const p = footOf(g.data, i);
          let best = Infinity;
          for (let k = 0; k + 1 < g.rings.n && (k + 0.5) / g.rings.n < rings; k++) {
            const a = k * RING, b = a + RING; if (R[a + 11] >= 2048) continue;
            const x = R[b] - R[a], y = R[b + 1] - R[a + 1], z = R[b + 2] - R[a + 2], t = Math.max(0, Math.min(1, (x * (p[0] - R[a]) + y * (p[1] - R[a + 1]) + z * (p[2] - R[a + 2])) / (x * x + y * y + z * z || 1)));
            best = Math.min(best, Math.hypot(p[0] - R[a] - x * t, p[1] - R[a + 1] - y * t, p[2] - R[a + 2] - z * t) - (R[a + 3] + (R[b + 3] - R[a + 3]) * t));
          }
          if (best > 0.05) free++;
        }
        expect(free, `${g.kind} ${g.at}, ${way} of the way`).toBe(0);
      }
    }
  });

  it("keeps the leaves of a crown when half its cards go: the others grow", () => {
    const area = (g, n) => { let a = 0; for (let i = 0; i < Math.min(n, g.n); i++) { const c = g.data.subarray(i * CARD); a += Math.hypot(c[4], c[5], c[6]) * Math.hypot(c[8], c[9], c[10]) * 2; } return a; };
    for (const g of all) if (!g.herb && g.n > MID_CARDS) {
      const share = MID_CARDS / g.n, wide = grownBy(share), long = 1 + (Math.min(wide, 1.35) - 1) * 0.4;
      expect((area(g, MID_CARDS) / area(g, g.n)) * wide * long, `${g.kind} ${g.at}`).toBeGreaterThan(0.6);
      expect(wide).toBeLessThan(2);
    }
  });
});

describe("the forest", () => {
  const plantSome = () => {
    const f = createForest();
    for (let i = 0; i < 40; i++) for (let j = 0; j < 40; j++) f.plant({ kind: TREE_KINDS[(i + j) % 5], use: "stand", r: (i * 7 % 10) / 10, x: i * 6 - 120, y: 0, z: j * 6 - 120, height: 18 + (i % 5) });
    return f.finish();
  };

  it("draws every tree either as cards or as a picture, and hands over without a gap", () => {
    const f = plantSome(), eye = camera(0, 1.5, 0, 0, 3, 60);
    f.focus(eye);
    const seen = f.seen();
    expect(seen.near).toBeGreaterThan(2);
    expect(seen.mid).toBeGreaterThan(20);
    // All of them are in the far mesh; its shader leaves out those that are near
    const far = f.group.children.filter((m) => m.name.startsWith("Trees far"));
    expect(far.reduce((n, m) => n + m.geometry.instanceCount, 0)).toBe(1600);
    expect(handOver(20)).toBeGreaterThan(handOver(5));
    // Near and middle ones go on for as long as the pictures are not whole
    const mid = f.group.children.find((m) => m.name === "Trees middle").userData.buffer.array;
    let most = 0;
    for (let i = 0; i < seen.mid; i++) most = Math.max(most, Math.hypot(mid[i * 12], mid[i * 12 + 2]));
    expect(most).toBeGreaterThan(handOver(18));
  });

  it("lets desert trees keep their shape longer, and only where no wood grows", () => {
    const grow = (extra) => { const f = createForest(); for (let i = 0; i < 40; i++) f.plant({ kind: i % 3 ? "juniper" : "pinyon", use: "stand", r: (i % 10) / 10, x: (i % 8) * 9 - 32, y: 0, z: 15 + Math.floor(i / 8) * 16, height: 4 }); if (extra) f.plant({ kind: extra, use: "stand", r: 0.5, x: 0, y: 0, z: 300, height: 20 }); f.finish(); const eye = camera(0, 1.7, 0, 0, 1.7, 100); f.focus(eye); f.focus(eye); return f; };
    const dry = grow(), wood = grow("pine");
    expect(dry.uniforms.uOwnFrom.value).toBe(OWN_FROM.dry);
    expect(wood.uniforms.uOwnFrom.value).toBe(OWN_FROM.wood);
    expect(dry.seen().near + dry.seen().mid).toBeGreaterThan(wood.seen().near + wood.seen().mid);
    const a = dry.group.children.find((m) => m.name === "Trees middle").userData.buffer.array; let most = 0;
    for (let i = 0; i < dry.seen().mid; i++) most = Math.max(most, Math.hypot(a[i * 12], a[i * 12 + 2]));
    expect(most).toBeGreaterThan(handOver(4) + 15);
  });

  it("keeps every tree in view for a lens of 7 degrees, as itself or as its picture, and few of them whole", () => {
    const f = createForest();
    for (let i = 0; i < 70; i++) for (let j = 0; j < 70; j++) f.plant({ kind: TREE_KINDS[(i + j) % 5], use: "stand", r: (i * 7 % 10) / 10, x: i * 5 - 175, y: 0, z: j * 5, height: 18 + (i % 5) });
    f.finish();
    const eye = camera(0, 9, -40, 0, 9, 200);
    eye.fov = 7; eye.updateProjectionMatrix();
    f.focus(eye); f.focus(eye);
    const seen = f.seen(), own = new Set(), end = f.uniforms.uOwn.value, planes = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(eye.projectionMatrix, eye.matrixWorldInverse));
    for (const [name, n] of [["Trees near", seen.near], ["Trees middle", seen.mid]]) { const a = f.group.children.find((m) => m.name === name).userData.buffer.array; for (let i = 0; i < n; i++) own.add(`${a[i * 12]},${a[i * 12 + 2]}`); }
    // As the shader has it: the picture is whole from (hand-over) metres on, 9 m earlier it begins
    const lens = Math.tan((7 * Math.PI) / 360) / 0.577; let neither = 0, inView = 0;
    for (const t of f.planted) {
      if (!planes.intersectsSphere(new THREE.Sphere(new THREE.Vector3(t.x, t.y + t.H / 2, t.z), 1))) continue; inView++;
      const d = Math.hypot(t.x - eye.position.x, t.z - eye.position.z, t.y + Math.min(t.H * 0.4, 6) - eye.position.y) * lens;
      if (!own.has(`${t.x},${t.z}`) && d < Math.min(handOver(t.H), end)) neither++;
    }
    expect(inView).toBeGreaterThan(100);
    expect(neither).toBe(0);
    expect(seen.near).toBeLessThanOrEqual(OWN_SHAPE.long[0]);
    expect(seen.near + seen.mid).toBeLessThanOrEqual(OWN_SHAPE.long[0] + OWN_SHAPE.long[1]);
  });

  it("turns, exchanges or trims what would grow through a fence, and leaves it out where nothing fits", () => {
    const f = createForest();
    for (const kind of [...TREE_KINDS, "bramble", "sage"]) for (let i = 0; i < 12; i++) {
      const room = 0.4 + i * 0.35, way = i * 1.7, id = f.plant({ kind, r: i / 12, x: i * 9, y: 0, z: 0, height: kind === "bush" ? 2.4 : 12, yaw: i, wire: [room, way] });
      if (id >= 0) expect(f.reach(id, way) + WIRE_ROOM, `${kind} ${i}`).toBeLessThanOrEqual(room + 1e-6);
      const there = f.plant({ kind, r: i / 12, x: i * 9, y: 0, z: 9, height: 12, yaw: i, wire: [room, way], must: true });
      expect(there).toBeGreaterThanOrEqual(0);
    }
  });

  it("allocates nothing and touches no material while driving", () => {
    const f = plantSome(), arrays = f.group.children.map((m) => m.geometry.attributes.iA.data.array), eye = camera(0, 1.5, 0, 0, 3, 60);
    const versions = f.group.children.map((m) => m.material.version);
    for (let i = 0; i < 50; i++) { eye.position.x = i; eye.updateMatrixWorld(); f.focus(eye); }
    f.group.children.forEach((m, i) => {
      expect(m.geometry.attributes.iA.data.array).toBe(arrays[i]);
      expect(m.material.version).toBe(versions[i]);
    });
  });

  it("shows fewer whole trees on the lower steps and the same again on the high one", () => {
    const f = plantSome(), eye = camera(0, 1.5, 0, 0, 3, 60), cards = () => { f.focus(eye); const s = f.seen(); return s.near + s.mid; };
    const high = cards();
    f.setDetail("medium"); const medium = cards();
    f.setDetail("low"); const low = cards();
    expect(medium).toBeLessThan(high);
    expect(low).toBeLessThan(medium);
    f.setDetail("high");
    expect(cards()).toBe(high);
  });

  it("leans a tree that was hit, in the cards and in its picture", () => {
    const f = plantSome();
    f.pose(3, 0.2, -0.1);
    const far = f.group.children.filter((m) => m.name.startsWith("Trees far")).map((m) => m.geometry.attributes.iA.data.array);
    expect(far.some((a) => { for (let i = 0; i < a.length; i += 12) if (Math.abs(a[i + 8] - 0.2) < 1e-6 && Math.abs(a[i + 9] + 0.1) < 1e-6) return true; return false; })).toBe(true);
  });

  it("gives the hills pictures of the same trees", () => {
    const f = createForest(), woods = f.pictures([{ kind: "spruce", use: "stand", x: 0, y: 0, z: 0, height: 24 }, { kind: "juniper", x: 9, y: 0, z: 0, height: 4 }]);
    expect(woods.children.length).toBe(2);
    for (const m of woods.children) expect(m.geometry.instanceCount).toBe(1);
  });
});

describe("how light falls on trees", () => {
  const shaders = () => {
    const f = createForest();
    for (const [i, kind] of ["spruce", "beech", "juniper", "fern"].entries()) f.plant({ kind, x: i * 9, y: 0, z: 0, height: 5 });
    f.finish();
    const out = {};
    f.group.traverse((o) => {
      if (!o.isMesh || !o.material.isMeshLambertMaterial) return;
      const s = { uniforms: {}, vertexShader: THREE.ShaderLib.lambert.vertexShader, fragmentShader: THREE.ShaderLib.lambert.fragmentShader };
      o.material.onBeforeCompile(s);
      out[o.name] = s;
    });
    return out;
  };

  it("gives every kind its own hue and brightness, near and in the pictures for the hills", () => {
    const f = createForest(), place = { x: 0, y: 0, z: 0, height: 12, tint: 0.5, light: 1.1 };
    for (const kind of ["beech", "spruce", "juniper"]) {
      const [hue, bright] = KINDS[kind].tone ?? [0, 1], t = f.planted[f.plant({ kind, ...place })];
      expect(t.tint).toBeCloseTo(0.5 + hue, 6);
      expect(t.light).toBeCloseTo(1.1 * bright, 6);
      const far = f.pictures([{ kind, ...place }]).children[0].geometry.attributes.iB.data.array;
      expect(far[6]).toBeCloseTo(t.tint, 5);
      expect(far[7]).toBeCloseTo(t.light, 5);
    }
    // A crown of broad leaves is darker than one leaf in the sun
    for (const kind of ["beech", "oak", "birch", "town", "bush"]) expect(KINDS[kind].tone[1]).toBeLessThan(0.8);
  });

  it("shades distant trees by themselves, because no shadow map does it there", () => {
    const all = shaders(), near = all["Trees near"], far = all["Trees far wood"];
    expect(near.vertexShader).toMatch(/smoothstep\(0\.32, 0\.55, tFar\)/);
    // The same span in which the shadow of a tree is moved off the tree
    expect(near.vertexShader).toMatch(/uTreeSun \* .*smoothstep\(0\.32, 0\.55, tFar\)/);
    expect(far.vertexShader).toMatch(/\* iB\.w, 1\.0\)/);
    for (const s of [near, far]) expect(s.fragmentShader).toContain("vTreeTint.a");
  });
});

describe("what grows round the circuits", () => {
  for (const name of CIRCUITS) {
    it(`${name}: every trunk that stops a car is drawn where it is hit, and no other tree stands in its way`, () => {
      const track = load(name), amb = buildAmbience(track, fnv1a64(track.bytes)), { forest, worldColliders, turf } = amb.userData;
      const byPlace = new Map(forest.planted.map((t, i) => [`${t.x.toFixed(2)},${t.z.toFixed(2)}`, i]));
      const trunks = worldColliders.filter((c) => c.kind === COLLIDER_KIND.TREE_TRUNK), solid = new Set();
      for (const c of trunks) {
        const id = byPlace.get(`${c.pos[0].toFixed(2)},${c.pos[2].toFixed(2)}`);
        expect(id, `tree at ${c.pos[0].toFixed(1)}, ${c.pos[2].toFixed(1)}`).toBeDefined();
        solid.add(id);
      }
      if (trunks.length) expect(solid.size).toBe(trunks.length);
      // Trees without a collider stand behind a fence or beyond the reach of cars
      const spans = amb.userData.layout?.perimeterLayout?.railSpans ?? amb.userData.perimeterSpans, fence = spans ? fenceBetween(track, spans) : null;
      let open = 0, loose = 0;
      forest.planted.forEach((t, i) => {
        if (solid.has(i) || t.H < 3.6) return;
        let d = Infinity;
        for (let k = 0; k < track.S; k++) d = Math.min(d, Math.hypot(track.center[k][0] - t.x, track.center[k][2] - t.z));
        if (d > 85) return;
        loose++;
        expect(d).toBeGreaterThan(14);
        if (fence && !fence.crossed(t.x, t.z, fence.nearest(t.x, t.z))) open++;
      });
      if (fence) expect(open / Math.max(1, loose)).toBeLessThan(0.02);
      expect(turf.fields.length).toBeGreaterThan(1);
      // No bough in a rail or through the wire, however the tree is turned: reckoned from its cards, not from the table it was planted by
      const { perimeterLayout } = amb.userData.layout, wires = fenceBetween(track, perimeterLayout?.railSpans); let through = 0, by = 0;
      const shapes = new Map(growAll().map((g) => [`${g.kind} ${g.at}`, g])), rows = [...Object.entries(KINDS), ...Object.entries(HERBS)].flatMap(([kind, k]) => k.list.map((_, at) => shapes.get(`${kind} ${at}`)));
      forest.planted.forEach((t, i) => {
        const wire = wires.apart(t.x, t.z, 6); if (!wire || solid.has(i)) return; by++;
        const g = rows[t.row], wx = Math.cos(wire[1]), wz = Math.sin(wire[1]), cy = Math.cos(t.yaw), sy = Math.sin(t.yaw); let far = 0;
        for (let c = 0; c < g.n; c++) { const o = c * CARD, d = g.data; for (const u of [0, 1]) { const y = (d[o + 1] + d[o + 5] * u - d[o + 7] * u * u) * t.k; if (y > WIRE_HIGH - 0.3) continue; for (const e of [-1, 1]) { const px = d[o] + d[o + 4] * u + e * d[o + 8], pz = d[o + 2] + d[o + 6] * u + e * d[o + 10]; far = Math.max(far, ((px * cy + pz * sy) * wx + (pz * cy - px * sy) * wz) * t.k); } } }
        if (far > wire[0]) through++;
      });
      if (perimeterLayout?.railSpans?.length) expect(by).toBeGreaterThan(20);
      expect(through, "trees and bushes through a fence").toBe(0);
    }, HEAVY);
  }

  it("draws trunks as thick as they are to a car", () => {
    expect(TRUNK).toEqual({ conifer: 0.145, broad: 0.195 });
  });
});

describe("the ground", () => {
  const track = load("week-902651"), kappa = smoothedCurvature(track);
  const make = () => createGround({ track, kappa, kerbKappa: KERB_KAPPA, seed: 5 });

  it("knows the distance from the asphalt at every corner of the land", () => {
    const g = make(), geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(track.verts, 3));
    g.measure(geo);
    const lane = geo.attributes.aLane;
    for (let i = 0; i < track.S; i++) {
      expect(lane.getX(4 * i + 1)).toBeLessThanOrEqual(0);
      expect(lane.getX(4 * i)).toBeGreaterThan(5.5);
      expect(lane.getX(4 * i)).toBeLessThanOrEqual(8);
      expect(lane.getY(4 * i + 1)).toBeGreaterThanOrEqual(0);
      expect(lane.getY(4 * i + 1)).toBeLessThanOrEqual(1);
    }
  });

  it("wears the inside of bends and the outside of their ends, and leaves long stretches whole", () => {
    const g = make(), worn = [...g.torn[0], ...g.torn[1]];
    expect(worn.filter((w) => w > 0.3).length / worn.length).toBeGreaterThan(0.04);
    expect(worn.filter((w) => w < 0.05).length / worn.length).toBeGreaterThan(0.4);
    expect(make().torn).toEqual(g.torn);
  });

  it("grows nothing where something stands", () => {
    const wall = { cx: 0, cz: 0, isCircle: false, cosY: Math.cos(0.4), sinY: Math.sin(0.4), hx: 5, hz: 1, boundR: Math.hypot(5, 1) };
    const hit = exclusions({ barriers: [wall], bollards: [{ x: 30, z: 0, r: 0.35 }] });
    expect(hit(0, 0)).toBe(true);
    expect(hit(4.4 * Math.cos(0.4), -4.4 * Math.sin(0.4))).toBe(true);
    expect(hit(0, 3)).toBe(false);
    expect(hit(30.5, 0)).toBe(false);
    expect(hit(30.5, 0, 0.3)).toBe(true);
    const g = make();
    g.plant({ blocked: (x, z) => Math.hypot(x - track.center[10][0], z - track.center[10][2]) < 30 });
    for (const f of g.fields) for (let i = 0; i < f.count; i++) { const [x, , z] = f.at(i); expect(Math.hypot(x - track.center[10][0], z - track.center[10][2])).toBeGreaterThanOrEqual(30); }
  });

  it("keeps shaded sand the colour of sand in all thirteen lights", () => {
    expect(MOODS.length).toBe(13);
    const linear = (tone, light) => tone.map((v, i) => v * light[i]), hue = (c) => { const [r, g, b] = c.map((v) => v ** (1 / 2.2)), max = Math.max(r, g, b), d = max - Math.min(r, g, b); return d === 0 ? 0 : max === r ? (60 * ((g - b) / d) + 360) % 360 : max === g ? 60 * ((b - r) / d) + 120 : 60 * ((r - g) / d) + 240; };
    const lighting = new Lighting(new THREE.Scene(), new THREE.Group());
    for (const mood of MOODS) {
      if (mood.base === "night") continue; // lamps, not a sky
      lighting.setMood({ ...mood, el: (mood.el[0] + mood.el[1]) / 2, az: 40 }); lighting.override = "today"; lighting.update(0);
      const { hemi } = lighting, el = Math.sin(((mood.el[0] + mood.el[1]) / 2) * Math.PI / 180), sky = skyOnGround(hemi.color.toArray(), el, mood.light.disc ?? 1);
      for (const [name, tone] of [["sand", TONES.moab.grass], ["paler sand", TONES.moab.stone], ["soil", TONES.alpine.earth]]) { const h = hue(linear(tone, sky)); expect(h, `${mood.key}: ${name}`).toBeGreaterThan(18); expect(h, `${mood.key}: ${name}`).toBeLessThan(48); }
      // Grey stone may take a little blue from the sky, but never green
      const [r, g, b] = linear(TONES.alpine.stone, sky); expect(g, `${mood.key}: gravel`).toBeLessThan(Math.max(r, b) * 1.01);
    }
  });

  it("leaves turf dull in the rain: a grey sky must not turn a lawn into concrete", () => {
    const wet = { value: 1 }, g = createGround({ track, kappa, kerbKappa: KERB_KAPPA, seed: 5, wet, textures: { turf: new THREE.Texture(), strip: new THREE.Texture() } }), mat = new THREE.MeshStandardMaterial();
    applyMeadowTurfShader(mat, { trackApron: true, wetnessUniform: wet });
    g.paint(mat, { apron: true });
    const s = { uniforms: {}, vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader };
    mat.onBeforeCompile(s);
    const gloss = s.fragmentShader.match(/float gGloss = mix\(([\d.]+), ([\d.]+), clamp\(uTurfWetness/);
    expect(Number(gloss[2])).toBeLessThan(0.15);
    expect(Number(gloss[2])).toBeGreaterThan(Number(gloss[1]));
    const sheen = s.fragmentShader.match(/float tDewAmt = \(([\d.]+) \+ ([\d.]+) \* clamp\(uTurfWetness/);
    expect(Number(sheen[2])).toBeLessThan(0.04);
  });

  it("picks only the patches near the camera and in view, always from the same memory", () => {
    const g = make();
    g.plant({});
    const c = track.center[20], t = track.tangent[20], eye = camera(c[0], c[1] + 1.1, c[2], c[0] + t[0] * 20, c[1] + 1, c[2] + t[2] * 20), turf = g.fields.find((f) => f.mesh.name === "Grass verge"), buffer = turf.mesh.geometry.attributes.iA.data.array;
    g.focus(eye);
    expect(turf.seen).toBeGreaterThan(50);
    expect(turf.seen).toBeLessThan(turf.count / 10);
    for (let i = 0; i < turf.seen; i++) expect(Math.hypot(buffer[i * 12] - c[0], buffer[i * 12 + 2] - c[2])).toBeLessThan(29);
    const high = turf.seen;
    g.setDetail("low"); g.focus(eye);
    expect(turf.seen).toBeLessThan(high);
    g.setDetail("high"); g.focus(eye);
    expect(turf.seen).toBe(high);
    expect(turf.mesh.geometry.attributes.iA.data.array).toBe(buffer);
    expect(() => g.focus({ position: new THREE.Vector3() })).not.toThrow();
  });
});
