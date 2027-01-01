// Draws the town that city-layout.js planned around a street circuit.
//
// All houses share one material. Windows, shop fronts, timber frames and shutters are worked out per pixel
// from the place on the wall, so a house needs only a few dozen triangles. Paving is the terrain's own
// triangles once more, coloured from a small map of the town that also holds the light of the street lamps.
import * as THREE from "../vendor/three.module.js";
import { applyWorldAtmosphere, atmoCacheKey, LAMP_WET_PARS, lampsOnWetPaving } from "./lighting.js";
import { heightsOf } from "./city-layout.js";
import { windowPeople } from "./people-near.js";

const ATMO = {
  cloudShadows: true, dualCascade: true, aerialPerspective: true, wetSurface: true,
  cloudStrength: 0.62, farFadeStart: 145.0, farFadeEnd: 215.0,
};
const SINK = [120, 190];  // m: over this distance what sticks out of a house draws back into its walls, so nothing pops up
const DETAIL_CELL = 220; // m

// Surface textures, in the order of the layers of the texture array
const RENDER = 0, BRICK = 1, BOARDS = 2, STONE = 3, PANEL = 4, ADOBE = 5, METAL = 6, TILE = 7, SLATE = 8, GRAVEL = 9, PAVERS = 10, SETTS = 11, ASPHALT = 12;
const LAYERS = 13;
const TEX = 256;
// What the shader does with a face
const FACADE = 0, ROOF = 85, PLAIN = 170, CLOTH = 255;
// Facade flags
const SHOP = 1, BEAMS = 2, SHUTTERS = 4, BLIND = 8, DOOR = 16, GLOW = 32, TEXT = 64;
const NO_DOOR = 15; // in place of the bay the door is in
// Window styles: [bay width, half width, sill, head]
const STYLES = [
  [2.55, 0.55, 0.85, 2.35], // 0 casement
  [3.4, 0.98, 0.72, 2.32], // 1 modern flat
  [2.9, 1.3, 0.8, 2.9], // 2 office
  [3.1, 0.48, 0.92, 2.15], // 3 desert house
  [4.4, 0.62, 2.2, 6.4], // 4 church
  [6.2, 2.1, 0, 4.3], // 5 shed
  [5.2, 2.45, 1.12, 2.72], // 6 car park
  [3.3, 1.28, 0.06, 2.5], // 7 loggia
  [3.0, 0.62, 0.62, 2.75], // 8 town hall
];
const baysOf = (len, style) => Math.max(1, Math.floor(len / STYLES[style][0] + 0.5));

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const prng = (seed) => {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

// ------------------------------------------- Textures

/** Noise that repeats every `per` cells. */
function tileNoise(x, y, per, seed) {
  const xi = Math.floor(x), yi = Math.floor(y), u = x - xi, v = y - yi;
  const h = (a, b) => {
    let n = Math.imul(((a % per) + per) % per, 374761393) + Math.imul(((b % per) + per) % per, 668265263) + Math.imul(seed, 1274126177);
    n = Math.imul(n ^ (n >>> 13), 1274126177);
    return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
  };
  const s = u * u * (3 - 2 * u), t = v * v * (3 - 2 * v);
  return (h(xi, yi) * (1 - s) + h(xi + 1, yi) * s) * (1 - t) + (h(xi, yi + 1) * (1 - s) + h(xi + 1, yi + 1) * s) * t;
}

/** One 2.56 m tile of a surface: fills h (height, mm-like units) and c (r, g, b, roughness 0..1). */
function paintLayer(layer, h, c) {
  const N = TEX;
  const cell = (a, b, k) => { let n = Math.imul(a + 7, 374761393) ^ Math.imul(b + 3, 668265263) ^ Math.imul(k + 1, 1274126177); n = Math.imul(n ^ (n >>> 15), 2246822519); return ((n ^ (n >>> 13)) >>> 0) / 4294967296; };
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const k = j * N + i, u = i / N, v = j / N;
      const fine = tileNoise(u * 64, v * 64, 64, layer), mid = tileNoise(u * 16, v * 16, 16, layer + 20), big = tileNoise(u * 4, v * 4, 4, layer + 40);
      let r = 0.8, g = 0.8, b = 0.8, rough = 0.92, z = 0;
      if (layer === RENDER) {
        const t = 0.74 + 0.07 * fine + 0.05 * mid + 0.05 * big; r = t; g = t * 0.995; b = t * 0.98; z = fine * 0.9 + mid * 0.5;
      } else if (layer === ADOBE) {
        const t = 0.68 + 0.08 * fine + 0.1 * mid + 0.09 * big; r = t; g = t * 0.985; b = t * 0.96; z = mid * 3.2 + big * 5 + fine * 0.8;
      } else if (layer === BRICK) {
        const row = Math.floor(v * 32), x = u * 10 + (row & 1) * 0.5, col = Math.floor(x) % 10, fx = x - Math.floor(x), fy = v * 32 - row;
        const joint = Math.min(fx, 1 - fx) < 0.035 || Math.min(fy, 1 - fy) < 0.11, q = cell(col, row, 1);
        const t = 0.6 + 0.24 * q + 0.08 * fine;
        if (joint) { r = 0.78; g = 0.76; b = 0.72; } else { r = t; g = t * (0.92 + 0.08 * q); b = t * (0.9 + 0.08 * q); }
        z = joint ? 0 : 3 + fine * 0.8;
      } else if (layer === BOARDS) {
        const row = Math.floor(v * 16), fy = v * 16 - row, q = cell(0, row, 2), grain = tileNoise(u * 6, v * 128, 128, 9);
        const gap = fy < 0.07 || (Math.abs(((u + q) % 1) - 0.5) < 0.004);
        const t = gap ? 0.3 : 0.6 + 0.2 * q + 0.16 * grain; r = t; g = t * 0.97; b = t * 0.93; z = gap ? 0 : 3 + fy * 1.4 + grain * 0.7; rough = 0.84;
      } else if (layer === STONE) {
        const row = Math.floor(v * 8), wide = 5 + (row % 3), x = u * wide + cell(1, row, 3), col = Math.floor(x) % wide, fx = x - Math.floor(x), fy = v * 8 - row;
        const e = Math.min(Math.min(fx, 1 - fx) * 2.56 / wide, Math.min(fy, 1 - fy) * 0.32) + (mid - 0.5) * 0.012, joint = e < 0.012, q = cell(col, row, 4);
        const t = 0.6 + 0.2 * q + 0.1 * mid + 0.06 * fine; r = joint ? 0.52 : t; g = joint ? 0.51 : t * 0.985; b = joint ? 0.48 : t * 0.95; z = joint ? 0 : 3 + Math.min(e, 0.05) * 50 + mid * 1.6;
      } else if (layer === PANEL) {
        const e = Math.min(Math.min(u, 1 - u), Math.min(v, 1 - v)) * 2.56, joint = e < 0.012;
        const t = joint ? 0.42 : 0.74 + 0.05 * fine + 0.06 * big + 0.04 * mid; r = t; g = t; b = t * 0.985; z = joint ? 0 : 2 + fine * 0.3; rough = 0.8;
      } else if (layer === METAL) {
        const w = 0.5 + 0.5 * Math.sin(u * Math.PI * 2 * 16), streak = tileNoise(u * 32, v * 3, 32, 5);
        const t = 0.66 + 0.1 * w + 0.12 * streak; r = t; g = t; b = t; z = w * 7; rough = 0.52;
      } else if (layer === TILE) {
        const row = Math.floor(v * 8), fy = v * 8 - row, x = u * 12, col = Math.floor(x), fx = x - col, w = Math.sin(fx * Math.PI), q = cell(col, row, 6);
        const t = (0.5 + 0.22 * q + 0.1 * mid) * (0.7 + 0.3 * w) * (fy > 0.93 ? 0.62 : 1); r = t * 1.05; g = t * 0.97; b = t * 0.92; z = w * 9 - fy * 5; rough = 0.86;
      } else if (layer === SLATE) {
        const row = Math.floor(v * 16), fy = v * 16 - row, x = u * 10 + (row & 1) * 0.5, col = Math.floor(x) % 10, fx = x - Math.floor(x), q = cell(col, row, 7);
        const joint = Math.min(fx, 1 - fx) < 0.03 || fy > 0.92;
        const t = joint ? 0.42 : 0.62 + 0.24 * q + 0.08 * fine; r = t; g = t; b = t * 1.01; z = joint ? 0 : 3.4 - fy * 2 + q; rough = 0.66;
      } else if (layer === GRAVEL) {
        const t = 0.56 + 0.26 * fine + 0.1 * big; r = t; g = t * 0.99; b = t * 0.96; z = fine * 3;
      } else if (layer === PAVERS) {
        const row = Math.floor(v * 8), x = u * 4 + (row & 1) * 0.5, col = Math.floor(x) % 4, fx = x - Math.floor(x), fy = v * 8 - row;
        const joint = Math.min(fx, 1 - fx) < 0.011 || Math.min(fy, 1 - fy) < 0.022, q = cell(col, row, 8);
        const t = joint ? 0.4 : 0.66 + 0.11 * q + 0.07 * mid + 0.06 * fine; r = t; g = t * 0.99; b = t * 0.965; z = joint ? 0 : 2.4 + fine * 0.5; rough = 0.88;
      } else if (layer === SETTS) {
        const row = Math.floor(v * 20), x = u * 20 + (row & 1) * 0.5, col = Math.floor(x) % 20, fx = x - Math.floor(x) - 0.5, fy = v * 20 - row - 0.5;
        const e = 0.5 - Math.max(Math.abs(fx), Math.abs(fy)), joint = e < 0.07, q = cell(col, row, 9);
        const t = joint ? 0.36 : 0.52 + 0.28 * q + 0.08 * fine; r = t; g = t * 0.985; b = t * 0.96; z = Math.min(e, 0.3) * 14; rough = 0.8;
      } else {
        const t = 0.6 + 0.2 * fine + 0.1 * big + 0.05 * mid; r = t; g = t; b = t * 1.01; z = fine * 2.2; rough = 0.93;
      }
      h[k] = z; c[k * 4] = r; c[k * 4 + 1] = g; c[k * 4 + 2] = b; c[k * 4 + 3] = rough;
    }
  }
}

function surfaceArrays() {
  const N = TEX, albedo = new Uint8Array(N * N * 4 * LAYERS), bump = new Uint8Array(N * N * 4 * LAYERS);
  const h = new Float32Array(N * N), c = new Float32Array(N * N * 4);
  for (let layer = 0; layer < LAYERS; layer++) {
    paintLayer(layer, h, c);
    const base = layer * N * N * 4;
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const k = j * N + i, o = base + k * 4;
        for (let q = 0; q < 4; q++) albedo[o + q] = clamp(c[k * 4 + q] * 255, 0, 255);
        const dx = h[j * N + ((i + 1) % N)] - h[j * N + ((i + N - 1) % N)], dy = h[((j + 1) % N) * N + i] - h[((j + N - 1) % N) * N + i];
        bump[o] = clamp(128 - dx * 14, 0, 255); bump[o + 1] = clamp(128 - dy * 14, 0, 255); bump[o + 2] = 255; bump[o + 3] = 255;
      }
    }
  }
  return [albedo, bump].map((data) => {
    const t = new THREE.DataArrayTexture(data, N, N, LAYERS);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
    t.generateMipmaps = true; t.anisotropy = 8; t.colorSpace = THREE.NoColorSpace; t.needsUpdate = true;
    return t;
  });
}

const SHOPS_ALPINE = ["BÄCKEREI", "METZGEREI", "SPORT ALPIN", "GASTHOF", "APOTHEKE", "BLUMEN", "KAFFEEHAUS", "UHREN & SCHMUCK", "BUCHLADEN", "CAFÉ AM ECK", "FRISEUR", "OPTIK", "SCHUHE", "WEINSTUBE", "MARKTHALLE", "BANKHAUS", "KONDITOREI", "ANTIQUITÄTEN", "FAHRRÄDER", "RATHAUS", "EISDIELE", "MUSIKHAUS", "DROGERIE", "KÄSELADEN"];
const SHOPS_MOAB = ["TRADING POST", "CANYON BOOKS", "DINER", "SALOON", "ROCK SHOP", "GENERAL STORE", "DESERT CAFE", "MOTEL", "OUTFITTERS", "BAKERY", "BIKES & GEAR", "TAQUERIA", "GALLERY", "PHARMACY", "HARDWARE", "TOWN BANK", "BOOTS & HATS", "ICE CREAM", "RECORDS", "TOWN HALL", "BURGERS", "MESA COFFEE", "FLOWERS", "BARBER"];
/** What each of those shops keeps in its windows: 0 tables, 1 bread and cheese, 2 meat, 3 bright cloth, 4 white packets, 5 flowers, 6 books, 7 leather and wood, 8 all sorts. */
const TRADE_ALPINE = [1, 2, 3, 0, 4, 5, 0, 7, 6, 0, 0, 4, 7, 0, 8, 0, 1, 7, 3, 0, 0, 7, 4, 1], TRADE_MOAB = [7, 6, 0, 0, 7, 8, 0, 0, 3, 1, 3, 0, 0, 4, 7, 0, 7, 0, 6, 0, 0, 0, 5, 0];
export const SHOP_SIGNS = { alpine: [SHOPS_ALPINE, TRADE_ALPINE], moab: [SHOPS_MOAB, TRADE_MOAB] };
const BANNERS = ["GRAND PRIX WEEK", "RACE DAY", "TOWN CIRCUIT", "WELCOME RACERS", "FULL THROTTLE", "TIME TRIAL", "LAP RECORD", "FINAL LAP"];

/** White lettering, two columns of sixteen lines: shops first, banners last. One channel is enough. */
function signTexture(biome) {
  const W = 1024, H = 1024, cv = document.createElement("canvas");
  cv.width = W; cv.height = H;
  const g = cv.getContext?.("2d", { willReadFrequently: true }), data = new Uint8Array(W * H);
  if (g) {
    g.fillStyle = "#000"; g.fillRect(0, 0, W, H);
    g.fillStyle = "#fff"; g.textAlign = "center"; g.textBaseline = "middle";
    const words = [...(biome === "moab" ? SHOPS_MOAB : SHOPS_ALPINE), ...BANNERS];
    words.forEach((w, k) => {
      const x = (k % 2) * 512 + 256, y = Math.floor(k / 2) * 64 + 33;
      g.font = k >= 24 ? "italic 900 46px Arial, sans-serif" : k % 3 === 0 ? "700 40px Georgia, serif" : k % 3 === 1 ? "700 42px Arial, sans-serif" : "600 41px 'Trebuchet MS', sans-serif";
      g.fillText(w, x, y, 480);
    });
    const px = g.getImageData?.(0, 0, W, H).data;
    if (px) for (let k = 0; k < W * H; k++) data[k] = px[(H - 1 - Math.floor(k / W)) * W * 4 + (k % W) * 4];
  }
  const t = new THREE.DataTexture(data, W, H, THREE.RedFormat);
  t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = true; t.anisotropy = 4; t.needsUpdate = true;
  return t;
}

// ------------------------------------------- Shaders

const CITY_FRAG_HEAD = `
precision highp sampler2DArray;
uniform sampler2DArray uCityAlb;
uniform sampler2DArray uCityNrm;
uniform sampler2D uCitySigns;
uniform float uCityTrade[ 24 ];
uniform sampler2D uTownFolk;
uniform sampler2D uTownMap;
uniform vec4 uTownRect;
flat varying vec4 vWall;
flat varying vec4 vLook;
flat varying vec4 vTrimK;
varying vec4 vTint;
varying vec2 vFa;
varying vec3 vCityN;
float cHash( vec3 p ) {
  p = fract( p * vec3( 0.1031, 0.1130, 0.0973 ) + 0.071 );
  p += dot( p, p.yxz + 33.33 );
  return fract( ( p.x + p.y ) * p.z );
}
/** Colour of something for sale, h = 0..1 picks one. */
vec3 cGoods( float trade, float h ) {
  vec3 any = 0.5 + 0.5 * cos( vec3( 0.0, 1.7, 3.1 ) + h * 19.0 );
  if ( trade < 1.5 ) return mix( vec3( 0.46, 0.25, 0.09 ), vec3( 0.74, 0.53, 0.27 ), fract( h * 7.0 ) );
  if ( trade < 2.5 ) return mix( vec3( 0.42, 0.08, 0.07 ), vec3( 0.72, 0.44, 0.38 ), fract( h * 7.0 ) );
  if ( trade < 3.5 ) return any * any * 0.85 + 0.04;
  if ( trade < 4.5 ) return mix( vec3( 0.74, 0.77, 0.76 ), any, 0.22 );
  if ( trade < 5.5 ) return fract( h * 5.0 ) < 0.5 ? vec3( 0.09, 0.27, 0.07 ) : mix( vec3( 0.80, 0.16, 0.24 ), vec3( 0.86, 0.72, 0.18 ), fract( h * 23.0 ) );
  if ( trade < 6.5 ) return any * 0.45 + 0.05;
  if ( trade < 7.5 ) return mix( vec3( 0.14, 0.075, 0.04 ), vec3( 0.46, 0.29, 0.15 ), fract( h * 7.0 ) );
  return mix( vec3( 0.42, 0.38, 0.32 ), any, 0.30 );
}
/** Soft blotches: no edge of a cell ever shows on a wall. */
float cSoft( vec2 p, float seed ) {
  vec2 i = floor( p ), f = p - i;
  f *= f * ( 3.0 - 2.0 * f );
  return mix( mix( cHash( vec3( i, seed ) ), cHash( vec3( i + vec2( 1.0, 0.0 ), seed ) ), f.x ), mix( cHash( vec3( i + vec2( 0.0, 1.0 ), seed ) ), cHash( vec3( i + 1.0, seed ) ), f.x ), f.y );
}
float cBox( float x, float a, float b, float w ) {
  return clamp( ( x - a ) / w + 0.5, 0.0, 1.0 ) * clamp( ( b - x ) / w + 0.5, 0.0, 1.0 );
}
/** Where a ray meets a box round c with half sizes h: distance and the side it met; more than 90 is a miss. */
vec4 cHit( vec3 ro, vec3 inv, vec3 c, vec3 h ) {
  vec3 a = ( c - ro ) * inv, b = abs( inv ) * h, n = a - b, f = a + b;
  float t0 = max( n.x, max( n.y, n.z ) ), t1 = min( f.x, min( f.y, f.z ) );
  return t0 > t1 || t0 < 0.0 ? vec4( 99.0 ) : vec4( t0, step( vec3( t0 ), n ) );
}
vec3 cPaint( float h ) {
  return h < 0.24 ? vec3( 0.62, 0.62, 0.60 ) : h < 0.44 ? vec3( 0.34, 0.35, 0.36 ) : h < 0.62 ? vec3( 0.045, 0.047, 0.052 ) : h < 0.76 ? vec3( 0.055, 0.10, 0.21 ) : h < 0.88 ? vec3( 0.30, 0.035, 0.03 ) : vec3( 0.17, 0.20, 0.15 );
}
float cSign( float idx, vec2 uv, float px ) {
  // uv 0..1 inside one line of the lettering
  if ( uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0 ) return 0.0;
  float col = mod( idx, 2.0 ), row = floor( idx * 0.5 );
  vec2 at = vec2( ( col + uv.x ) * 0.5, 1.0 - ( row + 1.0 - uv.y ) / 16.0 );
  return textureLod( uCitySigns, at, clamp( log2( max( px * 64.0, 1.0 ) ), 0.0, 5.0 ) ).r;
}
`;

