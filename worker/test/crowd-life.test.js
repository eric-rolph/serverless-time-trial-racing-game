import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { parseTrack } from "../public/js/track.js";
import { buildAmbience } from "../public/js/ambience.js";
import { CrowdLife, CROWD_LIFE_LIMITS } from "../public/js/crowd-life.js";
import { RaceEffects } from "../public/js/effects.js";
import { Lighting } from "../public/js/lighting.js";

// The living crowd on the real circuits: scenes, crash response, race events, budgets and long-run hygiene.

const TRACKS = ["gp", "club", "week-902651"];
const DT = 1 / 60;
const IDLE = 0, HANDS_HEAD = 17; // A_IDLE and A_HANDS_HEAD in crowd-life.js
const CUP = 3, TRAY = 6; // P_CUP and P_TRAY
const worlds = {};

function makeCanvasStub() {
  const base = {
    createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    getImageData: (_x, _y, w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
    measureText: () => ({ width: 20 }),
    createPattern: () => ({}),
  };
  const ctx = new Proxy(base, {
    get(target, prop) {
      if (prop in target) return target[prop];
      return () => {};
    },
  });
  return { width: 256, height: 256, getContext: () => ctx };
}

beforeAll(() => {
  vi.stubGlobal("document", { createElement: () => makeCanvasStub() });
  for (const name of TRACKS) {
    const buf = readFileSync(new URL(`../../assets/tracks/${name}/track.bin`, import.meta.url));
    const track = parseTrack(Uint8Array.from(buf).buffer);
    worlds[name] = { track, amb: buildAmbience(track), line: centreLine(track) };
  }
}, 60_000);

afterAll(() => vi.unstubAllGlobals());

// ---------------------------------------------------------------- helpers
/** Records what the marshals do and keeps the same 0..1 fire strength as effects.js. */
function fakeEffects() {
  return {
    strength: 1, sprays: [],
    emitExtinguisherSpray(p, d, s, groundY) {
      this.sprays.push({ x: p.x, y: p.y, z: p.z, dx: d.x, dy: d.y, dz: d.z, groundY });
      return 6;
    },
    suppressWorldFire(id, amount) { this.strength = Math.max(0, this.strength - amount); return this.strength; },
  };
}

function rig(name = "gp", { seed = 7, effects = fakeEffects(), T = THREE } = {}) {
  const { track, amb, line } = worlds[name];
  const scene = new THREE.Scene();
  const cl = new CrowdLife({ scene, ambience: amb, THREE: T, seed, effects });
  const ctx = {
    carPos: new THREE.Vector3(0, 0, 0), carSpeed: 0,
    camPos: new THREE.Vector3(0, 3, 0), camFwd: new THREE.Vector3(0, 0, -1),
    caution: false, flagMode: 0, paused: false, rivals: null,
  };
  return { cl, ctx, scene, effects, amb, track, line, ground: amb.userData.sampleGroundHeight };
}

function run(cl, ctx, sec, onFrame = null, dt = DT) {
  const n = Math.round(sec / dt);
  for (let i = 0; i < n; i++) {
    cl.update(dt, ctx);
    if (onFrame && onFrame((i + 1) * dt) === false) return (i + 1) * dt;
  }
  return sec;
}

/** Only the scene under test plays. */
function noDirector(cl) { cl._dirTimer = 1e9; cl._pitCd = 1e9; }

function lookAt(ctx, from, at) {
  ctx.camPos.copy(from);
  ctx.camFwd.copy(at).sub(from).normalize();
}

/** Stand coordinates [along the front, distance behind the front wall]. */
function standXZ(st, p) {
  const dx = p.x - st.base[0], dz = p.z - st.base[2];
  return [dx * st.right[0] + dz * st.right[2], dx * st.fwdOut[0] + dz * st.fwdOut[2]];
}
function standPoint(st, along, back, up = 0) {
  return new THREE.Vector3(
    st.base[0] + st.right[0] * along + st.fwdOut[0] * back,
    st.base[1] + up,
    st.base[2] + st.right[2] * along + st.fwdOut[2] * back,
  );
}
function trackGap(track, p) {
  let best = Infinity, w = 10;
  for (let i = 0; i < track.center.length; i++) {
    const d = Math.hypot(p.x - track.center[i][0], p.z - track.center[i][2]);
    if (d < best) { best = d; w = track.width[i] ?? 10; }
  }
  return best - w * 0.5;
}

const typeOf = (name) => CROWD_LIFE_LIMITS.vignettes.indexOf(name);
const sceneOf = (cl, name) => cl._vigs.find((v) => v.active && v.type === typeOf(name));
const castOf = (cl, v) => Array.from(v.a).filter((i) => i >= 0).map((i) => cl._actors[i]);
const activeActors = (cl) => cl._actors.filter((a) => a.active);
const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
/** Cosine between where `a` faces and the direction to `b`. */
const facing = (a, b) => (Math.sin(a.yaw) * (b.x - a.x) + Math.cos(a.yaw) * (b.z - a.z)) / (flat(a, b) || 1);
const mesh = (cl, name) => cl.root.children.find((m) => m.name === "Crowd life " + name);
/** Height of the drawn head above the actor's feet. */
const headUp = (cl, a) => mesh(cl, "heads").instanceMatrix.array[a.i * 16 + 13] - a.y;

/** Centre line as a distance-parametrised loop. */
function centreLine(track) {
  const P = track.center.map((c) => new THREE.Vector3(c[0], c[1], c[2]));
  const cum = [0];
  for (let i = 1; i <= P.length; i++) cum.push(cum[i - 1] + P[i % P.length].distanceTo(P[i - 1]));
  const len = cum[P.length];
  return {
    len,
    at(d, out) {
      d = ((d % len) + len) % len;
      let lo = 0, hi = P.length;
      while (lo < hi - 1) { const m = (lo + hi) >> 1; if (cum[m] <= d) lo = m; else hi = m; }
      return out.copy(P[lo]).lerp(P[(lo + 1) % P.length], (d - cum[lo]) / Math.max(1e-6, cum[lo + 1] - cum[lo]));
    },
  };
}
const _ahead = new THREE.Vector3();
/** Put car and cockpit camera `d` metres into the lap. */
function drive(ctx, line, d, speed) {
  line.at(d, ctx.carPos);
  line.at(d + 4, _ahead);
  ctx.carSpeed = speed;
  ctx.camPos.copy(ctx.carPos);
  ctx.camPos.y += 1.1;
  ctx.camFwd.copy(_ahead).sub(ctx.carPos).normalize();
}

function nonFinite(cl) {
  let bad = 0;
  for (const m of cl.root.children) {
    const arr = m.instanceMatrix.array;
    for (let i = 0; i < arr.length; i++) if (!Number.isFinite(arr[i])) bad++;
  }
  for (const a of activeActors(cl)) if (![a.x, a.y, a.z, a.yaw, a.lift].every(Number.isFinite)) bad++;
  return bad;
}

/** Objects and array slots reachable from the module's own state (not three.js, the ambience or borrowed car positions). */
function footprint(cl) {
  const skip = new Set(["_T", "_amb", "_effects", "_root", "_body", "_propMesh", "_materials", "_bodyMat", "_propMat", "_balloonMat", "_rivals", "_ncPos"]);
  const seen = new Set();
  const stack = [cl];
  let slots = 0;
  while (stack.length) {
    const o = stack.pop();
    if (!o || typeof o !== "object" || seen.has(o)) continue;
    seen.add(o);
    if (ArrayBuffer.isView(o)) { slots += o.length; continue; }
    if (o instanceof Map || o instanceof Set) { slots += o.size; continue; }
    if (Array.isArray(o)) slots += o.length;
    for (const k of Object.keys(o)) if (!(o === cl && skip.has(k))) stack.push(o[k]);
  }
  return { objects: seen.size, slots };
}

/** Stands with the camera on the track side, a settled crowd and a devastating hit on the barrier. */
function crashAtStand(name, si, along, back = -0.4) {
  const r = rig(name, { seed: 31 + si });
  const st = r.amb.userData.crowdStands[si];
  const pos = standPoint(st, along, back, 0.4);
  r.ctx.carPos.copy(standPoint(st, along, back - 2.2, 0.5));
  lookAt(r.ctx, standPoint(st, along + 6, -11, 2.4), pos);
  run(r.cl, r.ctx, 8);
  const watching = activeActors(r.cl);
  const crash = () => {
    r.cl.notify("crash", { pos: pos.clone(), severity: 1.3, colliderKind: 2, nearStand: true, devastating: true, byPlayer: true });
    const fire = pos.clone();
    fire.x -= st.fwdOut[0] * 0.6; fire.z -= st.fwdOut[2] * 0.6;
    fire.y = r.ground(fire.x, fire.z);
    r.cl.notify("fire", { id: 1, pos: fire, radius: 3.9, durationSec: 90 });
    return fire;
  };
  return { ...r, st, pos, crash, watching };
}

function trackStands() {
  const out = [];
  for (const name of TRACKS) worlds[name].amb.userData.crowdStands.forEach((st, si) => out.push({ name, si, st }));
  return out;
}

// ---------------------------------------------------------------- tests
describe("CrowdLife contract and budgets", () => {
  it("exposes the root group, stats and limits, and costs nothing until somebody is on screen", () => {
    const { cl, ctx, scene } = rig();
    expect(cl.root.name).toBe("Crowd life");
    expect(cl.root.parent).toBe(scene);
    expect(cl.stats).toMatchObject({
      activeActors: 0, activeVignettes: 0, lastVignette: "", vignettesStarted: 0, vignettesCompleted: 0,
      fightsResolved: 0, marshalDispatches: 0, fires: 0,
    });
    expect(CROWD_LIFE_LIMITS.bodyMeshes + CROWD_LIFE_LIMITS.propMeshes).toBeLessThanOrEqual(20);
    expect(cl.root.children).toHaveLength(CROWD_LIFE_LIMITS.bodyMeshes + CROWD_LIFE_LIMITS.propMeshes);
    expect(cl.materials.length).toBeLessThanOrEqual(3);
    let lights = 0;
    cl.root.traverse((o) => { if (o.isLight) lights++; });
    expect(lights).toBe(0);

    cl.update(DT, { ...ctx, paused: true });
    expect(cl.root.children.some((m) => m.visible)).toBe(false);
    run(cl, ctx, 10);
    expect(cl.stats.activeActors).toBeGreaterThan(5);
    expect(cl.stats.vignettesStarted).toBeGreaterThan(2);
    expect(CROWD_LIFE_LIMITS.vignettes).toContain(cl.stats.lastVignette);
    expect(cl.stats.drawCalls).toBe(cl.root.children.filter((m) => m.visible).length);
    expect(cl._body.every((m) => m.visible)).toBe(true);
    // Turn away from everyone: no body part costs a draw call
    ctx.camPos.set(0, 3, 400);
    ctx.camFwd.set(0, 0, 1);
    cl.update(DT, ctx);
    expect(cl._body.filter((m) => m.visible).map((m) => m.name)).toEqual([]);
  });

  it("receives but never casts shadows once Lighting has set its flags", () => {
    const { cl, scene } = rig();
    const control = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    scene.add(control);
    Lighting.prototype._applyShadowFlags.call({ scene });
    expect(control.castShadow).toBe(true);
    expect(cl.root.children.filter((m) => m.castShadow).map((m) => m.name)).toEqual([]);
    expect(cl.root.children.every((m) => m.receiveShadow)).toBe(true);
  });

  it("freezes when paused and re-staffs an empty stand with settle()", () => {
    const { cl, ctx } = rig();
    run(cl, ctx, 6);
    const before = mesh(cl, "torsos").instanceMatrix.array.slice();
    ctx.paused = true;
    run(cl, ctx, 1);
    expect(mesh(cl, "torsos").instanceMatrix.array).toEqual(before);
    cl.reset();
    run(cl, ctx, 1);
    expect(activeActors(cl)).toHaveLength(0);
    cl.settle(ctx, 600);
    expect(activeActors(cl).length).toBeGreaterThan(10);
    expect(ctx.paused).toBe(true);
  });
});

describe("CrowdLife determinism", () => {
  /** Every scene start with its time, then where everybody stands after 40 s. */
  const show = (seed, before = null) => {
    const { cl, ctx } = rig("gp", { seed });
    before?.(cl, ctx);
    const out = [];
    let started = cl.stats.vignettesStarted;
    run(cl, ctx, 40, (t) => {
      if (cl.stats.vignettesStarted === started) return;
      started = cl.stats.vignettesStarted;
      out.push(`${t.toFixed(2)} ${cl.stats.lastVignette}`);
    });
    for (const a of activeActors(cl)) out.push([a.i, a.role, a.x, a.y, a.z, a.yaw].join(" "));
    return out;
  };

  it("repeats itself for a seed, differs between seeds, and plays a new show after every restart", () => {
    const first = show(11);
    expect(first.length).toBeGreaterThan(15);
    expect(show(11)).toEqual(first);
    expect(show(12)).not.toEqual(first);
    const once = show(11, (cl) => cl.reset()), twice = show(11, (cl) => { cl.reset(); cl.reset(); });
    expect(once).not.toEqual(first);
    expect(twice).not.toEqual(once);
    // Still reproducible after a session with a crash in it
    const session = (cl, ctx) => {
      run(cl, ctx, 12);
      cl.notify("crash", { pos: new THREE.Vector3(0, 0.5, -16), severity: 1.2, nearStand: true, devastating: true });
      run(cl, ctx, 5);
      cl.reset();
    };
    expect(show(11, session)).toEqual(show(11, session));
  });
});

describe("CrowdLife scenes", () => {
  it("lets go of a balloon that climbs 60 m and vanishes while a parent comforts the child", () => {
    const { cl, ctx, amb } = rig();
    noDirector(cl);
    const fan = new THREE.Vector3(...amb.userData.raceDaySites.fanZones[0].pos);
    lookAt(ctx, fan.clone().add(new THREE.Vector3(0, 3, 16)), fan);
    expect(cl.triggerVignette("balloon", fan)).toBe(true);
    const v = sceneOf(cl, "balloon");
    const [kid, parent] = castOf(cl, v);
    const balloon = cl._props[v.p[0]];
    let releasedAt = 0, y0 = 0, top = 0, lastY = -Infinity, fell = 0, tears = Infinity, hug = Infinity;
    run(cl, ctx, 60, (t) => {
      if (!releasedAt) {
        if (balloon.owner === kid.i) { expect(flat(balloon, kid)).toBeLessThan(1); return; }
        releasedAt = t;
        y0 = balloon.y;
      }
      if (!balloon.active) return false;
      if (balloon.y < lastY - 1e-6) fell++;
      lastY = balloon.y;
      top = Math.max(top, balloon.y - y0);
      expect(cl.stats.balloonsAirborne).toBe(1);
      // hands (frame slots 48 and 60) to the face (frame 36)
      tears = Math.min(tears, Math.hypot(kid.fr[57] - kid.fr[45], kid.fr[58] - kid.fr[46], kid.fr[59] - kid.fr[47]));
      if (kid.active && parent.active) hug = Math.min(hug, flat(kid, parent));
    });
    expect(releasedAt).toBeGreaterThan(2);
    expect(top).toBeGreaterThan(55);
    expect(fell).toBe(0);
    expect(balloon.active).toBe(false);
    expect(tears).toBeLessThan(0.3);
    expect(hug).toBeLessThan(0.6);
    run(cl, ctx, 20);
    expect(cl.stats.balloonsAirborne).toBe(0);
    expect(sceneOf(cl, "balloon")).toBeUndefined();
    expect(cl.stats.vignettesCompleted).toBe(1);
  });

  it("has security break up a scuffle and walk one of the two away, in the stands and in a fan zone", () => {
    const { amb } = worlds.gp;
    const main = amb.userData.crowdStands[0];
    const places = [standPoint(main, main.aisleXs[2], 3, 2), new THREE.Vector3(...amb.userData.raceDaySites.fanZones[0].pos)];
    for (const [k, place] of places.entries()) {
      const { cl, ctx } = rig();
      noDirector(cl);
      lookAt(ctx, new THREE.Vector3(place.x, 4, place.z + 18), place);
      expect(cl.triggerVignette("scuffle", place)).toBe(true);
      const v = sceneOf(cl, "scuffle");
      const [a, b, guard] = castOf(cl, v);
      const fighting = a.act;
      const start = { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 };
      expect(facing(a, b)).toBeGreaterThan(0.95);
      expect(facing(b, a)).toBeGreaterThan(0.95);
      expect(flat(guard, start)).toBeGreaterThan(k ? 8 : 6);
      let closest = Infinity, back = Infinity;
      const took = run(cl, ctx, 60, () => {
        closest = Math.min(closest, flat(guard, start));
        if (v.phase === 4 && v.t > 1) back = Math.min(back, facing(guard, start));
        return v.active;
      });
      expect(took).toBeLessThan(45);
      expect(closest).toBeLessThan(1.6);
      expect(back).toBeGreaterThan(0.5); // faces the pair while separating them
      expect(cl.stats.securityDispatches).toBe(1);
      expect(cl.stats.fightsResolved).toBe(1);
      expect(Math.max(flat(a, start), flat(b, start))).toBeGreaterThan(5);
      expect(flat(guard, start)).toBeGreaterThan(3);
      for (const p of [a, b]) if (p.active) expect(p.act).not.toBe(fighting);
    }
  });

  it("seats late arrivals in places the shader crowd left empty", () => {
    let seated = 0;
    for (let seed = 1; seed <= 6; seed++) {
      const { cl, ctx, amb } = rig("gp", { seed });
      noDirector(cl);
      const st = amb.userData.crowdStands[0];
      const aisle = standPoint(st, st.aisleXs[seed % st.aisleXs.length], 4, 2);
      lookAt(ctx, new THREE.Vector3(aisle.x, 4, aisle.z + 22), aisle);
      if (!cl.triggerVignette("late", aisle)) continue;
      const v = sceneOf(cl, "late");
      const cast = castOf(cl, v);
      run(cl, ctx, 60, () => v.active && v.f[0] < 5);
      expect(flat(cast[0], cast[1])).toBeGreaterThan(0.4);
      for (const a of cast) {
        const [along, back] = standXZ(st, a);
        const row = Math.floor(back / st.stepD);
        const free = st.group ? amb.userData.crowdStands[0].emptySeats : [];
        expect(Math.min(...free.filter((s) => s.row === row).map((s) => Math.abs(s.x - along)))).toBeLessThan(0.05);
        seated++;
      }
    }
    expect(seated).toBeGreaterThanOrEqual(6);
  });

  it("never stands two people in the same place while a parked driver watches for ten minutes", () => {
    let seconds = 0;
    for (const seed of [104729, 209458]) {
      const { cl, ctx, amb } = rig("gp", { seed });
      const st = amb.userData.crowdStands[0];
      ctx.carPos.copy(standPoint(st, 0, -16));
      lookAt(ctx, standPoint(st, 0, -16, 3), standPoint(st, 0, 0, 2));
      let frame = 0;
      run(cl, ctx, 300, () => {
        if (frame++ % 30) return;
        const still = activeActors(cl).filter((a) => a.attachTo < 0 && !a.moving);
        for (let i = 0; i < still.length; i++) {
          for (let j = i + 1; j < still.length; j++) {
            const a = still[i], b = still[j];
            if (a.vig === b.vig && a.vig >= 0) continue; // hugging, scuffling
            if (flat(a, b) < 0.3 && Math.abs(a.y - b.y) < 0.5) { seconds += 0.5; return; }
          }
        }
      });
      expect(cl.stats.vignettesCompleted).toBeGreaterThan(20);
    }
    expect(seconds).toBeLessThan(6);
  });
});

describe("CrowdLife at race speed", () => {
  it("lets a driver at 45 m/s see things happen, not just people waiting for their cue", () => {
    // The moment each scene is about: balloon slips, shove, drink handed over, drink spilled, hat gone
    const moments = ["balloon", "scuffle", "vendor", "spill", "hat"].map(typeOf);
    for (const name of ["gp", "club"]) {
      const seen = new Map();
      let played = 0, withHero = 0, frames = 0;
      for (const seed of [7919, 15838, 23757]) {
        const { cl, ctx, line } = rig(name, { seed });
        const phase = new Map();
        const inCone = (p, r) => {
          const dx = p.x - ctx.camPos.x, dz = p.z - ctx.camPos.z, l = Math.hypot(dx, dz);
          return l < r && dx * ctx.camFwd.x + dz * ctx.camFwd.z > 0.6 * l;
        };
        let d = 0;
        run(cl, ctx, 240, () => {
          d += 45 * DT;
          drive(ctx, line, d, 45);
          frames++;
          if (activeActors(cl).some((a) => inCone(a, 90))) withHero++;
          for (const v of cl._vigs) {
            if (!v.active || !moments.includes(v.type)) { phase.delete(v.i); continue; }
            const was = phase.get(v.i);
            phase.set(v.i, v.phase);
            if (was !== 0 || v.phase === 0) continue;
            played++;
            if (inCone(v, 110)) seen.set(v.type, (seen.get(v.type) ?? 0) + 1);
          }
        });
      }
      // Twelve minutes of laps: scenes are staged ahead of the car and timed for its arrival.
      // The first version played as many and showed the driver none of them.
      const total = [...seen.values()].reduce((a, b) => a + b, 0);
      expect(total, name).toBeGreaterThanOrEqual(10);
      expect(seen.size, name).toBeGreaterThanOrEqual(3);
      expect(total / played, name).toBeGreaterThan(0.88);
      expect(withHero / frames, name).toBeGreaterThan(0.12);
    }
  });

  it("raises phones for a rival that passes while the player is far away", () => {
    const { cl, ctx, amb } = rig();
    noDirector(cl);
    const st = amb.userData.crowdStands[0];
    const rail = standPoint(st, 5, 0, 1);
    lookAt(ctx, standPoint(st, 5, -14, 3), rail);
    ctx.carPos.set(2000, 0, 2000);
    expect(cl.triggerVignette("phones", rail)).toBe(true);
    const cast = castOf(cl, sceneOf(cl, "phones"));
    run(cl, ctx, 3);
    const low = cast.map((a) => a.act);
    const hand = () => Math.max(...cast.map((a) => a.fr[70] - a.y)); // right hand above the feet
    const lowered = hand();
    const rival = { pos: standPoint(st, 60, -16), speed: 60 };
    ctx.rivals = [rival];
    let raised = 0;
    run(cl, ctx, 2, () => {
      rival.pos.x += st.right[0] * -60 * DT;
      raised = Math.max(raised, hand());
    });
    expect(cast.some((a, i) => a.act !== low[i])).toBe(true);
    expect(raised).toBeGreaterThan(lowered + 0.25);
  });
});

describe("CrowdLife stand crash", () => {
  it("makes the people near every stand on every circuit duck, then run", () => {
    for (const { name, si } of trackStands()) {
      const { cl, ctx, pos, crash, watching } = crashAtStand(name, si, 0);
      const near = watching.filter((a) => flat(a, pos) < 14 && a.attachTo < 0 && headUp(cl, a) > 0.8);
      const label = `${name} stand ${si}`;
      const before = near.map((a) => ({ a, head: headUp(cl, a), low: Infinity }));
      crash();
      const crowd = activeActors(cl).filter((a) => a.panicStage > 0);
      expect(crowd.length, label).toBeGreaterThanOrEqual(6); // hero spectators plus the evacuating section
      const reaction = worlds[name].amb.userData.crowdReaction;
      cl.update(DT, ctx);
      expect(reaction.uCrowdPanicAmt.value, label).toBeGreaterThan(0.9);
      expect(Math.hypot(reaction.uCrowdPanic.value.x - pos.x, reaction.uCrowdPanic.value.z - pos.z), label).toBeLessThan(0.01);
      expect(reaction.uCrowdPanic.value.w, label).toBeGreaterThan(12);
      const from = crowd.map((a) => ({ x: a.x, z: a.z }));
      run(cl, ctx, 12, (t) => {
        if (t < 0.6) for (const o of before) o.low = Math.min(o.low, headUp(cl, o.a));
      });
      for (const o of before) expect(o.low, label).toBeLessThan(o.head - 0.12);
      for (const a of crowd) if (a.active) expect(flat(a, pos), label).toBeGreaterThan(5);
      // Those already at the far end have nowhere further to go
      const ran = crowd.filter((a, k) => !a.active || flat(a, from[k]) > 1.5).length;
      expect(ran / crowd.length, label).toBeGreaterThan(0.6);
    }
  });

  it("lets the people who ran stop beside one another, not all in the same spot", () => {
    const piles = [];
    for (const { name, si } of trackStands()) {
      const { cl, ctx, crash } = crashAtStand(name, si, 0);
      crash();
      const crowd = activeActors(cl).filter((a) => a.panicStage > 0);
      let worst = 0;
      run(cl, ctx, 16, (t) => {
        if (t < 8 || Math.round(t * 60) % 30) return;
        const still = crowd.filter((a) => a.active && !a.moving && a.onScreen);
        for (const a of still) worst = Math.max(worst, still.filter((b) => flat(a, b) < 0.25 && Math.abs(a.y - b.y) < 0.3).length);
      });
      if (worst > 2) piles.push(`${name} stand ${si}: ${worst} people in one spot`);
    }
    expect(piles).toEqual([]);
  });

  it("sends marshals along the grass, never through the stand or onto the tarmac, who put the fire out", () => {
    const starts = new Set();
    for (const { name, si, st } of trackStands()) {
      for (const [along, back] of [[0, -0.4], [-st.L * 0.35, -0.4], [st.L * 0.3, st.isMain ? -2.6 : -10]]) {
        const label = `${name} stand ${si} at ${along.toFixed(0)}, ${back}`;
        const { cl, ctx, track, crash, effects, amb } = crashAtStand(name, si, along, back);
        const fire = crash();
        const v = sceneOf(cl, "fire_marshals");
        const team = castOf(cl, v);
        expect(team.length, label).toBe(2);
        expect(cl.stats.marshalDispatches, label).toBe(1);
        let inside = 0, tarmac = Infinity, out = 0;
        run(cl, ctx, 45, (t) => {
          if (!out && cl.stats.fires === 0) out = t;
          for (const a of team) {
            if (!a.active || a.vig !== v.i) continue;
            for (const other of amb.userData.crowdStands) {
              const [x, z] = standXZ(other, a);
              if (Math.abs(x) < other.L * 0.5 && z > -0.3 && z < other.depth) inside++;
            }
            tarmac = Math.min(tarmac, trackGap(track, a));
          }
          return v.active;
        });
        expect(inside, label).toBe(0);
        expect(tarmac, label).toBeGreaterThan(0);
        // Out because it was fought (durationSec is 90), in both modules
        expect(out, label).toBeGreaterThan(5);
        expect(out, label).toBeLessThan(35);
        expect(effects.strength, label).toBeLessThanOrEqual(0.05);
        expect(effects.sprays.length, label).toBeGreaterThan(50);
        for (const s of effects.sprays) {
          const d = flat(s, fire);
          if (d > 3.9 + 4) throw new Error(`${label}: sprayed ${d.toFixed(1)} m from the fire`);
          if (s.dx * (fire.x - s.x) + s.dz * (fire.z - s.z) < 0.8 * d * Math.hypot(s.dx, s.dz)) throw new Error(`${label}: sprayed away from the fire`);
          if (Math.abs(s.groundY - amb.userData.sampleGroundHeight(s.x, s.z)) > 0.4) throw new Error(`${label}: powder ground height ${s.groundY}`);
        }
        starts.add(label);
      }
    }
    expect(starts.size).toBe(trackStands().length * 3);
  }, 30_000);

  it("puts out a real RaceEffects fire, and a second one beside it", () => {
    const { cl, ctx, st, pos, scene, ground } = crashAtStand("gp", 0, 0);
    const fx = new RaceEffects(scene);
    cl.setEffects(fx);
    const camera = new THREE.PerspectiveCamera();
    camera.position.copy(ctx.camPos);
    const carGroup = new THREE.Group();
    carGroup.position.copy(ctx.carPos);
    const state = { tick: 10, speed: 0, linVel: [0, 0, 0], wheels: Array.from({ length: 4 }, () => ({ pos: [0, 0.33, 0], compression: 0.05, slipAngle: 0, slipRatio: 0 })) };
    const step = () => fx.update({ state, carGroup, wheelMeshes: [], camera, dtSec: DT });
    const light = (along) => {
      const p = standPoint(st, along, -1);
      p.y = ground(p.x, p.z);
      const id = fx.emitWorldFire(p, 1.1, 120, [-st.fwdOut[0], 0, -st.fwdOut[2]]);
      cl.notify("fire", { id, pos: p, radius: 3.8, durationSec: 120 });
      return id;
    };
    cl.notify("crash", { pos, severity: 1.3, nearStand: true, devastating: true });
    const first = light(0);
    const burning = (id) => fx.getWorldFires().some((f) => f.active && f.id === id);
    let second = 0, firstOut = 0, secondOut = 0;
    run(cl, ctx, 80, (t) => {
      step();
      if (!second && t > 9) second = light(12);
      if (!firstOut && !burning(first)) firstOut = t;
      if (second && !secondOut && !burning(second)) secondOut = t;
      return !secondOut;
    });
    expect(firstOut).toBeGreaterThan(5);
    expect(firstOut).toBeLessThan(40);
    expect(secondOut).toBeGreaterThan(firstOut);
    expect(secondOut).toBeLessThan(75);
  });

  it("keeps spectators ducking while the fire burns and lets them settle afterwards", () => {
    const { cl, ctx, crash, amb } = crashAtStand("gp", 0, 0);
    crash();
    const amt = amb.userData.crowdReaction.uCrowdPanicAmt;
    let quietest = Infinity;
    run(cl, ctx, 40, (t) => {
      if (cl._fires[0].active && cl._fires[0].level > 0.5) quietest = Math.min(quietest, amt.value);
      return cl.stats.fires > 0 || t < 5;
    });
    expect(quietest).toBeGreaterThan(0.2);
    run(cl, ctx, 25);
    expect(amt.value).toBeLessThan(0.02);
    expect(cl.stats.panic).toBeLessThan(0.02);
  });

  it("sets a child down off a parent's shoulders and drops what people carried onto their own step", () => {
    const { cl, ctx, amb, ground } = rig();
    noDirector(cl);
    const fan = new THREE.Vector3(...amb.userData.raceDaySites.fanZones[0].pos);
    lookAt(ctx, fan.clone().add(new THREE.Vector3(0, 3, 14)), fan);
    expect(cl.triggerVignette("shoulders", fan)).toBe(true);
    const [parent, kid] = castOf(cl, sceneOf(cl, "shoulders"));
    run(cl, ctx, 2);
    expect(kid.y - ground(kid.x, kid.z)).toBeGreaterThan(1);
    cl.notify("crash", { pos: new THREE.Vector3(parent.x + 6, parent.y, parent.z), severity: 0.9, nearStand: true });
    run(cl, ctx, 0.5);
    expect(Math.abs(kid.y + kid.lift - ground(kid.x, kid.z))).toBeLessThan(0.1);
    expect(flat(kid, parent)).toBeLessThan(1.5);

    const drop = crashAtStand("gp", 1, 0); // this terrace stands almost five metres above world zero
    const carried = drop.cl._props
      .filter((p) => p.active && (p.kind === CUP || p.kind === TRAY) && p.owner >= 0 && flat(drop.cl._actors[p.owner], drop.pos) < 12)
      .map((p) => ({ p, step: drop.cl._actors[p.owner].y }));
    expect(carried.length).toBeGreaterThanOrEqual(3);
    drop.crash();
    run(drop.cl, drop.ctx, 2.5);
    for (const { p, step } of carried) {
      expect(p.owner).toBe(-1);
      expect(Math.abs(p.y - step)).toBeLessThan(0.1);
    }
  });
});

describe("CrowdLife race events", () => {
  /** Mean height of both hands relative to the head, over everybody free to react. */
  const hands = (cl) => {
    const free = activeActors(cl).filter((a) => a.posed && !a.busy && a.attachTo < 0 && !a.moving);
    return free.reduce((s, a) => s + (a.fr[58] + a.fr[70]) / 2 - a.fr[46], 0) / free.length;
  };
  const afterEvent = (kind, data) => {
    const { cl, ctx, amb } = rig("gp", { seed: 21 });
    const st = amb.userData.crowdStands[0];
    lookAt(ctx, standPoint(st, 0, -14, 3), standPoint(st, 0, 0, 2));
    run(cl, ctx, 9);
    cl._dirTimer = 1e9;
    if (kind) cl.notify(kind, data);
    run(cl, ctx, 1);
    const react = activeActors(cl).map((a) => a.react).filter((r) => r > 0);
    return { cl, ctx, hands: hands(cl), reacting: react.length, despair: react.filter((r) => r === HANDS_HEAD).length };
  };

  it("cheers a gain, despairs over a loss, and only applauds a lead change between rivals", () => {
    const calm = afterEvent(null);
    const gain = afterEvent("overtake", { gained: 2, toP1: true });
    const loss = afterEvent("position_lost", { lost: 1 });
    const theirs = afterEvent("lead_change", { playerLeads: false, playerLost: false });
    const ours = afterEvent("lead_change", { playerLeads: false, playerLost: true });
    expect(calm.reacting).toBe(0);
    for (const r of [gain, loss, theirs, ours]) expect(r.reacting).toBeGreaterThan(4);
    expect(gain.hands).toBeGreaterThan(calm.hands + 0.2); // arms up
    expect(gain.despair).toBe(0);
    expect(loss.hands).toBeGreaterThan(calm.hands + 0.2); // hands to the head
    expect(loss.despair).toBeGreaterThan(0);
    expect(ours.despair).toBeGreaterThan(0);
    expect(theirs.despair).toBe(0); // applause
    expect(theirs.hands).toBeLessThan(loss.hands - 0.15);
  });

  it("gasps at a near miss close by, and shrugs off unknown or empty events", () => {
    const { cl, ctx } = afterEvent(null);
    const reaction = worlds.gp.amb.userData.crowdReaction;
    expect(reaction.uCrowdShock.value).toBe(0);
    const someone = activeActors(cl)[0];
    cl.notify("near_miss", { pos: new THREE.Vector3(someone.x, 0, someone.z) });
    cl.update(DT, ctx);
    expect(reaction.uCrowdShock.value).toBeGreaterThan(0.2);
    expect(activeActors(cl).some((a) => a.react > 0)).toBe(true);
    for (const kind of ["overtake", "position_lost", "lead_change", "crash", "fire", "caution", "pit_stop_complete", "no_such_event", undefined]) {
      expect(() => { cl.notify(kind); cl.notify(kind, {}); cl.notify(kind, { pos: { x: NaN, y: 0, z: 0 }, severity: NaN }); }).not.toThrow();
    }
    run(cl, ctx, 1);
    expect(nonFinite(cl)).toBe(0);
  });

  it("celebrates a quick stop and a win at the pit wall, without a crowd inside the crew already there", () => {
    const pitRig = () => {
      const r = rig("gp");
      const pl = r.amb.userData.pitLane;
      const along = pl.boxes.find((b) => b.isPlayer).along;
      const box = new THREE.Vector3(pl.base[0] + pl.th0[0] * along, pl.base[1], pl.base[2] + pl.th0[2] * along);
      r.ctx.carPos.copy(box);
      lookAt(r.ctx, box.clone().add(new THREE.Vector3(3, 3, -12)), box);
      run(r.cl, r.ctx, 3);
      r.cl._dirTimer = 1e9;
      return r;
    };
    const stop = (grade) => { const { cl } = pitRig(); cl.notify("pit_stop_complete", { grade }); const v = sceneOf(cl, "pit_highfive"); return v ? castOf(cl, v).length : 0; };
    expect(stop("slow")).toBe(0);
    expect(stop("good")).toBe(2);
    expect(stop("perfect")).toBe(3);

    const { cl, ctx } = pitRig();
    expect(sceneOf(cl, "pit_life")).toBeDefined();
    cl.notify("checkered", { win: true });
    expect(castOf(cl, sceneOf(cl, "pit_cheer")).length).toBeGreaterThanOrEqual(5);
    run(cl, ctx, 1);
    const crew = activeActors(cl).filter((a) => a.inPit && !a.moving);
    let closest = Infinity;
    for (let i = 0; i < crew.length; i++) for (let j = i + 1; j < crew.length; j++) closest = Math.min(closest, flat(crew[i], crew[j]));
    expect(closest).toBeGreaterThan(0.4);
  });

  it("calms the stands under caution: the wave fades, the beach ball finishes its hop, dancers stop", () => {
    const { cl, ctx, amb } = rig("gp", { seed: 5 });
    noDirector(cl);
    const st = amb.userData.crowdStands[0];
    const mid = standPoint(st, st.aisleXs[2], 4, 2);
    lookAt(ctx, new THREE.Vector3(mid.x, 6, mid.z + 24), mid);
    expect(cl.triggerVignette("wave")).toBe(true);
    expect(cl.triggerVignette("beachball", mid)).toBe(true);
    expect(cl.triggerVignette("celebrate", standPoint(st, 12, 0))).toBe(true);
    run(cl, ctx, 3);
    const wave = amb.userData.crowdReaction.uCrowdWave;
    expect(wave.value.y).toBeGreaterThan(0.95);
    const party = castOf(cl, sceneOf(cl, "celebrate"));
    const ball = cl._props[sceneOf(cl, "beachball").p[0]];
    // Running wide (flagMode 2 on its own) is not a race caution
    ctx.flagMode = 2;
    run(cl, ctx, 0.5);
    ctx.flagMode = 0;
    expect(cl.stats.subdued).toBe(false);
    expect(wave.value.y).toBeGreaterThan(0.95);
    expect(sceneOf(cl, "celebrate")).toBeDefined();

    cl.notify("caution", { on: true });
    expect(cl.stats.subdued || cl._subdued).toBe(true);
    expect(sceneOf(cl, "celebrate")).toBeUndefined();
    for (const a of party) expect(a.act).toBe(IDLE);
    let last = wave.value.y, step = 0, gone = 0, jump = 0, rest = Infinity;
    let bx = ball.x, by = ball.y, bz = ball.z;
    run(cl, ctx, 25, (t) => {
      step = Math.max(step, last - wave.value.y);
      last = wave.value.y;
      if (!gone && last === 0) gone = t;
      if (ball.active && ball.owner < 0) {
        jump = Math.max(jump, Math.hypot(ball.x - bx, ball.y - by, ball.z - bz));
        rest = Math.min(rest, ball.y - amb.userData.sampleGroundHeight(ball.x, ball.z));
        bx = ball.x; by = ball.y; bz = ball.z;
      }
    });
    expect(step).toBeLessThan(0.06);
    expect(gone).toBeGreaterThan(0.4);
    expect(gone).toBeLessThan(3);
    expect(jump).toBeLessThan(0.6); // it flies on instead of vanishing or teleporting
    expect(rest).toBeLessThan(0.3); // and comes down on the grass
    expect(sceneOf(cl, "beachball")).toBeUndefined();

    // Nobody starts another party until the green
    cl._dirTimer = 0;
    const banned = ["wave", "beachball", "celebrate", "heli"].map(typeOf);
    let parties = 0;
    run(cl, ctx, 90, () => { if (cl._vigs.some((v) => v.active && banned.includes(v.type))) parties++; });
    expect(parties).toBe(0);
    cl.notify("overtake", { gained: 2 });
    expect(activeActors(cl).some((a) => a.react > 0)).toBe(false);
    cl.notify("caution", { on: false });
    cl.notify("overtake", { gained: 2 });
    expect(activeActors(cl).some((a) => a.react > 0)).toBe(true);
  });
});

describe("CrowdLife hygiene", () => {
  const busyRig = () => {
    const r = crashAtStand("gp", 0, 0);
    r.cl.triggerVignette("wave");
    r.cl.triggerVignette("balloon", r.pos);
    run(r.cl, r.ctx, 2);
    r.crash();
    run(r.cl, r.ctx, 4);
    expect(r.cl.stats.fires).toBe(1);
    expect(r.cl.stats.activeActors).toBeGreaterThan(8);
    return r;
  };

  it("clears people, props, fires, panic and shader reactions on reset", () => {
    const { cl, ctx, amb } = busyRig();
    ctx.caution = true;
    cl.update(DT, ctx);
    cl.reset();
    expect(activeActors(cl)).toHaveLength(0);
    expect(cl._props.filter((p) => p.active)).toHaveLength(0);
    expect(cl._vigs.filter((v) => v.active)).toHaveLength(0);
    expect(cl._fires.filter((f) => f.active)).toHaveLength(0);
    expect(cl._anchors.filter((a) => a.busy || a.occupied)).toHaveLength(0);
    for (const m of cl.root.children) expect(m.instanceMatrix.array.every((x) => x === 0), m.name).toBe(true);
    const u = amb.userData.crowdReaction;
    expect([u.uCrowdShock.value, u.uCrowdPanicAmt.value, u.uCrowdWave.value.y]).toEqual([0, 0, 0]);
    expect(cl.stats).toMatchObject({ activeVignettes: 0, lastVignette: "", shock: 0, panic: 0, waveActive: 0, subdued: false });
    // No marshals or evacuees left over once it runs again
    ctx.caution = false;
    run(cl, ctx, 10);
    expect(sceneOf(cl, "fire_marshals")).toBeUndefined();
    expect(sceneOf(cl, "evacuate")).toBeUndefined();
    expect(cl.stats.fires).toBe(0);
  });

  it("reports no fires and nobody on duty straight after reset, before the next frame", () => {
    // seek() in app.js asks stats.fires whether the stands need re-staffing
    const { cl } = busyRig();
    cl.reset();
    expect(cl.stats).toMatchObject({ fires: 0, activeActors: 0, balloonsAirborne: 0 });
  });

  it("leaks nobody, nothing and no NaN through twelve wild minutes, and never outgrows its pools", () => {
    for (const seed of [13, 26]) {
      let created = 0;
      const T = new Proxy(THREE, { get(target, prop) { created++; return target[prop]; } });
      const { cl, ctx, line } = rig("gp", { seed, T });
      created = 0;
      let r = seed * 77777;
      const rnd = () => (r = (Math.imul(r, 1664525) + 1013904223) >>> 0) / 2 ** 32;
      const pools = [cl._actors, cl._props, cl._vigs, cl._fires, cl._anchors];
      const lengths = pools.map((p) => p.length);
      const buffers = cl.root.children.map((m) => m.instanceMatrix.array);
      const versions = cl.materials.map((m) => m.version);
      const rivals = [0, 1, 2].map(() => ({ pos: new THREE.Vector3(), speed: 0 }));
      const kinds = ["overtake", "position_lost", "lead_change", "checkered", "lights_out", "pit_stop_start", "pit_stop_complete", "near_miss"];
      let d = rnd() * line.len, speed = 40, fires = 0, bad = 0, draws = 0, crowd = 0, before = null;
      const stands = worlds.gp.amb.userData.crowdStands;
      for (let i = 0; i < 60 * 360; i++) {
        if (rnd() < 0.002) speed = rnd() < 0.3 ? 0 : 15 + rnd() * 50;
        d += speed * DT;
        drive(ctx, line, d, speed);
        rivals.forEach((o, k) => { line.at(d + k * 30 - 10, o.pos); o.speed = speed; });
        ctx.rivals = rivals;
        ctx.caution = i % 20000 > 17000;
        if (rnd() < 0.004) {
          const st = stands[Math.floor(rnd() * stands.length)];
          const pos = rnd() < 0.6 ? standPoint(st, (rnd() - 0.5) * st.L, -0.6, 0.4) : ctx.carPos.clone();
          const devastating = rnd() < 0.4;
          cl.notify("crash", { pos, severity: rnd() * 1.5, nearStand: rnd() < 0.6, devastating, byPlayer: true });
          if (devastating) cl.notify("fire", { id: ++fires, pos, radius: 2 + rnd() * 2, durationSec: 20 + rnd() * 25 });
        }
        if (rnd() < 0.004) cl.notify(kinds[Math.floor(rnd() * kinds.length)], { playerLeads: rnd() < 0.5, win: rnd() < 0.5, grade: rnd() < 0.5 ? "perfect" : "good", pos: ctx.carPos });
        if (rnd() < 0.0002) cl.reset();
        cl.update(rnd() < 0.01 ? 0.1 : DT, ctx);
        draws = Math.max(draws, cl.stats.drawCalls);
        crowd = Math.max(crowd, cl.stats.activeActors);
        if (i % 60 === 0) bad += nonFinite(cl);
        if (i === 60 * 120) before = footprint(cl);
      }
      expect(bad).toBe(0);
      expect(fires).toBeGreaterThan(10);
      expect(crowd).toBeGreaterThan(20);
      expect(crowd).toBeLessThanOrEqual(CROWD_LIFE_LIMITS.maxActors);
      expect(draws).toBeLessThanOrEqual(20);
      expect(created).toBe(0); // no three.js object is ever built after construction

      // Drive off and wait: every pooled record is handed back
      ctx.caution = false;
      ctx.rivals = null;
      ctx.carSpeed = 0;
      ctx.carPos.set(5000, 0, 5000);
      ctx.camPos.set(5000, 1, 5000);
      run(cl, ctx, 150);
      expect(activeActors(cl).length).toBe(0);
      expect(cl._props.filter((p) => p.active).length).toBe(0);
      expect(cl._vigs.filter((v) => v.active).length).toBe(0);
      expect(cl._fires.filter((f) => f.active).length).toBe(0);
      expect(cl._anchors.reduce((s, a) => s + a.busy + a.occupied, 0)).toBe(0);
      expect(Array.from(cl._vCount).every((n) => n === 0)).toBe(true);
      expect([cl._actors, cl._props, cl._vigs, cl._fires, cl._anchors].every((p, k) => p === pools[k] && p.length === lengths[k])).toBe(true);
      expect(cl.root.children.every((m, k) => m.instanceMatrix.array === buffers[k])).toBe(true);
      expect(cl.materials.map((m) => m.version)).toEqual(versions);
      expect(footprint(cl)).toEqual(before);
    }
  }, 30_000);
});
