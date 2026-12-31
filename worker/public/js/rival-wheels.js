// The wheels of the whole field in a few draws. Every rival's wheel keeps its own state and place as car.js builds it, but
// its meshes are not drawn: tyre, rim, spokes and blurred disc of all of them are instances of one mesh each, one set
// for the front and one for the rear axle, dry and wet. What differs from wheel to wheel (heat, dirt, blur, compound)
// goes along with the instance in place of a uniform.
import * as THREE from "../vendor/three.module.js";

// Uniform of a wheel's shader: where the instance carries it
const CARRIED = Object.freeze({
  uSpinBlur: "vWheelA.x", uSweep: "vWheelA.y", uSpinFast: "vWheelA.z", uTireTemp: "vWheelA.w",
  uTireDirt: "vWheelB.x", uTireMarbles: "vWheelB.y", uFlatSpot: "vWheelB.zw",
  uSidewallAccent: "vWheelC",
  uBrakeHeat: "vWheelD.x", uBrakeShare: "vWheelD.y", uSpokeVis: "vWheelD.z", uBlurAlpha: "vWheelD.w",
});
// Parts of a rival that are thinner than a pixel from this distance on, seen through a lens of 50 degrees (a TV camera's
// long lens brings the car nearer). A part of 3 cm covers a third of a pixel there on a screen of 1080 lines.
const FINE_M = 110;
const FINE = /pushrods|wishbones|half shafts|cv boots|toe links|track rod|tie rods|brake duct|hans collar/;
const FINE_KEY = /^apex_(radiator_louver|exhaust_inner|cockpit_lining)/;
const LETTERS = ["A", "B", "C", "D"], PARTS = ["tire", "alloy", "spokes", "blur"];

/** The shader of one wheel, made to read its state from the instance. */
export function carryState(shader) {
  let fragment = shader.fragmentShader;
  const used = new Set();
  for (const [name, place] of Object.entries(CARRIED)) {
    const declared = new RegExp(`uniform\\s+\\w+\\s+${name}\\s*;`);
    if (!declared.test(fragment)) continue;
    used.add(place[6]);
    fragment = fragment.replace(declared, "").replace(new RegExp(`\\b${name}\\b`, "g"), place);
    delete shader.uniforms[name];
  }
  const all = [...used];
  shader.fragmentShader = all.map((k) => `flat varying vec4 vWheel${k};\n`).join("") + fragment;
  shader.vertexShader = all.map((k) => `attribute vec4 aWheel${k};\nflat varying vec4 vWheel${k};\n`).join("")
    + shader.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\n" + all.map((k) => `vWheel${k} = aWheel${k};`).join("\n"));
}

function carried(source) {
  const material = source.clone();
  material.onBeforeCompile = function (shader, renderer) { source.onBeforeCompile.call(this, shader, renderer); carryState(shader); };
  material.customProgramCacheKey = () => source.customProgramCacheKey() + "|fleet1";
  return material;
}

/** What the weather changes on all tyres alike. */
function takeOver(to, from) {
  to.map = from.map; to.normalMap = from.normalMap; to.roughnessMap = from.roughnessMap;
  to.roughness = from.roughness; to.envMapIntensity = from.envMapIntensity; to.specularIntensity = from.specularIntensity;
  to.normalScale.copy(from.normalScale);
}

export class RivalWheels {
  constructor(scene, capacity = 8 * 2) {
    this.group = new THREE.Group();
    this.group.name = "Rival wheels";
    this.group.userData.carParts = true;
    this.group.matrixAutoUpdate = false;
    this.capacity = capacity; // wheels of one axle
    this.cars = [];
    this.sets = [];
    this.stamp = NaN;
    scene.add(this.group);
    // three calls this once every object has its place and before it looks at what to draw
    const before = scene.onBeforeRender;
    scene.onBeforeRender = (...args) => { before.apply(scene, args); this.sync(); this.thinOut(args[2]); };
  }

  /** Takes over the drawing of this car's wheels. */
  add(car) {
    const wheels = [];
    car.traverse((o) => { if (o.userData.fleetWheel) wheels.push({ holder: o, ...o.userData.fleetWheel }); });
    if (!wheels.length) return;
    for (const w of wheels) {
      const k = w.state.rear() ? 2 : 0;
      this.sets[k] ??= this._set(w, k ? "rear" : "front");
      this.sets[k + 1] ??= this._set(w, k ? "rear wet" : "front wet");
      for (const part of PARTS) for (const m of [].concat(w[part].material)) m.visible = false;
    }
    const fine = [];
    car.traverse((o) => { if (o.isMesh && !Array.isArray(o.material) && (FINE.test(o.name) || FINE_KEY.test(o.material.customProgramCacheKey()))) fine.push({ mesh: o, mask: 0 }); });
    this.cars.push({ car, wheels, fine, thin: false });
    this.stamp = NaN;
    this.sync();
  }

