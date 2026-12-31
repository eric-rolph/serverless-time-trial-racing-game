import { describe, expect, it } from "vitest";
import { CAR } from "../public/js/car-data.js";
import { REV_SCALE, shownRpm } from "../public/js/rev-display.js";

describe("rev counter", () => {
  it("reads like the real cars: the limiter at 12,000, the upshift between 11,100 and 11,600", () => {
    expect(shownRpm(CAR.redlineRpm)).toBe(12000);
    expect(shownRpm(CAR.shiftUpRpm)).toBeGreaterThanOrEqual(11100);
    expect(shownRpm(7250)).toBe(11600);
    expect(shownRpm(900)).toBe(1440);
  });
  it("puts the gears where the 2026 laps have them", () => {
    // km/h per 1,000 shown rpm, first and eighth gear; the laps: 8.8 and 29.1.
    const perThousand = ratio => 3.6 * 2 * Math.PI * CAR.wheelRadius * 1000 / (60 * ratio * REV_SCALE);
    expect(perThousand(CAR.gears[0])).toBeCloseTo(9.0, 1);
    expect(perThousand(CAR.gears[7])).toBeCloseTo(30.0, 1);
  });
});
