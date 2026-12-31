// The spoken report and the text use the same snapshot. Do not parse the caption,
// guess a missing reading, or assemble only a portion of an unavailable call.
const timing = id => "v_timing_" + id;
const tyre = id => "v_tyre_engineer_" + id;
const safe = n => Number.isFinite(n) && n >= 0;

function integer(n) {
  if (!Number.isInteger(n) || n < 0 || n > 199) return null;
  if (n >= 100) return [timing("n1"), timing("unit_hr"), ...n === 100 ? [] : integer(n - 100)];
  return n <= 20 || n % 10 === 0 ? [timing("n" + n)] :
    [timing("n" + (n - n % 10)), timing("n" + (n % 10))];
}

// Use the exact timing tokens that produced the caption. A connected take
// replaces a whole numeric phrase, never a rounded or approximate value.
const degrees = new Map();
for (let t = 68; t <= 108; t++) degrees.set(integer(t).join(" "), "v_temperature_" + t);

export function phrasedReport(ids, intervals, temperatures) {
  if (!intervals && !temperatures) return ids;
  const phrases = [];
  for (let i = 0; i < ids.length; i++) {
    const word = ids[i];
    if (intervals && ids[i + 1] === timing("unit_pt") && /^v_timing_n[0-3]$/.test(word) &&
        /^v_timing_n[1-9]$/.test(ids[i + 2])) {
      phrases.push("v_tenths_" + word.at(-1) + ids[i + 2].at(-1));
      i += 2;
    } else {
      phrases.push(word);
      if (!temperatures || (word !== timing("tfront") && word !== timing("trear"))) continue;
      const unit = ids.indexOf(timing("unit_deg"), i + 1);
      const take = unit > i && degrees.get(ids.slice(i + 1, unit).join(" "));
      if (take) { phrases.push(take); i = unit; }
    }
  }
  return phrases;
}

export function seconds(head, value, gap = false) {
  if (!safe(value)) return null;
  if (gap && value > 60) return [timing(head), timing("gap_over")];
  const [whole, digit] = value.toFixed(1).split(".").map(Number);
  const number = integer(whole);
  if (!number || (!whole && !digit)) return null;
  if (whole === 1 && !digit) return [timing(head), timing("unit_a")];
  return [timing(head), ...number, ...digit ? [timing("unit_pt"), timing("n" + digit)] : [], timing("unit_s")];
}

export function gapReport(ctx, trend) {
  if (!ctx || Number.isFinite(ctx.deltaSec)) return null;
  const pos = ctx.playerPos;
  if (ctx.inRace === false || !Number.isSafeInteger(pos) || pos <= 0)
    return !safe(ctx.gapAheadSec) && !safe(ctx.gapBehindSec) ? [timing("gap_empty")] : null;
  // A live DRS instruction or a pair of gaps takes precedence over an abbreviated call.
  const front = pos > 1 && safe(ctx.gapAheadSec);
  const rear = safe(ctx.gapBehindSec);
  if (front && (ctx.drsActive || ctx.drsEligible)) return null;
  if (!front && !rear) {
    if (pos === 1) return [timing("position"), timing("n1"), timing("gap_empty")];
    return [timing("gap_empty")];
  }
  const read = seconds(front ? "gap_front" : pos === 1 ? "gap_lead" : "gap_rear",
    front ? ctx.gapAheadSec : ctx.gapBehindSec, true);
  if (!read) return null;
  if (front && rear) {
    const other = seconds("gap_rear", ctx.gapBehindSec, true);
    // Share the unit across paired intervals to keep both directions succinct.
    if (other?.at(-1) === timing("unit_s") && read.at(-1) === timing("unit_s")) read.pop();
    return other ? read.concat(other) : null;
  }
  const same = front ? trend.samplesAhead >= 2 && ctx.aheadId != null && ctx.aheadId === trend.aheadId :
    trend.samplesBehind >= 2 && ctx.behindId != null && ctx.behindId === trend.behindId;
  const delta = front ? trend.aheadDeltaPerLap : trend.behindDeltaPerLap;
  if (same && Number.isFinite(delta)) {
    const change = front ? (delta < 0 ? "gap_chase" : "gap_losing") : (delta < 0 ? "gap_gaining" : "gap_open");
    read.push(timing(Math.abs(delta) < .05 ? "gap_hold" : change));
  }
  return read;
}

