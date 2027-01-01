/**
 * medical-ride.js: the doctor's car takes him along. Two pictures for rescue-medical.js, told like those of medical-scenes.js:
 *
 *   intoTheCar(S, k)     he is led to the rear door on the side away from the road. One opens it and shuts it again, the doctor holds a hand
 *                        between his head and the edge of the roof, he sits down sideways and turns in as everybody does who gets in there
 *   onTheWay(S, k)       the car drives to the medical centre, calmly, and the camera goes with it
 *
 * The way in is the one of rescue-boarding.js, played by the driver's own body (_seatIn of driver-scene.js). The doctor sits beside him.
 */
import { AT } from "./driver-figure.js";
import { boardWay } from "./rescue-boarding.js";
import { clamp, ease, mix } from "./medical-people.js";

const PI = Math.PI, L = 0, R = 1, PICKUP = 0, MEDICAL = 1;
const ROOF = [0.705, 1.75];                  // edge of the roof over the rear doors: where his hand goes (ROOF_HAND of rescue.js)
export const OPEN = [0.35, 1.55], IN = 3.5;  // s: the door goes open; he begins to sit down
const SHUT = 1.25;                           // s: how long the door takes to close

const NEXT = { x: 0, y: 0, z: 0, yaw: 0 };
/** Where the vehicle will be at the end of this frame: people and camera are placed before the vehicles move, and at 12 m/s he would sit 20 cm behind his seat. */
export function ahead(v, dt = 0) {
  const a = v.yaw + (v.yawRate || 0) * dt * 0.5, s = v.v * dt; NEXT.x = v.x + Math.sin(a) * s; NEXT.y = v.y; NEXT.z = v.z + Math.cos(a) * s; NEXT.yaw = v.yaw + (v.yawRate || 0) * dt; return NEXT;
}
/** The frame of the vehicle for his body. */
export function ridesIn(S, v, dt = 0) {
  const F = S.m.frames[AT.OTHER], n = ahead(v, dt); F.p[0] = n.x; F.p[1] = n.y; F.p[2] = n.z; F.q[0] = F.q[2] = 0; F.q[1] = Math.sin(n.yaw / 2); F.q[3] = Math.cos(n.yaw / 2);
}

/** A place beside the car, as far out as the barrier lets somebody stand who moves his feet there. */
function outward(S, d, x, z) { while (x > 1.3 && !S.free(d * x, z, 0.62)) x -= 0.1; return [d * x, z]; }

