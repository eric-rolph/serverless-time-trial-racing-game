// The models of the venues and the service vehicles are nothing but numbers. A worker makes them while the page lays the
// track and builds the car. The page makes for itself whatever does not come, or not in time: the same, only later.
const PATIENCE = 1500; // ms. Making them takes the page itself about half a second on a fast computer

/** Starts the worker. Gives back a function: the promise of the models, or of null. */
export function modelsAhead(trackBuffer) {
  if (typeof Worker !== "function" || navigator.hardwareConcurrency < 4) return undefined;
  let worker = null;
  const coming = new Promise((resolve) => {
    try {
      worker = new Worker(new URL("./camp-worker.js", import.meta.url), { type: "module", name: "models ahead" });
      worker.onmessage = ({ data }) => resolve(data.error ? null : data);
      worker.onerror = () => resolve(null);
      worker.postMessage({ track: trackBuffer });
    } catch { resolve(null); }
  });
  return () => Promise.race([coming, new Promise((resolve) => setTimeout(resolve, PATIENCE, null))]).finally(() => worker?.terminate());
}
