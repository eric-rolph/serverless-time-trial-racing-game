/**
 * medical-scenes.js — the shots of every rescue: who does what, when, and where the camera stands. Told for a car whose
 * driver leaves it to the left: x to the left, z ahead, metres, y above the ground; rescue-medical.js mirrors it if needed.
 *
 * How it goes was taken from published extrication guidelines and from watching: one person speaks to him and holds the head
 * from the first touch to the last belt, wheel and head surround come off, the collar goes on, he comes up in line on a short
 * board with handles, he is carried feet first and loaded head first, and the screens go up before anything else when it is bad.
 */
import { AT } from "./driver-figure.js";
import { supportPalm } from "./medical-gloves.js";
import { receive } from "./medical-transfer.js";
import { POSES, clamp, ease, mix } from "./medical-people.js";

export const VAN = Object.freeze({ PICKUP: 0, MEDICAL: 1, TRUCK: 2, AMBULANCE: 3 });
const PI = Math.PI, L = 0, R = 1;                    // hands
const HALO_Y = 1.075, HALO = HALO_Y - 0.30, POD = 0.30; // top of the halo over the ground and in the axes of the car, top of the side box behind the seat in those of the car
const TO_CAR = -PI / 2;                              // he stands on the left of the car and looks at it
const line = (T, t) => { let i = 0; while (i < T.length - 2 && T[i + 1][0] <= t) i++; const a = T[i], b = T[i + 1], u = ease(clamp((t - a[0]) / (b[0] - a[0]), 0, 1)); return a.slice(1).map((v, k) => mix(v, b[k + 1], u)); };

// ================================================================ parts that several scenes share
/** On his knees on the side box behind the seat, both hands on the helmet. */
function holdsHead(S, p, { z = -0.60, SB = 0.50, againstRest = false } = {}) {
  const o = S.onCar(0.64, POD, z)();
  p.at(o[0], o[2], -0.24);
  p.up = o[1] - S.ground(o[0], o[2]);
  p.onCar = true;
  // On the seated driver the near hand needs to clear the headrest.
  const near = againstRest ? S.on(AT.HEAD, 0.170, 0.120, 0.048) : S.on(AT.HEAD, 0.170, 0.080, 0.0);
  p.pose("HEELS", 0, { SY: -0.30, SR: 0.10, SB })
    .both(near, S.on(AT.HEAD, 0.095, 0.145, 0.085), 0, "FLAT")
    .look(S.on(AT.HEAD, 0, 0.12, 0.1));
  return p;
}
const watch = (S) => S.bone("head");
// What he says hurts is what injury.js names
const CANNOT = { neck: "I can't... my neck.", back: "I can't... my back.", pelvis: "I can't... my hip.", foot: "I can't... my legs.", leg: "I can't... my legs.", arm: "I can't... my arm.", chest: "I can't... it hurts to breathe.", belly: "I can't... it hurts to breathe." };
const PAIN = { head: "Not really. My head.", neck: "My neck.", chest: "My ribs. It hurts to breathe.", back: "My back.", belly: "My stomach.", pelvis: "My hip.", hand: "My hand.", arm: "My arm. It's broken.", foot: "My foot. I can't stand on it.", leg: "My leg. I can't stand on it.", skin: "It burns." };
const SORE = { head: "Bit of a headache. I'm fine.", neck: "Stiff neck. I'm fine.", back: "My back's sore. I'm fine.", hand: "My hand's sore. I'm fine.", arm: "My arm's sore. I'm fine.", foot: "My foot's sore. I'm fine.", leg: "My knee's sore. I'm fine." };
const FIRST = { bleeding: "Press here. Hard. We'll get you out.", cooling: "Water on that. Then we get you out.", splint: "We splint it first. Then slowly out." };
/** What he says hurts: the part injury.js names, else what can be seen. */
const pain = (k) => PAIN[k.dizzy ? "head" : k.part] ?? (k.leg ? PAIN.leg : k.arm ? PAIN.arm : "My ribs.");

// The usual approach fans out towards the front of the car. Close to a
// wall that can put somebody on the other side, even if the destination
// itself is clear. Check the whole walk, including the delayed extinguisher.
// Try a narrower approach along the wall before routing people individually.
function approaches(S, high) {
  const usual = [
    [[6.2, 4.4], ...(high ? [[2.6, 1.6], [1.95, 1.05]] : [[2.2, 0.9], [1.36, 0.42]])],
    [[7.4, -2.6], [2.9, -1.9], [2.0, -1.5]],
    [[8.8, 6.4], [3.9, 3.7], [3.1, 3.2]],
    [[10.5, 2.6], ...(high ? [[4.4, 1.1], [3.15, 0.70]] : [[3.6, 2.05], [2.40, 1.62]])],
  ];
  const cost = routes => {
    let closed = 0;
    for (let i = 0; i < routes.length; i++) {
      const radius = i < 2 ? 0.34 : 0.58;
      let x = 1.55, z = 0; // the working side of the cockpit
      for (let j = routes[i].length - 1; j >= 0; j--) {
        const [X, Z] = routes[i][j];
        if (!S.stands(X, Z, radius) || S._open(x, z, X, Z, j === routes[i].length - 1 ? 0.28 : radius) >= 0) closed++;
        x = X; z = Z;
      }
    }
    return closed;
  };
  // The route planner can shorten a clear approach when only its
  // distant start is blocked. Change formation for a blocked work area.
  // The extinguisher carrier waits on camera before setting off, so
  // their starting place must be accessible too.
  const close = usual.map((route, i) => i === 2 ? route : route.slice(1));
  if (cost(close) === 0) return usual;
  let best = usual, score = cost(usual);
  if (score === 0) return best;
  for (const angle of [0, -0.24, 0.24, -0.5, 0.5, -0.76, 0.76, -1.0, 1.0]) {
    const c = Math.cos(angle), s = Math.sin(angle);
    // Keep the four stopping places separate, even on a steeply
    // angled approach. Bend the walk outside the working area.
    const arc = (x, z) => [3.4 + c * (x - 3.4) - s * z, s * (x - 3.4) + c * z];
    const next = [
      [arc(6.9, 0.38), [2.85, 0.38], usual[0][2]],
      [arc(7.9, -1.82), arc(3.45, -1.82), usual[1][2]],
      [arc(8.8, -0.38), arc(5.1, -0.38), [high ? 3.92 : 3.35, -0.38]],
      [arc(10.4, 1.05), arc(4.2, 1.05), high ? [3.1, 0.88] : [2.45, 0.95]],
    ];
    const penalty = cost(next);
    if (penalty < score) { best = next; score = penalty; }
    if (!score) break;
  }
  // Between a wreck and a long barrier the shortest unobstructed
  // run can be along the car instead. Approach from the nose and
  // tail in pairs. The two carrying equipment stop one pace behind.
  if (score) for (const lane of [1.9, 1.55, 1.3, 2.35]) {
    const next = [
      [[lane, 5.3], [1.68, 2.80], usual[0][2]],
      [[lane, -5.9], [1.80, -3.10], usual[1][2]],
      [[lane, -8.20], [1.90, -5.1], [2.06, -3.46]],
      [[lane, 7.15], [1.63, 3.86], [1.86, high ? 2.40 : 1.92]],
    ];
    const penalty = cost(next);
    if (penalty < score) { best = next; score = penalty; }
    if (!score) break;
  }
  return best;
}

// ================================================================ he is there, and somebody comes
function arrive(S, k) {
  const awake = k.kind !== "unconscious" && k.kind !== "lost", carried = k.kind === "carried";
  S.dSeat({ awake });
  const m1 = S.who("m1"), m2 = S.who("m2"), m3 = S.who("m3"), doc = S.who("doc", "MEDIC", 1);
  // he
  if (awake) {
    const bad = k.arm === 1 ? 0 : 1, good = 1 - bad; // the arm on this side is raised unless it is the broken one
    S.do(0.5, () => { S.m.nod(1, 0.12, 1.2); });
    if (!carried) {
      S.do(1.1, () => { for (let i = 0; i < 2; i++) if (k.arm !== (S.at.side > 0 ? i + 1 : 2 - i)) S.dHand(i, AT.CAR, [i ? -0.30 : 0.30, 0.752, 0.12], [i ? 0.6 : -0.6, 0.2, 0.8], [0, -1, 0], 0.7, { grip: "bar" }); S.m.sLean.v += 0.3; });
      S.do(2.1, () => { S.m.neckOff[1] = 0.055; S.m.neckOff[2] = 0.05; S.dBend(0.42, 0.06, 0, 0.6); });            // he tries
      S.do(2.9, () => { S.m.neckOff[1] = 0; S.m.neckOff[2] = -0.012; S.dBend(0.20, -0.05, 0, 0.45); S.m.sNod.v -= 0.8; S.m.air.to(1, 0.5); }); // and sinks back
      S.do(3.5, () => { S.actor.lap(0.8); S.m.shake(1.5, 0.18, 1.6); S.say("driver", k.leg ? "I can't get out. My leg." : k.arm ? "I need a hand here. My arm's gone." : "I'm okay... give me a second."); });
      if (k.leg) S.do(4.6, () => S.dHand(good, AT.CAR, [0.09, 0.32, 0.42], [-0.1, -0.35, 0.9], [0, -0.9, -0.3], 0.7, { grip: "soft" }));
      if (k.arm) S.do(3.9, () => { const b = S.at.side > 0 ? k.arm - 1 : 2 - k.arm; S.dHand(1 - b, AT.CHEST, [b ? -0.10 : 0.10, -0.02, 0.19], [b ? -0.9 : 0.9, -0.1, 0.2], [0, 0, -1], 0.7, { grip: "hold" }); });
    } else {
      S.do(0.8, () => { S.dHand(good, AT.CAR, [good ? -0.17 : 0.17, 0.84, 0.10], [0, 1, 0.1], [0, 0, 1], 1.5, { grip: "open" }); });
      S.do(2.9, () => { S.actor.lap(1.1); S.m.neckOff[2] = -0.012; });
      S.do(3.4, () => S.say("driver", CANNOT[k.part] ?? (k.trapped ? "I'm stuck. My legs." : "I can't... my back.")));
    }
  }
  // they
  const high = !!S._hangs(), [first, signal, fire, aid] = approaches(S, high);
  m1.at(...first[0]).pose("STAND", 0).walk(3.3, first.slice(1), TO_CAR).going().look(watch(S));
  if (high) m1.onEnd = () => { m1.pose("CALL", 0.78).look(watch(S)); S.say("marshal", "Nobody under it. We pull it back first."); };
  else m1.onEnd = () => {
    // Brace on the front quadrant of the halo. Keep a clear line of
    // sight to the helmet while the other hand finds the cockpit rim.
    m1.hand(L, S.onCar(0.251, 0.776, 0.428), 0.66, "RAIL", 0.21).look(watch(S));
    S.do(S.t + 0.10, () => m1.pose("LEAN_FAR", 0.9, { SB: 0.55 }));
    S.do(S.t + 0.45, () => m1.hand(R, S.onCar(0.42, 0.46, 0.0), 0.8, "LAY"));
    if (awake) S.say("marshal", "Stay still. The doctor is coming.");
  };
  m2.at(...signal[0]).pose("STAND", 0).walk(3.0, signal.slice(1), 0.9).going().look(watch(S));
  m2.onEnd = () => {
    // Signal the people running up, then turn back to the driver's helmet.
    m2.pose("CALL", 0.75 + 0.09 * (m2.seed % 1)).look(S.put(aid[0][0], 1.55, aid[0][1]));
    S.do(S.t + 2.2, () => m2.pose("STAND", 0.78).look(watch(S)).walk(1.5, [high ? [2.3, -1.9] : [1.16, -0.42]], TO_CAR));
  };
  m3.at(...fire[0], Math.atan2(fire[1][0] - fire[0][0], fire[1][1] - fire[0][1])).pose("CARRY", 0);
  // Let the first marshal pass before following with the extinguisher.
  const delay = Math.hypot(fire[0][0] - aid[0][0], fire[0][1] - aid[0][1]) < 3.4 ? 1.04 : 0.6;
  S.do(delay, () => m3.walk(2.6, fire.slice(1), -2.2)); S.prop(m3, "EXTINGUISHER"); m3.look(S.put(0, 0.7, -1.2));
  m3.onEnd = () => m3.pose("EASY", 0.7);
  doc.at(...aid[0]).pose("STAND", 0).walk(2.7, aid.slice(1), -2.2).going(); S.prop(doc, "BAG"); doc.look(watch(S));
  return { d: 7.6, front: true, see: [watch(S), [0.95, 1.1, 0.46]], cams: [
    { from: [-4.6, 2.3, 9.4], to: [-3.7, 2.05, 7.4], at: [0.25, 0.92, 0.15], fov: 33, fovTo: 19 },
    { from: [3.6, 2.3, 9.8], to: [2.9, 2.05, 7.8], at: [0.15, 0.92, 0.1], fov: 33, fovTo: 19 },
    { from: [-8.4, 2.3, 4.0], to: [-6.7, 2.05, 3.2], at: [0.25, 0.92, 0.1], fov: 33, fovTo: 20 } ] };
}

