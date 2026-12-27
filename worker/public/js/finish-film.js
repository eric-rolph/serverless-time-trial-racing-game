// A short broadcast from the finish line to the garage. All distances
// are in the native circuit frame. No live world or lap recorder is advanced.
import { Vector3, MathUtils } from "../vendor/three.module.js";
import { CAR } from "./car-data.js";
import { FinishRoute } from "./finish-route.js";
import { Welcome } from "./finish-crew.js";

const Y = new Vector3(0, 1, 0);
const { lerp, clamp, radToDeg } = MathUtils;
const ease = x => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); };

// Truck with the driver, cut to a long lens, then a pair of low tracking
// shots. Lateral travel stays above the tarmac and below the start gantry.
const SHOTS = [
  // lateral start/end, height start/end, along start/end, vertical span
  [-2.3, 1.2, 1.2, 2.55, -5.9, -8.3, 3.95],
  [ 3.8, 2.6, 1.1, .72, 24, 6.5, 3.15],
  [ 3.3, 3.8, .48, 1.26, 2.0, -2.0, 3.64],
  [-.6, -2.9, 4.45, 2.3, -8.0, -4.6, 5.6],
  [-3.6, -3.2, 1.52, .63, -1.5, 2.8, 3.66],
  [-2.4, .6, .75, 1.58, 7, 11, 2.95],
];

