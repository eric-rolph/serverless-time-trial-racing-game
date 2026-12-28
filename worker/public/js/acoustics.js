// What stands beside the road, heard: echoes from walls, rails and stands at their real distance, a swish under
// everything that spans the road, and the ground under each wheel. Read from the finished world, changes nothing in it.

export const PROFILE_STEP_M = 10;
export const REACH_M = 60;      // farther walls answer too late and too quietly to matter
const SOUND_MPS = 343;
const KERB_M = 1.1, KERB_CURVE = 0.022; // the kernel lays kerbs where the road bends more than this (1/m)
// How well a surface throws sound back, by material: tyres, steel, concrete, wood, rock, foam, plastic
const HARD = [0.12, 0.85, 1, 0.45, 0.7, 0.04, 0.2];
// Kinds that stand as a surface. Trees, bollards, posts and masts are too thin.
const RAIL = 1, SURFACES = new Set([0, RAIL, 2, 4, 10]);

const clamp = (v, lo = 0, hi = 1) => (v < lo ? lo : v > hi ? hi : v);
const point = (p) => (Array.isArray(p) || ArrayBuffer.isView(p) ? p : [p?.x ?? 0, p?.y ?? 0, p?.z ?? 0]);

/** Delay of an echo from a wall `metres` away, in seconds. */
export const echoDelay = (metres) => (2 * metres) / SOUND_MPS;

/**
 * One entry every 10 m of the centre line: distance to the nearest surface left and right (from the centre, 99 without
 * one within 60 m), how hard it is (0-1) and whether something spans the road.
 * `track` needs center, tangent, up and width; `colliders` are the ones of the world; `roofs` [{x, z}] adds gantries and
 * bridges that nothing can hit.
 */
export function buildAcoustics(track, colliders = [], roofs = []) {
  const S = track?.center?.length | 0;
  if (S < 8) return null;
  let length = 0;
  for (let i = 0; i < S; i++) { const a = track.center[i], b = track.center[(i + 1) % S]; length += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]); }
  const every = Math.max(1, Math.round(PROFILE_STEP_M / (length / S))), n = Math.floor(S / every);
  const p = {
    n, every, stations: S, spacing: length / S,
    x: new Float32Array(n), y: new Float32Array(n), z: new Float32Array(n),
    sideX: new Float32Array(n), sideZ: new Float32Array(n), // points to the left
    half: new Float32Array(n), left: new Float32Array(n).fill(99), right: new Float32Array(n).fill(99),
    hardL: new Float32Array(n), hardR: new Float32Array(n), roof: new Uint8Array(n),
  };
  const CELL = 40, grid = new Map(), key = (x, z) => Math.floor(x / CELL) * 73856093 ^ Math.floor(z / CELL) * 19349663;
  for (let k = 0; k < n; k++) {
    const i = k * every, c = track.center[i], u = track.up?.[i] ?? [0, 1, 0], t = track.tangent[i];
    const sx = u[1] * t[2] - u[2] * t[1], sz = u[0] * t[1] - u[1] * t[0], len = Math.hypot(sx, sz) || 1;
    p.x[k] = c[0]; p.y[k] = c[1]; p.z[k] = c[2]; p.sideX[k] = sx / len; p.sideZ[k] = sz / len;
    p.half[k] = (track.width?.[i] ?? 12) / 2;
    const g = key(c[0], c[2]), list = grid.get(g);
    if (list) list.push(k); else grid.set(g, [k]);
  }
  const reach = every * p.spacing * 0.75;
  const near = (x, z, f) => {
    for (let gx = -2; gx <= 2; gx++) for (let gz = -2; gz <= 2; gz++) {
      const list = grid.get(key(x + gx * CELL, z + gz * CELL));
      if (list) for (let q = 0; q < list.length; q++) f(list[q]);
    }
  };
  for (const c of colliders || []) {
    const half = c?.half ? point(c.half) : null;
    if (!half || !SURFACES.has(c.kind) || half[1] < 0.3 || Math.max(half[0], half[2]) < 1) continue;
    const pos = point(c.pos), yaw = c.yaw || 0, longX = half[0] >= half[2], long = longX ? half[0] : half[2], thin = longX ? half[2] : half[0];
    // The kernel turns the local axes about +y by yaw
    const ax = longX ? Math.cos(yaw) : Math.sin(yaw), az = longX ? -Math.sin(yaw) : Math.cos(yaw);
    const hard = (HARD[c.material] ?? 0.3) * clamp((2 * half[1]) / 2.4, 0.25, 1), bottom = pos[1] - half[1], top = pos[1] + half[1];
    const pieces = Math.max(1, Math.ceil((2 * long) / 8));
    for (let s = 0; s < pieces; s++) {
      const at = -long + ((s + 0.5) * 2 * long) / pieces, px = pos[0] + ax * at, pz = pos[2] + az * at;
      near(px, pz, (k) => {
        const dx = px - p.x[k], dz = pz - p.z[k], lat = dx * p.sideX[k] + dz * p.sideZ[k];
        if (Math.abs(lat) > REACH_M || Math.abs(dx * p.sideZ[k] - dz * p.sideX[k]) > reach + long / pieces) return;
        if (bottom > p.y[k] + 3.2 && bottom < p.y[k] + 14) { if (Math.abs(lat) < p.half[k] + long) p.roof[k] = 1; return; }
        if (top < p.y[k] + 0.4 || bottom > p.y[k] + 3.2) return;
        // A wall across the view shows its broad side; one that points at the road only its end
        const facing = Math.abs(ax * p.sideZ[k] - az * p.sideX[k]), depth = facing > 0.7 ? thin : long;
        const d = Math.max(p.half[k] + 0.3, Math.abs(lat) - depth), side = lat > 0 ? p.left : p.right, h = lat > 0 ? p.hardL : p.hardR;
        // A hard wall behind a rail is heard over the rail
        if (h[k] === 0 || hard / d > h[k] / side[k]) { side[k] = d; h[k] = hard; }
      });
    }
  }
  for (const r of roofs || []) near(r.x, r.z, (k) => { if (Math.hypot(r.x - p.x[k], r.z - p.z[k]) < reach + 1) p.roof[k] = 1; });
  return p;
}

