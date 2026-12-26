import { Object3D } from "../vendor/three.module.js";

// A livery splits one continuous panel into material groups. These need
// separate colour draws but can cast an identical opaque silhouette. Keep
// the original index buffer, poses, damage, visibility and light culling.
function solidPanel(mesh, materials) {
  if (!mesh.castShadow || !mesh.visible || !Array.isArray(materials) ||
      mesh.customDepthMaterial || mesh.customDistanceMaterial ||
      mesh.onBeforeShadow !== Object3D.prototype.onBeforeShadow ||
      mesh.onAfterShadow !== Object3D.prototype.onAfterShadow) return null;
  const { groups, index, drawRange } = mesh.geometry;
  if (groups.length < 2 || !index || drawRange.start !== 0 || drawRange.count < index.count) return null;
  const first = materials[groups[0].materialIndex];
  let end = 0;
  for (const g of groups) {
    const m = materials[g.materialIndex];
    if (g.start !== end || g.count % 3 || !m?.visible || m.transparent || m.wireframe ||
        m.alphaTest || m.alphaHash || m.displacementMap || m.clipShadows ||
        m.side !== first.side || m.shadowSide !== first.shadowSide) return null;
    end += g.count;
  }
  return end === index.count ? first : null;
}

const installed = new WeakSet();

export function batchPanelShadows(renderer, car) {
  const shadows = renderer?.shadowMap;
  if (!shadows?.render || installed.has(shadows)) return;
  const panels = car.userData.bodyMeshes?.filter(m => Array.isArray(m.material));
  if (!panels?.length) return;

  // Three draws shadow casters synchronously, separately from colour and
  // reflection passes. Recheck mutable groups before every shadow pass.
  const draw = shadows.render, saved = Array(panels.length).fill(null);
  let active = false;
  shadows.render = function (lights, scene, camera) {
    if (active || !lights.length || !this.enabled || !(this.autoUpdate || this.needsUpdate))
      return draw.call(this, lights, scene, camera);
    active = true;
    try {
      for (let i = 0; i < panels.length; i++) {
        const m = panels[i], solid = solidPanel(m, m.material);
        if (solid) {
          saved[i] = m.material;
          m.material = solid;
        }
      }
      return draw.call(this, lights, scene, camera);
    } finally {
      for (let i = 0; i < panels.length; i++) {
        if (saved[i]) panels[i].material = saved[i];
        saved[i] = null;
      }
      active = false;
    }
  };
  installed.add(shadows);
}
