import { describe, expect, it } from "vitest";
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

  it("lights the 15 instances progressively and flashes the entire bar at the limiter", () => {
    const car = player();
    const strip = named(car,"shift lights");
    const lamp = i => {
      const c = new Color();
      strip.getColorAt(i,c);
      return Math.max(c.r,c.g,c.b);
    };
    car.userData.updateTelemetry({rpm:2800});
    expect(strip.count).toBe(15);
    expect(lamp(0)).toBeGreaterThan(1);
    expect(lamp(1)).toBeLessThan(.1);
    const version = strip.instanceColor.version;
    car.userData.updateTelemetry({rpm:3109});
    expect(strip.instanceColor.version).toBe(version);
    car.userData.updateTelemetry({rpm:3110});
    expect(lamp(1)).toBeGreaterThan(1);
    car.userData.updateTelemetry({rpm:7300,timeSec:.03});
    expect(lamp(14)).toBeGreaterThan(3);
    car.userData.updateTelemetry({rpm:1200});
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

    const rrLight = named(car, "RR brake light");
    const rlLight = named(car, "RL brake light");
    expect(rrLight?.isPointLight).toBe(true);
    expect(rlLight?.isPointLight).toBe(true);
    expect(rrLight.distance).toBeCloseTo(1.85, 3);
    expect(rrLight.position.x).toBeCloseTo(-0.90, 3);
    expect(rrLight.position.y).toBeCloseTo(-0.10, 3);
    expect(rrLight.position.z).toBeCloseTo(-1.30, 3);

    car.userData.setCaliperGlow(2, 0.15);
    expect(rrLight.visible).toBe(false);
    expect(rrLight.intensity).toBe(0);
    car.userData.setCaliperGlow(2, 0.9);
    expect(rrLight.visible).toBe(true);
    const dayIntensity = rrLight.intensity;
    expect(dayIntensity).toBeGreaterThan(0.5);
    expect(dayIntensity).toBeLessThan(1.2);

    car.userData.setHeadlights(1.0);
    expect(rrLight.visible).toBe(true);
    expect(rrLight.intensity).toBeGreaterThan(3.0);

    car.userData.setCockpitView(true);
    expect(rrLight.visible).toBe(false);
    expect(rrLight.intensity).toBe(0);
    car.userData.setCaliperGlow(2, 0.95);
    expect(rrLight.visible).toBe(false);
    expect(rrLight.intensity).toBe(0);

    car.userData.setCockpitView(false);
    expect(rrLight.visible).toBe(true);
    expect(rrLight.intensity).toBeGreaterThan(3.0);

    car.userData.updateTelemetry({ cameraMode: "cockpit" });
    expect(rrLight.visible).toBe(false);
    expect(rrLight.intensity).toBe(0);

    car.userData.updateTelemetry({ cameraMode: "chase" });
    expect(rrLight.visible).toBe(true);

    car.userData.setCaliperGlow(2, 0.0);
    expect(rrLight.visible).toBe(false);
    expect(rrLight.intensity).toBe(0);
  });
});
