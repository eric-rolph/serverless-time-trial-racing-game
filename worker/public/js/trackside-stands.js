// Spectator venues: grandstands in five designs, terraces, grass banks and rail areas.
import * as THREE from "../vendor/three.module.js";
import { applyWorldAtmosphere } from "./lighting.js";
import { BANK_BOARD_H } from "./world-colliders.js";
import { standAisles } from "./crowd-mesh.js";
import { fenceMaterial } from "./trackside-steel.js";
import { boardDents, circuitClock } from "./trackside-signs.js";
import { tracksideTexture } from "./trackside-tex.js";
import { paintPlates } from "./trackside-things.js";

const VENUE_CELL = 190; // metres: one merged mesh per material and map square
const LIGHT_CELL = 570; // for kinds with so few triangles that a draw call costs more than drawing them all
const MANY = { steel: true, fine: true };
/** Uprights of a crowd barrier: metres apart, metres wide. */
export const BARS = [0.18, 0.018];
const WRECK_SLOTS = 3;  // broken stand fronts that can be shown at the same time
const PANEL_TOP = 0.9;  // top of the concrete front wall above the stand's base

/**
 * Collects boxes, tubes and wedges of many buildings and merges them per material and map square,
 * so thirty venues cost about as many draw calls as three used to.
 * A frame { o:[x,y,z], r:[x,z], f:[x,z] } maps local (x along the front, y up, z away from the road).
 */
export function venueBuilder() {
  const bins = new Map();
  const tint = new THREE.Color();
  const rot = new THREE.Matrix4(), eul = new THREE.Euler();
  const p = new THREE.Vector3(), m = new THREE.Vector3();
  const bin = (kind, fr) => {
    const cell = MANY[kind] ? VENUE_CELL : LIGHT_CELL, key = `${kind}:${Math.floor(fr.o[0] / cell)}:${Math.floor(fr.o[2] / cell)}`;
    let b = bins.get(key);
    if (!b) bins.set(key, b = { kind, pos: [], nrm: [], uv: [], col: [], idx: [] });
    return b;
  };
  const vert = (b, fr, x, y, z, nx, ny, nz, u, v, shade, metal) => {
    b.pos.push(fr.o[0] + fr.r[0] * x + fr.f[0] * z, fr.o[1] + y, fr.o[2] + fr.r[1] * x + fr.f[1] * z);
    b.nrm.push(fr.r[0] * nx + fr.f[0] * nz, ny, fr.r[1] * nx + fr.f[1] * nz);
    b.uv.push(u, v);
    b.col.push(tint.r * shade, tint.g * shade, tint.b * shade, metal);
  };
  // normal, u axis, v axis (u x v = normal)
  const FACES = [
    [[1, 0, 0], [0, 0, -1], [0, 1, 0]], [[-1, 0, 0], [0, 0, 1], [0, 1, 0]],
    [[0, 1, 0], [1, 0, 0], [0, 0, -1]], [[0, -1, 0], [1, 0, 0], [0, 0, 1]],
    [[0, 0, 1], [1, 0, 0], [0, 1, 0]], [[0, 0, -1], [-1, 0, 0], [0, 1, 0]],
  ];
  /**
   * faces: any of "x" (+x) "X" (-x) "y" (top) "Y" (underside) "z" (back) "Z" (front, toward the road).
   * segs splits the box along x so that a crash can bend it. ribs: trapezoid sheet with its ribs across x.
   */
  const box = (kind, fr, x, y, z, w, h, d, hex, { faces = "xXyYzZ", segs = 1, metal = 0, ao = null, tilt = 0, yaw = 0, uvScale = 0.22, uvAt = null, ribs = false } = {}) => {
    const b = bin(kind, fr);
    tint.set(hex);
    rot.makeRotationFromEuler(eul.set(tilt, yaw, 0, "YXZ"));
    for (let k = 0; k < 6; k++) {
      if (!faces.includes("xXyYzZ"[k])) continue;
      const [fn, fu, fv] = FACES[k];
      const n = k < 2 ? 1 : segs;
      m.set(fn[0], fn[1], fn[2]).applyMatrix4(rot);
      const mx = m.x, my = m.y, mz = m.z;
      const side = my > 0.5 ? 1.04 : my < -0.5 ? 0.72 : 1;
      const first = b.pos.length / 3;
      for (let i = 0; i <= n; i++) {
        for (const t of [-0.5, 0.5]) {
          const s = i / n - 0.5;
          const lx = (fn[0] * 0.5 + fu[0] * s + fv[0] * t) * w;
          const ly = (fn[1] * 0.5 + fu[1] * s + fv[1] * t) * h;
          const lz = (fn[2] * 0.5 + fu[2] * s + fv[2] * t) * d;
          p.set(lx, ly, lz).applyMatrix4(rot);
          const wx = x + p.x, wy = y + p.y, wz = z + p.z;
          const shade = side * (ao ? ao[0] + (ao[1] - ao[0]) * (ly / h + 0.5) : 1);
          let u, v;
          if (kind === "steel" || kind === "fine") { u = ribs ? s * (k < 2 ? d : w) : 0; v = ribs ? 1 : 0; } // metres across the ribs of a sheet
          else if (uvAt) { u = uvAt[0] + (uvAt[1] - uvAt[0]) * (s + 0.5); v = t + 0.5; }
          else if (k < 2) { u = wz * uvScale; v = wy * uvScale; }
          else if (k < 4) { u = wx * uvScale; v = wz * uvScale; }
          else { u = wx * uvScale; v = wy * uvScale; }
          vert(b, fr, wx, wy, wz, mx, my, mz, u, v, shade, metal);
        }
      }
      for (let i = 0; i < n; i++) {
        const a = first + i * 2;
        b.idx.push(a, a + 2, a + 3, a, a + 3, a + 1);
      }
    }
  };
  /** Round bar between two local points. */
  const bar = (kind, fr, x0, y0, z0, x1, y1, z1, r, hex, { metal = 1, sides = 5, segs = 1 } = {}) => {
    const b = bin(kind, fr);
    tint.set(hex);
    const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0, len = Math.hypot(dx, dy, dz) || 1;
    const ax = dx / len, ay = dy / len, az = dz / len;
    // Any vector that is not parallel to the bar gives the ring
    let ux = Math.abs(ay) > 0.9 ? 1 : 0, uy = Math.abs(ay) > 0.9 ? 0 : 1, uz = 0;
    let vx = ay * uz - az * uy, vy = az * ux - ax * uz, vz = ax * uy - ay * ux;
    const vl = Math.hypot(vx, vy, vz); vx /= vl; vy /= vl; vz /= vl;
    ux = vy * az - vz * ay; uy = vz * ax - vx * az; uz = vx * ay - vy * ax;
    const first = b.pos.length / 3;
    for (let e = 0; e <= segs; e++) {
      const t = e / segs;
      for (let i = 0; i < sides; i++) {
        const a = (i / sides) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
        const nx = ux * c + vx * s, ny = uy * c + vy * s, nz = uz * c + vz * s;
        vert(b, fr, x0 + dx * t + nx * r, y0 + dy * t + ny * r, z0 + dz * t + nz * r, nx, ny, nz, 0, 0, 0.94 + 0.08 * ny, metal);
      }
    }
    for (let e = 0; e < segs; e++) {
      for (let i = 0; i < sides; i++) {
        const j = (i + 1) % sides, a = first + e * sides;
        b.idx.push(a + i, a + j, a + i + sides, a + j, a + j + sides, a + i + sides);
      }
    }
  };
  /** Four corners, seen from the side they run round counter-clockwise. net: wire mesh; both: also from behind; normals: one per corner; rect: [u0, v0, u1, v1]. */
  const quad = (kind, fr, A, B, C, D, hex, { metal = 0, shade = 1, both = false, net = false, normals = null, rect = null } = {}) => {
    const b = bin(kind, fr);
    tint.set(hex);
    const E = D === A ? C : D; // three corners only
    const ux = B[0] - A[0], uy = B[1] - A[1], uz = B[2] - A[2], vx = E[0] - A[0], vy = E[1] - A[1], vz = E[2] - A[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1, wide = Math.hypot(ux, uy, uz), high = Math.hypot(vx, vy, vz);
    nx /= l; ny /= l; nz /= l;
    for (const s of both ? [1, -1] : [1]) {
      const first = b.pos.length / 3;
      [A, B, C, D].forEach((p, i) => {
        const n = normals ? normals[i] : [nx, ny, nz], u = i === 1 || i === 2 ? 1 : 0, v = i > 1 ? 1 : 0;
        vert(b, fr, p[0], p[1], p[2], n[0] * s, n[1] * s, n[2] * s, net ? (u * wide) / 3.75 : rect ? rect[u * 2] : 0, net ? (v * high) / 2.24 : rect ? rect[1 + v * 2] : 0, shade, metal);
      });
      if (s > 0) b.idx.push(first, first + 1, first + 2); else b.idx.push(first, first + 2, first + 1);
      if (D === A) continue;
      if (s > 0) b.idx.push(first, first + 2, first + 3); else b.idx.push(first, first + 3, first + 2);
    }
  };
  /** Smooth round body through rings [x, y, z, rx, rz], turned by yaw: a trunk, a head, a canister. Closed at both ends. */
  const tube = (kind, fr, rings, hex, { metal = 0, sides = 7, yaw = 0 } = {}) => {
    const b = bin(kind, fr), first = b.pos.length / 3, c = Math.cos(yaw), s = Math.sin(yaw), last = rings.length - 1;
    tint.set(hex);
    rings.forEach(([x, y, z, rx, rz], k) => {
      const [, ya, , ra] = rings[Math.max(0, k - 1)], [, yb, , rb] = rings[Math.min(last, k + 1)], l = Math.hypot(yb - ya, ra - rb) || 1;
      // The rims round off towards the flat ends, which share their corners
      let ny = (ra - rb) / l, side = (yb - ya) / l;
      if (rx && k === 0 && ny > -0.4) { ny = -0.4; side = 0.917; } else if (rx && k === last && ny < 0.4) { ny = 0.4; side = 0.917; }
      for (let i = 0; i < sides; i++) {
        const a = (i / sides) * Math.PI * 2, u = Math.cos(a), v = Math.sin(a), nl = Math.hypot(u * rz, v * rx) || 1, nu = (u * rz) / nl, nv = (v * rx) / nl;
        vert(b, fr, x + u * rx * c + v * rz * s, y, z - u * rx * s + v * rz * c, (nu * c + nv * s) * side, ny, (nv * c - nu * s) * side, 0, 0, 0.92 + 0.1 * ny, metal);
      }
    });
    for (let k = 0; k < last; k++) for (let i = 0; i < sides; i++) {
      const j = (i + 1) % sides, p = first + k * sides, q = p + sides;
      b.idx.push(p + i, q + i, p + j, p + j, q + i, q + j);
    }
    for (let i = 1; i < sides - 1; i++) b.idx.push(first, first + i, first + i + 1, first + last * sides, first + last * sides + i + 1, first + last * sides + i);
  };
  /** Convex outline in the (z, y) plane, given the thickness along x. Points run counter-clockwise with z to the right and y up. */
  const wedge = (kind, fr, x, thick, pts, hex, { metal = 0, aoBase = 0.8, under = false } = {}) => {
    const b = bin(kind, fr);
    tint.set(hex);
    const lo = Math.min(...pts.map((q) => q[1])), hi = Math.max(...pts.map((q) => q[1]));
    for (const s of [-1, 1]) {
      const first = b.pos.length / 3;
      for (const [z, y] of pts) vert(b, fr, x + s * thick * 0.5, y, z, s, 0, 0, kind === "concrete" ? z * 0.22 : 0, kind === "concrete" ? y * 0.22 : 0, aoBase + (1 - aoBase) * ((y - lo) / (hi - lo)), metal);
      for (let i = 1; i < pts.length - 1; i++) b.idx.push(first, first + (s > 0 ? i + 1 : i), first + (s > 0 ? i : i + 1));
    }
    for (let i = 0; i < pts.length; i++) {
      const [z0, y0] = pts[i], [z1, y1] = pts[(i + 1) % pts.length];
      const l = Math.hypot(z1 - z0, y1 - y0) || 1, ny = -(z1 - z0) / l, nz = (y1 - y0) / l;
      if (ny < -0.7 && !under) continue; // the underside sits on something
      const first = b.pos.length / 3;
      for (const s of [-1, 1]) {
        vert(b, fr, x + s * thick * 0.5, y0, z0, 0, ny, nz, kind === "concrete" ? s * thick * 0.11 : 0, kind === "concrete" ? y0 * 0.22 : 0, 1, metal);
        vert(b, fr, x + s * thick * 0.5, y1, z1, 0, ny, nz, kind === "concrete" ? s * thick * 0.11 : 0, kind === "concrete" ? y1 * 0.22 : 0, 1, metal);
      }
      b.idx.push(first, first + 3, first + 1, first, first + 2, first + 3);
    }
  };
  const build = (parent, mats) => {
    const meshes = [];
    for (const b of bins.values()) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(b.pos, 3));
      g.setAttribute("normal", new THREE.Float32BufferAttribute(b.nrm, 3));
      g.setAttribute("uv", new THREE.Float32BufferAttribute(b.uv, 2));
      g.setAttribute("color", new THREE.Float32BufferAttribute(b.col, 4));
      g.setIndex(b.idx);
      g.computeBoundingSphere();
      const [mat, name] = mats[b.kind];
      const mesh = new THREE.Mesh(g, mat);
      b.mesh = mesh;
      mesh.name = name;
      mesh.matrixAutoUpdate = false;
      meshes.push([b.kind, mesh]);
      parent.add(mesh);
    }
    bins.clear();
    return meshes;
  };
  /** Draws one thing that can be knocked away later. Returns a function that tells, after build(), where its corners are. */
  const loose = (kinds, fr, draw) => {
    const from = kinds.map((kind) => { const b = bin(kind, fr); return [b, b.pos.length]; });
    draw();
    const upTo = from.map(([b]) => b.pos.length);
    return () => from.map(([b, first], i) => ({ attr: b.mesh.geometry.attributes.position, first, count: upTo[i] - first }));
  };
  return { box, bar, tube, quad, wedge, loose, build };
}