/** The wheel is off and the doctor speaks to him. stay: he is told not to move, somebody holds his head. */
function talk(S, k) {
  const stay = k.kind === "carried";
  S.dSeat({ bare: true }); if (!stay) S.m.belts.to(1, 0);
  const doc = S.who("doc", "MEDIC", 1), m1 = S.who("m1"), m2 = S.who("m2"), m3 = S.who("m3"), aid = S.who("aid", "MEDIC", 0);
  // facing the car from this side, the left hand is the one farther ahead; from the other side it is the right one
  doc.at(1.06, 0.34, TO_CAR).pose("KNEE", 0, { SB: 0.42 }).hand(L, S.onCar(0.65, 0.46, 0.42), 0, "LAY").hand(R, S.onCar(0.56, 0.41, 0.10), 0, "LAY").look(watch(S));
  S.kitSet("BAG", 1.62, S.ground(1.62, 1.05), 1.05, 0.9, 0.72);
  if (stay) holdsHead(S, aid, { againstRest: true });
  else { aid.at(0.92, -0.185, TO_CAR - 0.085).pose("LEAN_FAR", 0).hand(R, S.on(AT.CHEST, 0.165, 0.105, 0.08), 0, "FLAT").hand(L, S.onCar(0.34, HALO, -0.02), 0).look(watch(S)); }
  // the wheel goes from hand to hand and out of the way
  const w = S.m.props.wheel; w.on = true;
  // With a rail directly behind the second marshal, make room for
  // both upper arms by taking the wheel from a little farther out.
  const receiveX = !S.stands(-0.92, -0.06, 0.40) && S.stands(-1.26, 0.62, 0.34) ? -1.26 : -1.11;
  m1.at(receiveX, 0.62, PI / 2 + 0.25).pose("LEAN", 0).hand(R, () => wheelRim(S, m1, 1), 0).hand(L, () => wheelRim(S, m1, -1), 0).look(S.put(-0.4, 1.0, 0.5));
  S.wheelAt = [-0.36, 1.10, 0.56]; S.every((t) => { const p = line([[0, -0.36, 1.10, 0.56], [0.4, -0.36, 1.10, 0.56], [1.8, -0.92, 1.12, 0.68], [2.4, -0.92, 1.12, 0.68]], t); if (t < 1.9) S.wheelAt = p; else { const y = m1.yaw, s = Math.sin(y), c = Math.cos(y); S.wheelAt = [m1.x + s * 0.36, m1.y + 1.08, m1.z + c * 0.36]; } showWheel(S, t < 1.9 ? PI / 2 + 0.25 : m1.yaw); });
  if (!S.stands(-1.62, 0.62, 0.50)) { m1.shown = false; w.on = false; } // something stands there: he has carried it off already
  S.do(0.5, () => m1.walk(0.45, [[-1.48, 0.70]], PI / 2 + 0.25, true).pose("STAND", 1.2, { SB: 0.05 }));
  S.do(2.0, () => m1.walk(1.0, [[-1.95, 0.1], [-2.3, -1.5], [-2.2, -2.6]], 0.6));
  // the others
  m2.at(-0.92, -0.06, PI / 2).pose("LEAN_FAR", 0).hand(R, S.onCar(-0.32, HALO, 0.20), 0).hand(L, S.on(AT.CHEST, -0.18, 0.12, 0.05), 0, "FLAT").look(watch(S));
  S.do(3.2, () => { m2.hand(L, S.onCar(-0.57, 0.41, -0.15), 0.8, "LAY"); });
  m3.at(2.7, 2.3, -2.2).pose("EASY", 0).look(S.put(0, 0.8, 0)); S.prop(m3, "EXTINGUISHER");
  // he
  if (stay) { S.actor.lap(0); S.do(0.9, () => S.say("doctor", "Don't move your head. We have you.")); S.do(4.2, () => S.say("driver", "Okay.")); S.do(4.4, () => S.m.eyes.to(0.6, 0.6)); }
  else {
    S.do(0.6, () => S.dLook(AT.CAR, 1.0, 0.62, 0.34, 4)); S.do(0.9, () => S.say("doctor", k.dizzy ? "Do you know where you are?" : "Where does it hurt?"));
    S.do(2.6, () => { if (k.dizzy) S.m.shake(1.5, 0.16, 1.5); else S.m.nod(2, 0.12, 1.1); });
    S.do(3.4, () => S.say("driver", pain(k)));
    S.do(5.6, () => S.say("doctor", FIRST[k.first] ?? "We'll get you out. Slowly."));
    S.do(5.0, () => { S.m.belts.to(0, 0.6); aid.hand(L, S.on(AT.CHEST, 0.12, 0.06, 0.155), 0.9, "WORK"); });
  }
  S.do(3.4, () => doc.hand(R, S.onCar(0.42, 0.485, 0.10), 0.9, "LAY")); // from his knees he gets no farther than the edge of the cockpit
  return { d: 8.4, front: true, see: [watch(S), [0.9, 1.15, 0.34]], cams: [
    { from: [-4.3, 1.95, 6.4], to: [-3.9, 1.9, 6.0], at: [0.22, 0.93, 0.02], fov: 20 },
    { from: [-6.6, 1.95, 2.4], to: [-6.2, 1.9, 2.2], at: [0.22, 0.93, 0.05], fov: 20 },
    { from: [1.4, 2.0, 8.4], to: [1.3, 1.95, 8.0], at: [0.2, 0.93, 0.0], fov: 20 } ] };
}
const _rim = [0, 0, 0];
function showWheel(S, yaw) {
  const w = S.m.props.wheel, p = S.world(...S.wheelAt), h = S.worldYaw(yaw + PI) * 0.5, sy = Math.sin(h), cy = Math.cos(h), sp = Math.sin(0.35), cp = Math.cos(0.35);
  w.f = AT.WORLD; w.p[0] = p[0]; w.p[1] = p[1]; w.p[2] = p[2]; w.q[0] = cy * sp; w.q[1] = sy * cp; w.q[2] = -sy * sp; w.q[3] = cy * cp; S.wheelYaw = yaw;
}
function wheelRim(S, p, s) { const y = S.wheelYaw ?? p.yaw, r = 0.145; _rim[0] = S.wheelAt[0] - Math.cos(y) * r * s; _rim[1] = S.wheelAt[1]; _rim[2] = S.wheelAt[2] + Math.sin(y) * r * s; return _rim; }

// ================================================================ the stretcher
/** Collar on, a short board behind his back: five people bring him up in line, straight, without a jerk. */
function lift(S, k) {
  const awake = k.kind === "carried", m = S.m;
  const quick = k.quick || !awake && !k.trapped, q = quick ? 0.68 : 1; // nobody waits for a board when he does not answer
  S.dSeat({ bare: true, awake, hands: "chest" }); S.collar = !quick;
  m.alert.to(0, 0); m.lookFree(6);
  // Cross the wrists while the shoulders are still below the lip.
  // Aim the elbows down the rib cage rather than out over the hoop.
  S.do(0.52 * q, () => {
    for (let i = 0; i < 2; ++i) {
      const s = i ? -1 : 1;
      S.dHand(i, AT.CHEST, [-s * 0.028, i ? 0.053 : -0.01, i ? 0.163 : 0.176],
        [-s * 0.94, 0.19, -0.05], [0, -0.1, -1], 0.94 * q,
        { grip: "soft", pole: [s * 0.018, -1, 0.23] });
    }
  });
  const head = S.who("aid", "MEDIC", 0), a = S.who("m1"), b = S.who("m2"), c = S.who("f1", "FIRE"), e = S.who("m4"), doc = S.who("doc", "MEDIC", 1);
  // Make room for the feet before the second lift. Both knees pass
  // between the side rails. The boots stay behind the front crossbar
  // until their soles clear it, then swing forward over the nose.
  S.do(1.5 * q, () => { m.tuck.to(0, 2.6); m.anchor.to(0, 2.2); m.body.tight = false; });
  S.every((t) => {
    const u = t / q;
    // Open the medic's bent knee as the shoulder bearer takes the load.
    // Both gloves must stay on the helmet, so turn from the hip, then
    // unwind as that leg straightens. Scale both phases with the lift.
    head.openKnee = 0.50 * ease((u - 3.8) / 1.32) * (1 - ease((u - 5.9) / 1.2));
    if (u < 1.5) return;
    const lift = ease((u - 1.6) / 2.8), rise = ease((u - 4.4) / 2.6);
    const height = 0.25 + 0.37 * lift + 0.365 * rise;
    const x = 0.05 * ease((u - 7.2) / 1.85);
    S.dHips(AT.CAR, [x, height, 0.13 - 0.15 * lift - 0.01 * rise], 0,
      -0.95 + 0.23 * lift + 0.02 * rise, 0, 0);
    S.dBend(mix(0.25, quick ? 0.22 : 0.16, ease((u - 1.5) / 3)), 0, 0, 0);
    const align = ease((u - 1.72) / 1.8), retract = ease((u - 1.89) / 2.32);
    const clear = ease((u - 6.90) / 1.65);
    const arch = ease((u - 4.42) / 2.75);
    for (let i = 0; i < 2; i++) {
      const s = i ? -1 : 1;
      S.dFoot(i, AT.CAR, [
        x + s * (0.085 - 0.01 * align + 0.02 * clear),
        0.172 - 0.034 * retract + 0.688 * arch - 0.018 * clear,
        0.828 - 0.485 * retract + 0.042 * arch + 0.191 * clear,
      ], 0, 0, {
        pitch: -0.55 + 0.49 * retract - 0.12 * arch + 0.26 * clear,
        knee: [s * mix(1.4, 0.058, align), 1, 0.4 + 0.91 * align],
      });
    }
  });
  // Near palm high on the helmet until it clears the headrest. Move
  // the second glove over the crown before cupping the far side.
  holdsHead(S, head, { z: -0.76, SB: 0.72, againstRest: true });
  head.hand(L, S.on(AT.HEAD, 0.128, 0.151, -0.009), 0, "FLAT");
  // Allow extra room for the different head angle on a rapid lift.
  const crown = quick ? S.on(AT.HEAD, 0.024, 0.268, 0.052) : S.on(AT.HEAD, 0.024, 0.263, 0.044);
  head.hand(R, crown, 0, "FLAT", 0.72);
  S.do(2.0 * q, () => head.pose("HEELS", 1.2 * q, { SY: -0.36, SR: 0.10, SB: 0.24 }));
  S.do(3.05 * q, () => head.hand(L, S.on(AT.HEAD, 0.137, 0.080, 0.016), 0.64 * q, "FLAT"));
  S.do(3.69 * q, () => head.hand(R, S.on(AT.HEAD, -0.094, 0.243, 0.050), 0.61 * q, "FLAT"));
  S.do(4.30 * q, () => head.hand(R, S.on(AT.HEAD, -0.174, 0.117, 0.022), 0.72 * q, "FLAT"));
  S.do(4.0 * q, () => head.pose("KNEE", 1.1 * q,
    { SB: 0.16, SY: -0.42, SR: 0.10, HL: -0.04, KL: 1.55, HR: 1.10, KR: 1.80 }));
  S.do(5.1 * q, () => head.pose("STAND", 1.8 * q, { SB: 0.14, SY: -0.42, SR: 0.10 }));
  // the vest has handles at the shoulders and at the hips; the knees come within reach only when he is half-way up
  // Each has his place along the car and holds what lies before it: the hand nearer the tail behind, the other one in front of it. The hips stay at the car, only the back comes up.
  // Two begin at his shoulders, under the halo; one hand after the other comes out and takes him again from above. Hips and knees come within reach only then: the two in front wait for them with their hands on the halo.
  const man = (p, x, z, behind, before) => {
    const s = x > 0 ? 1 : -1, r = s > 0 ? R : L, f = 1 - r, front = z > 0.2, out = dz => S.onCar(s * 0.461, 0.925, z + dz); p.at(x, z, -s * PI / 2).pose("LEAN_FAR", 0, { SB: front ? 0.60 : 1.02 }).look(S.on(AT.CHEST, 0, 0.1, 0.1));
    if (front) {
      p.hand(r, S.onCar(s * 0.49, 0.445, 0.236), 0, "LAY").hand(f, S.onCar(s * 0.205, HALO + 0.01, 0.50), 0);
      S.do(4.48 * q, () => p.hand(r, S.onCar(s * 0.524, 0.777, 0.127), 0.97 * q, "OPEN"));
      S.do(5.45 * q, () => p.hand(r, behind(s), 1.42 * q)); S.do(5.32 * q, () => p.hand(f, before(s), 1.33 * q));
    } else {
      p.hand(r, S.on(AT.CHEST, s * 0.16, 0.17, 0.0), 0).hand(f, S.on(AT.CHEST, s * 0.15, 0.13, 0.10), 0);
      // Take the load in shifts. Draw the rear hand back outside the
      // cockpit, then come over the rail to the upper strap.
      const start = 1.83 + (s > 0 ? 0 : 0.16);
      S.do(start * q, () => p.hand(r, out(-0.16), 0.89 * q, "OPEN"));
      S.do((start + 0.89) * q, () => p.hand(r, behind(s), 0.89 * q));
      S.do((start + 1.07) * q, () => p.hand(f, out(0.12), 0.97 * q, "OPEN"));
      S.do((start + 2.80) * q, () => p.hand(f, before(s), 1.36 * q));
    }
    S.do(2.2 * q, () => p.pose("LEAN_FAR", 2.4 * q, { SB: 0.78 })); S.do(4.8 * q, () => p.pose("LEAN_FAR", 2.2 * q, { SB: front ? 0.42 : 0.30 }));
  };
  const knee = s => S.on(s > 0 ? AT.KNEE_L : AT.KNEE_R, s * 0.076, -0.156, -0.098);
  const low = s => quick ? S.on(AT.PELVIS, s * 0.197, 0.01, 0.094) : onBoard(S, s * 0.255, -0.371, -0.106);
  const mid = s => quick ? S.on(AT.CHEST, s * 0.195, -0.032, 0.089) : onBoard(S, s * 0.255, -0.05);
  // Centre both hands on the top handles. The bearer next to the medic
  // stands a little farther toward the feet to leave room at the helmet.
  const high = s => quick ? S.on(AT.CHEST, s * 0.198, 0.117, 0.021) : onBoard(S, s * 0.255, 0.10);
  for (const [p, s] of [[a, 1], [b, -1]]) man(p, s * 0.90, 0.53, low, knee);
  for (const [p, s] of [[c, 1], [e, -1]]) man(p, s * 0.90, s > 0 && !quick ? 0 : -0.05, high, mid);
  doc.at(1.75, 1.15, -2.4).pose("STAND", 0, { SB: 0.12 }).hand(R, S.put(1.35, 1.12, 0.85), 0, "OPEN").look(S.on(AT.CHEST, 0, 0.1, 0.1));
  S.do(quick ? 0.4 : 1.0, () => S.say("doctor", quick ? (k.bleeds ? "He's bleeding. Out, now." : "He can't wait. Out, now.") : "On my count. Three, two, one, up.")); S.do(1.2 * q, () => doc.hand(R, S.put(1.34, 1.24, 0.80), 1.0, "OPEN")); S.do(4.4 * q, () => doc.hand(R, S.put(1.32, 1.32, 0.78), 2.0 * q, "OPEN"));
  S.do(7.2 * q, () => doc.hand(R, null, 0.9));
  if (awake) S.do(5.2, () => S.m.eyes.to(0.35, 0.5));
  return { d: quick ? 7.0 : 9.4, board: !quick, steadyHands: true, front: true, later: k.trapped ? "Twenty minutes later" : "", then: awake ? null : (side, e) => wall(S, ["s1", "s2", "s3"], 0, -0.3, 2.9, 3.1, e, true), see: [watch(S), [0, 1.35, 0.1]], cams: [
    { from: [1.5, 2.25, 8.8], to: [1.2, 2.15, 8.2], at: [0.05, 1.10, 0.1], fov: 21 },
    { from: [-2.2, 2.25, 8.6], to: [-1.9, 2.15, 8.0], at: [0.05, 1.10, 0.1], fov: 21 },
    { from: [3.6, 2.5, 7.6], to: [3.3, 2.4, 7.0], at: [0.05, 1.10, 0.1], fov: 22 } ] };
}
/** The short board goes with his back: a place on it, in the axes of the chest. */
function onBoard(S, x, y, z = -0.13) { return S.on(AT.CHEST, x, y, z); }

