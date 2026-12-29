import { fmtMs } from "./lap.js";
import { TICK_RATE } from "./sim.js";
import { cornerSplits } from "./replay.js";
import { stationMetres } from "./corner-practice.js";
import { adviceFor, plannedReference, turnFacts, turnTimes } from "./lap-advice.js";
import { resultView } from "./result-view.js";

const $ = id => document.getElementById(id);
const clock = tick => fmtMs(Math.round(tick * 1000 / TICK_RATE));

function findBrakeOnsetBin(brakeArr, lo, hi) {
  if (!brakeArr || lo > hi) return -1;
  let i = lo;
  // If brake is still trailing off from a prior chicane at window start, wait for release first.
  if (brakeArr[i] >= 0.14) {
    while (i <= hi && brakeArr[i] >= 0.08) i++;
    if (i > hi) return lo; // continuous braking into apex
  }
  for (; i <= hi; i++) {
    const b = brakeArr[i];
    if (b >= 0.22 || (b >= 0.14 && i < hi && brakeArr[i + 1] >= 0.14)) return i;
  }
  return -1;
}

/**
 * Compute full Corner-by-Corner Telemetry Breakdown (T1..TN):
 *   - Δtime (s, negative = gained, positive = lost)
 *   - Apex minimum speed & Δspeed (km/h or mph)
 *   - Braking point Δm (negative = early, positive = late)
 */
export function computeCornerBreakdown(graph, reference, guide, unit = "km/h") {
  if (!graph?.speed || !graph?.tick || !guide?.turns?.length || !guide?.distance?.length) return [];
  const ref = reference?.tick ? reference : null;
  const splits = cornerSplits(graph, ref, guide), facts = turnFacts(graph, ref, guide);
  const BINS = graph.speed.length - 1;
  const count = guide.distance.length - 1;
  const totalM = Math.max(1, guide.distance[count] ?? 1);
  const ratio = unit === "mph" ? 2.236936 : 3.6;
  const turns = guide.turns;
  const leadBins = Math.max(6, Math.round((BINS * Math.min(220, totalM * 0.12)) / totalM));

  let segStart = 0;
  return splits.map((split, i) => {
    const turn = turns[i];
    const next = turns[i + 1];
    const apexIdx = turn.peakIdx;
    const segEnd = next ? Math.round((BINS * (apexIdx + next.peakIdx)) / (2 * count)) : BINS;
    const apexBin = Math.max(segStart, Math.min(segEnd, Math.round((BINS * apexIdx) / count)));
    const turnStartBin = Math.max(segStart, Math.min(segEnd, Math.round((BINS * turn.start) / count)));
    const turnEndBin = Math.max(turnStartBin, Math.min(segEnd, Math.round((BINS * turn.end) / count)));

    // 1. Apex min speed window around corner body
    const winLo = Math.max(segStart, Math.min(turnStartBin, apexBin) - 3);
    const winHi = Math.min(segEnd, Math.max(turnEndBin, apexBin) + 3);
    let minSpd = Infinity;
    let refMinSpd = Infinity;
    for (let b = winLo; b <= winHi; b++) {
      const s = graph.speed[b];
      if (s < minSpd) minSpd = s;
      if (reference?.speed) {
        const rs = reference.speed[b];
        if (rs < refMinSpd) refMinSpd = rs;
      }
    }
    if (!Number.isFinite(minSpd)) minSpd = graph.speed[apexBin] ?? 0;
    const apexSpeed = Math.round(minSpd * ratio);
    const refApexSpeed = reference?.speed && Number.isFinite(refMinSpd) ? Math.round(refMinSpd * ratio) : null;
    const apexSpeedDelta = refApexSpeed !== null ? Math.round((minSpd - refMinSpd) * ratio) : null;

    // 2. Braking point detection in corner approach (bounded inside current segment)
    const appLo = Math.max(segStart, turnStartBin - leadBins);
    const appHi = Math.min(segEnd, Math.max(apexBin, turnStartBin + 4));
    const pBrkBin = findBrakeOnsetBin(graph.brake, appLo, appHi);
    const rBrkBin = reference?.brake ? findBrakeOnsetBin(reference.brake, appLo, appHi) : -1;
    let brakeDeltaM = null;
    let brakeLabel = "";
    if (pBrkBin >= 0 && rBrkBin >= 0) {
      const pM = stationMetres(guide, pBrkBin / BINS);
      const rM = stationMetres(guide, rBrkBin / BINS);
      brakeDeltaM = Math.round(facts[i]?.brakeM ?? pM - rM); // the same number as in the advice beside the map
      if (Math.abs(brakeDeltaM) <= 2) brakeLabel = "Same place";
      else if (brakeDeltaM < 0) brakeLabel = `${-brakeDeltaM} m early`;
      else brakeLabel = `${brakeDeltaM} m late`;
    } else if (pBrkBin >= 0) {
      if (reference?.brake) brakeLabel = "Braked";
    } else if (rBrkBin >= 0) {
      brakeLabel = "Not braked";
    } else {
      // On the brake from the turn before, or hardly at all: only a car that kept its speed was driven flat out
      let fastest = 0;
      for (let b = appLo; b <= winHi; b++) fastest = Math.max(fastest, graph.speed[b]);
      brakeLabel = minSpd > 0.95 * fastest ? "Flat out" : "Lifted";
    }

    segStart = segEnd;
    return {
      index: i,
      number: split.number,
      direction: split.direction,
      time: split.time,
      delta: split.delta,
      tick: split.tick,
      apexSpeed,
      refApexSpeed,
      apexSpeedDelta,
      brakeDeltaM,
      brakeLabel,
      unit,
    };
  });
}

