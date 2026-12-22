import { circuitGuide } from "./track.js";
import { fmtMs } from "./lap.js";
import { cornerPractice, stationMetres } from "./corner-practice.js";
import { DT_MS } from "./sim.js";

const $ = id => document.getElementById(id);
const svgNS = "http://www.w3.org/2000/svg";

/** The venue's name in one or two lines. Generated circuits carry their own; older files get a stable one. */
export function venue(track, hash) {
  const name = typeof track?.ext?.name === "string" ? track.ext.name.trim().slice(0, 48) : "";
  if (name) {
    const words = name.split(/\s+/);
    if (words.length <= 2) return words;
    // Break a longer name where its two lines come out most even
    let cut = 1, best = Infinity;
    for (let i = 1; i < words.length; i++) {
      const d = Math.abs(words.slice(0, i).join(" ").length - words.slice(i).join(" ").length);
      if (d < best) { best = d; cut = i; }
    }
    return [words.slice(0, cut).join(" "), words.slice(cut).join(" ")];
  }
  if (hash === 0xa536a86bb2ea2e20n) return ["Copper", "Ridge"];
  // A stable fictional venue name for each generated layout. The length,
  // bends, sectors, route and split markers all come from the binary.
  const first = ["Summit", "Copper", "Juniper", "Aspen", "Kestrel", "Cinder", "Quartz", "Falcon"];
  const last = ["Vale", "Crest", "Point", "Hills", "Run", "Basin", "Ridge", "Park"];
  return [first[Number(hash & 7n)], last[Number((hash >> 8n) & 7n)]];
}

function routeShape(track) {
  const xs = track.center.map(p => p[0]), zs = track.center.map(p => p[2]);
  const minX = Math.min(...xs), minZ = Math.min(...zs);
  const w = Math.max(...xs) - minX, h = Math.max(...zs) - minZ;
  const scale = Math.min(238 / w, 146 / h);
  const points = xs.map((x, i) => [(x - minX) * scale + 9, (zs[i] - minZ) * scale + 9]);
  const path = pts => "M" + pts.map(([x,z]) => x.toFixed(2) + " " + z.toFixed(2)).join("L");
  return { points, path, viewBox: `0 0 ${w*scale+18} ${h*scale+18}` };
}

export function practiceOption(track, hash, style, selected) {
  const { points, path, viewBox } = routeShape(track);
  const guide = circuitGuide(track);
  const row = $("circuitRow").content.firstElementChild.cloneNode(true);
  // Only show a photograph for the actual layout it depicts. A rotating
  // weekly course can legitimately have a different "current" track hash.
  const preview = {
    "1af3d34e95b4c727": "club",
    "5cfd08055b56a1e8": "current",
    "a536a86bb2ea2e20": "gp",
  }[hash.toString(16)];
  if (preview) row.querySelector("img").src = "media/" + preview + ".jpg";
  else row.querySelector("img").hidden = true;
  row.querySelector("em").textContent = style;
  row.querySelector(".plan").setAttribute("viewBox", viewBox);
  row.querySelector(".plan path").setAttribute("d", path(points) + "Z");
  const heights = track.center.map(p => p[1]);
  const low = Math.min(...heights), rise = Math.max(...heights)-low;
  // A common scale makes the relief of the three courses comparable.
  const profile = heights.map((h,i) => [260*i/track.S, 30-28*(h-low)/Math.max(22,rise)]);
  profile.push([260,profile[0][1]]);
  row.querySelector(".profile path").setAttribute("d",path(profile)+"L260 32H0Z");
  row.querySelector(".profile span").textContent = rise.toFixed(1) + " m elevation change";
  row.querySelector("b").textContent = venue(track, hash).join(" ");
  row.querySelector("small").textContent = `${(guide.length / 1000).toFixed(3)} km · ${guide.turns.length} turns`;
  if (selected) {
    row.setAttribute("aria-current", "true");
    row.querySelector("strong").textContent = "Selected";
  }
  return row;
}

