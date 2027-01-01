// The land beyond the circuit: real relief at its true size out to 18 km, with forest, fields, villages and rock.
// One baked landscape per country: a ground mesh, two pictures over azimuth and log distance, rows of trees and houses.
// Everything here is drawn before the rest of the world and then pushed to the back of the depth buffer, so that 18 km
// fit behind a camera that sees 2 km far and nothing near can ever be hidden by a hill.
import * as THREE from "../vendor/three.module.js";
import { FOR_EXTRAS, LOW_PICTURES, get, picture as getPicture, sizedTexture, unpack } from "./loader.js";
import { WORLD_ATMO, applyWorldAtmosphere } from "./lighting.js";
import { ROCK_FILES, unpackRocks } from "./nature-rocks.js";

export const LAND_ORDER = -1000; // the sky before it, the rest of the world after it
const NEAR = 60; // m: nothing of the land may come closer to a camera
const EYE = `gl_Position.z = gl_Position.w - ${(2 * NEAR).toFixed(1)};`; // depth 1 - 2n/distance: exact on flat triangles, no far plane
const TREES = "/textures/land/trees.webp";
// Photographs of land seen from across a valley, made for the purpose: closed forest and walls of rock
const LOOKS = { alpine: ["canopy", "alpine_wall"], eifel: ["canopy"], moab: [null, "moab_wall"] };
// Where the floor of the valley ends and the hills begin both have this colour: [colour, brightness of the open floor, metres from the outermost road where the floor begins and ends to turn into it]
const SEAM = {
  alpine: [[0.068, 0.088, 0.032], 0.058, 10, 190], eifel: [[0.072, 0.087, 0.032], 0.058, 10, 190],
  moab: [[0.345, 0.240, 0.160], 0.250, 20, 360],
};

/** For the shader of the valley floor: `out` metres beyond the outermost road it takes on the colour of the land that follows. */
export function meetLand(shader, site, out) {
  const [tone, bright, from, to] = SEAM[site] ?? SEAM.eifel;
  // Dark and light patches of the floor fade too, or its rim would show as a ring from the air
  shader.fragmentShader = shader.fragmentShader.replace("#include <roughnessmap_fragment>", `
    float meet = smoothstep(${from.toFixed(1)}, ${to.toFixed(1)}, ${out});
    float meetPatch = mix(clamp(dot(diffuseColor.rgb, vec3(0.3, 0.6, 0.1)) / ${bright.toFixed(3)}, 0.35, 1.35), 1.0, 0.8 * meet);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(${tone.map((v) => v.toFixed(3)).join(", ")}) * meetPatch, meet);
    #include <roughnessmap_fragment>`);
}

function stir(hash) {
  let h = 0x811c9dc5;
  for (const c of typeof hash === "bigint" ? hash.toString(16) : String(hash ?? 0)) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  return (h ^ (h >>> 13)) >>> 0;
}

/** The landscapes baked for each country. */
export const LANDS = { alpine: ["alpine", "alpine2", "alpine3"], eifel: ["eifel", "eifel2", "eifel3"], moab: ["moab", "moab2", "moab3"] };
/** Which of them a circuit lies in. Without the circuit's hash the first one. */
export const landOf = (site, hash) => { const all = LANDS[site] ?? LANDS.alpine; return hash == null ? all[0] : all[(stir(hash) >>> 14) % all.length]; };

/** Turn, mirror and inner radius of the landscape round one circuit: the same circuit always gets the same view. */
export function landPose(hash, biome, maxR) {
  const h = stir(hash);
  return { turn: ((h % 4096) / 4096) * Math.PI * 2, mirror: (h >>> 12) & 1 ? -1 : 1, inner: maxR + (biome === "moab" ? 360 : 200) };
}

