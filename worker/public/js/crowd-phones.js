// crowd-phones.js: the phones of the crowd after dark. One in fifteen films the race: a small screen or torch that is held up for a while,
// goes down and comes up again, and now and then a flash. One draw for the whole circuit and no light objects; by day it is not drawn.
import * as THREE from "../vendor/three.module.js";
import { HAZARD_PARS } from "./crowd-hazards.js";

export const PHONES = 1100, SHARE = 1 / 15;
const VERT = /* glsl */ `
attribute float aSeed;
uniform float uTime, uAmt, uPx;
uniform vec4 uCrowdClear[2], uCrowdEvac[2], uCrowdZone[2], uCrowdZoneK[2];
uniform vec4 uCrowdLook, uCrowdBeat, uCrowdLod, uCrowdMourn;
${HAZARD_PARS}
varying vec3 vCol;
float roll(float a, float b) { return fract(sin(a * 12.9898 + b * 78.233) * 43758.5453); }
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  float px = uPx * 0.085 / max(-mv.z, 0.5);
  float slot = uTime * (0.045 + 0.05 * aSeed) + aSeed * 91.7, f = fract(slot);
  float up = step(0.55, roll(mod(floor(slot), 997.0), aSeed)) * smoothstep(0.0, 0.03, f) * (1.0 - smoothstep(0.95, 0.98, f));
  float beat = uTime * 1.2 + aSeed * 37.0, flash = step(0.994, roll(mod(floor(beat), 991.0), aSeed + 0.37)) * exp(-fract(beat) * 20.0);
  // Whoever runs from a car, or has left, films nothing
  // These points are a distant approximation. Near a hand the real
  // moving handset carries the screen light, never a fixed dot in space.
  float near = max(20.0, uCrowdLod.y);
  float here = crowdStillHere(position) * smoothstep(near, near * 1.30, -mv.z);
  if (uCrowdBeat.z < 0.0 && distance(position, uCrowdLook.xyz) < uCrowdLook.w) {
    flash = 0.0;
    here *= 1.0 - 0.80 * smoothstep(0.1, 1.3, uCrowdBeat.x - 0.62 * aSeed);
  }
  if (uCrowdMourn.w > 0.0) {
    here *= 1.0 - uCrowdMourn.w * (1.0 - smoothstep(uCrowdMourn.z-12.0, uCrowdMourn.z, distance(position.xz,uCrowdMourn.xy)));
  }
  for (int i = 0; i < 2; i++) {
    vec4 zone = uCrowdZone[i];
    if (zone.w > 0.0 && distance(position.xz, zone.xz) < zone.w) here *= 1.0 - smoothstep(0.0, 0.16, uCrowdZoneK[i].x);
    here *= 1.0 - (1.0 - smoothstep(uCrowdClear[i].z, uCrowdClear[i].z * 1.6 + 0.1, distance(position.xz, uCrowdClear[i].xy))) * min(uCrowdClear[i].w * 3.0, 1.0);
    here *= 1.0 - (1.0 - smoothstep(uCrowdEvac[i].z, uCrowdEvac[i].z * 1.6 + 0.1, distance(position.xz, uCrowdEvac[i].xy))) * min(uCrowdEvac[i].w * 3.0, 1.0);
  }
  // Half of them show a torch, warm or white, and half the cool light of a screen
  vec3 tint = aSeed < 0.5 ? mix(vec3(1.0, 0.86, 0.66), vec3(1.0), aSeed * 2.0) : vec3(0.62, 0.80, 1.0) * 0.62;
  // Smaller than a pixel: as much less light as it covers less of it, down to what the eye still makes out
  vCol = tint * ((up * 3.4 + flash * 14.0) * here * uAmt * clamp(px * px, 0.34, 1.0) * (1.0 - smoothstep(420.0, 620.0, -mv.z)));
  gl_PointSize = clamp(px * 1.9, 2.6, 13.0);
  if (vCol.r + vCol.g + vCol.b < 0.002) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}`;
