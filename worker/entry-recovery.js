// Inlined before the modulepreloads. ENTRY and FILES are this page's exact hashed paths.
// Only a failed app module fetch can restart the document. Ignore runtime errors, a
// failed preload on its own, and every error after the app has started.
const missing = new Set();
addEventListener("error", observe, true);
addEventListener("load", observe, true);

let retried = true;
try {
  retried = history.state?.apexEntryRetry === true;
  if (retried) history.replaceState(history.state.previous, "");
} catch { /* If history is unavailable, leave reloading to the player. */ }

function observe({ type, target }) {
  const script = target?.tagName === "SCRIPT" && target.type === "module";
  if (!script && target?.rel !== "modulepreload") return;
  const url = target.getAttribute(script ? "src" : "href");
  if (!FILES.includes(url)) return;
  if (!script || url !== ENTRY) {
    if (type === "error") missing.add(url);
    return;
  }
  removeEventListener("error", observe, true);
  removeEventListener("load", observe, true);
  if (type === "error") setTimeout(recover, 0); // after the meter has stopped its progress bar
}

// A failed module stays failed in this document. A plain reload can even reuse
// a cached 404. Repair the HTTP cache first, without evaluating any response.
async function refresh(url) {
  try {
    const response = await fetch(url, { cache: "reload", mode: "same-origin", redirect: "error",
      referrerPolicy: "no-referrer", signal: AbortSignal.timeout(45_000) });
    if (response.status === 200 && /^(text|application)\/javascript(?:[;\s]|$)/i.test(response.headers.get("content-type"))
      && (await response.arrayBuffer()).byteLength) missing.delete(url);
    return true; // a reachable server might have retired this build
  } catch { return false; } // offline, timeout or interrupted transfer
}

function recover() {
  if (!missing.size) missing.add(ENTRY);
  const text = document.querySelector("#statusText"), button = document.querySelector("#tryAgain");
  const delays = retried ? [] : [2000, 8000, 18000];
  let timer, attempt = 0;
  addEventListener("pagehide", () => { ++attempt; clearTimeout(timer); unavailable(); });
  document.querySelector("#status").hidden = false;
  document.querySelector("#loadBar").classList.add("stopped");
  button.hidden = false;
  button.onclick = () => check(true);
  schedule();

  function unavailable() {
    button.disabled = false;
    text.className = "bad";
    text.textContent = "Game files unavailable. Check your connection and try again.";
  }
  function schedule() {
    if (!delays.length) return unavailable();
    text.className = "info";
    text.textContent = "Waiting for game files. Retrying…";
    timer = setTimeout(check, delays.shift());
  }

  async function check(manual = false) {
    const id = ++attempt;
    clearTimeout(timer);
    button.disabled = true;
    if (manual) text.textContent = "Checking game files…";
    const connected = await Promise.all([...missing].map(refresh));
    if (attempt !== id) return;
    button.disabled = false;
    if (missing.size && !(manual && connected.every(Boolean))) return schedule();
    // Keep the full URL, including any invite fragment. Bound automatic reloads
    // even when a JS response succeeds but the browser still rejects the module.
    try {
      history.replaceState({ apexEntryRetry: true, previous: history.state }, "");
      if (!manual && history.state?.apexEntryRetry !== true) return unavailable();
    } catch { if (!manual) return unavailable(); }
    location.reload();
  }
}
