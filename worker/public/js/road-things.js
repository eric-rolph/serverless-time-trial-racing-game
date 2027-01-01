// The single things of a living road, drawn and heard where the kernel lays them (docs/ROAD-SURFACE.md §8).
//
// The generator writes them into the surface map (trackgen/surface_relief.py), the kernel builds the road's height from
// them (physics/src/surface_relief.c), and this file reads the same list (surface-map.js, parseSurfaceMap().single): a
// joint is a line of tar, a patch a darker or paler field with a sealed border and a worn pale rim, a trench two lines
// with a darker fill, a drain cover a dark plate in a pale frame, a slab joint a thin line. Humps and bumps have no edge
// to draw; they get what a road has where every car touches down: dark prints of the tyres and pale scrapes of the floors.
// The kerbs with their ribs and sausages are in the kerb mesh of track.js.
//
// A driver sits a metre above the road. From there a line of tar 12 cm wide is a tenth of a pixel high at 25 m, so it was
// felt before it was seen. The marks are therefore drawn never thinner than about a pixel, up to a metre of road.
//
// roadThings() needs nothing but arrays, so that Node can test it; roadThingsMesh() makes the picture.

import { KERB_KAPPA } from "./kerb-profile.js";
import { MATERIAL_ID, surfaceAt, thingCovers } from "./surface-map.js";

const CROWN = 0.025, LIFT = 0.012; // the road's crown (kerb-profile.js, roadH) and how far a mark lies above the road

/** Metres along the centreline at each station, n + 1 values. */
export function stationDistances(track) {
  const n = track.S, out = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    const a = track.center[i], b = track.center[(i + 1) % n];
    out[i + 1] = out[i] + Math.max(0.001, Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]));
  }
  return out;
}

/** A function (s, lateral, lift, out) -> out = [x, y, z] on the road surface, `s` metres along and `lateral` to the left. */
export function roadPoint(track, distance = stationDistances(track)) {
  const n = track.S, total = distance[n];
  let at = 0;
  return (s, lateral, lift, out = [0, 0, 0]) => {
    s = ((s % total) + total) % total;
    if (distance[at] > s) at = 0;
    while (at + 1 < n && distance[at + 1] <= s) at++;
    const j = (at + 1) % n, u = (s - distance[at]) / (distance[at + 1] - distance[at]);
    const c0 = track.center[at], c1 = track.center[j], t0 = track.tangent[at], t1 = track.tangent[j], u0 = track.up[at], u1 = track.up[j];
    const up = [u0[0] + (u1[0] - u0[0]) * u, u0[1] + (u1[1] - u0[1]) * u, u0[2] + (u1[2] - u0[2]) * u];
    const tan = [t0[0] + (t1[0] - t0[0]) * u, t0[1] + (t1[1] - t0[1]) * u, t0[2] + (t1[2] - t0[2]) * u];
    // side = up x tangent: the road's left (road.c)
    const side = [up[1] * tan[2] - up[2] * tan[1], up[2] * tan[0] - up[0] * tan[2], up[0] * tan[1] - up[1] * tan[0]];
    const len = Math.hypot(side[0], side[1], side[2]) || 1, half = ((1 - u) * track.width[at] + u * track.width[j]) / 2;
    const f = Math.min(1, Math.abs(lateral) / half), h = lift - CROWN * f * f;
    for (let k = 0; k < 3; k++) out[k] = c0[k] + (c1[k] - c0[k]) * u + (side[k] / len) * lateral + up[k] * h;
    out.half = half;
    return out;
  };
}

// What each mark makes of the road under it: a factor for red, green and blue (below 1 darker, above 1 paler), and its
// kind for the shader. The marks multiply, so they lie in the same light, shadow, haze and rain as the asphalt.
const mark = (kind, ...factor) => Object.freeze({ kind, factor });
const TAR = mark(0, 0.30, 0.30, 0.32), THIN = mark(0, 0.42, 0.42, 0.43), NEW = mark(1, 0.62, 0.62, 0.64), OLD = mark(1, 1.42, 1.40, 1.34);
const FILL = mark(2, 0.58, 0.58, 0.60), IRON = mark(3, 0.42, 0.40, 0.39), SCUFF = mark(4, 0.45, 0.445, 0.44);

