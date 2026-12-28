// Run inside tools/crowd-escape.mjs. Check the visibility centres directly
// against crowdDrive, including a second scare and a faster exclusion zone.
export async function checkStandView(probe, source) {
  const { createStandView } = await import("/js/crowd-mesh.js");
  const { Vector4 } = await import("/vendor/three.module.js");
  const pair = () => ({ value: [new Vector4(0, 0, 0, 0), new Vector4(0, 0, 0, 0)] });
  const u = { uCrowdZone: pair(), uCrowdZoneK: pair(), uCrowdClear: pair(), uCrowdEvac: pair() };
  const view = createStandView(u), n = 192, rec = 20, a = new Float32Array(n * rec);
  const shift = probe(source, "crowdDrive(iB.x, int(iB.z), iB.w); result=vec4(iA.xyz + gMove, gGone);", n);
  for (let i = 0; i < n; i++) {
    const o = i * rec, yaw = Math.floor(i / 24) * 0.81, s = Math.sin(yaw), c = Math.cos(yaw);
    const l = (i % 24 - 11.5) * 0.65, w = (i % 7 - 3.25) * 1.48;
    const flags = (4 + i % 4) | (i % 24 === 8 ? 8192 : 0); // one turning wheelchair per orientation
    a.set([w*s - l*c, (i % 5) * 0.49, w*c + l*s, yaw, (i * 0.618 + 0.723) % 1, 0, flags, 1], o);
    a[o+14] = 60;
    a[o+15] = (i % 2 ? 1150 : 2970) * 4096 + 2450; // slopes along and across the row
  }
  for (const [name, start] of [["iA", 0], ["iB", 4], ["iD", 12]]) {
    const values = new Float32Array(4 * n);
    for (let i = 0; i < n; i++) values.set(a.subarray(i*rec + start, i*rec + start + 4), i*4);
    shift.set(name, values);
  }
  let moved = 0, sideError = 0, seatError = 0, groundError = 0, chairError = 0, outsideCell = 0;
  const check = () => {
    for (const [name, { value }] of Object.entries(u)) value.forEach((v, k) => shift.uniform(name + "[" + k + "]", ...v.toArray()));
    const locate = view.begin(), gpu = shift.sample(31);
    for (let i = 0; i < n; i++) {
      const o = i * rec, j = i * 4, p = locate && locate(a, o);
      if (p) moved++;
      const dx = (p ? p.x : a[o]) - gpu[j], dy = (p ? p.y - 0.8 : a[o+1]) - gpu[j+1];
      const dz = (p ? p.z : a[o+2]) - gpu[j+2], error = Math.hypot(dx, dy, dz);
      sideError = Math.max(sideError, Math.abs(dz * Math.sin(a[o+3]) - dx * Math.cos(a[o+3])));
      if (a[o+6] & 2) groundError = Math.max(groundError, error);
      else if (a[o+6] & 8192) chairError = Math.max(chairError, error);
      else seatError = Math.max(seatError, error);
      const travel = Math.hypot(gpu[j] - a[o], gpu[j+1] - a[o+1], gpu[j+2] - a[o+2]);
      if (travel > view.margin(a[o], a[o+2], 0) + 0.271) outsideCell++;
    }
  };
  check();
  u.uCrowdZone.value[0].set(0, 0, 0, 24);
  for (const age of [0.2, 0.82, 1.23, 1.94, 3.4]) {
    u.uCrowdZoneK.value[0].set(1, age, 0, 0);
    check();
  }
  u.uCrowdZone.value[1].set(4, 1, 3, 19);
  u.uCrowdZoneK.value[1].set(0.91, 2.6, 0, 0);
  u.uCrowdZoneK.value[0].set(0.42, 6, 0.33, 0);
  check();
  for (const amount of [0.37, 0.73, 1]) {
    u.uCrowdClear.value[0].set(-1.1, 0.8, 6.8, amount);
    u.uCrowdEvac.value[1].set(5.7, -1.7, 5.2, amount * 0.8);
    check();
  }
  for (const { value } of Object.values(u)) for (const v of value) v.set(0, 0, 0, 0);
  check();
  const shot = await trackingShot();
  return { moved, sideError, seatError, groundError, chairError, outsideCell, restored: !view.begin(), shot };
}

// Same front row and lens as the close tracking shot. Read the records
// submitted for drawing, so the test also catches a missing connection
// between the animation bounds, cell gathering and the near renderer.
async function trackingShot() {
  const { createCrowdSystem } = await import("/js/crowd-mesh.js");
  const { nearStage, readPeople } = await import("/js/people-near.js");
  const { PerspectiveCamera } = await import("/vendor/three.module.js");
  const model = readPeople(await (await fetch("/people.bin")).arrayBuffer());
  const wind = { value: 40 }, crowd = createCrowdSystem({ windUniform: wind, applyWorldAtmosphere: null });
  crowd.seatStand({ base: [0,0,0], th: [1,0,0], sh: [0,0,1], out: 1, L: 36, tiers: 9, isMain: true }, { seed: 5 });
  const near = nearStage.current, cam = new PerspectiveCamera(27, 16/9, 0.1, 1000);
  near.use(model, {});
  const shader = { uniforms: {}, vertexShader: "", fragmentShader: "" };
  near.mesh.material.onBeforeCompile(shader);
  const rows = shader.uniforms.uPeople.value.image.data;
  cam.position.set(7.15, 2.34, -4.7); cam.lookAt(7.70, 1.56, 1.4); cam.updateMatrixWorld();
  function shot(level) {
    crowd.setDetail(level);
    crowd.group.update(cam);
    let front = 0;
    for (let i = 0; i < near.mesh._multiDrawCount; i++) {
      const o = (rows[16*i+12]-1) * 20, a = near.pool.array;
      if (a[o] >= 1 && a[o] <= 2.85 && a[o+2] < 0.8) front++;
    }
    return { front, fine: near.stats.fine, draws: near.stats.draws, pool: near.pool.count };
  }
  crowd.update();
  const before = shot("high");
  crowd.setReaction({ panicPos: [0,0.6,-0.9], panicRadius: 24, panicIntensity: 1.1 });
  for (let i = 0; i < 90; i++) { wind.value += 1/30; crowd.update(); }
  const high = shot("high"), low = shot("low");
  crowd.setReaction({ panicIntensity: 0 });
  wind.value += 1/30; crowd.update();
  return { before, high, low, after: shot("high") };
}
