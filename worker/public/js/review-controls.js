import { fmtMs } from "./lap.js";
import { TICK_RATE } from "./sim.js";
import { cornerSplits } from "./replay.js";
import { stationMetres } from "./corner-practice.js";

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
  const splits = cornerSplits(graph, ref, guide);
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
    let brakeLabel = reference?.brake ? "Flat" : "—";
    if (pBrkBin >= 0 && rBrkBin >= 0) {
      const pM = stationMetres(guide, pBrkBin / BINS);
      const rM = stationMetres(guide, rBrkBin / BINS);
      brakeDeltaM = Math.round(pM - rM);
      if (brakeDeltaM === 0) brakeLabel = "Brk ±0m";
      else if (brakeDeltaM < 0) brakeLabel = `Brk ${brakeDeltaM}m early`;
      else brakeLabel = `Brk +${brakeDeltaM}m late`;
    } else if (pBrkBin >= 0 && reference?.brake) {
      brakeLabel = "Braked";
    } else if (rBrkBin >= 0) {
      brakeLabel = "No brk";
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

export function opportunities(graph, reference, guide, jump, options = null) {
  const practice = typeof options === "function" ? options : (options?.practice ?? null);
  const unit =
    (typeof options === "object" && options?.unit) ||
    (typeof document !== "undefined" && $("speedUnit")?.textContent === "mph" ? "mph" : "km/h");
  const rows = computeCornerBreakdown(graph, reference, guide, unit);
  if (!rows.length) return null;

  const topLosses = rows
    .filter((r) => Number.isFinite(r.delta) && r.delta > 0.05)
    .sort((a, b) => b.delta - a.delta);
  const topLossSet = new Set(topLosses.slice(0, 3).map((r) => r.number));

  const group = document.createElement("div");
  group.className = "opportunities";
  group.style.cssText =
    "grid-column:1 / -1;display:flex;flex-direction:column;align-items:stretch;gap:6px;margin-top:10px";

  const header = document.createElement("div");
  header.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap";
  const title = document.createElement("span");
  title.textContent = "Corner-by-corner breakdown";
  title.style.cssText = "margin-right:auto;font:700 13px 'Titillium Web',sans-serif;letter-spacing:.03em;color:#e4ecf7";
  header.append(title);
  if (topLosses.length) {
    const worst = topLosses[0];
    const badge = document.createElement("span");
    badge.textContent = `Biggest loss: T${worst.number} +${worst.delta.toFixed(2)} s`;
    badge.style.cssText =
      "margin:0;font:600 11.5px var(--mono,monospace);color:#ff947d;background:rgba(255,89,79,.14);padding:2px 7px;border-radius:3px";
    header.append(badge);
  }
  group.append(header);

  const wrap = document.createElement("div");
  wrap.style.cssText =
    "max-height:210px;overflow-y:auto;border:1px solid rgba(255,255,255,.10);border-radius:4px;background:rgba(7,11,21,.55)";
  const table = document.createElement("table");
  table.className = "cornerBreakdown";
  table.style.cssText = "width:100%;border-collapse:collapse;font:600 11.5px/1.35 var(--mono,monospace)";

  const hasRef = Boolean(reference?.tick);
  const thead = document.createElement("thead");
  const headRow = document.createElement("tr");
  for (const [label, align] of [
    ["Turn", "left"],
    [hasRef ? "ΔTime" : "Time", "right"],
    ["Apex", "right"],
    ["Braking", "left"],
    ["", "right"],
  ]) {
    const th = document.createElement("th");
    th.textContent = label;
    th.style.cssText =
      `text-align:${align};padding:5px 7px;font:700 9.5px/1 var(--mono,monospace);letter-spacing:.06em;` +
      "text-transform:uppercase;color:#8c9db4;border-bottom:1px solid rgba(255,255,255,.12)";
    headRow.append(th);
  }
  thead.append(headRow);
  table.append(thead);

  const tbody = document.createElement("tbody");
  for (const row of rows) {
    const tr = document.createElement("tr");
    const isLoss = topLossSet.has(row.number);
    tr.style.cssText =
      "border-bottom:1px solid rgba(255,255,255,.06);" +
      (isLoss ? "background:rgba(255,89,79,.08);" : "");

    // Turn number & direction arrow
    const tdTurn = document.createElement("td");
    tdTurn.textContent = `T${row.number} ${row.direction === "Right" ? "↱" : "↰"}`;
    tdTurn.style.cssText = "padding:4px 7px;color:#e6eef9;white-space:nowrap";

    // Δtime (green gained / red lost)
    const tdDelta = document.createElement("td");
    const d = row.delta;
    if (Number.isFinite(d)) {
      tdDelta.textContent = `${d > 0 ? "+" : ""}${d.toFixed(2)} s`;
      const dColor = d < -0.005 ? "#37d67a" : d > 0.005 ? "#ff6e54" : "#9aa8bd";
      tdDelta.style.cssText = `padding:4px 7px;text-align:right;white-space:nowrap;color:${dColor}`;
    } else {
      tdDelta.textContent = Number.isFinite(row.time) ? `${row.time.toFixed(2)} s` : "—";
      tdDelta.style.cssText = "padding:4px 7px;text-align:right;white-space:nowrap;color:#9aa8bd";
    }

    // Apex min speed & Δkm/h
    const tdApex = document.createElement("td");
    tdApex.style.cssText = "padding:4px 7px;text-align:right;white-space:nowrap;color:#cbd6e7";
    if (row.apexSpeedDelta !== null) {
      const sign = row.apexSpeedDelta > 0 ? "+" : "";
      const sColor = row.apexSpeedDelta > 0 ? "#37d67a" : row.apexSpeedDelta < 0 ? "#ff8c73" : "#8c9db4";
      tdApex.textContent = `${row.apexSpeed} ${unit} `;
      const dSpan = document.createElement("span");
      dSpan.textContent = `(${sign}${row.apexSpeedDelta})`;
      dSpan.style.cssText = `margin:0;color:${sColor}`;
      tdApex.append(dSpan);
    } else {
      tdApex.textContent = `${row.apexSpeed} ${unit}`;
    }

    // Braking point Δm (early / late)
    const tdBrk = document.createElement("td");
    tdBrk.textContent = row.brakeLabel;
    const bColor =
      row.brakeDeltaM === null
        ? "#7f91a8"
        : row.brakeDeltaM < -2
          ? "#ffbe87"
          : row.brakeDeltaM > 2
            ? "#7be5d9"
            : "#b4c3d6";
    tdBrk.style.cssText = `padding:4px 7px;white-space:nowrap;color:${bColor}`;

    // 1-click Watch T# and optional Practice T# buttons
    const tdAct = document.createElement("td");
    tdAct.style.cssText = "padding:3px 6px;text-align:right;white-space:nowrap";
    const watchBtn = document.createElement("button");
    watchBtn.type = "button";
    watchBtn.textContent = `Watch T${row.number}`;
    watchBtn.title = `Watch the approach to turn ${row.number}`;
    watchBtn.style.cssText = "padding:3px 7px;font:600 11px var(--mono,monospace);margin-left:4px";
    watchBtn.onclick = () => jump(row.tick, row.index);
    tdAct.append(watchBtn);

    if (typeof practice === "function") {
      const pracBtn = document.createElement("button");
      pracBtn.type = "button";
      pracBtn.textContent = `Practice T${row.number}`;
      pracBtn.title = `Practice corner ${row.number}`;
      pracBtn.style.cssText =
        "padding:3px 7px;font:600 11px var(--mono,monospace);margin-left:4px;color:#59e1d6";
      pracBtn.onclick = () => practice(row.index);
      tdAct.append(pracBtn);
    }

    tr.append(tdTurn, tdDelta, tdApex, tdBrk, tdAct);
    tbody.append(tr);
  }

  table.append(tbody);
  wrap.append(table);
  group.append(wrap);
  $("result")?.append(group);
  return group;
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
      button.textContent = "Drive T" + (turn+1);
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
      canvas.toBlob(blob => {
        save.disabled = false;
        if (!blob) { save.textContent = "Retry PNG"; return; }
        const a = document.createElement("a");
        a.download = "APEX-AR01-" + Date.now() + ".png";
        a.href = URL.createObjectURL(blob);
        a.click();
        setTimeout(()=>URL.revokeObjectURL(a.href),30000);
      }, "image/png");
    }
  };
}
