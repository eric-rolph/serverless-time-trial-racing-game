// Textures of everything built beside the road, drawn beforehand and kept as small files.
// They are asked for as soon as this module is read, long before a world is built. Until a file is there its texture is
// one plain pixel of the right shade, so nothing waits and nothing is ever black; without a browser it stays that way.
import * as THREE from "../vendor/three.module.js";
import { picture, sized, unpack } from "./loader.js";

/** name: [shade until the file is there, colour (true) or data (false), anisotropy] */
const FILES = {
  rail: [[166, 170, 172, 255], true, 8],
  rail_n: [[128, 128, 255, 255], false, 8],
  zinc: [[166, 170, 173, 255], true, 4],
  edge: [[120, 116, 108, 0], true, 12],
  marks: [[40, 39, 38, 0], true, 8],
  kerb: [[190, 120, 112, 255], true, 12],
  kerb_n: [[128, 128, 255, 255], false, 8],
  tram: [[104, 99, 92, 255], true, 8],
  concrete: [[158, 154, 146, 255], true, 8],
  concrete_n: [[128, 128, 255, 255], false, 4],
  wall: [[166, 161, 151, 255], true, 8],
  wall_n: [[128, 128, 255, 255], false, 4],
};
const shared = new Map(), coming = [];
const inBrowser = typeof window !== "undefined" && typeof Image !== "undefined";

function pixel(rgba) {
  if (!inBrowser) return { data: new Uint8Array(rgba), width: 1, height: 1 };
  const c = document.createElement("canvas");
  c.width = c.height = 1;
  const g = c.getContext?.("2d");
  if (!g) return { data: new Uint8Array(rgba), width: 1, height: 1 };
  g.fillStyle = `rgba(${rgba[0]},${rgba[1]},${rgba[2]},${rgba[3] / 255})`;
  g.fillRect(0, 0, 1, 1);
  return c;
}

/** The one texture of that name; every material that needs it uses the same one. */
export function tracksideTexture(name) {
  let t = shared.get(name);
  if (t) return t;
  const [shade, colour, anisotropy] = FILES[name], image = pixel(shade);
  t = image.data ? new THREE.DataTexture(image.data, 1, 1) : new THREE.Texture(image);
  t.name = name;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = colour ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = anisotropy;
  if (!image.data) { t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.needsUpdate = true; }
  shared.set(name, t);
  if (inBrowser && !image.data) {
    coming.push(picture(`/textures/${name}.webp`, async (here, compact, blob) => {
      const img = new Image();
      img.src = here;
      await img.decode();
      const image = compact ? img : await sized(img, true);
      if (image === img) await unpack(t, img, blob, true);
      else { t.image = image; t.flipY = false; }
      t.dispose(); t.needsUpdate = true;
    }).catch(() => { /* the plain shade stays */ }));
  }
  return t;
}
if (inBrowser) for (const name of Object.keys(FILES)) tracksideTexture(name);
/** The sheet with the parked cars, for the drawn atlas of the camps: the picture, or null when it cannot be had. */
export const carSheet = inBrowser ? picture("/textures/cars.webp", async (here) => {
  const img = new Image();
  img.src = here;
  await img.decode();
  return img;
}).catch(() => null) : Promise.resolve(null);
coming.push(carSheet);
/** Resolves when every file is there or given up, so that a slow connection does not repaint the circuit while one drives. */
export const tracksidePictures = Promise.all(coming);
