import { describe, expect, it } from "vitest";
import { cardOf, keepWay, pictureArrives, plainer, refused, texturesOf, WAYS, wayFor } from "../public/js/picture-check.js";

/** A canvas that holds one colour, or a browser that does not let anybody look. */
const canvas = (rgba, { lost = false, hides = false, w = 64, h = 32 } = {}) => {
  const bound = { READ_FRAMEBUFFER_BINDING: "scene", PIXEL_PACK_BUFFER_BINDING: "buffer" };
  return {
    drawingBufferWidth: w, drawingBufferHeight: h, bound, isContextLost: () => lost,
    READ_FRAMEBUFFER_BINDING: "READ_FRAMEBUFFER_BINDING", PIXEL_PACK_BUFFER_BINDING: "PIXEL_PACK_BUFFER_BINDING", READ_FRAMEBUFFER: "rf", PIXEL_PACK_BUFFER: "pb",
    getParameter: (k) => bound[k], bindFramebuffer: (_, f) => { bound.READ_FRAMEBUFFER_BINDING = f; }, bindBuffer: (_, b) => { bound.PIXEL_PACK_BUFFER_BINDING = b; },
    readPixels(x, y, wide, high, form, type, into) { expect(bound.READ_FRAMEBUFFER_BINDING).toBe(null); if (!hides) for (let i = 0; i < into.length; i++) into[i] = rgba[i % 4]; },
  };
};

describe("does the picture reach the screen", () => {
  it("tells a picture from an empty and from a black canvas", () => {
    expect(pictureArrives(canvas([90, 80, 70, 255]))).toBe("ok");
    expect(pictureArrives(canvas([0, 0, 0, 0]))).toBe("empty"); // what a refused last step leaves
    expect(pictureArrives(canvas([1, 1, 2, 255]))).toBe("black");
  });
  it("says nothing where nobody can tell", () => {
    expect(pictureArrives(canvas([0, 0, 0, 0], { lost: true }))).toBe("unknown");
    expect(pictureArrives(canvas([0, 0, 0, 0], { hides: true }))).toBe("unknown");
    expect(pictureArrives(canvas([0, 0, 0, 0], { w: 0 }))).toBe("unknown");
    expect(pictureArrives(null)).toBe("unknown");
  });
  it("leaves WebGL as it was", () => {
    const gl = canvas([9, 9, 9, 255]);
    pictureArrives(gl);
    expect(gl.bound).toEqual({ READ_FRAMEBUFFER_BINDING: "scene", PIXEL_PACK_BUFFER_BINDING: "buffer" });
  });
});

describe("the way a picture is drawn", () => {
  it("gets plainer step by step and ends", () => {
    expect(WAYS.map(plainer)).toEqual(["light", "plain", null]);
  });
  it("is kept for the card that needed it", () => {
    const m = new Map(), store = { get: (k) => m.get(k) ?? null, set: (k, v) => m.set(k, v) };
    expect(wayFor(store, "A")).toBe("full");
    keepWay(store, "A", "light");
    expect(wayFor(store, "A")).toBe("light");
    expect(wayFor(store, "B")).toBe("full");
    m.set("sttr-picture-way", JSON.stringify({ card: "A", way: "light" })); // from before the shaders were made easier
    expect(wayFor(store, "A")).toBe("full");
    m.set("sttr-picture-way", "{broken");
    expect(wayFor(store, "A")).toBe("full");
  });
  it("counts the pictures of the fragment shader, not those of the vertex shader", () => {
    const all = [{ name: "uPeople", size: 1 }, { name: "uFaces", size: 1 }, { name: "shadows[0]", size: 2 }, { name: "uTime", size: 1 }];
    const gl = { ACTIVE_UNIFORMS: 1, getProgramParameter: () => all.length, getActiveUniform: (_, i) => all[i] };
    expect(texturesOf(gl, {}, "uniform float uTime;\nuniform highp sampler2D uFaces;\nuniform sampler2D shadows[ 2 ];")).toBe(3);
  });
  it("names the shaders the driver refused, and the card", () => {
    const gl = { LINK_STATUS: 1, RENDERER: 2, getExtension: () => null, getParameter: () => "PowerVR", getProgramParameter: (p) => p.good, getProgramInfoLog: () => "too\nlong", getShaderInfoLog: () => "" };
    expect(refused(gl, [{ name: "sky", program: { good: true } }, { type: "road", program: { good: false } }, {}])).toEqual(["road: too long"]);
    expect(cardOf(gl)).toBe("PowerVR");
  });
});