const CITY_MAIN = `
vec3 cityN = normalize( vCityN );
vec3 cityR = normalize( vec3( cityN.z, 0.0, -cityN.x ) + vec3( 1e-4, 0.0, 0.0 ) );
vec3 cityB = cross( cityN, cityR );
vec3 cityV = normalize( cameraPosition - vAtmoWorldPos );
float citySurf = vTrimK.a, cityGlass = 0.0;
int cityFl = int( vLook.z + 0.5 );
vec2 cityFw = max( fwidth( vFa ), vec2( 0.004 ) );
vec3 cityTrim = vTrimK.rgb * vTrimK.rgb;
vec3 cityGlow = vec3( 0.0 );
float cityOn = emissive.r;
vec3 citySt = vec3( vFa / 2.56 + vec2( vLook.w * 0.137, 0.0 ), vLook.x );
vec4 cityTex = texture( uCityAlb, citySt );
vec2 cityBump = ( texture( uCityNrm, citySt ).xy - 0.5 ) * 1.7;
vec3 cityAlb = cityTex.rgb * 1.28 * vTint.rgb * vTint.rgb;
float cityRough = cityTex.a, cityAO = 1.0;
if ( citySurf < 0.17 ) {
  float seed = vLook.w, doorBay = floor( vLook.y / 16.0 + 0.01 ), st = vLook.y - doorBay * 16.0;
  float len = vWall.x, hW = vWall.y, gH = vWall.z, fH = max( vWall.w, 0.01 );
  bool shop = ( cityFl & 1 ) != 0, beams = ( cityFl & 2 ) != 0, shutters = ( cityFl & 4 ) != 0, blind = ( cityFl & 8 ) != 0, doorway = ( cityFl & 16 ) != 0;
  vec3 vt = vec3( dot( cityV, cityR ), cityV.y, max( dot( cityV, cityN ), 0.14 ) );
  vec2 slope = clamp( vt.xy / vt.z, vec2( -5.0 ), vec2( 5.0 ) );
  vec2 p = vFa;
  // Weather: dirt from the street, streaks from above, broad blotches
  float blotch = cSoft( p * vec2( 0.36, 0.30 ), seed ), fine = cSoft( p * vec2( 1.9, 1.3 ), seed + 2.0 );
  float streak = cSoft( vec2( p.x * 5.2, p.y * 0.22 ), seed + 5.0 );
  cityAlb *= 0.84 + 0.17 * blotch + 0.07 * fine;
  // splashes from the street climb to knee height, uneven; soot hangs under the eaves in runs
  cityAlb = mix( cityAlb, vec3( 0.16, 0.145, 0.12 ), 0.46 * exp( -max( p.y, 0.0 ) * ( 2.6 - 1.4 * fine ) ) );
  cityAlb *= 1.0 - 0.24 * smoothstep( 0.45, 0.95, streak ) * smoothstep( hW - 1.2 - 2.6 * blotch, hW, p.y );
  // damp climbs from the ground to an uneven line with a pale rim of salt
  float damp = 0.22 + 0.85 * cSoft( vec2( p.x * 0.55, 3.0 ), seed + 13.0 ) + 0.16 * fine;
  cityAlb *= 1.0 - 0.17 * smoothstep( damp + 0.03, damp - 0.22, p.y );
  cityAlb *= 1.0 + 0.10 * exp( -pow( ( p.y - damp - 0.03 ) * 16.0, 2.0 ) );
  // one place where the gutter runs over: a broad dark tongue that frays downward, on half of the walls
  {
    float leakX = ( 0.08 + 0.84 * cHash( vec3( seed, 21.0, floor( len ) ) ) ) * len, leakL = mix( 1.4, 6.0, cHash( vec3( seed, 22.0, floor( len ) ) ) ), dn = hW - p.y;
    float wide = ( 0.16 + 0.10 * dn ) * ( 0.6 + 0.9 * streak ), tongue = exp( -pow( ( p.x - leakX + 0.12 * ( fine - 0.5 ) ) / wide, 2.0 ) ) * smoothstep( leakL, 0.0, dn + 0.9 * streak ) * step( 0.0, dn );
    cityAlb = mix( cityAlb, cityAlb * vec3( 0.50, 0.52, 0.47 ), 0.75 * tongue * step( 0.5, cHash( vec3( seed, 23.0, floor( len ) ) ) ) );
  }
  // new plaster where a crack was filled
  float mend = smoothstep( 0.80, 0.84, cSoft( p * 0.55 + 40.0, seed + 9.0 ) ) * step( vLook.x, 0.5 );
  cityAlb = mix( cityAlb, cityAlb * 1.10 + 0.012, mend );
  cityAO *= 1.0 - 0.34 * smoothstep( hW - 0.75, hW, p.y ) * step( p.y, hW + 0.02 );
  if ( p.y < 0.42 && !shop ) { cityAlb = mix( cityAlb, vec3( 0.17, 0.165, 0.155 ), 0.55 ); }

  float pitch = 2.55, hw = 0.55, y0 = 0.85, y1 = 2.35, dep = 0.17, mull = 1.0;
  bool arch = false;
  if ( st > 7.5 ) { pitch = 3.0; hw = 0.62; y0 = 0.62; y1 = 2.75; dep = 0.24; arch = true; }
  else if ( st > 6.5 ) { pitch = 3.3; hw = 1.28; y0 = 0.06; y1 = 2.5; dep = 1.15; mull = 2.0; }
  else if ( st > 5.5 ) { pitch = 5.2; hw = 2.45; y0 = 1.12; y1 = 2.72; dep = 0.3; mull = 0.0; }
  else if ( st > 4.5 ) { pitch = 6.2; hw = 2.1; y0 = 0.0; y1 = 4.3; dep = 0.2; mull = 0.0; }
  else if ( st > 3.5 ) { pitch = 4.4; hw = 0.62; y0 = 2.2; y1 = 6.4; dep = 0.36; mull = 3.0; arch = true; }
  else if ( st > 2.5 ) { pitch = 3.1; hw = 0.48; y0 = 0.92; y1 = 2.15; dep = 0.30; }
  else if ( st > 1.5 ) { pitch = 2.9; hw = 1.3; y0 = 0.8; y1 = 2.9; dep = 0.09; mull = 2.0; }
  else if ( st > 0.5 ) { pitch = 3.4; hw = 0.98; y0 = 0.72; y1 = 2.32; dep = 0.13; mull = 2.0; }
  float nb = max( 1.0, floor( len / pitch + 0.5 ) ), bw = len / nb;
  hw = min( hw, bw * 0.5 - 0.16 );
  float ix = clamp( floor( p.x / bw ), 0.0, nb - 1.0 ), xr = p.x - ( ix + 0.5 ) * bw;
  float up = step( gH, p.y ), y = p.y - gH;
  float iy = up > 0.5 ? floor( y / fH ) : -1.0;
  float yr = up > 0.5 ? y - iy * fH : p.y - ( fH > 0.5 ? max( 0.0, gH - fH ) * 0.5 : 0.0 );
  bool room = up > 0.5 ? gH + ( iy + 1.0 ) * fH < hW + 0.05 && vWall.w > 0.5 : true;
  float h1 = cHash( vec3( ix + 1.0, iy + 2.0, seed ) ), h2 = cHash( vec3( ix + 5.0, iy + 9.0, seed + 3.0 ) ), h3 = cHash( vec3( ix + 11.0, iy + 4.0, seed + 7.0 ) );
  float litShare = smoothstep( 0.16, 1.7, cityOn ) * mix( 0.44, 0.36, uNightDarken );
  vec3 warm = mix( vec3( 1.0, 0.50, 0.17 ), vec3( 1.0, 0.76, 0.45 ), h3 );
  float far = smoothstep( 0.34, 0.95, max( cityFw.x / bw, cityFw.y / max( fH, 2.6 ) ) );
  // By night no two rooms are lit alike: a candle's warmth here, a kitchen's white there, and one three times as bright as the next
  float dusky = uNightDarken, room1 = cHash( vec3( ix + 21.0, iy + 13.0, seed + 9.0 ) ), room2 = cHash( vec3( ix + 27.0, iy + 19.0, seed + 5.0 ) );
  warm = mix( warm, mix( vec3( 1.0, 0.47, 0.14 ), vec3( 1.0, 0.80, 0.56 ), room2 * room2 ), dusky );
  float lampOf = mix( 1.0, 0.32 + 1.05 * room1 * room1, dusky );

  // Timber frame above the ground floor, up into the gable
  if ( beams && p.y > gH - 0.12 ) {
    float g = p.y - gH, gy = g - floor( g / fH ) * fH;
    float half_ = bw * 0.5;
    float bx = min( abs( xr + half_ ), abs( xr - half_ ) );
    float b = 1.0 - smoothstep( 0.07, 0.07 + cityFw.x, bx );
    b = max( b, 1.0 - smoothstep( 0.09, 0.09 + cityFw.y, min( gy, fH - gy ) ) );
    b = max( b, 1.0 - smoothstep( 0.05, 0.05 + cityFw.y, abs( gy - 0.78 ) ) );
    if ( h2 < 0.42 || !room ) {
      float dg = abs( abs( xr ) - ( half_ - 0.08 ) * ( 1.0 - gy / 0.78 ) );
      if ( gy < 0.78 ) b = max( b, 1.0 - smoothstep( 0.05, 0.05 + cityFw.x, dg * 0.7 ) );
    }
    b *= 1.0 - 0.6 * far;
    cityAlb = mix( cityAlb, cityTrim * ( 0.7 + 0.5 * cityTex.r ), b );
    cityBump *= 1.0 - b * 0.5;
  }

  // rain pipe at one end of the wall, with its brackets
  {
    float px = ( mod( seed, 2.0 ) < 1.0 ? p.x : len - p.x ) - 0.17, on = step( 5.0, len ) * step( st, 3.5 ) * ( 1.0 - far );
    float pipe = cBox( px, -0.05, 0.05, cityFw.x ) * on * step( p.y, hW - 0.05 ), clip = step( abs( fract( p.y / 2.1 ) - 0.5 ), 0.016 );
    cityAlb = mix( cityAlb, vec3( 0.23, 0.225, 0.21 ) * ( 0.62 + 0.62 * clamp( ( px + 0.05 ) * 10.0, 0.0, 1.0 ) ) * ( 1.0 - 0.45 * clip ), pipe );
    cityAO *= 1.0 - 0.30 * cBox( px, 0.05, 0.17, 0.05 ) * on * step( p.y, hW );
  }

  bool ground = up < 0.5;
  bool door = ground && doorway && !shop && abs( ix - doorBay ) < 0.5 && ( st < 3.5 || st > 6.5 && st < 7.5 );
  if ( ground && shop && st < 3.5 || ground && shop && st > 6.5 && st < 7.5 ) {
    // ---- Shop front: big panes, a lit room behind them, the name above
    float sn = max( 1.0, floor( len / 4.1 + 0.5 ) ), sw = len / sn;
    float si = clamp( floor( p.x / sw ), 0.0, sn - 1.0 ), sx = p.x - ( si + 0.5 ) * sw;
    float s1 = cHash( vec3( 3.0, 1.0, seed ) ), s2 = cHash( vec3( 8.0, 6.0, seed ) ), name = floor( cHash( vec3( seed, 4.0, 4.0 ) ) * 23.99 ), trade = uCityTrade[ int( name ) ]; // one shop, whatever its length
    bool sdoor = abs( si - doorBay ) < 0.5;
    float w = sdoor ? 0.62 : sw * 0.5 - 0.24, lo = sdoor ? 0.04 : 0.48, hi = gH - 1.02;
    vec3 wood = mix( cityTrim, vec3( 0.045, 0.047, 0.05 ), step( 0.72, s1 ) );
    float front = cBox( p.y, -0.6, gH - 0.12, cityFw.y );
    cityAlb = mix( cityAlb, wood * 0.93, front * 0.96 );
    cityRough = mix( cityRough, 0.55, front ); cityBump *= 1.0 - front;
    vec2 q = vec2( sx, p.y ) - slope * 0.10;
    float P = cBox( sx, -w, w, cityFw.x ) * cBox( p.y, lo, hi, cityFw.y ) * cBox( q.x, -w, w, cityFw.x ) * cBox( q.y, lo, hi, cityFw.y );
    P *= 1.0 - ( 1.0 - smoothstep( 0.025, 0.025 + cityFw.x, abs( abs( q.x ) - ( sdoor ? 0.0 : w * 0.34 ) ) ) ) * ( sdoor ? 0.0 : 1.0 );
    // look into a room 2.6 m deep
    vec3 rd = vec3( -slope, 1.0 );
    float rx = sw * 0.5, ry1 = gH - 0.35;
    vec3 inv = 1.0 / ( abs( rd ) + 1e-4 );
    float tx = ( rx - q.x * sign( rd.x ) ) * inv.x, ty = ( rd.y > 0.0 ? ry1 - q.y : q.y ) * inv.y, tz = 2.6;
    float t = min( tz, min( tx, ty ) );
    vec3 hit = vec3( q, 0.0 ) + rd * t;
    vec3 wallC = mix( vec3( 0.50, 0.42, 0.33 ), mix( vec3( 0.32, 0.38, 0.42 ), vec3( 0.56, 0.50, 0.44 ), s2 ), step( 0.4, s1 ) );
    vec3 inside = wallC * 0.55;
    if ( t >= tz - 0.001 ) {
      if ( trade > 0.5 ) {
        // shelves: goods of one kind stand side by side, with gaps where some were sold
        float sy = hit.y / 0.41, row = floor( sy ), gy = fract( sy ), fam = cHash( vec3( floor( hit.x / 0.86 + s1 * 7.0 ), row, seed + si ) );
        float wd = trade == 6.0 ? 0.045 : mix( 0.07, 0.23, fract( fam * 5.3 ) ), one = cHash( vec3( floor( hit.x / wd ), row, seed + si + 2.0 ) ), tall = mix( 0.40, 0.84, fract( fam * 11.0 ) ) * ( 0.88 + 0.12 * one );
        float on = step( 0.13, one ) * step( 0.09, gy ) * step( gy, tall ) * cBox( fract( hit.x / wd ), 0.07, 0.93, 0.12 ) * step( row, 5.5 );
        vec3 goods = cGoods( trade, trade == 6.0 ? one : fam ) * ( 0.62 + 0.5 * one );
        goods = mix( goods, vec3( 0.60, 0.58, 0.52 ), ( trade > 3.5 && trade != 5.0 ? 0.55 : 0.0 ) * cBox( gy / tall, 0.38, 0.66, 0.1 ) * step( 0.4, fract( fam * 3.0 ) ) );
        inside = mix( wallC * ( gy < 0.09 ? 0.62 : 0.24 ), goods, mix( on, 0.5, clamp( cityFw.x * 7.0, 0.0, 1.0 ) ) );
      } else {
        // a room with tables: pictures on the wall, a dark counter
        vec2 g = vec2( hit.x / 0.95 + s2, ( hit.y - 1.62 ) / 0.62 ), gf = abs( fract( g + vec2( 0.0, 0.5 ) ) - 0.5 );
        float frame = step( 0.35, cHash( vec3( floor( g ), seed + 6.0 ) ) ) * step( abs( hit.y - 1.62 ), 0.31 ) * step( gf.x, 0.30 ) * step( gf.y, 0.40 );
        inside = mix( wallC * 0.72, mix( vec3( 0.07, 0.055, 0.04 ), wallC * vec3( 0.5, 0.62, 0.66 ), step( gf.x, 0.25 ) * step( gf.y, 0.32 ) ), frame );
        inside = mix( inside, vec3( 0.10, 0.065, 0.04 ), step( hit.y, 1.06 ) );
      }
    } else if ( ty < tx ) inside = rd.y > 0.0 ? wallC * 1.15 : vec3( 0.26, 0.19, 0.13 );
    inside *= 1.0 - 0.13 * hit.z;
    // what stands in the window itself, half a step behind the pane
    if ( !sdoor ) {
      vec2 dq = q - slope * 0.45;
      float dk = floor( dq.x / 0.42 ), dh = cHash( vec3( dk, si + 40.0, seed ) ), dx = ( fract( dq.x / 0.42 ) - 0.5 ) * 0.42, topY = lo + mix( 0.16, 0.95, dh * dh );
      float thing = step( 0.34, dh ) * cBox( abs( dx ), -1.0, mix( 0.06, 0.17, fract( dh * 9.0 ) ) * ( 1.0 - 0.5 * smoothstep( lo + 0.1, topY, dq.y ) * step( 0.6, fract( dh * 5.0 ) ) ), cityFw.x ) * step( dq.y, topY ) * step( abs( dq.x ), sw * 0.5 );
      vec3 thingC = ( trade > 0.5 ? cGoods( trade, dh ) * 0.85 : mix( vec3( 0.34, 0.30, 0.25 ), 0.5 + 0.5 * cos( vec3( 0.0, 1.9, 3.4 ) + dh * 31.0 ), 0.38 ) ) * ( 0.55 + 0.45 * smoothstep( -0.17, 0.17, dx ) );
      float ledge = step( dq.y, lo + 0.05 );
      inside = mix( inside, thingC, thing ); inside = mix( inside, vec3( 0.24, 0.20, 0.15 ), ledge );
    }
    float pane1 = cHash( vec3( si + 31.0, 3.0, seed ) ), open = step( mix( 0.16, 0.38, dusky ), s2 ) * mix( 1.0, 0.35 + 1.0 * pane1 * pane1, dusky ); // some have closed for the night
    vec3 lamp = mix( mix( vec3( 1.0, 0.70, 0.40 ), vec3( 1.0, 0.90, 0.74 ), s1 ), mix( vec3( 1.0, 0.60, 0.27 ), vec3( 1.0, 0.86, 0.66 ), s1 ), dusky );
    inside *= mix( 1.0, 0.55 + 0.9 * exp( -pow( ( hit.x - ( pane1 - 0.5 ) * sw ) / ( 0.42 * sw ), 2.0 ) ) * smoothstep( 0.0, 2.2, hit.y ), dusky );
    float ceilL = rd.y > 0.0 && ty < tx && t < tz ? 1.6 * step( abs( abs( hit.x ) - rx * 0.45 ), 0.22 ) : 0.0;
    cityAlb = mix( cityAlb, inside * 0.20, P );
    cityGlow += P * inside * lamp * ( 0.42 + ceilL ) * mix( 0.10, 1.0, open );
    cityGlass = P; cityRough = mix( cityRough, 0.07, P );
    // sign board
    float board = cBox( p.y, gH - 0.86, gH - 0.16, cityFw.y ) * cBox( p.x, 0.22, len - 0.22, cityFw.x );
    vec3 boardC = mix( cityTrim * 1.25 + 0.015, vec3( 0.62, 0.58, 0.50 ), step( 0.80, cHash( vec3( seed, 9.0, 2.0 ) ) ) );
    float dark = step( 0.30, dot( boardC, vec3( 0.33 ) ) );
    float tw = min( 4.7, len - 0.6 );
    float ink = cSign( name, vec2( ( p.x - len * 0.5 ) / tw + 0.5, ( p.y - ( gH - 0.81 ) ) / 0.6 ), cityFw.x * 8.0 / tw );
    cityAlb = mix( cityAlb, mix( boardC, mix( vec3( 0.80, 0.77, 0.68 ), vec3( 0.05 ), dark ), ink ), board );
    cityGlow += board * ink * ( 1.0 - dark ) * vec3( 1.0, 0.86, 0.62 ) * 0.42;
    cityRough = mix( cityRough, 0.6, board );
    cityAO *= 1.0 - 0.35 * cBox( p.y, gH - 1.10, gH - 0.86, 0.12 );
  } else if ( door ) {
    float O = cBox( xr, -0.62, 0.62, cityFw.x ) * cBox( p.y, 0.0, 2.35, cityFw.y );
    float D = cBox( xr, -0.5, 0.5, cityFw.x ) * cBox( p.y, 0.0, 2.2, cityFw.y );
    float inset = cBox( abs( xr ), 0.10, 0.40, cityFw.x ) * ( cBox( p.y, 0.25, 0.95, cityFw.y ) + cBox( p.y, 1.10, 1.95, cityFw.y ) );
    cityAlb = mix( cityAlb, vec3( 0.42, 0.40, 0.37 ), O );
    cityAlb = mix( cityAlb, cityTrim * ( 0.85 - 0.3 * inset ), D );
    cityRough = mix( cityRough, 0.5, D ); cityBump *= 1.0 - O;
    float fan = cBox( xr, -0.5, 0.5, cityFw.x ) * cBox( p.y, 2.2, 2.5, cityFw.y );
    cityAlb = mix( cityAlb, vec3( 0.05 ), fan ); cityGlow += fan * warm * 0.7;
  } else if ( room && !blind ) {
    float yt = y1, ytq = y1;
    vec2 q = vec2( xr, yr ) - slope * dep;
    if ( ground && st > 7.5 ) { hw = bw * 0.5 - 0.34; y0 = -1.0; y1 = 3.55; yr = p.y; dep = 1.6; q = vec2( xr, yr ) - slope * dep; mull = 0.0; }
    if ( arch ) {
      yt = y1 - hw + sqrt( max( hw * hw - xr * xr, 0.0 ) );
      ytq = y1 - hw + sqrt( max( hw * hw - q.x * q.x, 0.0 ) );
      if ( ground && st > 7.5 ) q.x = clamp( q.x, -hw, hw );
    } else { yt = y1; ytq = y1; }
    float meanO = 2.0 * hw / bw * ( y1 - y0 ) / max( fH, y1 );
    float O = cBox( xr, -hw, hw, cityFw.x ) * cBox( yr, y0, yt, cityFw.y );
    float G = O * cBox( q.x, -hw, hw, cityFw.x ) * cBox( q.y, y0, ytq, cityFw.y );
    // stone or timber round the opening, a sill that throws a small shadow
    float around = cBox( xr, -hw - 0.13, hw + 0.13, cityFw.x ) * cBox( yr, y0 - 0.13, yt + 0.15, cityFw.y ) * ( 1.0 - O );
    vec3 stone = st > 2.5 && st < 3.5 ? cityTrim * 0.8 : mix( cityAlb, vec3( 0.66, 0.64, 0.58 ), 0.62 );
    float show = ( st < 0.5 || st > 7.5 || ( st > 3.5 && st < 4.5 ) || ( st > 2.5 && st < 3.5 && yr > y1 ) ) ? 1.0 : 0.0;
    if ( beams ) { stone = cityTrim; }
    cityAlb = mix( cityAlb, stone, around * show * ( 1.0 - far ) );
    float under = cBox( xr, -hw - 0.1, hw + 0.1, 0.1 ) * smoothstep( y0 - 0.55, y0 - 0.12, yr ) * step( yr, y0 - 0.10 );
    cityAO *= 1.0 - 0.28 * under * ( 1.0 - far );
    // rain leaves a sill at its ends: here long, there short, at most windows not at all
    float hs = cHash( vec3( ix * 2.0 + step( 0.0, xr ), iy + 17.0, seed + 4.0 ) ), wob = cSoft( vec2( p.x * 8.0, p.y * 1.1 ), seed + 6.0 );
    float run = step( 0.58, hs ) * exp( -max( y0 - 0.1 - yr, 0.0 ) / mix( 0.12, 1.1, fract( hs * 7.0 ) ) ) * step( yr, y0 - 0.1 ) * exp( -pow( ( abs( xr ) - hw - 0.02 + 0.10 * ( wob - 0.5 ) ) / mix( 0.03, 0.085, fract( hs * 13.0 ) ), 2.0 ) );
    cityAlb *= 1.0 - 0.40 * run * ( 0.45 + 0.75 * wob ) * ( 1.0 - far );
    if ( shutters ) {
      float sw2 = hw * 0.92, sxr = abs( xr ) - hw - 0.05;
      float S = cBox( sxr, 0.0, sw2, cityFw.x ) * cBox( yr, y0 - 0.03, y1 + 0.03, cityFw.y ) * step( h2, 0.93 );
      float slat = 0.82 + 0.18 * smoothstep( 0.25, 0.4, abs( fract( yr * 9.0 ) - 0.5 ) ) * ( 1.0 - far );
      float rim = cBox( sxr, 0.07, sw2 - 0.07, cityFw.x );
      cityAlb = mix( cityAlb, cityTrim * mix( 1.12, slat, rim ), S );
      cityRough = mix( cityRough, 0.6, S ); cityBump *= 1.0 - S;
    }
    // sides of the opening
    vec3 reveal = cityAlb * ( slope.y < 0.0 ? 0.5 : 0.66 );
    cityAlb = mix( cityAlb, reveal, O * ( 1.0 - G ) );
    if ( st > 4.5 && st < 5.5 ) {
      // roller gates and a strip of glass above
      float gate = O * step( h1, 0.62 );
      float rib = smoothstep( 0.0, 0.5, abs( fract( p.y * 4.0 ) - 0.5 ) );
      cityAlb = mix( cityAlb, cityTrim * ( 0.7 + 0.3 * rib ), gate );
      cityAlb = mix( cityAlb, cityTex.rgb * 1.28 * vTint.rgb * vTint.rgb * 0.95, O * ( 1.0 - step( h1, 0.62 ) ) );
      float strip = cBox( p.x, 0.7, len - 0.7, cityFw.x ) * cBox( p.y, 5.3, 6.4, cityFw.y ) * ( 1.0 - ( 1.0 - smoothstep( 0.03, 0.03 + cityFw.x, abs( fract( p.x / 1.24 ) - 0.5 ) * 1.24 ) ) );
      cityAlb = mix( cityAlb, vec3( 0.10, 0.13, 0.14 ), strip ); cityGlass = strip; cityRough = mix( cityRough, 0.12, strip );
      cityGlow += strip * vec3( 0.80, 0.92, 1.0 ) * 0.22;
    } else if ( st > 5.5 && st < 6.5 ) {
      // Open car decks, looked into: soffit with beams and tubes, floor with its bays, columns, two rows of cars, the back wall
      vec3 ro = vec3( xr + ( ix + 0.5 ) * bw, yr, 0.0 ), rd = vec3( -slope, 1.0 );
      rd = mix( rd, vec3( 0.0011, 0.0007, 1.0 ), vec3( lessThan( abs( rd ), vec3( 1e-3 ) ) ) );
      vec3 inv = 1.0 / rd;
      float slot = bw * 0.5, tY = rd.y < 0.0 ? ( ro.y + 0.04 ) * -inv.y : ( 2.64 - ro.y ) * inv.y, t = clamp( min( tY, 15.0 ), 0.0, 15.0 );
      vec3 hit = ro + rd * t, inC;
      float tube = 0.0, soft = clamp( cityFw.x * 2.4, 0.0, 0.8 ), lane = hit.x - ( floor( hit.x / bw ) + 0.5 ) * bw, dust = cSoft( hit.xz * 0.9, seed );
      if ( tY > 14.99 ) inC = mix( vec3( 0.30, 0.30, 0.29 ) * ( 0.75 + 0.4 * dust ), mix( vec3( 0.06, 0.20, 0.34 ), vec3( 0.42, 0.20, 0.03 ), step( 0.5, fract( iy * 0.5 + 0.25 ) ) ), cBox( hit.y, 1.0, 1.36, 0.05 ) );
      else if ( rd.y < 0.0 ) {
        float bay = abs( hit.x - floor( hit.x / slot + 0.5 ) * slot );
        inC = vec3( 0.165, 0.165, 0.16 ) * ( 0.7 + 0.5 * dust );
        inC = mix( inC, vec3( 0.42 ), step( bay, 0.055 ) * ( step( hit.z, 5.2 ) + step( 10.0, hit.z ) ) * ( 1.0 - soft ) );
      } else {
        float beam = step( abs( abs( lane ) - bw * 0.5 ), 0.17 ), run = fract( hit.z / 3.7 + 0.12 );
        inC = vec3( 0.36, 0.355, 0.34 ) * ( 0.78 + 0.3 * dust ) * ( 1.0 - 0.42 * beam );
        tube = ( 1.0 - smoothstep( 0.045, 0.06 + cityFw.x, abs( lane ) ) ) * step( run, 0.40 );
        inC *= 1.0 + 0.9 * exp( -abs( lane ) * 2.2 );
      }
      for ( int k = 0; k < 3; k++ ) {
        float zc = k == 2 ? 12.4 : 2.95, at = ro.x + rd.x * ( k == 0 ? 1.3 : k == 1 ? 4.4 : 11.4 ), s = floor( at / slot ), own = cHash( vec3( s, iy + float( k / 2 ) * 40.0, seed + 5.0 ) );
        if ( own > 0.74 || s < 0.0 || s * slot > len - slot ) continue;
        float cx = ( s + 0.5 ) * slot + ( fract( own * 17.0 ) - 0.5 ) * 0.3, tall = 0.9 + 0.35 * fract( own * 23.0 );
        vec4 body = cHit( ro, inv, vec3( cx, 0.60, zc ), vec3( 0.86, 0.33, 2.15 ) ), cab = cHit( ro, inv, vec3( cx, 0.55 + 0.47 * tall, zc + 0.25 ), vec3( 0.68, 0.47 * tall, 1.25 ) ), n = body.x < cab.x ? body : cab;
        if ( n.x > t ) continue;
        t = n.x; hit = ro + rd * t; tube = 0.0;
        vec3 paint = cPaint( fract( own * 41.0 ) );
        float sx = hit.x - cx, topC = 0.55 + 0.94 * tall;
        if ( body.x < cab.x ) {
          float lamps = n.w * cBox( hit.y, 0.60, 0.76, 0.04 ) * cBox( abs( sx ), 0.52, 0.80, 0.04 );
          inC = paint * ( n.z > 0.5 ? 1.25 : n.w > 0.5 ? 0.85 : 0.6 );
          inC = mix( inC, fract( own * 7.0 ) < 0.5 ? vec3( 0.55 ) : vec3( 0.34, 0.02, 0.015 ), lamps );
          inC = mix( inC, vec3( 0.50 ), n.w * cBox( hit.y, 0.42, 0.53, 0.02 ) * step( abs( sx ), 0.25 ) );
        } else {
          float pillar = max( step( topC - 0.09, hit.y ), n.w * step( 0.60, abs( sx ) ) );
          inC = mix( vec3( 0.022, 0.026, 0.030 ) + 0.05 * smoothstep( topC - 0.45, topC, hit.y ), paint * 0.8, max( pillar, n.z ) );
        }
      }
      for ( int k = 0; k < 2; k++ ) {
        float zc = k == 0 ? 5.7 : 10.6, cx = ro.x + rd.x * zc, off = cx - floor( cx / bw + 0.5 ) * bw;
        if ( zc < t && abs( off ) < 0.21 ) { t = zc; hit = ro + rd * t; tube = 0.0; inC = mix( vec3( 0.34, 0.335, 0.32 ), vec3( 0.46, 0.33, 0.03 ), step( hit.y, 0.95 ) ) * ( 0.8 + 0.25 * off * 4.0 ); }
      }
      cityAlb = mix( cityAlb, inC * ( 0.52 * exp( -hit.z * 0.30 ) + 0.035 ), G );
      cityGlow += G * vec3( 0.90, 0.97, 1.0 ) * ( inC * ( 0.34 + 0.16 * min( hit.z, 5.0 ) ) * 0.42 / max( cityOn, 0.42 ) + tube * 2.0 / max( cityOn, 0.35 ) );
      cityRough = mix( cityRough, 0.85, G ); cityBump *= 1.0 - G;
    } else {
      float fb = 0.055;
      float P = G * cBox( q.x, -hw + fb, hw - fb, cityFw.x ) * cBox( q.y, y0 + fb, ytq - fb, cityFw.y );
      float bars = 0.0;
      if ( mull > 0.5 ) bars = 1.0 - smoothstep( 0.022, 0.022 + cityFw.x, abs( q.x ) );
      if ( mull > 0.5 && mull < 1.5 ) bars = max( bars, 1.0 - smoothstep( 0.02, 0.02 + cityFw.y, abs( q.y - mix( y0, y1, 0.68 ) ) ) );
      if ( mull > 2.5 ) bars = max( bars, 1.0 - smoothstep( 0.012, 0.012 + cityFw.y, abs( fract( q.y * 1.6 ) - 0.5 ) * 0.625 ) );
      P *= 1.0 - bars * ( 1.0 - far );
      vec3 frame = st < 0.5 || st > 7.5 ? vec3( 0.68, 0.67, 0.63 ) : st > 2.5 && st < 3.5 ? cityTrim * 1.5 : vec3( 0.075, 0.08, 0.085 );
      if ( ground && st > 7.5 ) frame = vec3( 0.05 );
      cityAlb = mix( cityAlb, frame, G * ( 1.0 - P ) );
      vec2 c = q - slope * 0.2;
      float curtain = smoothstep( 0.0, 0.05, abs( c.x ) - hw * ( 0.30 + 0.75 * h2 ) );
      if ( st > 1.5 && st < 2.5 ) curtain = 0.0;
      curtain = max( curtain, step( y1 - ( y1 - y0 ) * h3 * h3 * 0.8, c.y ) );
      float fold = 0.86 + 0.14 * sin( c.x * 46.0 );
      vec3 cloth = mix( vec3( 0.52, 0.50, 0.45 ), vec3( 0.40, 0.33, 0.27 ), step( 0.7, h1 ) ) * fold;
      vec3 back = mix( vec3( 0.030, 0.034, 0.040 ), cloth * 0.42, curtain );
      cityAlb = mix( cityAlb, back, P );
      // Race day: somebody stands at this window and looks out
      float folk = step( 0.86, cHash( vec3( ix + 2.0, iy + 31.0, seed + 11.0 ) ) ) * step( st, 3.4 ) * ( 1.0 - far );
      if ( folk > 0.5 ) {
        vec2 w = vec2( xr, yr ) - slope * ( dep + 0.12 ) - vec2( ( h1 - 0.5 ) * hw * 0.9, y0 + 0.46 );
        // Twelve pictures of people from the waist up, some of them mirrored
        vec2 at = vec2( ( h3 < 0.5 ? w.x : -w.x ) / 0.70 + 0.5, ( w.y + 0.46 ) / 0.98 ); float one = floor( fract( h2 * 7.13 + h1 * 3.7 ) * 12.0 );
        vec4 who = textureLod( uTownFolk, vec2( ( mod( one, 6.0 ) + clamp( at.x, 0.01, 0.99 ) ) / 6.0, ( floor( one / 6.0 ) + 1.0 - clamp( at.y, 0.01, 0.99 ) ) * 0.5 ), log2( max( cityFw.x * 206.0, 1.0 ) ) );
        float body = P * who.a * step( abs( at.x - 0.5 ), 0.49 ) * step( at.y, 0.99 );
        cityAlb = mix( cityAlb, who.rgb * 0.75, body );
        curtain *= 1.0 - body;
      }
      float lit = step( h1, litShare );
      if ( st > 1.5 && st < 2.5 ) { lit = step( cHash( vec3( floor( ix / 3.0 ), iy, seed ) ), litShare * 0.8 ); warm = vec3( 0.92, 0.95, 1.0 ); }
      if ( st > 3.5 && st < 4.5 ) { lit = 0.62; float gem = cHash( vec3( floor( q * vec2( 3.4, 3.2 ) ), seed ) ); warm = gem < 0.3 ? vec3( 0.10, 0.20, 0.62 ) : gem < 0.55 ? vec3( 0.62, 0.10, 0.06 ) : gem < 0.8 ? vec3( 0.86, 0.52, 0.13 ) : vec3( 0.10, 0.32, 0.16 ); curtain = 0.0; cityAlb = mix( cityAlb, warm * 0.12, P ); }
      if ( ground && st > 7.5 ) { lit = 0.55; }
      float body = mix( 0.42 + 0.24 * smoothstep( y0, y1, c.y ), 0.27 * fold, curtain ) * ( 0.65 + 0.5 * h2 );
      if ( st > 1.5 && st < 2.5 ) body = 0.18 + 0.30 * smoothstep( y0, y1, c.y );
      // one lamp under the ceiling somewhere in the room: the light runs out towards the corners
      vec2 spot = ( c - vec2( ( room2 - 0.5 ) * hw * 1.2, mix( y0, y1, 0.86 ) ) ) / vec2( hw * 1.1, max( y1 - y0, 0.5 ) * 0.8 );
      body *= mix( 1.0, lampOf * ( 0.45 + 1.0 * exp( -dot( spot, spot ) ) ), dusky );
      float glowP = mix( P * lit, meanO * litShare, far );
      cityGlow += glowP * warm * mix( body, 0.36 * mix( 1.0, 0.75, dusky ), far );
      cityGlass = P; cityRough = mix( cityRough, 0.07, P );
      cityBump = mix( cityBump, ( vec2( h2, h3 ) - 0.5 ) * 0.05, G );
      if ( st > 6.5 && st < 7.5 && !ground ) {
        // balcony rail in the plane of the wall
        float rail = cBox( xr, -hw, hw, cityFw.x ) * max( cBox( yr, 0.98, 1.05, cityFw.y ), cBox( yr, 0.10, 1.0, cityFw.y ) * mix( step( 0.72, fract( xr * 8.0 ) ), 0.28, clamp( cityFw.x * 9.0, 0.0, 1.0 ) ) );
        cityAlb = mix( cityAlb, vec3( 0.10, 0.105, 0.11 ), rail ); cityGlow *= 1.0 - rail; cityGlass *= 1.0 - rail; cityRough = mix( cityRough, 0.5, rail );
      }
      cityAlb = mix( cityAlb, mix( cityAlb, vec3( 0.12, 0.13, 0.14 ), meanO ), far * 0.35 );
    }
  }
  // light of the street lamps on the lower floors
  vec2 at = ( vAtmoWorldPos.xz + cityN.xz * 1.3 - uTownRect.xy ) * uTownRect.zw;
  float pool = textureLod( uTownMap, at, 0.0 ).b * smoothstep( 7.5, 0.8, vFa.y ) * uNightLampStrength;
  cityGlow += cityAlb * vec3( 1.0, 0.72, 0.42 ) * pool * 1.9 / max( cityOn, 0.2 );
  cityBump *= 1.0 - 0.96 * cityGlass;
} else if ( citySurf < 0.5 ) {
  // Roofs: moss and soot, a dark line under the ridge
  float m = cHash( vec3( floor( vFa * 0.7 ), vLook.w ) );
  cityAlb *= 0.86 + 0.18 * m;
} else {
  if ( ( cityFl & 64 ) != 0 ) {
    float ink = cSign( vLook.w, vec2( vFa.x, clamp( vFa.y * 1.7 - 0.35, -0.1, 1.1 ) ), cityFw.x * 8.0 );
    cityAlb = mix( vTint.rgb * vTint.rgb * ( 0.8 + 0.25 * cityTex.r ), cityTrim, ink );
    if ( ( cityFl & 32 ) != 0 ) cityGlow += mix( vec3( 0.0 ), cityTrim, ink ) * 0.9;
    cityBump = vec2( 0.0 );
  } else if ( ( cityFl & 32 ) != 0 ) {
    cityGlow += vTint.rgb * vTint.rgb * vWall.z;
    cityBump = vec2( 0.0 );
  }
  vec2 at = ( vAtmoWorldPos.xz - uTownRect.xy ) * uTownRect.zw;
  cityGlow += cityAlb * vec3( 1.0, 0.72, 0.42 ) * textureLod( uTownMap, at, 0.0 ).b * smoothstep( 7.5, 0.8, vAtmoWorldPos.y - vWall.y ) * uNightLampStrength * 1.6 / max( cityOn, 0.2 );
}
diffuseColor.rgb = cityAlb * cityAO * vTint.a;
`;

