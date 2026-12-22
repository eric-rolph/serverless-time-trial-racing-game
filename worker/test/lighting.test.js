import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { Lighting, applyWorldAtmosphere, WORLD_ATMO } from "../public/js/lighting.js";
import { PostProcessPipeline } from "../public/js/postprocess.js";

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
    const road = geo.getAttribute("apexPoleRGB"), map = WORLD_ATMO.uCircuitLightMap.value, texels = map.image.data;
    const roadLit = [...road.array], mapLit = [...texels];
    const census = () => { let lights = 0; const mats = new Set(); scene.traverse((o) => { if (o.isLight) lights++; if (o.material) mats.add(o.material); }); return `${lights} ${mats.size}`; };
    const had = census(), lamp = scene.children.find((o) => o.isPointLight);
    expect(lamp.intensity).toBeGreaterThan(0);

    const uploads = map.version;
    expect(lighting.setMastDown(1)).toBe(true);
    expect(lighting.setMastDown(1)).toBe(false); // already down
    expect(lighting.setMastDown(99)).toBe(false);
    lighting.update(2);
    expect([road.getX(0) > 0, road.getX(1), road.getX(2) > 0]).toEqual([true, 0, true]);
    expect([...road.array.slice(0, 3), ...road.array.slice(6)]).toEqual([...roadLit.slice(0, 3), ...roadLit.slice(6)]);
    expect(map.version).toBeGreaterThan(uploads);
    let darker = 0, brighter = 0;
    texels.forEach((v, i) => { if (v < mapLit[i]) darker++; else if (v > mapLit[i]) brighter++; });
    expect(darker).toBeGreaterThan(20);
    expect(brighter).toBe(0);
    expect(lamp.position.distanceTo(car.position) > 100 || lamp.intensity === 0).toBe(true); // the moving lamp does not stand in for it
    expect(WORLD_ATMO.uCircuitLightMap.value).toBe(map);
    expect(census()).toBe(had);

    expect(lighting.setMastDown(1, false)).toBe(true);
    lighting.update(3);
    expect([...road.array]).toEqual(roadLit);
    expect([...texels]).toEqual(mapLit);
    expect(lamp.intensity).toBeGreaterThan(0);
  });

  it("follows a lamp that dies on the panel without being told", () => {
    const { scene, lighting } = rig([-200, 0], null, true);
    const lamps = scene.getObjectByName("Circuit floodlights").geometry.getAttribute("aLamp"), texels = WORLD_ATMO.uCircuitLightMap.value.image.data;
    lighting.override = "night";
    lighting.update(1);
    const lit = [...texels], sum = () => texels.reduce((a, v) => a + v, 0), all = sum();
    lamps.setX(1, 0);
    lamps.needsUpdate = true;
    lighting.update(2);
    expect(sum()).toBeLessThan(all);
    lamps.setX(1, 1);
    lamps.needsUpdate = true;
    lighting.update(3);
    expect([...texels]).toEqual(lit);
  });

  it("hands the car's lamps to the rescue crew's floodlight and back without changing the number of lights", () => {
    const { scene, car, lighting } = rig();
    car.position.set(10, 0, 5);
    lighting.override = "night";
    lighting.update(1);
    const lamps = () => { const seen = []; scene.traverse((o) => { if (o.isSpotLight) seen.push(o); }); return seen; };
    const shining = () => { let n = 0; scene.traverseVisible((o) => { if (o.isSpotLight) n++; }); return n; };
    const homes = lighting.heads.map((h) => [...h.position.toArray(), ...h.target.position.toArray()]);
    const driving = lighting.heads.map((h) => h.intensity);
    expect(lamps()).toHaveLength(3);
    expect(driving.every((v) => v > 0)).toBe(true);

    const from = new THREE.Vector3(18, 7, 14), at = new THREE.Vector3(10, 0.6, 5);
    lighting.setWorkLight(from, at);
    lighting.update(1.05);
    expect(lighting.heads[0].intensity).toBe(0); // the car's lamps are out and the mast is still warming up
    for (let t = 1.1; t < 4; t += 0.05) lighting.update(t);
    expect(lighting.heads[0].intensity).toBeGreaterThan(0);
    expect(lighting.heads[0].intensity).toBeLessThan(driving[0]);
    expect(lighting.heads[2].intensity).toBe(0);
    expect(WORLD_ATMO.uHeadlightInt.value).toBe(0);
    expect(lighting.headlights).toBeGreaterThan(0.5); // it is still night for everybody who asks
    expect(lighting.heads[0].getWorldPosition(new THREE.Vector3()).distanceTo(from)).toBeLessThan(0.6);
    expect(lighting.heads[0].target.getWorldPosition(new THREE.Vector3()).distanceTo(at)).toBeLessThan(1e-6);
    car.visible = false; // taken away on the truck
    expect(shining()).toBe(3);

    car.visible = true;
    lighting.setWorkLight();
    lighting.update(4.1);
    expect(lamps()).toHaveLength(3);
    expect(lighting.heads.every((h) => h.parent === car && h.target.parent === car)).toBe(true);
    expect(lighting.heads.map((h) => [...h.position.toArray(), ...h.target.position.toArray()])).toEqual(homes);
    expect(lighting.heads.map((h) => h.intensity)).toEqual(driving);
    expect(WORLD_ATMO.uHeadlightInt.value).toBeGreaterThan(0.5);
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

    const expandIncludes = (src) => {
      let out = src;
      for (let pass = 0; pass < 4 && /#include\s+<[^>]+>/.test(out); pass++) {
        out = out.replace(/#include\s+<([^>]+)>/g, (_m, name) => THREE.ShaderChunk[name] ?? "");
      }
      return out;
    };

    const specModExpr = "(1.15 - roughnessFactor) * (0.75 + 0.50 * clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0))";

    const shader = {
      vertexShader: THREE.ShaderLib.physical.vertexShader,
      fragmentShader: THREE.ShaderLib.physical.fragmentShader,
      uniforms: {},
    };
    mat.onBeforeCompile(shader);
    expect(surfaceHook).toHaveBeenCalledOnce();
    expect(mat.customProgramCacheKey()).toContain("road");
    expect(shader.vertexShader).toContain("apexPoleRGB");
    expect(shader.fragmentShader).toContain("vApexPole");
    expect(shader.fragmentShader).toContain(specModExpr);

    const physFrag = expandIncludes(shader.fragmentShader);
    const physSpecIdx = physFrag.indexOf(specModExpr);
    expect(physSpecIdx).toBeGreaterThan(0);
    expect(physFrag.indexOf("varying vec3 vViewPosition;")).toBeGreaterThan(-1);
    expect(physFrag.indexOf("float roughnessFactor = roughness;")).toBeGreaterThan(-1);
    expect(physFrag.indexOf("float roughnessFactor = roughness;")).toBeLessThan(physSpecIdx);
    expect(physFrag.indexOf("vec3 normal =")).toBeGreaterThan(-1);
    expect(physFrag.indexOf("vec3 normal =")).toBeLessThan(physSpecIdx);

    // Also verify bakeCircuitLight compiles cleanly against MeshStandardMaterial / THREE.ShaderLib.standard
    const stdGeo = new THREE.BufferGeometry();
    stdGeo.setAttribute("position", new THREE.Float32BufferAttribute([0, 0, 20], 3));
    const stdMat = new THREE.MeshStandardMaterial();
    const stdRoad = new THREE.Mesh(stdGeo, stdMat);
    stdRoad.position.x = 150;
    rig([150], stdRoad);
    const stdShader = {
      vertexShader: THREE.ShaderLib.standard.vertexShader,
      fragmentShader: THREE.ShaderLib.standard.fragmentShader,
      uniforms: {},
    };
    stdMat.onBeforeCompile(stdShader);
    expect(stdShader.vertexShader).toContain("apexPoleRGB");
    expect(stdShader.fragmentShader).toContain("vApexPole");
    expect(stdShader.fragmentShader).toContain(specModExpr);
    const stdFrag = expandIncludes(stdShader.fragmentShader);
    const stdSpecIdx = stdFrag.indexOf(specModExpr);
    expect(stdSpecIdx).toBeGreaterThan(0);
    expect(stdFrag.indexOf("varying vec3 vViewPosition;")).toBeGreaterThan(-1);
    expect(stdFrag.indexOf("float roughnessFactor = roughness;")).toBeGreaterThan(-1);
    expect(stdFrag.indexOf("float roughnessFactor = roughness;")).toBeLessThan(stdSpecIdx);
    expect(stdFrag.indexOf("vec3 normal =")).toBeGreaterThan(-1);
    expect(stdFrag.indexOf("vec3 normal =")).toBeLessThan(stdSpecIdx);

    car.position.x = 150;
    lighting.override = "night";
    lighting.update(1);
    const lamps = [...lighting.heads, ...lighting._poleLights];
    expect(lamps.every(l => l.visible)).toBe(true);
    expect(lamps.every(l => l.intensity > 0)).toBe(true);
    expect(shader.uniforms.apexLampStrength.value).toBe(1);
    lighting.override = "golden";
    lighting.update(2);
    expect(lamps.every(l => l.visible)).toBe(true);
    expect(lamps.every(l => l.intensity === 0)).toBe(true);
    expect(shader.uniforms.apexLampStrength.value).toBe(0);
    lighting.override = "midday";
    lighting.update(3);
    expect(lamps.every(l => l.visible)).toBe(true);
    expect(lamps.every(l => l.intensity === 0)).toBe(true);
    expect(geo.getAttribute("apexPoleRGB")).toBe(rgb);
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
      expect(shader.fragmentShader).toContain("proj * 0.00294");
      expect(shader.fragmentShader).toContain("proj * 0.00112");
      expect(shader.fragmentShader).toContain("smoothstep(1.0 - cov - 0.065, 1.0 - cov + 0.065, d)");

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

  it("enforces linear NoToneMapping in PaintProbe capture and stepLive without creating a duplicate PMREMGenerator", () => {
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
    //    and reuses passed-in pmrem without allocating a second PMREMGenerator
    lighting._probeFailed = false;
    renderer.toneMapping = THREE.AgXToneMapping;
    for (let f = 0; f < 6; f++) {
      lighting.update(3 + f, camera, false, false);
      expect(renderer.toneMapping).toBe(THREE.AgXToneMapping);
    }
    expect(seenLiveTone).toHaveLength(6);
    expect(seenLiveTone.every((tm) => tm === THREE.NoToneMapping)).toBe(true);
    expect(lighting._probe.livePmrem).toBe(pmrem);
    expect(lighting._probe._ownsLivePmrem).toBe(false);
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

    lighting.override = "night";
    lighting.update(5, camera);
    expect(lighting.sun.intensity).toBeCloseTo(0.16);
    expect(lighting.hemi.intensity).toBeCloseTo(0.24);
    expect(lighting.hemi.groundColor.getHex()).toBe(0x0b1220);
    expect(scene.environmentIntensity).toBeCloseTo(0.44);
    expect(scene.fog.color.getHex()).toBe(0x040812);
    expect(lighting.heads[0].penumbra).toBe(1);
    expect(lighting.heads[0].angle).toBeCloseTo(1.05);
    expect(lighting.heads[0].intensity).toBeCloseTo(95);
    expect(lighting.heads[2].penumbra).toBe(1);
    expect(lighting.heads[2].angle).toBeCloseTo(0.52);
    expect(lighting.heads[2].intensity).toBeCloseTo(195);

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
    expect(cones.material.opacity).toBeCloseTo(0.055);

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
    const renderer = {
      toneMapping: THREE.ACESFilmicToneMapping,
      autoClear: true,
      coordinateSystem: THREE.WebGLCoordinateSystem,
      shadowMap: { autoUpdate: true, needsUpdate: true },
      xr: { enabled: false },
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
    const renderSpy = vi.fn();
    lighting.renderer = {
      toneMapping: THREE.ACESFilmicToneMapping,
      autoClear: true,
      coordinateSystem: THREE.WebGLCoordinateSystem,
      shadowMap: { autoUpdate: true, needsUpdate: true },
      xr: { enabled: false },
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
});
