// The size of the car in one place, in the car's own frame: +X the driver's left, +Y up, +Z ahead, metres.
// Parts are tied to the axles or to the cockpit, never to a bare number, so that the car can be made longer here.

/** Front and rear axle (physics/src/vehicle.c: wheelbase_half). */
export const HUB_F = 1.30;
export const HUB_R = -1.30;
/** Middle of the wheels to the side (vehicle.c: track_half). */
export const HUB_X = 0.84;
/** The front wing hangs this far below the height its numbers were first written for (ar01_hero.py: FW_DROP). */
export const FW_DROP = 0.045;
/** Radius of the tyres (vehicle.c: wheel_radius). */
export const TYRE_R = 0.33;
/** Height of the road below the origin while the car stands still. */
export const ROAD_Y = -0.30;
/** The cockpit and everything in it stays here, whatever the length of the car. */
export const COCKPIT_Z = Object.freeze([-0.36, 0.80]);
/** The tail, for everything that follows it: mouth of the tailpipe, lamp in the end, upper rear corner of the endplates [x, y, z]. */
export const TAILPIPE = Object.freeze([0, 0.272, HUB_R - 0.395]);
export const TAIL_LAMP = Object.freeze([0, 0.13, HUB_R - 0.745]);
export const WING_TIP = Object.freeze([0.569, 0.695, HUB_R - 0.735]);
