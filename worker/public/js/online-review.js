// Private reviews are an input log, never a trusted result or an uploaded lap.
// Two controls every 25 ms, no SDP, network addresses, identities or positions.
// v1 fixes the dry stock setup, starting grid and deterministic AI rules.
import { RaceReplayRecorder } from "./replay.js";
import { MAX_CROSSINGS, ReviewPasses } from "./review-passes.js";
import { ReviewMotion } from "./online-motion.js";
import { RETIRE, validFlags } from "./online-pedals.js";
import { THREE_LAP_REVISION, hasPedalAids, hasSteeringAids, raceLaps, raceTicks } from "./online-format.js";
import { CLUB_REVISION } from "./club-driver.js";
import { TICK_RATE } from "./sim.js";
import { fnv1a64 } from "./world-colliders.js";

const GROUP = 10;
// Revisions 1–4 carry a byte of flags. Revisions 5 and 6 carry a little-endian uint16.
const commandBytes = revision => hasSteeringAids(revision) ? 8 : 7;
const KEY = "apex.online.review.v1", WEEK = 7 * 86400000;
const MAX_BYTES = 192 * 1024, MAX_MARKS = 32, MAX_AUTO = 96;
const byteLimit = revision => MAX_BYTES * raceLaps(revision);
const FAULTS = ["Track limits", "Missed checkpoint", "Invalid lap clock"];
const AUTO = ["Contact", "Off track", ...FAULTS];
const REASONS = ["Finish", "Dead heat", "Time limit", "Simulation error", "Retirement", "Void", ...FAULTS];
const bounded = (x, hi, lo = 0) => Number.isInteger(x) && x >= lo && x <= hi;
const metric = x => Math.min(999999, Math.max(0, Math.round(x || 0)));
const stamp = x => typeof x === "string" && /^[a-zA-Z0-9 .,:/_=|+-]{1,240}$/.test(x);
function check(ok, reason = "Invalid race review.") {
  if (!ok) throw Error(reason);
}
function fields(o, keys) {
  return !!o && typeof o === "object" && !Array.isArray(o) &&
    Object.keys(o).length === keys.length && keys.every(k => Object.hasOwn(o, k));
}

function encode(bytes) {
  let data = "";
  for (let i = 0; i < bytes.length; i += 8192)
    data += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(data);
}
function command(view, i, width) {
  return {
    steer: view.getInt16(i, true), throttle: view.getUint16(i + 2, true),
    brake: view.getUint16(i + 4, true), flags: width === 8 ? view.getUint16(i + 6, true) : view.getUint8(i + 6),
  };
}
function readPair(view, group, revision) {
  const width = commandBytes(revision), i = group * 2 * width;
  return [command(view, i, width), command(view, i + width, width)];
}
const retired = q => q.flags === RETIRE;
function markers(world, manual) {
  // Keep the end of a long sequence, where the deciding incident occurred.
  const events = (world.incidents ?? []).slice(-MAX_AUTO).map(({tick, kind, seats}) => ({tick, kind, seats: [...seats]}));
  return events.concat(manual).sort((a, b) => a.tick - b.tick);
}

export class OnlineTape {
  constructor(race) {
    this.world = race.world;
    this.width = commandBytes(this.world.revision);
    this.view = new DataView(new ArrayBuffer(raceTicks(this.world.revision) / GROUP * 2 * this.width));
    this.seat = race.seat;
    this.event = race.event;
    this.count = 0;
    this.checks = [];
    this.manual = [];
  }

  // Only called for a verified pair about to be consumed by the official world.
  record(pair) {
    const { tick } = this.world;
    let i = this.count * 2 * this.width;
    if (tick !== this.count * GROUP || i >= this.view.byteLength) return;
    if (tick && tick % TICK_RATE === 0) this.checks.push(this.world.stamp());
    ++this.count;
    for (const q of pair) {
      this.view.setInt16(i, q.steer, true);
      this.view.setUint16(i + 2, q.throttle, true);
      this.view.setUint16(i + 4, q.brake, true);
      if (this.width === 8) this.view.setUint16(i + 6, q.flags, true);
      else this.view.setUint8(i + 6, q.flags);
      i += this.width;
    }
  }

