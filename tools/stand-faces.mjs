// Run with crowd-escape.mjs. Read the three head texels emitted by the
// production pose pass. Only the first alpha should move the lower lip.
export async function checkFaces(probe, source) {
  const { JOINTS } = await import("/js/people-near.js");
  const [chain, w, slot, x, y, z] = JOINTS[2];
  // Group seed zero gives a known 11-second conversation. Include singles
  // and banner carriers with the same opportunity but no available partner.
  const people = Array.from({ length: 48 }, (_, i) => ({
    seed: (i * .618033989 + .1357) % 1, flags: 12 | (i & 1 ? 65536 : 0) | (i >= 44 ? 2048 : 0), paired: i < 40,
  }));
  // Start the pickup clock together, varying the meal and lowering time.
  for (let k = 1; k <= 16; k++) {
    const seed = (k + .00012) / 211.9;
    people.push({ seed, flags: 12 | 256, food: (seed * 53.71) % 1 < .38 });
  }
  const p = probe(source, `
    vec3 p,n; crowdVertex(p,n);
    float direction = gTurn + gTwist + gHeadYaw;
    vec3 gaze = cMy(gTwist) * cMx(gBend) * cMz(gRoll) * (cMy(gHeadYaw) * cMx(gHeadPitch))[2];
    result = vec4(gCurl, gSip, gBrowse, position.y > .5 ? direction : -gaze.y);
  `, people.length * 3);
  const repeat = fn => people.flatMap((a, i) => Array(3).fill(fn(a, i)).flat());
  p.set("aPart", [chain, w, slot, 0]);
  p.set("position", people.flatMap(() => [x,y,z,1, x,y+1,z,1, x,y,z+1,1]));
  p.set("iA", repeat((a, i) => [(i % 16 - 8) * .65, 1, -(i >> 4) * .83, 0]));
  p.set("iB", repeat(a => [a.seed, 0, a.flags, 1]));
  p.set("iD", [0, 0, 60, 2048 * 4097]);
  // Alternating raised and lowered partners, with and without a tilt.
  p.set("iE", repeat((a, i) => [0, a.paired ? (1 << 18) | ((i < 24 ? i & 1 ? 5 : 11 : 8) << 19) : 0, 0, 0]));
  p.uniform("uCrowdKind", -1);
  p.uniform("uCrowdLod", 200, 300, 400, 0);
  for (let i = 0; i < 4; ++i) p.uniform("uCrowdCars[" + i + "]", 0, -9999, 0, 0);

  const stats = people.map(() => ({ peak: 0, sip: 0, last: 0, bites: 0, chews: 0, breath: 0 }));
  let talks = 0, basis = 0, silent = 0, jump = 0, replay = null;
  let facing = Infinity, alone = 0, tilt = 0, looks = 0, up = 0, down = 0;
  for (let f = 0; f < 330; f++) {
    const t = f / 30, data = p.sample(t);
    if (f === 30) replay = data;
    for (const [i, a] of people.entries()) {
      const j = 12 * i, lip = data[j], sip = data[j + 1], state = stats[i];
      basis = Math.max(basis, Math.abs(data[j + 4]), Math.abs(data[j + 8]));
      state.sip = Math.max(state.sip, sip);
      const yaw = data[j + 7];
      if (a.paired && lip > .44) facing = Math.min(facing, yaw * (i & 1 ? 1 : -1));
      if (i < 24 && lip > .44 && t >= 1 && t < 10) {
        const direction = i & 1 ? -1 : 1, pitch = direction * data[j + 11];
        tilt += pitch;
        looks++;
        if (pitch > .18) { if (i & 1) up++; else down++; }
      }
      if (i >= 40 && i < 44) alone = Math.max(alone, Math.abs(yaw));
      if (a.food) {
        if (lip > .10 && state.last <= .10) {
          if (t < 1.5 && sip > .85) state.bites++;
          else state.chews++;
        }
      } else if (!a.paired || Math.floor(t / 2.75) % 2 !== (i & 1) || data[j + 2] > .5 || data[j + 3] > .5) {
        silent = Math.max(silent, Math.abs(lip));
      }
      if (lip < 0 || lip > .8) throw Error("Head alpha outside speech range");
      jump = Math.max(jump, Math.abs(lip - state.last));
      state.last = lip;
      state.peak = Math.max(state.peak, lip);
    }
  }
  const repeatable = p.sample(1).every((v,i) => v === replay[i]);
  for (let i = 0; i < 40; i += 2) if (stats[i].peak > .2 && stats[i+1].peak > .2) talks++;
  const drinks = stats.filter((s,i) => people[i].food === false && s.sip > .95).length;
  const rolls = stats.filter((s,i) => people[i].food);
  const meals = rolls.filter(s => s.bites === 1 && s.chews === 2).length;
  p.uniform("uCrowdCheer", -1);
  const hush = p.sample(1);
  for (let j = 0; j < hush.length; j += 4) silent = Math.max(silent, Math.abs(hush[j]));
  p.uniform("uCrowdCheer", 0);
  p.uniform("uCrowdLook", 0, 1, 18, 120);
  let sustained = 0;
  for (let f = 0; f <= 75; ++f) {
    const age = f / 30;
    p.uniform("uCrowdBeat", age, 8, -1, .43);
    const data = p.sample(11 + age);
    for (let i = 0; i < 40; ++i) {
      const lip = data[12 * i];
      stats[i].breath = Math.max(stats[i].breath, lip);
      if (age > 1.65) sustained = Math.max(sustained, lip);
    }
  }
  const startled = stats.filter(s => s.breath > .1).length;
  return { talks, facing, alone, inclination: tilt / looks, looks, up, down, drinks, meals, rolls: rolls.length, basis, silent, jump, sustained, startled, repeatable };
}
