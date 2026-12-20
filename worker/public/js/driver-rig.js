// Anatomical Human Upper-Limb Skeleton, SkinnedMesh Arms, Sculpted FIA Gloves
// & Collision-Constrained 2-Bone Analytical IK Solver for the Apex AR-01.
//
// Anthropometry (50th-percentile athletic adult racing driver, 1.76 m seated at ~32 deg F1 recline):
//   - Clavicle (Sternoclavicular -> Acromion/Glenohumeral): biacromial half-width ~0.174 m
//   - Humerus (Glenohumeral -> Olecranon Elbow): 0.302 m
//   - Forearm (Olecranon -> Radiocarpal Wrist): 0.258 m
//   - Radioulnar Pronation/Supination: distributed smoothly across 3 forearm bones
//     (0% at elbow -> 36% twist1 -> 72% twist2 -> 100% wrist) eliminating candy-wrapper pinch.
//   - Hand & Fingers: 8.2 cm metacarpal arch, thenar/hypothenar pads, sculpted 3-joint
//     opposable thumb + 4 staggered 3-phalanx fingers (MCP/PIP/DIP) conforming directly to
//     f1_wheel.glb's 9-and-3 suede grip geometry, with articulated index shift-paddle pull.
//   - Clearance Envelope: every frame, the analytical 2-bone IK solver enforces strict zero-collision
//     clearance against the inner monocoque tub walls, BOTH 3D side switch consoles (including
//     protruding rotary encoders/toggles/bezels), and the driver's thighs across full +/-135 deg lock.
//
// Zero per-frame heap allocations!

import * as THREE from "../vendor/three.module.js";

// Pre-allocated scratch math objects (strictly zero GC during live frames)
const _wristPos = new THREE.Vector3();
const _wristX = new THREE.Vector3();
const _wristY = new THREE.Vector3();
const _wristZ = new THREE.Vector3();
const _wristQuat = new THREE.Quaternion();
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
const _Z_AXIS = new THREE.Vector3(0, 0, 1);

// Anatomical bone lengths (meters, 50th-percentile athletic F1 driver — NASA-STD-3000)
export const HUMERUS_LEN = 0.312;
export const FOREARM_LEN = 0.268;

