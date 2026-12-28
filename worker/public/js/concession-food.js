// Local detail for a tortilla in a paper sleeve. It shares the cup mesh,
// its material and draw call. All the pieces stay in the same item frame.
export function filledWrap(THREE) {
  const pos = [], col = [], aux = [];
  const at = (a, r, y) => [Math.sin(a) * r, y, Math.cos(a) * r];
  function tri(a, b, c, color, shade = 1) {
    for (const [x, y, z] of [a, b, c]) {
      pos.push(x, y, z);
      col.push(color[0] * shade, color[1] * shade, color[2] * shade);
      // Only the exposed filling retreats at a bite, never the paper.
      const bite = Math.min(1, Math.max(0, (Math.hypot(x, z + 0.021) - 0.015) / 0.031));
      aux.push(1, 7, y > 0.128 ? 1 - bite * bite * (3 - 2 * bite) : 0, 0);
    }
  }

  const n = 14, arc = 2 * Math.PI / n;
  const ring = point => Array.from({ length: n }, (_, i) => point(i * arc, i));
  function band(lo, hi, color, toast = false) {
    for (let i = 0; i < n; ++i) {
      const j = (i + 1) % n, f = toast ? 0.90 + 0.11 * Math.cos(15 * i) : 1;
      tri(lo[i], lo[j], hi[j], color, f);
      tri(lo[i], hi[j], hi[i], color, toast ? 0.95 * f : f);
    }
  }

  const height = a => 0.163 + 0.003 * Math.cos(3 * a) + 0.003 * Math.sin(5 * a) + 0.006 * Math.cos(a);
  const base = ring(a => at(a, 0.037, 0.092));
  const crust = ring(a => at(a, 0.041 + 0.002 * Math.sin(4 * a), height(a)));
  const fold = ring(a => at(a, 0.036 + 0.002 * Math.sin(4 * a), height(a) + 0.001));
  const centre = [0, 0.174, 0];
  band(base, crust, [0.76, 0.43, 0.18], true);
  band(crust, fold, [0.95, 0.68, 0.36]);
  for (let i = 0; i < n; i++) tri(fold[i], fold[(i + 1) % n], centre, [0.35, 0.15, 0.036], 0.82 + 0.16 * Math.sin(i * 22));
  // A turned-down paper lip, with a diagonal seam where the two ends overlap.
  const hem = a => 0.113 + 0.006 * Math.sin(a + 0.2) + 0.003 * Math.cos(2 * a);
  const paper = ring(a => at(a, 0.044, hem(a)));
  band(ring(a => at(a, 0.042, hem(a) - 0.018)), paper, [0.96, 0.91, 0.79]);
  band(paper, ring(a => at(a, 0.038, hem(a) - 0.002)), [1, 0.98, 0.92]);
  tri(at(-0.79, 0.046, 0.096), at(-0.12, 0.046, 0.115), at(-0.72, 0.045, 0.113), [0.84, 0.77, 0.64]);

  // Curved leaves have a raised rib and a folded, uneven outer edge.
  const greens = [[0.14, 0.41, 0.033], [0.39, 0.62, 0.052], [0.065, 0.215, 0.013]];
  const edge = 0.029 * Math.SQRT1_2;
  for (let i = 0; i < 8; i++) {
    const a = Math.PI + i * 0.7854, root = at(a, 0.006, 0.17);
    const left = at(a - 0.51, 0.032, height(a) - 0.001);
    const right = at(a + 0.51, 0.031, height(a) + 0.003);
    const tip = at(a + 0.06, 0.034 + 0.002 * Math.sin(i * 7), height(a) + 0.011);
    // The leading ridge is the bite point used by the hand solver.
    const rib = i ? at(a + 0.09, 0.021, 0.179 + 0.005 * Math.cos(i * 3.7)) : [0, 0.172 + 0.32 * edge, -edge];
    const color = greens[i % greens.length];
    tri(left, tip, rib, color);
    tri(tip, right, rib, color, 0.74);
    tri(right, root, rib, color);
    tri(root, left, rib, color, 0.64);
  }

  // Irregular tomato wedges and kernels, with pale flesh at the cut.
  function piece(x, y, z, w, d, a, skin, flesh) {
    const corner = (u, v, h) => [x + w * u * Math.cos(a) + d * v * Math.sin(a), y + h, z - w * u * Math.sin(a) + d * v * Math.cos(a)];
    const cap = [corner(-1, 0.8, -0.002), corner(0.74, 1, 0), corner(1, -0.4, -0.003), corner(-0.5, -0.78, -0.001)];
    const top = corner(0.15, 0.1, 0.001), root = [x, 0.155, z];
    for (let i = 0; i < 4; ++i) {
      const j = (i + 1) % 4;
      tri(cap[i], cap[j], top, i === 2 ? skin : flesh, i === 1 ? 0.84 : 1);
      tri(cap[j], cap[i], root, skin, i === 3 ? 0.77 : 1);
    }
  }
  const red = [0.69, 0.023, 0.004], pink = [0.94, 0.137, 0.036];
  piece(-0.011, 0.185, 0.010, 0.010, 0.008, -0.67, red, pink);
  piece(0.014, 0.181, -0.006, 0.010, 0.006, 0.96, red, pink);
  piece(-0.020, 0.179, -0.012, 0.008, 0.006, -0.33, red, pink);
  for (const [x, z, a] of [[0, -0.004, 0.5], [0.014, 0.019, -0.81], [0.004, 0.013, 0.2], [0.026, 0.002, 1.14]]) {
    piece(x, 0.181, z, 0.005, 0.004, a, [0.72, 0.32, 0.01], [1, 0.68, 0.10]);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  geometry.setAttribute("aAux", new THREE.Float32BufferAttribute(aux, 4));
  geometry.computeVertexNormals();
  return geometry;
}
