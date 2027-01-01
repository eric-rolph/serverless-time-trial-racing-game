/**
 * fleet-posts.js: the marshals' buggies. One waits behind the barrier near every second marshal post, a few at most, where nobody can drive into it.
 * Looks only: it collides with nothing, but people walk round it (DrawnSolids).
 */
import { createParkedVehicle, vehicleSpec } from "./rescue-models.js";

const KIND = "marshalBuggy", MOST = 8, FAR = 240; // vehicles; metres from which it is worth a draw
/** Places beside the post: metres along the road, metres further away from it. */
const PLACES = [[4.2, 1.2], [-4.2, 1.2], [4.8, 2.4], [-4.8, 2.4], [6.5, 1.6], [-6.5, 1.6], [6.5, 3.4], [-6.5, 3.4], [8.5, 1.8], [-8.5, 1.8], [11, 2.6], [-11, 2.6]];

/** [{ x, y, z, yaw, tilt, lean }] on this circuit. blocked(x, z, m): does something stand there? */
export function buggyPlaces(sites, ground, blocked) {
  const S = vehicleSpec(KIND), out = [], hl = S.L / 2 + 0.35, hw = S.W / 2 + 0.35;
  for (let n = 0; n < sites.length && out.length < MOST; n++) {
    if (n % 2) continue; const site = sites[n], fx = site.ahead[0], fz = site.ahead[2], ox = site.across[0] * site.away, oz = site.across[2] * site.away;
    for (const [along, off] of PLACES) {
      const x = site.p[0] + fx * along + ox * off, z = site.p[2] + fz * along + oz * off, turn = along > 0 ? Math.PI : 0, sx = Math.sin(site.yaw), cz = Math.cos(site.yaw), at = (u, v) => [x + cz * u + sx * v, z - sx * u + cz * v]; let free = true, lo = 1e9, hi = -1e9;
      for (let v = -hl; free && v <= hl + 0.01; v += hl / 3) for (let u = -hw; u <= hw + 0.01; u += hw / 2) { const [a, b] = at(u, v), y = ground(a, b); if (!Number.isFinite(y) || blocked(a, b, 0.3)) { free = false; break; } lo = Math.min(lo, y); hi = Math.max(hi, y); }
      if (!free || hi - lo > 0.45 || Math.abs(ground(x, z) - site.p[1]) > 0.8) continue; // level enough to leave it there
      const front = ground(...at(0, S.axF)), back = ground(...at(0, S.axR)), left = ground(...at(S.track / 2, 0)), right = ground(...at(-S.track / 2, 0)), s = turn ? -1 : 1;
      out.push({ x, z, y: (front + back + left + right) / 4, yaw: site.yaw + turn, tilt: -Math.atan2(front - back, S.wheelbase) * s, lean: Math.atan2(left - right, S.track) * s }); break;
    }
  }
  return out;
}

export class PostBuggies {
  constructor(parent, places, { applyWorldAtmosphere = null } = {}) {
    this.meshes = places.map((p) => {
      const m = createParkedVehicle(KIND, { applyWorldAtmosphere, lights: 0.0001 }); m.name = "Marshals' buggy"; m.rotation.order = "YXZ";
      m.position.set(p.x, p.y, p.z); m.rotation.set(p.tilt, p.yaw, p.lean); m.updateMatrixWorld(true); m.matrixAutoUpdate = false; m.userData.skipProbe = true; parent.add(m); return m;
    });
    this.n = 0;
  }
  /** One of them a frame: is it near enough? busy: somebody is at work out there, so their beacons turn. */
  update(cam, zoom, busy) {
    const m = this.meshes[this.n = (this.n + 1) % Math.max(1, this.meshes.length)]; if (!m || !cam) return;
    m.visible = Math.hypot(cam.x - m.position.x, cam.z - m.position.z) * zoom < FAR; m.material.userData.uBeacon.value.set(busy ? 1 : 0, 1, 0, 0);
  }
  /** Every one of them in the picture while shaders are built. */
  show() { for (const m of this.meshes) m.visible = true; }
  dispose() { for (const m of this.meshes) m.removeFromParent(); this.meshes.length = 0; }
}
