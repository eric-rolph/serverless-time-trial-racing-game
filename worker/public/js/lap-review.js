// Where on the circuit a lap won and lost its time, as a map that can be read at a glance.
// The colour says how much, and so does the width of the line: nobody has to tell red from green.
import { TICK_RATE } from "./sim.js";

const svgNS = "http://www.w3.org/2000/svg";
const make = (tag, attrs) => { const n = document.createElementNS(svgNS, tag); for (const k in attrs) n.setAttribute(k, attrs[k]); return n; };

/** Seconds lost (+) or won (-) on each of `count` equal pieces of the lap. */
export function lossAlong(lap, reference, count) {
  const out = new Float32Array(count);
  if (!lap?.tick || !reference?.tick) return out;
  const bins = lap.tick.length - 1;
  let before = 0;
  for (let k = 0; k < count; k++) {
    const at = Math.round(bins * (k + 1) / count), gap = (lap.tick[at] - reference.tick[at]) / TICK_RATE;
    out[k] = gap - before;
    before = gap;
  }
  return out;
}

/**
 * One word for each piece: "lost3" (the worst places) to "lost1", "even", or "won".
 * Measured against the worst place of this lap, so that a slow lap is not simply red from start to finish.
 */
export function lossLevels(loss) {
  const n = loss.length, calm = new Float32Array(n);
  for (let i = 0; i < n; i++) calm[i] = (loss[Math.max(0, i - 1)] + 2 * loss[i] + loss[Math.min(n - 1, i + 1)]) / 4;
  let worst = 0.02;
  for (const v of calm) worst = Math.max(worst, v);
  return Array.from(calm, (v) => (v >= 0.6 * worst ? "lost3" : v >= 0.35 * worst ? "lost2" : v >= 0.18 * worst ? "lost1" : v <= -0.01 ? "won" : "even"));
}

/** Neighbouring pieces of the same kind as one stretch: [{ level, from, to }] in stations of the centre line. */
export function stretches(levels, stations) {
  const out = [], at = (k) => Math.round(stations * k / levels.length);
  levels.forEach((level, k) => {
    const last = out[out.length - 1];
    if (last?.level === level) last.to = at(k + 1);
    else out.push({ level, from: at(k), to: at(k + 1) });
  });
  return out;
}

/** Fills an svg with the map. Returns { point(fraction or -1), turn(index or -1) }. */
export function drawLapMap(svg, shape, lap, reference) {
  const { points, path, guide, width, height } = shape, n = points.length;
  const loop = [...points, points[0]], piece = (from, to) => path(loop.slice(from, Math.min(n, to) + 1));
  const pad = 14, u = Math.max(width, height * 1.45) / 260; // the same line widths on a long and on a square circuit
  svg.setAttribute("viewBox", `${-pad} ${-pad} ${width + 2 * pad} ${height + 2 * pad}`);
  svg.style.setProperty("--u", u.toFixed(3));
  const nodes = [make("path", { d: path(points) + "Z", class: "bed" })];
  const parts = stretches(lossLevels(lossAlong(lap, reference, Math.min(120, n))), n);
  // The worst last, so that they lie on top
  for (const level of ["even", "won", "lost1", "lost2", "lost3"]) {
    for (const s of parts) if (s.level === level) nodes.push(make("path", { d: piece(s.from, s.to), class: level }));
  }
  const focus = make("path", { class: "focus" }), start = make("circle", { cx: points[0][0], cy: points[0][1], r: 4.5 * u, class: "start" });
  const label = make("text", { style: `font-size:${(17 * u).toFixed(1)}px;stroke-width:${(5 * u).toFixed(1)}px` }), dot = make("circle", { r: 7 * u, class: "at" });
  dot.setAttribute("visibility", "hidden");
  svg.replaceChildren(...nodes, focus, start, label, dot);
  return {
    point(f) {
      if (!(f >= 0)) return dot.setAttribute("visibility", "hidden");
      const [x, y] = points[Math.min(n - 1, Math.round(f * (n - 1)))];
      dot.setAttribute("cx", x); dot.setAttribute("cy", y);
      dot.setAttribute("visibility", "visible");
    },
    turn(index) {
      const t = guide.turns[index];
      focus.setAttribute("d", t ? piece(t.start, t.end) : "");
      label.textContent = t ? `T${index + 1}` : "";
      if (!t) return;
      const [x, y] = points[t.peakIdx], dx = x - width / 2, dy = y - height / 2, far = Math.hypot(dx, dy) || 1; // outside of the loop, away from its middle
      label.setAttribute("x", Math.max(-14 * u, Math.min(width + 14 * u, x + 26 * u * dx / far)).toFixed(1));
      label.setAttribute("y", Math.max(6 * u, Math.min(height + 8, y + 22 * u * dy / far + 6 * u)).toFixed(1));
    },
  };
}