/**
 * Everything to draw as flat quads on the road: { quads: [[sA, sB, latA, latB, skew, tone, lift], ...] } with sA..sB
 * metres along and latA..latB metres to the left. `map` is parseSurfaceMap()'s answer, `distance` stationDistances().
 */
export function roadThings(track, map, distance = stationDistances(track)) {
  const quads = [];
  if (!map?.stations) return { quads };
  const halfAt = (s) => {
    let i = 0;
    while (i + 1 < track.S && distance[i + 1] <= s) i++;
    return track.width[i] / 2;
  };
  for (const t of map.single ?? []) {
    const half = halfAt(t.at), wide = t.width ?? 2 * half - 0.3, a = t.lateral - wide / 2, b = t.lateral + wide / 2, s = t.at, long = t.length;
    const strip = (reach, tone, rim = 0) => quads.push([s - reach, s + reach, a - rim, b + rim, t.skew, tone, LIFT]);
    if (t.kind === "joint") strip(0.06, TAR);
    else if (t.kind === "slab-joint") strip(0.035, THIN);
    else if (t.kind === "patch") strip(long / 2, t.height > 0 ? NEW : OLD);
    else if (t.kind === "trench") strip(long * 0.3 + 0.05, FILL);
    else if (t.kind === "cover") strip(long / 2 + 0.09, IRON, 0.09);
    else if (t.kind === "hump" || t.kind === "bump") strip(long / 2, SCUFF);
  }
  return { quads };
}

/**
 * The same as a grid of corners per quad, that follows bend and crown. For the shader every corner also has its place in
 * the mark (`box`: metres along and across from its middle, half its length, half its width) and the road's direction
 * (`along`), with -1 or +1 on the first and the last row, which are the ones that move apart far away.
 */
export function roadThingsGeometry(track, map, distance = stationDistances(track)) {
  const { quads } = roadThings(track, map, distance), point = roadPoint(track, distance), pos = [], col = [], box = [], dir = [], idx = [], p = [0, 0, 0], q = [0, 0, 0];
  quads.sort((x, y) => x[0] - y[0]);
  for (const [sA, sB, lA, lB, skew, tone, lift] of quads) {
    const rows = Math.max(1, Math.ceil((sB - sA) / 1.5)), across = Math.max(1, Math.ceil((lB - lA) / 1.5)), base = pos.length / 3;
    const mid = (lA + lB) / 2, at = (sA + sB) / 2, w = across + 1, own = 0.4 * ((at * 0.6180339) % 1); // so that no two are worn alike
    for (let r = 0; r <= rows; r++) for (let c = 0; c <= across; c++) {
      const s = sA + ((sB - sA) * r) / rows, l = lA + ((lB - lA) * c) / across, here = s + skew * (l - mid);
      point(here + 0.2, l, lift, q); point(here - 0.2, l, lift, p);
      const x = q[0] - p[0], y = q[1] - p[1], z = q[2] - p[2], d = Math.hypot(x, y, z) || 1;
      point(here, l, lift, p);
      pos.push(p[0], p[1], p[2]); col.push(tone.factor[0], tone.factor[1], tone.factor[2], tone.kind + own);
      box.push(s - at, l - mid, (sB - sA) / 2, (lB - lA) / 2); dir.push(x / d, y / d, z / d, r === 0 ? -1 : r === rows ? 1 : 0);
    }
    for (let r = 0; r < rows; r++) for (let c = 0; c < across; c++) {
      const a = base + r * w + c, b = a + w;
      idx.push(a, a + 1, b, b, a + 1, b + 1);
    }
  }
  return { position: new Float32Array(pos), color: new Float32Array(col), box: new Float32Array(box), along: new Float32Array(dir), index: idx, count: quads.length };
}

