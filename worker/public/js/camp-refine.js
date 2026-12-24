/**
 * camp-refine.js: the detailed camp models are built beside the game, in a worker, nearest place first, and swapped in between two pictures.
 * Whatever goes wrong, a place that did not get its detailed models keeps the plain ones it started with.
 */
/** The things camp-life.js moves about: it says how many of each it wants, and gets better shapes for them when there are any. */
export const fineThings = {
  counts: null, take: null, made: null,
  want(counts, take) { this.counts = counts; this.take = take; if (this.made) take(this.made); },
  forget(take) { if (this.take === take) this.take = null; },
  give(made) { this.made = made; this.take?.(made); },
};

export function refineVenues(venues, eye, own) {
  const todo = [...venues.values()].filter((V) => V.near && V.big), ready = [], self = { left: todo.length, failed: 0, step };
  let worker = null, tried = false;
  const next = () => {
    if (fineThings.counts && !fineThings.made && !tried) { // the food first: that is what people look at
      tried = true; self.left++;
      worker.onmessage = ({ data }) => { self.left--; if (data.error) { self.failed++; self.why = data.error; } else fineThings.give(data); next(); };
      worker.postMessage({ things: fineThings.counts }); return;
    }
    if (!todo.length) { worker.terminate(); return; }
    let best = 0, d = 1e18;
    todo.forEach((V, i) => { const e = Math.hypot(V.center.x - eye.x, V.center.z - eye.z) + (V.key.includes("park") ? 60 : 0); if (e < d) { d = e; best = i; } });
    const V = todo.splice(best, 1)[0];
    worker.onmessage = ({ data }) => { if (data.error) { self.failed++; self.left--; self.why = data.error; } else ready.push([V, data]); next(); };
    worker.postMessage(V.objs.map((o) => ({
      tag: o.tag, w: o.w, h: o.h, d: o.d, variant: o.variant, opt: o.opt, seed: o.it.seed, row: o.row, tints: o.tints, plain: o.tpl.parts,
      // what has no detailed version goes along as it is
      model: own.has(o.tag) ? null : o.tag === "rope" ? o.tpl : undefined,
    })));
  };
  /** Once per picture: at most one mesh, since the graphics card has to take it in. It is drawn at once, wherever it stands: else several would go there together when a corner brings them into view. */
  let fresh = null;
  function step() {
    if (fresh) { fresh.frustumCulled = true; fresh = null; }
    const job = ready[0]; if (!job) return;
    const [V, made] = job, which = made.big ? "big" : "small";
    if (made[which] && V[which]) { const old = V[which].geometry; V[which].geometry = V.geometry(made[which]); old.dispose(); fresh = V[which]; fresh.frustumCulled = false; }
    made[which] = null;
    if (!made.big && !made.small) { ready.shift(); self.left--; }
  }
  worker = new Worker(new URL("./camp-worker.js", import.meta.url), { type: "module", name: "camp models" });
  worker.onerror = (e) => { self.why = e.message; worker.terminate(); self.failed += 1 + todo.length; self.left = ready.length; todo.length = 0; };
  next();
  return self;
}
