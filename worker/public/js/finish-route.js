// Presentation only. A cooldown lap never appends a tick or asks the referee for another session.
import { Vector3, Matrix4, Quaternion } from "../vendor/three.module.js";
import { HUB_F, HUB_R, HUB_X, TYRE_R, ROAD_Y } from "./car-size.js";
import { SHELL_Y } from "./presentation.js";

const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
function ease(t) { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); }
const vec = p => new Vector3(...p);
const Y = new Vector3(0, 1, 0);

export const PORTRAIT_KEY = "sttr-portrait";
// The face is a local keepsake (0 = none .. 5 = apex champion). Today's welcome reflects only today's result.
export function reception({ tier, ms, gold, improved, rival, record, won, previous }) {
  const medal = tier === "GOLD" ? 4 : tier === "SILVER" ? 3 : tier === "BRONZE" ? 2 : 0;
  const exceptional = won || record || (medal === 4 && ms > 0 && ms <= gold * .98);
  const level = exceptional ? 5 : Math.max(medal, rival ? 2 : improved ? 1 : 0);
  const portrait = Math.max(level, /^[0-5]$/.test(previous) ? Number(previous) : 0);
  return { level, portrait, joy: [.12, .28, .46, .66, .84, 1][level] };
}

function find(points, key, value) {
  let a = 0, b = points.length - 1;
  while (b > a + 1) {
    const i = (a + b) >> 1;
    if (points[i][key] <= value) a = i;
    else b = i;
  }
  return a;
}

// Cubic interpolation in metres. Tangents use both neighbouring chords so the
// nose doesn't twitch at circuit sample boundaries or through the pit throat.
function hermite(out, a, b, u) {
  const s = u * u, t = s * u, d = b.d - a.d;
  return out.copy(a.p).multiplyScalar(2 * t - 3 * s + 1)
    .addScaledVector(b.p, 3 * s - 2 * t)
    .addScaledVector(a.f, (t - 2 * s + u) * d).addScaledVector(b.f, (t - s) * d);
}

