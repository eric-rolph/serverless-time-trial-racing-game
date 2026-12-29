// First passage through 640 equally spaced stations. Recording from the 400 Hz
// simulation rather than the render loop keeps the graph independent of FPS.
import { stationMetres } from "./corner-practice.js";
import { brakeContact, brakingSlipLevel, travelSlip } from "./wheel-contact.js";

const BINS = 640;
export const TRACE_BINS = BINS;
export const TRACE_STEER_SCALE = 127;
export const TRACE_G_SCALE = 25;
export const TRACE_LAT_OFF_SCALE = 10;

export class DistanceTrace {
  // Live debrief only. Cached graphs and replay references have no
  // 400 Hz confirmation channel and keep their sampled lock markers.
  #frontLocks;
  get frontLocks() { return this.#frontLocks; }

  constructor() {
    this.speed = new Float32Array(BINS + 1);
    this.brake = new Float32Array(BINS + 1);
    this.throttle = new Float32Array(BINS + 1);
    this.tick = new Uint32Array(BINS + 1);
    this.x = new Float32Array(BINS + 1);
    this.z = new Float32Array(BINS + 1);
    this.steer = new Int8Array(BINS + 1);       // scaled ±127 (steer in [-1, 1])
    this.gear = new Uint8Array(BINS + 1);       // 0..8 (0 = unavailable)
    this.latG = new Int8Array(BINS + 1);        // scaled ×25 (±5.08 G)
    this.lonG = new Int8Array(BINS + 1);        // scaled ×25 (±5.08 G)
    this.lockupMask = new Uint8Array(BINS + 1); // bit0..3 = wheel lockup mask
    this.latOffset = new Int8Array(BINS + 1);   // lateral offset in dm (±12.7 m)
    this.cursor = 0;
  }

  record(state, brake, finished, throttle = 0, extra = null) {
    const index = finished ? BINS : Math.floor(state.lapProgress * BINS);
    // A loaded front wheel can lock and start rolling again before
    // the next station. Preserve the event without moving a chart dot.
    if (Number.isInteger(extra?.frontLockTick) && index >= this.cursor && index < BINS) {
      this.#frontLocks ??= new Uint8Array(BINS);
      if (extra.frontLockTick === state.tick && state.tick > 0 && brake > 0 && (extra.lockupMask & 3))
        this.#frontLocks[index] = 1;
    }
    if (this.cursor >= index || this.cursor >= BINS) return;
    const thrVal = Number.isFinite(throttle) ? throttle : 0;
    let steerQ = 0;
    let gearQ = 0;
    let latGQ = 0;
    let lonGQ = 0;
    let lockMask = 0;
    let latOffQ = 0;

    if (extra !== null && typeof extra === "object") {
      if (Number.isFinite(extra.steer)) {
        steerQ = Math.max(-127, Math.min(127, Math.round(extra.steer * TRACE_STEER_SCALE)));
      }
      // Replayed commands don't tell us whether a shift was accepted.
      // Read the engaged gear after the step, only on new stations. The
      // live driver already provides the same value at the same tick.
      const gear = extra.gear ?? extra.sim?.gear?.();
      if (Number.isFinite(gear)) {
        gearQ = Math.max(0, Math.min(15, Math.round(gear)));
      }
      if (Number.isFinite(extra.latG)) {
        latGQ = Math.max(-127, Math.min(127, Math.round(extra.latG * TRACE_G_SCALE)));
      }
      if (Number.isFinite(extra.lonG)) {
        lonGQ = Math.max(-127, Math.min(127, Math.round(extra.lonG * TRACE_G_SCALE)));
      }
      if (Number.isFinite(extra.lockupMask)) {
        lockMask = extra.lockupMask & 0xff;
      } else if (extra.lockup) {
        lockMask = 0x0f;
      }
      if (Number.isFinite(extra.latOffset)) {
        latOffQ = Math.max(-127, Math.min(127, Math.round(extra.latOffset * TRACE_LAT_OFF_SCALE)));
      }
    } else if (Number.isFinite(extra)) {
      steerQ = Math.max(-127, Math.min(127, Math.round(extra * TRACE_STEER_SCALE)));
    }

    if (!Number.isFinite(extra?.lockupMask) && !lockMask && brake > 0 && state.speed * 3.6 >= 10 && state.wheels?.length >= 4) {
      const wheels = state.wheels;
      for (let w = 0; w < 4; w++) {
        const wh = wheels[w];
        const load = extra?.sim?.tireLoad?.(w) ?? wh?.load;
        const loaded = extra?.contacts == null ? brakeContact(wh, w, load, extra?.sim?.partFlags?.()) : extra.contacts & (1 << w);
        if (loaded && brakingSlipLevel(travelSlip(state, wh), extra?.wet, load) === 3) {
          lockMask |= (1 << w);
        }
      }
    }

    while (this.cursor < index && this.cursor < BINS) {
      const i = ++this.cursor;
      this.x[i] = state.pos?.[0] ?? 0;
      this.z[i] = state.pos?.[2] ?? 0;
      this.speed[i] = state.speed;
      this.brake[i] = brake;
      this.throttle[i] = thrVal;
      this.tick[i] = state.tick;
      this.steer[i] = steerQ;
      this.gear[i] = gearQ;
      this.latG[i] = latGQ;
      this.lonG[i] = lonGQ;
      this.lockupMask[i] = lockMask;
      this.latOffset[i] = latOffQ;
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

function hasSignedSignal(arr) {
  if (!arr || arr.length <= BINS) return false;
  for (let i = 0; i <= BINS; i++) {
    if (Math.abs(arr[i]) > 0) return true;
  }
  return false;
}

function hasMaskSignal(arr) {
  if (!arr || arr.length <= BINS) return false;
  for (let i = 0; i <= BINS; i++) {
    if ((arr[i] & 0x0f) !== 0) return true;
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

  const hasRef = Boolean(reference?.speed && reference?.tick);
  const hasTraceThr = hasSignal(trace.throttle);
  const hasRefThr = hasRef && hasSignal(reference.throttle);
  const showThrottle = hasTraceThr || hasRefThr;
  const hasTraceSteer = hasSignedSignal(trace.steer);
  const hasRefSteer = hasRef && hasSignedSignal(reference.steer);
  const showSteer = hasTraceSteer || hasRefSteer;
  const hasTraceGear = hasSignal(trace.gear);
  const hasRefGear = hasRef && hasSignal(reference.gear);
  const hasLockup = hasMaskSignal(trace.lockupMask);

  const canvas = document.createElement("canvas");
  const W = 1280;
  const H = showSteer ? 364 : 310;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");

  const topSpeed = Math.max(1, ...trace.speed, ...(hasRef ? reference.speed : []));
  const ratio = unit === "mph" ? 2.236936 : 3.6;
  const displaySpeed = (v) => Math.round(v * ratio) + " " + unit;
  const xAt = (i) => (i * W) / BINS;

  // Vertical band layout (Speed + optional Shaded ΔTime + Pedals + optional Steer + T1..TN axis)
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
  const steerTop = 292;
  const steerBot = 342;
  const steerMid = (steerTop + steerBot) * 0.5;
  const steerHalf = (steerBot - steerTop) * 0.5 - 4;
  const plotBot = showSteer ? steerBot : pedBot;
  const axisY = showSteer ? 357 : 301;

  const speedY = (v) => spdBot - (v / topSpeed) * spdH;
  const pedalY = (v) => pedBot - Math.max(0, Math.min(1, v)) * pedH;
  const steerY = (q) => steerMid - Math.max(-1, Math.min(1, q / TRACE_STEER_SCALE)) * steerHalf;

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
      bctx.fillRect((g / guideLen) * W, 0, 2, plotBot + 2);
    }

    // Apex subtle vertical hairlines + T1..TN axis ticks
    bctx.fillStyle = "rgba(255,255,255,0.09)";
    for (const tm of turnMarkers) {
      bctx.fillRect(Math.round(tm.x), spdTop, 1, plotBot - spdTop + 4);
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

    // Band 3: Pedals (Throttle emerald + Brake crimson + Coasting Gap amber wash + Lockup ticks)
    let hasCoastGaps = false;
    if (hasTraceThr) {
      let spanStart = -1;
      for (let i = 0; i <= BINS; i++) {
        const coasting = trace.speed[i] > 5 && trace.throttle[i] < 0.05 && trace.brake[i] < 0.05;
        if (coasting && spanStart < 0) {
          spanStart = i;
        } else if ((!coasting || i === BINS) && spanStart >= 0) {
          const spanEnd = coasting ? i : i - 1;
          if (spanEnd >= spanStart) {
            const x0 = xAt(spanStart);
            const wSpan = Math.max(2, xAt(spanEnd + 1) - x0);
            bctx.fillStyle = "rgba(255, 193, 90, 0.15)";
            bctx.fillRect(x0, pedTop, wSpan, pedH);
            bctx.fillStyle = "rgba(255, 193, 90, 0.58)";
            bctx.fillRect(x0, pedTop, wSpan, 2);
            hasCoastGaps = true;
          }
          spanStart = -1;
        }
      }
    }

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

    // Wheel-lockup warning ticks along pedal band top & brake curve
    if (hasLockup) {
      for (let i = 0; i <= BINS; i++) {
        if ((trace.lockupMask[i] & 0x0f) === 0) continue;
        const lx = xAt(i);
        bctx.fillStyle = "#ff9f1c";
        bctx.fillRect(lx - 1, pedTop, 2.5, 7);
        bctx.fillStyle = "#ff3b2e";
        bctx.fillRect(lx - 1, pedalY(trace.brake[i]) - 4, 2.5, 8);
      }
    }

    // Band 4: Steering-Angle Trace (optional when recorded)
    if (showSteer) {
      bctx.fillStyle = "rgba(255,255,255,0.02)";
      bctx.fillRect(0, steerTop, W, steerBot - steerTop);
      bctx.save();
      bctx.setLineDash?.([5, 5]);
      bctx.strokeStyle = "rgba(255,255,255,0.20)";
      bctx.lineWidth = 1;
      bctx.beginPath();
      bctx.moveTo(0, steerMid);
      bctx.lineTo(W, steerMid);
      bctx.stroke();
      bctx.restore();

      if (hasRefSteer) {
        strokeSeries(bctx, reference.steer, "rgba(122, 226, 255, 0.45)", 2, steerY, [8, 6]);
      }
      if (hasTraceSteer) {
        strokeSeries(bctx, trace.steer, "#78d5ff", 2.6, steerY);
      }
      bctx.font = '600 11px "JetBrains Mono", monospace';
      bctx.textAlign = "left";
      bctx.fillStyle = "rgba(209,217,232,0.52)";
      bctx.fillText("STEER", 8, steerTop + 12);
      bctx.textAlign = "right";
      bctx.fillStyle = "rgba(120,213,255,0.65)";
      bctx.fillText("L", W - 6, steerTop + 11);
      bctx.fillText("R", W - 6, steerBot - 3);
      bctx.textAlign = "left";
    }

    // Store coast detection flag for legend rendering below
    box._hasCoastGaps = hasCoastGaps;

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
    ctx.lineTo(cx, plotBot + 4);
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
    dot(pedalY(trace.brake[i]), (trace.lockupMask?.[i] & 0x0f) ? "#ff9f1c" : "#ff594f");
    if (hasTraceSteer) dot(steerY(trace.steer[i]), "#78d5ff");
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

  const formatPoint = (data, i, includeThr, includeGear, includeSteer, includeLock) => {
    const gearPart = includeGear && data.gear?.[i] > 0 ? ` · G${data.gear[i]}` : "";
    const thrPart = includeThr && data.throttle ? ` · Thr ${Math.round(100 * data.throttle[i])}%` : "";
    const brkPart = ` · Brk ${Math.round(100 * data.brake[i])}%`;
    let strPart = "";
    if (includeSteer && data.steer) {
      const pct = Math.round((data.steer[i] / TRACE_STEER_SCALE) * 100);
      strPart = ` · Str ${pct > 0 ? "+" : ""}${pct}%`;
    }
    const lockPart = includeLock && (data.lockupMask?.[i] & 0x0f) ? " · LOCK" : "";
    return `${displaySpeed(data.speed[i])}${gearPart}${thrPart}${brkPart}${strPart}${lockPart}`;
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
      formatPoint(trace, i, hasTraceThr, hasTraceGear, hasTraceSteer, hasLockup) +
      (hasRef ? "   vs   " + formatPoint(reference, i, hasRefThr, hasRefGear, hasRefSteer, false) : "");
    slider.setAttribute("aria-valuetext", text.textContent);
  };

  // Preserve session.css legend selectors (span:first-child = Speed cyan, span:nth-child(2) = Brake red,
  // other span = dashed reference) while rendering Throttle, Steer, Coast, Lockup & ΔTime with custom inline chips.
  const speedEl = document.createElement("span");
  const brakeEl = document.createElement("span");
  speedEl.textContent = "Speed";
  brakeEl.textContent = "Brake";
  legend.append(speedEl, brakeEl);
  if (showThrottle) {
    legend.append(legendChip("Throttle", "background:#37d67a"));
  }
  if (showSteer) {
    legend.append(legendChip("Steer", "background:#78d5ff"));
  }
  if (box._hasCoastGaps) {
    legend.append(legendChip("Coast", "background:rgba(255,193,90,0.75)"));
  }
  if (hasLockup) {
    legend.append(legendChip("Lockup", "background:#ff9f1c"));
  }
  if (hasRef) {
    legend.append(legendChip("ΔTime", "background:linear-gradient(90deg,#37d67a 50%,#ff594f 50%)"));
    const target = document.createElement("span");
    target.textContent = label;
    legend.append(target);
  }

  slider.value = trace.speed.indexOf(Math.max(...trace.speed));
  slider.oninput = render;
  const scrubAtClientX = (el, e) => {
    if (e.pointerType === "touch") return;
    const rect = el.getBoundingClientRect?.();
    if (!rect || rect.width <= 0) return;
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const next = Math.round(frac * BINS);
    if (next !== Number(slider.value)) {
      slider.value = String(next);
      render();
    }
  };
  slider.addEventListener?.("pointermove", (e) => scrubAtClientX(slider, e));
  canvas.addEventListener?.("pointermove", (e) => scrubAtClientX(canvas, e));
  render();
  bars.append(canvas, slider);
  box.append(legend, bars, text);
  return box;
}