const VERTEX = `attribute vec4 box;
attribute vec4 along;
varying vec4 vBox;
varying vec4 vTone;
varying vec2 vPlace;
varying float vFar;
void main() {
  vec3 to = cameraPosition - position;
  float far = length( to );
  // how much road along the view one pixel of a picture 1000 lines high covers here
  float px = far * 0.002 / projectionMatrix[ 1 ][ 1 ] * far / max( abs( to.y ), 0.02 * far );
  float half1 = color.a < 0.5 ? clamp( 0.60 * px, box.z, max( box.z, 0.65 ) ) : color.a > 3.5 ? clamp( 1.1 * px, box.z, max( box.z, 1.6 ) ) : box.z;
  float grow = along.w * ( half1 - box.z + min( 0.8 * px, 1.0 ) );
  vBox = vec4( box.x + grow, box.y, half1, box.w );
  vPlace = vec2( box.x + grow, box.y ) + 230.0 * fract( color.a ) * vec2( 1.0, 0.7 );
  vTone = color;
  vFar = far;
  gl_Position = projectionMatrix * viewMatrix * vec4( position + along.xyz * grow, 1.0 );
}`;

const FRAGMENT = `varying vec4 vBox;
varying vec4 vTone;
varying vec2 vPlace;
varying float vFar;
float grain( vec2 p ) { vec3 q = fract( vec3( p.xyx ) * 0.1031 ); q += dot( q, q.yzx + 33.33 ); return fract( ( q.x + q.y ) * q.z ); }
float spots( vec2 p ) { vec2 i = floor( p ), f = fract( p ); f *= f * ( 3.0 - 2.0 * f ); return mix( mix( grain( i ), grain( i + vec2( 1.0, 0.0 ) ), f.x ), mix( grain( i + vec2( 0.0, 1.0 ) ), grain( i + vec2( 1.0 ) ), f.x ), f.y ); }
// share of this pixel within half h of the middle, where a pixel is w wide
float inside( float d, float h, float w ) { return clamp( ( h - abs( d ) ) / w + 0.5, 0.0, 1.0 ) * min( 1.0, 2.0 * h / w ); }
void main() {
  float wx = max( fwidth( vBox.x ), 0.002 ), wy = max( fwidth( vBox.y ), 0.002 ), kind = vTone.a, near = 1.0 - smoothstep( 0.02, 0.12, wx );
  float edge = ( spots( vPlace * vec2( 3.0, 5.0 ) ) - 0.5 ) * near; // nothing is cut with a knife
  float cover = inside( vBox.x + 0.03 * edge, vBox.z, wx ) * inside( vBox.y + 0.05 * edge, vBox.w, wy );
  vec3 tone = vTone.rgb;
  float worn = spots( vPlace * vec2( 1.1, 0.8 ) ), toEnd = vBox.z - abs( vBox.x ), toSide = vBox.w - abs( vBox.y );
  if ( kind < 0.5 ) { // a line of tar: rubbed thin where the cars run, broken here and there
    cover *= 0.72 + 0.28 * smoothstep( 0.25, 0.6, worn );
  } else if ( kind < 2.5 ) { // patch and trench: sealed all round, the seal at least a pixel, the rim outside it worn pale
    float seal = max( 0.07, min( 0.5 * wx, 0.35 ) ), rim = max( 0.16, min( 1.2 * wx, 0.8 ) ), side = max( 0.07, 0.7 * wy );
    float line = max( inside( toEnd - seal, seal, wx ), inside( toSide - side * 0.5, side * 0.5, wy ) );
    float pale = kind < 1.5 ? inside( toEnd - 2.0 * seal - rim * 0.5, rim * 0.5, wx ) * smoothstep( 0.15, 0.55, worn ) : 0.0;
    tone *= 0.90 + 0.20 * worn;
    tone = mix( tone, tone * 1.35 + 0.12, 0.75 * pale );
    tone = mix( tone, vec3( 0.36, 0.36, 0.38 ), line * ( kind < 1.5 ? 0.85 : 1.0 ) );
  } else if ( kind < 3.5 ) { // an iron plate in its concrete frame
    float frame = 1.0 - clamp( ( min( toEnd, toSide ) - 0.09 ) / max( wx, wy ) + 0.5, 0.0, 1.0 );
    vec2 slot = abs( fract( vBox.xy * 14.0 ) - 0.5 );
    tone = mix( tone * ( 1.0 - 0.35 * near * step( 0.34, max( slot.x, slot.y ) ) ), vec3( 1.7, 1.68, 1.6 ), frame );
  } else { // where every car touches down: tyre beside tyre, each a little further on than the next, and pale scrapes of the floors
    float lane = spots( vec2( vPlace.y * 2.1, 3.0 ) ), print = spots( vec2( vPlace.y * 5.3, 11.0 ) );
    float bell = 1.0 - smoothstep( 0.30, 0.95, abs( vBox.x / vBox.z + 0.8 * ( lane - 0.5 ) * near ) ), broad = smoothstep( 0.0, 0.9, toSide );
    float stroke = smoothstep( 0.70, 0.86, spots( vec2( vPlace.x * 0.30, vPlace.y * 13.0 ) ) ) * smoothstep( 0.40, 0.65, spots( vec2( vPlace.x * 0.2 + 5.0, vPlace.y * 1.3 ) ) );
    // close by only a trace is needed; from far away the whole band has to speak
    tone = mix( tone, vec3( 1.0 ), near * ( 0.25 + 0.42 * print ) );
    cover *= max( bell, 0.8 * stroke ) * broad;
    tone = mix( tone, vec3( 1.45, 1.43, 1.38 ), 0.75 * stroke );
  }
  // Far away the haze lies over the road and over its marks
  tone = mix( vec3( 1.0 ), tone, cover * ( 1.0 - smoothstep( 90.0, 260.0, vFar ) ) );
  #ifdef TONE_MAPPING
    tone = pow( tone, vec3( 0.4545 ) ); // drawn straight into the picture, without the film stage
  #endif
  gl_FragColor = vec4( 0.5 * tone, 1.0 ); // the blend below doubles it: so an 8-bit picture can be made paler, too
}`;