/** Up to WRECK_SLOTS places where a stand front has been smashed: bends the tier edge, railing and deck above the hole. */
const VENUE_WRECK_PARS = /* glsl */ `
uniform vec4 uWreckAt[${WRECK_SLOTS}];   // world position, radius along the front
uniform vec4 uWreckDir[${WRECK_SLOTS}];  // x, z away from the road, seed, amount
uniform vec4 uWreckPush[${WRECK_SLOTS}]; // rear face of the loose panel: back = x + y * along + z * up; w = half width, 0 if none
uniform float uWreckMid[${WRECK_SLOTS}]; // middle of that panel along the front
varying float vWreck;
void venueWreck(inout vec3 p) {
  vWreck = 0.0;
  for (int i = 0; i < ${WRECK_SLOTS}; i++) {
    float amt = uWreckDir[i].w;
    if (amt < 0.001) continue;
    vec3 d = p - uWreckAt[i].xyz;
    vec2 o = uWreckDir[i].xy;
    float back = dot(d.xz, o), along = dot(d.xz, vec2(-o.y, o.x));
    float w = (1.0 - smoothstep(0.12, 1.0, abs(along) / uWreckAt[i].w)) * (1.0 - smoothstep(0.4, 3.0, back))
            * smoothstep(-1.4, 0.0, d.y) * (1.0 - smoothstep(2.0, 3.4, d.y)) * amt;
    float k = sin(along * 4.7 + uWreckDir[i].z) * 0.6 + sin(along * 10.3 + back * 5.0 + uWreckDir[i].z * 2.0) * 0.4;
    float rail = smoothstep(0.5, 1.2, d.y);
    p.y -= w * (0.30 + 0.09 * k + 0.24 * rail);
    p.xz += o * w * (0.26 + 0.12 * k + 0.22 * rail);
    vWreck = max(vWreck, w);
    // The deck behind a panel is crushed back as far as the panel has come
    vec4 q = uWreckPush[i];
    if (q.w > 0.0 && back > -0.02 && back < 2.3 && d.y < 0.62) {
      float face = min(q.x + q.y * along + q.z * d.y, 2.2) + 0.03;
      float in_ = 1.0 - smoothstep(q.w, q.w + 0.3, abs(along - uWreckMid[i]));
      float shove = max(0.0, face - dot(p.xz - uWreckAt[i].xz, o)) * in_;
      p.xz += o * shove;
      p.y -= min(shove, 1.0) * (0.16 + 0.08 * k);
      vWreck = max(vWreck, min(1.0, shove * 2.0));
    }
  }
}
`;
/** Smashed surfaces lose their smooth shading and show darker, dusty breaks. */
const VENUE_WRECK_SHADE = /* glsl */ `
#include <normal_fragment_begin>
if (vWreck > 0.02) {
  vec3 wreckN = normalize(cross(dFdx(vViewPosition), dFdy(vViewPosition)));
  normal = normalize(mix(normal, wreckN, min(1.0, vWreck * 1.6)));
  diffuseColor.rgb *= 1.0 - 0.34 * vWreck;
}
`;

/** Ribs of a trapezoid sheet, five to the metre: light and shade near by, their average from afar. vRib = metres across, 1 on ribbed sheet. */
const RIB_SHADE = /* glsl */ `
if (vRib.y > 0.5) {
  float rw = fwidth(vRib.x) * 5.0, rk = 1.0 - smoothstep(0.25, 0.9, rw), rp = fract(vRib.x * 5.0);
  float up = 1.0 - step(0.13, rp), down = step(0.5, rp) * (1.0 - step(0.63, rp));
  vec3 rdx = dFdx(vViewPosition), rdy = dFdy(vViewPosition);
  vec3 across = normalize(rdx * dFdx(vRib.x) + rdy * dFdy(vRib.x));
  normal = normalize(normal + across * (up - down) * 0.75 * rk);
  diffuseColor.rgb *= 1.0 - 0.16 * rk * (step(0.63, rp) + 0.5 * down);
}
`;

/** Merged venue meshes keep their finish in the alpha of the vertex colour: 1 bare zinc, 0.25 dark glass, 0 paint. */
function venueMaterial(params, wreck, opts) {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, ...params });
  const steel = Boolean(opts.steel);
  mat.customProgramCacheKey = () => `TracksideVenue_${steel ? 1 : 0}`;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uWreckAt = wreck.at;
    shader.uniforms.uWreckDir = wreck.dir;
    shader.uniforms.uWreckPush = wreck.push;
    shader.uniforms.uWreckMid = wreck.mid;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\n${VENUE_WRECK_PARS}`)
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvenueWreck(transformed);");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying float vWreck;")
      .replace("#include <normal_fragment_begin>", VENUE_WRECK_SHADE);
    applyWorldAtmosphere?.(shader, {
      cloudShadows: true, dualCascade: true, aerialPerspective: true, wetSurface: true,
      cloudStrength: 0.62, farFadeStart: 145.0, farFadeEnd: 215.0,
    });
    if (!steel) return;
    shader.uniforms.uZinc = { value: tracksideTexture("zinc") };
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec2 vRib;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvRib = uv;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec2 vRib;\nuniform sampler2D uZinc;")
      .replace("#include <color_fragment>", `#include <color_fragment>
diffuseColor.a = opacity;
float vZinc = step(0.6, vColor.a), vGlass = step(0.12, vColor.a) * (1.0 - vZinc);
{
  vec3 zp = vAtmoWorldPos, zn = abs(normalize(vAtmoWorldNormal));
  vec2 zuv = zn.y > 0.7 ? zp.xz : vec2(zn.x > zn.z ? zp.z : zp.x, zp.y);
  vec3 zinc = texture2D(uZinc, zuv * 0.667).rgb;
  diffuseColor.rgb *= mix(vec3(1.0 + (1.0 - vGlass) * 0.9 * (zinc.g - 0.38)), zinc, vZinc);
}`)
      .replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>
roughnessFactor = mix(mix(0.60, 0.07, vGlass), mix(0.72, 0.42, smoothstep(0.10, 0.46, diffuseColor.g)), vZinc);`)
      .replace("#include <metalnessmap_fragment>", `#include <metalnessmap_fragment>
metalnessFactor = vZinc * mix(0.18, 0.52, smoothstep(0.10, 0.46, diffuseColor.g)) + vGlass * 0.35;`)
      .replace("if (vWreck > 0.02) {", `${RIB_SHADE}\nif (vWreck > 0.02) {`);
  };
  return mat;
}

/**
 * Precast front panels and their advertising boards: instanced, and dented and cracked around the point
 * where a car hit them. aHurt = x, y (metres from the panel centre), amount, seed. aSize = panel width, height.
 */
function applyPanelShader(mat, board) {
  mat.customProgramCacheKey = () => `ApexVenuePanel2026_v2_${board ? 1 : 0}`;
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>
attribute vec4 aHurt;
attribute vec2 aSize;
${board ? "attribute vec2 aBoardUv;" : ""}
varying vec3 vPanel;
varying vec2 vHurt;`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>
{
  vec2 pm = position.xy * aSize;
  vPanel = vec3(pm - aHurt.xy, 1.0 - step(0.5, abs(normal.y) + abs(normal.x)));
  vHurt = aHurt.zw;
  float hd = length(vPanel.xy * vec2(1.0, 0.8));
  float dent = exp(-hd * hd * 1.4) * 0.24 + max(0.0, 1.0 - abs(vPanel.x) / (aSize.x * 0.5)) * 0.13;
  dent += sin(vPanel.x * 7.0 + aHurt.w * 9.0) * sin(vPanel.y * 9.0) * 0.03 * exp(-hd);
  float thick = length(vec3(instanceMatrix[2]));
  transformed.z += aHurt.z * dent / max(thick, 0.02);
}
#ifdef USE_MAP
  ${board ? "vMapUv = vec2(aBoardUv.x + aBoardUv.y * uv.x, uv.y);" : "vMapUv = abs(normal.y) > 0.5 ? vec2(position.x * aSize.x, position.z * 0.3) * 0.22 : position.xy * aSize * 0.22;"}
#endif
#ifdef USE_NORMALMAP
  vNormalMapUv = position.xy * aSize * 0.22;
#endif`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vPanel;\nvarying vec2 vHurt;")
      .replace("#include <map_fragment>", `#include <map_fragment>
if (vHurt.x > 0.01) {
  // Cracks run outward from the hit and branch; the middle is crushed to dust.
  float cr = length(vPanel.xy), ca = atan(vPanel.y, vPanel.x);
  float wob = 0.16 * sin(cr * 5.3 + vHurt.y * 20.0) + 0.07 * sin(cr * 17.0 + ca * 3.0);
  float ray = abs(fract((ca + wob) * 1.432 + vHurt.y) - 0.5) / 1.432 * cr * 2.0;
  float ring = abs(cr - 0.62 - 0.17 * sin(ca * 4.0 + vHurt.y * 11.0));
  float crack = max(1.0 - smoothstep(0.006, 0.030, ray) , (1.0 - smoothstep(0.005, 0.022, ring)) * step(0.4, fract(ca * 0.8 + vHurt.y)));
  float reach = 1.0 - smoothstep(1.2 + vHurt.x, 2.4 + vHurt.x, cr);
  diffuseColor.rgb *= 1.0 - ${board ? "0.70" : "0.78"} * crack * reach * vHurt.x;
  float crush = (1.0 - smoothstep(0.10, 0.62, cr + 0.08 * sin(ca * 7.0))) * vHurt.x;
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(${board ? "0.07, 0.07, 0.075" : "0.40, 0.385, 0.36"}), crush * 0.72);
}`)
      .replace("#include <normal_fragment_begin>", `#include <normal_fragment_begin>
if (vHurt.x > 0.02) {
  vec3 dentN = normalize(cross(dFdx(vViewPosition), dFdy(vViewPosition)));
  normal = normalize(mix(normal, dentN, vHurt.x * exp(-dot(vPanel.xy, vPanel.xy) * 0.5)));
}`);
    applyWorldAtmosphere?.(shader, {
      cloudShadows: true, dualCascade: true, aerialPerspective: true, wetSurface: true,
      cloudStrength: 0.62, farFadeStart: 145.0, farFadeEnd: 215.0,
    });
    if (board) boardDents(shader);
  };
  return mat;
}

/** World frame of a stand, bank or rail area (x along its front, z away from the road). */
function venueFrame(def) {
  const l = Math.hypot(def.sh[0], def.sh[2]) || 1;
  const f = [(def.sh[0] * def.out) / l, (def.sh[2] * def.out) / l];
  return { o: def.base, r: [f[1], -f[0]], f };
}

const STEP_H = 0.49, STEP_D = 1.06; // the crowd sits by these
// A finish is the alpha of the vertex colour: bare zinc, paint, or dark glass
const ZINC = { metal: 1 }, PAINT = { metal: 0 }, GLASS = { metal: 0.25 };
const PLANK = 0xf2f3f2, TREAD = 0xd9dbda, SHEET = 0xb4b8b8, PALE = 0xd3d4d0, WHITE = 0xffffff, PANE = 0x2b3338, FRAME = 0x565c60;
/** Colours of roof edges and rear sheets. Most stands are plain. */
const TRIMS = [0xc9ccca, 0x32597d, 0xc9ccca, 0x8f3a2e, 0x4b5155, 0x3a6450];
const hashOf = (a, b = 0) => { const x = Math.sin(a * 12.9898 + b * 78.233 + 4.1) * 43758.5453; return x - Math.floor(x); };

/**
 * What a stand is built like follows from its size and place:
 * hall     concrete, a glazed club behind the top row, floors with windows at the back, a deep flat roof
 * frame    steel rakers on columns, open underneath, a sheet roof on tapered beams
 * canvas   the same frame, low sides, a white fabric roof over arches
 * scaffold a temporary stand of tubes and decks, tarpaulins at the back, no more roof than it needs
 * timber   a few rows of planks without a roof
 */
