import { InstancedMesh, Matrix4, PlaneGeometry, ShaderMaterial } from "../vendor/three.module.js";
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
  constructor(side, level, stops, ground) {
    this.stops = stops;
    this.ground = ground;
    this.side = side;
    this.level = level;
    this.clock = -10;
    this.reveal = -1;
    this.spots = Array.from({ length: 14 }, (_, i) => {
      const place = welcomePlace(i, side);
      const { x, z } = place;
      // Measure the crossfall once per mark. The pit box origin includes
      // the same 8 mm paving offset as the rest of the apron.
      const y = this.floor(x, z);
      const dx = (this.floor(x + .18, z) - this.floor(x - .18, z)) / .36;
      const dz = (this.floor(x, z + .18) - this.floor(x, z - .18)) / .36;
      return { ...place, c: cos(place.yaw), s: sin(place.yaw), stance: { ...STANCE }, y, dx, dz };
    });
    this.warm = false;
  }
  floor(x, z) {
    const f = this.stops?.frame;
    if (!f || !this.ground) return 0;
    const h = this.ground(f.x + f.c * x + f.s * z, f.z - f.s * x + f.c * z);
    return Number.isFinite(h) ? h + .008 - f.y : 0;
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
      figures.body(crew.rows[i], b.f, 0, p.y, 0);
    }
    if (this.stops?.group) this.shadows(crew);
    this.warm = true;
  }
  // One soft footprint for each boot on the apron. These shrink away
  // as the foot lifts. A boot still on the sidepod casts no ground patch.
  shadows(crew) {
    const { group, frame } = this.stops;
    if (!this.contact) {
      const plane = new PlaneGeometry(.46, .65);
      plane.rotateX(-Math.PI / 2);
      const material = new ShaderMaterial({
        transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2,
        vertexShader: `varying vec2 disc;
          void main() {
            disc = uv * 2.0 - 1.0;
            gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
          }`,
        fragmentShader: `varying vec2 disc;
          void main() {
            float r = dot(disc, disc);
            float w = max(0.0, 1.0 - r);
            gl_FragColor = vec4(.008, .007, .012, .26 * w * w + .36 * exp(-6.0 * r));
          }`,
      });
      this.contact = new InstancedMesh(plane, material, this.spots.length * 2 + 2);
      this.contact.name = "Pit team boot contact";
      this.contact.frustumCulled = false;
      this.contact.renderOrder = 6;
      this.matrix = new Matrix4();
      group.add(this.contact);
    }
    let n = 0;
    const stamp = (x, z, yaw, lift, spot) => {
      const k = Math.max(0, 1 - 4 * Math.max(0, lift));
      if (!k) return;
      this.matrix.makeRotationY(yaw);
      const e = this.matrix.elements;
      const dx = spot?.dx ?? 0, dz = spot?.dz ?? 0;
      e[1] = e[0] * dx + e[2] * dz;
      e[9] = e[8] * dx + e[10] * dz;
      for (const i of [0, 1, 2, 8, 9, 10]) e[i] *= k;
      const floor = spot ? spot.y + dx * (x - spot.x) + dz * (z - spot.z) : this.floor(x, z);
      this.matrix.setPosition(x + .043 * sin(yaw), floor + .011, z + .043 * cos(yaw));
      this.contact.setMatrixAt(n++, this.matrix);
    };
    for (let i = 0; i < this.spots.length; i++) {
      for (const f of crew.people[i].feet) stamp(f.x, f.z, f.yaw, f.y, this.spots[i]);
    }
    if (this.feet) for (const leg of this.feet) {
      const p = leg.sole, q = leg.footQ, x = p[0] - frame.x, z = p[2] - frame.z;
      const yaw = Math.atan2(2 * (q[0] * q[2] + q[3] * q[1]), 1 - 2 * (q[0] ** 2 + q[1] ** 2));
      stamp(x * frame.c - z * frame.s, z * frame.c + x * frame.s, yaw - frame.yaw, p[1] - frame.y - this.floor(x * frame.c - z * frame.s, z * frame.c + x * frame.s));
    }
    this.contact.count = n;
    this.contact.instanceMatrix.needsUpdate = true;
  }
  close() {
    if (!this.contact) return;
    this.contact.removeFromParent();
    this.contact.geometry.dispose();
    this.contact.material.dispose();
    this.contact.dispose();
    this.contact = null;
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
