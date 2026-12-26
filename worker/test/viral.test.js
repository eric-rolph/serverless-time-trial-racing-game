import { describe, expect, it, vi } from "vitest";
import { BoardFeed } from "../public/js/board-feed.js";
import { SessionManager } from "../public/js/lap.js";
import { WORLD_LAYOUT_VERSION } from "../public/js/world-colliders.js";
import { publishedBoard } from "../static-board.mjs";
import { computeLeaderboardDigest } from "../src/integrity.ts";

const track = "a".repeat(16), sim = "b".repeat(16), event = track + "-" + sim + "-w" + WORLD_LAYOUT_VERSION;
const circuit = { track, sim };
const row = { pubkey: "a".repeat(64), name: "Ann", ticks: 30000, ms: 100000, trust: "verified" };
const board = { event, live: circuit, generatedAtMs: 1000000, entries: [row] };

describe("standings that can survive a surge", () => {
  it("only publishes same-event, fresh, digest-matched public rows", async () => {
    const entries = [{ ...row, mac: "internal", fingerprint: "sensitive", flags: [], logSha256: "log" }];
    const digest = await computeLeaderboardDigest(event, entries);
    const publish = overrides => publishedBoard("https://game.example/", circuit, async () =>
      Response.json({ ...board, entries, digest, ...overrides }, { headers: { "x-leaderboard-root": digest } }),
      () => board.generatedAtMs);
    expect(await publish({})).toEqual({ event, generatedAtMs: board.generatedAtMs, entries: [row] });
    for (const bad of [{ event: "old" }, { stale: true }, { generatedAtMs: 1 }, { entries: [{ ...row, name: "Bob" }] }]) {
      expect(await publish(bad)).toBeNull();
    }
  });

  it("opens a bundled snapshot without the referee and coalesces live reads", async () => {
    const get = vi.fn(async () => Response.json(board)), live = vi.fn(async () => board);
    const feed = new BoardFeed(event, { path: "/f/test/standings.json", get, live });
    expect(get).not.toHaveBeenCalled();
    await Promise.all(Array.from({ length: 100 }, () => feed.read()));
    expect(get).toHaveBeenCalledTimes(1);
    expect(live).not.toHaveBeenCalled();
    expect((await feed.read()).snapshot).toBe(true);
    await Promise.all(Array.from({ length: 100 }, () => feed.read(true)));
    expect(live).toHaveBeenCalledTimes(1);
    expect((await feed.read(true)).snapshot).toBe(false);
    expect(live).toHaveBeenCalledTimes(1);
    feed.posted();
    expect(live).toHaveBeenCalledTimes(1);
    await feed.read();
    expect(live).toHaveBeenCalledTimes(2);
  });

  it("never falls through to live reads for missing, broken or rotated snapshots", async () => {
    const live = vi.fn();
    for (const path of ["", "bad", "old"]) {
      const get = async () => path === "bad" ? new Response(null, { status: 404 }) : Response.json({ ...board, event: "old" });
      const feed = new BoardFeed(event, { get, path, live });
      expect(await feed.read()).toEqual({ entries: [], empty: true });
    }
    expect(live).not.toHaveBeenCalled();
  });

  it("holds onto a matching snapshot during an outage and waits for a manual retry", async () => {
    let time = 0;
    const live = vi.fn().mockRejectedValueOnce(Error("503")).mockResolvedValueOnce({ ...board, event: "wrong" }).mockResolvedValue(board);
    const feed = new BoardFeed(event, { path: "/pack", get: async () => Response.json(board), live, now: () => time });
    await feed.read();
    expect(await feed.read(true)).toMatchObject({ offline: true, entries: [row] });
    await feed.read(true);
    time += 15000;
    await feed.read();
    expect(live).toHaveBeenCalledTimes(1);
    expect(await feed.read(true)).toMatchObject({ offline: true, entries: [row] });
    time += 15000;
    expect((await feed.read(true)).offline).toBeUndefined();
  });
});

describe("ranked opt-in", () => {
  it("does not prefetch after a completed lap or when the driver does not opt in", async () => {
    const fetchFn = vi.fn(async () => ({ sid: "first", token: "challenge" }));
    const mgr = new SessionManager({ fetchFn });
    expect(mgr.snapshotForLap()).toBeNull();
    expect(fetchFn).not.toHaveBeenCalled();
    const first = await mgr.forStart();
    expect(await mgr.forStart()).toBe(first);
    expect(mgr.snapshotForLap()).toBe(first);
    expect(mgr.consume()).toBe(first);
    await Promise.resolve();
    expect(mgr.snapshotForLap()).toBeNull();
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("ignores a late challenge and can recover on the next explicit attempt", async () => {
    let release;
    const stalled = new Promise(r => { release = r; });
    const mgr = new SessionManager({ fetchFn: vi.fn().mockReturnValueOnce(stalled).mockResolvedValue({ sid: "next", token: "valid" }) });
    expect(await mgr.forStart({ timeout: 5 })).toBeNull();
    release({ sid: "late", token: "old" });
    await stalled;
    expect(mgr.snapshotForLap()).toBeNull();
    expect((await mgr.forStart()).sid).toBe("next");
    expect(mgr.snapshotForLap().sid).toBe("next");
  });
});
