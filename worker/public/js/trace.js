// First passage through 640 equally spaced stations. Recording from the 400 Hz
// simulation rather than the render loop keeps the graph independent of FPS.
import { stationMetres } from "./corner-practice.js";

const BINS = 640;
export const TRACE_BINS = BINS;

export class DistanceTrace {
  constructor() {
    this.speed = new Float32Array(BINS + 1);
    this.brake = new Float32Array(BINS + 1);
    this.throttle = new Float32Array(BINS + 1);
    this.tick = new Uint32Array(BINS + 1);
    this.x = new Float32Array(BINS + 1);
    this.z = new Float32Array(BINS + 1);
    this.cursor = 0;
  }

  record(state, brake, finished, throttle = 0) {
    const index = finished ? BINS : Math.floor(state.lapProgress * BINS);
    const thrVal = Number.isFinite(throttle) ? throttle : 0;
    while (this.cursor < index && this.cursor < BINS) {
      const i = ++this.cursor;
      this.x[i] = state.pos?.[0] ?? 0;
      this.z[i] = state.pos?.[2] ?? 0;
      this.speed[i] = state.speed;
      this.brake[i] = brake;
      this.throttle[i] = thrVal;
      this.tick[i] = state.tick;
    }
  }
}

function hasSignal(arr) {
  if (!arr || arr.length <= BINS) return false;
  for (let i = 0; i <= BINS; i++) {
    if (arr[i] > 1e-4) return true;
  }
  return false;
}

function legendChip(text, swatchCss) {
  const el = document.createElement("em");
  el.style.cssText = "font-style:normal;display:inline-flex;align-items:center;gap:6px";
  const bar = document.createElement("i");
  bar.style.cssText = `display:inline-block;width:14px;height:3px;border-radius:1px;${swatchCss}`;
  el.append(bar, text);
  return el;
}

