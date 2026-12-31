// What a rev counter shows (docs/DRIVING-NEXT.md section 11).
//
// The kernel's engine runs on a scale that ends at 7,500, while the cars it is modelled on turn 12,000. The gears
// agree with theirs when the kernel's figure is read in units of 1.6 rpm: 9.0 to 30.0 km/h per 1,000 rpm against 8.8
// to 29.1 in the fastest laps of 2026. So nothing in the physics changes; every place that prints engine speed as a
// number prints it through here. Bars, lights and thresholds work in shares of the range and need no change: the
// shift lights of 6,950 to 7,250 read 11,120 to 11,600, and the limiter at 7,500 reads 12,000.

export const REV_SCALE = 1.6;

/** Engine speed for a readout, to the nearest ten. `rpm` is the kernel's figure (Sim.rpm()). */
export const shownRpm = rpm => Math.round(rpm * REV_SCALE / 10) * 10;
