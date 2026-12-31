import * as THREE from "../vendor/three.module.js";
import { ROW_SOFT, WORLD_ATMO, lampsNear } from "./lighting.js";
import { HUB_F, HUB_R, HUB_X, ROAD_Y } from "./car-size.js";
import { turnTitle } from "./corner-names.js";

// The vehicle origin in the simulation is a chassis datum. The shell is built
// relative to the floor. This offset never enters a state snapshot or a replay.
export const SHELL_Y = -0.54;

// A reset leaves the kernel's wheel arrays unpopulated until the first tick.
// Use the fixed hardpoints for this one pose only. Don't step a live sim to
// populate these values, or its state will be a tick ahead of the log.
export function gridState(sim) {
  const state = sim.state();
  const orientation = new THREE.Quaternion(...state.quat);
  for (const [i, wheel] of state.wheels.entries()) {
    const hub = new THREE.Vector3(i % 2 ? 0.84 : -0.84, -0.56, i < 2 ? 1.30 : -1.30);
    hub.applyQuaternion(orientation).add(new THREE.Vector3(...state.pos)).toArray(wheel.pos);
  }
  return state;
}

// A longer lens keeps the nose and the rear axle in proportion. The orbit
// runs in chassis coordinates so it also works on tracks facing north.
// Low 3/4 hero showroom angles showcase the front wing, metallic
// clearcoat, carbon Halo, forged 10-spoke rims and rear wing cleanly.
const portraits = [
  [-37,  6.2 ],
  [146,  8.2 ],
  [-88,  4.8 ],
];
const target = new THREE.Vector3();

// Keep the lens on the road side of the start-line truss and beneath
// its service deck, even when orbiting over the car from one side to the other.
function orbitRadius(distance, yaw, pitch) {
  return Math.min(distance,5.35/Math.abs(Math.sin(yaw)*Math.cos(pitch)),4.25/Math.sin(pitch));
}

// Outer points on both wings, the floor, slicks and roll hoop. The nearest
// endplate can grow by 30% in perspective when the orbit is close to a post.
const silhouette = [
  [1.02,-.31,2.34], [1.02,.10,2.34], [.58,.71,HUB_R-.76], [.58,.48,HUB_R-.76],
  [.98,-.35,-1.63], [.98,-.35,1.63], [1.04,.33,1.3], [1.04,.33,-1.3],
  [.22,.94,-.5], [.38,-.17,HUB_R-.42],
];
const chassisToView = new THREE.Matrix4(), edge = new THREE.Vector3();
function frameShowroom(camera,car,range,narrow) {
  camera.updateMatrixWorld();
  car.updateWorldMatrix(true,false);
  chassisToView.multiplyMatrices(camera.matrixWorldInverse,car.matrixWorld);
  let left=Infinity, right=-Infinity, bottom=Infinity, top=-Infinity;
  for (const [x,y,z] of silhouette) {
    for (let s=-1;s<=1;s+=2) {
      edge.set(x*s,y,z).applyMatrix4(chassisToView);
      const scale = -range/edge.z;
      left = Math.min(left,edge.x*scale);
      right = Math.max(right,edge.x*scale);
      bottom = Math.min(bottom,edge.y*scale);
      top = Math.max(top,edge.y*scale);
    }
  }
  const aspect = innerWidth / innerHeight;
  const width = narrow ? Math.max(5.65,(right-left)/.89,(top-bottom)*aspect/.34)
    : Math.max(7.05,aspect*3.45,(right-left)/.625,(top-bottom)*aspect/.545);
  const cx = (narrow ? .5 : .644) - (right+left)*.5/width;
  const cy = (narrow ? .554 : .474) + (top+bottom)*.5*aspect/width;
  camera.fov = THREE.MathUtils.radToDeg(2*Math.atan(width/(2*aspect*range)));
  camera.setViewOffset(innerWidth,innerHeight,(.5-cx)*innerWidth,(.5-cy)*innerHeight,innerWidth,innerHeight);
  return camera.fov;
}

export function gridCamera(camera, car, angle, orbit = null) {
  const narrow = innerWidth < 760 && innerHeight > innerWidth;
  const [az, el] = portraits[angle % portraits.length];
  const yaw = THREE.MathUtils.degToRad(az + (orbit?.yaw || 0));
  const pitch = THREE.MathUtils.degToRad(THREE.MathUtils.clamp(el + (orbit?.pitch || 0),3.6,66));
  const range = orbitRadius(8.85,yaw,pitch), r = range * Math.cos(pitch);
  target.set(0,.31,Math.cos(yaw)*.19).applyQuaternion(car.quaternion).add(car.position);
  camera.position.set(r*Math.sin(yaw), range*Math.sin(pitch), r*Math.cos(yaw))
    .applyQuaternion(car.quaternion).add(target);
  camera.lookAt(target);
  return frameShowroom(camera,car,range,narrow);
}

// Horizontal field of view uses the 36 mm frame width. On phones the
// sensor turns with the display to keep a whole car inside the short axis.
export function photoCamera(camera, car, photo) {
  const yaw = THREE.MathUtils.degToRad(43 + photo.orbit.yaw);
  const pitch = THREE.MathUtils.degToRad(THREE.MathUtils.clamp(10.5+photo.orbit.pitch,2.6,82));
  const range = orbitRadius(7.3,yaw,pitch), r = range*Math.cos(pitch);
  target.set(0,.40,photo.target).applyQuaternion(car.quaternion).add(car.position);
  camera.position.set(r*Math.sin(yaw),range*Math.sin(pitch),r*Math.cos(yaw))
    .applyQuaternion(car.quaternion).add(target);
  camera.lookAt(target);
  const sensor = Math.max(innerHeight < 500 ? 19 : 16,36/camera.aspect)*7.3/range;
  photo.focusDistance = range;
  return THREE.MathUtils.radToDeg(2*Math.atan(sensor/(2*photo.focal)));
}

// Place tripods by distance and heading change with varied FOM Broadcast TV Director
// archetypes: Pitwall Straight Tunnel (1.15 m low 13-38° start/finish lens), Kerbside
// Ground-Hog (low 0.45 m apex cam), Long-Lens Telephoto (compressed 13.5-24° braking
// zone view), Elevated Tracking Crane, and Spring-Damped Aerial Helicopter on long sweepers.
// Every shot owns a contiguous interval along the course so seeking or reversing picks
// the exact same camera station as continuous forward playback.
const ARCHETYPE_CAM_TAGS = {
  pitwall: "Pit wall",
  kerbside: "Kerb camera",
  telephoto: "Long lens",
  crane: "Crane",
  helicopter: "Helicopter",
  tcam: "Roof camera",
  rearwing: "Rear wing",
};

function resolveOfficialTurnNumber(anchor, first, end, S, turns) {
  if (!Array.isArray(turns) || !turns.length || S <= 0) return 0;
  const mid = Math.floor((first + end - 1) * 0.5);
  const wrapDist = (a, b) => {
    const d = Math.abs(a - b) % S;
    return d > S * 0.5 ? S - d : d;
  };
  const inSpan = (st, lo, hi) => {
    if (hi >= lo) {
      if (hi < S) return st >= lo && st <= hi;
      const tail = hi - S;
      return st >= lo || (tail > 0 && st <= tail);
    }
    return st >= lo || st <= hi;
  };
  const apexOf = (t) => (
    Number.isFinite(t.peakIdx) ? t.peakIdx
      : Number.isFinite(t.apex) ? t.apex
        : Math.round(((t.start ?? 0) + (t.end ?? 0)) * 0.5)
  );
  const numOf = (t, i) => (Number.isInteger(t.number) && t.number > 0 ? t.number : i + 1);

  let bestNum = 0;
  let bestDist = Infinity;
  for (let i = 0; i < turns.length; i++) {
    const t = turns[i];
    if (!t || !Number.isFinite(t.start) || !Number.isFinite(t.end)) continue;
    if (inSpan(anchor, t.start, t.end) || inSpan(mid, t.start, t.end)) {
      const d = wrapDist(anchor, apexOf(t));
      if (d < bestDist) {
        bestDist = d;
        bestNum = numOf(t, i);
      }
    }
  }
  if (bestNum > 0) return bestNum;

  for (let i = 0; i < turns.length; i++) {
    const t = turns[i];
    if (!t) continue;
    const ap = apexOf(t);
    const d = Math.min(wrapDist(anchor, ap), wrapDist(mid, ap));
    if (d <= 10 && d < bestDist) {
      bestDist = d;
      bestNum = numOf(t, i);
    }
  }
  return bestNum;
}

// A town needs the helicopter above its roofs and every other camera in front of its fence, wallAt m past the road edge.
const SEEN_AT = 0.55; // height of the car a viewer has to see
const LENS_ROOM = 2;

/** Solids as upright boxes near a shot. Low things that belong to the road are no obstacle for a lens above them. */
function solidsNear(colliders, x0, x1, z0, z1) {
  const near = [];
  for (const c of colliders) {
    const h = c.half;
    if (!h) continue;
    const r = Math.hypot(h[0], h[2]), [x, y, z] = c.pos;
    if (x + r < x0 || x - r > x1 || z + r < z0 || z - r > z1) continue;
    near.push({ x, y, z, hx: h[0], hy: h[1], hz: h[2], co: Math.cos(c.yaw || 0), si: Math.sin(c.yaw || 0) });
  }
  return near;
}

/** The crowns of the trees near a shot, as boxes too: wide below, narrower at the top. trees = [{ x, y, z, H, R }] */
function crownsNear(trees, x0, x1, z0, z1) {
  const near = [];
  for (const t of trees) {
    if (!(t.H > 1.2) || t.x + t.R < x0 || t.x - t.R > x1 || t.z + t.R < z0 || t.z - t.R > z1) continue;
    for (const [lo, hi, wide] of [[0.14, 0.6, 0.85], [0.6, 0.97, 0.6]]) near.push({ x: t.x, y: t.y + t.H * (lo + hi) * 0.5, z: t.z, hx: t.R * wide, hy: t.H * (hi - lo) * 0.5, hz: t.R * wide, co: 1, si: 0 });
  }
  return near;
}

/** Does one of these boxes stand between a and b? */
function sightBlocked(boxes, ax, ay, az, bx, by, bz) {
  const ex = bx - ax, ey = by - ay, ez = bz - az;
  for (const b of boxes) {
    const dx = ax - b.x, dy = ay - b.y, dz = az - b.z;
    let t0 = 0, t1 = 1;
    for (let k = 0; k < 3 && t0 <= t1; k++) {
      const p = k === 0 ? dx * b.co - dz * b.si : k === 1 ? dy : dx * b.si + dz * b.co;
      const d = k === 0 ? ex * b.co - ez * b.si : k === 1 ? ey : ex * b.si + ez * b.co, h = k === 0 ? b.hx : k === 1 ? b.hy : b.hz;
      if (Math.abs(d) < 1e-9) { if (Math.abs(p) > h) t1 = -1; continue; }
      const u = (-h - p) / d, v = (h - p) / d;
      t0 = Math.max(t0, Math.min(u, v));
      t1 = Math.min(t1, Math.max(u, v));
    }
    if (t0 <= t1) return true;
  }
  return false;
}