/** The facade material. `glow` = emissive intensity set by the lighting, white, used as a dimmer. */
function cityMaterial(biome, uniforms) {
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xffffff, roughness: 1.0, metalness: 0.0 });
  mat.name = "Town houses";
  mat.customProgramCacheKey = () => "TownHouses_v6_" + atmoCacheKey(ATMO);
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>
attribute vec4 aWall; attribute vec4 aLook; attribute vec4 aTint; attribute vec4 aTrim;
uniform float uTownTime; uniform vec2 uTownSink;
flat varying vec4 vWall; flat varying vec4 vLook; flat varying vec4 vTrimK;
varying vec4 vTint; varying vec2 vFa; varying vec3 vCityN;`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>
vWall = aWall; vLook = aLook; vTint = aTint; vTrimK = aTrim; vFa = uv;
if ( aTrim.a > 0.2 && aWall.w != 0.0 ) {
  // how far this point sticks out: down for what stands on a roof, else into the wall, whose direction goes with it
  float k = smoothstep( uTownSink.x, uTownSink.y, distance( ( modelMatrix * vec4( position, 1.0 ) ).xyz, cameraPosition ) );
  if ( aWall.w < 0.0 ) transformed.y += aWall.w * k;
  else { float a = floor( aWall.w / 8.0 ); transformed += vec3( cos( a * 0.001 ), 0.0, sin( a * 0.001 ) ) * ( aWall.w - a * 8.0 ) * k; }
}
if ( aTrim.a > 0.9 ) {
  float w = aWall.x, ph = position.x * 0.31 + position.z * 0.27 + aLook.w;
  transformed += objectNormal * w * ( 0.16 * sin( uTownTime * 2.1 + ph + position.y * 1.3 ) + 0.06 * sin( uTownTime * 5.3 + ph * 2.0 - position.y * 2.9 ) );
  vTint.a = 0.86 + 0.14 * cos( uTownTime * 2.1 + ph + position.y * 1.3 );
}
vCityN = normalize( mat3( modelMatrix ) * objectNormal );`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\n" + CITY_FRAG_HEAD)
      .replace("#include <map_fragment>", CITY_MAIN)
      .replace("#include <normal_fragment_maps>", `
{
  float cityNear = 1.0 - smoothstep( 40.0, 150.0, length( vViewPosition ) );
  vec3 nW = normalize( cityN + ( cityR * cityBump.x + cityB * cityBump.y ) * cityNear );
  normal = normalize( ( viewMatrix * vec4( nW, 0.0 ) ).xyz );
}`)
      .replace("#include <lights_physical_fragment>", `#include <lights_physical_fragment>
material.specularColor = mix( material.specularColor, vec3( 0.10, 0.115, 0.13 ), cityGlass );
material.specularF90 = mix( material.specularF90, 0.7, cityGlass );
material.roughness = mix( material.roughness, 0.09, cityGlass );`)
      .replace("#include <emissivemap_fragment>", "totalEmissiveRadiance = cityGlow * emissive;");
    applyWorldAtmosphere(shader, ATMO);
    // The floodlights are aimed down at the road: above their heads the houses stand in the dark
    shader.fragmentShader = shader.fragmentShader.replaceAll("atmoLamps( vAtmoWorldPos )", "( atmoLamps( vAtmoWorldPos ) * ( citySurf < 0.17 ? 1.0 - 0.8 * smoothstep( 5.0, 16.0, vFa.y ) : citySurf < 0.5 ? 0.22 : 1.0 ) )");
    // after the rain has had its say: glass stays glass
    shader.fragmentShader = shader.fragmentShader.replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\nroughnessFactor = min( roughnessFactor, cityRough );");
  };
  return mat;
}

// ------------------------------------------- Mesh building

/** Collects faces in the frame of one house at a time: x along its front, y up from its floor, z to the back. */
class Mason {
  constructor() {
    this.n = 0; this.m = 0;
    this.pos = new Float32Array(3 * 4096); this.nrm = new Int8Array(4 * 4096); this.uv = new Float32Array(2 * 4096);
    this.wall = new Float32Array(4 * 4096); this.look = new Uint8Array(4 * 4096); this.tint = new Uint8Array(4 * 4096); this.trim = new Uint8Array(4 * 4096);
    this.idx = new Uint32Array(6 * 4096);
    this.W = [1, 1, 1, 0]; this.L = [0, 0, 0, 0]; this.T = [255, 255, 255, 255]; this.K = [0, 0, 0, PLAIN];
    this.front = null; this.roof = null; // see vert()
    this.place(0, 0, 0, 1, 0);
  }
  place(x, y, z, rx, rz) { this.ox = x; this.oy = y; this.oz = z; this.rx = rx; this.rz = rz; return this; }
  at(b) { return this.place(b.x, b.y, b.z, b.rx, b.rz); }
  /** What is drawn next sticks out of the front of b, or stands on a roof that is y high. */
  outOf(b) {
    this.front = -b.hz; this.roof = null;
    this.inward = 8 * Math.round(1000 * ((Math.atan2(b.rx, -b.rz) + 2 * Math.PI) % (2 * Math.PI)));
  }
  onRoof(y) { this.roof = y; }
  /** The look of the next faces. Colours are 0xrrggbb. */
  use(kind, layer, tint, { style = 0, flags = 0, seed = 0, trim = 0, wall = null, shade = 1, glow = 1, sway = 0, door = NO_DOOR } = {}) {
    this.L = [layer, style + 16 * door, flags, seed & 255];
    this.T = [...packed(tint), Math.round(255 * shade)];
    this.K = [...packed(trim), kind];
    this.W = wall ?? [sway, this.oy, glow, 0]; // what is no wall keeps the height of the pavement here
    return this;
  }
  grow() {
    const g = (a, C) => { const b = new C(a.length * 2); b.set(a); return b; };
    this.pos = g(this.pos, Float32Array); this.nrm = g(this.nrm, Int8Array); this.uv = g(this.uv, Float32Array); this.wall = g(this.wall, Float32Array);
    this.look = g(this.look, Uint8Array); this.tint = g(this.tint, Uint8Array); this.trim = g(this.trim, Uint8Array);
  }
  vert(x, y, z, nx, ny, nz, u, v) {
    if ((this.n + 1) * 3 > this.pos.length) this.grow();
    const n = this.n++, { rx, rz } = this;
    this.pos[n * 3] = this.ox + rx * x - rz * z; this.pos[n * 3 + 1] = this.oy + y; this.pos[n * 3 + 2] = this.oz + rz * x + rx * z;
    this.nrm[n * 4] = Math.round((rx * nx - rz * nz) * 127); this.nrm[n * 4 + 1] = Math.round(ny * 127); this.nrm[n * 4 + 2] = Math.round((rz * nx + rx * nz) * 127);
    this.uv[n * 2] = u; this.uv[n * 2 + 1] = v;
    this.wall.set(this.W, n * 4);
    if (this.K[3] !== FACADE) {
      // where this point goes from far away: onto the roof it stands on, or a hand's breadth into the wall behind it
      if (this.roof !== null) this.wall[n * 4 + 3] = Math.min(0, this.roof - y);
      else if (this.front !== null && z < this.front) this.wall[n * 4 + 3] = this.inward + Math.min(7.9, this.front - z + 0.12);
    }
    this.look.set(this.L, n * 4); this.tint.set(this.T, n * 4); this.trim.set(this.K, n * 4);
    return n;
  }
  tri(a, b, c) {
    if (this.m + 3 > this.idx.length) { const b2 = new Uint32Array(this.idx.length * 2); b2.set(this.idx); this.idx = b2; }
    this.idx[this.m++] = a; this.idx[this.m++] = b; this.idx[this.m++] = c;
  }
  /** Flat polygon, counter-clockwise from outside; texture runs along its level direction and up it. */
  poly(pts, uvs = null) {
    const [a, b, c] = pts;
    let nx = (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]);
    let ny = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
    let nz = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    let ux = nz, uz = -nx;
    const ul = Math.hypot(ux, uz);
    if (ul < 1e-3) { ux = 1; uz = 0; } else { ux /= ul; uz /= ul; }
    const vx = ny * uz, vy = nz * ux - nx * uz, vz = -ny * ux; // n x u
    let first = -1;
    for (let k = 0; k < pts.length; k++) {
      const p = pts[k];
      const i = this.vert(p[0], p[1], p[2], nx, ny, nz, uvs ? uvs[k][0] : p[0] * ux + p[2] * uz, uvs ? uvs[k][1] : p[0] * vx + p[1] * vy + p[2] * vz);
      if (first < 0) first = i;
    }
    for (let k = 1; k + 1 < pts.length; k++) this.tri(first, first + k, first + k + 1);
  }
  /** Upright wall from a to b (left to right seen from outside), bottom y0, tops ya and yb. */
  side(ax, az, bx, bz, y0, ya, yb = ya, from = 0) {
    const l = Math.hypot(bx - ax, bz - az);
    this.poly([[ax, y0, az], [bx, y0, bz], [bx, yb, bz], [ax, ya, az]], [[from, y0], [from + l, y0], [from + l, yb], [from, ya]]);
  }
  /** Box by centre and half sizes; skip = letters of the faces to leave out (f b l r t u). */
  box(cx, cy, cz, hx, hy, hz, skip = "") {
    const x0 = cx - hx, x1 = cx + hx, y0 = cy - hy, y1 = cy + hy, z0 = cz - hz, z1 = cz + hz;
    if (!skip.includes("f")) this.poly([[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]]);
    if (!skip.includes("b")) this.poly([[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]]);
    if (!skip.includes("l")) this.poly([[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]]);
    if (!skip.includes("r")) this.poly([[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]]);
    if (!skip.includes("t")) this.poly([[x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]]);
    if (!skip.includes("u")) this.poly([[x0, y0, z1], [x0, y0, z0], [x1, y0, z0], [x1, y0, z1]]);
  }
  /** A face with a front and a back. */
  sheet(pts, uvs = null) {
    this.poly(pts, uvs);
    this.poly([...pts].reverse(), uvs ? [...uvs].reverse() : null);
  }
  geometry() {
    const n = this.n, g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(this.pos.slice(0, n * 3), 3));
    g.setAttribute("normal", new THREE.BufferAttribute(this.nrm.slice(0, n * 4), 4, true));
    g.setAttribute("uv", new THREE.BufferAttribute(this.uv.slice(0, n * 2), 2));
    g.setAttribute("aWall", new THREE.BufferAttribute(this.wall.slice(0, n * 4), 4));
    g.setAttribute("aLook", new THREE.BufferAttribute(this.look.slice(0, n * 4), 4));
    g.setAttribute("aTint", new THREE.BufferAttribute(this.tint.slice(0, n * 4), 4, true));
    g.setAttribute("aTrim", new THREE.BufferAttribute(this.trim.slice(0, n * 4), 4, true));
    g.setIndex(new THREE.BufferAttribute(n > 65535 ? this.idx.slice(0, this.m) : Uint16Array.from(this.idx.subarray(0, this.m)), 1));
    g.computeBoundingSphere();
    return g;
  }
}

