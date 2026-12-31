import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { MAX_SPRAY, SPRAY_LAYER, WakeSpray, sprayShare } from "../public/js/wake-spray.js";
import { PostProcessPipeline } from "../public/js/postprocess.js";
import { WORLD_ATMO } from "../public/js/lighting.js";

const wind = new THREE.Vector3(-1.5, 0, 0.5), still = new THREE.Vector3();
const DT = 1 / 60;
/** Cars drive straight on along +z; the wake is asked for as effects.js does. */
function drive({ speed = 60, water = 1, sec = 2, cars = 1, dt = DT, road = 5, x = 0 } = {}) {
  const scene = new THREE.Scene(), spray = new WakeSpray(scene, new THREE.Texture());
  const field = Array.from({ length: cars }, (_, i) => Object.assign(new THREE.Group(), { place: i }));
  for (const [i, c] of field.entries()) c.position.set(x + i * 4, road + 0.3, 0);
  const step = () => {
    for (const c of field) {
      c.position.z += speed * dt;
      spray.trail(c, c.position, c.quaternion, road, water, dt);
    }
    spray.update(dt, wind);
  };
  for (let t = 0; t < sec; t += dt) step();
  return { scene, spray, field, step, puffs: () => puffs(spray) };
}
const part = (spray, name) => spray.mesh.geometry.attributes[name].array;
/** What the vertex shader draws now: every puff that is in the air, and where its drag has let it come. */
function puffs(spray) {
  const B = part(spray, "aBorn"), M = part(spray, "aMove"), L = part(spray, "aLook"), K = part(spray, "aKind"), all = [];
  for (let i = 0; i < MAX_SPRAY * 4; i += 4) {
    const age = spray.time - B[i + 3];
    if (age < 0 || age >= M[i + 3]) continue;
    const gone = (1 - Math.exp(-K[i + 1] * age)) / K[i + 1];
    all.push({ age, life: M[i + 3], z: B[i + 2] + M[i + 2] * gone, y: B[i + 1] + M[i + 1] * gone, cover: L[i + 2], grown: L[i + 1] / L[i], road: K[i], vz: M[i + 2] });
  }
  return all;
}
beforeEach(() => {
  let a = 7;
  vi.spyOn(Math, "random").mockImplementation(() => (a = (a * 16807) % 2147483647) / 2147483647);
});
afterEach(() => vi.restoreAllMocks());

