// The sale is a single moving item. Both people reach for opposite sides
// of the same world position until the server lets go.
import { armTo, BODY, shoulderAt } from "./crew-space.js";

const mix = (a, b, x) => a + (b - a) * x;
function ease(x) { return x < 0 ? 0 : x > 1 ? 1 : x * x * (3 - 2 * x); }
const aim = new Float64Array(3);
// Leave the buyer's extended fingertips clear of the side lip while
// their wrist turns. Subtract this same travel from the lifted order.
const TRAY_SHIFT = 0.338, TRAY_LIFT = 0.068;

// Solve from the final shoulder, including the shift over the planted foot.
// A hand joining or leaving a task blends at the shoulder, not at the prop.
function palm(a, torso, side, x, y, z, amount, spread = 0.24, px = 0, py = null, pz = 0) {
  if (amount <= 0) return;
  const P = a.fin, f = a.fr, i = side > 0 ? 5 : 8, k = side > 0 ? 18 : 19;
  const lift = P[i], out = P[i + 1], elbow = P[i + 2], twist = P[k];
  shoulderAt(P, side, 0, 0, 0, a.yaw, a.scale, aim);
  for (let j = 0; j < 3; j++) aim[j] = f[torso + 9 + j] + side * BODY.SH_X * f[torso + j] + BODY.SH_Y * f[torso + 3 + j] - aim[j];
  if (py === null) {
    armTo(P, side, aim[0], aim[1], aim[2], a.yaw, a.scale, x, y, z, spread);
  } else {
    offset[0] = side * 0.0775 * Math.cos(a.yaw); offset[1] = 0; offset[2] = -side * 0.0775 * Math.sin(a.yaw);
    for (let n = 0; n < 5; ++n) {
      const ox = offset[0], oy = offset[1], oz = offset[2];
      armTo(P, side, aim[0], aim[1], aim[2], a.yaw, a.scale, x + ox, y + oy, z + oz, spread);
      gripOffset(a, torso, side, px, py, pz, amount);
      if ((ox - offset[0]) ** 2 + (oy - offset[1]) ** 2 + (oz - offset[2]) ** 2 < 0.000004) break;
      if (n > 0) {
        offset[0] = mix(ox, offset[0], 0.72);
        offset[1] = mix(oy, offset[1], 0.72);
        offset[2] = mix(oz, offset[2], 0.72);
      }
    }
  }
  if (amount < 1) {
    P[i] = mix(lift, P[i], amount);
    P[i + 1] = mix(out, P[i + 1], amount);
    P[i + 2] = mix(elbow, P[i + 2], amount);
    P[k] = mix(twist, P[k], amount);
  }
}

// A flat left hand on the counter and a right hand under the tray
// need the same roll. The wrist pivots 49 mm up the forearm from our
// joint. Solve back from that height as the elbow changes underneath.
function brace(a, torso, side, x, pivot, z, spread, turn = 0, clear = pivot) {
  let y = pivot;
  for (let i = 0; i < 4; ++i) {
    palm(a, torso, side, x, mix(y, clear, turn), z, 1, spread);
    forearm(a, torso, side);
    const target = pivot - 0.049 * a.scale * along[1];
    if (Math.abs(target - y) < 0.0002) break;
    y = target;
  }
  const hand = side > 0 ? 0 : 1;
  const roll = normal[0] * along[2] - normal[2] * along[0];
  a.cupWrist[hand * 2] = (1 - turn) * Math.atan2(roll, normal[1]);
  a.cupWrist[hand * 2 + 1] = (1 - turn) * Math.asin(Math.max(-1, Math.min(1, along[1])));
  a.cupWrist[4] |= 1 << hand;
}

