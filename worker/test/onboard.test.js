import { describe, expect, it } from "vitest";
import { PerspectiveCamera, Vector3 } from "../public/vendor/three.module.js";
import { buildCar, buildWheel, setStaticWheelLoad } from "../public/js/car.js";

const part = (obj, name) => obj.getObjectByName("AR-01 / " + name);
const staticLoad = 1350 * 9.81 / 4;
const update = (wheel, spin, newtons, slot) => {
  wheel.rotation.set(spin, 0, 0);
  wheel.userData.flex(spin, newtons / staticLoad, .1, -.15, 23, slot, .04627);
};

describe("AR-01 contact patches", () => {
  it("flattens at the road through a full revolution without deforming an adjacent tire", () => {
    const wheel = buildWheel(), other = buildWheel();
    const tread = part(wheel, "carcass").geometry.attributes.position;
    const adjacent = part(other, "carcass").geometry.attributes.position;
    const initial = adjacent.array.slice();
    const point = new Vector3();
    for (const spin of [-Math.PI, -1.8, 0, .4, 2.6, Math.PI]) {
      for (const load of [1500, 3500, 6000]) {
        update(wheel, spin, load, 0);
        let floor = Infinity;
        for (let k = 0; k < tread.count; k++) {
          point.fromBufferAttribute(tread, k).applyQuaternion(wheel.quaternion);
          floor = Math.min(floor,point.y);
        }
        expect(floor).toBeCloseTo(-.33 + load / 200000, 3);
      }
    }
    expect(adjacent.array).toEqual(initial);
    update(wheel, 0, 0, 0);
    expect(tread.array).toEqual(initial);
  });

  it("follows the weight of the car it is told about", () => {
    const wheel = buildWheel(), tread = part(wheel, "carcass").geometry.attributes.position, point = new Vector3();
    const floor = () => {
      wheel.rotation.set(0, 0, 0);
      wheel.userData.flex(0, 1, 0, 0, 23, 0, .04627);
      let low = Infinity;
      for (let k = 0; k < tread.count; k++) low = Math.min(low, point.fromBufferAttribute(tread, k).applyQuaternion(wheel.quaternion).y);
      return low + .33;
    };
    expect(floor()).toBeCloseTo(staticLoad / 200000, 3);
    try {
      setStaticWheelLoad(800 * 9.81 / 4);
      expect(floor()).toBeCloseTo(800 * 9.81 / 4 / 200000, 3);
    } finally {
      setStaticWheelLoad(staticLoad);
    }
    expect(floor()).toBeCloseTo(staticLoad / 200000, 3);
  });

  it("mirrors static camber in the steered upright independently of wheel spin", () => {
    for (const i of [0,1]) {
      const wheel = buildWheel();
      update(wheel, 1.3, staticLoad, i);
      const axis = new Vector3(1,0,0).applyQuaternion(wheel.quaternion);
      expect(axis.y).toBeCloseTo((i === 0 ? -1 : 1) * Math.sin(Math.PI / 120), 5);
    }
  });
});

