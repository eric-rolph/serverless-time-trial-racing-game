import { RecordingBanks } from "./recording-banks.js";
import { phrasedReport } from "./radio-report.js";
import { ADVICE } from "./advice-catalog.js";

// Only verified director events enter these pools. Never infer commands from caption text.
const calls = {
  unsafe_hold: ["v_strategy_hold_a", "v_strategy_hold_b", "v_immediate_pit_car", "v_immediate_pit_danger", "v_chief_hold"],
  pit_speeding: ["v_pitwall_pit_speed"],
  jump_start: ["v_pitwall_jump_start"],
  pit_window: ["v_strategy_pit_window"],
  damage_box: ["v_tyre_engineer_broken", "v_tyre_engineer_broken_b", "v_strategy_pit_fix"],
  rival_lockup: ["v_stint_car_lock", "v_stint_car_lock_b"],
  defend_behind: ["v_stint_cover", "v_stint_cover_b", "v_stint_cover_c"],
  drs_range: ["v_stint_gap_wing", "v_stint_gap_wing_b"],
  purple_sector: ["v_engineer_sector_best", "v_stint_sector_b"],
  clean_air: ["v_stint_leader_c"],
  win: ["v_stint_win_b", "v_stint_win_c"],
  podium: ["v_stint_top_three"],
  finish: ["v_stint_finish"],
  tires_ready: ["v_tyre_engineer_warm_a"],
};
const control = {
  red_flag: ["v_pitwall_red_short", "v_immediate_red_stop"],
  vsc: ["v_immediate_virtual"],
  safety_car: ["v_immediate_slow_safety"],
};
const traffic = {
  final_lap: ["v_spotter_final_lap", "v_stint_last_safe"],
  yellow_ahead: ["v_pitwall_yellow_short", "v_immediate_yellow_slow"],
  three_wide: ["v_pitwall_three_short"],
  clear_both: ["v_pitwall_both_clear"],
};
const goodStop = ["v_strategy_mark_spot", "v_chief_stop_mark"];
const release = ["v_strategy_release_a", "v_strategy_release_b", "v_chief_release", "v_pitwall_pit_exit"];
const limit = 22 * 1024 * 1024;
const decodeRate = 16000;
const gapNumber = /^v_timing_(?:n\d+|unit_pt)$/;

// The cut has 25 ms of tail. Check both channels when decoding an older
// stereo bank and keep at least 4 ms of space before the
// 2 ms fade. Never cut the next word's attack or overlap consonants.
function quietTail(left, right, first, count, rate) {
  const keep = Math.round(.006 * rate);
  const limit = Math.min(count - keep, keep + Math.round(.016 * rate));
  let quiet = 0;
  while (quiet < limit) {
    const i = first + count - 1 - quiet;
    if (!(Math.abs(left[i]) <= .003 && Math.abs(right[i]) <= .003)) break;
    quiet++;
  }
  return Math.max(0, quiet - keep);
}

export class AdviceRecordings {
  constructor(options = {}) {
    this.options = options;
    this.next = new Map();
  }

  sync(a, mode, library) {
    const ctx = a?.ctx, device = globalThis.navigator;
    const enabled = mode === "full" && library?.unlocked && !a?.muted && a?.mix?.engineer > 0 &&
      a.mix.master > 0 && !device?.connection?.saveData && ctx?.state !== "closed";
    if (this.banks && (!enabled || ctx !== this.banks.ctx)) {
      this.banks.close();
      this.banks = null;
    }
    this.live = enabled && ctx?.state === "running" && (a.scene === "grid" || a.scene === "drive");
    if (!this.live) return;
    if (!this.banks) {
      let decoder = this.options.decoder;
      if (!decoder) {
        try { decoder = new OfflineAudioContext(2, 1, decodeRate); } catch { return; }
      }
      if (decoder.sampleRate !== decodeRate || !decoder.decodeAudioData) return;
      // Decode optional speech at radio bandwidth. Never evict the pinned spotter or box orders.
      const compact = this.options.compact ?? (device?.deviceMemory <= 4 || a.quality >= 2);
      this.banks = new RecordingBanks(ctx, "/advice/", ADVICE, {
        ...this.options, decoder, parallel: 1, limit: compact ? 11 * 1024 * 1024 : limit,
      });
      this.compact = compact;
    }
    for (const key of ["values", "readouts", "lane", "rubber", "alerts", "pace", "finish", "intervals", "temperatures"]) {
      if (this.compact && (key === "rubber" || key === "alerts" || key === "pace")) break;
      if ((key === "pace" || key === "finish") && !library.race) continue;
      this.banks.warm(key);
    }
  }

