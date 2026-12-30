import { describe, expect, it } from "vitest";
import { createCockpitDisplay, DISPLAY_PAGES } from "../public/js/cockpit-display.js";

// Records every text with its size and every box, as the display draws them
function screen() {
  const cv = { width: 512, height: 256 }, seen = { text: [], boxes: [] };
  let size = 0;
  const ctx = { fillStyle: "", textAlign: "", textBaseline: "", set font(f) { size = Number(/(\d+)px/.exec(f)[1]); },
    fillRect(x, y, w, h) { seen.boxes.push([x, y, w, h]); }, fillText(text, x, y, room) { seen.text.push({ text, size, x, y, room, align: ctx.textAlign }); } };
  const display = createCockpitDisplay({ cv, ctx });
  let t = 1;
  const base = { mfdPage: 0, brakeBias: 58, ersMode: "BAL", ersSoc: .64, compound: "soft", tireTemps: [92, 91, 97, 96], tireCoreC: [88, 87, 93, 92],
    tireGrip: [1, 1, .95, .95], tireWear: [.1, .12, .3, .31], flatSpots: [0, 0, 0, 0], brakeTempC: [640, 630, 420, 415], lapTimeMs: 32220,
    ersFlow: 0, harvestedJ: 2.41e6, damageZones: { engine: 0 } };
  const at = (extra = {}, dt = .1) => {
    seen.text.length = seen.boxes.length = 0;
    t += dt;
    display.draw(5200, 40, 3, 0, 1, 0, t, "km/h", false, false, false, { ...base, ...extra });
    return seen.text.map(line => line.text);
  };
  return { display, seen, at, settle(extra) { at(extra); at(extra, .4); at(extra, .4); at(extra, .4); } };
}
const race = { racePos: 4, raceGapAhead: 1.234, raceGapBehind: .87, aheadCode: "LUN", behindCode: "ORO", lap: 3, laps: 12, lastMs: 83450, bestMs: 82900 };

