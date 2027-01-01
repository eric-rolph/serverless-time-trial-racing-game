/**
 * rescue-lights.js: what the lamps of the rescue vehicles do to their surroundings, without a light source: a small soft glow round every lamp
 * that is in sight, the headlamps' pool on the road, and the beat of the beacons on the ground round the vehicle.
 *
 *   const L = new RescueLights(THREE)      add L.glows and L.pools to the scene
 *   L.begin(camPos, camFwd, night, time, dt) · L.add(vehicle, ground) for each · L.end()      · L.hide() · L.dispose()
 */
import { BEACON_CYCLE } from "./fleet-surface.js";

export const NGLOW = 72;
/** The three vehicles nearest to the camera, for whoever stands in their light: roof [x, y, z, way to the front], forward [x, y, z, headlamps], colour of the beacons now. */
export const BEATS = { uBeatAt: { value: new Float32Array(12) }, uBeatTo: { value: new Float32Array(12) }, uBeatCol: { value: new Float32Array(9) } };
export const BEATS_GLSL = `uniform vec4 uBeatAt[3];
uniform vec4 uBeatTo[3];
uniform vec3 uBeatCol[3];
/** Light on a surface of colour c at wp; band 0 to 1: cloth that throws light back to where it came from. */
vec3 beatLight(vec3 wp, vec3 n, vec3 c, float band) {
  vec3 sum = vec3(0.0), eye = normalize(cameraPosition - wp);
  for (int i = 0; i < 3; i++) {
    if (uBeatAt[i].w <= 0.0) continue;
    vec3 l = uBeatAt[i].xyz - wp; float d = max(dot(l, l), 0.5);
    float along = dot(l, uBeatTo[i].xyz), open = smoothstep(0.85, 1.05, max(length((l - along * uBeatTo[i].xyz).xz), abs(along) - uBeatAt[i].w + 0.55)); // none through the roof on those in the cab
    l *= inversesqrt(d);
    vec3 h = uBeatAt[i].xyz + uBeatTo[i].xyz * uBeatAt[i].w - vec3(0.0, 1.1, 0.0) - wp; float f = max(dot(h, h), 1.0); h *= inversesqrt(f);
    float cone = smoothstep(0.78, 0.96, dot(-h, uBeatTo[i].xyz)) * uBeatTo[i].w * min(1.0, 70.0 / f);
    sum += open * uBeatCol[i] * (c * (1.1 * max(0.0, dot(n, l) * 0.8 + 0.2)) + band * (0.16 + 0.9 * smoothstep(0.88, 0.995, dot(l, eye)))) / (1.0 + 0.045 * d);
    sum += vec3(1.0, 0.95, 0.86) * cone * (c * (0.9 * max(0.0, dot(n, h))) + band * 0.5 * smoothstep(0.88, 0.995, dot(h, eye)));
  }
  return sum;
}
`;
const BLUE = 0, AMBER = 1, SLOTS = 10; // as many vehicles as the fleet has
/** The two nets: knots across and along, where they begin and how far apart the knots are [m]. Even numbers of meshes, so that every second line is a net of its own. */
const NETS = [{ nx: 5, nz: 11, x: -4.8, z: 0, dx: 2.4, dz: 2.6 }, { nx: 11, nz: 11, x: -6.5, z: -6.5, dx: 1.3, dz: 1.3 }], KNOTS = NETS.map((q) => q.nx * q.nz), EACH = KNOTS[0] + KNOTS[1];
function netGeometry(T) {
  const at = [], tri = [];
  for (let s = 0; s < SLOTS; s++) for (let k = 0; k < 2; k++) {
    const q = NETS[k], o = at.length / 3;
    for (let j = 0; j < q.nz; j++) for (let i = 0; i < q.nx; i++) {
      at.push(q.x + i * q.dx, q.z + j * q.dz, s * 2 + k);
      if (i && j) { const d = o + j * q.nx + i, c = d - 1, b = d - q.nx, a = b - 1; tri.push(a, c, b, b, c, d); }
    }
  }
  const g = new T.BufferGeometry(), p = new T.BufferAttribute(new Float32Array(at.length), 3); p.setUsage(T.DynamicDrawUsage);
  g.setAttribute("position", p); g.setAttribute("aAt", new T.BufferAttribute(new Float32Array(at), 3)); g.setIndex(tri);
  return g;
}
/** Per vehicle: middle of the left headlamp; lamps [x, y, z, colour, slot 0 left, 1 right, 2 all]; boxes [half width, y from, to, z from, to] a lamp can hide behind. */
export const LAMPS = {
  firePickup: { head: [0.72, 0.92, 2.56], lamps: [[0.33, 1.91, -0.02, BLUE, 0], [-0.33, 1.91, -0.02, BLUE, 1], [0.62, 1.93, -1.13, BLUE, 1], [-0.62, 1.93, -1.13, BLUE, 0], [0.23, 0.87, 2.68, BLUE, 0], [-0.23, 0.87, 2.68, BLUE, 1]], hide: [[0.80, 0.5, 1.80, -1.05, 0.60], [0.95, 0.4, 1.14, -2.62, 2.50]] },
  medicalCar: { head: [0.63, 0.76, 2.32], lamps: [[0.31, 1.87, -0.18, BLUE, 0], [-0.31, 1.87, -0.18, BLUE, 1], [0.33, 0.58, 2.47, BLUE, 0], [-0.33, 0.58, 2.47, BLUE, 1]], hide: [[0.80, 0.5, 1.66, -2.05, 0.60], [0.94, 0.3, 1.02, -2.32, 2.28]] },
  ambulance: { head: [0.68, 0.92, 2.84], lamps: [[0.57, 2.70, 0.92, BLUE, 0], [-0.57, 2.70, 0.92, BLUE, 1], [0.72, 2.40, -3.04, BLUE, 1], [-0.72, 2.40, -3.04, BLUE, 0], [0.36, 0.60, 3.03, BLUE, 0], [-0.36, 0.60, 3.03, BLUE, 1], [1.03, 2.30, 0.55, BLUE, 0], [-1.03, 2.30, 0.55, BLUE, 1], [1.03, 2.30, -2.45, BLUE, 0], [-1.03, 2.30, -2.45, BLUE, 1]], hide: [[0.97, 0.4, 2.56, -2.94, 1.40], [0.95, 0.4, 1.34, 1.30, 2.76]] },
  rescueTruck: { head: [0.71, 0.92, 3.16], lamps: [[0.54, 2.45, 1.32, BLUE, 0], [-0.54, 2.45, 1.32, BLUE, 1], [0.98, 2.83, -3.13, BLUE, 1], [-0.98, 2.83, -3.13, BLUE, 0], [0.98, 2.83, 0.80, BLUE, 0], [-0.98, 2.83, 0.80, BLUE, 1], [0.36, 0.60, 3.35, BLUE, 0], [-0.36, 0.60, 3.35, BLUE, 1]], hide: [[1.12, 0.5, 2.74, -3.20, 0.96], [0.94, 0.5, 2.30, 0.96, 2.10], [0.95, 0.4, 1.34, 2.0, 3.10]] },
  craneFlatbed: { head: [0.79, 0.70, 4.36], lamps: [[0.45, 2.89, 3.30, AMBER, 0], [-0.45, 2.89, 3.30, AMBER, 1], [0, 2.86, 2.46, AMBER, 2], [0.40, 1.44, 4.30, AMBER, 0], [-0.40, 1.44, 4.30, AMBER, 1]], hide: [[1.10, 0.6, 2.68, 2.35, 4.18], [1.18, 0.85, 1.08, -4.25, 2.30], [1.15, 1.0, 1.88, 1.60, 1.70]] },
};
const N4 = new Float64Array(4), MEDICAL = [0, 0.45, 1.08];
/** Does the line from a lamp to the camera pass through the vehicle itself? */
function hidden(boxes, x, y, z, cx, cy, cz) {
  for (let k = 0; k < boxes.length; k++) {
    const b = boxes[k]; let a = 0.004, t = 1;
    for (let q = 0; q < 3 && a <= t; q++) {
      const lo = q ? b[q * 2 - 1] : -b[0], hi = q ? b[q * 2] : b[0], p = q === 0 ? x : q === 1 ? y : z, d = (q === 0 ? cx : q === 1 ? cy : cz) - p;
      if (Math.abs(d) < 1e-6) { if (p < lo || p > hi) t = -1; continue; }
      const u = (lo - p) / d, w = (hi - p) / d; a = Math.max(a, Math.min(u, w)); t = Math.min(t, Math.max(u, w));
    }
    if (a < t) return true;
  }
  return false;
}

