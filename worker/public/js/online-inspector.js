import { compareReviews, readReviewFile } from "./online-review.js";
import { seatLabel, waitCount } from "./online-field.js";

// Use absolute grid slots in the evidence file, even on the guest's device.
export function inspector(view, { jump, focus, close, rebuildReview }) {
  const el = id => document.getElementById("online" + id);
  const box = el("Inspector"), list = el("Incident"), frame = el("Frame");
  const rows = [el("Host"), el("Guest")];
  const { log, incidents } = view.review;
  const slot = seat => seat < 2 ? seat ^ log.seat : seat;
  const show = seat => focus(slot(seat) - 1);
  const start = { tick: 0, kind: "Start", seats: [] };
  const own = view.review.highlights ?? incidents;
  let markers = [];
  function setMarkers(extra = []) {
    const selected = markers[list.selectedIndex];
    markers = [start, ...own, ...extra].sort((a, b) => a.tick - b.tick);
    list.replaceChildren(...markers.map(({ tick, kind, seats, closingKmh }) => new Option(
      [(tick / 400).toFixed(2) + " s", closingKmh ? kind + " · " + closingKmh + " km/h closing" : kind,
        seats.map(seatLabel).join(" / ")].filter(Boolean).join(" · "), String(tick))));
    if (selected) list.selectedIndex = Math.max(0, markers.indexOf(selected));
  }
  setMarkers();
  const compare = el("Compare"), other = el("Other"), status = el("Comparison");
  let pending = null;
  compare.onclick = () => other.click();
  other.onchange = async () => {
    const file = other.files?.[0];
    if (!file) return;
    other.value = "";
    pending?.abort();
    pending = new AbortController();
    const { signal } = pending;
    setMarkers();
    status.removeAttribute("data-match");
    status.textContent = "Checking…";
    try {
      const incoming = await readReviewFile(file);
      if (signal.aborted) return;
      const result = compareReviews(log, incoming);
      const extraTicks = result.kind === "match" ? result.marks.map(m => m.tick)
        : result.kind === "input" ? [result.tick] : [];
      if (extraTicks.some(tick => !view.review.hasPoseAt(tick))) {
        // Keep the open recording usable until its replacement has passed
        // every checkpoint. A later file or closing the viewer cancels it.
        const rebuilt = await rebuildReview(log, {
          signal, extraTicks,
          onProgress(f) { if (!signal.aborted) status.textContent = "Replaying " + Math.floor(100 * f) + "%"; },
        });
        if (signal.aborted) return;
        view.review = view.recording = rebuilt;
      }
      if (result.kind === "match") {
        setMarkers(result.marks);
        const n = result.marks.length;
        status.setAttribute("data-match", "");
        status.textContent = "Race data matches" + (n ? " · " + n + (n === 1 ? " mark added" : " marks added") : "");
      } else if (result.kind === "input") {
        const { tick, seat } = result;
        const diff = { tick, kind: "Input differs", seats: [seat] };
        setMarkers([diff]);
        list.selectedIndex = markers.indexOf(diff);
        status.textContent = seatLabel(seat) + " input differs at tick " + tick;
        list.onchange();
      } else {
        status.textContent = {
          length: "Recordings end at different times.", result: "Results differ.",
          state: "Simulation checks differ.", events: "Incidents differ.",
        }[result.kind];
      }
    } catch (error) {
      if (!signal.aborted) status.textContent = error.message;
    } finally {
      if (!signal.aborted) pending = null;
    }
  };
  list.onchange = () => {
    const m = markers[list.selectedIndex];
    jump(m.tick / 400, false);
    if (m.seats.length) show(m.seats[0]);
  };
  el("Rewind").onclick = () => jump(Math.max(0, view.timeSec - 5), true);
  el("ReviewExit").onclick = close;
  rows.forEach((b, seat) => { b.onclick = () => show(seat); });
  box.hidden = false;
  let last = -1;
  return {
    update(index) {
      const tick = Math.min(log.tick, Math.round(view.timeSec * 400));
      rows.forEach((b, seat) => {
        const active = slot(seat) === index + 1;
        if (b.getAttribute("aria-pressed") !== String(active)) b.setAttribute("aria-pressed", String(active));
      });
      if (tick === last) return;
      last = tick;
      frame.textContent = "Tick " + tick + "  ·  " + log.rtt + " ms ping  ·  " + waitCount(log.stalls);
      const { requested, applied } = view.review.drivingAt(tick);
      requested.forEach(({ steer, throttle, brake }, i) => {
        const row = rows[i].parentElement.children;
        const s = Math.round(100 * steer / 32767);
        row[1].textContent = s ? (s > 0 ? "L " : "R ") + Math.abs(s) + "%" : "0%";
        for (const [k, v] of [[2, throttle], [3, brake]]) {
          const demand = Math.round(v / 65535 * 100);
          const actual = Math.round((applied?.[i * 2 + k - 2] ?? v) / 65535 * 100);
          row[k].textContent = (demand === actual ? actual : demand + "→" + actual) + "%";
          row[k].title = demand + "% requested, " + actual + "% applied";
          row[k].style.setProperty("--level", actual + "%");
        }
      });
    },
    hide() {
      pending?.abort();
      pending = null;
      compare.onclick = other.onchange = null;
      status.textContent = "";
      status.removeAttribute("data-match");
      box.hidden = true;
      list.replaceChildren();
      list.onchange = el("Rewind").onclick = el("ReviewExit").onclick = null;
      for (const b of rows) b.onclick = null;
    },
  };
}