describe("the display on the steering wheel", () => {
  it("has six pages, each with the gear, and nothing smaller than can be read from the seat", () => {
    expect(DISPLAY_PAGES).toEqual(["DRIVE", "TYRES", "ENERGY", "BRAKES", "RACE", "DAMAGE"]);
    const { at, seen, settle } = screen();
    for (const more of [{}, race]) for (let page = 0; page < 6; page++) {
      settle({ ...more, mfdPage: page });
      expect(at({ ...more, mfdPage: page, tireTemps: [93, 91, 97, 96], ersSoc: .5, brakeTempC: [650, 630, 420, 415], lapTimeMs: 40220, damageZones: { engine: .2 } })).toContain("3");
      for (const { text, size, x, y, room, align } of seen.text) {
        // 256 points are some 78 lines of a 1080 screen: capitals of 30 points are 6 lines high, of 34 points 7
        expect(size, text).toBeGreaterThanOrEqual(text === "SOFT" ? 30 : 34);
        const left = align === "left" ? x : align === "right" ? x - room : x - room / 2;
        expect(left, text).toBeGreaterThanOrEqual(0);
        expect(left + room, text).toBeLessThanOrEqual(512);
        expect(y - size * .36, text).toBeGreaterThanOrEqual(0);
        expect(y + size * .36, text).toBeLessThanOrEqual(256);
      }
      for (const [x, y, w, h] of seen.boxes) { expect(x).toBeGreaterThanOrEqual(0); expect(y).toBeGreaterThanOrEqual(0); expect(x + w).toBeLessThanOrEqual(512); expect(y + h).toBeLessThanOrEqual(256); }
    }
  });

  it("shows what the simulation says, and a dash where it says nothing", () => {
    const { at, settle } = screen();
    settle({ mfdPage: 2 });
    expect(at({ mfdPage: 2, ersFlow: 1, ersMode: "OTS", ersSoc: .5 })).not.toContain("350"); // the boost flash stands before it
    settle({ mfdPage: 2, ersFlow: 1, ersMode: "OTS" });
    expect(at({ mfdPage: 2, ersFlow: 1, ersMode: "OTS", ersSoc: .5 })).toEqual(expect.arrayContaining(["50%", "PUSH", "-350", "2.41 MJ"]));
    expect(at({ mfdPage: 2, ersFlow: -.5, ersMode: "HARV" })).toEqual(expect.arrayContaining(["BRAKING", "+180"]));
    expect(at({ mfdPage: 2, ersFlow: null, harvestedJ: null, ersSoc: null }).filter(s => s === "—")).toHaveLength(3);
    settle({ mfdPage: 4 });
    expect(at({ mfdPage: 4, ...race })).toEqual(expect.arrayContaining(["P4", "3/12", "LUN", "-1.23", "ORO", "+0.87", "1:23.45"]));
    expect(at({ mfdPage: 4, ...race, gapUnit: "m", raceGapAhead: 34.2 })).toContain("-34m");
    expect(at({ mfdPage: 4, bestMs: null, lastMs: null }).filter(s => s === "-:--.--")).toHaveLength(2);
    settle({ mfdPage: 1, tireWear: null });
    expect(at({ mfdPage: 1, tireWear: null, tireTemps: [80, 91, 97, 96] }).filter(s => s === "—")).toHaveLength(4);
  });

  it("flashes a change for a second with the gear beside it, then shows the page again", () => {
    const { at, settle, display } = screen();
    settle();
    expect(at({ pitLimiter: true })).toEqual(["PIT LIMIT", "ON", "3"]);
    expect(at({ pitLimiter: true }, .45)).not.toContain("5200");
    expect(at({ pitLimiter: true }, .3)).not.toContain("0:32.22");
    expect(at({ pitLimiter: true }, .3)).toContain("0:32.22");
    for (const [change, label, value] of [[{ mfdPage: 3 }, "PAGE 4/6", "BRAKES"], [{ drs: true }, "WINGS", "OPEN"], [{ ersMode: "OTS" }, "BOOST", "ON"],
      [{ brakeBias: 59 }, "BALANCE", "59.0"], [{ compound: "hard" }, "TYRES", "HARD"]]) {
      settle();
      expect(at(change).slice(0, 2)).toEqual([label, value]);
    }
    settle();
    display.show("RADIO", "GAPS", "info");
    expect(at()).toEqual(["RADIO", "GAPS", "3"]);
  });

  it("confirms settings of car, help, screen and seat, but not the first look, a jump in time or a shift under boost", () => {
    const { at, settle } = screen(), settings = { aero: 0, ratio: 0, tc: true, abs: true, gears: true, screen: 0, seatMm: 0, mirror: false, stop: "" };
    expect(at({ settings })).not.toContain("AERO");
    settle({ settings });
    for (const [change, label, value] of [[{ aero: 2 }, "AERO", "+2"], [{ ratio: -1 }, "RATIO", "-1"], [{ tc: false }, "TRACTION", "OFF"], [{ abs: false }, "ABS", "OFF"], [{ gears: false }, "GEARS", "OWN"],
      [{ screen: 1 }, "SCREEN", "WHEEL"], [{ seatMm: 5 }, "SEAT", "+5"], [{ mirror: true }, "MIRROR", "ON"], [{ stop: "medium" }, "BOX", "MEDIUM"]]) {
      expect(at({ settings: { ...settings, ...change } }).slice(0, 2)).toEqual([label, value]);
      at({ settings }); settle({ settings });
    }
    expect(at({ settings, mfdPage: 2, pitLimiter: true }, 5)).not.toContain("PIT LIMIT"); // a restart or a search in a recording
    settle({ settings });
    settle({ settings, ersMode: "OTS" });
    at({ settings, ersMode: "BAL" });
    expect(at({ settings, ersMode: "OTS" })).not.toContain("ON");
  });

  it("goes to its first page for the start, and draws nothing while nothing on the page changes", () => {
    const { at, settle, display } = screen();
    settle({ mfdPage: 5 });
    expect(at({ mfdPage: 5, launchMode: true, launchOk: true })).toContain("REVS OK");
    settle({ mfdPage: 5 });
    const drawn = display.tex.version;
    expect(at({ mfdPage: 5, tireTemps: [50, 50, 50, 50], lapTimeMs: 50000, brakeTempC: [80, 80, 80, 80] })).toEqual([]);
    expect(display.tex.version).toBe(drawn);
    expect(createCockpitDisplay(null)).toBeNull();
  });
});