export function designOf(sd, city = false) {
  if (sd.isMain) return "hall";
  if (sd.roof === false) return "timber";
  const pick = hashOf((sd.id >> 1) + sd.tiers, Math.round(sd.base[0]) % 7);
  if (city) return pick < 0.55 ? "scaffold" : pick < 0.8 ? "canvas" : "frame";
  if (sd.kind !== "terrace") return sd.L > 40 || pick < 0.5 ? "frame" : "canvas";
  return pick < 0.45 ? "scaffold" : pick < 0.86 ? "frame" : "canvas";
}

/** Everything of a stand but its front panels. s = { sd, L, tiers, depth, topY, skirt, segs, ground, trim, venueName }. */
function drawStand(vb, fr, s, design) {
  const { L, tiers, depth, topY, skirt, segs } = s, solid = design === "hall", wood = design === "timber";
  const deckKind = solid ? "concrete" : "steel", deckHex = solid ? WHITE : wood ? 0x9b8566 : PLANK, deckTone = solid || wood ? PAINT : ZINC;
  // The two front rows are a deck on a hollow frame: that is what a car can break into.
  for (let k = 0; k < 2; k++) {
    const y = (k + 1) * STEP_H, z = k * STEP_D;
    vb.box(deckKind, fr, 0, y - 0.09, z + STEP_D * 0.5 + 0.03, L, 0.18, STEP_D + 0.06, deckHex, { faces: "yYZ", segs, ao: [0.8, 0.96], ...deckTone });
    vb.box(deckKind, fr, 0, y - 0.18 - 0.155, z + 0.05, L, 0.31, 0.1, deckHex, { faces: "Zz", segs, ao: [0.6, 0.78], ...deckTone });
  }
  // What stands behind the hollow part, down into the slope
  vb.box("concrete", fr, 0, (0.62 - skirt) * 0.5, 1.7, L + 0.2, 0.62 + skirt, 0.4, 0x8d8f92, { faces: solid ? "Z" : "Zzy", ao: [0.3, 0.5] });
  const shadeAt = (k) => (s.roof ? 1 - 0.26 * Math.pow(k / Math.max(1, tiers - 1), 1.35) : 1);
  for (let k = 2; k < tiers; k++) {
    const q = shadeAt(k);
    if (solid || wood) vb.box(deckKind, fr, 0, (k + 0.5) * STEP_H, (k + 0.5) * STEP_D + 0.03, L, STEP_H, STEP_D + 0.06, deckHex, { faces: "yZ", ao: [0.62 * q, 0.96 * q], ...deckTone });
    else {
      // A tread plank with a lip, and a riser sheet set back under it
      vb.box("steel", fr, 0, (k + 1) * STEP_H - 0.045, (k + 0.5) * STEP_D + 0.03, L, 0.09, STEP_D + 0.06, TREAD, { faces: "yZxX", ao: [0.8 * q, 0.98 * q], ...ZINC });
      vb.box("steel", fr, 0, (k + 0.45) * STEP_H, k * STEP_D + 0.05, L, STEP_H * 0.9, 0.04, SHEET, { faces: "Z", ao: [0.5 * q, 0.72 * q], ...ZINC });
    }
  }
  if (solid) hall(vb, fr, s); else frame(vb, fr, s, design);
  // Railing on the front edge: runs over every panel, so a broken one leaves it hanging
  vb.box("steel", fr, 0, 1.62, -0.14, L + 0.1, 0.06, 0.08, PLANK, { segs, ...ZINC });
  for (let i = 0, n = Math.round(L / 2.05); i <= n; i++) vb.box("fine", fr, (i / n - 0.5) * L, 1.24, -0.14, 0.05, 0.76, 0.06, PLANK, { faces: "xXzZ", ...ZINC });
}

/** Stairs from the ground behind a stand up to a landing at its back row, starting at x0 and running along the back. */
function rearStairs(vb, fr, { L, topY, skirt, ground }, z, dir = 1) {
  const x1 = dir * (-L * 0.5 + 1.6), foot = Math.min(topY - 1, Math.max(-skirt + 0.6, ground(fr, x1 + dir * 2, z)));
  const rise = topY - foot, flights = rise > 4.4 ? 2 : 1, run = Math.min((L - 4) / flights - 1.2, rise / flights / 0.62), steps = Math.max(5, Math.round(rise / flights / 0.18));
  vb.box("fine", fr, x1 - dir * 0.75, topY - 0.05, z, 1.5, 0.07, 1.25, TREAD, ZINC);
  let x = x1, y = topY;
  for (let f = 0; f < flights; f++) {
    for (let i = 0; i < steps; i++) vb.box("fine", fr, x + dir * (run * (i + 0.5)) / steps, y - (rise / flights / steps) * (i + 1) + 0.02, z, run / steps + 0.06, 0.045, 1.15, TREAD, { faces: "xXyY", ...ZINC });
    const x2 = x + dir * run, y2 = y - rise / flights;
    for (const e of [-0.6, 0.6]) {
      const len = Math.hypot(run, y - y2);
      vb.bar("fine", fr, x, y - 0.1, z + e, x2, y2 - 0.1, z + e, 0.075, PLANK, { sides: 4, ...ZINC });
      vb.bar("fine", fr, x, y + 1.02, z + e, x2, y2 + 1.02, z + e, 0.026, PLANK, { sides: 4, ...ZINC });
      vb.bar("fine", fr, x, y + 0.55, z + e, x2, y2 + 0.55, z + e, 0.018, PLANK, { sides: 3, ...ZINC });
      for (let i = 0, n = Math.max(2, Math.round(len / 1.4)); i <= n; i++) { const t = i / n, px = x + (x2 - x) * t, py = y + (y2 - y) * t; vb.bar("fine", fr, px, py - 0.05, z + e, px, py + 1.02, z + e, 0.02, PLANK, { sides: 3, ...ZINC }); }
    }
    // Landing on four legs between two flights
    if (f < flights - 1) {
      vb.box("fine", fr, x2 + dir * 0.6, y2 - 0.03, z, 1.25, 0.06, 1.25, TREAD, ZINC);
      for (const e of [-0.58, 0.58]) {
        for (const q of [0.05, 1.15]) vb.box("fine", fr, x2 + dir * q, (y2 - skirt) * 0.5, z + e, 0.09, y2 + skirt, 0.09, PLANK, { faces: "xXzZ", ...ZINC });
        vb.bar("fine", fr, x2, y2 + 1.02, z + e, x2 + dir * 1.2, y2 + 1.02, z + e, 0.026, PLANK, { sides: 4, ...ZINC });
      }
      x = x2 + dir * 1.2; y = y2;
    }
  }
  for (const e of [-0.58, 0.58]) vb.box("fine", fr, x1 - dir * 1.4, (topY - skirt) * 0.5, z + e, 0.1, topY + skirt, 0.1, PLANK, { faces: "xXzZ", ...ZINC });
  vb.bar("fine", fr, x1 - dir * 1.5, topY + 1.02, z + 0.6, x1, topY + 1.02, z + 0.6, 0.026, PLANK, { sides: 4, ...ZINC });
  vb.bar("fine", fr, x1 - dir * 1.5, topY + 1.02, z - 0.6, x1 - dir * 1.5, topY + 1.02, z + 0.6, 0.026, PLANK, { sides: 4, ...ZINC });
}

/** Handrail with a net below it along the open side of the rows. */
function sideRail(vb, fr, x, s) {
  const { tiers } = s, at = (z) => (z / STEP_D) * STEP_H + STEP_H, z0 = 0.1, z1 = tiers * STEP_D - 0.1;
  for (const h of [1.05, 0.6]) vb.bar("steel", fr, x, at(z0) + h, z0, x, at(z1) + h, z1, h > 1 ? 0.03 : 0.02, PLANK, { sides: 4, ...ZINC });
  for (let i = 0; i <= tiers; i += 2) { const z = Math.min(z1, z0 + i * STEP_D); vb.bar("fine", fr, x, at(z) - 0.45, z, x, at(z) + 1.05, z, 0.024, PLANK, { sides: 4, ...ZINC }); }
  vb.quad("wire", fr, [x, at(z0) + 0.05, z0], [x, at(z1) + 0.05, z1], [x, at(z1) + 1.0, z1], [x, at(z0) + 1.0, z0], WHITE, { net: true });
}

/** A line of things under a roof edge: lamps every bay, a loudspeaker every other one, the cable they hang from. */
function roofFittings(vb, fr, L, bays, y, z) {
  vb.bar("fine", fr, -L * 0.5, y - 0.03, z + 0.1, L * 0.5, y - 0.03, z + 0.1, 0.022, 0x23272a, { sides: 3, ...PAINT });
  for (let i = 0; i < bays; i++) {
    const x = ((i + 0.5) / bays - 0.5) * L;
    vb.box("fine", fr, x, y - 0.12, z, 0.62, 0.13, 0.30, 0xb9bcbb, { faces: "xXyzZ", ...PAINT });
    vb.box("led", fr, x, y - 0.17, z, 0.54, 0.05, 0.24, WHITE, { faces: "Y" });
    if (i % 2 === 0) vb.box("fine", fr, x + 1.5, y - 0.28, z + 0.15, 0.34, 0.46, 0.30, 0x2b2e31, { tilt: 0.35, ...PAINT });
  }
}