/** Free space round a lens in metres; a rail or wall it looks over does not count. */
function lensRoom(boxes, x, y, z) {
  let room = Infinity;
  for (const b of boxes) {
    if (y > b.y + b.hy + 0.35 || y < b.y - b.hy - 0.35) continue;
    const dx = x - b.x, dz = z - b.z, u = Math.abs(dx * b.co - dz * b.si) - b.hx, w = Math.abs(dx * b.si + dz * b.co) - b.hz;
    room = Math.min(room, Math.hypot(Math.max(u, 0), Math.max(w, 0)));
  }
  return room;
}

const HELI_SIDE = 18.5; // m from the car to the helicopter beside it
/**
 * With `colliders` (the solids of the world) every lens looks for a place that sees the whole of its stretch; with
 * `trees` ([{ x, y, z, H, R }]) no crown hangs in front of it either. A shot tells in `hidden` which share it loses.
 */
export function broadcastPlan(track, guide = null, { heliHeight = 14.5, wallAt = Infinity, colliders = null, trees = null } = {}) {
  const { center, tangent, width, up, S } = track;
  const positions = center.map(p=>new THREE.Vector3(...p));
  const shots = [], stations = new Uint16Array(S);
  const side = new THREE.Vector3(), normal = new THREE.Vector3(), ray = new THREE.Vector3();
  const guideTurns = Array.isArray(guide?.turns) && guide.turns.length ? guide.turns : null;
  let cornerCount = 0;
  for (let first = 0; first < S;) {
    let end = first, length = 0, bend = 0, signed = 0;
    do {
      const j = (end+1) % S, t = tangent[end], next = tangent[j];
      const change = t[0]*next[2]-t[2]*next[0];
      signed += change;
      bend += Math.abs(change);
      length += positions[end].distanceTo(positions[j]);
      end++;
    } while (end < S && (length < 34 || (length < 84 && bend < .78)));
    if (S-end < 7) end = S;
    const shot = shots.length;
    // Pick FOM broadcast camera archetype from corner geometry & visual variety.
    // Prefer low trackside telephoto on the main/front straight (shot 1+) and fast straights
    // for dramatic 200mm lens compression with foreground barrier/kerb depth & distant floodlights.
    let archetype;
    if (shot === 0 && bend < 0.48) {
      archetype = "pitwall";
    } else if (shot === 1 && bend < 0.48) {
      archetype = "telephoto";
    } else if (bend < 0.42 && length >= 56) {
      if (shot >= 5 && shot % 7 === 0 && bend >= 0.12) {
        archetype = "helicopter";
      } else if (shot >= 4 && shot % 5 === 4 && bend >= 0.10) {
        archetype = "crane";
      } else {
        archetype = "telephoto";
      }
    } else if (bend >= 0.44 && (shot % 3 === 0 || (bend >= 0.72 && shot % 3 !== 2))) {
      archetype = "kerbside";
    } else if (shot % 3 === 1 || bend >= 0.26) {
      archetype = "telephoto";
    } else if (bend < 0.36 && shot >= 4 && shot % 4 === 2) {
      archetype = "crane";
    } else {
      archetype = shot % 2 === 0 ? "kerbside" : "telephoto";
    }
    const fraction = archetype === "telephoto"
      ? 0.86
      : archetype === "pitwall"
        ? 0.78
        : archetype === "kerbside"
          ? 0.62
          : archetype === "helicopter"
            ? 0.50
            : 0.46;
    const anchor = Math.min(end-1,Math.floor(first+(end-first)*fraction));
    const lane = Math.abs(signed) < .06 ? (shot%2 ? -1 : 1) : Math.sign(signed);
    normal.fromArray(up[anchor]);
    side.fromArray(tangent[anchor]).cross(normal).normalize();
    const standoff = archetype === "helicopter"
      ? width[anchor] / 2 + 18.5
      : archetype === "telephoto"
        ? width[anchor] / 2 + 2.2
        : archetype === "crane"
          ? width[anchor] / 2 + 2.15
          : archetype === "pitwall"
            ? width[anchor] / 2 + 1.45
            : width[anchor] / 2 + 1.18;
    const beside = archetype === "helicopter" ? standoff : Math.min(standoff, width[anchor] / 2 + wallAt - 0.4);
    const pos = positions[anchor].clone().addScaledVector(side, lane * beside);
    const height = archetype === "kerbside"
      ? 0.45
      : archetype === "pitwall"
        ? 1.15
        : archetype === "helicopter"
          ? heliHeight
          : archetype === "telephoto"
            ? (shot % 2 ? 1.45 : 1.85)
            : (bend < 0.22 ? 8.2 : 6.4);
    pos.addScaledVector(normal, height);
    // Raise the lens when a crest would hide the far end of the shot.
    const overCrest = (pos, anchor) => {
      for (const edge of [first,end-1]) {
        const span = Math.abs(edge-anchor);
        for (let j=1; j<span; ++j) {
          const i = anchor + Math.sign(edge-anchor)*j, u = j/span;
          ray.lerpVectors(pos,positions[edge],u);
          const clearance = ray.y + .48*u - positions[i].y;
          if (clearance < .26) pos.y += (.26-clearance)/(1-u);
        }
      }
    };
    overCrest(pos, anchor);
    let shotLane = lane, shotHeli = heliHeight, shotSide = HELI_SIDE, at = anchor, lost = 0;
    if (colliders) ({ lane: shotLane, heli: shotHeli, at } = findView());
    function findView() {
      let x0 = pos.x, x1 = pos.x, z0 = pos.z, z1 = pos.z;
      for (let i = first; i < end; i++) { const p = positions[i]; x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); z0 = Math.min(z0, p.z); z1 = Math.max(z1, p.z); }
      const boxes = solidsNear(colliders, x0 - 32, x1 + 32, z0 - 32, z1 + 32);
      if (trees) boxes.push(...crownsNear(trees, x0 - 32, x1 + 32, z0 - 32, z1 + 32));
      if (archetype === "helicopter") { // flies along beside the car, see filmPass
        side.fromArray(tangent[anchor]).cross(normal.fromArray(track.up[anchor])).normalize();
        const best = { hidden: Infinity, lane, up: heliHeight, wide: HELI_SIDE };
        // Higher first, then closer to the road: over a wood it has to look down between the crowns
        search: for (const [wide, more] of [[HELI_SIDE, 0], [HELI_SIDE, 5], [14, 2], [HELI_SIDE, 10], [10, 4], [7, 7], [4, 10]]) for (const s of [lane, -lane]) {
          let hidden = 0;
          for (let i = first; i < end; i++) {
            const p = positions[i], t = tangent[i], x = p.x + side.x * s * wide + t[0] * 6, y = p.y + heliHeight + more, z = p.z + side.z * s * wide + t[2] * 6;
            for (const on of [0, 9, -7]) if (sightBlocked(boxes, x, y, z, p.x + t[0] * on, p.y + t[1] * on + SEEN_AT, p.z + t[2] * on)) hidden++;
          }
          if (hidden < best.hidden) Object.assign(best, { hidden, lane: s, up: heliHeight + more, wide });
          if (!hidden) break search;
        }
        lost = best.hidden / (3 * (end - first)); shotSide = best.wide;
        pos.addScaledVector(side, best.lane * (width[anchor] / 2 + best.wide) - lane * beside); pos.y += best.up - heliHeight;
        return { lane: best.lane, heli: best.up, at: anchor };
      }
      const judge = (q) => {
        let hidden = 0;
        for (let i = first; i < end; i++) if (sightBlocked(boxes, q.x, q.y, q.z, positions[i].x, positions[i].y + SEEN_AT, positions[i].z)) hidden++;
        return hidden * 10 + Math.max(0, LENS_ROOM - lensRoom(boxes, q.x, q.y, q.z));
      };
      const step = Math.max(0.5, length / Math.max(1, end - first)), best = { pos: pos.clone(), score: judge(pos), lane, at: anchor };
      lost = Math.floor(best.score / 10) / (end - first);
      if (best.score === 0) return { lane, heli: heliHeight, at: anchor };
      const q = new THREE.Vector3(), way = [0];
      for (let m = 3; m <= 45; m += 3) way.push(m, -m);
      search: for (const s of [lane, -lane]) for (const lift of [0, 1.2, 2.4, 4, 6]) for (const m of way) {
        const i = anchor + Math.round(m / step);
        if (i < first || i >= end) continue;
        normal.fromArray(up[i]);
        side.fromArray(tangent[i]).cross(normal).normalize();
        q.copy(positions[i]).addScaledVector(side, s * (beside + (width[i] - width[anchor]) / 2)).addScaledVector(normal, height + lift);
        overCrest(q, i);
        const score = judge(q) + lift * 0.01;
        if (score < best.score - 1e-6) { best.pos.copy(q); best.score = score; best.lane = s; best.at = i; }
        if (score <= lift * 0.01) break search;
      }
      pos.copy(best.pos); lost = Math.floor(best.score / 10) / (end - first);
      return { lane: best.lane, heli: heliHeight, at: best.at };
    }
    normal.fromArray(up[at]);
    side.fromArray(tangent[at]).cross(normal).normalize();
    const tArr = tangent[at];
    const tLen = Math.hypot(tArr[0], tArr[1], tArr[2]) || 1;
    const cornerIdx = guideTurns
      ? (shot === 0 ? 0 : resolveOfficialTurnNumber(anchor, first, end, S, guideTurns))
      : ((shot > 0 && bend >= 0.35) ? ++cornerCount : 0);
    const cornerTag = shot === 0
      ? "Start and finish"
      : (cornerIdx > 0 ? turnTitle(guideTurns, cornerIdx - 1) : (bend < 0.35 ? "Straight" : ""));
    // Deterministic TV Broadcast Director onboard insert metadata (never alters trackside shot pos!)
    let onboardInsert = null;
    if (shot > 0 && bend >= 0.62 && (shot % 4 === 1 || bend >= 0.95)) {
      onboardInsert = "tcam";
    } else if (
      shot > 1 &&
      ((bend < 0.34 && length >= 56 && shot % 4 === 3) ||
        (archetype === "telephoto" && bend >= 0.42 && shot % 5 === 2))
    ) {
      onboardInsert = "rearwing";
    }
    const camTag = ARCHETYPE_CAM_TAGS[archetype] || "Trackside";
    const label = cornerTag ? `${camTag} · ${cornerTag}` : camTag;
    stations.fill(shot,first,end);
    shots.push({
      pos,
      first,
      end,
      archetype,
      lane: shotLane,
      anchor: at,
      side: [side.x * shotLane, side.y * shotLane, side.z * shotLane],
      tangent: [tArr[0] / tLen, tArr[1] / tLen, tArr[2] / tLen],
      bend,
      signedBend: signed,
      length,
      cornerIdx,
      cornerTag,
      camTag,
      label,
      onboardInsert,
      heliHeight: shotHeli,
      heliSide: shotSide,
      hidden: lost,
    });
    first = end;
  }
  return {shots, stations};
}

