// The light of a street circuit by night: one steel truss ten metres up along one side of the road, a pylon every
// 32 m and a lamp every 4 m, as the temporary systems of real street races are built. From the car it is a string of
// white beads that follows the road. It stands behind the first barrier of its side and is not there for the physics.
import * as THREE from "../vendor/three.module.js";
import { barrierReach } from "./world-colliders.js";
import { FENCE_KIT, lampOnGround, litRoad, mastKit } from "./lighting.js";

export const TRUSS = Object.freeze({ every: 4, pylon: 8, height: 10, behind: 0.9, tilt: 1.05 });
/** What lighting.js needs to know about one lamp of the row: metres to the next, metres it reaches, its light on the ground, its share of glare, the size of its halo, and of its sheen on a dry road: how bright, how large against the head of a mast (squared), and from how many metres away at most. On a wet road the whole row lies as streaks (track.js, uLampRow). */
export const TRUSS_LAMP = Object.freeze({ every: TRUSS.every, reach: 24, power: 0.52, near: 0.1, glow: 0.2, shine: 0.45, wetShine: 0, size: 0.02, shineTo: 40 });

const BLOCK = 240; // m of road that keep one side
const FAR = 1e9, NEAR = 12; // m from the edge of the road within which a barrier can carry the truss

/**
 * How far from the middle of the road the first barrier stands at every station, on both sides (barrierReach): those of
 * the track file and `rails` = [[[x, y, z], [x, y, z]]] of the world round it. Null for a road without any.
 */
export function firstBarriers(track, rails = []) {
  const ends = [];
  for (const p of track.props ?? []) {
    if (!p.half || p.half[0] < 1) continue;
    const co = Math.cos(p.yaw || 0), si = Math.sin(p.yaw || 0), h = p.half[0];
    ends.push([p.pos[0] - co * h, p.pos[2] + si * h, p.pos[0] + co * h, p.pos[2] - si * h]);
  }
  for (const [a, b] of rails) ends.push([a[0], a[2], b[0], b[2]]);
  return ends.length && track.tangent ? barrierReach(track, ends, FAR) : null;
}

/**
 * Where the lamps hang: [{ x, y, z, ax, ay, az (along the truss to the next lamp), reach (metres; those further from the road have a longer throw), power (its light on the ground), tx, tz (towards the road), pylon, foot, last }].
 * `rails` = [[[x, y, z], [x, y, z]]] are barriers beside those of the track file (they carry the row within `near` metres of the road's edge), `solids` = [{ pos, yaw, half }] that nothing may stand in, `free(x, z, r)` says whether a place is clear of buildings.
 */
