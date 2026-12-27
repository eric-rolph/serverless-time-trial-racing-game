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

// The pit signal looks upstream along the circuit to the actual merge point.
// Its horizon includes the exit road at limiter speed plus two seconds for
// the driver to see the lamp and react. It never operates the pit release.
export class PitExitTraffic {
  constructor(track, geom, lane) {
    this.track = track;
    this.geom = geom;
    this.merge = geom.cumS[lane.exitTrackIdx];
    let distance = lane.mouthOutAlong - lane.limitOutAlong;
    for (let i = 1; i < lane.exitPts.length; ++i) {
      const a = lane.exitPts[i - 1], b = lane.exitPts[i];
      distance += Math.hypot(b[0] - a[0], b[2] - a[2]);
    }
    this.seconds = 2 + distance / lane.speedLimitMps;
  }
  closing(s, speed) {
    const length = this.geom.totalLen;
    const gap = (this.merge - s + length) % length;
    return speed > 1 && gap < length / 2 && gap <= speed * this.seconds;
  }
  atStation(i, pos, vx, vz) {
    const t = this.track.tangent[i], p = this.track.center[i];
    const dx = pos[0] - p[0], dz = pos[2] - p[2];
    if (Math.abs(dx * t[2] - dz * t[0]) > this.track.width[i] / 2 + .5) return false;
    const along = dx * t[0] + dz * t[2];
    return this.closing(this.geom.cumS[i] + along, vx * t[0] + vz * t[2]);
  }
  state(car) {
    const n = this.track.S;
    if (!Number.isFinite(car.lapProgress)) return false;
    const i = (Math.round(car.lapProgress * n) % n + n) % n;
    return this.atStation(i, car.pos, car.linVel[0], car.linVel[2]);
  }
  live(player, inPits, rivals, world) {
    if (world) {
      for (let i = 0; i < world.states.length; ++i) {
        if (!world.out[i] && this.state(world.states[i])) return true;
      }
      return false;
    }
    if (!rivals?.length) return false;
    if (!inPits && this.state(player)) return true;
    for (const c of rivals) {
      if (!c.retired && !c.wreck && !c.offRoad && c.pitPhase === "track" && this.closing(c.s, c.v)) return true;
    }
    return false;
  }
  replay(car, station) {
    if ((car.flags & 65) || car.gear === 0) return false; // in pit lane, removed or reversing
    const vx = 2 * (car.qx * car.qz + car.qw * car.qy);
    const vz = 1 - 2 * (car.qx * car.qx + car.qy * car.qy);
    return this.atStation(station, car.pos, car.speed * vx, car.speed * vz);
  }
}