const direction = new THREE.Vector3(), forward = new THREE.Vector3();
const _tvIdealTarget = new THREE.Vector3();
const _tvSmoothedTarget = new THREE.Vector3();
const _tvAim = new THREE.Vector3();
const _tvLastCarPos = new THREE.Vector3();
const _tvCamPos = new THREE.Vector3();
const _tvRivalPos = new THREE.Vector3(), _tvRivalBase = new THREE.Vector3();
const _tvHeliPos = new THREE.Vector3();
const _tvHeliVel = new THREE.Vector3();
const _tvHeliIdeal = new THREE.Vector3();
const _tvHeliSide = new THREE.Vector3();
let _tvActiveShot = null;
let _tvPendingShot = null;
let _tvPendingSec = 0;
let _tvShotSec = 0;
let _tvLastCallMs = -Infinity;
let _tvHasTarget = false;
let _tvHeliInit = false;
let _tvLastPanYaw = 0;
let _tvHasPanYaw = false;
let _tvHeliDutch = 0;
let _tvPrevCosine = 0;
let _tvHasCosine = false;
let _tvWakeAge = Infinity;
let _tvWakeSign = 1;
let _tvWakeAmp = 1.0;
let _tvWakeDur = 0.18;
let _tvBrakeZoom = 0;
let _tvLastInsertMode = "trackside";
const _tvInsertOut = { mode: "trackside", camTag: "Trackside", cornerTag: "", label: "Trackside", didSwitch: false };
const _tvOnboardPos = new THREE.Vector3();
const _tvOnboardLook = new THREE.Vector3();
const _tvOnboardUp = new THREE.Vector3();

// Zero-allocation Event-Scored FOM Broadcast Auto-Director scratch buffers (up to 16 cars)
const _TV_MAX_CARS = 16;
const _tvFocusS = new Float64Array(_TV_MAX_CARS);
const _tvFocusPosX = new Float64Array(_TV_MAX_CARS);
const _tvFocusPosZ = new Float64Array(_TV_MAX_CARS);
const _tvFocusHasPos = new Uint8Array(_TV_MAX_CARS);
const _tvFocusInPit = new Uint8Array(_TV_MAX_CARS);
const _tvMoving = new Uint8Array(_TV_MAX_CARS);
const _tvFocusScore = new Float64Array(_TV_MAX_CARS);
const _tvFocusReason = new Array(_TV_MAX_CARS).fill("player");
let _tvFocusLastStation = null;
let _tvStoppedSec = 0;
const _tvFocusOut = {
  focusIdx: -1,
  holdTimerSec: 0,
  score: 0,
  bestIdx: -1,
  bestScore: 0,
  reason: "player",
  didSwitch: false,
};

/**
 * Populate physically coupled FOM Broadcast lens optical metadata on `camera.userData`
 * (zero allocations):
 *   - `tvArchetype`: `"telephoto" | "kerbside" | "pitwall" | "crane" | "helicopter" | "onboard"`
 *   - `tvDofAperture`: focal-length-scaled aperture for `postprocess.js` bokeh DoF
 *   - `tvChroma`: telephoto/kerbside lateral chromatic dispersion scalar
 */
function applyTvOpticalMeta(camera, archetype, fov) {
  if (!camera || !camera.userData) return;
  const effFov = Number.isFinite(fov) ? fov : (Number.isFinite(camera.fov) ? camera.fov : 35);
  const arch = archetype || "telephoto";
  camera.userData.tvArchetype = arch;
  if (arch === "telephoto") {
    camera.userData.tvDofAperture = Math.min(6.5, 80 / Math.max(10, effFov)); // a long lens parts the car from the trees, a wide one hardly
    camera.userData.tvChroma = 0.55;
  } else if (arch === "kerbside") {
    camera.userData.tvDofAperture = Math.min(4.5, 80 / Math.max(10, effFov));
    camera.userData.tvChroma = 0.35;
  } else if (arch === "pitwall") {
    camera.userData.tvDofAperture = 1.4;
    camera.userData.tvChroma = 0.0;
  } else if (arch === "crane") {
    camera.userData.tvDofAperture = 0.7;
    camera.userData.tvChroma = 0.0;
  } else if (arch === "helicopter") {
    camera.userData.tvDofAperture = 0.4;
    camera.userData.tvChroma = 0.0;
  } else {
    camera.userData.tvDofAperture = 0.0;
    camera.userData.tvChroma = 0.0;
  }
}

const LENS_RANGE = { telephoto: [7, 48], pitwall: [7, 48], kerbside: [8, 64], crane: [8, 48], helicopter: [12, 44] }; // degrees, upright
const LENS_SHARE = { helicopter: 0.85, crane: 0.92 };

/** Reset Broadcast TV Camera Director inertia & cut hysteresis (e.g. on replay seek or camera switch). */
export function resetBroadcastDirector() {
  _tvActiveShot = null;
  _tvPendingShot = null;
  _tvPendingSec = 0;
  _tvShotSec = 0;
  _tvLastCallMs = -Infinity;
  _tvHasTarget = false;
  _tvHeliInit = false;
  _tvHeliVel.set(0, 0, 0);
  _tvLastPanYaw = 0;
  _tvHasPanYaw = false;
  _tvHeliDutch = 0;
  _tvPrevCosine = 0;
  _tvHasCosine = false;
  _tvWakeAge = Infinity;
  _tvWakeSign = 1;
  _tvWakeAmp = 1.0;
  _tvWakeDur = 0.18;
  _tvBrakeZoom = 0;
  _tvLastInsertMode = "trackside";
  _tvFocusLastStation = null;
  _tvStoppedSec = 0;
}

// A fixed pair of microphones stays with the tripod until the picture
// cuts, even after the car crosses the next station. Mobile cameras pan
// with the view. The focused driver can be far from the player's station.
export function tvMicDirection(out, cameraRight, feed, track) {
  const shot = feed?.tvShot;
  if (!shot?.pos || shot.archetype === "helicopter") return out.copy(cameraRight);
  const centre = track.center[shot.anchor] ?? track.center[feed.tvStation];
  if (!centre) return out.copy(cameraRight);
  const x = centre[0] - shot.pos.x, z = centre[2] - shot.pos.z, distance = Math.hypot(x, z);
  return distance > .1 ? out.set(-z / distance, 0, x / distance) : out.copy(cameraRight);
}

/** A driver may still be worth following after a spin. A car removed
 * by recovery, a vacant online seat or an empty recording slot isn't. */
export function tvVisible(snap) {
  return !!snap && !snap.out && snap.wreck !== 3 && snap.mesh !== null && snap.mesh?.visible !== false;
}

/**
 * Event-Scored FOM Broadcast Auto-Director (zero per-frame allocations).
 * Scores wheel-to-wheel battles (`|Δs| < 18 m`), active Box #27 pit service,
 * and high-G lockups / spins / off-track incidents across player (`focusIdx = -1`)
 * and rivals (`focusIdx = 0..rivalSnaps.length - 1`).
 * Give a normal shot six seconds and change on a station boundary. A stop
 * gets a brief hold, a missing subject gets none. A manual pin takes priority.
 *
 * @returns {{ focusIdx: number, holdTimerSec: number, score: number, bestIdx: number, bestScore: number, reason: string, didSwitch: boolean }}
 */
