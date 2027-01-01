import { describe, expect, it } from "vitest";
import { SeatBody } from "../public/js/seat-body.js";

const RATES = [30, 60, 144];
/** The body over `seconds` at `hz` pictures a second; input(t) gives what the car does. */
function ride(input, seconds, hz = 60, body = new SeatBody()) {
  const rows = [];
  for (let k = 1; k <= Math.round(seconds * hz); k++) rows.push({ t: k / hz, ...body.step({ dt: 1 / hz, ...input(k / hz) }) });
  return rows;
}
const at = (rows, t) => rows.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a));
/** Half the swing of `key` at `f` swings a second. */
function swing(rows, key, f) {
  let a = 0, b = 0;
  for (const r of rows) { a += r[key] * Math.cos(2 * Math.PI * f * r.t); b += r[key] * Math.sin(2 * Math.PI * f * r.t); }
  return 2 * Math.hypot(a, b) / rows.length;
}

describe("the driver's body in the seat", () => {
  it("goes forward into the belts once under braking, is held there and comes back without a swing", () => {
    const rows = ride((t) => ({ lonG: t > 1 && t < 3 ? -3.5 : 0 }), 6);
    const held = at(rows, 2.9).z;
    expect(held).toBeGreaterThan(8); // about a centimetre nearer to the wheel
    expect(held).toBeLessThan(12);
    expect(at(rows, 1.25).z).toBeGreaterThan(held * 0.75); // quickly in
    expect(at(rows, 3.25).z).toBeGreaterThan(held * 0.35); // slowly out
    expect(Math.abs(at(rows, 4.5).z)).toBeLessThan(1.5);
    let turns = 0;
    for (let k = 2; k < rows.length; k++) {
      const now = rows[k].z - rows[k - 1].z, before = rows[k - 1].z - rows[k - 2].z;
      if (now * before < -1e-12) turns++;
    }
    expect(turns).toBe(1);
    expect(Math.min(...rows.map((r) => r.z))).toBeGreaterThan(-0.01);
    // The view does not nod with it
    expect(Math.max(...rows.map((r) => Math.abs(r.pitch)))).toBe(0);
  });

  it("is pressed to the outside of a corner and back into the seat on the gas", () => {
    const left = at(ride(() => ({ latG: 3 }), 3), 3), right = at(ride(() => ({ latG: -3 }), 3), 3), gas = at(ride(() => ({ lonG: 1.3 }), 3), 3);
    expect(left.x).toBeLessThan(-3.5); // left turn: to the right
    expect(right.x).toBeCloseTo(-left.x, 9);
    expect(gas.z).toBeLessThan(-2.5);
    expect(left.roll).toBeGreaterThan(0.4);
    expect(left.roll).toBeLessThan(0.6); // deg: felt, hardly seen
  });

  it("is hardly moved by a quick flick from left to right", () => {
    const held = Math.abs(at(ride(() => ({ latG: 2.8 }), 3), 3).x);
    for (const f of [0.6, 0.9]) {
      const rows = ride((t) => ({ latG: 2.8 * Math.sin(2 * Math.PI * f * t) }), 8).slice(240);
      expect(held).toBeLessThan(4.5); // mm
      expect(Math.max(...rows.map((r) => Math.abs(r.x)))).toBeLessThan(f < 0.7 ? 3.7 : 3.2);
      expect(Math.max(...rows.map((r) => Math.abs(r.roll)))).toBeLessThan(0.3); // deg
    }
  });

  it("never goes beyond its aim, whatever the load does", () => {
    // Loads that jump at random moments: the body stays between what it has been asked for
    let seed = 7; const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let run = 0; run < 40; run++) {
      const jumps = Array.from({ length: 12 }, () => [rand() * 8, (rand() - 0.5) * 7, (rand() - 0.6) * 6]).sort((a, b) => a[0] - b[0]);
      const now = (t) => jumps.findLast((j) => j[0] <= t) ?? [0, 0, 0];
      const rows = ride((t) => ({ latG: now(t)[1], lonG: now(t)[2] }), 9);
      const most = (i, f) => Math.max(...jumps.map((j) => Math.abs(f(j[i]))));
      expect(Math.max(...rows.map((r) => Math.abs(r.x)))).toBeLessThanOrEqual(4.6 * Math.tanh(most(1, (g) => g) / 2.2) + 1e-9);
      expect(Math.max(...rows.map((r) => Math.abs(r.z)))).toBeLessThanOrEqual(12 * Math.tanh(most(2, (g) => g) / 3) + 1e-9);
    }
  });

  it("answers the load within a third of a second, so that it never leans for the bend before", () => {
    // From a left bend into a right one within half a second, 1.8 g either way
    const rows = ride((t) => ({ latG: 1.8 * Math.tanh((3 - t) * 6) }), 6);
    const over = (key, sign) => rows.find((r) => r.t > 3 && r[key] * sign > 0).t - 3; // when it has changed sides
    expect(over("x", 1)).toBeLessThan(0.3);
    expect(over("roll", -1)).toBeLessThan(0.35);
    const brake = ride((t) => ({ lonG: t > 1 ? -3 : 0 }), 4), held = at(brake, 3.9).z;
    expect(brake.find((r) => r.z > held * 0.63).t - 1).toBeLessThan(0.2);
    expect(at(ride((t) => ({ lonG: t > 1 ? -3 : 0 }), 2, 144), 1.08).z).toBeGreaterThan(2.5); // mm: the first bite is there at once
  });

  it("turns the view no quicker than eyes follow a bend, also when the tail swings", () => {
    const rows = ride((t) => ({ gaze: 0.08 * Math.sign(Math.sin(2 * Math.PI * 0.8 * t)) }), 8, 144);
    for (let k = 1; k < rows.length; k++) expect(Math.abs(rows[k].yaw - rows[k - 1].yaw) * 144).toBeLessThanOrEqual(5 + 1e-6); // deg/s
  });

  it("leaves hardly anything between half a swing and three swings a second", () => {
    for (const f of [0.5, 0.75, 1, 1.5, 2, 3]) {
      const w = (t) => Math.sin(2 * Math.PI * f * t);
      // A fast corner held with small corrections and a pumping pedal: the friction of the belts swallows it
      const held = ride((t) => ({ latG: 2.2 + 0.3 * w(t), lonG: -1 + 0.3 * w(t), gaze: 0.05 }), 24).slice(12 * 60);
      for (const key of ["x", "y", "z"]) expect(swing(held, key, f)).toBeLessThan(0.15); // mm
      for (const key of ["yaw", "roll", "pitch"]) expect(swing(held, key, f)).toBeLessThan(0.05); // deg
      // A car that nods and rocks by a degree on its springs moves the view by a fraction of that
      const rock = ride((t) => ({ pitch: w(t) / 57.3, roll: 0 }), 24).slice(12 * 60);
      const seen = swing(rock.map((r) => ({ t: r.t, all: r.pitch + w(r.t) })), "all", f);
      expect(seen).toBeLessThan(f < 1 ? 0.8 : f < 2 ? 0.45 : 0.25);
    }
  });

  it("is the same at 30, 60 and 144 pictures a second", () => {
    const drive = (t) => ({ // brake, turn in, a quick flick to the other side, out on the gas, over a crest
      lonG: t < 0.5 ? 0.6 : t < 1.7 ? -3.4 : t < 3.4 ? -0.4 : 1.2,
      latG: 3 * Math.tanh((t - 1.6) * 5) * (t > 1.2 && t < 2.6 ? 1 : 0) - 3 * Math.tanh((t - 2.6) * 6) * (t >= 2.6 && t < 3.6 ? 1 : 0),
      gaze: t > 0.9 && t < 2 ? 0.12 : t < 3 && t > 2 ? -0.12 : 0,
      pitch: 0.05 * Math.sin(t * 2.2), roll: 0.02 * Math.sin(t * 3), moving: 1,
    });
    const rides = RATES.map((hz) => ride(drive, 6, hz)), limit = { x: 0.6, y: 0.2, z: 0.9, pitch: 0.12, yaw: 0.25, roll: 0.06, bank: 0.004 };
    for (let t = 0.5; t < 6; t += 0.5) for (const key in limit) {
      const seen = rides.map((rows) => at(rows, t)[key]);
      expect(Math.max(...seen) - Math.min(...seen), key + " at " + t).toBeLessThan(limit[key]);
    }
  });

  it("hums with the road, more at speed and on rough asphalt, and falls silent over a crest", () => {
    const hum = (input) => { const rows = ride(() => input, 4).slice(120); return Math.max(...rows.map((r) => r.rim)) - Math.min(...rows.map((r) => r.rim)); };
    const slow = hum({ speed: 20 }), fast = hum({ speed: 80 }), rough = hum({ speed: 80, rough: 1 });
    expect(slow).toBeLessThan(0.3); // mm
    expect(fast).toBeGreaterThan(slow * 4);
    expect(rough).toBeGreaterThan(fast * 1.5);
    expect(rough).toBeGreaterThan(1.5); // about two pixels of the wheel at 1080p: seen, and its display stays readable
    expect(rough).toBeLessThan(4.6);
    expect(hum({ speed: 80, rough: 1, carried: 0.05 })).toBeLessThan(0.01);
    expect(hum({ speed: 80, rough: 1, latG: 3 })).toBeLessThan(rough * 0.75); // the air holds the car: calm
    // The crest itself: gone within a tenth of a second or two
    const crest = ride((t) => ({ speed: 80, rough: 1, carried: t > 2 ? 0 : 1 }), 3).filter((r) => r.t > 2.35);
    expect(Math.max(...crest.map((r) => r.rim)) - Math.min(...crest.map((r) => r.rim))).toBeLessThan(0.1);
    // The wheel trembles, not the eye
    const eye = ride(() => ({ speed: 80, rough: 1 }), 4).slice(180);
    for (const key of ["x", "y", "z"]) expect(Math.max(...eye.map((r) => r[key])) - Math.min(...eye.map((r) => r[key]))).toBeLessThan(0.02);
    // Never a slow sway, and never the view itself
    const rows = ride(() => ({ speed: 85, rough: 1, tow: 1 }), 20).slice(480);
    for (const f of [0.5, 1, 2, 3]) for (const key of ["x", "y", "z", "rim"]) expect(swing(rows, key, f)).toBeLessThan(0.02);
    expect(Math.max(...rows.map((r) => Math.abs(r.pitch) + Math.abs(r.yaw) + Math.abs(r.roll)))).toBe(0);
  });

  it("feels the wind on the helmet and looks further ahead at speed", () => {
    const slow = new SeatBody(), fast = new SeatBody(), calm = new SeatBody();
    expect(at(ride(() => ({ speed: 20 }), 4, 60, slow), 4).z).toBeGreaterThan(-0.3);
    expect(at(ride(() => ({ speed: 85 }), 4, 60, fast), 4).z).toBeLessThan(-2);
    ride(() => ({ speed: 85, strength: 0 }), 4, 60, calm);
    expect(slow.focus).toBe(0);
    expect(fast.focus).toBeGreaterThan(0.9);
    expect(calm.focus).toBe(0);
  });

  it("gets short knocks from kerbs, gears and the floor, each from its own side", () => {
    const after = (what, seconds = 0.4, hz = 240) => { const body = new SeatBody(); what(body); return ride(() => ({}), seconds, hz, body); };
    const far = (rows, key) => rows.reduce((a, r) => (Math.abs(r[key]) > Math.abs(a) ? r[key] : a), 0);
    const left = after((b) => b.kerb(1, 1)), right = after((b) => b.kerb(-1, 1));
    expect(far(left, "x")).toBeGreaterThan(3); // mm: a real kerb is felt more than a gear
    expect(far(right, "x")).toBeCloseTo(-far(left, "x"), 9);
    expect(far(after((b) => b.gear(1)), "z")).toBeCloseTo(-1, 1); // back into the seat
    expect(far(after((b) => b.gear(-1)), "z")).toBeCloseTo(1, 1);
    expect(far(after((b) => b.strike(1)), "y")).toBeLessThan(-2.5);
    for (const [what, key] of [[(b) => b.kerb(1, 1), "x"], [(b) => b.gear(1), "z"], [(b) => b.strike(1), "y"]]) {
      const rows = after(what), most = Math.abs(far(rows, key));
      expect(Math.max(...rows.filter((r) => r.t > 0.2).map((r) => Math.abs(r[key])))).toBeLessThan(most * 0.05); // over in a fifth of a second
      for (const r of rows) expect(Math.abs(r.pitch) + Math.abs(r.yaw) + Math.abs(r.roll)).toBe(0); // the world does not jump
    }
    // Getting onto the kerb jolts wheel and hands, the teeth after it hardly
    expect(far(left, "rim")).toBeGreaterThan(2);
    expect(far(after((b) => b.kerb(1, 1, false)), "rim")).toBeLessThan(1);
    // At 30 pictures a second a knock is still there
    for (const hz of RATES) expect(far(after((b) => b.kerb(1, 1), 0.4, hz), "x")).toBeGreaterThan(2.2);
    // A long kerb is a patter of ten a second at most
    const body = new SeatBody(); let knocks = 0;
    ride(() => { body.kerb(1, 1); if (body.kerbs.age === 0) knocks++; return {}; }, 3, 60, body);
    expect(knocks).toBeGreaterThan(20);
    expect(knocks).toBeLessThan(33);
  });

  it("comes loose in the back when the rear slides, and flies on when the car stops", () => {
    const held = at(ride(() => ({ latG: 2.5 }), 2), 2).x, loose = at(ride((t) => ({ latG: 2.5, slide: t > 1.4 ? 1 : 0 }), 2), 2).x;
    expect(Math.abs(loose)).toBeLessThan(Math.abs(held) * 0.65);
    const body = new SeatBody(); body.hit(0, 0, -1, 1); // into a wall
    expect(Math.max(...ride(() => ({}), 0.5, 60, body).map((r) => r.z))).toBeGreaterThan(15);
  });

  it("breathes slowly on a straight, holds the breath in a fast corner for some seconds, and breathes harder late in a race", () => {
    const breaths = (rows) => rows.filter((r, k) => k && r.flow > 0 && rows[k - 1].flow <= 0).length;
    const breathe = (input, seconds, body = new SeatBody()) => {
      const rows = [];
      for (let k = 1; k <= seconds * 60; k++) { body.step({ dt: 1 / 60, speed: 75, ...input(k / 60) }); rows.push({ t: k / 60, flow: body.breath.flow, effort: body.breath.effort }); }
      return rows;
    };
    const fresh = breathe(() => ({}), 60), late = breathe(() => ({ tired: 1 }), 60);
    expect(breaths(fresh)).toBeGreaterThan(16);
    expect(breaths(fresh)).toBeLessThan(24);
    expect(breaths(late)).toBeGreaterThan(breaths(fresh) * 1.3);
    expect(late.at(-1).effort).toBeGreaterThan(fresh.at(-1).effort + 0.3);
    const corner = breathe((t) => ({ latG: t > 10 && t < 13 ? 3 : 0 }), 16);
    expect(corner.filter((r) => r.t > 10.1 && r.t < 12.9).every((r) => r.flow === 0)).toBe(true);
    expect(Math.min(...corner.filter((r) => r.t > 13 && r.t < 14.2).map((r) => r.flow))).toBeLessThan(-0.3); // let go behind it
    const long = breathe(() => ({ latG: 3 }), 8);
    expect(long.filter((r) => r.t > 4.5).some((r) => r.flow !== 0)).toBe(true); // nobody holds it for ever
  });

  it("tells what the belts and the wind do, and pulls the belts tight once before the start", () => {
    const body = new SeatBody(), heard = [];
    ride((t) => { heard.push([t, body.belts]); return { lonG: t > 1 ? -3.5 : 0, speed: 80 }; }, 3, 60, body);
    expect(Math.max(...heard.filter(([t]) => t > 1 && t < 1.3).map(([, b]) => b))).toBeGreaterThan(0.6);
    expect(Math.max(...heard.filter(([t]) => t > 2 || t < 0.9).map(([, b]) => b))).toBeLessThan(0.05); // held: quiet
    expect(body.visorWind).toBeGreaterThan(0.8);
    const grid = new SeatBody(), rows = ride((t) => ({ strapped: t > 1 }), 3, 60, grid);
    expect(rows[10].y).toBeCloseTo(5, 6);
    expect(Math.abs(rows.at(-1).y)).toBeLessThan(0.05);
    expect(grid.visor).toBeGreaterThan(0.98);
    expect(new SeatBody().step({}).y).toBeCloseTo(0, 9);
  });

  it("stays where it is in a pause, and starts afresh after a jump to another place", () => {
    const body = new SeatBody(), braking = { lonG: -3.5, latG: 2, gaze: 0.1, pitch: 0.02, speed: 60 };
    const before = { ...ride(() => braking, 1, 60, body).at(-1) };
    const pause = ride(() => ({ ...braking, idle: true }), 1, 60, body).at(-1);
    for (const key of ["x", "y", "z", "pitch", "yaw", "roll"]) expect(pause[key]).toBe(before[key]);
    expect(body.belts).toBe(0);
    const after = body.step({ ...braking, dt: 1 / 60 }); // and goes on without a jerk
    expect(Math.abs(after.z - before.z)).toBeLessThan(0.3);
    const jump = body.step({ ...braking, pitch: -0.05, idle: true });
    expect(Math.abs(jump.x) + Math.abs(jump.z) + Math.abs(jump.pitch) + Math.abs(jump.yaw)).toBe(0);
  });

  it("is still when the driver chooses calm, and starts level on a hill", () => {
    for (const r of ride((t) => ({ latG: 3 * Math.sin(t), lonG: -3, gaze: 0.1, speed: 80, rough: 1, tow: 1, strength: 0 }), 3)) {
      expect(Math.abs(r.x) + Math.abs(r.y) + Math.abs(r.z) + Math.abs(r.yaw) + Math.abs(r.roll) + Math.abs(r.rim)).toBe(0);
    }
    const hill = new SeatBody().step({ pitch: 0.1, roll: 0.05 }).pitch; // deg: on a slope of 5.7 degrees the eyes stay a little nearer to the horizon
    expect(hill).toBeLessThan(0);
    expect(hill).toBeGreaterThan(-0.8);
  });
});
