import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { loadModules, makeRig, measure } from "../../tools/crew_clip.mjs";

// A car against a rail. The driver stops a boot length from the
// right front tyre to have a look. A clear line to the rail alone
// used to allow the whole lower leg to swing through the wheel.
it("keeps the boot outside the tyre when the driver scuffs the gravel", async () => {
  const m = await loadModules();
  const track = m.parseTrack(Uint8Array.from(readFileSync(new URL("../../assets/tracks/gp/track.bin", import.meta.url))).buffer);
  const rig = makeRig(m, { track, layout: m.buildWorldLayout(track), seed: 6 });
  const drivers = rig.rd.drivers;
  const body = new Float64Array(64 * 7), piece = new Float64Array(8);
  const rightBoot = 15 * 7;
  let margin = Infinity, seen = 0, travel = 0, x, z;
  measure(rig, 11, { seconds: 40, each(t, dt, wrecks) {
    if (t < 37 || t > 39.5 || !/gravel/.test(drivers.state(0).phase)) return;
    const n = drivers.capsules(0, body), w = wrecks[0];
    w.update();
    if (!w.on || n < 16) return;
    if (!seen++) { x = body[rightBoot]; z = body[rightBoot + 2]; }
    travel = Math.max(travel, Math.hypot(body[rightBoot] - x, body[rightBoot + 2] - z));
    for (let i = 13; i <= 15; i++) { // thigh, shin and boot
      const o = i * 7;
      for (let k = 0; k <= 12; ++k) {
        const at = j => body[o + j] + (body[o + j + 3] - body[o + j]) * k / 12;
        const d = m.space.carDistance(...w.local(at(0), at(1), at(2)), w.flags, piece);
        margin = Math.min(margin, d - body[o + 6]);
      }
    }
  } });
  expect(seen).toBeGreaterThan(50);
  expect(travel).toBeGreaterThan(.12);
  expect(margin).toBeGreaterThan(0.005);
}, 30000);
