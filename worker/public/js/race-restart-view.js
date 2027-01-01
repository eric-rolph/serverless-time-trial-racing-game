// The page between a red flag and the new start: where the player lines up, and on which tyres.
import { hasKind, shelfWords } from "./tyre-sets.js";

const NAME = { S: "Soft", M: "Medium", H: "Hard", W: "Wet" };
const el = (tag, set = {}, ...kids) => { const e = Object.assign(document.createElement(tag), set); e.append(...kids); return e; };

/** What he can have: [{ kind, name, note }]. `kind` "" keeps the tyres that are on the car, worn by `wear`. */
export function restartTyres(race, wear) {
  const left = `${Math.round(100 * (1 - Math.min(1, wear)))} % left`, out = [{ kind: "", name: "Keep these", note: `${NAME[race.wet ? "W" : race.playerCompound]}, ${left}` }];
  for (const kind of race.wet ? ["W"] : ["S", "M", "H"]) {
    if (!race.playerShelf || hasKind(race.playerShelf, kind)) out.push({ kind, name: NAME[kind], note: race.playerShelf ? shelfWords(race.playerShelf, kind) : "new" });
  }
  return out;
}

export class RestartPage {
  constructor() { this.dialog = null; }
  get open() { return Boolean(this.dialog?.open); }

  /** Resolves with the kind he wants, "" to keep his set, or null to end the race here. */
  ask({ lap, laps, place, wet }, tyres, best = "") {
    const list = el("div", { className: "restartTyres" }), go = el("button", { type: "button", className: "primary", textContent: "To the grid" }), stop = el("button", { type: "button", textContent: "End the race here" });
    let want = tyres.some((t) => t.kind === best) ? best : "";
    for (const t of tyres) {
      const b = el("button", { type: "button" }, el("strong", { textContent: t.name }), el("small", { textContent: t.note }));
      b.dataset.comp = t.kind;
      b.setAttribute("aria-pressed", String(t.kind === want));
      b.onclick = () => { want = t.kind; for (const o of list.children) o.setAttribute("aria-pressed", String(o === b)); };
      list.append(b);
    }
    list.setAttribute("role", "group");
    list.setAttribute("aria-label", "Tyres for the new start");
    this.dialog?.remove();
    const d = this.dialog = el("dialog", { className: "panel", id: "restartPage" },
      el("h2", { id: "restartTitle", textContent: "Red flag" }),
      el("p", { textContent: `The race starts again in lap ${lap} of ${laps}. You line up in place ${place}, with a repaired car.${wet ? " The safety car leads the first lap." : ""}` }),
      el("h3", { textContent: "Tyres. The change is free, and no stop" }), list, el("div", { className: "actions" }, go, stop));
    d.setAttribute("aria-labelledby", "restartTitle");
    document.body.append(d);
    d.showModal();
    go.focus();
    return new Promise((done) => {
      const end = (v) => { d.close(); d.remove(); done(v); };
      go.onclick = () => end(want);
      stop.onclick = () => end(null);
      d.oncancel = (e) => e.preventDefault();
    });
  }
}