export class RescueLights {
  constructor(T) {
    this.T = T; this.night = 0; this.time = 0; this.dt = 0; this.n = 0; this.m = 0; this.cam = new T.Vector3(); this.fwd = new T.Vector3(0, 0, 1); this._e = new T.Matrix4(); this.seen = new Map();
    this.glows = new T.InstancedMesh(new T.PlaneGeometry(1, 1), new T.ShaderMaterial({
      transparent: true, depthWrite: false, blending: T.AdditiveBlending,
      vertexShader: "varying vec2 vP;\nvarying vec3 vCol;\nvoid main() { vP = uv * 2.0 - 1.0; vCol = instanceColor; gl_Position = projectionMatrix * viewMatrix * instanceMatrix * vec4( position, 1.0 ); }",
      fragmentShader: "varying vec2 vP;\nvarying vec3 vCol;\nvoid main() { float r = 1.0 - min( 1.0, length( vP ) ); gl_FragColor = vec4( vCol * ( r * r * ( 0.35 + 0.65 * r ) + 1.6 * pow( r, 9.0 ) ), 1.0 ); }",
    }), NGLOW);
    // light on the ground multiplies what lies there, so the road keeps its grain. Two nets for each vehicle follow the ground in steps of 1.3 to 2.6 m: the headlamps' ahead, the beacons' all round.
    this.tint = Array.from({ length: SLOTS * 2 }, () => new T.Vector3());
    this.pools = new T.Mesh(netGeometry(T), new T.ShaderMaterial({
      uniforms: { uTint: { value: this.tint } }, transparent: true, depthWrite: false, blending: T.CustomBlending, blendSrc: T.DstColorFactor, blendDst: T.OneFactor, blendSrcAlpha: T.ZeroFactor, blendDstAlpha: T.OneFactor,
      vertexShader: `#define NETS ${SLOTS * 2}
attribute vec3 aAt;
uniform vec3 uTint[ NETS ];
varying vec2 vAt;
varying vec3 vCol;
varying float vKind;
void main() {
  int net = int( aAt.z + 0.5 ); vAt = aAt.xy; vCol = uTint[ net ]; vKind = mod( aAt.z, 2.0 );
  // the same point of the picture, but as near as if the ground were a hand higher (round the vehicle less, or its tyres would be lit from outside): small bumps between the knots do not cut the light
  vec3 p = position, d = cameraPosition - p; p += d * min( 0.12, ( vKind < 0.5 ? 0.10 : 0.025 ) / max( d.y, 0.4 ) );
  gl_Position = dot( vCol, vec3( 1.0 ) ) > 0.0 ? projectionMatrix * viewMatrix * vec4( p, 1.0 ) : vec4( 2.0, 2.0, 2.0, 1.0 );
}`,
      fragmentShader: `varying vec2 vAt;
varying vec3 vCol;
varying float vKind;
// dipped beam: a bright patch from a few metres ahead, wide on the near side, cut off some twenty metres out
float lobe( float s ) { float w = 0.50 + 0.105 * vAt.y, d = ( vAt.x - s * ( 0.70 + 0.030 * vAt.y ) ) / w; return exp( - d * d ); }
void main() {
  float a;
  if ( vKind < 0.5 ) { float z = vAt.y; a = ( lobe( 1.0 ) + lobe( - 1.0 ) ) * smoothstep( 0.6, 5.0, z ) * ( 1.0 - smoothstep( 15.0, 25.0, z ) ) / ( 1.0 + z * z * 0.0045 ) * ( 1.0 - smoothstep( 2.6, 4.7, abs( vAt.x ) ) ); }
  else { float r = length( vAt ); a = smoothstep( 0.9, 1.9, r ) * ( 1.0 - smoothstep( 2.0, 6.4, r ) ); a *= a; }
  gl_FragColor = vec4( vCol * a, 0.0 );
}`,
    }));
    this.laid = new Float64Array(SLOTS * 4).fill(NaN); this.moved = false;
    for (const m of [this.glows, this.pools]) {
      m.frustumCulled = m.visible = m.castShadow = m.receiveShadow = m.matrixAutoUpdate = false;
      m.userData.skipShadowCast = m.userData.hasAtmo = true;
    }
    this.glows.setColorAt(0, new T.Color(0, 0, 0)); this.glows.count = 0; this.glows.instanceMatrix.setUsage(T.DynamicDrawUsage); this.glows.instanceColor.setUsage(T.DynamicDrawUsage);
    this.glows.name = "Rescue lamp glows"; this.glows.renderOrder = 6; this.pools.name = "Rescue light on the ground"; this.pools.renderOrder = 4.2; // over road paint, worn verges and tyre marks, under smoke
  }

