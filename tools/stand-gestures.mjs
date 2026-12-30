// Run by tools/crowd-escape.mjs. Test both stand shaders on the same recorded poses.
// Alternate the direction of escape by row. A contact means any sampled
// forearm or finger vertex fell inside 88% of the shirt ellipse in that
// frame. This is a deep-overlap proxy, not a full mesh collision test.
export async function checkGestures(gl, probe, source, lod = 0, fit = false, guests = false, seated = false) {
  const { VERTEX, JOINTS, readPeople } = await import("/js/people-near.js");
  const model = readPeople(await (await fetch("/people.bin")).arrayBuffer());
  const cols = seated ? 36 : 16, n = cols * 7, points = 3 * JOINTS.length;
  let samples = 96;
  const actors = Array.from({ length: n }, (_, i) => {
    const body = i % 7, slight = [1,2,4,6].includes(body), child = body === 2;
    // The extra group uses fresh clocks and puts adults of each build
    // at the ends of rows, including people outside the fitting set.
    const wheels = guests ? !child && i % 13 === 0 : i % 41 === 0 || (fit && !child && i % 15 === 0);
    const posture = seated ? (i % 2 || body === 6 ? 32 : 0) : (i % 3 === 0 ? 1 : 0);
    const flags = 4 | posture | (slight ? 262144 : 0) | (child ? 512 : 0)
      | (body === 5 ? 16 : 0) | (wheels && !seated ? 8192 : 0);
    const seed = (i * 0.618033989 + (guests ? 0.73519 : 0.1357)) % 1, girth = body === 3 ? 0.25 : body === 4 ? 0.09 : child ? 0.02 : 0;
    return { seed, flags, scale: child ? 0.74 : 0.96 + 0.08 * seed, body, girth: girth + (seated ? ((i * .4781) % 1 - .5) * .096 : 0),
      x: (Math.floor(i / cols) % 2 ? -0.65 : 0.65) * (0.5 + i % cols), z: -0.9 - 0.57 * Math.floor(i / cols) };
  });
  const pose = probe(source, "vec3 p,n; crowdVertex(p,n); result=vec4(p,gCurl);", n * points);
  const positions = [], parts = [];
  for (const [chain, w, slot, x, y, z] of JOINTS) for (let k = 0; k < 3; k++) {
    positions.push(x, y + (k === 1), z + (k === 2), 1);
    parts.push(chain, w, slot, 0);
  }
  pose.set("position", actors.flatMap(() => positions));
  pose.set("aPart", actors.flatMap(() => parts));
  const repeat = fn => actors.flatMap(a => Array(points).fill(fn(a)).flat());
  pose.set("iA", repeat(a => [a.x, 0, a.z, 0]));
  pose.set("iB", repeat(a => [a.seed, 0, a.flags, a.scale]));
  pose.set("iD", [0, 0, 60, 2048 * 4097]);
  pose.set("iE", repeat(a => [0, a.body << 15, a.girth, 0]));
  pose.uniform("uCrowdLod", 200, 300, 400, 0);
  for (let i = 0; i < 4; i++) pose.uniform("uCrowdCars[" + i + "]", 0, -9999, 0, 0);

  // From every detailed body sample real skin vertices between elbow and
  // fingertips, and build a conservative stomach envelope from its shirt.
  // Optional offline LOD build. Keep the original skin at contacts
  // instead of asking a radius or bounding box where to preserve detail.
  const anchors = fit ? model.bodies.map(() => new Set()) : null;
  function pin(i, v) {
    if (fit) anchors[actors[i].body].add(model.pos.slice(v, v + 3).join("/"));
  }
  const types = model.bodies.map((name, body) => {
    if (seated) return lapVertices(model, lod, body);
    const r = model.ranges[body * 3 + lod], indices = new Set(model.idx.slice(r.start, r.start + r.count));
    const bone = 4 * (body * 42 + 3);
    const local = (v, row) => {
      const b = bone + 4 * row, m = model.frames, p = model.pos;
      return (m[b] * p[v] + m[b+1] * p[v+1] + m[b+2] * p[v+2]) * 2 / 32767 + m[b+3];
    };
    let rx = 0, front = 0, back = 0;
    const arms = [[], []];
    for (const index of indices) {
      const v = index * 4, along = model.ex[v+1] / 80;
      if (model.ex[v] !== 0) continue;
      if (along > 1.13 && (model.bone[v] === 4 || model.bone[v] === 6)) {
        arms[model.bone[v] === 4 ? 0 : 1].push(v);
      } else if (!along && !model.ex[v+2] && local(v, 1) > -0.12 && local(v, 1) < 0.27) {
        rx = Math.max(rx, Math.abs(local(v, 0)));
        front = Math.max(front, local(v, 2)); back = Math.max(back, -local(v, 2));
      }
    }
    if (Math.min(rx, front, back) < 0.09 || arms.some(arm => arm.length < samples / 2)) throw Error("Missing skin for " + name);
    const vertices = arms.flatMap(arm => {
      arm.sort((a,b) => model.ex[a+1] - model.ex[b+1]);
      return Array.from({ length: samples / 2 }, (_, i) => arm[Math.floor(i * (arm.length - 1) / (samples / 2 - 1))]);
    });
    // The head frame in crowd-mesh.js has its origin 16 mm below the
    // authored neck. Keep only the central lip band, excluding the nose.
    const face = [...indices].map(i => i * 4).filter(v => model.bone[v] === 2 && model.ex[v] === 0 &&
      Math.abs(local(v, 3)) < 0.025 && local(v, 4) >= 0.088 && local(v, 4) < 0.125 && local(v, 5) > 0.066);
    face.sort((a,b) => Math.abs(local(a, 3)) - Math.abs(local(b, 3)));
    if (!face.length) throw Error("Missing mouth landmark on " + name);
    return { rx, front, back, vertices, armSamples: vertices, face, left: arms[0].filter(v => model.ex[v+1] >= 2.1*80), right: arms[1].filter(v => model.ex[v+1] >= 2.1*80) };
  });

  if (seated) {
    samples = Math.max(...types.map(b => b.vertices.length));
    for (const b of types) while (b.vertices.length < samples) b.vertices.push(b.vertices[0]);
  }

  // One draw of the production near-body shader. Select the draw ID by
  // vertex block so no multi-draw extension is needed in this test.
  const skin = probe("uniform vec2 uGrid;\n" + VERTEX.replaceAll("gl_DrawID", `(gl_VertexID / ${samples})`),
    "vec3 p,n; nearVertex(p,n); result=vec4(p,nCurl);", n * samples);
  const upload = new Float32Array(n * samples * 4), streams = new Map();
  function vertex(key, name, divisor) {
    const location = gl.getAttribLocation(skin.program, name);
    if (location < 0) return;
    let q = 0;
    for (const a of actors) for (const v of types[a.body].vertices) {
      for (let j = 0; j < 4; j++) upload[q++] = model[key][v+j] / divisor;
    }
    if (!streams.has(location)) {
      const buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, upload.byteLength, gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, 4, gl.FLOAT, false, 0, 0);
      streams.set(location, buffer);
    } else gl.bindBuffer(gl.ARRAY_BUFFER, streams.get(location));
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, upload);
  }
  function setSkin() {
    vertex("pos", "position", 32767);
    vertex("nrm", "normal", 127);
    vertex("bone", "nBone", 1);
    vertex("wt", "nWeight", 255);
    vertex("ex", "nEx", 1);
  }
  setSkin();
  const table = (unit, key, width, height, data) => {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, width, height, 0, gl.RGBA, gl.FLOAT, data);
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST);
    gl.uniform1i(gl.getUniformLocation(skin.program, key), unit);
  };
  table(1, "uBodies", 42, model.bodies.length, model.frames);
  const people = Float32Array.from(actors.flatMap((a,i) => [
    a.seed,a.flags,a.scale,0, 0,0,0,0, 0,0,a.body*16,a.body === 3 ? a.girth - 0.24 : a.body === 4 ? a.girth - 0.05 : a.girth, i+1,0,0,0,
  ]));
  table(2, "uPeople", 4, n, people);
  table(0, "uPoseCrowd", points, n, null);
  // Precompute the torso transforms once per frame. Additional checks
  // reuse these rows and the existing 48 skin samples on each arm.
  const torso = new Float64Array(n * 12);
  function setTorso(p) {
    for (let i = 0; i < n; i++) {
      const o = i * 4 * points + 12, b = i * 12, s = actors[i].scale;
      for (let k = 0; k < 3; k++) {
        torso[b+k] = p[o+k];
        torso[b+6+k] = (p[o+4+k] - p[o+k]) / s;
        torso[b+9+k] = (p[o+8+k] - p[o+k]) / s;
      }
      // The reference points come from the dressed torso. A heavier
      // shirt lengthens its forward marker, but nearBone normalizes
      // that axis before drawing the skin. Rebuild the same frame.
      const depth = Math.hypot(torso[b+9],torso[b+10],torso[b+11]);
      for (let k = 9; k < 12; k++) torso[b+k] /= depth;
      torso[b+3] = torso[b+7]*torso[b+11] - torso[b+8]*torso[b+10];
      torso[b+4] = torso[b+8]*torso[b+9] - torso[b+6]*torso[b+11];
      torso[b+5] = torso[b+6]*torso[b+10] - torso[b+7]*torso[b+9];
    }
  }
  function inside(i, out, j) {
    const b = i * 12, s = actors[i].scale, shape = types[actors[i].body];
    const dx = (out[j] - torso[b]) / s, dy = (out[j+1] - torso[b+1]) / s, dz = (out[j+2] - torso[b+2]) / s;
    const y = dx*torso[b+6] + dy*torso[b+7] + dz*torso[b+8];
    if (y < -.08 || y > .25) return 2;
    const x = dx*torso[b+3] + dy*torso[b+4] + dz*torso[b+5];
    const z = dx*torso[b+9] + dy*torso[b+10] + dz*torso[b+11];
    return Math.hypot(x / shape.rx, z / (z > 0 ? shape.front : shape.back));
  }
  const contacts = () => ({ samples: 0, self: 0, neighbour: 0, worst: 2, worstActor: -1, worstTime: 0 });
  function arms(summary, i, out, t) {
    let own = 2, other = 2;
    for (let j = i * 4 * samples; j < (i+1) * 4 * samples; j += 4) {
      own = Math.min(own, inside(i, out, j));
      if (i % cols) other = Math.min(other, inside(i-1, out, j));
      if (i % cols < cols - 1) other = Math.min(other, inside(i+1, out, j));
    }
    summary.samples++;
    if (own < .88) summary.self++;
    if (other < .88) summary.neighbour++;
    if (own < summary.worst) {
      summary.worst = own; summary.worstActor = i; summary.worstTime = t;
    }
  }
  function drawSkin(joints) {
    skin.activate();
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, points, n, gl.RGBA, gl.FLOAT, joints);
    return skin.sample(0);
  }
  if (seated) {
    const gaps = [], coverage = new Array(14).fill(0);
    for (const time of [1.23, 4.71, 12.63, 19.30]) {
      pose.activate();
      pose.uniform("uCrowdKind", -1);
      const joints = pose.sample(time), out = drawSkin(joints);
      actors.forEach((a, i) => {
        for (let side = 0; side < 2; side++) {
          // The relaxed curl marks the end of the descent onto a lap.
          // Skip clapping hands, transition frames and raised arms.
          const k = i * points * 4 + (side ? 72 : 48);
          if (Math.abs(joints[k+3] - .08) > .0001) continue;
          const gap = lapGap(model, types[a.body], a, side, out, i * samples * 4);
          if (!Number.isFinite(gap)) throw Error("Missing thigh contact for " + a.body + "/" + side);
          gaps.push(gap);
          coverage[2 * a.body + side]++;
        }
      });
    }
    const absolute = gaps.map(Math.abs).sort((a, b) => a-b);
    return { measured: gaps.length, fewest: Math.min(...coverage), maxGapMm: Math.max(...gaps),
      maxPenetrationMm: -Math.min(...gaps), medianMm: absolute[Math.floor(.5 * gaps.length)],
      p95Mm: absolute[Math.floor(.95 * gaps.length)] };
  }
  // The forearm pose origin is the elbow and the next vector is one
  // local metre up. Follow the wrist itself instead of the prop.
  function wristStepMm(i, prev, next) {
    const base = (i * points + 18) * 4;
    let sum = 0;
    for (let k = base; k < base + 3; k++) {
      const d = 1.29 * (next[k] - prev[k]) - .29 * (next[k+4] - prev[k+4]);
      sum += d*d;
    }
    return Math.sqrt(sum) * 1000;
  }
  function travelMm(prev, next, j) {
    return Math.hypot(next[j] - prev[j], next[j+1] - prev[j+1], next[j+2] - prev[j+2]) * 1000;
  }
  // The phone is an oriented box. A negative distance to its surface
  // detects buried fingers even when the old unsigned gap was zero.
  const axes = new Float64Array(12);
  function signedGap(cases, i, out, twoArms = false, contact = null) {
    const c = i * 16;
    for (let k = 0; k < 12; k += 4) {
      const x = cases[c+k+4] - cases[c], y = cases[c+k+5] - cases[c+1], z = cases[c+k+6] - cases[c+2];
      const d = Math.hypot(x,y,z);
      if (d < .0001) return Infinity; // hidden case collapses onto the palm
      axes[k] = x/d; axes[k+1] = y/d; axes[k+2] = z/d; axes[k+3] = d;
    }
    let gap = 1;
    for (let j = i * 4 * samples + (twoArms ? 2 * samples : 0); j < (i+1) * 4 * samples; j += 4) {
      const x = out[j]-cases[c], y = out[j+1]-cases[c+1], z = out[j+2]-cases[c+2];
      const a = Math.abs(x*axes[0] + y*axes[1] + z*axes[2]) - axes[3];
      const b = Math.abs(x*axes[4] + y*axes[5] + z*axes[6]) - axes[7];
      const d = Math.abs(x*axes[8] + y*axes[9] + z*axes[10]) - axes[11];
      const h = Math.max(a,b,d);
      if (h >= gap) continue;
      const distance = h <= 0 ? h : Math.hypot(Math.max(0,a), Math.max(0,b), Math.max(0,d));
      if (contact && distance < contact.gap) {
        contact.gap = distance;
        contact.vertex = types[actors[i].body].vertices[j / 4 % samples];
      }
      gap = Math.min(gap, distance);
    }
    return gap;
  }
  function addDistance(stats, gap) {
    stats.measured++;
    if (gap < 0) stats.penetrating++;
    if (gap < -.002) stats.deeperThan2mm++;
    stats.maxPenetrationMm = Math.max(stats.maxPenetrationMm, -1000 * gap);
    stats.maxGapMm = Math.max(stats.maxGapMm, 1000 * gap);
  }
  const distances = () => ({ measured: 0, penetrating: 0, deeperThan2mm: 0, maxPenetrationMm: 0, maxGapMm: 0 });
  // Reuse the full hand pages below for active push and return strokes.
  // The hub is 250 mm below and 55 mm behind the seated pelvis.
  const strokes = [], rim = { push: distances(), raised: 0, minLiftMm: 1000, soleErrorMm: 0 };
  function checkWheel(stroke, out) {
    const { i, joints: p, gap } = stroke;
    // The wheel's radius and lateral offset are in world metres.
    // Use the pelvis heading only. The forward pose marker inherits
    // belly depth, which never scales a metal push rim.
    const j = i * points * 4, x0 = p[j+8] - p[j], z0 = p[j+10] - p[j+2];
    const length = Math.hypot(x0, z0), fx = x0/length, fz = z0/length;
    for (let k = 0; k < samples; k++) {
      const l = (i * samples + k) * 4;
      const x = out[l] - p[j], y = out[l+1] - p[j+1] + .250, z = out[l+2] - p[j+2];
      const side = k < samples / 2 ? 0 : 1;
      const u = x*fz - z*fx - (side ? -.318 : .318), v = Math.hypot(y, x*fx + z*fz + .055) - .242;
      const distance = Math.hypot(u,v) - .010;
      if (fit && stroke.on && distance < gap[side]) {
        stroke.contacts ??= [];
        stroke.contacts[side] = types[actors[i].body].vertices[k];
      }
      gap[side] = Math.min(gap[side], distance);
    }
  }
  // Distance from the rendered forearms and fingers to each leg's
  // centre line, in unscaled metres. The soft edge varies by clothing.
  const limbSpace = {};
  function legClearance(stage, frame, p, i, out) {
    const actor = actors[i], start = i * 4 * samples, j0 = i * points * 4;
    const group = (actor.flags & 8192 ? "wheel" : "stand") + "-" + stage;
    const row = limbSpace[group] ??= { min: 9, thigh: 9, shin: 9, inside: 0, person: -1, at: 0, type: "" };
    let nearest = 2;
    for (const [bone, part] of [[7, "thigh"],[8, "shin"],[10, "thigh"],[11, "shin"]]) {
      const k = j0 + bone*12;
      const dx = p[k+12]-p[k], dy = p[k+13]-p[k+1], dz = p[k+14]-p[k+2];
      const d2 = Math.max(.01, dx*dx+dy*dy+dz*dz);
      for (let j = start; j < start + 4 * samples; j += 4) {
        const x = out[j]-p[k], y = out[j+1]-p[k+1], z = out[j+2]-p[k+2];
        const u = Math.max(0, Math.min(1, (x*dx+y*dy+z*dz)/d2));
        const d = Math.sqrt((x-u*dx)**2 + (y-u*dy)**2 + (z-u*dz)**2)/actor.scale;
        row[part] = Math.min(d, row[part]);
        nearest = Math.min(nearest, d);
        if (d < row.min) {
          row.min = d;
          row.person = i;
          row.at = frame;
          row.type = (j < start + 2*samples ? "left" : "right") + "-" + bone;
        }
      }
    }
    if (nearest < .046) row.inside++;
  }
  let closestArm;
  let feet = 0, self = 0, neighbour = 0, worst = 1, total = 0, behind = 0;
  let shoulder = 0, staggered = 0, minGrip = 1, maxGrip = 0, upperArmError = 0;
  const perBody = Array(7).fill(0), perStage = {}, nextByStage = {};
  for (let frame = -10; frame <= 126; frame++) {
    const t = frame / 30, panic = t >= 0;
    const stage = frame < -5 ? "idle" : frame < 0 ? "news" : frame < 27 ? "flinch" : frame < 87 ? "run" : "settle";
    pose.activate();
    pose.uniform("uCrowdShock", panic ? Math.max(0, 1 - t * 0.3) : stage === "news" ? 0.9 : 0);
    pose.uniform("uCrowdZone[0]", 0, 0, 0, 24);
    pose.uniform("uCrowdZoneK[0]", panic ? 1 : 0, t, 0, 0);
    pose.uniform("uCrowdKind", -1);
    const p = pose.sample(40.9 + t);
    pose.uniform("uCrowdKind", 0);
    const base = pose.sample(40.9 + t);
    skin.activate();
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, points, n, gl.RGBA, gl.FLOAT, p);
    const out = skin.sample(0);
    setTorso(p);
    actors.forEach((a,i) => {
      const at = 4 * points * i;
      if (a.flags & 8192) {
        for (const foot of [9,12]) {
          const ankle = p[at + 12*foot + 1] - p[at+1] + .555;
          rim.soleErrorMm = Math.max(rim.soleErrorMm, 1000 * Math.abs(ankle - .070*a.scale - .100));
        }
        // The two wrist angles distinguish an open return from a hand at rest.
        if (frame % 3 === 0 && Math.abs(p[at+55] - .183) < .001 && Math.abs(p[at+79] + .183) < .001) {
          const curl = p[at+51], on = Math.abs(curl - .19) < .001;
          if (on || Math.abs(curl - .08) < .001) strokes.push({ i, joints: p, on, gap: [1,1] });
        }
      }
      for (const b of [at + 36, at + 60]) {
        const length = Math.hypot(p[b+12]-p[b], p[b+13]-p[b+1], p[b+14]-p[b+2]);
        upperArmError = Math.max(upperArmError, Math.abs(length - 0.28 * a.scale));
      }
      for (let j = 0; j < points; j++) {
        if (j >= 3 && j < 21) continue;
        for (let k = 0; k < 3; k++) feet = Math.max(feet, Math.abs(p[at+4*j+k] - base[at+4*j+k]));
      }
      if (stage === "run") {
        const b = i * 12 + 9;
        const delta = torso[b]*(p[at+36]-p[at+60]) + torso[b+1]*(p[at+37]-p[at+61]) + torso[b+2]*(p[at+38]-p[at+62]);
        shoulder = Math.max(shoulder, Math.abs(delta));
      }
    });
    for (let i = 0; i < n; i++) {
      const start = i * 4 * samples;
      legClearance(stage, frame, p, i, out);
      if (frame === 19 && Math.abs(out[start+samples*2-3]-out[start+samples*4-3]) > 0.17) staggered++;
      let min = 2, other = 2, rear = 2;
      for (let j = start; j < start + 4 * samples; j += 4) {
        min = Math.min(min, inside(i,out,j));
        if (i % cols < cols - 1) other = Math.min(other, inside(i+1,out,j));
        if (i % cols) rear = Math.min(rear, inside(i-1,out,j));
        minGrip = Math.min(minGrip, out[j+3]);
        maxGrip = Math.max(maxGrip, out[j+3]);
      }
      if (min < 0.88) {
        self++;
        perStage[stage] = (perStage[stage] || 0) + 1;
        perBody[actors[i].body]++;
      }
      if (min < worst) closestArm = { i, frame, stage, body: actors[i].body, flags: actors[i].flags };
      worst = Math.min(worst, min);
      if (rear < 0.88) behind++;
      if (other < 0.88) {
        neighbour++;
        nextByStage[stage] = (nextByStage[stage] || 0) + 1;
      }
      total++;
    }
  }
  // Record each person's closest pair of palms. Use minimum wrist
  // separation only to pick the frame. Test the rendered fingers below.
  const cheering = contacts();
  const closest = new Float32Array(n * points * 4), spans = new Map();
  pose.activate();
  pose.uniform("uCrowdShock", 0);
  pose.uniform("uCrowdZoneK[0]", 0,0,0,0);
  pose.uniform("uCrowdKind", -1);
  for (let frame = -1; frame < 90; frame++) {
    const t = frame / 45 + 5;
    pose.activate();
    pose.uniform("uCrowdCheer", frame < 0 ? 0 : 1.23);
    const joints = pose.sample(t), out = drawSkin(joints);
    setTorso(joints);
    actors.forEach((a,i) => {
      arms(cheering, i, out, t);
      const start = 4 * points * i;
      const l = start + 48, r = start + 72;
      // Straight fingers on both arms during the clapping or clasping pose.
      if (Math.abs(joints[l+3] - .045) > .0001 || Math.abs(joints[r+3] - .045) > .0001) return;
      let squared = 0;
      for (let k = 0; k < 3; k++) {
        const d = 1.241 * (joints[l+k] - joints[r+k]) - .241 * (joints[l+k+4] - joints[r+k+4]);
        squared += d*d;
      }
      const w = Math.sqrt(squared) / a.scale;
      const span = spans.get(i) ?? { min: Infinity, max: 0, frame };
      if (w < span.min) {
        span.min = w;
        span.frame = frame;
        closest.set(joints.subarray(start, start + 4 * points), start);
      }
      span.max = Math.max(span.max, w);
      spans.set(i, span);
    });
  }
  pose.activate();
  pose.uniform("uCrowdCheer", 0);
  const claps = { people: 0, opening: 0, distinct: 0, contact: 0, maxGapMm: 0, maxOverlapMm: 0 };
  const pairs = new Map();
  // Ignore partial cycles at either edge of the interval.
  for (const [i, span] of spans) if (span.min < .108) pairs.set(i, [[], []]);
  setTorso(closest);
  const half = samples / 2;
  const handPages = Math.ceil(Math.max(...types.flatMap(t => [t.left.length, t.right.length])) / half);
  skin.activate();
  for (let page = 0; page < handPages; page++) {
    for (const t of types) {
      t.vertices = [t.left,t.right].flatMap(hand =>
        Array.from({ length: half }, (_, i) => hand[(page * half + i) % hand.length]));
    }
    setSkin();
    const out = drawSkin(closest);
    for (const [i,pair] of pairs) {
      const b = i * 12;
      for (let k = 0; k < samples; k++) {
        const j = 4 * (i * samples + k);
        const x = out[j] - torso[b], y = out[j+1] - torso[b+1], z = out[j+2] - torso[b+2];
        const plane = x * torso[b+3] + y * torso[b+4] + z * torso[b+5];
        if (Math.abs(plane) < .025) pair[k < half ? 0 : 1].push([x,y,z,plane,types[actors[i].body].vertices[k]]);
      }
    }
    for (const stroke of strokes) checkWheel(stroke, drawSkin(stroke.joints));
  }
  if (fit) for (const { i, contacts } of strokes) for (const v of contacts || []) pin(i, v);
  for (const { on, gap } of strokes) for (const d of gap) {
    if (on) addDistance(rim.push, d);
    else {
      rim.raised++;
      rim.minLiftMm = Math.min(rim.minLiftMm, 1000 * d);
    }
  }
  const beats = new Set();
  for (const [i,[left,right]] of pairs) {
    const span = spans.get(i);
    if (span.max - span.min > .12) {
      claps.opening++;
      beats.add(span.frame);
    }
    let nearest = 1, pair;
    for (const a of left) for (const b of right) {
      const d = Math.hypot(a[0]-b[0], a[1]-b[1], a[2]-b[2]);
      if (d < nearest) { nearest = d; if (fit) pair = [a[4], b[4]]; }
      claps.maxOverlapMm = Math.max(claps.maxOverlapMm, 1000 * (b[3] - a[3]));
    }
    if (pair) for (const v of pair) pin(i, v);
    if (nearest < .010) claps.contact++;
    claps.maxGapMm = Math.max(claps.maxGapMm, 1000 * nearest);
    claps.people++;
  }
  claps.distinct = beats.size;
  for (const t of types) t.vertices = t.armSamples;
  skin.activate();
  setSkin();
  // Cross-check the prop draw against actual detailed skin, not a wrist
  // joint. These are separate draws even when both use the close pose.
  const testGrip = probe(source, "vec3 p,n; crowdVertex(p,n); result=vec4(p,uCrowdLook.w > 0.0 ? gRecord : gBrowse);", n * 4);
  const perCase = fn => actors.flatMap(a => Array(4).fill(fn(a)).flat());
  testGrip.set("position", actors.flatMap(() => [0,-0.670,0.030,1, 0,-0.670,0.035,1, 0.038,-0.670,0.030,1, 0,-0.595,0.030,1]));
  testGrip.set("aPart", [3,1,12,7]);
  testGrip.set("iA", perCase(a => [a.x,0,a.z,0]));
  testGrip.set("iB", perCase(a => [a.seed,0,a.flags,a.scale]));
  testGrip.set("iD", [0,0,60,2048 * 4097]);
  testGrip.set("iE", perCase(a => [0,a.body << 15,a.girth,0]));
  testGrip.uniform("uCrowdClose", 1);
  testGrip.uniform("uCrowdLod", 200,300,400,0);
  for (let i = 0; i < 4; i++) testGrip.uniform("uCrowdCars[" + i + "]", 0,-9999,0,0);
  pose.activate();
  pose.uniform("uCrowdZone[0]", 0,0,0,0);
  pose.uniform("uCrowdZoneK[0]", 0,0,0,0);
  pose.uniform("uCrowdKind", -1);
  // A phone in use between incidents should face its owner. Compare
  // the screen normal and head direction with the eye-to-screen line.
  const reading = { ...contacts(), ...distances(), maxGazeDegrees: 0, maxTiltDegrees: 0 };
  // The regular arm samples catch sleeves entering shirts. For case
  // contact, measure every gripping vertex over the same trajectory.
  const grips = [];
  function gripFrame(cases, joints) {
    const frame = { cases, joints, samples: [], gaps: new Float32Array(n).fill(1) };
    grips.push(frame);
    return frame.samples;
  }
  function degrees(a, b) {
    const cosine = (a[0]*b[0] + a[1]*b[1] + a[2]*b[2]) / (Math.hypot(...a) * Math.hypot(...b));
    return Math.acos(Math.max(-1, Math.min(1, cosine))) * 180 / Math.PI;
  }
  for (let f = 0; f < 48; f++) {
    const t = f * .63;
    testGrip.activate();
    const cases = testGrip.sample(t);
    pose.activate();
    const joints = pose.sample(t), out = drawSkin(joints);
    setTorso(joints);
    const screens = gripFrame(cases, joints);
    actors.forEach((_,i) => {
      const c = 16*i, h = 4*(i * points + 6);
      if (cases[c+3] < .999) return;
      const look = [], toScreen = [], back = [];
      for (let k = 0; k < 3; k++) {
        const head = joints[h+k];
        look.push(joints[h+k+8] - head);
        const eye = head + .145 * (joints[h+4+k] - head) + .089 * look[k];
        toScreen.push(cases[c+k] - eye);
        back.push(cases[c+k+4] - cases[c+k]);
      }
      reading.maxGazeDegrees = Math.max(reading.maxGazeDegrees, degrees(look, toScreen));
      reading.maxTiltDegrees = Math.max(reading.maxTiltDegrees, degrees(back, toScreen));
      screens.push([i, reading]);
      arms(reading, i, out, t);
    });
  }
  // Sample each vertex of the gripping hand across the detailed adult
  // meshes. A slender wrist may be 40 mm away while the fingertips hold
  // the case. Reuse the skin draw in pages to avoid oversized GPU buffers.
  const scenes = [];
  for (let event = 1; event <= 8; event++) {
    const observe = p => {
      p.activate();
      p.uniform("uCrowdLook", event * 6 - 27, 0.6, 31, 255);
      p.uniform("uCrowdBeat", 4.1, 10, -1.1, event * 0.618034 % 1);
      return p.sample(40.9);
    };
    scenes.push({ cases: observe(testGrip), joints: observe(pose), gaps: new Float32Array(n).fill(1), contacts: fit ? actors.map(() => ({ gap: 1 })) : null });
  }
  // Follow the most populated event through both transitions.
  const takes = cases => {
    let k = 0;
    for (let i = 0; i < n; i++) if (cases[i*16+3] >= .99) k++;
    return k;
  };
  let event = 1;
  for (let k = 1; k < scenes.length; k++) {
    if (takes(scenes[k].cases) > takes(scenes[event-1].cases)) event = k+1;
  }
  const reference = scenes[event-1].cases;
  const phases = {};
  for (const label of ["fetch","raise","record","lower","stow"]) phases[label] = { ...contacts(), ...distances() };
  const phoneMotion = { event, dt: 1 / 60, people: takes(reference), phases, drops: 0, maxCaseStepMm: 0, maxWristStepMm: 0 };
  const raised = new Uint8Array(n), visible = new Uint8Array(n);
  let oldCases, oldJoints;
  const phoneDraw = (draw, age) => {
    draw.activate();
    draw.uniform("uCrowdLook", event * 6 - 27, .6, 31, 255);
    draw.uniform("uCrowdBeat", age, 10, -1.1, event * .618034 % 1);
    return draw.sample(40.9 + age - 4.1);
  };
  for (let f = 0; f <= 600; f++) {
    const t = f * phoneMotion.dt;
    const cases = phoneDraw(testGrip,t), joints = phoneDraw(pose,t), out = drawSkin(joints);
    setTorso(joints);
    const phones = gripFrame(cases, joints);
    for (let i = 0; i < n; i++) {
      const c = i * 16;
      if (reference[c+3] < .99) continue;
      const record = cases[c+3], gap = signedGap(cases,i,out,true);
      if (!Number.isFinite(gap)) {
        if (record > .1) phoneMotion.drops++;
        visible[i] = 0;
        continue;
      }
      const label = record >= .99 ? "record" : raised[i] ? (record < .01 ? "stow" : "lower") : (record < .01 ? "fetch" : "raise");
      if (record >= .99) raised[i] = 1;
      phones.push([i, phases[label]]);
      arms(phases[label], i, out, t);
      if (visible[i]) {
        phoneMotion.maxCaseStepMm = Math.max(phoneMotion.maxCaseStepMm, travelMm(oldCases,cases,c));
        phoneMotion.maxWristStepMm = Math.max(phoneMotion.maxWristStepMm, wristStepMm(i,oldJoints,joints));
      }
      visible[i] = 1;
    }
    oldCases = cases; oldJoints = joints;
  }
  const pages = Math.ceil(Math.max(...types.map(t => t.right.length)) / samples);
  skin.activate();
  for (let page = 0; page < pages; page++) {
    for (const t of types) {
      t.vertices = Array.from({length: samples}, (_, i) => t.right[(page * samples + i) % t.right.length]);
    }
    setSkin();
    for (const { cases, joints, samples, gaps } of grips) {
      if (!samples.length) continue;
      const out = drawSkin(joints);
      for (const [i] of samples) gaps[i] = Math.min(gaps[i], signedGap(cases, i, out));
    }
    for (const { cases, joints, gaps, contacts } of scenes) {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, points, n, gl.RGBA, gl.FLOAT, joints);
      const out = skin.sample(0);
      actors.forEach((a,i) => {
        const c = i * 16;
        if (cases[c+3] < 0.99) return;
        gaps[i] = Math.min(gaps[i], signedGap(cases, i, out, false, contacts?.[i]));
      });
    }
  }
  for (const { samples, gaps } of grips) {
    for (const [i, stats] of samples) addDistance(stats, gaps[i]);
  }
  const bodies = new Set(), signed = distances();
  for (const { gaps, cases, contacts } of scenes) actors.forEach((a,i) => {
    if (cases[i*16 + 3] < 0.99) return;
    bodies.add(a.body);
    addDistance(signed,gaps[i]);
    if (fit) pin(i, contacts[i].vertex);
  });
  const phoneGrip = { reading, signed, motion: phoneMotion, bodies: bodies.size };
  // Measure the end of the straw and the filling against the animated
  // skin around the lips. The face and the food use different materials.
  // Sample the normal clock, including motion up to and away from contact.
  const meal = probe(source, "vec3 p,n; crowdVertex(p,n); result=vec4(p,gSip);", n * 4);
  // Match the stand builder, which does not issue cups to these seats.
  const diners = actors.map(a => a.body !== 2 && !(a.flags & 8192));
  gl.activeTexture(gl.TEXTURE2);
  for (let i = 0; i < n; ++i) if (diners[i]) people[16*i+1] |= 256;
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 4, n, gl.RGBA, gl.FLOAT, people);
  gl.activeTexture(gl.TEXTURE0);
  const rolls = actors.map(a => Math.fround(a.seed) * 53.71 % 1 < 0.38);
  meal.set("position", actors.flatMap((_, i) => [
    0,0,0,1, 0,rolls[i] ? 0.114 : 0.157,rolls[i] ? 0.008 : 0,1, 0,0.050,0,1, 0,0,0.032,1,
  ]));
  meal.set("aPart", perCase(a => [3,1,Math.fround(a.seed) * 53.71 % 1 < 0.38 ? 29 : 13,8]));
  meal.set("iA", perCase(a => [a.x,0,a.z,0]));
  meal.set("iD", [0,0,60,2048 * 4097]);
  meal.uniform("uCrowdClose", 1);
  meal.uniform("uCrowdLod", 200,300,400,0);
  meal.uniform("uCrowdKind", 0);
  for (let i = 0; i < 4; i++) meal.uniform("uCrowdCars[" + i + "]", 0,-9999,0,0);
  for (const [draw, attrs] of [[pose,repeat],[meal,perCase]]) {
    draw.activate();
    draw.set("iB", attrs(a => [a.seed,0,a.body === 2 || (a.flags & 8192) ? a.flags : a.flags | 256,a.scale]));
    draw.set("iE", attrs(a => [0,(a.body << 15) | (a.body === 5 ? 8 : 0),a.girth,0]));
    draw.uniform("uCrowdLook", 0,0,0,0);
    draw.uniform("uCrowdBeat", 0,0,0,0);
  }
  // Run each meal beside every vertex of the right hand. The compact
  // mesh has fewer points; regularly spaced samples can skip an entire
  // finger, particularly the thumb where it folds behind a drink.
  const mealFrames = Array.from({ length: 256 }, (_, frame) => {
    const time = frame * .105;
    pose.activate();
    const joints = pose.sample(time);
    meal.activate();
    return { time, joints, prop: meal.sample(time), depth: new Float32Array(n).fill(1),
      palm: new Float32Array(n).fill(1), grasp: new Uint32Array(n) };
  });
  const capacity = samples - 16;
  const batches = Math.ceil(Math.max(...types.map(t => t.right.length)) / capacity);
  const grip = distances();
  let worstHand = 0;
  for (let page = 0; page < batches; page++) {
    for (const t of types) {
      t.vertices = Array.from({length: samples}, (_, k) => k < 16 ? t.face[k % t.face.length]
        : t.right[(page * capacity + k - 16) % t.right.length]);
    }
    skin.activate();
    setSkin();
    for (const { joints, prop, depth, palm, grasp } of mealFrames) {
      const out = drawSkin(joints);
      actors.forEach((a, i) => {
        if (!diners[i]) return;
        const c = i * 16, scale = .050 * a.scale;
        const ax = (prop[c+8]-prop[c])/scale, ay = (prop[c+9]-prop[c+1])/scale, az = (prop[c+10]-prop[c+2])/scale;
        for (let k = 16; k < samples; k++) {
          const j = 4 * (i*samples+k);
          const dx = out[j]-prop[c], dy = out[j+1]-prop[c+1], dz = out[j+2]-prop[c+2];
          const h = (dx*ax + dy*ay + dz*az)/a.scale;
          const r = Math.sqrt(Math.max(0,(dx*dx+dy*dy+dz*dz)/(a.scale*a.scale)-h*h));
          const signed = Math.max(-.064-h,h-(rolls[i] ? .101 : .078),r-Math.min(.043,.0375+.067*h));
          depth[i] = Math.min(depth[i], signed);
          const gap = Math.hypot(Math.max(0, Math.abs(h + .010)-.052), Math.abs(r-(.032+.088*h)));
          if (gap < palm[i]) {
            palm[i] = gap;
            if (fit) grasp[i] = types[a.body].vertices[k];
          }
        }
      });
    }
  }
  let maxReachError = 0, maxOrigin = 0, maxTip = 0, late = 0;
  let drinks = 0, bites = 0, together = 0, shortest = 1, strawError = 0;
  const tasters = new Set(), worstMouth = Array(7).fill(0);
  let previous, previousPose, peakTime = 0, maxWristStepMm = 0;
  for (const { time, joints, prop, depth, palm, grasp } of mealFrames) {
    const out = drawSkin(joints);
    let eating = 0;
    actors.forEach((a,i) => {
      const c = i*16, elbow = (i * points + 18) * 4;
      if (!diners[i]) return;
      const length = Math.hypot(joints[elbow]-joints[elbow-12], joints[elbow+1]-joints[elbow-11], joints[elbow+2]-joints[elbow-10]);
      maxReachError = Math.max(maxReachError, Math.abs(length-0.28*a.scale));
      if (previous) {
        maxWristStepMm = Math.max(maxWristStepMm, wristStepMm(i, previousPose, joints));
        maxOrigin = Math.max(maxOrigin, travelMm(previous,prop,c) / 1000);
        maxTip = Math.max(maxTip, travelMm(previous,prop,c+4) / 1000);
      }
      const height = Math.hypot(prop[c+4]-prop[c], prop[c+5]-prop[c+1], prop[c+6]-prop[c+2]) / a.scale;
      if (rolls[i]) shortest = Math.min(shortest, height);
      else strawError = Math.max(strawError, Math.abs(height - .157));
      let mouth = 1;
      for (let j = i*4*samples; j < i*4*samples+64; j+=4) {
        mouth = Math.min(mouth, Math.hypot(out[j]-prop[c+4], out[j+1]-prop[c+5], out[j+2]-prop[c+6]));
      }
      if (fit) pin(i, grasp[i]);
      addDistance(grip, depth[i]);
      worstHand = Math.max(worstHand, palm[i]);
      if (prop[c+3] > 0.999) {
        worstMouth[a.body] = Math.max(worstMouth[a.body],mouth);
        tasters.add(i);
        eating++;
        if (rolls[i]) bites++; else drinks++;
      }
    });
    previousPose = joints;
    if (eating > together) { together = eating; peakTime = time; }
    previous = prop;
  }
  for (const draw of [pose,meal]) {
    draw.activate();
    draw.uniform("uCrowdLook", 0,0,45,230);
    draw.uniform("uCrowdBeat", 2,10,-1.1,0.62);
  }
  const alarm = meal.sample(1.6);
  for (let i = 0; i < n; i++) if (diners[i] && alarm[16*i+3] > 0.01) late++;
  // Keep lip and palm measurements above at their original density.
  // Reuse the full two-arm block for a sparse whole cycle, then trigger
  // the alarm when as many people as possible are mid-bite.
  for (const t of types) t.vertices = t.armSamples;
  skin.activate();
  setSkin();
  pose.activate();
  pose.uniform("uCrowdLook", 0,0,0,0);
  pose.uniform("uCrowdBeat", 0,0,0,0);
  const normal = contacts(), interrupted = contacts();
  const interruption = { start: peakTime, dt: 1/30, started: 0, stillEating: 0, maxWristStepMm: 0,
    maxOriginStepMm: 0, maxTipStepMm: 0, worstActor: -1, worstAt: 0, contacts: interrupted };
  for (let f = 0; f < 256; f += 5) {
    const t = f * .105;
    pose.activate();
    const joints = pose.sample(t), out = drawSkin(joints);
    setTorso(joints);
    for (let i = 0; i < n; i++) if (diners[i]) arms(normal, i, out, t);
  }
  const alarmDraw = (draw, age) => {
    draw.activate();
    draw.uniform("uCrowdLook", 0,0,45,age < 0 ? 0 : 230);
    draw.uniform("uCrowdBeat", Math.max(0,age),10,age < 0 ? 0 : -1.1,.62);
    return draw.sample(peakTime + age);
  };
  let oldMeal, oldPose;
  for (let f = -1; f <= 48; f++) {
    const age = f * interruption.dt;
    const prop = alarmDraw(meal,age), joints = alarmDraw(pose,age), out = drawSkin(joints);
    setTorso(joints);
    for (let i = 0; i < n; i++) {
      if (!diners[i]) continue;
      const c = 16*i;
      arms(interrupted,i,out,age);
      if (f === 0 && prop[c+3] > .999) interruption.started++;
      if (f === 48 && prop[c+3] > .01) interruption.stillEating++;
      if (f < 0) continue;
      const movement = travelMm(oldMeal,prop,c+4);
      interruption.maxWristStepMm = Math.max(interruption.maxWristStepMm, wristStepMm(i,oldPose,joints));
      interruption.maxOriginStepMm = Math.max(interruption.maxOriginStepMm, travelMm(oldMeal,prop,c));
      if (movement > interruption.maxTipStepMm) {
        interruption.maxTipStepMm = movement;
        interruption.worstActor = i;
        interruption.worstAt = age;
      }
    }
    oldMeal = prop; oldPose = joints;
  }
  const dining = { grip, normal, interruption, dt: .105, maxWristStepMm, people: tasters.size, together, drinks, bites, shortest, strawError, late, worstMouth, worstHand, maxReachError, maxOrigin, maxTip };
  // The pole is a separate draw. Test the drawn endpoints against the
  // skinned fingers, including the changing wrist angle in the wave.
  function shafts(wet) {
    // Include the flag's lower hem in the same draw as the two pole endpoints.
    const vertices = wet ? 2 : 10;
    const shaft = probe(source, "vec3 p,n; crowdVertex(p,n); result=vec4(p,gCurl);", n * vertices);
    const per = fn => actors.flatMap(a => Array(vertices).fill(fn(a)).flat());
    const bits = a => a.flags | (wet ? 4096 : 1024);
    const jobs = [];
    const pressure = distances();
    const skinGap = types.map(() => distances());
    let headRoom = 10, wrist = 0, straight = 0;
    const hem = Array.from({length: 8}, (_, j) => [.92*j/7,.62,0,1]).flat();
    const clearance = { neighbours: 10, face: 10, width: 0 };
    shaft.set("position", actors.flatMap(() => wet ? [0,-.62,0,1, 0,.24,0,1] : [0,-.16,0,1, 0,1.18,0,1, ...hem]));
    shaft.set("aPart", wet ? [11,0,10,10] : actors.flatMap(() => [
      13,1,18,10, 13,1,18,10, ...Array(8).fill([13,1,16,10]).flat(),
    ]));
    shaft.set("iA", per(a => [a.x,0,a.z,0]));
    shaft.set("iB", per(a => [a.seed,0,bits(a),a.scale]));
    shaft.set("iD", [0,0,60,2048 * 4097]);
    shaft.set("iE", per(a => [0,a.body<<15,a.girth,0]));
    shaft.uniform("uCrowdClose", 1);
    shaft.uniform("uCrowdKind", 3);
    shaft.uniform("uCrowdLod", 200,300,400,0);
    for (let i = 0; i < 4; i++) shaft.uniform("uCrowdCars[" + i + "]", 0,-9999,0,0);
    pose.activate();
    pose.set("iB", repeat(a => [a.seed,0,bits(a),a.scale]));
    for (const draw of [shaft,pose]) {
      draw.activate();
      draw.uniform("uCrowdLook", 0,0,0,0);
      draw.uniform("uCrowdBeat", 0,0,0,0);
      draw.uniform("uCrowdWet", wet ? 1 : 0);
    }
    gl.activeTexture(gl.TEXTURE2);
    for (let i = 0; i < n; ++i) people[16*i+1] = bits(actors[i]);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 4, n, gl.RGBA, gl.FLOAT, people);
    gl.activeTexture(gl.TEXTURE0);
    for (let k = 0; k <= 60; k++) {
      const draw = d => {
        d.activate(); d.uniform("uCrowdFlagPhase", k*.045);
        d.uniform("uCrowdCheer", k < 12 ? 0 : Math.min(1.22, (k-12)/13));
        return d.sample(k / 30 + 3);
      };
      const poles = draw(shaft), joints = draw(pose);
      jobs.push({poles, joints, gap: new Float32Array(n).fill(1)});
    }
    skin.activate();
    for (let page = 0; page < pages; page++) {
      for (const t of types) {
        t.vertices = Array.from({length: samples}, (_, i) => t.right[(page * samples + i) % t.right.length]);
      }
      setSkin();
      for (const {poles, joints, gap} of jobs) {
        const out = drawSkin(joints);
        actors.forEach((a, i) => {
          if (!diners[i]) return;
          const b = 4*vertices*i, r = 4*points*i;
          const x = poles[b], y = poles[b+1], z = poles[b+2];
          const dx = poles[b+4]-x, dy = poles[b+5]-y, dz = poles[b+6]-z;
          const len = Math.hypot(dx,dy,dz);
          if (!(len > .1)) throw Error("Missing shaft " + [wet, i, x,y,z, dx,dy,dz]);
          const u = dx / len, v = dy / len, w = dz / len;
          const distance = (x,y,z) => {
            const d = Math.min(len, Math.max(0, x*u+y*v+z*w));
            return Math.hypot(x-u*d, y-v*d, z-w*d);
          };
          if (page === 0) {
            const head = d => joints[r+24+d] + .14 * (joints[r+28+d]-joints[r+24+d]);
            headRoom = Math.min(headRoom, distance(head(0)-x,head(1)-y,head(2)-z) / a.scale);
            straight = Math.max(straight, Math.abs(len/a.scale - (wet ? .86 : 1.34)));
            if (!wet) {
              // Test head height at both seated and standing depths in the next seats.
              for (let j = b+8; j < b+4*vertices; j += 4) {
                const x = poles[j], y = poles[j+1], z = poles[j+2];
                clearance.face = Math.min(clearance.face, Math.hypot(x-head(0), y-head(1), z-head(2)) / a.scale);
                if (y > 1.95) continue;
                const dx = Math.abs(x-a.x) - .635, dz = z-a.z;
                clearance.neighbours = Math.min(clearance.neighbours, Math.hypot(dx, dz), Math.hypot(dx, dz-.23));
              }
              const tip = b + 4*(vertices-1);
              clearance.width = Math.max(clearance.width,
                Math.hypot(poles[tip]-poles[b+8], poles[tip+1]-poles[b+9], poles[tip+2]-poles[b+10]) / a.scale);
            }
            wrist = Math.max(wrist, Math.abs(joints[r+75]-2));
          }
          for (let j = i*4*samples; j < (i+1)*4*samples; j+=4) {
            const d = distance(out[j]-x, out[j+1]-y, out[j+2]-z);
            gap[i] = Math.min(gap[i], d / a.scale - (wet ? .009 : .011));
          }
        });
      }
    }
    for (const {gap} of jobs) for (let i = 0; i < n; i++) if (diners[i]) {
      addDistance(pressure, gap[i]);
      addDistance(skinGap[actors[i].body], gap[i]);
    }
    return {pressure, skinGap, headRoom, wrist, straight, ...(!wet && {clearance})};
  }
  const flags = shafts(false), umbrellas = shafts(true);
  const banners = checkBanners(probe, source);
  let lips;
  if (fit) {
    const { LIP_Y, LIP_Z } = await import("/js/people-lips.js");
    lips = LIP_Y.map((y, i) => [y, LIP_Z[i]]);
  }
  rim.transfer = checkWheelTransfer(probe, source);
  return { closestArm, limbSpace, banners, flags, umbrellas, lips, anchors: anchors?.map(set => [...set].sort()), rim, cheering, claps, dining, phoneGrip, total, self, neighbour, behind, worst, feet, upperArmError, staggered, shoulder, minGrip, maxGrip, perStage, perBody, nextByStage };
}
// Compare the actual rendered hand with the fabric under it. Work in
// draw-local indices so we can use the same skinning pass as the arms.
function lapVertices(model, lod, body) {
  const r = model.ranges[body * 3 + lod], vertices = [], faces = [], hands = [[], []];
  const used = new Map();
  function index(v) {
    if (!used.has(v)) {
      used.set(v, vertices.length);
      vertices.push(v);
    }
    return used.get(v);
  }
  for (let j = r.start; j < r.start + r.count; j += 3) {
    const f = [model.idx[j] * 4, model.idx[j+1] * 4, model.idx[j+2] * 4];
    if (f.some(v => model.ex[v] > 1 || model.ex[v+1])) continue;
    if (!f.some(v => model.pos[v+1] >= 6400 && model.pos[v+1] <= 14780)) continue;
    faces.push(f.map(index));
  }
  for (const vi of new Set(model.idx.slice(r.start, r.start + r.count))) {
    const v = vi * 4, bone = model.bone[v];
    if (model.ex[v] || model.ex[v+1] < 2.09 * 80 || (bone !== 4 && bone !== 6)) continue;
    hands[bone === 4 ? 0 : 1].push(index(v));
  }
  return { faces, vertices, hands };
}

