import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { RaceEffects } from "../public/js/effects.js";
import { Lighting, WORLD_ATMO } from "../public/js/lighting.js";
import { PostProcessPipeline, tvBlur } from "../public/js/postprocess.js";

const canvas = () => {
  const pixels = (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) });
  const own = { createImageData: pixels, getImageData: (_x, _y, w, h) => pixels(w, h), measureText: () => ({ width: 20 }), createPattern: () => ({}),
    createLinearGradient: () => ({ addColorStop() {} }), createRadialGradient: () => ({ addColorStop() {} }) };
  return { width: 256, height: 256, getContext: () => new Proxy(own, { get: (t, k) => t[k] ?? (() => {}) }) };
};
beforeEach(() => { vi.stubGlobal("document", { createElement: canvas }); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const gl = new Proxy({ NO_ERROR: 0, FRAMEBUFFER_COMPLETE: 1, checkFramebufferStatus: () => 1, getError: () => 0, getParameter: () => 0 },
  { get: (t, k) => (k in t ? t[k] : /^[A-Z_0-9]+$/.test(String(k)) ? 1 : () => ({})) });

function chain() {
  let target = null;
  const drawn = [];
  const renderer = {
    capabilities: { isWebGL2: true }, extensions: { get: () => null }, getContext: () => gl, getPixelRatio: () => 1,
    getDrawingBufferSize: (v) => v.set(1280, 720), getRenderTarget: () => target, setRenderTarget: (t) => { target = t; },
    render: (scene) => { drawn.push(scene.children[0]?.material ?? null); }, compile: (scene) => { drawn.push(scene.children[0].material); }, toneMapping: THREE.ACESFilmicToneMapping, autoClear: true,
  };
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 1000);
  camera.updateMatrixWorld();
  return { chain: new PostProcessPipeline(renderer, new THREE.Scene(), camera), drawn };
}
const passes = (c) => Object.values(c).filter((m) => m?.isShaderMaterial);

/** A function out of a shader, as JavaScript. */
function fromShader(source, name, scope) {
  const at = source.indexOf(`float ${name}(`), open = source.indexOf("{", at);
  const args = source.slice(source.indexOf("(", at) + 1, source.indexOf(")", at)).replace(/float /g, "");
  let end = open, depth = 0;
  do { depth += source[end] === "{" ? 1 : source[end] === "}" ? -1 : 0; end++; } while (depth);
  const body = source.slice(open + 1, end - 1).replace(/\bfloat /g, "let ");
  const names = { min: Math.min, log2: Math.log2, clamp: (v, a, b) => Math.min(b, Math.max(a, v)), ...scope };
  return new Function(...Object.keys(names), `return (${args}) => {${body}};`)(...Object.values(names));
}

describe("picture chain", () => {
  it("compiles every pass while the game loads", () => {
    const { chain: c, drawn } = chain();
    c.queuePrograms();
    for (const [name, m] of Object.entries(c)) if (m?.isShaderMaterial) expect(drawn.includes(m), name).toBe(true);
    c.dispose();
  });

  it("gives everything the haze in front of it, from its own distance alone", () => {
    const { chain: c } = chain(), frag = c._compMat.fragmentShader;
    // what the haze pass wrote: shares of the light gathered by 17, 29, 50 and 85 of 145 metres
    const airUpTo = fromShader(frag, "airUpTo", { airLight: { w: 0.1 }, airShare: { x: 0.25, y: 0.5, z: 0.8 } });
    expect(airUpTo(1)).toBeCloseTo(0);
    expect(airUpTo(17)).toBeCloseTo(0.1, 2);
    expect(airUpTo(29.1)).toBeCloseTo(0.25, 2);
    expect(airUpTo(49.8)).toBeCloseTo(0.5, 2);
    expect(airUpTo(85)).toBeCloseTo(0.8, 2);
    expect(airUpTo(145)).toBeCloseTo(1, 3);
    expect(airUpTo(5000)).toBe(airUpTo(145));
    let before = 0;
    for (let d = 2; d < 160; d += 0.5) { const now = airUpTo(d); expect(now).toBeGreaterThanOrEqual(before); before = now; }
    c.dispose();
  });

  it("blurs with the lens only when a lens is open", () => {
    const { chain: c, drawn } = chain();
    c.render({ focusDistance: 8, aperture: 0 }); // the first picture warms every pass
    expect(drawn).toContain(c._lensDiscMat);
    drawn.length = 0;
    c.render({ focusDistance: 8, aperture: 0 });
    expect(drawn).not.toContain(c._lensDiscMat);
    expect(drawn).toContain(c._compMat);
    drawn.length = 0;
    c.render({ focusDistance: 30, aperture: 9 });
    expect(drawn.filter((m) => [c._lensInMat, c._lensDiscMat, c._lensFillMat].includes(m))).toHaveLength(3);
    const rings = [0, 1, 2].map((qualityTier) => { c.render({ focusDistance: 30, aperture: 9, qualityTier }); return c._lensDiscMat.uniforms.uRings.value; });
    expect(rings).toEqual([4, 3, 2]);
    expect(passes(c).length).toBeGreaterThan(12);
    c.dispose();
  });

  it("makes a rainy day a bright grey day", () => {
    const scene = new THREE.Scene(), car = new THREE.Group();
    scene.fog = new THREE.Fog(0xffffff, 10, 100);
    scene.add(car);
    const lighting = new Lighting(scene, car, [], null, {}, { updateSurface() {} });
    const look = (key) => { lighting.override = key; lighting.update(1); return { fog: scene.fog.color.clone(), light: lighting.hemi.intensity + lighting.sun.intensity, soft: lighting.sun.shadow.radius, sky: lighting.domeUniforms.horizonColor.value.g, up: lighting.sun.position.clone().sub(lighting.sun.target.position).normalize().y }; };
    const night = look("night"), wet = look("wet");
    expect(wet.fog.g).toBeGreaterThan(night.fog.g * 10);
    expect(wet.light).toBeGreaterThan(2.5);
    expect(Math.abs(wet.fog.r - wet.fog.b)).toBeLessThan(0.08); // grey, not blue
    // Under a closed sky the sky is the lamp: brighter than white paint, from above, and no shadow has an edge
    const sunny = look("midday"), low = look("golden");
    for (const grey of [wet, look("overcast")]) {
      expect(grey.sky).toBeGreaterThan(1);
      expect(grey.up).toBeGreaterThan(0.98);
      expect(grey.soft).toBeGreaterThan(sunny.soft * 2);
    }
    expect(low.soft).toBe(sunny.soft);
    expect(low.up).toBeLessThan(0.3);
  });

  it("lets the lamp masts throw shadows by day, but never the shadow of a lamp in its own light", () => {
    const scene = new THREE.Scene(), car = new THREE.Group(), mast = new THREE.Mesh(new THREE.BoxGeometry(1, 16, 1)), stand = mast.clone();
    scene.fog = new THREE.Fog(0xffffff, 10, 100);
    mast.name = "Circuit floodlight masts";
    mast.castShadow = stand.castShadow = true;
    scene.add(car, mast, stand);
    const lighting = new Lighting(scene, car, [], null, {}, { updateSurface() {} });
    for (const [key, casts] of [["night", false], ["golden", true], ["night", false], ["overcast", true]]) {
      lighting.override = key; lighting.update(1);
      expect(mast.castShadow, key).toBe(casts);
      expect(stand.castShadow, key).toBe(true);
    }
  });

  it("gives a long television lens a shallow focus, a wide one hardly any", () => {
    const long = tvBlur(8, 60), wide = tvBlur(40, 15);
    expect(long).toBeGreaterThan(3);
    expect(wide).toBeLessThan(1);
    expect(tvBlur(8, 120)).toBeCloseTo(long / 2);
    expect(tvBlur(3, 1)).toBeLessThanOrEqual(6);
  });

  it("lets a camera beside the road streak its background in a slow corner too", () => {
    const { chain: c } = chain(), slow = { speedNorm: 0.2, dtSec: 1 / 60, focusDistance: 6, aperture: 0 };
    const step = (x, options) => { c.camera.position.set(x, 2, 6); c.camera.updateMatrixWorld(true); c.render({ ...slow, ...options }); return c._moveMat.uniforms.uShutter.value.x; };
    step(0, { speedNorm: 0.9 }); // warms every pass
    step(0.5, { panning: true, shutter: 0.4 });
    expect(step(1, { panning: true, shutter: 0.4 })).toBeCloseTo(0.24, 2); // 1/250 s of 1/60 s
    c.dispose();
  });

  it("streaks what flies past, not the car beside the camera, and nothing right after a cut", () => {
    const { chain: c, drawn } = chain(), car = new THREE.Group(), speed = { speedNorm: 0.9, dtSec: 1 / 60 };
    car.userData.bodyMeshes = [];
    car.userData.roadUnder = new THREE.Vector3(-0.27, 0, 0.01);
    c.scene.add(car);
    const step = (z, options = speed) => {
      car.position.set(0, 0.3, z);
      c.camera.position.set(0, 2, z + 6);
      c.scene.updateMatrixWorld(true);
      c.camera.updateMatrixWorld(true);
      drawn.length = 0;
      c.render({ focusDistance: 6, aperture: 0, ...options });
      return drawn.includes(c._smearMat);
    };
    step(0); // warms every pass
    expect(step(-1)).toBe(true);
    expect(step(-2)).toBe(true);
    const U = c._moveMat.uniforms;
    expect(U.uCars.value).toBe(1);
    expect(U.uCarRoad.value[0].z).toBeCloseTo(0.01);
    const before = c.camera.clone();
    before.position.z += 1;
    before.updateMatrixWorld(true);
    const last = new THREE.Matrix4().multiplyMatrices(before.projectionMatrix, before.matrixWorldInverse);
    // the shader's own sum: where a place in the world was in the last picture
    const way = (point, own) => {
      const now = new THREE.Vector4(...point, 1), was = now.clone();
      if (own) was.applyMatrix4(U.uCarWas.value[0]);
      now.applyMatrix4(c._currViewProj);
      was.applyMatrix4(last);
      return Math.hypot(now.x / now.w - was.x / was.w, now.y / now.w - was.y / was.w);
    };
    expect(way([0.5, 0.6, -2], true)).toBeLessThan(1e-6);
    expect(way([2, 0, -2], false)).toBeGreaterThan(0.02);
    expect(step(-3, { ...speed, cameraCut: true })).toBe(false);
    expect(c._compMat.uniforms.uMotionOn.value).toBe(0);
    expect(step(-4, { ...speed, cameraCut: true })).toBe(true); // a mark left standing is not a second cut
    expect(step(-30)).toBe(false); // nobody said so, but the camera has jumped
    expect(step(-31)).toBe(true);
    expect(step(-31, { speedNorm: 0 })).toBe(false);
    c.dispose();
  });

  it("leaves out the passes of a slower computer's motion blur step by step", () => {
    const { chain: c } = chain();
    const pairs = [0, 1, 2].map((qualityTier) => { c._smearWarmed = false; c.render({ qualityTier }); return c._smearMat.uniforms.uPairs.value; });
    expect(pairs).toEqual([8, 6, 4]);
    c.dispose();
  });
});

describe("light beside the road", () => {
  function row(count, gap) {
    const scene = new THREE.Scene(), car = new THREE.Group();
    scene.fog = new THREE.Fog(0, 8, 100);
    const panels = new THREE.InstancedMesh(new THREE.PlaneGeometry(3, 1).translate(0, 15, 2), new THREE.MeshStandardMaterial(), count);
    panels.name = "Circuit floodlights";
    for (let i = 0; i < count; i++) panels.setMatrixAt(i, new THREE.Matrix4().makeTranslation(i * gap, 0, 0));
    scene.add(car, panels);
    return { car, lighting: new Lighting(scene, car, [], null, {}, { updateSurface() {} }) };
  }

  it("hands the haze from lamp to lamp without a jump", () => {
    const { car, lighting } = row(8, 42);
    lighting.override = "night";
    const seen = new Map();
    let most = 0, best = 0;
    for (let x = 0; x < 290; x += 0.8) { // 48 m/s, one picture
      car.position.x = x;
      lighting.update(1 + x / 48);
      const now = new Map();
      for (const g of WORLD_ATMO.uPoleGlow.value) if (g.w > 0) now.set(Math.round(g.x), g.w);
      if (x > 0) for (const lamp of new Set([...seen.keys(), ...now.keys()])) most = Math.max(most, Math.abs((now.get(lamp) ?? 0) - (seen.get(lamp) ?? 0)));
      seen.clear();
      for (const [k, v] of now) { seen.set(k, v); best = Math.max(best, v); }
    }
    expect(best).toBeGreaterThan(0.3);
    expect(most).toBeLessThan(best * 0.12);
  });

  it("draws the far shadows anew in the same picture as a cut to another camera", () => {
    const { car, lighting } = row(1, 1), camera = new THREE.PerspectiveCamera();
    lighting.override = "midday";
    car.position.set(40, 0, 40);
    camera.position.set(40, 3, 34);
    for (let i = 0; i < 4; i++) lighting.update(2 + i / 60, camera);
    const shadow = lighting.sunFar.shadow;
    shadow.map = { dispose() {} }; // as after the first picture
    shadow.needsUpdate = false;
    camera.position.x += 1.3; // driving on
    lighting.update(2 + 4 / 60, camera);
    expect(shadow.needsUpdate).toBe(false);
    camera.position.set(-20, 9, 70);
    lighting.update(2 + 5 / 60, camera);
    expect(shadow.needsUpdate).toBe(true);
    shadow.needsUpdate = false;
    lighting.update(2 + 6 / 60, camera);
    expect(shadow.needsUpdate).toBe(false);
  });
});

describe("sparks and flames", () => {
  it("keeps their glow at the back of the car and tells the motion blur what already is a streak", () => {
    const scene = new THREE.Scene(), effects = new RaceEffects(scene);
    const glow = scene.children.filter((o) => o.isPointLight).map((o) => o.distance);
    expect(Math.min(...glow)).toBeLessThan(2.5); // 2.5 m from the diffuser to the steering wheel
    const m = effects._sparkMat;
    expect([m.blending, m.blendSrc, m.blendDst, m.depthWrite]).toEqual([THREE.CustomBlending, THREE.OneFactor, THREE.OneFactor, false]);
    expect(m.fragmentShader).toMatch(/gl_FragColor = vec4\(col \* cover, 8\.0/);
  });

  it("knows where the road runs under a car that dips and leans", () => {
    const scene = new THREE.Scene(), effects = new RaceEffects(scene), car = new THREE.Group();
    car.position.set(5, 0.31, -8);
    car.rotation.set(0.02, 1.1, 0.01);
    car.updateMatrixWorld();
    const spot = (x, z) => { const p = car.localToWorld(new THREE.Vector3(x, 0, z)); return { pos: [p.x, z > 0 ? 0.33 : 0.275, p.z] }; };
    effects._feelRoad(car, [spot(0.8, 1.7), spot(-0.8, 1.7), spot(0.8, -1.7), spot(-0.8, -1.7)]);
    const { x: y0, y: side, z: front } = car.userData.roadUnder;
    for (const [x, z] of [[0, 0], [1, 3], [-1, -3]]) {
      const p = car.localToWorld(new THREE.Vector3(x, y0 + side * x + front * z, z));
      expect(Math.abs(p.y)).toBeLessThan(0.012);
    }
  });
});
