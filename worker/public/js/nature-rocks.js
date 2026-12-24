// Buttes, fins, mesas and fallen blocks of the desert near the circuit: a small library of modelled sandstone. Where a car can
// get there it is bent over the outlines that the colliders have, further out it keeps its own shape and stands in groups.
import * as THREE from "../vendor/three.module.js";
import { applyWorldAtmosphere } from "./lighting.js";
import { rockRing } from "./world-colliders.js";

export const ROCK_FILES = ["rocks_land.bin", "rocks_color.webp", "rocks_relief.webp", "rocks_face.webp", "rocks_scree.webp"];
const step01 = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const BINS = 48;

/** A row of BINS values without its steps: a rock bent along jumps would tear into flat splinters. */
function even(row, wide) {
  return row.map((_, k) => {
    let sum = 0, all = 0;
    for (let d = -3 * wide; d <= 3 * wide; d++) {
      const w = Math.exp(-(d * d) / (2 * wide * wide));
      sum += w * row[Math.min(BINS - 1, Math.max(0, k + d))];
      all += w;
    }
    return sum / all;
  });
}
/** Middle and half width of a rock's foot along it, from its two sides. */
function evenFoot([a, b]) {
  const mid = even(a.map((v, k) => (v + b[k]) / 2), 3), half = even(a.map((v, k) => (b[k] - v) / 2), 3), least = 0.42 * Math.max(...half), out = new Float32Array(BINS * 2);
  for (let k = 0; k < BINS; k++) out.set([mid[k], Math.max(least, half[k])], k * 2);
  return out;
}

/** Unpacks the library: name -> { size, foot, steps: [near, far] }. */
export function unpackRocks(raw) {
  const size = new DataView(raw.buffer, raw.byteOffset, raw.byteLength).getUint32(0, true), rocks = {};
  let at = 4 + size;
  for (const { name, size: half, foot, steps } of JSON.parse(new TextDecoder().decode(raw.subarray(4, at)))) {
    rocks[name] = { half, foot: evenFoot(foot), steps: steps.map(([n, faces]) => {
      const run = () => {
        const out = new Uint16Array(n);
        for (let i = 0, v = 0; i < n; i++) {
          const z = raw[at + i] | (raw[at + n + i] << 8);
          v = (v + (z & 1 ? -((z + 1) >> 1) : z >> 1)) & 0xffff;
          out[i] = v;
        }
        at += 2 * n;
        return out;
      };
      const qx = run(), qy = run(), qz = run(), qu = run(), qv = run(), pos = new Float32Array(n * 3), uv = new Float32Array(n * 2), weld = new Uint16Array(n), seen = new Map();
      const index = new Uint16Array(faces * 3);
      for (let i = 0, high = 0; i < index.length; i++) {
        let x = 0, s = 0, b;
        do { b = raw[at++]; x |= (b & 127) << s; s += 7; } while (b & 128);
        index[i] = high - x;
        if (index[i] === high) high++;
      }
      // Corners that differ only in their place in the picture stay one corner for the light
      for (let i = 0; i < n; i++) {
        pos.set([(qx[i] / 4095) * 2 - 1, qy[i] / 4095, (qz[i] / 4095) * 2 - 1], i * 3);
        uv.set([qu[i] / 8191, qv[i] / 8191], i * 2);
        const key = qx[i] * 16777216 + qy[i] * 4096 + qz[i];
        if (!seen.has(key)) seen.set(key, i);
        weld[i] = seen.get(key);
      }
      return { pos, uv, index, weld };
    }) };
  }
  return rocks;
}

