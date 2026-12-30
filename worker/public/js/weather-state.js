// The weather of a session as one state: where the sun and the moon stand, the clouds, the air, the rain, the wind and
// the lightning. Pure numbers and blending, without three.js and without a clock of its own: the same circuit, the
// same session and the same second give the same weather for every player and every replay. A situation is put
// together from parts (a sun, a sky, an air, a rain), never written as one preset. lookOf() turns a state into the
// numbers lighting.js draws with; rain, sound and the sky read the same state.
// Looks only: the road is as dry or as wet as the session was started. ground.water, ground.grip and ground.tyres are
// the places where the physics will be told later; nothing reads them yet.

const DEG = Math.PI / 180;
const clamp = (v, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
const lerp = (a, b, u) => a + (b - a) * u;
const smooth = (a, b, v) => { const u = clamp((v - a) / (b - a)); return u * u * (3 - 2 * u); };

/** The tuned lights of lighting.js. A look is one row of this shape; lookOf() makes more of them. */
export const PRESETS = {
  golden: {
    el: 14.5, az: 18, sunColor: 0xffc380, sunInt: 5.05,
    hemiSky: 0xbccce0, hemiGround: 0x4e453c, hemiInt: 0.72,
    skyTop: 0x174a80, skyHorizon: 0xffc27c, skyBottom: 0x46403e,
    glowC: 0xffca86, haze: .78, disc: 1.0,
    cloudCover: .43, cirrusCover: .67, cloudTint: 0xffcf9c, cloudShadow: 0x5d6470,
    stars: 0.0, wetness: 0.0, envInt: .96,
    fog: 0xdfb28a, fogNear: 145, fogFar: 1320,
    exposure: 1.05, bloomStrength: .34, bloomThreshold: 1.12,
    head: 0.0, dark: 0.0, glow: 0.68, pole: 0.0, atmoHaze: 0.36,
    gradeLift: [0, 0, 0], gradeGain: [1.055, 1.005, 0.945], gradeSat: 1.06,
  },
  midday: {
    el: 48, az: 61, sunColor: 0xfff4dc, sunInt: 4.55,
    hemiSky: 0xcfddf2, hemiGround: 0x5a5248, hemiInt: 1.05,
    skyTop: 0x074896, skyHorizon: 0xadd4ff, skyBottom: 0x3d3f44,
    glowC: 0xfff8ec, haze: 0.34, disc: 1.0,
    cloudCover: .41, cirrusCover: .45, cloudTint: 0xffffff, cloudShadow: 0x7b8ea8,
    stars: 0.0, wetness: 0.0, envInt: .88,
    fog: 0x9ebfd8, fogNear: 120, fogFar: 1180,
    exposure: .94, bloomStrength: .24, bloomThreshold: 1.22,
    head: 0.0, dark: 0.0, glow: 0.22, pole: 0.0, atmoHaze: 0.0,
    gradeLift: [0, 0, 0], gradeGain: [1.01, 1.005, 0.995], gradeSat: 1.10,
  },
  hazy: {
    el: 26.0, az: 34, sunColor: 0xffe4b8, sunInt: 4.10,
    hemiSky: 0xdcdfe8, hemiGround: 0x4e4942, hemiInt: 0.94,
    skyTop: 0x456b96, skyHorizon: 0xecdcc6, skyBottom: 0x5c574f,
    glowC: 0xffe2ad, haze: 1.48, disc: 0.86,
    cloudCover: 0.49, cirrusCover: 0.80, cloudTint: 0xfff1dd, cloudShadow: 0x868c9a,
    stars: 0.0, wetness: 0.0, envInt: 0.94,
    fog: 0xe2d4be, fogNear: 56, fogFar: 620,
    exposure: 1.03, bloomStrength: 0.44, bloomThreshold: 1.00,
    head: 0.0, dark: 0.0, glow: 0.45, pole: 0.0, atmoHaze: 1.0,
    gradeLift: [0.006, 0.004, 0.002], gradeGain: [1.045, 1.015, 0.955], gradeSat: 0.97,
  },
  overcast: { // a grey day is still a day: the whole sky is the lamp, nearly white and about ten times as bright as the road
    el: 50, az: 68, overhead: 80, sunColor: 0xe9ecef, sunInt: 2.3, soft: 1,
    hemiSky: 0xd3d8dc, hemiGround: 0x55524c, hemiInt: 1.55,
    skyTop: 0xaeb7c1, skyHorizon: 0xd9dde1, skyBottom: 0x3a3c3f, skyGain: 1.0,
    glowC: 0xc8d0da, haze: 0.14, disc: 0.0,
    cloudCover: 0.86, cirrusCover: 0.25, cloudTint: 0xe6eaee, cloudShadow: 0x8d98a4,
    stars: 0.0, wetness: 0.0, envInt: 0.46,
    fog: 0xd2d7db, fogNear: 88, fogFar: 1000,
    exposure: 1.08, bloomStrength: 0.22, bloomThreshold: 2.2,
    head: 0.0, dark: 0.10, glow: 0.52, pole: 0.0, atmoHaze: 0.06,
    gradeLift: [-0.006, -0.006, -0.005], gradeGain: [1.0, 1.0, 1.0], gradeSat: 1.28,
  },
  wet: { // the cloud is one bright white-grey lamp from edge to edge, and the distance goes under in it
    el: 52, az: 68, overhead: 80, sunColor: 0xe6e9ec, sunInt: 1.5, soft: 1,
    hemiSky: 0xcfd3d7, hemiGround: 0x44423e, hemiInt: 1.3,
    skyTop: 0xb2b8be, skyHorizon: 0xd0d4d8, skyBottom: 0x34373b, skyGain: 0.75,
    glowC: 0xc6cbd0, haze: 0.18, disc: 0.0,
    cloudCover: 0.98, cirrusCover: 0.08, cloudTint: 0xdadee2, cloudShadow: 0xa9aeb3,
    stars: 0.0, wetness: 1.0, envInt: 0.55,
    fog: 0xc8cbcd, fogNear: 42, fogFar: 900,
    exposure: 1.10, bloomStrength: 0.26, bloomThreshold: 2.0,
    head: 0.0, dark: 0.22, glow: 1.10, pole: 0.40, atmoHaze: 0.12,
    gradeLift: [-0.012, -0.010, -0.007], gradeGain: [0.99, 1.0, 1.01], gradeSat: 1.24,
    rain: 0.5,
  },
  night: {
    // A floodlit Grand Prix: crisp shadows carved by stadium floodlight pools, volumetric mist haze around the masts,
    // and crisp dual-filter bloom on emissives. The sky above the lamps is dark, not a black wall: their light hangs
    // in the air and under the clouds, and the land stands against the horizon.
    el: 47, az: 245, sunColor: 0x9eb8df, sunInt: 0.16,
    hemiSky: 0x1b2230, hemiGround: 0x07090d, hemiInt: 0.24,
    skyTop: 0x05070c, skyHorizon: 0x171b25, skyBottom: 0x080a0e,
    glowC: 0x4c6082, haze: 0.34, disc: 0.0,
    cloudCover: 0.16, cirrusCover: 0.18, cloudTint: 0x1a1f2a, cloudShadow: 0x06080d,
    stars: 1.0, wetness: 0.0, envInt: 0.44,
    fog: 0x10151d, fogNear: 46, fogFar: 520,
    exposure: 0.64, bloomStrength: 0.78, bloomThreshold: 0.86,
    head: 0.0, dark: 1.0, glow: 3.25, pole: 1.0, atmoHaze: 0.56,
    gradeLift: [-0.011, -0.007, -0.002], gradeGain: [1.045, 1.005, 0.965], gradeSat: 1.12,
  },
};

/** Where a circuit lies: latitude, and the day of the year its races are held on. */
export const PLACES = {
  moab: { name: "Desert", lat: 38.6, day: 110 },
  alpine: { name: "Alps", lat: 46.5, day: 200 },
  eifel: { name: "Eifel", lat: 50.3, day: 150 },
};

/** el: height of the sun in degrees that the part asks for; side: before (-1) or after noon. A night names its hour. */
export const SUNS = {
  "first-light": { name: "First light", el: -5, side: -1 },
  sunrise: { name: "Sunrise", el: 6, side: -1 },
  morning: { name: "Morning", el: 27, side: -1 },
  noon: { name: "Noon", el: 90, side: 1 },
  afternoon: { name: "Afternoon", el: 33, side: 1 },
  golden: { name: "Golden hour", el: 13.5, side: 1 },
  sunset: { name: "Sunset", el: 5.5, side: 1 },
  dusk: { name: "Dusk", el: -5, side: 1 },
  floodlit: { name: "Floodlit night", hour: 22.5, moon: 0.15 },
  moonlit: { name: "Moonlit night", hour: 23.5, moon: 1 },
};

/** cover: share of the sky under low cloud; high: thin ice cloud; tower, dark, breaks: 0..1 */
export const SKIES = {
  clear: { name: "clear", cover: 0.03, high: 0.1 },
  "high-cloud": { name: "thin high cloud", cover: 0.16, high: 0.96 },
  fair: { name: "fair weather clouds", cover: 0.38, high: 0.35 },
  broken: { name: "broken cloud", cover: 0.62, high: 0.3 },
  towering: { name: "towering clouds", cover: 0.5, high: 0.15, tower: 1 },
  grey: { name: "closed grey", cover: 0.88, high: 0.2 },
  storm: { name: "storm front", cover: 0.92, high: 0, dark: 1 },
  breaks: { name: "breaks with sunbeams", cover: 0.72, high: 0.25, breaks: 1 },
};

export const AIRS = {
  normal: { name: "" },
  clean: { name: "clean air", clean: 1 },
  haze: { name: "haze", haze: 1 },
  shimmer: { name: "heat", haze: 0.4, shimmer: 1 },
  dust: { name: "dust in the wind", dust: 1, wind: 12 },
  mist: { name: "morning mist", mist: 1 },
  fog: { name: "valley fog", fog: 1, mist: 1 },
  "sea-mist": { name: "sea mist", fog: 0.6, mist: 0.8, haze: 0.3 },
};

/** rate: 0 none .. 1 cloudburst. sun: a shower that the sun shines into. lightning: flashes a minute. */
export const RAINS = {
  none: { name: "", rate: 0 },
  drizzle: { name: "drizzle", rate: 0.14 },
  light: { name: "light rain", rate: 0.3 },
  steady: { name: "steady rain", rate: 0.5, wind: 5 },
  heavy: { name: "heavy rain", rate: 0.75, wind: 8 },
  cloudburst: { name: "cloudburst", rate: 1, wind: 11 },
  shower: { name: "passing shower", rate: 0.42, sun: 1, wind: 6 },
  thunder: { name: "thunderstorm", rate: 0.85, lightning: 5, wind: 12 },
};

/**
 * The situations a player can choose and the day can bring. wet: only on a wet road, otherwise only on a dry one.
 * only: the landscapes that know such weather; chance: how often the day brings it, against 1.
 */
export const SITUATIONS = [
  { key: "first-light", name: "First light", sun: "first-light", sky: "clear", chance: 0.4 },
  { key: "sunrise", name: "Sunrise", sun: "sunrise", sky: "high-cloud", chance: 0.7 },
  { key: "morning-mist", name: "Morning mist", sun: "morning", sky: "clear", air: "mist", only: ["alpine", "eifel"] },
  { key: "valley-fog", name: "Valley fog", sun: "morning", sky: "grey", air: "fog", only: ["alpine", "eifel"], chance: 0.5 },
  { key: "clear-morning", name: "Clear morning", sun: "morning", sky: "clear", air: "clean" },
  { key: "fair-morning", name: "Fair morning", sun: "morning", sky: "fair" },
  { key: "high-noon", name: "High noon", sun: "noon", sky: "clear" },
  { key: "summer-clouds", name: "Summer clouds", sun: "noon", sky: "fair" },
  { key: "desert-heat", name: "Desert heat", sun: "noon", sky: "clear", air: "shimmer", only: ["moab"] },
  { key: "grey-sky", name: "Grey sky", sun: "noon", sky: "grey" },
  { key: "broken-cloud", name: "Broken cloud", sun: "afternoon", sky: "broken" },
  { key: "towering-clouds", name: "Towering clouds", sun: "afternoon", sky: "towering" },
  { key: "high-cloud", name: "Thin high cloud", sun: "afternoon", sky: "high-cloud" },
  { key: "hazy-afternoon", name: "Hazy afternoon", sun: "afternoon", sky: "high-cloud", air: "haze" },
  { key: "dust-wind", name: "Dust in the wind", sun: "afternoon", sky: "clear", air: "dust", only: ["moab"], chance: 0.6 },
  { key: "sunbeams", name: "Breaks with sunbeams", sun: "afternoon", sky: "breaks" },
  { key: "storm-front", name: "Storm front", sun: "afternoon", sky: "storm", chance: 0.5 },
  { key: "golden-evening", name: "Golden evening", sun: "golden", sky: "fair" },
  { key: "golden-broken", name: "Evening under broken cloud", sun: "golden", sky: "broken" },
  { key: "sunset", name: "Sunset", sun: "sunset", sky: "high-cloud", chance: 0.7 },
  { key: "dusk", name: "Dusk", sun: "dusk", sky: "clear", chance: 0.5 },
  { key: "grey-dusk", name: "Grey dusk", sun: "dusk", sky: "grey", chance: 0.4 },
  { key: "floodlit-night", name: "Floodlit night", sun: "floodlit", sky: "clear", chance: 0.8 },
  { key: "moonlit-night", name: "Moonlit night", sun: "moonlit", sky: "broken", chance: 0.6 },
  { key: "cloudy-night", name: "Cloudy night", sun: "floodlit", sky: "grey", chance: 0.4 },

  { key: "drizzle", name: "Drizzle", wet: true, sun: "morning", sky: "grey", rain: "drizzle" },
  { key: "misty-rain", name: "Rain in the mist", wet: true, sun: "morning", sky: "grey", air: "mist", rain: "light", only: ["alpine", "eifel"] },
  { key: "light-rain", name: "Light rain", wet: true, sun: "noon", sky: "grey", rain: "light" },
  { key: "steady-rain", name: "Steady rain", wet: true, sun: "noon", sky: "grey", rain: "steady" },
  { key: "heavy-rain", name: "Heavy rain", wet: true, sun: "afternoon", sky: "storm", rain: "heavy" },
  { key: "cloudburst", name: "Cloudburst", wet: true, sun: "afternoon", sky: "storm", rain: "cloudburst", chance: 0.5 },
  { key: "thunderstorm", name: "Thunderstorm", wet: true, sun: "afternoon", sky: "storm", rain: "thunder", chance: 0.5 },
  { key: "passing-shower", name: "Passing shower", wet: true, sun: "afternoon", sky: "breaks", rain: "shower" },
  { key: "wet-low-sun", name: "After the rain, low sun", wet: true, sun: "golden", sky: "broken", air: "clean", chance: 0 }, // by choice only: who asks for a wet day expects rain
  { key: "rain-at-dusk", name: "Rain at dusk", wet: true, sun: "dusk", sky: "grey", rain: "steady", chance: 0.5 },
  { key: "night-rain", name: "Night rain", wet: true, sun: "floodlit", sky: "grey", rain: "steady", chance: 0.6 },
  { key: "night-cloudburst", name: "Cloudburst at night", wet: true, sun: "floodlit", sky: "storm", rain: "cloudburst", chance: 0.3 },
];

/** Hours of the day that pass in one second of a session whose time runs: an hour in ten minutes. */
export const DAY_PACE = 1 / 600;

/**
 * How a situation goes on while the session runs: [seconds in, seconds it takes, the parts that change]. A circuit
 * stretches or shortens these times a little. Rain comes and goes only where the road is wet, and never ends a wet
 * road: the ground stays what the session started with.
 */
export const STORIES = {
  "morning-mist": [[120, 260, { air: "normal" }]],
  "valley-fog": [[150, 300, { sky: "broken", air: "mist" }], [560, 260, { air: "normal" }]],
  "fair-morning": [[300, 300, { sky: "broken" }]],
  "summer-clouds": [[240, 320, { sky: "towering" }]],
  "grey-sky": [[50, 150, { sky: "breaks" }], [260, 180, { sky: "broken" }], [520, 220, { sky: "fair", air: "clean" }]],
  "broken-cloud": [[200, 260, { sky: "fair" }]],
  "towering-clouds": [[280, 300, { sky: "broken" }]],
  "dust-wind": [[240, 240, { air: "haze" }]],
  sunbeams: [[150, 220, { sky: "broken" }]],
  "storm-front": [[240, 260, { sky: "grey" }]],
  "golden-broken": [[200, 260, { sky: "fair" }]],
  "grey-dusk": [[180, 260, { sky: "broken" }]],
  "cloudy-night": [[280, 300, { sky: "broken" }]],
  drizzle: [[160, 200, { rain: "light" }], [520, 220, { rain: "drizzle" }]],
  "misty-rain": [[200, 240, { air: "normal", rain: "drizzle" }]],
  "light-rain": [[120, 200, { rain: "steady" }], [480, 220, { rain: "drizzle" }]],
  "steady-rain": [[180, 200, { rain: "light" }], [560, 220, { rain: "steady" }]],
  "heavy-rain": [[140, 140, { rain: "cloudburst" }], [400, 220, { sky: "grey", rain: "steady" }]],
  cloudburst: [[170, 170, { rain: "heavy" }], [480, 220, { sky: "grey", rain: "steady" }]],
  thunderstorm: [[300, 220, { rain: "heavy" }]],
  "passing-shower": [[30, 80, { sky: "storm", rain: "heavy" }], [190, 110, { sky: "breaks", rain: "shower" }], [360, 130, { sky: "broken", air: "clean", rain: "none" }]],
  "rain-at-dusk": [[200, 220, { rain: "light" }]],
  "night-rain": [[200, 220, { rain: "light" }], [560, 220, { rain: "steady" }]],
  "night-cloudburst": [[150, 170, { rain: "heavy" }]],
};

/** A number in 0..1 from a circuit's hash (number, bigint or text) and a salt, as track-moods.js draws its lots. */
export function lot(hash, salt) {
  let h = 0x811c9dc5 ^ salt;
  for (const c of typeof hash === "string" ? hash : hash.toString(16)) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

/** Height and compass bearing (0 north, 90 east) of the sun, in degrees, for an hour of the day at a latitude. */
export function sunPlace(hour, lat, day) {
  const decl = 23.44 * DEG * Math.sin(2 * Math.PI * (day - 81) / 365), H = (hour - 12) * 15 * DEG, p = lat * DEG;
  const up = Math.sin(p) * Math.sin(decl) + Math.cos(p) * Math.cos(decl) * Math.cos(H);
  const az = Math.atan2(-Math.cos(decl) * Math.sin(H), Math.sin(decl) * Math.cos(p) - Math.cos(decl) * Math.sin(p) * Math.cos(H));
  return { el: Math.asin(clamp(up, -1, 1)) / DEG, az: (az / DEG + 360) % 360 };
}

/** The hour at which the sun stands `el` degrees high, before (side -1) or after noon. Noon itself if it never climbs so high. */
export function hourOfSun(el, side, lat, day) {
  const decl = 23.44 * DEG * Math.sin(2 * Math.PI * (day - 81) / 365), p = lat * DEG;
  const c = (Math.sin(el * DEG) - Math.sin(p) * Math.sin(decl)) / (Math.cos(p) * Math.cos(decl));
  return 12 + side * Math.acos(clamp(c, -1, 1)) / DEG / 15;
}

/** A full moon stands where the sun stands half a day and half a year later. */
const moonPlace = (hour, lat, day) => sunPlace(hour + 12, lat, day + 182.5);

const PART = (table, key, what) => { const p = table[key ?? Object.keys(table)[0]]; if (!p) throw new Error(`No ${what} called ${key}`); return p; };

/**
 * The state for an hour of the day and the parts that make its weather.
 * parts: { sky, air, rain } by name, moon 0..1; place: a key of PLACES; seed: the circuit's hash, turns the wind.
 */
export function composeWeather(parts, place = "alpine", hour = 12, seed = 1) {
  const site = PLACES[place] ?? PLACES.alpine, day = parts.day ?? site.day;
  const sky = PART(SKIES, parts.sky, "sky"), air = PART(AIRS, parts.air, "air"), rain = PART(RAINS, parts.rain, "rain");
  const h = ((hour % 24) + 24) % 24;
  return {
    place: PLACES[place] ? place : "alpine", day, hour: h,
    sun: sunPlace(h, site.lat, day),
    moon: { ...moonPlace(h, site.lat, day), light: parts.moon ?? 0.15 },
    sky: { cover: sky.cover, high: sky.high, tower: sky.tower ?? 0, dark: sky.dark ?? 0, breaks: sky.breaks ?? 0 },
    air: { clean: air.clean ?? 0, haze: air.haze ?? 0, mist: air.mist ?? 0, fog: air.fog ?? 0, dust: air.dust ?? 0, shimmer: air.shimmer ?? 0 },
    rain: { rate: rain.rate, sun: rain.sun ?? 0 },
    wind: { from: 360 * lot(seed, 311), speed: Math.max(2 + 3 * lot(seed, 313), air.wind ?? 0, rain.wind ?? 0, 9 * (sky.dark ?? 0)) },
    lightning: { rate: rain.lightning ?? 0 },
    ground: { water: null, grip: null, tyres: null },
  };
}

const ANGLES = new Set(["az", "from"]);
/** Every number of a state on the way from a to b; bearings turn the short way. What is not a number comes from the nearer one. */
export function blendWeather(a, b, u) {
  if (u <= 0) return a;
  if (u >= 1) return b;
  const walk = (x, y, key) => {
    if (typeof x === "number" && typeof y === "number") {
      if (!ANGLES.has(key)) return lerp(x, y, u);
      return (x + (((y - x) % 360 + 540) % 360 - 180) * u + 360) % 360;
    }
    if (x && y && typeof x === "object") { const out = {}; for (const k in x) out[k] = walk(x[k], y[k], k); return out; }
    return u < 0.5 ? x : y;
  };
  return walk(a, b, "");
}

export const situation = (key) => SITUATIONS.find((s) => s.key === key) ?? null;
/** What a player may choose on this landscape and this road. */
export const situationsFor = (place, wet = false) => SITUATIONS.filter((s) => !!s.wet === !!wet && (!s.only || s.only.includes(place)));

/**
 * The plan of a session's weather: the situation it starts in, and how it goes on. Seconds are those of the session,
 * never of the wall clock.
 * pace: hours of the day that pass in one second of the session (0: the sun stands still).
 * fronts: [{ at, over, sky, air, rain }], changes of the weather that begin `at` seconds in and take `over` seconds.
 */
export function planWeather(key, place = "alpine", seed = 1, { pace = 0, fronts = [] } = {}) {
  const s = situation(key);
  if (!s) return null;
  const site = PLACES[place] ?? PLACES.alpine, sun = SUNS[s.sun], day = s.day ?? site.day;
  const hour = sun.hour ?? hourOfSun(sun.el, sun.side, site.lat, day);
  const parts = { sky: s.sky, air: s.air, rain: s.rain, moon: sun.moon, day };
  return { key: s.key, name: s.name, wet: !!s.wet, place: PLACES[place] ? place : "alpine", seed, hour, pace, parts, fronts: [...fronts].sort((a, b) => a.at - b.at) };
}

/**
 * The plan of a session in which time runs: the sun moves on from where the situation finds it and the weather goes
 * the way STORIES tells. The same circuit gets the same course, another circuit one a little faster or slower.
 */
export function runningWeather(key, place = "alpine", seed = 1) {
  const stretch = 0.8 + 0.4 * lot(seed, 601);
  return planWeather(key, place, seed, { pace: DAY_PACE, fronts: (STORIES[key] ?? []).map(([at, over, parts]) => ({ ...parts, at: at * stretch, over: over * stretch })) });
}

/** The weather of a plan `seconds` into the session. */
export function weatherAt(plan, seconds = 0) {
  const t = Number.isFinite(seconds) ? Math.max(0, seconds) : 0, hour = plan.hour + plan.pace * t;
  let parts = plan.parts, state = composeWeather(parts, plan.place, hour, plan.seed);
  for (const front of plan.fronts) {
    if (t <= front.at) break;
    parts = { ...parts, ...front, at: undefined, over: undefined };
    state = blendWeather(state, composeWeather(parts, plan.place, hour, plan.seed), smooth(front.at, front.at + Math.max(front.over ?? 60, 1e-3), t));
  }
  return state;
}

/**
 * The weather the day brings on a circuit: always the same for the same circuit and session.
 * session: whatever tells two sessions on one circuit apart (an event key, a date), or nothing.
 */
export function dayWeather(trackHash, place, wet = false, session = "") {
  const list = situationsFor(place, wet), seed = typeof trackHash === "string" ? trackHash : trackHash.toString(16);
  let sum = 0;
  for (const s of list) sum += s.chance ?? 1;
  let at = lot(seed + "/" + session, 419) * sum;
  for (const s of list) if ((at -= s.chance ?? 1) < 0) return planWeather(s.key, place, seed);
  return planWeather(list[list.length - 1].key, place, seed);
}

/**
 * How bright the sky is lit by lightning at a second of the session, 0..1, and the thunder that belongs to it.
 * rate: flashes a minute. Gives { flash, thunderAt, distance }: thunderAt is the second the last flash is heard.
 */
export function lightningAt(rate, seconds, seed = 1, out = {}) {
  out.flash = 0; out.thunderAt = -1; out.distance = 0;
  if (!(rate > 0) || !Number.isFinite(seconds)) return out;
  // A storm has a moment for a bolt every ten seconds, and the rate says how many of them strike: a storm that grows
  // or fades gains or loses bolts, and those that stay keep their second
  const every = 10, slot = Math.floor(seconds / every);
  for (const k of [slot, slot - 1]) { // the thunder of the flash before may still be on its way
    if (k < 0 || lot(seed, 1002 + k * 3) >= rate * every / 60) continue;
    const at = (k + 0.15 + 0.7 * lot(seed, 1000 + k * 3)) * every, age = seconds - at;
    if (age < 0) continue;
    const distance = 600 + 3400 * lot(seed, 1001 + k * 3), near = 1 - distance / 6000;
    // Two or three strokes down one channel
    if (age < 0.6) out.flash = Math.max(out.flash, near * Math.max(1 - age / 0.12, age > 0.16 ? 0.7 * (1 - (age - 0.16) / 0.14) : 0, age > 0.36 ? 0.45 * (1 - (age - 0.36) / 0.24) : 0, 0));
    if (out.thunderAt < 0) { out.thunderAt = at + distance / 343; out.distance = distance; }
  }
  return out;
}

// ---- From a state to the numbers lighting.js draws with

const COLOURS = ["sunColor", "hemiSky", "hemiGround", "skyTop", "skyHorizon", "skyBottom", "glowC", "cloudTint", "cloudShadow", "fog"];
const OPTIONAL = ["overhead", "soft", "skyGain", "mist", "damp", "rain"];
const rgb = (hex) => [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255];
const hex = (c) => (Math.round(clamp(c[0], 0, 255)) << 16) | (Math.round(clamp(c[1], 0, 255)) << 8) | Math.round(clamp(c[2], 0, 255));
/** A row of PRESETS with its colours as three numbers each, ready to be mixed. */
function open(row) {
  const out = { ...row, gradeLift: [...row.gradeLift], gradeGain: [...row.gradeGain] };
  for (const k of COLOURS) out[k] = rgb(row[k]);
  for (const k of OPTIONAL) out[k] ??= 0;
  return out;
}
function mix(a, b, u, only = null) {
  const out = { ...a };
  if (u <= 0) return out;
  for (const k of only ?? Object.keys(a)) {
    const x = a[k], y = b[k];
    out[k] = typeof x === "number" ? lerp(x, y, u) : x.map((v, i) => lerp(v, y[i], u));
  }
  return out;
}
const toward = (c, to, u) => c.map((v, i) => lerp(v, to[i], u));
const times = (c, k) => c.map((v) => v * k);

const P = Object.fromEntries(Object.entries(PRESETS).map(([k, v]) => [k, open(v)]));
const NIGHT = P.night;
// A full moon: the sky keeps a deep blue, clouds are lit from above, the hills stand against the horizon
const MOON = open({ ...PRESETS.night, sunColor: 0xa9c0e6, sunInt: 0.5, hemiSky: 0x2c3b58, hemiInt: 0.36, skyTop: 0x0a1426, skyHorizon: 0x25324d, skyBottom: 0x0b0f17,
  glowC: 0x7088b0, cloudTint: 0x5b6984, cloudShadow: 0x111722, fog: 0x1a2334, fogFar: 760, exposure: 0.68, pole: 0.85, atmoHaze: 0.4 });
// The sun is under the horizon and its side of the sky still glows
const DUSK = open({ ...PRESETS.night, sunColor: 0x93a6cf, sunInt: 0.3, hemiSky: 0x55648a, hemiGround: 0x15161b, hemiInt: 0.62,
  skyTop: 0x14284f, skyHorizon: 0xb9806a, skyBottom: 0x1c1d24, glowC: 0xff9a5c, haze: 1.25, cloudTint: 0x8a6f78, cloudShadow: 0x2a2f45,
  stars: 0.35, envInt: 0.6, fog: 0x4f4c60, fogNear: 80, fogFar: 900, exposure: 0.86, bloomStrength: 0.6, bloomThreshold: 0.95,
  dark: 0.72, glow: 2.5, pole: 0.85, atmoHaze: 0.5, gradeLift: [-0.006, -0.005, 0], gradeGain: [1.03, 1.0, 1.0], gradeSat: 1.1 });
// The sun stands on the horizon
const LOW = open({ ...PRESETS.golden, sunColor: 0xffa05c, sunInt: 3.6, hemiSky: 0xa5b0cc, hemiInt: 0.6, skyTop: 0x1d4378, skyHorizon: 0xffab6e, skyBottom: 0x3f3a3c,
  glowC: 0xffab66, haze: 1.05, cloudTint: 0xffb98c, cloudShadow: 0x5b5c72, fog: 0xd9a07e, fogFar: 1200, exposure: 1.12,
  dark: 0.12, glow: 0.95, pole: 0.15, atmoHaze: 0.5, gradeGain: [1.06, 1.0, 0.93] });
const MORNING = open({ ...PRESETS.midday, sunColor: 0xffecd0, sunInt: 5.0, skyTop: 0x0d529c, skyHorizon: 0xc6dcec, fog: 0xb9cfdd, exposure: 1.03, atmoHaze: 0.16, haze: 0.42 });
// Clear sky and clean air by the height of the sun in degrees
const BY_SUN = [[-14, NIGHT], [-5, DUSK], [5, LOW], [14.5, P.golden], [27, MORNING], [50, P.midday]];
// A closed deck after dark: lit from below where the circuit is, no stars
const NIGHT_CLOSED = open({ ...PRESETS.night, skyTop: 0x0b0d13, skyHorizon: 0x1d212a, cloudTint: 0x252a34, cloudShadow: 0x0c0e14, fog: 0x13171e, fogFar: 520, hemiInt: 0.27, sunInt: 0.05 });
const NIGHT_RAIN = open({ ...PRESETS.night, skyTop: 0x0b0d13, skyHorizon: 0x1b1f28, cloudTint: 0x222730, cloudShadow: 0x0a0c11, fog: 0x151a22, fogNear: 34, fogFar: 430,
  hemiInt: 0.27, sunInt: 0.05, wetness: 1, glow: 3.4, atmoHaze: 0.7, rain: 0.5 });
const SKY_COLOURS = ["skyTop", "skyHorizon", "cloudTint", "cloudShadow", "fog", "glowC", "hemiSky"];
const AIR_FIELDS = ["fog", "fogNear", "fogFar", "haze", "disc", "atmoHaze", "glowC", "skyHorizon", "skyTop", "bloomStrength", "bloomThreshold", "gradeSat", "sunInt", "sunColor", "exposure"];
const SUN_MIN = 6, MOON_MIN = 14, MOON_FROM = [-6, -12]; // degrees: the lowest light that still draws shadows; between the two heights of MOON_FROM the moon takes over from the sun
/** A direction from its height and bearing, as a vector whose second number points up. */
const aim = (el, az) => [Math.cos(az * DEG) * Math.cos(el * DEG), Math.sin(el * DEG), Math.sin(az * DEG) * Math.cos(el * DEG)];

/**
 * The look of a state: a row like those of PRESETS, plus rain (0..1), rainSun, windX and windZ (m/s over the ground,
 * x east), lightning (flashes a minute), tower and shimmer.
 * wet: whether the session's road is wet. Rain falls only on a wet road, and a wet road stays wet when it stops.
 * north: degrees the circuit is turned on the map, see circuitNorth().
 */
export function lookOf(state, { wet = false, north = 0 } = {}) {
  const { sun, moon, sky, air } = state, el = sun.el;
  let k = 0;
  while (k < BY_SUN.length - 2 && el > BY_SUN[k + 1][0]) k++;
  let L = mix(BY_SUN[k][1], BY_SUN[k + 1][1], smooth(BY_SUN[k][0], BY_SUN[k + 1][0], el));
  const day = smooth(-7, 9, el), night = 1 - smooth(-12, -3, el), light = 0.1 + 0.9 * day; // how bright things lit by the day are
  L = mix(L, MOON, night * moon.light * smooth(0, 12, moon.el));
  // A morning is not an evening turned round: the night has cleared and cooled the air, the glow is pink, not amber
  const early = state.hour < 12 ? smooth(-12, -4, el) * (1 - smooth(8, 30, el)) : 0;
  if (early > 0) {
    L.glowC = toward(L.glowC, [255, 196, 184], 0.55 * early);
    L.skyHorizon = toward(L.skyHorizon, [236, 178, 172], 0.4 * early);
    L.sunColor = toward(L.sunColor, [255, 214, 190], 0.4 * early);
    L.fog = toward(L.fog, times([196, 204, 222], 0.25 + 0.75 * day), 0.45 * early);
    L.haze *= 1 - 0.35 * early;
    L.atmoHaze *= 1 - 0.5 * early;
    L.fogFar *= 1 + 0.12 * early;
    L.gradeGain = toward(L.gradeGain, [1.0, 1.0, 1.02], early);
  }

  // ---- The sky. Under a closed deck the whole sky is the lamp, and rain closes it unless the sun shines into the shower
  const rate = wet ? state.rain.rate : 0, shower = state.rain.sun;
  const raining = smooth(0, 0.22, rate) * (1 - 0.65 * shower);
  const closed = smooth(0.55, 0.88, sky.cover) * (1 - 0.5 * sky.breaks);
  L = mix(L, mix(NIGHT_CLOSED, P.overcast, day), closed);
  L = mix(L, mix(NIGHT_RAIN, P.wet, day), raining);
  L.cloudCover = Math.max(sky.cover, 0.9 * raining);
  L.cirrusCover = sky.high * (1 - 0.7 * Math.max(closed, raining));
  // Thin ice cloud takes the edge off the sun and the depth out of the blue
  const veil = sky.high * sky.high * (1 - closed) * day;
  L.sunInt *= 1 - 0.22 * veil;
  L.disc *= 1 - 0.14 * veil;
  L.soft = Math.max(L.soft, 0.35 * veil);
  L.hemiInt *= 1 + 0.1 * veil;
  L.skyTop = toward(L.skyTop, toward(L.skyHorizon, [236, 240, 244], 0.4 * day), 0.42 * veil);
  L.haze += 0.25 * veil;
  // Rain by its strength: the harder it falls, the nearer the distance ends, the darker the deck and its folds
  if (raining > 0) {
    const r = rate, w = smooth(0, 0.08, r), by = (k) => lerp(1, k, w); // the first drops change nothing yet
    L.fogFar = Math.max(300 * w, L.fogFar * by(lerp(1.28, 0.36, r)));
    L.fogNear *= by(lerp(1.5, 0.5, r));
    L.skyGain *= by(lerp(1.3, 0.3, r));
    L.sunInt *= by(lerp(1.3, 0.55, r));
    L.hemiInt *= by(lerp(1.12, 0.72, r));
    L.cloudShadow = times(L.cloudShadow, by(lerp(0.86, 0.5, r)));
    L.cloudCover = Math.min(L.cloudCover, lerp(1, lerp(0.9, 0.95, r), w)); // a deck with folds in it, not one even sheet
    L.dark = Math.max(L.dark, w * lerp(0.1, 0.5, r));
    L.pole = Math.max(L.pole, 0.85 * smooth(0.45, 0.9, r));
    L.glow = Math.max(L.glow, w * lerp(0.8, 1.7, r));
    L.exposure -= 0.1 * Math.max(0, r - 0.5) * day;
  }
  if (sky.dark > 0) {
    const d = sky.dark, dim = 1 - 0.4 * d * day;
    L.skyGain *= 1 - 0.7 * d;
    for (const c of ["skyTop", "skyHorizon", "fog", "hemiSky"]) L[c] = times(L[c], dim);
    L.cloudTint = times(L.cloudTint, 1 - 0.28 * d * day);
    L.cloudShadow = times(L.cloudShadow, 1 - 0.5 * d);
    L.hemiInt *= 1 - 0.2 * d * day;
    L.sunInt *= 1 - 0.3 * d;
    L.gradeSat *= 1 - 0.1 * d;
    L.exposure += 0.07 * d * day;
    L.dark = Math.max(L.dark, 0.35 * d);
    L.glow = Math.max(L.glow, 1.2 * d);
  }
  if (sky.breaks > 0) { // the sun comes through holes in a dark deck
    L.haze += 0.55 * sky.breaks * day;
    L.atmoHaze = Math.max(L.atmoHaze, 0.4 * sky.breaks * day);
    L.cloudShadow = times(L.cloudShadow, 1 - 0.3 * sky.breaks);
  }
  if (sky.tower > 0) L.cloudShadow = times(L.cloudShadow, 1 - 0.2 * sky.tower);

  // ---- The air
  if (air.haze > 0) L = mix(L, { ...P.hazy, ...scaled(P.hazy, light, L) }, 0.85 * air.haze * (1 - raining), AIR_FIELDS);
  if (air.clean > 0) {
    L.fogFar = Math.min(1450, L.fogFar * (1 + 0.18 * air.clean));
    L.haze *= 1 - 0.3 * air.clean;
    L.atmoHaze *= 1 - 0.5 * air.clean;
    L.gradeSat *= 1 + 0.04 * air.clean;
  }
  if (air.dust > 0) {
    const d = air.dust, tan = times([216, 186, 144], light);
    L.fog = toward(L.fog, tan, 0.8 * d);
    L.fogFar = lerp(L.fogFar, Math.min(L.fogFar, 430), d);
    L.fogNear = lerp(L.fogNear, 50, d);
    L.skyHorizon = toward(L.skyHorizon, times([226, 202, 164], light), 0.75 * d);
    L.skyTop = toward(L.skyTop, times([140, 152, 162], light), 0.42 * d);
    L.sunColor = toward(L.sunColor, [255, 214, 160], 0.5 * d);
    L.sunInt *= 1 - 0.28 * d;
    L.disc *= 1 - 0.3 * d;
    L.hemiSky = toward(L.hemiSky, times([232, 214, 186], light), 0.6 * d);
    L.atmoHaze = Math.max(L.atmoHaze, 0.85 * d);
    L.haze = Math.max(L.haze, 1.1 * d);
    L.gradeGain = toward(L.gradeGain, [1.045, 1.01, 0.95], d);
  }
  if (air.mist > 0) {
    const m = air.mist;
    L.mist = Math.max(L.mist, m);
    L.fog = toward(L.fog, times([220, 222, 221], light), 0.6 * m);
    L.fogFar = lerp(L.fogFar, Math.min(L.fogFar, 560), m);
    L.fogNear = lerp(L.fogNear, Math.min(L.fogNear, 46), m);
    L.haze = Math.max(L.haze, 1.2 * m * day);
    L.atmoHaze = Math.max(L.atmoHaze, 0.5 * m);
  }
  if (air.fog > 0) { // the circuit lies in the cloud: no sky, no sun, the next corner out of grey
    const f = air.fog, grey = times([212, 215, 216], light);
    L.fog = toward(L.fog, grey, 0.85 * f);
    L.fogFar = lerp(L.fogFar, 285, f);
    L.fogNear = lerp(L.fogNear, 16, f);
    for (const c of ["skyTop", "skyHorizon", "cloudTint", "cloudShadow"]) L[c] = toward(L[c], grey, 0.72 * f);
    L.disc *= 1 - 0.85 * f;
    L.sunInt *= 1 - 0.5 * f;
    L.soft = Math.max(L.soft, f);
    L.atmoHaze = Math.max(L.atmoHaze, 0.9 * f);
    L.gradeSat *= 1 - 0.1 * f;
    L.bloomThreshold = Math.max(L.bloomThreshold, 1.6 * f);
    L.pole = Math.max(L.pole, 0.5 * f);
    L.glow = Math.max(L.glow, 1.1 * f);
  }

  // ---- Where the light comes from: the sun while it is up and a while after, then the moon
  // After dark the same lamp is the key of the floodlights, so it can never go out: in the dusk it climbs from the
  // side of the sun over the top to the side of the moon, and every shadow follows it slowly
  const over = smooth(MOON_FROM[0], MOON_FROM[1], el), lamp = aim(Math.max(sun.el, SUN_MIN), sun.az);
  if (over > 0) {
    const to = aim(Math.max(moon.el, MOON_MIN), moon.az), angle = Math.acos(clamp(lamp[0] * to[0] + lamp[1] * to[1] + lamp[2] * to[2], -1, 1));
    if (angle > 1e-4) {
      const a = Math.sin((1 - over) * angle) / Math.sin(angle), b = Math.sin(over * angle) / Math.sin(angle);
      for (let i = 0; i < 3; i++) lamp[i] = lamp[i] * a + to[i] * b;
    }
  }
  L.el = Math.asin(clamp(lamp[1], -1, 1)) / DEG;
  L.az = (((north + Math.atan2(lamp[2], lamp[0]) / DEG) % 360) + 360) % 360;
  L.wetness = wet ? 1 : 0;
  L.damp = 0;
  const out = { ...L, rain: rate, rainSun: rate > 0 ? shower : 0, lightning: rate > 0 ? state.lightning.rate : 0, tower: sky.tower, shimmer: air.shimmer * day };
  for (const c of COLOURS) out[c] = hex(L[c]);
  const blows = (north + state.wind.from + 180) * DEG; // the wind is named after where it comes from
  out.windX = Math.cos(blows) * state.wind.speed;
  out.windZ = Math.sin(blows) * state.wind.speed;
  return out;
}

/** The colours of a tuned row as bright as the light of the moment allows, its numbers as they are. */
function scaled(row, light, now) {
  const out = {};
  for (const c of ["fog", "glowC", "skyHorizon", "skyTop", "sunColor"]) out[c] = times(row[c], light);
  out.sunInt = Math.min(row.sunInt, now.sunInt);
  out.exposure = now.exposure;
  return out;
}

/**
 * Degrees a circuit is turned on the map: the bearing 0 of sunPlace() lies at this angle of the world. Always the
 * same for a circuit, and chosen so that the driver looks into the rising or the setting sun as little as possible.
 * aheadShare(az): share of the lap on which a sun at that world angle stands ahead (sunAheadShare of track-moods.js).
 */
export function circuitNorth(trackHash, aheadShare) {
  const first = Math.floor(lot(trackHash, 523) * 12);
  let best = 0, least = Infinity;
  for (let k = 0; k < 12; k++) {
    const north = ((first + k) % 12) * 30, share = Math.max(aheadShare(north + 90), aheadShare(north + 270));
    if (share < least - 1e-9) { least = share; best = north; }
  }
  return best;
}
