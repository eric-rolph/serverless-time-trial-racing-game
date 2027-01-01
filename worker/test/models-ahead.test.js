import { readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import * as THREE from "../public/vendor/three.module.js";

// What the worker hands over must be what the page would have made itself, byte for byte.
const file = Uint8Array.from(readFileSync(new URL("../../assets/tracks/gp/track.bin", import.meta.url)));
let sent, transferred;

beforeAll(async () => {
  // as in a worker: there is no document
  vi.stubGlobal("self", { postMessage: (data, give) => { transferred = give; sent = structuredClone(data, { transfer: give }); } });
  await import("../public/js/camp-worker.js");
  self.onmessage({ data: { track: file.buffer.slice(0) } });
}, 120_000);
afterAll(() => vi.unstubAllGlobals());

const bytes = (a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength);
const sameGeometry = (a, b) => {
  expect(Object.keys(a.attributes)).toEqual(Object.keys(b.attributes));
  for (const [name, x] of Object.entries(a.attributes)) {
    const y = b.attributes[name];
    expect([x.array.constructor, x.itemSize, x.normalized], name).toEqual([y.array.constructor, y.itemSize, y.normalized]);
    expect(bytes(x.array).equals(bytes(y.array)), name).toBe(true);
  }
  if (a.index || b.index) expect([a.index.array.constructor, bytes(a.index.array).equals(bytes(b.index.array))]).toEqual([b.index.array.constructor, true]);
  expect([a.boundingBox, a.boundingSphere]).toEqual([b.boundingBox, b.boundingSphere]);
};

it("sends arrays without an error and hands their memory over", () => {
  expect(sent.error).toBeUndefined();
  expect(sent.templates.size).toBeGreaterThan(50);
  expect(transferred.length).toBeGreaterThan(300);
});

it("gives the vehicles that the page would build, once each", async () => {
  const { takeVehicles, vehicleGeometry, VEHICLE_KINDS } = await import("../public/js/rescue-models.js");
  const own = VEHICLE_KINDS.map((k) => [vehicleGeometry(k, { skinned: true }), vehicleGeometry(k)]);
  takeVehicles(structuredClone(sent.vehicles));
  VEHICLE_KINDS.forEach((k, i) => {
    const given = [vehicleGeometry(k, { skinned: true }), vehicleGeometry(k)];
    given.forEach((g, n) => sameGeometry(g, own[i][n]));
    sameGeometry(vehicleGeometry(k, { skinned: true }), own[i][0]); // the second one is built here, and is another object
  });
}, 120_000);

it("builds the same venues from them, and makes none of the models again", async () => {
  const base = {
    createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }), getImageData: (x, y, w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    createLinearGradient: () => ({ addColorStop() {} }), createRadialGradient: () => ({ addColorStop() {} }), measureText: () => ({ width: 20 }), createPattern: () => ({}),
  };
  const ctx = new Proxy(base, { get: (t, p) => (p in t ? t[p] : () => {}) });
  vi.stubGlobal("document", { createElement: () => ({ width: 256, height: 256, getContext: () => ctx }) });
  const { buildRaceDaySections } = await import("../public/js/race-day-world.js");
  const { buildWorldLayout } = await import("../public/js/world-colliders.js");
  const { fnv1a64, parseTrack } = await import("../public/js/track.js");
  const build = (made) => {
    const track = parseTrack(file.buffer), asked = [];
    const parts = buildRaceDaySections(buildWorldLayout(track, fnv1a64(track.bytes)), { value: 0 }, { value: new THREE.Vector3() }, { value: 0 }, track, "APEX CIRCUIT", made && { models: () => made });
    for (let answer; ;) {
      const step = parts.next(answer);
      if (step.done) return [step.value, asked.length];
      if (step.value.wait) { asked.push(1); answer = step.value.wait; } else answer = undefined;
    }
  };
  const made = structuredClone(sent), before = made.templates.size;
  const [own, never] = build(null), [given, once] = build(made);
  expect([never, once]).toEqual([0, 1]);
  expect(made.templates.size).toBe(before); // nothing was missing
  const list = (world) => { const out = []; world.traverse((o) => { if (o.geometry) out.push(o); }); return out; };
  const a = list(own.group), b = list(given.group);
  expect(b.map((o) => o.name)).toEqual(a.map((o) => o.name));
  expect(a.length).toBeGreaterThan(30);
  a.forEach((o, i) => { if (/^(Venue|RV)/.test(o.name)) { o.geometry.computeBoundingSphere(); b[i].geometry.computeBoundingSphere(); } sameGeometry(b[i].geometry, o.geometry); });
}, 120_000);
