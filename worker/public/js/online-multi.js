// Client engine for 2–8 human multiplayer rooms powered by the tick-ordering hub
// (Cloudflare Durable Object RaceRoom or local tools/multi-hub.mjs).
//
// Features:
//   - NTP-style min-RTT clock offset + smoothed jitter-aware adaptive inputLeadMs
//   - Automatic seat-reclaim metadata (rejoinToken) for seamless Wi-Fi drop recovery
//   - Ephemeral driver names for lobby, live standings, and podium
//   - Compact binary sealed group stream with zero stalling on slower peers
import { RETIRE } from "./online-pedals.js";
import { MULTI_REVISION, MULTI_THREE_LAP_REVISION, raceLaps, raceTicks } from "./online-format.js";
import {
  GROUP_MS,
  GROUP_TICKS,
  NEUTRAL_INPUT,
  SEAL_HISTORY_LIMIT,
  decodeSealedGroup,
  encodeClientInput,
  sanitizeDriverLabel,
} from "./online-room-protocol.js";

import { RaceDistance } from "./race-distance.js";

// The race ends on the leader's finish tick. Use the same timing planes as
// the tower, never the predicted car or an invented crossing time.
export function roomClassification(race) {
  const { world, result } = race;
  const route = world?.track ? new RaceDistance(world.track) : null;
  const laps = world?.laps ?? race.laps;
  const rows = race.seats.map(s => {
    const i = s.seat, state = world?.states[i];
    const out = !!world?.out[i], done = world?.completedLaps[i] ?? 0;
    const finished = !out && done >= laps;
    const length = route?.length || 1;
    const distance = finished ? laps * length : !state ? 0 :
      route?.length ? route.at(state, done) : done + state.lapProgress;
    return { ...s, won: result.winner === i, out, finished, distance, progress: distance / length,
      finishTick: finished ? world.lastLapTick[i] : Infinity };
  });
  rows.sort((a, b) => b.won - a.won || a.out - b.out || b.finished - a.finished ||
    a.finishTick - b.finishTick || b.distance - a.distance || a.seat - b.seat);
  for (let i = 0; i < rows.length; ++i) {
    const row = rows[i], prev = rows[i-1];
    row.place = prev && row.out === prev.out && row.won === prev.won &&
      row.finishTick === prev.finishTick && row.distance === prev.distance ? prev.place : i + 1;
  }
  return rows;
}

const STEP_MS = 2.5;
const MAX_CATCHUP_GROUPS = 24;

const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));

export class OnlineMultiRace {
  constructor({ event, name = "", sendText, sendBinary, sample, change, laps = 1, now = () => performance.now() }) {
    Object.assign(this, { event, sendText, sendBinary, sample, change, now });
    this.isMulti = true;
    this.requests = [];
    this.name = sanitizeDriverLabel(name, "");
    this.names = [];
    this.rejoinToken = null;
    this.seat = -1;
    this.host = 0;
    this.code = "";
    this.cars = 2;
    this.laps = laps === 3 ? 3 : 1;
    this.revision = this.laps === 3 ? MULTI_THREE_LAP_REVISION : MULTI_REVISION;
    this.seats = [];
    this.phase = "pairing"; // pairing | lobby | lights | live | done | void
    this.error = null;
    this.world = null;
    this.rollback = null;
    this.result = null;
    this.localReady = false;
    this.retiring = false;
    this.terminal = null;
    this.round = 1;
    this.nextGrid = null;

    // Clock sync (NTP min-RTT offset + jitter pad for real Wi-Fi variance).
    this.rtt = 0;
    this.exchange = 0;
    this.jitterMs = 0;
    this.clockOffsetMs = 0; // estimated (serverNow - localNow)
    this.inputLeadMs = 15;
    this.pingSeq = 0;
    this.pingSent = new Map();
    this.pingSamples = [];
    this.lastPingAt = -Infinity;

    // Race clocks & confirmed sealed group stream.
    this.zero = 0;
    this.delay = 0;
    this.next = 0;
    this.sealed = new Map();      // group -> { group, count, activeMask, staleMask, inputs }
    this.ownInputs = new Map();   // group -> input
    this.lastConfirmedInputs = [];
    this.lastConfirmedStaleMask = 0;
    this.activeMask = 0;
    this.staleMask = 0;
    this.latest = null;
    this.stalls = 0;
    this.worstWait = 0;
    this.reserve = 0;
    this.budget = 0;
    this.sealWaitMs = 75;
    this.desyncTick = null;
  }