export function selectBroadcastFocusCar(
  playerSnap,
  rivalSnaps = null,
  currentFocusIdx = -1,
  holdTimerSec = 0,
  dtSec = 0,
  opts = null,
) {
  const nRivals = Array.isArray(rivalSnaps) ? Math.min(_TV_MAX_CARS - 1, rivalSnaps.length) : 0;
  const dt = Number.isFinite(dtSec) && dtSec > 0 ? Math.min(0.25, dtSec) : 0;
  const prevHold = Number.isFinite(holdTimerSec) && holdTimerSec > 0 ? holdTimerSec : 0;
  const nextHold = prevHold + dt;
  const curSnap = currentFocusIdx === -1 ? playerSnap : rivalSnaps?.[currentFocusIdx];
  const curValid = currentFocusIdx < nRivals && tvVisible(curSnap);
  const curIdx = curValid ? currentFocusIdx : -1;

  // A manual pin also allows watching a stopped car.
  const manualIdx = opts && Number.isInteger(opts.manualFocusIdx) ? opts.manualFocusIdx : null;
  if (manualIdx !== null && manualIdx < nRivals && tvVisible(manualIdx === -1 ? playerSnap : rivalSnaps?.[manualIdx])) {
    _tvStoppedSec = 0;
    const didSwitch = manualIdx !== currentFocusIdx;
    _tvFocusOut.focusIdx = manualIdx;
    _tvFocusOut.holdTimerSec = didSwitch ? 0 : nextHold;
    _tvFocusOut.score = 100;
    _tvFocusOut.bestIdx = manualIdx;
    _tvFocusOut.bestScore = 100;
    _tvFocusOut.reason = "manual";
    _tvFocusOut.didSwitch = didSwitch;
    return _tvFocusOut;
  }

  const totalCars = 1 + nRivals;
  const trackLen = (opts && Number.isFinite(opts.trackLength) && opts.trackLength > 0)
    ? opts.trackLength
    : (playerSnap && Number.isFinite(playerSnap.trackLength) && playerSnap.trackLength > 0 ? playerSnap.trackLength : 0);

  let action = false;
  // Pass 1: Extract longitudinal distance `s`, world XZ fallback, pit state & solo incident/pit/lockup score
  for (let slot = 0; slot < totalCars; slot++) {
    const snap = slot === 0 ? playerSnap : rivalSnaps[slot - 1];
    _tvFocusS[slot] = NaN;
    _tvFocusHasPos[slot] = 0;
    _tvMoving[slot] = 0;
    _tvFocusInPit[slot] = 1;
    _tvFocusScore[slot] = -Infinity;
    _tvFocusReason[slot] = slot === 0 ? "player" : "battle";
    if (!tvVisible(snap)) continue;
    _tvFocusInPit[slot] = 0;

    if (Number.isFinite(snap.s)) {
      _tvFocusS[slot] = snap.s;
    } else if (Number.isFinite(snap.lapProgress) && trackLen > 0) {
      _tvFocusS[slot] = snap.lapProgress * trackLen;
    }
    const p = snap.pos ?? snap.position;
    if (p) {
      const px = typeof p.x === "number" ? p.x : p[0];
      const pz = typeof p.z === "number" ? p.z : p[2];
      if (Number.isFinite(px) && Number.isFinite(pz)) {
        _tvFocusPosX[slot] = px;
        _tvFocusPosZ[slot] = pz;
        _tvFocusHasPos[slot] = 1;
      }
    }

    let score = slot === 0 ? 12.0 : 0.0;
    let reason = slot === 0 ? "player" : "battle";
    let peakEvent = 0;

    // Active Box #27 pit service & pit-lane stops
    const pitState = snap.pitState ?? snap.pitPhase ?? "";
    const isServicing = pitState === "servicing" || pitState === "pitting" || Boolean(snap.isServicing);
    const isInPitLane = isServicing || pitState === "in_box" || pitState === "in_pit_lane"
      || pitState === "entering" || pitState === "exiting" || pitState === "released" || Boolean(snap.inPit);
    if (isInPitLane) _tvFocusInPit[slot] = 1;
    if (isServicing) {
      const pitPts = slot === 0 ? 92.0 : 68.0;
      score += pitPts;
      if (pitPts > peakEvent) { peakEvent = pitPts; reason = "pit_service"; }
    } else if (isInPitLane) {
      const lanePts = slot === 0 ? 48.0 : 28.0;
      score += lanePts;
      if (lanePts > peakEvent) { peakEvent = lanePts; reason = "pit_service"; }
    }

    // Spins / crashes / off-track incidents
    const spd = Number.isFinite(snap.speed) ? Math.abs(snap.speed) : (Number.isFinite(snap.v) ? Math.abs(snap.v) : 0);
    const atRest = spd < 1 && (Number.isFinite(snap.speed) || Number.isFinite(snap.v) || snap.retired);
    if (atRest || snap.finished) _tvFocusInPit[slot] = 1;
    if ((!atRest || isServicing) && !snap.finished) {
      _tvMoving[slot] = 1;
      action = true;
    }
    const spinning = !atRest && ((Number.isFinite(snap.spinTimer) && snap.spinTimer > 0.05)
      || (Number.isFinite(snap.spinVelYaw) && Math.abs(snap.spinVelYaw) > 0.85)
      || (Number.isFinite(snap.slipYaw) && Math.abs(snap.slipYaw) > 0.38)
      || Boolean(snap.spinning)
      || Boolean(snap.incident));
    if (spinning) {
      score += 88.0;
      if (88.0 > peakEvent) { peakEvent = 88.0; reason = "incident"; }
    } else if (snap.offTrack && spd > 12.0) {
      score += 52.0;
      if (52.0 > peakEvent) { peakEvent = 52.0; reason = "incident"; }
    }

    // High-G braking lockups & extreme cornering load
    const lockAmt = Math.max(
      Number.isFinite(snap.lockupIntensity) ? snap.lockupIntensity : 0,
      Number.isFinite(snap.lockup) ? snap.lockup : 0,
      (Number.isFinite(snap.lockupTimer) && snap.lockupTimer > 0) ? Math.min(1, snap.lockupTimer / 0.45) : 0,
      snap.locked ? 0.85 : 0,
    );
    const absLonG = Number.isFinite(snap.lonG) ? Math.abs(snap.lonG) : 0;
    const absLatG = Number.isFinite(snap.latG) ? Math.abs(snap.latG) : 0;
    const brk = Number.isFinite(snap.brake) ? snap.brake : 0;
    let lockPts = 0;
    if (lockAmt > 0.25) {
      lockPts = 44.0 + 22.0 * Math.min(1, lockAmt);
    } else if ((absLonG > 2.4 && brk > 0.6) || absLatG > 2.6) {
      lockPts = 36.0 + 10.0 * Math.min(1, Math.max(absLonG - 2.4, absLatG - 2.6));
    }
    if (lockPts > 0) {
      score += lockPts;
      if (lockPts > peakEvent) { peakEvent = lockPts; reason = "lockup"; }
    }

    _tvFocusScore[slot] = score;
    _tvFocusReason[slot] = reason;
  }

  // Pass 2: Pairwise wheel-to-wheel battle scoring (|Δs| < 18 m)
  for (let a = 0; a < totalCars; a++) {
    if (_tvFocusInPit[a]) continue;
    const sa = _tvFocusS[a];
    const hasSa = Number.isFinite(sa);
    const snapA = a === 0 ? playerSnap : rivalSnaps[a - 1];
    if (!snapA) continue;
    let battleTotal = 0;
    for (let b = 0; b < totalCars; b++) {
      if (a === b || _tvFocusInPit[b]) continue;
      let dist = Infinity;
      const sb = _tvFocusS[b];
      if (hasSa && Number.isFinite(sb)) {
        dist = Math.abs(sa - sb);
        if (trackLen > 0) {
          dist = dist % trackLen;
          if (dist > trackLen * 0.5) dist = trackLen - dist;
        }
      } else if (_tvFocusHasPos[a] && _tvFocusHasPos[b]) {
        dist = Math.hypot(_tvFocusPosX[a] - _tvFocusPosX[b], _tvFocusPosZ[a] - _tvFocusPosZ[b]);
      }
      if (dist < 18.0) {
        const prox = 1.0 - dist / 18.0;
        let pts = 34.0 + 38.0 * prox;
        const posA = snapA.racePos ?? snapA.positionIdx;
        if (Number.isFinite(posA) && posA <= 3) pts += 14.0;
        if (a === 0 || b === 0) pts += 10.0;
        battleTotal += pts;
      }
    }
    if (battleTotal > 0) {
      const prevScore = _tvFocusScore[a];
      _tvFocusScore[a] = prevScore + battleTotal;
      if (battleTotal > prevScore - (a === 0 ? 12.0 : 0.0)) {
        _tvFocusReason[a] = "battle";
      }
    }
  }

  // The grid can be completely still. Once it moves, ignore parked cars,
  // even if a stuck input or stale lockup flag gives them the highest score.
  let bestSlot = 0;
  let bestScore = -Infinity;
  for (let slot = 0; slot < totalCars; slot++) {
    if (action && !_tvMoving[slot]) continue;
    if (_tvFocusScore[slot] > bestScore) {
      bestScore = _tvFocusScore[slot];
      bestSlot = slot;
    }
  }
  const bestIdx = bestSlot - 1;
  const curSlot = curIdx + 1;
  const curScore = _tvFocusScore[curSlot];

  // Clean station-boundary gating & 6.0 s minimum hold hysteresis
  const minHold = (opts && Number.isFinite(opts.minHoldSec)) ? opts.minHoldSec : 6.0;
  const scoreMargin = (opts && Number.isFinite(opts.scoreMargin)) ? opts.scoreMargin : 14.0;
  const curStation = curSnap && Number.isFinite(curSnap.station) ? curSnap.station : null;
  let onBoundary = true;
  if (opts != null && typeof opts.atStationBoundary === "boolean") {
    onBoundary = opts.atStationBoundary;
  } else if (curStation !== null) {
    onBoundary = _tvFocusLastStation === null || curStation !== _tvFocusLastStation;
  }
  if (curStation !== null) _tvFocusLastStation = curStation;

  let chosenIdx = curIdx;
  let didSwitch = false;
  const stopped = action && !_tvMoving[curSlot];
  _tvStoppedSec = stopped ? _tvStoppedSec + dt : 0;
  if (!curValid || (stopped && (_tvStoppedSec >= 1.25 || opts?.seek))) {
    chosenIdx = bestIdx;
    didSwitch = chosenIdx !== currentFocusIdx;
  } else if (action && !stopped && bestIdx !== curIdx && bestScore >= curScore + scoreMargin && nextHold >= minHold) {
    const urgentCut = bestScore >= 85.0 && nextHold >= minHold;
    if (onBoundary || urgentCut) {
      chosenIdx = bestIdx;
      didSwitch = true;
    }
  }

  if (didSwitch) _tvStoppedSec = 0;
  const chosenSlot = chosenIdx + 1;
  _tvFocusOut.focusIdx = chosenIdx;
  _tvFocusOut.holdTimerSec = didSwitch ? 0 : nextHold;
  _tvFocusOut.score = _tvFocusScore[chosenSlot];
  _tvFocusOut.bestIdx = bestIdx;
  _tvFocusOut.bestScore = bestScore;
  _tvFocusOut.reason = _tvFocusReason[chosenSlot];
  _tvFocusOut.didSwitch = didSwitch;
  return _tvFocusOut;
}

/**
 * Deterministic TV Broadcast Director insert resolver (zero allocations).
 * Returns `{ mode, camTag, cornerTag, label, didSwitch }` where `mode` is
 * `"trackside"`, `"tcam"` (tight technical apexes), or `"rearwing"` (heavy braking / straights).
 */
export function selectBroadcastInsert(shot, telemetry = null, opts = null) {
  const allowOnboard = opts ? opts.allowOnboard !== false : true;
  const cornerTag = shot?.cornerTag || "";
  let mode = "trackside";
  if (allowOnboard && shot) {
    if (shot.onboardInsert === "tcam" || shot.onboardInsert === "rearwing") {
      mode = shot.onboardInsert;
    } else if (
      opts?.dynamicBrakingInsert &&
      shot.archetype === "telephoto" &&
      telemetry &&
      Number(telemetry.brake) > 0.68 &&
      Math.abs(Number(telemetry.speed) || 0) > 38
    ) {
      mode = "rearwing";
    }
  }
  const camTag = mode === "trackside"
    ? (shot?.camTag || ARCHETYPE_CAM_TAGS[shot?.archetype] || "Trackside")
    : (ARCHETYPE_CAM_TAGS[mode] || mode.toUpperCase());
  const didSwitch = mode !== _tvLastInsertMode;
  _tvLastInsertMode = mode;
  _tvInsertOut.mode = mode;
  _tvInsertOut.camTag = camTag;
  _tvInsertOut.cornerTag = cornerTag;
  _tvInsertOut.label = cornerTag ? `${camTag} · ${cornerTag}` : camTag;
  _tvInsertOut.didSwitch = didSwitch;
  return _tvInsertOut;
}

/**
 * Position camera cleanly for TV Broadcast Director onboard inserts (`"tcam"` or `"rearwing"`).
 * Zero per-frame allocations; sets `camera.userData.tvArchetype`, `tvCamTag`, `tvCornerTag`, `tvLabel`
 * and returns vertical FOV (degrees).
 */
export function applyBroadcastOnboardCamera(camera, car, mode = "tcam", telemetry = null, opts = null) {
  const spd = (telemetry && Number.isFinite(telemetry.speed)) ? Math.abs(telemetry.speed) : 0;
  const steer = (telemetry && Number.isFinite(telemetry.steer)) ? THREE.MathUtils.clamp(telemetry.steer, -1, 1) : 0;
  const spdNorm = THREE.MathUtils.clamp(spd / 85, 0, 1);
  const reverse = Boolean(opts?.reverse);

  if (mode === "rearwing") {
    if (reverse) {
      // Rear-facing TV wing-endplate camera looking aft over rear wing at chasing rivals
      _tvOnboardPos.set(0.0, 0.90, HUB_R - 0.20);
      _tvOnboardLook.set(0.0, 0.52, -14.0);
    } else {
      // Classic TV rear-wing / engine-cover shoulder shot looking forward over halo & cockpit into braking zone
      _tvOnboardPos.set(0.24, 0.94, HUB_R - 0.30);
      _tvOnboardLook.set(steer * 0.45, 0.64, 16.0);
    }
  } else {
    // Classic TV T-Cam roll-hoop pod onboard shot for tight technical apexes
    _tvOnboardPos.set(0.0, 1.04, -0.32);
    _tvOnboardLook.set(steer * 0.95, 0.56, 18.0);
  }

  _tvOnboardPos.applyQuaternion(car.quaternion).add(car.position);
  _tvOnboardLook.applyQuaternion(car.quaternion).add(car.position);
  _tvOnboardUp.set(0, 1, 0).applyQuaternion(car.quaternion).normalize();

  camera.position.copy(_tvOnboardPos);
  camera.up.copy(_tvOnboardUp);
  camera.lookAt(_tvOnboardLook);

  const outFov = mode === "rearwing"
    ? (56.0 + 7.5 * spdNorm)
    : (63.0 + 8.0 * spdNorm);

  if (camera.userData) {
    const camTag = ARCHETYPE_CAM_TAGS[mode] || "On board";
    const cornerTag = opts?.cornerTag || opts?.shot?.cornerTag || "";
    camera.userData.tvDidCut = Boolean(opts?.didCut);
    camera.userData.tvSubject = null;
    camera.userData.tvMinFov = 0;
    camera.userData.tvOnboardMode = mode;
    camera.userData.tvCamTag = camTag;
    camera.userData.tvCornerTag = cornerTag;
    camera.userData.tvLabel = cornerTag ? `${camTag} · ${cornerTag}` : camTag;
    applyTvOpticalMeta(camera, "onboard", outFov);
  }

  return outFov;
}

