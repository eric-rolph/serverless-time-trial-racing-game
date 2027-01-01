// The people of the pit lane and what they hold: skinned bodies and tools in one draw.
//
//   const figures = new PitFigures({ THREE, applyWorldAtmosphere });   scene.add(figures.mesh)
//   figures.load()                      fetch the bodies (late, in the background); nothing is drawn until `ready`
//   figures.take(kind, look) -> row     a body (CREW_A, CREW_B, ENGINEER_M, ENGINEER_W) or a tool (GUN, JACK)
//   figures.body(row, frames)           31 bones, 12 numbers each: columns x, y, z, then the place
//   figures.tool(row, frame)            one frame, and one for its moving part
//   figures.hide(row)                   not drawn this frame
//   figures.finish()                    after the last one of the frame
//
// Every vertex fetches its bones from a texture with one row for each person or tool. Which step of detail is drawn
// follows from the size on the screen, for every camera and shadow map on its own.
import { fetchPacked } from "./packed.js";
import { get, sized, startFirst, FOR_EXTRAS } from "./loader.js";
import { paintSuits } from "./pit-suits.js";
import { crewContacts, drawContacts } from "./pit-contact.js";

const CAP = 72, WIDE = 128, NB = 31, LOOK = 96;  // rows, texels per row, bones, first texel of the looks
const FILES = "/models/pit";
const STEPS = 3;
export const CREW_A = 0, CREW_B = 1, ENGINEER_M = 2, ENGINEER_W = 3, GUN = 4, JACK = 5;
export const KINDS = 6, PEOPLE = 4;
const LAYERS = 6;                                // a picture for each body, one for the tools, one for the smaller steps of all
const NEAR = 185, MID = 46;                      // pixels per metre from which the finest and the middle step are drawn
const SMALL = 3.5;                               // below this nobody is drawn: a person would be six pixels high
const BLEND = 0.9;                               // so much smaller again before the coarser step returns
const TOOL_FINE = 210;                           // the same for a tool, which is smaller

// ---------------------------------------------------------------- frames: columns x, y, z, then the place (12 numbers)
/** Lengths of the skeleton, and how the bodies stand in the file: arms 0.55 rad and legs 0.09 rad away from the body. */
export const BODY = Object.freeze({ HIP_H: 0.05, HIP_X: 0.09, THIGH: 0.40, SHIN: 0.36, WAIST: 0.06, NECK: 0.48, SH_X: 0.19, SH_Y: 0.42, UPPER: 0.28, FORE: 0.235, SOLE: 0.09, ARM_OUT: 0.55, LEG_OUT: 0.09, KNUCKLE: 0.088, FINGER: 0.038 });
export const BONE = Object.freeze({ PELVIS: 0, SPINE: 1, TORSO: 2, NECK: 3, HEAD: 4, ARM: 5, LEG: 13, SIDE: 13 }); // left arm and leg; the right side follows after 13

/** Frames of the standing body in the file. */
export function standingFrames() {
  const f = new Float64Array(NB * 12), B = BODY;
  const put = (b, a, x, y, z) => { const c = Math.cos(a), s = Math.sin(a), o = b * 12; f[o] = c; f[o + 1] = s; f[o + 3] = -s; f[o + 4] = c; f[o + 8] = 1; f[o + 9] = x; f[o + 10] = y; f[o + 11] = z; };
  put(0, 0, 0, 0.90, 0); put(1, 0, 0, 0.96, 0); put(2, 0, 0, 0.96, 0); put(3, 0, 0, 1.44, 0); put(4, 0, 0, 1.44, 0);
  for (let side = 0; side < 2; side++) {
    const g = side ? -1 : 1, a = g * B.ARM_OUT, l = g * B.LEG_OUT, b = 5 + side * 13, k = 13 + side * 13;
    let x = g * B.SH_X, y = 0.96 + B.SH_Y;
    const down = (n, t) => { x += Math.sin(t) * n; y -= Math.cos(t) * n; };
    put(b, 0, x, y, 0); put(b + 1, a, x, y, 0); down(B.UPPER, a); put(b + 2, a, x, y, 0); put(b + 3, a, x, y, 0); down(B.FORE, a); put(b + 4, a, x, y, 0);
    const hx = x, hy = y; down(B.KNUCKLE, a); put(b + 5, a, x, y, 0); down(B.FINGER, a); put(b + 6, a, x, y, 0);
    const c = Math.cos(a), s = Math.sin(a), tx = -g * 0.014, ty = -0.030; put(b + 7, a, hx + c * tx - s * ty, hy + s * tx + c * ty, 0.018);
    x = g * B.HIP_X; y = 0.90 - B.HIP_H; put(k, 0, x, y, 0); put(k + 1, l, x, y, 0); down(B.THIGH, l); put(k + 2, l, x, y, 0); put(k + 3, l, x, y, 0); down(B.SHIN, l); put(k + 4, l, x, y, 0);
  }
  return f;
}
function turnedRound(f) {
  const out = new Float64Array(NB * 12);
  for (let b = 0; b < NB; b++) {
    const o = b * 12;
    for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) out[o + c * 3 + r] = f[o + r * 3 + c];
    for (let r = 0; r < 3; r++) out[o + 9 + r] = -(f[o + r * 3] * f[o + 9] + f[o + r * 3 + 1] * f[o + 10] + f[o + r * 3 + 2] * f[o + 11]);
  }
  return out;
}

