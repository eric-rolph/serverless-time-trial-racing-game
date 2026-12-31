// Pick from events, never from the words of a caption. A spotter can be
// several corners out of date by the time a mobile download completes.
import { RecordingBanks } from "./recording-banks.js";
import { RADIO, SPOTTER_TAKES, GRID_CALLS } from "./radio-catalog.js";

// The second blue flag is shown to the driver. "Blue flag" alone would be
// actively misleading for traffic that's being lapped by the driver.
const SPOTTER = {
  car_left: ["v_rapid_left", "v_rapid_left2"],
  car_right: ["v_rapid_right", "v_rapid_right2"],
  three_wide: ["v_rapid_both", "v_rapid_both2"],
  still_left: ["v_pitwall_still_left"],
  still_right: ["v_pitwall_still_right"],
  clear_left: ["v_rapid_clear_left2"],
  clear_right: ["v_rapid_clear_right2"],
  clear_both: ["v_rapid_both_clear"],
  yellow_ahead: ["v_rapid_yellow"],
  blue_flag: ["v_incident_blue_ahead", "v_incident_blue_ahead_2", "v_incident_blue_ahead_3"],
  blue_flag_player: ["v_control_blue", "v_rapid_blue"],
  unsafe_hold: ["v_pitwall_pit_traffic"],
};
const CONTROL = {
  vsc: ["v_control_vsc_on"],
  vsc_end: ["v_control_vsc_end"],
  safety_car: ["v_incident_safety_queue"],
  green_flag: ["v_control_green"],
  red_flag: ["v_rapid_red", "v_control_red"],
};
const ENGINEER = {
  radio_check: ["v_engineer_radio_check"],
  pit_in: ["v_immediate_hold_now"],
  final_lap: ["v_incident_final_lap_2", "v_incident_final_lap_3"],
  slipstream: ["v_stint_wire"],
  purple_1: ["v_stint_first_quick"],
  purple_2: ["v_stint_second_quick"],
  purple_3: ["v_stint_third_quick"],
  track_record: ["v_stint_track_fast", "v_stint_track_fast_b"],
  player_lockup: ["v_tyre_engineer_front_lock"],
  front_lock_late: ["v_tyre_engineer_front_lock_b"],
  tires_ready: ["v_tyre_engineer_warm_b"],
  front_hot: ["v_tyre_engineer_front_hot", "v_tyre_engineer_front_hot_b"],
  rear_hot: ["v_tyre_engineer_rear_hot", "v_tyre_engineer_rear_hot_b"],
  ers_full: ["v_engineer_deploy_ready"],
  clean_air: ["v_stint_leader", "v_stint_leader_b"],
};
const ORDERS = {
  box_soft: ["v_strategy_box_soft"],
  box_medium: ["v_strategy_box_medium"],
  box_hard: ["v_strategy_box_hard"],
  box_wet: ["v_strategy_box_wet"],
  stay_out: ["v_strategy_plan_off_b"],
};

// The source is the authority for a message, the speaker is the person who
// relays it. For example the spotter relays flags from race control.
export function recordedSpeaker(id) {
  return SPOTTER_TAKES.has(id) ? "Spotter" : "Engineer";
}

// Keep the assigned role on screen when a call is text or tone only too.
export function radioRole(ev) {
  if (ev.category === "race_control" || ev.source === "spotter") return "Spotter";
  if (ev.source === "engineer" || ev.source === "pit-wall" || ev.source === "pit-crew" ||
      ev.source === "pit-control") return "Engineer";
  return null;
}

export function gridBriefing(position) {
  return Number.isInteger(position) && position > 0 && position <= GRID_CALLS.length
    ? GRID_CALLS[position - 1] : null;
}

// Only replace a whole caption when the take conveys the entire call.
// Live gaps, repairs and the direction of a warning stay in the director's text.
const CAPTIONS = {
  v_tyre_engineer_front_lock: { source: "engineer", text: "Front lock. Ease off." },
  v_stint_win_b: { source: "engineer", text: "We've won it! You absolute star!" },
  v_stint_win_c: { source: "engineer", text: "Yes! That's ours! What a drive!" },
  v_stint_top_three: { source: "engineer", text: "We're on the podium! Brilliant drive." },
  v_stint_finish: { source: "engineer", text: "That's the flag. Well done." },
  v_strategy_box_soft: { source: "pit-wall", text: "Box this lap. We're fitting softs." },
  v_strategy_box_medium: { source: "pit-wall", text: "Box this lap. Mediums going on." },
  v_strategy_box_hard: { source: "pit-wall", text: "Box this lap. We're going to hards." },
  v_strategy_box_wet: { source: "pit-wall", text: "Box for full wets." },
  v_strategy_plan_off_b: { source: "pit-wall", text: "Understood. We're staying out." },
  v_stint_leader: { source: "engineer", text: "You've got clean air. Look after the tyres." },
  v_stint_leader_b: { source: "engineer", text: "We're clear out front. Keep it tidy." },
};

export function recordedCaption(id) {
  return Object.hasOwn(CAPTIONS, id) ? CAPTIONS[id] : null;
}

