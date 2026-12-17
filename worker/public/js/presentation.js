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
export function filmPass(camera, car, shot) {
  camera.position.copy(shot.pos);
  direction.subVectors(shot.pos, car.position);
  const distance = Math.max(.01,direction.length());
  forward.set(0,0,1).applyQuaternion(car.quaternion);
  const cosine = direction.dot(forward)/distance;
  const side = Math.sqrt(Math.max(0,1-cosine*cosine));
  // Lead the car into open space, with a little room below the wheels.
  target.copy(car.position).addScaledVector(forward,1.28*side);
  target.y += .48;
  camera.lookAt(target);
  const portrait = Math.max(1,1.3/camera.aspect);
  const shotHeight = (6.7 + 2.6*side + Math.min(3.2, distance*.047))*portrait;
  return THREE.MathUtils.radToDeg(2*Math.atan(.5*shotHeight/distance));
}

// High-resolution sculpted multi-lobe contact patch anchors the Venturi floor,
// four tires, front wing endplates and rear diffuser under all lighting conditions.
export function contactPatch(scene) {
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
  const tex = new THREE.CanvasTexture(c);
  tex.anisotropy = 4;
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(3.2, 512 / 96).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({
      map: tex,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -3,
    }),
  );
  mesh.renderOrder = 4;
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
      .multiplyScalar(.25).addScaledVector(y, onGrid ? -.314 : -.308);
  };
}
