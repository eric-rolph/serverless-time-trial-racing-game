import { TICK_RATE } from "./sim.js";

// A race fixes both its control format and lap count. Revisions 3 and 4
// remain available to the reader for earlier one- and three-lap reviews.
// Revisions 7 and 8 support 2–8 human drivers through a tick-ordering room hub.
export const RACE_REVISION = 5, THREE_LAP_REVISION = 6;
export const MULTI_REVISION = 7, MULTI_THREE_LAP_REVISION = 8;
export const isMultiRevision = revision => revision === MULTI_REVISION || revision === MULTI_THREE_LAP_REVISION;
export const raceLaps = revision =>
  revision === 4 || revision === THREE_LAP_REVISION || revision === MULTI_THREE_LAP_REVISION ? 3 : 1;
export const raceTicks = revision => 180 * TICK_RATE * raceLaps(revision);
export const hasSteeringAids = revision =>
  revision === RACE_REVISION || revision === THREE_LAP_REVISION || isMultiRevision(revision);
export const hasPedalAids = revision => revision === 3 || revision === 4 || hasSteeringAids(revision);