/** Steel stands: rakers on columns every five metres, braces, a fence round the foot so nobody walks in underneath. */
function frame(vb, fr, s, design) {
  const { L, tiers, depth, topY, skirt, ground, trim } = s, temp = design === "scaffold", wood = design === "timber";
  const pitch = temp ? 2.6 : 5.4, n = Math.max(2, Math.round(L / pitch)), rake = Math.atan2(STEP_H, STEP_D);
  const under = (z) => (z / STEP_D) * STEP_H - 0.06, backZ = depth + 0.72, hex = wood ? 0x8d7759 : PLANK, tone = wood ? PAINT : ZINC;
  // Seen from below: the backs of the decks
  if (!temp) vb.quad("steel", fr, [-L * 0.5, under(2 * STEP_D), 2 * STEP_D], [L * 0.5, under(2 * STEP_D), 2 * STEP_D], [L * 0.5, under(depth), depth], [-L * 0.5, under(depth), depth], 0x9ea2a2, { shade: 0.62, ...tone });
  else for (let k = 2; k < tiers; k++) vb.box("fine", fr, 0, (k + 1) * STEP_H - 0.1, (k + 0.5) * STEP_D, L, 0.02, STEP_D, 0xa89878, { faces: "Y", ao: [0.7, 0.7], ...PAINT }); // plywood
  const legs = temp ? Math.max(3, Math.round(depth / 2.4)) : depth > 7 ? 3 : 2, r = temp ? 0.032 : 0;
  for (let i = 0; i <= n; i++) {
    const x = (i / n - 0.5) * (L - 0.24), z0 = 1.9, len = Math.hypot(depth - z0, under(depth) - under(z0));
    if (!temp) vb.box("steel", fr, x, (under(z0) + under(depth)) * 0.5 - 0.2, (z0 + depth) * 0.5, 0.16, 0.36, len, hex, { tilt: -rake, faces: "xXYz", ao: [0.72, 0.9], ...tone });
    for (let j = 0; j < legs; j++) {
      const z = z0 + 0.5 + ((backZ - z0 - 0.5) * j) / (legs - 1), top = Math.min(under(Math.min(z, depth)), topY) - 0.05;
      if (temp) vb.bar(j < legs - 1 && i % n ? "fine" : "steel", fr, x, -skirt, z, x, top, z, r, hex, { sides: 4, ...tone });
      else vb.box("steel", fr, x, (top - skirt) * 0.5, z, 0.17, top + skirt, 0.19, hex, { faces: "xXzZ", ao: [0.8, 0.95], ...tone });
      if (temp && j) { // ledgers across and one diagonal per field
        const zp = z0 + 0.5 + ((backZ - z0 - 0.5) * (j - 1)) / (legs - 1);
        for (let h = 0.4; h < top - 0.3; h += 1.9) vb.bar("fine", fr, x, h, zp, x, h, z, 0.024, hex, { sides: 3, ...tone });
        if (i % 2 === 0 || i === n) vb.bar("fine", fr, x, 0.1, zp, x, Math.min(top, 2.4), z, 0.022, hex, { sides: 3, ...tone });
      }
    }
    if (i === n) continue;
    const xb = ((i + 1) / n - 0.5) * (L - 0.24), brace = temp ? i % 3 === 0 : i === 0 || i === n - 1 || i === n >> 1;
    if (brace) {
      const hi = under(depth) - 0.2, lo = Math.max(-skirt + 0.4, -1.2);
      vb.bar("steel", fr, x, lo, backZ, xb, hi, backZ, temp ? 0.024 : 0.035, hex, { sides: 4, ...tone });
      vb.bar("steel", fr, xb, lo, backZ, x, hi, backZ, temp ? 0.024 : 0.035, hex, { sides: 4, ...tone });
    }
    if (temp) for (let h = 0.4; h < topY - 0.4; h += 1.9) vb.bar("fine", fr, x, h, backZ, xb, h, backZ, 0.024, hex, { sides: 3, ...tone });
  }
  if (!temp) for (const h of [under(depth) - 0.25, under(depth) * 0.45]) vb.box("steel", fr, 0, h, backZ, L, 0.2, 0.14, hex, { faces: "yYzZ", ao: [0.8, 0.95], ...tone });
  // Back of the top row: a parapet of sheet or tarpaulin, open above it
  const sheetTop = topY + 1.15, bays = Math.max(2, Math.round(L / 5.4));
  if (temp) {
    // Printed tarpaulin tied to the tubes, with the slack it always has
    for (let i = 0; i < n; i++) {
      // One cloth to a field, laced to its uprights with a gap to the next: weighted hem in the stand's colour, a stripe on top, some older than others, now and then a corner that has come loose
      const xa = (i / n - 0.5) * L + 0.05, xb = ((i + 1) / n - 0.5) * L - 0.05, xm = (xa + xb) / 2, own = hashOf(i, L + depth), y0 = Math.max(0.9, topY - 2.6), c = i % 7 === 3 ? trim : own < 0.25 ? 0xc6c7bf : own > 0.8 ? 0xe6e4da : 0xd9d9d3, z = backZ + 0.05;
      const loose = own > 0.90 ? 0.85 : 0, slack = 0.05 + 0.10 * own, low = (x) => y0 + (x === xb ? loose : 0), hem = 0.24, band = c === trim ? 0xd9d9d3 : trim === 0xc9ccca ? 0x4b5155 : trim, o = { both: true, shade: 0.84 + 0.12 * own, ...PAINT };
      for (const [p, q, a, b] of [[xa, xm, 0, slack], [xm, xb, slack, loose * 0.4]]) vb.quad("steel", fr, [p, low(p) + hem, z + a], [q, low(q) + hem, z + b], [q, sheetTop - 0.42, z + (q === xm ? slack * 0.6 : 0)], [p, sheetTop - 0.42, z + (p === xm ? slack * 0.6 : 0)], c, o);
      vb.quad("steel", fr, [xa, y0, z + 0.02], [xb, y0 + loose, z + 0.02 + loose * 0.4], [xb, y0 + loose + hem, z + loose * 0.4], [xa, y0 + hem, z], band, o);
      vb.quad("steel", fr, [xa, sheetTop - 0.42, z], [xb, sheetTop - 0.42, z], [xb, sheetTop, z], [xa, sheetTop, z], band, o);
    }
  } else vb.box("steel", fr, 0, topY + 0.55, depth + 0.56, L, 1.2, 0.06, wood ? 0x8d7759 : trim, { faces: "zZxXy", ribs: !wood, ao: [0.82, 0.96], ...PAINT });
  vb.bar("steel", fr, -L * 0.5, sheetTop + 0.03, depth + 0.56, L * 0.5, sheetTop + 0.03, depth + 0.56, 0.035, hex, { sides: 4, ...tone });
  vb.box("steel", fr, 0, topY - 0.03, depth + 0.3, L, 0.06, 0.62, TREAD, { faces: "yYz", ...tone });
  for (const sx of [-1, 1]) {
    sideRail(vb, fr, sx * (L * 0.5 - 0.02), s);
    // Edge beam under the ends of the rows
    vb.box("steel", fr, sx * (L * 0.5 + 0.02), topY * 0.5 + 0.02, depth * 0.5, 0.07, 0.30, Math.hypot(depth, topY), hex, { tilt: -rake, faces: "xXyY", ao: [0.8, 1], ...tone });
  }
  // Site fence round the open underside
  const gy = (x, z) => Math.max(-skirt + 0.2, ground(fr, x, z));
  const run = (x0, z0, x1, z1) => {
    const m = Math.max(1, Math.round(Math.hypot(x1 - x0, z1 - z0) / 3.4));
    for (let i = 0; i < m; i++) {
      const a = i / m, b = (i + 1) / m, xa = x0 + (x1 - x0) * a, za = z0 + (z1 - z0) * a, xb = x0 + (x1 - x0) * b, zb = z0 + (z1 - z0) * b, ya = gy(xa, za), yb = gy(xb, zb);
      vb.quad("wire", fr, [xa, ya + 0.1, za], [xb, yb + 0.1, zb], [xb, yb + 1.95, zb], [xa, ya + 1.95, za], WHITE, { net: true });
      for (const h of [0.1, 1.95]) vb.bar("fine", fr, xa, ya + h, za, xb, yb + h, zb, 0.02, PLANK, { sides: 3, ...ZINC });
      vb.bar("fine", fr, xa, ya - 0.1, za, xa, ya + 1.97, za, 0.022, PLANK, { sides: 4, ...ZINC });
    }
  };
  run(-L * 0.5, depth + 1.0, L * 0.5, depth + 1.0);
  for (const sx of [-1, 1]) run(sx * (L * 0.5 + 0.1), 2.2, sx * (L * 0.5 + 0.1), depth + 1.0);
  // What people put underneath: pallets, a stack of barriers, a cable drum
  for (let i = 0; i < 3 + (L > 35 ? 3 : 0); i++) {
    const x = (hashOf(s.sd.id, i) - 0.5) * (L - 6), z = depth * (0.55 + 0.3 * hashOf(i, s.sd.id)), y = gy(x, z), k = i % 3;
    if (y > under(z) - 1.4) continue;
    if (k === 0) for (let q = 0; q < 4; q++) vb.box("fine", fr, x, y + 0.07 + q * 0.15, z, 1.2, 0.12, 0.8, 0x8f7857, { yaw: 0.2 * i, ao: [0.6, 0.9], ...PAINT });
    else if (k === 1) for (let q = 0; q < 6; q++) vb.box("fine", fr, x, y + 0.5, z + q * 0.09, 2.2, 1.0, 0.03, PLANK, { faces: "zZ", tilt: 0.12, ...ZINC });
    else vb.box("fine", fr, x, y + 0.45, z, 1.6, 0.9, 1.0, 0x3f5f49, { ao: [0.6, 0.95], ...PAINT });
  }
  if (!wood) roofOver(vb, fr, s, design, backZ);
  const dir = hashOf(s.sd.id) < 0.5 ? 1 : -1; // the stairs begin at the end -dir and run along the back
  rearStairs(vb, fr, s, depth + 1.75, dir);
  backyard(vb, fr, s, depth + 2.0, dir);
}

const CABINS = [0x2f6f8f, 0x2f6f8f, 0x5b7f4c, 0x7d8588], LIDS = [0x24282a, 0x31573c, 0x2c4c78, 0xb9932b];
/** What stands behind a stand on a race weekend: cabins, bins, bicycles, a stall. free = the end without the stairs. */
function backyard(vb, fr, s, z, free) {
  const { L, ground, sd } = s, gy = (x) => ground(fr, x, z), r = (k) => hashOf(sd.id + 0.37, k), end = free * (L * 0.5 - 1.2);
  let x = end;
  const step = (w) => { const at = x - (free * w) / 2; x -= free * w; return at; };
  const cabins = 2 + Math.floor(r(1) * 3);
  for (let i = 0; i < cabins; i++) {
    const c = step(1.24), y = gy(c), hex = CABINS[Math.floor(r(2) * 4)];
    vb.box("steel", fr, c, y + 0.09, z, 1.12, 0.18, 1.16, 0x33383b, { faces: "xXzZ", ...PAINT });
    vb.box("steel", fr, c, y + 1.14, z, 1.10, 1.96, 1.12, hex, { faces: "xXzZ", ao: [0.72, 1], ...PAINT });
    vb.wedge("steel", fr, c, 1.16, [[z - 0.6, y + 2.12], [z + 0.6, y + 2.12], [z + 0.5, y + 2.3], [z - 0.5, y + 2.3]], 0xe6e7e3, { aoBase: 0.9 });
    vb.box("fine", fr, c, y + 1.12, z + 0.575, 0.74, 1.82, 0.03, hex, { faces: "xXyz", ao: [0.9, 1.12], ...PAINT });
    vb.box("fine", fr, c + 0.28, y + 1.05, z + 0.60, 0.05, 0.14, 0.03, 0xe6e7e3, { faces: "xXyYz", ...PAINT });
    vb.box("fine", fr, c, y + 1.86, z + 0.6, 0.4, 0.1, 0.01, 0x1f2426, { faces: "z", ...PAINT });
  }
  x -= free * 0.8;
  for (let i = 0; i < 3 + Math.floor(r(3) * 4); i++) {
    const c = step(0.68), y = gy(c), q = z - 0.15 + (r(10 + i) - 0.5) * 0.25, yaw = (r(20 + i) - 0.5) * 0.3, lid = LIDS[Math.floor(r(30 + i) * 4)], body = lid === 0xb9932b ? 0x3a3f42 : lid;
    vb.box("fine", fr, c, y + 0.55, q, 0.54, 0.92, 0.60, body, { yaw, ao: [0.7, 1], ...PAINT });
    vb.box("fine", fr, c, y + 1.04, q, 0.60, 0.07, 0.72, lid, { yaw, tilt: r(40 + i) < 0.25 ? 0.22 : 0, ...PAINT });
    for (const e of [-0.22, 0.22]) vb.bar("fine", fr, c + e - 0.03, y + 0.1, q - 0.28, c + e + 0.03, y + 0.1, q - 0.28, 0.1, 0x1c1e20, { sides: 6, ...PAINT });
  }
  x -= free * 1.0;
  // Bicycles in a rack: two rings and a frame are enough at this distance
  if (r(4) < 0.7) {
    const n = 3 + Math.floor(r(5) * 5), x0 = x;
    for (let i = 0; i < n; i++) {
      const c = step(0.44), y = gy(c), hex = [0xa32a24, 0x22262a, 0x2f5a8a, 0xd8d8d2, 0x3d6b4a][Math.floor(r(50 + i) * 5)], lean = (r(60 + i) - 0.5) * 0.12, P = (u, v) => [c + lean * v, y + v, z + u];
      for (const h of [-0.52, 0.52]) for (let k = 0; k < 8; k++) { const R = (a, r) => P(h + Math.cos(a * 0.7854) * r, 0.34 + Math.sin(a * 0.7854) * r); vb.quad("fine", fr, R(k, 0.36), R(k + 1, 0.36), R(k + 1, 0.315), R(k, 0.315), 0x1b1d1f, { both: true }); }
      for (const [a, b] of [[[-0.52, 0.34], [-0.05, 0.32]], [[-0.05, 0.32], [-0.18, 0.86]], [[-0.18, 0.80], [0.36, 0.78]], [[0.36, 0.78], [-0.05, 0.32]], [[0.52, 0.34], [0.34, 0.98]], [[-0.52, 0.34], [-0.18, 0.80]]]) vb.bar("fine", fr, ...P(...a), ...P(...b), 0.018, hex, { sides: 3, ...PAINT });
      vb.box("fine", fr, ...P(-0.2, 0.93), 0.13, 0.06, 0.25, 0x1b1d1f, PAINT);
      vb.bar("fine", fr, c - 0.27, y + 1.0, z + 0.36, c + 0.27, y + 1.0, z + 0.36, 0.014, 0x9a9e9f, { sides: 4, ...ZINC });
    }
    const y0 = gy(x0), y1 = gy(x);
    for (const h of [0.08, 0.42]) vb.bar("fine", fr, x0, y0 + h, z + 0.62, x, y1 + h, z + 0.62, 0.022, PLANK, { sides: 4, ...ZINC });
    x -= free * 1.2;
  }
  // A folding tent with a counter
  if (r(6) < 0.75 && Math.abs(end - x) < L - 13) {
    const c = step(3.2), y = gy(c), cloth = [0xe8e6de, 0x3c6e59, 0x9a3a30, 0x2f5a8a][Math.floor(r(7) * 4)], top = [c, y + 3.05, z];
    const K = [[c - 1.5, z - 0.95], [c + 1.5, z - 0.95], [c + 1.5, z + 0.95], [c - 1.5, z + 0.95]];
    K.forEach(([a, b], i) => {
      const [a2, b2] = K[(i + 1) % 4];
      vb.bar("fine", fr, a, y, b, a, y + 2.2, b, 0.022, PLANK, { sides: 4, ...ZINC });
      vb.quad("steel", fr, [a2, y + 2.22, b2], [a, y + 2.22, b], top, top, cloth, { both: true });
      vb.quad("steel", fr, [a2, y + 1.98, b2], [a, y + 1.98, b], [a, y + 2.22, b], [a2, y + 2.22, b2], i % 2 ? cloth : 0xe8e6de, { both: true, shade: 0.94 });
    });
    vb.quad("steel", fr, [c - 1.48, y + 0.1, z - 0.93], [c + 1.48, y + 0.1, z - 0.93], [c + 1.48, y + 2.0, z - 0.93], [c - 1.48, y + 2.0, z - 0.93], 0xdedcd2, { both: true, shade: 0.8 });
    vb.box("fine", fr, c, y + 0.52, z + 0.62, 2.7, 1.04, 0.5, cloth, { ao: [0.7, 0.95], ...PAINT });
    vb.box("fine", fr, c, y + 1.06, z + 0.62, 2.8, 0.05, 0.62, 0xc9b38c, PAINT);
    for (let i = 0; i < 6; i++) vb.box("fine", fr, c - 1.1 + i * 0.42, y + 1.18, z + 0.55, 0.16, 0.18 + 0.1 * r(70 + i), 0.16, [0xd8a51c, 0xb3261e, 0xe8e6de, 0x3c6e59][i % 4], PAINT);
  }
}

