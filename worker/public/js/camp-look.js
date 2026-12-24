/**
 * camp-look.js: the picture sheet of the camps and the shader pieces that read it. The third camp byte of a vertex says how it is drawn:
 * bits 0..2 what it does (see race-day-world.js), PHOTO takes its colour from the sheet, CUT also its outline, WORN lets dust settle,
 * FIRE glows only where the picture is red hot, CLOSE is drawn nearby only, SCREEN is a television.
 * Until the pictures are there every sample is white, so the plain models look as they always did.
 */
import * as THREE from "../vendor/three.module.js";
import { picture, sizedTexture } from "./loader.js";
import { SHEET, TV_STEP } from "./camp-atlas.js";

export const PHOTO = 8, CUT = 16, WORN = 32, FIRE = 64, CLOSE = 128, SCREEN = WORN | FIRE; // a picture that is both is a television: four pictures in turn

const blank = (r, g, b, a) => { const t = new THREE.DataTexture(new Uint8Array([r, g, b, a]), 1, 1); t.needsUpdate = true; return t; };
/** Shared by every material that draws camp things. */
export const CAMP_MAPS = {
  uCampMap: { value: blank(255, 255, 255, 255) }, uCampRelief: { value: blank(128, 128, 255, 255) }, uCampWear: { value: blank(255, 128, 90, 255) },
  uCampDust: { value: new THREE.Color(0x5c4c38) }, uCampTime: { value: 0 }, uCampFlare: { value: 0 },
};
let asked = null;
/** Resolves once all pictures are in place; rejects when one cannot be had, and nothing has changed then. */
export function loadCampMaps() {
  if (asked) return asked;
  const loader = new THREE.TextureLoader();
  const get = (name, srgb, wrap) => picture("textures/" + name, async (url) => sizedTexture(await loader.loadAsync(url), false)).then((t) => {
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace; t.wrapS = t.wrapT = wrap ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
    t.anisotropy = 8; t.premultiplyAlpha = false; t.needsUpdate = true; return t;
  });
  return (asked = Promise.all([get("camps.webp", true, false), get("camps_n.webp", false, false), get("fleet_d.webp", false, true)])
    .then(([map, relief, wear]) => { CAMP_MAPS.uCampMap.value = map; CAMP_MAPS.uCampRelief.value = relief; CAMP_MAPS.uCampWear.value = wear; }));
}

export const CAMP_VERT = /* glsl */ `
varying vec4 vCampP;
varying vec4 vCampN;`;
/** p: place on the part, n: its normal there, high: metres above the ground, code: the camp byte. */
export const campVert = (p, n, high, code) => `vCampP = vec4(${p}, ${high}); vCampN = vec4(${n}, float(${code} >> 3));`;