export class FinishFilm {
  constructor({ track, pit, state, stops, drivers, result, cheer, stands, ground }) {
    this.route = new FinishRoute(track, pit, state, stops?.frame);
    this.side = pit.sideOut;
    this.welcome = new Welcome(this.side, result.level, stops, ground);
    this.stand = stands?.find(s => s.isMain && s.tiers >= 3 && s.columns > 3 && s.fwdOut && s.right);
    this.vector = new Vector3();
    this.result = result;
    this.stops = stops;
    this.drivers = drivers;
    this.cheer = cheer;
    this.time = this.nextCall = 0;
    this.cam = new Vector3();
    this.target = new Vector3();
    this.aim = new Vector3();
    this.cut = true;
    this.shot = "";
    this.gear = Math.max(1, state.gear || 1);
    this.telemetry = { cameraMode: "tv", virtualWheel: true, drs: false };
    this.driver = null;
    this.lastHead = new Vector3();
    this.announced = false;
  }
  get inPits() { return this.time >= this.route.pitTime; }
  get done() { return this.driver?.done || this.time > this.route.duration + 40; }
  toPits() {
    if (this.inPits) return;
    this.time = this.route.pitTime;
    this.nextCall = this.time;
    this.shot = "";
  }
  close() {
    this.welcome.close();
    this.driver?.close();
    if (this.stops?.welcome === this.welcome) {
      this.stops.welcome = null;
      const crew = this.stops.crews[0];
      crew.hide(this.stops.figures);
      crew.settle();
    }
  }
  advance(dt) {
    this.time += dt;
    const route = this.route, state = route.pose(this.time), left = route.duration - this.time;
    this.welcome.clock = -left;
    if (this.stops && (this.inPits || left < 16)) this.stops.welcome = this.welcome;
    if (this.time >= this.nextCall && left > 0) {
      this.cheer("pass", route.at, this.result);
      this.nextCall = this.time + 1.9;
    }
    const v = state.speed, wheelRpm = v * 30 / (Math.PI * CAR.wheelRadius);
    while (this.gear < CAR.gears.length && wheelRpm * CAR.gears[this.gear - 1] > CAR.shiftUpRpm) this.gear++;
    while (this.gear > 1 && wheelRpm * CAR.gears[this.gear - 1] < CAR.shiftDownRpm) this.gear--;
    // Ease into the limiter, wait for a stop, then switch off.
    const t = this.telemetry;
    t.gear = left <= 0 ? 0 : this.gear;
    t.rpm = left < -.6 ? 0 : Math.max(1150, wheelRpm * CAR.gears[this.gear - 1]);
    t.speed = v;
    t.steerAngle = route.steer;
    t.rimAngle = route.steer * 8;
    t.brake = clamp(-route.accel / 11, 0, 1);
    t.throttle = t.brake || v < 1 ? 0 : clamp(.13 + v * .002 + route.accel * .085, 0, .82);
    t.pitLimiter = route.d >= route.entry && v > 1;
    state.tick = Math.max(1, Math.round(this.time * 400));
    state.linVel ??= [0, 0, 0];
    route.forward.toArray(state.linVel);
    for (let k = 0; k < 3; k++) state.linVel[k] *= v;
    return state;
  }
  // Called after the shell, hubs and steering wheel have reached the box.
  frame(dt, model, camera) {
    const r = this.route, side = this.side;
    const stopped = this.time - r.duration;
    if (stopped >= 0 && !this.driver) {
      this.driver = this.drivers.finishDriver({ model, side, ...this.result });
      if (!this.driver) throw Error("Driver unavailable");
      this.cheer("stop", r.at, this.result);
    }
    if (dt > 0 || !this.driver?.phase) this.driver?.update(dt || 1 / 400);
    this.welcome.feet = this.driver?.feet;
    const phase = this.driver?.phase;
    if ((phase === "balaclava off" || this.driver?.landed) && !this.announced) {
      this.welcome.reveal = stopped;
      this.cheer("reveal", r.at, this.result);
      this.announced = true;
    }
    // Frame by the vertical size of the subject, widening on a phone
    // only as far as is necessary to keep its silhouette in view.
    let shot, span, width, followHead = 0;
    this.aim.copy(r.at).addScaledVector(r.up, .57);
    const eye = (x, y, z) => this.cam.copy(r.at).addScaledVector(r.left, x * side)
      .addScaledVector(r.up, y).addScaledVector(r.forward, z);
    if (!this.inPits) {
      const shotT = this.time / 5.65, index = Math.floor(shotT), u = ease(shotT - index);
      shot = "lap" + index;
      const [x, ex, y, ey, z, ez, h] = SHOTS[index % SHOTS.length];
      const along = lerp(z, ez, u);
      r.point(r.d + along, this.cam).addScaledVector(r.left, lerp(x, ex, u)).addScaledVector(r.up, lerp(y, ey, u));
      span = h;
      width = Math.abs(along) > 5 ? 4.1 : 6;
      if (along < -5) this.aim.addScaledVector(r.forward, 1);
    } else if (stopped < -3.8) {
      shot = "entry";
      eye(-.64, 2.45, -7.2);
      this.aim.addScaledVector(r.forward, 1.4);
      span = 4.35; width = 5;
    } else if (stopped < .55) {
      shot = "box";
      const away = r.length - r.d;
      // A planted camera beside the marks, looking up the pit lane.
      this.cam.copy(r.points.at(-1).p).addScaledVector(r.left, -1.02 * side).addScaledVector(r.forward, 5.4);
      this.cam.y += 1.32;
      span = 3.9 + .12 * away; width = 5.5;
    } else if (!this.announced && phase !== "helmet off") {
      const early = stopped < 4.3;
      shot = early ? "cockpit" : stopped < 9.4 ? "leaving" : "wheel";
      if (early) {
        eye(1.22, 1.59, .95);
        this.aim.addScaledVector(Y, .22);
        span = 1.38; width = 1.74;
      } else {
        const u = ease((stopped - 4.3) / 5);
        if (shot === "leaving") eye(.88 - u * 1.54, 1.77, 4.64);
        else eye(1.58, 2.1, -.68);
        span = shot === "leaving" ? 3.1 : 2.34;
        width = shot === "leaving" ? 3.65 : 2;
        followHead = .56;
      }
    } else if (this.stand && this.announced && stopped - this.welcome.reveal < 1.84 && !this.driver.landed) {
      // Cut after the helmet has cleared the head. The paper bag and the
      // detailed head stay out of view until the fire hood is clear too.
      const { base, right, stepD, stepH, fwdOut, L, tiers } = this.stand;
      const u = ease((stopped - this.welcome.reveal) / 1.84);
      const row = Math.min(3, tiers - 1);
      const across = Math.min(5, L * .19) * (this.result.level % 2 ? -1 : 1);
      this.aim.fromArray(base).addScaledVector(this.vector.fromArray(right), across + u * .7)
        .addScaledVector(this.vector.fromArray(fwdOut), stepD * row + .47);
      this.aim.y += (row + 1) * stepH + 1.24;
      this.cam.fromArray(base).addScaledVector(this.vector.fromArray(right), across - 1.4 + u * .9)
        .addScaledVector(this.vector.fromArray(fwdOut), -4.18);
      this.cam.y += 4.74;
      shot = "stands";
      span = 6.38 - .64 * u; width = 4.43;
    } else if (!this.driver.landed && !["ready to jump", "jump"].includes(phase)) {
      shot = "portrait";
      const u = this.announced ? ease((stopped - this.welcome.reveal - .4) / 3.4) : 0;
      eye(2.02, 2.24, .74 + .38 * u);
      span = 1.21 - .685 * u; width = .93 - .53 * u;
      followHead = 1;
      if (phase === "helmet off") { span = 1.32; width = 1.12; }
    } else if (!this.driver.landed || phase === "on the ground") {
      shot = "landing";
      eye(-.58, 1.21, 4.3);
      span = 3.12; width = 3.92;
      this.aim.addScaledVector(r.left, 1.03 * side).addScaledVector(Y, .61);
    } else {
      shot = "welcome";
      eye(.12 + .63 * ease((stopped - 23) / 4), 1.36, 3.79);
      span = 2.7; width = 3.62;
      followHead = .84;
    }
    this.cut = shot !== this.shot;
    this.shot = shot;
    if (followHead) {
      this.lastHead.fromArray(this.driver.head);
      if (shot === "portrait") this.lastHead.y += -.048 + .103 * (this.announced ? ease((stopped - this.welcome.reveal - .4) / 3.4) : 0);
      if (shot === "welcome") this.lastHead.y -= .22;
      this.aim.lerp(this.lastHead, followHead);
    }
    this.target.lerp(this.aim, this.cut || !this.driver ? 1 : 1 - Math.exp(-dt * 9));
    camera.position.copy(this.cam);
    camera.up.copy(Y);
    camera.lookAt(this.target);
    this.focus = this.cam.distanceTo(this.target);
    const view = Math.max(span, width / Math.max(.4, camera.aspect));
    camera.fov = clamp(radToDeg(2 * Math.atan(.5 * view / this.focus)), 6, 91);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  }
}
