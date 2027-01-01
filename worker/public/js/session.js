import { circuitGuide } from "./track.js";
import { fmtMs } from "./lap.js";
import { turnNote } from "./corner-names.js";
import { cornerPractice, stationMetres } from "./corner-practice.js";
import { DT_MS, Sim } from "./sim.js";
import { resultView } from "./result-view.js";
import { medalTimes, medalOf, nextGoal, goalLine, ghostPlan, drawBoard, placeLine } from "./next-goal.js";
import { Career, ACHIEVEMENTS, packOutline } from "./career.js";
import { firstSteps, device, keyLine, coarse } from "./first-steps.js";
import { challenge } from "./challenge.js";
import { driverPage } from "./driver-page.js";
import { briefing } from "./briefing.js";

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

/** What the screens know about the circuit on the road. Filled by describeTrack(). */
export const place = { id: "", name: "", guide: null, route: null, lengthM: 0, turns: 0, outline: "" };

function placeOfTrack(track, hash) {
  const guide = circuitGuide(track), route = routeShape(track);
  Object.assign(place, { id: hash.toString(16).padStart(16, "0"), name: venue(track, hash).join(" "), guide, route,
    lengthM: guide.length, turns: guide.turns.length, outline: packOutline(track.center) });
  return place;
}

/** The loading screen shows the circuit and the keys as soon as the file is read. Safe to call twice. */
export function loadingCircuit(track, hash) {
  const box = $("loadCircuit");
  if (!box || !box.hidden || !document.body.classList.contains("loading")) return;
  const p = place.id ? place : placeOfTrack(track, hash);
  const map = $("loadMap"), d = p.route.path(p.route.points) + "Z";
  map.setAttribute("viewBox", p.route.viewBox);
  for (const line of map.children) line.setAttribute("d", d);
  $("loadName").textContent = p.name;
  $("loadFacts").textContent = `${(p.lengthM / 1000).toFixed(2)} km \u00b7 ${p.turns} turns`;
  $("loadKeys").replaceChildren(...keyLine(device()));
  box.hidden = false;
}