// Vertical distance to the uppermost visible triangle under each palm
// or finger. Exclude the part of the trousers cut away by the shorts
// shader. At the hem the bare leg can be the actual point of contact.
function lapGap(model, body, actor, hand, skin, start) {
  const shorts = actor.flags & 32, hem = (0.815 + (actor.body === 4 ? 0.03 : 0.05) * ((actor.seed * 17.3) % 1)) * 80;
  let gap = Infinity;
  for (const v of body.hands[hand]) {
    const k = start + v * 4, x = skin[k], z = skin[k+2];
    for (const f of body.faces) {
      const a = start + f[0] * 4, b = start + f[1] * 4, c = start + f[2] * 4;
      if (x < Math.min(skin[a], skin[b], skin[c]) || x > Math.max(skin[a], skin[b], skin[c]) ||
          z < Math.min(skin[a+2], skin[b+2], skin[c+2]) || z > Math.max(skin[a+2], skin[b+2], skin[c+2])) continue;
      const ax = skin[b] - skin[a], az = skin[b+2] - skin[a+2];
      const bx = skin[c] - skin[a], bz = skin[c+2] - skin[a+2];
      const d = ax * bz - az * bx;
      if (Math.abs(d) < 1e-10) continue;
      const dx = x - skin[a], dz = z - skin[a+2];
      const s = (dx * bz - dz * bx) / d, t = (ax * dz - az * dx) / d;
      if (s < 0 || t < 0 || s+t > 1) continue;
      const [i, j, l] = f.map(ix => body.vertices[ix]);
      if (shorts && !model.ex[i] && actor.body !== 6 &&
          model.ex[i+2] * (1-s-t) + s * model.ex[j+2] + t * model.ex[l+2] > hem) continue;
      const top = skin[a+1] * (1-s-t) + s * skin[b+1] + t * skin[c+1];
      gap = Math.min(gap, skin[k+1] - top);
    }
  }
  return gap * 1000 / actor.scale;
}