const signedSec = (d) => `${d > 0 ? "+" : d < 0 ? "\u2212" : ""}${Math.abs(d).toFixed(2)}`;
const TURN_LAPS = 6;
let history = { guide: null, laps: [] }; // time per turn of the laps driven since the page was opened

/**
 * The details of a finished lap: one sentence of advice at the top of the page, a chart and a table by turn.
 * options: { unit, practice(index) | null, wet, offTrack: [fractions], reference, track, compareGears }
 */
export function opportunities(graph, reference, guide, jump, options = null) {
  const o = typeof options === "function" ? { practice: options } : options ?? {};
  const unit = o.unit === "mph" ? "mph" : "km/h";
  if (!guide?.turns?.length || !graph?.tick) return null;
  const ghost = reference?.tick ? reference : null;
  const against = ghost ?? o.reference ?? (o.track ?? resultView.track ? plannedReference(o.track ?? resultView.track, guide, o.wet) : null);
  const rows = computeCornerBreakdown(graph, ghost, guide, unit);
  if (!rows.length) return null;
  if (history.guide !== guide) history = { guide, laps: [] };
  history.laps.push(turnTimes(graph, guide));
  if (history.laps.length > TURN_LAPS) history.laps.shift();
  if (against) {
    const name = resultView.ghostName;
    const advice = adviceFor({ lap: graph, reference: against, guide, offTrack: o.offTrack ?? null, history: history.laps, unit,
      compareGears: o.compareGears === true,
      than: !ghost ? "the guide" : name && !/your/i.test(name) ? (/house lap$/.test(name) ? `the ${name}` : name) : "before" });
    resultView.advice(advice, { watch: (index) => jump(rows[index].tick, index), practise: o.practice ?? null, lap: graph, reference: against,
      than: !ghost ? "the guide" : name ? (/house lap$/.test(name) ? `the ${name}` : name) : "your best" });
  }

  const group = document.createElement("div");
  group.className = "opportunities";
  const old = $("result")?.querySelector(".analysis"); // the older, unscaled chart
  const chart = lapChart(graph, ghost, o.label ?? resultView.ghostName ?? "Your best before", guide, unit);
  if (old) old.replaceWith(chart); else group.append(chart);
  resultView.chart(chart);

  const lost = new Set(rows.filter((r) => r.delta > 0.05).sort((a, b) => b.delta - a.delta).slice(0, 3).map((r) => r.index));
  const table = document.createElement("table");
  table.className = "turnTable";
  const head = table.createTHead().insertRow();
  for (const text of ["Turn", ghost ? "Difference" : "Time", `Slowest, ${unit}`, "Braked", ""]) { const th = document.createElement("th"); th.textContent = text; head.append(th); }
  const body = table.createTBody();
  for (const row of rows) {
    const tr = body.insertRow(), d = row.delta, known = Number.isFinite(d);
    tr.classList.toggle("loss", lost.has(row.index));
    const put = (text, cls = "") => { const td = tr.insertCell(); td.textContent = text; td.className = cls; return td; };
    put(`T${row.number} ${row.direction === "Right" ? "\u21b1" : "\u21b0"}`);
    put(known ? `${signedSec(d)} s` : Number.isFinite(row.time) ? `${row.time.toFixed(2)} s` : "", known ? d < -0.005 ? "gain" : d > 0.005 ? "lost" : "" : "");
    const diff = row.apexSpeedDelta;
    put(`${row.apexSpeed}${diff ? ` (${diff > 0 ? "+" : "\u2212"}${Math.abs(diff)})` : ""}`, diff > 0 ? "gain" : diff < 0 ? "lost" : "");
    put(row.brakeLabel);
    const acts = tr.insertCell();
    const add = (text, name, go) => { const b = document.createElement("button"); b.type = "button"; b.textContent = text; b.setAttribute("aria-label", `${name} turn ${row.number}`); b.onclick = go; acts.append(b); };
    add("Watch", "Watch", () => jump(row.tick, row.index));
    if (typeof o.practice === "function") add("Practise", "Practise", () => o.practice(row.index));
  }
  group.append(table);
  $("result")?.append(group);
  return group;
}

