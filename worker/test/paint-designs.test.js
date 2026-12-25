import { afterEach, describe, expect, it, vi } from "vitest";
import { DRAWINGS, PAINT_COLOURS, PAINT_DESIGNS, PAINT_FINISHES, cleanPaint, mix, paintTeam, randomPaint } from "../public/js/paint-designs.js";
import { TEAM_LIVERIES, getTeamLiveryTextures, resolveTeamLivery } from "../public/js/liveries.js";

const team = TEAM_LIVERIES[3], luma = (hex) => 0.299 * ((hex >> 16) & 255) + 0.587 * ((hex >> 8) & 255) + 0.114 * (hex & 255);

describe("the player's own paint", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("offers many different things, each with a name and id of its own", () => {
    expect(PAINT_DESIGNS.length).toBeGreaterThanOrEqual(24);
    for (const list of [PAINT_DESIGNS, PAINT_COLOURS, PAINT_FINISHES]) {
      expect(new Set(list.map((x) => x.id)).size).toBe(list.length);
      expect(new Set(list.map((x) => x.name)).size).toBe(list.length);
      expect(list.some((x) => x.id === "team")).toBe(false); // stands for the team's own
    }
    const teams = TEAM_LIVERIES.map((t) => t.id);
    for (const { id } of PAINT_DESIGNS) expect(teams.includes(id) || typeof DRAWINGS[id] === "function", id).toBe(true);
    expect(Object.keys(DRAWINGS).every((id) => PAINT_DESIGNS.some((d) => d.id === id))).toBe(true);
  });

  it("has a light and a dark colour in every set, so that lettering can be read", () => {
    for (const c of PAINT_COLOURS) {
      const l = [c.primaryHex, c.secondaryHex, c.accentHex, c.highlightHex].map(luma);
      expect(Math.max(...l) - Math.min(...l), c.id).toBeGreaterThan(130);
    }
  });

  it("leaves the team alone when nothing is chosen, and forgets what it does not know", () => {
    expect(paintTeam(team, null)).toBe(team);
    expect(paintTeam(team, { design: "gone", colours: 7, finish: {} })).toBe(team);
    expect(cleanPaint({ design: "flames", colours: "nothing" })).toEqual({ design: "flames", colours: "team", finish: "team" });
  });

  it("changes the paint but not the team", () => {
    const own = paintTeam(team, { design: "flames", colours: "papaya", finish: "matte" });
    for (const k of ["id", "name", "number", "driver", "titleSponsor", "partners"]) expect(own[k]).toEqual(team[k]);
    expect(own.primaryHex).not.toBe(team.primaryHex);
    expect(resolveTeamLivery(own)).toBe(own);
    expect(resolveTeamLivery(own.id)).toBe(team); // rivals and results keep the team's paint
    expect(Object.isFrozen(own)).toBe(true);
    const only = paintTeam(team, { finish: "matte" });
    expect([only.design, only.primaryHex, only.wings]).toEqual([team.id, team.primaryHex, undefined]);
  });

  it("surprises with something new each time", () => {
    let last = null;
    for (let i = 0; i < 200; i++) {
      const next = randomPaint(last);
      expect(cleanPaint(next)).toEqual(next);
      if (last) for (const k of ["design", "colours", "finish"]) expect(next[k]).not.toBe(last[k]);
      last = next;
    }
  });

  it("draws every design from both sides without a broken point", () => {
    const c = { pri: "#c4260e", sec: "#1b1113", acc: "#ffa41b", hi: "#fff1d6" }, t = { coat: [0.1, 0.2, 1] };
    for (const [id, draw] of Object.entries(DRAWINGS)) for (const side of [true, false]) {
      let marks = 0;
      const good = (pts, colour) => { marks++; expect(colour, id).toMatch(/^#[0-9a-f]{6}$/); for (const p of pts) for (const v of p) if (!Number.isFinite(v)) throw new Error(`${id}: ${p}`); };
      draw({ fill: good, line: (pts, w, colour) => { expect(w).toBeGreaterThan(0); good(pts, colour); }, discs: good, disc: (u, v, r, colour) => good([[u, v, r]], colour) }, side, c, t);
      expect(marks, `${id} ${side ? "side" : "top"}`).toBeGreaterThan(0);
    }
    expect(mix("#000000", "#ffffff", 0.5)).toBe("#808080");
  });

  it("prints readable marks on any ground and keeps only the paint on the car", () => {
    const made = [];
    const context = () => new Proxy({ getTransform: () => ({ a: 1, d: 1, e: 0, f: 0 }), getImageData: (x) => ({ data: Array(4).fill([8, 128, 250][Math.abs(x) % 3]) }), createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }), measureText: () => ({ width: 20 }) }, { get: (o, k) => (k in o ? o[k] : () => {}), set: () => true });
    vi.stubGlobal("document", { createElement: () => { const x = { width: 1, height: 1, getContext: context }; made.push(x); return x; } });
    const a = paintTeam(team, { design: "camouflage", colours: "polar" }), first = getTeamLiveryTextures(a), gone = vi.spyOn(first.sideMap, "dispose");
    expect(getTeamLiveryTextures(a)).toBe(first);
    const inks = Object.values(a.inks.side1);
    expect(inks.length).toBeGreaterThan(5);
    expect(inks.some((i) => i.ground)).toBe(true); // dark, middle and light below: a plate under the mark
    getTeamLiveryTextures(paintTeam(team, { design: "fade", colours: "ice" }));
    expect(gone).toHaveBeenCalled();
  });
});
