// The water behind every car on a wet road: hundreds of soft puffs that are thrown up by the tyres, lose their speed,
// grow, drift off with the wind and hang there for a second or two. The processor writes a puff down once, when it is
// born; where it is later is worked out by the graphics card. postprocess.js draws them at half size, behind and in
// front of what stands in the picture, and lays them over it.
import * as THREE from "../vendor/three.module.js";
import { WORLD_ATMO } from "./lighting.js";

/** Only the pass in postprocess.js looks at this layer. */
export const SPRAY_LAYER = 27;
const REFLECT_CAR_LAYER = 28; // the wet road and the mirrors of the car show it too
export const MAX_SPRAY = 8192;
const PER_METRE = 5; // puffs a car lays down
const SLOWEST = 7; // m/s: below it the tyres only push the water aside
const SEED_WAY = 55; // metres of wake a car already has when the picture cuts to it at speed

const VERT = /* glsl */ `
attribute vec4 aBorn; // where, when
attribute vec4 aMove; // speed at birth, how long it lasts
attribute vec4 aLook; // width at birth and at the end, cover, a random number
attribute vec4 aKind; // height of the road, drag, share of the rear lamp in it, 1 = from the player's own car
uniform float uTime;
uniform vec3 uWind;
uniform mat4 uOwnCar; // from the world to the player's car, while a camera rides behind it
uniform float uOwnSpare; // how much of its spray that camera is spared before the car itself
uniform vec3 uSkyHorizonColor;
uniform vec3 uSkyTopColor;
uniform vec3 uFogColor;
uniform vec3 uSunDir;
uniform float uSunDisc;
uniform vec3 uSunGlowColor;
uniform vec3 uHeadlightPos;
uniform vec3 uHeadlightDir;
uniform float uHeadlightInt;
uniform vec3 uNearestPolePos;
uniform vec3 uNearestPoleColor;
uniform float uNearestPoleInt;
uniform highp sampler2D uCircuitLightMap;
uniform vec4 uCircuitBounds;
uniform float uNightLampStrength;
varying vec2 vAt;
varying vec2 vNoise;
varying vec4 vColor;
varying vec3 vDepth; // distance, depth of the puff, height above the road
varying float vAge;
varying vec3 vFine; // where in the grain of the drops, how much of it shows
varying vec4 vSpare; // own spray before the lens: where it is, seen from the car, and how much of it the car is spared
void main() {
  float age = uTime - aBorn.w, u = age / aMove.w;
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  if (age < 0.0 || u >= 1.0) return;
  // Drag takes the speed off it until it only goes with the wind
  float gone = (1.0 - exp(-aKind.y * age)) / aKind.y;
  vec3 at = aBorn.xyz + aMove.xyz * gone + uWind * (age - gone);
  float seed = aLook.w * 6.2832;
  at.xz += vec2(cos(seed + age * 1.9), sin(seed * 1.7 + age * 1.6)) * 0.30 * age;
  float size = mix(aLook.x, aLook.y, pow(u, 0.55));
  at.y = max(at.y, aKind.x + size * 0.18);
  vec4 view = viewMatrix * vec4(at, 1.0);
  float far = -view.z;
  // One the camera flies through must not cover the whole picture in a single step
  float near = smoothstep(0.30, 1.15, far / size) * smoothstep(0.6, 2.6, far);
  float cover = aLook.z * smoothstep(0.0, 0.025 * aLook.x, age) * pow(1.0 - u, 1.25) * near;
  if (cover < 0.003) return;
  // Young water still flies in streaks, a cloud has no direction
  vec2 along = (viewMatrix * vec4(aMove.xyz, 0.0)).xy;
  float young = exp(-5.0 * age) * smoothstep(0.5, 3.0, length(along));
  vec2 any = vec2(cos(seed + (aLook.w - 0.5) * 1.4 * age), sin(seed + (aLook.w - 0.5) * 1.4 * age));
  vec2 axis = normalize(mix(any, along / max(length(along), 1e-3), young) + 1e-4);
  vec2 corner = position.xy * 2.0;
  vec2 lean = axis * corner.x * (1.0 + 0.9 * young) + vec2(-axis.y, axis.x) * corner.y * (1.0 - 0.25 * young);
  view.xy += lean * size * 0.5;
  // The camera behind the player's car would only see its water: what rises between the two covers the road, hardly the car
  vec3 out3 = (vec4(lean * size * 0.5, 0.0, 0.0) * viewMatrix).xyz;
  vSpare = vec4((uOwnCar * vec4(at + out3, 1.0)).xyz, aKind.w * uOwnSpare);
  gl_Position = projectionMatrix * view;
  vAt = corner;
  vAge = u;
  vNoise = corner * (0.20 + 0.045 * size) + vec2(aLook.w * 7.13, aLook.w * 3.71 + age * 0.05);
  // Close to the tyre single drops still show, in threads along their way
  vFine = vec3(corner * vec2(0.55, 1.05) * (0.5 + size) + vec2(aLook.w * 5.3, aLook.w * 9.1), exp(-5.0 * age));
  float height = max(at.y - aKind.x + dot(vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]), vec3(0.0, 1.0, 0.0)) * lean.y * size * 0.5, 0.0);
  vDepth = vec3(far, 0.15 + size * 0.32, height);

  // The whole sky lights it from above, the dark road does not from below: white on top, grey at the foot
  float open = 0.42 + 0.58 * smoothstep(0.0, 3.0, height);
  vec3 sky = mix(uSkyHorizonColor, uSkyTopColor, 0.30);
  vec3 light = mix(vec3(dot(sky, vec3(0.30, 0.55, 0.15))), sky, 0.45) * (0.78 * open);
  vec3 toEye = normalize(cameraPosition - at), sun = normalize(uSunDir);
  float toSun = max(dot(-toEye, sun), 0.0);
  light += uSunGlowColor * (uSunDisc * smoothstep(-0.03, 0.12, sun.y) * open * (0.35 + 1.5 * pow(toSun, 5.0)));
  if (uHeadlightInt > 0.004) {
    vec3 from = at - uHeadlightPos;
    float way = length(from);
    light += vec3(0.96, 0.98, 1.06) * (uHeadlightInt * smoothstep(0.76, 0.96, dot(from / max(way, 0.1), normalize(uHeadlightDir)))
      * (1.0 - smoothstep(12.0, 48.0, way)) / (1.0 + way * way * 0.012));
  }
  if (uNearestPoleInt > 0.004) {
    float way2 = dot(uNearestPolePos - at, uNearestPolePos - at);
    light += uNearestPoleColor * (uNearestPoleInt * 0.55 * (1.0 - smoothstep(20.0, 68.0, sqrt(way2))) / (1.0 + way2 * 0.0032));
  }
  // Under the floodlights water in the air is lit wherever it hangs, behind every car: brighter than the night behind it
  if (uNightLampStrength > 0.004 && uCircuitBounds.z > 0.0) {
    vec2 lit = clamp((at.xz - uCircuitBounds.xy) * uCircuitBounds.zw, 0.002, 0.998);
    // Seen against its lamp it glows, seen with the lamp behind the camera it is a thin grey veil: not one even white cloud
    vec4 lamps = textureLod(uCircuitLightMap, lit, 0.0);
    vec3 from = vec3(lamps.g, abs(lamps.a), lamps.b);
    float oneSide = length(from), through = pow(max(dot(-toEye, from / max(oneSide, 1e-3)), 0.0), 3.0) * min(1.0, oneSide * 1.6);
    light += vec3(0.985, 0.985, 0.975) * (lamps.r * uNightLampStrength * open * (0.8 + 2.0 * through));
    cover *= 1.0 - 0.05 * min(1.0, uNightLampStrength * lamps.r * 4.0);
  }
  // The rear lamp glows in the first metres behind its car
  light += vec3(1.15, 0.05, 0.03) * (aKind.z * exp(-24.0 * age) * step(0.0, sin(uTime * 25.13)));
  float haze = clamp(1.0 - exp(-max(far - 35.0, 0.0) * 0.0022), 0.0, 0.88);
  vColor = vec4(mix(light, uFogColor, haze), cover);
}`;

