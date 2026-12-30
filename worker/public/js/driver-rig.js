// Anatomical Human Upper-Limb Skeleton, SkinnedMesh Arms, Sculpted Gloves
// & Collision-Constrained 2-Bone Analytical IK Solver for the Apex AR-01.
//
// Anthropometry (50th-percentile athletic adult racing driver, 1.76 m seated at ~32 deg recline):
//   - Clavicle (Sternoclavicular -> Acromion/Glenohumeral): biacromial half-width ~0.178 m
//   - Humerus (Glenohumeral -> Olecranon Elbow): 0.316 m
//   - Forearm (Olecranon -> Radiocarpal Wrist): 0.270 m
//   - Humeral Internal/External Rotation: unfrozen axial shoulder roll naturally absorbs ~45-50%
//     of deep +/-140 deg steering lock, keeping radioulnar pronation/supination inside +/-75 deg.
//   - Radioulnar Pronation/Supination: distributed smoothly across 3 forearm bones
//     (0% at elbow -> 36% twist1 at 0.38 -> 86% twist2 at 0.78 -> 100% wrist at 1.00) with
//     bWrist weights restricted strictly to the final 3.5 cm wrist joint (f in [0.87, 1.00]).
//   - Hand & Fingers: second-skin sculpted glove with integrated metacarpal arch, slim 3-joint
//     opposable thumb clear of rotary thumbwheels, and raised articulated index shift-paddle finger.
//   - Clearance Envelope: every frame, the rigid 2-bone IK circle solver enforces zero-collision
//     clearance against the inner monocoque tub walls, BOTH 3D side switch consoles, reclined
//     thighs, AND 2-arm crossover daylight separation (>= 10.5 cm) across full +/-140 deg lock.
//
// Zero per-frame heap allocations!

import * as THREE from "../vendor/three.module.js";
import { thumbAt } from "./onboard-motion.js";

// Pre-allocated scratch math objects (strictly zero GC during live frames)
const _wristPos = new THREE.Vector3();
const _wristX = new THREE.Vector3();
const _wristY = new THREE.Vector3();
const _wristZ = new THREE.Vector3();
const _wristMat = new THREE.Matrix4();
const _shPos = new THREE.Vector3();
const _reach = new THREE.Vector3();
const _pole = new THREE.Vector3();
const _elbow = new THREE.Vector3();
const _pt = new THREE.Vector3();
const _localPt = new THREE.Vector3();
const _closest = new THREE.Vector3();
const _pushDir = new THREE.Vector3();
const _localPush = new THREE.Vector3();
const _rotMat = new THREE.Matrix3();
const _upDir = new THREE.Vector3();
const _refX = new THREE.Vector3();
const _refY = new THREE.Vector3();
const _wProjY = new THREE.Vector3();
const _bendY = new THREE.Vector3();
const _foreDir = new THREE.Vector3();
const _axisX = new THREE.Vector3();
const _axisY = new THREE.Vector3();
const _axisZ = new THREE.Vector3();
const _basis = new THREE.Matrix4();
const _upperQuat = new THREE.Quaternion();
const _foreBaseQuat = new THREE.Quaternion();
const _invUpper = new THREE.Quaternion();
const _invFore = new THREE.Quaternion();
const _relQuat = new THREE.Quaternion();
const _twistQuat = new THREE.Quaternion();
const _swingQuat = new THREE.Quaternion();
const _invParent = new THREE.Quaternion();
const _tmpQuat = new THREE.Quaternion();
const _segD1 = new THREE.Vector3();
const _segD2 = new THREE.Vector3();
const _segR = new THREE.Vector3();
const _pL = new THREE.Vector3();
const _pR = new THREE.Vector3();
const _sepDir = new THREE.Vector3();
const _segParams = [0, 0];
const _X_AXIS = new THREE.Vector3(1, 0, 0);
const _Y_AXIS = new THREE.Vector3(0, 1, 0);
const _Z_AXIS = new THREE.Vector3(0, 0, 1);
const _invSteerQuat = new THREE.Quaternion();
const _handWheelPos = new THREE.Vector3();
const _handWheelQuat = new THREE.Quaternion();
const _handCarQuat = new THREE.Quaternion();
const _rollQuat = new THREE.Quaternion();
const _pitchQuat = new THREE.Quaternion();
const _yawQuat = new THREE.Quaternion();
const _pStart = new THREE.Vector3();
const _pLand = new THREE.Vector3();
const _pTmp = new THREE.Vector3();

// 180-degree periodic hand-over-hand re-grip phase boundaries (radians) with
// physical handle parity (halfTurn) and a 4-deg dual-grip confirmation dwell:
//   [0, 98 deg]:    Both hands locked 100% onto true physical 9-and-3 suede handles.
//   [98, 132 deg]:  Beat 1 — pulling hand releases, opens fingers/thumb, lifts 7.0 cm aft &
//                   outboard into clear cockpit daylight, and catches the real incoming suede handle!
//   [132, 136 deg]: 4-deg dual-grip confirmation — pulling hand firmly seated on real suede handle
//                   while pushing hand holds solid button-free top arch/brow (~12:20), >= 11.5 cm apart!
//   [136, 175 deg]: Beat 2 — pushing hand releases, opens fingers/thumb, lifts 7.2 cm aft & high over
//                   its upper-outer quadrant, and lands squarely onto the opposite physical suede handle!
//   [175, 180 deg]: Both hands locked solidly onto true physical suede handles (zero button coverage
//                   on both upright 0/360 deg AND inverted 180 deg half-turns, continuous to +/-390 deg!).
const DEG = Math.PI / 180;
const PHI_PULL_START = 98 * DEG;
const PHI_PULL_LAND = 132 * DEG;
const PHI_PUSH_RELEASE = 136 * DEG;
const PHI_PUSH_END = 175 * DEG;
const PHI_PUSH_SLIDE_START = 100 * DEG;

function smoothstep3(t) {
  const c = THREE.MathUtils.clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

/** Rotate a true physical wheel-local point (physLx, physLy, lz) by steerWheel.rotation.z = -fullAngle into wheelRig space. */
function setPhysicalWheelPos(out, physLx, physLy, lz, fullAngle) {
  const a = -fullAngle;
  const ca = Math.cos(a);
  const sa = Math.sin(a);
  out.set(physLx * ca - physLy * sa, physLx * sa + physLy * ca, lz);
  return out;
}

/**
 * Quadratic Bezier along the solid, dial-free / LED-free outer rim perimeter of the wheel:
 *   - Even half-turns (cycleParity > 0): slides from suede handle -> curved lower arch (|x|=0.086, y=-0.097),
 *     completely outboard of the lower rotary knobs (|x|<=0.035, y=-0.056) and landing squarely at ~12:00!
 *   - Odd half-turns  (cycleParity < 0): slides from suede handle -> solid carbon top brow (|x|=0.048, y=+0.095),
 *     cleanly ABOVE the shift-light LED strip (y=+0.0715) and OLED bezel!
 */
function evalRimSlide(physOut, startSign, gripX, gripY, cycleParity, t, rim = null) {
  const mt = 1 - t;
  const p0x = startSign * gripX;
  const p0y = gripY;
  // A narrower wheel draws the same path closer in; its lower arch lies a little higher
  const kx = rim?.scaleX ?? 1, low = rim?.lowerArch ?? 1;
  const p1x = startSign * (cycleParity > 0 ? 0.138 : 0.142) * kx;
  const p1y = cycleParity > 0 ? -0.078 * low : 0.086;
  const p2x = startSign * (cycleParity > 0 ? 0.086 : 0.048) * kx;
  const p2y = cycleParity > 0 ? -0.097 * low : 0.095;
  physOut.set(
    mt * mt * p0x + 2 * mt * t * p1x + t * t * p2x,
    mt * mt * p0y + 2 * mt * t * p1y + t * t * p2y,
    0,
  );
  return physOut;
}

// Anatomical bone lengths (meters, 50th-percentile athletic driver — NASA-STD-3000)
export const HUMERUS_LEN = 0.316;
export const FOREARM_LEN = 0.270;

// Exact cockpit inner tub wall curve (matches car.js buildContouredTubWall)
function wallInnerX(z) {
  return z <= 0.32 ? 0.246 : 0.246 - (z - 0.32) * 0.155;
}

/** m that the thighs of the seated driver lie lower between hip and knee, so that the forearms can hang almost straight down over them. */
export function thighSag(z) {
  return 0.030 * smoothstep3((z - 0.02) / 0.08) * (1 - smoothstep3((z - 0.22) / 0.12));
}

/** Exact zero-allocation closest points between two 3D line segments [p1,q1] & [p2,q2]. */
function closestSegmentPoints(p1, q1, p2, q2, c1, c2) {
  _segD1.subVectors(q1, p1);
  _segD2.subVectors(q2, p2);
  _segR.subVectors(p1, p2);
  const a = _segD1.dot(_segD1);
  const e = _segD2.dot(_segD2);
  const f = _segD2.dot(_segR);
  let s = 0;
  let t = 0;
  if (a <= 1e-8 && e <= 1e-8) {
    s = 0;
    t = 0;
  } else if (a <= 1e-8) {
    s = 0;
    t = THREE.MathUtils.clamp(f / e, 0, 1);
  } else {
    const c = _segD1.dot(_segR);
    if (e <= 1e-8) {
      t = 0;
      s = THREE.MathUtils.clamp(-c / a, 0, 1);
    } else {
      const b = _segD1.dot(_segD2);
      const denom = a * e - b * b;
      if (denom > 1e-8) {
        s = THREE.MathUtils.clamp((b * f - c * e) / denom, 0, 1);
      } else {
        s = 0;
      }
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = THREE.MathUtils.clamp(-c / a, 0, 1);
      } else if (t > 1) {
        t = 1;
        s = THREE.MathUtils.clamp((b - c) / a, 0, 1);
      }
    }
  }
  c1.copy(p1).addScaledVector(_segD1, s);
  c2.copy(p2).addScaledVector(_segD2, t);
  _segParams[0] = s;
  _segParams[1] = t;
  return c1.distanceToSquared(c2);
}