/** Nearest entry of a profile to x, z, searched around the last one. */
export function locate(profile, x, z, last = -1) {
  const { n } = profile, d2 = (k) => (x - profile.x[k]) ** 2 + (z - profile.z[k]) ** 2;
  let best = 0, bestD = Infinity;
  if (last >= 0 && last < n) {
    for (let q = -4; q <= 4; q++) { const k = (last + q + n) % n, d = d2(k); if (d < bestD) { bestD = d; best = k; } }
    if (bestD < 45 * 45) return best;
  }
  for (let k = 0; k < n; k++) { const d = d2(k); if (d < bestD) { bestD = d; best = k; } }
  return best;
}

const spots = new WeakMap();
/**
 * What the four wheels stand on, in the order of state.wheels: 0 road, 1 grass, 2 gravel, with a soft edge of 0.3 m.
 * `gravelMask` holds two values per station (left, right), 1 for gravel; without it everything beside the road is grass.
 * `kerbs` gets how far each of the four wheels stands on a kerb (0-1; the flat painted ones of track.painted, left and right per station, count 0.45).
 */
export function wheelSurfaces(track, state, gravelMask = null, out = new Float32Array(4), kerbs = null, runoff = null, wet = 0) {
  const S = track.center.length;
  // A replay seek may land on a neighbouring straight or the other
  // deck of a bridge, well inside the normal tracking radius.
  const at = runoff ? runoff.near(state.tick) : spots.get(track) ?? -1;
  const [px, py, pz] = state.pos;
  const d2 = (i) => (px - track.center[i][0]) ** 2 + (pz - track.center[i][2]) ** 2
    + (runoff ? (py - track.center[i][1]) ** 2 : 0);
  let bestD = Infinity, best = 0;
  if (at >= 0) for (let q = -8; q <= 8; q++) { const i = (at + q + S) % S, d = d2(i); if (d < bestD) { bestD = d; best = i; } }
  if (bestD > 40 * 40) for (let i = 0; i < S; i++) { const d = d2(i); if (d < bestD) { bestD = d; best = i; } }
  if (runoff) return runoff.sample(track, state, best, gravelMask, out, kerbs, wet);
  spots.set(track, best);
  const c = track.center[best], u = track.up[best], t = track.tangent[best];
  let sx = u[1] * t[2] - u[2] * t[1], sz = u[0] * t[1] - u[1] * t[0];
  const len = Math.hypot(sx, sz) || 1; sx /= len; sz /= len;
  const next = track.tangent[(best + 1) % S], prev = track.tangent[(best - 1 + S) % S], cn = track.center[(best + 1) % S], cp = track.center[(best - 1 + S) % S];
  const curve = Math.hypot(next[0] - prev[0], next[2] - prev[2]) / Math.max(0.5, Math.hypot(cn[0] - cp[0], cn[2] - cp[2]));
  const half = track.width[best] / 2, kerbed = curve > KERB_CURVE;
  for (let i = 0; i < 4; i++) {
    const w = state.wheels[i]?.pos, lat = ((w ? w[0] : px) - c[0]) * sx + ((w ? w[2] : pz) - c[2]) * sz;
    const flat = !kerbed && track.painted?.[best * 2 + (lat > 0 ? 0 : 1)] === 1, edge = half + (kerbed || flat ? KERB_M : 0);
    const off = clamp((Math.abs(lat) - edge) / 0.3), airborne = state.wheels[i]?.load === 0 || state.wheels[i]?.contact === false;
    if (kerbs) kerbs[i] = (kerbed || flat) && !airborne ? (flat ? 0.45 : 1) * clamp((Math.abs(lat) - half + 0.15) / 0.3) * (1 - off) : 0; // a tyre is 0.3 m wide
    out[i] = airborne ? 0 : off * (gravelMask?.[best * 2 + (lat > 0 ? 0 : 1)] ? 2 : 1);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------

/** The room between hard walls: two channels of generated decay, as loud as it is asked. */
export function roomImpulse(rate, seconds = 0.6, decay = 0.19, dark = 3600) {
  const n = Math.round(seconds * rate), out = [new Float32Array(n), new Float32Array(n)];
  let s = 0x2f6b1d35;
  const k = 1 - Math.exp(-2 * Math.PI * dark / rate);
  for (let c = 0; c < 2; c++) {
    let lp = 0, power = 0;
    const o = out[c];
    for (let i = 0; i < n; i++) {
      const t = i / rate;
      s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
      lp += ((s / 2147483648) * Math.min(1, t / 0.02) * Math.exp(-t / decay) - lp) * k; o[i] = lp;
    }
    for (const [ms, g] of [[31, 0.5], [58, 0.36], [83, 0.3], [117, 0.2], [171, 0.14]]) o[Math.round((ms + (c ? 1.7 : 0)) * rate / 1000)] += g * (c ? 0.8 : 1);
    for (let i = 0; i < n; i++) power += o[i] * o[i];
    const norm = 1 / Math.sqrt(power);
    for (let i = 0; i < n; i++) o[i] *= norm;
  }
  return out;
}

/** The echoes of the own car. `input` is the car, `output` the mix. */
export class EchoField {
  constructor(ctx, input, output) {
    this.ctx = ctx;
    const g = (v = 0) => { const n = ctx.createGain(); n.gain.value = v; return n; };
    const lp = (type, hz, q = 0.7) => { const n = ctx.createBiquadFilter(); n.type = type; n.frequency.value = hz; n.Q.value = q; return n; };
    this.input = input; this.output = output;
    // One channel: a stereo source moved to one side would put both of its channels on top of each other
    this.send = g(1); this.send.channelCount = 1; this.send.channelCountMode = "explicit";
    this.out = g(1); this.on = false; this.lastUsed = -10;
    const cut = lp("highpass", 170); this.send.connect(cut);
    const damp = lp("lowpass", 5200); cut.connect(damp);
    // Two taps a side: while a wall draws nearer its tap glides, and where another wall begins the second one takes over
    this.sides = [-1, 1].map((side) => {
      const pan = ctx.createStereoPanner ? ctx.createStereoPanner() : g(1);
      if (pan.pan) pan.pan.value = 0.8 * side;
      pan.connect(this.out);
      const taps = [0, 1].map(() => { const d = ctx.createDelay(0.4), level = g(0); d.delayTime.value = 0.05; damp.connect(d); d.connect(level); level.connect(pan); return { d: d.delayTime, level: level.gain, metres: -1 }; });
      return { taps, now: 0, changedAt: -1, level: 0, pan: pan.pan ?? null, home: 0.8 * side };
    });
    this.hall = null;
    if (ctx.createConvolver) {
      const conv = ctx.createConvolver(), [l, r] = roomImpulse(ctx.sampleRate), buf = ctx.createBuffer(2, l.length, ctx.sampleRate), level = g(0);
      buf.getChannelData(0).set(l); buf.getChannelData(1).set(r);
      conv.normalize = false; conv.buffer = buf; conv.connect(level); level.connect(this.out);
      this.hall = { conv, level: level.gain, plugged: false, quiet: -1, sent: 0 };
    }
    this.damp = damp;
    this.eyeAt = -1; this.passing = false;
    this.at = -1;
    this.closed = 0;        // how much the place is a hall (0-1): the open country is not heard in it
    this.metres = [99, 99]; // left and right of the car
  }

  _plug(on) {
    if (this.on === on) return;
    this.on = on;
    if (on) { this.input.connect(this.send); this.out.connect(this.output); } else { this.input.disconnect(this.send); this.out.disconnect(); }
  }

  /** `amount` 0 switches it off. Returns how much of a roof is overhead (0-1). */
  update(profile, pos, fwdX, fwdZ, amount, t) {
    if (!profile || !pos || !(amount > 0)) {
      if (this.on) {
        for (const s of this.sides) if (s.level !== 0) { s.level = 0; for (const tap of s.taps) tap.level.setTargetAtTime(0, t, 0.02); }
        this._room(0, t);
        if (t - this.lastUsed > 1.2) this._plug(false);
      }
      return (this.closed = 0);
    }
    this.lastUsed = t; this._plug(true);
    if (this.passing) { this.passing = false; for (const s of this.sides) { s.taps[s.now].metres = -99; s.pan?.setTargetAtTime(s.home, t, 0.03); } }
    const k = this.at = locate(profile, pos[0], pos[2], this.at), sx = profile.sideX[k], sz = profile.sideZ[k];
    const lat = (pos[0] - profile.x[k]) * sx + (pos[2] - profile.z[k]) * sz;
    // Driving the other way round swaps the sides of the car
    const same = fwdZ * sx - fwdX * sz >= 0;
    const L = Math.max(1, profile.left[k] - lat), R = Math.max(1, profile.right[k] + lat);
    this._side(this.sides[0], same ? L : R, same ? profile.hardL[k] : profile.hardR[k], amount, t);
    this._side(this.sides[1], same ? R : L, same ? profile.hardR[k] : profile.hardL[k], amount, t);
    this.metres[0] = same ? L : R; this.metres[1] = same ? R : L;
    const roof = profile.roof[k], wL = profile.hardL[k] * clamp(1.25 - L / 32), wR = profile.hardR[k] * clamp(1.25 - R / 32);
    this.closed = clamp(Math.max(roof * 0.9, Math.sqrt(wL * wR)));
    this._room(this.closed > 0.05 ? amount * 0.42 * this.closed : 0, t);
    return roof;
  }

  /**
   * The same walls for somebody beside the track. A stand sends the car back as if a second car drove behind it: later,
   * from its own direction, and with its own Doppler, because the way over the wall changes at another speed. The echo is
   * still high when the car itself has gone low. `right` points to the right of the listener.
   */
  pass(profile, pos, eye, right, amount, t) {
    if (!profile || !pos || !eye || !(amount > 0)) return this.update(null, null, 0, 0, 0, t);
    this.lastUsed = t; this._plug(true); this.passing = true;
    const k = this.at = locate(profile, pos[0], pos[2], this.at), e = this.eyeAt = locate(profile, eye.x, eye.z, this.eyeAt), n = profile.n;
    let way = (e - k + n) % n; if (way > n / 2) way -= n;
    const m = (k + Math.round(way / 2) + n) % n, sx = profile.sideX[m], sz = profile.sideZ[m], half = profile.half[m];
    const dx = pos[0] - eye.x, dy = pos[1] - eye.y, dz = pos[2] - eye.z, straight = Math.max(1, Math.hypot(dx, dy, dz));
    const car = (pos[0] - profile.x[m]) * sx + (pos[2] - profile.z[m]) * sz, ear = (eye.x - profile.x[m]) * sx + (eye.z - profile.z[m]) * sz;
    // In a bend the two do not see the same wall
    const seen = clamp(1.6 - straight / 160) * (Math.abs(car) < half + 12 ? 1 : 0);
    for (let i = 0; i < 2; i++) {
      const s = this.sides[i], sign = i ? -1 : 1, wall = i ? profile.right[m] : profile.left[m], hard = i ? profile.hardR[m] : profile.hardL[m];
      const on = seen > 0 && hard > 0.02 && wall < REACH_M && ear * sign < wall - 0.5 && car * sign < wall;
      const move = on ? 2 * (sign * wall - car) : 0, ix = dx + move * sx, iz = dz + move * sz, far = Math.max(straight, Math.hypot(ix, dy, iz)), later = Math.min(0.39, (far - straight) / SOUND_MPS);
      let tap = s.taps[s.now];
      if (on && Math.abs(later - tap.metres) > 0.04) { // another wall
        tap.level.setTargetAtTime(0, t, 0.02);
        s.now ^= 1; s.level = -1; tap = s.taps[s.now]; tap.d.cancelScheduledValues?.(t); tap.d.setValueAtTime(later, t); tap.metres = later;
      } else if (on && Math.abs(later - tap.metres) > 2e-5) { tap.metres = later; tap.d.setTargetAtTime(later, t, 0.02); }
      const level = on ? amount * hard * seen * Math.min(1, straight / far) : 0;
      if (Math.abs(level - s.level) > 0.004 || (level === 0 && s.level !== 0)) { s.level = level; tap.level.setTargetAtTime(level, t, 0.03); }
      if (on && s.pan && right) s.pan.setTargetAtTime(clamp((ix * right.x + iz * right.z) / Math.max(3, far), -0.9, 0.9), t, 0.03);
    }
    const wL = profile.hardL[e] * clamp(1.25 - profile.left[e] / 45), wR = profile.hardR[e] * clamp(1.25 - profile.right[e] / 45);
    this.closed = clamp(Math.max(profile.roof[e] * 0.6, Math.sqrt(wL * wR)));
    this._room(this.closed > 0.05 ? amount * 0.4 * this.closed : 0, t);
    return 0;
  }

  _side(s, metres, hard, amount, t) {
    let tap = s.taps[s.now];
    const heard = hard > 0.02 && metres < REACH_M;
    if (heard && Math.abs(metres - tap.metres) > 1.5) { // another wall: the other tap takes over
      if (t - s.changedAt > 0.1) {
        tap.level.setTargetAtTime(0, t, 0.02);
        s.now ^= 1; s.changedAt = t; s.level = -1; tap = s.taps[s.now];
        tap.d.cancelScheduledValues?.(t); tap.d.setValueAtTime(echoDelay(metres), t);
        tap.metres = metres;
      }
    } else if (heard && Math.abs(metres - tap.metres) > 0.03) { tap.metres = metres; tap.d.setTargetAtTime(echoDelay(metres), t, 0.05); }
    // The direct sound travels some 5 m to the ear, the echo twice the distance of the wall
    const level = heard ? amount * hard * Math.min(0.62, 5 / (2 * metres + 2)) : 0;
    if (Math.abs(level - s.level) > 0.002 || (level === 0 && s.level !== 0)) { s.level = level; tap.level.setTargetAtTime(level, t, 0.03); }
  }

  _room(level, t) {
    const r = this.hall;
    if (!r) return;
    if (level > 0) { r.quiet = t; if (!r.plugged) { r.plugged = true; this.damp.connect(r.conv); } }
    else if (r.plugged && t - r.quiet > 1.5) { r.plugged = false; this.damp.disconnect(r.conv); }
    if (Math.abs(level - r.sent) > 0.004 || (level === 0 && r.sent !== 0)) { r.sent = level; r.level.setTargetAtTime(level, t, 0.12); }
  }
}
