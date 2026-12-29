import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Sim } from "../public/js/sim.js";
import {
  buildWorldLayout, COLLIDER_KIND, COLLIDER_MAT, MAX_WORLD_COLLIDERS, MESH_BASE_Y,
  perimeterMeshHeight, perimeterSubdivisions,
} from "../public/js/world-colliders.js";

const wasm = new WebAssembly.Module(readFileSync(new URL("../../assets/practice/ar01.wasm", import.meta.url)));
const track = name => readFileSync(new URL("../../assets/tracks/" + name + "/track.bin", import.meta.url));
const mix = (a, b, t) => a + t * (b - a);

describe("catch fencing facing the grandstands", () => {
  it.each(["gp", "club", "rot-916938"])("covers the drawn posts without filling open sightlines on %s", name => {
    const { worldColliders, perimeterLayout: layout } = buildWorldLayout(track(name));
    expect(worldColliders.length).toBeLessThanOrEqual(MAX_WORLD_COLLIDERS);
    const rails = worldColliders.filter(c => c.kind === COLLIDER_KIND.ARMCO_RAIL && c.deformMax === .8)
      .map(c => ({ ...c, sin: Math.sin(c.yaw), cos: Math.cos(c.yaw) }));
    let bare = 0, wire = 0, missing = 0, filled = 0;
    for (const [i, run] of layout.runs.entries()) {
      const room = layout.meshRoom[i], levels = layout.railLevels[i];
      for (const [j, [a, b]] of run.entries()) {
        const steps = perimeterSubdivisions(a, b);
        for (let k = 0; k <= steps; k++) {
          const t = k / steps, x = mix(a[0], b[0], t), z = mix(a[2], b[2], t);
          const y = mix(levels[j], levels[j + 1], t);
          const h = perimeterMeshHeight(mix(room[j], room[j + 1], t));
          let top = -Infinity;
          for (const c of rails) {
            const dx = x - c.pos[0], dz = z - c.pos[2];
            if (Math.abs(dx * c.cos - dz * c.sin) <= c.half[0] &&
                Math.abs(dx * c.sin + dz * c.cos) <= c.half[2] && c.pos[1] - c.half[1] <= y + .001) {
              top = Math.max(top, c.pos[1] + c.half[1] - y);
            }
          }
          if (top + .001 < MESH_BASE_Y + h) missing++;
          if (h === 0) { bare++; if (top > 1.55) filled++; }
          if (h > 2) wire++;
        }
      }
    }
    expect(wire).toBeGreaterThan(500);
    expect(bare).toBeGreaterThan(0);
    expect({ missing, filled }).toEqual({ missing: 0, filled: 0 });
  });
});

function launchImpulse(sim, vx, vz, speed) {
  const p = sim.state().pos;
  const momentum = 712 * speed, bursts = Math.ceil(momentum / 13000);
  for (let i = 0; i < bursts; i++) {
    sim.applyCarContact(p[0], p[1] - .327, p[2], vx, 0, vz, 1, momentum / bursts, 9);
  }
}

// Use the shipping car, contacts and scenery. The controlled impulse launches it from
// the track side without relying on a particular kerb or a second car to lift its nose.
async function launch(name, bay, stand, { speed = 36, skew = 0, height = 2.45, from = 7, wet = false } = {}) {
  const bytes = track(name);
  const { worldColliders, perimeterLayout, standDefs } = buildWorldLayout(bytes);
  const sim = await Sim.instantiate(wasm);
  sim.loadTrack(bytes, wet);
  expect(sim.registerColliders(worldColliders)).toBe(worldColliders.length);
  expect(perimeterLayout.fullFlags[bay]).toBe(true);
  const [a, b] = perimeterLayout.railSpans[bay];
  const [x, y, z] = a.map((v, i) => (v + b[i]) / 2);
  const seat = worldColliders[standDefs[stand].blockId - 1];
  const sin = Math.sin(seat.yaw), cos = Math.cos(seat.yaw);
  const sign = Math.sign((seat.pos[0] - x) * sin + (seat.pos[2] - z) * cos);
  const nx = sign * sin, nz = sign * cos;
  const vx = nx * Math.cos(skew) - nz * Math.sin(skew);
  const vz = nz * Math.cos(skew) + nx * Math.sin(skew);
  const distance = from / Math.cos(skew);
  sim.setGridPose(x - vx * distance, y + height, z - vz * distance, Math.atan2(nx, nz) - skew);
  launchImpulse(sim, vx, vz, speed);
  let furthest = -Infinity, first, end, seatHit = false;
  // A glancing hit can slide across two panels, then roll through a joint after the first second.
  for (let i = 0; i < 2400; i++) {
    sim.step(0, 0, 0, 0);
    const car = sim.state();
    end = (car.pos[0] - x) * nx + (car.pos[2] - z) * nz;
    furthest = Math.max(furthest, end);
    for (const hit of sim.impacts()) {
      if (hit.colliderKind === COLLIDER_KIND.CAR) continue;
      first ??= hit.colliderKind;
      if (hit.colliderId === seat.id) seatHit = true;
    }
  }
  return { first, end, furthest, seatHit, hash: sim.stateHash() };
}

