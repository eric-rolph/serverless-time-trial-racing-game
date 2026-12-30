// Clouds and air. The clouds are a real layer of volume over the circuit, marched slowly into a picture of the whole
// sky, a small tile a frame. Two such pictures follow each other; each is moved by the wind until the next one is ready.
// The same layer throws the shadows on the ground, so a shadow always has its cloud. The air between the camera and
// everything far is one law for land, trees and sky: what stands far enough away ends up in the colour of the horizon.
import * as THREE from "../vendor/three.module.js";

const EARTH = 6371000;
export const CLOUD_TILE = 25600; // m after which the layer repeats
const WIND = [8.6, -3.3]; // m/s
const SPEED = Math.hypot(...WIND);
const WIDE = 3072, HIGH = 640, COLS = 32, ROWS = 16;
const REACH = 900; // m the wind may carry a picture before all of it has to be drawn at once

/** Cloud cover of a mood -> [share, base m, thickness m, cells per tile, deck, ragged, density per km] */
const LAYERS = [
  [0.00, 0.27, 1600, 450, 9, 0.0, 0.34, 20],
  [0.16, 0.35, 1500, 560, 9, 0.0, 0.34, 21],
  [0.41, 0.46, 1150, 950, 8, 0.0, 0.34, 22],
  [0.60, 0.585, 1200, 1250, 6, 0.10, 0.32, 24],
  [0.70, 0.64, 1000, 1300, 6, 0.24, 0.33, 24],
  [0.86, 0.80, 900, 900, 5, 0.75, 0.22, 14],
  [0.94, 0.88, 620, 1050, 6, 0.58, 0.36, 18],
  [1.00, 0.92, 600, 1050, 6, 0.62, 0.36, 18],
];

export function layerFor(cover) {
  let k = 0;
  while (k < LAYERS.length - 2 && cover > LAYERS[k + 1][0]) k++;
  const a = LAYERS[k], b = LAYERS[k + 1], u = Math.max(0, Math.min(1, (cover - a[0]) / (b[0] - a[0]))), out = a.slice(1).map((v, i) => v + (b[i + 1] - v) * u);
  out[3] = Math.round(out[3]);
  return out;
}

const LAYER = /* glsl */ `
uniform highp sampler3D uNoise;
uniform vec4 uLayerA; // share, base, thickness, cells per tile
uniform vec4 uLayerB; // deck, ragged, density per m, 1 / tile
float near01(float a, float b, float x) { float t = clamp((x - a) / (b - a), 0.0, 1.0); return t * t * (3.0 - 2.0 * t); }
float layerAt(vec2 at, float h, float fine) {
  if (h <= 0.0 || h >= 1.0) return 0.0;
  vec2 q = at * uLayerB.w;
  float n = uLayerA.w, up = h * uLayerA.z * uLayerB.w, heap = 1.0 - uLayerB.x;
  float big = textureLod(uNoise, vec3(q.x, 0.13, q.y), 0.0).r * 0.55 + textureLod(uNoise, vec3(q.x * 2.0 + 0.37, 0.61, q.y * 2.0 + 0.11), 0.0).r * 0.45;
  float need = 1.0 - uLayerA.x - (big - 0.5) * (1.3 * heap + 0.5 * uLayerB.x) + heap * (0.02 + 0.42 * pow(h, 1.25)) + uLayerB.x * 0.30 * pow(abs(h - 0.45), 1.5);
  float d = textureLod(uNoise, vec3(q.x * n, up * n + 0.2, q.y * n), 0.0).r - need;
  if (d < -0.16) return 0.0;
  float body = near01(-0.02, 0.07, d); // what is hardly there at all would only leave crumbs
  float m = floor(n * 3.75), rag = uLayerB.y;
  // Bulges, not tears: a heap keeps most of its body and only its skin is modelled
  float dent = 1.0 - textureLod(uNoise, vec3(q.x * m + 0.1, up * m, q.y * m), 0.0).g;
  d -= mix(0.24 + 0.76 * dent, dent, uLayerB.x) * rag * (0.32 + 0.90 * h);
  float worn = 0.26; // mean of the two finer layers, which end where they would only flicker
  if (fine > 0.0) {
    float a = floor(n * 11.4), b = floor(n * 29.2);
    worn += (0.5 - textureLod(uNoise, vec3(q.x * a + 0.4, up * a, q.y * a + 0.7), 0.0).g) * 0.33 * min(1.0, fine * 1.6);
    worn += (0.5 - textureLod(uNoise, vec3(q.x * b, up * b + 0.3, q.y * b), 0.0).g) * 0.13 * fine * fine;
  }
  d -= worn * rag * (0.5 + 0.6 * h);
  return clamp(d * mix(7.0 + 15.0 * h * min(1.0, 0.35 + fine), 7.5, uLayerB.x), 0.0, 1.0) * mix(body, 1.0, uLayerB.x) * near01(0.0, 0.05 + 0.10 * uLayerB.x, h) * near01(0.0, 0.12, 1.0 - h);
}
`;

