import { Sim } from "./sim.js";
import { PaceBook } from "./pace.js";
import { guideLap } from "./guide-lap.js";
import { ReplayTape } from "./replay.js";
import { parseTrack, fnv1a64 } from "./track.js";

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
    if (!practice) throw new Error("Guide laps require local practice");
    log = await guideLap(await Sim.instantiate(module), track, {
      signal, wet, background, colliders: book._worldColliders(), progress: p=>progress(p*.5),
    });
    progress(.5);
  }
  return book.replay(log,fnv1a64(track.bytes),opts);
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