// ---------------------------------------------------------------- the file
/** Unfold pit.bin: numbers kept as differences, low bytes and high bytes apart, so that they pack well. */
export function unfold(buffer) {
  const b = new Uint8Array(buffer), v = new DataView(buffer);
  if (b[0] !== 80 || b[1] !== 73 || v.getUint32(4, true) !== 1) throw new Error("not a pit file");
  const nv = v.getUint32(8, true), ni = v.getUint32(12, true), parts = [];
  const position = new Int16Array(nv * 4), normal = new Int8Array(nv * 4), uv = new Uint16Array(nv * 2), skin = new Uint8Array(nv * 4), weight = new Uint8Array(nv * 4), info = new Uint8Array(nv * 4);
  const index = new Uint32Array(ni);
  let at = 16 + KINDS * STEPS * 16, v0 = 0, i0 = 0;
  const undo = (n, two, f) => { let x = 0; for (let i = 0; i < n; i++) { const z = b[at + i] | (two ? b[at + n + i] << 8 : 0); x += (z >>> 1) ^ -(z & 1); f(i, x); } at += two ? n * 2 : n; };
  for (let p = 0; p < KINDS * STEPS; p++) {
    const t = 16 + p * 16, n = v.getUint32(t, true), m = v.getUint32(t + 4, true), layer = v.getUint32(t + 8, true);
    for (let k = 0; k < 3; k++) undo(n, true, (i, x) => { position[(v0 + i) * 4 + k] = x; });
    const ox = new Int8Array(n), oy = new Int8Array(n);
    undo(n, false, (i, x) => { ox[i] = x; }); undo(n, false, (i, x) => { oy[i] = x; });
    for (let i = 0; i < n; i++) {
      let x = ox[i] / 127, y = oy[i] / 127; const z = 1 - Math.abs(x) - Math.abs(y);
      if (z < 0) { const u = x; x = (1 - Math.abs(y)) * (u >= 0 ? 1 : -1); y = (1 - Math.abs(u)) * (y >= 0 ? 1 : -1); }
      const l = 127 / Math.hypot(x, y, z), o = (v0 + i) * 4;
      normal[o] = Math.round(x * l); normal[o + 1] = Math.round(y * l); normal[o + 2] = Math.round(z * l);
    }
    for (let k = 0; k < 2; k++) undo(n, true, (i, x) => { uv[(v0 + i) * 2 + k] = x * 16; });
    for (let k = 0; k < 4; k++) { for (let i = 0; i < n; i++) skin[(v0 + i) * 4 + k] = b[at + i]; at += n; }
    for (let i = 0; i < n; i++) weight[(v0 + i) * 4 + 3] = 255;
    for (let k = 0; k < 3; k++) { for (let i = 0; i < n; i++) { const o = (v0 + i) * 4; weight[o + k] = b[at + i]; weight[o + 3] -= b[at + i]; } at += n; }
    for (let i = 0; i < n; i++) {
      const o = (v0 + i) * 4; let head = 0, hand = 0;
      for (let k = 0; k < 4; k++) { const j = skin[o + k], w = weight[o + k]; if (j === 3 || j === 4) head += w; else if ((j >= 9 && j <= 12) || (j >= 22 && j <= 25)) hand += w; }
      info[o] = b[at + i]; info[o + 1] = layer * 40; info[o + 2] = head; info[o + 3] = hand;
    }
    at += n;
    let high = 0;
    for (let i = 0; i < m; i++) { const c = b[at + i] | b[at + m + i] << 8; index[i0 + i] = v0 + high - c; if (c === 0) high++; }
    at += m * 2;
    parts.push({ start: i0, count: m });
    v0 += n; i0 += m;
  }
  return { position, normal, uv, skin, weight, info, index, parts };
}

