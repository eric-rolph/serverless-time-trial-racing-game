import { expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { bones, HANDS, standing, unfold as crew } from "../public/js/crew-figures.js";
import { unfold as pit } from "../public/js/pit-figures.js";
import { POSES } from "../public/js/medical-people.js";
import { CH } from "../public/js/crew-space.js";
import { paintSuits } from "../public/js/pit-suits.js";
import { TEAM_LIVERIES } from "../public/js/liveries.js";

const bind = standing();
function frame(pose) {
  const f = new Float64Array(bind.length);
  f[0] = f[4] = f[8] = 1;
  f[10] = 0.90;
  bones(f, pose, HANDS.LOOSE, HANDS.LOOSE, null, null, null);
  const m = new Float64Array(f.length);
  for (let i = 0; i < f.length; i += 12) for (let c = 0; c < 12; c += 3) for (let r = 0; r < 3; r++) {
    m[i+c+r] = f[i+r] * bind[i+c] + f[i+r+3] * bind[i+c+1] + f[i+r+6] * bind[i+c+2] + (c === 9 ? f[i+9+r] : 0);
  }
  return m;
}

// Compare to arms down with the same spinal pose, so leaning or turning
// the entire body is never measured as pulling the front of the jacket.
const down = frame(POSES.STAND);
const lift = [];
for (const side of ["L", "R"]) for (let i = 1; i <= 7; i++) {
  const p = Float64Array.from(POSES.STAND), t = i / 7;
  p[CH[side+"R"]] = 0.07 + 2.67 * t;
  p[CH[side+"A"]] = 0.12 + 0.1 * t + 0.14 * Math.sin(Math.PI * t);
  p[CH[side+"E"]] = 0.28 + 0.08 * t + 0.49 * Math.sin(Math.PI * t);
  lift.push(frame(p));
}

function inspect(kit, part) {
  const { start, count } = kit.parts[part];
  const { position, weight, skin, index } = kit;
  const set = new Set(index.subarray(start, start + count));
  const verts = [], usable = new Set();
  for (const v of set) {
    const i = v * 4, x = position[i] / 4096, y = position[i+1] / 4096, z = position[i+2] / 4096;
    if (y < 0.925 || y > 1.455 || Math.abs(x) > 0.425) continue;
    if (weight[i] + weight[i+1] + weight[i+2] + weight[i+3] !== 255) throw Error("invalid joint weights");
    const band = y > 1.01 && y < 1.156 && Math.abs(x) <= 0.14;
    verts.push({ i, v, x, y, z, band });
    usable.add(v);
  }
  const edges = [];
  for (let i = start; i < start + count; i += 3) for (let j = 0; j < 3; j++) {
    const a = index[i+j], b = index[i+(j+1)%3];
    if (!usable.has(a) || !usable.has(b)) continue;
    const d = Math.hypot(...[0,1,2].map(k => position[4*a+k] - position[4*b+k])) / 4096;
    if (d > 0.003) edges.push([a*3, b*3, d]);
  }
  const first = Math.min(...usable) * 3;
  const reference = new Float64Array(3 * (Math.max(...usable)+1) - first);
  const here = new Float64Array(reference.length);
  let chest = 0, stretch = 0;
  for (const m of [down, ...lift]) {
    for (const { i, v, x, y, z, band } of verts) {
      const k = v * 3 - first;
      for (let r = 0; r < 3; r++) {
        let t = 0;
        for (let j = i; j < i+4; ++j) {
          const b = skin[j] * 12 + r;
          t += (m[b] * x + m[b+3] * y + m[b+6] * z + m[b+9]) * (weight[j] / 255);
        }
        here[k+r] = t;
      }
      if (m !== down && band) chest = Math.max(chest, Math.hypot(
        here[k] - reference[k], here[k+1] - reference[k+1], here[k+2] - reference[k+2]));
    }
    if (m === down) reference.set(here);
    for (const [l, r, d] of edges) {
      const a = l - first, b = r - first;
      stretch = Math.max(stretch, Math.hypot(here[a] - here[b], here[a+1] - here[b+1], here[a+2] - here[b+2]) / d);
    }
  }
  return { chest, stretch, samples: verts.filter(v => v.band).length };
}

// A standardized arm sweep on both sets of coveralls. The pit stop
// tests separately exercise the actual pit arm solver and tool targets.
for (const [name, decode, bodies] of [["crew", crew, 8], ["pit", pit, 4]]) {
  it(`keeps the centre of each ${name} jacket still without tearing the sleeve at any distance`, () => {
    const raw = gunzipSync(readFileSync(new URL(`../public/models/${name}.bin`, import.meta.url)));
    const kit = decode(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
    for (let i = 0; i < bodies * 3; i++) {
      const { chest, stretch, samples } = inspect(kit, i);
      const label = `${name} ${Math.floor(i/3)} level ${i%3}`;
      expect(samples, label).toBeGreaterThan(3);
      expect(chest, label).toBeLessThan(0.010);
      expect(stretch, label).toBeLessThan(3.0);
    }
  });
}

// The shader addresses the same team and digit cells on both picture presets.
it("preserves every suit inscription at the small texture size", () => {
  function anchors(size) {
    let sx = 1, sy = 1, frozen;
    const rows = [];
    const noop = () => {};
    const ctx = {
      scale(x, y) { sx *= x; sy *= y; },
      save() { frozen = [sx, sy]; },
      restore() { [sx, sy] = frozen; },
      translate(x, y) { rows.push([x * sx / size, y * sy / size]); },
      beginPath: noop, stroke: noop, moveTo: noop, lineTo: noop, arcTo: noop, fillRect: noop,
    };
    vi.stubGlobal("document", { createElement: () => ({ getContext: () => ctx }) });
    const mask = paintSuits(size);
    expect([mask.width, mask.height]).toEqual([size, size]);
    return rows;
  }
  try {
    const full = anchors(1024), small = anchors(512);
    expect(small).toEqual(full);
    expect(small).toHaveLength(12 * TEAM_LIVERIES.length);
    for (const [i, [u, v]] of small.entries()) {
      const team = Math.floor(i / 12);
      expect([Math.floor(u * 2), Math.floor(v * 4)]).toEqual([team % 2, team >> 1]);
    }
  } finally { vi.unstubAllGlobals(); }
});