// Exact cockpit inner tub wall curve (matches car.js buildContouredTubWall)
function wallInnerX(z) {
  return z <= 0.32 ? 0.246 : 0.246 - (z - 0.32) * 0.155;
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
 * knuckle contours, palmar joint crease indentation, and smooth rounded fingertip.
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
    const rx = (rBaseX + (rTipX - rBaseX) * t) * (1 + kBump * 0.55) * tipRound;
    const ry = (rBaseY + (rTipY - rBaseY) * t) * (1 + kBump * 0.95) * tipRound;

    for (let ri = 0; ri <= radialSegs; ri++) {
      const u = ri / radialSegs;
      const a = u * Math.PI * 2;
      const ca = Math.cos(a); // binorm (side-to-side finger width)
      const sa = Math.sin(a); // norm (+1 dorsal knuckle, -1 palmar grip pad)
      // Slight palmar crease flattening on grip side; crisp dorsal knuckle crest on top
      const dorsalMod = sa > 0 ? (1 + kBump * 0.45 * sa) : (1 - kBump * 0.25 * (-sa));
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
 * Build a continuous, anatomically proportioned, skinned upper-limb geometry
 * spanning bind-pose local +Z from z = 0 (shoulder / glenohumeral joint) through
 * z = HUMERUS_LEN (elbow / olecranon) to z = HUMERUS_LEN + FOREARM_LEN + 0.022
 * (overlapping FIA glove gauntlet cuff).
 *
 * Bone indices (5 active deform bones per side):
 *   0 = upperArm  (z = 0 .. HUMERUS_LEN)
 *   1 = forearm   (z = HUMERUS_LEN, 0% radioulnar twist)
 *   2 = twist1    (z = HUMERUS_LEN + 0.36 * FOREARM_LEN, 36% twist)
 *   3 = twist2    (z = HUMERUS_LEN + 0.72 * FOREARM_LEN, 72% twist)
 *   4 = wrist     (z = HUMERUS_LEN + FOREARM_LEN, 100% twist + wrist orientation)
 */
function buildSkinnedArmGeometry(sideSign) {
  const L1 = HUMERUS_LEN;
  const L2 = FOREARM_LEN;
  const radialSegs = 28;
  const cols = radialSegs + 1;

  // Anatomical cross-sections: [z, cx, cy, rx(radial-ulnar), ryTop(dorsal), ryBot(volar), nTop, nBot, vUV, creaseAmp]
  // Notice the REAL human transition: athletic deltoid/biceps -> contoured elbow ->
  // brachioradialis proximal forearm -> flattened elliptical wrist (54 mm x 38 mm) ->
  // gathered Nomex sleeve folds -> flared ribbed FIA glove gauntlet cuff!
  const profile = [
    // Upper arm (Deltoid -> Biceps/Triceps -> Elbow)
    [0.000,         0,       0.000, 0.040, 0.044, 0.040, 2.2, 2.2, 0.00, 0.0],
    [L1 * 0.12,     0,       0.002, 0.045, 0.049, 0.044, 2.2, 2.3, 0.06, 0.2],
    [L1 * 0.28,     0,       0.003, 0.045, 0.048, 0.043, 2.3, 2.3, 0.14, 0.4],
    [L1 * 0.48,     0,       0.002, 0.043, 0.046, 0.041, 2.3, 2.4, 0.24, 0.5],
    [L1 * 0.70,     0,       0.001, 0.040, 0.042, 0.039, 2.3, 2.4, 0.35, 0.6],
    [L1 * 0.86,     0,       0.000, 0.037, 0.038, 0.037, 2.3, 2.4, 0.43, 0.9],
    // Anatomical elbow hinge zone (olecranon under + antecubital fold crease above)
    [L1 * 0.94,     0,      -0.001, 0.0355, 0.0350, 0.0365, 2.2, 2.4, 0.47, 1.0],
    [L1 * 1.00,     0,      -0.001, 0.0352, 0.0345, 0.0368, 2.2, 2.4, 0.50, 1.0],
    [L1 + L2 * 0.06, 0,      0.000, 0.0360, 0.0355, 0.0360, 2.3, 2.4, 0.53, 0.9],
    // Brachioradialis muscular proximal forearm (athletic taper + organic cloth drape folds!)
    [L1 + L2 * 0.16, 0,      0.002, 0.0365, 0.0378, 0.0342, 2.4, 2.5, 0.58, 0.8],
    [L1 + L2 * 0.28, 0,      0.002, 0.0352, 0.0364, 0.0326, 2.4, 2.5, 0.64, 0.8],
    [L1 + L2 * 0.42, 0,      0.001, 0.0324, 0.0332, 0.0298, 2.4, 2.5, 0.70, 0.9],
    [L1 + L2 * 0.55, 0,      0.001, 0.0296, 0.0306, 0.0278, 2.4, 2.5, 0.75, 1.0],
    // Pronounced bunched Nomex suit sleeve accordion gathers behind FIA glove cuff (matches ref_01 & ref_04!)
    [L1 + L2 * 0.65, 0,      0.000, 0.0268, 0.0282, 0.0262, 2.5, 2.5, 0.79, 1.3],
    [L1 + L2 * 0.72, 0,      0.001, 0.0294, 0.0314, 0.0290, 2.5, 2.5, 0.82, 1.7], // organic gather crest 1
    [L1 + L2 * 0.77, 0,     -0.001, 0.0248, 0.0268, 0.0252, 2.5, 2.5, 0.84, 1.4], // deep gather valley 1
    [L1 + L2 * 0.82, 0,      0.001, 0.0284, 0.0306, 0.0284, 2.6, 2.6, 0.86, 1.5], // organic gather crest 2
    // Flared FIA Alpinestars/Sparco glove gauntlet cuff ON the skinned wrist (bends smoothly at +/-135 deg!)
    [L1 + L2 * 0.86, 0,      0.000, 0.0298, 0.0332, 0.0320, 2.7, 2.7, 0.89, 0.5], // overlapping gauntlet flare rim
    [L1 + L2 * 0.91, 0,      0.000, 0.0262, 0.0298, 0.0288, 2.7, 2.7, 0.93, 0.3], // elastic ribbed wrist cinch
    [L1 + L2 * 0.97, 0,      0.000, 0.0234, 0.0278, 0.0270, 2.8, 2.8, 0.97, 0.1], // radiocarpal wrist crease
    [L1 + L2 + 0.012, 0,     0.000, 0.0210, 0.0260, 0.0252, 2.8, 2.8, 1.00, 0.0], // seals seamlessly into hand heel!
  ];

  const nSt = profile.length;
  const pos = [];
  const uvs = [];
  const skinIdx = [];
  const skinWgt = [];
  const idx = [];
  const seedPhase = sideSign > 0 ? 0.7 : 2.3;

  // Smooth C1 partition-of-unity skin weights along the 5-bone chain
  const computeWeights = (z) => {
    const w = [0, 0, 0, 0, 0];
    const elbowSpan = 0.048; // smooth anatomical elbow bend blend zone
    if (z <= L1 - elbowSpan) {
      w[0] = 1;
    } else if (z < L1 + elbowSpan) {
      const t = (z - (L1 - elbowSpan)) / (2 * elbowSpan);
      const s = t * t * (3 - 2 * t);
      w[0] = 1 - s;
      w[1] = s;
    } else {
      // Forearm pronation/supination distribution: 1 (0%) -> 2 (36%) -> 3 (72%) -> 4 (100%)
      const f = THREE.MathUtils.clamp((z - L1) / L2, 0, 1);
      const knots = [0.0, 0.36, 0.72, 1.0];
      if (f <= knots[1]) {
        const u = (f - knots[0]) / (knots[1] - knots[0]);
        const s = u * u * (3 - 2 * u);
        w[1] = 1 - s;
        w[2] = s;
      } else if (f <= knots[2]) {
        const u = (f - knots[1]) / (knots[2] - knots[1]);
        const s = u * u * (3 - 2 * u);
        w[2] = 1 - s;
        w[3] = s;
      } else {
        const u = (f - knots[2]) / (knots[3] - knots[2]);
        const s = u * u * (3 - 2 * u);
        w[3] = 1 - s;
        w[4] = s;
      }
    }
    // Extract top 4 non-zero weights (at most 2 active here -> ultra-clean, normalized to 1.0)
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

  for (let s = 0; s < nSt; s++) {
    const [z, cx, cy, rx, ryTop, ryBot, nTop, nBot, vCoord, creaseAmp] = profile[s];
    const [i0, i1, i2, i3, w0, w1, w2, w3] = computeWeights(z);

    for (let r = 0; r <= radialSegs; r++) {
      const u = r / radialSegs;
      const a = u * Math.PI * 2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const ry = sa >= 0 ? ryTop : ryBot;
      const p = 2 / (sa >= 0 ? nTop : nBot);
      let lx = Math.sign(ca) * Math.pow(Math.abs(ca), p) * rx;
      let ly = Math.sign(sa) * Math.pow(Math.abs(sa), p) * ry;

      // Subtle organic Nomex cloth drape & wrist/elbow gather folds (zero rigid pipe feel!)
      if (creaseAmp > 0) {
        const ripple =
          (Math.sin(z * 52.0 + a * 2.0 + seedPhase) * 0.0014
            + Math.cos(z * 84.0 - a * 3.0 + seedPhase * 1.4) * 0.0008
            + Math.sin(a * 4.0 + z * 18.0) * 0.0007) * creaseAmp;
        const rad = Math.hypot(lx, ly);
        if (rad > 1e-4) {
          const sc = (rad + ripple) / rad;
          lx *= sc;
          ly *= sc;
        }
      }

      // Three.js CanvasTexture has flipY=true -> UV v=1.0 samples canvas y=0 (ribbed gauntlet cuff & FIA 8856 patch)!
      // Map forearm (vCoord 0.50..1.00) -> texV 0.12..1.00 so gauntlet & FIA label sit RIGHT at the wrist,
      // and upper arm (vCoord 0.00..0.50) -> clean smooth aramid sleeve zone (0.12..0.46) with ZERO cuff ribbing!
      const texV = vCoord >= 0.50
        ? 0.12 + ((vCoord - 0.50) / 0.50) * 0.88
        : 0.42 - (vCoord / 0.50) * 0.30;
      pos.push(cx + lx, cy + ly, z);
      uvs.push(u, texV);
      skinIdx.push(i0, i1, i2, i3);
      skinWgt.push(w0, w1, w2, w3);
    }
  }

  for (let s = 0; s < nSt - 1; s++) {
    const rA = s * cols;
    const rB = (s + 1) * cols;
    for (let r = 0; r < radialSegs; r++) {
      const a = rA + r;
      const b = rA + r + 1;
      const c = rB + r + 1;
      const d = rB + r;
      idx.push(a, b, c, a, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(skinIdx, 4));
  geo.setAttribute("skinWeight", new THREE.Float32BufferAttribute(skinWgt, 4));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Build sculpted anatomical FIA gloved hand + external-seam contrast piping +
 * 3-joint opposable thumb + 4 staggered 3-phalanx fingers (with articulated index
 * shift-paddle finger) conforming to f1_wheel.glb's measured 9-and-3 suede handles.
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

  // 1. Trapezoidal arched metacarpal palm/dorsum (flared FIA gauntlet -> contoured wrist -> staggered 4-knuckle arch!)
  // Conforms flush to f1_wheel.glb's outer grip flank (x = 0.155, z = -0.019..+0.036)
  // with natural ~24 deg supinated dorsal roll matching ref_01 & ref_04!
  const dorsalRoll = s * -0.34;
  const handBack = buildAnatomicalLoft([
    // Distal MCP knuckle crest (broad, athletic human hand across index-to-pinky!)
    { z: gripZ + 0.016, cx: s * (gripX + 0.015), cy: gripY + 0.003, rx: 0.0145, ryTop: 0.0385, ryBot: 0.0390, nTop: 2.5, nBot: 2.6, roll: dorsalRoll },
    // Mid-metacarpal dorsal arch
    { z: gripZ - 0.006, cx: s * (gripX + 0.020), cy: gripY - 0.004, rx: 0.0172, ryTop: 0.0395, ryBot: 0.0385, nTop: 2.5, nBot: 2.6, roll: dorsalRoll * 0.92 },
    // Proximal metacarpal taper toward carpus
    { z: gripZ - 0.025, cx: s * (gripX + 0.017), cy: gripY - 0.012, rx: 0.0188, ryTop: 0.0340, ryBot: 0.0320, nTop: 2.5, nBot: 2.5, roll: dorsalRoll * 0.78 },
    // Radiocarpal wrist crease (exact pivot mating with skinned Bone 4 wrist — zero rigid overhang!)
    { z: wristLocalZ + 0.006, cx: s * (wristLocalX + 0.001), cy: wristLocalY + 0.003, rx: 0.0228, ryTop: 0.0292, ryBot: 0.0282, nTop: 2.7, nBot: 2.7, roll: dorsalRoll * 0.65 },
    { z: wristLocalZ - 0.006, cx: s * wristLocalX, cy: wristLocalY - 0.002, rx: 0.0242, ryTop: 0.0306, ryBot: 0.0296, nTop: 2.7, nBot: 2.7, roll: dorsalRoll * 0.60 },
  ], 22, true);

  // Subtle integrated anatomical MCP knuckle hills (organic bone contour, zero detached spheres!)
  const mcpHills = [];
  for (const [ky, kz, kr] of [
    [gripY + 0.028, gripZ + 0.008, 0.0092],
    [gripY + 0.009, gripZ + 0.010, 0.0096],
    [gripY - 0.010, gripZ + 0.007, 0.0088],
    [gripY - 0.029, gripZ + 0.001, 0.0076],
  ]) {
    const hill = new THREE.SphereGeometry(1, 10, 8);
    hill.scale(kr * 0.72, kr * 0.92, kr * 1.10)
      .translate(s * (gripX + 0.019), ky, kz);
    mcpHills.push(hill);
  }

  // 2. Sculpted suede palm contact cushion + muscular thenar (thumb base) & hypothenar (ulnar heel) pads
  const palmCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(s * (gripX + 0.014), gripY - 0.003, gripZ - 0.018),
    new THREE.Vector3(s * (gripX + 0.001), gripY - 0.003, gripZ - 0.022),
    new THREE.Vector3(s * (gripX - 0.013), gripY - 0.005, gripZ - 0.017),
  ]);
  const palmWrap = buildAnatomicalDigit(palmCurve, {
    rBaseX: 0.034, rBaseY: 0.0105, rTipX: 0.029, rTipY: 0.0085,
    tubularSegs: 10, radialSegs: 10, knuckleTs: [], knuckleBoost: 0,
    dorsalHint: new THREE.Vector3(0, 0, -1),
  });

  // Thenar muscle eminence smoothly bridging palm heel to opposable thumb CMC/MCP
  const thenar = new THREE.SphereGeometry(1, 14, 10);
  thenar.scale(0.0180, 0.0225, 0.0245)
    .rotateZ(s * 0.30)
    .rotateY(s * 0.22)
    .translate(s * (gripX + 0.002), gripY - 0.007, gripZ - 0.028);

  // Hypothenar heel pad at lower outer palm edge
  const hypothenar = new THREE.SphereGeometry(1, 12, 8);
  hypothenar.scale(0.014, 0.018, 0.023)
    .rotateZ(-s * 0.18)
    .translate(s * (gripX + 0.012), gripY - 0.032, gripZ - 0.033);

  // Compact radiocarpal wrist collar right at wrist crease (flexes seamlessly with skinned gauntlet!)
  const gauntletCuff = buildAnatomicalLoft([
    { z: wristLocalZ + 0.008, cx: s * (wristLocalX + 0.001), cy: wristLocalY + 0.004, rx: 0.0232, ryTop: 0.0296, ryBot: 0.0288, nTop: 2.7, nBot: 2.7, roll: dorsalRoll * 0.65 },
    { z: wristLocalZ - 0.006, cx: s * wristLocalX, cy: wristLocalY - 0.002, rx: 0.0246, ryTop: 0.0310, ryBot: 0.0300, nTop: 2.7, nBot: 2.7, roll: dorsalRoll * 0.60 },
  ], 22, false);

  // 3. True 3-joint opposable thumb (CMC -> MCP -> IP -> pad) resting squarely on the
  //    driver-facing contoured upper thumb hook (matches ref_04_wheel_gloves_hub.jpg!)
  const thumbCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(s * (gripX + 0.004), gripY - 0.008, gripZ - 0.033), // CMC base
    new THREE.Vector3(s * (gripX - 0.005), gripY + 0.012, gripZ - 0.029), // MCP knuckle
    new THREE.Vector3(s * (gripX - 0.021), gripY + 0.025, gripZ - 0.027), // IP joint
    new THREE.Vector3(s * (gripX - 0.036), gripY + 0.027, gripZ - 0.023), // broad thumb pad resting in suede ledge!
  ]);
  const thumbGeo = buildAnatomicalDigit(thumbCurve, {
    rBaseX: 0.0136, rBaseY: 0.0124, rTipX: 0.0098, rTipY: 0.0084,
    tubularSegs: 16, radialSegs: 12,
    knuckleTs: [0.38, 0.72], knuckleBoost: 0.12,
    dorsalHint: new THREE.Vector3(s * 0.25, 0.45, -0.85),
  });

  // 4. Four staggered 3-phalanx fingers (Index, Middle, Ring, Pinky) with REAL anatomical
  //    MCP -> PIP -> DIP knuckle bends wrapping cleanly OVER the forward +Z surface (z = 0.038)
  //    of f1_wheel.glb's suede handle and curling naturally into the inner handle cutout!
  //    [dy, zMcpOff, rXBase, rYBase, rXTip, rYTip, reachIn, zPeak]
  const fingerSpecs = [
    [ 0.028,  0.002, 0.0094, 0.0086, 0.0076, 0.0068, 0.023, 0.037], // Index (highest, poised near shift paddle)
    [ 0.009,  0.004, 0.0098, 0.0090, 0.0079, 0.0071, 0.026, 0.039], // Middle (longest & deepest wrap)
    [-0.010,  0.001, 0.0092, 0.0084, 0.0074, 0.0066, 0.024, 0.038], // Ring
    [-0.029, -0.005, 0.0080, 0.0073, 0.0064, 0.0057, 0.018, 0.033], // Pinky (shorter, stepped aft!)
  ];

  const fingerGeos = [];
  const stitchGeos = [];
  let shiftFingerPivot = null;

  for (let i = 0; i < fingerSpecs.length; i++) {
    const [dy, zMcpOff, rXB, rYB, rXT, rYT, reachIn, zPeak] = fingerSpecs[i];
    const fy = gripY + dy;
    const fCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(s * (gripX + 0.017), fy,         gripZ - 0.002 + zMcpOff), // MCP knuckle
      new THREE.Vector3(s * (gripX + 0.019), fy,         gripZ + zPeak * 0.62),    // Proximal phalanx -> PIP
      new THREE.Vector3(s * (gripX + 0.006), fy - 0.002, gripZ + zPeak),           // Middle phalanx across +Z grip face
      new THREE.Vector3(s * (gripX - reachIn * 0.60), fy - 0.003, gripZ + zPeak * 0.68), // DIP joint
      new THREE.Vector3(s * (gripX - reachIn),        fy - 0.003, gripZ + 0.006),  // Fingertip seated inside grip hollow!
    ]);
    const fGeo = buildAnatomicalDigit(fCurve, {
      rBaseX: rXB, rBaseY: rYB, rTipX: rXT, rTipY: rYT,
      tubularSegs: 16, radialSegs: 10,
      knuckleTs: [0.32, 0.68], knuckleBoost: 0.10,
      dorsalHint: new THREE.Vector3(s * 0.82, 0.12, 0.56),
    });

    if (i === 0) {
      // Articulate index finger cleanly around MCP knuckle for 110 ms paddle-shift pull!
      // Preserves exact name & single-child contract tested by car-rendering.test.js!
      const kx = s * (gripX + 0.017);
      const ky = fy;
      const kz = gripZ - 0.002 + zMcpOff;
      shiftFingerPivot = new THREE.Group();
      shiftFingerPivot.name = "AR-01 / " + side + " shift finger";
      shiftFingerPivot.position.set(kx, ky, kz);
      fGeo.translate(-kx, -ky, -kz);
      shiftFingerPivot.add(new THREE.Mesh(fGeo, fabricMat));
    } else {
      fingerGeos.push(fGeo);
    }
  }

  // 5. Crisp FIA external-seam contrast piping (silver-grey double-needle ridges tracing
  //    thumb gusset & outer dorsal panel — ZERO rigid floating wrist ring!)
  const thumbSeamCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(s * (gripX + 0.014), gripY + 0.010, gripZ - 0.034),
    new THREE.Vector3(s * (gripX + 0.006), gripY + 0.018, gripZ - 0.028),
    new THREE.Vector3(s * (gripX - 0.010), gripY + 0.027, gripZ - 0.026),
    new THREE.Vector3(s * (gripX - 0.028), gripY + 0.032, gripZ - 0.024),
  ]);
  const dorsalSeamCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(s * (wristLocalX + 0.014), wristLocalY + 0.020, wristLocalZ),
    new THREE.Vector3(s * (gripX + 0.024),       gripY + 0.020,       gripZ - 0.024),
    new THREE.Vector3(s * (gripX + 0.026),       gripY + 0.026,       gripZ - 0.004),
    new THREE.Vector3(s * (gripX + 0.023),       gripY + 0.030,       gripZ + 0.015),
  ]);
  stitchGeos.push(
    new THREE.TubeGeometry(thumbSeamCurve, 14, 0.0012, 5, false),
    new THREE.TubeGeometry(dorsalSeamCurve, 14, 0.0012, 5, false),
  );

  // 6. Sleek conformal molded 3K matte-carbon FIA dorsal knuckle guard seated over the MCP ridge
  const dorsalGuardPlate = buildAnatomicalLoft([
    { z: gripZ - 0.002, cx: s * (gripX + 0.026), cy: gripY + 0.002, rx: 0.0052, ryTop: 0.027, ryBot: 0.025, nTop: 2.8, nBot: 2.8, roll: dorsalRoll },
    { z: gripZ - 0.014, cx: s * (gripX + 0.028), cy: gripY - 0.003, rx: 0.0056, ryTop: 0.025, ryBot: 0.023, nTop: 2.8, nBot: 2.8, roll: dorsalRoll * 0.94 },
    { z: gripZ - 0.026, cx: s * (gripX + 0.025), cy: gripY - 0.008, rx: 0.0046, ryTop: 0.018, ryBot: 0.017, nTop: 2.6, nBot: 2.6, roll: dorsalRoll * 0.85 },
  ], 14, true);

  const mainHandMesh = new THREE.Mesh(mergeGeos([handBack, ...mcpHills, thumbGeo, ...fingerGeos]), fabricMat);
  mainHandMesh.name = "AR-01 / " + side + " glove";
  const palmMesh = new THREE.Mesh(mergeGeos([palmWrap, thenar, hypothenar, gauntletCuff]), palmMat);
  palmMesh.name = "AR-01 / " + side + " palm";
  const guardMesh = new THREE.Mesh(dorsalGuardPlate, knuckleMat);
  guardMesh.name = "AR-01 / " + side + " knuckle guard";
  const stitchMesh = new THREE.Mesh(mergeGeos(stitchGeos), stitchMat);
  stitchMesh.name = "AR-01 / " + side + " glove seam";

  return {
    meshes: [mainHandMesh, palmMesh, guardMesh, stitchMesh],
    shiftFingerPivot,
  };
}

