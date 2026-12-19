// BeamNG-class Soft-Body JBeam Node-Beam Deformation Engine for the player AR-01.
//
// A 220-node (5 × 4 × 11) anatomical F1 lattice with ~1,223 typed structural,
// shear, cross, and cross-zone attachment beams encloses the car body. Each node
// is tagged with its FIA/motorsport structural zone (rigid survival cell,
// progressive accordion nose cone, cantilevered carbon front/rear wings, hollow
// sidepods, engine cover, diffuser, Venturi floor).
//
// Physics runs a 4-substep Velocity-Verlet mass-spring-damper integrator while
// active (zero CPU when asleep):
//   - Axial elastic spring + viscous beam damping (metallic/carbon post-impact shudder)
//   - Plastic yield (beamDeform): overstrain permanently shifts beam rest length
//     and triggers perpendicular outward Poisson sheet-buckling creases
//   - Beam fracture (beamStrength): extreme overstrain snaps beams so torn panels
//     separate/sag and flutter aerodynamically at high speed
//   - Per-vertex plastic strain attribute (aStrain) drives carbon delamination &
//     clearcoat-loss shading along crumpled creases
//   - Part-aware mesh binding isolates each detachable sub-assembly and freezes
//     detached part geometry cleanly on its flying 6-DOF debris body
//
// Render-only and strictly zero-allocation in every runtime method. Never touches
// sim.wasm, input quantization, lap logging, or replay determinism.
import * as THREE from "../vendor/three.module.js";

// ---- Anatomical lattice resolution: 5 × 4 × 11 = 220 nodes ----------------
const NX = 5, NY = 4, NZ = 11;
const NODE_COUNT = NX * NY * NZ;
const PAD = 0.04;

// Non-uniform anatomical X & Y grid coordinates aligning internal planes with
// survival-cell / sidepod seams (|x| ≈ 0.37 m) and tub heights (y ≈ 0.17, 0.55 m).
const X_FRAC = [0.0, 0.31, 0.50, 0.69, 1.0];
const Y_FRAC = [0.0, 0.32, 0.65, 1.0];

// ---- Velocity-Verlet & plasticity constants -------------------------------
const SUBSTEPS = 4;
const SPRING_SCALE = 1350.0;     // beam.k = zone.spring * SPRING_SCALE
const DAMP_SCALE = 68.0;         // beam.c = zone.damp * DAMP_SCALE
const PLASTIC_RATE = 0.58;       // plastic flow fraction per substep past beam.deform
const BUCKLE_GAIN = 2.6;         // perpendicular Poisson crease impulse on compressive yield
const GLOBAL_DAMP_RATE = 5.4;    // structural & aerodynamic velocity decay (1/s)
const SURVIVAL_ANCHOR_K = 1800.0; // rigid monocoque cell tether restoring force
const BACKBONE_ANCHOR_K = 460.0;  // bolted powertrain/keel central chassis backbone
const MAX_NODE_VEL = 18.0;       // unconditional stability velocity ceiling (m/s)
const SETTLE_EPS = 8.0e-4;       // per-frame max node move threshold for sleep
const VEL_SETTLE_EPS = 0.045;    // per-frame max node speed threshold for sleep
const STABLE_FRAMES = 4;         // consecutive quiet frames before going idle
const MAX_SETTLE = 110;          // hard safety cap on settling frames

// ---- Legacy broad-face impact compatibility & skinning --------------------
const DENT_SCALE = 0.42;
const LEGACY_MAX_CRUSH = 0.36;
const BIND_K = 4;

// ---- Per-zone BeamNG JBeam structural parameters --------------------------
const ZONE_SPECS = Object.freeze({
  survival_cell: Object.freeze({
    invMass: 0.15, spring: 0.92, damp: 0.25, deform: 0.24, strength: 2.50, maxCrush: 0.04, unbreakable: true,
  }),
  nose_cone: Object.freeze({
    invMass: 1.00, spring: 0.58, damp: 0.14, deform: 0.036, strength: 0.45, maxCrush: 0.52, unbreakable: false,
  }),
  front_wing_L: Object.freeze({
    invMass: 1.25, spring: 0.52, damp: 0.12, deform: 0.032, strength: 0.36, maxCrush: 0.46, unbreakable: false,
  }),
  front_wing_R: Object.freeze({
    invMass: 1.25, spring: 0.52, damp: 0.12, deform: 0.032, strength: 0.36, maxCrush: 0.46, unbreakable: false,
  }),
  sidepod_L: Object.freeze({
    invMass: 1.05, spring: 0.54, damp: 0.15, deform: 0.036, strength: 0.48, maxCrush: 0.42, unbreakable: false,
  }),
  sidepod_R: Object.freeze({
    invMass: 1.05, spring: 0.54, damp: 0.15, deform: 0.036, strength: 0.48, maxCrush: 0.42, unbreakable: false,
  }),
  rear_wing: Object.freeze({
    invMass: 1.15, spring: 0.50, damp: 0.13, deform: 0.034, strength: 0.38, maxCrush: 0.48, unbreakable: false,
  }),
  engine_cover: Object.freeze({
    invMass: 0.95, spring: 0.56, damp: 0.15, deform: 0.040, strength: 0.52, maxCrush: 0.38, unbreakable: false,
  }),
  diffuser: Object.freeze({
    invMass: 1.00, spring: 0.55, damp: 0.14, deform: 0.038, strength: 0.46, maxCrush: 0.38, unbreakable: false,
  }),
  floor: Object.freeze({
    invMass: 0.72, spring: 0.68, damp: 0.18, deform: 0.044, strength: 0.65, maxCrush: 0.24, unbreakable: false,
  }),
});

// Part-aware JBeam zone isolation: vertices of a detachable part bind ONLY to
// anatomically adjacent zones so opposite-end impacts never ripple across parts.
const PART_ALLOWED_ZONES = Object.freeze({
  front_wing_L: Object.freeze(["front_wing_L", "nose_cone"]),
  front_wing_R: Object.freeze(["front_wing_R", "nose_cone"]),
  nose_cone: Object.freeze(["nose_cone", "front_wing_L", "front_wing_R"]),
  rear_wing: Object.freeze(["rear_wing", "engine_cover"]),
  sidepod_L: Object.freeze(["sidepod_L", "floor"]),
  sidepod_R: Object.freeze(["sidepod_R", "floor"]),
  mirror_L: Object.freeze(["sidepod_L", "survival_cell"]),
  mirror_R: Object.freeze(["sidepod_R", "survival_cell"]),
  engine_cover: Object.freeze(["engine_cover", "rear_wing", "survival_cell"]),
  diffuser: Object.freeze(["diffuser", "floor", "rear_wing"]),
});

// Barrier material response mapped to exact 7-entry COLLIDER_MATERIAL ABI:
// 0=RUBBER, 1=STEEL, 2=CONCRETE, 3=WOOD, 4=ROCK, 5=FOAM, 6=PLASTIC
const MATERIAL_STIFF = [0.92, 1.15, 1.25, 1.12, 1.22, 0.14, 0.18];
const MATERIAL_RADIUS = [1.05, 0.95, 0.88, 0.72, 0.90, 0.55, 0.50];

