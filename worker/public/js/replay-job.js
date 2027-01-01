import { Sim } from "./sim.js";
import { PaceBook } from "./pace.js";
import { guideLap } from "./guide-lap.js";
import { packLog } from "./lap-store.js";
import { ReplayTape } from "./replay.js";
import { parseTrack, fnv1a64 } from "./track.js";
import { LapChannels, ldFile } from "./motec.js";

// Both paths run the same controller and verifier. The worker gets a clone
// of the compiled module, track bytes and inputs, never the live instance.
export async function buildRecording(job, progress, signal, background = false) {
  const { module, trackBuffer, practice, wet, source } = job;
  const track = parseTrack(trackBuffer);
  const book = new PaceBook("",trackBuffer,practice,wet);
  const guide = source === "guide";
  const opts = { signal, module, background, progress: p=>progress(guide ? .5+p*.5 : p) };
  if (source === "best") return book.review(job.best, opts);
  let log = job.log;
  if (guide) {
    log = await guideLap(await Sim.instantiate(module), track, {
      signal, wet, background, colliders: book._worldColliders(), progress: p=>progress(p*.5),
    });
    progress(.5);
  }
  return book.replay(log,fnv1a64(track.bytes),opts);
}

/** What a stored lap needs before it can be a ghost, and the lap itself packed for storing. For the worker. */
export async function buildTrace({ module, trackBuffer, practice, wet, log, unchecked }) {
  const book = new PaceBook("", trackBuffer, practice, wet), hash = unchecked ? 0n : fnv1a64(book.track);
  const [{ tape, ...reference }, pack] = await Promise.all([
    book.replay(log, hash, { module, background: true, tape: false }, unchecked), packLog(log),
  ]);
  return { reference, pack };
}

/** A lap driven again and written down for MoTeC i2: { bytes } of an .ld file. facts: driver, venue, session and the like. */
export async function buildMotec({ module, trackBuffer, practice, wet, log, facts }, progress, signal, background = false) {
  const { center } = parseTrack(trackBuffer), book = new PaceBook("", trackBuffer, practice, wet);
  const length = center.reduce((sum, p, i) => sum + Math.hypot(...p.map((x, k) => x - center[(i + 1) % center.length][k])), 0);
  const ticks = new DataView(log.buffer ?? log, log.byteOffset ?? 0).getUint32(16, true), channels = new LapChannels(ticks, length);
  await book.replay(log, fnv1a64(book.track), {
    module, background, signal, progress, tape: false, each: (...tick) => channels.take(...tick),
  });
  return { bytes: ldFile({ ...facts, channels: channels.list }) };
}

/** The same in a worker, or on the page where there is none. */
export async function motecLap(job, signal = new AbortController().signal) {
  let made = null;
  if (typeof Worker !== "undefined") {
    try { made = await runWorker({ ...job, source: "motec" }, () => {}, signal); }
    catch (error) { if (error.name !== "SecurityError") throw error; }
  }
  signal.throwIfAborted();
  return (made ?? await buildMotec(job, () => {}, signal)).bytes;
}

/** Null when this browser gives us no worker: then the caller does the same on the page. Errors are about the lap. */
export async function traceInWorker(job) {
  if (typeof Worker === "undefined" || !Sim.module) return null;
  const stop = new AbortController();
  try {
    return await runWorker({ ...job, source: "trace", module: Sim.module }, () => {}, stop.signal);
  } catch (error) {
    if (error.name !== "SecurityError") throw error;
    return null;
  }
}

function runWorker(job, progress, signal) {
  return new Promise((resolve,reject) => {
    const worker = new Worker(new URL("./replay-worker.js",import.meta.url), {type:"module",name:"APEX replay"});
    function finish(value) {
      worker.terminate();
      signal.removeEventListener("abort",abort);
      resolve(value);
    }
    function abort() {
      finish(null);
    }
    signal.addEventListener("abort",abort,{once:true});
    // Worker construction or module loading can be blocked in embedded
    // browsers. Only transport failures fall back to the time-sliced path.
    worker.onerror = event => { event.preventDefault(); finish(null); };
    worker.onmessageerror = () => finish(null);
    worker.onmessage = ({data}) => {
      if (data.progress !== undefined) return progress(data.progress);
      if (data.error) {
        worker.terminate();
        signal.removeEventListener("abort",abort);
        reject(new Error(data.error));
        return;
      }
      finish(data);
    };
    try { worker.postMessage(job); } catch { finish(null); }
  });
}

export async function prepareRecording(job, progress, signal) {
  signal.throwIfAborted();
  let result = null;
  if (typeof Worker !== "undefined") {
    try { result = await runWorker(job, progress, signal); }
    catch (error) {
      if (error.name !== "SecurityError") throw error;
    }
  }
  signal.throwIfAborted();
  if (!result) return buildRecording(job, progress, signal);
  const { reference, frames, world } = result;
  reference.tape = new ReplayTape(reference.lapTicks,reference.ticks,frames,world);
  return reference;
}