/** The picture: one mesh, one draw call, no texture. THREE is passed in so that this file loads without it. */
export function roadThingsMesh(THREE, track, map) {
  const g = roadThingsGeometry(track, map);
  if (!g.count) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(g.position, 3));
  geo.setAttribute("color", new THREE.BufferAttribute(g.color, 4));
  geo.setAttribute("box", new THREE.BufferAttribute(g.box, 4));
  geo.setAttribute("along", new THREE.BufferAttribute(g.along, 4));
  geo.setIndex(g.index);
  const mat = new THREE.ShaderMaterial({ vertexShader: VERTEX, fragmentShader: FRAGMENT, vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide,
    blending: THREE.CustomBlending, blendSrc: THREE.DstColorFactor, blendDst: THREE.SrcColorFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
    polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = "road-things";
  mesh.renderOrder = 2;
  return mesh;
}

/**
 * Which things a wheel has just reached: for the sound and for a tick in the hand. Call once per physics tick with the
 * wheel's place (metres along, metres to the left) and what crossed() returned last time for the same wheel.
 */
export class ThingWatch {
  constructor(map, total) {
    this.things = (map?.single ?? []).slice().sort((a, b) => a.at - b.at);
    this.total = total;
    this.on = [new Set(), new Set(), new Set(), new Set()];
    this.from = 0;
  }
  /** Things wheel `w` has come onto since the last call, as the list's own objects. */
  crossed(w, s, lateral, half, out = []) {
    out.length = 0;
    const list = this.things, on = this.on[w];
    if (!list.length) return out;
    while (this.from > 0 && list[this.from - 1].at > s - 30) this.from--;
    while (this.from < list.length && list[this.from].at < s - 30) this.from++;
    for (let i = this.from; i < list.length && list[i].at < s + 30; i++) {
      const hit = thingCovers(list[i], s, lateral, half);
      if (hit && !on.has(i)) { on.add(i); out.push(list[i]); } else if (!hit && on.has(i)) on.delete(i);
    }
    return out;
  }
}

const KERB_WIDE = 1.1; // m
/**
 * The kind of kerb a wheel is over, numbered like haptics.js, kerbUnder(): 0 none, 1 flat paint, 2 teeth, 3 rumble strip,
 * 4 sausage. From the place alone, so that a recorded lap, which has no kernel, knows it as well as a driven one.
 * `i`: a station near the wheel, `kappa`: smoothedCurvature() of the track, for a circuit without a surface map.
 */
export function kerbBelow(track, map, kappa, pos, i) {
  const n = track.S;
  let lateral = 0;
  for (let turn = 0; ; turn++) {
    i = ((i % n) + n) % n;
    const c = track.center[i], t = track.tangent[i], next = track.center[(i + 1) % n], up = track.up[i];
    const dx = pos[0] - c[0], dy = pos[1] - c[1], dz = pos[2] - c[2], along = dx * t[0] + dy * t[1] + dz * t[2];
    const gap = Math.hypot(next[0] - c[0], next[1] - c[1], next[2] - c[2]);
    if (turn < 3 && along > gap) { i++; continue; }
    if (turn < 3 && along < 0) { i--; continue; }
    const sx = up[1] * t[2] - up[2] * t[1], sy = up[2] * t[0] - up[0] * t[2], sz = up[0] * t[1] - up[1] * t[0];
    lateral = (dx * sx + dy * sy + dz * sz) / (Math.hypot(sx, sy, sz) || 1);
    break;
  }
  if (map?.stations?.length === n) {
    const band = surfaceAt(map, i, lateral);
    return band?.material === MATERIAL_ID.kerb ? 1 + band.param : 0;
  }
  const beyond = Math.abs(lateral) - track.width[i] / 2;
  if (!(beyond > 0 && beyond < KERB_WIDE)) return 0;
  return Math.abs(kappa[i]) > KERB_KAPPA ? 2 : track.painted?.[i * 2 + (lateral > 0 ? 0 : 1)] === 1 ? 1 : 0;
}

/**
 * The road under each wheel of a car, tick by tick: where it is along and across the road, and what it has just come
 * onto. One per car that should be heard. `onThing(thing, wheel, left, speed)` is called once when a loaded wheel reaches
 * a single thing; wheels are in the kernel's order (FR, FL, RR, RL).
 */
export class RoadWatch {
  constructor(track, map, distance = stationDistances(track)) {
    this.track = track; this.distance = distance;
    this.watch = new ThingWatch(map, distance[track.S]);
    this.list = [];
  }
  /** Metres along the centreline and to its left of a point of the world near station `i`: [s, lateral, half width]. */
  locate(pos, i, out = [0, 0, 0]) {
    const t = this.track, n = t.S;
    i = ((i % n) + n) % n;
    const c = t.center[i], tan = t.tangent[i], up = t.up[i];
    const dx = pos[0] - c[0], dy = pos[1] - c[1], dz = pos[2] - c[2];
    const sx = up[1] * tan[2] - up[2] * tan[1], sy = up[2] * tan[0] - up[0] * tan[2], sz = up[0] * tan[1] - up[1] * tan[0];
    out[0] = this.distance[i] + dx * tan[0] + dy * tan[1] + dz * tan[2];
    out[1] = (dx * sx + dy * sy + dz * sz) / (Math.hypot(sx, sy, sz) || 1);
    out[2] = t.width[i] / 2;
    return out;
  }
  tick(state, loads, onThing) {
    if (!this.watch.things.length || !(state.speed > 1)) return;
    const station = Math.floor((Number.isFinite(state.lapProgress) ? state.lapProgress : 0) * this.track.S), at = this._at ??= [0, 0, 0];
    for (let w = 0; w < 4; w++) {
      const pos = state.wheels?.[w]?.pos;
      if (!pos || !(loads?.[w] > 150)) continue;
      this.locate(pos, station, at);
      for (const thing of this.watch.crossed(w, at[0], at[1], at[2], this.list)) onThing(thing, w, w % 2 === 1, state.speed);
    }
  }
}
