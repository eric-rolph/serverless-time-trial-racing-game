// Loopback build and isolated private room. Host mapping keeps every browser
// request local while exercising the normal HTTPS invite and origin checks.
// Run after the Worker build. Pass the practice port and a private output folder.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { WebSocket } from "ws";
import { localRooms } from "./local-room-runtime.mjs";
import { INVITE_ORIGIN } from "../worker/public/js/invite-share.js";

const [port, out, mode = "room"] = process.argv.slice(2);
assert.ok(["room", "duel", "lan", "cancel"].includes(mode));
assert.ok(/^\d+$/.test(port) && out);
await mkdir(out, { recursive: true });
const hub = await localRooms();
const browser = await chromium.launch({ channel: "chrome", args: ["--mute-audio", "--enable-gpu",
  "--ignore-gpu-blocklist", "--disable-background-timer-throttling", "--disable-renderer-backgrounding",
  ...(process.platform === "win32" ? ["--use-angle=d3d11"] : [])] });
const errors = [];
const net = page => id => page.locator("#online" + id);
async function client(viewport, target, denied) {
  const page = await browser.newPage({ serviceWorkers: "block", viewport });
  page.setDefaultTimeout(65000);
  page.on("pageerror", err => errors.push(err.name));
  await page.route("**/*", async route => {
    const request = route.request(), u = new URL(request.url());
    if (u.origin !== INVITE_ORIGIN || request.method() !== "GET" || u.pathname.startsWith("/api/session")) return route.abort();
    if (u.pathname.startsWith("/house/")) return route.fulfill({json:null});
    try {
      const res = await page.request.get("http://127.0.0.1:" + port + u.pathname + u.search, { maxRedirects: 0 });
      await route.fulfill({ response: res });
      await res.dispose();
    } catch { await route.abort().catch(() => {}); }
  });
  const sockets = [];
  page.openings = sockets;
  await page.routeWebSocket("**/*", route => {
    const u = new URL(route.url());
    const valid = mode === "room" ? /^\/api\/room\/[2-9A-HJ-NP-Z]{6}$/.test(u.pathname)
      : mode !== "lan" && /^\/api\/duel(?:\/[A-Za-z0-9_-]{16})?$/.test(u.pathname) && !u.search && !u.hash;
    sockets.push(valid);
    if (!valid || u.origin !== INVITE_ORIGIN.replace("https:", "wss:")) {
      errors.push("Unexpected websocket route");
      return route.close();
    }
    const socket = new WebSocket(hub.ws + u.pathname + u.search);
    const pending = [];
    route.onMessage(data => {
      if (socket.readyState === 0) pending.push(data);
      else if (socket.readyState === 1) socket.send(data);
    });
    socket.on("open", () => { for (const data of pending) socket.send(data); });
    socket.on("message", (data, bin) => route.send(bin ? data : data.toString()));
    socket.on("close", code => route.close({code: code === 1000 || code >= 4000 ? code : 4003}).catch(() => {}));
    socket.on("error", () => route.close().catch(() => {}));
    route.onClose(() => socket.close());
  });
  await page.addInitScript(({ denied }) => {
    window.apexNoHouse = true;
    localStorage.setItem("sttr-picture", "low");
    localStorage.setItem("sttr-postfx", "false");
    window.inviteTest = { opens: 0, copied: "", deny: denied };
    const NativeRTC = RTCPeerConnection;
    window.inviteTest.ice = [];
    window.RTCPeerConnection = class extends NativeRTC {
      constructor(config) {
        window.inviteTest.ice.push(config?.iceServers?.length ?? 0);
        super(config);
      }
    };
    const NativeSocket = WebSocket;
    window.WebSocket = class extends NativeSocket {
      constructor(url, ...args) {
        if (new URL(url).origin !== location.origin.replace("https:", "wss:")) throw Error("Unexpected external socket");
        window.inviteTest.opens++;
        super(url, ...args);
      }
    };
    Object.defineProperty(navigator, "share", { value: async data => { window.inviteTest.shared = data.url; } });
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async text => {
      if (window.inviteTest.deny) throw new DOMException("Blocked", "NotAllowedError");
      window.inviteTest.copied = text;
    } } });
  }, { denied });
  await page.goto(target, { waitUntil: "commit" });
  await page.waitForFunction(() => window.__sttr && !document.body.classList.contains("loading"), null, { timeout: 180000 });
  return page;
}
async function room() {
  const host = await client({width:1280,height:850}, INVITE_ORIGIN + "/?unrelated=remove#old", true), h = net(host);
  await h("Tab").click();
  await h("Multi").locator("summary").click();
  await h("DriverName").fill("Host");
  await h("RoomCreate").click();
  try {
    await h("CopyLink").waitFor({state:"visible",timeout:15000});
  } catch (error) {
    console.error("Host state", await host.evaluate(() => [__sttr.onlinePhase(), window.inviteTest.opens,
      document.getElementById("onlineStatus").textContent.replace(/[2-9A-HJ-NP-Z]{6}/g,"[room]")]), errors);
    await host.screenshot({ path:join(out,"failed.png") });
    throw error;
  }
  // The encoder must stay off the initial loading path.
  assert.equal(await host.evaluate(() => performance.getEntriesByType("resource").some(r => r.name.includes("invite-qr-"))), false);
  const code = await h("CodeOut").textContent();
  assert.match(code, /^[2-9A-HJ-NP-Z]{6}$/);
  const url = INVITE_ORIGIN + "/?room=" + code;
  await h("CopyLink").click();
  await h("RoomLink").waitFor({state:"visible"});
  assert.equal(await h("RoomLink").inputValue(), url);
  await host.evaluate(() => { window.inviteTest.deny = false; });
  await h("CopyLink").click();
  assert.equal(await host.evaluate(() => window.inviteTest.copied), url);
  assert.ok(await h("RoomLink").isHidden());
  await h("RoomShare").click();
  assert.equal(await host.evaluate(() => window.inviteTest.shared), url);
  await h("RoomShow").click();
  await h("RoomQR").waitFor({state:"visible"});
  await h("RoomQR").screenshot({path:join(out,"host-qr.png")});
  await host.screenshot({path:join(out,"host.png")});
  console.log("Exact copy, selection fallback, native share stub and local QR passed");
  const guest = await client({width:390,height:844}, url, false), g = net(guest);
  await g("RoomJoin").waitFor({state:"visible", timeout:10000});
  assert.equal(await g("RoomCode").inputValue(), code);
  for (const id of ["RoomCreate", "First", "Receiver", "Import"]) assert.ok(await g(id).isHidden());
  assert.equal(await g("Title").textContent(), "Room invitation");
  assert.equal(await guest.evaluate(() => window.inviteTest.opens), 0);
  assert.equal(await h("Seats").locator(".netSeatRow").count(), 1);
  const contrast = await g("RoomJoin").evaluate(button => {
    const light = rgb => rgb.match(/\d+/g).slice(0, 3).map(n => Number(n) / 255)
      .map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
      .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
    const style = getComputedStyle(button);
    return (light(style.color) + 0.05) / (light(style.backgroundColor) + 0.05);
  });
  console.log("Join contrast", contrast.toFixed(2));
  assert.ok(contrast >= 4.5);
  await guest.screenshot({path:join(out,"preview.png")});
  await g("DriverName").fill("Guest");
  await g("RoomJoin").click();
  await h("Requests").getByRole("button",{name:"Let in Guest"}).waitFor();
  assert.equal(await h("Seats").locator(".netSeatRow").count(),1);
  await host.screenshot({path:join(out,"request.png")});
  await h("Requests").getByRole("button",{name:"Let in Guest"}).click();
  await guest.waitForFunction(() => __sttr.online()?.cars === 2);
  await g("RoomShow").click();
  await g("RoomQR").waitFor({state:"visible"});
  await g("RoomQR").screenshot({path:join(out,"guest-qr.png")});
  await guest.screenshot({path:join(out,"guest.png")});
  for (const p of [host,guest]) assert.ok(await p.evaluate(() => {
    const el = document.getElementById("onlineRoom");
    return el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth + 1;
  }));
  await g("RoomShow").click();
  await h("RoomShow").click();
  console.log("Preview consumed no seat or socket. Host consent and two viewports passed");
  await h("Ready").click(); await g("Ready").click();
  for (const p of [host,guest]) await p.waitForFunction(() => __sttr.onlinePhase() === "live" && __sttr.online()?.tick > 100);
  await writeFile(join(out,"locator.txt"),url);
  console.log("Two isolated clients reached the race");
}
async function direct() {
  const manual = mode === "lan", cancel = mode === "cancel";
  const host = await client({ width:1280, height:850 }, INVITE_ORIGIN + "/", true), h = net(host);
  await h("Tab").click();
  await h("Bots").check();
  await h("Three").check();
  let guest, g;
  if (manual) {
    guest = await client({ width:390, height:844 }, INVITE_ORIGIN + "/", false);
    g = net(guest);
    await g("Tab").click();
    for (const page of [host,guest]) {
      const p = net(page);
      // Once the build is loaded, refuse HTTP and WS. Do not use STUN.
      await page.route("**/*", route => route.abort());
      await p("Manual").click();
      assert.equal(await p("Stun").isChecked(),false);
    }
    const paste = async (from,to) => {
      await from("Out").waitFor({state:"visible"});
      const text = await from("Out").inputValue();
      await to("In").evaluate((el,v) => { el.value=v; el.dispatchEvent(new Event("input")); },text);
    };
    await h("Create").click();
    await paste(h,g);
    await g("Join").click();
    await paste(g,h);
    await h("Accept").click();
  } else {
    await h("Stun").uncheck();
    await h("Manual").click();
    await h("Manual").click();
    assert.equal(await h("Stun").isChecked(),false);
    await h("DuelCreate").click();
    await h("DuelCopy").waitFor({state:"visible", timeout:18000});
    await h("DuelCopy").click();
    const url = await h("DuelLink").inputValue();
    assert.ok(url.startsWith(INVITE_ORIGIN + "/#duel=") && /^#duel=[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}$/.test(new URL(url).hash));
    assert.equal(new URL(url).search,"");
    assert.deepEqual(await host.evaluate(() => inviteTest.ice),[]);
    await h("DuelShare").click();
    assert.ok(await host.evaluate(() => inviteTest.shared === document.getElementById("onlineDuelLink").value));
    await h("DuelShow").click();
    await h("DuelQR").waitFor({state:"visible"});
    await h("DuelQR").screenshot({path:join(out,"duel-qr.png")});
    await writeFile(join(out,"digest.txt"),createHash("sha256").update(url).digest("hex"));
    // Never attach a URL, signaling message or network address to a test log.
    guest = await client({ width:390, height:844 }, url, false).catch(() => { throw Error("Guest did not load"); });
    g = net(guest);
    await g("DuelJoin").waitFor({state:"visible",timeout:8000});
    assert.ok(guest.url() === INVITE_ORIGIN + "/");
    assert.equal(guest.openings.length,0);
    assert.deepEqual(await guest.evaluate(() => inviteTest.ice),[]);
    await g("DuelStun").uncheck();
    await guest.screenshot({path:join(out,"duel-preview.png")});
    if (cancel) {
      await h("Leave").click();
      await h("Room").waitFor({state:"hidden"});
      await guest.waitForTimeout(300);
    }
    await g("DuelJoin").click();
    if (cancel) {
      await guest.waitForFunction(() => document.getElementById("onlineStatus").hasAttribute("data-error"),null,{timeout:15000});
      for (const p of [host,guest]) assert.deepEqual(await p.evaluate(() => inviteTest.ice),[]);
      assert.equal(await h("DuelQR").getAttribute("width"),"0");
      assert.ok(!(await h("DuelLink").inputValue()));
      console.log("Cancelled invite was rejected without gathering ICE");
      return;
    }
  }
  for (const page of [host,guest]) {
    await page.waitForFunction(() => __sttr.online()?.cars === 4,null,{timeout:28000});
    assert.deepEqual(page.openings,manual ? [] : [true]);
    assert.deepEqual(await page.evaluate(() => inviteTest.ice),[0]);
    assert.equal(await net(page)("Distance").textContent(),"3 laps");
    assert.ok(!(await net(page)("DuelLink").inputValue()));
    assert.ok(await net(page)("DuelQR").isHidden());
  }
  await guest.screenshot({path:join(out,mode+"-grid.png")});
  await h("Ready").click();
  await g("Ready").click();
  for (const page of [host,guest]) await page.waitForFunction(() => __sttr.onlinePhase() === "live" && __sttr.online()?.tick > 200);
  console.log(manual ? "Manual WebRTC, no HTTP transport, WS or STUN" : "One-time link, automatic exchange, no STUN");
  console.log("Real WebRTC data channel, two drivers, two AI, three laps reached live racing");
}
try {
  if (mode === "room") await room();
  else await direct();
  assert.deepEqual(errors,[]);
} finally {
  await browser.close();
  await hub.close();
}