// ---------------------------------------------------------------- shaders
const VERTEX_PARS = `#include <common>
precision highp sampler2D;
uniform sampler2D uFigBones;
attribute vec4 aSkin; attribute vec4 aWeight; attribute vec4 aInfo;
mat4 figBone(int row, float b) {
  int x = int(b + 0.5) * 3;
  vec4 r0 = texelFetch(uFigBones, ivec2(x, row), 0), r1 = texelFetch(uFigBones, ivec2(x + 1, row), 0), r2 = texelFetch(uFigBones, ivec2(x + 2, row), 0);
  return transpose(mat4(r0, r1, r2, vec4(0.0, 0.0, 0.0, 1.0)));
}
mat4 figSkin(int row) {
  return figBone(row, aSkin.x) * aWeight.x + figBone(row, aSkin.y) * aWeight.y + figBone(row, aSkin.z) * aWeight.z + figBone(row, aSkin.w) * aWeight.w;
}
`;
const VARY = `varying vec4 vFigP; varying vec2 vFigUv; varying vec4 vFigI;
flat varying vec4 vFigSuit; flat varying vec4 vFigTrim; flat varying vec4 vFigHat; flat varying vec4 vFigKind;
`;
const AT = "7.99975586 * position"; // 32767 / 4096

const FRAGMENT_PARS = `#include <common>
${VARY}precision highp sampler2DArray;
uniform float uFigTubes; uniform sampler2DArray uFigColor; uniform sampler2DArray uFigShape;
float figRough, figMetal; vec3 figN;
`;
const FRAGMENT_COLOR = `
int figBody = int(vFigKind.x + 0.5);
vec2 figDx = dFdx(vFigUv), figDy = dFdy(vFigUv);
vec3 figC = textureGrad(uFigColor, vec3(vFigUv, vFigI.y), figDx, figDy).rgb;
vec3 figS = textureGrad(uFigShape, vec3(vFigUv, vFigI.y), figDx, figDy).rgb;
figN = vec3(figS.xy * 2.0 - 1.0, 0.0); figN.z = sqrt(max(0.02, 1.0 - dot(figN.xy, figN.xy)));
figRough = figS.z; figMetal = 0.0;
vec3 figT = sqrt(max(figC, 0.0)); // about as the eye sees it
float figPx = length(fwidth(vFigP.xyz)); // metres in a pixel
float figHi = max(figT.r, max(figT.g, figT.b)), figLo = min(figT.r, min(figT.g, figT.b)), figSat = (figHi - figLo) / max(figHi, 0.02), figLum = dot(figC, vec3(0.2126, 0.7152, 0.0722));
float figHead = smoothstep(0.35, 0.7, vFigI.z), figHand = smoothstep(0.3, 0.6, vFigI.w), figCrew = figBody <= ${1} ? 1.0 : 0.0;
// what is strong red in the picture wears the colour of the team, what is white on it the second colour
float figRed = smoothstep(0.56, 0.70, figSat) * smoothstep(0.10, 0.22, figT.r - figT.b) * (1.0 - figHand) * (figBody <= 1 || figBody >= ${4} ? 1.0 : 1.0 - figHead);
float figShade = figLum / vFigKind.y, figLook = floor(vFigHat.w + 0.01), figWear = fract(vFigHat.w), figCloth = figCrew * (1.0 - figHead) * (1.0 - figHand);
vec3 figSuit = mix(vFigSuit.rgb, vec3(dot(vFigSuit.rgb, vec3(0.3, 0.6, 0.1))), 0.06 + 0.22 * figWear * figCrew) * mix(0.80, 0.62 + 0.24 * fract(figWear * 7.3), figCrew); // cloth is duller than paint, and every suit has been washed more or less often
vec3 figTrim = vFigTrim.rgb * mix(1.0, 0.80 + 0.16 * fract(figWear * 5.1), figCrew);
vec3 figShell = figLook == 1.0 ? vFigTrim.rgb : figLook == 2.0 ? vec3(0.014, 0.015, 0.018) : vFigHat.rgb * 0.9, figMark = figLook == 1.0 ? vFigSuit.rgb : vFigTrim.rgb;
if (figLook == 3.0) { float s = vFigP.y + 0.45 * vFigP.z - 1.665, w = figPx; figShell = mix(figShell, vFigTrim.rgb, smoothstep(-w, w, s)); figMark = mix(figMark, vFigHat.rgb, smoothstep(-w, w, s)); }
if (figLook == 4.0) { float s = 0.022 - abs(vFigP.y + 0.25 * vFigP.z - 1.665), w = figPx; figShell = mix(figShell, vFigTrim.rgb, smoothstep(-w, w, s)); }
figC = mix(figC, mix(figSuit, figShell, figHead * figCrew) * figShade, figRed);
float figWhite = (1.0 - smoothstep(0.16, 0.34, figSat)) * smoothstep(0.50, 0.66, figHi) * (1.0 - figHand) * (figBody <= 1 ? 1.0 : figBody <= 3 ? 1.0 - figHead : 0.0);
figC = mix(figC, mix(figTrim, figMark, figHead) * min(figLum / 0.62, 1.25), figWhite);
if (figBody <= 1) figC = mix(figC, vec3(0.012), smoothstep(0.03, 0.12, vFigI.w) * (1.0 - figRed)); // the cuff of the glove
if (figBody <= 1) {
  // the hood under the helmet
  figC = mix(figC, vec3(0.020, 0.021, 0.024), smoothstep(0.15, 0.4, vFigI.z) * (1.0 - smoothstep(1.510, 1.522, vFigP.y)) * (1.0 - smoothstep(0.070, 0.078, length(vFigP.xz + vec2(0.0, 0.01)))));
  // print: the name of the team on chest and back, a partner below, and the number of the man
  bool back = vFigP.w < 0.0; float u = back ? -vFigP.x : vFigP.x, y = vFigP.y; vec2 cell = vec2(mod(vFigSuit.w, 2.0), floor(vFigSuit.w * 0.5)) * vec2(0.5, 0.25), at = vec2(-1.0); float onTrim = 0.0;
  if (figCloth > 0.5 && abs(vFigP.w) > 0.25 && y > 1.02 && y < 1.40 && abs(vFigP.x) < 0.19) {
    vec3 name = figBody == 0 ? (back ? vec3(0.030, 1.325, 0.225) : vec3(0.0, 1.300, 0.205)) : (back ? vec3(0.0, 1.278, 0.330) : vec3(-0.101, 1.292, 0.168)); // middle and width
    vec3 mate = figBody == 0 ? (back ? vec3(0.035, 1.125, 0.19) : vec3(0.0, 1.240, 0.150)) : (back ? vec3(0.0, 1.155, 0.27) : vec3(-0.095, 1.185, 0.150));
    vec3 num = figBody == 0 ? (back ? vec3(0.030, 1.222, 0.066) : vec3(0.0, 1.120, 0.0)) : (back ? vec3(0.0, 1.080, 0.0) : vec3(0.105, 1.292, 0.052)); // width of a digit
    vec2 q = (vec2(u, -y) - vec2(name.x, -name.y)) / name.z + vec2(0.5, 0.109375); // in widths of a cell
    if (q.x > 0.0 && q.x < 1.0 && q.y > 0.0 && q.y < 0.21875) at = cell + q * 0.5;
    q = (vec2(u, -y) - vec2(mate.x, -mate.y)) / mate.z + vec2(0.5, 0.0546875);
    if (q.x > 0.0 && q.x < 1.0 && q.y > 0.0 && q.y < 0.109375) at = cell + vec2(q.x, q.y + 0.21875) * 0.5;
    if (num.z > 0.0) { float n = vFigTrim.w, digits = n > 9.5 ? 2.0 : 1.0; q = (vec2(u, -y) - vec2(num.x, -num.y)) / num.z + vec2(digits * 0.5, 0.859375);
      if (q.x > 0.0 && q.x < digits && q.y > 0.0 && q.y < 1.71875) { float d = digits > 1.5 && q.x < 1.0 ? floor(n / 10.0) : mod(n, 10.0); at = cell + vec2((d + fract(q.x)) * 0.05, 0.1640625 + q.y * 0.05); } }
  }
  if (at.x >= 0.0) { float ink = sqrt(textureLod(uFigColor, vec3(at, ${LAYERS}.0), clamp(log2(figPx * 2000.0), 0.0, 4.0)).r); figC = mix(figC, mix(figTrim, figSuit, figWhite) * min(figLum / mix(vFigKind.y, 0.62, figWhite), 1.25), ink * max(figRed, figWhite)); }
  // work: brake dust and rubber on knees, shins, seat and sleeves
  vec3 g = vFigP.xyz * 23.0; float dirt = 0.5 + 0.5 * sin(g.x + 2.1 * sin(g.y * 1.7 + figWear * 40.0)) * sin(g.y * 1.3 + 1.7 * sin(g.z * 1.9 + figWear * 17.0));
  float where = max(smoothstep(0.62, 0.50, y) * smoothstep(0.16, 0.30, y) * smoothstep(-0.2, 0.5, vFigP.w), max(0.75 * smoothstep(0.24, 0.10, y), 0.55 * smoothstep(0.34, 0.44, abs(vFigP.x)) * step(0.7, y)));
  figC = mix(figC, vec3(0.060, 0.055, 0.050), figCloth * where * (0.18 + 0.55 * figWear) * smoothstep(0.25, 0.85, dirt));
  figRough = mix(max(figRough, 0.80), min(figRough, 0.24), figHead * smoothstep(0.0, 0.05, vFigP.y - 1.475)); // matt cloth; shell and visor
}
if (figBody >= ${4}) { float m = (1.0 - smoothstep(0.10, 0.30, figSat)) * smoothstep(0.40, 0.70, figHi); figMetal = figBody == ${5} ? m : m * 0.7; figRough = mix(figRough, min(figRough, 0.42), m); }
diffuseColor.rgb = figC;
`;
const FRAGMENT_NORMAL = `
{ // the frame of the picture on the surface, from how both change across the screen
  vec3 q0 = dFdx(-vViewPosition), q1 = dFdy(-vViewPosition), n1 = cross(q1, normal), n0 = cross(normal, q0);
  vec3 t = n1 * figDx.x + n0 * figDy.x, b = n1 * figDx.y + n0 * figDy.y; float l = max(dot(t, t), dot(b, b)), k = l == 0.0 ? 0.0 : inversesqrt(l);
  normal = normalize(t * k * figN.x + b * k * figN.y + normal * figN.z);
}
`;
// brightness of the red in each picture, so that the colour of a team comes out as it is
const RED = [0.105, 0.105, 0.14, 0.14, 0.105, 0.105];

