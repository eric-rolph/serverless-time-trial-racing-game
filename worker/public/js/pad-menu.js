// The menus with a controller: one frame on the page that the stick or the d-pad moves, A to press, left and right to
// change a slider or a list. It uses the page's own focus, so mouse, keys and controller always mean the same button.

// Text fields need a keyboard and are left out.
const PICK = "button, select, input:not([type=text]):not([type=search]):not([type=file]), summary, a[href]";
const seen = (el) => !el.disabled && el.getClientRects().length > 0;
const middle = ({ left, right, top, bottom }) => [(left + right) / 2, (top + bottom) / 2];

/** The next box from `from` in direction (dx, dy): the next row (or the same one), there the nearest. -1 where there is none. */
export function nextBox(from, boxes, dx, dy) {
  const [x, y] = middle(from);
  let best = -1, least = Infinity;
  boxes.forEach((box, i) => {
    const [bx, by] = middle(box);
    const along = dx ? (bx - x) * dx : (by - y) * dy;
    if (along < 4) return;
    // Boxes that share the row (or the column) have no distance to the side.
    const aside = dx ? Math.max(0, box.top - from.bottom + 1, from.top - box.bottom + 1) : Math.max(0, box.left - from.right + 1, from.left - box.right + 1);
    if (dx && aside > 0) return;
    const cost = along + 0.35 * aside + 0.05 * Math.abs(dx ? by - y : bx - x);
    if (cost < least) { least = cost; best = i; }
  });
  return best;
}

export class PadMenu {
  constructor(doc = document) {
    this.doc = doc;
    doc.addEventListener("pointerdown", () => this.mark(false), true);
    doc.addEventListener("keydown", () => this.mark(false), true);
  }

  mark(on) { this.doc.body.classList.toggle("pad-menu", on); }

  /** The element with the frame, if it lies inside `root`. What a mouse or a key pressed last does not count. */
  at(root) {
    const el = this.doc.activeElement;
    return el && this.doc.body.classList.contains("pad-menu") && root.contains(el) && el.matches(PICK) && seen(el) ? el : null;
  }

  take(el) {
    if (!el) return false;
    this.mark(true);
    el.focus({ preventScroll: true });
    el.scrollIntoView({ block: "nearest", inline: "nearest" });
    return true;
  }

  /** Moves the frame inside `root`, or changes the slider or list under it. `first`: where the frame begins. */
  move(root, dx, dy, first = null) {
    const now = this.at(root);
    if (!now) return this.take(first && seen(first) ? first : [...root.querySelectorAll(PICK)].find(seen));
    this.mark(true);
    if (dx && this.change(now, dx)) return true;
    const all = [...root.querySelectorAll(PICK)].filter((el) => el !== now && seen(el));
    // Up and down follow the settings column before crossing to adjacent controls.
    // At either end, or on a horizontal move, the whole menu remains available.
    const column = dy && now.closest("[data-pad-column]");
    const from = now.getBoundingClientRect();
    const nearest = items => items[nextBox(from, items.map(el => el.getBoundingClientRect()), dx, dy)];
    return this.take((column && nearest(all.filter(el => column.contains(el)))) || nearest(all));
  }

  change(el, dx) {
    if (el.type === "range" || el.type === "number") {
      const span = el.max !== "" && el.min !== "" ? el.max - el.min : 100, step = Number(el.step) || 1;
      el.value = String(Number(el.value) + dx * Math.max(step, Math.round(span / 20 / step) * step));
    } else if (el.tagName === "SELECT") {
      const to = el.selectedIndex + dx;
      if (to < 0 || to >= el.options.length) return true;
      el.selectedIndex = to;
    } else return false;
    for (const type of ["input", "change"]) el.dispatchEvent(new this.doc.defaultView.Event(type, { bubbles: true }));
    return true;
  }

  /** The A button. Sliders and lists answer to left and right instead. */
  press(root, first = null) {
    const el = this.at(root) ?? (first && seen(first) ? first : null);
    if (!el || el.tagName === "SELECT" || /^(range|number)$/.test(el.type)) return false;
    this.take(el);
    el.click();
    return true;
  }
}
