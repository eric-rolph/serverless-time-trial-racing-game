// Each cut is [start, length] in stereo frames at 48 kHz, including only the playable part of loops.
export const FIELD = {
  ovation: { bytes: 96813, frames: 288000, clips: {
    s_ovation_win: [0, 288000],
  } },
  turnstiles: { bytes: 255789, frames: 508597, clips: {
    l_hillside_a: [2400, 278810],
    l_fencecrowd_a: [287546, 218651],
  } },
  react: { bytes: 214317, frames: 426232, clips: {
    s_gasp_2: [0, 86405],
    s_ooh_1: [87941, 31248],
    s_ooh_3: [120725, 43680],
    s_surprise_1: [165941, 19871],
    s_worry_1: [187348, 31248],
    s_groan_1: [220132, 31248],
    s_relief_2: [252916, 108996],
    s_relief_1: [363448, 31248],
    s_panic_1: [396232, 30000],
  } },
  applause: { bytes: 275373, frames: 547823, clips: {
    s_cheer_1: [0, 65032],
    s_cheer_3: [66568, 85374],
    s_ovation_1: [153478, 64049],
    s_ovation_2: [219063, 97508],
    s_p1_2: [318107, 142743],
    s_record_1: [462386, 85437],
  } },
  launch: { bytes: 102573, frames: 202166, clips: {
    v_announcer_lights: [0, 119725],
    v_booth_off_b: [121261, 80905],
  } },
  booth: { bytes: 160749, frames: 319039, clips: {
    v_booth_change: [0, 104655],
    v_booth_flag: [106191, 93913],
    v_announcer_last: [201640, 117399],
  } },
  post: { bytes: 73773, frames: 144833, clips: {
    v_marshal_flag: [0, 71629],
    v_marshal_back: [73165, 71668],
  } },
  support: { bytes: 221805, frames: 440324, clips: {
    v_fan_east_go: [0, 97572],
    v_fan_west_speed: [99108, 117654],
    v_fan_east_ok: [218298, 92085],
    v_fan_west_contact: [311919, 128405],
  } },
  power: { bytes: 149229, frames: 294964, clips: {
    l_drive_a: [2400, 93004],
    l_full_a: [101740, 97947],
    l_over_a: [206023, 86541],
  } },
  rush: { bytes: 49005, frames: 95616, clips: {
    s_flyby_1: [0, 47040],
    s_flyby_2: [48576, 47040],
  } },
  spray: { bytes: 49005, frames: 95616, clips: {
    s_passwet_1: [0, 47040],
    s_passwet_3: [48576, 47040],
  } },
};