/** How a formation's bodies lie across it at BINS places along it: [middle, half width] pairs. */
function outline(f, noise) {
  const out = new Float32Array(BINS * 2);
  for (let k = 0; k < BINS; k++) { out[k * 2] = Infinity; out[k * 2 + 1] = -Infinity; }
  for (const body of f.bodies) {
    if (body.from > 0) continue;
    const { ring, R } = rockRing(f, body, noise), pts = ring.map((o) => [body.u + o.x + o.nx * (R + o.push), body.w + o.z + o.nz * (R + o.push)]);
    pts.forEach(([u0, w0], j) => {
      const [u1, w1] = pts[(j + 1) % pts.length], a = ((Math.min(u0, u1) / f.hx + 1) / 2) * BINS, b = ((Math.max(u0, u1) / f.hx + 1) / 2) * BINS;
      for (let k = Math.max(0, Math.floor(a)); k <= Math.min(BINS - 1, Math.floor(b)); k++) {
        const u = ((k + 0.5) / BINS * 2 - 1) * f.hx, t = Math.abs(u1 - u0) < 1e-6 ? 0.5 : Math.min(1, Math.max(0, (u - u0) / (u1 - u0))), w = w0 + (w1 - w0) * t;
        out[k * 2] = Math.min(out[k * 2], w);
        out[k * 2 + 1] = Math.max(out[k * 2 + 1], w);
      }
    });
  }
  for (const [from, to, by] of [[1, BINS, -1], [BINS - 2, -1, 1]]) for (let k = from; k !== to; k -= by) if (out[k * 2] === Infinity) { out[k * 2] = out[(k + by) * 2]; out[k * 2 + 1] = out[(k + by) * 2 + 1]; }
  const row = (of) => even(Array.from({ length: BINS }, (_, k) => of(out[k * 2], out[k * 2 + 1])), 1), mid = row((a, b) => (a + b) / 2), half = row((a, b) => (b - a) / 2);
  for (let k = 0; k < BINS; k++) out.set([mid[k], half[k]], k * 2);
  return out;
}
const reach = (table, u, side) => { // table of pairs, u -1..1
  const x = Math.min(BINS - 1, Math.max(0, ((u + 1) / 2) * BINS - 0.5)), i = Math.min(BINS - 2, Math.floor(x)), t = x - i;
  return table[i * 2 + side] * (1 - t) + table[i * 2 + 2 + side] * t;
};

const SORTS = { fin: ["fin", "fin2", "fin3"], butte: ["butte", "mesa", "fin2"], ledge: ["ledge", "mesa", "slick"], dome: ["slick", "ledge", "slick"] };
const SOLID = 120; // m from the road: up to here a formation has colliders
const SIZES = [1.5, 0.8, 0.42, 1.05, 0.28, 0.62]; // of the rocks of a group, from its middle outwards

/**
 * The formations that are drawn. Whatever a car can reach stays; of the rest a quarter, drawn together into two or three
 * groups of very different sizes, as erosion leaves them. Evenly spread they look like chess pieces.
 */
export function standing(formations) {
  const near = formations.filter((f) => f.gap <= SOLID), far = formations.filter((f) => f.gap > SOLID), heart = [];
  const off = (f, g) => Math.hypot(f.x - g.x, f.z - g.z), crowd = far.map((f) => far.reduce((n, g) => n + (off(f, g) < 200), 0));
  for (let n = far.length > 30 ? 3 : 2; n > 0; n--) {
    let best = -1;
    far.forEach((f, i) => { if (heart.every((h) => off(f, h) > 460) && (best < 0 || crowd[i] > crowd[best])) best = i; });
    if (best >= 0) heart.push(far[best]);
  }
  const ranks = heart.map(() => 0), sum = far.reduce((n, f) => (n + f.seed) % 9973, 0);
  const kept = far.map((f) => {
    let at = 0;
    heart.forEach((h, k) => { if (off(f, h) < off(f, heart[at])) at = k; });
    return { f, at, d: off(f, heart[at]) * (0.7 + 0.6 * ((f.seed % 101) / 101)) };
  }).sort((a, b) => a.d - b.d).slice(0, Math.round(far.length / 4)).map(({ f, at }) => {
    const rank = ranks[at]++, k = SIZES[rank % SIZES.length] * (0.88 + 0.24 * ((f.seed % 37) / 37));
    // The leaning tower is remembered at once: about one circuit in nine has it, and has it once
    return { ...f, hx: f.hx * k, hz: f.hz * k, h: f.h * k, rock: rank === 0 && at === 0 && sum % 9 === 0 ? "tower" : undefined };
  });
  return near.concat(kept);
}

/**
 * Which rock of the library stands where: one or more parts per formation, neighbours never the same one the same way round.
 * Each part: { rock, step, from, to (along the formation, m), high, fx, fz, f, solid }.
 */