  mark() {
    const tick = this.world.tick;
    if (this.manual.length >= MAX_MARKS || this.manual.at(-1)?.tick === tick) return false;
    this.manual.push({ tick, kind: "Marked", seats: [this.seat] });
    return true;
  }

  finish(race) {
    const { tick, sims } = this.world;
    const result = race.phase === "done" ? race.result : null;
    // Retirement consumes controls but spends no physics tick. A disconnect
    // during confirmation keeps only the last simulated prefix.
    const groups = Math.ceil(tick / GROUP) + Number(result?.reason === "Retirement");
    if (!groups || this.count < groups || race.world !== this.world) return null;
    const bytes = new Uint8Array(this.view.buffer, 0, groups * 2 * this.width);
    return {
      v: this.world.revision ?? 1, ...(raceLaps(this.world.revision) === 3 ? { laps: 3 } : {}),
      seat: this.seat, event: this.event, cars: sims.length, tick,
      winner: result?.winner ?? -1, reason: result?.reason ?? "Void",
      delay: metric(race.delay), rtt: metric(race.rtt), stalls: metric(race.stalls), worstWait: metric(race.worstWait),
      checks: this.checks.slice(0, Math.floor((groups - 1) * GROUP / TICK_RATE)),
      stamp: this.world.stamp(), incidents: markers(this.world, this.manual),
      inputs: encode(bytes), checksum: fnv1a64(bytes).toString(16),
    };
  }
}

// Reject unknown metadata, extraneous groups and values the wire refuses.
// Recheck the physics separately before presenting an imported review.
function validate(log, event) {
  const long = raceLaps(log?.v) === 3;
  check(fields(log, ["v", ...(long ? ["laps"] : []), "seat", "event", "cars", "tick", "winner", "reason", "delay", "rtt", "stalls",
    "worstWait", "checks", "stamp", "incidents", "inputs", "checksum"]));
  check(log.v === 1 || hasPedalAids(log.v) || (log.v === CLUB_REVISION && log.cars === 4), "Unsupported race revision.");
  const end = raceTicks(log.v);
  check(!long || log.laps === 3);
  check(bounded(log.seat, 1) && [2, 4].includes(log.cars) && bounded(log.tick, end));
  check(typeof log.event === "string" && /^[a-zA-Z0-9._:-]{1,200}$/.test(log.event));
  check(log.event === event, "Open the same circuit and game version as the review.");
  check(bounded(log.winner, log.cars - 1, -1) && REASONS.includes(log.reason));
  check(bounded(log.delay, 500) && bounded(log.rtt, 450) && bounded(log.stalls, end / GROUP) && bounded(log.worstWait, 999999));
  const retiring = log.reason === "Retirement";
  if (log.reason === "Void") check(log.winner === -1);
  if (retiring) check(log.tick % GROUP === 0 && log.tick < end);
  const groups = Math.ceil(log.tick / GROUP) + Number(retiring);
  check(groups > 0 && stamp(log.stamp) && Array.isArray(log.checks) &&
    log.checks.length === Math.floor((groups - 1) * GROUP / TICK_RATE) && log.checks.every(stamp));
  check(Array.isArray(log.incidents) && log.incidents.length <= MAX_AUTO + MAX_MARKS);
  let marks = 0, last = 0, lastMark = -1;
  for (const item of log.incidents) {
    check(fields(item, ["tick", "kind", "seats"]) && bounded(item.tick, log.tick, last));
    const seats = item.seats;
    check(Array.isArray(seats) && seats.length === (item.kind === "Contact" ? 2 : 1) &&
      seats.every(i => bounded(i, log.cars - 1)) && seats[0] !== seats[1]);
    if (item.kind === "Marked") {
      check(++marks <= MAX_MARKS && seats[0] === log.seat && item.tick !== lastMark);
      lastMark = item.tick;
    } else check(AUTO.includes(item.kind));
    last = item.tick;
  }
  check(log.incidents.length - marks <= MAX_AUTO);
  const length = groups * 2 * commandBytes(log.v);
  check(typeof log.inputs === "string" && log.inputs.length === 4 * Math.ceil(length / 3));
  let data;
  try { data = atob(log.inputs); } catch { throw Error("Invalid race controls."); }
  check(data.length === length && btoa(data) === log.inputs);
  const bytes = new Uint8Array(data.length);
  for (let i = 0; i < data.length; ++i) bytes[i] = data.charCodeAt(i);
  // File corruption can change a control without changing the car (e.g. at
  // rest). This checksum is not a signature or an identity claim.
  check(log.checksum === fnv1a64(bytes).toString(16), "Review controls do not match the checksum.");
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < groups; ++i) {
    const pair = readPair(view, i, log.v);
    for (const q of pair)
      check(q.steer !== -32768 && validFlags(q.flags, q.steer, q.throttle, q.brake, log.v));
    const isFinalRetirement = retiring && i === groups - 1;
    check(pair.some(retired) === isFinalRetirement);
    if (isFinalRetirement) {
      const winner = pair.every(retired) ? -1 : retired(pair[0]) ? 1 : 0;
      check(log.winner === winner || (log.cars === 4 && log.winner === -1));
    }
  }
  return view;
}

