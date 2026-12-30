// Keep the helmet, carried objects and complete body. All alternate heads
// use ordinary rest coordinates, head/neck weights and the same shadow pass.
export function replaceHead({ THREE, geometry: original }, { pos, indices, uv, look, weights, joints }) {
  const cap = new THREE.BufferGeometry();
  cap.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  cap.setIndex(indices);
  cap.computeVertexNormals();
  const attrs = { position: pos, normal: cap.attributes.normal.array, uv, aLook: look, skinWeight: weights, skinIndex: joints };
  const body = new THREE.BufferGeometry();
  const offset = original.attributes.position.count, keep = [], src = original.index.array;
  for (let k = 0; k < src.length; k += 3) {
    const part = original.attributes.aLook.getX(src[k]);
    if (part !== 3 && part !== 4) keep.push(src[k], src[k + 1], src[k + 2]);
  }
  for (const [key, add] of Object.entries(attrs)) {
    const { array, itemSize } = original.attributes[key];
    const dst = new array.constructor(array.length + add.length);
    dst.set(array);
    dst.set(add, array.length);
    body.setAttribute(key, new THREE.BufferAttribute(dst, itemSize));
  }
  for (const i of indices) keep.push(offset + i);
  const totalVerts = offset + pos.length / 3;
  body.setIndex(totalVerts >= 65535 ? new THREE.Uint32BufferAttribute(keep, 1) : keep);
  cap.dispose();
  return body;
}

const TAU = Math.PI * 2;
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const bell = (x) => Math.exp(-x * x);

