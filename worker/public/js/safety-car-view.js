// The safety car on the road: the white car of the rescue fleet with its light bar, turning wheels and a body that leans.
// It shares geometry kit, paint and shader program with the rescue vehicles, so nothing new has to be compiled.
import * as THREE from "../vendor/three.module.js";
import { createVehicleMaterial, vehicleBones, vehicleGeometry, vehicleSpec } from "./rescue-models.js";

const KIND = "courseCar";
const _t = new THREE.Vector3(), _up = new THREE.Vector3(), _side = new THREE.Vector3(), _q = new THREE.Quaternion(), _one = new THREE.Vector3(1, 1, 1);
const _turn = new THREE.Matrix4(), _road = new THREE.Matrix4(), _e = new THREE.Euler(0, 0, 0, "YXZ");

export class SafetyCarView {
  constructor(parent, { applyWorldAtmosphere = null } = {}) {
    const S = this.spec = vehicleSpec(KIND);
    this.mat = createVehicleMaterial(applyWorldAtmosphere, { axles: S });
    this.pivots = vehicleBones(KIND);
    this.bones = Array.from({ length: S.bones }, () => { const b = new THREE.Bone(); b.matrixAutoUpdate = b.matrixWorldAutoUpdate = false; return b; });
    const mesh = this.mesh = new THREE.SkinnedMesh(vehicleGeometry(KIND, { skinned: true }), this.mat);
    mesh.name = "Safety car";
    mesh.matrixAutoUpdate = mesh.matrixWorldAutoUpdate = false;
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.renderOrder = -1;
    mesh.visible = false;
    mesh.bind(new THREE.Skeleton(this.bones, this.bones.map(() => new THREE.Matrix4())), new THREE.Matrix4());
    mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 3.4);
    this.spin = this.v = this.pitch = this.roll = 0;
    parent.add(mesh);
  }

  /** at: { x, y, z } under its middle, { tx, ty, tz } ahead, { sx, sy, sz } to its left; lean: sideways acceleration in m/s². */
  update(dt, car, at, night = 0) {
    const mesh = this.mesh;
    mesh.visible = Boolean(car?.on) && car.shown > 0.01;
    if (!mesh.visible) { this.v = car?.v ?? 0; return; }
    const S = this.spec, u = this.mat.userData, k = Math.min(1, dt * 5);
    const ax = dt > 0 ? Math.max(-9, Math.min(6, (car.v - this.v) / dt)) : 0;
    this.v = car.v;
    this.pitch += (-ax * 0.0045 - this.pitch) * k;
    this.roll += (Math.max(-0.05, Math.min(0.05, (at.lean ?? 0) * 0.005)) - this.roll) * k;
    this.spin = (this.spin + (car.v / S.wheelR) * dt) % (Math.PI * 2);
    _t.set(at.tx, at.ty, at.tz).normalize();
    _side.set(at.sx, at.sy, at.sz);
    _side.addScaledVector(_t, -_side.dot(_t)).normalize();
    _up.crossVectors(_t, _side);
    _road.makeBasis(_side, _up, _t).setPosition(at.x, at.y, at.z);
    const B = this.bones;
    this._bone(B[0], _road, 0, 0.42, 0, this.pitch, 0, this.roll);
    for (let w = 0; w < 4; w++) {
      const p = this.pivots[1 + w];
      this._bone(B[1 + w], _road, p[0], p[1], p[2], this.spin, w < 2 ? Math.max(-0.35, Math.min(0.35, at.steer ?? 0)) : 0, 0);
    }
    for (let d = 5; d < B.length; d++) B[d].matrixWorld.copy(B[0].matrixWorld); // doors stay shut
    mesh.boundingSphere.center.set(at.x, at.y + S.H / 2, at.z);
    u.uLamps.value.set(0.6 + 0.4 * night, ax < -1 ? 1 : 0.15 + 0.25 * night, 0, 0);
    u.uBeacon.value.x = Math.max(0, Math.min(1, u.uBeacon.value.x + (car.lights ? dt : -dt) * 4));
    u.uBeacon.value.w = 1 - car.shown; // dissolves instead of popping in and out
  }

  _bone(bone, base, x, y, z, rx, ry, rz) {
    _turn.compose(_up.set(x, y, z), _q.setFromEuler(_e.set(rx, ry, rz)), _one);
    bone.matrixWorld.multiplyMatrices(base, _turn);
    _turn.makeTranslation(-x, -y, -z);
    bone.matrixWorld.multiply(_turn);
  }

  dispose() {
    this.mesh.removeFromParent();
    this.mesh.skeleton.dispose();
    this.mat.dispose();
  }
}