function sameIncident(a, b) {
  return a.kind === b.kind && a.tick === b.tick && a.seats.join() === b.seats.join();
}

// The open race has already been replayed locally. Compare the actual control
// bytes and every claim checked by replayReview. Two unsigned files cannot
// establish identity or intent. Keep device timings and personal marks local.
export function compareReviews(open, other) {
  const a = validate(open, open.event), b = validate(other, other?.event);
  check(other.event === open.event && other.cars === open.cars && other.v === open.v,
    "Different circuit, grid or version.");
  check(other.seat !== open.seat, open.seat ? "Choose the host’s replay." : "Choose the guest’s replay.");
  const bytes = Math.min(a.byteLength, b.byteLength), width = commandBytes(open.v);
  for (let i = 0; i < bytes; i++) {
    if (a.getUint8(i) === b.getUint8(i)) continue;
    // Tick 10 still uses the first pair. Retirement has no physics tick.
    const start = Math.floor(i / (2 * width)) * GROUP;
    return { kind: "input", tick: Math.min(open.tick, start + 1), seat: Math.floor(i / width) % 2 };
  }
  if (a.byteLength !== b.byteLength || open.tick !== other.tick) return { kind: "length" };
  if (open.reason !== other.reason || open.winner !== other.winner) return { kind: "result" };
  if (open.stamp !== other.stamp || open.checks.length !== other.checks.length ||
      open.checks.some((value, i) => value !== other.checks[i])) return { kind: "state" };
  const automatic = item => item.kind !== "Marked";
  const first = open.incidents.filter(automatic), second = other.incidents.filter(automatic);
  if (first.length !== second.length || !first.every((item, i) => sameIncident(item, second[i])))
    return { kind: "events" };
  return { kind: "match", marks: other.incidents.filter(item => item.kind === "Marked") };
}

export function saveReview(log) {
  try {
    validate(log, log.event);
    const raw = JSON.stringify([Date.now(), log]);
    if (raw.length > byteLimit(log.v)) return false;
    localStorage.setItem(KEY, raw);
    return true;
  } catch { return false; } // Quota or private-mode storage must never break a race.
}
export function clearReview() {
  try { localStorage.removeItem(KEY); } catch { /* Storage unavailable. */ }
}
export function lastSavedReview() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    check(raw.length <= byteLimit(THREE_LAP_REVISION));
    const [saved, log] = JSON.parse(raw);
    check(raw.length <= byteLimit(log.v));
    const now = Date.now();
    check(bounded(saved, now, now - WEEK));
    validate(log, log.event);
    return log;
  } catch { clearReview(); return null; }
}
export function loadReview(event) {
  const log = lastSavedReview();
  return log?.event === event ? log : null;
}

