// Deterministic test drivers shared by the kernel and full-browser Club checks.
// These imports live outside public/ and are never bundled with the game.
import { readFileSync } from "node:fs";
import { OnlineWorld } from "../public/js/online-world.js";
import { FLAG, Sim } from "../public/js/sim.js";
import { buildWorldColliders, parseTrackBytes } from "../public/js/world-colliders.js";
import { speedPlan } from "../public/js/guide-lap.js";

const bytes = p => readFileSync(new URL("../../assets/" + p, import.meta.url));
const module = new WebAssembly.Module(bytes("practice/ar01.wasm"));
export const alternate = parseTrackBytes(bytes("tracks/rot-916937/track.bin"));
export const club = parseTrackBytes(bytes("tracks/club/track.bin"));
const barriers = buildWorldColliders(club);
export const park = { steer: 0, throttle: 0, brake: 65535, flags: 0 };
export const go = { steer: 0, throttle: 65535, brake: 0, flags: 0 };

export async function create(track = club) {
  const sims = await Promise.all([Sim.instantiate(module), Sim.instantiate(module)]);
  for (const sim of sims) {
    sim.loadTrack(track.bytes);
    sim.registerColliders(track === club ? barriers : buildWorldColliders(track));
  }
  return new OnlineWorld(sims, track);
}

// Both drivers use the same legal input channel as the network. The second
// deliberately gives the first a lead on the grid so both have a clean turn.
export function pilot(track, sim, delay) {
  const plan = speedPlan(track, 6.4, 6.5);
  let steer = 0, gas = 0, brake = 0, cooldown = 0;
  return state => {
    if (state.tick < delay) return park;
    const n = track.S, i = Math.round(state.lapProgress * n);
    const [tx, , tz] = track.center[(i + Math.max(4, Math.round(2 + .18 * state.speed))) % n];
    const [x, y, z, w] = state.quat, dx = tx - state.pos[0], dz = tz - state.pos[2];
    const side = dx * (1 - 2 * (y*y + z*z)) + dz * 2 * (x*z - y*w);
    const forward = dx * 2 * (x*z + y*w) + dz * (1 - 2 * (x*x + y*y));
    const aim = Math.atan2(side, Math.max(1, forward)) / (Math.PI / 6);
    steer += Math.max(-.07, Math.min(.07, aim - steer));
    const speedError = plan[(i + 3) % n] - state.speed;
    gas += (Math.min(.88, Math.max(0, .13 + speedError * .27)) - gas) * .34;
    brake += (Math.min(.58, Math.max(0, -.22 * speedError)) - brake) * .43;
    let flags = 0;
    if (--cooldown <= 0) {
      if (sim.rpm() > 6950 && sim.gear() < 8) flags = FLAG.SHIFT_UP;
      else if (sim.rpm() < 4300 && sim.gear() > 1) flags = FLAG.SHIFT_DOWN;
      if (flags) cooldown = 15;
    }
    return { steer: Math.round(Math.max(-1, Math.min(1, steer)) * 32767), throttle: Math.round(gas * 65535), brake: Math.round(brake * 65535), flags };
  };
}
