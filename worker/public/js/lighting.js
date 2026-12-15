// Sky radiance and its filtered reflection probe share a single cloud field.
// The directional light is stabilized to the shadow texel grid. Lighting
// presets and clock interpolation have no effect on car physics.
import * as THREE from "../vendor/three.module.js";

const smoothstep = (u) => u * u * (3 - 2 * u);
const DEG = Math.PI / 180;

// Per-condition physical lighting, atmosphere, cloud & HDR post-process targets.
const COND = {
  golden: {
    el: 14.5, az: 18, sunColor: 0xffc78b, sunInt: 4.8,
    hemiSky: 0xabc7ff, hemiGround: 0x484051, hemiInt: 0.67,
    skyTop: 0x184989, skyHorizon: 0xffbd85, skyBottom: 0x534449,
    glowC: 0xffc274, haze: .88, disc: 1.0,
    cloudCover: .43, cirrusCover: .67, cloudTint: 0xffcd9d, cloudShadow: 0x646076,
    stars: 0.0, wetness: 0.0, envInt: .85,
    fog: 0xe4b995, fogNear: 86, fogFar: 1050,
    exposure: 1.05, bloomStrength: .32, bloomThreshold: 1.15,
    head: 0.0, glow: 0.65, pole: 0.0,
  },
  midday: {
    el: 48, az: 61, sunColor: 0xfff3d9, sunInt: 4.72,
    hemiSky: 0xcfdfff, hemiGround: 0x454a55, hemiInt: .68,
    skyTop: 0x09529f, skyHorizon: 0xb5d8ff, skyBottom: 0x464444,
    glowC: 0xfff8ec, haze: 0.36, disc: 1.0,
    cloudCover: .41, cirrusCover: .45, cloudTint: 0xffffff, cloudShadow: 0x8899af,
    stars: 0.0, wetness: 0.0, envInt: .76,
    fog: 0xa3c3da, fogNear: 115, fogFar: 1120,
    exposure: .91, bloomStrength: .24, bloomThreshold: 1.23,
    head: 0.0, glow: 0.22, pole: 0.0,
  },
  overcast: {
    el: 50, az: 68, sunColor: 0xd8e1eb, sunInt: 0.68,
    hemiSky: 0xb4bec9, hemiGround: 0x353b42, hemiInt: 1.28,
    skyTop: 0x4c5866, skyHorizon: 0x95a0ab, skyBottom: 0x2d3238,
    glowC: 0xc8d0da, haze: 0.14, disc: 0.0,
    cloudCover: 0.86, cirrusCover: 0.25, cloudTint: 0xc9d0d8, cloudShadow: 0x505a66,
    stars: 0.0, wetness: 0.0, envInt: 0.90,
    fog: 0x9aa6b2, fogNear: 84, fogFar: 910,
    exposure: 1.02, bloomStrength: 0.26, bloomThreshold: 1.08,
    head: 0.14, glow: 0.50, pole: 0.14,
  },
  wet: {
    el: 44, az: 68, sunColor: 0xc6d5e6, sunInt: 0.88,
    hemiSky: 0x9ab0c7, hemiGround: 0x181e26, hemiInt: 1.24,
    skyTop: 0x303c4d, skyHorizon: 0x6c7c8d, skyBottom: 0x181e25,
    glowC: 0xb8c8da, haze: 0.22, disc: 0.0,
    cloudCover: 0.94, cirrusCover: 0.20, cloudTint: 0x95a5b5, cloudShadow: 0x2d3744,
    stars: 0.0, wetness: 1.0, envInt: 1.06,
    fog: 0x6e8094, fogNear: 54, fogFar: 825,
    exposure: 1.04, bloomStrength: 0.46, bloomThreshold: 0.96,
    head: 0.61, glow: 1.15, pole: 0.48,
  },
  night: {
    el: 18, az: 245, sunColor: 0xa1c4eb, sunInt: 0.66,
    hemiSky: 0x2c4674, hemiGround: 0x101824, hemiInt: 0.86,
    skyTop: 0x030712, skyHorizon: 0x1a2c49, skyBottom: 0x141b2c,
    glowC: 0x4b70aa, haze: 0.14, disc: 0.0,
    cloudCover: 0.26, cirrusCover: 0.30, cloudTint: 0x2a3f62, cloudShadow: 0x09101e,
    stars: 1.0, wetness: 0.0, envInt: 0.96,
    fog: 0x112032, fogNear: 90, fogFar: 680,
    exposure: 1.12, bloomStrength: 0.66, bloomThreshold: 0.82,
    head: 1.0, glow: 1.8, pole: 1.0,
  },
};

const AUTO = [
  [0.0, "night", -90],
  [4.5, "night", -20],
  [6.5, "golden", 18],
  [9.5, "midday", 55],
  [15.0, "midday", 115],
  [18.0, "golden", 160],
  [20.5, "night", 205],
  [24.0, "night", 270],
];

const ORDER = [null, "golden", "midday", "overcast", "wet", "night"];
const LABELS = {
  golden: "golden hour",
  midday: "midday",
  overcast: "overcast",
  wet: "wet",
  night: "night",
};

const DOME_R = 1400;
const SUN_DIST = 1320;
const SHADOW_HALF = 39;
const SHADOW_RES = 2048;
const SHADOW_TEXEL = (SHADOW_HALF * 2) / SHADOW_RES;

