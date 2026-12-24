// Pure rejection-detail & anti-TAS flag formatting shared with app.js and unit tests.

const AGAIN = "Reload the page and drive another lap.";
const DAMAGED = `The record of your controls arrived damaged. ${AGAIN}`, OTHER_LAP = `The record of your controls does not belong to this lap. ${AGAIN}`;
const LIMITS = "You left the track with all four wheels three times, or once for more than a second.";
const UNCHECKED = "The referee could not check this lap.";

export const REJECTION_DETAIL_MAP = {
  no_session_proof: "There was no connection when this lap began. Drive another one while you are online.",
  track_limits: LIMITS,
  check_failed: UNCHECKED,
  session_expired: "This lap arrived more than three days after it was driven.",
  session_event_mismatch: "The circuit or the car has changed since this lap. Reload the page to drive the new one.",
  session_pubkey_mismatch: "This lap began under another driver key. Drive another one.",
  session_proof_required: "There was no connection when this lap began. Drive another one while you are online.",
  submit_envelope_invalid: `This lap arrived damaged. ${AGAIN}`,
  too_many_submissions: "Too many laps in one minute. Wait a moment before the next one.",
  session_ip_drift: "Your connection changed during the lap. Drive another one.",
  session_token_reused: "Another lap was sent for the same start. Restart from the grid and drive again.",
  invalid_session_mac: `The referee does not know the start of this lap. ${AGAIN}`,
  behavior_log_hash_mismatch: OTHER_LAP,
  behavior_bad_signature: OTHER_LAP,
  behavior_session_mismatch: OTHER_LAP,
  behavior_too_large: DAMAGED,
  behavior_sig_malformed: DAMAGED,
  behavior_schema_invalid: DAMAGED,
  incomplete_behavior_envelope: DAMAGED,
  timescale_manipulation: "The clock ran unevenly during the lap. Keep the game in front while you drive.",
  synthetic_dom_events: "Some key presses came from a program. Drive with a real keyboard, gamepad or wheel.",
  synthetic_frame_clock: "The browser reported frame times that cannot be. Drive in an ordinary browser window.",
  subhuman_key_dwell: "Some key presses were shorter than a hand can make them. Switch off key macros.",
  telemetry_log_mismatch: OTHER_LAP,
  replay_clone: "This lap is nearly the same as one the referee already knows. Drive your own.",
  flat_runs: "The steering stood perfectly still for too long. Switch off macros and check your wheel or gamepad.",
  spline_smooth: "The steering was smoother than a hand can be. Switch off steering scripts.",
  value_grid: "The steering only moved in a few fixed steps. Switch off macros and check your wheel or gamepad.",
  no_sensor_noise: "The steering had none of the small movements a hand makes. Switch off steering scripts.",
  inhuman_slew: "The steering jumped from side to side in an instant. Switch off steering macros.",
  pedal_staircase: "The pedals moved in even steps. Switch off pedal macros.",
  sync_macro: "Steering and pedals kept jumping at the same instant. Switch off macros.",
  pwm_micro_pulse: "The pedals were tapped faster than a foot or hand can. Switch off pedal macros.",
  hf_bot_oscillation: "The steering shook faster than a hand can. Switch off steering scripts.",
  shift_bot_spam: "The gears changed faster than a hand can shift. Switch off shift macros.",
  synthetic_dither: "The controls carried artificial noise. Drive without scripts.",
  session_clock_impossible: "This lap arrived sooner than it can be driven.",
};

export const FLAG_LABELS = {
  no_session_proof: "no live session",
  flat_runs: "flat steering",
  spline_smooth: "smooth steering",
  value_grid: "stepped steering",
  no_sensor_noise: "low sensor variation",
  inhuman_slew: "rapid steering snap",
  pedal_staircase: "stepped pedals",
  sync_macro: "synced snaps",
  pwm_micro_pulse: "rapid pulsing",
  hf_bot_oscillation: "steering oscillation",
  shift_bot_spam: "rapid shifts",
  synthetic_dither: "synthetic noise",
  replay_clone: "similar line",
  timescale_manipulation: "clock drift",
  synthetic_dom_events: "untrusted events",
  synthetic_frame_clock: "irregular frame clock",
  subhuman_key_dwell: "ultra-short key taps",
  telemetry_log_mismatch: "telemetry mismatch",
  session_clock_impossible: "session timing",
};

const REASONS = {
  track_mismatch: "The circuit has changed. Reload the page to drive the new one.",
  rate_limited: "Too many laps in a short time. Wait a moment before the next one.",
  replay_mismatch: `The referee's car did not finish this lap in the same time. ${AGAIN}`,
  bad_signature: `This lap arrived damaged. ${AGAIN}`,
  telemetry_tampered: OTHER_LAP,
  session_expired: REJECTION_DETAIL_MAP.session_expired,
  session_token_reused: REJECTION_DETAIL_MAP.session_token_reused,
  heuristics_failed: "The controls did not move like a hand moves them. Switch off macros and scripts, then drive another lap.",
  log_malformed: `This lap arrived damaged. ${AGAIN}`,
  too_large: "This lap took too long to count.",
  track_limits: LIMITS,
  check_failed: UNCHECKED,
  internal: UNCHECKED,
};

const NOT_WAITING = "This lap is no longer waiting for a name. Drive a new one.";
const CLAIMS = {
  event_mismatch: "The circuit has changed since this lap. Reload the page to drive the new one.",
  no_unclaimed_lap: NOT_WAITING,
  claim_id_mismatch: NOT_WAITING,
  claim_expired: "This lap waited too long for a name. Drive a new one.",
  invalid_name: "Please choose another name.",
  rate_limited: "Too many tries. Wait a minute, then post it again.",
  timestamp_expired: "The clock of this device is wrong. Set it, then post your time again.",
};
/** Why a time could not be posted under a name. `err` comes from claimDriverName: with a code, or from a dead connection. */
export function claimProblem(err) {
  const text = Object.hasOwn(CLAIMS, err?.code ?? "") ? CLAIMS[err.code]
    : err?.code ? "The referee could not take it. Try again in a minute." : "There is no connection. Your lap is kept, try again later.";
  return `Not posted. ${text}`;
}

/** Why a lap was refused, in words for the driver. `lead` goes in front: pass "" where the sentence before says it already. */
export function formatRejection(reason, detail = "", lead = "Not accepted. ") {
  const d = String(detail || ""), tokens = d.split(",").map((t) => t.trim()).filter(Boolean);
  const why = tokens.find((t) => t !== "no_session_proof" && Object.hasOwn(REJECTION_DETAIL_MAP, t))
    ?? (tokens.length && tokens.every((t) => t === "no_session_proof") ? "no_session_proof" : null);
  const text = why ? REJECTION_DETAIL_MAP[why]
    : Object.hasOwn(REASONS, reason) ? REASONS[reason]
      : `The referee's reason was: ${reason || "none"}${d ? ` (${d})` : ""}.`;
  return `${lead}${text} Your best lap stays on this device.`;
}
