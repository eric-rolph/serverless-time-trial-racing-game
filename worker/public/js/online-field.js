// Render the other seats with the existing local AI fleet. The online
// simulation owns their poses. No second controller runs on these meshes.
import { STATUS } from "./sim.js";
import { brakingLock, carMotion, drawRival, liveMotion } from "./online-motion.js";

export const waitCount = count => count + (count === 1 ? " wait" : " waits");
export const seatLabel = i => ["Host", "Guest", "AI 1", "AI 2"][i];

// Replay camera indices use -1 for the local car after the host/guest
// swap. A broadcast hold must never leave the camera on an empty slot.
export function visibleReviewFocus(focus, cars, count) {
  const slot = focus + 1;
  if (slot >= 0 && slot < count && !(cars[slot].flags & 64)) return focus;
  for (let i = 0; i < count; ++i) if (!(cars[i].flags & 64)) return i - 1;
  return -1;
}

export function fleet(ai, count, seat) {
  ai.ensureFleetPool(null, count - 1);
  const meshes = [...ai._meshPool.values()];
  if (meshes.length < count - 1) throw Error("Could not prepare the other cars.");
  return Array.from({ length: count - 1 }, (_, j) => {
    const i = j ? j + 1 : 1 - seat, mesh = meshes[j];
    if (mesh.userData.tagSprite) mesh.userData.tagSprite.visible = false;
    return {
      id: "online" + i, i, mesh, code: seatLabel(i), hexCss: ["#59e1d6", "#ffb34e", "#e898ff"][j],
      motion: carMotion(), poseAt: -Infinity, lightsAt: -Infinity,
      voice: { id: "online" + i, draft: 0, pop: 0, lockup: 0 },
    };
  });
}

export function hideFleet(rows) {
  for (const { mesh } of rows) {
    mesh.visible = false;
    mesh.userData.setWheelPose?.(0, 0, 0, 0, 0);
    if (mesh.userData.tagSprite) mesh.userData.tagSprite.visible = true;
  }
}

export function raceProgress(s) {
  // A backwards crossing clears the gate mask. Don't award a lead for it.
  return s.lapProgress - (!s.checkpoints && s.lapProgress > .75 ? 1 : 0);
}

// One-lap display only. Segment lengths need not be uniform through bends.
export class OnlineStandings {
  constructor(world, seat, track) {
    this.world = world;
    this.rows = world.sims.map((_, i) => ({
      i, id: "online" + i, code: seatLabel(i), isPlayer: seat === i,
      hexCss: ["#eb4141", "#59e1d6", "#ffb34e", "#e898ff"][i],
    }));
    this.player = this.rows[seat];
    this.metres = new Float64Array(track.S + 1);
    for (let i = 0; i < track.S; ++i) {
      const a = track.center[i], b = track.center[(i + 1) % track.S];
      this.metres[i + 1] = this.metres[i] + Math.hypot(b[0]-a[0], b[1]-a[1], b[2]-a[2]);
    }
  }

  // The closest opponent along the course, even across the start line.
  // On a tie, prefer the driver in front (rows are sorted by distance).
  interval() {
    const own = this.player;
    if (own.out || own.finished) return "";
    let other, gap = Infinity;
    for (const row of this.rows) {
      if (row === own || row.out || row.finished) continue;
      const d = row.distance - own.distance;
      if (Math.abs(d) < Math.abs(gap)) { other = row; gap = d; }
    }
    if (!other) return "";
    const metres = Math.round(Math.abs(gap));
    return other.code + " · " + (metres ? metres + (gap > 0 ? " m ahead" : " m behind") : "Alongside");
  }

  update() {
    const { world, metres, rows } = this;
    const n = metres.length - 1, length = metres[n];
    for (const row of rows) {
      const i = row.i, s = world.states[i];
      const index = Math.max(0, Math.min(n, s.lapProgress * n));
      const j = Math.min(n - 1, Math.floor(index));
      row.distance = metres[j] + (metres[j + 1] - metres[j]) * (index - j);
      if (raceProgress(s) < 0) row.distance -= length;
      row.out = world.out[i];
      row.finished = !row.out && !!(world.status[i] & STATUS.LAP_COMPLETE);
      if (row.finished) row.distance = length;
    }
    rows.sort(order);
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      row.pos = i && row.distance === rows[i-1].distance && row.out === rows[i-1].out ? rows[i-1].pos : i + 1;
      row.gapMetres = Math.max(0, Math.round(rows[0].distance - row.distance));
    }
    return rows;
  }
}

