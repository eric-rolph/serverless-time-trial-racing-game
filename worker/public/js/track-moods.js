// The light a circuit is raced in. Every circuit gets its own, always the same one for the same circuit, until the
// player chooses another. A mood is one of the light presets of lighting.js with its own sun, sky, haze and exposure.
// All of them are dry: rain changes the grip and is a choice of its own.

const DEG = Math.PI / 180;

/** el: height of the sun, lowest and highest. from: where it stands, in degrees off the main straight (0 = straight ahead). */
export const MOODS = [
  { key: "clear-morning", name: "Clear morning", base: "midday", el: [23, 29], from: [55, -55, 115, -115],
    light: { sunColor: 0xffecd0, sunInt: 5.0, skyTop: 0x0d529c, skyHorizon: 0xc6dcec, cloudCover: 0.16, cirrusCover: 0.42, fog: 0xb9cfdd, exposure: 1.03, atmoHaze: 0.16, haze: 0.42 } },
  { key: "high-noon", name: "High noon", base: "midday", el: [52, 55], from: [30, -30, 90, -90],
    light: { cloudCover: 0.2, cirrusCover: 0.3, sunInt: 5.0, exposure: 0.9 } },
  { key: "broken-cloud", name: "Broken cloud", base: "midday", el: [36, 45], from: [70, -70, 140, -140],
    light: { cloudCover: 0.6, cirrusCover: 0.3, cloudShadow: 0x6b7c94, exposure: 0.97 } },
  { key: "summer-clouds", name: "Summer clouds", base: "midday", el: [44, 50], from: [60, -60, 120, -120], light: {} },
  { key: "high-cloud", name: "Thin high cloud", base: "midday", el: [32, 40], from: [80, -80, 150, -150],
    light: { sunColor: 0xfff1dc, sunInt: 3.9, skyTop: 0x3a6ea8, skyHorizon: 0xcddbe6, cloudCover: 0.2, cirrusCover: 0.98, fog: 0xb6c8d4, disc: 0.86, exposure: 1.02, atmoHaze: 0.22, hemiInt: 0.84 } },
  { key: "hazy-afternoon", name: "Hazy afternoon", base: "hazy", el: [25, 31], from: [75, -75, 135, -135], light: {} },
  { key: "morning-mist", name: "Morning mist", base: "hazy", el: [17, 22], from: [100, -100, 150, -150],
    light: { sunColor: 0xffe9cc, sunInt: 4.3, skyTop: 0x5d82a8, skyHorizon: 0xe6e4de, skyBottom: 0x5a5a58, fog: 0xdcdedd, fogNear: 46, fogFar: 560, mist: 1, glowC: 0xffe9c8, haze: 1.2, exposure: 1.06, gradeGain: [1.01, 1.005, 0.985] } },
  { key: "late-afternoon", name: "Late afternoon", base: "golden", el: [20, 25], from: [70, -70, 125, -125],
    light: { sunColor: 0xffdaa6, sunInt: 4.9, skyTop: 0x17508f, skyHorizon: 0xf2d6b2, skyBottom: 0x47423f, glowC: 0xffd79c, haze: 0.62, cloudTint: 0xffe6c6, cloudShadow: 0x6a7184, fog: 0xd8c4a8, exposure: 1.02, gradeGain: [1.03, 1.005, 0.965] } },
  { key: "golden-evening", name: "Golden evening", base: "golden", el: [14, 17], from: [60, -60, 120, -120], light: {} },
  { key: "sunrise", name: "Sunrise", base: "golden", el: [13, 15.5], from: [85, -85, 145, -145],
    light: { sunColor: 0xffcda2, skyTop: 0x2d66a0, skyHorizon: 0xffcfa4, skyBottom: 0x4a4648, cloudCover: 0.28, cirrusCover: 0.86, cloudTint: 0xffd6b8, cloudShadow: 0x727a8a, fog: 0xdfc5b0, glowC: 0xffcfa4, haze: 0.86, exposure: 1.1, atmoHaze: 0.46, gradeGain: [1.03, 1.0, 0.975] } },
  { key: "after-rain", name: "After the rain", base: "midday", el: [27, 34], from: [95, -95, 140, -140],
    light: { sunColor: 0xffefd8, sunInt: 4.4, skyTop: 0x29568c, skyHorizon: 0xc3d2de, skyBottom: 0x363a40, cloudCover: 0.7, cirrusCover: 0.2, cloudTint: 0xf4f2ee, cloudShadow: 0x4d5b70, fog: 0xa8b9c6, fogNear: 100, fogFar: 1000, exposure: 1.03, atmoHaze: 0.26, hemiInt: 0.8, damp: 0.62, mist: 0.85 } },
  { key: "grey-sky", name: "Grey sky", base: "overcast", el: [44, 50], from: [90, -90], light: {} },
  { key: "floodlit-night", name: "Floodlit night", base: "night", el: [42, 50], from: [110, -110, 60, -60], light: {} },
];

const NIGHTS = 8; // one race in eight is a night race
const LOW_SUN = 20, AHEAD = 20, MAX_AHEAD = 0.15; // degrees, degrees, share of the lap

function mix(hash, salt) {
  let h = 0x811c9dc5 ^ salt;
  for (const c of typeof hash === "string" ? hash : hash.toString(16)) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

/** Share of the lap on which a sun at azimuth `az` (degrees) stands straight ahead of the driver. */
export function sunAheadShare(track, az, within = AHEAD) {
  const x = Math.cos(az * DEG), z = Math.sin(az * DEG), limit = Math.cos(within * DEG);
  let hits = 0;
  for (const [tx, , tz] of track.tangent) if ((tx * x + tz * z) / (Math.hypot(tx, tz) || 1) > limit) hits++;
  return hits / track.tangent.length;
}

/** Direction of the main straight: the one the start line lies on. */
function mainStraight(track) {
  const n = track.tangent.length, k = Math.max(1, Math.min(12, n >> 5));
  let x = 0, z = 0;
  for (let i = -k; i <= k; i++) { const t = track.tangent[(i + n) % n]; x += t[0]; z += t[2]; }
  return Math.atan2(z, x) / DEG;
}

/**
 * The mood of a circuit: { key, name, base, light, el, az }, ready for lighting.setMood().
 * trackHash is the hash of the circuit file (number, bigint or text), track what parseTrack returns.
 */
export function moodFor(trackHash, track) {
  const night = MOODS.length - 1;
  const pick = mix(trackHash, 23) < 1 / NIGHTS ? night : Math.floor(mix(trackHash, 131) * night);
  return dress(MOODS[pick], trackHash, track);
}

/** One mood by name on a circuit (for tests and pictures). */
export const moodByKey = (key, trackHash, track) => dress(MOODS.find((m) => m.key === key), trackHash, track);

function dress(mood, trackHash, track) {
  const [lo, hi] = mood.el, el = lo + (hi - lo) * mix(trackHash, 37), straight = mainStraight(track);
  const start = Math.floor(mix(trackHash, 41) * mood.from.length);
  let az = 0, least = Infinity;
  // A low sun must not blind the driver for long: take the first side that is clear enough, otherwise the clearest one
  for (let k = 0; k < mood.from.length + 36; k++) {
    const a = straight + (k < mood.from.length ? mood.from[(start + k) % mood.from.length] : (k - mood.from.length) * 10);
    const share = el < LOW_SUN ? sunAheadShare(track, a) : 0;
    if (share < least) { least = share; az = a; }
    if (share <= MAX_AHEAD * 0.9) break;
  }
  return { key: mood.key, name: mood.name, base: mood.base, light: mood.light, el, az: ((az % 360) + 360) % 360 };
}