const SHELL = /* glsl */ `
float shellAt(float up, float high) { // how far away a layer over the round earth is
  float b = ${EARTH.toFixed(1)} * up, c = high * (2.0 * ${EARTH.toFixed(1)} + high);
  return c / (sqrt(b * b + c) + b);
}
`;

const FULL_VERT = "varying vec2 vAt;\nvoid main() { vAt = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }";

// Four rays a pixel. r: sunlight scattered here, g: light of the sky, b: how deep it hangs, a: what it hides
const SHOT_FRAG = /* glsl */ `
precision highp sampler3D;
${LAYER}${SHELL}
uniform vec3 uSun;
uniform vec2 uFrom; // the camera in the layer's own coordinates
uniform vec4 uEdge; // where the wind blows to; how open the sky is beyond the deck's edge downwind and upwind
varying vec2 vAt;
float lobe(float c, float g) { float k = 1.0 + g * g - 2.0 * g * c; return (1.0 - g * g) / (k * sqrt(k)); }
void main() {
  vec4 sum = vec4(0.0);
  float grain = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  vec3 d = vec3(0.0);
  float t = 0.0, dt = 0.0, T = 1.0, S = 0.0, A = 0.0, D = 0.0, c = 0.0;
  int ray = -1, left = 0, steps = 44 + int(72.0 * near01(0.55, 0.15, vAt.y)); // long flat rays near the horizon
  for (int i = 0; i < 465; i++) { // four rays of 116 steps, and once more to add up the last
    if (left == 0) {
      sum += vec4(S, A, D, 1.0 - T);
      if (++ray > 3) break;
      left = steps;
      vec2 at = vAt + (vec2(ray == 1 || ray == 2 ? 0.75 : 0.25, ray > 1 ? 0.75 : 0.25) - 0.5) * vec2(${(1 / WIDE).toExponential(4)}, ${(1 / HIGH).toExponential(4)});
      float a = at.x * 6.283185307, e = (0.35 * at.y + 0.65 * at.y * at.y) * 1.570796327;
      d = vec3(cos(a) * cos(e), sin(e), sin(a) * cos(e));
      float from = shellAt(max(d.y, 0.0), uLayerA.y), to = min(shellAt(max(d.y, 0.0), uLayerA.y + uLayerA.z), from + 17000.0);
      dt = (to - from) / float(steps);
      t = from + dt * fract(grain + float(ray) * 0.25);
      T = 1.0; S = 0.0; A = 0.0; D = 0.0;
      c = dot(d, uSun);
    }
    left--;
    if (T < 0.01) continue;
    float h = (t * d.y + t * t * ${(0.5 / EARTH).toExponential(5)} - uLayerA.y) / uLayerA.z;
    vec2 at = uFrom + d.xz * t;
    float w = layerAt(at, h, 1.0 - near01(2500.0, 14000.0, t));
    if (w > 0.004 && uEdge.z + uEdge.w > 0.0) {
      // A front has an edge: a few kilometres off the deck ends in a ragged line, and under it stands the open sky
      float along = dot(d.xz, uEdge.xy) * t + (textureLod(uNoise, vec3(at * uLayerB.w * 2.0, 0.71), 0.0).r - 0.5) * 2200.0;
      w *= 1.0 - uEdge.z * near01(1500.0, 3300.0, along) - uEdge.w * near01(1500.0, 3300.0, -along);
    }
    if (w > 0.004) {
      float deep = 0.0, s = 45.0;
      for (int l = 0; l < 6; l++) {
        deep += layerAt(at + uSun.xz * s, h + uSun.y * s / uLayerA.z, l < 2 ? 0.5 : 0.0) * s * 0.62 * uLayerB.z;
        s *= 1.62;
      }
      float light = 0.0, share = 1.0, through = 1.0, g = 0.75;
      for (int o = 0; o < 4; o++) {
        light += share * exp(-deep * through) * (lobe(c, g) * 0.6 + lobe(c, -0.3) * 0.4);
        share *= 0.55; through *= 0.42; g *= 0.5;
      }
      float open = (0.32 + 0.68 * h) * (0.45 + 0.55 * exp(-w * uLayerA.z * (1.0 - h) * uLayerB.z * 0.12)), gone = 1.0 - exp(-w * uLayerB.z * dt);
      S += T * gone * light;
      A += T * gone * open;
      D += T * gone * h;
      T *= 1.0 - gone;
    }
    t += dt;
  }
  sum *= 0.25;
  gl_FragColor = vec4(sqrt(sum.r / 8.0), sqrt(sum.g), sum.b, sum.a) + (grain - 0.5) / 255.0;
}`;

// How much of the sunlight each place on the ground loses to the layer. The layer repeats, and so does this picture
const SHADE_FRAG = /* glsl */ `
precision highp sampler3D;
${LAYER}
uniform vec3 uSun;
varying vec2 vAt;
void main() {
  vec2 at = vAt / uLayerB.w, lean = uSun.xz / max(uSun.y, 0.12);
  float deep = 0.0;
  for (int i = 0; i < 14; i++) {
    float h = (float(i) + 0.5) / 14.0;
    deep += layerAt(at + lean * (uLayerA.y + h * uLayerA.z), h, 0.0);
  }
  gl_FragColor = vec4(vec3(1.0 - exp(-deep / 14.0 * uLayerA.z * min(1.0 / max(uSun.y, 0.12), 3.0) * uLayerB.z * 0.22)), 1.0);
}`;