function makeBuilder(kit) {
  const pos = [], uv = [], look = [], weights = [], indices = [], joints = [];
  const add = (x, y, z, part, u, v, ao = 0.94, neck = 0) => {
    const idx = pos.length / 3;
    pos.push(x, y, z);
    uv.push(u, v);
    look.push(part, ao);
    weights.push(1 - neck, neck, 0, 0);
    joints.push(kit.bones.head, kit.bones.neck, 0, 0);
    return idx;
  };
  const grid = (cols, rows, emit) => {
    for (let j = 0; j <= rows; j++) {
      for (let i = 0; i <= cols; i++) {
        const k = pos.length / 3;
        emit(i / cols, j / rows);
        if (i && j) indices.push(k - cols - 2, k - 1, k, k - cols - 2, k, k - cols - 1);
      }
    }
  };
  // Push a flat-shaded quad (unshared vertices) so chunky/faceted toy heads show crisp planes.
  const flatQuad = (a, b, c, d, part, ao = 0.94, neck = 0) => {
    const i0 = add(a[0], a[1], a[2], part, a[3] ?? 0, a[4] ?? 0, ao, neck);
    const i1 = add(b[0], b[1], b[2], part, b[3] ?? 1, b[4] ?? 0, ao, neck);
    const i2 = add(c[0], c[1], c[2], part, c[3] ?? 1, c[4] ?? 1, ao, neck);
    const i3 = add(d[0], d[1], d[2], part, d[3] ?? 0, d[4] ?? 1, ao, neck);
    indices.push(i0, i1, i2, i0, i2, i3);
  };
  const neck = (yTop = 1.605, yBot = 1.468, rTop = 0.052, rBot = 0.064, zOff = -0.014, part = 17, cols = 24, rows = 7) => {
    grid(cols, rows, (u, v) => {
      const a = u * TAU;
      const r = rTop + (rBot - rTop) * smooth(0.35, 1.0, v);
      const rz = r * (1.06 + 0.08 * v);
      const y = yTop - v * (yTop - yBot);
      const w = smooth(0.20, 0.95, v);
      add(Math.sin(a) * r, y, Math.cos(a) * rz + zOff - 0.008 * v, part, u, v, 0.96 - 0.36 * v, w);
    });
  };
  // Ellipsoid helper with optional local offset, rotation (rx, ry, rz) and flat shading.
  const ellipsoid = (cx, cy, cz, rx, ry, rz, part, segU = 14, segV = 10, { tiltX = 0, tiltY = 0, tiltZ = 0, ao = 0.94, deform = null, uvMode = "front" } = {}) => {
    const cxr = Math.cos(tiltX), sxr = Math.sin(tiltX);
    const cyr = Math.cos(tiltY), syr = Math.sin(tiltY);
    const czr = Math.cos(tiltZ), szr = Math.sin(tiltZ);
    const evalPt = (u, v) => {
      const th = v * Math.PI, ph = u * TAU;
      let x = Math.sin(th) * Math.sin(ph) * rx;
      let y = Math.cos(th) * ry;
      let z = Math.sin(th) * Math.cos(ph) * rz;
      if (deform) { const p = deform(x, y, z, u, v, ph, th); x = p[0]; y = p[1]; z = p[2]; }
      // rz -> rx -> ry
      let tx = x * czr - y * szr, ty = x * szr + y * czr, tz = z;
      let tx2 = tx, ty2 = ty * cxr - tz * sxr, tz2 = ty * sxr + tz * cxr;
      const fx = cx + tx2 * cyr + tz2 * syr;
      const fy = cy + ty2;
      const fz = cz - tx2 * syr + tz2 * cyr;
      const uu = uvMode === "eye" ? 0.5 + Math.sin(th) * Math.sin(ph) * 0.5 : (uvMode === "front" ? 0.5 + (fx / (rx * 2.1)) : u);
      const vv = uvMode === "eye" ? 0.5 - Math.cos(th) * 0.5 : (uvMode === "front" ? 0.5 - ((fy - cy) / (ry * 2.2)) : v);
      return [fx, fy, fz, uu, vv];
    };
    grid(segU, segV, (u, v) => {
      const p = evalPt(u, v);
      add(p[0], p[1], p[2], part, p[3], p[4], ao);
    });
  };
  // Tapered curved tube (hair spikes, sprouts, pompadour rolls, mustache, duct tape).
  const tube = (pts, radii, part, sides = 7, ao = 0.92, flatten = 1.0) => {
    const curve = new kit.THREE.CatmullRomCurve3(pts.map((p) => new kit.THREE.Vector3(p[0], p[1], p[2])));
    const steps = Math.max(6, pts.length * 4);
    const frames = curve.computeFrenetFrames(steps, false);
    for (let j = 0; j <= steps; j++) {
      const t = j / steps;
      const p = curve.getPointAt(t);
      const ri = t * (radii.length - 1);
      const i0 = Math.floor(ri), i1 = Math.min(radii.length - 1, i0 + 1);
      const r = radii[i0] + (radii[i1] - radii[i0]) * (ri - i0);
      const N = frames.normals[j], B = frames.binormals[j];
      const k = pos.length / 3;
      for (let i = 0; i < sides; i++) {
        const a = (i / sides) * TAU;
        const ca = Math.cos(a) * r, sa = Math.sin(a) * r * flatten;
        add(p.x + N.x * sa + B.x * ca, p.y + N.y * sa + B.y * ca, p.z + N.z * sa + B.z * ca, part, i / sides, t, ao * (0.86 + 0.14 * Math.cos(a)));
      }
      if (j > 0) {
        for (let i = 0; i < sides; i++) {
          const a = k + i, b = k + ((i + 1) % sides);
          indices.push(a - sides, a, b - sides, a, b, b - sides);
        }
      }
    }
  };
  const finish = () => replaceHead(kit, { pos, indices, uv, look, weights, joints });
  return { pos, uv, look, weights, indices, joints, add, grid, flatQuad, neck, ellipsoid, tube, finish };
}

