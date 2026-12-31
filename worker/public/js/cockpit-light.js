// Sky light inside the cockpit. A point in the tub sees the sky only through the opening above it, a rectangle between
// the two sides, the head rest and the dash. How much of it reaches a surface follows exactly from the four edges
// (Lambert 1760), and a reflection that does not leave through the opening shows the dark tub. Everything else about the
// light stays with lighting.js. No texture, no work per frame but one matrix.
import * as THREE from "../vendor/three.module.js";

/** The opening in the car's frame (m): height of the rim, half its width, from the driver's chest to the dash. */
export const OPENING = Object.freeze({ y: 0.424, x: 0.262, back: 0.00, front: 0.60 });
/** Chest and helmet as a ball: from the seat they are not drawn, but they stand between the sky and the wheel. */
export const DRIVER = Object.freeze({ y: 0.470, z: -0.130, r: 0.205 });
/** The steering wheel and the middle of each forearm, as balls [x, y, z, r]: they stand between the sky and the lap. */
export const OVER_LAP = Object.freeze([[0, 0.365, 0.460, 0.110], [0.185, 0.325, 0.270, 0.052], [-0.185, 0.325, 0.270, 0.052]]);
/** What the tub gives back of the light that falls in: black carbon, a red overall. Share of the open sky. */
const BOUNCE = Object.freeze([0.075, 0.066, 0.062]);

/** The sun also comes in beside the driver's head: so far back (m) the rim is open for it. */
const BESIDE_HEAD = -0.24;
/** Depth below the rim (m) at which half of the circuit lamps' light is left. */
const LAMP_REACH = 0.12;

const f = (v) => v.toFixed(4);
const GLSL = `
uniform mat4 uSeatFromWorld;
// What the lamps round a circuit give by night (lighting.js), kept apart until it is known how much of it gets in
vec3 seatLampD = vec3(0.), seatLampS = vec3(0.);
// Part of a half circle that one edge of the opening covers, weighted towards the normal
vec3 seatEdge(vec3 a, vec3 b) {
  // Angle between the two over its sine and a full turn: rational fit of Heitz and others, 2016
  float c = dot(a, b), y = abs(c), v = (.8543985 + (.4965155 + .0145206 * y) * y) / (3.4175940 + (4.1616724 + y) * y);
  float k = c > 0. ? v : .5 * inversesqrt(max(1. - c * c, 1e-7)) - v;
  return cross(a, b) * k;
}
// Share of a surface's half sky that a ball at c with the squared radius r2 covers
float seatBall(vec3 p, vec3 n, vec3 c, float r2) {
  vec3 d = c - p;
  float a2 = dot(d, d);
  return clamp(dot(d, n) * inversesqrt(a2), 0., 1.) * min(1., r2 / a2);
}
/** x: share of the open sky this surface sees, y: whether a mirror here would show the sky. */
vec2 seatSky(vec3 p, vec3 n, vec3 r, float rough) {
  // The driver: what faces him mirrors his dark chest, not the sky, and gets less light
  vec3 him = vec3(0., ${f(DRIVER.y)}, ${f(DRIVER.z)}) - p;
  float away = length(him), ahead = dot(him, r), past = sqrt(max(away * away - ahead * ahead, 0.));
  float blur = .02 + rough * .35 * away;
  vec2 free = vec2(1. - clamp(dot(him / away, n), 0., 1.) * min(1., ${f(DRIVER.r ** 2)} / (away * away)) / (.5 + .5 * n.y + .1),
    1. - smoothstep(0., .06, ahead) * (1. - smoothstep(${f(DRIVER.r)} - blur, ${f(DRIVER.r)} + blur, past)));
  // Wheel and forearms shade what lies under them, under cloud as in the sun: lap, thighs, the floor between
  free.x -= (${OVER_LAP.map(([x, y, z, r]) => `seatBall(p, n, vec3(${f(x)}, ${f(y)}, ${f(z)}), ${f(r * r)})`).join(" + ")}) / (.5 + .5 * n.y + .1);
  free = clamp(free, 0., 1.);
  float deep = ${f(OPENING.y)} - p.y;
  float inside = smoothstep(-.03, .05, deep);
  if (inside <= 0.) return free;
  float h = max(deep, .02);
  vec3 A = normalize(vec3(${f(-OPENING.x)} - p.x, h, ${f(OPENING.back)} - p.z)), B = normalize(vec3(${f(OPENING.x)} - p.x, h, ${f(OPENING.back)} - p.z));
  vec3 C = normalize(vec3(${f(OPENING.x)} - p.x, h, ${f(OPENING.front)} - p.z)), D = normalize(vec3(${f(-OPENING.x)} - p.x, h, ${f(OPENING.front)} - p.z));
  vec3 flow = -(seatEdge(A, B) + seatEdge(B, C) + seatEdge(C, D) + seatEdge(D, A));
  // A part of the opening may lie behind the surface: cut off as for a round light of the same strength
  float len = length(flow), part = max(0., (len * len + dot(flow, n)) / (len + 1.));
  // Against what lighting.js gives this surface: sky above, a road half as bright below
  float seen = min(1., part / (.725 + .275 * n.y));
  vec2 hit = p.xz + r.xz * (h / max(r.y, .02));
  float soft = .03 + rough * .5 * h + .02;
  float open = smoothstep(-soft, soft, ${f(OPENING.x)} - abs(hit.x)) * smoothstep(-soft, soft, ${f(OPENING.front)} - hit.y) * smoothstep(-soft, soft, hit.y - ${f(OPENING.back)}) * smoothstep(-.05 - rough * .4, .12 + rough * .3, r.y);
  return min(free, mix(vec2(1.), vec2(seen, mix(open, seen, rough * rough)), inside));
}
// Whether a ray of the sun or the lamp that throws the shadows can come in here through the opening. The shadow
// picture alone lets it through the thin nose and lit the wall under the dash.
float seatRay(vec3 p, vec3 to) {
  float deep = ${f(OPENING.y)} - p.y, h = max(deep, .02);
  vec2 hit = p.xz + to.xz * (h / max(to.y, .02));
  float soft = .02 + .06 * h;
  float open = smoothstep(-soft, soft, ${f(OPENING.x)} - abs(hit.x)) * smoothstep(-soft, soft, ${f(OPENING.front)} - hit.y) * smoothstep(-soft, soft, hit.y - ${f(BESIDE_HEAD)}) * step(0., to.y);
  return mix(1., open, smoothstep(.0, .06, deep));
}
`;
/** `tub`: the material carries, as the fourth number of its colours, how much sky its place sees (cockpit-interior.js). */
const use = (tub) => `#include <aomap_fragment>
{
  vec3 seatW = cameraPosition - vViewPosition * mat3(viewMatrix);
  vec3 seatP = (uSeatFromWorld * vec4(seatW, 1.)).xyz;
  // How much sky a place sees is decided by its shape, not by its weave or the flank of a fold, which its neighbours
  // light: half way between the smooth surface and the fine one
  vec3 seatN = normalize(mat3(uSeatFromWorld) * (normalize(normal + nonPerturbedNormal) * mat3(viewMatrix)));
  vec3 seatR = normalize(mat3(uSeatFromWorld) * (reflect(-normalize(vViewPosition), normal) * mat3(viewMatrix)));
  vec2 seatS = seatSky(seatP, seatN, seatR, material.roughness);
  vec3 seatB = vec3(${BOUNCE.map(f).join(", ")});
  reflectedLight.indirectDiffuse *= seatB + (1. - seatB) * seatS.x;
  reflectedLight.indirectSpecular *= .04 + .96 * seatS.y;
  #ifdef USE_CLEARCOAT
    clearcoatSpecularIndirect *= .04 + .96 * seatS.y;
  #endif
  #if NUM_DIR_LIGHTS > 0
    float seatSun = seatRay(seatP, normalize(mat3(uSeatFromWorld) * (directionalLights[0].direction * mat3(viewMatrix))));
    reflectedLight.directDiffuse *= seatSun;
    reflectedLight.directSpecular *= seatSun;
    #ifdef USE_CLEARCOAT
      clearcoatSpecularDirect *= seatSun;
    #endif
  #endif
  // The lamps stand all round and high: their light comes in through the opening as the sky's does, and fades the
  // same way from the rim down to the lap, on cloth, carbon and gloves alike
  float seatDeep = 1.;
  ${tub ? "#ifdef USE_COLOR_ALPHA\n  seatDeep = vColor.a;\n  #endif" : ""}
  // They stand lower than the sky, though: what they send over the rim meets the far wall soon and hardly the lap
  float seatLow = max(0., ${f(OPENING.y)} - seatP.y) / ${f(LAMP_REACH)};
  seatDeep /= 1. + seatLow * seatLow;
  reflectedLight.directDiffuse += seatLampD * ((seatB + (1. - seatB) * seatS.x) * seatDeep);
  reflectedLight.directSpecular += seatLampS * ((.04 + .96 * seatS.y) * seatDeep * seatDeep);
}`;
// The two places where lighting.js adds the lamps' light to a surface
const LAMPS = [["reflectedLight.directDiffuse += atmoClIrr *", "seatLampD = atmoClIrr *"], ["reflectedLight.directSpecular += atmoClIrr *", "seatLampS = atmoClIrr *"]];