  begin(cam, fwd, night, time, dt) { this.cam.copy(cam); this.fwd.copy(fwd); this.night = night; this.time = time; this.dt = dt; this.n = this.m = 0; for (const q of this.tint) q.set(0, 0, 0); this.beats = 0; BEATS.uBeatAt.value.fill(0); }

  /** Brightness of one beacon slot now, as the lens shows it. */
  flash(v, slot) {
    const ph = (this.time / BEACON_CYCLE + v.beacon.z + (slot === 1 ? 0.5 : 0)) % 1, twice = ph < 0.055 || (ph > 0.115 && ph < 0.17) ? 1 : 0, s = Math.min(1, ph / 0.12), o = Math.min(1, Math.max(0, (ph - 0.30) / 0.25));
    return (twice + (s * (1 - o) * 0.6 - twice) * v.beacon.y) * v.beacon.x * (1 - v.fade);
  }

  add(v, ground) {
    const G = LAMPS[v.kind]; if (!G || v.fade > 0.9) return;
    const e = v.body.elements, dx = this.cam.x - e[12], dy = this.cam.y - e[13], dz = this.cam.z - e[14], far = Math.hypot(dx, dz), night = this.night;
    const cx = dx * e[0] + dy * e[1] + dz * e[2], cy = dx * e[4] + dy * e[5] + dz * e[6], cz = dx * e[8] + dy * e[9] + dz * e[10]; // the camera in the vehicle's axes
    let S = this.seen.get(v.index); if (!S) this.seen.set(v.index, S = new Float32Array(G.lamps.length + 2));
    const soft = Math.min(1, this.dt * 11);
    let blue = 0, amber = 0;
    for (let k = 0; k < G.lamps.length; k++) {
      const L = G.lamps[k], a = this.flash(v, L[4]);
      if (L[3] === BLUE) blue = Math.max(blue, a); else amber = Math.max(amber, a);
      S[k] += ((hidden(G.hide, L[0], L[1], L[2], cx, cy, cz) ? 0 : 1) - S[k]) * soft;
      const s = S[k] * a * (0.42 + 0.9 * night), low = L[1] < 1.5 ? (cz > L[2] ? 0.7 : 0) : 1;
      if (s * low < 0.02) continue;
      if (L[3] === BLUE) this._glow(e, L, 0.62 + 0.16 * night, 0.10 * s * low, 0.34 * s * low, 1.7 * s * low); else this._glow(e, L, 0.60 + 0.16 * night, 1.6 * s * low, 0.66 * s * low, 0.06 * s * low);
    }
    const h = v.lamps.x * (1 - v.fade), H = G.head;
    if (h > 0.05) for (let s = 1; s >= -1; s -= 2) {
      N4[0] = s * H[0]; N4[1] = H[1]; N4[2] = H[2]; const d = Math.hypot(cx - N4[0], cy - N4[1], cz - N4[2]) || 1, f = (cz - N4[2]) / d; if (f <= 0.05) continue;
      const a = h * f * f * (0.22 + 0.95 * night); this._glow(e, N4, 0.55 + 0.35 * night, a, a * 0.95, a * 0.85);
    }
    const dim = night * (1 - Math.min(1, Math.max(0, (far - 90) / 40))), s = v.index; if (dim < 0.03 || !(s < SLOTS)) return;
    const b = blue * dim, a = amber * dim, head = this.tint[s * 2], beat = this.tint[s * 2 + 1];
    if (h > 0.05) head.set(7.4 * h * dim, 7.0 * h * dim, 6.0 * h * dim);
    if (b + a > 0.02) beat.set(0.25 * b + 4.2 * a, 0.9 * b + 1.7 * a, 5.6 * b + 0.12 * a);
    if (h > 0.05 || b + a > 0.02) this._beat(e, far, H[2], h * dim, beat);
    if (h > 0.05 || b + a > 0.02) { this.m++; this._lay(v, ground, s, H[2]); }
  }

