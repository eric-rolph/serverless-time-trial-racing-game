// Training examples in skin space. Run with the rig that will wear the new
// suits, including the inverse bind matrices and both actual arm solvers.
import { writeFileSync } from "node:fs";
import { standing, bones } from "../worker/public/js/crew-figures.js";
import { POSES } from "../worker/public/js/medical-people.js";
import { CH } from "../worker/public/js/crew-space.js";
import { PitCrew } from "../worker/public/js/pit-crew.js";

const rest = standing(), none = [0, 0, 0, 0, 0];
function palette(f) {
  const m = [];
  for (let i = 0; i < f.length; i += 12) for (let c = 0; c < 12; c += 3) {
    for (let r = 0; r < 3; r++) {
      const x = f[i + r] * rest[i + c] + f[i + r + 3] * rest[i + c + 1]
              + f[i + r + 6] * rest[i + c + 2] + (c === 9 ? f[i + r + 9] : 0);
      if (!Number.isFinite(x)) throw Error("invalid pose");
      m.push(+x.toFixed(6));
    }
  }
  return m;
}

function pose(p) {
  const f = new Float64Array(31 * 12);
  f[0] = f[4] = f[8] = 1;
  f[10] = 0.9;
  bones(f, p, none, none, null, null, null);
  return palette(f);
}

const crew = Object.values(POSES).map(pose);
for (const arm of ["L", "R"]) {
  // The signal is rare in random samples. Give the path up and down,
  // the held pose and changing wrist roll enough coverage in both sleeves.
  for (const spread of [0.1, 0.24, 0.51]) for (let i = 0; i <= 16; i++) {
    const t = i / 16, mid = Math.sin(t * Math.PI), p = Float64Array.from(POSES.STAND);
    p[CH[arm + "R"]] = -0.2 + 3.21 * t;
    p[CH[arm + "A"]] = spread + 0.18 * mid;
    p[CH[arm + "E"]] = 0.28 + mid * mid * 0.48;
    p[CH[arm + "T"]] = (spread - 0.24) * 2;
    crew.push(pose(p));
  }
  for (const [r, a, e] of [[1.1, -0.45, 1.1], [0.5, 1.55, 0.23], [-0.81, 0.25, 0.58], [1.2, 0.32, 1.75]]) {
    const p = Float64Array.from(POSES.STAND);
    p[CH[arm + "R"]] = r; p[CH[arm + "A"]] = a; p[CH[arm + "E"]] = e;
    crew.push(pose(p));
  }
}
const pit = [];
for (const side of [-1, 1]) {
  const team = new PitCrew(0.42, side, true);
  const car = { x: 0, z: 0, y: 0.3, yaw: 0, v: 0, lift: 0, hurt: true, near: true, coming: true,
    serving: false, released: false, unseen: false, prog: 0, corner: [0, 0, 0, 0],
    wheels: [0, 1, 2, 3].map(k => [k % 2 ? -0.84 : 0.84, 0.335, k < 2 ? 1.3 : -1.3]) };
  for (let n = 0; n < 360; n++) {
    car.prog = Math.max(0, Math.min(1, (n - 40) / 294));
    car.serving = n >= 40 && n < 334;
    car.released = n >= 334;
    car.lift = n > 50 && n < 320 ? 0.095 : 0;
    car.wheels.forEach((w, k) => {
      w[1] = 0.335 + car.lift;
      car.corner[k] = Math.min(1, Math.max(0, (n - 52 - k * 3) / 105));
    });
    team.update(1 / 60, car);
    if (n % 24 === 0) for (let i = 0; i < team.people.length; i++)
      if (i % 2 === (n / 24) % 2) pit.push(palette(team.people[i].f));
  }
}
writeFileSync(process.argv[2], JSON.stringify({ crew, pit }));
console.log("Extra poses", crew.length, "trackside and", pit.length, "pit lane");
