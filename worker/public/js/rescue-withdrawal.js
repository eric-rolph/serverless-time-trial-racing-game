// A late ignition interrupts the current shot. The original hand targets,
// action clock, queued paths and driver pose survive the interruption.
import { armTo, neckAim } from "./crew-space.js";
import { CH, POSES, clamp, ease, mix, wrap } from "./medical-people.js";

const TURN = Math.PI / 12;
const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

function take(S, p) {
  const wheel = p === S.shot.wheelHolder && S.m.props.wheel.on ? { at: [...S.wheelAt], yaw: S.wheelYaw } : null;
  const held = wheel || S.keeper === p, jet = p.holds === "EXTINGUISHER";
  const target = held ? p.P.slice() : jet ? POSES.PUSH : p.load ? POSES.CARRY : POSES.STAND.slice();
  const protect = !held && !p.load;
  if (protect) {
    // Fold a forearm across the face while leaving the other hand free.
    const side = p.seed < .5 ? 1 : -1;
    target[CH.SB] = .08;
    armTo(target, side, 0, 0, 0, 0, 1, -.03 * side, 1.46 + .12 * p.seed, .32, .92 + .45 * p.seed);
  }
  // Some shot marks lie very close to the rail. Taper the margin
  // for the first and last step only. Never reduce vehicle clearance.
  let room = .2;
  while (room > .01 && !S.free(p.x, p.z, room)) room -= .04;
  return { p, room, wheel, jet, target, protect, guard: 0, x: p.x, y: p.y, z: p.z, yaw: p.yaw,
    up: p.up, onCar: p.onCar, v: p.v, P: p.P.slice(), looking: p.looking,
    sight: [...p.sight], hung: [...p.hung], turn: p.P[CH.HY], pitch: p.P[CH.HP],
    path: [], weight: 0, speed: 0, delay: .06 + p.seed * .13, retry: 0 };
}

// Test every step along a candidate, including the last metre behind a
// vehicle. A medic on a sidepod may leave the wreck only on their own side.
function open(S, q, x, z, home, team) {
  if (!S.stands(x, z, .25)) return false;
  if (S._inWreck(x, z, .12)) {
    if (home > (q.onCar ? .74 : .20) || q.x * (x - q.x) < 0) return false;
  }
  if (Math.abs(S.ground(x, z) - S.ground(q.p.x, q.p.z)) > .16 + .34 * Math.hypot(x - q.p.x, z - q.p.z)) return false;
  if (S.bed.on) {
    const b = S.bed, c = Math.cos(b.yaw), s = Math.sin(b.yaw);
    if (Math.abs(c * (x - b.x) - s * (z - b.z)) < .5 && Math.abs(s * (x - b.x) + c * (z - b.z)) < 1.22) return false;
  }
  for (const o of team) if (o !== q) {
    const r = Math.min(.55, distance(o.p, q.p) - .015);
    if (Math.hypot(x - o.p.x, z - o.p.z) < r) return false;
    // Leave room for the whole route, in both directions. Two routes
    // with clear endpoints can still cross when the team walks back.
    let from = o;
    for (const to of o.path) {
      const dx = to.x - from.x, dz = to.z - from.z;
      const t = clamp(((x - from.x) * dx + (z - from.z) * dz) / (dx * dx + dz * dz || 1), 0, 1);
      if (Math.hypot(x - from.x - t * dx, z - from.z - t * dz) < Math.min(r, .41)) return false;
      from = to;
    }
  }
  return true;
}

// Short, obstacle-tested legs. If the wall blocks the straight route,
// make progress along it and choose again from the end of that leg.
function escape(S, q, f, team, fires) {
  const p = q.p, d = distance(p, f);
  if (d >= f.r - .02) return;
  const away = d > .02 ? Math.atan2(p.x - f.x, p.z - f.z) : p.yaw + Math.PI;
  let best = .03, end;
  for (let k = 0; k < 17; k++) {
    const a = away + TURN * Math.ceil(k / 2) * (k % 2 ? 1 : -1), sx = Math.sin(a), sz = Math.cos(a);
    for (let l = .14; l < f.r + 1.8; l += .14) {
      const x = p.x + l * sx, z = p.z + l * sz;
      let gap = Infinity;
      for (const h of fires) gap = Math.min(gap, Math.hypot(x - h.x, z - h.z) - h.r + f.r);
      if (gap < d - .10 || !open(S, q, x, z, Math.hypot(x - q.x, z - q.z), team)) break;
      if (q.onCar && S._inWreck(x, z, .12)) continue;
      const score = Math.min(gap, f.r) - d - l * .09 + (gap >= f.r ? .5 : 0);
      if (score > best) { best = score; end = { x, z }; }
      if (gap >= f.r) break;
    }
    if (end && fires.every(h => distance(end, h) >= h.r)) break;
  }
  if (end) q.path.push(end);
}