/** Merge an array of indexed/non-indexed BufferGeometries (position, normal, uv). */
function mergeGeos(geos) {
  let totalVerts = 0;
  let totalIdx = 0;
  for (const g of geos) {
    totalVerts += g.attributes.position.count;
    totalIdx += g.index ? g.index.count : g.attributes.position.count;
  }
  const pos = new Float32Array(totalVerts * 3);
  const nrm = new Float32Array(totalVerts * 3);
  const uv = new Float32Array(totalVerts * 2);
  const idx = new Uint32Array(totalIdx);
  let vOff = 0;
  let iOff = 0;
  for (const g of geos) {
    const p = g.attributes.position;
    const n = g.attributes.normal;
    const u = g.attributes.uv;
    const cnt = p.count;
    for (let i = 0; i < cnt; i++) {
      const vi = (vOff + i) * 3;
      pos[vi] = p.getX(i);
      pos[vi + 1] = p.getY(i);
      pos[vi + 2] = p.getZ(i);
      if (n) {
        nrm[vi] = n.getX(i);
        nrm[vi + 1] = n.getY(i);
        nrm[vi + 2] = n.getZ(i);
      }
      if (u) {
        const ui = (vOff + i) * 2;
        uv[ui] = u.getX(i);
        uv[ui + 1] = u.getY(i);
      }
    }
    if (g.index) {
      const gi = g.index;
      for (let i = 0; i < gi.count; i++) idx[iOff++] = gi.getX(i) + vOff;
    } else {
      for (let i = 0; i < cnt; i++) idx[iOff++] = vOff + i;
    }
    vOff += cnt;
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  out.setAttribute("normal", new THREE.BufferAttribute(nrm, 3));
  out.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  return out;
}

/**
 * Build a multi-station anatomical lofted surface along local +Z with optional
 * superellipse profile and smooth end caps.
 */
function buildAnatomicalLoft(stations, radialSegs = 20, closedEnds = true) {
  const nSt = stations.length;
  const cols = radialSegs + 1;
  const pos = [];
  const uvs = [];
  const idx = [];
  const z0 = stations[0].z;
  const z1 = stations[nSt - 1].z;
  const zSpan = Math.max(1e-5, Math.abs(z1 - z0));

  for (let s = 0; s < nSt; s++) {
    const st = stations[s];
    const cx = st.cx ?? 0;
    const cy = st.cy ?? 0;
    const rx = st.rx ?? 0.02;
    const ryTop = st.ryTop ?? rx;
    const ryBot = st.ryBot ?? ryTop;
    const nTop = st.nTop ?? 2.0;
    const nBot = st.nBot ?? 2.0;
    const roll = st.roll ?? 0;
    const cr = Math.cos(roll);
    const sr = Math.sin(roll);
    const vCoord = st.v ?? Math.abs(st.z - z0) / zSpan;

    for (let r = 0; r <= radialSegs; r++) {
      const u = r / radialSegs;
      const a = u * Math.PI * 2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const ry = sa >= 0 ? ryTop : ryBot;
      const p = 2 / (sa >= 0 ? nTop : nBot);
      const lx = Math.sign(ca) * Math.pow(Math.abs(ca), p) * rx;
      const ly = Math.sign(sa) * Math.pow(Math.abs(sa), p) * ry;
      const px = cx + lx * cr - ly * sr;
      const py = cy + lx * sr + ly * cr;
      pos.push(px, py, st.z);
      uvs.push(u, vCoord);
    }
  }

  // Winding so outward normals point radially outward whether z increases or decreases
  const flip = z1 < z0;
  for (let s = 0; s < nSt - 1; s++) {
    const rA = s * cols;
    const rB = (s + 1) * cols;
    for (let r = 0; r < radialSegs; r++) {
      const a = rA + r;
      const b = rA + r + 1;
      const c = rB + r + 1;
      const d = rB + r;
      if (!flip) idx.push(a, b, c, a, c, d);
      else idx.push(a, c, b, a, d, c);
    }
  }

  if (closedEnds) {
    const addCap = (stIdx, isStart) => {
      const st = stations[stIdx];
      const centerIdx = pos.length / 3;
      pos.push(st.cx ?? 0, st.cy ?? 0, st.z);
      uvs.push(0.5, stIdx === 0 ? 0 : 1);
      const base = stIdx * cols;
      const rev = isStart ? !flip : flip;
      for (let r = 0; r < radialSegs; r++) {
        if (rev) idx.push(centerIdx, base + r + 1, base + r);
        else idx.push(centerIdx, base + r, base + r + 1);
      }
    };
    addCap(0, true);
    addCap(nSt - 1, false);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Build an anatomically sculpted 3-phalanx finger or thumb along a spline curve:
 * elliptical cross-section (slightly wider dorsally than thick), subtle MCP/PIP/DIP
 * knuckle contours, palmar grip-pad flattening & crease indentation, and rounded fingertip.
 */
function buildAnatomicalDigit(curve, specs) {
  const {
    rBaseX,
    rBaseY,
    rTipX,
    rTipY,
    tubularSegs = 18,
    radialSegs = 12,
    knuckleTs = [0.34, 0.70],
    knuckleBoost = 0.09,
    palmarFlat = 0.0,
    ipCreaseT = -1,
    dorsalHint = new THREE.Vector3(0, 1, 0),
  } = specs;

  const cols = radialSegs + 1;
  const pos = [];
  const uvs = [];
  const idx = [];

  const pt = new THREE.Vector3();
  const tan = new THREE.Vector3();
  const norm = new THREE.Vector3();
  const binorm = new THREE.Vector3();
  const prevNorm = new THREE.Vector3();

  for (let ti = 0; ti <= tubularSegs; ti++) {
    const t = ti / tubularSegs;
    curve.getPointAt(t, pt);
    curve.getTangentAt(t, tan).normalize();

    if (ti === 0) {
      norm.copy(dorsalHint).addScaledVector(tan, -dorsalHint.dot(tan));
      if (norm.lengthSq() < 1e-5) norm.set(0, 0, 1).addScaledVector(tan, -tan.z);
      norm.normalize();
    } else {
      // Parallel-transport frame prevents sudden Frenet twists along curved fingers!
      norm.copy(prevNorm).addScaledVector(tan, -prevNorm.dot(tan));
      if (norm.lengthSq() < 1e-5) norm.copy(dorsalHint).addScaledVector(tan, -dorsalHint.dot(tan));
      norm.normalize();
    }
    prevNorm.copy(norm);
    binorm.crossVectors(tan, norm).normalize();

    // Smooth taper with anatomical phalanx knuckle swell & subtle rounding at fingertip
    const tipRound = t > 0.88 ? Math.cos(((t - 0.88) / 0.12) * Math.PI * 0.48) : 1.0;
    let kBump = 0;
    for (let k = 0; k < knuckleTs.length; k++) {
      const d = (t - knuckleTs[k]) / 0.085;
      kBump += Math.exp(-d * d) * knuckleBoost;
    }
    const ipCrease = ipCreaseT > 0 ? Math.exp(-Math.pow((t - ipCreaseT) / 0.065, 2)) : 0;
    const padZone = palmarFlat > 0 && t > 0.62 ? Math.sin(((t - 0.62) / 0.38) * Math.PI) * palmarFlat : 0;
    const rx = (rBaseX + (rTipX - rBaseX) * t) * (1 + kBump * 0.50 + padZone * 0.14) * tipRound;
    const ry = (rBaseY + (rTipY - rBaseY) * t) * (1 + kBump * 0.85) * tipRound;

    for (let ri = 0; ri <= radialSegs; ri++) {
      const u = ri / radialSegs;
      const a = u * Math.PI * 2;
      const ca = Math.cos(a); // binorm (side-to-side finger width)
      const sa = Math.sin(a); // norm (+1 dorsal knuckle, -1 palmar grip pad)
      // Palmar grip-pad flattening & IP joint crease indentation on underside; crisp dorsal knuckle crest on top
      const dorsalMod = sa > 0
        ? (1 + kBump * 0.42 * sa)
        : (1 - (kBump * 0.25 + ipCrease * 0.16 + padZone * 0.22) * (-sa));
      const lx = ca * rx;
      const ly = sa * ry * dorsalMod;
      pos.push(
        pt.x + binorm.x * lx + norm.x * ly,
        pt.y + binorm.y * lx + norm.y * ly,
        pt.z + binorm.z * lx + norm.z * ly,
      );
      uvs.push(u, t);
    }
  }

  for (let ti = 0; ti < tubularSegs; ti++) {
    const rA = ti * cols;
    const rB = (ti + 1) * cols;
    for (let ri = 0; ri < radialSegs; ri++) {
      const a = rA + ri;
      const b = rA + ri + 1;
      const c = rB + ri + 1;
      const d = rB + ri;
      idx.push(a, c, b, a, d, c);
    }
  }

  // Close rounded fingertip cap cleanly
  const tipCenterIdx = pos.length / 3;
  curve.getPointAt(1, pt);
  curve.getTangentAt(1, tan).normalize();
  pos.push(pt.x + tan.x * rTipY * 0.45, pt.y + tan.y * rTipY * 0.45, pt.z + tan.z * rTipY * 0.45);
  uvs.push(0.5, 1.0);
  const lastRow = tubularSegs * cols;
  for (let ri = 0; ri < radialSegs; ri++) {
    idx.push(tipCenterIdx, lastRow + ri, lastRow + ri + 1);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Build a continuous, anatomically proportioned, athletic 3-layer aramid skinned
 * upper-limb geometry spanning bind-pose local +Z from a closed rounded deltoid cap
 * at z = -0.056 through a 7-ring LBS-cushioned elbow at z = HUMERUS_LEN to
 * z = HUMERUS_LEN + FOREARM_LEN + 0.012 (2-group multi-material dark glove gauntlet).
 *
 * Geometry groups (2-material SkinnedMesh [sleeveMatSide, gauntletMatSide]):
 *   Group 0: closed deltoid cap + upper arm + 7-ring elbow + forearm sleeve (z <= L1 + L2 * 0.84)
 *   Group 1: +2.4 mm stepped overlapping glove gauntlet (z >= L1 + L2 * 0.84)
 *
 * Right-handed UV convention on BOTH left & right arms (zero backwards text mirroring!):
 *   - u = 0.00 / 1.00 -> +X (car left: lateral-outer on Left arm, medial-inner on Right arm)
 *   - u = 0.25        -> +Y (dorsal-top on BOTH arms; u increases left-to-right from cockpit POV!)
 *   - u = 0.50        -> -X (car right: medial-inner on Left arm, lateral-outer on Right arm)
 *   - texV maps monotonically 0.02 -> 1.00 from deltoid cap -> elbow (~0.51) -> gauntlet (0.86..1.00)
 */
function buildSkinnedArmGeometry(sideSign) {
  const L1 = HUMERUS_LEN;
  const L2 = FOREARM_LEN;
  const radialSegs = 28;
  const cols = radialSegs + 1;

  // Athletic 3-layer aramid cross-sections:
  // [z, cx, cy, rx(radial-ulnar), ryTop(dorsal), ryBot(volar), nTop, nBot, vCoord, creaseAmp]
  const profile = [
    // Closed rounded proximal deltoid cap extending back to z = -0.056 (100% Bone 0 — tucked beneath harness pads!)
    [-0.056,         0, -0.003, 0.009, 0.009, 0.008, 2.0, 2.0, 0.00, 0.0],
    [-0.044,         0, -0.002, 0.029, 0.031, 0.026, 2.1, 2.1, 0.02, 0.0],
    [-0.026,         0, -0.001, 0.043, 0.047, 0.040, 2.1, 2.2, 0.04, 0.1],
    [-0.010,         0,  0.000, 0.048, 0.052, 0.045, 2.2, 2.2, 0.06, 0.2],
    [ 0.000,         0,  0.001, 0.049, 0.053, 0.046, 2.2, 2.2, 0.08, 0.3],
    // Athletic deltoid -> biceps/triceps
    [L1 * 0.16,      0,  0.002, 0.051, 0.054, 0.047, 2.2, 2.3, 0.14, 0.4],
    [L1 * 0.36,      0,  0.002, 0.049, 0.052, 0.046, 2.3, 2.3, 0.22, 0.5],
    [L1 * 0.58,      0,  0.001, 0.046, 0.048, 0.044, 2.3, 2.4, 0.32, 0.6],
    // 7-ring LBS elbow cushion across L1 + [-0.048, -0.032, -0.016, 0.000, +0.016, +0.032, +0.048]
    // with +5% olecranon volume cushion at z = L1 (cy = -0.002, ryBot = 0.0432) for round aramid flexion!
    [L1 - 0.048,     0,  0.0000, 0.0422, 0.0428, 0.0416, 2.3, 2.4, 0.42, 0.7],
    [L1 - 0.032,     0, -0.0005, 0.0414, 0.0415, 0.0420, 2.3, 2.4, 0.45, 0.8],
    [L1 - 0.016,     0, -0.0012, 0.0408, 0.0404, 0.0426, 2.2, 2.4, 0.475, 0.8],
    [L1 + 0.000,     0, -0.0020, 0.0406, 0.0398, 0.0432, 2.2, 2.4, 0.50, 0.8],
    [L1 + 0.016,     0, -0.0012, 0.0408, 0.0405, 0.0424, 2.2, 2.4, 0.525, 0.8],
    [L1 + 0.032,     0, -0.0004, 0.0412, 0.0414, 0.0412, 2.3, 2.4, 0.55, 0.7],
    [L1 + 0.048,     0,  0.0010, 0.0415, 0.0420, 0.0398, 2.4, 2.5, 0.58, 0.7],
    // Muscular brachioradialis proximal forearm tapering smoothly into tailored aramid sleeve
    [L1 + L2 * 0.32, 0,  0.002, 0.0392, 0.0400, 0.0368, 2.4, 2.5, 0.64, 0.7],
    [L1 + L2 * 0.48, 0,  0.001, 0.0358, 0.0366, 0.0338, 2.4, 2.5, 0.70, 0.8],
    [L1 + L2 * 0.64, 0,  0.001, 0.0322, 0.0334, 0.0312, 2.5, 2.5, 0.76, 0.9],
    [L1 + L2 * 0.75, 0,  0.000, 0.0296, 0.0312, 0.0294, 2.5, 2.5, 0.80, 1.0],
    [L1 + L2 * 0.84, 0,  0.000, 0.0280, 0.0300, 0.0284, 2.6, 2.6, 0.84, 0.7], // sleeveEndIdx (Group 0 -> Group 1!)
    // Group 1: Dark charcoal glove gauntlet stepping +2.4 mm OUTWARD OVER the aramid sleeve!
    [L1 + L2 * 0.86, 0,  0.000, 0.0294, 0.0314, 0.0299, 2.7, 2.7, 0.86, 0.3], // crisp flared gauntlet lip
    [L1 + L2 * 0.91, 0,  0.000, 0.0240, 0.0270, 0.0262, 2.5, 2.5, 0.91, 0.2], // elastic ribbed wrist cinch
    [L1 + L2 * 0.96, 0,  0.000, 0.0202, 0.0258, 0.0250, 2.5, 2.5, 0.96, 0.1], // radiocarpal crease
    [L1 + L2 + 0.000,0,  0.000, 0.0185, 0.0270, 0.0260, 2.7, 2.7, 0.985, 0.0], // wrist pivot bridge
    [L1 + L2 + 0.012,0,  0.000, 0.0164, 0.0262, 0.0252, 2.8, 2.8, 1.00, 0.0], // tapers seamlessly into handBack heel!
  ];
  // Twice as many rings at the elbow, where the sleeve folds.
  for (let i = profile.length - 1; i > 0; i--) {
    const a = profile[i - 1], b = profile[i];
    if (a[0] >= L1 - 0.049 && b[0] <= L1 + 0.049) profile.splice(i, 0, a.map((v, k) => (v + b[k]) / 2));
  }
  const sleeveEndIdx = profile.findIndex((p) => p[8] === 0.84);

  const nSt = profile.length;
  const pos = [];
  const uvs = [];
  const skinIdx = [];
  const skinWgt = [];
  const idx = [];
  const seedPhase = sideSign > 0 ? 0.7 : 2.3;

  // C1 partition-of-unity skin weights along the 5-bone chain:
  //   - Deltoid cap & upper arm: 100% Bone 0
  //   - Smooth 7-ring elbow hinge bend across [L1 - 0.048, L1 + 0.048]
  //   - Forearm pronation/supination: 0% (bFore) -> 36% (bTwist1) -> 86% (bTwist2) -> 100% (bWrist)
  //   - bWrist (w[4]) restricted STRICTLY to f in [0.87, 1.00] (final 3.5 cm wrist joint only!)
  const elbowSpan = 0.048;
  const fElbowEnd = elbowSpan / L2;
  const computeWeights = (z) => {
    const w = [0, 0, 0, 0, 0];
    if (z <= L1 - elbowSpan) {
      w[0] = 1;
    } else if (z < L1 + elbowSpan) {
      const t = (z - (L1 - elbowSpan)) / (2 * elbowSpan);
      const s = t * t * (3 - 2 * t);
      w[0] = 1 - s;
      w[1] = s;
    } else {
      const f = THREE.MathUtils.clamp((z - L1) / L2, fElbowEnd, 1);
      if (f <= 0.42) {
        const u = (f - fElbowEnd) / Math.max(1e-4, 0.42 - fElbowEnd);
        const s = u * u * (3 - 2 * u);
        w[1] = 1 - s;
        w[2] = s;
      } else if (f <= 0.78) {
        const u = (f - 0.42) / (0.78 - 0.42);
        const s = u * u * (3 - 2 * u);
        w[2] = 1 - s;
        w[3] = s;
      } else if (f <= 0.87) {
        w[3] = 1;
      } else {
        const u = (f - 0.87) / (1.0 - 0.87);
        const s = u * u * (3 - 2 * u);
        w[3] = 1 - s;
        w[4] = s;
      }
    }
    const pairs = [];
    for (let bi = 0; bi < 5; bi++) {
      if (w[bi] > 1e-5) pairs.push([bi, w[bi]]);
    }
    while (pairs.length < 4) pairs.push([0, 0]);
    const sum = pairs[0][1] + pairs[1][1] + pairs[2][1] + pairs[3][1] || 1;
    return [
      pairs[0][0], pairs[1][0], pairs[2][0], pairs[3][0],
      pairs[0][1] / sum, pairs[1][1] / sum, pairs[2][1] / sum, pairs[3][1] / sum,
    ];
  };

  for (let st = 0; st < nSt; st++) {
    const [z, cx, cy, rx, ryTop, ryBot, nTop, nBot, vCoord, creaseAmp] = profile[st];
    const [i0, i1, i2, i3, w0, w1, w2, w3] = computeWeights(z);
    // Monotonic UV mapping: 0.02 (deltoid cap) -> ~0.51 (elbow) -> 0.86..1.00 (dark gauntlet & patch)
    const texV = 0.02 + vCoord * 0.98;

    for (let r = 0; r <= radialSegs; r++) {
      const u = r / radialSegs;
      const aU = u * Math.PI * 2;
      // Right-handed UV cylinder on BOTH arms so dorsal text ALWAYS reads upright left-to-right!
      const ca = Math.cos(aU);
      const sa = Math.sin(aU);
      const ry = sa >= 0 ? ryTop : ryBot;
      const p = 2 / (sa >= 0 ? nTop : nBot);
      let lx = Math.sign(ca) * Math.pow(Math.abs(ca), p) * rx;
      let ly = Math.sign(sa) * Math.pow(Math.abs(sa), p) * ry;

      // Sleek anatomical aramid cloth drape creases (+/-1.4 mm max — zero puffy caterpillar rings!)
      if (creaseAmp > 0) {
        const ripple =
          (Math.sin(z * 48.0 + aU * 2.0 + seedPhase) * 0.00075
            + Math.cos(z * 76.0 - aU * 3.0 + seedPhase * 1.4) * 0.00040
            + Math.sin(aU * 4.0 + z * 16.0) * 0.00028) * creaseAmp;
        const rad = Math.hypot(lx, ly);
        if (rad > 1e-4) {
          const sc = (rad + ripple) / rad;
          lx *= sc;
          ly *= sc;
        }
      }

      pos.push(cx + lx, cy + ly, z);
      uvs.push(u, texV);
      skinIdx.push(i0, i1, i2, i3);
      skinWgt.push(w0, w1, w2, w3);
    }
  }

  // Group 0 (materialIndex 0 = aramid suit sleeve): proximal closed deltoid cap + stations 0..sleeveEndIdx
  const capCenterIdx = pos.length / 3;
  pos.push(0, -0.003, -0.058);
  uvs.push(0.5, 0.01);
  skinIdx.push(0, 0, 0, 0);
  skinWgt.push(1, 0, 0, 0);
  for (let r = 0; r < radialSegs; r++) {
    idx.push(capCenterIdx, r + 1, r);
  }
  for (let st = 0; st < sleeveEndIdx; st++) {
    const rA = st * cols;
    const rB = (st + 1) * cols;
    for (let r = 0; r < radialSegs; r++) {
      const a = rA + r;
      const b = rA + r + 1;
      const c = rB + r + 1;
      const d = rB + r;
      idx.push(a, b, c, a, c, d);
    }
  }
  const sleeveIdxCount = idx.length;

  // Group 1 (materialIndex 1 = glove gauntlet): stepped +2.4 mm cuff through seamless hand heel
  for (let st = sleeveEndIdx; st < nSt - 1; st++) {
    const rA = st * cols;
    const rB = (st + 1) * cols;
    for (let r = 0; r < radialSegs; r++) {
      const a = rA + r;
      const b = rA + r + 1;
      const c = rB + r + 1;
      const d = rB + r;
      idx.push(a, b, c, a, c, d);
    }
  }
  const gauntletIdxCount = idx.length - sleeveIdxCount;

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(skinIdx, 4));
  geo.setAttribute("skinWeight", new THREE.Float32BufferAttribute(skinWgt, 4));
  geo.setIndex(idx);
  geo.clearGroups();
  geo.addGroup(0, sleeveIdxCount, 0);
  geo.addGroup(sleeveIdxCount, gauntletIdxCount, 1);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Build second-skin sculpted anatomical gloved hand + subtle external-seam piping +
 * articulated 3-joint opposable thumb + articulated 3 lower grip fingers + raised articulated
 * index shift-paddle finger inside a movable `handPivot` Group centered at the palm grip origin.
 *
 * All geometry sits in `handPivot` local space around (0, 0, 0) (bit-for-bit identical to home
 * 9-and-3 pose when handPivot is placed at (s * gripX, gripY, gripZ) with identity quaternion).
 */
function buildSculptedGloveHand({
  sideSign,
  gripX,
  gripY,
  gripZ,
  wristLocalX,
  wristLocalY,
  wristLocalZ,
  fabricMat,
  palmMat,
  knuckleMat,
  stitchMat,
}) {
  const s = sideSign;
  const side = s === 1 ? "left" : "right";
  const wRelX = wristLocalX - gripX;
  const wRelY = wristLocalY - gripY;
  const wRelZ = wristLocalZ - gripZ;

  // 1. Second-skin trapezoidal arched metacarpal palm/dorsum centered at palm origin (0, 0, 0)
  //    with organic knuckle swell baked into the distal loft (ZERO detached knuckle spheres!)
  const dorsalRoll = s * -0.34;
  const handBack = buildAnatomicalLoft([
    // Distal MCP knuckle crest (tight athletic fit across index-to-pinky)
    { z: 0.013, cx: s * 0.0115, cy: 0.002, rx: 0.0085, ryTop: 0.0350, ryBot: 0.0355, nTop: 2.6, nBot: 2.6, roll: dorsalRoll },
    // Integrated organic dorsal knuckle arch swell
    { z: 0.002, cx: s * 0.0140, cy: 0.001, rx: 0.0128, ryTop: 0.0382, ryBot: 0.0375, nTop: 2.6, nBot: 2.6, roll: dorsalRoll * 0.96 },
    // Mid-metacarpal dorsal arch
    { z: -0.011, cx: s * 0.0148, cy: -0.003, rx: 0.0144, ryTop: 0.0368, ryBot: 0.0358, nTop: 2.5, nBot: 2.6, roll: dorsalRoll * 0.90 },
    // Proximal metacarpal taper aligned directly along wrist-to-metacarpal centerline
    { z: -0.028, cx: s * 0.0132, cy: -0.009, rx: 0.0154, ryTop: 0.0318, ryBot: 0.0304, nTop: 2.6, nBot: 2.6, roll: dorsalRoll * 0.78 },
    // Radiocarpal wrist heel seating cleanly INSIDE the skinned Bone 4 gauntlet cuff
    { z: wRelZ + 0.006, cx: s * (wRelX + 0.0005), cy: wRelY + 0.002, rx: 0.0162, ryTop: 0.0262, ryBot: 0.0252, nTop: 2.7, nBot: 2.7, roll: dorsalRoll * 0.65 },
    { z: wRelZ - 0.004, cx: s * wRelX, cy: wRelY - 0.001, rx: 0.0158, ryTop: 0.0250, ryBot: 0.0242, nTop: 2.7, nBot: 2.7, roll: dorsalRoll * 0.60 },
  ], 22, true);

  // 2. Sculpted suede palm contact cushion + muscular thenar & hypothenar pads
  const palmCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(s * 0.012, -0.003, -0.017),
    new THREE.Vector3(0.000, -0.003, -0.021),
    new THREE.Vector3(s * -0.012, -0.005, -0.016),
  ]);
  const palmWrap = buildAnatomicalDigit(palmCurve, {
    rBaseX: 0.032, rBaseY: 0.0096, rTipX: 0.027, rTipY: 0.0078,
    tubularSegs: 10, radialSegs: 10, knuckleTs: [], knuckleBoost: 0,
    dorsalHint: new THREE.Vector3(0, 0, -1),
  });

  const thenar = new THREE.SphereGeometry(1, 14, 10);
  thenar.scale(0.0155, 0.0200, 0.0220)
    .rotateZ(s * 0.30)
    .rotateY(s * 0.22)
    .translate(s * 0.002, -0.007, -0.027);

  const hypothenar = new THREE.SphereGeometry(1, 12, 8);
  hypothenar.scale(0.0125, 0.0165, 0.0210)
    .rotateZ(-s * 0.18)
    .translate(s * 0.010, -0.030, -0.032);

  // 3. Articulated slim 3-joint opposable thumb pivoted at CMC base so it unclamps cleanly during hand lift!
  const thumbOriginX = s * 0.003;
  const thumbOriginY = -0.006;
  const thumbOriginZ = -0.031;
  const thumbCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(thumbOriginX, thumbOriginY, thumbOriginZ), // CMC base
    new THREE.Vector3(s * -0.003, 0.013, -0.032),                // MCP knuckle
    new THREE.Vector3(s * -0.021, 0.0255, -0.0315),              // IP joint, bent
    new THREE.Vector3(s * -0.0315, 0.0275, -0.0255),
    new THREE.Vector3(s * -0.040, 0.0265, -0.0185),              // thumb pad pressed on the spoke
  ]);
  const thumbGeo = buildAnatomicalDigit(thumbCurve, {
    rBaseX: 0.0116, rBaseY: 0.0104, rTipX: 0.0082, rTipY: 0.0056,
    tubularSegs: 22, radialSegs: 14,
    knuckleTs: [0.28, 0.62], knuckleBoost: 0.17,
    palmarFlat: 0.75, ipCreaseT: 0.68,
    dorsalHint: new THREE.Vector3(s * 0.25, 0.45, -0.85),
  });
  thumbGeo.translate(-thumbOriginX, -thumbOriginY, -thumbOriginZ);

  const thumbSeamCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(s * 0.011, 0.008, -0.032),
    new THREE.Vector3(s * 0.004, 0.020, -0.033),
    new THREE.Vector3(s * -0.014, 0.0335, -0.031),
    new THREE.Vector3(s * -0.034, 0.0365, -0.024),
  ]);
  const thumbSeamGeo = new THREE.TubeGeometry(thumbSeamCurve, 14, 0.0007, 5, false);
  thumbSeamGeo.translate(-thumbOriginX, -thumbOriginY, -thumbOriginZ);

  const thumbPivot = new THREE.Group();
  thumbPivot.name = "AR-01 / " + side + " thumb";
  thumbPivot.position.set(thumbOriginX, thumbOriginY, thumbOriginZ);
  thumbPivot.add(new THREE.Mesh(thumbGeo, fabricMat), new THREE.Mesh(thumbSeamGeo, stitchMat));

  // Smooth 1st-web (purlicue) thumb gusset bridging handBack radial flank into proximal thumb shaft
  const thumbWeb = buildAnatomicalLoft([
    { z: -0.008, cx: s * 0.006, cy: 0.019, rx: 0.0095, ryTop: 0.0110, ryBot: 0.0095, nTop: 2.2, nBot: 2.2, roll: dorsalRoll * 0.7 },
    { z: -0.019, cx: s * 0.001, cy: 0.012, rx: 0.0110, ryTop: 0.0135, ryBot: 0.0115, nTop: 2.2, nBot: 2.2, roll: dorsalRoll * 0.6 },
    { z: -0.030, cx: s * 0.006, cy: 0.001, rx: 0.0115, ryTop: 0.0145, ryBot: 0.0125, nTop: 2.2, nBot: 2.2, roll: dorsalRoll * 0.5 },
  ], 14, true);

  // 4. Four staggered 3-phalanx fingers:
  //    - Index finger: independent `shiftFingerPivot` (paddle shift pull + re-grip unclamp)
  //    - Middle, Ring & Pinky: articulated `gripFingersPivot` around MCP knuckle ridge so fingers
  //      visibly release & open off the suede handle whenever the hand lifts during re-grip!
  const fingerSpecs = [
    [ 0.031,  0.002, 0.0096, 0.0092, 0.0080, 0.0072, 0.021, 0.036], // Index (raised & poised at carbon paddle z~+0.024)
    [ 0.010,  0.004, 0.0098, 0.0096, 0.0082, 0.0074, 0.025, 0.038], // Middle (longest & deepest wrap)
    [-0.010,  0.001, 0.0094, 0.0090, 0.0078, 0.0070, 0.023, 0.037], // Ring
    [-0.029, -0.005, 0.0085, 0.0079, 0.0070, 0.0062, 0.018, 0.032], // Pinky (shorter, stepped aft!)
  ];

  const fingerGeos = [];
  let shiftFingerPivot = null;
  const gripPivotX = s * 0.014;
  const gripPivotY = -0.009;
  const gripPivotZ = 0.000;

  for (let i = 0; i < fingerSpecs.length; i++) {
    const [dy, zMcpOff, rXB, rYB, rXT, rYT, reachIn, zPeak] = fingerSpecs[i];
    const fy = dy;
    const fCurve = i === 0
      ? new THREE.CatmullRomCurve3([
          // Raised index finger with relaxed distal curl poised right against carbon shift paddle (z ≈ +0.024)
          new THREE.Vector3(s * 0.0168,         fy,         -0.002 + zMcpOff), // MCP knuckle
          new THREE.Vector3(s * 0.0178,         fy,         zPeak * 0.62),     // Proximal phalanx -> PIP
          new THREE.Vector3(s * 0.004,          fy - 0.001, zPeak * 0.96),     // Middle phalanx
          new THREE.Vector3(s * -reachIn * 0.52, fy - 0.001, 0.031),           // DIP joint
          new THREE.Vector3(s * -reachIn,       fy - 0.001, 0.022),            // Fingertip poised at shift paddle!
        ])
      : new THREE.CatmullRomCurve3([
          new THREE.Vector3(s * 0.0168,         fy,         -0.002 + zMcpOff), // MCP knuckle
          new THREE.Vector3(s * 0.0178,         fy,         zPeak * 0.62),     // Proximal phalanx -> PIP
          new THREE.Vector3(s * 0.005,          fy - 0.002, zPeak),            // Middle phalanx across +Z grip face
          new THREE.Vector3(s * -reachIn * 0.60, fy - 0.003, zPeak * 0.68),    // DIP joint
          new THREE.Vector3(s * -reachIn,       fy - 0.003, 0.006),            // Fingertip seated inside grip hollow!
        ]);
    const fGeo = buildAnatomicalDigit(fCurve, {
      rBaseX: rXB, rBaseY: rYB, rTipX: rXT, rTipY: rYT,
      tubularSegs: 20, radialSegs: 12,
      knuckleTs: [0.06, 0.36, 0.68], knuckleBoost: 0.16,
      dorsalHint: new THREE.Vector3(s * 0.82, 0.12, 0.56),
    });

    if (i === 0) {
      // Articulate index finger cleanly around MCP knuckle for 110 ms paddle-shift pull & lift open!
      // Preserves exact name & single-child contract tested by car-rendering.test.js!
      const kx = s * 0.0168;
      const ky = fy;
      const kz = -0.002 + zMcpOff;
      shiftFingerPivot = new THREE.Group();
      shiftFingerPivot.name = "AR-01 / " + side + " shift finger";
      shiftFingerPivot.position.set(kx, ky, kz);
      fGeo.translate(-kx, -ky, -kz);
      shiftFingerPivot.add(new THREE.Mesh(fGeo, fabricMat));
    } else {
      fGeo.translate(-gripPivotX, -gripPivotY, -gripPivotZ);
      fingerGeos.push(fGeo);
    }
  }

  const gripFingersPivot = new THREE.Group();
  gripFingersPivot.name = "AR-01 / " + side + " grip fingers";
  gripFingersPivot.position.set(gripPivotX, gripPivotY, gripPivotZ);
  gripFingersPivot.add(new THREE.Mesh(mergeGeos(fingerGeos), fabricMat));

  // 5. Fine tailored external-seam dorsal thread piping
  const dorsalSeamCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(s * (wRelX + 0.011), wRelY + 0.017, wRelZ + 0.004),
    new THREE.Vector3(s * 0.020, 0.018, -0.022),
    new THREE.Vector3(s * 0.021, 0.024, -0.004),
    new THREE.Vector3(s * 0.019, 0.028, 0.014),
  ]);
  const dorsalSeamGeo = new THREE.TubeGeometry(dorsalSeamCurve, 14, 0.0007, 5, false);

  // 6. Slim conformal molded 3K matte-carbon dorsal knuckle guard seated flush on the MCP ridge
  const dorsalGuardPlate = buildAnatomicalLoft([
    { z: 0.000, cx: s * 0.0205, cy: 0.002, rx: 0.0036, ryTop: 0.025, ryBot: 0.023, nTop: 2.8, nBot: 2.8, roll: dorsalRoll },
    { z: -0.012, cx: s * 0.0215, cy: -0.002, rx: 0.0036, ryTop: 0.023, ryBot: 0.021, nTop: 2.8, nBot: 2.8, roll: dorsalRoll * 0.94 },
    { z: -0.024, cx: s * 0.0198, cy: -0.006, rx: 0.0032, ryTop: 0.017, ryBot: 0.016, nTop: 2.6, nBot: 2.6, roll: dorsalRoll * 0.85 },
  ], 14, true);

  const mainHandMesh = new THREE.Mesh(mergeGeos([handBack, thumbWeb]), fabricMat);
  mainHandMesh.name = "AR-01 / " + side + " glove";
  const palmMesh = new THREE.Mesh(mergeGeos([palmWrap, thenar, hypothenar]), palmMat);
  palmMesh.name = "AR-01 / " + side + " palm";
  const guardMesh = new THREE.Mesh(dorsalGuardPlate, knuckleMat);
  guardMesh.name = "AR-01 / " + side + " knuckle guard";
  const stitchMesh = new THREE.Mesh(dorsalSeamGeo, stitchMat);
  stitchMesh.name = "AR-01 / " + side + " glove seam";

  const handPivot = new THREE.Group();
  handPivot.name = "AR-01 / " + side + " hand pivot";
  handPivot.position.set(s * gripX, gripY, gripZ);
  handPivot.add(mainHandMesh, palmMesh, guardMesh, stitchMesh, gripFingersPivot, thumbPivot);
  if (shiftFingerPivot) handPivot.add(shiftFingerPivot);

  return {
    handPivot,
    gripFingersPivot,
    thumbPivot,
    shiftFingerPivot,
  };
}