// Reserve space in the same order we warm it. At high decode rates the
// optional bank must not evict a flag, even on a direct request for a cut.
const WARM = [
  { priority: 10, spotter: true, menu: true, keys: ["v_rapid"] },
  { priority: 9, menu: true, keys: ["v_engineer_1"] },
  { priority: 8, spotter: true, race: true, keys: ["v_pitwall_1", "v_control_2", "v_incident_2", "v_incident_3"] },
  { priority: 3, keys: ["v_tyre_engineer_3", "v_tyre_engineer_2", "v_stint_5", "v_immediate_1"] },
  { priority: 1, keys: ["v_tyre_engineer_4", "v_stint_6"] },
  { priority: 1, race: true, keys: ["v_incident_1", "v_engineer_3", "v_stint_4"] },
  { priority: 1, keys: ["v_strategy"] },
];

// decodeAudioData normally expands every bank to the device rate. On
// high-rate devices keep radio at its recorded rate and let the playing
// source resample the one active line. Offsets and durations are seconds.
function radioDecoder(ctx) {
  if (ctx.sampleRate > 48000 && typeof OfflineAudioContext === "function") {
    try {
      const decoder = new OfflineAudioContext(2, 1, 48000);
      if (decoder.sampleRate === 48000 && typeof decoder.decodeAudioData === "function") return decoder;
    } catch { /* Use the smaller selection that fits at the output rate. */ }
  }
  return ctx;
}

export class RadioRecordings {
  constructor(options) {
    this.options = options;
    this.next = new Map();
    this.unlocked = this.race = false;
  }

  sync(audio, mode) {
    const ctx = audio?.ctx;
    const voice = mode === "full" || mode === "spotter";
    if (this.banks && (!voice || audio.muted || audio.mix?.master === 0 || audio.mix?.engineer === 0 || this.banks.ctx !== ctx || ctx?.state === "closed")) {
      this.banks.close();
      this.banks = null;
    }
    if (!voice || !this.unlocked || audio.muted || audio.mix?.master === 0 || audio.mix?.engineer === 0 ||
        ctx?.state !== "running" || !ctx.decodeAudioData || audio.scene === "replay") return;
    if (!this.banks) {
      this.banks = new RecordingBanks(ctx, "/radio/", RADIO, {
        limit: 32 * 1024 * 1024, pinned: ["v_rapid"], ...this.options, decoder: radioDecoder(ctx),
      });
      this.allowed = new Set();
      let free = this.banks.limit;
      for (const group of WARM) for (const key of group.keys) {
        const size = Math.ceil((RADIO[key].frames / 48000 + .005) * this.banks.decoder.sampleRate) * RADIO[key].channels * 4;
        if (size > free) continue;
        this.allowed.add(key);
        free -= size;
      }
    }
    const driving = audio.scene === "grid" || audio.scene === "drive";
    for (const group of WARM) {
      if ((!driving && !group.menu) || (!this.race && group.race) || (mode !== "full" && !group.spotter)) continue;
      for (const key of group.keys) if (this.allowed.has(key)) this.banks.warm(key, group.priority);
    }
  }

  // false suppresses a call. A null result can still use an optional take or an exact caption.
  select(ev, mode, defer = false) {
    const key = ev?.line || ev?.code;
    const control = ev?.category === "race_control" && Object.hasOwn(CONTROL, key);
    const urgent = control || Object.hasOwn(SPOTTER, key);
    if (mode === "off") return false;
    // A warm advice bank can replace this immediate cue with the exact corner.
    if (ev?.category === "wheel_lost") return { tone: "wheel_lost" };
    if (!urgent && mode !== "full") return false;
    // A hold in the service lane is a pit engineer call. Preserve its warning in spotter mode.
    if (mode === "text" || (mode === "spotter" && key === "unsafe_hold")) return { tone: key };
    const order = ev?.category === "query_box" && Object.hasOwn(ORDERS, key);
    const grid = ev?.category === "grid_briefing" && GRID_CALLS.find(c => c.code === key);
    const pool = grid ? [grid.id] : control ? CONTROL[key] : urgent ? SPOTTER[key] : order ? ORDERS[key] :
      Object.hasOwn(ENGINEER, key) ? ENGINEER[key] : null;
    if (!pool) return null;
    const i = this.next.get(key) ?? 0;
    for (let k = 0; k < pool.length; k++) {
      const slot = (i + k) % pool.length;
      const hit = this.banks?.clip(pool[slot]);
      if (hit) {
        // A warm optional bank may replace this offer. Counting both pools
        // on every call would skip every other take in a two-line rotation.
        const next = (slot + 1) % pool.length;
        if (defer && pool.length > 1) hit.advance = () => this.next.set(key, next);
        else this.next.set(key, next);
        return hit;
      }
      if (this.banks && this.allowed.has(this.banks.cuts.get(pool[slot])?.key)) {
        this.banks.request(pool[slot], urgent ? 10 : 3);
      }
    }
    return urgent || key === "pit_in" ? { tone: key } : null;
  }
}
