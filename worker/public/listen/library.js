"use strict";
const $ = id => document.getElementById(id);
const list = document.querySelector("ul");
let rows = [], results = [], shown = 0, context, output, decoder, current;
let decoding = Promise.resolve();

function stop(message = "Stopped") {
  if (!current) return;
  const { request, source, button } = current;
  current = null;
  request.abort();
  if (source) {
    source.onended = null;
    source.stop();
    source.disconnect();
  }
  button.textContent = "Play";
  button.setAttribute("aria-pressed", "false");
  $("now").textContent = message;
  $("stop").disabled = true;
}

async function play(row, button) {
  if (current?.button === button) return stop();
  stop();
  const entry = current = { button, request: new AbortController() };
  const signal = entry.request.signal;
  button.textContent = "Stop";
  button.setAttribute("aria-pressed", "true");
  $("stop").disabled = false;
  $("now").textContent = "Loading " + row.title + "…";
  const timer = setTimeout(() => entry.request.abort(), 12000);
  try {
    if (!context) {
      context = new AudioContext();
      output = context.createGain();
      output.gain.value = $("volume").valueAsNumber / 100;
      output.connect(context.destination);
      decoder = new OfflineAudioContext(2, 1, 48000);
    }
    await context.resume();
    const response = await fetch("banks/" + row.bank + ".mp3", { signal });
    if (!response.ok) throw Error("Unavailable");
    const bytes = await response.arrayBuffer();
    if (bytes.byteLength !== row.bytes) throw Error("Incomplete");
    // Serialize decodes. A new click can cancel the request but cannot stop
    // a decode already in progress. Never start the obsolete take.
    const task = decoding.then(() => signal.aborted ? null : decoder.decodeAudioData(bytes));
    decoding = task.then(() => {}, () => {});
    const buffer = await task;
    if (entry !== current) return;
    if (!buffer || signal.aborted || row.start + row.frames > buffer.length) throw Error("Invalid slice");
    const source = entry.source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(output);
    source.onended = () => { if (entry === current) stop("Finished · " + row.title); };
    source.start(0, row.start / 48000, row.frames / 48000);
    $("now").textContent = row.title + " · " + row.variant;
  } catch {
    if (entry === current) stop("Preview unavailable. Try again when connected.");
  } finally {
    clearTimeout(timer);
  }
}

function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function more() {
  const next = results.slice(shown, shown + 40);
  for (const row of next) {
    const li = document.createElement("li"), button = element("button", "Play");
    button.setAttribute("aria-label", "Preview " + (row.text || row.title) + " · " + row.id);
    button.setAttribute("aria-pressed", "false");
    button.addEventListener("click", () => play(row, button));
    const info = element("div", row.text || row.title);
    info.append(element("small", row.group + " · " + row.variant + " · " + row.id));
    li.append(button, info, element("span", row.route || "Preview"), element("time", (row.frames / 48000).toFixed(1) + " s"));
    list.append(li);
  }
  shown += next.length;
  $("count").textContent = results.length ? shown + " of " + results.length.toLocaleString() + " sounds" : "No sounds match. Try another search.";
  $("more").hidden = shown === results.length;
}

function filter() {
  stop();
  const terms = $("search").value.trim().toLowerCase().split(/\s+/);
  const kind = $("kind").value, use = $("use").value;
  results = rows.filter(r => (!kind || r.kind === kind) &&
    (!use || Boolean(r.route) === (use === "direct")) && terms.every(t => r.search.includes(t)));
  list.replaceChildren();
  shown = 0;
  more();
}

$("more").onclick = more;
$("stop").onclick = () => stop();
$("volume").oninput = e => output?.gain.setTargetAtTime(e.target.valueAsNumber / 100, context.currentTime, .02);
document.addEventListener("visibilitychange", () => { if (document.hidden) stop(); });
window.addEventListener("pagehide", () => stop());
window.addEventListener("keydown", e => { if (e.key === "Escape") stop(); });
fetch("catalog.json").then(r => r.json()).then(data => {
  rows = data;
  for (const row of rows) row.search = [row.title, row.id, row.text, row.group, row.family, row.variant, row.cue, row.route].join(" ").toLowerCase();
  for (const id of ["search", "kind", "use"]) $(id).oninput = filter;
  filter();
}).catch(() => { $("count").textContent = "The index could not load. Refresh to retry."; });