/** Lets every material that is used only under `roots` see the sky through the opening of `car`. Returns those materials. */
export function lightThroughOpening(car, roots) {
  const inverse = new THREE.Matrix4(), mats = new Set(), others = new Set(), inside = new Set();
  // Follows the car whenever it is placed for a picture. A plain value, no getter: one uniform of another kind takes the
  // fast path from the upload of all materials (measured: 1 ms more script a picture)
  const seat = { value: inverse }, place = car.updateMatrixWorld;
  car.updateMatrixWorld = function (force) { place.call(this, force); inverse.copy(this.matrixWorld).invert(); };
  for (const root of roots) root?.traverse((o) => { if (!/ (leds|lights|oled)$/.test(o.name)) inside.add(o); }); // lamps and the display shine themselves
  const of = (o) => (o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : []);
  car.traverse((o) => { for (const m of of(o)) (inside.has(o) ? mats : others).add(m); });
  for (const m of others) mats.delete(m);
  for (const m of mats) {
    if (!(m.isMeshStandardMaterial || m.isMeshPhysicalMaterial) || m.transparent || m.userData.seatLight) { mats.delete(m); continue; }
    m.userData.seatLight = true;
    // three.js tells programs apart by the text of the hook: here that is the text of the hook before this one
    const before = m.onBeforeCompile, own = m.customProgramCacheKey, plain = own === THREE.Material.prototype.customProgramCacheKey;
    m.customProgramCacheKey = () => (plain ? before.toString() : own.call(m)) + (m.userData.apexTubDark === true ? "|seat6tub" : "|seat6");
    m.onBeforeCompile = function (shader, renderer) {
      before?.call(this, shader, renderer);
      if (!shader.fragmentShader.includes("#include <aomap_fragment>")) return;
      shader.uniforms.uSeatFromWorld = seat;
      let text = shader.fragmentShader.replace("#include <aomap_fragment>", use(m.userData.apexTubDark === true));
      for (const [theirs, kept] of LAMPS) text = text.replace(theirs, kept);
      shader.fragmentShader = GLSL + text;
    };
    m.needsUpdate = true;
  }
  return mats;
}
