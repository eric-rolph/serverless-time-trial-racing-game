// people-near.js: spectators and campers close to the camera, with faces, hands, hair and real clothes.
//
//   const near = createNearPeople({ atmosphere, crowdVertex, uniforms, pool });   // crowd-mesh.js makes the only one
//   root.add(near.root);  near.load();                    // the files arrive late; until then everything looks as before
//   near.choose(camera, radius, zoom, quality)            // for every camera that sees people; near.hide() for the others
//   nearStage.current?.adopt(crowdLife)                   // crowd-life.js, once its people stand where they belong
//   nearStage.lend(batch)                                 // race-day-world.js, for every group of its people
//
// Nothing here decides what anybody does. The people of the stands are posed by the shader of crowd-mesh.js: the same
// shader is run once more for 39 points per person (three per bone), into a small picture of numbers, and the finer body
// hangs on those bones. The people of crowd-life.js hand over the matrices of their body parts. So a person who comes
// closer keeps the pose, the height, the clothes and the colours.
//
// Seven bodies (man, woman, child, heavy man, older woman, man in an open jacket, woman in a dress), each in three levels,
// share one geometry, one atlas and ONE draw call (multi draw). Hair and hats are one grid of points whose shape comes from
// a table, so everybody carries one hair and one hat at most and no style costs a draw.
import * as THREE from "../vendor/three.module.js";
import { LIP_GLSL, lifeLip } from "./people-lips.js";
import { fitLids, LID_INDICES, LID_POINTS, fitMouth, MOUTH_POINTS, MOUTH_INDICES, blink, faceCue, FACE_VERTEX } from "./people-face.js";
import { GRASP_GLSL } from "./people-grasp.js";
import { atmoCacheKey } from "./lighting.js";
import { get, sceneryImage, stageScenery, FOR_EXTRAS } from "./loader.js";
import { unpacked } from "./packed.js";
import { CAMP_LAMPS, LAMPS_GLSL } from "./camp-lamps.js";

/** Soft dark ellipses, laid on the ground. */
function shadeMaterial(poses) {
  const mat = new THREE.MeshBasicMaterial({ color: 0x05070a, transparent: true, depthWrite: false, fog: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
  mat.name = "Shade below people";
  mat.userData.atOnce = true;
  mat.customProgramCacheKey = () => "PeopleShade_v3";
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uPoseCrowd = poses;
    shader.vertexShader = shader.vertexShader.replace("#include <common>", `#include <common>
attribute float aDark;
attribute vec4 aDeck; // stand origin x/z, trackward unit vector
uniform sampler2D uPoseCrowd;
varying vec4 vShade;`).replace("#include <begin_vertex>", `#include <begin_vertex>
vShade = vec4(position.xz, aDark, 2.0);
if (aDark < 0.0) {
  // Read the very same ankle or pelvis pose as the detailed mesh.
  // An invisible body has a collapsed basis and no contact shadow.
  int packedShadow = int(-aDark) - 1;
  int id = packedShadow & 7, row = packedShadow >> 3;
  bool wheel = id >= 2;
  int joint = wheel ? 0 : (id == 0 ? 27 : 36);
  vec3 anchor = texelFetch(uPoseCrowd, ivec2(joint, row), 0).xyz;
  vec3 ahead = texelFetch(uPoseCrowd, ivec2(joint+2, row), 0).xyz - anchor;
  float size = length(ahead);
  vec2 forward = ahead.xz / max(0.001, length(ahead.xz));
  vec2 across = vec2(forward.y, -forward.x);
  vec2 centre = anchor.xz, scale;
  float opacity;
  if (wheel) {
    float side = (id & 1) == 0 ? 1.0 : -1.0;
    bool rear = id < 4;
    centre += across * side * (rear ? 0.285 : 0.211) + forward * (rear ? -0.055 : 0.275);
    scale = rear ? vec2(0.095, 0.196) : vec2(0.068, 0.102);
    opacity = rear ? 0.49 : 0.41;
  } else {
    float height = anchor.y - instanceMatrix[3].y - 0.070 * size;
    centre += forward * 0.095 * size;
    scale = vec2(0.13, 0.214) * size;
    opacity = 0.46 * (1.0 - smoothstep(0.01, 0.14, height));
  }
  transformed.xz = centre + across * scale.x * position.x + forward * scale.y * position.z;
  float d = distance(cameraPosition, vec3(centre.x, instanceMatrix[3].y, centre.y));
  vShade.z = opacity * smoothstep(0.18, 0.70, size) * (1.0 - smoothstep(13.0, 19.0, d));
  // Clip to this tread so a moving heel cannot shade thin air.
  vShade.w = dot(transformed.xz - aDeck.xy, aDeck.zw) - 0.0636;
}`);
    shader.fragmentShader = shader.fragmentShader.replace("#include <common>", "#include <common>\nvarying vec4 vShade;").replace("#include <color_fragment>", `
float rest = max(1.0 - dot(vShade.xy, vShade.xy), 0.0);
float falloff = vShade.w > 1.5 ? smoothstep(0.0, 0.85, rest)
  : rest * rest * rest * (1.0 - smoothstep(0.50, 0.53, abs(vShade.w)));
diffuseColor.a = vShade.z * falloff;`);
  };
  return mat;
}

/** Draws nothing in the picture: the mesh exists for the shadow pass, which uses the second material. */
function shadowMaterials(uniforms) {
  const seen = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false }), cast = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, side: THREE.DoubleSide });
  seen.name = "Shadow caster only";
  cast.customProgramCacheKey = () => "NearPeopleShadow_v2";
  cast.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      // After three.js's own part: a browser without WEBGL_multi_draw (Firefox) gets its gl_DrawID there
      .replace("#include <batching_pars_vertex>", `#include <batching_pars_vertex>\nuniform vec2 uGrid;\n${VERTEX}`)
      .replace("#include <batching_vertex>", "mat4 batchingMatrix = mat4(1.0);")
      .replace("#include <begin_vertex>", "vec3 transformed, nearNrm;\nnearVertex(transformed, nearNrm);");
  };
  return [seen, cast];
}

/** Pictures of people for the windows of the street circuits (street-city.js); nobody is there until they have loaded. */
export const windowPeople = { value: new THREE.DataTexture(new Uint8Array(4), 1, 1) };
windowPeople.value.needsUpdate = true;

export const nearStage = {
  current: null,
  lent: [],
  /** race-day-world.js: a batch of walkers, vendors and campers whose close figures may be drawn here. */
  lend(batch) { this.lent = this.lent.filter((ref) => ref.deref()); this.lent.push(new WeakRef(batch)); },
};

// Flag bits: those of crowd-mesh.js, and two of its own.
const F = { LONG_SLEEVE: 16, SHORTS: 32, GLASSES: 64, EARS: 128, CUP: 256, KID: 512, SMASHED: 32768, PONCHO: 131072, SLIGHT: 262144, RAGLAN: 524288, APRON: 1048576, BACKWARDS: 2097152, OPEN_GROUND: 4194304 };
const HEAD = { HAIR: 0, CAP: 1, LONG: 2, HAT: 3, BEANIE: 4, SHAVED: 5, BACKWARDS: 6, LONG_CAP: 7 };
export const BODIES = ["man", "woman", "child", "heavy", "elder", "jacket", "dress"];
const BODY = Object.fromEntries(BODIES.map((name, i) => [name, i]));
export const STYLES = ["buzz", "short", "parted", "messy", "curly", "afro", "thin", "long", "wavy", "bob", "bun", "pony", "cap", "beanie", "hat"];
const S = Object.fromEntries(STYLES.map((name, i) => [name, i + 1])); // 0 = none

/** The faces of people_faces.webp, in the order of the picture. tone: 0 light, 1 tan, 2 dark. */
export const FACES = [
  { men: 1, tone: 0, age: 0 }, { men: 1, tone: 0, age: 1 }, { men: 1, tone: 0, age: 2, beard: 1 }, { men: 1, tone: 0, age: 1, beard: 1 }, { men: 1, tone: 1, age: 0 }, { men: 1, tone: 1, age: 1, beard: 1 },
  { men: 1, tone: 0, age: 0 }, { men: 1, tone: 2, age: 1, beard: 1 }, { men: 1, tone: 2, age: 2, beard: 1 }, { men: 1, tone: 2, age: 0 }, { men: 1, tone: 0, age: 2 },
  { women: 1, tone: 0, age: 0 }, { women: 1, tone: 0, age: 1 }, { women: 1, tone: 0, age: 2 }, { women: 1, tone: 1, age: 0 }, { women: 1, tone: 0, age: 0 }, { women: 1, tone: 1, age: 0 }, { women: 1, tone: 2, age: 0 }, { women: 1, tone: 2, age: 1 },
  { kids: 1, tone: 0, boy: 1 }, { kids: 1, tone: 0 }, { kids: 1, tone: 2, boy: 1 }, { kids: 1, tone: 1 }, { kids: 1, tone: 2 },
];
const COLS = 6, ROWS = 4;

const fract = (x) => x - Math.floor(x);
const luma = (packed) => { const r = Math.floor(packed / 65536), g = Math.floor(packed / 256) % 256, b = packed % 256; return (0.3 * r * r + 0.59 * g * g + 0.11 * b * b) / 65025; };
const toneOf = (skin) => { const l = luma(skin); return l > 0.30 ? 0 : l > 0.135 ? 1 : 2; };
const pack = (r, g, b) => { const q = (c) => Math.round(255 * Math.sqrt(Math.max(0, Math.min(1, c)))); return q(r) * 65536 + q(g) * 256 + q(b); };

const _score = new Float32Array(FACES.length);
/** The face for somebody, away from the faces in `near` (a count per face). */
export function pickFace({ kid, slight, skin, beard, grey, seed }, near = null) {
  const tone = toneOf(skin);
  let best = 0, low = 1e9;
  for (let i = 0; i < FACES.length; i++) {
    const f = FACES[i];
    if (kid ? !f.kids : slight ? !f.women : !f.men) continue;
    let s = Math.abs(f.tone - tone) * 2.4 + fract(seed * 917.13 + i * 0.6180339) * 0.9;
    if (!kid && !slight) s += !!f.beard === !!beard ? 0 : 1.1;
    if (!kid) s += grey ? (2 - f.age) * 0.9 : f.age === 2 ? 0.7 : 0;
    if (near) s += near[i] * 3.0;
    _score[i] = s;
    if (s < low) { low = s; best = i; }
  }
  return best;
}

const isGrey = (hair) => { const r = Math.floor(hair / 65536), b = hair % 256; return r > 120 && Math.abs(r - b) < 14; };

/**
 * Give everybody of a stand a face that nobody within a few seats has. It is kept in the free bits 10 to 14 of `kinds`
 * (face + 1). Bits 15–17 carry the matching detailed body to the prop shader.
 */
export function assignFaces(records, count, REC) {
  const grid = new Map(), near = new Uint8Array(FACES.length), CELL = 3.2;
  const key = (x, y, z) => (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) | 0;
  for (let i = 0; i < count; i++) {
    const o = i * REC, kinds = Math.round(records[o + 17]);
    if (kinds >= 1024) continue;
    const x = Math.floor(records[o] / CELL), y = Math.floor(records[o + 1] / CELL), z = Math.floor(records[o + 2] / CELL), fl = records[o + 6];
    near.fill(0);
    for (let a = -1; a < 2; a++) for (let b = -1; b < 2; b++) for (let c = -1; c < 2; c++) {
      const list = grid.get(key(x + a, y + b, z + c));
      if (list) for (let k = 0; k < list.length; k += 4) {
        const dx = list[k] - records[o], dy = list[k + 1] - records[o + 1], dz = list[k + 2] - records[o + 2], d = dx * dx + dy * dy + dz * dz;
        if (d < CELL * CELL) near[list[k + 3]] += d < 1 ? 9 : d < 3 ? 4 : 1; // beside, within reach, or a few seats away
      }
    }
    const face = pickFace({ kid: fl & F.KID, slight: fl & F.SLIGHT, skin: records[o + 11], beard: (kinds >> 9) & 1, grey: isGrey(records[o + 12]), seed: records[o + 4] }, near);
    const body = bodyOf({ kid: fl & F.KID, slight: fl & F.SLIGHT, flags: fl, design: kinds & 15,
      grey: isGrey(records[o + 12]), girth: records[o + 18], gown: (fl & F.SHORTS) && records[o + 10] === records[o + 8] });
    records[o + 17] = kinds | ((face + 1) << 10) | (body << 15);
    const k = key(x, y, z), list = grid.get(k);
    if (list) list.push(records[o], records[o + 1], records[o + 2], face); else grid.set(k, [records[o], records[o + 1], records[o + 2], face]);
  }
}

/** Hair and hat of a person: [hair, hat], numbers of STYLES + 1. */
export function hairAndHat(head, { kid, slight, face, tone, seed, dark }, out) {
  const r = fract(seed * 433.7), f = FACES[face] ?? FACES[0], old = f.age === 2, boy = kid && f.boy;
  const pick = (...list) => list[Math.floor(r * list.length)];
  let hair = 0, hat = 0;
  if (head === HEAD.LONG || (head === HEAD.LONG_CAP)) hair = tone === 2 ? pick(S.long, S.curly, S.bun, S.afro) : pick(S.long, S.wavy, S.long, S.wavy, S.bob);
  else if (slight && !boy) hair = old ? S.short : tone === 2 ? pick(S.bun, S.afro, S.curly) : pick(S.bob, S.bun, S.pony);
  else hair = tone === 2 ? pick(S.buzz, S.buzz, S.curly, S.afro) : old ? pick(S.thin, S.short, S.thin) : dark ? pick(S.short, S.parted, S.messy, S.curly, S.short) : pick(S.short, S.parted, S.messy, S.short);
  if (head === HEAD.SHAVED) hair = 0;
  if (head === HEAD.CAP || head === HEAD.BACKWARDS || head === HEAD.LONG_CAP) hat = S.cap;
  else if (head === HEAD.HAT) hat = S.hat;
  else if (head === HEAD.BEANIE) hat = S.beanie;
  if (hat && !(hair === S.long || hair === S.wavy || hair === S.pony || hair === S.bun)) hair = slight && !boy && tone !== 2 ? S.pony : S.buzz;
  out[0] = hair; out[1] = hat;
  return out;
}

const DARK_HAIR = [pack(0.012, 0.009, 0.007), pack(0.026, 0.017, 0.012)];
/** The colour of the hair as drawn from near: dark skin comes with dark or grey hair. */
const hairOf = (hair, tone, seed) => (tone === 2 && !isGrey(hair) ? DARK_HAIR[seed < 0.5 ? 0 : 1] : hair);

/** Which of the bodies fits: the clothes and the girth of the far figure decide, so nothing changes on the way in. */
export function bodyOf({ kid, slight, girth, design, flags, grey, gown }) {
  if (kid) return BODY.child;
  if (slight) return gown ? BODY.dress : grey || girth > 0.075 ? BODY.elder : BODY.woman;
  if (girth > 0.13) return BODY.heavy;
  return (design === 8 || design === 9) && flags & F.LONG_SLEEVE ? BODY.jacket : BODY.man;
}

// ---------------------------------------------------------------------------
// Bones: pelvis, torso, head, then upper arm and forearm left and right, then thigh, shin and foot left and right
// ---------------------------------------------------------------------------
const BONES = 13, POINTS = BONES * 3;
// (chain, blend to the next joint, colour slot) and the joint in the rest frame of that chain, as crowd-mesh.js counts them
const JOINTS = [
  [0, 0, 0, 0, -0.05, 0], [0, 1, 0, 0, 0.06, 0], [1, 1, 15, 0, 0, 0],
  [2, 0, 1, 0, 0, 0], [2, 1, 2, 0, -0.28, 0], [3, 0, 1, 0, 0, 0], [3, 1, 2, 0, -0.28, 0],
  [4, 0, 4, 0, 0, 0], [4, 1, 5, 0, -0.40, 0], [6, 1, 6, 0, 0, 0], [5, 0, 4, 0, 0, 0], [5, 1, 5, 0, -0.40, 0], [7, 1, 6, 0, 0, 0],
];

const LEVELS = 3;
const DAY = 8192; // rows of race-day-world.js are counted from here
const INSTANCE = 16; // floats per person: iP seed flags scale ground | iC shirt trim trousers skin | iD hair hat design+16*body girth | iN row (below 0 crowd-life.js, from DAY on race-day-world.js) face hair hat
const BODY_TEXELS = BONES * 3 + 3;