export function intoTheCar(S, k) {
  const v = S.arrive(MEDICAL) ?? S.arrive(PICKUP), Q = S.rescue; S.van = v;
  if (!v) { S.hidden = true; return { d: 0 }; }
  S.atVehicle(v); v.doors.fill(0); v.doorT.fill(0);
  let d = v.side > 0 ? 1 : -1; if (!Q._doorFree(v, d > 0 ? 2 : 3) && Q._doorFree(v, d > 0 ? 3 : 2)) d = -d; // the verge, unless something stands there
  const n = d > 0 ? 2 : 3, bone = 5 + n, hinge = v.pivots[bone], W = v.spec.W / 2, D = [d * (W + 0.50), hinge[2] - 0.80], m = S.m, a = S.actor;
  const ride = a.ride = { vehicle: v, side: d, door: D, seat: [d * 0.42, 0.62, hinge[2] - 0.74], floor: 0.32, way: boardWay(v.kind, n), roof: ROOF };
  S.rideDoor = n;
  const near = d > 0 ? R : L, far = 1 - near; // of somebody who looks along the car to the front: the hand toward it
  // he comes the last two steps from outside, turns his back to the seat and sits down
  S.dStand(D[0] + d * 1.45, D[1] - 0.22, -d * PI / 2, true); m.air.to(0.8, 0); S.dBend(k.leg || k.chest ? 0.16 : 0.09, 0, 0, 0); S.dYaw = S.worldYaw(-d * PI / 2);
  S.dWalk(D[0] + d * 0.13, D[1] - 0.03, k.leg ? 0.52 : 0.62); ridesIn(S, v);
  const m1 = S.who("m1"), m2 = S.who("m2"), aid = S.who("aid", "MEDIC", 0), doc = S.who("doc", "MEDIC", 1), head = S.bone("head");
  // at his elbow until he turns, then a step back
  const arm = d > 0 ? R : L, elbow = () => S.local(m.body.limbs[S._i(arm)].elbow, S._el ??= [0, 0, 0]);
  const free = (x, z) => outward(S, d, x, z);
  m1.at(...free(W + 2.22, D[1] - 0.86), -d * PI / 2 + d * 0.5).pose("STAND", 0, { SB: 0.10 }).hand(near, () => { const q = elbow(); q[1] -= 0.06; return q; }, 0, "CRADLE", 0.4).walk(0.55, [[D[0] + d * 0.95, D[1] - 0.80]], -d * PI / 2 + d * 0.45).look(head);
  S.do(1.75, () => m1.letGo(0.5)); S.do(2.0, () => m1.walk(0.8, [free(W + 2.25, D[1] - 1.35)], -d * PI / 2 + d * 0.5, true)); S.do(3.4, () => m1.pose("EASY", 0.8));
  // the door by its edge: he goes round with it on its outer side, holds it, and shuts it when the feet are in
  const door = { u: 0, v: 0 }, edge = () => { const e = v.bones[bone].matrixWorld.elements, w = clamp(door.u * 5, 0, 1), g = ease((door.u - 0.02) / 0.34), x = hinge[0] + d * (0.14 - 0.02 * w * (1 - g)), y = mix(1.06, 1.27, g), z = hinge[2] - mix(0.86 + 0.05 * w, 0.52, g), // flat on it while it is shut, then along it to the middle as he goes round
      o = S._ed ??= [0, 0, 0]; o[0] = e[0] * x + e[4] * y + e[8] * z + e[12]; o[1] = e[1] * x + e[5] * y + e[9] * z + e[13]; o[2] = e[2] * x + e[6] * y + e[10] * z + e[14]; return S.local(o, o); };
  let shut = Infinity;
  const swing = 1.22, room = (u) => { const x = (aid.x + aid.offX - hinge[0]) * d - 0.02, z = hinge[2] - aid.z - aid.offZ, s = Math.sin(u * swing), c = Math.cos(u * swing), l = clamp(x * s + z * c, 0, 0.92); return Math.hypot(x - s * l, z - c * l); }; // from him to the leaf
  S.every((t, dt) => {
    let u = t < shut ? ease((t - OPEN[0]) / (OPEN[1] - OPEN[0])) : 1 - ease((t - shut) / SHUT);
    if (t < shut && u > door.u) { door.v = u < 0.995 && room(u + 0.10) < 0.54 ? Math.max(0, door.v - dt * 5) : Math.min(1.0, door.v + dt * 2.2); u = Math.min(u, door.u + dt * door.v); } // it does not go faster than he gets out of its way
    if (v.doors[n] !== u) { v.doors[n] = v.doorT[n] = u; v.poseDoor(n); } door.u = u; });
  const outer = d > 0 ? R : L, A = [[d * (W + 0.72), hinge[2] - 0.52], [d * (W + 1.00), hinge[2] - 0.04], [d * (W + 0.72), hinge[2] + 0.34]], AY = -d * PI * 0.55;
  aid.at(...A[0], AY).pose("STAND", 0, { SB: 0.12 }).hand(outer, edge, 0, "PALM").look(edge);
  S.do(OPEN[0] - 0.3, () => aid.walk(1.05, [A[1], A[2]], PI - d * 0.12, true)); S.do(OPEN[1] + 0.2, () => aid.look(head));
  // the doctor beside the opening, on the other side of it
  doc.at(d * (W + 0.44), hinge[2] - 1.56, 0).pose("STAND", 0, { SB: 0.12, SY: d * 0.10 }).look(head);
  S.do(1.2, () => S.say("doctor", k.dizzy ? "We go to the medical centre. Slowly." : "We have a look at you in the medical centre."));
  const over = () => { const q = head(), h = S._ov ??= [0, 0, 0]; h[0] = q[0]; h[2] = q[2]; h[1] = q[1]; h[1] = Math.min(h[1] + 0.20, 1.72); // not through the roof
     h[0] += d * 0.05; h[2] -= 0.03; return h; };
  S.do(IN - 0.1, () => doc.hand(near, over, 0.6, "FLAT").pose("STAND", 0.6, { SB: 0.24, SY: d * 0.05 }));
  const clear = S.put(d * (W + 0.34), 1.22, hinge[2] - 1.0); // straight out of the opening first: the arm swings back past the pillar, not through it
  S.do(IN + 2.9, () => doc.hand(near, clear, 0.45, "FLAT").pose("STAND", 0.8)); S.do(IN + 3.4, () => doc.hand(near, null, 0.7));
  m2.at(...free(W + 3.2, D[1] + 0.35), -d * PI / 2 - d * 0.1).pose("STAND", 0).look(head); S.helmetIn(m2); // with his helmet
  // he sits down: his own body does it, step by step
  let gen = null, wait = 0, seated = 0;
  S.do(2.15, () => { S.go = null; S.dYaw = S.worldYaw(d * PI / 2 * 0.97); S.dRest(0, 0.5); S.dRest(1, 0.5); S.dLook(AT.SELF, 0, 0.9, 3, 3); }); // the back to the seat
  S.every((t, dt) => {
    ridesIn(S, v);
    if (t < IN || seated) return;
    if (!gen) { gen = a._seatIn(ride, d); a.st.phase = "gets in"; }
    if ((wait -= dt) > 0) return;
    const r = gen.next(); wait = r.value || 0;
    if (r.done) {
      seated = t; shut = t + 0.35; S.seatedIn = v;
      for (let i = 0; i < 2; i++) { const s = i ? -1 : 1; m.hand(i, AT.PELVIS, [s * 0.12, 0.10, 0.36], [-s * 0.1, -0.1, 1], [0, -1, 0], 0.7, { grip: "soft" }); }
      m.lookFree(3); a.st.phase = "in the car"; S.do(S.t + 0.3, () => aid.walk(0.9, [A[1], [A[0][0], A[0][1] + 0.08]], AY, true)); // and he pushes it to
    }
  });
  let round = false;
  S.every((t) => { if (seated && !round && t > seated + 0.3) { round = true; doc.walk(1.25, [[d * (W + 0.35), -v.spec.L / 2 - 0.15], [d * 0.3, -v.spec.L / 2 - 0.55], [-d * (W + 0.4), -v.spec.L / 2 - 0.2], [-d * (W + 0.55), -1.4]]).look(null); } });
  S.every((t) => { if (!S._left && t > shut + SHUT + 0.15) { S._left = true; aid.letGo(0.5).walk(0.9, [free(W + 1.4, hinge[2] - 0.2)], AY, true); } }); S._left = false;
  const at = () => { const p = S.local(m.body.pelvis, S._at ??= [0, 0, 0]); return [mix(p[0], d * (W + 0.2), 0.45), 1.08, mix(p[2], hinge[2] - 0.7, 0.6)]; };
  return { d: 10, tells: 2, see: [head, S.put(d * (W + 0.25), 1.2, hinge[2] - 0.7)], follow: 2.6, cams: [
    { from: [d * 5.6, 1.75, -3.3], to: [d * 5.2, 1.7, -3.0], at, fov: 29 }, { from: [d * 6.2, 1.75, -1.6], to: [d * 5.8, 1.7, -1.5], at, fov: 29 },
    { from: [d * 4.6, 1.8, -5.0], to: [d * 4.3, 1.75, -4.7], at, fov: 29 }, { from: [d * 6.4, 1.8, 1.8], at, fov: 28 } ] };
}