  get maxGroups() { return raceTicks(this.revision) / GROUP_TICKS; }
  get remaining() { return this.zero - this.now(); }
  get nextInputAt() {
    if (!this.world || this.terminal) return Infinity;
    if (this.next - Math.floor(this.world.tick / GROUP_TICKS) >= MAX_CATCHUP_GROUPS) return this.now() + GROUP_MS;
    return this.phase === "live" && this.next < this.maxGroups
      ? this.zero + this.next * GROUP_MS - this.inputLeadMs
      : Infinity;
  }

  open(create = false) {
    this.sendText({ t: create ? "create" : "join", event: this.event, laps: this.laps, name: this.name });
    this._sendPing();
  }

  rejoin() {
    if (this.seat < 0 || !this.rejoinToken || !this.code) return false;
    const fromGroup = Math.floor((this.world?.tick ?? 0) / GROUP_TICKS);
    this.sendText({
      t: "rejoin",
      code: this.code,
      seat: this.seat,
      token: this.rejoinToken,
      fromGroup,
    });
    this._sendPing();
    return true;
  }

  _sendPing() {
    const t = this.now();
    this.lastPingAt = t;
    const seq = this.pingSeq++;
    this.pingSent.set(seq, t);
    if (this.pingSent.size > 16) {
      const oldest = Math.min(...this.pingSent.keys());
      this.pingSent.delete(oldest);
    }
    this.sendText({ t: "ping", seq, rtt: this.rtt });
  }

  _onPong(seq, serverNow, sealWaitMs) {
    const sentAt = this.pingSent.get(seq);
    if (sentAt == null) return;
    this.pingSent.delete(seq);
    const recvAt = this.now();
    const rtt = Math.max(0, recvAt - sentAt);
    const offset = serverNow - (sentAt + rtt * 0.5);
    this.pingSamples.push({ rtt, offset });
    if (this.pingSamples.length > 8) this.pingSamples.shift();
    let best = this.pingSamples[0];
    let worstRtt = best.rtt;
    for (let i = 1; i < this.pingSamples.length; ++i) {
      const s = this.pingSamples[i];
      if (s.rtt < best.rtt) best = s;
      if (s.rtt > worstRtt) worstRtt = s.rtt;
    }
    this.rtt = Math.round(best.rtt);
    this.exchange = Math.round(rtt);
    const rawJitter = Math.min(35, Math.max(0, worstRtt - best.rtt));
    this.jitterMs = Math.round(this.jitterMs + (rawJitter - this.jitterMs) * 0.4);
    this.clockOffsetMs = best.offset;
    // Target landing one-way RTT + small pad + half of observed jitter ahead of hub seal.
    this.inputLeadMs = Math.round(clamp(best.rtt * 0.5 + 10 + this.jitterMs * 0.5, 10, 190));
    if (Number.isFinite(sealWaitMs)) this.sealWaitMs = sealWaitMs;
    if (this.phase === "lights" && this.serverZeroMs) {
      this.zero = this.serverZeroMs - this.clockOffsetMs;
    }
  }

  fail(reason = "Lost connection to race room.") {
    if (this.phase === "void") return;
    this.phase = "void";
    this.nextGrid = null;
    this.error = reason;
    this.sealed.clear();
    this.ownInputs.clear();
    this.change(this);
  }

