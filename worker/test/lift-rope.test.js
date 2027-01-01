import { describe, expect, it } from "vitest";
import { Rope } from "../public/js/lift-rope.js";

const run = (r, sec, each) => { for (let t = 0; t < sec; t += 1 / 60) { each?.(t); r.step(1 / 60); } return r; };
describe("a strap and a rope", () => {
  it("hangs in a bow between two hands and keeps its length", () => {
    const r = new Rope(13, 0.35).lay(0, 1.5, 0, 0.8, 1.5, 0, 1.6); run(r, 4);
    const mid = r.p[6 * 3 + 1]; expect(mid).toBeLessThan(1.5 - 0.5); expect(mid).toBeGreaterThan(1.5 - 0.8); expect(r.stretch).toBeGreaterThan(0.95); expect(r.stretch).toBeLessThan(1.03);
    expect(Math.abs(r.p[6 * 3] - 0.4)).toBeLessThan(0.05);
  });
  it("becomes straight when it is pulled", () => {
    const r = new Rope(13, 0.35).lay(0, 1.5, 0, 0.8, 1.5, 0, 1.6); run(r, 3, (t) => r.pin(1, true, 0.8 + Math.min(1, t) * 0.795, 1.5, 0));
    let off = 0; for (let i = 0; i < 13; i++) off = Math.max(off, Math.abs(r.p[i * 3 + 1] - 1.5)); expect(off).toBeLessThan(0.09); expect(r.stretch).toBeLessThan(1.03);
  });
  it("falls to the ground when it is let go and lies there", () => {
    const r = new Rope(16, 0.08).lay(0, 1.2, 0, 1.5, 1.2, 0, 3); r.pin(1, false);
    run(r, 5, () => { for (let k = 0; k < 16; k++) r.under(k, 0, 1, 0, 0.01); });
    let low = 9, fast = 0; for (let i = 0; i < 16; i++) { low = Math.min(low, r.p[i * 3 + 1]); fast = Math.max(fast, Math.hypot(r.p[i * 3] - r.o[i * 3], r.p[i * 3 + 1] - r.o[i * 3 + 1])); }
    expect(low).toBeGreaterThan(0.005); expect(r.p[15 * 3 + 1]).toBeLessThan(0.05); expect(fast * 240).toBeLessThan(0.1);
  });
  it("is the same at every picture rate", () => {
    const at = [30, 60, 144].map((fps) => { const r = new Rope(12, 0.2).lay(0, 2, 0, 0.3, 2, 0, 1.4); for (let i = 1; i <= 2 * fps; i++) { r.pin(1, true, 0.3 + 0.5 * Math.sin(i / fps * 3), 2, 0); r.step(1 / fps); } return [...r.p]; });
    for (const o of [at[0], at[2]]) expect(Math.max(...o.map((v, i) => Math.abs(v - at[1][i])))).toBeLessThan(0.05);
  });
});