const _c = new THREE.Color(), _v = new THREE.Vector3();
const _packed = new Map();
/** Colour as square roots of the linear values, so dark tones keep their steps in a byte. */
function packed(hex) {
  let v = _packed.get(hex);
  if (!v) {
    _c.set(hex);
    v = [_c.r, _c.g, _c.b].map((q) => Math.round(255 * Math.sqrt(clamp(q, 0, 1))));
    _packed.set(hex, v);
  }
  return v;
}

// ------------------------------------------- What each house looks like

const PALETTES = {
  alpine: {
    render: [0xf0e9da, 0xe8d9b8, 0xe9c9a0, 0xdfe0d4, 0xe6c3b0, 0xd9dcc6, 0xf3efe6, 0xd9b98a, 0xcfd8d6],
    timber: [0x7b5433, 0x65452c, 0x8d6540, 0x553a27, 0x8a7a66, 0x9a7448],
    trim: [0x2f5a3a, 0x6a2f26, 0x3a4a63, 0x5b4632, 0x7a6a4a, 0x284640],
    roof: [[TILE, 0x7d4a38], [SLATE, 0x5d5a55], [SLATE, 0x6f5a48], [TILE, 0x6a4334], [SLATE, 0x474a4e]],
    brick: [0xb58a70],
    stone: 0xa9a49a,
  },
  eifel: {
    render: [0xefe9dc, 0xe6dcc3, 0xdcd6c8, 0xe9e4da, 0xd8c79f, 0xcbbf9f],
    timber: [0x4a3526, 0x3b2a20, 0x2e2520],
    trim: [0x24352c, 0x5a2420, 0x2b3646, 0x3b2a20, 0x6b6658, 0x44301f],
    roof: [[SLATE, 0x4a5058], [SLATE, 0x3e434a], [SLATE, 0x585c60], [TILE, 0x7a4334], [SLATE, 0x4c4a4d]],
    brick: [0x9a5442, 0x8a4a3c, 0xa8654b, 0x7c4638],
    stone: 0x8b8880,
  },
  moab: {
    render: [0xd9b48c, 0xc99a72, 0xe2c7a2, 0xb9805c, 0xe9d8bd, 0xcfa582, 0xb8724f, 0xd8c3a6],
    timber: [0x7d5f45, 0x6b4e38, 0x9a7c5c, 0x5c4231],
    trim: [0x2d6a6a, 0x35607d, 0x5a3b28, 0x7a3f2a, 0x47603f, 0x4a4038],
    roof: [[TILE, 0x9a5a40], [SLATE, 0x7a6350], [SLATE, 0x6a5a4e]],
    brick: [0xa8583f, 0x9b4d38, 0xb86f50],
    stone: 0xb98a68,
  },
};

/** Everything about a house that both its shell and its details need to know. */
function styleOf(b, biome) {
  const r = prng(b.seed), P = PALETTES[biome] ?? PALETTES.alpine, pick = (l) => l[Math.floor(r() * l.length) % l.length];
  const h = heightsOf(b, biome);
  const [roofLayer, roofTint] = pick(P.roof);
  const s = {
    r, h, wallH: h.wall, layer: RENDER, tint: pick(P.render), trim: pick(P.trim), style: 0, flags: DOOR,
    base: null, roof: b.roof, roofLayer, roofTint, pitch: 0.62, over: 0.45, verge: 0.3, front: false, balconies: 0, timber: pick(P.timber), P,
    cornice: 0, chimney: r() < 0.7, dormers: 0, awning: 0, baseTop: h.ground, vigas: false, parapet: 0.6,
  };
  const plain = b.kind === "house" || b.kind === "villa";
  if (biome === "moab") {
    s.style = plain ? 3 : 1;
    const q = r();
    if (plain && (b.kind === "villa" ? q < 0.62 : q < 0.55)) { s.layer = ADOBE; s.vigas = true; s.parapet = 0.55 + 0.3 * r(); }
    else if (plain && q < 0.8) { s.layer = BOARDS; s.tint = s.timber; s.parapet = 1.1 + 0.8 * r(); s.cornice = 1; s.style = 0; }
    else if (plain) { s.layer = BRICK; s.tint = pick(P.brick); s.parapet = 0.8; s.cornice = 1; s.style = 0; }
    if (b.kind === "villa" && r() < 0.45) { s.roof = "gable"; s.pitch = 0.36; s.over = 0.75; s.verge = 0.4; s.vigas = false; }
    s.chimney = b.kind === "villa" && r() < 0.5;
  } else if (biome === "eifel") {
    const q = r();
    s.pitch = 0.95 + 0.3 * r(); s.over = 0.32; s.verge = 0.16;
    if (plain && q < 0.36) { s.layer = RENDER; s.tint = pick([0xefe9dc, 0xe6dcc3, 0xe9e4da]); s.flags |= BEAMS; s.trim = s.timber; s.front = r() < 0.55; if (r() < 0.6) s.base = [STONE, P.stone]; }
    else if (plain && q < 0.72) { s.layer = BRICK; s.tint = pick(P.brick); s.front = r() < 0.2; s.cornice = 1; }
    else if (plain && q < 0.84) { s.layer = SLATE; s.tint = 0x565c62; s.base = [RENDER, pick(P.render)]; s.front = r() < 0.4; }
    else if (plain) { s.front = r() < 0.3; if (r() < 0.5) s.flags |= SHUTTERS; s.cornice = 1; }
    s.dormers = plain && !s.front && r() < 0.6 ? 1 : 0;
  } else {
    const q = r();
    if (plain && q < (b.kind === "villa" ? 0.66 : 0.4)) {
      // chalet: rendered ground floor, timber above, broad low gable to the street
      s.front = r() < 0.85; s.pitch = 0.42 + 0.1 * r(); s.over = 0.95; s.verge = 0.95;
      s.base = [RENDER, pick([0xf0e9da, 0xf3efe6, 0xe8d9b8])]; s.layer = BOARDS; s.tint = s.timber; s.balconies = 1; if (r() < 0.6) s.flags |= SHUTTERS;
      s.baseTop = h.ground + Math.max(0, b.floors - (r() < 0.6 ? 2 : 3)) * h.floor; // only the top floors are timber
    } else if (plain) {
      s.front = r() < 0.42; s.pitch = 0.56 + 0.2 * r(); s.over = 0.6; s.verge = 0.35;
      if (r() < 0.75) s.flags |= SHUTTERS; else s.cornice = 1;
      if (r() < 0.25) s.balconies = 1;
      if (r() < 0.2) s.base = [STONE, P.stone];
      s.dormers = !s.front && r() < 0.5 ? 1 : 0;
    }
  }
  if (b.kind === "villa") s.flags |= DOOR;
  if (b.kind === "office") {
    s.style = 2; s.cornice = 0; s.chimney = false; s.roof = "flat"; s.parapet = 0.9;
    const q = r();
    [s.layer, s.tint] = q < 0.4 ? [PANEL, pick([0xc9c6bd, 0xb6b2a8, 0xd8d4c8])] : q < 0.7 && biome !== "alpine" ? [BRICK, pick(P.brick)] : [RENDER, biome === "moab" ? pick(P.render) : pick([0xd6d2c6, 0xb9bdbd, 0xe2ddd0])];
  } else if (b.kind === "flats") {
    s.style = r() < 0.6 ? 7 : 1; s.chimney = false; s.cornice = 0; s.parapet = 0.8;
    if (biome === "eifel" && r() < 0.4) { s.layer = BRICK; s.tint = pick(P.brick); }
    if (s.roof !== "flat") { s.pitch = 0.5; s.over = 0.5; }
  } else if (b.kind === "hotel") {
    s.style = 7; s.chimney = false; s.parapet = 1.0; s.layer = biome === "moab" ? ADOBE : RENDER; s.tint = biome === "moab" ? 0xd9a77e : pick([0xf1eadb, 0xe9ddc6, 0xf4f0e8]);
    s.trim = biome === "moab" ? 0x2d6a6a : 0x1f2f4a;
  } else if (b.kind === "hall") {
    s.style = 8; s.layer = biome === "eifel" ? STONE : biome === "moab" ? STONE : RENDER; s.tint = biome === "moab" ? 0xc78d66 : biome === "eifel" ? 0xb8ad98 : 0xe8d5a8;
    s.pitch = 0.85; s.over = 0.5; s.trim = 0x3a3128; s.flags = 0; s.chimney = false; s.cornice = 1;
  } else if (b.kind === "church") {
    s.style = 4; s.layer = biome === "eifel" ? STONE : biome === "moab" ? ADOBE : RENDER; s.tint = biome === "eifel" ? 0x8f8a7e : biome === "moab" ? 0xe3cba8 : 0xf2ede2;
    s.pitch = biome === "moab" ? 0.5 : 1.15; s.over = 0.4; s.verge = 0.2; s.flags = 0; s.chimney = false; s.base = null; s.roof = biome === "moab" ? "gable" : "gable"; s.front = false;
    if (biome !== "moab") { s.roofLayer = SLATE; s.roofTint = biome === "eifel" ? 0x454b52 : 0x5a5450; }
  } else if (b.kind === "garage") {
    s.style = 6; s.layer = PANEL; s.tint = 0xb9b7b0; s.parapet = 0; s.chimney = false; s.flags = 0; s.cornice = 0; s.base = null;
  } else if (b.kind === "shed") {
    s.style = 5; s.layer = METAL; s.tint = pick([0x9fb0b8, 0x8a9a8c, 0xc7c3b6, 0x7f8f9e, 0xa6735c]); s.trim = pick([0x2c4a66, 0x7a2f26, 0x3c4a40, 0xd0cfc8]);
    s.roof = "gable"; s.pitch = 0.16; s.over = 0.25; s.verge = 0.2; s.roofLayer = METAL; s.roofTint = 0x8d9296; s.front = false; s.flags = 0; s.chimney = false; s.base = null; s.cornice = 0;
  }
  if (plain) { s.balconies = b.floors > 1 && !(s.flags & BEAMS) ? s.balconies : 0; }
  if (b.shop) s.flags |= SHOP;
  if (b.shop && plain) s.awning = r() < 0.62 ? 1 : 0;
  s.wall = [0, s.wallH, h.ground, h.floor];
  s.seed = b.seed & 255;
  s.ridge = s.roof === "flat" ? 0 : (s.front ? b.hx : b.hz) * s.pitch;
  return s;
}

/** How the ground lies round a house: the bay its door is in, the climb to it, and which walls are dug into a hill. */
function siteOf(b, s, height, sides) {
  const { hx, hz } = b, len = 2 * hx, plain = b.kind === "house" || b.kind === "villa";
  const ground = (u, v) => height(b.x + b.rx * u - b.rz * v, b.z + b.rz * u + b.rx * v) - b.y;
  const along = (u0, v0, u1, v1) => { let lo = Infinity, hi = -Infinity; for (let k = 0; k <= 4; k++) { const g = ground(u0 + ((u1 - u0) * k) / 4, v0 + ((v1 - v0) * k) / 4); lo = Math.min(lo, g); hi = Math.max(hi, g); } return { lo, hi }; };
  const shop = Boolean(s.flags & SHOP), bays = shop ? Math.max(1, Math.floor(len / 4.1 + 0.5)) : baysOf(len, s.style);
  const at = (k) => hx - ((k + 0.5) * len) / bays, climb = (k) => -ground(at(k), -hz - 0.6);
  let door = Math.floor(s.r() * bays) % bays, best = door;
  for (let k = 0; k < bays; k++) if (climb(k) < climb(best) - 0.12) best = k;
  if (climb(best) < climb(door) - 0.25) door = best; // on a slope the door is where the street comes up to it
  const none = !(s.flags & (SHOP | DOOR)) || (!shop && s.style > 3 && s.style !== 7) || climb(door) > 2.6;
  if (none && !shop) s.flags &= ~DOOR;
  const deep = plain || b.kind === "office" || b.kind === "flats" || b.kind === "hotel";
  const wall = (u0, v0, u1, v1, open) => {
    const g = along(u0, v0, u1, v1);
    // on the corner of a side street a shop has windows on both sides
    const corner = open && shop && s.style < 4 && g.hi < 0.12 && g.lo > -1 && sides.some((q) => Math.abs((u0 + u1) / 2 * b.rx - ((v0 + v1) / 2) * b.rz + b.x - q.x) < 60 && nearStreet(q, b.x + b.rx * u0, b.z + b.rz * u0) < 11.5);
    return { dug: deep && g.hi > 0.55, shop: corner };
  };
  return { door: none ? NO_DOOR : door, u: at(door), climb: climb(door), ground, back: wall(-hx, hz + 0.1, hx, hz + 0.1, false), left: wall(-hx - 0.1, -hz, -hx - 0.1, hz, !b.left), right: wall(hx + 0.1, -hz, hx + 0.1, hz, !b.right) };
}
/** Metres from a point to the middle of a side street { x, z, ux, uz, half }, half = half its length. */
const nearStreet = (q, x, z) => {
  const dx = x - q.x, dz = z - q.z, u = Math.abs(dx * q.ux + dz * q.uz) - q.half;
  return u > 0 ? Infinity : Math.abs(dz * q.ux - dx * q.uz);
};

/** Walls and roof of a house. */
function buildShell(M, b, s, site) {
  M.at(b); M.front = M.roof = null;
  const { hx, hz } = b, y0 = b.low - b.y, H = s.wallH, flat = s.roof === "flat";
  const top = flat ? H + s.parapet : H;
  const face = (ax, az, bx, bz, flags, apex = 0, dug = false, door = NO_DOOR) => {
    const len = Math.hypot(bx - ax, bz - az), wall = [len, H, s.h.ground, s.h.floor];
    const skin = (layer, tint, lo, hi) => {
      if (dug && lo < s.h.ground) { // no windows under ground
        const mid = Math.min(hi, s.h.ground);
        M.use(FACADE, layer, tint, { style: s.style, flags: flags | BLIND, seed: s.seed, trim: s.trim, wall });
        M.side(ax, az, bx, bz, lo, mid);
        if (hi <= mid) return;
        lo = mid;
      }
      M.use(FACADE, layer, tint, { style: s.style, flags, seed: s.seed, trim: s.trim, wall, door });
      M.side(ax, az, bx, bz, lo, hi);
    };
    if (s.base) { skin(s.base[0], s.base[1], y0, s.baseTop); skin(s.layer, s.tint, s.baseTop, top); } else skin(s.layer, s.tint, y0, top);
    if (apex) {
      M.use(FACADE, s.layer, s.tint, { style: s.style, flags: flags & ~SHOP, seed: s.seed, trim: s.trim, wall });
      const mx = (ax + bx) / 2, mz = (az + bz) / 2;
      M.poly([[ax, H, az], [bx, H, bz], [mx, H + apex, mz]], [[0, H], [len, H], [len / 2, H + apex]]);
    }
  };
  const f = s.flags, side = f & ~(SHOP | DOOR), sideGable = !flat && s.roof === "gable" && !s.front;
  const gable = !flat && s.roof === "gable" && s.front;
  const flank = (joined, w) => (joined ? side | BLIND : w.shop ? side | SHOP : side);
  face(hx, -hz, -hx, -hz, f, gable ? s.ridge : 0, false, site.door);
  face(-hx, hz, hx, hz, side, gable ? s.ridge : 0, site.back.dug);
  face(-hx, -hz, -hx, hz, flank(b.left, site.left), sideGable ? s.ridge : 0, site.left.dug);
  face(hx, hz, hx, -hz, flank(b.right, site.right), sideGable ? s.ridge : 0, site.right.dug);
  if (flat) flatRoof(M, hx, hz, top, H + 0.08, s);
  else if (s.roof === "hip") hipRoof(M, hx, hz, H, s);
  else gableRoof(M, hx, hz, H, s, b);
  if (s.dormers && !s.front && !flat && hz * s.pitch > 2.6) dormers(M, hx, hz, H, s);
}

/** Small windows in the street side of the roof. */
function dormers(M, hx, hz, H, s) {
  const len = 2 * hx, n = Math.max(1, Math.floor(len / 4.6)), k = s.pitch, seed = s.seed;
  for (let i = 0; i < n; i++) {
    const u = -hx + (i + 0.5) * (len / n), w = 0.72, z0 = -hz + 0.9, y0 = H + 0.9 * k, h = 1.35, zb = Math.min(-0.1, z0 + (h + 0.55) / k);
    M.use(FACADE, s.roofLayer === TILE ? RENDER : SLATE, s.roofLayer === TILE ? s.tint : s.roofTint, { style: 0, seed: seed + i, trim: s.trim, wall: [2 * w, 4, 4, 0] });
    M.poly([[u + w, y0, z0], [u - w, y0, z0], [u - w, y0 + h, z0], [u + w, y0 + h, z0]], [[0, 0.75], [2 * w, 0.75], [2 * w, 0.75 + h * 1.18], [0, 0.75 + h * 1.18]]);
    M.poly([[u + w, y0 + h, z0], [u - w, y0 + h, z0], [u, y0 + h + 0.5, z0]], [[0, -0.2], [0.1, -0.2], [0, -0.1]]);
    M.use(ROOF, s.roofLayer, s.roofTint, { seed });
    M.poly([[u - w, y0, z0], [u - w, y0 + h, z0 + h / k], [u - w, y0 + h, z0]]);
    M.poly([[u + w, y0, z0], [u + w, y0 + h, z0], [u + w, y0 + h, z0 + h / k]]);
    const o = 0.14, yr = y0 + h + 0.55;
    M.poly([[u - w - o, y0 + h - 0.08, z0 - o], [u - w - o, y0 + h - 0.08, zb], [u, yr, zb], [u, yr, z0 - o]]);
    M.poly([[u + w + o, y0 + h - 0.08, zb], [u + w + o, y0 + h - 0.08, z0 - o], [u, yr, z0 - o], [u, yr, zb]]);
  }
}

function flatRoof(M, hx, hz, top, deck, s) {
  const t = 0.24;
  M.use(ROOF, GRAVEL, 0x8f8b83, { seed: s.seed });
  M.poly([[-hx + t, deck, -hz + t], [-hx + t, deck, hz - t], [hx - t, deck, hz - t], [hx - t, deck, -hz + t]]);
  if (top - deck < 0.1) return;
  M.use(ROOF, s.layer === BRICK ? BRICK : RENDER, s.layer === BOARDS ? s.timber : s.tint, { seed: s.seed, shade: 0.8 });
  const o = [[-hx, -hz], [-hx, hz], [hx, hz], [hx, -hz]], i = [[-hx + t, -hz + t], [-hx + t, hz - t], [hx - t, hz - t], [hx - t, -hz + t]];
  for (let k = 0; k < 4; k++) {
    const a = o[k], b = o[(k + 1) % 4], c = i[(k + 1) % 4], d = i[k];
    M.poly([[a[0], top, a[1]], [b[0], top, b[1]], [c[0], top, c[1]], [d[0], top, d[1]]]);
    M.poly([[c[0], deck, c[1]], [d[0], deck, d[1]], [d[0], top, d[1]], [c[0], top, c[1]]]);
  }
}

function hipRoof(M, hx, hz, H, s) {
  const o = s.over, X = hx + o, Z = hz + o, k = s.pitch, y = H - o * k * 0.4, d = Math.min(X, Z), R = d * k, a = X - d, c = Z - d;
  M.use(ROOF, s.roofLayer, s.roofTint, { seed: s.seed });
  if (X >= Z) {
    M.poly([[X, y, -Z], [-X, y, -Z], [-a, y + R, 0], [a, y + R, 0]]);
    M.poly([[-X, y, Z], [X, y, Z], [a, y + R, 0], [-a, y + R, 0]]);
    M.poly([[-X, y, -Z], [-X, y, Z], [-a, y + R, 0]]);
    M.poly([[X, y, Z], [X, y, -Z], [a, y + R, 0]]);
  } else {
    M.poly([[X, y, -Z], [-X, y, -Z], [0, y + R, -c]]);
    M.poly([[-X, y, Z], [X, y, Z], [0, y + R, c]]);
    M.poly([[-X, y, -Z], [-X, y, Z], [0, y + R, c], [0, y + R, -c]]);
    M.poly([[X, y, Z], [X, y, -Z], [0, y + R, -c], [0, y + R, c]]);
  }
  M.use(PLAIN, BOARDS, 0xb9ae98, { shade: 0.7 });
  M.poly([[-X, y - 0.02, Z], [-X, y - 0.02, -Z], [X, y - 0.02, -Z], [X, y - 0.02, Z]]);
}

/** Two slopes with some thickness, eaves over the long walls and verges over the gables. */
function gableRoof(M, hx, hz, H, s, b) {
  // along = half length of the ridge direction, span = half width across it
  const front = s.front, span = front ? hx : hz, along = front ? hz : hx, k = s.pitch, t = 0.17;
  const joined = (left) => (left ? b.left : b.right);
  const eave = [front && joined(true) ? 0.02 : s.over, front && joined(false) ? 0.02 : s.over];
  const verge = [!front && joined(true) ? 0.0 : s.verge, !front && joined(false) ? 0.0 : s.verge];
  const at = front ? (u, y, w) => [w, y, u] : (u, y, w) => [u, y, w]; // u along the ridge, w across
  const R = H + span * k + 0.03;
  // front gables: u runs with z, so -u is the street; otherwise -u is the left neighbour
  const u0 = -along - (front ? s.verge : verge[0]), u1 = along + (front ? Math.min(s.verge, 0.4) : verge[1]);
  for (const sgn of [-1, 1]) {
    const e = front ? eave[sgn < 0 ? 0 : 1] : s.over, W = sgn * (span + e), yE = R - (span + e) * k;
    const flip = (front ? sgn > 0 : sgn < 0);
    const q = (list) => (flip ? list : list.reverse());
    M.use(ROOF, s.roofLayer, s.roofTint, { seed: s.seed });
    M.poly(q([at(u1, yE, W), at(u0, yE, W), at(u0, R, 0), at(u1, R, 0)]));
    M.use(PLAIN, BOARDS, s.over > 0.7 ? s.timber : 0xa79c88, { shade: 0.62 });
    M.poly(q([at(u0, yE - t, W), at(u1, yE - t, W), at(u1, R - t, 0), at(u0, R - t, 0)]));
    M.use(PLAIN, BOARDS, s.over > 0.7 ? s.timber : 0x8b8274, { shade: 0.9 });
    M.poly(q([at(u1, yE - t, W), at(u0, yE - t, W), at(u0, yE, W), at(u1, yE, W)]));
    const n0 = [at(u0, yE - t, W), at(u0, R - t, 0), at(u0, R, 0), at(u0, yE, W)], n1 = [at(u1, R - t, 0), at(u1, yE - t, W), at(u1, yE, W), at(u1, R, 0)];
    M.poly(q(n0)); M.poly(q(n1));
  }
}

