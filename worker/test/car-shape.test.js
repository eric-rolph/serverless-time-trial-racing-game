import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { BufferGeometry, Float32BufferAttribute, Mesh, Raycaster, Vector3 } from "../public/vendor/three.module.js";
import { GLTFLoader } from "../public/vendor/GLTFLoader.js";
import { HOUSE_PARTS, SHAPES, gillSlots, podPaintLine, teamBend, teamZones } from "../public/js/car-shape.js";
import { buildCar, evenVertexNormals } from "../public/js/car.js";
import { HUB_F, HUB_R, HUB_X } from "../public/js/car-size.js";
import { Crumple } from "../public/js/crumple.js";
import { LIVERY_ZONES, PLATE_LIFT, TEAM_LIVERIES } from "../public/js/liveries.js";

// Every team has its own body, bent from the shared one. Metres in the axes of the car.

const teams = TEAM_LIVERIES.map((t) => t.id), o = [0, 0, 0];
const span = (from, to, step) => Array.from({ length: Math.round((to - from) / step) + 1 }, (_, i) => from + i * step);
/** All corners of the bodywork in car space, mesh by mesh. */
const corners = (car) => car.userData.bodyMeshes.map((m) => Float32Array.from(m.geometry.attributes.position.array));
const apart = (a, b) => a.reduce((most, p, k) => p.reduce((d, v, i) => Math.max(d, Math.abs(v - b[k][i])), most), 0);

