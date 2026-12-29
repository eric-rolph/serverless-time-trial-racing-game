// An independent camera feed and two visible course cameras. Only presentation
// reads these transforms. Never put either aircraft into the collision world.
import * as THREE from "../vendor/three.module.js";

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const up = new THREE.Vector3(0, 1, 0);

// Sample course headings over a consistent length in metres. A spin should
// leave the pilot following the circuit, not orbiting a rotating chassis.
export class DroneCamera {
  constructor(track) {
    this.track = track;
    let length = 0;
    for (let i = 0; i < track.S; i++) {
      const a = track.center[i], b = track.center[(i + 1) % track.S];
      length += Math.hypot(b[0] - a[0], b[2] - a[2]);
    }
    this.step = length / track.S || 1;
    this.bridge = new THREE.Vector3().fromArray(track.center[0]);
    this.bridgeForward = new THREE.Vector3().fromArray(track.tangent[0]).normalize();
    this.bridgeUp = new THREE.Vector3().fromArray(track.up[0]).normalize();
    this.bridgeRight = new THREE.Vector3().crossVectors(this.bridgeUp, this.bridgeForward).normalize();
    this.bridgeWidth = track.width[0] * .5 + 1.85;
    this.bridgeDelta = new THREE.Vector3();
    this.last = new THREE.Vector3();
    this.aim = new THREE.Vector3();
    this.tail = new THREE.Vector3();
    this.ahead = new THREE.Vector3();
    this.offset = new THREE.Vector3();
    this.desired = new THREE.Vector3();
    this.focus = null;
    this.roll = 0;
    this.clearance = 0;
    this.checkIn = 0;
  }

  heading(out, station) {
    const { tangent, S } = this.track;
    const base = Math.floor(station), i = (base % S + S) % S;
    const a = tangent[i], b = tangent[(i + 1) % S], t = station - base;
    return out.set(a[0] + (b[0] - a[0]) * t, 0, a[2] + (b[2] - a[2]) * t).normalize();
  }

  // Frame the next few metres as well as the driver. Smooth the offset in
  // car-relative space so the view can't fall behind during acceleration.
  film(camera, car, station, speed, dt, cut, stable, stage) {
    const p = car.position, { center, tangent, S } = this.track;
    const i = clamp(Math.trunc(station) || 0, 0, S - 1);
    const c = center[i], t = tangent[i];
    const along = (p.x - c[0]) * t[0] + (p.z - c[2]) * t[2];
    const s = i + clamp(along / this.step, -1, 1);
    const pace = clamp(Math.abs(speed || 0) / 85, 0, 1);
    const reach = 10.8 + 4.4 * pace;
    const tail = this.heading(this.tail, s - reach * .58 / this.step);
    const ahead = this.heading(this.ahead, s + (5 + 9 * pace) / this.step);
    const bend = clamp((tail.z * ahead.x - tail.x * ahead.z) * 1.8, -1, 1);
    const side = stable ? 0 : 1.2 - 3.3 * bend;
    const rise = 7.6 + 1.2 * pace + (stable ? 0 : 2.8 * Math.abs(bend));
    this.desired.set(-tail.x * reach + tail.z * side, rise, -tail.z * reach - tail.x * side);
    const step = clamp(dt, 0, .1);
    const reset = cut || this.focus !== car || p.distanceToSquared(this.last) > 24 ** 2;
    const gain = reset ? 1 : -Math.expm1(-6 * step);
    this.offset.lerp(this.desired, gain);
    this.roll += ((stable ? 0 : -.078 * bend) - this.roll) * gain;
    this.focus = car;
    this.last.copy(p);
    if (reset) { this.checkIn = 0; this.clearance = 0; }
    const lead = 2 + 1.6 * pace;
    this.aim.copy(p).addScaledVector(ahead, lead);
    this.aim.y += .62;
    camera.position.copy(p).add(this.offset);

    // Use the responders' existing sight test for fences, fins of high ground,
    // signs and service vehicles. On obstruction rise and shorten the boom,
    // then ease out once the original line is clear.
    const previousClearance = this.clearance;
    this.checkIn -= step;
    if (stage && this.checkIn <= 0) {
      this.checkIn = .065;
      const a = camera.position;
      const free = (x, y, z) => stage.sight(x, y, z, p.x, p.y + .87, p.z, false) > .97;
      if (!free(a.x, a.y, a.z)) {
        const half = free(p.x + .55 * this.offset.x, a.y + 3, p.z + .55 * this.offset.z);
        this.clearance = Math.max(this.clearance, half ? .5 : 1);
        this.hold = .32;
      }
    }
    if (this.clearance > 0) {
      this.hold -= step;
      if (this.hold <= 0) this.clearance *= Math.exp(-3.4 * step);
      if (this.clearance < .001) this.clearance = 0;
      const q = this.clearance;
      camera.position.x -= .9 * q * this.offset.x;
      camera.position.y += 6 * q;
      camera.position.z -= .9 * q * this.offset.z;
    }
    // The start bridge has hanging lights down to 4.5 m. The track's
    // collision mesh omits them. Ease down the straight and pass underneath
    // instead of letting the sign cover a car crossing the line.
    const eye = camera.position;
    const delta = this.bridgeDelta.copy(eye).sub(this.bridge);
    const alongBridge = Math.abs(delta.dot(this.bridgeForward));
    if (alongBridge < 55) {
      const across = Math.abs(delta.dot(this.bridgeRight));
      const over = THREE.MathUtils.smoothstep(across, this.bridgeWidth, this.bridgeWidth + 5);
      const near = 1 - THREE.MathUtils.smoothstep(alongBridge, 6, 55);
      const high = delta.dot(this.bridgeUp) - 3.15;
      if (high > 0) eye.addScaledVector(this.bridgeUp, -high * near * (1 - over));
    }
    camera.up.copy(up);
    camera.lookAt(this.aim);
    if (!stable) camera.rotateZ(this.roll);
    camera.userData.tvFocusObj = car;
    camera.userData.tvStation = i;
    camera.userData.tvShot = null;
    camera.userData.tvArchetype = "drone";
    camera.userData.tvLabel = "Drone";
    camera.userData.tvDidCut = reset || this.clearance > previousClearance + .1;
    return Math.max(48, Math.atan(.41 / Math.max(.32, camera.aspect)) * 360 / Math.PI);
  }
}