/** (x, z, r) => is a place r metres clear of every house. */
function roomBetween(buildings) {
  const cells = new Map(), C = 40, key = (x, z) => Math.floor(x / C) * 4096 + Math.floor(z / C);
  for (const b of buildings) {
    const reach = Math.hypot(b.hx, b.hz) + 1;
    for (let i = Math.floor((b.x - reach) / C); i <= Math.floor((b.x + reach) / C); i++) for (let j = Math.floor((b.z - reach) / C); j <= Math.floor((b.z + reach) / C); j++) { const k = i * 4096 + j; if (!cells.has(k)) cells.set(k, []); cells.get(k).push(b); }
  }
  return (x, z, r) => !(cells.get(key(x, z)) ?? []).some((b) => { const dx = x - b.x, dz = z - b.z; return Math.abs(dx * b.rx + dz * b.rz) < b.hx + r && Math.abs(dz * b.rx - dx * b.rz) < b.hz + r; });
}
/**
 * What closes the gap between a house and the next: a garden wall with a door, boards, a hedge, or a garage set back a little.
 * Drawing only, and only where no paving runs through. at(x, z, r) = is there room, done = the middles of gaps that are closed.
 */
export function closeGaps(M, b, s, { height, clear, paveAt, desert, done, hedge, shrub }) {
  if (b.kind !== "villa" && b.kind !== "house") return;
  const r = prng(b.seed * 7 + 3), spot = (u, v) => [b.x + b.rx * u - b.rz * v, b.z + b.rz * u + b.rx * v], back = -b.hz + 0.5 + r() * 0.9;
  for (const dir of [1, -1]) {
    let gap = 0;
    for (let q = 0.5; q <= 10; q += 0.25) if (!clear(...spot(dir * (b.hx + q), back), 0)) { gap = q; break; }
    if (gap < 1.6 || gap > 9.5) continue;
    const mid = spot(dir * (b.hx + gap / 2), back), deep = spot(dir * (b.hx + gap / 2), back + 3.5);
    if (paveAt(...mid) < -1.4 || paveAt(...deep) < -0.4 || done.some(([x, z]) => Math.hypot(x - mid[0], z - mid[1]) < 3)) continue;
    const g = [0.1, 0.5, 0.9].map((k) => height(...spot(dir * (b.hx + gap * k), back)) - b.y), lo = Math.min(...g), hi = Math.max(...g);
    if (hi - lo > 1.3) continue;
    done.push(mid);
    M.at(b); M.front = null; M.onRoof(lo - 0.05); // from far away it sinks into the ground
    const u0 = dir * b.hx, u1 = dir * (b.hx + gap + 0.15), cx = (u0 + u1) / 2, half = Math.abs(u1 - u0) / 2, pick = r(), foot = lo - 0.35;
    const door = (u, w, h, tint) => { M.use(PLAIN, BOARDS, tint); M.box(u, hi + h / 2 - 0.03, back - 0.13, w / 2, h / 2, 0.04, "bu"); M.use(PLAIN, STONE, 0x8d877b, { shade: 0.9 }); M.box(u, hi - 0.04, back - 0.32, w / 2 + 0.15, 0.09, 0.2, "bu"); };
    if (gap > 3.4 && gap < 6.4 && pick < 0.4) {
      // a garage as wide as the gap, one step behind the front of the house
      const v0 = back + 1.0, top = hi + 2.45, dv = 2.7, layer = s.layer === BEAMS ? RENDER : s.layer;
      if (!clear(...spot(cx, v0 + 2 * dv), 0.4)) continue;
      M.onRoof(lo - 0.05);
      M.use(PLAIN, layer, s.tint, { shade: 0.94 }); M.side(cx + half, v0, cx - half, v0, foot, top); M.side(cx - half, v0 + 2 * dv, cx + half, v0 + 2 * dv, foot, top);
      M.use(PLAIN, METAL, 0x4a4d50); M.box(cx, top + 0.07, v0 + dv - 0.12, half, 0.09, dv + 0.2, "lru");
      const w = Math.min(1.3, half - 0.35); M.use(PLAIN, BOARDS, r() < 0.5 ? 0xd9d6cd : s.trim, { shade: 0.95 }); M.box(cx, hi + 1.06, v0 - 0.02, w, 1.06, 0.03, "bu");
      M.use(PLAIN, STONE, 0x77736b, { shade: 0.6 }); M.box(cx, hi + 2.16, v0 - 0.03, w + 0.08, 0.05, 0.06, "bu");
      continue;
    }
    if (!desert && b.band < 2 && pick > 0.72) { for (let k = 0, m = Math.max(1, Math.round(gap)); k < m; k++) { const [x, z] = spot(dir * (b.hx + (gap * (k + 0.5)) / m), back); hedge.push({ x, z, yaw: Math.atan2(-b.rz, b.rx), l: gap / m, h: 1.35 + 0.35 * r() * 0.3 + (b.seed % 5) * 0.08, seed: b.seed + k }); } shrub(deep); continue; }
    const boards = !desert && pick > 0.52, h = boards ? 1.55 : 1.75 + 0.3 * r();
    if (boards) {
      M.use(PLAIN, BOARDS, 0x7b654d, { shade: 0.95 }); M.box(cx, (foot + hi + h) / 2, back, half, (hi + h - foot) / 2, 0.025, "u");
      M.use(PLAIN, BOARDS, 0x5d4c3b); for (let k = 0, m = Math.max(1, Math.round(gap / 2)); k <= m; k++) M.box(u0 + (dir * (gap - 0.1) * k) / m + dir * 0.05, (foot + hi + h + 0.1) / 2, back - 0.05, 0.055, (hi + h + 0.1 - foot) / 2, 0.055, "u");
    } else {
      const own = r() < 0.6; M.use(PLAIN, own && s.layer !== BOARDS ? s.layer : desert ? ADOBE : STONE, own && s.layer !== BOARDS ? s.tint : desert ? 0xc39a72 : 0xa09a8e, { shade: 0.92 }); M.box(cx, (foot + hi + h) / 2, back, half, (hi + h - foot) / 2, 0.12, "tu");
      M.use(PLAIN, desert ? ADOBE : TILE, desert ? 0xb58a64 : 0x74665c); M.box(cx, hi + h + 0.04, back, half, 0.05, 0.19);
    }
    door(cx + dir * (r() - 0.5) * Math.max(0, gap - 1.8), 0.98, h - 0.1, boards ? 0x6b573f : s.trim);
    if (r() < 0.6) shrub(deep);
  }
}

const isLandmark = (b) => b.kind === "church" || b.kind === "hall" || b.kind === "hotel" || b.kind === "garage";

/** Things that stick out of a house: seen only from near. */
function buildDetails(M, b, s, biome, site, folk = null) {
  M.at(b); M.front = M.roof = null;
  const landmark = isLandmark(b);
  if (!landmark) M.outOf(b); // landmarks keep everything at any distance
  const { hx, hz } = b, H = s.wallH, G = s.h.ground, F = s.h.floor, r = s.r, len = 2 * hx;
  const flat = s.roof === "flat", top = flat ? H + s.parapet : H;
  const seed = s.seed;
  const onStreet = b.band === 0 || b.band === 2 || b.square;
  // ---- cornice and string course
  if (s.cornice && !s.front) {
    M.use(PLAIN, RENDER, s.layer === BOARDS ? s.timber : 0xcfc8b8, { seed });
    M.box(0, top + 0.02, -hz - 0.12, hx + (b.left || b.right ? 0 : 0.12), 0.13, 0.14, "b");
    if (b.floors > 1) M.box(0, G + 0.02, -hz - 0.05, hx, 0.07, 0.06, "b");
  }
  // ---- chimneys
  if (s.chimney && !flat) {
    const u = (r() < 0.5 ? -1 : 1) * hx * 0.55, w = s.front ? hz * 0.2 : hz * 0.22, base = s.front ? H + (hx - Math.abs(u)) * s.pitch : H + (hz - Math.abs(w)) * s.pitch;
    M.onRoof(base - 0.7);
    M.use(PLAIN, biome === "alpine" ? RENDER : BRICK, biome === "alpine" ? 0xd8d0c0 : 0x8a5546, { seed });
    M.box(u, base + 0.5, w, 0.32, 1.1, 0.32, "u");
    M.use(PLAIN, PANEL, 0x6c6962, { seed }); M.box(u, base + 1.66, w, 0.4, 0.06, 0.4, "");
    M.roof = null;
  }
  // ---- timber balconies across the front, with flower boxes
  if (s.balconies) {
    const from = biome === "alpine" && s.layer === BOARDS ? 0 : 0.18 * len, half = hx - 0.25 - from * 0.5;
    // A balcony with people on it stays where it is at any distance
    const party = folk && b.band === 0 && half > 1.6 && folk.length < 8 && (seed * 37) % 100 < 55 ? 0 : -1, sunk = M.front;
    for (let k = 0; k < Math.min(b.floors - 1, 3); k++) {
      M.front = k === party ? null : sunk;
      if (k > 0 && r() < 0.25) continue;
      const y = G + k * F, out = 1.05;
      if (k === party) folk.push({ base: [b.x + b.rz * (hz + out), b.y + y + 0.05, b.z - b.rx * (hz + out)], th: [b.rx, 0, b.rz], sh: [-b.rz, 0, b.rx], out: 1, L: 2 * half - 0.5, rows: 1 });
      M.use(PLAIN, BOARDS, s.timber, { seed });
      M.box(0, y - 0.02, -hz - out / 2, half, 0.07, out / 2, "b");
      M.box(0, y + 0.92, -hz - out, half, 0.05, 0.05, "");
      M.box(0, y + 0.40, -hz - out, half, 0.42, 0.025, "tu");
      for (const e of [-half, half]) M.box(e, y + 0.45, -hz - out / 2, 0.03, 0.45, out / 2, "b");
      if (r() < 0.75 && b.band === 0) { // nobody comes near enough to the others
        const n = Math.max(2, Math.floor((2 * half) / 1.9)), flower = [0xb03040, 0xc8687c, 0xc87838, 0xa83a58][Math.floor(r() * 4)];
        for (let i = 0; i < n; i++) {
          if (r() < 0.22) continue;
          const u = -half + ((i + 0.5) * 2 * half) / n, w = 0.5 + 0.14 * r();
          M.use(PLAIN, BOARDS, 0x5a4636, { seed }); M.box(u, y + 0.80, -hz - out - 0.14, w, 0.08, 0.10, "bt");
          M.use(PLAIN, ADOBE, 0x47603a, { seed }); M.box(u, y + 0.92, -hz - out - 0.15, w + 0.02, 0.07, 0.13, "bu");
          M.use(PLAIN, ADOBE, flower, { seed }); M.box(u + 0.03, y + 1.02, -hz - out - 0.15, w * 0.86, 0.05, 0.10, "bu");
        }
      }
    }
    M.front = sunk;
  }
  // ---- slabs of the loggias stand proud of the wall
  if (s.style === 7) {
    M.use(PLAIN, PANEL, 0xd8d4ca, { seed });
    for (let k = 0; k < b.floors - 1; k++) M.box(0, G + k * F, -hz - 0.28, hx - 0.1, 0.09, 0.3, "b");
  }
  // ---- desert: beam ends, porch
  if (s.vigas && flat) {
    M.use(PLAIN, BOARDS, 0x5c4231, { seed });
    const n = Math.floor(len / 1.1);
    for (let i = 0; i < n; i++) M.box(-hx + (i + 0.5) * (len / n), H - 0.25, -hz - 0.28, 0.09, 0.09, 0.3, "b");
  }
  if (biome === "moab" && (b.kind === "house" || b.kind === "villa") && onStreet && r() < 0.6) {
    const out = b.band === 0 ? 1.7 : 1.6, y = Math.min(G - 0.55, 2.9);
    M.use(PLAIN, BOARDS, s.timber, { seed });
    M.box(0, y, -hz - out / 2, hx - 0.2, 0.09, out / 2, "b");
    const n = Math.max(2, Math.round(len / 3.6));
    M.use(PLAIN, RENDER, s.timber, { seed, shade: 0.9 });
    for (let i = 0; i <= n; i++) {
      const u = -hx + 0.4 + (i * (len - 0.8)) / n, foot = Math.min(-0.15, site.ground(u, -hz - out + 0.14) - 0.1);
      M.box(u, (y + foot) / 2, -hz - out + 0.14, 0.09, (y - foot) / 2, 0.09, "tu");
    }
  } else if (s.awning && onStreet) {
    // ---- awnings over the shop windows, striped by turns
    const n = Math.max(1, Math.floor(len / 4.1 + 0.5)), w = len / n, col = [0xb2342c, 0x2f6b4a, 0x2a4f7a, 0xd9cfb8, 0xc78a2c][Math.floor(r() * 5)];
    for (let i = 0; i < n; i++) {
      const u = -hx + (i + 0.5) * w, h = w * 0.5 - 0.16, y1 = G - 0.88, y0 = y1 - 0.45, z = -hz - 1.08, bands = 6;
      for (let q = 0; q < bands; q++) {
        const a = u - h + (2 * h * q) / bands, c = u - h + (2 * h * (q + 1)) / bands;
        M.use(CLOTH, RENDER, q % 2 ? 0xe9e4d8 : col, { seed, sway: 0 });
        M.sheet([[c, y0, z], [a, y0, z], [a, y1, -hz - 0.03], [c, y1, -hz - 0.03]]);
        M.poly([[c, y0 - 0.22, z], [a, y0 - 0.22, z], [a, y0, z], [c, y0, z]]);
      }
    }
  }
  // ---- a sign on a bracket, lanterns beside the shop
  if (b.shop && onStreet && s.style < 4) {
    const u = (r() < 0.5 ? -1 : 1) * (hx - 0.5), y = G + 0.55;
    M.use(PLAIN, METAL, 0x24262a, { seed }); M.box(u, y + 0.42, -hz - 0.5, 0.025, 0.025, 0.5, "b");
    M.use(PLAIN, RENDER, s.trim, { seed }); M.box(u, y, -hz - 0.58, 0.05, 0.36, 0.34, "");
    M.use(PLAIN, RENDER, 0xffd9a0, { seed, flags: GLOW });
    M.box(u * 0.96, G - 0.95, -hz - 0.12, 0.09, 0.14, 0.09, "b");
  }
  // ---- flags and race banners on the fronts
  if (b.band === 0 && b.kind !== "villa" && b.kind !== "garage" && b.floors > 1) {
    const cols = [[0xc02a2a, 0xf4efe4], [0x1d3f7a, 0xf4efe4], [0xf2c230, 0x1c1c1e], [0x1e6b4a, 0xf4efe4], [0x202226, 0xf2c230]];
    let hung = 1e3;
    if (r() < 0.36) {
      const [c, ink] = cols[Math.floor(r() * cols.length)], h = Math.min(4.6, H - G - 0.5), w = 0.62, u = (r() < 0.5 ? -1 : 1) * hx * 0.5, y0 = H - h - 0.25, z = -hz - 0.32;
      if (h > 2.4) {
        hung = u;
        const idx = 24 + Math.floor(r() * 8);
        M.use(CLOTH, RENDER, c, { flags: TEXT, seed: idx, trim: ink, sway: 0.25 });
        // the lettering reads upward
        M.sheet([[u + w, y0, z], [u - w, y0, z], [u - w, y0 + h, z], [u + w, y0 + h, z]], [[0, 1], [0, 0], [1, 0], [1, 1]]);
        M.use(PLAIN, METAL, 0x9aa0a6, { seed }); M.box(u, y0 + h + 0.03, -hz - 0.16, w + 0.08, 0.03, 0.18, "b");
      }
    }
    if (r() < 0.5) {
      const n = 1 + Math.floor(r() * 3);
      for (let i = 0; i < n; i++) {
        const u = -hx + ((i + 0.5) * len) / n, y = Math.min(H - 0.4, G + F * 0.9), [c, d] = cols[(i + seed) % cols.length];
        if (Math.abs(u - hung) < 1.9) continue;
        M.use(PLAIN, METAL, 0xd8d8d4, { seed }); M.poly([[u + 0.02, y, -hz], [u - 0.02, y, -hz], [u - 0.02, y + 1.0, -hz - 1.35], [u + 0.02, y + 1.0, -hz - 1.35]]);
        for (let q = 0; q < 2; q++) {
          M.use(CLOTH, RENDER, q ? d : c, { seed: seed + i, sway: 0.5 });
          const za = -hz - 0.35 - q * 0.5, zb = za - 0.5, ya = y + 0.26 + q * 0.37, yb = ya + 0.37;
          M.sheet([[u, ya - 1.15, za], [u, yb - 1.15, zb], [u, yb, zb], [u, ya, za]]);
        }
      }
    }
  }
  if (flat && (b.kind === "office" || b.kind === "flats" || b.kind === "hotel")) {
    // plant rooms and a lift tower
    if (!landmark) M.onRoof(H);
    M.use(PLAIN, PANEL, 0xa9a7a0, { seed });
    M.box(hx * (r() - 0.5), H + 1.4, hz * 0.25, Math.min(2.6, hx * 0.3), 1.4, 1.7, "u");
    M.use(PLAIN, METAL, 0xb6babd, { seed });
    M.box(-hx * 0.5, H + 0.65, -hz * 0.1, 1.1, 0.6, 0.8, "u");
    M.roof = null;
  }
  if (b.kind === "hotel") {
    // name on the roof, canopy over the door
    M.use(PLAIN, RENDER, 0x15181d, { flags: TEXT | GLOW, seed: 200, trim: 0xffe2a8 });
    M.use(PLAIN, METAL, 0x24262a, { seed });
    for (const u of [-3.2, 3.2]) M.box(u, top + 0.5, -hz + 0.5, 0.05, 0.6, 0.05, "");
    letters(M, "HOTEL", 0, top + 0.95, -hz + 0.42, 1.55, 0xffdca0);
    M.use(PLAIN, PANEL, 0x2a2c30, { seed }); M.box(0, G - 0.5, -hz - 0.55, 4.2, 0.12, 0.55, "b");
    M.use(PLAIN, RENDER, 0xffe6bc, { flags: GLOW, seed }); M.box(0, G - 0.63, -hz - 0.54, 3.8, 0.02, 0.42, "tfblr");
    M.use(PLAIN, METAL, 0xb08a4a, { seed });
    M.box(0, G - 0.36, -hz - 1.08, 4.22, 0.03, 0.03, "b");
  }
  if (b.kind === "church") church(M, b, s, biome);
  if (b.kind === "hall") hall(M, b, s, biome);
  if (b.kind === "garage") {
    M.use(PLAIN, PANEL, 0x9c9a94, { seed });
    M.box(hx - 2.2, top / 2 + 1.2, -hz + 2.0, 2.25, top / 2 + 1.3, 2.1, "u");
    M.use(PLAIN, RENDER, 0x1d4f9a, { flags: GLOW, seed }); M.box(hx - 2.2, top + 1.2, -hz - 0.14, 0.95, 0.95, 0.03, "b");
    M.use(PLAIN, RENDER, 0xf4f6f8, { flags: GLOW, seed });
    M.box(hx - 1.85, top + 1.2, -hz - 0.18, 0.11, 0.6, 0.02, "b"); M.box(hx - 2.2, top + 1.7, -hz - 0.18, 0.3, 0.1, 0.02, "b"); M.box(hx - 2.2, top + 1.15, -hz - 0.18, 0.3, 0.1, 0.02, "b"); M.box(hx - 2.55, top + 1.43, -hz - 0.18, 0.1, 0.36, 0.02, "b");
    M.use(PLAIN, METAL, 0xc8ccd0, { seed });
    M.box(0, H + 0.05, -hz + 0.1, hx, 0.05, 0.05, "");
  }
  if (b.kind === "shed") {
    M.use(PLAIN, METAL, 0xb9bdc0, { seed });
    M.onRoof(H);
    for (const u of [-0.5, 0, 0.5]) M.box(u * hx, H + hz * s.pitch * 0.62 + 0.35, -hz * 0.4, 0.5, 0.4, 0.5, "u");
    M.roof = null;
  }
  if (site.door !== NO_DOOR && b.kind !== "church" && b.kind !== "hall") stairs(M, b, s, site);
  M.front = null;
}

/** Steps up to the door: straight on when there are few, else along the wall with a landing and a handrail. */
function stairs(M, b, s, site) {
  const { u, climb, ground } = site, { hx, hz } = b, RISE = 0.17, TREAD = 0.28, seed = s.seed;
  const slab = (x0, x1, z0, z1, y) => { // from the wall outward z0..z1, down into the ground
    const foot = Math.min(ground(x0, -hz - z1), ground(x1, -hz - z1), ground((x0 + x1) / 2, -hz - z0)) - 0.12;
    if (y - foot > 0.02) M.box((x0 + x1) / 2, (y + foot) / 2, -hz - (z0 + z1) / 2, (x1 - x0) / 2, (y - foot) / 2, (z1 - z0) / 2, z0 < 0.01 ? "bu" : "u");
  };
  M.use(PLAIN, PANEL, s.layer === ADOBE ? 0xb08a68 : 0xa8a49a, { seed });
  const w = b.shop ? 0.95 : 0.8, n = Math.ceil((climb - 0.06) / RISE);
  if (n < 1) return;
  if (n <= 4) {
    for (let k = 0; k < n; k++) slab(u - w, u + w, k ? TREAD * k + 0.1 : 0, TREAD * (k + 1) + 0.1, -RISE * k - 0.02);
    return;
  }
  // down along the wall, the way the street climbs, so that fewer steps are needed
  const run = (d) => { const e = u + d * (w + TREAD * n); return Math.abs(e) > hx - 0.1 ? Infinity : -ground(e, -hz - 0.5); };
  const d = run(1) <= run(-1) ? 1 : -1, out = 1.08;
  slab(u - w, u + w, 0, out, -0.02);
  let k = 1, x = u + d * w;
  for (; k < 18; k++) {
    const e = x + d * TREAD, y = -RISE * k - 0.02;
    if (y < ground(e, -hz - 0.5) + 0.04) break;
    slab(Math.min(x, e), Math.max(x, e), 0, out, y);
    x = e;
  }
  M.use(PLAIN, METAL, 0x24262a, { seed });
  const z = -hz - out + 0.05, fall = RISE * (k - 1), x0 = u + d * w;
  for (const [px, py] of [[u - d * w, 0], [x0, 0], [x, -fall]]) M.box(px + (px === x ? -d : px === x0 ? 0 : d) * 0.06, py + 0.45, z, 0.02, 0.47, 0.02, "u");
  M.box(u, 0.92, z, w - 0.04, 0.025, 0.025, "");
  M.box(u - d * (w - 0.06), 0.92, -hz - out / 2, 0.02, 0.025, out / 2 - 0.05, "b");
  const a = [[x0, 0.945], [x, 0.945 - fall]], bar = [[a[0][0], a[0][1] - 0.05, z], [a[1][0], a[1][1] - 0.05, z], [a[1][0], a[1][1], z], [a[0][0], a[0][1], z]];
  M.sheet(d > 0 ? [...bar].reverse() : bar);
}

