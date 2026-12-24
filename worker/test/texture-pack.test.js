import { describe, expect, it } from "vitest";
import { answerAtOnce, copiesOf, packPictures, repainted } from "../public/js/texture-pack.js";

const FLAT = 0x0de1, LAYERS = 0x8c1a, SRGB8 = 0x8c43, RGBA8 = 0x8058, RGBA = 0x1908, BYTE = 0x1401;

/** A graphics card that only writes down what became of its textures. */
function card({ packs = true } = {}) {
  let id = 0x9000;
  const bound = new Map(), set = new Map();
  class Card {
    getExtension() { return packs ? { COMPRESSED_SRGB_ALPHA_BPTC_UNORM_EXT: "bc7 colour", COMPRESSED_RGBA_BPTC_UNORM_EXT: "bc7" } : null; }
    getParameter(k) { return k === Card.names.TEXTURE_BINDING_2D ? bound.get(FLAT) ?? null : k === Card.names.TEXTURE_BINDING_2D_ARRAY ? bound.get(LAYERS) ?? null : k === Card.names.VIEWPORT || k === Card.names.COLOR_WRITEMASK ? [0, 0, 1, 1] : set.get(k) ?? null; }
    pixelStorei(k, v) { set.set(k, v); }
    isEnabled() { return false; }
    isContextLost() { return false; }
    getProgramParameter() { return true; }
    createTexture() { return { parts: [], copies: false }; }
    bindTexture(target, t) { bound.set(target, t); }
    texStorage2D(target, levels, form, w, h) { Object.assign(bound.get(target), { levels, form, w, h }); }
    texStorage3D(target, levels, form, w, h, d) { Object.assign(bound.get(target), { levels, form, w, h, d }); }
    texSubImage2D(...a) { bound.get(a[0]).picture = a.at(-1); }
    texSubImage3D(...a) { bound.get(a[0]).picture = a.at(-1); }
    copyTexSubImage2D(target, level, a, b, c, d, w, h) { bound.get(target).parts.push([level, w, h]); }
    compressedTexSubImage2D(target, level, x, y, w, h, form, bytes, at) { bound.get(target).parts.push([level, w, h, bytes, at]); }
    compressedTexSubImage3D(target, level, x, y, z, w, h, d, form, bytes) { bound.get(target).parts.push([z, level, bytes]); }
    generateMipmap(target) { bound.get(target).copies = true; }
    deleteTexture(t) { t.gone = true; }
  }
  Card.names = {};
  for (const k of ["BLEND", "CULL_FACE", "DEPTH_TEST", "SCISSOR_TEST", "STENCIL_TEST", "RASTERIZER_DISCARD", "TEXTURE_BINDING_2D", "TEXTURE_BINDING_2D_ARRAY", "VIEWPORT", "COLOR_WRITEMASK", "ACTIVE_TEXTURE", "PIXEL_UNPACK_BUFFER_BINDING", "PIXEL_PACK_BUFFER_BINDING", "UNPACK_FLIP_Y_WEBGL", "UNPACK_PREMULTIPLY_ALPHA_WEBGL", "UNPACK_ROW_LENGTH", "UNPACK_IMAGE_HEIGHT", "UNPACK_SKIP_PIXELS", "UNPACK_SKIP_ROWS", "UNPACK_SKIP_IMAGES", "CURRENT_PROGRAM"]) Card.names[k] = Card.prototype[k] = id++;
  for (const k of ["createProgram", "createShader", "shaderSource", "compileShader", "attachShader", "linkProgram", "getUniformLocation", "createFramebuffer", "createVertexArray", "bindFramebuffer", "framebufferTexture2D", "useProgram", "bindVertexArray", "viewport", "colorMask", "uniform1i", "uniform3iv", "drawArrays", "createBuffer", "bindBuffer", "bufferData", "readPixels", "deleteBuffer", "enable", "disable"]) Card.prototype[k] = () => ({});
  return new Card();
}
/** As three.js does it: room, the picture, the smaller copies. */
function load(gl, picture, form = SRGB8, levels = 10) {
  const t = gl.createTexture();
  gl.bindTexture(FLAT, t);
  gl.texStorage2D(FLAT, levels, form, picture.width, picture.height);
  gl.texSubImage2D(FLAT, 0, 0, 0, RGBA, BYTE, picture);
  if (levels > 1) gl.generateMipmap(FLAT);
  return t;
}
const picture = (width = 512, height = 256) => ({ width, height });