export function planTruss(track, { rails = [], solids = [], free = () => true, groundAt = null, near = NEAR } = {}) {
  const n = track.S ?? track.center.length, c = track.center;
  if (n < 8) return [];
  const found = firstBarriers(track, rails);
  if (!found) return [];
  const { wall, dir } = found;
  const step = Math.hypot(c[1][0] - c[0][0], c[1][2] - c[0][2]) || 2.5, per = Math.max(1, Math.round(BLOCK / step));
  // How far out the row stands on each side: behind the barrier, never nearer than the one a few metres up or down the road
  const out = [0, 1].map((s) => {
    const raw = new Float64Array(n), w = Math.max(1, Math.round(10 / step));
    for (let i = 0; i < n; i++) {
      let far = 0;
      for (let k = -w; k <= w; k++) far = Math.max(far, wall[s][(i + k + n) % n]);
      raw[i] = far - track.width[i] / 2 > near ? FAR : far + TRUSS.behind;
    }
    const fair = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let sum = 0, m = 0;
      for (let k = -w; k <= w; k++) { const v = raw[(i + k + n) % n]; if (v < FAR) { sum += v; m++; } }
      fair[i] = raw[i] < FAR && m ? Math.max(raw[i] - 0.4, sum / m) : FAR;
    }
    return fair;
  });
  // One side for a stretch of road: the one with more barrier to stand behind, and the last one when both will do
  const sideOf = new Uint8Array(n);
  let last = 0;
  for (let b = 0; b * per < n; b++) {
    const have = [0, 0];
    for (let i = b * per; i < Math.min(n, (b + 1) * per); i++) for (const s of [0, 1]) if (out[s][i] < FAR) have[s]++;
    if (have[1 - last] > have[last] * 1.25) last = 1 - last;
    sideOf.fill(last, b * per, Math.min(n, (b + 1) * per));
  }
  // Where that side has nothing to stand behind, the row crosses over rather than leave the road dark
  for (let i = 0; i < n; i++) if (out[sideOf[i]][i] >= FAR && out[1 - sideOf[i]][i] < FAR) sideOf[i] = 1 - sideOf[i];
  const blocked = blocker(solids, free);
  // Walk the row at its own pace: a lamp every four metres of truss, not of road
  const lamps = [];
  let px = 0, pz = 0, run = 0, have = false, side = -1, since = 0;
  for (let i = 0; i <= n; i++) {
    const j = i % n, s = sideOf[j], d = out[s][j], sign = s ? 1 : -1;
    // barrierReach counts the side with w = dz * tx - dx * tz > 0 as 1: that is (-tz, tx) from the middle of the road
    const x = c[j][0] - dir[j * 2 + 1] * sign * d, z = c[j][2] + dir[j * 2] * sign * d;
    if (d >= FAR || s !== side) { have = false; side = d < FAR ? s : -1; if (lamps.length) lamps[lamps.length - 1].last = true; if (d >= FAR) continue; }
    if (!have) { px = x; pz = z; run = TRUSS.every; have = true; since = 0; continue; }
    let seg = Math.hypot(x - px, z - pz);
    while (run <= seg && seg > 1e-6) {
      const f = run / seg, lx = px + (x - px) * f, lz = pz + (z - pz) * f, y = c[j][1] + TRUSS.height;
      if (blocked(lx, lz, y - 1.5, 0.6)) { if (lamps.length) lamps[lamps.length - 1].last = true; since = 0; }
      else {
        const foot = groundAt?.(lx, lz) ?? c[j][1];
        // Where a pylon cannot stand, the next lamp along gets it
        const pylon = since % TRUSS.pylon === 0 && !blocked(lx, lz, foot + 0.5, 0.35);
        lamps.push({ x: lx, y, z: lz, ax: 1, ay: 0, az: 0, reach: Math.max(TRUSS_LAMP.reach + 1.3 * Math.max(0, d - track.width[j] / 2 - 4.5), 1.5 * (d + track.width[j] / 2)), power: TRUSS_LAMP.power, tx: dir[j * 2 + 1] * sign, tz: -dir[j * 2] * sign, pylon, foot, last: false });
        if (pylon || since % TRUSS.pylon) since++;
      }
      px = lx; pz = lz; seg -= run; run = TRUSS.every;
    }
    run -= seg; px = x; pz = z;
  }
  if (lamps.length) lamps[lamps.length - 1].last = true;
  // No stump of truss with a lamp or two between a house and a gate
  for (let k = lamps.length - 1, end = k; k >= 0; k--) {
    if (k > 0 && !lamps[k - 1].last) continue;
    if (end - k + 1 < 4) lamps.splice(k, end - k + 1);
    end = k - 1;
  }
  // Every lamp carries the piece of truss it hangs in the middle of: that lies along the way between its neighbours
  for (let k = 0; k < lamps.length; k++) {
    const l = lamps[k], first = k === 0 || lamps[k - 1].last, a = first ? l : lamps[k - 1], b = l.last ? l : lamps[k + 1];
    const d = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
    if (d > 0.1) { l.ax = (b.x - a.x) / d; l.ay = (b.y - a.y) / d; l.az = (b.z - a.z) / d; } else { l.ax = -l.tz; l.ay = 0; l.az = l.tx; }
    if (first || l.last) l.pylon = true; // a run ends on a pylon
    // Where the row swings out to a barrier further off, its lamps still look across it
    const along = l.ax * l.tx + l.az * l.tz;
    if (Math.abs(along) > 0.4) {
      const x = l.tx - l.ax * along, z = l.tz - l.az * along, s = Math.hypot(x, z) || 1;
      l.tx = x / s; l.tz = z / s;
    }
  }
  return lamps;
}