export function describeTrack(track, hash, practice) {
  const { guide, route } = placeOfTrack(track, hash);
  career.sim = Sim.build ?? "";
  loadingCircuit(track, hash);
  resultView.circuit(route, guide, track);
  driverPage.connect(career, place);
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
  const { points, path, viewBox } = route;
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

// ---------------------------------------------------------------- size of the driving display
const store = {
  get(id) { try { return localStorage.getItem("sttr-" + id); } catch { return null; } },
  set(id, value) { try { localStorage.setItem("sttr-" + id, value); } catch { /* No storage: it counts for this visit. */ } },
};
/** A telephone has a size of its own: what suits a monitor, or what a finger moved while scrolling, does not count there. */
const sizeKey = () => (coarse() ? "hud-size-touch" : "hud-size");
const RATIO = { centre: 16 / 9, wide: 21 / 9, full: 0 };

/** Scale and side margins for a window. `size` in per cent, `width` one of centre, wide, full. */
export function hudFrame(w, h, { size = 100, width = "centre", touch = false } = {}) {
  const auto = touch ? 1 : Math.max(1, Math.min(h / 800, w / 1280, 2.7));
  // Never larger than the window can hold: 1280 x 640 units at the least on a computer
  // and on a telephone so that time, gap and buttons stay side by side and the road stays free
  const most = touch ? Math.max(1, Math.min(1.6, w / (w > h ? 580 : 400), h / 330)) : Math.max(1, Math.min(w / 1000, h / 560));
  const scale = Math.min(most, auto * Math.max(80, Math.min(200, size)) / 100);
  const ratio = RATIO[width] ?? RATIO.centre;
  return { scale, gutter: ratio && !touch ? Math.max(0, (w - h * ratio) / 2) / scale : 0 };
}
/** Whether a finger on a level slider was scrolling: the browser took it for that, or it went up or down rather than along. */
export const scrolled = (type, dx, dy) => type === "pointercancel" || (Math.abs(dy) > 14 && Math.abs(dy) > Math.abs(dx) * 1.5);
export const hud = {
  size: 100, width: "centre", scale: 1, mode: "auto",
  /** "auto" follows the window; "wide" gives a replay or a photo the whole width. */
  layout(mode = this.mode) {
    if (typeof document === "undefined" || !innerWidth || !innerHeight) return;
    this.mode = mode;
    const { scale, gutter } = hudFrame(innerWidth, innerHeight, { size: this.size, width: mode === "wide" ? "full" : this.width, touch: coarse() });
    const root = document.documentElement.style;
    if (this.scale === scale && this.gutter === gutter) return;
    this.scale = scale; this.gutter = gutter;
    root.setProperty("--hud", scale.toFixed(3));
    root.setProperty("--hud-gutter", gutter.toFixed(1) + "px");
    // Panels grow too, so that a large window does not show a stamp in its middle
    root.setProperty("--ui", (coarse() ? 1 : Math.max(1, Math.min(innerHeight / 860, innerWidth / 1366, 2.6))).toFixed(3));
  },
  set({ size = this.size, width = this.width } = {}, keep = true) {
    this.size = Math.max(80, Math.min(200, Number(size) || 100));
    this.width = Object.hasOwn(RATIO, width) ? width : "centre";
    if (keep) { store.set(sizeKey(), String(this.size)); store.set("hud-width", this.width); }
    this.layout();
    clearTimeout(this.timer); // the mirror is drawn where its frame stands
    this.timer = setTimeout(() => dispatchEvent(new Event("resize")), 250);
  },
};
if (typeof document !== "undefined" && typeof matchMedia === "function") {
  hud.size = Math.max(80, Math.min(200, Number(store.get(sizeKey())) || 100));
  hud.width = Object.hasOwn(RATIO, store.get("hud-width") ?? "") ? store.get("hud-width") : "centre";
  hud.layout();
  // First in line, so that whoever measures the display on the same event sees the new size
  addEventListener("resize", () => hud.layout(), true);
  // A finger that lands on a slider and then scrolls the page did not mean the slider: it goes back to where it was
  let slid = null;
  addEventListener("pointerdown", (e) => { slid = e.pointerType === "touch" && e.target.matches?.("input[type=range]") ? { slider: e.target, was: e.target.value, x: e.clientX, y: e.clientY } : null; }, true);
  const letGo = (e) => {
    const now = slid;
    slid = null;
    if (!now || !scrolled(e.type, e.clientX - now.x, e.clientY - now.y)) return;
    setTimeout(() => { // after the slider's own last word
      if (now.slider.value === now.was) return;
      now.slider.value = now.was;
      for (const type of ["input", "change"]) now.slider.dispatchEvent(new Event(type, { bubbles: true }));
    });
  };
  addEventListener("pointercancel", letGo, true);
  addEventListener("pointerup", letGo, true);
  document.addEventListener("fullscreenchange", () => hud.layout());
  let moved = 0;
  addEventListener("mousemove", (e) => {
    if (!e.movementX && !e.movementY) return;
    const first = !moved;
    moved = performance.now();
    if (!first) return;
    document.body.classList.add("pointer");
    const rest = () => { const left = 2500 - (performance.now() - moved); if (left > 0) return setTimeout(rest, left); moved = 0; document.body.classList.remove("pointer"); };
    setTimeout(rest, 2500);
  }, { passive: true });
}

// ---------------------------------------------------------------- setup
const fire = (el, ...types) => { for (const type of types) el.dispatchEvent(new Event(type, { bubbles: true })); };
/** Set a control the way a hand would, so that its owner stores and applies the value. */
function put(id, value) {
  const el = typeof id === "string" ? $(id) : id;
  if (!el || el.disabled) return;
  const key = el.type === "checkbox" ? "checked" : "value";
  if (String(el[key]) === String(value)) return;
  el[key] = value;
  fire(el, "input", "change");
}
const read = (id) => { const el = $(id); return el?.type === "checkbox" ? el.checked : el?.value; };
const matches = (set) => Object.entries(set).every(([id, v]) => !$(id) || String(read(id)) === String(v));

const QUALITY = {
  auto: { resolution: 100, frameTarget: "60", postFx: true },
  low: { resolution: 70, frameTarget: "0", postFx: false },
  medium: { resolution: 80, frameTarget: "0", postFx: true },
  high: { resolution: 100, frameTarget: "0", postFx: true },
};
/** How much of the drive is felt in the seat. Each one only sets the single options of the cockpit, which stay where they are. */
export const SEAT = {
  calm: { headMotion: 0, horizonLock: 100, visorEdge: false },
  natural: { headMotion: 65, horizonLock: 80, visorEdge: true, cameraLock: false },
  raw: { headMotion: 100, horizonLock: 60, visorEdge: true, cameraLock: false },
};

function choices(box, sets, attribute, order) {
  if (!box) return () => {};
  const reflect = () => {
    const now = order.find((id) => matches(sets[id]));
    for (const b of box.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b.dataset[attribute] === now));
  };
  box.addEventListener("click", (e) => {
    const set = sets[e.target.closest("button")?.dataset[attribute]];
    if (!set) return;
    for (const [id, value] of Object.entries(set)) put(id, value);
    reflect();
  });
  box.closest("section").addEventListener("change", reflect);
  reflect();
  return reflect;
}