describe("airborne contact at 400 Hz", () => {
  it.each([["gp", 2240, 0], ["club", 505, 6], ["rot-916938", 1934, 4]])(
    "hits the mesh before panels or seats on %s", async (name, bay, stand) => {
      const result = await launch(name, bay, stand);
      expect(result.first).toBe(COLLIDER_KIND.ARMCO_RAIL);
      expect(result.seatHit).toBe(false);
      expect(result.furthest).toBeLessThan(0);
    });

  it.each([["gp", 2272], ["club", 908]])("keeps a sliding cabin in front of the next panel on wet %s", async (name, bay) => {
    const incident = () => launch(name, bay, 2, { speed: 96, skew: -.24, height: 2.60, from: 5.6, wet: true });
    const result = await incident();
    expect(result.first).toBe(COLLIDER_KIND.ARMCO_RAIL);
    expect(result.furthest).toBeLessThan(.8);
    expect(result.end).toBeLessThan(0);
    expect(result.seatHit).toBe(false);
    expect(await incident()).toEqual(result);
  });

  it("does not extend the barrier into the air above the wire", async () => {
    const result = await launch("gp", 2240, 0, { height: 5.9 });
    expect(result.first).toBe(COLLIDER_KIND.CONCRETE_WALL);
    expect(result.furthest).toBeGreaterThan(2);
    expect(result.seatHit).toBe(true);
  });
});

// Place isolated panels high above the GP ground to isolate top and free-end responses.
function panel(id, x0, x1, height) {
  return {
    id, kind: COLLIDER_KIND.ARMCO_RAIL, material: COLLIDER_MAT.STEEL, deformMax: .8,
    pos: [(x0 + x1) / 2, 100 + height / 2, 0], yaw: 0, half: [(x1 - x0) / 2, height / 2, .20],
  };
}

async function strike(panels, x, y, z, yaw, vx, vz) {
  const sim = await Sim.instantiate(wasm);
  sim.loadTrack(track("gp"));
  expect(sim.registerColliders(panels)).toBe(panels.length);
  sim.setGridPose(x, y + 100, z, yaw);
  const speed = Math.hypot(vx, vz);
  launchImpulse(sim, vx / speed, vz / speed, speed);
  const normals = [];
  for (let i = 0; i < 90; i++) {
    sim.step(0, 0, 0, 0);
    for (const hit of sim.impacts()) {
      if (hit.colliderKind === COLLIDER_KIND.ARMCO_RAIL) normals.push([...hit.worldNormal]);
    }
  }
  return { normals, position: [...sim.state().pos] };
}

describe("limits of a joint", () => {
  it("allows the floor to land on the next, lower panel after a side strike", async () => {
    const panels = [panel(1, -12, .08, 3.32), panel(2, -.08, 12, 3)];
    const { normals } = await strike(panels, -6.2, 3.715, -3.406, Math.PI / 2, 48, 24);
    expect(normals[0][2]).toBeLessThan(-.99);
    expect(normals[1][1]).toBeGreaterThan(.99);
  });

  it("does not turn a free corner into a side wall when the nose angle changes by .01 degrees", async () => {
    const run = angle => {
      const yaw = angle * Math.PI / 180, u = Math.sin(yaw), v = Math.cos(yaw);
      return strike([panel(1, 0, 12, 3.32)], -5 * u - .5 * v, 2, -5 * v + .5 * u, yaw, 64 * u, 64 * v);
    };
    const a = await run(59.96), b = await run(59.97);
    expect(a.normals.length).toBeGreaterThan(0);
    expect(b.normals.length).toBeGreaterThan(0);
    expect(Math.hypot(a.position[0] - b.position[0], a.position[2] - b.position[2])).toBeLessThan(.01);
  });
});
