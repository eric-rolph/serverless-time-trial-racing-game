// Run by tools/crowd-escape.mjs. Test both stand shaders on the same recorded poses.
// Alternate the direction of escape by row. A contact means any sampled
// forearm or finger vertex fell inside 88% of the shirt ellipse in that
// frame. This is a deep-overlap proxy, not a full mesh collision test.
export async function checkGestures(gl, probe, source) {
  const { VERTEX, JOINTS, readPeople } = await import("/js/people-near.js");
  const model = readPeople(await (await fetch("/people.bin")).arrayBuffer());
  const cols = 16, n = cols * 7, points = 3 * JOINTS.length, samples = 96;
  const actors = Array.from({ length: n }, (_, i) => {
    const body = i % 7, slight = [1,2,4,6].includes(body), child = body === 2;
    const flags = 4 | (i % 3 === 0 ? 1 : 0) | (slight ? 262144 : 0) | (child ? 512 : 0)
      | (body === 5 ? 16 : 0) | (i % 41 === 0 ? 8192 : 0);
    const seed = (i * 0.618033989 + 0.1357) % 1, girth = body === 3 ? 0.25 : body === 4 ? 0.09 : child ? 0.02 : 0;
    return { seed, flags, scale: child ? 0.74 : 0.96 + 0.08 * seed, body, girth,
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
  pose.set("iE", repeat(a => [0, 0, a.girth, 0]));
  pose.uniform("uCrowdLod", 200, 300, 400, 0);
  for (let i = 0; i < 4; i++) pose.uniform("uCrowdCars[" + i + "]", 0, -9999, 0, 0);

  // From every detailed body sample real skin vertices between elbow and
  // fingertips, and build a conservative stomach envelope from its shirt.
  const types = model.bodies.map((name, body) => {
    const r = model.ranges[body * 3], indices = new Set(model.idx.slice(r.start, r.start + r.count));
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
    return { rx, front, back, vertices };
  });

  // One draw of the production near-body shader. Select the draw ID by
  // vertex block so no multi-draw extension is needed in this test.
  const skin = probe("uniform vec2 uGrid;\n" + VERTEX.replaceAll("gl_DrawID", `(gl_VertexID / ${samples})`),
    "vec3 p,n; nearVertex(p,n); result=vec4(p,nCurl);", n * samples);
  const vertex = (key, name, divisor) => {
    const array = [];
    for (const a of actors) for (const v of types[a.body].vertices) {
      for (let j = 0; j < 4; j++) array.push(model[key][v+j] / divisor);
    }
    skin.set(name, array);
  };
  vertex("pos", "position", 32767);
  vertex("nrm", "normal", 127);
  vertex("bone", "nBone", 1);
  vertex("wt", "nWeight", 255);
  vertex("ex", "nEx", 1);
  const table = (unit, key, width, height, data) => {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, width, height, 0, gl.RGBA, gl.FLOAT, data);
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST);
    gl.uniform1i(gl.getUniformLocation(skin.program, key), unit);
  };
  table(1, "uBodies", 42, model.bodies.length, model.frames);
  table(2, "uPeople", 4, n, Float32Array.from(actors.flatMap((a,i) => [
    a.seed,a.flags,a.scale,0, 0,0,0,0, 0,0,a.body*16,a.body === 3 ? a.girth - 0.24 : a.body === 4 ? a.girth - 0.05 : a.girth, i+1,0,0,0,
  ])));
  table(0, "uPoseCrowd", points, n, null);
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
    const frames = actors.map((a,i) => {
      const at = 4 * points * i, o = at + 12;
      for (const b of [at + 36, at + 60]) {
        const length = Math.hypot(p[b+12]-p[b], p[b+13]-p[b+1], p[b+14]-p[b+2]);
        upperArmError = Math.max(upperArmError, Math.abs(length - 0.28 * a.scale));
      }
      for (let j = 0; j < points; j++) {
        if (j >= 3 && j < 21) continue;
        for (let k = 0; k < 3; k++) feet = Math.max(feet, Math.abs(p[at+4*j+k] - base[at+4*j+k]));
      }
      const y0 = (p[o+4]-p[o])/a.scale, y1 = (p[o+5]-p[o+1])/a.scale, y2 = (p[o+6]-p[o+2])/a.scale;
      const z0 = (p[o+8]-p[o])/a.scale, z1 = (p[o+9]-p[o+1])/a.scale, z2 = (p[o+10]-p[o+2])/a.scale;
      const x0 = y1*z2-y2*z1, x1 = y2*z0-y0*z2, x2 = y0*z1-y1*z0;
      const { rx, front, back } = types[a.body];
      const depth = k => z0*(p[at+k]-p[o]) + z1*(p[at+k+1]-p[o+1]) + z2*(p[at+k+2]-p[o+2]);
      if (stage === "run") shoulder = Math.max(shoulder, Math.abs(depth(36)-depth(60)));
      return j => {
        const dx = (out[j]-p[o])/a.scale, dy = (out[j+1]-p[o+1])/a.scale, dz = (out[j+2]-p[o+2])/a.scale;
        const y = dx*y0 + dy*y1 + dz*y2;
        if (y < -0.08 || y > 0.25) return 2;
        const x = dx*x0 + dy*x1 + dz*x2, z = dx*z0 + dy*z1 + dz*z2;
        return Math.hypot(x / rx, z / (z > 0 ? front : back));
      };
    });
    for (let i = 0; i < n; i++) {
      const start = i * 4 * samples;
      if (frame === 19 && Math.abs(out[start+samples*2-3]-out[start+samples*4-3]) > 0.17) staggered++;
      let min = 2, other = 2, rear = 2;
      for (let j = start; j < start + 4 * samples; j += 4) {
        min = Math.min(min, frames[i](j));
        if (i % cols < cols - 1) other = Math.min(other, frames[i+1](j));
        if (i % cols) rear = Math.min(rear, frames[i-1](j));
        minGrip = Math.min(minGrip, out[j+3]);
        maxGrip = Math.max(maxGrip, out[j+3]);
      }
      if (min < 0.88) {
        self++;
        perStage[stage] = (perStage[stage] || 0) + 1;
        perBody[actors[i].body]++;
      }
      worst = Math.min(worst, min);
      if (rear < 0.88) behind++;
      if (other < 0.88) {
        neighbour++;
        nextByStage[stage] = (nextByStage[stage] || 0) + 1;
      }
      total++;
    }
  }
  return { total, self, neighbour, behind, worst, feet, upperArmError, staggered, shoulder, minGrip, maxGrip, perStage, perBody, nextByStage };
}