describe("pictures packed on the graphics card", () => {
  it("lays the copies of a picture one behind the other", () => {
    const { all, blocks } = copiesOf(8, 4);
    expect(all).toEqual([[0, 8, 4, 2], [2, 4, 2, 1], [3, 2, 1, 1], [4, 1, 1, 1]]);
    expect(blocks).toBe(5);
  });

  it("keeps a quarter of the bytes, with every copy, and says so", () => {
    const gl = card(), told = packPictures(gl), colour = load(gl, picture()), shape = load(gl, picture(), RGBA8);
    expect([colour.form, shape.form]).toEqual(["bc7 colour", "bc7"]);
    expect(colour.parts).toHaveLength(10); // 512, 256 … 1
    expect(colour.parts[0]).toEqual([0, 512, 256, 512 * 256, 0]);
    expect(colour.picture).toBeUndefined();
    expect(told).toMatchObject({ pictures: 2, again: 0 });
    expect(told.saved / 2 / (512 * 256 * 4 * 4 / 3)).toBeCloseTo(0.75, 2);
  });

  it("leaves alone what is small, has no copies, is painted again, or has an odd size", () => {
    const gl = card(), told = packPictures(gl);
    for (const t of [load(gl, picture(128, 128)), load(gl, picture(), SRGB8, 1), load(gl, repainted(picture())), load(gl, picture(510, 510))]) {
      expect(t.form).toBe(SRGB8);
      expect(t.picture).toBeTruthy();
      expect(t.parts).toHaveLength(0);
    }
    expect(told.pictures).toBe(0);
  });

  it("packs a picture that is painted again after all, and counts it", () => {
    const gl = card(), told = packPictures(gl), one = picture(), t = load(gl, one);
    gl.bindTexture(FLAT, t);
    gl.texSubImage2D(FLAT, 0, 0, 0, RGBA, BYTE, one);
    gl.generateMipmap(FLAT);
    expect(t.parts).toHaveLength(20);
    expect(told.again).toBe(1);
  });

  it("fills the layers of a stack one at a time", () => {
    const gl = card(), t = gl.createTexture();
    packPictures(gl);
    gl.bindTexture(LAYERS, t);
    gl.texStorage3D(LAYERS, 9, SRGB8, 256, 256, 3);
    gl.texSubImage3D(LAYERS, 0, 0, 0, 2, 256, 256, 1, RGBA, BYTE, picture(256, 256));
    gl.generateMipmap(LAYERS);
    expect(t).toMatchObject({ form: "bc7 colour", d: 3, copies: false });
    expect(t.parts).toHaveLength(9);
    expect(t.parts.every(([layer]) => layer === 2)).toBe(true);
  });

  it("leaves out the largest copy where the format is not known and the picture has to be small", () => {
    const gl = card({ packs: false }), told = packPictures(gl, true), t = load(gl, picture(1024, 512));
    expect(t).toMatchObject({ form: SRGB8, levels: 10, w: 512, h: 256, copies: false });
    expect(t.parts[0]).toEqual([0, 512, 256]);
    expect(t.parts).toHaveLength(10);
    expect(told.saved).toBe(1024 * 512 * 4);
    expect(load(gl, picture(256, 256))).toMatchObject({ w: 256, copies: true });
  });

  it("answers what the game has set itself without a question to the card, which would wait for all its work", () => {
    const gl = card(), asked = [];
    let restored = null;
    gl.canvas = { addEventListener(name, work, first) { if (name === "webglcontextrestored" && first) restored = work; } };
    Object.getPrototypeOf(gl).getParameter = (k) => { asked.push(k); return null; };
    answerAtOnce(gl);
    gl.viewport(1, 2, 3, 4);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    const view = gl.getParameter(gl.VIEWPORT);
    gl.viewport(0, 0, 9, 9);
    expect([...view]).toEqual([1, 2, 3, 4]); // as it was when asked
    expect([gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL), gl.getParameter(gl.UNPACK_ROW_LENGTH), gl.getParameter(gl.UNPACK_SKIP_IMAGES)]).toEqual([true, 0, 0]);
    gl.colorMask(true, true, true, false);
    expect(gl.getParameter(gl.COLOR_WRITEMASK)).toEqual([true, true, true, false]);
    expect(asked).toEqual([]);
    gl.getParameter(gl.CURRENT_PROGRAM);
    expect(asked).toEqual([gl.CURRENT_PROGRAM]);
    restored(); // the graphics were lost: nothing of what was set is left
    expect(gl.getParameter(gl.VIEWPORT)).toBe(null);
    expect(gl.getParameter(gl.COLOR_WRITEMASK)).toEqual([true, true, true, true]);
  });

  it("changes nothing on a card that does not know the format", () => {
    const gl = card({ packs: false });
    expect(packPictures(gl)).toBeNull();
    expect(load(gl, picture())).toMatchObject({ form: SRGB8, copies: true });
  });
});
