// Session-only visual wear. Read the integrated wheels and the road mesh's
// moving frame. Never feed this texture back into a car or the referee.
import { Vector3 } from "../vendor/three.module.js";
import { roadH } from "./track.js";
import { CAR } from "./car-data.js";
import { HUB_F, HUB_R, HUB_X } from "./car-size.js";
import { DT_MS } from "./sim.js";
import { travelSlip } from "./wheel-contact.js";

const STRIDE = 10; // 40 Hz even when a peer stalls or a renderer skips frames.
const SECONDS = STRIDE * DT_MS / 1000;
const QUARTER = SECONDS / 4;
const STATIC = CAR.weightN / 4;

function along(p, track, i) {
  const c = track.center[i], t = track.tangent[i];
  return (p[0] - c[0])*t[0] + (p[1] - c[1])*t[1] + (p[2] - c[2])*t[2];
}

// lapProgress is an index fraction, not an arc length. From the car's
// station, bracket the tyre between successive road cross-sections. This
// also handles a banked turn, a nonuniform mesh and either side of the seam.
function contact(track, g, station, state, w, load, brake, wet, trails, seat) {
  const wh = state.wheels[w];
  const p = wh.pos, n = track.S;
  let i = station, a = along(p, track, i);
  for (let search = 0; search < 6; ++search) {
    const next = a >= 0;
    const j = next ? (i+1) % n : (i+n-1) % n;
    const b = along(p, track, j);
    if (next ? b <= 0 : b >= 0) {
      const k = next ? i : j, end = next ? j : i;
      const f = a === b ? 0 : (next ? a : -b) / (a-b);
      const h = 1-f, c = track.center[k], d = track.center[end];
      const x = p[0] - h*c[0] - f*d[0], y = p[1] - h*c[1] - f*d[1], z = p[2] - h*c[2] - f*d[2];
      const lat = x*(h*g.sideX[k] + f*g.sideX[end]) + y*(h*g.sideY[k] + f*g.sideY[end])
        + z*(h*g.sideZ[k] + f*g.sideZ[end]);
      const half = (h*track.width[k] + f*track.width[end]) * .5;
      if (!(Math.abs(lat) <= half) || x*x+y*y+z*z-lat*lat > 1) return;
      const slip = Math.max(Math.abs(wh.slipAngle), Math.abs(wh.slipRatio));
      track.splatTrackEvolution(g.cumS[k] + f*g.segLen[k], lat, load / STATIC, slip, wet, brake, QUARTER, half);
      if (trails && seat !== trails.own) trails.mark(track, g, k, f, lat, half, state, w, seat * 4 + w, wet);
      return;
    }
    i = j;
    a = b;
  }
}

function physicalCar(track, g, state, sim, brake, wet, trails, seat) {
  if (!(state.speed > 4) || !Number.isFinite(state.lapProgress)) return;
  const i = Math.floor(state.lapProgress * track.S) % track.S;
  const lost = sim.partFlags() >>> 10;
  for (let w = 0; w < 4; ++w) {
    if (lost & (1 << w)) continue;
    const load = sim.tireLoad(w);
    if (load > 0) contact(track, g, i, state, w, load, brake, wet, trails, seat);
  }
}

// Line-following opponents have a body pose, no wheel force channels.
// Approximate their four patches in the road frame, including inside locks.
function plannedCar(track, c, wet) {
  if (c.pitPhase !== "track" || c.retired || !(c.v > 4)) return;
  const yaw = c.slipYaw + c.crab, sin = Math.sin(yaw), cos = Math.cos(yaw);
  for (let w = 0; w < 4; ++w) {
    const side = (w & 1) ? 1 : -1, z = w < 2 ? HUB_F : HUB_R;
    const lock = w < 2 && c.lockupTimer > 0 && c.lockupSide === side;
    const slip = Math.min(1, Math.abs(c.slipYaw)*3 + (lock ? .6 : 0));
    track.splatTrackEvolution(c.s + z*cos - side*HUB_X*sin, c.lat + side*HUB_X*cos + z*sin,
      1, slip, wet, c.brake, QUARTER);
  }
}

