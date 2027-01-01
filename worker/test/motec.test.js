import { describe, expect, it } from "vitest";
import { LapChannels, ldFile } from "../public/js/motec.js";

const text = (v, at, n) => String.fromCharCode(...new Uint8Array(v.buffer, at, n)).replace(/\0.*$/s, "");
/** Reads the file the way an analysis tool does: from the header along the chain of channels. */
function read(bytes) {
  const v = new DataView(bytes.buffer), channels = [];
  for (let at = v.getUint32(8, true), before = 0; at; before = at, at = v.getUint32(at + 4, true)) {
    expect(v.getUint32(at, true)).toBe(before);
    const data = v.getUint32(at + 8, true), n = v.getUint32(at + 12, true);
    channels.push({ name: text(v, at + 32, 32), unit: text(v, at + 72, 12), hz: v.getUint16(at + 22, true), data, values: Array.from({ length: n }, (_, i) => v.getFloat32(data + 4 * i, true)) });
  }
  return { v, channels };
}

describe("lap for MoTeC", () => {
  it("writes header, names and samples where the format has them", () => {
    const bytes = ldFile({
      driver: "Zoë ".repeat(30), vehicle: "AR-01", venue: "Distelbach Ring", session: "Time trial", date: new Date(2026, 11, 31, 9, 5, 7),
      channels: [{ name: "Ground Speed", short: "Speed", unit: "km/h", hz: 200, data: Float32Array.of(1, 2.5, NaN) }, { name: "Gear", unit: "", hz: 20, data: Float32Array.of(3) }],
    });
    const { v, channels } = read(bytes);
    expect(v.getUint32(0, true)).toBe(0x40);
    expect(v.getUint32(86, true)).toBe(2);
    expect([text(v, 94, 16), text(v, 126, 16), text(v, 350, 64)]).toEqual(["31/12/2026", "09:05:07", "Distelbach Ring"]);
    expect(text(v, 158, 64)).toMatch(/^Zoe Zoe/);
    expect(bytes[158 + 63]).toBe(0);
    expect(text(v, v.getUint32(36, true) + 64, 64)).toBe("Time trial");
    expect(channels.map(({ name, unit, hz, values }) => [name, unit, hz, values])).toEqual([["Ground Speed", "km/h", 200, [1, 2.5, 0]], ["Gear", "", 20, [3]]]);
    expect(channels[0].data).toBe(v.getUint32(12, true));
    expect(channels[1].data + 4).toBe(bytes.length);
  });

  it("measures what a car at rest, a braking car and a moving damper show", () => {
    const channels = new LapChannels(400, 1000), zero = () => 0;
    const sim = new Proxy({}, { get: () => zero });
    const wheels = [0, 0, 0, 0].map(() => ({ compression: 0, slipAngle: 0, slipRatio: 0 }));
    for (let t = 1; t <= 400; t++) {
      const braking = t > 200 ? (t - 200) / 400 : 0; // 20 m/s² along z, and the left front damper closes at 0.05 m/s
      wheels[1].compression = 0.05 * braking; // the second wheel of the physics
      channels.take(sim, { speed: 50 - 20 * braking, lapProgress: t / 400, linVel: [0, 0, 50 - 20 * braking], angVel: [0, 0, 0], quat: [0, 0, 0, 1], pos: [0, 0, 0], wheels }, { steer: 0, throttle: 0, brake: 1 }, t);
    }
    const last = (name) => { const c = channels.list.find((c) => c.name === name); expect(c.data.length).toBe(c.hz); return c.data.at(-1); };
    expect(last("Ground Speed")).toBeCloseTo(40 * 3.6, 3);
    expect(last("Lap Distance")).toBeCloseTo(1000, 3);
    expect(last("G Force Long")).toBeCloseTo(-20 / 9.80665, 3);
    expect(last("G Force Vert")).toBeCloseTo(1, 5);
    expect(last("Damper Velocity FL")).toBeCloseTo(50, 2);
    for (const other of ["FR", "RL", "RR"]) expect(last("Damper Velocity " + other)).toBe(0);
    expect(channels.list.find((c) => c.name === "G Force Long").data[50]).toBe(0);
  });
});