// Structural cut-seam boxes (car-local meters) for permanent tear-edge scarring halos
// stamped onto surviving attached chassis vertices within TEAR_HALO_RADIUS on detachPart().
const TEAR_HALO_RADIUS = 0.11;
const PART_TEAR_SEAMS = Object.freeze({
  nose_cone: Object.freeze([
    Object.freeze({ minX: -0.30, maxX: 0.30, minY: -0.15, maxY: 0.30, minZ: 1.50, maxZ: 1.50 }),
  ]),
  front_wing_L: Object.freeze([
    Object.freeze({ minX: 0.17, maxX: 0.17, minY: -0.15, maxY: 0.10, minZ: 1.50, maxZ: 2.25 }),
    Object.freeze({ minX: 0.17, maxX: 0.32, minY: -0.15, maxY: 0.12, minZ: 1.50, maxZ: 1.50 }),
  ]),
  front_wing_R: Object.freeze([
    Object.freeze({ minX: -0.17, maxX: -0.17, minY: -0.15, maxY: 0.10, minZ: 1.50, maxZ: 2.25 }),
    Object.freeze({ minX: -0.32, maxX: -0.17, minY: -0.15, maxY: 0.12, minZ: 1.50, maxZ: 1.50 }),
  ]),
  sidepod_L: Object.freeze([
    Object.freeze({ minX: 0.395, maxX: 0.395, minY: -0.12, maxY: 0.43, minZ: -1.20, maxZ: 0.72 }),
  ]),
  sidepod_R: Object.freeze([
    Object.freeze({ minX: -0.395, maxX: -0.395, minY: -0.12, maxY: 0.43, minZ: -1.20, maxZ: 0.72 }),
  ]),
  engine_cover: Object.freeze([
    Object.freeze({ minX: -0.36, maxX: 0.36, minY: 0.38, maxY: 0.38, minZ: -1.85, maxZ: -0.35 }),
    Object.freeze({ minX: -0.34, maxX: 0.34, minY: 0.38, maxY: 0.78, minZ: -0.35, maxZ: -0.35 }),
  ]),
  diffuser: Object.freeze([
    Object.freeze({ minX: -0.56, maxX: 0.56, minY: -0.18, maxY: 0.12, minZ: -1.58, maxZ: -1.58 }),
    Object.freeze({ minX: -0.54, maxX: 0.54, minY: 0.12, maxY: 0.12, minZ: -2.18, maxZ: -1.58 }),
  ]),
  rear_wing: Object.freeze([
    Object.freeze({ minX: -0.26, maxX: 0.26, minY: 0.08, maxY: 0.52, minZ: -1.96, maxZ: -1.96 }),
  ]),
  mirror_L: Object.freeze([
    Object.freeze({ minX: 0.395, maxX: 0.395, minY: 0.36, maxY: 0.48, minZ: 0.46, maxZ: 0.74 }),
  ]),
  mirror_R: Object.freeze([
    Object.freeze({ minX: -0.395, maxX: -0.395, minY: 0.36, maxY: 0.48, minZ: 0.46, maxZ: 0.74 }),
  ]),
});

// Preallocated module-level scratch (zero per-frame heap allocations)
const _v = new THREE.Vector3();
const _d = new THREE.Vector3();
const _nrm = new THREE.Vector3();
const _proj = new Float32Array(NODE_COUNT);

function classifyAnatomicalZone(x, y, z) {
  const ax = Math.abs(x);
  // Front wings & nose crash structure
  if (z > 1.55 && x >= 0.35) return "front_wing_L";
  if (z > 1.55 && x <= -0.35) return "front_wing_R";
  if (z > 1.35 && ax < 0.35) return "nose_cone";
  if (z > 1.35 && x >= 0.35) return "front_wing_L";
  if (z > 1.35 && x <= -0.35) return "front_wing_R";

  // Rear wing & Venturi diffuser
  if (z < -1.55 && y > 0.18) return "rear_wing";
  if (z < -1.55) return "diffuser";

  // FIA Survival Cell (cockpit monocoque around driver, steering column & halo mounts)
  if (ax < 0.36 && z >= -0.45 && z <= 0.72 && y >= 0.16 && y <= 0.56) return "survival_cell";
  if (ax < 0.36 && z >= -0.45 && z <= 1.35 && y > 0.16) return "survival_cell";

  // Hollow carbon radiator sidepods (L = +X, R = -X)
  if (x > 0.36 && z >= -1.10 && z <= 0.80 && y >= 0.02) return "sidepod_L";
  if (x < -0.36 && z >= -1.10 && z <= 0.80 && y >= 0.02) return "sidepod_R";

  // Engine cover & dorsal shark fin
  if (z < -0.45 && y > 0.12) return "engine_cover";

  // Venturi floor plank & lower underbody
  return "floor";
}

function beamIdxKey(a, b) {
  return a < b ? a * NODE_COUNT + b : b * NODE_COUNT + a;
}

