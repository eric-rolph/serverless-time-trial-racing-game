// The people of the pits who do not touch the car: engineers at the screens of the garages and on the pit wall, and
// mechanics who watch from the door. They stand where the building was made for them, breathe, shift their weight, look
// up when a car comes in and look back at their screens.
import { Body, GRIP } from "./pit-body.js";
import { CREW_A, CREW_B, ENGINEER_M, ENGINEER_W } from "./pit-figures.js";

const NEAR = 45;                                 // metres from the eye within which they move
const STAND = [
  { hip: 0.885, back: 0, lean: 0.03, left: [0.12, 0.13, 0.16, 0], right: [-0.12, 0.09, -0.16, 0] },
  { hip: 0.878, back: -0.02, lean: 0.02, sx: 0.03, tilt: 0.03, left: [0.13, 0.10, 0.30, 0], right: [-0.14, 0.16, -0.22, 0] },
  { hip: 0.878, back: -0.02, lean: 0.05, sx: -0.03, tilt: -0.03, left: [0.15, 0.18, 0.25, 0], right: [-0.11, 0.09, -0.30, 0] },
];
const SIT = { hip: 0.885, back: -0.02, lean: 0.10, left: [0.12, 0.40, 0.10, 0], right: [-0.12, 0.36, -0.10, 0] };

export class PitStaff {
  /** list: [{ x, y, z, yaw, seated, helmeted, color }] in the frame of the figures. */
  constructor(list) {
    this.people = list.map((p, i) => ({ ...p, i, body: new Body(20 + i * 2.3), row: -1, kind: p.board ? ENGINEER_M : p.helmeted ? (i % 2 ? CREW_A : CREW_B) : i % 3 === 1 ? ENGINEER_W : ENGINEER_M, made: false, wait: i * 0.13, seen: 0 }));
  }

  dress(figures, look) { for (const p of this.people) if (p.row < 0) p.row = figures.take(p.kind, look(p)); }
  /** The board the one at the wall holds: his hands follow it. */
  give(board) { this.board = board; }
  forget() { for (const p of this.people) { p.row = -1; p.made = false; } }

  /** car: [x, z] of the car they look at when it is near, or null. */
  update(dt, figures, eye, car) {
    for (const p of this.people) {
      if (p.row < 0) continue;
      const far = Math.hypot(eye[0] - p.x, eye[1] - p.z); if (p.made && far > (p.board ? 320 : NEAR)) continue;
      const b = p.body, s = Math.sin(p.yaw), c = Math.cos(p.yaw), t = b.clock;
      if (!p.made) { p.made = true; b.fresh = true; b.floor = p.seated ? 0.37 : 0; }
      b.haste = 3; const st = p.seated ? SIT : STAND[(p.i + Math.floor(t / 17 + p.i * 0.37)) % 3]; b.place(p.x, p.z, p.yaw, st);
      if (p.board && this.board) { // beside the pole, turned to the cars that come, the hand at the wall nearer to the board
        const B = this.board, G = B.side, a = B.poleA, h = B.poleB, wide = [G * 0.05, 0.34], o = B.out, w = Math.min(1, o * 1.6), yaw = Math.atan2(-G * (0.75 - 0.45 * w), -0.66 - 0.29 * w); b.haste = 6;
        b.place(p.x + wide[0] - G * 0.12 * o, p.z + wide[1] - 0.36 * w, yaw, STAND[o > 0.3 ? 0 : 1]); b.look[0] = p.x - G * (2 + 4 * o); b.look[1] = 1.4; b.look[2] = p.z - 6 - 4 * o;
        const up = 1 - Math.min(1, o * 2.2); // the pole stands beside him, or lies across the wall
        b.hold(G > 0 ? 0 : 1, "board", a[0], a[1] - p.y, a[2], 0, -0.35 + up * 0.35, -1, -G * up * 0.3 - G * (1 - up) * 0.2, -(1 - up) * 0.6 - up * 0.2, 0.2, GRIP.TUBE, 0.3);
        b.hold(G > 0 ? 1 : 0, "board", h[0], h[1] - p.y, h[2], 0, -0.35 + up * 0.35, -1, -G * up * 0.3 - G * (1 - up) * 0.2, -(1 - up) * 0.6 - up * 0.2, 0.2, GRIP.TUBE, 0.3);
        figures.body(p.row, b.solve(dt), 0, p.y, 0); continue;
      }
      const watch = car && Math.hypot(car[0] - p.x, car[1] - p.z) < 14 && (p.i % 4 !== 3 || t % 5 < 3);
      const glance = Math.sin(t * 0.37 + p.i * 1.9);
      if (watch) { b.look[0] = car[0]; b.look[1] = 0.7 - p.y; b.look[2] = car[1]; } else { const a = p.yaw + (glance > 0.6 ? 0.45 : glance < -0.7 ? -0.35 : 0.05); b.look[0] = p.x + Math.sin(a) * 1.5; b.look[1] = (p.seated ? 1.32 : p.helmeted ? 1.5 : 1.30) + 0.05 * glance; b.look[2] = p.z + Math.cos(a) * 1.5; }
      const X = (l, f) => p.x + c * l + s * f, Z = (l, f) => p.z - s * l + c * f, tap = 0.008 * Math.max(0, Math.sin(t * 7)) * (glance > 0 ? 1 : 0);
      if (p.seated) { b.hold(0, "desk", X(0.17, 0.40), 1.045, Z(0.17, 0.40), 0, -1, 0.1 * c, s, -0.1, c, GRIP.WHEEL, 0.3); b.hold(1, "desk", X(-0.15, 0.42), 1.045 + tap, Z(-0.15, 0.42), 0, -1, 0.1 * c, s - 0.3 * c, -0.1, c + 0.3 * s, GRIP.LOOSE, 0.3); }
      else if (p.helmeted) { b.rest(0); b.rest(1); }
      else if (p.i % 2) { b.hold(1, "ear", X(-0.105, 0.03), 1.60, Z(-0.105, 0.03), c, 0, -s, s * 0.3, 1, c * 0.3, GRIP.LOOSE, 0.4); b.rest(0); }
      else { b.hold(0, "screen", X(0.16, 0.34), 1.03, Z(0.16, 0.34), 0, -1, 0, s, 0, c, GRIP.WHEEL, 0.3); b.hold(1, "screen", X(-0.14, 0.35), 1.03 + tap, Z(-0.14, 0.35), 0, -1, 0, s, 0, c, GRIP.LOOSE, 0.3); }
      figures.body(p.row, b.solve(dt), 0, p.y, 0);
    }
  }
}
