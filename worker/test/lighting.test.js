import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { Lighting, applyWorldAtmosphere, WORLD_ATMO } from "../public/js/lighting.js";
import { PostProcessPipeline } from "../public/js/postprocess.js";
import { edgeMaterial } from "../public/js/trackside-edge.js";

// Keep this independent of GPU support on CI. Use real three.js transforms
// and stub just the small radial texture painted during initialization.
beforeEach(() => {
  vi.stubGlobal("document", {
    createElement: () => ({
      getContext: () => ({
        createRadialGradient: () => ({ addColorStop() {} }),
        fillRect() {},
      }),
    }),
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

/** Lamp light on the ground at x, z, read back from the baked map like the shader does. */
function lampAt(x, z) {
  const map = WORLD_ATMO.uCircuitLightMap.value, b = WORLD_ATMO.uCircuitBounds.value, { data, width, height } = map.image;
  if (!(b.z > 0)) return [0, 0, 0];
  const u = Math.floor((x - b.x) * b.z * width), v = Math.floor((z - b.y) * b.w * height);
  if (u < 0 || v < 0 || u >= width || v >= height) return [0, 0, 0];
  const light = THREE.DataUtils.fromHalfFloat(data[(v * width + u) * 4]) * 8;
  return [light, light, light];
}

/** Where that light comes from: a unit arrow x, y, z towards the lamps, as the shader reads it. */
function lampWay(x, z) {
  const map = WORLD_ATMO.uCircuitLightMap.value, b = WORLD_ATMO.uCircuitBounds.value, { data, width, height } = map.image;
  const o = (Math.floor((z - b.y) * b.w * height) * width + Math.floor((x - b.x) * b.z * width)) * 4, f = THREE.DataUtils.fromHalfFloat;
  return new THREE.Vector3(f(data[o + 1]), f(data[o + 3]), f(data[o + 2]));
}

function rig(sites = [], road = null, lampPerPanel = false) {
  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0x000000, 8, 100);
  const car = new THREE.Group();
  scene.add(car);
  if (sites.length) {
    const panels = new THREE.InstancedMesh(
      new THREE.PlaneGeometry(3, 1).translate(0, 15, 2),
      new THREE.MeshStandardMaterial(),
      sites.length,
    );
    panels.name = "Circuit floodlights";
    if (lampPerPanel) panels.geometry.setAttribute("aLamp", new THREE.InstancedBufferAttribute(new Float32Array(sites.length).fill(1), 1));
    panels.position.set(0, 2, 0);
    sites.forEach((x, i) => panels.setMatrixAt(i, new THREE.Matrix4().makeTranslation(x, 0, 0)));
    scene.add(panels);
  }
  const surface = vi.fn();
  if (road) scene.add(road);
  const lighting = new Lighting(scene, car, [], null, {}, { updateSurface:surface, asphaltMat:road?.material });
  return { scene, car, lighting, surface };
}

describe("reflection maps", () => {
  it("of every size are read by the same program", () => { // or the car needs all its shaders twice, parked and driving
    const chunk = THREE.ShaderChunk.cube_uv_reflection_fragment;
    expect(chunk).not.toMatch(/CUBEUV_(TEXEL|MAX)/);
    expect(chunk.match(/textureSize\( envMap, 0 \)/g)).toHaveLength(2);
  });
});

describe("circuit lighting", () => {
  it("tracks the camera and switches every condition without moving the vehicle", () => {
    const { scene, car, lighting, surface } = rig();
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(45, 78, -210);
    car.position.set(9, 0, 21);
    for (const preset of ["golden", "midday", "hazy", "overcast", "wet", "night"]) {
      lighting.cycle();
      lighting.update(17, camera);
      expect(lighting.conditionKey).toBe(preset);
      expect(lighting.dome.position.equals(camera.position)).toBe(true);
      expect(lighting.domeUniforms.sunDir.value.length()).toBeCloseTo(1);
      expect(scene.fog.far).toBeGreaterThan(scene.fog.near);
      expect(surface).toHaveBeenLastCalledWith(preset === "wet" ? 1 : 0, 17);
      expect(car.position.toArray()).toEqual([9, 0, 21]);
    }
    const target = lighting.sun.target.position.clone();
    camera.position.set(-100, 6, 0);
    lighting.update(18, camera);
    expect(lighting.sun.target.position.equals(target)).toBe(true);
  });

  it("places the pooled sources on the existing panels, including the parent transform", () => {
    const { scene, car, lighting } = rig([-45, 0, 45, 90]);
    lighting.override = "night";
    lighting.update(1);
    const lights = scene.children.filter(o => o.isPointLight);
    expect(lights).toHaveLength(2);
    expect(lights[0].distance).toBe(34);
    expect(lights[0].decay).toBeCloseTo(2.05);
    expect(lights[0].position.toArray()).toEqual([0, 17, 2.38]);
    expect(lights[0].intensity).toBeGreaterThan(0);
    expect(lights[0].intensity).toBeLessThanOrEqual(175);
    expect(lights[1].intensity).toBe(0); // second and third are tied
    expect(scene.getObjectByName("Floodlight glow").count).toBe(4);
    car.position.x = 81;
    lighting.update(2);
    expect(lights[0].position.x).toBe(90);
    expect(lights[1].position.x).toBe(45);
    lighting.override = "midday";
    lighting.update(3);
    expect(lights.every(l => !l.intensity)).toBe(true);
    expect(scene.getObjectByName("Floodlight glow").visible).toBe(false);
  });

  it("puts out the pool of a fallen mast alone and brings back exactly the same light", () => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute([-200, 0, 20, 0, 0, 20, 200, 0, 20], 3));
    const { scene, car, lighting } = rig([-200, 0, 200], new THREE.Mesh(geo, new THREE.MeshPhysicalMaterial()));
    lighting.override = "night";
    lighting.update(1);
    const map = WORLD_ATMO.uCircuitLightMap.value, texels = map.image.data;
    const lit = [-200, 0, 200].map((x) => lampAt(x, 20)), mapLit = texels.slice();
    expect(lit.every(([r]) => r > 0.5)).toBe(true);
    const census = () => { let lights = 0; const mats = new Set(); scene.traverse((o) => { if (o.isLight) lights++; if (o.material) mats.add(o.material); }); return `${lights} ${mats.size}`; };
    const had = census(), lamp = scene.children.find((o) => o.isPointLight);
    expect(lamp.intensity).toBeGreaterThan(0);

    const uploads = map.version;
    expect(lighting.setMastDown(1)).toBe(true);
    expect(lighting.setMastDown(1)).toBe(false); // already down
    expect(lighting.setMastDown(99)).toBe(false);
    lighting.update(2);
    expect([-200, 0, 200].map((x) => lampAt(x, 20))).toEqual([lit[0], [0, 0, 0], lit[2]]);
    expect(map.version).toBeGreaterThan(uploads);
    let darker = 0, brighter = 0;
    const light = THREE.DataUtils.fromHalfFloat;
    for (let i = 0; i < texels.length; i += 4) { if (light(texels[i]) < light(mapLit[i])) darker++; else if (light(texels[i]) > light(mapLit[i])) brighter++; }
    expect(darker).toBeGreaterThan(20);
    expect(brighter).toBe(0);
    expect(lamp.position.distanceTo(car.position) > 100 || lamp.intensity === 0).toBe(true); // the moving lamp does not stand in for it
    expect(WORLD_ATMO.uCircuitLightMap.value).toBe(map);
    expect(census()).toBe(had);

    expect(lighting.setMastDown(1, false)).toBe(true);
    lighting.update(3);
    expect(Buffer.compare(Buffer.from(texels.buffer), Buffer.from(mapLit.buffer))).toBe(0);
    expect(lamp.intensity).toBeGreaterThan(0);
  });

  it("follows a lamp that dies on the panel without being told", () => {
    const { scene, lighting } = rig([-200, 0], null, true);
    const lamps = scene.getObjectByName("Circuit floodlights").geometry.getAttribute("aLamp"), texels = WORLD_ATMO.uCircuitLightMap.value.image.data;
    lighting.override = "night";
    lighting.update(1);
    const lit = texels.slice(), pools = () => [lampAt(-200, 20)[0], lampAt(0, 20)[0]], all = pools();
    lamps.setX(1, 0);
    lamps.needsUpdate = true;
    lighting.update(2);
    expect(pools()).toEqual([all[0], 0]);
    lamps.setX(1, 1);
    lamps.needsUpdate = true;
    lighting.update(3);
    expect(Buffer.compare(Buffer.from(texels.buffer), Buffer.from(lit.buffer))).toBe(0);
  });

  it("switches the rescue crew's floodlight on and off without changing the number of lights", () => {
    const { scene, car, lighting } = rig();
    car.position.set(10, 0, 5);
    lighting.override = "night";
    lighting.update(1);
    const shining = () => { const seen = []; scene.traverseVisible((o) => { if (o.isSpotLight) seen.push(o); }); return seen; };
    expect(shining()).toEqual([lighting.workLamp]);
    expect(lighting.workLamp.intensity).toBe(0);

    const from = new THREE.Vector3(18, 7, 14), at = new THREE.Vector3(10, 0.6, 5);
    lighting.setWorkLight(from, at);
    lighting.update(1.05);
    expect(lighting.workLamp.intensity).toBe(0); // still warming up
    for (let t = 1.1; t < 4; t += 0.05) lighting.update(t);
    expect(lighting.workLamp.intensity).toBeGreaterThan(20);
    expect(lighting.workLamp.getWorldPosition(new THREE.Vector3()).distanceTo(from)).toBeLessThan(1e-6);
    expect(lighting.workLamp.target.getWorldPosition(new THREE.Vector3()).distanceTo(at)).toBeLessThan(1e-6);
    car.visible = false; // taken away on the truck
    expect(shining()).toHaveLength(1);

    car.visible = true;
    lighting.setWorkLight();
    lighting.update(4.1);
    expect(lighting.workLamp.intensity).toBe(0);
    expect(shining()).toHaveLength(1);

    lighting.setWorkLight(from, at);
    lighting.override = "midday";
    for (let t = 5; t < 8; t += 0.05) lighting.update(t);
    expect(lighting.workLamp.intensity).toBe(0); // nobody needs it by day
  });

  it("gives the cars no headlights and says separately how dark it is", () => {
    const { car, lighting } = rig([0]);
    const set = car.userData.setHeadlights = vi.fn();
    const dark = {};
    for (const key of ["golden", "midday", "hazy", "overcast", "wet", "night"]) {
      lighting.override = key;
      lighting.update(1);
      expect(set).toHaveBeenLastCalledWith(0);
      expect(WORLD_ATMO.uHeadlightInt.value).toBe(0);
      dark[key] = lighting.darkness;
    }
    expect(dark.night).toBe(1);
    expect(dark.midday).toBe(0);
    expect(dark.wet).toBeLessThan(0.5);
  });

  it("never takes the dusty white line at the edge of the road for sand", () => {
    for (const biome of ["moab", "alpine"]) {
      const mat = edgeMaterial(biome, () => {});
      const shader = { vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader, uniforms: {} };
      mat.onBeforeCompile(shader);
      const at = (text) => { const i = shader.fragmentShader.indexOf(text); expect(i, text).toBeGreaterThan(0); return i; };
      // The line is known before the lamps ask for it, and they ask before they take light from sand
      expect(at("float eLine = ")).toBeLessThan(at("#define LAMP_PAINT eLine"));
      expect(at("#define LAMP_PAINT eLine")).toBeLessThan(at("float atmoClSand = "));
      expect(at("atmoClSand *= 1.0 - LAMP_PAINT;")).toBeLessThan(at("atmoClIrr *= 1.0 - uNightDarken"));
    }
  });

  it("bakes wide pools ahead of the panels, leaves the dark behind them, and lights road and cars from the same map", () => {
    const mat = new THREE.MeshStandardMaterial();
    mat.onBeforeCompile = (shader) => applyWorldAtmosphere(shader, { circuitLight: true });
    const { lighting, car } = rig([150], new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat));
    const ahead = lampAt(150, 20), side = lampAt(170, 8), behind = lampAt(150, -30);
    expect(ahead[0]).toBeGreaterThan(1.5);
    expect(side[0]).toBeGreaterThan(0.5);
    expect(behind[0]).toBeLessThan(ahead[0] * 0.05);
    expect(lampAt(150, 60)).toEqual([0, 0, 0]); // out of reach
    // the map also says where the light comes from: up and back to the panel, and nearly all of it from that one lamp
    const way = lampWay(150, 20);
    expect(way.z).toBeLessThan(-0.4);
    expect(way.y).toBeGreaterThan(0.3);
    expect(Math.abs(way.x)).toBeLessThan(0.1);
    expect(way.length()).toBeGreaterThan(0.95);
    expect(way.length()).toBeLessThan(1.01);
    // neighbouring texels differ by little: no steps on the road
    for (let z = 10; z < 40; z += 0.25) expect(Math.abs(lampAt(150, z)[0] - lampAt(150, z + 0.25)[0])).toBeLessThan(0.12);

    const shader = { vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader, uniforms: {} };
    mat.onBeforeCompile(shader);
    expect(shader.fragmentShader.match(/uniform sampler2D uCircuitLightMap/g)).toHaveLength(1);
    expect(shader.fragmentShader).toContain("directLight.color += atmoLamps( vAtmoWorldPos )");
    expect(shader.fragmentShader).toContain("reflectedLight.directDiffuse += atmoClIrr");
    expect(shader.uniforms.uCircuitLightMap).toBe(WORLD_ATMO.uCircuitLightMap);

    car.position.x = 150;
    lighting.override = "night";
    lighting.update(1);
    expect(lighting._poleLights[0].intensity).toBeGreaterThan(0);
    expect(WORLD_ATMO.uNightLampStrength.value).toBeGreaterThan(0.5);
    for (const key of ["golden", "midday"]) {
      lighting.override = key;
      lighting.update(2);
      expect(lighting._poleLights.every((l) => l.visible && l.intensity === 0)).toBe(true);
      expect(WORLD_ATMO.uNightLampStrength.value).toBe(0);
    }
  });

  it("adds the lamps on the fence and the places without a post to the same pools", () => {
    const scene = new THREE.Scene(), car = new THREE.Group();
    scene.add(car);
    const panel = (name, count, h) => {
      const mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 0.4).translate(0, h, 1), new THREE.MeshStandardMaterial(), count);
      mesh.geometry.setAttribute("aLamp", new THREE.InstancedBufferAttribute(new Float32Array(count).fill(1), 1));
      mesh.name = name;
      scene.add(mesh);
      return mesh;
    };
    const big = panel("Circuit floodlights", 1, 15), small = panel("Fence floodlights", 2, 8);
    big.setMatrixAt(0, new THREE.Matrix4());
    small.setMatrixAt(0, new THREE.Matrix4().makeTranslation(60, 0, 0));
    small.setMatrixAt(1, new THREE.Matrix4().makeTranslation(90, 0, 0));
    small.userData.gaps = [{ x: 150, y: 0, z: 0, tx: 0, tz: 1 }];
    const lighting = new Lighting(scene, car, [], null, {});
    lighting.override = "night";
    lighting.update(1);
    const at = () => [0, 60, 90, 150].map((x) => lampAt(x, 12)[0]);
    const lit = at();
    expect(lit.map((v) => v > 0.8)).toEqual([true, true, true, true]);
    expect(scene.getObjectByName("Floodlight glow").count).toBe(3); // nothing glows where there is no lamp to see

    const lamps = small.geometry.getAttribute("aLamp");
    lamps.setX(1, 0);
    lamps.needsUpdate = true;
    lighting.update(2);
    expect(at()[2]).toBeLessThan(lit[2] * 0.6);
    expect(at()[0]).toBe(lit[0]);
    lamps.setX(1, 1);
    lamps.needsUpdate = true;
    lighting.update(3);
    expect(at()).toEqual(lit);
  });

  it("lets three.js draw see-through two-sided meshes once, and touches nothing else", () => {
    const paint = new THREE.MeshStandardMaterial({ transparent: true, side: THREE.DoubleSide });
    const solid = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide }), front = new THREE.MeshStandardMaterial({ transparent: true });
    rig([], new THREE.Mesh(new THREE.PlaneGeometry(), [paint, solid, front]));
    expect([paint, solid, front].map((m) => m.forceSinglePass)).toEqual([true, false, false]);
  });

  it("respects a distant batch that receives but never casts shadows", () => {
    const {scene,lighting} = rig();
    const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(),new THREE.MeshStandardMaterial(),8);
    mesh.userData.skipShadowCast = true;
    scene.add(mesh);
    lighting._applyShadowFlags();
    expect(mesh.castShadow).toBe(false);
    expect(mesh.receiveShadow).toBe(true);
  });

  it("reuses only stationary shadow maps and invalidates on seats, tiny seeks, damage or weather", () => {
    const { car, lighting } = rig();
    const camera = new THREE.PerspectiveCamera();
    const shadow = lighting.sun.shadow;
    const shape = new THREE.Mesh(new THREE.BoxGeometry());
    car.userData.bodyMeshes = [shape];
    const frame = (parked = false) => {
      lighting.update(1, camera, true, parked);
      const dirty = shadow.needsUpdate;
      // Simulate a completed Three.js shadow pass.
      shadow.map ??= new THREE.WebGLRenderTarget(8,8);
      shadow.needsUpdate = false;
      return dirty;
    };
    lighting.override = "golden";
    expect(frame()).toBe(true);
    expect(shadow.autoUpdate).toBe(false);
    expect(frame()).toBe(false);
    camera.position.x = 5;
    expect(frame()).toBe(true);
    expect(frame()).toBe(false);
    car.position.x += .001;
    expect(frame()).toBe(true);
    car.rotateY(.01);
    expect(frame()).toBe(true);
    shape.geometry.attributes.position.needsUpdate = true;
    expect(frame()).toBe(true);
    lighting.override = "night";
    expect(frame()).toBe(true);
    expect(frame()).toBe(false);
    frame(true);
    camera.position.x = -10;
    expect(frame(true)).toBe(false);
    car.visible = false;
    expect(frame(true)).toBe(true);
    lighting.update(2, camera, false);
    expect(shadow.autoUpdate).toBe(true);
    expect(frame()).toBe(true);
    lighting.restoreContext();
    expect(shadow.map).toBeNull();
    expect(frame()).toBe(true);
  });

  it("filters just one local probe per location and condition, keeping paint out of the cube", () => {
    const { scene, car, lighting } = rig();
    const paint = new THREE.MeshPhysicalMaterial({clearcoat:1});
    const body = new THREE.Mesh(new THREE.BoxGeometry(),paint);
    car.add(body);
    const tarmac = new THREE.Mesh();
    tarmac.userData.updateSurface = () => {};
    scene.add(tarmac);
    const capture = vi.spyOn(THREE.CubeCamera.prototype, "update").mockImplementation(() => {});
    const filter = vi.fn((_texture,previous) => previous || new THREE.WebGLRenderTarget(8,8));
    const pmrem = {fromCubemap:filter,fromScene:()=>new THREE.WebGLRenderTarget(8,8),dispose:vi.fn()};
    lighting._pmrem = pmrem;
    const shadowMap = {autoUpdate:true, needsUpdate:true};
    const target = {};
    const renderer = {
      shadowMap, xr:{enabled:false},
      getRenderTarget:()=>target, getActiveCubeFace:()=>4, getActiveMipmapLevel:()=>2,
      setRenderTarget:vi.fn(), extensions:{has:()=>false},
    };
    lighting.renderer = renderer;
    const camera = new THREE.PerspectiveCamera();
    const frame = () => lighting.update(1,camera,true,true);
    lighting.override = "golden";
    frame();
    const map = paint.envMap;
    expect(map).toBeTruthy();
    expect(scene.environment).not.toBe(map);
    const probeCamera = capture.mock.instances[0];
    expect(probeCamera.position.y).toBeCloseTo(1.45);
    expect(probeCamera.layers.test(body.layers)).toBe(false);
    expect(probeCamera.layers.test(tarmac.layers)).toBe(true);
    camera.position.z = 20;
    frame();
    expect(capture).toHaveBeenCalledTimes(1);
    lighting.override = "wet";
    frame();
    car.position.z = 70;
    frame();
    expect(capture).toHaveBeenCalledTimes(3);
    expect(paint.envMap).toBe(map);
    lighting.update(2,camera,false,false);
    expect(paint.envMap).toBeNull();
    car.position.z = 90;
    capture.mockImplementationOnce(() => { throw new Error("No cube memory"); });
    frame();
    expect(paint.envMap).toBeNull();
    expect(scene.environment).toBeTruthy();
    expect(shadowMap).toEqual({autoUpdate:true, needsUpdate:true});
    expect(renderer.setRenderTarget).toHaveBeenLastCalledWith(target,4,2);
    expect(lighting.dome.position.equals(camera.position)).toBe(true);
    frame();
    expect(capture).toHaveBeenCalledTimes(4);
    lighting.restoreContext();
    expect(scene.environment).toBeNull();
    expect(pmrem.dispose).toHaveBeenCalledTimes(1);
    expect(lighting.override).toBe("wet");
  });

  it("has three steps of quality, and the frame budget can only go below the one the player chose", () => {
    const { lighting, scene } = rig([0]);
    const small = new THREE.Mesh(new THREE.SphereGeometry(0.2)), big = new THREE.Mesh(new THREE.SphereGeometry(2));
    small.castShadow = big.castShadow = true;
    scene.add(small, big);
    const world = new THREE.Group(), picture = (size, live) => {
      const t = new THREE.DataTexture(new Uint8Array(size * size * 4).fill(90), size, size);
      t.generateMipmaps = true;
      t.userData.live = live;
      world.add(new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial({ map: t })));
      return t;
    };
    const painted = picture(512, false), screen = picture(512, true), tiny = picture(64, false), whole = painted.image;
    world.userData.generated = true;
    const rails = new THREE.Mesh(new THREE.SphereGeometry(300));
    rails.name = "Perimeter rails";
    rails.castShadow = true;
    world.add(rails);
    const part = () => { const m = new THREE.Mesh(new THREE.SphereGeometry(0.6)); m.castShadow = true; return m; }, wing = part(), bin = part();
    world.add(bin);
    scene.add(world, new THREE.Group().add(wing));
    const sizes = () => [lighting.sun.shadow.mapSize.x, lighting.sunFar.shadow.mapSize.x], high = sizes();
    const lights = scene.children.filter((o) => o.isLight).length;
    expect(lighting.quality).toBe("high");
    lighting.setQuality("low");
    expect(sizes()).toEqual([1024, 1024]);
    expect(lighting.qualityTier).toBe(2);
    expect(small.castShadow).toBe(false);
    expect(big.castShadow).toBe(true);
    // a car keeps the shadow of its wings and wheels, small things beside the road do not
    expect([wing.castShadow, bin.castShadow, rails.castShadow]).toEqual([true, false, false]);
    expect([painted, screen, tiny].map((t) => t.image.width)).toEqual([256, 512, 64]);
    expect(painted.image.data[1000]).toBe(90);
    lighting.setQuality("medium");
    expect(painted.image).toBe(whole);
    expect(sizes()[1]).toBeLessThan(high[1]);
    lighting.setQualityTier(0);
    expect(lighting.qualityTier).toBe(1);
    lighting.setQualityTier(2);
    expect(lighting.qualityTier).toBe(2);
    lighting.setQualityTier(0);
    lighting.setQuality("high");
    expect(sizes()).toEqual(high);
    expect(lighting.qualityTier).toBe(0);
    expect([small.castShadow, bin.castShadow, rails.castShadow]).toEqual([true, true, true]);
    lighting.setQuality("nonsense");
    expect(lighting.quality).toBe("high");
    expect(scene.children.filter((o) => o.isLight).length).toBe(lights);
  });

  it("interpolates the clock through midnight without a jump in light direction", () => {
    const { lighting } = rig();
    const hour = vi.spyOn(lighting, "hour").mockReturnValue(23.99999);
    lighting.update(1);
    const before = lighting.domeUniforms.sunDir.value.clone();
    hour.mockReturnValue(.00001);
    lighting.update(2);
    expect(lighting.domeUniforms.sunDir.value.distanceTo(before)).toBeLessThan(1e-5);
    expect(lighting.wetness).toBe(0);
  });

  it("injects dual-cascade shadows, far-cascade zeroing, and remapped cloud shadows into real Three.js shaders", () => {
    const unrollRe =
      /#pragma unroll_loop_start\s+for\s*\(\s*int\s+i\s*=\s*(\d+)\s*;\s*i\s*<\s*(\d+)\s*;\s*i\s*\+\+\s*\)\s*{([\s\S]+?)}\s+#pragma unroll_loop_end/g;

    for (const key of ["standard", "physical"]) {
      const shader = {
        vertexShader: THREE.ShaderLib[key].vertexShader,
        fragmentShader: THREE.ShaderLib[key].fragmentShader,
        uniforms: {},
      };
      applyWorldAtmosphere(shader);

      expect(shader.fragmentShader).not.toContain("#include <lights_fragment_begin>");
      expect(shader.fragmentShader).toContain("atmoCloudVis( vAtmoWorldPos, 0.760 )");
      expect(shader.fragmentShader).toContain("directionalShadowMap[ 1 ]");
      expect(shader.fragmentShader).toContain("atmoC0Edge");
      expect(shader.fragmentShader).toContain("atmoSc1.z < 0.0 || atmoSc1.z > 1.0");
      expect(shader.fragmentShader).toContain("#elif UNROLLED_LOOP_INDEX == 1");
      expect(shader.fragmentShader).toContain("directLight.color = vec3( 0.0 );");
      expect(shader.fragmentShader).toContain("uniform sampler2D uCloudShadowMap;");
      expect(shader.fragmentShader).toContain("smoothstep(0.08, 0.36, uCloudCover)");
      // The shadow of the clouds that stand in the sky: down along the sun, then to where the wind has carried the layer
      expect(shader.fragmentShader).toContain("wp.xz - uSunDir.xz * ((wp.y - uAtmoGroundY) / max(uSunDir.y, 0.12))");
      expect(shader.fragmentShader).toContain("* uCloudRun.z + uCloudRun.xy");
      expect(shader.fragmentShader).toContain("textureLod(uCloudShadowMap, at, 0.0).r");
      expect(shader.uniforms.uCloudRun).toBe(WORLD_ATMO.uCloudRun);

      // Simulate Three.js WebGLProgram unroll pass with 2 directional lights & shadows
      const preUnroll = shader.fragmentShader
        .replace(/NUM_DIR_LIGHTS/g, "2")
        .replace(/NUM_DIR_LIGHT_SHADOWS/g, "2")
        .replace(/NUM_POINT_LIGHTS/g, "0")
        .replace(/NUM_SPOT_LIGHTS/g, "0")
        .replace(/NUM_RECT_AREA_LIGHTS/g, "0")
        .replace(/NUM_HEMI_LIGHTS/g, "1");
      const unrolled = preUnroll.replace(unrollRe, (_m, start, end, body) => {
        let out = "";
        for (let k = parseInt(start, 10); k < parseInt(end, 10); k++) {
          out += body.replace(/\[\s*i\s*\]/g, `[ ${k} ]`).replace(/UNROLLED_LOOP_INDEX/g, String(k));
        }
        return out;
      });
      expect(unrolled).not.toContain("#pragma unroll_loop_start");
      expect(unrolled).toContain("#if 0 == 0");
      expect(unrolled).toContain("#elif 1 == 1");
      expect(unrolled).toContain("directionalShadowMap[ 1 ]");
    }

    // Resilient regex also patches pre-expanded chunks with CRLF / space indentation
    const preExpanded = {
      vertexShader: THREE.ShaderLib.standard.vertexShader,
      fragmentShader: THREE.ShaderLib.standard.fragmentShader.replace(
        "#include <lights_fragment_begin>",
        THREE.ShaderChunk.lights_fragment_begin.replace(/\t/g, "  ").replace(/\n/g, "\r\n"),
      ),
      uniforms: {},
    };
    applyWorldAtmosphere(preExpanded);
    expect(preExpanded.fragmentShader).toContain("atmoCloudVis( vAtmoWorldPos, 0.760 )");
    expect(preExpanded.fragmentShader).toContain("directionalShadowMap[ 1 ]");
    expect(preExpanded.fragmentShader).toContain("atmoC0Edge");
  });

  it("enforces linear NoToneMapping in PaintProbe capture and stepLive, and filters the live cube with a generator of its own", () => {
    const { scene, car, lighting } = rig();
    const paint = new THREE.MeshPhysicalMaterial({ clearcoat: 1 });
    car.add(new THREE.Mesh(new THREE.BoxGeometry(), paint));
    const tarmac = new THREE.Mesh();
    tarmac.userData.updateSurface = () => {};
    scene.add(tarmac);

    const seenCaptureTone = [];
    const captureSpy = vi.spyOn(THREE.CubeCamera.prototype, "update").mockImplementation((r) => {
      seenCaptureTone.push(r.toneMapping);
    });
    const seenLiveTone = [];
    const pmrem = {
      fromCubemap: vi.fn((_tex, prev) => prev || new THREE.WebGLRenderTarget(8, 8)),
      fromScene: vi.fn(() => new THREE.WebGLRenderTarget(8, 8)),
      dispose: vi.fn(),
    };
    lighting._pmrem = pmrem;
    // three.js keeps the scratch picture of a generator at the size it last allocated for: shared with the
    // 256 px pictures, the 128 px driving cube comes out unfiltered and the car reflects the menu for ever
    const liveFilter = vi.spyOn(THREE.PMREMGenerator.prototype, "fromCubemap").mockImplementation((_tex, prev) => prev || new THREE.WebGLRenderTarget(8, 8));

    const target = {};
    const renderer = {
      toneMapping: THREE.ACESFilmicToneMapping,
      autoClear: false,
      coordinateSystem: THREE.WebGLCoordinateSystem,
      shadowMap: { autoUpdate: true, needsUpdate: true },
      xr: { enabled: false },
      compile: vi.fn(), // Previously triggered `new THREE.PMREMGenerator(renderer)`!
      getRenderTarget: () => target,
      getActiveCubeFace: () => 0,
      getActiveMipmapLevel: () => 0,
      setRenderTarget: vi.fn(),
      render: vi.fn(() => { seenLiveTone.push(renderer.toneMapping); }),
      extensions: { has: () => false },
    };
    lighting.renderer = renderer;
    const camera = new THREE.PerspectiveCamera();
    // Long runs of rails are for the mirrors and the wet road; the small cube of the paint is taken without them
    const long = new THREE.PlaneGeometry(1, 1, 210, 100), railsInCube = [];
    const rails = new THREE.Mesh(long, new THREE.MeshStandardMaterial()), gone = new THREE.Mesh(long, rails.material);
    rails.name = "Perimeter rails"; gone.name = "Perimeter top rails"; gone.visible = false;
    for (const mesh of [rails, gone]) { mesh.layers.enable(28); scene.add(mesh); }
    renderer.render.mockImplementation(() => { seenLiveTone.push(renderer.toneMapping); railsInCube.push(rails.visible || gone.visible); });

    // 1. Parked capture() enforces NoToneMapping and restores ACESFilmicToneMapping
    lighting.override = "golden";
    lighting.update(1, camera, true, true);
    expect(seenCaptureTone).toEqual([THREE.NoToneMapping]);
    expect(renderer.toneMapping).toBe(THREE.ACESFilmicToneMapping);

    // Capture failure still restores toneMapping in finally
    car.position.x = 5;
    captureSpy.mockImplementationOnce((r) => {
      seenCaptureTone.push(r.toneMapping);
      throw new Error("capture fail");
    });
    lighting.update(2, camera, true, true);
    expect(seenCaptureTone).toEqual([THREE.NoToneMapping, THREE.NoToneMapping]);
    expect(renderer.toneMapping).toBe(THREE.ACESFilmicToneMapping);

    // 2. Driving stepLive() enforces NoToneMapping across all 6 faces, restores prior toneMapping,
    //    and leaves the generator of the 256 px pictures alone
    pmrem.fromCubemap.mockClear();
    lighting._probeFailed = false;
    renderer.toneMapping = THREE.AgXToneMapping;
    for (let f = 0; f < 6; f++) {
      lighting.update(3 + f, camera, false, false);
      expect(renderer.toneMapping).toBe(THREE.AgXToneMapping);
    }
    expect(seenLiveTone).toHaveLength(6);
    expect(seenLiveTone.every((tm) => tm === THREE.NoToneMapping)).toBe(true);
    expect(lighting._probe.livePmrem).toBeInstanceOf(THREE.PMREMGenerator);
    expect(lighting._probe._ownsLivePmrem).toBe(true);
    expect(pmrem.fromCubemap).not.toHaveBeenCalled();
    expect(liveFilter).toHaveBeenCalledTimes(1);
    expect(paint.envMap).toBe(lighting._probe.liveFiltered.texture);

    expect(railsInCube).toEqual(new Array(6).fill(false));
    expect([rails.visible, gone.visible]).toEqual([true, false]);

    // Live render failure still restores toneMapping in finally
    renderer.render.mockImplementationOnce(() => {
      seenLiveTone.push(renderer.toneMapping);
      throw new Error("live face fail");
    });
    lighting.update(10, camera, false, false);
    expect(seenLiveTone[6]).toBe(THREE.NoToneMapping);
    expect([rails.visible, gone.visible]).toEqual([true, false]);
    expect(renderer.toneMapping).toBe(THREE.AgXToneMapping);
  });

  it("amortizes sunFar at 8m, caps shadow resolution at 2048, tunes night/overcast, and cleans up envScene on restoreContext", () => {
    vi.stubGlobal("window", { devicePixelRatio: 2 });
    const scene = new THREE.Scene();
    scene.fog = new THREE.Fog(0x000000, 8, 100);
    const car = new THREE.Group();
    scene.add(car);
    const mockRenderer = {
      shadowMap: { enabled: false, type: 0 },
      capabilities: { maxTextureSize: 16384 },
      extensions: { has: () => false },
    };
    const lighting = new Lighting(scene, car, [], mockRenderer);
    const camera = new THREE.PerspectiveCamera();

    // 2048² universally (never 4096² trap on HiDPI) and tightened Cascade 1 shadow frustum & biases
    expect(lighting.sun.shadow.mapSize.x).toBe(2048);
    expect(lighting.sun.shadow.mapSize.y).toBe(2048);
    expect(lighting.sunFar.intensity).toBe(0.001);
    expect(lighting.sunFar.shadow.camera.right).toBe(125);
    expect(lighting.sunFar.shadow.camera.right).toBeLessThanOrEqual(130);
    expect(lighting.sunFar.shadow.camera.left).toBe(-125);
    expect(lighting.sunFar.shadow.bias).toBeCloseTo(-0.00018);
    expect(lighting.sunFar.shadow.normalBias).toBeCloseTo(0.024);
    expect(lighting.sunFar.shadow.normalBias).toBeLessThanOrEqual(0.03);

    // 8m (64 sq) amortization for Cascade 1 far shadow & crisp golden-hour midground fog
    lighting.override = "golden";
    lighting.update(1, camera, false, false);
    expect(scene.fog.near).toBe(145);
    expect(scene.fog.far).toBe(1320);
    expect(lighting.sunFar.shadow.needsUpdate).toBe(true);
    lighting.sunFar.shadow.map = new THREE.WebGLRenderTarget(8, 8);
    lighting.sunFar.shadow.needsUpdate = false;

    // 5m shift (< 8m) should NOT re-render sunFar
    car.position.x = 5;
    lighting.update(2, camera, false, false);
    expect(lighting.sunFar.shadow.needsUpdate).toBe(false);

    // 10m total shift (>= 8m) SHOULD re-render sunFar and sync its matrixWorld
    car.position.x = 10;
    lighting.update(3, camera, false, false);
    expect(lighting.sunFar.shadow.needsUpdate).toBe(true);
    expect(lighting.sunFar.matrixWorld.elements[12]).toBeCloseTo(lighting.sunFar.position.x);
    expect(lighting.sunFar.matrixWorld.elements[13]).toBeCloseTo(lighting.sunFar.position.y);
    expect(lighting.sunFar.matrixWorld.elements[14]).toBeCloseTo(lighting.sunFar.position.z);

    // Overcast turns floodlights OFF; night keeps dark nocturnal atmosphere
    lighting.override = "overcast";
    lighting.update(4, camera);
    expect(lighting.domeUniforms.poleVis.value).toBe(0);
    // no sun, but a bright sky: a grey day must not be darker to drive in than a floodlit night
    expect(lighting.hemi.intensity).toBeGreaterThan(1.5);
    expect(lighting.hemi.color.getHSL({}).l).toBeGreaterThan(0.55);
    expect(scene.fog.color.getHSL({}).l).toBeGreaterThan(0.4);

    lighting.override = "night";
    lighting.update(5, camera);
    // a night to race in: moonlight and sky well below any day, the lamps do the rest
    expect(lighting.sun.intensity).toBeLessThan(0.7);
    expect(lighting.hemi.intensity).toBeLessThan(1.1);
    expect(lighting.hemi.groundColor.r + lighting.hemi.groundColor.g + lighting.hemi.groundColor.b).toBeLessThan(0.05);
    expect(scene.environmentIntensity).toBeCloseTo(0.44);
    expect(scene.fog.color.getHSL({}).l).toBeLessThan(0.02);

    // restoreContext() disposes previous _envScene sphere geometry & material
    const envGeo = new THREE.SphereGeometry(20, 8, 6);
    const envMat = new THREE.ShaderMaterial();
    const geoDispose = vi.spyOn(envGeo, "dispose");
    const matDispose = vi.spyOn(envMat, "dispose");
    const envScene = new THREE.Scene();
    envScene.add(new THREE.Mesh(envGeo, envMat));
    lighting._envScene = envScene;

    lighting.restoreContext();
    expect(geoDispose).toHaveBeenCalledOnce();
    expect(matDispose).toHaveBeenCalledOnce();
    expect(lighting._envScene).toBeNull();
    expect(lighting.sunFar.shadow.map).toBeNull();
    expect(lighting.sunFar.shadow.needsUpdate).toBe(true);
  });

  it("places postprocess adaptive-resolution reconstruction before bilateral SSAO and caps bloom prefilter fireflies", () => {
    const gl = {
      RGBA16F: 0x881a,
      HALF_FLOAT: 0x140b,
      RGBA: 0x1908,
      TEXTURE_2D: 0x0de1,
      LINEAR: 0x2601,
      TEXTURE_MIN_FILTER: 0x2801,
      TEXTURE_MAG_FILTER: 0x2800,
      FRAMEBUFFER: 0x8d40,
      COLOR_ATTACHMENT0: 0x8ce0,
      FRAMEBUFFER_COMPLETE: 0x8cd5,
      FRAMEBUFFER_BINDING: 0x8ca6,
      RENDERBUFFER_BINDING: 0x8ca7,
      TEXTURE_BINDING_2D: 0x8069,
      MAX_SAMPLES: 0x8d57,
      NO_ERROR: 0,
      getParameter: () => 0,
      createFramebuffer: () => ({}),
      createTexture: () => ({}),
      bindTexture: () => {},
      texParameteri: () => {},
      texImage2D: () => {},
      bindFramebuffer: () => {},
      bindRenderbuffer: () => {},
      framebufferTexture2D: () => {},
      checkFramebufferStatus: () => 0x8cd5,
      deleteTexture: () => {},
      deleteFramebuffer: () => {},
      getError: () => 0,
    };
    const mockRenderer = {
      capabilities: { isWebGL2: true },
      extensions: { get: () => null },
      getContext: () => gl,
      getDrawingBufferSize: (v) => v.set(1280, 720),
      getPixelRatio: () => 1,
    };
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera();
    const pipeline = new PostProcessPipeline(mockRenderer, scene, camera);

    expect(pipeline.enabled).toBe(true);
    const compFrag = pipeline._compMat.fragmentShader;
    const scaleIdx = compFrag.indexOf("uRenderScale < .999");
    const dropIdx = compFrag.indexOf("if (dropEdge > 0.001)");
    const aoIdx = compFrag.indexOf("float finalAO");
    expect(scaleIdx).toBeGreaterThan(0);
    expect(dropIdx).toBeGreaterThan(scaleIdx);
    expect(aoIdx).toBeGreaterThan(dropIdx);
    expect(compFrag).toContain("float visorWin");
    expect(compFrag).toContain("float wheelClear");
    expect(compFrag).toContain("float dropCaustic");
    expect(compFrag).toContain("float localVis");

    const brightFrag = pipeline._brightMat.fragmentShader;
    expect(brightFrag).toContain("clamp(c, vec3(0.0), vec3(8.0))");
    expect(brightFrag).not.toContain("vec3(12.0)");
    expect(brightFrag).not.toContain("vec3(32.0)");

    pipeline.dispose();
  });

  it("does not call gl.checkFramebufferStatus on setSize resize, avoids double-resize when scale < 1, and cleans up on HDR loss", () => {
    let fboStatus = 0x8cd5;
    const checkFramebufferStatus = vi.fn(() => fboStatus);
    const gl = {
      RGBA16F: 0x881a,
      HALF_FLOAT: 0x140b,
      RGBA: 0x1908,
      TEXTURE_2D: 0x0de1,
      LINEAR: 0x2601,
      TEXTURE_MIN_FILTER: 0x2801,
      TEXTURE_MAG_FILTER: 0x2800,
      FRAMEBUFFER: 0x8d40,
      COLOR_ATTACHMENT0: 0x8ce0,
      FRAMEBUFFER_COMPLETE: 0x8cd5,
      FRAMEBUFFER_BINDING: 0x8ca6,
      RENDERBUFFER_BINDING: 0x8ca7,
      TEXTURE_BINDING_2D: 0x8069,
      MAX_SAMPLES: 0x8d57,
      NO_ERROR: 0,
      getParameter: () => 0,
      createFramebuffer: () => ({}),
      createTexture: () => ({}),
      bindTexture: () => {},
      texParameteri: () => {},
      texImage2D: () => {},
      bindFramebuffer: () => {},
      bindRenderbuffer: () => {},
      framebufferTexture2D: () => {},
      checkFramebufferStatus,
      deleteTexture: () => {},
      deleteFramebuffer: () => {},
      getError: () => 0,
    };
    let drawW = 1280, drawH = 720;
    let currentTarget = null;
    const mockRenderer = {
      capabilities: { isWebGL2: true },
      extensions: { get: () => null },
      getContext: () => gl,
      getDrawingBufferSize: (v) => v.set(drawW, drawH),
      getPixelRatio: () => 1,
      getRenderTarget: () => currentTarget,
      setRenderTarget: vi.fn((t) => { currentTarget = t; }),
      render: vi.fn(),
      toneMapping: THREE.ACESFilmicToneMapping,
      autoClear: true,
    };
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 1000);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();

    const pipeline = new PostProcessPipeline(mockRenderer, scene, camera);
    expect(pipeline.enabled).toBe(true);

    // Clear probe call from constructor; verify setSize() does NOT call checkFramebufferStatus
    checkFramebufferStatus.mockClear();
    pipeline.setSize(1600, 900, 1);
    expect(checkFramebufferStatus).not.toHaveBeenCalled();

    // First rendered frame validates FBO status exactly once
    drawW = 1600; drawH = 900;
    pipeline.render({ speedNorm: 0.7, focusDistance: 6.0 });
    expect(checkFramebufferStatus).toHaveBeenCalledTimes(1);

    // Subsequent resizes + frames must NOT call checkFramebufferStatus
    pipeline.setSize(1920, 1080, 1);
    drawW = 1920; drawH = 1080;
    pipeline.render({ speedNorm: 0.7, focusDistance: 6.0 });
    expect(checkFramebufferStatus).toHaveBeenCalledTimes(1);

    // With scale < 1, setSize() applies scale so the immediately following render() does NOT resize again
    pipeline.scale = 0.75;
    pipeline.setSize(1280, 720, 1);
    expect(pipeline._pw).toBe(960);
    expect(pipeline._ph).toBe(540);
    drawW = 1280; drawH = 720;
    const resizeSpy = vi.spyOn(pipeline, "setSize");
    pipeline.render({ speedNorm: 0.7, focusDistance: 6.0 });
    expect(resizeSpy).not.toHaveBeenCalled();
    expect(checkFramebufferStatus).toHaveBeenCalledTimes(1);

    // After restoreContext(), setSize() still does not call checkFramebufferStatus,
    // while the first render() after restore validates FBO status exactly once
    pipeline.restoreContext();
    checkFramebufferStatus.mockClear();
    pipeline.setSize(1280, 720, 1);
    expect(checkFramebufferStatus).not.toHaveBeenCalled();
    pipeline.render({ speedNorm: 0.5, focusDistance: 6.0 });
    expect(checkFramebufferStatus).toHaveBeenCalledTimes(1);

    // If restoreContext() loses HDR capability, fullscreen geometry & materials are disposed cleanly
    fboStatus = 0;
    pipeline.restoreContext();
    expect(pipeline.enabled).toBe(false);
    expect(pipeline._fsGeo).toBeNull();
    expect(pipeline._compMat).toBeNull();
    expect(pipeline._fsMesh).toBeNull();
    pipeline.dispose();
  });

  it("builds volumetric floodlight cones modulated by opacity only and keeps PaintProbe.liveFiltered in-place", () => {
    const { scene, car, lighting } = rig([-40, 40]);
    expect(scene.getObjectByName("Circuit floodlights").count).toBe(2);
    expect(lighting.halos.count).toBe(2);
    const cones = scene.getObjectByName("Floodlight cones");
    expect(cones?.isInstancedMesh).toBe(true);
    expect(cones.count).toBe(2);
    expect(cones.visible).toBe(true);
    expect(cones.material.customProgramCacheKey()).toBe("ApexFloodlightCone2026_v1");
    expect(cones.material.depthWrite).toBe(false);
    expect(cones.material.blending).toBe(THREE.AdditiveBlending);

    // Verify cone shader compiles cleanly against ShaderLib.basic with Gaussian atmospheric scatter
    const coneShader = {
      vertexShader: THREE.ShaderLib.basic.vertexShader,
      fragmentShader: THREE.ShaderLib.basic.fragmentShader,
      uniforms: {},
    };
    cones.material.onBeforeCompile(coneShader);
    expect(coneShader.vertexShader).toContain("vConeN");
    expect(coneShader.fragmentShader).toContain("coneEdge");
    expect(coneShader.fragmentShader).toContain("pow(max(0.0, coneNdv), 3.6)");
    expect(coneShader.fragmentShader).toContain("pow(clamp(vConeH, 0.0, 1.0), 2.5)");
    expect(cones.geometry.parameters.radiusTop).toBeCloseTo(0.35);
    expect(cones.geometry.parameters.radiusBottom).toBeCloseTo(7.2);
    expect(cones.geometry.parameters.height).toBeCloseTo(22.0);

    lighting.override = "midday";
    lighting.update(1);
    expect(cones.visible).toBe(true);
    expect(cones.material.opacity).toBe(0);

    lighting.override = "night";
    lighting.update(2);
    expect(cones.visible).toBe(true);
    expect(cones.material.opacity).toBeCloseTo(0.02, 3); // clear air shows next to no beam

    // PaintProbe keeps liveFiltered allocated in-place across parked->driving & envId changes
    const paint = new THREE.MeshPhysicalMaterial({ clearcoat: 1 });
    car.add(new THREE.Mesh(new THREE.BoxGeometry(), paint));
    vi.spyOn(THREE.CubeCamera.prototype, "update").mockImplementation(() => {});
    const liveRT = new THREE.WebGLRenderTarget(8, 8);
    const liveDispose = vi.spyOn(liveRT, "dispose");
    let liveAllocCount = 0;
    const pmrem = {
      fromCubemap: vi.fn((_tex, prev) => {
        if (prev) return prev;
        liveAllocCount++;
        return liveAllocCount === 1 ? liveRT : new THREE.WebGLRenderTarget(8, 8);
      }),
      fromScene: vi.fn(() => new THREE.WebGLRenderTarget(8, 8)),
      dispose: vi.fn(),
    };
    lighting._pmrem = pmrem;
    vi.spyOn(THREE.PMREMGenerator.prototype, "fromCubemap").mockImplementation((tex, prev) => pmrem.fromCubemap(tex, prev)); // the live cube's own filter
    const renderer = {
      toneMapping: THREE.ACESFilmicToneMapping,
      autoClear: true,
      coordinateSystem: THREE.WebGLCoordinateSystem,
      shadowMap: { autoUpdate: true, needsUpdate: true },
      xr: { enabled: false },
      compile: vi.fn(),
      getRenderTarget: () => null,
      getActiveCubeFace: () => 0,
      getActiveMipmapLevel: () => 0,
      setRenderTarget: vi.fn(),
      render: vi.fn(),
      extensions: { has: () => false },
    };
    lighting.renderer = renderer;
    const camera = new THREE.PerspectiveCamera();

    // Boot prewarm: 6 driving frames allocate liveFiltered once
    lighting.override = "golden";
    for (let f = 0; f < 6; f++) lighting.update(10 + f, camera, false, false);
    expect(lighting._probe.liveFiltered).toBe(liveRT);

    // Parked grid frame, then Run 1 launch must NOT dispose liveFiltered or null paint.envMap
    lighting.update(20, camera, true, true);
    lighting.update(21, camera, false, false);
    expect(liveDispose).not.toHaveBeenCalled();
    expect(lighting._probe.liveFiltered).toBe(liveRT);
    expect(paint.envMap).not.toBeNull();

    // Mid-drive condition switch reuses liveFiltered in-place (zero disposal/reallocation)
    lighting.override = "night";
    for (let f = 0; f < 6; f++) lighting.update(30 + f, camera, false, false);
    expect(liveDispose).not.toHaveBeenCalled();
    expect(lighting._probe.liveFiltered).toBe(liveRT);
    expect(paint.envMap).toBe(liveRT.texture);
  });

  it("provides hazy alpine atmosphere, RG Perlin-Worley volumetric clouds, and PaintProbe micro-detail filtering & pacing", () => {
    const { scene, car, lighting } = rig();
    const camera = new THREE.PerspectiveCamera();

    // 1. RGFormat Perlin-Worley 64^3 volumetric cloud noise
    expect(WORLD_ATMO.uCloudNoise.value.format).toBe(THREE.RGFormat);
    expect(WORLD_ATMO.uCloudNoise.value.image.width).toBe(64);

    // 2. Dedicated hazy weather mood activates layered valley mist & sky hazeBoost
    lighting.override = "hazy";
    lighting.update(1, camera);
    expect(lighting.conditionKey).toBe("hazy");
    expect(WORLD_ATMO.uHazeBoost.value).toBeCloseTo(1.0);
    expect(lighting.domeUniforms.hazeBoost.value).toBeCloseTo(1.0);
    expect(scene.fog.near).toBeLessThan(70);
    expect(scene.fog.far).toBeLessThan(700);
    expect(lighting.dome.material.fragmentShader).toContain("fieldRG");

    // 3. PaintProbe excludes micro-detail meshes from PROBE_LAYER and paces faces on high-Hz displays
    const paint = new THREE.MeshPhysicalMaterial({ clearcoat: 1 });
    car.add(new THREE.Mesh(new THREE.BoxGeometry(), paint));
    const amb = new THREE.Group();
    amb.userData.updateAmbience = () => {};
    const grandstand = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    grandstand.name = "Main grandstand";
    const crowd = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    crowd.name = "Crowd torso pose 0";
    const rails = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    rails.name = "Perimeter rails";
    const flagged = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    flagged.userData.skipProbe = true;
    amb.add(grandstand, crowd, rails, flagged);
    scene.add(amb);

    const pmrem = {
      fromCubemap: vi.fn((_tex, prev) => prev || new THREE.WebGLRenderTarget(8, 8)),
      fromScene: vi.fn(() => new THREE.WebGLRenderTarget(8, 8)),
      dispose: vi.fn(),
    };
    lighting._pmrem = pmrem;
    vi.spyOn(THREE.PMREMGenerator.prototype, "fromCubemap").mockImplementation((tex, prev) => pmrem.fromCubemap(tex, prev)); // the live cube's own filter
    const renderSpy = vi.fn();
    lighting.renderer = {
      toneMapping: THREE.ACESFilmicToneMapping,
      autoClear: true,
      coordinateSystem: THREE.WebGLCoordinateSystem,
      shadowMap: { autoUpdate: true, needsUpdate: true },
      xr: { enabled: false },
      compile: vi.fn(),
      getRenderTarget: () => null,
      getActiveCubeFace: () => 0,
      getActiveMipmapLevel: () => 0,
      setRenderTarget: vi.fn(),
      render: renderSpy,
      extensions: { has: () => false },
    };

    // First 6 frames (unready) bake immediately to populate live cubemap
    for (let f = 0; f < 6; f++) lighting.update(10 + f * 0.006, camera, false, false);
    expect(renderSpy).toHaveBeenCalledTimes(6);
    expect(grandstand.layers.isEnabled(29)).toBe(true);
    expect(crowd.layers.isEnabled(29)).toBe(false);
    expect(rails.layers.isEnabled(29)).toBe(false);
    expect(flagged.layers.isEnabled(29)).toBe(false);

    // Once ready, a 165 Hz frame only 6 ms later skips probe rendering until >= 28 ms elapses
    renderSpy.mockClear();
    lighting.update(10.036, camera, false, false);
    expect(renderSpy).not.toHaveBeenCalled();
    lighting.update(10.065, camera, false, false);
    expect(renderSpy).toHaveBeenCalledTimes(1);
  });

  it("enables dry-night grazing Fresnel SSR via uNightLamp with zero new texture samplers and keeps night dry", () => {
    const gl = {
      RGBA16F: 0x881a, HALF_FLOAT: 0x140b, RGBA: 0x1908, TEXTURE_2D: 0x0de1,
      LINEAR: 0x2601, TEXTURE_MIN_FILTER: 0x2801, TEXTURE_MAG_FILTER: 0x2800,
      FRAMEBUFFER: 0x8d40, COLOR_ATTACHMENT0: 0x8ce0, FRAMEBUFFER_COMPLETE: 0x8cd5,
      FRAMEBUFFER_BINDING: 0x8ca6, RENDERBUFFER_BINDING: 0x8ca7, TEXTURE_BINDING_2D: 0x8069,
      MAX_SAMPLES: 0x8d57, NO_ERROR: 0,
      getParameter: () => 0, createFramebuffer: () => ({}), createTexture: () => ({}),
      bindTexture: () => {}, texParameteri: () => {}, texImage2D: () => {},
      bindFramebuffer: () => {}, bindRenderbuffer: () => {}, framebufferTexture2D: () => {},
      checkFramebufferStatus: () => 0x8cd5, deleteTexture: () => {}, deleteFramebuffer: () => {},
      getError: () => 0,
    };
    const mockRenderer = {
      capabilities: { isWebGL2: true },
      extensions: { get: () => null },
      getContext: () => gl,
      getDrawingBufferSize: (v) => v.set(1280, 720),
      getPixelRatio: () => 1,
    };
    const { scene, lighting } = rig();
    const camera = new THREE.PerspectiveCamera();
    const pipeline = new PostProcessPipeline(mockRenderer, scene, camera);

    const ssrFrag = pipeline._ssrMat.fragmentShader;
    expect(pipeline._ssrMat.uniforms.uNightLamp).toBeDefined();
    expect(ssrFrag).toContain("uniform float uNightLamp;");
    expect(ssrFrag).toContain("float nightDrive = clamp(uNightLamp, 0.0, 1.0);");
    // Respect the Pixel 11 Pro / PowerVR 13-texture-unit fragment shader cap
    const samplers = ssrFrag.match(/uniform\s+(?:highp\s+|mediump\s+|lowp\s+)?sampler(?:2D|3D|Cube)/g) || [];
    expect(samplers.length).toBeLessThanOrEqual(5);

    lighting.override = "night";
    lighting.update(1, camera);
    expect(lighting.wetness).toBe(0);
    expect(WORLD_ATMO.uHeadlightInt.value).toBe(0);
    expect(lighting.darkness).toBe(1);
    expect(lighting.hemi.intensity).toBeLessThan(0.4);
    expect(WORLD_ATMO.uHazeBoost.value).toBeGreaterThan(0.4);

    pipeline.dispose();
  });
});
