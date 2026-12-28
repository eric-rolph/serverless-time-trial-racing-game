// The cut moves the team clear of the cockpit. Keep the board and helmet
// on until the driver's weight has settled on the waiting mattress.
import { armTo, inForearm } from "./crew-space.js";
import { AT } from "./driver-figure.js";
import { settleGrip } from "./medical-gloves.js";
import { ease, mix } from "./medical-people.js";

const L = 0, R = 1, HALF_PI = Math.PI / 2;
const DOWN = 0.82, LOWER = 3.16;

// The knee frame turns with the pelvis. Follow the solved leg instead,
// with one palm just above the knee and the other partway down the calf.
function legHold(S, p, side, hand, calf) {
  const i = side * S.at.side > 0 ? L : R;
  const g = hand === L ? 1 : -1, pose = new Float64Array(p.P.length);
  const center = [0, 0, 0], out = [0, 0, 0], origin = [0, 0, 0], axis = [0, 0, 0];
  const tip = [0, 0, 0];
  const local = (point, result) => inForearm(pose, g, p.x, p.y, p.z, p.yaw, p.scale, point, result);
  return () => {
    const leg = S.m.body.limbs[i], end = calf ? leg.ankle : leg.hip;
    for (let j = 0; j < 3; j++) out[j] = mix(leg.kneeAt[j], end[j], calf ? 0.435 : 0.19);
    S.local(out, center);
    // Preview the approach in a scratch pose. An arm coming up from a
    // crouch meets a different part of the leg from one reaching down.
    out[0] = center[0] + side * (calf ? 0.064 : 0.071);
    out[1] = center[1] - 0.020;
    out[2] = center[2];
    pose.set(p.P);
    armTo(pose, g, p.x, p.y, p.z, p.yaw, p.scale, out[0], out[1], out[2], p.hands[hand].twist);
    local(out, origin);
    // When the forearm slopes down the shin, leave room for the thumb
    // on the near edge. Follow the leg angle as the heels come down.
    if (calf) {
      S.local(end, tip);
      for (let j = 0; j < 3; ++j) tip[j] += out[j] - center[j];
      local(tip, axis);
      const length = Math.hypot(axis[0] - origin[0], axis[1] - origin[1], axis[2] - origin[2]) || 1;
      const slope = Math.max(0, (origin[1] - axis[1]) / length);
      center[0] += side * 0.45 * slope * Math.max(0, out[1] - tip[1]);
    }
    // Project the wrist offset onto the horizontal and vertical axes.
    // The bent glove needs about 60 mm toward the elbow and 10 mm
    // back from the fingers. Keep the hold fixed along the bed.
    const reach = calf ? 0.059 : 0.061;
    for (let j = 0; j < 2; ++j) {
      out[j] += 1;
      local(out, axis);
      out[j] -= 1;
      center[j] += p.scale * (reach * (axis[1] - origin[1]) - 0.010 * (axis[2] - origin[2]));
    }
    return center;
  };
}

