import { DrivePerformance } from "./drive-performance.js";
import { FrameBudget, GpuTimer, LOWEST } from "./frame-budget.js";
import { AutoLevel, firstLevel, Judge } from "./graphics-levels.js";

const $ = id=>document.getElementById(id);
const targetKey = "sttr-frame-target";
const statsKey = "sttr-engine-stats";
const storageGet = k => { try { return localStorage.getItem(k); } catch { return null; } };
const storageSet = (k, v) => { try { localStorage.setItem(k, v); } catch {} };

/** `picture`: { automatic(), apply(level), finer(times), size() }, asked and told when nobody drives. size() is the canvas without what finer() adds. */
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
  let live = false, visible = false, gpu = 0, frames = 0, start = 0, nextQuery = 0;
  const times = new Float32Array(240);
  let last = 0, rafLast = 0, count = 0;

  const drive = new DrivePerformance();
  let previousDrive = null, lastBusy = 0, lastScale = 1, meta = null;
  const save = $("saveDriveStats");
  function resetDrive() {
    previousDrive = meta = null;
    drive.reset();
    if (save) save.disabled = true;
  }
  if (save) {
    save.disabled = true;
    save.onclick = () => drive.download(meta);
  }
  document.addEventListener("visibilitychange", () => { previousDrive = null; lastFrame = rafLast = 0; });
  function reset() {
    previousDrive = null;
    timer.clear();
    if (learned.place !== place()) learned.move(place());
    budget.reset(Number(target.value), learned.scale);
    if (judge.budget !== (budget.target ? 1000 / budget.target : 0)) judge.setTarget(budget.target);
    lastFrame = 0;
    pipeline.scale = budget.scale;
    pipeline.processorBound = false;
    live = false;
    gpu = frames = start = last = rafLast = count = nextQuery = 0;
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
      if (live && budget.target && pipeline.enabled) learned.learnScale(budget.scale);
      reset();
      live = active;
      settle = live ? 0 : now + 900; // another picture takes a moment to build: not while a result is just appearing
    }
    if (settle && now > settle) {
      settle = 0;
      if (picture?.automatic() && budget.target) {
        if (pipeline.enabled) picture.finer?.(learned.finer(judge));
        picture.apply(learned.next(judge));
        reset();
      }
    }
    if (live && budget.target) {
      if (lastFrame) {
        judge.add(now - lastFrame, gpu, budget.scale, pipeline.enabled ? LOWEST : 1);
        if (!target.disabled && pipeline.enabled && !document.hidden) {
          budget.observeCadence(now - lastFrame, busy);
          pipeline.processorBound = budget.processorBound;
        }
      }
      lastFrame = now;
    }
    const adaptive = live && !target.disabled && budget.target && pipeline.enabled;
    let sample = null;
    if (timer.ext && (adaptive || visible)) {
      if (now >= nextQuery) {
        const ms = timer.poll();
        if (ms != null && ms > 0) {
          sample = ms;
          gpu = gpu ? gpu * .78 + ms * .22 : ms;
          if (adaptive) { budget.sample(ms, busy); pipeline.processorBound = budget.processorBound; }
        }
        pipeline.scale = adaptive ? budget.scale : 1;
        timer.begin();
        nextQuery = now + 48;
      }
    } else if (adaptive) {
      // Cross-browser smooth rAF frame-time governor fallback (skip hidden tabs)
      const hidden = typeof document !== "undefined" && document.hidden;
      if (!hidden && rafLast && now > rafLast) {
        budget.sampleFrame(now - rafLast, busy);
        pipeline.processorBound = budget.processorBound;
      }
      rafLast = hidden ? 0 : now;
      pipeline.scale = budget.scale;
    } else {
      rafLast = 0;
      pipeline.scale = 1;
    }
    // Keep the previous frame's actual submission time separate from the
    // smoothed budget estimate. Never count an idle, menu or replay interval.
    if (mode && !document.hidden) {
      const width = gl.drawingBufferWidth, height = gl.drawingBufferHeight;
      if (!meta || mode !== meta.mode || width !== meta.width || height !== meta.height ||
          meta.targetFps !== budget.target) {
        resetDrive();
        meta = { width, height, mode, targetFps: budget.target };
      }
      if (previousDrive !== null) {
        drive.add(now - previousDrive, lastBusy, sample, lastScale, renderer.info.programs?.length);
        if (save?.disabled) save.disabled = false;
      }
      previousDrive = now;
      lastScale = pipeline.enabled ? pipeline.scale : 1;
    } else previousDrive = null;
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
    if (previousDrive !== null && (meta.mode === "online" || meta.mode === "mixed"))
      drive.control(due, sample, step);
  }
  function end() {
    timer.end();
    const submitted = performance.now();
    drive.submit(submitted);
    const took = lastBusy = submitted - began;
    busy += (took - busy) * (busy ? 0.2 : 1);
  }
  return { begin, end, control, reset, resetDrive, driveReport: () => drive.report(meta), get level() { return learned.level; }, get fine() { return learned.fine; } };
}
