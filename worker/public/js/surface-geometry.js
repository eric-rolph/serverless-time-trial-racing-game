// Read-only sampling of the rendered track. Each tyre can be on a different
// side of the narrow shoulder between a raised kerb and a gravel trap.
import { HUB_F, HUB_R, HUB_X } from "./car-size.js";
import { wheelSurfaces } from "./acoustics.js";
import { hasRoadState } from "./road-state.js";

const clamp = n => Math.max(0, Math.min(1, n));
const smooth = x => x*x*(3 - 2*x);
const cell = p => Math.floor(p / 12);
const key = (x, z) => x * 65536 + z;

// Maximum of the TRK1 v2 profile .5 + .46 sin(p) - .10 sin(2p).
const RIB_CREST = Math.acos((.46 - Math.sqrt(.46*.46 + .32)) / .8) / (2*Math.PI);

function ribRate(track, state, wheel, x, y, z, best, map, i) {
  const velocity = state.linVel, q = state.quat;
  if (!velocity) return -1;
  const jounce = wheel?.compression;
  if (wheel?.pos && q && Number.isFinite(jounce)) {
    const travel = .31 - jounce; // vehicle.c, spring rest length
    x += 2 * travel * (q[0]*q[1] - q[2]*q[3]);
    y += travel * (1 - 2*(q[0]*q[0] + q[2]*q[2]));
    z += 2 * travel * (q[1]*q[2] + q[0]*q[3]);
  }
  let vx = velocity[0], vy = velocity[1], vz = velocity[2];
  const spin = state.angVel;
  if (spin) {
    const rx = x - state.pos[0], ry = y - state.pos[1], rz = z - state.pos[2];
    vx += spin[1]*rz - spin[2]*ry;
    vy += spin[2]*rx - spin[0]*rz;
    vz += spin[0]*ry - spin[1]*rx;
  }

  // Pick the closest 3D station, then choose its incoming or outgoing
  // segment by its tangent. On the outside of a bend BOTH chords can
  // project to one endpoint. Picking by chord distance skips half a rib.
  const points = track.center, n = points.length;
  let closest = Infinity, j = best;
  for (let offset = -2; offset <= 2; ++offset) {
    const m = (best+offset+n) % n, p = points[m];
    const d = (x-p[0])**2 + (y-p[1])**2 + (z-p[2])**2;
    if (d < closest) { closest = d; j = m; }
  }
  const p = points[j], t = track.tangent[j];
  if ((x-p[0])*t[0] + (y-p[1])*t[1] + (z-p[2])*t[2] < 0) j = (j+n-1)%n;
  const h = (j+n-1)%n, k = (j+1)%n, l = (k+1)%n;
  const a = points[h], b = points[j], c = points[k], d = points[l];
  const ta = track.tangent[h], tb = track.tangent[j], tc = track.tangent[k], td = track.tangent[l];
  const dx = c[0]-b[0], dy = c[1]-b[1], dz = c[2]-b[2];
  const length2 = dx*dx + dy*dy + dz*dz;
  if (!(length2 > 1e-8)) return -1;
  let u = clamp(((x-b[0])*dx + (y-b[1])*dy + (z-b[2])*dz) / length2);
  // Each ring in makeKerbSampler lies in (C(u) - P)·T(u) = 0. T is
  // interpolated separately from the centre C. Use two Newton steps and
  // differentiate the same constraint for wheel velocity V:
  // du/dt = V·T / (C'·T + (C - P)·T'). T need not be normalised.
  let denominator = 0, ex = 0, ey = 0, ez = 0, tx = 0, ty = 0, tz = 0;
  for (let step = 0; step <= 2; step++) {
    const u2 = u*u;
    const w0 = -.5*u*(1-u)*(1-u), w1 = 1 + u2*(1.5*u-2.5);
    const w2 = .5*u + u2*(2-1.5*u), w3 = .5*u2*(u-1);
    ex = w0*a[0]+w1*b[0]+w2*c[0]+w3*d[0]-x;
    ey = w0*a[1]+w1*b[1]+w2*c[1]+w3*d[1]-y;
    ez = w0*a[2]+w1*b[2]+w2*c[2]+w3*d[2]-z;
    tx = w0*ta[0]+w1*tb[0]+w2*tc[0]+w3*td[0];
    ty = w0*ta[1]+w1*tb[1]+w2*tc[1]+w3*td[1];
    tz = w0*ta[2]+w1*tb[2]+w2*tc[2]+w3*td[2];
    const f0 = -.5+2*u-1.5*u2, f1 = -5*u+4.5*u2, f2 = .5+4*u-4.5*u2, f3 = 1.5*u2-u;
    denominator =
      tx*(f0*a[0]+f1*b[0]+f2*c[0]+f3*d[0]) + ex*(f0*ta[0]+f1*tb[0]+f2*tc[0]+f3*td[0])
      + ty*(f0*a[1]+f1*b[1]+f2*c[1]+f3*d[1]) + ey*(f0*ta[1]+f1*tb[1]+f2*tc[1]+f3*td[1])
      + tz*(f0*a[2]+f1*b[2]+f2*c[2]+f3*d[2]) + ez*(f0*ta[2]+f1*tb[2]+f2*tc[2]+f3*td[2]);
    if (!(denominator > 1e-8)) return -1;
    if (step < 2) u = clamp(u - (ex*tx + ey*ty + ez*tz)/denominator);
  }
  const numerator = vx*tx + vy*ty + vz*tz;
  // The surface ID includes the smooth margin beyond the last raised
  // part of the profile. The initial hit is independent of the repeats.
  const g = 1-u, up = track.up[j], next = track.up[k];
  const ux = g*up[0]+u*next[0], uy = g*up[1]+u*next[1], uz = g*up[2]+u*next[2];
  const lx = uy*tz-uz*ty, ly = uz*tx-ux*tz, lz = ux*ty-uy*tx;
  const lateral = Math.abs(ex*lx + ey*ly + ez*lz) / Math.sqrt(lx*lx + ly*ly + lz*lz);
  const over = lateral - .5*(g*track.width[j] + u*track.width[k]);
  const { kappa, sCum } = map;
  const curvature = kappa ? Math.abs(g*kappa[j]+u*kappa[k]) : .025;
  if (over <= 0 || over >= 1.1 || curvature <= .022) return 0;
  // Fraction of the saw height under this wheel. Legacy road.c has
  // two full sinusoidal cycles per chord with no shoulder taper.
  const legacy = track.bytes?.[4] === 1;
  map.ribDepth[i] = legacy ? 1 : smooth(clamp((curvature-.022)/.003)) *
    smooth(clamp(over/.16)) * smooth(clamp((1.1-over)/.24));
  const length = sCum?.[n] ?? track.totalLength;
  const density = length > 1 ? Math.round(length/.42)/length : 1/.42;
  const teeth = legacy ? 2 : Math.sqrt(length2) * density;
  const hz = teeth * Math.abs(numerator) / denominator;
  // On entry, start at the actual distance past the previous crest.
  // The loaded track has the renderer's table. A stripped replay can
  // still give the right frequency without absolute phase.
  if ((legacy || sCum?.length === n+1) && Number.isFinite(hz)) {
    const phase = legacy ? 2*u - .25 : (sCum[j] + u*(sCum[j+1]-sCum[j])) * density - RIB_CREST;
    map.ribSign[i] = numerator < 0 ? -1 : 1;
    const offset = phase * map.ribSign[i];
    map.ribPhase[i] = offset - Math.floor(offset);
  }
  return Number.isFinite(hz) ? hz : -1;
}