const VERTEX = /* glsl */ `
attribute vec4 nUv;      // place in the atlas, place in the picture of the face
attribute vec4 nBone;
attribute vec4 nWeight;
attribute vec4 nEx;
uniform highp sampler2D uPeople;  // one row per person
uniform highp sampler2D uBodies;  // bones at rest and cuts, then the driver's marker grip
uniform highp sampler2D uPoseCrowd;
uniform highp sampler2D uPoseLife;
uniform highp sampler2D uPoseDay;
uniform highp sampler2D uShapes;
uniform float uCrowdWet;
uniform float uCrowdNight;
varying vec4 vNA;        // texture coordinate, place along the arm and the leg
varying vec4 vNB;        // place on the body at rest, and how far the skin faces forward
varying vec4 vNK;        // part, design, face, shoulder weight or edge
varying vec4 vNF;        // short trousers, long sleeves, raglan, apron
varying vec4 vNS;        // seed, wet coat, hair style, hat style
varying vec4 vNShirt;    // and light that reaches this height
varying vec4 vNTrim;     // and lamp light
varying vec3 vNPants;
varying vec3 vNSkin;
varying vec3 vNHair;
varying vec3 vNHat;
varying vec4 vNFace;     // place in the picture of the face (below the neck: surely trousers), place in the picture of the folds
varying float vNSure;    // 1 surely shirt, 0 surely not, between: the picture decides
flat varying vec4 uHead; // middle of the skull (y, z), crown, base of the neck
flat varying vec4 uTrunk;// hip height, middle of the trunk (z), shoulder height, body
flat varying vec4 uCut;  // hem and collar of the shirt, armpit height, shoulder seam

vec3 nUnpack(float f) {
  float r = floor(f / 65536.0), g = floor((f - r * 65536.0) / 256.0);
  vec3 c = vec3(r, g, f - r * 65536.0 - g * 256.0) / 255.0;
  return c * c;
}
float nHas(int fl, int bit) { return (fl & bit) != 0 ? 1.0 : 0.0; }

${LIP_GLSL}
${GRASP_GLSL}
${FACE_VERTEX}
int nFrom = 0;   // who carries the pose: 0 a figure of the stands, 1 one of crowd-life.js, 2 one of race-day-world.js
float nCurl = 0.0;
vec2 nLap = vec2(0.0);
vec2 nWrist = vec2(0.0);
void nearBone(int k, int row, out vec3 o, out mat3 M) {
  vec3 y, z;
  if (nFrom == 0) {
    vec4 origin = texelFetch(uPoseCrowd, ivec2(k * 3, row), 0);
    vec4 up = texelFetch(uPoseCrowd, ivec2(k * 3 + 1, row), 0);
    vec4 ahead = texelFetch(uPoseCrowd, ivec2(k * 3 + 2, row), 0);
    o = origin.xyz; y = up.xyz; z = ahead.xyz;
    nCurl = origin.w; nLap = vec2(up.w, ahead.w);
  }
  else if (nFrom == 2) { o = texelFetch(uPoseDay, ivec2(k * 3, row), 0).xyz; y = texelFetch(uPoseDay, ivec2(k * 3 + 1, row), 0).xyz; z = texelFetch(uPoseDay, ivec2(k * 3 + 2, row), 0).xyz; }
  else {
    vec4 origin = texelFetch(uPoseLife, ivec2(k * 3, row), 0);
    vec4 up = texelFetch(uPoseLife, ivec2(k * 3 + 1, row), 0);
    vec4 ahead = texelFetch(uPoseLife, ivec2(k * 3 + 2, row), 0);
    o = origin.xyz; y = up.xyz; z = ahead.xyz;
    nCurl = origin.w; nWrist = vec2(up.w, ahead.w);
  }
  y -= o; z -= o;
  float s = length(y);
  vec3 x = cross(y, z);
  x *= s * inversesqrt(max(dot(x, x), 1e-20));
  z = cross(x, y);
  z *= s * inversesqrt(max(dot(z, z), 1e-20));
  M = mat3(x, y, z);
}

void nearVertex(out vec3 oPos, out vec3 oNrm) {
  vec4 iP = texelFetch(uPeople, ivec2(0, gl_DrawID), 0), iC = texelFetch(uPeople, ivec2(1, gl_DrawID), 0), iD = texelFetch(uPeople, ivec2(2, gl_DrawID), 0), iN = texelFetch(uPeople, ivec2(3, gl_DrawID), 0);
  int body = int(iD.z / 16.0 + 0.01);
  nFrom = iN.x < 0.0 ? 1 : iN.x > ${DAY - 0.5} ? 2 : 0;
  uHead = texelFetch(uBodies, ivec2(${BONES * 3}, body), 0); uTrunk = texelFetch(uBodies, ivec2(${BONES * 3 + 1}, body), 0); uCut = texelFetch(uBodies, ivec2(${BONES * 3 + 2}, body), 0);
  int kind = int(nEx.x + 0.5), fl = int(iP.y + 0.5), hair = int(iN.z + 0.5), hat = int(iN.w + 0.5), row = int(mod(abs(iN.x), ${DAY}.0) - 0.5);
  float arm = nEx.y / 80.0, leg = nEx.z / 80.0, seed = iP.x, girth = iD.w, edge = 1.0;
  vec3 p = position * 2.0, n = normal;
  vec4 b = nBone, w = nWeight;
  bool show = kind == 0 || kind == 9 || (kind == 1 && (fl & ${F.SHORTS}) != 0 && body != ${BODY.dress}) || (kind == 2 && (fl & ${F.GLASSES}) != 0) || (kind == 3 && hat == ${S.cap}) || (kind == 6 && (fl & ${F.EARS}) != 0);
  if (kind == 4 || kind == 5) {
    int style = kind == 4 ? hair : hat;
    show = style > 0;
    if (show) {
      int id = int(nUv.x * uGrid.x + 0.5) * int(uGrid.y + 0.5) + int(nUv.y * (uGrid.y - 1.0) + 0.5);
      vec4 a = texelFetch(uShapes, ivec2(id * 2, style - 1 + body * ${STYLES.length}), 0), c = texelFetch(uShapes, ivec2(id * 2 + 1, style - 1 + body * ${STYLES.length}), 0);
      p = a.xyz + c.xyz * 0.0021 * nEx.y; n = c.xyz; edge = c.w;
      b = vec4(2.0, 1.0, 0.0, 0.0); w = vec4(1.0 - a.w, a.w, 0.0, 0.0);
      // Tuck hair beneath the crown towards the centre of the skull.
      // Strand normals can point sideways or down at the parting.
      if (kind == 4 && hat > 0 && hair != ${S.buzz}) {
        vec3 root = vec3(0.0, uHead.x, uHead.y);
        float fit = smoothstep(.002, .046, p.y - root.y);
        p -= fit * (p - root) * vec3(.24, .19, .24);
      }
    }
  }
  if (kind == 3 && (fl & ${F.BACKWARDS}) != 0) { p = vec3(-p.x, p.y - 0.062 - 0.10 * (p.z - uHead.y - 0.09), 2.0 * uHead.y - p.z - 0.004); n.xz = -n.xz; }
  vNB = vec4(p, n.z);
  // A seated knee has to bend in the same place on both layers.
  // The bare leg is rigid as far as the last ring above the kneecap.
  // Give both hems and trouser legs the same support under the palm.
  if (kind == 0 && ((fl & ${F.SHORTS}) != 0 || (nFrom == 0 && (fl & 3) == 0)) && body != ${BODY.dress} && leg > 0.34 && leg < 1.32 && arm < 0.01 && nBone.x >= 7.0) {
    float thigh = p.x > 0.0 ? 7.0 : 10.0;
    float across = smoothstep(0.34, 0.67, leg) * (1.0 - smoothstep(0.89, 1.28, leg));
    float shin = 0.5 * smoothstep(0.85, 1.0, leg);
    vec4 upper = 1.0 - step(0.5, abs(b - thigh));
    vec4 lower = 1.0 - step(0.5, abs(b - thigh - 1.0));
    w = mix(w, mix(upper, lower, shin), across);
  }
  // The build of the person, on the body at rest
  float trunk = kind == 0 && arm < 0.01 ? smoothstep(uTrunk.x - 0.30, uTrunk.x - 0.02, p.y) * (1.0 - smoothstep(uTrunk.z, uTrunk.z + 9.0, p.y)) * step(p.y, uHead.w) : 0.0;
  if (trunk > 0.0) {
    float q = (p.y - uTrunk.x - 0.17) / 0.17, waist = exp(-q * q), dz = p.z - uTrunk.y;
    p.x *= 1.0 + trunk * girth * (0.55 * waist + 0.25);
    p.z = uTrunk.y + dz * (1.0 + trunk * (girth * 0.35 + (dz > 0.0 ? 1.9 * max(girth, 0.0) * waist : 0.0)));
  }
  float coat = nHas(fl, ${F.PONCHO}) * smoothstep(0.25, 0.5, uCrowdWet), sleeves = max(nHas(fl, ${F.LONG_SLEEVE}), step(0.5, coat));
  // The short cuff folds back on itself. Give the bare forearm a sleeve
  // below that fold. Moving its opposing faces along their normals tears it.
  if (kind == 0 && sleeves > 0.5) {
    float start = body == ${BODY.jacket} ? 1.90 : body == ${BODY.elder} ? 1.30 : 0.68;
    float below = smoothstep(start, start + 0.30, arm) * (1.0 - smoothstep(1.90, 1.95, arm));
    p += n * (0.0125 - 0.006 * smoothstep(0.8, 1.7, arm) + 0.0025 * sin(arm * 23.0 + p.z * 40.0 + seed * 9.0)) * below;
  }

  // Everything is weighed relative to the head: far from the origin of the world the smallest rounding of a weight would show.
  vec3 pos = vec3(0.0), nrm = vec3(0.0), o, here;
  float sum = 0.0, shoulder = 0.0;
  mat3 M;
  nearBone(2, row, here, M);
  if (nBone.x == 2.0 && nEx.z > 253.0) {
    // On head vertices this byte labels the edges of the lips.
    edge = nEx.z - 254.0;
    leg = 0.0;
  }
  if (kind == 7 || kind == 8) {
    float closed = max(fract(iN.y) * 4.0, nFrom == 1 ? nWrist.x : 0.0);
    show = closed > 0.008;
    edge = nEx.z;
    arm = closed; leg = 0.0;
    moveLid(closed, kind == 7, p, n);
  }
  for (int i = 0; i < 4; i++) {
    if (w[i] < 0.004) continue;
    int k = int(b[i] + 0.5);
    nearBone(k, row, o, M);
    vec4 b0 = texelFetch(uBodies, ivec2(k * 3, body), 0), b1 = texelFetch(uBodies, ivec2(k * 3 + 1, body), 0), b2 = texelFetch(uBodies, ivec2(k * 3 + 2, body), 0), q = vec4(p, 1.0);
    vec3 l = vec3(dot(b0, q), dot(b1, q), dot(b2, q));
    vec3 bindHand = l;
    if (k == 2) l *= lifeHeadScale(seed);
    else if (k > 2 && k < 7) l.xz *= 1.0 + girth * 0.30;
    else if (k > 6 && k != 9 && k != 12) {
      l.xz *= 1.0 + girth * 0.35;
      // Keep the thigh inside the shorts as the knee rolls forward.
      // Both shells meet the same joint at the kneecap.
      if (kind == 1 && leg < 1.0) l.xz *= .78 + .22 * smoothstep(.77, .98, leg);
    }
    vec3 ln = vec3(dot(b0.xyz, n), dot(b1.xyz, n), dot(b2.xyz, n));
    if (k == 2 && (kind == 0 || kind == 9) && nFrom != 2 && nCurl > 0.001) moveJaw(nCurl, iN.y, nUv.zw, l, ln);
    // When the arm lifts overhead the arm and chest move in
    // opposite directions. Carry the fabric between them around
    // the shoulder. Use the same arc on both sides of each seam.
    if (kind == 0 && (k == 3 || k == 5)) {
      shoulder = w[i];
      if (w[i] < 0.999 && arm < 0.84) {
        float lift = smoothstep(-0.40 * iP.z, 0.86 * iP.z, -M[1].y);
        float arc = 1.22 * (1.0 - w[i]) * lift * (1.0 - smoothstep(0.109, 0.26, length(l)));
        float phase = 0.5 - w[i];
        l.yz += arc * ((0.21 + 1.29 * phase) * l.yz + (1.0 + 0.46 * phase) * vec2(-l.z, l.y));
      }
    }
    vec3 bindNormal = ln;
    // The gesture wrist stores palm contact above the normal grip range.
    // The negative right-hand channel belongs to the pit wall.
    bool releasing = nFrom == 1 && nWrist.y >= 11.0;
    float clap = nFrom == 1 && nWrist.y > 6.5 ? max(0.0, nCurl - 1.0) : 0.0;
    if (nFrom == 0 && k == 6 && ((fl & ${F.CUP}) != 0 || nCurl > 1.0) && arm > 1.91) {
      // A seated patron keeps the serving in hand from rest to the lips.
      // Here the alpha carries wrist pitch. The prop scales with its owner.
      // A shaft has the same wrist pivot as a cup but a tighter grip.
      bool pole = nCurl > 1.0;
      if (pole) lifePole(body, bindHand, bindNormal, l, ln);
      else lifeGrasp(body, -1.0, 1.0, 1.0, bindHand, bindNormal, l, ln);
      float s = (pole ? nCurl - 2.0 : nCurl) * smoothstep(1.91, 2.20, arm);
      float c = sqrt(max(0.0, 1.0 - s*s));
      mat2 bend = mat2(c, s, -s, c);
      l.yz = bend * (l.yz + vec2(0.241, 0.0)) - vec2(0.241, 0.0);
      ln.yz = bend * ln.yz;
    } else if (nCurl > 2.5 && nFrom == 1 && k == 6 && nBone.x == 6.0 && arm >= 1.95) {
      if (body == ${BODY.child}) {
        // Only the two closer skins have a thumb to open over the edge.
        if (nEx.z != 1.0) l.xy += (nCurl - 3.0) * (65535.0 * nUv.zw - 32768.0) * 0.000002;
      } else if (body == ${BODY.man}) {
        // The grip was fitted in the forearm frame. Blend out sleeve
        // width at the cuff so the pads stay on the fixed-size barrel.
        int at = int(65535.0 * nUv.z + 0.5);
        ivec2 cell = ivec2(at % ${BODY_TEXELS}, at / ${BODY_TEXELS});
        l = texelFetch(uBodies, cell, 0).xyz + (l - bindHand) * (1.0 - smoothstep(0.245, 0.300, -bindHand.y));
        ln = texelFetch(uBodies, cell + ivec2(1, 0), 0).xyz;
      }
    } else if (nFrom == 1 && k == 6 && nCurl < 0.0 && nBone.x == 6.0 && arm > 1.91) {
      // The face coordinate is unused on hand vertices.
      float offset = (65535.0 * nUv.w - 32768.0) * 0.000002;
      l.x -= nCurl * offset * (1.0 + girth * 0.30);
    } else if (nFrom != 2 && (k == 4 || k == 6) && arm > 2.2) {
      // Bend the fingers towards the palm, leaving the wrist in the
      // forearm frame. The pose texture carries grip in its spare alpha.
      float side = k == 4 ? 1.0 : -1.0;
      float s = side * (clap > 0.0 ? 0.0 : nCurl) * smoothstep(2.2, 2.94, arm);
      float c = sqrt(max(0.0, 1.0 - s * s));
      mat2 flex = mat2(c, -s, s, c);
      vec2 knuckle = vec2(-0.018 * side, body == ${BODY.heavy} ? -0.362 : -0.317);
      vec2 rest = l.xy, restNormal = ln.xy;
      if (nFrom == 1 && nCurl > 0.88 && (releasing || all(equal(nWrist, vec2(0.0))))) {
        vec2 joint = knuckle - vec2(0.010 * side, 0.058);
        float close = 1.50 * smoothstep(0.88, 0.975, nCurl);
        float bend = side * close * smoothstep(-0.014, 0.023, joint.y - l.y);
        float sn = sin(bend), cs = cos(bend);
        mat2 distal = mat2(cs, -sn, sn, cs);
        l.xy = joint + distal * (l.xy - joint);
        ln.xy = distal * ln.xy;
      }
      l.xy = knuckle + flex * (l.xy - knuckle);
      ln.xy = flex * ln.xy;
      if (nFrom == 1 && nWrist.y > 6.5 && clap == 0.0 && nCurl > 0.48) {
        // Only a spectator's raised fist. Each bind hand has a different
        // knuckle centre (xy), finger length (z) and relaxed curl (w).
        vec4 rig;
        if (body == ${BODY.man}) rig = vec4(0.003, 0.341, 0.088, 0.043);
        else if (body == ${BODY.woman}) rig = vec4(0.011, 0.336, 0.109, 0.024);
        else if (body == ${BODY.child}) rig = vec4(0.007, 0.350, 0.100, 0.029);
        else if (body == ${BODY.heavy}) rig = vec4(0.021, 0.399, 0.096, 0.024);
        else if (body == ${BODY.elder}) rig = vec4(0.010, 0.330, 0.106, 0.038);
        else if (body == ${BODY.jacket}) rig = vec4(0.000, 0.324, 0.099, 0.026);
        else rig = vec4(-0.008, 0.351, 0.095, 0.008);
        // The simplified fingers span the whole palm in one triangle.
        // Shorten their arc so the tip cannot fold back through its base.
        bool coarse = nEx.z == 1.0;
        if (coarse && body == ${BODY.child}) rig.yz += vec2(0.018, -0.018);
        float h = -rest.y - rig.y, t = max(0.0, h) / rig.z;
        float pressure = smoothstep(0.36, 0.975, nCurl);
        float angle = (coarse ? 2.0 : 4.07) * pressure;
        float radius = rig.z * (1.0 - (coarse ? 0.48 : 0.20) * pressure) / angle;
        float x = (-side * rest.x - rig.x - rig.w * t * pressure)
          * (1.0 - 0.30 * pressure * smoothstep(0.0, 0.4, t));
        // Preserve thickness inside the curve without inverting the skin.
        float d = radius - x, span = radius * 0.31;
        float r = d >= span ? d : span / (2.0 - d / span);
        float sn = sin(angle * t), cs = cos(angle * t);
        vec2 folded = vec2(-side * (rig.x + radius - r * cs), -rig.y - min(0.0, h) - r * sn);
        // Use the longest blend that still lets the tips pass around
        // the palm instead of taking a shortcut through it.
        float closed = coarse ? 0.70 : body == ${BODY.man} ? 0.82 : 0.92;
        float amount = smoothstep(0.48, closed, nCurl) * smoothstep(-0.038, 0.0, h);
        if (releasing) amount *= nWrist.y - 11.0;
        l.xy = mix(l.xy, folded, amount);
        ln.xy = mix(ln.xy, mat2(cs, -side * sn, side * sn, cs) * restNormal, amount);
      }
    }
    if (nFrom == 0 && (k == 4 || k == 6) && arm > 1.91 && any(notEqual(nLap, vec2(0.0)))) {
      // The hand changes direction at the cuff, not at the elbow.
      vec2 a = nLap * smoothstep(1.91, 2.20, arm), c = cos(a), s = sin(a);
      mat2 pitch = mat2(c.x, s.x, -s.x, c.x), turn = mat2(c.y, s.y, -s.y, c.y);
      l.y += 0.241;
      l.yz = turn * l.yz; l.xy = pitch * l.xy;
      ln.yz = turn * ln.yz; ln.xy = pitch * ln.xy;
      l.y -= 0.241;
    } else if (nFrom == 1 && (k == 4 || k == 6) && arm > 1.27 && !releasing && any(notEqual(nWrist, vec2(0.0)))) {
      // Pronation comes from the forearm. Spreading the roll back
      // towards the elbow keeps the wrist from pinching on a steep sip.
      float pronation = smoothstep(1.27, 2.13, arm);
      float cuff = smoothstep(1.91, 2.20, arm);
      // Bring each palm to the underside of the board. The larger
      // model's thumb base sits 10 mm higher than the jacketed hand.
      // The last component carries one bend plus the wrist mode.
      // A spectator has pre-curled fingers and a shorter palm than
      // the simple rig. Account for the cuff width before turning it.
      bool gesture = nWrist.y > 6.5;
      bool palmUp = nWrist.y > 2.5;
      float fit = body == ${BODY.dress} ? 0.013 : body == ${BODY.man} ? -0.007 : -0.003;
      vec2 settle = vec2(0.0);
      if (gesture) {
        // The skin above widens with the sleeve. Offset both wrists
        // by that extra thickness so the palms meet across the body.
        if (body == ${BODY.man}) fit = -0.0175 - 0.018 * girth;
        else if (body == ${BODY.woman}) fit = -0.0105 - 0.014 * girth;
        else if (body == ${BODY.child}) fit = -0.0146 - 0.018 * girth;
        else if (body == ${BODY.heavy}) fit = -0.0117 - 0.016 * girth;
        else if (body == ${BODY.elder}) fit = -0.0136 - 0.014 * girth;
        else if (body == ${BODY.jacket}) fit = -0.0129 - 0.014 * girth;
        else fit = 0.0013 - 0.010 * girth;
        // Turn the thumb away and roll both pads in as the fingers uncurl.
        if (clap > 0.0) {
          // Roll, bend and pad offset in this body's forearm frame.
          // Coarse knuckles need a little more bend at contact.
          vec4 palm;
          if (body == ${BODY.man}) palm = vec4(0.300, -0.060, -0.00595 - 0.0170 * girth, 0.094 + 0.009 * girth);
          else if (body == ${BODY.woman}) palm = vec4(0.375, 0.065, 0.00707 - 0.0168 * girth - 0.006 * girth * girth, 0.091);
          else if (body == ${BODY.child}) palm = vec4(0.300, 0.015, 0.00318 - 0.0172 * girth, 0.155 + 0.032 * girth);
          else if (body == ${BODY.heavy}) palm = vec4(0.375, -0.035, 0.00325 - 0.0166 * girth, 0.087 + 0.012 * girth);
          else if (body == ${BODY.elder}) palm = vec4(0.150, -0.060, -0.00127 - 0.0160 * girth, 0.138 + 0.025 * girth);
          else if (body == ${BODY.jacket}) palm = vec4(0.300, -0.035, 0.00632 - 0.0145 * girth, 0.183 + 0.042 * girth);
          else palm = vec4(0.225, -0.185, 0.00855 - 0.0090 * girth, 0.094 + 0.033 * girth);
          // A tucked elbow changes the plane the palm rotates in.
          // Keep the pad facing the other hand as it rolls in, and
          // allow for the 5 mm between the two rigs' wrist pivots.
          // The open-floor wrist pitch is 0.284 plus the 0.474 rig offset.
          float tilt = clamp((k == 4 ? 1.0 : -1.0) * (nWrist.y - 8.0) - 0.758, -0.24, 0.18);
          palm.z -= tilt * (0.00447 - 0.00115 * tilt + (body == ${BODY.heavy} ? 0.021 * min(0.0, girth) : 0.0));
          palm.y += (0.53 + 0.27 * tilt) * palm.x * palm.x * tilt;
          palm.x *= 1.0 + tilt * (0.61 + tilt * (0.91 + 0.84 * tilt));
          fit = mix(fit, palm.z, clap);
          if (nEx.z == 1.0) palm.y -= palm.w;
          settle = palm.xy * (k == 4 ? clap : -clap);
        } else fit *= 1.0 - smoothstep(0.46, 0.75, nCurl);
      } else if (palmUp) {
        if (body == ${BODY.dress}) fit = 0.019;
        else if (body == ${BODY.heavy} || body == ${BODY.man}) fit = -0.010;
        else if (body == ${BODY.jacket}) fit = 0.001;
        else fit = body == ${BODY.child} ? -0.008 : -0.004;
      }
      l.x += (k == 4 ? -1.0 : 1.0) * fit * cuff * smoothstep(0.0, 0.12, length(nWrist));
      // A flat palm supports the tray from below. Its bend is across
      // the wrist, about the same axis as the closing fingers.
      vec2 angles = vec2((nWrist.x + settle.x) * pronation, (nWrist.y + settle.y - (gesture ? 8.0 : palmUp ? 4.0 : 0.0)) * cuff);
      vec2 cs = cos(angles), sn = sin(angles);
      mat2 bend = mat2(cs.y, sn.y, -sn.y, cs.y);
      mat2 roll = mat2(cs.x, -sn.x, sn.x, cs.x);
      if (palmUp) {
        l.xy = bend * (l.xy + vec2(0.0, 0.241)) - vec2(0.0, 0.241);
        ln.xy = bend * ln.xy;
      } else if (cuff > 0.0) {
        // Spread around the vessel as the hand moves in. Bringing the
        // thumb straight across to the opposite side would pierce it.
        float closeHand = smoothstep(0.15, 0.84, nCurl);
        float ready = max(closeHand, smoothstep(0.0, 0.18, length(nWrist)));
        lifeReceive(body, k == 4 ? 1.0 : -1.0, length(M[0]), ready, 1.0 - closeHand, true, bindHand, bindNormal, l, ln);
        l.yz = bend * (l.yz + vec2(0.241, 0.0)) - vec2(0.241, 0.0);
        ln.yz = bend * ln.yz;
      }
      l.xz = roll * l.xz;
      ln.xz = roll * ln.xz;
    }
    pos += w[i] * (o - here + M * (show ? l : vec3(0.0)));
    sum += w[i];
    nrm += w[i] * (M * ln);
  }
  pos = here + pos / max(sum, 0.01);
  // The panels of a skirt bridge both seated thighs. With independent
  // thigh weights the centre seam buckles as the two knees turn out.
  if (nFrom == 0 && body == ${BODY.dress} && kind == 0 && (fl & 3) == 0 &&
      arm < 0.01 && p.y < 1.02 && nEx.w > 125.0) {
    vec3 hl, hr;
    mat3 tl, tr;
    nearBone(7, row, hl, tl);
    nearBone(10, row, hr, tr);
    vec3 axis = -0.5 * (tl[1] + tr[1]);
    float scale = max(0.01, length(tl[1]));
    float sitting = smoothstep(-0.86, -0.33, axis.y / scale);
    if (sitting > 0.0) {
      vec3 F = normalize(axis), U = normalize(cross(F, hl - hr)), R = cross(U, F);
      float drop = max(0.0, 0.915 - p.y);
      float around = clamp((vNB.z + 0.015) / 0.173, -1.0, 1.0);
      float knee = smoothstep(0.305, 0.502, drop);
      float spread = dot(R, tr[1] - tl[1]) / scale;
      float span = vNB.x * (1.0 + spread * drop * 2.0);
      float centre = smoothstep(0.0, 0.11, abs(span));
      float height = 0.72 * vNB.z + 0.016 + 0.012 * centre;
      height -= knee * (0.093 + 0.019 * around);
      float forward = 0.818 * drop + around * mix(0.069, 0.114, knee);
      vec3 drape = (hl + hr) * 0.5 + scale * (R * span + F * forward + U * height);
      float hold = sitting * smoothstep(0.0, 0.18, drop) * smoothstep(126.0, 255.0, nEx.w);
      pos = mix(pos, drape, hold);
      vec3 normalFold = R * n.x + F * (-n.y + 1.18 * knee * n.z) + U * n.z;
      nrm = mix(nrm, normalFold, hold);
    }
  }
  if (!show) { pos = here; nrm = vec3(0.0, 1.0, 0.0); }
  oPos = pos;
  oNrm = normalize(nrm + vec3(0.0, 1e-6, 0.0));

  vec3 oil = fract(seed * 311.7) < 0.45 ? vec3(0.62, 0.70, 0.76) : fract(seed * 311.7) < 0.75 ? vec3(0.72, 0.52, 0.06) : vec3(0.10, 0.22, 0.46);
  float open = nHas(fl, ${F.OPEN_GROUND}), hgt = (pos.y - iP.w) / max(iP.z, 0.1), ao = mix(mix(0.50, 0.66, open), 1.0, smoothstep(0.0, 1.05, hgt)) * mix(0.93, 1.0, open);
  float lot = fract(sin((seed * 7.3 + 0.17) * 12.9898 + 0.31 * 78.233) * 43758.5453); // the shade he stands in at night, as in crowd-mesh.js
  ao *= mix(1.0, 0.40 + 0.80 * lot * lot, 0.85 * uCrowdNight);
  vNA = vec4(nUv.xy, arm, arm > 1.91 ? 0.0 : leg);
  vec2 cell = nUv.xy * vec2(4.0, 2.0), in_ = fract(cell);
  vNFace = vec4(nUv.z, nUv.w * 2.0 - 0.5, in_.x < 0.8 ? (floor(cell) + vec2(in_.x * 1.25, in_.y)) * vec2(0.25, 0.5) : vec2(-1.0));
  vNSure = nEx.w / 255.0;
  vNK = vec4(nEx.x, mod(iD.z, 16.0), iN.y, kind == 0 ? shoulder : edge);
  vNF = vec4(nHas(fl, ${F.SHORTS}), sleeves, nHas(fl, ${F.RAGLAN}), nHas(fl, ${F.APRON}));
  vNS = vec4(seed, coat, iN.z, iN.w);
  vNShirt = vec4(mix(nUnpack(iC.x), oil, coat), ao);
  vNTrim = vec4(mix(nUnpack(iC.y), oil * 0.85, coat), uCrowdNight * mix(0.045, 0.17, open) * (0.65 + 0.35 * oNrm.y) * ao);
  vNPants = nUnpack(iC.z);
  vNSkin = nUnpack(iC.w);
  vNSkin *= mix(vec3(1.0), vec3(0.94, 0.84, 0.77), smoothstep(0.30, 0.60, vNSkin.g)); // the palest skin is not chalk in the sun
  vNHair = nUnpack(iD.x);
  vNHat = mix(nUnpack(iD.y), oil, coat);
}
`;

