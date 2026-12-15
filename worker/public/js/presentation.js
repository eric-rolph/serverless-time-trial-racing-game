import * as THREE from "../vendor/three.module.js";

// The vehicle origin in the simulation is a chassis datum. The shell is built
// relative to the floor. This offset never enters a state snapshot or a replay.
export const SHELL_Y = -0.54;

// A reset leaves the kernel's wheel arrays unpopulated until the first tick.
// Use the fixed hardpoints for this one pose only. Don't step a live sim to
// populate these values, or its state will be a tick ahead of the log.
export function gridState(sim) {
  const state = sim.state();
  const orientation = new THREE.Quaternion(...state.quat);
  for (const [i, wheel] of state.wheels.entries()) {
    const hub = new THREE.Vector3(i % 2 ? 0.84 : -0.84, -0.56, i < 2 ? 1.30 : -1.30);
    hub.applyQuaternion(orientation).add(new THREE.Vector3(...state.pos)).toArray(wheel.pos);
  }
  return state;
}

const portraits = [
  [3.72, 1.35, -5.95],
  [4.8, 1.16, 5.7],
  [-6.8, 0.82, 1.45],
];
const target = new THREE.Vector3();

export function gridCamera(camera, car, angle) {
  const narrow = innerWidth < 760 && innerHeight > innerWidth;
  const [x, y, z] = portraits[angle % portraits.length];
  camera.position.set(x, y, z).applyQuaternion(car.quaternion).add(car.position);
  camera.lookAt(target.set(0, 0.22, z * 0.046).applyQuaternion(car.quaternion).add(car.position));
  // Frame the entire car, including the wings. Shift the optical center to
  // leave room for the timing sheet without changing perspective or yaw.
  const aspect = innerWidth / innerHeight;
  const fieldWidth = narrow ? 5.55 : Math.max(7.75, aspect * 3.65);
  camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(fieldWidth / (2 * aspect * Math.hypot(x,y,z))));
  camera.setViewOffset(innerWidth, innerHeight, narrow ? 0 : -0.155 * innerWidth,
    (narrow ? -0.095 : -0.003) * innerHeight, innerWidth, innerHeight);
  return camera.fov;
}

// A soft contact patch anchors the low floor and four tires under diffuse
// lighting. One transparent draw, aligned to the averaged axle plane.
export function contactPatch(scene) {
  const c = document.createElement("canvas");
  c.width = 192; c.height = 320;
  const ctx = c.getContext("2d");
  function shadow(x,z,w,h,a) {
    ctx.save();
    ctx.translate(96 + x * 60, 160 - z * 60);
    ctx.scale(w * 60, h * 60);
    const grad = ctx.createRadialGradient(0,0,0,0,0,1);
    grad.addColorStop(0, 'rgba(0,0,0,' + a + ')');
    grad.addColorStop(0.56, 'rgba(0,0,0,' + (a * .78) + ')');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(-1,-1,2,2);
    ctx.restore();
  }
  shadow(0,-.2,1.18,2.36,.9);
  shadow(0,2.04,1.2,.4,.62);
  shadow(0,-1.75,.93,.65,.58);
  for (const x of [-.84,.84]) for (const z of [-1.3,1.3]) shadow(x,z,.39,.52,.96);
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(3.2, 320/60).rotateX(-Math.PI/2),
    new THREE.MeshBasicMaterial({map:new THREE.CanvasTexture(c), transparent:true, depthWrite:false}));
  scene.add(mesh);
  const x = new THREE.Vector3(), y = new THREE.Vector3(), z = new THREE.Vector3(), basis = new THREE.Matrix4();
  return (wheels, onGrid) => {
    const [fl,fr,rl,rr] = wheels;
    x.subVectors(fr.position,fl.position).normalize();
    z.subVectors(fl.position,rl.position).normalize();
    y.crossVectors(z,x).normalize();
    mesh.visible = y.y > .65;
    z.crossVectors(x,y).normalize();
    mesh.quaternion.setFromRotationMatrix(basis.makeBasis(x,y,z));
    mesh.position.copy(fl.position).add(fr.position).add(rl.position).add(rr.position)
      .multiplyScalar(.25).addScaledVector(y, onGrid ? -.297 : -.267);
  };
}
