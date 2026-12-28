// Render the other seats with the existing local AI fleet. The online
// simulation owns their poses. No second controller runs on these meshes.
import { RaceDistance } from "./race-distance.js";
import { STATUS } from "./sim.js";
import { brakingLock, carMotion, drawRival, liveMotion } from "./online-motion.js";

export const waitCount = count => count + (count === 1 ? " wait" : " waits");
export const seatLabel = (i, multi = false) =>
  multi ? "Driver " + (i + 1) : ["Host", "Guest", "AI 1", "AI 2"][i] ?? ("Driver " + (i + 1));
export const gridLabel = (i, practice, multi = false) =>
  practice ? (i ? "AI " + i : "You") : seatLabel(i, multi);

// Replay camera indices use -1 for the local car after the host/guest
// swap. A broadcast hold must never leave the camera on an empty slot.
export function visibleReviewFocus(focus, cars, count) {
  const slot = focus + 1;
  if (slot >= 0 && slot < count && !(cars[slot].flags & 64)) return focus;
  for (let i = 0; i < count; ++i) if (!(cars[i].flags & 64)) return i - 1;
  return -1;
}

const RIVAL_COLOURS = ["#59e1d6", "#ffb34e", "#e898ff", "#7cf29c", "#6ea8fe", "#ff7b9c", "#ffe066"];
export const GRID_COLOURS = ["#eb4141", ...RIVAL_COLOURS];

const ghostSwapMap = new WeakMap();
const ghostedMeshes = new WeakSet();

// Clone a car's materials lazily on first ghost event so shared tire/glass/carbon
// materials never bleed translucency onto healthy cars.
function setMeshGhostOpacity(mesh, ghosted, opacity) {
  const wasGhosted = ghostedMeshes.has(mesh);
  if (!ghosted && !wasGhosted) return;
  if (ghosted) {
    ghostedMeshes.add(mesh);
    let swaps = ghostSwapMap.get(mesh);
    if (!swaps) {
      swaps = [];
      mesh.traverse?.(node => {
        if (!node.material) return;
        const orig = node.material;
        const list = Array.isArray(orig) ? orig : [orig];
        if (!list.every(m => typeof m?.clone === "function")) return;
        const cloned = list.map(m => {
          const c = m.clone();
          c.transparent = true;
          c.depthWrite = false;
          c.opacity = Math.min(m.opacity ?? 1, opacity);
          return c;
        });
        swaps.push({ node, orig, cloned: Array.isArray(orig) ? cloned : cloned[0], items: cloned, origOpacity: list.map(m => m.opacity ?? 1) });
        node.material = Array.isArray(orig) ? cloned : cloned[0];
      });
      ghostSwapMap.set(mesh, swaps);
    } else {
      for (const s of swaps) {
        s.node.material = s.cloned;
        for (let k = 0; k < s.items.length; ++k) s.items[k].opacity = Math.min(s.origOpacity[k], opacity);
      }
    }
  } else {
    ghostedMeshes.delete(mesh);
    const swaps = ghostSwapMap.get(mesh);
    if (swaps) for (const s of swaps) s.node.material = s.orig;
  }
}

export function fleet(ai, count, seat, practice = false, multi = false) {
  ai.ensureFleetPool(null, count - 1);
  const meshes = [...ai._meshPool.values()];
  if (meshes.length < count - 1) throw Error("Could not prepare the other cars.");
  const others = [];
  for (let i = 0; i < count; ++i) if (i !== seat) others.push(i);
  return others.map((i, j) => {
    const mesh = meshes[j];
    if (mesh.userData.tagSprite) mesh.userData.tagSprite.visible = false;
    return {
      id: "online" + i, i, mesh, code: gridLabel(i, practice, multi), hexCss: RIVAL_COLOURS[j % RIVAL_COLOURS.length],
      ghostBlend: 0, ghostAt: null,
      motion: carMotion(), poseAt: -Infinity, lightsAt: -Infinity,
      voice: { id: "online" + i, draft: 0, pop: 0, lockup: 0 },
    };
  });
}

export function hideFleet(rows) {
  for (const { mesh } of rows) {
    setMeshGhostOpacity(mesh, false, 1);
    mesh.visible = false;
    mesh.userData.setWheelPose?.(0, 0, 0, 0, 0);
    if (mesh.userData.tagSprite) mesh.userData.tagSprite.visible = true;
  }
}

