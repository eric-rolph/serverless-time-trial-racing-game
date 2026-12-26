// Compare unencumbered arm swing with the same actors at the same speeds.
// node tools/arm_check.mjs [--root path/to/another/checkout]
// No WebGL or model downloads. Frame 48/60 is the centre of a grasp on the
// forearm axis, not the fingertip. A two-axis angle range approximates wrist ROM.
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const arg = process.argv.indexOf("--root");
const base = pathToFileURL(resolve(arg < 0 ? "." : process.argv[arg + 1], "worker/public") + "/");
const THREE = await import(new URL("vendor/three.module.js", base));
const { CrowdLife } = await import(new URL("js/crowd-life.js", base));
const { HANDS } = await import(new URL("js/crew-figures.js", base));
const cl = new CrowdLife({
  scene: new THREE.Scene(), THREE, applyWorldAtmosphere: null, seed: 5,
  ambience: { userData: { sampleGroundHeight: () => 0 } }, layout: null, track: null,
});
cl._dirTimer = cl._pitCd = 1e9;
cl.externalCamps = true;
cl._figWait = 99; // the simple rig has the same anchors
const ctx = {
  carPos: new THREE.Vector3(999, 0, 0), carSpeed: 0,
  camPos: new THREE.Vector3(0, 1.6, 8), camFwd: new THREE.Vector3(0, 0, -1),
  caution: false, flagMode: 0, paused: false, rivals: null,
};
function measure(seed, v) {
  const h = cl.castClaim("MEDIC", 0, 0, -5, 0, { seed }), a = cl._castOf(h);
  cl.castWalk(h, 0, 30, v);
  const samples = [[], []];
  for (let frame = 0; frame < 210; frame++) {
    cl.update(1 / 60, ctx);
    if (frame < 60) continue;
    for (let side = 0; side < 2; side++) {
      const [roll, bend, curl] = (side ? a.rightHand : a.leftHand) || HANDS.LOOSE;
      samples[side].push({ roll, bend, curl, z: a.fr[(side ? 60 : 48) + 11] - a.z });
    }
  }
  cl.castRelease(h, true);
  return samples.map((hand) => {
    const range = (key) => Math.max(...hand.map((s) => s[key])) - Math.min(...hand.map((s) => s[key]));
    let excursion = 0;
    for (const x of hand) for (const y of hand) excursion = Math.max(excursion, Math.hypot(x.roll - y.roll, x.bend - y.bend));
    return { swingCm: range("z") * 100, wristDeg: excursion * 180 / Math.PI, knuckleDeg: range("curl") * 180 / Math.PI };
  });
}

console.log("Six medics, both hands, mean range over 150 frames at 60 Hz after one second of settling");
for (const speed of [1.35, 2.65, 4.3]) {
  const rows = Array.from({ length: 6 }, (_, i) => measure(i + 1, speed)).flat();
  for (const hand of rows) if (!Object.values(hand).every(Number.isFinite)) throw Error("Invalid hand pose");
  const mean = (key) => (rows.reduce((sum, row) => sum + row[key], 0) / rows.length).toFixed(1);
  console.log(speed + " m/s    swing " + mean("swingCm") + " cm    wrist " + mean("wristDeg") + " deg    knuckles " + mean("knuckleDeg") + " deg");
}
