// The optional Linux smoke tests check DOM actions, lap hashes and
// downloaded data. Keep the real simulation, input and UI running.
// A standard CPU runner cannot test the appearance or pace of 3D driving.
export async function softwareCheck(page) {
  if (process.env.APEX_SOFTWARE_GL !== "1") return;
  console.log("CPU interaction check only. Skipping WebGL draws. No graphics or speed claims.");
  await page.addInitScript(() => {
    // The shader compiler, WebGL context and Three.js scene stay active.
    // Drop only triangle submissions to the software rasterizer.
    for (const method of ["drawElements", "drawElementsInstanced", "drawArrays", "drawArraysInstanced"]) {
      WebGL2RenderingContext.prototype[method] = function () {};
    }
  });
}
