// One error must not end the game. A frame that fails is skipped; when several fail in a row the picture would only
// stand still, so drawing stops and the player gets a way out.

const IN_A_ROW = 3;

/** draw(now) for every frame of the screen. stopped(error) is called once when it cannot go on; go() starts again. */
export function guardFrames(draw, stopped, ask = (f) => requestAnimationFrame(f)) {
  let failed = 0, running = false, lastMessage = "";
  const frame = (now) => {
    if (!running) return;
    ask(frame);
    try {
      draw(now);
      failed = 0;
    } catch (error) {
      if (String(error?.message) !== lastMessage) console.error(error); // once, not sixty times a second
      lastMessage = String(error?.message);
      if (++failed < IN_A_ROW) return;
      running = false;
      stopped(error);
    }
  };
  const go = () => {
    if (running) return;
    failed = 0;
    running = true;
    ask(frame);
  };
  go();
  return { go, get running() { return running; } };
}

const KINDS = ["Buffer", "Texture", "Framebuffer", "Renderbuffer", "VertexArray", "Program", "Shader", "Query", "Sampler"];
/**
 * To be called when the graphics card has dropped the picture. Everything made until then is gone with it, but three.js
 * still asks to delete it whenever its owner is disposed of later, and WebGL answers each time with an error that would
 * hide a real one. From here on only what was made afterwards is deleted.
 */
export function letLostObjectsGo(gl) {
  const real = Object.getPrototypeOf(gl), ours = new WeakSet();
  for (const kind of KINDS) {
    const make = real[`create${kind}`], drop = real[`delete${kind}`];
    if (!make || !drop) continue;
    gl[`create${kind}`] = (...args) => { const o = make.apply(gl, args); if (o) ours.add(o); return o; };
    gl[`delete${kind}`] = (o) => { if (o && ours.has(o)) drop.call(gl, o); };
  }
}