describe("the bend of each team", () => {
  it("exists for every team and for nobody else", () => {
    expect(Object.keys(SHAPES).sort()).toEqual([...teams].sort());
    expect(teamBend("nobody")).toBeNull();
  });

  it.each(teams)("%s leaves the driver, the halo, the wheels and the moving rear flap alone", (id) => {
    const f = teamBend(id), still = (x, y, z) => { f(x, y, z, o); return Math.hypot(o[0] - x, o[1] - y, o[2] - z); };
    let most = 0;
    for (const s of [-1, 1]) {
      for (const x of span(0, 0.26, 0.05)) for (const y of span(0.2, 0.95, 0.05)) for (const z of span(-0.24, 1.0, 0.05)) most = Math.max(most, still(s * x, y, z));
      for (const x of span(HUB_X - 0.16, HUB_X + 0.16, 0.04)) for (const y of span(-0.3, 0.36, 0.06)) for (const z of [HUB_F, HUB_R]) for (const d of [-0.33, -0.15, 0, 0.15, 0.33]) most = Math.max(most, still(s * x, y, z + d));
      for (const x of span(0, 0.546, 0.03)) for (const y of span(0.589, 0.7, 0.02)) for (const z of span(-1.88, -1.72, 0.04)) most = Math.max(most, still(s * x, y, z));
    }
    expect(most).toBeLessThan(0.001);
  });

  it.each(teams)("%s is the same on both sides and has no step in it", (id) => {
    const f = teamBend(id), l = [0, 0, 0], e = 0.002;
    let uneven = 0, step = 0, where = "";
    for (const z of span(-2.05, 2.46, 0.07)) for (const x of span(0.003, 0.9, 0.031)) for (const y of span(-0.139, 0.87, 0.033)) {
      f(x, y, z, o); const [a, b, c] = o;
      f(-x, y, z, l); uneven = Math.max(uneven, Math.abs(a + l[0]), Math.abs(b - l[1]), Math.abs(c - l[2]));
      for (const [i, j, k] of [[e, 0, 0], [0, e, 0], [0, 0, e]]) { f(x + i, y + j, z + k, l); const d = Math.hypot(l[0] - a - i, l[1] - b - j, l[2] - c - k); if (d > step) { step = d; where = `${x.toFixed(3)} ${y.toFixed(3)} ${z.toFixed(3)}`; } }
    }
    expect(uneven).toBeLessThan(1e-9);
    expect(step, where).toBeLessThan(0.007); // over 2 mm
  });

  it.each(teams)("%s keeps the tailpipe round between the pylons", (id) => {
    const f = teamBend(id);
    for (const z of span(HUB_R - 0.39, HUB_R - 0.11, 0.04)) for (const turn of span(0, 6.2, 0.2)) for (const r of [0.052, 0.058]) {
      const x = r * Math.cos(turn), y = 0.272 + r * Math.sin(turn);
      f(x, y, z, o);
      expect(Math.hypot(o[0] - x, o[1] - y, o[2] - z)).toBeLessThan(1e-9);
    }
  });

  it.each(teams)("%s leaves the vanes behind the front wheels where they stand, only lower", (id) => {
    // The three slats of tools/blender/ar01_hero.py (Floor_Board): a pod that moves beside them may not drag them along.
    const f = teamBend(id);
    for (const [d, top, x0] of [[0.0, 0.232, 0.862], [0.205, 0.172, 0.852], [0.400, 0.090, 0.840]]) for (const q of span(0, 0.25, 0.05)) for (const y of span(-0.114, top, 0.02)) {
      const x = x0 - 0.20 * q - 0.55 * q * q + 0.025 * (Math.hypot(y, 0.03) + y), z = 0.80 - d - q;
      f(x, y, z, o);
      expect(Math.abs(o[0] - x) + Math.abs(o[2] - z), `${x.toFixed(3)} ${y.toFixed(3)} ${z.toFixed(3)}`).toBeLessThan(0.0015);
      expect(o[1]).toBeLessThanOrEqual(y + 1e-9);
    }
  });

  it("keeps the spine on or above the lowest line the rules allow", () => {
    for (const id of teams) for (const v of SHAPES[id].fin) expect(v).toBeGreaterThanOrEqual(0);
  });

  it("keeps each long name on the flank of its pod", () => {
    for (const id of teams) {
      const T = teamZones(id, LIVERY_ZONES).side.title;
      expect(T.cap).toBeGreaterThan(0.06);
      expect(T.cap).toBeLessThanOrEqual(LIVERY_ZONES.side.title.cap);
      expect(Math.abs(T.y - LIVERY_ZONES.side.title.y)).toBeLessThan(0.10); // Norvane's flank lies 9 cm higher than the shared one
    }
    expect(teamZones("nobody", LIVERY_ZONES)).toBe(LIVERY_ZONES);
  });

  it("keeps the driver's name on the cockpit side above the roof of the pod", () => {
    for (const id of teams) {
      const D = teamZones(id, LIVERY_ZONES).side.driver, f = teamBend(id);
      expect(D.y - LIVERY_ZONES.side.driver.y).toBeLessThan(0.0125); // the cockpit's rim is 2 cm above the letters
      for (const z of span(D.z - D.len / 2, D.z + D.len / 2, 0.02)) for (const x of span(0.36, 0.50, 0.02)) {
        f(x, 0.35, z, o); // the shared roof is at most 352 mm high here
        expect(D.y + D.tilt * (z - D.z) - D.cap / 2 - o[1], `${id} ${z.toFixed(2)}`).toBeGreaterThan(0.008);
      }
    }
  });

  it("lets the trailing edge of each front flap rise and fall once, not in a saw-tooth", () => {
    for (const id of teams) {
      const te = [0, ...SHAPES[id].wingTe], way = [];
      for (let i = 1; i < te.length; i++) if (te[i] !== te[i - 1]) way.push(Math.sign(te[i] - te[i - 1]));
      expect(way.filter((s, i) => i && s !== way[i - 1]).length, id).toBeLessThanOrEqual(2); // one crest and at most one hollow
    }
  });

  it("puts the six cooling slots in the roof of every house's pod, one behind the other", () => {
    for (const id of [...teams, "nobody"]) {
      const slots = gillSlots(id);
      expect(slots.length).toBe(6);
      slots.forEach(([x, z, half], g) => {
        expect(half, id).toBeGreaterThan(0.04);
        expect(x - half, id).toBeGreaterThan(0.26); // clear of the engine cover
        if (g) expect(slots[g - 1][1] - z, id).toBeGreaterThan(0.048); // each slot is 44 mm long
        expect(x + half, id).toBeLessThan(0.70);
      });
    }
  });

  it("ends the paint of a deeply undercut pod in one line, below the long name", () => {
    expect(teams.filter((id) => podPaintLine(id))).toEqual(teams.filter((id) => Math.max(...SHAPES[id].podLow) >= 0.08));
    expect(podPaintLine("nobody")).toBeNull();
    for (const id of teams) {
      const line = podPaintLine(id), T = teamZones(id, LIVERY_ZONES).side.title;
      if (!line) continue;
      for (let i = 1; i < line.length; i++) {
        expect(line[i][0]).toBeLessThan(line[i - 1][0]);
        expect(Math.abs(line[i][1] - line[i - 1][1]), id).toBeLessThan(0.006); // 1 cm apart: no step in it
      }
      for (const [z, y] of line) if (Math.abs(z - T.z) <= T.len / 2) expect(T.y + T.tilt * (z - T.z) - T.cap / 2 - y, `${id} ${z.toFixed(2)}`).toBeGreaterThan(T.cap / 10);
    }
  });
});