const FRAGMENT = /* glsl */ `
uniform float uCrowdNight;
uniform sampler2D uMask;
uniform sampler2D uFolds;
uniform sampler2D uFaces;
uniform sampler2D uShirts;
uniform sampler2D uStrands;
flat varying vec4 uHead;
flat varying vec4 uTrunk;
flat varying vec4 uCut;
varying vec4 vNFace;
varying float vNSure;
varying vec4 vNA;
varying vec4 vNB;
varying vec4 vNK;
varying vec4 vNF;
varying vec4 vNS;
varying vec4 vNShirt;
varying vec4 vNTrim;
varying vec3 vNPants;
varying vec3 vNSkin;
varying vec3 vNHair;
varying vec3 vNHat;
float nRough = 0.86, nFold = 0.0, nStrand = 0.0;

vec3 nearShirt(float shade) {
  float f = abs(vNB.x) - uCut.w;
  // The seam of the sleeve; raglan sleeves are cut from the neck down to the armpit.
  float seam = vNF.z > 0.5 ? f + (vNB.y - uCut.z) * 0.50 : f;
  float sleeve = vNB.y > uCut.z - 0.12 ? smoothstep(-0.0015, 0.0015, seam) : 0.0;
  float u = atan(vNB.x, vNB.z - uTrunk.y) / 6.2831853 + 0.5, v = (vNB.y - uCut.x) / (uCut.y - uCut.x), k = floor(vNK.y + 0.5);
  float u2 = fract(u + 0.5);
  v = uTrunk.w > ${BODY.dress - 0.5} ? (v < 0.0 ? 0.62 * fract(v * 1.6129) : v) : clamp(v, 0.0, 1.0);
  vec2 dx = vec2(dFdx(u), dFdx(v)), dy = vec2(dFdy(u), dFdy(v)), ex = vec2(dFdx(u2), dFdy(u2));
  if (abs(ex.x) < abs(dx.x)) dx.x = ex.x;
  if (abs(ex.y) < abs(dy.x)) dy.x = ex.y;
  vec3 m = textureGrad(uShirts, (vec2(mod(k, 4.0), floor(k / 4.0)) + vec2(0.004 + 0.992 * u, 0.008 + 0.984 * v)) * 0.25, dx * 0.25, dy * 0.25).rgb;
  m = mix(m, vec3(1.0, 0.0, 0.0), max(vNS.y, step(abs(uTrunk.w - ${BODY.jacket}.0), 0.1)));
  vec3 body = mix(mix(vNShirt.rgb, vNTrim.rgb, m.g), vec3(0.80), m.b) * m.r;
  vec3 arm = vNF.z > 0.5 ? vNTrim.rgb : vNShirt.rgb;
  if (abs(uTrunk.w - ${BODY.jacket}.0) < 0.1 && k > 8.5) body = vNTrim.rgb;
  sleeve = max(sleeve, smoothstep(0.41, 0.54, vNK.w));
  vec3 c = mix(body, arm, sleeve) * shade;
  c *= 1.0 - 0.22 * (1.0 - smoothstep(0.0, 0.0022, abs(seam))) * step(uCut.z - 0.02, vNB.y) * step(0.5, vNF.z);
  if (vNF.w > 0.5 && vNB.z > uTrunk.y) {
    // An apron: bib, waistband and the strap round the neck
    float half_ = mix(0.165, 0.10, smoothstep(uTrunk.x + 0.22, uTrunk.x + 0.36, vNB.y)), a = step(abs(vNB.x), half_) * step(vNB.y, uTrunk.x + 0.40);
    a = max(a, step(abs(abs(vNB.x) - 0.075 + (vNB.y - uTrunk.x - 0.40) * 0.12), 0.011) * step(uTrunk.x + 0.40, vNB.y));
    c = mix(c, vNTrim.rgb * shade * (1.0 - 0.25 * (1.0 - smoothstep(0.0, 0.004, abs(abs(vNB.x) - half_)))), a);
  }
  return c;
}

// Explicit outputs keep the HLSL translator from treating a branch
// return as an uninitialized colour or normal on D3D.
void nearColour(out vec3 result) {
  result = vNSkin;
  int kind = int(vNK.x + 0.5);
  float seed = vNS.x;
  if (kind == 0) {
    vec3 m = texture2D(uMask, vNA.xy).rgb;
    float sh = m.r * 2.0, s = max(smoothstep(0.38, 0.62, m.g), smoothstep(0.78, 0.92, vNSure)) * smoothstep(0.08, 0.22, vNSure), under = smoothstep(0.38, 0.62, m.b), low = 1.0 - smoothstep(uHead.w - 0.16, uHead.w - 0.13, vNB.y);
    float t = max(under * mix(1.0, smoothstep(0.08, 0.22, vNFace.x), low), low * smoothstep(0.78, 0.92, vNFace.x)) * (1.0 - s), leg = vNA.w, arm = vNA.z;
    // End the hem above the bent knee, before the thickest fold.
    float hem = 0.815 + (abs(uTrunk.w - ${BODY.elder}.0) < 0.1 ? 0.03 : 0.05) * fract(seed * 17.3);
    if (vNF.x > 0.5 && t > 0.5 && leg > hem) discard;
    nFold = 1.0;
    float shoe = (1.0 - s - t) * step(vNB.y, uTrunk.w > ${BODY.dress - 0.5} ? 0.098 + 0.25 * max(vNB.z - 0.02, 0.0) : 0.135) * step(1.2, leg);
    // Skin; the face comes from the picture, turned into the colour of this person
    vec3 c = vNSkin * mix(1.0, sh, 0.85);
    float up = smoothstep(uHead.w - 0.01, uHead.w + 0.03, vNB.y);
    if (up > 0.0) {
      vec2 f = vNFace.xy;
      float front = smoothstep(0.10, 0.42, vNB.w) * smoothstep(0.02, 0.10, f.y) * step(f.y, 0.999) * step(abs(f.x - 0.5), 0.495), id = floor(vNK.z + 0.5);
      // No hair of its own on a shaved head
      if (vNS.z < 0.5) front *= 1.0 - smoothstep(0.76, 0.84, f.y + abs(f.x - 0.5) * 0.30);
      vec3 r = texture2D(uFaces, vec2((mod(id, ${COLS}.0) + f.x) / ${COLS}.0, (floor(id / ${COLS}.0) + 1.0 - f.y) / ${ROWS}.0)).rgb * 4.0;
      c = mix(c, vNSkin * r, front);
      nFold = 1.0 - 0.7 * front;
      c *= 1.0 - 0.38 * (1.0 - smoothstep(uHead.z - 0.250, uHead.z - 0.205, vNB.y)) * smoothstep(0.0, 0.05, vNB.z + 0.03) * smoothstep(uHead.w - 0.03, uHead.w + 0.01, vNB.y);
    }
    // Thin skin is redder: ears, elbows, knuckles and fingers; and no arm has one flat colour
    float blood = max(up * smoothstep(0.066, 0.077, abs(vNB.x)), max(0.5 * exp(-(arm - 1.0) * (arm - 1.0) * 150.0), 0.8 * smoothstep(2.05, 2.40, arm)));
    c *= mix(vec3(1.0), vec3(1.10, 0.92, 0.88), blood) * (1.0 + 0.045 * sin(vNB.y * 61.0 + seed * 40.0) * sin(vNB.z * 73.0 + vNB.x * 57.0));
    nRough = 0.62;
    // Below the arms the light is weaker
    vec3 cloth = nearShirt(sh) * (1.0 - 0.24 * smoothstep(0.66, 1.0, abs(vNB.x) / uCut.w) * (1.0 - smoothstep(uCut.z - 0.16, uCut.z + 0.03, vNB.y)) * step(arm, 0.02) * step(uTrunk.x, vNB.y));
    if (vNF.y > 0.5) {
      float on = smoothstep(0.40, 0.42, arm) * (1.0 - smoothstep(1.925, 1.935, arm));
      vec3 sl = (vNF.z > 0.5 ? vNTrim.rgb : vNShirt.rgb) * (0.93 + 0.07 * sin(arm * 41.0 + vNB.z * 60.0 + seed * 20.0)) * (1.0 - 0.18 * (1.0 - smoothstep(0.0, 0.012, abs(arm - 1.80))));
      c = mix(c, sl, on * (1.0 - s));
      nRough = mix(nRough, 0.88, on);
    }
    vec3 pants = vNPants * mix(1.0, sh, 0.9);
    // Seams on the outside of the leg and the hem of short trousers
    pants *= 1.0 - 0.20 * (1.0 - smoothstep(0.0, 0.002, abs(vNB.z - uTrunk.y - 0.004))) * step(0.02, leg);
    if (vNF.x > 0.5) pants *= 1.0 - 0.25 * (1.0 - smoothstep(0.0, 0.006, abs(leg - hem + 0.05)));
    if (vNF.w > 0.5 && vNB.z > uTrunk.y && leg < 0.62 && abs(vNB.x) < 0.17) pants = vNTrim.rgb * sh;
    float q = fract(seed * 61.7);
    vec3 upper = (q < 0.45 ? vec3(0.55, 0.55, 0.53) : q < 0.7 ? vec3(0.16, 0.09, 0.05) : vec3(0.02, 0.02, 0.025)) * sh;
    upper = mix(q < 0.45 || q > 0.85 ? vec3(0.62) : upper * 0.5, upper, smoothstep(0.020, 0.024, vNB.y));
    // The shirt under an open jacket
    vec3 below = vNK.y > 8.5 ? vNShirt.rgb : fract(seed * 47.1) < 0.5 ? vec3(0.62) : fract(seed * 47.1) < 0.75 ? vec3(0.03) : vNTrim.rgb;
    // Blue in the clothing atlas marks both the liner and trousers.
    // Across a UV split it can bleed through the back of a regular shirt.
    if (abs(uTrunk.w - ${BODY.jacket}.0) < 0.1 && vNB.z > uTrunk.y)
      cloth = mix(cloth, below * sh, under * (1.0 - vNS.y));
    c = mix(mix(mix(c, cloth, s), pants, t), upper, shoe);
    nRough = mix(nRough, mix(0.90, 0.38, vNS.y), s);
    nRough = mix(nRough, 0.90, t);
    nRough = mix(nRough, 0.55, shoe);
    result = c;
    return;
  }
  if (kind == 9) {
    float side = vNK.w;
    // The inside of the lower lip catches softer, redder light.
    result = vNSkin * mix(vec3(0.068, 0.013, 0.018), vec3(0.44, 0.14, 0.15), smoothstep(0.40, 0.96, side));
    return;
  }
  if (kind == 7 || kind == 8) {
    // Surface colour from the strip of skin just beside this eye.
    // The moving eyelash line catches less light than the rest of the lid.
    float id = floor(vNK.z + 0.5);
    vec2 tile = vec2(mod(id, 6.0), floor(id / 6.0));
    vec2 atlas = vec2(6.0, 4.0);
    float closed = vNA.z, edge = vNK.w, span = vNSure;
    vec3 lid = texture2D(uFaces, (tile + vNA.xy) / atlas).rgb * 4.0;
    // At the start of a blink most of the lid is still tucked under
    // the brow. Borrow that crease's shadow until the lid rolls down.
    float y = kind == 7 ? 146.0 + 6.0 * (1.0 - span) : 169.0 - 3.0 * (1.0 - span);
    vec3 root = texture2D(uFaces, (tile + vec2(vNA.x, y / 336.0)) / atlas).rgb * 4.0;
    float reveal = smoothstep(0.18, 0.90, closed) * smoothstep(0.15, 0.80, span);
    float fold = kind == 7 ? smoothstep(0.0, 0.46, edge) : edge;
    float lash = smoothstep(kind == 7 ? 0.78 : 0.66, 1.0, edge) * smoothstep(0.0, 0.76, span);
    vec3 skin = mix(root, lid * vec3(0.87, 0.77, 0.75), reveal * (0.16 + 0.66 * fold));
    result = vNSkin * skin * (1.0 - 0.78 * lash);
    return;
  }
  if (kind == 1) {
    // Bare legs, and socks for most
    float leg = vNA.w, sock = fract(seed * 5.31), top = sock < 0.35 ? 9.0 : sock < 0.8 ? 1.80 : 1.50;
    nRough = 0.60;
    vec3 c = vNSkin * (0.94 + 0.10 * (1.0 - smoothstep(0.0, 0.03, abs(leg - 1.02))) * step(0.0, vNB.w)) * (0.86 + 0.14 * smoothstep(0.75, 1.0, leg));
    if (leg > top) { nRough = 0.92; c = (fract(seed * 13.9) < 0.7 ? vec3(0.62) : vec3(0.03)) * (0.90 + 0.10 * sin(vNA.x * 1600.0)); }
    result = c;
    return;
  }
  if (kind == 2) {
    // Sun glasses, or a thin frame with clear glass
    vec2 u = vNA.xy * 4.0 - 1.0;
    float clear_ = step(0.62, fract(seed * 29.3)), rim = 0.0;
    nRough = 0.25;
    if (u.x > -0.5) {
      vec2 q = abs(u - 0.5) * 2.0;
      float d = pow(pow(q.x, 4.0) + pow(q.y, 4.0), 0.25);
      if (d > 1.0) discard;
      rim = smoothstep(0.80, 0.84, d);
      if (clear_ > 0.5 && rim < 0.5) discard;
      nRough = mix(0.06, 0.30, rim);
    }
    result = mix(vec3(0.010, 0.011, 0.013), fract(seed * 83.1) < 0.6 ? vec3(0.012) : vec3(0.10, 0.045, 0.02), max(rim, step(u.x, -0.5)));
    return;
  }
  if (kind == 3) {
    float low = step(1.75, vNA.x * 4.0), v = vNA.y * 4.0 - 1.0 - low * 2.0;
    result = vNHat * (low > 0.5 ? 0.35 : 0.80) * (1.0 - 0.12 * smoothstep(0.35, 0.5, abs(fract(v * 5.0) - 0.5)));
    return;
  }
  if (kind == 6) {
    // Ear defenders in the colours they are sold in
    float h = fract(seed * 73.9);
    nRough = 0.42;
    vec3 c = h < 0.25 ? vec3(0.62, 0.05, 0.03) : h < 0.5 ? vec3(0.02, 0.12, 0.42) : h < 0.7 ? vec3(0.75, 0.42, 0.02) : h < 0.85 ? vec3(0.62, 0.16, 0.30) : vec3(0.03);
    result = vNA.x * 4.0 > 1.5 || vNA.y * 4.0 < 1.06 ? vec3(0.02) : c;
    return;
  }
  if (kind == 4) {
    bool curly = vNS.z > ${S.curly - 0.5} && vNS.z < ${S.afro + 0.5};
    vec2 u = curly ? vec2(vNA.x * 8.0 + 0.10 * sin(vNA.y * 47.0 + vNA.x * 90.0), vNA.y * 2.0 + 0.10 * sin(vNA.x * 150.0 + vNA.y * 21.0)) : vec2(vNA.x * 5.0 + 0.012 * sin(vNA.y * 9.0 + seed * 40.0), vNA.y * 1.2 + seed);
    nStrand = texture2D(uStrands, u).r;
    if (vNK.w + (nStrand - 0.5) * 1.1 < 0.40) discard;
    nRough = 0.60;
    // Darker below, where the light does not get in, and lighter on top
    result = (vNHair + 0.006) * (0.62 + 0.62 * nStrand) * (curly ? 0.80 : 1.0 - 0.34 * smoothstep(0.35, 1.0, vNA.y)) * (0.90 + 0.20 * sin(vNA.x * 31.0 + seed * 50.0) * sin(vNA.x * 13.0 + seed * 20.0));
    return;
  }
  float around = vNA.x, down = vNA.y;
  if (vNS.w > ${S.hat - 0.5}) {
    float band = step(0.60, down) * step(down, 0.76);
    result = vNHat * (1.0 - 0.45 * band) * (0.92 + 0.08 * sin(down * 190.0) * sin(around * 420.0));
    return;
  }
  if (vNS.w > ${S.beanie - 0.5}) {
    result = vNHat * (0.80 + 0.20 * abs(sin(around * 150.0))) * (1.0 - 0.35 * (1.0 - smoothstep(0.0, 0.02, abs(down - 0.74))));
    return;
  }
  // Cap: six panels, a button on top, the line of the seam above the peak
  float panel = abs(fract(around * 6.0) - 0.5);
  result = vNHat * (1.0 - 0.28 * smoothstep(0.488, 0.497, panel) * smoothstep(0.03, 0.12, down)) * (1.0 - 0.20 * step(down, 0.055)) * (0.97 + 0.03 * sin(down * 260.0));
}

void nearNormal(inout vec3 N, vec3 P) {
  if (nFold > 0.0 && vNFace.z >= 0.0) {
    vec3 m = texture2D(uFolds, vNFace.zw).xyz * 2.0 - 1.0;
    m.xy *= vec2(1.0, -1.0) * nFold;
    vec3 q0 = dFdx(P), q1 = dFdy(P), a = cross(q1, N), b = cross(N, q0);
    vec2 s0 = dFdx(vNFace.zw), s1 = dFdy(vNFace.zw);
    vec3 T = a * s0.x + b * s1.x, B = a * s0.y + b * s1.y;
    float d = max(dot(T, T), dot(B, B));
    if (d > 0.0) { d = inversesqrt(d); N = normalize(T * (m.x * d) + B * (m.y * d) + N * m.z); return; }
  }
  if (nStrand > 0.0) {
    // Every strand catches the light on its own side
    vec3 q0 = dFdx(P), q1 = dFdy(P), a = cross(q1, N), b = cross(N, q0);
    float det = dot(q0, a);
    vec3 r = abs(det) * N - sign(det) * 0.0017 * (clamp(dFdx(nStrand), -0.3, 0.3) * a + clamp(dFdy(nStrand), -0.3, 0.3) * b);
    float l = dot(r, r);
    N = l > 1e-26 ? r * inversesqrt(l) : N;
  }
}
`;

