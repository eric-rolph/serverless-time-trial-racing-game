import { existsSync, readFileSync } from "node:fs";
import zlib from "node:zlib";
import { describe, expect, it } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { Lighting, applyWorldAtmosphere, WORLD_ATMO } from "../public/js/lighting.js";
import { LAND_ORDER, LANDS, buildHills, landOf, landPose, meetLand, unpackLand } from "../public/js/nature-hills.js";
import { ROCK_FILES, buildRocks, planRocks, rockInBox, rockMaterial, standing, unpackRocks } from "../public/js/nature-rocks.js";
import { rockRing } from "../public/js/world-colliders.js";
import { MOODS, moodByKey } from "../public/js/track-moods.js";
import { AIR, CLOUD_TILE, CloudLayer, layerFor, setAir, sightOf } from "../public/js/nature-sky.js";

const SITES = ["alpine", "eifel", "moab"], ALL = Object.values(LANDS).flat(), siteOf = (name) => name.replace(/\d+$/, "");
const file = (name) => new URL(`../public/textures/land/${name}`, import.meta.url);
const read = (site) => unpackLand(new Uint8Array(zlib.inflateSync(readFileSync(file(`${site}_land.bin`)))));
const blank = new THREE.Texture();
const hillsOf = (site, land, pose = landPose(0x1234n, site, 500)) => buildHills({ gis: { site, land, color: blank, shape: blank, trees: blank, canopy: site === "moab" ? null : blank, wall: site === "eifel" ? null : blank }, cx: 40, cz: -30, groundY: 2, pose });