  // Build a single short, interruptible buffer. A missing word leaves the entire
  // answer on the normal fallback path. No loading callback can speak a stale gap.
  join(ids) {
    if (!ids?.length || ids.length > 14) return null;
    // Optional phrases can arrive later than the individual numbers. Take
    // one snapshot, never queue a spoken answer to an old question.
    ids = phrasedReport(ids, this.banks.cache?.has("intervals"), this.banks.cache?.has("temperatures"));
    const parts = ids.map(id => this.banks.clip(id));
    if (parts.some(c => !c)) return null;
    if (parts.length === 1) return parts[0];
    const rate = parts[0].buffer.sampleRate;
    if (!Number.isFinite(rate) || rate <= 0) return null;
    const gap = Math.round(.026 * rate), fade = Math.max(1, Math.round(.002 * rate));
    const plan = [];
    // Paired intervals compete for the same short radio slot. Retain
    // the original cadence for pit costs, temperatures and single gaps.
    const pair = ids[0] === "v_timing_gap_front" && ids.includes("v_timing_gap_rear");
    let length = 0;
    for (const [i, part] of parts.entries()) {
      const src = part.buffer;
      if (src.sampleRate !== rate || (src.numberOfChannels !== 1 && src.numberOfChannels !== 2)) return null;
      const left = src.getChannelData(0), right = src.numberOfChannels === 1 ? left : src.getChannelData(1);
      const first = Math.round(part.offset * rate);
      let count = Math.round(part.duration * rate);
      if (!(first >= 0 && count > 0 && first + count <= Math.min(left.length, right.length))) return null;
      // Keep the pause before headings and after complete values.
      const next = ids[i + 1];
      const tight = pair && gapNumber.test(ids[i]) && (gapNumber.test(next) || next === "v_timing_unit_s");
      if (tight) count -= quietTail(left, right, first, count, rate);
      plan.push({ left, right, first, count, at: length });
      length += count + (next && !tight ? gap : 0);
      if (length > 6.8 * rate) return null;
    }
    const buffer = this.banks.ctx.createBuffer(1, length, rate);
    const out = buffer.getChannelData(0);
    for (const { left, right, first, count, at } of plan) {
      for (let i = 0; i < count; i++)
        out[at + i] = (left[first+i] + right[first+i]) * .5 * Math.min(1, i / fade, (count - i - 1) / fade);
    }
    return { id: ids[0], words: ids, buffer, offset: 0, duration: length / rate };
  }

  choose(key, pool, original) {
    const n = this.next.get(key) ?? 0;
    if (original?.buffer && n % 2 === 0) {
      this.next.set(key, n + 1);
      return original;
    }
    const i = original?.buffer ? n >> 1 : n;
    const clip = this.banks.clip(pool[i % pool.length]);
    if (clip) this.next.set(key, n + 1);
    return clip;
  }

  select(ev, original) {
    if (!this.live || !this.banks || !ev) return null;
    const { code, category, line } = ev;
    if (category === "query_box" && code === "stay_out" && original?.buffer)
      return this.choose("stay_out", ["v_strategy_plan_off"], original);
    if (category === "pit_complete") {
      if (line === "mark") return this.choose("mark", goodStop);
      if (line === "release") return this.choose("release", release);
    }
    if (category === "query_pit" && ev.words?.[0] === "v_strategy_line_exit")
      return this.choose("exit", ["v_strategy_line_exit", "v_engineer_pit_exit"]);
    if (category === "tires_ready" && ev.words?.[0] === "v_tyre_engineer_working")
      return this.choose("warm_set", ["v_tyre_engineer_working", "v_tyre_engineer_warm_a"], original);
    if (ev.words) return this.join(ev.words);
    if (category === "race_control" && Object.hasOwn(control, code))
      return this.choose(code, control[code], original);
    if ((ev.source === "spotter" || category === "final_lap") && Object.hasOwn(traffic, code))
      return this.choose(code, traffic[code], original);
    if (code === "pit_in" && ev.source === "pit-crew")
      return this.choose("up", ["v_chief_up"], original);
    if (category === "tires_hot" && line === "rear_hot")
      return this.choose("rear_hot", ["v_engineer_cool_tyres"], original);
    if (Object.hasOwn(calls, category)) return this.choose(category, calls[category], original);
    return null;
  }
}