// Level 0 (none): Crooked crumpled brown paper bag with pleated gussets,
// folded-over creased top flap, duct tape strips on front & back, and wax crayon face.
export function paperHead(kit) {
  const B = makeBuilder(kit);
  const fold = (u, v, d, part, a, b) => {
    const c = 2 * u - 1, t = 1 - Math.abs(2 * d - 1);
    const seam = 0.028 * t ** 1.5 * Math.sin(Math.PI * (0.96 * v + 0.02));
    // Slight lopsided lean + jagged bottom rim
    const crinkle = 0.0038 * Math.sin(17 * v + d * 5 + u * 3) + 0.0022 * Math.cos(29 * u - 11 * v);
    const x = c * (0.094 + 0.008 * v - seam) + 0.007 * (1 - v) + crinkle;
    const jag = v > 0.92 ? 0.007 * Math.sin(u * 25 + d * 9) * ((v - 0.92) / 0.08) : 0;
    const y = 1.805 - v * 0.242 - 0.008 * c + 0.004 * Math.sin(21 * u + 5 * d) * v + jag;
    const z = 0.090 - d * 0.192 + (0.008 * Math.sin(Math.PI * u) + 0.005 * Math.sin(5 * u + 8 * v)) * (1 - 2 * d);
    B.add(x, y, z, part, a, b, 0.96 - 0.12 * v);
  };
  B.grid(16, 10, (u, v) => fold(u, v, 0, 15, u, v));
  B.grid(16, 10, (u, v) => fold(1 - u, v, 1, 16, u, v));
  B.grid(8, 10, (u, v) => fold(1, v, u, 16, u, v));
  B.grid(8, 10, (u, v) => fold(0, v, 1 - u, 16, u, v));
  B.grid(16, 8, (u, v) => fold(u, 0, 1 - v, 16, u, v));
  B.grid(16, 8, (u, v) => fold(u, 1, v, 16, u, v));
  // Crooked creased folded-over top flap sticking off the top edge
  B.grid(10, 4, (u, v) => {
    const c = 2 * u - 1;
    const x = c * 0.088 + 0.008;
    const y = 1.805 + v * 0.022 - 0.007 * c - 0.008 * v * v;
    const z = -0.025 + v * 0.070 * (1 - 0.25 * Math.abs(c)) + 0.005 * Math.sin(u * 13);
    B.add(x, y, z, 16, u, v, 0.90);
  });
  // Duct-tape strips (part 21): one angled across the top-left corner, one X patch on the back!
  const tape = (cx, cy, cz, w, h, ang, zDir = 1) => {
    const ca = Math.cos(ang), sa = Math.sin(ang);
    const pt = (sx, sy) => [cx + sx * w * ca - sy * h * sa, cy + sx * w * sa + sy * h * ca, cz + zDir * 0.0028, sx * 0.5 + 0.5, sy * 0.5 + 0.5];
    const p0 = pt(-1, -1), p1 = pt(1, -1), p2 = pt(1, 1), p3 = pt(-1, 1);
    if (zDir > 0) B.flatQuad(p0, p1, p2, p3, 21, 0.95);
    else B.flatQuad(p1, p0, p3, p2, 21, 0.95);
  };
  tape(-0.072, 1.772, 0.097, 0.028, 0.010, -0.52, 1);
  tape(0.068, 1.592, 0.097, 0.024, 0.009, 0.42, 1);
  tape(0.004, 1.690, -0.107, 0.044, 0.011, 0.62, -1);
  tape(0.004, 1.690, -0.1095, 0.044, 0.011, -0.58, -1);
  B.neck(1.612, 1.466, 0.052, 0.064, -0.015, 17);
  return B.finish();
}