async function inflate(buffer) {
  const stream = new Blob([buffer]).stream().pipeThrough(new DecompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Unpacks the mesh, the rows of trees and the houses of a landscape file. */
export function unpackLand(raw) {
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength), size = view.getUint32(0, true);
  const head = JSON.parse(new TextDecoder().decode(raw.subarray(4, 4 + size))), n = head.verts;
  let at = 4 + size;
  const place = new Uint16Array(n * 4);
  for (let c = 0; c < 3; c++, at += 2 * n) for (let i = 0, v = 0; i < n; i++) {
    const z = raw[at + i] | (raw[at + n + i] << 8);
    v = (v + (z & 1 ? -((z + 1) >> 1) : z >> 1)) & 0xffff;
    place[i * 4 + c] = v;
  }
  const index = new (n > 65535 ? Uint32Array : Uint16Array)(head.tris * 3);
  for (let i = 0, high = 0; i < index.length; i++) {
    let x = 0, s = 0, b;
    do { b = raw[at++]; x |= (b & 127) << s; s += 7; } while (b & 128);
    index[i] = high - x;
    if (index[i] === high) high++;
  }
  const table = (count) => {
    const spot = new Uint16Array(count * 4), look = new Uint8Array(count * 8);
    for (let c = 0; c < 12; c++, at += count) for (let i = 0; i < count; i++) {
      if (c < 6) spot[i * 4 + (c >> 1)] |= raw[at + i] << (8 * (c & 1));
      else look[i * 8 + c - 6] = raw[at + i];
    }
    return { count, spot, look };
  };
  return { head, place, index, rows: table(head.rows), houses: table(head.houses) };
}

const cache = new Map();
let treePicture = null;
/** The landscape of a circuit, or null where it cannot be had: the world then falls back to plain ridges. */
export function loadLand(site, hash = null) {
  const name = landOf(site, hash);
  if (cache.has(name)) return cache.get(name);
  const loader = typeof window === "undefined" ? null : new THREE.TextureLoader();
  const picture = async (url, set) => {
    const t = await getPicture(url, async (here, compact, blob) => {
      const t = await loader.loadAsync(here);
      return LOW_PICTURES && !compact ? sizedTexture(t, false) : unpack(t, t.image, blob, false);
    });
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.ClampToEdgeWrapping;
    Object.assign(t, set);
    t.needsUpdate = true;
    return t;
  };
  const packed = (url) => get(url, FOR_EXTRAS).then((r) => { if (!r.ok) throw new Error(url); return r.arrayBuffer(); }).then(inflate);
  const at = `/textures/land/${name}`, [canopy, wall] = LOOKS[site] ?? [];
  // The sandstone near the circuit. A desert without it falls back to plainer rocks
  const loadRocks = () => {
    const [bin, color, relief, face, scree] = ROCK_FILES.map((f) => `/textures/land/${f}`), grey = { format: THREE.RedFormat, anisotropy: 4 }, tiled = { ...grey, wrapT: THREE.RepeatWrapping };
    return Promise.all([packed(bin).then(unpackRocks), picture(color, { colorSpace: THREE.SRGBColorSpace, anisotropy: 8 }), picture(relief, grey), picture(face, tiled), picture(scree, tiled)])
      .then(([rocks, color, relief, face, scree]) => ({ rocks, color, relief, face, scree })).catch(() => null);
  };
  const job = !loader || typeof DecompressionStream === "undefined" ? Promise.resolve(null) : Promise.all([
    packed(`${at}_land.bin`).then(unpackLand),
    picture(`${at}_color.webp`, { colorSpace: THREE.SRGBColorSpace, anisotropy: 8 }),
    picture(`${at}_shape.webp`, { format: THREE.RedFormat, anisotropy: 4 }),
    site === "moab" ? null : (treePicture ??= picture(TREES, { anisotropy: 2 })),
    canopy ? picture(`/textures/land/${canopy}.webp`, { format: THREE.RedFormat, wrapT: THREE.RepeatWrapping, anisotropy: 4 }) : null,
    wall ? picture(`/textures/land/${wall}.webp`, { colorSpace: THREE.SRGBColorSpace, wrapT: THREE.RepeatWrapping, anisotropy: 4 }) : null,
    site === "moab" ? loadRocks() : null,
  ]).then(([land, color, shape, trees, canopy, wall, rocks]) => ({ site, name, land, color, shape, trees, canopy, wall, rocks: rocks && { ...rocks, wall } })).catch(() => { cache.delete(name); return null; });
  cache.set(name, job);
  return job;
}

export const resetLand = () => cache.clear();

let grain = null;
/** Seamless grey noise for rock and scree. */
function grainTexture() {
  if (grain) return grain;
  const N = 256, out = new Float32Array(N * N), data = new Uint8Array(N * N);
  for (let cells = 8, w = 1; cells <= 128; cells *= 2, w *= 0.62) {
    const g = new Float32Array(cells * cells);
    let s = 0x9e37 + cells;
    for (let i = 0; i < g.length; i++) { s = (Math.imul(1664525, s) + 1013904223) >>> 0; g[i] = s / 4294967296 - 0.5; }
    const k = N / cells;
    for (let y = 0; y < N; y++) {
      const fy = y / k, y0 = Math.floor(fy), v = (fy - y0) ** 2 * (3 - 2 * (fy - y0)), a = y0 * cells, b = ((y0 + 1) % cells) * cells;
      for (let x = 0; x < N; x++) {
        const fx = x / k, x0 = Math.floor(fx), u = (fx - x0) ** 2 * (3 - 2 * (fx - x0)), x1 = (x0 + 1) % cells;
        out[y * N + x] += w * ((g[a + x0] * (1 - u) + g[a + x1] * u) * (1 - v) + (g[b + x0] * (1 - u) + g[b + x1] * u) * v);
      }
    }
  }
  for (let i = 0; i < out.length; i++) data[i] = Math.max(0, Math.min(255, 128 + out[i] * 170));
  grain = new THREE.DataTexture(data, N, N, THREE.RedFormat);
  grain.wrapS = grain.wrapT = THREE.RepeatWrapping;
  grain.magFilter = THREE.LinearFilter;
  grain.minFilter = THREE.LinearMipmapLinearFilter;
  grain.generateMipmaps = true;
  grain.needsUpdate = true;
  return grain;
}

const POLAR = /* glsl */ `
uniform vec4 uLandR; // inner radius in the picture, log of outer / inner, inner radius in the world, height of the floor
uniform mat3 uLandTurn; // world to landscape
vec3 landAt(float turn, float out01, float up01) {
  float r = uLandR.x * (exp(out01 * uLandR.y) - 1.0) + uLandR.z, a = turn * 6.283185307;
  return vec3(cos(a) * r, up01 * 3276.75 - 500.0 - r * r / 1.48e7, sin(a) * r); // the earth is round
}
`;
// Is the sun over the ridges? The picture knows how high the land stands in eight directions
const SKYLINE = /* glsl */ `
uniform sampler2D uLandShape;
float landRidge(vec2 at, float k) {
  float v = 0.5 + (mod(k, 8.0) + clamp(at.y * 128.0, 0.5, 127.5) / 128.0) * 0.0625;
  float s = textureLod(uLandShape, vec2(at.x, v), 0.0).r;
  return s * s;
}
float landSunlit(vec2 at, vec3 sun) {
  float k = fract(atan(sun.z, sun.x) / 6.283185307 + 1.0) * 8.0, high = asin(clamp(sun.y, 0.0, 1.0));
  return smoothstep(-0.014, 0.024, high - mix(landRidge(at, floor(k)), landRidge(at, floor(k) + 1.0), fract(k)));
}
`;

// Banks of mist that hang on the slopes after rain and in the early morning. at: share of the circle, high and out in metres
const MIST = /* glsl */ `
uniform float uMist;
uniform sampler2D uGrain;
float landMist(float at, float high, float out_) {
  if (uMist < 0.01) return 0.0;
  float slow = textureLod(uGrain, vec2(at * 3.0, 0.21), 2.0).r, bank = textureLod(uGrain, vec2(at * 8.0, 0.63 + high / 1900.0), 1.0).r, wisp = textureLod(uGrain, vec2(at * 26.0, high / 210.0), 0.0).r;
  float mid = 26.0 + 300.0 * max(slow - 0.32, 0.0), thick = 16.0 + 44.0 * wisp, off = (high + (wisp - 0.5) * 26.0 - mid) / thick;
  return uMist * 0.85 * exp(-off * off) * smoothstep(0.33, 0.60, bank + 0.45 * (wisp - 0.5)) * smoothstep(650.0, 1500.0, out_) * smoothstep(9000.0, 5000.0, out_);
}
`;

function landMaterial(kind, key, uniforms, vertex, color, more = {}) {
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0, envMapIntensity: 0.4, ...more });
  mat.customProgramCacheKey = () => `land_${kind}_${key}`;
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\n${POLAR}${vertex.head}`)
      .replace("#include <beginnormal_vertex>", "vec3 objectNormal = vec3(0.0, 1.0, 0.0);")
      .replace("#include <begin_vertex>", vertex.body)
      .replace("#include <project_vertex>", `#include <project_vertex>\n${EYE}`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${color.head}`)
      .replace("#include <color_fragment>", color.body)
      .replace("#include <normal_fragment_maps>", "normal = normalize((viewMatrix * vec4(landN, 0.0)).xyz);");
    applyWorldAtmosphere(shader, { cloudShadows: true, dualCascade: false, aerialPerspective: true, circuitLight: false, cloudStrength: 0.76 });
    // Under a closed sky the clouds above the horizon are darker than the air at its foot: a ridge must not shine before them.
    // Not in rain that ends the sight before the ridge: there it is gone into the sky, and no dark shape is left of it
    shader.fragmentShader = shader.fragmentShader
      .replace(/(vec3 atmoHazeCol = airToward\([^;]*;)/g, "$1\n  atmoHazeCol *= 1.0 - 0.36 * (1.0 - clamp(uSunDisc, 0.0, 1.0)) * smoothstep(0.0, 0.055, atmoToFrag.y / max(atmoDist, 1.0)) * clamp(2.0 - uAir.x * 3000.0, 0.0, 1.0);")
      .replace(/(atmoCloudVis\( vAtmoWorldPos, [\d.]+ \))/, "$1 * landSun")
      .replace("#include <lights_fragment_end>", `#include <lights_fragment_end>${color.head.includes("landLamps") ? "\n        totalEmissiveRadiance += landLamps;" : ""}
        reflectedLight.indirectDiffuse *= landShade;
        // Woods, meadows and broken rock have no gloss. The engine's rough surface shines white where the sun stands behind it
        reflectedLight.directSpecular = reflectedLight.indirectSpecular = vec3(0.0);`);
    if (color.mist) shader.fragmentShader = shader.fragmentShader.replace("vec3 atmoClear = airThrough", `gl_FragColor.rgb = mix(gl_FragColor.rgb, atmoHazeCol * 0.94, ${color.mist});\n  vec3 atmoClear = airThrough`);
  };
  return mat;
}

