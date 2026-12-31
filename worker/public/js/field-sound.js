// Live racing and replay use the same world coordinates.
export const clamp = (value, min = 0, max = 1) => Math.min(max, Math.max(min, value));
export const inside = camera => camera === "cockpit" || camera === "helmet";
export function side(ear, x, y, z, distance) {
  return clamp(((x - ear.x) * ear.rx + (y - ear.y) * ear.ry + (z - ear.z) * ear.rz) / Math.max(distance, 1), -.96, .96);
}

export class FieldVoice {
  constructor(ctx, dest, clip, { loop = false, delay = 0, offset = 0, rate = 1, highpass = 0, presence = null, stereo = false } = {}) {
    const spare = clip && !stereo && !presence && dest?._roadVoices?.[highpass]?.pop();
    if (spare) return spare.begin(ctx,clip,rate,loop,offset,delay);
    const src = this.source = ctx.createBufferSource();
    const input = this.level = ctx.createGain();
    // A stand can span much of the view. A single tyre, driver or spectator
    // is still a point source, even when the recording happens to be stereo.
    input.channelCount = stereo ? 2 : 1;
    input.channelCountMode = "explicit";
    input.gain.value = 0;
    this.pan = ctx.createStereoPanner?.();
    this.cut = ctx.createBiquadFilter();
    this.cut.type = "lowpass";
    this.cut.Q.value = .66;
    src.connect(input);
    let signal = input;
    if (highpass) {
      const hp = ctx.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.value = highpass;
      hp.Q.value = .7;
      signal.connect(hp);
      signal = hp;
    }
    if (presence) {
      const peak = ctx.createBiquadFilter();
      peak.type = "peaking";
      peak.frequency.value = presence.hz;
      peak.Q.value = presence.q;
      peak.gain.value = presence.db;
      signal.connect(peak);
      signal = peak;
    }
    signal.connect(this.cut);
    if (this.pan) this.cut.connect(this.pan).connect(dest);
    else this.cut.connect(dest);
    src.onended = () => {
      this.on = false;
      src.disconnect();
      input.disconnect();
      this.cut.disconnect();
      this.pan?.disconnect();
    };
    if (clip) this.begin(ctx,clip,rate,loop,offset,delay);
  }

  begin(ctx,clip,rate,loop,offset,delay) {
    const src = this.source;
    src.buffer = clip.buffer;
    src.playbackRate.value = this.lastRate = rate;
    this.id = clip.id;
    // Retain identifiable spectators when a close exhaust masks the
    // diffuse stand. Preserve the PA, intercom and emergency levels.
    this.people = /^s_(cheer|clap|ovation)_/.test(clip.id) ? 2.1 :
      /^l_(hillside|fencecrowd)_/.test(clip.id) ? 1.54 : 1;
    this.on = true;
    const start = ctx.currentTime + delay;
    if (loop) {
      src.loop = true;
      src.loopStart = clip.offset;
      src.loopEnd = clip.offset + clip.duration;
      src.start(start, clip.offset + offset);
    } else {
      src.start(start, clip.offset + offset, clip.duration - offset);
    }
    return this;
  }

  place(t, level, pan, hz, rate, tau = .026) {
    if (!this.on) return;
    if (this.first == null) {
      this.first = t;
      if (this.pan) this.pan.pan.value = pan;
      this.cut.frequency.value = hz;
    } else {
      if (this.lastPan !== pan) this.pan?.pan.setTargetAtTime(pan, t, tau);
      if (this.lastHz !== hz) this.cut.frequency.setTargetAtTime(hz, t, tau);
    }
    this.lastPan = pan;
    this.lastHz = hz;
    this.level.gain.setTargetAtTime(level * this.people, t, tau);
    if (rate && this.lastRate !== rate) {
      this.source.playbackRate.setTargetAtTime(rate, t, tau);
      this.lastRate = rate;
    }
  }

  stop(t, tau = .008) {
    if (!this.on) return;
    this.on = false;
    this.level.gain.setTargetAtTime(0, t, tau);
    this.source.stop(t + 5 * tau);
  }
}

// Only broad, solid faces can screen an engine. Use the existing oriented
// world boxes and an exact segment test, including height, so neither a pole
// nor a bridge above a car muffles a pass. The grid is built once per track.
const CELL = 32;
const cell = n => Math.floor(n / CELL);
const key = (i, j) => i * 65536 + j;
const WALL = new Set([0, 1, 2, 4, 10]);
function cuts(box, a, b) {
  const ax = a.x - box.x, az = a.z - box.z, dx = b.x - a.x, dz = b.z - a.z;
  const c = box.c, s = box.s;
  let enter = .001, exit = .999;
  for (let i = 0; i < 3; i++) {
    const p = i === 0 ? c * ax - s * az : i === 1 ? a.y - box.y : s * ax + c * az;
    const d = i === 0 ? c * dx - s * dz : i === 1 ? b.y - a.y : s * dx + c * dz;
    const h = box.half[i];
    if (Math.abs(d) < 1e-6) {
      if (Math.abs(p) > h) return false;
    } else {
      const near = (-h - p) / d, far = (h - p) / d;
      enter = Math.max(enter, Math.min(near, far));
      exit = Math.min(exit, Math.max(near, far));
      if (exit <= enter) return false;
    }
  }
  return true;
}

export class SoundBarriers {
  constructor(colliders) {
    this.cells = new Map();
    for (const wall of colliders) {
      const h = wall?.half, p = wall?.pos;
      if (!WALL.has(wall?.kind) || !h || !p || h[1] < .3 || Math.max(h[0], h[2]) < 1.5) continue;
      const [x, y, z] = p, c = Math.cos(wall.yaw || 0), s = Math.sin(wall.yaw || 0);
      if (!Number.isFinite(x + y + z + c + s + h[0] + h[1] + h[2]) ||
          Math.max(Math.abs(x), Math.abs(z)) > 1e6 || Math.max(h[0], h[2]) > 1024) continue;
      const box = { x, y, z, c, s, half: h };
      const u = Math.abs(c) * h[0] + Math.abs(s) * h[2], v = Math.abs(s) * h[0] + Math.abs(c) * h[2];
      for (let i = cell(x - u); i <= cell(x + u); i++) for (let j = cell(z - v); j <= cell(z + v); j++) {
        const k = key(i, j);
        if (!this.cells.has(k)) this.cells.set(k, []);
        this.cells.get(k).push(box);
      }
    }
  }

  blocked(a, b) {
    if (!a.set || !Number.isFinite(a.x + a.y + a.z + b.x + b.y + b.z) ||
        Math.max(Math.abs(a.x), Math.abs(a.z)) > 1e6 || Math.abs(a.x - b.x) > 96 || Math.abs(a.z - b.z) > 96) return false;
    const minX = cell(Math.min(a.x, b.x)), maxX = cell(Math.max(a.x, b.x));
    const minZ = cell(Math.min(a.z, b.z)), maxZ = cell(Math.max(a.z, b.z));
    for (let i = minX; i <= maxX; i++) for (let j = minZ; j <= maxZ; j++) {
      const boxes = this.cells.get(key(i, j));
      if (boxes) for (const box of boxes) if (cuts(box, a, b)) return true;
    }
    return false;
  }
}
