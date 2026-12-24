// Pictures lie packed on the graphics card: BC7, a quarter of the size, made by the card itself while a picture is loaded.
// three.js notices nothing. It asks WebGL for room, hands over the picture and asks for the smaller copies; in between
// this file takes the picture, lets a shader pack it with all its copies and puts only the result into the texture.
// Pictures that are painted again and again stay as they are. Where the card does not know BC7 (telephones) the low step of
// the picture leaves out the largest copy of the large ones, which saves as much; otherwise all stays as it was.

const LEAST = 256 * 256, LARGE = 512 * 512; // smaller ones are not worth the trouble
const SRGB8 = 0x8c43, RGBA8 = 0x8058, FLAT = 0x0de1, LAYERS = 0x8c1a;
const live = new WeakSet();
/** For a canvas that is painted again while somebody drives. */
export function repainted(canvas) { if (canvas) live.add(canvas); return canvas; }

const VERTEX = "#version 300 es\nvoid main() { gl_Position = vec4(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0, 0.0, 1.0); }";
// Mode 6: one line through the colours of a block of 4 x 4, two ends of 7 bits and a shared lowest one, 16 steps between them.
const FRAGMENT = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D;
uniform sampler2D uFrom; uniform int uWide, uCopies; uniform ivec3 uCopy[16]; uniform bool uSrgb;
out uvec4 packed;
vec4 c[16];
int near(vec4 x, vec4 a, vec4 d, float l) { return int(clamp(dot(x - a, d) * l * 15.0 + 0.5, 0.0, 15.0)); }
float share(int i) { return float((i * 64 + 7) / 15); }
void ends(vec4 e, out ivec4 q, out int low) {
  ivec4 q0 = ivec4(clamp(floor(e * 0.5 + 0.5), 0.0, 127.0)), q1 = ivec4(clamp(floor((e - 1.0) * 0.5 + 0.5), 0.0, 127.0));
  vec4 d0 = e - vec4(q0 * 2), d1 = e - vec4(q1 * 2 + 1);
  low = dot(d1, d1) < dot(d0, d0) ? 1 : 0; q = low == 1 ? q1 : q0;
}
void main() {
  int n = int(gl_FragCoord.y) * uWide + int(gl_FragCoord.x), at = 0;
  for (int k = 1; k < uCopies; k++) if (n >= uCopy[k].x) at = k;
  ivec2 size = uCopy[at].yz; n -= uCopy[at].x;
  int across = (size.x + 3) / 4; ivec2 corner = ivec2(n % across, n / across) * 4;
  vec4 mid = vec4(0.0), lo = vec4(255.0), hi = vec4(0.0);
  for (int i = 0; i < 16; i++) {
    vec4 t = texelFetch(uFrom, min(corner + ivec2(i & 3, i >> 2), size - 1), at);
    if (uSrgb) t.rgb = mix(t.rgb * 12.92, 1.055 * pow(max(t.rgb, vec3(1e-5)), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, t.rgb));
    t = floor(t * 255.0 + 0.5); c[i] = t; mid += t; lo = min(lo, t); hi = max(hi, t);
  }
  mid /= 16.0;
  vec4 cx = vec4(0.0), cy = vec4(0.0), cz = vec4(0.0), cw = vec4(0.0);
  for (int i = 0; i < 16; i++) { vec4 d = c[i] - mid; cx += d * d.x; cy += d * d.y; cz += d * d.z; cw += d * d.w; }
  mat4 C = mat4(cx, cy, cz, cw); vec4 v = (hi - lo) * vec4(1.0, cx.y < 0.0 ? -1.0 : 1.0, cx.z < 0.0 ? -1.0 : 1.0, cx.w < 0.0 ? -1.0 : 1.0) + 1e-3;
  for (int k = 0; k < 6; k++) { v = C * v; v /= max(max(abs(v.x), abs(v.y)), max(max(abs(v.z), abs(v.w)), 1e-6)); }
  v /= max(length(v), 1e-6);
  float from = 1e9, to = -1e9;
  for (int i = 0; i < 16; i++) { float t = dot(c[i] - mid, v); from = min(from, t); to = max(to, t); }
  vec4 a = clamp(mid + v * from, 0.0, 255.0), b = clamp(mid + v * to, 0.0, 255.0);
  float best = 1e18; ivec4 qa, qb; int pa, pb;
  for (int k = 0; k < 3; k++) { // the ends that suit the chosen steps best, twice over
    ivec4 na, nb; int la, lb; ends(a, na, la); ends(b, nb, lb);
    vec4 A = vec4(na * 2 + la), D = vec4(nb * 2 + lb) - A; float l = 1.0 / max(dot(D, D), 1e-6), wrong = 0.0, aa = 0.0, ab = 0.0, bb = 0.0; vec4 ta = vec4(0.0), tb = vec4(0.0);
    for (int i = 0; i < 16; i++) {
      float w = share(near(c[i], A, D, l)) / 64.0; vec4 d = floor(A + D * w + 0.5) - c[i]; wrong += dot(d, d);
      aa += (1.0 - w) * (1.0 - w); ab += (1.0 - w) * w; bb += w * w; ta += (1.0 - w) * c[i]; tb += w * c[i];
    }
    if (wrong < best) { best = wrong; qa = na; qb = nb; pa = la; pb = lb; }
    float det = aa * bb - ab * ab; if (det < 1e-4) break;
    a = clamp((ta * bb - tb * ab) / det, 0.0, 255.0); b = clamp((tb * aa - ta * ab) / det, 0.0, 255.0);
  }
  vec4 A = vec4(qa * 2 + pa), D = vec4(qb * 2 + pb) - A; float l = 1.0 / max(dot(D, D), 1e-6);
  bool turn = near(c[0], A, D, l) > 7; // the first step has only three bits
  if (turn) { ivec4 q = qa; qa = qb; qb = q; int p = pa; pa = pb; pb = p; }
  uvec4 s = uvec4(qa), e = uvec4(qb); uint low = 0u, high = 0u;
  for (int i = 0; i < 16; i++) { uint k = uint(near(c[i], A, D, l)); if (turn) k = 15u - k; if (i == 0) low = k << 1; else if (i < 8) low |= k << (4 * i); else high |= k << (4 * (i - 8)); }
  packed = uvec4(64u | s.x << 7 | e.x << 14 | s.y << 21 | e.y << 28, e.y >> 4 | s.z << 3 | e.z << 10 | s.w << 17 | e.w << 24 | uint(pa) << 31, low | uint(pb), high);
}`;

/** Where the smaller copies of a picture lie in the row of blocks: [first block, width, height, blocks]. */
export function copiesOf(w, h) {
  const all = [];
  for (let k = 0, at = 0; ; k++) {
    const x = Math.max(1, w >> k), y = Math.max(1, h >> k), n = ((x + 3) >> 2) * ((y + 3) >> 2);
    all.push([at, x, y, n]);
    at += n;
    if (x === 1 && y === 1) return { all, blocks: at };
  }
}

const SWITCHES = ["BLEND", "CULL_FACE", "DEPTH_TEST", "SCISSOR_TEST", "STENCIL_TEST", "RASTERIZER_DISCARD"];
/** three.js believes to know what WebGL has been told, so all of it is put back. */
function remember(gl) {
  const get = (k) => gl.getParameter(gl[k]), on = SWITCHES.filter((k) => gl.isEnabled(gl[k]));
  const program = get("CURRENT_PROGRAM"), draw = get("DRAW_FRAMEBUFFER_BINDING"), read = get("READ_FRAMEBUFFER_BINDING"), vao = get("VERTEX_ARRAY_BINDING"), view = get("VIEWPORT"), mask = get("COLOR_WRITEMASK");
  const into = get("PIXEL_PACK_BUFFER_BINDING"), from = get("PIXEL_UNPACK_BUFFER_BINDING"), flat = get("TEXTURE_BINDING_2D"), flip = get("UNPACK_FLIP_Y_WEBGL"), alpha = get("UNPACK_PREMULTIPLY_ALPHA_WEBGL");
  for (const k of on) gl.disable(gl[k]);
  return () => {
    for (const k of on) gl.enable(gl[k]);
    gl.useProgram(program); gl.bindVertexArray(vao); gl.viewport(...view); gl.colorMask(...mask);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, draw); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, read);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, into); gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, from);
    gl.bindTexture(FLAT, flat); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, flip); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, alpha);
  };
}

const UNPACK = ["UNPACK_ROW_LENGTH", "UNPACK_IMAGE_HEIGHT", "UNPACK_SKIP_PIXELS", "UNPACK_SKIP_ROWS", "UNPACK_SKIP_IMAGES"];
/**
 * WebGL answers some questions only after the card has done all its work, shaders included. three.js asks five of them for
 * every picture it copies, and the packing asks for the view and the colours that are written. What the game itself has set is answered here, at once.
 */
export function answerAtOnce(gl) {
  const real = Object.getPrototypeOf(gl), told = new Map(), view = new Int32Array(4), mask = [true, true, true, true];
  let viewed = false;
  const start = () => { told.clear(); mask.fill(true); viewed = false; for (const k of UNPACK) told.set(gl[k], 0); };
  start();
  gl.canvas?.addEventListener?.("webglcontextrestored", start, true); // before three.js, which asks for the new view
  gl.pixelStorei = (k, v) => { told.set(k, v); real.pixelStorei.call(gl, k, v); };
  gl.viewport = (x, y, w, h) => { view[0] = x; view[1] = y; view[2] = w; view[3] = h; viewed = true; real.viewport.call(gl, x, y, w, h); };
  gl.colorMask = (r, g, b, a) => { mask[0] = r; mask[1] = g; mask[2] = b; mask[3] = a; real.colorMask.call(gl, r, g, b, a); };
  gl.getParameter = (k) => (k === gl.VIEWPORT && viewed ? view.slice() : k === gl.COLOR_WRITEMASK ? mask.slice() : told.has(k) ? told.get(k) : real.getParameter.call(gl, k));
}

const LATER = new WeakMap();
/**
 * Packs a texture that was put together on the card, in two halves so that nobody waits for the card. Null where nothing
 * can be packed; otherwise, once `ready`, `into(make)` fills the texture that `make` asks three.js for.
 */
export function packLater(renderer, t) {
  const own = renderer.properties?.get(t).__webglTexture;
  return (own && LATER.get(renderer.getContext())?.(own, t.colorSpace === "srgb" ? SRGB8 : RGBA8, t.image.width, t.image.height)) || null;
}

/** Shadow maps carry the depth in their colours. What three.js puts beside it only sorts the casters, and 16 bits do for that. */
export function slimShadows(gl) {
  const real = Object.getPrototypeOf(gl);
  gl.renderbufferStorage = (target, form, w, h) => real.renderbufferStorage.call(gl, target, form === gl.DEPTH_COMPONENT24 && w === h && w >= 1024 ? gl.DEPTH_COMPONENT16 : form, w, h);
}

/** Once for each renderer, before its first picture. Gives back a count of what was done, or null where the card cannot. `low`: the low step of the picture. */
export function packPictures(gl, low = false) {
  const real = Object.getPrototypeOf(gl), told = { pictures: 0, saved: 0, again: 0, ms: 0 }, done = new WeakMap(); // texture: { form, w, h }
  let kinds = null, tool = null, waiting = null, frame = null;
  const start = () => {
    kinds = gl.getExtension("EXT_texture_compression_bptc"); tool = waiting = frame = null;
    if (!kinds) return;
    const program = gl.createProgram();
    for (const [kind, text] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) { const s = gl.createShader(kind); gl.shaderSource(s, text); gl.compileShader(s); gl.attachShader(program, s); }
    gl.linkProgram(program); // asked about when the first picture comes; until then the driver works at it on the side
    tool = { program, good: null };
  };
  start();
  const halves = !kinds && low;
  if (!kinds && !halves) return null;
  gl.canvas?.addEventListener?.("webglcontextrestored", start);

  const ready = () => {
    if (!tool || gl.isContextLost()) return false;
    if (tool.good === null) {
      tool.good = gl.getProgramParameter(tool.program, gl.LINK_STATUS);
      if (!tool.good) console.warn("[texture-pack]", gl.getProgramInfoLog(tool.program));
      for (const k of ["uFrom", "uWide", "uCopies", "uCopy", "uSrgb"]) tool[k] = gl.getUniformLocation(tool.program, k);
      tool.frame = gl.createFramebuffer(); tool.corners = gl.createVertexArray();
    }
    return tool.good;
  };
  const fits = (levels, form, w, h) => levels > 1 && (form === SRGB8 || form === RGBA8) && !(w & 3) && !(h & 3) && (halves ? w * h >= LARGE && !gl.isContextLost() : w * h >= LEAST && ready());
  const formOf = (form) => (form === SRGB8 ? kinds.COMPRESSED_SRGB_ALPHA_BPTC_UNORM_EXT : kinds.COMPRESSED_RGBA_BPTC_UNORM_EXT);
  const bound = (target) => gl.getParameter(target === FLAT ? gl.TEXTURE_BINDING_2D : gl.TEXTURE_BINDING_2D_ARRAY);
  /** Room for one picture as it comes, with its copies. */
  const sheet = (form, w, h, levels) => { const t = gl.createTexture(); gl.bindTexture(FLAT, t); real.texStorage2D.call(gl, FLAT, levels, form, w, h); return t; };
  /** The picture in `from` becomes blocks in a buffer, all copies in one draw and one read. */
  const shrink = (from, { form, w, h }) => {
    const { all, blocks } = copiesOf(w, h), wide = w >> 2, high = Math.ceil(blocks / wide), back = remember(gl), result = gl.createTexture(), buffer = gl.createBuffer();
    gl.bindTexture(FLAT, result); real.texStorage2D.call(gl, FLAT, 1, gl.RGBA32UI, wide, high);
    gl.bindFramebuffer(gl.FRAMEBUFFER, tool.frame); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, FLAT, result, 0);
    gl.bindTexture(FLAT, from); gl.useProgram(tool.program); gl.bindVertexArray(tool.corners); gl.viewport(0, 0, wide, high); gl.colorMask(true, true, true, true);
    gl.uniform1i(tool.uFrom, gl.getParameter(gl.ACTIVE_TEXTURE) - gl.TEXTURE0); gl.uniform1i(tool.uWide, wide); gl.uniform1i(tool.uCopies, all.length); gl.uniform1i(tool.uSrgb, form === SRGB8 ? 1 : 0);
    gl.uniform3iv(tool.uCopy, all.flatMap(([at, x, y]) => [at, x, y]));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer); gl.bufferData(gl.PIXEL_PACK_BUFFER, wide * high * 16, gl.STREAM_COPY);
    gl.readPixels(0, 0, wide, high, gl.RGBA_INTEGER, gl.UNSIGNED_INT, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, FLAT, null, 0);
    back();
    gl.deleteTexture(result);
    return buffer;
  };
  /** The blocks go into the bound texture. */
  const fill = (buffer, target, layer, { form, w, h }) => {
    const into = formOf(form), { all, blocks } = copiesOf(w, h), was = gl.getParameter(gl.PIXEL_UNPACK_BUFFER_BINDING), flags = [gl.UNPACK_FLIP_Y_WEBGL, gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL].map((k) => [k, gl.getParameter(k)]);
    for (const [k] of flags) gl.pixelStorei(k, false);
    gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, buffer);
    all.forEach(([at, x, y, n], k) => (target === FLAT ? gl.compressedTexSubImage2D(FLAT, k, 0, 0, x, y, into, n * 16, at * 16) : gl.compressedTexSubImage3D(target, k, 0, 0, layer, x, y, 1, into, n * 16, at * 16)));
    gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, was);
    for (const [k, v] of flags) gl.pixelStorei(k, v);
    gl.deleteBuffer(buffer);
    told.pictures++; told.saved += blocks * 48;
  };
  /** All copies of the picture in `from` but the largest. */
  const halve = (from, goal, target, layer, { w, h }) => {
    const was = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING), { all } = copiesOf(w, h);
    gl.bindTexture(target, goal);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, frame ??= gl.createFramebuffer());
    all.forEach(([, x, y], k) => {
      if (!k) return;
      gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, FLAT, from, k);
      if (target === FLAT) gl.copyTexSubImage2D(FLAT, k - 1, 0, 0, 0, 0, x, y); else gl.copyTexSubImage3D(target, k - 1, 0, 0, layer, 0, 0, x, y);
    });
    gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, FLAT, null, 0);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, was);
    gl.deleteTexture(from);
    told.pictures++; told.saved += w * h * 4;
  };
  const pack = (from, goal, target, layer, kind) => {
    const began = performance.now();
    gl.bindTexture(FLAT, from); real.generateMipmap.call(gl, FLAT);
    if (halves) return halve(from, goal, target, layer, kind);
    const buffer = shrink(from, kind);
    gl.deleteTexture(from); gl.bindTexture(target, goal);
    fill(buffer, target, layer, kind);
    told.ms += performance.now() - began;
  };
  /** Room was asked for, but what came then is nothing to pack: three.js gets what it wanted. */
  const giveUp = () => {
    if (!waiting) return;
    const { goal, levels, form, w, h, from } = waiting, now = bound(FLAT);
    waiting = null;
    if (from) { gl.bindTexture(FLAT, goal); room(FLAT, goal, { form, w, h }); pack(from, goal, FLAT, 0, { form, w, h }); } else { gl.bindTexture(FLAT, goal); real.texStorage2D.call(gl, FLAT, levels, form, w, h); }
    if (now !== goal) gl.bindTexture(FLAT, now);
  };
  const room = (target, goal, { form, w, h, d }) => {
    if (done.has(goal)) return;
    const levels = copiesOf(w, h).all.length, size = halves ? [levels - 1, form, w >> 1, h >> 1] : [levels, formOf(form), w, h];
    if (target === FLAT) real.texStorage2D.call(gl, FLAT, ...size); else real.texStorage3D.call(gl, target, ...size, d);
    done.set(goal, { form, w, h });
  };

  let coming = null;
  LATER.set(gl, (from, form, w, h) => {
    if (halves || !fits(2, form, w, h)) return null;
    const kind = { form, w, h }, buffer = shrink(from, kind), read = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    return {
      get ready() { return gl.getSyncParameter(read, gl.SYNC_STATUS) === gl.SIGNALED; },
      /** `make` asks three.js for a texture of the same size. */
      into(make) { gl.deleteSync(read); coming = { buffer, kind }; try { return make(); } finally { if (coming) gl.deleteBuffer(buffer); coming = null; } },
    };
  });
  gl.texStorage2D = (target, levels, form, w, h) => {
    giveUp();
    if (coming && target === FLAT && form === coming.kind.form && w === coming.kind.w && h === coming.kind.h) {
      const { buffer, kind } = coming; coming = null;
      room(FLAT, bound(FLAT), kind); fill(buffer, FLAT, 0, kind);
      return;
    }
    if (target === FLAT && fits(levels, form, w, h)) waiting = { goal: bound(FLAT), levels, form, w, h, from: null };
    else real.texStorage2D.call(gl, target, levels, form, w, h);
  };
  gl.texSubImage2D = (...a) => {
    const [target, level, x, y] = a, long = a.length > 7, picture = long ? a[8] : a[6];
    if (target === FLAT) {
      const goal = bound(FLAT), was = waiting ? null : done.get(goal);
      if (was) { waiting = { ...was, goal, from: null }; told.again++; told.last = picture; }
      if (waiting) {
        const { form, w, h } = waiting, whole = !level && !x && !y && waiting.goal === goal && picture && typeof picture === "object" && (long ? a[4] : picture.videoWidth ?? picture.width) === w && (long ? a[5] : picture.height) === h;
        if (whole && (was || !live.has(picture)) && !waiting.from) {
          waiting.from = sheet(form, w, h, copiesOf(w, h).all.length);
          real.texSubImage2D.apply(gl, a);
          gl.bindTexture(FLAT, goal);
          return;
        }
        if (was) { waiting = null; console.warn("[texture-pack] a part of a packed picture cannot change"); return; }
        giveUp();
      }
    }
    return real.texSubImage2D.apply(gl, a);
  };
  gl.generateMipmap = (target) => {
    if (target === FLAT && waiting?.goal === bound(FLAT) && waiting.from) {
      const { goal, from, form, w, h } = waiting; waiting = null;
      room(FLAT, goal, { form, w, h });
      pack(from, goal, FLAT, 0, { form, w, h });
    } else if (target === FLAT) { giveUp(); if (!done.has(bound(FLAT))) real.generateMipmap.call(gl, target); }
    else if (target !== LAYERS || !done.has(bound(LAYERS))) real.generateMipmap.call(gl, target);
  };
  gl.texStorage3D = (target, levels, form, w, h, d) => {
    if (target === LAYERS && fits(levels, form, w, h)) room(LAYERS, bound(LAYERS), { form, w, h, d });
    else real.texStorage3D.call(gl, target, levels, form, w, h, d);
  };
  gl.texSubImage3D = (...a) => {
    const [target, , , , z, w, h, d, format, type, picture] = a, goal = target === LAYERS ? bound(LAYERS) : null, kept = goal && done.get(goal);
    if (!kept) return real.texSubImage3D.apply(gl, a);
    if (w !== kept.w || h !== kept.h || !picture) return console.warn("[texture-pack] a part of a packed picture cannot change");
    const flat = bound(FLAT);
    for (let i = 0; i < d; i++) {
      const from = sheet(kept.form, w, h, copiesOf(w, h).all.length), part = ArrayBuffer.isView(picture) ? picture.subarray(i * w * h * 4, (i + 1) * w * h * 4) : picture;
      real.texSubImage2D.call(gl, FLAT, 0, 0, 0, w, h, format, type, part);
      pack(from, goal, LAYERS, z + i, kept);
    }
    gl.bindTexture(FLAT, flat);
  };
  return told;
}