export function describeTrack(track, hash, practice) {
  const guide = circuitGuide(track);
  const parts = venue(track, hash);
  for (const part of parts) {
    const line = document.createElement("span");
    line.textContent = part;
    $("trackName").append(line);
  }
  document.title = parts.join(" ") + " | APEX Time Trial";
  $("series").textContent = practice ? "Practice" : "3-day circuit";
  $("distance").textContent = (guide.length / 1000).toFixed(3) + " km";
  $("turns").textContent = guide.turns.length + " turns";
  $("gates").textContent = (track.checkpoints.length + 1) + " sectors";
  const { points, path, viewBox } = routeShape(track);
  $("layout").setAttribute("viewBox", viewBox);
  $("layout").setAttribute("preserveAspectRatio","xMinYMid meet");
  $("layout").style.aspectRatio = "255/164";
  $("course").setAttribute("d", path(points) + "Z");
  $("courseBed").setAttribute("d", path(points) + "Z");
  const cps = track.checkpoints ?? [];
  const layoutSvg = $("layout");
  const markersEl = $("markers");
  $("firstSector").setAttribute("d", path(points.slice(0, (cps[0] ?? 0) + 1)));
  if (cps.length >= 1 && layoutSvg && markersEl) {
    const ensureSectorPath = (id, stroke, opacity, pts) => {
      let el = $(id);
      if (!el) {
        el = document.createElementNS(svgNS, "path");
        el.id = id;
        layoutSvg.insertBefore(el, markersEl);
      }
      el.setAttribute("d", path(pts));
      el.style.fill = "none";
      el.style.stroke = stroke;
      el.style.strokeOpacity = opacity;
    };
    if (cps.length >= 2) {
      ensureSectorPath("secondSector", "#59e1d6", "0.86", points.slice(cps[0], cps[1] + 1));
      ensureSectorPath("thirdSector", "#ffd038", "0.82", [...points.slice(cps[1]), points[0]]);
    } else {
      ensureSectorPath("secondSector", "#59e1d6", "0.86", [...points.slice(cps[0]), points[0]]);
    }
  }
  if (markersEl && points.length) {
    let beacon = $("sfBeacon");
    if (!beacon) {
      beacon = document.createElementNS(svgNS, "circle");
      beacon.id = "sfBeacon";
      beacon.setAttribute("fill", "none");
      beacon.setAttribute("stroke", "#ff443b");
      beacon.setAttribute("stroke-width", "1.8");
      const animR = document.createElementNS(svgNS, "animate");
      animR.setAttribute("attributeName", "r");
      animR.setAttribute("values", "6;14");
      animR.setAttribute("dur", "2.1s");
      animR.setAttribute("repeatCount", "indefinite");
      const animOp = document.createElementNS(svgNS, "animate");
      animOp.setAttribute("attributeName", "opacity");
      animOp.setAttribute("values", "0.85;0");
      animOp.setAttribute("dur", "2.1s");
      animOp.setAttribute("repeatCount", "indefinite");
      beacon.append(animR, animOp);
      markersEl.append(beacon);
    }
    beacon.setAttribute("cx", points[0][0]);
    beacon.setAttribute("cy", points[0][1]);
    beacon.setAttribute("r", "6");
  }
  for (const i of [0, ...cps]) {
    const marker = document.createElementNS(svgNS, "circle");
    marker.setAttribute("cx", points[i][0]);
    marker.setAttribute("cy", points[i][1]);
    marker.setAttribute("r", i === 0 ? 6 : 4);
    marker.setAttribute("stroke-width", 2);
    marker.setAttribute("stroke", "#131927");
    marker.setAttribute("fill", i === 0 ? "#ff443b" : "#fff");
    markersEl.append(marker);
  }
  // Direction is taken from the actual centreline, including the winding
  // of a generated weekly layout. Leave the timing line visible.
  const idx = Math.max(2,Math.round(track.checkpoints[0]*.26));
  const [x,y] = points[idx], [x1,y1] = points[idx+1];
  $("runDirection").setAttribute("transform",
    `translate(${x} ${y}) rotate(${Math.atan2(y1-y,x1-x)*180/Math.PI})`);
  return guide;
}

