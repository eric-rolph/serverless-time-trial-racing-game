// Start tools/practice.mjs first. Compare the actual WebGL framebuffer with
// and without the subject. Projection alone cannot catch a tree in the way.
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const port = Number(process.argv[2] || 8788);
const steps = Number(process.argv[3] || 72);
const layouts = (process.argv[4] || "current,club,gp").split(",");
assert.ok(port>0 && port<65536 && Number.isInteger(port));
assert.ok(steps>0 && Number.isInteger(steps));

function visible(fraction) {
  const app = window.__sttr;
  const { car, postFx } = app;
  const gl = postFx.renderer.getContext();
  if (fraction != null) {
    const seek = document.getElementById("replaySeek");
    seek.value = fraction * Number(seek.max);
    seek.dispatchEvent(new Event("input"));
  }
  const width = gl.drawingBufferWidth, height = gl.drawingBufferHeight;
  function read() {
    app.renderOnce();
    const pixels = new Uint8Array(width*height*4);
    gl.readPixels(0,0,width,height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
    return pixels;
  }
  const frame = read();
  let background;
  car.visible = false;
  try { background = read(); } finally { car.visible = true; }
  let different = 0;
  for (let i=0;i<frame.length;i+=4) {
    if (Math.abs(frame[i]-background[i]) + Math.abs(frame[i+1]-background[i+1]) +
      Math.abs(frame[i+2]-background[i+2]) > 55) different++;
  }
  return Math.round(different * 640 * 360 / (width * height)); // as if the picture were 640 x 360
}

const browser = await chromium.launch({
  channel: "chrome",
  args: ["--enable-gpu", "--ignore-gpu-blocklist", ...(process.platform === "win32" ? ["--use-angle=d3d11"] : [])],
});
const issues = [];
try {
  const page = await browser.newPage({viewport:{width:640,height:360}});
  page.on("pageerror", e=>issues.push(e.message));
  page.on("console", m=>{ if (m.type()==="error") issues.push(m.text().slice(0,240)); });
  for (const layout of layouts) {
    await page.goto(`http://127.0.0.1:${port}/?layout=${layout}`);
    await page.waitForFunction(()=>window.__sttr, null, {timeout:150000}); // a busy computer takes its time to build the world
    await page.click("#pickCircuit");
    await page.waitForSelector(".route");
    await page.waitForFunction(() => [...document.querySelectorAll(".route img")].every(img=>img.complete));
    // A layout without a photograph of its own hides the picture; all that are shown must have loaded
    const photos = await page.locator(".route img").evaluateAll(images=>images.map(img=>img.hidden ? "none" : img.naturalWidth>0 ? "loaded" : "broken"));
    assert.equal(photos.length,3);
    assert.ok(!photos.includes("broken") && photos.includes("loaded"),"circuit pictures: "+photos);
    await page.click("#closeCircuits");
    await page.click("#btnSetup");
    for (const id of ["display","assists","rig","feedback"]) {
      await page.click("#"+id+"Tab");
      assert.ok(await page.isVisible("#"+id+"Panel"));
      assert.equal(await page.locator('[role="tabpanel"]:visible').count(),1);
    }
    await page.click("#dismiss");
    // The buttons that turn the car are left out on a phone held sideways
    await page.setViewportSize({width:1280,height:720});
    for (let i=0;i<3;i++) {
      const size = await page.evaluate(visible);
      assert.ok(size>2800,`Grid ${layout} view ${i} has only ${size} changed pixels`);
      await page.click("#nextAngle");
    }
    await page.setViewportSize({width:640,height:360});
    await page.click("#watchGuide");
    await page.waitForSelector("#review", {timeout:150000}); // the guide lap is driven and checked first
    await page.click("#playRecording");
    await page.evaluate(()=>{ __sttr.setCamera("tv"); __sttr.setLighting("midday"); });
    // Retain shots where a 50 m board on Falcon Park and the sector 3 sign
    // on Copper Ridge once hid the car, even between regular sweep samples.
    const fractions = new Set(Array.from({length:steps}, (_,i) => (i+.5)/steps));
    if (layout === "club") fractions.add(50.5/72);
    if (layout === "gp") fractions.add(98.5/180);
    const obscured = [];
    let minimum = Infinity;
    for (const fraction of [...fractions].sort((a,b) => a-b)) {
      const pixels = await page.evaluate(visible,fraction);
      minimum = Math.min(minimum, pixels);
      if (pixels < 500) obscured.push({fraction,pixels});
    }
    console.log(layout,fractions.size,"trackside samples, min pixels",minimum,"obscured",obscured);
    if (obscured.length) issues.push({layout,obscured});
    await page.click("#cleanReplay");
    assert.ok(await page.isHidden("#review"));
    await page.mouse.click(260,160);
    await page.waitForSelector("#review");
    await page.evaluate(()=>__sttr.setCamera("cockpit"));
    await page.keyboard.press("p");
    await page.waitForSelector("#studio");
    const time = await page.inputValue("#replaySeek");
    await page.mouse.move(420,145);
    await page.mouse.down();
    await page.mouse.move(226,197,{steps:4});
    await page.mouse.up();
    assert.ok(await page.evaluate(visible)>2500);
    const fov = () => page.evaluate(()=>window.__sttr.postFx.camera.fov);
    const wide = await fov();
    await page.locator("#focal").fill("105");
    await page.locator("#exposure").fill("0.5");
    await page.locator("#blur").fill("2");
    await page.evaluate(()=>window.__sttr.renderOnce());
    assert.ok(await fov()<wide);
    await page.click("#resetPhoto");
    await page.evaluate(()=>window.__sttr.renderOnce());
    assert.equal(await page.inputValue("#focal"),"43");
    assert.equal(await page.inputValue("#exposure"),"0");
    await page.keyboard.press("h");
    assert.ok(await page.isHidden("#savePhoto"));
    await page.mouse.click(250,150);
    const [download] = await Promise.all([page.waitForEvent("download"),page.click("#savePhoto")]);
    const png = await readFile(await download.path());
    assert.equal(png.toString("ascii",1,4),"PNG");
    assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],[640,360]);
    assert.ok(png.length>10000);
    await page.keyboard.press("Escape");
    await page.waitForSelector("#review");
    assert.equal(await page.inputValue("#replaySeek"),time);
    assert.equal(await page.evaluate(()=>__sttr.info().camera),"cockpit");
    console.log(layout,"grid, orbit, PNG and replay return passed");
  }
  assert.deepEqual(issues,[]);
} finally {
  await browser.close();
}
