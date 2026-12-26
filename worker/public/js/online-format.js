import { TICK_RATE } from "./sim.js";

// Revision 3 remains the default on the wire and in exported one-lap
// reviews. Revision 4 always means three laps. Neither peer can supply
// an arbitrary race duration or a size for the input buffer.
export const RACE_REVISION = 3, THREE_LAP_REVISION = 4;
export const raceLaps = revision => revision === THREE_LAP_REVISION ? 3 : 1;
export const raceTicks = revision => 180 * TICK_RATE * raceLaps(revision);
export const hasPedalAids = revision => revision === RACE_REVISION || revision === THREE_LAP_REVISION;
