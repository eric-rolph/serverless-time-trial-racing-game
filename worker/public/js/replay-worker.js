import { buildMotec, buildRecording, buildTrace } from "./replay-job.js";

self.onmessage = async ({data}) => {
  try {
    if (data.source === "trace") {
      const {reference, pack} = await buildTrace(data);
      self.postMessage({reference, pack}, [reference.progress.buffer, reference.path, pack.buffer]);
      return;
    }
    if (data.source === "motec") {
      const made = await buildMotec(data, () => {}, undefined, true);
      self.postMessage(made, [made.bytes.buffer]);
      return;
    }
    const {tape, ...reference} = await buildRecording(data,
      progress => self.postMessage({progress}), undefined, true);
    // Send large, read-only arrays by ownership transfer. The UI creates
    // its own playback cursor and two reusable interpolation snapshots.
    const world = tape.world.saved;
    self.postMessage({reference, frames:tape.data, world}, [
      tape.data, world.hits.buffer, world.moves.buffer, reference.progress.buffer, reference.ticks.buffer,
      ...["speed","brake","tick","x","z"].map(key=>reference.graph[key].buffer),
    ]);
  } catch (error) {
    self.postMessage({error:String(error.message || error)});
  }
};
