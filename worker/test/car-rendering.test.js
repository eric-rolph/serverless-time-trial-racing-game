import { describe, expect, it, vi } from "vitest";
import { Color, Matrix4, ShaderLib, Vector3 } from "../public/vendor/three.module.js";
import { buildCar, buildWheel } from "../public/js/car.js";
import { Crumple } from "../public/js/crumple.js";

const player = () => buildCar(0xed3b31, 1, false, true);
const named = (car, name) => car.getObjectByName("AR-01 / " + name);

describe("AR-01 rendering batches", () => {
  it("bakes rigid siblings once while keeping independent, resettable deformation", () => {
    const car = player();
    const body = car.userData.bodyMeshes;
    const rigid = body.filter(mesh => !mesh.name);
    expect(new Set(rigid.map(m => m.material)).size).toBe(rigid.length);
    expect(new Set(body.map(m => m.geometry)).size).toBe(body.length);
    expect(body.length).toBeLessThan(40);
    const shell = new Crumple(car);
    shell.applyImpact([0, 0, -1], .8);
    shell.update();
    const changed = rigid.filter(m => {
      const pristine = shell.orig[body.indexOf(m)];
      return m.geometry.attributes.position.array.some((value,i) => value !== pristine[i]);
    });
    expect(changed.length).toBeGreaterThan(0);
    shell.reset();
    for (const m of changed) {
      const pristine = shell.orig[body.indexOf(m)];
      expect(m.geometry.attributes.position.array.every((v,i) => v === pristine[i])).toBe(true);
    }
  });

  it("limits repeated crash deformation and keeps the cockpit and suspension mounts fixed", () => {
    const car = player();
    const shell = new Crumple(car);
    for (let hit=0; hit<32; hit++) shell.applyImpact([0,0,1],1);
    shell.update();
    let fixed = 0, peak = 0;
    for (const [i,mesh] of car.userData.bodyMeshes.entries()) {
      const before = shell.orig[i], after = mesh.geometry.attributes.position.array;
      for (let j=0; j<before.length; j+=3) {
        const delta = Math.hypot(after[j]-before[j], after[j+1]-before[j+1], after[j+2]-before[j+2]);
        peak = Math.max(peak, delta);
        const z = Math.abs(before[j+2]);
        if (z < 1.54 && (Math.abs(before[j]) < .35 || z > 1.47)) fixed = Math.max(fixed, delta);
      }
    }
    expect(fixed).toBe(0);
    expect(peak).toBeGreaterThan(.05);
    expect(peak).toBeLessThanOrEqual(.36001);
    shell.reset();
    for (const [i,mesh] of car.userData.bodyMeshes.entries()) {
      expect(mesh.geometry.attributes.position.array.every((v,j) => v === shell.orig[i][j])).toBe(true);
    }
  });

  it("places each wishbone and pushrod at the moving upright without stale matrices", () => {
    const car = player();
    const joints = named(car,"wishbones"), rods = named(car,"pushrods");
    expect(joints.count).toBe(16);
    expect(rods.count).toBe(4);
    const matrix = new Matrix4();
    for (const bump of [.025, -.09, .08]) {
      const wheels = [0,1,2,3].map(i => new Vector3(i%2 ? .84 : -.84, bump, i<2 ? 1.3 : -1.3));
      car.userData.updateSuspension(wheels);
      const version = joints.instanceMatrix.version;
      car.userData.updateSuspension(wheels);
      expect(joints.instanceMatrix.version).toBe(version);
      wheels.forEach((hub,i) => {
        const offsets = [.112,.112,-.105,-.105,-.085];
        offsets.forEach((rise,k) => {
          if (k === 4) rods.getMatrixAt(i,matrix);
          else joints.getMatrixAt(4*i+k,matrix);
          const end = new Vector3(0,0,.5).applyMatrix4(matrix);
          const target = hub.clone().add(new Vector3(i%2 ? -.165 : .165,rise,0));
          expect(end.distanceTo(target)).toBeLessThan(1e-6);
        });
      });
    }
  });

  it("lights the 15 instances progressively across 1500-7500 RPM and flashes the entire bar at the limiter", () => {
    const car = player();
    const strip = named(car,"shift lights");
    const lamp = i => {
      const c = new Color();
      strip.getColorAt(i,c);
      return Math.max(c.r,c.g,c.b);
    };
    car.userData.updateTelemetry({rpm:900});
    expect(strip.count).toBe(15);
    expect(lamp(0)).toBeLessThan(.1);
    car.userData.updateTelemetry({rpm:1500});
    expect(lamp(0)).toBeGreaterThan(1);
    expect(lamp(1)).toBeLessThan(.1);
    const version = strip.instanceColor.version;
    car.userData.updateTelemetry({rpm:2279});
    expect(strip.instanceColor.version).toBe(version);
    car.userData.updateTelemetry({rpm:2280});
    expect(lamp(1)).toBeGreaterThan(1);
    car.userData.updateTelemetry({rpm:5400});
    expect(lamp(5)).toBeGreaterThan(1);
    expect(lamp(10)).toBeLessThan(.1);
    car.userData.updateTelemetry({rpm:6400});
    expect(lamp(10)).toBeGreaterThan(1);
    car.userData.updateTelemetry({rpm:7300,timeSec:.03});
    expect(lamp(14)).toBeGreaterThan(3);
    car.userData.updateTelemetry({rpm:900});
    expect(lamp(14)).toBeLessThan(.1);
  });

  it("skips unchanged tire uploads without freezing camber or contact shear", () => {
    const wheel = buildWheel();
    const pos = named(wheel,"carcass").geometry.attributes.position;
    const update = slip => {
      wheel.rotation.set(.5,0,0);
      wheel.userData.flex(.5,1,slip,0,30,0,.04627);
    };
    update(0);
    const {version} = pos;
    const original = pos.array.slice(), orientation = wheel.quaternion.clone();
    update(0);
    expect(pos.version).toBe(version);
    expect(wheel.quaternion.equals(orientation)).toBe(true);
    update(.06);
    expect(pos.version).toBeGreaterThan(version);
    expect(pos.array.some((v,i) => v !== original[i])).toBe(true);
  });

  it("injects footprint & geometric normal Specular AA, suppresses cockpit brake-light bleed, and keeps rotors molten cherry-orange", () => {
    const car = player();
    const paintSolid = named(car, "scarlet").material;
    const carbonGloss = named(car, "carbon").material;
    expect(paintSolid.isMeshPhysicalMaterial).toBe(true);
    expect(paintSolid.metalness).toBeCloseTo(0.24, 3);
    expect(paintSolid.clearcoatRoughness).toBeCloseTo(0.015, 4);
    expect(paintSolid.envMapIntensity).toBeCloseTo(1.05, 3);

    for (const mat of [paintSolid, carbonGloss]) {
      const shader = {
        uniforms: {},
        vertexShader: ShaderLib.physical.vertexShader,
        fragmentShader: ShaderLib.physical.fragmentShader,
      };
      mat.onBeforeCompile(shader);
      expect(shader.fragmentShader).toContain("apexSpecAA");
      expect(shader.fragmentShader).toContain("geomSpecAA");
      expect(shader.fragmentShader).toContain("fwidth(normal)");
      expect(shader.fragmentShader).toContain("rAA * rAA");
      expect(shader.fragmentShader).toContain("cAA * cAA");
      expect(shader.fragmentShader).toContain("clearcoatSpecularDirect = clearcoatSpecularDirect /");
      expect(shader.fragmentShader).toContain("reflectedLight.directSpecular = reflectedLight.directSpecular /");
    }

    const wheel = buildWheel();
    const [treadMat, sidewallMat] = named(wheel, "carcass").material;
    expect(treadMat.isMeshPhysicalMaterial).toBe(true);
    expect(treadMat.specularIntensity).toBeLessThanOrEqual(0.35);
    expect(sidewallMat.specularIntensity).toBeLessThanOrEqual(0.35);

    const discMesh = wheel.children.find(m => m.material?.customProgramCacheKey?.() === "apex_rotor_blackbody_2026");
    expect(discMesh).toBeTruthy();
    const discShader = {
      uniforms: {},
      vertexShader: ShaderLib.standard.vertexShader,
      fragmentShader: ShaderLib.standard.fragmentShader,
    };
    discMesh.material.onBeforeCompile(discShader);
    expect(discShader.fragmentShader).toContain("tHot");
    expect(discShader.fragmentShader).not.toContain("tWhite");
    wheel.userData.setBrakeGlow(0.09);
    expect(discMesh.material.emissiveIntensity).toBe(0);
    wheel.userData.setBrakeGlow(1.0);
    expect(discMesh.material.emissiveIntensity).toBeCloseTo(6.5, 4);

    // Zero-light additive rear wheel-well glow washes (avoids mid-drive PointLight shader recompiles!)
    const rrGlow = named(car, "RR brake glow");
    const rlGlow = named(car, "RL brake glow");
    const rrChaseGlow = named(car, "RR rear brake glow");
    expect(rrGlow?.isMesh).toBe(true);
    expect(rlGlow?.isMesh).toBe(true);
    expect(rrChaseGlow?.isMesh).toBe(true);
    expect(rrChaseGlow.material.color.getHex()).toBe(0xff5c18);
    expect(car.children.some(c => c.isPointLight || c.isSpotLight)).toBe(false);

    car.userData.setCaliperGlow(2, 0.15);
    expect(rrGlow.material.opacity).toBe(0);
    car.userData.setCaliperGlow(2, 0.9);
    const dayOpacity = rrGlow.material.opacity;
    expect(dayOpacity).toBeGreaterThan(0.45);
    expect(dayOpacity).toBeLessThan(0.65);

    car.userData.setHeadlights(1.0);
    expect(rrGlow.material.opacity).toBeGreaterThan(dayOpacity);
    expect(rrGlow.material.opacity).toBeGreaterThan(0.65);

    car.userData.setCockpitView(true);
    expect(rrGlow.material.opacity).toBe(0);
    car.userData.setCaliperGlow(2, 0.95);
    expect(rrGlow.material.opacity).toBe(0);

    car.userData.setCockpitView(false);
    expect(rrGlow.material.opacity).toBeGreaterThan(0.5);

    car.userData.updateTelemetry({ cameraMode: "cockpit" });
    expect(rrGlow.material.opacity).toBe(0);

    car.userData.updateTelemetry({ cameraMode: "chase" });
    expect(rrGlow.material.opacity).toBeGreaterThan(0.5);

    car.userData.setCaliperGlow(2, 0.0);
    expect(rrGlow.material.opacity).toBe(0);
  });

  it("keeps zero dynamic PointLight/SpotLight children, modulates paired rear brake glows without visibility toggles, and bounds rear tarmac wash", () => {
    const car = player();
    let dynamicLights = 0;
    car.traverse((obj) => {
      if (obj.isPointLight || obj.isSpotLight) dynamicLights++;
    });
    expect(dynamicLights).toBe(0);

    const glows = [
      named(car, "RR brake glow"),
      named(car, "RL brake glow"),
      named(car, "RR rear brake glow"),
      named(car, "RL rear brake glow"),
    ];
    for (const g of glows) {
      expect(g?.isMesh).toBe(true);
      expect(g.visible).toBe(true);
    }

    car.userData.setCaliperGlow(2, 0.9);
    car.userData.setCaliperGlow(3, 0.9);
    for (const g of glows) {
      expect(g.visible).toBe(true);
      expect(g.material.opacity).toBeGreaterThan(0.32);
    }

    car.userData.setCockpitView(true);
    for (const g of glows) {
      expect(g.visible).toBe(true);
      expect(g.material.opacity).toBe(0);
    }

    car.userData.setCockpitView(false);
    car.userData.setHeadlights(1.0);
    for (const g of glows) {
      expect(g.visible).toBe(true);
      expect(g.material.opacity).toBeGreaterThan(0.65);
    }

    // Asymmetric rear tarmac bounce wash placement & bounded opacity
    const wash = named(car, "rear tarmac glow");
    expect(wash?.isMesh).toBe(true);
    expect(wash.geometry.parameters.width).toBeCloseTo(1.90, 2);
    expect(wash.geometry.parameters.height).toBeCloseTo(1.55, 2);
    expect(wash.position.z).toBeCloseTo(-2.38, 2);

    car.userData.setHeadlights(0);
    car.userData.updateTelemetry({ brake: 1, wetness: 0, timeSec: 1.0 });
    expect(wash.material.opacity).toBeGreaterThan(0);
    expect(wash.material.opacity).toBeLessThanOrEqual(0.10);

    car.userData.setHeadlights(1.0);
    car.userData.updateTelemetry({ brake: 0, wetness: 0, timeSec: 1.1 });
    expect(wash.material.opacity).toBeGreaterThan(0);
    expect(wash.material.opacity).toBeLessThanOrEqual(0.08);

    car.userData.updateTelemetry({ brake: 1, wetness: 1, timeSec: 1.2 });
    expect(wash.material.opacity).toBeGreaterThan(0.10);
    expect(wash.material.opacity).toBeLessThanOrEqual(0.24);

    // Every custom onBeforeCompile material on player & static ghost exposes an explicit customProgramCacheKey
    const ghost = buildCar(0xbfd9ff, 0.35, true);
    for (const root of [car, ghost]) {
      root.traverse((obj) => {
        const mats = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : [];
        for (const m of mats) {
          if (m.onBeforeCompile && m.onBeforeCompile.toString().length > 40) {
            expect(typeof m.customProgramCacheKey).toBe("function");
            expect(m.customProgramCacheKey().length).toBeGreaterThan(0);
          }
        }
      });
    }
  });

  it("opens active DRS flap smoothly toward -0.58 rad, snaps shut on braking, and closes smoothly when disabled", () => {
    const car = player();
    const drsFlap = named(car, "DRS flap");
    expect(drsFlap).toBeTruthy();
    expect(drsFlap.rotation.x).toBe(0);

    // Smooth opening with drs: true
    let t = 0.02;
    car.userData.updateTelemetry({ drs: true, brake: 0, timeSec: t });
    const firstStep = drsFlap.rotation.x;
    expect(firstStep).toBeLessThan(-0.05);
    expect(firstStep).toBeGreaterThan(-0.58);
    for (let i = 0; i < 45; i++) {
      t += 1 / 60;
      car.userData.updateTelemetry({ drs: true, brake: 0, timeSec: t });
    }
    expect(drsFlap.rotation.x).toBeCloseTo(-0.58, 2);

    // Braking >= 0.05 snaps flap immediately to 0 even if drs: true
    t += 1 / 60;
    car.userData.updateTelemetry({ drs: true, brake: 0.05, timeSec: t });
    expect(drsFlap.rotation.x).toBe(0);

    // Re-open fully, then close smoothly with drs: false
    for (let i = 0; i < 45; i++) {
      t += 1 / 60;
      car.userData.updateTelemetry({ drs: true, brake: 0, timeSec: t });
    }
    expect(drsFlap.rotation.x).toBeLessThan(-0.55);

    t += 1 / 60;
    car.userData.updateTelemetry({ drs: false, brake: 0, timeSec: t });
    const midClose = drsFlap.rotation.x;
    expect(midClose).toBeLessThan(-0.15);
    expect(midClose).toBeGreaterThan(-0.55);
    for (let i = 0; i < 40; i++) {
      t += 1 / 60;
      car.userData.updateTelemetry({ drs: false, brake: 0, timeSec: t });
    }
    expect(drsFlap.rotation.x).toBe(0);

    // Authentic auto-DRS fallback threshold: stays closed at 35 m/s, opens smoothly above 38 m/s on straights
    for (let i = 0; i < 15; i++) {
      t += 1 / 60;
      car.userData.updateTelemetry({ throttle: 0.95, speed: 35, steerAngle: 0, brake: 0, timeSec: t });
    }
    expect(drsFlap.rotation.x).toBe(0);

    for (let i = 0; i < 45; i++) {
      t += 1 / 60;
      car.userData.updateTelemetry({ throttle: 0.95, speed: 42, steerAngle: 0.02, brake: 0, timeSec: t });
    }
    expect(drsFlap.rotation.x).toBeCloseTo(-0.58, 2);

    // Steering past 0.08 rad closes auto-DRS smoothly
    for (let i = 0; i < 40; i++) {
      t += 1 / 60;
      car.userData.updateTelemetry({ throttle: 0.95, speed: 42, steerAngle: 0.10, brake: 0, timeSec: t });
    }
    expect(drsFlap.rotation.x).toBe(0);
  });

  it("calibrates deep jet-charcoal carbon, localized rain-light rear bounce, and matte-silver glove knuckle guards", () => {
    const car = player();
    const carbonGloss = named(car, "carbon").material;
    const carbonSatin = named(car, "wishbones").material;

    expect(carbonGloss.color.getHex()).toBe(0x424852);
    expect(carbonGloss.metalness).toBeCloseTo(0.18, 3);
    expect(carbonGloss.clearcoat).toBeCloseTo(0.58, 3);
    expect(carbonGloss.envMapIntensity).toBeCloseTo(0.72, 3);

    expect(carbonSatin.color.getHex()).toBe(0x383e48);
    expect(carbonSatin.envMapIntensity).toBeCloseTo(0.38, 3);

    const glossShader = {
      uniforms: {},
      vertexShader: ShaderLib.physical.vertexShader,
      fragmentShader: ShaderLib.physical.fragmentShader,
    };
    carbonGloss.onBeforeCompile(glossShader);
    expect(glossShader.fragmentShader).toContain("vec3(0.016, 0.018, 0.022) + sampledDiffuseColor.rgb * 0.52");
    expect(glossShader.fragmentShader).toContain("length(vCarbonPos - vec3(0.0, 0.14, -2.14))");
    expect(glossShader.fragmentShader).toContain("exp(-dRain * dRain * 18.0)");
    expect(glossShader.fragmentShader).toContain("rbEndplate");
    expect(glossShader.fragmentShader).not.toContain("smoothstep(-1.80, -2.05");

    const satinShader = {
      uniforms: {},
      vertexShader: ShaderLib.standard.vertexShader,
      fragmentShader: ShaderLib.standard.fragmentShader,
    };
    carbonSatin.onBeforeCompile(satinShader);
    expect(satinShader.fragmentShader).toContain("vec3(0.014, 0.016, 0.020) + sampledDiffuseColor.rgb * 0.58");

    // Rear taillight bounce uniform stays tightly bounded (0.025 night floor, 0.11 max cap)
    const uRearBounce = glossShader.uniforms.uRearBounce;
    expect(uRearBounce).toBeTruthy();

    car.userData.setHeadlights(1.0);
    car.userData.updateTelemetry({ brake: 0, wetness: 0, timeSec: 1.0 });
    expect(uRearBounce.value).toBeCloseTo(0.025, 4);

    car.userData.updateTelemetry({ brake: 1.0, wetness: 1.0, timeSec: 1.1 });
    expect(uRearBounce.value).toBeGreaterThan(0.05);
    expect(uRearBounce.value).toBeLessThanOrEqual(0.11);

    // Subtle satin carbon-titanium dorsal glove knuckle-guard pads mounted on steering rim & articulated shift fingers
    const rim = named(car, "rim");
    const knuckleMeshes = [];
    rim.traverse((obj) => {
      if (obj.isMesh && obj.material?.userData?.apexRole === "gloveKnuckleGuard") {
        knuckleMeshes.push(obj);
      }
    });
    expect(knuckleMeshes.length).toBeGreaterThanOrEqual(3);
    for (const m of knuckleMeshes) {
      expect(m.material.color.getHex()).toBe(0x4a525e);
      expect(m.material.metalness).toBeCloseTo(0.34, 2);
      expect(m.material.roughness).toBeCloseTo(0.44, 2);
    }
  });

  it("updates the steering-wheel OLED in tcam, cockpit, grid, and closeup modes and skips in chase", () => {
    const makeMockCtx = () => ({
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      lineCap: "butt",
      font: "",
      textAlign: "left",
      textBaseline: "alphabetic",
      createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      putImageData: () => {},
      createLinearGradient: () => ({ addColorStop: () => {} }),
      createRadialGradient: () => ({ addColorStop: () => {} }),
      createPattern: () => ({}),
      fillRect: () => {},
      strokeRect: () => {},
      clearRect: () => {},
      beginPath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      arc: () => {},
      closePath: () => {},
      fill: () => {},
      stroke: () => {},
      fillText: () => {},
      save: () => {},
      restore: () => {},
      translate: () => {},
      scale: () => {},
      setLineDash: () => {},
    });
    vi.stubGlobal("document", {
      createElement: () => ({ width: 512, height: 256, getContext: () => makeMockCtx() }),
    });
    try {
      const car = player();
      const oledMesh = named(car, "oled");
      const oledTex = oledMesh.material.emissiveMap ?? oledMesh.material.map;
      expect(oledTex).toBeTruthy();

      let t = 0.2;
      let speed = 15;
      for (const mode of ["tcam", "cockpit", "grid", "closeup"]) {
        t += 0.1;
        speed += 8;
        const before = oledTex.version;
        car.userData.updateTelemetry({ cameraMode: mode, speed, rpm: 4000 + speed * 30, gear: 3, timeSec: t });
        expect(oledTex.version).toBeGreaterThan(before);
      }

      // Chase camera skips OLED canvas redraws
      t += 0.1;
      speed += 12;
      const beforeChase = oledTex.version;
      car.userData.updateTelemetry({ cameraMode: "chase", speed, rpm: 6800, gear: 4, timeSec: t });
      expect(oledTex.version).toBe(beforeChase);

      // Verify procedural cockpit console, plaque, Alcantara, braided line & upright harness pad textures build cleanly
      for (const name of ["left console", "right console", "chassis plaque", "cockpit alcantara", "cockpit braided lines", "left harness pad", "right harness pad"]) {
        const mesh = named(car, name);
        expect(mesh?.isMesh, `missing ${name}`).toBe(true);
        expect(mesh.material.map).toBeTruthy();
        expect(mesh.material.map.colorSpace).toBe("srgb");
      }

      // Verify backlit console emissiveMaps (0.16 day -> 0.65 night via setHeadlights)
      const leftConsole = named(car, "left console");
      const rightConsole = named(car, "right console");
      for (const cm of [leftConsole, rightConsole]) {
        expect(cm.material.emissiveMap).toBeTruthy();
        expect(cm.material.emissiveMap.colorSpace).toBe("srgb");
        expect(cm.material.emissive.getHex()).toBe(0xffffff);
        expect(cm.material.emissiveIntensity).toBeCloseTo(0.16, 3);
      }
      car.userData.setHeadlights(1.0);
      expect(leftConsole.material.emissiveIntensity).toBeCloseTo(0.65, 3);
      expect(rightConsole.material.emissiveIntensity).toBeCloseTo(0.65, 3);
      car.userData.setHeadlights(0);
      expect(leftConsole.material.emissiveIntensity).toBeCloseTo(0.16, 3);
      expect(rightConsole.material.emissiveIntensity).toBeCloseTo(0.16, 3);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("builds merged museum-grade cockpit interior assemblies with finite bounds, live FIA marshal LEDs, and zero wheel/sightline clipping", () => {
    const car = player();
    const details = named(car, "cockpit details");
    expect(details).toBeTruthy();

    // Compact merged draw-call discipline across all interior sub-assemblies
    const detailMeshes = [];
    details.traverse((obj) => {
      if (obj.isMesh) detailMeshes.push(obj);
    });
    expect(detailMeshes.length).toBeGreaterThanOrEqual(12);
    expect(detailMeshes.length).toBeLessThanOrEqual(18);

    // Verify all required museum-grade cockpit sub-assemblies exist with finite vertices & normals
    const requiredParts = [
      "left console",
      "right console",
      "chassis plaque",
      "marshal leds",
      "cockpit carbon tub",
      "cockpit carbon trim",
      "cockpit titanium hardware",
      "cockpit gold anodized",
      "cockpit crimson anodized",
      "cockpit blue anodized",
      "cockpit fia safety",
      "cockpit alcantara",
      "cockpit wiring looms",
      "cockpit braided lines",
      "cockpit cyan accents",
      "cockpit amber accents",
    ];
    for (const partName of requiredParts) {
      const m = named(car, partName);
      expect(m?.isMesh, `missing ${partName}`).toBe(true);
      const pos = m.geometry.attributes.position;
      const nrm = m.geometry.attributes.normal;
      expect(pos.count).toBeGreaterThan(0);
      expect(pos.array.every(Number.isFinite)).toBe(true);
      if (nrm) expect(nrm.array.every(Number.isFinite)).toBe(true);
      if (m.isInstancedMesh) {
        m.computeBoundingBox();
        const { min, max } = m.boundingBox;
        expect(Math.max(Math.abs(min.x), Math.abs(max.x))).toBeLessThan(0.10);
        expect(min.y).toBeGreaterThan(0.38);
        expect(max.y).toBeLessThan(0.425);
        expect(min.z).toBeGreaterThan(0.60);
        expect(max.z).toBeLessThan(0.65);
      } else {
        m.geometry.computeBoundingBox();
        const { min, max } = m.geometry.boundingBox;
        expect(Math.max(Math.abs(min.x), Math.abs(max.x))).toBeLessThan(0.46);
        expect(min.y).toBeGreaterThan(0.16);
        expect(max.y).toBeLessThan(0.56);
        expect(min.z).toBeGreaterThan(-0.46);
        expect(max.z).toBeLessThan(1.18);
      }
    }

    // Dedicated dark autoclave fine-pitch 3K cockpitCarbonTrimMat (distinct from bright exterior haloCarbonMat!)
    const trimMesh = named(car, "cockpit carbon trim");
    const haloPost = named(car, "halo post");
    expect(trimMesh.material.isMeshPhysicalMaterial).toBe(true);
    expect(trimMesh.material.color.getHex()).toBe(0x424a56);
    expect(trimMesh.material.metalness).toBeCloseTo(0.20, 3);
    expect(trimMesh.material.roughness).toBeCloseTo(0.48, 3);
    expect(trimMesh.material.clearcoat).toBeCloseTo(0.60, 3);
    expect(trimMesh.material.clearcoatRoughness).toBeCloseTo(0.14, 3);
    expect(trimMesh.material.envMapIntensity).toBeCloseTo(0.88, 3);
    expect(trimMesh.material.customProgramCacheKey?.()).toContain("cockpit");
    if (haloPost) expect(trimMesh.material).not.toBe(haloPost.material);
    const cockpitCarbonShader = {
      uniforms: {},
      vertexShader: ShaderLib.physical.vertexShader,
      fragmentShader: ShaderLib.physical.fragmentShader,
    };
    trimMesh.material.onBeforeCompile(cockpitCarbonShader);
    expect(cockpitCarbonShader.fragmentShader).toContain("52.0");
    expect(cockpitCarbonShader.fragmentShader).toContain("vec3(0.018, 0.020, 0.025) + sampledDiffuseColor.rgb * 0.92");

    // Inner dark carbon tub extends cleanly rearward past driver shoulders (z <= -0.235)
    const tubMesh = named(car, "cockpit carbon tub");
    tubMesh.geometry.computeBoundingBox();
    expect(tubMesh.geometry.boundingBox.min.z).toBeLessThanOrEqual(-0.235);

    // Grounded right coaming kill-switch with deep dark 3K carbon mounting plinth clear of aero screen
    const killSwitch = named(car, "kill switch");
    expect(killSwitch).toBeTruthy();
    expect(killSwitch.position.x).toBeCloseTo(-0.304, 3);
    expect(killSwitch.position.y).toBeCloseTo(0.404, 3);
    expect(killSwitch.position.z).toBeCloseTo(0.435, 3);
    expect(killSwitch.rotation.x).toBeCloseTo(0.06, 3);
    expect(killSwitch.rotation.z).toBeCloseTo(-0.18, 3);
    expect(killSwitch.children.some(c => c.isMesh && c.material === trimMesh.material)).toBe(true);

    // Complete seated driver (pelvis, thighs, knee pads) & grounded 6-point FIA camlock + upright harness pads
    const pelvis = named(car, "driver pelvis");
    const thighs = named(car, "driver thighs");
    const kneePads = named(car, "driver knee pads");
    const camlock = named(car, "harness camlock");
    const hansCollar = named(car, "hans collar");
    const leftPad = named(car, "left harness pad");
    const rightPad = named(car, "right harness pad");
    const leftLap = named(car, "left lap strap");
    const rightLap = named(car, "right lap strap");
    const leftSub = named(car, "left sub strap");
    const rightSub = named(car, "right sub strap");
    for (const part of [pelvis, thighs, kneePads, camlock, hansCollar, leftPad, rightPad, leftLap, rightLap, leftSub, rightSub]) {
      expect(part?.isMesh).toBe(true);
      part.geometry.computeBoundingBox();
    }
    expect(thighs.geometry.boundingBox.max.z).toBeGreaterThan(0.36);
    expect(camlock.geometry.boundingBox.min.y).toBeGreaterThan(0.245);
    expect(camlock.geometry.boundingBox.max.y).toBeLessThan(0.290);
    expect(camlock.geometry.boundingBox.min.z).toBeGreaterThan(0.050);
    expect(camlock.geometry.boundingBox.max.z).toBeLessThan(0.115);
    // Flat 44 mm FIA lap-belt webbing spans Z width cleanly (never collapsed into thin needles)
    for (const lap of [leftLap, rightLap]) {
      const lp = lap.geometry.attributes.position;
      let minZ = Infinity, maxZ = -Infinity;
      for (let i = 0; i < lp.count; i++) {
        if (Math.abs(lp.getX(i)) > 0.08 && Math.abs(lp.getX(i)) < 0.14) {
          minZ = Math.min(minZ, lp.getZ(i));
          maxZ = Math.max(maxZ, lp.getZ(i));
        }
      }
      expect(maxZ - minZ).toBeGreaterThan(0.040);
    }
    // Anti-submarine straps connect directly out of camlock cleanly atop the pelvis
    for (const sub of [leftSub, rightSub]) {
      expect(sub.geometry.boundingBox.min.z).toBeLessThan(0.092);
      expect(sub.geometry.boundingBox.max.y).toBeGreaterThan(0.268);
    }
    // Harness pad top patches face upward/forward cleanly for upright APEX · FIA 8853 typography & sit strictly above HANS
    const hansPos = hansCollar.geometry.attributes.position;
    let hansShoulderMaxY = -Infinity;
    for (let i = 0; i < hansPos.count; i++) {
      const hz = hansPos.getZ(i);
      if (hz > -0.12 && hz < -0.02) hansShoulderMaxY = Math.max(hansShoulderMaxY, hansPos.getY(i));
    }
    for (const pad of [leftPad, rightPad]) {
      const nrm = pad.geometry.attributes.normal;
      expect(nrm.getY(0)).toBeGreaterThan(0.75);
      expect(nrm.getZ(0)).toBeGreaterThan(0.25);
      expect(pad.geometry.boundingBox.min.y).toBeGreaterThan(hansShoulderMaxY);
    }

    // Strict zero-clipping clearance: BOTH side console faceplates sit 100% proud (inboard) of wallInnerX(z)+upperFlare
    // AND clear the steering wheel + gloved-hands sweep at full ±135° lock!
    const wallSurfaceX = (z, y) => {
      const xBase = z <= 0.32 ? 0.246 : 0.246 - (z - 0.32) * 0.155;
      const ty = Math.max(0, Math.min(1, (y - 0.198) / (0.386 - 0.198)));
      const flare = ty > 0.68 ? Math.pow((ty - 0.68) / 0.32, 1.8) * 0.012 : 0;
      return xBase + flare;
    };
    const leftConsole = named(car, "left console");
    const rightConsole = named(car, "right console");
    leftConsole.geometry.computeBoundingBox();
    rightConsole.geometry.computeBoundingBox();
    expect(leftConsole.geometry.boundingBox.min.x).toBeGreaterThan(0.175);
    expect(leftConsole.geometry.boundingBox.max.x).toBeLessThan(0.26);
    expect(rightConsole.geometry.boundingBox.max.x).toBeLessThan(-0.175);
    expect(rightConsole.geometry.boundingBox.min.x).toBeGreaterThan(-0.26);
    expect(leftConsole.geometry.boundingBox.min.y).toBeGreaterThan(0.29);
    expect(leftConsole.geometry.boundingBox.max.y).toBeLessThan(0.39);
    for (const consoleMesh of [leftConsole, rightConsole]) {
      const cPos = consoleMesh.geometry.attributes.position;
      for (let i = 0; i < cPos.count; i++) {
        const cx = Math.abs(cPos.getX(i));
        const cy = cPos.getY(i);
        const cz = cPos.getZ(i);
        expect(cx).toBeLessThan(wallSurfaceX(cz, cy) - 0.003);
      }
    }

    // Relocated chassis plaque sits cleanly below the dipping Alcantara brow & strictly inboard of inner tub wall
    const plaque = named(car, "chassis plaque");
    const pPos = plaque.geometry.attributes.position;
    for (let i = 0; i < pPos.count; i++) {
      const px = Math.abs(pPos.getX(i));
      const py = pPos.getY(i);
      const pz = pPos.getZ(i);
      const sU = Math.min(1, px / 0.232);
      const browLowY = 0.380 - sU * sU * 0.044;
      expect(py).toBeLessThan(browLowY);
      expect(px).toBeLessThan(wallSurfaceX(pz, py) - 0.010);
    }

    // Verify full ±135° steering-wheel sweep stays strictly clear of both inner side consoles
    const rim = named(car, "rim");
    const pt = new Vector3();
    for (const rimAngle of [-2.36, -1.57, 0, 1.57, 2.36]) {
      car.userData.updateTelemetry({ cameraMode: "cockpit", rimAngle, steerAngle: rimAngle / 13 });
      car.updateMatrixWorld(true);
      let maxRimX = 0;
      rim.traverse((obj) => {
        if (!obj.isMesh || obj.isInstancedMesh) return;
        const p = obj.geometry.attributes.position;
        for (let i = 0; i < p.count; i++) {
          pt.fromBufferAttribute(p, i).applyMatrix4(obj.matrixWorld);
          maxRimX = Math.max(maxRimX, Math.abs(pt.x));
        }
      });
      expect(maxRimX).toBeLessThan(leftConsole.geometry.boundingBox.min.x);
    }
    // Driver torso/pelvis/thighs/camlock hide automatically in cockpit eye view
    expect(pelvis.parent.visible).toBe(false);

    // Strict forward sightline clearance: Alcantara brow (z > 0.58) & marshal LED bar stay below cowl crest (y < 0.428)
    const alcantara = named(car, "cockpit alcantara");
    const alcPos = alcantara.geometry.attributes.position;
    let browMaxY = -Infinity;
    for (let i = 0; i < alcPos.count; i++) {
      if (alcPos.getZ(i) > 0.56 && Math.abs(alcPos.getX(i)) < 0.22) {
        browMaxY = Math.max(browMaxY, alcPos.getY(i));
      }
    }
    expect(browMaxY).toBeGreaterThan(0.38);
    expect(browMaxY).toBeLessThan(0.425);

    // Live 5-LED FIA Marshal Bar: keyed shader + telemetry states + dirty-key upload gating
    const marshalBar = named(car, "marshal leds");
    expect(marshalBar.count).toBe(5);
    expect(marshalBar.material.customProgramCacheKey?.()).toBe("apex_marshal_led_lens_2026");
    const mShader = {
      uniforms: {},
      vertexShader: ShaderLib.standard.vertexShader,
      fragmentShader: ShaderLib.standard.fragmentShader,
    };
    marshalBar.material.onBeforeCompile(mShader);
    expect(mShader.fragmentShader).toContain("totalEmissiveRadiance = vColor.rgb;");

    const mCol = (idx) => {
      const c = new Color();
      marshalBar.getColorAt(idx, c);
      return c;
    };
    // Idle: all 5 jewels subtly dimmed
    car.userData.updateTelemetry({ rpm: 900, drs: false, wetness: 0, brake: 0, timeSec: 1.0 });
    expect(Math.max(mCol(2).r, mCol(2).g, mCol(2).b)).toBeLessThan(0.1);
    const vIdle = marshalBar.instanceColor.version;
    car.userData.updateTelemetry({ rpm: 950, drs: false, wetness: 0, brake: 0, timeSec: 1.02 });
    expect(marshalBar.instanceColor.version).toBe(vIdle);

    // DRS active -> center emerald green jewels lit
    car.userData.updateTelemetry({ rpm: 6200, drs: true, wetness: 0, brake: 0, timeSec: 1.1 });
    expect(mCol(2).g).toBeGreaterThan(1.0);
    expect(mCol(2).g).toBeGreaterThan(mCol(2).r * 2);

    // Wet weather (no DRS/warning) -> outer cobalt blue jewels lit
    car.userData.updateTelemetry({ rpm: 4000, drs: false, wetness: 0.85, brake: 0, timeSec: 1.2 });
    expect(mCol(0).b).toBeGreaterThan(0.8);
    expect(mCol(4).b).toBeGreaterThan(0.8);

    // Caution / off-track flag -> outer amber-yellow jewels lit
    car.userData.updateTelemetry({ rpm: 4000, drs: false, wetness: 0, offTrack: true, brake: 0, timeSec: 1.3 });
    expect(mCol(0).r).toBeGreaterThan(1.0);
    expect(mCol(0).g).toBeGreaterThan(0.8);

    // High-RPM / limiter warning -> crimson alert jewels lit
    car.userData.updateTelemetry({ rpm: 7300, drs: false, wetness: 0, brake: 0, timeSec: 1.4 });
    expect(mCol(0).r).toBeGreaterThan(1.2);
    expect(mCol(2).r).toBeGreaterThan(1.2);

    // Translucent ghost skips all cockpit interior jewelry cleanly
    const ghost = buildCar(0xbfd9ff, 0.35, true);
    expect(named(ghost, "cockpit details")).toBeUndefined();
    expect(named(ghost, "marshal leds")).toBeUndefined();
  });
});