// Level 1 (rookie): Lumpy hand-squished Play-Doh potato blob with chunky facets,
// oversized bulbous nose, mismatched jug ears, giant 3D googly eyes & 3 cartoon hair sprouts.
export function potatoHead(kit) {
  const B = makeBuilder(kit);
  const cols = 14, rows = 10;
  const pt = (u, v) => {
    const th = v * Math.PI, ph = u * TAU;
    const sx = Math.sin(th) * Math.sin(ph), sy = Math.cos(th), sz = Math.sin(th) * Math.cos(ph);
    // Deliberately lumpy, pear-shaped, slightly crooked potato silhouette
    const lump = 1 + 0.09 * Math.sin(ph * 3 + 0.4) * Math.sin(th * 2)
      + 0.07 * Math.cos(th * 3 - 0.5)
      - 0.06 * smooth(0.55, 1.0, sy) // slightly narrower bumpy crown
      + 0.14 * bell((sy + 0.35) / 0.48) * smooth(-0.2, 0.4, sz); // chunky lower cheeks/jowls
    const rx = 0.098 * lump, ry = 0.128 * (1 + 0.04 * Math.sin(ph * 2)), rz = 0.106 * lump;
    const x = sx * rx + 0.005 * Math.sin(th * 2);
    const y = 1.668 + sy * ry - 0.004 * sx;
    const z = sz * rz - 0.006;
    const uu = 0.5 + x / 0.195;
    const vv = (1.80 - y) / 0.27;
    return [x, y, z, uu, vv];
  };
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const u0 = i / cols, u1 = (i + 1) / cols, v0 = j / rows, v1 = (j + 1) / rows;
      // Flat-shaded unshared quads for unmistakable low-poly lumpy clay charm!
      B.flatQuad(pt(u0, v0), pt(u0, v1), pt(u1, v1), pt(u1, v0), 18, 0.94);
    }
  }
  // Giant bulbous lumpy nose sticking right out
  B.ellipsoid(0.004, 1.652, 0.118, 0.025, 0.022, 0.030, 18, 10, 8, { ao: 0.97, tiltZ: 0.12 });
  // Asymmetric jug-handle ears (left higher & bigger, right lower & goofier)
  B.ellipsoid(0.106, 1.682, -0.010, 0.014, 0.036, 0.025, 18, 8, 6, { tiltZ: -0.26, ao: 0.90 });
  B.ellipsoid(-0.102, 1.654, -0.012, 0.013, 0.029, 0.021, 18, 8, 6, { tiltZ: 0.34, ao: 0.90 });
  // Two oversized mismatched 3D googly eyeballs (part 20: glossy sclera + gaze-tracking pupil!)
  B.ellipsoid(0.036, 1.688, 0.095, 0.027, 0.028, 0.020, 20, 12, 10, { uvMode: "eye", ao: 1.0 });
  B.ellipsoid(-0.034, 1.676, 0.095, 0.019, 0.020, 0.018, 20, 12, 10, { uvMode: "eye", ao: 1.0 });
  // Three chunky Play-Doh hair sprouts / cowlicks sticking straight out of the top & back (part 19)
  B.tube([[0.000, 1.780, -0.01], [0.008, 1.838, 0.010], [0.036, 1.862, 0.035]], [0.014, 0.011, 0.005], 19, 6, 0.95);
  B.tube([[-0.022, 1.775, -0.02], [-0.056, 1.820, -0.032], [-0.080, 1.815, -0.018]], [0.012, 0.009, 0.004], 19, 6, 0.93);
  B.tube([[0.018, 1.770, -0.052], [0.044, 1.805, -0.095], [0.052, 1.788, -0.125]], [0.011, 0.008, 0.004], 19, 6, 0.92);
  // Goofy cluster of chunky Play-Doh back cowlick tufts so rear view is just as funny
  B.tube([[-0.018, 1.685, -0.096], [-0.046, 1.695, -0.118], [-0.062, 1.678, -0.128]], [0.016, 0.011, 0.005], 19, 6, 0.90);
  B.tube([[0.014, 1.702, -0.098], [0.044, 1.718, -0.122], [0.056, 1.700, -0.134]], [0.015, 0.010, 0.005], 19, 6, 0.90);
  B.ellipsoid(0.0, 1.690, -0.094, 0.036, 0.024, 0.020, 19, 8, 6, { tiltX: 0.25, ao: 0.88 });
  B.neck(1.592, 1.466, 0.058, 0.068, -0.012, 17, 14, 6);
  return B.finish();
}