function setupTabs(input) {
  const tabs = [...$("settingsTabs").querySelectorAll('[role="tab"]')];
  function select(index) {
    tabs.forEach((tab,i) => {
      const selected = index === i;
      tab.setAttribute("aria-selected",String(selected));
      tab.tabIndex = selected ? 0 : -1;
      tab.autofocus = selected;
      $(tab.getAttribute("aria-controls")).hidden = !selected;
    });
    if ($("setupSearch")?.value) { $("setupSearch").value = ""; search(""); }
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

  // Every row of every tab, found by its words
  const body = $("setupBody");
  function search(words) {
    const want = words.trim().toLowerCase();
    $("config").classList.toggle("searching", Boolean(want));
    for (const el of body.querySelectorAll(".found")) el.classList.remove("found");
    for (const more of body.querySelectorAll(".moreRows")) more.open = want ? true : store.get("more-" + more.dataset.tab) === "1";
    $("noSettings")?.remove();
    if (!want) return;
    let hits = 0;
    // A test needs both settings and its start button, even on a match by heading.
    const practice = $("balanceSetup");
    if (practice && !practice.hidden && [practice.textContent, "anti roll bars", "coast lock"].some(s => s.toLowerCase().includes(want))) {
      for (const part of practice.querySelectorAll("summary, .row:not([hidden])")) part.classList.add("found");
      hits++;
    }
    for (const el of body.querySelectorAll(".row, .assist-grid .chk, .slot")) {
      if (el.hidden || el.closest(".moreRows[hidden], #balanceSetup") || !el.textContent.toLowerCase().includes(want)) continue;
      el.classList.add("found");
      const group = el.closest(".assist-grid");
      group?.classList.add("found");
      for (let head = (group ?? el).previousElementSibling; head; head = head.previousElementSibling)
        if (head.tagName === "H3") { head.classList.add("found"); break; } // the same switch exists for keys and for a controller
      hits++;
    }
    if (hits) return;
    const none = document.createElement("div");
    none.id = "noSettings";
    none.textContent = "Nothing found. Try another word.";
    body.append(none);
  }
  $("setupSearch").addEventListener("input", (e) => search(e.target.value));
  $("setupSearch").addEventListener("keydown", (e) => {
    if (e.key === "Escape" && e.target.value) { e.preventDefault(); e.target.value = ""; search(""); }
    e.stopPropagation();
  });
  for (const more of body.querySelectorAll(".moreRows")) {
    more.open = store.get("more-" + more.dataset.tab) === "1";
    more.addEventListener("toggle", () => { if (!$("setupSearch").value) store.set("more-" + more.dataset.tab, more.open ? "1" : "0"); });
  }

  // Back to the values the page came with, and back again for eight seconds
  let undo = null, undoHelp = null, timer = 0;
  const forget = () => { undo = undoHelp = null; $("undoReset").hidden = true; };
  $("resetTab").onclick = () => {
    const panel = $(tabs.find((t) => t.getAttribute("aria-selected") === "true").getAttribute("aria-controls"));
    const fields = [...panel.querySelectorAll("input:not([hidden]), select")].filter((el) => !el.disabled);
    undo = fields.map((el) => [el, el.type === "checkbox" ? el.checked : el.value]);
    undoHelp = panel.id === "assistsPanel" ? input.resetDrivingHelp() : null;
    if (panel.id === "soundPanel") { $("resetSound").click(); put("soundOn", true); }
    else for (const el of fields) {
      put(el, el.type === "checkbox" ? el.defaultChecked : el.tagName === "SELECT"
        ? ([...el.options].find((o) => o.defaultSelected) ?? el.options[0]).value : el.defaultValue);
    }
    if (panel.id === "displayPanel") $("resetSeatErgo").click();
    $("undoReset").hidden = false;
    clearTimeout(timer);
    timer = setTimeout(forget, 8000);
  };
  $("undoReset").onclick = () => { for (const [el, value] of undo ?? []) put(el, value); undoHelp?.(); forget(); };
  $("config").addEventListener("close", () => { forget(); if ($("setupSearch").value) { $("setupSearch").value = ""; search(""); } });
}

/** Off, braking zones or full. The old switch had two states and keeps working under it. */
export function lineMode(saved = store.get("line-mode"), old = store.get("drivingLine"), rookie = false) {
  if (saved === "off" || saved === "zones" || saved === "full") return saved;
  return old === "true" ? "full" : old === "false" ? "off" : rookie ? "zones" : "off";
}
/** Hide the drive arrows by their pedal cue. Colours never decide what to show. */
export function brakingZones(mesh) {
  const at = mesh.geometry.getAttribute("position");
  const { cues, verticesPerMark } = mesh.userData;
  for (let mark = 0; mark < cues.length; mark++) {
    if (cues[mark]) continue;
    const first = mark * verticesPerMark;
    for (let i = first + 1; i < first + verticesPerMark; i++) at.setXYZ(i, at.getX(first), at.getY(first), at.getZ(first));
  }
  at.needsUpdate = true;
  mesh.userData.zonesOnly = true;
  return mesh;
}

/** Vertical angle subtended by one flat screen at eye level. The slider uses whole degrees. */
export function screenFov(diagonalIn, distanceCm, aspect) {
  if (![diagonalIn, distanceCm, aspect].every(v => Number.isFinite(v) && v > 0)) return null;
  const heightCm = diagonalIn * 2.54 / Math.hypot(aspect, 1);
  return Math.round(2 * Math.atan(heightCm / (2 * distanceCm)) * 180 / Math.PI);
}

function setupScreenFov() {
  const ratio = $("fovAspect"), diag = $("fovDiagIn"), dist = $("fovDistCm");
  const use = $("fovCalcBtn"), output = $("fovCalcOut"), angle = $("cockpitFov"), fixed = $("fixedCockpitFov");
  function preview() {
    // A window can be a different shape from the physical panel. Use the actual
    // pixel ratio for "This screen", including ultrawides marketed as 21:9.
    const w = screen.width || innerWidth, h = screen.height || innerHeight;
    ratio.options[0].textContent = `Auto · ${w} × ${h}`;
    const [x, y] = ratio.value.split(":").map(Number);
    const degrees = diag.validity.valid && dist.validity.valid
      ? screenFov(diag.valueAsNumber, dist.valueAsNumber, ratio.value === "auto" ? w / h : x / y) : null;
    const supported = degrees !== null && degrees >= Number(angle.min) && degrees <= Number(angle.max);
    const applied = supported && fixed.checked && angle.valueAsNumber === degrees;
    output.value = degrees === null ? "—" : supported ? `${degrees}°` : `${degrees}° (use ${angle.min}–${angle.max}°)`;
    use.textContent = applied ? "Applied" : "Apply";
    use.disabled = !supported || applied;
    return supported ? degrees : null;
  }
  for (const control of [ratio, diag, dist, angle, fixed]) control.addEventListener("input", preview);
  addEventListener("resize", preview);
  use.addEventListener("click", () => {
    const degrees = preview();
    if (degrees === null) return;
    put(angle, degrees);
    put(fixed, true);
  });
  preview();
}

export function sessionPreferences(input) {
  setupTabs(input);
  const saved = store.get;
  const options = ["cameraLock","chaseMotion","virtualWheel","drivingLine","showGhost","cockpitFov","horizonLock","headMotion","visorEdge","units","turnCues",
    "fixedCockpitFov","fovAspect","fovDiagIn","fovDistCm","lineShapes","lineOpacity"];
  const update = () => {
    $("fovText").textContent = $("cockpitFov").value + "°";
    $("lineOpacityText").value = $("lineOpacity").value + "%";
    if ($("horizonText") && $("horizonLock")) $("horizonText").textContent = $("horizonLock").value + "%";
    if ($("chaseMotionText") && $("chaseMotion")) {
      $("chaseMotion").disabled = $("cameraLock").checked;
      $("chaseMotionText").value = $("cameraLock").checked ? "Off" : $("chaseMotion").value + "%";
    }
    if ($("headMotionText") && $("headMotion")) $("headMotionText").textContent = $("headMotion").value + "%";
    document.querySelector(".unit").textContent = $("units").value;
  };
  const line = $("lineMode"), lineOn = $("drivingLine"), ghost = $("ghostChoice"), ghostOn = $("showGhost");
  // Nobody asked for more movement than their system allows
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
    if (saved("headMotion") === null) $("headMotion").value = 0;
    if (saved("horizonLock") === null) $("horizonLock").value = 100;
    if (saved("visorEdge") === null) $("visorEdge").checked = false;
    if (saved("cameraLock") === null) $("cameraLock").checked = true;
  }
  const mode = lineMode(saved("line-mode"), saved("drivingLine") ?? (lineOn.checked ? "true" : null), firstSteps.rookie());
  for (const id of options) {
    const el = $(id);
    if (!el) continue;
    const value = el.type === "checkbox" ? "checked" : "value";
    const stored = saved(id);
    if (stored !== null) {
      el[value] = value === "checked" ? stored === "true" : stored;
      if (el.type === "number" && !el.validity.valid) el.value = el.defaultValue;
      if (id === "fovAspect" && !el.value) el.value = "auto";
    }
    el.addEventListener("input", () => {
      update();
      if (el.validity.valid) store.set(id, el[value]);
    });
  }
  update();
  setupScreenFov();

  line.value = mode;
  lineOn.checked = mode !== "off";
  line.addEventListener("input", () => { store.set("line-mode", line.value); put(lineOn, line.value !== "off"); });
  lineOn.addEventListener("input", () => { // the key and the controller switch it too
    if (lineOn.checked === (line.value !== "off")) return;
    line.value = lineOn.checked ? "full" : "off";
    fire(line, "input"); // redraw the selected marks after toggling the line during a lap
  });
  const choice = saved("ghost-choice");
  ghost.value = !ghostOn.checked ? "off" : ["next", "best", "first"].includes(choice) ? choice : "next";
  ghost.addEventListener("input", () => { if (ghost.value !== "off") store.set("ghost-choice", ghost.value); put(ghostOn, ghost.value !== "off"); fire(ghost, "ghostchoice"); });
  ghostOn.addEventListener("input", () => {
    if (ghostOn.checked === (ghost.value !== "off")) return;
    ghost.value = ghostOn.checked ? "next" : "off";
  });

  const size = $("hudSize"), quickSize = $("quickHud"), label = () => { size.value = quickSize.value = hud.size; $("hudSizeVal").value = $("quickHudVal").value = hud.size + "%"; };
  $("hudWidth").value = hud.width;
  size.oninput = quickSize.oninput = (e) => { hud.set({ size: e.target.value }); label(); };
  $("hudWidth").addEventListener("input", (e) => hud.set({ width: e.target.value }));
  label();
  $("injuries").value = saved("injuries") === "hidden" ? "hidden" : "shown";
  $("injuries").addEventListener("input", (e) => store.set("injuries", e.target.value));
  choices($("graphicsLevel"), QUALITY, "quality", ["auto", "low", "medium", "high"]);
  choices($("seatFeel"), SEAT, "seat", ["calm", "natural", "raw"]);
  $("hintsAgain").onclick = () => { firstSteps.again(); $("hintsAgain").textContent = "On again"; };

  const master = $("mixMaster"), volume = $("quickVolume");
  volume.oninput = () => { put(master, volume.value); $("quickVolumeVal").value = volume.value + "%"; };
  menuKeys(() => { volume.value = master.value; $("quickVolumeVal").value = master.value + "%"; label(); $("hintsAgain").textContent = "Show again"; });
  firstSteps.prepare();
}