// Four hands and a separate draw of the whole banner. Follow the cloth
// from chest height through the lift. Local +Z points toward the lower
// row. The front of this tread is 0.56 * 1.06 m from the row origin.
function checkBanners(probe, source) {
  const count = 28, stride = 4 + 11 * 3, half = 1.5 * .635;
  const draw = probe(source, "vec3 p,n; crowdVertex(p,n); result=vec4(p,gCurl);", count * stride);
  const pos = [], part = [], roots = [], flags = [], kinds = [];
  for (let i = 0; i < count; i++) {
    const seed = (i + .367) / count;
    function vertex(x, group, body) {
      roots.push(x, 0, 0, 0);
      flags.push(seed, group, 2048 | 4 | 8 | 1 | (body % 2 ? 262144 : 0), 1);
      kinds.push(0, body << 15, 0, 0);
    }
    for (const s of [-1, 1]) for (const hand of [-1, 1]) {
      vertex(s * half, (s + 1) / 2, (i + (s + 1)) % 7);
      pos.push(0, -.615, 0, 1);
      part.push(hand > 0 ? 2 : 3, 1, 3, 0);
    }
    for (let row = 0; row < 3; row++) for (let col = -5; col <= 5; col++) {
      const span = Math.max(-1, Math.min(1, col / 3)), palm = col - 4 * span;
      vertex(0, .5, 0);
      pos.push(span * half + palm * .22, -.29 * row, 0, 1);
      part.push(10, palm, 17, 10);
    }
  }
  draw.set("position", pos);
  draw.set("aPart", part);
  draw.set("iA", roots);
  draw.set("iB", flags);
  draw.set("iD", [0, 0, 60, 2048 * 4097]);
  draw.set("iE", kinds);
  draw.uniform("uCrowdLod", 200, 300, 400, 0);
  for (let i = 0; i < 4; i++) draw.uniform("uCrowdCars[" + i + "]", 0, -9999, 0, 0);
  let measured = 0, reach = 0, low = 10, peak = 0, pin = 0, jerk = 0;
  const columns = [0, 2, 8, 10];
  for (const detail of [-1, 3]) {
    draw.uniform("uCrowdKind", detail);
    let previous;
    for (let step = 0; step <= 96; ++step) {
      draw.uniform("uCrowdCheer", step / 80);
      draw.uniform("uCrowdFlagPhase", step / 24);
      const out = draw.sample(7 + step / 30);
      for (let i = 0; i < count; ++i) {
        const start = i * stride * 4;
        for (let j = start + 16; j < start + 4 * stride; j += 4) {
          reach = Math.max(reach, out[j + 2]);
          if (previous) jerk = Math.max(jerk, Math.hypot(out[j]-previous[j], out[j+1]-previous[j+1], out[j+2]-previous[j+2]));
        }
        for (let hand = 0; hand < 4; ++hand) {
          const a = start + hand * 4, b = start + (4 + columns[hand]) * 4;
          low = Math.min(low, out[b+1]);
          peak = Math.max(peak, out[b+1]);
          pin = Math.max(pin, Math.hypot(out[a]-out[b], out[a+1]-out[b+1], out[a+2]+.015-out[b+2]));
          measured++;
        }
      }
      previous = out;
    }
  }
  return { measured, reach, low, peak, pin, jerk };
}