/** Speed, time gained or lost, and pedals over the lap, drawn at the size it is shown. */
export function lapChart(lap, ref, label, guide, unit = "km/h") {
  const box = document.createElement("div"), canvas = document.createElement("canvas"), out = document.createElement("output"), legend = document.createElement("div");
  box.className = "lapChart";
  legend.className = "legend";
  for (const [text, color] of [["This lap", "#59e1d6"], ...(ref ? [[label, "#d1d9e8"]] : []), ["Brake", "#ff594f"], ["Gas", "#37d67a"]]) {
    const item = document.createElement("em"), dot = document.createElement("i");
    item.style.cssText = "font-style:normal;display:inline-flex;align-items:center;gap:6px";
    dot.style.cssText = `width:14px;height:3px;background:${color}`;
    item.append(dot, text);
    legend.append(item);
  }
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", "Speed and pedals over the lap");
  box.append(legend, canvas, out);
  const bins = lap.speed.length - 1, n = guide.distance.length - 1, ratio = unit === "mph" ? 2.236936 : 3.6;
  let top = 1, far = 0.2;
  for (let i = 0; i <= bins; i++) {
    top = Math.max(top, lap.speed[i], ref ? ref.speed[i] : 0);
    if (ref) far = Math.max(far, Math.abs(lap.tick[i] - ref.tick[i]) / TICK_RATE);
  }
  let at = -1, drawn = "", band = null;
  const draw = () => {
    const w = canvas.clientWidth, h = canvas.clientHeight, dpr = Math.min(3, (devicePixelRatio || 1) * (canvas.getBoundingClientRect().width / w || 1));
    if (!w || !h) return;
    const key = `${w} ${h} ${dpr} ${at} ${band}`;
    if (key === drawn) return;
    drawn = key;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
    const c = canvas.getContext("2d");
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.fillStyle = "#080e1a"; c.fillRect(0, 0, w, h);
    const x = (i) => w * i / bins, speedLow = h * (ref ? 0.52 : 0.66), speedTop = 8, gapTop = h * 0.55, gapLow = h * 0.74, mid = (gapTop + gapLow) / 2, pedalTop = h * (ref ? 0.77 : 0.71), low = h - 19;
    const path = (value) => { c.beginPath(); for (let i = 1; i <= bins; i++) { const y = value(i); if (i === 1) c.moveTo(x(i), y); else c.lineTo(x(i), y); } };
    const line = (value, color, width) => { path(value); c.strokeStyle = color; c.lineWidth = width; c.stroke(); };
    const area = (value, base, color) => { path(value); c.lineTo(w, base); c.lineTo(x(1), base); c.closePath(); c.fillStyle = color; c.fill(); };
    if (band) { c.fillStyle = "#59e1d61c"; c.fillRect(w * band[0], 0, w * (band[1] - band[0]), low); }
    c.font = '600 12px "Titillium Web", sans-serif'; c.textBaseline = "alphabetic"; c.textAlign = "center";
    let last = -99;
    guide.turns.forEach((t, i) => {
      const px = w * t.peakIdx / n;
      c.fillStyle = "#ffffff14"; c.fillRect(Math.round(px), speedTop, 1, low - speedTop);
      if (px - last < 21) return;
      last = px;
      c.fillStyle = "#a9b8cb"; c.fillText(`${i + 1}`, Math.max(8, Math.min(w - 8, px)), h - 5);
    });
    const speedY = (v) => speedLow - (speedLow - speedTop) * v / top;
    const step = top * ratio > 240 ? 100 : 50;
    for (let v = step; v < top * ratio; v += step) { c.fillStyle = "#ffffff12"; c.fillRect(0, Math.round(speedY(v / ratio)), w, 1); }
    if (ref) line((i) => speedY(ref.speed[i]), "#d1d9e8b0", 1.4);
    line((i) => speedY(lap.speed[i]), "#59e1d6", 2);
    c.textAlign = "left"; c.fillStyle = "#c9d5e5";
    for (let v = step; v < top * ratio; v += step) c.fillText(v + (v === step ? ` ${unit}` : ""), 4, speedY(v / ratio) - 3);
    if (ref) {
      const y = (i) => mid + (gapLow - mid) * Math.max(-1, Math.min(1, (lap.tick[i] - ref.tick[i]) / TICK_RATE / far));
      for (const [from, to, fill, color] of [[gapTop, mid, "#37d67a40", "#37d67a"], [mid, gapLow, "#ff594f40", "#ff7a6b"]]) {
        c.save(); c.beginPath(); c.rect(0, from, w, to - from); c.clip(); area(y, mid, fill); line(y, color, 1.6); c.restore();
      }
      c.fillStyle = "#ffffff40"; c.fillRect(0, Math.round(mid), w, 1);
      c.fillStyle = "#c9d5e5"; c.fillText("faster", 4, gapTop + 11); c.fillText("slower", 4, gapLow - 1);
    }
    const pedal = (a) => (i) => low - (low - pedalTop) * a[i];
    area(pedal(lap.throttle ?? lap.brake), low, "#37d67a38");
    area(pedal(lap.brake), low, "#ff594f8c");
    if (at > 0) { c.fillStyle = "#fff"; c.fillRect(Math.round(x(at)), 0, 1, low); }
  };
  const say = () => {
    if (at < 1) { out.textContent = "Point at the chart to read a place."; return; }
    const m = Math.round(stationMetres(guide, at / bins) / 10) * 10, v = (g) => Math.round(g.speed[at] * ratio);
    out.textContent = `${m} m \u00b7 ${v(lap)}${ref ? ` / ${v(ref)}` : ""} ${unit}${ref ? ` \u00b7 ${signedSec((lap.tick[at] - ref.tick[at]) / TICK_RATE)} s` : ""}`;
  };
  canvas.onpointermove = canvas.onpointerdown = (e) => {
    const r = canvas.getBoundingClientRect();
    at = Math.max(1, Math.min(bins, Math.round(bins * (e.clientX - r.left) / r.width)));
    draw(); say();
    box.onplace?.(at / bins);
  };
  canvas.onpointerleave = () => { at = -1; draw(); say(); box.onplace?.(-1); };
  /** Shades one turn from its entry to the straight after it. */
  box.shade = (index) => {
    const t = guide.turns[index], next = guide.turns[index + 1];
    band = t ? [t.start / n, Math.min(1, (next ? next.start : n) / n)] : null;
    draw();
  };
  say();
  new ResizeObserver(draw).observe(canvas);
  document.fonts?.ready.then(() => { drawn = ""; draw(); });
  return box;
}