/** Keys and rules, and the way from the pause menu to Setup and back. */
function menuKeys(opened) {
  const menu = $("menu"), config = $("config"), keys = $("keysDialog");
  let back = null;
  const quiet = (e) => { if (e.code !== "Escape") e.stopPropagation(); };
  const showKeys = () => { if (!keys.open) { keys.showModal(); keys.scrollTop = 0; } };
  $("btnKeys").onclick = showKeys;
  $("menuKeys").onclick = showKeys;
  $("closeKeys").onclick = () => keys.close();
  keys.addEventListener("keydown", quiet);
  keys.addEventListener("click", (e) => { if (e.target === keys) keys.close(); });
  // Setup opens on its own, so the pause menu steps aside and comes back
  $("menuSetup").onclick = () => { back = $("menuSetup"); config.returnValue = ""; menu.close(); $("btnSetup").click(); if (!config.open) { menu.showModal(); back = null; } };
  config.addEventListener("close", () => {
    if (!back) return;
    const to = back;
    back = null;
    if (config.returnValue === "driving") return;
    menu.showModal();
    to.focus({ preventScroll: true });
  }, true);
  addEventListener("keydown", (e) => {
    if (e.code !== "F1" && e.key !== "?") return;
    if (e.target.closest?.("input,textarea,select") && e.code !== "F1") return;
    e.preventDefault();
    if (keys.open) return keys.close();
    if (document.querySelector("dialog[open]:not(#menu):not(#config)") || document.body.matches(".loading,.reviewing,.photographing")) return;
    if (document.body.classList.contains("racing") && !menu.open && !config.open) $("pause").click();
    showKeys();
  });
  new MutationObserver(() => { if (menu.open) opened(); }).observe(menu, { attributes: true, attributeFilter: ["open"] });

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
  $("turnDots").replaceChildren(); $("turnPicker").replaceChildren();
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
    btn.setAttribute("aria-label","Turn " + (i+1) + (turn.name ? " " + turn.name + "," : "") + (turn.direction > 0 ? " right" : " left"));
    btn.onclick = () => select(i);
    buttons.push(btn);
    $("turnPicker").append(btn);
  }

  function select(index) {
    selected = (index + count) % count;
    const turn = guide.turns[selected];
    $("turnNotice").textContent = turnNote(turn);
    const unit = $("units").value;
    const e = exercise = cornerPractice(guide, recording, selected);
    e.best = records.best[selected];
    $("turnTitle").textContent = "T" + e.number + (turn.direction > 0 ? " Right" : " Left");
    const start = stationMetres(guide, recording.progress[e.start - 1] ?? 0);
    $("turnLength").textContent = "Run " + distanceLabel(stationMetres(guide, e.target) - start, unit);
    $("turnUnit").textContent = unit;
    $("turnLength").dataset.unit = unit;
    $("turnSector").textContent = (turn.name ? turn.name + " · " : "") + "Sector " + (1 + track.checkpoints.filter(cp => cp <= turn.peakIdx).length);
    $("turnFocus").setAttribute("d", path(points.slice(turn.start, turn.end+1)));
    $("turnProgress").textContent = records.best.filter(Boolean).length + " of " + count + " turns done";
    $("guideClock").textContent = clock(e.finish-e.start);
    $("turnBest").textContent = e.best ? clock(e.best) : "—";
    $("driveTurn").textContent = "Practise T" + e.number;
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
  const rows = [["You","actual"]];
  if (!exercise.mark || exercise.gates.some(gate => gate.speed != null))
    rows.push([exercise.mark ? "Previous best" : "Reference","speed"]);
  for (const [label,key] of rows) {
    const row = body.insertRow();
    row.insertCell().textContent = label;
    for (const gate of exercise.gates) {
      row.insertCell().textContent = gate[key] == null ? "—" : speedIn(gate[key],unit);
    }
  }
  $("result").append(table);
  const brakes = exercise.brakes;
  if (!brakes || (!brakes.peak && !exercise.bestBrakes?.peak)) return;
  const braking = document.createElement("table");
  braking.className = "turnResults turnBrakes";
  braking.setAttribute("aria-label", "Braking from the start of this attempt");
  const title = braking.createTHead().insertRow();
  for (const text of ["Braking", "10% at", "Peak", "Locked"]) {
    const th = document.createElement("th");
    th.scope = "col";
    th.textContent = text;
    title.append(th);
  }
  const data = braking.createTBody();
  const seconds = t => (Math.round(t * DT_MS) / 1000).toFixed(3) + " s";
  function appendRun(label, b) {
    const row = data.insertRow();
    const name = document.createElement("th");
    name.scope = "row";
    name.textContent = label;
    row.append(name);
    row.insertCell().textContent = b.first == null ? "—" : seconds(b.first);
    row.insertCell().textContent = Math.round(100 * b.peak / 65535) + "%";
    row.insertCell().textContent = seconds(b.locked);
  }
  appendRun("You", brakes);
  if (exercise.bestBrakes) appendRun("Previous best", exercise.bestBrakes);
  $("result").append(braking);
  if (brakes.locked) {
    const note = document.createElement("p");
    const names = ["Front right", "Front left", "Rear right", "Rear left"];
    note.textContent = "Lock time by tyre · " + [1, 0, 3, 2].filter(i => brakes.wheels[i])
      .map(i => names[i] + " " + seconds(brakes.wheels[i])).join(" · ");
    $("result").append(note);
  }
}