/**
 * Create the complete anatomical human upper-limb skeletal rig (Left & Right) +
 * sculpted gloved hands + rigid 2-bone IK + humeral axial rotation +
 * 2-arm crossover clearance + distributed radioulnar pronation/supination solver.
 */
export function createAnatomicalDriverRig({
  group,
  wheelRig,
  steerWheel,
  useHeroWheel,
  wheelGrip = null,
  sleeveMat,
  sleeveMatLeft,
  sleeveMatRight,
  gauntletMatLeft,
  gauntletMatRight,
  fabricMat,
  palmMat,
  knuckleMat,
  leftConsoleFrame,
  rightConsoleFrame,
  consoleW = 0.238,
  consoleH = 0.072,
}) {
  // Exact grip & ergonomic low-deviation radiocarpal wrist local coordinates matched to the wheel
  // The measured wheel says where its grips are (cockpit-wheel.js)
  const gripX = wheelGrip?.x ?? (useHeroWheel ? 0.141 : 0.146);
  const gripY = wheelGrip?.y ?? (useHeroWheel ? -0.022 : -0.015);
  const gripZ = wheelGrip?.z ?? (useHeroWheel ? 0.002 : -0.004);
  const wristLocalX = gripX + 0.011;
  const wristLocalY = gripY - 0.015;
  const wristLocalZ = gripZ - 0.048;

  // Precompute console transforms, inverses & conservative inboard corridor X for exact OBB SDF rejection!
  const consoleFrames = [
    leftConsoleFrame ? { mat: leftConsoleFrame, inv: leftConsoleFrame.clone().invert(), norm: new THREE.Vector3().setFromMatrixColumn(leftConsoleFrame, 2).normalize() } : null,
    rightConsoleFrame ? { mat: rightConsoleFrame, inv: rightConsoleFrame.clone().invert(), norm: new THREE.Vector3().setFromMatrixColumn(rightConsoleFrame, 2).normalize() } : null,
  ];
  const cHalfW = consoleW * 0.5 + 0.011;
  const cHalfH = consoleH * 0.5 + 0.009;
  const cZMin = -0.044;
  const cZMax = 0.018;
  let consoleInboardX = 0.184;
  if (leftConsoleFrame) {
    let minAbsX = Infinity;
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        _pt.set(sx * consoleW * 0.5, sy * consoleH * 0.5, 0.0008).applyMatrix4(leftConsoleFrame);
        minAbsX = Math.min(minAbsX, Math.abs(_pt.x));
      }
    }
    if (Number.isFinite(minAbsX)) consoleInboardX = minAbsX;
  }

  // Tailored graphite external-seam double-needle thread material (subtle, zero bright white pop!)
  const stitchMat = new THREE.MeshStandardMaterial({
    color: 0x646e7e,
    roughness: 0.78,
    metalness: 0.04,
  });

  const armsGroup = new THREE.Group();
  armsGroup.name = "AR-01 / driver arms";
  group.add(armsGroup);

  const arms = [];
  const shiftFingers = [];

  for (const s of [-1, 1]) {
    const side = s === 1 ? "left" : "right";

    // 1. Real 5-bone human upper-limb skeletal hierarchy per side:
    //    upperArm (Humerus) -> forearm (Ulna/Elbow hinge) -> twist1 (36% at 0.38) ->
    //    twist2 (86% at 0.78) -> wrist (100% at 1.00 + wrist flexion/deviation)
    const bUpper = new THREE.Bone();
    bUpper.name = side + "_upperArm";
    const bFore = new THREE.Bone();
    bFore.name = side + "_forearm";
    bFore.position.set(0, 0, HUMERUS_LEN);
    const bTwist1 = new THREE.Bone();
    bTwist1.name = side + "_forearmTwist1";
    bTwist1.position.set(0, 0, FOREARM_LEN * 0.38);
    const bTwist2 = new THREE.Bone();
    bTwist2.name = side + "_forearmTwist2";
    bTwist2.position.set(0, 0, FOREARM_LEN * 0.40); // 0.38 + 0.40 = 0.78 of FOREARM_LEN
    const bWrist = new THREE.Bone();
    bWrist.name = side + "_wrist";
    bWrist.position.set(0, 0, FOREARM_LEN * 0.22); // 0.78 + 0.22 = 1.00 of FOREARM_LEN

    bUpper.add(bFore);
    bFore.add(bTwist1);
    bTwist1.add(bTwist2);
    bTwist2.add(bWrist);

    const bones = [bUpper, bFore, bTwist1, bTwist2, bWrist];
    const skeleton = new THREE.Skeleton(bones);

    const armGeo = buildSkinnedArmGeometry(s);
    const sideSleeveMat = s === 1 ? (sleeveMatLeft ?? sleeveMat) : (sleeveMatRight ?? sleeveMat);
    const sideGauntletMat = s === 1 ? (gauntletMatLeft ?? fabricMat ?? sideSleeveMat) : (gauntletMatRight ?? fabricMat ?? sideSleeveMat);
    const skinnedArm = new THREE.SkinnedMesh(armGeo, [sideSleeveMat, sideGauntletMat]);
    skinnedArm.name = "AR-01 / " + side + " arm";
    skinnedArm.frustumCulled = false; // animated dynamically every frame via skeleton!
    skinnedArm.add(bUpper);
    // CRITICAL: compute world matrices of all 5 bind-pose bones BEFORE bind() calculates inverses!
    skinnedArm.updateMatrixWorld(true);
    skinnedArm.bind(skeleton);
    armsGroup.add(skinnedArm);

    // 2. Build articulated second-skin sculpted anatomical gloved hand inside movable handPivot
    //    (child of steerWheel so rim.traverse() and virtualWheel visibility contracts stay 100% intact,
    //    while driverRig.update() dynamically lifts, opens fingers, arcs, and re-grips on tight corners!)
    const { handPivot, gripFingersPivot, thumbPivot, shiftFingerPivot } = buildSculptedGloveHand({
      sideSign: s,
      gripX,
      gripY,
      gripZ,
      wristLocalX,
      wristLocalY,
      wristLocalZ,
      fabricMat,
      palmMat,
      knuckleMat,
      stitchMat,
    });
    steerWheel.add(handPivot);
    if (shiftFingerPivot) {
      shiftFingers.push({ side: s, pivot: shiftFingerPivot });
    }

    arms.push({
      s,
      side,
      skinnedArm,
      // Shared with the sleeve's shader: folds follow the bend of the elbow.
      sleeveBend: sideSleeveMat?.userData?.sleeveBend ?? null,
      skeleton,
      bUpper,
      bFore,
      bTwist1,
      bTwist2,
      bWrist,
      handPivot,
      gripFingersPivot,
      thumbPivot,
      shiftFingerPivot,
      // True humeral-head center seated inside reclined torso & beneath shoulder harness pads (y=0.337..0.378, z=-0.132..-0.039)
      shoulderBase: new THREE.Vector3(s * 0.176, 0.385, -0.150),
      // Live solved joint positions & per-arm zero-alloc solve buffers
      shoulderPos: new THREE.Vector3(),
      elbowPos: new THREE.Vector3(),
      wristPos: new THREE.Vector3(),
      handPosWheel: new THREE.Vector3(s * gripX, gripY, gripZ),
      lift: 0,
      fingerOpen: 0,
      handRoll: 0,
      phase: "planted",
      _wristQuat: new THREE.Quaternion(),
      _wristY: new THREE.Vector3(),
      _reach: new THREE.Vector3(),
      _along: 0,
      _h: 0,
    });
  }

  // Athletic forearm & upper-arm radius envelopes matching 7-ring olecranon cushion & tapered sleeve
  const forearmRadiusAt = (t) => 0.0432 * (1 - t) + 0.0285 * t;
  const upperRadiusAt = (t) => 0.0525 * (1 - t) + 0.0432 * t;

  // Live biomechanical telemetry smoothing state (zero allocations; 0 when dt=0 & telemetry=0)
  let smoothLatG = 0;
  let smoothLonG = 0;
  let smoothKick = 0;

  /** Compute exact rigid 2-bone IK circle parameters (reach unit dir, along, h) for an arm. */
  function computeCircle(rig) {
    rig._reach.subVectors(rig.wristPos, rig.shoulderPos);
    const rawDist = Math.max(1e-4, rig._reach.length());
    rig._reach.divideScalar(rawDist);
    const maxReach = HUMERUS_LEN + FOREARM_LEN - 0.006;
    const minReach = Math.abs(HUMERUS_LEN - FOREARM_LEN) + 0.02;
    const d = THREE.MathUtils.clamp(rawDist, minReach, maxReach);
    rig._along = (HUMERUS_LEN * HUMERUS_LEN - FOREARM_LEN * FOREARM_LEN + d * d) / (2 * d);
    rig._h = Math.sqrt(Math.max(0, HUMERUS_LEN * HUMERUS_LEN - rig._along * rig._along));
  }

  /** Project rig.elbowPos cleanly onto its exact rigid 2-bone IK circle. */
  function projectElbowToCircle(rig) {
    if (rig._h <= 1e-4) {
      rig.elbowPos.copy(rig.shoulderPos).addScaledVector(rig._reach, rig._along);
      return;
    }
    _pole.copy(rig.elbowPos).sub(rig.shoulderPos);
    _pole.addScaledVector(rig._reach, -_pole.dot(rig._reach));
    if (_pole.lengthSq() > 1e-8) {
      _pole.normalize();
      rig.elbowPos.copy(rig.shoulderPos).addScaledVector(rig._reach, rig._along).addScaledVector(_pole, rig._h);
    }
  }

  // Exact low-slung driver thigh & knee-pad surface envelope matching car.js (yTop <= 0.233, zero knee bleed-through!)
  const thighRxAt = (z) => (z <= 0.080 ? 0.072 : z <= 0.310 ? 0.072 - ((z - 0.080) / 0.230) * 0.008 : 0.064 - ((z - 0.310) / 0.125) * 0.018);
  const thighCxAt = (z) => 0.080 - THREE.MathUtils.clamp(z / 0.415, 0, 1) * 0.009;
  const thighTopAt = (z) => {
    let topY = z <= 0.325 ? 0.232 : 0.232 + ((z - 0.325) / 0.100) * 0.005;
    // Lowered knee pad crest (y = 0.233 at z = 0.320, z in [0.260, 0.372])
    if (z >= 0.260 && z <= 0.372) {
      const kBell = Math.exp(-Math.pow((z - 0.340) / 0.040, 2));
      topY = Math.max(topY, 0.232 + kBell * 0.0045);
    }
    return topY - thighSag(z);
  };

  /**
   * Run N iterations of tub-wall, dual console OBB SDF, and full-segment forearm-vs-thigh/knee
   * clearance, projecting rig.elbowPos back onto the exact 2-bone IK circle on every step so
   * bone lengths stay 100% rigid (zero forearm stretch / wrist dislocation!).
   */
  function enforceSingleArmClearance(rig, maxIter) {
    const s = rig.s;
    const sh = rig.shoulderPos;
    const el = rig.elbowPos;
    const wr = rig.wristPos;

    const isPulling = wr.y < 0.340;
    // Strict anatomical humerus elevation ceiling: pulling elbows NEVER flip over the shoulder!
    const maxElbowY = isPulling ? Math.min(sh.y - 0.018, 0.318) : Math.max(sh.y, wr.y) - 0.010;

    for (let iter = 0; iter < maxIter; iter++) {
      let pushed = false;
      // Track max (non-compounding) inward wall/console & thigh/knee pushes across sample points
      let maxInwardPushX = 0;
      let maxThighPushY = 0;
      let maxThighPushOutX = 0;
      let duckUnderConsole = false;
      let maxConsolePushMag = 0;
      let bestConsolePushX = 0;
      let bestConsolePushY = 0;
      let bestConsolePushZ = 0;

      // Forearm samples (elbow -> wrist)
      for (let k = 0; k <= 6; k++) {
        const t = k === 6 ? 0.90 : k * 0.16; // 0.00, 0.16, 0.32, 0.48, 0.64, 0.80, 0.90
        _pt.lerpVectors(el, wr, t);
        const armR = forearmRadiusAt(t);

        // (a) Inner monocoque tub wall clearance + exact sphere-vs-AABB console corridor clearance
        let maxWallX = wallInnerX(_pt.z) - armR - 0.0125;
        const conDy = _pt.y < 0.286 ? (0.286 - _pt.y) : (_pt.y > 0.382 ? _pt.y - 0.382 : 0);
        const conDz = _pt.z < 0.300 ? (0.300 - _pt.z) : (_pt.z > 0.558 ? _pt.z - 0.558 : 0);
        const conEffSq = armR * armR - conDy * conDy - conDz * conDz;
        let conLimitX = Infinity;
        if (conEffSq > 0) {
          conLimitX = consoleInboardX - Math.sqrt(conEffSq) - 0.0155;
          maxWallX = Math.min(maxWallX, conLimitX);
        }
        if (Math.abs(_pt.x) > maxWallX) {
          const excess = Math.abs(_pt.x) - maxWallX;
          const wPush = Math.min(1.6, 1 / Math.max(0.28, 1 - t));
          const deltaX = -Math.sign(_pt.x) * excess * wPush;
          if (Math.abs(deltaX) > Math.abs(maxInwardPushX)) maxInwardPushX = deltaX;
          // If a low pulling arm grazes the bottom of the side console (y >= 0.285), duck smoothly BELOW it!
          if (isPulling && Math.abs(_pt.x) > conLimitX && _pt.y < 0.335 && wr.y < 0.285) {
            duckUnderConsole = true;
          }
        }

        // (b) True Euclidean SDF clearance against BOTH side switch console 3D OBBs
        const minClear = armR + 0.008;
        for (let ci = 0; ci < 2; ci++) {
          const cf = consoleFrames[ci];
          if (!cf) continue;
          _localPt.copy(_pt).applyMatrix4(cf.inv);
          _closest.set(
            THREE.MathUtils.clamp(_localPt.x, -cHalfW, cHalfW),
            THREE.MathUtils.clamp(_localPt.y, -cHalfH, cHalfH),
            THREE.MathUtils.clamp(_localPt.z, cZMin, cZMax),
          );
          _localPush.subVectors(_localPt, _closest);
          const distSq = _localPush.lengthSq();
          if (distSq < minClear * minClear) {
            const dist = Math.sqrt(distSq);
            const pen = minClear - dist;
            const wPush = Math.min(1.8, 1 / Math.max(0.28, 1 - t));
            if (dist > 1e-4) {
              _localPush.divideScalar(dist);
              _rotMat.setFromMatrix4(cf.mat);
              _pushDir.copy(_localPush).applyMatrix3(_rotMat).normalize();
              _pushDir.addScaledVector(cf.norm, 0.45).normalize();
            } else {
              _pushDir.copy(cf.norm);
            }
            if (_pt.y < 0.315 && _pushDir.y > 0) {
              _pushDir.y = 0;
              if (_pushDir.lengthSq() > 1e-5) _pushDir.normalize();
            }
            const mag = pen * wPush;
            if (mag > maxConsolePushMag) {
              maxConsolePushMag = mag;
              bestConsolePushX = _pushDir.x * mag;
              bestConsolePushY = _pushDir.y * mag;
              bestConsolePushZ = _pushDir.z * mag;
            }
          }
        }

        // (c) Full-segment Forearm-vs-Thigh & Knee-Pad clearance (BOTH thighs ts in {-1, +1})!
        //     Pushes elbow OUTWARD into the open side pocket (+ modestly upward), NEVER flipping above shoulder!
        if (t <= 0.82 && _pt.z >= -0.02 && _pt.z <= 0.435) {
          const tRx = thighRxAt(_pt.z);
          const tCxAbs = thighCxAt(_pt.z);
          const yTop = thighTopAt(_pt.z);
          for (let ts = -1; ts <= 1; ts += 2) {
            const cx = ts * tCxAbs;
            const dx = Math.abs(_pt.x - cx);
            if (dx < tRx + armR) {
              const gx = Math.max(0, dx - tRx);
              const armV = Math.sqrt(Math.max(0, armR * armR - gx * gx));
              const flankT = THREE.MathUtils.clamp(gx / Math.max(1e-4, armR), 0, 1);
              if (flankT < 0.72) {
                const surfY = yTop * (1 - flankT * 0.10) + 0.212 * (flankT * 0.10);
                const minCenterY = surfY + armV + 0.009;
                if (_pt.y < minCenterY) {
                  const need = (minCenterY - _pt.y) / Math.max(0.32, 1 - t);
                  // Ipsilateral forearm pushes strongly outward into cockpit elbow pocket;
                  // midline-crossing forearm lifts smoothly over the lowered knee pad while staying outboard!
                  const ipsilateral = s * _pt.x >= 0.02;
                  const outShare = ipsilateral ? 0.85 : 0.35;
                  const upShare = ipsilateral ? 0.42 : 0.85;
                  if (need * outShare > maxThighPushOutX) maxThighPushOutX = need * outShare;
                  if (need * upShare > maxThighPushY) maxThighPushY = need * upShare;
                }
              }
            }
          }
        }
      }

      // Upper-arm samples (deltoid/bicep -> elbow) against tub wall
      for (let k = 1; k <= 3; k++) {
        const u = k * 0.28; // 0.28, 0.56, 0.84
        _pt.lerpVectors(sh, el, u);
        const armR = upperRadiusAt(u);
        const maxWallX = wallInnerX(_pt.z) - armR - 0.011;
        if (Math.abs(_pt.x) > maxWallX) {
          const excess = Math.abs(_pt.x) - maxWallX;
          const deltaX = -Math.sign(_pt.x) * excess * Math.min(1.5, 1 / Math.max(0.28, u));
          if (Math.abs(deltaX) > Math.abs(maxInwardPushX)) maxInwardPushX = deltaX;
        }
      }

      // Combine wall/corridor push & console OBB push cleanly (take worst X, never double-push!)
      let pushX = maxInwardPushX;
      if (Math.abs(bestConsolePushX) > Math.abs(pushX)) pushX = bestConsolePushX;
      if (Math.abs(pushX) > 1e-5) {
        el.x += pushX * 0.72;
        // Near the outer tub wall equator (|el.x| > 0.185), an inward-only X push is nearly radial and snaps back on
        // projection; add a tangent Y slide along the lower hemisphere so the elbow rotates cleanly off the wall!
        const mY = sh.y + rig._reach.y * rig._along;
        if (!duckUnderConsole && Math.abs(el.x) > 0.185 && Math.abs(el.y - mY) < rig._h * 0.70) {
          el.y += (isPulling ? -0.95 : (el.y >= mY ? 0.55 : -0.55)) * Math.abs(pushX);
        }
        pushed = true;
      } else if (maxThighPushOutX > 1e-5) {
        // Only push laterally outward into cockpit elbow pocket when wall/console isn't blocking!
        el.x += s * maxThighPushOutX * 0.75;
        pushed = true;
      }
      if (duckUnderConsole) {
        // Tuck pulling elbow cleanly into the lower outboard pocket underneath the side console (high enough to skim cleanly over thigh!)
        if (el.y > 0.280) el.y = Math.max(0.278, el.y - 0.022);
        pushed = true;
      } else if (maxThighPushY > 1e-5) {
        el.y += maxThighPushY * 0.75;
        pushed = true;
      }
      if (maxConsolePushMag > 1e-5) {
        el.y += bestConsolePushY * 0.72;
        el.z += bestConsolePushZ * 0.72;
        pushed = true;
      }

      // (d) Raised lap-belt buckle clearance floor (el.y >= 0.248!) + anatomical humerus elevation ceiling
      const thighT = THREE.MathUtils.clamp((0.112 - Math.abs(el.x)) / 0.020, 0, 1);
      const minElbowY = 0.248 + thighT * 0.022;
      if (el.y < minElbowY) {
        el.y = minElbowY;
        pushed = true;
      }
      if (el.y > maxElbowY) {
        el.y = maxElbowY;
        // Bias gently outward ONLY when wall/console isn't blocking!
        if (Math.abs(pushX) < 1e-4) el.x += s * 0.018;
        pushed = true;
      }
      if (s * el.x < 0.070) {
        el.x = s * 0.070;
        pushed = true;
      }

      if (!pushed) break;
      projectElbowToCircle(rig);
    }
  }

  const wristRelX = wristLocalX - gripX;
  const wristRelY = wristLocalY - gripY;
  const wristRelZ = wristLocalZ - gripZ;

  /**
   * Compute authentic hand-over-hand re-grip pose in `wheelRig` space with true physical
   * butterfly-wheel handle parity across upright (0/360 deg) and inverted (180 deg) half-turns.
   * Writes position to `rig.handPosWheel` and scalar lift/fingerOpen/handRoll/phase on `rig` (zero allocs!).
   */
  function solveHandWheelPose(rig, signedRimAngle) {
    const s = rig.s;
    const absAng = Math.abs(signedRimAngle);
    if (absAng < 1e-6) {
      rig.handPosWheel.set(s * gripX, gripY, gripZ);
      rig.handRoll = 0;
      rig.lift = 0;
      rig.fingerOpen = 0;
      rig.phase = "planted";
      return;
    }

    const turnDir = signedRimAngle >= 0 ? 1 : -1;
    // Track exact half-turn index & parity so both upright (0/360 deg) AND inverted (180 deg)
    // sculpted black suede handles at physical (±gripX, gripY = -0.022) are gripped dead-center!
    const halfTurn = Math.floor(absAng / Math.PI);
    const phi = absAng - halfTurn * Math.PI;
    const cycleParity = (halfTurn & 1) === 0 ? 1 : -1;
    const baseAngle = turnDir * halfTurn * Math.PI;
    const fullAngle = turnDir * absAng;

    // Physical wheel-local handle side (+1 = Handle L, -1 = Handle R) that hand `s` holds at phi = 0
    const startHandleSign = s * cycleParity;
    const endHandleSign = -startHandleSign;
    const isPullHand = s === turnDir;

    if (isPullHand) {
      // PULLING HAND (Left hand on Left turn; Right hand on Right turn):
      //   [0, 98 deg]:    Planted dead-center on its physical suede handle
      //   [98, 132 deg]:  Beat 1 — opens fingers/thumb, lifts 7.0 cm aft & outboard out of shadow
      //                   with unmistakable daylight outside the rim, and catches the real incoming
      //                   opposite suede handle!
      //   [132, 180 deg]: Planted firmly on the real incoming suede handle all the way into 180 deg!
      // On even half-turns, land squarely in the clean middle of the suede bar (-0.006, only
      // 1.6 cm from gripY = -0.022), clear of both upper buttons and the pushing hand on the 12:00 arch,
      // settling seamlessly onto exact gripY (-0.022) by 155 deg.
      const landPhysY = cycleParity > 0 ? -0.006 : gripY;
      const rollStart = -turnDir * (PHI_PULL_START * 0.90);
      // Match true incoming handle tangent on touchdown (unwinding smoothly to 0 at 180 deg)
      const rollLand = turnDir * (Math.PI - PHI_PULL_LAND) * 0.62;

      if (phi <= PHI_PULL_START) {
        setPhysicalWheelPos(rig.handPosWheel, startHandleSign * gripX, gripY, gripZ, fullAngle);
        rig.handRoll = -turnDir * (phi * 0.90);
        rig.lift = 0;
        rig.fingerOpen = 0;
        rig.phase = "planted";
      } else if (phi < PHI_PULL_LAND) {
        const u = (phi - PHI_PULL_START) / (PHI_PULL_LAND - PHI_PULL_START);
        const e = smoothstep3(u);
        setPhysicalWheelPos(_pStart, startHandleSign * gripX, gripY, gripZ, baseAngle + turnDir * PHI_PULL_START);
        setPhysicalWheelPos(_pLand, endHandleSign * gripX, landPhysY, gripZ, baseAngle + turnDir * PHI_PULL_LAND);
        rig.handPosWheel.lerpVectors(_pStart, _pLand, e);

        const arc = Math.sin(Math.PI * u);
        const arcWide = Math.pow(arc, 0.80);
        // Lift briskly into bright cockpit daylight & sweep cleanly OUTSIDE the wheel silhouette (|x| <= 0.160)!
        rig.handPosWheel.x += s * 0.145 * arc * (1 - 0.22 * u);
        rig.handPosWheel.x = THREE.MathUtils.clamp(rig.handPosWheel.x, -0.160, 0.160);
        rig.handPosWheel.y += 0.038 * arc;
        rig.handPosWheel.z -= 0.070 * arcWide;

        rig.handRoll = THREE.MathUtils.lerp(rollStart, rollLand, e);
        rig.lift = arcWide;
        rig.fingerOpen = Math.sin(Math.PI * Math.pow(u, 0.88));
        rig.phase = "regrip_pull_lift";
      } else {
        const v = (phi - PHI_PULL_LAND) / (Math.PI - PHI_PULL_LAND);
        const settleT = smoothstep3(Math.min(1, v / 0.58));
        const physLy = THREE.MathUtils.lerp(landPhysY, gripY, settleT);
        setPhysicalWheelPos(rig.handPosWheel, endHandleSign * gripX, physLy, gripZ, fullAngle);
        rig.handRoll = THREE.MathUtils.lerp(rollLand, 0, smoothstep3(v));
        rig.lift = 0;
        rig.fingerOpen = 0;
        rig.phase = "regrip_pull_planted";
      }
    } else {
      // PUSHING HAND (Right hand on Left turn; Left hand on Right turn):
      //   [0, 136 deg]:   Stays 100% planted pushing over top (sliding cleanly along the outer rim arch
      //                   from 100 -> 136 deg onto the solid button-free chin/brow bar at ~12:00 so the
      //                   real suede handle is wide open for the pulling hand at 132 deg — 4 deg dual-grip!).
      //   [136, 175 deg]: Beat 2 — opens fingers/thumb, lifts 7.2 cm aft & high over upper-outer quadrant
      //                   well clear of rotary dials/OLED, descending outboard onto opposite suede handle!
      //   [175, 180 deg]: Locked solidly onto the real opposite physical suede handle!
      const rollPushEnd = -turnDir * (PHI_PUSH_RELEASE * 0.84);
      const remAtEnd = Math.PI - PHI_PUSH_END;
      const rollCatchEnd = -turnDir * (remAtEnd * 0.90);

      if (phi <= PHI_PUSH_RELEASE) {
        if (phi <= PHI_PUSH_SLIDE_START) {
          setPhysicalWheelPos(rig.handPosWheel, startHandleSign * gripX, gripY, gripZ, fullAngle);
          rig.handRoll = -turnDir * (phi * 0.90);
        } else {
          const slideT = smoothstep3((phi - PHI_PUSH_SLIDE_START) / (PHI_PUSH_RELEASE - PHI_PUSH_SLIDE_START));
          evalRimSlide(_pTmp, startHandleSign, gripX, gripY, cycleParity, slideT, wheelGrip);
          setPhysicalWheelPos(rig.handPosWheel, _pTmp.x, _pTmp.y, gripZ, fullAngle);
          const rollScale = THREE.MathUtils.lerp(0.90, 0.84, slideT);
          rig.handRoll = -turnDir * (phi * rollScale);
        }
        rig.lift = 0;
        rig.fingerOpen = 0;
        rig.phase = "planted";
      } else if (phi < PHI_PUSH_END) {
        const v = (phi - PHI_PUSH_RELEASE) / (PHI_PUSH_END - PHI_PUSH_RELEASE);
        const e = smoothstep3(v);
        evalRimSlide(_pTmp, startHandleSign, gripX, gripY, cycleParity, 1, wheelGrip);
        setPhysicalWheelPos(_pStart, _pTmp.x, _pTmp.y, gripZ, baseAngle + turnDir * PHI_PUSH_RELEASE);
        setPhysicalWheelPos(_pLand, endHandleSign * gripX, gripY, gripZ, baseAngle + turnDir * PHI_PUSH_END);
        rig.handPosWheel.lerpVectors(_pStart, _pLand, e);

        const arc = Math.sin(Math.PI * v);
        const arcWide = Math.pow(arc, 0.80);
        // Lift 7.2 cm aft & high over upper-outer quadrant, guiding outboard around the incoming suede handle!
        rig.handPosWheel.x += s * 0.052 * arc * (0.45 + 0.55 * v);
        rig.handPosWheel.x = THREE.MathUtils.clamp(rig.handPosWheel.x, -0.166, 0.166);
        rig.handPosWheel.y += 0.038 * arc;
        rig.handPosWheel.z -= 0.072 * arcWide;

        rig.handRoll = THREE.MathUtils.lerp(rollPushEnd, rollCatchEnd, e);
        rig.lift = arcWide;
        rig.fingerOpen = Math.sin(Math.PI * Math.pow(v, 0.88));
        rig.phase = "regrip_push_lift";
      } else {
        const w = (phi - PHI_PUSH_END) / Math.max(1e-5, Math.PI - PHI_PUSH_END);
        setPhysicalWheelPos(rig.handPosWheel, endHandleSign * gripX, gripY, gripZ, fullAngle);
        rig.handRoll = THREE.MathUtils.lerp(rollCatchEnd, 0, smoothstep3(w));
        rig.lift = 0;
        rig.fingerOpen = 0;
        rig.phase = "regrip_push_planted";
      }
    }
  }

  /**
   * Solve real-time hand-over-hand re-grip + articulated finger unclamp +
   * collision-constrained 2-bone analytical IK + forward-only clavicle protraction +
   * 2-arm crossover separation + unfrozen humeral axial rotation + distributed
   * radioulnar pronation/supination + live biomechanical telemetry (zero allocs!).
   */
  let livingT = 0;
  const thumb = [0, 0];
  function update({
    visible = true,
    rimAngle,
    latG = 0,
    lonG = 0,
    rackKick = 0,
    shiftPullSide = 0,
    shiftPullEnv = 0,
    dt = 0,
  } = {}) {
    armsGroup.visible = visible;
    if (!visible) return;

    const wScale = wheelRig.scale.x;
    const wQuat = wheelRig.quaternion;
    const sQuat = steerWheel.quaternion;
    const wPos = wheelRig.position;
    _invSteerQuat.copy(sQuat).invert();

    // Unwrapped signed steering wheel angle (+ = LEFT turn / CCW from driver POV)
    const signedRimAngle = Number.isFinite(rimAngle) ? rimAngle : -steerWheel.rotation.z;

    // Smooth live G-force & kerb rack-kick telemetry (strictly 0 when inputs are 0!)
    const tLatG = Number.isFinite(latG) ? latG : 0;
    const tLonG = Number.isFinite(lonG) ? lonG : 0;
    const tKick = Number.isFinite(rackKick) ? rackKick : 0;
    const tDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0;
    livingT += tDt;
    if (tDt > 1e-4) {
      const gAlpha = 1 - Math.exp(-10 * tDt);
      smoothLatG += (tLatG - smoothLatG) * gAlpha;
      smoothLonG += (tLonG - smoothLonG) * gAlpha;
      const kAlpha = 1 - Math.exp(-26 * tDt);
      smoothKick += (tKick - smoothKick) * kAlpha;
    } else {
      smoothLatG = tLatG;
      smoothLonG = tLonG;
      smoothKick = tKick;
    }
    const gShX = THREE.MathUtils.clamp(-smoothLatG * 0.0022, -0.007, 0.007);
    const gShZ = THREE.MathUtils.clamp(-smoothLonG * 0.0028, -0.006, 0.008);
    const brakeBrace = THREE.MathUtils.clamp((-smoothLonG - 0.5) / 2.5, 0, 1);
    const kickLagY = THREE.MathUtils.clamp(-(tKick - smoothKick) * 0.06 - smoothKick * 0.04, -0.002, 0.002);

    // -----------------------------------------------------------------------
    // PASS 1: Solve each hand's re-grip pose & finger articulation, exact wrist
    //         socket alignment, forward-only clavicle protraction, steering-aware
    //         elbow pole & rigid 2-bone IK circle SDF clearance
    // -----------------------------------------------------------------------
    for (let i = 0; i < arms.length; i++) {
      const rig = arms[i];
      const { s, shoulderBase, handPivot, gripFingersPivot, thumbPivot, shiftFingerPivot } = rig;

      // 1a. Solve hand position, roll, lift & finger unclamp in wheelRig space
      solveHandWheelPose(rig, signedRimAngle);

      // 1b. Ergonomic hand orientation in wheelRig space (0.000 deg change at 0 deg!):
      //     - Z-roll aligns palm tangentially with the wheel handle (`rig.handRoll`)
      //     - Gentle ergonomic yaw/pitch compliance around the palm center (<= 16 deg) tracks
      //       the approaching forearm as the hand sweeps toward 12:00 / 6:00, eliminating the
      //       48-deg hard wrist kink while keeping the palm 0.0 mm centered on the suede handle!
      //     - Subtle dorsal extension pitch during mid-air lift (`rig.lift`) clears rim & dials naturally
      const dHomeX = (s * gripX - rig.handPosWheel.x) * s; // > 0 as hand sweeps inboard toward centerline!
      const dHomeY = rig.handPosWheel.y - gripY;           // > 0 at 12:00, < 0 at 6:00
      const ergYaw = -s * THREE.MathUtils.clamp(dHomeX * 1.45, -0.08, 0.28);
      const ergPitch = THREE.MathUtils.clamp(-dHomeY * 1.35, -0.24, 0.16) - 0.24 * rig.lift;
      _rollQuat.setFromAxisAngle(_Z_AXIS, rig.handRoll);
      _pitchQuat.setFromAxisAngle(_X_AXIS, ergPitch);
      _yawQuat.setFromAxisAngle(_Y_AXIS, ergYaw);
      _handWheelQuat.multiplyQuaternions(_yawQuat, _pitchQuat).multiply(_rollQuat);

      // Place articulated handPivot cleanly inside steerWheel (undoing steerWheel.quaternion!)
      handPivot.position.copy(rig.handPosWheel).applyQuaternion(_invSteerQuat);
      handPivot.quaternion.multiplyQuaternions(_invSteerQuat, _handWheelQuat);

      // Articulate unmistakable open-hand finger & thumb release during lift; paddle pull ONLY when planted!
      const fOpen = rig.fingerOpen;
      if (gripFingersPivot) {
        gripFingersPivot.rotation.set(0, s * fOpen * 0.72, 0);
      }
      if (thumbPivot) {
        // Never quite still, as measured; reaches for a button only while the wheel is nearly straight
        const calm = livingT > 0 ? 1 - Math.min(1, fOpen * 4) : 0, straight = THREE.MathUtils.clamp(1.5 - Math.abs(signedRimAngle) * 6, 0, 1);
        if (calm > 0) thumbAt(livingT, s, thumb); else thumb[0] = thumb[1] = 0;
        const along = (thumb[0] - 0.28 * thumb[1] * (1 - straight)) * calm;
        thumbPivot.rotation.set(-fOpen * 0.16, s * (fOpen * 0.46 + 0.10 * thumb[1] * straight * calm), -s * (fOpen * 0.26 - along));
      }
      if (shiftFingerPivot) {
        const paddlePull = rig.lift < 0.15 && s === shiftPullSide ? shiftPullEnv : 0;
        shiftFingerPivot.rotation.set(0, s * fOpen * 0.62 - s * paddlePull * 0.28, 0);
      }

      // 1c. Exact car-space wrist socket position & orientation locked 0.00 mm to handPivot heel!
      _pTmp.set(s * wristRelX, wristRelY, wristRelZ).applyQuaternion(_handWheelQuat).add(rig.handPosWheel);
      _wristPos.copy(_pTmp).multiplyScalar(wScale).applyQuaternion(wQuat).add(wPos);
      rig.wristPos.copy(_wristPos);

      _handCarQuat.multiplyQuaternions(wQuat, _handWheelQuat);
      const cosRoll = Math.cos(rig.handRoll);
      _wristZ.set(-s * 0.14 * cosRoll, 0.26 * cosRoll + 0.04, 0.955).normalize().applyQuaternion(_handCarQuat).normalize();
      _wristY.set(s * 0.34, 0.94, 0).normalize().applyQuaternion(_handCarQuat);
      _wristY.addScaledVector(_wristZ, -_wristY.dot(_wristZ)).normalize();
      _wristX.crossVectors(_wristY, _wristZ).normalize();
      _wristY.crossVectors(_wristZ, _wristX).normalize();
      _wristMat.makeBasis(_wristX, _wristY, _wristZ);
      rig._wristQuat.setFromRotationMatrix(_wristMat);
      rig._wristY.copy(_wristY);

      // 2. Anatomical scapular protraction capped cleanly aft of camlock (z <= -0.008)
      //    + gentle seatback retraction during low pull OR mid-air hand lift (keeps elbowDeg >= 120 deg!)
      const across = THREE.MathUtils.clamp((-s * _wristPos.x) / 0.14, 0, 1);
      const high = THREE.MathUtils.clamp((_wristPos.y - 0.335) / 0.145, 0, 1);
      const reachDemand = THREE.MathUtils.clamp(
        Math.max(high * 0.85, across * 0.95, (high + across) * 0.62),
        0,
        1,
      );
      const lowPull = THREE.MathUtils.clamp((0.305 - _wristPos.y) / 0.080, 0, 1)
        * THREE.MathUtils.clamp((s * _wristPos.x) / 0.070, 0, 1);
      _shPos.copy(shoulderBase);
      _shPos.z += reachDemand * 0.072 - lowPull * 0.026 - rig.lift * 0.036 + gShZ;
      _shPos.x += -s * reachDemand * 0.056 - s * rig.lift * 0.016 + gShX;
      _shPos.y += high * 0.022 + rig.lift * 0.010;
      // Keep shoulder strictly inboard of carbon tub wall (allowing athletic deltoid radius!)
      const shMaxX = wallInnerX(_shPos.z) - 0.056;
      _shPos.x = THREE.MathUtils.clamp(_shPos.x, -shMaxX, shMaxX);
      rig.shoulderPos.copy(_shPos);

      // 3. Analytical 2-bone IK circle & steering-aware elbow pole
      computeCircle(rig);
      const lowHand = THREE.MathUtils.clamp((0.305 - _wristPos.y) / 0.09, 0, 1);
      const highHand = THREE.MathUtils.clamp((_wristPos.y - 0.345) / 0.135, 0, 1);
      const droop = smoothstep3((0.356 - _wristPos.y) / 0.06); // the lower hand takes its elbow out beside the thigh, bit by bit
      _pole.set(
        // Tucked in front of the body: in a real cockpit the forearms point almost straight down (onboard-motion.js)
        s * (-0.26 + 0.26 * highHand + (0.20 - 0.42 * droop) * across - 0.08 * lowHand + 0.58 * droop - rig.lift * 0.14 - brakeBrace * 0.075),
        -0.93 + 0.38 * highHand - 0.06 * lowHand - rig.lift * 0.08 - brakeBrace * 0.045,
        -0.16 - 0.08 * highHand,
      );
      _pole.addScaledVector(rig._reach, -_pole.dot(rig._reach));
      if (_pole.lengthSq() < 1e-5) _pole.set(0, -1, 0);
      _pole.normalize();

      // Initial analytical elbow position on the rigid 2-bone IK circle (+ subtle kerb vibration lag)
      rig.elbowPos.copy(rig.shoulderPos).addScaledVector(rig._reach, rig._along).addScaledVector(_pole, rig._h);
      if (kickLagY !== 0) {
        rig.elbowPos.y += kickLagY;
        projectElbowToCircle(rig);
      }

      // 4. 10-iteration rigid IK-circle SDF clearance projection (tub wall, consoles, thighs)
      enforceSingleArmClearance(rig, 10);

      // If a tight extreme-lock circle still slightly grazes tub wall or floor, apply <= 4 mm
      // shoulder micro-give inboard/upward and re-solve the exact 2-bone circle (ZERO unprojected clamp!)
      let wallOvershoot = 0;
      let floorOvershoot = 0;
      for (let k = 0; k <= 4; k++) {
        const t = k * 0.22;
        _pt.lerpVectors(rig.elbowPos, rig.wristPos, t);
        const maxWX = wallInnerX(_pt.z) - forearmRadiusAt(t) - 0.008;
        if (Math.abs(_pt.x) > maxWX) wallOvershoot = Math.max(wallOvershoot, Math.abs(_pt.x) - maxWX);
      }
      const minEY = Math.abs(rig.elbowPos.x) < 0.114 ? 0.270 : 0.248;
      if (rig.elbowPos.y < minEY) floorOvershoot = minEY - rig.elbowPos.y;
      if (wallOvershoot > 1e-4 || floorOvershoot > 1e-4) {
        rig.shoulderPos.x -= s * Math.min(0.004, wallOvershoot);
        rig.shoulderPos.z -= Math.min(0.004, wallOvershoot);
        rig.shoulderPos.y += Math.min(0.004, floorOvershoot);
        const shMaxX2 = wallInnerX(rig.shoulderPos.z) - 0.056;
        rig.shoulderPos.x = THREE.MathUtils.clamp(rig.shoulderPos.x, -shMaxX2, shMaxX2);
        computeCircle(rig);
        projectElbowToCircle(rig);
        enforceSingleArmClearance(rig, 4);
      }
    }

    // -----------------------------------------------------------------------
    // PASS 2: Dedicated 2-Arm Crossover Separation Pass (>= 10.5 cm daylight!)
    //         Separates crossing forearms smoothly along their rigid IK circles
    //         and re-verifies tub-wall & console SDF clearance on both arms.
    // -----------------------------------------------------------------------
    const MIN_ARM_SEP = 0.114;
    const rigR = arms[0]; // s = -1 (right)
    const rigL = arms[1]; // s = +1 (left)
    for (let cIter = 0; cIter < 6; cIter++) {
      const distSq = closestSegmentPoints(
        rigL.elbowPos, rigL.wristPos,
        rigR.elbowPos, rigR.wristPos,
        _pL, _pR,
      );
      if (distSq >= MIN_ARM_SEP * MIN_ARM_SEP) break;

      const dist = Math.sqrt(distSq);
      const pen = MIN_ARM_SEP - dist;
      const tL = _segParams[0];
      const tR = _segParams[1];

      // Higher (pushing) arm lifts smoothly over the lower (pulling) arm
      const leftHigher = (_pL.y > _pR.y + 1e-3) || (Math.abs(_pL.y - _pR.y) <= 1e-3 && rigL.wristPos.y >= rigR.wristPos.y);
      const highRig = leftHigher ? rigL : rigR;
      const lowRig = leftHigher ? rigR : rigL;
      const pHigh = leftHigher ? _pL : _pR;
      const pLow = leftHigher ? _pR : _pL;
      const tHigh = leftHigher ? tL : tR;
      const tLow = leftHigher ? tR : tL;

      if (dist > 1e-4) {
        _sepDir.subVectors(pHigh, pLow).divideScalar(dist);
        _sepDir.y = Math.max(0.65, _sepDir.y + 0.55);
        _sepDir.normalize();
      } else {
        _sepDir.set(0, 1, 0);
      }

      const pushHigh = pen * 0.68 / Math.max(0.32, 1 - tHigh);
      const pushLow = pen * 0.36 / Math.max(0.32, 1 - tLow);

      highRig.elbowPos.addScaledVector(_sepDir, pushHigh);
      projectElbowToCircle(highRig);
      enforceSingleArmClearance(highRig, 3);

      lowRig.elbowPos.addScaledVector(_sepDir, -pushLow);
      lowRig.elbowPos.x += lowRig.s * pushLow * 0.22;
      projectElbowToCircle(lowRig);
      enforceSingleArmClearance(lowRig, 4);
    }

    // -----------------------------------------------------------------------
    // PASS 3: Solve 5-bone human skeleton rotations with unfrozen humeral
    //         axial rotation, parallel-transported elbow hinge, canonicalized
    //         quaternions, distributed 36%->86%->100% twist & shift twitch!
    // -----------------------------------------------------------------------
    for (let i = 0; i < arms.length; i++) {
      const rig = arms[i];
      const { s, bUpper, bFore, bTwist1, bTwist2, bWrist } = rig;
      _shPos.copy(rig.shoulderPos);
      _elbow.copy(rig.elbowPos);
      _wristPos.copy(rig.wristPos);

      // Upper arm axis (+Z from shoulder -> elbow) & forearm axis (+Z from elbow -> wrist)
      _axisZ.subVectors(_elbow, _shPos).normalize();
      _foreDir.subVectors(_wristPos, _elbow).normalize();

      // Unfrozen anatomical humeral axial rotation:
      //   Build neutral dorsal reference frame (_refX, _refY, _axisZ), measure both:
      //     (a) target wrist dorsal roll around _axisZ (deltaRoll), and
      //     (b) true anatomical elbow bend-plane (_bendY pointing into antecubital crook).
      //   Shoulder internal/external rotation absorbs ~48% of the wrist turn (aligned cleanly
      //   with the elbow bend-plane on pushing/neutral arms, and externally rotating cleanly
      //   on pulling arms without 180-deg flip!), keeping radioulnar twist inside +/-75 deg!
      _upDir.set(s * 0.18, 0.98, 0);
      _refY.copy(_upDir).addScaledVector(_axisZ, -_upDir.dot(_axisZ));
      if (_refY.lengthSq() < 1e-5) _refY.set(0, 1, 0).addScaledVector(_axisZ, -_axisZ.y);
      _refY.normalize();
      _refX.crossVectors(_refY, _axisZ).normalize();
      _refY.crossVectors(_axisZ, _refX).normalize();

      _wProjY.copy(rig._wristY).addScaledVector(_axisZ, -rig._wristY.dot(_axisZ));
      let deltaRoll = 0;
      if (_wProjY.lengthSq() > 1e-5) {
        _wProjY.normalize();
        deltaRoll = Math.atan2(_wProjY.dot(_refX), _wProjY.dot(_refY));
      }

      // Compute elbow bend-plane angle around _axisZ (well-conditioned since elbowDeg is 113..142 deg)
      _bendY.copy(_foreDir).addScaledVector(_axisZ, -_foreDir.dot(_axisZ));
      let humeralRoll = THREE.MathUtils.clamp(deltaRoll * 0.60, -1.44, 1.44);
      if (_bendY.lengthSq() > 1e-4) {
        _bendY.normalize();
        const bendRoll = Math.atan2(_bendY.dot(_refX), _bendY.dot(_refY));
        // Blend strongly toward anatomical elbow bend-plane whenever it agrees in direction with wrist roll
        // (neutral & pushing arms), while preventing sign-flipping on deep pulling arms!
        const angDiff = Math.abs(bendRoll - humeralRoll);
        if (angDiff < 0.95) {
          const blend = 1 - angDiff / 0.95;
          humeralRoll = THREE.MathUtils.lerp(humeralRoll, THREE.MathUtils.clamp(bendRoll, -1.44, 1.44), blend * 0.45);
        }
      }

      const cr = Math.cos(humeralRoll);
      const sr = Math.sin(humeralRoll);
      _axisY.copy(_refY).multiplyScalar(cr).addScaledVector(_refX, sr).normalize();
      _axisX.crossVectors(_axisY, _axisZ).normalize();
      _axisY.crossVectors(_axisZ, _axisX).normalize();
      _basis.makeBasis(_axisX, _axisY, _axisZ);
      _upperQuat.setFromRotationMatrix(_basis);
      if (rig.sleeveBend) {
        const bx = _foreDir.dot(_axisX), by = _foreDir.dot(_axisY), across = Math.hypot(bx, by);
        const k = across > 1e-4 ? Math.atan2(across, _foreDir.dot(_axisZ)) / across : 0;
        rig.sleeveBend.set(bx * k, by * k, HUMERUS_LEN);
      }

      // Forearm base orientation (+Z from elbow -> wrist, 0.00 deg axial twist across elbow hinge!)
      _axisY.addScaledVector(_foreDir, -_axisY.dot(_foreDir));
      if (_axisY.lengthSq() < 1e-5) _axisY.set(0, 1, 0).addScaledVector(_foreDir, -_foreDir.y);
      _axisY.normalize();
      _axisX.crossVectors(_axisY, _foreDir).normalize();
      _axisY.crossVectors(_foreDir, _axisX).normalize();
      _basis.makeBasis(_axisX, _axisY, _foreDir);
      _foreBaseQuat.setFromRotationMatrix(_basis);

      // Extract axial pronation/supination twist angle from forearm base -> target wrist orientation!
      // Canonicalize _relQuat to positive hemisphere BEFORE extracting twist (fixes double-cover bug!)
      _invFore.copy(_foreBaseQuat).invert();
      _relQuat.multiplyQuaternions(_invFore, rig._wristQuat);
      if (_relQuat.w < 0) _relQuat.set(-_relQuat.x, -_relQuat.y, -_relQuat.z, -_relQuat.w);

      const tz = _relQuat.z;
      const tw = _relQuat.w;
      const tLen = Math.hypot(tz, tw);
      let twistAngle = 0;
      if (tLen > 1e-5) {
        twistAngle = 2 * Math.atan2(tz / tLen, tw / tLen);
        if (twistAngle > Math.PI) twistAngle -= Math.PI * 2;
        if (twistAngle < -Math.PI) twistAngle += Math.PI * 2;
        twistAngle = THREE.MathUtils.clamp(twistAngle, -1.85, 1.85);
      }

      // Apply exact bone transforms in local parent spaces (rigid bone lengths -> foreScale ~ 1.000!)
      bUpper.position.copy(_shPos);
      bUpper.quaternion.copy(_upperQuat);
      const actualForeLen = _elbow.distanceTo(_wristPos);
      const foreScale = THREE.MathUtils.clamp(actualForeLen / FOREARM_LEN, 0.99, 1.01);

      _invUpper.copy(_upperQuat).invert();
      bFore.position.set(0, 0, _shPos.distanceTo(_elbow));
      bFore.quaternion.multiplyQuaternions(_invUpper, _foreBaseQuat);
      bFore.scale.set(1, 1, foreScale);

      // Distribute radioulnar pronation/supination smoothly: 0% -> 36% (bTwist1) -> 86% (bTwist2) -> 100% (bWrist)!
      bTwist1.quaternion.setFromAxisAngle(_Z_AXIS, twistAngle * 0.36);
      bTwist2.quaternion.setFromAxisAngle(_Z_AXIS, twistAngle * 0.50); // 0.36 + 0.50 = 0.86 cumulative!

      // bWrist carries remaining 14% twist + natural low-deviation wrist flexion/ulnar deviation
      _twistQuat.setFromAxisAngle(_Z_AXIS, twistAngle * 0.86);
      _invParent.multiplyQuaternions(_foreBaseQuat, _twistQuat).invert();
      _swingQuat.multiplyQuaternions(_invParent, rig._wristQuat);
      // Canonicalize _swingQuat to positive hemisphere BEFORE extracting wHalfAng (fixes double-cover bug!)
      if (_swingQuat.w < 0) _swingQuat.set(-_swingQuat.x, -_swingQuat.y, -_swingQuat.z, -_swingQuat.w);

      const wHalfAng = Math.acos(THREE.MathUtils.clamp(_swingQuat.w, -1, 1));
      if (wHalfAng > 0.42) {
        _tmpQuat.identity().slerp(_swingQuat, 0.42 / wHalfAng);
        bWrist.quaternion.copy(_tmpQuat);
      } else {
        bWrist.quaternion.copy(_swingQuat);
      }

      // Crisp 0.032 rad (~1.8 deg) dorsal wrist extension micro-twitch synced to 110 ms shift paddle pull (planted only!)
      if (rig.lift < 0.15 && s === shiftPullSide && shiftPullEnv > 0) {
        _tmpQuat.setFromAxisAngle(_Y_AXIS, s * 0.032 * shiftPullEnv);
        bWrist.quaternion.multiply(_tmpQuat);
      }
    }
  }

  return {
    armsGroup,
    arms,
    shiftFingers,
    stitchMat,
    update,
    wristLocal: { x: wristLocalX, y: wristLocalY, z: wristLocalZ },
  };
}