  ready(world) {
    if (!["lobby", "done"].includes(this.phase) || this.localReady) return;
    this.world = world;
    this.result = null;
    this.localReady = true;
    this.sendText({ t: "ready", on: true });
    this.change(this);
  }

  admit(id, allow) {
    if (this.phase === "lobby" && this.seat === this.host && this.requests.some(r => r.id === id)) {
      this.sendText({ t: "admit", id, allow });
    }
  }

  startNow() {
    if (this.phase === "lobby" && this.seat === this.host) {
      this.sendText({ t: "start" });
    }
  }

  setLaps(laps) {
    if (this.phase === "lobby" && this.seat === this.host) {
      this.sendText({ t: "laps", laps: laps === 3 ? 3 : 1 });
    }
  }

  requestRematch() {
    if (this.phase === "done") {
      this.sendText({ t: "rematch", zeroMs: this.serverZeroMs });
    }
  }

  driverName(seat) {
    return this.names[seat] || this.seats[seat]?.name || ("Driver " + (seat + 1));
  }

  ghostedCount() {
    let n = 0;
    for (let m = this.staleMask; m; m &= m - 1) n++;
    return n;
  }

  // The hub can compact seats without waiting for a retired driver's
  // last paint. Preserve the wire order through a rapid start, including
  // its first sealed controls. Never let a stalled tab grow this unbounded.
  deferGrid(message) {
    this.nextGrid ??= [];
    if (this.nextGrid.length >= SEAL_HISTORY_LIMIT) return this.fail("Rematch too far behind. Rejoin the room.");
    this.nextGrid.push(message);
  }