// ---------------------------------------------------------------- after a lap
export const career = new Career();
const MEDAL_WORD = { GOLD: "gold", SILVER: "silver", BRONZE: "bronze" };
const circuitEntry = (authorMs = null) => ({ id: place.id, name: place.name, lengthM: place.lengthM, outline: place.outline, authorMs });
const achieved = (ids) => ids.map((id) => { const [name, how] = ACHIEVEMENTS[id]; return `Achievement: ${name} (${how[0].toLowerCase()}${how.slice(1)}).`; });

// Compare to the sector record *before* the current lap and use textContent for all
// server-provided strings. The headline and the standing belong to result-view.js.
//   - rivalSectorTicks: ticks per sector of the armed ghost -> best of all (violet)
//   - meta: { vsPbMs?, vsRivalMs?, rivalLabel?, optimalMs?, topSpeedKmh?, topSpeedMps?, unit?, medal?, sectorStates?, sessionBestSectors?, counts?, wet? }
export function debrief(lapMs, record, sectors, prior, rivalSectorTicks = null, meta = null) {
  const m = meta ?? {}, news = [];
  const { house, entries } = screens.data;
  const medal = medalOf(lapMs, medalTimes(house, entries?.length ? entries[0].ms : null)) ?? MEDAL_WORD[m.medal] ?? null;
  if (m.counts !== false && place.id) {
    const before = career.circuits().find((c) => c.id === place.id && c.sim === career.sim)?.medal ?? null;
    const licence = career.licence().level;
    news.push(...achieved(career.lap({ circuit: circuitEntry(house?.author ?? null), ms: lapMs, medal, wet: Boolean(m.wet) })));
    if (medal && medal !== before && (!before || ["bronze", "silver", "gold"].indexOf(medal) > ["bronze", "silver", "gold"].indexOf(before))) {
      news.unshift(`New medal on this circuit: ${medal}.`);
    }
    if (career.licence().level > Math.max(1, licence)) news.unshift(`New licence: ${career.licence().name}. It is on your driver page.`);
    news.unshift(...firstSteps.lapDone({ medal, laps: career.totals().laps }));
  }
  $("result").replaceChildren();
  resultView.ghostName = m.rivalLabel || null;
  resultView.open({ lapMs, isPB: record, vsPbMs: m.vsPbMs, news: news.slice(0, 3), medal,
    title: /^Qualifying/.test($("verdict").textContent) ? "Qualifying complete" : undefined });

  const facts = document.createElement("div");
  facts.className = "lapFacts";
  const fact = (label, value, cls = "") => {
    const cell = document.createElement("span"), b = document.createElement("b");
    b.textContent = value;
    b.className = cls;
    cell.append(label, b);
    facts.append(cell);
  };
  const unit = m.unit === "mph" ? "mph" : "km/h";
  const top = Number.isFinite(m.topSpeedKmh) ? Math.round(m.topSpeedKmh * (unit === "mph" ? 0.621371 : 1))
    : Number.isFinite(m.topSpeedMps) ? speedIn(m.topSpeedMps, unit) : 0;
  if (Number.isFinite(m.vsRivalMs)) fact(`To ${String(m.rivalLabel ?? "rival").slice(0, 24)}`, `${m.vsRivalMs > 0 ? "+" : "\u2212"}${(Math.abs(m.vsRivalMs) / 1000).toFixed(3)} s`, m.vsRivalMs <= 0 ? "faster" : "slower");
  // The sum of the best sectors says something only while it is faster than this lap
  if (Number.isFinite(m.optimalMs) && m.optimalMs > 0 && m.optimalMs < lapMs - 1) fact("Best sectors together", fmtMs(Math.round(m.optimalMs)));
  if (top > 0) fact("Top speed", `${top} ${unit}`);
  if (facts.childElementCount) $("result").append(facts);

  const strip = document.createElement("div"), against = prior?.some((t) => t > 0) ? "your best" : (rivalSectorTicks ?? m.ghostSectors)?.some?.((t) => t > 0) ? (m.rivalLabel ? `${/house lap$/.test(m.rivalLabel) ? "the " : ""}${m.rivalLabel}` : "the ghost") : "";
  strip.className = "sectorStrip";
  strip.style?.setProperty("--n", String(sectors.length));
  $("result").append(strip);
  sectors.forEach((ticks, i) => {
    const row = document.createElement("div");
    row.className = "split";
    const name = document.createElement("span"), value = document.createElement("strong");
    const diff = document.createElement("b");
    name.textContent = "Sector " + (i + 1);
    value.textContent = clock(ticks).replace(/^0:/, "");
    const priorTicks = prior?.[i] ?? 0, rivalTicks = Array.isArray(rivalSectorTicks) ? rivalSectorTicks[i] : 0;
    const than = priorTicks || rivalTicks || m.ghostSectors?.[i] || 0, gap = (ticks - than) / 400;
    diff.textContent = than ? (gap > 0 ? "+" : gap < 0 ? "\u2212" : "\u00b1") + Math.abs(gap).toFixed(3) : "";
    if (than) diff.title = `Against ${against}`;
    const best = Boolean(m.sectorStates?.[i] === 3 || m.sessionBestSectors?.[i]
      || (rivalTicks > 0 && ticks > 0 && ticks <= rivalTicks && (!priorTicks || ticks <= priorTicks)));
    diff.classList.toggle("faster", gap <= 0);
    row.classList.add(best ? "best" : !than ? "first" : gap <= 0 ? "faster" : "slower");
    row.append(name, value, diff);
    strip.append(row);
  });
  if (against) strip.dataset.than = `Difference to ${against}`;
  const share = $("shareLap");
  share.hidden = false;
  share.onclick = () => challenge.share({ ms: lapMs, name: ($("name").value || "").trim(), medal, circuit: place, key: screens.data.ownKey });
}

