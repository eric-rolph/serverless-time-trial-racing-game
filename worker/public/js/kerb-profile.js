import { Vector3 } from "../vendor/three.module.js";

// TRK1 v2 nominal cross section, in metres. See road.h and road.c's
// grass_fallback corridor. Asphalt micro-relief and turf noise remain
// physics detail, as on the main visual ribbon.
export const KERB_KAPPA = 0.022;
const CROWN = 0.025;
export const roadH = f => 0.005 - CROWN * f * f;
const EDGE = roadH(1);
const SLOPE = (1.2 - CROWN) / 8;
const TREAD = [0.16, 0.86, 0.98];

function ramp(a, b, value) {
  const t = Math.max(0, Math.min(1, (value - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

function height(d, blend, saw) {
  const shoulder = EDGE - SLOPE * d;
  const deck = EDGE + ramp(0, 0.16, d) * (CROWN + 0.008 * ramp(0.12, 0.78, d) + saw);
  return shoulder + blend * (1 - ramp(0.86, 1.1, d)) * (deck - shoulder);
}

// What the kernel adds on a living road (docs/ROAD-SURFACE.md section 8, relief_kerb): ribs along a rumble strip, and a
// sausage along the back of a kerb with teeth. The teeth end under it: a sausage is round (relief_smooth).
export const RIB_PERIOD = 0.30;
const SAW_MEAN = 0.010; // half a tooth
const SAUSAGE_AT = 0.86, SAUSAGE_HALF = 0.20, SAUSAGE_HIGH = 0.050;
const HUMP = [-1.10, -1, -0.82, -0.62, -0.42, -0.21, 0, 0.21, 0.42, 0.62, 0.82, 1, 1.10];

/** How much of a kerb of these kinds lies `u` of the way from station i to the next: the kernel eases from one to the other. */
export function kerbShare(kinds, i, u, ...wanted) {
  const e = u * u * (3 - 2 * u), a = wanted.includes(kinds[i]), b = wanted.includes(kinds[(i + 1) % kinds.length]);
  return (a ? 1 - e : 0) + (b ? e : 0);
}

// Interpolate a station and its two frame axes with the same Catmull-Rom
// weights. Share the scratch vectors across rings, never the returned points.
function sample(out, rows, i0, i1, i2, i3, w0, w1, w2, w3) {
  const a = rows[i0], b = rows[i1], c = rows[i2], d = rows[i3];
  return out.set(
    w0*a[0] + w1*b[0] + w2*c[0] + w3*d[0],
    w0*a[1] + w1*b[1] + w2*c[1] + w3*d[1],
    w0*a[2] + w1*b[2] + w2*c[2] + w3*d[2],
  );
}

export function makeKerbSampler(track, kappa, asphalt, rows, terrainY) {
  const n = track.S;
  const center = new Vector3(), tangent = new Vector3(), up = new Vector3(), side = new Vector3();
  const tmp = new Vector3();
  let half = 0, blend = 0;
  const place = (i, u, sign) => {
    const prev = (i + n - 1) % n, j = (i + 1) % n, next = (j + 1) % n;
    const u2 = u * u, u3 = u2 * u;
    const w0 = (-u + 2*u2 - u3) * 0.5, w1 = 1 + (-5*u2 + 3*u3) * 0.5;
    const w2 = (u + 4*u2 - 3*u3) * 0.5, w3 = (u3 - u2) * 0.5;
    sample(center, track.center, prev, i, j, next, w0, w1, w2, w3);
    sample(tangent, track.tangent, prev, i, j, next, w0, w1, w2, w3).normalize();
    sample(up, track.up, prev, i, j, next, w0, w1, w2, w3);
    up.addScaledVector(tangent, -up.dot(tangent)).normalize();
    side.crossVectors(up, tangent).multiplyScalar(sign);
    half = ((1 - u) * track.width[i] + u * track.width[j]) * 0.5;
    const curvature = Math.abs((1 - u) * kappa[i] + u * kappa[j]);
    blend = ramp(KERB_KAPPA, KERB_KAPPA + 0.003, curvature);
  };
  const ringAt = (i, u, sign, saw, capWidth) => {
    const j = (i + 1) % n;
    place(i, u, sign);

    // Tuck under the actual straight asphalt chord even on the outside
    // of a tight bend. The next four points use the banked physics frame.
    const edge = center.clone().addScaledVector(side, half).addScaledVector(up, EDGE);
    const col = sign > 0 ? rows - 1 : 0;
    const tuck = new Vector3().fromArray(asphalt, 3 * (i * rows + col))
      .lerp(tmp.fromArray(asphalt, 3 * (j * rows + col)), u);
    const inset = Math.min(0, tmp.subVectors(edge, tuck).dot(side)) - 0.06;
    tuck.addScaledVector(side, inset).addScaledVector(up, -0.002);
    const ring = [tuck, edge];

    // Only narrow the decorative lead-in beyond the active kerb band.
    const width = blend > 0 ? 1 : capWidth;
    for (const d0 of TREAD) {
      const d = d0 * width;
      ring.push(center.clone().addScaledVector(side, half + d).addScaledVector(up, height(d, blend, saw)));
    }

    // Extend the last face through the physical shoulder at 1.10 m, then
    // bury it below the actual terrain. Only this point needs a terrain query.
    const d = 1.1 * width;
    const skirt = center.clone().addScaledVector(side, half + d).addScaledVector(up, EDGE - SLOPE * d);
    skirt.lerp(ring[4], -1); // continue the 12 cm chamfer for another 12 cm
    const ground = terrainY(skirt.x, skirt.z);
    if (ground !== null) skirt.y = Math.min(skirt.y, ground - 0.06);
    ring.push(skirt);
    return ring;
  };
  /** The sausage across, over the whole of its width: `share` of its height on what the kerb is there, its rims in the concrete. */
  ringAt.hump = (i, u, sign, saw, share) => {
    place(i, u, sign);
    return HUMP.map((q) => {
      const d = SAUSAGE_AT + SAUSAGE_HALF * q, t = Math.max(0, 1 - q * q), h = Math.abs(q) > 1 ? -0.015 : 0.003 + SAUSAGE_HIGH * share * t * t - 0.012 * (1 - share);
      return center.clone().addScaledVector(side, half + d).addScaledVector(up, height(d, blend, saw + share * t * t * (SAW_MEAN - saw)) + h);
    });
  };
  return ringAt;
}