export function planRocks(kit, formations) {
  const parts = [], used = [];
  for (const f of formations) {
    const solid = f.gap <= SOLID, long = f.hx, names = f.rock ? [f.rock] : SORTS[f.kind] ?? SORTS.butte;
    const n = f.kind === "fin" && solid ? Math.min(3, Math.max(1, Math.round((2 * long) / Math.max(30, 3.4 * f.h)))) : 1;
    const cuts = [0];
    for (let k = 1; k < n; k++) cuts.push((k + (((f.seed >> (k * 5)) % 32) / 32 - 0.5) * 0.4) / n);
    cuts.push(1);
    for (let k = 0; k < n; k++) {
      const lap = n > 1 ? 0.10 : 0, from = -long + 2 * long * Math.max(0, cuts[k] - lap), to = -long + 2 * long * Math.min(1, cuts[k + 1] + lap);
      let best = null;
      for (let t = 0; t < names.length * 4; t++) {
        const pick = ((f.seed >>> 3) + k * 5 + t) % (names.length * 4), name = names[pick % names.length], way = pick >> 2;
        let near = 0;
        for (const q of used) { const d = Math.hypot(q.x - f.x, q.z - f.z); if (d < 260 && q.name === name) near += (q.way === way ? 3 : 1) * (1.2 - d / 260); }
        const { half } = kit.rocks[name], tall = half[1] / half[0], want = (2 * f.h) / (to - from);
        const cost = near + Math.abs(Math.log(want / tall)) * (solid ? 1.6 : 0.4) + t * 0.02;
        if (!best || cost < best.cost) best = { cost, name, way, tall };
      }
      used.push({ x: f.x, z: f.z, name: best.name, way: best.way });
      const own = f.h * (0.86 + 0.28 * (((f.seed >> (7 + k * 3)) % 64) / 64)), shape = ((to - from) / 2) * best.tall;
      parts.push({ f, rock: best.name, step: 1, from, to, high: Math.min(shape * (solid ? 1.6 : 1.3), Math.max(shape * 0.78, own)), fx: best.way & 1 ? -1 : 1, fz: best.way & 2 ? -1 : 1, solid });
    }
  }
  // The finest step for the few that stand next to the road
  parts.filter((p) => p.f.gap < 105).sort((a, b) => a.f.gap - b.f.gap).slice(0, 20).forEach((p) => { p.step = 0; });
  return parts;
}

/** Builds the rocks of a plan, merged by neighbourhood. */
export function buildRocks({ kit, formations, material, groundAt, noise }) {
  const group = new THREE.Group(), cells = new Map(), lines = new Map();
  group.name = "Sandstone";
  for (const part of planRocks(kit, formations)) {
    const { f, from, to, high, fx, fz, solid } = part, { half, foot, steps } = kit.rocks[part.rock], { pos, uv, index, weld } = steps[part.step], n = weld.length;
    const id = `${Math.floor(f.x / 360)},${Math.floor(f.z / 360)}`;
    if (!cells.has(id)) cells.set(id, { parts: [], verts: 0, faces: 0 });
    const cell = cells.get(id);
    if (solid && !lines.has(f)) lines.set(f, outline(f, noise));
    const edge = lines.get(f), mid = (from + to) / 2, hl = (to - from) / 2, deep = hl * (half[2] / half[0]) * (f.kind === "fin" ? 0.8 : 1), cos = Math.cos(f.yaw), sin = Math.sin(f.yaw);
    const floor = f.lo + (f.hi - f.lo) * 0.5, P = new Float32Array(n * 3), N = new Float32Array(n * 3), F = new Float32Array(n * 2), tint = 0.92 + 0.16 * (((f.seed >> 9) % 32) / 32);
    for (let i = 0; i < n; i++) {
      const lx = pos[i * 3], ly = pos[i * 3 + 1], lz = pos[i * 3 + 2], u = mid + lx * fx * hl;
      let w = lz * fz * deep;
      if (edge) {
        // The foot of the library's rock is stretched to the edges of the boxes that a car would hit
        const s = (lz - reach(foot, lx, 0)) / reach(foot, lx, 1), a = Math.abs(s);
        w = reach(edge, u / f.hx, 0) + Math.sign(s) * (a > 1 ? 1 + (a - 1) * 0.35 : a) * fz * reach(edge, u / f.hx, 1);
      }
      const x = f.x + cos * u + sin * w, z = f.z - sin * u + cos * w, land = ly < 0.75 ? groundAt(x, z) : 0;
      const lying = ly < 0.75 ? (land - floor) * (1 - step01(0.05, 0.75, ly)) : 0, y = floor + lying + ly * high - (0.7 + 0.035 * high) * (1 - step01(0.012, 0.07, ly)); // the open rim stays in the ground
      P.set([x, y, z], i * 3);
      F.set([ly < 0.75 ? Math.max(0, y - land) : 9, tint], i * 2);
    }
    const flip = fx * fz < 0, I = new Uint32Array(index.length);
    for (let i = 0; i < index.length; i += 3) {
      const a = index[i], b = index[i + (flip ? 2 : 1)], c = index[i + (flip ? 1 : 2)], A = a * 3, B = b * 3, C = c * 3;
      I[i] = a; I[i + 1] = b; I[i + 2] = c;
      const ux = P[B] - P[A], uy = P[B + 1] - P[A + 1], uz = P[B + 2] - P[A + 2], vx = P[C] - P[A], vy = P[C + 1] - P[A + 1], vz = P[C + 2] - P[A + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      for (const v of [a, b, c]) { const o = weld[v] * 3; N[o] += nx; N[o + 1] += ny; N[o + 2] += nz; }
    }
    for (let i = n - 1; i >= 0; i--) {
      const o = weld[i] * 3, l = Math.hypot(N[o], N[o + 1], N[o + 2]) || 1;
      N[i * 3] = N[o] / l; N[i * 3 + 1] = N[o + 1] / l; N[i * 3 + 2] = N[o + 2] / l;
    }
    cell.parts.push({ P, N, F, uv, I });
    cell.verts += n;
    cell.faces += I.length;
  }
  for (const { parts, verts, faces } of cells.values()) {
    const P = new Float32Array(verts * 3), N = new Float32Array(verts * 3), U = new Float32Array(verts * 2), F = new Float32Array(verts * 2), I = new (verts > 65535 ? Uint32Array : Uint16Array)(faces);
    let v = 0, i = 0;
    for (const q of parts) {
      P.set(q.P, v * 3); N.set(q.N, v * 3); U.set(q.uv, v * 2); F.set(q.F, v * 2);
      for (let k = 0; k < q.I.length; k++) I[i + k] = q.I[k] + v;
      v += q.F.length / 2;
      i += q.I.length;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(P, 3));
    geo.setAttribute("normal", new THREE.BufferAttribute(N, 3));
    geo.setAttribute("uv", new THREE.BufferAttribute(U, 2));
    geo.setAttribute("aFoot", new THREE.BufferAttribute(F, 2));
    geo.setIndex(new THREE.BufferAttribute(I, 1));
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, material);
    mesh.name = "Sandstone walls";
    mesh.castShadow = mesh.receiveShadow = true;
    group.add(mesh);
  }
  return group;
}

