import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { crashKind, loadModules, makeRig, measure } from "../../tools/crew_clip.mjs";

// What does not go by the book: the lift has to end well all the same, or not begin.
const root = fileURLToPath(new URL("../../", import.meta.url));
async function scene(name, n, more, each, before = null) {
  const m = await loadModules(root), track = m.parseTrack(Uint8Array.from(readFileSync(new URL(`../../assets/tracks/${name}/track.bin`, import.meta.url))).buffer);
  const rig = makeRig(m, { track, layout: m.buildWorldLayout(track), seed: 5 }); before?.(rig.rd, rig);
  const kind = { ...crashKind(n), pose: "on wheels", level: 2, fire: false, worldFire: false, two: false, player: true, ...more };
  const result = measure(rig, n, { kind, each: (t, dt) => each(rig.rd, t, dt) }); return { rd: rig.rd, result };
}
const ends = ({ rd, result }) => { expect(result.hung).toBe(false); expect(rd.gear.mesh.visible).toBe(false); for (const sc of rd.scenes) { expect(sc.on).toBe(false); expect(sc.rig.state).toBe(0); } expect(rd.crew.every((c) => c.phase === 0)).toBe(true); };

describe("a lift that does not go by the book", () => {
  it("takes a rival's car in the same way", async () => {
    let up = false, worst = 0; const hook = [0, 0, 0];
    const r = await scene("gp", 7, { player: false }, (rd) => { const sc = rd.scenes[0]; if (sc.loaded !== 1) return; up = true; const G = sc.rig; G.hook(sc.vehicles[4], hook); worst = Math.max(worst, Math.hypot(G.a.p[0] - hook[0], G.a.p[1] - hook[1], G.a.p[2] - hook[2]), Math.abs(rd.wreckPose[0].pos.y - (G.load.p[1] - 0.30))); });
    expect(up).toBe(true); expect(worst).toBeLessThan(0.06); ends(r); r.rd.dispose();
  }, 120000);

  it("two accidents at once: two trucks, two straps, nothing left over", async () => {
    const seen = new Set(); const r = await scene("gp", 7, { two: true }, (rd) => { for (const sc of rd.scenes) if (sc.on && sc.loaded === 2) seen.add(sc.index); });
    expect(seen.size).toBeGreaterThan(0); ends(r); r.rd.dispose();
  }, 180000);

  it("while the race goes on nobody works the levers with his back to the cars", async () => {
    let looked = 0; const r = await scene("gp", 7, {}, (rd) => {
      const sc = rd.scenes[0], v = sc.on ? sc.vehicles[4] : null; if (!v || v.state !== 2 || !sc.ctlOk || !sc.lift) return; looked++;
      const P = rd.plan; P.locate(v.x, v.z); const truck = Math.abs(P.lat); P.locate(sc.ctlX, sc.ctlZ); expect(sc.leverAt && Math.abs(P.lat) < truck - 0.5).toBeFalsy();
    }, (rd) => { const read = rd._read.bind(rd); rd._read = (c) => { c.isRace = true; read(c); }; });
    expect(looked).toBeGreaterThan(50); ends(r); r.rd.dispose();
  }, 120000);

  it("no place for the crane truck: the car stays, everybody goes home", async () => {
    let up = false; const r = await scene("gp", 7, {}, (rd) => { const sc = rd.scenes[0]; up ||= sc.loaded > 0; if (sc.on) { sc.sent[4] = 2; sc.canLift = false; } });
    expect(up).toBe(false); ends(r); r.rd.dispose();
  }, 120000);

  it("a hoop that has broken: round the wheel, the suspension and the halo, as at Silverstone", async () => {
    let three = false, up = 0, tilt = 0; const r = await scene("gp", 7, {}, (rd) => {
      const sc = rd.scenes[0]; if (!sc.on || !sc.vehicles[4]) return; if (sc.lift < 2) { sc.righted = true; sc.severity = 1; }
      three ||= sc.rig.three; if (sc.loaded === 1 && sc.lift > 4 && sc.lift < 7) { up++; tilt = Math.max(tilt, Math.abs(sc.rig.load.dip)); expect(sc.rig.load.legs).toBe(3); }
    }, (rd) => { const read = rd._read.bind(rd); rd._read = (c) => { c.partFlags = 1 << 8; read(c); }; });
    expect(three).toBe(true); expect(up).toBeGreaterThan(100); expect(tilt).toBeLessThan(0.35); ends(r); r.rd.dispose();
  }, 120000);

  it("nobody packs up while the car hangs on the crane, however late it has become", async () => {
    let late = false, left = 0; const r = await scene("gp", 7, {}, (rd) => { const sc = rd.scenes[0]; if (!sc.on) return; if (sc.lift === 3 && !late) { late = true; sc.t = 236; } if (sc.lift > 2 && sc.lift < 8 && sc.pack) left++; });
    expect(late).toBe(true); expect(left).toBe(0); ends(r); r.rd.dispose();
  }, 120000);

  it("the one who takes the strap off is called away: the truck still gets home", async () => {
    let gone = false; const r = await scene("gp", 7, {}, (rd) => { const sc = rd.scenes[0]; if (sc.on && sc.rig.off > 0.3 && !gone) { gone = true; sc.pack = true; } });
    expect(gone).toBe(true); ends(r); r.rd.dispose();
  }, 120000);

  it("a car that stands crooked is lifted as well: there is a place at the hoop on it", async () => {
    for (const [name, n, pose] of [["gp", 30, "nose up"], ["week-902651", 54, "nose up"], ["club", 41, "upside down"]]) { let up = false; const r = await scene(name, n, { ...crashKind(n), pose, two: false }, (rd) => { up ||= rd.scenes[0].loaded === 2; }); expect(up, `${name} ${n}`).toBe(true); ends(r); r.rd.dispose(); }
  }, 180000);

  it("the picture stands still for a while in the middle of it: nothing flies off", async () => {
    let was = null, jump = 0, held = false; const r = await scene("gp", 7, {}, (rd, t, dt) => {
      const sc = rd.scenes[0]; if (sc.loaded !== 1) return; const p = sc.rig.load.p;
      if (sc.lift === 6 && !held) { held = true; const L = sc.rig.load; for (let k = 0; k < 40; k++) L.step(0, L.tip[0], L.tip[1], L.tip[2]); L.step(5, L.tip[0], L.tip[1], L.tip[2]); }
      if (was) jump = Math.max(jump, Math.hypot(p[0] - was[0], p[1] - was[1], p[2] - was[2])); was = [p[0], p[1], p[2]]; void dt; void t;
    });
    expect(held).toBe(true); expect(jump).toBeLessThan(0.35); ends(r); r.rd.dispose();
  }, 120000);
});