// Reaching past the edge is different from holding the bottom of a cup.
// Walkers use a real tray. A short return over the rim avoids a path
// through the wood or the other drinks as the free hand goes for stock.
function trayPose(a, torso, tray, take, away = 0, stand = null, reach = 0) {
  const s = Math.sin(a.yaw), c = Math.cos(a.yaw), h = a.scale;
  const across = stand ? Math.abs(s * stand.rx + c * stand.rz) : 0;
  const turn = ease(across * 1.36);
  // In the raised galley the server ducks in place, still carrying the
  // tray. Lower it with the chest and leave space for the folded elbows.
  const duck = a.anchor?.booth?.truck ? Math.max(0, a.y + 0.93 * h - a.fr[torso + 10]) : 0;
  const level = TRAY_LIFT * ease((away - 0.80) / 0.20) + 0.16 * turn - 0.44 * duck + mix(a.y + 1.075 * h, a.fr[torso + 10] + 0.115 * h, 0.18);
  const support = 1 - ease(reach / 0.76);
  // Slide to the side without drawing the rear lip into the server's
  // chest. Keep both wrists near that rear edge to leave elbow room.
  const dx = 0.084 - 0.069 * support + 0.010 * take + TRAY_SHIFT * away - 0.04 * turn, dz = 0.418 - 0.035 * turn + 0.58 * duck;
  tray.x = a.x + c * dx + s * dz;
  tray.y = level;
  tray.z = a.z - s * dx + c * dz;
  tray.ry = a.yaw;
  tray.placed = true;
  // Shift the remaining palm towards the middle as the other lets go.
  const under = 0.022 + 0.079 * support - 0.087 * away * (1 - take);
  palm(a, torso, 1, tray.x + c * under - s * 0.102, level - 0.070 * h, tray.z - s * under - c * 0.102, 1, -0.16);
  forearm(a, torso, 1);
  const y = normal[2] * along[0] - normal[0] * along[2];
  a.cupWrist[0] = Math.atan2(y, -normal[1]);
  a.cupWrist[1] = -Math.asin(Math.max(-1, Math.min(1, along[1])));
  a.cupWrist[4] = 1;
  tray.y += 0.049 * h * along[1];
  if (take < 1) {
    // Slip out sideways before turning the palm toward the order.
    const slide = ease(reach / 0.58), rotate = ease((reach - 0.34) / 0.66);
    const dxR = mix(-0.128 + 0.014 * turn, -0.286 + 0.105 * take - dx - (0.030 + 0.025 * rotate) * away, slide);
    const dzR = mix(-0.110, -0.133 + 0.158 * take + (0.032 + 0.040 * rotate) * away, slide);
    const x = tray.x + c * dxR + s * dzR, z = tray.z - s * dxR + c * dzR;
    const clear = level + 0.145 * take + 0.051 * Math.sin(Math.PI * take);
    if (rotate === 1) palm(a, torso, -1, x, clear, z, 1, -0.21);
    else brace(a, torso, -1, x, tray.y - 0.0715 * h, z, mix(-0.18, -0.21, slide), rotate, clear);
  }
}

function home(a, head, p, side, sip, toss, hold) {
  // Draw toward the chin on an arc. Only the tip of the straw or the
  // exposed end of the wrap meets the lips. The cup itself clears the chin.
  const yaw = a.yaw, s = Math.sin(yaw), c = Math.cos(yaw);
  const f = a.fr, h = a.scale, up = a.lipY, out = a.lipZ;
  // On the paper wrap use the near edge of the filling. In its local
  // frame the contact point is the vertex halfway up the top quadrant.
  const edge = p.sub ? 0.029 * Math.SQRT1_2 : 0;
  const length = p.sub ? 0.172 + 0.32 * edge - p.bite : 0.205;
  const tilt = -(p.sub ? 0.57 : 0.47) * sip - 0.49 * toss;
  const reach = -Math.sin(tilt) * length + Math.cos(tilt) * edge;
  const lift = Math.cos(tilt) * length + Math.sin(tilt) * edge;
  const booth = a.anchor?.booth;
  // Carry high and to the outside until the customer turns clear
  // of the counter, then lower the arm into the walking pose.
  const base = mix(a.y + 1.027 * h, f[head + 10] - 0.41 * h, 0.32);
  let near = 0, aboveShelf = 0;
  if (booth) {
    const back = Math.hypot(a.x - booth.customer[0], a.z - booth.customer[2]);
    near = (1 - ease(back / 1.16)) * ease(0.5 - 0.52 * Math.cos(a.yaw - booth.yaw));
    aboveShelf = near * Math.max(0, booth.shelf[1] + 0.105 - base);
  }
  const carryY = base + aboveShelf + 0.13 * toss * h;
  const dx = side * (0.166 + 0.055 * toss + (booth?.truck ? -0.015 : 0.053) * near) * h;
  const dz = (0.307 + (booth?.truck ? 0.034 : -0.042) * near + 0.014 * Math.sin(a.gait) * a.tread.walk + 0.117 * Math.sin(sip * Math.PI) + 0.118 * toss) * h;
  const x = mix(a.x + dx * c + dz * s, f[head + 9] + f[head + 3] * up + f[head + 6] * out + s * reach, sip);
  const y = mix(carryY, f[head + 10] + f[head + 4] * up + f[head + 7] * out - lift, sip);
  const z = mix(a.z - dx * s + dz * c, f[head + 11] + f[head + 5] * up + f[head + 8] * out + c * reach, sip);
  p.x = mix(p.x, x, hold);
  p.y = mix(p.y, y, hold);
  p.z = mix(p.z, z, hold);
  p.ry = yaw;
  p.rx = tilt;
  p.placed = true;
}