const OPTS = { cloudShadows: true, dualCascade: true, aerialPerspective: true, cloudStrength: 0.62, farFadeStart: 145.0, farFadeEnd: 215.0 };

function nearMaterial(uniforms, atmosphere) {
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.86, metalness: 0.0, side: THREE.DoubleSide });
  mat.name = "People close by";
  mat.customProgramCacheKey = () => `ApexNearPeople2027_v9|${atmoCacheKey(OPTS)}`;
  mat.onBeforeCompile = (shader) => {
    atmosphere?.(shader, OPTS);
    Object.assign(shader.uniforms, uniforms, CAMP_LAMPS);
    const lit = shader.fragmentShader.includes("varying vec3 vAtmoWorldPos;") && shader.fragmentShader.includes("uniform float uNightLampStrength;"); // by the bulbs and fires of the camps
    shader.vertexShader = shader.vertexShader
      .replace("#include <batching_pars_vertex>", `#include <batching_pars_vertex>\nuniform vec2 uGrid;\n${VERTEX}`)
      .replace("#include <batching_vertex>", "mat4 batchingMatrix = mat4(1.0);")
      .replace("#include <beginnormal_vertex>", "vec3 nearPos, nearNrm;\nnearVertex(nearPos, nearNrm);\nvec3 objectNormal = nearNrm;")
      .replace("#include <begin_vertex>", "vec3 transformed = nearPos;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${FRAGMENT}`)
      .replace("#include <color_fragment>", "vec3 nearCol; nearColour(nearCol);\nnearCol = mix(nearCol, vec3(dot(nearCol, vec3(0.2126, 0.7152, 0.0722))), 0.45 * uCrowdNight);\ndiffuseColor.rgb = nearCol * vNShirt.a;")
      .replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\nroughnessFactor = nRough;")
      .replace("#include <normal_fragment_maps>", "#include <normal_fragment_maps>\nnearNormal(normal, -vViewPosition);")
      .replace("#include <emissivemap_fragment>", "totalEmissiveRadiance += nearCol * vNTrim.a;" + (lit ? "\nif (uNightLampStrength > 0.004) totalEmissiveRadiance += nearCol * uNightLampStrength * campLampLight(vAtmoWorldPos, inverseTransformDirection(normal, viewMatrix), 0.70);" : ""));
    if (lit) shader.fragmentShader = shader.fragmentShader.replace("void main() {", LAMPS_GLSL + "\nvoid main() {");
  };
  return mat;
}