const FRAG = /* glsl */ `
uniform sampler2D uNoise;
uniform highp sampler2D uDepth;
uniform vec4 uLens; // from depth to distance, and from this picture to the one of the depth; 0 = there is none
varying vec2 vAt;
varying vec2 vNoise;
varying vec4 vColor;
varying vec3 vDepth;
varying float vAge;
varying vec3 vFine;
varying vec4 vSpare;
uniform vec3 uOwnEye; // the camera, seen from the car
void main() {
  vec4 noise = texture2D(uNoise, vNoise);
  vec4 fine = texture2D(uNoise, vFine.xy);
  vec2 torn = vAt + ((noise.rg - 0.5) * 0.65 + (fine.gr - 0.5) * 0.16) * (1.0 - vAt * vAt); // no two are round
  float round = 1.0 - dot(torn, torn);
  if (round <= 0.0) discard;
  float body = round * round;
  // It tears at the edge first, and more so with age
  float cloud = smoothstep(0.10 + 0.22 * vAge, 0.95, body * 0.85 + (noise.r * 0.55 + noise.g * 0.30 + fine.r * 0.15) * 0.64 - 0.11);
  float a = vColor.a * body * mix(0.20, 1.60, cloud);
  float foot = smoothstep(0.0, 0.10, vDepth.z); // it ends softly on the road
  a *= mix(1.0, 0.62 + 0.80 * smoothstep(0.25, 0.78, fine.a * 0.6 + fine.r * 0.4), vFine.z);
  if (uLens.z > 0.0) {
    float d = texelFetch(uDepth, ivec2(gl_FragCoord.xy * uLens.z), 0).x * 2.0 - 1.0;
    float behind = 1.0 / max(uLens.x * d + uLens.y, 1e-6);
    a *= clamp((behind - vDepth.x) / vDepth.y + 0.35, 0.0, 1.0);
    foot = mix(0.92, 1.0, foot); // that already fades it there, and before a tyre it must reach down to the ground
    // What this pixel shows behind the water: is it a part of the car, or the road beside, below and behind it?
    if (vSpare.w > 0.0) {
      vec3 p = uOwnEye + (vSpare.xyz - uOwnEye) * behind / vDepth.x;
      a *= 1.0 - vSpare.w * smoothstep(-0.29, -0.16, p.y) * (1.0 - smoothstep(1.0, 1.25, max(abs(p.x), abs(p.z - 0.1) * 0.42)));
    }
  }
  a = min(a * foot, 0.92);
  if (a < 0.002) discard;
  gl_FragColor = vec4(vColor.rgb * (0.86 + 0.22 * noise.b + 0.06 * body), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  gl_FragColor = vec4(gl_FragColor.rgb * a, a);
}`;

