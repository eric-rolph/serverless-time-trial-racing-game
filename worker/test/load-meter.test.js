import { readFileSync, statSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BYTES, FILES, landFiles, LoadCurve, LoadEstimate, STEPS } from "../public/js/load-meter.js";

const PUBLIC = new URL("../public/", import.meta.url);
const read = (path) => readFileSync(new URL(path, PUBLIC), "utf8");
const app = read("js/app.js");

/** Loads a page with these real step times and returns [time, bar] pairs. `count` reports real progress inside the shader step. */
function visit(real, { count = false, ...options } = {}) {
  const estimate = new LoadEstimate(options), curve = new LoadCurve(), seen = [];
  let now = 0;
  const plan = () => curve.plan(now, ...estimate.left(now));
  for (const [id] of STEPS) {
    estimate.start(id, now); plan();
    for (const end = now + real[id], from = now; now < end; now += 10) {
      if (count && id === "shaders") { estimate.progress((now - from) / real[id]); plan(); }
      seen.push([now, curve.value(now)]);
    }
  }
  return { total: now, seen, worst: Math.max(...seen.map(([t, v]) => Math.abs(v - t / now))) };
}
const typical = (visitNumber, factor = 1) => Object.fromEntries(STEPS.map((s) => [s[0], s[visitNumber] * factor]));

/** Every module the game loads, with its size. */
function modules() {
  const sizes = new Map(), open = ["js/app.js"];
  while (open.length) {
    const path = open.pop();
    if (sizes.has(path)) continue;
    const code = read(path);
    sizes.set(path, Buffer.byteLength(code));
    for (const m of code.matchAll(/(?:^|\n)\s*(?:(?:import|export)\s[^;"']*?from\s*|import\s*)["'](\.[^"']+)["']/g)) {
      open.push(new URL(m[1], new URL(path, "http://x/")).pathname.slice(1));
    }
  }
  return sizes;
}

describe("when something goes wrong while loading", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });
  class ErrorEvent { constructor(message, filename = "http://game/js/app.js") { this.message = message; this.filename = filename; this.target = globalThis; } }
  async function page() {
    const listeners = {}, classes = new Set(), text = { textContent: "Building the paddock and landscape…", className: "info" }, status = { hidden: true };
    const bar = { style: {}, runs: 0, parentElement: { classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c) } }, animate() { bar.runs++; return { cancel() {}, finished: Promise.resolve() }; } };
    vi.stubGlobal("document", { hidden: false, querySelector: (s) => ({ "#loadBar i": bar, "#statusText": text, "#status": status })[s] });
    vi.stubGlobal("location", { origin: "http://game" });
    vi.stubGlobal("ErrorEvent", ErrorEvent);
    vi.stubGlobal("PerformanceObserver", class { observe() {} disconnect() {} });
    vi.stubGlobal("requestAnimationFrame", (f) => setTimeout(f, 0));
    vi.stubGlobal("addEventListener", (type, f) => { listeners[type] = f; });
    vi.stubGlobal("removeEventListener", (type, f) => { if (listeners[type] === f) delete listeners[type]; });
    vi.resetModules();
    const { loadMeter } = await import("../public/js/load-meter.js");
    return { loadMeter, listeners, classes, text, status, bar };
  }

  it("says so and stops, for an error and for a script that did not arrive", async () => {
    for (const [event, words] of [[new ErrorEvent("Uncaught RangeError: no memory"), /no memory.*reload/i], [{ target: { tagName: "SCRIPT" } }, /did not arrive.*reload/i]]) {
      const p = await page();
      p.listeners.error(event);
      expect(p.text.textContent).toMatch(words);
      expect(p.text.className).toBe("bad");
      expect(p.status.hidden).toBe(false);
      expect(p.classes.has("stopped")).toBe(true);
      const runs = p.bar.runs;
      p.loadMeter.progress(0.5);
      expect(p.bar.runs).toBe(runs);
    }
  });

  it("leaves strangers' errors alone, keeps an earlier message and goes on when the game does", async () => {
    const p = await page();
    for (const e of [new ErrorEvent("x", "chrome-extension://abc/a.js"), new ErrorEvent("ResizeObserver loop limit exceeded"), { target: { tagName: "IMG" } }]) p.listeners.error(e);
    expect(p.classes.size).toBe(0);
    p.text.textContent = "WebGL 2 is unavailable.";
    p.loadMeter.stop();
    p.listeners.error(new ErrorEvent("Error creating WebGL context."));
    expect(p.text.textContent).toBe("WebGL 2 is unavailable.");
    await p.loadMeter.start("track");
    expect(p.classes.has("stopped")).toBe(false);
    const runs = p.bar.runs;
    p.loadMeter.progress(0.5);
    expect(p.bar.runs).toBe(runs + 1);
    vi.stubGlobal("performance", { now: () => 5000, mark() {}, getEntriesByType: () => [] });
    await p.loadMeter.done();
    expect(p.listeners.error).toBeUndefined();
  });
});