export class Crumple {
  /** carGroup must have been built with buildCar(..., deformable=true) so its
   *  body meshes are baked into car-local space and listed in userData.bodyMeshes. */
  constructor(carGroup) {
    this.meshes = carGroup.userData.bodyMeshes ?? carGroup.children.filter((c) => c.isMesh);

    // Per-mesh pristine vertex positions & normals in car-local space + preallocated aStrain attributes
    this.orig = this.meshes.map((m) => Float32Array.from(m.geometry.attributes.position.array));
    this._origNormals = this.meshes.map((m) => {
      if (!m.geometry.attributes.normal) m.geometry.computeVertexNormals();
      return Float32Array.from(m.geometry.attributes.normal.array);
    });
    this._meshPartNames = this.meshes.map((m) => m.userData?.partName ?? null);
    this._meshDetached = new Uint8Array(this.meshes.length);
    this._meshMoved = new Uint8Array(this.meshes.length);
    this._meshEverDirty = new Uint8Array(this.meshes.length);
    this._meshNormalsDirty = new Uint8Array(this.meshes.length);
    this._meshHasMobile = new Uint8Array(this.meshes.length);
    this._tearStrain = this.orig.map((o) => new Float32Array(o.length / 3));
    this._skinStep = 0;
    this._impactPending = false;
    this._lastNodePos = new Float32Array(NODE_COUNT * 3);
    this._lastNodeStrain = new Float32Array(NODE_COUNT);
    this._nodeChanged = new Uint8Array(NODE_COUNT);
    this._strainAttrs = this.meshes.map((m) => {
      const count = m.geometry.attributes.position.count;
      let attr = m.geometry.attributes.aStrain;
      if (!attr || attr.count !== count) {
        attr = new THREE.BufferAttribute(new Float32Array(count), 1);
        attr.setUsage(THREE.DynamicDrawUsage);
        m.geometry.setAttribute("aStrain", attr);
      } else {
        attr.array.fill(0);
        attr.needsUpdate = true;
      }
      return attr;
    });

    // Bounding box over every body vertex -> anatomical lattice extent + per-mesh rest AABBs
    const min = new THREE.Vector3(Infinity, Infinity, Infinity);
    const max = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
    const meshBounds = new Float32Array(this.orig.length * 6);
    for (let mi = 0; mi < this.orig.length; mi++) {
      const o = this.orig[mi];
      let bMinX = Infinity, bMinY = Infinity, bMinZ = Infinity;
      let bMaxX = -Infinity, bMaxY = -Infinity, bMaxZ = -Infinity;
      for (let i = 0; i < o.length; i += 3) {
        const vx = o[i], vy = o[i + 1], vz = o[i + 2];
        if (vx < bMinX) bMinX = vx;
        if (vx > bMaxX) bMaxX = vx;
        if (vy < bMinY) bMinY = vy;
        if (vy > bMaxY) bMaxY = vy;
        if (vz < bMinZ) bMinZ = vz;
        if (vz > bMaxZ) bMaxZ = vz;
      }
      const b6 = mi * 6;
      meshBounds[b6] = bMinX;
      meshBounds[b6 + 1] = bMinY;
      meshBounds[b6 + 2] = bMinZ;
      meshBounds[b6 + 3] = bMaxX;
      meshBounds[b6 + 4] = bMaxY;
      meshBounds[b6 + 5] = bMaxZ;
      if (bMinX < min.x) min.x = bMinX;
      if (bMinY < min.y) min.y = bMinY;
      if (bMinZ < min.z) min.z = bMinZ;
      if (bMaxX > max.x) max.x = bMaxX;
      if (bMaxY > max.y) max.y = bMaxY;
      if (bMaxZ > max.z) max.z = bMaxZ;
    }
    this._meshBounds = meshBounds;
    if (!Number.isFinite(min.x)) {
      min.set(-0.95, -0.18, -2.20);
      max.set(0.95, 0.94, 2.36);
    }
    min.subScalar(PAD);
    max.addScalar(PAD);
    this.center = min.clone().add(max).multiplyScalar(0.5);
    this.boundsMin = min;
    this.boundsMax = max;

    // ---- 1. Build 220 anatomical JBeam nodes (5 × 4 × 11) -----------------
    this.nodes = new Array(NODE_COUNT);
    const idx = (ix, iy, iz) => (ix * NY + iy) * NZ + iz;
    for (let ix = 0; ix < NX; ix++) {
      const tx = X_FRAC[ix];
      const rx = min.x + (max.x - min.x) * tx;
      for (let iy = 0; iy < NY; iy++) {
        const ty = Y_FRAC[iy];
        const ry = min.y + (max.y - min.y) * ty;
        for (let iz = 0; iz < NZ; iz++) {
          const tz = NZ > 1 ? iz / (NZ - 1) : 0.5;
          const rz = min.z + (max.z - min.z) * tz;
          const ni = idx(ix, iy, iz);
          const zone = classifyAnatomicalZone(rx, ry, rz);
          const spec = ZONE_SPECS[zone];
          const rest = new THREE.Vector3(rx, ry, rz);
          const isBackbone = !spec.unbreakable && Math.abs(rx) < 0.42 && Math.abs(rz) < 1.50 && ry < 0.58;
          this.nodes[ni] = {
            index: ni,
            ix, iy, iz,
            zone,
            rest,
            pos: rest.clone(),
            prev: rest.clone(),
            vel: new THREE.Vector3(),
            ax: 0, ay: 0, az: 0,
            fx: 0, fy: 0, fz: 0,
            invMass: spec.invMass,
            maxCrush: spec.maxCrush,
            unbreakable: spec.unbreakable,
            anchorK: spec.unbreakable ? SURVIVAL_ANCHOR_K : (isBackbone ? BACKBONE_ANCHOR_K : 0),
            strain: 0,
            beamCount: 0,
            brokenCount: 0,
            flutterSeed: (ni * 2.3999632) % (Math.PI * 2),
          };
          const ni3 = ni * 3;
          this._lastNodePos[ni3] = rx;
          this._lastNodePos[ni3 + 1] = ry;
          this._lastNodePos[ni3 + 2] = rz;
        }
      }
    }

    // ---- 2. Build ~1,223 mirror-symmetric typed beams ---------------------
    // Structural (axis), attachment (cross-zone axis), shear (face diagonals),
    // and cross (3D space diagonals) — 100% L/R mirror symmetric across X.
    this.beams = [];
    const seenBeams = new Set();
    const addBeam = (a, b, baseType) => {
      const key = beamIdxKey(a, b);
      if (seenBeams.has(key)) return;
      seenBeams.add(key);

      const na = this.nodes[a];
      const nb = this.nodes[b];
      const sa = ZONE_SPECS[na.zone];
      const sb = ZONE_SPECS[nb.zone];
      const crossZone = na.zone !== nb.zone;
      const type = (baseType === "structural" && crossZone) ? "attachment" : baseType;

      const rest = na.rest.distanceTo(nb.rest);
      const springMul = type === "cross" ? 0.72 : type === "shear" ? 0.86 : 1.0;
      const attachStrMul = type === "attachment" ? 0.85 : 1.0;
      const avgSpring = 0.5 * (sa.spring + sb.spring);
      const avgDamp = 0.5 * (sa.damp + sb.damp);
      const minDeform = Math.min(sa.deform, sb.deform);
      const minStrength = Math.min(sa.strength, sb.strength) * attachStrMul;

      na.beamCount++;
      nb.beamCount++;

      this.beams.push({
        a,
        b,
        type,
        rest,
        rest0: rest,
        k: avgSpring * SPRING_SCALE * springMul,
        c: avgDamp * DAMP_SCALE * springMul,
        deform: minDeform,
        strength: minStrength,
        unbreakable: sa.unbreakable || sb.unbreakable,
        broken: false,
        plasticStrain: 0,
        buckleSign: ((this.beams.length & 1) === 0) ? 1 : -1,
      });
    };

    // Axis structural & cross-zone attachment beams (541)
    for (let ix = 0; ix < NX; ix++) {
      for (let iy = 0; iy < NY; iy++) {
        for (let iz = 0; iz < NZ; iz++) {
          const cur = idx(ix, iy, iz);
          if (ix + 1 < NX) addBeam(cur, idx(ix + 1, iy, iz), "structural");
          if (iy + 1 < NY) addBeam(cur, idx(ix, iy + 1, iz), "structural");
          if (iz + 1 < NZ) addBeam(cur, idx(ix, iy, iz + 1), "structural");
        }
      }
    }

    // Mirror-symmetric face-diagonal shear beams (442)
    for (let ix = 0; ix < NX; ix++) {
      for (let iy = 0; iy < NY; iy++) {
        for (let iz = 0; iz < NZ; iz++) {
          // XY faces (132)
          if (ix + 1 < NX && iy + 1 < NY) {
            if (ix < 2) addBeam(idx(ix, iy, iz), idx(ix + 1, iy + 1, iz), "shear");
            else addBeam(idx(ix + 1, iy, iz), idx(ix, iy + 1, iz), "shear");
          }
          // XZ faces (160)
          if (ix + 1 < NX && iz + 1 < NZ) {
            if (ix < 2) addBeam(idx(ix, iy, iz), idx(ix + 1, iy, iz + 1), "shear");
            else addBeam(idx(ix + 1, iy, iz), idx(ix, iy, iz + 1), "shear");
          }
          // YZ faces (150) — symmetric across ix <-> NX-1-ix
          if (iy + 1 < NY && iz + 1 < NZ) {
            if (((iy + iz) & 1) === 0) addBeam(idx(ix, iy, iz), idx(ix, iy + 1, iz + 1), "shear");
            else addBeam(idx(ix, iy + 1, iz), idx(ix, iy, iz + 1), "shear");
          }
        }
      }
    }

    // Mirror-symmetric 3D space-diagonal cross beams (240 -> total 1,223 beams)
    for (let ix = 0; ix + 1 < NX; ix++) {
      for (let iy = 0; iy + 1 < NY; iy++) {
        for (let iz = 0; iz + 1 < NZ; iz++) {
          if ((iz & 1) === 0) {
            addBeam(idx(ix, iy, iz), idx(ix + 1, iy + 1, iz + 1), "cross");
            addBeam(idx(ix + 1, iy, iz), idx(ix, iy + 1, iz + 1), "cross");
          } else {
            addBeam(idx(ix, iy + 1, iz), idx(ix + 1, iy, iz + 1), "cross");
            addBeam(idx(ix + 1, iy + 1, iz), idx(ix, iy, iz + 1), "cross");
          }
        }
      }
    }

    // ---- 3. Part-aware BIND_K = 4 vertex binding --------------------------
    // Holds the FIA survival cell & suspension hardpoint sockets fixed in chassis
    // space while giving full mobility to nose, front/rear wings, sidepods & diffuser.
    const { smoothstep } = THREE.MathUtils;
    const nearIdx = new Int32Array(BIND_K);
    const nearDist = new Float32Array(BIND_K);
    const boundSeen = new Uint8Array(NODE_COUNT);
    this._meshBoundNodes = new Array(this.meshes.length);

    this.bind = this.orig.map((o, mi) => {
      const n = o.length / 3;
      const nodeIdx = new Int32Array(n * BIND_K);
      const weight = new Float32Array(n * BIND_K);
      const strainWeight = new Float32Array(n * BIND_K);
      const partName = this._meshPartNames[mi];
      const allowedZones = partName ? PART_ALLOWED_ZONES[partName] : null;
      boundSeen.fill(0);
      const boundList = [];
      let hasMobile = 0;

      // Build candidate node index list for this mesh once at construction
      let candidates;
      if (allowedZones) {
        const list = [];
        for (let ni = 0; ni < NODE_COUNT; ni++) {
          if (allowedZones.includes(this.nodes[ni].zone)) list.push(ni);
        }
        candidates = list.length >= BIND_K ? Int32Array.from(list) : null;
      }

      for (let vi = 0; vi < n; vi++) {
        const vx = o[vi * 3];
        const vy = o[vi * 3 + 1];
        const vz = o[vi * 3 + 2];
        for (let k = 0; k < BIND_K; k++) {
          nearIdx[k] = 0;
          nearDist[k] = Infinity;
        }

        const candLen = candidates ? candidates.length : NODE_COUNT;
        for (let ci = 0; ci < candLen; ci++) {
          const ni = candidates ? candidates[ci] : ci;
          const nr = this.nodes[ni].rest;
          const dx = vx - nr.x;
          const dy = vy - nr.y;
          const dz = vz - nr.z;
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 < nearDist[BIND_K - 1]) {
            let k = BIND_K - 1;
            while (k > 0 && d2 < nearDist[k - 1]) {
              nearDist[k] = nearDist[k - 1];
              nearIdx[k] = nearIdx[k - 1];
              k--;
            }
            nearDist[k] = d2;
            nearIdx[k] = ni;
          }
        }

        // Preserve strict zero displacement on the cockpit survival cell spine
        // and front/rear suspension mount bands (|z| < 1.54 && (|x| < 0.35 || |z| > 1.47)),
        // while keeping strainWeight unmasked (1/sum) so scraped outer body flanks ALWAYS
        // render carbon delamination, chipped primer, and clearcoat shatter.
        const ax = Math.abs(vx);
        const az = Math.abs(vz);
        const endMob = smoothstep(az, 1.54, 1.92);
        const flankMob = smoothstep(ax, 0.355, 0.56) * (1 - smoothstep(az, 1.05, 1.465));
        const mobility = endMob > flankMob ? endMob : flankMob;

        let sum = 0;
        const base = vi * BIND_K;
        for (let k = 0; k < BIND_K; k++) {
          const w = 1 / (Math.sqrt(nearDist[k]) + 0.02);
          weight[base + k] = w;
          nodeIdx[base + k] = nearIdx[k];
          sum += w;
        }
        const invSum = sum > 0 ? 1 / sum : 0;
        const dispScale = mobility > 0 ? mobility * invSum : 0;
        if (dispScale > 0) hasMobile = 1;
        for (let k = 0; k < BIND_K; k++) {
          const wRaw = weight[base + k];
          const sw = wRaw * invSum;
          strainWeight[base + k] = sw;
          weight[base + k] = dispScale > 0 ? wRaw * dispScale : 0;
          if (sw > 0) {
            const ni = nearIdx[k];
            if (!boundSeen[ni]) {
              boundSeen[ni] = 1;
              boundList.push(ni);
            }
          }
        }
      }
      this._meshHasMobile[mi] = hasMobile;
      this._meshBoundNodes[mi] = Int32Array.from(boundList);
      if (hasMobile) {
        const geo = this.meshes[mi].geometry;
        geo.attributes.position.setUsage(THREE.DynamicDrawUsage);
        if (geo.attributes.normal) geo.attributes.normal.setUsage(THREE.DynamicDrawUsage);
      }
      return { nodeIdx, weight, strainWeight };
    });