const HANDS_AT = 0.76; // where the bearers hold the rail, before and behind the middle
function bearer(S, p, sx, sz, faces = 1) {
  const b = S.bed; p.at(b.x + sx * 0.535, b.z + sz * HANDS_AT, faces > 0 ? 0 : PI);
  const inner = (sx * faces > 0) ? R : L; p.hand(inner, S.onBed(sx * 0.290, -0.050, sz * HANDS_AT), 0, "GRIP"); p.inner = inner;
  return p;
}
/** On the ground beside the car: the last belt, a word, and four take hold and stand up together. */
function strapped(S, k) {
  const b = S.bed, awake = k.kind === "carried"; Object.assign(S.bedOnGround(2.35, 0.35, 0.292), { on: true, yaw: 0, cover: true, blocks: true });
  S.collar = true; S.dLie({ face: true, awake, arms: "in" });
  const doc = S.who("doc", "MEDIC", 1), aid = S.who("aid", "MEDIC", 0), a = S.who("m1"), c = S.who("m2"), e = S.who("f1", "FIRE"), f = S.who("m4");
  const four = [[a, 1, 1], [c, -1, 1], [e, 1, -1], [f, -1, -1]];
  for (const [p, x, z] of four) {
    p.liftingBed = true;
    bearer(S, p, x, z).pose("SQUAT", 0, {
      SB: 0.60, HP: -0.1, LR: 1.05, LE: 0.75, RR: 1.05, RE: 0.75,
    }).look(S.onBed(0, 0.2, -0.3));
    p.z -= 0.075;
  }
  doc.at(b.x + 0.12, b.z - 1.52, 0).pose("KNEES", 0, { SB: 0.42 }).both(S.on(AT.HEAD, 0.12, 0.05, 0.02), S.on(AT.HEAD, -0.12, 0.05, 0.02), 0, "FLAT").look(S.on(AT.HEAD, 0, 0.05, 0.1));
  // The crew mirrors with the scene, but the buckle stays on the same
  // side of the blanket. Kneel at the waist, clear of the head bearer.
  const buckle = 0.095 * S.at.side;
  aid.at(b.x + 0.93 + buckle, b.z + 0.20, TO_CAR).pose("KNEE", 0, { SB: 0.55 })
    .both(S.onBed(buckle + 0.045, 0.27, 0.17), S.onBed(buckle - 0.045, 0.27, 0.15), 0, "WORK").look(S.onBed(buckle, 0.27, 0.16));
  S.kitSet("BAG", b.x + 1.25, S.ground(b.x + 1.25, b.z - 0.75), b.z - 0.75, 1.2, 0.72);
  S.do(0.8, () => S.say("doctor", awake ? "You're doing fine. Off we go." : "Pulse is there. Let's go."));
  if (awake) { S.do(1.4, () => S.dLook(AT.CHEST, 0.15, 0.5, 0.35, 3, 0.35)); S.do(2.4, () => S.m.eyes.to(0.3, 0.3)); S.do(3.1, () => S.m.eyes.to(1, 0.3)); }
  // Draw both hands off the buckle before stepping away. Walking
  // while still down on one knee pulls the hands through the straps.
  S.do(2.06, () => aid.hand(R, S.onBed(0.43, 0.34, 0.10), 0.56, "OPEN"));
  S.do(2.19, () => aid.hand(L, S.onBed(0.47, 0.34, 0.28), 0.58, "OPEN"));
  S.do(2.4, () => { doc.letGo(0.6).pose("STAND", 1.4); });
  S.do(2.78, () => aid.letGo(0.9).pose("STAND", 1.24));
  S.do(3.77, () => aid.walk(0.8, [[b.x + 1.42, b.z + 0.10]], TO_CAR, true));
  S.do(3.4, () => S.say("marshal", "Ready. Lift."));
  const y0 = b.y, r0 = b.roll, p0 = b.pitch; S.every((t) => { const u = ease((t - 3.9) / 2.3); b.roll = mix(r0, r0 * 0.35, u); b.pitch = mix(p0, p0 * 0.8, u); b.y = mix(y0, y0 + 0.553, ease((t - 3.9) / 2.3)); });
  // Keep knees soft and lean in over the handle as the hips come forward.
  S.do(3.85, () => {
    for (const [p, x] of four) p.pose("CARRY", 2.35, {
      SR: -x * 0.065, HL: 0.29, KL: 0.49, HR: 0.22, KR: 0.42,
    });
  });
  S.do(6.6, () => { for (const p of [a, c, e, f]) p.look(S.put(b.x, 1.3, b.z + 9)); });
  return { d: 7.4, steadyHands: true, see: [S.onBed(0, 0.25, -0.75), S.onBed(0, 0.6, 0)], cams: [
    { from: [b.x - 2.6, 2.15, b.z + 7.4], to: [b.x - 2.3, 2.05, b.z + 6.9], at: [b.x, 0.62, b.z - 0.1], fov: 24 },
    { from: [b.x + 3.2, 2.15, b.z + 7.2], to: [b.x + 2.9, 2.05, b.z + 6.7], at: [b.x, 0.62, b.z - 0.1], fov: 24 },
    { from: [b.x + 6.5, 2.1, b.z + 3.0], to: [b.x + 6.1, 2.0, b.z + 2.8], at: [b.x, 0.62, b.z - 0.1], fov: 24 } ] };
}
/** The same way for a stretcher, with room for four and nothing in it: along the car, away from what it hit. */
function lane(S, x0, z0, len) {
  let best = null, most = -99;
  const test = (a, x, z, cost) => {
    const s = Math.sin(a), c = Math.cos(a); let r = -2.6;
    for (; r < len + 2.0; r += 0.5) { let ok = true; for (const w of [0, -0.85, 0.85]) { const X = x + s * r + c * w, Z = z + c * r - s * w; if (!S.stands(X, Z, 0.35) || S._inWreck(X, Z, 0.30)) { ok = false; break; } } if (!ok) break; }
    const go = Math.min(len, r - 0.5 - 1.75), v = go - cost; if (v > most) { most = v; best = { x, z, a, len: Math.max(1.5, go) }; }
  };
  for (const a of [0, 0.35, -0.35, 0.7, 1.1, PI, PI - 0.4, PI + 0.4, 1.57, 2.3]) for (const dx of [0, 0.8, 1.8, 2.8]) test(a, x0 + dx, z0, Math.abs(a) * 0.5 + dx * 0.2);
  // where cars and barriers stand close: any straight way from anywhere around the car
  if (best.len < 5.5) for (let k = -7; k <= 8; k++) for (const x of [2.6, 4.2, 6.0, -2.8, -4.4]) for (const z of [-3.6, -1.2, 1.2, 3.6]) test(k * PI / 8, x, z, 0.8 + Math.abs(k) * 0.1 + (x < 0 ? 0.8 : 0) + Math.abs(x) * 0.1);
  return best;
}
/** Four bearers in step, the doctor beside him with a hand on his shoulder. */
function carry(S, k) {
  const b = S.bed, awake = k.kind === "carried", W = lane(S, 2.6, 0.9, 8.2), v = 1.02;
  // the lane becomes the z axis, so that everybody can walk straight on
  const o = S.world(W.x, 0, W.z), side = S.at.side; S._setFrame(o[0], S.at.oy, o[2], S.at.yaw + W.a * side, side);
  Object.assign(b, { on: true, x: 0, z: 0, y: S.ground(0, 0) + 0.845, yaw: 0, cover: true, blocks: true }); S.collar = true; S.dLie({ face: true, awake });
  const doc = S.who("doc", "MEDIC", 1), aid = S.who("aid", "MEDIC", 0), a = S.who("m1"), c = S.who("m2"), e = S.who("f1", "FIRE"), f = S.who("m4");
  const four = [[a, 1, 1], [c, -1, 1], [e, 1, -1], [f, -1, -1]];
  for (const [p, x, z] of four) { bearer(S, p, x, z).pose("CARRY", 0, { SR: x * -0.05 }).walk(v, [[p.x, p.z + W.len + 6]]).going(); p.gait = x * z > 0 ? 0.1 : 0.6; p.look(z > 0 ? S.put(x * 0.4, 1.35, 16) : S.onBed(x * 0.3, 0.5, 1.6)); }
  doc.at(1.02, -0.42, 0).pose("STAND", 0, { SY: 0.30, SB: 0.12 }).walk(v, [[1.02, W.len + 6]]).going(); doc.gait = 0.35; doc.hand(R, S.on(AT.CHEST, 0.19, 0.17, 0.04), 0, "FLAT").look(S.on(AT.HEAD, 0, 0.05, 0.1));
  aid.at(-0.9, -2.3, 0).pose("STAND", 0).walk(v, [[-0.9, W.len + 4]]).going(); aid.gait = 0.8; S.prop(aid, "BAG");
  S.every(() => { b.z = (a.z + e.z) / 2; b.y = S.ground(b.x, b.z) * 0.5 + (S.ground(0, a.z) + S.ground(0, e.z)) * 0.25 + 0.845 + 0.007 * Math.cos(a.gait * PI * 4); b.pitch = -Math.atan2(S.ground(0, a.z) - S.ground(0, e.z), 1.6) * 0.8; });
  if (awake && k.thumb) {
    const i = k.arm === (S.at.side > 0 ? 2 : 1) ? 0 : 1; // the sound arm
    S.do(2.2, () => S.dHand(i, AT.CHEST, [i ? -0.23 : 0.23, 0.10, 0.44], [i ? 0.95 : -0.95, 0.1, 0.25], [0, 1, 0.1], 1.0, { grip: "thumb", pole: [i ? -0.8 : 0.8, -0.8, -0.2] }));
    S.do(5.6, () => S.dArmsIn(1.1, true)); S.do(3.2, () => S.crowd._stats && (S.clap = true));
  }
  if (awake) { S.do(1.0, () => S.dLook(AT.CHEST, 0.3, 0.5, 0.4, 2, 0.35)); S.do(5.0, () => S.dLook(AT.CHEST, 0, 0.4, 1.0, 2, 0.3)); }
  const way = Math.min(8.4 * v, W.len), far = way + 7.4;
  for (const p of [a, c, e, f, doc, aid]) { p.beside = true; p.way[1] = p.z + way + 0.3; }
  return { d: way / v, see: [S.onBed(0, 0.25, -0.75)], end: [0, 1.1, way], cams: [
    { from: [2.3, 1.95, far], at: () => [b.x + 0.05, b.y + 0.12, b.z], fov: 25 },
    { from: [-2.6, 1.95, far - 0.4], at: () => [b.x, b.y + 0.12, b.z], fov: 25 },
    { from: [7.2, 1.95, way * 0.75 + 1.5], at: () => [b.x, b.y + 0.12, b.z], fov: 26 },
    { from: [-7.2, 1.95, way * 0.75 + 1.5], at: () => [b.x, b.y + 0.12, b.z], fov: 26 } ] };
}
/** Head first through the back doors and onto the bed inside; somebody takes the head end in there. Then the doors are shut. */
function load(S, k) {
  const v = S.arrive(VAN.AMBULANCE), awake = k.kind === "carried", b = S.bed;
  if (!v) return { d: 0 };
  S.atVehicle(v); S.van = v; v.tail = true; v.doors[2] = v.doors[3] = v.doorT[2] = v.doorT[3] = 1;
  const back = -v.spec.L / 2, X = -0.20, z0 = back - 0.62, z1 = back + 1.42, top = 1.245; // the bed in the car stands left of its middle, its top at 1.12
  Object.assign(b, { on: true, x: X, z: z0, y: top - 0.10, yaw: PI, cover: true, blocks: true }); S.collar = true; S.dLie({ face: true, awake });
  const doc = S.who("doc", "MEDIC", 1), aid = S.who("aid", "MEDIC", 0), a = S.who("m1"), c = S.who("m2"), e = S.who("f1", "FIRE"), f = S.who("m4");
  const push = (t) => mix(z0, z1, ease((t - 0.9) / 4.0));
  S.every((t) => { b.z = push(t); b.y = mix(top - 0.10, top, ease(t / 1.1)); });
  // two push at the foot end
  for (const [p, x] of [[a, 1], [c, -1]]) {
    const near = x > 0 ? R : L; // the hand towards the bed
    p.at(X + x * 0.40, z0 - 1.36, x * -0.12).pose("STAND", 0, { SB: 0.12 }).hand(near, S.onBed(-x * 0.285, -0.055, 1.17), 0).hand(1 - near, S.onBed(-x * 0.285, -0.055, 0.90), 0).look(S.onBed(0, 0.2, 0));
    S.do(0.9, () => p.walk(0.66, [[X + x * 0.36, back - 0.48]], x * -0.10)); S.do(2.6, () => p.pose("STAND", 1.2, { SB: 0.26 }));
    S.do(1.9, () => p.hand(1 - near, null, 0.8)); S.do(4.8, () => p.letGo(0.6).pose("STAND", 0.8)); S.do(5.0, () => p.walk(0.9, [[x > 0 ? 0.36 : -0.48, back - 1.66]], x * -0.1, true));
  }
  // two guide it at the sill, let go and take the doors
  for (const [p, x] of [[e, 1], [f, -1]]) {
    const near = x > 0 ? R : L;
    p.at(X + x * 0.66, back - 0.62, x * -0.5).pose("STAND", 0, { SB: 0.08 }).hand(near, S.onBed(-x * 0.285, -0.055, -0.10), 0).look(S.onBed(0, 0.2, -0.4));
    S.do(1.3, () => p.hand(near, S.onBed(-x * 0.285, -0.055, 0.15), 0.8)); S.do(2.1, () => p.hand(near, null, 0.6)); S.do(2.15, () => p.walk(0.9, [[x * 1.62, back - 1.14]], x * -0.5, true)); // out of the way of the two who come after
  }
  aid.at(X + 0.78, z1 + 0.22, -PI / 2); aid.up = 0.655; aid.pose("STAND", 0, { SB: 0.34, HP: -0.1 }).look(S.on(AT.HEAD, 0, 0.05, 0.1));
  S.do(2.6, () => aid.hand(L, S.onBed(-0.285, -0.055, -0.80), 1.0)); S.do(3.4, () => aid.hand(R, S.onBed(-0.285, -0.055, -0.35), 1.0)); S.do(5.6, () => aid.hand(R, S.on(AT.CHEST, -0.14, 0.13, 0.08), 0.9, "FLAT"));
  doc.at(2.35, back - 1.3, -0.9).pose("EASY", 0).look(S.onBed(0, 0.3, -0.5)); doc.shown = false; // on the other side than the camera
  // The doors: each takes his leaf by the edge, stands outside the round it sweeps and walks after it; at the end his palm is on its outer side. They move as fast as he brings them round.
  S.every((t) => { v.doors[2] = v.doors[3] = v.doorT[2] = v.doorT[3] = 1 - clamp((t - 6.0) / 1.7, 0, 1); });
  const edge = (p, x) => {
    const o = [0, 0, 0], k = x * S.at.side > 0 ? 7 : 8, h = v.pivots[k], w = Math.abs(h[0]) + 0.01, a = Math.sign(h[0]); // on the leaf as it hangs there, the vehicle may stand on a slope
    return () => {
      const d = v.doors[k - 5], u = ease(clamp((d - 0.20) / 0.30, 0, 1)), r = w + mix(-0.17, 0.08, u), X = h[0] - a * r, Y = clamp(p.y + 1.22, 0.8, 2.1), Z = h[2] - mix(0.17, 0.05, u), m = v.bones[k].matrixWorld.elements;
      o[0] = m[0] * X + m[4] * Y + m[8] * Z + m[12]; o[1] = m[1] * X + m[5] * Y + m[9] * Z + m[13]; o[2] = m[2] * X + m[6] * Y + m[10] * Z + m[14]; return S.local(o, o);
    };
  };
  S.do(5.3, () => { for (const [p, x] of [[e, 1], [f, -1]]) p.hand(x > 0 ? L : R, edge(p, x), 0.6, "FLAT").look(edge(p, x)); });
  S.do(6.15, () => { for (const [p, x] of [[e, 1], [f, -1]]) p.walk(1.10, [[x * 1.28, back - 1.24], [x * 0.50, back - 0.64]], x * -0.15); });
  S.do(8.0, () => { e.letGo(0.6); f.letGo(0.6); });
  return { d: 8.7, swing: 0.5, then: (side) => { doc.at(side * -2.1, back - 1.25, side * 0.95); doc.late = true; }, see: [S.put(X, 1.6, back - 0.7), S.put(0.2, 1.2, back - 1.5), S.onBed(0, 0.30, 0.42)], cams: [
    { from: [4.6, 2.25, back - 6.4], to: [4.2, 2.15, back - 5.9], at: [-0.1, 1.22, back - 0.5], fov: 27 },
    { from: [-4.6, 2.25, back - 6.4], to: [-4.2, 2.15, back - 5.9], at: [-0.1, 1.22, back - 0.5], fov: 27 },
    { from: [2.6, 2.3, back - 7.8], to: [2.4, 2.2, back - 7.3], at: [-0.1, 1.22, back - 0.5], fov: 26 },
    { from: [-2.6, 2.3, back - 7.8], to: [-2.4, 2.2, back - 7.3], at: [-0.1, 1.22, back - 0.5], fov: 26 } ] };
}
/** Two knocks on the door, and it drives off. Those who stay behind look after it. */
function leaves(S, k) {
  const v = S.van ?? S.arrive(VAN.AMBULANCE); S.hidden = true; S.bed.on = false;
  if (!v) return { d: 0 };
  S.clearRoad(v); S.atVehicle(v); v.doors.fill(0); v.doorT.fill(0);
  const back = -v.spec.L / 2, a = S.who("m1"), c = S.who("m2"), e = S.who("f1", "FIRE"), f = S.who("m4"), aid = S.who("aid", "MEDIC", 0);
  a.at(0.55, back - 0.46, 0).pose("STAND", 0).hand(R, S.put(0.42, 1.42, back - 0.19), 0, "FLAT").look(S.put(0, 1.5, back)); S.do(0.35, () => a.hand(R, S.put(0.42, 1.44, back - 0.36), 0.16, "FLAT")); S.do(0.55, () => a.hand(R, S.put(0.42, 1.42, back - 0.19), 0.12, "FLAT")); S.do(0.75, () => a.hand(R, S.put(0.42, 1.44, back - 0.36), 0.16, "FLAT")); S.do(0.93, () => a.hand(R, S.put(0.42, 1.42, back - 0.19), 0.12, "FLAT"));
  S.do(1.15, () => { a.letGo(0.7).walk(0.8, [[0.75, back - 1.3]], 0, true); S.depart(v); });
  const after = () => { const p = S.leaving ?? v, o = [0, 0, 0]; return S.local([p.x, p.y + 1.4, p.z], o); };
  c.at(-0.9, back - 1.5, 0.2).pose("HIPS", 0).look(after); e.at(1.75, back - 1.7, -0.3).pose("EASY", 0).look(after); f.at(-1.75, back - 0.9, 0.5).pose("STAND", 0).look(after); aid.at(0.1, back - 2.3, 0).pose("STAND", 0).look(after);
  S.do(3.4, () => { if (k.kind === "carried") { e.pose("CLAP", 0.5); S.every((t) => { const q = 0.5 + 0.5 * Math.sin(t * 9.5); e.a1[7] = 1.12 + 0.22 * q; e.a1[10] = 1.12 + 0.22 * q; }); } });
  return { d: 7.6, see: [S.put(0.4, 1.4, back - 1.2), S.put(0.9, 1.4, back - 0.4)], cams: [
    { from: [4.6, 2.0, back - 7.8], at: () => { const p = after(); return [mix(0.2, p[0], 0.35), 1.25, mix(back - 0.9, p[2], 0.28)]; }, fov: 30 },
    { from: [-4.6, 2.0, back - 7.8], at: () => { const p = after(); return [mix(-0.2, p[0], 0.35), 1.25, mix(back - 0.9, p[2], 0.28)]; }, fov: 30 },
    { from: [0.6, 2.2, back - 9.5], at: () => { const p = after(); return [mix(0, p[0], 0.35), 1.25, mix(back - 0.9, p[2], 0.28)]; }, fov: 28 } ] };
}