/**
 * Position & zoom the FOM broadcast TV camera for `shot`.
 * Returns vertical FOV (degrees) for full backward compatibility, and sets
 * `camera.userData.tvDidCut` (`true`/`false`) + `camera.userData.tvArchetype`
 * so `app.js` can snap FOV crisply on station cuts.
 * Optional 5th arg `rival` (Vector3, `[x,y,z]`, `{ pos }`, or array of rivals)
 * activates wheel-to-wheel midpoint framing when battling within 18 m.
 * Optional 6th arg `telemetry` (`{ speed, brake, lonG }`) drives braking-zone
 * telephoto crash-zoom and kerbside whip-pass tripod wake rattle.
 */
export function filmPass(camera, car, shot, dtSec = null, rival = null, telemetry = null) {
  const dynamic = typeof dtSec === "number" && Number.isFinite(dtSec) && dtSec > 0;
  const nowMs = typeof performance !== "undefined" ? performance.now() : 0;
  const elapsedMs = _tvLastCallMs > -Infinity ? Math.max(0, nowMs - _tvLastCallMs) : 16.67;
  const dt = dynamic ? Math.min(0.1, dtSec) : 0;
  _tvLastCallMs = nowMs;

  // Detect instant camera switch / replay jump (>35 m jump or >450 ms gap since last TV frame),
  // or stateless 3-arg calls (dtSec === null, e.g. deterministic coverage checks).
  const jumped = !dynamic || !_tvHasTarget || elapsedMs > 450 || camera.userData?.tvSubject !== car ||
    _tvLastCarPos.distanceToSquared(car.position) > 35 * 35;
  _tvShotSec += dt;

  let didCut = false;
  if (jumped || !_tvActiveShot) {
    _tvActiveShot = shot;
    _tvPendingShot = null;
    _tvPendingSec = 0;
    _tvShotSec = 0;
    didCut = true;
  } else if (shot !== _tvActiveShot) {
    // Hysteresis in seconds. At a low picture rate three frames can
    // take the car well past a sightline that was clear at the cut.
    const curDistSq = _tvActiveShot.pos.distanceToSquared(car.position);
    if (_tvPendingShot !== shot) { _tvPendingShot = shot; _tvPendingSec = 0; }
    _tvPendingSec += dt;
    if (curDistSq > 96 * 96 || (_tvPendingSec >= 0.04 && (_tvShotSec >= 0.55 || _tvPendingSec >= 0.14))) {
      _tvActiveShot = shot;
      _tvPendingShot = null;
      _tvPendingSec = 0;
      _tvShotSec = 0;
      didCut = true;
    }
  } else {
    _tvPendingShot = null;
    _tvPendingSec = 0;
  }

  if (didCut) {
    _tvHeliInit = false;
    _tvHeliVel.set(0, 0, 0);
    _tvHasPanYaw = false;
    _tvHeliDutch = 0;
    _tvHasCosine = false;
    _tvWakeAge = Infinity;
    _tvWakeAmp = 1.0;
    _tvWakeDur = 0.18;
    _tvBrakeZoom = 0;
  }

  const activeShot = _tvActiveShot || shot;
  const archetype = activeShot.archetype || "telephoto";
  forward.set(0, 0, 1).applyQuaternion(car.quaternion);

  if (dynamic && archetype === "helicopter") {
    // Smooth spring-damped aerial tracking camera flying alongside at 14.5 m alt (22 m over a town), 18.5 m lateral, 6.0 m ahead
    if (activeShot.side) {
      _tvHeliSide.set(activeShot.side[0], 0, activeShot.side[2]);
      const sLen = _tvHeliSide.length();
      if (sLen > 1e-4) _tvHeliSide.multiplyScalar(1 / sLen);
      else _tvHeliSide.set(-forward.z, 0, forward.x).normalize();
    } else {
      _tvHeliSide.set(-forward.z, 0, forward.x).normalize();
    }
    _tvHeliIdeal.copy(car.position)
      .addScaledVector(_tvHeliSide, activeShot.heliSide ?? HELI_SIDE)
      .addScaledVector(forward, 6.0);
    _tvHeliIdeal.y = car.position.y + (activeShot.heliHeight || 14.5);
    if (!_tvHeliInit || didCut) {
      _tvHeliPos.copy(_tvHeliIdeal);
      _tvHeliVel.set(0, 0, 0);
      _tvHeliInit = true;
    } else {
      // Follow the driver's translation directly. Spring only the offset
      // (heading and height), so high speeds don't drag the aircraft back
      // behind the trees that the route planner kept out of the shot.
      _tvHeliPos.add(direction.subVectors(car.position, _tvLastCarPos));
      const kSpring = 14.4;
      const kDamp = 7.0;
      _tvHeliVel.x += ((_tvHeliIdeal.x - _tvHeliPos.x) * kSpring - _tvHeliVel.x * kDamp) * dt;
      _tvHeliVel.y += ((_tvHeliIdeal.y - _tvHeliPos.y) * kSpring - _tvHeliVel.y * kDamp) * dt;
      _tvHeliVel.z += ((_tvHeliIdeal.z - _tvHeliPos.z) * kSpring - _tvHeliVel.z * kDamp) * dt;
      _tvHeliPos.x += _tvHeliVel.x * dt;
      _tvHeliPos.y += _tvHeliVel.y * dt;
      _tvHeliPos.z += _tvHeliVel.z * dt;
    }
    _tvCamPos.copy(_tvHeliPos);
  } else {
    _tvCamPos.copy(activeShot.pos);
    // A narrow portrait frame needs a higher fixed lens to see both wings
    // when the outside wheels pass right beside the kerb camera.
    if (dynamic && camera.aspect < 1) _tvCamPos.y += 4.8 * (1 - THREE.MathUtils.smoothstep(camera.aspect, .4, 1));
    // Subtle FOM elevated tracking crane dolly drift along track tangent during dynamic playback
    if (dynamic && archetype === "crane" && activeShot.tangent) {
      const t = activeShot.tangent;
      const along = (car.position.x - activeShot.pos.x) * t[0]
        + (car.position.y - activeShot.pos.y) * t[1]
        + (car.position.z - activeShot.pos.z) * t[2];
      const dolly = THREE.MathUtils.clamp(along * 0.09, -2.2, 2.2);
      _tvCamPos.x += t[0] * dolly;
      _tvCamPos.y += t[1] * dolly;
      _tvCamPos.z += t[2] * dolly;
    }
  }
  camera.position.copy(_tvCamPos);
  if (camera.userData) {
    const camTag = activeShot.camTag || ARCHETYPE_CAM_TAGS[archetype] || "Trackside";
    const cornerTag = activeShot.cornerTag || "";
    camera.userData.tvDidCut = didCut;
    camera.userData.tvShot = activeShot;
    camera.userData.tvArchetype = archetype;
    camera.userData.tvCamTag = camTag;
    camera.userData.tvCornerTag = cornerTag;
    camera.userData.tvLabel = cornerTag ? `${camTag} · ${cornerTag}` : camTag;
  }

  direction.subVectors(_tvCamPos, car.position);
  const distance = Math.max(.01, direction.length());
  const cosine = direction.dot(forward) / distance;
  const side = Math.sqrt(Math.max(0, 1 - cosine * cosine));
  // Lead the car smoothly into open space, tailored by camera archetype
  const approachBias = Math.max(0, cosine);
  const leadScale = archetype === "kerbside"
    ? 0.85
    : (archetype === "telephoto" || archetype === "pitwall")
      ? 1.0
      : archetype === "helicopter"
        ? 1.35
        : 1.18;
  _tvIdealTarget.copy(car.position).addScaledVector(forward, (1.05 + 0.42 * approachBias) * side * leadScale);
  _tvIdealTarget.y += archetype === "kerbside" ? 0.42 : 0.48;

  // Optional wheel-to-wheel rival midpoint framing when battling within 18 m (zero allocs!)
  let battleExtraHeight = 0, beside = 0, rivalRotation = car.quaternion;
  if (camera.userData) { camera.userData.tvSubject = dynamic ? car : null; camera.userData.tvRivalNear = null; } // for the motion blur
  if (dynamic && rival) {
    let bestD2 = 18 * 18;
    let found = false;
    const checkRival = (r) => {
      if (!r) return;
      const p = r.pos ?? r.position ?? r;
      const rx = typeof p.x === "number" ? p.x : p[0];
      const ry = typeof p.y === "number" ? p.y : p[1];
      const rz = typeof p.z === "number" ? p.z : p[2];
      if (!Number.isFinite(rx) || !Number.isFinite(ry) || !Number.isFinite(rz)) return;
      const dx = rx - car.position.x, dy = ry - car.position.y, dz = rz - car.position.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > 0.25 && d2 < bestD2) {
        bestD2 = d2;
        _tvRivalPos.set(rx, ry + 0.45, rz);
        _tvRivalBase.set(rx, ry, rz);
        const rotation = r.quaternion ?? r.mesh?.quaternion;
        rivalRotation = rotation?.isQuaternion ? rotation : car.quaternion;
        found = true;
      }
    };
    if (Array.isArray(rival)) {
      if (typeof rival[0] === "number") checkRival(rival);
      else for (let i = 0; i < rival.length; i++) checkRival(rival[i]);
    } else {
      checkRival(rival);
    }
    if (found) {
      const rivalDist = Math.sqrt(bestD2);
      const battleW = (1.0 - THREE.MathUtils.smoothstep(rivalDist, 5.0, 18.0)) * 0.42;
      // Ease into a two-car shot before they draw level. At racing
      // distance keep the usual room in front of the lead driver.
      beside = 1 - THREE.MathUtils.smoothstep(rivalDist, 4.6, 8);
      _tvIdealTarget.lerp(_tvRivalPos, battleW + .07 * beside);
      battleExtraHeight = rivalDist * 0.34 * battleW;
      if (camera.userData) camera.userData.tvRivalNear = _tvRivalPos;
    }
  }

  // Smooth camera-operator fluid-head pan inertia (snaps cleanly on fresh cut or stateless call)
  if (!dynamic || didCut || !_tvHasTarget) {
    _tvSmoothedTarget.copy(_tvIdealTarget);
    _tvHasTarget = dynamic;
  } else {
    const closeWhip = 1.0 - THREE.MathUtils.smoothstep(distance, 8.0, 42.0);
    const panRate = (archetype === "kerbside" ? 11.2 : archetype === "helicopter" ? 6.8 : archetype === "crane" ? 7.6 : 9.0) + 11.5 * closeWhip;
    const blend = 1.0 - Math.exp(-panRate * dt);
    // The operator pans along with the car. With a long lens a target that only follows would leave the car outside the picture.
    _tvSmoothedTarget.add(direction.subVectors(car.position, _tvLastCarPos));
    _tvSmoothedTarget.lerp(_tvIdealTarget, blend);
  }
  // A second car may leave the frame on a close pass. The chosen one
  // must not. Bring the aim back over its centre as it fills the picture.
  _tvAim.copy(_tvSmoothedTarget);
  if (dynamic) {
    const room = THREE.MathUtils.smoothstep(distance, 4, camera.aspect < 1 ? 14 : 10);
    _tvAim.x = THREE.MathUtils.lerp(car.position.x, _tvAim.x, room);
    _tvAim.z = THREE.MathUtils.lerp(car.position.z, _tvAim.z, room);
    _tvAim.y = THREE.MathUtils.lerp(car.position.y + .29, _tvAim.y, room);
  }
  _tvLastCarPos.copy(car.position);
  camera.up.set(0, 1, 0);
  camera.lookAt(_tvAim);

  const telSpeed = (telemetry && Number.isFinite(telemetry.speed)) ? Math.abs(telemetry.speed) : 0;
  const telBrake = (telemetry && Number.isFinite(telemetry.brake)) ? THREE.MathUtils.clamp(telemetry.brake, 0, 1) : 0;

  if (dynamic) {
    // Aerial helicopter subtle Dutch roll driven by pan yaw rate (clamp +-0.048 rad)
    if (archetype === "helicopter") {
      const panYaw = Math.atan2(_tvAim.x - _tvCamPos.x, _tvAim.z - _tvCamPos.z);
      if (_tvHasPanYaw && dt > 1e-4) {
        let dYaw = panYaw - _tvLastPanYaw;
        if (dYaw > Math.PI) dYaw -= Math.PI * 2;
        else if (dYaw < -Math.PI) dYaw += Math.PI * 2;
        const targetDutch = THREE.MathUtils.clamp((dYaw / dt) * 0.045, -0.048, 0.048);
        _tvHeliDutch += (targetDutch - _tvHeliDutch) * (1.0 - Math.exp(-6.5 * dt));
      } else {
        _tvHeliDutch = 0;
      }
      _tvLastPanYaw = panYaw;
      _tvHasPanYaw = true;
      if (Math.abs(_tvHeliDutch) > 1e-5) camera.rotateZ(_tvHeliDutch);
    }

    // Closest-approach whip-pass damped aerodynamic tripod wake-rattle on BOTH kerbside & pitwall (> 160 km/h)
    if (archetype === "kerbside" || archetype === "pitwall") {
      const crossedZero = _tvHasCosine && ((_tvPrevCosine > 0 && cosine <= 0) || (_tvPrevCosine < 0 && cosine >= 0));
      if (archetype === "kerbside") {
        if (crossedZero && distance < 7.8 && telSpeed > 32.0) {
          _tvWakeAge = 0;
          _tvWakeSign = activeShot.lane || 1;
          _tvWakeDur = 0.18;
          _tvWakeAmp = THREE.MathUtils.clamp((telSpeed - 32.0) / 38.0, 0.75, 1.30);
        }
      } else if (crossedZero && distance < 10.5 && telSpeed > 44.44) {
        // Pitwall straight flyby aerodynamic wake-rattle (> 160 km/h = 44.44 m/s)
        _tvWakeAge = 0;
        _tvWakeSign = activeShot.lane || 1;
        _tvWakeDur = 0.21;
        const speedBoost = THREE.MathUtils.clamp((telSpeed - 44.44) / 36.0, 0.45, 1.25);
        const distFalloff = 1.0 - THREE.MathUtils.smoothstep(distance, 4.5, 10.5) * 0.45;
        _tvWakeAmp = 0.85 * speedBoost * distFalloff;
      }
      if (_tvWakeAge < _tvWakeDur) {
        _tvWakeAge += dt;
        const tau = _tvWakeDur * 0.305;
        const env = Math.exp(-_tvWakeAge / tau)
          * (1.0 - THREE.MathUtils.smoothstep(_tvWakeAge, _tvWakeDur * 0.66, _tvWakeDur))
          * _tvWakeAmp;
        camera.rotateX(Math.cos(_tvWakeAge * 61.0) * 0.0068 * env);
        camera.rotateZ(Math.sin(_tvWakeAge * 78.0) * 0.008 * env * _tvWakeSign);
      }
    }
    _tvPrevCosine = cosine;
    _tvHasCosine = true;
  }

  // The lens frames the car: a fifth to a third of the picture's width, whatever the distance
  const passRush = 1.0 - THREE.MathUtils.smoothstep(distance, 5.5, 22.0);
  const aspect = camera.aspect || 16 / 9;
  const share = Math.min(aspect < 1 ? 0.56 : 0.68, (0.25 + 0.06 * side + 0.05 * passRush) * Math.max(1, 1.45 / aspect) * Math.min(1, 2.0 / aspect)) * (LENS_SHARE[archetype] ?? 1);
  let shotHeight = (5.4 * side + 2.0 * Math.abs(cosine)) / (share * aspect);
  const [fovLo, fovHi] = LENS_RANGE[archetype] ?? LENS_RANGE.kerbside;
  if (dynamic) {
    // On the brakes the picture closes in
    const crash = (archetype === "telephoto" || archetype === "pitwall") && telBrake > 0.35
      ? 0.2 * THREE.MathUtils.smoothstep(telBrake, 0.35, 0.95) * THREE.MathUtils.smoothstep(distance, 16.0, 48.0) : 0;
    _tvBrakeZoom += (crash - _tvBrakeZoom) * (1.0 - Math.exp(-(crash > _tvBrakeZoom ? 9.5 : 4.2) * dt));
    shotHeight = shotHeight * (1 - _tvBrakeZoom) + battleExtraHeight;
  }
  // A long lens can lag a fast approach until the car almost fills the
  // frame. Start widening 100 ms early, capped at 30% of the range.
  // Keep the original framing on a cut and on other camera mounts.
  const approach = dynamic && !didCut && archetype === "telephoto" ? Math.max(0, cosine) * telSpeed : 0;
  const lensDistance = Math.max(distance * .7, distance - approach * .1);
  const idealFov = THREE.MathUtils.clamp(THREE.MathUtils.radToDeg(2 * Math.atan(0.5 * shotHeight / lensDistance)), fovLo, aspect < 1 ? 125 : fovHi);
  const minFov = dynamic ? frameCar(camera, car.position, car.quaternion, aspect) : 0;
  let outFov = Math.max(minFov, idealFov);
  let pairFov = 0;
  if (beside > 0) {
    // In portrait a midpoint alone can still lose an outside wing.
    // Open the lens only as far as needed for the second car. Fade
    // out this extra room as the trailing car drops back out of shot.
    // Open a moment early on the approach to a short trackside shot.
    // This gives the zoom time to keep up with both cars on a fly-by.
    const closing = Math.min(.14, Math.max(0, cosine) * telSpeed * .045 / distance);
    const wanted = Math.min(125, frameCar(camera, _tvRivalBase, rivalRotation, aspect, .89) * (1 + closing));
    pairFov = THREE.MathUtils.lerp(minFov, Math.max(minFov, wanted), beside);
    outFov = Math.max(outFov, pairFov);
  }
  if (camera.userData) {
    camera.userData.tvMinFov = minFov;
    camera.userData.tvPairFov = pairFov;
    camera.userData.tvPairRate = 3.5 + 3 * (1 - THREE.MathUtils.smoothstep(distance, 8, 42));
  }
  applyTvOpticalMeta(camera, archetype, outFov);
  return outFov;
}

