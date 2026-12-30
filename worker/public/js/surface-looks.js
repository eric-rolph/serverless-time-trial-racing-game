// What the surfaces of a circuit look like and, apart from that, where they lie.
// surfaceLook() knows nothing of places and roadSurfaces() nothing of colours: once the physics brings a map of its own
// surfaces, that map takes the place of roadSurfaces() and every picture stays as it is.

/**
 * colour: linear, of the bare dry surface. grain: how much its single stones show, 1 = the usual asphalt.
 * sheen: how much sky it throws back when seen flat along the ground, 0..1. wear: how dark rubber can get on it, 0..1.
 */
const LOOKS = {
  "asphalt-old": { colour: [0.100, 0.098, 0.095], grain: 1.0, sheen: 0.50, wear: 0.90 },
  "asphalt-new": { colour: [0.089, 0.088, 0.087], grain: 0.80, sheen: 0.42, wear: 0.72 },
  "asphalt-coarse": { colour: [0.103, 0.101, 0.097], grain: 1.30, sheen: 0.55, wear: 0.95 },
  concrete: { colour: [0.300, 0.290, 0.268], grain: 0.35, sheen: 0.34, wear: 1.0 },
  patch: { colour: [0.091, 0.090, 0.089], grain: 0.85, sheen: 0.45, wear: 0.80 },
  "run-off": { colour: [0.112, 0.112, 0.110], grain: 0.85, sheen: 0.42, wear: 0.60 },
  "artificial-turf": { colour: [0.030, 0.098, 0.043], grain: 0.0, sheen: 0.10, wear: 0.35 },
  gravel: { colour: [0.420, 0.285, 0.172], grain: 1.0, sheen: 0.0, wear: 0.0 },
  sand: { colour: [0.470, 0.350, 0.245], grain: 0.4, sheen: 0.0, wear: 0.0 },
  dirt: { colour: [0.092, 0.068, 0.043], grain: 0.6, sheen: 0.0, wear: 0.0 },
  grass: { colour: [0.054, 0.063, 0.026], grain: 0.0, sheen: 0.05, wear: 0.0 },
};
export const SURFACE_NAMES = Object.keys(LOOKS);

export function surfaceLook(name) {
  const look = LOOKS[name];
  if (!look) throw Error(`No look for the surface "${name}"`);
  return look;
}

const hash = (a, b = 0) => { const x = Math.sin(a * 127.1 + b * 311.7 + 9.3) * 43758.5453; return x - Math.floor(x); };
const soft = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/**
 * Where which asphalt lies: most of a circuit is one old surface; now and then a lane of the paver has been laid again for
 * some hundred metres, once or twice the whole width. Returns (metres along the road, lane 0..2) => { name, tone }, tone = brightness of that day's load.
 * All of it is asphalt with the grip the physics gives the road.
 */
export function roadSurfaces({ length, seed = 1 }) {
  const lanes = [0, 1, 2].map((lane) => {
    const cuts = [];
    for (let s = -40 * hash(seed, lane), k = 0; s < length; k++) {
      const long = 130 + 330 * hash(k, seed + lane * 7.3), what = hash(k + 0.5, seed + lane * 3.1);
      // The last piece ends where the first began, so that the line has no joint of its own
      cuts.push({ from: s, name: what < 0.12 ? "asphalt-new" : what < 0.24 ? "patch" : what > 0.86 ? "asphalt-coarse" : "asphalt-old", tone: 0.955 + 0.09 * hash(k, lane + 5.7) });
      s += long;
    }
    return cuts;
  });
  const wide = [];
  for (let s = 260 + 420 * hash(seed, 41), k = 0; s < length - 200; k++) {
    const long = 90 + 230 * hash(k, seed + 43);
    wide.push({ from: s, to: Math.min(s + long, length - 60), tone: 0.98 + 0.04 * hash(k, 47) });
    s += long + 1100 + 900 * hash(k, seed + 53);
  }
  return (s, lane) => {
    const across = wide.find((p) => s >= p.from && s < p.to), cuts = lanes[lane];
    if (across) return { name: "asphalt-new", tone: across.tone * (0.98 + 0.02 * lane) };
    let k = cuts.length - 1;
    while (k > 0 && cuts[k].from > s) k--;
    return cuts[k];
  };
}

/** Cells of the road book along the circuit, and its rows: joints, three lanes, the worn line. */
export const BOOK = { cells: 2048, rows: 5, lane: 1, line: 4, wide: 8, shift: 16 };
const byte = (v) => Math.max(0, Math.min(255, Math.round(v * 255)));

/**
 * The road along its length as numbers for the asphalt shader, in one small picture (read cell by cell, never filtered).
 * joints: bytes of the expansion joints. surfaces: as roadSurfaces() returns. line(s): { wide, brake, power, shift } of the
 * worn line: half its width and how far it leaves the groove (m), how hard cars brake and how much they put down there, 0..1.
 */