// ================================================================ helped out
// Take the forearm at two separated points, one near the wrist and
// one under the elbow. Follow the solved joints as the driver turns.
function forearmSupport(S, i, fraction, bad = -1) {
  const a = [0, 0, 0], b = [0, 0, 0];
  return () => {
    const l = S.m.body.limbs[S._i(i)];
    S.local(l.elbow, a);
    S.local(l.wrist, b);
    // An injured wrist stays against the suit. One palm supports the
    // elbow and the other rests under the near half of the forearm.
    const near = fraction > 0.5;
    const t = i === bad ? (near ? 0.54 : 0.045) : fraction;
    for (let j = 0; j < 3; j++) a[j] += t * (b[j] - a[j]);
    a[0] += i === bad ? 0.051 : 0.066;
    a[1] -= i === bad ? 0.068 : near ? 0.015 : 0.048;
    a[2] += (i ? 1 : -1) * 0.031;
    return a;
  };
}

function cradleWrist(S, i) {
  const sign = i ? -1 : 1;
  S.dHand(i, AT.CHEST, [-sign * 0.038, -0.075, 0.245],
    [-sign * 0.95, 0.20, 0], [0, 0, -1], 0,
    { grip: "soft", pole: [sign * 0.41, -0.87, 1.18] });
}

/** Two take him under the arms: he stands up on the seat, sits down on the edge, and the legs come over one by one. */
function helpedOut(S, k) {
  const m = S.m; S.dSeat({ bare: true }); m.body.close = false;
  const a = S.who("m1"), b = S.who("m2"), doc = S.who("doc", "MEDIC", 1), aid = S.who("aid", "MEDIC", 0), bad = k.arm ? (S.at.side > 0 ? k.arm - 1 : 2 - k.arm) : -1, hurt = k.leg ? (S.at.side > 0 ? k.leg - 1 : 2 - k.leg) : -1;
  const arm = (i, f) => { if (i !== bad) f(); };
  if (bad >= 0) cradleWrist(S, bad);
  S.do(0.2, () => { for (let i = 0; i < 2; i++) arm(i, () => S.dHand(i, AT.CAR, [i ? -0.312 : 0.312, 0.752, 0.18], [i ? 0.5 : -0.5, 0.0, 0.85], [0, -1, 0], 0.7, { grip: "bar", pole: [i ? -0.7 : 0.7, -0.6, -0.4] })); });
  S.do(1.0, () => { m.tuck.to(0, 1.5); m.anchor.to(0, 0.7); S.dHips(AT.CAR, [0, 0.56, -0.02], 0, 0.267, 0, 1.6); S.dBend(0.383, 0, 0, 1.5); S.say("marshal", k.kind === "shaken" ? "Take your time." : "Lean on me."); });
  S.do(1.3, () => S.dFoot(1, AT.CAR, [-0.095, 0.236, 0.10], 0, 1.1, { arc: [0, 0, -0.06], bow: 0.6, knee: [0.2, 1, 0.35] })); S.do(1.9, () => S.dFoot(0, AT.CAR, [0.095, 0.236, 0.14], 0, 1.1, { arc: [0, 0, -0.06], bow: 0.6, knee: [-0.2, 1, 0.35] }));
  S.do(2.9, () => { S.dHips(AT.CAR, [0.02, 0.90, -0.05], 0.12, 0.30, 0, 1.7); S.dBend(0.24, 0, 0, 1.6); m.air.to(1, 1); });
  // Let the forward foot turn on the cushion before freeing the other.
  // Both hands and both soles will still be here when the camera changes.
  S.do(4.28, () => braceFoot(S, 1, 0.74));
  S.do(4.65, () => {
    braceTorso(S, 1.60);
    if (bad !== 1) braceHand(S, 1, 1.14);
  });
  S.do(5.12, () => {
    braceFoot(S, 0, 0.79);
    if (bad !== 0) braceHand(S, 0, 0.94);
  });
  S.do(6.42, () => S.m.nod(1, 0.09, 0.85));
  if (k.kind === "shaken") return aHand(S, k, a, doc, aid);
  // While he sits, nobody gets a hand behind his back: they take him at the shoulder and by the upper arm. Behind the back only when he is up.
  const held = (p, s, z) => {
    p.supportsShoulder = true;
    const r = s > 0 ? R : L, f = 1 - r; p.at(s * 0.92, z, -s * PI / 2).pose("LEAN_FAR", 0, { SB: 0.90 }).look(watch(S));
    p.hand(r, S.on(AT.CHEST, s * 0.17, 0.17, 0.0), 0, "FLAT").hand(f, S.on(AT.CHEST, s * 0.20, 0.06, 0.11), 0, "FLAT");
    S.do(1.0, () => p.pose("LEAN_FAR", 2.6, { SB: 0.50 }).hand(f, s > 0 ? S.onCar(0.52, 0.44, 0.34) : S.onCar(-0.59, 0.46, 0.34), 0.8, "LAY")); // the hoop is in the way of the second hand until he is above it
    S.do(3.1, () => p.hand(f, S.on(AT.CHEST, s * 0.20, -0.02, 0.08), 0.9, "FLAT"));
  };
  held(a, 1, -0.16); held(b, -1, -0.06); S.do(1.2, () => b.hand(L, S.onCar(-0.58, 0.355, -0.32), 0.8, "LAY")); // on the far side one hand under his arm is all that still reaches
  S.do(3.55, () => a.hand(R, forearmSupport(S, 0, 0.16, bad), 0.75, "FLAT")
    .hand(L, forearmSupport(S, 0, 0.81, bad), 0.83, bad === 0 ? "FLAT" : "GRIP"));
  S.do(4.5, () => { a.pose("LEAN_FAR", 0.7, { SB: 0.34 }).walk(0.45, [[0.98, -0.34]], -PI / 2 + 0.2, true); b.hand(R, S.onCar(-0.52, 0.44, 0.30), 0.8, "LAY").pose("LEAN_FAR", 0.8, { SB: 0.30 }).walk(0.4, [[-1.04, -0.08]], PI / 2, true); }); S.do(5.6, () => b.letGo(0.7).pose("STAND", 0.8, { SB: 0.12 })); // to the other side of the car nobody can hold him any longer
  doc.besideSill = true;
  doc.at(1.14, 0.56, TO_CAR - 0.2).pose("STAND", 0, { SB: 0.30 }).hand(R, S.onCar(0.52, 0.445, 0.45), 0, "LAY").hand(L, S.onCar(0.34, HALO, 0.30), 0, "GRIP").look(watch(S));
  S.do(4.6, () => doc.hand(R, null, 0.8).pose("STAND", 1.2, { SB: 0.32 })
    .hand(L, forearmSupport(S, 1, 0.77, bad), 1.0, "FLAT"));
  aid.at(2.3, -0.9, -1.2).pose("STAND", 0).look(watch(S));
  S.dLook(AT.CAR, 0.4, 0.2, 1.4, 4);
  return { d: 7.6, front: true, see: [watch(S), [0.1, 1.45, 0]], cams: [
    { from: [2.4, 2.0, 8.4], to: [2.2, 1.95, 7.8], at: [0.12, 1.08, 0.05], fov: 22 },
    { from: [-2.6, 2.0, 8.4], to: [-2.4, 1.95, 7.8], at: [0.12, 1.08, 0.05], fov: 22 },
    { from: [6.6, 2.0, 4.6], to: [6.2, 1.95, 4.3], at: [0.15, 1.05, 0.05], fov: 23 } ] };
}
const UNDER = (S) => [
  { from: [2.4, 2.0, 8.4], to: [2.2, 1.95, 7.8], at: [0.12, 1.08, 0.05], fov: 22 },
  { from: [-2.6, 2.0, 8.4], to: [-2.4, 1.95, 7.8], at: [0.12, 1.08, 0.05], fov: 22 },
  { from: [6.6, 2.0, 4.6], to: [6.2, 1.95, 4.3], at: [0.15, 1.05, 0.05], fov: 23 } ];
/** He does it himself, stiffly. A marshal stands ready and gives him a hand when he sits down on the edge. */
function aHand(S, k, a, doc, aid) {
  a.besideSill = true;
  a.at(1.00, -0.43, -1.17).pose("STAND", 0, { SB: 0.35 })
    .hand(L, S.onCar(0.34, HALO, 0.045), 0, "LAY").look(watch(S));
  S.do(4.5, () => a.pose("STAND", 0.9, { SB: 0.48 }).hand(L, forearmSupport(S, 0, 0.81), 1.0, "GRIP").hand(R, forearmSupport(S, 0, 0.16), 1.1, "FLAT"));
  S.who("m2").at(-1.85, 0.85, 1.95).pose("EASY", 0).look(watch(S));
  doc.at(1.95, 1.05, -2.15).pose("STAND", 0).look(watch(S)); S.prop(doc, "BAG"); aid.at(2.9, -1.5, -1.0).pose("EASY", 0).look(watch(S));
  S.dLook(AT.CAR, 0.4, 0.2, 1.4, 4);
  return { d: 7.6, front: true, tells: 1, see: [watch(S), [0.1, 1.45, 0]], cams: UNDER(S) };
}
/** From the edge to the ground: the legs over, one at a time, the bad one in the hands of the doctor. */
// One transfer pose for either side of the cut. The driver's injured arm
// stays against the chest. The other hand can push down on the hoop.
function braceTorso(S, d) {
  S.dHips(AT.CAR, [-0.115, 1.074, 0.165], 1.48, 0.44, 0, d);
  S.dBend(0.435, 0, 0, d);
}