/** A block of concrete under a column, a hand above the ground on its high side. */
function footing(vb, fr, { ground, skirt }, x, z, w) {
  const e = w / 2, all = [[-e, -e], [e, -e], [e, e], [-e, e]].map(([a, b]) => ground(fr, x + a, z + b)), hi = Math.max(...all) + 0.10, lo = Math.max(-skirt - 0.3, Math.min(...all) - 0.25);
  if (hi > lo) vb.box("concrete", fr, x, (hi + lo) * 0.5, z, w, hi - lo, w, 0xa9aaa6, { faces: "xXyzZ", ao: [0.55, 0.95] });
}

/** Outside of a sheet roof: a strip per bay, each a little different after years of sun and rain, every other one with a rooflight of clouded plastic. */
function roofSkin(put, width, D, bays, y, hex) {
  const w = width / bays, tone = (c, k) => [16, 8, 0].reduce((s, b) => s | (Math.min(255, Math.round(((c >> b) & 255) * k)) << b), 0);
  for (let i = 0; i < bays; i++) {
    const k = 0.86 + 0.14 * (((i * 7919 + bays * 104729) % 97) / 97), x = ((i + 0.5) / bays - 0.5) * width;
    // the lower half carries the dirt that rain has washed down
    for (const [z, q] of [[-D / 4, 1], [D / 4, 0.90]]) put("steel", x, y, z, w - 0.05, 0.05, D / 2, tone(hex, k * q), { faces: "y", ribs: true, ...PAINT });
    if (i < bays - 1) put("steel", x + w / 2, y + 0.05, 0, 0.09, 0.05, D, tone(hex, 0.62), { faces: "y", ...PAINT });
    if (i % 2) put("steel", x, y + 0.07, -D * 0.05, Math.min(1.0, w * 0.3), 0.05, D * 0.7, 0x8a979b, { faces: "y", ribs: true, ...PAINT });
  }
}

/** Roofs of the lighter stands. */
function roofOver(vb, fr, s, design, backZ) {
  const { L, depth, topY, skirt, trim } = s, low = topY + (design === "scaffold" ? 2.7 : 3.1), front = -1.3, D = backZ + 0.9 - front, tilt = design === "canvas" ? 0.07 : 0.12;
  const cs = Math.cos(tilt), sn = Math.sin(tilt), yAt = (z) => low + (backZ - z) * (sn / cs), bays = Math.max(2, Math.round(L / (design === "scaffold" ? 5.2 : 5.4)));
  const tone = ZINC, hex = PLANK;
  for (let i = 0; i <= bays; i++) {
    const x = (i / bays - 0.5) * (L + 0.3), top = yAt(backZ);
    if (design === "canvas") {
      vb.box("steel", fr, x, (top - skirt) * 0.5, backZ + 0.02, 0.2, top + skirt, 0.24, hex, { faces: "xXzZ", ao: [0.85, 0.95], ...tone });
      // A welded beam, deep over the column and slim at its nose
      const y0 = yAt(backZ + 0.9), y1 = yAt(front);
      vb.wedge("steel", fr, x, 0.14, [[front, y1 - 0.2], [backZ - 0.6, yAt(backZ) - 0.62], [backZ + 0.9, y0 - 0.34], [backZ + 0.9, y0 - 0.03], [front, y1 - 0.03]], 0xe4e5e2, { metal: 0, aoBase: 0.82, under: true });
      vb.bar("steel", fr, x, topY + 1.2, backZ, x, yAt(backZ - 2.4) - 0.5, backZ - 2.4, 0.05, hex, { sides: 5, ...tone });
    } else {
      // A truss of round tube, deep over the column and slim at its nose, on a tube column with a stay to the rows
      const deep = design === "scaffold" ? 0.80 : 1.15, slim = design === "scaffold" ? 0.42 : 0.5, chord = design === "scaffold" ? 0.052 : 0.075, rear = backZ + 0.9;
      const m = Math.round(D / (design === "scaffold" ? 1.15 : 1.4)), at = (k) => rear - (D * k) / m, hang = (z) => (z > backZ ? slim + (deep - slim) * (rear - z) / 0.9 : slim + (deep - slim) * (z - front) / (backZ - front));
      vb.bar("steel", fr, x, -skirt, backZ + 0.02, x, top - 0.1, backZ + 0.02, chord * 1.7, hex, { sides: 7, ...tone });
      vb.bar("steel", fr, x, yAt(rear) - 0.13, rear, x, yAt(front) - 0.13, front, chord, hex, { sides: 5, ...tone });
      for (const [za, zb] of [[rear, backZ], [backZ, front]]) vb.bar("steel", fr, x, yAt(za) - hang(za) - 0.1, za, x, yAt(zb) - hang(zb) - 0.1, zb, chord, hex, { sides: 5, ...tone });
      for (let k = 0; k < m; k++) { const za = at(k), zb = at(k + 1), up = (z) => yAt(z) - 0.13, dn = (z) => yAt(z) - hang(z) - 0.1; vb.bar("fine", fr, x, k % 2 ? up(za) : dn(za), za, x, k % 2 ? dn(zb) : up(zb), zb, chord * 0.55, hex, { sides: 4, ...tone }); }
      vb.bar("steel", fr, x, topY + 1.0, backZ, x, yAt(backZ - 2.6) - hang(backZ - 2.6) - 0.1, backZ - 2.6, chord * 0.8, hex, { sides: 5, ...tone });
    }
    footing(vb, fr, s, x, backZ + 0.02, design === "scaffold" ? 0.62 : 0.86);
  }
  const mid = (front + backZ + 0.9) * 0.5, deck = (kind, x, y, z, w, h, d, c, o) => vb.box(kind, fr, x, yAt(mid) + y * cs - z * sn, mid + y * sn + z * cs, w, h, d, c, { tilt, ...o });
  if (design === "canvas") {
    // Fabric pulled over a bow in every bay, tied down along the beams
    const m = 6, bow = (t) => 0.95 * (1 - (2 * t - 1) ** 2);
    for (let i = 0; i < bays; i++) for (let k = 0; k < m; k++) {
      const xa = ((i + k / m) / bays - 0.5) * (L + 0.3), xb = ((i + (k + 1) / m) / bays - 0.5) * (L + 0.3), ha = bow(k / m), hb = bow((k + 1) / m), za = front - 0.25, zb = backZ + 0.95;
      const A = [xa, yAt(za) + ha, za], B = [xb, yAt(za) + hb, za], C = [xb, yAt(zb) + hb * 0.8, zb], E = [xa, yAt(zb) + ha * 0.8, zb];
      const lean = (t, way) => { const dx = (3.8 * (2 * t - 1) * bays) / (L + 0.3), l = Math.hypot(dx, 1, sn); return [(dx / l) * way, way / l, (sn / l) * way]; }; // the bow is smooth across its strips
      vb.quad("steel", fr, B, A, E, C, 0xeceae2, { ...PAINT, normals: [lean((k + 1) / m, 1), lean(k / m, 1), lean(k / m, 1), lean((k + 1) / m, 1)] });
      vb.quad("soffit", fr, A, B, C, E, 0xf1efe6, { normals: [lean(k / m, -1), lean((k + 1) / m, -1), lean((k + 1) / m, -1), lean(k / m, -1)] });
      vb.bar("steel", fr, ...A, ...B, 0.045, 0xe4e5e2, { sides: 4, ...PAINT });
      vb.bar("fine", fr, ...E, ...C, 0.04, 0xe4e5e2, { sides: 4, ...PAINT });
    }
    for (let i = 0; i < bays; i++) { const xa = (i / bays - 0.5) * (L + 0.3), xb = ((i + 1) / bays - 0.5) * (L + 0.3); vb.bar("fine", fr, xa, yAt(front) - 0.1, front, xb, yAt(front) - 0.1, front, 0.03, 0xe4e5e2, { sides: 4, ...PAINT }); }
  } else {
    // Trapezoid sheet on purlins; the gutter at the back, a slim edge in front
    roofSkin(deck, L + 0.9, D / cs, bays, 0.06, design === "scaffold" ? 0xc3c7c6 : 0xb3b7b6);
    deck("soffit", 0, 0.03, 0, L + 0.9, 0.02, D / cs, 0xd6d8d6, { faces: "Y", ribs: true });
    const rows = Math.round(D / 1.7);
    for (let k = 0; k <= rows; k++) deck(k === 0 || k === rows ? "steel" : "fine", 0, -0.05, (k / rows - 0.5) * (D / cs - 0.16), L + 0.8, 0.14, 0.07, hex, { faces: "yYzZ", ao: [0.7, 0.95], ...tone });
    deck("steel", 0, 0.02, -D / cs / 2 - 0.03, L + 0.98, 0.26, 0.05, trim, { ...PAINT });
    deck("steel", 0, 0.0, D / cs / 2 + 0.07, L + 0.9, 0.14, 0.15, SHEET, { ...tone });
    for (const e of [-1, 1]) deck("steel", e * (L * 0.5 + 0.46), 0.03, 0, 0.05, 0.2, D / cs, trim, { faces: "xXyY", ...PAINT });
    for (const e of [-1, 1]) vb.bar("fine", fr, e * L * 0.42, yAt(backZ + 0.95) - 0.05, backZ + 0.98, e * L * 0.42, -skirt, backZ + 0.3, 0.045, SHEET, { sides: 5, ...tone }); // downpipes
  }
  roofFittings(vb, fr, L, bays, yAt(1.5) - (design === "canvas" ? 0.25 : 0.2), 1.5);
  flagPoles(vb, fr, s, (z) => yAt(z));
}

/** The flags of the layout fly from thin poles that stand on the roof. */
function flagPoles(vb, fr, s, roofAt) {
  for (const site of s.flags) {
    const dx = site.p[0] - fr.o[0], dz = site.p[2] - fr.o[2], x = dx * fr.r[0] + dz * fr.r[1], z = dx * fr.f[0] + dz * fr.f[1];
    if (Math.abs(x) > s.L * 0.5 + 1 || z < 0 || z > s.depth + 3) continue;
    vb.bar("steel", fr, x, roofAt ? roofAt(z) - 0.2 : -s.skirt, z, x, site.p[1] - fr.o[1] + 0.05, z, 0.045, PLANK, { sides: 5, ...ZINC });
  }
}

