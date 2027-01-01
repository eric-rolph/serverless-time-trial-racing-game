import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { BufferGeometry, Color, Float32BufferAttribute, Matrix4, ShaderLib, Texture, Vector3 } from "../public/vendor/three.module.js";
import { GLTFLoader } from "../public/vendor/GLTFLoader.js";
import { buildCar, buildWheel, clipGeometryByPlane } from "../public/js/car.js";
import { Crumple } from "../public/js/crumple.js";
import { HUB_R, TAIL_LAMP } from "../public/js/car-size.js";
import { FOOT } from "../public/js/cockpit-interior.js";
import { WHEEL_GRIP } from "../public/js/cockpit-wheel.js";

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

  it("gives a damaged body back exactly after a replay has borrowed the car", () => {
    const car = player(), shell = new Crumple(car), body = car.userData.bodyMeshes;
    expect(shell.save()).toBeNull();
    const shape = () => body.map((m) => ["position", "normal", "aStrain"].map((k) => m.geometry.attributes[k].array.slice()));
    const frames = (n) => { for (let i = 0; i < n; i++) shell.update(1 / 60); };
    shell.applyPointImpact([0.5, 0.1, 2.2], [0, 0, -1], 24, 2); frames(60);
    shell.detachPart("front_wing_L"); frames(30);
    const damaged = shape(), kept = shell.save();
    shell.reset();
    shell.applyPointImpact([-0.6, 0.1, -2], [0, 0, 1], 30, 2); frames(40); // what the replay does to it
    shell.restore(kept);
    expect(shape()).toEqual(damaged);
    frames(120); // and it stays like that
    expect(shape()).toEqual(damaged);
    shell.applyPointImpact([0.5, 0.1, 2.2], [0, 0, -1], 24, 2); frames(60); // until the next blow
    expect(shape()).not.toEqual(damaged);
    shell.restore(null);
    body.forEach((m, i) => expect([...m.geometry.attributes.position.array]).toEqual([...shell.orig[i]]));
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
          const inset = i<2 ? .14 : .165; // the front arms end in the drum
          const target = hub.clone().add(new Vector3(i%2 ? -inset : inset,rise,0));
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

  it("injects footprint & geometric normal Specular AA, suppresses cockpit brake-light bleed, and keeps the glow of the brakes to a faint edge of the dish", () => {
    const car = player();
    const paintSolid = named(car, "scarlet").material;
    const carbonGloss = named(car, "carbon").material;
    expect(paintSolid.isMeshPhysicalMaterial).toBe(true);
    expect(paintSolid.metalness).toBeCloseTo(0.24, 3);
    expect(paintSolid.clearcoatRoughness).toBeCloseTo(0.07, 4);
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

    // A closed cover and drum hide the disc: there is no disc to see, and no glow until the brakes are hot.
    expect(wheel.children.some((m) => /rotor|disc\b/.test(m.name) && !/blur/.test(m.name))).toBe(false);
    const alloyMesh = named(wheel, "machined flanges");
    const alloyShader = {
      uniforms: {},
      vertexShader: ShaderLib.standard.vertexShader,
      fragmentShader: ShaderLib.standard.fragmentShader,
    };
    alloyMesh.material.onBeforeCompile(alloyShader);
    expect(alloyShader.fragmentShader).toContain("clamp((uBrakeHeat - 0.44) / 0.56, 0.0, 1.0)");
    // All the light in the wheel is faint, by day and by night.
    const gains = (code) => [...code.matchAll(/totalEmissiveRadiance \+= \w+ \* \(pow\([^;]*?, 1\.\d+\) \* (\d\.\d+)/g)].map((m) => Number(m[1]));
    const spokeShader = { uniforms: {}, vertexShader: ShaderLib.standard.vertexShader, fragmentShader: ShaderLib.standard.fragmentShader };
    named(wheel, "forged spokes").material.onBeforeCompile(spokeShader);
    const blurShader = { uniforms: {}, vertexShader: ShaderLib.standard.vertexShader, fragmentShader: ShaderLib.standard.fragmentShader };
    named(wheel, "spoke blur disc").material.onBeforeCompile(blurShader);
    for (const s of [alloyShader, spokeShader, blurShader]) {
      expect(gains(s.fragmentShader).length).toBeGreaterThan(0);
      for (const g of gains(s.fragmentShader)) expect(g).toBeLessThanOrEqual(0.1);
      expect(s.fragmentShader).toContain("uHeadlightInt"); // dimmer by day than by night
    }
    expect(named(wheel, "spoke blur disc").material.forceSinglePass).toBe(true);
    // The front axle does most of the braking, so a rear wheel glows at 40 % of a front one.
    expect(alloyShader.uniforms.uBrakeShare.value).toBe(1);
    const rearShader = { uniforms: {}, vertexShader: ShaderLib.standard.vertexShader, fragmentShader: ShaderLib.standard.fragmentShader };
    named(buildWheel(1, null, true), "machined flanges").material.onBeforeCompile(rearShader);
    expect(rearShader.uniforms.uBrakeShare.value).toBeCloseTo(0.4, 5);
    wheel.userData.setBrakeGlow(0.8);
    expect(alloyShader.uniforms.uBrakeHeat.value).toBe(0.8);
    wheel.userData.setBrakeGlow(0);

    // Nothing else in or around the wheel lights up: no glow cards and no lamp cones.
    expect(car.children.some(c => c.isPointLight || c.isSpotLight)).toBe(false);
    car.userData.setHeadlights(1.0);
    for (let i = 0; i < 4; i++) car.userData.setCaliperGlow(i, 1);
    car.traverse((obj) => {
      if (!obj.isMesh) return;
      expect(obj.name).not.toMatch(/brake glow/);
      expect(obj.material.customProgramCacheKey?.() ?? "").not.toBe("apex_headlight_beam_2026");
    });
  });

  it("builds a rival without writing any texture out as a picture", () => {
    const toJSON = vi.spyOn(Texture.prototype, "toJSON");
    try {
      const rival = buildCar("kronos", 1, true, false, null, { rival: true });
      expect(named(rival, "scarlet")?.isMesh ?? rival.children.length > 0).toBe(true);
      buildCar("kronos", 1, false, true);
      expect(toJSON).not.toHaveBeenCalled();
    } finally {
      toJSON.mockRestore();
    }
  });

  it("keeps a solid drum face in the middle of each wheel, so its shadow is a disc", () => {
    const geo = named(buildWheel(), "carcass").geometry;
    const p = geo.attributes.position;
    let area = 0;
    const idx = geo.index.array, g = geo.groups[1];
    for (let i = g.start; i < g.start + g.count; i += 3) {
      const [a, b, c] = [idx[i], idx[i + 1], idx[i + 2]];
      if (p.getX(a) !== 0 || p.getX(b) !== 0 || p.getX(c) !== 0) continue;
      area += Math.abs((p.getY(b) - p.getY(a)) * (p.getZ(c) - p.getZ(a)) - (p.getY(c) - p.getY(a)) * (p.getZ(b) - p.getZ(a))) / 2;
    }
    const face = Math.PI * 0.188 ** 2;
    expect(area / 2).toBeGreaterThan(face * 0.98); // seen from both sides
  });

  it("keeps zero dynamic PointLight/SpotLight children and bounds the rear tarmac wash", () => {
    const car = player();
    let dynamicLights = 0;
    car.traverse((obj) => {
      if (obj.isPointLight || obj.isSpotLight) dynamicLights++;
    });
    expect(dynamicLights).toBe(0);

    // Asymmetric rear tarmac bounce wash placement & bounded opacity
    const wash = named(car, "rear tarmac glow");
    expect(wash?.isMesh).toBe(true);
    expect(wash.geometry.parameters.width).toBeCloseTo(1.90, 2);
    expect(wash.geometry.parameters.height).toBeCloseTo(1.55, 2);
    expect(wash.position.z).toBeCloseTo(HUB_R - 0.98, 2); // just behind the tail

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

  it("keeps carbon and wheels a neutral dark grey under a blue sky", () => {
    const car = player(), seen = new Set();
    car.traverse((o) => {
      for (const m of [].concat(o.material ?? [])) {
        const key = m?.customProgramCacheKey?.() ?? "";
        if (seen.has(m) || !/apex_(carbon_triplanar|spokes|alloy|titanium_atmo)/.test(key)) continue;
        seen.add(m);
        // The pigment itself has next to no colour
        const { r, g, b } = m.color;
        expect(Math.max(r, g, b) / Math.min(r, g, b), key).toBeLessThan(1.2);
        // and most of the colour of the sky is taken out of what it mirrors, once
        const lib = m.isMeshPhysicalMaterial ? ShaderLib.physical : ShaderLib.standard;
        const sh = { uniforms: {}, vertexShader: lib.vertexShader, fragmentShader: lib.fragmentShader };
        m.onBeforeCompile(sh);
        const shares = [...sh.fragmentShader.matchAll(/indirectSpecular = mix\(vec3\(dot\(reflectedLight\.indirectSpecular[^;]*, ([\d.]+)\);/g)].map((x) => Number(x[1]));
        expect(shares, key).toHaveLength(1);
        expect(shares[0], key).toBeLessThanOrEqual(0.4);
        expect(sh.fragmentShader.lastIndexOf("clearcoatSpecularIndirect = mix("), key).toBeLessThan(sh.fragmentShader.indexOf("#include <aomap_fragment>"));
      }
    });
    expect(seen.size).toBeGreaterThanOrEqual(6);
    // The helmet wears the paint of the car, so its red must not turn pink towards the sky either
    let helmet = null;
    car.traverse((o) => { if (/apex_proc_helmet/.test(o.material?.customProgramCacheKey?.() ?? "")) helmet = o.material; });
    const sh = { uniforms: {}, vertexShader: ShaderLib.physical.vertexShader, fragmentShader: ShaderLib.physical.fragmentShader };
    helmet.onBeforeCompile(sh);
    expect(sh.fragmentShader).toMatch(/clearcoatSpecularIndirect = mix\(vec3\(dot\(clearcoatSpecularIndirect[^;]*, 0\.30\);/);
  });

  it("wears its slicks smooth, without the deep streaks that look like bark", () => {
    const wheel = buildWheel(), [tread] = named(wheel, "carcass").material;
    expect(tread.normalScale.x).toBeGreaterThan(0.1);
    expect(tread.normalScale.x).toBeLessThanOrEqual(0.45);
  });

  it("calibrates deep jet-charcoal carbon, localized rain-light rear bounce, and matte-silver glove knuckle guards", () => {
    const car = player();
    const carbonGloss = named(car, "carbon").material;
    const carbonSatin = named(car, "wishbones").material;

    expect(carbonGloss.color.getHex()).toBe(0x555759);
    expect(carbonGloss.metalness).toBeCloseTo(0.18, 3);
    expect(carbonGloss.clearcoat).toBeCloseTo(0.58, 3);
    expect(carbonGloss.envMapIntensity).toBeCloseTo(1.00, 3);

    expect(carbonSatin.color.getHex()).toBe(0x4a4b4d);
    expect(carbonSatin.envMapIntensity).toBeCloseTo(0.60, 3);

    const glossShader = {
      uniforms: {},
      vertexShader: ShaderLib.physical.vertexShader,
      fragmentShader: ShaderLib.physical.fragmentShader,
    };
    carbonGloss.onBeforeCompile(glossShader);
    expect(glossShader.fragmentShader).toContain("vec3(0.016, 0.018, 0.022) + sampledDiffuseColor.rgb * 0.52");
    expect(glossShader.fragmentShader).toContain(`length(vCarbonPos - vec3(0.0, 0.13, ${TAIL_LAMP[2].toFixed(3)}))`);
    expect(glossShader.fragmentShader).toContain("exp(-dRain * dRain * 55.0)");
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

    // Night darkness lights the rear running LED & subtle crimson tarmac wash even when head = 0
    car.userData.setHeadlights(0);
    const rearWash = named(car, "rear tarmac glow");
    car.userData.updateTelemetry({ brake: 0, wetness: 0, darkness: 0, timeSec: 1.2 });
    expect(rearWash.material.opacity).toBe(0);
    expect(uRearBounce.value).toBe(0);
    car.userData.updateTelemetry({ brake: 0, wetness: 0, darkness: 1.0, timeSec: 1.3 });
    expect(rearWash.material.opacity).toBeGreaterThan(0.04);
    expect(uRearBounce.value).toBeCloseTo(0.025, 4);

    // Moulded carbon tabs at the end of the gloves' straps: they hang on the hands, and so on the rim
    const rim = named(car, "rim");
    const knuckleMeshes = [];
    rim.traverse((obj) => {
      if (obj.isMesh && obj.material?.userData?.apexRole === "gloveKnuckleGuard") {
        knuckleMeshes.push(obj);
      }
    });
    expect(knuckleMeshes.length).toBeGreaterThanOrEqual(1);
    for (const m of knuckleMeshes) {
      expect(m.material.color.getHex()).toBe(0x47484b);
      expect(m.material.metalness).toBeCloseTo(0.16, 2);
      expect(m.material.roughness).toBeCloseTo(0.36, 2);
      expect(m.material.customProgramCacheKey?.()).toContain("cockpit");
    }
    // The index fingers that pull the paddles are bones of the gloves now: each carries its next joint and nothing else
    for (const side of ["left", "right"]) {
      const sf = named(car, side + " shift finger");
      expect(sf).toBeTruthy();
      expect(sf.children.length).toBe(1);
    }
  });

  it("updates the steering-wheel OLED and its thermal readings in visible modes and skips in chase", () => {
    const makeMockCtx = (cv) => ({
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      lineCap: "butt",
      lineJoin: "miter",
      font: "",
      textAlign: "left",
      textBaseline: "alphabetic",
      createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
      putImageData: (img) => { cv._imageData = img; },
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
      // Also paint the livery when this test runs first with an empty cache.
      getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      drawImage: () => {},
      transform: () => {},
      strokeText: () => {},
      arcTo: () => {},
      ellipse: () => {},
      rect: () => {},
      clip: () => {},
      rotate: () => {},
      quadraticCurveTo: () => {},
      bezierCurveTo: () => {},
      closePath: () => {},
      fill: () => {},
      stroke: () => {},
      fillText: text => cv.labels?.push(text),
      save: () => {},
      restore: () => {},
      translate: () => {},
      scale: () => {},
      setLineDash: () => {},
    });
    vi.stubGlobal("document", {
      createElement: () => {
        const cv = { width: 512, height: 256, _imageData: null, getContext: null };
        cv.getContext = () => makeMockCtx(cv);
        return cv;
      },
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

      // Capture actual OLED text. Tyres arrive FR first, discs FL first.
      const telemetry = { cameraMode: "cockpit", mfdPage: 1, gear: 3, rpm: 5800, speed: 36,
        tireTemps: [139, 139, 106, 106], tireCoreC: [72, 71, 135, 135], flatSpots: [1, 1, 0, 0],
        tireGrip: [.91, .969, .8, 1], brakeTempC: [34.66, 25, 677.8, 1100] };
      const read = changes => {
        const labels = oledTex.image.labels = [];
        t += .1;
        car.userData.updateTelemetry({ ...telemetry, ...changes, timeSec: t });
        return labels;
      };
      // A new page stands behind its name for the best part of a second.
      const turnTo = page => { read({ mfdPage: page }); t += 1; };
      turnTo(1);
      const locked = read({});
      expect.soft(locked.filter(s => /^\d+\/\d+$/.test(s))).toEqual(["139/71", "139/72", "106/135", "106/135"]);
      expect.soft(locked.filter(s => /^\d+%$/.test(s)).slice(0, 2)).toEqual(["95%", "90%"]);
      expect.soft(locked.filter(s => s === "FLAT 100%")).toHaveLength(2);
      expect.soft(read({ tireCoreC: [72, 73, 135, 135] })).toContain("139/73");
      expect.soft(read({ tireWear: [.1, .2, .3, NaN] })).toContain("30%");
      const invalid = { tireGrip: [null, -1, NaN, Infinity], tireWear: null };
      expect.soft(read(invalid).filter(s => s === "—")).toHaveLength(6); // four grips, and the wear of the two rear tyres
      expect.soft(read(invalid)).toEqual([]);
      expect.soft(read({ tireGrip: null })).toEqual([]);
      // The discs have their own page.
      const discs = brakeTempC => read({ mfdPage: 3, brakeTempC });
      turnTo(3);
      expect.soft(discs([34.66, 25, 677.8, 1100]).filter(s => /^\d+°$/.test(s))).toEqual(["35°", "25°", "678°", "1100°"]);
      expect.soft(discs(150).filter(s => s === "150°")).toHaveLength(4);
      expect.soft(discs([null, -1, NaN, Infinity]).filter(s => s === "—")).toHaveLength(4);
      expect.soft(discs([null, -1, NaN, Infinity])).toEqual([]);
      expect.soft(discs(null)).toEqual([]);
      expect.soft(discs([35, 36, 700, 900])).toContain("36°");
      expect.soft(discs([35, 37, 700, 900])).toContain("37°");
      // Hidden detail must not redraw the first page or mask an alert.
      turnTo(0);
      expect.soft(read({ mfdPage: 0, brakeTempC: [35, 36, 700, 894] })).not.toContain("BRAKES");
      expect.soft(read({ mfdPage: 0, brakeTempC: [35, 37, 700, 894] })).toEqual([]);
      expect.soft(read({ mfdPage: 0, brakeTempC: [35, 37, 700, 895] })).toContain("BRAKES");

      // A rear strike can remove the wing and cover while the engine still runs.
      // Keep the indicated engine health independent of the two body parts.
      turnTo(5);
      const damage = (engine, engine_cover = 1, rear_wing = 1) =>
        read({ mfdPage: 5, damageZones: { engine, engine_cover, rear_wing } });
      const value = (labels, name) => labels[labels.indexOf(name) + 1];
      const rear = damage(.24520563);
      expect.soft(value(rear, "R-WING")).toBe("0%");
      expect.soft(value(rear, "BODY")).toBe("75%");
      expect.soft(value(rear, "ENGINE")).toBe("75%");
      expect.soft(value(damage(.258), "ENGINE")).toBe("74%");
      expect.soft(damage(.258)).toEqual([]);
      expect.soft(value(damage(.12747614, .3718054), "ENGINE")).toBe("87%");
      const engineOnly = damage(1, 0, 0);
      expect.soft(value(engineOnly, "ENGINE")).toBe("0%");
      expect.soft(value(engineOnly, "BODY")).toBe("100%");
      expect.soft(engineOnly).toContain("BOX");
      expect.soft(damage(.48, 0, 0)).toContain("BOX");
      expect.soft(damage(.479, 0, 0)).toContain("CARE");
      expect.soft(value(damage(0, 0, 0), "ENGINE")).toBe("100%");
      expect.soft(value(damage(undefined), "ENGINE")).toBe("—");
      for (const invalid of [null, -1, NaN, Infinity, 1.1]) expect.soft(damage(invalid)).toEqual([]);

      // Verify procedural cockpit console, plaque, suede, braided line & upright harness pad textures build cleanly
      for (const name of ["left console", "right console", "chassis plaque", "seat cushions", "left harness pad", "right harness pad"]) {
        const mesh = named(car, name);
        expect(mesh?.isMesh, `missing ${name}`).toBe(true);
        expect(mesh.material.map).toBeTruthy();
        expect(mesh.material.map.colorSpace).toBe("srgb");
      }

      // Verify warm-amber backlit console emissiveMaps (0.34 day/golden -> 0.98 night via setHeadlights)
      const leftConsole = named(car, "left console");
      const rightConsole = named(car, "right console");
      for (const cm of [leftConsole, rightConsole]) {
        expect(cm.material.emissiveMap).toBeTruthy();
        expect(cm.material.emissiveMap.colorSpace).toBe("srgb");
        expect(cm.material.emissive.getHex()).toBe(0xffb848);
        expect(cm.material.emissiveIntensity).toBeCloseTo(0.34, 3);
      }
      car.userData.setHeadlights(1.0);
      expect(leftConsole.material.emissiveIntensity).toBeCloseTo(0.98, 3);
      expect(rightConsole.material.emissiveIntensity).toBeCloseTo(0.98, 3);
      car.userData.setHeadlights(0);
      expect(leftConsole.material.emissiveIntensity).toBeCloseTo(0.34, 3);
      expect(rightConsole.material.emissiveIntensity).toBeCloseTo(0.34, 3);

      // Exact X_ASPECT = 0.66 polycarbonate windscreen crack texture, lifted starbursts & 2 diagonal stress fissures
      const crackOverlay = named(car, "windscreen cracks");
      expect(crackOverlay?.material?.map).toBeTruthy();
      expect(crackOverlay.material.map.image.width).toBe(1024);
      expect(crackOverlay.material.map.image.height).toBe(192);
      expect(crackOverlay.material.map.userData?.xAspect).toBeCloseTo(0.66, 4);
      expect(crackOverlay.material.map.userData?.starbursts).toEqual([
        { cx: 415, cy: 82, maxR: 86 },
        { cx: 635, cy: 86, maxR: 72 },
      ]);
      expect(crackOverlay.material.map.userData?.fissures).toBe(2);
      crackOverlay.geometry.computeBoundingBox();
      expect(crackOverlay.geometry.boundingBox.min.y).toBeGreaterThanOrEqual(0.390);

      // Photorealistic brushed-aluminum louvered internal radiator core texture + normal map
      const intRad = named(car, "internal radiators");
      expect(intRad?.material?.map).toBeTruthy();
      expect(intRad.material.normalMap).toBeTruthy();
      expect(intRad.material.map.image.width).toBe(512);
      expect(intRad.material.map.image.height).toBe(512);
      expect(intRad.material.map.colorSpace).toBe("srgb");
      expect(intRad.material.normalMap.colorSpace).toBe("");
      expect(intRad.material.metalness).toBeCloseTo(0.78, 3);
      expect(intRad.material.roughness).toBeCloseTo(0.34, 3);
      // Verify high-contrast bright brushed-aluminum fin rows & collector tubes over dark #12161d cooling channels
      const radImg = intRad.material.map.image._imageData;
      expect(radImg?.data?.length).toBe(512 * 512 * 4);
      let brightAluPx = 0;
      let darkChannelPx = 0;
      for (let i = 0; i < radImg.data.length; i += 4) {
        const lum = (radImg.data[i] + radImg.data[i + 1] + radImg.data[i + 2]) / 3;
        if (lum >= 165) brightAluPx++;
        else if (lum <= 36) darkChannelPx++;
      }
      expect(brightAluPx).toBeGreaterThan(512 * 512 * 0.35);
      expect(darkChannelPx).toBeGreaterThan(512 * 512 * 0.20);

      // Deep matte charcoal suede/Confor-Foam suede with subtle tonal graphite stitches (ZERO red plaid/stripes!)
      const alcMesh = named(car, "seat cushions");
      const alcImg = alcMesh.material.map.image._imageData;
      expect(alcImg?.data?.length).toBe(256 * 256 * 4);
      let strayRedPx = 0;
      for (let y = 0; y < 256; y++) {
        for (let x = 0; x < 256; x++) {
          const i = (y * 256 + x) * 4;
          const r = alcImg.data[i], g = alcImg.data[i + 1], b = alcImg.data[i + 2];
          if (r > g + 40) strayRedPx++;
          expect(r).toBeLessThanOrEqual(52);
          expect(b).toBeLessThanOrEqual(64);
        }
      }
      expect(strayRedPx).toBe(0);

      // Deep recessed object-space louvered/honeycomb sidepod radiator (zero bright tan golden-hour glare!)
      const intakeRadMeshes = [];
      car.traverse((obj) => {
        if (obj.isMesh && obj !== intRad && obj.material?.customProgramCacheKey?.() === "apex_radiator_louver_2026") {
          intakeRadMeshes.push(obj);
        }
      });
      expect(intakeRadMeshes.length).toBeGreaterThan(0);
      for (const rm of intakeRadMeshes) {
        expect(rm.material.color.getHex()).toBe(0x18191b);
        expect(rm.material.roughness).toBeCloseTo(0.88, 3);
        expect(rm.material.metalness).toBeCloseTo(0.14, 3);
        expect(rm.material.envMapIntensity).toBeCloseTo(0.10, 3);
        expect(rm.material.normalMap).toBeTruthy();
        expect(rm.material.roughnessMap).toBeTruthy();
        const radSh = { uniforms: {}, vertexShader: ShaderLib.standard.vertexShader, fragmentShader: ShaderLib.standard.fragmentShader };
        rm.material.onBeforeCompile(radSh);
        expect(radSh.fragmentShader).toContain("vec3(0.060, 0.066, 0.076)"); // dim fins that can be made out, no black hole
        expect(radSh.fragmentShader).toContain("mix(0.06, 0.18, radFinMask)");
      }


      // Bead-blasted anti-glare console faceplates (zero orange mirror wash!) + zero emissive rectangular border
      for (const cm of [leftConsole, rightConsole]) {
        expect(cm.material.metalness).toBeCloseTo(0.18, 3);
        expect(cm.material.roughness).toBeCloseTo(0.74, 3);
        expect(cm.material.envMapIntensity).toBeCloseTo(0.24, 3);
        expect(cm.material.normalMap).toBeTruthy();
        expect(cm.material.roughnessMap).toBeTruthy();
      }

      // What the display throws onto the padding shows strictly when inCockpit && headLevel > 0.2 (zero material.needsUpdate!),
      // and it is faint: by night the tub is black, no fill light without a source
      const fillMat = named(car, "tub padding").material, fillVerBefore = fillMat.version;
      car.userData.setHeadlights(0);
      car.userData.setCockpitView(true);
      expect(fillMat.emissiveIntensity).toBe(0);
      car.userData.setHeadlights(1.0);
      expect(fillMat.emissiveIntensity).toBeGreaterThan(0.02);
      expect(fillMat.emissiveIntensity).toBeLessThan(0.12);
      car.userData.setCockpitView(false);
      expect(fillMat.emissiveIntensity).toBe(0);
      car.userData.setHeadlights(0);
      expect(fillMat.version).toBe(fillVerBefore);

      // The drums take a faint light from the brakes, from uBrakeHeat 0.44 on
      const ductFR = named(car, "brake duct FR");
      const ductSh = { uniforms: {}, vertexShader: ShaderLib.physical.vertexShader, fragmentShader: ShaderLib.physical.fragmentShader };
      ductFR.material.onBeforeCompile(ductSh);
      expect(ductSh.fragmentShader).toContain("clamp((uBrakeHeat - 0.44) / 0.56, 0.0, 1.0)");
      expect(ductSh.fragmentShader).toContain("* 0.07 * wwMask");
      expect(ductSh.fragmentShader).not.toContain("* 2.6 *");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("builds merged museum-grade cockpit interior assemblies with finite bounds, live marshal LEDs, and zero wheel/sightline clipping", () => {
    const car = player();
    const details = named(car, "cockpit details");
    expect(details).toBeTruthy();

    // Compact merged draw-call discipline across all interior sub-assemblies
    const detailMeshes = [];
    details.traverse((obj) => {
      if (obj.isMesh) detailMeshes.push(obj);
    });
    expect(detailMeshes.length).toBeGreaterThanOrEqual(14);
    expect(detailMeshes.length).toBeLessThanOrEqual(22); // four loose belt ends hang on their own, so that they can stir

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
      "cockpit wiring looms",
      "cockpit amber accents",
      "tub skin",
      "tub fittings",
      "tub metal",
      "tub padding",
      "driver legs cloth",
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
        expect(min.y).toBeGreaterThan(0.02); // the well for the feet
        expect(max.y).toBeLessThan(0.56);
        expect(min.z).toBeGreaterThan(-0.46);
        expect(max.z).toBeLessThan(1.18);
      }
    }

    // Dedicated satin-gloss autoclave 2×2 twill carbon cockpitCarbonTrimMat, Halo & monocoque tub + velvet suede + gleaming Aeroquip braid
    const trimMesh = named(car, "cockpit carbon trim");
    const haloPost = named(car, "halo post");
    const tubMesh = named(car, "cockpit carbon tub");
    const alcantaraMesh = named(car, "seat cushions");
    expect(trimMesh.material.isMeshPhysicalMaterial).toBe(true);
    expect(trimMesh.material.color.getHex()).toBe(0x4c4d50);
    expect(trimMesh.material.metalness).toBeCloseTo(0.16, 3);
    expect(trimMesh.material.roughness).toBeCloseTo(0.36, 3);
    expect(trimMesh.material.clearcoat).toBeCloseTo(0.56, 3);
    expect(trimMesh.material.clearcoatRoughness).toBeCloseTo(0.18, 3);
    expect(trimMesh.material.envMapIntensity).toBeCloseTo(0.65, 3);
    expect(trimMesh.material.normalScale.x).toBeCloseTo(0.48, 3);
    expect(trimMesh.material.customProgramCacheKey?.()).toContain("cockpit");
    expect(tubMesh.material.isMeshPhysicalMaterial).toBe(true);
    expect(tubMesh.material.normalScale.x).toBeCloseTo(0.48, 3);
    if (haloPost) {
      expect(trimMesh.material).not.toBe(haloPost.material);
      expect(haloPost.material.roughness).toBeCloseTo(0.36, 3);
      expect(haloPost.material.metalness).toBeCloseTo(0.14, 3);
      expect(haloPost.material.clearcoat).toBeCloseTo(0.48, 3);
      expect(haloPost.material.envMapIntensity).toBeCloseTo(0.62, 3);
      expect(haloPost.material.normalScale.x).toBeCloseTo(0.50, 3);
      const haloShader = {
        uniforms: {},
        vertexShader: ShaderLib.physical.vertexShader,
        fragmentShader: ShaderLib.physical.fragmentShader,
      };
      haloPost.material.onBeforeCompile(haloShader);
      expect(haloShader.fragmentShader).toContain("22.0");
      expect(haloShader.fragmentShader).toContain("smoothstep(0.55, 1.85, cFootprint)");
      expect(haloShader.fragmentShader).toContain("cHaloUnder");
    }
    expect(tubMesh.material.envMapIntensity).toBeCloseTo(0.56, 3);
    expect(alcantaraMesh.material.roughness).toBeCloseTo(0.93, 3);
    expect(alcantaraMesh.material.metalness).toBe(0);
    expect(alcantaraMesh.material.envMapIntensity).toBeCloseTo(0.20, 3);
    // Gleaming woven stainless-steel Aeroquip braided lines with footwell depth AO

    const cockpitCarbonShader = {
      uniforms: {},
      vertexShader: ShaderLib.physical.vertexShader,
      fragmentShader: ShaderLib.physical.fragmentShader,
    };
    trimMesh.material.onBeforeCompile(cockpitCarbonShader);
    expect(cockpitCarbonShader.fragmentShader).toContain("24.0");
    expect(cockpitCarbonShader.fragmentShader).toContain("smoothstep(0.55, 1.85, cFootprint)");
    expect(cockpitCarbonShader.fragmentShader).toContain("sampledDiffuseColor.rgb * 0.74");

    const bulkheadShader = {
      uniforms: {},
      vertexShader: ShaderLib.physical.vertexShader,
      fragmentShader: ShaderLib.physical.fragmentShader,
    };
    tubMesh.material.onBeforeCompile(bulkheadShader);
    expect(bulkheadShader.fragmentShader).toContain("22.0");
    expect(bulkheadShader.fragmentShader).toContain("sampledDiffuseColor.rgb * 0.72");

    // P1-1: Console vertical carbon divider ribs stop cleanly below top header banner (ly <= +0.022 -> ZERO overlap!)
    // P1-3: Heel-rest strips moved to dark rubber/carbon (zero bright silver zebra bars), slim carbon floor gussets,
    //       and coiled umbilical parented to wheelRig so it hides cleanly when virtualWheel === false!
    // One thin pitot tube on a mast that stands in the top of the nose, in the middle of the car.
    const tiMesh = named(car, "cockpit titanium hardware");
    const loomMesh = named(car, "cockpit wiring looms");
    const umbilicalMesh = named(car, "wheel umbilical");
    expect(umbilicalMesh?.isMesh).toBe(true);
    expect(umbilicalMesh.parent).toBe(named(car, "virtual wheel"));
    const tiPos = tiMesh.geometry.attributes.position;
    let heelZebraTiVerts = 0;
    let chunkyFloorCubeTiVerts = 0;
    let probeVerts = 0, probeWide = 0;
    for (let i = 0; i < tiPos.count; i++) {
      const tx = tiPos.getX(i), ty = tiPos.getY(i), tz = tiPos.getZ(i);
      if (Math.abs(tx) < 0.088 && ty > 0.200 && ty < 0.212 && tz > 0.516 && tz < 0.585) heelZebraTiVerts++;
      if (Math.abs(tx) > 0.174 && Math.abs(tx) < 0.196 && ty > 0.204 && ty < 0.214 && ((tx > 0 && Math.abs(tz - 0.22) < 0.014) || Math.abs(tz - 0.39) < 0.014 || Math.abs(tz - 0.505) < 0.014)) {
        chunkyFloorCubeTiVerts++;
      }
      if (ty > 0.38 && ty < 0.42 && tz > 1.03 && tz < 1.15) {
        probeVerts++;
        probeWide = Math.max(probeWide, Math.abs(tx));
      }
    }
    expect(heelZebraTiVerts).toBe(0);
    expect(chunkyFloorCubeTiVerts).toBe(0);
    expect(probeVerts).toBeGreaterThan(8);
    expect(probeWide).toBeLessThan(0.005);
    const trimPos = trimMesh.geometry.attributes.position;
    for (const [orig, nDir, rDir] of [
      [new Vector3(0.213, 0.335, 0.426), new Vector3(-0.92, 0.37, -0.10), new Vector3(-0.155, -0.02, 0.988)],
      [new Vector3(-0.213, 0.335, 0.426), new Vector3(0.92, 0.37, -0.10), new Vector3(-0.155, 0.02, -0.988)],
    ]) {
      const zAx = nDir.clone().normalize();
      const xAx = rDir.clone().addScaledVector(zAx, -rDir.dot(zAx)).normalize();
      const yAx = new Vector3().crossVectors(zAx, xAx).normalize();
      const delta = new Vector3();
      let headerOverlapVerts = 0;
      for (let i = 0; i < trimPos.count; i++) {
        delta.set(trimPos.getX(i), trimPos.getY(i), trimPos.getZ(i)).sub(orig);
        const lx = delta.dot(xAx), ly = delta.dot(yAx), lz = delta.dot(zAx);
        if (Math.abs(lx) < 0.110 && ly > 0.024 && ly < 0.034 && lz > 0.001 && lz < 0.006) headerOverlapVerts++;
      }
      expect(headerOverlapVerts).toBe(0);
    }

    // Inner dark carbon tub extends cleanly rearward past driver shoulders (z <= -0.235)
    const skin = named(car, "tub skin").geometry;
    skin.computeBoundingBox();
    expect(skin.boundingBox.min.z).toBeLessThanOrEqual(-0.235);

    // Recessed kill-switch seated flush in chamfered matte-carbon coaming pocket (zero protruding stalk!)
    const killSwitch = named(car, "kill switch");
    expect(killSwitch).toBeTruthy();
    expect(killSwitch.position.x).toBeCloseTo(-0.278, 3);
    expect(killSwitch.position.y).toBeCloseTo(0.394, 3);
    expect(killSwitch.position.z).toBeCloseTo(0.415, 3);
    expect(killSwitch.rotation.x).toBeCloseTo(0.06, 3);
    expect(killSwitch.rotation.z).toBeCloseTo(-0.32, 3);
    expect(killSwitch.children.some(c => c.isMesh && c.material === trimMesh.material)).toBe(true);

    // Subdivided 36x10 polycarbonate aero screen with Fresnel opacity shader + bottom rubber trim seal
    const aeroScreen = named(car, "aero screen");
    const aeroTrim = named(car, "aero screen trim");
    expect(aeroScreen?.isMesh).toBe(true);
    expect(aeroTrim?.isMesh).toBe(true);
    expect(aeroScreen.geometry.attributes.position.count).toBe(37 * 11);
    expect(aeroScreen.material.customProgramCacheKey?.()).toBe("apex_aero_screen_fresnel_2026_v3");

    // Complete seated driver (pelvis, thighs, knee pads) & grounded 6-point camlock + upright harness pads
    const thighs = named(car, "driver legs cloth"), pelvis = thighs;
    const camlock = named(car, "harness camlock");
    const hansCollar = named(car, "hans collar");
    const leftPad = named(car, "left harness pad");
    const rightPad = named(car, "right harness pad");
    const leftLap = named(car, "left lap strap");
    const rightLap = named(car, "right lap strap");
    const leftSub = named(car, "left sub strap");
    const rightSub = named(car, "right sub strap");
    for (const part of [thighs, camlock, hansCollar, leftPad, rightPad, leftLap, rightLap, leftSub, rightSub]) {
      expect(part?.isMesh).toBe(true);
      part.geometry.computeBoundingBox();
    }
    expect(thighs.geometry.boundingBox.max.z).toBeGreaterThan(0.36);
    expect(camlock.geometry.boundingBox.min.y).toBeGreaterThan(0.235);
    expect(camlock.geometry.boundingBox.max.y).toBeLessThan(0.290);
    expect(camlock.geometry.boundingBox.min.z).toBeGreaterThan(0.050);
    expect(camlock.geometry.boundingBox.max.z).toBeLessThan(0.115);
    // Flat 44 mm lap-belt webbing spans Z width cleanly (never collapsed into thin needles)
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
    // Anti-submarine straps connect directly out of camlock and dive cleanly into carbon floor anchors
    for (const sub of [leftSub, rightSub]) {
      expect(sub.geometry.boundingBox.min.z).toBeLessThan(0.092);
      expect(sub.geometry.boundingBox.max.y).toBeGreaterThan(0.250);
    }
    // Harness pad top patches face upward/forward cleanly for upright its lettering & sit strictly above HANS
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

    // Relocated chassis plaque sits cleanly below the dipping suede brow & strictly inboard of inner tub wall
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

    // Strict anatomical human skeleton & ZERO arm-vs-console / arm-vs-tub-wall collision across full ±135° lock!
    const driverRig = car.userData.driverRig;
    expect(driverRig).toBeTruthy();
    expect(driverRig.arms).toHaveLength(2);
    for (const a of driverRig.arms) {
      expect(a.skinnedArm.isSkinnedMesh).toBe(true);
      expect(a.skeleton.bones).toHaveLength(5);
      expect(a.skinnedArm.frustumCulled).toBe(false);
    }
    const consoleMinX = leftConsole.geometry.boundingBox.min.x;
    for (const rimAngle of [-2.36, -1.57, -1.05, -0.78, 0, 0.78, 1.05, 1.57, 2.36]) {
      car.userData.updateTelemetry({ cameraMode: "cockpit", rimAngle, steerAngle: rimAngle / 13 });
      car.updateMatrixWorld(true);
      for (const a of driverRig.arms) {
        a.skeleton.update();
        const uLen = a.shoulderPos.distanceTo(a.elbowPos);
        const fLen = a.elbowPos.distanceTo(a.wristPos);
        const dSW = a.shoulderPos.distanceTo(a.wristPos);
        const cosE = Math.max(-1, Math.min(1, (uLen * uLen + fLen * fLen - dSW * dSW) / (2 * uLen * fLen)));
        const elbowDeg = (Math.acos(cosE) * 180) / Math.PI;
        expect(elbowDeg).toBeGreaterThanOrEqual(110);
        expect(elbowDeg).toBeLessThanOrEqual(172);

        const mesh = a.skinnedArm;
        const p = mesh.geometry.attributes.position;
        for (let i = 0; i < p.count; i++) {
          pt.fromBufferAttribute(p, i);
          mesh.applyBoneTransform(i, pt);
          pt.applyMatrix4(mesh.matrixWorld);
          expect(Number.isFinite(pt.x) && Number.isFinite(pt.y) && Number.isFinite(pt.z)).toBe(true);
          const ax = Math.abs(pt.x);
          const wx = pt.z <= 0.32 ? 0.246 : 0.246 - (pt.z - 0.32) * 0.155;
          expect(ax).toBeLessThan(wx - 0.002);
          if (pt.z >= 0.305 && pt.z <= 0.555 && pt.y >= 0.295 && pt.y <= 0.380) {
            expect(ax).toBeLessThan(consoleMinX - 0.005);
          }
        }
      }
    }

    // Strict full ±390° Formula hand-over-hand re-grip, physical inverted-handle parity,
    // open-finger release, dual-grip confirmation, unclamped wrist & zero-collision invariants!
    const DEG = Math.PI / 180;
    const pHandR = new Vector3();
    const pHandL = new Vector3();
    const b4Pos = new Vector3();
    const wSocket = new Vector3();
    // The hands hold the measured wheel where it says its grips are
    const gripXRef = WHEEL_GRIP.x;
    const gripYRef = WHEEL_GRIP.y;
    const gripZRef = WHEEL_GRIP.z;
    const wRel = driverRig.wristLocal;
    for (const deg of [-390, -315, -240, -180, -160, -136, -132, -115, -90, 0, 90, 115, 132, 136, 160, 180, 240, 315, 390]) {
      const rimAngle = deg * DEG;
      car.userData.updateTelemetry({ cameraMode: "cockpit", rimAngle, steerAngle: rimAngle / 13, dt: 0 });
      car.updateMatrixWorld(true);

      const aR = driverRig.arms[0];
      const aL = driverRig.arms[1];
      // Never both hands lifted off the wheel simultaneously!
      expect(Math.min(aR.lift, aL.lift)).toBe(0);
      // Clean physical separation between gloved hands across all angles including dual-grip handoff
      aR.handPivot.getWorldPosition(pHandR);
      aL.handPivot.getWorldPosition(pHandL);
      expect(pHandR.distanceTo(pHandL)).toBeGreaterThanOrEqual(0.088);

      // Verify full-lock rim + open-hand sweep stays clear of both side switch consoles
      let maxRimXFull = 0;
      rim.traverse((obj) => {
        if (!obj.isMesh || obj.isInstancedMesh) return;
        const p = obj.geometry.attributes.position;
        for (let i = 0; i < p.count; i++) {
          pt.fromBufferAttribute(p, i).applyMatrix4(obj.matrixWorld);
          maxRimXFull = Math.max(maxRimXFull, Math.abs(pt.x));
        }
      });
      expect(maxRimXFull).toBeLessThan(consoleMinX);

      // 0°–90°: both hands 100% locked onto 9-and-3 suede handles (zero premature lift)
      if (Math.abs(deg) <= 90) {
        expect(aR.lift).toBe(0);
        expect(aL.lift).toBe(0);
        expect(aR.fingerOpen).toBe(0);
        expect(aL.fingerOpen).toBe(0);
      }
      // Beat 1 (±115°): pulling hand visibly lifted aft & fingers opened while pushing hand drives
      if (deg === 115) {
        expect(aL.lift).toBeGreaterThan(0.8);
        expect(aL.fingerOpen).toBeGreaterThan(0.8);
        expect(aL.handPosWheel.z).toBeLessThan(gripZRef - 0.05);
        expect(aR.lift).toBe(0);
      }
      if (deg === -115) {
        expect(aR.lift).toBeGreaterThan(0.8);
        expect(aR.fingerOpen).toBeGreaterThan(0.8);
        expect(aR.handPosWheel.z).toBeLessThan(gripZRef - 0.05);
        expect(aL.lift).toBe(0);
      }
      // 4° Dual-grip confirmation (132°–136°): BOTH hands planted cleanly on solid wheel rim/handle!
      if (Math.abs(deg) === 132 || Math.abs(deg) === 136) {
        expect(aR.lift).toBe(0);
        expect(aL.lift).toBe(0);
      }
      // Beat 2 (±160°): pushing hand visibly lifted aft & fingers opened while pulling hand drives
      if (deg === 160) {
        expect(aR.lift).toBeGreaterThan(0.75);
        expect(aR.fingerOpen).toBeGreaterThan(0.75);
        expect(aR.handPosWheel.z).toBeLessThan(gripZRef - 0.05);
        expect(aL.lift).toBe(0);
      }
      if (deg === -160) {
        expect(aL.lift).toBeGreaterThan(0.75);
        expect(aL.fingerOpen).toBeGreaterThan(0.75);
        expect(aL.handPosWheel.z).toBeLessThan(gripZRef - 0.05);
        expect(aR.lift).toBe(0);
      }
      // ±180° inverted butterfly parity: BOTH hands seated squarely on physical inverted handles (-gripY)!
      if (Math.abs(deg) === 180) {
        expect(aR.lift).toBe(0);
        expect(aL.lift).toBe(0);
        expect(aL.handPosWheel.y).toBeCloseTo(-gripYRef, 4);
        expect(aR.handPosWheel.y).toBeCloseTo(-gripYRef, 4);
      }

      for (const a of driverRig.arms) {
        a.skeleton.update();
        const uLen = a.shoulderPos.distanceTo(a.elbowPos);
        const fLen = a.elbowPos.distanceTo(a.wristPos);
        const dSW = a.shoulderPos.distanceTo(a.wristPos);
        const cosE = Math.max(-1, Math.min(1, (uLen * uLen + fLen * fLen - dSW * dSW) / (2 * uLen * fLen)));
        const elbowDeg = (Math.acos(cosE) * 180) / Math.PI;
        expect(elbowDeg).toBeGreaterThanOrEqual(110);
        expect(elbowDeg).toBeLessThanOrEqual(172);

        // Unclamped anatomical wrist angle (< 42 deg across full ±390° lock)
        const qw = Math.min(1, Math.abs(a.bWrist.quaternion.w));
        const wristDeg = (2 * Math.acos(qw) * 180) / Math.PI;
        expect(wristDeg).toBeLessThan(42);

        // 0.00 mm radiocarpal wrist-to-glove seam continuity
        a.bWrist.getWorldPosition(b4Pos);
        wSocket.set(a.s * (wRel.x - gripXRef), wRel.y - gripYRef, wRel.z - gripZRef).applyMatrix4(a.handPivot.matrixWorld);
        expect(b4Pos.distanceTo(wSocket)).toBeLessThan(0.002);

        const mesh = a.skinnedArm;
        const p = mesh.geometry.attributes.position;
        for (let i = 0; i < p.count; i++) {
          pt.fromBufferAttribute(p, i);
          mesh.applyBoneTransform(i, pt);
          pt.applyMatrix4(mesh.matrixWorld);
          const ax = Math.abs(pt.x);
          const wx = pt.z <= 0.32 ? 0.246 : 0.246 - (pt.z - 0.32) * 0.155;
          expect(ax).toBeLessThan(wx - 0.002);
          if (pt.z >= 0.305 && pt.z <= 0.555 && pt.y >= 0.295 && pt.y <= 0.380) {
            expect(ax).toBeLessThan(consoleMinX - 0.005);
          }
        }
      }
    }
    // Driver helmet/upper torso hide automatically in cockpit eye view; bucket seat, harness & legs remain visible!
    const helmet = named(car, "helmet");
    expect(helmet.parent.visible).toBe(false);
    expect(pelvis.parent.visible).toBe(true);
    expect(named(car, "cockpit seat").visible).toBe(true);

    // Strict forward sightline clearance: beveled autoclave carbon brow (z = 0.56..0.72) & marshal LED bar stay below cowl crest (y < 0.425)
    let browMaxY = -Infinity;
    for (let i = 0; i < trimPos.count; i++) {
      const tz = trimPos.getZ(i);
      if (tz > 0.56 && tz < 0.72 && Math.abs(trimPos.getX(i)) < 0.22) {
        browMaxY = Math.max(browMaxY, trimPos.getY(i));
      }
    }
    expect(browMaxY).toBeGreaterThan(0.38);
    expect(browMaxY).toBeLessThan(0.425);

    // Live 5-LED Marshal Bar: keyed shader + telemetry states + dirty-key upload gating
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

  it("runs a 220-node node-beam soft-body solver with point-localized impacts, plastic yield, beam fracture, aStrain, part detachment, wind flutter & pristine reset", () => {
    const car = player();
    const shell = new Crumple(car);

    // 5 × 4 × 11 = 220 anatomical JBeam nodes across all 10 zones + L/R mirror symmetry
    expect(shell.nodes).toHaveLength(220);
    const zoneCounts = {};
    for (const nd of shell.nodes) zoneCounts[nd.zone] = (zoneCounts[nd.zone] || 0) + 1;
    for (const z of [
      "survival_cell", "nose_cone", "front_wing_L", "front_wing_R",
      "sidepod_L", "sidepod_R", "rear_wing", "engine_cover", "diffuser", "floor",
    ]) {
      expect(zoneCounts[z], `zone ${z} should have nodes`).toBeGreaterThan(0);
    }
    expect(zoneCounts.front_wing_L).toBe(zoneCounts.front_wing_R);
    expect(zoneCounts.sidepod_L).toBe(zoneCounts.sidepod_R);

    // ~1,200 typed structural/shear/cross/attachment beams
    expect(shell.beams.length).toBeGreaterThanOrEqual(1150);
    const beamTypes = new Set(shell.beams.map((b) => b.type));
    for (const t of ["structural", "shear", "cross", "attachment"]) {
      expect(beamTypes.has(t), `missing beam type ${t}`).toBe(true);
    }

    // Point-localized high-speed front-left corner hit: crushes FL while leaving rear-right near zero
    shell.applyPointImpact({ x: 0.72, y: 0.0, z: 2.05 }, { x: -0.45, y: 0.05, z: -0.89 }, 44, 2);
    expect(shell.active).toBe(true);
    let steps = 0;
    while (shell.active && steps < 130) {
      shell.update(1 / 60);
      steps++;
    }
    expect(shell.active).toBe(false);
    expect(steps).toBeLessThan(120);

    const maxZoneDisp = (zone) =>
      Math.max(...shell.nodes.filter((n) => n.zone === zone).map((n) => n.pos.distanceTo(n.rest)));
    expect(maxZoneDisp("front_wing_L")).toBeGreaterThan(0.18);
    expect(maxZoneDisp("rear_wing")).toBeLessThan(0.015);
    expect(maxZoneDisp("survival_cell")).toBeLessThan(0.0401);

    // Plastic permanent set + beam fracture under extreme impact
    const yieldedBeams = shell.beams.filter((b) => Math.abs(b.rest - b.rest0) > 1e-4).length;
    expect(yieldedBeams).toBeGreaterThan(20);
    expect(shell.getBrokenBeamCount()).toBeGreaterThan(0);

    // Per-vertex aStrain attribute rises on crumpled front_wing_L while rear_wing stays near zero
    const flMesh = car.userData.detachableParts.front_wing_L.userData.bodyMeshes[0];
    const rwMesh = car.userData.detachableParts.rear_wing.userData.bodyMeshes[0];
    const peakStrain = (mesh) => {
      const a = mesh.geometry.attributes.aStrain.array;
      let p = 0;
      for (let i = 0; i < a.length; i++) if (a[i] > p) p = a[i];
      return p;
    };
    expect(peakStrain(flMesh)).toBeGreaterThan(0.25);
    expect(peakStrain(rwMesh)).toBeLessThan(0.03);

    // Detaching front_wing_L freezes its final deformed mesh on subsequent impacts while nose_cone still deforms
    shell.detachPart("front_wing_L");
    expect(shell.isPartDetached("front_wing_L")).toBe(true);
    const frozenFL = Float32Array.from(flMesh.geometry.attributes.position.array);
    const noseMesh = car.userData.detachableParts.nose_cone.userData.bodyMeshes[0];
    const noseBefore = Float32Array.from(noseMesh.geometry.attributes.position.array);

    shell.applyPointImpact({ x: 0.05, y: 0.02, z: 2.15 }, { x: 0, y: 0.05, z: -1 }, 36, 2);
    for (let k = 0; k < 6; k++) shell.update(1 / 60);
    expect(flMesh.geometry.attributes.position.array.every((v, i) => v === frozenFL[i])).toBe(true);
    expect(noseMesh.geometry.attributes.position.array.some((v, i) => v !== noseBefore[i])).toBe(true);

    // High-speed aerodynamic flutter on fractured nodes runs cleanly with finite positions
    shell.setSpeed(58);
    expect(shell.active).toBe(true);
    shell.update(1 / 60);
    for (const m of car.userData.bodyMeshes) {
      expect(m.geometry.attributes.position.array.every(Number.isFinite)).toBe(true);
    }

    // Decoupled strainWeight: side scrape on rigid survival-cell boundary stamps aStrain > 0 with ZERO vertex displacement
    shell.reset();
    shell.applyPointImpact({ x: 0.36, y: 0.25, z: 0.15 }, { x: -1, y: 0, z: 0 }, 16, 1); // STEEL Armco scrape
    for (let k = 0; k < 4; k++) shell.update(1 / 60);
    let survivalCellMaxDisp = 0;
    let survivalCellPeakStrain = 0;
    for (let mi = 0; mi < car.userData.bodyMeshes.length; mi++) {
      const m = car.userData.bodyMeshes[mi];
      const o = shell.orig[mi];
      const p = m.geometry.attributes.position.array;
      const st = m.geometry.attributes.aStrain.array;
      for (let vi = 0; vi < st.length; vi++) {
        const vx = o[vi * 3], vz = o[vi * 3 + 2];
        if (Math.abs(vx) < 0.345 && Math.abs(vz) < 1.0) {
          const d = Math.hypot(p[vi * 3] - vx, p[vi * 3 + 1] - o[vi * 3 + 1], p[vi * 3 + 2] - vz);
          if (d > survivalCellMaxDisp) survivalCellMaxDisp = d;
          if (st[vi] > survivalCellPeakStrain) survivalCellPeakStrain = st[vi];
        }
      }
    }
    expect(survivalCellMaxDisp).toBe(0);
    expect(survivalCellPeakStrain).toBeGreaterThan(0.08);

    // 7-entry COLLIDER_MATERIAL ABI: FOAM (5) causes minimal crush compared to STEEL (1)
    shell.reset();
    shell.applyPointImpact({ x: 0.70, y: 0.0, z: 2.05 }, { x: -0.4, y: 0, z: -0.9 }, 14, 5); // FOAM
    shell.update(1 / 60);
    const foamDisp = maxZoneDisp("front_wing_L");
    shell.reset();
    shell.applyPointImpact({ x: 0.70, y: 0.0, z: 2.05 }, { x: -0.4, y: 0, z: -0.9 }, 14, 1); // STEEL
    shell.update(1 / 60);
    const steelDisp = maxZoneDisp("front_wing_L");
    expect(steelDisp).toBeGreaterThan(foamDisp * 3);

    // Tightened irregular tear-edge scarring halo (TEAR_HALO_RADIUS = 0.11, rCore = 0.045 + spatial edgeJitter):
    // detaching nose_cone & sidepod_L stamps permanent aStrain >= 0.65 at cut seams while preserving clean bodywork beyond 0.11 m
    shell.reset();
    shell.detachPart("nose_cone");
    shell.detachPart("sidepod_L");
    let noseSeamPeak = 0;
    let sidepodSeamPeak = 0;
    let farBodyPeak = 0;
    let fringeClean = 0;
    let fringeScarred = 0;
    for (let mi = 0; mi < car.userData.bodyMeshes.length; mi++) {
      const m = car.userData.bodyMeshes[mi];
      if (m.userData.partName === "nose_cone" || m.userData.partName === "sidepod_L") continue;
      const o = shell.orig[mi];
      const st = m.geometry.attributes.aStrain.array;
      for (let vi = 0; vi < st.length; vi++) {
        const vx = o[vi * 3], vy = o[vi * 3 + 1], vz = o[vi * 3 + 2];
        if (Math.abs(vz - 1.50) < 0.04 && Math.abs(vx) < 0.25 && vy > -0.10 && vy < 0.25) {
          if (st[vi] > noseSeamPeak) noseSeamPeak = st[vi];
        }
        if (Math.abs(vx - 0.395) < 0.04 && vz > -0.8 && vz < 0.5 && vy > -0.05 && vy < 0.38) {
          if (st[vi] > sidepodSeamPeak) sidepodSeamPeak = st[vi];
        }
        // Check irregularity inside 5.5..10.5 cm torn-carbon fringe adjacent to sidepod_L seam
        const dSide = Math.abs(vx - 0.395);
        if (dSide > 0.055 && dSide < 0.105 && vz > -0.8 && vz < 0.5 && vy > -0.05 && vy < 0.38) {
          if (st[vi] > 0.001) fringeScarred++;
          else fringeClean++;
        }
        // Strictly outside 0.1105 m of both cut seams (where old 0.20 m halo used to bleed!) -> exact 0 strain
        const dNose = Math.hypot(
          vx < -0.30 ? -0.30 - vx : vx > 0.30 ? vx - 0.30 : 0,
          vy < -0.15 ? -0.15 - vy : vy > 0.30 ? vy - 0.30 : 0,
          Math.abs(vz - 1.50),
        );
        const dSp = Math.hypot(
          Math.abs(vx - 0.395),
          vy < -0.12 ? -0.12 - vy : vy > 0.43 ? vy - 0.43 : 0,
          vz < -1.20 ? -1.20 - vz : vz > 0.72 ? vz - 0.72 : 0,
        );
        if (dNose > 0.1105 && dSp > 0.1105 && st[vi] > farBodyPeak) farBodyPeak = st[vi];
      }
    }
    expect(noseSeamPeak).toBeGreaterThanOrEqual(0.65);
    expect(sidepodSeamPeak).toBeGreaterThanOrEqual(0.65);
    expect(farBodyPeak).toBe(0);
    expect(fringeScarred).toBeGreaterThan(0);
    expect(fringeClean).toBeGreaterThan(0);

    // Full pristine reset restores every node, beam, detached flag, tear halo, aStrain & vertex position bit-for-bit
    shell.reset();
    expect(shell.active).toBe(false);
    expect(shell.getBrokenBeamCount()).toBe(0);
    expect(shell.isPartDetached("front_wing_L")).toBe(false);
    expect(shell.isPartDetached("nose_cone")).toBe(false);
    expect(shell.isPartDetached("sidepod_L")).toBe(false);
    expect(shell.beams.every((b) => !b.broken && b.rest === b.rest0 && b.plasticStrain === 0)).toBe(true);
    for (const [i, mesh] of car.userData.bodyMeshes.entries()) {
      expect(mesh.geometry.attributes.position.array.every((v, j) => v === shell.orig[i][j])).toBe(true);
      expect(mesh.geometry.attributes.aStrain.array.every((v) => v === 0)).toBe(true);
    }
  });

  it("partitions 10 detachable motorsport assemblies with plane-clipped seams, internal chassis reveals, deterministic damage shaders, windscreen cracks, mirror break & anchored snapped suspension", () => {
    // Direct unit test of Sutherland-Hodgman clipGeometryByPlane across position, normal, uv, aMirrorUv & aStrain
    const testGeo = new BufferGeometry();
    testGeo.setAttribute("position", new Float32BufferAttribute([0, 0, 1, 0, 0, 2, 1, 0, 1], 3));
    testGeo.setAttribute("normal", new Float32BufferAttribute([0, 1, 0, 0, 0.6, 0.8, 0, 1, 0], 3));
    testGeo.setAttribute("uv", new Float32BufferAttribute([0, 0, 0, 1, 1, 0], 2));
    testGeo.setAttribute("aMirrorUv", new Float32BufferAttribute([0, 0, 0, 1, 1, 0], 2));
    testGeo.setAttribute("aStrain", new Float32BufferAttribute([0, 1, 0], 1));
    testGeo.setIndex([0, 1, 2]);
    const hiHalf = clipGeometryByPlane(testGeo, 2, 1.5, true);
    const loHalf = clipGeometryByPlane(testGeo, 2, 1.5, false);
    expect(hiHalf).toBeTruthy();
    expect(loHalf).toBeTruthy();
    const triArea = (g) => {
      const p = g.attributes.position.array;
      const idx = g.index ? g.index.array : null;
      const nTri = (idx ? idx.length : p.length / 3) / 3;
      let area = 0;
      for (let t = 0; t < nTri; t++) {
        const i0 = (idx ? idx[t * 3] : t * 3) * 3;
        const i1 = (idx ? idx[t * 3 + 1] : t * 3 + 1) * 3;
        const i2 = (idx ? idx[t * 3 + 2] : t * 3 + 2) * 3;
        const ax = p[i1] - p[i0], ay = p[i1 + 1] - p[i0 + 1], az = p[i1 + 2] - p[i0 + 2];
        const bx = p[i2] - p[i0], by = p[i2 + 1] - p[i0 + 1], bz = p[i2 + 2] - p[i0 + 2];
        area += 0.5 * Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx);
      }
      return area;
    };
    expect(triArea(hiHalf) + triArea(loHalf)).toBeCloseTo(triArea(testGeo), 6);
    for (const half of [hiHalf, loHalf]) {
      const nrm = half.attributes.normal.array;
      for (let i = 0; i < nrm.length; i += 3) {
        expect(Math.hypot(nrm[i], nrm[i + 1], nrm[i + 2])).toBeCloseTo(1, 5);
      }
      expect(half.attributes.uv).toBeTruthy();
      expect(half.attributes.aMirrorUv).toBeTruthy();
      expect(half.attributes.aStrain).toBeTruthy();
    }
    for (let i = 0; i < hiHalf.attributes.position.count; i++) {
      expect(hiHalf.attributes.position.getZ(i)).toBeGreaterThanOrEqual(1.5 - 1e-5);
    }
    for (let i = 0; i < loHalf.attributes.position.count; i++) {
      expect(loHalf.attributes.position.getZ(i)).toBeLessThanOrEqual(1.5 + 1e-5);
    }

    const car = player();
    const pristineRef = buildCar(0xed3b31, 1, false, false);
    const ghost = buildCar(0xbfd9ff, 0.35, true);

    // All 10 detachable assemblies exist ONLY on deformable player car
    const expectedParts = [
      "front_wing_L", "front_wing_R", "nose_cone", "rear_wing",
      "sidepod_L", "sidepod_R", "mirror_L", "mirror_R",
      "engine_cover", "diffuser",
    ];
    const parts = car.userData.detachableParts;
    expect(parts).toBeTruthy();
    expect(ghost.userData.detachableParts).toBeUndefined();
    expect(Object.keys(parts).sort()).toEqual([...expectedParts].sort());

    for (const pname of expectedParts) {
      const pg = parts[pname];
      expect(pg.userData.partName).toBe(pname);
      expect(pg.userData.pivot.toArray().every(Number.isFinite)).toBe(true);
      expect(pg.userData.bodyMeshes.length).toBeGreaterThan(0);
      for (const bm of pg.userData.bodyMeshes) {
        expect(bm.userData.partName).toBe(pname);
        expect(car.userData.bodyMeshes.includes(bm)).toBe(true);
      }
    }
    // Active DRS flap travels cleanly inside rear_wing detachable group
    expect(car.userData.drsFlap.parent).toBe(parts.rear_wing);

    // Exact 100% exterior surface area conservation vs non-deformable reference (zero gaps / zero lost area)
    const internalReveals = named(car, "internal reveals");
    expect(internalReveals).toBeTruthy();
    expect(named(ghost, "internal reveals")).toBeUndefined();
    expect(named(pristineRef, "internal reveals")).toBeUndefined();
    for (const revName of [
      "internal monocoque",
      "internal carbon structure",
      "internal radiators",
      "internal mechanicals",
      "internal exhaust",
      "internal coolant",
    ]) {
      const rm = named(car, revName);
      expect(rm?.isMesh, `missing ${revName}`).toBe(true);
      expect(rm.geometry.attributes.position.count).toBeGreaterThan(0);
      expect(rm.geometry.attributes.position.array.every(Number.isFinite)).toBe(true);
    }

    const sumArea = (root, excludeObj = null) => {
      let total = 0;
      root.traverse((obj) => {
        if (excludeObj && (obj === excludeObj || obj.parent === excludeObj)) return;
        if (obj.isMesh && !obj.isInstancedMesh) total += triArea(obj.geometry);
      });
      return total;
    };
    const carExtArea = sumArea(car, internalReveals);
    const refArea = sumArea(pristineRef);
    expect(Math.abs(carExtArea - refArea) / refArea).toBeLessThan(1e-4);

    // Plane-clipped seam integrity: ZERO triangles straddling the nose (z=1.50) or sidepod (|x|=0.395) cut planes!
    const EPS = 1e-4;
    let noseStraddle = 0;
    let sidepodStraddle = 0;
    for (const bm of car.userData.bodyMeshes) {
      if (bm.name === "AR-01 / halo post") continue;
      const floor = !Array.isArray(bm.material) && /_satin/.test(bm.material.customProgramCacheKey?.() ?? ""); // stays under the car in one piece
      const g = bm.geometry;
      const p = g.attributes.position.array;
      const idx = g.index ? g.index.array : null;
      const nTri = Math.floor((idx ? idx.length : p.length / 3) / 3);
      for (let t = 0; t < nTri; t++) {
        const i0 = (idx ? idx[t * 3] : t * 3) * 3;
        const i1 = (idx ? idx[t * 3 + 1] : t * 3 + 1) * 3;
        const i2 = (idx ? idx[t * 3 + 2] : t * 3 + 2) * 3;
        const minZ = Math.min(p[i0 + 2], p[i1 + 2], p[i2 + 2]);
        const maxZ = Math.max(p[i0 + 2], p[i1 + 2], p[i2 + 2]);
        if (minZ < 1.50 - EPS && maxZ > 1.50 + EPS) noseStraddle++;
        const minX = Math.min(p[i0], p[i1], p[i2]);
        const maxX = Math.max(p[i0], p[i1], p[i2]);
        const minY = Math.min(p[i0 + 1], p[i1 + 1], p[i2 + 1]);
        const maxY = Math.max(p[i0 + 1], p[i1 + 1], p[i2 + 1]);
        if (!floor && minZ > -1.20 + EPS && maxZ < 0.72 - EPS && minY > -0.12 + EPS && maxY < 0.43 - EPS) {
          if (minX < 0.395 - EPS && maxX > 0.395 + EPS) sidepodStraddle++;
          if (minX < -0.395 - EPS && maxX > -0.395 + EPS) sidepodStraddle++;
        }
      }
    }
    expect(noseStraddle).toBe(0);
    expect(sidepodStraddle).toBe(0);

    // Deterministic _dmg_v2_pnt vs _dmg_v2_raw cache keys, zero primer on bare carbon,
    // fwidth anti-aliased weave, domain-warped irregular scrapes & pristine aStrain=0 on every damage-enabled material
    const dmgMats = new Set();
    const initialMatVersions = new Map();
    car.traverse((obj) => {
      if (!obj.isMesh) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (!m) continue;
        initialMatVersions.set(m, m.version);
        if (m.userData?.hasBodyDamageShader) {
          dmgMats.add(m);
          expect(obj.geometry.attributes.aStrain).toBeTruthy();
          expect(obj.geometry.attributes.aStrain.array.every((v) => v === 0)).toBe(true);
        }
      }
    });
    expect(dmgMats.size).toBeGreaterThanOrEqual(5);
    const paintSolidMat = named(car, "scarlet").material;
    const carbonGlossMat = named(car, "carbon").material;
    const carbonSatinMat = named(car, "wishbones").material;
    expect(paintSolidMat.userData.damageIsPainted).toBe(true);
    expect(paintSolidMat.customProgramCacheKey().endsWith("_dmg_v2_pnt")).toBe(true);
    expect(carbonGlossMat.userData.damageIsPainted).toBe(false);
    expect(carbonGlossMat.customProgramCacheKey().endsWith("_dmg_v2_raw")).toBe(true);
    expect(carbonSatinMat.userData.damageIsPainted).toBe(false);
    expect(carbonSatinMat.customProgramCacheKey().endsWith("_dmg_v2_raw")).toBe(true);

    let paintedCount = 0;
    let rawCarbonCount = 0;
    const seenKeys = new Set();
    for (const m of dmgMats) {
      const key = m.customProgramCacheKey();
      const isPnt = Boolean(m.userData.damageIsPainted);
      const expectedSuffix = isPnt ? "_dmg_v2_pnt" : "_dmg_v2_raw";
      expect(key.endsWith(expectedSuffix), `expected ${expectedSuffix} suffix on ${key}`).toBe(true);
      seenKeys.add(key);
      if (isPnt) paintedCount++;
      else rawCarbonCount++;

      const lib = m.isMeshPhysicalMaterial ? ShaderLib.physical : ShaderLib.standard;
      const sh = { uniforms: {}, vertexShader: lib.vertexShader, fragmentShader: lib.fragmentShader };
      m.onBeforeCompile(sh);
      expect(sh.vertexShader).toContain("attribute float aStrain;");
      expect(sh.fragmentShader).toContain("if (vStrain > 0.001)");
      expect(sh.fragmentShader).toContain("fwidth(vDmgPos)");
      expect(sh.fragmentShader).toContain("dmgWeaveAA");
      expect(sh.fragmentShader).toContain("float warp = apexDmgNoise(vDmgPos.zy * 5.0)");
      expect(sh.fragmentShader).toContain("smoothstep(0.56, 0.82, dmgGrain)");
      expect(sh.fragmentShader).toContain("roughnessFactor = mix(roughnessFactor, 0.88");
      expect(sh.fragmentShader).toContain("material.clearcoat *=");

      if (isPnt) {
        expect(sh.fragmentShader).toContain("smoothstep(0.012, 0.45, vStrain)");
        expect(sh.fragmentShader).toContain("smoothstep(0.32, 0.43, dmgField)");
        expect(sh.fragmentShader).toContain("dmgPrimerRing");
        expect(sh.fragmentShader).toContain("dmgMetalScrape");
        // On automotive paint, aerospace panel seams + tightened top-deck Dzus rings inject cleanly, and damage pass runs AFTER undercut AO!
        if (sh.fragmentShader.includes("apexUndercutAO")) {
          expect(sh.fragmentShader).toContain("apexPanelSeam");
          expect(sh.fragmentShader).toContain("apexDzusRing");
          expect(sh.fragmentShader).toContain("smoothstep(0.62, 0.85, apexObjN.y)");
          expect(sh.fragmentShader).toContain("axPos - 0.115");
          expect(sh.fragmentShader).toContain("smoothstep(0.0044, 0.0056, r)"); // heads of 11 to 12 mm
          // Gaps and fasteners bend the light in the colour coat and in the lacquer above it
          expect(sh.fragmentShader).toContain("normal = normalize(normal + apexReliefV");
          expect(sh.fragmentShader).toContain("clearcoatNormal = normalize(clearcoatNormal + apexReliefV");
          expect(sh.fragmentShader).toContain("vec3(0.24, 0.27, 0.32)");
          expect(sh.fragmentShader.indexOf("dmgPrimerRing")).toBeGreaterThan(sh.fragmentShader.indexOf("apexUndercutAO"));
        }
      } else {
        // Bare carbon (Venturi floor / wings / obsidian): ZERO chalky epoxy primer or bright grey metal-scrape blotches!
        expect(sh.fragmentShader).not.toContain("dmgPrimer");
        expect(sh.fragmentShader).not.toContain("dmgMetalScrape");
        expect(sh.fragmentShader).toContain("dmgResinScuff");
        expect(sh.fragmentShader).toContain("vec3(0.011, 0.013, 0.017)");
      }
    }
    expect(paintedCount).toBeGreaterThanOrEqual(4);
    expect(rawCarbonCount).toBeGreaterThanOrEqual(3);
    // One program per look. The suspension links wear a copy of their carbon, so that plain and
    // instanced meshes never share a material: that made the renderer look programs up twice a frame.
    const kinds = new Map();
    car.traverse((obj) => {
      if (!obj.isMesh) return;
      for (const m of [obj.material].flat()) {
        const k = obj.isInstancedMesh ? "instanced" : "plain";
        expect(kinds.get(m) ?? k, `${obj.name} shares its material with the other kind`).toBe(k);
        kinds.set(m, k);
      }
    });
    const copies = [...dmgMats].filter((m) => kinds.get(m) === "instanced");
    expect(copies.length).toBe(2);
    expect(seenKeys.size).toBe(dmgMats.size - copies.length);

    // Windscreen crack overlay: pristine hidden -> progressive 0..0.85 opacity -> reset hidden
    const crackOverlay = named(car, "windscreen cracks");
    expect(crackOverlay?.isMesh).toBe(true);
    expect(crackOverlay.visible).toBe(false);
    expect(crackOverlay.material.opacity).toBe(0);
    car.userData.setWindscreenCrack(0.6);
    expect(crackOverlay.visible).toBe(true);
    expect(crackOverlay.material.opacity).toBeCloseTo(0.69, 3);
    car.userData.setWindscreenCrack(1.0);
    expect(crackOverlay.material.opacity).toBeCloseTo(0.95, 3);
    car.userData.setWindscreenCrack(0);
    expect(crackOverlay.visible).toBe(false);
    expect(crackOverlay.material.opacity).toBe(0);

    // Mirror break hides/restores individual mirror lenses cleanly
    const leftMirror = named(car, "left mirror");
    const rightMirror = named(car, "right mirror");
    expect(leftMirror.visible).toBe(true);
    expect(rightMirror.visible).toBe(true);
    car.userData.setMirrorBroken("left", true);
    expect(leftMirror.visible).toBe(false);
    expect(rightMirror.visible).toBe(true);
    car.userData.setMirrorBroken("left", false);
    expect(leftMirror.visible).toBe(true);

    // Bent & snapped suspension wishbones/pushrods + anchored metallic hub stub above ground
    const joints = named(car, "wishbones");
    const rods = named(car, "pushrods");
    const stubFR = named(car, "broken stub FR");
    const stubFL = named(car, "broken stub FL");
    expect(stubFR?.isMesh).toBe(true);
    expect(stubFR.visible).toBe(false);

    const wheels = [
      new Vector3(-0.84, 0.02, 1.30),
      new Vector3(0.84, 0.02, 1.30),
      new Vector3(-0.84, 0.03, -1.30),
      new Vector3(0.84, 0.03, -1.30),
    ];
    const mIntact = new Matrix4();
    const mDamaged = new Matrix4();
    const getLinkLen = (batch, idx) => {
      batch.getMatrixAt(idx, mDamaged);
      const a = new Vector3(0, 0, -0.5).applyMatrix4(mDamaged);
      const b = new Vector3(0, 0, 0.5).applyMatrix4(mDamaged);
      return a.distanceTo(b);
    };
    const getLinkOuter = (batch, idx) => {
      batch.getMatrixAt(idx, mDamaged);
      return new Vector3(0, 0, 0.5).applyMatrix4(mDamaged);
    };

    car.userData.updateSuspension(wheels);
    const intactLenFR = getLinkLen(joints, 0);
    const intactRodFR = getLinkLen(rods, 0);
    joints.getMatrixAt(4, mIntact);
    const intactEndFL = new Vector3(0, 0, 0.5).applyMatrix4(mIntact);

    // Bend FL (damage 0.85) & snap FR (detached = true)
    car.userData.updateSuspension(wheels, {
      wheelDamage: [1.0, 0.85, 0, 0],
      wheelDetached: [true, false, false, false],
    });
    const snappedLenFR = getLinkLen(joints, 0);
    const snappedRodFR = getLinkLen(rods, 0);
    expect(snappedLenFR).toBeLessThan(intactLenFR * 0.65);
    expect(snappedRodFR).toBeLessThan(intactRodFR * 0.68);
    expect(stubFR.visible).toBe(true);
    expect(stubFL.visible).toBe(false);

    // Snapped FR outer tips clamp cleanly above ground (y >= -0.14) and lower arms + pushrod anchor directly into stubFR
    expect(stubFR.position.y).toBeGreaterThanOrEqual(-0.14);
    for (let arm = 0; arm < 4; arm++) {
      expect(getLinkOuter(joints, arm).y).toBeGreaterThanOrEqual(-0.14);
    }
    expect(getLinkOuter(rods, 0).y).toBeGreaterThanOrEqual(-0.14);
    expect(getLinkOuter(joints, 2).distanceTo(stubFR.position)).toBeLessThan(0.02);
    expect(getLinkOuter(joints, 3).distanceTo(stubFR.position)).toBeLessThan(0.02);
    expect(getLinkOuter(rods, 0).distanceTo(stubFR.position)).toBeLessThan(0.04);

    joints.getMatrixAt(4, mDamaged);
    const bentEndFL = new Vector3(0, 0, 0.5).applyMatrix4(mDamaged);
    expect(bentEndFL.distanceTo(intactEndFL)).toBeGreaterThan(0.03);

    // Restore pristine suspension
    car.userData.updateSuspension(wheels);
    expect(stubFR.visible).toBe(false);
    expect(getLinkLen(joints, 0)).toBeCloseTo(intactLenFR, 5);

    // setWheelDetached(0..3, true/false): the hub with its drum and duct goes and comes back
    const hub = (slot) => named(car, "brake duct " + slot).parent;
    car.userData.setWheelDetached(2, true);
    expect(hub("RR").visible).toBe(false);
    expect(hub("RL").visible).toBe(true);
    car.userData.setWheelDetached(3, true);
    expect(hub("RL").visible).toBe(false);
    for (let slot = 0; slot < 4; slot++) car.userData.setWheelDetached(slot, false);
    for (const slot of ["FR", "FL", "RR", "RL"]) expect(hub(slot).visible).toBe(true);

    // Detached 3D wheel clone helper builds a complete rolling wheel + torn axle stub
    const detachedFL = car.userData.buildDetachedWheelClone(1);
    expect(detachedFL.userData.isDetachedWheel).toBe(true);
    expect(named(detachedFL, "carcass")?.isMesh).toBe(true);
    expect(named(detachedFL, "detached axle stub")?.isMesh).toBe(true);

    // Zero material.needsUpdate mutations across all damage, crack, mirror, wheel detach & suspension updates!
    for (const [m, prevVer] of initialMatVersions.entries()) {
      expect(m.version, `unexpected material.needsUpdate on ${m.customProgramCacheKey?.()}`).toBe(prevVer);
    }
  });

  it("grounds internal brushed-aluminum radiator bay to floor (min.y <= -0.095) with compact AN couplers and ZERO bleed-through on pristine ar01_body.glb and procedural fallback", async () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const glbPath = path.resolve(here, "../public/models/ar01_body.glb");
    const buf = fs.readFileSync(glbPath);
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    const ar01Body = await new Promise((resolve, reject) => new GLTFLoader().parse(ab, "", resolve, reject));

    const glbCar = buildCar(0xed3b31, 1, false, true, { ar01Body });
    const procCar = buildCar(0xed3b31, 1, false, true);

    const wallSurfaceX = (z, y) => {
      const xBase = z <= 0.32 ? 0.246 : 0.246 - (z - 0.32) * 0.155;
      const ty = Math.max(0, Math.min(1, (y - 0.198) / (0.386 - 0.198)));
      const flare = ty > 0.68 ? Math.pow((ty - 0.68) / 0.32, 1.8) * 0.012 : 0;
      return xBase + flare;
    };

    const buildTriGrid = (meshes) => {
      const tris = [];
      const v0 = new Vector3(), v1 = new Vector3(), v2 = new Vector3();
      const minZ = -2.4, maxZ = 2.6, buckets = 200, wide = (maxZ - minZ) / buckets;
      const grid = Array.from({ length: buckets }, () => []);
      const zToB = (z) => Math.max(0, Math.min(buckets - 1, Math.floor(((z - minZ) / (maxZ - minZ)) * buckets)));
      for (const m of meshes) {
        const g = m.geometry;
        const p = g.attributes.position;
        const idx = g.index ? g.index.array : null;
        const nTri = Math.floor((idx ? idx.length : p.count) / 3);
        for (let t = 0; t < nTri; t++) {
          const i0 = idx ? idx[t * 3] : t * 3;
          const i1 = idx ? idx[t * 3 + 1] : t * 3 + 1;
          const i2 = idx ? idx[t * 3 + 2] : t * 3 + 2;
          v0.fromBufferAttribute(p, i0).applyMatrix4(m.matrixWorld);
          v1.fromBufferAttribute(p, i1).applyMatrix4(m.matrixWorld);
          v2.fromBufferAttribute(p, i2).applyMatrix4(m.matrixWorld);
          const tri = {
            ax: v0.x, ay: v0.y, az: v0.z,
            e1x: v1.x - v0.x, e1y: v1.y - v0.y, e1z: v1.z - v0.z,
            e2x: v2.x - v0.x, e2y: v2.y - v0.y, e2z: v2.z - v0.z,
            minZ: Math.min(v0.z, v1.z, v2.z), maxZ: Math.max(v0.z, v1.z, v2.z),
            minX: Math.min(v0.x, v1.x, v2.x) - 1e-4, maxX: Math.max(v0.x, v1.x, v2.x) + 1e-4,
            minY: Math.min(v0.y, v1.y, v2.y) - 1e-4, maxY: Math.max(v0.y, v1.y, v2.y) + 1e-4,
          };
          const tid = tris.length;
          tris.push(tri);
          const b0 = zToB(tri.minZ), b1 = zToB(tri.maxZ);
          for (let b = b0; b <= b1; b++) grid[b].push(tid);
        }
      }
      const hasHit = (ox, oy, oz, dx, dy, dz, maxT) => {
        const endZ = oz + dz * Math.min(maxT, 6.0);
        const b0 = zToB(Math.min(oz, endZ));
        const b1 = zToB(Math.max(oz, endZ));
        for (let b = b0; b <= b1; b++) {
          const list = grid[b];
          // Stretch of the ray inside this slice: triangles beside it need no closer look
          let near = 0, far = maxT;
          if (Math.abs(dz) > 1e-9 && b > 0 && b < buckets - 1) {
            const p = (minZ + b * wide - oz) / dz, q = (minZ + (b + 1) * wide - oz) / dz;
            near = Math.max(0, Math.min(p, q));
            far = Math.min(maxT, Math.max(p, q));
          }
          const xa = ox + dx * near, xb = ox + dx * far, ya = oy + dy * near, yb = oy + dy * far;
          const x0 = Math.min(xa, xb), x1 = Math.max(xa, xb), y0 = Math.min(ya, yb), y1 = Math.max(ya, yb);
          for (let k = 0; k < list.length; k++) {
            const tr = tris[list[k]];
            if (tr.maxX < x0 || tr.minX > x1 || tr.maxY < y0 || tr.minY > y1) continue;
            const px = dy * tr.e2z - dz * tr.e2y;
            const py = dz * tr.e2x - dx * tr.e2z;
            const pz = dx * tr.e2y - dy * tr.e2x;
            const det = tr.e1x * px + tr.e1y * py + tr.e1z * pz;
            if (det > -1e-9 && det < 1e-9) continue;
            const invDet = 1 / det;
            const tx = ox - tr.ax, ty = oy - tr.ay, tz = oz - tr.az;
            const u = (tx * px + ty * py + tz * pz) * invDet;
            if (u < -1e-6 || u > 1 + 1e-6) continue;
            const qx = ty * tr.e1z - tz * tr.e1y;
            const qy = tz * tr.e1x - tx * tr.e1z;
            const qz = tx * tr.e1y - ty * tr.e1x;
            const v = (dx * qx + dy * qy + dz * qz) * invDet;
            if (v < -1e-6 || u + v > 1 + 1e-6) continue;
            const t = (tr.e2x * qx + tr.e2y * qy + tr.e2z * qz) * invDet;
            if (t > 1e-5 && t < maxT) return true;
          }
        }
        return false;
      };
      return { hasHit };
    };

    const extCameras = [];
    for (const s of [-1, 1]) {
      extCameras.push(
        [s * 2.8, 0.15, -0.15],
        [s * 2.5, -0.02, -0.15],
        [s * 2.4, 0.85, -0.15],
        [s * 2.4, 0.45, 1.40],
        [s * 2.4, 0.45, -1.60],
        [s * 2.2, 0.08, -0.80],
        [s * 2.2, 0.08, 0.65],
        [s * 1.4, 2.20, -0.20],
      );
    }
    extCameras.push([0, 0.55, 3.6], [0, 0.55, -3.6]);

    // Also the teams whose bodies differ most from the shared one: nothing inside may show through any of them.
    const teamCars = ["marlin", "kurokawa", "nocturne"].map((id) => [`body of ${id}`, buildCar(id, 1, false, true, { ar01Body })]);
    for (const [label, car] of [["ar01_body.glb", glbCar], ["procedural", procCar], ...teamCars]) {
      car.updateMatrixWorld(true);
      const internal = named(car, "internal reveals");
      const intRad = named(car, "internal radiators");
      const intCarbon = named(car, "internal carbon structure");
      const intCoolant = named(car, "internal coolant");
      expect(intRad.material.metalness).toBeCloseTo(0.78, 3);
      expect(intRad.material.roughness).toBeCloseTo(0.34, 3);

      // Grounded lower carbon floor-to-radiator cradle brackets extend cleanly to y <= -0.095
      intCarbon.geometry.computeBoundingBox();
      expect(intCarbon.geometry.boundingBox.min.y, `${label} cradle min.y`).toBeLessThanOrEqual(-0.095);

      // No full-length glossy red macaroni coolant pipes in the mid-sidepod span (z in [-0.60, -0.36], |x| > 0.30)
      const cPos = intCoolant.geometry.attributes.position;
      let midSidepodRedVerts = 0;
      for (let i = 0; i < cPos.count; i++) {
        const cx = Math.abs(cPos.getX(i));
        const cz = cPos.getZ(i);
        if (cx > 0.30 && cz < -0.38 && cz > -0.60) midSidepodRedVerts++;
      }
      expect(midSidepodRedVerts, `${label} unexpected red hose span`).toBe(0);

      // 3D raycast containment & cockpit inner-wall overlap verification across every unique internal vertex
      // The inner skin of the tub hides what lies under the cockpit floor (cockpit-interior.js)
      const grid = buildTriGrid([...car.userData.bodyMeshes, named(car, "tub skin")]);
      const seenVerts = new Set();
      const pt = new Vector3();
      let axisBleed = 0;
      let cockpitOverlap = 0;
      let unoccludedCam = 0;

      for (const child of internal.children) {
        if (!child.isMesh) continue;
        const pos = child.geometry.attributes.position;
        for (let i = 0; i < pos.count; i++) {
          pt.fromBufferAttribute(pos, i).applyMatrix4(child.matrixWorld);
          const key = `${Math.round(pt.x * 2000)},${Math.round(pt.y * 2000)},${Math.round(pt.z * 2000)}`;
          if (seenVerts.has(key)) continue;
          seenVerts.add(key);
          const { x, y, z } = pt;
          if (Math.abs(x) > 0.22) {
            const s = x >= 0 ? 1 : -1;
            if (!grid.hasHit(x, y, z, s, 0, 0, 4.0)
              || (Math.abs(x) > 0.34 && !grid.hasHit(x, y, z, 0, 1, 0, 4.0))
              || !grid.hasHit(x, y, z, 0, -1, 0, 4.0)) {
              axisBleed++;
            }
          }
          if (z > -0.25 && z < 0.72 && y > 0.16 && y < 0.44) {
            if (Math.abs(x) < wallSurfaceX(z, y) - 0.002) cockpitOverlap++;
          }
          for (let ci = 0; ci < extCameras.length; ci++) {
            const [cx, cy, cz] = extCameras[ci];
            if (cx !== 0 && x !== 0 && Math.sign(cx) !== Math.sign(x)) continue;
            const dx = x - cx, dy = y - cy, dz = z - cz;
            const dist = Math.hypot(dx, dy, dz);
            if (!grid.hasHit(cx, cy, cz, dx / dist, dy / dist, dz / dist, dist - 0.004)) {
              unoccludedCam++;
              break;
            }
          }
        }
      }
      expect(axisBleed, `${label} axis bleed`).toBe(0);
      expect(cockpitOverlap, `${label} cockpit inner-wall overlap`).toBe(0);
      expect(unoccludedCam, `${label} unoccluded exterior-camera vertices`).toBe(0);
    }

    // Verify zero protruding Cockpit_Carbon_Rim forward horns & deeply recessed slanted radiator core on ar01_body.glb
    let glbRimHorns = 0;
    let glbRadMaxZ = -Infinity;
    let hasObsUndercut = false;
    let hasExhaustPatina = false;
    for (const bm of glbCar.userData.bodyMeshes) {
      const mats = Array.isArray(bm.material) ? bm.material : [bm.material];
      const groups = bm.geometry.groups?.length
        ? bm.geometry.groups
        : [{ start: 0, count: bm.geometry.index ? bm.geometry.index.count : bm.geometry.attributes.position.count, materialIndex: 0 }];
      const p = bm.geometry.attributes.position;
      const gIdx = bm.geometry.index ? bm.geometry.index.array : null;
      for (const grp of groups) {
        const mt = mats[grp.materialIndex];
        const key = mt?.customProgramCacheKey?.() || "";
        if (key.includes("_obsidian")) {
          const sh = { uniforms: {}, vertexShader: ShaderLib.physical.vertexShader, fragmentShader: ShaderLib.physical.fragmentShader };
          mt.onBeforeCompile(sh);
          if (sh.fragmentShader.includes("obsUndercut")) hasObsUndercut = true;
        }
        if (key === "apex_exhaust_ti_patina_2026") hasExhaustPatina = true;
        for (let k = grp.start; k < grp.start + grp.count; k++) {
          const vi = gIdx ? gIdx[k] : k;
          const x = p.getX(vi), y = p.getY(vi), z = p.getZ(vi);
          if (!bm.userData.whole && key.includes("_gloss") && Math.abs(x) > 0.18 && Math.abs(x) < 0.36 && y > 0.41 && y < 0.46 && z > 0.45 && z < 0.86) glbRimHorns++;
          if (key === "apex_radiator_louver_2026" && z > 0) glbRadMaxZ = Math.max(glbRadMaxZ, z);
        }
      }
    }
    expect(glbRimHorns).toBe(0);
    expect(glbRadMaxZ).toBeLessThanOrEqual(0.53);
    expect(hasObsUndercut).toBe(true);
    expect(hasExhaustPatina).toBe(true);

    // Verify bare-carbon floor/obsidian materials on ar01_body.glb carry _dmg_v2_raw with zero dmgPrimer
    const glbDmgMats = new Set();
    glbCar.traverse((obj) => {
      if (!obj.isMesh) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) if (m?.userData?.hasBodyDamageShader) glbDmgMats.add(m);
    });
    const rawMats = [...glbDmgMats].filter((m) => m.userData.damageIsPainted === false);
    const pntMats = [...glbDmgMats].filter((m) => m.userData.damageIsPainted === true);
    expect(rawMats.length).toBeGreaterThanOrEqual(3); // obsidianMat, carbonGloss, carbonSatin
    expect(pntMats.length).toBeGreaterThanOrEqual(3); // paintSolid, accentMat, cyanAccentMat
    for (const m of rawMats) {
      expect(m.customProgramCacheKey().endsWith("_dmg_v2_raw")).toBe(true);
      const lib = m.isMeshPhysicalMaterial ? ShaderLib.physical : ShaderLib.standard;
      const sh = { uniforms: {}, vertexShader: lib.vertexShader, fragmentShader: lib.fragmentShader };
      m.onBeforeCompile(sh);
      expect(sh.fragmentShader).not.toContain("dmgPrimer");
    }
  });

  it("delivers live animated pedals, dark streaky tire grime, delayed sidewall shutter blur, center-lock clips, 6-piston calipers, moving tie-rods, tire squat/puncture wobble & speed^2 wing flex", () => {
    const car = player();

    // 1. Live animated CNC billet brake & throttle footwell pedals + splined column + front Halo titanium collar
    const brakePedal = named(car, "brake pedal");
    const throttlePedal = named(car, "throttle pedal");
    const splinedCol = named(car, "splined column");
    const frontHaloCollar = named(car, "halo front collar");
    expect(brakePedal).toBeTruthy();
    expect(throttlePedal).toBeTruthy();
    expect(splinedCol?.isMesh).toBe(true);
    expect(frontHaloCollar?.isMesh).toBe(true);
    expect(frontHaloCollar.parent).toBe(named(car, "halo post"));

    car.userData.updateTelemetry({ brake: 0, throttle: 0 });
    // A pedal leans with the foot that rests on it and goes forward with it: the brake a little, the throttle far
    const leftBoot = named(car, "driver boot left"), rightBoot = named(car, "driver boot right");
    const rest = [brakePedal.rotation.x, throttlePedal.rotation.x];
    expect(rest[0]).toBeCloseTo(FOOT.brakeRest, 4);
    expect(rest[1]).toBeCloseTo(FOOT.throttleRest, 4);
    car.userData.updateTelemetry({ brake: 1, throttle: 0.75 });
    expect(brakePedal.rotation.x - rest[0]).toBeCloseTo(FOOT.brakeTravel, 4);
    expect(throttlePedal.rotation.x - rest[1]).toBeCloseTo(FOOT.throttleTravel * 0.75, 4);
    expect(leftBoot.rotation.x).toBeCloseTo(brakePedal.rotation.x, 4);
    expect(rightBoot.rotation.x).toBeCloseTo(throttlePedal.rotation.x, 4);
    car.userData.updateTelemetry({ brake: 0, throttle: 0 });

    // Plates of bare alloy with dark punched holes, as in a real footwell: paint and shade are in the corners' colours
    for (const pedalMesh of [named(car, "brake pedal plate"), named(car, "throttle pedal plate")]) {
      expect(pedalMesh?.isMesh).toBe(true);
      expect(pedalMesh.material.metalness).toBeGreaterThan(0.7);
      const colAttr = pedalMesh.geometry.attributes.color;
      let bare = 0, holes = 0;
      for (let i = 0; i < colAttr.count; i++) {
        const lum = (colAttr.getX(i) + colAttr.getY(i) + colAttr.getZ(i)) / 3;
        if (lum > 0.35) bare++;
        if (lum < 0.02) holes++;
      }
      expect(bare).toBeGreaterThan(40);
      expect(holes).toBeGreaterThan(100);
    }

    // 2. Tire dirt shader: non-periodic circumferential dark wet-loam fBm (ZERO diagonal corduroy sine waves!),
    //    neutral carbon-black rubber that gets no light of its own,
    //    and sidewall shutter blur stays exact 0 below 15 m/s (54 km/h) before smoothly ramping at 18..38 m/s
    const wheel = buildWheel();
    const [treadMat, sidewallMat] = named(wheel, "carcass").material;
    expect(treadMat.specularIntensity).toBeLessThanOrEqual(0.35);
    expect(treadMat.envMapIntensity).toBeLessThanOrEqual(0.5);
    expect(treadMat.customProgramCacheKey()).toBe("apex_tread_black_2027_v8");
    expect(sidewallMat.customProgramCacheKey()).toBe("apex_sidewall_shutter_2026_v4");
    const treadSh = { uniforms: {}, vertexShader: ShaderLib.physical.vertexShader, fragmentShader: ShaderLib.physical.fragmentShader };
    treadMat.onBeforeCompile(treadSh);
    expect(treadSh.fragmentShader).toContain("trCircumFbm");
    expect(treadSh.fragmentShader).toContain("trPeriodicNoise");
    // The tyre can carry a small pebble long after the fine dust has gone.
    wheel.userData.setTireDirt(.6);
    wheel.userData.setTireMarbles(0);
    expect(treadSh.uniforms.uTireDirt.value).toBe(.6);
    expect(treadSh.uniforms.uTireMarbles.value).toBe(0);
    wheel.userData.setTireMarbles(.19);
    wheel.userData.setTireDirt(0);
    expect(treadSh.uniforms.uTireDirt.value).toBe(0);
    expect(treadSh.uniforms.uTireMarbles.value).toBe(.19);
    expect(treadSh.fragmentShader).toContain("float trMarbleDrive = uTireMarbles;");
    expect(treadSh.fragmentShader).toContain("trChannel");
    // By day nothing may brighten the rubber: every added term is multiplied by the night factor.
    for (const line of treadSh.fragmentShader.split("\n")) {
      if (/reflectedLight\.\w+ \+=.*vec3/.test(line)) expect(line).toContain("rubberNight");
    }
    expect(treadSh.fragmentShader).not.toMatch(/uSkyHorizonColor \* 0/);
    expect(treadSh.fragmentShader).not.toMatch(/sin\(vMapUv\.y/); // no rings round the tread
    expect(treadSh.fragmentShader).toContain("vec3(0.032, 0.022, 0.013)");
    expect(treadSh.fragmentShader).toContain("vec3(0.071, 0.046, 0.023)");
    expect(treadSh.fragmentShader).toContain("vec3(0.018, 0.048, 0.012)");
    expect(treadSh.fragmentShader).toContain("0.68");
    expect(treadSh.fragmentShader).toContain("0.97");
    expect(treadSh.fragmentShader).toContain("uTireTemp");
    expect(treadSh.fragmentShader).not.toContain("sin(angX * 11.0");
    expect(treadSh.fragmentShader).not.toContain("vec3(0.24, 0.18, 0.095)");
    expect(treadSh.fragmentShader).not.toContain("material.specularIntensity");

    const swSh = { uniforms: {}, vertexShader: ShaderLib.physical.vertexShader, fragmentShader: ShaderLib.physical.fragmentShader };
    sidewallMat.onBeforeCompile(swSh);
    expect(swSh.fragmentShader).toContain("for (int tap = 1; tap <= 8; tap++)");

    // Slow speed (8 m/s = 29 km/h & 14.5 m/s = 52 km/h): ZERO sidewall shutter smear!
    wheel.userData.flex(0.4, 1.0, 0, 0, 8.0, 1, 0.04627);
    expect(swSh.uniforms.uSweep.value).toBe(0);
    wheel.userData.flex(0.8, 1.0, 0, 0, 14.5, 1, 0.04627);
    expect(swSh.uniforms.uSweep.value).toBe(0);
    // High speed (38 m/s = 137 km/h): smooth radial rotational motion blur active
    wheel.userData.flex(1.2, 1.0, 0, 0, 38.0, 1, 0.04627);
    expect(swSh.uniforms.uSweep.value).toBeGreaterThan(0.75);

    // 3. Left-Red / Right-Blue center-lock retention clip ; the face of the wheel looks away from the car on both sides
    const clipMesh = named(wheel, "centerlock clip");
    const alloyMesh = named(wheel, "machined flanges");
    expect(clipMesh?.isMesh).toBe(true);
    expect(alloyMesh.material.metalness).toBeCloseTo(0.88, 3);
    expect(alloyMesh.material.roughness).toBeCloseTo(0.26, 3);
    wheel.userData.flex(0.2, 1.0, 0, 0, 10, 1, 0.04627); // FL (+X left) -> Red
    expect(clipMesh.material.color.getHex()).toBe(0xb81e1a);
    const faceSide = () => { wheel.updateMatrixWorld(true); return new Vector3(1, 0, 0).transformDirection(clipMesh.matrixWorld).x; };
    expect(faceSide()).toBeGreaterThan(0.9);
    wheel.userData.flex(0.2, 1.0, 0, 0, 10, 0, 0.04627); // FR (-X right) -> Blue
    expect(clipMesh.material.color.getHex()).toBe(0x1b56b0);
    expect(faceSide()).toBeLessThan(-0.9);

    // 4. Lateral sidewall roll flex under high latG & deflated punctured-tire sag + rim wobble when severely damaged
    wheel.userData.setLatG(2.8);
    wheel.userData.flex(0.0, 1.0, 0, 0, 25, 0, 0.04627);
    const latPos = Float32Array.from(named(wheel, "carcass").geometry.attributes.position.array);
    wheel.userData.setLatG(0);
    wheel.userData.flex(0.0, 1.0, 0, 0, 25, 0, 0.04627);
    const neutralPos = Float32Array.from(named(wheel, "carcass").geometry.attributes.position.array);
    expect(latPos.some((v, idx) => Math.abs(v - neutralPos[idx]) > 1e-4)).toBe(true);

    wheel.userData.setWheelDamage(0.95);
    wheel.userData.flex(0.5, 1.0, 0, 0, 15, 0, 0.04627);
    expect(Math.abs(alloyMesh.rotation.z)).toBeGreaterThan(0.01);
    wheel.userData.setWheelDamage(0);
    wheel.userData.flex(0.5, 1.0, 0, 0, 15, 0, 0.04627);
    expect(alloyMesh.rotation.z).toBe(0);

    // 5. A drum with its duct at every corner, faired wishbones, stealth gunmetal front Halo collar,
    //    live moving tie-rods & visible moderate-impact sidepod aStrain!
    expect(frontHaloCollar.material.color.getHex()).toBe(0x4a4c4f);
    for (const corner of ["FR", "FL", "RR", "RL"]) {
      expect(named(car, "brake duct " + corner)?.isMesh).toBe(true);
      expect(named(car, "caliper " + corner)).toBeFalsy(); // it sits in the closed drum
    }

    // Moderate 20-30% sidepod wall brush (6.5 m/s STEEL) writes unmistakable visible aStrain >= 0.18 across impacted sidepod!
    const modShell = new Crumple(car);
    modShell.applyPointImpact({ x: 0.68, y: 0.16, z: 0.05 }, { x: -1, y: 0, z: 0 }, 6.5, 1);
    for (let k = 0; k < 4; k++) modShell.update(1 / 60);
    const spLMesh = car.userData.detachableParts.sidepod_L.userData.bodyMeshes[0];
    let spPeakStrain = 0;
    const spArr = spLMesh.geometry.attributes.aStrain.array;
    for (let i = 0; i < spArr.length; i++) if (spArr[i] > spPeakStrain) spPeakStrain = spArr[i];
    expect(spPeakStrain).toBeGreaterThanOrEqual(0.18);
    modShell.reset();

    const wb = named(car, "wishbones");
    wb.geometry.computeBoundingBox();
    const wbSize = new Vector3();
    wb.geometry.boundingBox.getSize(wbSize);
    expect(wbSize.x).toBeGreaterThan(0.07); // a broad faired arm
    expect(wbSize.y).toBeLessThan(wbSize.x * 0.3 + 0.001);
    expect(wbSize.y).toBeGreaterThan(0.018); // not a sheet

    const tieRods = named(car, "tie rods");
    expect(tieRods?.count).toBeGreaterThanOrEqual(2);

    const wheels = [
      new Vector3(-0.84, 0.02, 1.30),
      new Vector3(0.84, 0.02, 1.30),
      new Vector3(-0.84, 0.03, -1.30),
      new Vector3(0.84, 0.03, -1.30),
    ];
    car.userData.updateSuspension(wheels);
    const trMat0 = new Matrix4();
    const trMat1 = new Matrix4();
    tieRods.getMatrixAt(0, trMat0);
    const tipStraight = new Vector3(0, 0, 0.5).applyMatrix4(trMat0);
    car.userData.updateTelemetry({ steerAngle: 0.35 });
    tieRods.getMatrixAt(0, trMat1);
    const tipSteered = new Vector3(0, 0, 0.5).applyMatrix4(trMat1);
    expect(tipSteered.distanceTo(tipStraight)).toBeGreaterThan(0.03);

    // 6. Subtle high-speed rear & front wing aero deflection proportional to speed^2
    const rw = car.userData.detachableParts.rear_wing;
    const fwL = car.userData.detachableParts.front_wing_L;
    const fwR = car.userData.detachableParts.front_wing_R;
    car.userData.updateTelemetry({ speed: 0, drs: false });
    expect(rw.rotation.x).toBe(0);
    expect(fwL.rotation.z).toBe(0);
    expect(fwR.rotation.z).toBe(0);

    car.userData.updateTelemetry({ speed: 78, drs: false, timeSec: 1.0 });
    expect(rw.rotation.x).toBeCloseTo(-0.015, 4);
    expect(fwL.rotation.z).toBeCloseTo(-0.015, 4);
    expect(fwR.rotation.z).toBeCloseTo(0.015, 4);
    // DRS opening relieves ~55% of rear-wing aero load deflection
    const rwClosedFlex = Math.abs(rw.rotation.x);
    for (let k = 0; k < 45; k++) {
      car.userData.updateTelemetry({ speed: 78, drs: true, brake: 0, timeSec: 1.0 + (k + 1) / 60 });
    }
    expect(Math.abs(rw.rotation.x)).toBeLessThan(rwClosedFlex * 0.55);
  });
});
