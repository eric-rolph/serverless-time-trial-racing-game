// The traffic hull of an ambulance is solid across the cabin. Cross-check
// the patient against the drawn body and articulated doors without hiding
// any of the broad checks. node tools/ambulance-check.mjs [gp|club]
import { pathToFileURL } from "node:url";
import { crashKind, HAND_DEPTH, loadModules, measure, Person } from "./crew_clip.mjs";
import { capsulesInVehicle } from "./crew_solid.mjs";
import { HURT } from "./medic_clip.mjs";
import { rigFor } from "./rollover-grip.mjs";

const poses = ["on wheels", "against a rail", "nose up", "on its side", "upside down"];
const every = 1 / 15;

export function checkCabin(m, rig, n, pose, hurt) {
  const kind = { ...crashKind(n * 2), pose, level: 2, hurt: HURT[hurt], fire: false, worldFire: false, two: false, player: true };
  const { rd } = rig, { C } = new Person();
  let look = 0, first = Infinity, last = -Infinity, samples = 0, deepest = 0, over = 0;
  const report = measure(rig, n, { kind, every, each(t, dt) {
    look -= dt;
    if (look > 1e-6) return;
    look += every;
    if (rd.medical?.shot?.name !== "loaded") return;
    const van = rd.medical.van;
    if (van?.kind !== "ambulance") return;
    const count = rd.drivers.capsules(0, C);
    if (!count) return;
    first = Math.min(first, t);
    last = t;
    // Include every part, even those that did not cross a hull threshold.
    const probe = capsulesInVehicle(m.models, C, count, van);
    samples += count;
    deepest = Math.max(deepest, probe.deep);
    if (probe.deep > HAND_DEPTH) over++;
  }});
  const flags = report.faults.filter(f => f.group === "driver alone");
  const outside = flags.filter(f => f.from < first || f.last > last || f.who !== "driver:with the medics");
  return { n, hurt, pose, hung: report.hung, flags: flags.length, outside, samples, deepest, over };
}

async function main() {
  const m = await loadModules();
  const circuits = ["gp", "club"], only = process.argv[2];
  if (only && !circuits.includes(only)) throw new Error("Use gp or club");
  for (const [i, circuit] of circuits.entries()) {
    if (only && only !== circuit) continue;
    const rig = rigFor(m, circuit, 5 + i), cases = [];
    for (const [j, hurt] of Object.keys(HURT).entries()) {
      if (!["back", "trapped", "unconscious"].includes(hurt)) continue;
      for (const [p, pose] of poses.entries()) {
        const r = checkCabin(m, rig, 100 + i * 7 + j * 3 + p * 2, pose, hurt);
        if (r.hung || !r.samples || r.outside.length || r.over || !Number.isFinite(r.deepest)) {
          console.error("Check ambulance", r);
          process.exitCode = 1;
        }
        cases.push(r);
      }
    }
    const sum = key => cases.reduce((n, r) => n + r[key], 0);
    console.log(circuit, cases.length, "scenes,", sum("flags"), "driver flags,", sum("samples"),
      "capsule samples, maximum depth (m)", Math.max(...cases.map(r => r.deepest)), "frames over 2 cm", sum("over"));
  }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main();
