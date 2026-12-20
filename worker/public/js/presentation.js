import * as THREE from "../vendor/three.module.js";
import { WORLD_ATMO } from "./lighting.js";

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

// A longer lens keeps the nose and the rear axle in proportion. The orbit
// runs in chassis coordinates so it also works on tracks facing north.
const portraits = [
  [-35,  8.6 ],
  [148, 10.4 ],
  [-89,  5.6 ],
];
const target = new THREE.Vector3();

// Keep the lens on the road side of the start-line truss and beneath
// its service deck, even when orbiting over the car from one side to the other.
function orbitRadius(distance, yaw, pitch) {
  return Math.min(distance,5.35/Math.abs(Math.sin(yaw)*Math.cos(pitch)),4.25/Math.sin(pitch));
}

// Outer points on both wings, the floor, slicks and roll hoop. The nearest
// endplate can grow by 30% in perspective when the orbit is close to a post.
const silhouette = [
  [1.02,-.31,2.34], [1.02,.10,2.34], [.86,.88,-2.18], [.86,.48,-2.18],
  [.98,-.35,-1.63], [.98,-.35,1.63], [1.04,.33,1.3], [1.04,.33,-1.3],
  [.22,.94,-.5], [.75,-.29,-2.18],
];
const chassisToView = new THREE.Matrix4(), edge = new THREE.Vector3();
function frameShowroom(camera,car,range,narrow) {
  camera.updateMatrixWorld();
  car.updateWorldMatrix(true,false);
  chassisToView.multiplyMatrices(camera.matrixWorldInverse,car.matrixWorld);
  let left=Infinity, right=-Infinity, bottom=Infinity, top=-Infinity;
  for (const [x,y,z] of silhouette) {
    for (let s=-1;s<=1;s+=2) {
      edge.set(x*s,y,z).applyMatrix4(chassisToView);
      const scale = -range/edge.z;
      left = Math.min(left,edge.x*scale);
      right = Math.max(right,edge.x*scale);
      bottom = Math.min(bottom,edge.y*scale);
      top = Math.max(top,edge.y*scale);
    }
  }
  const aspect = innerWidth / innerHeight;
  const width = narrow ? Math.max(5.65,(right-left)/.89,(top-bottom)*aspect/.34)
    : Math.max(7.62,aspect*3.6,(right-left)/.61,(top-bottom)*aspect/.54);
  const cx = (narrow ? .5 : .641) - (right+left)*.5/width;
  const cy = (narrow ? .554 : .468) + (top+bottom)*.5*aspect/width;
  camera.fov = THREE.MathUtils.radToDeg(2*Math.atan(width/(2*aspect*range)));
  camera.setViewOffset(innerWidth,innerHeight,(.5-cx)*innerWidth,(.5-cy)*innerHeight,innerWidth,innerHeight);
  return camera.fov;
}

export function gridCamera(camera, car, angle, orbit = null) {
  const narrow = innerWidth < 760 && innerHeight > innerWidth;
  const [az, el] = portraits[angle % portraits.length];
  const yaw = THREE.MathUtils.degToRad(az + (orbit?.yaw || 0));
  const pitch = THREE.MathUtils.degToRad(THREE.MathUtils.clamp(el + (orbit?.pitch || 0),3.6,66));
  const range = orbitRadius(8.45,yaw,pitch), r = range * Math.cos(pitch);
  target.set(0,.34,Math.cos(yaw)*.19).applyQuaternion(car.quaternion).add(car.position);
  camera.position.set(r*Math.sin(yaw), range*Math.sin(pitch), r*Math.cos(yaw))
    .applyQuaternion(car.quaternion).add(target);
  camera.lookAt(target);
  return frameShowroom(camera,car,range,narrow);
}

// Horizontal field of view uses the 36 mm frame width. On phones the
// sensor turns with the display to keep a whole car inside the short axis.
export function photoCamera(camera, car, photo) {
  const yaw = THREE.MathUtils.degToRad(43 + photo.orbit.yaw);
  const pitch = THREE.MathUtils.degToRad(THREE.MathUtils.clamp(10.5+photo.orbit.pitch,2.6,82));
  const range = orbitRadius(7.3,yaw,pitch), r = range*Math.cos(pitch);
  target.set(0,.40,photo.target).applyQuaternion(car.quaternion).add(car.position);
  camera.position.set(r*Math.sin(yaw),range*Math.sin(pitch),r*Math.cos(yaw))
    .applyQuaternion(car.quaternion).add(target);
  camera.lookAt(target);
  const sensor = Math.max(innerHeight < 500 ? 19 : 16,36/camera.aspect)*7.3/range;
  photo.focusDistance = range;
  return THREE.MathUtils.radToDeg(2*Math.atan(sensor/(2*photo.focal)));
}

