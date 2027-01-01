import { describe, it, expect } from "vitest";
import { readFileSync, statSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import path from "node:path";
import * as THREE from "../public/vendor/three.module.js";
import { assignFaces, bodyOf, BODIES, coatOf, createNearPeople, FACES, hairAndHat, nearStage, pickFace, readPeople, STYLES } from "../public/js/people-near.js";

const PUBLIC = path.resolve(import.meta.dirname, "../public"), REC = 20;
const FILES = ["models/people.bin", "textures/people_faces.webp", "textures/people_folds.webp", "textures/people_hair.webp", "textures/people_masks.webp", "textures/people_shirts.webp", "textures/people_windows.webp"];
const LIGHT = 0xe0c8b0, DARK = 0x704c40;
const file = () => { const b = gunzipSync(readFileSync(path.join(PUBLIC, FILES[0]))); return readPeople(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); };

describe("faces", () => {
  it("gives a child a child's face, a woman a woman's, and stays with the colour of the skin", () => {
    for (let i = 0; i < 200; i++) {
      const seed = i / 200;
      expect(FACES[pickFace({ kid: true, slight: true, skin: LIGHT, seed })].kids).toBe(1);
      expect(FACES[pickFace({ slight: true, skin: DARK, seed })]).toMatchObject({ women: 1, tone: 2 });
      expect(FACES[pickFace({ skin: LIGHT, beard: true, seed })]).toMatchObject({ men: 1, tone: 0, beard: 1 });
    }
  });

  it("lets no neighbour in a stand wear the same face, and changes nothing else in the records", () => {
    const n = 40 * 8, a = new Float32Array(n * REC), x = (i) => (Math.sin(i * 127.1) * 43758.5453) % 1;
    for (let i = 0; i < n; i++) a.set([(i % 40) * 0.55, Math.floor(i / 40) * 0.42, Math.floor(i / 40) * 0.8, 0, Math.abs(x(i)), 0, i % 2 ? 262144 : 0, 1, 0, 0, 0, i % 3 ? LIGHT : DARK, 0x305040, 0, 0, 0, 0, 5 + (i % 3) * 64, 0, 0], i * REC);
    const before = a.slice();
    assignFaces(a, n, REC);
    const face = i => (a[i * REC + 17] >> 10) & 31;
    let same = 0;
    for (let i = 0; i < n; i++) {
      const kinds = a[i * REC + 17];
      expect(kinds & 1023).toBe(before[i * REC + 17]);
      expect(face(i)).toBeGreaterThan(0);
      expect(kinds >> 15).toBe(i % 2);
      for (let k = 0; k < REC; k++) if (k !== 17) expect(a[i * REC + k]).toBe(before[i * REC + k]);
      if (i % 40 && face(i - 1) === face(i)) same++;
      if (i % 40 > 1 && face(i - 2) === face(i)) same++;
      if (i >= 40 && face(i - 40) === face(i)) same++;
    }
    expect(same).toBe(0);
  });
});

describe("where the people come from", () => {
  it("is still handed everybody by the stands, the reactions, the camps and the windows", () => {
    const calls = { "crowd-mesh.js": "createNearPeople(", "crowd-life.js": "nearStage.current?.adopt(this)", "race-day-world.js": "nearStage.lend(this)", "street-city.js": "uTownFolk: windowPeople" };
    for (const [file, call] of Object.entries(calls)) expect(readFileSync(path.join(PUBLIC, "js", file), "utf8"), `${file} has lost its people: block figures would come back near the camera`).toContain(call);
  });
});

describe("hair, hats and bodies", () => {
  it("answers with styles that exist, and never a big head of hair below a hat", () => {
    const big = ["short", "parted", "messy", "curly", "afro", "thin", "bob"].map((s) => STYLES.indexOf(s) + 1);
    for (let head = 0; head < 8; head++) for (let face = 0; face < FACES.length; face++) for (let i = 0; i < 12; i++) {
      const [hair, hat] = hairAndHat(head, { kid: !!FACES[face].kids, slight: !FACES[face].men, face, tone: FACES[face].tone, seed: i / 12, dark: i % 2 }, [0, 0]);
      expect(hair).toBeLessThanOrEqual(STYLES.length);
      expect(["cap", "beanie", "hat", undefined]).toContain(STYLES[hat - 1]);
      if (hat) expect(big).not.toContain(hair);
    }
  });

  it("chooses the body by what the far figure already shows", () => {
    const of = (p) => BODIES[bodyOf({ girth: 0, design: 0, flags: 0, ...p })];
    expect([of({}), of({ slight: true }), of({ kid: true, slight: true }), of({ girth: 0.2 }), of({ slight: true, grey: true }), of({ design: 8, flags: 16 }), of({ slight: true, gown: true })]).toEqual(["man", "woman", "child", "heavy", "elder", "jacket", "dress"]);
    expect(of({ design: 8 })).toBe("man");
  });
});

describe("rain", () => {
  it("puts a coat on most visitors, by the same sign as in the stands", () => {
    const coats = Array.from({ length: 500 }, (_, i) => coatOf(i / 500));
    expect(new Set(coats)).toEqual(new Set([0, 131072]));
    expect(coats.filter(Boolean).length / 500).toBeGreaterThan(0.6);
    expect(coats.filter(Boolean).length / 500).toBeLessThan(0.85);
  });
});

describe("the files", () => {
  function checkSleeves(lod, lift, bend) {
    const f = file(), rest = [], posed = [], normals = [];
    const delta = new THREE.Vector3(), face = new THREE.Vector3(), other = new THREE.Vector3();
    let edges = 0, stretched = 0, folded = 0, samples = 0;
    // Both arms, including the sleeve seam. Skin the mesh in chest space
    // using the same translations, joint order and weights as nearVertex.
    for (let body = 0; body < f.bodies.length; body++) {
      const { start, count } = f.ranges[body * 3 + lod], joints = [
        new THREE.Matrix4().makeTranslation(0, -.11, 0), new THREE.Matrix4(), new THREE.Matrix4().makeTranslation(0, .48, 0),
      ];
      for (const side of [1, -1]) {
        const upper = new THREE.Matrix4().makeRotationX(-lift).multiply(new THREE.Matrix4().makeRotationZ(side * .08))
          .multiply(new THREE.Matrix4().makeRotationY(-side * .405)).setPosition(side * .193, .42, 0);
        joints.push(upper, upper.clone().multiply(new THREE.Matrix4().makeTranslation(0, -.28, 0)).multiply(new THREE.Matrix4().makeRotationX(-bend)));
      }
      const bind = [], frame = joints.map(m => m.clone());
      joints.forEach((joint, k) => {
        const at = 4 * (body * 42 + k * 3);
        bind.push(new THREE.Matrix4().set(...f.frames.subarray(at, at + 12), 0, 0, 0, 1));
        joint.multiply(bind[k]);
      });
      for (let j = start; j < start + count; j++) {
        const i = f.idx[j], v = i * 4;
        if (rest[i] || f.ex[v] || f.ex[v + 2]) continue;
        const p = new THREE.Vector3().fromArray(f.pos, v).multiplyScalar(2 / 32767);
        const n = new THREE.Vector3().fromArray(f.nrm, v).normalize();
        const a = new THREE.Vector3(), b = new THREE.Vector3();
        let weight = 0;
        for (let k = v; k < v + 4; k++) {
          const bone = joints[f.bone[k]], w = f.wt[k];
          if (!bone || w < 2) continue;
          const row = f.bone[k];
          if ((row === 3 || row === 5) && w < 255 && f.ex[v + 1] < 68) {
            // Mirror the upper arm correction in nearVertex before the
            // joint transform. Keep the normal independent of the fold.
            delta.copy(p).applyMatrix4(bind[row]);
            const up = THREE.MathUtils.smoothstep(-frame[row].elements[5], -.40, .86);
            const arc = 1.22 * (1 - w / 255) * up * (1 - THREE.MathUtils.smoothstep(delta.length(), .109, .26));
            const phase = .5 - w / 255, c = arc * (.21 + 1.29 * phase), s = arc * (1 + .46 * phase);
            const { y, z } = delta;
            delta.y += y * c - z * s;
            delta.z += z * c + y * s;
            a.addScaledVector(delta.applyMatrix4(frame[row]), w);
          } else a.addScaledVector(delta.copy(p).applyMatrix4(bone), w);
          b.addScaledVector(delta.copy(n).transformDirection(bone), w);
          weight += w;
        }
        if (weight) { rest[i] = p; posed[i] = a.divideScalar(weight); normals[i] = b.normalize(); }
      }
      for (let j = start; j < start + count; j += 3) {
        const a = f.idx[j], b = f.idx[j + 1], c = f.idx[j + 2];
        if (!rest[a] || !rest[b] || !rest[c]) continue;
        const arm = Math.max(f.ex[a * 4 + 1], f.ex[b * 4 + 1], f.ex[c * 4 + 1]);
        if (!arm || arm > 120) continue;
        for (let k = 0; k < 3; k++) {
          const u = f.idx[j + k], v = f.idx[j + (k + 1) % 3], length = rest[u].distanceTo(rest[v]);
          if (length < .009) continue;
          edges++;
          if (posed[u].distanceTo(posed[v]) - length > .05) stretched++;
        }
        face.crossVectors(delta.subVectors(posed[b], posed[a]), other.subVectors(posed[c], posed[a]));
        if (face.lengthSq() < 1e-10) continue;
        samples++;
        if (face.dot(delta.addVectors(normals[a], normals[b]).add(normals[c])) < 0) folded++;
      }
    }
    return { edges, stretched, folded, samples };
  }

  it("keeps the shirt and elbow together when the hands rise to film", () => {
    const { edges, stretched, folded, samples } = checkSleeves(0, 1.14, 1.69);
    expect(edges).toBeGreaterThan(27000);
    expect(stretched).toBe(0);
    expect(samples).toBeGreaterThan(9000);
    // A tight fold can reverse a small face. A whole patch of reversed
    // faces made a deep, sharply shaded dent at the armpit.
    expect(folded / samples).toBeLessThan(.015);
  });

  it("keeps the shoulder from folding in and stretching when both arms go overhead", () => {
    // Cover the three vertex budgets separately. A high-resolution
    // shirt has enough small faces to hide problems on the coarse one.
    const limits = [
      { folds: .04, stretched: 60, min: 9500 },
      { folds: .065, stretched: 110, min: 2200 },
      { folds: .10, stretched: 140, min: 700 },
    ];
    for (const [lod, limit] of limits.entries()) {
      const overhead = checkSleeves(lod, 2.74, .35);
      expect(overhead.samples).toBeGreaterThan(limit.min);
      expect(overhead.folded / overhead.samples).toBeLessThan(limit.folds);
      expect(overhead.stretched).toBeLessThan(limit.stretched);
    }
  });

  it("stay below 2.5 MB on the wire", () => {
    expect(FILES.reduce((s, f) => s + statSync(path.join(PUBLIC, f)).size, 0)).toBeLessThan(2.5e6);
  });

  it("preserves both detailed grips with a closed seam on the middle models", () => {
    const f = file();
    const key = v => [f.pos[4*v], f.pos[4*v+1], f.pos[4*v+2]].join("/");
    const along = v => f.ex[4*v] === 0 ? f.ex[4*v+1] : 0;
    for (let body = 0; body < f.bodies.length; body++) {
      const get = level => {
        const r = f.ranges[body * 3 + level];
        return f.idx.subarray(r.start, r.start + r.count);
      };
      const hand = new Set(Array.from(get(0)).filter(v => along(v) >= 176).map(key));
      const middle = get(1), left = new Set(), right = new Set(), edges = new Map();
      for (let i = 0; i < middle.length; i += 3) for (let j = 0; j < 3; j++) {
        const u = middle[i+j], v = middle[i+(j+1)%3];
        if (along(u) >= 176) (f.pos[4*u] > 0 ? left : right).add(key(u));
        if (Math.min(along(u), along(v)) < 125) continue;
        const a = key(u), b = key(v);
        if (a === b || edges.has(a+" "+b)) throw Error("Degenerate finger edge on " + f.bodies[body]);
        edges.set(a+" "+b, b+" "+a);
      }
      for (const reverse of edges.values()) {
        if (!edges.has(reverse)) throw Error("Open wrist on " + f.bodies[body]);
      }
      for (const tips of [left, right]) {
        expect(tips.size).toBeGreaterThan(55);
        expect([...tips].every(p => hand.has(p))).toBe(true);
      }
    }
  });

  it("keeps the longest hair clear of the nape on every body", () => {
    const { shapes, wide, styles, bodies, frames } = file();
    for (let body = 0; body < bodies.length; body++) {
      const neck = frames[(body * 42 + 39) * 4 + 3];
      for (const name of ["long", "wavy"]) {
        const at = (body * styles.length + styles.indexOf(name)) * wide * 4;
        let nearest = Infinity;
        for (let i = at; i < at + wide * 4; i += 8) {
          // Sample the central 124 mm of hair below the collar.
          const drop = neck - shapes[i + 1];
          if (drop > .035 && drop < .185 && Math.abs(shapes[i]) < .062 && shapes[i + 2] < -.05)
            nearest = Math.min(nearest, -shapes[i + 2]);
        }
        expect(nearest).toBeGreaterThan(.115);
        expect(nearest).toBeLessThan(.20);
      }
    }
  });

  it("closes each hair and hat crown across the UV seam", () => {
    const { shapes, wide, nr, nt } = file();
    for (let j = 0; j < shapes.length; j += wide * 4) {
      for (let i = 1; i <= nt; i++) {
        const at = j + i * nr * 8;
        for (let k = 0; k < 7; k++) {
          if (shapes[at + k] !== shapes[j + k]) throw Error("Open crown at " + at + " channel " + k);
        }
      }
    }
  });

  it("hold seven whole bodies in three levels that share one geometry", () => {
    const f = file();
    expect(f.bodies).toEqual(BODIES);
    expect(f.styles).toEqual(STYLES);
    expect(f.ranges.length).toBe(BODIES.length * 3);
    expect(f.ranges.at(-1).start + f.ranges.at(-1).count).toBe(f.idx.length);
    f.ranges.forEach((r, i) => expect(r.triangles).toBeLessThan([8200, 2000, 800][i % 3]));
    // the fullest stand: eight fine, twenty plain and three hundred coarse people
    expect(8 * f.ranges[0].triangles + 20 * f.ranges[1].triangles + 312 * f.ranges[2].triangles).toBeLessThan(400000);
    let top = 0;
    for (const i of f.idx) if (i > top) top = i;
    expect(top).toBeLessThan(f.vertices);
    for (let v = 0; v < f.vertices; v++) {
      const w = f.wt[v * 4] + f.wt[v * 4 + 1] + f.wt[v * 4 + 2] + f.wt[v * 4 + 3];
      if (f.ex[v * 4] < 4 && w !== 255) throw new Error(`vertex ${v} weighs ${w}`);
      if (Math.max(f.bone[v * 4], f.bone[v * 4 + 1], f.bone[v * 4 + 2], f.bone[v * 4 + 3]) > 12) throw new Error(`vertex ${v} has no such bone`);
    }
  });
});

describe("who is drawn", () => {
  const u = (value) => ({ value });
  function stage() {
    const pool = { array: new Float32Array(80 * REC), buffer: null, count: 0, cap: 80 };
    pool.buffer = new THREE.InstancedInterleavedBuffer(pool.array, REC, 1);
    const near = createNearPeople({ atmosphere: null, crowdVertex: "void crowdVertex(out vec3 a, out vec3 b) { a = b = vec3(0.0); }", uniforms: { uCrowdWet: u(0), uCrowdNight: u(0) }, pool, REC });
    return { pool, near, cam: new THREE.PerspectiveCamera(120) };
  }
  const people = (pool, n) => { for (let i = 0; i < n; i++) pool.array.set([(i % 10) * 0.6 - 3, 0, -2 - Math.floor(i / 10), 0, (i * 0.137) % 1, 0, 7 + (i % 2 ? 262144 : 0), 1, 0x405060, 0, 0x203040, LIGHT, 0x305040, 0, 0, 0, 0, (1 + (i % 11)) * 1024, 0, 0], i * REC); pool.count = n; };
  const actor = (i) => ({ i, mi: i, role: 1, gen: 1, active: true, shown: true, ghost: false, zeroed: false, helmProp: -1, capProp: -1, x: i, y: 0, z: -3, scale: 1, seed: 0.3 + i * 0.1 });
  function walkers(n) {
    const mult = [1, 1, 1, 1, 2, 2, 2, 2], _bodyArr = mult.map((m) => Float32Array.from({ length: 128 * m * 16 }, (_, k) => ((k % 16) % 5 ? 0 : 1)));
    return { _actors: Array.from({ length: n }, (_, i) => actor(i)), _bodyMult: mult, _bodyArr, _body: mult.map((m) => ({ instanceColor: { array: new Float32Array(128 * m * 3).fill(0.4) }, instanceMatrix: { needsUpdate: false } })), _trim: mult.map((m) => ({ array: new Float32Array(128 * m * 4).fill(0.4) })) };
  }

  function groundWalk(a) {
    Object.assign(a, { x: 0, onScreen: true, posed: true, yaw: 0, fr: new Float64Array(108), tread: { walkRoute: true } });
    a.fr[11] = a.fr[47] = a.z;
    a.fr[22] = .86;
    for (const j of [72, 84]) a.fr.set([1, 0, 0, 0, 1, 0, 0, 0, 1, j === 72 ? .12 : -.12, .097, a.z], j);
  }

  it("follows each walking shoe independently and fades its contact during the swing", () => {
    const { near } = stage(), L = walkers(1), a = L._actors[0];
    const shade = near.root.getObjectByName("Shade below people");
    const m = shade.instanceMatrix.array, dark = shade.geometry.getAttribute("aDark").array;
    groundWalk(a);
    near.adopt(L);
    expect(shade.count).toBe(3);
    expect(m[16 + 12]).toBeCloseTo(.12);
    expect(m[32 + 12]).toBeCloseTo(-.12);
    const planted = dark[1], other = dark[2];
    a.fr[82] += .046;
    near.adopt(L);
    // As the foot leaves the ground its penumbra should no longer
    // read as a second dark footprint on the road.
    expect(dark[1]).toBeLessThan(.25 * planted);
    expect(dark[1]).toBeGreaterThan(0);
    expect(dark[2]).toBe(other);
    a.fr[82] += .11;
    near.adopt(L);
    expect(shade.count).toBe(2);
    expect(m[16 + 12]).toBeCloseTo(-.12);
    // An aisle or a supported pose owns its own ground plane.
    a.tread.flight = {};
    near.adopt(L);
    expect(shade.count).toBe(1);
    a.tread.flight = null;
    a.tread.walkRoute = false;
    near.adopt(L);
    expect(shade.count).toBe(1);
  });

  it("keeps all existing body shadows when every nearby walker has both boots down", () => {
    const { near } = stage(), L = walkers(96);
    L._actors.forEach(groundWalk);
    near.adopt(L);
    const shade = near.root.getObjectByName("Shade below people");
    const m = shade.instanceMatrix.array;
    let body = 0;
    for (let i = 0; i < shade.count; i++) if (m[16 * i + 13] > .015) body++;
    expect(body).toBe(96);
    expect(shade.count).toBeGreaterThan(body);
    expect(shade.count + 320).toBeLessThanOrEqual(shade.instanceMatrix.count);
  });

  it("keeps the ground shadow off the parent when the seated child cheers", () => {
    const { near } = stage(), L = walkers(1), a = L._actors[0];
    const shade = near.root.getObjectByName("Shade below people");
    Object.assign(a, { onScreen: true, posed: true, fr: new Float32Array(48), y: 1.34, attachTo: 3 });
    a.fr[22] = a.y + .6;
    near.adopt(L);
    expect(shade.count).toBe(0);
    a.attachTo = -1;
    a.y = 0;
    a.setDown = { lift: 1.34 };
    a.lift = 1.34;
    near.adopt(L);
    expect(shade.count).toBe(0);
    a.lift = .09;
    near.adopt(L);
    expect(shade.count).toBe(1);
    expect(shade.instanceMatrix.array[13]).toBeCloseTo(.02);
    const part = shade.geometry.getAttribute("aDark").array[0];
    a.lift = 0;
    a.setDown = null;
    near.adopt(L);
    expect(part).toBeGreaterThan(0);
    expect(part).toBeLessThan(shade.geometry.getAttribute("aDark").array[0]);
  });

  it("uses increasing smoothstep edges for seams and trim on every graphics driver", () => {
    const { near } = stage();
    const shader = { uniforms: {}, vertexShader: "", fragmentShader: "#include <common>" };
    near.mesh.material.onBeforeCompile(shader);
    // GLSL leaves the result undefined when the first edge meets or passes the second.
    const pairs = [...shader.fragmentShader.matchAll(/smoothstep\(\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*,/g)];
    expect(pairs.length).toBeGreaterThan(0);
    for (const [expr, lo, hi] of pairs) expect(+lo, expr).toBeLessThan(+hi);
  });

  it("builds its small shaders while the game loads, before any file is there, and only once", () => {
    const { near } = stage(), seen = [], home = { name: "picture" }, renderer = {
      at: home, getRenderTarget() { return this.at; }, setRenderTarget(t) { this.at = t; }, getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0,
      compile(scene) { scene.traverse((o) => { if (o.isPoints) seen.push([o.material.name, this.at?.texture?.type === THREE.FloatType, o.uuid]); }); },
    };
    near.prewarm(renderer); near.prewarm(renderer);
    expect(seen.map((s) => s[0])).toContain("Poses of the crowd");
    expect(seen.every((s) => s[1])).toBe(true); // with the target it will be drawn to: that decides the shader
    expect(new Set(seen.map((s) => s[2])).size).toBe(seen.length / 2);
    expect(renderer.at).toBe(home); expect(near.ready).toBe(false);
  });

  it("primes an indexed batch with the actual layout, only during warm-up", () => {
    const { near } = stage(), { mesh } = near, scene = new THREE.Scene();
    const layout = () => Object.entries(mesh.geometry.attributes).map(([name, attr]) =>
      [name, attr.array.constructor.name, attr.itemSize, attr.normalized]);
    const before = layout(), index = mesh.geometry.index.array.constructor;
    const draw = () => {
      mesh.onBeforeRender({}, scene);
      const n = mesh._multiDrawCount;
      mesh.onAfterRender();
      return n;
    };
    expect(draw()).toBe(0);
    scene.userData.apexPrewarm = true;
    expect(draw()).toBe(1);
    expect(mesh._multiDrawCounts[0]).toBe(3);
    expect(mesh._multiDrawCount).toBe(0);
    expect(mesh.visible).toBe(false);
    near.use(file(), {});
    expect(layout()).toEqual(before);
    expect(mesh.geometry.index.array.constructor).toBe(index);
    expect(draw()).toBe(1);
    delete scene.userData.apexPrewarm;
    expect(draw()).toBe(0);
  });

  it("draws nobody until the files are there", () => {
    const { pool, near, cam } = stage();
    people(pool, 20);
    near.choose(cam, 12, 1, 1);
    expect(near.mesh.visible).toBe(false);
    expect(near.adopt(walkers(2))).toBe(null);
  });

  it("keeps both shoes and all four wheels on their own concrete step in one contact pass", () => {
    const { pool, near, cam } = stage();
    near.use(file(), {});
    people(pool, 10);
    const shade = near.root.getObjectByName("Shade below people");
    // The remaining eight are on grass and get the existing ground shade.
    pool.array[4 * REC + 6] = 4 | 8;
    pool.array[5 * REC + 6] = 4 | 8192;
    pool.array[5 * REC + 1] = 0.49;
    near.choose(cam, 12, 1, 1);
    expect(shade.visible).toBe(true);
    expect(shade.count).toBe(6);
    const values = Array.from(shade.geometry.getAttribute("aDark").array.slice(0, shade.count));
    expect(values.map(v => -v - 1).sort((a,b) => a - b)).toEqual([32,33,42,43,44,45]);
    values.forEach((v,i) => {
      const row = (-v - 1) >> 3;
      expect(shade.instanceMatrix.array[i*16 + 13]).toBeCloseTo(pool.array[row*REC + 1] + .006);
    });
    near.hide();
    expect(shade.visible).toBe(false);
    pool.count = 0;
    near.choose(cam, 12, 1, 1);
    expect(shade.count).toBe(0);
  });

  it("draws everybody of the near pool once, eight of them finely, in one call", () => {
    const { pool, near, cam } = stage();
    near.use(file(), {});
    people(pool, 60);
    const s = near.choose(cam, 12, 1, 1);
    expect([s.fine, s.fine + s.plain + s.coarse, s.draws]).toEqual([8, 60, 1]);
    expect(s.plain).toBeGreaterThan(5);
    expect(s.plain).toBeLessThanOrEqual(24);
    expect(near.mesh._multiDrawCount).toBe(60);
    const first = Array.from(near.mesh._multiDrawStarts.slice(0, 8));
    near.choose(cam, 12, 1, 1);
    expect(Array.from(near.mesh._multiDrawStarts.slice(0, 8))).toEqual(first);
    near.hide();
    expect(near.mesh.visible).toBe(false);
  });

  it("keeps a visible gesture detailed when closer shoulders graze a narrow shot", () => {
    const { pool, near, cam } = stage();
    near.use(file(), {});
    people(pool, 9);
    cam.fov = 32;
    cam.position.y = 1.15;
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
    for (let i = 0; i < 9; i++) {
      pool.array[i * REC] = i === 8 ? 0 : (i % 2 ? 1 : -1) * (1 + .035 * i);
      pool.array[i * REC + 2] = i === 8 ? -3.75 : -2;
    }
    const shader = { uniforms: {}, vertexShader: "", fragmentShader: "" };
    near.mesh.material.onBeforeCompile(shader);
    const rows = shader.uniforms.uPeople.value.image.data;
    const picks = () => {
      const s = near.choose(cam, 12, 1, 1);
      expect(s.fine + s.plain + s.coarse).toBe(9);
      return Array.from({ length: s.fine }, (_, i) => rows[i * 16 + 12]);
    };
    expect(picks()).toContain(9);
    cam.position.x = -.05;
    cam.updateMatrixWorld();
    expect(picks()).toContain(9);
    const moved = new THREE.Vector3(-2.15, .8, -3.75);
    const s = near.choose(cam, 12, 1, 1, (_, off) => off === 8 * REC ? moved : null);
    expect(s.fine).toBe(8);
    expect(Array.from({ length: 8 }, (_, i) => rows[i * 16 + 12])).not.toContain(9);
  });

  it("keeps a runner in a tight tracking shot after the original seat leaves the lens", () => {
    const { pool, near, cam } = stage();
    near.use(file(), {});
    people(pool, 1);
    pool.array[0] = 5.5;
    cam.fov = 27;
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
    const inFrame = new THREE.Vector3(0, 0.8, -2);
    const show = (radius, moved) => {
      const s = near.choose(cam, radius, 1, 1, moved);
      return [s.fine, s.fine + s.plain + s.coarse, s.draws];
    };
    expect(show(12)).toEqual([0, 0, 0]);
    expect(show(12, () => inFrame)).toEqual([1, 1, 1]);
    expect(show(4, () => inFrame)).toEqual([0, 0, 0]); // middle tier still owns this seat
    expect(show(12)).toEqual([0, 0, 0]);
    pool.array[0] = 0;
    expect(show(12, () => new THREE.Vector3(5, 0.8, -2))).toEqual([0, 0, 0]);
    expect(show(12)).toEqual([1, 1, 1]);
  });

  it("spends the same limited fine slots and draw on the shifted crowd at each quality", () => {
    const { pool, near, cam } = stage();
    near.use(file(), {});
    people(pool, 60);
    const at = new THREE.Vector3();
    const moved = (a, o) => at.set(a[o] * 0.8, 0.8, a[o+2] + 0.1);
    for (const quality of [0.4, 0.7, 1]) {
      const s = near.choose(cam, 12, 1, quality, moved);
      expect([s.fine, s.fine + s.plain + s.coarse, s.draws]).toEqual([Math.round(8 * quality), 60, 1]);
    }
  });

  it("keeps each walking hand's own finger bend on the close model and clears it on reuse", () => {
    const { near, cam } = stage(), model = file();
    near.use(model, {});
    near.choose(cam, 12, 1, 1);
    const shader = { uniforms: {}, vertexShader: "#include <batching_pars_vertex>", fragmentShader: "" };
    near.mesh.material.onBeforeCompile(shader);
    const pose = shader.uniforms.uPoseLife.value.image.data;
    const L = walkers(1), a = L._actors[0];
    a.leftHand = [0, 0, 0.24];
    a.rightHand = [0, 0, 1.05];
    a.cupWrist = [0.11, 0.12, -0.38, 0.55];
    nearStage.current.adopt(L);
    expect(pose[4 * 12 + 3]).toBeCloseTo(Math.sin(0.24));
    expect(pose[6 * 12 + 3]).toBeCloseTo(Math.sin(1.05));
    expect(pose[4 * 12 + 7]).toBeCloseTo(0.11);
    expect(pose[4 * 12 + 11]).toBeCloseTo(0.12);
    expect(pose[6 * 12 + 7]).toBeCloseTo(-0.38);
    expect(pose[6 * 12 + 11]).toBeCloseTo(0.55);
    expect(pose[3 * 12 + 3]).toBe(0);
    expect(shader.vertexShader).toContain("nFrom != 2 && (k == 4 || k == 6)");
    expect(shader.vertexShader).toContain("lifeHeadScale(seed)");
    expect(a.lipY).toBeGreaterThan(0.09);
    expect(a.lipZ).toBeGreaterThan(0.09);
    a.cupWrist.push(1);
    // The close model hides the coarse matrices until the next animation tick.
    L._bodyArr = walkers(1)._bodyArr;
    nearStage.current.adopt(L);
    expect(pose[4 * 12 + 11]).toBeCloseTo(4.12);
    expect(pose[6 * 12 + 11]).toBeCloseTo(0.55);
    a.cupWrist[4] = 1 | 2 | 4;
    L._bodyArr = walkers(1)._bodyArr;
    nearStage.current.adopt(L);
    expect(pose[4 * 12 + 3]).toBeCloseTo(Math.sin(0.24));
    expect(pose[6 * 12 + 3]).toBe(3);
    expect(pose[6 * 12 + 11]).toBeCloseTo(4.55);
    expect(shader.vertexShader).toContain("nCurl > 2.5 && nFrom == 1 && k == 6");
    // The same channel opens the thumb of a child carrying a programme.
    a.cupWrist[4] = 2 | 8;
    a.cupWrist[5] = .75;
    L._bodyArr = walkers(1)._bodyArr;
    nearStage.current.adopt(L);
    expect(pose[6 * 12 + 3]).toBe(3.75);
    expect(pose[6 * 12 + 11]).toBeCloseTo(4.55);
    // Each grip point and normal share a row in the existing table.
    const { data, width } = shader.uniforms.uBodies.value.image;
    expect(data).toBe(model.poses);
    let next = model.frames.length / 4;
    for (const vertex of new Set(model.idx.subarray(0, model.ranges[3].start))) {
      const i = vertex * 4;
      if (model.bone[i] !== 6 || model.ex[i + 1] / 80 < 1.95) continue;
      const address = model.uv[i + 2];
      expect(address).toBeGreaterThanOrEqual(model.frames.length / 4);
      expect(address % width).toBeLessThan(width - 1);
      next = Math.max(next, address + 2);
    }
    expect(data.length).toBe(Math.ceil(next / width) * width * 4);
    const B = walkers(1);
    B._actors[0].gen++;
    nearStage.current.adopt(B);
    expect(pose[4 * 12 + 3]).toBe(0);
    expect(pose[6 * 12 + 3]).toBe(0);
    expect(pose[6 * 12 + 7]).toBe(0);
    expect(pose[6 * 12 + 11]).toBe(0);
  });

  it("takes over walkers and gives them back unharmed", () => {
    const { near, cam } = stage();
    near.use(file(), {});
    near.choose(cam, 12, 1, 1);
    const L = walkers(3), was = L._bodyArr.map((a) => a.slice());
    const on = nearStage.current.adopt(L);
    expect(Array.from(on.slice(0, 4))).toEqual([1, 1, 1, 0]);
    expect(L._bodyArr[1].slice(0, 16).every((x) => x === 0)).toBe(true);
    // the next frame finds the folded bodies and leaves them folded
    expect(nearStage.current.adopt(L)[0]).toBe(1);
    // one walks off, one leaves the pool of actors
    L._actors[1].x = 500;
    L._actors[2].active = false;
    nearStage.current.adopt(L);
    L._bodyArr.forEach((a, m) => { const k = L._bodyMult[m] * 16; expect(Array.from(a.slice(k, 2 * k))).toEqual(Array.from(was[m].slice(k, 2 * k))); });
  });

  it("leaves the people of the rescue crews and whoever wears a helmet alone", () => {
    const { near, cam } = stage();
    near.use(file(), {});
    near.choose(cam, 12, 1, 1);
    const L = walkers(3);
    L._actors[0].role = 10; L._actors[1].helmProp = 4;
    const on = nearStage.current.adopt(L);
    expect(Array.from(on.slice(0, 3))).toEqual([0, 0, 1]);
  });
});