describe("the land beyond the circuit", () => {
  it.each(ALL)("%s: the file holds a closed ground, rows of trees and houses that stand on it", (name) => {
    const site = siteOf(name), { head, place, index, rows, houses } = read(name), n = head.verts;
    expect(index).toHaveLength(head.tris * 3);
    expect(head.sector[0]).toBe(0);
    expect(head.sector.at(-1)).toBe(head.tris);
    for (let k = 1; k < head.sector.length; k++) expect(head.sector[k]).toBeGreaterThan(head.sector[k - 1]);
    expect(head.rowSector.at(-1)).toBe(head.rows);
    let highest = 0, down = 0, widest = 0;
    const span = Math.log(head.r1 / head.r0), at = (v) => {
      const a = (place[v * 4] / head.step) * Math.PI * 2, r = head.r0 * Math.exp((((place[v * 4 + 1] / 65535) * 1023 + 0.5) / 1024) * span);
      return [Math.cos(a) * r, Math.sin(a) * r];
    };
    for (let i = 0; i < index.length; i += 3) {
      const [a, b, c] = [at(index[i]), at(index[i + 1]), at(index[i + 2])];
      highest = Math.max(highest, index[i], index[i + 1], index[i + 2]);
      const u = [0, 1, 2].map((q) => place[index[i + q] * 4] / head.step);
      widest = Math.max(widest, Math.max(...u) - Math.min(...u));
      if ((b[1] - a[1]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[1] - a[1]) < 0) down++;
    }
    expect(highest).toBe(n - 1);
    expect(down).toBe(0); // every triangle can be seen from above
    expect(widest).toBeLessThan(0.03); // and none cuts across the circuit
    let near = Infinity;
    for (const t of [rows, houses]) for (let i = 0; i < t.count; i++) near = Math.min(near, t.spot[i * 4 + 1]);
    expect(near).toBeGreaterThan(0);
    if (site === "moab") expect(rows.count + houses.count).toBe(0); // open desert
    else { expect(rows.count).toBeGreaterThan(5000); expect(houses.count).toBeGreaterThan(200); }
    for (const part of ["color.webp", "shape.webp"]) expect(existsSync(file(`${name}_${part}`))).toBe(true);
  });

  it("stands the same way round one circuit every time, and otherwise round another", () => {
    expect(landPose(77n, "eifel", 400)).toEqual(landPose(77n, "eifel", 400));
    const views = new Set(Array.from({ length: 40 }, (_, i) => { const p = landPose(BigInt(i) * 7919n, "eifel", 400); return `${p.turn.toFixed(2)} ${p.mirror}`; }));
    expect(views.size).toBeGreaterThan(36);
    for (const biome of SITES) expect(landPose(5n, biome, 400).inner).toBeGreaterThanOrEqual(600); // beyond every place a car or a camera gets to
  });

  it("gives a circuit one of three landscapes of its country, always the same one, and all of them their share", () => {
    for (const site of SITES) {
      const seen = {};
      for (let i = 0; i < 300; i++) { const hash = BigInt(i) * 7919n + 3n, name = landOf(site, hash); expect(landOf(site, hash)).toBe(name); seen[name] = (seen[name] ?? 0) + 1; }
      expect(Object.keys(seen).sort()).toEqual([...LANDS[site]].sort());
      expect(LANDS[site].length).toBeGreaterThanOrEqual(3);
      expect(Math.min(...Object.values(seen))).toBeGreaterThan(60);
      expect(landOf(site)).toBe(site); // whoever does not say which circuit gets the first one
    }
  });

  it("is drawn after the sky and before everything near, throws no shadow and keeps out of the way of the small reflections", () => {
    const hills = hillsOf("eifel", read("eifel")), orders = [];
    hills.traverse((o) => { if (o.isMesh) { orders.push(o.renderOrder); expect(o.castShadow).toBe(false); expect(o.userData.skipShadowCast).toBe(true); } });
    const scene = new THREE.Scene(), light = new Lighting(scene, new THREE.Group());
    expect(light.dome.renderOrder).toBeLessThan(LAND_ORDER);
    expect(Math.min(...orders)).toBe(LAND_ORDER);
    expect(Math.max(...orders)).toBeLessThan(0);
    const last = hills.children.at(-1);
    expect(last.renderOrder).toBe(Math.max(...orders));
    expect(last.material.colorWrite).toBe(false); // pushes the depth of the land behind everything else
    // In a mirrored landscape the winding turns round: this triangle must not be the one that is left out
    const other = hillsOf("eifel", read("eifel"), { turn: 1, mirror: -1, inner: 700 });
    other.updateMatrixWorld(true);
    expect(other.matrixWorld.determinant()).toBeLessThan(0);
    expect(other.children.at(-1).material.side).toBe(THREE.DoubleSide);
  });

  it.each(["alpine", "eifel", "moab"])("%s: the photographs close round the circle", (site) => {
    const far = { uniforms: {}, vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader };
    hillsOf(site, read(site)).children[0].material.onBeforeCompile(far);
    expect(far.fragmentShader).toMatch(/n = 8\.0 \* exp2\(floor\(k\)\)/); // whole pictures at every distance
    for (const [, times] of far.fragmentShader.matchAll(/vec2\(vLand\.x \* ([\d.]+),/g)) expect(Number.isInteger(Number(times))).toBe(true);
    expect(far.fragmentShader).toContain("reflectedLight.directSpecular = reflectedLight.indirectSpecular = vec3(0.0)"); // land does not shine against the sun
  });

  it.each(ALL)("%s: floor and land have one colour where they meet", (name) => {
    const site = siteOf(name), file = read(name), land = hillsOf(site, file).children[0].material, shader = () => ({ uniforms: {}, vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader });
    const floor = shader(), far = shader();
    meetLand(floor, site, "beyond");
    land.onBeforeCompile(far);
    const [, from, to] = floor.fragmentShader.match(/float meet = smoothstep\(([\d.]+), ([\d.]+), beyond\)/), [, bright] = floor.fragmentShader.match(/vec3\(0\.3, 0\.6, 0\.1\)\) \/ ([\d.]+), /), [, tone] = floor.fragmentShader.match(/mix\(diffuseColor\.rgb, vec3\(([\d., ]+)\) \* meetPatch, meet\)/);
    const picture = file.head.rim; // mean colour of the first rows
    tone.split(",").map(Number).forEach((v, c) => expect(picture[c] * far.uniforms.uLandGain.value.getComponent(c)).toBeCloseTo(v, 3));
    expect(Number(bright)).toBeGreaterThan(0.02);
    expect(Number(from)).toBeGreaterThan(0); // nothing beside the road changes
    expect(Number(to)).toBeLessThanOrEqual(landPose(1n, site, 0).inner);
  });

  it("draws only the part of the land the camera looks at, all round when it looks down", () => {
    const land = read("eifel"), hills = hillsOf("eifel", land), scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 2200);
    scene.add(hills);
    camera.position.set(40, 6, -30);
    scene.updateMatrixWorld(true);
    const drawn = () => {
      camera.updateMatrixWorld(true);
      let faces = 0, rows = 0;
      for (const o of hills.children) {
        o.onBeforeRender(null, scene, camera);
        if (o.name.startsWith("Land (")) faces = o.geometry.drawRange.count / 3;
        else if (o.name === "Woods on the hills") rows += o.geometry.instanceCount;
      }
      return [faces, rows];
    };
    const { tris, rows } = land.head;
    let sum = 0;
    for (let k = 0; k < 12; k++) {
      const a = (k / 12) * Math.PI * 2;
      camera.lookAt(40 + Math.cos(a) * 100, 8, -30 + Math.sin(a) * 100);
      const [faces, seen] = drawn();
      expect(faces).toBeGreaterThan(tris * 0.1);
      expect(faces).toBeLessThan(tris * 0.7);
      expect(seen).toBeGreaterThan(0);
      expect(seen).toBeLessThan(rows * 0.75);
      sum += faces;
    }
    expect(sum / 12).toBeLessThan(tris * 0.55);
    scene.userData.apexPrewarm = true;
    expect(drawn()).toEqual([tris, rows]);
  });

  it("thins the woods on the lowest step only and builds no material for it", () => {
    const hills = hillsOf("eifel", read("eifel")), mats = () => new Set(hills.children.map((o) => o.material.version)).size, was = mats();
    for (const level of ["low", "medium", "high"]) hills.userData.setDetail(level);
    expect(mats()).toBe(was);
  });
});