// Level 2 (bronze): Crisp flat-faceted beveled wooden crash-test peg-man head
// with huge square jaw, triangular wedge nose, snap-on plastic helmet-hair toupee & fiducial discs.
export function blockyHead(kit) {
  const B = makeBuilder(kit);
  const rings = [
    // y, rx, rz, zOff, jawWiden
    [1.792, 0.044, 0.046, -0.010, 0.0],
    [1.772, 0.080, 0.082, -0.010, 0.0],
    [1.720, 0.089, 0.090, -0.008, 0.0],
    [1.655, 0.088, 0.091, -0.004, 0.0],
    [1.608, 0.095, 0.098, 0.008, 0.010], // comically big cantilevered square jaw!
    [1.572, 0.084, 0.090, 0.004, 0.008],
    [1.556, 0.052, 0.056, -0.010, 0.0],
  ];
  const segs = 10;
  const ringPt = (ri, i) => {
    const [y, rx, rz, zOff, jaw] = rings[ri];
    const a = (i / segs) * TAU + Math.PI / segs;
    // Squircle / beveled octagon profile
    const ca = Math.cos(a), sa = Math.sin(a);
    const sx = Math.sign(sa) * Math.pow(Math.abs(sa), 0.72);
    const sz = Math.sign(ca) * Math.pow(Math.abs(ca), 0.72);
    const x = sx * (rx + (sz > 0 ? jaw : 0));
    const z = sz * rz + zOff + (sz > 0.4 && jaw > 0 ? 0.008 : 0);
    return [x, y, z, 0.5 + x / 0.19, (1.795 - y) / 0.245];
  };
  for (let r = 0; r < rings.length - 1; r++) {
    for (let i = 0; i < segs; i++) {
      const ni = (i + 1) % segs;
      B.flatQuad(ringPt(r, i), ringPt(r + 1, i), ringPt(r + 1, ni), ringPt(r, ni), 18, 0.94);
    }
  }
  // Cap the flat crown
  const topC = [0, 1.798, -0.010, 0.5, 0.0];
  for (let i = 0; i < segs; i++) {
    const ni = (i + 1) % segs;
    const p0 = ringPt(0, i), p1 = ringPt(0, ni);
    const i0 = B.add(topC[0], topC[1], topC[2], 18, 0.5, 0, 0.96);
    const i1 = B.add(p0[0], p0[1], p0[2], 18, p0[3], p0[4], 0.94);
    const i2 = B.add(p1[0], p1[1], p1[2], 18, p1[3], p1[4], 0.94);
    B.indices.push(i0, i1, i2);
  }
  // Sharp triangular wedge nose (blocky toy nose)
  const nTop = [0, 1.682, 0.088, 0.5, 0.45];
  const nTip = [0, 1.644, 0.128, 0.5, 0.62];
  const nL = [0.019, 1.640, 0.088, 0.6, 0.63];
  const nR = [-0.019, 1.640, 0.088, 0.4, 0.63];
  const tri = (a, b, c) => {
    const i0 = B.add(a[0], a[1], a[2], 18, a[3], a[4], 0.96);
    const i1 = B.add(b[0], b[1], b[2], 18, b[3], b[4], 0.92);
    const i2 = B.add(c[0], c[1], c[2], 18, c[3], c[4], 0.92);
    B.indices.push(i0, i1, i2);
  };
  tri(nTop, nL, nTip); tri(nTop, nTip, nR); tri(nTip, nL, nR);
  // Stepped blocky toy ears
  for (const s of [-1, 1]) {
    const box = (x0, x1, y0, y1, z0, z1, part, ao = 0.92) => {
      B.flatQuad([x1, y1, z1], [x1, y0, z1], [x1, y0, z0], [x1, y1, z0], part, ao);
      B.flatQuad([x0, y1, z0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1], part, ao);
      B.flatQuad([x0, y1, z1], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], part, ao);
      B.flatQuad([x1, y1, z0], [x1, y0, z0], [x0, y0, z0], [x0, y1, z0], part, ao);
      B.flatQuad([x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], part, ao);
      B.flatQuad([x0, y0, z1], [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], part, ao);
    };
    const ex = s * 0.095;
    box(Math.min(ex, ex + s * 0.022), Math.max(ex, ex + s * 0.022), 1.646, 1.708, -0.028, 0.008, 18, 0.91);
  }
  // Rigid snap-on plastic helmet-hair toupee with closed dome, side-part ridge & boxy back rim (part 19)
  const capPt = (u, v) => {
    const a = u * TAU;
    const ca = Math.cos(a), sa = Math.sin(a);
    const sx = Math.sign(sa) * Math.pow(Math.abs(sa), 0.70);
    const sz = Math.sign(ca) * Math.pow(Math.abs(ca), 0.70);
    const front = smooth(0.1, 0.8, sz);
    const back = smooth(-0.1, -0.7, sz);
    // Use spherical latitude from crown down to edge so the plastic cap always wraps cleanly outside the beveled head!
    const thMax = Math.PI * (0.42 - 0.08 * front + 0.24 * back);
    const th = v * thMax;
    const sTh = Math.sin(th), cTh = Math.cos(th);
    const r = 0.106 + 0.005 * sTh;
    const ridge = v < 0.65 && sx > -0.2 ? 0.012 * bell((sx - 0.18) / 0.28) * (1 - v * 0.8) : 0;
    const x = sx * r * sTh;
    const y = 1.694 + cTh * 0.120 + ridge;
    const z = sz * (r + 0.007) * sTh - 0.009;
    return [x, y, z, u, v];
  };
  for (let j = 0; j < 6; j++) {
    for (let i = 0; i < 12; i++) {
      const u0 = i / 12, u1 = (i + 1) / 12, v0 = j / 6, v1 = (j + 1) / 6;
      B.flatQuad(capPt(u0, v0), capPt(u0, v1), capPt(u1, v1), capPt(u1, v0), 19, 0.93);
    }
  }
  // Yellow/black crash-test fiducial badge discs on left temple & back of head (part 21)
  B.ellipsoid(0.086, 1.728, 0.040, 0.010, 0.020, 0.020, 21, 10, 8, { ao: 1.0, uvMode: "eye" });
  B.ellipsoid(0.000, 1.665, -0.104, 0.024, 0.024, 0.010, 21, 10, 8, { ao: 1.0, uvMode: "eye" });
  B.neck(1.576, 1.466, 0.056, 0.066, -0.012, 17, 10, 5);
  return B.finish();
}

