import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OnlineLink } from "../public/js/online-link.js";

const SDP = [
  "v=0", "m=application 9 UDP/DTLS/SCTP webrtc-datachannel", "a=sctp-port:5000",
  "a=fingerprint:sha-256 11:22:33", "a=candidate:1 1 UDP 1 127.0.0.1 1234 typ host", "",
].join("\r\n");

class Peer {
  iceGatheringState = "complete";
  constructor(config) { this.config = config; }
  createDataChannel(label, options) {
    return { ...options, label, readyState: "connecting", bufferedAmount: 0, send: vi.fn(), close: vi.fn() };
  }
  createOffer() { return { type: "offer", sdp: SDP }; }
  createAnswer() { return { type: "answer", sdp: SDP }; }
  setLocalDescription(desc) { this.localDescription = desc; }
  setRemoteDescription(desc) { this.remoteDescription = desc; }
  close = vi.fn();
}

function link(stun = false) {
  return new OnlineLink({ onOpen: vi.fn(), onMessage: vi.fn(), onClose: vi.fn(), onStatus: vi.fn(), stun });
}
function open(client) {
  client.channel.readyState = "open";
  client.channel.onopen();
  return data => client.channel.onmessage({ data });
}
async function racing() {
  const host = link();
  await host.invite();
  return { host, receive: open(host) };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("RTCPeerConnection", Peer);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("uses no signalling server, enables only STUN by request and sends one ordered race stream", async () => {
  const host = link(true), guest = link();
  const invite = await host.invite();
  expect(host.pc.config.iceServers).toEqual([{ urls: "stun:stun.cloudflare.com:3478" }]);
  expect(host.send([1])).toBe(false);
  const reply = await guest.join("  " + invite.slice(0, 50) + "\n" + invite.slice(50));
  expect(guest.pc.config.iceServers).toEqual([]);
  expect(guest.pc.remoteDescription).toEqual({ type: "offer", sdp: SDP });
  await host.accept(reply);
  expect(host.pc.remoteDescription).toEqual({ type: "answer", sdp: SDP });
  expect(host.channel.ordered).toBe(true);

  const ch = guest.pc.createDataChannel(host.channel.label, { ordered: true, readyState: "open" });
  guest.pc.ondatachannel({ channel: ch });
  ch.onopen();
  expect(guest.onOpen).toHaveBeenCalledOnce();
  open(host);
  expect(host.send(["input", 1])).toBe(true);
  expect(host.channel.send).toHaveBeenCalledWith('["input",1]');
  ch.onmessage({ data: host.channel.send.mock.calls[0][0] });
  expect(guest.onMessage).toHaveBeenCalledWith(["input", 1]);
  vi.advanceTimersByTime(240000);
  expect(host.onClose).not.toHaveBeenCalled();
  expect(guest.onClose).not.toHaveBeenCalled();
  host.close();
  expect(host.pc.close).toHaveBeenCalledOnce();
  expect(host.channel.close).toHaveBeenCalledOnce();
  expect(host.send([2])).toBe(false);
  expect(host.onClose).not.toHaveBeenCalled();
});

it("declines wrong, stale or duplicate replies before applying them to the peer", async () => {
  const host = link(), other = link(), guest = link();
  const invite = await host.invite(), reply = await guest.join(invite);
  await other.invite();
  await expect(host.accept(invite)).rejects.toThrow(/reply/);
  await expect(other.accept(reply)).rejects.toThrow(/different/);
  expect(other.pc.remoteDescription).toBeUndefined();
  expect(host.pc.remoteDescription).toBeUndefined();
  await host.accept(reply);
  await expect(host.accept(reply)).rejects.toThrow(/invite/);
  await expect(host.invite()).rejects.toThrow(/fresh/);
});

it("rejects malformed, oversized and media offers before creating a connection", async () => {
  const invite = await link().invite();
  const withSdp = s => invite.slice(0, invite.lastIndexOf(".") + 1)
    + btoa(s).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  const guest = link();
  for (const bad of [null, "a".repeat(32769), "APEX1.I.bad", withSdp(SDP + "m=audio 443 TCP\r\n"),
    withSdp(SDP + "m=video 443 TCP\r\n"), withSdp(SDP.replace("a=candidate:", "z=candidate:")),
    withSdp(SDP.replace("a=fingerprint:", "z=fingerprint:")), withSdp(SDP + SDP)]) {
    await expect(guest.join(bad)).rejects.toThrow(/complete Apex invite/);
    expect(guest.pc).toBeUndefined();
  }
});

it("uses gathered host candidates if the STUN request has not finished", async () => {
  vi.stubGlobal("RTCPeerConnection", class extends Peer { iceGatheringState = "gathering"; });
  const host = link(true), result = host.invite();
  await vi.advanceTimersByTimeAsync(5600);
  await expect(result).resolves.toMatch(/^APEX1\.I\./);
  vi.advanceTimersByTime(180000);
  expect(host.onClose).toHaveBeenCalledWith(expect.stringMatching(/expired/));
});

it("settles in-flight actions on cancellation even when the native offer never returns", async () => {
  vi.stubGlobal("RTCPeerConnection", class extends Peer { createOffer() { return new Promise(() => {}); } });
  const host = link();
  const pending = host.invite();
  host.close();
  await expect(pending).rejects.toThrow(/cancelled/);
  expect(host.onClose).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it("reports failed NAT traversal and stale events cannot reopen the channel", async () => {
  const host = link(), guest = link();
  await host.accept(await guest.join(await host.invite()));
  vi.advanceTimersByTime(30000);
  expect(host.onClose).toHaveBeenCalledWith(expect.stringMatching(/direct route/));
  host.channel.onopen();
  host.channel.onmessage({ data: "[42]" });
  host.channel.onclose();
  expect(host.onClose).toHaveBeenCalledOnce();
  expect(host.onMessage).not.toHaveBeenCalled();
  expect(host.onOpen).not.toHaveBeenCalled();
});

it("rejects a second or unreliable channel", async () => {
  const host = link(), guest = link();
  await guest.join(await host.invite());
  const other = guest.pc.createDataChannel(host.channel.label, { ordered: true, maxRetransmits: 0 });
  guest.pc.ondatachannel({ channel: other });
  expect(other.close).toHaveBeenCalledOnce();
  expect(guest.closed).toBe(true);
  host.pc.ondatachannel({ channel: other });
  expect(host.closed).toBe(true);
});

it("closes on malformed, binary, oversized or non-array traffic without delivering it", async () => {
  for (const payload of ["{}", "[", "null", new ArrayBuffer(8), JSON.stringify(["é".repeat(560)])]) {
    const { host, receive } = await racing();
    receive(payload);
    expect(host.closed).toBe(true);
    expect(host.onMessage).not.toHaveBeenCalled();
    expect(host.onClose).toHaveBeenCalledOnce();
  }
});

it("limits inbound and outbound bursts independently and rejects queue growth", async () => {
  const { host, receive } = await racing();
  for (let i = 0; i < 72; i++) {
    receive("[1]");
    expect(host.send([2])).toBe(true);
  }
  vi.advanceTimersByTime(10);
  receive("[1]");
  expect(host.onMessage).toHaveBeenCalledTimes(73);
  receive("[1]");
  expect(host.onMessage).toHaveBeenCalledTimes(73);
  expect(host.closed).toBe(true);

  const { host: blocked } = await racing();
  blocked.channel.bufferedAmount = 32768;
  expect(blocked.send([0])).toBe(false);
  expect(blocked.channel.send).not.toHaveBeenCalled();
  expect(blocked.closed).toBe(true);
});
