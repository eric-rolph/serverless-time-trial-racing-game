import { describe, expect, it } from "vitest";
import { COM, G, LINE, LiftedLoad, MASS, PULL, SLOT, STRAP } from "../public/js/lift-load.js";

const LEG = (STRAP - 2 * SLOT[0]) / 2, TAUT = 0.31 + SLOT[1] + Math.sqrt(LEG * LEG - SLOT[0] ** 2) + LINE; // tip over the road when the strap has just become straight
const soft = (t) => { const u = Math.min(1, Math.max(0, t)); return u * u * (3 - 2 * u); };
/** Up in 6 s, 4 m across and a quarter turn in 7 s, down again in 6: what the crane does with every car. */
function lift(L, { helpers = false, fps = 60, each = null, flags = 0, gust = 0 } = {}) {
  L.floor = () => 0; L.begin(0, 0.31, 0, 0, 0, 0, 1, flags, 0, TAUT - 0.05, SLOT[2]);
  const dt = 1 / fps, out = { sway: 0, yaw: 0, n: 0, most: 0, pull: 0 };
  for (let t = 0; t < 26; t += dt) {
    const up = 1.2 * soft(t / 6) - 1.25 * soft((t - 18) / 6), x = 4 * soft((t - 6.5) / 7), yaw = 0.9 * soft((t - 6.5) / 7);
    if (helpers) for (let k = 0; k < 2; k++) { // one at the front, one at the rear, each on the side away from the truck
      const h = L.help[k]; if (!h.on) L.hold(k, true, k ? -0.3 : 0.3, 0.1, k ? -1.75 : 1.3); const s = Math.sin(yaw), c = Math.cos(yaw), ax = k ? -0.3 : 0.3, az = (k ? -1.75 : 1.3) + 0.3;
      h.tx = x + c * ax + s * az; h.tz = SLOT[2] - s * ax + c * az + 0.16; h.ty = up + 0.41; h.hx = h.tx - 2.4 * Math.cos(k ? 0.6 : -0.6); h.hz = h.tz + (k ? -1.5 : 1.5); h.hy = 1.05; out.pull = Math.max(out.pull, h.f);
    }
    if (gust && t > 7 && t < 7.4) L.v[2] += gust * dt;
    L.step(dt, x, TAUT - 0.05 + up, SLOT[2]); out.most = Math.max(out.most, L.most);
    if (t > 8 && t < 18) { const o = L.world(...COM, [0, 0, 0]); out.sway += (o[0] - x) ** 2 + (o[2] - SLOT[2]) ** 2; out.yaw += (L.yaw - yaw) ** 2; out.n++; }
    each?.(t, L, x, up);
  }
  out.sway = Math.sqrt(out.sway / out.n); out.yaw = Math.sqrt(out.yaw / out.n); return out;
}

