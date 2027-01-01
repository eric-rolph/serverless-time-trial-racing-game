#!/usr/bin/env node
// Exercise the production vertex programs, including the poses used by
// people-near, and read their world motion back via WebGL 2 transform feedback.
// Run with node tools/crowd-escape.mjs in the GPU queue. Add --middle to
// inspect the smaller hands in the next rows. --landmarks records the
// fine skin contacts for tools/stand-hands.py. --guests checks fresh
// poses without re-fitting the skin. --footing checks seated and standing
// shoe contact separately. No external requests.
import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { chromium } from "playwright";
import { strict as assert } from "node:assert";

const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || "chrome", args: ["--enable-gpu", "--ignore-gpu-blocklist", "--mute-audio"] });
try {
  const page = await browser.newPage();
  await page.route("**/*", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/") return route.fulfill({ contentType: "text/html", body: "<canvas></canvas>" });
    if (path === "/footing.js") return route.fulfill({ contentType: "application/javascript", body: await readFile(new URL("./stand-footing.mjs", import.meta.url)) });
    if (path === "/gestures.js") return route.fulfill({ contentType: "application/javascript", body: await readFile(new URL("./stand-gestures.mjs", import.meta.url)) });
    if (path === "/faces.js") return route.fulfill({ contentType: "application/javascript", body: await readFile(new URL("./stand-faces.mjs", import.meta.url)) });
    if (path === "/visibility.js") return route.fulfill({ contentType: "application/javascript", body: await readFile(new URL("./stand-visibility.mjs", import.meta.url)) });
    if (path === "/reactions.js") return route.fulfill({ contentType: "application/javascript", body: await readFile(new URL("./stand-reactions.mjs", import.meta.url)) });
    if (path === "/people.bin") return route.fulfill({ body: gunzipSync(await readFile(new URL("../worker/public/models/people.bin", import.meta.url))) });
    if (!/^\/(js|vendor)\/[\w.-]+\.js$/.test(path)) return route.abort();
    let body = await readFile(new URL("../worker/public" + path, import.meta.url), "utf8");
    if (path === "/js/crowd-mesh.js") body += "\nexport { CROWD_VERTEX, createStandView };";
    if (path === "/js/people-near.js") body += "\nexport { VERTEX, JOINTS };";
    if (path === "/js/race-day-world.js") body += "\nexport { PEOPLE_GLSL, poseTexture, CLIP_AT };";
    await route.fulfill({ contentType: "application/javascript", body });
  });
  await page.goto("http://localhost/");
  const report = await page.evaluate(async ({ lod, fit, guests, feet }) => {
    const { CROWD_VERTEX, CROWD_GLSL } = await import("/js/crowd-mesh.js");
    const { PEOPLE_GLSL, poseTexture, CLIP_AT } = await import("/js/race-day-world.js");
    const gl = document.querySelector("canvas").getContext("webgl2");
    const attr = (program, name) => gl.getAttribLocation(program, name);
    const shader = (type, source) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, "#version 300 es\nprecision highp float;\nprecision highp int;\n" + source);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(s));
      return s;
    };
    function probe(source, main, n) {
      const p = gl.createProgram();
      gl.attachShader(p, shader(gl.VERTEX_SHADER, `
#define attribute in
#define varying out
uniform mat4 modelMatrix;
uniform vec3 cameraPosition;
in vec3 normal, position;
out vec4 result;
${source}
void main() { gl_Position = vec4(0.0); ${main} }`));
      gl.attachShader(p, shader(gl.FRAGMENT_SHADER, "out vec4 c; void main() { c = vec4(1.); }"));
      gl.transformFeedbackVaryings(p, ["result"], gl.INTERLEAVED_ATTRIBS);
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(p));
      gl.useProgram(p);
      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      // WebGL keeps constants on the context, not in a vertex array.
      // A link can assign the same location to iE in the stand and
      // aFlee on the track. Restore each probe's constants on rebind.
      const constants = new Map();
      const set = (name, arr) => {
        const i = attr(p, name);
        if (i < 0) return;
        if (arr.length === 4) {
          gl.disableVertexAttribArray(i);
          constants.set(i, Float32Array.from(arr));
          gl.vertexAttrib4fv(i, arr);
          return;
        }
        constants.delete(i);
        gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
        gl.bufferData(gl.ARRAY_BUFFER, Float32Array.from(arr), gl.STATIC_DRAW);
        gl.enableVertexAttribArray(i);
        gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 0, 0);
      };
      const output = gl.createBuffer(), data = new Float32Array(n * 4);
      gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, output);
      gl.bufferData(gl.TRANSFORM_FEEDBACK_BUFFER, data.byteLength, gl.STREAM_READ);
      gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, output);
      gl.enable(gl.RASTERIZER_DISCARD);
      const uniform = (key, ...v) => gl["uniform" + v.length + "fv"](gl.getUniformLocation(p, key), v);
      gl.uniformMatrix4fv(gl.getUniformLocation(p, "modelMatrix"), false, [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
      function sample(time) {
        uniform("uWindTime", time);
        gl.beginTransformFeedback(gl.POINTS);
        gl.drawArrays(gl.POINTS, 0, n);
        gl.endTransformFeedback();
        gl.getBufferSubData(gl.TRANSFORM_FEEDBACK_BUFFER, 0, data);
        const err = gl.getError();
        if (err || !data.every(Number.isFinite)) throw Error("Invalid GPU output " + err);
        return data.slice();
      }
      function activate() {
        gl.useProgram(p);
        gl.bindVertexArray(vao);
        for (const [i, value] of constants) gl.vertexAttrib4fv(i, value);
        gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, output);
      }
      return { uniform, set, sample, activate, program: p };
    }
    if (feet) {
      const { footing } = await import("/footing.js");
      return { footing: footing(probe, CROWD_VERTEX) };
    }
    function spread(list) {
      const v = list.slice().sort((a,b) => a-b);
      return [0.1, 0.5, 0.9].map(q => +v[Math.floor(q * v.length)].toFixed(3));
    }
    const seed = i => (i * 0.618033989 + 0.1357) % 1;
    const rows = 8, cols = 28, n = rows * cols;
    const stand = probe(CROWD_VERTEX, `
      crowdDrive(iB.x, int(iB.z), iB.w);
      result = vec4(iA.x + gMove.x, gAnkL.z - gAnkR.z, gArmL.x, gHip.y);
    `, n);
    const seats = Array.from({length:n}, (_, i) => i);
    stand.set("iA", seats.flatMap(i => [0.65 * (i % cols + 0.5), 1, -0.91 - 0.83 * Math.floor(i / cols), 0]));
    stand.set("iB", seats.flatMap(i => [seed(i), seed(i>>1), 4, 1]));
    stand.set("iD", [0, 1, 60, 0]);
    stand.uniform("uCrowdZone[0]", 0, 0, 0, 24);
    let spacing = Infinity, drift = 0, reverse = 0;
    const peaks = new Float32Array(n), starts = new Float32Array(n);
    let prev = null;
    for (let f = 0; f <= 240; f++) {
      const t = f / 60;
      stand.uniform("uCrowdZoneK[0]", 1, t, 0, 0);
      const xyz = stand.sample(t);
      for (const i of seats) {
        const k = i * 4;
        if (i % cols) spacing = Math.min(spacing, xyz[k] - xyz[k-4]);
        if (!prev) continue;
        const v = 60 * (xyz[k] - prev[k]);
        if (v > 0.25 && !starts[i]) starts[i] = t;
        peaks[i] = Math.max(peaks[i], v);
        reverse = Math.max(reverse, -v);
      }
      if (f === 81) {
        const held = stand.sample(t + 7.12);
        for (const i of seats) if (peaks[i] > 2) drift = Math.max(drift, Math.abs(held[4*i+1] - xyz[4*i+1]));
      }
      prev = xyz;
    }
    // A second, non-negotiable exclusion area for a live car.
    stand.uniform("uCrowdZoneK[0]", 0, 0, 0, 0);
    stand.uniform("uCrowdClear[0]", 0, 0, 6, 0.97);
    const clear = stand.sample(4);
    const clearance = Math.min(...seats.map(i => Math.hypot(clear[4*i], 0.91 + 0.83 * Math.floor(i / cols))));
    const tex = poseTexture().image;
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, tex.width, tex.height, 0, gl.RGBA, gl.FLOAT, tex.data);
    for (const key of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, key, gl.NEAREST);
    const track = probe(PEOPLE_GLSL(CROWD_GLSL.pars), `
      vec3 p,n;
      apexEvalPedestrian(vec3(0.0), vec3(0.,1.,0.), mat4(1.0), p,n);
      result = vec4(p, n.y);
    `, n);
    track.set("aSpec", seats.flatMap(i => [seed(i), 0, 0, 0]));
    track.set("aPath", [7, 0, 0, 3]);
    track.set("aJob", [CLIP_AT.idle.row, CLIP_AT.idle.n, 7, 0]);
    track.set("aBone", [0, 0, 0, 0]);
    let endpoint = 0, peakJump = 0;
    const pace = new Float32Array(n), delays = new Float32Array(n);
    prev = null;
    for (let f = 0; f <= 240; f++) {
      const t = f / 60, pos = track.sample(t);
      for (const i of seats) {
        const x = pos[i*4], v = 60 * (x - (prev?.[i*4] ?? 0));
        if (v > 0.25 && !delays[i]) delays[i] = t;
        pace[i] = Math.max(pace[i], v);
        peakJump = Math.max(peakJump, v);
        reverse = Math.max(reverse, -v);
        if (f === 240) endpoint = Math.max(endpoint, Math.abs(x - 7));
      }
      prev = pos;
    }
    const { checkReactions, checkPhones, checkInterruptedMeals } = await import("/reactions.js");
    const phones = checkPhones(probe, CROWD_VERTEX);
    const reactions = checkReactions(gl, probe, CROWD_VERTEX, PEOPLE_GLSL(CROWD_GLSL.pars), CLIP_AT.idle);
    reactions.meals = checkInterruptedMeals(probe, CROWD_VERTEX);
    const { checkFaces } = await import("/faces.js");
    const faces = await checkFaces(probe, CROWD_VERTEX);
    const { checkGestures } = await import("/gestures.js");
    const gestures = await checkGestures(gl, probe, CROWD_VERTEX, lod, fit, guests);
    gestures.laps = await checkGestures(gl, probe, CROWD_VERTEX, lod, false, guests, true);
    const { checkStandView } = await import("/visibility.js");
    const visibility = await checkStandView(probe, CROWD_VERTEX);
    return { perScene: n, faces, phones, gestures, visibility, reactions, stand: { start: spread(starts), peak: spread(peaks), spacing, drift, clearance },
      trackside: { start: spread(delays), peak: spread(pace), peakJump, endpoint }, reverse };
  }, { feet: process.argv.includes("--footing"), lod: process.argv.includes("--middle") ? 1 : 0, fit: process.argv.includes("--landmarks"), guests: process.argv.includes("--guests") });
  console.log(JSON.stringify(report, null, 2));
  if (report.footing && !process.argv.includes("--observe")) {
    for (const pass of report.footing) {
      const { adults, children } = pass;
      if (pass.wave) assert(adults.rose === adults.n, "the row still gets up to join the wave");
      assert(adults.lost === 0, "an adult keeps both heels and toes down through the wave");
      for (const group of [adults, children]) {
        assert(group.stood === group.n, "even short spectators transfer their weight off the seat");
        assert(group.gapMm < 4, "both soles take weight before the body comes up");
        assert(group.slideMm < 2 && group.depthMm < 2, "keep weight on the same patch of tread");
        assert(group.hipSpeed < 2.7 && group.kneeSpeed < 3.2 && group.shoeSpeed < 1.5, "spread the rise across the whole beat");
      }
    }
  } else if (!process.argv.includes("--observe")) {
    const { stand, trackside, gestures: g } = report;
    const { laps } = g;
    assert(laps.measured > 1000 && laps.fewest > 55 && laps.medianMm < 4 && laps.p95Mm < 9 &&
      Math.max(laps.maxPenetrationMm, laps.maxGapMm) < 16, "rest each hand on the posed leg or skirt");
    const r = report.reactions;
    const meals = r.meals;
    assert(Math.max(meals.gripMm, meals.tipMm) < 2, "keep food and drinks steady as the alarm expires");
    assert(!meals.quiet.lifted && !meals.quiet.bitten && meals.quiet.shortest > 113,
      "keep food intact and hands down while the stand is quiet");
    assert(meals.ordinary.lifted > 250 && meals.ordinary.bitten > 75 &&
      Math.max(meals.quiet.strawError, meals.ordinary.strawError) < .1, "keep ordinary bites and drinks");
    assert(r.near > 0.9 && r.mid > 0.9 && r.trackside > 0.9, "look at the distant impact despite the passing car");
    assert(r.released > .8, "near faces return to the race");
    assert(r.far > .7 && r.farReleased > .7, "turn the far face strips, then return the same faces to the race");
    assert(r.farJump < .02, "keep the far face, arm and seated height steady across the alarm handoff");
    assert(r.onset > 0.22 && r.recovery > 2 && r.poses > 8, "vary onset, recovery and gesture across the same row");
    assert(r.chair < 0.6, "spectators using wheelchairs stay seated");
    for (const s of r.flights) {
      assert(s.early > .1 && s.early < .85 && s.duck > .9 && s.late > .05 && s.late < .95 && !s.clear,
        "stagger cover and recovery around the predicted crossing");
      assert(!s.row && !s.remote && !s.behind && !s.surprise, "localize a warning to people who could see it in time");
      assert(s.move < .001 && s.out > 3, "duck in place but still clear a genuine intrusion");
      if (s.mode === 8192) assert(s.hip < .6, "stay in the wheelchair when taking cover");
    }
    for (const s of r.settled) {
      assert(!s.hovering && !s.bent && s.tilted < s.seats / 10, "rest on the seat or bank during a sustained hush");
      assert(s.watching > s.seats / 5 && s.watching < s.seats * .8, "keep some attention on either side of the incident");
    }
    for (const w of r.witness) {
      assert(!w.jumps && w.head < .1 && Number.isFinite(w.arm + w.hip),
        "the end of the first alarm must not jerk heads, arms or seats");
      assert(!w.behind && !w.unseen && w.right > .1 && w.right < .75,
        "check a visible incident from the bank without turning to watch one behind the row");
      assert(w.min > .12 && w.max < .8 && w.returns > 50 && w.clear < .1,
        "turn back to the scene at different times, and release it on the all-clear");
    }
    assert(r.standGap >= 4.4 && r.trackGap >= 4.4 && r.heldDrift < 0.03 && r.upperDeck < 0.01, "clear the flames and stay clear on the same level");
    assert(r.maxStep < 0.12 && r.hidden === 0, "get there on foot without disappearing or jumping to the destination");
    assert(r.cheer[1] > r.cheer[0] && r.cheer[2] > r.cheer[1] && r.cheer[2] < 0.9 && r.cheer[3] < r.cheer[2], "let the cheer build and subside, with some people still watching");
    for (const { seats, together, crest, watching, arms } of r.terraces) {
      assert(crest > seats / 6 && arms > seats / 10, "the passing field still gets a visible response");
      assert(watching >= seats / 10 && together < seats / 5, "leave some people seated and spread the rest over time");
    }
    assert(r.spacing > 0.39 && r.hillside >= 4.4, "make room between shoulders while clearing a fire on the slope");
    assert(r.laneGap >= 4.4 && r.jump < 0.12 && r.resumed < 0.001, "keep walkers clear and rejoin the lane smoothly");
    assert(stand.spacing > 0.25 && stand.clearance >= 6, "keep seat order and clear the car");
    assert(stand.drift < 0.02, "the feet of a runner must not keep cycling without displacement");
    assert(trackside.peak[2] - trackside.peak[0] > 1.2 && trackside.start[2] - trackside.start[0] > 0.24, "vary starts and pace");
    assert(trackside.peakJump < 5.1 && trackside.endpoint < 0.002 && report.reverse < 0.002, "no teleport, reversal or overshoot");
    assert(g.feet < 0.00001 && g.upperArmError < 0.00001, "keep the foot poses, hip motion and upper-arm lengths");
    assert(g.self === 0 && g.worst >= 0.9, "hands and forearms must clear the stomach");
    assert(!g.neighbour && !g.behind, "keep arms outside both neighbours in the evacuation run");
    assert(g.staggered > 28 && g.shoulder > 0.04 && g.shoulder < 0.12, "stagger the hands and let the shoulders lead");
    assert(g.minGrip >= 0 && g.minGrip < 0.15 && g.maxGrip > 0.7 && g.maxGrip <= 1, "open the fingers on recoil, close them on the run");
    const { rim } = g;
    assert(rim.push.measured > 45 && rim.push.maxPenetrationMm < 5 && rim.push.maxGapMm < 5 && rim.raised > 10 && rim.minLiftMm > 30,
      "grip the rim during a push or stop, then lift clear on the return stroke");
    assert(rim.soleErrorMm < 1, "rest both shoes on the footplate");
    const transfer = rim.transfer;
    assert(transfer.owners === 1 && !transfer.occupied && transfer.catches === 4,
      "stow the phone and catch both rims before turning out of each bay");
    assert(transfer.minShinMm > 120 && transfer.maxWristMm < 95 && transfer.maxReturnMm < 130,
      "reach around the knees without snapping either wrist on departure or return");
    const { phones } = report, { phoneGrip: phone, claps, dining } = g;
    for (const check of [phones.idle, phones.cheering]) {
      assert(check.holders > 100 && !check.missing && check.maxStepMm < 3500 * check.dt,
        "keep the same handset from rest through a timing check or a cheer");
    }
    for (const [key, row] of Object.entries(g.limbSpace)) {
      if (key.startsWith("stand-")) assert(!row.inside, "clear the knees and shins during " + key);
    }
    const banner = g.banners;
    assert(banner.measured > 20000 && banner.pin < .001 && banner.reach < .565,
      "keep the four grips on the banner and its hem inside the carriers' row");
    assert(banner.low < 1.4 && banner.peak > 1.80 && banner.jerk < .05,
      "raise the banner above head level without snapping");
    const hem = g.flags.clearance;
    assert(hem.neighbours > .22 && hem.face > .14 && hem.width > .80,
      "open raised flags without sweeping a neighbour or the holder's face");
    for (const {pressure, headRoom, wrist, straight} of [g.flags, g.umbrellas]) {
      assert(straight < .0001 && wrist <= .31 && headRoom > .14, "keep handles straight, out of faces, with a reachable wrist");
      assert(pressure.measured > 5000 && pressure.maxGapMm < 4 && pressure.maxPenetrationMm < 4,
        "keep a closed hand around the flag or umbrella shaft");
    }
    assert(phones.filming > phones.count * .04 && phones.filming < phones.count * .18, "a minority of spectators start recording");
    assert(phones.onset > 1 && phones.recovery > 3 && phones.far > 0 && phones.far < phones.filming / 3,
      "vary recording with attention, distance and event time");
    assert(!phones.blocked && !phones.escaping && phones.subjects > 100 && phones.lensError < .001 && phones.maxSizeError < .001,
      "keep lenses pointing at the scene and leave occupied hands free to work or escape");
    assert(phone.bodies === 6 && phone.signed.measured >= 24 && phone.signed.maxGapMm < 5 && phone.signed.maxPenetrationMm < 5,
      "measure the case against skin on every eligible adult body");
    assert(phone.reading.samples > 350 && !phone.reading.self && !phone.reading.neighbour &&
      phone.reading.maxGazeDegrees < 6 && phone.reading.maxTiltDegrees < 32 && phone.reading.maxGapMm < 5 && phone.reading.maxPenetrationMm < 5, "look down at the display with the screen facing the reader");
    const motion = phone.motion;
    assert(motion.people >= 4 && !motion.drops && motion.maxCaseStepMm < 3500 * motion.dt && motion.maxWristStepMm < 2800 * motion.dt,
      "keep the handset and arm together through a continuous lift and return");
    const clear = s => s.samples > 0 && !s.self && !s.neighbour;
    for (const [label, phase] of Object.entries(motion.phases)) {
      assert(clear(phase) && phase.measured === phase.samples && phase.maxGapMm < 5 && phase.maxPenetrationMm < 5, "follow the grip through " + label);
    }
    assert(clear(g.cheering) && claps.people > 20 && claps.opening > 15 && claps.distinct > 10, "separate applause beats across the row");
    assert(claps.contact === claps.people && claps.maxGapMm < 10 && claps.maxOverlapMm < 6,
      "bring the palms together without passing through each other");
    assert(dining.people > 75 && dining.drinks && dining.bites && dining.together < dining.people / 4 && !dining.late,
      "space meals apart and interrupt them for a serious incident");
    assert(dining.shortest > .084 && dining.shortest < .097 && dining.strawError < .0001,
      "take a bite from the exposed end and leave straws at full length");
    assert(dining.worstMouth.filter(x => x > 0).length === 6 && Math.max(...dining.worstMouth) < .012,
      "reach the lip line with the food or straw on all six adult meshes");
    assert(dining.worstHand < .006 && dining.grip.maxPenetrationMm < 5 && dining.maxReachError < .00001,
      "keep fingers around the grip and upper arms at their anatomical length");
    const pause = dining.interruption;
    assert(clear(dining.normal) && clear(pause.contacts) && pause.started >= 4 && !pause.stillEating,
      "keep arms clear between bites and during a mid-bite interruption");
    assert(dining.maxWristStepMm < 2700 * dining.dt && Math.max(dining.maxOrigin,dining.maxTip) < 2.7 * dining.dt &&
      Math.max(pause.maxOriginStepMm,pause.maxTipStepMm,pause.maxWristStepMm) < 2300 * pause.dt, "lower the food smoothly");
    const f = report.faces;
    assert(f.repeatable && !f.basis && !f.silent && f.talks >= 6 && f.jump < .40,
      "take turns talking and keep the head basis, empty seats and sipping lips still");
    assert(f.facing > .22 && f.facing < 1.4 && f.alone < .75, "turn toward the speaker only with a partner present");
    assert(f.up && f.down && f.inclination > .23 && f.up + f.down >= .87 * f.looks,
      "look up or down at a conversation partner even when leaning forward");
    assert(f.drinks >= 4 && f.rolls >= 4 && f.meals === f.rolls, "part the lips for a bite and chew twice as the food comes away");
    assert(f.startled > 2 && f.startled < 30 && f.sustained < .02, "briefly part some lips only after a nearby incident");
    const v = report.visibility;
    assert(v.moved > 500 && v.restored, "exercise shifted positions and return to the stationary path");
    assert(v.chairError < 0.002 && v.sideError < 0.002 && v.groundError < 0.002 && v.seatError < 0.272, "track the GPU shift within the walking strip");
    assert(v.outsideCell === 0, "keep every moving person inside the expanded cell");
    const { before, high, low, after } = v.shot;
    assert(before.front === 0 && high.front > 0 && low.front > 0 && after.front === 0, "follow people after their seats leave the shot");
    assert(high.fine <= 8 && low.fine <= 3 && Object.values(v.shot).every(s => s.draws === 1 && s.pool <= 1200), "respect fine and total crowd budgets");
  }
} finally {
  await browser.close();
}
