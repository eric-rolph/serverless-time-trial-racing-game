import { describe, expect, it } from "vitest";
import { assessClubLoad, CLUB_FIRST_TICK } from "../../tools/club-load.mjs";

function row(path, bytes, end = 100) {
  return { path, status: 200, startMs: 0, responseMs: 10, endMs: end,
    encodedBytes: bytes, decodedBytes: bytes, transferBytes: bytes + 300 };
}
function fixture(total = 28_903_823, field = 0) {
  const timing = { readyMs: 100, driveClickMs: 150, firstTickMs: 200 };
  const profile = { layout: "club", setup: "stock", quality: "auto", camera: "chase", diagnostic: false,
    shaderDiskCacheDisabled: false, valid: true, ticks: 29678, finalHash: "7adc23839cdca538",
    source: "dist", environment: "development", ...timing };
  const report = { version: 2, mode: "solo", width: 1920, height: 1080, profile };
  const rows = [row("/", 100), row("/b/app-ABCD1234.js", total - field - 100), row("/house/fixture", 4)];
  if (field) rows.push(row("/f/abcdef0123/field/react.mp3", field, 200));
  const side = {
    cache: "fresh loopback context, no-store, service workers blocked", environment: profile.environment,
    identity: { cleanTrackedFiles: true }, timings: timing, expected: { ticks: profile.ticks, state: profile.finalHash },
    actual: { ticks: profile.ticks, lapTicks: profile.ticks, state: profile.finalHash },
    checks: { client: true, race: true, textures: true, driving: true, ticks: true, physics: true },
    requested: rows.map(r => r.path), loading: { rows, overflow: false },
  };
  return [report, side];
}

describe("F.1b local Club first-tick budget", () => {
  it("distinguishes the control from the four-bank regression without trusting totals in the file", () => {
    expect(assessClubLoad(...fixture()).status).toBe("pass");
    const [report, side] = fixture(29_890_448, 967_284);
    side.loadingSummary = { firstTick: { encodedBytes: 42 } };
    expect(assessClubLoad(report, side)).toMatchObject({ status: "miss", totalBytes: 29_890_448,
      fieldBytes: 967_284, misses: ["total encoded bytes", "field bank bytes"] });
  });
  it("enforces each ceiling independently and includes exact equality", () => {
    const { totalBytes: total, fieldBytes: field } = CLUB_FIRST_TICK;
    expect(assessClubLoad(...fixture(total, field)).status).toBe("pass");
    expect(assessClubLoad(...fixture(total + 1, field)).misses).toEqual(["total encoded bytes"]);
    expect(assessClubLoad(...fixture(total, field + 1)).misses).toEqual(["field bank bytes"]);
  });
  it("counts duplicate responses before the cut, excludes later transfers and synthetic replies", () => {
    const [report, side] = fixture(28_000_000, 200_000);
    for (const end of [199, 201]) {
      const extra = row("/f/abcdef0123/field/react.mp3", 80_000, end);
      side.loading.rows.push(extra);
      side.requested.push(extra.path);
    }
    expect(assessClubLoad(report, side)).toMatchObject({ status: "miss", fieldBytes: 280_000, fieldResponses: 2,
      totalBytes: 28_080_000, responses: 4, misses: ["field bank bytes"] });
  });
  it("reports inverted clocks and blocks ambiguous first-tick coverage", () => {
    const [report, side] = fixture();
    side.loading.rows[1].startMs = 150;
    expect(assessClubLoad(report, side)).toMatchObject({ status: "pass", invertedClocks: 1, uncertainBytes: 0 });
    side.loading.rows[1].startMs = 250;
    expect(assessClubLoad(report, side)).toMatchObject({ status: "incomplete", uncertainBytes: 28_903_723 });
  });
  it.each([
    (r, s) => { s.requested.push("/pending"); },
    (r, s) => { s.loading.rows.splice(1, 1); s.requested.splice(1, 1); },
    (r, s) => { s.loading.rows[1].transferBytes = 30; },
    (r, s) => { s.loading.rows[1].endMs = 220; },
    (r, s) => { s.loading.overflow = true; },
    (r, s) => { s.loading.rows[1].transferBytes = 0; },
    (r, s) => { s.loading.rows[1].status = 404; },
    (r, s) => { s.loading.rows[1].decodedBytes++; },
    (r, s) => { s.timings.firstTickMs = 100; },
    (r, s) => { s.actual.state = "mismatch"; },
    (r, s) => { s.environment = "other"; },
    r => { r.profile.layout = "gp"; },
    r => { r.profile.diagnostic = true; },
    r => { r.profile.quality = "low"; },
  ])("cannot pass an incomplete or mismatched capture %#", change => {
    const [report, side] = fixture();
    change(report, side);
    expect(assessClubLoad(report, side).status).toBe("incomplete");
  });
});
