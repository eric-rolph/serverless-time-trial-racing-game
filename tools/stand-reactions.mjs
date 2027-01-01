// Run through crowd-escape.mjs.
// Replay the actual wrist and handset vertices. The case must follow one
// hand through the lift, face the incident during capture and remain absent
// when the person is running, facing away or holding another object.
export function checkPhones(probe, source) {
  const count = 768, seats = Array.from({ length: count }, (_, i) => i);
  const seed = i => (0.1357 + i * 0.618033989) % 1;
  const pts = [
    [0, -0.670, 0.030], [0, -0.670, 0.035], [0.038, -0.670, 0.030],
    [0, -0.595, 0.030], [0, -0.615, 0],
  ];
  const p = probe(source, "vec3 p,n; crowdVertex(p,n); result=vec4(p,gRecord);", count * pts.length);
  const repeat = fn => seats.flatMap(i => pts.flatMap((v, k) => fn(i, k, v)));
  p.set("position", repeat((i,k,v) => [...v,1]));
  p.set("aPart", repeat((i,k) => k < 4 ? [3,1,12,7] : [3,1,2,0]));
  p.set("iA", repeat(i => [(i % 32 - 16) * 0.64, 0, -0.55 * (i >> 5), 0]));
  p.set("iD", [0, 0, 60, 2048 * 4097]);
  p.set("iE", repeat(i => [0,0,i % 5 === 0 ? 0.24 : 0,0]));
  p.uniform("uCrowdLod", 200, 300, 400, 0);
  p.uniform("uCrowdKind", -1);
  for (let i = 0; i < 4; i++) p.uniform("uCrowdCars[" + i + "]", 0,-9999,0,0);
  const flags = extra => p.set("iB", repeat(i => [seed(i), seed(i >> 2), 4 | (i & 1) | extra(i), 1]));
  flags(() => 0);
  const delta = (a,b) => [a[0]-b[0],a[1]-b[1],a[2]-b[2]];
  const norm = a => Math.hypot(...a);
  const dot = (a,b) => a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
  const start = new Map(), stop = new Map();
  let subjects = 0, lensError = 0, wristGap = 0, maxSizeError = 0;
  function sample(t, strength, z, trace = false) {
    const target = [4,0.7,z];
    p.uniform("uCrowdLook", ...target, 265);
    p.uniform("uCrowdBeat", t, 10, strength, 0.618034);
    const s = p.sample(23 + t);
    let seen = 0;
    for (const i of seats) {
      const base = 4 * i * pts.length;
      if (s[base+3] < 0.99) continue;
      seen++;
      if (!trace) continue;
      if (!start.has(i)) start.set(i, t);
      stop.set(i, t);
      const at = k => s.subarray(base + k*4,base + k*4+3);
      const axis = k => delta(at(k), at(0));
      const lens = axis(1), dir = delta(target,at(0));
      lensError = Math.max(lensError, 1 - dot(lens,dir) / (norm(lens)*norm(dir)));
      const x = axis(2), y = axis(3), hand = axis(4);
      maxSizeError = Math.max(maxSizeError, Math.abs(norm(x)-0.038), Math.abs(norm(y)-0.075));
      const gap = [x,y,lens].map(v => Math.max(0, Math.abs(dot(v,hand)) / norm(v) - norm(v)));
      wristGap = Math.max(wristGap, norm(gap));
      subjects++;
    }
    return seen;
  }
  for (let t = 0; t <= 12; t += 0.125) sample(t, -1.1, 36, true);
  const span = m => Math.max(...m.values()) - Math.min(...m.values());
  const far = sample(4, -1.1, 157);
  const countBlocked = sample(4, -1.1, -28) + sample(4,-0.25,36) + sample(4,0,36) + sample(4,1.1,36) + sample(12,-1.1,36);
  flags(i => [256,512,1024,2048,4096][i % 5]);
  const occupied = sample(4,-1.1,36);
  flags(() => 0);
  p.uniform("uCrowdZone[0]", 0,0,0,28);
  p.uniform("uCrowdZoneK[0]", 1,1.7,0,0);
  const escaping = sample(4,-1.1,36);
  // At a full stop, as the timing display comes up, and as a cheer
  // fades, the same person should still have a complete phone. A
  // collapsed case at chest height amounts to a dropped frame.
  p.uniform("uCrowdZoneK[0]", 0,0,0,0);
  p.uniform("uCrowdKind", -1);
  p.uniform("uCrowdLook", 0,0,0,0);
  p.uniform("uCrowdBeat", 0,0,0,0);
  function inspect(cheer) {
    let previous;
    const stats = { holders: 0, missing: 0, maxStepMm: 0, dt: 1/60, worst: [] };
    const visible = new Uint8Array(count);
    for (let f = 0; f <= 214; f++) {
      const t = f * stats.dt;
      const amp = cheer ? 1.1 * Math.max(0,Math.min(1, t, 3.54-t)) : 0;
      p.uniform("uCrowdCheer",amp);
      const sample = p.sample(t + (cheer ? 2.5 : 8.8));
      for (const i of seats) {
        const j = 4 * i * pts.length;
        const size = Math.hypot(sample[j+12]-sample[j],sample[j+13]-sample[j+1],sample[j+14]-sample[j+2]);
        const shown = size > .07;
        if (!previous) {
          if (shown) { visible[i] = 1; stats.holders++; }
        } else if (shown !== !!visible[i]) stats.missing++;
        else if (shown) {
          const move = 1000 * Math.hypot(sample[j]-previous[j],sample[j+1]-previous[j+1],sample[j+2]-previous[j+2]);
          if (move > stats.maxStepMm) { stats.maxStepMm = move; stats.worst = [i, f]; }
        }
      }
      previous = sample;
    }
    return stats;
  }
  const idle = inspect(false), cheering = inspect(true);
  return { idle, cheering, count, filming: start.size, subjects, onset: span(start), recovery: span(stop), far,
    blocked: countBlocked + occupied, escaping, wristGap, maxSizeError, lensError };
}

