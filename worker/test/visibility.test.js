import { describe, expect, it } from "vitest";
import * as THREE from "../public/vendor/three.module.js";
import { cullIndexedLoop } from "../public/js/track.js";

// A closed wall with one vertex pair per column and a seam at +X. An odd
// number of columns exercises the short final span.
function ring(cols = 97) {
  const vertices = [], faces = [];
  for (let i = 0; i <= cols; ++i) {
    const phi = 2 * Math.PI * i / cols;
    for (const y of [-2, 3]) vertices.push(10 * Math.cos(phi), y, 10 * Math.sin(phi));
    if (i < cols) {
      const a = 2 * i;
      faces.push(a,a+1,a+2, a+2,a+1,a+3);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(vertices, 3));
  geo.setIndex(faces);
  return cullIndexedLoop(new THREE.Mesh(geo), 8);
}

describe("camera-local indexed circuit draws", () => {
  it("crosses the index seam without a second draw and refreshes after a cull", () => {
    const mesh = ring();
    const eye = new THREE.PerspectiveCamera(24, 1, .1, 50);
    const { drawRange, index } = mesh.geometry;
    const count = 97 * 6;
    eye.lookAt(1, 0, 0);
    eye.updateMatrixWorld();
    mesh.onBeforeRender(null, null, eye);
    expect(drawRange.start).toBeGreaterThan(0);
    expect(drawRange.start + drawRange.count).toBeGreaterThan(count);
    expect(drawRange.count).toBeLessThan(count / 4);
    expect(Array.from(index.array.subarray(count))).toEqual(Array.from(index.array.subarray(0,count)));
    const initial = {...drawRange};

    const sun = new THREE.OrthographicCamera(-20,20,20,-20,.1,100);
    sun.position.set(0,0,30);
    sun.updateMatrixWorld();
    mesh.onBeforeShadow(null, mesh, eye, sun);
    expect(drawRange).toEqual({start:0,count});
    eye.far = 1;
    eye.updateProjectionMatrix();
    mesh.onBeforeRender(null,null,eye);
    expect(drawRange.count).toBe(0);
    eye.far = 50;
    eye.updateProjectionMatrix();
    mesh.onBeforeRender(null,null,eye);
    expect(drawRange).toEqual(initial);
  });

  it("retains every potentially visible triangle for oblique and shifted lenses", () => {
    const mesh = ring();
    mesh.position.set(-6,3,9);
    mesh.rotation.y = .7;
    mesh.updateMatrixWorld();
    const eye = new THREE.PerspectiveCamera(53, 1.7, .1, 80);
    const { drawRange, index, attributes } = mesh.geometry;
    const count = 97 * 6;
    const vertices = Array.from({length:attributes.position.count}, (_,i) =>
      new THREE.Vector3().fromBufferAttribute(attributes.position,i).applyMatrix4(mesh.matrixWorld));
    const box = new THREE.Box3(), frustum = new THREE.Frustum();
    for (let i = 0; i < 48; ++i) {
      eye.position.set(2,1,-3).add(mesh.position);
      eye.lookAt(mesh.position.x + 8*Math.cos(i), 3, mesh.position.z + 8*Math.sin(i));
      eye.updateMatrixWorld();
      eye.setViewOffset(1200,700,(i%3-1)*181,35,1200,700);
      // A skewed near plane, as used by the water reflection camera.
      eye.projectionMatrix.elements[2] += (i%4-2)*.035;
      mesh.onBeforeRender(null,null,eye);
      frustum.setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(
        eye.projectionMatrix,eye.matrixWorldInverse));
      expect(drawRange.start % 3).toBe(0);
      expect(drawRange.count).toBeLessThanOrEqual(count);
      for (let j=0; j<count; j+=3) {
        if ((j+count-drawRange.start) % count < drawRange.count) continue;
        box.makeEmpty();
        for (let k=0;k<3;k++) box.expandByPoint(vertices[index.getX(j+k)]);
        if (frustum.intersectsBox(box)) throw new Error(`Dropped triangle ${j/3} at view ${i}`);
      }
    }
  });
});
