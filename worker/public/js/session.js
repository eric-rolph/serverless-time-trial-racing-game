import { circuitGuide } from "./track.js";
import { fmtMs } from "./lap.js";

const $ = id => document.getElementById(id);
const svgNS = "http://www.w3.org/2000/svg";

export function describeTrack(track, hash, practice) {
  // A stable fictional venue name for each generated layout. The length,
  // bends, sectors, route and split markers all come from the binary.
  const first = ["Summit", "Copper", "Juniper", "Aspen", "Kestrel", "Cinder", "Quartz", "Falcon"];
  const last = ["Vale", "Crest", "Point", "Hills", "Run", "Basin", "Ridge", "Park"];
  const guide = circuitGuide(track);
  const parts = [first[Number(hash & 7n)], last[Number((hash >> 8n) & 7n)]];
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
  const xs = track.center.map(p => p[0]), zs = track.center.map(p => p[2]);
  const minX = Math.min(...xs), minZ = Math.min(...zs);
  const w = Math.max(...xs) - minX, h = Math.max(...zs) - minZ;
  const scale = Math.min(238 / w, 146 / h);
  const points = xs.map((x, i) => [(x - minX) * scale + 9, (zs[i] - minZ) * scale + 9]);
  $("layout").setAttribute("viewBox", `0 0 ${w*scale+18} ${h*scale+18}`);
  $("layout").setAttribute("preserveAspectRatio","xMinYMid meet");
  $("layout").style.aspectRatio = "255/164";
  const path = pts => "M" + pts.map(([x,z]) => x.toFixed(2) + " " + z.toFixed(2)).join("L");
  $("course").setAttribute("d", path(points) + "Z");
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
  return guide;
}

export function sessionPreferences() {
  const saved = id => localStorage.getItem("sttr-" + id);
  const options = ["cameraLock","showGhost","cockpitFov","units"];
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
