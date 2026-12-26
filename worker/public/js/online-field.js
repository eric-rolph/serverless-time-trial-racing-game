// Render the other seats with the existing local AI fleet. The online
// simulation owns their poses. No second controller runs on these meshes.
export const seatLabel = i => ["Host", "Guest", "AI 1", "AI 2"][i];

export function fleet(ai, count, seat) {
  ai.ensureFleetPool(null, count - 1);
  const meshes = [...ai._meshPool.values()];
  if (meshes.length < count - 1) throw Error("Could not prepare the other cars.");
  return Array.from({ length: count - 1 }, (_, j) => {
    const i = j ? j + 1 : 1 - seat, mesh = meshes[j];
    if (mesh.userData.tagSprite) mesh.userData.tagSprite.visible = false;
    return {
      id: "online" + i, i, mesh, code: seatLabel(i), hexCss: ["#59e1d6", "#ffb34e", "#e898ff"][j],
      voice: { id: "online" + i, draft: 0, pop: 0, lockup: 0 },
    };
  });
}

export function hideFleet(rows) {
  for (const { mesh } of rows) {
    mesh.visible = false;
    if (mesh.userData.tagSprite) mesh.userData.tagSprite.visible = true;
  }
}

export class OnlineField {
  constructor(ai, world, seat) {
    this.world = world;
    this.rows = fleet(ai, world.sims.length, seat);
    this.dots = [];
    this.voices = [];
    this.advance();
  }

  advance() {
    for (const r of this.rows) {
      r.prev = r.state ?? this.world.states[r.i];
      r.state = this.world.states[r.i];
    }
  }

  draw(now, alpha, poseGroup) {
    this.dots.length = 0;
    for (const r of this.rows) {
      const { mesh, i, state } = r;
      mesh.visible = !this.world.out?.[i];
      if (!mesh.visible) continue;
      const sim = this.world.sims[i], input = this.world.inputs?.[i];
      const w = state.wheels[0], speed = state.speed;
      r.pos = state.pos;
      this.dots.push(r);
      poseGroup(mesh, r.prev, state, alpha);
      mesh.userData.setWheelPose?.(w.steer, w.spin, 0, 0, speed);
      mesh.userData.updateTelemetry?.({
        rpm: sim.rpm(), gear: sim.gear(), speed, speedKmh: speed * 3.6,
        throttle: (input?.throttle ?? 0) / 65535, brake: (input?.brake ?? 0) / 65535,
        steerAngle: w.steer, rimAngle: w.steer * 2.4, steer: w.steer / .52,
        drsOpen: sim.drsOpen(), drs: sim.drsOpen() > .5, wetness: 0, latG: 0, lonG: 0,
        timeSec: now * .001, cameraMode: "chase", backfire: 0,
      });
    }
  }

  audio(camera, camVel, right) {
    this.voices.length = 0;
    for (const { voice, i, state, pos } of this.dots) {
      const [vx, vy, vz] = state.linVel, sim = this.world.sims[i], input = this.world.inputs?.[i];
      const dx = pos[0] - camera.x, dy = pos[1] - camera.y, dz = pos[2] - camera.z;
      voice.x = pos[0]; voice.y = pos[1] + .45; voice.z = pos[2];
      voice.dist = Math.max(.2, Math.hypot(dx, dy, dz));
      const closing = ((camVel.x - vx) * dx + (camVel.y - vy) * dy + (camVel.z - vz) * dz) / voice.dist;
      voice.doppler = 343 / (343 - Math.max(-95, Math.min(82, closing)));
      voice.pan = (right.x * dx + right.y * dy + right.z * dz) / voice.dist;
      voice.rpm = sim.rpm(); voice.gear = sim.gear(); voice.speed = state.speed;
      voice.throttle = (input?.throttle ?? 0) / 65535;
      voice.brake = (input?.brake ?? 0) / 65535;
      this.voices.push(voice);
    }
    return this.voices;
  }
}
