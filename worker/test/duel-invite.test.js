import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { INVITE_ORIGIN } from "../public/js/invite-share.js";
import { duelLink, exchangeDuel, takeDuel } from "../public/js/duel-invite.js";

const invite = { id: "A".repeat(16), key: "B".repeat(22) };
const page = { origin: INVITE_ORIGIN, pathname: "/", search: "" };
const hash = "#duel=" + invite.id + "." + invite.key;
class LocalSocket {
  static OPEN = 1;
  static created = [];
  constructor(url) { this.url = url; this.sent = []; LocalSocket.created.push(this); }
  begin() { this.readyState = 1; this.onopen(); }
  send(data) { this.sent.push(JSON.parse(data)); }
  receive(msg) { return this.onmessage?.({ data: JSON.stringify(msg) }); }
  close() { this.readyState = 3; }
}
beforeEach(() => {
  vi.useFakeTimers();
  LocalSocket.created.length = 0;
  vi.stubGlobal("WebSocket", LocalSocket);
  vi.stubGlobal("location", page);
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it("generates only a trusted guest fragment and removes it before preview", () => {
  const nav = { state: { ok:true }, replaceState:vi.fn() };
  const url = duelLink({ ...invite, address:"not-for-sharing", host:"never" });
  expect(url).toBe(INVITE_ORIGIN + "/" + hash);
  expect(duelLink(invite, "https://example.org")).toBe("");
  expect(takeDuel(new URL(url), nav)).toEqual(invite);
  expect(nav.replaceState).toHaveBeenCalledWith(nav.state,"","/");
  expect(takeDuel({ ...page,hash:"#other" }, nav)).toBeNull();
  expect(nav.replaceState).toHaveBeenCalledTimes(1);
  expect(LocalSocket.created).toHaveLength(0);
});
it("rejects malformed, ambiguous, cross-origin and unremovable credentials before a dial", () => {
  const nav = { replaceState:vi.fn() };
  for (const changes of [{hash:"#duel"}, { hash:hash.slice(0,-1) }, { hash:hash+"." },
    {hash:hash.replace(".", "/")}, {hash:hash+"?room=ABC222"}, {search:"?room=ABC222"},
    {pathname:"/other"}, {origin:"https://example.org"}]) {
    expect(takeDuel({ ...page, hash, ...changes },nav)).toBe(false);
  }
  expect(takeDuel({ ...page,hash },{replaceState(){ throw Error(); }})).toBe(false);
  expect(() => exchangeDuel({ invite: false })).toThrow();
  expect(LocalSocket.created).toHaveLength(0);
});
function start(guest = false) {
  const callbacks = { publish:vi.fn(), progress:vi.fn(), fail:vi.fn() };
  const link = { invite:vi.fn(async () => "opaque offer"), join:vi.fn(async () => "opaque answer"), accept:vi.fn() };
  const controller = exchangeDuel({ link, ...callbacks, invite:guest ? invite : null });
  const socket = LocalSocket.created.at(-1);
  socket.begin();
  return { ...callbacks, link, controller, socket };
}
const created = {t:"invite", ...invite, ttl:180};
it("waits for a confirmed claim and survives server close during asynchronous accept", async () => {
  const {socket,link,controller,publish,fail} = start();
  expect(new URL(socket.url).pathname).toBe("/api/duel");
  await socket.receive(created);
  expect(publish).toHaveBeenCalledWith(duelLink(invite));
  expect(link.invite).not.toHaveBeenCalled();
  await socket.receive({t:"claimed"});
  expect(publish).toHaveBeenLastCalledWith("");
  expect(socket.sent).toEqual([{ t:"offer", code:"opaque offer" }]);
  const waiting = Promise.withResolvers();
  link.accept.mockImplementation(() => waiting.promise);
  const response = socket.receive({t:"answer",code:"opaque answer"});
  socket.onclose({code:1000});
  waiting.resolve();
  await response;
  expect(link.accept).toHaveBeenCalledWith("opaque answer");
  controller.close();
  vi.runAllTimers();
  expect(fail).not.toHaveBeenCalled();
});
it("sends the credential only inside the guest claim and replies once", async () => {
  const {socket,link,controller,fail} = start(true);
  expect(socket.url).toBe(INVITE_ORIGIN.replace("https:","wss:") + "/api/duel/" + invite.id);
  expect(socket.sent).toEqual([{t:"claim",key:invite.key}]);
  await socket.receive({t:"offer",code:"opaque offer"});
  expect(link.join).toHaveBeenCalledWith("opaque offer");
  expect(socket.sent[1]).toEqual({t:"answer",code:"opaque answer"});
  socket.onclose({code:1000});
  controller.close();
  vi.runAllTimers();
  expect(fail).not.toHaveBeenCalled();
});
it("clears a cancelled invitation and ignores late ICE completions", async () => {
  const {socket,link,controller,fail,publish} = start();
  await socket.receive(created);
  const waiting = Promise.withResolvers();
  link.invite.mockImplementation(() => waiting.promise);
  const response = socket.receive({t:"claimed"});
  controller.close();
  waiting.resolve("late");
  await response;
  vi.runAllTimers();
  expect(socket.sent).toEqual([]);
  expect(socket.readyState).toBe(3);
  expect(publish).toHaveBeenLastCalledWith("");
  expect(fail).not.toHaveBeenCalled();
});
it("expires without a claim and never creates a peer", async () => {
  const {socket,publish,fail,link} = start();
  await socket.receive(created);
  vi.advanceTimersByTime(180000);
  expect(fail).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/expired/));
  expect(publish).toHaveBeenLastCalledWith("");
  expect(link.invite).not.toHaveBeenCalled();
});
it("rejects early close, unexpected messages, and failed replies without leaking details", async () => {
  for (const reason of ["close","order","credentials","negotiation"]) {
    const {socket,link,fail} = start(true);
    if (reason === "close") socket.onclose({code:1000});
    if (reason === "order") await socket.receive({t:"answer",code:"private"});
    if (reason === "credentials") socket.onclose({code:4001,reason:"private"});
    if (reason === "negotiation") {
      link.join.mockRejectedValueOnce(Error("private"));
      await socket.receive({t:"offer",code:"private"});
    }
    expect(fail).toHaveBeenCalledTimes(1);
    expect(fail.mock.calls[0][0]).not.toContain("private");
    expect(socket.sent).toHaveLength(1);
  }
});