// ---------------------------------------------------------------------------
// The jacket, skin and shirt share a mesh. At the armpit two neighbours
// sometimes follow almost entirely different bones. Spread the arm's share
// along the cloth once at load time. Crossing the air gap to a nearby point
// on the ribs would tug the shirt up when someone lifts their hand.
function fitSleeves(s, lod, tri, from, pos, bone, wt, ex) {
  const count = s.lods[lod].n, base = from * 4, scale = 2 / 32767;
  const weld = new Map(), id = new Int32Array(count).fill(-1);
  const share = new Float32Array(count), sum = new Float32Array(count), total = new Float32Array(count);
  for (let i = 0, v = base; i < count; i++, v += 4) {
    if (ex[v] || ex[v + 2]) continue;
    // UV seams have several vertices at precisely the same packed point.
    const key = (pos[v] * 65536 + pos[v + 1]) * 65536 + pos[v + 2];
    if (weld.has(key)) { id[i] = weld.get(key); continue; }
    weld.set(key, i);
    id[i] = i;
    for (let k = v; k < v + 4; k++) if (bone[k] >= 3 && bone[k] <= 6) share[i] += wt[k];
    // Anchor the fabric over the ribs, tapering up to the shoulder seam.
    const chest = 1 - ramp(s.sh[0] - .07, s.sh[0] + .04, Math.abs(pos[v] * scale));
    share[i] *= 1 - .90 * chest * ramp(-.012, .11, s.sh[1] - pos[v + 1] * scale);
  }
  const weight = new Float32Array(tri.length);
  for (let j = 0; j < tri.length; j++) {
    const a = id[tri[j]], b = id[tri[j % 3 === 2 ? j - 2 : j + 1]];
    if (a < 0 || b < 0 || a === b) continue;
    const p = base + a * 4, q = base + b * 4;
    // Weight shorter edges more heavily, with a floor of 8 mm.
    const w = weight[j] = 1 / Math.max(0.008, scale * Math.hypot(pos[p] - pos[q], pos[p + 1] - pos[q + 1], pos[p + 2] - pos[q + 2]));
    total[a] += w; total[b] += w;
  }
  // The plain mesh has longer edges, so it needs fewer passes.
  // The coarsest model has very few vertices between sleeve and
  // chest. Give it time to spread a discontinuity across that gap.
  for (let pass = 0; pass < (lod === 1 ? 8 : 16); pass++) {
    sum.fill(0);
    for (let j = 0; j < tri.length; j++) {
      if (!weight[j]) continue;
      const a = id[tri[j]], b = id[tri[j % 3 === 2 ? j - 2 : j + 1]];
      sum[a] += weight[j] * share[b]; sum[b] += weight[j] * share[a];
    }
    for (let i = 0; i < count; i++) if (total[i]) share[i] = sum[i] / total[i];
  }

  const w = new Float32Array(7);
  for (let i = 0, v = base; i < count; i++, v += 4) {
    const arm = ex[v + 1] / 80;
    if (id[i] < 0 || !total[id[i]] || arm >= 1.55) continue;
    const x = pos[v] * scale, y = pos[v + 1] * scale, dy = y - s.sh[1];
    const blend = ramp(.035, .10, Math.abs(x)) * (1 - ramp(.010, .068, dy)) * (1 - ramp(.29, .42, -dy));
    if (!blend) continue;
    // Some skirt vertices also follow a leg without a trouser tag.
    if (Math.max(bone[v], bone[v + 1], bone[v + 2], bone[v + 3]) > 6) continue;
    w.fill(0);
    for (let k = v; k < v + 4; k++) w[bone[k]] += wt[k];
    const upper = x > 0 ? 3 : 5, bind = s.bind[upper], original = w[3] + w[4] + w[5] + w[6];
    const fade = ramp(.45, .86, arm) * (1 - ramp(1.22, 1.55, arm));
    // Spread a deep bend across the elbow, leaving wrists and hands alone.
    const along = -(bind[3] * x + bind[4] * y + bind[5] * pos[v + 2] * scale + bind[10]) / .28;
    const lower = (w[4] + w[6]) / Math.max(1, original) * (1 - fade) + ramp(.15, 1.85, along) * fade;
    const amount = original + (share[id[i]] - original) * blend;
    w[0] *= 1 - blend; w[2] *= 1 - blend;
    w[1] = 255 - amount - w[0] - w[2];
    w.fill(0, 3);
    w[upper] = amount * (1 - lower); w[upper + 1] = amount * lower;
    // Keep the dominant influence first and byte weights summing to 255.
    let left = 255;
    for (let k = v; k < v + 4; k++) {
      let best = 0;
      for (let j = 1; j < 7; j++) if (w[j] > w[best]) best = j;
      bone[k] = best;
      wt[k] = k === v + 3 ? left : Math.min(left, Math.round(w[best]));
      left -= wt[k]; w[best] = 0;
    }
  }
}

// The file: models/people.bin (packed with gzip): length of the head, head as JSON, numbers
// ---------------------------------------------------------------------------
// The adult meshes have curved fingers even at zero grip. Fit the
// open right hand once in its own frame, before applying wrist rotation.
// Keep the fingertip round and move the thumb out of the contact patch.
function fitOpenPalm(from, count, bind, pos, bone, ex, uv, lod, body) {
  const ramp = (a, b, x) => {
    const u = Math.max(0, Math.min(1, (x - a) / (b - a)));
    return u * u * (3 - 2 * u);
  };
  for (let v = from; v < from + count; v++) {
    const j = v * 4, arm = ex[j + 1] / 80;
    if (bone[j] !== 6 || arm <= 1.91) continue;
    const local = n => bind[9 + n] + 2 * (bind[3 * n] * pos[j] + bind[3 * n + 1] * pos[j + 1] + bind[3 * n + 2] * pos[j + 2]) / 32767;
    const x = local(0), length = -local(1), z = local(2);
    if (body === BODY.child) {
      // The right thumb presses on the upper face. Uncurl the four
      // fingertips beneath it. Keep the web behind the edge as it opens.
      const ridge = x + .62 * z - .84 * Math.max(0, length - .366);
      let thumb = ramp(-.010, .018, z) * ramp(.002, .058, ridge);
      thumb += (ramp(.037, .049, ridge) - thumb) * ramp(.316, .352, length);
      const lift = thumb * (.023 * ramp(.245, .330, length) - .0035 * ramp(.335, .354, length));
      const flat = .024 * ramp(.34, .42, length) + .004 * ramp(.285, .31, length) * (1 - ramp(.34, .41, length));
      const move = ramp(-.01, .017, z) * (.009 * ramp(.25, .315, length) * (1 - ramp(.329, .365, length))
        - .006 * thumb * ramp(.322, .354, length));
      // These two face coordinates are unused on the child's hand.
      uv[j + 2] = 32768 + Math.round((lift - (1 - thumb) * flat) * 500000);
      uv[j + 3] = 32768 + Math.round(move * 500000);
      continue;
    }
    if (body !== BODY.man) {
      // The spectator hands differ in width, thumb length and cuff height.
      // Bring the ridge at the knuckles up and straighten the bent fingers.
      const heavy = body === BODY.heavy, dress = body === BODY.dress;
      const l = length - (heavy ? .045 : dress ? .01 : 0);
      const rise = body === BODY.jacket ? .022 : heavy ? .025 : dress ? .012 : .011;
      const lift = rise * ramp(.237, .287, l) * (1 - ramp(.352, .393, l));
      const pad = heavy ? .0448 : dress ? .0148 : body === BODY.jacket ? .033 : .0379;
      const thumb = ramp(.011, .024, z) * ramp(.239, .297, l) * (1 - ramp(.351, .4, l));
      const open = lod === 2 ? .036 * ramp(.218, .282, l) : lift - .028 * thumb - .018 * ramp(.367, .409, l);
      const offset = (open - .97 * Math.max(0, x + open - pad)) * ramp(1.91, 2.20, arm);
      uv[j + 3] = 32768 + Math.round(offset * 500000);
      continue;
    }
    const thumb = ramp(.011, .0225, z) * ramp(.235, .324, length) * (1 - ramp(.355, .397, length));
    const tip = length + .0155 * (1 - ramp(-.05, -.025, z));
    const extension = .027 * ramp(.264, .315, length) - .0275 * ramp(.3655, .3935, tip) - .038 * thumb;
    const pad = .65 * Math.max(0, x + extension - .04025);
    // The coarsest palm loses the fleshy ridge at the knuckles.
    const ridge = lod === 2 ? .00215 * ramp(.27, .32, length) : 0;
    const offset = (extension - pad + ridge) * ramp(1.91, 2.20, arm);
    uv[j + 3] = 32768 + Math.round(offset * 500000);
  }
}

// Bake the driver's writing hand once. The three skin resolutions share
// the same wrist. Only the two finer ones have a separate thumb.
function fitMarkerGrip(from, count, bind, pos, nrm, bone, ex, uv, lod, grip) {
  const turn = (p, i, j, x, y, a) => {
    const c = Math.cos(a), s = Math.sin(a), u = p[i] - x, v = p[j] - y;
    p[i] = x + c * u - s * v; p[j] = y + s * u + c * v;
    const nx = p[i + 3], ny = p[j + 3];
    p[i + 3] = c * nx - s * ny; p[j + 3] = s * nx + c * ny;
  };
  for (let j = from * 4; j < (from + count) * 4; j += 4) {
    // Leave the full sleeve flare above the cuff to nearVertex.
    if (bone[j] !== 6 || ex[j + 1] / 80 < 1.95) continue;
    const dot = (v, k) => bind[k] * v[j] + bind[k + 1] * v[j + 1] + bind[k + 2] * v[j + 2];
    const p = [0, 1, 2].map(k => bind[9 + k] + 2 * dot(pos, k * 3) / 32767);
    p.push(dot(nrm, 0) / 127, dot(nrm, 3) / 127, dot(nrm, 6) / 127);
    const [x, y, z] = p, length = -y;
    if (lod === 2) {
      // A single fan of triangles spans all four fingers here.
      turn(p, 0, 1, 0, -.350, (.60 - .55 * ramp(.015, .055, -z)) * ramp(.33, .40, length));
    } else {
      // Flex around the distal, middle and base joints. The index
      // rests on the pen, the ring and little fingers tuck farther in.
      const thumb = p.slice(), u = ramp(-.013, .054, -z);
      const root = .341 - .011 * ramp(.036, .063, -z), d = length - root + .34 * (x - .008);
      turn(p, 0, 1, .031, -root - .058, (.22 + .09 * ramp(.004, .035, -z)) * ramp(.053, .072, d));
      turn(p, 0, 1, .014, -root - .037, (.49 + .085 * u) * ramp(.024, .052, d));
      turn(p, 0, 1, .005, -root, (.31 + .22 * u) * ramp(-.018, .010, length - root));
      p[2] -= .002 * ramp(.381, .410, length) * ramp(.024, .038, -z);
      // Swing the thumb across the palm and oppose the index pad.
      const fold = ramp(.255, .355, length);
      turn(thumb, 0, 2, .0335, .010, -.50 * fold);
      turn(thumb, 2, 1, .010, -.315, -.15 * ramp(.280, .345, length));
      turn(thumb, 0, 1, .0335, -.265, (lod ? .22 : .23) * fold);
      const t = ramp(-.005, .020, z) * ramp(.010, .058, x + .62 * z - .84 * Math.max(0, length - .355));
      for (let i = 0; i < 6; i++) p[i] += (thumb[i] - p[i]) * t;
    }
    // Spare face coordinate on the hand. Two adjacent texels hold
    // position and normal after the rows of bind matrices.
    uv[j + 2] = BODIES.length * BODY_TEXELS + grip.length / 4;
    grip.push(p[0], p[1], p[2], 0, p[3], p[4], p[5], 0);
  }
}

export function readPeople(buffer) {
  const size = new DataView(buffer).getUint32(0, true), head = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, size))), base = 4 + size;
  const at = (Type, [offset, count]) => new Type(buffer, base + offset, count);
  const { nt, nr } = head, count = STYLES.length, wide = (nt + 1) * nr * 2, shapes = new Float32Array(wide * count * head.sexes.length * 4), frames = new Float32Array(BODY_TEXELS * head.sexes.length * 4);
  // The grid of the hair and that of the hat follow every body; the simpler bodies take every second to fourth point.
  const gridOf = (lod) => { const rows = lod > 1 ? [0, 4, 8, 12] : lod ? [0, 3, 6, 9, 12] : Array.from({ length: nr }, (_, i) => i), cols = nt / [1, 2, 3][lod]; return { rows, cols, g: (cols + 1) * rows.length }; };
  let n = (LID_POINTS + MOUTH_POINTS) * head.sexes.length, m = (LID_INDICES + MOUTH_INDICES) * head.sexes.length;
  for (const s of head.sexes) s.lods.forEach((l, lod) => { const { rows, cols, g } = gridOf(lod); n += l.n + g * 2; m += l.tris * 3 + 2 * cols * (2 * rows.length - 3) * 3; });
  const pos = new Int16Array(n * 4), nrm = new Int8Array(n * 4), uv = new Uint16Array(n * 4), bone = new Uint8Array(n * 4), wt = new Uint8Array(n * 4), ex = new Uint8Array(n * 4), idx = n > 65535 ? new Uint32Array(m) : new Uint16Array(m);
  const ranges = [], grip = [];
  let from = 0, w = 0;
  head.sexes.forEach((s, body) => {
    const table = at(Int16Array, s.grid);
    for (let i = 0; i < table.length; i++) shapes[body * wide * count * 4 + i] = (table[i] / 32767) * 2;
    // The sector fans have separate UVs around the crown, but share
    // one geometric pole. A different height at each tip leaves a
    // star-shaped cut all the way through to the scalp.
    for (let style = 0; style < count; style++) {
      const start = (body * count + style) * wide * 4;
      if (style + 1 === S.long || style + 1 === S.wavy) {
        // Fan the ends around the collar. The lower rings follow the chest
        // while the neck turns. Leave the roots and the crown in place.
        for (let j = start; j < start + wide * 4; j += 8) {
          const back = -shapes[j + 2];
          const nape = ramp(.024, .073, back) * ramp(-.05, .09, s.neck - shapes[j + 1]);
          shapes[j + 2] -= nape * (.052 - .021 * ramp(.12, .18, back));
          shapes[j] *= 1 + .07 * nape;
        }
      }
      let height = 0;
      for (let i = 0; i < nt; i++) height += shapes[start + i * nr * 8 + 1];
      for (let i = 0; i <= nt; i++) shapes[start + i * nr * 8 + 1] = height / nt;
    }
    let f = body * BODY_TEXELS * 4;
    for (const b of s.bind) for (let r = 0; r < 3; r++, f += 4) frames.set([b[r * 3], b[r * 3 + 1], b[r * 3 + 2], b[9 + r]], f);
    const dress = body === BODY.dress, hem = dress ? s.hip[1] : s.hem;
    frames.set([s.crown - 0.105, -0.012, s.crown, s.neck, s.hip[1], -0.02, s.sh[1], body, hem, s.neck + 0.006, s.sh[1] - 0.13, s.sh[0] - 0.008], f);
    s.lods.forEach((l, lod) => {
      const { rows, cols, g } = gridOf(lod), start = w, tri = at(Uint16Array, l.idx);
      pos.set(at(Int16Array, l.pos), from * 4); nrm.set(at(Int8Array, l.nrm), from * 4); uv.set(at(Uint16Array, l.uv), from * 4); bone.set(at(Uint8Array, l.bone), from * 4); wt.set(at(Uint8Array, l.wt), from * 4); ex.set(at(Uint8Array, l.ex), from * 4);
      fitSleeves(s, lod, tri, from, pos, bone, wt, ex);
      if (lod === 2) {
        // These hands have lost the ridge at the knuckles. The leg
        // coordinate is unused on the hand, so mark only those vertices.
        for (let j = from * 4; j < (from + l.n) * 4; j += 4) {
          if ((bone[j] === 4 || bone[j] === 6) && ex[j + 1] > 152 && !ex[j]) ex[j + 2] = 1;
        }
      }
      if (body !== BODY.child || lod < 2) fitOpenPalm(from, l.n, s.bind[6], pos, bone, ex, uv, lod, body);
      if (body === BODY.man) fitMarkerGrip(from, l.n, s.bind[6], pos, nrm, bone, ex, uv, lod, grip);
      for (let i = 0; i < tri.length; i++) idx[w++] = tri[i] + from;
      from += l.n;
      if (!lod) {
        const surface = { pos, nrm, uv, bone, wt, ex, idx };
        fitLids(surface, start, w, from);
        const mouth = fitMouth(surface, start, w, from + LID_POINTS, w + LID_INDICES);
        from = mouth.next;
        w = mouth.w;
      }
      for (let part = 0; part < 2; part++, from += g) for (let i = 0; i <= cols; i++) for (let r = 0; r < rows.length; r++) {
        const v = from + i * rows.length + r, q = v + rows.length;
        uv[v * 4] = Math.round((i / cols) * 65535); uv[v * 4 + 1] = Math.round((rows[r] / (nr - 1)) * 65535);
        ex[v * 4] = 4 + part; ex[v * 4 + 1] = lod; // a coarse grid cuts through the skull unless it stands off a little more
        if (i === cols || r + 1 === rows.length) continue;
        if (r > 0) { idx[w++] = v; idx[w++] = v + 1; idx[w++] = q; }
        idx[w++] = q; idx[w++] = v + 1; idx[w++] = q + 1;
      }
      ranges.push({ start, count: w - start, triangles: (w - start) / 3 });
    });
  });
  const row = BODY_TEXELS * 4, poses = new Float32Array(frames.length + Math.ceil(grip.length / row) * row);
  poses.set(frames); poses.set(grip, frames.length);
  return { nt, nr, wide, bodies: head.sexes.map((s) => s.name), styles: head.sexes[0].styles, shapes, frames: poses.subarray(0, frames.length), poses,
    pos: pos.subarray(0, from * 4), nrm: nrm.subarray(0, from * 4), uv: uv.subarray(0, from * 4),
    bone: bone.subarray(0, from * 4), wt: wt.subarray(0, from * 4), ex: ex.subarray(0, from * 4), idx: idx.subarray(0, w), vertices: from, ranges };
}

const CAP_FINE = 12, CAP_ALL = 520, LIFE_ROWS = 128, DAY_ROWS = 160, CAST_MAX = 48, SHADOW_R = 40, SHADE_MAX = 96, RIDING = 36;
const ramp = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const FINE_MAX = 8, FINE_R = 8, PLAIN_MAX = 20, PLAIN_R = 13, LIFE_R = 46;   // people, and metres through the reference lens
/** Rescue crews have bodies of their own: marshal, fire, medic, recovery. So has a driver in a rescue; one who meets the fans is dressed here. */
const NOT_OURS = new Set([4, 9, 10, 11]);
/** Most visitors have a coat with them and put it on in the rain; who works in an apron or a uniform keeps that on. */
export const coatOf = (seed) => (fract(seed * 17.9) < 0.72 ? F.PONCHO : 0);
const KID = 1, MECH = 7, ENGINEER = 8, RACER = 12, HOST = 16, GUEST = 17, APRONS = new Set([5, 13, 14, 15]);