/** The main stand: concrete, three floors behind the rows, a club with glass over the top row, a deep flat roof. */
function hall(vb, fr, s) {
  const { L, tiers, depth, topY, skirt, trim } = s, rake = Math.atan2(STEP_H, STEP_D), bays = Math.max(3, Math.round(L / 8)), face = depth + 1.05, out = depth + 4.5;
  const conc = (x, y, z, w, h, d, o = {}) => vb.box("concrete", fr, x, y, z, w, h, d, o.hex ?? WHITE, { ao: [0.74, 0.96], ...o });
  const len = Math.hypot(depth, topY);
  // Ends: a raking beam under the rows with the floors set back behind it, a solid balustrade above
  for (const e of [-1, 1]) {
    const x = e * (L * 0.5 + 0.05);
    vb.box("concrete", fr, x, topY * 0.5 + 0.02, depth * 0.5, 0.42, 0.62, len, WHITE, { tilt: -rake, faces: "xXyYzZ", ao: [0.7, 1] });
    vb.box("concrete", fr, x + e * 0.06, topY * 0.5 + 0.86, depth * 0.5 - 0.1, 0.18, 1.0, len, 0xf4f3ee, { tilt: -rake, faces: "xXyzZ", ao: [0.86, 1] });
    vb.box("steel", fr, x + e * 0.06, topY * 0.5 + 1.42, depth * 0.5 - 0.15, 0.06, 0.05, len, PLANK, { tilt: -rake, faces: "xXyY", ...ZINC });
    // Wall between the beam and the ground, one metre in, with a door and a strip window
    vb.wedge("concrete", fr, e * (L * 0.5 - 0.75), 0.3, [[0.3, -skirt], [face, -skirt], [face, topY - 0.35], [0.3, 0.12]], 0xdcdad4, { aoBase: 0.6 });
    vb.box("steel", fr, e * (L * 0.5 - 0.58), 1.05, depth * 0.72, 0.05, 2.1, 1.1, 0x5d6468, { faces: "xX", ...PAINT });
    for (let k = 0; k < 3; k++) vb.box("steel", fr, e * (L * 0.5 - 0.58), topY * 0.52, depth * (0.74 + k * 0.095), 0.05, 1.0, depth * 0.08, PANE, { faces: "xX", ...GLASS });
    for (const z of [depth * 0.45, depth * 0.78]) conc(x - e * 0.1, ((z / STEP_D) * STEP_H - 0.3 - skirt) * 0.5, z, 0.42, (z / STEP_D) * STEP_H - 0.3 + skirt, 0.5, { faces: "xXzZ" });
  }
  // Rear: ground floor set back behind columns, two floors with ribbon windows above
  const floors = [3.55, topY + 0.02, topY + 3.35], w = L + 0.5;
  conc(0, (floors[0] - skirt) * 0.5, face, w - 1.4, floors[0] + skirt, 0.2, { faces: "zxX", hex: 0xc9c6bf, ao: [0.55, 0.8] });
  for (const y of floors) { // slab edges run round the back like shelves
    conc(0, y - 0.17, (depth + 0.4 + out) * 0.5, w + 0.5, 0.34, out - depth - 0.1, { faces: "xXyYz", ao: [0.9, 1] });
    vb.box("steel", fr, 0, y - 0.39, out - 0.35, w + 0.3, 0.1, 0.06, FRAME, { faces: "zY", ...PAINT });
  }
  for (const e of [-1, 1]) for (const [a, b] of [[floors[0], floors[1]], [floors[1], floors[2]]]) conc(e * (w * 0.5 - 0.12), (a + b) * 0.5, (depth + out) * 0.5, 0.24, b - a - 0.3, out - depth - 0.5, { faces: "xXz", ao: [0.8, 0.95] });
  for (let i = 0; i <= bays; i++) {
    const x = (i / bays - 0.5) * (w - 0.5);
    conc(x, (floors[0] - 0.3 - skirt) * 0.5, out - 0.35, 0.42, floors[0] - 0.3 + skirt, 0.42, { faces: "xXzZ", ao: [0.7, 0.95] });
    if (i === bays) continue;
    const bw = (w - 0.5) / bays, cx = x + bw * 0.5;
    for (let f = 0; f < 2; f++) {
      const a = floors[f], h = floors[f + 1] - a - 0.34;
      vb.box("steel", fr, cx, a + 0.42, out - 0.42, bw, 0.85, 0.08, f ? trim : 0xb7bab8, { faces: "z", ribs: true, ...PAINT });
      vb.box("steel", fr, cx, a + 0.85 + (h - 0.85) * 0.5, out - 0.46, bw - 0.1, h - 0.85, 0.05, PANE, { faces: "z", ao: [1.25, 0.8], ...GLASS });
      vb.box("led", fr, cx, a + h - 0.12, out - 0.425, bw * 0.7, 0.05, 0.02, WHITE, { faces: "z" });
      for (let k = 0; k <= 4; k++) vb.box("fine", fr, x + (bw * k) / 4, a + 0.85 + (h - 0.85) * 0.5, out - 0.42, 0.07, h - 0.85, 0.09, 0xc4c7c5, { faces: "xXz", ...PAINT });
      vb.box("fine", fr, cx, a + 0.87, out - 0.4, bw, 0.05, 0.14, 0xc4c7c5, { faces: "yz", ...PAINT });
    }
    // Ground floor: roller doors, glass doors, a kiosk hatch in turn
    const k = i % 3, dw = k === 1 ? 2.0 : 3.2, dh = k === 1 ? 2.3 : 2.7;
    vb.box("steel", fr, cx, dh * 0.5 - 0.1, face + 0.12, dw, dh, 0.05, k === 0 ? 0xa9adac : k === 1 ? PANE : 0x6f7472, { faces: "z", ribs: k === 0, ...(k === 1 ? GLASS : PAINT) });
    vb.box("fine", fr, cx, dh - 0.02, face + 0.14, dw + 0.2, 0.12, 0.12, FRAME, { faces: "xXyYz", ...PAINT });
    for (const e of [-1, 1]) vb.box("fine", fr, cx + e * (dw * 0.5 + 0.05), dh * 0.5 - 0.1, face + 0.14, 0.1, dh, 0.1, FRAME, { faces: "xXz", ...PAINT });
    if (k === 2) { vb.box("fine", fr, cx, 1.0, face + 0.45, dw, 0.06, 0.6, 0xd6d3c8, { faces: "xXyYz", ...PAINT }); vb.box("fine", fr, cx, 2.62, face + 0.7, dw + 0.4, 0.05, 1.2, trim, { tilt: 0.25, ...PAINT }); }
    vb.box("led", fr, cx, floors[0] - 0.36, face + 1.7, 1.2, 0.05, 0.16, WHITE, { faces: "Y" });
  }
  // Walkway along the upper floor, seen from the track side through the club: railing on the back edge
  vb.bar("fine", fr, -w * 0.5, floors[2] + 0.95, out - 0.05, w * 0.5, floors[2] + 0.95, out - 0.05, 0.028, PLANK, { sides: 4, ...ZINC });
  for (let i = 0; i <= bays * 4; i++) vb.bar("fine", fr, (i / (bays * 4) - 0.5) * w, floors[2], out - 0.05, (i / (bays * 4) - 0.5) * w, floors[2] + 0.95, out - 0.05, 0.018, PLANK, { sides: 3, ...ZINC });
  // Stair towers at both ends of the back, glazed on one side
  for (const e of [-1, 1]) {
    const x = e * (L * 0.5 - 1.6), h = floors[2] + 0.6;
    conc(x, (h - skirt) * 0.5, out + 1.1, 3.4, h + skirt, 2.6, { faces: "xXyz", hex: 0xe3e1db });
    vb.box("steel", fr, x, h * 0.5 + 0.4, out + 2.42, 1.0, h - 1.8, 0.05, PANE, { faces: "z", ao: [1.2, 0.8], ...GLASS });
    for (let y = 1.6; y < h - 0.8; y += 1.25) vb.box("fine", fr, x, y, out + 2.44, 1.1, 0.08, 0.08, 0xc4c7c5, { faces: "yYz", ...PAINT });
    vb.box("steel", fr, x, 1.05, out + 2.44, 1.1, 2.1, 0.06, 0x5d6468, { faces: "z", ...PAINT });
  }
  // The club behind the top row: columns, tall panes, a lit ceiling
  const roofH = topY + 3.55;
  conc(0, topY + 0.24, depth + 0.02, L, 0.5, 0.3, { faces: "yZ", ao: [0.8, 0.95] });
  for (let i = 0; i <= bays; i++) {
    const x = (i / bays - 0.5) * (L - 0.4), bw = (L - 0.4) / bays;
    conc(x, topY + 1.72, depth + 0.1, 0.44, 3.4, 0.5, { faces: "xXZ", ao: [0.85, 0.75] });
    if (i === bays) continue;
    vb.box("steel", fr, x + bw * 0.5, topY + 1.72, depth + 0.12, bw - 0.44, 2.5, 0.05, PANE, { faces: "Z", ao: [1.3, 0.7], ...GLASS });
    vb.box("led", fr, x + bw * 0.5, topY + 2.78, depth + 0.09, bw - 0.9, 0.05, 0.02, WHITE, { faces: "Z" });
    for (let k = 1; k < 5; k++) vb.box("fine", fr, x + (bw * k) / 5, topY + 1.72, depth + 0.07, 0.06, 2.5, 0.08, 0xc4c7c5, { faces: "xXZ", ...PAINT });
    for (const y of [topY + 0.52, topY + 2.95]) vb.box("fine", fr, x + bw * 0.5, y, depth + 0.06, bw - 0.4, 0.08, 0.1, 0xc4c7c5, { faces: "yYZ", ...PAINT });
  }
  // Every aisle ends at a door
  for (const x of standAisles(L)) {
    conc(x, topY + 1.3, depth - 0.05, 1.56, 2.62, 0.36, { faces: "xXyZ", hex: 0xe3e1db, ao: [0.8, 0.9] });
    vb.box("steel", fr, x, topY + 1.1, depth - 0.24, 1.2, 2.16, 0.05, 0x1d2124, { faces: "Z", ...PAINT });
    vb.box("led", fr, x, topY + 2.36, depth - 0.25, 0.5, 0.16, 0.05, WHITE, { faces: "Z" });
  }
  // Roof: a flat box on the rear columns, coffers of purlins underneath, a thin nose far in front of the first row
  const front = -2.4, back = out + 0.5, D = back - front, tilt = 0.10, cs = Math.cos(tilt), sn = Math.sin(tilt), mid = (front + back) * 0.5, at = (y, z) => [roofH + 0.4 + y * cs - z * sn, mid + y * sn + z * cs];
  const deck = (kind, x, y, z, w2, h, d, hex, o) => { const [Y, Z] = at(y, z); vb.box(kind, fr, x, Y, Z, w2, h, d, hex, { tilt, ...o }); };
  roofSkin(deck, L + 3, D, bays, 0.32, 0xb7bab7);
  deck("soffit", 0, 0.02, 0, L + 3, 0.02, D, 0xcfd1cf, { faces: "Y" });
  const rows = Math.round(D / 2.4), ribs = bays * 2;
  for (let k = 0; k <= rows; k++) deck("steel", 0, -0.09, (k / rows - 0.5) * (D - 0.3), L + 2.8, 0.2, 0.13, 0xe0e1dd, { faces: "YzZ", ao: [0.8, 0.95], ...PAINT });
  for (let i = 0; i <= ribs; i++) deck("steel", (i / ribs - 0.5) * (L + 2.6), i % 2 ? -0.12 : -0.2, 0, i % 2 ? 0.12 : 0.26, i % 2 ? 0.26 : 0.42, D - 0.2, 0xe0e1dd, { faces: "xXY", ao: [0.8, 0.95], ...PAINT });
  deck("steel", 0, 0.14, -D * 0.5 - 0.02, L + 3.1, 0.42, 0.08, 0xd9dad6, { ...PAINT });
  deck("steel", 0, 0.14, D * 0.5 + 0.02, L + 3.1, 0.42, 0.08, 0xd9dad6, { ...PAINT });
  for (const e of [-1, 1]) deck("steel", e * (L * 0.5 + 1.52), 0.14, 0, 0.08, 0.42, D, 0xd9dad6, { ...PAINT });
  deck("steel", 0, -0.02, -D * 0.5 - 0.05, L + 3.12, 0.07, 0.09, trim, { ...PAINT });
  // Raking struts carry the nose back to the columns
  for (let i = 0; i <= bays; i++) {
    const x = (i / bays - 0.5) * (L - 0.4), [y1, z1] = at(-0.4, depth * 0.52 - mid);
    vb.bar("steel", fr, x, topY + 1.5, depth - 0.05, x, y1, z1, 0.11, 0xe0e1dd, { sides: 6, ...PAINT });
    conc(x, (roofH + floors[2]) * 0.5, out - 0.5, 0.4, roofH - floors[2] + 0.5, 0.4, { faces: "xXzZ" });
  }
  { const [y, z] = at(-0.42, 1.4 - mid); roofFittings(vb, fr, L, bays * 2, y, z); }
  // Machines on the roof
  for (let i = 0; i < 4; i++) { const x = (i / 3 - 0.5) * L * 0.7, [Y, Z] = at(0.9, D * 0.28); vb.box("fine", fr, x, Y, Z, 2.2, 1.1, 1.3, 0xbfc2c0, { ao: [0.75, 1], ...PAINT }); }
  // A clock hangs from the nose of the roof at either end, square to the road
  s.clocks = [-1, 1].map((e) => {
    const [y, z] = at(-0.95, -D * 0.5 + 0.9), x = e * (L * 0.5 + 0.7);
    vb.bar("steel", fr, x - 0.13, y, z, x + 0.13, y, z, 0.81, 0x24282b, { sides: 28, ...PAINT });
    for (const q of [-0.4, 0.4]) vb.bar("fine", fr, x, y + 0.6, z + q, x, y + 1.25, z + q, 0.025, FRAME, { sides: 5, ...PAINT });
    return { x, y, z };
  });
  s.sign = () => { const [y, z] = at(0.12, -D * 0.5 - 0.2); return { y, z, w: Math.min(15, L * 0.44) }; };
  flagPoles(vb, fr, s, (z) => at(0.3, z - mid)[0]);
}

/**
 * Draws the structure of every stand, grass bank and rail area. extra(vb, ground) may add more to the same meshes. Returns
 * { panels, boards, meshes, wreck, update(dt), smash(x, y, z, frame), lod(cam), reset() }; panels[] = { id, stand, parts, ... }.
 */