function setupTabs() {
  const tabs = [...$("settingsTabs").querySelectorAll('[role="tab"]')];
  function select(index) {
    tabs.forEach((tab,i) => {
      const selected = index === i;
      tab.setAttribute("aria-selected",String(selected));
      tab.tabIndex = selected ? 0 : -1;
      $(tab.getAttribute("aria-controls")).hidden = !selected;
    });
    $("setupBody").scrollTop = 0;
    tabs[index].focus({preventScroll:true});
  }
  tabs.forEach((tab,i) => {
    tab.onclick = () => select(i);
    tab.onkeydown = e => {
      const target = {ArrowRight:i+1, ArrowLeft:i-1, Home:0, End:tabs.length-1}[e.key];
      if (target == null) return;
      e.preventDefault();
      select((target+tabs.length)%tabs.length);
    };
  });
}

export function sessionPreferences() {
  setupTabs();
  const saved = id => { try { return localStorage.getItem("sttr-" + id); } catch { return null; } };
  const options = ["cameraLock","virtualWheel","drivingLine","showGhost","cockpitFov","horizonLock","headMotion","units","turnCues"];
  const update = () => {
    $("fovText").textContent = $("cockpitFov").value + "°";
    if ($("horizonText") && $("horizonLock")) $("horizonText").textContent = $("horizonLock").value + "%";
    if ($("headMotionText") && $("headMotion")) $("headMotionText").textContent = $("headMotion").value + "%";
    document.querySelector(".unit").textContent = $("units").value;
  };
  for (const id of options) {
    const el = $(id);
    if (!el) continue;
    const value = el.type === "checkbox" ? "checked" : "value";
    const stored = saved(id);
    if (stored !== null) el[value] = value === "checked" ? stored === "true" : stored;
    el.addEventListener("input", () => {
      update();
      try { localStorage.setItem("sttr-" + id, el[value]); } catch {}
    });
  }
  update();
}

const gateNames = ["Entry","Apex","Exit"];
const clock = ticks => fmtMs(Math.round(ticks * DT_MS));
const speedIn = (value, unit) => Math.round(value * (unit === "mph" ? 2.236936 : 3.6));
export function distanceLabel(metres, unit) {
  return unit === "mph" ? Math.round(metres * 3.28084) + " ft" : Math.round(metres) + " m";
}

// Tight chicanes can put successive apexes inside one label diameter.
// Move only the labels. The highlighted bend always follows the true line.
export function turnLabels(anchors) {
  const points = anchors.map(([x,y]) => [x,y]);
  for (let pass=0; pass<18; ++pass) {
    let clear = true;
    for (let i=0; i<points.length; ++i) {
      for (let j=0; j<i; ++j) {
        const a = points[i], b = points[j];
        const dx = a[0]-b[0], dy = a[1]-b[1];
        const distance = Math.hypot(dx, dy);
        if (distance >= 19.9) continue;
        const push = (20-distance) / 2;
        const sx = distance ? dx * push / distance : push;
        const sy = distance ? dy * push / distance : 0;
        a[0] += sx; a[1] += sy;
        b[0] -= sx; b[1] -= sy;
        clear = false;
      }
    }
    if (clear) break;
  }
  return points;
}