export class FinishRoute {
  constructor(track, pit, state, box) {
    if (!pit?.entryPts?.length || !pit.playerBox || !(pit.entryTrackIdx > 2)) throw Error("No pit entry");
    const pts = this.points = [];
    const add = (p, up = Y) => {
      const last = pts.at(-1);
      const gap = last ? last.p.distanceTo(p) : 0;
      if (last && gap < .01) return;
      pts.push({ p, up, d: (last?.d ?? 0) + gap, t: 0 });
    };
    const end = pit.entryTrackIdx, start = vec(track.center[0]);
    const entry = vec(pit.entryPts[0]), last = vec(track.center[end]);
    const across = i => vec(track.up[i]).cross(vec(track.tangent[i])).normalize();
    const startSide = vec(state.pos).sub(start).dot(across(0));
    const laneSide = entry.clone().sub(last).dot(across(end));
    let remaining = 0;
    const dist = new Float64Array(end + 1);
    for (let i = 1; i <= end; i++) {
      remaining += vec(track.center[i]).distanceTo(vec(track.center[i - 1]));
      dist[i] = remaining;
    }
    for (let i = 0; i < end; i++) {
      const p = vec(track.center[i]), u = ease(1 - (remaining - dist[i]) / 85);
      const offset = startSide * (1 - ease(dist[i] / 72)) + laneSide * u;
      add(p.addScaledVector(across(i), clamp(offset, -track.width[i] / 2 + .35, track.width[i] / 2 - .35)), vec(track.up[i]));
    }
    for (let i = 0; i < pit.entryPts.length; i++) {
      add(vec(pit.entryPts[i]), vec(track.up[end]).lerp(Y, ease(i / 4)).normalize());
    }
    const mouth = pts.at(-1), stop = box ? new Vector3(box.x, box.y, box.z) : vec(pit.playerBox.pos);
    const garage = vec(pit.fwdOut), length = stop.clone().sub(mouth.p).dot(vec(pit.th0));
    if (!(length > 4)) throw Error("No stopping room");
    const delta = stop.clone().sub(mouth.p).dot(garage);
    for (let i = 1, n = Math.ceil(length / 1.5); i <= n; i++) {
      const u = i / n;
      add(mouth.p.clone().lerp(stop, u).addScaledVector(garage, delta * (ease((u - .1) / .7) - u)));
    }
    this.length = pts.at(-1).d;
    this.entry = pts[end].d;
    const N = pts.length - 1;
    // Slower on bends. A backwards braking pass and a forwards engine pass
    // bound changes in speed, including the last few metres to the marks.
    for (let i = 0; i <= N; i++) {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(i + 1, N)], q = pts[i];
      q.f = b.p.clone().sub(a.p).normalize();
      const limit = i >= end ? Math.min(pit.speedLimitMps || 22, i === N ? 0 : 15) : 60;
      let curvature = 0;
      if (i && i < N) curvature = q.p.clone().sub(a.p).normalize()
        .sub(b.p.clone().sub(q.p).normalize()).length() * 2 / (b.d - a.d);
      q.speed = Math.min(limit, Math.sqrt((i >= end ? 6 : 15) / Math.max(.001, curvature)));
    }
    for (let i = N - 1; i >= 0; i--) {
      const p = pts[i], b = pts[i + 1];
      p.speed = Math.min(p.speed, Math.sqrt(b.speed ** 2 + 2 * (p.d >= mouth.d ? 4 : 9) * (b.d - p.d)));
    }
    pts[0].speed = Math.min(pts[0].speed, Math.max(5, state.speed || 0));
    for (let i = 1; i <= N; i++) {
      const a = pts[i - 1], b = pts[i], gap = b.d - a.d;
      b.speed = Math.min(b.speed, Math.sqrt(a.speed ** 2 + 2 * 5.5 * gap));
      b.t = a.t + 2 * gap / (a.speed + b.speed);
    }
    this.duration = pts[N].t;
    this.pitTime = Math.max(0, pts[end].t - 2);
    this.spin = state.wheels.map(w => w.spin || 0);
    this.state = { pos: [0, 0, 0], quat: [0, 0, 0, 1], wheels: this.spin.map(() => ({ pos: [0, 0, 0], slipRatio: 0, slipAngle: 0, contact: true })) };
    this.at = new Vector3(); this.forward = new Vector3(); this.left = new Vector3(); this.up = new Vector3();
    this.q = new Quaternion(); this.basis = new Matrix4();
    this.back = new Vector3(); this.front = new Vector3(); this.temp = new Vector3();
    this.pose(0);
  }

  point(d, out) {
    const pts = this.points;
    if (d <= 0) return out.copy(pts[0].p).addScaledVector(pts[0].f, d);
    if (d >= this.length) return out.copy(pts.at(-1).p).addScaledVector(pts.at(-1).f, d - this.length);
    const i = find(pts, "d", d), a = pts[i], b = pts[i + 1];
    return hermite(out, a, b, (d - a.d) / (b.d - a.d));
  }

  pose(time) {
    const t = clamp(time, 0, this.duration), pts = this.points;
    const i = find(pts, "t", t), a = pts[i], b = pts[i + 1], tau = t - a.t;
    this.accel = time >= this.duration ? 0 : (b.speed - a.speed) / (b.t - a.t);
    const st = this.state, v = st.speed = time >= this.duration ? 0 : a.speed + this.accel * tau;
    const d = this.d = time >= this.duration ? this.length : Math.min(b.d, a.d + .5 * (a.speed + v) * tau);
    const u = (d - a.d) / (b.d - a.d);
    this.fraction = (i + u) / (pts.length - 1);
    const { at, forward, up, left, back, front, temp, q } = this;
    hermite(at, a, b, u);
    this.point(d + HUB_F, front);
    this.point(d + HUB_R, back);
    forward.subVectors(front, back).normalize();
    left.crossVectors(up.lerpVectors(a.up, b.up, u), forward).normalize();
    up.crossVectors(forward, left).normalize();
    q.setFromRotationMatrix(this.basis.makeBasis(left, up, forward)).toArray(st.quat);
    const curvature = 2 * temp.copy(front).add(back).addScaledVector(at, -2).dot(left) / (HUB_F ** 2 + HUB_R ** 2);
    const roll = this.latG = curvature * v * v / 9.81;
    const steer = this.steer = clamp(Math.atan((HUB_F - HUB_R) * curvature), -.42, .42);
    temp.lerpVectors(front, back, .5).addScaledVector(up, -ROAD_Y - SHELL_Y - .000006 * v * v).toArray(st.pos);
    for (let j = 0; j < 4; j++) {
      const w = st.wheels[j], x = j % 2 ? HUB_X : -HUB_X;
      temp.copy(at).addScaledVector(forward, j < 2 ? HUB_F : HUB_R).addScaledVector(left, x)
        .addScaledVector(up, TYRE_R - .007).toArray(w.pos);
      w.steer = j < 2 ? steer : 0;
      w.spin = this.spin[j] + d / TYRE_R;
      w.compression = .055 + .000006 * v * v - .004 * roll * x;
    }
    return st;
  }
}