// File metadata is only a request to find an installed circuit. Never use
// it as a URL, or run an input on an unverified track or kernel.
export async function readReviewFile(file) {
  const sizeError = "Choose a race review up to 192 KiB for one lap or 576 KiB for three.";
  check(bounded(file?.size, byteLimit(THREE_LAP_REVISION), 1), sizeError);
  // Only a three-lap export can need the larger allocation. Check its
  // leading version before reading the body, then validate every field.
  if (file.size > MAX_BYTES) {
    check(typeof file.slice === "function", sizeError);
    const header = await file.slice(0, 64).text();
    const version = /^\s*\{\s*"v"\s*:\s*(\d)\s*,/.exec(header)?.[1];
    check(raceLaps(Number(version)) === 3, sizeError);
  }
  let log;
  try { log = JSON.parse(await file.text()); } catch { throw Error("Cannot read this race review."); }
  check(file.size <= byteLimit(log?.v), sizeError);
  validate(log, log?.event);
  return log;
}
export async function importReview(file, event) {
  const log = await readReviewFile(file);
  check(event === log.event, "Open the same circuit and game version as the review.");
  return log;
}

export function reviewTarget(requested, here, live, archive) {
  if (requested === here) return null;
  const key = /^([0-9a-f]{16})-[0-9a-f]{16}-w[0-9]+$/;
  const id = key.exec(requested)?.[1];
  check(id && key.test(here) && requested.slice(16) === here.slice(16),
    "This replay needs a different car or track layout version.");
  if (id === live) return { name: "current circuit", query: "?review=1" };
  const target = archive.find(c => c.id === id && c.drivable);
  check(target, "The circuit for this replay is unavailable.");
  return { name: target.name, query: "?archive=" + id + "&review=1" };
}

// A circuit change reloads the page. Keep the in-transit recording in this
// tab only, separate from the driver's last race. Remove it on first read.
const PENDING = "apex.online.review.pending";
export function stageReview(log) {
  validate(log, log.event);
  try {
    sessionStorage.removeItem(PENDING);
    const raw = JSON.stringify([Date.now(), log]);
    if (raw.length > byteLimit(log.v)) return false;
    sessionStorage.setItem(PENDING, raw);
    return true;
  } catch { return false; }
}
export function takeReview(event) {
  try {
    const raw = sessionStorage.getItem(PENDING);
    if (!raw) return null;
    sessionStorage.removeItem(PENDING);
    check(raw.length <= byteLimit(THREE_LAP_REVISION));
    const [saved, log] = JSON.parse(raw);
    check(raw.length <= byteLimit(log.v));
    const now = Date.now();
    check(bounded(saved, now, now - 5 * 60000));
    validate(log, event);
    return log;
  } catch { return null; }
}
export function downloadReview(log) {
  validate(log, log.event);
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(log)], { type: "application/json" }));
  a.download = "apex-review.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// Re-simulate on a clean world once, yielding during long races. Afterwards