// The cup axis is the vertical of the curled hand. The opposite palms
// lie tangent to the cylinder. Refine the aim because bending at the wrist
// also moves the centre of the grasp, 90 mm beyond the cuff.
// These are the same shoulder, upper arm and elbow rotations as _rig.
const normal = new Float64Array(3), along = new Float64Array(3);
function forearm(a, torso, side) {
  const P = a.fin, f = a.fr, h = a.scale, i = side > 0 ? 5 : 8;
  const sr = Math.sin(P[i]), cr = Math.cos(P[i]), sa = Math.sin(P[i + 1]), ca = Math.cos(P[i + 1]);
  const twist = P[side > 0 ? 18 : 19], st = Math.sin(twist), ct = Math.cos(twist);
  const se = Math.sin(P[i + 2]), ce = Math.cos(P[i + 2]);
  const x = side * (ca * st * se - sa * ce), v = sa * st * se + ca * ce, w = -ct * se;
  const y = cr * v + sr * w, z = -sr * v + cr * w;
  const u = ca * ct, j = side * (cr * sa * ct + sr * st), k = side * (-sr * sa * ct + cr * st);
  for (let n = 0; n < 3; ++n) {
    const m = torso + n;
    normal[n] = (f[m] * u + f[m + 3] * j + f[m + 6] * k) / h;
    along[n] = (f[m] * x + f[m + 3] * y + f[m + 6] * z) / h;
  }
}

function gripOffset(a, torso, side, px, py, pz, amount) {
  const h = a.scale;
  forearm(a, torso, side);
  const ax = along[1] * pz - along[2] * py, ay = along[2] * px - along[0] * pz, az = along[0] * py - along[1] * px;
  const dot = along[0] * px + along[1] * py + along[2] * pz;
  const length = Math.max(0.1, Math.hypot(ax, ay, az));
  const hand = side > 0 ? 0 : 2;
  const sin = normal[0] * px + normal[1] * py + normal[2] * pz;
  const cos = normal[0] * ax + normal[1] * ay + normal[2] * az;
  a.cupWrist[hand] = amount * Math.atan2(sin, cos);
  a.cupWrist[hand + 1] = -amount * Math.atan2(dot, length);
  const radius = side * 0.0775 * (0.58 + 0.42 * h) / length;
  const pivot = 0.049 * h, grip = 0.090 * h / length;
  offset[0] = radius * ax - pivot * along[0] + grip * (along[0] - px * dot);
  offset[1] = radius * ay - pivot * along[1] + grip * (along[1] - py * dot);
  offset[2] = radius * az - pivot * along[2] + grip * (along[2] - pz * dot);
}
const offset = new Float64Array(3);

function holdItem(a, torso, p, side, amount, back = 0, grip = 0.073, tray = null) {
  if (amount <= 0) return;
  const s = Math.sin(a.yaw), c = Math.cos(a.yaw);
  const px = s * Math.sin(p.rx), py = Math.cos(p.rx), pz = c * Math.sin(p.rx);
  const truckBuyer = a.sale?.counter?.truck && a.sale.buyer === a;
  // Coming up to a high hatch, the receiving fingers pass to the side
  // of the item until there is room to turn in around it.
  const open = truckBuyer ? 0.118 * Math.sin(Math.PI * amount) : 0;
  const x = p.x + grip * px + (side * 0.08 * c - 0.075 * s) * back - open * c;
  const y = p.y + grip * py + (tray ? 0.065 * Math.sin(Math.PI * amount) : 0);
  const z = p.z + grip * pz + (-side * 0.08 * s - 0.075 * c) * back + open * s;
  // Keep the cuff above the raised rim until the item is clear.
  const overRim = tray ? 0.54 * (1 - a.sale.offer) : 0;
  const spread = 0.34 + overRim + Math.min(0.56, Math.abs(p.rx)) + (truckBuyer ? 0.34 * (1 - a.sale.take) : 0);
  palm(a, torso, side, x, y, z, amount, spread, px, py, pz);
}

