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
export const MIN_SEAL_WAIT_MS = 45;
export const MAX_SEAL_WAIT_MS = 110;
export const MAX_SEAL_WAIT_CAP_MS = 150;
export const STALE_GHOST_GROUPS = 10; // 250 ms without fresh input -> contact-immune ghost
export const GHOST_CLEAR_GROUPS = 4;  // 100 ms of fresh inputs -> solid again
export const RECONNECT_GRACE_MS = 15_000;
export const SEAL_HISTORY_LIMIT = 1200; // 30 s ring buffer for seamless reconnect catch-up (~88 KB max)
export const MAX_CLIENT_LOOKAHEAD_GROUPS = 32;
export const MAX_CLIENT_LATE_GROUPS = 2;
export const ROOM_MAX_TEXT_BYTES = 1024;
export const CLIENT_INPUT_BYTES = 12;
export const SHIFT_BITS = FLAG.SHIFT_UP | FLAG.SHIFT_DOWN;

export const NEUTRAL_INPUT = Object.freeze({ steer: 0, throttle: 0, brake: 0, flags: 0 });

export function sanitizeDriverLabel(raw, fallback = "Driver") {
  if (typeof raw !== "string") return fallback;
  const cleaned = raw.replace(/\s+/g, " ").replace(/[\x00-\x1f\x7f<>]/g, "").trim().slice(0, 16);
  return cleaned || fallback;
}

export function randomRoomCode(randomBytes = n => crypto.getRandomValues(new Uint8Array(n))) {
  const bytes = randomBytes(6);
  let out = "";
  for (let i = 0; i < 6; ++i) out += ROOM_CODE_ALPHABET[bytes[i] % ROOM_CODE_ALPHABET.length];
  return out;
}

export function randomRejoinToken(randomBytes = n => crypto.getRandomValues(new Uint8Array(n))) {
  const bytes = randomBytes(16);
  let hex = "";
  for (let i = 0; i < bytes.length; ++i) hex += bytes[i].toString(16).padStart(2, "0");
  return hex;
}

function sameToken(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; ++i) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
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

export function computeAdaptiveSealWait(rtts, fallback = DEFAULT_SEAL_WAIT_MS) {
  let maxRtt = 0;
  let seen = 0;
  for (const rtt of rtts) {
    if (Number.isFinite(rtt) && rtt > 0) {
      seen++;
      if (rtt > maxRtt) maxRtt = rtt;
    }
  }
  if (!seen) return fallback;
  return Math.max(MIN_SEAL_WAIT_MS, Math.min(MAX_SEAL_WAIT_MS, Math.round(maxRtt * 0.5 + 25)));
}

/**
 * Pure room state machine for 2–8 human drivers.
 * Features:
 *   - Ephemeral sanitized driver names
 *   - Adaptive hub sealWaitMs tightened for fast lobbies and padded for high-ping ones
 *   - 15 s reconnect grace window with 128-bit rejoin tokens + 30 s sealed-group catch-up buffer
 *   - Deterministic lag-ghost protection (staleMask) after 250 ms silence
 *   - Clean mid-race disconnect retirement when grace expires
 */