// arbitrary seeks and camera switches read a compact, interpolated frame cache.
export async function replayReview(log, world, { signal, onProgress, extraTicks = [] } = {}) {
  const view = validate(log, log.event);
  check(world.tick === 0 && world.sims.length === log.cars, "This review needs a fresh matching grid.");
  check(log.v === (world.revision ?? 1), "This recording needs the matching race revision.");
  const mismatch = "Review does not match the simulated race.";
  const snapshots = new RaceReplayRecorder(), cars = RaceReplayRecorder.createSamplePool(log.cars);
  const rivals = cars.slice(1);
  // Reserve room for exact incident poses as well as the start and finish.
  // The shared recorder rejects frames <1/30 s apart. Expand its private
  // time axis so two marked ticks can be adjacent, then undo it on seek.
  const marked = new Set(log.incidents.map(item => item.tick));
  // A comparison contributes seek points only. Use our verified inputs,
  // preserve all original events and never copy another car's poses.
  check(Array.isArray(extraTicks) && extraTicks.length <= MAX_MARKS);
  for (const tick of extraTicks) {
    check(bounded(tick, log.tick));
    marked.add(tick);
  }
  const exits = new Uint32Array(log.cars), impacts = [], crossings = [];
  const maxImpacts = 32;
  const passes = world.track ? new ReviewPasses(world) : null;
  // Rebuild actual controls locally (at most 2.48 MiB for three laps).
  // The file only carries the two agreed requests.
  const applied = hasPedalAids(log.v) ? new Uint16Array(4 * log.tick) : null;
  const steering = hasSteeringAids(log.v) ? new Int16Array(2 * log.tick) : null;
  const scale = Math.ceil(TICK_RATE / RaceReplayRecorder.SAMPLE_HZ);
  const lapFrames = (raceLaps(log.v) - 1) * log.cars;
  const room = RaceReplayRecorder.MAX_FRAMES - 1 - marked.size - 2 * log.cars - maxImpacts - MAX_CROSSINGS - lapFrames;
  const stride = Math.max(scale, Math.ceil(log.tick / room));
  const capacity = Math.min(RaceReplayRecorder.MAX_FRAMES, log.tick + 1);
  const motion = new ReviewMotion(log.cars, capacity, log.tick, GROUP);
  // Only retain pairs present in the bounded input log. Two different
  // contacts can share a tick, even when one car is involved in both.
  const contacts = new Map();
  for (const e of log.incidents) if (e.kind === "Contact")
    contacts.set(e.tick + "/" + e.seats.join("/"), null);
  function firstContact(tick, a, b, speed) {
    const key = tick + "/" + a + "/" + b;
    if (contacts.has(key)) contacts.set(key, Math.round(3.6 * speed));
  }
  function repeatImpact(tick, a, b, speed) {
    if (impacts.length >= maxImpacts) return;
    impacts.push({ tick, kind: "Impact", seats: [a, b], closingKmh: Math.round(3.6 * speed) });
    marked.add(tick);
  }
  let pair = readPair(view, 0, log.v);
  function capture() {
    for (let i = 0; i < cars.length; ++i) {
      const car = cars[i], state = world.states[i], sim = world.sims[i];
      car.pos = state.pos;
      car.quat = state.quat;
      car.speed = state.speed;
      car.steer = world.inputs[i].steer / 32767;
      car.wSpin = state.wheels[0].spin;
      car.rpm = sim.rpm();
      car.gear = sim.gear();
      car.drs = sim.drsOpen();
      car.damage = sim.damage(0);
      car.compoundIdx = 1; // Medium
      const q = world.inputs?.[i] ?? pair[i];
      car.flags = (i < 2 ? 32 : 0) | (q?.brake > 13107 ? 2 : 0) | (exits[i] && world.tick > exits[i] ? 64 : 0);
    }
    const slot = snapshots.getFrameCount();
    check(slot < RaceReplayRecorder.MAX_FRAMES && snapshots.recordFrame(world.tick / TICK_RATE * scale, cars[0], rivals), mismatch);
    motion.capture(slot, world);
  }

  signal?.throwIfAborted();
  motion.step(world.states);
  capture();
  let deadline = performance.now() + 8;
  for (let i = 0; i < log.tick; ++i) {
    if (i && i % GROUP === 0) pair = readPair(view, i / GROUP, log.v);
    check(!world.result, mismatch);
    world.step(pair, repeatImpact, firstContact);
    if (passes?.step(world)) marked.add(world.tick);
    motion.step(world.states);
    if (i % GROUP === 0) motion.recordControls(i + 1, world.inputs);
    if (applied) for (let seat = 0; seat < 2; ++seat) {
      const cmd = world.inputs[seat], offset = i * 4 + seat * 2;
      applied[offset] = exits[seat] ? 0 : cmd.throttle;
      applied[offset + 1] = exits[seat] ? 0 : cmd.brake;
      if (steering) steering[i * 2 + seat] = exits[seat] ? 0 : cmd.steer;
    }
    const t = i + 1;
    // An eliminated car still occupies its final pose on the offending
    // tick. Record both sides of the boundary so nearest-frame flags
    // cannot make it vanish early, even after a seek or a rewind.
    for (let seat = 0; seat < log.cars; ++seat) {
      if (lapFrames && world.lastLapTick[seat] === t && world.completedLaps[seat] < world.laps) {
        crossings.push({ tick: t, kind: "Lap " + (world.completedLaps[seat] + 1), seats: [seat] });
        marked.add(t);
      }
      if (world.out?.[seat] && !exits[seat]) {
        exits[seat] = t;
        marked.add(t);
        marked.add(t + 1);
      }
    }
    if (t === log.tick || t % stride === 0 || marked.has(t)) capture();
    if (t % TICK_RATE === 0 && t / TICK_RATE <= log.checks.length)
      check(world.stamp() === log.checks[t / TICK_RATE - 1], mismatch);
    if (t % 64 === 0 && performance.now() >= deadline) {
      onProgress?.(t / log.tick);
      await new Promise(resolve => setTimeout(resolve, 0));
      signal?.throwIfAborted();
      deadline = performance.now() + 8;
    }
  }
  check(world.tick === log.tick && world.stamp() === log.stamp, mismatch);
  if (log.reason === "Retirement") {
    const final = readPair(view, log.tick / GROUP, log.v), opponent = retired(final[0]) ? 1 : 0;
    const winner = final.every(retired) || world.out[opponent] ? -1 : opponent;
    check(!world.result && log.winner === winner, mismatch);
  } else if (log.reason !== "Void")
    check(world.result?.winner === log.winner && world.result?.reason === log.reason, mismatch);
  const incidents = markers(world, log.incidents.filter(item => item.kind === "Marked"));
  check(incidents.length === log.incidents.length &&
    incidents.every((item, i) => sameIncident(item, log.incidents[i])), mismatch);
  const highlights = incidents.map(e => {
    if (e.kind !== "Contact") return e;
    const closingKmh = contacts.get(e.tick + "/" + e.seats.join("/"));
    check(Number.isInteger(closingKmh), mismatch);
    return { ...e, closingKmh };
  }).concat(impacts, passes?.events ?? [], crossings).sort((a, b) => a.tick - b.tick);
  onProgress?.(1);
  return player({ log, view, incidents, snapshots, scale, highlights, applied, steering, motion, marked, stride, exits });
}