// A guide is already a verified replay. All previews inspect its samples
// without seeking it, advancing the live simulation or taking over the car.
export function turnSelector(track, guide, records, context, watch, drive) {
  const dialog = $("turnsDialog"), map = $("turnMap");
  const {points, viewBox, path} = routeShape(track);
  const [, , width, height] = viewBox.split(" ").map(Number);
  map.setAttribute("viewBox", [-12,-12,width+24,height+24].join(" "));
  for (const id of ["turnBase","turnRoute"]) $(id).setAttribute("d",path(points)+"Z");
  $("turnVenue").textContent = context;
  const start = document.createElementNS(svgNS, "path");
  const [x0,y0] = points[0], [x1,y1] = points[1];
  start.setAttribute("d","M-4 -4L4 0L-4 4");
  start.setAttribute("transform","translate("+x0+" "+y0+") rotate("+Math.atan2(y1-y0,x1-x0)*180/Math.PI+")");
  map.append(start);
  const labels = turnLabels(guide.turns.map(turn => points[turn.peakIdx]));
  const dots = [], buttons = [];
  let selected = 0, exercise, recording;
  const count = guide.turns.length;
  for (const [i, turn] of guide.turns.entries()) {
    const dot = document.createElementNS(svgNS,"g");
    const [x,z] = labels[i];
    dot.setAttribute("transform", "translate(" + x + " " + z + ")");
    const circle = document.createElementNS(svgNS,"circle");
    circle.setAttribute("r",7.6);
    const number = document.createElementNS(svgNS,"text");
    number.textContent = i+1;
    dot.append(circle,number);
    dot.onclick = () => select(i);
    dots.push(dot);
    $("turnDots").append(dot);
    const btn = document.createElement("button");
    btn.textContent = i+1;
    btn.setAttribute("aria-label","Turn " + (i+1) + (turn.direction > 0 ? " right" : " left"));
    btn.onclick = () => select(i);
    buttons.push(btn);
    $("turnPicker").append(btn);
  }

  function select(index) {
    selected = (index + count) % count;
    const turn = guide.turns[selected];
    const unit = $("units").value;
    const e = exercise = cornerPractice(guide, recording, selected);
    e.best = records.best[selected];
    $("turnTitle").textContent = "T" + e.number + (turn.direction > 0 ? " Right" : " Left");
    const start = stationMetres(guide, recording.progress[e.start - 1] ?? 0);
    $("turnLength").textContent = "Run " + distanceLabel(stationMetres(guide, e.target) - start, unit);
    $("turnUnit").textContent = unit;
    $("turnLength").dataset.unit = unit;
    $("turnSector").textContent = "Sector " + (1 + track.checkpoints.filter(cp => cp <= turn.peakIdx).length);
    $("turnFocus").setAttribute("d", path(points.slice(turn.start, turn.end+1)));
    $("turnProgress").textContent = records.best.filter(Boolean).length + " of " + count + " turns completed";
    $("guideClock").textContent = clock(e.finish-e.start);
    $("turnBest").textContent = e.best ? clock(e.best) : "—";
    $("driveTurn").textContent = "Drive T" + e.number;
    $("watchTurn").textContent = "Watch T" + e.number;
    for (let i=0; i<count; i++) {
      dots[i].classList.toggle("chosen", i===selected);
      buttons[i].setAttribute("aria-pressed",String(i===selected));
      buttons[i].classList.toggle("completed", !!records.best[i]);
      buttons[i].tabIndex = i===selected ? 0 : -1;
    }
    $("turnDots").append(dots[selected]);
    $("turnSpeeds").replaceChildren(...e.gates.map((gate, j) => {
      const label = document.createElement("div"), value = document.createElement("b");
      value.textContent = speedIn(gate.speed, unit);
      label.append(gateNames[j],value);
      return label;
    }));
    // Plot in time so the shape includes the lead-in and acceleration away.
    const x = tick => 320 * (tick - e.start) / (e.finish-e.start);
    const speeds = [], braking = [];
    for (let k=0; k<=160; ++k) {
      const tick = e.start + Math.round(k * (e.finish-e.start) / 160);
      speeds.push(recording.tape.speedAt(tick));
      braking.push(recording.ticks.getUint16(8 * Math.max(0,tick-1) + 4, true) / 65535);
    }
    const top = Math.max(1,...speeds);
    const line = path(speeds.map((v,i) => [2*i, 68-62*v/top]));
    $("chartSpeed").setAttribute("d",line);
    $("chartFill").setAttribute("d",line+"L320 68H0Z");
    $("chartBrake").setAttribute("d",path(braking.map((v,i) => [2*i,86-28*v]))+"L320 86H0Z");
    $("chartGates").setAttribute("d",e.gates.map(g => "M"+x(g.tick)+" 0V86").join(""));
  }
  $("prevTurn").onclick = () => select(selected - 1);
  $("nextTurn").onclick = () => select(selected + 1);
  dialog.onkeydown = event => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    select(selected + (event.key === "ArrowLeft" ? -1 : 1));
    if ($("turnPicker").contains(event.target)) buttons[selected].focus();
  };
  $("watchTurn").onclick = () => watch(exercise.start,selected);
  $("driveTurn").onclick = () => drive(exercise);
  $("dismissTurns").onclick = () => dialog.close();
  return (guideLap, index=selected) => {
    recording = guideLap;
    $("turnNotice").textContent = "Orange shows braking.";
    select(index);
    dialog.showModal();
    $("driveTurn").focus({preventScroll:true});
    dialog.scrollTop = 0;
  };
}