export function reviewControls(track, guide, { seek, toggle: onToggle, camera, telemetry: onTelemetry, race, close }) {
  let current, pinnedTurn = -1;
  const seekBar = $("replaySeek");
  const jump = (ticks, turn = -1) => {
    pinnedTurn = turn;
    const from = current.time;
    current.seek(ticks);
    current.advance(0);
    seek(Math.abs(current.time - from)); // physics ticks jumped over
    reflect();
  };
  const stepFrame = (dir) => {
    if (!current) return;
    current.playing = false;
    onToggle?.(false);
    // ~1 display frame at 60 Hz = 7 physics ticks (400 Hz / 60 Hz ≈ 6.67)
    jump(Math.max(0, Math.min(current.lapTicks, Math.round(current.time) + dir * 7)));
  };
  const toggle = () => {
    if (current.time >= current.lapTicks) jump(0);
    current.playing = !current.playing;
    onToggle?.(current.playing);
    reflect();
  };
  function reflect() {
    const tick = Math.round(current.time);
    const pos = current.time === current.lapTicks ? track.S : current.curr.lapProgress * track.S;
    if (pinnedTurn >= 0 && pos > guide.turns[pinnedTurn].end + 12) pinnedTurn = -1;
    const upcoming = guide.turns.findIndex(t => t.end + 12 >= pos);
    const turn = pinnedTurn >= 0 ? pinnedTurn : upcoming < 0 ? 0 : upcoming;
    const button = $("practiceTurn");
    if (Number(button.dataset.turn) !== turn) {
      button.dataset.turn = turn;
      button.textContent = "Practise T" + (turn+1);
    }
    const label = current.playing ? "Pause replay" : "Play replay";
    if ($("playRecording").getAttribute("aria-label") !== label || !$("playGlyph").hasAttribute("d")) {
      $("playRecording").setAttribute("aria-label", label);
      $("playGlyph").setAttribute("d", current.playing ? "M3 1h4v14H3zM10 1h4v14h-4z" : "M2 1v14l12-7z");
    }
    $("playhead").textContent = clock(tick);
    seekBar.value = tick;
    seekBar.setAttribute("aria-valuetext", clock(tick));
    seekBar.style.setProperty("--played", 100 * tick / current.lapTicks + "%");
    const seat = $("camTag").textContent;
    const seatLabel = $("reviewCamera").querySelector("span");
    if (seatLabel.textContent !== seat) seatLabel.textContent = seat;
  }
  $("playRecording").onclick = toggle;
  if ($("stepBack")) $("stepBack").onclick = () => stepFrame(-1);
  if ($("stepFwd")) $("stepFwd").onclick = () => stepFrame(1);
  if ($("reviewTelemetry")) $("reviewTelemetry").onclick = () => onTelemetry?.();
  $("leaveReview").onclick = close;
  $("raceRecording").onclick = race;
  $("reviewCamera").onclick = camera;
  $("reviewRate").onchange = e => { current.rate = Number(e.target.value); };
  $("reviewTurn").onchange = e => {
    if (e.target.value !== "") jump(Number(e.target.value), e.target.selectedIndex - 2);
    e.target.value = "";
  };
  seekBar.oninput = () => jump(Number(seekBar.value));
  return {
    reflect,
    key(e) {
      if (e.code === "Escape") { e.preventDefault(); close(); }
      if (e.target.closest?.("select")) return;
      if (e.code === "Space") { e.preventDefault(); toggle(); }
      if (e.code === "Comma") { e.preventDefault(); stepFrame(-1); }
      if (e.code === "Period") { e.preventDefault(); stepFrame(1); }
      if (e.code === "ArrowLeft" || e.code === "ArrowRight") {
        e.preventDefault();
        jump(current.time + TICK_RATE * (e.code === "ArrowLeft" ? -5 : 5));
      }
    },
    open(recording, title, start, pinned = -1) {
      current = recording.tape;
      current.rate = 1;
      current.playing = true;
      $("reviewRate").value = "1";
      $("replayName").textContent = title;
      $("duration").textContent = "/ " + clock(current.lapTicks);
      $("reviewTurn").replaceChildren(new Option("Corner", ""), new Option("Start", "0"));
      const splits = cornerSplits(recording.graph, null, guide);
      for (const s of splits) $("reviewTurn").add(new Option(`T${s.number} · ${s.direction}`, String(s.tick)));
      seekBar.max = current.lapTicks;
      const markers = $("replayGates");
      markers.replaceChildren();
      let i = 0;
      for (const gate of track.checkpoints) {
        while (i < current.lapTicks && recording.progress[i] < gate / track.S) i++;
        const marker = document.createElement("i");
        marker.style.left = 100 * i / current.lapTicks + "%";
        markers.append(marker);
      }
      $("review").hidden = false;
      $("playRecording").focus({preventScroll:true});
      jump(start, pinned);
    },
    hide() {
      current = null;
      $("review").hidden = true;
    },
  };
}