describe("the spray behind a car", () => {
  it("hangs for more than a second, slows down and grows, and stands on the road", () => {
    const { puffs: now, field } = drive(), all = now(), car = field[0].position.z;
    expect(all.filter((p) => p.age > 1).length).toBeGreaterThan(60);
    expect(Math.max(...all.map((p) => car - p.z))).toBeGreaterThan(70); // metres of wake at 216 km/h
    for (const p of all) {
      expect(p.road).toBeCloseTo(5, 4);
      expect(p.y).toBeGreaterThan(5);
      expect(p.grown).toBeGreaterThan(1.8);
      expect(p.vz).toBeLessThan(60 * 0.6); // the water stays behind
    }
  });

  it("is thickest right behind the rear wheels", () => {
    const { puffs: now, field } = drive(), car = field[0].position.z, all = now();
    const cover = (from, to) => all.filter((p) => car - p.z >= from && car - p.z < to).reduce((sum, p) => sum + p.cover * (1 - p.age / p.life), 0) / (to - from);
    expect(cover(1.7, 12)).toBeGreaterThan(2 * cover(40, 70));
  });

  it("begins right behind the tyres, at once, and is thick at half speed already", () => {
    for (const speed of [30, 75]) {
      const { spray, puffs: now, field } = drive({ speed }), car = field[0].position.z;
      const fresh = now().filter((p) => car - p.z < 2.6); // the tread ends 1.65 m behind the middle of the car
      expect(Math.min(...fresh.filter((p) => p.cover > 0.4).map((p) => car - p.z))).toBeLessThan(1.65 + speed / 60 * 0.5);
      expect(fresh.reduce((sum, p) => sum + p.cover, 0)).toBeGreaterThan(1.5);
      expect(spray.material.vertexShader).toContain("smoothstep(0.0, 0.025 * aLook.x, age)"); // no slow rise: that would be metres at this speed
    }
  });

  it("knows the player's car from the road around it while a camera rides behind", () => {
    const { spray, field } = drive({ sec: 0.2 }), car = field[0], eye = new THREE.PerspectiveCamera(), U = spray.material.uniforms;
    car.rotation.set(0.1, 0.8, 0); // on a slope, in a bend
    car.updateMatrixWorld();
    eye.position.copy(car.localToWorld(new THREE.Vector3(0, 1.6, -5)));
    spray.update(DT, still, car, eye);
    expect(U.uOwnSpare.value).toBeGreaterThan(0.5);
    expect(U.uOwnEye.value.distanceTo(new THREE.Vector3(0, 1.6, -5))).toBeLessThan(1e-6);
    spray.update(DT, still);
    expect(U.uOwnSpare.value).toBe(0);
  });

  it("stands higher than the car at speed and stays low behind a slow one", () => {
    const high = (speed) => { const all = drive({ speed }).puffs().map((p) => p.y - 5).sort((a, b) => a - b); return all[Math.floor(all.length * 0.95)]; };
    expect(high(70)).toBeGreaterThan(1.9); // a car is 0.95 m high
    expect(high(18)).toBeLessThan(0.7 * high(70));
  });

  it("grows with speed and with the water on the road, and there is none in the dry or in the pit lane", () => {
    const amount = (o) => drive(o).puffs().reduce((sum, p) => sum + p.cover, 0);
    expect(amount({ speed: 75 })).toBeGreaterThan(1.8 * amount({ speed: 25 }));
    expect(amount({ water: 1 }) / amount({ water: 0.5 })).toBeGreaterThan(1.8);
    expect(amount({ water: 0 })).toBe(0);
    expect(amount({ speed: 6 })).toBe(0);
    expect(drive({ water: 0 }).spray.mesh.visible).toBe(false);
  });

  it("leaves as dense a trail at 30 pictures a second as at 144", () => {
    const slow = drive({ dt: 1 / 30 }).puffs().length, quick = drive({ dt: 1 / 144 }).puffs().length;
    expect(slow / quick).toBeGreaterThan(0.93);
    expect(slow / quick).toBeLessThan(1.07);
  });

  it("is there at once when a car at speed comes into the picture, and draws no line to where it was", () => {
    const { spray, field, step } = drive({ sec: 0.05 });
    expect(puffs(spray).some((p) => field[0].position.z - p.z > 25)).toBe(true);
    const from = field[0].position.z;
    field[0].position.z += 900;
    for (let i = 0; i < 6; i++) step();
    const between = puffs(spray).filter((p) => p.z > from + 40 && p.z < from + 800);
    expect(between).toEqual([]);
  });

  it("keeps eight cars at full speed in one buffer and sends only what is new", () => {
    const { spray, step } = drive({ cars: 8, speed: 80, sec: 3 });
    for (const p of Object.values(spray.mesh.geometry.attributes)) p.clearUpdateRanges?.();
    step();
    const sent = spray.mesh.geometry.attributes.aBorn.updateRanges.reduce((n, r) => n + r.count / 4, 0);
    expect(sent).toBeGreaterThan(20);
    expect(sent).toBeLessThan(80);
    expect(spray.mesh.geometry.instanceCount).toBeLessThanOrEqual(MAX_SPRAY);
    expect(puffs(spray).filter((p) => p.age > 1).length).toBeGreaterThan(300);
  });

  it("goes with a reset and shows itself for the warm-up of the programs", () => {
    const { spray } = drive();
    spray.reset();
    expect(puffs(spray)).toEqual([]);
    expect(spray.mesh.visible).toBe(false);
    spray.prewarm(true, 0, 1, 0);
    expect(spray.mesh.visible).toBe(true);
    spray.prewarm(false);
    expect(spray.mesh.visible).toBe(false);
  });

  it("takes the floodlight from the circuit's own map of lamp light, wherever it hangs", () => {
    const { spray } = drive({ sec: 0.1 });
    const u = spray.material.uniforms;
    // the very objects the world's shaders read: a new circuit or a new night reaches the spray without a call
    for (const name of ["uCircuitLightMap", "uCircuitBounds", "uNightLampStrength"]) expect(u[name]).toBe(WORLD_ATMO[name]);
    expect(spray.material.vertexShader).toMatch(/lamps = textureLod\(uCircuitLightMap, lit, 0\.0\)/);
    expect(spray.material.vertexShader).toMatch(/lamps\.r \* uNightLampStrength/);
    // against its lamp it glows, with the lamp behind the camera it is a thin veil
    expect(spray.material.vertexShader).toMatch(/dot\(-toEye, from \/ max\(oneSide, 1e-3\)\)/);
    // one map more for the puffs, far below what a phone allows
    expect(spray.material.fragmentShader.match(/uniform (highp )?sampler2D/g).length + spray.material.vertexShader.match(/uniform (highp )?sampler2D/g).length).toBeLessThanOrEqual(13);
  });
});