/** With him, all the way: past the others, then along the road beside the rear window. */
export function onTheWay(S, k, later) {
  const v = S.van; if (!v || v.state === 0) { S.hidden = true; return { d: 0 }; }
  const d = S.rideDoor === 3 ? -1 : 1, m = S.m, back = -v.spec.L / 2;
  S.atVehicle(v); ridesIn(S, v);
  const seat = () => { // as he has sat down
    const w = boardWay(v.kind, S.rideDoor), q = w.V; S.dStand(0, 0, 0, true); S.lain = false; m.hipsAuto = false; m.props.helmet.on = false; ridesIn(S, v);
    m.pelvis(AT.OTHER, [d * q[0], q[1], q[2]], 0, q[4] * 0.45, 0, 0); m.bend(q[4] * 0.55 + 0.05, 0, 0, 0);
    for (let i = 0; i < 2; i++) { const o = (i === 0) === (d > 0) ? 8 : 11, s = i ? -1 : 1; m.foot(i, AT.OTHER, [d * q[o], q[o + 1], q[o + 2]], 0, 0, { knee: [s * 0.1, 0.8, 0.6] }); m.hand(i, AT.PELVIS, [s * 0.12, 0.10, 0.36], [-s * 0.1, -0.1, 1], [0, -1, 0], 0, { grip: "soft" }); }
    m.lookFree(4); m.air.to(0.55, 0); S.warmDriver(24);
  };
  seat(); S.seatedIn = v; S.actor.st.phase = "in the car"; // the vehicles do not wait for him any more
  S.rescue.riders?.guest(v, S.rideDoor ^ 1, "MEDIC", S.seed * 0.137 % 1);
  if (!later) {
    S.clearRoad(v); v.doors.fill(0); v.doorT.fill(0);
    const a = S.who("m1"), b = S.who("m2"), e = S.who("m3"), after = () => S.local([v.x, v.y + 1.0, v.z], S._af ??= [0, 0, 0]); // these stay behind: their places are those of the road, not of the car
    const x = d * 1.55; a.at(x, back - 0.1, -d * 0.6).pose("STAND", 0).look(after); b.at(d * 2.4, back - 1.3, -d * 0.3).pose("STAND", 0).look(after); S.helmetIn(b); e.at(-d * 1.5, back - 1.7, d * 0.2).pose("HIPS", 0).look(after);
    a.hand(d > 0 ? R : L, S.put(d * 0.97, 1.02, back + 0.5), 0, "FLAT"); S.do(0.45, () => a.letGo(0.5)); S.do(0.7, () => a.walk(0.8, [outward(S, d, 2.0, back - 0.5)], -d * 0.7, true)); // two fingers on the wing: go
    S.do(0.8, () => { v.calm = true; S.depart(v); });
    const at = () => { const p = after(), u = clamp((S.t - 1.0) / 1.8, 0, 1), q = 0.35 + 0.62 * u; return [mix(d * 0.3, p[0], q), mix(1.02, p[1], u), mix(-0.8, p[2], q)]; };
    S.every((t, dt) => ridesIn(S, v, dt));
    return { d: 4.4, tells: 2, follow: 6, still: true, see: [S.put(d * 0.9, 1.25, -0.8)], cams: [
      { from: [d * 5.0, 1.8, back - 3.4], at, fov: 31 }, { from: [-d * 5.0, 1.8, back - 3.4], at, fov: 31 }, { from: [d * 6.6, 1.85, 0.6], at, fov: 31 }, { from: [-d * 6.6, 1.85, 0.6], at, fov: 31 } ] };
  }
  // from now on everything is told in the axes of the car while it drives
  const road = v.side > 0 ? -1 : 1;
  S.every((t, dt) => { S.atVehicle(ahead(v, dt)); ridesIn(S, v, dt); });
  S.do(1.2, () => { m.lookAt(AT.OTHER, -d * 0.5, 1.15, -0.5, 3); }); S.do(3.4, () => { m.nod(2, 0.10, 1.1); }); S.do(5.2, () => { m.lookFree(3); });
  return { d: 8.6, tells: 2, rides: v, through: v, then: () => {}, follow: 5, see: [S.put(road * 0.5, 1.2, -0.75)], swing: 0.01, cams: [
    { from: [road * 4.3, 1.55, 2.9], to: [road * 3.6, 1.5, 0.4], at: [road * 0.35, 1.12, -0.55], fov: 33 } ] };
}