export class PitFigures {
  #T;
  constructor({ THREE, applyWorldAtmosphere = null, files = FILES }) {
    this.#T = THREE; this.files = files;
    this.ready = false; this.failed = false; this._coming = null; this._layers = null;
    this._rest = turnedRound(standingFrames());
    this.rows = Array.from({ length: CAP }, () => ({ used: false, on: false, body: 0, step: 2, x: 0, y: 0, z: 0 }));
    this.data = new Float32Array(WIDE * CAP * 4);
    const T = this.boneTex = new THREE.DataTexture(this.data, WIDE, CAP, THREE.RGBAFormat, THREE.FloatType);
    T.needsUpdate = true;
    this._blank = [this._array(1, 1, true), this._array(1, 1, false)];
    this.uniforms = {
      uFigBones: { value: T }, uFigColor: { value: this._blank[0] }, uFigShape: { value: this._blank[1] }, uFigTubes: { value: 0 } };
    this.material = this._material(applyWorldAtmosphere);
    this.mesh = this._mesh();
    this.top = 0; this._dirty = false;
    this._canvas = null; this._again = () => this.restore();
    /** What the last picture cost. */
    this.stats = { rows: 0, draws: 0, triangles: 0 };
  }

  _array(size, depth, color) {
    const T = this.#T, t = new T.DataArrayTexture(size === 1 ? new Uint8Array(4 * depth).fill(128) : null, size, size, depth);
    t.format = T.RGBAFormat; t.type = T.UnsignedByteType;
    if (color) t.colorSpace = T.SRGBColorSpace;
    if (size > 1) { t.minFilter = T.LinearMipmapLinearFilter; t.magFilter = T.LinearFilter; t.generateMipmaps = true; t.anisotropy = 4; t.source.dataReady = false; }
    t.needsUpdate = true;
    return t;
  }