// Level 3 (silver): Stylized arcade caricature head — heroic bobble jaw, flared expressive ears,
// towering 3D rockabilly pompadour wave + ducktail back, and sculpted handlebar mustache.
export function caricatureHead(kit) {
  const B = makeBuilder(kit);
  const cols = 36, rows = 24;
  B.grid(cols, rows, (u, v) => {
    const th = v * Math.PI, ph = u * TAU;
    const sx = Math.sin(th) * Math.sin(ph), sy = Math.cos(th), sz = Math.sin(th) * Math.cos(ph);
    const front = smooth(0.05, 0.75, sz);
    // Exaggerated bobble-ish proportions (~1.08x) with heroic jutting chin & prominent brow/cheeks
    const jaw = bell((sy + 0.52) / 0.34) * smooth(-0.1, 0.6, sz);
    const brow = bell((sy - 0.30) / 0.16) * front;
    const cheek = bell((Math.abs(sx) - 0.55) / 0.28) * bell((sy + 0.04) / 0.24) * front;
    const socket = bell((Math.abs(sx) - 0.36) / 0.19) * bell((sy - 0.13) / 0.12) * front;
    const nose = bell(sx / 0.17) * bell((sy + 0.06) / 0.22) * smooth(0.55, 0.98, sz);
    const rx = 0.092 + 0.008 * cheek + 0.007 * jaw;
    const ry = 0.126;
    const rz = 0.104 + 0.022 * jaw + 0.010 * brow + 0.025 * nose - 0.009 * socket;
    const x = sx * rx;
    const y = 1.674 + sy * ry - 0.014 * jaw;
    const z = sz * rz - 0.008;
    const uu = 0.5 + x / 0.185;
    const vv = (1.805 - y) / 0.265;
    B.add(x, y, z, 18, uu, vv, 0.95 - 0.10 * v);
  });
  // Big expressive flared caricature ears
  for (const s of [-1, 1]) {
    B.ellipsoid(s * 0.102, 1.670, -0.012, 0.013, 0.036, 0.025, 18, 10, 8, { tiltZ: -s * 0.24, tiltY: s * 0.22, ao: 0.92 });
  }
  // Glossy expressive 3D caricature eyes (part 20)
  for (const s of [-1, 1]) {
    B.ellipsoid(s * 0.032, 1.688, 0.088, 0.018, 0.014, 0.013, 20, 10, 8, { uvMode: "eye", ao: 1.0 });
  }
  // Full slick-backed base hair cap wrapping radially (+6 mm) outside the skull ellipsoid down to the nape (part 19)
  B.grid(28, 12, (u, v) => {
    const a = u * TAU;
    const ca = Math.cos(a), sa = Math.sin(a);
    const front = smooth(0.10, 0.80, ca);
    const back = smooth(-0.08, -0.70, ca);
    const thMax = Math.PI * (0.44 - 0.10 * front + 0.25 * back);
    const th = v * thMax;
    const sTh = Math.sin(th), cTh = Math.cos(th);
    const x = sa * sTh * 0.098;
    const y = 1.674 + cTh * 0.132;
    const z = ca * sTh * 0.111 - 0.008;
    B.add(x, y, z, 19, u, v, 0.92);
  });
  // Towering sculpted 3D rockabilly pompadour wave sweeping forward + full back/ducktail! (part 19)
  B.tube([
    [0.0, 1.705, -0.100],
    [0.0, 1.778, -0.068],
    [0.0, 1.816, 0.008],
    [0.0, 1.822, 0.088],
    [0.0, 1.788, 0.126],
    [0.0, 1.758, 0.084],
  ], [0.052, 0.064, 0.066, 0.060, 0.046, 0.028], 19, 12, 0.95, 0.72);
  // Side swept slick wings meeting in a ducktail at the back
  for (const s of [-1, 1]) {
    B.tube([
      [s * 0.060, 1.732, 0.046],
      [s * 0.084, 1.738, -0.005],
      [s * 0.078, 1.708, -0.068],
      [s * 0.028, 1.648, -0.102],
      [0.0, 1.608, -0.094],
    ], [0.026, 0.030, 0.028, 0.022, 0.016], 19, 9, 0.92, 0.78);
  }
  // Glorious curled 3D handlebar mustache (part 19)
  for (const s of [-1, 1]) {
    B.tube([
      [0.0, 1.622, 0.100],
      [s * 0.024, 1.620, 0.098],
      [s * 0.048, 1.610, 0.082],
      [s * 0.062, 1.624, 0.070],
    ], [0.010, 0.011, 0.007, 0.004], 19, 7, 0.94, 0.80);
  }
  B.neck(1.595, 1.466, 0.053, 0.066, -0.014, 17);
  return B.finish();
}

