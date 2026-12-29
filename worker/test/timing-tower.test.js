import { expect, it } from "vitest";
import { orders, towerScript } from "../../tools/timing-tower-fixture.mjs";

function tower(cam = "tv") {
  // Deliberately omit layout measurement. Updating the order must not need
  // the old screen coordinates, even if some rows were hidden on mobile.
  const element = () => {
    const classes = new Set();
    return {
      children: [], dataset: {}, style: {}, classes,
      classList: { toggle: (key, on) => on ? classes.add(key) : classes.delete(key) },
      append(...nodes) { this.children.push(...nodes); },
      appendChild(node) { this.append(node); },
      replaceChildren(fragment) { this.children = fragment.children; },
    };
  };
  const nodes = {};
  const document = { body: { dataset: { cam } }, createElement: element, createDocumentFragment: element,
    getElementById: id => nodes[id] ??= element() };
  return { render: new Function("document", towerScript())(document), nodes };
}

it.each(["tv", "drone"])("keeps positions, gaps, %s focus and driver identities together through rapid swaps", (cam) => {
  const { render, nodes } = tower(cam);
  const identity = new Map();
  for (const [i, order] of orders.entries()) {
    render(order, 1000 + 140 * i);
    const codes = order.split(" ");
    expect(nodes.rtPosBig.textContent).toBe("P" + (codes.indexOf("YOU") + 1));
    expect(nodes.rtList.children).toHaveLength(codes.length);
    for (const [rank, li] of nodes.rtList.children.entries()) {
      const code = codes[rank], field = name => li.children.find(el => el.className === name).textContent;
      expect(field("rtP")).toBe(String(rank + 1));
      expect(field("rtCode")).toBe(code);
      expect(field("rtGap")).toBe(rank ? "+0.2s" : "LEAD");
      expect(li.classes.has("you")).toBe(code === "YOU");
      expect(li.classes.has("tv-focus")).toBe(code === "MOR");
      expect(li.dataset.key).toBe(code === "YOU" ? "__player__" : code);
      if (identity.has(code)) expect(li).toBe(identity.get(code));
      identity.set(code, li);
    }
  }
  const gains = () => [...identity.keys()].filter(code => identity.get(code).classes.has("ov-flash"));
  expect(gains()).toEqual(["MOR", "YOU"]);
  render(orders.at(-1), 1840, "ldr");
  expect(gains()).toEqual([]);
  expect(identity.get("YOU").children.find(el => el.className === "rtGap").textContent).toBe("+0.8s");
});

it("leaves the focus highlight off in the driving view", () => {
  const { render, nodes } = tower("chase");
  render(orders[0], 1000);
  expect(nodes.rtList.children.some(li => li.classes.has("tv-focus"))).toBe(false);
});

it("does not count a restart as an overtake or carry a gain onto the new grid", () => {
  const { render, nodes } = tower();
  const gains = () => nodes.rtList.children.filter(li => li.classes.has("ov-flash")).map(li => li.dataset.key);
  render("BRE BEL SAT FRA MOR YOU", 1000);
  render("BRE SAT BEL FRA MOR YOU", 1140);
  expect(gains()).toEqual(["SAT"]);
  render("BRE SAT YOU BEL", 1280, "int", "grid_lights");
  expect(gains()).toEqual([]);
  render("BRE SAT YOU BEL", 1420);
  expect(gains()).toEqual([]);
  render("BRE YOU SAT BEL", 1560);
  expect(gains()).toEqual(["__player__"]);
});
