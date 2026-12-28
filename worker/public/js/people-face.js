// The 24 portraits share registered 256 by 336 face coordinates. Each
// head has its own brow, eye sockets and blend into the neck. Bind the
// lids to the actual triangles once, while unpacking the nearest LOD.
const ACROSS = 8;
export const LID_POINTS = 8 * ACROSS;
export const LID_INDICES = 8 * (ACROSS - 1) * 3;

// The authoring tool sorts the two smallest (shoulder) influences by
// strength. Follow the bone numbers so a split never swaps left and right.
function skin(mesh, j, a, b, c, A, B, C) {
  const { wt, bone } = mesh;
  const weight = (v, id) => wt[bone[v + 2] === id ? v + 2 : v + 3];
  bone.set([2, 1, 3, 5], j);
  wt[j + 1] = Math.round(A * wt[a + 1] + B * wt[b + 1] + C * wt[c + 1]);
  for (const id of [3, 5]) {
    wt[j + (id + 1) / 2] = Math.round(A * weight(a, id) + B * weight(b, id) + C * weight(c, id));
  }
  wt[j] = 255 - wt[j + 1] - wt[j + 2] - wt[j + 3];
}

function sockets({ idx, bone, ex, uv, pos, nrm }, start, end) {
  const near = [];
  const unit = 65535;
  for (let t = start; t < end; t += 3) {
    const a = 4 * idx[t], b = 4 * idx[t + 1], c = 4 * idx[t + 2];
    if (bone[a] !== 2 || ex[a] || pos[a + 2] < 0 || bone[b] !== 2 || bone[c] !== 2) continue;
    const u = uv[a + 2], v = uv[a + 3];
    const x = uv[b + 2] - u, y = uv[b + 3] - v, p = uv[c + 2] - u, q = uv[c + 3] - v;
    const d = x * q - y * p;
    if (d) near.push({ a, b, c, u, v, x, y, p, q, d });
  }
  return (px, py) => {
    for (const { a, b, c, u, v, x, y, p, q, d } of near) {
      const du = px * unit / 256 - u, dv = (0.75 - py / 672) * unit - v;
      const B = (du * q - dv * p) / d, C = (dv * x - du * y) / d, A = 1 - B - C;
      if (Math.min(A, B, C) < -1e-5) continue;
      const sample = (data, k) => data[a + k] * A + data[b + k] * B + data[c + k] * C;
      return {
        p: [0, 1, 2].map(k => 2 * sample(pos, k) / 32767),
        n: [0, 1, 2].map(k => sample(nrm, k) / 127),
        bind: [a, b, c, A, B, C],
      };
    }
    throw new Error("Face mesh lacks eye landmarks");
  };
}

// Lift each panel only enough to span the actual surface. The high and
// low panels share their contact position and bind, even on a tilted head.
function lidColumn(sample, side, i) {
  const t = 2 * i / ACROSS - 1, span = Math.sqrt(1 - t * t);
  const x = 128 + 46 * side + t * 27, line = 159.0 - t * side;
  const shut = line + 3.1 * span, meet = sample(x, shut);
  let hull = 0;
  const base = [-13.3, 8.85].map(offset => {
    const y = line + offset * span, point = sample(x, y);
    let height = 0;
    for (const f of [0.25, 0.5, 0.75]) {
      const q = sample(x, y + (shut - y) * f);
      const flat = point.p[2] + (meet.p[2] - point.p[2]) * f;
      height = Math.max(height, q.p[2] - flat);
    }
    hull = Math.max(hull, height);
    point.p[2] += 0.85 * height + 0.0003 + 0.00165 * Math.min(1, span * 1.75);
    return point;
  });
  meet.p[2] += 1.16 * hull + 0.0003 + 0.00184 * Math.min(1, span * 1.75);
  return { x, meet, base, span };
}