// Keep seeking independent of the replay world so its WASM heaps can be freed.
function player({ log, view, incidents, snapshots, scale, highlights, applied, steering, motion, marked, stride, exits }) {
  const interval = {};
  // Contact on tick 10 was caused by the first input, not the controls
  // for tick 11. Retirement alone consumes a group without a physics step.
  function inputsAt(tick) {
    if (tick >= log.tick && log.reason === "Retirement") return readPair(view, log.tick / GROUP, log.v);
    const t = Math.min(log.tick, Math.max(1, Math.round(tick)));
    return readPair(view, Math.floor((t - 1) / GROUP), log.v);
  }
  // The input log also contains the unstepped retirement message.
  // The inspector shows what actually drove the car on the visible tick.
  function drivingAt(tick) {
    const t = Math.min(log.tick, Math.max(0, Math.round(tick)));
    if (!t) {
      const idle = { steer: 0, throttle: 0, brake: 0 };
      return { requested: [idle, idle], applied: null };
    }
    // Both commands stay on the tape after a mixed-grid elimination.
    // Match the car's last pose and the AI rows, including on rewind.
    const requested = readPair(view, Math.floor((t - 1) / GROUP), log.v);
    for (let i = 0; i < 2; ++i) if (exits[i] && t > exits[i]) requested[i] = null;
    return {
      requested,
      applied: applied?.subarray((t - 1) * 4, t * 4) ?? null,
      ...(steering ? { steering: steering.subarray((t - 1) * 2, t * 2) } : {}),
    };
  }
  return {
    log, incidents, inputsAt, drivingAt,
    // AI commands are rebuilt locally for the recording's driver revision.
    // Don't show the final command if this car has already left the race.
    aiAt(tick, seat) {
      if (!bounded(tick, log.tick) || !bounded(seat, log.cars - 1, 2) || (exits[seat] && tick > exits[seat])) return null;
      return motion.commandAt(tick, seat);
    },
    pedalsAt(tick) {
      const t = Math.round(tick);
      if (!applied || t < 1 || t > log.tick || (t === log.tick && log.reason === "Retirement")) return null;
      return applied.subarray((t - 1) * 4, t * 4);
    },
    // Only the verified, original markers are serialised. Extra impacts are
    // derived from the replayed simulation in either version of the race.
    highlights,
    getStartTime: () => 0, getEndTime: () => log.tick / TICK_RATE,
    getFrameCount: () => snapshots.getFrameCount(),
    hasPoseAt: tick => bounded(tick, log.tick) && (tick === log.tick || tick % stride === 0 || marked.has(tick)),
    motion: motion.cars,
    sampleAt(timeSec, outCars) {
      const count = snapshots.sampleAt(timeSec * scale, outCars, interval);
      if (count && Array.isArray(outCars)) motion.sample(interval, outCars, count, timeSec, applied, steering);
      return count;
    },
  };
}