export function receive(S) {
  const b = S.bedOnGround(2.35, 0.35, 0.292);
  b.on = true;
  b.yaw = 0;
  S.collar = true;
  S.dLie({ awake: true, arms: "in" });

  // Use the tilted mattress as the coordinate frame for the load. Start
  // with flexed knees and a slight incline. Take the heels out and down
  // as the crew settles the board, before releasing either leg.
  S.every(t => {
    const lower = ease((t - DOWN) / LOWER);
    const extend = ease((t - 0.24) / 3.38);
    const y = mix(0.756, 0.194, lower);
    S.dHips(AT.OTHER, [0, y, 0.018], 0, -HALF_PI + mix(0.22, 0.045, extend), 0, 0);
    S.dBend(0.015, 0, 0, 0);
    for (const i of [L, R]) {
      const s = i === L ? 1 : -1;
      S.dFoot(i, AT.OTHER, [s * 0.105, y - mix(0.113, 0.079, extend), mix(0.786, 0.982, extend)], 0, 0, {
        pitch: -HALF_PI + mix(0.68, 0.16, extend),
        roll: -s * mix(0.06, 0.26, extend), knee: [s * 0.16, 0.1, 1],
      });
    }
  });

  // Same jobs and same side of the board as during the lift. Only the
  // doctor's arm signal and the settling of the load are on the beat.
  const squat = (p, duration, bend, width) => {
    // Keep both soles under the load. The normal kneeling pose takes
    // one knee to the ground, moving a bearer away from the handhold.
    p.pose("SQUAT", duration, { SB: bend, HL: 1.14, HR: 1.14, KL: 2.035, KR: 2.035, HA: width });
    // Lowering the board loads both boots just as lifting it does.
    // Keep the ground anchors through the crouch, including on a bank.
    p.liftingBed = true;
    p.kneel = 0;
  };
  // Start with soft knees and the ankles slightly ahead of the hips,
  // leaving enough range to lower the board without tipping onto the toes.
  const stance = { HL: .17, KL: .14, HR: .16, KR: .14 };
  const head = S.on(AT.HEAD, 0, 0.045, 0.105);
  const aid = S.who("aid", "MEDIC", 0);
  aid.at(b.x, b.z - 1.30, 0).pose("STAND", 0, { ...stance, SB: 0.48, HA: 0.16 })
    .both(S.on(AT.HEAD, 0.158, 0.067, 0.008), S.on(AT.HEAD, -0.158, 0.067, 0.008), 0, "FLAT")
    .look(head);
  S.do(0.65, () => squat(aid, 3.37, 0.84, 0.21));

  const bearers = [];
  for (const s of [1, -1]) {
    const forward = s === 1 ? L : R, rear = 1 - forward;
    const high = s === 1 ? S.who("f1", "FIRE") : S.who("m4");
    const low = S.who(s === 1 ? "m1" : "m2");
    const grip = y => S.on(AT.CHEST, s * 0.253, y, -0.125);
    bearers.push({ high, forward, rear, near: S.on(AT.CHEST, s * 0.237, -0.12, -0.12),
      far: S.on(AT.CHEST, s * 0.237, 0.10, -0.12) });
    const knee = legHold(S, low, s, rear, false);
    const calf = legHold(S, low, s, forward, true);
    const stagger = s === 1 ? 0 : 0.09;
    high.at(b.x + s * 0.75, b.z - 0.29, -s * HALF_PI)
      .pose("STAND", 0, { ...stance, SB: 0.48, HA: 0.16 })
      .hand(forward, grip(-0.12), 0, "GRIP").hand(rear, grip(0.10), 0, "GRIP").look(head);
    low.at(b.x + s * 0.78, b.z + 0.50, -s * HALF_PI)
      .pose("STAND", 0, { ...stance, SB: 0.43, HA: 0.14 })
      .hand(forward, calf, 0, "SUPPORT").hand(rear, knee, 0, "SUPPORT").look(S.on(s === 1 ? AT.KNEE_L : AT.KNEE_R, 0, 0, 0));
    S.do(0.51 + stagger, () => high.look(grip(0.08)));
    S.do(0.69 + stagger, () => squat(high, LOWER + 0.12, 0.95, 0.22));
    S.do(0.82 + stagger, () => squat(low, LOWER, 0.85, 0.20));
    S.do(4.13 + stagger, () => low.hand(forward, S.onBed(s * 0.39, 0.21, 0.68), 0.64, "OPEN"));
    S.do(4.29 + stagger, () => high.hand(rear, S.onBed(s * 0.42, 0.22, -0.48), 0.63, "OPEN").look(head));
  }
  const doc = S.who("doc", "MEDIC", 1);
  doc.at(b.x + 1.25, b.z - 1.13, -0.96).pose("STAND", 0, { HA: 0.12 })
    .hand(R, S.onBed(0.64, 1.01, -0.89), 0, "OPEN").look(head);
  S.do(0.56, () => doc.hand(R, S.onBed(0.72, 0.55, -0.92), 2.53, "OPEN"));
  S.do(1.6, () => doc.look(S.on(AT.PELVIS, 0, 0, 0.12)));
  S.do(3.24, () => doc.hand(R, null, 1.34).look(head));

  // Keep the bars on the curled side of the gloves through the squat.
  // Ease off as the rear fingers open and the weight reaches the bed.
  const lowerGrip = { roll: 1.38, turn: 0.22 }, upperGrip = { roll: 1.55, turn: 0.37 };
  const support = (actor, torso) => {
    for (const b of bearers) {
      if (actor !== b.high.actor) continue;
      const back = b.high.hands[b.rear];
      const hold = back.shape === "GRIP" ? 1 : 1 - ease(back.t * 1.6);
      settleGrip(actor, torso, S._i(b.forward), S.world(...b.near()), 1, lowerGrip);
      if (hold > 0) settleGrip(actor, torso, S._i(b.rear), S.world(...b.far()), hold, upperGrip);
      return;
    }
  };
  return {
    support, d: 5.14, board: true, steadyHands: true, swing: 0.25,
    see: [head, S.on(AT.CHEST, 0, 0, 0.16)],
    cams: [
      { from: [b.x + 0.64, 4.09, b.z + 6.1], to: [b.x + 0.24, 3.68, b.z + 5.8], at: [b.x, 0.80, b.z], fov: 22 },
      { from: [b.x - 0.87, 4.41, b.z + 6.1], to: [b.x - 0.48, 4.08, b.z + 5.68], at: [b.x, 0.80, b.z], fov: 22 },
      // The head and chest must stay between the bearers for the whole descent.
      { from: [b.x + 0.22, 5.8, b.z + 4.6], to: [b.x - 0.15, 5.35, b.z + 4.2], at: [b.x, 0.80, b.z], fov: 25 },
      { from: [b.x - 0.30, 6.8, b.z + 3.2], to: [b.x + 0.1, 6.45, b.z + 3.04], at: [b.x, 0.80, b.z], fov: 26 },
    ],
  };
}