// The photographs lie on the land as the circuit sees it: sideways round the circle, upward by height. The number of
// pictures round the circle doubles with the distance, so that their grain always fits the eye and the circle closes.
const LOOK = /* glsl */ `
vec4 landLook(sampler2D look, float around, float up, float size, vec2 lean, out float relief) {
  // lean: toward the sun, sideways and up. Bright places stand out a little, and so one side of them is lit
  float k = log2(max(vLand.z, 200.0) * 6.2831853 / (size * 8.0)), n = 8.0 * exp2(floor(k)), mixed = smoothstep(0.32, 0.68, fract(k));
  vec2 dx = vec2(dFdx(around), dFdx(up)), dy = vec2(dFdy(around), dFdy(up)), near = vec2(n, 1.0), far = vec2(2.0 * n, 1.0), at = vec2(around, up);
  lean = clamp(lean * 0.010, -0.010, 0.010);
  vec4 a = textureGrad(look, at * near, dx * near, dy * near), b = textureGrad(look, at * far, dx * far, dy * far);
  float a1 = textureGrad(look, at * near + lean, dx * near, dy * near).r, b1 = textureGrad(look, at * far + lean, dx * far, dy * far).r;
  relief = mix(a.r - a1, b.r - b1, mixed);
  return mix(a, b, mixed);
}
`;
const WOODS = /* glsl */ `
    float wood = smoothstep(0.066, 0.046, dot(tone, vec3(0.3, 0.6, 0.1))) * smoothstep(0.80, 0.62, tone.b / max(tone.g, 0.001));
    float bump;
    float crowns = landLook(uCanopy, vLand.x, (vLand.w + 0.05 * vLand.z) / 150.0, 150.0, sunLean, bump).r;
    crowns *= crowns;
    // Trees shade themselves: against the sun one looks at their dark side
    float backlit = smoothstep(0.35, -0.75, dot(sunAt, -aim3));
    tone *= mix(1.0, clamp(crowns / 0.18 + bump * 5.0, 0.12, 2.6), wood * 0.85);
    landSun *= mix(1.0, 1.10 - 0.62 * backlit, wood);
    landShade *= mix(1.0, 0.72, wood);`;
