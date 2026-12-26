// Optional two-client smoke. Install tools' Playwright dependencies first.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { club, serve } from "../duel.mjs";

const { server, urls } = await serve(await club(), "127.0.0.1", 0);
const external = [], errors = [];
let browser;
try {
  browser = await chromium.launch({ channel: "chrome", args: ["--disable-background-timer-throttling"] });
  const pages = await Promise.all(urls.map(async (url, i) => {
    const page = await browser.newPage(i ? { viewport: { width: 390, height: 844 }, hasTouch: true } : { viewport: { width: 1280, height: 720 } });
    page.on("pageerror", e => errors.push(String(e)));
    page.on("request", r => { if (new URL(r.url()).origin !== new URL(url).origin) external.push(r.url()); });
    await page.goto(url);
    await page.locator("#ready").waitFor();
    assert.equal(await page.locator("#headline").innerText(), "DRIVER 0" + (i + 1));
    return page;
  }));
  const [a, b] = pages;
  if (process.env.DUEL_SCREEN) await a.screenshot({ path: process.env.DUEL_SCREEN });
  await Promise.all(pages.map(p => p.locator("#ready").click()));
  await Promise.all(pages.map(p => p.waitForFunction(() => document.getElementById("cue").textContent === "3")));
  await a.keyboard.down("w");
  await a.waitForFunction(() => Number(document.getElementById("speed").textContent) > 25);
  await a.keyboard.up("w");
  assert.equal(await b.locator("#speed").innerText(), "0");
  await b.reload();
  await b.waitForFunction(() => document.getElementById("two").textContent.includes("YOU"));
  await Promise.all(pages.map(p => p.keyboard.press("Escape")));
  await Promise.all(pages.map(p => p.getByRole("button", { name: "Rematch" }).waitFor()));
  await Promise.all(pages.map(p => p.locator("#ready").click()));
  await Promise.all(pages.map(p => p.waitForFunction(() => document.getElementById("cue").textContent === "3")));
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  console.log("Two Club clients joined, drove independently, reconnected, retired and rematched with no external requests.");
} finally {
  await browser?.close();
  server.close();
}
