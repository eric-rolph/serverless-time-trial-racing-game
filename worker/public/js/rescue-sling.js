/**
 * The four sling legs terminate in two lifting bars. Each bar has a handle
 * at either end, so a worker on the accessible side can seat both pins.
 * All dimensions are in metres in the same car axes as CrewSpace.
 */
import { armTo, CAR_RIDE } from "./crew-space.js";

const ramp = (a, b, t) => {
  const x = Math.max(0, Math.min(1, (t - a) / (b - a)));
  return x * x * (3 - 2 * x);
};
const UP = 0.16, HALF_GRIP = 0.146;
const CATCH = 0.68, CHECK = 2.10, AWAY = 2.46, DONE = 2.98;
const hand = new Float64Array(12);

export class SlingBar {
  constructor(T, front) {
    this.front = front;
    this.z = front ? 0.95 : -0.50;
    this.height = front ? 0.56 : 0.96; // above the tub and the roll hoop
    this.eye = front ? 0.24 : 0.15;
    this.pin = front ? 0.27 : 0.62;
    this.centre = new T.Vector3();
    this.rotation = new T.Quaternion();
    this.point = new T.Vector3();
    this.left = new T.Vector3();
    this.right = new T.Vector3();
    this.reset();
  }
  reset() {
    this.t = 0; this.worker = -1; this.side = 0;
    this.width = this.front ? 0.83 : 0.68;
    this.miss = this.contact = this.offsetL = this.offsetR = 0;
  }
  get secured() { return this.t >= CHECK; }
  get released() { return this.t >= DONE; }

  /** A raised wheel can be level with the wrists. Extend the bar before
   * booking the stance so even the inside of a glove clears the tyre. */
  fit(rot) {
    const pitch = Math.abs(2 * (rot.w * rot.x - rot.y * rot.z));
    this.width += ramp(0.10, 0.31, pitch) * (this.front ? 0.30 : 0.47);
  }

  /** An adjustable handle on each end accommodates a bank, or a car with
   * its nose in the air. Set it while the crane is still overhead. */
  adjust(scene, space, ground, out) {
    for (let s = -1; s <= 1; s += 2) {
      space.toWorld(scene.index, s * (this.width + 0.54), this.height, this.z, out);
      const h = out[1] - ground(out[0], out[2]);
      const up = Math.max(0.84, Math.min(1.31, h)) - h;
      if (s > 0) this.offsetL = up; else this.offsetR = up;
    }
  }

  /** The same transform drives the webbing, steelwork and palm targets.
   * Folded bars nest below the hook on the moving truck. The last 16 cm
   * of descent and the pin stroke belong to the handler, not the boom. */
  place(ring, yaw, spread, seat, pos, rot, player, unpin = 0) {
    const guide = ramp(0.88, 1.49, this.t) * (1 - unpin);
    const lock = ramp(1.52, 1.91, this.t) * (1 - unpin);
    const pull = ramp(1.91, 2.04, this.t) - ramp(2.04, 2.22, this.t);
    this.rotation.set(0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2));
    const drop = (this.front ? 0.22 : 0.11) + (this.front ? 1.02 : 0.74) * spread;
    this.centre.set(0, -drop, this.z * spread).applyQuaternion(this.rotation).add(ring);
    const rise = UP * (1 - guide), ride = player ? 0 : CAR_RIDE;
    this.point.set(0, this.height, this.z).applyQuaternion(rot).add(pos);
    this.point.y += ride + rise;
    this.centre.lerp(this.point, seat);
    this.rotation.slerp(rot, seat);
    this.span = 0.35 + (this.width - 0.35) * spread;
    this.handle = this.span + 0.088 * (1 - lock) + 0.014 * pull;
    this.depth = 0.05 + (this.height - this.pin + ride - 0.05) * lock;
    this.extension = seat * (1 - ramp(AWAY, DONE, this.t));
    this.target(1, this.left);
    this.target(-1, this.right);
  }

  target(side, out) {
    out.set(this.side * this.handle, 0, this.side * side * HALF_GRIP).applyQuaternion(this.rotation).add(this.centre);
    out.y += this.extension * (this.side > 0 ? this.offsetL : this.offsetR);
    return out;
  }

  /** Reach forward with the elbows out, lower the crossbar, push its
   * handle in and tug once to check it. Withdraw both hands before turning.
   * The worker's left hand faces the nose on one side and the tail on the other. */
  work(c, cast, dt) {
    const p = c.P, u = this.t, sx = Math.sin(c.yaw), cz = Math.cos(c.yaw);
    const ready = ramp(0, 0.55, u), retract = ramp(AWAY, DONE, u), reach = ready * (1 - retract);
    // Bank and damage change the grip height relative to the boots. Bend
    // the knees progressively rather than asking a straight arm to stretch.
    const height = (Math.min(this.left.y, this.right.y) - c.py) / c.scale;
    const low = ramp(1.26, 0.58, height), lock = ramp(1.52, 1.91, u);
    p.fill(0);
    p[0] = 0.09 + reach * (0.21 + 0.32 * low + 0.10 * lock);
    p[3] = 0.15 + 0.13 * low * reach;
    p[11] = p[13] = 0.08 + reach * (0.08 + 0.59 * low);
    p[12] = p[14] = 1.9 * p[11];
    let miss = 0, gap = 0;
    for (let i = 0; i < 2; i++) {
      const k = i ? -1 : 1, grip = i ? this.right : this.left;
      const x = c.px + (sx * 0.24 + cz * k * 0.205) * c.scale;
      const y = c.py + 1.05 * c.scale, z = c.pz + (cz * 0.24 - sx * k * 0.205) * c.scale;
      miss = Math.max(miss, armTo(p, k, c.px, c.py, c.pz, c.yaw, c.scale,
        x + reach * (grip.x - x), y + reach * (grip.y - y) + 0.26 * reach * (1 - reach), z + reach * (grip.z - z), 0.44));
      if (cast.castHand?.(c.h, i ? "R" : "L", hand)) {
        const d = Math.hypot(hand[9] - grip.x, hand[10] - grip.y, hand[11] - grip.z);
        // A culled actor can still have the frame from inside the cab.
        if (d < 0.9) gap = Math.max(gap, d);
      }
    }
    this.miss = miss; this.contact = gap;
    cast.castPose?.(c.h, p, u < 0.18 ? 0.17 : 0);
    const fingers = u < CATCH || u >= AWAY ? "OPEN" : "GRIP";
    if (c.slingHands !== fingers) { c.slingHands = fingers; cast.castHands?.(c.h, fingers); }
    c.act = ""; c.hold = 1;
    // Let the hands catch up before lowering the pins or declaring a lock.
    if (u < CATCH || u >= CHECK || (miss < 0.035 && gap < 0.065)) this.t += dt;
  }
}