export function leaveTyreMarks(track, ai, racing, world, state, sim, brake, pit, wet, trails = null) {
  if ((world ? world.tick : state.tick) % STRIDE || !track.splatTrackEvolution) return;
  if (world) {
    // Both seats iterate in grid order. Includes the local car exactly once.
    for (let i = 0; i < world.sims.length; ++i) {
      if (!world.out[i] && !world.ghosted?.[i] && !world.pits?.[i]?.onPitAsphalt) physicalCar(track, ai.geom, world.states[i], world.sims[i], world.inputs[i].brake / 65535, wet, trails, i);
    }
  } else {
    if (!pit) physicalCar(track, ai.geom, state, sim, brake, wet);
    if (racing && ai.phase === "racing") {
      for (let i = 0; i < ai.cars.length; ++i) plannedCar(track, ai.cars[i], wet);
    }
  }
  track.readRoadState?.(sim.roadState?.()); // on a circuit whose road changes the kernel lays rubber and marbles
  track.tickTrackEvolution(SECONDS, wet);
}

// Near-field marks are more detailed than the persistent road texture.
// Each opponent's four wheels have independent strip endpoints. A missing
// sample, lost wheel or removal breaks the strip before the next contact.
export class RivalTyres {
  constructor(effects, eye, own) {
    this.effects = effects;
    this.eye = eye;
    this.own = own;
    this.rows = Array.from({ length: 32 }, () => ({
      last: -Infinity, at: new Vector3(), across: new Vector3(), length: 0,
    }));
    this.at = new Vector3();
    this.side = new Vector3();
    this.dir = new Vector3();
    this.normal = new Vector3();
  }

  mark(track, g, i, f, lat, half, state, w, slot, wet) {
    const wh = state.wheels[w], ratio = travelSlip(state, wh), angle = Math.abs(wh.slipAngle);
    const slip = Math.hypot(ratio, 1.15 * angle);
    if (!(slip > .145) || wet > .35) return;
    const p = wh.pos, eye = this.eye;
    const d2 = (p[0]-eye.x)**2 + (p[1]-eye.y)**2 + (p[2]-eye.z)**2;
    if (d2 > 145*145) return;

    // Sit on the crowned surface, not at a fixed height below the hub.
    const h = 1 - f, j = (i + 1) % track.S;
    const normal = this.normal.fromArray(track.up[i]).multiplyScalar(h);
    const a = this.at, side = this.side;
    normal.addScaledVector(a.fromArray(track.up[j]), f).normalize();
    side.set(h*g.sideX[i] + f*g.sideX[j], h*g.sideY[i] + f*g.sideY[j], h*g.sideZ[i] + f*g.sideZ[j]);
    a.fromArray(track.center[i]).multiplyScalar(h).addScaledVector(this.dir.fromArray(track.center[j]), f)
      .addScaledVector(side, lat).addScaledVector(normal, roadH(lat / half) + .014);

    const row = this.rows[slot];
    if (!row) return;
    const width = (w < 2 ? .127 : .159) * (1 + Math.min(.22, angle * .45));
    const consecutive = row.last === state.tick - STRIDE;
    row.last = state.tick;
    const dir = this.dir.subVectors(a, row.at), distance = dir.length();
    if (!consecutive || distance >= 4.5) {
      row.length = 0;
      row.at.copy(a);
      row.across.copy(side).normalize().multiplyScalar(width);
      return;
    }
    if (distance < .20) return;
    side.crossVectors(normal, dir).normalize().multiplyScalar(width);
    if (side.dot(row.across) < 0) side.negate();
    const strength = Math.min(1, (slip - .13) / .34);
    const alpha = strength * (ratio < -.14 ? .88 : .73);
    const end = row.length + distance * 1.65;
    this.effects.rivalSkid(row.at, row.across, a, side, row.length, end, alpha);
    row.at.copy(a);
    row.across.copy(side);
    row.length = end;
    // No brake-pedal heuristic. Only an actual sustained lock or slide
    // close enough to see can spend slots in the shared smoke pool.
    if (d2 < 85*85 && state.speed > 10 && (ratio <= -.45 || angle > .34)) {
      this.effects.rivalSmoke(a, state.linVel, strength * (1 - d2 / (85*85)));
    }
  }
}