/** Soft radial gradient canvas texture for volumetric lamp / solar halation. */
function radialTex(stops) {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d");
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  for (const [t, col] of stops) grad.addColorStop(t, col);
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const DOME_VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  #ifndef BAKE_ENV
  gl_Position.z = gl_Position.w;
  #endif
}`;

// A repeating, scalar 64³ cloud field shared by all conditions. Bake the
// coarse octaves once. Hardware filtering interpolates between slices.
function cloudField() {
  const n = 64;
  const field = new Float32Array(n ** 3);
  let seed = 0x4083;
  for (const cells of [4, 8, 16, 32, 64]) {
    const lattice = new Float32Array(cells ** 3);
    for (let i = 0; i < lattice.length; ++i) {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      lattice[i] = seed / 4294967296;
    }
    const lo = new Int32Array(n), hi = new Int32Array(n), blend = new Float32Array(n);
    for (let i = 0; i < n; ++i) {
      const at = cells * i / n;
      lo[i] = Math.floor(at);
      hi[i] = (lo[i] + 1) % cells;
      blend[i] = smoothstep(at - lo[i]);
    }
    const weight = Math.pow(4 / cells, .88);
    let k = 0;
    for (let z = 0; z < n; ++z) for (let y = 0; y < n; ++y) {
      const a = (lo[z] * cells + lo[y]) * cells;
      const b = (lo[z] * cells + hi[y]) * cells;
      const c = (hi[z] * cells + lo[y]) * cells;
      const d = (hi[z] * cells + hi[y]) * cells;
      const v = blend[y], w = blend[z];
      for (let x = 0; x < n; ++x) {
        const u = blend[x], l = lo[x], r = hi[x];
        const z0 = (lattice[a+l]*(1-u) + lattice[a+r]*u)*(1-v)
          + (lattice[b+l]*(1-u) + lattice[b+r]*u)*v;
        const z1 = (lattice[c+l]*(1-u) + lattice[c+r]*u)*(1-v)
          + (lattice[d+l]*(1-u) + lattice[d+r]*u)*v;
        field[k++] += weight * (z0*(1-w) + z1*w);
      }
    }
  }
  const texture = new THREE.Data3DTexture(Uint8Array.from(field, x => Math.round(122 * x)), n, n, n);
  texture.format = THREE.RedFormat;
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.wrapS = texture.wrapT = texture.wrapR = THREE.RepeatWrapping;
  texture.needsUpdate = true;
  return texture;
}

// Traverse the lower cloud layer in world space. Curvature bounds the
// path near the horizon. Direct light attenuates through two points towards
// the sun while diffuse light cools the lower, optically thick portions.
const DOME_FRAG = /* glsl */ `
uniform highp sampler3D cloudNoise;
uniform vec3 topColor;
uniform vec3 horizonColor;
uniform vec3 bottomColor;
uniform vec3 fogColor;
uniform vec3 glowColor;
uniform vec3 cloudTint;
uniform vec3 cloudShadow;
uniform float glowAmount;
uniform float discVis;
uniform float cloudCover;
uniform float cirrusCover;
uniform float starVis;
uniform float uTime;
uniform float poleVis;
uniform vec3 sunDir;
varying vec3 vDir;

float field(vec3 p) {
  return textureLod(cloudNoise, p, 0.).r;
}
float cloudDensity(vec3 p, float h, float threshold) {
  float edge = 1.0 - smoothstep(0.16, 0.96, abs(h * 2.0 - 1.0));
  float coarse = field(p);
  if (coarse < threshold - .14) return 0.0;
  float detail = field(p*3.63 + vec3(.21,.62,.05));
  float edgeDetail = field(p*12.8 + vec3(.61,.31,.17));
  float v = coarse + .23*(detail-.50) + .108*(edgeDetail-.5);
  return smoothstep(threshold, threshold + .16, v - .145 * (1.0 - edge));
}

vec3 throughClouds(vec3 d, vec3 source, float sunCos, float solar) {
  const float radius = 84.0;
  const float base = 1.0;
  const float thickness = .295;
  float b = radius * max(d.y, 0.0);
  float begin = sqrt(b*b + base*(2.0*radius + base)) - b;
  float top = base + thickness;
  float end = sqrt(b*b + top*(2.0*radius + top)) - b;
  float threshold = .634 - cloudCover * .365;
  vec3 wind = vec3(uTime * .00068 + .407, .711, uTime * .00029 + .121);
  vec3 scale = vec3(.216,.286,.216);
  vec3 towardLight = sunDir * scale;
  float forward = pow(sunCos, 9.0);
  float haze = 1.0 - smoothstep(.018, .235, d.y);
  // Never obscure the luminous disk without also reducing direct lighting.
  threshold += .17 * solar * smoothstep(.955,.999,sunCos);
  float delta = (end - begin) / float(STEPS);
  // Interleave neighbouring rays to break up discrete layer contours.
  float first = .25 + .5 * fract(52.982 * fract(dot(gl_FragCoord.xy, vec2(.067111,.005837))));
  float transmittance = 1.0;
  vec3 scatter = vec3(0.0);
  for (int i = 0; i < STEPS; i++) {
    float t = begin + (float(i) + first) * delta;
    float height = (t * (d.y + t * .5 / radius) - base) / thickness;
    vec3 p = t * d * scale + wind;
    float density = cloudDensity(p, height, threshold);
    if (density < .001) continue;
    float local = field(p + towardLight * .091);
    float far = field(p + towardLight * .274);
    float optical = max(.0, local - threshold) * 5.3 + max(.0, far - threshold) * 2.9;
    float lit = exp(-optical * (1.26 - .96 * clamp(height,0.0,1.0)));
    float powder = .56 + .44 * (1.0 - exp(-density * 4.0));
    vec3 indirect = cloudShadow * (.62 + .6 * height);
    vec3 sunlit = cloudTint * lit * powder * (.56 + .76 * solar + forward * solar);
    vec3 rim = glowColor * solar * (1.0 - density) * (.45 + 1.7 * forward) * lit;
    float absorb = 1.0 - exp(-density * delta * 11.8);
    scatter += (indirect + sunlit + rim) * transmittance * absorb;
    transmittance *= 1.0 - absorb;
    if (transmittance < .012) break;
  }
  vec3 col = source * transmittance + scatter;
  return mix(col, source, haze * .78 + .08);
}

float hash21(vec2 p) {
  p = fract(p * vec2(234.34, 435.345));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}

float noise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float fbm4(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  const mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 4; i++) {
    v += a * noise2(p);
    p = rot * p * 2.03 + vec2(13.7, 7.1);
    a *= 0.5;
  }
  return v;
}

// Widen subpixel stars as render scale falls, conserving their energy.
float starPoint(float r, float pixel) {
  const float core2 = .12 * .12;
  float radius2 = core2 + .64 * pixel * pixel;
  return (1.0 - smoothstep(.015, min(.29, sqrt(radius2)), r)) * (core2 / radius2);
}

