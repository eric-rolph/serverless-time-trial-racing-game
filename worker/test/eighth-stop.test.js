import { expect, it } from "vitest";
import { eighthStop } from "../../tools/eighth-stop.mjs";

it.each([false, true])("distinguishes a stopped wheel, wear and a flat after an eighth-gear run, wet=%s", async wet => {
  const full = await eighthStop(wet, "full");
  const guarded = await eighthStop(wet, "guard");
  const disabled = await eighthStop(wet, "wearOff");

  // Equal wear, gear logic and launch up to the first request for braking.
  expect(guarded.samples.atLift).toEqual(full.samples.atLift);
  expect(guarded.startKmh).toBe(full.startKmh);
  expect(full.startKmh).toBeGreaterThan(289);
  expect(full.peakPressure).toBeGreaterThan(.99);
  expect(full.guardTicks).toBe(0);
  expect(guarded.guardTicks).toBeGreaterThan(0);
  expect(guarded.metres).toBeLessThan(full.metres);
  expect(guarded.times.brakeToStop).toBeLessThan(full.times.brakeToStop);

  for (const [k, w] of full.wheels.entries()) {
    const other = guarded.wheels[k], fixed = disabled.wheels[k];
    expect(other.lockedTicks).toBe(0);
    expect(other.stoppedTicks).toBe(0);
    expect(other.flat).toBe(0);
    expect(fixed.wear).toBe(0);
    expect(fixed.flat).toBe(0);
    if (k < 2) {
      expect(w.firstLockS).toBeGreaterThan(0);
      expect(w.firstStoppedS).toBeGreaterThanOrEqual(w.firstLockS);
      expect(w.stoppedTicks).toBeGreaterThan(0);
      expect(fixed.stoppedTicks).toBeGreaterThan(0);
      expect(w.flat).toBeGreaterThan(w.wear);
      expect(w.wear).toBeGreaterThan(other.wear);
      expect(w.peakTreadC).toBeGreaterThan(other.peakTreadC);
      expect(w.peakBrakeC).toBeLessThan(other.peakBrakeC);
    } else {
      expect(w.wear).toBeGreaterThan(0);
      expect(w.flat).toBe(0);
      expect(w.stoppedTicks).toBe(0);
    }
  }
}, 30000);