function braceFoot(S, i, d) {
  S.dFoot(i, AT.CAR, i ? [-0.096, 0.236, 0.298] : [-0.08, 0.236, 0], i ? 1.35 : 1.57, d,
    { arc: [0, 0.046, 0], knee: i ? [-0.15, 0.2, 1] : [1.55, 0.35, 1] });
}

function braceHand(S, i, d) {
  S.dHand(i, AT.CAR, i ? [0.247, 0.754, 0.39] : [0.31, 0.748, -0.042],
    [0.72, -0.35, 0.2], [-0.41, -0.86, 0.08], d,
    { grip: "bar", arc: [0, 0.12, 0], pole: [i ? -0.72 : 0.72, 0, -0.68] });
}

function overTheSide(S, k) {
  const m = S.m, hurt = k.leg ? (S.at.side > 0 ? k.leg - 1 : 2 - k.leg) : -1, bad = k.arm ? (S.at.side > 0 ? k.arm - 1 : 2 - k.arm) : -1;
  S.dSeat({ bare: true }); m.tuck.to(0, 0); m.anchor.to(0, 0); m.body.close = false; S.actor.st.out = true;
  braceTorso(S, 0); braceFoot(S, 0, 0); braceFoot(S, 1, 0);
  const A = S.who("m1"), B = S.who("m2"), doc = S.who("doc", "MEDIC", 1), aid = S.who("aid", "MEDIC", 0);
  const alone = k.kind === "shaken";
  // Keep a hand under each elbow until both feet clear the cockpit.
  A.besideSill = true;
  A.at(bad === 0 ? 1.07 : 1.15, -0.53, -1.13).pose("STAND", 0, { SB: bad === 0 ? 0.35 : 0.26 }).look(watch(S))
    .hand(L, forearmSupport(S, 0, 0.81, bad), 0, bad === 0 ? "FLAT" : "GRIP")
    .hand(R, forearmSupport(S, 0, 0.28, bad), 0, "FLAT");
  B.besideSill = !alone;
  if (alone) B.at(-1.45, 0.85, PI / 2).pose("EASY", 0).look(watch(S)); // one hand is enough for him; the other waits across the car
  else B.at(bad === 1 ? 1.05 : 1.14, hurt >= 0 ? 0.77 : bad >= 0 ? 0.74 : 0.66, -2.09)
    .pose("STAND", 0, { SB: bad === 1 ? 0.35 : 0.28 }).look(watch(S))
    .hand(R, forearmSupport(S, 1, 0.81, bad), 0, bad === 1 ? "FLAT" : "GRIP")
    .hand(L, forearmSupport(S, 1, 0.28, bad), 0, "FLAT");
  for (let i = 0; i < 2; i++) {
    if (i === bad) cradleWrist(S, i);
    else braceHand(S, i, 0);
  }
  S.dLook(AT.CAR, 0.62, 0.38, 0.24, 4);
  S.warmDriver(14); // settle the knee and elbow poles before the first frame
  const settle = (i, d) => {
    if (i === bad) return;
    const sign = i ? -1 : 1;
    // Offer a forearm before moving the hips. The elbow bends below the
    // hand so the helper can support it while the boot swings clear.
    S.dHand(i, AT.WORLD, [0.73, 1.25, i ? 0.52 : -0.214], [0.91, 0.08, -sign * 0.21], [0, -1, 0],
      d, { grip: "hold", pole: [-0.08, -0.95, -sign * 0.32], arc: [0.068, 0.052, 0] });
  };
  // The ankle follows a curve around the knee. Taking it straight
  // upwards would tuck the heel into the hip and flip the knee.
  S.do(0.28, () => settle(1, 0.73));
  S.do(0.49, () => {
    S.dFoot(1, AT.CAR, [0.592, 0.35, 0.34], 1.56, 1.52,
      { arc: [0.061, 0.593, 0.059], bow: -0.46, knee: [-0.78, 1.36, 1], late: 0.045 });
  });
  S.do(0.78, () => settle(0, 0.63));
  S.do(1.44, () => {
    S.dHips(AT.CAR, [0.09, 1.125, 0.156], 1.56, 0.09, 0, 0.76);
    S.dBend(0.30, -0.06, 0.09, 0.82);
  });
  S.do(2.33, () => {
    S.dFoot(0, AT.CAR, [0.612, 0.34, 0.04], 1.63, 1.58,
      { arc: [0.08, 0.615, -0.18], bow: -0.46, knee: [0.84, 1.37, 1], late: 0.045 });
  });
  S.do(3.26, () => {
    S.dHips(AT.CAR, [0.455, 1.032, 0.16], PI / 2, 0.18, -0.04, 1.04);
    S.dBend(0.22, 0, -0.09, 1.0);
  });
  if (hurt >= 0) {
    const h = S.at.side > 0 ? hurt : 1 - hurt;
    const at = S.bone(h ? "footR" : "footL");
    const cradle = (dx, dy, dz) => {
      const t = [0, 0, 0];
      return () => {
        const p = at();
        t[0] = p[0] + dx; t[1] = p[1] + dy; t[2] = p[2] + dz;
        return t;
      };
    };
    doc.at(1.47, 0.144, TO_CAR).pose("KNEE", 0, { SB: 0.27 }).look(at);
    S.do(hurt ? 1.65 : 3.54, () => doc
      .hand(R, cradle(0.148, -0.02, 0.044), 0.48, "FLAT")
      .hand(L, cradle(0.115, 0.02, -0.055), 0.52, "FLAT"));
    // Back straight out of the gap between the supporters.
    S.do(hurt ? 4.04 : 4.36, () => doc.letGo(0.36).pose("STAND", 0.74)
      .walk(1.05, [[2.25, 0.10]], TO_CAR, true));
  } else doc.at(1.95, -1.25, -0.75).pose("EASY", 0).look(watch(S));
  // Turn the leading boot out over the edge, then lower it. The other
  // sole stays on the pod until both supporters have the driver's weight.
  const first = hurt < 0 ? 1 : hurt, second = 1 - first;
  const g = S.ground(1.16, 0.05);
  const step = (i, d) => {
    const sore = i === hurt;
    const x = sore ? 1.32 : i === first ? 1.194 : 1.10;
    const z = i ? 0.188 : -0.08;
    S.dFoot(i, AT.WORLD, [x, S.ground(x, z) + (sore ? 0.16 : 0), z], PI / 2, d, {
      arc: i === first ? [0.15, 0.128, i ? 0.035 : -0.035] : [0.055, 0.065, i ? 0.17 : -0.17],
      knee: [i ? -0.40 : 0.40, 0.22, 1], pitch: sore ? 0.30 : 0, bow: 0.12,
    });
  };
  S.do(3.87, () => {
    for (let i = 0; i < 2; i++) {
      if (i === bad) continue;
      const sign = i ? -1 : 1;
      S.dHand(i, AT.CHEST, [sign * 0.29, -0.18, 0.26], [sign * 0.25, -0.52, 0.65], [-sign * 0.5, -0.81, 0],
        1.06, { grip: "soft", pole: [sign * 0.63, -0.8, -0.62] });
    }
  });
  S.do(4.16, () => {
    S.dLook(AT.WORLD, 1.29, g, first ? 0.22 : -0.12, 3);
    S.dBend(0.34, first ? 0.08 : -0.08, first ? -0.12 : 0.12, 0.62);
  });
  S.do(4.49, () => step(first, hurt < 0 ? 1.64 : 1.50));
  S.do(4.53, () => {
    S.dHips(AT.WORLD, [1.066, g + 0.975, 0.098], PI / 2, 0.12, first ? 0.032 : -0.032, 1.21,
      { arc: [0.028, 0.018, 0] });
    S.dBend(0.23, 0, 0, 1.24);
  });
  S.do(5.75, () => step(second, 1.29));
  S.do(5.74, () => {
    S.dHips(AT.WORLD, [1.142, g + 0.864, 0.06], PI / 2, 0.128, 0, 0.74);
    S.dLook(AT.WORLD, 1.68, g + 0.18, 0.1, 3.3);
    S.dBend(0.34, 0, 0, 0.62);
  });
  S.do(6.62, () => {
    const z = hurt < 0 ? 0.05 : hurt ? -0.01 : 0.11;
    S.dHips(AT.WORLD, [1.14, g + (hurt < 0 ? 0.93 : 0.90), z], PI / 2, 0.12, 0, 0.78);
    S.dBend(0.16, 0, 0, 0.83);
    S.dLook(AT.WORLD, 2.08, g + 1.44, -0.38, 2.7);
  });
  S.do(4.54, () => {
    A.pose("STAND", 0.9, { SB: 0.03 }).walk(0.78, [[1.36, -0.60]], -0.35, true).hand(R, null, 0.7).hand(L, S.on(AT.CHEST, 0.235, 0.065, 0.015), 0.9, "FLAT");
    // Lift the released hand clear of the mirror before lowering it.
    if (!alone) B.pose("STAND", 0.9, { SB: 0.03 }).walk(0.63, [[1.36, hurt >= 0 ? 0.82 : 0.75]], -2.75, true)
      .hand(L, S.put(1.02, g + 0.96, 0.53), 0.45, "OPEN")
      .hand(R, S.on(AT.CHEST, -0.235, 0.065, 0.015), 0.9, "FLAT");
  });
  if (!alone) S.do(5.04, () => B.hand(L, null, 0.58));
  S.do(6.86, () => { S.actor.st.seated = false; S.say("doctor", hurt >= 0 ? "No weight on it." : "Easy. Take your time."); });
  aid.at(2.35, -2.35, -0.70).pose("EASY", 0).look(watch(S));
  return { d: 8.0, front: true, see: [watch(S), [1.2, 0.9, 0.05]], cams: [
    { from: [8.6, 2.15, 0.10], to: [8.0, 2.05, 0.08], at: [0.7, 0.98, 0.05], fov: 21 },
    { from: [8.6, 2.15, 1.5], to: [8.0, 2.05, 1.3], at: [0.7, 0.98, 0.05], fov: 21 },
    { from: [8.4, 2.15, -2.0], to: [7.8, 2.05, -1.7], at: [0.7, 0.98, 0.05], fov: 21 },
    { from: [3.2, 2.1, 8.4], to: [3.0, 2.05, 7.8], at: [0.6, 0.98, 0.05], fov: 22 },
  ] };
}
// A helper cups the driver's sleeve below the elbow, and (when carrying
// weight) the wrist. Follow the solved bones after the driver's step. A
// requested wrist can be several centimetres beyond the end of the arm.
function walkingHold(S, i, wrist) {
  const q = [0, 0, 0], side = i ? -1 : 1;
  return () => {
    const l = S.m.body.limbs[S._i(i)];
    S.local(wrist ? l.wrist : l.elbow, q);
    q[0] += side * (wrist ? 0.018 : 0.008);
    q[1] -= wrist ? 0.072 : 0.076;
    return q;
  };
}