describe("the loading bar", () => {
  it("moves with time on a first and on a later visit", () => {
    expect(visit(typical(1)).worst).toBeLessThan(0.02);
    expect(visit(typical(2), { again: true }).worst).toBeLessThan(0.02);
  });

  it("follows what this computer needed last time", () => {
    const own = { ...typical(2), car: 4000, land: 600, draw: 5000 };
    expect(visit(own, { again: true, last: own }).worst).toBeLessThan(0.02);
  });

  it("finds its pace on a slower and on a faster computer", () => {
    for (const factor of [0.5, 2, 3]) {
      const slow = { ...typical(1, factor), code: typical(1).code, data: typical(1).data, assets: typical(1).assets };
      expect(visit(slow, { count: true }).worst, `${factor} times the typical time`).toBeLessThan(0.15);
    }
  });

  it("stays honest when the shaders take five times as long as expected", () => {
    const real = { ...typical(1), shaders: 5 * typical(1).shaders };
    const { seen, worst, total } = visit(real, { count: true });
    expect(worst).toBeLessThan(0.3);
    // The complaint this bar answers: full after a few seconds, with most of the wait still to come
    expect(seen.find(([t]) => t >= total / 2)[1]).toBeLessThan(0.75);
  });

  it("never runs back, never stands still for long and is not full before the end", () => {
    for (const real of [typical(1), typical(1, 3), { ...typical(1), shaders: 40000 }, { ...typical(1), land: 9000 }]) {
      const { seen } = visit(real, { count: real.shaders === 40000 }); // the game always says how far the shaders are
      let moved = 0, still = 0;
      for (let i = 1; i < seen.length; i++) {
        expect(seen[i][1]).toBeGreaterThanOrEqual(seen[i - 1][1] - 1e-9);
        expect(seen[i][1]).toBeLessThan(0.99);
        if (seen[i][1] - seen[moved][1] > 1 / 380) moved = i; // one pixel
        still = Math.max(still, seen[i][0] - seen[moved][0]);
      }
      expect(still).toBeLessThan(2500);
    }
  });

  it("ignores a report that goes backwards or arrives for a finished step", () => {
    const e = new LoadEstimate();
    e.start("shaders", 0); e.progress(0.5); e.progress(0.2);
    expect(e.share).toBe(0.5);
    e.start("track", 10);
    expect(STEPS[e.step][0]).toBe("shaders");
  });

  it("is told about every step, in order", () => {
    const told = [...app.matchAll(/^\s*(?:await )?loading\("(\w+)", "/gm)].map((m) => m[1]);
    const order = STEPS.map((s) => s[0]).filter((id) => id !== "code"); // the browser loads the code by itself
    expect([...new Set(told)].sort()).toEqual([...order].sort());
    expect(app.indexOf("loadMeter.done()")).toBeGreaterThan(app.indexOf('loading("grid"'));
  });

  it("knows how much there is to download", () => {
    const sizes = modules();
    const code = [...sizes.values()].reduce((a, b) => a + b, 0);
    expect(sizes.size).toBeGreaterThan(40);
    expect(BYTES.code / code).toBeGreaterThan(0.9);
    expect(BYTES.code / code).toBeLessThan(1.1);
    for (const site of ["alpine", "eifel", "moab"]) {
      const assets = [...FILES, ...landFiles(site)].reduce((n, f) => n + statSync(new URL(f, PUBLIC)).size, 0);
      expect(BYTES.assets / assets, site).toBeGreaterThan(0.85);
      expect(BYTES.assets / assets, site).toBeLessThan(1.15);
    }
  });

  it("counts every file that the first step of the world asks for", () => {
    const names = (path, pattern) => [...read(path).matchAll(pattern)].map((m) => m[1]);
    const asked = [
      ...names("js/assets.js", /loadGLB\("\/(models\/[\w.]+)"\)/g),
      ...names("js/assets.js", /\["((?:tree|ground)_\w+)", (?:true|false), \d+\]/g).map((n) => `textures/${n}.webp`),
      ...names("js/trackside-tex.js", /^ {2}(\w+): \[\[/gm).map((n) => `textures/${n}.webp`),
      ...(read("js/assets.js").includes("loadSuitFolds(),") ? names("js/suit-folds.js", /FOLD_FILE = "\/([\w/.]+)"/g) : []),
    ];
    const land = landFiles("alpine").filter((f) => !f.includes("/land/"));
    expect(asked.sort()).toEqual([...FILES, ...land].sort());
  });

  it("is on the page before the game's code has arrived", () => {
    const html = read("index.html");
    expect(html).toContain('<div id="loadBar"><i></i></div>');
    const own = html.indexOf('src="js/load-meter.js"');
    expect(own).toBeGreaterThan(0);
    expect(own).toBeLessThan(html.indexOf('src="js/app.js"'));
  });

  it("does not wait for one large module to learn about the next", () => {
    const sizes = modules(), early = [...read("index.html").matchAll(/<link rel="modulepreload" href="([^"]+)">/g)].map((m) => m[1]);
    expect(early.filter((f) => !sizes.has(f))).toEqual([]); // no download the game has no use for
    expect([...sizes].filter(([f, size]) => size > 60_000 && !early.includes(f)).map(([f]) => f)).toEqual([]);
  });
});
