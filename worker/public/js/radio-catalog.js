// Start and length are stereo frames in the prepared 48 kHz bank.
export const RADIO = {
  v_control_2: { bytes: 247725, frames: 492939, clips: {
    v_control_vsc_on: [0, 92067],
    v_control_vsc_end: [93603, 90865],
    v_control_green: [186004, 95929],
    v_control_blue: [283469, 116479],
    v_control_red: [401484, 91455],
  } },
  v_engineer_1: { bytes: 69741, frames: 135961, clips: {
    v_engineer_radio_check: [0, 135961],
  } },
  v_engineer_3: { bytes: 45549, frames: 88096, clips: {
    v_engineer_deploy_ready: [0, 88096],
  } },
  v_immediate_1: { bytes: 22509, frames: 42030, clips: {
    v_immediate_hold_now: [0, 42030],
  } },
  v_incident_1: { bytes: 95085, frames: 187663, clips: {
    v_incident_final_lap_2: [0, 78185],
    v_incident_final_lap_3: [79721, 107942],
  } },
  v_incident_2: { bytes: 218349, frames: 433539, clips: {
    v_incident_blue_ahead: [0, 146371],
    v_incident_blue_ahead_2: [147907, 143312],
    v_incident_blue_ahead_3: [292755, 140784],
  } },
  v_incident_3: { bytes: 76653, frames: 150775, clips: {
    v_incident_safety_queue: [0, 150775],
  } },
  v_pitwall_1: { bytes: 86445, frames: 169490, clips: {
    v_pitwall_pit_traffic: [0, 78686],
    v_pitwall_still_left: [80222, 45817],
    v_pitwall_still_right: [127575, 41915],
  } },
  v_rapid: { bytes: 220077, frames: 437679, clips: {
    v_rapid_left: [0, 33543],
    v_rapid_right: [35079, 30726],
    v_rapid_both: [67341, 36382],
    v_rapid_both_clear: [105259, 42024],
    v_rapid_yellow: [148819, 38218],
    v_rapid_red: [188573, 36832],
    v_rapid_blue: [226941, 38450],
    v_rapid_left2: [266927, 32635],
    v_rapid_right2: [301098, 29026],
    v_rapid_both2: [331660, 33391],
    v_rapid_clear_left2: [366587, 34620],
    v_rapid_clear_right2: [402743, 34936],
  } },
  v_stint_4: { bytes: 58221, frames: 113677, clips: {
    v_stint_wire: [0, 113677],
  } },
  v_stint_5: { bytes: 149805, frames: 296881, clips: {
    v_stint_first_quick: [0, 67569],
    v_stint_second_quick: [69105, 70347],
    v_stint_third_quick: [140988, 70990],
    v_stint_track_fast: [213514, 83367],
  } },
  v_stint_6: { bytes: 59373, frames: 116221, clips: {
    v_stint_track_fast_b: [0, 116221],
  } },
  // tools/pack_strategy.py
  v_strategy: { bytes: 349056, frames: 695161, clips: {
    v_strategy_box_soft: [0, 100523],
    v_strategy_box_medium: [102059, 100260],
    v_strategy_box_hard: [203855, 111098],
    v_strategy_box_wet: [316489, 68608],
    v_strategy_plan_off_b: [386633, 73946],
    v_stint_leader: [462115, 121113],
    v_stint_leader_b: [584764, 110397],
  } },
  v_tyre_engineer_2: { bytes: 278829, frames: 554819, clips: {
    v_tyre_engineer_warm_b: [0, 99362],
    v_tyre_engineer_front_hot: [100898, 96916],
    v_tyre_engineer_front_hot_b: [199350, 119165],
    v_tyre_engineer_rear_hot: [320051, 123367],
    v_tyre_engineer_rear_hot_b: [444954, 109865],
  } },
  v_tyre_engineer_3: { bytes: 61101, frames: 119051, clips: {
    v_tyre_engineer_front_lock: [0, 119051],
  } },
  v_tyre_engineer_4: { bytes: 62829, frames: 122831, clips: {
    v_tyre_engineer_front_lock_b: [0, 122831],
  } },
};
