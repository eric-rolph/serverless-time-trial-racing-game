// The browser used to download and decode every large map, then shrink it by
// half. Do that once at build time. The original URLs remain valid for High.
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join, sep } from "node:path";

// Only textures the loader already downsizes. Never resize layered atlases,
// packed data channels, normal maps or the car model as ordinary photographs.
const photograph = /^(?:concrete|edge|kerb|marks|rail|tram|wall|ground_strip|tree_leaf|land\/(?:trees|rocks_color|(?:alpine|eifel|moab)\d*_(?:color|shape)))\.webp$/;

export async function mobilePictures(from, to, textureURL) {
  const variants = {};
  if (!textureURL) return variants;
  const folder = join(from, "textures");
  const paths = (await readdir(folder, { recursive: true })).map(p => p.split(sep).join("/")).filter(p => photograph.test(p)).sort();
  if (!paths.length) return variants;
  const { default: sharp } = await import("sharp");
  const threads = sharp.concurrency();
  try {
    sharp.concurrency(1);
    for (const file of paths) {
      const original = await readFile(join(folder, file));
      const image = sharp(original);
      const { width, height } = await image.metadata();
      if (Math.max(width, height) < 1024) continue;
      const small = await image.resize(width >> 1, height >> 1, { fit: "fill" })
        .webp({ quality: 90, effort: 2, alphaQuality: 100 }).toBuffer();
      if (small.length >= original.length) continue;
      const hash = createHash("sha256").update(small).digest("hex").slice(0, 16);
      const url = `/f/${hash}/textures/${file}`;
      await mkdir(dirname(join(to, url)), { recursive: true });
      await writeFile(join(to, url), small);
      variants[textureURL + file] = url;
    }
  } finally {
    sharp.concurrency(threads);
  }
  return variants;
}