// Ice clouds seen from below: r fibres combed by the wind, g a sheet of small ripples
const ICE_FRAG = /* glsl */ `
precision highp sampler3D;
uniform highp sampler3D uNoise;
varying vec2 vAt;
float n(vec2 p, float z) { return textureLod(uNoise, vec3(p, z), 0.0).r; }
float g(vec2 p, float z) { return textureLod(uNoise, vec3(p, z), 0.0).g; }
void main() {
  vec2 p = vAt;
  vec2 bend = vec2(n(p, 0.31), n(p + 0.4, 0.77)) - 0.5;
  float where = smoothstep(0.28, 0.80, n(p + bend * 0.5, 0.13) * 0.7 + n(p * 2.0, 0.53) * 0.3);
  vec2 q = vec2(p.x, p.y) + bend * vec2(0.05, 0.07) + 0.012 * (vec2(n(p * 4.0, 0.2), n(p * 4.0, 0.6)) - 0.5);
  float hair = 0.0, w = 0.42;
  for (int i = 0; i < 5; i++) {
    float f = pow(2.0, float(i));
    hair += w * n(vec2(q.x * f, q.y * floor(f * 6.0)) + 0.23 * float(i), 0.17 * float(i) + 0.09);
    w *= 0.52;
  }
  float fibre = where * smoothstep(0.36, 0.86, hair + 0.10 * where);
  vec2 r = p + bend * 0.07;
  float cells = smoothstep(0.36, 0.80, g(r * 9.0, 0.4) * 0.65 + g(r * 21.0, 0.8) * 0.35);
  float field = smoothstep(0.50, 0.72, n(p + 0.5, 0.91) * 0.65 + n(p * 3.0, 0.35) * 0.35);
  gl_FragColor = vec4(fibre, field * cells, 0.0, 1.0);
}`;