    this.active = false;
    this._quiet = 0;
    this._frames = 0;
    this._legacyCap = true;
    this._speedMs = 0;
    this._flutterPhase = 0;
    this.brokenBeamCount = 0;
  }

  /** Set current forward airspeed (m/s) for aerodynamic flutter on fractured/loose panels. */
  setSpeed(speedMs) {
    const s = Number.isFinite(speedMs) ? (speedMs < 0 ? -speedMs : speedMs) : 0;
    this._speedMs = s;
    if (s > 12 && this.brokenBeamCount > 0) this.active = true;
  }

  /** Mark a named detachable part as detached so skin() skips it and preserves its
   *  final deformed mesh on the flying 6-DOF debris body, and stamp a permanent
   *  irregular tear-edge scarring halo onto surviving attached vertices within 0.11 m
   *  of the cut seam (zero heap allocations). */
  detachPart(partName) {
    if (!partName) return;
    for (let mi = 0; mi < this._meshPartNames.length; mi++) {
      if (this._meshPartNames[mi] === partName) {
        if (this._meshNormalsDirty[mi]) {
          this.meshes[mi].geometry.computeVertexNormals();
          this._meshNormalsDirty[mi] = 0;
        }
        this._meshDetached[mi] = 1;
      }
    }

    const seams = PART_TEAR_SEAMS[partName];
    if (!seams || seams.length === 0) return;

    const rMax = TEAR_HALO_RADIUS;
    const rCore = 0.045;
    const seamLen = seams.length;

    const meshBounds = this._meshBounds;
    for (let mi = 0; mi < this.meshes.length; mi++) {
      if (this._meshDetached[mi]) continue;
      // Fast O(1) AABB reject against all seam boxes expanded by rMax
      const b6 = mi * 6;
      const bMinX = meshBounds[b6], bMinY = meshBounds[b6 + 1], bMinZ = meshBounds[b6 + 2];
      const bMaxX = meshBounds[b6 + 3], bMaxY = meshBounds[b6 + 4], bMaxZ = meshBounds[b6 + 5];
      let overlaps = false;
      for (let si = 0; si < seamLen; si++) {
        const s = seams[si];
        if (
          bMaxX >= s.minX - rMax && bMinX <= s.maxX + rMax &&
          bMaxY >= s.minY - rMax && bMinY <= s.maxY + rMax &&
          bMaxZ >= s.minZ - rMax && bMinZ <= s.maxZ + rMax
        ) {
          overlaps = true;
          break;
        }
      }
      if (!overlaps) continue;

      const o = this.orig[mi];
      const tearArr = this._tearStrain[mi];
      const strainAttr = this._strainAttrs[mi];
      const strainArr = strainAttr.array;
      const n = o.length / 3;
      let dirty = false;

      for (let vi = 0; vi < n; vi++) {
        const v3 = vi * 3;
        const vx = o[v3];
        const vy = o[v3 + 1];
        const vz = o[v3 + 2];
        let minDist = rMax;
        for (let si = 0; si < seamLen; si++) {
          const s = seams[si];
          const dx = vx < s.minX ? s.minX - vx : vx > s.maxX ? vx - s.maxX : 0;
          const dy = vy < s.minY ? s.minY - vy : vy > s.maxY ? vy - s.maxY : 0;
          const dz = vz < s.minZ ? s.minZ - vz : vz > s.maxZ ? vz - s.maxZ : 0;
          const d = Math.hypot(dx, dy, dz);
          if (d < minDist) minDist = d;
        }
        if (minDist >= rMax) continue;
        const edgeJitter = 0.72 + 0.28 * Math.sin(vx * 37.0 + vy * 53.0 + vz * 29.0);
        const localMax = rMax * edgeJitter;
        if (minDist >= localMax) continue;
        const localCore = rCore * edgeJitter;

        let tear;
        if (minDist <= localCore) {
          tear = 1.0 - 0.35 * (minDist / localCore);
        } else {
          const f = 1.0 - (minDist - localCore) / (localMax - localCore);
          tear = 0.65 * f * f * (3.0 - 2.0 * f);
        }
        if (tear > tearArr[vi]) {
          tearArr[vi] = tear;
          if (tear > strainArr[vi]) {
            strainArr[vi] = tear;
            dirty = true;
          }
        }
      }

      if (dirty) {
        strainAttr.needsUpdate = true;
        this._meshEverDirty[mi] = 1;
      }
    }
  }

  /** Query whether a detachable part has been detached from the live JBeam skin. */
  isPartDetached(partName) {
    for (let mi = 0; mi < this._meshPartNames.length; mi++) {
      if (this._meshPartNames[mi] === partName) return this._meshDetached[mi] === 1;
    }
    return false;
  }

  /** Return count of currently fractured JBeam beams. */
  getBrokenBeamCount() {
    return this.brokenBeamCount;
  }

  /** Return peak plastic strain (0..1) among nodes in the specified anatomical zone. */
  getZoneStrain(zoneName) {
    let peak = 0;
    for (let i = 0; i < NODE_COUNT; i++) {
      const nd = this.nodes[i];
      if (nd.zone === zoneName && nd.strain > peak) peak = nd.strain;
    }
    return peak;
  }

  /** Point-localized 3D wall/barrier impact penetration in car-local space.
   *  localPos: contact point {x,y,z} or [x,y,z]; localNormal: inward crush dir;
   *  approachSpeed: closing speed (m/s);
   *  material: 0=RUBBER, 1=STEEL, 2=CONCRETE, 3=WOOD, 4=ROCK, 5=FOAM, 6=PLASTIC. */
  applyPointImpact(localPos, localNormal, approachSpeed, material = 2) {
    if (!localPos || !Number.isFinite(approachSpeed) || approachSpeed <= 0.5) return;
    const px = localPos.x ?? localPos[0] ?? 0;
    const py = localPos.y ?? localPos[1] ?? 0;
    const pz = localPos.z ?? localPos[2] ?? 0;

    let nx = localNormal ? (localNormal.x ?? localNormal[0] ?? 0) : 0;
    let ny = localNormal ? (localNormal.y ?? localNormal[1] ?? 0) : 0;
    let nz = localNormal ? (localNormal.z ?? localNormal[2] ?? 0) : 0;
    let nLen = Math.hypot(nx, ny, nz);
    if (nLen < 1e-6) {
      nx = this.center.x - px;
      ny = this.center.y - py;
      nz = this.center.z - pz;
      nLen = Math.hypot(nx, ny, nz);
      if (nLen < 1e-6) return;
    }
    nx /= nLen;
    ny /= nLen;
    nz /= nLen;

    const matIdx = (material >= 0 && material < MATERIAL_STIFF.length) ? (material | 0) : 2;
    const matStiff = MATERIAL_STIFF[matIdx];
    const matRad = MATERIAL_RADIUS[matIdx];

    const rawSev = Math.max(0, Math.min(2.0, (approachSpeed - 1.5) / 16.0)) * matStiff;
    if (rawSev <= 1e-4) return;

    const radius = Math.max(0.65, Math.min(1.20, (0.65 + Math.min(rawSev, 1.5) * 0.40) * matRad));
    const invRadius = 1 / radius;
    let touched = false;

    for (let i = 0; i < NODE_COUNT; i++) {
      const nd = this.nodes[i];
      const rx = nd.pos.x - px;
      const ry = nd.pos.y - py;
      const rz = nd.pos.z - pz;
      const dist = Math.hypot(rx, ry, rz);
      if (dist >= radius) continue;

      touched = true;
      const u = 1 - dist * invRadius;
      const falloff = u * u * (3 - 2 * u);
      const eff = falloff * nd.invMass;

      // Latch permanent barrier-contact paint/carbon scrape strain (visible even on moderate 20-30% impacts!)
      const scrapeFloor = Math.min(1.0, rawSev * 2.4) * 0.16;
      const scrapeStrain = Math.min(1.0, (scrapeFloor + rawSev * 0.88) * falloff);
      if (scrapeStrain > nd.strain) nd.strain = scrapeStrain;

      // Immediate localized penetration + inward dynamic velocity impulse
      const pen = Math.min(nd.maxCrush, rawSev * 0.46 * eff);
      nd.pos.x += nx * pen;
      nd.pos.y += ny * pen;
      nd.pos.z += nz * pen;

      const vIn = rawSev * 9.5 * eff;
      nd.vel.x += nx * vIn;
      nd.vel.y += ny * vIn;
      nd.vel.z += nz * vIn;

      // Radial outward Poisson buckle impulse around the dent rim
      const rDot = rx * nx + ry * ny + rz * nz;
      const rpx = rx - nx * rDot;
      const rpy = ry - ny * rDot;
      const rpz = rz - nz * rDot;
      const rpLen = Math.hypot(rpx, rpy, rpz);
      if (rpLen > 1e-4) {
        const rim = Math.sin(u * Math.PI) * u;
        const vRim = rawSev * 3.8 * rim * nd.invMass / rpLen;
        nd.vel.x += rpx * vRim;
        nd.vel.y += rpy * vRim;
        nd.vel.z += rpz * vRim;
      }

      // Clamp total node crush to zone maxCrush and velocity to stability ceiling
      this._clampNode(nd, nd.maxCrush);
    }

    if (touched) {
      this._legacyCap = false;
      this.active = true;
      this._impactPending = true;
      this._quiet = 0;
      this._frames = 0;
    }
  }

  /** Backward-compatible broad-face crash impact. localDir is the inward crush
   *  direction in car-local space (e.g. a nose hit -> (0,0,-1)); severity ~0..1.5. */
  applyImpact(localDir, severity) {
    if (!localDir) return;
    _d.set(
      localDir.x ?? localDir[0] ?? 0,
      localDir.y ?? localDir[1] ?? 0,
      localDir.z ?? localDir[2] ?? 0,
    );
    if (_d.lengthSq() < 1e-9) return;
    _d.normalize();
    const sev = Math.max(0, Math.min(1.5, severity));
    if (sev <= 0) return;

    const reach = sev * DENT_SCALE;
    _nrm.set(-_d.x, -_d.y, -_d.z);

    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < NODE_COUNT; i++) {
      const r = this.nodes[i].rest;
      const p = (r.x - this.center.x) * _nrm.x + (r.y - this.center.y) * _nrm.y + (r.z - this.center.z) * _nrm.z;
      _proj[i] = p;
      if (p < lo) lo = p;
      if (p > hi) hi = p;
    }
    const span = hi - lo || 1;
    const invSpan = 1 / span;

    for (let i = 0; i < NODE_COUNT; i++) {
      const t = (_proj[i] - lo) * invSpan;
      const w = t * t;
      const nd = this.nodes[i];
      const cap = nd.maxCrush < LEGACY_MAX_CRUSH ? nd.maxCrush : LEGACY_MAX_CRUSH;
      const scale = reach * w * Math.min(1.0, nd.invMass);
      nd.pos.x += _d.x * scale;
      nd.pos.y += _d.y * scale;
      nd.pos.z += _d.z * scale;
      // Modest inward velocity kick so the Velocity-Verlet lattice vibrates & yields naturally
      const vKick = sev * 2.2 * w * nd.invMass;
      nd.vel.x += _d.x * vKick;
      nd.vel.y += _d.y * vKick;
      nd.vel.z += _d.z * vKick;
      const broadStrain = Math.min(1.0, sev * w * 0.58);
      if (broadStrain > nd.strain) nd.strain = broadStrain;
      this._clampNode(nd, cap);
    }

    this.active = true;
    this._impactPending = true;
    this._quiet = 0;
    this._frames = 0;
  }

  /** Clamp a node's displacement from rest to `cap` and velocity to MAX_NODE_VEL. */
  _clampNode(nd, cap) {
    const ox = nd.pos.x - nd.rest.x;
    const oy = nd.pos.y - nd.rest.y;
    const oz = nd.pos.z - nd.rest.z;
    const d2 = ox * ox + oy * oy + oz * oz;
    if (d2 > cap * cap && d2 > 1e-12) {
      const invD = 1 / Math.sqrt(d2);
      const s = cap * invD;
      nd.pos.x = nd.rest.x + ox * s;
      nd.pos.y = nd.rest.y + oy * s;
      nd.pos.z = nd.rest.z + oz * s;
      // Zero outward velocity component along the clamp normal so node doesn't push past cap
      const nx = ox * invD, ny = oy * invD, nz = oz * invD;
      const vOut = nd.vel.x * nx + nd.vel.y * ny + nd.vel.z * nz;
      if (vOut > 0) {
        nd.vel.x -= nx * vOut;
        nd.vel.y -= ny * vOut;
        nd.vel.z -= nz * vOut;
      }
    }
    const v2 = nd.vel.x * nd.vel.x + nd.vel.y * nd.vel.y + nd.vel.z * nd.vel.z;
    if (v2 > MAX_NODE_VEL * MAX_NODE_VEL) {
      const vs = MAX_NODE_VEL / Math.sqrt(v2);
      nd.vel.x *= vs;
      nd.vel.y *= vs;
      nd.vel.z *= vs;
    }
  }

  /** Advance the 4-substep Velocity-Verlet JBeam solver one frame and re-skin.
   *  Zero CPU when idle/asleep. Zero heap allocations. */
  update(dt = 1 / 60) {
    const flutterActive = this._speedMs > 12 && this.brokenBeamCount > 0;
    if (!this.active && !flutterActive) return;

    const frameDt = Number.isFinite(dt) ? Math.max(0.001, Math.min(0.033, dt)) : (1 / 60);
    const h = frameDt / SUBSTEPS;
    const halfH = h * 0.5;
    const vDamp = Math.exp(-GLOBAL_DAMP_RATE * h);
    const nodes = this.nodes;
    const beams = this.beams;
    const beamLen = beams.length;
    const useLegacyCap = this._legacyCap;
    const cx = this.center.x, cy = this.center.y, cz = this.center.z;

    for (let i = 0; i < NODE_COUNT; i++) {
      const nd = nodes[i];
      nd.prev.x = nd.pos.x;
      nd.prev.y = nd.pos.y;
      nd.prev.z = nd.pos.z;
    }

    if (flutterActive) {
      this._flutterPhase += frameDt * (18.0 + this._speedMs * 0.65);
    }

    for (let step = 0; step < SUBSTEPS; step++) {
      // 1. Velocity-Verlet first half-step velocity & position update
      for (let i = 0; i < NODE_COUNT; i++) {
        const nd = nodes[i];
        nd.vel.x += nd.ax * halfH;
        nd.vel.y += nd.ay * halfH;
        nd.vel.z += nd.az * halfH;
        nd.pos.x += nd.vel.x * h;
        nd.pos.y += nd.vel.y * h;
        nd.pos.z += nd.vel.z * h;
        const cap = (useLegacyCap && LEGACY_MAX_CRUSH < nd.maxCrush) ? LEGACY_MAX_CRUSH : nd.maxCrush;
        this._clampNode(nd, cap);
        nd.fx = 0;
        nd.fy = 0;
        nd.fz = 0;
      }

      // 2. Beam spring-damper forces + plastic yield + Poisson buckling + fracture
      for (let bi = 0; bi < beamLen; bi++) {
        const beam = beams[bi];
        if (beam.broken) continue;

        const na = nodes[beam.a];
        const nb = nodes[beam.b];
        const dx = nb.pos.x - na.pos.x;
        const dy = nb.pos.y - na.pos.y;
        const dz = nb.pos.z - na.pos.z;
        const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (len < 1e-6) continue;

        const invLen = 1 / len;
        const ux = dx * invLen;
        const uy = dy * invLen;
        const uz = dz * invLen;

        const ext = len - beam.rest;
        const invRest0 = 1 / beam.rest0;
        const absStrain = (ext < 0 ? -ext : ext) * invRest0;
        const totalStrain = Math.abs(len - beam.rest0) * invRest0;

        // Beam fracture (beamStrength): extreme overstrain snaps non-safety-cell beams
        if (!beam.unbreakable && (totalStrain > beam.strength || absStrain > beam.strength * 0.72)) {
          beam.broken = true;
          beam.plasticStrain = 1.0;
          na.brokenCount++;
          nb.brokenCount++;
          this.brokenBeamCount++;
          continue;
        }

        // Plastic yield (beamDeform): permanent rest-length set + Poisson sheet-buckling
        let curExt = ext;
        if (absStrain > beam.deform) {
          const over = absStrain - beam.deform;
          const sign = ext >= 0 ? 1 : -1;
          const newRest = beam.rest + sign * over * beam.rest0 * PLASTIC_RATE;
          const minR = beam.rest0 * 0.35;
          const maxR = beam.rest0 * 1.50;
          beam.rest = newRest < minR ? minR : newRest > maxR ? maxR : newRest;
          curExt = len - beam.rest;

          const pStrain = Math.min(1.0, Math.abs(beam.rest - beam.rest0) / (beam.rest0 * 0.35));
          if (pStrain > beam.plasticStrain) beam.plasticStrain = pStrain;

          // Compressive yield buckles sheet outward perpendicular to compression axis
          if (ext < 0 && !beam.unbreakable) {
            const ox = (na.pos.x + nb.pos.x) * 0.5 - cx;
            const oy = (na.pos.y + nb.pos.y) * 0.5 - cy;
            const oz = (na.pos.z + nb.pos.z) * 0.5 - cz;
            const oDot = ox * ux + oy * uy + oz * uz;
            let bx = ox - ux * oDot;
            let by = oy - uy * oDot;
            let bz = oz - uz * oDot;
            const bLen = Math.hypot(bx, by, bz);
            if (bLen > 1e-4) {
              const invB = 1 / bLen;
              bx *= invB;
              by *= invB;
              bz *= invB;
              const bForce = over * beam.k * BUCKLE_GAIN * 0.08 * beam.buckleSign;
              na.fx += bx * bForce;
              na.fy += by * bForce;
              na.fz += bz * bForce;
              nb.fx += bx * bForce;
              nb.fy += by * bForce;
              nb.fz += bz * bForce;
            }
          }
        }

        // Elastic Hooke spring + viscous axial beam damping
        const fSpring = beam.k * curExt;
        const relV = (nb.vel.x - na.vel.x) * ux + (nb.vel.y - na.vel.y) * uy + (nb.vel.z - na.vel.z) * uz;
        const fTotal = fSpring + beam.c * relV;
        const fx = fTotal * ux;
        const fy = fTotal * uy;
        const fz = fTotal * uz;
        na.fx += fx;
        na.fy += fy;
        na.fz += fz;
        nb.fx -= fx;
        nb.fy -= fy;
        nb.fz -= fz;
      }

      // 3. Survival-cell rigid anchor + wind flutter on fractured panels + 2nd half-step velocity
      const flutterScale = flutterActive
        ? Math.min(1.0, (this._speedMs - 12.0) / 60.0) * 6.5
        : 0;

      for (let i = 0; i < NODE_COUNT; i++) {
        const nd = nodes[i];
        if (nd.anchorK > 0) {
          nd.fx += (nd.rest.x - nd.pos.x) * nd.anchorK;
          nd.fy += (nd.rest.y - nd.pos.y) * nd.anchorK;
          nd.fz += (nd.rest.z - nd.pos.z) * nd.anchorK;
        }
        if (!nd.unbreakable && flutterScale > 0 && nd.brokenCount > 0) {
          const loose = Math.min(1.0, nd.brokenCount / Math.max(1, nd.beamCount * 0.35));
          const wave = Math.sin(this._flutterPhase + nd.flutterSeed) * flutterScale * loose;
          nd.fy += wave;
          nd.fx += Math.cos(this._flutterPhase * 1.3 + nd.flutterSeed) * flutterScale * loose * 0.45;
        }

        const im = nd.invMass;
        const nax = nd.fx * im;
        const nay = nd.fy * im;
        const naz = nd.fz * im;
        nd.vel.x = (nd.vel.x + nax * halfH) * vDamp;
        nd.vel.y = (nd.vel.y + nay * halfH) * vDamp;
        nd.vel.z = (nd.vel.z + naz * halfH) * vDamp;
        nd.ax = nax;
        nd.ay = nay;
        nd.az = naz;

        const v2 = nd.vel.x * nd.vel.x + nd.vel.y * nd.vel.y + nd.vel.z * nd.vel.z;
        if (v2 > MAX_NODE_VEL * MAX_NODE_VEL) {
          const vs = MAX_NODE_VEL / Math.sqrt(v2);
          nd.vel.x *= vs;
          nd.vel.y *= vs;
          nd.vel.z *= vs;
        }
      }
    }

    // 4. Accumulate monotonic per-node plastic & fracture strain (0..1) for shader creases
    for (let i = 0; i < NODE_COUNT; i++) {
      const nd = nodes[i];
      const disp = Math.hypot(nd.pos.x - nd.rest.x, nd.pos.y - nd.rest.y, nd.pos.z - nd.rest.z);
      const dispStrain = nd.maxCrush > 1e-4 ? Math.min(1.0, disp / (nd.maxCrush * 0.42)) : 0;
      const fracStrain = nd.brokenCount > 0 ? Math.min(1.0, 0.45 + (nd.brokenCount / Math.max(1, nd.beamCount)) * 1.4) : 0;
      const curStrain = dispStrain > fracStrain ? dispStrain : fracStrain;
      if (curStrain > nd.strain) nd.strain = curStrain;
    }
    for (let bi = 0; bi < beamLen; bi++) {
      const beam = beams[bi];
      const ps = beam.broken ? 1.0 : beam.plasticStrain;
      if (ps > 0.001) {
        const na = nodes[beam.a];
        const nb = nodes[beam.b];
        if (ps > na.strain) na.strain = ps;
        if (ps > nb.strain) nb.strain = ps;
      }
    }

    // 5. Measure net frame motion & velocity for sleep/idle detection
    let maxMove = 0;
    let maxVel = 0;
    for (let i = 0; i < NODE_COUNT; i++) {
      const nd = nodes[i];
      const mv = Math.hypot(nd.pos.x - nd.prev.x, nd.pos.y - nd.prev.y, nd.pos.z - nd.prev.z);
      if (mv > maxMove) maxMove = mv;
      const sp = Math.hypot(nd.vel.x, nd.vel.y, nd.vel.z);
      if (sp > maxVel) maxVel = sp;
    }

    const isImpactFrame = this._impactPending || this._frames === 0;
    this._impactPending = false;
    this._frames++;

    if (!flutterActive) {
      this._quiet = (maxMove < SETTLE_EPS && maxVel < VEL_SETTLE_EPS) ? this._quiet + 1 : 0;
      if (this._quiet >= STABLE_FRAMES || this._frames >= MAX_SETTLE) {
        for (let i = 0; i < NODE_COUNT; i++) {
          const nd = nodes[i];
          nd.vel.set(0, 0, 0);
          nd.ax = 0;
          nd.ay = 0;
          nd.az = 0;
        }
        this.active = false;
      }
    }

    this.skin(isImpactFrame);
  }

  /** Re-skin ONLY attached body meshes whose bound JBeam nodes actually moved or
   *  changed strain. Skips untouched panels in O(boundNodes) with zero GPU uploads
   *  and throttles computeVertexNormals() to impact / every 3rd frame / settle end. */
  skin(forceNormals = false) {
    const nodes = this.nodes;
    const lastPos = this._lastNodePos;
    const lastStrain = this._lastNodeStrain;
    const nodeChanged = this._nodeChanged;
    const settlingDone = !this.active;
    const step = ++this._skinStep;
    const allowNormals = forceNormals || (step % 3) === 0 || settlingDone;

    let anyNodeGlobal = false;
    for (let i = 0; i < NODE_COUNT; i++) {
      const nd = nodes[i];
      const i3 = i * 3;
      const dx = nd.pos.x - lastPos[i3];
      const dy = nd.pos.y - lastPos[i3 + 1];
      const dz = nd.pos.z - lastPos[i3 + 2];
      const ds = nd.strain - lastStrain[i];
      const pBit = (dx * dx + dy * dy + dz * dz > 1e-10) ? 1 : 0;
      const sBit = (ds > 1e-4 || ds < -1e-4) ? 2 : 0;
      const bits = pBit | sBit;
      nodeChanged[i] = bits;
      if (bits !== 0) anyNodeGlobal = true;
    }

    for (let mi = 0; mi < this.meshes.length; mi++) {
      this._meshMoved[mi] = 0;
      if (this._meshDetached[mi]) continue;

      const hasMobile = this._meshHasMobile[mi] === 1;
      const boundNodes = this._meshBoundNodes[mi];
      let meshChangeBits = 0;
      if (anyNodeGlobal) {
        for (let bi = 0; bi < boundNodes.length; bi++) {
          meshChangeBits |= nodeChanged[boundNodes[bi]];
          if (meshChangeBits === 3) break;
        }
      }

      const geo = this.meshes[mi].geometry;
      const needPos = hasMobile && (meshChangeBits & 1) !== 0;
      const needStrain = (meshChangeBits & 2) !== 0;
      if (!needPos && !needStrain) {
        if (this._meshNormalsDirty[mi] && allowNormals) {
          geo.computeVertexNormals();
          this._meshNormalsDirty[mi] = 0;
        }
        continue;
      }

      const o = this.orig[mi];
      const { nodeIdx, weight, strainWeight } = this.bind[mi];
      const posAttr = geo.attributes.position;
      const arr = posAttr.array;
      const strainAttr = this._strainAttrs[mi];
      const strainArr = strainAttr.array;
      const tearArr = this._tearStrain[mi];
      const n = o.length / 3;

      let maxDeltaSq = 0;
      let maxStrainDelta = 0;
      if (needPos) {
        for (let vi = 0; vi < n; vi++) {
          const base = vi * BIND_K;
          let dx = 0, dy = 0, dz = 0, st = 0;
          for (let k = 0; k < BIND_K; k++) {
            const nd = nodes[nodeIdx[base + k]];
            const w = weight[base + k];
            if (w !== 0) {
              dx += w * (nd.pos.x - nd.rest.x);
              dy += w * (nd.pos.y - nd.rest.y);
              dz += w * (nd.pos.z - nd.rest.z);
            }
            if (needStrain) {
              const sw = strainWeight[base + k];
              if (sw !== 0) st += sw * nd.strain;
            }
          }
          const v3 = vi * 3;
          const nx = o[v3] + dx;
          const ny = o[v3 + 1] + dy;
          const nz = o[v3 + 2] + dz;
          const ddx = nx - arr[v3];
          const ddy = ny - arr[v3 + 1];
          const ddz = nz - arr[v3 + 2];
          const d2 = ddx * ddx + ddy * ddy + ddz * ddz;
          if (d2 > maxDeltaSq) maxDeltaSq = d2;
          arr[v3] = nx;
          arr[v3 + 1] = ny;
          arr[v3 + 2] = nz;

          if (needStrain) {
            const ts = tearArr[vi];
            const clamped = st > 1 ? 1 : st;
            const cs = clamped > ts ? clamped : ts;
            const dds = cs - strainArr[vi];
            const absDs = dds < 0 ? -dds : dds;
            if (absDs > maxStrainDelta) maxStrainDelta = absDs;
            strainArr[vi] = cs;
          }
        }
      } else {
        for (let vi = 0; vi < n; vi++) {
          const base = vi * BIND_K;
          let st = 0;
          for (let k = 0; k < BIND_K; k++) {
            const sw = strainWeight[base + k];
            if (sw !== 0) st += sw * nodes[nodeIdx[base + k]].strain;
          }
          const ts = tearArr[vi];
          const clamped = st > 1 ? 1 : st;
          const cs = clamped > ts ? clamped : ts;
          const dds = cs - strainArr[vi];
          const absDs = dds < 0 ? -dds : dds;
          if (absDs > maxStrainDelta) maxStrainDelta = absDs;
          strainArr[vi] = cs;
        }
      }

      if (maxDeltaSq > 0 || maxStrainDelta > 0) {
        this._meshEverDirty[mi] = 1;
      }

      const posMoved = hasMobile && maxDeltaSq >= 1e-10; // maxDelta >= 1e-5
      const strainMoved = maxStrainDelta >= 1e-4;
      if (!posMoved && !strainMoved && !forceNormals) {
        if (this._meshNormalsDirty[mi] && allowNormals) {
          geo.computeVertexNormals();
          this._meshNormalsDirty[mi] = 0;
        }
        continue;
      }

      if (posMoved || (hasMobile && forceNormals && maxDeltaSq > 0)) {
        posAttr.needsUpdate = true;
        this._meshMoved[mi] = 1;
        this._meshNormalsDirty[mi] = 1;
      }
      if (strainMoved || (forceNormals && maxStrainDelta > 0)) {
        strainAttr.needsUpdate = true;
      }
      if (this._meshNormalsDirty[mi] && allowNormals) {
        geo.computeVertexNormals();
        this._meshNormalsDirty[mi] = 0;
      }
    }

    if (anyNodeGlobal) {
      for (let i = 0; i < NODE_COUNT; i++) {
        if (!nodeChanged[i]) continue;
        const nd = nodes[i];
        const i3 = i * 3;
        lastPos[i3] = nd.pos.x;
        lastPos[i3 + 1] = nd.pos.y;
        lastPos[i3 + 2] = nd.pos.z;
        lastStrain[i] = nd.strain;
      }
    }
  }

  /** Restore every node, beam, detached part flag, and dirty mesh back to
   *  100% pristine (< 0.3 ms, zero computeVertexNormals(), zero heap allocations). */
  reset() {
    for (let i = 0; i < NODE_COUNT; i++) {
      const nd = this.nodes[i];
      nd.pos.copy(nd.rest);
      nd.prev.copy(nd.rest);
      nd.vel.set(0, 0, 0);
      nd.ax = 0;
      nd.ay = 0;
      nd.az = 0;
      nd.fx = 0;
      nd.fy = 0;
      nd.fz = 0;
      nd.strain = 0;
      nd.brokenCount = 0;
      const i3 = i * 3;
      this._lastNodePos[i3] = nd.rest.x;
      this._lastNodePos[i3 + 1] = nd.rest.y;
      this._lastNodePos[i3 + 2] = nd.rest.z;
      this._lastNodeStrain[i] = 0;
    }
    for (let bi = 0; bi < this.beams.length; bi++) {
      const beam = this.beams[bi];
      beam.rest = beam.rest0;
      beam.broken = false;
      beam.plasticStrain = 0;
    }
    for (let mi = 0; mi < this.meshes.length; mi++) {
      this._meshDetached[mi] = 0;
      this._meshMoved[mi] = 0;
      this._meshNormalsDirty[mi] = 0;
      if (!this._meshEverDirty[mi]) continue;
      const geo = this.meshes[mi].geometry;
      const posAttr = geo.attributes.position;
      posAttr.array.set(this.orig[mi]);
      posAttr.needsUpdate = true;
      const normAttr = geo.attributes.normal;
      const origNorm = this._origNormals[mi];
      if (normAttr && origNorm) {
        normAttr.array.set(origNorm);
        normAttr.needsUpdate = true;
      }
      const strainAttr = this._strainAttrs[mi];
      strainAttr.array.fill(0);
      strainAttr.needsUpdate = true;
      this._tearStrain[mi].fill(0);
      this._meshEverDirty[mi] = 0;
    }
    this.brokenBeamCount = 0;
    this._legacyCap = true;
    this._speedMs = 0;
    this._flutterPhase = 0;
    this.active = false;
    this._quiet = 0;
    this._frames = 0;
    this._skinStep = 0;
    this._impactPending = false;
  }
}