export function fitLids(mesh, start, end, first) {
  const { idx, pos, nrm, ex, uv } = mesh;
  const sample = sockets(mesh, start, end);
  let w = end, v = first;
  for (const side of [-1, 1]) {
    const columns = Array.from({ length: ACROSS + 1 }, (_, i) => lidColumn(sample, side, i));
    for (const upper of [true, false]) for (let i = 0; i <= ACROSS; ++i) {
      const { x, meet, span } = columns[i], base = columns[i].base[upper ? 0 : 1];
      // The root stays attached. The leading edge travels to the contact
      // line. Only these vertices use the spare UV pair for motion.
      const a = v;
      for (let edge = i ? 0 : 1; edge <= (i === ACROSS ? 0 : 1); ++edge, ++v) {
        const j = v * 4;
        for (let k = 0; k < 3; ++k) {
          pos[j + k] = Math.round(base.p[k] * 16383.5);
          nrm[j + k] = Math.round(base.n[k] * 127);
        }
        skin(mesh, j, ...meet.bind);
        ex[j] = upper ? 7 : 8;
        ex[j + 1] = 128 + Math.round((meet.p[0] - base.p[0]) * 10000);
        ex[j + 2] = edge; ex[j + 3] = Math.round(255 * span);
        const source = upper ? 178.0 + 5 * edge : 174 - 3 * edge;
        uv[j] = Math.round(x / 256 * 65535);
        uv[j + 1] = Math.round(source / 336 * 65535);
        for (let k = 1; k <= 2; ++k) uv[j + 1 + k] = 32768 + Math.round((meet.p[k] - base.p[k]) * 1000000);
      }
      // A single point at each corner, so no permanently flat triangles.
      if (i > 1) {
        idx.set(upper ? [a - 2, a - 1, a] : [a - 2, a, a - 1], w);
        w += 3;
      }
      if (i > 0 && i < ACROSS) {
        idx.set(upper ? [a - 1, a + 1, a] : [a - 1, a, a + 1], w);
        w += 3;
      }
    }
  }
}

