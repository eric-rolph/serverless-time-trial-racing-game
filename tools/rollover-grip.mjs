// Measure the drawn arms, not the IK targets. A hand that misses the panel
// entirely is clear of it, so clearance alone cannot say how well this works.
// node tools/rollover-grip.mjs [fps] [seed] [roof|side|both]
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { crashKind, HAND_DEPTH, loadModules, makeRig, measure, Person, readPerson } from "./crew_clip.mjs";
import { HURT } from "./medic_clip.mjs";

const SHOT = "they turn it over";
const POSE = { roof: "upside down", side: "on its side" };

export function rigFor(m, circuit, seed) {
  const bytes = readFileSync(new URL("../assets/tracks/" + circuit + "/track.bin", import.meta.url));
  const track = m.parseTrack(Uint8Array.from(bytes).buffer);
  return makeRig(m, { track, layout: m.buildWorldLayout(track), seed });
}

export function grip(m, rig, { n, pose, hurt, fps }) {
  const kind = { ...crashKind(n * 2), pose: POSE[pose], level: 2, hurt: HURT[hurt], fps,
    fire: false, worldFire: false, two: false, player: true };
  if (!kind.pose || !kind.hurt) throw new Error("Unknown rollover case");
  const last = new Map(), drawn = new Person(), D = new Float64Array(8);
  let count = 0, deep = 0, fast = 0, peak = 0, pressing = 0, close = 0, gap = 0;
  const report = measure(rig, n, { kind, seconds: 24, every: 1 / fps, each(t, dt, wrecks) {
    const stage = rig.rd.medical, car = wrecks[0];
    if (stage?.shot?.name !== SHOT) return;
    for (const p of stage.people) {
      if (!p.used || !p.shown || !p.behind || !p.actor?.active || !p.actor.posed) continue;
      readPerson(rig.cl, p.actor, drawn);
      const C = drawn.C;
      for (const part of [6, 9]) {
        const key = p.name0 + part, o = part * 7, tip = C.slice(o + 3, o + 6), prev = last.get(key);
        if (prev) {
          const speed = Math.hypot(tip[0] - prev[0], tip[1] - prev[1], tip[2] - prev[2]) / dt;
          peak = Math.max(peak, speed);
          if (speed > 3.3) fast++;
        }
        last.set(key, tip);
        let depth = -Infinity;
        for (let i = 0; i <= 4; i++) {
          const at = a => C[o + a] + (tip[a] - C[o + a]) * i / 4;
          const pt = car.local(at(0), at(1), at(2));
          if (!m.space.inCockpit(...pt)) depth = Math.max(depth, C[o + 6] - m.space.nearCar(...pt, car.flags, D));
        }
        count++;
        if (depth > HAND_DEPTH) deep++;
        if (stage.t < 5.15) {
          pressing++;
          if (Math.abs(depth) <= 0.04) close++;
          if (depth < -0.1) gap++;
        }
      }
    }
  }});
  return { count, pressing, close, gap, deep, fast, peak, faults: report.faults.filter(f => f.who.includes(SHOT)) };
}

async function main() {
  const fps = Number(process.argv[2] ?? 30), seed = Number(process.argv[3] ?? 0), pose = process.argv[4] ?? "both";
  if (!Number.isInteger(fps) || fps < 20 || fps > 240 || !Number.isSafeInteger(seed) || seed < 0 ||
      !["roof", "side", "both"].includes(pose)) throw new Error("Use fps 20..240, a nonnegative seed and roof, side or both");
  const m = await loadModules();
  for (const k of (pose === "both" ? ["roof", "side"] : [pose])) {
    const cases = [];
    for (const [i, circuit] of ["gp", "club"].entries()) {
      const rig = rigFor(m, circuit, 5 + i + seed);
      for (const [j, hurt] of Object.keys(HURT).entries()) {
        const n = 100 + i * 7 + j * 3 + (k === "roof" ? 8 : 6) + seed;
        const r = grip(m, rig, { n, pose: k, hurt, fps });
        if (!r.pressing || !Number.isFinite(r.peak)) throw new Error("Incomplete case " + n);
        cases.push({ n, circuit, hurt, ...r });
      }
    }
    const sum = name => cases.reduce((n, r) => n + r[name], 0);
    console.log(JSON.stringify({ pose: k, fps, seed, palms: sum("count"), pressing: sum("pressing"), close: sum("close"),
      gap: sum("gap"), deep: sum("deep"), fast: sum("fast"), peak: Math.max(...cases.map(r => r.peak)),
      faults: cases.flatMap(r => r.faults.map(f => ({ n: r.n, circuit: r.circuit, ...f }))) }));
  }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main();