// A long lens can lag a close pass by several car lengths. Project the
// body limits into the current lens and leave 8% at each edge. Zooming in
// can still ease, but widening must keep up even on a narrow phone.
const _eyeRotation = new THREE.Quaternion(), _bodyCorner = new THREE.Vector3();
function frameCar(camera, centre, rotation, aspect, margin = .84) {
  _eyeRotation.copy(camera.quaternion).invert();
  let slope = 0;
  for (let i = 0; i < 8; i++) {
    const p = _bodyCorner.set(i & 1 ? 1.05 : -1.05, i & 2 ? 0.91 : -0.32, i & 4 ? 2.38 : -2.1)
      .applyQuaternion(rotation).add(centre).sub(camera.position).applyQuaternion(_eyeRotation);
    slope = Math.max(slope, Math.max(Math.abs(p.x) / aspect, Math.abs(p.y)) / Math.max(.1, -p.z));
  }
  return Math.min(125, THREE.MathUtils.radToDeg(2 * Math.atan(slope / margin)));
}

export function tvLens(camera, target, previous, dt, cut) {
  if (cut) return target;
  // The focused car always fits. Limit the extra zoom-out on a
  // sudden change of nearest rival, then ease back at the usual rate.
  const pair = Math.min(camera.userData.tvPairFov || 0, previous * (1 + (camera.userData.tvPairRate || 0) * dt));
  const aim = camera.userData.tvPairFov === target ? pair : target;
  const eased = previous + (aim - previous) * (1 - Math.exp(-5.8 * dt));
  return Math.max(camera.userData.tvMinFov || 0, pair, eased);
}

let _sharedContactTex = null;
let _sharedContactGeo = null;
function getContactPatchAssets() {
  if (!_sharedContactTex) {
    const c = document.createElement("canvas");
    c.width = 256; c.height = 512;
    const ctx = c.getContext("2d");
    function shadow(x, z, w, h, a, mid = 0.54) {
      ctx.save();
      // The sheet rotates -90° about X. Its +Z (nose) maps to the
      // bottom of the canvas after CanvasTexture flips the V coordinate.
      ctx.translate(128 + x * 80, 256 + z * 96);
      ctx.scale(w * 80, h * 96);
      const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
      grad.addColorStop(0, `rgba(0,0,0,${a})`);
      grad.addColorStop(mid, `rgba(0,0,0,${a * 0.78})`);
      grad.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = grad;
      ctx.fillRect(-1, -1, 2, 2);
      ctx.restore();
    }
    // Ambient penumbra under wide carbon floor & sidepod undercut
    shadow(0, -0.18, 1.14, 2.26, 0.58, 0.44);
    // Tight core Venturi floor & monocoque keel occlusion
    shadow(0, -0.12, 0.80, 1.86, 0.78, 0.60);
    // Swept front wing & endplate drop shadow, as far ahead as the wing itself
    shadow(0, HUB_F + 0.92, 1.04, 0.30, 0.62, 0.48);
    // Rear diffuser exit occlusion
    shadow(0, HUB_R - 0.22, 0.78, 0.48, 0.62, 0.50);
    // Tight dark 4-tire ground contact footprints
    for (const x of [-HUB_X, HUB_X]) {
      for (const z of [HUB_R, HUB_F]) {
        shadow(x, z, 0.27, 0.36, 0.92, 0.52);
        shadow(x, z, 0.17, 0.21, 0.98, 0.64);
      }
    }
    _sharedContactTex = new THREE.CanvasTexture(c);
    _sharedContactTex.anisotropy = 4;
  }
  if (!_sharedContactGeo) {
    _sharedContactGeo = new THREE.PlaneGeometry(3.2, 512 / 96).rotateX(-Math.PI / 2);
  }
  return { tex: _sharedContactTex, geo: _sharedContactGeo };
}