export function buildVenues(parent, layout, { mats, glowMaterials, venueName, draw, extra = null }) {
  const vb = venueBuilder();
  const wreck = {
    at: { value: Array.from({ length: WRECK_SLOTS }, () => new THREE.Vector4(0, -9999, 0, 1)) },
    dir: { value: Array.from({ length: WRECK_SLOTS }, () => new THREE.Vector4(0, 1, 0, 0)) },
    push: { value: Array.from({ length: WRECK_SLOTS }, () => new THREE.Vector4(0, 0, 0, 0)) },
    mid: { value: new Array(WRECK_SLOTS).fill(0) },
  };
  const ground = (fr, x, z) => layout.sampleGroundHeight(fr.o[0] + fr.r[0] * x + fr.f[0] * z, fr.o[2] + fr.r[1] * x + fr.f[1] * z) - fr.o[1];
  const colliderById = new Map();
  for (const c of layout.worldColliders) if (c.id) colliderById.set(c.id, c);
  const panels = [], boards = [], clocks = [];

  for (const sd of layout.standDefs) {
    const fr = venueFrame(sd);
    const { L, tiers, isMain } = sd, skirt = sd.skirtDepth || 3.6, design = designOf(sd, Boolean(layout.city));
    const s = {
      sd, L, tiers, skirt, ground, roof: sd.roof !== false, depth: tiers * STEP_D, topY: tiers * STEP_H, segs: Math.max(4, Math.round(L / 0.9)),
      trim: isMain ? 0x35566f : TRIMS[Math.floor(hashOf(sd.id >> 1, 3) * TRIMS.length)],
      flags: (layout.flagSites || []).filter((q) => !q.isGround),
    };
    drawStand(vb, fr, s, design);
    for (const c of s.clocks ?? []) clocks.push(new THREE.Matrix4().makeRotationY(Math.atan2(fr.f[0], fr.f[1])).setPosition(fr.o[0] + fr.r[0] * c.x + fr.f[0] * c.z, fr.o[1] + c.y, fr.o[2] + fr.r[1] * c.x + fr.f[1] * c.z));
    if (isMain && draw) {
      const { y, z, w } = s.sign(), sign = new THREE.Group();
      sign.position.set(fr.o[0], fr.o[1], fr.o[2]);
      sign.rotation.y = Math.atan2(fr.f[0], fr.f[1]);
      draw.printedFascia(sign, 0, y, z, w, 0.62, draw.printPanel(1536, 64, (g, pw, ph) => {
        g.fillStyle = "#1d3344"; g.fillRect(0, 0, pw, ph);
        draw.wordmark(g, 24, 31, 56, true);
        g.font = "bold 44px Arial, sans-serif"; g.fillStyle = "#f1efec";
        g.fillText(venueName + "   /   GRANDSTAND", 300, 47, 1180);
      }), 0.23);
      parent.add(sign);
    }

    // Front wall panels: the ones the physics knows, or an even split when a layout has none
    const ids = Array.isArray(sd.panelIds) && sd.panelIds.length ? sd.panelIds : null;
    const n = ids ? ids.length : Math.max(1, Math.round(L / 6));
    for (let i = 0; i < n; i++) {
      const c = ids ? colliderById.get(ids[i]) : null;
      let x = ((i + 0.5) / n - 0.5) * L, z = -0.14, w = L / n, y0 = -skirt, y1 = PANEL_TOP, t = 0.28;
      if (c) {
        const dx = c.pos[0] - fr.o[0], dz = c.pos[2] - fr.o[2];
        x = dx * fr.r[0] + dz * fr.r[1];
        z = dx * fr.f[0] + dz * fr.f[1];
        w = c.half[0] * 2;
        t = c.half[2] * 2;
        y0 = c.pos[1] - c.half[1] - fr.o[1];
        y1 = Math.min(PANEL_TOP, c.pos[1] + c.half[1] - fr.o[1]);
        if (y1 - y0 < 0.5) y1 = y0 + 0.5;
        // The ground can fall away under the ends of a panel: a footing strip hides the gap
        vb.box("concrete", fr, x, y0 - 0.45 + 0.04, z - 0.03, w, 0.9, t * 0.74, 0x9a9b9c, { faces: "xXyZz", ao: [0.5, 0.75] });
        if (y1 < PANEL_TOP - 0.06) vb.box("concrete", fr, x, (y1 + PANEL_TOP) * 0.5, z - 0.03, w, PANEL_TOP - y1, t * 0.74, WHITE, { faces: "yYZz", segs: 7 });
      }
      panels.push({ id: c ? c.id : 0, stand: sd, fr, x, y: (y0 + y1) * 0.5, z, w: w - 0.03, h: y1 - y0, t, collider: c, u0: x - w * 0.5 });
    }
  }

  // Grass banks and rail areas: rope along the front, advertising boards, worn posts on the real ground
  const fences = []; // one entry to a post, with the ropes that lead to it from the one before
  const rope = (fr, pts, hex) => {
    for (let i = 0; i < pts.length; i++) {
      const [x, y, z] = pts[i];
      fences.push({ at: vb.loose(["steel", "fine"], fr, () => {
      vb.box("steel", fr, x, y + 0.40, z, 0.07, 1.2, 0.07, 0xd8d4c6, { faces: "xXzZ" });
      vb.box("fine", fr, x, y + 1.02, z, 0.085, 0.10, 0.085, 0xa8483a, { faces: "xXyzZ" });
      }), lines: i ? vb.loose(["fine"], fr, () => {
      const [xa, ya, za] = pts[i - 1];
      for (const h of [0.92, 0.52]) {
        const mx = (x + xa) * 0.5, my = (y + ya) * 0.5 + h - 0.09, mz = (z + za) * 0.5;
        vb.bar("fine", fr, xa, ya + h, za, mx, my, mz, 0.014, hex, { metal: 0, sides: 3 });
        vb.bar("fine", fr, mx, my, mz, x, y + h, z, 0.014, hex, { metal: 0, sides: 3 });
      }
      }) : null });
    }
  };
  const line = (fr, x0, z0, x1, z1, step) => {
    const n = Math.max(1, Math.round(Math.hypot(x1 - x0, z1 - z0) / step)), out = [];
    for (let i = 0; i <= n; i++) {
      const x = x0 + ((x1 - x0) * i) / n, z = z0 + ((z1 - z0) * i) / n;
      out.push([x, ground(fr, x, z), z]);
    }
    return out;
  };
  for (const bd of layout.banks || []) {
    const fr = venueFrame(bd), h = bd.L * 0.5 + 0.6;
    rope(fr, line(fr, -h, -0.5, h, -0.5, 2.6), 0xe9e2cf);
    for (const s of [-1, 1]) rope(fr, line(fr, s * h, -0.5, s * h, bd.depth + 0.6, 3.0), 0xe9e2cf);
    // Low terraces of old sleepers between the rows of people, and steps where they leave a way up
    const rows = bd.rows || Math.max(2, Math.floor(bd.depth / 1.3)), pitch = bd.depth / rows, wood = [0x7b6a55, 0x6c5d4c, 0x857662], way = 15 * 0.78, cols = Math.floor(bd.L / 0.78), free = (x) => { const j = (((x / 0.78 + cols / 2) % 15) + 15) % 15; return j > 13.6 || j < 0.2; };
    for (let i = 1; i < rows; i++) for (let x = -bd.L * 0.5 + 0.3, k = 0; x < bd.L * 0.5 - 1.2; x += 2.42, k++) {
      const a = x, b = Math.min(x + 2.36, bd.L * 0.5), z = i * pitch - 0.12, r = hashOf(bd.id + i * 0.31, k);
      if (r < 0.10 || free(a + 0.3) || free((a + b) / 2) || free(b - 0.3)) continue;
      const ya = ground(fr, a, z), yb = ground(fr, b, z), top = 0.13 + 0.05 * r, hex = wood[Math.floor(r * 29) % 3];
      if (!Number.isFinite(ya) || !Number.isFinite(yb)) continue;
      vb.quad("fine", fr, [b, yb - 0.12, z], [a, ya - 0.12, z], [a, ya + top, z], [b, yb + top, z], hex, { shade: 0.86 });
      vb.quad("fine", fr, [b, yb + top, z], [a, ya + top, z], [a, ya + top, z + 0.16], [b, yb + top, z + 0.16], hex, { shade: 1.08 });
      for (const [px, py] of [[a + 0.35, ya], [b - 0.35, yb]]) vb.box("fine", fr, px, py + top * 0.5 - 0.02, z - 0.02, 0.07, top + 0.1, 0.04, 0x5b4d3e, { faces: "Z" });
    }
    for (let x = (14.5 - cols / 2) * 0.78; x < bd.L * 0.5 - 0.7; x += way) for (let z = 0.2; z < bd.depth; z += 0.62) {
      const y = ground(fr, x, z);
      if (Number.isFinite(y)) vb.box("fine", fr, x, y + 0.02, z, 1.05, 0.16, 0.20, wood[Math.round(z * 7) % 3], { faces: "yZ" });
    }
    // The boards the layout has put on the foot of the bank
    // (u range of the banner art per board: wordmark, then the circuit's name on a double board)
    for (const it of layout.items || []) {
      if (it.tag !== "foam_board" || it.owner !== "bank:" + bd.id) continue;
      const w = it.half[0] * 2, mid = (it.pos[0] - fr.o[0]) * fr.r[0] + (it.pos[2] - fr.o[2]) * fr.r[1], x = mid - w * 0.5;
      const y = it.pos[1] + it.half[1] * 2 - BANK_BOARD_H - fr.o[1];
      const corners = vb.loose(["board", "steel", "fine"], fr, () => {
        vb.box("board", fr, mid, y + 0.44, -0.95, w, 0.86, 0.05, WHITE, { faces: "Z", uvAt: it.variant ? [0.245, 0.765] : [0, 0.245] });
        vb.box("steel", fr, mid, y + 0.42, -0.92, w + 0.04, 0.92, 0.04, 0x6c7276, { faces: "xXyzZ" });
        for (let i = 0; i <= w / 2; i++) {
          const px = x + 0.3 + ((w - 0.6) * i) / Math.floor(w / 2);
          vb.bar("fine", fr, px, y - 0.1, -0.55, px, y + 0.75, -0.9, 0.025, PLANK);
        }
      });
      boards.push({ id: it.colliderId, item: it, corners });
    }
  }
  for (const rd of layout.railCrowds || []) {
    // Interlocking steel crowd barriers, each standing on its own piece of ground
    const fr = venueFrame(rd), n = Math.max(1, Math.round(rd.L / 2.3)), w = rd.L / n;
    for (let i = 0; i < n; i++) {
      const xa = -rd.L * 0.5 + i * w + 0.05, xb = xa + w - 0.1, z = -0.05;
      const ya = ground(fr, xa, z), yb = ground(fr, xb, z);
      if (!Number.isFinite(ya) || !Number.isFinite(yb) || Math.abs(ya - yb) > 1.2) continue;
      vb.bar("fine", fr, xa, ya + 1.08, z, xb, yb + 1.08, z, 0.021, PLANK, { sides: 4 });
      vb.bar("fine", fr, xa, ya + 0.2, z, xb, yb + 0.2, z, 0.021, PLANK, { sides: 4 });
      for (const [x, y] of [[xa, ya], [xb, yb]]) {
        vb.bar("fine", fr, x, y - 0.02, z, x, y + 1.08, z, 0.021, PLANK, { sides: 4 });
        vb.bar("fine", fr, x, y + 0.03, z - 0.26, x, y + 0.03, z + 0.26, 0.02, PLANK, { sides: 3 });
      }
      vb.quad("bars", fr, [xb, yb + 0.2, z], [xa, ya + 0.2, z], [xa, ya + 1.08, z], [xb, yb + 1.08, z], WHITE, { net: true });
    }
  }

  extra?.(vb, ground);

  const concrete = venueMaterial({ color: 0xf6f4ef, map: mats.maps.map, normalMap: mats.maps.normalMap, normalScale: new THREE.Vector2(0.76, 0.76), roughness: 0.87, metalness: 0.04, envMapIntensity: 0.48 }, wreck, {});
  const steel = venueMaterial({ color: 0xffffff, envMapIntensity: 1.0 }, wreck, { steel: true });
  const led = draw.registerGlow(glowMaterials, new THREE.MeshStandardMaterial({
    color: 0x161b22, emissive: 0xfff1d6, emissiveIntensity: 0.72, roughness: 0.25, metalness: 0.1,
  }), 0.72, 0.20);
  const plates = venueMaterial({ map: draw.printPanel(1024, 512, paintPlates), roughness: 0.55, metalness: 0.05 }, wreck, {});
  const meshes = vb.build(parent, {
    concrete: [concrete, "Venue concrete"],
    steel: [steel, "Venue steelwork"],
    fine: [steel, "Venue fittings"],
    soffit: [mats.soffit, "Stand canopy lining"],
    led: [led, "Stand canopy lights"],
    board: [mats.sponsor, "Bank advertising boards"],
    wire: [mats.wire ?? fenceMaterial(2.24), "Venue wire"],
    bars: [mats.bars ?? fenceMaterial(2.24, { bars: BARS }), "Venue barrier bars"],
    plate: [plates, "Trackside plates"],
  });
  const fine = [];
  for (const [kind, mesh] of meshes) {
    if (kind === "concrete" || kind === "steel") mesh.castShadow = true;
    else mesh.userData.skipShadowCast = true;
    if (kind === "fine") fine.push(mesh);
  }

  if (clocks.length) parent.add(circuitClock(clocks));

  // Front panels, one instance per panel in each of three draws
  const N = panels.length;
  const hurt = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(1, N) * 4), 4);
  hurt.setUsage(THREE.DynamicDrawUsage);
  const parts = [];
  if (N) {
    const size = new Float32Array(N * 2), boardSize = new Float32Array(N * 2), boardUv = new Float32Array(N * 2);
    const wallGeo = new THREE.BoxGeometry(1, 1, 1, 8, 3, 1);
    const boardGeo = new THREE.PlaneGeometry(1, 1, 16, 2).rotateY(Math.PI);
    const glassGeo = new THREE.BoxGeometry(1, 1, 1);
    const glassMat = new THREE.MeshPhysicalMaterial({
      color: 0xb9c8c4, roughness: 0.10, metalness: 0.0, transparent: true, opacity: 0.20, clearcoat: 1.0,
      envMapIntensity: 1.6, side: THREE.DoubleSide,
    });
    const wallMat = applyPanelShader(new THREE.MeshStandardMaterial({
      color: 0xf6f4ef, map: mats.maps.map, normalMap: mats.maps.normalMap, normalScale: new THREE.Vector2(0.76, 0.76),
      roughness: 0.87, metalness: 0.04, envMapIntensity: 0.48,
    }), false);
    const boardMat = applyPanelShader(new THREE.MeshStandardMaterial({
      map: mats.sponsorTex, roughness: 0.62, metalness: 0.04, side: THREE.DoubleSide,
    }), true);
    const wall = new THREE.InstancedMesh(wallGeo, wallMat, N), board = new THREE.InstancedMesh(boardGeo, boardMat, N), glass = new THREE.InstancedMesh(glassGeo, glassMat, N);
    wall.name = "Stand front panels"; board.name = "Stand front boards"; glass.name = "Stand front glass";
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), v = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
    panels.forEach((pn, i) => {
      const { fr } = pn;
      q.setFromAxisAngle(up, Math.atan2(fr.f[0], fr.f[1]));
      const put = (mesh, y, z, w, h, d) => {
        v.set(fr.o[0] + fr.r[0] * pn.x + fr.f[0] * z, fr.o[1] + y, fr.o[2] + fr.r[1] * pn.x + fr.f[1] * z);
        mesh.setMatrixAt(i, m.compose(v, q, s.set(w, h, d)));
      };
      const top = pn.y + pn.h * 0.5, bh = Math.min(0.84, pn.h - 0.08);
      put(wall, pn.y, pn.z, pn.w, pn.h, pn.t);
      put(board, top - 0.03 - bh * 0.5, pn.z - pn.t * 0.5 - 0.025, pn.w - 0.05, bh, 0.3);
      put(glass, 1.22, -0.14, pn.w - 0.06, 0.68, 0.04);
      size.set([pn.w, pn.h], i * 2);
      boardSize.set([pn.w - 0.05, bh], i * 2);
      // Whole banners only (about 16 m each). They are read from the road, so u runs against +x.
      const unit = pn.stand.L / Math.max(1, Math.round(pn.stand.L / 16));
      boardUv.set([(pn.stand.L * 0.5 - pn.x - pn.w * 0.5) / unit, pn.w / unit], i * 2);
      pn.index = i;
      pn.boardY = top - 0.03 - bh * 0.5 - pn.y;
    });
    wallGeo.setAttribute("aHurt", hurt); boardGeo.setAttribute("aHurt", hurt);
    wallGeo.setAttribute("aSize", new THREE.InstancedBufferAttribute(size, 2));
    boardGeo.setAttribute("aSize", new THREE.InstancedBufferAttribute(boardSize, 2));
    boardGeo.setAttribute("aBoardUv", new THREE.InstancedBufferAttribute(boardUv, 2));
    for (const mesh of [wall, board, glass]) {
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.computeBoundingSphere();
      parent.add(mesh);
      parts.push(mesh);
    }
    glass.renderOrder = 3;
  }

  // -- Crash animation -------------------------------------------------------
  const live = Array.from({ length: WRECK_SLOTS }, () => ({ t: -1, T: 0.5, k: 1, pn: null }));
  const cracking = []; // { panel, t }
  let next = 0;
  const local = (fr, x, z, axis) => (x - fr.o[0]) * axis[0] + (z - fr.o[2]) * axis[1];
  /** Start the tier edge, railing and deck of a stand sagging at a world position. */
  const smash = (pn, x, y, z, severity) => {
    const { fr } = pn, i = next;
    next = (next + 1) % WRECK_SLOTS;
    const along = THREE.MathUtils.clamp(local(fr, x, z, fr.r), pn.x - pn.w * 0.5, pn.x + pn.w * 0.5);
    wreck.at.value[i].set(fr.o[0] + fr.r[0] * along, fr.o[1] + 0.5, fr.o[2] + fr.r[1] * along, 2.6 + 1.0 * severity);
    wreck.dir.value[i].set(fr.f[0], fr.f[1], (along * 7.3) % 6.28, 0);
    live[i].t = 0;
    live[i].pn = pn;
    wreck.push.value[i].set(0, 0, 0, 0);
    live[i].T = 0.38 + 0.3 * Math.min(1, severity * 0.6);
    live[i].k = THREE.MathUtils.clamp(0.65 + 0.35 * severity, 0.65, 1.15);
    cracking.push({ pn, t: 0 });
    hurt.setXYZW(pn.index, THREE.MathUtils.clamp(along - pn.x, -pn.w * 0.42, pn.w * 0.42),
      THREE.MathUtils.clamp(y - fr.o[1] - pn.y, -pn.h * 0.35, pn.h * 0.35), 0, ((pn.index * 0.37) % 1) + 0.01);
    hurt.needsUpdate = true;
  };
  /** A loose panel has moved: (x, y, z) = middle of its rear face, n = which way that face looks. */
  const shove = (pn, x, y, z, n) => {
    const { f } = pn.fr;
    for (let i = 0; i < WRECK_SLOTS; i++) {
      if (live[i].pn !== pn) continue;
      const at = wreck.at.value[i], q = wreck.push.value[i], facing = n.x * f[0] + n.z * f[1];
      const dx = x - at.x, dy = y - at.y, dz = z - at.z;
      if (facing < 0.45) { q.w = 0; return; } // turned or lying flat: it no longer fills the gap
      q.set((dx * n.x + dy * n.y + dz * n.z) / facing, -(n.z * f[0] - n.x * f[1]) / facing, -n.y / facing, pn.w * 0.5 - 0.05);
      wreck.mid.value[i] = dz * f[0] - dx * f[1];
      return;
    }
  };
  const update = (dt) => {
    stepFences(dt);
    for (let i = 0; i < WRECK_SLOTS; i++) {
      const l = live[i];
      if (l.t < 0) continue;
      l.t += dt;
      const u = Math.min(1, l.t / l.T);
      // Falls, drops a little too far and settles
      wreck.dir.value[i].w = l.k * (u < 1 ? (1 - (1 - u) * (1 - u)) * (1 + 0.16 * Math.sin(u * Math.PI)) : 1);
      if (u >= 1) l.t = -1;
    }
    for (let i = cracking.length - 1; i >= 0; i--) {
      const c = cracking[i];
      c.t += dt;
      hurt.setZ(c.pn.index, Math.min(1, c.t / 0.3));
      hurt.needsUpdate = true;
      if (c.t >= 0.3) cracking.splice(i, 1);
    }
  };
  // ---- the ropes before the banks: what drives into them takes them down, and a marshal lets them down to get through
  for (const q of fences) {
    q.at = q.at(); q.lines = q.lines ? q.lines() : [];
    const a = q.at[0], p = a.attr.array; let x = 0, z = 0, y = Infinity;
    for (let i = a.first; i < a.first + a.count; i += 3) { x += p[i]; z += p[i + 2]; y = Math.min(y, p[i + 1]); }
    q.x = x / (a.count / 3); q.z = z / (a.count / 3); q.y = y + 0.2; q.post = q.cord = 0; q.dx = q.dz = 0; q.was = null; q.mx = q.x; q.mz = q.z;
    if (q.lines.length) { const l = q.lines[0], o = l.attr.array; q.mx = (q.x + o[l.first]) / 2; q.mz = (q.z + o[l.first + 2]) / 2; }
  }
  const falling = [], REST = 1.45;
  const bend = (q) => {
    q.was ??= [...q.at, ...q.lines].map((r) => r.attr.array.slice(r.first, r.first + r.count));
    let k = 0; const e = (t) => { const u = Math.min(1, t); return u * u * (3 - 2 * u); }, a = e(q.post) * REST, c = Math.cos(a), s = Math.sin(a), fall = e(q.cord);
    for (const r of [...q.at, ...q.lines]) {
      const w = q.was[k], p = r.attr.array, cord = k++ >= q.at.length;
      for (let i = 0; i < r.count; i += 3) {
        const x = w[i] - q.x, y = w[i + 1] - q.y, z = w[i + 2] - q.z, j = r.first + i;
        if (cord) { p[j] = w[i] + q.dx * 0.5 * fall; p[j + 1] = w[i + 1] - Math.max(0, y - 0.03 - 0.02 * Math.sin(i)) * fall; p[j + 2] = w[i + 2] + q.dz * 0.5 * fall; continue; }
        const l = x * q.dx + z * q.dz, up = Math.max(0, y), g = l * c + up * s; // the post tips over its foot
        p[j] = w[i] + q.dx * (g - l); p[j + 1] = q.y + (y < 0 ? y : up * c - l * s + 0.05 * (1 - c)); p[j + 2] = w[i + 2] + q.dz * (g - l);
      }
      r.attr.addUpdateRange(r.first, r.count); r.attr.needsUpdate = true;
    }
  };
  /** Whatever of a rope fence stands within r of (x, z) comes down: all of it, along (dx, dz), or only the ropes. */
  const dropFence = (x, z, r, dx = 0, dz = 0, ropes = false) => {
    let n = 0;
    for (const q of fences) {
      const a = x - q.x, b = z - q.z, m = (x - q.mx) ** 2 + (z - q.mz) ** 2;
      if (Math.abs(a) > r + 3 || Math.abs(b) > r + 3) continue;
      const hit = a * a + b * b < r * r, near = m < (r + 0.6) ** 2; if (!hit && !near) continue;
      let start = false;
      if (near && !q.cord) { q.cord = 1e-3; start = true; }
      if (hit && !ropes && !q.post) { const l = Math.hypot(dx, dz), o = Math.hypot(a, b) || 1; q.dx = l > 0.5 ? dx / l : -a / o; q.dz = l > 0.5 ? dz / l : -b / o; q.post = 1e-3; q.cord ||= 1e-3; start = true; }
      if (start) { n++; if (!falling.includes(q)) falling.push(q); }
    }
    return n;
  };
  const stepFences = (dt) => {
    for (let i = falling.length - 1; i >= 0; i--) {
      const q = falling[i]; if (q.post) q.post = Math.min(1, q.post + dt / 0.45); if (q.cord) q.cord = Math.min(1, q.cord + dt / 0.5);
      bend(q); if ((!q.post || q.post >= 1) && (!q.cord || q.cord >= 1)) falling.splice(i, 1);
    }
  };
  const mendFences = () => { falling.length = 0; for (const q of fences) if (q.post || q.cord) { q.post = q.cord = 0; q.dx = q.dz = 0; bend(q); } };
  /** Railings, trusses and stair treads are not worth drawing from far away. reach in metres from the edge of their square. */
  const lod = (cam, reach = 120) => {
    for (const mesh of fine) {
      const b = mesh.geometry.boundingSphere;
      mesh.visible = Math.hypot(cam.x - b.center.x, cam.z - b.center.z) - b.radius < reach;
    }
  };
  const reset = () => {
    mendFences();
    for (let i = 0; i < WRECK_SLOTS; i++) {
      live[i].t = -1;
      live[i].pn = null;
      wreck.push.value[i].set(0, 0, 0, 0);
      wreck.mid.value[i] = 0;
      wreck.at.value[i].set(0, -9999, 0, 1);
      wreck.dir.value[i].set(0, 1, 0, 0);
    }
    next = 0;
    cracking.length = 0;
    hurt.array.fill(0);
    hurt.needsUpdate = true;
  };
  /** Take the cracks out of one panel again. */
  const mend = (pn) => {
    const i = cracking.findIndex((c) => c.pn === pn);
    if (i >= 0) cracking.splice(i, 1);
    hurt.setXYZW(pn.index, 0, 0, 0, 0);
    hurt.needsUpdate = true;
  };
  return { panels, boards, parts, meshes: meshes.map((e) => e[1]), wreck, hurt, update, smash, shove, mend, lod, reset, dropFence, fences };
}