// The same two waves and track margin as road.c's sRoadPoolBasin and
// track.js's roadWaterDepth. Wetness is applied in the mixer.
export function basin(x, z, edge) {
  if (edge <= .52) return 0;
  const water = .55 * Math.sin(.31*x + .24*z) + .45 * Math.sin(.63*z - .27*x);
  return smooth(clamp((edge-.52)/.36)) * smooth(clamp((water-.55)/.37));
}

// Share one spatial index implementation for the rendered gravel and
// synthetic kerb apron. Only tyre pickup requests the apron.
class GroundMesh {
  constructor(mesh) {
    this.mesh = mesh;
    const { xyz, index } = mesh, grid = this.grid = new Map();
    for (let i = 0; i < index.length; i += 3) {
      const a = 3*index[i], b = 3*index[i+1], c = 3*index[i+2];
      const x0 = cell(Math.min(xyz[a], xyz[b], xyz[c])), x1 = cell(Math.max(xyz[a], xyz[b], xyz[c]));
      const z0 = cell(Math.min(xyz[a+2], xyz[b+2], xyz[c+2])), z1 = cell(Math.max(xyz[a+2], xyz[b+2], xyz[c+2]));
      for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) {
        const k = key(x, z);
        if (!grid.has(k)) grid.set(k, []);
        grid.get(k).push(i);
      }
    }
  }

  at(x, y, z) {
    const list = this.grid.get(key(cell(x), cell(z)));
    if (!list) return 0;
    const { index, xyz, depth, fade, lift } = this.mesh;
    let cover = 0;
    for (const i of list) {
      const a = 3*index[i], b = 3*index[i+1], c = 3*index[i+2];
      const dx = x-xyz[a], dz = z-xyz[a+2];
      const ux = xyz[b]-xyz[a], uz = xyz[b+2]-xyz[a+2];
      const vx = xyz[c]-xyz[a], vz = xyz[c+2]-xyz[a+2];
      const det = ux*vz - uz*vx;
      if (Math.abs(det) < 1e-7) continue;
      const u = (dx*vz - dz*vx) / det, v = (dz*ux - dx*uz) / det, w = 1-u-v;
      if (Math.min(w,u,v) < -1e-6 || Math.abs(y - (w*xyz[a+1] + u*xyz[b+1] + v*xyz[c+1])) > 1.8) continue;
      if (fade) {
        const j = index[i], k = index[i+1], l = index[i+2];
        if (w*lift[j] + u*lift[k] + v*lift[l] <= 0) continue;
        // Same smoothstep as the material, ignoring individual tufts.
        const alpha = w*fade[j] + u*fade[k] + v*fade[l];
        cover = Math.max(cover, smooth(clamp((alpha-.05)/.67)));
      } else {
        const d = w*depth[2*index[i]] + u*depth[2*index[i+1]] + v*depth[2*index[i+2]];
        cover = Math.max(cover, smooth(clamp((d+.42)/.56)));
      }
    }
    return cover;
  }
}