  /** The medical warning light of a crashed car, before the cockpit: blue, twice a second, for everybody who comes to help. e: the car's world matrix. */
  medical(e, seed = 0) {
    const ph = (this.time * 2 + seed) % 1, a = ph < 0.42 ? 1 : Math.max(0, 1 - (ph - 0.42) / 0.10); if (a < 0.02) return;
    const s = a * (0.5 + 0.8 * this.night); this._glow(e, MEDICAL, 0.30 + 0.08 * this.night, 0.12 * s, 0.44 * s, 2.3 * s);
  }

  _beat(e, far, front, head, colour) {
    const D = this._far ??= new Float64Array(3); let k = this.beats;
    if (k > 2) { k = D[0] > D[1] ? (D[0] > D[2] ? 0 : 2) : D[1] > D[2] ? 1 : 2; if (D[k] <= far) return; } else this.beats++;
    D[k] = far; const A = BEATS.uBeatAt.value, F = BEATS.uBeatTo.value, C = BEATS.uBeatCol.value, o = k * 4;
    A[o] = e[4] * 2 + e[12]; A[o + 1] = e[5] * 2 + e[13]; A[o + 2] = e[6] * 2 + e[14]; A[o + 3] = front;
    F[o] = e[8]; F[o + 1] = e[9]; F[o + 2] = e[10]; F[o + 3] = head;
    C[k * 3] = colour.x; C[k * 3 + 1] = colour.y; C[k * 3 + 2] = colour.z;
  }

