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

export function reviewControls(track, guide, { seek, toggle: onToggle, camera, telemetry: onTelemetry, race, close }) {
  let current, pinnedTurn = -1;
  const seekBar = $("replaySeek");
  const jump = (ticks, turn = -1) => {
    pinnedTurn = turn;
    current.seek(ticks);
    current.advance(0);
    seek();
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