describe("the pass that draws it", () => {
  const gl = new Proxy({ NO_ERROR: 0, FRAMEBUFFER_COMPLETE: 1, checkFramebufferStatus: () => 1, getError: () => 0, getParameter: () => 0 },
    { get: (t, k) => (k in t ? t[k] : /^[A-Z_0-9]+$/.test(String(k)) ? 1 : () => ({})) });
  function chain() {
    const own = { createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }), createLinearGradient: () => ({ addColorStop() {} }), createRadialGradient: () => ({ addColorStop() {} }) };
    vi.stubGlobal("document", { createElement: () => ({ getContext: () => new Proxy(own, { get: (t, k) => t[k] ?? (() => {}) }) }) });
    let target = null;
    const drawn = [], scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 1000);
    camera.updateMatrixWorld();
    const renderer = {
      capabilities: { isWebGL2: true }, extensions: { get: () => null }, getContext: () => gl, getPixelRatio: () => 1, toneMapping: 0, autoClear: true,
      getDrawingBufferSize: (v) => v.set(1280, 720), getRenderTarget: () => target, setRenderTarget: (t) => { target = t; },
      getClearAlpha: () => 1, getClearColor: (c) => c, setClearColor() {}, clear() {}, compile: (what) => drawn.push({ what }),
      render: (what, by) => drawn.push({ what, target, material: what.material ?? what.children[0]?.material, layers: by.layers.mask, inScene: scene.userData.wakeSpray?.layers.isEnabled(0) }),
    };
    return { post: new PostProcessPipeline(renderer, scene, camera), drawn, scene, camera };
  }
  afterEach(() => vi.unstubAllGlobals());

  it("costs nothing without spray, and with it takes the place of the reflections in screen space", () => {
    const { post, drawn, scene, camera } = chain(), spray = new WakeSpray(scene, new THREE.Texture());
    const render = (wetness) => { drawn.length = 0; post.render({ wetness, dtSec: DT, speedNorm: 0 }); return drawn.map((d) => d.material); };
    render(0); // the first picture warms everything
    const without = render(0);
    expect(without).toContain(post._ssrMat);
    expect(render(1)).not.toContain(post._ssrMat); // the same whether a car moves or not: nothing may switch as it sets off
    expect(without).not.toContain(post._sprayMat);
    spray.prewarm(true, 0, 1, -5);
    const withIt = render(1);
    expect(withIt).toContain(post._sprayMat);
    expect(withIt).not.toContain(post._ssrMat);
    expect(withIt.length).toBeLessThanOrEqual(without.length + 1);
    // Drawn on its own at half size, not a second time with the scene
    const own = drawn.find((d) => d.what === spray.mesh);
    expect(own.layers).toBe(1 << SPRAY_LAYER);
    expect(own.target).toBe(post._sprayRT);
    expect(own.target.width).toBe(640);
    expect(drawn[0].inScene).toBe(false);
    expect(camera.layers.mask).toBe(1);
    expect(spray.mesh.layers.isEnabled(0)).toBe(true); // for a picture without this chain
    post.dispose();
  });

  it("has its program asked for while the game loads", () => {
    const { post, drawn, scene } = chain(), spray = new WakeSpray(scene, new THREE.Texture());
    post.queuePrograms();
    expect(drawn.some((d) => d.what === spray.mesh)).toBe(true);
    post.dispose();
  });
});