  _set(wheel, label) {
    const state = LETTERS.map(() => new THREE.InstancedBufferAttribute(new Float32Array(this.capacity * 4), 4).setUsage(THREE.DynamicDrawUsage));
    const reach = new THREE.Sphere(), meshes = PARTS.map((part) => {
      const from = wheel[part], geometry = new THREE.BufferGeometry();
      // The shape is shared with the single wheels; only the state is new
      geometry.setIndex(from.geometry.index);
      for (const [name, attribute] of Object.entries(from.geometry.attributes)) geometry.setAttribute(name, attribute);
      for (const g of from.geometry.groups) geometry.addGroup(g.start, g.count, g.materialIndex);
      LETTERS.forEach((k, i) => geometry.setAttribute("aWheel" + k, state[i]));
      const material = Array.isArray(from.material) ? from.material.map(carried) : carried(from.material);
      const mesh = new THREE.InstancedMesh(geometry, material, this.capacity);
      mesh.name = `Rival wheels / ${label} ${part}`;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.boundingSphere = reach;
      mesh.castShadow = from.castShadow; mesh.receiveShadow = from.receiveShadow; mesh.renderOrder = from.renderOrder;
      mesh.userData.skipShadowCast = !!from.userData.skipShadowCast;
      mesh.userData.skipReflection = !!from.userData.skipReflection;
      mesh.layers.mask = from.layers.mask;
      mesh.matrixAutoUpdate = false;
      mesh.count = 0; mesh.visible = false;
      this.group.add(mesh);
      return mesh;
    });
    return { meshes, state, reach, first: null };
  }

  /** Leaves the finest parts out of cars that are far away for this camera. Called before every picture, mirrors as well. */
  thinOut(camera) {
    if (!camera?.isPerspectiveCamera) return;
    const eye = camera.matrixWorld.elements, lens = Math.tan(camera.fov * Math.PI / 360) / 0.4663;
    for (const c of this.cars) {
      if (!c.car.visible) continue;
      const at = c.car.matrixWorld.elements, thin = Math.hypot(at[12] - eye[12], at[13] - eye[13], at[14] - eye[14]) * lens > FINE_M;
      if (thin === c.thin) continue;
      c.thin = thin;
      for (const f of c.fine) {
        if (thin) { f.mask = f.mesh.layers.mask; f.mesh.layers.mask = 0; }
        else f.mesh.layers.mask = f.mask;
      }
    }
  }

  /** Places and states of all wheels that are to be seen now. */
  sync() {
    // Mirrors, reflections and the picture show the same moment: one upload does for all of them
    let stamp = 0;
    for (const { car, wheels } of this.cars) {
      if (!car.visible) continue;
      for (const { holder, state: u } of wheels) {
        const m = holder.matrixWorld.elements;
        stamp = stamp * 1.0000001 + 1 + m[0] + 3 * m[5] + 5 * m[6] + 7 * m[12] + 11 * m[13] + 13 * m[14]
          + u.brakeHeat.value + u.tireDirt.value + u.tireTemp.value + u.spinBlur.value + u.blurAlpha.value + (holder.visible && holder.parent.visible ? 17 : 0) + (u.wet() ? 19 : 0);
      }
    }
    if (stamp === this.stamp) return;
    this.stamp = stamp;
    for (const s of this.sets) if (s) { s.first = null; for (const m of s.meshes) m.count = 0; }
    for (const { car, wheels } of this.cars) {
      if (!car.visible || !car.parent) continue;
      for (const w of wheels) {
        if (!w.holder.visible || !w.holder.parent.visible) continue;
        const s = this.sets[(w.state.rear() ? 2 : 0) + (w.state.wet() ? 1 : 0)], tyres = s.meshes[0];
        if (tyres.count >= this.capacity) continue;
        const at = w.holder.matrixWorld.elements;
        if (!s.first) { s.first = w; s.reach.center.set(at[12], at[13], at[14]); s.reach.radius = 0.45; }
        else {
          const c = s.reach.center, d = Math.hypot(at[12] - c.x, at[13] - c.y, at[14] - c.z);
          s.reach.radius = Math.max(s.reach.radius, d + 0.45);
        }
        const i = tyres.count, u = w.state, [a, b, c, d] = s.state;
        a.setXYZW(i, u.spinBlur.value, u.shutter.value, u.spinFast.value, u.tireTemp.value);
        b.setXYZW(i, u.tireDirt.value, u.tireMarbles.value, u.flatSpot.value.x, u.flatSpot.value.y);
        c.setXYZW(i, u.sidewallAccent.value.x, u.sidewallAccent.value.y, u.sidewallAccent.value.z, u.sidewallAccent.value.w);
        d.setXYZW(i, u.brakeHeat.value, u.brakeShare.value, u.spokeVis.value, u.blurAlpha.value);
        // All four parts keep the same order, so they share the state: a part that is not seen shrinks to nothing
        for (let p = 0; p < PARTS.length; p++) {
          const mesh = s.meshes[p], from = w[PARTS[p]];
          if (from.visible) { from.matrixWorld.toArray(mesh.instanceMatrix.array, i * 16); mesh.userData.seen = true; }
          else mesh.instanceMatrix.array.fill(0, i * 16, i * 16 + 16);
          mesh.count = i + 1;
        }
      }
    }
    for (const s of this.sets) {
      if (!s) continue;
      for (const m of s.meshes) {
        m.visible = m.count > 0 && !!m.userData.seen;
        m.userData.seen = false;
        if (m.visible) m.instanceMatrix.needsUpdate = true;
      }
      if (!s.first) continue;
      for (const a of s.state) a.needsUpdate = true;
      const [tread, wall] = s.meshes[0].material;
      takeOver(tread, s.first.tire.material[0]);
      takeOver(wall, s.first.tire.material[1]);
    }
  }
}
