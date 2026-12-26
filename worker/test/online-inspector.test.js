import { afterEach, expect, it, vi } from "vitest";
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

it.each([0, 1])("keeps the controls under the correct driver when seat %i saves a review", seat => {
  const list = { replaceChildren: vi.fn(), selectedIndex: 1 };
  const host = fakeRow(), guest = fakeRow();
  const dom = { Host: host, Guest: guest, Inspector: {}, Incident: list, Frame: {}, Rewind: {}, ReviewExit: {},
    Compare: {}, Other: {}, Comparison: { removeAttribute: vi.fn() } };
  vi.stubGlobal("document", { getElementById: id => dom[id.slice("online".length)] });
  vi.stubGlobal("Option", class { constructor(label, value) { Object.assign(this, { label, value }); } });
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