// Both showroom and photo controls orbit in chassis coordinates.
export function orbitDrag(layer, orbit, allowed, tap) {
  let drag = null;
  layer.addEventListener("pointerdown", e => {
    if (drag || e.target !== layer || e.button !== 0 || !allowed()) return;
    drag = {x:e.clientX, y:e.clientY, yaw:orbit.yaw, pitch:orbit.pitch, id:e.pointerId};
    layer.setPointerCapture(e.pointerId);
    layer.classList.add("rotating");
  });
  layer.addEventListener("pointermove", e => {
    if (drag?.id !== e.pointerId) return;
    orbit.yaw = drag.yaw - (e.clientX-drag.x)*300/innerWidth;
    orbit.pitch = Math.max(-10,Math.min(72,drag.pitch+(e.clientY-drag.y)*90/innerHeight));
  });
  layer.addEventListener("pointerup", e => {
    if (drag?.id === e.pointerId && Math.hypot(e.clientX-drag.x,e.clientY-drag.y)<4) tap?.();
  });
  layer.addEventListener("lostpointercapture", () => { drag=null; layer.classList.remove("rotating"); });
}

/** Circuit on the left, lap time on the right. */
function photoCaption() {
  const name = [...$("trackName").children].map((n) => n.textContent).join(" ");
  return { name, time: $("duration").textContent.replace(/^\/\s*/, "") };
}
function withCaption(source, { name, time }) {
  const copy = document.createElement("canvas"), W = copy.width = source.width, H = copy.height = source.height, c = copy.getContext("2d");
  const size = Math.max(16, Math.round(Math.min(H * 0.04, W * 0.035))), pad = Math.round(size * 1.1), y = H - pad;
  c.drawImage(source, 0, 0);
  const shade = c.createLinearGradient(0, H - size * 4, 0, H);
  shade.addColorStop(0, "rgba(6,10,18,0)"); shade.addColorStop(1, "rgba(6,10,18,.78)");
  c.fillStyle = shade; c.fillRect(0, H - size * 4, W, size * 4);
  c.fillStyle = "#fff"; c.textBaseline = "alphabetic";
  c.font = `700 ${size}px "Titillium Web", sans-serif`; c.fillText(name, pad, y, W * 0.6);
  c.font = `700 ${size}px "JetBrains Mono", monospace`; c.textAlign = "right"; c.fillText(time, W - pad, y);
  return copy;
}