/** What the dome does with the pictures. `seeClouds` lays the clouds over the colour of the open sky. */
export const CLOUD_VIEW = /* glsl */ `
uniform sampler2D uShotA;
uniform sampler2D uShotB;
uniform sampler2D uIce;
uniform vec4 uShotMove; // how far the clouds went since either picture was taken, m
uniform vec4 uShotLook; // height that stands for the layer, share of the second picture, turn of the ice, its run
uniform vec4 uIceShare; // fibres, ripples, how much of the sun the layer gets, how closed it is
uniform float uEdgeGlow; // the deck has an edge, and the sky beyond it is in the sun
${SHELL}
float lowSun(vec3 sun, float disc) { return disc * (1.0 - smoothstep(0.20, 0.62, sun.y)); }
vec3 coolRim(vec3 rim) { return dot(rim, vec3(0.2126, 0.7152, 0.0722)) * vec3(0.66, 0.78, 0.96); }
// The open sky: pale at the rim, warm there only toward a low sun, a light blue above it and deep blue overhead
vec3 openSky(vec3 d, vec3 sun, float sunCos) {
  float up = clamp(d.y, 0.0, 1.0), low = lowSun(sun, discVis), side = 0.5 + 0.5 * dot(normalize(d.xz + 1e-5), normalize(sun.xz + 1e-5));
  float bright = dot(horizonColor, vec3(0.2126, 0.7152, 0.0722));
  vec3 rim = mix(horizonColor, mix(coolRim(horizonColor), horizonColor * 1.05, 0.35 + 0.65 * side * side), low);
  vec3 mid = topColor * 0.55 + bright * mix(vec3(0.28, 0.405, 0.567), vec3(0.30, 0.45, 0.56), low), high = topColor * vec3(1.25, 1.18, 1.12) + 0.012 * bright;
  // From the orange of a low sun to blue the sky goes through pale yellow and a breath of green, never through pink
  float rise = 1.0 - exp(-up * (7.5 - 1.0 * low));
  vec3 pale = mix(vec3(0.84, 0.95, 1.02), vec3(1.10, 1.02, 0.74), side) * bright, warm = mix(mix(rim, pale, smoothstep(0.0, 0.45, rise)), mid, smoothstep(0.28, 1.0, rise));
  vec3 c = mix(mix(mix(rim, mid, rise), warm, low), high, 1.0 - exp(-pow(up * 1.9, 1.35)));
  c = mix(c, vec3(bright) * vec3(0.96, 1.0, 1.05) * (0.92 + 0.25 * up), 0.8 * uIceShare.w); // over a closed deck there is more cloud
  float to = max(sunCos, 0.0), to4 = to * to * to * to, to18 = to4 * to4 * to4 * to4 * to * to;
  // Orange laid over blue would turn mauve: wide around a low sun the blue itself pales to yellow
  c = mix(c, bright * vec3(1.22, 1.10, 0.80), low * min(0.80, to4 * 0.44 + to18 * 0.40));
  return c + glowColor * (glowAmount * discVis * (to4 * 0.10 * (1.0 - low) + to18 * 0.42 + pow(to, 110.0) * 0.88));
}
vec4 shotAt(sampler2D shot, vec3 p) {
  vec3 q = normalize(p);
  float a = atan(q.z, q.x) * 0.159154943, e = asin(clamp(q.y, 0.0, 1.0)) * 0.636619772;
  vec4 c = textureLod(shot, vec2(a, (sqrt(0.1225 + 2.6 * e) - 0.35) / 1.3), 0.0);
  // The picture is coarser than the screen: the frayed edge is finished here, in the picture's own coordinates
  float edge = c.a * (1.0 - c.a) * 4.0;
  if (edge > 0.02 && uFastSky < 0.5) {
    float fray = textureLod(cloudNoise, vec3(a * 112.0, e * 28.0, 0.5), 0.0).g * 0.6 + textureLod(cloudNoise, vec3(a * 304.0, e * 76.0, 0.2), 0.0).g * 0.4 - 0.55;
    // Hard above, where the air still rises, and soft at the foot, where the drops dry up
    // The edge of a front is a soft grey shelf, not the crumbs of a heap
    float top = smoothstep(0.22, 0.55, c.b / max(c.a, 0.02)), now = clamp(c.a + fray * edge * (0.12 + 0.36 * top) * smoothstep(0.02, 0.12, e) * (1.0 - 0.85 * uEdgeGlow), 0.0, 1.0);
    now = mix(now, smoothstep(0.20, 0.80, now), 0.75 * top);
    c.rg *= sqrt(now / max(c.a, 0.01));
    c.a = now;
  }
  return c;
}
vec3 seeClouds(vec3 d, vec3 sky, float sunCos) {
  // Ice, eight kilometres up
  float far = shellAt(d.y, 8000.0);
  vec2 ice = d.xz * far + vec2(uShotLook.w, 0.0);
  ice = mat2(cos(uShotLook.z), sin(uShotLook.z), -sin(uShotLook.z), cos(uShotLook.z)) * ice;
  vec2 icy = texture2D(uIce, ice / 31000.0).rg, icy2 = texture2D(uIce, ice / 13000.0 + 0.37).rg;
  // A sky of ice cloud alone shows its fibres plainly; under other clouds they are only a veil
  float combed = smoothstep(0.7, 1.0, uIceShare.x);
  float thin = clamp(uIceShare.x * (icy.r * (0.72 + 0.85 * combed) + icy2.r * (0.30 + 0.5 * combed) * icy.r + 0.10 * combed) + uIceShare.y * icy.g * (0.35 + 0.65 * icy2.g), 0.0, 1.0);
  thin *= smoothstep(0.03, 0.16, d.y);
  float ahead = max(sunCos, 0.0);
  float a2 = ahead * ahead, a8 = a2 * a2 * a2 * a2;
  vec3 iceTint = mix(cloudTint, dot(cloudTint, vec3(0.2126, 0.7152, 0.0722)) * vec3(1.02, 1.0, 0.94), 0.8 * lowSun(sunDir, discVis));
  sky = mix(sky, iceTint * (0.80 + 0.35 * a2 + 1.4 * a8 * a8 * discVis), thin * 0.72);
  // Heaps and decks
  float reach = shellAt(d.y, uShotLook.x);
  vec3 at = d * reach;
  vec4 a = shotAt(uShotA, at - vec3(uShotMove.x, 0.0, uShotMove.y)), b = shotAt(uShotB, at - vec3(uShotMove.z, 0.0, uShotMove.w));
  vec4 c = mix(a, b, uShotLook.y);
  // Their shaded side has the colour of the open sky, not that of a low sun
  float low = lowSun(sunDir, discVis);
  vec3 rimmed = mix(horizonColor, coolRim(horizonColor) * 1.1, 0.75 * low);
  vec3 dark = mix(mix(cloudShadow, rimmed * 0.62 + topColor * 0.30, 0.42) * 1.22, mix(vec3(dot(horizonColor, vec3(0.2126, 0.7152, 0.0722))), horizonColor, 0.6), 0.85 * uIceShare.w);
  float away = 0.5 - 0.5 * dot(normalize(d.xz + 1e-5), normalize(sunDir.xz + 1e-5));
  dark += dot(cloudTint, vec3(0.2126, 0.7152, 0.0722)) * vec3(0.13, 0.045, 0.035) * low * away * away * (1.0 - uIceShare.w);
  vec3 lit = cloudTint * (c.r * c.r * 8.0 * uIceShare.z) + dark * (c.g * c.g);
  if (uIceShare.w > 0.0) {
    // A closed deck glows all through: only soft folds, a little darker where it hangs thick, never holes of light in lead
    vec3 roll = vec3((d.xz / (d.y + 0.10) - vec2(${WIND.map((v) => (v / 1000).toFixed(5)).join(", ")}) * uTime) * 0.11, 0.37);
    float thick = textureLod(cloudNoise, roll, 0.0).r * 0.62 + textureLod(cloudNoise, roll * 2.7 + 0.31, 0.0).r * 0.38;
    float thin = smoothstep(0.30, 0.90, c.g * c.g / max(c.a, 0.02)) * 0.4 + smoothstep(0.72, 0.30, thick) * 0.6, up = smoothstep(0.05, 0.85, d.y);
    thin = mix(0.72, thin, smoothstep(0.0, 0.16, d.y)); // toward the horizon the folds lie too close to tell apart
    vec3 fold = mix(horizonColor, topColor, 0.15 + 0.35 * up) * mix(vec3(0.42, 0.46, 0.51), vec3(1.42, 1.40, 1.37), thin);
    lit = mix(lit, fold * c.a, uIceShare.w);
  }
  return sky * ((1.0 - c.a) * (1.0 + 1.5 * uEdgeGlow * uIceShare.w)) + lit;
}
`;

