// One speed cue in the lens, one soft suspension cue in the camera mount.
// Separate these so a shift or change of pedal pressure cannot also zoom the
// picture. Units here are m/s, longitudinal g, seconds and vertical degrees.
export function stepChase(frame, dt, speed, g, amount, snap = false) {
  const strength = Math.min(1, Math.max(0, amount));
  const v = Math.min(1, Math.max(0, speed / 82));
  const gTarget = strength ? Math.max(-1, Math.min(.6, g / 2.5)) * strength : 0;
  const fov = 56 + 4.5 * v * v * (2 - v) * strength;
  if (snap || !strength) {
    frame.load = gTarget;
    frame.fov = fov;
  } else {
    frame.load += (gTarget - frame.load) * -Math.expm1(-dt / .19);
    frame.fov += (fov - frame.fov) * -Math.expm1(-dt / .36);
  }
  frame.distance = 6.38 + .16 * frame.load;
  frame.height = 2.18 + .056 * frame.load;
  frame.pitch = .011 * frame.load;
  return frame;
}

export function chaseFrame() {
  return stepChase({}, 0, 0, 0, 0, true);
}
