/**
 * camp-lamps.js: what the bulbs, lanterns and fires of the camps throw on people, food, walls and ground after dark. No light objects:
 * the eight lamps nearest to the camera are handed to the shaders of everything that belongs to a camp.
 */
import * as THREE from "../vendor/three.module.js";

const N = 8, all = [], rank = new Float32Array(N + 1), who = new Int32Array(N + 1);
/** Shared by every material that stands in this light. w = strength, below zero: a fire. */
export const CAMP_LAMPS = { uCampLamps: { value: Array.from({ length: N }, () => new THREE.Vector4()) }, uCampFire: { value: 1 } };

/** wrap 0: only what faces the lamp, 1: all round. */
export const LAMPS_GLSL = /* glsl */ `
uniform vec4 uCampLamps[${N}];
uniform float uCampFire;
vec3 campLampLight(vec3 p, vec3 n, float wrap) {
  vec3 sum = vec3(0.0);
  for (int i = 0; i < ${N}; i++) {
    float s = uCampLamps[i].w;
    vec3 d = uCampLamps[i].xyz - p;
    float q = dot(d, d);
    if (s == 0.0 || q > 90.0) continue;
    float e = max(0.0, dot(n, d) * inversesqrt(q + 1e-4) + wrap) / (1.0 + wrap) * (1.0 - smoothstep(36.0, 90.0, q));
    sum += s > 0.0 ? vec3(1.0, 0.70, 0.40) * (s * e / (1.0 + 0.22 * q)) : vec3(1.0, 0.38, 0.09) * (-s * e * uCampFire / (0.5 + 0.55 * q));
  }
  return sum;
}`;

/** All lamps of a circuit: [x, y, z, strength, what carries it], strength below zero for a fire. */
export function setCampLamps(list) { all.length = 0; for (const l of list) all.push(l); }

/** Once per picture. A lamp fades as others come nearer, so none goes on or off at once. */
export function stepCampLamps(eye, t) {
  let n = 0;
  for (let i = 0; i < all.length; i++) {
    const l = all[i], d = Math.hypot(l[0] - eye.x, l[2] - eye.z);
    if (d > 130 || l[4]?.broken || (n === N + 1 && d >= rank[N])) continue;
    let k = n < N + 1 ? n++ : N;
    while (k > 0 && rank[k - 1] > d) { rank[k] = rank[k - 1]; who[k] = who[k - 1]; k--; }
    rank[k] = d; who[k] = i;
  }
  const edge = n > N ? rank[N] : 1e9, U = CAMP_LAMPS.uCampLamps.value;
  for (let k = 0; k < N; k++) {
    if (k >= n) { U[k].w = 0; continue; }
    const l = all[who[k]], f = Math.min(1, Math.max(0, (edge - rank[k]) / 3), Math.max(0, (130 - rank[k]) / 20));
    U[k].set(l[0], l[1], l[2], l[3] * f);
  }
  CAMP_LAMPS.uCampFire.value = 0.80 + 0.13 * Math.sin(t * 9.1) * Math.sin(t * 5.3 + 1) + 0.09 * Math.sin(t * 17.3 + 2) * Math.sin(t * 3.1);
}