  _glow(e, L, size, r, g, b) {
    if (this.n >= NGLOW) return;
    const x = e[0] * L[0] + e[4] * L[1] + e[8] * L[2] + e[12], y = e[1] * L[0] + e[5] * L[1] + e[9] * L[2] + e[13], z = e[2] * L[0] + e[6] * L[1] + e[10] * L[2] + e[14], fw = this.fwd, dx = this.cam.x - x, dy = this.cam.y - y, dz = this.cam.z - z, d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
    // in front of its own housing by more than its own size, but no bigger for it: only what stands before the vehicle can cut it
    const near = Math.min(0.75, d * 0.3) / d, s = size * (1 + Math.min(2, d * 0.010)) * (1 - near), m = this._e.elements, l = Math.hypot(fw.x, fw.z) || 1, rx = -fw.z / l, rz = fw.x / l;
    m[0] = rx * s; m[1] = 0; m[2] = rz * s; m[3] = 0; m[4] = -rz * fw.y * s; m[5] = (rz * fw.x - rx * fw.z) * s; m[6] = rx * fw.y * s; m[7] = 0; m[8] = -fw.x; m[9] = -fw.y; m[10] = -fw.z; m[11] = 0;
    m[12] = x + dx * near; m[13] = y + dy * near; m[14] = z + dz * near; m[15] = 1;
    this.glows.setMatrixAt(this.n, this._e); this.glows.instanceColor.setXYZ(this.n++, r, g, b);
  }

