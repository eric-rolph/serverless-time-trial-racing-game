import { describe, expect, it } from "vitest";
import { installDriveBudgets, summarizeBudgets, summarizeLoading, viewportSteps } from "../../tools/drive-evidence.mjs";

it("separates the drawing resolution from observed scale steps and gaps", () => {
  const steps = viewportSteps({ width: 1920, height: 1080, series: { scale: [1, 1, null, Math.fround(.84), Math.fround(.92), 1] } });
  expect(steps).toEqual([
    { scale: 1, frames: 3, width: 1920, height: 1080 },
    { scale: .84, frames: 1, width: 1612, height: 907 },
    { scale: .92, frames: 1, width: 1766, height: 993 },
  ]);
});

describe("diagnostic frame scopes on a synthetic clock", () => {
  function fixture(capacity = 8) {
    let clock = 0;
    const tasks = [];
    const frameEnd = () => { while (tasks.length) tasks.shift()(); };
    class Sim {
      constructor() { this.value = 0; }
      step(inc) { clock += .25; return this.value += inc; }
    }
    const app = {
      sim: new Sim(),
      engineer: { audio: { update() { clock += 1; } } },
      crowdLife: { update() { clock += 2; } },
      campLife: Object.freeze({ update() { clock += 1; } }),
      postFx: { render() { clock += 3; } },
    };
    const host = { __sttr: app, queueMicrotask: cb => tasks.push(cb), performance: { now: () => clock } };
    installDriveBudgets({ ticks: 3, capacity }, host);
    return { app, frameEnd, probe: host.apexDriveBudgets };
  }
  it("groups catch-up ticks with one render and retains method binding, results and unwinding", () => {
    const { app, frameEnd, probe } = fixture();
    app.postFx.render(); frameEnd();
    probe.input(0);
    expect(app.sim.step(2)).toBe(2);
    probe.input(1);
    expect(app.sim.step(3)).toBe(5);
    app.postFx.render(); app.engineer.audio.update(); app.crowdLife.update(); app.campLife.update();
    frameEnd();
    probe.input(2); app.sim.step(1); app.postFx.render(); frameEnd();
    app.postFx.render(); frameEnd();
    const raw = probe.finish();
    expect(raw.lastInputTick).toEqual([1, 2]);
    expect(raw.channels.physicsStep.calls).toEqual([2, 1]);
    expect(raw.channels.physicsStep.ms).toEqual([.5, .25]);
    expect(raw.channels.audioUpdate.ms).toEqual([1, 0]);
    expect(raw.channels.crowdUpdate.ms).toEqual([2, 0]);
    expect(raw.channels.sceneSubmit.ms).toEqual([3, 3]);
    expect(raw.unavailable).toEqual(["campUpdate"]);
    expect(Object.hasOwn(app.sim, "step")).toBe(false);
    const summary = summarizeBudgets(raw);
    expect(summary.channels.physicsStep).toMatchObject({ calls: 3, framesWithCalls: 2, meanMs: .375, p95Ms: .5 });
    expect(summary.channels.sceneSubmit).toMatchObject({ calls: 2, maxMs: 3 });
    expect(summary.channels).not.toHaveProperty("campUpdate");
    expect(summary.ticksComplete).toBe(true);
    expect(summary.complete).toBe(false); // the camp hook was unavailable
  });
  it("marks lost rows instead of treating a bounded prefix as a full run", () => {
    const { app, frameEnd, probe } = fixture(1);
    for (let tick = 0; tick < 3; tick++) {
      probe.input(tick); app.sim.step(1); app.postFx.render(); frameEnd();
    }
    expect(summarizeBudgets(probe.finish())).toMatchObject({ complete: false, rows: 1, dropped: 2 });
  });
});

describe("cold navigation evidence", () => {
  const entry = (path, endMs, body, transferBytes = body + 300) =>
    ({ path, startMs: 0, endMs, encodedBytes: body, decodedBytes: body * 2, transferBytes });
  it("distinguishes completed loads from in-flight requests, missing clocks and synthetic replies", () => {
    const rows = [entry("/", 90, 100), entry("/b/game.js", 200, 200),
      entry("/texture", 301, 90), entry("/house/fixture", 180, 50), entry("/sound", 560, 60, 0)];
    const log = summarizeLoading({ rows, overflow: false }, ["/", "/b/game.js", "/texture", "/sound", "/sound", "/house/fixture"],
      { readyMs: 210, driveClickMs: 230, firstTickMs: 300 });
    expect(log.ready).toMatchObject({ responses: 2, encodedBytes: 300, transferBytes: 900 });
    expect(log.firstTick.responses).toBe(2);
    expect(log.all).toMatchObject({ responses: 4, encodedBytes: 450, decodedBytes: 900, transferBytes: 1290, zeroTransfer: 1 });
    expect(log.clickToFirstTickMs).toBe(70);
    expect(log.unmatched).toEqual(["/sound"]);
    expect(log.syntheticReplies).toBe(1);
    expect(log.complete).toBe(false);
  });
  it("does not invent a time-to-drive from a missing or reversed timestamp", () => {
    const item = entry("/", 50, 512);
    for (const t of [0, 40, null]) {
      const log = summarizeLoading({ rows: [item], overflow: true }, ["/"], { readyMs: 50, driveClickMs: 60, firstTickMs: t });
      expect(log.firstTick).toBeNull();
      expect(log.clickToFirstTickMs).toBeNull();
      expect(log.complete).toBe(false);
    }
  });
  it("counts two finished requests for one route at their actual completion boundaries", () => {
    const rows = [entry("/asset", 101, 60), entry("/asset", 102, 70)];
    const log = summarizeLoading({ rows, overflow: false }, ["/asset", "/asset"],
      { readyMs: 101, driveClickMs: 101, firstTickMs: 102 });
    expect(log.complete).toBe(true);
    expect(log.ready.encodedBytes).toBe(60);
    expect(log.firstTick.encodedBytes).toBe(130);
  });
});