export class Runoff {
  constructor({ gravel, biome, paveAt, kappa, lineOff, sCum } = {}, apron) {
    this.desert = biome === "moab";
    this.paveAt = paveAt;
    this.kappa = kappa;
    this.lineOff = lineOff;
    this.sCum = sCum;
    this.rubber = new Float32Array(4);
    this.station = -1;
    this.off = new Float32Array(4);
    this.stones = new Float32Array(4);
    this.town = new Float32Array(4);
    this.pool = new Float32Array(4);
    this.ribHz = new Float32Array(4).fill(-1);
    this.ribSign = new Int8Array(4);
    this.ribPhase = new Float32Array(4);
    this.ribDepth = new Float32Array(4);
    if (apron) {
      this.apron = new GroundMesh(apron);
      this.onMat = new Uint8Array(4);
    }
    if (gravel) {
      this.bed = gravel;
      this.gravel = new GroundMesh(gravel);
    }
  }

  near(tick) {
    const elapsed = tick - this.tick;
    return elapsed < 0 || elapsed > 100 ? -1 : this.station;
  }

  gravelAt(x, y, z) {
    return this.gravel.at(x, y, z);
  }

  // Older race recordings have the car pose but no individual hub positions.
  // Their audio state is in FL, FR, RL, RR order.
  sample(track, state, best, gravelMask, out, kerbs, wet = 0) {
    this.station = best;
    this.tick = state.tick;
    const n = track.center.length, q = state.quat;
    // The geometry-only caller may omit speed. Both live consumers use
    // the same racing-speed threshold, including the standing start.
    const collect = wet < .35 && (state.speed == null || state.speed > 26.5);
    for (let i = 0; i < 4; ++i) {
      const wheel = state.wheels[i], pos = wheel?.pos ?? state.pos;
      let x = pos[0], y = pos[1], z = pos[2];
      if (!wheel?.pos && q) {
        const across = i % 2 ? -HUB_X : HUB_X, along = i < 2 ? HUB_F : HUB_R;
        x += across * (1-2*(q[1]*q[1]+q[2]*q[2])) + along * 2*(q[0]*q[2]+q[1]*q[3]);
        y += across * 2*(q[0]*q[1]+q[2]*q[3]) + along * 2*(q[1]*q[2]-q[0]*q[3]);
        z += across * 2*(q[0]*q[2]-q[1]*q[3]) + along * (1-2*(q[0]*q[0]+q[1]*q[1]));
      }
      // Interpolate across adjacent stations. Using only the car centre
      // makes both axles enter a kerb together on a change in road width.
      let nearest = Infinity, segment = best, f = 0;
      for (let k = -2; k <= 1; ++k) {
        const j = (best+k+n) % n, a = track.center[j], b = track.center[(j+1)%n];
        const dx = b[0]-a[0], dz = b[2]-a[2], u = x-a[0], v = z-a[2];
        const t = clamp((u*dx + v*dz) / Math.max(.001, dx*dx + dz*dz));
        const d = (u-t*dx)**2 + (v-t*dz)**2;
        if (d < nearest) { segment = j; f = t; nearest = d; }
      }
      const j = segment, k = (j+1) % n, g = 1-f;
      const a = track.center[j], b = track.center[k], u = track.up[j], v = track.up[k];
      const s = track.tangent[j], t = track.tangent[k];
      const sx = g*(u[1]*s[2]-u[2]*s[1]) + f*(v[1]*t[2]-v[2]*t[1]);
      const sy = g*(u[2]*s[0]-u[0]*s[2]) + f*(v[2]*t[0]-v[0]*t[2]);
      const sz = g*(u[0]*s[1]-u[1]*s[0]) + f*(v[0]*t[1]-v[1]*t[0]);
      const lat = (x-g*a[0]-f*b[0])*sx + (y-g*a[1]-f*b[1])*sy + (z-g*a[2]-f*b[2])*sz;
      const half = (g*track.width[j] + f*track.width[k])*.5;
      const side = 2*(f > .5 ? k : j) + Number(lat < 0);
      const bend = this.kappa ? Math.abs(g*this.kappa[j] + f*this.kappa[k])
        : Math.hypot(t[0]-s[0], t[2]-s[2]) / Math.max(.5, Math.hypot(a[0]-b[0], a[2]-b[2]));
      const raised = bend > .022, flat = !raised && track.painted?.[side] === 1;
      const over = Math.abs(lat) - half, airborne = wheel?.load === 0 || wheel?.contact === false;
      // track.js, aRoadData.z. The groove is signed, so even near
      // the edge the normal racing line can be clean.
      const groove = this.lineOff ? g*this.lineOff[j] + f*this.lineOff[k] : 0;
      const strip = (raised || flat) && over > -.15;
      this.rubber[i] = collect && wheel && (wheel.pos || q) && !airborne && !wheel.detached &&
        over <= 0 && !strip && half > 0 && Number.isFinite(groove)
        ? clamp((Math.abs(lat)/half-.50)/.40) * clamp((Math.abs(lat-groove)-1.35)/1.75) : 0;
      // The white line is followed by a paved margin. Match the rendered
      // soil fade in trackside-edge.js, or the 40 cm lip before cobbles.
      // Loaded tyres may touch it before the 1.35 m grip change in physics.
      const shoulder = this.paveAt ? clamp((over-.25)/.3) : smooth(clamp((over-.30)/.32));
      const off = this.off[i] = airborne ? 0 : raised || flat ? clamp((over-1.1)/.3) : shoulder;
      const town = this.town[i] = off && this.paveAt ? clamp(.5 - this.paveAt(x, z)/.6) : 0;
      // Tread and dirt use the same road margin as audio, even at low
      // speeds or on wet ground. Skip gravel, water and rib sampling.
      if (!out) {
        // Loose soil and furrows start when the ground shows through
        // more than the synthetic mat. Keep the contact surface ID.
        if (this.apron) this.onMat[i] = off && this.apron.at(x, y, z) >= .5;
        continue;
      }
      const stones = this.stones[i] = !off || this.paveAt ? 0
        : this.bed ? this.gravelAt(x, y, z) : (gravelMask?.[side] ?? 0);
      this.pool[i] = wet && !airborne && off < 1 ? basin(x, z, Math.abs(lat) / half) * (1 - off) : 0;
      if (kerbs) kerbs[i] = (raised || flat) && !airborne ? (flat ? .45 : 1) * clamp((over+.15)/.3) * (1-off) : 0;
      this.ribSign[i] = 0;
      this.ribDepth[i] = 0;
      this.ribHz[i] = !kerbs || airborne || over < -.3 || over > 1.65 ? -1
        : flat ? 0 : ribRate(track, state, wheel, x, y, z, best, this, i);
      out[i] = off * (1 + stones);
    }
    return out ?? this.rubber;
  }
}