export function cornerDebrief(exercise, unit) {
  const table = document.createElement("table");
  table.className = "turnResults";
  const head = table.createTHead().insertRow();
  for (const item of [unit, ...gateNames]) {
    const cell = document.createElement("th");
    cell.textContent = item;
    head.append(cell);
  }
  const body = table.createTBody();
  for (const [label,key] of [["You","actual"],["Reference","speed"]]) {
    const row = body.insertRow();
    row.insertCell().textContent = label;
    for (const gate of exercise.gates) {
      row.insertCell().textContent = gate[key] == null ? "—" : speedIn(gate[key],unit);
    }
  }
  $("result").append(table);
}

// Race debrief. Compare to the sector record *before* the current lap and
// use textContent for all server-provided strings.
// Optional args:
//   - rivalSectorTicks: Array<number> of session/rival best ticks per sector -> Session-Best purple (#c084ff)
//   - meta: { vsPbMs?, vsRivalMs?, rivalLabel?, optimalMs?, topSpeedKmh?, topSpeedMps?, unit?, medal?, sectorStates?, sessionBestSectors? }
export function debrief(lapMs, record, sectors, prior, rivalSectorTicks = null, meta = null) {
  $("verdict").textContent = record ? "Personal best" : "Lap complete";
  const time = document.createElement("strong");
  time.textContent = fmtMs(lapMs);
  $("result").replaceChildren(time);

  if (meta && typeof meta === "object") {
    const kpiItems = [];
    const fmtDeltaSec = (ms) => {
      const s = ms / 1000;
      return (s > 0 ? "+" : "") + s.toFixed(3) + "s";
    };
    if (Number.isFinite(meta.vsPbMs)) {
      kpiItems.push({
        label: "vs PB",
        value: fmtDeltaSec(meta.vsPbMs),
        color: meta.vsPbMs <= 0 ? "#34e082" : "#ffd038",
      });
    } else if (Number.isFinite(meta.vsRivalMs)) {
      kpiItems.push({
        label: meta.rivalLabel ? "vs " + String(meta.rivalLabel).slice(0, 10) : "vs Rival",
        value: fmtDeltaSec(meta.vsRivalMs),
        color: meta.vsRivalMs <= 0 ? "#c084ff" : "#ffd038",
      });
    }
    if (Number.isFinite(meta.optimalMs) && meta.optimalMs > 0) {
      kpiItems.push({ label: "Optimal", value: fmtMs(Math.round(meta.optimalMs)), color: "#c084ff" });
    }
    const unit = meta.unit === "mph" ? "mph" : "km/h";
    const rawTop = Number.isFinite(meta.topSpeedKmh)
      ? (unit === "mph" ? Math.round(meta.topSpeedKmh * 0.621371) : Math.round(meta.topSpeedKmh))
      : (Number.isFinite(meta.topSpeedMps) ? speedIn(meta.topSpeedMps, unit) : null);
    if (rawTop !== null && rawTop > 0) {
      kpiItems.push({ label: "Top", value: rawTop + " " + unit, color: "#f5f8fc" });
    }
    if (meta.medal) {
      const mStr = String(meta.medal).toUpperCase().slice(0, 12);
      const medalColor = mStr === "PLATINUM" ? "#59e1d6"
        : mStr === "GOLD" ? "#ffd038"
          : mStr === "SILVER" ? "#cfd9e6"
            : "#e29a68";
      kpiItems.push({ label: "Tier", value: mStr, color: medalColor, isMedal: true });
    }
    if (kpiItems.length) {
      const strip = document.createElement("div");
      strip.className = "debriefKpi";
      strip.style.display = "flex";
      strip.style.flexWrap = "wrap";
      strip.style.gap = "8px 14px";
      strip.style.margin = "8px 0 6px";
      strip.style.padding = "7px 10px";
      strip.style.borderRadius = "6px";
      strip.style.background = "rgba(255,255,255,0.045)";
      strip.style.border = "1px solid rgba(255,255,255,0.11)";
      strip.style.fontFamily = "var(--mono)";
      strip.style.fontSize = "11.5px";
      for (const item of kpiItems) {
        const cell = document.createElement("div");
        cell.className = item.isMedal ? "kpiCell medal" : "kpiCell";
        cell.style.display = "flex";
        cell.style.flexDirection = "column";
        cell.style.gap = "2px";
        const lbl = document.createElement("span");
        lbl.className = "kpiLbl";
        lbl.textContent = item.label;
        lbl.style.fontSize = "9.5px";
        lbl.style.textTransform = "uppercase";
        lbl.style.letterSpacing = "0.08em";
        lbl.style.color = "#98a6b8";
        const val = document.createElement("b");
        val.className = "kpiVal";
        val.textContent = item.value;
        val.style.color = item.color;
        val.style.fontWeight = "700";
        cell.append(lbl, val);
        strip.append(cell);
      }
      $("result").append(strip);
    }
  }

  const subtitle = document.createElement("div");
  subtitle.className = "caption";
  subtitle.textContent = "Sector times and gaps to your previous sector bests";
  $("result").append(subtitle);
  sectors.forEach((ticks, i) => {
    const row = document.createElement("div");
    row.className = "split";
    const name = document.createElement("span"), value = document.createElement("span");
    const diff = document.createElement("b");
    name.textContent = "Sector " + (i + 1);
    value.textContent = fmtMs(Math.round(ticks * 2.5));
    const priorTicks = prior?.[i] ?? 0;
    const gap = (ticks - priorTicks) / 400;
    diff.textContent = priorTicks ? (gap > 0 ? "+" : "") + gap.toFixed(3) : "—";
    const rivalTicks = Array.isArray(rivalSectorTicks) ? rivalSectorTicks[i] : 0;
    const isPurple = Boolean(
      meta?.sectorStates?.[i] === 3
      || meta?.sessionBestSectors?.[i]
      || (rivalTicks > 0 && ticks > 0 && ticks <= rivalTicks && (!priorTicks || ticks <= priorTicks)),
    );
    const isFaster = !priorTicks || gap <= 0;
    diff.classList.toggle("faster", isFaster);
    if (isPurple) {
      row.classList.add("purple");
      diff.classList.add("purple");
      value.style.color = "#c084ff";
      diff.style.color = "#c084ff";
      row.style.borderLeft = "2px solid #c084ff";
      row.style.paddingLeft = "8px";
    }
    row.append(name, value, diff);
    $("result").append(row);
  });
}