/** Whether something of radius r and as high as y would stand in a building or in one of the solids. */
function blocker(solids, free) {
  return (x, z, y, r) => {
    if (!free(x, z, r)) return true;
    for (const q of solids) {
      const half = q.half, dx = x - q.pos[0], dz = z - q.pos[2];
      if (!half || q.pos[1] + half[1] < y || Math.abs(dx) > 60 || Math.abs(dz) > 60) continue;
      const co = Math.cos(q.yaw || 0), si = Math.sin(q.yaw || 0);
      if (Math.abs(dx * co - dz * si) < half[0] + r && Math.abs(dx * si + dz * co) < half[2] + r) return true;
    }
    return false;
  };
}

const EVEN = 0.62, LOW = 0.57, MOST = 2.6; // shares of the light on the median road: what the lamps are set to, and where another one is needed; how much a lamp of the row can be turned up

/**
 * No dark places on the road, over its whole width: lamps of the row are turned up where they hang far away or where no
 * mast helps them, and where that is not enough one more lamp stands behind the barrier on a pole of its own (added to
 * `lamps`, lone: true). `others` = the lamps that are there already, as lampLight() gives them.
 * Returns the places where no pole can stand, for lighting.js to light as a lamp on a fence would.
 */
export function levelLamps(track, lamps, others, { rails = [], solids = [], free = () => true, groundAt = null, poles = true } = {}) {
  const c = track.center, n = c.length, half = (i) => track.width[i] / 2, found = firstBarriers(track, rails), blocked = blocker(solids, free);
  if (n < 8) return [];
  const step = Math.hypot(c[1][0] - c[0][0], c[1][2] - c[0][2]) || 2.5, every = Math.max(1, Math.round(5 / step)), gaps = [], at = [];
  for (let i = 0; i < n; i += every) for (const s of [-1, -0.5, 0, 0.5, 1]) {
    const t = track.tangent[i], l = Math.hypot(t[0], t[2]) || 1;
    at.push({ i, s, x: c[i][0] - t[2] / l * s * half(i), z: c[i][2] + t[0] / l * s * half(i), row: 0, rest: 0 });
  }
  const shine = (lamp, key, by = 1) => {
    const r2 = lamp.reach * lamp.reach;
    for (const p of at) {
      const ox = p.x - lamp.pos.x, oz = p.z - lamp.pos.z, h2 = ox * ox + oz * oz;
      if (h2 < r2) p[key] += by * lampOnGround(lamp, ox, oz, h2, r2);
    }
  };
  for (const o of others) shine(o, "rest");
  const row = lamps.map((l) => lampLight(l));
  for (const o of row) shine(o, "row");
  const light = (p) => litRoad(p.row + p.rest), median = at.map(light).sort((a, b) => a - b)[at.length >> 1];
  // The other way round: how much light lamps must give together for that share of the median
  let need = 0;
  while (litRoad(need) < EVEN * median) need += 0.02;
  for (let round = 0; round < 3 && row.length; round++) {
    const up = new Float64Array(row.length).fill(1);
    for (const p of at) if (p.row + p.rest < need && p.row > 0.02) row.forEach((o, k) => {
      const ox = p.x - o.pos.x, oz = p.z - o.pos.z, h2 = ox * ox + oz * oz;
      if (h2 < o.reach * o.reach) up[k] = Math.max(up[k], (need - p.rest) / p.row);
    });
    row.forEach((o, k) => {
      const to = Math.min(TRUSS_LAMP.power * MOST, o.power * up[k]);
      if (to <= o.power * 1.01) return;
      shine(o, "row", -1); o.power = lamps[k].power = to; shine(o, "row");
    });
  }
  for (let k = 0; k < 40; k++) {
    let p = null;
    for (const q of at) if (light(q) < LOW * median && (!p || light(q) < light(p))) p = q;
    if (!p) break;
    const spot = poles && found ? standFor(p, track, found, blocked, step) : null, reach = FENCE_KIT.reach;
    const lamp = spot ?? { x: c[p.i][0] + (p.x - c[p.i][0]) * (1 + 8 / half(p.i)), z: c[p.i][2] + (p.z - c[p.i][2]) * (1 + 8 / half(p.i)) };
    if (!spot && p.s === 0) { const t = track.tangent[p.i]; lamp.x -= t[2] * (half(p.i) + 8); lamp.z += t[0] * (half(p.i) + 8); }
    const dx = c[p.i][0] - lamp.x, dz = c[p.i][2] - lamp.z, d = Math.hypot(dx, dz) || 1, tx = dx / d, tz = dz / d, y = c[p.i][1];
    if (spot) lamps.push({ x: lamp.x, y: y + TRUSS.height, z: lamp.z, ax: -tz, ay: 0, az: tx, reach, power: FENCE_KIT.power, tx, tz, pylon: true, foot: groundAt?.(lamp.x, lamp.z) ?? y, last: true, lone: true });
    else gaps.push({ x: lamp.x, y, z: lamp.z, tx, tz });
    shine({ pos: lamp, normal: { x: tx, z: tz }, level: 1, ...FENCE_KIT }, "rest");
  }
  return gaps;
}