function pose(S, q, f, dt, home) {
  const { p, weight: u, target } = q, k = ease(u);
  const away = Math.hypot(p.x - q.x, p.z - q.z);
  // Unfold, then step off the sidepod. Descend under control, reversing
  // the same movement to climb back up after the fire is out.
  const down = ease((away - .07) / 1.12);
  p.up = q.up * (1 - down);
  p.onCar = q.onCar && down < .05;
  p.y = mix(q.y, S.ground(p.x, p.z) + p.up, k);
  p.v = mix(q.v, q.speed, k);
  const face = home ? q.yaw : distance(p, f) < .12 ? p.yaw : Math.atan2(f.x - p.x, f.z - p.z);
  const turn = wrap(face - p.yaw);
  p.yaw = Math.abs(turn) < dt * 3.7 ? face : p.yaw + clamp(turn, -dt * 3.7, dt * 3.7);
  q.guard = clamp(q.guard + dt * (S.sc.burning ? 3.2 : -1.65), 0, 1);
  for (let i = 0; i < p.P.length; i++) {
    const ready = q.protect || q.jet ? mix(POSES.STAND[i], target[i], ease(q.guard)) : target[i];
    p.P[i] = mix(q.P[i], ready, k);
  }
  if (q.protect) p.P[CH.SB] += k * .015 * Math.sin(S.age * 3.2 + p.id);
  if (q.wheel) {
    // The released wheel already belongs to this marshal. Keep his
    // upper body, grips and prop together through the turn.
    const w = q.wheel, a = p.yaw - q.yaw, c = Math.cos(a), s = Math.sin(a);
    const dx = w.at[0] - q.x, dz = w.at[2] - q.z;
    S.wheelAt[0] = p.x + c * dx + s * dz;
    S.wheelAt[1] = w.at[1] + (p.y - q.y);
    S.wheelAt[2] = p.z - s * dx + c * dz;
    S.shot.showWheel(S, w.yaw + a);
    // The driver clock is paused, so update the rendered transform now.
    const prop = S.m.props.wheel;
    S.m.show("wheel", prop.f, prop.p, prop.q);
  }
  p.looking = u > .2 || q.looking;
  if (u > 0) {
    p.sight[0] = f.x; p.sight[1] = f.y + .42; p.sight[2] = f.z;
    neckAim(p.P, p.x, p.y, p.z, p.yaw, p.scale, p.sight, p.bearing);
    q.turn += clamp(p.bearing[0] - q.turn, -4 * dt, 4 * dt);
    q.pitch += clamp(p.bearing[1] - q.pitch, -3 * dt, 3 * dt);
    p.P[CH.HY] = mix(q.P[CH.HY], q.turn, k);
    p.P[CH.HP] = mix(q.P[CH.HP], q.pitch, k);
  } else {
    p.sight[0] = q.sight[0]; p.sight[1] = q.sight[1]; p.sight[2] = q.sight[2];
    p.hung[0] = q.hung[0]; p.hung[1] = q.hung[1];
  }
  S._write(p);
  if (u > .5 && q.protect) p.actor.hands = null;
}

export class Withdrawal {
  constructor(S) {
    this.team = S.people.filter(p => p.actor && p.shown && p.used).map(p => take(S, p));
    this.clear = 0;
    this.fires = [];
  }
  alert(S, sc) {
    this.clear = 0;
    let changed = sc.flames.length !== this.fires.length;
    this.fires.length = sc.flames.length;
    for (let i = 0; i < sc.flames.length; i++) {
      const h = sc.flames[i], f = h.pos, old = this.fires[i], r = Math.max(2.65, (h.radius || 1.4) + .75);
      if (old && Math.hypot(f.x - old.wx, f.z - old.wz) < .22 && Math.abs(old.r - r) < .1) continue;
      const [x, y, z] = S.local([f.x, f.y, f.z]);
      this.fires[i] = { x, y, z, r, wx: f.x, wz: f.z };
      changed = true;
    }
    if (!changed) return;
    for (const q of this.team) {
      q.gap = Infinity;
      for (const h of this.fires) {
        const gap = distance(q.p, h) - h.r;
        if (gap < q.gap) { q.gap = gap; q.at = h; }
      }
      if (q.moving) q.path[q.path.length - 1] = { x: q.p.x, z: q.p.z };
      q.retry = 0;
      q.moving = false;
    }
    this.team.sort((a, b) => a.gap - b.gap);
  }
  step(S, dt) {
    if (!S.sc.burning) this.clear += dt;
    const back = this.clear > .45;
    let done = back;
    for (const q of this.team) {
      const p = q.p, f = q.at;
      if (!back && !q.moving && distance(p, f) < f.r - .02 && (q.retry -= dt) <= 0) {
        const n = q.path.length;
        escape(S, q, f, this.team, this.fires);
        q.moving = q.path.length > n;
        q.retry = .27;
      }
      const needed = distance(p, f) < (q.jet ? 7.5 : f.r - .02);
      if (!q.weight && !q.path.length && (back || !needed) && p.yaw === q.yaw) continue;
      if ((q.delay -= dt) > 0) { done = false; continue; }
      const home = back && !q.path.length;
      q.weight = clamp(q.weight + dt * (home ? -1.6 : q.onCar ? 1.9 : 2.8), 0, 1);
      const goal = back && !home ? q.path.at(-2) || q : !back && q.moving ? q.path.at(-1) : null;
      if (goal && q.weight > .36) {
        const d = distance(p, goal), cap = back ? 1.4 : 1.85 + .35 * p.seed;
        q.speed = Math.min(cap, q.speed + 5.5 * dt, Math.sqrt(8 * d));
        const k = Math.min(1, q.speed * dt / Math.max(d, .0001));
        const x = mix(p.x, goal.x, k), z = mix(p.z, goal.z, k);
        const room = Math.min(.20, q.room + Math.hypot(x - q.x, z - q.z) * .35);
        if (d < .0001 || S.stands(x, z, room, .20)) {
          p.x = x; p.z = z;
          if (k === 1 || d < .0001) {
            if (back) q.path.pop();
            q.moving = false;
            q.speed = 0;
          }
        } else {
          q.speed = 0;
          if (!back) {
            if (distance(p, q.path.at(-2) || q) < .001) q.path.pop();
            else q.path[q.path.length - 1] = { x: p.x, z: p.z };
            q.moving = false;
          }
        }
      }
      pose(S, q, f, dt, home);
      if (q.path.length || q.weight || p.yaw !== q.yaw) done = false;
    }
    return done;
  }
}