/** Away from the car: a steadying hand or a bearer on either side. */
function away(S, k) {
  const W = lane(S, 2.0, 0.6, 6.4), o = S.world(W.x, 0, W.z), side = S.at.side; S._setFrame(o[0], S.at.oy, o[2], S.at.yaw + W.a * side, side);
  const m = S.m, hurt = k.leg ? (side > 0 ? k.leg - 1 : 2 - k.leg) : -1, bad = k.arm ? (side > 0 ? k.arm - 1 : 2 - k.arm) : -1, two = hurt >= 0 || k.dizzy, v = hurt >= 0 ? 0.62 : k.dizzy ? 0.60 : 0.85;
  S.dStand(0, 0, 0); m.limp = 0; m.air.to(0.9, 0); m.bend(0.16, 0, 0, 0);
  const A = S.who("m1"), B = S.who("m2"), doc = S.who("doc", "MEDIC", 1), aid = S.who("aid", "MEDIC", 0);
  S.dWalk(0, 20, v); S.dYaw = S.worldYaw(0);
  const ahead = (p, x, y, d) => { const o = [0, 0, 0]; return () => { o[0] = p.x + x; o[1] = p.y + y; o[2] = p.z + d; return o; }; };
  // Stay half a step back, facing in at the shoulders. Both elbows
  // then bend forward and the free arm can swing outside the formation.
  const steady = !two && bad < 0;
  const [width, behind, turn] = two ? [0.60, 0.075, 0.56] : steady ? [0.70, 0.16, 0.85] : [0.59, 0.25, 0.25];
  const keep = (p, s) => {
    p.at(s * width, -behind, 0)
      .pose("STAND", 0, { SB: 0.12, SR: s * 0.05, SY: -s * turn })
      .walk(v, [[s * width, 20]]).going();
    // Start at the height under the helper's boots even on a bank.
    p.y = S.ground(p.x, p.z);
    p.look(ahead(p, s * -0.35, s > 0 ? 0.6 : 1.1, 3.4));
  };
  if (two) {
    keep(A, 1); keep(B, -1); A.gait = 0.1; B.gait = 0.55;
    for (const [p, s, i] of [[A, 1, 0], [B, -1, 1]]) {
      if (i === bad) {
        cradleWrist(S, i);
        continue;
      }
      S.dHand(i, AT.CHEST, [s * 0.425, -0.05, 0.408], [s * 0.10, -0.17, 0.96], [0, -1, 0],
        0, { grip: "soft", pole: [s * 0.1, -0.99, -0.12] });
      p.hand(s > 0 ? R : L, walkingHold(S, i, false), 0, "CRADLE", 0.38)
        .hand(s > 0 ? L : R, walkingHold(S, i, true), 0, "CRADLE", 0.72);
    }
    if (hurt >= 0) { const i = hurt, s = i ? -1 : 1; S.dFoot(i, AT.PELVIS, [s * 0.10, -0.70, -0.26], 0, 0, { pitch: 0.75, knee: [s * 0.1, 0.1, 1] }); S.every(() => { const g = m.gait[S._i(i)], o = m.gait[1 - S._i(i)]; g.u = 1; g.x = g.tx = m.x; g.z = g.tz = m.z; g.pitch = 0; g.since = 9; void o; }); }
    if (k.dizzy) { m.tilt.to(0.12 * side, 0); S.every((t) => { m.side.v = 0.07 * Math.sin(t * 1.9) * side; }); S.dLook(AT.SELF, 0, 0.3, 2.2, 3); }
  } else {
    const s = bad === 0 ? -1 : 1, q = s > 0 ? A : B, r = s > 0 ? B : A;
    keep(q, s);
    // With a light hold, keep the elbow near the helper's hip so the
    // forearm approaches the driver from beside the sleeve.
    q.hand(s > 0 ? R : L, walkingHold(S, s > 0 ? 0 : 1, false), 0, "CRADLE", steady ? 0.27 : 0.10);
    r.at(-s * 0.86, -0.9, 0).pose("STAND", 0).walk(v, [[-s * 0.86, 20]]).going().look(watch(S)); r.gait = 0.3;
    if (bad >= 0) {
      S.dHand(bad, AT.CHEST, [bad ? 0.02 : -0.02, -0.04, 0.165], [bad ? 0.95 : -0.95, 0.15, 0], [0, 0, -1], 0, { grip: "soft", pole: [bad ? -0.8 : 0.8, -0.8, -0.1] });
      S.dHand(1 - bad, AT.CHEST, [bad ? -0.08 : 0.08, -0.11, 0.205], [bad ? -0.9 : 0.9, 0.1, 0.2], [0, 0.6, -0.8], 0, { grip: "hold", pole: [bad ? 0.8 : -0.8, -0.8, 0] });
    } else {
      // Let the sound forearm lead from the supported elbow. Only a
      // hurt wrist needs the opposite hand to cradle it across the chest.
      S.dHand(L, AT.CHEST, [0.25, -0.10, 0.33], [-0.14, 0, 0.99], [-0.9, -0.15, -0.15],
        0, { grip: "soft", pole: [0.35, -0.9, -0.1] });
      if (k.later) { S.do(1.4, () => S.dHand(1, AT.HEAD, [-0.150, 0.100, 0.030], [0.15, 0.85, 0.35], [1, 0, -0.1], 0.8, { grip: "open", pole: [-0.12, -0.35, 1] })); S.do(4.6, () => S.dRest(1, 0.9)); S.do(2.6, () => S.say("doctor", "I want to see you again tonight.")); } // the headache comes later
      else if (k.thumb) { S.do(3.0, () => S.dHand(1, AT.CHEST, [-0.30, 0.30, 0.36], [0.95, 0.1, 0.3], [0, -0.1, -1], 0.8, { grip: "thumb", pole: [-1, -0.7, -0.1] })); S.do(5.0, () => S.dRest(1, 0.9)); }
    }
    m.limp = 0; S.dLook(AT.SELF, 0, 0.9, 5, 3);
  }
  const d = clamp((W.len + 0.9) / v, 4.4, 7.4), far = v * d;
  // the two behind go where there is room all the way, or stay out of the picture
  const goes = (p, places) => { const q = places.find(([x, z]) => { for (let r = z; r < z + far + 0.4; r += 0.4) if (!S.stands(x, r, 0.32) || S._inWreck(x, r, 0.32)) return false; return true; }); p.at(...(q ?? places[0]), 0).pose("STAND", 0).walk(v, [[p.x, 20]]).going().look(watch(S)); if (!q) p.shown = false; };
  const dx = two || bad !== 0 ? 1.42 : 1.75; goes(doc, [[dx, -1.05], [dx + 0.3, -0.5], [-dx, -1.05], [0.25, -1.6]]); doc.gait = 0.7; S.prop(doc, "BAG");
  goes(aid, [[-0.85, -2.3], [-0.55, -2.9], [0.9, -2.4]]); aid.gait = 0.2;
  for (const p of [A, B, doc, aid]) { p.beside = true; p.way[1] = p.z + far + 1.2; }
  m.vz = 0; { const w = S.world(0, 0, v), u = S.world(0, 0, 0, new Float64Array(3)); m.vx = w[0] - u[0]; m.vz = w[2] - u[2]; }
  let last = 0, eye = 1.02; const at = () => { const p = S.local(m.body.pelvis); eye += (p[1] + 0.08 - eye) * clamp((S.t - last) * 1.5, 0, 1); last = S.t; return [p[0], eye, p[2]]; }; // the ground may rise or fall on the way
  const support = (a, torso) => {
    const p = a === A.actor ? A : a === B.actor ? B : null;
    if (!p) return;
    for (let i = 0; i < 2; ++i) {
      const h = p.hands[i];
      if (h.on && h.shape === "CRADLE") supportPalm(a, torso, S._i(i), S.world(h.at[0], h.at[1], h.at[2]));
    }
  };
  return { d, support, see: [watch(S)], end: [0, 1.2, far - 0.2], cams: [
    { from: [1.9, 1.85, far + 6.4], at, fov: 23 }, { from: [-2.1, 1.85, far + 6.2], at, fov: 23 }, { from: [6.4, 1.9, far * 0.55 + 2.5], at, fov: 25 }, { from: [-6.4, 1.9, far * 0.55 + 2.5], at, fov: 25 } ] };
}
/** He sits on the ground, knees up, a blanket round him, and the doctor looks into his eyes. */
function sits(S, k) {
  const m = S.m;
  // A free seat beside a bank can leave the examiner half a metre
  // uphill. Turn the group together until both carers have level footing.
  const nearLevel = ([x, z], yaw) => {
    const h = S.ground(x, z), s = Math.sin(yaw), c = Math.cos(yaw);
    return [[1.06, 0.435], [-0.62, 0.22]].every(([f, q]) => {
      const u = x + s * f + c * q, v = z + c * f - s * q;
      return S.stands(u, v, 0.23) && Math.abs(S.ground(u, v) - h) < 0.12;
    });
  };
  const seats = [[2.5, 0.7], [2.9, -0.4], [3.3, 1.4], [2.3, 1.8], [2.6, -1.5], [2.8, 2.4]]
    .filter(([x, z]) => S.free(x, z, 0.8));
  let yaw = PI * 0.36, spot = seats[0] ?? [2.4, 0.6];
  for (const angle of [yaw, 0.48, 2.07, 2.75, 0, PI]) {
    const fit = seats.find(p => nearLevel(p, angle));
    if (fit) { spot = fit; yaw = angle; break; }
  }
  const [x, z] = spot, y = S.ground(x, z), s = Math.sin(yaw), c = Math.cos(yaw);
  S.dStand(x, z, yaw, true); m.hipsAuto = false; S.dHips(AT.WORLD, [x, y + 0.125, z], yaw, -0.16, 0, 0); S.dBend(0.46, 0, 0, 0);
  for (let i = 0; i < 2; i++) { const e = i ? -1 : 1, f = i ? 0.56 : 0.62, q = e * 0.13; S.dFoot(i, AT.WORLD, [x + s * f + c * q, S.ground(x + s * f, z + c * f), z + c * f - s * q], yaw + e * 0.12, 0, { knee: [e * 0.15, 1, 0.4] }); }
  for (let i = 0; i < 2; i++) { const e = i ? -1 : 1; S.dHand(i, i ? AT.KNEE_R : AT.KNEE_L, [e * 0.0, 0.07, 0.03], [-e * 0.3, -0.5, 0.8], [0, -0.85, -0.5], 0, { grip: "soft", pole: [e, -0.3, -0.4] }); }
  const bad = k.arm ? (S.at.side > 0 ? k.arm - 1 : 2 - k.arm) : -1; if (bad >= 0) S.dHand(bad, AT.CHEST, [bad ? 0.03 : -0.03, -0.05, 0.155], [bad ? 0.95 : -0.95, 0.15, 0], [0, 0, -1], 0, { grip: "soft", pole: [bad ? -0.8 : 0.8, -0.8, -0.1] });
  S.shawl = true; S.warmDriver(30); m.air.to(0.6, 0);
  const doc = S.who("doc", "MEDIC", 1), aid = S.who("aid", "MEDIC", 0), a = S.who("m1"), b = S.who("m2");
  const P = (f, q) => [x + s * f + c * q, z + c * f - s * q];
  const [dx, dz] = P(1.06, 0.435); doc.at(dx, dz, yaw + PI + 0.12).pose("KNEE", 0, { SB: 0.26 }).look(S.bone("head"));
  const eye = S.on(AT.HEAD, 0.05, 0.02, 0.34), chin = S.on(AT.HEAD, 0.075, -0.03, 0.07); doc.hand(R, eye, 0, "GRIP").hand(L, chin, 0, "FLAT");
  S.dLook(AT.WORLD, dx, y + 1.02, dz, 4);
  S.do(1.0, () => S.say("doctor", k.dizzy ? "Follow the light. Good." : "Breathe in. Slowly.")); S.every((t) => { const p = 0.10 * Math.sin(Math.max(0, t - 0.8) * 1.5); S.m.gazeX = p; });
  S.do(4.0, () => { doc.hand(R, S.on(AT.CHEST, 0.12, 0.16, 0.10), 0.9, "FLAT").hand(L, null, 0.8); S.m.nod(2, 0.12, 1.2); }); S.do(4.6, () => S.say("driver", k.dizzy ? "What happened?" : "Thanks."));
  const [ax, az] = P(-0.62, 0.22); aid.at(ax, az, yaw - 0.2).pose("KNEE", 0, { SB: 0.32 }).both(S.on(AT.CHEST, 0.15, 0.17, -0.07), S.on(AT.CHEST, -0.14, 0.17, -0.07), 0, "FLAT").look(S.bone("head"));
  const [bx, bz] = P(0.5, 1.7); a.at(bx, bz, yaw - PI / 2 - 0.4).pose("EASY", 0).look(S.bone("head")); const [ex, ez] = P(-1.1, -1.3); b.at(ex, ez, yaw + 0.5).pose("HIPS", 0).look(S.bone("head"));
  S.kitSet("BAG", ...((p) => [p[0], S.ground(p[0], p[1]), p[1]])(P(0.55, -0.95)), yaw + 0.5, 0.72);
  const from = (f, q, h) => { const p = P(f, q); return [p[0], h, p[1]]; };
  return { d: 8.4, see: [S.bone("head"), [dx, 1.0, dz]], cams: [
    { from: from(3.6, -5.8, 1.6), to: from(3.4, -5.3, 1.55), at: [x + s * 0.35, 0.60, z + c * 0.35], fov: 21 },
    { from: from(3.6, 6.2, 1.6), to: from(3.4, 5.7, 1.55), at: [x + s * 0.35, 0.60, z + c * 0.35], fov: 21 },
    { from: from(6.4, -2.6, 1.7), to: from(6.0, -2.4, 1.65), at: [x + s * 0.35, 0.72, z + c * 0.35], fov: 22 } ] };
}
/** On his feet, but bent double, hands on his knees; somebody has a hand on his back and nobody hurries him. */
function breath(S, k) {
  const spot = [[2.1, 0.6], [2.4, -0.5], [2.6, 1.5]].find((p) => S.free(p[0], p[1], 0.8)) ?? [2.1, 0.4], [x, z] = spot, yaw = 1.05, m = S.m, s = Math.sin(yaw), c = Math.cos(yaw), P = (f, q) => [x + s * f + c * q, z + c * f - s * q];
  S.dStand(x, z, yaw, false); m.air.to(1, 0); m.crouch.to(0.13, 0); S.dBend(0.92, 0, 0, 0);
  const knees = (d) => { for (let i = 0; i < 2; i++) { const e = i ? -1 : 1; S.dHand(i, i ? AT.KNEE_R : AT.KNEE_L, [e * 0.0, 0.075, 0.035], [-e * 0.25, -0.75, 0.6], [0, -0.7, -0.7], d, { grip: "soft", pole: [e * 1, -0.2, -0.2] }); } };
  knees(0); S.dLook(AT.SELF, 0, 0.1, 1.2, 3); S.warmDriver(40);
  const m1 = S.who("m1"), doc = S.who("doc", "MEDIC", 1), m2 = S.who("m2"), aid = S.who("aid", "MEDIC", 0);
  const [ax, az] = P(-0.10, 0.62); m1.at(ax, az, yaw - 1.15).pose("STAND", 0, { SB: 0.16 }).hand(R, S.on(AT.CHEST, 0.02, 0.06, -0.14), 0, "FLAT").look(S.bone("head")); S.every((t) => { m1.a1[0] = 0.16 + 0.015 * Math.sin(t * 5.2) * (t % 4 < 1.6 ? 1 : 0); });
  const [dx, dz] = P(1.18, -0.40); doc.at(dx, dz, yaw + PI + 0.25).pose("KNEE", 0, { SB: 0.10 }).look(S.bone("head")).hand(L, S.on(AT.CHEST, 0.17, 0.02, 0.06), 0, "FLAT"); S.kitSet("BAG", ...((p) => [p[0], S.ground(p[0], p[1]), p[1]])(P(1.05, -0.95)), yaw + 2.6, 0.72);
  const [bx, bz] = P(-1.7, -0.9); m2.at(bx, bz, yaw).pose("EASY", 0).look(S.bone("head")); const [ex, ez] = P(0.4, 2.2); aid.at(ex, ez, yaw - 1.9).pose("STAND", 0).look(S.bone("head")); S.prop(aid, "BAG");
  S.do(0.8, () => S.say("doctor", k.chest ? "Breathe. Slowly. Does it hurt here?" : "Look at me. Any pain?")); S.do(2.8, () => { S.dLook(AT.WORLD, dx, S.ground(dx, dz) + 1.05, dz, 3); }); S.do(3.4, () => S.say("driver", SORE[k.part] ?? "Just winded. I'm fine."));
  // up again, one hand stays at the ribs
  S.do(4.6, () => { m.crouch.to(0, 1.8); S.dBend(0.20, 0, 0, 1.9); S.dHand(1, AT.CHEST, [0.06, -0.10, 0.165], [0.95, 0.1, 0], [0, 0, -1], 1.2, { grip: "soft", pole: [-0.8, -0.8, -0.1] }); S.dRest(0, 1.3); doc.pose("STAND", 1.6); });
  S.do(6.3, () => m.nod(2, 0.12, 1.1));
  return { d: 7.8, tells: 2, see: [S.bone("head"), [dx, 1.0, dz]], cams: [
    { from: [...P(4.6, 5.2)].toSpliced(1, 0, 1.75), to: [...P(4.2, 4.8)].toSpliced(1, 0, 1.7), at: [x + s * 0.3, 1.0, z + c * 0.3], fov: 21 },
    { from: [...P(4.6, -5.2)].toSpliced(1, 0, 1.75), to: [...P(4.2, -4.8)].toSpliced(1, 0, 1.7), at: [x + s * 0.3, 1.0, z + c * 0.3], fov: 21 },
    { from: [...P(0.6, 7.2)].toSpliced(1, 0, 1.75), to: [...P(0.6, 6.7)].toSpliced(1, 0, 1.7), at: [x + s * 0.3, 1.0, z + c * 0.3], fov: 21 },
    { from: [...P(0.6, -7.2)].toSpliced(1, 0, 1.75), to: [...P(0.6, -6.7)].toSpliced(1, 0, 1.7), at: [x + s * 0.3, 1.0, z + c * 0.3], fov: 21 } ] };
}
/** The medical car takes him away. */
function drivenOff(S) {
  const v = S.arrive(VAN.MEDICAL); S.hidden = true; if (!v) return { d: 0 };
  S.clearRoad(v); S.atVehicle(v); const back = -v.spec.L / 2, a = S.who("m1"), b = S.who("m2"), e = S.who("m3"), after = () => { const o = [0, 0, 0]; return S.local([v.x, v.y + 1.0, v.z], o); };
  a.at(1.35, -0.55, -PI / 2).pose("STAND", 0).hand(R, S.put(1.02, 1.05, -0.62), 0, "FLAT").look(S.put(0.4, 1.1, -0.6)); S.do(0.6, () => a.letGo(0.6).walk(0.8, [[1.9, -0.7]], -1.2, true)); S.do(1.2, () => { S.depart(v); a.look(after); });
  b.at(-1.9, back - 0.5, 0.3).pose("HIPS", 0).look(after); e.at(1.7, back - 1.3, -0.2).pose("EASY", 0).look(after); S.do(2.6, () => a.pose("CALL", 0.7, { RR: 2.2, RE: 0.9 })); S.do(4.2, () => a.pose("STAND", 0.8));
  const at = () => { const p = after(), u = clamp((S.t - 1.6) / 1.6, 0, 1), q = 0.35 + 0.62 * u; return [mix(0.4, p[0], q), mix(1.02, p[1], u), mix(-1.4, p[2], q)]; };
  return { d: 5.6, follow: 6, see: [S.put(1.4, 1.2, -0.6), S.put(1.3, 1.3, back - 0.2)], cams: [{ from: [4.8, 1.9, back - 6.4], at, fov: 30 }, { from: [-4.8, 1.9, back - 6.4], at, fov: 30 }, { from: [7.4, 1.95, back - 3.2], at, fov: 29 }, { from: [-7.4, 1.95, back - 3.2], at, fov: 29 }, { from: [8.4, 1.95, -0.5], at, fov: 29 }] };
}