// The large parts of the car as plain boxes over the road: |x| from and to, y from and to, z from and to
const CAR_BOXES = [
  [HUB_X - 0.15, HUB_X + 0.15, 0, 0.66, HUB_F - 0.2, HUB_F + 0.2], [HUB_X - 0.15, HUB_X + 0.15, 0.14, 0.52, HUB_F - 0.32, HUB_F + 0.32],
  [HUB_X - 0.18, HUB_X + 0.15, 0, 0.66, HUB_R - 0.2, HUB_R + 0.2], [HUB_X - 0.18, HUB_X + 0.15, 0.14, 0.52, HUB_R - 0.32, HUB_R + 0.32],
  [0, 0.76, 0.07, 0.15, HUB_R - 0.1, 0.95], [0, 0.82, 0.12, 0.6, -0.75, 0.8], // floor, sidepods
  [0, 0.38, 0.1, 0.8, HUB_R, 1.0], [0, 0.18, 0.16, 0.5, 1.0, HUB_F + 1.24], // tub and engine cover, nose
  [0, 0.9, 0.14, 0.24, HUB_F + 0.62, HUB_F + 1.2], [0, 0.57, 0.78, 0.94, HUB_R - 0.7, HUB_R - 0.25], // wings
];
export const SKY_SHEET = [3.84, 7.2]; // metres, across and along
let _skyShadeTex = null;
/** Share of the sky that the car hides from each place on the road round it, counted once along 80 ways up into the sky. */
export function carSkyShade() {
  if (_skyShadeTex) return _skyShadeTex;
  const W = 40, H = 72, RAYS = 80, data = new Uint8Array(W * H), up = [];
  for (let k = 0; k < RAYS; k++) { // more of them near the zenith: from there the road takes most of its light
    const r = Math.sqrt((k + 0.5) / RAYS), a = k * 2.399963;
    up.push([r * Math.cos(a) || 1e-6, Math.sqrt(1 - r * r), r * Math.sin(a) || 1e-6]);
  }
  const hits = (x, z, ray, box) => {
    const a = (box[0] - x) / ray[0], b = (box[1] - x) / ray[0], c = (box[4] - z) / ray[2], d = (box[5] - z) / ray[2];
    return Math.max(Math.min(a, b), Math.min(c, d), box[2] / ray[1]) < Math.min(Math.max(a, b), Math.max(c, d), box[3] / ray[1]);
  };
  const boxes = CAR_BOXES.flatMap(([a, b, ...yz]) => a > 0 ? [[a, b, ...yz], [-b, -a, ...yz]] : [[-b, b, ...yz]]);
  for (let j = 0; j < H; j++) for (let i = 0; i < W / 2; i++) {
    const x = ((i + 0.5) / W - 0.5) * SKY_SHEET[0], z = ((j + 0.5) / H - 0.5) * SKY_SHEET[1];
    let hidden = 0;
    for (let k = 0; k < RAYS; k++) for (let n = 0; n < boxes.length; n++) if (hits(x, z, up[k], boxes[n])) { hidden++; break; }
    // Nothing left at the rim of the sheet, or it shows as a plate
    const rim = Math.min(1, (SKY_SHEET[0] / 2 - Math.abs(x)) / 0.5) * Math.min(1, (SKY_SHEET[1] / 2 - Math.abs(z)) / 0.6);
    data[j * W + i] = data[j * W + W - 1 - i] = Math.round(255 * hidden / RAYS * rim);
  }
  _skyShadeTex = new THREE.DataTexture(data, W, H, THREE.RedFormat);
  _skyShadeTex.minFilter = _skyShadeTex.magFilter = THREE.LinearFilter;
  _skyShadeTex.unpackAlignment = 1;
  _skyShadeTex.needsUpdate = true;
  return _skyShadeTex;
}

/** How many lamps throw the car's outline: the masts beside it, or the nearest few of a row (lampsNear). */
const LAMP_SHADOWS = 5;
const each = (fn) => Array.from({ length: LAMP_SHADOWS }, (_, k) => `${fn}(uLampShadow[${k}])`).join(" + ");
let _carHighTex = null;
/** How high the car stands over each place of the sheet, from above: 255 = CAR_HIGH metres. For the shadows the lamps throw. */
const CAR_HIGH = 0.95;
function carHigh() {
  if (_carHighTex) return _carHighTex;
  const W = 64, H = 120, data = new Uint8Array(W * H);
  const boxes = CAR_BOXES.flatMap(([a, b, ...yz]) => a > 0 ? [[a, b, ...yz], [-b, -a, ...yz]] : [[-b, b, ...yz]]);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const x = ((i + 0.5) / W - 0.5) * SKY_SHEET[0], z = ((j + 0.5) / H - 0.5) * SKY_SHEET[1];
    let top = 0;
    for (const b of boxes) if (x >= b[0] && x <= b[1] && z >= b[4] && z <= b[5]) top = Math.max(top, b[3]);
    data[j * W + i] = Math.round(255 * Math.min(1, top / CAR_HIGH));
  }
  _carHighTex = new THREE.DataTexture(data, W, H, THREE.RedFormat);
  // read coarser the further a shadow runs: its edge grows soft with the way, and no part falls between two looks
  _carHighTex.generateMipmaps = true;
  _carHighTex.minFilter = THREE.LinearMipmapLinearFilter;
  _carHighTex.magFilter = THREE.LinearFilter;
  _carHighTex.unpackAlignment = 1;
  _carHighTex.needsUpdate = true;
  return _carHighTex;
}

/**
 * Reusable sculpted multi-lobe contact shadow factory (shared texture/geometry, zero per-frame allocs).
 * Works for both the hero car (4-wheel array) and pooled AI rivals (pose object `{ pos, yaw, quat, lift, visible }`).
 * Excluded from PaintProbe (layer 0 only) and planar wet road reflections; smoothly attenuates with
 * wet puddle mirror brightness (`1.0 - wetness * 0.55`) and airborne lift.
 * At night the same sheet grows and also takes the soft shadows that the car throws away from the nearest floodlights.
 * Under a closed sky it grows too, and the road loses the light of that part of the sky which the car hides from it.
 * ground(x, z, station): height of the road as it is drawn; stationAt(x, z): the place along the circuit, for the player's car.
 */
