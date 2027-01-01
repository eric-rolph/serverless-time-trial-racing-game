// Run via node tools/crowd-escape.mjs --footing in the graphics queue.
// Read the production shoe, knee and hip vertices used by the near figures.
// A foot can be off the floor while dangling from a high seat. Measure
// drift from the first *loaded* sample and reset the anchor after lift.
export function footing(probe, source) {
  const count = 120, rows = Array.from({ length: count }, (_, i) => i);
  const seq = i => (.1357 + i * .618033989) % 1;
  const scales = [.90, .94, 1, 1.06, .62, .72, .82, 1];
  const scale = i => scales[i % scales.length], kid = i => scale(i) < .90;
  const pts = [];
  for (let j = 0; j < 2; ++j) {
    pts.push([6+j, 1, 6, -.070, -.055], [6+j, 1, 6, -.070, .145],
      [4+j, 1, 5, -.400, 0], [4+j, 0, 4, 0, 0]);
  }
  const gpu = probe(source, "vec3 p,n; crowdVertex(p,n); result=vec4(p,gBend);", count * pts.length);
  const repeat = fn => rows.flatMap(i => pts.flatMap(pt => fn(i, pt)));
  gpu.set("position", repeat((i, p) => [0, p[3], p[4], 1]));
  gpu.set("aPart", repeat((i, p) => [p[0], p[1], p[2], 0]));
  gpu.set("normal", [0, 1, 0, 0]);
  gpu.set("iA", [0, 0, 0, 0]);
  gpu.set("iD", [0, 0, 60, 2048 * 4097]);
  gpu.set("iE", [0, 0, 0, 0]);
  gpu.uniform("uCrowdLod", 200, 300, 400, 0);
  gpu.uniform("uCrowdKind", -1);
  gpu.uniform("uCrowdWaveAxis", 0, 0, 1, 0);
  for (let c = 0; c < 4; ++c) gpu.uniform("uCrowdCars[" + c + "]", 0,-9999,0,-1);
  function trial(wave, hz) {
    gpu.set("iB", repeat(i => [seq(i), seq(i >> 2), 12 | (kid(i) ? 512 : 0) | (wave ? 0 : 1), scale(i)]));
    const seats = rows.map(i => ({ i, sole: 0, gap: 0, lost: 0, peak: 0, travel: 0, bend: 0,
      low: 2, high: 0, stood: false, raised: -2, knee: 0, speed: 0, anchors: [] }));
    let previous;
    for (let f = 0; f <= hz * 2; ++f) {
      const t = f / hz;
      gpu.uniform("uCrowdWave", (t - 1) * 11.5, wave ? 1 : 0, 24, 4);
      if (!wave) gpu.uniform("uCrowdCars[0]", (t - 1) * 34, 0, 10, 34);
      const data = gpu.sample(t + 11);
      for (const seat of seats) {
        const start = seat.i * pts.length * 4;
        seat.low = Math.min(seat.low, data[start + 13]);
        seat.high = Math.max(seat.high, data[start + 13]);
        seat.raised = Math.max(seat.raised, data[start + 14]);
        if (data[start + 14] > .07 && data[start + 13] > .74 * scale(seat.i)) seat.stood = true;
        seat.bend = Math.max(seat.bend, data[start + 3]);
        for (let side = 0; side < 2; ++side) {
          const k = start + 16 * side;
          for (const offset of [0, 4]) {
            const p = k + offset, x = data[p], y = data[p+1], z = data[p+2];
            seat.sole = Math.min(y, seat.sole);
            if (data[k+13] > .69*scale(seat.i) && data[k+14] > .02) seat.gap = Math.max(y,seat.gap);
            const a = seat.anchors[side * 2 + offset / 4];
            if (y < .005 && a) seat.travel = Math.max(seat.travel, Math.hypot(x-a[0], z-a[1]));
            else if (y < .005) seat.anchors[side * 2 + offset / 4] = [x,z];
            else if (a) { ++seat.lost; seat.anchors[side * 2 + offset / 4] = null; }
          }
          if (!previous) continue;
          const v = p => hz * Math.hypot(data[p]-previous[p],data[p+1]-previous[p+1],data[p+2]-previous[p+2]);
          seat.peak = Math.max(seat.peak,v(k+12));
          seat.knee = Math.max(seat.knee,v(k+8));
          seat.speed = Math.max(seat.speed,v(k),v(k+4));
        }
      }
      previous = data;
    }
    function summarize(kids) {
      const group = seats.filter(s => kid(s.i) === kids);
      const max = name => Math.max(...group.map(s => s[name]));
      const mm = name => +(max(name) * 1000).toFixed(3);
      const speed = name => +max(name).toFixed(4);
      return { n: group.length, rose: group.filter(s => s.high-s.low > .12).length,
        stood: group.filter(s => s.stood).length, lost: group.filter(s => s.lost).length, slideMm:mm("travel"), gapMm:mm("gap"),
        depthMm:+(-Math.min(...group.map(s => s.sole)) * 1000).toFixed(3),
        hipSpeed:speed("peak"), kneeSpeed:speed("knee"), shoeSpeed:speed("speed"),
        maxLean:speed("bend"), worst:group.find(s => s.travel === max("travel")).i };
    }
    return {wave, hz, adults:summarize(false), children:summarize(true)};
  }
  const checks = [trial(true, 60), trial(true, 24), trial(true, 120), trial(false, 60)];
  return checks;
}