describe("sandstone near the circuit", () => {
  const kit = { rocks: unpackRocks(new Uint8Array(zlib.inflateSync(readFileSync(file("rocks_land.bin"))))), color: blank, relief: blank, face: blank, scree: blank };
  const still = () => 0.5;
  const shape = (kind, i, more = {}) => {
    const hx = 14 + (i * 7) % 20, hz = kind === "fin" ? 5 : hx * 0.7, body = (u, w, a, b) => ({ shape: kind === "fin" ? "finger" : "cliff", u, w, hx: a, hz: b, from: 0, to: 1, slip: i, jolt: 0 });
    return { kind, x: (i % 9) * 90, z: Math.floor(i / 9) * 90, yaw: i * 0.7, hx, hz, h: 6 + (i * 5) % 14, lo: 0, hi: 1, gap: 0, seed: (i * 2654435761) % 1e9, bodies: kind === "fin" ? [body(-hx / 2, 0, hx / 2 + 1, hz * 0.9), body(hx / 2, 0.4, hx / 2, hz)] : [body(0, 0, hx, hz)], ...more };
  };

  it("holds every file, two steps of every rock, and corners inside the picture", () => {
    for (const f of ROCK_FILES) expect(existsSync(file(f))).toBe(true);
    expect(Object.keys(kit.rocks).length).toBeGreaterThanOrEqual(8);
    for (const [name, { foot, steps }] of Object.entries(kit.rocks)) {
      expect(steps[1].index.length).toBeLessThan(steps[0].index.length * 0.5);
      expect(foot).toHaveLength(96);
      for (let k = 1; k < 48; k++) for (const side of [0, 1]) expect(Math.abs(foot[k * 2 + side] - foot[k * 2 - 2 + side])).toBeLessThan(0.12); // no jumps that would tear the rock
      for (const { pos, uv, index } of steps) {
        expect(Math.max(...index), name).toBe(pos.length / 3 - 1);
        expect(Math.max(...uv)).toBeLessThanOrEqual(1);
        expect(Math.max(...pos)).toBeLessThanOrEqual(1);
      }
    }
  });

  it("puts no two alike side by side and stretches none out of shape", () => {
    const all = ["butte", "ledge", "dome", "fin"].flatMap((kind, k) => Array.from({ length: 12 }, (_, i) => shape(kind, i * 4 + k, { gap: i % 3 ? 400 : 0 })));
    const parts = planRocks(kit, all);
    expect(new Set(parts.map((p) => p.rock)).size).toBeGreaterThanOrEqual(6);
    for (const p of parts) {
      const { half } = kit.rocks[p.rock], stretch = (p.high / ((p.to - p.from) / 2)) / (half[1] / half[0]);
      expect(stretch).toBeLessThanOrEqual(p.solid ? 1.76 : 1.41);
      for (const q of parts) if (q !== p && q.f !== p.f && Math.hypot(q.f.x - p.f.x, q.f.z - p.f.z) < 100) expect([q.rock, q.fx, q.fz].join() === [p.rock, p.fx, p.fz].join() && Math.abs(q.f.yaw - p.f.yaw) < 0.3).toBe(false);
    }
  });

  it("draws all rocks with a collider, and a quarter of the others in a few groups of mixed size", () => {
    const all = Array.from({ length: 120 }, (_, i) => shape(i % 5 ? "fin" : "butte", i, { x: (i % 11) * 86, z: Math.floor(i / 11) * 86, gap: i % 6 ? 1000 : 60 })), drawn = standing(all);
    const near = all.filter((f) => f.gap <= 120), far = drawn.filter((f) => f.gap > 120);
    for (const f of near) expect(drawn).toContain(f);
    expect(far.length).toBe(Math.round((all.length - near.length) / 4));
    const sizes = far.map((f) => f.h / all.find((g) => g.seed === f.seed).h);
    expect(Math.max(...sizes) / Math.min(...sizes)).toBeGreaterThan(4);
    expect(standing(all)).toEqual(drawn);
    for (let k = 0; k < 40; k++) expect(standing(all.map((f, i) => ({ ...f, seed: f.seed + i * k }))).filter((f) => f.rock === "tower").length).toBeLessThanOrEqual(1);
    expect(planRocks(kit, drawn).filter((p) => p.rock === "tower").length).toBeLessThanOrEqual(1);
  });

  it("covers the outline that a car would hit, and no more", () => {
    for (const kind of ["fin", "butte", "ledge", "dome"]) for (let i = 0; i < 6; i++) {
      const f = shape(kind, i), mesh = buildRocks({ kit, formations: [f], material: blank, groundAt: () => 0, noise: still }).children[0], P = mesh.geometry.attributes.position.array, c = Math.cos(f.yaw), s = Math.sin(f.yaw);
      const rim = Array.from({ length: 12 }, () => [Infinity, -Infinity]);
      for (let k = 0; k < P.length; k += 3) if (P[k + 1] < 1.6) {
        const u = c * (P[k] - f.x) - s * (P[k + 2] - f.z), w = s * (P[k] - f.x) + c * (P[k + 2] - f.z), slot = rim[Math.min(11, Math.max(0, Math.floor(((u / f.hx + 1) / 2) * 12)))];
        slot[0] = Math.min(slot[0], w);
        slot[1] = Math.max(slot[1], w);
      }
      const edge = rim.map(() => [Infinity, -Infinity]);
      for (const body of f.bodies) { const { ring, R } = rockRing(f, body, still); for (const o of ring) { const u = body.u + o.x + o.nx * (R + o.push), w = body.w + o.z + o.nz * (R + o.push), e = edge[Math.min(11, Math.max(0, Math.floor(((u / f.hx + 1) / 2) * 12)))]; e[0] = Math.min(e[0], w); e[1] = Math.max(e[1], w); } }
      for (let k = 1; k < 11; k++) for (const q of [0, 1]) if (Number.isFinite(edge[k][q])) expect(Math.abs(rim[k][q] - edge[k][q]), `${kind} ${i} place ${k}`).toBeLessThan(2.5);
    }
  });

  it("turns every face outward, mirrored or not, and shares one material", () => {
    const material = rockMaterial(kit, 0), all = Array.from({ length: 16 }, (_, i) => shape("butte", i, { gap: 300 })), group = buildRocks({ kit, formations: all, material, groundAt: () => 0, noise: still });
    let out = 0, count = 0;
    group.traverse((o) => {
      if (!o.isMesh) return;
      expect(o.material).toBe(material);
      const { position: p, normal: n } = o.geometry.attributes, ix = o.geometry.index;
      for (let i = 0; i < ix.count; i += 3) {
        const [a, b, c] = [0, 1, 2].map((k) => new THREE.Vector3().fromBufferAttribute(p, ix.getX(i + k))), up = b.sub(a).cross(c.sub(a)), light = new THREE.Vector3().fromBufferAttribute(n, ix.getX(i));
        out += up.dot(light) > 0;
        count++;
      }
      expect([...n.array].every(Number.isFinite)).toBe(true);
    });
    expect(out / count).toBeGreaterThan(0.95);
    const box = new THREE.Box3(new THREE.Vector3(-1, -0.4, -1), new THREE.Vector3(1, 0.6, 1)), geo = rockInBox(kit, "block", box);
    geo.computeBoundingBox();
    expect(geo.boundingBox.min.distanceTo(box.min) + geo.boundingBox.max.distanceTo(box.max)).toBeLessThan(0.05);
  });
});