/** One rock of the library, filled into a box around the origin: for loose blocks drawn many times. */
export function rockInBox(kit, name, box, step = 0) {
  const { pos, uv, index, weld } = kit.rocks[name].steps[step], n = weld.length, P = new Float32Array(n * 3), F = new Float32Array(n * 2), geo = new THREE.BufferGeometry();
  const size = box.getSize(new THREE.Vector3()), mid = box.getCenter(new THREE.Vector3());
  for (let i = 0; i < n; i++) {
    P.set([mid.x + (pos[i * 3] * size.x) / 2, box.min.y + pos[i * 3 + 1] * size.y, mid.z + (pos[i * 3 + 2] * size.z) / 2], i * 3);
    F.set([0.35 + pos[i * 3 + 1] * 2.4, 1], i * 2);
  }
  geo.setAttribute("position", new THREE.BufferAttribute(P, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  geo.setAttribute("aFoot", new THREE.BufferAttribute(F, 2));
  geo.setIndex(new THREE.BufferAttribute(index, 1));
  geo.computeVertexNormals();
  const N = geo.attributes.normal.array, sum = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) sum[weld[i] * 3 + c] += N[i * 3 + c];
  for (let i = 0; i < n; i++) { const o = weld[i] * 3, l = Math.hypot(sum[o], sum[o + 1], sum[o + 2]) || 1; for (let c = 0; c < 3; c++) N[i * 3 + c] = sum[o + c] / l; }
  geo.computeBoundingSphere();
  return geo;
}

/** The one material of all of them. */
export function rockMaterial(kit, groundY) {
  const mat = new THREE.MeshStandardMaterial({ map: kit.color, roughness: 1, metalness: 0, envMapIntensity: 0.3 });
  mat.customProgramCacheKey = () => `sandstone_sides_${groundY.toFixed(2)}`;
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, { uRelief: { value: kit.relief }, uFace: { value: kit.face }, uScree: { value: kit.scree }, uCliff: { value: kit.wall } });
    applyWorldAtmosphere(shader, { cloudShadows: true, dualCascade: true, aerialPerspective: true, cloudStrength: 0.66, farFadeStart: 145, farFadeEnd: 215 });
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec2 aFoot;\nvarying vec2 vFoot;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvFoot = aFoot;")
      .replace("#include <fog_vertex>", `#include <fog_vertex>
        #ifdef USE_FOG
          vFogDepth *= 1.0 - 0.56 * smoothstep( 3.0, 34.0, vAtmoWorldPos.y - ${groundY.toFixed(2)} );
        #endif`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>
        uniform sampler2D uRelief;
        uniform sampler2D uFace;
        uniform sampler2D uScree;
        uniform sampler2D uCliff;
        varying vec2 vFoot;
        vec3 rockN;`)
      .replace("#include <color_fragment>", `
        {
          vec2 lie = vec2( texture2D( uRelief, vec2( vMapUv.x, vMapUv.y * 0.5 ) ).r, texture2D( uRelief, vec2( vMapUv.x, 0.5 + vMapUv.y * 0.5 ) ).r ) * 2.0 - 1.00392;
          vec3 px = dFdx( vAtmoWorldPos ), py = dFdy( vAtmoWorldPos ), up = normalize( ( vec4( vNormal, 0.0 ) * viewMatrix ).xyz );
          vec2 ux = dFdx( vMapUv ), uy = dFdy( vMapUv );
          vec3 qx = cross( up, px ), qy = cross( py, up ), t = qy * ux.x + qx * uy.x, b = qy * ux.y + qx * uy.y;
          float m = max( dot( t, t ), dot( b, b ) );
          rockN = normalize( m > 0.0 ? ( t * lie.x + b * lie.y ) * inversesqrt( m ) + up * sqrt( max( 0.05, 1.0 - dot( lie, lie ) ) ) : up );
          // Beds, cracks and broken edges come from the world on three sides: they keep their size on a rock of any shape.
          // The rock's own picture only gives the broad tones, varnish, bleached ledges and the dark of the hollows
          vec3 w = pow( abs( normalize( up + 0.7 * rockN ) ), vec3( 5.0 ) );
          w /= w.x + w.y + w.z;
          vec2 sideX = vec2( vAtmoWorldPos.z, - vAtmoWorldPos.y ), sideZ = vec2( vAtmoWorldPos.x, - vAtmoWorldPos.y );
          vec3 cliff = texture2D( uCliff, sideX / 27.0 ).rgb * w.x + texture2D( uCliff, sideZ / 27.0 + 0.37 ).rgb * w.z;
          float fine = texture2D( uFace, sideX / 4.6 ).r * w.x + texture2D( uFace, sideZ / 4.6 ).r * w.z;
          float rubble = texture2D( uScree, vAtmoWorldPos.xz / 5.0 ).r, wide = texture2D( uScree, vAtmoWorldPos.xz / 23.0 ).r;
          // Size of a pixel on the rock in metres: what is finer than that only glitters
          float upright = w.x + w.z, pixel = length( px ) + length( py ), close = smoothstep( 0.11, 0.025, pixel );
          vec3 tone = texture2D( map, vMapUv, 2.0 ).rgb;
          vec3 flank = cliff * vec3( 1.27, 1.55, 1.60 ) * clamp( dot( tone, vec3( 1.13 ) ), 0.35, 1.7 );
          vec3 ledge = tone * ( rubble * rubble + 0.5 * wide * wide ) * ( w.y / 0.31 );
          diffuseColor.rgb = ( flank * mix( 1.0, clamp( fine * fine / 0.21 / max( upright, 0.05 ), 0.5, 1.6 ), 0.50 * close ) + ledge ) * vFoot.y;
          // Steep faces at the foot take the rubble from the side as well, or it would run down them in streaks
          rubble = rubble * w.y + texture2D( uScree, sideX / 5.0 ).r * w.x + texture2D( uScree, sideZ / 5.0 ).r * w.z;
          // Sand has blown against the foot and lies on the ledges
          float drift = smoothstep( 1.6, 0.0, vFoot.x + ( rubble - 0.42 ) * 4.0 ) * 0.85 + smoothstep( 0.80, 0.97, up.y ) * 0.22;
          // Rubble at the foot weathers to the red soil round it, so that the slope grows out of the ground
          float slope = smoothstep( 11.0, 0.5, vFoot.x + ( wide - 0.45 ) * 9.0 ) * smoothstep( 0.30, 0.80, up.y );
          diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.285, 0.172, 0.108 ) * ( 0.55 + 1.05 * rubble ), clamp( max( drift, slope * 0.68 ), 0.0, 0.88 ) );
          #ifdef USE_COLOR
            diffuseColor.rgb *= vColor;
          #endif
          diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.52, 0.47, 0.44 ) * dot( diffuseColor.rgb, vec3( 0.36, 0.48, 0.16 ) ), 0.72 * uNightDarken );
        }`)
      .replace("#include <normal_fragment_maps>", "normal = normalize( ( viewMatrix * vec4( rockN, 0.0 ) ).xyz );")
      .replace("#include <lights_fragment_end>", `#include <lights_fragment_end>
        reflectedLight.directSpecular = reflectedLight.indirectSpecular = vec3( 0.0 );`);
  };
  return mat;
}
