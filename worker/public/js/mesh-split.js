// A mesh with a list of materials is drawn once for every group of its geometry, in the picture and again in every shadow:
// a box with six sides costs six draws even where four of them are the same steel.
import * as THREE from "../vendor/three.module.js";

/**
 * Puts one mesh per material in place of every still, unnamed mesh with a list of materials under `root`. The merging that
 * follows can then join them with their neighbours. Named meshes stay: somebody may look for them.
 */
export function splitByMaterial(root) {
  const found = [];
  const walk = (o) => {
    if (o !== root && (!o.visible || o.userData.dynamicTransform)) return;
    if (o.isMesh && !o.isInstancedMesh && !o.name && !o.children.length && Array.isArray(o.material) && o.geometry.index && o.geometry.groups.length) found.push(o);
    for (const c of o.children) walk(c);
  };
  walk(root);
  for (const mesh of found) {
    const { index, groups, attributes } = mesh.geometry, of = new Map();
    for (const g of groups) {
      const m = mesh.material[g.materialIndex];
      if (!m) continue;
      if (!of.has(m)) of.set(m, []);
      for (let i = g.start; i < g.start + g.count; i++) of.get(m).push(index.getX(i));
    }
    for (const [material, corners] of of) {
      const geometry = new THREE.BufferGeometry();
      for (const [name, a] of Object.entries(attributes)) geometry.setAttribute(name, a);
      geometry.setIndex(corners);
      const part = new THREE.Mesh(geometry, material);
      part.position.copy(mesh.position); part.quaternion.copy(mesh.quaternion); part.scale.copy(mesh.scale);
      part.castShadow = mesh.castShadow; part.receiveShadow = mesh.receiveShadow; part.renderOrder = mesh.renderOrder;
      part.layers.mask = mesh.layers.mask; part.matrixAutoUpdate = mesh.matrixAutoUpdate; part.matrix.copy(mesh.matrix);
      Object.assign(part.userData, mesh.userData);
      mesh.parent.add(part);
    }
    mesh.parent.remove(mesh);
  }
  return found.length;
}