const GLYPHS = {
  H: [[0, 0, 0.2, 1], [0.6, 0, 0.8, 1], [0.2, 0.42, 0.6, 0.6]],
  O: [[0, 0, 0.2, 1], [0.6, 0, 0.8, 1], [0.2, 0, 0.6, 0.18], [0.2, 0.82, 0.6, 1]],
  T: [[0.3, 0, 0.5, 0.82], [0, 0.82, 0.8, 1]],
  E: [[0, 0, 0.2, 1], [0.2, 0, 0.75, 0.18], [0.2, 0.41, 0.65, 0.59], [0.2, 0.82, 0.75, 1]],
  L: [[0, 0, 0.2, 1], [0.2, 0, 0.75, 0.18]],
};
/** Block letters that glow, readable from the street (their left is the local +x side). */
function letters(M, text, x, y, z, size, color) {
  M.use(PLAIN, RENDER, color, { flags: GLOW });
  const w = size * 1.0;
  [...text].forEach((ch, i) => {
    const left = x + (text.length * w) / 2 - i * w;
    for (const [a, b, c, d] of GLYPHS[ch] ?? []) M.box(left - ((a + c) / 2) * size, y + ((b + d) / 2) * size, z, ((c - a) / 2) * size, ((d - b) / 2) * size, 0.08, "");
  });
}

/** Tower with a spire, an onion or a belfry, a porch and a rose window. */
function church(M, b, s, biome) {
  const { hx, hz } = b, H = s.wallH, seed = s.seed, w = 3.1, tx = hx - w + 0.3, tz = -hz + w - 1.0;
  const h = biome === "moab" ? 13 : biome === "eifel" ? 21 : 23, y0 = b.low - b.y;
  const wall = (y1, y2, flags) => {
    const W = [2 * w, y2, y2, 0];
    M.use(FACADE, s.layer, s.tint, { style: 4, flags, seed: seed + 1, trim: s.trim, wall: W });
    M.side(tx + w, tz - w, tx - w, tz - w, y1, y2); M.side(tx - w, tz + w, tx + w, tz + w, y1, y2);
    M.side(tx - w, tz - w, tx - w, tz + w, y1, y2); M.side(tx + w, tz + w, tx + w, tz - w, y1, y2);
  };
  wall(y0, h, BLIND);
  // belfry openings and clock on each side
  const dark = 0x14161a;
  for (const [nx, nz] of [[0, -1], [0, 1], [1, 0], [-1, 0]]) {
    // u to the right as seen from outside
    const q = (u, y, o) => [tx + nx * (w + o) + nz * u, y, tz + nz * (w + o) - nx * u];
    const quad = (u0, u1, ya, yb, o) => M.poly([q(u0, ya, o), q(u1, ya, o), q(u1, yb, o), q(u0, yb, o)]);
    M.use(PLAIN, BOARDS, dark, { seed });
    for (const u of [-1.0, 1.0]) quad(u - 0.55, u + 0.55, h - 3.6, h - 1.1, 0.02);
    if (biome !== "moab") {
      M.use(PLAIN, RENDER, 0xf2ead2, { flags: GLOW, seed, glow: 0.3 });
      const c = h - 5.6, ring = [];
      for (let k = 0; k < 12; k++) { const a = (k / 12) * Math.PI * 2; ring.push(q(Math.cos(a) * 1.05, c + Math.sin(a) * 1.05, 0.05)); }
      M.poly(ring);
      M.use(PLAIN, RENDER, 0x1a1a1c, { seed });
      quad(-0.05, 0.05, c, c + 0.85, 0.08); quad(-0.03, 0.55, c - 0.05, c + 0.05, 0.08);
    }
  }
  M.use(PLAIN, RENDER, 0xd8cfbc, { seed }); M.box(tx, h + 0.1, tz, w + 0.25, 0.16, w + 0.25, "");
  const cone = (rad, y1, y2, r2, sides, layer, tint) => {
    M.use(ROOF, layer, tint, { seed });
    for (let k = 0; k < sides; k++) {
      const a = ((k + 0.5) / sides) * Math.PI * 2, c = ((k + 1.5) / sides) * Math.PI * 2;
      const P = (ang, rr, y) => [tx + Math.sin(ang) * rr, y, tz + Math.cos(ang) * rr];
      if (r2 > 0.02) M.poly([P(a, rad, y1), P(c, rad, y1), P(c, r2, y2), P(a, r2, y2)]);
      else M.poly([P(a, rad, y1), P(c, rad, y1), [tx, y2, tz]]);
    }
  };
  if (biome === "eifel") {
    cone(w * 1.44, h + 0.26, h + 3.2, w * 0.98, 4, SLATE, 0x434950);
    cone(w * 0.98, h + 3.2, h + 15.5, 0, 4, SLATE, 0x434950);
  } else if (biome === "moab") {
    cone(w * 1.44, h + 0.26, h + 3.0, 0, 4, TILE, 0x9a5a40);
  } else {
    // onion
    const prof = [[1.36, 0.26], [1.02, 1.1], [0.86, 1.7], [1.14, 2.6], [1.2, 3.4], [0.98, 4.5], [0.52, 5.6], [0.2, 6.6], [0.14, 7.6], [0, 9.6]];
    for (let k = 0; k + 1 < prof.length; k++) cone(w * prof[k][0], h + prof[k][1], h + prof[k + 1][1], w * prof[k + 1][0], 8, SLATE, 0x3f6a5c);
  }
  const tipY = h + (biome === "eifel" ? 15.4 : biome === "moab" ? 2.9 : 9.5);
  M.use(PLAIN, METAL, 0xc9a24a, { seed }); M.box(tx, tipY + 0.7, tz, 0.05, 0.8, 0.05, "u"); M.box(tx, tipY + 1.0, tz, 0.35, 0.05, 0.05, "");
  // buttresses between the windows, a plinth and an eaves moulding
  const nave = baysOf(2 * hx, 4);
  M.use(PLAIN, biome === "alpine" ? STONE : s.layer, biome === "alpine" ? 0xb9b2a4 : s.tint, { seed, shade: 0.94 });
  for (let k = 0; k <= nave; k++) for (const z of [-1, 1]) {
    const u = clamp(-hx + (k * 2 * hx) / nave, -hx + 0.4, hx - 0.4);
    if (z < 0 && u > tx - w - 0.4) continue;
    M.box(u, H * 0.34, z * (hz + 0.35), 0.38, H * 0.36, 0.36, "u"); M.box(u, H * 0.76, z * (hz + 0.16), 0.32, H * 0.08, 0.17, "u");
  }
  M.use(PLAIN, RENDER, 0xcfc8b8, { seed });
  M.box(0, H - 0.12, 0, hx + 0.1, 0.12, hz + 0.12, "tu");
  // porch with steps
  const px = -hx * 0.2;
  M.use(PLAIN, s.layer, s.tint, { seed, shade: 0.95 });
  M.box(px - 1.6, 1.9, -hz - 0.5, 0.3, 2.0, 0.5, "bu"); M.box(px + 1.6, 1.9, -hz - 0.5, 0.3, 2.0, 0.5, "bu");
  M.use(ROOF, s.roofLayer, s.roofTint, { seed });
  M.poly([[px, 5.5, -hz - 1.15], [px - 2.2, 3.7, -hz - 1.15], [px - 2.2, 3.7, -hz + 0.1], [px, 5.5, -hz + 0.1]]);
  M.poly([[px + 2.2, 3.7, -hz - 1.15], [px, 5.5, -hz - 1.15], [px, 5.5, -hz + 0.1], [px + 2.2, 3.7, -hz + 0.1]]);
  M.use(PLAIN, s.layer, s.tint, { seed }); M.poly([[px + 2.0, 3.75, -hz - 1.0], [px - 2.0, 3.75, -hz - 1.0], [px, 5.35, -hz - 1.0]]);
  M.use(PLAIN, BOARDS, 0x4a3222, { seed }); M.box(px, 1.6, -hz - 0.06, 1.2, 1.7, 0.05, "bu");
  M.use(PLAIN, PANEL, 0xb5b0a4, { seed });
  M.box(px, -0.05, -hz - 1.1, 2.6, 0.12, 1.1, "b"); M.box(px, -0.2, -hz - 1.35, 3.0, 0.12, 1.35, "b");
}

/** Clock turret, balcony with flags, a broad stair. */
function hall(M, b, s, biome) {
  const { hx, hz } = b, H = s.wallH, seed = s.seed, top = s.roof === "flat" ? H + s.parapet : H, G = s.h.ground;
  const ridge = s.roof === "hip" ? H + (hz + s.over) * s.pitch - s.over * s.pitch * 0.4 : top;
  const w = 1.7, y0 = top - 0.2, y1 = ridge + 2.6, z = -hz * 0.35;
  M.use(PLAIN, s.layer, s.tint, { seed }); M.box(0, (y0 + y1) / 2, z, w, (y1 - y0) / 2, w, "u");
  M.use(PLAIN, RENDER, 0xcfc8b8, { seed }); M.box(0, y1 + 0.08, z, w + 0.2, 0.12, w + 0.2, "");
  M.use(PLAIN, RENDER, 0xf2ead2, { flags: GLOW, seed, glow: 0.3 });
  const ring = [];
  for (let k = 0; k < 12; k++) { const a = (k / 12) * Math.PI * 2; ring.push([-Math.cos(a) * 1.05, y1 - 1.5 + Math.sin(a) * 1.05, z - w - 0.04]); }
  M.poly(ring);
  M.use(PLAIN, RENDER, 0x1a1a1c, { seed }); M.box(0, y1 - 1.1, z - w - 0.06, 0.05, 0.42, 0.01, "b"); M.box(0.28, y1 - 1.5, z - w - 0.06, 0.3, 0.05, 0.01, "b");
  M.use(ROOF, biome === "moab" ? TILE : SLATE, biome === "moab" ? 0x9a5a40 : 0x4a5a56, { seed });
  const e = w + 0.3, yt = y1 + 0.2, tip = [0, y1 + 4.4, z];
  M.poly([[e, yt, z - e], [-e, yt, z - e], tip]); M.poly([[-e, yt, z + e], [e, yt, z + e], tip]);
  M.poly([[-e, yt, z - e], [-e, yt, z + e], tip]); M.poly([[e, yt, z + e], [e, yt, z - e], tip]);
  M.use(PLAIN, RENDER, 0xd9d2c2, { seed });
  M.box(0, G + 0.05, -hz - 0.7, 4.4, 0.12, 0.7, "b"); M.box(0, G + 0.95, -hz - 1.34, 4.4, 0.07, 0.07, "");
  for (let k = 0; k <= 14; k++) M.box(-4.3 + k * 0.614, G + 0.52, -hz - 1.34, 0.07, 0.38, 0.07, "tu");
  for (const u of [-3.6, 0, 3.6]) {
    M.use(CLOTH, RENDER, u ? 0xc02a2a : 0xf4efe4, { seed: 7 + u, sway: 0.4 });
    M.sheet([[u + 0.6, G + 1.1, -hz - 1.5], [u - 0.6, G + 1.1, -hz - 1.5], [u - 0.6, G + 3.9, -hz - 1.2], [u + 0.6, G + 3.9, -hz - 1.2]]);
  }
}

// ------------------------------------------- Ground

/** Where paved strips almost meet, single cells stay open and grass shows in the pavement: closes every hole of at most `most` cells. */
export function closeHoles(pave, road, W, H, most = 12) {
  const open = (k) => pave[k] > -0.02 && road[k] > -0.02, seen = new Uint8Array(W * H), cells = [];
  let closed = 0;
  for (let k = 0; k < W * H; k++) {
    if (seen[k] || !open(k)) continue;
    cells.length = 0; cells.push(k); seen[k] = 1;
    let rim = false; // a hole at the edge of the plan is open land
    for (let c = 0; c < cells.length; c++) {
      const q = cells[c], i = q % W, j = (q - i) / W;
      if (i === 0 || j === 0 || i === W - 1 || j === H - 1) { rim = true; continue; }
      for (let v = -W; v <= W; v += W) for (let u = -1; u <= 1; u++) if (!seen[q + v + u] && open(q + v + u)) { seen[q + v + u] = 1; cells.push(q + v + u); }
    }
    if (rim || cells.length > most) continue;
    for (const q of cells) pave[q] = -0.3;
    closed++;
  }
  return closed;
}

/** Plan of the town in a texture: r = metres to a carriageway, g = to paving, b = lamp light, a = kind of paving. */
function townMap(plan, track, walls = []) {
  const n = track.n ?? track.center.length;
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  const grow = (x, z, r) => { x0 = Math.min(x0, x - r); x1 = Math.max(x1, x + r); z0 = Math.min(z0, z - r); z1 = Math.max(z1, z + r); };
  for (const b of plan.buildings) grow(b.x, b.z, 26);
  for (let i = 0; i < n; i += 3) grow(track.center[i][0], track.center[i][2], 48);
  const cell = 1.6, W = Math.ceil((x1 - x0) / cell), H = Math.ceil((z1 - z0) / cell), far = 8;
  const road = new Float32Array(W * H).fill(far), pave = new Float32Array(W * H).fill(far), light = new Float64Array(W * H), kind = new Uint8Array(W * H);
  const stamp = (x, z, r, visit) => {
    const i0 = Math.max(0, Math.floor((x - r - x0) / cell)), i1 = Math.min(W - 1, Math.ceil((x + r - x0) / cell));
    const j0 = Math.max(0, Math.floor((z - r - z0) / cell)), j1 = Math.min(H - 1, Math.ceil((z + r - z0) / cell));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) visit(j * W + i, x0 + (i + 0.5) * cell, z0 + (j + 0.5) * cell);
  };
  const rect = (field, q, more, mark = 0) => {
    const hx = q.hx + more, hz = q.hz + more;
    stamp(q.x, q.z, Math.hypot(hx, hz) + far, (k, x, z) => {
      const dx = x - q.x, dz = z - q.z, u = Math.abs(dx * q.rx + dz * q.rz) - hx, v = Math.abs(dz * q.rx - dx * q.rz) - hz;
      const d = u > 0 && v > 0 ? Math.hypot(u, v) : Math.max(u, v);
      if (d < field[k]) field[k] = d;
      if (mark && d < 1) kind[k] = mark;
    });
  };
  const line = (field, pts, half, reach = half + far) => {
    for (let s = 0; s + 1 < pts.length; s++) {
      const [ax, az] = pts[s], [bx, bz] = pts[s + 1], ux = bx - ax, uz = bz - az, l2 = ux * ux + uz * uz || 1;
      stamp((ax + bx) / 2, (az + bz) / 2, Math.sqrt(l2) / 2 + reach, (k, x, z) => {
        const t = clamp(((x - ax) * ux + (z - az) * uz) / l2, 0, 1), d = Math.hypot(x - ax - ux * t, z - az - uz * t) - half;
        if (d < field[k]) field[k] = d;
      });
    }
  };
  for (const st of plan.streets) {
    if (st.kind === "side") {
      // they end square behind the rail
      const [[ax, az], [bx, bz]] = st.pts, l = Math.hypot(bx - ax, bz - az) || 1, q = { x: (ax + bx) / 2, z: (az + bz) / 2, rx: (bx - ax) / l, rz: (bz - az) / l, hx: l / 2, hz: st.half };
      rect(road, q, 0); rect(pave, { ...q, hz: st.half + 4.1 }, 0); // up to the walls of the corner houses
      continue;
    }
    line(road, st.pts, st.half);
    line(pave, st.pts, st.half + 2.1);
  }
  for (const t of plan.turns) { line(road, [[t.x, t.z], [t.x + 0.01, t.z]], t.r); line(pave, [[t.x, t.z], [t.x + 0.01, t.z]], t.r + 1.9); }
  for (const f of plan.fronts) line(pave, f, 3.1);
  for (const b of plan.buildings) rect(pave, b, b.edge < 0.62 && b.band < 3 && b.kind !== "villa" ? 1.95 : 0.75);
  for (const q of plan.paved) { rect(pave, q, 0.4, q.kind === "square" ? 1 : 0); if (q.kind === "lot") rect(road, q, -0.3); }
  for (const q of plan.hard) rect(pave, q, 1.2);
  for (const l of plan.lights) {
    const r = l.r ?? 11;
    stamp(l.x, l.z, r, (k, x, z) => { const d = Math.hypot(x - l.x, z - l.z) / r; if (d < 1) light[k] += (l.k ?? 1) * (1 - d * d) ** 2; });
  }
  // The strip between the race road and the houses, as [metres from the edge of the road, metres to the nearest wall or rail]: hard everywhere
  const strip = new Uint8Array(W * H * 2), beside = new Float32Array(W * H).fill(99), wall = new Float32Array(W * H).fill(99);
  for (let i = 0; i < n; i++) {
    const a = track.center[i], b = track.center[(i + 1) % n], ux = b[0] - a[0], uz = b[2] - a[2], l2 = ux * ux + uz * uz || 1, wa = track.width[i] / 2, wb = track.width[(i + 1) % n] / 2;
    stamp((a[0] + b[0]) / 2, (a[2] + b[2]) / 2, Math.max(wa, wb) + Math.sqrt(l2) / 2 + 14, (k, x, z) => {
      const t = clamp(((x - a[0]) * ux + (z - a[2]) * uz) / l2, 0, 1), d = Math.hypot(x - a[0] - ux * t, z - a[2] - uz * t) - wa - (wb - wa) * t;
      if (d < beside[k]) beside[k] = d;
    });
  }
  for (const [a, b] of walls) {
    const ux = b[0] - a[0], uz = b[2] - a[2], l2 = ux * ux + uz * uz || 1;
    stamp((a[0] + b[0]) / 2, (a[2] + b[2]) / 2, Math.sqrt(l2) / 2 + 5, (k, x, z) => {
      const t = clamp(((x - a[0]) * ux + (z - a[2]) * uz) / l2, 0, 1), d = Math.hypot(x - a[0] - ux * t, z - a[2] - uz * t);
      if (d < wall[k]) wall[k] = d;
    });
  }
  for (let k = 0; k < W * H; k++) {
    if (beside[k] < 99) pave[k] = Math.min(pave[k], Math.max(0.25 - beside[k], beside[k] - 9.6));
    strip[k * 2] = clamp(beside[k] * 16 + 32, 0, 255); strip[k * 2 + 1] = clamp(wall[k] * 50, 0, 255);
  }
  closeHoles(pave, road, W, H);
  const stripTex = new THREE.DataTexture(strip, W, H, THREE.RGFormat);
  stripTex.minFilter = stripTex.magFilter = THREE.LinearFilter; stripTex.generateMipmaps = false; stripTex.needsUpdate = true;
  const data = new Uint8Array(W * H * 4);
  const bake = (k) => {
    data[k * 4] = clamp(128 - road[k] * 15.9, 0, 255); data[k * 4 + 1] = clamp(128 - pave[k] * 15.9, 0, 255);
    data[k * 4 + 2] = clamp(light[k] * 150, 0, 255); data[k * 4 + 3] = kind[k] ? 255 : 0;
  };
  for (let k = 0; k < W * H; k++) bake(k);
  const tex = new THREE.DataTexture(data, W, H, THREE.RGBAFormat);
  tex.minFilter = tex.magFilter = THREE.LinearFilter; tex.generateMipmaps = false; tex.needsUpdate = true;
  /** Metres to the nearest paving (negative on it). */
  const paveAt = (x, z) => {
    const i = Math.floor((x - x0) / cell), j = Math.floor((z - z0) / cell);
    return i < 0 || j < 0 || i >= W || j >= H ? far : Math.min(pave[j * W + i], road[j * W + i]);
  };
  /** Puts out the light of one street lamp, or lights it again. */
  const dark = new Set();
  const lampSet = (x, z, on, r = 11) => {
    const id = x + "," + z;
    if (on === !dark.has(id)) return;
    if (on) dark.delete(id); else dark.add(id);
    stamp(x, z, r, (k, px, pz) => {
      const d = Math.hypot(px - x, pz - z) / r;
      if (d < 1) { light[k] += (on ? 1 : -1) * (1 - d * d) ** 2; data[k * 4 + 2] = clamp(light[k] * 150, 0, 255); }
    });
    tex.needsUpdate = true;
  };
  return { tex, strip: stripTex, rect: new THREE.Vector4(x0, z0, 1 / (W * cell), 1 / (H * cell)), paveAt, lampSet };
}

function pavingMaterial(uniforms) {
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xffffff, roughness: 0.92, metalness: 0, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 });
  mat.name = "Town paving";
  mat.customProgramCacheKey = () => "TownPaving_v4_" + atmoCacheKey(ATMO);
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>
precision highp sampler2DArray;
uniform sampler2DArray uCityAlb;
uniform sampler2DArray uCityNrm;
uniform sampler2D uTownMap;
uniform sampler2D uTownStrip;
uniform vec4 uTownRect;`)
      .replace("#include <map_fragment>", `
