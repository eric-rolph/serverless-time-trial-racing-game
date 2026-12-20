import { FrameBudget, GpuTimer } from "./frame-budget.js";

const $ = id=>document.getElementById(id);
const targetKey = "sttr-frame-target";
const statsKey = "sttr-engine-stats";
const storageGet = k => { try { return localStorage.getItem(k); } catch { return null; } };
const storageSet = (k, v) => { try { localStorage.setItem(k, v); } catch {} };

export function graphicsControls(renderer, pipeline) {
  const target = $("frameTarget"), stats = $("engineStats"), panel = $("frameMeter");
  const gl = renderer.getContext();
  let timer = new GpuTimer(gl);
  const saved = storageGet(targetKey);
  if (Array.from(target.options).some(o=>o.value===saved)) target.value = saved;
  const budget = new FrameBudget(Number(target.value));
  let live = false, visible = false, gpu = 0, frames = 0, start = 0, nextQuery = 0;
  const times = new Float32Array(240);
  let last = 0, rafLast = 0, count = 0;

  function reset() {
    timer.clear();
    budget.reset(Number(target.value));
    pipeline.scale = 1;
    live = false;
    gpu = frames = start = last = rafLast = count = nextQuery = 0;
  }

  function refresh() {
    reset();
    const postReady = Boolean(pipeline.enabled && $("postFx").checked);
    const hasGpuTimer = Boolean(timer.ext);
    const canAdapt = postReady;
    target.disabled = !canAdapt;
    $("frameHint").textContent = !postReady
      ? "Enable Post-FX for dynamic scale"
      : !budget.target
        ? "Fixed"
        : hasGpuTimer
          ? "Dynamic scale"
          : "Dynamic scale (frame pacing)";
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

  function begin(now, active) {
    if (active !== live) {
      reset();
      live = active;
    }
    const adaptive = live && !target.disabled && budget.target && pipeline.enabled;
    if (!adaptive && !visible) return;
    if (timer.ext) {
      if (now >= nextQuery) {
        const ms = timer.poll();
        if (ms != null && ms > 0) {
          gpu = gpu ? gpu * .78 + ms * .22 : ms;
          if (adaptive) budget.sample(ms);
        }
        pipeline.scale = adaptive ? budget.scale : 1;
        timer.begin();
        nextQuery = now + 48;
      }
    } else if (adaptive) {
      // Cross-browser smooth rAF frame-time governor fallback (skip hidden tabs)
      const hidden = typeof document !== "undefined" && document.hidden;
      if (!hidden && rafLast && now > rafLast) {
        budget.sampleFrame(now - rafLast);
      }
      rafLast = hidden ? 0 : now;
      pipeline.scale = budget.scale;
    } else {
      rafLast = 0;
      pipeline.scale = 1;
    }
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
  return { begin, end:()=>timer.end(), reset, toggle:()=>stats.click() };
}