/** Room for a pole behind the first barrier, on the side of the dark place p when there is any, a few metres up or down the road. */
function standFor(p, track, { wall, cx, cz, dir }, blocked, step) {
  const n = cx.length, near = Math.round(12 / step);
  for (const s of p.s < 0 ? [0, 1] : [1, 0]) for (let k = 0; k <= near * 2; k++) {
    const i = (p.i + (k & 1 ? -1 : 1) * ((k + 1) >> 1) + n) % n, sign = s ? 1 : -1;
    let d = 0;
    for (let j = -2; j <= 2; j++) d = Math.max(d, wall[s][(i + j + n) % n]);
    if (d - track.width[i] / 2 > NEAR) continue;
    d += TRUSS.behind + 0.3;
    const x = cx[i] - dir[i * 2 + 1] * sign * d, z = cz[i] + dir[i * 2] * sign * d;
    // Behind the barriers of the road's other stretches too
    let clear = true;
    for (let j = 0; j < n && clear; j++) {
      const dx = x - cx[j], dz = z - cz[j], far = Math.hypot(dx, dz);
      if (far > 40) continue;
      const u = dx * dir[j * 2] + dz * dir[j * 2 + 1], w = wall[dz * dir[j * 2] - dx * dir[j * 2 + 1] > 0 ? 1 : 0][j];
      clear = far > track.width[j] / 2 + 1.6 && (Math.abs(u) > 2.5 || w > 1e8 || far > w + 0.3);
    }
    if (clear && !blocked(x, z, cz.length ? track.center[i][1] + 0.5 : 0, 0.4)) return { x, z };
  }
  return null;
}

/** A lamp of the row, or a place { x, z, tx, tz } with a kit of its own, as what lights the ground. */
export const lampLight = (l, kit = l) => ({ pos: { x: l.x, z: l.z }, normal: { x: l.tx, z: l.tz }, level: 1, reach: kit.reach, power: kit.power });
/** The high masts of a circuit (layout.mastSites), their heads `height` metres up and a little inward. */
export const mastLights = (sites, height) => sites.map(({ p, toTrack: t }) => lampLight({ x: p[0] + 1.5 * t[0], z: p[2] + 1.5 * t[2], tx: t[0], tz: t[2] }, mastKit(height)));

/** A bar from a to b with four sides and no ends. */
function bar(ax, ay, az, bx, by, bz, t) {
  const g = new THREE.BoxGeometry(t, t, 1), d = new THREE.Vector3(bx - ax, by - ay, bz - az), l = d.length();
  g.setIndex(Array.from(g.index.array.slice(0, 24))); // the last two of its six sides are the ends
  g.scale(1, 1, l);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), d.normalize()));
  return g.translate((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2);
}

