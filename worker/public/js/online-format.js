import { TICK_RATE } from "./sim.js";

// A race fixes both its control format and lap count. Revisions 3 and 4
// remain available to the reader for earlier one- and three-lap reviews.
export const RACE_REVISION = 5, THREE_LAP_REVISION = 6;
export const raceLaps = revision => revision === 4 || revision === THREE_LAP_REVISION ? 3 : 1;
export const raceTicks = revision => 180 * TICK_RATE * raceLaps(revision);
export const hasSteeringAids = revision => revision === RACE_REVISION || revision === THREE_LAP_REVISION;
export const hasPedalAids = revision => revision === 3 || revision === 4 || hasSteeringAids(revision);