describe("the cars of the teams", () => {
  let body;
  beforeAll(async () => {
    const b = fs.readFileSync(fileURLToPath(new URL("../public/models/ar01_body.glb", import.meta.url)));
    body = { ar01Body: await new Promise((done, fail) => new GLTFLoader().parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), "", done, fail)) };
  }, 60_000);
  afterEach(() => vi.unstubAllGlobals());

  it("raises a low louvre over each cooling slot of the near body, and none on the far one", () => {
    const scene = body.ar01Body.scene, ray = new Raycaster();
    scene.updateMatrixWorld(true);
    const top = (node, x, z) => {
      ray.set(new Vector3(x, 1.2, z), new Vector3(0, -1, 0));
      return ray.intersectObject(node)[0].point.y;
    };
    for (const [level, low, high] of [["near", 0.003, 0.008], ["far", -0.001, 0.001]]) {
      const node = scene.getObjectByName(level + "_scarlet");
      for (const s of [-1, 1]) for (const [x, z] of gillSlots("nobody")) {
        const crest = top(node, s * x, z - 0.035), skin = (top(node, s * x, z + 0.008) * 17 + top(node, s * x, z - 0.052) * 43) / 60;
        expect(crest - skin, `${level} ${s} ${z.toFixed(3)}`).toBeGreaterThan(low);
        expect(crest - skin, `${level} ${s} ${z.toFixed(3)}`).toBeLessThan(high); // twice as high they stood as torn blades
      }
    }
  });

  it("keeps the partner mark on both faces of each front endplate", () => {
    const scene = body.ar01Body.scene, ray = new Raycaster(), point = new Vector3();
    scene.updateMatrixWorld(true);
    for (const level of ["near", "far"]) for (const id of teams) {
      // Apply the team bend to the actual painted wall, flaps and carbon
      // dive planes. A hit on an overlapping blade is not usable paint.
      const bend = teamBend(id), parts = ["scarlet", "carbon"].map((material) => {
        const node = scene.getObjectByName(level + "_" + material);
        const src = node.geometry.attributes.position, positions = [];
        for (let i = 0; i < src.count; i++) {
          point.fromBufferAttribute(src, i).applyMatrix4(node.matrixWorld);
          bend(point.x, point.y, point.z, o);
          positions.push(...o);
        }
        const indices = [], ix = node.geometry.index.array;
        for (let i = 0; i < ix.length; i += 3) {
          const a = ix[i], b = ix[i + 1], c = ix[i + 2];
          if (Math.max(positions[3*a + 2], positions[3*b + 2], positions[3*c + 2]) > HUB_F + 0.5) indices.push(a, b, c);
        }
        const g = new BufferGeometry().setIndex(indices);
        return new Mesh(g.setAttribute("position", new Float32BufferAttribute(positions, 3)));
      });
      const plate = teamZones(id, LIVERY_ZONES).side.frontPlate;
      // The symbol is 1.35 times the cap height. Include 4 mm all round
      // and the side strip's pixel aspect ratio, as in paintSide().
      const angle = Math.atan(plate.tilt * 4.70 / (4 * 1.14)), c = Math.cos(angle), s = Math.sin(angle);
      for (const side of [-1, 1]) for (const face of [-1, 1]) {
        const x = side * (face > 0 ? 1 : 0.56), sign = side * face;
        ray.ray.direction.set(-sign, 0, 0);
        for (let i = -10; i <= 10; i++) for (const edge of [-1, 0, 1]) {
          const u = i / 10 * (plate.len / 2 + .004), v = edge * (plate.cap * 1.35 / 2 + .004);
          ray.ray.origin.set(x, plate.y - PLATE_LIFT + s * u + c * v, plate.z + c * u - s * v);
          const hit = ray.intersectObjects(parts, false)[0];
          const facing = hit?.object === parts[0] ? sign * hit.face.normal.x : 0;
          expect(facing, [id, level, side, face, i, edge].join("/")).toBeGreaterThan(0.68);
        }
      }
    }
  }, 60_000);

  it("ends the lower planes of the front wing inside its endplates", () => {
    const scene = body.ar01Body.scene, ray = new Raycaster();
    scene.updateMatrixWorld(true);
    for (const lod of ["near", "far"]) for (const side of [-1, 1]) {
      const wall = scene.getObjectByName(lod + "_scarlet"), planes = scene.getObjectByName(lod + "_carbon");
      ray.ray.direction.set(-side, 0, 0);
      // From outside, just above the foot: where the tips of the two carbon planes meet the wall from within.
      for (const [y, z] of [[-0.087, HUB_F + 1.000], [-0.086, HUB_F + 0.985], [-0.072, HUB_F + 0.870], [-0.070, HUB_F + 0.830]]) {
        ray.ray.origin.set(side, y, z);
        const paint = ray.intersectObject(wall, false)[0], carbon = ray.intersectObject(planes, false)[0];
        expect(paint?.distance, [lod, side, y, z].join("/")).toBeLessThan(carbon?.distance ?? Infinity);
      }
    }
  });

  it("begins the edge wing of the floor behind the last board", () => {
    const scene = body.ar01Body.scene, p = new Vector3();
    scene.updateMatrixWorld(true);
    for (const lod of ["near", "far"]) {
      const node = scene.getObjectByName(lod + "_carbon"), src = node.geometry.attributes.position;
      let beside = 0, behind = 0;
      for (let i = 0; i < src.count; i++) {
        p.fromBufferAttribute(src, i).applyMatrix4(node.matrixWorld);
        // The height of the wing's blade, outside of the floor. No row of a board lies at this height.
        if (Math.abs(p.x) < 0.765 || Math.abs(p.x) > 0.83 || p.y < -0.108 || p.y > -0.087) continue;
        if (p.z > 0.14 && p.z < 0.62) beside++;
        else if (p.z < 0.11 && p.z > -0.50) behind++;
      }
      expect(beside, lod).toBe(0);
      expect(behind, lod).toBeGreaterThan(20);
    }
  });

  it("lets the spine of the engine cover fall in one line from the intake to the tail", () => {
    const scene = body.ar01Body.scene, p = new Vector3();
    scene.updateMatrixWorld(true);
    for (const lod of ["near", "far"]) {
      const node = scene.getObjectByName(lod + "_scarlet"), src = node.geometry.attributes.position;
      // The crest as in COVER of ar01_hero.py and BASE.fin of car-shape.js. It used to stay at 0.65 until the rear axle and end in an upright edge.
      const want = [[-0.55, 0.785], [-0.70, 0.725], [-0.85, 0.650], [-1.00, 0.566], [-1.15, 0.482]], crest = want.map(() => 0);
      for (let i = 0; i < src.count; i++) {
        p.fromBufferAttribute(src, i).applyMatrix4(node.matrixWorld);
        if (Math.abs(p.x) > 0.03) continue;
        want.forEach(([z], k) => { if (Math.abs(p.z - z) < 0.04) crest[k] = Math.max(crest[k], p.y); });
      }
      want.forEach(([z, y], k) => {
        expect(Math.abs(crest[k] - y), `${lod} ${z}`).toBeLessThan(0.035);
        if (k) expect(crest[k], `${lod} ${z}`).toBeLessThan(crest[k - 1] - 0.04);
      });
    }
  });

  it("ends the engine cover in one round line, with a rim that turns inwards", () => {
    const scene = body.ar01Body.scene, p = new Vector3();
    scene.updateMatrixWorld(true);
    for (const lod of ["near", "far"]) {
      const node = scene.getObjectByName(lod + "_scarlet"), src = node.geometry.attributes.position, edge = [];
      let rim = 0;
      for (let i = 0; i < src.count; i++) {
        p.fromBufferAttribute(src, i).applyMatrix4(node.matrixWorld);
        if (p.y < 0.27 || Math.abs(p.x) > 0.30) continue; // the roof of the opening
        if (Math.abs(p.z - HUB_R - 0.050) < 0.0005 && p.x >= 0) edge.push([p.x, p.y]);
        if (p.z < HUB_R + 0.047) rim++;
      }
      edge.sort((a, b) => a[0] - b[0]);
      // The outer line is the highest at each width. A spine that stood on the roof to the end left a shelf with a sharp edge in it.
      const outer = edge.filter(([x, y]) => !edge.some(([u, v]) => u >= x - 1e-6 && v > y + 0.004));
      expect(outer.length, lod).toBeGreaterThan(8);
      expect(outer[0][1], lod).toBeLessThan(0.345);
      for (let k = 1; k < outer.length; k++) {
        const [x0, y0] = outer[k - 1], [x1, y1] = outer[k];
        expect(y1, `${lod} ${x1.toFixed(3)}`).toBeLessThan(y0 + 0.0005);
        if (x1 - x0 > 0.004) expect((y0 - y1) / (x1 - x0), `${lod} ${x1.toFixed(3)}`).toBeLessThan(0.25 + 9 * x1); // no step in the roof
      }
      expect(rim, lod).toBeGreaterThan(8);
    }
  });

  it("gives each rear link behind the axle a foot on the gearbox that stays round the link", () => {
    const scene = body.ar01Body.scene, p = new Vector3();
    scene.updateMatrixWorld(true);
    // Where the links begin and end, as REAR_LINKS in ar01_hero.py and the hardpoints in car.js.
    const links = [[[0.070, 0.150, HUB_R - 0.185], [HUB_X - 0.165, 0.138, HUB_R]], [[0.050, 0.022, HUB_R - 0.205], [HUB_X - 0.165, -0.079, HUB_R]],
      [[0.070, 0.085, HUB_R - 0.265], [HUB_X - 0.165, 0.038, HUB_R - 0.125]]];
    const off = (q, [a, b]) => {
      const d = b.map((v, i) => v - a[i]), l = Math.hypot(...d), t = d.reduce((s, v, i) => s + v * (q[i] - a[i]), 0) / l;
      return [t, Math.hypot(...q.map((v, i) => v - a[i] - d[i] / l * t))];
    };
    for (const [lod, feet] of [["near", 6], ["far", 0]]) {
      const node = scene.getObjectByName(lod + "_carbon"), src = node.geometry.attributes.position, seen = new Set();
      for (let i = 0; i < src.count; i++) {
        p.fromBufferAttribute(src, i).applyMatrix4(node.matrixWorld);
        // Between the strakes of the diffuser and above it only the feet are carbon.
        if (Math.abs(p.x) < 0.14 || Math.abs(p.x) > 0.23 || p.z > HUB_R - 0.095 || p.z < HUB_R - 0.30 || p.y < 0.0 || p.y > 0.26) continue;
        const near = links.map((link, k) => [...off([Math.abs(p.x), p.y, p.z], link), k]).sort((a, b) => a[1] - b[1])[0];
        // Half the chord of the widest ring is 57 mm.
        expect(near[1], `${lod} ${p.x.toFixed(3)} ${p.y.toFixed(3)} ${p.z.toFixed(3)}`).toBeLessThan(0.060);
        expect(near[0], lod).toBeLessThan(0.16);
        seen.add(Math.sign(p.x) + ":" + near[2]);
      }
      expect(seen.size, lod).toBe(feet);
    }
  });

  it("stands the head surround beside the helmet up to the visor, and keeps it low at the arms", () => {
    const scene = body.ar01Body.scene, p = new Vector3();
    scene.updateMatrixWorld(true);
    for (const lod of ["near", "far"]) {
      const node = scene.getObjectByName(lod + "_lining"), src = node.geometry.attributes.position;
      let beside = 0, behind = 0, arms = 0;
      for (let i = 0; i < src.count; i++) {
        p.fromBufferAttribute(src, i).applyMatrix4(node.matrixWorld);
        const a = Math.abs(p.x);
        if (a > 0.15 && a < 0.27 && p.z > -0.26 && p.z < -0.14) beside = Math.max(beside, p.y);
        if (a < 0.10 && p.z > -0.39 && p.z < -0.30) behind = Math.max(behind, p.y);
        if (a > 0.20 && a < 0.30 && p.z > 0.225 && p.z < 0.26 && p.y > 0.3) arms = Math.max(arms, p.y);
      }
      // The helmet is 0.25 tall round y = 0.55. The legs of the halo stand outside the surround, and the eyes look over its low end at the mirrors.
      expect(beside, lod).toBeGreaterThan(0.57);
      expect(beside, lod).toBeLessThan(0.61);
      expect(behind, lod).toBeGreaterThan(0.59);
      expect(behind, lod).toBeLessThan(0.63);
      expect(arms, lod).toBeLessThan(0.43);
    }
  });

  it("gives a round skin the same normals however it is cut into triangles", () => {
    // A patch of a ball of 0.4 m with rows that grow wider, as the rings of a loft do. The true normal is the radius.
    const rows = 9, cols = 9, at = [], index = [];
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const up = 0.5 + 0.012 * r ** 1.8, round = 0.03 * c + 0.004 * c * c;
      at.push(0.4 * Math.sin(up) * Math.cos(round), 0.4 * Math.cos(up), 0.4 * Math.sin(up) * Math.sin(round));
    }
    for (let r = 0; r < rows - 1; r++) for (let c = 0; c < cols - 1; c++) {
      const a = r * cols + c;
      index.push(a, a + cols, a + 1, a + 1, a + cols, a + cols + 1);
    }
    const lean = (geo) => {
      const n = geo.attributes.normal;
      let worst = 0;
      for (let r = 1; r < rows - 1; r++) for (let c = 1; c < cols - 1; c++) {
        const i = r * cols + c, dot = Math.abs(n.getX(i) * at[i * 3] + n.getY(i) * at[i * 3 + 1] + n.getZ(i) * at[i * 3 + 2]) / 0.4;
        worst = Math.max(worst, Math.acos(Math.min(1, dot)) * 180 / Math.PI);
      }
      return worst;
    };
    const patch = new BufferGeometry();
    patch.setAttribute("position", new Float32BufferAttribute(at, 3));
    patch.setIndex(index);
    patch.computeVertexNormals();
    expect(lean(patch)).toBeGreaterThan(0.3); // by area: towards the larger triangles
    expect(lean(evenVertexNormals(patch))).toBeLessThan(0.02);
  });

  it("keeps the carbon keel behind both painted cheeks ahead of the intakes", () => {
    const scene = body.ar01Body.scene, ray = new Raycaster();
    scene.updateMatrixWorld(true);
    for (const lod of ["near", "far"]) for (const side of [-1, 1]) {
      const shell = scene.getObjectByName(lod + "_scarlet"), keel = scene.getObjectByName(lod + "_carbon");
      ray.ray.direction.set(-side, 0, 0);
      // Across the bulge between the long tub and the short nose taper.
      for (const y of [0.17, 0.194, 0.218]) for (const z of [0.626, 0.642, 0.658]) {
        ray.ray.origin.set(side * 0.385, y, z);
        const paint = ray.intersectObject(shell, false)[0], inner = ray.intersectObject(keel, false)[0];
        expect(inner.distance - paint.distance, [lod, side, y, z].join("/")).toBeGreaterThan(0.002);
      }
    }
  });

  it.each(teams)("%s keeps the feet of its long name clear of the skin that faces the road", (id) => {
    // The shader leaves bare what faces down below the pods (car.js, apexBelow): the name on the flank must end above that.
    const car = buildCar(id, 1, false, true, body), T = teamZones(id, LIVERY_ZONES).side.title, f = teamBend(id), p = new Vector3(), n = new Vector3(), high = new Map();
    car.updateMatrixWorld(true);
    const toCar = car.matrixWorld.clone().invert();
    for (const m of car.userData.bodyMeshes) {
      const P = m.geometry.attributes.position, N = m.geometry.attributes.normal;
      if (!N) continue;
      const M = toCar.clone().multiply(m.matrixWorld);
      for (let i = 0; i < P.count; i++) {
        p.fromBufferAttribute(P, i).applyMatrix4(M); n.fromBufferAttribute(N, i).transformDirection(M);
        if (p.z > 0.25 || Math.abs(p.z - T.z) > T.len / 2 || p.y > 0.30 || p.y < -0.10 || n.y > -0.70) continue; // ahead of 0.25 the inlet's own lips face down
        f(0.73, 0.2, p.z, o);
        if (Math.abs(p.x) < o[0] - 0.12) continue; // the outer shell alone
        const k = Math.round(p.z / 0.05);
        high.set(k, Math.max(high.get(k) ?? -1, p.y));
      }
    }
    expect(high.size).toBeGreaterThan(5);
    for (const [k, y] of high) expect(T.y + T.tilt * (k * 0.05 - T.z) - T.cap / 2 - y, `${id} at ${(k * 0.05).toFixed(2)}`).toBeGreaterThan(T.cap / 10);
  }, 60_000);

  it("change on the player's car, and the way back gives the same points", () => {
    const normals = (car) => car.userData.bodyMeshes.filter((m) => m.geometry.attributes.normal).map((m) => Float32Array.from(m.geometry.attributes.normal.array));
    const short = (all) => all.reduce((sum, n) => { for (let i = 0; i < n.length; i += 3) if (!(Math.abs(Math.hypot(n[i], n[i + 1], n[i + 2]) - 1) < 1e-3)) sum++; return sum; }, 0);
    const car = buildCar(teams[0], 1, false, true, body), first = corners(car), seen = [first], facing = normals(car), lost = short(facing); // a few corners of faces without area have none
    for (const id of teams.slice(1)) {
      expect(car.userData.setShape(id)).toBe(true);
      const now = corners(car);
      expect(short(normals(car)), id).toBe(lost); // normals come from the bent faces, and each still has length one
      for (const other of seen) expect(apart(now, other)).toBeGreaterThan(0.03); // no two alike
      seen.push(now);
    }
    expect(car.userData.setShape(teams[0])).toBe(true);
    expect(apart(corners(car), first)).toBe(0);
    expect(apart(normals(car), facing)).toBeLessThan(1e-6);
    expect(car.userData.setShape(teams[0])).toBe(false);
  }, 60_000);

  it("are dented and repaired as the team's own body", () => {
    const car = buildCar("valenza", 1, false, true, body), shell = new Crumple(car);
    shell.reset();
    car.userData.setShape("marlin");
    shell.rebase();
    const whole = corners(car);
    shell.applyPointImpact(new Vector3(0, 0.05, 2.3), new Vector3(0, 0, -1), 30, "concrete");
    for (let i = 0; i < 30; i++) shell.update(1 / 60);
    expect(apart(corners(car), whole)).toBeGreaterThan(0.01);
    shell.reset();
    expect(apart(corners(car), whole)).toBe(0);
  }, 60_000);

  it("are the same on a rival, and one rival's body does not change another's", () => {
    const points = (car) => { const all = []; car.updateMatrixWorld(true); car.traverse((m) => { if (m.isMesh && m.name === "AR-01 / rival body batch") all.push(Float32Array.from(m.geometry.attributes.position.array)); }); return all; };
    const a = buildCar("kronos", 1, true, false, body, { rival: true }), before = points(a), b = buildCar("marlin", 1, true, false, body, { rival: true }), again = buildCar("kronos", 1, true, false, body, { rival: true });
    expect(before.length).toBeGreaterThan(0);
    expect(apart(points(a), before)).toBe(0);
    expect(apart(points(again), before)).toBe(0);
    expect(apart(points(b), before)).toBeGreaterThan(0.05);
  }, 60_000);

  it("show the parts only some houses have on those houses alone", () => {
    const shown = (car) => { const all = new Set(); car.traverse((m) => { if (m.isMesh && m.visible && m.name.startsWith("AR-01 / house ")) all.add(m.name.slice(14)); }); return [...all].sort(); };
    const own = (id) => Object.keys(HOUSE_PARTS).filter((k) => HOUSE_PARTS[k].includes(id)).sort();
    for (const houses of Object.values(HOUSE_PARTS)) for (const id of houses) expect(teams).toContain(id);
    const car = buildCar(teams[0], 1, false, true, body);
    for (const id of [...teams.slice(1), teams[0]]) {
      car.userData.setShape(id);
      expect(shown(car), id).toEqual(own(id));
    }
    // They come off and are dented with the part they stand on.
    for (const m of car.userData.bodyMeshes) if (m.name.startsWith("AR-01 / house ")) expect(m.parent.userData.partName).toBe(m.userData.whole);
    expect(car.userData.bodyMeshes.filter((m) => m.name.startsWith("AR-01 / house ")).length).toBeGreaterThan(0);
    // A rival is one batch: it holds its own parts and no others, so a house with none has fewer corners.
    const count = (id) => { let n = 0; buildCar(id, 1, true, false, body, { rival: true }).traverse((m) => { if (m.isMesh && m.name === "AR-01 / rival body batch") n += m.geometry.attributes.position.count; }); return n; };
    expect(count("kronos")).toBeGreaterThan(count("kurokawa"));
  }, 60_000);

  it("give the ghost the shape of the player's team", () => {
    const ghost = buildCar(0xbfd9ff, 0.35, true, false, body, { shape: "marlin" }), shell = ghost.getObjectByName("AR-01 / reference shell"), depth = ghost.getObjectByName("AR-01 / reference depth");
    const at = () => [Float32Array.from(shell.geometry.attributes.position.array)], marlin = at();
    expect(shell.geometry).toBe(depth.geometry);
    ghost.userData.setShape("solara");
    expect(shell.geometry).toBe(depth.geometry);
    expect(apart(at(), marlin)).toBeGreaterThan(0.05);
    ghost.userData.setShape("marlin");
    expect(apart(at(), marlin)).toBe(0);
  }, 60_000);
});