// Two GP front-row riders turning out of their bays, the second one
// reading a phone. Measure in the chair's frame so turning the chair
// with a hand on the rim does not count as a sudden reach.
function checkWheelTransfer(probe, source) {
  // Seed, flags, scale, body, group, girth.
  const riders = [
    [.963022888, 286724, .9979014, 1, .17612278, .04933],
    [.737303495, 24596, .9818001, 0, .15377401, .04852],
  ];
  const joints = [2,3].flatMap(c => [
    [c, 2, -.280], [c, 2, -.521], [c, 2, -.617], // elbow, wrist, palm
    [c+2, 5, -.400], [c+4, 6, 0],                 // knee and ankle
  ]);
  const pose = probe(source, `
    vec3 p,n; crowdVertex(p,n);
    vec3 local = transpose(cMy(iA.w + gTurn)) * (p - iA.xyz - gMove);
    result = vec4(local, aPart.x < 4.0 ? gDrive : aPart.x < 6.0 ? gFilm : gWheel);
  `, riders.length * joints.length);
  const repeat = fn => riders.flatMap(a => joints.flatMap(j => fn(a,j)));
  pose.set("aPart", repeat((a,[chain,slot]) => [chain, 1, slot, 0]));
  pose.set("position", repeat((a,[,,y]) => [0, y, 0, 1]));
  pose.set("iA", [0,0,0,0]);
  pose.set("iB", repeat(([seed, flags, scale,,group]) => [seed, group, flags, scale]));
  pose.set("iD", [0,0,60,2048 * 4097]);
  pose.set("iE", repeat(([,,,body,,girth]) => [0, body << 15, girth, 0]));
  pose.uniform("uCrowdKind", -1);
  pose.uniform("uCrowdZone[0]", 1.9, 0, 2, 24);
  for (let i = 0; i < 4; i++) pose.uniform("uCrowdCars[" + i + "]", 0,-9999,0,0);
  const result = { owners: 0, catches: 0, occupied: 0, maxWristMm: 0, maxReturnMm: 0, minShinMm: 1000 };
  let last;
  for (let frame = 0; frame <= 52; frame++) {
    // Replay the approach, then the last part of the return into the bay.
    const home = frame > 30, t = home ? 4 + (frame-31)/30 : frame/30;
    if (frame === 31) last = null;
    pose.uniform("uCrowdZoneK[0]", home ? Math.max(0, .22 - .375*(t-4)) : 1, t, home ? .375 : 0, 0);
    const p = pose.sample(11.1 + t);
    for (let j = 0; j < p.length; j += 20) {
      const grip = p[j+3], phone = p[j+15], wheel = p[j+19];
      if (!frame && phone > .5 && j % 40 === 0) result.owners++;
      if (grip > 0 && phone > .01) result.occupied++;
      if (grip === 1 && last?.[j+3] < 1 && wheel < .001) result.catches++;
      if (last) {
        const w = j+4;
        const d = Math.hypot(p[w]-last[w], p[w+1]-last[w+1], p[w+2]-last[w+2]);
        if (home) result.maxReturnMm = Math.max(result.maxReturnMm, 1000*d);
        else result.maxWristMm = Math.max(result.maxWristMm, 1000*d);
      }
      // Sweep the forearm axis against the segment from knee to ankle.
      const a = j+12, u = p[a+4]-p[a], v = p[a+5]-p[a+1], w = p[a+6]-p[a+2];
      for (let k = 0; k <= 8; k++) {
        const delta = n => p[j+n] + (p[j+8+n]-p[j+n]) * k/8 - p[a+n];
        const x = delta(0), y = delta(1), z = delta(2);
        const s = Math.max(0, Math.min(1, (x*u+y*v+z*w)/(u*u+v*v+w*w)));
        result.minShinMm = Math.min(result.minShinMm, 1000 * Math.hypot(x-s*u, y-s*v, z-s*w));
      }
    }
    last = p;
  }
  return result;
}