// Place tripods by distance and heading change. Every shot owns an interval
// along the course, including both halves of a hairpin. Seeking or reversing
// therefore picks the same view as continuous forward playback.
export function broadcastPlan(track) {
  const { center, tangent, width, up, S } = track;
  const positions = center.map(p=>new THREE.Vector3(...p));
  const shots = [], stations = new Uint16Array(S);
  const side = new THREE.Vector3(), normal = new THREE.Vector3(), ray = new THREE.Vector3();
  for (let first = 0; first < S;) {
    let end = first, length = 0, bend = 0, signed = 0;
    do {
      const j = (end+1) % S, t = tangent[end], next = tangent[j];
      const change = t[0]*next[2]-t[2]*next[0];
      signed += change;
      bend += Math.abs(change);
      length += positions[end].distanceTo(positions[j]);
      end++;
    } while (end < S && (length < 34 || (length < 84 && bend < .78)));
    if (S-end < 7) end = S;
    const shot = shots.length;
    const fraction = [.82,.28,.66,.88,.48,.72][shot%6];
    const anchor = Math.min(end-1,Math.floor(first+(end-first)*fraction));
    const lane = Math.abs(signed) < .06 ? (shot%2 ? -1 : 1) : Math.sign(signed);
    normal.fromArray(up[anchor]);
    side.fromArray(tangent[anchor]).cross(normal).normalize();
    const pos = positions[anchor].clone().addScaledVector(side, lane*(width[anchor]/2 + 1.12));
    const height = [1.62,3.9,1.3,2.05,5.9,2.35][shot%6];
    pos.addScaledVector(normal,height);
    // Raise the lens when a crest would hide the far end of the shot.
    for (const edge of [first,end-1]) {
      const span = Math.abs(edge-anchor);
      for (let j=1; j<span; ++j) {
        const i = anchor + Math.sign(edge-anchor)*j, u = j/span;
        ray.lerpVectors(pos,positions[edge],u);
        const clearance = ray.y + .48*u - positions[i].y;
        if (clearance < .26) pos.y += (.26-clearance)/(1-u);
      }
    }
    stations.fill(shot,first,end);
    shots.push({ pos, first, end });
    first = end;
  }
  return {shots, stations};
}

const direction = new THREE.Vector3(), forward = new THREE.Vector3();
const _tvIdealTarget = new THREE.Vector3();
const _tvSmoothedTarget = new THREE.Vector3();
const _tvLastCarPos = new THREE.Vector3();
let _tvActiveShot = null;
let _tvPendingShot = null;
let _tvPendingFrames = 0;
let _tvLastCutMs = -Infinity;
let _tvLastCallMs = -Infinity;
let _tvHasTarget = false;

/** Reset Broadcast TV Camera Director inertia & cut hysteresis (e.g. on replay seek or camera switch). */
export function resetBroadcastDirector() {
  _tvActiveShot = null;
  _tvPendingShot = null;
  _tvPendingFrames = 0;
  _tvLastCutMs = -Infinity;
  _tvLastCallMs = -Infinity;
  _tvHasTarget = false;
}