// ---------------------------------------------------------------- one place for the game to call
let app = null, armedKey = "", picked = false;
const nothing = { entries: [], house: null, ownKey: null, bestMs: null };

/** "1 d 14 h", "3 h 20 min", "12 min" */
export function untilText(ms) {
  const min = Math.max(1, Math.ceil(ms / 60000)), d = Math.floor(min / 1440), h = Math.floor(min % 1440 / 60);
  return d ? `${d} d ${h} h` : h ? `${h} h ${min % 60} min` : `${min} min`;
}

export const screens = {
  data: { ...nothing },
  /** Once, after the start screen is built. Every entry of `game` is optional. */
  install(game) {
    app = game;
    resultView.sources(() => ({ ...this.data, raceNext: app.race ? (goal) => this.chase(goal) : null }));
    firstSteps.start({ state: game.state, best: () => this.data.bestMs, bronze: () => medalTimes(this.data.house, this.data.entries[0]?.ms)?.bronze ?? null });
    if (game.guide || game.turns) this.practicePage();
    if (place.id) briefing.start(game, place, untilText);
    $("ghostChoice").addEventListener("ghostchoice", () => { picked = false; this.armGhost(); });
    const showMe = (behavior) => $("entries").querySelector(".you,.mine")?.scrollIntoView({ block: "center", behavior });
    $("boardMe").onclick = async () => {
      const { ownAt } = this.data, size = 100;
      if ($("entries").querySelector(".you,.mine") || !ownAt) return showMe("smooth");
      await app.boardPage?.(Math.ceil(ownAt.rank / size));
      showMe("auto");
    };
    $("boardPrev").onclick = () => app.boardPage?.(this.data.page - 1);
    $("boardNext").onclick = () => app.boardPage?.(this.data.page + 1);
    $("boardTop").onclick = () => $("entries").scrollTo({ top: 0, behavior: "smooth" });
    $("entries").addEventListener("scroll", () => { $("boardTop").hidden = $("entries").scrollTop < 40; }, { passive: true });
    $("boardRetry").onclick = () => app.reload?.();
    $("entries").addEventListener("click", (e) => {
      const row = e.target.closest("li[data-house]");
      if (row && e.target.closest("button") && app.raceHouse) app.raceHouse(row.dataset.house);
    });
    // A lap once left cannot be finished, so ask when most of it is done
    let asked = 0;
    $("returnGrid").addEventListener("click", (e) => {
      const s = app.state?.();
      if (!s || s.over || s.invalid || s.practice || !(s.progress > 0.5) || performance.now() - asked < 4000) { $("returnGrid").textContent = "Leave track"; asked = 0; return; }
      e.stopImmediatePropagation();
      asked = performance.now();
      $("returnGrid").textContent = "Lose this lap?";
      setTimeout(() => { $("returnGrid").textContent = "Leave track"; }, 4000);
    }, true);
  },
  /** New standings, house laps or best lap. */
  board(news) {
    Object.assign(this.data, news);
    const { entries, house, ownKey, bestMs } = this.data, offline = Boolean(this.data.offline); // until a board arrives, whatever else is new
    const { view = null, page = 1, total = entries.length, ownAt = null } = this.data;
    drawBoard($("entries"), { ...this.data, ...view, armedKey: app?.armed?.() ?? null });
    $("boardPlace").textContent = offline ? "" : placeLine(total, ownAt);
    $("boardPrev").hidden = offline || page < 2;
    $("boardNext").hidden = offline || total <= page * 100;
    const rows = $("entries").querySelectorAll("li").length, mine = $("entries").querySelector(".you,.mine");
    $("boardHead").hidden = !rows || offline;
    $("boardMe").hidden = (!mine || rows < 9) && !(ownAt && !mine);
    $("boardTop").hidden = $("entries").scrollTop < 40;
    $("boardRetry").hidden = !offline;
    $("ghostHelp").hidden = !entries.length;
    $("ghostHelp").textContent = "Choose Race to drive against a lap.";
    const goal = nextGoal(entries, house, bestMs, { ownKey });
    if ($("nextLine").textContent !== goalLine(goal)) $("nextLine").textContent = goalLine(goal);
    resultView.refresh();
    briefing.update({ ...this.data, offline });
    this.armGhost();
    if (!career.data.g && place.id && (entries.length || house)) {
      career.adopt(circuitEntry(house?.author ?? null), bestMs, medalOf(bestMs, medalTimes(house, entries[0]?.ms)));
    }
    challenge.arrive({ hash: place.id, entries, find: app?.raceChallenge, race: (entry, rank) => { picked = true; app?.race?.(entry, rank); }, archive: app?.archive });
  },
  /** The ghost for the next run, as chosen in Setup. A lap picked by hand stays until it is given back. */
  armGhost() {
    if (!app?.arm || picked) return;
    const { entries, house, bestMs, ownKey } = this.data;
    const plan = ghostPlan($("ghostChoice").value, entries, house, bestMs, ownKey);
    const key = plan.entry?.pubkey ?? (plan.house ? "house " + plan.level : "");
    if (key === armedKey) return;
    if (app.arm(plan.entry ?? null, plan.rank ?? null, plan.house ? plan.level : null) !== false) armedKey = key;
  },
  picked(on) { picked = on; if (!on) { armedKey = "-"; this.armGhost(); } },
  /** From the result page straight to the next run against that lap. */
  chase(goal) {
    if (goal.house) return app.raceHouse ? app.raceHouse(goal.level) : app.restart?.();
    app.race(goal.entry, goal.rank);
  },
  /** The referee's place, which the driver page keeps. */
  ranked(rank) { if (place.id && rank > 0) resultView.news([...(resultView.newsLines ?? []), ...achieved(career.rank(circuitEntry(), rank))]); },
  /** A finished race: { position, grid, laps, finished }. */
  race(result, { quiet = false } = {}) {
    if (!place.id) return;
    const earned = career.race({ circuit: circuitEntry(), ...result });
    resultView.news(quiet ? [] : achieved(earned));
  },
  /** A turn driven faster than ever before. */
  turn() { if (place.id) resultView.news([...firstSteps.turnDone(), ...achieved(career.turn(circuitEntry()))]); },
  /** Small fixed places under the pedals: tyre wear in per cent, track limits as text. */
  slots({ wear = null, limits = null } = {}) {
    const w = $("slotWear"), l = $("slotLimits");
    w.hidden = wear === null; l.hidden = !limits;
    if (wear !== null) { const t = `Tyres ${Math.round(wear)}%`; if (w.textContent !== t) { w.textContent = t; w.className = wear < 25 ? "crit" : wear < 45 ? "low" : ""; } }
    if (limits && l.textContent !== limits.text) { l.textContent = limits.text; l.className = limits.warn ? "warn" : ""; }
  },
  practicePage() {
    const tab = $("practiceTab"), page = $("practicePage"), others = ["trialTab", "raceTab", "boardTab"];
    const show = (on) => {
      page.hidden = !on;
      document.body.classList.toggle("practice-page", on);
      tab.setAttribute("aria-pressed", String(on));
      if (on) for (const id of others) $(id)?.setAttribute("aria-pressed", "false");
    };
    tab.hidden = false;
    // A later refresh of a weather link must follow the latest tab too.
    const remember = (next) => {
      if (!app.returnPage) return;
      const url = new URL(location.href);
      if (url.searchParams.get("page") === next) return;
      url.searchParams.set("page", next);
      try { history.replaceState(history.state, "", url); } catch { /* navigation may be restricted */ }
    };
    tab.onclick = () => { app.start?.(); show(true); remember("practice"); };
    for (const id of others) $(id)?.addEventListener("click", () => {
      show(false);
      if (id !== "boardTab") remember(id === "raceTab" ? "race" : "trial");
    });
    new MutationObserver(({ [0]: m }) => { const c = m.target.classList; if (c.contains("racing") && !c.contains("loading") && !page.hidden) show(false); }).observe(document.body, { attributes: true, attributeFilter: ["class"] });
    $("pcGuide").onclick = () => app.guide?.();
    $("pcTurn").onclick = () => app.turns?.();
    $("pcTurnNote").textContent = `One of ${place.turns} turns, again and again`;
    $("pcFree").onclick = () => app.free?.();
    const shortcut = $("pcSetup"), config = $("config");
    shortcut.onclick = () => {
      if (page.hidden || config.open || document.body.classList.contains("racing")) return;
      // Use the ordinary Time trial grid and its existing setup eligibility checks.
      app.start?.();
      const back = () => {
        if (config.open || config.returnValue === "driving" || document.body.classList.contains("racing")) return;
        show(true);
        shortcut.focus();
      };
      config.returnValue = "";
      $("btnSetup").click();
      if (!config.open) return back();
      config.addEventListener("close", back, { once: true });
      $("assistsTab").click();
      const setup = $("balanceSetup");
      if (setup.hidden) return;
      setup.open = true;
      $("rollBars").focus({ preventScroll: true });
      $("rollBars").scrollIntoView({ block: "center" });
    };
    $("pcDry").setAttribute("aria-pressed", String(!app.wet)); $("pcWet").setAttribute("aria-pressed", String(Boolean(app.wet)));
    $("pcDry").onclick = () => app.wet && app.surface?.(false);
    $("pcWet").onclick = () => !app.wet && app.surface?.(true);
    $("pcPast").disabled = !app.circuits;
    if (!app.circuits) $("pcPastNote").textContent = "None yet. The first one arrives with the next circuit.";
    $("pcPast").onclick = () => app.circuits();
    if (app.returnPage === "practice") show(true);
  },
};