// Keep tread history in hub order. Only the sound mixer remaps to driver order.
export class TirePickup {
  constructor(track, road) {
    this.track = track;
    this.map = new Runoff(road, track?.astroTurf);
    this.tread = new Float32Array(4);
    this.dirt = new Float32Array(4);
    this.soil = new Float32Array(4);
    this.reset();
  }

  reset() {
    this.tread.fill(0);
    this.dirt.fill(0);
    this.soil.fill(0);
    this.map.station = -1;
    this.coverage = null;
    this.recorded = false;
    this.road = null;
    this.body = 0;
  }

  begin(state, dt, wet = 0, onPit = false, recorded = null, sim = null) {
    // Restore visible material even while paused or seeking. Evaluate
    // current contacts for particles without accumulating wear twice.
    this.recorded = !!recorded;
    this.road = !recorded && hasRoadState(sim) && typeof sim.tireDirt === "function" ? sim : null;
    if (recorded) {
      this.dirt.set(recorded.dirt);
      this.tread.set(recorded.tread);
    } else if (this.road) {
      // The kernel owns both deposits, even on a stationary or lifted
      // wheel. A service or reset may have cleaned the tyre this tick.
      for (let i = 0; i < 4; i++) {
        this.dirt[i] = clamp(sim.tireDirt(i, 1) || 0);
        this.tread[i] = clamp(sim.tireDirt(i, 2) || 0);
      }
    }
    this.dt = dt;
    this.wet = wet;
    this.pit = onPit;
    this.speed = state.speed;
    this.body = 0;
    this.coverage = this.track && state.pos && dt > 0 && state.speed > 2 && !onPit
      ? wheelSurfaces(this.track, state, null, null, null, this.map, wet) : null;
  }