void main() {
  vec3 d = normalize(vDir);
  vec3 sDir = normalize(sunDir);
  float elev = clamp(d.y, 0.0, 1.0);
  float cosTheta = dot(d, sDir);
  float cosPos = max(cosTheta, .0);
  float sunAngular = 1.0 - cosTheta;
  float twilight = discVis * (1.0 - smoothstep(.25, .75, sDir.y));
  vec3 antiSolar = mix(horizonColor, vec3(.54,.59,.83), twilight * (1.0 - cosPos));
  float ramp = (1.0 - exp(-elev*4.6)) * .97;
  vec3 skyCol = mix(antiSolar, topColor, ramp);
  // Extra density at the horizon, especially when facing the low sun.
  skyCol += antiSolar * (.24 * exp(-elev*12.0));
  skyCol += glowColor * glowAmount * (pow(cosPos, 4.0) * .42 + pow(cosPos, 18.0) * .64
    + pow(cosPos, 110.0) * .88);
  if (discVis > 0.0) {
    float discMask = 1.0 - smoothstep(.000026, .000061, sunAngular);
    float corona = exp(-sunAngular * 680.0) * 1.6 + exp(-sunAngular * 115.0) * .6;
    skyCol += mix(glowColor, vec3(1,.91,.76), .42) * ((12.0 * discMask + corona) * discVis);
  }

  // Project stars stereographically so points stay round near the horizon.
  // Estimate the pixel footprint before branching on a star's location.
  vec2 starUv = d.xz / (1.0 + elev);
  float starPx = starVis > 0.01 ? length(dFdx(starUv)) : 0.0;
  if (starVis > 0.01 && d.y > 0.01) {
    float skyFade = smoothstep(0.01, 0.22, d.y);

    // Subtle Milky Way galactic band tilted across the sky
    vec3 mwAxis = normalize(vec3(0.42, 0.72, -0.55));
    float mwLat = abs(dot(d, mwAxis));
    float mwBand = exp(-mwLat * mwLat * 18.0);
    vec2 mwUv = d.xz / (d.y + 0.45) * 2.4;
    float mwDust = fbm4(mwUv + vec2(3.1, -1.7));
    float mwRift = smoothstep(0.32, 0.68, fbm4(mwUv * 2.1 + vec2(-2.4, 5.2)));
    skyCol += vec3(0.11, 0.16, 0.28) * (mwBand * mwDust * (0.45 + 0.55 * mwRift) * starVis * skyFade * 0.55);

    // Primary bright stars
    vec2 sp1 = starUv * 154.0;
    vec2 c1 = floor(sp1);
    vec2 f1 = fract(sp1) - 0.5;
    float h1 = hash21(c1);
    if (h1 > 0.978) {
      vec2 jit = vec2(hash21(c1 + 17.3) - 0.5, hash21(c1 + 41.9) - 0.5) * 0.42;
      float dist = length(f1 - jit);
      float mag = pow(max((h1 - 0.978) / 0.022, 1e-5), 1.4);
      float star = starPoint(dist, 154.0 * starPx) * (.22 + 1.42 * mag);
      float tw = 0.74 + 0.26 * sin(uTime * (2.0 + h1 * 4.5) + h1 * 91.0);
      vec3 sCol = mix(vec3(0.72, 0.85, 1.0), vec3(1.0, 0.90, 0.74), fract(h1 * 137.3));
      skyCol += sCol * (star * tw * starVis * skyFade * 1.45);
    }

    // Secondary fainter pinpoint stars
    vec2 sp2 = starUv * 264.0 + vec2(31.4, -19.2);
    vec2 c2 = floor(sp2);
    vec2 f2 = fract(sp2) - 0.5;
    float h2 = hash21(c2);
    if (h2 > 0.972) {
      vec2 jit = vec2(hash21(c2 + 9.7) - 0.5, hash21(c2 + 53.1) - 0.5) * 0.42;
      float star2 = starPoint(length(f2-jit), 264.0 * starPx);
      float tw2 = 0.80 + 0.20 * sin(uTime * 1.8 + h2 * 73.0);
      skyCol += vec3(0.78, 0.86, 1.0) * (star2 * tw2 * starVis * skyFade * 0.34);
    }

    // Crisp HDR Moon disc & lunar aureole at night
    float moonMask = 1.0 - smoothstep(0.00007,0.00011,sunAngular);
    float moonHalo = exp(-sunAngular * 220.0) * 0.65 + exp(-sunAngular * 24.0) * 0.14;
    skyCol += vec3(0.80, 0.89, 1.0) * ((moonMask * 2.6 + moonHalo) * starVis * skyFade);
  }

  // Sheared, high-altitude cloud wisps above the thicker lower layer.
  if (d.y > .01) {
    vec3 uv = vec3(d.xz, .5) / (d.y + .16) * vec3(.21,.12,.04);
    uv.x += uTime * .00071;
    uv.y += .055 * field(uv * 2.8);
    float wisps = smoothstep(.54,.76, field(uv) + .18 * (field(uv * 4.3) - .5));
    skyCol += cloudTint * (wisps * cirrusCover * smoothstep(.025,.26,d.y) * (.48 + .44 * cosPos));
    skyCol = throughClouds(d, skyCol, cosPos, discVis);
  }
  // Under a low ceiling suspended droplets soften the base of the clouds.
  float ceiling = 0.;
  #ifndef BAKE_ENV
  ceiling = smoothstep(.55,.94,cloudCover);
  #endif
  skyCol = mix(fogColor, skyCol, smoothstep(-.02,.15 + .115 * ceiling,d.y));

  #ifdef BAKE_ENV
  // At paint and puddle level the lower hemisphere is road and the
  // horizon is broken up by tree cover and trackside structures.
  float az = atan(d.z,d.x + .000001);
  float line = .016 + .17 * field(d * 1.22) + .072 * (field(d * 6.2) - .5);
  vec3 ground = mix(bottomColor * .64, fogColor * .18, smoothstep(-.2,.04,d.y));
  skyCol = mix(ground, skyCol, smoothstep(line - .014,line + .014,d.y));
  // Broaden the solar lobe enough to survive the prefiltered cube.
  skyCol += glowColor * discVis * pow(cosPos, 580.0) * 34.0;
  float lamps = pow(max(.5 + .5 * cos(az * 7.0), 0.0), 25.0);
  float ring = (d.y - .29) * 15.0;
  vec3 lampColor = mix(vec3(1,.81,.61), vec3(.81,.91,1), .5 + .5 * cos(az * 3.0));
  skyCol += lampColor * (lamps * exp(-ring*ring) * poleVis * 17.5);
  #endif
  gl_FragColor = vec4(max(skyCol,vec3(0.0)),1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

// The sky probe works all around the circuit. A stationary showroom or
// photo also gets the actual paddock, trees and track in the clear coat.
// The capture layer excludes cars, wheels, particles and the ghost, avoiding
// both self-reflections and sampling the texture being written.
const PROBE_LAYER = 29;
class PaintProbe {
  constructor(scene, car, dome) {
    this.dome = dome;
    this.origin = new THREE.Vector3();
    this.savedDome = new THREE.Vector3();
    this.cube = new THREE.WebGLCubeRenderTarget(256, { type: THREE.HalfFloatType });
    this.camera = new THREE.CubeCamera(.1, 2200, this.cube);
    this.camera.layers.set(PROBE_LAYER);
    const enable = object => object.layers.enable(PROBE_LAYER);
    enable(dome);
    for (const child of scene.children) {
      if (child.userData.updateSurface || child.userData.updateAmbience) child.traverse(enable);
    }
    scene.traverse(object => { if (object.isLight) enable(object); });
    this.coats = new Set();
    car.traverse(object => {
      const m = object.material;
      if (m?.isMeshPhysicalMaterial && m.clearcoat > 0 && !m.envMap) this.coats.add(m);
    });
  }

  apply(local) {
    if (this.active === local) return;
    this.active = local;
    // Both textures have the same filtered cube-UV layout. Changing the
    // map does not change the material shader or recompile the car.
    for (const m of this.coats) m.envMap = local ? this.filtered.texture : null;
  }

  capture(renderer, scene, sun, pmrem, position, envId) {
    if (this.envId === envId && this.origin.distanceToSquared(position) < .01) return;
    this.camera.position.copy(position);
    this.camera.position.y += .4;
    this.savedDome.copy(this.dome.position);
    const target = renderer.getRenderTarget();
    const face = renderer.getActiveCubeFace(), mip = renderer.getActiveMipmapLevel();
    const xr = renderer.xr.enabled, shadows = renderer.shadowMap;
    const auto = shadows.autoUpdate, pending = shadows.needsUpdate;
    const intensity = sun.shadow.intensity;
    try {
      // A moving car can leave a stale shadow in the previous frame's map.
      // Keep the key light, without baking that silhouette or issuing six
      // shadow passes. The normal view still gets its own pending update.
      shadows.autoUpdate = shadows.needsUpdate = false;
      sun.shadow.intensity = 0;
      this.dome.position.copy(this.camera.position);
      this.camera.update(renderer, scene);
      this.filtered = pmrem.fromCubemap(this.cube.texture, this.filtered);
      this.origin.copy(position);
      this.envId = envId;
    } finally {
      this.dome.position.copy(this.savedDome);
      sun.shadow.intensity = intensity;
      shadows.autoUpdate = auto;
      shadows.needsUpdate = pending;
      renderer.xr.enabled = xr;
      renderer.setRenderTarget(target, face, mip);
    }
  }

  dispose() {
    this.apply(false);
    this.filtered?.dispose();
    this.cube.dispose();
  }
}

// Bake diffuse irradiance from the panel positions and normals into each
// road, verge and kerb vertex. Drivers can see the next lit bend before
// the two nearby dynamic lights begin lighting the car there.
function bakeCircuitLight(scene, trackMats, sources, strength) {
  const {asphaltMat, grassMat, kerbMat} = trackMats;
  const receivers = new Set([asphaltMat, grassMat, kerbMat].filter(m => m?.isMeshStandardMaterial));
  if (!receivers.size) return;
  const point = new THREE.Vector3(), ray = new THREE.Vector3();
  scene.traverse(mesh => {
    if (!mesh.isMesh || !receivers.has(mesh.material)) return;
    const geometry = mesh.geometry;
    if (geometry.hasAttribute("apexPoleRGB")) return;
    mesh.updateWorldMatrix(true, false);
    const vertices = geometry.getAttribute("position");
    const rgb = new Uint8Array(vertices.count * 3);
    for (let i = 0; i < vertices.count; ++i) {
      point.fromBufferAttribute(vertices, i).applyMatrix4(mesh.matrixWorld);
      let r = 0, g = 0, b = 0;
      for (const source of sources) {
        ray.subVectors(point, source.pos);
        const d2 = ray.lengthSq();
        if (ray.y >= 0 || d2 >= 72*72) continue;
        const inv = 1 / Math.sqrt(d2);
        const beam = THREE.MathUtils.smoothstep(ray.dot(source.normal)*inv, .08, .86);
        const falloff = 1 - d2/(72*72);
        const spill = beam * (-ray.y * inv) * falloff*falloff * 1450 / (100 + d2);
        r += source.color.r * spill;
        g += source.color.g * spill;
        b += source.color.b * spill;
      }
      rgb[i*3] = Math.min(255, Math.round(64*r));
      rgb[i*3+1] = Math.min(255, Math.round(64*g));
      rgb[i*3+2] = Math.min(255, Math.round(64*b));
    }
    geometry.setAttribute("apexPoleRGB", new THREE.BufferAttribute(rgb, 3, true));
  });

  for (const mat of receivers) {
    const compile = mat.onBeforeCompile, key = mat.customProgramCacheKey();
    mat.customProgramCacheKey = () => key + "/circuit-spill";
    mat.onBeforeCompile = function(shader, renderer) {
      compile.call(this, shader, renderer);
      shader.uniforms.apexLampStrength = strength;
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", `#include <common>
          attribute vec3 apexPoleRGB;
          varying vec3 vApexPole;
          uniform float apexLampStrength;`)
        .replace("#include <begin_vertex>", `#include <begin_vertex>
          vApexPole = apexPoleRGB * (apexLampStrength * (255.0 / 64.0));`);
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vApexPole;")
        .replace("#include <lights_fragment_end>", `#include <lights_fragment_end>
          reflectedLight.directDiffuse += vApexPole * material.diffuseColor * RECIPROCAL_PI;`);
    };
  }
}

export class Lighting {
  /**
   * @param {THREE.Scene} scene
   * @param {THREE.Object3D} car player car group — headlights are parented to it.
   * @param {THREE.Material[]} glowMaterials materials whose emissiveIntensity tracks condition.
   * @param {THREE.WebGLRenderer|null} renderer optional — drives exposure, shadowMap & PMREM IBL.
   * @param {object|null} track optional track, enables the circuit floodlights.
   * @param {object|null} trackMats optional { asphaltMat, grassMat, kerbMat, updateSurface }.
   */
  constructor(scene, car, glowMaterials = [], renderer = null, track = null, trackMats = {}) {
    this.scene = scene;
    this.car = car;
    this.glow = glowMaterials || [];
    this.renderer = renderer;
    this.trackMats = trackMats || {};
    this.surfaceHooks = this.trackMats; // backwards-compat alias

    this.override = null; // null = auto (local clock)
    this.wetness = 0;
    this.conditionKey = "golden";
    this.currentExposure = COND.golden.exposure;
    this.bloomStrength = COND.golden.bloomStrength;
    this.bloomThreshold = COND.golden.bloomThreshold;

    this._t0 = performance.now();
    this._envCache = new Map();
    this._activeEnvId = -1;
    this._poleLampPos = [];
    this._poleLights = [];
    this._A = COND.golden;
    this._B = COND.golden;
    this._u = 0;

    if (renderer && renderer.shadowMap) {
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    }

    // ---- Key light + light-space texel-snapped 2048² shadow rig + hemisphere fill
    this.hemi = new THREE.HemisphereLight(0xffd0a6, 0x3b312b, 0.66);
    this.sun = new THREE.DirectionalLight(0xffb168, 3.15);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(SHADOW_RES, SHADOW_RES);
    const sc = this.sun.shadow.camera;
    sc.left = -SHADOW_HALF;
    sc.right = SHADOW_HALF;
    sc.top = SHADOW_HALF;
    sc.bottom = -SHADOW_HALF;
    sc.near = 10;
    sc.far = 360;
    sc.updateProjectionMatrix();
    this.sun.shadow.bias = -0.00009;
    this.sun.shadow.normalBias = 0.016;
    this.sun.shadow.radius = 1.5;
    scene.add(this.hemi, this.sun, this.sun.target);

    // ---- Upgraded dual wide + focused long-throw motorsport LED headlights
    this.heads = [];
    // Wide low-beam flood pair (illuminates kerbs, apexes & wide shoulders)
    for (const x of [-0.38, 0.38]) {
      const s = new THREE.SpotLight(0xfff5e4, 0, 110, 0.92, 0.94, 1.06);
      s.position.set(x, 0.36, 1.72);
      s.target.position.set(x * 6.8, -1.05, 32);
      car.add(s);
      car.add(s.target);
      this.heads.push(s);
    }
    // Focused long-throw high-beam center spot (cuts straight down 180 m straights)
    const highBeam = new THREE.SpotLight(0xeef7ff, 0, 185, 0.52, 0.95, 1.0);
    highBeam.position.set(0, 0.42, 1.88);
    highBeam.target.position.set(0, -0.75, 58);
    car.add(highBeam);
    car.add(highBeam.target);
    this.heads.push(highBeam);

    // Scratch math objects (zero per-frame allocations)
    this._c1 = new THREE.Color();
    this._c2 = new THREE.Color();
    this._cFog = new THREE.Color();
    this._dir = new THREE.Vector3(0, 1, 0);
    this._wUp = new THREE.Vector3(0, 1, 0);
    this._lRight = new THREE.Vector3();
    this._lUp = new THREE.Vector3();
    this._snapPos = new THREE.Vector3();
    this._focus = new THREE.Vector3();
    this._shadowDir = new THREE.Vector3();
    this._shadowCar = new THREE.Vector3();
    this._shadowPose = new THREE.Quaternion();
    this._shadowView = new THREE.Vector3();
    this._casterGroups = [];
    car.traverse(group => {
      if (group.isGroup) this._casterGroups.push({group, visible:group.visible});
    });

    this._buildSky();
    if (track) this._buildPoles();
    this._applyShadowFlags();

    if (!(scene.background instanceof THREE.Color)) scene.background = new THREE.Color();
    this.update();
    // Bake only the first requested sky, after the saved preset is applied.
    this._initPMREM();
  }

  _initPMREM() {
    if (!this.renderer || typeof THREE.PMREMGenerator !== "function") return;
    if (this.renderer.extensions && !this.renderer.extensions.has("EXT_color_buffer_float") &&
        !this.renderer.extensions.has("EXT_color_buffer_half_float")) return;
    try {
      this._pmrem = new THREE.PMREMGenerator(this.renderer);
      this._envScene = new THREE.Scene();
      const envSphere = new THREE.Mesh(
        new THREE.SphereGeometry(20, 32, 18),
        new THREE.ShaderMaterial({
          uniforms: this.domeUniforms,
          defines: { BAKE_ENV: 1, STEPS: 7 },
          vertexShader: DOME_VERT,
          fragmentShader: DOME_FRAG,
          side: THREE.BackSide,
          depthWrite: false,
        }),
      );
      this._envScene.add(envSphere);
    } catch {
      this._pmrem = null;
    }
  }

  // Context restoration recreates buffers from CPU data, but offscreen
  // textures have lost their pixels. Re-bake them on the next real frame.
  restoreContext() {
    this._probe?.dispose();
    this._probe = null;
    this._probeFailed = false;
    this.scene.environment = null;
    for (const target of this._envCache.values()) target.dispose();
    this._envCache.clear();
    this._autoEnvRT?.dispose();
    this._autoEnvRT = null;
    this._activeEnvId = -1;
    this._pmrem?.dispose();
    this._pmrem = null;
    this._initPMREM();
    this.sun.shadow.map?.dispose();
    this.sun.shadow.map = null;
    this.sun.shadow.needsUpdate = true;
  }

  /** Bake (or fetch cached) high-contrast PMREM IBL cubemap for PBR paint, metal & puddles. */
  _syncEnvMap(envId, isAuto) {
    if (!this._pmrem) return;
    if (envId === this._activeEnvId) return;
    this._activeEnvId = envId;
    if (!isAuto && this._envCache.has(envId)) {
      this.scene.environment = this._envCache.get(envId).texture;
      return;
    }
    let rt;
    try {
      rt = this._pmrem.fromScene(this._envScene, 0.013);
    } catch {
      // The sky, key light and hemispheric fill still work if HDR filtering
      // is unavailable. Avoid retrying the expensive probe every frame.
      this._pmrem.dispose();
      this._pmrem = null;
      return;
    }
    if (isAuto) {
      this._autoEnvRT?.dispose();
      this._autoEnvRT = rt;
    } else {
      this._envCache.set(envId, rt);
    }
    this.scene.environment = rt.texture;
  }

  _buildSky() {
    this.domeUniforms = {
      cloudNoise: { value: cloudField() },
      poleVis: { value: 0 },
      topColor: { value: new THREE.Color(0x1d428a) },
      horizonColor: { value: new THREE.Color(0xffa65c) },
      bottomColor: { value: new THREE.Color(0x262220) },
      fogColor: { value: new THREE.Color(0xdca06e) },
      glowColor: { value: new THREE.Color(0xffc478) },
      cloudTint: { value: new THREE.Color(0xffcfa0) },
      cloudShadow: { value: new THREE.Color(0x523c4e) },
      glowAmount: { value: 1.05 },
      discVis: { value: 1.0 },
      cloudCover: { value: 0.46 },
      cirrusCover: { value: 0.58 },
      starVis: { value: 0.0 },
      uTime: { value: 0.0 },
      sunDir: { value: new THREE.Vector3(0, 0.25, 0.97) },
    };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.domeUniforms,
      defines: { STEPS: 16 },
      vertexShader: DOME_VERT,
      fragmentShader: DOME_FRAG,
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: true,
    });
    this.dome = new THREE.Mesh(new THREE.SphereGeometry(DOME_R, 48, 24), mat);
    // Solid scenery masks the sky. Under low cloud the distant ridges are
    // composited into the same sky samples immediately after the dome pass.
    this._ranges = [];
    this.scene.traverse(mesh => {
      if (mesh.userData.setCloudCover) this._ranges.push(mesh.userData.setCloudCover);
    });
    this.dome.renderOrder = 900;
    this.dome.frustumCulled = false;
    this.scene.add(this.dome);

    // Subtle soft atmospheric lens veil sprite (primary crisp HDR solar disc
    // lives inside DOME_FRAG so clouds naturally occlude it with silver lining).
    this._haloTex = radialTex([
      [0, "rgba(255,255,255,0.52)"],
      [0.24, "rgba(255,250,238,0.16)"],
      [0.62, "rgba(255,244,224,0.03)"],
      [1, "rgba(255,240,210,0)"],
    ]);
    const discTex = radialTex([
      [0, "rgba(255,255,255,0.55)"],
      [0.42, "rgba(255,250,238,0.22)"],
      [1, "rgba(255,245,220,0)"],
    ]);
    const sprite = (map, scale) => {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({
        map, transparent: true, opacity: 1, blending: THREE.AdditiveBlending,
        depthWrite: false, fog: false, toneMapped: false,
      }));
      s.scale.set(scale, scale, 1);
      this.scene.add(s);
      return s;
    };
    this.sunDisc = sprite(discTex, 29);
    this.sunHalo = sprite(this._haloTex, 180);
  }

  // Reuse the terrain-checked masts from buildAmbience. Each panel supplies
  // a surface light and a camera-facing halo. Only the two nearest panels
  // need dynamic lights, and all halos share one instanced draw.
  _buildPoles() {
    const faces = this.scene.getObjectByName("Circuit floodlights");
    if (!faces?.isInstancedMesh || !faces.count) return;
    this.poleHeadMat = faces.material;
    faces.geometry.computeBoundingSphere();
    const center = faces.geometry.boundingSphere.center;
    const panelNormal = new THREE.Vector3().fromBufferAttribute(faces.geometry.getAttribute("normal"), 0);
    const m = new THREE.Matrix4();
    faces.updateWorldMatrix(true, false);
    const mat = new THREE.ShaderMaterial({
      uniforms: { strength: { value:0 }, panelNormal: { value:panelNormal } },
      vertexShader: /* glsl */ `
        uniform vec3 panelNormal;
        varying vec2 vUV;
        varying vec3 vLamp;
        void main() {
          vec4 p = modelViewMatrix * instanceMatrix * vec4(0.,0.,0.,1.);
          vUV = uv * 2.0 - 1.0;
          // The billboard faces the eye but the fixture does not. Dim
          // across the side and hide the glare behind its steel housing.
          vec3 normalEye = normalize(mat3(modelViewMatrix * instanceMatrix) * panelNormal);
          float facing = dot(normalEye, normalize(-p.xyz));
          vLamp = instanceColor * (1.0 - smoothstep(180., 600., -p.z))
                * smoothstep(-.08, .60, facing);
          p.xy += position.xy;
          gl_Position = projectionMatrix * p;
        }`,
      fragmentShader: /* glsl */ `
        uniform float strength;
        varying vec2 vUV;
        varying vec3 vLamp;
        void main() {
          float r2 = dot(vUV,vUV);
          float falloff = exp(-r2 * 6.0) * .12 + exp(-r2 * 42.) * .43;
          gl_FragColor = vec4(vLamp * strength * falloff,1.);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
      fog:false, transparent:true, depthWrite:false, blending:THREE.AdditiveBlending,
    });
    const halos = new THREE.InstancedMesh(new THREE.PlaneGeometry(16,16), mat, faces.count);
    halos.name = "Floodlight glow";
    for (let i = 0; i < faces.count; ++i) {
      faces.getMatrixAt(i,m);
      m.premultiply(faces.matrixWorld);
      const pos = center.clone().applyMatrix4(m);
      const color = new THREE.Color(i % 2 ? 0xdfedff : 0xffe7c6);
      // Set the source just in front of the panel, clear of its housing.
      const normal = panelNormal.clone().transformDirection(m);
      pos.addScaledVector(normal, .38);
      this._poleLampPos.push({pos, color, normal, distance:Infinity});
      halos.setMatrixAt(i, m.setPosition(pos));
      halos.setColorAt(i,color);
    }
    bakeCircuitLight(this.scene, this.trackMats, this._poleLampPos, mat.uniforms.strength);
    this.halos = halos;
    this.scene.add(halos);
    for (let k = 0; k < Math.min(2, faces.count); k++) {
      const lamp = new THREE.PointLight(0xffffff, 0, 65, 1.5);
      this.scene.add(lamp);
      this._poleLights.push(lamp);
    }
  }

  _lightPoles(p, brightness) {
    if (!this.halos) return;
    this.poleHeadMat.emissiveIntensity = brightness * 6.8;
    this.halos.material.uniforms.strength.value = brightness;
    this.halos.visible = brightness > .02;
    // An intensity of zero alone still keeps point lights in every shader.
    // Keep a constant count while driving through individual pools of light.
    for (const lamp of this._poleLights) lamp.visible = this.halos.visible;
    if (!this.halos.visible) {
      for (const lamp of this._poleLights) lamp.intensity = 0;
      return;
    }

    let first, second, third;
    for (const source of this._poleLampPos) {
      source.distance = source.pos.distanceTo(p);
      if (!first || source.distance < first.distance) {
        third = second; second = first; first = source;
      } else if (!second || source.distance < second.distance) {
        third = second; second = source;
      } else if (!third || source.distance < third.distance) {
        third = source;
      }
    }
    // Fade before swapping a light slot between adjacent roads at hairpins.
    for (let i = 0; i < this._poleLights.length; ++i) {
      const lamp = this._poleLights[i], source = i === 0 ? first : second;
      lamp.position.copy(source.pos);
      lamp.color.copy(source.color);
      const d = source.distance;
      const range = 1 - THREE.MathUtils.smoothstep(d, 23, 56);
      const swap = third ? THREE.MathUtils.smoothstep(third.distance - d, 0, 12) : 1;
      lamp.intensity = 280 * brightness * range * swap;
    }
  }

  _applyShadowFlags() {
    const lit = (m) => m && (m.isMeshLambertMaterial || m.isMeshStandardMaterial ||
      m.isMeshPhongMaterial || m.isMeshPhysicalMaterial);
    this.scene.traverse((o) => {
      if (!o.isMesh && !o.isInstancedMesh) return;
      const m = Array.isArray(o.material) ? o.material[0] : o.material;
      if (!lit(m) || m.transparent) return;
      o.receiveShadow = true;
      // Instanced mesh bounds describe a stand or a whole fence, while
      // geometry bounds describe just one tree or one post. Honour the
      // deliberate opt-out for scenery outside the shadow receiver area.
      if (o.userData.skipShadowCast) {
        o.castShadow = false;
        return;
      }
      const g = o.geometry;
      if (g) {
        if (!g.boundingSphere) g.computeBoundingSphere();
        if (g.boundingSphere && g.boundingSphere.radius < 55) o.castShadow = true;
      }
    });
  }

  // A still scene can reuse the same depth map as the sky drifts, the
  // dash refreshes and the exposure changes. Compare the unsnapped car
  // pose too: a short replay seek can stay inside one light-space texel.
  _scheduleShadows(idle, view) {
    const shadow = this.sun.shadow;
    if (!idle) {
      shadow.autoUpdate = true;
      return;
    }
    // Steering and camera options can hide the helmet or virtual wheel.
    // While dents settle Crumple re-skins all panels together.
    let changed = false;
    for (const entry of this._casterGroups) {
      if (entry.group.visible !== entry.visible) {
        changed = true;
        entry.visible = entry.group.visible;
      }
    }
    const version = this.car.userData.bodyMeshes?.[0]?.geometry.attributes.position.version;
    if (changed || version !== this._shadowVersion || shadow.autoUpdate || !shadow.map ||
        !this._shadowDir.equals(this._dir) || !this._shadowView.equals(view) ||
        !this._shadowCar.equals(this.car.position) || !this._shadowPose.equals(this.car.quaternion)) {
      shadow.needsUpdate = true;
      this._shadowVersion = version;
      this._shadowDir.copy(this._dir);
      this._shadowView.copy(view);
      this._shadowCar.copy(this.car.position);
      this._shadowPose.copy(this.car.quaternion);
    }
    shadow.autoUpdate = false;
  }

  _syncPaintProbe(parked, envId) {
    if (!parked || !this._pmrem || this._probeFailed) {
      this._probe?.apply(false);
      return;
    }
    try {
      this._probe ??= new PaintProbe(this.scene, this.car, this.dome);
      this._probe.capture(this.renderer, this.scene, this.sun, this._pmrem, this.car.position, envId);
      this._probe.apply(true);
    } catch {
      // Keep the sky IBL if the GPU cannot allocate a half-float cubemap.
      this._probe?.dispose();
      this._probe = null;
      this._probeFailed = true;
    }
  }

  /** L key: auto → golden hour → midday → overcast → wet → night → auto. */
  cycle() {
    this.override = ORDER[(ORDER.indexOf(this.override) + 1) % ORDER.length];
    this.update();
    return this.override ? LABELS[this.override] : "auto (local clock)";
  }

  hour() {
    const d = new Date();
    return d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600;
  }

  _f(k) {
    return this._A[k] + (this._B[k] - this._A[k]) * this._u;
  }

  _mix(k) {
    return this._c1.set(this._A[k]).lerp(this._c2.set(this._B[k]), this._u);
  }

  /**
   * Per-frame zero-allocation lighting, atmosphere, PMREM IBL, texel-snapped
   * shadow frustum, headlight, stadium floodlight & surface wetness update.
   */
  update(timeSec, cam = null, idle = false, parked = false) {
    const t = (typeof timeSec === "number" && Number.isFinite(timeSec))
      ? timeSec
      : (performance.now() - this._t0) * 0.001;

    let A, B, u, az, envId, isAuto, domKey;
    if (this.override && COND[this.override]) {
      A = B = COND[this.override];
      u = 0;
      az = A.az;
      envId = ORDER.indexOf(this.override);
      isAuto = false;
      domKey = this.override;
    } else {
      const h = this.hour();
      A = B = COND.night;
      u = 0;
      az = AUTO[0][2];
      domKey = "night";
      for (let i = 0; i + 1 < AUTO.length; i++) {
        if (h >= AUTO[i][0] && h < AUTO[i + 1][0]) {
          u = smoothstep((h - AUTO[i][0]) / (AUTO[i + 1][0] - AUTO[i][0]));
          A = COND[AUTO[i][1]];
          B = COND[AUTO[i + 1][1]];
          az = AUTO[i][2] + (AUTO[i + 1][2] - AUTO[i][2]) * u;
          domKey = u < 0.5 ? AUTO[i][1] : AUTO[i + 1][1];
          break;
        }
      }
      // Refresh auto PMREM at most once per ~20 seconds (numeric key = zero string GC)
      envId = 1000 + Math.floor(h * 180);
      isAuto = true;
    }

    this._A = A;
    this._B = B;
    this._u = u;

    this.conditionKey = domKey;
    this.wetness = this._f("wetness");
    this.currentExposure = this._f("exposure");
    this.bloomStrength = this._f("bloomStrength");
    this.bloomThreshold = this._f("bloomThreshold");

    // Atmosphere: fog + background lock
    this._cFog.copy(this._mix("fog"));
    this.scene.background.copy(this._cFog);
    if (this.scene.fog) {
      this.scene.fog.color.copy(this._cFog);
      this.scene.fog.near = this._f("fogNear");
      this.scene.fog.far = this._f("fogFar");
    }

    this.hemi.color.copy(this._mix("hemiSky"));
    this.hemi.groundColor.copy(this._mix("hemiGround"));
    this.hemi.intensity = this._f("hemiInt");
    this.sun.color.copy(this._mix("sunColor"));
    this.sun.intensity = this._f("sunInt");
    if (this.renderer) this.renderer.toneMappingExposure = this.currentExposure;
    if ("environmentIntensity" in this.scene) this.scene.environmentIntensity = this._f("envInt");

    // Sun / moon direction vector
    const el = this._f("el") * DEG;
    const azr = az * DEG;
    this._dir.set(
      Math.cos(azr) * Math.cos(el),
      Math.sin(el),
      Math.sin(azr) * Math.cos(el),
    ).normalize();

    // ---- Stabilize the shadow map in light space.
    const p = this.car.position;
    if (Math.abs(this._dir.y) > 0.99) this._wUp.set(0, 0, 1);
    else this._wUp.set(0, 1, 0);
    this._lRight.crossVectors(this._wUp, this._dir).normalize();
    this._lUp.crossVectors(this._dir, this._lRight).normalize();

    // Prioritize the upcoming braking zone while keeping the entire car
    // and its shadow in view. Camera cuts never move the light grid.
    this._focus.set(0,0,13).applyQuaternion(this.car.quaternion).add(p);
    const projX = this._focus.dot(this._lRight);
    const projY = this._focus.dot(this._lUp);
    const projZ = this._focus.dot(this._dir);
    const snapX = Math.round(projX / SHADOW_TEXEL) * SHADOW_TEXEL;
    const snapY = Math.round(projY / SHADOW_TEXEL) * SHADOW_TEXEL;

    this._snapPos
      .copy(this._lRight).multiplyScalar(snapX)
      .addScaledVector(this._lUp, snapY)
      .addScaledVector(this._dir, projZ);

    this.sun.target.position.copy(this._snapPos);
    this.sun.target.updateMatrixWorld();
    this.sun.position.copy(this._snapPos).addScaledVector(this._dir, 165);

    // ---- Sky dome, cloud layers, stars and solar or lunar disc
    // Anchor sky dome to active camera (falls back to car) so far TV tripods never clip it
    const skyOrigin = cam ? cam.position : p;
    this.dome.position.copy(skyOrigin);
    const U = this.domeUniforms;
    U.topColor.value.copy(this._mix("skyTop"));
    U.horizonColor.value.copy(this._mix("skyHorizon"));
    U.bottomColor.value.copy(this._mix("skyBottom"));
    U.fogColor.value.copy(this._cFog);
    U.glowColor.value.copy(this._mix("glowC"));
    U.cloudTint.value.copy(this._mix("cloudTint"));
    U.cloudShadow.value.copy(this._mix("cloudShadow"));
    U.glowAmount.value = this._f("haze");
    U.discVis.value = this._f("disc");
    U.cloudCover.value = this._f("cloudCover");
    for (const setCover of this._ranges) setCover(U.cloudCover.value, this.dome.renderOrder);
    U.cirrusCover.value = this._f("cirrusCover");
    U.starVis.value = this._f("stars");
    U.uTime.value = t;
    U.sunDir.value.copy(this._dir);

    // ---- Sky lighting for paint, polished metal and surface reflections
    const pf = this._f("pole");
    const disc = this._f("disc");
    U.poleVis.value = pf;
    this._syncEnvMap(envId, isAuto);

    // ---- Track surface dynamic wetness (prefer track.js custom updateSurface hook)
    if (typeof this.trackMats?.updateSurface === "function") {
      this.trackMats.updateSurface(this.wetness, t);
    } else if (this.trackMats?.asphaltMat) {
      const am = this.trackMats.asphaltMat;
      const w = this.wetness;
      am.roughness = 0.86 - 0.64 * w;
      am.metalness = 0.04 + 0.16 * w;
      am.envMapIntensity = 0.62 + 1.65 * w;
      am.color.setRGB(1.0 - 0.30 * w, 1.0 - 0.27 * w, 1.0 - 0.22 * w);
      if (this.trackMats.kerbMat) {
        this.trackMats.kerbMat.roughness = 0.65 - 0.42 * w;
        this.trackMats.kerbMat.envMapIntensity = 0.55 + 1.15 * w;
      }
      if (this.trackMats.grassMat) {
        this.trackMats.grassMat.roughness = 0.94 - 0.26 * w;
      }
    }

    // ---- Subtle additive atmospheric sun halo veil (primary HDR disc is in DOME_FRAG)
    this.sunDisc.visible = this.sunHalo.visible = disc > 0.01;
    if (this.sunDisc.visible) {
      this.sunDisc.position.copy(skyOrigin).addScaledVector(this._dir, SUN_DIST);
      this.sunHalo.position.copy(this.sunDisc.position);
      this.sunDisc.material.opacity = disc * 0.22;
      this.sunHalo.material.opacity = disc * 0.48;
      this.sunDisc.material.color.copy(this._mix("glowC")).lerp(this._c2.set(0xffffff), 0.55);
      this.sunHalo.material.color.copy(this.sunDisc.material.color);
    }

    // ---- Car headlights (dual wide + focused high-beam) & car.js headlight hook
    const headLevel = this._f("head");
    this.car?.userData?.setHeadlights?.(headLevel);
    for (const lamp of this.heads) lamp.visible = headLevel > .02;
    if (this.heads.length >= 3) {
      this.heads[0].intensity = headLevel * 58; // wide left low-beam
      this.heads[1].intensity = headLevel * 58; // wide right low-beam
      this.heads[2].intensity = headLevel * 86; // focused center high-beam
    } else {
      for (let i = 0; i < this.heads.length; i++) this.heads[i].intensity = headLevel * 58;
    }

    // ---- Emissive gantry / trackside glow materials
    const glowVal = this._f("glow");
    for (let i = 0; i < this.glow.length; i++) this.glow[i].emissiveIntensity = glowVal;

    this._lightPoles(p, pf);
    // The showroom and photo camera orbit a fixed subject. Neither moves
    // its shadow projection or changes the visible driver.
    this._scheduleShadows(idle, parked ? p : skyOrigin);
    this._syncPaintProbe(idle && parked, envId);
  }
}