// The meal and the arm share a pose, but the exposed end of the roll
// also changes shape. Measure its world length independently of the arm.
export function checkInterruptedMeals(probe, source) {
  const count = 480, seats = Array.from({ length: count }, (_, i) => i);
  const seed = i => Math.fround((.1357 + i * .618033989) % 1);
  const roll = i => Math.fround(seed(i) * Math.fround(53.71)) % 1 < .38;
  const repeat = fn => seats.flatMap(i => [...fn(i), ...fn(i)]);
  const meal = probe(source, "vec3 p,n; crowdVertex(p,n); result=vec4(p,gSip);", 2 * count);
  meal.set("iA", repeat(i => [(i % 24 - 11) * .64, 0, -.72 * Math.floor(i / 24), 0]));
  meal.set("iB", repeat(i => [seed(i), seed(i >> 2), 4 + 256 + i % 2, 1]));
  meal.set("iD", [0,0,60,2048 * 4097]);
  meal.set("iE", repeat(i => {
    const body = [0,1,3,4,5,6][i % 6];
    return [0, (body << 15) | (body === 5 ? 8 : 0), body === 3 ? .24 : 0, 0];
  }));
  meal.set("position", seats.flatMap(i => [0,0,0,1, 0,roll(i) ? .114 : .157,roll(i) ? .008 : 0,1]));
  meal.set("aPart", repeat(i => [3,1,roll(i) ? 29 : 13,8]));
  meal.uniform("uCrowdClose", 1);
  meal.uniform("uCrowdLod", 200,300,400,0);
  meal.uniform("uCrowdKind", 0);
  for (let k = 0; k < 4; ++k) meal.uniform("uCrowdCars[" + k + "]", 0,-9999,0,-1);
  const mm = (a,b,i,j=i) => 1000 * Math.hypot(a[i]-b[j], a[i+1]-b[j+1], a[i+2]-b[j+2]);
  const sample = (age, hush, cue, x, z) => {
    meal.uniform("uCrowdWatch", x,.6,z,hush ? 1 : 0);
    meal.uniform("uCrowdShock", .32 * hush / .9);
    meal.uniform("uCrowdCheer", -hush);
    meal.uniform("uCrowdLook", x,.6,z,cue ? 265 : 0);
    meal.uniform("uCrowdBeat", ...(cue ? [age,10,-1.1,.618] : [0,0,0,0]));
    return meal.sample(15.01 + age);
  };
  let gripMm = 0, tipMm = 0;
  for (const [x,z] of [[-152,44], [10,28], [300,0]]) for (const hush of [.9,.665,.35]) {
    const before = sample(12,hush,true,x,z), after = sample(12,hush,false,x,z);
    for (const i of seats) {
      gripMm = Math.max(gripMm, mm(before,after,8*i));
      tipMm = Math.max(tipMm, mm(before,after,8*i+4));
    }
  }
  function countMeals(quiet) {
    const lifted = new Set(), bitten = new Set();
    let shortest = Infinity, strawError = 0;
    for (let f = 0; f <= 160; f++) {
      const age = 3 + f / 10, s = sample(age,quiet ? .9 : 0,quiet && age <= 12,-152,44);
      for (const i of seats) {
        const j = 8 * i, height = mm(s,s,j,j+4);
        if (s[j+3] > .01) lifted.add(i);
        if (roll(i)) {
          shortest = Math.min(shortest, height);
          if (height < 100) bitten.add(i);
        } else strawError = Math.max(strawError, Math.abs(height - 157));
      }
    }
    return { lifted: lifted.size, bitten: bitten.size, shortest, strawError };
  }
  return { count, gripMm, tipMm, quiet: countMeals(true), ordinary: countMeals(false) };
}

