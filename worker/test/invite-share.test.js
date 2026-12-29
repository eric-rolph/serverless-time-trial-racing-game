import { it, expect, vi } from "vitest";
import { INVITE_ORIGIN, roomFromSearch, roomLink, inviteActions } from "../public/js/invite-share.js";
import { drawInvite } from "../public/js/invite-qr.js";

it("creates a clean room locator on the canonical game origin", () => {
  const expected = "https://sttr-referee.ericrolph.workers.dev/?room=RAC222";
  expect(roomLink("RAC222", INVITE_ORIGIN)).toBe(expected);
  for (const origin of ["http://127.0.0.1:8790", "https://example.org", INVITE_ORIGIN + "/?token=other"]) {
    expect(roomLink("RAC222", origin)).toBe("");
  }
  for (const code of ["ROOM22", "RAC222#old", "RAC2", null]) expect(roomLink(code, INVITE_ORIGIN)).toBe("");
  expect(roomFromSearch("?room=rac222")).toBe("RAC222");
  expect(roomFromSearch("?layout=gp")).toBeNull();
  for (const query of ["?room=A", "?room=RAſ222", "?room=", "?room=RAC222&room=RAC333", "?room=RAC222%23other"])
    expect(roomFromSearch(query)).toBe("");
});

it("leaves at least four white modules on every side at a whole-pixel scale", () => {
  const fillRect = vi.fn(), canvas = { getContext: () => ({ fillRect }) };
  drawInvite(canvas, roomLink("RAC222", INVITE_ORIGIN));
  const [white, ...ink] = fillRect.mock.calls;
  expect(white).toEqual([0, 0, canvas.width, canvas.height]);
  expect(canvas.height).toBe(canvas.width);
  const pitch = ink[0][2];
  expect(Number.isInteger(pitch) && pitch >= 4).toBe(true);
  expect(ink.length).toBeGreaterThan(300);
  for (const [x, y, width, height] of ink) {
    expect([x % pitch, y % pitch, width, height]).toEqual([0, 0, pitch, pitch]);
    expect(Math.min(x, y, canvas.width - x - pitch, canvas.height - y - pitch)).toBeGreaterThanOrEqual(pitch * 4);
  }
});

it("never reveals a cancelled link after a late clipboard denial", async () => {
  const write = Promise.withResolvers();
  vi.stubGlobal("navigator", { clipboard: { writeText: () => write.promise } });
  try {
    const copy = {}, qr = { setAttribute() {} }, share = {}, canvas = {}, status = vi.fn();
    const field = { select: vi.fn(), focus: vi.fn() };
    const show = inviteActions({ copy, qr, share, canvas, field, status });
    show(roomLink("RAC222", INVITE_ORIGIN));
    const copied = copy.onclick();
    show("");
    write.reject(new Error("Permission denied"));
    await copied;
    expect(field.value).toBe("");
    expect(field.select).not.toHaveBeenCalled();
    expect(status).not.toHaveBeenCalled();
    expect(copy.hidden && qr.hidden && share.hidden).toBe(true);
  } finally { vi.unstubAllGlobals(); }
});
