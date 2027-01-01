import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { Bindings } from "../public/js/bindings.js";
import { createNormalizedPadState } from "../public/js/gamepad-profiles.js";
import { Input } from "../public/js/input.js";
import { PitLaneManager } from "../public/js/pit-lane.js";

// Exercise the application's key and pad routing with no renderer or race clock.
// The radio is off so the actual manager receives orders via the local fallback.
const app = readFileSync(new URL("../public/js/app.js", import.meta.url), "utf8");
const body = name => new RegExp("function " + name + "\\([^]*?\\n\\}").exec(app)[0];
const commands = app.slice(app.indexOf("const BOX_COMP_NAMES =")).match(/^[^]*?\n\}\);/)[0];
function controls(options = {}) {
  const pad = { id: "Xbox", mapping: "standard", axes: [0, 0, 0, 0],
    buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) };
  const input = Object.assign(Object.create(Input.prototype), {
    bindings: new Bindings(), kbAssist: {}, drivenAt: performance.now(), _uiPad: createNormalizedPadState(),
    gamepads: () => [pad], activeHandheldPad: () => pad,
  });
  const pitMgr = new PitLaneManager({ speedLimitKmh: 80 }, { serviceEnabled: true, nextCompound: "M" });
  let keyboard, now = 0;
  const togglePitMfd = vi.fn(), setStatus = vi.fn();
  const context = {
    input, pitMgr, togglePitMfd, setStatus, ambience: { userData: { pitLane: pitMgr.pitLane } },
    addEventListener: (_, listener) => { keyboard = listener; }, performance: { now: () => now },
    document: { body: { classList: { contains: () => false } } }, $: () => ({}),
    viewer: false, raceReplayViewer: false, started: true, drill: false, online: null,
    aiRace: { totalLaps: 5 }, isLiveAiRace: () => true, wet: false, lighting: { wetness: 0 }, balanceTest: false, practice: false,
    menu: {}, config: {}, turnsDialog: {}, gridPause: {}, restartPage: {}, fromShelf: (_race, kind) => kind, finishFilm: false, checkeredPendingOpen: false,
    graphicsLost: false, preparing: false, padPages: [], isOpen: () => false, syncPadLegend() {},
    queryEngineer: () => null, engineer: {}, syncPitMfdUI() {}, plannedWork: {}, ...options,
  };
  const helpers = ["pitServiceAllowed", "canPlanStop", "pitCommitted", "canSelectCompound",
    "plannedPitCompound", "setPitStrategy", "pollGamepadUI"].map(body).join("\n");
  const poll = new Function(...Object.keys(context),
    "let glancePadYaw, _lastBoxKeyMs = -Infinity, _prevPad = {};\n" + helpers + "\n" + commands + "\nreturn pollGamepadUI;")(...Object.values(context));
  const key = (code, flags) => keyboard({ code, target: {}, preventDefault() {}, ...flags });
  const press = (down, up = 0) => {
    pad.buttons[13].pressed = down;
    pad.axes[3] = -up;
    input.drivenAt = performance.now();
    poll();
  };
  const page = down => { pad.buttons[15].pressed = down; input.drivenAt = performance.now(); poll(); };
  return { page, pitMgr, input, togglePitMfd, setStatus, key, press, advance: ms => { now += ms; } };
}

describe("Pit controls on track", () => {
  it("turns the page of the wheel's display with its key and its pad button, once per press, wherever they lie", () => {
    const cycleMfdPage = vi.fn(), { input, key, page } = controls({ cycleMfdPage, audio: { start() {} } });
    key("KeyN");
    key("KeyN", { repeat: true });
    expect(cycleMfdPage).toHaveBeenCalledTimes(1);
    page(true); page(true);
    expect(cycleMfdPage).toHaveBeenCalledTimes(2);
    page(false);
    input.bindings.set("keys", "page", 0, "Numpad0");
    key("KeyN");
    expect(cycleMfdPage).toHaveBeenCalledTimes(2);
    key("Numpad0");
    page(true);
    expect(cycleMfdPage).toHaveBeenCalledTimes(4);
  });
  it.each([false, true])("keeps limiter independent of stop and compound, manual mode %s", manual => {
    const { pitMgr, key, press, advance, togglePitMfd } = controls();
    pitMgr.setManualLimiterMode(manual);
    press(true);
    press(true);
    expect(pitMgr).toMatchObject({ limiterActive: true, boxRequested: false, nextCompound: "M" });
    press(false);
    key("KeyK");
    key("KeyK", { repeat: true });
    expect(pitMgr.limiterActive).toBe(false);
    key("KeyP");
    expect(togglePitMfd).toHaveBeenCalledOnce();
    press(false, 1);
    press(false, 1);
    expect(pitMgr).toMatchObject({ limiterActive: false, boxRequested: true, nextCompound: "M" });
    press(false);
    press(true);
    expect(pitMgr).toMatchObject({ limiterActive: true, boxRequested: true, nextCompound: "M" });
    press(false);
    key("KeyP", { shiftKey: true });
    key("KeyY", { repeat: true });
    expect(pitMgr.nextCompound).toBe("H");
    expect(togglePitMfd).toHaveBeenCalledOnce();
    advance(3500);
    key("KeyY");
    expect(pitMgr).toMatchObject({ limiterActive: true, boxRequested: false, nextCompound: "H" });
  });

  it("respects swapped bindings, an active automatic limit and committed service", () => {
    const { pitMgr, input, key, press, setStatus } = controls();
    input.bindings.set("keys", "pitRequest", 0, "KeyK");
    input.bindings.set("pad", "pitRequest", 0, "dpadDown");
    key("KeyY");
    expect(pitMgr).toMatchObject({ manualLimiterOn: true, boxRequested: false });
    press(true);
    expect(pitMgr).toMatchObject({ manualLimiterOn: true, boxRequested: true });
    key("KeyK");
    expect(pitMgr.nextCompound).toBe("H");
    pitMgr.onPitAsphalt = pitMgr.autoLimiter = true;
    press(false, 1);
    expect(pitMgr).toMatchObject({ limiterActive: true, manualLimiterOn: false });
    expect(setStatus).toHaveBeenLastCalledWith("Automatic pit limiter active");
    press(true);
    key("KeyK");
    expect(pitMgr).toMatchObject({ boxRequested: true, nextCompound: "H" });
  });

  it("keeps a remapped keyboard action ahead of page shortcuts while retaining plain P", () => {
    const { pitMgr, input, key, togglePitMfd } = controls();
    input.bindings.set("keys", "pitRequest", 0, "F3");
    key("F3");
    expect(pitMgr.boxRequested).toBe(true);
    input.bindings.set("keys", "limiter", 0, "Digit1");
    key("Digit1");
    expect(pitMgr.limiterActive).toBe(true);
    key("KeyP");
    expect(togglePitMfd).toHaveBeenCalledOnce();
  });

  it.each([{ drill: true }, { online: { race: true } }, { gridPause: { open: true } }])(
    "ignores both shortcuts when unavailable %o", options => {
      const { pitMgr, key, press } = controls({ ...options, padMenu: { move() {} } });
      key("KeyY");
      key("KeyK");
      press(true);
      press(false, 1);
      expect(pitMgr).toMatchObject({ limiterActive: false, boxRequested: false, nextCompound: "M" });
    });
});