export function roadBook({ length, joints, surfaces, line }) {
  const { cells, rows } = BOOK, out = new Uint8Array(cells * rows * 4), plain = surfaceLook("asphalt-old");
  const grey = (c) => (c[0] + c[1] + c[2]) / 3;
  out.set(joints.subarray(0, cells * 4));
  for (let x = 0; x < cells; x++) {
    const s = ((x + 0.5) / cells) * length;
    for (let lane = 0; lane < 3; lane++) {
      const { name, tone } = surfaces(s, lane), look = surfaceLook(name), o = ((BOOK.lane + lane) * cells + x) * 4, g = grey(look.colour);
      out[o] = byte((tone * g) / grey(plain.colour) / 2);
      out[o + 1] = byte(0.5 + (look.colour[0] - look.colour[2]) / g - (plain.colour[0] - plain.colour[2]) / grey(plain.colour)); // warmer or colder than old asphalt
      out[o + 2] = byte(look.grain / 2);
      out[o + 3] = byte(look.sheen);
    }
    const w = line(s), o = (BOOK.line * cells + x) * 4;
    out[o] = byte(w.wide / BOOK.wide); out[o + 1] = byte(w.brake); out[o + 2] = byte(w.power); out[o + 3] = byte(0.5 + w.shift / BOOK.shift);
  }
  return out;
}

/**
 * The worn line of a circuit: narrow where cars are fast, wide where they brake next to each other, and from every apex a
 * fan that opens to the outside, where they put the power down and run out to the kerb.
 */
export function wornLine({ n, distance, turns, brake, lineOff, half }) {
  const length = distance[n], power = new Float32Array(n), fan = new Float32Array(n), shift = new Float32Array(n);
  for (const { start, end, peak, peakIdx, direction } of turns) {
    const hard = Math.min(1, peak / 0.028), from = distance[peakIdx], out = ((distance[end % n] - from) % length + length) % length + 45 + 60 * hard;
    for (let j = 0; j < n; j++) {
      const i = (peakIdx + j) % n, far = ((distance[i] - from) % length + length) % length;
      if (far > out || j > n / 2) break;
      const t = far / out, much = hard * soft(0, 0.12, t) * (1 - soft(0.55, 1, t));
      if (much > power[i]) power[i] = much;
      const open = hard * soft(0, 0.55, t) * (1 - soft(0.72, 1, t));
      if (open > fan[i]) { fan[i] = open; shift[i] = direction * open; }
    }
  }
  const at = (list, s) => {
    let a = 0, b = n;
    while (b - a > 1) { const m = (a + b) >> 1; if (distance[m] <= s) a = m; else b = m; }
    const t = (s - distance[a]) / Math.max(0.01, distance[a + 1] - distance[a]);
    return list[a] * (1 - t) + list[(a + 1) % n] * t;
  };
  return (s) => {
    const b = at(brake, s), f = at(fan, s), room = Math.max(1, half(s) - 0.8), line = at(lineOff, s);
    const wide = 1.55 + 0.95 * b + 2.1 * f, move = Math.max(-room - line, Math.min(room - line, 1.9 * at(shift, s)));
    return { wide: Math.min(wide, room), brake: Math.min(1, b), power: Math.min(1, at(power, s)), shift: move };
  };
}

/** Reads the road book in a shader. Needs uniform sampler2D uRoadBook, uTrackLength and the metres along the road. */
export const BOOK_GLSL = /* glsl */ `
float bookJoint = 0.0; // how much of the last piece's tarred joint a pixel shows
vec4 bookLane( float at, float lane, float soft ) {
  // Pieces of asphalt end in a cut across the lane, never harder than one pixel, and the cut is filled with tar
  float x = fract( at ) * ${BOOK.cells}.0, cell = floor( x ), f = x - cell, w = clamp( soft * ${BOOK.cells}.0, 0.004, 1.0 );
  int y = ${BOOK.lane} + int( clamp( lane, 0.0, 2.0 ) ), a = int( cell ) % ${BOOK.cells};
  vec4 here = texelFetch( uRoadBook, ivec2( a, y ), 0 );
  bookJoint = 0.0;
  if ( f < 0.94 - w ) return here;
  vec4 next = texelFetch( uRoadBook, ivec2( ( a + 1 ) % ${BOOK.cells}, y ), 0 );
  bookJoint = step( 0.004, dot( abs( here - next ), vec4( 1.0 ) ) ) * ( 1.0 - smoothstep( 0.010, 0.016 + 0.5 * w, abs( f - 0.97 + 0.5 * w ) ) ) * 0.016 / ( 0.016 + 0.5 * w );
  return mix( here, next, clamp( ( f - 0.97 + w ) / w, 0.0, 1.0 ) );
}
/** The asphalt at a place across the road, 0..3 lanes; two lanes meet in a line as soft as one pixel. joint: tar between two pieces. */
vec4 bookAsphalt( float at, float lane, float soft, out float joint ) {
  float l = lane - 0.5, k = floor( l ), t = clamp( ( l - k - 0.5 ) / max( fwidth( lane ), 0.003 ) + 0.5, 0.0, 1.0 );
  vec4 a = bookLane( at, k, soft ); joint = bookJoint * ( 1.0 - t );
  if ( t <= 0.0 ) return a;
  vec4 b = bookLane( at, k + 1.0, soft ); joint += bookJoint * t;
  return mix( a, b, t );
}
vec4 bookLine( float at ) {
  float x = fract( at ) * ${BOOK.cells}.0 - 0.5, cell = floor( x );
  int a = ( int( cell ) + ${BOOK.cells} ) % ${BOOK.cells};
  vec4 v = mix( texelFetch( uRoadBook, ivec2( a, ${BOOK.line} ), 0 ), texelFetch( uRoadBook, ivec2( ( a + 1 ) % ${BOOK.cells}, ${BOOK.line} ), 0 ), x - cell );
  return vec4( v.r * ${BOOK.wide}.0, v.gb, ( v.a - 0.50196 ) * ${BOOK.shift}.0 );
}
`;