  _material(atmosphere) {
    const T = this.#T, U = this.uniforms, m = new T.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0 });
    m.name = "ApexPitFigure";
    m.userData.atOnce = true; // hidden until the first picture is drawn, and that one waits for it
    m.onBeforeCompile = (s) => {
      atmosphere?.(s, { cloudShadows: true, dualCascade: true, aerialPerspective: true, cloudStrength: 0.6, wetSurface: true, wetDarken: 0.42, wetRoughMin: 0.42, wetSplashH: 0.9 });
      Object.assign(s.uniforms, U);
      s.vertexShader = s.vertexShader.replace("#include <common>", VERTEX_PARS + VARY)
        .replace("#include <beginnormal_vertex>", `int figRow = int(gl_DrawID);
mat4 figM = figSkin(figRow);
vec3 objectNormal = normalize(mat3(figM) * normal);`)
        .replace("#include <begin_vertex>", `vec3 transformed = (figM * vec4(${AT}, 1.0)).xyz;
vFigP = vec4(${AT}, normal.z); vFigUv = uv; vFigI = vec4(aInfo.x, aInfo.y * 6.375, aInfo.z, aInfo.w);
vFigSuit = texelFetch(uFigBones, ivec2(${LOOK}, figRow), 0); vFigTrim = texelFetch(uFigBones, ivec2(${LOOK + 1}, figRow), 0); vFigHat = texelFetch(uFigBones, ivec2(${LOOK + 2}, figRow), 0); vFigKind = texelFetch(uFigBones, ivec2(${LOOK + 3}, figRow), 0);`);
      let f = s.fragmentShader;
      f = f.replace("#include <common>", FRAGMENT_PARS).replace("#include <map_fragment>", FRAGMENT_COLOR)
        .replace("#include <roughnessmap_fragment>", "float roughnessFactor = figRough;")
        .replace("#include <metalnessmap_fragment>", "float metalnessFactor = figMetal;")
        .replace("#include <normal_fragment_maps>", FRAGMENT_NORMAL)
        .replace("#include <aomap_fragment>", "reflectedLight.indirectDiffuse *= vFigI.x; reflectedLight.indirectSpecular *= vFigI.x * vFigI.x; reflectedLight.directDiffuse *= 0.45 + 0.55 * vFigI.x; reflectedLight.directSpecular *= vFigI.x;\nreflectedLight.indirectDiffuse += diffuseColor.rgb * vec3(0.92, 0.97, 1.0) * (uFigTubes * vFigI.x * (0.55 + 0.45 * dot(normal, normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz)))); // the light tubes under the roof");
      s.fragmentShader = f;
    };
    m.customProgramCacheKey = () => "pit-figure-2";
    return m;
  }

