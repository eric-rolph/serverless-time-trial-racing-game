// Does the picture reach the screen? A telephone's graphics driver may refuse a shader that every computer takes, and then WebGL
// says nothing: the canvas stays empty and the game runs on behind it. So the first pictures are looked at, and where nothing has
// arrived the next simpler way of drawing takes over. Which one was needed is kept for this graphics card.

/** From the richest way to the plainest: the whole last step, one without the visor and lens effects, no picture effects at all. */
export const WAYS = ["full", "light", "plain"];
// Count up when a shader has been made easier: every card then gets another chance at the whole picture.
const SINCE = 2;
const KEY = "sttr-picture-way", ROWS = [0.2, 0.45, 0.7];

/** "ok", "empty" (nothing was drawn), "black", or "unknown" where nobody can tell. Ask right after drawing, in the same turn. */
export function pictureArrives(gl) {
  if (!gl || gl.isContextLost()) return "unknown";
  const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight, row = new Uint8Array(w * 4);
  if (!w || !h) return "unknown";
  const was = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING), into = gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING);
  let drawn = 0, lit = 0, read = 0;
  gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
  for (const at of ROWS) {
    row.fill(77); // a browser that hides what is on the canvas leaves this, or fills in the same value everywhere
    gl.readPixels(0, Math.floor(h * at), w, 1, gl.RGBA, gl.UNSIGNED_BYTE, row);
    if (row[0] === 77 && row[3] === 77 && row[w * 2] === 77) continue;
    read++;
    for (let i = 0; i < row.length; i += 4) {
      if (row[i + 3]) drawn++;
      if (row[i] > 4 || row[i + 1] > 4 || row[i + 2] > 4) lit++;
    }
  }
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, into);
  gl.bindFramebuffer(gl.READ_FRAMEBUFFER, was);
  if (!read) return "unknown";
  const all = read * w;
  return drawn < all * 0.02 ? "empty" : lit < all * 0.02 ? "black" : "ok";
}

/** What to remember: the way that worked on this card. `store` has get and set. */
export function wayFor(store, card) {
  try { const kept = JSON.parse(store.get(KEY)); return kept?.card === card && kept.since === SINCE && WAYS.includes(kept.way) ? kept.way : WAYS[0]; } catch { return WAYS[0]; }
}
export function keepWay(store, card, way) { store.set(KEY, JSON.stringify({ card, way, since: SINCE })); }

/** The next plainer way, or null after the last one. */
export const plainer = (way) => WAYS[WAYS.indexOf(way) + 1] ?? null;

/** As many pictures as a fragment shader may read on every device seen so far: a Pixel 11 with its PowerVR chip takes 13, others 16. */
export const MOST_TEXTURES = 13;
/** How many pictures the fragment shader of a program reads. */
export function texturesOf(gl, program, source) {
  let n = 0;
  for (let i = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) - 1; i >= 0; i--) {
    const { name, size } = gl.getActiveUniform(program, i);
    if (new RegExp(`uniform[^;]*sampler[^;]*\\b${name.replace(/\[.*/, "")}\\b`).test(source)) n += size;
  }
  return n;
}

/** Every program the driver has refused, with its words. */
export function refused(gl, programs) {
  const list = [];
  for (const p of programs ?? []) {
    if (!p.program || gl.getProgramParameter(p.program, gl.LINK_STATUS)) continue;
    const said = [gl.getProgramInfoLog(p.program), gl.getShaderInfoLog(p.vertexShader), gl.getShaderInfoLog(p.fragmentShader)].filter(Boolean).join(" | ");
    list.push(`${p.name || p.type}: ${said.replace(/\s+/g, " ").slice(0, 300) || "no reason given"}`);
  }
  return list;
}

const cards = new WeakMap();
/** The nickname of the graphics card, as far as the browser tells it. Asked once: while shaders are built the answer waits behind them. */
export function cardOf(gl) {
  let card = cards.get(gl);
  if (card === undefined) {
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    cards.set(gl, card = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? ""));
  }
  return card;
}
