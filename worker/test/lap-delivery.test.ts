// A finished lap arrives exactly once, however often its connection breaks: the ledger's side of it.
import { beforeEach, describe, expect, it } from "vitest";
import { CHECK_ABANDONED_MS, createLedgerClient, MAX_CHECKS } from "../src/ledger";
import type { SealableLeaderboardEntry } from "../src/integrity";
import { sqliteLedger } from "./ledger-in-sqlite";

const DAY = 86_400_000, T0 = 1_800_000_000_000;
const ANSWER = { type: "result", status: "accepted", rank: 1, lapTimeMs: 90_000 };
let store: ReturnType<typeof sqliteLedger>;
let ledger: NonNullable<ReturnType<typeof createLedgerClient>>;
beforeEach(() => { store = sqliteLedger(); ledger = createLedgerClient(store.binding)!; });

describe("the answer to a used session token", () => {
  it("is given again to the same lap of the same driver, and to nobody else", async () => {
    expect(await ledger.claimSession("s1", "ann", "lapA", DAY, T0)).toEqual({ state: "check" });
    expect(await ledger.claimSession("s1", "ann", "lapA", DAY, T0 + 1000)).toEqual({ state: "checking" });
    await ledger.storeAnswer("s1", "ann", "lapA", ANSWER);
    expect(await ledger.claimSession("s1", "ann", "lapA", DAY, T0 + 2000)).toEqual({ state: "answered", answer: ANSWER });
    expect(await ledger.claimSession("s1", "ann", "lapB", DAY, T0 + 2000)).toEqual({ state: "used" });
    expect(await ledger.claimSession("s1", "bob", "lapA", DAY, T0 + 2000)).toEqual({ state: "used" });
  });

  it("keeps the first verdict and survives a restart of the object", async () => {
    await ledger.claimSession("s1", "ann", "lapA", DAY, T0);
    await ledger.storeAnswer("s1", "ann", "lapA", ANSWER);
    await ledger.storeAnswer("s1", "ann", "lapA", { type: "result", status: "rejected" });
    store.restart();
    expect(await ledger.claimSession("s1", "ann", "lapA", DAY, T0 + 9000)).toEqual({ state: "answered", answer: ANSWER });
  });

  it("lets one attempt take over a check that died, and only one", async () => {
    await ledger.claimSession("s1", "ann", "lapA", DAY, T0);
    const late = T0 + CHECK_ABANDONED_MS;
    const both = await Promise.all([1, 2].map(() => ledger.claimSession("s1", "ann", "lapA", DAY, late)));
    expect(both.map((c) => c.state).sort()).toEqual(["check", "checking"]);
  });

  it("starts again at once after a check that said it broke off", async () => {
    await ledger.claimSession("s1", "ann", "lapA", DAY, T0);
    await ledger.releaseSession("s1", "ann", "lapA");
    expect(await ledger.claimSession("s1", "ann", "lapA", DAY, T0 + 10)).toEqual({ state: "check" });
  });

  it("gives up on a lap that ends every check", async () => {
    for (let i = 0; i < MAX_CHECKS; i++) {
      expect((await ledger.claimSession("s1", "ann", "lapA", DAY, T0 + i * CHECK_ABANDONED_MS)).state).toBe("check");
    }
    expect(await ledger.claimSession("s1", "ann", "lapA", DAY, T0 + MAX_CHECKS * CHECK_ABANDONED_MS)).toMatchObject({
      state: "answered", answer: { status: "rejected", reason: "check_failed" },
    });
  });

  it("refuses a token that was used before answers were kept", async () => {
    expect(await ledger.consumeSession("old", "ann", DAY, T0)).toBe(true);
    expect(await ledger.claimSession("old", "ann", "lapA", DAY, T0)).toEqual({ state: "used" });
  });
});

const entry = (pubkey: string, ticks: number, extra = {}): SealableLeaderboardEntry => ({
  pubkey, name: pubkey, ticks, ms: ticks * 2.5, submittedAt: "2026-01-01T00:00:00.000Z", flags: [], trust: "verified",
  stateHash: "0".repeat(16), logSha256: `sha-${pubkey}`, mac: "m", ...extra,
}) as SealableLeaderboardEntry;

describe("the board", () => {
  it("shows how a lap was driven, and laps without labels as before", async () => {
    const record = async (e: SealableLeaderboardEntry) =>
      ledger.recordLap("ev", { ...e, mac: "m" }, T0);
    await record(entry("ann", 40_000, { input: "touch", assist: "easy" }));
    await record(entry("bob", 41_000));
    const { entries } = await ledger.topEntries("ev", 10);
    expect(entries.map((e) => [e.pubkey, e.input, e.assist])).toEqual([["ann", "touch", "easy"], ["bob", undefined, undefined]]);
  });

  it("links laps that arrive at the same moment into one unbroken chain", async () => {
    await Promise.all(Array.from({ length: 12 }, (_, i) =>
      ledger.recordLap("ev", { ...entry(`p${i}`, 40_000 + i), mac: "m" }, T0 + i)));
    const links = store.db.prepare("SELECT prev_hash, chain_hash FROM audit_chain ORDER BY seq").all() as Array<{ prev_hash: string; chain_hash: string }>;
    expect(links).toHaveLength(12);
    for (let i = 1; i < links.length; i++) expect(links[i].prev_hash).toBe(links[i - 1].chain_hash);
  });
});