  _mesh() {
    const T = this.#T, g = new T.BufferGeometry(), U = this.uniforms;
    const add = (name, array, n, norm) => g.setAttribute(name, new T.BufferAttribute(array, n, norm));
    add("position", new Int16Array(12), 4, true); add("normal", new Int8Array(12).fill(127), 4, true); add("uv", new Uint16Array(6), 2, true);
    add("aSkin", new Uint8Array(12), 4, false); add("aWeight", new Uint8Array(12), 4, true); add("aInfo", new Uint8Array(12), 4, true);
    g.setIndex(new T.BufferAttribute(new Uint16Array([0, 1, 2]), 1));
    g.boundingSphere = new T.Sphere(new T.Vector3(), 2);
    const mesh = new T.BatchedMesh(CAP, 3, 3, this.material);
    mesh.geometry.dispose(); mesh.geometry = g;
    const M = mesh._matricesTexture.image.data; // everybody's place is in the bones
    for (let i = 0; i < CAP; i++) M[i * 16] = M[i * 16 + 5] = M[i * 16 + 10] = M[i * 16 + 15] = 1;
    mesh._matricesTexture.needsUpdate = true;
    if (mesh._indirectTexture) { const I = mesh._indirectTexture.image.data; for (let i = 0; i < I.length; i++) I[i] = i < CAP ? i : 0; mesh._indirectTexture.needsUpdate = true; }
    mesh.name = "pit-figures"; mesh.frustumCulled = false; mesh.visible = false; mesh.castShadow = mesh.receiveShadow = true;
    const depth = new T.MeshDepthMaterial({ depthPacking: T.RGBADepthPacking });
    depth.onBeforeCompile = (s) => {
      s.uniforms.uFigBones = U.uFigBones;
      s.vertexShader = s.vertexShader.replace("#include <common>", VERTEX_PARS).replace("#include <begin_vertex>", `vec3 transformed = (figSkin(int(gl_DrawID)) * vec4(${AT}, 1.0)).xyz;`);
    };
    depth.customProgramCacheKey = () => "pit-figure-shadow-1";
    mesh.customDepthMaterial = depth;
    this._planes = new T.Frustum(); this._seen = new T.Frustum(); this._wide = new T.Sphere(new T.Vector3(), 9); this._pv = new T.Matrix4(); this._ball = new T.Sphere(new T.Vector3(), 1.15); this._size = new T.Vector2();
    mesh.onBeforeRender = (renderer, scene, camera) => { this._upload(renderer); this._choose(renderer, camera, null); };
    mesh.onBeforeShadow = (renderer, object, camera, shadowCamera) => this._choose(renderer, camera, shadowCamera);
    return mesh;
  }