// ================================================================ the car lies on its side or on its back
/** Nobody touches him yet: one holds the car still, one goes down to the ground and talks to him. */
function tipped(S, k) {
  const awake = k.kind !== "unconscious" && k.kind !== "lost";
  const { side: push, pull } = S.braceLine();
  S.dSeat({ awake });
  const m1 = S.who("m1"), m2 = S.who("m2"), m3 = S.who("m3"), doc = S.who("doc", "MEDIC", 1), f1 = S.who("f1", "FIRE"), near = S.reachOf(push);
  m1.at(push * (near + 5.6), 3.2).pose("STAND", 0).walk(3.2, [[push * (near + 1.4), 0.7], [push * (near + (pull ? 0.68 : 0.62)), 0.24]], push * TO_CAR).going();
  m1.onEnd = () => { m1.pose("LOW", 0.9).look(watch(S)); S.say("marshal", awake ? "Can you hear me? Don't undo the belts." : "Can you hear me?"); };
  if (awake) { S.do(5.0, () => S.say("driver", k.kind === "shaken" ? "I'm okay. Get me out of here." : "I hear you. It hurts.")); S.do(4.4, () => S.m.nod(1, 0.12, 1.2)); }
  m2.at(push * (near + 6.6), -3.0).pose("STAND", 0).walk(2.9, [[push * (near + 1.3), -1.0], [push * (near + 0.55), -0.58]], push * TO_CAR).going();
  m2.onEnd = () => m2.pose("PUSH", 0.7, { SB: 0.34 }).both(S.onSide(m2, 0.14), S.onSide(m2, -0.14), 0.7, "FLAT").look(S.put(0, 0.8, -0.5));
  m3.at(push * (near + 7.4), -0.4).pose("CARRY", 0).walk(2.5, [[push * (near + 2.7), -0.7]], push * -1.4).going(); S.prop(m3, "EXTINGUISHER"); m3.look(S.put(0, 0.6, -1.0));
  doc.at(push * (near + 9.0), 5.4).pose("STAND", 0).walk(2.6, [[push * (near + 2.3), 1.75]], push * TO_CAR).going(); S.prop(doc, "BAG"); doc.look(watch(S));
  f1.at(push * (near + 8.2), -4.4).pose("STAND", 0).walk(2.6, [[push * (near + 1.7), -3.0]], push * -0.7).going().look(S.put(0, 0.6, -0.8));
  return { d: 7.6, tells: 0, see: [watch(S), S.put(push * (near + 0.6), 0.9, 0.3)], cams: [
    { from: [push * 5.2, 2.2, 9.6], to: [push * 4.3, 1.9, 7.8], at: [push * 0.5, 0.72, 0.1], fov: 33, fovTo: 21 },
    { from: [push * 7.0, 2.2, -7.6], to: [push * 5.8, 1.9, -6.3], at: [push * 0.5, 0.72, 0], fov: 33, fovTo: 21 },
    { from: [push * -3.4, 2.2, 9.8], to: [push * -2.8, 2.0, 8.0], at: [push * 0.3, 0.72, 0.1], fov: 33, fovTo: 21 } ] };
}
/** Four on one side, all together, and it comes over slowly: it must not fall with him in it. */
function turnOver(S, k) {
  const awake = k.kind !== "unconscious" && k.kind !== "lost";
  const { side: push, pitch, pull } = S.braceLine();
  S.dSeat({ awake }); S.actor.lap(0);
  // Leave room for the outside foot and elbow when the car starts to tip.
  const near = S.reachOf(push);
  const P = [["m1", "MARSHAL", -1, 1.5 * pitch], ["m3", "MARSHAL", -1, -0.5 * pitch], ["m4", "MARSHAL", -1, 0.5 * pitch], ["f1", "FIRE", -1, -1.5 * pitch]];
  for (const [n, role, look, z] of P) {
    // Outboard hands press toward the sidepod, away from the wheel opening.
    const inward = Math.abs(z) > pitch ? -Math.sign(z) * push : 0;
    // As the row spreads, keep the rear grip at the same place on the floor,
    // inboard of the tyre. Its operator stands 1.5 pitches from centre.
    const rear = pull && z < -pitch;
    const grip = inward * (rear ? 0.05 + (pitch - 0.62) * 1.5 : 0.065);
    const p = S.who(n, role, look).at(push * (near + (pull ? 0.54 : 0.44)), z, push * TO_CAR + inward * 0.19).pose("PUSH", 0, { SB: pull ? 0.46 : 0.62 });
    const palm = rear ? 0.08 : 0.13;
    p.both(S.onSide(p, grip + palm), S.onSide(p, grip - palm), 0, pull ? "GRIP" : "FLAT").look(S.put(0, 0.9, z));
    p.bracing = p.behind = true;
  }
  const doc = S.who("doc", "MEDIC", 1), aid = S.who("aid", "MEDIC", 0);
  let watchX = push * (near + 1.9), watchZ = 2.7;
  if (pull && !S.stands(watchX, watchZ, 0.48)) {
    search: for (const dz of [0, -0.5, 0.5, -0.9, 0.9]) {
      for (const dx of [0, 0.4, -0.4, 0.8, -0.8]) {
        if (S.stands(watchX + dx * push, watchZ + dz, 0.48)) {
          watchX += dx * push; watchZ += dz; break search;
        }
      }
    }
  }
  doc.at(watchX, watchZ, push * -2.3).pose("STAND", 0, { SB: 0.08 })
    .hand(push > 0 ? R : L, S.put(watchX - 0.3 * push, 1.36, watchZ - 0.45), 0, "OPEN").look(watch(S));
  aid.at(push * (near + 2.2), -2.9, push * -0.9).pose("EASY", 0).look(watch(S)); S.prop(aid, "BAG");
  S.who("m2").at(push * (near + 1.15), -2.45, push * -0.95).pose("STAND", 0, { SB: 0.10 }).hand(push > 0 ? L : R, S.put(push * (near + 0.75), 1.22, -2.05), 0, "OPEN").look(S.put(0, 0.6, -1.2)); // he calls when the wheels touch
  S.do(0.5, () => S.say("marshal", "All together. Slowly.")); S.do(1.2, () => { for (const [n] of P) S.who(n).pose("PUSH", 0.6, { SB: pull ? 0.44 : 0.56 }); });
  S.every((t, dt) => { S.roll(t < 5.3 ? 0.72 * mix(clamp((t - 1.3) / 4, 0, 1), ease((t - 1.3) / 4), 0.5) : Math.min(1, 0.72 + 0.28 * (t - 5.3) / 0.72)); S.settle(dt); });
  // Follow the floor, then step clear together after the wheels touch.
  function retreat(offset, speed, inner = speed) {
    for (const [n, , , z] of P) {
      const p = S.who(n);
      p.walk(Math.abs(z) < pitch ? inner : speed, [[push * (near + offset), z]], p.yaw, true);
    }
  }
  if (pull) S.do(1.9, () => retreat(1.35, 0.40, 0.44));
  S.do(3.0, () => { for (const [n] of P) S.who(n).pose("PUSH", 1.4, { SB: 0.40 }); });
  S.do(5.2, () => { for (const [n] of P) { const p = S.who(n); p.letGo(pull ? 0.60 : 0.45).pose("STAND", pull ? 0.96 : 0.8, { SB: 0.12 }); } });
  if (pull) S.do(6.12, () => retreat(1.80, 0.46));
  S.do(6.6, () => { S.say("doctor", awake ? "Good. Stay with me." : "Let me in."); doc.hand(L, null, 0.6).hand(R, null, 0.6).walk(1.3, [[push * (near + 0.9), 1.0]], push * TO_CAR); });
  return { d: 7.8, tells: 0, see: [S.put(0, 1.1, 0.3), S.put(push * (near + 0.5), 1.4, 0.3)], cams: [
    { from: [push * 3.4, 2.3, 9.6], to: [push * 3.1, 2.2, 8.9], at: [push * 0.35, 0.95, 0], fov: 25 },
    { from: [push * 3.8, 2.4, -9.6], to: [push * 3.5, 2.3, -8.9], at: [push * 0.35, 0.95, 0], fov: 25 },
    { from: [push * -4.6, 2.4, 8.8], to: [push * -4.2, 2.3, 8.2], at: [push * 0.35, 0.95, 0], fov: 26 } ] };
}

// ================================================================ he does not answer
/** Somebody holds a screen between him and the rest of the world; he looks away from him, over its edge. */
function screen(S, name, x, z, yaw) { const p = S.who(name).at(x, z, yaw).pose("SCREEN", 0); S.prop(p, "SCREEN"); p.look(null); return p; }
/**
 * A wall of cloth on the side the camera stands on (far: on the other side, against the stands). Each screen has its stretch of
 * a ring round him; where a piece of the car or a rail is in the way it stands further out, or not at all.
 */
