import { describe, expect, it } from "vitest";
import { createRoomCore } from "../public/js/online-room-protocol.js";

function lobby() {
  let now = 0;
  const boxes = new Map(), closed = [];
  const setup = { code: "GRAP22", now: () => now,
    sendText(id, msg) { if (!boxes.has(id)) boxes.set(id, []); boxes.get(id).push(msg); },
    sendBinary() {}, closePeer: (id, code) => closed.push([id, code]) };
  let room = createRoomCore(setup);
  const last = (id, kind) => boxes.get(id)?.findLast(m => m.t === kind);
  const send = (id, msg) => room.handleText(id, JSON.stringify(msg));
  const enter = (id, t = "join", event = "dry") => send(id, { t, event, name: id });
  const decide = (id, allow = true, by = "host") => send(by, {t:"admit", id, allow});
  return { get room() { return room; }, last, send, closed, enter, decide, advance: n => { now += n; },
    wake(live) { const snap = room.exportSnapshot(); room = createRoomCore(setup);
      expect(room.restoreSnapshot(snap, new Set(live))).toBe(true); } };
}

describe("private lobby admission", () => {
  it("cannot claim an empty lobby from an expired link or create over a host", () => {
    const l = lobby();
    l.enter("guest");
    expect(l.room.count).toBe(0);
    expect(l.last("guest", "err").msg).toMatch(/expired/i);
    l.enter("host", "create"); l.enter("other", "create");
    expect(l.room.count).toBe(1);
    expect(l.last("host", "welcome").seat).toBe(0);
    expect(l.last("other","welcome")).toBeUndefined();
  });

  it("only the current host can decide and each request admits one guest once", () => {
    const l = lobby();
    l.enter("host", "create"); l.enter("guest"); l.enter("guest"); l.enter("third");
    expect(l.room.count).toBe(1);
    const list = l.last("host", "requests").drivers;
    expect(list).toHaveLength(2);
    expect(Object.keys(list[0]).sort()).toEqual(["id","name"]);
    expect(l.last("guest", "requests")).toBeUndefined();
    expect(l.last("guest", "welcome")).toBeUndefined();
    l.decide(list[0].id,true,"guest"); l.decide(list[0].id,"yes");
    expect(l.room.count).toBe(1);
    l.decide(list[0].id); l.decide(list[0].id); l.decide(list[1].id,true,"guest");
    expect(l.room.count).toBe(2);
    expect(l.last("guest","welcome").seat).toBe(1);
    l.decide(list[1].id,false); l.decide(list[1].id);
    expect(l.room.count).toBe(2);
    expect(l.last("third","err").msg).toMatch(/declined/i);
  });

  it("keeps a waiting driver out of a race already starting", () => {
    const l = lobby();
    l.enter("host","create"); l.enter("guest"); l.enter("later");
    const [guest,later] = l.last("host","requests").drivers;
    l.decide(guest.id);
    l.send("host",{t:"start"}); l.decide(later.id);
    expect(l.room.phase).toBe("lights");
    expect(l.room.count).toBe(2);
    expect(l.last("later","err")).toBeTruthy();
    expect(l.last("later","start")).toBeUndefined();
  });

  it("revokes after cancellation, timeout, host departure and a cold host loss", () => {
    for(const cause of ["guest","time","host","wake"]) {
      const l = lobby();
      l.enter("host","create"); l.enter("one");
      l.decide(l.last("host","requests").drivers[0].id);
      l.enter("guest");
      const id=l.last("host","requests").drivers[0].id;
      if(cause==="time") l.advance(60_000);
      else if(cause==="wake") l.wake(["guest","one"]);
      else l.room.handleLeave(cause);
      l.decide(id); l.decide(id,true,"one");
      expect(l.room.hasPeer("guest")).toBe(false);
      expect(l.room.hasRequest("guest")).toBe(false);
    }
  });

  it("restores a waiting guest with the same host and deadline but issues no rejoin token yet", () => {
    const l = lobby();
    l.enter("host","create"); l.enter("guest");
    const id=l.last("host","requests").drivers[0].id;
    l.advance(30_000); l.wake(["host","guest"]);
    expect(l.room.hasRequest("guest")).toBe(true);
    expect(l.last("guest", "waiting").token).toBeUndefined();
    l.decide(id); expect(l.room.count).toBe(2);
    l.enter("later"); const late=l.last("host","requests").drivers[0].id;
    l.advance(30_000); l.wake(["host","guest","later"]); l.advance(20_000);
    l.decide(late);
    expect(l.room.count).toBe(2);
  });

  it("keeps the eight-seat cap, validates events and refuses stale rooms", () => {
    const l = lobby(); l.enter("host","create"); l.enter("mismatch","join","wet");
    expect(l.last("mismatch","err").msg).toMatch(/circuit/);
    for(let i=0;i<7;i++) l.enter("driver"+i);
    const list=l.last("host","requests").drivers;
    for (const req of list) l.decide(req.id);
    l.enter("late");
    expect(l.room.count).toBe(8);
    expect(l.last("late","err").msg).toMatch(/full/i);
    l.room.handleLeave("driver0"); l.advance(900_001); l.enter("outdated");
    expect(l.last("outdated","err").msg).toMatch(/expired/i);
  });
});
