import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CockpitFeel } from "../public/js/cockpit-feel.js";
import { SEAT } from "../public/js/session.js";

const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const field = (id) => html.match(new RegExp(`<input[^>]*id="${id}"[^>]*>`))[0];
import { PostProcessPipeline } from "../public/js/postprocess.js";

describe("how the driver's seat feels", () => {
  it("offers three presets that only set options one can also reach one by one, natural being the default", () => {
    expect([...html.matchAll(/data-seat="(\w+)"/g)].map((m) => m[1])).toEqual(Object.keys(SEAT));
    for (const set of Object.values(SEAT)) for (const id of Object.keys(set)) expect(html).toContain(`<label for="${id}">`);
    for (const [id, value] of Object.entries(SEAT.natural)) {
      const el = field(id);
      if (typeof value === "boolean") expect(/ checked/.test(el), id).toBe(value);
      else expect(Number(el.match(/value="(\d+)"/)[1]), id).toBe(value);
    }
  });

  it("keeps the eye still in the car when calm, and moves it more when raw than when natural", () => {
    const quat = { x: 0, y: 0, z: 0, w: 1 };
    const most = (set) => {
      const feel = new CockpitFeel(), wheels = Array.from({ length: 4 }, () => ({ compression: 0.04, slipAngle: 0, slipRatio: 0 }));
      let far = 0;
      for (let k = 0; k < 240; k++) {
        wheels[1].compression = 0.04 + 0.02 * (k % 7 === 0);
        const o = feel.step({ dtSec: 1 / 60, quat, wheels, tireLoads: [4000, 4000, 4000, 4000], speed: 75, gear: 5 + (k > 90), latG: k > 120 ? 2.5 : 0, lonG: k < 100 ? -3 : 0, apexCurv: 0.01, draftLevel: 0.5, scrapeIntensity: k === 60 ? 1 : 0,
          headMotion: set.headMotion / 100, horizonLock: set.horizonLock / 100 });
        far = Math.max(far, Math.hypot(o.eyeX, o.eyeY, o.eyeZ) * 1000 + (Math.abs(o.eyeYaw) + Math.abs(o.eyeRoll) + Math.abs(o.eyePitch)) * 57.3);
      }
      return far;
    };
    expect(most(SEAT.calm)).toBe(0);
    expect(most(SEAT.natural)).toBeGreaterThan(5);
    expect(most(SEAT.raw)).toBeGreaterThan(most(SEAT.natural) * 1.2);
  });
});

describe("no visor", () => {
  it("leaves no raindrops in front of the eyes, and brings them back with the visor", () => {
    const uniforms = Object.fromEntries(["uVisorSpray", "uVisorGrime", "uTearOffProgress", "uVisorDrops"].map((name) => [name, { value: 1 }]));
    const set = (...state) => PostProcessPipeline.prototype.setVisorState.call({ _compMat: { uniforms } }, ...state);
    set(0, 0, 0, 0);
    expect(uniforms.uVisorDrops.value).toBe(0);
    set(0.5, 0.2, 0);
    expect(uniforms.uVisorDrops.value).toBe(1);
  });
});