  receiveText(msg) {
    if (this.phase === "void") return;
    if (!msg || typeof msg !== "object") return;
    if (this.nextGrid && msg.t !== "err" && msg.t !== "pong") return this.deferGrid(msg);
    if (this.terminal && this.phase !== "done" &&
        (msg.t === "seat" || (msg.t === "lobby" && msg.phase === "lobby"))) return this.deferGrid(msg);
    switch (msg.t) {
      case "requests":
        if (this.phase !== "lobby" || this.seat !== this.host || !Array.isArray(msg.drivers)) return;
        this.requests = msg.drivers;
        this.change(this);
        break;
      case "welcome":
        this.code = msg.code;
        this.seat = msg.seat;
        this.host = msg.host;
        this.rejoinToken = msg.token || null;
        this.name = msg.name || this.name;
        this.laps = msg.laps;
        this.revision = msg.revision;
        this.clockOffsetMs = msg.serverNow - this.now();
        this.phase = "lobby";
        this.change(this);
        break;
      case "rejoined":
        this.code = msg.code;
        this.seat = msg.seat;
        this.host = msg.host;
        this.revision = msg.revision;
        this.laps = msg.laps;
        this.cars = msg.cars;
        if (Array.isArray(msg.names)) this.names = msg.names;
        this.sealWaitMs = msg.sealWaitMs ?? this.sealWaitMs;
        this.serverZeroMs = msg.zeroMs;
        if (!this.pingSamples.length) this.clockOffsetMs = msg.serverNow - this.now();
        this.zero = msg.zeroMs - this.clockOffsetMs;
        // Inputs sampled while the socket was down never reached the hub.
        // Refill from its cursor. Do not wait for speculative input to expire.
        this.next = msg.nextGroup;
        this.ownInputs.clear();
        this.latest = null;
        this.terminal = null;
        this.phase = this.now() >= this.zero ? "live" : "lights";
        this.change(this);
        break;
      case "seat":
        this.seat = msg.seat;
        this.host = msg.host;
        // The following lobby carries the matching roster.
        if (this.phase !== "done") this.change(this);
        break;
      case "lobby":
        this.code = msg.code;
        this.host = msg.host;
        this.laps = msg.laps;
        this.revision = msg.revision;
        if (Number.isFinite(msg.sealWaitMs)) this.sealWaitMs = msg.sealWaitMs;
        this.seats = Array.isArray(msg.seats) ? msg.seats : [];
        this.names = this.seats.map((s, i) => s.name || ("Driver " + (i + 1)));
        this.cars = Math.max(2, this.seats.length);
        if (msg.phase === "lobby") this.localReady = !!this.seats[this.seat]?.ready;
        if (this.phase === "done" && msg.phase === "lobby") {
          this.world = this.rollback = this.terminal = null;
          this.phase = "lobby";
          this.result = null;
          this.localReady = false;
          this.round++;
        }
        this.change(this);
        break;
      case "pong":
        if (typeof msg.seq === "number" && typeof msg.serverNow === "number") {
          this._onPong(msg.seq, msg.serverNow, msg.sealWaitMs);
        }
        break;
      case "start":
        this.requests = [];
        this.code = msg.code;
        this.revision = msg.revision;
        this.laps = raceLaps(msg.revision);
        this.cars = msg.cars;
        if (Array.isArray(msg.names)) this.names = msg.names;
        this.sealWaitMs = msg.sealWaitMs ?? 75;
        this.serverZeroMs = msg.zeroMs;
        if (!this.pingSamples.length) this.clockOffsetMs = msg.serverNow - this.now();
        this.zero = msg.zeroMs - this.clockOffsetMs;
        this.delay = Math.round(this.inputLeadMs);
        this.localReady = false;
        this.retiring = false;
        this.terminal = null;
        this.result = null;
        this.next = 0;
        this.sealed.clear();
        this.ownInputs.clear();
        this.lastConfirmedInputs = Array.from({ length: this.cars }, () => NEUTRAL_INPUT);
        this.lastConfirmedStaleMask = 0;
        this.activeMask = (1 << this.cars) - 1;
        this.staleMask = 0;
        this.latest = null;
        this.stalls = 0;
        this.worstWait = 0;
        this.desyncTick = null;
        this.phase = "lights";
        this.change(this);
        break;
      case "end":
        if (this.phase === "live" || this.phase === "lights") {
          // WebSocket ordering delivers the last group before "end", but
          // that group can still be waiting for the next render.
          this.terminal = { winner: -1, reason: msg.reason ?? "Ended", tick: msg.tick ?? 0 };
          if ((this.world?.tick ?? 0) >= this.terminal.tick) this.finish(this.world?.result ?? this.terminal);
        }
        break;
      case "desync":
        this.desyncTick = msg.tick;
        if (this.phase === "done") this.change(this);
        break;
      case "err":
        this.fail(msg.msg || "Room error.");
        break;
    }
  }

  receiveBinary(bytes) {
    if (this.nextGrid) return this.deferGrid(bytes);
    if (this.phase !== "live" && this.phase !== "lights") return;
    const frame = decodeSealedGroup(bytes);
    if (!frame || frame.count !== this.cars || frame.group >= this.maxGroups ||
        frame.group < Math.floor((this.world?.tick ?? 0) / GROUP_TICKS)) return;
    this.sealed.set(frame.group, frame);
    this.activeMask = frame.activeMask;
    this.staleMask = frame.staleMask;
  }

  collectDue(now = this.now()) {
    if (this.phase !== "live" || !this.world || this.terminal) return 0;
    const elapsed = now - this.zero + this.inputLeadMs;
    const maxG = this.maxGroups;
    const confirmedGroup = Math.floor(this.world.tick / GROUP_TICKS);
    this.next = Math.max(this.next, confirmedGroup);
    while (this.next < maxG && this.next * GROUP_MS <= elapsed && this.next - confirmedGroup < MAX_CATCHUP_GROUPS) {
      const g = this.next++;
      const latest = this.next === maxG || this.next * GROUP_MS > elapsed;
      const q = this.retiring
        ? { steer: 0, throttle: 0, brake: 0, flags: RETIRE }
        : this.sample(GROUP_MS / 1000, this.zero + g * GROUP_MS, latest);
      this.ownInputs.set(g, q);
      if (!this.retiring) this.latest = q;
      this.sendBinary(encodeClientInput(g, q));
      const pruneBefore = confirmedGroup - 4;
      if (this.ownInputs.size > 64) {
        for (const k of this.ownInputs.keys()) if (k < pruneBefore) this.ownInputs.delete(k);
      }
    }
    return now - this.zero;
  }

