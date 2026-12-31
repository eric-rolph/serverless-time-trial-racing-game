// LAPLOG 3 and the live controls (docs/CONTRACTS.md sections 2, 3 and 8): the
// shared codec, the referee's parser, and the referee replaying a lap in which
// the driver changed settings from the wheel.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CONTROL, STOCK3, controlFlag, flagsValid, readSetup3, setupUsesControls, validSetup3, writeSetup3 } from "../public/js/car-setup.js";
import { guideLap } from "../public/js/guide-lap.js";
import { buildLapLog } from "../public/js/lap.js";
import { PaceBook } from "../public/js/pace.js";
import { Sim, STATUS } from "../public/js/sim.js";
import { fnv1a64, parseTrack } from "../public/js/track.js";
import { parseLapLog } from "../src/protocol";
import { replayLap, resetReplayCache } from "../src/replay";
import { flatOval } from "../../tools/car_table.mjs";

const bytes = path => Uint8Array.from(readFileSync(new URL("../../assets/" + path, import.meta.url)));
const module = new WebAssembly.Module(bytes("practice/ar01.wasm"));
const FEATURE_CONTROLS = 1;

/** The same circuit as version 3, with a surface chunk that carries these feature bits. */
function asVersion3(v2, features) {
  const out = new Uint8Array(v2.length + 16), dv = new DataView(out.buffer);
  out.set(v2);
  dv.setUint16(4, 3, true);
  dv.setUint32(v2.length, 0x31465253, true); // "SRF1"
  dv.setUint32(v2.length + 4, 8, true);
  dv.setUint16(v2.length + 8, 1, true);      // format
  dv.setUint16(v2.length + 10, 0, true);     // materials table edition
  dv.setUint32(v2.length + 12, features, true);
  return out;
}

const oval = flatOval(500, 70, 16);
const withControls = asVersion3(oval, FEATURE_CONTROLS);
// The guide reads the centre line of the version 2 file and drives on the bytes given.
const guideTrack = trackBytes => ({ ...parseTrack(oval.buffer.slice(oval.byteOffset, oval.byteOffset + oval.byteLength)), bytes: trackBytes });
const setup = { ...STOCK3, wing: 1, bias: 1, migration: 2, diffEntry: -1, diffMid: 1, diffExit: 2, recovery: -3, deploy: 2 };
const tiny = (s, flags = 0) => buildLapLog(oval, [{ steer: 4, throttle: 300, brake: 0, flags }], 19n, 1, s);

describe("LAPLOG 3", () => {
  it("keeps twelve setup bytes and refuses what is out of range", () => {
    const view = new DataView(new ArrayBuffer(12));
    writeSetup3(view, 0, setup);
    expect(readSetup3(view, 0)).toEqual(setup);
    expect(validSetup3({ wing: 0, bias: 0, gearing: 0 })).toBe(false);
    for (const bad of [{ deploy: 3 }, { migration: -4 }, { pressureFront: 9 }, { pressureRear: -1 }, { bias: 5 }, { diffMid: 1.5 }]) {
      expect(() => writeSetup3(view, 0, { ...setup, ...bad })).toThrow();
    }
    view.setUint8(11, 1);
    expect(() => readSetup3(view, 0)).toThrow();
  });

  it("is parsed by the referee with its setup, and only version 3 may carry control commands", () => {
    const raw = tiny(setup, controlFlag(CONTROL.DEPLOY, true));
    expect(raw.length).toBe(20 + 8 + 12 + 12);
    expect(parseLapLog(raw)).toMatchObject({ version: 3, setup, usesControls: true, finalStateHash: 19n, claimedLapTicks: 1 });
    expect(parseLapLog(tiny({ ...STOCK3, wing: 2 }))).toMatchObject({ version: 3, usesControls: false });
    expect(parseLapLog(tiny(STOCK3, controlFlag(CONTROL.BRAKE_BALANCE)))).toMatchObject({ usesControls: true });
    expect(parseLapLog(tiny({ wing: 1, bias: 0, gearing: 0 }))).toMatchObject({ version: 2 });
    // Versions 1 and 2 keep their five flag bits.
    expect(() => parseLapLog(tiny(null, controlFlag(CONTROL.DEPLOY)))).toThrow(/reserved/);
    expect(() => parseLapLog(tiny({ wing: 1, bias: 0, gearing: 0 }, controlFlag(CONTROL.DEPLOY)))).toThrow(/reserved/);
    // Version 3: controls 1 to 7, no direction without a control, nothing in the other bits.
    for (const flags of [controlFlag(8), controlFlag(15, true), 0x1000, 0x0020, 0x2000, 0x8000]) {
      expect(flagsValid(flags, 3)).toBe(false);
      expect(() => parseLapLog(tiny(STOCK3, flags))).toThrow(/reserved/);
    }
    for (let which = 1; which <= 7; which++) expect(flagsValid(0x1f | controlFlag(which, which % 2 === 0), 3)).toBe(true);
    const broken = tiny(setup);
    broken[28 + 10] = 3; // deployment mode beyond its limit
    expect(() => parseLapLog(broken)).toThrow(/setup/);
    broken[28 + 10] = 2; broken[28 + 3] = 9; // a pressure beyond eight steps
    expect(() => parseLapLog(broken)).toThrow(/setup/);
    broken[28 + 3] = 255; // one step below the circuit's minimum (-1)
    expect(() => parseLapLog(broken)).toThrow(/setup/);
  });
});