export const CAMP_FRAG = /* glsl */ `
varying vec4 vCampP;
varying vec4 vCampN;
uniform sampler2D uCampMap;
uniform sampler2D uCampRelief;
uniform sampler2D uCampWear;
uniform vec3 uCampDust;
uniform float uCampTime;
uniform float uCampFlare;
const vec2 uCampScreen = vec2(${(TV_STEP[0] / SHEET).toFixed(6)}, ${(TV_STEP[1] / SHEET).toFixed(6)});`;
/** Instead of <map_fragment>. sign: how the other vertices get their colour. */
export const campColor = (sign) => /* glsl */ `
int cpCode = int(vCampN.w + 0.5);
bool cpPhoto = (cpCode & 1) != 0, cpTv = (cpCode & 13) == 13;
if (cpTv) cpCode -= 12;
vec4 sampledDiffuseColor = vec4(1.0);
if ((cpCode & 16) != 0 && dot(vViewPosition, vViewPosition) > 196.0) discard;
vec2 cpUv = vMapUv, cpDx = dFdx(cpUv), cpDy = dFdy(cpUv), cpBump = vec2(0.0);
float cpRough = 1.0, cpMetal = 1.0, cpFire = 0.0, cpCore = 0.0;
if (cpPhoto) {
  if (cpTv) { float shot = floor(uCampTime / 3.5); cpUv += vec2(mod(shot, 2.0), mod(floor(shot * 0.5), 2.0)) * uCampScreen; }
  vec4 m = textureGrad(uCampMap, cpUv, cpDx, cpDy);
  if ((cpCode & 2) != 0) { float tpp = max(length(cpDx), length(cpDy)) * 2048.0; if (m.a < clamp(0.5 - tpp * 0.06, 0.12, 0.5)) discard; }
  vec3 r = textureGrad(uCampRelief, cpUv, cpDx, cpDy).xyz;
  diffuseColor.rgb *= m.rgb; cpRough = r.z;
  cpBump = (r.xy * 2.0 - 1.004) * (1.0 - smoothstep(3.0, 9.0, max(length(cpDx), length(cpDy)) * 2048.0));
  cpFire = max(0.0, m.r - 1.5 * m.b - 0.06);
} else if ((cpCode & 8) != 0) {
  // flames, cut out of their quads: u = number of the tongue + place across it, in eighths. Rough ones burn on, smooth ones when fat drips
  float ph = floor(cpUv.x * 8.0) * 1.9 + floor(vCampP.w), x = fract(cpUv.x * 8.0) - 0.5, y = cpUv.y, t = uCampTime;
  float h = (0.60 + 0.24 * sin(t * 6.1 + ph * 1.7) + 0.13 * sin(t * 13.7 + ph * 3.1)) * (vRdSurf.x > 0.5 ? 1.0 : uCampFlare), yy = y / max(h, 0.001);
  x += y * (0.17 * sin(t * 5.0 + ph * 2.1 - y * 5.0) + 0.08 * sin(t * 11.3 + ph - y * 11.0));
  float s = 1.0 - abs(x) / max(0.42 * pow(max(0.0, 1.0 - yy), 0.8) * min(1.0, 0.45 + yy * 2.2), 0.001);
  if (yy >= 1.0 || s <= 0.0 || vRdSurf.z < 0.01) discard; // out once its bowl lies on the ground
  cpCore = s * (1.0 - 0.7 * yy); cpFire = smoothstep(0.0, 0.5, s) * (1.0 - 0.45 * yy); diffuseColor.rgb = vec3(0.0);
} ${sign}
if ((cpCode & 4) != 0) {
  // dust and rain marks, laid on along the three axes of the thing
  vec3 an = abs(vCampN.xyz), px = dFdx(vCampP.xyz), py = dFdy(vCampP.xyz); vec2 q, qx, qy;
  if (an.x > an.y && an.x > an.z) { q = vCampP.zy; qx = px.zy; qy = py.zy; } else if (an.y > an.z) { q = vCampP.xz; qx = px.xz; qy = py.xz; } else { q = vCampP.xy; qx = px.xy; qy = py.xy; }
  vec3 d = textureGrad(uCampWear, q * 0.62, qx * 0.62, qy * 0.62).rgb;
  float up = smoothstep(0.55, 0.95, vAtmoWorldNormal.y), low = 1.0 - smoothstep(0.05, 1.10, vCampP.w), side = 1.0 - smoothstep(0.35, 0.6, abs(vAtmoWorldNormal.y));
  // some are cleaner than others: a slow change over many metres; and what the rain has washed down the walls
  float grime = 0.55 + 0.9 * textureGrad(uCampWear, q * 0.043 + 0.31, qx * 0.043, qy * 0.043).g;
  vec3 run = textureGrad(uCampWear, q * vec2(1.7, 0.085), qx * vec2(1.7, 0.085), qy * vec2(1.7, 0.085)).rgb;
  float drip = side * smoothstep(0.52, 0.90, run.g + 0.35 * (d.g - 0.5)) * smoothstep(0.9, 1.5, vCampP.w) * 0.26 * grime * grime, a = (grime * (0.13 + 0.62 * low * low) + 0.18 * up) * (1.0 - 0.6 * up * (1.0 - smoothstep(0.1, 0.3, vCampP.w))); // rugs are swept
  float k = min(0.8, smoothstep(1.0 - a * 0.95, 1.25 - a * 0.55, 1.0 - d.r + a * 0.25 + (d.g - 0.5) * 0.5 * a) * 0.8 + a * (0.22 + 0.62 * d.g) + drip);
  diffuseColor.rgb = mix(diffuseColor.rgb, uCampDust * (0.8 + 0.4 * d.g), k);
  cpMetal = 1.0 - k; cpRough = mix(1.0, 1.0 / max(0.25, vRdSurf.x), k * 0.8) * (1.0 + (d.g - 0.5) * 0.3 + (d.b - 0.35) * 0.45);
}`;
export const CAMP_NORMAL = /* glsl */ `
if (dot(cpBump, cpBump) > 1e-5) {
  vec3 e0 = dFdx(-vViewPosition), e1 = dFdy(-vViewPosition), q1 = cross(e1, normal), q0 = cross(normal, e0);
  vec3 T = q1 * cpDx.x + q0 * cpDy.x, B = q1 * cpDx.y + q0 * cpDy.y; float det = max(dot(T, T), dot(B, B));
  if (det > 0.0) { float s = inversesqrt(det); normal = normalize(normal * sqrt(max(0.05, 1.0 - dot(cpBump, cpBump))) + (T * cpBump.x - B * cpBump.y) * s); }
}`;