function order(a, b) { return a.out - b.out || b.distance - a.distance || a.i - b.i; }

export class OnlineField {
  constructor(ai, world, seat, track) {
    this.board = new OnlineStandings(world, seat, track);
    this.world = world;
    this.rows = fleet(ai, world.sims.length, seat);
    this.dots = [];
    this.nearby = [];
    this.voices = [];
    this.advance();
  }

  advance() {
    for (const r of this.rows) {
      r.prev = r.state ?? this.world.states[r.i];
      r.state = this.world.states[r.i];
    }
  }

  draw(now, alpha, poseGroup, eye = null, forward = null) {
    this.board.update();
    this.dots.length = this.nearby.length = 0;
    const own = this.board.player, height = this.world.states[own.i].pos[1];
    for (const r of this.rows) {
      const { mesh, i, state } = r;
      mesh.visible = !this.world.out?.[i];
      if (!mesh.visible) continue;
      const sim = this.world.sims[i], input = this.world.inputs?.[i];
      const speed = state.speed;
      r.pos = state.pos;
      this.dots.push(r);
      // Keep cars on another level on the map without triggering a
      // blind-spot warning under a bridge. Match the on-track rotation.
      if (!own.out && !own.finished && Math.abs(r.pos[1] - height) <= 3) {
        const q = state.quat;
        r.yaw = Math.atan2(2 * (q[0] * q[2] + q[3] * q[1]), 1 - 2 * (q[0] * q[0] + q[1] * q[1]));
        r.v = speed;
        this.nearby.push(r);
      }
      poseGroup(mesh, r.prev, state, alpha);
      // The chassis, audio and proximity always follow every frame. In
      // mirrors and far from the camera, spend less time on the suspension
      // and cockpit. A brake or wing change is immediately visible.
      const dx = eye ? r.pos[0] - eye.x : 0;
      const dy = eye ? r.pos[1] - eye.y : 0;
      const dz = eye ? r.pos[2] - eye.z : 0;
      const d2 = dx * dx + dy * dy + dz * dz;
      const behind = forward && dx * forward.x + dy * forward.y + dz * forward.z < -3;
      const far = d2 > 60 * 60 || (behind && d2 > 18 * 18);
      const lights = (input?.brake > 3276 ? 1 : 0) | (sim.drsOpen() > .5 ? 2 : 0);
      const changed = lights !== r.lights;
      if (far && !changed && now - r.poseAt < (d2 > 125 * 125 ? 100 : 33)) continue;
      r.poseAt = now;
      const details = changed || (d2 <= 35 * 35 && !behind) || now - r.lightsAt >= 66;
      if (details) { r.lightsAt = now; r.lights = lights; }
      drawRival(mesh, liveMotion(r.motion, r.prev, state, sim, input, alpha), details);
    }
  }

  audio(camera, camVel, right) {
    this.voices.length = 0;
    for (const { voice, i, state, pos } of this.dots) {
      const [vx, vy, vz] = state.linVel, sim = this.world.sims[i], input = this.world.inputs?.[i];
      const dx = pos[0] - camera.x, dy = pos[1] - camera.y, dz = pos[2] - camera.z;
      voice.x = pos[0]; voice.y = pos[1] + .45; voice.z = pos[2];
      voice.dist = Math.max(.2, Math.hypot(dx, dy, dz));
      const closing = ((camVel.x - vx) * dx + (camVel.y - vy) * dy + (camVel.z - vz) * dz) / voice.dist;
      voice.doppler = 343 / (343 - Math.max(-95, Math.min(82, closing)));
      voice.pan = (right.x * dx + right.y * dy + right.z * dz) / voice.dist;
      voice.rpm = sim.rpm(); voice.gear = sim.gear(); voice.speed = state.speed;
      voice.throttle = (input?.throttle ?? 0) / 65535;
      voice.brake = (input?.brake ?? 0) / 65535;
      voice.lockup = brakingLock(state, voice.brake);
      this.voices.push(voice);
    }
    return this.voices;
  }
}
