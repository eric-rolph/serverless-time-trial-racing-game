// Circuits that the player opened from a file (docs/CIRCUIT-IMPORT.md). They stay in this browser: nothing is uploaded, and
// nothing driven on them is ranked. app.js drives them on the way of the past circuits (archive.js): the page opens again
// with ?own=<hash of the file>, and open() answers in the shape of archive.open().
import { MAX_FILE, readOwnCircuit } from "./own-circuit-file.js";
import { Sim } from "./sim.js";
import { fnv1a64 } from "./track.js";

const DB = "apex-own-circuits", STORE = "files", KEEP = 30, TRIAL_MS = 30_000, TRYING = "apex-own-loading";
const NO_ROOM = "This browser keeps no files for this page. Leave private browsing, or free some space, and open the file again.";

async function store(mode, work) {
  const db = await new Promise((resolve, reject) => {
    const ask = indexedDB.open(DB, 1);
    ask.onupgradeneeded = () => ask.result.createObjectStore(STORE, { keyPath: "id" });
    ask.onsuccess = () => resolve(ask.result);
    ask.onerror = ask.onblocked = () => reject(ask.error ?? new Error("blocked"));
  });
  try {
    return await new Promise((resolve, reject) => {
      const t = db.transaction(STORE, mode), asked = work(t.objectStore(STORE));
      t.oncomplete = () => resolve(asked?.result);
      t.onabort = t.onerror = () => reject(t.error ?? new Error("refused"));
    });
  } finally { db.close(); }
}

/** The trial in a worker of its own. A file that keeps it busy for too long is refused. */
function trial(bytes) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./own-circuit-trial.js", import.meta.url), { type: "module", name: "circuit trial" });
    const end = (answer, value) => { clearTimeout(timer); worker.terminate(); answer(value); };
    const timer = setTimeout(() => end(reject, new Error("This circuit takes too long to build. It was not opened.")), TRIAL_MS);
    worker.onmessage = ({ data }) => (data.line ? end(resolve, data.line) : end(reject, new Error(data.error)));
    worker.onerror = () => end(reject, new Error("This circuit could not be checked. Reload the page and try again."));
    worker.postMessage({ bytes, module: Sim.module });
  });
}

export const ownCircuits = {
  /** Newest first: { id, name, lengthM, turns, outline, at }. Empty where the browser keeps nothing. */
  async list() {
    try { return (await store("readonly", (s) => s.getAll())).map(({ bytes, ...line }) => line).sort((a, b) => b.at - a.at); } catch { return []; }
  },
  /** Checks a File and keeps it. The answer is its id; an Error carries a sentence for the player. */
  async add(file) {
    if (!file) throw new Error("Choose a circuit file.");
    if (file.size > MAX_FILE) throw new Error("This file is too large for a circuit. The most is 6 MB.");
    let bytes;
    try { bytes = new Uint8Array(await file.arrayBuffer()); } catch { throw new Error("The file could not be read."); }
    const line = await trial(bytes), id = fnv1a64(bytes).toString(16).padStart(16, "0");
    try { await store("readwrite", (s) => s.put({ ...line, id, at: Date.now(), bytes })); } catch { throw new Error(NO_ROOM); }
    for (const old of (await this.list()).slice(KEEP)) await this.remove(old.id);
    return id;
  },
  async remove(id) { try { await store("readwrite", (s) => s.delete(id)); } catch { /* it stays in the list */ } },

  /** For the start of the page: the circuit in the shape of archive.open(). Checked again: what lies in a browser can change. */
  async open(id) {
    const kept = /^[0-9a-f]{16}$/.test(id) ? await store("readonly", (s) => s.get(id)).catch(() => null) : null;
    if (!kept) throw new Error("This circuit is not on this device. Open its file again.");
    const tries = Number(sessionStorage.getItem(TRYING + id)) || 0;
    sessionStorage.setItem(TRYING + id, tries >= 2 ? 0 : tries + 1);
    if (tries >= 2) throw new Error("This circuit did not finish loading twice. It was not opened again.");
    const track = readOwnCircuit(kept.bytes);
    return {
      id, name: track.ext.name, own: true, trackBuffer: track.bytes.buffer, standings: [], times: null, ghosts: [], house: null, sameCar: true,
      note: "Your own circuit. Times stay on this device and are not ranked.",
    };
  },
  /** The page with this circuit is up: the next start of it is a first try again. */
  ready(id) { try { sessionStorage.removeItem(TRYING + id); } catch { /* blocked */ } },
};

/** The part of the circuits page where files are opened: button, drag and drop, and the list of what is there. */
export function ownCircuitsPage($, { current = null, open, row }) {
  const box = $("circuits"), note = $("ownNote"), input = $("ownFile"), button = $("ownOpen"), usual = note.textContent;
  let busy = false;
  const say = (text, bad = false) => { note.textContent = text; note.classList.toggle("bad", bad); };
  async function take(files) {
    if (busy) return;
    if (files.length > 1) return say("Open one file at a time.", true);
    busy = button.disabled = true;
    say("Checking the circuit…");
    try { open(await ownCircuits.add(files[0])); } catch (error) { say(error.message, true); } finally { busy = button.disabled = false; input.value = ""; }
  }
  button.onclick = () => input.click();
  input.onchange = () => { if (input.files.length) void take(input.files); };
  const carriesFile = (e) => [...(e.dataTransfer?.types ?? [])].includes("Files");
  for (const kind of ["dragenter", "dragover"]) box.addEventListener(kind, (e) => { if (carriesFile(e)) { e.preventDefault(); box.classList.add("dropping"); } });
  box.addEventListener("dragleave", (e) => { if (!box.contains(e.relatedTarget)) box.classList.remove("dropping"); });
  box.addEventListener("drop", (e) => {
    if (!carriesFile(e)) return;
    e.preventDefault();
    box.classList.remove("dropping");
    void take(e.dataTransfer.files);
  });
  return async function show() {
    if (!busy) say(usual);
    $("ownList").replaceChildren(...(await ownCircuits.list()).map((c) => {
      const line = document.createElement("div"), remove = document.createElement("button");
      line.className = "ownRow";
      remove.type = "button"; remove.className = "ownRemove"; remove.textContent = "Remove";
      remove.setAttribute("aria-label", `Remove ${c.name}`);
      remove.onclick = async () => { await ownCircuits.remove(c.id); await show(); };
      line.append(row(c, current === c.id), ...(current === c.id ? [] : [remove]));
      return line;
    }));
  };
}
