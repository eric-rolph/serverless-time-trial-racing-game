import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { crashKind, loadModules, makeRig, measure } from "../../tools/crew_clip.mjs";

// The whole lift with everybody in it: strap, guide ropes, signals, levers, deck (rescue-rig.js, crane-crew.js, _stepLift of rescue.js).
const root = fileURLToPath(new URL("../../", import.meta.url));
async function lift(name, n, each, more = {}, before = null) {
  const m = await loadModules(root), track = m.parseTrack(Uint8Array.from(readFileSync(new URL(`../../assets/tracks/${name}/track.bin`, import.meta.url))).buffer);
  const rig = makeRig(m, { track, layout: m.buildWorldLayout(track), seed: 5 }); before?.(rig.rd);
  const result = measure(rig, n, { kind: { ...crashKind(n), pose: "on wheels", level: 2, fire: false, worldFire: false, two: false, player: true, ...more }, each: (t, dt) => { const sc = rig.rd.scenes[0]; if (sc.on) each(rig.rd, sc, t, dt); } });
  return { rd: rig.rd, result };
}
const far = (p, k, q) => Math.hypot(p[k] - q[0], p[k + 1] - q[1], p[k + 2] - q[2]);

describe("the lift", () => {
  for (const [name, n] of [["gp", 7], ["club", 12]]) it(`goes from the locker to the locker on ${name}`, async () => {
    const order = [], signals = new Set(), hook = [0, 0, 0]; let eye = 0, slip = 0, steps = 0, jump = 0, last = null, pull = 0, low = 9, taut = 0, hands = 0, lever = 0, before = 0, moved = 0, wedge = false, tight = 0, stretch = 0, off = 0, boom = 0, alone = 0; const was = new Float64Array(5);
    const { rd, result } = await lift(name, n, (rd, sc, t, dt) => {
      const G = sc.rig, v = sc.vehicles[4]; if (order.at(-1) !== `${sc.lift}`) order.push(`${sc.lift}`); if (!v || !sc.lift) return;
      if (sc.signal) signals.add(sc.signal);
      if (sc.lift === 4 && !steps++) { // what hangs on the hook now
        G.hook(v, hook); eye = Math.max(far(G.a.p, 0, hook), far(G.b.p, G.b.p.length - 3, hook)); expect(G.state).toBe(3); expect(G.guides.some((g) => g.state === 2)).toBe(true);
        for (const c of rd.crew) if (c.phase > 1) expect(rd.space.beyond(0, c.px, c.pz)).toBeGreaterThan(c.act === "STEADIES" ? 0.3 : 0.75); // only whoever has his hands on a tyre stands closer
      }
      if (sc.loaded === 1) {
        for (const c of rd.crew) if (c.phase > 1) low = Math.min(low, rd.space.beyond(0, c.px, c.pz) + (c.task === 19 ? 0.2 : 0)); // nobody under it; the two with their hands on its tyres may be 30 cm from it
        for (const h of G.load.help) if (h.on) { pull = Math.max(pull, h.f); hands++; }
        const p = G.load.p; if (last) jump = Math.max(jump, Math.hypot(p[0] - last[0], p[1] - last[1], p[2] - last[2]) / dt); last = [p[0], p[1], p[2]]; taut = Math.max(taut, G.load.tension); stretch = Math.max(stretch, G.a.stretch, G.b.stretch);
      }
      // a lever leaves its place before the boom does
      const C = v.crane; if (sc.lift === 6 && sc.liftT > 0.02 && !before) { if (Math.abs(G.levers[0]) > 0.02) lever ||= t; if (Math.abs(C.yaw - was[0]) / dt > 0.02) before = t; } was[0] = C.yaw; moved = Math.max(moved, Math.abs(G.levers[1]));
      const o = sc.jobs[11]; if (sc.lift > 1 && sc.lift < 8 && Math.abs(C.main - was[1]) / dt > 0.01) { boom++; if (!(o?.there && o.task === 11 && o.act === "LEVERS")) alone++; } was[1] = C.main;
      wedge ||= sc.deckWedges; tight = Math.max(tight, sc.lash.filter((l) => l.s === 2).length); if (G.off > 1.6 && G.state === 4) off = Math.max(off, G.b.length);
    });
    expect(order).toEqual(["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"]);
    expect(eye).toBeLessThan(0.06); expect(low).toBeGreaterThan(0.5); expect(hands).toBeGreaterThan(100); expect(pull).toBeGreaterThan(40); expect(pull).toBeLessThanOrEqual(251);
    expect(jump).toBeLessThan(2.6); expect(taut).toBeGreaterThan(3000); expect(taut).toBeLessThan(11000); expect(stretch).toBeLessThan(1.05); // 6.8 kN on two halves
    for (const s of ["lower", "stop", "raise", "sideways", "end"]) expect(signals).toContain(s);
    expect(lever).toBeGreaterThan(0); expect(lever).toBeLessThanOrEqual(before); expect(moved).toBeGreaterThan(0.3);
    expect(boom).toBeGreaterThan(200); expect(alone).toBe(0); // the boom never moves without somebody at the levers
    expect(wedge).toBe(true); expect(tight).toBeGreaterThan(1); expect(rd.scenes[0].rig.t).toBe(0); void slip; void off;
    expect(result.hung).toBe(false); expect(result.faults.filter((f) => f.group !== "driver alone" && f.deep > 0.055).map((f) => `${f.from.toFixed(1)} ${f.what} ${f.who} ${f.deep.toFixed(3)}`)).toEqual([]); // the grid of the truck is 3 cm wide
    rd.dispose();
  }, 120000);

  it("swings more, and turns less surely, when nobody has a rope", async () => {
    const run = async (free) => { let s = 0, n = 0; const { rd } = await lift("gp", 7, (rd, sc) => { if (sc.lift && free) sc.slotFail[2] = sc.slotFail[3] = 9; if (sc.lift === 6 && sc.loaded === 1) { const L = sc.rig.load, C = sc.vehicles[4].crane, d = C.hookYaw - L.yaw; s += Math.hypot(L.p[0] - C.tipX, L.p[2] - C.tipZ) * 0 + Math.abs(Math.atan2(Math.sin(d), Math.cos(d))) + Math.hypot(L.hook[0] - L.tip[0], L.hook[2] - L.tip[2]); n++; } }); rd.dispose(); return s / n; };
    const held = await run(false), alone = await run(true); expect(alone).toBeGreaterThan(held * 1.3);
  }, 120000);

  it("lifts nothing when nobody comes to hang it on the hook, and does not wait for ever", async () => {
    let up = false; const { rd, result } = await lift("gp", 7, (rd, sc) => { if (!rd.crane.nobody) { rd.crane.nobody = true; const fill = rd.crane._fill.bind(rd.crane); rd.crane._fill = (q) => { fill(q); q.slots[0] = q.slots[1] = -1; }; } up ||= sc.loaded > 0; });
    expect(up).toBe(false); expect(result.hung).toBe(false); rd.dispose();
  }, 120000);

  it("goes on with one alone at the hoop", async () => {
    let up = false, single = false; const { rd, result } = await lift("gp", 7, (rd, sc) => { if (sc.lift) sc.slotFail[1] = 9; single ||= sc.rig.single; up ||= sc.loaded === 2; });
    expect(single).toBe(true); expect(up).toBe(true); expect(result.hung).toBe(false); rd.dispose();
  }, 120000);
});