const ROCK = {
  // Beds of sandstone, the same ones at the same height all round
  moab: /* glsl */ `
    float wall = smoothstep(0.95, 0.80, landN.y), warp = texture2D(uGrain, vec2(vLand.x * 32.0, vLand.w / 700.0)).r;
    float bedY = vLand.w + (warp - 0.5) * 16.0, bump;
    vec3 rock = landLook(uWall, vLand.x, bedY / 240.0, 240.0, sunLean, bump).rgb;
    float bed = texture2D(uGrain, vec2(0.37, bedY / 1100.0)).r;
    rock = mix(vec3(dot(rock, vec3(0.3, 0.6, 0.1))) * vec3(1.62, 1.02, 0.70), rock, 0.35) * vec3(1.22, 1.30, 1.30) * (0.55 + 0.90 * bed) * (1.0 + clamp(bump * 2.4, -0.45, 0.45));
    tone = mix(tone, rock, wall);`,
  alpine: /* glsl */ `
    float bare = smoothstep(0.66, 0.84, tone.b / max(tone.g, 0.001)), steep = smoothstep(0.93, 0.78, landN.y), snow = smoothstep(0.35, 0.60, tone.b), bump;
    // The beds dip, so they cross the faces of a mountain instead of running round it like lines of height
    float dip = vLand.w + dot(aim3.xz, vec2(0.10, 0.07)) * vLand.z;
    vec3 rock = landLook(uWall, vLand.x, dip / 420.0, 420.0, sunLean, bump).rgb;
    float chip = texture2D(uGrain, vec2(vLand.x * 128.0, vLand.w / 240.0)).r, big = texture2D(uGrain, vec2(vLand.x * 12.0, dip / 1900.0)).r;
    rock *= dot(tone, vec3(0.3, 0.6, 0.1)) * 3.9 * (0.72 + 0.56 * big) * (1.0 + clamp(bump * 2.6, -0.5, 0.5));
    tone = mix(tone * mix(1.0, 0.72 + 0.56 * chip, bare), rock, bare * steep * (1.0 - snow));`,
  eifel: "",
};

// Farms, villages and a road far out, as the night shows them: single lamps on level ground, more of them where a
// village lies. The ground draws them itself, one to a cell of its own net, and none is ever smaller than the picture
// can hold: a lamp too far to fill a dot is spread over the dot and keeps its light.
const LAND_LIGHTS = { moab: "0.3", alpine: "1.0", eifel: "0.8" };
const LIGHTS = /* glsl */ `
vec3 landLamps = vec3(0.0);
vec3 landLights(vec4 land, float level, float many) {
  float out_ = max(land.z, 300.0);
  vec2 at = vec2(land.x * 420.0, log(out_) * 66.85), cell = floor(at), in_ = at - cell, wide = fwidth(at);
  vec3 rnd = fract(sin(vec3(dot(cell, vec2(127.1, 311.7)), dot(cell, vec2(269.5, 183.3)), dot(cell, vec2(419.2, 371.9)))) * 43758.5453);
  // villages: where a slow pattern runs high, and only on ground a house can stand on
  float town = smoothstep(0.60, 0.80, texture2D(uGrain, vec2(land.x * 5.0, log(out_) * 0.8)).r);
  float lit = step(1.0 - many * (0.005 + 0.34 * town * town), rnd.z) * smoothstep(0.90, 0.97, level) * smoothstep(500.0, 800.0, land.z);
  vec2 off = in_ - 0.25 - 0.5 * rnd.xy;
  // round in the picture, not on the ground: seen flat, a round patch of ground is a dash
  vec2 dot_ = max(vec2(0.07), 0.75 * wide);
  float far = length(off / dot_);
  float glow = exp(-far * far * 2.2) * min(1.0, 0.0147 / (dot_.x * dot_.y) + 0.10) * smoothstep(1.4, 0.5, max(wide.x, wide.y)) * (0.35 + 1.1 * fract(rnd.z * 17.0));

  vec3 lamp = rnd.x > 0.72 ? vec3(0.80, 0.90, 1.0) : mix(vec3(1.0, 0.56, 0.20), vec3(1.0, 0.74, 0.42), rnd.y);
  return lamp * (lit * glow * 5.5 * smoothstep(0.3, 0.75, uNightDarken) * (0.82 + 0.18 * sin(uCloudTime * (2.0 + 5.0 * rnd.y) + rnd.x * 40.0)));
}
`;