// Read the production head normals and face colour at the edges of the far head.
export function checkReactions(gl, probe, stand, people, idle) {
  const n = 120, ids = Array.from({length: n}, (_, i) => i);
  const seed = i => (0.1357 + i * 0.618033989) % 1;
  const share = f => ids.filter(f).length / n;
  const spread = a => {
    a.sort((x, y) => x - y);
    return a[n * 0.9] - a[n * 0.1];
  };
  const common = p => {
    p.uniform("uCrowdCars[0]", 15, 0, 4, 43);
    for (let k = 1; k < 4; k++) p.uniform("uCrowdCars[" + k + "]", 0, -9999, 0, -1);
    p.uniform("uCrowdLook", -152, 0.6, 44, 265);
    p.uniform("uCrowdCheer", 0.7);
  };
  function at(p, t) {
    p.uniform("uCrowdBeat", t, 10, -1.1, 0.618);
    return p.sample(t);
  }
  const setSeats = (p, kind) => {
    p.set("iA", [0, 0, 0, 0]);
    p.set("iB", ids.flatMap(i => [seed(i), seed(i >> 2), 4 + (i % 13 === 0 ? 8192 : i % 2), 1]));
    p.set("iC", [0, 0, 0, 16777215]);
    p.set("iD", [0, 0, 60, 2048 * 4097]);
    p.set("iE", [0, 0, 0, 0]);
    p.uniform("uCrowdLod", 20, 85, 400, 0);
    p.uniform("cameraPosition", 0, 1, [6, 55, 210][kind]);
    p.uniform("uCrowdKind", kind);
    p.set("aPart", [1, 1, 15, 0]);
    p.set("normal", [0, 0, 1, 0]);
    p.set("position", [0.09, kind === 2 ? 1 : 0.1, 0, 1]);
    common(p);
  };
  const heads = probe(stand, `
    vec3 p,n; crowdVertex(p,n);
    result = vec4(n.x,n.z,gArmR.x,gHip.y);
  `, n);
  setSeats(heads, 0);
  const aligned = f => share(i => {
    const x = f[4*i], z = f[4*i+1];
    return (44*z - 152*x) / (Math.hypot(x,z) * Math.hypot(152,44)) > 0.94;
  });
  const start = new Array(n).fill(0), end = new Array(n).fill(0);
  for (let frame = 0; frame <= 120; frame++) {
    const t = frame <= 40 ? frame * 0.04 : 1.6 + (frame - 40) * 0.14;
    const pose = at(heads, t);
    for (const i of ids) if (pose[4*i] < -0.5) {
      if (!start[i]) start[i] = t;
      end[i] = t;
    }
  }
  const watching = at(heads, 2), near = aligned(watching);
  const poses = new Set(ids.map(i => Math.round(watching[i*4 + 2] * 12))).size;
  const chair = Math.max(...ids.filter(i => i % 13 === 0).map(i => watching[4*i+3]));
  const after = at(heads, 13), released = share(i => after[4*i] > 0.45);
  setSeats(heads, 1);
  const mid = aligned(at(heads, 3.5));

  // After the acute cue expires, the director still reports the unresolved
  // wreck. Hold time fixed across that handoff to isolate any pose jump.
  const witness = [];
  for (const level of [-1, 0, 1]) {
    setSeats(heads, Math.max(0, level));
    heads.uniform("uCrowdKind", level);
    heads.uniform("uCrowdCheer", -.9);
    heads.uniform("uCrowdShock", .32);
    heads.uniform("uCrowdWatch", -152, .6, 44, 1);
    const before = at(heads, 12);
    heads.uniform("uCrowdLook", 0, 0, 0, 0);
    heads.uniform("uCrowdBeat", 0, 0, 0, 0);
    const after = heads.sample(12);
    let arm = 0, hip = 0, head = 0, jumps = 0, min = 1, max = 0;
    const visitors = new Set(), returns = new Set();
    for (const i of ids) {
      const j = i * 4;
      const lift = Math.abs(after[j+2] - before[j+2]), rise = Math.abs(after[j+3] - before[j+3]);
      head = Math.max(head, Math.hypot(after[j] - before[j], after[j+1] - before[j+1]));
      arm = Math.max(arm, lift);
      hip = Math.max(hip, rise);
      if (lift > .1 || rise > .02) jumps++;
    }
    for (let f = 0; f < 72; f++) {
      const frame = heads.sample(12 + f * .25), share = aligned(frame);
      min = Math.min(min, share);
      max = Math.max(max, share);
      for (const i of ids) {
        if (frame[i*4] < -.8) visitors.add(i);
        else if (frame[i*4] > .45 && visitors.has(i)) returns.add(i);
      }
    }
    heads.uniform("uCrowdWatch", 0, 0, 0, 0);
    heads.uniform("uCrowdShock", 0);
    const clear = aligned(heads.sample(32));
    // A new bank with the passing car on the opposite side. Compare
    // against the same hush with the wreck beyond sight, then repeat
    // against ordinary traffic with neither an incident nor a hush.
    heads.uniform("uCrowdCars[0]", -15, 0, 4, 43);
    heads.set("iB", ids.flatMap(i => [seed(i+241), seed(i>>2), 6 + i%2, 1]));
    const different = reference => heads.sample(19).filter((v, i) => v !== reference[i]).length;
    heads.uniform("uCrowdWatch", 302, 0, 86, 1);
    const distant = heads.sample(19);
    heads.uniform("uCrowdWatch", 20, 0, -124, 1);
    const behind = different(distant);
    heads.uniform("uCrowdWatch", 112, -8, 90, 1);
    const mirrored = heads.sample(19);
    const right = share(i => distant[4*i] < -.45 && mirrored[4*i] > .55);
    heads.uniform("uCrowdCheer", 0);
    heads.uniform("uCrowdWatch", 0, 0, 0, 0);
    const traffic = heads.sample(19);
    heads.uniform("uCrowdWatch", 20, 0, -124, 1);
    const unseen = different(traffic);
    heads.uniform("uCrowdWatch", 0, 0, 0, 0);
    witness.push({ level, arm, hip, head, jumps, min, max, visitors: visitors.size, returns: returns.size, clear, behind, right, unseen });
  }

  // Under a sustained broadcast cheer tally actual raised arms at the
  // start, crest and tail of a win. Leave the stadium wave switched off.
  setSeats(heads, 0);
  heads.uniform("uCrowdCars[0]", 0, -9999, 0, -1);
  heads.uniform("uCrowdLook", 0, 0.6, 28, 230);
  function lifted(t) {
    heads.uniform("uCrowdBeat", t, 5, 1.1, 0.618);
    const arms = heads.sample(t);
    return share(i => arms[4*i + 2] > 0.95);
  }
  const cheer = [0.1, 0.8, 1.9, 5].map(lifted);

  // Everyone starts on a seat. Follow the same hips as the field gets
  // going, including a broadcast outside the local reaction radius.
  heads.set("iB", ids.flatMap(i => [seed(i), seed(i >> 2), 4, 1]));
  function terrace(local, level) {
    heads.uniform("uCrowdLook", 0, 0.6, 28, local ? 230 : 0);
    const moved = new Set(), watching = new Set(ids), arms = new Set();
    let together = 0, crest = 0;
    for (let frame = 0; frame <= 42; frame++) {
      const t = frame / 10;
      heads.uniform("uCrowdBeat", t, 5, 1.1, 0.618);
      heads.uniform("uCrowdCars[0]", 0, 0, 13, Math.min(33, t * 15));
      heads.uniform("uCrowdCheer", Math.min(level, t * 2));
      const pose = heads.sample(t), previous = moved.size;
      let standing = 0;
      for (const i of ids) {
        const hip = pose[4*i+3];
        if (hip > 0.56) watching.delete(i);
        if (hip > 0.70) { moved.add(i); standing++; }
        if (pose[4*i+2] > 1.4) arms.add(i);
      }
      together = Math.max(together, moved.size - previous);
      crest = Math.max(crest, standing);
    }
    return { local, level, seats: n, together, crest, watching: watching.size, arms: arms.size };
  }
  const terraces = [terrace(true, 1.15), terrace(false, 1.15), terrace(true, 0), terrace(false, 1.45)];

  // At the tail of a big crash, compare a seat and the bank with the same
  // quiet row looking both ways. The right axis of the posed head measures
  // the apparent sideways tilt as somebody turns to follow the rescuers.
  const balance = probe(stand, `
    crowdDrive(iB.x, int(iB.z), iB.w);
    mat3 head = cMx(gBend) * cMz(gRoll) * cMy(gHeadYaw) * cMx(gHeadPitch);
    result = vec4(gHip.y, head[0].y, gBend, (cMy(gTurn + gTwist) * head)[2].x);
  `, n);
  setSeats(balance, 0);
  balance.uniform("uCrowdCars[0]", 0, -9999, 0, 0);
  balance.uniform("uCrowdLook", 0, 0, 0, 0);
  const settled = [];
  for (const mode of [0, 2]) {
    balance.set("iB", ids.flatMap(i => [seed(i), seed(i >> 2), 4 + mode, 1]));
    for (const side of [-1, 1]) for (const hush of [0.35, 0.69, 0.9]) {
      balance.uniform("uCrowdWatch", side * 18, .6, 8, 1);
      balance.uniform("uCrowdCheer", -hush);
      balance.uniform("uCrowdShock", .32 * hush / .9);
      const frame = balance.sample(27.45), later = balance.sample(27.94);
      const floor = mode === 2 ? 0.115 : 0.535;
      let hovering = 0, tilted = 0, bent = 0, watching = 0;
      for (const i of ids) {
        const j = 4*i;
        const high = f => f[j] > floor + 0.02 && f[j] < .74;
        if (high(frame) && high(later) && Math.abs(frame[j] - later[j]) < .01) hovering++;
        if (Math.abs(frame[j+1]) > .30) tilted++;
        if (frame[j+2] > .40) bent++;
        if (frame[j+3] * side > .6) watching++;
      }
      settled.push({ mode, side, hush, seats: n, hovering, tilted, bent, watching });
    }
  }

  const cover = probe(stand, `
    crowdDrive(iB.x, int(iB.z), iB.w);
    result = vec4(gBend, gHip.y, length(gMove), gArmL.x);
  `, n);
  setSeats(cover, 0);
  cover.uniform("uCrowdCars[0]", 0, -9999, 0, 0);
  cover.uniform("uCrowdLook", 0, 0, 0, 0);
  cover.uniform("uCrowdCheer", 0);
  const flights = [];
  for (const mode of [0, 1, 2, 3, 8192]) {
    cover.set("iB", ids.flatMap(i => [seed(i), seed(i >> 2), 4 + mode, 1]));
    const sample = (age, x = 0, z = 0, vz = -1, lead = .63, clear = 0) => {
      cover.uniform("uCrowdClear[0]", -.5, 0, 3, clear);
      cover.uniform("uCrowdFlight[0]", x, 0, z, 1.5);
      cover.uniform("uCrowdFlightK[0]", 0, vz, lead, age);
      gl.uniform1i(gl.getUniformLocation(cover.program, "uCrowdFlightN"), Number(age >= 0));
      return cover.sample(24);
    };
    const rest = sample(-1);
    const changed = pose => share(i => Math.abs(pose[4*i] - rest[4*i]) > .1);
    const duck = sample(.60), exit = sample(.6,0,0,-1,.63,1);
    flights.push({ mode, early: changed(sample(.24)), duck: changed(duck), late: changed(sample(1.22)),
      clear: changed(sample(1.45)), row: changed(sample(.6,0,.72)), remote: changed(sample(.6,1.91)),
      behind: changed(sample(.6,0,0,1)), surprise: changed(sample(.6,0,0,-1,.1)),
      hip: Math.max(...ids.map(i => duck[4*i+1])),
      move: Math.max(...ids.map(i => Math.abs(duck[4*i+2] - rest[4*i+2]))),
      out: Math.min(...ids.map(i => exit[4*i+2])) });
  }
  const ribbon = probe(stand, `
    vec3 p,n; crowdVertex(p,n); result = vec4(vCPri.r,n.x,gArmR.x,gHip.y);
  `, n);
  setSeats(ribbon, 2);
  // Read both skin edges of the same distant heads through the turn
  // and back. A near head normal cannot tell us which side is lit here.
  const sides = [0.088, -0.088];
  const strips = t => sides.map(x => {
    ribbon.set("position", [x, 1, 0, 1]);
    return at(ribbon, t);
  });
  const [left, right] = strips(2.5);
  const [lateLeft, lateRight] = strips(13);
  const turned = i => right[4*i] > left[4*i] + .18;
  const far = share(turned);
  const farReleased = share(i => turned(i) && lateLeft[4*i] > lateRight[4*i] + .18);

  ribbon.uniform("uCrowdCheer", -.9);
  ribbon.uniform("uCrowdShock", .32);
  ribbon.uniform("uCrowdWatch", -152, .6, 44, 1);
  const startWatch = strips(12);
  ribbon.uniform("uCrowdLook", 0, 0, 0, 0);
  ribbon.uniform("uCrowdBeat", 0, 0, 0, 0);
  let farJump = 0;
  for (const [edge, x] of sides.entries()) {
    ribbon.set("position", [x, 1, 0, 1]);
    const held = ribbon.sample(12);
    for (let j = 0; j < held.length; j++) farJump = Math.max(farJump, Math.abs(held[j] - startWatch[edge][j]));
  }

  const ped = probe(people, `
    vec3 p,n;
    apexEvalPedestrian(vec3(0.0),vec3(0.,0.,1.),mat4(1.0),p,n);
    result = vec4(n.x,n.z,p.x,p.z);
  `, n);
  ped.set("aSpec", ids.flatMap(i => [seed(i), 512, 1, 8]));
  ped.set("aPath", [0,0,0,0]);
  ped.set("aJob", [idle.row, idle.n, 7, 0]);
  ped.set("aBone", [2,1,0,0]);
  ped.set("aFlee", [65535,65535,0,0]);
  ped.uniform("uPedPass", 1, -3, 30, 0.8);
  common(ped);
  const trackside = aligned(at(ped, 3));

  // The fire starts at a stationary person's feet. Sample the origin as it
  // moves so that moving arms or a duck cannot satisfy a clearance check.
  const ground = probe(people, `
    vec3 p,n;
    apexEvalPedestrian(vec3(0.0),vec3(0.,0.,1.),mat4(1.0),p,n);
    result = vec4(p,1.0);
  `, n);
  ground.set("aSpec", ids.flatMap(i => [seed(i), 512, 1, 8]));
  ground.set("aLane", [0,0,0,0]);
  ground.set("aPath", [0,0,0,0]); ground.set("aBone", [0,0,0,0]);
  ground.set("aJob", [idle.row, idle.n, 7, 0]);
  ground.set("aFlee", [65535,65535,0,0]);
  const rows = probe(stand, `
    crowdDrive(iB.x, int(iB.z), iB.w);
    result = vec4(iA.xyz + gMove,1.0 - gGone);
  `, n);
  setSeats(rows, 0);
  rows.set("iA", ids.flatMap(i => [(i%15 - 7)*0.62, i >= 105 ? 5 : 0, (i%7 - 3)*0.7, 0]));
  let maxStep = 0, heldDrift = 0, upperDeck = 0, hidden = 0;
  function escape(p) {
    p.activate();
    gl.uniform1i(gl.getUniformLocation(p.program, "uCrowdHeatN"), 1);
    let prev = null, gap = Infinity;
    for (let frame = 0; frame <= 210; frame++) {
      const t = frame / 60;
      p.uniform("uCrowdHeat[0]", 0, 0, 4.4, Math.min(1, t / 2.3));
      p.uniform("uCrowdHeatInfo[0]", 0, t < 2.3 ? 1/2.3 : 0, t, 1);
      const out = p.sample(t);
      for (const i of ids) {
        const j = 4*i, x = out[j], z = out[j+2];
        if (out[j+1] < -0.5 || out[j+3] < 0.98) hidden++;
        if (p === rows && i >= 105) {
          upperDeck = Math.max(upperDeck, Math.hypot(x - (i%15 - 7)*0.62, z - (i%7 - 3)*0.7));
          continue;
        }
        if (!prev) continue;
        const d = Math.hypot(x - prev[j], z - prev[j+2]);
        maxStep = Math.max(maxStep, d);
        if (t > 2.4) {
          gap = Math.min(gap, Math.hypot(x,z));
          heldDrift = Math.max(heldDrift, d);
        }
      }
      prev = out;
    }
    return gap;
  }
  const standGap = escape(rows), trackGap = escape(ground);
  rows.activate();
  rows.set("iA", ids.flatMap(i => [(i%15 - 7)*0.62, 0, (Math.floor(i/15) - 3)*1.04, 0]));
  rows.set("iB", ids.flatMap(i => [seed(i), seed(i >> 2), 6, 1]));
  let spacing = Infinity, hillside = Infinity;
  for (let f = 0; f <= 144; f++) {
    const t = f / 60;
    rows.uniform("uCrowdHeat[0]", 0, 0, 4.4, Math.min(1, t / 2.3));
    rows.uniform("uCrowdHeatInfo[0]", 0, t < 2.3 ? 1/2.3 : 0, t, 1);
    const feet = rows.sample(t);
    for (const i of ids) {
      const j = 4*i;
      if (i % 15) spacing = Math.min(spacing, feet[j] - feet[j-4]);
      if (f === 144) hillside = Math.min(hillside, Math.hypot(feet[j], feet[j+2]));
    }
  }

  // A walker can be anywhere along the lane when the engine ignites.
  // Walk through the all-clear too, including suppression during takeoff.
  ground.activate();
  ground.set("aPath", [12,0,1.25,1]);
  ground.set("aLane", [0,0,0,0]);
  ground.set("aJob", ids.flatMap(i => [idle.row, idle.n, 7, seed(i)]));
  let jump = 0, laneGap = Infinity, resumed = 0, largest;
  for (const stop of [0.63, 8.15]) {
    let prev;
    for (let f = 0; f <= Math.ceil((stop + 5.6) * 60); f++) {
      const t = f / 60, peak = Math.min(1, stop / 2.3);
      const amt = Math.max(0, Math.min(1, t / 2.3, peak - Math.max(t-stop,0) / 5.52));
      ground.uniform("uCrowdHeat[0]", 6, 0, 4.4, amt);
      ground.uniform("uCrowdHeatInfo[0]", 0, t > stop ? -1/5.52 : t < 2.3 ? 1/2.3 : 0, t, t > stop ? amt / peak : 1);
      const out = ground.sample(t);
      for (const i of ids) {
        const j = i * 4;
        if (t > 2.4 && t < stop) laneGap = Math.min(laneGap, Math.hypot(out[j] - 6, out[j+2]));
        if (prev) {
          const step = Math.hypot(out[j] - prev[j], out[j+2] - prev[j+2]);
          if (step > jump) {
            jump = step;
            largest = { stop, t, i, from: [prev[j], prev[j+2]], to: [out[j], out[j+2]] };
          }
        }
      }
      prev = out;
    }
    gl.uniform1i(gl.getUniformLocation(ground.program, "uCrowdHeatN"), 0);
    const normal = ground.sample(Math.ceil((stop+5.6)*60)/60);
    resumed = Math.max(resumed, ...normal.map((v,i) => Math.abs(v - prev[i])));
    gl.uniform1i(gl.getUniformLocation(ground.program, "uCrowdHeatN"), 1);
  }
  return { near, mid, far, farReleased, farJump, trackside, released, poses, chair, cheer, terraces, witness, settled, flights, onset: spread(start), recovery: spread(end),
    standGap, trackGap, heldDrift, upperDeck, maxStep, hidden, spacing, hillside, laneGap, jump, resumed, largest };
}
