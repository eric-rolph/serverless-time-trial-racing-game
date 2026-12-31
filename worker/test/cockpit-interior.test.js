import { describe, expect, it } from "vitest";
import { BoxGeometry, Group, Mesh, MeshStandardMaterial, Triangle, Vector3 } from "../public/vendor/three.module.js";
import { ADJUSTER, adjusterFrame, ANKLE, buildCockpitInterior, clearTub, FOOT, seatSide, TUNNEL, wallAt } from "../public/js/cockpit-interior.js";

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
    // Wheel, gloves and arms take 85,000 of the 260,000 on High, 40,000 of 120,000 on Medium, 18,000 of 55,000 on Low.
    // Since repair round 2 the seat's shell, the lap belts and the belts' adjusters are built here and no longer in car.js
    // (there about 1,900 triangles, here 5,400 on High): the limits rose by that from 40,000, 20,000 and 9,000.
    expect(build("high").triangles()).toBeLessThan(45500);
    expect(build("medium").triangles()).toBeLessThan(23000);
    expect(build("low").triangles()).toBeLessThan(10500);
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

  it("threads each shoulder belt's end through its adjuster and lays it on the belt: no webbing crosses the metal", () => {
    const webbing = {}, it = buildCockpitInterior({ team: { id: "kronos", secondaryHex: 0x19b5a8 }, level: "high", footwellDrop, beltMaterial: webbing });
    const A = ADJUSTER, inMetal = (p) => {
      if (Math.abs(Math.abs(p.x) - A.cheekX) < A.cheek[0] && Math.abs(p.y) < A.cheek[1] && Math.abs(p.z - A.cheekZ) < A.cheek[2]) return true;
      return A.bars.some(([y, z, r]) => Math.abs(p.x) < A.cheekX && Math.hypot(p.y - y, p.z - z) < r);
    };
    // Corners of every triangle and places inside it
    const samples = (mesh) => {
      const at = points(mesh), index = mesh.geometry.index.array, out = [];
      for (let t = 0; t < index.length; t += 3) {
        const [a, b, c] = [at[index[t]], at[index[t + 1]], at[index[t + 2]]];
        for (const [u, v] of [[1, 0], [0, 1], [0, 0], [0.5, 0.5], [0.5, 0], [0, 0.5], [1 / 3, 1 / 3]]) out.push(a.clone().multiplyScalar(u).addScaledVector(b, v).addScaledVector(c, 1 - u - v));
      }
      return out;
    };
    const threads = named(it.seat, "belt threads");
    expect(threads.material).toBe(webbing);
    for (const state of [{}, { speed: 80, latG: 4.5, lonG: -5, timeSec: 12.3 }, { speed: 90, latG: -4.5, lonG: 2, timeSec: 3.1 }]) {
      it.update(state);
      for (const [i, s] of [[0, 1], [1, -1]]) {
        const end = named(it.seat, "belt end webbing " + i), toAdjuster = adjusterFrame(s).invert();
        expect(end.material).toBe(webbing);
        const tail = samples(end).map((p) => p.applyMatrix4(toAdjuster));
        for (const p of tail) {
          expect(inMetal(p)).toBe(false);
          if (p.y > -A.cheek[1]) expect(Math.abs(p.x)).toBeLessThan(A.cheekX - A.cheek[0]); // between the cheeks, as long as they reach
          expect(p.z).toBeGreaterThan(0.0003);                       // on the belt (its face is z = 0), never in it
          expect(p.z).toBeLessThan(0.016);
          expect(p.y).toBeLessThan(A.bars[2][0] + 0.004);            // it starts under the lower bar; a swing turns its corner a little past
          expect(p.y).toBeGreaterThan(A.bars[2][0] - A.tail - 0.003);
        }
        // Under the lower bar the end passes below the metal
        for (const p of tail) if (Math.abs(p.y - A.bars[2][0]) < A.bars[2][2]) expect(p.z).toBeLessThan(A.bars[2][1] - A.bars[2][2]);
        const loop = samples(threads).filter((p) => p.x * s > 0).map((p) => p.applyMatrix4(toAdjuster));
        expect(loop.length).toBeGreaterThan(100);
        for (const p of loop) expect(inMetal(p)).toBe(false);
        // The loop goes over the middle bar
        expect(Math.max(...loop.filter((p) => Math.abs(p.y) < 0.001).map((p) => p.z))).toBeGreaterThan(A.bars[1][1] + A.bars[1][2]);
      }
    }
    expect(named(it.seat, "belt end webbing 2")).toBeUndefined();
  });

  it("leads the lap belts over the hips and out through a slot in each side of the seat's shell", () => {
    const it = build("high"), shell = points(named(it.seat, "carbon bucket seat")), side = [0, 0, 0];
    for (const [name, s] of [["left lap strap", 1], ["right lap strap", -1]]) {
      const belt = points(named(it.seat, name));
      let low = 1, through = 0;
      for (const p of belt) {
        low = Math.min(low, p.y);
        // Inside the shell up to its face, and past the face only at the slot
        const out = p.x * s - seatSide(p.z, p.y, side)[0];
        if (out > 0.0005) { through++; expect(Math.abs(p.y - 0.224)).toBeLessThan(0.03); expect(Math.abs(p.z - 0.047)).toBeLessThan(0.04); }
      }
      expect(through).toBeGreaterThan(8);
      expect(low).toBeLessThan(0.215);
      // The slot's bonded edge stands on the shell around that place
      expect(shell.filter((p) => p.x * s > 0.19 && Math.abs(p.y - 0.224) < 0.012 && Math.abs(p.z - 0.047) < 0.034).length).toBeGreaterThan(30);
    }
  });

  it("moulds the seat to the driver: no wider than the suit and a finger beside the thighs, and it ends in the tub's wall", () => {
    const it = build("high"), side = [0, 0, 0];
    // Suit: 0.206 at the hips, 0.156 at the outside of a thigh
    expect(seatSide(0.0, 0.26, side)[0]).toBeLessThan(0.226);
    expect(seatSide(0.0, 0.26, side)[0]).toBeGreaterThan(0.210);
    expect(seatSide(0.18, 0.20, side)[0]).toBeLessThan(0.185);
    expect(seatSide(0.18, 0.20, side)[0]).toBeGreaterThan(0.160);
    for (const p of points(named(it.seat, "carbon bucket seat"))) expect(Math.abs(p.x)).toBeLessThan(wallAt(p.z, p.y) + 0.0025);
  });

  it("sews the leg stripe onto the cloth: it lies on the leg's own flats", () => {
    for (const level of ["high", "low"]) {
      const it = build(level), leg = named(it.legs, "driver legs cloth"), at = points(leg), index = leg.geometry.index.array, tri = new Triangle(), near = new Vector3();
      const stripe = points(named(it.legs, "suit piping")).filter((p) => p.x > 0.1 && p.z < 0.70); // not the collars at the ankles, which lie in the same mesh
      expect(stripe.length).toBeGreaterThan(40);
      for (let k = 0; k < stripe.length; k += 9) {
        let best = 1;
        for (let t = 0; t < index.length; t += 3) {
          const a = at[index[t]];
          if (a.x < 0 || Math.abs(a.z - stripe[k].z) > 0.05) continue;
          tri.set(a, at[index[t + 1]], at[index[t + 2]]).closestPointToPoint(stripe[k], near);
          best = Math.min(best, near.distanceTo(stripe[k]));
        }
        expect(best, level).toBeLessThan(0.0009);
        expect(best, level).toBeGreaterThan(0.0001);
      }
    }
  });

  it("turns the column's joint with the steering wheel", () => {
    const it = build("low");
    it.update({ steer: -0.62 });
    expect(named(it.tub, "column joint").rotation.z).toBe(-0.62);
    expect(named(it.tub, "lower column joint").geometry.index.count).toBeGreaterThan(100);
  });

  it("lets the car's belts and cushions answer the dark exactly as suit and tub do", () => {
    const it = build("low"), root = new Group(), cushion = new MeshStandardMaterial(), own = [];
    cushion.onBeforeCompile = (shader) => { own.push(shader); };
    const keyBefore = cushion.customProgramCacheKey();
    // The seat's own parts hang under the same group in the car: they answer already and must not be asked twice
    root.add(new Mesh(new BoxGeometry(1, 1, 1), cushion), it.seat);
    const shell = named(it.seat, "carbon bucket seat").material, shellKey = shell.customProgramCacheKey();
    it.answerDark(root); it.answerDark(root);
    expect(shell.customProgramCacheKey()).toBe(shellKey);
    const car = { uniforms: {}, fragmentShader: "#include <emissivemap_fragment>" }, suit = { uniforms: {}, fragmentShader: "#include <lights_fragment_end>\n#include <emissivemap_fragment>" };
    cushion.onBeforeCompile(car);
    named(it.legs, "driver legs cloth").material.onBeforeCompile(suit);
    expect(own).toEqual([car]); // what the material did to its shader before, it still does
    expect(cushion.customProgramCacheKey()).not.toBe(keyBefore);
    // The same share of the same light, in the surface's own colour
    const share = /vec3\(0\.50, 0\.58, 0\.72\) \* \(uTubDark \* [\d.]+\) \* \(diffuseColor\.rgb \* [\d.]+ \+ vec3\([\d.]+\)\)/;
    expect(car.fragmentShader.match(share)?.[0]).toBeTruthy();
    expect(car.fragmentShader.match(share)[0]).toBe(suit.fragmentShader.match(share)[0]);
    expect(car.fragmentShader.split("uTubDark").length).toBe(3); // declared once, used once
    it.update({ glow: 1.4 });
    expect(car.uniforms.uTubDark.value).toBe(1);
    expect(suit.uniforms.uTubDark).toBe(car.uniforms.uTubDark);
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

  it("makes a ghost car's legs and seat shell from its one material and nothing else", () => {
    const ghost = {}, it = buildCockpitInterior({ team: null, level: "low", footwellDrop, ghost });
    expect(it.tub.children.length).toBe(0);
    for (const root of [it.legs, it.seat]) root.traverse((o) => { if (o.isMesh) expect(o.material).toBe(ghost); });
    expect(it.seat.children.length).toBe(1);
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

  it("gives the pads a cover of their own, laid once round and once along each, and calms the weave of the tub's carbon", () => {
    const it = build("high"), pads = named(it.tub, "tub padding"), skin = named(it.tub, "tub skin");
    expect(pads.material).not.toBe(named(it.legs, "suit piping").material);
    const uv = pads.geometry.attributes.uv;
    for (let i = 0; i < uv.count; i++) { expect(uv.getX(i)).toBeGreaterThanOrEqual(-1e-6); expect(uv.getX(i)).toBeLessThanOrEqual(1 + 1e-6); expect(uv.getY(i)).toBeLessThanOrEqual(1 + 1e-6); }
    // Carbon: two thirds of the picture's contrast are taken out, in a program of its own; the pads keep their picture as it is
    const text = (material) => { const shader = { uniforms: {}, fragmentShader: "#include <map_fragment>\n#include <lights_fragment_end>\n#include <emissivemap_fragment>" }; material.onBeforeCompile(shader); return shader.fragmentShader; };
    expect(text(skin.material)).toContain("mix(texture2D(map, vMapUv), texture2D(map, vMapUv, 3.0), 0.68)");
    expect(text(pads.material)).toContain("#include <map_fragment>");
    expect(skin.material.customProgramCacheKey()).not.toBe(pads.material.customProgramCacheKey());
  });

  it("hands every material of its own to the world's air, so that the lamps of a night circuit reach legs and tub as they reach the sleeves", () => {
    const seen = [], it = buildCockpitInterior({ team: { id: "valenza", primaryHex: 0xb0160a }, level: "low", footwellDrop, air: (shader) => { seen.push(shader); } });
    const shader = () => ({ uniforms: {}, vertexShader: "#include <begin_vertex>", fragmentShader: "#include <map_fragment>\n#include <lights_fragment_end>\n#include <emissivemap_fragment>\n#include <normal_fragment_maps>\n#include <roughnessmap_fragment>" });
    const materials = new Set();
    for (const root of [it.tub, it.legs]) root.traverse((o) => { if (o.isMesh && o.material.userData.apexTubDark) materials.add(o.material); });
    expect(materials.size).toBeGreaterThanOrEqual(5);
    for (const material of materials) { const s = shader(); material.onBeforeCompile(s, null); expect(seen).toContain(s); }
    // Without it (other tests, a translucent car) nothing is asked for and the programs are others
    const plain = build("low");
    expect(named(plain.tub, "tub skin").material.customProgramCacheKey()).not.toBe(named(it.tub, "tub skin").material.customProgramCacheKey());
  });
});