describe("AR-01 cockpit", () => {
  it("keeps the driver's horizon and the rim separated at quarter lock", () => {
    const car = buildCar();
    const camera = new PerspectiveCamera(62,16/9,.1,2400);
    car.userData.placeCockpitEye(camera);
    expect(camera.position.y).toBeCloseTo(.579);
    for (const turn of [-1,1]) {
      car.userData.updateTelemetry({ cameraMode:"cockpit", rimAngle:turn*Math.PI/2 });
      car.updateMatrixWorld(true);
      expect(part(car,"halo post").visible).toBe(false);
      let highest = -Infinity;
      const point = new Vector3();
      part(car,"rim").traverse(mesh => {
        if (!mesh.isMesh) return;
        const positions = mesh.geometry.attributes.position;
        for (let i=0;i<positions.count;++i) {
          point.fromBufferAttribute(positions,i).applyMatrix4(mesh.matrixWorld);
          highest = Math.max(highest,point.y);
        }
      });
      expect(highest).toBeLessThan(camera.position.y - .02);
    }
    car.userData.updateTelemetry({ cameraMode:"chase" });
    expect(part(car,"halo post").visible).toBe(true);
  });

  it("keeps the mirror pass out of chase, shares one rear render, and restores renderer state", () => {
    const car = buildCar(), scene = {};
    let calls = 0;
    const renderer = {
      domElement:{width:1280,height:720},
      shadowMap:{autoUpdate:true,needsUpdate:true},
      target:null,
      getRenderTarget() { return this.target; },
      setRenderTarget(target) { this.target = target; },
      render() { expect(car.visible).toBe(false); ++calls; },
    };
    const frame = (timeSec,cameraMode) => car.userData.updateTelemetry({renderer,scene,timeSec,cameraMode});
    frame(1,"chase");
    expect(calls).toBe(0);
    frame(1.01,"cockpit");
    frame(1.025,"cockpit");
    expect(calls).toBe(1);
    expect(part(car,"left mirror").material.map).toBe(part(car,"right mirror").material.map);
    expect(renderer.target).toBeNull();
    expect(renderer.shadowMap).toEqual({autoUpdate:true,needsUpdate:true});
    expect(car.visible).toBe(true);
    renderer.domElement.width = 390;
    frame(2,"cockpit");
    expect(calls).toBe(1);
  });

  it("maps temperature and lock telemetry to the correct corner", () => {
    const car = buildCar();
    const wheels = [0,0,-1,0].map(slipRatio => ({slipRatio}));
    const sim = { tireTemp:i => [22,90,80,110][i] };
    car.userData.updateTelemetry({ sim, wheels, brake:.93, speed:25 });
    const color = name => part(car,"tread " + name).material.emissive.getHex();
    expect(color("FL")).toBe(0x2be79a);
    expect(color("FR")).toBe(0x1586ff);
    expect(color("RL")).toBe(0xffb722);
    expect(color("RR")).toBe(0xff2815);
    // Missing measurements in a legacy frame differ from a measured
    // zero on the same slot, including when travelling backwards.
    const display = (wheel, load) => {
      const data = wheels.slice();
      data[2] = wheel;
      car.userData.updateTelemetry({ sim, wheels:data, tireLoads:[900,900,load,900], brake:.93, speed:25 });
      return color("RR");
    };
    expect(display({slipRatio:-1}, 0)).toBe(0x2be79a);
    expect(display({slipRatio:-1, compression:0}, undefined)).toBe(0x2be79a);
    expect(display({slipRatio:-1, contact:false}, undefined)).toBe(0x2be79a);
    expect(display({slipRatio:1, backwards:true}, 900)).toBe(0xff2815);
    expect(display({slipRatio:1, backwards:true}, 0)).toBe(0x2be79a);
    expect(display({slipRatio:-1, backwards:true}, 900)).toBe(0x2be79a);
    car.userData.updateTelemetry({ sim, wheels, brake:0, speed:25 });
    expect(color("RR")).toBe(0x2be79a);
  });
});

describe("AR-01 driver and ghost", () => {
  it("joins both skinned arms continuously through the 5-bone human skeleton throughout steering travel", () => {
    const car = buildCar();
    const rig = car.userData.driverRig;
    expect(rig?.arms).toHaveLength(2);
    const wp = new Vector3();
    for (const rimAngle of [-6.8, -Math.PI, -Math.PI/2, 0, Math.PI/2, Math.PI, 6.8]) {
      car.userData.updateTelemetry({ cameraMode:"chase", rimAngle, steerAngle:rimAngle/13 });
      car.updateMatrixWorld(true);
      for (const a of rig.arms) {
        expect(a.skinnedArm.isSkinnedMesh).toBe(true);
        expect(a.bFore.getWorldPosition(wp).distanceTo(a.elbowPos)).toBeLessThan(1e-4);
        expect(a.bWrist.getWorldPosition(wp).distanceTo(a.wristPos)).toBeLessThan(2e-2);
      }
      expect(Math.sign(part(car,"helmet").rotation.y)).toBe(Math.sign(rimAngle));
    }
    car.userData.updateTelemetry({ cameraMode:"cockpit", virtualWheel:false });
    expect(part(car,"helmet").parent.visible).toBe(false);
    expect(rig.armsGroup.visible).toBe(false);
  });

  it("uses a single shared ghost silhouette with depth first and translucent paint second", () => {
    const car = buildCar(0xbfd9ff,.35,true);
    car.userData.updateTelemetry({ cameraMode:"chase" });
    const visible = [];
    car.traverseVisible(obj => { if (obj.isMesh) visible.push(obj); });
    const depth = part(car,"reference depth"), paint = part(car,"reference shell");
    expect(visible).toHaveLength(2);
    expect(visible[0]).toBe(depth);
    expect(visible[1]).toBe(paint);
    expect(depth.renderOrder).toBeLessThan(paint.renderOrder);
    expect(depth.material.colorWrite).toBe(false);
    expect(depth.material.depthWrite).toBe(true);
    expect(paint.material.depthWrite).toBe(false);
    expect(paint.material.opacity).toBe(.35);
    expect(depth.geometry).toBe(paint.geometry);
    const { position, color } = paint.geometry.attributes;
    expect(color.count).toBe(position.count);
    expect(color.array.every(Number.isFinite)).toBe(true);
  });
});