vec2 gp = vAtmoWorldPos.xz;
vec4 town = texture2D( uTownMap, ( gp - uTownRect.xy ) * uTownRect.zw );
float gRoad = ( town.r - 0.50196 ) * 16.04, gPave = ( town.g - 0.50196 ) * 16.04;
vec2 gst = gp / 2.56;
vec4 gBig = texture( uCityAlb, vec3( gp / 23.0, 0.0 ) );
vec4 gSlab = texture( uCityAlb, vec3( gst, 10.0 ) ), gSett = texture( uCityAlb, vec3( gst, 11.0 ) ), gTar = texture( uCityAlb, vec3( gst * 0.8, 12.0 ) );
vec2 nSlab = texture( uCityNrm, vec3( gst, 10.0 ) ).xy, nSett = texture( uCityNrm, vec3( gst, 11.0 ) ).xy, nTar = texture( uCityNrm, vec3( gst * 0.8, 12.0 ) ).xy;
float gFw = max( fwidth( gRoad ), 0.02 );
if ( max( gPave, gRoad ) < 0.0 ) discard;
// Beside the race road: cobbles up to the foot of the wall, driven on by nobody and never swept in the joints
vec2 gRace = texture2D( uTownStrip, ( gp - uTownRect.xy ) * uTownRect.zw ).rg;
float gOff = gRace.x * 15.94 - 2.0, gWall = gRace.y * 5.1, gStrip = ( 1.0 - smoothstep( 9.0, 9.7, gOff ) ) * step( 0.0, 9.9 - gOff );
gRoad = mix( gRoad, min( gRoad, -1.0 ), smoothstep( 7.6, 7.0, gOff ) );
float gCobble = max( town.a, gStrip * smoothstep( -0.4, 0.4, 6.4 - gOff + ( gBig.g - 0.5 ) * 3.0 ) );
float gIsRoad = smoothstep( -gFw, gFw, gRoad );
float gKerb = ( 1.0 - gIsRoad ) * ( 1.0 - smoothstep( 0.20, 0.20 + gFw, -gRoad ) );
vec3 gCol = mix( gSlab.rgb * vec3( 0.47, 0.455, 0.43 ), gSett.rgb * vec3( 0.46, 0.43, 0.39 ), gCobble );
gCol *= 0.70 + 0.42 * gBig.r;
vec3 gTarC = gTar.rgb * vec3( 0.125, 0.127, 0.132 ) * ( 0.74 + 0.4 * gBig.g );
float gGutter = 1.0 - smoothstep( 0.05, 0.42, gRoad );
gTarC *= 1.0 - 0.32 * gGutter;
gCol = mix( gCol, gTarC, gIsRoad );
gCol = mix( gCol, vec3( 0.44, 0.43, 0.41 ) * ( 0.75 + 0.35 * gTar.r ), gKerb );
float gEdge = 1.0 - smoothstep( 0.14, 0.14 + max( fwidth( gPave ), 0.02 ), max( gPave, gRoad ) );
gCol = mix( gCol, vec3( 0.36, 0.35, 0.33 ), gEdge * 0.8 );
// Dust, rubber crumbs and leaf litter gather away from the wheels: a film near the road, a dark line at the foot of the wall
vec4 gDrift = texture( uCityAlb, vec3( gp / 5.3 + 0.4, 0.0 ) );
float gFilm = gStrip * smoothstep( 0.30, 0.95, gDrift.g * 0.55 + gBig.b * 0.45 ), gFoot = exp( - gWall * gWall / 0.10 ) + 0.45 * exp( - gWall / 0.55 );
gCol = mix( gCol, vec3( 0.205, 0.190, 0.165 ), 0.42 * gFilm );
gCol = mix( gCol, vec3( 0.075, 0.068, 0.058 ), clamp( gFoot * ( 0.45 + 0.7 * gDrift.r ), 0.0, 0.82 ) );
gCol *= 1.0 - 0.26 * gStrip * smoothstep( 2.4, 1.1, gOff ) * gBig.r;
vec2 gN = mix( mix( nSlab, nSett, gCobble ), nTar, gIsRoad ) - 0.5;
// By night the lamps are aimed at the road: its margin is never the brighter of the two
diffuseColor.rgb = gCol * ( 0.64 * ( 1.0 - 0.30 * gStrip * uNightDarken * min( 1.0, uNightLampStrength ) ) );`)
      .replace("#include <normal_fragment_maps>", `
{
  float nearK = 1.0 - smoothstep( 25.0, 110.0, length( vViewPosition ) );
  vec3 nW = normalize( vec3( gN.x * nearK, 1.0, -gN.y * nearK ) );
  normal = normalize( mix( normal, ( viewMatrix * vec4( nW, 0.0 ) ).xyz, 0.8 ) );
}`)
      .replace("#include <emissivemap_fragment>", "totalEmissiveRadiance = diffuseColor.rgb * vec3( 1.0, 0.72, 0.42 ) * ( town.b * uNightLampStrength * 2.9 * ( 1.0 - 0.45 * gStrip ) );");
    applyWorldAtmosphere(shader, { ...ATMO, wetDarken: 0.76 });
    // Wet stone is dark: only the tops of the stones, and here and there a film of water, throw the sky back
    shader.fragmentShader = shader.fragmentShader.replace("#include <lights_physical_fragment>", `#include <lights_physical_fragment>
{
  float gTop = smoothstep( 0.30, 0.72, mix( mix( gSlab.g, gSett.g, gCobble ), gTar.g, gIsRoad ) ), gPool = smoothstep( 0.60, 0.80, gBig.b * 0.6 + gDrift.r * 0.4 );
  material.specularF90 = mix( 1.0, 0.10 + 0.22 * gTop + 0.45 * gPool, atmoWetMask );
  material.roughness = mix( material.roughness, mix( 0.55, 0.22, gPool ), atmoWetMask );
}`)
      .replace("#include <common>", `#include <common>\n${LAMP_WET_PARS}`)
      .replace("#include <opaque_fragment>", `// By night the wet stone is darker still between the lamps it shows
outgoingLight *= 1.0 - 0.3 * atmoWetMask * uNightDarken;
${lampsOnWetPaving("atmoWetMask")}#include <opaque_fragment>`);
  };
  return mat;
}

/** The terrain's own triangles again wherever there is paving, so nothing can float or sink. */
function buildPaving(track, map, mat, desert) {
  const { verts, tris } = track, vcount = verts.length / 3;
  // the loose kerb strips of the physics mesh lie on the road, far from any paving
  const list = [], P = (k) => [verts[k * 3], verts[k * 3 + 2]];
  for (let t = 0; t < tris.length; t += 3) {
    const a = tris[t], b = tris[t + 1], c = tris[t + 2], A = P(a), B = P(b), C = P(c);
    const step = Math.max(Math.hypot(A[0] - B[0], A[1] - B[1]), Math.hypot(C[0] - B[0], C[1] - B[1])) / 3 + 0.4;
    let on = false;
    for (let i = 0; i <= 3 && !on; i++) for (let j = 0; j + i <= 3 && !on; j++) {
      const u = i / 3, v = j / 3, w = 1 - u - v;
      on = map.paveAt(A[0] * w + B[0] * u + C[0] * v, A[1] * w + B[1] * u + C[1] * v) < step;
    }
    if (on) list.push(a, b, c);
  }
  // only the corners that are used, so that nothing else goes to the graphics card
  const at = new Int32Array(vcount).fill(-1), pos = [], idx = list.map((k) => {
    if (at[k] < 0) { at[k] = pos.length / 3; pos.push(verts[k * 3], verts[k * 3 + 1], verts[k * 3 + 2]); }
    return at[k];
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(pos), 3));
  g.setIndex(idx); g.computeVertexNormals(); g.computeBoundingBox();
  // Cut into quarters of the town, so that what lies behind the driver is not drawn; all share one set of corners
  const box = g.boundingBox, group = new THREE.Group(), quarters = [[], [], [], [], [], []];
  const wide = box.max.x - box.min.x > box.max.z - box.min.z, [cu, cv] = !desert ? [2, 2] : wide ? [3, 2] : [2, 3]; // an adobe town has more houses, so its ground must cost less
  for (let t = 0; t < idx.length; t += 3) {
    const x = (pos[idx[t] * 3] + pos[idx[t + 1] * 3] + pos[idx[t + 2] * 3]) / 3, z = (pos[idx[t] * 3 + 2] + pos[idx[t + 1] * 3 + 2] + pos[idx[t + 2] * 3 + 2]) / 3;
    const u = Math.min(cu - 1, Math.floor(((x - box.min.x) / (box.max.x - box.min.x)) * cu)), v = Math.min(cv - 1, Math.floor(((z - box.min.z) / (box.max.z - box.min.z)) * cv));
    quarters[v * cu + u].push(idx[t], idx[t + 1], idx[t + 2]);
  }
  for (const own of quarters) {
    if (!own.length) continue;
    const q = new THREE.BufferGeometry(), span = new THREE.Box3();
    q.setAttribute("position", g.attributes.position); q.setAttribute("normal", g.attributes.normal);
    q.setIndex(own);
    for (const k of own) span.expandByPoint(_v.set(pos[k * 3], pos[k * 3 + 1], pos[k * 3 + 2]));
    q.boundingBox = span; q.boundingSphere = span.getBoundingSphere(new THREE.Sphere());
    const m = new THREE.Mesh(q, mat);
    m.name = "Town paving"; m.renderOrder = 2.2; m.receiveShadow = true; m.userData.skipShadowCast = true; m.userData.skipProbe = true;
    group.add(m);
  }
  return group;
}

/** Paint on the ground: thin quads that follow the terrain. */
function buildMarkings(plan, layout, uniforms) {
  const pos = [], idx = [];
  const strip = (x, z, dx, dz, half, len) => {
    // centre, unit direction of its length, half width, length
    const k = Math.max(1, Math.ceil(len / 1.6));
    for (let i = 0; i <= k; i++) {
      const s = (i / k - 0.5) * len;
      for (const w of [-half, half]) {
        const px = x + dx * s - dz * w, pz = z + dz * s + dx * w;
        pos.push(px, layout.sampleGroundHeight(px, pz) + 0.012, pz);
      }
      const b = pos.length / 3;
      if (i) idx.push(b - 4, b - 3, b - 2, b - 2, b - 3, b - 1);
    }
  };
  for (const z of plan.zebras) {
    // bars along the direction of travel of the side street
    const n = Math.floor((2 * z.half - 0.3) / 1.0);
    for (let k = 0; k < n; k++) {
      const u = (k - (n - 1) / 2) * 1.0;
      strip(z.x + z.rx * u, z.z + z.rz * u, -z.rz, z.rx, 0.25, z.len);
    }
  }
  /** Is this on a junction or in a turning place? No centre line runs there. */
  const crossing = (self, x, z) => plan.turns.some((t) => Math.hypot(x - t.x, z - t.z) < t.r + 0.6) || plan.streets.some((st) => {
    if (st === self) return false;
    for (let k = 1; k < st.pts.length; k++) {
      const [ax, az] = st.pts[k - 1], ux = st.pts[k][0] - ax, uz = st.pts[k][1] - az;
      const f = clamp(((x - ax) * ux + (z - az) * uz) / (ux * ux + uz * uz || 1), 0, 1);
      if (Math.hypot(x - ax - ux * f, z - az - uz * f) < st.half + 1.6) return true;
    }
    return false;
  });
  for (const st of plan.streets) {
    let carry = 2;
    for (let s = 0; s + 1 < st.pts.length; s++) {
      const [ax, az] = st.pts[s], [bx, bz] = st.pts[s + 1], l = Math.hypot(bx - ax, bz - az) || 1, dx = (bx - ax) / l, dz = (bz - az) / l;
      const start = st.kind === "side" ? 6.5 : 0, stop = st.kind === "side" ? l - 3 : l;
      for (; carry < l; carry += 5.5) {
        const x = ax + dx * carry, z = az + dz * carry;
        if (carry > start && carry < stop && !crossing(st, x, z)) strip(x, z, dx, dz, 0.055, 2.2);
      }
      carry -= l;
    }
  }
  for (const q of plan.paved) {
    if (q.kind !== "lot") continue;
    for (const v of [-4.6, 4.6]) {
      for (let k = 0; k <= 11; k++) {
        const u = -14.52 + k * 2.64;
        strip(q.x + q.rx * u - q.rz * v, q.z + q.rz * u + q.rx * v, -q.rz, q.rx, 0.05, 4.8);
      }
    }
  }
  if (!pos.length) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(pos), 3));
  g.setIndex(idx); g.computeVertexNormals(); g.computeBoundingSphere();
  const mat = new THREE.MeshStandardMaterial({ color: 0xb9b8b2, roughness: 0.7, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -6, side: THREE.DoubleSide });
  mat.customProgramCacheKey = () => "TownRoadPaint_v1_" + atmoCacheKey(ATMO);
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.fragmentShader = shader.fragmentShader.replace("#include <common>", "#include <common>\nuniform sampler2D uTownMap;\nuniform vec4 uTownRect;")
      .replace("#include <emissivemap_fragment>", "totalEmissiveRadiance = diffuseColor.rgb * vec3( 1.0, 0.72, 0.42 ) * texture2D( uTownMap, ( vAtmoWorldPos.xz - uTownRect.xy ) * uTownRect.zw ).b * uNightLampStrength * 1.6;");
    applyWorldAtmosphere(shader, ATMO);
  };
  const m = new THREE.Mesh(g, mat);
  m.name = "Town road paint"; m.renderOrder = 2.3; m.userData.skipShadowCast = true; m.userData.skipProbe = true;
  return m;
}

// ------------------------------------------- Street furniture

/** Small models from boxes and tubes with a colour and a glow per part. y = 0 is the ground. */
class Smith {
  constructor() { this.parts = []; }
  add(geo, color, glow = 0, x = 0, y = 0, z = 0) {
    const g = geo.index ? geo.toNonIndexed() : geo, n = g.attributes.position.count, c = new Float32Array(n * 3), l = new Float32Array(n);
    g.translate(x, y, z); _c.set(color);
    for (let k = 0; k < n; k++) { c[k * 3] = _c.r; c[k * 3 + 1] = _c.g; c[k * 3 + 2] = _c.b; l[k] = glow; }
    g.setAttribute("color", new THREE.BufferAttribute(c, 3)); g.setAttribute("aGlow", new THREE.BufferAttribute(l, 1));
    this.parts.push(g);
    return this;
  }
  box(x, y, z, hx, hy, hz, color, glow = 0, tilt = 0) {
    const g = new THREE.BoxGeometry(2 * hx, 2 * hy, 2 * hz);
    if (tilt) g.rotateX(tilt);
    return this.add(g, color, glow, x, y, z);
  }
  tube(x, y0, y1, z, r0, r1, color, sides = 7, glow = 0) {
    return this.add(new THREE.CylinderGeometry(r1, r0, y1 - y0, sides, 1, false), color, glow, x, (y0 + y1) / 2, z);
  }
  done() {
    const total = this.parts.reduce((s, g) => s + g.attributes.position.count, 0), out = new THREE.BufferGeometry();
    for (const [name, size] of [["position", 3], ["normal", 3], ["uv", 2], ["color", 3], ["aGlow", 1]]) {
      const a = new Float32Array(total * size);
      let o = 0;
      for (const g of this.parts) { a.set(g.attributes[name].array.subarray(0, g.attributes.position.count * size), o); o += g.attributes.position.count * size; }
      out.setAttribute(name, new THREE.BufferAttribute(a, size));
    }
    out.computeBoundingSphere();
    return out;
  }
}

function furnitureModels(biome) {
  const iron = 0x25292c, wood = 0x8a6242, stone = 0xa8a49a, S = () => new Smith();
  const lamp = S().tube(0, 0, 0.7, 0, 0.13, 0.09, iron, 8).tube(0, 0.7, 4.75, 0, 0.065, 0.05, iron, 6);
  if (biome === "moab") {
    lamp.box(0, 4.8, 0.55, 0.035, 0.035, 0.6, iron).box(0, 4.76, 1.15, 0.14, 0.05, 0.34, 0x3a3f43).box(0, 4.7, 1.15, 0.11, 0.015, 0.28, 0xffd9a4, 1.5);
  } else {
    lamp.box(0, 4.78, 0.32, 0.03, 0.03, 0.36, iron).box(0, 4.62, 0.62, 0.02, 0.14, 0.02, iron);
    lamp.add(new THREE.CylinderGeometry(0.2, 0.13, 0.42, 6), 0xffd6a0, 1.35, 0, 4.24, 0.62).add(new THREE.ConeGeometry(0.29, 0.2, 6), iron, 0, 0, 4.55, 0.62).add(new THREE.CylinderGeometry(0.13, 0.09, 0.07, 6), iron, 0, 0, 4.0, 0.62);
  }
  const light = S().tube(0, 0, 2.7, 0, 0.07, 0.06, 0x4a4f52, 7).box(0, 3.15, 0, 0.16, 0.5, 0.13, 0x16181a).box(0, 3.15, 0.0, 0.24, 0.6, 0.02, 0x16181a);
  for (const s of [-1, 1]) {
    light.box(0, 3.47, s * 0.14, 0.09, 0.09, 0.02, 0xff2a1a, 1.4).box(0, 3.15, s * 0.14, 0.09, 0.09, 0.02, 0x4a3410).box(0, 2.83, s * 0.14, 0.09, 0.09, 0.02, 0x0f3a22);
    light.box(0, 3.6, s * 0.2, 0.12, 0.015, 0.09, 0x16181a);
  }
  const bench = S();
  for (const z of [-0.2, -0.05, 0.1]) bench.box(0, 0.45, z, 0.88, 0.025, 0.06, wood);
  for (const y of [0.62, 0.78]) bench.box(0, y, 0.24, 0.88, 0.055, 0.02, wood, 0, 0.18);
  for (const x of [-0.68, 0.68]) bench.box(x, 0.22, -0.02, 0.035, 0.22, 0.22, iron).box(x, 0.6, 0.25, 0.03, 0.26, 0.025, iron, 0, 0.18);
  const bin = S().tube(0, 0.04, 0.78, 0, 0.21, 0.23, 0x2f4a3c, 9).tube(0, 0.78, 0.86, 0, 0.245, 0.2, iron, 9).tube(0, 0, 0.05, 0, 0.2, 0.2, iron, 9);
  const shelter = S().box(0, 2.38, 0, 1.95, 0.06, 0.66, 0x3a4044).box(0, 2.3, 0, 1.85, 0.02, 0.56, 0xfff0d2, 0.7);
  for (const x of [-1.85, 1.85]) for (const z of [-0.5, 0.55]) shelter.box(x, 1.17, z, 0.04, 1.17, 0.04, 0x3a4044);
  shelter.box(0, 1.3, 0.56, 1.82, 0.85, 0.012, 0x5f7478).box(0, 0.46, 0.32, 1.3, 0.03, 0.17, wood).box(-1.86, 1.25, 0.03, 0.05, 0.85, 0.5, 0x22262a).box(-1.80, 1.25, 0.03, 0.02, 0.75, 0.42, 0xe7ddc4, 0.8).box(-1.92, 1.25, 0.03, 0.02, 0.75, 0.42, 0xd86a3a, 0.8);
  for (const x of [-0.92, 0, 0.92]) shelter.box(x, 1.3, 0.55, 0.02, 0.88, 0.025, 0x3a4044);
  const fence = S().box(0, 1.06, 0, 1.6, 0.02, 0.02, 0xa9afb4).box(0, 0.2, 0, 1.6, 0.02, 0.02, 0xa9afb4);
  for (const x of [-1.6, 1.6]) fence.box(x, 0.55, 0, 0.022, 0.53, 0.022, 0xa9afb4);
  for (let k = 0; k < 15; k++) fence.box(-1.4 + k * 0.2, 0.63, 0, 0.008, 0.42, 0.008, 0xa9afb4);
  for (const x of [-1.2, 1.2]) fence.box(x, 0.02, 0, 0.03, 0.02, 0.28, 0x8b9196);
  fence.box(0, 0.72, -0.03, 0.95, 0.27, 0.008, 0xe8e4da).box(-0.5, 0.72, -0.042, 0.4, 0.27, 0.004, 0xb52a2a);
  const block = S();
  // blocks with a foot, in red and white
  for (let k = 0; k < 4; k++) {
    const x = -1.215 + k * 0.81, c = k % 2 ? 0xd9d6cc : 0xa83228;
    block.box(x, 0.14, 0, 0.4, 0.14, 0.29, c).box(x, 0.36, 0, 0.4, 0.1, 0.2, c).box(x, 0.63, 0, 0.4, 0.2, 0.12, c);
  }
  return { street_lamp: lamp.done(), traffic_light: light.done(), bench: bench.done(), street_bin: bin.done(), bus_shelter: shelter.done(), crowd_fence: fence.done(), road_block: block.done(), stone };
}

/** Light of the street lamps for things that stand in it: baseY = the ground they stand on. */
const POOL = "texture2D( uTownMap, ( vAtmoWorldPos.xz - uTownRect.xy ) * uTownRect.zw ).b * smoothstep( 7.5, 0.8, vAtmoWorldPos.y - vBaseY ) * uNightLampStrength";
const POOL_VERT = "#ifdef USE_INSTANCING\nvBaseY = ( modelMatrix * instanceMatrix * vec4( 0.0, 0.0, 0.0, 1.0 ) ).y;\n#else\nvBaseY = ( modelMatrix * vec4( position, 1.0 ) ).y;\n#endif";

function furnitureMaterial(uniforms) {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, emissive: 0xffffff, roughness: 0.62, metalness: 0.08 });
  mat.name = "Town furniture";
  mat.customProgramCacheKey = () => "TownFurniture_v1_" + atmoCacheKey(ATMO);
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nattribute float aGlow;\nattribute float aLit;\nvarying float vGlow;\nvarying float vBaseY;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvGlow = aGlow * aLit;\n" + POOL_VERT);
    shader.fragmentShader = shader.fragmentShader.replace("#include <common>", "#include <common>\nvarying float vGlow;\nvarying float vBaseY;\nuniform sampler2D uTownMap;\nuniform vec4 uTownRect;")
      .replace("#include <emissivemap_fragment>", `totalEmissiveRadiance = vColor.rgb * ( emissive * vGlow + vec3( 1.0, 0.72, 0.42 ) * ${POOL} * 0.9 );`);
    applyWorldAtmosphere(shader, ATMO);
  };
  return mat;
}

// ------------------------------------------- Trees, tubs and hedges

function leafTexture() {
  const N = 512, cv = document.createElement("canvas");
  cv.width = cv.height = N;
  const g = cv.getContext?.("2d");
  if (g) {
    const r = prng(4711);
    g.clearRect(0, 0, N, N);
    // left top: a clump of leaves; right: a fir; left bottom: plain white
    for (let k = 0; k < 1250; k++) {
      const a = r() * Math.PI * 2, d = Math.pow(r(), 0.62) * 116 * (0.72 + 0.28 * Math.sin(a * 5 + 1.3) * Math.sin(a * 3)), x = 128 + Math.cos(a) * d, y = 128 + Math.sin(a) * d * 0.92, s = 5 + r() * 6, l = 30 + r() * 48;
      g.save(); g.translate(x, y); g.rotate(r() * Math.PI * 2); g.fillStyle = `hsl(${84 + r() * 22}, ${12 + r() * 14}%, ${l}%)`;
      g.beginPath(); g.ellipse(0, 0, s, s * 0.52, 0, 0, Math.PI * 2); g.fill(); g.restore();
    }
    g.fillStyle = "#fff"; g.fillRect(8, 264, 240, 240);
    for (let k = 0; k < 1500; k++) {
      const t = Math.pow(r(), 0.75), y = 12 + t * 470, w = 8 + t * 104, side = r() < 0.5 ? -1 : 1, x = 384 + side * r() * w * 0.55, len = (10 + 30 * r()) * (0.45 + t), l = 26 + r() * 40;
      g.strokeStyle = `hsl(${100 + r() * 30}, ${10 + r() * 14}%, ${l}%)`; g.lineWidth = 3 + 3.5 * r();
      g.beginPath(); g.moveTo(x, y); g.quadraticCurveTo(x + side * len * 0.6, y + 2, x + side * len, y + 9 + 10 * r()); g.stroke();
    }
  }
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}