describe("a car on one strap", () => {
  it("lies still while the strap is slack", () => {
    const L = new LiftedLoad(); L.floor = () => 0; L.begin(0, 0.31, 0, 0, 0, 0, 1, 0, 0, TAUT - 0.4, SLOT[2]);
    for (let i = 0; i < 300; i++) L.step(1 / 60, 0, TAUT - 0.4, SLOT[2]);
    expect(Math.hypot(L.p[0], L.p[1] - 0.31, L.p[2])).toBeLessThan(0.004); expect(L.tension).toBe(0); expect(L.weightOnWheels).toBeGreaterThan(0.99);
  });
  it("comes up at the tail first, hangs with its weight right under the hook, and the strap carries what it weighs", () => {
    const L = new LiftedLoad(); let tailFirst = null, hang = 0;
    lift(L, { each: (t) => { if (tailFirst === null && L.load[2] + L.load[3] < 1 && L.tension > 0) tailFirst = L.load[0] + L.load[1] > 200; if (t > 6 && t < 6.02) hang = L.tension; } });
    expect(tailFirst).toBe(true); expect(hang).toBeGreaterThan(MASS * G / 2 * 0.93); expect(hang).toBeLessThan(MASS * G / 2 * 1.08);
  });
  it("hangs nose down by as much as its centre of mass lies ahead of the hoop, tail down without its rear wing and front wheels gone the other way", () => {
    const dip = (flags) => { const L = new LiftedLoad(); L.floor = () => -5; L.begin(0, 0.31, 0, 0, 0, 0, 1, flags, 0, TAUT, SLOT[2]); for (let i = 0; i < 2400; i++) { L.step(1 / 60, 0, TAUT, SLOT[2]); if (i % 60 === 0) for (let k = 0; k < 3; k++) { L.v[k] *= 0.8; L.w[k] *= 0.8; } } return L.dip; };
    const d = dip(0); expect(d).toBeGreaterThan(0.12); expect(d).toBeLessThan(0.34);
    expect(dip(1 << 2 | 1 << 10 | 1 << 11)).toBeLessThan(d - 0.05); expect(dip(1 << 3 | 1 << 12 | 1 << 13)).toBeGreaterThan(d + 0.05);
  });
  it("two people on ropes keep it far steadier than nobody does, with no more force than people have", () => {
    const free = lift(new LiftedLoad(), { gust: 0.9 }), held = lift(new LiftedLoad(), { helpers: true, gust: 0.9 });
    expect(free.yaw).toBeGreaterThan(0.3); expect(held.yaw).toBeLessThan(free.yaw * 0.5); expect(held.sway).toBeLessThan(free.sway * 0.8);
    expect(held.pull).toBeLessThanOrEqual(PULL + 1); expect(held.pull).toBeGreaterThan(40);
  });
  it("is set down on four wheels, never through the floor, and the strap goes slack", () => {
    const L = new LiftedLoad(); let low = 9; lift(L, { helpers: true, each: () => { low = Math.min(low, L.clear); } });
    expect(low).toBeGreaterThan(-0.11); expect(L.weightOnWheels).toBeGreaterThan(0.97); expect(L.tension).toBe(0); expect(L.speed).toBeLessThan(0.02);
    expect(Math.abs(L.p[1] - 0.31)).toBeLessThan(0.02); expect(Math.min(...L.load)).toBeGreaterThan(700);
  });
  it("does the same at 24, 60 and 144 pictures a second", () => {
    const at = [24, 60, 144].map((fps) => { const L = new LiftedLoad(), P = []; lift(L, { fps, helpers: true, each: (t) => { if (P.length < Math.floor(t)) P.push([...L.p]); } }); return P; });
    for (const o of [at[0], at[2]]) for (let i = 1; i < 24; i++) expect(Math.hypot(...o[i].map((v, k) => v - at[1][i][k]))).toBeLessThan(0.09);
  });
  it("stays finite when the tip jumps, and gives nothing to collect", () => {
    const L = new LiftedLoad(); lift(L, { each: (t) => { if (Math.abs(t - 10) < 0.01) L.step(0.02, 90, 5, -40); } });
    for (const v of [...L.p, ...L.q, ...L.hook]) expect(Number.isFinite(v)).toBe(true);
  });
  it("hangs level on three straps when the hoop is broken: rear wheel, front suspension, halo", () => {
    const L = new LiftedLoad(), H = 1.66, y = H + 0.36; L.floor = () => -5; L.begin(0, 0.31, 0, 0, 0, 0, 1, 1 << 8, 0, y, -0.30); L.sling([0.35, 0.30, -1.12, -0.52, 0.20, 1.02, 0.28, 0.73, -0.12], H); let most = 0;
    for (let i = 0; i < 1800; i++) { L.step(1 / 60, 0, y, -0.30); if (i > 1200) most = Math.max(most, L.tension); }
    expect(Math.abs(L.dip)).toBeLessThan(0.12); expect(most).toBeGreaterThan(2500); expect(most).toBeLessThan(6500); expect(Math.abs(L.p[1] - 0.05)).toBeLessThan(0.6);
  });
});