describe("live controls in the kernel and the referee", () => {
  it("counts the driver's settings as controls, and not wing, balance, gearing or tyre pressures", () => {
    for (const key of ["wing", "bias", "gearing", "pressureFront", "pressureRear"]) expect(setupUsesControls({ ...STOCK3, [key]: 1 })).toBe(false);
    for (const key of ["migration", "diffEntry", "diffMid", "diffExit", "recovery", "deploy"]) expect(setupUsesControls({ ...STOCK3, [key]: 1 })).toBe(true);
    // Pressures belong to the tyre's feature: a lap with them stands on a circuit without live controls.
    expect(parseLapLog(tiny({ ...STOCK3, pressureFront: 1 }))).toMatchObject({ version: 3, usesControls: false });
  });

  it("steps a control once per command and reports where it stands", async () => {
    const sim = await Sim.instantiate(module);
    sim.loadTrack(withControls);
    expect(sim.features()).toBe(FEATURE_CONTROLS);
    sim.setSetup(setup);
    expect([1, 2, 3, 4, 5, 6, 7].map(which => sim.control(which))).toEqual([1, 2, -1, 1, 2, -3, 2]);
    for (let i = 0; i < 5; i++) sim.step(0, 0, 0, controlFlag(CONTROL.BRAKE_BALANCE)); // held: one step
    sim.step(0, 0, 0, 0);
    sim.step(0, 0, 0, controlFlag(CONTROL.RECOVERY));
    expect([sim.control(CONTROL.BRAKE_BALANCE), sim.control(CONTROL.RECOVERY)]).toEqual([2, -2]);
    sim.loadTrack(oval);
    expect(sim.features()).toBe(0);
    expect(() => sim.setSetup(setup)).toThrow();
    sim.setSetup({ ...STOCK3, wing: 1, bias: 1 });
    sim.step(0, 0, 0, controlFlag(CONTROL.BRAKE_BALANCE));
    expect(sim.control(CONTROL.BRAKE_BALANCE)).toBe(1);
  });

  it("replays a lap with a version 3 setup and commands from the wheel, and refuses it on a track without them", async () => {
    resetReplayCache();
    const sim = await Sim.instantiate(module);
    const track = guideTrack(withControls);
    const lap = await guideLap(sim, track, { setup, background: true, colliders: [] });
    const guided = parseLapLog(lap);
    expect(guided).toMatchObject({ version: 3, setup, usesControls: true });
    expect(replayLap(module, withControls, guided, lap)).toMatchObject({ ok: true, lapTicks: guided.claimedLapTicks });

    // The same pedals, with the driver working the three settings that change nothing in the car yet.
    const n = guided.tickCount, ticks = [];
    sim.loadTrack(withControls);
    sim.setSetup(setup);
    let status = 0;
    for (let i = 0; i < n; i++) {
      let flags = guided.flags[i];
      if (i % 400 === 200) flags |= controlFlag([CONTROL.BRAKE_MIGRATION, CONTROL.RECOVERY, CONTROL.DEPLOY][(i / 400 | 0) % 3], (i / 1200 | 0) % 2 === 0);
      ticks.push({ steer: guided.steer[i], throttle: guided.throttle[i], brake: guided.brake[i], flags });
      status |= sim.step(guided.steer[i], guided.throttle[i], guided.brake[i], flags);
    }
    expect(status & STATUS.LAP_COMPLETE).toBeTruthy();
    expect(sim.stateHash()).not.toBe(guided.finalStateHash); // the hash knows where the controls stand
    const worked = buildLapLog(withControls, ticks, sim.stateHash(), sim.lapTimeTicks(), setup);
    const parsed = parseLapLog(worked);
    expect(replayLap(module, withControls, parsed, worked)).toMatchObject({ ok: true, lapTicks: guided.claimedLapTicks });

    // It can be kept as a ghost and looked at again.
    const buffer = withControls.buffer.slice(withControls.byteOffset, withControls.byteOffset + withControls.byteLength);
    const ghost = await new PaceBook("", buffer).replay(worked, fnv1a64(withControls), { module, background: true, tape: false });
    expect(ghost).toMatchObject({ lapTicks: guided.claimedLapTicks, finalHash: parsed.finalStateHash });

    // One setup byte changed after the fact: not the lap that was driven.
    const forged = worked.slice();
    forged[forged.length - 12 - 12 + 1]++; // brake balance
    expect(replayLap(module, withControls, parseLapLog(forged), forged).ok).toBe(false);
    // On the version 2 twin and on version 3 without the feature the log is refused before a tick is run.
    resetReplayCache();
    expect(replayLap(module, oval, parsed, worked)).toMatchObject({ ok: false, reason: "sim_error" });
    resetReplayCache();
    expect(replayLap(module, asVersion3(oval, 0), parsed, worked)).toMatchObject({ ok: false, reason: "sim_error" });
  });

  it("accepts a version 3 log that uses no control on a version 2 circuit", async () => {
    resetReplayCache();
    const sim = await Sim.instantiate(module);
    const plain = { ...STOCK3, wing: -1, gearing: 1 };
    const lap = await guideLap(sim, guideTrack(oval), { setup: plain, background: true, colliders: [] });
    const parsed = parseLapLog(lap);
    expect(parsed).toMatchObject({ version: 3, usesControls: false });
    expect(replayLap(module, oval, parsed, lap).ok).toBe(true);
    // A ghost replays it too.
    const book = new PaceBook("", oval.buffer.slice(oval.byteOffset, oval.byteOffset + oval.byteLength));
    const ghost = await book.replay(lap, fnv1a64(oval), { module, background: true, tape: false });
    expect(ghost.setup).toEqual(plain);
    expect(ghost.finalHash).toBe(parsed.finalStateHash);
    // And it is the lap the version 2 setup makes: same car, same hash.
    const two = await guideLap(sim, guideTrack(oval), { setup: { wing: -1, bias: 0, gearing: 1 }, background: true, colliders: [] });
    expect(parseLapLog(two).finalStateHash).toBe(parsed.finalStateHash);
  });
});