/** The ground out to the last ridge. */
function groundMesh(gis, shared, order, seen) {
  const { place, index, head } = gis.land, count = index.length, geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(place, 4, true));
  const twice = new index.constructor(count * 2);
  twice.set(index);
  twice.set(index, count);
  geo.setIndex(new THREE.BufferAttribute(twice, 1));
  geo.setDrawRange(0, count);
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 2e4);
  geo.userData.faces = count / 3;
  const mat = landMaterial("ground", gis.site, {
    ...shared, uLandColor: { value: gis.color }, uGrain: { value: grainTexture() }, uCanopy: { value: gis.canopy }, uWall: { value: gis.wall }, uStep: { value: new THREE.Vector2(65535 / head.step, 0.5 / head.columns) },
  }, {
    head: "uniform vec2 uStep;\nvarying vec4 vLand;",
    body: `
      float landV = (position.y * 1023.0 + 0.5) / 1024.0;
      float landU = position.x * uStep.x + uStep.y;
      vec3 transformed = landAt(landU, landV, position.z);
      vLand = vec4(landU, landV, uLandR.x * exp(landV * uLandR.y), transformed.y);`,
  }, {
head: `${SKYLINE}uniform sampler2D uLandColor;\nuniform sampler2D uCanopy;\nuniform sampler2D uWall;\nuniform mat3 uLandTurn;\nuniform vec3 uLandGain;\nuniform float uWetness;\nvarying vec4 vLand;${LOOK}${MIST}${LIGHTS}`,
    mist: "landMist(vLand.x, vLand.w, vLand.z)",
    body: `
      vec3 tone = texture2D(uLandColor, vLand.xy).rgb * mix(uLandGain, vec3(0.94), smoothstep(0.04, 0.36, vLand.y));
      float landHalf = clamp(vLand.y, 0.001, 0.999) * 0.25;
      vec2 landNxz = (vec2(texture2D(uLandShape, vec2(vLand.x, landHalf)).r, texture2D(uLandShape, vec2(vLand.x, landHalf + 0.25)).r) - 0.50196) * 2.0;
      vec3 landN = vec3(landNxz.x, sqrt(max(1.0 - dot(landNxz, landNxz), 0.04)), landNxz.y);
      float turn = vLand.x * 6.2831853;
      vec3 aim3 = vec3(cos(turn), 0.0, sin(turn)), sunAt = uLandTurn * uSunDir;
      vec2 sunLean = vec2(dot(sunAt, vec3(-aim3.z, 0.0, aim3.x)), sunAt.y * 0.8);
      float landSun = landSunlit(vLand.xy, sunAt);
      float landShade = 0.55 + 0.45 * landN.y;
      ${gis.canopy ? WOODS : ""}
      ${(gis.wall && ROCK[gis.site] || "").replace(gis.canopy ? ", bump;" : "#", gis.canopy ? ";" : "#")}
      landN = normalize(landN * uLandTurn);
      diffuseColor.rgb = tone * (1.0 - 0.28 * uWetness);
      landLamps = landLights(vLand, landN.y, ${LAND_LIGHTS[gis.site] ?? 1});
      // No night is black: the circuit's own glow and the sky's lie on the land, most on level ground and near by.
      // Without it the far lamps hang in nothing
      landLamps += diffuseColor.rgb * (smoothstep(0.3, 0.75, uNightDarken) * (0.03 + 0.05 * exp(-vLand.z / 600.0)) * (0.25 + 0.75 * landN.y * landN.y));`,
  });
  const mesh = new THREE.Mesh(geo, mat), S = head.sector, arcs = S.length - 1;
  mesh.name = `Land (${gis.site})`;
  mesh.renderOrder = order;
  // Only the arc a camera looks at is drawn: one run of triangles, across the seam if need be
  mesh.onBeforeRender = (_r, scene, camera) => {
    if (scene?.userData?.apexPrewarm) return geo.setDrawRange(0, count);
    const [first, n] = seen(mesh, camera);
    if (n >= arcs) geo.setDrawRange(0, count);
    else {
      const from = S[first] * 3, last = first + n, to = last <= arcs ? S[last] * 3 : count + S[last - arcs] * 3;
      geo.setDrawRange(from, Math.max(0, to - from));
    }
  };
  return mesh;
}

/** Which of `arcs` equal sectors round the circuit a camera can see: [first, how many]. Remembers its last answer. */
function arcTest(arcs, inner) {
  const p = new THREE.Vector3(), out = [0, 0], see = new Uint8Array(arcs), last = new Float64Array(16);
  const frustum = new THREE.Frustum(), clip = new THREE.Matrix4(), boxes = [];
  for (let k = 0; k < arcs; k++) for (const [r0, r1, high] of [[inner - 5, inner + 900, 900], [inner + 900, inner + 3500, 1500], [inner + 3500, inner + 18000, 2400]]) {
    const box = new THREE.Box3();
    for (let i = 0; i <= 6; i++) for (const r of [r0, r1]) for (const y of [-430, high]) {
      const a = ((k + i / 6) / arcs) * Math.PI * 2;
      box.expandByPoint(p.set(Math.cos(a) * r, y, Math.sin(a) * r));
    }
    boxes.push(box);
  }
  return (mesh, camera) => {
    clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(mesh.matrixWorld);
    let same = true;
    for (let i = 0; i < 16; i++) if (last[i] !== clip.elements[i]) { same = false; last[i] = clip.elements[i]; }
    if (same) return out;
    frustum.setFromProjectionMatrix(clip);
    frustum.planes[4].normal.set(0, 0, 0); // the far plane does not count
    frustum.planes[4].constant = 1;
    let n = 0;
    for (let k = 0; k < arcs; k++) n += see[k] = frustum.intersectsBox(boxes[k * 3]) || frustum.intersectsBox(boxes[k * 3 + 1]) || frustum.intersectsBox(boxes[k * 3 + 2]) ? 1 : 0;
    let gap = 0, after = 0; // everything but the longest run out of view
    for (let k = 0; k < arcs && n < arcs; k++) {
      let g = 0;
      while (g < arcs && !see[(k + g) % arcs]) g++;
      if (g > gap) { gap = g; after = (k + g) % arcs; }
    }
    out[0] = after;
    out[1] = arcs - gap;
    return out;
  };
}

