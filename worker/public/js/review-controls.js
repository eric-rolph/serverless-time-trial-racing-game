import { fmtMs } from "./lap.js";
import { TICK_RATE } from "./sim.js";
import { cornerSplits } from "./replay.js";

const $ = id => document.getElementById(id);
const clock = tick => fmtMs(Math.round(tick * 1000 / TICK_RATE));

export function opportunities(graph, reference, guide, jump) {
  const rows = cornerSplits(graph, reference, guide)
    .filter(row => row.delta > .05).sort((a,b) => b.delta - a.delta).slice(0, 3);
  if (!rows.length) return;
  const group = document.createElement("div");
  group.className = "opportunities";
  const title = document.createElement("span");
  title.textContent = "Time lost by turn";
  group.append(title);
  for (const row of rows) {
    const button = document.createElement("button");
    button.textContent = `T${row.number}  +${row.delta.toFixed(2)} s`;
    button.title = "Watch the approach to turn " + row.number;
    button.onclick = () => jump(row.tick);
    group.append(button);
  }
  $("result").append(group);
}

export function reviewControls(track, guide, { seek, camera, race, close }) {
  let current, pinnedTurn = -1;
  const seekBar = $("replaySeek");
  const jump = (ticks, turn = -1) => {
    pinnedTurn = turn;
    current.seek(ticks);
    current.advance(0);
    seek();
    reflect();
  };
  const toggle = () => {
    if (current.time >= current.lapTicks) jump(0);
    current.playing = !current.playing;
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
      if (e.code === "ArrowLeft" || e.code === "ArrowRight") {
        e.preventDefault();
        jump(current.time + TICK_RATE * (e.code === "ArrowLeft" ? -5 : 5));
      }
    },
    open(recording, title, start) {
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
      jump(start);
    },
    hide() {
      current = null;
      $("review").hidden = true;
    },
  };
}
