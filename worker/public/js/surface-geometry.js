// Read-only sampling of the rendered track. Each tyre can be on a different
// side of the narrow shoulder between a raised kerb and a gravel trap.
import { HUB_F, HUB_R, HUB_X } from "./car-size.js";

const clamp = n => Math.max(0, Math.min(1, n));
const smooth = x => x*x*(3 - 2*x);
const cell = p => Math.floor(p / 12);
const key = (x, z) => x * 65536 + z;

// The same two waves and track margin as road.c's sRoadPoolBasin and
// track.js's roadWaterDepth. Wetness is applied in the mixer.
export function basin(x, z, edge) {
  if (edge <= .52) return 0;
  const water = .55 * Math.sin(.31*x + .24*z) + .45 * Math.sin(.63*z - .27*x);
  return smooth(clamp((edge-.52)/.36)) * smooth(clamp((water-.55)/.37));
}

export class Runoff {
  constructor({ gravel, biome, paveAt, kappa, lineOff } = {}) {
    this.desert = biome === "moab";
    this.paveAt = paveAt;
    this.kappa = kappa;
    this.lineOff = lineOff;
    this.rubber = new Float32Array(4);
    this.station = -1;
    this.off = new Float32Array(4);
    this.stones = new Float32Array(4);
    this.town = new Float32Array(4);
    this.pool = new Float32Array(4);
    if (!gravel) return;
    this.bed = gravel;
    const { xyz, index } = gravel, grid = this.grid = new Map();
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

  near(tick) {
    const elapsed = tick - this.tick;
    return elapsed < 0 || elapsed > 100 ? -1 : this.station;
  }

  // Interpolate the same signed depth as the gravel shader. Ignore the
  // individual stone noise, and other layers of track at a crossing.
  gravelAt(x, y, z) {
    const list = this.grid.get(key(cell(x), cell(z)));
    if (!list) return 0;
    const { index, xyz, depth } = this.bed;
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
      const d = w*depth[2*index[i]] + u*depth[2*index[i+1]] + v*depth[2*index[i+2]];
      cover = Math.max(cover, smooth(clamp((d+.42)/.56)));
    }
    return cover;
  }

  // Older race recordings have the car pose but no individual hub positions.
  // Their audio state is in FL, FR, RL, RR order.
  sample(track, state, best, gravelMask, out, kerbs, wet) {
    this.station = best;
    this.tick = state.tick;
    const n = track.center.length, q = state.quat;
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
      this.rubber[i] = airborne || over > 0 ? 0 : clamp((Math.abs(lat)/half-.50)/.40) *
        clamp((Math.abs(lat-groove)-1.35)/1.75);
      // The white line is followed by a paved margin. Match the rendered
      // soil fade in trackside-edge.js, or the 40 cm lip before cobbles.
      // Loaded tyres may touch it before the 1.35 m grip change in physics.
      const shoulder = this.paveAt ? clamp((over-.25)/.3) : smooth(clamp((over-.30)/.32));
      const off = this.off[i] = airborne ? 0 : raised || flat ? clamp((over-1.1)/.3) : shoulder;
      const town = this.town[i] = off && this.paveAt ? clamp(.5 - this.paveAt(x, z)/.6) : 0;
      const stones = this.stones[i] = !off || this.paveAt ? 0
        : this.bed ? this.gravelAt(x, y, z) : (gravelMask?.[side] ?? 0);
      this.pool[i] = wet && !airborne && off < 1 ? basin(x, z, Math.abs(lat) / half) * (1 - off) : 0;
      if (kerbs) kerbs[i] = (raised || flat) && !airborne ? (flat ? .45 : 1) * clamp((over+.15)/.3) * (1-off) : 0;
      out[i] = off * (1 + stones);
    }
    return out;
  }
}
