import { describe, expect, it } from "vitest";
import { BoxGeometry, Vector3 } from "../public/vendor/three.module.js";
import { ANKLE, buildCockpitInterior, clearTub, FOOT, TUNNEL, wallAt } from "../public/js/cockpit-interior.js";

const footwellDrop = (z) => 0.155 * Math.min(1, Math.max(0, (z - 0.075) / 0.48));
const build = (level, team = { id: "valenza", primaryHex: 0xb0160a }) => buildCockpitInterior({ team, level, footwellDrop });
const named = (root, name) => root.getObjectByName("AR-01 / " + name);
const points = (mesh) => {
  const p = mesh.geometry.attributes.position, out = [];
  mesh.updateWorldMatrix(true, false);
  for (let i = 0; i < p.count; i++) out.push(new Vector3().fromBufferAttribute(p, i).applyMatrix4(mesh.matrixWorld));
  return out;
};

describe("cockpit interior", () => {
  it("stays inside its share of the cockpit's triangles at every picture level", () => {
    // Wheel, gloves and arms take 85,000 of the 260,000 on High, 40,000 of 120,000 on Medium, 18,000 of 55,000 on Low
    expect(build("high").triangles()).toBeLessThan(40000);
    expect(build("medium").triangles()).toBeLessThan(20000);
    expect(build("low").triangles()).toBeLessThan(9000);
  });

  it("keeps everything fixed to the tub inside the tub", () => {
    const it = build("high");
    for (const name of ["tub fittings", "tub metal", "tub padding", "floor crumbs"]) {
      for (const p of points(named(it.tub, name))) {
        const half = p.z > 0.648 ? TUNNEL.half(p.z) : wallAt(p.z, p.y); // the wall leans out to the sill in its top 70 mm
        expect(Math.abs(p.x), name).toBeLessThan(half + 0.004);
        expect(p.y, name).toBeGreaterThan(0.04);
      }
    }
  });

  it("lays the thighs no higher than the arms allow and runs the shins into the boots", () => {
    const it = build("high"), legs = points(named(it.legs, "driver legs cloth"));
    let top = 0, far = 0;
    for (const p of legs) {
      if (p.z > 0.16 && p.z < 0.43 && Math.abs(p.x) > 0.02) top = Math.max(top, p.y);
      far = Math.max(far, p.z);
    }
    expect(top).toBeLessThan(0.245); // driver-rig.js keeps the forearms above 0.237
    expect(far).toBeGreaterThan(ANKLE.z - 0.04);
    expect(far).toBeLessThan(ANKLE.z);
  });

  it("stands the heels on the heel rest and keeps the toes under the tunnel's roof at any pedal travel", () => {
    const it = build("high");
    for (const [throttle, brake] of [[0, 0], [1, 1], [0.5, 0.2]]) {
      it.update({ throttle, brake });
      for (const side of ["left", "right"]) {
        let low = 1, high = 0, front = 0;
        for (const p of points(named(it.legs, side + " boot"))) { low = Math.min(low, p.y); high = Math.max(high, p.y); front = Math.max(front, p.z); }
        expect(low).toBeGreaterThan(TUNNEL.floor(0.82) + 0.004);
        expect(low).toBeLessThan(TUNNEL.floor(0.82) + 0.030);
        expect(high).toBeLessThan(TUNNEL.roof(0.95) - 0.010);
        expect(front).toBeLessThan(1.02);
      }
    }
  });

  it("presses each pedal with the foot: the plate lies on the sole and goes with it", () => {
    const it = build("high");
    for (const amount of [0, 0.5, 1]) {
      it.update({ throttle: amount, brake: amount });
      for (const [kind, side] of [["throttle", "right"], ["brake", "left"]]) {
        const boot = named(it.legs, "driver boot " + side), pedal = named(it.tub, kind + " pedal");
        boot.updateWorldMatrix(true, false); pedal.updateWorldMatrix(true, false);
        // Ball of the foot on the sole, and the middle of the plate's face
        const ball = new Vector3(0, 0.140, 0.075).applyMatrix4(boot.matrixWorld), face = new Vector3(0, 0.140, -0.025).applyMatrix4(pedal.matrixWorld);
        // No gap between sole and plate; along the sole the foot may slide a little, as a real one does
        const lean = boot.rotation.x, gap = (face.y - ball.y) * -Math.sin(lean) + (face.z - ball.z) * Math.cos(lean);
        expect(Math.abs(gap), kind + " at " + amount).toBeLessThan(0.003);
        expect(Math.hypot(ball.y - face.y, ball.z - face.z), kind + " at " + amount).toBeLessThan(0.025);
      }
    }
    it.update({ throttle: 0, brake: 0 });
    const rest = named(it.tub, "throttle pedal").rotation.x;
    it.update({ throttle: 1, brake: 0 });
    expect(named(it.tub, "throttle pedal").rotation.x - rest).toBeCloseTo(FOOT.throttleTravel, 5);
  });

  it("gives teams their own padding and repaints the suit", () => {
    const a = build("low", { id: "valenza", primaryHex: 0xb0160a }), red = named(a.legs, "driver legs cloth").geometry.attributes.color.getX(40);
    a.setTeam({ id: "kronos", primaryHex: 0x1030c0 });
    const col = named(a.legs, "driver legs cloth").geometry.attributes.color;
    expect(col.getZ(40)).toBeGreaterThan(col.getX(40));
    expect(red).toBeGreaterThan(0.1);
    const foams = new Set(["valenza", "kronos", "solara", "marlin", "thornhill", "kurokawa", "nocturne", "hyperion"].map((id) => {
      const c = named(build("low", { id }).tub, "tub padding").geometry.attributes.color;
      return [c.getX(0), c.getY(0), c.getZ(0)].map((v) => v.toFixed(2)).join();
    }));
    expect(foams.size).toBeGreaterThan(2);
  });

  it("closes the trouser legs onto the boots' collars, which stand still with the ankle when a foot moves", () => {
    const it = build("high"), cloth = points(named(it.legs, "driver legs cloth"));
    // The hem: past the end of each leg the cloth turns in and its last ring lies on the collar, 35 mm from the leg's middle line
    const hem = cloth.filter((p) => p.z > 0.749 && Math.hypot(Math.abs(p.x) - ANKLE.x, p.y - ANKLE.y) < 0.0365);
    expect(hem.length).toBeGreaterThan(60);
    for (const p of hem) expect(Math.hypot(Math.abs(p.x) - ANKLE.x, p.y - ANKLE.y)).toBeGreaterThan(0.035);
    // Collar and ankle are the leg's, not the boot's: no lean of the foot can open a gap between them
    const still = named(it.legs, "suit piping"), round = (list) => list.filter((p) => Math.abs(Math.hypot(Math.abs(p.x) - ANKLE.x, p.y - ANKLE.y, p.z - ANKLE.z) - 0.0365) < 0.0005);
    const before = round(points(still));
    expect(before.length).toBeGreaterThan(200);
    it.update({ throttle: 1, brake: 1 });
    expect(round(points(still)).length).toBe(before.length);
    for (const side of ["left", "right"]) expect(named(it.legs, "driver boot " + side).getObjectByName("AR-01 / suit piping")).toBeUndefined();
    // and the ankle ball is as wide as the boot there, so the boot turns about it without a step
    for (const side of ["left", "right"]) {
      const boot = named(it.legs, side + " boot"), at = boot.geometry.attributes.position;
      let widest = 0;
      for (let i = 0; i < at.count; i++) if (Math.abs(at.getY(i)) < 0.012) widest = Math.max(widest, Math.abs(at.getX(i)));
      expect(widest).toBeGreaterThan(0.033);
      expect(widest).toBeLessThan(0.040);
    }
  });

  it("runs the loom over the service plates and keeps the drink tube and its clips off the loom's line", () => {
    const it = build("high");
    // car.js puts a plate on each wall from 0.32 to 0.48 along it, between 0.313 and 0.364 high
    let onPlate = 0;
    for (const p of points(named(it.tub, "tub fittings"))) if (p.z > 0.325 && p.z < 0.475 && p.y > 0.313 && p.y < 0.364 && Math.abs(p.x) > 0.20) onPlate++;
    expect(onPlate).toBe(0);
  });

  it("lays one sheet of cloth over legs and lap", () => {
    const uv = named(build("high").legs, "driver legs cloth").geometry.attributes.uv;
    let legs = 0, lap = 0;
    for (let i = 0; i < uv.count; i++) {
      expect(uv.getX(i)).toBeGreaterThanOrEqual(0);
      expect(uv.getX(i)).toBeLessThanOrEqual(1);
      if (uv.getY(i) <= 0.74 + 1e-6) legs++; else { lap++; expect(uv.getY(i)).toBeGreaterThanOrEqual(0.77 - 1e-6); expect(uv.getY(i)).toBeLessThanOrEqual(0.99 + 1e-6); }
    }
    expect(legs).toBeGreaterThan(5000);
    expect(lap).toBeGreaterThan(500);
  });

  it("hangs two loose belt ends from the shoulder adjusters, in the harness's own webbing, flat on the belts", () => {
    const webbing = {}, it = buildCockpitInterior({ team: { id: "kronos", secondaryHex: 0x19b5a8 }, level: "high", footwellDrop, beltMaterial: webbing });
    it.update({ speed: 80, latG: 3, lonG: -4, timeSec: 12.3 });
    for (const [i, s] of [[0, 1], [1, -1]]) {
      const end = named(it.tub, "belt end webbing " + i);
      expect(end.material).toBe(webbing);
      // The belt runs from (0.082, 0.296, 0.005) to (0.024, 0.258, 0.086): every point of the end lies within its width, on it or up to 14 mm above
      const a = new Vector3(s * 0.082, 0.296, 0.005), d = new Vector3(s * 0.024, 0.258, 0.086).sub(a).normalize(), up = new Vector3(1, 0, 0).cross(d).normalize().multiplyScalar(-1);
      for (const p of points(end)) {
        const r = p.clone().sub(a), along = r.dot(d), lift = r.dot(up), side = r.clone().addScaledVector(d, -along).addScaledVector(up, -lift).length();
        expect(along).toBeGreaterThan(-0.016); // the adjuster's bar lies a little up the belt
        expect(along).toBeLessThan(0.075);
        expect(lift).toBeGreaterThan(0.004); // the belt is 4.8 mm thick about its middle line
        expect(lift).toBeLessThan(0.022);
        expect(side).toBeLessThan(0.034); // half the belt and a swing of a centimetre
      }
    }
    expect(named(it.tub, "belt end webbing 2")).toBeUndefined();
  });

  it("answers the dark around the car with a faint glow of its own, and none by day", () => {
    const it = build("low"), shader = { uniforms: {}, fragmentShader: "#include <lights_fragment_end>\n#include <emissivemap_fragment>" };
    named(it.tub, "tub skin").material.onBeforeCompile(shader);
    expect(shader.fragmentShader).toContain("uTubDark");
    it.update({ glow: -0.25 });
    expect(shader.uniforms.uTubDark.value).toBe(0);
    it.update({ glow: 1.4 });
    expect(shader.uniforms.uTubDark.value).toBe(1);
    expect(named(it.tub, "tub skin").material.emissiveIntensity).toBe(0); // that one is the car's
  });

  it("makes a ghost car's legs from its one material and nothing else", () => {
    const ghost = {}, it = buildCockpitInterior({ team: null, level: "low", footwellDrop, ghost });
    expect(it.tub.children.length).toBe(0);
    it.legs.traverse((o) => { if (o.isMesh) expect(o.material).toBe(ghost); });
  });

  it("cuts out of a body shell what reaches into the tub and leaves the skin outside alone", () => {
    const inside = new BoxGeometry(0.2, 0.05, 0.2).translate(0, 0.2, 0.8), outside = new BoxGeometry(0.2, 0.05, 0.2).translate(0, 0.6, 0.8);
    expect(clearTub(inside, footwellDrop).index.count).toBe(0);
    expect(clearTub(outside, footwellDrop).index.count).toBe(36);
    // A big triangle whose middle lies outside but which crosses the tunnel goes too
    const wide = new BoxGeometry(1.2, 0.001, 0.02).translate(0, 0.2, 0.8);
    expect(clearTub(wide, footwellDrop).index.count).toBeLessThan(36);
    // In the nose the shell runs along the tunnel: a piece that lies 1 mm inside its skin would stand there as a shard
    const shard = new BoxGeometry(0.0004, 0.08, 0.06).translate(TUNNEL.half(0.94) - 0.001, 0.15, 0.94);
    expect(clearTub(shard, footwellDrop).index.count).toBe(0);
  });
});
