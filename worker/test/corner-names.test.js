import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { boardNames, nameTurns, turnTitle, turnNote } from "../public/js/corner-names.js";
import { circuitSigns } from "../public/js/trackside-signs.js";
import { circuitGuide, fnv1a64, parseTrack } from "../public/js/track.js";
import { buildWorldLayout } from "../public/js/world-colliders.js";

const load = () => parseTrack(Uint8Array.from(readFileSync(new URL("../../assets/tracks/rot-916937/track.bin", import.meta.url))).buffer);

describe("names of corners", () => {
  it("puts each name on the turn at that corner, and only there", () => {
    const track = load(), sharp = track.ext.corners.filter((c) => c.type !== "bend" && c.deg > 60).slice(0, 4);
    sharp.forEach((c, k) => { c.name = "Corner " + "ABCD"[k]; });
    const { turns } = circuitGuide(track), named = turns.filter((t) => t.name);
    expect(sharp).toHaveLength(4);
    expect(named.map((t) => t.name).sort()).toEqual(["Corner A", "Corner B", "Corner C", "Corner D"]);
    for (const turn of named) {
      const c = sharp.find((x) => x.name === turn.name), d = Math.abs(turn.peakIdx - c.apex);
      expect(Math.min(d, track.S - d)).toBeLessThan(16);
      expect(turn.direction).toBe(-c.dir);
    }
  });

  it("leaves the turns of circuits without names alone", () => {
    const { turns } = circuitGuide(load());
    expect(turns.some((t) => "name" in t)).toBe(false);
    expect(nameTurns({ S: 100 }, [{ peakIdx: 5, direction: 1 }])).toEqual([{ peakIdx: 5, direction: 1 }]);
    expect(nameTurns({ S: 100, ext: { corners: [{ name: 7, apex: 5, i0: 0, i1: 9, dir: -1 }] } }, [{ peakIdx: 5, direction: 1 }])[0].name).toBeUndefined();
  });

  it("gives the boards of the world layout the same names as the guide", () => {
    const track = load(), corners = track.ext.corners.filter((c) => c.type !== "bend" && c.deg > 60).slice(0, 4);
    corners.forEach((c, k) => { c.name = "Corner " + "ABCD"[k]; });
    const layout = buildWorldLayout(track, fnv1a64(new Uint8Array(4))), nameOf = boardNames(track, layout.guide.turns);
    const boards = layout.signPlacements.filter((p) => nameOf(p.label)).map((p) => [p.label, nameOf(p.label)]);
    const wanted = circuitGuide(track).turns.flatMap((t, i) => (t.name ? [["T" + (i + 1), t.name]] : []));
    expect(boards).toHaveLength(4);
    expect(boards).toEqual(wanted);
    expect(nameOf("150")).toBeUndefined();
  });

  it("finds the corner across the timing line", () => {
    const turns = [{ peakIdx: 990, direction: 1 }, { peakIdx: 500, direction: 1 }];
    nameTurns({ S: 1000, ext: { corners: [{ name: "Mill Corner", apex: 4, i0: 985, i1: 20, dir: -1 }] } }, turns);
    expect(turnTitle(turns, 0)).toBe("Turn 1 Mill Corner");
    expect(turnTitle(turns, 1)).toBe("Turn 2");
  });
});

describe("names of esses", () => {
  it("move on to the next bend when the first is too open to count", () => {
    const corners = [{ name: "Mill Esses", type: "ess", apex: 100, i0: 90, i1: 110, dir: 1 }, { name: "Far Bend", type: "single", apex: 300, i0: 290, i1: 310, dir: 1 }];
    const turns = nameTurns({ S: 1000, ext: { corners } }, [{ peakIdx: 160, direction: 1 }, { peakIdx: 360, direction: 1 }]);
    expect(turns.map((t) => t.name)).toEqual(["Mill Esses", undefined]);
  });
});

describe("the board of a named corner", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("gives a linked sequence one local note at the correct apex", () => {
    const feature = { kind: "descending_rhythm", i0: 50, apex: 60, i1: 140, dir: -1 };
    const features = [feature, { ...feature, kind: "constructor" }, { ...feature, apex: 201 }];
    const turns = nameTurns({ S: 200, ext: { features } }, [
      { peakIdx: 60, direction: -1 }, { peakIdx: 64, direction: 1 }, { peakIdx: 126, direction: 1 }
    ]);
    expect(turns.map(turnNote)).toEqual(["Orange shows braking.",
      "Downhill esses. Keep the first exit tidy.", "Orange shows braking."]);
  });

  it("shows the number and the name", () => {
    const written = [];
    vi.stubGlobal("document", { createElement: () => ({ width: 0, height: 0, getContext: () => new Proxy({ createLinearGradient: () => ({ addColorStop() {} }), fillText: (text) => written.push(text) }, { get: (t, p) => (p in t ? t[p] : () => {}), set: () => true }) }) });
    const board = (label, name) => ({ label, name, meters: 0, sector: false, direction: 1, normal: new THREE.Vector3(0, 0, 1), xf: new THREE.Matrix4() });
    circuitSigns([board("T3", "Mill Corner"), board("T4")]);
    expect(written).toEqual(["Mill Corner", "T3", "T4"]);
  });
});