// Level 4 (gold): Nearly perfect realistically proportioned sculpted racer head
// with photo-ready face projection, ruined by hilarious static-electricity helmet hair!
export function helmetHairHead(kit) {
  const B = makeBuilder(kit);
  const cols = 42, rows = 28;
  B.grid(cols, rows, (u, v) => {
    const th = v * Math.PI, ph = u * TAU;
    const sx = Math.sin(th) * Math.sin(ph), sy = Math.cos(th), sz = Math.sin(th) * Math.cos(ph);
    const front = smooth(0.05, 0.70, sz);
    const temple = bell((sy - 0.34) / 0.16) * (1 - front * 0.6); // subtle helmet-band compression ring!
    const brow = bell((sy - 0.27) / 0.12) * front;
    const cheek = bell((Math.abs(sx) - 0.48) / 0.26) * bell((sy + 0.02) / 0.22) * front;
    const socket = bell((Math.abs(sx) - 0.35) / 0.16) * bell((sy - 0.12) / 0.10) * front;
    const nose = bell(sx / 0.15) * bell((sy + 0.04) / 0.20) * smooth(0.60, 0.98, sz);
    const jawTaper = smooth(-0.20, -0.92, sy);
    const chin = bell(sx / 0.24) * bell((sy + 0.70) / 0.22) * front;
    const rx = (0.083 + 0.005 * cheek - 0.005 * temple) * (1 - 0.18 * jawTaper);
    const ry = 0.118;
    const rz = 0.098 + 0.007 * brow + 0.020 * nose + 0.009 * chin - 0.007 * socket - 0.004 * temple;
    const x = sx * rx;
    const y = 1.668 + sy * ry;
    const z = sz * rz - 0.008;
    const uu = 0.5 + x / 0.168;
    const vv = 0.467 + (1.675 - y) * 4.19;
    B.add(x, y, z, 18, uu, vv, 0.96 - 0.08 * v);
  });
  // Clean sculpted realistic ears
  for (const s of [-1, 1]) {
    B.ellipsoid(s * 0.085, 1.666, -0.012, 0.009, 0.030, 0.020, 18, 12, 8, { tiltZ: -s * 0.12, tiltY: s * 0.14, ao: 0.91 });
  }
  // Full closed base hair dome wrapping radially (+6 mm) outside the skull ellipsoid down to the nape (part 19)
  B.grid(32, 14, (u, v) => {
    const a = u * TAU;
    const ca = Math.cos(a), sa = Math.sin(a);
    const front = smooth(0.10, 0.80, ca);
    const back = smooth(-0.08, -0.70, ca);
    const thMax = Math.PI * (0.45 - 0.11 * front + 0.25 * back);
    const th = v * thMax;
    const sTh = Math.sin(th), cTh = Math.cos(th);
    const bandPinch = 1 - 0.025 * bell((th - 1.15) / 0.22); // subtle helmet-band dent while staying strictly outside skull!
    const x = sa * sTh * 0.090 * bandPinch;
    const y = 1.668 + cTh * 0.125;
    const z = ca * sTh * 0.105 * bandPinch - 0.008;
    B.add(x, y, z, 19, u, v, 0.90);
  });
  // Wild gravity-defying 3D static-electricity helmet-hair spikes exploding out of the closed crown & back!
  let seed = 1337;
  const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  for (let i = 0; i < 36; i++) {
    const ang = (i / 36) * TAU + (rnd() - 0.5) * 0.25;
    const ring = 0.12 + rnd() * 0.72;
    const sx = Math.sin(ang) * Math.sin(ring) * 0.070;
    const sz = Math.cos(ang) * Math.sin(ring) * 0.084 - 0.009;
    const sy = 1.756 + Math.cos(ring) * 0.024;
    const len = 0.040 + rnd() * 0.056;
    const dx = Math.sin(ang) * len * (0.78 + 0.42 * rnd());
    const dz = Math.cos(ang) * len * (0.72 + 0.42 * rnd()) - 0.015 * (sz < -0.02 ? 1 : 0);
    const dy = len * (0.62 + 0.55 * rnd());
    B.tube([
      [sx, sy, sz],
      [sx + dx * 0.55, sy + dy * 0.65, sz + dz * 0.55],
      [sx + dx * 1.08, sy + dy * 0.95 + (rnd() - 0.35) * 0.022, sz + dz * 1.08],
    ], [0.014 + rnd() * 0.006, 0.009 + rnd() * 0.004, 0.0020], 19, 6, 0.93, 0.65);
  }
  B.neck(1.595, 1.466, 0.051, 0.064, -0.014, 17);
  return B.finish();
}