// One vertex-coloured mesh per aircraft. The dark rotor rings read as a
// spinning disc at broadcast distances, without strobing at low frame rates.
function aircraft() {
  const positions = [], colors = [], normals = [];
  function part(geometry, color, x, y, z, pitch = 0, yaw = 0) {
    geometry.rotateX(pitch).rotateY(yaw).translate(x, y, z);
    const { position, normal } = geometry.attributes, index = geometry.index;
    const tint = new THREE.Color(color);
    for (let j = 0; j < index.count; j++) {
      const i = index.getX(j);
      positions.push(position.getX(i), position.getY(i), position.getZ(i));
      normals.push(normal.getX(i), normal.getY(i), normal.getZ(i));
      colors.push(tint.r, tint.g, tint.b);
    }
    geometry.dispose();
  }
  const carbon = 0x20252c, trim = 0xf3ad27;
  part(new THREE.BoxGeometry(.19, .119, .36), carbon, 0, 0, 0);
  part(new THREE.BoxGeometry(.16, .062, .258), trim, 0, .078, -.025);
  part(new THREE.BoxGeometry(.14, .115, .125), 0x414854, 0, -.06, .21, .27);
  part(new THREE.CylinderGeometry(.047, .055, .06, 10), 0x101a24, 0, -.078, .284, Math.PI / 2 + .27);
  for (const sign of [-1, 1]) {
    part(new THREE.BoxGeometry(.77, .034, .052), carbon, 0, .01, 0, 0, sign * .72);
    part(new THREE.BoxGeometry(.014, .013, .15), carbon, sign * .046, .095, -.225, .33, sign * .42);
    for (const end of [-1, 1]) {
      const x = sign * .29, z = end * .254;
      part(new THREE.CylinderGeometry(.049, .046, .073, 8), end > 0 ? 0xf8f5e9 : trim, x, .038, z);
      part(new THREE.CylinderGeometry(.026, .034, .038, 8), carbon, x, .084, z);
      part(new THREE.TorusGeometry(.138, .010, 4, 16), carbon, x, .09, z, Math.PI / 2);
      part(new THREE.BoxGeometry(.26, .007, .019), 0x606470, x, .09, z, 0, sign * end * .5);
    }
  }
  const geometry = new THREE.BufferGeometry();
  for (const [name, values] of [["position", positions], ["normal", normals], ["color", colors]]) {
    geometry.setAttribute(name, new THREE.Float32BufferAttribute(values, 3));
  }
  geometry.computeBoundingSphere();
  return new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .51, metalness: .19 }));
}

export function courseDrones(track) {
  const root = new THREE.Group();
  root.name = "Course cameras";
  root.visible = false;
  const one = aircraft(), two = one.clone();
  root.add(one, two);
  const { center, tangent, width, S } = track;
  const bays = [];
  // A moving line beside the start straight, and a second at a bend on
  // the far side of the lap. Stay on the track side of the spectators.
  let first = 0, distance = 0, turn = Math.floor(S * .55), best = 0;
  while (first < S - 1 && distance < 63) {
    const a = center[first], b = center[++first];
    distance += Math.hypot(a[0] - b[0], a[2] - b[2]);
  }
  for (let i = Math.floor(S * .31); i < S * .79; i++) {
    const a = tangent[i], b = tangent[(i + 4) % S];
    const change = Math.abs(a[0] * b[2] - a[2] * b[0]);
    if (change > best) { turn = i; best = change; }
  }
  for (const [mesh, i, side] of [[one, first, 1], [two, turn, -1]]) {
    mesh.name = side === 1 ? "Grid drone" : "Corner drone";
    const t = tangent[i], c = center[i], across = Math.min(5, width[i] * .38) * side;
    bays.push({ mesh, x: c[0] + across * t[2], y: c[1] + (side === 1 ? 9 : 11),
      z: c[2] - across * t[0], fx: t[0], fz: t[2], side });
  }
  function update(seconds, target, eye, running) {
    root.visible = !!running;
    if (!root.visible) return;
    for (const a of bays) {
      const { mesh, fx, fz, side } = a;
      const phase = seconds * (side > 0 ? .61 : .43) + side * 1.8;
      const along = Math.sin(phase) * (side > 0 ? 12 : 4);
      const cross = Math.cos(phase * 1.7) * 1.05;
      mesh.position.set(a.x + fx * along + fz * cross, a.y + .65 * Math.sin(phase * 1.34), a.z + fz * along - fx * cross);
      const d2 = mesh.position.distanceToSquared(eye);
      mesh.visible = d2 > 4 && d2 < 165 ** 2;
      if (!mesh.visible) continue;
      const dx = target.x - mesh.position.x, dz = target.z - mesh.position.z;
      mesh.rotation.set(.12 + .13 * Math.cos(phase), Math.atan2(dx, dz), -.09 * Math.sin(phase), "YXZ");
    }
  }
  return { root, update };
}
