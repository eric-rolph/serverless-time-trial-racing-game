// Pure rejection-detail & anti-TAS flag formatting shared with app.js and unit tests.

export const REJECTION_DETAIL_MAP = {
  no_session_proof: "Live session proof was missing (offline at lap start) — return to the grid to reconnect and drive a fresh lap.",
  session_expired: "Session expired — start a fresh lap from the grid to reconnect.",
  session_event_mismatch: "Circuit updated — reload the page to load the current rotating track.",
  session_pubkey_mismatch: "Session token did not match this driver key — start a fresh lap from the grid.",
  session_proof_required: "Live session proof is required — return to the grid while online and drive a fresh lap.",
  submit_envelope_invalid: "Submission header signature did not match — reload and try another lap.",
  too_many_submissions: "Too many submissions in one minute — wait a moment before submitting again.",
  session_ip_drift: "Network changed mid-session — keep a stable connection during competitive runs.",
  session_token_reused: "Session already used — start a fresh lap from the grid.",
  invalid_session_mac: "Session proof invalid — reload and drive a fresh lap.",
  behavior_log_hash_mismatch: "Telemetry did not match lap recording — reload and retry.",
  behavior_bad_signature: "Telemetry signature invalid — reload and retry.",
  behavior_session_mismatch: "Session changed mid-lap — start a fresh lap from the grid.",
  behavior_too_large: "Telemetry proof exceeded size limit — reload and drive a fresh lap.",
  behavior_sig_malformed: "Telemetry signature was malformed — reload and drive a fresh lap.",
  behavior_schema_invalid: "Telemetry proof format was invalid — reload the page to update your client.",
  incomplete_behavior_envelope: "Incomplete telemetry proof — reload and retry.",
  timescale_manipulation: "Unusual clock speed detected — keep the browser tab active while driving.",
  synthetic_dom_events: "Synthetic input events detected — drive with physical keyboard, pad or wheel.",
  synthetic_frame_clock: "Non-standard display clock detected — drive in a standard browser tab.",
  subhuman_key_dwell: "Macro or sub-human key timing detected — disable input macros.",
  telemetry_log_mismatch: "Input telemetry mismatch — reload and drive a fresh lap.",
  replay_clone: "Inputs matched an existing leaderboard lap — drive your own lap.",
  flat_runs: "Steering stayed abnormally flat — drive directly without macros or frozen virtual axes.",
  spline_smooth: "Steering curve looked synthetically smooth — disable steering scripts or smoothing macros.",
  value_grid: "Steering used too few distinct steps — disable macro step tables or re-calibrate your device.",
  no_sensor_noise: "Missing natural steering sensor variation — drive with physical controls instead of scripted input.",
  inhuman_slew: "Instantaneous full-lock steering snaps detected — disable steering macros or scripts.",
  pedal_staircase: "Throttle or brake held in artificial stepped plateaus — disable pedal macros.",
  sync_macro: "Simultaneous steering and pedal snaps detected — disable synchronized input macros.",
  pwm_micro_pulse: "Rapid macro pulsing detected — disable throttle/brake macros.",
  hf_bot_oscillation: "Automated steering oscillation detected — disable steering scripts.",
  shift_bot_spam: "Automated shift spam detected — use standard manual or auto shifting.",
  synthetic_dither: "Synthetic input noise detected — use genuine driver controls.",
  session_clock_impossible: "Lap submitted faster than real time — drive live in one session.",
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

export function formatRejection(reason, detail = "") {
  const d = String(detail || "");
  const tokens = d.split(",").map((t) => t.trim()).filter(Boolean);
  const withGhostNote = (msg) => (/pb ghost/i.test(msg) ? msg : `${msg} Your local PB ghost is still saved.`);
  const matched = tokens.find((t) => t !== "no_session_proof" && Object.hasOwn(REJECTION_DETAIL_MAP, t));
  if (matched) return withGhostNote(`Rejected · ${REJECTION_DETAIL_MAP[matched]}`);
  if (tokens.includes("no_session_proof") && tokens.every((t) => t === "no_session_proof")) {
    return withGhostNote(`Rejected · ${REJECTION_DETAIL_MAP.no_session_proof}`);
  }
  const reasonMap = {
    track_mismatch: "Circuit updated — reload the page for the current rotating track.",
    rate_limited: "Too many submissions in a short time — wait a moment and try again.",
    replay_mismatch: "Physics version changed — reload the page to sync the simulator.",
    bad_signature: "Driver key signature failed — reload and try another lap.",
    telemetry_tampered: "Session or telemetry proof failed — reload and drive a fresh lap.",
    session_expired: "Session expired — start a fresh lap from the grid to reconnect.",
    session_token_reused: "Session already used — start a fresh lap from the grid.",
    heuristics_failed: "Input verification flagged anomalous patterns — disable macros/scripts and retry.",
    log_malformed: "Lap recording was incomplete — start a fresh lap from the grid.",
    too_large: "Lap recording exceeded size limit — complete a faster clean lap.",
    internal: "Referee error — your PB ghost is saved locally; try submitting again.",
  };
  if (Object.hasOwn(reasonMap, reason)) return withGhostNote(`Rejected · ${reasonMap[reason]}`);
  return withGhostNote(`Rejected · ${reason || "unknown"}${d ? ` (${d})` : ""}`);
}