const clamp01 = (x) => Math.max(0, Math.min(1, x));
const _at = new THREE.Vector3(), _fwd = new THREE.Vector3(), _side = new THREE.Vector3(), _one = new THREE.Vector3(1, 1, 1);

/** How much of a soaked road's water the tyres find in this rain (0 none .. 1 cloudburst). A road that only stays wet still gives a little. */
export const sprayShare = (rain) => Math.min(1, 0.16 + clamp01(rain));

export class WakeSpray {
  constructor(scene, noise) {
    this.scene = scene;
    this.time = 0;
    this._next = 0;
    this._dirty = 0;
    this._until = 0; // when the last puff is gone
    this._cars = new Map();
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]).map((v) => v * 0.5), 3));
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    this._parts = ["aBorn", "aMove", "aLook", "aKind"].map((name) => {
      const part = new THREE.InstancedBufferAttribute(new Float32Array(MAX_SPRAY * 4), 4).setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute(name, part);
      return part;
    });
    this._numbers = this._parts.map((part) => part.array);
    geo.instanceCount = 0;
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uNoise: { value: noise }, uDepth: { value: null }, uLens: { value: new THREE.Vector4() },
        uTime: { value: 0 }, uWind: { value: new THREE.Vector3() },
        uOwnCar: { value: new THREE.Matrix4() }, uOwnSpare: { value: 0 }, uOwnEye: { value: new THREE.Vector3() },
        ...Object.fromEntries(["uSkyHorizonColor", "uSkyTopColor", "uFogColor", "uSunDir", "uSunDisc", "uSunGlowColor", "uHeadlightPos",
          "uHeadlightDir", "uHeadlightInt", "uNearestPolePos", "uNearestPoleColor", "uNearestPoleInt", "uCircuitLightMap", "uCircuitBounds",
          "uNightLampStrength"].map((name) => [name, WORLD_ATMO[name]])),

      },
      vertexShader: VERT, fragmentShader: FRAG, transparent: true, depthWrite: false,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    });
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.name = "Wake spray";
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.renderOrder = 7;
    this.mesh.layers.enable(SPRAY_LAYER);
    this.mesh.layers.enable(REFLECT_CAR_LAYER);
    scene.add(this.mesh);
    scene.userData.wakeSpray = this.mesh;
    this.reset();
  }

  reset() {
    this.time = 0;
    this._next = this._dirty = this._until = 0;
    this._cars.clear();
    this._parts[0].array.fill(-1e6);
    for (const part of this._parts) { part.clearUpdateRanges(); part.needsUpdate = true; }
    this.mesh.geometry.instanceCount = 0;
    this.mesh.visible = false;
  }

  /** One puff that no one notices, so that its program and buffers exist before the race. */
  prewarm(on, x = 0, y = 0, z = 0) {
    this.reset();
    if (!on) return;
    this._put(x, y, z, 0, 0, 0, 0, 1e6, 0.03, 0.03, 0.05, 0.5, y - 1, 1, 0, 0);
    this._send();
  }

  _put(x, y, z, born, vx, vy, vz, life, size0, size1, cover, seed, road, drag, lamp, own) {
    const i = this._next * 4, [B, M, L, K] = this._numbers;
    B[i] = x; B[i + 1] = y; B[i + 2] = z; B[i + 3] = born;
    M[i] = vx; M[i + 1] = vy; M[i + 2] = vz; M[i + 3] = life;
    L[i] = size0; L[i + 1] = size1; L[i + 2] = cover; L[i + 3] = seed;
    K[i] = road; K[i + 1] = drag; K[i + 2] = lamp; K[i + 3] = own;
    this._next = (this._next + 1) % MAX_SPRAY;
    this._dirty++;
    this._until = Math.max(this._until, born + life);
  }

  _send() {
    const n = Math.min(this._dirty, MAX_SPRAY), geo = this.mesh.geometry;
    if (n) {
      const from = (this._next - n + MAX_SPRAY) % MAX_SPRAY, first = Math.min(n, MAX_SPRAY - from);
      for (const part of this._parts) {
        part.clearUpdateRanges();
        part.addUpdateRange(from * 4, first * 4);
        if (n > first) part.addUpdateRange(0, (n - first) * 4);
        part.needsUpdate = true;
      }
      geo.instanceCount = Math.max(geo.instanceCount, from + first);
      this._dirty = 0;
    }
    this.mesh.visible = this.time < this._until;
  }

  /**
   * The wake of one car over the way it has come since the last picture. `road`: height of the road under it,
   * `water`: 0..1, how much stands on the road there, `own`: the player's car.
   */
  trail(car, at, quaternion, road, water, dt, own = false) {
    let was = this._cars.get(car);
    if (!was) this._cars.set(car, was = { at: new THREE.Vector3(), speed: 0, left: 0, count: 0, seen: -1 });
    const way = was.seen >= 0 && this.time - was.seen < 0.2 ? was.at.distanceTo(at) : Infinity;
    was.seen = this.time;
    if (!(way < 12)) { // put somewhere else, or never seen before: the next picture tells how fast it is
      was.speed = -1;
      was.left = 0;
      was.at.copy(at);
      return;
    }
    const now = way / dt, first = was.speed < 0;
    was.speed = first ? now : was.speed + (now - was.speed) * Math.min(1, dt * 12);
    _fwd.set(0, 0, 1).applyQuaternion(quaternion);
    _side.set(1, 0, 0).applyQuaternion(quaternion);
    const speed = was.speed, fast = clamp01((speed - SLOWEST) / 48);
    if (speed > SLOWEST && water > 0.02 && _fwd.dot(_at.subVectors(at, was.at)) > 0) {
      const behind = first ? Math.min(SEED_WAY, speed * 1.6) : way;
      const total = was.left + behind * PER_METRE * (0.55 + 0.45 * clamp01(water)),
        n = Math.min(Math.floor(total), first ? 275 : 60); // thin water: fewer puffs, and each thinner
      was.left = total - Math.floor(total);
      const thick = water * Math.sqrt(water) * (0.35 + 0.65 * Math.sqrt(fast));
      for (let k = 0; k < n; k++) {
        const back = ((n - 1 - k + Math.random()) / n) * behind;
        const c = was.count++, gust = 1 + 0.16 * Math.sin(c * 0.057) + 0.16 * Math.sin(c * 0.021 + 2); // it never comes evenly
        this._throw(c, at, back, back / speed, speed, fast, thick * gust, road - _fwd.y * back, own ? 1 : 0);
      }
    }
    was.at.copy(at);
  }

  _throw(count, at, back, age, speed, fast, cover, road, own) {
    const r = Math.random, kind = count % 8, sign = kind === 1 || kind === 4 ? 1 : -1, born = this.time - age;
    let out, aft, up, carry, side, life, size0, size1, thick, drag, lamp = 0;
    if (kind === 7) { // front tyres: a low sheet out to the side, that the air drags back along the car
      out = (r() < 0.5 ? -1 : 1) * (0.86 + r() * 0.14); aft = -0.90 + 0.35 * r(); up = (0.8 + 1.5 * r()) * (0.5 + 0.6 * fast); carry = 0.50; side = out * (0.9 + 1.4 * r());
      life = 0.22 + 0.16 * r(); size0 = 0.22; size1 = 1.0 + 0.5 * fast; thick = 0.26; drag = 3;
    } else if (kind === 0 || kind === 3 || kind === 5) { // the cloud that stays: it climbs behind the rear wing and spreads
      out = (r() - 0.5) * 1.5; aft = 2.0 + r() * 0.8; up = (1.2 + 5.6 * r() * r()) * (0.35 + 0.95 * fast); carry = 0.20 + 0.28 * r();
      side = out * 0.7 + (r() - 0.5) * 2.4;
      life = (1.25 + 0.9 * r()) * (0.6 + 0.65 * fast); size0 = 0.7 + 0.6 * r(); size1 = 2.3 + 3.0 * r() * r() + 1.6 * fast; thick = 0.20 + 0.16 * r(); drag = 1.7 + 0.5 * r();
      lamp = Math.abs(out) < 0.4 ? 0.3 : 0;
    } else { // off the rear tyres: thick and in streaks
      out = sign * (0.84 + (r() - 0.5) * 0.3); aft = 1.52 + r() * 0.4; up = (1.6 + 4.2 * r()) * (0.45 + 0.75 * fast); carry = 0.30 + 0.25 * r();
      side = sign * (1.7 * r() - 0.8) + (r() - 0.5); // out and in: behind the car the two become one
      life = 0.42 + 0.30 * r(); size0 = 0.45 + 0.6 * r(); size1 = 1.9 + 1.5 * r(); thick = 0.56 + 0.18 * r(); drag = 2.6;
    }
    const high = kind === 7 ? 0.12 : kind === 0 || kind === 3 || kind === 5 ? 0.35 + 0.75 * r() : 0.05 + 0.24 * r();
    const run = -(aft + back);
    this._put(
      at.x + _fwd.x * run + _side.x * out, road + high, at.z + _fwd.z * run + _side.z * out, born,
      _fwd.x * speed * carry + _side.x * side, up, _fwd.z * speed * carry + _side.z * side, life,
      size0, size1, thick * cover, r(), road, drag, lamp, own,
    );
  }

  /** Once a picture, after the cars have been told of. `follow`: the player's car if `eye`, a camera, rides behind it. */
  update(dt, wind, follow = null, eye = null) {
    this.time += dt;
    const U = this.material.uniforms;
    U.uTime.value = this.time;
    U.uWind.value.copy(wind);
    U.uOwnSpare.value = follow ? 0.95 : 0;
    if (follow) {
      U.uOwnCar.value.compose(follow.position, follow.quaternion, _one).invert();
      U.uOwnEye.value.copy(eye.position).applyMatrix4(U.uOwnCar.value);
    }
    this._send();
  }
}