/** The air: 1 / clear sight near the ground, 1 / height in which it thins out, how grey it is, height where cloud begins. */
export const AIR = {
  uAir: { value: new THREE.Vector4(1 / 5000, 1 / 1200, 0, 1100) },
  uAirColor: { value: new THREE.Color(0.55, 0.64, 0.73) },
  uAirCool: { value: new THREE.Color(0.55, 0.64, 0.73) },
};

export const AIR_GLSL = /* glsl */ `
uniform vec4 uAir;
uniform vec3 uAirColor;
uniform vec3 uAirCool;
// Air without end in this direction: what the sky shows on the horizon and what far land fades into
vec3 airToward(vec3 v, vec3 sun, float disc, vec3 glow) {
  float low = disc * (1.0 - smoothstep(0.25, 0.75, sun.y));
  float side = 0.5 + 0.5 * dot(normalize(v.xz + 1e-5), normalize(sun.xz + 1e-5));
  vec3 c = mix(uAirColor, uAirCool, (1.0 - side * side) * low);
  float to = max(dot(v, sun), 0.0), t4 = to * to * to * to;
  return mix(c, glow, clamp(t4 * disc * (0.10 + 0.20 * low), 0.0, 0.5)) + glow * (t4 * t4 * t4 * disc * (0.06 + 0.16 * low));
}
// What is left of the light after dist metres that climb dy from the height y0
vec3 airThrough(float dist, float y0, float dy) {
  float k = clamp(dy * uAir.y, -20.0, 20.0), mean = abs(k) < 0.001 ? 1.0 : (1.0 - exp(-k)) / k;
  return exp(-dist * uAir.x * exp(-max(y0, 0.0) * uAir.y) * mean * mix(vec3(0.74, 0.95, 1.28), vec3(1.0), uAir.z));
}
`;

const v3 = new THREE.Vector3();
/** Metres after which a third of the light is left: 16 km on a clear day, 3 km in haze. far: fog distance of the light. */
export const sightOf = (far, wet = 0) => 16000 * Math.pow(far / 1180, 2.5) * (1 - 0.5 * wet);
/** Sets the air for a light. far and haze (0..1) as in the presets of lighting.js. */
export function setAir({ far, haze, disc, night, cover, fog, top, wet = 0 }) {
  const sight = Math.max(sightOf(far, wet), 4200 * night), dim = Math.max(0, Math.min(1, (5200 - sight) / 4200)), base = layerFor(cover)[1];
  const closed = 0.85 * Math.max(0, Math.min(1, (cover - 0.72) / 0.14)); // without blue sky above it air is grey
  AIR.uAir.value.set(1 / sight, 1 / (420 + 900 * (1 - dim)), Math.max(dim * 0.85, haze * 0.8, closed), base);
  // Endless air scatters every colour: paler than the light's own haze, and cool on the side away from a low sun
  const bright = fog.r * 0.2126 + fog.g * 0.7152 + fog.b * 0.0722, pale = 0.42 * (1 - night), up = 1 + 0.10 * disc * (1 - night);
  const c = AIR.uAirColor.value, cool = AIR.uAirCool.value;
  c.setRGB((fog.r + (bright * 0.96 - fog.r) * pale) * up, (fog.g + (bright - fog.g) * pale) * up, (fog.b + (bright * 1.06 - fog.b) * pale) * up);
  v3.set(0.80, 0.98, 1.36).multiplyScalar(bright * 0.86);
  cool.setRGB(c.r + (v3.x - c.r) * 0.72, c.g + (v3.y - c.g) * 0.72, c.b + (v3.z - c.b) * 0.72);
  if (top) cool.lerp(top, 0.10);
}

/** The same law for everything that keeps the engine's own fog. */
export function patchFogChunk() {
  THREE.ShaderChunk.fog_fragment = /* glsl */ `#ifdef USE_FOG
	#ifdef FOG_EXP2
		float fogFactor = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth );
	#else
		float fogFactor = 1.0 - exp( - vFogDepth / ( 16000.0 * pow( fogFar / 1180.0, 2.5 ) ) );
	#endif
	gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor );
#endif`;
}

const target = (w, h, set = {}) => new THREE.WebGLRenderTarget(w, h, { depthBuffer: false, stencilBuffer: false, generateMipmaps: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, wrapS: THREE.RepeatWrapping, wrapT: THREE.ClampToEdgeWrapping, ...set });

