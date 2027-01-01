// The display on the player's steering wheel: 512 x 256 points, some 155 x 78 on a screen of 1080 lines. Everything
// a driver has to read is therefore at least 38 points high; what does not fit in that size is not shown.
// Six pages, as on a real wheel: drive, tyres, energy, brakes, race, damage. The gear stays in the middle of each.
// A page shows only values the simulation has; a value that is missing shows as a dash.
// Anything the driver changes flashes over the page for a second, with the gear still beside it.
import * as THREE from "../vendor/three.module.js";
import { repainted } from "./texture-pack.js";

export const DISPLAY_PAGES = Object.freeze(["DRIVE", "TYRES", "ENERGY", "BRAKES", "RACE", "DAMAGE"]);
const W = 512, H = 256;
const FLASH_SEC = 1, PAGE_FLASH_SEC = .8;
const FONT = "'Titillium Web', 'Segoe UI', Arial, sans-serif";
// Whole fields change colour, as on a real wheel: a driver reads the colour before the number.
const HOT = "#d92a1c", WARM = "#d98a0c", FIT = "#0b7a44", COOL = "#1560c4";
const FIELD = "#16202b", MUTED = "#8ea3b5", WHITE = "#ffffff", BLACK = "#000000", EMPTY = "#5d7488";
/** Colours of a flash: [ground, ink]. */
const TONES = Object.freeze({
  on: ["#0fae5a", BLACK], off: ["#34414f", WHITE], info: ["#1560c4", WHITE], power: ["#8a34e0", WHITE], warn: ["#ffb624", BLACK],
  soft: ["#dc2420", WHITE], medium: ["#f2c21a", BLACK], hard: ["#e6ecf4", BLACK], inter: ["#1ec45a", BLACK], wet: ["#1d82e8", WHITE],
});
const TYRE_NAMES = Object.freeze({ soft: "SOFT", medium: "MEDIUM", hard: "HARD", inter: "INTER", wet: "WET" });
const TILES = Object.freeze([[342, 94], [426, 94], [342, 135], [426, 135]]); // front left, front right, rear left, rear right
const TILE_W = 80, TILE_H = 37;
// The two outer columns and the gear between them, on every page but the first
const LEFT = 4, RIGHT = 328, SIDE_W = 180, MID = 190, MID_W = 132;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const known = v => typeof v === "number" && Number.isFinite(v);
const heat = c => c > 115 ? HOT : c >= 100 ? WARM : c >= 60 ? FIT : COOL;
const discHeat = c => c < 0 ? FIELD : c >= 900 ? HOT : c >= 700 ? WARM : c >= 260 ? FIT : COOL;
const harm = v => v >= .98 ? "#36404d" : v >= .48 ? "#ff2e20" : v >= .14 ? "#ffb624" : "#1ee886"; // gone, critical, damaged, whole

const lapText = (ms, cut = 2) => {
  if (!known(ms) || ms < 0) return "-:--.--";
  const cs = Math.floor(ms / 10), sec = Math.floor(cs / 100) % 60, part = cs % 100;
  return `${Math.floor(cs / 6000)}:${sec < 10 ? "0" : ""}${sec}.${cut === 1 ? Math.floor(part / 10) : (part < 10 ? "0" : "") + part}`;
};
const gapText = (g, sign, unit = "s") => {
  if (typeof g === "string" && g.length) return g;
  if (!known(g)) return "--.--";
  const v = Math.abs(g);
  return unit === "m" ? `${sign}${Math.round(v)}m` : `${sign}${v >= 99.9 ? "99.9" : v.toFixed(2)}${unit}`;
};
/** Damage of a part, 0 to 1.5; a part that is gone counts as 1.2. */
const zone = (zones, name) => {
  const v = zones?.[name];
  return v === true || v === "detached" ? 1.2 : known(v) ? clamp(v, 0, 1.5) : 0;
};
const ZONES = ["front_wing_L", "front_wing_R", "nose_cone", "sidepod_L", "sidepod_R", "rear_wing", "engine_cover", "diffuser", "floor", "wheel_FL", "wheel_FR", "wheel_RL", "wheel_RR"];
// The car from above, nose up: [part, x, y, w, h] around its middle line
const PLAN = Object.freeze([
  ["front_wing_L", -56, 2, 44, 16], ["front_wing_R", 12, 2, 44, 16], ["nose_cone", -12, 0, 24, 34], ["wheel_FL", -64, 28, 18, 30], ["wheel_FR", 46, 28, 18, 30],
  ["floor", -18, 34, 36, 46], ["sidepod_L", -46, 58, 26, 54], ["sidepod_R", 20, 58, 26, 54], ["engine_cover", -18, 80, 36, 54],
  ["wheel_RL", -66, 116, 22, 34], ["wheel_RR", 44, 116, 22, 34], ["diffuser", -26, 136, 52, 16], ["rear_wing", -54, 154, 108, 16],
]);

