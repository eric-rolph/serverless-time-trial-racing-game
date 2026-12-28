// Pick from events, never from the words of a caption. A spotter can be
// several corners out of date by the time a mobile download completes.
import { RecordingBanks } from "./recording-banks.js";
import { RADIO } from "./radio-catalog.js";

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
  player_lockup: ["v_tyre_engineer_front_lock", "v_tyre_engineer_front_lock_b"],
  tires_ready: ["v_tyre_engineer_warm_b"],
  front_hot: ["v_tyre_engineer_front_hot", "v_tyre_engineer_front_hot_b"],
  rear_hot: ["v_tyre_engineer_rear_hot", "v_tyre_engineer_rear_hot_b"],
  ers_full: ["v_engineer_deploy_ready"],
};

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
    const banks = this.banks ??= new RecordingBanks(ctx, "/radio/", RADIO, {
      limit: 32 * 1024 * 1024, pinned: ["v_rapid"], ...this.options,
    });
    banks.warm("v_rapid", 10);
    if (audio.scene !== "grid" && audio.scene !== "drive") return;
    // A practice lap has no other cars, flags, or rival calls.
    if (this.race) {
      for (const key of ["v_pitwall_1", "v_control_2", "v_incident_2", "v_incident_3"]) banks.warm(key, 8);
    }
    if (mode !== "full") return;
    for (const key of ["v_tyre_engineer_3", "v_tyre_engineer_2", "v_stint_5", "v_immediate_1"]) banks.warm(key, 3);
    for (const key of ["v_tyre_engineer_4", "v_stint_6", "v_engineer_1"]) banks.warm(key, 1);
    if (this.race) for (const key of ["v_incident_1", "v_engineer_3", "v_stint_4"]) banks.warm(key, 1);
  }

  // false = captions only, null = dynamic speech, tone = urgent cache miss.
  select(ev, mode) {
    const key = ev?.line || ev?.code;
    const control = ev?.category === "race_control" && Object.hasOwn(CONTROL, key);
    const urgent = control || Object.hasOwn(SPOTTER, key);
    if (mode === "off" || (!urgent && mode !== "full")) return false;
    if (mode === "text") return { tone: key };
    const pool = control ? CONTROL[key] : urgent ? SPOTTER[key] : Object.hasOwn(ENGINEER, key) ? ENGINEER[key] : null;
    if (!pool) return null;
    const i = this.next.get(key) ?? 0;
    for (let k = 0; k < pool.length; k++) {
      const slot = (i + k) % pool.length;
      const hit = this.banks?.clip(pool[slot]);
      if (hit) {
        this.next.set(key, (slot + 1) % pool.length);
        return hit;
      }
      this.banks?.request(pool[slot], urgent ? 10 : 3);
    }
    return urgent || key === "pit_in" ? { tone: key } : null;
  }
}
