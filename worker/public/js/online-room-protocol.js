// Shared room protocol & zero-stall canonical input-sealing core for 2–8 human drivers.
// Pure JavaScript with zero Node/DOM/Cloudflare imports so the exact same state machine
// runs in Cloudflare Durable Objects (RaceRoom), local Node hubs (tools/multi-hub.mjs),
// and Vitest simulations under differing per-driver latency.
import { RETIRE, validFlags } from "./online-pedals.js";
import { MULTI_REVISION, MULTI_THREE_LAP_REVISION, raceTicks } from "./online-format.js";
import { FLAG } from "./sim.js";

export const ROOM_CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
export const ROOM_CODE_RE = /^[2-9A-HJ-NP-Z]{6}$/;
export const MIN_ROOM_DRIVERS = 2;
export const MAX_ROOM_DRIVERS = 8;
export const GROUP_MS = 25;
export const GROUP_TICKS = 10;
export const LIGHTS_MS = 3200;
export const DEFAULT_SEAL_WAIT_MS = 75;
export const MAX_SEAL_WAIT_MS = 150;
export const STALE_GHOST_GROUPS = 10; // 250 ms without fresh input -> contact-immune ghost
export const GHOST_CLEAR_GROUPS = 4;  // 100 ms of fresh inputs -> solid again
export const MAX_CLIENT_LOOKAHEAD_GROUPS = 32;
export const MAX_CLIENT_LATE_GROUPS = 2;
export const ROOM_MAX_TEXT_BYTES = 1024;
export const CLIENT_INPUT_BYTES = 12;
export const SHIFT_BITS = FLAG.SHIFT_UP | FLAG.SHIFT_DOWN;

export const NEUTRAL_INPUT = Object.freeze({ steer: 0, throttle: 0, brake: 0, flags: 0 });

export function randomRoomCode(randomBytes = n => crypto.getRandomValues(new Uint8Array(n))) {
  const bytes = randomBytes(6);
  let out = "";
  for (let i = 0; i < 6; ++i) out += ROOM_CODE_ALPHABET[bytes[i] % ROOM_CODE_ALPHABET.length];
  return out;
}

export function sanitizeHeldInput(q) {
  if (!q || q.flags === RETIRE) return NEUTRAL_INPUT;
  const flags = q.flags & ~(RETIRE | SHIFT_BITS);
  return flags === q.flags ? q : { steer: q.steer, throttle: q.throttle, brake: q.brake, flags };
}

export function validInputValues(steer, throttle, brake, flags, revision = MULTI_REVISION) {
  return Number.isInteger(steer) && steer >= -32767 && steer <= 32767
    && Number.isInteger(throttle) && throttle >= 0 && throttle <= 65535
    && Number.isInteger(brake) && brake >= 0 && brake <= 65535
    && validFlags(flags, steer, throttle, brake, revision);
}

// Client -> Hub binary input frame (12 bytes, little-endian):
//   0..3:  u32 group
//   4..5:  i16 steer
//   6..7:  u16 throttle
//   8..9:  u16 brake
//   10..11: u16 flags
export function encodeClientInput(group, q) {
  const buf = new ArrayBuffer(CLIENT_INPUT_BYTES);
  const dv = new DataView(buf);
  dv.setUint32(0, group >>> 0, true);
  dv.setInt16(4, q.steer, true);
  dv.setUint16(6, q.throttle, true);
  dv.setUint16(8, q.brake, true);
  dv.setUint16(10, q.flags, true);
  return new Uint8Array(buf);
}

export function decodeClientInput(bytes) {
  const view = bytes instanceof Uint8Array
    ? new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    : bytes instanceof ArrayBuffer
      ? new DataView(bytes)
      : null;
  if (!view || view.byteLength !== CLIENT_INPUT_BYTES) return null;
  return {
    group: view.getUint32(0, true),
    steer: view.getInt16(4, true),
    throttle: view.getUint16(6, true),
    brake: view.getUint16(8, true),
    flags: view.getUint16(10, true),
  };
}