const FRAG = /* glsl */ `
varying vec3 vCol;
void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  gl_FragColor = vec4(vCol * max(0.0, 1.0 - dot(p, p)), 1.0);
}`;

const fract = (v) => v - Math.floor(v);
const size = new THREE.Vector4();

/** uniforms: those of the crowd. personAt(flags) says whether somebody is there and 0..3 how he sits or stands. */
export class CrowdPhones {
  constructor(uniforms, bits) {
    this.bits = bits;
    this.night = uniforms.uCrowdNight;
    this.at = new Float32Array(PHONES * 3);
    this.seed = new Float32Array(PHONES);
    this.version = -1;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(this.at, 3));
    geo.setAttribute("aSeed", new THREE.BufferAttribute(this.seed, 1));
    geo.setDrawRange(0, 0);
    const mat = new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false,
      uniforms: { uTime: uniforms.uWindTime, uAmt: { value: 0 }, uPx: { value: 700 }, uCrowdClear: uniforms.uCrowdClear, uCrowdEvac: uniforms.uCrowdEvac,
        uCrowdLook: uniforms.uCrowdLook, uCrowdBeat: uniforms.uCrowdBeat, uCrowdMourn: uniforms.uCrowdMourn,
        uCrowdLod: uniforms.uCrowdLod, uCrowdZone: uniforms.uCrowdZone, uCrowdZoneK: uniforms.uCrowdZoneK,
        uCrowdHeat: uniforms.uCrowdHeat, uCrowdHeatInfo: uniforms.uCrowdHeatInfo, uCrowdHeatN: uniforms.uCrowdHeatN },
    });
    const points = this.points = new THREE.Points(geo, mat);
    points.name = "Crowd phones";
    mat.userData.atOnce = true;
    points.frustumCulled = false;
    points.matrixAutoUpdate = false;
    points.visible = false;
    points.userData.skipProbe = points.userData.skipShadowCast = true;
    points.onBeforeRender = (renderer, scene, camera) => {
      mat.uniforms.uPx.value = renderer.getCurrentViewport(size).w * 0.5 * camera.projectionMatrix.elements[5];
      mat.uniformsNeedUpdate = true;
    };
  }

  /** Picks the people anew when seats were lost or restored. */
  pick(venues) {
    const { REC, PERSON, SMASHED, BANNER, CUP, FLAG, UMBRELLA, KID, MODE } = this.bits, { at, seed } = this;
    let people = 0, n = 0;
    for (const v of venues) people += v.count;
    const share = Math.min(SHARE, PHONES * 0.94 / Math.max(1, people));
    for (const v of venues) for (let i = 0, o = 0; i < v.count && n < PHONES; i++, o += REC) {
      const a = v.array, fl = a[o + 6], s = fract(a[o + 4] * 413.77 + a[o] * 0.731 + a[o + 2] * 0.377);
      if (s >= share || !(fl & PERSON) || fl & (SMASHED | BANNER | CUP | FLAG | UMBRELLA | KID)) continue;
      const stands = fl & MODE & 1, tall = a[o + 7] || 1; // held up in front of the face or over the row before
      at[n * 3] = a[o]; at[n * 3 + 1] = a[o + 1] + (stands ? 1.72 : 1.36) * tall; at[n * 3 + 2] = a[o + 2];
      seed[n++] = s / share;
    }
    const geo = this.points.geometry;
    geo.setDrawRange(0, n);
    geo.attributes.position.needsUpdate = geo.attributes.aSeed.needsUpdate = true;
    return n;
  }

  /** Once per picture of the main camera. */
  step(version, venues) {
    const amt = Math.min(1, Math.max(0, (this.night.value - 0.05) * 1.3));
    this.points.visible = amt > 0;
    this.points.material.uniforms.uAmt.value = amt;
    if (amt > 0 && version !== this.version) { this.version = version; this.pick(venues); }
  }

  dispose() { this.points.geometry.dispose(); this.points.material.dispose(); }
}