/** Rows of trees: a picture of some twenty trees each, far ones first so that their edges can be blended. */
function treeRows(gis, shared, order, seen) {
  const { rows, head } = gis.land, meshes = [], S = head.rowSector, arcs = S.length - 1;
  const corner = new THREE.BufferAttribute(new Float32Array([-0.5, 0, 0, 0.5, 0, 0, -0.5, 1, 0, 0.5, 1, 0]), 3);
  const quad = new THREE.BufferAttribute(new Uint16Array([0, 1, 2, 2, 1, 3]), 1);
  const keep = { value: 1 };
  const mat = landMaterial("trees", "1", { ...shared, uTrees: { value: gis.trees }, uGrain: { value: grainTexture() }, uKeep: keep }, {
    head: `${SKYLINE}attribute vec4 aSpot;\nattribute vec4 aLook;\nattribute vec4 aHue;\nuniform float uKeep;\nuniform vec3 uSunDir;\nvarying vec2 vTree;\nvarying vec2 vEnd;\nvarying vec3 vTone;\nvarying vec3 vFrom;\nvarying float vLit;\nvarying float vMist;${MIST}`,
    body: `
      float kind = floor(aLook.y * 255.0 + 0.5), broad = mod(floor(kind / 4.0), 2.0), pick = mod(kind, 4.0), flip = kind > 7.5 ? -1.0 : 1.0;
      vec3 foot = landAt(aSpot.x, aSpot.y, aSpot.z), away = normalize(vec3(foot.x, 0.0, foot.z)), along = vec3(-away.z, 0.0, away.x);
      float wide = aLook.z * 63.75, tall = aLook.w * 31.875 * step(aHue.y, uKeep);
      vec3 transformed = foot + along * (position.x * wide) + vec3(0.0, position.y * tall + position.x * wide * (aLook.x * 2.55 - 1.28), 0.0);
      vTree = vec2((pick + broad * 4.0 + 0.5 + position.x * flip * mix(0.62, 0.98, broad)) / 8.0, 1.0 - position.y * 0.995);
      vEnd = vec2(position.x, wide / max(tall * mix(0.35, 0.8, broad), 0.1));
      vec3 sun = uLandTurn * uSunDir;
      float across = dot(sun, along) * flip, facing = -dot(sun, away);
      vFrom = vec3(max(-across, 0.0) + 0.55 * max(facing, 0.0), max(across, 0.0) + 0.55 * max(facing, 0.0), 0.85 * max(sun.y, 0.0) + 0.10);
      vFrom /= vFrom.x + vFrom.y + vFrom.z;
      vMist = landMist(aSpot.x, foot.y, uLandR.x * exp(aSpot.y * uLandR.y));
      // A row gets as much sun as the wood it stands in
      float half01 = clamp(aSpot.y, 0.01, 0.99) * 0.25;
      vec2 lean = (vec2(textureLod(uLandShape, vec2(aSpot.x, half01), 3.0).r, textureLod(uLandShape, vec2(aSpot.x, half01 + 0.25), 3.0).r) - 0.50196) * 2.0;
      vLit = landSunlit(vec2(aSpot.x, aSpot.y), sun) * max(dot(vec3(lean.x, sqrt(max(1.0 - dot(lean, lean), 0.04)), lean.y), sun), 0.0) / max(uSunDir.y, 0.05);
      vTone = mix(vec3(0.026, 0.040, 0.019), vec3(0.042, 0.063, 0.021), broad) * (0.76 + 0.48 * aHue.x) * mix(vec3(1.0), vec3(1.15, 1.04, 0.80), aHue.y * aHue.y * 0.6);`,
  }, {
    head: `uniform sampler2D uTrees;\nuniform vec3 uTreeGain;\nuniform float uWetness;\nvarying vec2 vTree;\nvarying vec2 vEnd;\nvarying vec3 vTone;\nvarying vec3 vFrom;\nvarying float vLit;\nvarying float vMist;`,
    mist: "vMist",
    body: `
      vec4 tree = texture2D(uTrees, vTree);
      float end = clamp((0.5 - abs(vEnd.x)) * vEnd.y, 0.0, 1.0); // the last crown of a row is round, not cut off
      tree.a *= smoothstep(0.0, 0.14, sqrt(end * (2.0 - end)) * 1.14 - 1.0 + vTree.y);
      if (tree.a < 0.03) discard;
      tree.rgb *= tree.rgb;
      vec3 landN = vec3(0.0, 1.0, 0.0);
      float landSun = (0.28 + 0.92 * dot(tree.rgb, vFrom)) * vLit, landShade = 0.28 + 0.84 * tree.b;
      diffuseColor = vec4(vTone * uTreeGain * (1.0 - 0.25 * uWetness), tree.a);`,
  }, { blending: THREE.CustomBlending, side: THREE.DoubleSide });
  for (let k = 0; k < arcs; k++) {
    const from = S[k], n = S[k + 1] - from;
    if (!n) continue;
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute("position", corner);
    geo.setIndex(quad);
    const look = new Uint8Array(n * 4), hue = new Uint8Array(n * 4);
    for (let i = 0; i < n; i++) for (let c = 0; c < 4; c++) {
      look[i * 4 + c] = rows.look[(from + i) * 8 + c];
      hue[i * 4 + c] = rows.look[(from + i) * 8 + 4 + c];
    }
    geo.setAttribute("aSpot", new THREE.InstancedBufferAttribute(rows.spot.slice(from * 4, (from + n) * 4), 4, true));
    geo.setAttribute("aLook", new THREE.InstancedBufferAttribute(look, 4, true));
    geo.setAttribute("aHue", new THREE.InstancedBufferAttribute(hue, 4, true));
    geo.instanceCount = n;
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 2e4);
    geo.userData.faces = n * 2;
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = "Woods on the hills";
    mesh.renderOrder = order;
    mesh.userData.skipProbe = true;
    mesh.onBeforeRender = (_r, scene, camera) => {
      const [first, many] = seen(mesh, camera);
      geo.instanceCount = scene?.userData?.apexPrewarm || (k - first + arcs) % arcs < many ? n : 0;
    };
    meshes.push(mesh);
  }
  return { meshes, keep };
}