/** Faces for the plant material: leaf cards, fir cards, and solid parts on the white patch. */
class Gardener {
  constructor() { this.p = []; this.n = []; this.u = []; this.c = []; this.i = []; }
  quad(P, N, uv, color, shade = null) {
    const b = this.p.length / 3; _c.set(color);
    for (let k = 0; k < 4; k++) {
      const s = shade ? shade[k] : 1;
      this.p.push(...P[k]); this.n.push(...(Array.isArray(N[0]) ? N[k] : N)); this.u.push(...uv[k]); this.c.push(_c.r * s, _c.g * s, _c.b * s);
    }
    this.i.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  solid(geo, color, x, y, z) {
    geo.translate(x, y, z); _c.set(color);
    const b = this.p.length / 3, P = geo.attributes.position, N = geo.attributes.normal, U = geo.attributes.uv;
    for (let k = 0; k < P.count; k++) {
      this.p.push(P.getX(k), P.getY(k), P.getZ(k)); this.n.push(N.getX(k), N.getY(k), N.getZ(k)); this.u.push(0.1 + U.getX(k) * 0.3, 0.06 + U.getY(k) * 0.3); this.c.push(_c.r, _c.g, _c.b);
    }
    for (let k = 0; k < geo.index.count; k++) this.i.push(b + geo.index.getX(k));
    return this;
  }
  /** A crown of leaf cards round (0, y, 0). */
  crown(y, rx, ry, cards, size, color, seed) {
    const r = prng(seed), uv = [[0.0, 0.5], [0.5, 0.5], [0.5, 1.0], [0.0, 1.0]];
    for (let k = 0; k < cards; k++) {
      const t = (k + 0.5) / cards, up = 1 - 1.86 * t, a = k * 2.39996 + r() * 0.5, h = Math.sqrt(Math.max(0, 1 - up * up)), f = 0.3 + 0.55 * Math.sqrt(r());
      const n = new THREE.Vector3(Math.cos(a) * h, up * 0.9 + 0.12, Math.sin(a) * h).normalize();
      const cx = n.x * rx * f, cy = y + up * ry * f, cz = n.z * rx * f;
      const face = new THREE.Vector3(n.x + (r() - 0.5) * 0.9, n.y + (r() - 0.5) * 0.9, n.z + (r() - 0.5) * 0.9).normalize();
      const side = new THREE.Vector3(face.z, 0.15 * (r() - 0.5), -face.x).normalize(), top = new THREE.Vector3().crossVectors(face, side), s = size * (0.8 + 0.4 * r());
      const P = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => [cx + (side.x * u + top.x * v) * s, cy + (side.y * u + top.y * v) * s, cz + (side.z * u + top.z * v) * s]);
      const N = P.map((q) => new THREE.Vector3(q[0] / rx, ((q[1] - y) / ry) * 0.6 + 0.55, q[2] / rx).normalize().toArray());
      this.quad(P, N, uv, color, P.map((q) => clamp(0.62 + 0.38 * ((q[1] - y) / ry), 0.42, 1)));
    }
    return this;
  }
  fir(h, w, color) {
    const uv = [[0.5, 0.0], [1.0, 0.0], [1.0, 1.0], [0.5, 1.0]];
    for (let k = 0; k < 3; k++) {
      const a = (k / 3) * Math.PI, x = Math.cos(a) * w, z = Math.sin(a) * w;
      const N = [[-x, 0.55 * w, -z], [x, 0.55 * w, z], [x * 0.1, w, z * 0.1], [-x * 0.1, w, -z * 0.1]].map((q) => new THREE.Vector3(...q).normalize().toArray());
      this.quad([[-x, 0, -z], [x, 0, z], [x, h, z], [-x, h, -z]], N, uv, color, [0.62, 0.62, 1.05, 1.05]);
    }
    return this;
  }
  done() {
    const g = new THREE.BufferGeometry();
    for (const [k, a, s] of [["position", this.p, 3], ["normal", this.n, 3], ["uv", this.u, 2], ["color", this.c, 3]]) g.setAttribute(k, new THREE.BufferAttribute(new Float32Array(a), s));
    g.setIndex(this.i); g.computeBoundingSphere();
    return g;
  }
}

function plantMaterial(uniforms) {
  const mat = new THREE.MeshLambertMaterial({ map: leafTexture(), vertexColors: true, alphaTest: 0.45, side: THREE.DoubleSide });
  mat.name = "Town plants";
  mat.customProgramCacheKey = () => "TownPlants_v1_" + atmoCacheKey(ATMO);
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nuniform float uTownTime;\nvarying float vBaseY;")
      .replace("#include <begin_vertex>", `#include <begin_vertex>
#ifdef USE_INSTANCING
float sway = smoothstep( 1.2, 5.0, position.y ) * ( 0.05 * sin( uTownTime * 1.3 + instanceMatrix[3].x * 0.13 + instanceMatrix[3].z * 0.17 ) + 0.02 * sin( uTownTime * 3.1 + position.y + instanceMatrix[3].x ) );
transformed.x += sway; transformed.z += sway * 0.6;
#endif
${POOL_VERT}`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying float vBaseY;\nuniform sampler2D uTownMap;\nuniform vec4 uTownRect;")
      .replace("#include <emissivemap_fragment>", `totalEmissiveRadiance = diffuseColor.rgb * vec3( 1.0, 0.72, 0.42 ) * ${POOL} * 0.8;`)
      .replace("#include <map_fragment>", `#include <map_fragment>
diffuseColor.a = min( 1.0, diffuseColor.a * ( 1.0 + 0.5 * smoothstep( 40.0, 180.0, length( vViewPosition ) ) ) );`)
      .replace("#include <normal_fragment_begin>", "float faceDirection = 1.0;\nvec3 normal = normalize( vNormal );\nvec3 nonPerturbedNormal = normal;");
    applyWorldAtmosphere(shader, ATMO);
  };
  return mat;
}

// ------------------------------------------- All together

/**
 * @param plan what planCity returned (layout.city)
 * @param shared { layout, track, glowMaterials, registerGlow, addMovable, windUniform, carPosUniform, seed }
 */
export function buildCity(plan, shared) {
  const group = new THREE.Group();
  group.name = "Town";
  const none = { group, movables: new Map(), update() {} };
  if (!plan.buildings.length) return none;
  const { layout, track, glowMaterials, registerGlow, addMovable } = shared;
  const wind = shared.windUniform ?? { value: 0 };
  const biome = plan.biome, height = layout.sampleGroundHeight;
  const rand = prng(plan.seed);

  // ---- The pavement in front of the houses, and where light falls
  const n = track.center.length;
  const beside = (i, out, lat) => {
    const k = ((i % n) + n) % n, c = track.center[k], t = track.tangent[k], l = Math.hypot(t[0], t[2]) || 1, d = track.width[k] * 0.5 + lat;
    return [c[0] + (t[2] / l) * out * d, c[2] - (t[0] / l) * out * d];
  };
  const fronts = [];
  for (const out of [1, -1]) {
    const on = new Uint8Array(n);
    const mark = (i, w) => { for (let k = -Math.ceil(w / 2.5) - 1; k <= Math.ceil(w / 2.5) + 1; k++) on[(((i + k) % n) + n) % n] = 1; };
    for (const b of plan.buildings) if (b.band === 0 && b.out === out) mark(b.i, b.hx);
    for (const q of plan.paved) if (q.out === out) mark(q.i, q.hx);
    for (const s of plan.streets) if (s.kind === "side" && s.out === out) mark(s.pts[0][2], 6);
    for (let i = 0; i < n; i++) {
      if (!on[i]) continue;
      const line = [];
      for (; i < n && on[i]; i++) line.push(beside(i, out, 13.3));
      if (i === n && on[0]) line.push(beside(0, out, 13.3));
      if (line.length > 1) fronts.push(line);
    }
  }
  const lights = plan.lamps.map((l) => ({ x: l.x + l.nx * 0.7, z: l.z + l.nz * 0.7 }));
  for (const st of plan.streets) {
    // lanterns on the houses of the back streets
    if (st.kind !== "back") continue;
    for (let k = 3; k < st.pts.length; k += 6) lights.push({ x: st.pts[k][0], z: st.pts[k][1], r: 12, k: 0.6 });
  }
  const town = { ...plan, fronts, lights };
  const map = townMap(town, track, shared.walls);

  const [albedo, bump] = surfaceArrays();
  const uniforms = {
    uCityAlb: { value: albedo }, uCityNrm: { value: bump }, uCitySigns: { value: signTexture(biome) }, uCityTrade: { value: biome === "moab" ? TRADE_MOAB : TRADE_ALPINE }, uTownFolk: windowPeople,
    uTownMap: { value: map.tex }, uTownRect: { value: map.rect }, uTownStrip: { value: map.strip }, uTownSink: { value: new THREE.Vector2(SINK[0], SINK[1]) }, uTownTime: wind,
  };
  const houseMat = registerGlow(glowMaterials, cityMaterial(biome, uniforms), 1.0, 0.0);
  const paveMat = pavingMaterial(uniforms);

  // ---- Houses
  // All walls are a few ten thousand triangles: whole they cost less than the calls to draw them in pieces
  const front = new Mason(), behind = new Mason(), details = new Map(), balconies = [];
  const sides = plan.streets.filter((st) => st.kind === "side").map(({ pts: [a, b] }) => {
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return { x: (a[0] + b[0]) / 2, z: (a[1] + b[1]) / 2, ux: (b[0] - a[0]) / l, uz: (b[1] - a[1]) / l, half: l / 2 + 3 };
  });
  const cellOf = (key) => { let m = details.get(key); if (!m) details.set(key, m = new Mason()); return m; };
  const desert = biome === "moab", hedges = [], shrubs = [], closed = [];
  const yard = { height, desert, done: closed, hedge: hedges, paveAt: map.paveAt, clear: roomBetween(plan.buildings), shrub: ([x, z]) => shrubs.push({ x, z, s: 0.42 + (shrubs.length % 5) * 0.06, seed: 7919 * (shrubs.length + 1) }) };
  for (const b of plan.buildings) {
    const s = styleOf(b, biome), site = siteOf(b, s, height, sides), near = b.band < 2;
    buildShell(near ? front : behind, b, s, site);
    // landmarks keep their towers at any distance
    if (isLandmark(b)) buildDetails(front, b, s, biome, site);
    else buildDetails(cellOf(Math.floor(b.x / DETAIL_CELL) + "," + Math.floor(b.z / DETAIL_CELL)), b, s, biome, site, balconies);
    if (b.band < (desert ? 2 : 3)) closeGaps(cellOf(Math.floor(b.x / DETAIL_CELL) + "," + Math.floor(b.z / DETAIL_CELL)), b, s, yard);
  }
  // ---- Strings of pennants over the closed side streets
  for (const st of plan.streets) {
    if (st.kind !== "side") continue;
    const M = cellOf(Math.floor(st.pts[0][0] / DETAIL_CELL) + "," + Math.floor(st.pts[0][1] / DETAIL_CELL));
    const [ax, az] = st.pts[0], [bx, bz] = st.pts[1], l = Math.hypot(bx - ax, bz - az) || 1, ox = (bx - ax) / l, oz = (bz - az) / l;
    for (const lat of [7.2, 11.5]) pennants(M, ax + ox * lat, az + oz * lat, oz, -ox, 6.2, height(ax + ox * lat, az + oz * lat) + 5.6 + rand(), Math.floor(rand() * 5));
  }
  for (const M of [front, behind]) {
    if (!M.n) continue;
    const m = new THREE.Mesh(M.geometry(), houseMat);
    m.name = M === front ? "Town fronts" : "Town behind";
    m.receiveShadow = true;
    if (M === front) m.castShadow = true; else m.userData.skipShadowCast = true;
    group.add(m);
  }
  for (const M of details.values()) {
    if (!M.n) continue;
    const whole = M.geometry(), { center, radius } = whole.boundingSphere.clone(), m = new THREE.Mesh(whole.translate(-center.x, -center.y, -center.z), houseMat), lod = new THREE.LOD();
    m.name = "Town details"; m.receiveShadow = true; m.userData.skipShadowCast = true; m.userData.skipProbe = true;
    lod.position.copy(center);
    lod.addLevel(m, 0); lod.addLevel(new THREE.Object3D(), SINK[1] + radius); lod.userData.sunk = radius; // by then even the nearest has drawn back
    lod.updateMatrix();
    group.add(lod);
  }

  // ---- Ground
  group.add(buildPaving(track, map, paveMat, desert));
  const paint = buildMarkings(town, layout, uniforms);
  if (paint) group.add(paint);

  // ---- Street furniture
  const models = furnitureModels(biome), furnitureMat = registerGlow(glowMaterials, furnitureMaterial(uniforms), 1.0, 0.12);
  const plantMat = plantMaterial(uniforms);
  const byTag = new Map();
  plan.props.forEach((p, k) => {
    const key = p.tag === "tree_tub" ? (p.small ? "tub_small" : "tub_big") : p.tag;
    if (!byTag.has(key)) byTag.set(key, []);
    byTag.get(key).push(k);
  });
  const M4 = new THREE.Matrix4(), Q = new THREE.Quaternion(), UP = new THREE.Vector3(0, 1, 0), V = new THREE.Vector3(), SC = new THREE.Vector3();
  const lampAt = new Map(plan.lamps.map((l) => [l.prop, l]));
  const instances = (geo, mat, count, name, shadow) => {
    const m = new THREE.InstancedMesh(geo, mat, count);
    m.name = name; m.receiveShadow = true; m.userData.skipProbe = true;
    if (shadow) m.castShadow = true; else m.userData.skipShadowCast = true;
    group.add(m);
    return m;
  };
  const finish = (m) => { m.instanceMatrix.needsUpdate = true; if (m.instanceColor) m.instanceColor.needsUpdate = true; m.computeBoundingSphere(); };
  const HEIGHT = { street_lamp: 4.8, traffic_light: 3.7 };
  for (const [tag, list] of byTag) {
    const geo = models[tag];
    if (!geo) continue;
    const lit = new THREE.InstancedBufferAttribute(new Float32Array(list.length).fill(1), 1);
    geo.setAttribute("aLit", lit);
    const mesh = instances(geo, furnitureMat, list.length, "Town " + tag, tag !== "crowd_fence" && tag !== "street_bin");
    list.forEach((k, i) => {
      const p = plan.props[k], c = plan.colliders[p.collider];
      mesh.setMatrixAt(i, M4.compose(V.set(p.x, p.y, p.z), Q.setFromAxisAngle(UP, p.yaw), SC.set(1, 1, 1)));
      const post = HEIGHT[tag];
      const h = c?.id ? addMovable(c.id, post ? "flag_pole" : tag, { parts: [[mesh, i]], foot: [p.x, p.y, p.z], info: { color: post ? 0x2b2f33 : 0x9a9a94, size: post ? [0.14, post, 0.14] : [2 * p.half[0], 2 * p.half[1], 2 * p.half[2]] } }) : null;
      if (h && post) whenHit(h, (down) => {
        lit.array[i] = down ? 0 : 1; lit.needsUpdate = true;
        const l = lampAt.get(k);
        if (l) map.lampSet(l.x + l.nx * 0.7, l.z + l.nz * 0.7, !down);
      });
      else if (h) staysWhole(h);
    });
    finish(mesh);
  }

  // ---- Plants
  const leaf = desert ? 0x9aa078 : biome === "eifel" ? 0x8aa060 : 0x82a062;
  const tubBig = new Gardener().solid(new THREE.BoxGeometry(1.9, 0.8, 1.9), 0xa39d90, 0, 0.4, 0).solid(new THREE.BoxGeometry(1.7, 0.06, 1.7), 0x3b2f24, 0, 0.8, 0)
    .solid(new THREE.CylinderGeometry(0.07, 0.11, 2.4, 6), 0x5b4a3a, 0, 1.9, 0).crown(4.1, 1.5, 1.4, 46, 0.6, leaf, 11).done();
  const tubSmall = new Gardener().solid(new THREE.BoxGeometry(1.24, 0.62, 1.24), 0x8d877b, 0, 0.31, 0).solid(new THREE.BoxGeometry(1.1, 0.04, 1.1), 0x3b2f24, 0, 0.62, 0)
    .crown(1.1, 0.6, 0.46, 20, 0.29, leaf, 5).done();
  for (const [key, geo] of [["tub_big", tubBig], ["tub_small", tubSmall]]) {
    const list = byTag.get(key);
    if (!list) continue;
    const mesh = instances(geo, plantMat, list.length, "Town " + key, true);
    list.forEach((k, i) => {
      const p = plan.props[k], c = plan.colliders[p.collider];
      mesh.setMatrixAt(i, M4.compose(V.set(p.x, p.y, p.z), Q.setFromAxisAngle(UP, p.yaw), SC.set(1, 1, 1)));
      const h = c?.id ? addMovable(c.id, "tree_tub", { parts: [[mesh, i]], foot: [p.x, p.y, p.z], info: { color: 0x9a9488, size: [2 * p.half[0], 2 * p.half[1], 2 * p.half[2]] } }) : null;
      if (h) staysWhole(h);
    });
    finish(mesh);
  }
  const trees = [], further = [];
  for (const k of byTag.get("town_tree") ?? []) { const p = plan.props[k]; trees.push({ x: p.x, z: p.z, s: 0.95 + (p.seed % 100) / 250, seed: p.seed }); }
  for (const g of plan.gardens) if (!g.near) further.push({ x: g.x, z: g.z, s: g.scale, seed: g.seed });
  further.push(...shrubs);
  if (hedges.length) {
    // a metre of clipped hedge: a dark heart with leaves on every side of it
    const G = new Gardener().solid(new THREE.BoxGeometry(1, 0.96, 0.44), 0x56683a, 0, 0.48, 0), uv = [[0.03, 0.55], [0.47, 0.55], [0.47, 0.97], [0.03, 0.97]], low = [0.8, 0.8, 1.3, 1.3];
    for (const z of [-1, 1]) for (const x of [-0.25, 0.25]) G.quad([[x - 0.4, -0.06, 0.27 * z], [x + 0.4, -0.06, 0.27 * z], [x + 0.4, 1.02, 0.23 * z], [x - 0.4, 1.02, 0.23 * z]], [0, 0.72, 0.69 * z], uv, leaf, low);
    for (const x of [-0.25, 0.25]) G.quad([[x - 0.4, 0.95, 0.31], [x + 0.4, 0.95, 0.31], [x + 0.4, 0.985, -0.31], [x - 0.4, 0.985, -0.31]], [0, 1, 0], uv, leaf);
    const mesh = instances(G.done(), plantMat, hedges.length, "Town hedges", false);
    hedges.forEach((q, i) => { mesh.setMatrixAt(i, M4.compose(V.set(q.x, height(q.x, q.z) - 0.06, q.z), Q.setFromAxisAngle(UP, q.yaw), SC.set(q.l, q.h, 1))); mesh.setColorAt(i, _c.set([0xffffff, 0xe6ecd0, 0xd2e0c4][q.seed % 3])); });
    finish(mesh);
  }
  // Woods begin where the town ends
  const woods = [];
  for (let i = 0; i < n; i += 2) {
    for (const out of [1, -1]) {
      for (let k = 0; k < 4; k++) {
        const lat = 112 + rand() * rand() * 110, [x, z] = beside(i, out, lat);
        if (rand() < (desert ? 0.72 : 0.35) || !layout.groundHit(x, z) || layout.distToTrackXZ(x, z) < lat - 3 || !layout.clearOfBuildings(x, z, 4)) continue;
        woods.push({ x, z, s: 0.75 + rand() * 0.75, seed: Math.floor(rand() * 1e9) });
      }
    }
  }
  const plant = (list, geo, name, hues, shadow) => {
    if (!list.length) return;
    const mesh = instances(geo, plantMat, list.length, name, shadow);
    list.forEach((t, i) => {
      mesh.setMatrixAt(i, M4.compose(V.set(t.x, height(t.x, t.z) - 0.12, t.z), Q.setFromAxisAngle(UP, (t.seed % 628) / 100), SC.set(t.s, t.s * (0.9 + (t.seed % 37) / 150), t.s)));
      mesh.setColorAt(i, _c.set(hues[t.seed % hues.length]));
    });
    finish(mesh);
  };
  const broad = new Gardener().solid(new THREE.CylinderGeometry(0.1, 0.2, 2.6, 6), 0x5b4a3a, 0, 1.2, 0).crown(4.5, 2.6, 2.4, 60, 0.92, leaf, 3).done();
  const hues = [0xffffff, 0xe6ecd0, 0xf4e8c8, 0xd2e0c4];
  plant(trees, broad, "Town trees", hues, true);
  // nobody comes near the ones behind the last street
  const simple = new Gardener().solid(new THREE.CylinderGeometry(0.12, 0.2, 2.6, 4, 1, true), 0x5b4a3a, 0, 1.2, 0).crown(4.5, 2.5, 2.3, 18, 1.5, leaf, 9).done();
  plant(desert ? further.concat(woods.map((w) => ({ ...w, s: w.s * 0.6 }))) : further, simple, "Town trees further out", hues, false);
  if (!desert) plant(woods, new Gardener().fir(10.5, 2.5, 0x5d7a55).done(), "Woods beyond the town", [0xffffff, 0xd8e6d4, 0xe8ead0], false);

  /** 'low' | 'medium' | 'high': how far away balconies, awnings and shutters still stand out of the walls. */
  const setDetail = (level) => {
    const k = level === "low" ? 0.5 : level === "medium" ? 0.75 : 1;
    uniforms.uTownSink.value.set(SINK[0] * k, SINK[1] * k);
    group.traverse((o) => { if (o.userData.sunk !== undefined) o.levels[1].distance = SINK[1] * k + o.userData.sunk; });
  };
  return { group, movables: new Map(), update() {}, setDetail, balconies, paveAt: map.paveAt };
}

/** Heavy things keep their drawing when the physics says they broke loose: it moves them, nothing replaces them. */
function staysWhole(h) {
  Object.defineProperty(h, "told", { get: () => true, set: () => {} });
}

/** Calls back when a post is knocked over and when it is put back. */
function whenHit(h, change) {
  let told = h.told;
  Object.defineProperty(h, "told", { get: () => told, set: (v) => { if (v !== told) { told = v; change(v); } } });
}

/** A sagging line of triangles between two walls. */
function pennants(M, x, z, ux, uz, half, y, pick) {
  const cols = [[0xc02a2a, 0xf4efe4, 0x1d3f7a], [0xf2c230, 0x202226, 0xf4efe4], [0x1e6b4a, 0xf4efe4, 0xc02a2a], [0x1d3f7a, 0xf2c230, 0xf4efe4], [0xd8602a, 0xf4efe4, 0x202226]][pick];
  M.place(x, y, z, ux, uz); M.front = M.roof = null;
  const n = 17, sag = (u) => -0.75 * (1 - (u / half) ** 2);
  for (let k = 0; k < n; k++) {
    const a = -half + (2 * half * k) / n, b = -half + (2 * half * (k + 1)) / n, m = (a + b) / 2;
    M.use(CLOTH, RENDER, cols[k % 3], { seed: k * 7, sway: 0.35 });
    M.onRoof(sag(m) - 0.62); // from far away nothing but the lower edge is left
    M.sheet([[b, sag(b), 0], [a, sag(a), 0], [m, sag(m) - 0.62, 0]].reverse());
    M.roof = null;
  }
}