describe("clouds and air", () => {
  const sun = new THREE.Vector3(0.5, 0.74, 0.45).normalize(), at = new THREE.Vector3();
  const layer = (cover, dir = sun, seed = 3) => {
    const c = new CloudLayer(null, WORLD_ATMO.uCloudNoise.value);
    c.update(0, { cover, ice: 0.3, disc: 1, sun: dir, seed }, at);
    return c;
  };
  const shaded = (c) => {
    let n = 0;
    for (let i = 0; i < 900; i++) n += c.shadeAt((i * 137.7) % CLOUD_TILE, (i * 911.3) % CLOUD_TILE, 0) > 0.4;
    return n / 900;
  };

  it("covers more of the ground the cloudier the light is, and never all or nothing in broken cloud", () => {
    const parts = [0.16, 0.41, 0.6, 0.86].map((cover) => shaded(layer(cover)));
    for (let k = 1; k < parts.length; k++) expect(parts[k]).toBeGreaterThan(parts[k - 1]);
    expect(parts[0]).toBeLessThan(0.15);
    expect(parts[2]).toBeGreaterThan(0.2);
    expect(parts[2]).toBeLessThan(0.75);
    for (const cover of [0, 0.3, 0.55, 0.9, 1]) expect(layerFor(cover).every(Number.isFinite)).toBe(true);
  });

  it("carries the shadows with the wind", () => {
    const c = layer(0.6);
    for (let i = 0; i < 40; i++) expect(c.shadeAt(i * 611, i * 377, 0)).toBeCloseTo(c.shadeAt(i * 611 + 8.6 * 60, i * 377 - 3.3 * 60, 60), 5);
  });

  it("starts the race in the sun under clouds that leave room for it", () => {
    for (let seed = 1; seed < 9; seed++) {
      const c = layer(0.41, sun, seed);
      let sum = 0;
      for (let k = 0; k < 5; k++) sum += c.shadeAt((k - 2) * 170, ((k * 2) % 5 - 2) * 170, 0);
      expect(sum / 5).toBeLessThan(0.2);
    }
  });

  it("lets far things fade by one law and clears with height", () => {
    const fog = new THREE.Color(0x9ebfd8), top = new THREE.Color(0x074896), set = (far, haze, night = 0) => { setAir({ far, haze, disc: 1 - night, night, cover: 0.4, fog, top }); return 1 / AIR.uAir.value.x; };
    const clear = set(1180, 0), hazy = set(620, 1), dark = set(620, 0.05, 1);
    expect(clear).toBeGreaterThan(12000);
    expect(hazy).toBeLessThan(4000);
    expect(dark).toBeGreaterThan(3000);
    for (const far of [560, 930, 1320]) { // the engine's own fog follows it
      const [, k, d, e] = THREE.ShaderChunk.fog_fragment.match(/\( ([\d.]+) \* pow\( fogFar \/ ([\d.]+), ([\d.]+) \) \)/).map(Number);
      expect(k * (far / d) ** e).toBeCloseTo(sightOf(far), 6);
    }
    const mat = { vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader, uniforms: {} };
    applyWorldAtmosphere(mat, { aerialPerspective: true });
    expect(mat.fragmentShader).toContain("airThrough( atmoDist");
    const names = mat.fragmentShader.match(/^uniform .*;$/gm);
    expect(new Set(names).size).toBe(names.length);
    for (const key of ["uAir", "uAirColor", "uAirCool", "uCloudRun", "uCloudShadowMap"]) expect(mat.uniforms[key]).toBe(WORLD_ATMO[key]);
  });

  it("leaves the road damp after a shower without calling it wet", () => {
    const seen = [], lighting = new Lighting(new THREE.Scene(), new THREE.Group(), [], null, {}, { updateSurface: (wet, _t, damp = 0) => seen.push([wet, damp]) });
    const ring = { tangent: Array.from({ length: 64 }, (_, k) => [Math.cos(k / 10.2), 0, Math.sin(k / 10.2)]) }, camera = new THREE.PerspectiveCamera(), under = (key) => { lighting.setMood(moodByKey(key, 0x51n, ring)); lighting.override = "today"; lighting.update(1, camera, false, false); return seen.at(-1); };
    const [wet, damp] = under("after-rain");
    expect(wet).toBe(0); // tyres, spray and the strategy ask for this one
    expect(lighting.wetness).toBe(0);
    expect(damp).toBeGreaterThan(0.4);
    expect(WORLD_ATMO.uWetness.value).toBeGreaterThan(0.3);
    expect(WORLD_ATMO.uMist.value).toBeGreaterThan(0.5);
    for (const { key } of MOODS) if (key !== "after-rain") { expect(under(key)[1]).toBe(0); expect(WORLD_ATMO.uWetness.value).toBe(lighting.wetness); }
    lighting.override = "wet";
    lighting.update(2, camera, false, false);
    expect(seen.at(-1)[0]).toBeGreaterThan(0.35);
    expect(WORLD_ATMO.uWetness.value).toBe(lighting.wetness);
  });
});
