import { afterEach, describe, expect, it, vi } from "vitest";
import { nextBox, PadMenu } from "../public/js/pad-menu.js";

const box = (left, top, width = 100, height = 40) => ({ left, top, right: left + width, bottom: top + height });
/** Just enough of a page: elements with a place, one of them with the focus. */
function page(...els) {
  const classes = new Set(), doc = {
    activeElement: null, defaultView: { Event }, addEventListener: vi.fn(),
    body: { classList: { toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)), contains: (c) => classes.has(c) } },
  };
  for (const el of els) Object.assign(el, {
    matches: () => true, closest: () => null, getClientRects: () => (el.gone ? [] : [1]), getBoundingClientRect: () => el.box, scrollIntoView: vi.fn(),
    focus() { doc.activeElement = el; }, click: vi.fn(), dispatchEvent: vi.fn(),
  });
  return { doc, menu: new PadMenu(doc), root: { contains: (el) => els.includes(el), querySelectorAll: () => els } };
}
afterEach(() => vi.restoreAllMocks());

describe("Menus with a controller", () => {
  it("goes to the neighbour in the direction of the stick", () => {
    const here = box(0, 0), boxes = [box(110, 0), box(220, 0), box(0, 50), box(400, 45)];
    expect(nextBox(here, boxes, 1, 0)).toBe(0);
    expect(nextBox(here, boxes, 0, 1)).toBe(2);
    expect(nextBox(here, boxes, -1, 0)).toBe(-1);
    expect(nextBox(here, boxes, 0, -1)).toBe(-1);
  });
  it("starts at the wanted button, moves on, and presses what has the frame", () => {
    const a = { box: box(0, 0) }, b = { box: box(0, 50) }, off = { box: box(0, 100), disabled: true }, c = { box: box(0, 150) }, { doc, menu, root } = page(a, b, off, c);
    menu.move(root, 0, 1, b);
    expect(doc.activeElement).toBe(b);
    menu.move(root, 0, 1, b);
    expect(doc.activeElement).toBe(c);
    expect(menu.press(root)).toBe(true);
    expect(c.click).toHaveBeenCalledOnce();
  });
  it("goes down the settings column, then out to the footer, with sideways access to paint", () => {
    const format = { box: box(120, 0) }, paint = { box: box(0, 10) };
    const rules = { box: box(120, 50) }, drive = { box: box(120, 100) };
    const { doc, menu, root } = page(format, paint, rules, drive);
    const column = { contains: el => el === format || el === rules };
    format.closest = rules.closest = selector => selector === "[data-pad-column]" ? column : null;
    menu.take(format);
    menu.move(root, 0, 1);
    expect(doc.activeElement).toBe(rules);
    menu.move(root, 0, 1);
    expect(doc.activeElement).toBe(drive);
    menu.take(format);
    menu.move(root, -1, 0);
    expect(doc.activeElement).toBe(paint);
  });
  it("presses the main button, not what a mouse pressed last", () => {
    const tab = { box: box(0, 0) }, go = { box: box(0, 50) }, { doc, menu, root } = page(tab, go);
    tab.focus();
    expect(menu.press(root, go)).toBe(true);
    expect(tab.click).not.toHaveBeenCalled();
    expect(go.click).toHaveBeenCalledOnce();
    expect(doc.activeElement).toBe(go);
  });
  it("changes sliders and lists with left and right, and tells the page", () => {
    const slider = { box: box(0, 0), type: "range", min: "0", max: "100", step: "1", value: "50" };
    const list = { box: box(0, 50), tagName: "SELECT", selectedIndex: 0, options: [1, 2] }, { menu, root } = page(slider, list);
    menu.move(root, 0, 1);
    menu.move(root, 1, 0);
    expect(slider.value).toBe("55");
    expect(slider.dispatchEvent.mock.calls.map(([e]) => e.type)).toEqual(["input", "change"]);
    menu.move(root, 0, 1);
    menu.move(root, 1, 0);
    menu.move(root, 1, 0);
    expect(list.selectedIndex).toBe(1);
  });
});