// Keep race order separate from physical proximity. Cars a lap apart
// can still share the same corner and must still appear on the radar.
export class OnlineStandings {
  constructor(world, seat, track, practice = false, multi = false) {
    this.world = world;
    this.rows = world.sims.map((_, i) => ({
      i, id: "online" + i, code: gridLabel(i, practice, multi), isPlayer: seat === i,
      hexCss: GRID_COLOURS[i % GRID_COLOURS.length],
    }));
    this.player = this.rows[seat];
    this.route = new RaceDistance(track);
  }

  setNames(names) {
    if (!Array.isArray(names)) return;
    for (const row of this.rows) {
      if (names[row.i]) row.code = names[row.i];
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
    const laps = Math.floor(Math.abs(gap) / this.route.length);
    if (this.world.laps > 1 && laps) return other.code + " · " + laps + (laps === 1 ? " lap" : " laps") + (gap > 0 ? " ahead" : " behind");
    const metres = Math.round(Math.abs(gap));
    return other.code + " · " + (metres ? metres + (gap > 0 ? " m ahead" : " m behind") : "Alongside");
  }

  update() {
    const { world, route, rows } = this;
    for (const row of rows) {
      const i = row.i, s = world.states[i];
      const completed = world.completedLaps?.[i] ?? 0, laps = world.laps ?? 1;
      row.lap = Math.min(laps, completed + 1);
      row.out = world.out[i];
      row.finished = !row.out && (laps > 1 ? completed === laps : !!(world.status[i] & STATUS.LAP_COMPLETE));
      row.distance = row.finished ? laps * route.length : route.at(s, completed);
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
  constructor(ai, world, seat, track, practice = false, multi = false) {
    this.board = new OnlineStandings(world, seat, track, practice, multi);
    this.world = world;
    this.rows = fleet(ai, world.sims.length, seat, practice, multi);
    this.dots = [];
    this.nearby = [];
    this.voices = [];
    this.advance();
  }

  setNames(names) {
    this.board.setNames(names);
    if (!Array.isArray(names)) return;
    for (const r of this.rows) {
      if (names[r.i]) r.code = names[r.i];
    }
  }

  advance() {
    for (const r of this.rows) {
      r.prev = r.state ?? this.world.states[r.i];
      r.state = this.world.states[r.i];
    }
  }

  sync(prevStates, currStates) {
    for (const r of this.rows) {
      r.prev = prevStates[r.i];
      r.state = currStates[r.i];
    }
  }

  draw(now, alpha, poseGroup, eye = null, forward = null) {
    this.board.update();
    this.dots.length = this.nearby.length = 0;
    const own = this.board.player, height = this.world.states[own.i].pos[1];
    for (const r of this.rows) {
      const { mesh, i, state } = r;
      mesh.visible = !this.world.out?.[i];
      if (!mesh.visible) {
        setMeshGhostOpacity(mesh, false, 1);
        r.ghostAt = null;
        r.ghostBlend = 0;
        continue;
      }
      // Ghosted (lagging/reconnecting) cars stay smoothly visible as translucent
      // holograms so drivers always see their line without harsh flickering.
      const isGhosted = !!this.world.ghosted?.[i];
      // Collision and radar state change immediately. Ease the hologram
      // through a short transition, bounded after stalls and rewinds.
      const dt = r.ghostAt == null ? 16 : Math.max(0, Math.min(50, now - r.ghostAt));
      r.ghostAt = now;
      r.ghostBlend = Math.max(0, Math.min(1, r.ghostBlend + (isGhosted ? dt / 130 : -dt / 90)));
      const fade = r.ghostBlend * r.ghostBlend * (3 - 2 * r.ghostBlend);
      setMeshGhostOpacity(mesh, fade > 0, 1 - fade * (.66 - .04 * Math.sin(now * .006)));
      const sim = this.world.sims[i], input = this.world.inputs?.[i];
      const speed = state.speed;
      r.pos = state.pos;
      this.dots.push(r);
      // Keep cars on another level on the map without triggering a
      // blind-spot warning under a bridge. Match the on-track rotation.
      if (!isGhosted && !own.out && !own.finished && Math.abs(r.pos[1] - height) <= 3) {
        const q = state.quat;
        r.yaw = Math.atan2(2 * (q[0] * q[2] + q[3] * q[1]), 1 - 2 * (q[0] * q[0] + q[1] * q[1]));
        r.v = speed;
        this.nearby.push(r);
      }
      poseGroup(mesh, r.prev, state, alpha, i);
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
      voice.lockup = brakingLock(state, voice.brake, sim);
      this.voices.push(voice);
    }
    return this.voices;
  }
}