// Hub -> Client canonical sealed group frame (10 + 8 * count bytes, little-endian):
//   0:     u8  type = 1
//   1:     u8  count (2..8)
//   2..3:  u16 activeMask
//   4..5:  u16 staleMask (ghosted/contact-immune cars)
//   6..9:  u32 group
//   10..:  count * 8 bytes { i16 steer, u16 throttle, u16 brake, u16 flags }
export function encodeSealedGroup(group, inputs, activeMask, staleMask) {
  const count = inputs.length;
  const buf = new ArrayBuffer(10 + 8 * count);
  const dv = new DataView(buf);
  dv.setUint8(0, 1);
  dv.setUint8(1, count);
  dv.setUint16(2, activeMask & 0xffff, true);
  dv.setUint16(4, staleMask & 0xffff, true);
  dv.setUint32(6, group >>> 0, true);
  let off = 10;
  for (let i = 0; i < count; ++i) {
    const q = inputs[i];
    dv.setInt16(off, q.steer, true);
    dv.setUint16(off + 2, q.throttle, true);
    dv.setUint16(off + 4, q.brake, true);
    dv.setUint16(off + 6, q.flags, true);
    off += 8;
  }
  return new Uint8Array(buf);
}

export function decodeSealedGroup(bytes) {
  const view = bytes instanceof Uint8Array
    ? new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    : bytes instanceof ArrayBuffer
      ? new DataView(bytes)
      : null;
  if (!view || view.byteLength < 10) return null;
  if (view.getUint8(0) !== 1) return null;
  const count = view.getUint8(1);
  if (count < MIN_ROOM_DRIVERS || count > MAX_ROOM_DRIVERS) return null;
  if (view.byteLength !== 10 + 8 * count) return null;
  const activeMask = view.getUint16(2, true);
  const staleMask = view.getUint16(4, true);
  const group = view.getUint32(6, true);
  const inputs = new Array(count);
  let off = 10;
  for (let i = 0; i < count; ++i) {
    inputs[i] = {
      steer: view.getInt16(off, true),
      throttle: view.getUint16(off + 2, true),
      brake: view.getUint16(off + 4, true),
      flags: view.getUint16(off + 6, true),
    };
    off += 8;
  }
  return { group, count, activeMask, staleMask, inputs };
}

/**
 * Pure room state machine for 2–8 human drivers.
 * The host adapter provides:
 *   - sendText(peerId, obj)
 *   - sendBinary(peerId, uint8Array)
 *   - closePeer(peerId, code, reason)
 *   - now() -> monotonic/wall ms
 *   - schedule(ms, fn) -> cancelFn (optional; tests may drive tick() directly)
 */
