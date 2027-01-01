// Downloads for a bad connection: a request that has gone quiet is given up and made again, a busy server gets time.
// Whatever then still fails is the caller's to deal with: a missing picture never stops the game, a missing circuit asks.

import { firstLevel, halves, handheld } from "./graphics-levels.js";

export const PATIENCE = { quiet: 15_000, pauses: [1000, 3000, 8000] };
export const FOR_EXTRAS = { pauses: [1000] }; // pictures the game can do without
let first = Promise.resolve();
/** Until the function this gives back is called, startFirst() waits: what the start needs has the line to itself. */
export function holdExtras() { let go; first = new Promise((resolve) => { go = resolve; }); return go; }
/** For everything big that is only seen later: people close by, camps, crews. */
export const startFirst = () => first;
const busy = (status) => status >= 500 || status === 408 || status === 425 || status === 429;
let told = null;
/** f(attempt, of) is called before each further attempt for something the game needs. */
export const onRetry = (f) => { told = f; };

/** Like fetch, but the answer is here completely. Any answer that waiting cannot change, such as a 404, comes back as it is. */
export async function get(url, { quiet = PATIENCE.quiet, pauses = PATIENCE.pauses, ...options } = {}) {
  for (let turn = 0; ; turn++) {
    const last = turn >= pauses.length;
    try {
      const response = await whole(url, quiet, options);
      if (last || !busy(response.status)) return response;
    } catch (error) {
      if (last) throw error;
    }
    if (pauses.length > 1) told?.(turn + 2, pauses.length + 1);
    await new Promise((resolve) => setTimeout(resolve, pauses[turn]));
  }
}

async function whole(url, quiet, options) {
  const stop = new AbortController();
  let timer;
  const alive = () => { clearTimeout(timer); timer = setTimeout(() => stop.abort(new Error("no answer")), quiet); };
  alive();
  try {
    const response = await fetch(url, { ...options, signal: stop.signal }), parts = [];
    if (!response.body) return response;
    for (const reader = response.body.getReader(); ;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      alive();
    }
    return new Response(new Blob(parts), { status: response.status, statusText: response.statusText, headers: response.headers });
  } finally { clearTimeout(timer); }
}

// The low step of the picture takes every large picture at half its size: a quarter of the memory on the graphics card.
// Settled before the first one is asked for, which is while the modules load; a change of the step counts from the next visit on.
// A telephone cannot pack its pictures (texture-pack.js) and shows them small: it takes the halves unless its owner asks for "high".
export const LOW_PICTURES = (() => {
  try {
    const own = localStorage.getItem("sttr-picture");
    if (handheld()) return own !== "high";
    return own && own !== "auto" ? own === "low" : halves(JSON.parse(localStorage.getItem("sttr-picture-learned"))?.[0], firstLevel());
  } catch { return handheld(); } // Some in-app browsers disable storage.
})();
/** Half of a picture, or the picture itself where that is wanted or cannot be helped. `flip`: upside down, as textures of three.js are by default. */
export async function sized(image, flip = false, least = 1024) {
  if (!LOW_PICTURES || !(Math.max(image?.width, image?.height) >= least) || typeof createImageBitmap !== "function") return image;
  try {
    return await createImageBitmap(image, { resizeWidth: Math.max(1, image.width >> 1), resizeHeight: Math.max(1, image.height >> 1), resizeQuality: "high",
      premultiplyAlpha: "none", colorSpaceConversion: "none", imageOrientation: flip ? "flipY" : "none" });
  } catch { return image; }
}
/** The same for a texture that has just been loaded and was not shown yet. */
export async function sizedTexture(t, flip = t.flipY) {
  const image = await sized(t.image, flip);
  if (image === t.image) t.flipY = flip;
  else { t.image = image; t.flipY = false; }
  return t;
}

/** Gives a texture its picture with the pixels unpacked beside the game, not in the middle of the first draw. Once they are
 *  on the card the file takes their place again: it is small, and all that new graphics need after the old ones were lost. */
export async function unpack(t, image, blob, flip = t.flipY) {
  let pixels = null;
  if (typeof createImageBitmap === "function") {
    try { pixels = await createImageBitmap(blob, { premultiplyAlpha: "none", colorSpaceConversion: "none", imageOrientation: flip ? "flipY" : "none" }); } catch { /* then at the first draw */ }
  }
  t.image = pixels ?? image;
  t.flipY = pixels ? false : flip;
  if (pixels) t.onUpdate = () => { t.onUpdate = null; t.image = image; t.flipY = flip; pixels.close(); };
  return t;
}

let upload = null, staged = Promise.resolve();
export function stageSceneryWith(send) { upload = send; }
/** Upload a complete set after all of its files decode. One missing image
 * leaves the simple models in use without stranding any textures on the GPU. */
export function stageScenery(textures) {
  if (!upload) return Promise.resolve(textures);
  const send = upload;
  const next = staged.then(async () => {
    try {
      for (const texture of textures) await send(texture);
      return textures;
    } catch (error) {
      for (const texture of textures) {
        texture.dispose();
        texture.image?.close?.();
      }
      throw error;
    }
  });
  staged = next.catch(() => {});
  return next;
}

/** Decode unflipped scenery images off the draw path. Colour conversion
 * stays with the material so normal maps and masks keep their data. */
export function sceneryImage(url) {
  return picture(url, async (here, compact, blob) => {
    let image;
    if (typeof createImageBitmap === "function") {
      try {
        image = await createImageBitmap(blob, { premultiplyAlpha: "none", colorSpaceConversion: "none" });
      } catch { /* A browser may only support this image format in an image element. */ }
    }
    if (!image) {
      image = new Image();
      if (image.decode) {
        image.src = here;
        await image.decode();
      } else {
        await new Promise((resolve, reject) => {
          image.onload = resolve;
          image.onerror = reject;
          image.src = here;
        });
      }
    }
    const result = compact ? image : await sized(image);
    if (result !== image) image.close?.();
    return result;
  });
}

/** The second argument tells the decoder when the file is already half size.
 *  An older build or the practice server can still use the original file. */
export async function picture(url, load, options = FOR_EXTRAS) {
  const compact = LOW_PICTURES && globalThis.apexMobilePictures?.[url];
  let response = await get(compact || url, options);
  if (compact && response.status === 404) response = await get(url, options);
  else if (compact && response.ok) return decode(response, load, true);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  return decode(response, load, false);
}

async function decode(response, load, compact) {
  const blob = await response.blob(), here = URL.createObjectURL(blob);
  try { return await load(here, compact, blob); } finally { URL.revokeObjectURL(here); }
}