// Split the existing portrait along the crease from one lip corner to
// the other. The inside edge is a second surface of warm inner lip.
// Reuse the face's bind weights, UVs and material at the line of contact.
export const MOUTH_POINTS = 6 * 8 + 2;
export const MOUTH_INDICES = 6 * 12 + 2 * 3;
const MOUTH_V = 65535 * (0.75 - 251.5 / 672);
export function fitMouth(mesh, start, end, first, to) {
  const { idx, pos, nrm, bone, ex, uv } = mesh;
  let next = first, w = to;
  const across = (a, b, t, data, k) => data[a + k] + (data[b + k] - data[a + k]) * t;
  const corners = new Map();
  function seam(a, b, t) {
    const key = Math.min(a, b) + ":" + Math.max(a, b);
    const cut = corners.get(key);
    if (cut) {
      corners.delete(key);
      return cut.at;
    }
    const at = next;
    corners.set(key, { first: a / 4, second: b / 4, at });
    for (let k = 0; k < 4; ++k, ++next) {
      const j = next * 4;
      for (const data of [pos, nrm, uv, ex]) {
        for (let c = 0; c < 4; ++c) data[j + c] = Math.round(across(a, b, t, data, c));
      }
      skin(mesh, j, a, b, b, 1 - t, t, 0);
      ex[j] = k < 2 ? 0 : 9;
      ex[j + 2] = 254 + (k & 1);
    }
    return at;
  }
  for (let i = start; i < end; i += 3) {
    if (ex[idx[i] * 4] || bone[idx[i] * 4] !== 2 || pos[idx[i] * 4 + 2] <= 0) continue;
    const h = idx[i], j = idx[i + 1], k = idx[i + 2];
    const topH = uv[h * 4 + 3] > MOUTH_V, topJ = uv[j * 4 + 3] > MOUTH_V, topK = uv[k * 4 + 3] > MOUTH_V;
    if (topH === topJ && topH === topK) continue;
    const [a, b, c] = topH === topJ ? [k, h, j] : topH === topK ? [j, k, h] : [h, j, k];
    const u = uv[a * 4 + 3], t = (MOUTH_V - u) / (uv[b * 4 + 3] - u), s = (MOUTH_V - u) / (uv[c * 4 + 3] - u);
    const x = across(4 * a, 4 * b, t, uv, 2) * 256 / 65535, y = across(4 * a, 4 * c, s, uv, 2) * 256 / 65535;
    if (Math.min(x, y) > 151 || Math.max(x, y) < 105) continue;
    if (w >= to + MOUTH_INDICES - 6) throw new Error("Mouth exceeds the fine mesh budget");
    const p = seam(4 * a, 4 * b, t), q = seam(4 * a, 4 * c, s);
    const odd = u > MOUTH_V ? 0 : 1, pair = 1 - odd;
    idx.set([a, p + odd, q + odd], i);
    idx.set([p + pair, b, c, p + pair, c, q + pair,
      p + odd + 2, p + pair + 2, q + odd + 2, q + odd + 2, p + pair + 2, q + pair + 2], w);
    w += 12;
  }
  // Each corner lies on a shared edge. Split its neighbour as well so
  // a glance or a raised arm cannot pull open a T-junction in the cheek.
  const matches = (a, b) => a === b || (pos[4 * a] === pos[4 * b] &&
    pos[4 * a + 1] === pos[4 * b + 1] && pos[4 * a + 2] === pos[4 * b + 2]);
  for (const { first, second, at } of corners.values()) {
    const u = uv[4 * at + 2] * 256 / 65535;
    if (u > 105 && u < 151) continue; // interior UV seam: both sides are already split
    for (let i = start; i < end; ++i) {
      if (!matches(idx[i], first) && !matches(idx[i], second)) continue;
      const t = i - i % 3, b = t + (i + 1) % 3;
      const reverse = matches(idx[i], second);
      if (!matches(idx[b], reverse ? first : second)) continue;
      let mid = at;
      // The jacketed model has a separate UV island on this cheek.
      if (idx[i] !== (reverse ? second : first) || idx[b] !== (reverse ? first : second)) {
        mid = next++;
        for (const data of [pos, nrm, bone, mesh.wt, uv, ex]) data.copyWithin(4 * mid, 4 * at, 4 * at + 4);
        const y = uv[idx[i] * 4 + 3], f = (MOUTH_V - y) / (uv[idx[b] * 4 + 3] - y);
        for (let k = 0; k < 2; ++k) uv[4 * mid + k] = Math.round(across(4 * idx[i], 4 * idx[b], f, uv, k));
      }
      idx.set([mid, idx[b], idx[t + (i + 2) % 3]], w);
      idx[b] = mid;
      w += 3;
      break;
    }
  }
  return { next, w };
}

// Elapsed scene time freezes in a pause. A different beat in each window
// avoids a crowd that blinks on a loop. The two eyes close as a pair.
const fract = x => x - Math.floor(x);
const ease = x => x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x);
function stroke(t) {
  return ease(t / 0.059) * (1 - ease((t - 0.092) / 0.109));
}
export function blink(seed, time) {
  if (!Number.isFinite(time)) return 0;
  const block = 4.0 + fract(seed * 93.16) * 1.7;
  const u = time / block + fract(seed * 37.31);
  const mark = fract(Math.sin(Math.floor(u) * 4.71 + seed * 251) * 1031.5);
  const t = (fract(u) * block - 0.54 - mark * 2.55) / (0.86 + fract(seed * 361.7) * 0.34);
  return stroke(t) + (mark < 0.12 ? 0.94 * stroke(t - 0.277) : 0);
}

// Action numbers in crowd-life.js. Life actors can be replaced, startled
// or assigned a pose at any time. No cue means a relaxed, closed mouth.
const CHEER = 3, ARGUE = 10, GASP = 18, NAP = 33, LEAN = 41, APOLOGY = 46;
const DRINK = 51, SIT_CHEER = 70, TALK = 73;