export function sipMotion(t, seed, food = null) {
  const period = 6.5 + seed * 4.3, time = t - 0.38 - seed * 0.85;
  const phase = time % period;
  if (food) {
    const count = Math.floor(time / period);
    if (count >= 3) return 0;
    // One more bite while the filling is actually against the mouth.
    food.bite = Math.max(food.bite, 0.008 * (count + ease((phase - 0.93) / 0.24)));
  }
  return ease(phase / 0.88) * (1 - ease((phase - (1.31 + seed * 0.47)) / 0.82));
}

export function carryItem(a, torso, head, p, side, sip, toss) {
  home(a, head, p, side, sip, toss, 1);
  holdItem(a, torso, p, side, 1);
}

// A full tub or a paper boat rests upright in the same curled grip.
// Under a misstep the wrist rolls forward instead of lifting to the lips.
export function carrySnack(a, torso, head, p) {
  home(a, head, p, -1, 0, a.toss * .62, 1);
  // Carry the paper sleeve at a slight angle. A full cup stays upright.
  p.rx = .035 * Math.sin(a.gait) * a.tread.walk + .69 * a.toss + (p.sub === 1 ? .245 : 0);
  holdItem(a, torso, p, -1, 1);
}

// The elbow draws back first. That keeps the fingertips off the edge
// as the forearm lifts, then the hand comes forward over the counter.
function clearShelf(a, torso, counter, up, near, seller) {
  if (near <= 0) return;
  const P = a.fin, s = Math.sin(a.yaw), c = Math.cos(a.yaw), h = a.scale;
  const lift = ease(up / 0.60), bend = ease((up - 0.05) / 0.64);
  const rest = -0.126 + 0.035 * Math.sin(a.time * 1.6 + a.seed);
  const twist = counter.truck ? -0.48 : seller ? -0.14 : 0.04;
  P[8] = mix(P[8], mix(rest, counter.truck ? -1.06 : -0.92, lift), near);
  P[9] = mix(P[9], mix(0.15, seller ? 0.51 : 0.30, lift), near);
  P[10] = mix(P[10], mix(0.31, 2.57, bend), near);
  P[19] = mix(P[19], mix(0.18, twist, lift), near);
  // Fold the fingers back while passing the lip. At the high window,
  // keep the elbow folded longer and lift from the shoulder.
  if (counter.truck) {
    const reach = ease((up - 0.58) / 0.42);
    P[8] = mix(P[8], 0.82, reach);
    P[9] = mix(P[9], 0.36, reach);
    P[10] = mix(P[10], 2.57, reach);
    P[19] = mix(P[19], 0.03, reach);
    a.cupWrist[3] = -0.58 * lift * (1 - ease((up - 0.69) / 0.19));
    return;
  }
  a.cupWrist[3] = (seller ? -0.34 : -0.24) * lift * (1 - ease((up - 0.61) / 0.23));
  const reach = ease((up - 0.54) / 0.46);
  const dx = (seller ? 0.345 : 0.217) * h, dz = (seller ? 0.313 : 0.256) * h;
  palm(a, torso, -1, a.x - c * dx + s * dz, counter.shelf[1] + 0.165, a.z + s * dx + c * dz, near * reach, seller ? -0.19 : 0.24);
}

export function counterReady(a, torso, counter, up = 0) {
  // Brace the left hand in one place even as the torso leans in.
  const c = Math.cos(counter.yaw), s = Math.sin(counter.yaw), h = a.scale;
  const dx = (0.243 + 0.041 * a.seed) * h, dz = 0.243 + 0.016 * a.seed;
  const x = counter.staff[0] + c * dx + s * dz, z = counter.staff[2] - s * dx + c * dz;
  brace(a, torso, 1, x, counter.shelf[1] + 0.058 * h, z, -0.20);
  clearShelf(a, torso, counter, up, 1, true);
}