export function createNearPeople({ atmosphere, crowdVertex, uniforms: crowd, pool, REC }) {
  const root = new THREE.Group();
  root.name = "People close by";
  root.userData.skipProbe = true;
  const blank = (type, w = 1, h = 1) => {
    const Arr = type === THREE.FloatType ? Float32Array : Uint8Array, t = new THREE.DataTexture(new Arr(w * h * 4), w, h, THREE.RGBAFormat, type);
    t.needsUpdate = true;
    return t;
  };
  const poseLife = blank(THREE.FloatType, POINTS, LIFE_ROWS);
  poseLife.name = "Poses of walkers and campers";
  const people = blank(THREE.FloatType, INSTANCE / 4, CAP_ALL), rows = people.image.data;
  people.name = "Who is close by";
  const byte = () => ({ value: blank(THREE.UnsignedByteType) }), num = () => ({ value: blank(THREE.FloatType) });
  const own = {
    uPeople: { value: people }, uPoseCrowd: { value: null }, uPoseDay: num(), uPoseLife: { value: poseLife }, uBodies: { value: blank(THREE.FloatType, BODY_TEXELS) }, uShapes: num(), uGrid: { value: new THREE.Vector2(24, 13) },
    uMask: byte(), uFolds: byte(), uFaces: byte(), uShirts: byte(), uStrands: byte(), uCrowdWet: crowd.uCrowdWet, uCrowdNight: crowd.uCrowdNight,
  };
  // One draw call: three.js sends the list of ranges to the graphics card in one go, and the shader finds its person by the
  // number of the range. Only the lists are used, not the matrices of a batched mesh.
  const mesh = new THREE.BatchedMesh(CAP_ALL, 3, 3, nearMaterial(own, atmosphere));
  mesh.name = "People close by";
  // Draw an empty triangle while the loading screen is up. The driver
  // needs the same integer formats and indexed batch as the real mesh.
  const attributes = [
    ["position", Int16Array, true], ["normal", Int8Array, true], ["nUv", Uint16Array, true],
    ["nBone", Uint8Array, false], ["nWeight", Uint8Array, true], ["nEx", Uint8Array, false],
  ];
  for (const [name, ArrayType, normalized] of attributes) {
    mesh.geometry.setAttribute(name, new THREE.BufferAttribute(new ArrayType(12), 4, normalized));
  }
  mesh.geometry.setIndex(new THREE.BufferAttribute(new Uint16Array([0, 1, 2]), 1));
  mesh.frustumCulled = mesh.sortObjects = mesh.perObjectFrustumCulled = false;
  mesh.matrixAutoUpdate = false;
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  mesh.visible = false;
  mesh.raycast = () => {};
  mesh.userData.skipShadowCast = mesh.userData.skipProbe = true;
  mesh.onBeforeRender = (renderer, scene) => {
    capture(renderer);
    if (scene?.userData.apexPrewarm && !drawn) {
      mesh._multiDrawStarts[0] = 0;
      mesh._multiDrawCounts[0] = 3;
      mesh._multiDrawCount = 1;
    }
  };
  mesh.onAfterRender = () => { mesh._multiDrawCount = drawn; };
  root.add(mesh);
  // Shadows of the people of crowd-life.js; the stands have flat ones of their own, and race-day-world.js casts its own.
  const casters = blank(THREE.FloatType, INSTANCE / 4, CAST_MAX), castRows = casters.image.data, [unseen, castMaterial] = shadowMaterials({ ...own, uPeople: { value: casters } });
  casters.name = "Who throws a shadow";
  const cast = new THREE.BatchedMesh(CAST_MAX, 3, 3, unseen);
  cast.name = "Shadows of the people close by";
  cast.geometry = mesh.geometry;
  cast.customDepthMaterial = castMaterial;
  cast.frustumCulled = cast.sortObjects = cast.perObjectFrustumCulled = cast.matrixAutoUpdate = cast.receiveShadow = cast.visible = false;
  cast.castShadow = true;
  cast.raycast = () => {};
  cast.userData.skipProbe = true;
  let casting = 0;
  cast.onBeforeRender = () => { cast._multiDrawCount = 0; }; // the shadow pass comes first and has had them
  cast.onAfterRender = () => { cast._multiDrawCount = casting; };
  root.add(cast);
  // Where a body is close to the ground the light does not get under it: without this, whoever lies or kneels seems to float.
  // Save room for the existing body shadows and stand contacts even
  // if a whole group of walkers comes close to the lens.
  const shoeCapacity = 64, shadeCapacity = SHADE_MAX + shoeCapacity + 320;
  let actorShades = 0;
  const shade = new THREE.InstancedMesh(new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2), shadeMaterial(own.uPoseCrowd), shadeCapacity);
  const dark = new THREE.InstancedBufferAttribute(new Float32Array(shadeCapacity), 1);
  const deck = new THREE.InstancedBufferAttribute(new Float32Array(shadeCapacity * 4), 4);
  shade.geometry.setAttribute("aDeck", deck);
  shade.name = "Shade below people";
  shade.geometry.setAttribute("aDark", dark);
  shade.frustumCulled = shade.matrixAutoUpdate = shade.castShadow = shade.receiveShadow = shade.visible = false;
  shade.raycast = () => {};
  shade.userData.skipShadowCast = shade.userData.skipProbe = true;
  root.add(shade);
  const lie = new Float64Array(512 * 4).fill(NaN); // where each of them was when the slope below him was measured, and the slope
  // Project the actual ankle frame onto the same plane as the body
  // shadow. Follow the heel or ball when the other end of the boot lifts.
  // These share the existing instanced draw and require no ground queries.
  function shadeFoot(a, o, gx, gz, strength, n) {
    const f = a.fr, scale = a.scale || 1;
    const fx = f[o + 6], fy = f[o + 7], fz = f[o + 8];
    const span = Math.sqrt(fx * fx + fz * fz);
    if (!(span > .5 * scale)) return 0;
    const bx = f[o + 9] - .097 * f[o + 3], by = f[o + 10] - .097 * f[o + 4], bz = f[o + 11] - .097 * f[o + 5];
    const rise = fy - gx * fx - gz * fz;
    const base = by - a.y - (bx - a.x) * gx - (bz - a.z) * gz;
    const gap = (base + Math.min(-.055 * rise, .115 * rise, .190 * rise + .0145 * f[o + 4])) / scale;
    if (!(gap < .085 && gap > -.045)) return 0;
    const tilt = Math.max(-1, Math.min(1, -rise / (.36 * scale)));
    const offset = .056 + .09 * tilt;
    const x = bx + offset * fx, z = bz + offset * fz;
    const edge = Math.abs(tilt);
    const w = (.097 - .022 * edge + .014 * ramp(.01, .08, gap)) * scale / span;
    const h = (.195 - .091 * edge) * scale / span;
    const m = shade.instanceMatrix.array, k = 16 * n;
    m[k] = w * fz; m[k + 1] = w * (fz * gx - fx * gz); m[k + 2] = -w * fx;
    m[k + 4] = 0; m[k + 5] = 1; m[k + 6] = 0;
    m[k + 8] = h * fx; m[k + 9] = h * (fx * gx + fz * gz); m[k + 10] = h * fz;
    m[k + 12] = x; m[k + 13] = a.y + .005 + (x - a.x) * gx + (z - a.z) * gz;
    m[k + 14] = z; m[k + 15] = 1;
    // Let a lifted boot lose its contact core faster than its outline.
    // A single planted heel occludes less light than the whole sole.
    const cover = 1 - ramp(.002, .085, gap);
    dark.array[n] = (.57 - .16 * edge) * strength * ramp(-.045, -.015, gap) * cover * cover;
    return 1;
  }
  function shadeBelow(L) {
    const A = L._actors, M = shade.instanceMatrix.array;
    let n = 0, shoes = 0;
    for (let q = 0; q < A.length && n - shoes < SHADE_MAX; q++) {
      const a = A[q], f = a.fr;
      if (!a.active || !a.shown || a.ghost || a.zeroed || !a.posed || !a.onScreen || a.act === RIDING || a.attachTo >= 0) continue;
      // A cheer temporarily replaces the riding pose. Only bring the contact
      // shadow back on the ground as the child's shoes approach it.
      const contact = a.setDown ? 1 - ramp(.015, .18, a.lift) : 1;
      if (contact <= 0) continue;
      const ex = a.x - eye.x, ey = a.y - eye.y, ez = a.z - eye.z;
      if (ex * ex + ey * ey + ez * ez > SHADOW_R * SHADOW_R * wide * wide) continue;
      // Frames of nine turns and a place: 0 between the feet, 12 pelvis, 36 head
      const dx = f[45] + f[39] * 0.12 - f[9], dz = f[47] + f[41] * 0.12 - f[11], len = Math.hypot(dx, dz), size = a.scale || 1;
      const low = 1 - ramp(0.45, 0.85, (f[22] - a.y) / size);
      const ux = len > 0.05 ? dx / len : Math.sin(a.yaw), uz = len > 0.05 ? dz / len : Math.cos(a.yaw), w = (0.27 + 0.27 * low) * size, h = len / 2 + (0.27 + 0.20 * low) * size;
      const k = n * 16, s = q * 4, mx = f[9] + dx / 2, mz = f[11] + dz / 2;
      if (s < lie.length && !(Math.abs(lie[s] - mx) + Math.abs(lie[s + 1] - mz) < 0.12)) {
        lie[s] = mx; lie[s + 1] = mz; lie[s + 2] = lie[s + 3] = 0;
        // A step, a roof or a platform is level; a meadow is not.
        if (L._ground && Math.abs(L._ground(a.x, a.z, a.y) - a.y) < 0.12) {
          const steep = (v) => Math.max(-0.7, Math.min(0.7, v));
          lie[s + 2] = steep((L._ground(mx + 0.5, mz, a.y) - L._ground(mx - 0.5, mz, a.y)) || 0); lie[s + 3] = steep((L._ground(mx, mz + 0.5, a.y) - L._ground(mx, mz - 0.5, a.y)) || 0);
        }
      }
      const gx = lie[s + 2] || 0, gz = lie[s + 3] || 0;
      M[k] = uz * w; M[k + 1] = (uz * gx - ux * gz) * w; M[k + 2] = -ux * w; M[k + 4] = 0; M[k + 5] = 1; M[k + 6] = 0; M[k + 8] = ux * h; M[k + 9] = (ux * gx + uz * gz) * h; M[k + 10] = uz * h;
      M[k + 12] = mx; M[k + 13] = a.y + 0.02 + (mx - a.x) * gx + (mz - a.z) * gz; M[k + 14] = mz; M[k + 15] = 1;
      dark.array[n++] = contact * (0.36 + 0.36 * low);
      if (shoes + 2 <= shoeCapacity && a.tread?.walkRoute && !a.tread.flight && !a.setDown && f.length >= 96) {
        const fade = 1 - ramp(9 * 9, 15 * 15, ex * ex + ey * ey + ez * ez);
        if (fade > 0) {
          const left = shadeFoot(a, 72, gx, gz, fade, n);
          const right = shadeFoot(a, 84, gx, gz, fade, n + left);
          n += left + right;
          shoes += left + right;
        }
      }
    }
    actorShades = shade.count = n; shade.visible = n > 0;
    if (n) shade.instanceMatrix.needsUpdate = dark.needsUpdate = true;
  }
  // Stand contacts share the existing translucent pass. Rows with a
  // negative darkness encode a pose index plus either a shoe or a tyre.
  const stamp = new THREE.Matrix4();
  function shadeStand(i, count) {
    const a = pool.array, o = i * REC, flags = a[o + 6];
    if (flags & 2 || count + 4 > shadeCapacity) return count;
    const wheels = flags & 8192;
    const fx = Math.sin(a[o+3]), fz = Math.cos(a[o+3]);
    stamp.makeTranslation(0, a[o+1] + .006, 0);
    for (let slot = wheels ? 2 : 0; slot < (wheels ? 6 : 2); slot++) {
      shade.setMatrixAt(count, stamp);
      deck.setXYZW(count, a[o], a[o+2], fx, fz);
      dark.array[count++] = -(i * 8 + slot + 1);
    }
    return count;
  }
  function castShadows() {
    casting = 0;
    for (let i = 0; i < LIFE_ROWS && casting < CAST_MAX && life.n; i++) {
      const o = i * INSTANCE;
      if (!life.on[i] || Math.hypot(life.at[i * 3] - eye.x, life.at[i * 3 + 2] - eye.z) > SHADOW_R) continue;
      const n = casting * INSTANCE, r = ranges[Math.floor(life.rec[o + 10] / 16) * LEVELS + 2];
      for (let k = 0; k < INSTANCE; k++) castRows[n + k] = life.rec[o + k];
      cast._multiDrawStarts[casting] = r.start * step; cast._multiDrawCounts[casting++] = r.count;
    }
    cast._multiDrawCount = casting;
    cast.visible = casting > 0;
    if (casting) casters.needsUpdate = true;
  }
  let ranges = null, step = 2, drawn = 0, sum = 0, dayRows = 0;

  // ---- The poses of the stands, read off the shader that also draws them
  let target = null, probeScene = null, probeGeo = null, probeCam = null, stale = false, ready = false, broken = false;
  function makeProbe() {
    if (probeScene) return;
    const part = new Float32Array(POINTS * 4), pos = new Float32Array(POINTS * 3), nrm = new Float32Array(POINTS * 3), col = new Float32Array(POINTS);
    JOINTS.forEach(([chain, blend, slot, x, y, z], b) => {
      for (let k = 0; k < 3; k++) {
        const i = b * 3 + k;
        part.set([chain, blend, slot, 0], i * 4);
        pos.set([x, y + (k === 1 ? 1 : 0), z + (k === 2 ? 1 : 0)], i * 3);
        nrm[i * 3 + 1] = 1;
        col[i] = i;
      }
    });
    probeGeo = new THREE.InstancedBufferGeometry();
    probeGeo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    probeGeo.setAttribute("normal", new THREE.BufferAttribute(nrm, 3));
    probeGeo.setAttribute("aUv", new THREE.BufferAttribute(new Float32Array(POINTS * 2), 2));
    probeGeo.setAttribute("aPart", new THREE.BufferAttribute(part, 4));
    probeGeo.setAttribute("aCol", new THREE.BufferAttribute(col, 1));
    ["iA", "iB", "iC", "iD", "iE"].forEach((name, i) => probeGeo.setAttribute(name, new THREE.InterleavedBufferAttribute(pool.buffer, 4, i * 4)));
    const mat = new THREE.ShaderMaterial({
      name: "Poses of the crowd", uniforms: { ...crowd, uCrowdKind: { value: -1 } }, depthTest: false, depthWrite: false, blending: THREE.NoBlending, toneMapped: false,
      vertexShader: `${crowdVertex}\nattribute float aCol;\nvarying vec4 vPose;\nvoid main() {\n  vec3 n;\n  crowdVertex(vPose.xyz, n);\n  vPose.w = gCurl;\n  gl_Position = vec4((aCol + 0.5) / ${POINTS}.0 * 2.0 - 1.0, (float(gl_InstanceID) + 0.5) / ${pool.cap}.0 * 2.0 - 1.0, 0.0, 1.0);\n  gl_PointSize = 1.0;\n}`,
      fragmentShader: "varying vec4 vPose;\nvoid main() { gl_FragColor = vPose; }",
    });
    const points = new THREE.Points(probeGeo, mat);
    points.frustumCulled = false;
    points.matrixAutoUpdate = false;
    probeScene = new THREE.Scene();
    probeScene.matrixAutoUpdate = false;
    probeScene.add(points);
    probeCam = new THREE.PerspectiveCamera();
    target = new THREE.WebGLRenderTarget(POINTS, pool.cap, { type: THREE.FloatType, format: THREE.RGBAFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false, generateMipmaps: false });
    target.texture.name = "Poses of the crowd";
    own.uPoseCrowd.value = target.texture;
  }
  // ---- The people of race-day-world.js: the same trick with their own shader, every group into its share of the rows
  const day = [], daySeen = new WeakSet();
  const DAY_BONES = [ // group, bend, and the point on the limb at rest
    [0, 0, -0.05], [1, 0, 0], [2, 0, 0], [3, 0, 0], [3, 1, -0.28], [4, 0, 0], [4, 1, -0.28],
    [5, 0, 0], [5, 1, -0.40], [5, 1, -0.78], [6, 0, 0], [6, 1, -0.40], [6, 1, -0.78],
  ];
  let fresh = false, dayPos = null, dayBone = null, dayCol = null, dayTarget = null;
  function borrow(batch) {
    const n = batch.list.length, A = batch.att, M = batch.mats, c = batch.center, rec = new Float32Array(n * INSTANCE), used = new Uint8Array(FACES.length), faces = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const o = i * INSTANCE, a = i * 4, m = i * 16, seed = A.aSpec[a], bits = Math.round(A.aSpec[a + 1]), hat = bits & 7, apron = (bits >> 6) & 1, bare = (bits >> 7) & 3, scale = Math.hypot(M[m + 4], M[m + 5], M[m + 6]);
      const kid = scale < 0.85, slight = kid || hat === 3 || (hat !== 1 && fract(seed * 13.7) < 0.3), rgb = (v) => { const f = (q) => { const s = q / 255; return s * s * (0.3 * s + 0.7); }; return [f(Math.floor(v / 65536)), f(Math.floor(v / 256) % 256), f(v % 256)]; };
      const shirt = rgb(A.aTint[a]), skin = pack(...rgb(A.aTint[a + 2])), hair = pack(...rgb(A.aTint[a + 3])), grey = isGrey(hair), plain = fract(seed * 31.1), light = shirt[0] * 0.3 + shirt[1] * 0.59 + shirt[2] * 0.11;
      used.fill(0);
      for (let j = Math.max(0, i - 400); j < i; j++) if (Math.hypot(M[j * 16 + 12] - M[m + 12], M[j * 16 + 14] - M[m + 14]) < 5) used[faces[j]]++;
      const face = faces[i] = pickFace({ kid, slight, skin, beard: fract(seed * 3.3) < 0.4, grey, seed }, used);
      const flags = F.OPEN_GROUND | (kid ? F.KID : 0) | (slight ? F.SLIGHT : 0) | (bare & 1 ? 0 : F.LONG_SLEEVE) | (bare & 2 ? F.SHORTS : 0) | (fract(seed * 41.3) < 0.24 ? F.GLASSES : 0) | (apron ? F.APRON : coatOf(seed));
      const design = apron ? 0 : bare & 1 ? (plain < 0.35 ? 0 : plain < 0.5 ? 5 : plain < 0.75 ? 13 : 6) : plain < 0.6 ? 8 : 6;
      hairAndHat(hat === 1 ? HEAD.CAP : hat === 2 ? HEAD.HAT : hat === 4 ? HEAD.BEANIE : slight && !(kid && FACES[face].boy) ? HEAD.LONG : HEAD.HAIR, { kid, slight, face, tone: toneOf(skin), seed, dark: luma(hair) < 0.05 }, pair);
      const girth = kid ? 0.03 : slight ? (fract(seed * 5.7) - 0.45) * 0.24 : Math.max(-0.08, (fract(seed * 7.31) ** 2.2 - 0.14) * 0.34), body = bodyOf({ kid, slight, girth, design, flags, grey });
      const trim = apron ? [0.62, 0.60, 0.55] : shirt.map((v) => v * (light > 0.2 ? 0.45 : 2.4)), top = fract(seed * 31.7) >= 0.45 ? [0.5, 0.46, 0.38] : shirt;
      rec.set([seed, flags, scale, c.y + M[m + 13], pack(...shirt), pack(...trim), pack(...rgb(A.aTint[a + 1])), skin, hairOf(hair, toneOf(skin), seed), pack(...top.map((v) => v * (hat === 2 ? 1.3 : 0.9))), design + 16 * body, body === BODY.heavy ? Math.min(girth - 0.24, 0.02) : body === BODY.elder ? girth - 0.05 : girth, 0, face, pair[0], pair[1]], o);
    }
    const { uniforms, glsl } = batch.poses(), geo = new THREE.InstancedBufferGeometry(), at = { value: 0 };
    if (!dayPos) {
      const p = new Float32Array(POINTS * 3), b = new Float32Array(POINTS * 4), col = new Float32Array(POINTS), nrm = new Float32Array(POINTS * 3);
      DAY_BONES.forEach(([group, bend, y], k) => { for (let q = 0; q < 3; q++) { const i = k * 3 + q; p.set([0, y + (q === 1 ? 1 : 0), q === 2 ? 1 : 0], i * 3); b.set([group, bend, 2, 0], i * 4); col[i] = i; nrm[i * 3 + 1] = 1; } });
      dayPos = new THREE.BufferAttribute(p, 3); dayBone = new THREE.BufferAttribute(b, 4); dayCol = new THREE.BufferAttribute(col, 1); dayPos.nrm = new THREE.BufferAttribute(nrm, 3);
      dayTarget = new THREE.WebGLRenderTarget(POINTS, DAY_ROWS, { type: THREE.FloatType, format: THREE.RGBAFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false, generateMipmaps: false });
      dayTarget.texture.name = "Poses of the camps";
      own.uPoseDay.value = dayTarget.texture;
    }
    geo.setAttribute("position", dayPos); geo.setAttribute("normal", dayPos.nrm); geo.setAttribute("aBone", dayBone); geo.setAttribute("aCol", dayCol); geo.setAttribute("aPlace", batch.hi.instanceMatrix);
    for (const name of ["aPath", "aLane", "aJob", "aTint", "aSpec", "aFlee"]) geo.setAttribute(name, batch.hi.geometry.attributes[name]);
    const points = new THREE.Points(geo, new THREE.ShaderMaterial({
      name: "Poses of the camps", uniforms: { ...uniforms, uRow: at }, depthTest: false, depthWrite: false, blending: THREE.NoBlending, toneMapped: false,
      vertexShader: `#define PED_POSES\n${glsl}\nattribute float aCol;\nattribute mat4 aPlace;\nuniform float uRow;\nvarying vec3 vPose;\nvoid main() {\n  vec3 p, n;\n  apexEvalPedestrian(position, normal, aPlace, p, n);\n  vPose = (modelMatrix * aPlace * vec4(p, 1.0)).xyz;\n  gl_Position = vec4((aCol + 0.5) / ${POINTS}.0 * 2.0 - 1.0, (float(gl_InstanceID) + uRow + 0.5) / ${DAY_ROWS}.0 * 2.0 - 1.0, 0.0, 1.0);\n  gl_PointSize = 1.0;\n}`,
      fragmentShader: "varying vec3 vPose;\nvoid main() { gl_FragColor = vec4(vPose, 1.0); }",
    }));
    points.frustumCulled = points.matrixAutoUpdate = points.visible = false;
    points.layers.set(1);
    probeScene.add(points);
    day.push({ ref: new WeakRef(batch), close: batch.U.close, points, geo, at, rec, n: 0 });
  }
  /** Groups of race-day-world.js that have been built since the last time. */
  function meet() {
    for (const ref of nearStage.lent) { const b = ref.deref(); if (b?.lod && !daySeen.has(b)) { daySeen.add(b); borrow(b); fresh = true; } }
  }
  /** While the game loads: builds the two small shaders that read the poses, because the files may arrive in the middle of a lap. */
  function prewarm(renderer) {
    makeProbe();
    meet();
    const old = renderer.getRenderTarget(), face = renderer.getActiveCubeFace(), level = renderer.getActiveMipmapLevel();
    renderer.setRenderTarget(target); // the colour space of the target is part of a shader
    renderer.compile(probeScene, probeCam);
    renderer.setRenderTarget(old, face, level);
  }
  /** Which of them have somebody close, and where their rows begin. */
  function visit(camera) {
    meet();
    let row = 0;
    for (let q = day.length - 1; q >= 0; q--) {
      const d = day[q], b = d.ref.deref();
      d.n = 0;
      if (!b) { probeScene.remove(d.points); d.points.material.dispose(); day.splice(q, 1); continue; }
      b.choose(camera);
      let on = b.hi.count > 0 && b.hi.count + row <= DAY_ROWS && !(b.U.live.value > 0.5 && b.list.every((o) => o.live)), top = b.lod;
      for (; on && top; top = top.parent) { if (!top.visible) on = false; if (!top.parent) on = on && top.isScene === true; }
      d.close.value = on ? 1 : 0;
      d.points.visible = on;
      if (!on) continue;
      d.n = b.hi.count; d.at.value = row; row += d.n;
      d.geo.instanceCount = d.n;
      d.points.matrix.copy(b.hi.matrixWorld);
      d.points.matrixWorldNeedsUpdate = true;
    }
    return row;
  }

  const eye = new THREE.Vector3();
  function capture(renderer) {
    if (!stale) return;
    stale = false;
    if (!probeScene) return;
    const old = renderer.getRenderTarget(), face = renderer.getActiveCubeFace(), level = renderer.getActiveMipmapLevel(), info = renderer.info.autoReset, clear = renderer.autoClear, shadows = renderer.shadowMap.autoUpdate, again = renderer.shadowMap.needsUpdate;
    probeGeo.instanceCount = pool.count;
    probeCam.position.copy(eye);
    probeCam.updateMatrixWorld();
    renderer.info.autoReset = false;
    renderer.autoClear = false;
    renderer.shadowMap.autoUpdate = false;
    renderer.shadowMap.needsUpdate = false;
    if (pool.count) { renderer.setRenderTarget(target); probeCam.layers.set(0); renderer.render(probeScene, probeCam); }
    if (fresh && day.length) { day[0].points.visible = true; if (!day[0].n) day[0].geo.instanceCount = 0; dayRows = 1; fresh = false; } // the shader is built now, not when the first camp comes near
    if (dayRows) { renderer.setRenderTarget(dayTarget); probeCam.layers.set(1); renderer.render(probeScene, probeCam); }
    renderer.setRenderTarget(old, face, level);
    renderer.info.autoReset = info;
    renderer.autoClear = clear;
    renderer.shadowMap.autoUpdate = shadows;
    renderer.shadowMap.needsUpdate = again;
  }

  // ---- The people of crowd-life.js
  const life = {
    n: 0, on: new Uint8Array(LIFE_ROWS), key: new Float64Array(LIFE_ROWS).fill(-1), rec: new Float32Array(LIFE_ROWS * INSTANCE), at: new Float32Array(LIFE_ROWS * 3), body: new Uint8Array(LIFE_ROWS), face: new Int16Array(LIFE_ROWS).fill(-1),
    actor: new Array(LIFE_ROWS), kept: new Float32Array(LIFE_ROWS * 12 * 16),
  };
  const pose = poseLife.image.data, pair = [0, 0], used = new Uint8Array(FACES.length);
  /** Point k of bone b in row r: matrix m of `kept`, moved by y in its own frame */
  function writeBone(r, b, m, y, hand = null, wrist = null, side = 0, gesture = -1, release = 0) {
    const e = life.kept, i = (r * 12 + m) * 16, o = (r * POINTS + b * 3) * 4;
    const x0 = e[i + 12] + e[i + 4] * y, y0 = e[i + 13] + e[i + 5] * y, z0 = e[i + 14] + e[i + 6] * y;
    pose[o] = x0; pose[o + 1] = y0; pose[o + 2] = z0;
    // The finger shader takes the sine of the bend at the knuckle.
    // Clear it on reuse, including callers with a fixed open hand.
    // Grip occupies 0..1. Negative values open the pit-wall slap,
    // 1..2 brings spectator palms together, 3 pinches the marker
    // and 3..4 opens the child's thumb over the programme.
    pose[o + 3] = side && wrist?.[5] ? -wrist[5] : hand ? Math.sin(Math.min(1.45, Math.max(0, hand[2]))) : 0;
    if (side && (wrist?.[4] & 4)) pose[o + 3] = 3;
    if (side && (wrist?.[4] & 8)) pose[o + 3] = 3 + wrist[5];
    // The coarse spectator skin bends across the cuff, then turns
    // the palm. The detailed skin measures roll the opposite way.
    // Cup and tray grips already have a solved wrist of their own.
    const free = hand && !(wrist?.[side * 2] || wrist?.[side * 2 + 1] || wrist?.[4] || wrist?.[5]);
    if (gesture >= 0 && free) {
      const dir = side ? -1 : 1;
      const open = 1 - ramp(.45, .84, hand[2]);
      if (gesture > 0 && hand[2] < 0) {
        const contact = gesture * ramp(0, .055, -hand[2]);
        if (contact > .0001) pose[o + 3] = 1 + contact;
      }
      pose[o + 7] = -dir * hand[0] * open;
      pose[o + 11] = 8 + dir * (hand[1] + .474 * gesture) * open;
    } else if (release > 0 && free) {
      // Above the standing wrist range, only the finger bend remains.
      pose[o + 7] = 0;
      pose[o + 11] = 11 + ramp(0, 1, release);
    } else {
      pose[o + 7] = wrist ? wrist[side * 2] : 0;
      pose[o + 11] = wrist ? wrist[side * 2 + 1] + (wrist[4] & (1 << side) ? 4 : 0) : 0;
    }
    pose[o + 4] = x0 + e[i + 4]; pose[o + 5] = y0 + e[i + 5]; pose[o + 6] = z0 + e[i + 6];
    pose[o + 8] = x0 + e[i + 8]; pose[o + 9] = y0 + e[i + 9]; pose[o + 10] = z0 + e[i + 10];
  }
  /** A foot has a joint of its own (crowd-life.js keeps its frame with the person). */
  function writeFoot(r, b, f, o) {
    const p = (r * POINTS + b * 3) * 4, x = f[o + 9] - f[o + 3] * 0.02, y = f[o + 10] - f[o + 4] * 0.02, z = f[o + 11] - f[o + 5] * 0.02;
    for (let k = 0; k < 9; k += 3) { pose[p + (k / 3) * 4] = k ? x + f[o + k] : x; pose[p + (k / 3) * 4 + 1] = k ? y + f[o + k + 1] : y; pose[p + (k / 3) * 4 + 2] = k ? z + f[o + k + 2] : z; }
  }
  const same = (a, i, b, j) => Math.abs(a[i] - b[j]) + Math.abs(a[i + 1] - b[j + 1]) + Math.abs(a[i + 2] - b[j + 2]) < 0.004;

  function dress(L, a) {
    const i = a.mi, o = i * INSTANCE, R = life.rec, c = (m) => L._body[m].instanceColor.array, t = (m) => L._trim[m].array, j = i * 6, seed = fract(a.seed * 7.31 + a.i * 0.137 + 0.01);
    const shirt = c(1), pants = c(0), skin = c(2), hair = c(3), fore = c(5), shin = c(7), band = t(1);
    const kid = a.role === KID, mech = a.role === MECH || a.role === ENGINEER || a.role === RACER, slight = kid || (!mech && fract(seed * 13.7) < 0.46);
    const bare = same(fore, j, skin, i * 3), p = (arr, k, f = 1) => pack(arr[k] * f, arr[k + 1] * f, arr[k + 2] * f);
    const apron = APRONS.has(a.role) && band[i * 4 + 3] > 0.5, banded = !same(band, i * 4, shirt, i * 3);
    let flags = F.OPEN_GROUND | (kid ? F.KID : 0) | (slight ? F.SLIGHT : 0) | (bare ? 0 : F.LONG_SLEEVE) | (same(shin, j, skin, i * 3) ? F.SHORTS : 0) | (t(2)[i * 4 + 3] > 0.5 ? F.GLASSES : 0) | (apron ? F.APRON : a.role < 3 || a.role === GUEST || a.role === HOST ? coatOf(seed) : 0);
    const l = shirt[i * 3] * 0.3 + shirt[i * 3 + 1] * 0.59 + shirt[i * 3 + 2] * 0.11, plain = fract(seed * 31.1);
    const design = apron ? 0 : mech ? 1 : banded ? 1 : bare ? (plain < 0.35 ? 0 : plain < 0.5 ? 5 : plain < 0.75 ? 13 : 6) : plain < 0.6 ? 8 : 6;
    const skinP = p(skin, i * 3), hairP = p(hair, i * 3), tone = toneOf(skinP), grey = isGrey(hairP);
    // Ordinary visitors reuse a slot without changing the cast handle.
    // A new seed means a new model. Re-select its matching portrait.
    if (life.face[i] < 0 || R[o] !== Math.fround(seed)) {
      used.fill(0);
      for (let k = 0; k < LIFE_ROWS; k++) if (k !== i && life.face[k] >= 0 && life.on[k] && Math.hypot(life.at[k * 3] - a.x, life.at[k * 3 + 2] - a.z) < 9) used[life.face[k]]++;
      life.face[i] = pickFace({ kid, slight, skin: skinP, beard: fract(seed * 3.3) < 0.4, grey, seed }, used);
    }
    const head = slight && !(kid && FACES[life.face[i]].boy) ? HEAD.LONG : HEAD.HAIR;
    hairAndHat(head, { kid, slight, face: life.face[i], tone, seed, dark: luma(hairP) < 0.05 }, pair);
    if (a.capProp >= 0) pair[0] = pair[0] === S.long || pair[0] === S.pony || pair[0] === S.bun ? pair[0] : S.buzz;
    R[o] = seed; R[o + 1] = flags; R[o + 2] = a.scale;
    R[o + 4] = p(shirt, i * 3); R[o + 5] = apron || banded ? p(band, i * 4) : p(shirt, i * 3, l > 0.25 ? 0.45 : 2.4); R[o + 6] = p(pants, i * 3); R[o + 7] = skinP;
    R[o + 8] = hairOf(hairP, tone, seed); R[o + 9] = R[o + 5]; 
    const girth = kid ? 0.03 : slight ? (fract(seed * 5.7) - 0.45) * 0.24 : Math.max(-0.08, (fract(seed * 5.7) * fract(seed * 8.9) - 0.12) * 0.5);
    const body = life.body[i] = mech ? BODY.man : bodyOf({ kid, slight, girth, design, flags, grey, gown: slight && flags & F.SHORTS && !apron && same(pants, i * 3, shirt, i * 3) });
    lifeLip(body, seed, a);
    R[o + 10] = design + 16 * body; R[o + 11] = body === BODY.heavy ? Math.min(girth - 0.24, 0.02) : body === BODY.elder ? girth - 0.05 : girth;
    a.skinBody = body; a.skinGirth = R[o + 11];
    R[o + 12] = -(i + 1); R[o + 13] = life.face[i]; R[o + 14] = pair[0]; R[o + 15] = pair[1];
  }

  /**
   * Take over the bodies of crowd-life.js that are close enough. The coarse body of a person taken over is folded away until
   * the next pose; whoever walks off gets it back. Answers 1 for every body drawn here, null when nothing is.
   */
  function adopt(L) {
    shadeBelow(L);
    if (!ready) return null;
    const actors = L._actors, B = L._bodyArr, mult = L._bodyMult;
    let n = 0, moved = false;
    life.on.fill(0); life.actor.fill(null);
    for (let q = 0; q < actors.length; q++) {
      const a = actors[q], i = a.mi;
      if (!a.active || i < 0 || i >= LIFE_ROWS) continue;
      const id = a.i * 4194304 + (a.gen || 0) * 32 + a.role, mine = life.key[i] === id, dx = a.x - eye.x, dy = a.y - eye.y, dz = a.z - eye.z, reach = LIFE_R * wide * (mine ? 1.08 : 1);
      const want = !a.zeroed && a.shown && !a.ghost && !NOT_OURS.has(a.role) && !(a.role === RACER && a.cast) && !(a.helmProp >= 0) && dx * dx + dy * dy + dz * dz < reach * reach;
      const o1 = i * 16, posed = B[1][o1 + 15] !== 0 && (B[1][o1 + 5] !== 0 || B[1][o1 + 4] !== 0 || B[1][o1 + 6] !== 0);
      if (!want) {
        if (mine && !a.zeroed && !posed) give(L, i);
        if (mine) { life.key[i] = -1; life.face[i] = -1; moved = true; }
        continue;
      }
      if (posed) {
        for (let m = 0, k = 0; m < B.length; m++) {
          if (m === 3) continue; // the hair is its own
          for (let s = 0; s < mult[m]; s++, k++) {
            const from = (i * mult[m] + s) * 16, to = (i * 12 + k) * 16, src = B[m];
            for (let e = 0; e < 16; e++) { life.kept[to + e] = src[from + e]; src[from + e] = 0; }
          }
        }
        for (let e = 0; e < 16; e++) { life.kept[(i * 12 + 11) * 16 + e] = B[3][o1 + e]; B[3][o1 + e] = 0; }
        moved = true;
        // kept: 0 pelvis, 1 torso, 2 head, 3-4 upper arms, 5-6 forearms, 7-8 thighs, 9-10 shins, 11 hair
        writeBone(i, 0, 0, -0.05); writeBone(i, 1, 1, 0); writeBone(i, 2, 2, 0);
        faceCue(a, L._props?.[a.propR], pose, (i * POINTS + 6) * 4);
        writeBone(i, 3, 3, 0); writeBone(i, 4, 5, 0, a.leftHand, a.cupWrist, 0, a.gestureWrist);
        writeBone(i, 5, 4, 0); writeBone(i, 6, 6, 0, a.rightHand, a.cupWrist, 1, a.gestureWrist, a.fistRelease);
        writeBone(i, 7, 7, 0); writeBone(i, 8, 9, 0); if (a.fr) { writeFoot(i, 9, a.fr, 72); writeFoot(i, 12, a.fr, 84); } else { writeBone(i, 9, 9, -0.38); writeBone(i, 12, 10, -0.38); } writeBone(i, 10, 8, 0); writeBone(i, 11, 10, 0);
      } else if (!mine) continue;
      if (!mine) { life.key[i] = id; life.face[i] = -1; }
      life.at[i * 3] = a.x; life.at[i * 3 + 1] = a.y + 0.8; life.at[i * 3 + 2] = a.z;
      dress(L, a);
      life.actor[i] = a;
      life.rec[i * INSTANCE + 3] = a.y;
      life.on[i] = 1;
      n++;
    }
    life.n = n;
    if (moved) { poseLife.needsUpdate = true; for (let m = 0; m < B.length; m++) L._body[m].instanceMatrix.needsUpdate = true; }
    return n ? life.on : null;
  }
  function give(L, i) {
    const B = L._bodyArr, mult = L._bodyMult;
    for (let m = 0, k = 0; m < B.length; m++) {
      if (m === 3) { for (let e = 0; e < 16; e++) B[3][i * 16 + e] = life.kept[(i * 12 + 11) * 16 + e]; continue; }
      for (let s = 0; s < mult[m]; s++, k++) for (let e = 0; e < 16; e++) B[m][(i * mult[m] + s) * 16 + e] = life.kept[(i * 12 + k) * 16 + e];
    }
  }

  // ---- Who is drawn how
  const MAX = 1600, rank = new Float32Array(MAX), dist = new Float32Array(MAX), who = new Int16Array(MAX), group = new Uint8Array(MAX), view = new THREE.Frustum(), ball = new THREE.Sphere(new THREE.Vector3(), 1.3), clip = new THREE.Matrix4(), fine = new Uint8Array(MAX), wasFine = new Float32Array(CAP_FINE * 2).fill(-1), isFine = new Float32Array(CAP_FINE * 2).fill(-1);
  let wide = 1;
  const stats = { fine: 0, plain: 0, coarse: 0, triangles: 0, draws: 0 }, bins = new Uint16Array(40);
  let plainR = PLAIN_R;

  function put(level, src, o) {
    const n = drawn * INSTANCE, r = ranges[Math.floor(src[o + 10] / 16) * LEVELS + level];
    for (let k = 0; k < INSTANCE; k++) rows[n + k] = src[o + k];
    // Store paired closure in the fraction of the face number. The
    // integer nearest to the value is always the original portrait.
    if (!level) rows[n + 13] += blink(src[o], crowd.uWindTime?.value) * 0.25;
    mesh._multiDrawStarts[drawn] = r.start * step; mesh._multiDrawCounts[drawn++] = r.count;
    stats.triangles += r.triangles; stats[level > 1 ? "coarse" : level ? "plain" : "fine"]++;
  }
  const person = new Float32Array(INSTANCE);
  function fromCrowd(i) {
    const A = pool.array, o = i * REC, kinds = Math.round(A[o + 17]), head = (kinds >> 6) & 7, fl = A[o + 6], kid = fl & F.KID, slight = fl & F.SLIGHT, skin = A[o + 11], hair = A[o + 12], seed = A[o + 4];
    const mark = (kinds >> 10) & 31, grey = isGrey(hair), face = mark ? mark - 1 : pickFace({ kid, slight, skin, beard: (kinds >> 9) & 1, grey, seed }), design = kinds & 15, girth = A[o + 18];
    const body = mark ? (kinds >> 15) & 7 : bodyOf({ kid, slight, girth, design, flags: fl, grey, gown: slight && fl & F.SHORTS && A[o + 10] === A[o + 8] });
    hairAndHat(head, { kid, slight, face, tone: toneOf(skin), seed, dark: luma(hair) < 0.05 }, pair);
    person[0] = seed; person[1] = (fl & 1048575) | (head === HEAD.BACKWARDS ? F.BACKWARDS : 0) | ((fl & 3) > 1 ? F.OPEN_GROUND : 0); person[2] = A[o + 7]; person[3] = A[o + 1];
    person[4] = A[o + 8]; person[5] = A[o + 9]; person[6] = A[o + 10]; person[7] = skin;
    person[8] = hairOf(hair, toneOf(skin), seed); person[9] = A[o + 19]; person[10] = design + 16 * body; person[11] = body === BODY.heavy ? Math.min(girth - 0.24, 0.02) : body === BODY.elder ? girth - 0.05 : girth;
    person[12] = i + 1; person[13] = face; person[14] = pair[0]; person[15] = pair[1];
  }

  function choose(camera, radius, zoom, quality, moved = null) {
    const e = camera.matrixWorld.elements;
    eye.set(e[12], e[13], e[14]);
    wide = 1 / Math.max(zoom, 0.25);
    if (!ready) return stats;
    const A = pool.array, seen = (x, y, z) => { ball.center.set(x, y, z); return view.intersectsSphere(ball); };
    view.setFromProjectionMatrix(clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    // A 1.3 m culling sphere can still overlap a tight shot while the
    // entire face and both hands are off screen. Keep that person drawn,
    // but spend the fine rows on visible gestures first. Project the upper
    // torso once per candidate, using the displaced position in a rush.
    const m = clip.elements;
    function attention(i, x, y, z) {
      const w = m[3] * x + m[7] * y + m[11] * z + m[15];
      if (w <= .01) { rank[i] = 6; return; }
      const u = (m[0] * x + m[4] * y + m[8] * z + m[12]) / w;
      const v = (m[1] * x + m[5] * y + m[9] * z + m[13]) / w;
      const edge = Math.max(Math.abs(u), Math.abs(v));
      rank[i] = 1 + .26 * Math.min(1, edge * edge) + Math.min(4, 4 * Math.max(0, edge - .91));
    }
    dayRows = visit(camera);
    let n = 0;
    for (let i = 0; i < pool.count && n < MAX; i++) {
      const o = i * REC, fl = A[o + 6];
      if (!(fl & 4) || fl & F.SMASHED) continue;
      const dx = A[o] - eye.x, dy = A[o + 1] + 0.8 - eye.y, dz = A[o + 2] - eye.z, d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d >= radius * (0.86 + 0.14 * fract(Math.fround(A[o + 4] * 73.1)))) continue;
      const p = moved && moved(A, o);
      if (p ? !seen(p.x, p.y, p.z) : !seen(A[o], A[o + 1] + 0.8, A[o + 2])) continue;
      // Keep tier ownership at the original distance above, but assign
      // scarce fine bodies to the people now closest to the lens.
      const chest = fl & 8192 ? .96 : (fl & 3) === 1 ? 1.32 : 1.17;
      attention(n, ball.center.x, ball.center.y - .8 + chest * A[o + 7], ball.center.z);
      dist[n] = p ? eye.distanceTo(p) : d; who[n++] = i;
    }
    if (life.n) for (let i = 0; i < LIFE_ROWS && n < MAX; i++) {
      if (!life.on[i]) continue;
      const dx = life.at[i * 3] - eye.x, dy = life.at[i * 3 + 1] - eye.y, dz = life.at[i * 3 + 2] - eye.z, d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (!seen(life.at[i * 3], life.at[i * 3 + 1], life.at[i * 3 + 2])) continue;
      attention(n, ball.center.x, ball.center.y + .4, ball.center.z);
      dist[n] = d; who[n++] = -(i + 1);
    }
    for (let q = 0; q < day.length; q++) {
      const g = day[q], b = g.n ? g.ref.deref() : null;
      for (let k = 0; b && k < g.n && n < MAX; k++) {
        const i = b.who[k], m = i * 16, p = i * 4, P = b.att.aPath, mode = P[p + 3];
        let x = b.center.x + b.mats[m + 12], y = b.center.y + b.mats[m + 13] + 0.8, z = b.center.z + b.mats[m + 14];
        if (mode > 0.5) { // walkers are somewhere on their way: as near as they can be
          const px = P[p], pz = P[p + 1], t = Math.max(0, Math.min(1, ((eye.x - x) * px + (eye.z - z) * pz) / (px * px + pz * pz || 1)));
          x += px * t; z += pz * t;
        } else if (!seen(x, y, z)) continue;
        attention(n, x, y + .4, z);
        dist[n] = Math.hypot(x - eye.x, y - eye.y, z - eye.z); group[n] = q; who[n++] = DAY + k;
      }
    }
    const dayRow = (k) => day[group[k]].ref.deref().who[who[k] - DAY] * INSTANCE;
    const seedOf = (k) => (who[k] >= DAY ? day[group[k]].rec[dayRow(k)] + 4 : who[k] >= 0 ? A[who[k] * REC + 4] : life.rec[(-who[k] - 1) * INSTANCE] + 2);
    // Stay within the same lens range and count. Retain a small lead for previous picks.
    fine.fill(0);
    isFine.fill(-1);
    const most = Math.round(FINE_MAX * Math.max(0.4, quality));
    for (let c = 0; c < most; c++) {
      let best = -1, low = Infinity;
      for (let k = 0; k < n; k++) {
        if (fine[k]) continue;
        let d = dist[k];
        if (d > FINE_R * wide * 1.2 || d * rank[k] * .84 >= low) continue;
        const s = seedOf(k);
        for (let q = 0; q < wasFine.length; q++) if (wasFine[q] === Math.fround(s)) { d *= 0.84; break; }
        if (d < FINE_R * wide && d * rank[k] < low) { low = d * rank[k]; best = k; }
      }
      if (best < 0) break;
      fine[best] = 1;
      isFine[c] = seedOf(best);
    }
    wasFine.set(isFine);
    // The next ones get the plain body, as many as the budget allows, the rest the coarse one. The border moves slowly and
    // lies a little differently for everybody, so nobody sees it.
    const far = PLAIN_R * wide * quality;
    bins.fill(0);
    for (let k = 0; k < n; k++) if (!fine[k] && dist[k] < far) bins[Math.floor((dist[k] / far) * bins.length)]++;
    let border = far;
    for (let b = 0, sum = 0; b < bins.length; b++) if ((sum += bins[b]) > PLAIN_MAX) { border = (b / bins.length) * far; break; }
    plainR += (border - plainR) * (Math.abs(border - plainR) > 6 ? 1 : 0.06);
    let shadows = actorShades;
    drawn = stats.fine = stats.plain = stats.coarse = stats.triangles = 0;
    for (let level = 0; level < LEVELS; level++) for (let k = 0; k < n && drawn < CAP_ALL; k++) {
      const i = who[k], of = fine[k] ? 0 : dist[k] < plainR * (0.92 + 0.16 * fract(seedOf(k) * 57.31)) ? 1 : 2;
      if (of !== level) continue;
      if (i >= 0 && i < DAY && dist[k] < 19) shadows = shadeStand(i, shadows);
      if (i >= DAY) { const g = day[group[k]], o = dayRow(k); g.rec[o + 12] = DAY + g.at.value + i - DAY + 1; put(level, g.rec, o); } else if (i >= 0) { fromCrowd(i); put(level, person, 0); } else {
        // Contact on the next pose uses the hand actually drawn this
        // frame, including at low quality and in a crowded shot.
        const row = -i - 1;
        life.actor[row].coarseHand = level === 2;
        put(level, life.rec, row * INSTANCE);
      }
    }
    shade.count = shadows;
    shade.visible = shadows > 0;
    if (shadows > actorShades) shade.instanceMatrix.needsUpdate = dark.needsUpdate = deck.needsUpdate = true;
    mesh._multiDrawCount = drawn;
    mesh.visible = drawn > 0;
    stats.draws = drawn ? 1 : 0;
    castShadows();
    let now = drawn;
    for (let k = 0; k < drawn * INSTANCE; k++) now = (now * 1.0000019 + rows[k] * (1 + (k & 7) * 0.13)) % 1e9;
    if (now !== sum) { sum = now; people.needsUpdate = true; }
    stale = true;
    return stats;
  }

  // ---- Files
  function use(file, pictures) {
    const g = mesh.geometry, B = THREE.BufferAttribute, table = (data, w, name) => {
      const t = new THREE.DataTexture(data, w, data.length / 4 / w, THREE.RGBAFormat, THREE.FloatType);
      t.name = name;
      t.needsUpdate = true;
      return t;
    };
    g.dispose();
    mesh._multiDrawCount = 0;
    own.uGrid.value.set(file.nt, file.nr);
    own.uShapes.value = table(file.shapes, file.wide, "Hair and hats");
    own.uBodies.value = table(file.poses, BODY_TEXELS, "Bodies at rest and marker grip");
    g.setAttribute("position", new B(file.pos, 4, true)); g.setAttribute("normal", new B(file.nrm, 4, true)); g.setAttribute("nUv", new B(file.uv, 4, true));
    g.setAttribute("nBone", new B(file.bone, 4)); g.setAttribute("nWeight", new B(file.wt, 4, true)); g.setAttribute("nEx", new B(file.ex, 4));
    g.setIndex(new B(file.idx, 1));
    ranges = file.ranges;
    step = file.idx.BYTES_PER_ELEMENT;
    for (const [name, t] of Object.entries(pictures)) own[name].value = t;
    makeProbe();
    ready = true;
  }

  async function load(base = "") {
    try {
      const tex = async (file, { srgb = false, repeat = false } = {}) => {
        const t = new THREE.Texture(await sceneryImage(base + "/textures/" + file + ".webp"));
        t.flipY = false;
        t.name = file;
        t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
        t.wrapS = t.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
        t.anisotropy = 4;
        t.needsUpdate = true;
        return t;
      };
      const model = async () => {
        const r = await get(base + "/models/people.bin", FOR_EXTRAS);
        if (!r.ok) throw new Error(`people.bin: ${r.status}`);
        return readPeople((await unpacked(new Uint8Array(await r.arrayBuffer()))).buffer);
      };
      tex("people_windows", { srgb: true }).then(t => stageScenery([t])).then(([t]) => { windowPeople.value = t; }, () => {});
      const [file, uFaces, uShirts, uStrands, uMask, uFolds] = await Promise.all([model(), tex("people_faces", { srgb: true }), tex("people_shirts"), tex("people_hair", { repeat: true }), tex("people_masks"), tex("people_folds")]);
      await stageScenery([uFaces, uShirts, uStrands, uMask, uFolds]);
      use(file, { uFaces, uShirts, uStrands, uMask, uFolds });
    } catch (error) {
      broken = true;
      console.warn("The people close by keep their simple bodies.", error);
    }
    return ready;
  }

  const near = {
    root, load, choose, adopt, stats, use, prewarm,
    closeBody(i) { return ready && life.on[i] ? BODIES[life.body[i]] : null; },
    hide() { mesh.visible = cast.visible = shade.visible = false; for (const d of day) d.close.value = 0; },
    get ready() { return ready; },
    get broken() { return broken; },
    mesh, pool,
  };
  nearStage.current = near;
  return near;
}