export function filmPass(camera, car, shot, dtSec = null) {
  const dynamic = typeof dtSec === "number" && Number.isFinite(dtSec) && dtSec > 0;
  const nowMs = typeof performance !== "undefined" ? performance.now() : 0;
  const elapsedMs = _tvLastCallMs > -Infinity ? Math.max(0, nowMs - _tvLastCallMs) : 16.67;
  const dt = dynamic ? Math.min(0.1, dtSec) : 0;
  _tvLastCallMs = nowMs;

  // Detect instant camera switch / replay jump (>35 m jump or >450 ms gap since last TV frame),
  // or stateless 3-arg calls (dtSec === null, e.g. deterministic coverage checks).
  const jumped = !dynamic || !_tvHasTarget || elapsedMs > 450 ||
    _tvLastCarPos.distanceToSquared(car.position) > 35 * 35;

  let didCut = false;
  if (jumped || !_tvActiveShot) {
    _tvActiveShot = shot;
    _tvPendingShot = null;
    _tvPendingFrames = 0;
    _tvLastCutMs = nowMs;
    didCut = true;
  } else if (shot !== _tvActiveShot) {
    // Cut hysteresis: prevent rapid station-boundary chatter when car hovers/oscillates near a cut line,
    // while cutting immediately once the car exits the active tripod's sweet spot (>96 m) or stays across >= 3 frames & >= 550 ms.
    const curDistSq = _tvActiveShot.pos.distanceToSquared(car.position);
    const holdElapsed = nowMs - _tvLastCutMs;
    if (_tvPendingShot === shot) _tvPendingFrames++;
    else { _tvPendingShot = shot; _tvPendingFrames = 1; }
    if (curDistSq > 96 * 96 || (_tvPendingFrames >= 3 && holdElapsed >= 550)) {
      _tvActiveShot = shot;
      _tvPendingShot = null;
      _tvPendingFrames = 0;
      _tvLastCutMs = nowMs;
      didCut = true;
    }
  } else {
    _tvPendingShot = null;
    _tvPendingFrames = 0;
  }

  const activeShot = _tvActiveShot || shot;
  camera.position.copy(activeShot.pos);
  direction.subVectors(activeShot.pos, car.position);
  const distance = Math.max(.01, direction.length());
  forward.set(0, 0, 1).applyQuaternion(car.quaternion);
  const cosine = direction.dot(forward) / distance;
  const side = Math.sqrt(Math.max(0, 1 - cosine * cosine));
  // Lead the car smoothly into open space, slightly wider during high-speed lateral whip-pass
  const approachBias = Math.max(0, cosine);
  _tvIdealTarget.copy(car.position).addScaledVector(forward, (1.12 + 0.48 * approachBias) * side);
  _tvIdealTarget.y += .48;

  // Smooth camera-operator fluid-head pan inertia (snaps cleanly on fresh cut or stateless call)
  if (!dynamic || didCut || !_tvHasTarget) {
    _tvSmoothedTarget.copy(_tvIdealTarget);
    _tvHasTarget = dynamic;
  } else {
    const closeWhip = 1.0 - THREE.MathUtils.smoothstep(distance, 8.0, 42.0);
    const panRate = 8.8 + 11.5 * closeWhip;
    const blend = 1.0 - Math.exp(-panRate * dt);
    _tvSmoothedTarget.lerp(_tvIdealTarget, blend);
  }
  _tvLastCarPos.copy(car.position);
  camera.lookAt(_tvSmoothedTarget);

  // Non-linear telephoto-compress-to-whip-pan zoom curve:
  // Tight long-lens F1 compression on approach (distance > 48m), opening swiftly into a dramatic
  // passing speed rush as the car whips past the tripod, while guaranteeing the full car stays cleanly in frame
  // across 16:9, ultrawide 32:9, and narrow mobile portrait (390x844) aspect ratios.
  const portrait = Math.max(1, 1.3 / camera.aspect);
  const teleCompress = THREE.MathUtils.smoothstep(distance, 24.0, 96.0);
  const passRush = 1.0 - THREE.MathUtils.smoothstep(distance, 5.5, 24.0);
  const baseHeight = 6.7 + 2.6 * side + (dynamic ? 2.4 * passRush * (0.45 + 0.55 * side) : 0);
  const distTerm = Math.min(3.2, distance * 0.047);
  const shotHeight = dynamic
    ? Math.max(6.4 + 2.4 * side, baseHeight * (1.0 - 0.24 * teleCompress) + distTerm * 0.85) * portrait
    : (baseHeight + distTerm) * portrait;
  const rawFov = THREE.MathUtils.radToDeg(2 * Math.atan(0.5 * shotHeight / distance));
  return dynamic ? THREE.MathUtils.clamp(rawFov, 12.5, 132.0) : rawFov;
}

let _sharedContactTex = null;
let _sharedContactGeo = null;
function getContactPatchAssets() {
  if (!_sharedContactTex) {
    const c = document.createElement("canvas");
    c.width = 256; c.height = 512;
    const ctx = c.getContext("2d");
    function shadow(x, z, w, h, a, mid = 0.54) {
      ctx.save();
      ctx.translate(128 + x * 80, 256 - z * 96);
      ctx.scale(w * 80, h * 96);
      const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
      grad.addColorStop(0, `rgba(0,0,0,${a})`);
      grad.addColorStop(mid, `rgba(0,0,0,${a * 0.78})`);
      grad.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = grad;
      ctx.fillRect(-1, -1, 2, 2);
      ctx.restore();
    }
    // Ambient penumbra under wide carbon floor & sidepod undercut
    shadow(0, -0.18, 1.14, 2.26, 0.58, 0.44);
    // Tight core Venturi floor & monocoque keel occlusion
    shadow(0, -0.12, 0.80, 1.86, 0.78, 0.60);
    // Swept front wing & endplate drop shadow
    shadow(0, 2.02, 1.04, 0.30, 0.62, 0.48);
    // Rear diffuser exit occlusion
    shadow(0, -1.82, 0.78, 0.48, 0.62, 0.50);
    // Tight dark 4-tire ground contact footprints
    for (const x of [-0.84, 0.84]) {
      for (const z of [-1.30, 1.30]) {
        shadow(x, z, 0.27, 0.36, 0.92, 0.52);
        shadow(x, z, 0.17, 0.21, 0.98, 0.64);
      }
    }
    _sharedContactTex = new THREE.CanvasTexture(c);
    _sharedContactTex.anisotropy = 4;
  }
  if (!_sharedContactGeo) {
    _sharedContactGeo = new THREE.PlaneGeometry(3.2, 512 / 96).rotateX(-Math.PI / 2);
  }
  return { tex: _sharedContactTex, geo: _sharedContactGeo };
}