const WALLS = [0xe9e4d8, 0xe4dccb, 0xdcd6cc, 0xd9c7a4, 0xe8d9b4, 0xcfc3b4], ROOFS = [0x8d4f3a, 0x7c4434, 0x9a5b42, 0x5f4a40, 0x54504e, 0x6d4236], TIMBER = [0x6d5a48, 0x7a6a58, 0x5d5048];
/** Villages and farms: houses with pitched roofs, barns, a church for every village. Windows glow at night. */
function villageMesh(gis, shared, order) {
  const { houses, head } = gis.land;
  if (!houses.count) return null;
  const pos = [], nor = [], col = [], ix = [], c = new THREE.Color(), span = Math.log(head.r1 / head.r0), inner = shared.uLandR.value.z;
  for (let i = 0; i < houses.count; i++) {
    const a = (houses.spot[i * 4] / 65535) * Math.PI * 2, r = head.r0 * (Math.exp((houses.spot[i * 4 + 1] / 65535) * span) - 1) + inner, y = houses.spot[i * 4 + 2] / 20 - 500 - r * r / 1.48e7;
    const [turn, kind, size, seed] = houses.look.subarray(i * 8, i * 8 + 4), t = (turn / 255) * Math.PI * 2, ct = Math.cos(t), st = Math.sin(t), s = size / 100, u = seed / 255;
    const x0 = Math.cos(a) * r, z0 = Math.sin(a) * r;
    const face = (pts, n, hex, glow = 0) => {
      const v = pos.length / 3;
      c.set(hex);
      for (const [px, py, pz] of pts) {
        pos.push(x0 + (px * ct - pz * st) * s, y + py * s, z0 + (px * st + pz * ct) * s);
        nor.push((n[0] * ct - n[2] * st) * 127, n[1] * 127, (n[0] * st + n[2] * ct) * 127, 0);
        col.push(c.r * 255, c.g * 255, c.b * 255, glow * 255);
      }
      ix.push(v, v + 1, v + 2);
      if (pts.length > 3) ix.push(v, v + 2, v + 3);
    };
    const block = (hw, hd, eave, ridge, wall, roof, ox = 0, lamps = 0) => {
      const L = ox - hw, R = ox + hw, B = -2, o = 0.45, e = eave - 0.25, up = hd / Math.hypot(hd, ridge - eave), out = (ridge - eave) / Math.hypot(hd, ridge - eave);
      for (const q of [-1, 1]) {
        const z = hd * q, ends = q > 0 ? [[L, B, z], [R, B, z], [R, eave, z], [L, eave, z]] : [[R, B, z], [L, B, z], [L, eave, z], [R, eave, z]];
        face(ends, [0, 0, q], wall);
        const x = q > 0 ? R : L;
        face(q > 0 ? [[x, B, hd], [x, B, -hd], [x, eave, -hd], [x, eave, hd]] : [[x, B, -hd], [x, B, hd], [x, eave, hd], [x, eave, -hd]], [q, 0, 0], wall);
        face(q > 0 ? [[x, eave, hd], [x, eave, -hd], [x, ridge, 0]] : [[x, eave, -hd], [x, eave, hd], [x, ridge, 0]], [q, 0, 0], wall);
        const lo = z * 1.10, l = L - o, rr = R + o;
        face(q > 0 ? [[l, e, lo], [rr, e, lo], [rr, ridge, 0], [l, ridge, 0]] : [[rr, e, lo], [l, e, lo], [l, ridge, 0], [rr, ridge, 0]], [0, up, out * q], roof);
        for (let k = 0; k < lamps; k++) {
          const wx = ox + hw * (k * 2 - lamps + 1) / lamps * 0.62, wy = eave * (0.30 + 0.34 * (k % 2)), h = 0.62, zz = z * 1.004 + 0.06 * q, lit = (seed * 7 + k * 31 + (q > 0 ? 13 : 0)) % 10 < 5 ? 1 : 0;
          face([[wx - h * q, wy, zz], [wx + h * q, wy, zz], [wx + h * q, wy + 1.3, zz], [wx - h * q, wy + 1.3, zz]], [0, 0, q], 0x3a3f45, lit);
        }
      }
    };
    if (kind === 2) {
      block(9.5, 5, 7.5, 13, 0xe6dfcf, 0x5c4a42, 4, 3);
      block(2.6, 2.6, 19, 20, 0xe6dfcf, 0x4f4742, -8);
      for (let k = 0; k < 4; k++) {
        const p = k * Math.PI / 2 + Math.PI / 4, q = p + Math.PI / 2, m = p + Math.PI / 4;
        face([[-8 + Math.cos(q) * 4.1, 18.8, Math.sin(q) * 4.1], [-8 + Math.cos(p) * 4.1, 18.8, Math.sin(p) * 4.1], [-8, 33, 0]], [Math.cos(m) * 0.96, 0.2, Math.sin(m) * 0.96], 0x4c4644);
      }
    } else if (kind === 1) block(10 + 5 * u, 5.2 + u, 4.6, 9.2, u < 0.6 ? TIMBER[seed % 3] : WALLS[seed % 6], ROOFS[(seed >> 2) % 6]);
    else block(5 + 1.8 * u, 4.2 + ((seed * 3) % 7) * 0.12, 4.4 + ((seed >> 3) % 3) * 0.8, 9 + ((seed >> 1) % 4) * 0.5, WALLS[seed % 6], ROOFS[(seed >> 2) % 6], 0, 2);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("aFace", new THREE.BufferAttribute(new Int8Array(nor), 4, true));
  geo.setAttribute("aPaint", new THREE.BufferAttribute(new Uint8Array(col), 4, true));
  geo.setIndex(pos.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(ix, 1) : new THREE.Uint16BufferAttribute(ix, 1));
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 2e4);
  const mat = landMaterial("houses", "1", shared, {
    head: "attribute vec4 aFace;\nattribute vec4 aPaint;\nvarying vec3 vFace;\nvarying vec4 vPaint;\nvarying vec2 vSpot;",
    body: `
      vec3 transformed = position;
      vFace = aFace.xyz;
      vPaint = aPaint;
      vSpot = vec2(fract(atan(position.z, position.x) / 6.283185307 + 1.0), log(max(length(position.xz) - uLandR.z + uLandR.x, uLandR.x) / uLandR.x) / uLandR.y);`,
  }, {
    head: `${SKYLINE}uniform mat3 uLandTurn;\nvarying vec3 vFace;\nvarying vec4 vPaint;\nvarying vec2 vSpot;`,
    body: `
      vec3 landN = normalize(normalize(vFace) * uLandTurn);
      float landSun = landSunlit(vSpot, uLandTurn * uSunDir), landShade = 0.8;
      diffuseColor.rgb = vPaint.rgb * 0.86;
      totalEmissiveRadiance += vec3(1.0, 0.62, 0.26) * (vPaint.a * 3.2 * uNightDarken);`,
  }, { side: THREE.DoubleSide });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = "Villages";
  mesh.renderOrder = order;
  mesh.userData.skipProbe = true;
  return mesh;
}