/**
 * Builds the row: "Fence floodlight poles" (truss pieces and lamp housings), "Lamp truss pylons" and "Fence floodlights"
 * (the lit faces, with aLamp as on every other lamp of the circuit). `merge` joins plain geometries.
 */
export function buildTruss(lamps, steel, lampMaterial, merge) {
  if (!lamps.length) return null;
  const D = 0.5, half = TRUSS.every / 2;
  // One piece, with its lamp in the middle: two chords, the lacing between them, the lamp and its bracket. x runs along the truss
  const piece = merge([
    bar(-half, 0, 0, half, 0, 0, 0.10), bar(-half, D, 0, half, D, 0, 0.10),
    bar(-half, D, 0, -half / 2, 0, 0, 0.05), bar(-half / 2, 0, 0, 0, D, 0, 0.05), bar(0, D, 0, half / 2, 0, 0, 0.05), bar(half / 2, 0, 0, half, D, 0, 0.05),
    bar(0, 0, 0, 0, -0.26, 0.10, 0.05),
    new THREE.BoxGeometry(0.44, 0.30, 0.40).rotateX(TRUSS.tilt).translate(0, -0.36, 0.20),
  ]);
  const face = new THREE.PlaneGeometry(0.38, 0.34).rotateX(TRUSS.tilt).translate(0, -0.36 - 0.152 * Math.sin(TRUSS.tilt), 0.20 + 0.152 * Math.cos(TRUSS.tilt));
  const on = new THREE.InstancedBufferAttribute(new Float32Array(lamps.length).fill(1), 1).setUsage(THREE.DynamicDrawUsage);
  face.setAttribute("aLamp", on);
  const stands = lamps.filter((l) => l.pylon);
  const pylonGeo = merge([
    new THREE.CylinderGeometry(0.11, 0.15, 1, 6, 1, true).translate(0, 0.5, 0),
    new THREE.BoxGeometry(0.62, 0.035, 0.62).translate(0, 0.02, 0),
  ]);
  const poles = new THREE.InstancedMesh(piece, steel, lamps.length), panes = new THREE.InstancedMesh(face, lampMaterial, lamps.length);
  const pylons = new THREE.InstancedMesh(pylonGeo, steel, stands.length);
  poles.name = "Fence floodlight poles";
  panes.name = "Fence floodlights";
  pylons.name = "Lamp truss pylons";
  const m = new THREE.Matrix4(), x = new THREE.Vector3(), y = new THREE.Vector3(), z = new THREE.Vector3(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3();
  lamps.forEach((l, k) => {
    x.set(l.ax, l.ay, l.az);
    z.set(l.tx, 0, l.tz);
    y.crossVectors(z, x).normalize();
    if (y.y < 0) { x.negate(); y.negate(); } // a piece is the same from both ends
    z.crossVectors(x, y).normalize();
    m.makeBasis(x, y, z).setPosition(l.x, l.y, l.z);
    panes.setMatrixAt(k, m);
    poles.setMatrixAt(k, m);
  });
  stands.forEach((l, k) => {
    pylons.setMatrixAt(k, m.compose(p.set(l.x - l.tx * 0.05, l.foot, l.z - l.tz * 0.05), q.identity(), s.set(1, l.y + D + 0.2 - l.foot, 1)));
  });
  for (const mesh of [poles, panes, pylons]) {
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    // A thousand pieces of thin steel for a small blurred picture, twice in every frame. Wet road and lacquer draw the lamps themselves (uLampRow)
    mesh.userData.skipProbe = true;
  }
  poles.castShadow = pylons.castShadow = false; // thin steel ten metres up: its shadow is lost in the light of the next lamp
  poles.receiveShadow = pylons.receiveShadow = true;
  panes.userData.lampKit = TRUSS_LAMP;
  panes.userData.reach = lamps.map((l) => l.reach);
  panes.userData.power = lamps.map((l) => l.power);
  panes.userData.lone = lamps.map((l) => Boolean(l.lone));
  panes.userData.ends = lamps.map((l) => l.last); // where a run of the row stops, for what mirrors it
  return [poles, panes, pylons];
}