export function counterBuyer(a, torso, counter) {
  const x = a.x - counter.customer[0], z = a.z - counter.customer[2];
  const near = 1 - ease((Math.hypot(x, z) - 0.31) / 0.65);
  if (near <= 0) return;
  const c = Math.cos(a.yaw), s = Math.sin(a.yaw);
  palm(a, torso, 1, a.x + c * 0.215, a.y + 0.77 * a.scale, a.z - s * 0.215, near);
}

export class Sale {
  constructor() {
    this.vendorHand = new Float32Array(5);
    this.customerHand = new Float32Array(5);
  }

  grip(a) {
    const seller = a === this.staff;
    const hand = seller ? this.vendorHand : this.customerHand;
    const closed = seller ? this.pick * (1 - this.release) : this.close;
    hand[0] = 0.11 * (1 - closed);
    hand[1] = 0.05;
    hand[2] = seller && this.tray ? 0.04 + closed * 0.98 : 0.13 + closed * 0.89;
    hand[3] = 0.17 + closed * 0.96;
    hand[4] = -0.16 + closed * 0.48;
    return hand;
  }

  start(staff, buyer, item, tray, counter) {
    this.staff = staff;
    this.buyer = buyer;
    this.item = item;
    this.tray = tray;
    this.counter = counter;
    this.pull = this.pick = this.lift = this.offer = this.release = this.take = this.meet = this.close = 0;
    this.pace = 0.87 + staff.seed * 0.24;
    this.wait = 0.69 + buyer.seed * 0.46;
    this.staffUp = this.buyerUp = 0;
    this.ready = false;
    this.x = this.y = this.z = 0;
    staff.sale = buyer.sale = this;
  }

  // Each step has some overlap with the next. Leave a beat for both
  // grips to close before pulling away or turning back to the stairs.
  update(t) {
    const lead = Math.min(0.68, this.wait * this.pace);
    this.staffUp = Math.min((t + lead) / (0.12 + lead), (3.53 - t) / 0.80);
    // At the raised truck hatch wait for the front lip to slide clear.
    this.buyerUp = (t - (this.counter?.truck ? 0.58 : 0.42)) / 0.80;
    this.pull = ease(t / 0.63);
    this.pick = ease((t - 0.41) / 0.28);
    this.lift = ease((t - 0.74) / 0.60);
    this.offer = ease((t - 1.06) / 0.78);
    // Reach past the moving tray a beat later. Keep the same moment
    // of full contact, leaving both hands together through the release.
    this.meet = this.tray ? ease((t - 1.22) / 0.76) : ease((t - 1.13) / 0.85);
    this.close = ease((t - 1.84) / 0.24);
    this.release = ease((t - 2.29) / 0.52);
    this.take = ease((t - 2.68) / 0.85);
  }

  setHandoff() {
    const a = this.staff, b = this.buyer, truck = this.counter?.truck;
    // Pass just to the open side. Reach down through the truck window
    // so that even the shortest customer's wrist can stay under the food.
    const side = truck ? 0.015 : this.tray ? 0.060 : 0;
    // Keep a little elbow bend for the shorter worker on the deck.
    const pass = truck ? 0.48 - 0.033 * ease((b.scale - a.scale + 0.018) / 0.125) : 0.5;
    this.x = mix(a.x, b.x, pass) - side * Math.cos(a.yaw);
    this.y = truck ? a.y + 0.795 + Math.min(0, b.y + 0.645 - a.y) * 0.36 : mix(a.y, b.y, 0.5) + 1.22;
    this.z = mix(a.z, b.z, pass) + side * Math.sin(a.yaw);
    this.ready = true;
  }