describe("the mirror in the wet road", () => {
  it("lies under the car a long lens looks at, however far away, and is switched on there", async () => {
    const { readFileSync } = await import("node:fs");
    const { buildTrackMeshes, parseTrack } = await import("../public/js/track.js");
    const own = { createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }), getImageData: (_x, _y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }), measureText: () => ({ width: 20 }), createPattern: () => ({}), createLinearGradient: () => ({ addColorStop() {} }), createRadialGradient: () => ({ addColorStop() {} }) };
    vi.stubGlobal("document", { createElement: () => ({ width: 256, height: 256, getContext: () => new Proxy(own, { get: (t, k) => t[k] ?? (() => {}) }) }) });
    vi.stubGlobal("innerWidth", 1600);
    const bytes = readFileSync(new URL("../../assets/tracks/rot-916937/track.bin", import.meta.url));
    const track = parseTrack(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)), { userData } = buildTrackMeshes(track);
    const shader = { uniforms: {}, vertexShader: "", fragmentShader: "" };
    userData.asphaltMat.onBeforeCompile(shader);
    const { uMirrorPlane: { value: plane }, uMirrorStrength: strength } = shader.uniforms;
    const renderer = { capabilities: { isWebGL2: true }, shadowMap: {}, getRenderTarget: () => null, setRenderTarget() {}, clear() {}, render() {} };
    const S = track.S, step = Math.hypot(track.center[1][0] - track.center[0][0], track.center[1][2] - track.center[0][2]);
    let seen = 0, lit = 0, under = 0;
    for (let i = 0; i < S; i += Math.round(S / 40)) {
      const at = new THREE.Vector3(...track.center[i]), before = (i + Math.round(150 / step)) % S;
      const camera = new THREE.PerspectiveCamera(8, 16 / 9, 0.1, 2000);
      camera.position.fromArray(track.center[before]).add(new THREE.Vector3(-track.tangent[before][2] * 8, 3, track.tangent[before][0] * 8));
      camera.lookAt(at.x, at.y + 0.5, at.z);
      camera.updateMatrixWorld();
      userData.reflectSurface(renderer, new THREE.Scene(), camera, 0, 1, i, true);
      const off = Math.abs(at.x * plane.x + at.y * plane.y + at.z * plane.z + plane.w);
      const above = camera.position.clone().sub(at).dot(new THREE.Vector3(...track.up[i]));
      if (strength.value > 0) lit++;
      if (above < 1.2) continue; // on a rise the road shows itself from below: there the mirror lies before the car
      seen++;
      if (off < 0.6) under++;
    }
    expect(seen).toBeGreaterThan(25);
    expect(under / seen).toBeGreaterThan(0.9); // the rest have another stretch of road in line
    expect(lit).toBeGreaterThan(36); // of 40
    vi.unstubAllGlobals();
  }, 60000);

  it("is a thin mist in drizzle and grows with the rain", () => {
    const cover = (rain) => drive({ water: Math.min(1, 0.75 * sprayShare(rain) / 0.55) }).puffs().length * sprayShare(rain) ** 1.5;
    const [drizzle, light, steady, heavy, burst] = [0.14, 0.3, 0.5, 0.75, 1].map(cover);
    expect(drizzle).toBeLessThan(0.35 * steady);
    expect(light).toBeLessThan(steady);
    expect(steady).toBeLessThan(heavy);
    expect(heavy).toBeLessThan(burst);
    expect(sprayShare(0)).toBeGreaterThan(0.1);
  });
});
