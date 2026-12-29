import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DuelSignal, newDuelId } from "../src/duel-signal.js";

const text = (t, code) => JSON.stringify({ t, code });
const claim = key => JSON.stringify({ t: "claim", key });
const sdp = ["v=0", "m=application 9 UDP/DTLS/SCTP webrtc-datachannel", "a=sctp-port:5000",
  "a=fingerprint:sha-256 11:22:33", "a=candidate:1 1 UDP 1 192.0.2.1 1234 typ host", ""].join("\r\n");
const signal = (kind, description = sdp, id = "x".repeat(22)) =>
  "APEX1." + kind + "." + id + "." + Buffer.from(description).toString("base64url");
const offer = text("offer", signal("I")), answer = text("answer", signal("R"));

function socket() {
  return {
    readyState: 1, sent: [], closed: [],
    send(data) { this.sent.push(data); },
    close(code, why) { this.readyState = 3; this.closed.push([code, why]); },
  };
}

function fixture() {
  const session = new DuelSignal(), host = socket(), id = newDuelId();
  session.open(host, id, true);
  const invite = JSON.parse(host.sent[0]);
  const join = () => { const ws = socket(); session.open(ws, id, false); return ws; };
  const accept = ws => session.message(ws, claim(invite.key));
  return { session, host, invite, id, accept, join };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("single guest duel signaling", () => {
  it("keeps a colliding host, wrong key and simultaneous second guest out of a one-use invite", () => {
    const { session, host, id, invite, accept, join } = fixture();
    expect(id).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect(invite).toEqual({ t: "invite", id, key: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/), ttl: 180 });
    const collision = socket(), miss = join(), winner = join(), late = join();
    session.open(collision, id, true);
    session.message(miss, claim("!".repeat(22)));
    const wrong = join();
    session.message(wrong, claim(invite.key.slice(0, -1) + (invite.key.endsWith("A") ? "Q" : "A")));
    expect(host.sent).toHaveLength(1);
    expect(miss.closed[0][0]).toBe(4004);
    accept(winner);
    accept(late);
    session.leave(late);
    expect(host.sent.slice(1)).toEqual([JSON.stringify({ t: "claimed" })]);
    session.message(host, offer);
    expect(winner.sent).toEqual([offer]);
    session.message(winner, answer);
    expect(host.sent.slice(2)).toEqual([answer]);
    session.message(winner, answer);
    expect(host.sent).toHaveLength(3);
    for (const ws of [collision, wrong, late, join()]) {
      expect(ws.sent).toHaveLength(0);
      expect(ws.closed).toEqual([[4001, "closed"]]);
    }
    for (const ws of [host, winner]) expect(ws.closed).toEqual([[1000, "complete"]]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("discards idle candidates, never extends the host deadline and checks time before a delayed callback", () => {
    const { session, host, join, accept } = fixture();
    const idle = Array.from({ length: 8 }, join);
    expect(join().closed[0][0]).toBe(4001);
    vi.advanceTimersByTime(5000);
    expect(idle.every(ws => ws.closed[0][0] === 4002)).toBe(true);
    vi.advanceTimersByTime(174999);
    const guest = join();
    accept(guest);
    session.message(host, offer);
    vi.setSystemTime(Date.now() + 1);
    session.message(guest, answer);
    expect(host.sent).toHaveLength(2);
    for (const ws of [host, guest]) expect(ws.closed).toEqual([[4002, "closed"]]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("drops disconnected or overdue candidates without spending the invite", () => {
    const { session, host, join, accept } = fixture(), gone = join(), idle = join();
    session.leave(gone);
    session.leave(gone);
    accept(gone);
    vi.setSystemTime(Date.now() + 5000);
    accept(idle);
    expect(gone.closed).toEqual([[4003, "closed"]]);
    expect(idle.closed).toEqual([[4002, "closed"]]);
    expect(host.sent).toHaveLength(1);
    const fresh = join();
    accept(fresh);
    expect(host.sent[1]).toBe(JSON.stringify({ t: "claimed" }));
    session.leave(host);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("expires an unused link and rejects an unknown or evicted session without creating a host", () => {
    const { host, join, id } = fixture();
    vi.advanceTimersByTime(180000);
    expect(host.closed[0][0]).toBe(4002);
    expect(join().closed[0][0]).toBe(4001);
    const stranger = socket();
    new DuelSignal().open(stranger, id, false);
    expect(stranger.closed[0][0]).toBe(4001);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["host", "guest", "closing", "send"])("cancels on %s failure and never reopens the seat", failure => {
    const { session, host, join, accept } = fixture(), guest = join();
    if (failure !== "closing") accept(guest);
    if (failure === "closing") { host.readyState = 2; accept(guest); }
    else if (failure === "send") {
      guest.send = () => { throw Error("transport gone"); };
      session.message(host, offer);
    } else session.leave(failure === "host" ? host : guest);
    for (const ws of [host, guest]) expect(ws.closed).toEqual([[4003, "closed"]]);
    expect(join().closed[0][0]).toBe(4001);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    ["binary", new ArrayBuffer(8)], ["car input", '{"t":"input","frame":1}'],
    ["broken JSON", "{"], ["overlong", text("offer", "x".repeat(32769))],
    ["extra field", JSON.stringify({ t: "offer", code: signal("I"), data: 3 })],
    ["wrong direction", text("offer", signal("R"))], ["media", text("offer", signal("I", sdp + "m=video 9 RTP/AVP 31"))],
    ["invalid description", text("offer", signal("I", "v=0"))],
  ])("closes on %s without forwarding it", (_, invalid) => {
    const { session, host, join, accept } = fixture(), guest = join();
    accept(guest);
    session.message(host, invalid);
    expect(guest.sent).toHaveLength(0);
    expect(guest.closed).toEqual([[4004, "closed"]]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["early offer", "early answer", "repeat offer", "mismatched answer"])("rejects %s", test => {
    const { session, host, join, accept } = fixture(), guest = join();
    if (test !== "early offer") accept(guest);
    if (test === "early answer") session.message(guest, answer);
    else {
      session.message(host, offer);
      if (test === "repeat offer") session.message(host, offer);
      if (test === "mismatched answer") session.message(guest, text("answer", signal("R", sdp, "y".repeat(22))));
    }
    expect(host.closed).toEqual([[4004, "closed"]]);
    expect(guest.sent.length).toBeLessThanOrEqual(1);
    expect(host.sent.length).toBeLessThanOrEqual(2);
  });
});
