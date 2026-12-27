// Keep the helmet, carried objects and complete body. The alternate heads
// use ordinary rest coordinates, weights and the very same shadow pass.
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
  body.setIndex(keep);
  cap.dispose();
  return body;
}

// A folded paper bag. The narrow sides tuck in down the middle, the top
// is creased and the bottom is a little crooked over the collar.
export function paperHead(kit) {
  const pos = [], uv = [], look = [], weights = [], indices = [], joints = [];
  const add = (x, y, z, part, u, v, neck = 0) => {
    pos.push(x, y, z);
    uv.push(u, v);
    look.push(part, .96 - .37 * neck);
    weights.push(1 - neck, neck, 0, 0);
    joints.push(kit.bones.head, kit.bones.neck, 0, 0);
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
  const fold = (u, v, d, part, a, b) => {
    const c = 2 * u - 1, t = 1 - Math.abs(2 * d - 1);
    const seam = .028 * t ** 1.5 * Math.sin(Math.PI * (.96 * v + .02));
    const x = c * (.091 + .005 * v - seam) + .003 * Math.sin(13 * v + d * 4 + u * 2);
    const y = 1.792 - v * .228 - .005 * c + .003 * Math.sin(21 * u + 5 * d) * v;
    const z = .086 - d * .183 + (.007 * Math.sin(3.14 * u) + .004 * Math.sin(5 * u + 8 * v)) * (1 - 2 * d);
    add(x, y, z, part, a, b);
  };
  grid(16, 9, (u, v) => fold(u, v, 0, 15, u, v));
  grid(16, 9, (u, v) => fold(1 - u, v, 1, 16, u, v));
  grid(8, 9, (u, v) => fold(1, v, u, 16, u, v));
  grid(8, 9, (u, v) => fold(0, v, 1 - u, 16, u, v));
  grid(16, 8, (u, v) => fold(u, 0, 1 - v, 16, u, v));
  grid(16, 8, (u, v) => fold(u, 1, v, 16, u, v));
  grid(24, 6, (u, v) => {
    const a = u * Math.PI * 2;
    add(Math.sin(a) * .053, 1.61 - v * .147, Math.cos(a) * .057 - .017, 17, u, v, v);
  });
  return replaceHead(kit, { pos, indices, uv, look, weights, joints });
}