  pump() {
    const now = this.now();
    const pingPeriod = this.phase === "live" ? 1000 : 250;
    if ((this.phase === "lobby" || this.phase === "lights" || this.phase === "live") && now - this.lastPingAt >= pingPeriod) {
      this._sendPing();
    }
    if (this.phase === "lights" && now >= this.zero) {
      this.phase = "live";
      this.change(this);
    }
    if (this.phase === "live") {
      this.collectDue(now);
      const g = Math.floor((this.world?.tick ?? 0) / GROUP_TICKS);
      this.budget = this.sealed.has(g) ? GROUP_MS * MAX_CATCHUP_GROUPS : 0;
    }
  }

  step() {
    if (this.phase !== "live" || !this.world) return null;
    const g = Math.floor(this.world.tick / GROUP_TICKS);
    const frame = this.sealed.get(g);
    if (!frame) {
      this.budget = 0;
      return null;
    }
    this.budget = Math.max(0, this.budget - STEP_MS);
    this.world.step(frame.inputs, undefined, undefined, frame.staleMask);
    if (this.world.tick % GROUP_TICKS === 0) {
      this.lastConfirmedInputs = frame.inputs.map(q => (q.flags === RETIRE ? NEUTRAL_INPUT : q));
      this.lastConfirmedStaleMask = frame.staleMask;
    }
    if (this.world.result || this.terminal && this.world.tick >= this.terminal.tick) {
      this.finish(this.world.result ?? this.terminal);
      return frame.inputs;
    }
    if (!this.nextGrid && this.world.tick % 400 === 0) {
      this.sendText({ t: "chk", tick: this.world.tick, stamp: this.world.stamp(), zeroMs: this.serverZeroMs });
    }
    return frame.inputs;
  }

  finish(result) {
    this.result = result;
    this.phase = "done";
    if (this.world?.result && !this.nextGrid) {
      this.sendText({ t: "chk", final: true, tick: this.world.tick, stamp: this.world.stamp(), zeroMs: this.serverZeroMs });
    }
    this.change(this);
    // Let the caller finish lap timing and reconcile the old world first.
    const grid = this.nextGrid;
    if (grid) queueMicrotask(() => {
      if (this.nextGrid !== grid) return;
      this.nextGrid = null;
      for (const message of grid) {
        if (message instanceof Uint8Array || message instanceof ArrayBuffer) this.receiveBinary(message);
        else this.receiveText(message);
      }
    });
  }

  viewAlpha(fraction) {
    return this.rollback ? this.rollback.alpha : Math.max(0, Math.min(1, fraction));
  }

  metrics() {
    return {
      seat: this.seat,
      code: this.code,
      cars: this.cars,
      rtt: this.rtt,
      exchange: this.exchange,
      jitterMs: this.jitterMs,
      sealWaitMs: this.sealWaitMs,
      clockOffsetMs: Math.round(this.clockOffsetMs),
      inputLeadMs: this.inputLeadMs,
      tick: this.world?.tick ?? 0,
      predictTick: this.rollback?.world.tick ?? null,
      rollbacks: this.rollback?.rollbacks ?? 0,
      selectiveRollbacks: this.rollback?.selectiveRollbacks ?? 0,
      fullRollbacks: this.rollback?.fullRollbacks ?? 0,
      predictionHits: this.rollback?.predictionHits ?? 0,
      maxRollbackTicks: this.rollback?.maxRollbackTicks ?? 0,
      lastRollbackMs: this.rollback?.lastRollbackMs ?? 0,
      ghostedMask: this.staleMask,
      ghostedCount: this.ghostedCount(),
      activeMask: this.activeMask,
      desyncTick: this.desyncTick,
    };
  }
}