const onOff = v => [v ? "ON" : "OFF", v ? "on" : "off"], signed = v => [v > 0 ? `+${v}` : String(v), "warn"];
/** Settings of car, driving help, screen and seat that are confirmed when they change: name on the display, [value, colour]. */
const SETTINGS = Object.freeze({
  aero: ["AERO", signed], ratio: ["RATIO", signed], tc: ["TRACTION", onOff], abs: ["ABS", onOff], mirror: ["MIRROR", onOff],
  gears: ["GEARS", v => [v ? "AUTO" : "OWN", "info"]], screen: ["SCREEN", v => [["FULL", "WHEEL", "TV"][v] ?? "", "info"]],
  seatMm: ["SEAT", v => [`${v > 0 ? "+" : ""}${v}`, "info"]], stop: ["BOX", v => v ? [TYRE_NAMES[v], v] : ["NO", "off"]],
  penalty: ["PENALTY", v => v ? [v, "warn"] : ["DONE", "on"]],
});

/** `canvas`: a picture to draw on, { cv, ctx }, or null where the page has none. */
export function createCockpitDisplay(canvas) {
  if (!canvas) return null;
  const { cv, ctx } = canvas;
  const tex = new THREE.CanvasTexture(repainted(cv));
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;

  let lastDraw = -10, lastSample = -10, lastUrgent = -1, lastKey = "";
  // Four corners as the driver sees them: front left, front right, rear left, rear right
  const temps = new Int16Array(4), core = new Int16Array(4), grip = new Int16Array(4), wear = new Int16Array(4), flat = new Int16Array(4), discs = new Int16Array(4);
  const flash = { label: "", value: "", tone: TONES.info, until: -1, count: 0 };
  const before = { sample: null, page: 0, limiter: false, wing: false, boost: false, bias: 0, compound: "", boostOff: -10, settings: {} };

  /** A change the driver made: `label` small, `value` large, over whatever page is on. */
  function show(label, value, tone = "info", timeSec = lastSample, seconds = FLASH_SEC) {
    flash.label = String(label); flash.value = String(value); flash.tone = TONES[tone] ?? TONES.info;
    flash.until = timeSec + seconds; flash.count++;
  }

  /** What the car itself reports as changed. A jump in time (a restart, a search in a recording) is no change. */
  function watch(page, limiter, wing, boost, bias, compound, settings, timeSec) {
    const b = before, steady = b.sample !== null && timeSec >= b.sample && timeSec - b.sample < .5;
    if (steady) {
      if (page !== b.page) show(`PAGE ${page + 1}/${DISPLAY_PAGES.length}`, DISPLAY_PAGES[page], "info", timeSec, PAGE_FLASH_SEC);
      if (Math.abs(bias - b.bias) > .01) show("BALANCE", bias.toFixed(1), "warn", timeSec);
      if (compound && b.compound && compound !== b.compound) show("TYRES", TYRE_NAMES[compound] ?? compound.toUpperCase(), compound, timeSec);
      if (limiter !== b.limiter) show("PIT LIMIT", limiter ? "ON" : "OFF", limiter ? "warn" : "off", timeSec);
      if (wing && !b.wing) show("WINGS", "OPEN", "on", timeSec);
      // The motor lets go for a moment at every gear change: that is the same push
      if (boost && !b.boost && timeSec - b.boostOff > .6) show("BOOST", "ON", "power", timeSec);
    }
    if (settings) for (const name in SETTINGS) {
      const now = settings[name];
      if (now === b.settings[name]) continue;
      if (steady && b.settings[name] !== undefined) { const [label, tell] = SETTINGS[name], [value, tone] = tell(now); show(label, value, tone, timeSec); }
      b.settings[name] = now;
    }
    if (!boost && b.boost) b.boostOff = timeSec;
    b.sample = timeSec; b.page = page; b.limiter = limiter; b.wing = wing; b.boost = boost; b.bias = bias; b.compound = compound;
  }

  const box = (colour, x, y, w, h) => { ctx.fillStyle = colour; ctx.fillRect(x, y, w, h); };
  const say = (text, x, y, size, ink, room, align = "center") => {
    ctx.textAlign = align; ctx.fillStyle = ink; ctx.font = `700 ${size}px ${FONT}`; ctx.fillText(text, x, y, room);
  };
  const field = (colour, x, y, w, h, text, size, ink = WHITE) => { box(colour, x, y, w, h); say(text, x + w / 2, y + h / 2 + size * .05, size, ink, w - 10); };

  const draw = (rpm, speedMs, gear, brake, throttle, wetness, timeSec, unit = "km/h", lock = false, preLock = false, wet = false, extra = null, minInterval = .016) => {
    const limiter = Boolean(extra?.pitLimiter), wing = Boolean(extra?.drs), launch = Boolean(extra?.launchMode), launchOk = Boolean(launch && extra?.launchOk);
    // At the start the wheel shows its first page, with the revs for the launch
    const chosen = DISPLAY_PAGES[extra?.mfdPage] ? extra.mfdPage : 0, page = launch ? 0 : chosen;
    const rawBias = known(extra?.brakeBias) ? extra.brakeBias : 57.5;
    const bias = Math.round(clamp(rawBias <= 1.5 ? rawBias * 100 : rawBias, 40, 75) * 2) * .5;
    const compound = extra?.compound ? String(extra.compound).toLowerCase() : "";
    const mode = extra?.ersMode || (extra?.otsActive ? "OTS" : "BAL");
    watch(chosen, limiter, wing, mode === "OTS", bias, compound, extra?.settings, timeSec);
    const flashing = timeSec < flash.until && flash.until - timeSec <= FLASH_SEC;

    const advancing = timeSec > lastSample;
    lastSample = timeSec;
    const urgent = (gear === "N" ? 15 : ((Number(gear) || 0) + 2) & 15) | lock << 4 | preLock << 5 | page << 6 | limiter << 9 | wing << 10
      | Boolean(extra?.yellow) << 11 | Boolean(extra?.absActive) << 12 | Boolean(extra?.fullLock) << 13 | flashing << 14 | (flash.count & 255) << 15;
    if (advancing && urgent === lastUrgent && timeSec - lastDraw < minInterval) return;
    lastUrgent = urgent;

    const speed = Math.round(Math.max(0, speedMs) * (unit === "mph" ? 2.236936 : 3.6));
    const gearText = gear === 0 ? "R" : gear === "N" ? "N" : String(gear ?? 1);
    const cue = known(extra?.shiftCueRpm) && extra.shiftCueRpm >= 3000 ? extra.shiftCueRpm : 7200;
    const wave = limiter && (Math.floor(timeSec * 8) & 1) === 1, shift = !limiter && rpm >= cue && Math.sin(timeSec * 38) > 0;
    // The gear's own field is the alarm of every page
    const alarm = limiter ? (wave ? "#ffb624" : "#8a5c00") : shift ? "#19e8ff" : page && extra?.fullLock ? HOT : page && extra?.yellow ? "#ffe100" : null;

    // Simulation order is front right, front left, rear right, rear left. The discs come front left first.
    const discList = extra?.brakeTempCorners ?? (extra?.brakeTempC?.length >= 4 ? extra.brakeTempC : null);
    let hottest = 0;
    for (let i = 0; i < 4; i++) {
      const from = i ^ 1, share = v => known(v) && v >= 0 && v <= 1;
      temps[i] = Math.round(known(extra?.tireTemps?.[from]) ? extra.tireTemps[from] : 22);
      core[i] = Math.round(known(extra?.tireCoreC?.[from]) ? extra.tireCoreC[from] : -99);
      // sim_tire_grip is what the temperature leaves of the grip, no more; steps of five are enough to read
      grip[i] = share(extra?.tireGrip?.[from]) ? Math.round(extra.tireGrip[from] * 20) * 5 : -1;
      wear[i] = share(extra?.tireWear?.[from]) ? Math.round(extra.tireWear[from] * 100) : -1;
      flat[i] = share(extra?.flatSpots?.[from]) ? Math.round(extra.flatSpots[from] * 100) : 0;
      const v = discList ? discList[i] : extra?.brakeTempC;
      discs[i] = known(v) && v >= 0 && v <= 1150 ? Math.round(v) : -1;
      if (discs[i] >= 0) hottest = Math.max(hottest, discList ? Math.round(v / 10) * 10 : discs[i]);
    }
    const soc = known(extra?.ersSoc) ? clamp(extra.ersSoc, 0, 1) : null, charge = soc === null ? null : Math.round(soc * 50) * 2;
    const flow = known(extra?.ersFlow) ? Math.sign(extra.ersFlow) * Math.round(Math.min(1, Math.abs(extra.ersFlow)) * 35) * 10 : null; // kW: the motor has 350 both ways
    const gained = known(extra?.harvestedJ) ? (extra.harvestedJ / 1e6).toFixed(2) : null;
    const delta = known(extra?.delta) ? Math.round(extra.delta * 100) / 100 : null, lapMs = known(extra?.lapTimeMs) ? extra.lapTimeMs : null;
    const pos = extra?.racePos ?? null, ahead = extra?.raceGapAhead ?? null, behind = extra?.raceGapBehind ?? null, racing = pos !== null || ahead !== null || behind !== null;
    const isWet = Boolean(wet || wetness > .35), tow = Boolean(extra?.otsActive || (known(extra?.draftLevel) && extra.draftLevel > .16));
    const zones = extra?.damageZones ?? null;
    let engine = null;
    if (page === 5 && known(zones?.engine) && zones.engine >= 0 && zones.engine <= 1) engine = zones.engine;

    // Only what the page shows may ask for a new picture
    const lapStep = lapMs === null ? -1 : Math.floor(lapMs / (page ? 100 : 50));
    const shown = page === 0
      ? `${speed}|${unit}|${launch}|${launchOk}|${lock}|${!!extra?.fullLock}|${preLock}|${isWet}|${wing}|${!!extra?.yellow}|${!!extra?.tcActive}|${!!extra?.absActive}|${tow}|${!!extra?.otsActive}|${bias}|${hottest >= 900}|${delta}|${lapStep}|${temps}|${charge}|${mode}|${pos}|${known(ahead) ? Math.round(ahead * 100) : ahead}|${known(behind) ? Math.round(behind * 100) : behind}|${compound}`
      : page === 1 ? `${temps}|${core}|${grip}|${wear}|${flat}|${compound}`
      : page === 2 ? `${charge}|${mode}|${flow}|${gained}`
      : page === 3 ? `${discs}|${bias}`
      : page === 4 ? `${pos}|${known(ahead) ? Math.round(ahead * 100) : ahead}|${known(behind) ? Math.round(behind * 100) : behind}|${extra?.aheadCode}|${extra?.behindCode}|${extra?.lap}|${extra?.laps}|${lapStep}|${extra?.lastMs}|${extra?.bestMs}|${delta}`
      : `${zones ? ZONES.map(name => Math.round(zone(zones, name) * 10)) : ""}|${engine}`;
    const key = `${page}|${gearText}|${alarm}|${flashing ? flash.count : ""}|${flashing ? "" : shown}`;
    lastDraw = timeSec;
    if (key === lastKey) return;
    lastKey = key;

    ctx.textBaseline = "middle";
    box(BLACK, 0, 0, W, H);
    const gearField = (x, y, w, h, size) => field(alarm ?? "#121820", x, y, w, h, gearText, size, alarm ? BLACK : WHITE);

    if (flashing) {
      const [ground, ink] = flash.tone;
      box(ground, 0, 0, 374, H);
      say(flash.label, 187, 58, 66, ink, 350);
      say(flash.value, 187, 166, 128, ink, 350);
      gearField(380, 0, 132, H, 170);
    } else if (page === 0) {
      // Speed, lap and place on the left, gap or delta and the tyres on the right, battery and the one most urgent message below
      gearField(178, 6, 156, 166, 184);
      say(String(speed), 89, 47, 82, WHITE, 162);
      say(lapMs === null ? "0:00.00" : lapText(lapMs), 89, 111, 44, WHITE, 164);
      if (pos !== null) say(typeof pos === "number" ? `P${pos}` : String(pos), 89, 152, 44, "#ffd84a", 164);
      else if (TYRE_NAMES[compound]) field(TONES[compound][0], 28, 138, 122, 32, TYRE_NAMES[compound], 30, TONES[compound][1]);
      if (racing) {
        const leads = pos === 1 && ahead === null;
        field(FIELD, 342, 6, 164, 40, leads ? "LEAD" : gapText(ahead, "-", extra?.gapUnit), 38, leads ? "#d58bff" : "#ffb627");
        field(FIELD, 342, 49, 164, 40, gapText(behind, "+", extra?.gapUnit), 38, behind !== null ? "#34f29a" : EMPTY);
      } else deltaField(342, 6, 164, 83, 66, delta);
      for (let i = 0; i < 4; i++) field(heat(temps[i]), TILES[i][0], TILES[i][1], TILE_W, TILE_H, String(temps[i]), 34);
      // The battery's field only while the car reports its charge: an empty field with a dash read as a broken display
      if (soc !== null) {
        box(FIELD, 6, 180, 246, 70);
        box(soc < .16 ? HOT : mode === "OTS" ? "#a442ff" : mode === "HARV" ? "#12a35c" : mode === "DEP" ? "#18a4c8" : "#1f6d9c", 6, 180, Math.round(246 * soc), 70);
        say(mode === "BAL" ? `${charge}%` : `${mode === "OTS" ? "BST" : mode} ${charge}%`, 129, 217, 46, WHITE, 232);
      }
      const [text, ground, ink] = limiter ? ["PIT LIMIT", wave ? "#ffb624" : "#8a5c00", BLACK]
        : launch ? [launchOk ? "REVS OK" : "LAUNCH", launchOk ? "#1cf07c" : "#ffb624", BLACK]
        : extra?.yellow ? ["YELLOW", "#ffe100", BLACK] : extra?.fullLock ? ["LOCKED", HOT, WHITE] : extra?.absActive ? ["ABS", "#ffb624", BLACK]
        : lock ? ["EASE", HOT, WHITE] : preLock ? ["SLIP", "#ffb624", BLACK] : wing ? ["WINGS", "#1cf07c", BLACK]
        : extra?.settings?.penalty ? [extra.settings.penalty, "#ffb624", BLACK]
        : extra?.otsActive ? ["BOOST", "#a442ff", WHITE] : extra?.tcActive ? ["SPIN", "#ffb624", BLACK] : tow ? ["TOW", "#18d4ff", BLACK]
        : hottest >= 900 ? ["BRAKES", HOT, WHITE] : isWet ? ["WET", "#1560c4", WHITE] : [`BB ${bias.toFixed(1)}`, FIELD, "#b9cad8"];
      field(ground, soc === null ? 6 : 260, 180, soc === null ? 500 : 246, 70, text, 46, ink);
    } else if (page === 1) {
      // Three lines a tyre: surface and core in °C, what the heat leaves of the grip, wear or the flat spot
      gearField(MID, 2, MID_W, 106, 112);
      box(TONES[compound]?.[0] ?? FIELD, MID, 111, MID_W, 12);
      ["TEMP", "GRIP", "WEAR"].forEach((word, k) => say(word, MID + MID_W / 2, 152 + k * 41, 38, MUTED, MID_W));
      for (let i = 0; i < 4; i++) {
        const x = i & 1 ? RIGHT : LEFT, y = i > 1 ? 131 : 2;
        field(heat(temps[i]), x, y, SIDE_W, 39, core[i] > -99 ? `${temps[i]}/${core[i]}` : `${temps[i]}`, 42);
        field(FIELD, x, y + 41, SIDE_W, 39, grip[i] < 0 ? "—" : `${grip[i]}%`, 42, grip[i] < 0 ? EMPTY : grip[i] < 45 ? "#ff5a48" : grip[i] < 72 ? "#ffb824" : "#34f29a");
        if (flat[i] >= 15) field(flat[i] >= 40 ? HOT : WARM, x, y + 82, SIDE_W, 39, `FLAT ${flat[i]}%`, 38);
        else field(FIELD, x, y + 82, SIDE_W, 39, wear[i] < 0 ? "—" : `${wear[i]}%`, 42, wear[i] < 0 ? EMPTY : wear[i] >= 70 ? "#ff5a48" : wear[i] >= 40 ? "#ffb824" : WHITE);
      }
    } else if (page === 2) {
      // The store, what goes in or out just now, and what braking has brought back on this lap
      const giving = mode === "OTS" || mode === "DEP", taking = mode === "HARV";
      gearField(MID, 4, MID_W, 122, 126);
      box(FIELD, LEFT, 4, SIDE_W, 122);
      say("CHARGE", LEFT + SIDE_W / 2, 30, 38, MUTED, SIDE_W - 12);
      say(charge === null ? "—" : `${charge}%`, LEFT + SIDE_W / 2, 86, 76, WHITE, SIDE_W - 12);
      box(giving ? "#8a34e0" : taking ? "#0b8a4c" : FIELD, RIGHT, 4, SIDE_W, 122);
      say(giving ? "PUSH" : taking ? "BRAKING" : "HOLD", RIGHT + SIDE_W / 2, 30, 38, giving || taking ? WHITE : MUTED, SIDE_W - 12);
      say(flow === null ? "—" : `${flow > 0 ? "-" : flow < 0 ? "+" : ""}${Math.abs(flow)}`, RIGHT + SIDE_W / 2 - 24, 86, 70, WHITE, 116);
      say("kW", RIGHT + SIDE_W - 28, 94, 38, WHITE, 50);
      box(FIELD, LEFT, 134, 504, 56);
      if (soc !== null) box(soc < .16 ? HOT : giving ? "#8a34e0" : taking ? "#12a35c" : "#1f6d9c", LEFT, 134, Math.round(504 * soc), 56);
      for (let k = 1; k < 4; k++) box(BLACK, LEFT + 126 * k - 1, 134, 3, 56);
      box(FIELD, LEFT, 198, 504, 54);
      say("LAP GAIN", LEFT + 14, 227, 40, MUTED, 210, "left");
      say(gained === null ? "—" : `${gained} MJ`, LEFT + 490, 227, 48, "#34f29a", 260, "right");
    } else if (page === 3) {
      // Four discs in their places, and the share of each axle along the bottom
      gearField(MID, 4, MID_W, 122, 126);
      say("DISC °C", MID + MID_W / 2, 150, 38, MUTED, MID_W);
      for (let i = 0; i < 4; i++) field(discHeat(discs[i]), i & 1 ? RIGHT : LEFT, i > 1 ? 90 : 4, SIDE_W, 80, discs[i] < 0 ? "—" : `${discs[i]}°`, 66);
      const front = Math.round(504 * bias / 100);
      field("#1f6d9c", LEFT, 180, front - 2, 72, `FRONT ${bias.toFixed(1)}`, 48);
      field("#46586a", LEFT + front + 2, 180, 502 - front, 72, `${(100 - bias).toFixed(1)} R`, 48);
    } else if (page === 4) {
      const lap = known(extra?.lap) ? `${extra.lap}${known(extra?.laps) && extra.laps > 1 ? "/" + extra.laps : ""}` : null;
      gearField(MID, 4, MID_W, 122, 126);
      if (racing) {
        const leads = pos === 1 && ahead === null, ink = "#ffb627";
        field(FIELD, LEFT, 4, SIDE_W, 122, pos === null ? "—" : typeof pos === "number" ? `P${pos}` : String(pos), 104, "#ffd84a");
        // Who is ahead and behind, and how far
        box(FIELD, RIGHT, 4, SIDE_W, 59); box(FIELD, RIGHT, 67, SIDE_W, 59);
        if (leads) say("LEADER", RIGHT + SIDE_W / 2, 36, 44, "#d58bff", SIDE_W - 10);
        const unit = extra?.gapUnit === "m" ? "m" : ""; // the seconds need no letter, and the room goes to the figures
        if (!leads) { say((extra?.aheadCode || "").slice(0, 3), RIGHT + 6, 36, 38, WHITE, 70, "left"); say(gapText(ahead, "-", unit), RIGHT + SIDE_W - 5, 36, 42, ink, 102, "right"); }
        say(behind === null ? "" : (extra?.behindCode || "").slice(0, 3), RIGHT + 6, 99, 38, WHITE, 70, "left");
        say(gapText(behind, "+", unit), RIGHT + SIDE_W - 5, 99, 42, behind === null ? EMPTY : "#34f29a", 102, "right");
      } else {
        box(FIELD, LEFT, 4, SIDE_W, 122);
        say("TIME", LEFT + SIDE_W / 2, 30, 38, MUTED, SIDE_W - 12);
        say(lapMs === null ? "—" : lapText(lapMs, 1), LEFT + SIDE_W / 2, 86, 62, WHITE, SIDE_W - 10);
        deltaField(RIGHT, 4, SIDE_W, 122, 72, delta);
      }
      line(134, racing && lap ? "LAP" : "LAST", racing && lap ? lap : lapText(extra?.lastMs), WHITE);
      if (racing) say(lapMs === null ? "" : lapText(lapMs, 1), LEFT + 494, 164, 48, WHITE, 220, "right");
      line(196, racing ? "LAST" : "BEST", racing ? lapText(extra?.lastMs) : lapText(extra?.bestMs), racing ? WHITE : "#d58bff");
    } else {
      // The car from above between six parts in per cent of what they were
      const at = name => zone(zones, name), pct = (...v) => Math.round(100 * (1 - clamp(Math.max(...v), 0, 1)));
      let worst = engine ?? 0;
      for (const name of ZONES) worst = Math.max(worst, at(name));
      const state = worst >= .48 ? ["BOX", HOT, WHITE] : worst >= .14 ? ["CARE", "#ffb624", BLACK] : ["OK", "#0b8a4c", WHITE];
      gearField(166, 2, 64, 44, 48);
      field(state[1], 234, 2, 112, 44, state[0], 40, state[2]);
      for (const [name, x, y, w, h] of PLAN) box(harm(at(name)), 256 + x * 1.18, 51 + y * 1.18, w * 1.18 - 2, h * 1.18 - 2);
      const body = Math.round(100 * (1 - clamp((at("nose_cone") + at("sidepod_L") + at("sidepod_R") + at("engine_cover")) * .25, 0, 1)));
      [["F-WING", pct(at("front_wing_L"), at("front_wing_R"))], ["BODY", body], ["WHEELS", pct(at("wheel_FL"), at("wheel_FR"), at("wheel_RL"), at("wheel_RR"))],
        ["R-WING", pct(at("rear_wing"))], ["FLOOR", pct(at("diffuser"), at("floor"))], ["ENGINE", engine === null ? null : pct(engine)]].forEach(([name, value], k) => {
        const x = k < 3 ? 4 : 356, y = 2 + (k % 3) * 85;
        box(FIELD, x, y, 152, 81);
        say(name, x + 76, y + 21, 36, MUTED, 142);
        say(value === null ? "—" : `${value}%`, x + 76, y + 57, 48, value === null ? EMPTY : value < 55 ? "#ff5a48" : value < 86 ? "#ffb824" : "#34f29a", 142);
      });
    }
    tex.needsUpdate = true;
  };
  const deltaField = (x, y, w, h, size, delta) => field(delta === null ? FIELD : delta <= -.35 ? "#8a2be0" : delta <= 0 ? "#0b8a4c" : "#c07808", x, y, w, h,
    delta === null ? "-.--" : `${delta >= 0 ? "+" : "-"}${Math.abs(delta).toFixed(2)}`, size, delta === null ? EMPTY : WHITE);
  const line = (y, name, value, ink) => { box(FIELD, LEFT, y, 504, 56); say(name, LEFT + 14, y + 30, 40, MUTED, 110, "left"); say(value, LEFT + 126, y + 30, 48, ink, 200, "left"); };

  draw(900, 0, 1, 0, 0, 0, 0);
  before.sample = null; // the first picture is not a state the car was in
  return { tex, draw, show, page: () => before.page };
}
