import { afterEach, expect, it, vi } from "vitest";
import log from "./fixtures/club-race-v1.json";
import { inspector } from "../public/js/online-inspector.js";

afterEach(() => vi.unstubAllGlobals());

function fakeRow() {
  const button = {
    getAttribute(key) { return this[key]; },
    setAttribute(key, value) { this[key] = value; },
  };
  const spans = Array.from({ length: 3 }, () => ({ style: { setProperty: vi.fn() } }));
  button.parentElement = { children: [button, ...spans] };
  return button;
}

function panel() {
  const list = { replaceChildren: vi.fn(), selectedIndex: 1 };
  const host = fakeRow(), guest = fakeRow();
  const dom = { Host: host, Guest: guest, Inspector: {}, Incident: list, Frame: {}, Rewind: {}, ReviewExit: {},
    Compare: {}, Other: {}, Comparison: { removeAttribute: vi.fn(), setAttribute: vi.fn() } };
  vi.stubGlobal("document", { getElementById: id => dom[id.slice("online".length)] });
  vi.stubGlobal("Option", class { constructor(label, value) { Object.assign(this, { label, value }); } });
  return { list, host, guest, dom };
}

it.each([0, 1])("keeps the controls under the correct driver when seat %i saves a review", seat => {
  const { list, host, guest, dom } = panel();
  const drivingAt = vi.fn(() => ({ requested: [
    { steer: -16384, throttle: 65535, brake: 0 },
    { steer: 32767, throttle: 0, brake: 16384 },
  ], applied: null }));
  const view = { timeSec: 0, review: {
    log: { seat, tick: 4000, rtt: 40, stalls: 1 }, drivingAt,
    incidents: [{ kind: "Contact", tick: 731, seats: [0, 1] }],
  } };
  const focus = vi.fn(), jump = vi.fn(t => { view.timeSec = t; });
  const ui = inspector(view, { jump, focus, close: vi.fn() });
  list.onchange();
  expect(jump).toHaveBeenCalledWith(731 / 400, false);
  expect(focus).toHaveBeenCalledWith(seat - 1);
  ui.update(seat - 1);
  expect(drivingAt).toHaveBeenCalledWith(731);
  const displayed = btn => btn.parentElement.children.slice(1).map(el => el.textContent);
  expect(displayed(host)).toEqual(["R 50%", "100%", "0%"]);
  expect(displayed(guest)).toEqual(["L 100%", "0%", "25%"]);
  guest.onclick();
  const guestIndex = seat === 1 ? -1 : 0;
  expect(focus).toHaveBeenLastCalledWith(guestIndex);
  ui.update(guestIndex);
  expect(guest["aria-pressed"]).toBe("true");
  expect(host["aria-pressed"]).toBe("false");
  expect(drivingAt).toHaveBeenCalledTimes(1);
  expect(guest.parentElement.children[3].style.setProperty).toHaveBeenCalledWith("--level", "25%");
  dom.Rewind.onclick();
  expect(jump).toHaveBeenLastCalledWith(0, true);
  ui.hide();
  expect(host.onclick).toBeNull();
  expect(list.onchange).toBeNull();
  expect(dom.Compare.onclick).toBeNull();
  expect(dom.Other.onchange).toBeNull();
  expect(dom.Comparison.textContent).toBe("");
  expect(dom.Inspector.hidden).toBe(true);
});

function compareFixture(rebuildReview) {
  const { dom, list } = panel();
  const { seat, incidents } = log;
  const original = { log, incidents, hasPoseAt: () => false };
  const view = { timeSec: 0, review: original, recording: original };
  const ui = inspector(view, { rebuildReview, jump: vi.fn(), focus: vi.fn(), close: vi.fn() });
  const compare = (tick, extra) => {
    const marks = [...incidents.filter(m => m.kind !== "Marked"), { tick, kind: "Marked", seats: [1 - seat] }];
    const file = { ...log, seat: 1 - seat, incidents: marks.sort((a, b) => a.tick - b.tick), ...extra };
    dom.Other.files = [new Blob([JSON.stringify(file)])];
    return dom.Other.onchange();
  };
  return { dom, ui, list, compare, view, original };
}

it("uses the verified local recording for a comparison and reuses existing poses", async () => {
  const ready = { log, hasPoseAt: tick => tick === 333 };
  const rebuild = vi.fn(async () => ready);
  const { dom, list, compare, view, original } = compareFixture(rebuild);
  await compare(333, { stamp: "different" });
  expect(rebuild).not.toHaveBeenCalled();
  expect(view.recording).toBe(original);
  await compare(333);
  expect(rebuild.mock.calls[0][0]).toBe(log);
  expect(rebuild.mock.calls[0][1].extraTicks).toEqual([333]);
  expect(view.recording).toBe(ready);
  expect(view.review).toBe(ready);
  expect(list.replaceChildren.mock.lastCall.some(o => o.value === "333")).toBe(true);
  expect(dom.Comparison.textContent).toMatch(/1 mark added/);
  await compare(333);
  expect(rebuild).toHaveBeenCalledTimes(1);
});

it("ignores abandoned builds after a new comparison, a failure or closing the review", async () => {
  const tasks = [];
  const rebuild = vi.fn((_, options) => new Promise((resolve, reject) => tasks.push({ ...options, resolve, reject })));
  const { dom, ui, compare, view, original } = compareFixture(rebuild);
  const first = compare(111);
  await vi.waitFor(() => expect(tasks).toHaveLength(1));
  tasks[0].onProgress(0.25);
  expect(dom.Comparison.textContent).toMatch(/25%/);
  const second = compare(222);
  expect(tasks[0].signal.aborted).toBe(true);
  tasks[0].resolve({ stale: true });
  await first;
  await vi.waitFor(() => expect(tasks).toHaveLength(2));
  tasks[1].reject(Error("Could not verify the grid."));
  await second;
  expect(dom.Comparison.textContent).toMatch(/grid/);
  expect(view.recording).toBe(original);
  const third = compare(333);
  await vi.waitFor(() => expect(tasks).toHaveLength(3));
  ui.hide();
  tasks[2].onProgress(1);
  tasks[2].resolve({ late: true });
  await third;
  expect(tasks[2].signal.aborted).toBe(true);
  expect(dom.Comparison.textContent).toBe("");
  expect(view.review).toBe(original);
  expect(view.recording).toBe(original);
});