export function lapGraph(trace, reference, label, guide, gates = [], unit = "km/h") {
  const box = document.createElement("div");
  box.className = "analysis";
  const legend = document.createElement("div");
  legend.className = "legend";
  legend.style.flexWrap = "wrap";
  legend.style.rowGap = "4px";

  const canvas = document.createElement("canvas");
  const W = 1280;
  const H = 310;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");

  const hasRef = Boolean(reference?.speed && reference?.tick);
  const hasTraceThr = hasSignal(trace.throttle);
  const hasRefThr = hasRef && hasSignal(reference.throttle);
  const showThrottle = hasTraceThr || hasRefThr;

  const topSpeed = Math.max(1, ...trace.speed, ...(hasRef ? reference.speed : []));
  const ratio = unit === "mph" ? 2.236936 : 3.6;
  const displaySpeed = (v) => Math.round(v * ratio) + " " + unit;
  const xAt = (i) => (i * W) / BINS;

  // Vertical band layout (Speed + optional Shaded ΔTime + Pedals + T1..TN axis)
  const spdTop = 14;
  const spdBot = hasRef ? 142 : 194;
  const spdH = spdBot - spdTop;
  const deltaTop = 152;
  const deltaBot = 210;
  const deltaMid = (deltaTop + deltaBot) * 0.5;
  const deltaHalf = (deltaBot - deltaTop) * 0.5 - 4;
  const pedTop = hasRef ? 222 : 208;
  const pedBot = 282;
  const pedH = pedBot - pedTop;
  const axisY = 301;

  const speedY = (v) => spdBot - (v / topSpeed) * spdH;
  const pedalY = (v) => pedBot - Math.max(0, Math.min(1, v)) * pedH;

  // Precompute cumulative ΔTime curve (negative = player ahead / faster, positive = behind / slower)
  let deltaSeries = null;
  let deltaScale = 0.25;
  if (hasRef) {
    deltaSeries = new Float32Array(BINS + 1);
    let maxAbs = 0;
    for (let i = 0; i <= BINS; i++) {
      const d = (trace.tick[i] - reference.tick[i]) / 400;
      deltaSeries[i] = d;
      const a = Math.abs(d);
      if (a > maxAbs) maxAbs = a;
    }
    deltaScale = Math.max(0.25, maxAbs * 1.12);
  }
  const deltaY = (d) => deltaMid + Math.max(-1, Math.min(1, d / deltaScale)) * deltaHalf;

  // Precompute turn marker positions along X-axis
  const guideLen = Math.max(1, (guide?.distance?.length ?? 2) - 1);
  const turns = Array.isArray(guide?.turns) ? guide.turns : [];
  const turnMarkers = turns.map((t, idx) => ({
    number: idx + 1,
    startBin: Math.round((t.start / guideLen) * BINS),
    apexBin: Math.round((t.peakIdx / guideLen) * BINS),
    endBin: Math.round((t.end / guideLen) * BINS),
    x: (t.peakIdx / guideLen) * W,
  }));

  // Render static base chart onto an offscreen cache so hover/scrub cursor is instant
  const baseCanvas = document.createElement("canvas");
  baseCanvas.width = W;
  baseCanvas.height = H;
  const bctx = baseCanvas.getContext?.("2d") ?? ctx;

  const strokeSeries = (c, series, color, w, map, dashed = null) => {
    c.save();
    if (dashed) c.setLineDash(dashed);
    c.beginPath();
    for (let i = 0; i <= BINS; i++) {
      const px = xAt(i);
      const py = map(series[i]);
      if (i === 0) c.moveTo(px, py);
      else c.lineTo(px, py);
    }
    c.lineWidth = w;
    c.strokeStyle = color;
    c.stroke();
    c.restore();
  };

  const fillArea = (c, series, fillColor, baseY, map) => {
    c.save();
    c.beginPath();
    c.moveTo(xAt(0), baseY);
    for (let i = 0; i <= BINS; i++) c.lineTo(xAt(i), map(series[i]));
    c.lineTo(xAt(BINS), baseY);
    c.closePath();
    c.fillStyle = fillColor;
    c.fill();
    c.restore();
  };

  if (bctx) {
    // Subtle dark band dividers & horizontal gridlines
    bctx.fillStyle = "#070b15";
    bctx.fillRect(0, 0, W, H);

    // Sector gate vertical lines
    for (const g of gates ?? []) {
      bctx.fillStyle = "#ffffff28";
      bctx.fillRect((g / guideLen) * W, 0, 2, pedBot + 2);
    }

    // Apex subtle vertical hairlines + T1..TN axis ticks
    bctx.fillStyle = "rgba(255,255,255,0.09)";
    for (const tm of turnMarkers) {
      bctx.fillRect(Math.round(tm.x), spdTop, 1, pedBot - spdTop + 4);
    }

    // Band 1: Speed horizontal gridlines + right-edge scale labels
    bctx.strokeStyle = "rgba(255,255,255,0.08)";
    bctx.lineWidth = 1;
    bctx.font = '600 11px "JetBrains Mono", monospace';
    bctx.textAlign = "right";
    for (const frac of [0.25, 0.5, 0.75, 1]) {
      const gy = Math.round(speedY(topSpeed * frac)) + 0.5;
      bctx.beginPath();
      bctx.moveTo(0, gy);
      bctx.lineTo(W, gy);
      bctx.stroke();
      bctx.fillStyle = "rgba(209,217,232,0.45)";
      bctx.fillText(Math.round(topSpeed * frac * ratio) + " " + unit, W - 6, gy + 11);
    }
    bctx.textAlign = "left";
    bctx.fillStyle = "rgba(209,217,232,0.52)";
    bctx.fillText("SPEED", 8, spdTop + 11);

    if (hasRef) {
      strokeSeries(bctx, reference.speed, "#d1d9e8", 3.5, speedY, [11, 7]);
    }
    strokeSeries(bctx, trace.speed, "#59e1d6", 4.5, speedY);

    // Band 2: Shaded Cumulative ΔTime (emerald ahead / above center, coral behind / below center)
    if (hasRef && deltaSeries) {
      bctx.fillStyle = "rgba(255,255,255,0.025)";
      bctx.fillRect(0, deltaTop, W, deltaBot - deltaTop);
      bctx.save();
      bctx.setLineDash([5, 5]);
      bctx.strokeStyle = "rgba(255,255,255,0.22)";
      bctx.lineWidth = 1;
      bctx.beginPath();
      bctx.moveTo(0, deltaMid);
      bctx.lineTo(W, deltaMid);
      bctx.stroke();
      bctx.restore();

      // Emerald fill (ahead: delta < 0 -> y < deltaMid)
      bctx.save();
      bctx.beginPath();
      bctx.rect(0, deltaTop, W, deltaMid - deltaTop);
      bctx.clip();
      fillArea(bctx, deltaSeries, "rgba(55, 214, 122, 0.28)", deltaMid, deltaY);
      strokeSeries(bctx, deltaSeries, "#37d67a", 3, deltaY);
      bctx.restore();

      // Coral fill (behind: delta > 0 -> y > deltaMid)
      bctx.save();
      bctx.beginPath();
      bctx.rect(0, deltaMid, W, deltaBot - deltaMid);
      bctx.clip();
      fillArea(bctx, deltaSeries, "rgba(255, 89, 79, 0.28)", deltaMid, deltaY);
      strokeSeries(bctx, deltaSeries, "#ff594f", 3, deltaY);
      bctx.restore();

      bctx.font = '600 11px "JetBrains Mono", monospace';
      bctx.textAlign = "left";
      bctx.fillStyle = "rgba(209,217,232,0.52)";
      bctx.fillText("ΔTIME", 8, deltaTop + 12);
      bctx.textAlign = "right";
      bctx.fillStyle = "rgba(55,214,122,0.75)";
      bctx.fillText("-" + deltaScale.toFixed(2) + "s", W - 6, deltaTop + 11);
      bctx.fillStyle = "rgba(255,89,79,0.75)";
      bctx.fillText("+" + deltaScale.toFixed(2) + "s", W - 6, deltaBot - 3);
      bctx.textAlign = "left";
    }

    // Band 3: Pedals (Throttle emerald + Brake crimson)
    bctx.strokeStyle = "rgba(255,255,255,0.09)";
    bctx.lineWidth = 1;
    bctx.beginPath();
    bctx.moveTo(0, pedTop + 0.5); bctx.lineTo(W, pedTop + 0.5);
    bctx.moveTo(0, pedTop + pedH * 0.5); bctx.lineTo(W, pedTop + pedH * 0.5);
    bctx.moveTo(0, pedBot + 0.5); bctx.lineTo(W, pedBot + 0.5);
    bctx.stroke();

    bctx.font = '600 11px "JetBrains Mono", monospace';
    bctx.fillStyle = "rgba(209,217,232,0.52)";
    bctx.fillText(showThrottle ? "THR / BRK" : "BRAKE", 8, pedTop + 12);

    if (hasRefThr) {
      strokeSeries(bctx, reference.throttle, "rgba(110, 230, 160, 0.52)", 2.5, pedalY, [9, 6]);
    }
    if (hasRef) {
      strokeSeries(bctx, reference.brake, "rgba(255, 136, 126, 0.58)", 2.5, pedalY, [9, 6]);
    }
    if (hasTraceThr) {
      fillArea(bctx, trace.throttle, "rgba(55, 214, 122, 0.14)", pedBot, pedalY);
      strokeSeries(bctx, trace.throttle, "#37d67a", 3, pedalY);
    }
    fillArea(bctx, trace.brake, "rgba(255, 89, 79, 0.16)", pedBot, pedalY);
    strokeSeries(bctx, trace.brake, "#ff594f", 3.5, pedalY);

    // X-Axis T1..TN turn labels (with horizontal de-overlap)
    bctx.font = '700 12px "JetBrains Mono", monospace';
    bctx.textAlign = "center";
    let lastLabelX = -100;
    for (const tm of turnMarkers) {
      const lx = Math.max(16, Math.min(W - 16, tm.x));
      if (lx - lastLabelX < 28) continue;
      lastLabelX = lx;
      bctx.fillStyle = "#b7c5da";
      bctx.fillText("T" + tm.number, lx, axisY);
    }
    bctx.textAlign = "left";
  }

  const drawCursor = (i) => {
    if (!ctx) return;
    if (bctx !== ctx) {
      ctx.clearRect(0, 0, W, H);
      ctx.drawImage(baseCanvas, 0, 0);
    }
    const cx = xAt(i);
    ctx.save();
    ctx.strokeStyle = "rgba(255,255,255,0.65)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cx, 0);
    ctx.lineTo(cx, pedBot + 4);
    ctx.stroke();

    const dot = (y, fill) => {
      ctx.beginPath();
      ctx.arc(cx, y, 5, 0, Math.PI * 2);
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = "#070b15";
      ctx.stroke();
    };
    dot(speedY(trace.speed[i]), "#59e1d6");
    if (hasRef && deltaSeries) {
      const d = deltaSeries[i];
      dot(deltaY(d), d <= 0 ? "#37d67a" : "#ff594f");
    }
    if (hasTraceThr) dot(pedalY(trace.throttle[i]), "#37d67a");
    dot(pedalY(trace.brake[i]), "#ff594f");
    ctx.restore();
  };

  const bars = document.createElement("div");
  bars.className = "plot";
  const slider = document.createElement("input");
  slider.type = "range";
  slider.min = 0;
  slider.max = BINS;
  slider.step = 1;
  slider.setAttribute("aria-label", "Inspect lap by distance");
  const text = document.createElement("output");

  const nearestTurnTag = (i) => {
    for (let k = 0; k < turnMarkers.length; k++) {
      const tm = turnMarkers[k];
      if (i >= tm.startBin - 8 && i <= tm.endBin + 6) return "T" + tm.number + " · ";
    }
    return "";
  };

  const formatPoint = (data, i, includeThr) => {
    const thrPart = includeThr && data.throttle ? ` · Thr ${Math.round(100 * data.throttle[i])}%` : "";
    return `${displaySpeed(data.speed[i])}${thrPart} · Brk ${Math.round(100 * data.brake[i])}%`;
  };

  const render = () => {
    const i = Math.max(0, Math.min(BINS, Number(slider.value) | 0));
    drawCursor(i);
    let summary = nearestTurnTag(i) + Math.round(stationMetres(guide, i / BINS)) + " m";
    if (hasRef && deltaSeries) {
      const delta = deltaSeries[i];
      summary += "   Δt " + (delta > 0 ? "+" : "") + delta.toFixed(3) + " s";
    }
    text.textContent =
      summary +
      "    " +
      formatPoint(trace, i, hasTraceThr) +
      (hasRef ? "   vs   " + formatPoint(reference, i, hasRefThr) : "");
    slider.setAttribute("aria-valuetext", text.textContent);
  };

  // Preserve session.css legend selectors (span:first-child = Speed cyan, span:nth-child(2) = Brake red,
  // other span = dashed reference) while rendering Throttle & ΔTime with custom inline chips.
  const speedEl = document.createElement("span");
  const brakeEl = document.createElement("span");
  speedEl.textContent = "Speed";
  brakeEl.textContent = "Brake";
  legend.append(speedEl, brakeEl);
  if (showThrottle) {
    legend.append(legendChip("Throttle", "background:#37d67a"));
  }
  if (hasRef) {
    legend.append(legendChip("ΔTime", "background:linear-gradient(90deg,#37d67a 50%,#ff594f 50%)"));
    const target = document.createElement("span");
    target.textContent = label;
    legend.append(target);
  }

  slider.value = trace.speed.indexOf(Math.max(...trace.speed));
  slider.oninput = render;
  slider.addEventListener?.("pointermove", (e) => {
    if (e.pointerType === "touch") return;
    const rect = slider.getBoundingClientRect?.();
    if (!rect || rect.width <= 0) return;
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const next = Math.round(frac * BINS);
    if (next !== Number(slider.value)) {
      slider.value = String(next);
      render();
    }
  });
  render();
  bars.append(canvas, slider);
  box.append(legend, bars, text);
  return box;
}
