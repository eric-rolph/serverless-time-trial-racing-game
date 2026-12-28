import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { TestDriver } from "../../tools/car_table.mjs";
import { WheelContact } from "../public/js/wheel-contact.js";
import { RaceEngineerDirector } from "../public/js/race-engineer.js";
import { RadioRecordings } from "../public/js/radio-recordings.js";

function tyreQuery() {
  const engineer = new RaceEngineerDirector({ enabled: true, voiceEnabled: false });
  const library = new RadioRecordings();
  let t = 10;
  return (contact, tick, flags) => {
    const ev = engineer.query("tires", {
      frontTireTemp: 86, rearTireTemp: 82, tireWear: .15, compound: "M", frontWingDamage: .1,
      flatSpots: tick === contact.tick ? contact.flat : null, partFlags: flags,
    }, t += 5);
    // The full answer stays dynamic, including all the temperatures and wear.
    expect(library.select(ev, "full")).toBeNull();
    expect(ev.message).toContain("Mediums: 86 degrees front, 82 rear");
    expect(ev.message).toContain("85% left.");
    expect(ev.message).toContain("The front wing has a small knock.");
    return ev.message;
  };
}

describe("flat spots in tyre replies", () => {
  it.each([0, 1])("follows a real lockup and pit repair with wear set to %i", async wear => {
    const wasm = readFileSync(new URL("../../assets/practice/ar01.wasm", import.meta.url));
    const car = await TestDriver.create(new WebAssembly.Module(wasm));
    const contact = new WheelContact(), ask = tyreQuery();
    car.sim.setWear(wear);
    expect(car.reach(60)).toBe(true);
    for (let i = 0; i < 820; i++) contact.sample(car.step(0, 0, i < 610 ? 1 : 0), car.sim);
    const hash = car.sim.stateHash();
    const measured = Math.max(...[0, 1, 2, 3].map(i => car.sim.tireFlat(i)));
    expect(measured > .15).toBe(Boolean(wear));
    const reply = ask(contact, car.s.tick, car.sim.partFlags());
    if (wear) expect(reply).toContain("Both front tyres have flat spots.");
    else expect(reply).not.toContain("flat spot");
    expect(car.sim.stateHash()).toBe(hash);
    car.sim.pitRepair();
    contact.sample(car.step(0, 0, 0), car.sim);
    expect(ask(contact, car.s.tick, car.sim.partFlags())).not.toContain("flat spot");
  });

  it.each([0, 1, 2, 3])("only reports a current fitted tyre at corner %i, including at rest", wheel => {
    const contact = new WheelContact(), ask = tyreQuery();
    const state = { tick: 12, speed: 0, wheels: Array.from({ length: 4 }, () => ({ spin: 0 })) };
    const sample = severity => contact.sample(state, { tireFlat: i => i === wheel ? severity : 0 });
    sample(.15);
    expect(ask(contact, 12)).not.toContain("flat spot");
    sample(.16);
    expect(contact.activeFlat[wheel]).toBe(0);
    const corner = ["right front", "left front", "right rear", "left rear"][wheel];
    expect(ask(contact, 12)).toContain(`The ${corner} has a flat spot.`);
    expect(ask(contact, 12, 1 << (10 + wheel))).not.toContain("flat spot");
    expect(ask(contact, 13)).not.toContain("flat spot");
    sample(0);
    expect(ask(contact, 12)).not.toContain("flat spot");
    sample(.8);
    contact.reset();
    expect(ask(contact, 12)).not.toContain("flat spot");
  });

  it("uses explicit current readings instead of a stale scalar, even when all four are zero", () => {
    const e = new RaceEngineerDirector({ enabled: true, voiceEnabled: false });
    e.update(1, { flatSpot: .8, speed: 20 });
    const reply = (flatSpots, t) => e.query("tyres", { flatSpots }, t).message;
    expect(reply(undefined, 10)).toContain("One has a flat spot");
    expect(reply(null, 15)).not.toContain("flat spot");
    expect(reply([0, 0, 0, 0], 20)).not.toContain("flat spot");
    expect(reply([NaN, Infinity, .16, .4], 25)).toContain("Both rear tyres have flat spots.");
    expect(reply([.3, 0, 0, .3], 30)).toContain("2 tyres have flat spots.");
  });
});