function safeEventTime(e) {
  const now = performance.now();
  return Number.isFinite(e?.timeStamp) && e.timeStamp >= 0 && e.timeStamp <= now + 1000
    ? e.timeStamp : now;
}

export function touchControls(input) {
  const pointers = new Map();
  document.body?.classList?.toggle("gear-auto", !!input.gearAuto);
  for (const button of document.querySelectorAll("#touch button")) {
    const key = button.dataset.key;
    const release = e => {
      if (!pointers.has(e.pointerId)) return;
      pointers.delete(e.pointerId);
      if (![...pointers.values()].includes(key) && input.keys.has(key)) {
        input.keys.delete(key);
        input.onBehaviorKey?.(key, false, e.isTrusted !== false, safeEventTime(e));
      }
    };
    button.addEventListener("pointerdown", e => {
      e.preventDefault();
      try { button.setPointerCapture(e.pointerId); } catch {}
      const wasHeld = input.keys.has(key);
      pointers.set(e.pointerId, key);
      input.keys.add(key);
      if (!wasHeld) {
        input.onBehaviorKey?.(key, true, e.isTrusted !== false, safeEventTime(e));
      }
    });
    button.addEventListener("lostpointercapture", release);
    button.addEventListener("pointerup", release);
    button.addEventListener("pointercancel", release);
    button.addEventListener("contextmenu", e => e.preventDefault());
  }
}