function wall(S, names, x, z, a, b, e, far = false) {
  const dx = (e[0] - x) * (far ? -1 : 1), dz = (e[2] - z) * (far ? -1 : 1), n = names.length, A = a + 0.56, B = b + 0.56; let f0 = Math.atan2(dx / A, dz / B);
  for (let k = 0; k < n; k++) {
    let want = (k - (n - 1) / 2) * 1.74, f = f0; const s = Math.sign(want); want = Math.abs(want);
    while (want > 0) { f += s * 0.02; want -= 0.02 * Math.hypot(A * Math.cos(f), B * Math.sin(f)); }
    const nx = Math.sin(f) / A, nz = Math.cos(f) / B, l = Math.hypot(nx, nz), yaw = Math.atan2(nx / l, nz / l), px = x + A * Math.sin(f), pz = z + B * Math.cos(f), p = S.who(names[k]);
    p.shown = p.late = false;
    for (const out of [0, 0.25, 0.5, 0.8, -0.25]) { const X = px + nx / l * out, Z = pz + nz / l * out; if (!S.screenFits(X, Z, yaw)) continue; screen(S, names[k], X - nx / l * 0.56, Z - nz / l * 0.56, yaw); p.late = p.behind = true; break; }
  }
}
/** Fast and quiet: his head is held, the doctor feels for a pulse, everybody else brings what is needed next. */
function noAnswer(S, k) {
  const awake = k.kind === "carried"; S.dSeat({ bare: true, awake }); const m = S.m;
  const doc = S.who("doc", "MEDIC", 1), aid = S.who("aid", "MEDIC", 0), m1 = S.who("m1"), m2 = S.who("m2"), m3 = S.who("m3"), f1 = S.who("f1", "FIRE");
  holdsHead(S, aid); if (awake) { S.actor.lap(0); m.lookFree(8); } else m.tilt.to(S.side * -0.16, 0); S.do(0.3, () => { m.tilt.to(0, 1.6); S.dLook(AT.CAR, 0, 0.50, 3, 2.2); }); // the head is brought into line
  doc.at(0.92, 0.24, TO_CAR).pose("LEAN_FAR", 0, { SB: 0.72 }).hand(R, S.on(AT.CHEST, 0.095, 0.225, 0.085), 0, "FLAT").hand(L, S.onCar(0.58, 0.40, 0.42), 0, "LAY").look(watch(S));
  S.do(0.6, () => S.say("doctor", awake ? "We have you. Can you move your feet?" : "Can you hear me? Open your eyes.")); S.do(2.6, () => { doc.look(S.on(AT.CHEST, 0, 0.05, 0.15)); });
  if (awake) S.do(2.4, () => S.say("driver", "No. My legs are stuck."));
  S.do(3.9, () => S.say("doctor", awake ? "Cut him free. You keep looking at me." : k.trapped ? "He's breathing. His legs are trapped. Cut him free." : "No answer. Everybody in, we lift him now.")); S.do(4.2, () => { doc.hand(L, S.on(AT.CHEST, 0.055, 0.21, 0.145), 0.9, "WORK").hand(R, S.on(AT.CHEST, 0.12, 0.22, 0.07), 0.9, "WORK").look(watch(S)); });
  if (k.trapped) S.do(5.1, () => { S.collar = true; });
  m1.at(-0.92, 0.42, PI / 2).pose("LEAN_FAR", 0).hand(R, S.onCar(-0.27, HALO, 0.40), 0).hand(L, S.on(AT.CHEST, -0.125, 0.01, 0.16), 0, "WORK").look(S.on(AT.CHEST, 0, 0, 0.1)); // the belts
  m2.at(-3.4, 1.0, 1.2).pose("STAND", 0).walk(2.3, [[-1.6, -0.4], [-1.20, -0.24]], PI / 2).going();
  m2.onEnd = () => {
    // Take the high bar first. Let the last step settle before the other
    // hand reaches over the edge of the low panel.
    m2.pose("LEAN_FAR", 0.8, { SB: 0.70 }).hand(R, S.onCar(-0.335, HALO, 0.02), 0.7).look(watch(S));
    S.do(S.t + 0.4, () => m2.hand(L, S.onCar(-0.58, 0.355, -0.32), 0.65, "LAY"));
  };
  m3.at(2.05, -2.35, -0.6).pose("EASY", 0).look(S.put(0, 0.7, -1.4)); S.prop(m3, "EXTINGUISHER");
  f1.at(4.4, -2.7).pose("STAND", 0).walk(2.4, [[2.1, -1.2], [k.trapped ? 1.89 : 1.75, -1.0]], -1.0).going(); f1.look(S.put(0.3, 0.9, 0)); if (k.trapped) S.prop(f1, "CUTTER"), f1.pose("CUT", 0, { SB: 0.12 });
  if (k.trapped) S.wreckage();
  return { d: 7.0, front: true, tells: 1, see: [watch(S), [0.9, 1.2, 0.34]], cams: [
    { from: [-4.2, 2.0, 6.6], to: [-3.8, 1.95, 6.1], at: [0.2, 0.95, 0.0], fov: 21 },
    { from: [2.6, 2.1, 7.8], to: [2.4, 2.05, 7.3], at: [0.2, 0.95, 0.0], fov: 21 },
    { from: [-6.8, 2.1, 2.6], to: [-6.3, 2.05, 2.4], at: [0.2, 0.95, 0.0], fov: 21 } ] };
}
/** A bent bar lies over the cockpit: it is cut, and two lift it away. */
function cutFree(S, k) {
  const awake = k.kind === "carried"; S.dSeat({ bare: true, awake }); if (awake) { S.actor.lap(0); S.m.lookFree(8); } S.collar = true; const p0 = S.wreckage();
  const f1 = S.who("f1", "FIRE"), m1 = S.who("m1"), m2 = S.who("m2"), doc = S.who("doc", "MEDIC", 1), aid = S.who("aid", "MEDIC", 0), m3 = S.who("m3");
  holdsHead(S, aid);
  f1.at(0.99, 0.74, TO_CAR - 0.12).pose("CUT", 0).hand(R, S.put(0.80, 1.20, 0.82), 0).hand(L, S.put(0.66, 1.19, 0.62), 0).look(S.put(0.30, HALO_Y, 0.66)); S.prop(f1, "CUTTER");
  S.every((t) => { const on = t > 0.5 && t < 3.3; S.sparks = on && (t * 1.7 % 1) < 0.82 ? 1 : 0; f1.a1[0] = 0.36 + (on ? 0.012 * Math.sin(t * 71) : 0); });
  S.sparkAt = [0.31, HALO_Y + 0.015, 0.68];
  m1.at(-1.00, 0.60, PI / 2).pose("LEAN", 0).look(S.put(0, HALO_Y, 0.5)); m2.at(-0.98, -0.20, PI / 2).pose("LEAN", 0).look(S.put(0, HALO_Y, 0));
  m1.hand(L, S.onPiece(-0.34, 0.40), 0).hand(R, S.onPiece(-0.20, 0.55), 0); m2.hand(R, S.onPiece(-0.42, -0.30), 0).hand(L, S.onPiece(-0.42, -0.50), 0);
  // lifted off, over their side of the car, and laid down there
  S.every((t) => { const q = line([[3.5, 0, 0, 0], [4.7, -0.05, 0.30, 0], [6.1, -0.95, 0.12, 0.2], [30, -0.95, 0.12, 0.2]], Math.max(t, 3.5)); S.piece[0] = p0[0] + q[0]; S.piece[1] = p0[1] + q[1]; S.piece[2] = p0[2]; S.piece[3] = q[2] * 0.0; });
  S.do(3.6, () => S.say("marshal", "It's off. Lifting.")); S.do(3.6, () => { m1.pose("STAND", 1.2, { SB: 0.16 }); m2.pose("STAND", 1.2, { SB: 0.16 }); });
  S.do(4.7, () => {
    // The back step lands beyond the hips. Shorten the stride by the rail.
    const pace = S.stands(-1.86, 0.62, 0.35) ? 0.62 : 0.44;
    m1.walk(pace, [[-1.86, 0.62]], PI / 2, true);
    m2.walk(0.62, [[-1.84, -0.22]], PI / 2, true);
  });
  S.do(3.5, () => { f1.pose("STAND", 1.0, { SB: 0.08 }).hand(R, null, 0.9).hand(L, null, 0.9).walk(0.6, [[1.65, 0.95]], TO_CAR - 0.2, true); });
  doc.at(0.92, 0.0, TO_CAR + 0.15).pose("LEAN_FAR", 0, { SB: 0.70 }).hand(L, S.on(AT.CHEST, 0.10, 0.05, 0.16), 0, "FLAT").hand(R, S.on(AT.CHEST, 0.15, 0.18, 0.04), 0, "FLAT").look(watch(S)); // his own back between him and the sparks
  m3.at(1.95, -1.55, -0.7).pose("EASY", 0).look(S.put(0.3, 1.0, 0.6)); S.prop(m3, "EXTINGUISHER");
  return { d: 7.2, tells: 1, front: true, later: "Ten minutes later", then: (side, e) => wall(S, ["s1", "s2", "s3"], 0, -0.3, 2.9, 3.1, e, true), see: [S.put(0.3, 1.1, 0.66), S.put(0, 1.1, 0)], cams: [
    { from: [1.0, 2.1, 7.8], to: [0.9, 2.05, 7.3], at: [0.05, 1.05, 0.3], fov: 21 },
    { from: [-1.6, 2.1, 7.8], to: [-1.5, 2.05, 7.3], at: [0.05, 1.05, 0.3], fov: 21 },
    { from: [5.2, 2.2, 5.8], to: [4.9, 2.1, 5.4], at: [0.05, 1.05, 0.3], fov: 21 } ] };
}
/** Where nobody should look, four screens stand; over their edge one sees that they work. stop: until they no longer do. */
function screened(S, k, stop) {
  const b = S.bed, x = 2.75, z = 0.55; Object.assign(S.bedOnGround(x, z, 0.292), { on: true, yaw: 0, cover: true, blocks: !stop, sheet: !!stop }); S.collar = !stop && !!k.trapped; S.dLie({ face: true, awake: false });
  const doc = S.who("doc", "MEDIC", 1), aid = S.who("aid", "MEDIC", 0), a = S.who("m1"), f1 = S.who("f1", "FIRE"), m3 = S.who("m3");
  // those who only stand there do so on the far side of him
  const then = (side, e) => {
    wall(S, ["s1", "s2", "s3", "s4"], x, z, 1.80, 2.30, e);
    const l = Math.hypot(e[0] - x, e[2] - z), ux = (x - e[0]) / l, uz = (z - e[2]) / l, put = (p, on, q) => { p.at(x + ux * on + uz * q, z + uz * on - ux * q, Math.atan2(-ux, -uz)); p.late = true; };
    put(f1, 2.5, 0.75); put(m3, 2.35, -0.70);
  };
  if (!stop) {
    doc.at(x - 0.72, z - 0.35, PI / 2).pose("KNEES", 0, { SB: 0.62 }).both(S.on(AT.CHEST, 0.03, 0.05, 0.16), S.on(AT.CHEST, 0.0, 0.03, 0.17), 0, "FLAT").look(S.on(AT.CHEST, 0, 0.1, 0.1));
    S.every((t) => { doc.a1[0] = 0.62 + 0.055 * Math.sin(t * 11.2); });
    aid.at(x + 0.10, z - 1.62, 0).pose("KNEES", 0, { SB: 0.40 }).both(S.on(AT.HEAD, 0.11, 0.04, 0.05), S.on(AT.HEAD, -0.11, 0.04, 0.05), 0, "FLAT").look(S.on(AT.HEAD, 0, 0.05, 0.1)); S.mask = true;
    a.at(x - 0.95, z + 0.62, PI / 2 + 0.3).pose("STAND", 0, { SB: 0.10 }).hand(R, S.put(x - 0.78, 1.66, z + 0.47), 0).look(S.put(x, 0.4, z)); S.drip = [x - 0.78, 1.60, z + 0.47];
    f1.pose("EASY", 0).look(S.put(x, 0.4, z)); m3.pose("HIPS", 0).look(S.put(x, 0.8, z));
    S.kitSet("BAG", x - 1.35, S.ground(x - 1.35, z - 0.7), z - 0.7, 1.2, 0.72);
    S.do(1.2, () => S.say("doctor", "Keep going."));
  } else {
    // they have stopped. Nobody moves much any more
    doc.at(x - 0.78, z - 0.30, PI / 2).pose("KNEES", 0, { SB: 0.30, HP: 0.62, LR: 0.42, LE: 0.5, RR: 0.42, RE: 0.5 }); S.do(2.2, () => doc.pose("BOWED", 2.4));
    aid.at(x + 0.05, z - 1.75, 0).pose("BOWED", 0); a.at(x - 1.05, z + 0.75, PI / 2 + 0.3).pose("BOWED", 0); f1.pose("BOWED", 0);
    m3.pose("STAND", 0, { SB: 0.05, HP: 0.62, LR: 0.55, LA: 0.02, LE: 1.05, LT: 0.42, RR: 0.55, RA: 0.02, RE: 1.05, RT: 0.42 }); S.helmetIn(m3); // his helmet, held in both hands
    S.do(3.2, () => { f1.look(S.on(AT.CHEST, 0, 0.6, 0)); });
  }
  f1.shown = m3.shown = false;
  return { d: stop ? 11.5 : 7.4, tells: stop ? 2 : 1, still: !!stop, then, see: [S.put(x + 0.9, 1.6, z + 0.6), S.put(x - 0.9, 1.75, z + 0.4)], cams: [
    { from: [x + 14.5, 4.3, z + 7.5], to: [x + 13.9, 4.2, z + 7.2], at: [x - 0.1, 1.15, z + 0.3], fov: 20, fovTo: stop ? 17.5 : 19 },
    { from: [x + 9.5, 4.4, z + 13.0], to: [x + 9.2, 4.3, z + 12.5], at: [x - 0.1, 1.15, z + 0.3], fov: 20, fovTo: stop ? 17.5 : 19 },
    { from: [x + 15.5, 4.3, z - 3.0], to: [x + 14.9, 4.2, z - 2.9], at: [x - 0.1, 1.15, z], fov: 20, fovTo: stop ? 17.5 : 19 },
    { from: [x - 3.0, 4.6, z + 16.5], to: [x - 2.9, 4.5, z + 15.9], at: [x - 0.1, 1.15, z + 0.3], fov: 20, fovTo: stop ? 17.5 : 19 } ] };
}
/** The doors are shut, no light turns. It leaves at walking pace, and they stay where they stand. */
function lastWay(S, k) {
  const v = S.arrive(VAN.AMBULANCE); S.hidden = true; if (!v) return { d: 0 };
  S.clearRoad(v); S.atVehicle(v); v.doors.fill(0); v.doorT.fill(0); v.solemn = true;
  const back = -v.spec.L / 2, P = [["m1", "MARSHAL", -1, 1.55, 0], ["m2", "MARSHAL", -1, 1.75, -1.15], ["f1", "FIRE", -1, 1.65, -2.35], ["m3", "MARSHAL", -1, -1.60, -0.15], ["aid", "MEDIC", 0, -1.75, -1.30], ["m4", "MARSHAL", -1, -1.62, -2.45]];
  for (const [n, role, look, x, z] of P) { const p = S.who(n, role, look).at(x, back - 0.7 + z, x > 0 ? -0.35 : 0.35).pose("BOWED", 0); if (!S.free(p.x, p.z, 0.3)) p.shown = false; }
  const two = S.who("m2"), one = S.who("m1"); two.hand(L, () => { const o = two._o ??= [0, 0, 0]; o[0] = one.x + 0.02; o[1] = one.y + 1.34; o[2] = one.z - 0.13; return o; }, 0, "FLAT"); // a hand on a shoulder
  S.do(1.6, () => S.depart(v, true));
  const after = () => { const p = S.leaving ?? v, o = S._after ??= [0, 0, 0]; o[0] = p.x; o[1] = p.y + 1.4; o[2] = p.z; return S.local(o, S._after2 ??= [0, 0, 0]); };
  const at = () => { const p = after(), o = S._after3 ??= [0, 0, 0]; o[0] = mix(0, p[0], 0.45); o[1] = 1.25; o[2] = mix(back - 1.4, p[2], 0.42); return o; };
  return { d: 11, tells: 2, still: true, see: [S.put(1.6, 1.4, back - 1.4), S.put(-1.6, 1.4, back - 1.4)], cams: [
    { from: [0.4, 2.4, back - 12.5], at, fov: 23 }, { from: [5.6, 2.4, back - 11.0], at, fov: 24 }, { from: [-5.6, 2.4, back - 11.0], at, fov: 24 }, { from: [9.5, 2.6, back - 4.0], at, fov: 27 } ] };
}

const first = (S, k, name) => (S.sc.upside ? [shot("on its side", tipped, k), shot("they turn it over", turnOver, k)] : [shot(name, arrive, k)]);
const shot = (name, fn, k) => ({ name, play: (S) => fn(S, k) });
export const SCENES = {
  shaken: (S, k) => { S.wanted = [VAN.MEDICAL, VAN.PICKUP]; return [...first(S, k, "he is all right"), shot("out by himself", helpedOut, k), shot("over the side", overTheSide, k), k.take ? shot("the blanket", sits, k) : shot("his breath", breath, k), shot("to the medical car", away, k), shot("driven off", drivenOff, k)]; },
  helped: (S, k) => { S.wanted = [VAN.MEDICAL, VAN.PICKUP]; return [...first(S, k, "he tries"), shot("the doctor", talk, k), shot("under the arms", helpedOut, k), shot("over the side", overTheSide, k), shot("away", away, k), shot("the blanket", sits, k), shot("driven off", drivenOff, k)]; },
  carried: (S, k) => { S.wanted = [VAN.MEDICAL, VAN.AMBULANCE, k.trapped ? VAN.TRUCK : VAN.PICKUP]; return [...first(S, k, "they come"), ...(k.trapped ? [shot("his legs are stuck", noAnswer, k), shot("cut free", cutFree, k)] : [shot("do not move", talk, k)]), shot("the lift", lift, k), ...(k.quick ? [] : [shot("onto the stretcher", receive, k)]), shot("strapped", strapped, k), shot("carried", carry, k), shot("loaded", load, k), shot("to hospital", leaves, k)]; },
  unconscious: (S, k) => { S.wanted = [VAN.MEDICAL, VAN.AMBULANCE, k.trapped ? VAN.TRUCK : VAN.PICKUP]; return [...first(S, k, "no answer"), shot("the pulse", noAnswer, k), ...(k.trapped ? [shot("cut free", cutFree, k)] : []), shot("the lift", lift, k), shot("behind the screens", (s, q) => screened(s, q, false), k), shot("carried", carry, k), shot("loaded", load, k), shot("to hospital", leaves, k)]; },
  lost: (S, k) => { S.wanted = [VAN.MEDICAL, VAN.AMBULANCE, k.trapped ? VAN.TRUCK : VAN.PICKUP]; return [...first(S, k, "no answer"), shot("the pulse", noAnswer, k), ...(k.trapped ? [shot("cut free", cutFree, k)] : []), shot("the lift", lift, k), shot("behind the screens", (s, q) => screened(s, q, false), k), shot("they stop", (s, q) => screened(s, q, true), k), shot("the last way", lastWay, k)]; },
};
export { POSES };