export function createRoomCore({
  code,
  sendText,
  sendBinary,
  closePeer = () => {},
  now = () => Date.now(),
  schedule = null,
  sealWaitMs = DEFAULT_SEAL_WAIT_MS,
  staleGhostGroups = STALE_GHOST_GROUPS,
  ghostClearGroups = GHOST_CLEAR_GROUPS,
  onDesync = null,
}) {
  const clampedSealWait = Math.max(10, Math.min(MAX_SEAL_WAIT_MS, sealWaitMs));
  let phase = "lobby"; // lobby | lights | live | done
  let event = null;
  let revision = MULTI_REVISION;
  let laps = 1;
  let hostSeat = 0;
  let zeroMs = 0;
  let nextGroup = 0;
  let maxGroups = raceTicks(revision) / GROUP_TICKS;
  let activeMask = 0;
  let staleMask = 0;
  let count = 0;
  let sealTimerCancel = null;
  let lastDesyncTick = -1;

  // Map peerId -> slot object
  const peers = new Map();
  // Active lobby/race seats indexed by seat number
  let seats = []; // [{ peerId, seat, ready, connected, rtt, lastInput, staleRun, freshRun, retired }]
  // Pending per-group input overrides: group -> Map<seat, input>
  const pending = new Map();
  // Recent 1-second state hashes: tick -> Map<seat, stamp>
  const checks = new Map();

  function cancelTimer() {
    if (sealTimerCancel) {
      sealTimerCancel();
      sealTimerCancel = null;
    }
  }

  function broadcastText(msg) {
    for (const peerId of peers.keys()) sendText(peerId, msg);
  }

  function broadcastBinary(bytes) {
    for (const peerId of peers.keys()) sendBinary(peerId, bytes);
  }

  function lobbySnapshot() {
    return {
      t: "lobby",
      code,
      phase,
      event,
      laps,
      revision,
      host: hostSeat,
      seats: seats.map(s => ({ seat: s.seat, ready: s.ready, connected: s.connected, rtt: s.rtt })),
    };
  }

  function connectedCount() {
    let n = 0;
    for (const s of seats) if (s.connected) n++;
    return n;
  }

  function allReady() {
    if (seats.length < MIN_ROOM_DRIVERS) return false;
    for (const s of seats) if (!s.connected || !s.ready) return false;
    return true;
  }

  function hasAllActiveInputs(g) {
    const bucket = pending.get(g);
    if (!bucket) return false;
    for (let i = 0; i < count; ++i) {
      const s = seats[i];
      if (!s.connected || s.retired) continue;
      if (!bucket.has(i)) return false;
    }
    return true;
  }

  function sealNextGroup() {
    if (phase !== "live" && phase !== "lights") return false;
    if (nextGroup >= maxGroups) {
      phase = "done";
      cancelTimer();
      broadcastText({ t: "end", tick: maxGroups * GROUP_TICKS, reason: "Time limit" });
      return false;
    }
    const g = nextGroup++;
    const bucket = pending.get(g);
    if (bucket) pending.delete(g);

    const frameInputs = new Array(count);
    for (let i = 0; i < count; ++i) {
      const s = seats[i];
      if (!s.connected || s.retired) {
        s.retired = true;
        activeMask &= ~(1 << i);
        staleMask &= ~(1 << i);
        frameInputs[i] = { steer: 0, throttle: 0, brake: 0, flags: RETIRE };
        continue;
      }
      const received = bucket?.get(i);
      if (received) {
        s.lastInput = received;
        s.staleRun = 0;
        if (staleMask & (1 << i)) {
          s.freshRun++;
          if (s.freshRun >= ghostClearGroups) {
            staleMask &= ~(1 << i);
            s.freshRun = 0;
          }
        }
        frameInputs[i] = received;
        if (received.flags === RETIRE) {
          s.retired = true;
          activeMask &= ~(1 << i);
        }
      } else {
        s.freshRun = 0;
        s.staleRun++;
        if (s.staleRun >= staleGhostGroups) staleMask |= (1 << i);
        frameInputs[i] = sanitizeHeldInput(s.lastInput);
      }
    }

    const packet = encodeSealedGroup(g, frameInputs, activeMask, staleMask);
    broadcastBinary(packet);

    // If everyone retired or disconnected, wrap up cleanly.
    if (activeMask === 0) {
      phase = "done";
      cancelTimer();
      broadcastText({ t: "end", tick: (g + 1) * GROUP_TICKS, reason: "Ended" });
      return true;
    }
    return true;
  }

  function scheduleNextSeal() {
    cancelTimer();
    if (!schedule || phase !== "live") return;
    const dueAt = zeroMs + nextGroup * GROUP_MS + clampedSealWait;
    const wait = Math.max(1, Math.ceil(dueAt - now()));
    sealTimerCancel = schedule(wait, () => {
      sealTimerCancel = null;
      drainDue();
    });
  }

  function drainDue() {
    if (phase === "lights" && now() >= zeroMs) {
      phase = "live";
    }
    if (phase !== "live") {
      if (phase === "lights" && schedule) {
        const wait = Math.max(1, Math.ceil(zeroMs - now()));
        sealTimerCancel = schedule(wait, () => {
          sealTimerCancel = null;
          drainDue();
        });
      }
      return;
    }
    // Catch up any groups whose seal deadline has passed or whose inputs are all in.
    while (phase === "live" && nextGroup < maxGroups) {
      const openAt = zeroMs + nextGroup * GROUP_MS;
      const deadline = openAt + clampedSealWait;
      const t = now();
      if (hasAllActiveInputs(nextGroup) && t >= openAt) {
        sealNextGroup();
      } else if (t >= deadline) {
        sealNextGroup();
      } else {
        break;
      }
    }
    if (phase === "live") scheduleNextSeal();
  }

  function startMatch() {
    if (phase !== "lobby" || seats.length < MIN_ROOM_DRIVERS) return false;
    count = seats.length;
    activeMask = (1 << count) - 1;
    staleMask = 0;
    nextGroup = 0;
    maxGroups = raceTicks(revision) / GROUP_TICKS;
    pending.clear();
    checks.clear();
    lastDesyncTick = -1;
    for (let i = 0; i < count; ++i) {
      const s = seats[i];
      s.seat = i;
      s.ready = false;
      s.lastInput = NEUTRAL_INPUT;
      s.staleRun = 0;
      s.freshRun = 0;
      s.retired = !s.connected;
      if (!s.connected) activeMask &= ~(1 << i);
    }
    phase = "lights";
    zeroMs = now() + LIGHTS_MS;
    broadcastText({
      t: "start",
      code,
      event,
      revision,
      laps,
      cars: count,
      serverNow: now(),
      zeroMs,
      sealWaitMs: clampedSealWait,
    });
    if (schedule) scheduleNextSealOrLights();
    return true;
  }

  function scheduleNextSealOrLights() {
    cancelTimer();
    if (!schedule) return;
    if (phase === "lights") {
      const wait = Math.max(1, Math.ceil(zeroMs - now()));
      sealTimerCancel = schedule(wait, () => {
        sealTimerCancel = null;
        drainDue();
      });
    } else if (phase === "live") {
      scheduleNextSeal();
    }
  }

  function handleJoin(peerId, msg) {
    if (phase !== "lobby") {
      sendText(peerId, { t: "err", msg: "Race already in progress." });
      closePeer(peerId, 4001, "in_progress");
      return;
    }
    if (seats.length >= MAX_ROOM_DRIVERS) {
      sendText(peerId, { t: "err", msg: "Room is full (8 drivers max)." });
      closePeer(peerId, 4002, "full");
      return;
    }
    if (typeof msg.event !== "string" || !msg.event || msg.event.length > 128) {
      sendText(peerId, { t: "err", msg: "Invalid circuit key." });
      return;
    }
    if (!event) {
      event = msg.event;
      laps = msg.laps === 3 ? 3 : 1;
      revision = laps === 3 ? MULTI_THREE_LAP_REVISION : MULTI_REVISION;
    } else if (msg.event !== event) {
      sendText(peerId, { t: "err", msg: "Different circuit, physics or layout. Reload the same dry circuit." });
      closePeer(peerId, 4003, "event_mismatch");
      return;
    }
    const seat = seats.length;
    const entry = {
      peerId,
      seat,
      ready: false,
      connected: true,
      rtt: 0,
      lastInput: NEUTRAL_INPUT,
      staleRun: 0,
      freshRun: 0,
      retired: false,
    };
    seats.push(entry);
    peers.set(peerId, entry);
    sendText(peerId, { t: "welcome", code, seat, host: hostSeat, event, laps, revision, serverNow: now() });
    broadcastText(lobbySnapshot());
  }

  function handleText(peerId, raw) {
    if (typeof raw !== "string" || raw.length === 0 || raw.length > ROOM_MAX_TEXT_BYTES) return;
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg || typeof msg !== "object" || typeof msg.t !== "string") return;

    if (msg.t === "join") {
      if (peers.has(peerId)) return;
      return handleJoin(peerId, msg);
    }

    const s = peers.get(peerId);
    if (!s) return;

    if (msg.t === "ping") {
      if (typeof msg.seq === "number" && Number.isFinite(msg.seq)) {
        if (typeof msg.rtt === "number" && Number.isFinite(msg.rtt) && msg.rtt >= 0 && msg.rtt <= 5000) {
          s.rtt = Math.round(msg.rtt);
        }
        sendText(peerId, { t: "pong", seq: msg.seq, serverNow: now() });
      }
      return;
    }

    if (msg.t === "ready" && phase === "lobby") {
      s.ready = !!msg.on;
      broadcastText(lobbySnapshot());
      if (allReady()) startMatch();
      return;
    }

    if (msg.t === "laps" && phase === "lobby" && s.seat === hostSeat) {
      laps = msg.laps === 3 ? 3 : 1;
      revision = laps === 3 ? MULTI_THREE_LAP_REVISION : MULTI_REVISION;
      for (const seat of seats) seat.ready = false;
      broadcastText(lobbySnapshot());
      return;
    }

    if (msg.t === "start" && phase === "lobby" && s.seat === hostSeat && connectedCount() >= MIN_ROOM_DRIVERS) {
      startMatch();
      return;
    }

    if (msg.t === "rematch" && phase === "done") {
      phase = "lobby";
      pending.clear();
      checks.clear();
      for (const seat of seats) { seat.ready = false; seat.retired = false; }
      broadcastText(lobbySnapshot());
      return;
    }

    if (msg.t === "chk" && (phase === "live" || phase === "done")) {
      const { tick, stamp } = msg;
      if (!Number.isInteger(tick) || tick < 1 || typeof stamp !== "string" || stamp.length > 240) return;
      let bucket = checks.get(tick);
      if (!bucket) { bucket = new Map(); checks.set(tick, bucket); }
      bucket.set(s.seat, stamp);
      if (bucket.size >= 2) {
        const values = new Set(bucket.values());
        if (values.size > 1 && tick !== lastDesyncTick) {
          lastDesyncTick = tick;
          onDesync?.({ code, tick, stamps: Object.fromEntries(bucket) });
          broadcastText({ t: "desync", tick });
        }
      }
      if (checks.size > 16) {
        const oldest = Math.min(...checks.keys());
        checks.delete(oldest);
      }
    }
  }

  function handleBinary(peerId, bytes) {
    if (phase !== "live" && phase !== "lights") return;
    const s = peers.get(peerId);
    if (!s || !s.connected || s.retired) return;
    const decoded = decodeClientInput(bytes);
    if (!decoded) return;
    const { group, steer, throttle, brake, flags } = decoded;
    if (!validInputValues(steer, throttle, brake, flags, revision)) return;
    if (group >= maxGroups) return;
    if (group > nextGroup + MAX_CLIENT_LOOKAHEAD_GROUPS) return;

    // A high-latency packet arriving after its target group sealed is mapped
    // cleanly onto the current live group instead of dropping or stalling peers.
    const targetGroup = group < nextGroup
      ? (nextGroup - group <= MAX_CLIENT_LATE_GROUPS ? nextGroup : -1)
      : group;
    if (targetGroup < 0) return;

    let bucket = pending.get(targetGroup);
    if (!bucket) { bucket = new Map(); pending.set(targetGroup, bucket); }
    if (!bucket.has(s.seat)) {
      bucket.set(s.seat, { steer, throttle, brake, flags });
    }
    if (phase === "lights" && now() >= zeroMs) phase = "live";
    if (phase === "live" && targetGroup === nextGroup && hasAllActiveInputs(nextGroup) && now() >= zeroMs + nextGroup * GROUP_MS) {
      drainDue();
    }
  }

  function handleLeave(peerId) {
    const s = peers.get(peerId);
    if (!s) return;
    peers.delete(peerId);
    if (phase === "lobby") {
      seats = seats.filter(x => x.peerId !== peerId);
      seats.forEach((x, idx) => { x.seat = idx; });
      if (seats.length === 0) {
        event = null;
        hostSeat = 0;
        cancelTimer();
      } else {
        hostSeat = 0;
        for (const x of seats) sendText(x.peerId, { t: "seat", seat: x.seat, host: hostSeat });
        broadcastText(lobbySnapshot());
      }
      return;
    }
    s.connected = false;
    s.retired = true;
    activeMask &= ~(1 << s.seat);
    staleMask &= ~(1 << s.seat);
    if (phase === "live" && activeMask === 0) {
      phase = "done";
      cancelTimer();
      broadcastText({ t: "end", tick: nextGroup * GROUP_TICKS, reason: "All drivers left" });
    } else if (phase === "live" && hasAllActiveInputs(nextGroup) && now() >= zeroMs + nextGroup * GROUP_MS) {
      drainDue();
    }
  }

  return {
    get phase() { return phase; },
    get count() { return seats.length; },
    get nextGroup() { return nextGroup; },
    get activeMask() { return activeMask; },
    get staleMask() { return staleMask; },
    get zeroMs() { return zeroMs; },
    handleText,
    handleBinary,
    handleLeave,
    tick: drainDue,
    startMatch,
    close: cancelTimer,
  };
}