  /** Lays both nets of a vehicle on the ground, only when it has moved; while it drives every second knot is asked for and the rest lies between them. */
  _lay(v, ground, slot, from) {
    const o = slot * 4, L = this.laid, still = Math.hypot(v.x - L[o], v.z - L[o + 1]) + 6 * Math.abs(v.yaw - L[o + 2]) < 0.01; if (still && L[o + 3] === 1) return;
    const every = still ? 1 : 2; L[o] = v.x; L[o + 1] = v.z; L[o + 2] = v.yaw; L[o + 3] = every;
    const s = Math.sin(v.yaw), c = Math.cos(v.yaw), p = this.pools.geometry.attributes.position.array; let at = slot * EACH; this.moved = true;
    for (let k = 0; k < 2; k++) {
      const q = NETS[k], X = q.nx * 3;
      for (let j = 0; j < q.nz; j++) for (let i = 0; i < q.nx; i++) {
        const x = q.x + i * q.dx, z = q.z + j * q.dz + (k ? 0 : from), n = (at + j * q.nx + i) * 3; p[n] = v.x + x * c + z * s; p[n + 2] = v.z - x * s + z * c;
        if (i % every === 0 && j % every === 0) p[n + 1] = ground(p[n], p[n + 2]) + 0.02;
      }
      if (every === 2) for (let j = 0; j < q.nz; j++) for (let i = 0; i < q.nx; i++) {
        const n = (at + j * q.nx + i) * 3 + 1, a = i % 2 ? 3 : 0, b = j % 2 ? X : 0; if (a || b) p[n] = (p[n - a - b] + p[n + a + b]) / 2;
      }
      at += KNOTS[k];
    }
  }

  /** @returns how many draws it takes */
  end() {
    const g = this.glows; g.count = this.n; g.visible = this.n > 0; if (this.n) g.instanceMatrix.needsUpdate = g.instanceColor.needsUpdate = true;
    this.pools.visible = this.m > 0; if (this.moved) { this.pools.geometry.attributes.position.needsUpdate = true; this.moved = false; }
    return (this.n > 0) + (this.m > 0);
  }
  /** One small piece of each in front of the camera while the game loads, so that their programs are built then. */
  prewarm(on, x, y, z) {
    const p = this.pools.geometry.attributes.position; for (const q of this.tint) q.setScalar(on ? 0.01 : 0);
    if (on) { this.laid.fill(NaN); for (let i = 0; i < p.count; i++) p.setXYZ(i, x + (i % 5) * 0.004, y + (i % 3) * 0.004, z); p.needsUpdate = true; }
    this.pools.visible = !!on;
  }
  hide() { this.glows.visible = this.pools.visible = false; BEATS.uBeatAt.value.fill(0); }
  dispose() { for (const m of [this.glows, this.pools]) { m.removeFromParent(); m.geometry.dispose(); m.material.dispose(); } this.glows.dispose(); }
}