export function pitReport(ctx, budget) {
  if (!ctx || ctx.totalLaps === 0) return null;
  if (ctx.inPit) return ["v_strategy_line_exit"];
  if (!(ctx.pitLossSec > 0 && Number.isFinite(ctx.pitLossSec))) return ["v_strategy_pit_unknown"];
  if (!Number.isSafeInteger(ctx.rejoinPos) || ctx.rejoinPos < 1 || ctx.rejoinPos > 99 || budget.laps === 0) return null;
  const front = ctx.rejoinAheadCode && safe(ctx.rejoinAheadGapSec) ? ctx.rejoinAheadGapSec : Infinity;
  const back = ctx.rejoinBehindCode && safe(ctx.rejoinBehindGapSec) ? ctx.rejoinBehindGapSec : Infinity;
  const position = [timing("pit_return"), ...integer(ctx.rejoinPos)];
  if (Math.min(front, back) <= .7)
    return position.concat(front <= .7 && back <= .7 ? "v_strategy_pit_traffic" : "v_strategy_pit_close");
  if (budget.sprint) return position.concat("v_strategy_pit_short");
  if (ctx.undercutAvailable) return null;
  const loss = seconds("pit_cost", ctx.pitLossSec);
  return loss?.concat(position);
}

const names = ["left front", "right front", "left rear", "right rear"];

// The automatic call uses the same labels and takes, after testing how
// long each tyre has been hot. Bit order here is FL, FR, RL, RR.
export function hotTyreReport(mask) {
  if (!mask) return null;
  if (mask === 15) return { text: "all four too hot, go easier on them", id: tyre("all_hot") };
  const hot = names.filter((_, i) => mask & (1 << i));
  if (hot.length !== 1) return { text: hot.join(" and ") + " too hot, go easier on them", id: null };
  const i = names.indexOf(hot[0]);
  const advice = i < 2 ? "ease off in long corners" : "feed the power in gently";
  return { text: hot[0] + " too hot, " + advice, id: tyre(["fl_hot", "fr_hot", "rl_hot", "rr_hot"][i]) };
}

// Share corner interpretation between the radio, text-only mode and the fallback voice.
export function thermalReport(ctx, top) {
  const temps = [ctx?.tireTempFL, ctx?.tireTempFR, ctx?.tireTempRL, ctx?.tireTempRR];
  if (!temps.every(v => Number.isFinite(v) && v > 0)) return null;
  const hot = hotTyreReport(temps.reduce((mask, t, i) => t > top ? mask | (1 << i) : mask, 0));
  if (hot) return hot;
  const cold = names.filter((_, i) => temps[i] < 68);
  if (!cold.length) return null;
  const axle = temps[0] < 68 && temps[1] < 68 ? "front" : temps[2] < 68 && temps[3] < 68 ? "rear" : "";
  return cold.length === 4 ? { text: "still cold", id: tyre("cold_set") } :
    { text: cold.join(" and ") + " still cold", id: axle ? tyre("cold_" + axle) : null };
}

export function tyreReport(ctx, cached) {
  if (!ctx || (ctx.partFlags & 0x3c00) || ctx.canRepair === false && ctx.inPit) return null;
  // Do not replace damage advice or a repair instruction with a routine temperature report.
  if ((ctx.frontWingDamage ?? cached.frontWingDamage) >= .08 ||
      (ctx.rearWingDamage ?? cached.rearWingDamage) >= .12 || (ctx.damage ?? cached.damage) >= .15) return null;
  const flat = ctx.flatSpots == null ? (ctx.flatSpots === null ? 0 : ctx.flatSpot ?? cached.flatSpot) :
    Math.max(0, ...ctx.flatSpots);
  if (flat > Math.fround(.15)) return [tyre(flat >= .6 ? "flat_heavy" : "flat_spot")];
  const f = ctx.frontTireTemp, r = ctx.rearTireTemp;
  if (!safe(f) || !safe(r) || !f || !r || f > 199 || r > 199) return null;
  const top = (ctx.wet ?? cached.wet) ? 90 : 108;
  const thermal = thermalReport(ctx, top);
  if (thermal) return thermal.id ? [thermal.id] : null;
  if (f > top || r > top) return null;
  if (f < 68 || r < 68) return [tyre(f < 68 && r < 68 ? "cold_set" : f < 68 ? "cold_front" : "cold_rear")];
  if (safe(ctx.tireWear) && ctx.tireWear <= 1) {
    const wear = 100 - Math.round((1 - ctx.tireWear) * 100);
    if (wear >= 85) return [tyre("end_wear")];
    if (wear >= 52) return [timing("wear"), ...integer(wear), timing("unit_pct")];
  }
  return [timing("tfront"), ...integer(Math.round(f)), timing("unit_deg"),
    timing("trear"), ...integer(Math.round(r)), timing("unit_deg")];
}