/** The things people cook with and carry (camp-life.js). Their plain shape has none of these attributes, reads as code 0 and stays as it was. */
export const THING_VERT = /* glsl */ `
attribute vec4 aPic;
attribute vec4 aLook;
varying vec4 vThPic;
varying vec4 vThLook;`;
/** After the rows of a thing were read as X, Y, Z: a corner of the dog's skin lies between two of them. */
export const thingSkin = (X, Y, Z, tex) => /* glsl */ `
  if (int(aLook.z * 255.0 + 0.5) >= 32) {
    int also = int(aPic.z * 65535.0 + 0.5); float share = aPic.w;
    ${[X, Y, Z].map((r, i) => `${r} = mix(${r}, texelFetch(${tex}, ivec2(${i}, also), 0), share);`).join(" ")}
  }`;
/** Instead of the tint: row = the thing's own colour, its w = 1 + how done it is, 0 raw, 1 done, 2 burnt. */
export const thingTint = (row) => /* glsl */ `
{
  vec4 own = ${row};
  int thCode = int(aLook.z * 255.0 + 0.5);
  if (thCode >= 16) { vColor.rgb *= vColor.rgb; if (aLook.w > 0.3 && aLook.w < 0.9) vColor.rgb *= own.rgb; } else vColor.rgb *= own.rgb;
  vThPic = aPic; vThLook = vec4(aLook.xy, float(thCode), aLook.w > 0.9 ? own.w - 1.0 : 1.0);
}`;
export const THING_FRAG = /* glsl */ `
varying vec4 vThPic;
varying vec4 vThLook;
uniform sampler2D uCampMap;
uniform sampler2D uCampRelief;`;
export const THING_COLOR = /* glsl */ `
int cpCode = int(vThLook.z + 0.5);
vec2 cpDx = dFdx(vThPic.xy), cpDy = dFdy(vThPic.xy), cpBump = vec2(0.0);
float cpRough = 1.0;
if (cpCode >= 16 && (cpCode & 1) != 0) {
  vec4 m = textureGrad(uCampMap, vThPic.xy, cpDx, cpDy);
  if ((cpCode & 2) != 0 && m.a < 0.4) discard;
  vec3 r = textureGrad(uCampRelief, vThPic.xy, cpDx, cpDy).xyz;
  cpRough = r.z; cpBump = (r.xy * 2.0 - 1.004) * (1.0 - smoothstep(3.0, 9.0, max(length(cpDx), length(cpDy)) * 2048.0));
  float done = vThLook.w;
  if (done < 1.0) { // it browns from the marks of the grate outwards
    vec3 raw = textureGrad(uCampMap, vThPic.zw, dFdx(vThPic.zw), dFdy(vThPic.zw)).rgb;
    float dark = 1.0 - smoothstep(0.0, 0.35, dot(m.rgb, vec3(0.4, 0.4, 0.2)));
    m.rgb = mix(mix(raw, raw * vec3(0.72, 0.60, 0.50), done), m.rgb, smoothstep(0.55 - 0.45 * dark, 1.0 - 0.25 * dark, done));
  } else if (done > 1.0) { m.rgb *= mix(vec3(1.0), vec3(0.13, 0.11, 0.10), min(done - 1.0, 1.0)); cpRough = mix(cpRough, 1.0, min(done - 1.0, 1.0)); }
  diffuseColor.rgb *= m.rgb;
}`;
