import { readFileSync, readdirSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { parseTrack } from "../public/js/track.js";
import { buildWorldLayout } from "../public/js/world-colliders.js";
import { CampLife, CAMP_LIFE_LIMITS } from "../public/js/camp-life.js";
import { CrowdLife } from "../public/js/crowd-life.js";
import { WORLD_ATMO } from "../public/js/lighting.js";

// The cookouts: a kitchen that keeps running, people who keep out of each other's way, and what they do
// when a car goes by, crashes, or comes straight at them.

const TRACKS = readdirSync(new URL("../../assets/tracks/", import.meta.url), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
const DEEP = ["gp", "club", "week-902651"].filter((n) => TRACKS.includes(n)); // simulated for longest
const NEW = [...TRACKS].filter((n) => /^week-/.test(n)).slice(-3);
const DT = 1 / 30, SOAK_DT = 1 / 20;
const [COOK, HELPER, SERVER, , GUEST] = [0, 1, 2, 3, 4];
const JOB = Object.fromEntries(CAMP_LIFE_LIMITS.jobs.map((n, i) => [n, i]).filter(([n]) => n));

const worlds = {};
function world(name) {
  if (!worlds[name]) {
    const buf = Uint8Array.from(readFileSync(new URL(`../../assets/tracks/${name}/track.bin`, import.meta.url)));
    const track = parseTrack(buf.buffer);
    worlds[name] = { track, layout: buildWorldLayout(buf) };
  }
  return worlds[name];
}

// ---------------------------------------------------------------- a stand-in for CrowdLife's cast interface
const WAIST = 0.06, SH_X = 0.19, SH_Y = 0.42, UARM = 0.28, FARM = 0.29, HIP_H = 0.05, THIGH = 0.40, SHIN = 0.45;
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
class Crowd {
  constructor(ground, room = 20) { this.ground = ground; this.room = room; this.a = new Map(); this.n = 256; this.claims = 0; }
  castClaim(role, x, y, z, yaw, opts = {}) {
    if (this.a.size >= this.room) return -1;
    this.claims++;
    this.a.set(++this.n, { role, x, y, z, yaw, faceYaw: yaw, path: [], speed: 1, p: new Float32Array(20), scale: opts.scale || 1, group: opts.group, scared: 0, face: false });
    return this.n;
  }
  castWalk(h, x, z, s) { const a = this.a.get(h); if (!a || a.scared > 0) return false; if (a.path.length < 9) a.path.push([x, z]); a.speed = s; a.face = false; return true; }
  castStop(h) { const a = this.a.get(h); if (a) a.path.length = 0; }
  castYaw(h, yaw) { const a = this.a.get(h); if (a) { a.faceYaw = yaw; a.face = true; } }
  castPose(h, ch) { const a = this.a.get(h); if (a && ch) a.p.set(ch); }
  castBusy(h) { return (this.a.get(h)?.path.length || 0) > 0; }
  castScared(h) { return (this.a.get(h)?.scared || 0) > 0; }
  castPos(h, out) { const a = this.a.get(h); if (!a) return false; out.set(a.x, a.y, a.z); return true; }
  castRelease(h) { this.a.delete(h); }
  castReleaseGroup(g) { for (const [h, a] of this.a) if (a.group === g) this.a.delete(h); }
  /** The same skeleton CrowdLife draws, written out with matrices. */
  castHand(h, side, out) {
    const a = this.a.get(h);
    if (!a || this.blind) return false; // blind: the runs that only care about who does what
    const [SB, SR, SY, , , LR, LA, LE, RR, RA, RE, HL, KL, HR, KR, BOB, , HA, LT, RT] = a.p, L = side === "L", sg = L ? 1 : -1;
    const T = (x, y, z) => new THREE.Matrix4().makeTranslation(x, y, z), X = (r) => new THREE.Matrix4().makeRotationX(r), Y = (r) => new THREE.Matrix4().makeRotationY(r), Z = (r) => new THREE.Matrix4().makeRotationZ(r);
    const d = Math.max((THIGH * Math.cos(HL) + SHIN * Math.cos(HL - KL)) * Math.cos(HA), (THIGH * Math.cos(HR) + SHIN * Math.cos(HR - KR)) * Math.cos(HA), 0.06);
    const m = T(a.x, a.y, a.z).multiply(Y(a.yaw)).multiply(new THREE.Matrix4().makeScale(a.scale, a.scale, a.scale)).multiply(T(0, HIP_H + d + BOB + WAIST, 0));
    for (const q of [Y(SY), X(SB), Z(SR), T(sg * SH_X, SH_Y, 0), X(-(L ? LR : RR)), Z(sg * (L ? LA : RA)), Y(-sg * (L ? LT : RT)), T(0, -UARM, 0), X(-(L ? LE : RE)), T(0, -FARM, 0)]) m.multiply(q);
    out[9] = m.elements[12]; out[10] = m.elements[13]; out[11] = m.elements[14];
    return true;
  }
  update(dt) {
    for (const a of this.a.values()) {
      if (a.scared > 0) a.scared -= dt;
      let left = a.speed * dt, dir = null;
      while (a.path.length && left > 0) {
        const [x, z] = a.path[0], d = Math.hypot(x - a.x, z - a.z);
        if (d > 1e-6) dir = Math.atan2(x - a.x, z - a.z);
        if (d <= left) { a.x = x; a.z = z; a.path.shift(); left -= d; } else { a.x += (x - a.x) / d * left; a.z += (z - a.z) / d * left; left = 0; }
      }
      a.y = this.ground(a.x, a.z);
      const want = !a.face && dir !== null ? dir : a.face ? a.faceYaw : a.yaw;
      a.yaw = wrap(a.yaw + wrap(want - a.yaw) * (1 - Math.exp(-(dir !== null ? 7 : 4.5) * dt)));
    }
  }
}
/** The same circuit with one kind of grill in every camp: 0 barrel, 1 kettle, 2 gas griddle. */
function withGrill(layout, kind) {
  if (kind === null || !layout.items) return layout;
  return { ...layout, items: layout.items.map((it) => (it.tag === "grill" ? { ...it, variant: kind } : it)) };
}
function rig(name, { room = 20, seed = 5, effects = null, grill = null } = {}) {
  const { track } = world(name), layout = withGrill(world(name).layout, grill), scene = new THREE.Scene(), crowd = new Crowd(layout.sampleGroundHeight, room);
  crowd.blind = true;
  const camp = new CampLife({ THREE, scene, layout, track, effects, crowdLife: crowd, seed });
  const ctx = { timeSec: 0, carPos: new THREE.Vector3(0, -900, 0), carSpeed: 0, camPos: new THREE.Vector3(0, 5000, 0), camFwd: new THREE.Vector3(0, 0, -1), paused: false, rivals: null };
  return { camp, crowd, ctx, scene, track, layout };
}
function visit(r, k) {
  const S = r.camp._sites[k];
  r.ctx.camPos.set(S.WX(1, 17), S.py + 3, S.WZ(1, 17));
  r.S = S;
  return S;
}
function run(r, sec, each = null, dt = DT) {
  const n = Math.round(sec / dt);
  for (let i = 0; i < n; i++) {
    r.ctx.timeSec += dt;
    r.crowd.update(dt, r.ctx); r.camp.update(dt, r.ctx);
    if (each && each(i * dt) === false) return i * dt;
  }
  return sec;
}
const people = (r) => r.camp._people.filter((a) => a.active);

/** The player's car on the centre line, `s` metres short of being level with the camp. */
function roadAt(r, s, lat = 0) {
  const C = r.track.center, S = r.S, n = C.length, ds = r.camp._ds;
  const f = ((S.idx - s / ds) % n + n) % n, i = Math.floor(f), a = C[i], b = C[(i + 1) % n], u = f - i;
  const tx = b[0] - a[0], tz = b[2] - a[2], l = Math.hypot(tx, tz) || 1;
  return [a[0] + tx * u + (tz / l) * lat * S.side, a[1] + (b[1] - a[1]) * u, a[2] + tz * u - (tx / l) * lat * S.side];
}
function pass(r, speed = 45, each = null) {
  r.ctx.carSpeed = speed;
  run(r, 360 / speed, (t) => { r.ctx.carPos.set(...roadAt(r, 180 - t * speed)); if (each) each(180 - t * speed, t); });
  r.ctx.carSpeed = 0; r.ctx.carPos.set(0, -900, 0);
}

/** Depth of a point inside a box, negative outside. */
function inside(b, x, z) {
  const dx = x - b.x, dz = z - b.z;
  return Math.min(b.hx - Math.abs(dx * b.c - dz * b.s), b.hz - Math.abs(dx * b.s + dz * b.c));
}

/** Everything that must hold at every moment; returns what is wrong. */
function faults(r) {
  const out = [], S = r.S, P = people(r), camp = r.camp;
  for (const a of P) {
    for (const b of P) {
      if (b.i <= a.i) continue;
      if (a.seat >= 0 && a.seat === b.seat) out.push(`seat shared by ${a.i} and ${b.i}`);
      if (a.q >= 0 && a.q === b.q) out.push(`queue place shared by ${a.i} and ${b.i}`);
      if (a.spot && a.spot === b.spot) out.push(`spot shared by ${a.i} and ${b.i}`);
      if (a.can >= 0 && a.can === b.can) out.push(`one can in two hands: ${a.i} ${b.i}`);
      if (a.plate >= 0 && a.plate === b.plate) out.push(`one plate in two hands: ${a.i} ${b.i}`);
    }
    if (a.seat >= 0 && S.seats[a.seat].by !== a.i) out.push(`seat ${a.seat} not kept for ${a.i}`);
    if (a.q >= 0 && S.queue[a.q].by !== a.i) out.push(`queue ${a.q} not kept for ${a.i}`);
    if (![a.x, a.y, a.z, a.yaw].every(Number.isFinite)) out.push(`person ${a.i} is nowhere`);
    // to and from a seat they cross the bench or chair they are about to use, and nothing else
    if (a.nav === 4 || a.sitting || a.seat >= 0) continue;
    for (const b of S.solids) if (!b.gone && inside(b, a.x, a.z) > 0.03) out.push(`${CAMP_LIFE_LIMITS.roles[a.role]} ${a.i} inside ${b.tag} (job ${CAMP_LIFE_LIMITS.jobs[a.job]}.${a.step} nav ${a.nav} at ${a.x.toFixed(2)},${a.z.toFixed(2)})`);
  }
  // every piece of food is in exactly one place
  const K = camp.K, seen = new Map(), keep = (i, where) => {
    if (i < 0) return;
    if (!camp._things[i].on) out.push(`${where} keeps something that is gone`);
    if (seen.has(i)) out.push(`one piece of food both on ${seen.get(i)} and ${where}`);
    seen.set(i, where);
  };
  K.grate.forEach((i) => keep(i, "the grate")); K.raw.forEach((i) => keep(i, "the raw tray")); K.buns.forEach((i) => keep(i, "the bun tray"));
  for (const p of K.plat) { p.items.forEach((i) => keep(i, "a platter")); if (p.n !== p.items.filter((i) => i >= 0).length) out.push("a platter miscounts"); }
  for (const a of P) if (a.plate >= 0) { const t = camp._things[a.plate]; keep(t.item, `the plate of ${a.i}`); keep(t.bunB, `the plate of ${a.i}`); }
  if (K.bunN !== K.buns.filter((i) => i >= 0).length) out.push("the bun tray miscounts");
  for (let k = 0; k < camp._data.length; k++) if (!Number.isFinite(camp._data[k])) { out.push("NaN in the drawing data"); break; }
  return out;
}

beforeAll(() => { for (const n of DEEP) world(n); }, 120_000);

describe("camp life: running the kitchen", () => {
  it("borrows nobody and draws nothing until a camp is near, then one draw call; leaving gives everybody back", () => {
    const r = rig("gp");
    run(r, 1);
    expect(r.crowd.a.size).toBe(0);
    expect(r.camp._mesh.visible).toBe(false);
    visit(r, 0);
    run(r, 0.2);
    expect(r.camp.liveCamp).toBe(0);
    expect(r.crowd.a.size).toBeGreaterThanOrEqual(12);
    expect(r.crowd.a.size).toBeLessThanOrEqual(CAMP_LIFE_LIMITS.maxPeople);
    let meshes = 0;
    r.camp.root.traverseVisible((o) => { if (o.isMesh) meshes++; });
    expect(meshes).toBe(1);
    r.ctx.camPos.set(0, 5000, 0);
    run(r, 6);
    expect(r.crowd.a.size).toBe(0);
    expect(r.camp._mesh.visible).toBe(false);
    expect(r.camp._things.filter((t) => t.on)).toHaveLength(0);
  });

  it("releases the cast when the camera rises above the same camp", () => {
    const r = rig("gp");
    visit(r, 0);
    run(r, .1);
    expect(r.camp.liveCamp).toBe(0);
    r.ctx.camPos.y += 1000;
    run(r, .1);
    expect(r.camp.liveCamp).toBe(-1);
    expect(r.crowd.a.size).toBe(0);
    expect(r.camp._mesh.visible).toBe(false);
  });

  it("changes camps far ahead of a moving car, not beside it", () => {
    for (const name of DEEP) {
      const r = rig(name), C = r.track.center, near = [];
      let live = -1, left = 0;
      for (let k = 0; k < C.length * 1.2; k++) {
        const a = C[k % C.length], b = C[(k + 1) % C.length], l = Math.hypot(b[0] - a[0], b[2] - a[2]);
        for (left += l; left > 0; left -= 55 / 30) {
          const u = 1 - left / l;
          if (u >= 0) r.ctx.camPos.set(a[0] + (b[0] - a[0]) * u, a[1] + 1.2, a[2] + (b[2] - a[2]) * u);
          run(r, 1 / 30, null, 1 / 30);
          if (r.camp.liveCamp === live) continue;
          live = r.camp.liveCamp;
          if (live >= 0) { const S = r.camp._sites[live]; near.push(Math.hypot(S.px - r.ctx.camPos.x, S.pz - r.ctx.camPos.z)); }
        }
      }
      expect(near.length, name).toBeGreaterThan(3);
      expect(Math.min(...near), name).toBeGreaterThan(75);
    }
  });

  it("puts the borrowed people in the lantern light of the live camp, and nobody anywhere else", () => {
    const { track, layout } = world("gp"), crowd = new Crowd(layout.sampleGroundHeight), seen = [];
    const m = { onBeforeCompile() { seen.push(this === m); }, customProgramCacheKey: () => "people" };
    crowd.materials = [m];
    const camp = new CampLife({ THREE, scene: new THREE.Scene(), layout, track, crowdLife: crowd });
    const body = "varying vec3 vAtmoWorldPos;\nuniform float uNightLampStrength;\nvoid main() {\n#include <emissivemap_fragment>\n}";
    const shader = { uniforms: {}, vertexShader: "", fragmentShader: body }, bare = { uniforms: {}, vertexShader: "", fragmentShader: "void main() {}" };
    m.onBeforeCompile(shader); m.onBeforeCompile(bare);
    expect(seen).toEqual([true, true]);
    expect(m.customProgramCacheKey()).not.toBe("people");
    expect(shader.fragmentShader).toContain("uniform vec4 uCampLamp;");
    expect(bare.fragmentShader).toBe("void main() {}"); // no haze, no night: left alone
    const r = { camp, crowd, track, layout, ctx: { timeSec: 0, carPos: new THREE.Vector3(0, -900, 0), carSpeed: 0, camPos: new THREE.Vector3(0, 5000, 0), camFwd: new THREE.Vector3(0, 0, -1) } };
    run(r, 0.1);
    expect(shader.uniforms.uCampLamp.value.w).toBe(0);
    const S = visit(r, 1);
    run(r, 0.1);
    const L = shader.uniforms.uCampLamp.value;
    for (const a of people(r)) expect(Math.hypot(S.WX(a.x, a.z) - L.x, S.WZ(a.x, a.z) - L.z)).toBeLessThan(L.w);
    camp.reset();
    r.ctx.camPos.set(0, 5000, 0);
    run(r, 0.1);
    expect(L.w).toBe(camp.liveCamp < 0 ? 0 : 20);
  });

  it("rehearses behind the loading screen without leaving a trace", () => {
    const show = (rehearse) => {
      const r = rig("gp");
      if (rehearse) {
        r.camp.setPrewarm(true, new THREE.Vector3(1, 2, 3));
        expect(r.camp._mesh.visible).toBe(true);
        r.camp.setPrewarm(false);
        expect(r.camp._mesh.visible).toBe(false);
        expect(r.crowd.claims).toBe(0);
        expect(r.camp.liveCamp).toBe(-1);
        expect(r.camp.stats.served + r.camp.stats.flips + r.camp.stats.seconds + r.camp.stats.starts).toBe(0);
      }
      visit(r, 0); run(r, 20);
      return people(r).map((a) => [a.job, a.step, +a.x.toFixed(3), +a.z.toFixed(3)]);
    };
    expect(show(true)).toEqual(show(false));
  });

  it("asks race-day-world to hide its own people only while the scene is live", () => {
    const seen = [], { track, layout } = world("gp"), crowd = new Crowd(layout.sampleGroundHeight);
    const { items, ...rest } = layout; // furniture has to be read back from the colliders here
    const ambience = { userData: { ...rest, campPeople: { setHidden: (i, on) => seen.push([i, on]) } } };
    const camp = new CampLife({ THREE, scene: new THREE.Scene(), ambience, track, crowdLife: crowd });
    const S = camp._sites[1], ctx = { camPos: new THREE.Vector3(S.px, S.py + 2, S.pz), carPos: null };
    camp.update(DT, ctx);
    camp.reset();
    expect(seen).toEqual([[1, true], [1, false]]);
    if (items) expect(camp._sites.map((q) => [q.solids.length, q.seats.length])).toEqual(rig("gp").camp._sites.map((q) => [q.solids.length, q.seats.length]));
  });

  it("does nothing at all without a cast interface, and nothing while paused", () => {
    const { track, layout } = world("gp");
    const camp = new CampLife({ THREE, scene: new THREE.Scene(), layout, track, crowdLife: {} });
    const S = camp._sites[0], ctx = { camPos: new THREE.Vector3(S.px, S.py + 2, S.pz) };
    camp.update(DT, ctx);
    expect(camp.liveCamp).toBe(-1);

    const r = rig("gp");
    visit(r, 0); run(r, 20);
    const before = Float32Array.from(r.camp._data), t = r.camp.stats.seconds;
    r.ctx.paused = true;
    for (let i = 0; i < 60; i++) r.camp.update(DT, r.ctx);
    r.ctx.paused = false;
    for (let i = 0; i < 60; i++) r.camp.update(0, r.ctx);
    expect(r.camp._data).toEqual(before);
    expect(r.camp.stats.seconds).toBe(t);
  });

  it("cooks, flips, serves, clears away and restocks for half an hour without a deadlock", () => {
    const wrong = new Map(), report = [];
    const all = process.env.CAMP_SOAK ? DEEP.flatMap((n) => [[n, 0], [n, 1], [n, 2]]) : [[DEEP[0], 0], [DEEP[0], 1], [DEEP.at(-1), 1]];
    for (const [name, k] of all) {
      const r = rig(name, { seed: 11 + k, grill: all.findIndex((q) => q[0] === name && q[1] === k) % 3 });
      if (!visit(r, k)) continue;
      let next = 14, brush = 0, away = 0, longest = 0, served = 0, fed = new Set(), quiet = 0, f = 0, looks = 0;
      const since = new Map();
      run(r, 1800, (t) => {
        // a car every half minute or so
        const c = (t - next) * 45;
        if (c >= 0) { r.ctx.carSpeed = 45; r.ctx.carPos.set(...roadAt(r, 180 - c)); if (c > 360) { next = t + 18 + (t % 23); r.ctx.carPos.set(0, -900, 0); r.ctx.carSpeed = 0; } }
        const cook = r.camp._people[COOK], K = r.camp.K;
        away = K.lid > 0.05 && Math.hypot(cook.x - r.S.cook.x, cook.z - r.S.cook.z) > 1.25 ? away + SOAK_DT : 0;
        longest = Math.max(longest, away);
        if (r.camp.stats.served !== served) { served = r.camp.stats.served; quiet = 0; } else quiet += SOAK_DT;
        if (quiet > 200) wrong.set(`${name}/${k}: nobody served for 200 s`, t);
        if (++f % 5) return;
        looks++;
        for (const a of people(r)) for (const b of people(r)) if (b.i > a.i && Math.hypot(a.x - b.x, a.z - b.z) < 0.3) { brush++; break; }
        for (const a of people(r)) {
          if (a.job === JOB.eat) fed.add(a.i);
          const key = a.job * 100 + a.step, s = since.get(a.i);
          if (!s || s[0] !== key) since.set(a.i, [key, t]);
          else if (t - s[1] > 160 && a.job !== JOB.idle) wrong.set(`${name}/${k}: ${a.i} stuck in ${CAMP_LIFE_LIMITS.jobs[a.job]}.${a.step}`, t);
        }
        for (const m of faults(r)) if (!wrong.has(`${name}/${k}: ${m}`)) wrong.set(`${name}/${k}: ${m}`, t);
      }, SOAK_DT);
      const st = r.camp.stats;
      report.push(`${name}/${k} ${st.style}: served ${st.served} flips ${st.flips} burnt ${st.burnt} trips ${st.trips} thefts ${st.thefts} stuck ${st.stuck} open alone ${longest.toFixed(1)} s, brushing ${(100 * brush / looks).toFixed(1)} %`);
      expect(looks).toBeGreaterThan(1000);
      expect(brush / looks, `${name}/${k} people walking through each other`).toBeLessThan(0.06);
      expect(longest, report.at(-1)).toBeLessThan(6);
      expect(st.served, report.at(-1)).toBeGreaterThan(45);
      expect(st.flips, report.at(-1)).toBeGreaterThan(45);
      expect(st.trips, report.at(-1)).toBeGreaterThan(5);
      expect(st.burnt, report.at(-1)).toBeLessThan(st.served * 0.2);
      expect(st.stuck, report.at(-1)).toBeLessThan(4);
      expect(fed.size, report.at(-1)).toBeGreaterThanOrEqual(people(r).filter((a) => a.role >= GUEST).length - 1);
      // no leaks: whatever is drawn is either furniture, on the fire, on a tray, or in somebody's keeping
      expect(r.camp._things.filter((t) => t.on).length).toBeLessThan(150);
    }
    if (process.env.CAMP_REPORT) console.log(report.join("\n"));
    expect([...wrong].slice(0, 12)).toEqual([]);
  }, 240_000);
});

/** Metres between a camp-local point and somebody's feet. */
const off = (a, x, z) => Math.hypot(a.x - x, a.z - z);
/** Is this person's face turned to a point? */
function facing(a, x, z) {
  const want = Math.atan2(x - a.x, z - a.z), head = a.yaw + a.out[2] + a.out[4];
  return Math.abs(wrap(want - head)) < 0.6;
}
/** World position for something `along` metres down the road from the camp and `lat` metres off the centre line. */
const beside = (r, along, lat) => { const p = roadAt(r, along, lat); return { x: p[0], y: p[1], z: p[2] }; };

describe("camp life: rain", () => {
  it("puts umbrellas over the grill and the picnic tables, clear of every roof, and folds them when it dries", () => {
    const SHADE = CAMP_LIFE_LIMITS.things.length - 1, wet = WORLD_ATMO.uWetness, was = wet.value, up = (r) => r.camp._pool[SHADE].filter((th) => th.on);
    try {
      for (const name of DEEP) {
        const r = rig(name); wet.value = 0;
        for (let k = 0; k < r.camp._sites.length; k++) {
          const S = visit(r, k);
          run(r, 0.3); expect(up(r)).toHaveLength(0);
          wet.value = 0.8; run(r, 0.3);
          const L = up(r); expect(L).toHaveLength(1 + Math.min(2, S.tables.length));
          for (const th of L) {
            expect(Math.min(...[S.grill, ...S.tables].map((p) => Math.hypot(p.x - th.x, p.z - th.z)))).toBeLessThan(0.7);
            for (const it of r.layout.items) if (["gazebo", "awning", "coach"].includes(it.tag)) { const p = S._piece(it), dx = th.x - p.x, dz = th.z - p.z, c = Math.cos(p.yaw), s = Math.sin(p.yaw); expect(Math.max(Math.abs(dx * c - dz * s) - p.hx, Math.abs(dx * s + dz * c) - p.hz)).toBeGreaterThan(1.55); }
          }
          wet.value = 0; run(r, 0.1); expect(up(r)).toHaveLength(0);
        }
      }
    } finally { wet.value = was; }
  });
});

describe("camp life: watching the race", () => {
  it("most people look at a passing car, never all of them, over twenty passes", () => {
    for (const [name, k] of [["gp", 0], [DEEP.at(-1), 1]]) {
      const r = rig(name);
      visit(r, k); run(r, 5);
      const shares = [];
      let cheers = 0;
      for (let n = 0; n < 20; n++) {
        const looked = new Set(), P = people(r).map((a) => a.i);
        pass(r, 45, () => { for (const a of people(r)) { if (a.onCar) looked.add(a.i); if (a.cheering) cheers++; } });
        run(r, 9);
        shares.push(looked.size / P.length);
      }
      const mean = shares.reduce((a, b) => a + b, 0) / shares.length;
      expect(Math.max(...shares), String(shares)).toBeLessThan(0.95);
      expect(Math.min(...shares), String(shares)).toBeGreaterThan(0.55);
      expect(mean).toBeGreaterThan(0.65);
      expect(mean).toBeLessThan(0.9);
      expect(cheers).toBeGreaterThan(20);
    }
  });

  it("the cook never starts to turn a piece of food while he watches a car, and never leaves one half turned", () => {
    const r = rig("gp");
    visit(r, 0); run(r, 5);
    const cook = r.camp._people[COOK];
    let started = 0, watched = 0;
    for (let n = 0; n < 14; n++) {
      let was = cook.job === JOB.flip && cook.step === 2;
      pass(r, 45, () => {
        const now = cook.job === JOB.flip && cook.step === 2;
        if (cook.onCar) { watched++; if (now && !was && !cook.mid) started++; }
        was = now;
      });
      run(r, 11);
    }
    expect(watched).toBeGreaterThan(100);
    expect(started).toBe(0);
  });

  it("nobody runs from cars that stay on the road", () => {
    for (const name of DEEP) for (const k of [0, 1]) {
      const r = rig(name);
      if (!visit(r, k)) continue;
      run(r, 3);
      let fled = 0;
      for (const lat of [-3, 0, 3, 5]) {
        r.ctx.carSpeed = 60;
        run(r, 6, (t) => { r.ctx.carPos.set(...roadAt(r, 180 - t * 60, lat + 1.5 * Math.sin(t * 2.4))); for (const a of people(r)) if (a.over === 4) fled++; });
        r.ctx.carSpeed = 0;
      }
      expect(fled, `${name}/${k}`).toBe(0);
    }
  });
});

describe("camp life: when something goes wrong", () => {
  it("a crash nearby turns every head, the lid goes down, and the cookout comes back", () => {
    const r = rig("gp");
    const S = visit(r, 0);
    run(r, 6);
    const at = beside(r, 25, 4), x = S.X(at.x, at.z), z = S.Z(at.x, at.z);
    r.camp.notify("crash", { pos: at, severity: 0.8, devastating: false });
    run(r, 2.2);
    const P = people(r);
    expect(P.filter((a) => facing(a, x, z)).length).toBeGreaterThanOrEqual(Math.ceil(P.length * 0.8));
    run(r, 2.5);
    expect(r.camp.K.lid).toBeLessThan(0.02);
    const flips = r.camp.stats.flips, served = r.camp.stats.served;
    run(r, 6);
    expect(r.camp.stats.flips).toBe(flips);
    expect(r.camp.stats.served).toBe(served);
    run(r, 120);
    expect(people(r).filter((a) => a.over)).toHaveLength(0);
    expect(r.camp.stats.served).toBeGreaterThan(served);
    expect(faults(r)).toEqual([]);
  });

  it("a small bump only turns heads for a moment", () => {
    const r = rig("gp");
    visit(r, 0); run(r, 6);
    r.camp.notify("crash", { pos: beside(r, 20, 4), severity: 0.4 });
    run(r, 1);
    expect(r.camp.stats.alarm).toBe(1);
    expect(people(r).filter((a) => a.over)).toHaveLength(0);
    run(r, 6);
    expect(r.camp.stats.alarm).toBe(0);
  });

  it("a horrifying crash stops the cookout: people back away, two go to help, children are called in, life returns slowly", () => {
    const r = rig("gp");
    const S = visit(r, 0);
    run(r, 8);
    const at = beside(r, 6, 8), x = S.X(at.x, at.z), z = S.Z(at.x, at.z);
    const kids = people(r).filter((a) => a.role === 5), near0 = Math.min(...people(r).map((a) => off(a, x, z)));
    r.camp.notify("crash", { pos: at, severity: 1, devastating: true });
    run(r, 9);
    const P = people(r), served = r.camp.stats.served;
    expect(P.filter((a) => a.over === 3).length).toBeLessThanOrEqual(2);
    const others = P.filter((a) => a.over !== 3);
    expect(Math.min(...others.map((a) => off(a, x, z)))).toBeGreaterThan(Math.min(near0, 5));
    for (const k of kids) expect(off(k, r.camp._people[k.parent].x, r.camp._people[k.parent].z), "child " + k.i).toBeLessThan(2.6);
    expect(P.filter((a) => a.cheering)).toHaveLength(0);
    run(r, 14);
    expect(r.camp.stats.served).toBe(served); // still nobody eats
    let cheered = 0;
    run(r, 60, () => { for (const a of people(r)) if (a.cheering) cheered++; });
    expect(cheered).toBe(0);
    run(r, 90);
    expect(people(r).filter((a) => a.over)).toHaveLength(0);
    expect(r.camp.stats.served).toBeGreaterThan(served);
    expect(faults(r)).toEqual([]);
  });

  it("everybody is gone before a car that leaves the road gets there", () => {
    const late = [];
    for (const [name, k] of DEEP.flatMap((n) => [[n, 0], [n, 1]])) {
      const r = rig(name);
      const S = visit(r, k);
      if (!S) continue;
      for (const [speed, angle] of [[22, 0.5], [30, 0.45], [38, 0.4]]) {
        r.camp.reset(); r.ctx.carPos.set(0, -900, 0); r.ctx.carSpeed = 0;
        run(r, 12);
        // it slides off the edge of the road and makes straight for the grill
        const half = (r.track.width[S.idx] ?? 10) / 2, front = Math.abs(S.latRope) - half + 2.4;
        const far = front / Math.tan(angle), p0 = beside(r, far, half), g = [S.WX(S.grill.x, S.grill.z), S.WZ(S.grill.x, S.grill.z)];
        const l = Math.hypot(g[0] - p0.x, g[1] - p0.z), dx = (g[0] - p0.x) / l, dz = (g[1] - p0.z) / l;
        r.ctx.carSpeed = speed;
        const before = 1.6;
        let nearest = 9;
        run(r, before + l / speed + 0.35, (t) => {
          const s = (t - before) * speed;
          if (s < 0) { const q = beside(r, far - s, half - 1.5 * Math.min(1, -s / 20)); r.ctx.carPos.set(q.x, q.y, q.z); return; }
          r.ctx.carPos.set(p0.x + dx * s, p0.y, p0.z + dz * s);
          const cx = S.X(r.ctx.carPos.x, r.ctx.carPos.z), cz = S.Z(r.ctx.carPos.x, r.ctx.carPos.z);
          for (const a of people(r)) nearest = Math.min(nearest, off(a, cx, cz));
        }, 1 / 60);
        if (nearest < 1.5) late.push(`${name}/${k} ${speed} m/s: ${nearest.toFixed(2)} m`);
        expect(people(r).filter((a) => a.over).length, `${name}/${k}`).toBe(people(r).length);
      }
    }
    expect(late).toEqual([]);
  });

  it("a wrecked camp stays wrecked, with people standing well back, until the restart", () => {
    const { track, layout } = world("gp"), crowd = new Crowd(layout.sampleGroundHeight);
    const own = furnish(layout), camp = new CampLife({ THREE, scene: new THREE.Scene(), layout: own, track, crowdLife: crowd });
    const r = { camp, crowd, track, layout: own, ctx: { timeSec: 0, carPos: new THREE.Vector3(0, -900, 0), carSpeed: 0, camPos: new THREE.Vector3(), camFwd: new THREE.Vector3() } };
    const S = visit(r, 0), grill = own.items.find((it) => it.owner === "camp:0" && it.tag === "grill");
    run(r, 10);
    expect(camp.K.nOn).toBeGreaterThan(0);
    camp.notify("object_moved", { id: grill.colliderId, pos: null });
    run(r, 25);
    expect(camp.K.nOn).toBe(0);
    const near = () => Math.min(...people(r).map((a) => off(a, S.wx, S.wz)));
    expect(near()).toBeGreaterThan(3.5);
    const flips = camp.stats.flips, served = camp.stats.served;
    run(r, 180);
    expect(near()).toBeGreaterThan(3.5);
    expect([camp.stats.flips, camp.stats.served]).toEqual([flips, served]);
    expect(camp.stats.wrecked).toBe(1);
    expect(faults(r)).toEqual([]);
    // somebody drives away and comes back: still a wreck
    r.ctx.camPos.set(0, 5000, 0); run(r, 6); visit(r, 0); run(r, 5);
    expect(camp.K.nOn).toBe(0);
    expect(near()).toBeGreaterThan(3.5);
    camp.reset(); run(r, 40);
    expect(camp.stats.wrecked).toBe(0);
    expect(camp.K.nOn + camp.stats.cooked).toBeGreaterThan(0);
    expect(faults(r)).toEqual([]);
  });

  it("a restart frees every place, wherever people were", () => {
    const r = rig("gp"), S = visit(r, 0);
    run(r, 400, null, SOAK_DT);
    r.camp.reset();
    const kept = Object.entries(S).flatMap(([k, v]) => (Array.isArray(v) ? v : [v]).filter((s) => s && s.by >= 0).map(() => k));
    expect(kept).toEqual([]);
  });

  it("a reset in the middle of anything starts over at once and loses nobody", () => {
    const r = rig("gp");
    visit(r, 0);
    const kinds = [() => {}, () => r.camp.notify("crash", { pos: beside(r, 10, 6), severity: 1, devastating: true }), () => { for (const a of r.crowd.a.values()) a.scared = 3; }];
    for (let n = 0; n < 12; n++) {
      run(r, 3 + n * 4.7);
      kinds[n % 3]();
      run(r, 1 + (n % 4));
      r.camp.reset();
      expect(r.crowd.a.size).toBe(0);
      expect(r.camp._things.filter((t) => t.on)).toHaveLength(0);
      run(r, 0.1);
      expect(r.crowd.a.size).toBeGreaterThanOrEqual(12);
      expect(r.camp.stats.alarm).toBe(0);
      expect(faults(r)).toEqual([]);
    }
  });
});

/** The layout with furniture records and stations the way the world layout publishes them, for one camp. */
function furnish(layout) {
  if (layout.items && layout.raceDaySites.rvCamps[0].stations) return layout;
  const items = [], c = layout.raceDaySites.rvCamps[0], T = c.toTrack, R = c.right, yaw = Math.atan2(T[0], T[2]);
  const spot = (o, z) => { const x = c.pos[0] + R[0] * o + T[0] * z, q = c.pos[2] + R[2] * o + T[2] * z; return [x, layout.sampleGroundHeight(x, q), q]; };
  const stand = (o, z, face = yaw) => ({ pos: spot(o, z), yaw: face });
  const put = (tag, o, z, half, variant = 0) => { items.push({ index: items.length, tag, owner: "camp:0", colliderId: 500000 + items.length, pos: spot(o, z), yaw, half, seed: 7 * items.length, variant }); return items.at(-1); };
  const grill = put("grill", -1.2, 8.25, [0.55, 0.55, 0.35], 1);
  put("prep_table", 0.75, 8.1, [0.9, 0.45, 0.375]); put("serving_table", 3.0, 8.1, [0.9, 0.45, 0.375]); put("cooler", 5.0, 8.0, [0.37, 0.32, 0.21]);
  const tables = [[-4.6, 8.4], [-7.6, 8.1]].map(([o, z]) => ({ item: put("table", o, z, [0.95, 0.38, 0.75]).index, seats: [-0.5, 0.5].flatMap((s) => [stand(o + s, z - 0.68), stand(o + s, z + 0.68, yaw + Math.PI)]) }));
  const chairs = [7.2, 8.1, 9.0].map((o) => { put("camp_chair", o, 9.6, [0.28, 0.43, 0.28]); return stand(o, 9.6); });
  put("bin", -2.9, 9.6, [0.28, 0.45, 0.28]);
  const stations = {
    cook: stand(-1.2, 7.58), helper: stand(0.45, 7.45), server: stand(2.75, 7.45), host: stand(5.0, 7.45), grill: grill.index,
    queue: [[4.2, 9.1], [3.4, 9.05], [2.7, 9.0], [1.9, 8.95]].map(([o, z]) => stand(o, z, yaw + Math.PI)), tables, chairs,
    kids: [spot(10.6, 8.4), spot(13.2, 8.6)], dog: { pos: spot(9.6, 8.3), r: 1.5 }, bin: spot(-2.9, 9.6), rope: { a: spot(-13.2, 10.7), b: spot(13.2, 10.7) },
  };
  const camps = layout.raceDaySites.rvCamps.map((q, i) => (i ? q : { ...q, stations }));
  return { ...layout, items, raceDaySites: { ...layout.raceDaySites, rvCamps: camps } };
}

describe("camp life: hands and places", () => {
  it("puts hands where the food and the tools are", () => {
    for (const k of [0, 1]) {
      const r = rig("gp");
      r.crowd.blind = false;
      visit(r, k); run(r, 4);
      const jumps = [], camp = r.camp, give = camp._give;
      let who = null;
      const step = camp._stepPerson;
      camp._stepPerson = function (a, dt) { who = a; step.call(this, a, dt); who = null; };
      camp._give = function (i, hold, ref, ...o) {
        const th = this._things[i], old = [th?.x, th?.y, th?.z], known = i >= 0 && !th.fresh && who;
        give.call(this, i, hold, ref, ...o);
        if (!known || who.role === 5) return;
        const u = th.u; th.u = 1;
        const px = th.x, py = th.y, pz = th.z;
        this._moveThing(th, DT, r.S, this._people);
        jumps.push([Math.hypot(th.x - old[0], th.y - old[1], th.z - old[2]), `${CAMP_LIFE_LIMITS.jobs[who.job]}.${who.step} thing ${th.kind}`]);
        th.x = px; th.y = py; th.z = pz; th.u = u;
      };
      let worst = 0;
      const out = new Float32Array(12);
      run(r, 150, () => {
        // the analytic arms and the drawn skeleton agree
        for (const a of people(r)) if (!a.nav && a.speed < 0.02) { r.crowd.castHand(a.h, "R", out); worst = Math.max(worst, Math.hypot(r.S.X(out[9], out[11]) - a.handR[0], out[10] - r.S.py - a.handR[1], r.S.Z(out[9], out[11]) - a.handR[2])); }
      });
      jumps.sort((a, b) => a[0] - b[0]);
      expect(worst).toBeLessThan(0.05);
      expect(jumps.length).toBeGreaterThan(150);
      const at = (q) => jumps[Math.floor(q * (jumps.length - 1))];
      expect(at(0.5)[0], at(0.5)[1]).toBeLessThan(0.09);
      expect(at(0.9)[0], at(0.9)[1]).toBeLessThan(0.22);
      expect(at(1)[0], at(1)[1]).toBeLessThan(0.6);
    }
  }, 240_000);

  it("finds its places on every circuit", () => {
    const wrong = [], styles = new Set();
    let camps = 0, turn = 0;
    for (const name of [...new Set([...DEEP, ...NEW, ...TRACKS.filter((n) => !/^week-|^dev/.test(n))])]) {
      const r = rig(name, { grill: turn++ % 3 });
      for (const S of r.camp._sites) {
        camps++;
        styles.add(S.style.name);
        const tag = `${name}/${S.index}`;
        if (S.rope.length < 6) wrong.push(`${tag}: only ${S.rope.length} places at the rope`);
        if (S.seats.filter((s) => s.ok).length < 6) wrong.push(`${tag}: only ${S.seats.filter((s) => s.ok).length} seats can be reached`);
        if (S.back.length < 6 || !S.drink || !S.binSpot || !S.dogHome) wrong.push(`${tag}: places missing`);
        visit(r, S.index);
        r.camp.reset();
        run(r, 45, (t) => { if (Math.round(t / SOAK_DT) % 8 === 0) for (const m of faults(r)) if (wrong.length < 20) wrong.push(`${tag} ${t.toFixed(1)} s: ${m}`); }, SOAK_DT);
        if (r.camp.stats.stuck > 1) wrong.push(`${tag}: ${r.camp.stats.stuck} people found no way`);
      }
    }
    expect(camps).toBeGreaterThan(8);
    expect(styles.size).toBe(3);
    expect(wrong).toEqual([]);
  }, 240_000);

  it("knows the furniture from the colliders alone when nobody hands it the layout", () => {
    const a = rig("gp"), { items, ...rest } = a.layout;
    const b = new CampLife({ THREE, scene: new THREE.Scene(), ambience: { userData: rest }, track: a.track, crowdLife: a.crowd });
    expect(items.length).toBeGreaterThan(20);
    expect(b._sites.map((S) => S.style.name)).toEqual(a.camp._sites.map((S) => S.style.name));
    expect(b._sites.map((S) => S.seats.filter((q) => q.ok).length)).toEqual(a.camp._sites.map((S) => S.seats.filter((q) => q.ok).length));
    b.dispose();
  });

  it("makes do with fewer people when CrowdLife has fewer to lend", () => {
    const r = rig("gp", { room: 7 });
    visit(r, 0); run(r, 240);
    expect(people(r)).toHaveLength(7);
    expect(r.camp.stats.served).toBeGreaterThan(0);
    expect(faults(r)).toEqual([]);
    const none = rig("gp", { room: 0 });
    visit(none, 0); run(none, 2);
    expect(none.camp.liveCamp).toBe(-1);
    expect(none.camp._mesh.visible).toBe(false);
  });

  it("smokes while food is on the fire", () => {
    const puffs = [];
    const r = rig("gp", { effects: { emitGrillSmoke: (p, s, b) => puffs.push([p.x, p.y, p.z, s, b]) } });
    const S = visit(r, 0);
    run(r, 30);
    expect(puffs.length).toBeGreaterThan(60);
    expect(puffs.some((q) => q[4] > 0)).toBe(true);
    for (const q of puffs) { expect(Math.hypot(S.X(q[0], q[2]) - S.grill.x, S.Z(q[0], q[2]) - S.grill.z)).toBeLessThan(1); expect(q[1] - S.py - S.grill.y).toBeGreaterThan(0.7); }
    expect(r.camp.emitters[0].active).toBe(true);
    expect(r.camp.emitters[0].level).toBeGreaterThan(0);
  });
});

describe.skipIf(!CrowdLife.prototype.castClaim)("camp life: with the people of CrowdLife", () => {
  function real(name, k) {
    const { track, layout } = world(name), scene = new THREE.Scene();
    const ambience = { userData: { ...layout, crowdStands: [], grandstands: [], photoSites: [] } };
    const crowd = new CrowdLife({ THREE, scene, ambience, layout, track, seed: 9, effects: {} });
    const camp = new CampLife({ THREE, scene, ambience, layout, track, crowdLife: crowd, seed: 5 });
    const ctx = { timeSec: 0, carPos: new THREE.Vector3(0, -900, 0), carSpeed: 0, camPos: new THREE.Vector3(), camFwd: new THREE.Vector3(0, 0, -1), paused: false, rivals: null, racing: true };
    const r = { camp, crowd, ctx, scene, track, layout };
    visit(r, k);
    ctx.camFwd.set(-r.S.s, 0, -r.S.c);
    return r;
  }

  it("feeds people, keeps the hands on the food and hands everybody back", () => {
    const r = real("gp", 1);
    const out = new Float32Array(12);
    let worst = 0, n = 0, far = 0;
    for (let t = 0; t < 150; t += DT) {
      r.ctx.timeSec += DT;
      r.crowd.update(DT, r.ctx);
      // what CrowdLife draws now is what was planned one frame ago
      for (const a of t < 5 ? [] : people(r)) {
        // (somebody who is just turning round reaches for nothing; what he holds follows the hand as it is drawn)
        if (a.nav || a.speed > 0.02 || Math.abs(wrap(a.yawTo - a.yaw)) > 0.25 || !r.crowd.castHand(a.h, "R", out)) continue;
        n++;
        const d = Math.hypot(r.S.X(out[9], out[11]) - a.handR[0], out[10] - r.S.py - a.handR[1], r.S.Z(out[9], out[11]) - a.handR[2]);
        worst = Math.max(worst, d);
        if (d > 0.05) far++;
      }
      r.camp.update(DT, r.ctx);
    }
    expect(n).toBeGreaterThan(5000);
    expect(worst).toBeLessThan(0.1);
    expect(far / n).toBeLessThan(0.01);
    expect(r.camp.stats.served).toBeGreaterThan(5);
    expect(faults(r)).toEqual([]);
    expect(r.crowd.castCount(CAMP_LIFE_LIMITS.group + 1)).toBe(people(r).length);
    r.camp.reset();
    r.crowd.reset();
    expect(r.crowd.castCount(CAMP_LIFE_LIMITS.group + 1)).toBe(0);
    run(r, 20);
    expect(people(r).length).toBeGreaterThanOrEqual(12);
    expect(faults(r)).toEqual([]);
  });

  it("nobody is near the grill any more when a car goes through it, and they come back later", () => {
    const r = real("gp", 1), S = r.S;
    for (const speed of [20, 32]) {
      r.camp.reset(); r.crowd.reset();
      run(r, 20);
      const half = (r.track.width[S.idx] ?? 10) / 2, far = (Math.abs(S.latRope) - half + 2.4) / Math.tan(0.45), p0 = beside(r, far, half);
      const g = [S.WX(S.grill.x, S.grill.z), S.WZ(S.grill.x, S.grill.z)], l = Math.hypot(g[0] - p0.x, g[1] - p0.z);
      r.ctx.carSpeed = speed;
      let nearest = 9;
      run(r, 1.6 + (l + 3) / speed, (t) => {
        const s = (t - 1.6) * speed;
        if (s < 0) { const q = beside(r, far - s, half - 1.5 * Math.min(1, -s / 20)); r.ctx.carPos.set(q.x, q.y, q.z); return; }
        r.ctx.carPos.set(p0.x + ((g[0] - p0.x) / l) * s, r.layout.sampleGroundHeight(g[0], g[1]), p0.z + ((g[1] - p0.z) / l) * s);
        for (const a of people(r)) nearest = Math.min(nearest, off(a, S.X(r.ctx.carPos.x, r.ctx.carPos.z), S.Z(r.ctx.carPos.x, r.ctx.carPos.z)));
      }, 1 / 60);
      expect(nearest, `${speed} m/s`).toBeGreaterThan(1.2); // half a car and half a person
      r.ctx.carSpeed = 0; r.ctx.carPos.set(0, -900, 0);
      run(r, 75);
      expect(people(r).filter((a) => a.over)).toHaveLength(0);
      expect(faults(r)).toEqual([]);
    }
  });

  it.each(DEEP)("keeps campers clear of a fire that outlasts their usual stand-back time on %s", (name) => {
    const r = real(name, 0), { S, crowd, camp } = r;
    crowd.externalRescue = true;
    crowd.relay = camp;
    run(r, 6);
    const pos = new THREE.Vector3(S.WX(S.grill.x, S.grill.z), S.py, S.WZ(S.grill.x, S.grill.z));
    const f = { id: 81, pos, active: true };
    crowd._effects.getWorldFires = () => [f];
    const dist = a => off(a, S.grill.x, S.grill.z);
    const near = people(r).filter(a => dist(a) < 3.5);
    expect(near.length).toBeGreaterThanOrEqual(3);
    const last = new Map(near.map(a => [a, [a.x, a.z]]));
    let closest = Infinity, step = 0, throughFurniture = 0;
    crowd.notify("fire", { id: f.id, pos, radius: 2.5, durationSec: 85 });
    run(r, 30, t => {
      for (const a of near) {
        const p = last.get(a);
        step = Math.max(step, off(a, p[0], p[1]));
        p[0] = a.x; p[1] = a.z;
        if (t > 1 && t < 4 && S.hit(a.x, a.z, 0.01)) throughFurniture++;
      }
      if (t > 6) for (const a of people(r)) closest = Math.min(closest, dist(a));
    });
    expect(near.every(a => a.active && a.over && !a.cheering)).toBe(true);
    expect(closest).toBeGreaterThan(4.4);
    expect(step).toBeLessThan(5.2 * DT);
    expect(throughFurniture).toBe(0);
    expect(crowd.stats.marshalDispatches).toBe(0);
    f.active = false;
    run(r, 20);
    expect(crowd.stats.fires).toBe(0);
    expect(near.some(a => !a.over)).toBe(true);
  });
});