export function createContactPatch(scene, ground = null, stationAt = null) {
  const { tex, geo } = getContactPatchAssets();
  const patchWetUniform = { value: 0 }, skyShade = { value: 0 }, lampShadows = { value: Array.from({ length: LAMP_SHADOWS }, () => new THREE.Vector4()) }, wide = { value: new THREE.Vector2(1, 1) }, sharp = { value: 0 };
  const mat = new THREE.MeshBasicMaterial({
    map: tex,
    transparent: true,
    opacity: 1.0,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -3,
  });
  mat.customProgramCacheKey = () => "apex_contact_patch_lamps_v7";
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uPatchWet = patchWetUniform;
    shader.uniforms.uPatchSky = skyShade;
    shader.uniforms.uSkyShade = { value: carSkyShade() };
    shader.uniforms.uLampShadow = lampShadows;
    shader.uniforms.uPatchWide = wide;
    shader.uniforms.uPatchSharp = sharp;
    shader.uniforms.uCarHigh = { value: carHigh() };
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nuniform vec2 uPatchWide;\nvarying vec2 vPatchXZ;")
      .replace("#include <uv_vertex>", "#include <uv_vertex>\nvMapUv = (uv - 0.5) * uPatchWide + 0.5;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\ntransformed.xz *= uPatchWide;\nvPatchXZ = transformed.xz;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>
uniform float uPatchWet;
uniform float uPatchSky;
uniform sampler2D uSkyShade;
uniform vec4 uLampShadow[${LAMP_SHADOWS}];
uniform vec2 uPatchWide;
uniform float uPatchSharp;
uniform sampler2D uCarHigh;
varying vec2 vPatchXZ;`)
      .replace("#include <map_pars_fragment>", `#include <map_pars_fragment>
// The car stands between this place and a lamp: its outline from above, looked up a little nearer to the lamp for each height
float lampShade(vec4 s) {
  vec2 step1 = vec2(s.x, -s.y) / vec2(3.2, ${(512 / 96).toFixed(4)});
  float open = (1.0 - 0.6 * textureLod(map, vMapUv - step1 * 0.12, 2.6).a) * (1.0 - 0.6 * textureLod(map, vMapUv - step1 * 0.30, 3.0).a) * (1.0 - 0.6 * textureLod(map, vMapUv - step1 * 0.48, 3.2).a) * (1.0 - 0.55 * textureLod(map, vMapUv - step1 * 0.66, 3.4).a);
  return s.w * (1.0 - open);
}
// The same with the edge a lamp draws: whatever of the car reaches up into the way from this place to the lamp.
// Each look takes in the ground up to the next one and a height up to the next one, so the eight of them leave one
// shadow and not eight outlines, and its edge is the softer the further it lies from what throws it
float lampCast(vec4 s) {
  if (s.w < 0.004) return 0.0;
  float dark = 0.0, wide = 1.3 * s.z + log2(max(length(s.xy) * ${(CAR_HIGH / 8 / (SKY_SHEET[0] / 64)).toFixed(3)}, 1.0)) + 0.6;
  for (int i = 0; i < 8; i++) {
    float high = (float(i) + 0.5) * ${(CAR_HIGH / 8).toFixed(5)};
    float top = textureLod(uCarHigh, (vPatchXZ - s.xy * high) / vec2(${SKY_SHEET[0].toFixed(2)}, ${SKY_SHEET[1].toFixed(2)}) + 0.5, min(wide + 1.6 * high, 3.6)).r * ${CAR_HIGH.toFixed(2)};
    dark = max(dark, smoothstep(max(high - ${(CAR_HIGH / 8).toFixed(3)} - 0.22 * high, 0.03), high + 0.02, top));

  }
  return s.w * dark;
}`)
      .replace(
        "#include <map_fragment>",
        `#include <map_fragment>
        // Smoothly feather shadow beneath rear diffuser & trailing wake when wet (> 0.2)
        // so wet mirror reflections & rear taillight bounce stay clean without a sharp dark cutout.
        float pWet = smoothstep(0.20, 0.95, uPatchWet);
        if (pWet > 0.001) {
          float pRear = 1.0 - smoothstep(-2.45, -1.05, vPatchXZ.y);
          float pSide = smoothstep(0.62, 1.46, abs(vPatchXZ.x));
          diffuseColor.a *= (1.0 - pWet * clamp(0.30 * pRear + 0.18 * pSide * pRear, 0.0, 0.48));
        }
        // What the car hides of a sky that shines from everywhere. A fifth comes back from the road beside it and from below the car
        float pHid = textureLod(uSkyShade, vPatchXZ / vec2(${SKY_SHEET[0].toFixed(2)}, ${SKY_SHEET[1].toFixed(2)}) + 0.5, 0.0).r;
        if (uPatchSky > 0.001) diffuseColor.a = 1.0 - (1.0 - mix(1.0, uPatchWide.y > 1.6 ? 0.95 : 0.6, uPatchSky) * diffuseColor.a) * (1.0 - 0.82 * opacity * uPatchSky * pHid) * (1.0 - (uPatchWide.y > 1.6 ? 0.55 : 0.0) * opacity * uPatchSky * smoothstep(0.62, 0.92, pHid)); // by night a hard dark line where the floor and the tyres nearly touch
        if (uPatchWide.x > 1.5) diffuseColor.a = 1.0 - (1.0 - diffuseColor.a) * (1.0 - opacity * (uPatchSharp > 0.5
          ? min(0.74, ${each("lampCast")})
          : min(0.62, ${each("lampShade")})));`,
      );
  };
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = "Contact shadow patch";
  mesh.renderOrder = 4;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.layers.set(0); // Strictly main camera only — never captured by PROBE_LAYER (29) or reflections
  mesh.userData.skipProbe = true;
  mesh.userData.skipShadowCast = true;
  mesh.userData.skipReflection = true;
  scene.add(mesh);

  const x = new THREE.Vector3(), y = new THREE.Vector3(), z = new THREE.Vector3(), basis = new THREE.Matrix4();
  const euler = new THREE.Euler(0, 0, 0, "YXZ"), lamps = Array.from({ length: LAMP_SHADOWS }, () => new THREE.Vector4()), turn = new THREE.Quaternion(), run = new THREE.Vector3();
  const lampsOn = () => {
    const at = mesh.position, night = (WORLD_ATMO?.uNightLampStrength?.value ?? 0) > 0.01 && mesh.visible;
    const sky = night ? 0 : (1 - (WORLD_ATMO?.uSunDisc?.value ?? 1)) * (1 - (WORLD_ATMO?.uNightDarken?.value ?? 0));
    // Lamps stand all round the track, as the sky does: whichever of them throws a shadow, below the car and at its tyres it is dark
    skyShade.value = night ? 0.9 * Math.min(1, WORLD_ATMO.uNightLampStrength.value) : sky;
    wide.value.set(night ? 2.1 : 1 + (SKY_SHEET[0] / 3.2 - 1) * sky, night ? 1.66 : 1 + (SKY_SHEET[1] * 96 / 512 - 1) * sky);
    if (!night) return;
    lampsNear(at.x, at.y, at.z, lamps);
    turn.copy(mesh.quaternion).conjugate();
    // On the high step each lamp draws the car's own outline. The lamp that the drawn shadows already fall away from
    // is left to them, where they reach: the others hold the light that those leave
    const cast = WORLD_ATMO.uLampCast?.value, where = WORLD_ATMO.uLampCastAt?.value;
    sharp.value = WORLD_ATMO.uLampSharp?.value ?? 0;
    const drawn = cast && cast.w > 0 ? cast.w * (1 - ROW_SOFT * (WORLD_ATMO.uLampRowShare?.value ?? 0)) * (1 - THREE.MathUtils.smoothstep(Math.max(Math.abs(at.x - where.x), Math.abs(at.z - where.z)) / where.w, 0.6, 0.9)) : 0;
    for (let k = 0; k < LAMP_SHADOWS; k++) {
      const far = Math.hypot(lamps[k].x, lamps[k].z) || 1, flat = Math.hypot(cast?.x ?? 0, cast?.z ?? 0) || 1;
      // Standing water mirrors more than it is lit, and a drawn shadow hardly shows on it: there this sheet holds all of them
      const same = drawn * (1 - 0.85 * patchWetUniform.value) * THREE.MathUtils.smoothstep(-(lamps[k].x * cast.x + lamps[k].z * cast.z) / (far * flat), 0.6, 0.95);

      run.set(lamps[k].x, 0, lamps[k].z).applyQuaternion(turn);
      lampShadows.value[k].set(run.x, run.z, lamps[k].y, (sharp.value ? 1 : 0.72) * lamps[k].w * (1 - same));
    }
  };

  const update = (wheelsOrPose, onGrid = false, wetness = null, lift = 0) => {
    const wet = (typeof wetness === "number" && Number.isFinite(wetness))
      ? Math.max(0, Math.min(1, wetness))
      : Math.max(0, Math.min(1, WORLD_ATMO?.uWetness?.value ?? 0));
    patchWetUniform.value = wet;
    const wetAtten = 1.0 - wet * 0.25; // no sky light reaches the road below the car, wet or dry

    // Subtle golden-hour sun-angle directional contact shadow shift (±0.05 m away from WORLD_ATMO.uSunDir):
    // more of it lay beside the tyres as a black stain, also where the car stands in the shade of a wood
    let sunOx = 0;
    let sunOz = 0;
    const sunDir = WORLD_ATMO?.uSunDir?.value;
    const sunDisc = WORLD_ATMO?.uSunDisc?.value ?? 0;
    if (sunDir && sunDisc > 0.02 && sunDir.y > 0.02) {
      const sunAmt = Math.min(1, sunDisc) * (1.0 - THREE.MathUtils.smoothstep(sunDir.y, 0.14, 0.78));
      const hLen = Math.hypot(sunDir.x, sunDir.z);
      if (hLen > 1e-4 && sunAmt > 0.001) {
        const shift = 0.05 * sunAmt * (1.0 - wet * 0.55);
        sunOx = -(sunDir.x / hLen) * shift;
        sunOz = -(sunDir.z / hLen) * shift;
      }
    }

    if (Array.isArray(wheelsOrPose)) {
      const [fl, fr, rl, rr] = wheelsOrPose;
      x.subVectors(fr.position, fl.position).normalize();
      z.subVectors(fl.position, rl.position).normalize();
      y.crossVectors(z, x).normalize();
      const airborne = Math.max(0, Number.isFinite(lift) ? lift : 0);
      const liftFade = Math.max(0, 1.0 - airborne / 1.15);
      const opacity = wetAtten * liftFade * liftFade;
      mesh.visible = y.y > .65 && opacity > 0.01;
      if (!mesh.visible) return;
      z.crossVectors(x, y).normalize();
      mesh.quaternion.setFromRotationMatrix(basis.makeBasis(x, y, z));
      mesh.position.copy(fl.position).add(fr.position).add(rl.position).add(rr.position)
        .multiplyScalar(.25).addScaledVector(y, (onGrid ? -.314 : -.308) - airborne);
      // The kernel rolls on a coarser road than the one drawn, and a loaded tyre gives way: the sheet would lie up to
      // 3 cm under the asphalt. It follows the drawn road at the wheels, but never bridges a step.
      if (ground && airborne === 0) {
        const station = stationAt?.(mesh.position.x, mesh.position.z);
        const up = w => {
          const below = w.position.y - .308 * y.y, road = ground(w.position.x, w.position.z, station) + .012 - below;
          return road > 0 && road < .08 ? road : 0;
        };
        const a = up(fl), b = up(fr), c = up(rl), d = up(rr);
        mesh.position.y += Math.max((a + b + c + d) / 4, Math.max(a, b, c, d) - .004);
      }
      if (sunOx !== 0 || sunOz !== 0) {
        // Project sun offset onto local road plane (x, z) so contact shadow hugs slopes/banking cleanly
        const localSunX = sunOx * x.x + sunOz * x.z;
        const localSunZ = sunOx * z.x + sunOz * z.z;
        mesh.position.addScaledVector(x, localSunX).addScaledVector(z, localSunZ);
      }
      mat.opacity = opacity;
      lampsOn();
    } else if (wheelsOrPose) {
      if (wheelsOrPose.visible === false) {
        mesh.visible = false;
        return;
      }
      const p = wheelsOrPose.pos;
      const airborne = Math.max(0, Number.isFinite(wheelsOrPose.lift) ? wheelsOrPose.lift : (Number.isFinite(lift) ? lift : 0));
      const liftFade = Math.max(0, 1.0 - airborne / 1.15);
      const opacity = wetAtten * liftFade * liftFade;
      mesh.visible = Boolean(p) && opacity > 0.01;
      if (!mesh.visible) return;
      const px = typeof p.x === "number" ? p.x : p[0];
      const py = typeof p.y === "number" ? p.y : p[1];
      const pz = typeof p.z === "number" ? p.z : p[2];
      mesh.position.set(px, py + .012, pz);
      if (wheelsOrPose.quat) {
        const q = wheelsOrPose.quat;
        if (q.isQuaternion) mesh.quaternion.copy(q);
        else mesh.quaternion.set(q[0], q[1], q[2], q[3]);
      } else {
        euler.set(0, wheelsOrPose.yaw || 0, 0);
        mesh.quaternion.setFromEuler(euler);
      }
      if (sunOx || sunOz) {
        // A horizontal displacement alone cuts into an uphill surface.
        y.set(0, 1, 0).applyQuaternion(mesh.quaternion);
        mesh.position.x += sunOx;
        mesh.position.z += sunOz;
        if (y.y > .5) mesh.position.y -= (sunOx * y.x + sunOz * y.z) / y.y;
      }
      mat.opacity = opacity;
      lampsOn();
    } else {
      mesh.visible = false;
    }
  };

  // Use the displayed chassis for placement, and the road under its axles
  // for inclination. Chassis pitch and roll include braking and acceleration.
  const rival = { pos: new THREE.Vector3(), quat: new THREE.Quaternion(), lift: 0, twist: 0 };
  if (ground) update.followRival = (car, wetness, station = car?.userData.rivalStation) => {
    if (!car?.visible) { mesh.visible = false; return; }
    const { x: px, y: py, z: pz } = car.position;
    z.set(0, 0, 1).applyQuaternion(car.quaternion);
    z.y = 0;
    if (z.lengthSq() < 1e-6) z.set(0, 0, 1);
    z.normalize();
    x.set(z.z, 0, -z.x);
    const dx = x.x * HUB_X, dz = x.z * HUB_X;
    const fx = px + z.x * HUB_F, fz = pz + z.z * HUB_F;
    const rx = px + z.x * HUB_R, rz = pz + z.z * HUB_R;
    const fr = ground(fx - dx, fz - dz, station), fl = ground(fx + dx, fz + dz, station);
    const rr = ground(rx - dx, rz - dz, station), rl = ground(rx + dx, rz + dz, station);
    const floor = .25 * (fr + fl + rr + rl);
    if (!Number.isFinite(floor)) { mesh.visible = false; return; }
    x.y = (fl + rl - fr - rr) / (4 * HUB_X);
    z.y = (fr + fl - rr - rl) / (2 * (HUB_F - HUB_R));
    y.crossVectors(z, x).normalize();
    z.normalize();
    x.crossVectors(y, z).normalize();
    rival.quat.setFromRotationMatrix(basis.makeBasis(x, y, z));
    rival.pos.set(px, floor, pz);
    rival.lift = Math.max(0, py + ROAD_Y - floor);
    // The wheels also need the height left over on each diagonal
    // after fitting the plane, for instance where a bank flattens out.
    rival.twist = (fr + rl - fl - rr) * .25;
    update(rival, false, wetness);
    return rival;
  };

  update.mesh = mesh;
  update.setVisible = (v) => { mesh.visible = Boolean(v); };
  update.dispose = () => {
    scene.remove(mesh);
    mat.dispose();
  };
  return update;
}

// High-resolution sculpted multi-lobe contact patch anchors the Venturi floor,
// four tires, front wing endplates and rear diffuser under all lighting conditions.
export function contactPatch(scene, ground, stationAt) {
  return createContactPatch(scene, ground, stationAt);
}