/** The two steel bars, their sliding grips and high visibility collars
 * share one draw. Reuse the instance buffer, even in two incident scenes. */
export class SlingHardware {
  constructor(T, scenes) {
    const mesh = this.mesh = new T.InstancedMesh(new T.BoxGeometry(), new T.MeshStandardMaterial({ roughness: 0.54, metalness: 0.32 }), scenes * 2 * 13);
    this.position = new T.Vector3(); this.size = new T.Vector3(); this.matrix = new T.Matrix4(); this.vertical = new T.Quaternion();
    mesh.name = "Recovery lifting bars"; mesh.frustumCulled = false; mesh.castShadow = true;
    mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);
    const colour = new T.Color();
    for (let i = 0; i < mesh.count; i++) {
      const part = i % 13;
      mesh.setColorAt(i, colour.setHex(!part ? 0x384655 : [0xf4ad21, 0x253342, 0xa5b2be, 0xef4d1b, 0xffc237, 0x758493][(part - 1) % 6]));
    }
    mesh.count = 0; mesh.visible = false;
  }
  piece(bar, x, y, z, w, h, d, offset = 0, vertical = false) {
    this.position.set(x, y, z).applyQuaternion(bar.rotation).add(bar.centre);
    this.position.y += offset;
    this.mesh.setMatrixAt(this.mesh.count++, this.matrix.compose(this.position, vertical ? this.vertical : bar.rotation, this.size.set(w, h, d)));
  }
  draw(bar) {
    this.piece(bar, 0, 0, 0, 2 * (bar.span - 0.11), 0.065, 0.08);
    for (let s = -1; s <= 1; s += 2) {
      this.piece(bar, s * bar.eye, 0, 0, 0.072, 0.098, 0.105);
      this.piece(bar, s * bar.eye, -bar.depth / 2, 0, 0.048, bar.depth, 0.048);
      this.piece(bar, s * (bar.handle + bar.span - 0.15) / 2, 0, 0, bar.handle - bar.span + 0.15, 0.035, 0.035);
      const off = bar.extension * (s > 0 ? bar.offsetL : bar.offsetR);
      this.piece(bar, s * bar.handle, 0, 0, 0.033, 0.033, 0.385, off);
      this.piece(bar, s * (bar.span - 0.14), 0, 0, 0.06, 0.076, 0.09);
      this.piece(bar, s * bar.handle, 0, 0, 0.03, Math.abs(off) + 0.01, 0.03, off / 2, true);
    }
  }
}
