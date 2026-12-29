import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  buildWorldColliders, buildWorldLayout, packWorldColliders, parseTrackBytes, previewPitSide,
} from "../public/js/world-colliders.js";
import { compareProfiles, compareSites, inspectSite } from "../../tools/pit-approaches.mjs";

const load = name => readFileSync(new URL("../../assets/tracks/" + name + "/track.bin", import.meta.url));
const digest = cs => createHash("sha256").update(packWorldColliders(cs)).digest("hex");

describe("offline pit siting", () => {
  // Capture the packed world BEFORE comparing sites. An unranked preview
  // must never change a guide, replay or referee using the same TRK1 bytes.
  it.each([
    ["gp", "125614cc011c7000420b4a29fa78a896555f80800126e31abe3d5fc5267633ef"],
    ["club", "86f55c9323cf2ab24353ac0c94a0a29af7420b6d5ed235833ac3a0f15ab07052"],
    ["rot-916938", "b85dd937788cb89fec535e2aff50737785eb4547bf0cddfec384e4b77cae39de"],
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
    for (const pair of [null, {}, { entry: 0, exit: "parallel" }, { entry: "sweep", exit: "unknown" }])
      expect(() => previewPitSide(track, 1, pair)).toThrow(/profiles/);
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

describe("offline approach profiles", () => {
  it("fits both sweeps without borrowing a different circuit or changing the official pits", () => {
    const bytes = load("gp"), track = parseTrackBytes(bytes), official = buildWorldLayout(track);
    const pair = { entry: "sweep", exit: "sweep" };
    const candidate = previewPitSide(track, -1, pair), lane = candidate.pitLane;
    expect(candidate.circuit).toBe(official.circuit);
    expect(lane.entry.name).toBe("sweep");
    expect(lane.exit.name).toBe("sweep");
    expect(lane.boxes).toEqual(official.pitLane.boxes);
    expect(lane.entryTrackIdx).not.toBe(official.pitLane.entryTrackIdx);
    expect(lane.exitTrackIdx).not.toBe(official.pitLane.exitTrackIdx);
    expect(digest(candidate.worldColliders)).not.toBe(digest(official.worldColliders));
    expect(buildWorldLayout(track).pitLane).toEqual(official.pitLane);
    expect(inspectSite(track, candidate, -1).flags).toEqual([]);
    const sign = candidate.signPlacements[0];
    const board = candidate.worldColliders.find(c => c.id === sign.colliderId);
    expect(board.tag).toBe("foam_board");
    expect([board.pos[0], board.pos[2]]).toEqual([sign.p[0], sign.p[2]]);
    board.pos = lane.entryPts[3];
    expect(inspectSite(track, candidate, -1).flags).toContain("entry obstruction");
    // Neither a buried waypoint nor a post inside a stationary car is safe.
    lane.entryPts[2][1] -= .01;
    track.props.push({ pos: lane.playerBox.pos, half: [.1, 1, .1], yaw: 0 });
    expect(inspectSite(track, candidate, -1).flags).toEqual(expect.arrayContaining(["path height", "box clearance"]));
  });

  it("keeps the request distinct from a short fitted bend", () => {
    const track = parseTrackBytes(load("dev3"));
    const world = previewPitSide(track, 1, { entry: "parallel", exit: "dogleg" });
    const report = inspectSite(track, world, 1);
    expect(report.entry).toMatchObject({ requested: "parallel", actual: "bend" });
    expect(report.flags).toEqual(expect.arrayContaining(["entry fallback", "exit fallback"]));
  });

  it.each([["rot-916937", "preview"], ["club", "hold"], ["gp", "retain"]])(
    "keeps the complete decision record for %s", (name, decision) => {
      const bytes = load(name), survey = compareProfiles(bytes);
      expect(survey.decision).toBe(decision);
      expect(new Set(survey.choices.map(c => JSON.stringify(c.request))).size).toBe(32);
      expect(digest(buildWorldColliders(bytes))).toBe(survey.officialColliders);
      const eligible = survey.choices.filter(c => !c.flags.length && !c.review.length);
      const exits = r => r.sideOut + "/" + r.exit;
      expect(survey.shortlist).toHaveLength(new Set(eligible.map(c => exits(c.request))).size);
      expect(new Set(survey.shortlist.map(exits))).toEqual(new Set(eligible.map(c => exits(c.request))));
      if (decision !== "preview") {
        expect(survey.selected).toEqual(survey.official);
        expect(eligible.length === 0).toBe(decision === "hold");
        return;
      }
      const { sideOut, entry, exit } = survey.selected;
      expect(sideOut).toBe(1);
      expect(exit).not.toBe(survey.official.exit);
      const chosen = previewPitSide(bytes, sideOut, { entry, exit });
      const packed = digest(chosen.worldColliders);
      const match = eligible.find(c => c.colliders === packed);
      expect(match.request).toEqual(survey.selected);
      expect(match.route).toBe(createHash("sha256").update(JSON.stringify(chosen.pitLane)).digest("hex"));
      expect(match.minEdgeM).toBe(Math.max(...eligible.map(c => c.minEdgeM)));
      expect(match.service.clearanceM).toBeGreaterThan(.2);
    }, 30_000);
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