/** Puts everything drawn so far, except the open sky, just in front of the far plane. */
function depthCurtain(order) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  const mesh = new THREE.Mesh(geo, new THREE.ShaderMaterial({
    vertexShader: "void main() { gl_Position = vec4(position.xy, 1.0 - 6.0e-7, 1.0); }", fragmentShader: "void main() { gl_FragColor = vec4(0.0); }",
    colorWrite: false, depthWrite: true, depthFunc: THREE.GreaterDepth, side: THREE.DoubleSide, // a mirrored landscape turns it round
  }));
  mesh.name = "Land depth";
  mesh.renderOrder = order;
  mesh.frustumCulled = false;
  return mesh;
}

/**
 * The whole landscape as one group for `ambience`. gis: what loadLand gives. Its userData.setDetail(level) thins the
 * woods on "low".
 */
export function buildHills({ gis, cx, cz, groundY, pose }) {
  const group = new THREE.Group(), { head } = gis.land, turn = new THREE.Matrix3();
  const c = Math.cos(pose.turn), s = Math.sin(pose.turn), m = pose.mirror;
  // world = turn * mirror * land, so land = transpose(world)
  turn.set(c, 0, -s, 0, 1, 0, s * m, 0, c * m);
  const shared = {
    uLandR: { value: new THREE.Vector4(head.r0, Math.log(head.r1 / head.r0), pose.inner, groundY) }, uLandTurn: { value: turn }, uLandShape: { value: gis.shape },
    uLandGain: { value: new THREE.Vector3(...[0, 1, 2].map((c) => (SEAM[gis.site] ?? SEAM.eifel)[0][c] / head.rim[c])) }, uTreeGain: { value: new THREE.Vector3(1, 1, 1) }, uWetness: WORLD_ATMO.uWetness, uSunDir: WORLD_ATMO.uSunDir, uMist: WORLD_ATMO.uMist,
  };
  group.name = "Hills";
  group.position.set(cx, groundY - 0.02, cz);
  group.rotation.y = pose.turn;
  group.scale.z = m;
  const seen = arcTest(head.sector.length - 1, pose.inner);
  const rows = treeRows(gis, shared, LAND_ORDER + 2, seen), village = villageMesh(gis, shared, LAND_ORDER + 1);
  const parts = [groundMesh(gis, shared, LAND_ORDER, seen), ...(village ? [village] : []), ...rows.meshes, depthCurtain(LAND_ORDER + 3)];
  for (const o of parts) {
    o.castShadow = o.receiveShadow = false;
    o.userData.skipShadowCast = true;
    group.add(o);
  }
  group.userData.setDetail = (level) => { rows.keep.value = level === "low" ? 0.6 : 1; };
  return group;
}
