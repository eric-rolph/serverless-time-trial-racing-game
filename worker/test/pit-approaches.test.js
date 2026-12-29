import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  buildWorldColliders, buildWorldLayout, packWorldColliders, parseTrackBytes, previewPitSide,
} from "../public/js/world-colliders.js";
import { compareSites, inspectSite } from "../../tools/pit-approaches.mjs";

const load = name => readFileSync(new URL("../../assets/tracks/" + name + "/track.bin", import.meta.url));
const digest = cs => createHash("sha256").update(packWorldColliders(cs)).digest("hex");

describe("offline pit siting", () => {
  // Capture the packed world BEFORE comparing sites. An unranked preview
  // must never change a guide, replay or referee using the same TRK1 bytes.
  it.each([
    ["gp", "c54cc5f11f2c38026462f4d0326294b9150b4f27f06fc71d4d8f4285bed97758"],
    ["club", "1bea77d9f7ab7bdb343fcf6941799fe466832be895f74b5a564bd891cc930be2"],
    ["rot-916938", "62dc502ec1c63d59976e89150416f0fc427aa584b214e2cd400db1a6d36bc7e5"],
  ])("compares both sides on %s and preserves the official layout", (name, sha) => {
    const track = load(name), official = buildWorldLayout(track);
    expect(official.pitLane.sideOut).toBe(-1);
    expect(digest(official.worldColliders)).toBe(sha);
    const left = previewPitSide(track, 1), right = previewPitSide(track, -1);
    expect(left.pitLane.sideOut).toBe(1);
    expect(left.standDefs.find(s => s.isMain).out).toBe(-1);
    expect(left.pitLane.entry.name).toBe(official.pitLane.entry.name);
    expect(left.pitLane.exit.name).toBe(official.pitLane.exit.name);
    expect(digest(left.worldColliders)).not.toBe(sha);
    expect(right.pitLane).toEqual(official.pitLane);
    expect(digest(right.worldColliders)).toBe(sha);
    expect(digest(buildWorldColliders(track))).toBe(sha);
  });
  it("requires an explicit side", () => {
    const track = load("gp");
    for (const side of [0, 2, NaN, "-1", undefined]) expect(() => previewPitSide(track, side)).toThrow(/side/);
  });

  it("flags a fallback when a barrier precludes the requested stand site", () => {
    const track = parseTrackBytes(load("gp"));
    const site = previewPitSide(track, 1).standDefs.find(s => s.isMain);
    track.props.push({ pos: site.base, half: [1, 1, 1], yaw: 0, type: 0 });
    const world = previewPitSide(track, 1);
    expect(world.pitLane.sideOut).toBe(-1);
    expect(inspectSite(track, world, 1).flags).toContain("side fallback");
  });
});

describe("screening both approaches", () => {
  it.each([["club", "left", "right"], ["rot-916937", "right", "left"]])(
    "distinguishes the groove near opposite exit bends on %s", (name, near, far) => {
      const result = compareSites(load(name));
      for (const side of [near, far]) {
        expect(result[side].side).toBe(side);
        expect(result[side].flags).toEqual([]);
        for (const key of ["entry", "exit"]) {
          expect(result[side][key].actual).toBe(result[side][key].requested);
          expect(result[side][key].clearanceM).toBeGreaterThan(1);
        }
      }
      expect(result[near].review).toContain("exit near guide line");
      expect(result[far].review).not.toContain("exit near guide line");
      expect(result[far].exit.guideToEdgeM - result[near].exit.guideToEdgeM).toBeGreaterThan(3);
      // A generous distance to the painted guide need not mean that a
      // through car would take that same line.
      expect(result[near].exit.dryToEdgeM - result[far].exit.dryToEdgeM).toBeGreaterThan(3);
      if (name === "club") {
        expect(result[far].review).toContain("exit near dry line");
        expect(result[far].exit.wetToEdgeM).toBeGreaterThan(result[far].exit.dryToEdgeM);
      }
    });

  it("retains incomplete and severe legacy sites for review", () => {
    expect(compareSites(load("dev")).left.flags).toContain("no lane");
    const { left, right } = compareSites(load("dev3"));
    for (const r of [left, right]) {
      expect(r.entry.actual).toBe("bend");
      expect(r.flags).toContain("entry turn");
      expect(r.flags).toContain("exit grade");
      expect(r.exit.gradePct).toBeGreaterThan(100);
    }
    expect(left.flags).toContain("entry obstruction");
    expect(right.flags).not.toContain("entry obstruction");
  });

  it("finds a post between sampled waypoints and rejects invalid geometry", () => {
    const track = parseTrackBytes(load("club")), world = previewPitSide(track, 1);
    const { waypoints: path, entryPts } = world.pitLane;
    const i = entryPts.length + 3;
    const post = path[i].map((x, j) => (x + path[i + 1][j]) / 2);
    expect(path.every(p => Math.hypot(p[0] - post[0], p[2] - post[2]) > 2)).toBe(true);
    expect(inspectSite(track, world, 1).flags).toEqual([]);
    track.props.push({ pos: post, yaw: .7, half: [.1, 1, .1] });
    expect(inspectSite(track, world, 1).flags).toContain("apron obstruction");
    path[3][1] = NaN;
    path[i + 1] = path[i];
    const { flags } = inspectSite(track, world, 1);
    expect(flags).toContain("entry incomplete");
    expect(flags).toContain("apron folded");
  });
});
