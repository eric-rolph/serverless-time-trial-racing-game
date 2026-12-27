import { GRIP, smooth } from "./pit-body.js";

// Draw the existing pit team in their own uniforms, leaving a car's width
// between them. The space either side of the cockpit belongs to the driver.
const STANCE = { hip: .875, back: -.02, lean: .025, left: [.14, .045, .16, 0], right: [-.14, -.05, -.18, 0] };
const FIST = [1.4, 1.5, 1.1];
const sin = Math.sin, cos = Math.cos;

export function welcomePlace(i, side) {
  const row = Math.floor(i / 2), end = i % 2 ? -1 : 1;
  const x = side * (row % 2 ? -1.74 : 1.65);
  const z = end * (1.37 + Math.floor(row / 2) * 1.09 + (row % 2) * .11);
  return { x, z, yaw: Math.atan2(-x, -.72 * z) };
}

// Different people notice at different times. After the helmet comes off,
// the front row starts a second round, the back row joins in down the line.
export class Welcome {
  constructor(side, level) {
    this.side = side;
    this.level = level;
    this.clock = -10;
    this.reveal = -1;
    this.spots = Array.from({ length: 14 }, (_, i) => {
      const place = welcomePlace(i, side);
      return { ...place, c: cos(place.yaw), s: sin(place.yaw), stance: { ...STANCE } };
    });
    this.warm = false;
  }
  draw(dt, crew, figures) {
    // Use the assigned rows only. No jack, guns, hoses or spare tyres are
    // in the mechanics' hands during a welcome.
    crew.hide(figures);
    if (!crew.rows) return;
    for (let i = 0; i < this.spots.length; i++) {
      const b = crew.people[i], p = this.spots[i];
      if (!this.warm) b.fresh = true;
      this.pose(b, p, i);
      b.solve(dt);
      figures.body(crew.rows[i], b.f, 0, crew.room.floor(p.x), 0);
    }
    this.warm = true;
  }
  pose(b, p, i) {
    const { level, clock, reveal } = this;
    const seed = (i * .618034 + .23) % 1, side = i % 2 ? -1 : 1;
    const inWave = reveal >= 0 && clock >= reveal;
    const lag = inWave ? .22 * (p.z + 4.7) : seed * 1.5;
    const t = clock - (inWave ? reveal : -2) - lag;
    const cycle = t * (1 + .19 * seed);
    const beat = sin(cycle * (5 + level * .95));
    const on = t > 0 && (cycle % (6.2 + seed) < 1.8 + level * .82);
    const joins = seed < .25 + .19 * level;
    const action = !on || !joins ? "watch"
      : inWave && level > 2 && t < 1.65 ? "wave"
      : level > 2 && i % 4 === 1 ? "dance"
      : level > 1 && i % 3 === 0 ? "punch"
      : level > 0 && i % 5 === 2 ? "salute" : "clap";
    const sway = action === "dance" ? sin(cycle * 5.4) : 0;
    const nod = !joins ? smooth(.5 - .5 * cos(cycle * 3.8)) : 0;
    const st = p.stance;
    st.hip = .881 - (action === "dance" ? .045 * (1 + beat) : .012 * nod);
    st.sx = .041 * sway;
    st.lean = .023 + .044 * nod + (action === "clap" ? .045 : 0);
    st.tilt = .15 * sway;
    st.twist = -.21 * sway;
    b.place(p.x, p.z, p.yaw, st);
    b.look[0] = this.side * (clock < 6 ? 0 : clock < 21 ? .56 : 1.55);
    b.look[1] = clock < 6 ? .86 : clock < 21 ? 2.13 : 1.61;
    b.look[2] = clock < 0 ? clock * 3 : .16;
    b.quick = 3.6;
    for (let k = 0; k < 2; k++) {
      const h = k ? -1 : 1;
      let x, y, z, nx, ny, nz, dx, dy, dz, grip = GRIP.OPEN;
      if (action === "clap") {
        // hold() targets the skin surface. A light squeeze seats the
        // padded palms and the angled fingers pass beside the other thumb.
        const gap = -.005 + .112 * smooth((.5 - .5 * cos(cycle * (10.1 + level * 1.65))) * 1.12);
        x = h * gap; y = 1.34 + .018 * beat + h * .012; z = .444 - h * .022;
        nx = -h; ny = 0; nz = 0; dx = 0; dy = sin(.95 + .3 * h); dz = cos(.95 + .3 * h);
      } else if (action === "salute" && side === h) {
        x = h * .162; y = 1.61; z = .159;
        nx = 0; ny = -.88; nz = .23; dx = -h; dy = .1; dz = -.24;
      } else if (action === "wave" || action === "dance" || (action === "punch" && h === side)) {
        const raise = action === "wave" ? sin(Math.PI * t / 1.65) : .5 + .5 * beat * (action === "dance" ? h : 1);
        x = h * (.29 + .045 * raise) + .093 * sway;
        y = 1.43 + .37 * raise; z = .32 - .17 * raise;
        nx = -.32 * h; ny = 0; nz = .88; dx = h * .21; dy = 1; dz = .1;
        if (action !== "wave") grip = FIST;
      } else { b.rest(k); continue; }
      b.hold(k, action, p.x + p.c * x + p.s * z, y, p.z - p.s * x + p.c * z,
        p.c * nx + p.s * nz, ny, -p.s * nx + p.c * nz,
        p.c * dx + p.s * dz, dy, -p.s * dx + p.c * dz, grip, .32);
    }
  }
}
