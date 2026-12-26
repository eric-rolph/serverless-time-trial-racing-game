// Traffic at a pit entrance or exit. Distances are signed metres still to
// travel to the shared edge of the track. A negative value is past the line.
export function pitTrafficCap(speed, metres, otherSpeed, otherMetres, entering, pitSpeed) {
  if (speed < 6 || otherSpeed < 2 || metres < -14 || metres > 12 + 1.8 * speed || otherMetres < -20) return Infinity;
  // The approaching car slows to the entry speed or builds up to the
  // limiter on exit. Once past the line use the actual speed instead.
  const crossing = otherMetres <= 0 ? otherSpeed : entering ? Math.min(otherSpeed, 30) : pitSpeed;
  const lag = metres / speed - 2 * otherMetres / (otherSpeed + crossing);
  if (lag < -0.5 || lag > 1.1) return Infinity;
  // Only if the infield side is occupied, allow 12 m/s² to slow down
  // and leave a gap to the slower car before the two paths coincide.
  return Math.sqrt(crossing * crossing + 24 * Math.max(0, metres - 12));
}

/** Keep the track edge for a driver turning in or coming out. Respect
 * existing avoidance and any car already running alongside. */
export function clearPitSide(obs, side, inside, lat, target, cap) {
  if (obs.evadeDs < Infinity) return target;
  const blocked = obs.hasSqueeze || (side > 0 ? obs.sideBlockedR : obs.sideBlockedL);
  const aim = obs.hasSqueeze ? obs.squeezeLat : target;
  if (blocked && Math.max(side * lat, side * aim) > inside) obs.speedCap = Math.min(obs.speedCap, cap);
  if (obs.hasSqueeze || side * target <= inside) return target;
  return blocked && side * lat > inside ? lat : side * inside;
}