export function createRoomCore({
  code,
  sendText,
  sendBinary,
  closePeer = () => {},
  now = () => Date.now(),
  schedule = null,
  sealWaitMs = null, // null => adaptive from active players' RTTs
  staleGhostGroups = STALE_GHOST_GROUPS,
  ghostClearGroups = GHOST_CLEAR_GROUPS,
  reconnectGraceMs = RECONNECT_GRACE_MS,
  onDesync = null,
}) {
  const fixedSealWait = sealWaitMs == null ? null : Math.max(10, Math.min(MAX_SEAL_WAIT_CAP_MS, sealWaitMs));
  let activeSealWait = fixedSealWait ?? DEFAULT_SEAL_WAIT_MS;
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

  const peers = new Map();       // peerId -> seat entry
  let seats = [];                // [{ peerId, token, name, seat, ready, connected, graceUntil, rtt, lastInput, staleRun, freshRun, retired }]
  const pending = new Map();     // group -> Map<seat, input>
  const sealedHistory = new Map(); // group -> Uint8Array (bounded SEAL_HISTORY_LIMIT)
  const checks = new Map();      // tick -> Map<seat, stamp>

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

  function refreshSealWait() {
    if (fixedSealWait != null) {
      activeSealWait = fixedSealWait;
      return;
    }
    const rtts = [];
    for (let i = 0; i < seats.length; ++i) {
      const s = seats[i];
      if (s.connected && !s.retired && s.rtt > 0) rtts.push(s.rtt);
    }
    activeSealWait = computeAdaptiveSealWait(rtts, DEFAULT_SEAL_WAIT_MS);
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
      sealWaitMs: activeSealWait,
      seats: seats.map(s => ({
        seat: s.seat,
        name: s.name,
        ready: s.ready,
        connected: s.connected,
        reconnecting: !s.connected && s.graceUntil > now(),
        rtt: s.rtt,
      })),
    };
  }

  function connectedCount() {
    let n = 0;
    for (const s of seats) if (s.connected) n++;
    return n;
  }

  function liveSeatCount() {
    let n = 0;
    for (let i = 0; i < count; ++i) {
      const s = seats[i];
      if (!s.retired && (s.connected || s.graceUntil > now())) n++;
    }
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

  function expireGraces(t) {
    let changed = false;
    for (let i = 0; i < count; ++i) {
      const s = seats[i];
      if (!s.connected && !s.retired && s.graceUntil > 0 && t >= s.graceUntil) {
        s.retired = true;
        s.graceUntil = 0;
        activeMask &= ~(1 << i);
        staleMask &= ~(1 << i);
        changed = true;
      }
    }
    if (changed) broadcastText(lobbySnapshot());
  }

  function sealNextGroup() {
    if (phase !== "live" && phase !== "lights") return false;
    if (nextGroup >= maxGroups) {
      phase = "done";
      cancelTimer();
      broadcastText({ t: "end", tick: maxGroups * GROUP_TICKS, reason: "Time limit" });
      return false;
    }
    const t = now();
    expireGraces(t);
    const g = nextGroup++;
    const bucket = pending.get(g);
    if (bucket) pending.delete(g);

    const frameInputs = new Array(count);
    for (let i = 0; i < count; ++i) {
      const s = seats[i];
      if (s.retired) {
        activeMask &= ~(1 << i);
        staleMask &= ~(1 << i);
        frameInputs[i] = { steer: 0, throttle: 0, brake: 0, flags: RETIRE };
        continue;
      }
      if (!s.connected) {
        // Inside reconnect grace window: stay ghosted & hold neutral/last input safely.
        s.freshRun = 0;
        s.staleRun = staleGhostGroups;
        staleMask |= (1 << i);
        frameInputs[i] = sanitizeHeldInput(s.lastInput);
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
    sealedHistory.set(g, packet);
    if (sealedHistory.size > SEAL_HISTORY_LIMIT) {
      const dropBefore = g - SEAL_HISTORY_LIMIT;
      for (const k of sealedHistory.keys()) {
        if (k <= dropBefore) sealedHistory.delete(k);
        else break;
      }
    }
    broadcastBinary(packet);

    if (liveSeatCount() === 0) {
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
    const dueAt = zeroMs + nextGroup * GROUP_MS + activeSealWait;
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
    while (phase === "live" && nextGroup < maxGroups) {
      const openAt = zeroMs + nextGroup * GROUP_MS;
      const deadline = openAt + activeSealWait;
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
    if (phase !== "lobby" || connectedCount() < MIN_ROOM_DRIVERS) return false;
    count = seats.length;
    activeMask = (1 << count) - 1;
    staleMask = 0;
    nextGroup = 0;
    maxGroups = raceTicks(revision) / GROUP_TICKS;
    pending.clear();
    sealedHistory.clear();
    checks.clear();
    lastDesyncTick = -1;
    refreshSealWait();
    for (let i = 0; i < count; ++i) {
      const s = seats[i];
      s.seat = i;
      s.ready = false;
      s.graceUntil = 0;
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
      names: seats.map(s => s.name),
      serverNow: now(),
      zeroMs,
      sealWaitMs: activeSealWait,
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
    const token = randomRejoinToken();
    const name = sanitizeDriverLabel(msg.name, "Driver " + (seat + 1));
    const entry = {
      peerId,
      token,
      name,
      seat,
      ready: false,
      connected: true,
      graceUntil: 0,
      rtt: 0,
      lastInput: NEUTRAL_INPUT,
      staleRun: 0,
      freshRun: 0,
      retired: false,
    };
    seats.push(entry);
    peers.set(peerId, entry);
    sendText(peerId, {
      t: "welcome",
      code,
      seat,
      host: hostSeat,
      token,
      name,
      event,
      laps,
      revision,
      serverNow: now(),
    });
    broadcastText(lobbySnapshot());
  }

  function handleRejoin(peerId, msg) {
    if (phase !== "live" && phase !== "lights") {
      sendText(peerId, { t: "err", msg: "Cannot rejoin this room." });
      closePeer(peerId, 4004, "no_rejoin");
      return;
    }
    const seat = msg.seat;
    if (!Number.isInteger(seat) || seat < 0 || seat >= count) {
      sendText(peerId, { t: "err", msg: "Invalid seat." });
      closePeer(peerId, 4004, "invalid_seat");
      return;
    }
    const s = seats[seat];
    if (!s || s.connected || s.retired || !sameToken(s.token, msg.token) || (s.graceUntil && now() >= s.graceUntil)) {
      sendText(peerId, { t: "err", msg: "Seat expired or invalid token." });
      closePeer(peerId, 4004, "expired");
      return;
    }
    const fromGroup = Number.isInteger(msg.fromGroup) && msg.fromGroup >= 0 ? msg.fromGroup : 0;
    const oldestAvailable = sealedHistory.size ? Math.min(...sealedHistory.keys()) : nextGroup;
    if (fromGroup < oldestAvailable) {
      sendText(peerId, { t: "err", msg: "Too far behind to rejoin this race." });
      closePeer(peerId, 4005, "too_late");
      return;
    }
    s.peerId = peerId;
    s.connected = true;
    s.graceUntil = 0;
    s.freshRun = 0;
    peers.set(peerId, s);
    sendText(peerId, {
      t: "rejoined",
      code,
      seat,
      host: hostSeat,
      revision,
      laps,
      cars: count,
      names: seats.map(x => x.name),
      serverNow: now(),
      zeroMs,
      sealWaitMs: activeSealWait,
      nextGroup,
    });
    // Catch the reconnecting client up bit-exactly on every missed sealed group.
    for (let g = fromGroup; g < nextGroup; ++g) {
      const packet = sealedHistory.get(g);
      if (packet) sendBinary(peerId, packet);
    }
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

    if (msg.t === "rejoin") {
      if (peers.has(peerId)) return;
      return handleRejoin(peerId, msg);
    }

    const s = peers.get(peerId);
    if (!s) return;

    if (msg.t === "ping") {
      if (typeof msg.seq === "number" && Number.isFinite(msg.seq)) {
        if (typeof msg.rtt === "number" && Number.isFinite(msg.rtt) && msg.rtt >= 0 && msg.rtt <= 5000) {
          s.rtt = Math.round(msg.rtt);
          refreshSealWait();
        }
        sendText(peerId, { t: "pong", seq: msg.seq, serverNow: now(), sealWaitMs: activeSealWait });
      }
      return;
    }

    if (msg.t === "name" && phase === "lobby") {
      s.name = sanitizeDriverLabel(msg.name, "Driver " + (s.seat + 1));
      broadcastText(lobbySnapshot());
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
      sealedHistory.clear();
      checks.clear();
      for (const seat of seats) { seat.ready = false; seat.retired = false; seat.graceUntil = 0; }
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

  function handleLeave(peerId, graceful = false) {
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
    if (graceful || reconnectGraceMs <= 0) {
      s.retired = true;
      s.graceUntil = 0;
      activeMask &= ~(1 << s.seat);
      staleMask &= ~(1 << s.seat);
    } else {
      // Hold seat inside reconnect grace window as a contact-immune ghost.
      s.graceUntil = now() + reconnectGraceMs;
      s.staleRun = staleGhostGroups;
      staleMask |= (1 << s.seat);
      broadcastText(lobbySnapshot());
    }
    if (phase === "live" && liveSeatCount() === 0) {
      phase = "done";
      cancelTimer();
      broadcastText({ t: "end", tick: nextGroup * GROUP_TICKS, reason: "All drivers left" });
    } else if (phase === "live" && hasAllActiveInputs(nextGroup) && now() >= zeroMs + nextGroup * GROUP_MS) {
      drainDue();
    }
  }

  function exportSnapshot() {
    return {
      code,
      phase,
      event,
      revision,
      laps,
      hostSeat,
      zeroMs,
      nextGroup,
      maxGroups,
      activeMask,
      staleMask,
      count,
      activeSealWait,
      lastDesyncTick,
      seats: seats.map(s => ({
        peerId: s.peerId,
        token: s.token,
        name: s.name,
        seat: s.seat,
        ready: s.ready,
        connected: s.connected,
        graceUntil: s.graceUntil,
        rtt: s.rtt,
        lastInput: s.lastInput,
        staleRun: s.staleRun,
        freshRun: s.freshRun,
        retired: s.retired,
      })),
      sealedHistory: Array.from(sealedHistory.entries()).slice(-120).map(([g, pkt]) => [g, Array.from(pkt)]),
    };
  }

  function restoreSnapshot(snap, livePeerIds = null) {
    if (!snap || typeof snap !== "object" || !Array.isArray(snap.seats)) return false;
    phase = typeof snap.phase === "string" ? snap.phase : "lobby";
    event = snap.event ?? null;
    revision = Number.isInteger(snap.revision) ? snap.revision : MULTI_REVISION;
    laps = snap.laps === 3 ? 3 : 1;
    hostSeat = Number.isInteger(snap.hostSeat) ? snap.hostSeat : 0;
    zeroMs = Number.isFinite(snap.zeroMs) ? snap.zeroMs : 0;
    nextGroup = Number.isInteger(snap.nextGroup) ? snap.nextGroup : 0;
    maxGroups = Number.isInteger(snap.maxGroups) ? snap.maxGroups : raceTicks(revision) / GROUP_TICKS;
    activeMask = Number.isInteger(snap.activeMask) ? snap.activeMask : 0;
    staleMask = Number.isInteger(snap.staleMask) ? snap.staleMask : 0;
    count = Number.isInteger(snap.count) ? snap.count : snap.seats.length;
    activeSealWait = Number.isFinite(snap.activeSealWait) ? snap.activeSealWait : (fixedSealWait ?? DEFAULT_SEAL_WAIT_MS);
    lastDesyncTick = Number.isInteger(snap.lastDesyncTick) ? snap.lastDesyncTick : -1;
    seats = snap.seats.map((s, idx) => ({
      peerId: s.peerId,
      token: s.token,
      name: sanitizeDriverLabel(s.name, "Driver " + (idx + 1)),
      seat: Number.isInteger(s.seat) ? s.seat : idx,
      ready: !!s.ready,
      connected: livePeerIds ? livePeerIds.has(s.peerId) : !!s.connected,
      graceUntil: Number.isFinite(s.graceUntil) ? s.graceUntil : 0,
      rtt: Number.isFinite(s.rtt) ? s.rtt : 0,
      lastInput: s.lastInput ?? NEUTRAL_INPUT,
      staleRun: Number.isInteger(s.staleRun) ? s.staleRun : 0,
      freshRun: Number.isInteger(s.freshRun) ? s.freshRun : 0,
      retired: !!s.retired,
    }));
    peers.clear();
    for (const s of seats) {
      if (s.connected && s.peerId) peers.set(s.peerId, s);
    }
    sealedHistory.clear();
    if (Array.isArray(snap.sealedHistory)) {
      for (const entry of snap.sealedHistory) {
        if (Array.isArray(entry) && Number.isInteger(entry[0]) && Array.isArray(entry[1])) {
          sealedHistory.set(entry[0], new Uint8Array(entry[1]));
        }
      }
    }
    if (schedule && (phase === "lights" || phase === "live")) scheduleNextSealOrLights();
    return true;
  }

  return {
    get phase() { return phase; },
    get count() { return seats.length; },
    get nextGroup() { return nextGroup; },
    get activeMask() { return activeMask; },
    get staleMask() { return staleMask; },
    get sealWaitMs() { return activeSealWait; },
    get zeroMs() { return zeroMs; },
    handleText,
    handleBinary,
    handleLeave,
    tick: drainDue,
    startMatch,
    exportSnapshot,
    restoreSnapshot,
    close: cancelTimer,
  };
}