export function photoControls(canvas, resume) {
  const studio = $("studio"), lens = $("focal"), target = $("focusPoint");
  const blur = $("blur"), ev = $("exposure"), save = $("savePhoto");
  const orbit = {yaw:0,pitch:0};
  let tape, capture = false;
  function reflect() {
    $("lensValue").value = lens.value + " mm";
    $("focusValue").value = Number(target.value).toFixed(2) + " m";
    $("blurValue").value = blur.disabled ? "Off" : blur.value;
    $("evValue").value = Number(ev.value).toFixed(1);
  }
  function reset() {
    orbit.yaw = orbit.pitch = 0;
    for (const control of [lens,target,blur,ev]) control.value = control.defaultValue;
    reflect();
  }
  function close() {
    if (!tape) return;
    tape = null;
    if (capture) { capture = false; save.disabled = false; }
    document.body.classList.remove("photographing");
    studio.hidden = true;
    resume();
    $("takePhoto").focus({preventScroll:true});
  }
  function clean() { studio.classList.toggle("clean"); }
  orbitDrag(studio,orbit,()=>!!tape,()=>studio.classList.remove("clean"));
  studio.addEventListener("wheel", e => {
    e.preventDefault();
    lens.value = Number(lens.value) - 3*Math.sign(e.deltaY);
    reflect();
  },{passive:false});
  studio.oninput = reflect;
  $("backToReplay").onclick = close;
  $("resetPhoto").onclick = reset;
  $("hideStudio").onclick = clean;
  save.onclick = () => { capture = true; save.disabled = true; };
  return {
    orbit, close,
    get active() { return !!tape; },
    get capturing() { return capture && !!tape; },
    get exposure() { return tape ? 2**Number(ev.value) : 1; },
    get aperture() { return Number(blur.value); },
    get focal() { return Number(lens.value); },
    get target() { return Number(target.value); },
    open(recording, hasLens) {
      tape = recording.tape;
      tape.playing = false;
      this.sceneTime = performance.now()*.001;
      document.body.classList.remove("cleanView");
      studio.hidden = false;
      studio.classList.remove("clean");
      document.body.classList.add("photographing");
      blur.disabled = !hasLens;
      reset();
      save.focus({preventScroll:true});
    },
    key(e) {
      if (e.code==="Escape" || e.code==="KeyP") { e.preventDefault(); close(); }
      if (e.code==="KeyH") clean();
    },
    // Capture immediately after WebGL resolves the frame, before the default
    // framebuffer is cleared. HTML overlays never enter the image.
    finishFrame() {
      if (!capture) return;
      capture = false;
      const done = blob => {
        save.disabled = false;
        if (!blob) { save.textContent = "Try again"; return; }
        const a = document.createElement("a");
        a.download = "apex-photo-" + Date.now() + ".png";
        a.href = URL.createObjectURL(blob);
        a.click();
        setTimeout(()=>URL.revokeObjectURL(a.href),30000);
      };
      const words = $("photoCaption")?.checked ? photoCaption() : null;
      (words ? withCaption(canvas, words) : canvas).toBlob(done, "image/png");
    }
  };
}
