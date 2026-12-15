import { circuitGuide } from "./track.js";
import { fmtMs } from "./lap.js";

const $ = id => document.getElementById(id);
const svgNS = "http://www.w3.org/2000/svg";

function venue(hash) {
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
  row.querySelector("b").textContent = venue(hash).join(" ");
  row.querySelector("small").textContent = `${(guide.length / 1000).toFixed(3)} km · ${guide.turns.length} turns`;
  if (selected) {
    row.setAttribute("aria-current", "true");
    row.querySelector("strong").textContent = "Selected";
  }
  return row;
}

export function describeTrack(track, hash, practice) {
  const guide = circuitGuide(track);
  const parts = venue(hash);
  for (const part of parts) {
    const line = document.createElement("span");
    line.textContent = part;
    $("trackName").append(line);
  }
  document.title = parts.join(" ") + " | APEX Time Trial";
  $("series").textContent = practice ? "Local practice" : "Weekly circuit";
  $("distance").textContent = (guide.length / 1000).toFixed(3) + " km";
  $("turns").textContent = guide.turns.length + " turns";
  $("gates").textContent = (track.checkpoints.length + 1) + " sectors";
  const { points, path, viewBox } = routeShape(track);
  $("layout").setAttribute("viewBox", viewBox);
  $("layout").setAttribute("preserveAspectRatio","xMinYMid meet");
  $("layout").style.aspectRatio = "255/164";
  $("course").setAttribute("d", path(points) + "Z");
  $("courseBed").setAttribute("d", path(points) + "Z");
  $("firstSector").setAttribute("d", path(points.slice(0, track.checkpoints[0] + 1)));
  for (const i of [0, ...track.checkpoints]) {
    const marker = document.createElementNS(svgNS, "circle");
    marker.setAttribute("cx", points[i][0]);
    marker.setAttribute("cy", points[i][1]);
    marker.setAttribute("r", i === 0 ? 6 : 4);
    marker.setAttribute("stroke-width", 2);
    marker.setAttribute("stroke", "#131927");
    marker.setAttribute("fill", i === 0 ? "#ff443b" : "#fff");
    $("markers").append(marker);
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
  const saved = id => localStorage.getItem("sttr-" + id);
  const options = ["cameraLock","virtualWheel","drivingLine","showGhost","cockpitFov","units"];
  const update = () => {
    $("fovText").textContent = $("cockpitFov").value + "°";
    document.querySelector(".unit").textContent = $("units").value;
  };
  for (const id of options) {
    const el = $(id), value = el.type === "checkbox" ? "checked" : "value";
    const stored = saved(id);
    if (stored !== null) el[value] = value === "checked" ? stored === "true" : stored;
    el.addEventListener("input", () => {
      update();
      localStorage.setItem("sttr-" + id, el[value]);
    });
  }
  update();
}

// Race debrief. Compare to the sector record *before* the current lap and
// use textContent for all server-provided strings.
export function debrief(lapMs, record, sectors, prior) {
  $("verdict").textContent = record ? "Personal best" : "Lap complete";
  const time = document.createElement("strong");
  time.textContent = fmtMs(lapMs);
  $("result").replaceChildren(time);
  const subtitle = document.createElement("div");
  subtitle.className = "caption";
  subtitle.textContent = "Sector times and gaps to your previous sector bests";
  $("result").append(subtitle);
  sectors.forEach((ticks, i) => {
    const row = document.createElement("div");
    row.className = "split";
    const name = document.createElement("span"), value = document.createElement("span");
    const diff = document.createElement("b");
    name.textContent = "Sector " + (i+1);
    value.textContent = fmtMs(Math.round(ticks * 2.5));
    const gap = (ticks - prior[i]) / 400;
    diff.textContent = prior[i] ? (gap > 0 ? "+" : "") + gap.toFixed(3) : "—";
    diff.classList.toggle("faster", !prior[i] || gap <= 0);
    row.append(name, value, diff);
    $("result").append(row);
  });
}

export function touchControls(input) {
  const pointers = new Map();
  for (const button of document.querySelectorAll("#touch button")) {
    const key = button.dataset.key;
    button.addEventListener("pointerdown", e => {
      e.preventDefault();
      button.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, key);
      input.keys.add(key);
    });
    button.addEventListener("lostpointercapture", e => {
      pointers.delete(e.pointerId);
      if (![...pointers.values()].includes(key)) input.keys.delete(key);
    });
    button.addEventListener("contextmenu", e => e.preventDefault());
  }
}