  // Report fresh pickup for particle emission separately from the rubber
  // still on the tyre. Airborne and detached wheels do neither work nor scrubbing.
  contact(i, loaded, slip, surface, offTrack = false) {
    this.soil[i] = 0;
    if (!loaded || !(this.dt > 0)) return 0;
    // A wheel on the paved margin or kerb stays clean even when the car
    // centre is over the line. Only old captures need the chassis flag.
    const off = this.coverage ? this.map.off[i] * (1 - this.map.town[i]) : null;
    const hard = this.pit || surface === 1 || (this.coverage && this.map.onMat?.[i]);
    const soil = this.soil[i] = hard ? 0 : Number.isFinite(off) ? off
      : surface == null ? Number(offTrack) : Number(surface === 2);
    if (this.road) {
      const fresh = this.pit || (surface != null && surface !== 0) ? 0 : clamp(this.road.tireDirt(i, 0) || 0);
      this.body += fresh * .25;
      return fresh;
    }
    const amount = surface == null || surface === 0 ? this.coverage?.[i] ?? 0 : 0;
    if (this.recorded) return amount;
    const scrub = slip || 0;
    if (soil > 0 && this.speed > 2) {
      const rate = 1.35 + .95 * Math.min(1, this.speed / 18);
      this.dirt[i] = Math.min(1, this.dirt[i] + soil * rate * this.dt);
    } else if (this.speed > 4 && this.dirt[i] > 0) {
      const pace = .55 + .45 * Math.min(1, (this.speed - 4) / 26);
      const rate = (.4 * pace + Math.min(.25, scrub * .45)) * (1 + this.wet * .35);
      this.dirt[i] = Math.max(0, this.dirt[i] - rate * this.dt);
    }
    if (amount > 0) {
      this.tread[i] = Math.min(1, this.tread[i] + .98 * amount * this.dt);
      this.body += amount * .25;
    } else if (this.speed > 4) {
      const cleanRate = (.26 + Math.min(.32, scrub * .55)) * (1 + this.wet * .5);
      this.tread[i] = Math.max(0, this.tread[i] - cleanRate * this.dt);
    }
    return amount;
  }
}