  serve(a, torso) {
    const p = this.item, tray = this.tray, s = Math.sin(a.yaw), c = Math.cos(a.yaw);
    const take = this.pull * (1 - this.release);
    // Let the item clear the lip first, then move the tray aside until
    // the buyer has withdrawn their hand.
    const away = ease((this.lift - 0.24) / 0.76) * (1 - ease((this.take - 0.24) / 0.76));
    if (tray) trayPose(a, torso, tray, take, away, null, this.ready ? this.staffUp * 1.18 : 0);
    else counterReady(a, torso, this.counter, this.staffUp);
    if (p.owner !== a.i) {
      // Finish opening the server's hand while the customer supports the item.
      if (this.release < 1) holdItem(a, torso, p, -1, 1 - this.release, this.release, tray ? 0.098 : 0.073, tray);
      return;
    }
    const shelf = this.counter?.shelf;
    const slot = 0.111 + TRAY_SHIFT * away;
    const x = tray ? tray.x - c * slot + s * 0.007 : shelf[0];
    const y = tray ? tray.y + 0.012 - TRAY_LIFT * ease((away - 0.80) / 0.20) : shelf[1];
    const z = tray ? tray.z + s * slot + c * 0.007 : shelf[2];
    const offer = this.offer;
    p.x = mix(x, this.x, offer);
    p.y = mix(y + (tray ? 0.081 : 0.135) * this.lift, this.y, offer) + 0.030 * Math.sin(offer * Math.PI);
    p.z = mix(z, this.z, offer);
    p.ry = a.yaw;
    p.rx = 0;
    p.placed = true;
    const grip = tray ? 0.098 : 0.073 + 0.027 * (1 - offer);
    holdItem(a, torso, p, -1, tray ? ease((this.pull - 0.55) / 0.45) : this.pull, 1 - this.pull, grip, tray);
  }

  receive(a, torso, head) {
    if (this.counter) {
      const d = this.counter.customer;
      const near = 1 - ease(Math.hypot(a.x - d[0], a.z - d[2]) / 0.84);
      clearShelf(a, torso, this.counter, this.buyerUp, near, false);
    }
    if (!this.ready || this.meet === 0) return;
    const p = this.item;
    if (p.owner === a.i) {
      p.x = this.x; p.y = this.y; p.z = this.z;
      home(a, head, p, -1, 0, 0, this.take);
      p.ry += Math.PI * (1 - this.take);
    }
    // The customer may still be flexing over the ledge when the grip
    // starts. Blend the remaining flex out as the wrist turns upright.
    const bend = this.counter?.truck ? a.cupWrist[3] : 0;
    holdItem(a, torso, p, -1, this.meet, 1 - this.meet);
    a.cupWrist[3] += bend * (1 - this.meet);
  }
}

// standStairs places a half tread in front of every riser. The bottom
// landing is wider to leave room for wheelchairs.
export function aisleFloor(stand, x, z) {
  const depth = (x - stand.ox) * stand.fx + (z - stand.oz) * stand.fz;
  const row = Math.max(0, Math.min(stand.tiers - 1, Math.floor(depth / stand.stepD)));
  const half = row + 1 < stand.tiers && depth >= (row + 1) * stand.stepD - (row === 0 ? 0.30 : 0.34);
  return stand.oy + (row + 1) * stand.stepH + (half ? stand.stepH - 0.192 : 0);
}

// Integrate the centre of the dropped drink. Its graphics origin is at
// the base, so a spin about the origin alone would fling the lid round it.
export function spilledItem(p, dt, stand = null) {
  const h = 0.075, tilt = Math.sin(p.rx), up = Math.cos(p.rx);
  const s = Math.sin(p.ry), c = Math.cos(p.ry);
  p.vy -= 9.81 * dt;
  if (p.still > 0) {
    const flat = Math.round((p.rx - Math.PI * 0.5) / Math.PI) * Math.PI + Math.PI * 0.5;
    p.rx = mix(p.rx, flat, 1 - Math.exp(-12 * dt));
  } else p.rx += p.wx * dt;
  const t = Math.sin(p.rx), u = Math.cos(p.rx);
  p.x += p.vx * dt + h * s * (tilt - t);
  p.y += p.vy * dt + h * (up - u);
  p.z += p.vz * dt + h * c * (tilt - t);
  if (stand) p.floorY = aisleFloor(stand, p.x + h * s * t, p.z + h * c * t);
  const side = Math.abs(t);
  const low = Math.min(-0.033 * side, 0.136 * u - 0.044 * side, 0.205 * u - 0.004 * side);
  if (p.y + low < p.floorY) {
    p.y = p.floorY - low;
    p.vy = p.vy < -1.3 ? -0.21 * p.vy : 0;
    p.vx *= 0.36; p.vz *= 0.36;
    p.still += dt;
    if (p.still > 0.54) p.sim = 3;
  }
}

export { trayPose };
