import { DrivePerformance, groupedDrive } from "./drive-performance.js";
import { FrameBudget, GpuTimer, LOWEST, QueryCadence } from "./frame-budget.js";
import { AutoLevel, firstLevel, Judge } from "./graphics-levels.js";

const $ = id=>document.getElementById(id);
const targetKey = "sttr-frame-target";
const statsKey = "sttr-engine-stats";
const storageGet = k => { try { return localStorage.getItem(k); } catch { return null; } };
const storageSet = (k, v) => { try { localStorage.setItem(k, v); } catch {} };

/** Only people(level) can change in motion. The full picture and supersampling wait for the menu. */
export function graphicsControls(renderer, pipeline, picture = null) {
  const target = $("frameTarget"), stats = $("engineStats"), panel = $("frameMeter");
  const gl = renderer.getContext();
  let timer = new GpuTimer(gl);
  const saved = storageGet(targetKey);
  if (Array.from(target.options).some(o=>o.value===saved)) target.value = saved;
  const budget = new FrameBudget(Number(target.value)), judge = new Judge(Number(target.value));
  const card = (() => { const info = gl.getExtension("WEBGL_debug_renderer_info"); return String(info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : ""); })();
  const place = () => `${card}|${picture?.size?.() ?? `${gl.drawingBufferWidth}x${gl.drawingBufferHeight}`}|${target.value}`;
  const learned = new AutoLevel({ get: storageGet, set: storageSet }, place(), firstLevel());
  let settle = 0, lastFrame = 0, began = 0, busy = 0;
  let live = false, visible = false, gpu = 0, freshGpu = 0, frames = 0, start = 0;
  const cadence = new QueryCadence();
  let submittedQuery = null, lastProbe = 0;
  const times = new Float32Array(240);
  let last = 0, rafLast = 0, count = 0;

  const drive = new DrivePerformance();
  let previousDrive = null, lastBusy = 0, lastScale = 1, meta = null;
  let focused = document.hasFocus?.() !== false;
  const save = $("saveDriveStats");
  function resetDrive() {
    previousDrive = meta = submittedQuery = null;
    drive.reset();
    if (save) save.disabled = true;
  }
  if (save) {
    save.disabled = true;
    save.onclick = () => drive.download(meta);
  }
  function interruptDrive(reason) {
    previousDrive = submittedQuery = null;
    drive.interrupt(reason);
  }
  // A visible window may lose focus without a visibilitychange event.
  // Only the measurement stops. Never change physics or the quality budget.
  window.addEventListener("blur", () => { focused = false; interruptDrive("unfocused"); });
  window.addEventListener("focus", () => { focused = true; });
  document.addEventListener("visibilitychange", () => {
    focused = document.hasFocus?.() !== false;
    interruptDrive("hidden");
    lastFrame = rafLast = freshGpu = 0;
    cadence.reset();
    timer.clear();
  });
  function pressure(bound) {
    const changed = Boolean(pipeline.processorBound) !== bound;
    pipeline.processorBound = bound;
    if (changed && picture?.automatic()) picture.people?.(bound ? "low" : learned.level);
  }
  function choose(level) {
    judge.clear();
    if (level === "medium" || level === "low") learned.clearFine();
    picture?.finer?.(level === "auto" ? learned.fine : 1);
  }
  function reset() {
    interruptDrive("settings");
    timer.clear();
    cadence.reset();
    const here = place();
    if (learned.place !== here) { learned.move(here); judge.clear(); }
    budget.reset(Number(target.value), learned.scale);
    if (judge.budget !== (budget.target ? 1000 / budget.target : 0)) judge.setTarget(budget.target);
    lastFrame = freshGpu = busy = 0;
    pipeline.scale = budget.scale;
    pressure(false);
    live = false;
    gpu = frames = start = last = rafLast = count = 0;
  }

  function refresh() {
    reset();
    const postReady = Boolean(pipeline.enabled && $("postFx").checked);
    const canAdapt = postReady;
    target.disabled = !canAdapt;
    $("frameHint").textContent = !postReady
      ? "Needs the picture effects"
      : !budget.target
        ? "Fixed resolution"
        : "Resolution follows the computer";
    visible = stats.checked;
    panel.hidden = !visible;
  }
  stats.checked = storageGet(statsKey) === "true";
  stats.onchange = () => {
    visible = stats.checked;
    storageSet(statsKey,String(visible));
    panel.hidden = !visible;
    frames = start = last = count = 0;
  };
  target.onchange = () => { storageSet(targetKey,target.value); refresh(); };
  $("postFx").addEventListener("change",refresh);
  $("resolution").addEventListener("change",reset);
  window.addEventListener("resize",reset);
  renderer.domElement.addEventListener("webglcontextrestored",()=>{
    timer = new GpuTimer(gl);
    refresh();
  });
  refresh();

  function begin(now, active, mode = null) {
    began = performance.now();
    if (active !== live) {
      if (!active) interruptDrive("inactive");
      if (live && budget.target && pipeline.enabled && picture?.automatic()) learned.learnScale(budget.scale);
      reset();
      live = active;
      settle = live ? 0 : now + 900; // another picture takes a moment to build: not while a result is just appearing
    }
    if (settle && now > settle) {
      settle = 0;
      if (picture?.automatic() && budget.target) {
        if (pipeline.enabled) learned.finer(judge);
        const level = learned.next(judge);
        if (pipeline.enabled) picture.finer?.(learned.fine);
        picture.apply(level);
        reset();
      }
    }
    if (live && budget.target && !document.hidden) {
      if (lastFrame) {
        // The smoothed panel value can remain unchanged for many frames.
        // A single query must never count as a window of GPU evidence.
        judge.add(now - lastFrame, freshGpu, budget.scale, pipeline.enabled ? LOWEST : 1, lastBusy);
        freshGpu = 0;
        if (!target.disabled && pipeline.enabled) budget.observeCadence(now - lastFrame, lastBusy);
      }
      lastFrame = now;
    }
    // Keep the previous frame's actual submission time separate from the
    // smoothed budget estimate. Never count an idle, menu or replay interval.
    if (mode && !document.hidden && focused) {
      const width = gl.drawingBufferWidth, height = gl.drawingBufferHeight;
      if (!meta || mode !== meta.mode || width !== meta.width || height !== meta.height ||
          meta.targetFps !== budget.target) {
        resetDrive();
        meta = { width, height, mode, targetFps: budget.target };
      }
      if (previousDrive !== null) {
        const frame = drive.add(now - previousDrive, lastBusy, null, lastScale, renderer.info.programs?.length, lastProbe, now);
        if (submittedQuery && frame != null) {
          submittedQuery.drive = meta;
          submittedQuery.frame = frame;
        }
        if (save?.disabled) save.disabled = false;
      }
      previousDrive = now;
    } else if (previousDrive !== null) interruptDrive(document.hidden ? "hidden" : focused ? "inactive" : "unfocused");
    submittedQuery = null;
    const adaptive = live && !target.disabled && budget.target && pipeline.enabled && !document.hidden;
    if (timer.ext && (adaptive || visible) && !document.hidden) {
      if (cadence.due(now)) {
        const ms = timer.poll();
        if (ms != null && ms > 0) {
          const sample = timer.completed;
          if (meta && sample.drive === meta) drive.resolveGpu(sample.frame, ms);
          gpu = gpu ? gpu * .78 + ms * .22 : ms;
          if (adaptive) { freshGpu = ms; budget.sample(ms, sample.busyMs); }
        }
        pipeline.scale = adaptive ? budget.scale : 1;
        timer.begin();
      }
    } else if (adaptive) {
      if (rafLast && now > rafLast) budget.sampleFrame(now - rafLast, busy);
      rafLast = now;
      pipeline.scale = budget.scale;
    } else {
      rafLast = 0;
      pipeline.scale = 1;
    }
    if (adaptive) pressure(budget.processorBound);
    lastScale = pipeline.enabled ? pipeline.scale : 1;
    if (visible) {
      if (!start) start = now;
      if (last && now>last) times[count++ % times.length] = now-last;
      last = now;
      if (now-start >= 500) {
        const sorted = times.slice(0,Math.min(count,times.length)).sort();
        const p95 = sorted[Math.floor(.95*sorted.length)] ?? 0;
        $("frameRate").textContent = Math.round(frames*1000/(now-start));
        $("gpuTime").textContent = gpu ? gpu.toFixed(1) + " ms" : "—";
        $("slowFrame").textContent = p95.toFixed(1) + " ms";
        $("pixelCount").textContent = Math.floor(gl.drawingBufferWidth*pipeline.scale) + " × " +
          Math.floor(gl.drawingBufferHeight*pipeline.scale);
        start = now;
        frames = 0;
      }
      frames++;
    }
  }
  // All three timestamps share the browser's local monotonic clock.
  function control(due, sample, step) {
    if (previousDrive !== null && groupedDrive(meta.mode))
      drive.control(due, sample, step);
  }
  function end(probe = 0) {
    const slot = timer.end();
    const submitted = performance.now();
    drive.submit(submitted);
    const took = lastBusy = submitted - began;
    lastProbe = probe;
    if (slot) {
      slot.busyMs = took;
      if (previousDrive !== null) submittedQuery = slot;
    }
    busy += (took - busy) * (busy ? 0.2 : 1);
  }
  return { begin, end, control, choose, reset, resetDrive, driveReport: () => drive.report(meta), get level() { return learned.level; }, get fine() { return learned.fine; } };
}