/** The layer of clouds over one circuit. Without a renderer it still knows where its shadows fall. */
export class CloudLayer {
  constructor(renderer, noise) {
    this.renderer = renderer;
    this.noise = noise;
    this.wide = WIDE;
    this.layer = layerFor(0.41);
    this.start = [0, 0];
    this.wind = [...WIND]; // m/s up there; a session's weather turns it its own way
    this.sun = new THREE.Vector3(0.5, 0.7, 0.5).normalize();
    this.key = "";
    this.front = 0;
    this.taken = [new THREE.Vector4(), new THREE.Vector4()]; // wind and camera when either picture was begun
    this.high = [1400, 1400]; // height that stands for the layer in either picture
    this.shotSun = this.sun.clone(); // each picture keeps the sky of the moment it was begun in, down to its last tile
    this.edge = [0, 0]; // open sky beyond the deck downwind and upwind
    this.tile = 0;
    this.fade = 0;
    this.last = NaN;
    const none = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1);
    none.needsUpdate = true;
    this.none = none;
    this.uniforms = {
      uShotA: { value: none }, uShotB: { value: none }, uIce: { value: none }, uShotMove: { value: new THREE.Vector4() },
      uShotLook: { value: new THREE.Vector4(1400, 0, 0, 0) }, uIceShare: { value: new THREE.Vector4(0.4, 0, 0.9, 0) }, uEdgeGlow: { value: 0 },
    };
    // For the ground: where the pattern of shadows lies now (share of a tile), 1 / tile
    this.shade = { value: none };
    this.run = { value: new THREE.Vector4(0, 0, 1 / CLOUD_TILE, 0) };
    if (!renderer?.setRenderTarget) return;
    const noiseU = { value: noise }, A = { value: new THREE.Vector4() }, B = { value: new THREE.Vector4() }, sunU = { value: this.sun };
    const mat = (fragmentShader, uniforms) => new THREE.ShaderMaterial({ vertexShader: FULL_VERT, fragmentShader, uniforms, depthTest: false, depthWrite: false, blending: THREE.NoBlending });
    this.layerU = [A, B];
    this.shotU = [{ value: new THREE.Vector4() }, { value: new THREE.Vector4() }];
    this.from = { value: new THREE.Vector2() };
    this.shotEdge = { value: new THREE.Vector4() };
    this.shotMat = mat(SHOT_FRAG, { uNoise: noiseU, uLayerA: this.shotU[0], uLayerB: this.shotU[1], uSun: { value: this.shotSun }, uFrom: this.from, uEdge: this.shotEdge });
    this.shadeMat = mat(SHADE_FRAG, { uNoise: noiseU, uLayerA: A, uLayerB: B, uSun: sunU });
    this.iceMat = mat(ICE_FRAG, { uNoise: noiseU });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    this.quad = new THREE.Mesh(geo, this.shotMat);
    this.quad.frustumCulled = false;
    this.stage = new THREE.Scene();
    this.stage.add(this.quad);
    this.view = new THREE.Camera();
  }

  /** Asks for the programs early, so that the driver builds them beside the others. */
  prepare() {
    if (!this.quad || !this.renderer.compile) return;
    this._targets();
    const was = this.renderer.getRenderTarget();
    this.renderer.setRenderTarget(this.shots[0]);
    for (const m of [this.shotMat, this.shadeMat, this.iceMat]) { this.quad.material = m; this.renderer.compile(this.stage, this.view); }
    this.renderer.setRenderTarget(was);
  }

  _targets() {
    if (this.shots) return;
    const w = this.wide, h = Math.round((w * HIGH) / WIDE);
    this.shots = [target(w, h), target(w, h)];
    this.shadeMap = target(1024, 1024, { format: THREE.RedFormat, wrapT: THREE.RepeatWrapping });
    this.ice = target(1024, 1024, { format: THREE.RGFormat, wrapT: THREE.RepeatWrapping, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, anisotropy: 4 });
    this.uniforms.uShotA.value = this.shots[0].texture;
    this.uniforms.uShotB.value = this.shots[1].texture;
    this.uniforms.uIce.value = this.ice.texture;
    this.shade.value = this.shadeMap.texture;
    this.iceDue = true; // a new picture is empty: without this the ice cloud was never drawn and the sky had no fibres
  }

  /** "low" halves the pictures. */
  setQuality(level) {
    const wide = level === "low" ? WIDE / 2 : WIDE;
    if (wide === this.wide) return;
    this.wide = wide;
    this.dispose();
  }

  /** Everything on the card is lost or out of date: the next update draws it again. */
  dispose() {
    for (const t of [...(this.shots ?? []), this.shadeMap, this.ice]) t?.dispose();
    this.shots = this.shadeMap = this.ice = null;
    this.key = "";
  }

  _pass(material, to, x = 0, y = 0, w = to.width, h = to.height) {
    const r = this.renderer, was = r.getRenderTarget(), face = r.getActiveCubeFace?.() ?? 0, mip = r.getActiveMipmapLevel?.() ?? 0, clear = r.autoClear, info = r.info?.autoReset;
    to.viewport.set(0, 0, to.width, to.height);
    to.scissor.set(x, y, w, h);
    to.scissorTest = true;
    this.quad.material = material;
    r.autoClear = false;
    r.setRenderTarget(to);
    r.render(this.stage, this.view);
    r.setRenderTarget(was, face, mip);
    r.autoClear = clear;
    if (r.info) r.info.autoReset = info;
  }

  _begin(k, t, x, z) {
    const L = this.layer;
    this.taken[k].set(this.wind[0] * t, this.wind[1] * t, x, z);
    this.high[k] = L[1] + L[2] * 0.3;
    this.shotSun.copy(this.sun);
    this.shotU?.[0].value.set(L[0], L[1], L[2], L[3]);
    this.shotU?.[1].value.set(L[4], L[5], L[6] / 1000, 1 / CLOUD_TILE);
    this.shotEdge?.value.set(this.wind[0] / SPEED, this.wind[1] / SPEED, this.edge[0], this.edge[1]);
  }

  /**
   * Draw the whole picture again at the next update, as the sky is now: for a moment that was not lived through.
   * anew: it is another sky altogether, which also looks for its own place over the circuit.
   */
  redrawNow(anew = false) {
    this.redraw = true;
    if (anew) this.key = "";
  }

  _tile(k, n) {
    const to = this.shots[k], w = to.width / COLS, h = to.height / ROWS, a = this.taken[k];
    this.from.value.set(this.start[0] + a.z - a.x, this.start[1] + a.w - a.y);
    this._pass(this.shotMat, to, (n % COLS) * w, Math.floor(n / COLS) * h, w, h);
  }

  /**
   * Once a frame. light: { cover, ice, disc, sun (Vector3 toward it), seed, tower, ahead, behind, wind { x, z } or nothing, fixed };
   * at: the camera; home: middle of the circuit. fixed: t is the clock of a session, and the clouds are to lie where
   * they lie for everybody at that second.
   */
  update(t, light, at, home = null) {
    const tower = light.tower ?? 0, wind = light.wind, blows = wind ? Math.hypot(wind.x, wind.z) : 0;
    // Up there it blows the way the weather says and always as hard: where a cloud is must follow from the second alone
    const wx0 = blows > 0.1 ? (wind.x / blows) * SPEED : WIND[0], wz0 = blows > 0.1 ? (wind.z / blows) * SPEED : WIND[1];
    const turned = Math.abs(wx0 - this.wind[0]) + Math.abs(wz0 - this.wind[1]) > 0.05;
    const key = `${light.cover.toFixed(2)} ${light.sun.x.toFixed(2)} ${light.sun.y.toFixed(2)} ${light.sun.z.toFixed(2)} ${tower.toFixed(2)}`, U = this.uniforms;
    this.edge[0] = light.ahead ?? 0; this.edge[1] = light.behind ?? 0; // the next picture of the sky takes them along
    const L = this.layer, move = U.uShotMove.value;
    if (key !== this.key || turned) {
      // Weather that runs changes a little all the time: the shadows on the ground follow in small steps, and the sky
      // is taken over with the next picture and fades in. Only a sky that is suddenly another one is drawn at once
      const big = !this.key || turned || Math.abs(light.cover - (this.cover ?? 9)) > 0.05 || Math.abs(tower - (this.tower ?? 0)) > 0.1 || (!light.fixed && this.sun.dot(light.sun) < 0.995);
      this.wind[0] = wx0; this.wind[1] = wz0;
      this.layer.splice(0, 7, ...layerFor(light.cover));
      if (light.cover < 0.16) L[0] *= light.cover / 0.16; // a clear sky: the few clouds of the thinnest layer, fewer still
      // Towering cloud: fewer and larger cells that stand much higher over the same base
      L[2] *= 1 + 2.4 * tower;
      L[3] = Math.round(L[3] * (1 - 0.45 * tower));
      this.tower = tower;
      this.cover = light.cover;
      this.sun.copy(light.sun);
      if (big) this._sunnySide(light.seed ?? 1, home, light.fixed ? 0 : t);
      this.key = key;
      this.redraw = this.redraw || big;
      this.shadeDue = true;
    }
    const deck = Math.max(0, Math.min(1, (light.cover - 0.72) / 0.14));
    U.uIceShare.value.set(light.ice * (1 - deck), light.ice > 0.6 && light.cover < 0.35 ? (light.ice - 0.6) * 0.9 : 0, 0.9 - 0.42 * deck, deck);
    U.uEdgeGlow.value = Math.max(this.edge[0], this.edge[1]);
    U.uShotLook.value.w = -WIND[0] * 2.4 * t;
    const wx = this.wind[0] * t, wz = this.wind[1] * t, run = this.run.value, share = (v) => v / CLOUD_TILE - Math.floor(v / CLOUD_TILE);
    run.set(share(this.start[0] - wx), share(this.start[1] - wz), 1 / CLOUD_TILE, 0);
    if (!this.quad) return;
    if (!this.shots) { this._targets(); this.redraw = this.shadeDue = this.iceDue = true; }
    if (this.iceDue) { this._pass(this.iceMat, this.ice); this.iceDue = false; }
    if (this.shadeDue) {
      this.layerU[0].value.set(L[0], L[1], L[2], L[3]);
      this.layerU[1].value.set(L[4], L[5], L[6] / 1000, 1 / CLOUD_TILE);
      this._pass(this.shadeMat, this.shadeMap);
      this.shadeDue = false;
    }
    const gone = this.taken[this.front], off = Math.hypot(wx - gone.x - (at.x - gone.z), wz - gone.y - (at.z - gone.w));
    if (this.redraw || off > REACH * 2) {
      this.front = 0;
      this._begin(0, t, at.x, at.z);
      for (let n = 0; n < COLS * ROWS; n++) this._tile(0, n);
      this._begin(1, t, at.x, at.z);
      this.tile = this.fade = 0;
      this.redraw = false;
    } else if (this.tile < COLS * ROWS) { // the next picture, a small piece a frame
      if (this.tile === 0) this._begin(1 - this.front, t, at.x, at.z);
      this._tile(1 - this.front, this.tile++);
      this.last = t;
    } else { // then the change over
      this.fade += Math.max(0, Math.min(0.1, t - this.last)) / 5;
      this.last = t;
      if (this.fade >= 1) { this.front = 1 - this.front; this.tile = this.fade = 0; }
    }
    const [a, b] = this.taken, s = this.fade * this.fade * (3 - 2 * this.fade);
    move.set(wx - a.x - (at.x - a.z), wz - a.y - (at.z - a.w), wx - b.x - (at.x - b.z), wz - b.y - (at.z - b.w));
    U.uShotLook.value.y = this.front ? 1 - s : s;
    U.uShotLook.value.x = this.high[0] + (this.high[1] - this.high[0]) * U.uShotLook.value.y;
  }

  /** The race starts in the sun: of some places under the layer the one that leaves the circuit the most light. */
  _sunnySide(seed, home, t) {
    let s = (Math.imul(seed | 0, 0x9e3779b1) >>> 0) || 1, best = 9;
    const rand = () => (s = (Math.imul(1664525, s) + 1013904223) >>> 0) / 4294967296, x = home?.x ?? 0, z = home?.z ?? 0;
    this.uniforms.uShotLook.value.z = rand() * 6.28;
    const tries = this.cover > 0.12 && this.cover < 0.8 ? 40 : 1;
    let pick = [0, 0];
    for (let k = 0; k < tries; k++) {
      this.start = [rand() * CLOUD_TILE + this.wind[0] * t, rand() * CLOUD_TILE + this.wind[1] * t];
      let sum = tries > 1 ? 0 : -1;
      for (let i = 0; i < 10 && sum >= 0 && sum < best; i++) sum += this.shadeAt(x + (i % 5 - 2) * 170, z + ((i * 2) % 5 - 2) * 170, t + (i > 4 ? 110 : 0));
      if (sum < best) { best = sum; pick = this.start; }
    }
    this.start = pick;
  }

  _noise(x, y, z, c) {
    const d = this.noise?.image?.data;
    if (!d) return 0.5;
    x = x * 64 - 0.5; y = y * 64 - 0.5; z = z * 64 - 0.5;
    const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z), u = x - i, v = y - j, w = z - k;
    let sum = 0;
    for (let q = 0; q < 8; q++) {
      const p = ((k + (q >> 2) & 63) * 4096 + (j + (q >> 1 & 1) & 63) * 64 + (i + (q & 1) & 63)) * 2 + c;
      sum += d[p] * (q & 1 ? u : 1 - u) * (q & 2 ? v : 1 - v) * (q & 4 ? w : 1 - w);
    }
    return sum / 255;
  }

  /** Share of the sunlight the clouds take from a place on the ground, 0..1: the same layer as in the shaders, less its frays. */
  shadeAt(x, z, t) {
    const [share, base, thick, n, deck, rag, sigma] = this.layer, sy = Math.max(this.sun.y, 0.12), heap = 1 - deck, S = 8;
    let deep = 0;
    for (let i = 0; i < S; i++) {
      const h = (i + 0.5) / S, y = base + h * thick;
      const u = (x + this.start[0] - this.wind[0] * t + (this.sun.x / sy) * y) / CLOUD_TILE, w = (z + this.start[1] - this.wind[1] * t + (this.sun.z / sy) * y) / CLOUD_TILE, up = (h * thick) / CLOUD_TILE;
      const big = this._noise(u, 0.13, w, 0) * 0.55 + this._noise(u * 2 + 0.37, 0.61, w * 2 + 0.11, 0) * 0.45;
      const need = 1 - share - (big - 0.5) * (1.3 * heap + 0.5 * deck) + heap * (0.02 + 0.42 * h ** 1.25) + deck * 0.3 * Math.abs(h - 0.45) ** 1.5;
      let d = this._noise(u * n, up * n + 0.2, w * n, 0) - need;
      if (d < 0) continue;
      const m = Math.floor(n * 3.75);
      d -= (1 - this._noise(u * m + 0.1, up * m, w * m, 1)) * rag * (0.35 + 0.9 * h) + 0.2 * rag * (0.5 + 0.6 * h);
      if (d > 0) deep += Math.min(1, d * 7.5) * Math.min(1, h * 8) * Math.min(1, (1 - h) * 8);
    }
    return 1 - Math.exp((-deep / S) * thick * Math.min(1 / sy, 3) * (sigma / 1000) * 0.22);
  }
}