export function faceCue(a, prop, pose, at) {
  pose[at + 3] = pose[at + 7] = 0;
  const reacting = a.react && (!a.busy || a.act === LEAN);
  const act = reacting ? a.react : a.act, s = a.seed;
  // A scheduled startle has its own elapsed time, even if the person
  // has been watching from the same spot for a minute.
  const t = reacting && act === GASP ? a.replyDur - a.reactT : a.actT;
  if (!Number.isFinite(t + s) || a.dodge || a.own || a.panicStage || a.sip > 0) return;
  if (act === NAP && !a.f_ground) {
    pose[at + 7] = ease(t / 0.35);
    return;
  }
  let jaw = 0;
  if (act === TALK || act === ARGUE || act === APOLOGY) {
    if (a.sale) {
      // The customer orders first. The seller answers after passing it.
      if (a.sale.staff === a && !a.sale.release) return;
      if (t >= 1.05) return;
    }
    const beat = t * (19.5 + s * 6.2) + 0.65 * Math.sin(t * 9.3 + s);
    const word = 0.54 + 0.33 * Math.sin(beat) + 0.13 * Math.sin(beat * 0.53 + s * 7);
    const breath = a.sale ? 1 - ease((t - 0.78) / 0.27) : ease(0.66 + 0.54 * Math.sin(t * 2.4 + s * 5));
    jaw = (act === ARGUE ? 0.95 : 0.76) * word * breath;
  } else if (act === CHEER || act === SIT_CHEER) {
    jaw = 0.58 + 0.19 * Math.sin(t * 7.5 + s * 9);
  } else if (act === GASP) {
    jaw = 0.85 * (1 - ease((t - 0.32) / 0.45));
  } else if (act === DRINK && prop?.bite > 0) {
    // The jaw works only while the food is clear of the mouth.
    const elapsed = t - (a.sipDelay || 0) - 0.38 - s * 0.85, period = 6.5 + s * 4.3;
    if (elapsed >= 3 * period) return;
    const phase = elapsed % period - (2.13 + s * 0.47);
    jaw = (0.19 + 0.17 * Math.sin(phase * 11.3)) * ease(phase / 0.22) * (1 - ease((phase - 1.18) / 0.47));
  }
  pose[at + 3] = jaw * ease(t / 0.12);
}

// Both edges have the same four-bone skinning as the contact line.
// A rolled leading edge keeps both panels over the cornea until they meet.
export const FACE_VERTEX = /* glsl */ `
void moveLid(float closed, bool upper, inout vec3 p, inout vec3 n) {
  float edge = nEx.z, f = closed * edge;
  p += f * vec3((nEx.y - 128.0) * 0.0001, (nUv.zw * 65535.0 - 32768.0) * 0.000001);
  p.z += f * (1.0 - f) * 0.004 * (nEx.w / 255.0);
  n.y = mix(n.y, upper ? 0.14 - 0.40 * f : 0.03 + 0.08 * f, closed * (upper ? 0.65 : 0.45));
  n.z = max(n.z, 0.72);
  n = normalize(n);
}

// A small rotation about a transverse hinge, behind and above the
// lower lip. Fade to zero across the cheek, at the neck and the skull.
void moveJaw(float amount, float face, vec2 portrait, inout vec3 p, inout vec3 n) {
  // These two portraits have a higher lip line. Keep their mouths at rest.
  if (face >= 20.0 && face < 22.0) return;
  float d = (0.75 - portrait.y) * 672.0;
  float reach = 1.0 - smoothstep(8.5, 22.8, abs(portrait.x * 256.0 - 128.0));
  float crease = (1.0 - smoothstep(2.5, 14.0, abs(d - 251.5))) * reach;
  float lo = nEx.z > 253.0 ? step(254.5, nEx.z) : step(251.5, d);
  float jaw = mix(smoothstep(245.0, 272.0, d), mix(-0.08, 0.67, lo), crease);
  jaw *= smoothstep(0.006, 0.088, p.z) * (1.0 - smoothstep(318.0, 365.0, d));
  // Keep a small chew quiet. Let a stressed syllable open the lip
  // seam by about 6 mm, with less travel toward the corners.
  float theta = mix(0.070, 0.129, smoothstep(0.20, 0.61, amount)) * amount * jaw;
  float sn = sin(theta), cs = cos(theta);
  mat2 turn = mat2(cs, sn, -sn, cs);
  vec2 hinge = vec2(0.143, 0.010);
  p.yz = hinge + turn * (p.yz - hinge);
  n.yz = turn * n.yz;
}
`;