/**
 * Reusable sculpted multi-lobe contact shadow factory (shared texture/geometry, zero per-frame allocs).
 * Works for both the hero car (4-wheel array) and pooled AI rivals (pose object `{ pos, yaw, quat, lift, visible }`).
 * Excluded from PaintProbe (layer 0 only) and planar wet road reflections; smoothly attenuates with
 * wet puddle mirror brightness (`1.0 - wetness * 0.55`) and airborne lift.
 */
export function createContactPatch(scene) {
  const { tex, geo } = getContactPatchAssets();
  const mat = new THREE.MeshBasicMaterial({
    map: tex,
    transparent: true,
    opacity: 1.0,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -3,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = "Contact shadow patch";
  mesh.renderOrder = 4;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.layers.set(0); // Strictly main camera only — never captured by PROBE_LAYER (29) or reflections
  mesh.userData.skipProbe = true;
  mesh.userData.skipShadowCast = true;
  mesh.userData.skipReflection = true;
  scene.add(mesh);

  const x = new THREE.Vector3(), y = new THREE.Vector3(), z = new THREE.Vector3(), basis = new THREE.Matrix4();
  const euler = new THREE.Euler(0, 0, 0, "YXZ");

  const update = (wheelsOrPose, onGrid = false, wetness = null, lift = 0) => {
    const wet = (typeof wetness === "number" && Number.isFinite(wetness))
      ? Math.max(0, Math.min(1, wetness))
      : Math.max(0, Math.min(1, WORLD_ATMO?.uWetness?.value ?? 0));
    const wetAtten = Math.max(0.22, 1.0 - wet * 0.55);

    if (Array.isArray(wheelsOrPose)) {
      const [fl, fr, rl, rr] = wheelsOrPose;
      x.subVectors(fr.position, fl.position).normalize();
      z.subVectors(fl.position, rl.position).normalize();
      y.crossVectors(z, x).normalize();
      const airborne = Math.max(0, Number.isFinite(lift) ? lift : 0);
      const liftFade = Math.max(0, 1.0 - airborne / 1.15);
      const opacity = wetAtten * liftFade * liftFade;
      mesh.visible = y.y > .65 && opacity > 0.01;
      if (!mesh.visible) return;
      z.crossVectors(x, y).normalize();
      mesh.quaternion.setFromRotationMatrix(basis.makeBasis(x, y, z));
      mesh.position.copy(fl.position).add(fr.position).add(rl.position).add(rr.position)
        .multiplyScalar(.25).addScaledVector(y, (onGrid ? -.314 : -.308) - airborne);
      mat.opacity = opacity;
    } else if (wheelsOrPose) {
      if (wheelsOrPose.visible === false) {
        mesh.visible = false;
        return;
      }
      const p = wheelsOrPose.pos;
      const airborne = Math.max(0, Number.isFinite(wheelsOrPose.lift) ? wheelsOrPose.lift : (Number.isFinite(lift) ? lift : 0));
      const liftFade = Math.max(0, 1.0 - airborne / 1.15);
      const opacity = wetAtten * liftFade * liftFade;
      mesh.visible = Boolean(p) && opacity > 0.01;
      if (!mesh.visible) return;
      const px = typeof p.x === "number" ? p.x : p[0];
      const py = typeof p.y === "number" ? p.y : p[1];
      const pz = typeof p.z === "number" ? p.z : p[2];
      mesh.position.set(px, py + 0.022, pz);
      if (wheelsOrPose.quat) {
        const q = wheelsOrPose.quat;
        if (q.isQuaternion) mesh.quaternion.copy(q);
        else mesh.quaternion.set(q[0], q[1], q[2], q[3]);
      } else {
        euler.set(0, wheelsOrPose.yaw || 0, 0);
        mesh.quaternion.setFromEuler(euler);
      }
      mat.opacity = opacity;
    } else {
      mesh.visible = false;
    }
  };

  update.mesh = mesh;
  update.setVisible = (v) => { mesh.visible = Boolean(v); };
  update.dispose = () => {
    scene.remove(mesh);
    mat.dispose();
  };
  return update;
}

// High-resolution sculpted multi-lobe contact patch anchors the Venturi floor,
// four tires, front wing endplates and rear diffuser under all lighting conditions.
export function contactPatch(scene) {
  return createContactPatch(scene);
}
