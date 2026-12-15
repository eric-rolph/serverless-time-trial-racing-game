import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { Lighting } from "../public/js/lighting.js";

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

function rig(sites = [], road = null) {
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
    panels.position.set(0, 2, 0);
    sites.forEach((x, i) => panels.setMatrixAt(i, new THREE.Matrix4().makeTranslation(x, 0, 0)));
    scene.add(panels);
  }
  const surface = vi.fn();
  if (road) scene.add(road);
  const lighting = new Lighting(scene, car, [], null, {}, { updateSurface:surface, asphaltMat:road?.material });
  return { scene, car, lighting, surface };
}

describe("circuit lighting", () => {
  it("tracks the camera and switches every condition without moving the vehicle", () => {
    const { scene, car, lighting, surface } = rig();
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(45, 78, -210);
    car.position.set(9, 0, 21);
    for (const preset of ["golden", "midday", "overcast", "wet", "night"]) {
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
    expect(lights[0].position.toArray()).toEqual([0, 17, 2.38]);
    expect(lights[0].intensity).toBeGreaterThan(0);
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

  it("bakes directional light on stationary geometry and preserves surface shader hooks", () => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute([
      0, 0, 20,   // lit from above and behind
      0, 0, -20,  // behind the housing
      0, 0, 90,   // beyond the beam
    ], 3));
    const mat = new THREE.MeshPhysicalMaterial();
    const surfaceHook = vi.fn();
    mat.onBeforeCompile = surfaceHook;
    mat.customProgramCacheKey = () => "road";
    const road = new THREE.Mesh(geo, mat);
    road.position.x = 150;
    const {lighting, car} = rig([150], road);
    const rgb = geo.getAttribute("apexPoleRGB");
    expect(rgb.normalized).toBe(true);
    expect(rgb.array.byteLength).toBe(9);
    expect(rgb.getX(0)).toBeGreaterThan(rgb.getZ(0)); // first lamp is warm
    expect(rgb.getX(1)).toBe(0);
    expect(rgb.getX(2)).toBe(0);

    const shader = {...THREE.ShaderLib.physical, uniforms:{}};
    mat.onBeforeCompile(shader);
    expect(surfaceHook).toHaveBeenCalledOnce();
    expect(mat.customProgramCacheKey()).toContain("road");
    expect(shader.vertexShader).toContain("apexPoleRGB");
    expect(shader.fragmentShader).toContain("vApexPole");
    lighting.override = "night";
    lighting.update(1);
    const lamps = [...lighting.heads, ...lighting._poleLights];
    expect(lamps.every(l => l.visible)).toBe(true);
    expect(shader.uniforms.apexLampStrength.value).toBe(1);
    car.position.x = 150;
    lighting.override = "golden";
    lighting.update(2);
    expect(lamps.every(l => !l.visible)).toBe(true);
    expect(shader.uniforms.apexLampStrength.value).toBe(0);
    expect(geo.getAttribute("apexPoleRGB")).toBe(rgb);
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
});