  /** Which step of whom is drawn in this pass: by the size on the screen; a shadow is content with less. */
  _choose(renderer, camera, light) {
    const mesh = this.mesh, starts = mesh._multiDrawStarts, counts = mesh._multiDrawCounts, view = light || camera;
    mesh._multiDrawCount = this.top;
    if (!this.top) {
      // Exercise both passes on the placeholder's three coincident vertices.
      // Once the kit arrives, these indices belong to a real body.
      if (this.prewarm && !this.parts) {
        mesh._multiDrawCount = 1;
        starts[0] = 0; counts[0] = 3;
      }
      return;
    }
    this._planes.setFromProjectionMatrix(this._pv.multiplyMatrices(view.projectionMatrix, view.matrixWorldInverse));
    if (light) this._seen.setFromProjectionMatrix(this._pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    const e = camera.matrixWorld.elements, target = light ? null : renderer.getRenderTarget(), high = target ? target.height : renderer.getDrawingBufferSize(this._size).y;
    const scale = high * 0.5 * camera.projectionMatrix.elements[5];
    let triangles = 0, draws = 0;
    const w = mesh.matrixWorld.elements;
    for (let i = 0; i < this.top; i++) {
      const r = this.rows[i]; counts[i] = 0;
      if (!r.on || !this.parts) continue;
      const x = w[0] * r.x + w[4] * r.y + w[8] * r.z + w[12], y = w[1] * r.x + w[5] * r.y + w[9] * r.z + w[13], z = w[2] * r.x + w[6] * r.y + w[10] * r.z + w[14];
      this._ball.center.set(x, y, z);
      if (!this._planes.intersectsSphere(this._ball)) continue;
      const px = scale / Math.max(Math.hypot(x - e[12], y - e[13], z - e[14]), 0.3);
      let step;
      if (px < SMALL) continue;
      if (light) { // only shadows that can fall into the picture
        if (px < 14) continue; this._wide.center.copy(this._ball.center); if (!this._seen.intersectsSphere(this._wide)) continue;
        step = px > 260 ? 1 : 2; }
      else { const near = r.body < PEOPLE ? NEAR : TOOL_FINE, mid = r.body < PEOPLE ? MID : TOOL_FINE * 0.3; step = px > near ? 0 : px > mid ? 1 : 2; if (step > r.step && px > (r.step === 0 ? near : mid) * BLEND) step = r.step; r.step = step; }
      const p = this.parts[r.body * STEPS + step];
      starts[i] = p.start * 4; counts[i] = p.count; triangles += p.count / 3; draws++;
    }
    if (!draws) mesh._multiDrawCount = 0; // nobody in this pass
    if (!light) { this.stats.triangles = triangles; this.stats.draws = draws; }
  }

  // ---------------------------------------------------------------- loading
  load() {
    if (typeof createImageBitmap !== "function") { this.failed = true; return Promise.resolve(false); } // no pictures here: a test
    return this._coming ??= startFirst().then(() => this._load()).catch((error) => { this.failed = true; console.warn("[pit-figures]", error); return false; });
  }

  async _load() {
    const T = this.#T, kit = unfold(await fetchPacked(`${this.files}.bin`)), pictures = [];
    await new Promise((r) => setTimeout(r, 0));
    const open = async (url) => {
      const answer = await get(url, FOR_EXTRAS);
      if (!answer.ok) throw new Error(`${url}: ${answer.status}`);
      return sized(await createImageBitmap(await answer.blob(), { premultiplyAlpha: "none", colorSpaceConversion: "none" }), false, 640);
    };
    for (let i = 0; i < LAYERS; i++) { pictures.push(await open(`${this.files}_${i}.webp`), await open(`${this.files}_${i}_s.webp`)); }
    const g = new T.BufferGeometry(), add = (name, array, n, norm) => g.setAttribute(name, new T.BufferAttribute(array, n, norm));
    add("position", kit.position, 4, true); add("normal", kit.normal, 4, true); add("uv", kit.uv, 2, true); add("aSkin", kit.skin, 4, false); add("aWeight", kit.weight, 4, true); add("aInfo", kit.info, 4, true);
    g.setIndex(new T.BufferAttribute(kit.index, 1)); g.boundingSphere = new T.Sphere(new T.Vector3(), 2);
    this._kit = { g, parts: kit.parts, contacts: crewContacts(kit) };
    this._layers = { pictures, at: 0, labels: paintSuits(pictures[0].width), color: this._array(pictures[0].width, LAYERS + 1, true), shape: this._array(pictures[1].width, LAYERS, false) };
    this.mesh.visible = true; // the pictures go up from its draw, one a frame
    return true;
  }

  /** One picture a frame goes to the graphics card; with the last one the bodies are ready. */
  _upload(renderer) {
    const L = this._layers;
    if (!L) return;
    if (!L.room) { for (const t of [L.color, L.shape]) renderer.initTexture(t); L.room = true; } // for the smaller copies too, before they are switched off below
    if (L.labels) { // what is printed on the suits has a layer of its own
      const from = new this.#T.CanvasTexture(L.labels); L.labels = null; L.color.generateMipmaps = false;
      renderer.copyTextureToTexture(from, L.color, null, new this.#T.Vector3(0, 0, LAYERS), 0); from.dispose(); return;
    }
    if (!this._canvas) { this._canvas = renderer.domElement; this._canvas?.addEventListener?.("webglcontextrestored", this._again); }
    const T = this.#T, i = L.at++, to = i & 1 ? L.shape : L.color, layer = i >> 1, from = new T.Texture(L.pictures[i]);
    to.generateMipmaps = layer === LAYERS - 1;
    renderer.copyTextureToTexture(from, to, null, this._at ??= new T.Vector3(0, 0, 0).setZ(0), 0);
    from.dispose();
    if (L.at < L.pictures.length) { this._at.z = L.at >> 1; return; }
    for (const p of L.pictures) p.close?.();
    const U = this.uniforms;
    if (U.uFigColor.value !== this._blank[0]) { U.uFigColor.value.dispose(); U.uFigShape.value.dispose(); }
    U.uFigColor.value = L.color; U.uFigShape.value = L.shape;
    if (this._kit.g !== this.mesh.geometry) { this.mesh.geometry.dispose(); this.mesh.geometry = this._kit.g; }
    this.parts = this._kit.parts;
    this._layers = null; this._at = null; this.ready = true;
  }

  /** The graphics card has forgotten everything: fetch the pictures again, from the cache of the browser. */
  restore() {
    if (!this.ready && !this._layers) return;
    this.ready = false; this._coming = null; this._layers = null;
    this.load();
  }

  // ---------------------------------------------------------------- people and tools
  /** A row for somebody or something: look = { suit, trim, hat } as [r, g, b] in linear light, `team` the cell of its print, `number`, `design` of the helmet and `wear` 0 to 1. -1 while there is none. */
  take(kind, look) {
    if (!this.ready) return -1;
    const i = this.rows.findIndex((r) => !r.used);
    if (i < 0) return -1;
    const r = this.rows[i];
    r.used = true; r.on = false; r.body = kind; r.step = 2;
    this.dress(i, look); this._count();
    return i;
  }

  dress(i, look) {
    const o = (i * WIDE + LOOK) * 4, d = this.data, kind = this.rows[i].body;
    for (let k = 0; k < 3; k++) { d[o + k] = look.suit[k]; d[o + 4 + k] = look.trim[k]; d[o + 8 + k] = look.hat[k]; }
    d[o + 3] = look.team ?? 0; d[o + 7] = look.number ?? 0; d[o + 11] = (look.design ?? 0) + Math.min(0.96, Math.max(0.02, look.wear ?? 0.3)); d[o + 12] = kind; d[o + 13] = RED[kind]; this._dirty = true;
  }

  /** x, y, z: how far away from the frame of the mesh the frames were made.
   * Give the requested foot heights for the wheel-gun operators. */
  body(i, f, x0 = 0, y0 = 0, z0 = 0, operator = null, room = null, floor = y0) {
    const r = this.rows[i], d = this.data, B = this._rest;
    let w = i * WIDE * 4;
    for (let a = 0; a < NB * 12; a += 12) for (let c = 0; c < 3; c++) {
      const x = f[a + c], y = f[a + 3 + c], z = f[a + 6 + c];
      d[w++] = x * B[a] + y * B[a + 1] + z * B[a + 2]; d[w++] = x * B[a + 3] + y * B[a + 4] + z * B[a + 5]; d[w++] = x * B[a + 6] + y * B[a + 7] + z * B[a + 8];
      d[w++] = x * B[a + 9] + y * B[a + 10] + z * B[a + 11] + f[a + 9 + c] + (c === 0 ? x0 : c === 1 ? y0 : z0);
    }
    if (this._kit?.contacts) drawContacts(this._kit.contacts, r.body, d, i * WIDE * 4, operator, room, x0, floor);
    r.x = f[9] + x0; r.y = f[10] + y0; r.z = f[11] + z0; r.on = true; this._dirty = true;
  }

  /** `arm`: the frame of its moving part (the pad of a jack), if it has one. */
  tool(i, f, x0 = 0, y0 = 0, z0 = 0, arm = f) {
    const r = this.rows[i], d = this.data; let w = i * WIDE * 4;
    for (let n = 0; n < 2; n++) { const m = n ? arm : f; for (let c = 0; c < 3; c++) { d[w++] = m[c]; d[w++] = m[3 + c]; d[w++] = m[6 + c]; d[w++] = m[9 + c] + (c === 0 ? x0 : c === 1 ? y0 : z0); } }
    r.x = f[9] + x0; r.y = f[10] + y0; r.z = f[11] + z0; r.on = true; this._dirty = true;
  }

  hide(i) { if (this.rows[i]) this.rows[i].on = false; }

  drop(i) { const r = this.rows[i]; if (r) { r.on = r.used = false; this._count(); } }

  _count() { let n = 0, top = 0; for (let i = 0; i < CAP; i++) if (this.rows[i].used) { n++; top = i + 1; } this.stats.rows = n; this.top = top; }

  finish() {
    if (this._dirty) { this.boneTex.needsUpdate = true; this._dirty = false; }
    this.mesh.visible = this.top > 0 || !!this._layers || !!this.prewarm;
  }

  setPrewarm(on) { this.prewarm = !!on; this.finish(); }

  dispose() {
    this._canvas?.removeEventListener?.("webglcontextrestored", this._again);
    this.mesh.removeFromParent(); this.mesh.geometry.dispose(); this.mesh.dispose?.(); this.material.dispose(); this.mesh.customDepthMaterial.dispose(); this.boneTex.dispose();
    for (const u of ["uFigColor", "uFigShape"]) this.uniforms[u].value?.dispose?.();
  }
}