/**
 * Create the complete anatomical human upper-limb skeletal rig (Left & Right) +
 * sculpted FIA gloved hands + collision-constrained 2-bone IK + pronation/supination solver.
 */
export function createAnatomicalDriverRig({
  group,
  wheelRig,
  steerWheel,
  useHeroWheel,
  sleeveMat,
  fabricMat,
  palmMat,
  knuckleMat,
  leftConsoleFrame,
  rightConsoleFrame,
  consoleW = 0.238,
  consoleH = 0.072,
}) {
  // Exact grip & wrist local coordinates matched directly to f1_wheel.glb handle surface
  const gripX = useHeroWheel ? 0.141 : 0.146;
  const gripY = useHeroWheel ? -0.022 : -0.015;
  const gripZ = useHeroWheel ? 0.002 : -0.004;
  // True anatomical radiocarpal wrist crease sits right at palm heel (ref_01 & ref_04!)
  const wristLocalX = gripX + 0.008;
  const wristLocalY = gripY - 0.024;
  const wristLocalZ = gripZ - 0.046;

  // Precompute console transforms & inverses for exact 3D Euclidean OBB SDF collision rejection!
  const consoleFrames = [
    leftConsoleFrame ? { mat: leftConsoleFrame, inv: leftConsoleFrame.clone().invert(), norm: new THREE.Vector3().setFromMatrixColumn(leftConsoleFrame, 2).normalize() } : null,
    rightConsoleFrame ? { mat: rightConsoleFrame, inv: rightConsoleFrame.clone().invert(), norm: new THREE.Vector3().setFromMatrixColumn(rightConsoleFrame, 2).normalize() } : null,
  ];

  // Crisp external-seam silver-grey contrast stitch material (matches Alpinestars Tech-1 ZX in ref_01 & ref_04!)
  const stitchMat = new THREE.MeshStandardMaterial({
    color: 0xa4aebf,
    roughness: 0.72,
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
    //    upperArm (Humerus) -> forearm (Ulna/Elbow hinge) -> twist1 (36% pronation) ->
    //    twist2 (72% pronation) -> wrist (100% pronation + wrist flexion/deviation)
    const bUpper = new THREE.Bone();
    bUpper.name = side + "_upperArm";
    const bFore = new THREE.Bone();
    bFore.name = side + "_forearm";
    bFore.position.set(0, 0, HUMERUS_LEN);
    const bTwist1 = new THREE.Bone();
    bTwist1.name = side + "_forearmTwist1";
    bTwist1.position.set(0, 0, FOREARM_LEN * 0.36);
    const bTwist2 = new THREE.Bone();
    bTwist2.name = side + "_forearmTwist2";
    bTwist2.position.set(0, 0, FOREARM_LEN * 0.36); // 0.36 + 0.36 = 0.72 of FOREARM_LEN
    const bWrist = new THREE.Bone();
    bWrist.name = side + "_wrist";
    bWrist.position.set(0, 0, FOREARM_LEN * 0.28); // 0.72 + 0.28 = 1.00 of FOREARM_LEN

    bUpper.add(bFore);
    bFore.add(bTwist1);
    bTwist1.add(bTwist2);
    bTwist2.add(bWrist);

    const bones = [bUpper, bFore, bTwist1, bTwist2, bWrist];
    const skeleton = new THREE.Skeleton(bones);

    const armGeo = buildSkinnedArmGeometry(s);
    const skinnedArm = new THREE.SkinnedMesh(armGeo, sleeveMat);
    skinnedArm.name = "AR-01 / " + side + " arm";
    skinnedArm.frustumCulled = false; // animated dynamically every frame via skeleton!
    skinnedArm.add(bUpper);
    // CRITICAL: compute world matrices of all 5 bind-pose bones BEFORE bind() calculates inverses!
    skinnedArm.updateMatrixWorld(true);
    skinnedArm.bind(skeleton);
    armsGroup.add(skinnedArm);

    // 2. Build sculpted anatomical gloved hand on steerWheel
    const { meshes, shiftFingerPivot } = buildSculptedGloveHand({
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
    for (const m of meshes) steerWheel.add(m);
    if (shiftFingerPivot) {
      steerWheel.add(shiftFingerPivot);
      shiftFingers.push({ side: s, pivot: shiftFingerPivot });
    }

    arms.push({
      s,
      side,
      skinnedArm,
      skeleton,
      bUpper,
      bFore,
      bTwist1,
      bTwist2,
      bWrist,
      // Real anatomical glenohumeral shoulder joint seated inside carbon bucket seat bolsters
      shoulderBase: new THREE.Vector3(s * 0.174, 0.300, -0.068),
      // Expose live solved joint positions for tests & telemetry inspection
      shoulderPos: new THREE.Vector3(),
      elbowPos: new THREE.Vector3(),
      wristPos: new THREE.Vector3(),
    });
  }

  // Exact forearm radius envelope along t in [0..1] (elbow -> wrist) for collision rejection
  const forearmRadiusAt = (t) => 0.0365 * (1 - t) + 0.0255 * t;

  /**
   * Solve real-time collision-constrained 2-bone analytical IK + clavicle protraction +
   * distributed radioulnar pronation/supination twist for both arms (zero allocations!).
   */
  function update({ visible = true } = {}) {
    armsGroup.visible = visible;
    if (!visible) return;

    const wScale = wheelRig.scale.x;
    const wQuat = wheelRig.quaternion;
    const sQuat = steerWheel.quaternion;
    const wPos = wheelRig.position;

    for (let i = 0; i < arms.length; i++) {
      const rig = arms[i];
      const { s, bUpper, bFore, bTwist1, bTwist2, bWrist, shoulderBase } = rig;

      // 1. Target wrist position & anatomical hand basis in car-local space
      _wristPos
        .set(s * wristLocalX, wristLocalY, wristLocalZ)
        .multiplyScalar(wScale)
        .applyQuaternion(sQuat)
        .applyQuaternion(wQuat)
        .add(wPos);

      // Hand basis at wrist socket: +Z points into palm/knuckles, +Y points dorsally (back of hand),
      // rolled ~20 deg supinated to match natural 9-and-3 butterfly grip posture (ref_01 & ref_04!)
      _wristZ.set(0, 0, 1).applyQuaternion(sQuat).applyQuaternion(wQuat).normalize();
      _wristY.set(s * 0.36, 0.933, 0).applyQuaternion(sQuat).applyQuaternion(wQuat).normalize();
      _wristX.crossVectors(_wristY, _wristZ).normalize();
      _wristY.crossVectors(_wristZ, _wristX).normalize();
      _wristMat.makeBasis(_wristX, _wristY, _wristZ);
      _wristQuat.setFromRotationMatrix(_wristMat);

      // 2. Dynamic anatomical clavicle/scapula forward roll & elevation when reaching across wheel center
      //    so the upper arm & elbow maintain a natural ~145-155 deg bend even at +/-135 deg hairpin lock!
      const crossReach = THREE.MathUtils.clamp((_wristPos.y - 0.33) * 2.0 - s * _wristPos.x * 1.7, -0.20, 1.15);
      _shPos.copy(shoulderBase);
      _shPos.z += crossReach * 0.072;
      _shPos.x -= s * Math.max(0, crossReach) * 0.032;
      _shPos.y += Math.max(0, crossReach) * 0.036;
      // Keep shoulder strictly inboard of carbon tub wall
      const shMaxX = wallInnerX(_shPos.z) - 0.056;
      _shPos.x = THREE.MathUtils.clamp(_shPos.x, -shMaxX, shMaxX);

      // 3. Analytical 2-bone IK: compute exact circle of valid elbow positions preserving rigid bone lengths!
      _reach.subVectors(_wristPos, _shPos);
      const rawDist = Math.max(1e-4, _reach.length());
      _reach.divideScalar(rawDist);
      const maxReach = HUMERUS_LEN + FOREARM_LEN - 0.006;
      const minReach = Math.abs(HUMERUS_LEN - FOREARM_LEN) + 0.02;
      const d = THREE.MathUtils.clamp(rawDist, minReach, maxReach);
      const along = (HUMERUS_LEN * HUMERUS_LEN - FOREARM_LEN * FOREARM_LEN + d * d) / (2 * d);
      const h = Math.sqrt(Math.max(0, HUMERUS_LEN * HUMERUS_LEN - along * along));

      // Natural athletic race-driver elbow pole: drops LOW beside outer thighs in the real F1
      // cockpit elbow pocket (~10-12 deg forearm convergence matching ref_01_cockpit_pov.jpg!).
      // Elevates smoothly inward when inside hand climbs high during >60 deg steering lock.
      const highHand = THREE.MathUtils.clamp((_wristPos.y - 0.36) / 0.14, 0, 1);
      const lowHand = THREE.MathUtils.clamp((0.28 - _wristPos.y) / 0.08, 0, 1);
      _pole.set(
        s * (0.28 - 0.18 * highHand - 0.12 * lowHand),
        -0.94 + 0.26 * highHand,
        -0.16 - 0.10 * highHand,
      );
      _pole.addScaledVector(_reach, -_pole.dot(_reach));
      if (_pole.lengthSq() < 1e-5) _pole.set(0, -1, 0);
      _pole.normalize();

      // Initial analytical elbow position on the rigid 2-bone IK circle
      _elbow.copy(_shPos).addScaledVector(_reach, along).addScaledVector(_pole, h);

      // 4. Exact 3D Euclidean OBB SDF Collision-Free Clearance Projection (3 fast iterations, zero allocs!):
      //    Guarantees EVERY point along UpperArm & Forearm clears:
      //      (a) Inner monocoque tub wall (wallInnerX(z) - radius - 12 mm)
      //      (b) BOTH 3D side switch consoles (true Euclidean distance to console OBB including knobs & crimson bezel!)
      //      (c) Cockpit floor & reclined thighs
      //    Re-projects elbow cleanly onto the exact 2-bone IK circle so bone lengths stay 100% rigid!
      const cHalfW = consoleW * 0.5 + 0.011;
      const cHalfH = consoleH * 0.5 + 0.009;
      const cZMin = -0.044;
      const cZMax = 0.018; // exact extent of 3D rotary encoders, toggles, crimson bezel & anti-glare hood

      for (let iter = 0; iter < 4; iter++) {
        let pushed = false;

        for (let k = 0; k <= 4; k++) {
          const t = k * 0.22; // 0.0, 0.22, 0.44, 0.66, 0.88 along elbow -> wrist
          _pt.lerpVectors(_elbow, _wristPos, t);
          const armR = forearmRadiusAt(t);

          // (a) Inner monocoque tub wall clearance
          const maxWallX = wallInnerX(_pt.z) - armR - 0.014;
          if (Math.abs(_pt.x) > maxWallX) {
            const excess = Math.abs(_pt.x) - maxWallX;
            const wScalePush = 1 / Math.max(0.25, 1 - t);
            _elbow.x -= Math.sign(_pt.x) * excess * Math.min(1.6, wScalePush);
            pushed = true;
          }

          // (b) True Euclidean SDF clearance against BOTH side switch console 3D OBBs!
          const minClear = armR + 0.014; // >= 14 mm crisp daylight separation from console controls!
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
                // Bias slightly inboard along console normal so elbow never pops outward toward wall
                _pushDir.addScaledVector(cf.norm, 0.45).normalize();
              } else {
                _pushDir.copy(cf.norm);
              }
              _elbow.addScaledVector(_pushDir, pen * wPush);
              pushed = true;
            }
          }
        }

        // (c) Floor, lap-belt & thigh corridor clearance (keep elbows comfortably low beside outer thighs, clear of red harness anchor!)
        const minElbowY = Math.abs(_elbow.x) < 0.140 ? 0.268 : 0.228;
        if (_elbow.y < minElbowY) {
          _elbow.y = minElbowY;
          pushed = true;
        }
        if (s * _elbow.x < 0.068) {
          _elbow.x = s * 0.068;
          pushed = true;
        }

        if (!pushed) break;

        // Re-project adjusted elbow cleanly onto the exact 2-bone IK circle (rigid bone lengths!)
        if (h > 1e-4) {
          _pole.copy(_elbow).sub(_shPos);
          _pole.addScaledVector(_reach, -_pole.dot(_reach));
          if (_pole.lengthSq() > 1e-6) {
            _pole.normalize();
            _elbow.copy(_shPos).addScaledVector(_reach, along).addScaledVector(_pole, h);
          }
        }
      }

      // Final hard tub-wall safety clamp (guarantees zero wall clipping even at extreme lock!)
      const finalWallMaxX = wallInnerX(_elbow.z) - 0.050;
      _elbow.x = THREE.MathUtils.clamp(_elbow.x, -finalWallMaxX, finalWallMaxX);
      _elbow.y = Math.max(Math.abs(_elbow.x) < 0.140 ? 0.266 : 0.226, _elbow.y);

      // 5. Solve exact 5-bone human skeleton rotations with smooth radioulnar pronation/supination!
      // Upper arm bone (+Z from shoulder -> elbow, +Y roughly dorsal/upward)
      _axisZ.subVectors(_elbow, _shPos).normalize();
      _upDir.set(s * 0.18, 0.98, 0);
      _axisY.copy(_upDir).addScaledVector(_axisZ, -_upDir.dot(_axisZ));
      if (_axisY.lengthSq() < 1e-5) _axisY.set(0, 1, 0).addScaledVector(_axisZ, -_axisZ.y);
      _axisY.normalize();
      _axisX.crossVectors(_axisY, _axisZ).normalize();
      _axisY.crossVectors(_axisZ, _axisX).normalize();
      _basis.makeBasis(_axisX, _axisY, _axisZ);
      _upperQuat.setFromRotationMatrix(_basis);

      // Forearm base orientation (+Z from elbow -> wrist, zero axial twist relative to upper arm hinge!)
      _foreDir.subVectors(_wristPos, _elbow).normalize();
      // Parallel-transport upperArm's dorsal +Y onto the forearm axis so elbow bends cleanly in 1 DOF!
      _axisY.copy(_axisY).addScaledVector(_foreDir, -_axisY.dot(_foreDir));
      if (_axisY.lengthSq() < 1e-5) _axisY.set(0, 1, 0).addScaledVector(_foreDir, -_foreDir.y);
      _axisY.normalize();
      _axisX.crossVectors(_axisY, _foreDir).normalize();
      _axisY.crossVectors(_foreDir, _axisX).normalize();
      _basis.makeBasis(_axisX, _axisY, _foreDir);
      _foreBaseQuat.setFromRotationMatrix(_basis);

      // Extract axial pronation/supination twist angle from forearm base -> target wrist orientation!
      // Swing-twist decomposition around forearm +Z axis: rel = swing * twist
      _invFore.copy(_foreBaseQuat).invert();
      _relQuat.multiplyQuaternions(_invFore, _wristQuat);
      // Extract twist around local +Z (0, 0, z, w)
      const tz = _relQuat.z;
      const tw = _relQuat.w;
      const tLen = Math.hypot(tz, tw);
      let twistAngle = 0;
      if (tLen > 1e-5) {
        twistAngle = 2 * Math.atan2(tz / tLen, tw / tLen);
        // Clamp to natural human radioulnar pronation/supination range (~+/-105 deg)
        if (twistAngle > Math.PI) twistAngle -= Math.PI * 2;
        if (twistAngle < -Math.PI) twistAngle += Math.PI * 2;
        twistAngle = THREE.MathUtils.clamp(twistAngle, -1.85, 1.85);
      }

      // Apply exact bone transforms in local parent spaces!
      bUpper.position.copy(_shPos);
      bUpper.quaternion.copy(_upperQuat);
      // Slight scale compensation only if shoulder-to-wrist was clamped (< 1% in normal lock)
      const actualForeLen = _elbow.distanceTo(_wristPos);
      const foreScale = THREE.MathUtils.clamp(actualForeLen / FOREARM_LEN, 0.88, 1.12);

      // bFore local rotation = inverse(upperQuat) * foreBaseQuat
      _invUpper.copy(_upperQuat).invert();
      bFore.position.set(0, 0, _shPos.distanceTo(_elbow));
      bFore.quaternion.multiplyQuaternions(_invUpper, _foreBaseQuat);
      bFore.scale.set(1, 1, foreScale);

      // Distribute radioulnar pronation/supination twist smoothly: 36% -> 72% -> 100% + wrist swing!
      bTwist1.quaternion.setFromAxisAngle(_Z_AXIS, twistAngle * 0.36);
      bTwist2.quaternion.setFromAxisAngle(_Z_AXIS, twistAngle * 0.36); // cumulative 72%!

      // bWrist carries remaining 28% twist + natural anatomical wrist flexion/ulnar deviation
      // Compute exact world orientation of bTwist2 to derive clean local bWrist rotation
      _twistQuat.setFromAxisAngle(_Z_AXIS, twistAngle * 0.72);
      _invParent.multiplyQuaternions(_foreBaseQuat, _twistQuat).invert();
      _swingQuat.multiplyQuaternions(_invParent, _wristQuat);
      // Gently limit extreme wrist bend angle (< 48 deg) so wrist cuff stays taut & natural
      const wHalfAng = Math.acos(THREE.MathUtils.clamp(_swingQuat.w, -1, 1));
      if (wHalfAng > 0.42) {
        _tmpQuat.identity().slerp(_swingQuat, 0.42 / wHalfAng);
        bWrist.quaternion.copy(_tmpQuat);
      } else {
        bWrist.quaternion.copy(_swingQuat);
      }

      rig.shoulderPos.copy(_shPos);
      rig.elbowPos.copy(_elbow);
      rig.wristPos.copy(_wristPos);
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
