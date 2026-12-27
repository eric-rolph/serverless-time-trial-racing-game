// Two human drivers, optional deterministic AI. The wire never carries a position, a lap time
// or an instruction to move the clock. Only a verified pair can spend ticks.
import { RETIRE, validFlags } from "./online-pedals.js";
import { RACE_REVISION, THREE_LAP_REVISION, raceLaps, raceTicks } from "./online-format.js";

const STEP = 2.5, GROUP = 10, MS = STEP * GROUP;
const WINDOW = 32, MAX_LAG = 700, LIGHTS = 3200;
const HISTORY = 40; // one second of separate input groups
function launchDelay(best, median) {
  return Math.min(500, Math.max(25, 5 * Math.ceil((Math.min(median, best + 25) + 18) / 5)));
}
const text = new TextEncoder();
const hex = bytes => Array.from(bytes, x => x.toString(16).padStart(2, "0")).join("");
const salt = () => hex(crypto.getRandomValues(new Uint8Array(16)));
const nonce = x => typeof x === "string" && /^[a-f0-9]{32}$/.test(x);
const inRange = (v, max, min = 0) => Number.isInteger(v) && v >= min && v <= max;
const bad = "Unexpected driving data. Race void.";
const late = "Connection too slow to verify both cars. Race void.";
const mismatch = "The two simulations disagree. Race void.";

async function digest(session, seat, packet) {
  const bytes = text.encode(JSON.stringify([session, seat, ...packet]));
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
}

function command([, , , , steer, throttle, brake, flags]) {
  return { steer, throttle, brake, flags };
}

export class OnlineRace {
  constructor({ seat, event, send, sample, change, cars = 2, laps = 1, relayed = false, now = () => performance.now() }) {
    Object.assign(this, { seat, event, send, sample, change, now, relayed });
    this.cars = !seat && cars === 4 ? 4 : 2;
    this.revision = !seat && !relayed && laps === 3 ? THREE_LAP_REVISION : RACE_REVISION;
    this.mine = salt();
    this.testSent = [];
    this.testTimes = [];
    this.testIn = 0;
    this.phase = "pairing";
    this.round = 1;
    this.expires = now() + 12000;
    this.frames = new Map();
    this.checks = new Map();
  }

  get laps() { return raceLaps(this.revision); }
  get maxGroups() { return raceTicks(this.revision) / GROUP; }
  open() {
    // Both peers introduce themselves at once. Only the host can select
    // the longer race. A guest confirms the choice with its Ready stamp.
    const revision = this.seat ? RACE_REVISION : this.revision;
    const hello = ["hello", revision, this.seat, this.event, this.mine, this.seat ? 2 : this.cars];
    if (revision === THREE_LAP_REVISION) hello.push(this.laps);
    this.emit(hello);
  }
  emit(data) {
    if (this.phase !== "void" && !this.send(data)) this.fail("Lost connection. Race void.");
  }
  fail(reason = bad) {
    if (this.phase === "void") return;
    if (this.waitAt != null) this.worstWait = Math.max(this.worstWait, this.now() - this.waitAt);
    this.phase = "void";
    this.error = reason;
    this.frames.clear();
    this.verifiedOther?.clear();
    this.change(this);
  }
  // A ready message commits to a freshly reset stock grid. Both sides finish
  // warming shaders and allocating the second kernel before starting the clock.
  ready(world) {
    if (!["lobby", "done"].includes(this.phase) || this.localReady) return;
    if ((world.sims && world.sims.length !== this.cars) || (world.revision ?? RACE_REVISION) !== this.revision) return this.fail(mismatch);
    this.tape = null;
    this.world = world;
    this.result = null;
    this.phase = "lobby";
    this.localReady = world.stamp();
    this.emit(["ready", this.round, this.localReady]);
    this.arm();
  }
  arm() {
    if (this.phase === "void") return;
    if (!this.peerReady || !this.localReady) return this.change(this);
    if (this.peerReady !== this.localReady) return this.fail(mismatch);
    this.phase = "sync";
    this.expires = this.now() + 6000;
    this.change(this);
    this.probes = [];
    if (!this.seat) this.probe();
  }
  probe() {
    const id = this.probes.length;
    this.probes.push({ at: this.now(), id });
    this.emit(["ping", this.round, id]);
  }
  start(delay, zero) {
    this.phase = "lights";
    this.delay = delay;
    this.zero = zero;
    this.localReady = this.peerReady = null;
    this.retiring = false;
    this.latest = this.waitAt = null;
    this.viewTick = -1;
    this.viewFraction = 0;
    this.stalls = this.worstWait = this.reserve = 0;
    this.lastPump = this.frameMs = null;
    this.bridged = 0;
    this.arrivals = [];
    this.burstDelays = [];
    this.jitter = this.trim = this.wakeLag = 0;
    // Only negotiated buffers can contain probe padding. A fixed delay
    // beyond the allowed launch range still needs a sustained route change.
    this.launchPadded = delay >= this.rtt + 30 && delay <= launchDelay(this.rtt, Infinity);
    this.launchTrim = false;
    this.lastArrival = -Infinity;
    this.lastSpike = this.coverThrough = -Infinity;
    this.cover = 0;
    this.exchange = this.rtt;
    this.next = this.incoming = this.disclose = this.reveal = this.checkIn = 0;
    this.otherEnd = this.end = null;
    this.frames.clear();
    this.checks.clear();
    this.lastOther = { steer: 0, throttle: 0, brake: 0, flags: 0 };
    this.lastConfirmedOther = this.lastOther;
    this.verifiedOther = new Map();
    this.change(this);
  }
  receive(p) {
    if (this.phase === "void") return;
    if (!Array.isArray(p) || p.length < 2) return this.fail();
    const [kind, round, i, value] = p;
    if (this.phase === "pairing") {
      const long = this.seat === 1 && !this.relayed && round === THREE_LAP_REVISION;
      if (kind === "hello" && round !== RACE_REVISION && !long) return this.fail("Different game versions. Both drivers should reload.");
      if (kind !== "hello" || (long ? p.length !== 7 || p[6] !== 3 : p.length !== 6) || i !== 1 - this.seat ||
          !(p[5] === 2 || (this.seat && p[5] === 4)) ||
          !nonce(p[4]) || p[4] === this.mine) return this.fail();
      if (value !== this.event) return this.fail("Different circuit, physics or layout. Reload the same dry circuit.");
      if (this.seat) { this.cars = p[5]; this.revision = round; }
      this.session = [this.revision, this.event, this.cars, ...(this.seat ? [p[4], this.mine] : [this.mine, p[4]])];
      if (this.laps > 1) this.session.push(this.laps);
      this.phase = "lobby";
      return this.change(this);
    }
    // One short test while people read the grid. Never hold up Ready.
    // Reliable ordering puts the last echo before the first start lights.
    if (kind === "test" || kind === "echo") {
      if (this.round !== 1 || !["lobby", "sync"].includes(this.phase) ||
          p.length !== 2 || !inRange(round, 11)) return this.fail();
      if (kind === "test") {
        if (this.peerReady || round !== this.testIn++) return this.fail();
        return this.emit(["echo", round]);
      }
      if (round !== this.testTimes.length || round >= this.testSent.length) return this.fail();
      this.testTimes.push(this.now() - this.testSent[round]);
      return;
    }
    if (round !== this.round) return this.fail();
    if (kind === "ready" && p.length === 3 && ["lobby", "done"].includes(this.phase) &&
        !this.peerReady && typeof i === "string" && i.length > 0 && i.length <= 200) {
      this.peerReady = i;
      return this.arm();
    }
    if (this.phase === "sync") {
      // Reference the quickest ping, whose midpoint best estimates its arrival
      // at the guest. Neither peer shares its clock. A delayed final message
      // shortens the lights shown to the guest without delaying their launch.
      if (kind === "ping" && p.length === 3 && this.seat && i === this.probes.length && i < 3) {
        this.probes.push(this.now());
        return this.emit(["pong", round, i]);
      }
      if (kind === "pong" && p.length === 3 && !this.seat && i === this.probes.length - 1) {
        const now = this.now();
        this.probes[i].rtt = now - this.probes[i].at;
        if (this.probes.length < 3) return this.probe();
        const best = this.probes.reduce((a, b) => a.rtt < b.rtt ? a : b);
        if (best.rtt > 450) return this.fail(late);
        // Input groups are 25 ms long, but the physics clock can start on a finer boundary.
        // Leave a frame for dispatch and hashing. Ignore a lone late probe.
        this.rtt = Math.ceil(best.rtt);
        const median = this.probes.map(p => p.rtt).sort((a, b) => a - b)[1];
        const delay = launchDelay(best.rtt, median);
        const zero = now + LIGHTS + best.rtt * .5;
        this.emit(["go", round, delay, best.id, zero - (best.at + best.rtt * .5), this.rtt]);
        if (this.phase !== "void") this.start(delay, zero);
        return;
      }
      if (kind === "go" && p.length === 6 && this.seat && this.probes.length === 3 && inRange(i, 500, 25) &&
          !(i % 5) && inRange(value, 2) && Number.isFinite(p[4]) && inRange(p[5], 450) &&
          i >= p[5] + 18 && i <= p[5] + 47) {
        this.rtt = p[5];
        const zero = this.probes[value] + p[4], remaining = zero - this.now();
        if (remaining < LIGHTS - 1200 || remaining > LIGHTS + 300) return this.fail(late);
        return this.start(i, zero);
      }
      return this.fail();
    }
    if (!["lights", "live", "confirm"].includes(this.phase)) return this.fail();
    if (kind === "check" || kind === "finish") {
      if (p.length !== 4 || !inRange(i, this.maxGroups * GROUP, kind === "finish" ? 0 : 1) || typeof value !== "string" || value.length > 240 ||
          Math.abs(i - this.world.tick) > WINDOW * GROUP || this.otherEnd) return this.fail();
      if (kind === "finish") {
        this.otherEnd = i + "/" + value;
        return this.confirm();
      }
      if (i !== this.checkIn + 400) return this.fail();
      this.checkIn = i;
      return this.compare(i, value);
    }
    // Ignore no stray packets. Each ordered side must commit and disclose
    // consecutive groups, even when the network delivers several together.
    if (!inRange(i, this.maxGroups - 1) || i < Math.floor(this.world.tick / GROUP) ||
        i >= Math.floor(this.world.tick / GROUP) + WINDOW ||
        i * MS > this.now() - this.zero + 200 || this.otherEnd) return this.fail();
    const f = this.frame(i);
    if (kind === "c" && p.length === 4 && i === this.incoming && typeof value === "string" && /^[a-f0-9]{64}$/.test(value)) {
      this.incoming++;
      f.commit = value;
      return this.publish();
    }
    if (kind !== "d" || p.length !== 8 || i !== this.reveal || !f.commit || !f.sent || !nonce(value) ||
        !inRange(p[4], 32767, -32767) || !inRange(p[5], 65535) || !inRange(p[6], 65535) ||
        !validFlags(p[7], p[4], p[5], p[6], this.world.revision)) return this.fail();
    this.reveal++;
    digest(this.session, 1 - this.seat, p).then(hash => {
      if (this.frames.get(i) !== f) return;
      if (hash !== f.commit) return this.fail("An input changed after commitment. Race void.");
      f.other = command(p);
      this.lastOther = f.other;
      if (this.verifiedOther) {
        this.verifiedOther.set(i, f.other);
        const pruneBefore = Math.floor(this.world.tick / GROUP) - WINDOW;
        for (const k of this.verifiedOther.keys()) {
          if (k < pruneBefore) this.verifiedOther.delete(k);
        }
      }
      this.noteArrival(i, f.collectedAt);
    }).catch(() => this.fail());
  }
  // Only a verified pair supplies a link observation. Never change the
  // negotiated lights, input deadlines or commitment order to smooth a frame.
  noteArrival(i, collectedAt) {
    const arrivals = this.arrivals;
    const now = this.now(), elapsed = now - collectedAt;
    // Measure lost time between the fixed sampling deadline and dispatch
    // separately from transit. One late callback should not tax a whole lap.
    // Ignore ordinary timer rounding. Cap a single observation at
    // one group and smooth over about 400 ms of verified pairs.
    const overdue = collectedAt - (this.zero + i * MS);
    this.wakeLag += (Math.max(0, Math.min(MS, overdue - 1.5)) - this.wakeLag) / 16;
    // A batch counts once. The freshest pair estimates transit, but
    // the oldest deadline is the one that can stop the displayed car.
    const bursts = this.burstDelays;
    const fromDeadline = now - (this.zero + i * MS);
    if (now - this.lastArrival < 4) {
      const last = arrivals.length - 1;
      arrivals[last] = Math.min(arrivals[last], elapsed);
      bursts[last] = Math.max(bursts[last], fromDeadline);
    } else {
      arrivals.push(elapsed);
      bursts.push(fromDeadline);
      if (arrivals.length > HISTORY) {
        arrivals.shift();
        bursts.shift();
      }
    }
    this.lastArrival = now;
    // Retransmits can block consecutive groups on an ordered channel.
    // Give recurring bursts up to 55 ms of cover for two seconds.
    if (elapsed > this.delay + 32 && i - this.lastSpike >= 16) {
      if (i - this.lastSpike <= 80) {
        this.cover = Math.min(55, Math.ceil(elapsed - this.delay));
        this.coverThrough = i + 80;
      }
      this.lastSpike = i;
    }
    if (arrivals.length < 9 || i % 4) return;
    // Respond quickly to a rise in the median. The longer window keeps
    // ordinary jitter separate from a persistent change in transit time.
    const typical = arrivals.slice(-9).sort((a, b) => a - b)[4];
    this.exchange = Math.max(0, Math.round(typical));
    const lateBy = Math.ceil(typical - this.delay);
    const floor = i <= this.coverThrough ? this.cover : 0;
    if (arrivals.length === HISTORY) {
      const high = arrivals.slice().sort((a, b) => a - b)[Math.floor(HISTORY * .9)];
      // Both commitment and disclosure can sit behind a busy paint.
      // Allow at most 6 ms per pass. On an idle tab this adds nothing.
      const busy = Math.min(6, this.wakeLag);
      const room = this.delay - high - 2 * busy;
      // Short frames run out of verified inputs sooner. Add at most
      // 5 ms or give back 1 ms per update, preserving the transit readout.
      const cushion = Math.max(-12, 7 - (this.frameMs ?? MS) * .65);
      // Cover recurring late batches by up to four ticks. Leave a
      // tick of slack and avoid adding this to the ordinary allowance.
      const head = bursts.slice().sort((a, b) => a - b)[Math.floor(HISTORY * .9)];
      const burstCover = Math.min(4 * STEP, head - this.delay + cushion - STEP);
      const want = Math.max(0, Math.min(16 + busy, cushion - room), burstCover);
      this.jitter += Math.max(-1, Math.min(5, want - this.jitter));

      // Give back excess launch delay only on a consistently faster
      // connection. Leave 14 ms of headroom and a full input group.
      // Hysteresis prevents a marginal link from switching every update.
      // Two slow start probes can leave substantially more than the
      // normal 18–22 ms above the best RTT. A full history of verified
      // exchanges can pay that excess back without waiting for a route
      // change. Retain the same 14 ms headroom and all existing rate caps.
      const padded = this.launchPadded && room < 40 && (!this.trim || this.launchTrim);
      const threshold = padded ? 14 + STEP : this.trim ? 22 : 40;
      const spare = room >= threshold ? Math.min(padded ? 10 : 100, this.delay - MS, room - 14) : 0;
      // A retry can block a whole run of messages. Observe two fresh
      // seconds after the last spike before reclaiming any launch padding.
      const waiting = padded && (i - this.lastSpike <= 2 * HISTORY ||
        this.reserve > 0 || this.waitAt != null);
      const targetTrim = floor || lateBy > 0 || waiting ? 0 : spare;
      this.launchTrim = padded && (targetTrim > 0 || this.trim > 0);
      const difference = targetTrim - this.trim;
      // Remove delay slowly (time constant about 6.4 s). If the route
      // deteriorates, restore the cushion by up to 5 ms every 100 ms.
      this.trim += difference < 0 ? Math.max(difference, -5) : difference / 64;
    }
    const target = Math.max(floor, this.jitter, lateBy > 0 ? Math.min(150, lateBy + 12) : 0);
    this.reserve = Math.max(target, this.reserve - 5);
  }
  frame(i) {
    if (!this.frames.has(i)) this.frames.set(i, {});
    return this.frames.get(i);
  }
  publish() {
    // A peer cannot wait to see your steering before choosing its own.
    // Commitments include a fresh random salt, seat, session, round and index.
    while (this.phase === "live") {
      const f = this.frames.get(this.disclose);
      if (!f?.sent || !f.commit) break;
      this.disclose++;
      this.emit(f.packet);
    }
  }
  collect(i, latest) {
    const f = this.frame(i);
    f.collectedAt = this.now();
    // Use each group's own deadline. When the device has no timestamp,
    // only the latest due group may use the newly observed reading.
    const q = this.retiring ? { steer: 0, throttle: 0, brake: 0, flags: RETIRE }
      : this.sample(MS / 1000, this.zero + i * MS, latest);
    const p = ["d", this.round, i, salt(), q.steer, q.throttle, q.brake, q.flags];
    f.packet = p;
    f.own = command(p);
    if (!this.retiring) this.latest = f.own;
    digest(this.session, this.seat, p).then(hash => {
      if (this.frames.get(i) !== f || this.phase !== "live") return;
      f.hash = hash;
      // WebCrypto promises may complete out of order.
      while (this.frames.get(this.outgoing)?.hash && this.phase === "live") {
        const n = this.outgoing++, row = this.frames.get(n);
        row.sent = true;
        this.emit(["c", this.round, n, row.hash]);
      }
      this.publish();
    }).catch(() => this.fail());
  }
  get remaining() { return this.zero - this.now(); }
  // The display and input timer share one cursor. Only the display
  // can open the lights. A timer cannot start a race on its own.
  get nextInputAt() {
    return this.phase === "live" && this.next < this.maxGroups ? this.zero + this.next * MS : Infinity;
  }
  collectDue(now = this.now()) {
    if (this.phase !== "live") return;
    const elapsed = now - this.zero;
    const lag = elapsed - this.delay - this.world.tick * STEP;
    if (lag + this.trim + this.bridged > MAX_LAG || this.checks.size > 2) return this.fail(late);
    while (this.next < this.maxGroups && this.next * MS <= elapsed) {
      if (this.next - Math.floor(this.world.tick / GROUP) >= WINDOW) return this.fail(late);
      const i = this.next++;
      this.collect(i, this.next === this.maxGroups || this.next * MS > elapsed);
    }
    return lag;
  }
  // If painting stalls but the input timer still runs, spend at most one
  // group per due wake. Keep the network cushion, never use launch trim,
  // and do not manufacture a missing-input stall while waiting for a paint.
  bridgeFrame(now, lag, advance) {
    if (!advance || this.phase !== "live" || this.lastPump == null || !this.world.tick) return;
    const gap = now - this.lastPump;
    // A short paint after a hitch can leave a backlog. If fresh input
    // just arrived, use one wake to repay time already owed at that paint.
    // Never anticipate the next group or eat into the jitter reserve.
    const recovery = !this.bridged && gap >= MS / 2 &&
      lag - this.reserve - gap > MS / 2 && now - this.lastArrival <= MS;
    if (gap > 250 || (gap < 2 * MS && !recovery)) return;
    const tick = this.world.tick;
    let count = Math.min(GROUP, Math.floor((lag - this.reserve) / STEP));
    if (!(count > 0)) return;
    const i = Math.floor(tick / GROUP), first = this.frames.get(i);
    if (!first?.own || !first.other) return;
    const left = GROUP - tick % GROUP;
    if (count > left) {
      const next = this.frames.get(i + 1);
      if (!next?.own || !next.other) count = left;
    }
    this.budget = count * STEP;
    try {
      advance(this, now);
    } finally {
      // Count time already advanced against both the next frame's budget
      // and the original display timeout. Never hide a prolonged blackout.
      this.bridged += (this.world.tick - tick) * STEP;
      this.budget = 0;
    }
  }
  pump() {
    const now = this.now();
    if (["pairing", "sync", "confirm"].includes(this.phase) && now > this.expires) return this.fail(late);
    if (this.phase === "lobby" && this.round === 1 && !this.localReady &&
        this.testSent.length < 12 && (!this.testSent.length || now - this.testSent.at(-1) >= 200)) {
      const seq = this.testSent.push(now) - 1;
      this.emit(["test", seq]);
    }
    if (this.phase === "lights" && now >= this.zero) {
      this.phase = "live";
      this.outgoing = 0;
      this.change(this);
    }
    const lag = this.collectDue(now);
    if (this.phase !== "live") return;
    // Only limit catch-up. The shared start, sample deadlines, timeout,
    // input order, checkpoints and final tick remain independent of jitter.
    const gap = this.lastPump == null ? 0 : now - this.lastPump;
    this.lastPump = now;
    // A long render or a drained network queue must not teleport the field
    // through a corner. Base recovery on the preceding display cadence.
    // Unspent time remains in lag, so no 400 Hz tick or control is skipped.
    // Keep moving as the buffer grows. Bank at most a quarter of the
    // current frame when verified input is available. Never borrow time.
    let paid = this.trim;
    if (this.launchTrim && paid > 0) {
      // Keep part of the last confirmed group moving until its normal
      // boundary if the following pair is still in flight. Never commit
      // the last tick earlier on the strength of old timing observations.
      const cursor = now - this.zero - this.delay;
      const next = Math.floor(cursor / MS) + 1;
      const margin = next * MS - cursor;
      // A consumed group has already been verified and evicted.
      if (this.world.tick < next * GROUP && !this.frames.get(next - 1)?.other) paid = 0;
      else if (margin < 3 * paid && !this.frames.get(next)?.other) paid = margin / 3;
    }
    const available = Math.max(0, lag + paid);
    const pace = this.world.tick ? Math.min(available, gap * 0.75) : 0;
    const target = Math.max(available - this.reserve, pace);
    // A second pump in the same paint must not initialise the estimator
    // with a fraction of a millisecond and starve a slower display.
    if (gap > 0 && this.frameMs == null) this.frameMs = Math.max(MS / 3, Math.min(100, gap));
    const limit = Math.max(MS, STEP * Math.ceil(1.6 * (this.frameMs ?? MS) / STEP));
    // A short paint following a long frame can otherwise spend nearly
    // two frames of physics at once. Carry the rest of the debt forward.
    const remaining = Math.max(0, gap + MS / 2 - this.bridged);
    this.budget = Math.min(target, limit, this.world.tick ? remaining : limit);
    this.bridged = 0;
    if (gap > 0) this.frameMs += (Math.min(gap, 2 * this.frameMs, 125) - this.frameMs) / 8;
  }
  // A larger reserve or a missing pair can shrink the leftover fraction
  // without changing the two snapshots. Never redraw earlier motion or
  // predict past the current verified state. This does not spend time.
  viewAlpha(fraction) {
    const tick = this.world.tick;
    const next = this.waitAt == null ? Math.max(0, Math.min(1, fraction)) : 1;
    this.viewFraction = tick === this.viewTick ? Math.max(this.viewFraction, next) : next;
    this.viewTick = tick;
    return this.viewFraction;
  }
  // The render loop may request fewer ticks. No frame can make time run
  // faster, skip a missing input, or replace an input that was already used.
  step(onInput) {
    if (this.phase !== "live" || !(this.budget >= STEP)) return null;
    const world = this.world, i = Math.floor(world.tick / GROUP), f = this.frames.get(i);
    if (!f?.other || !f.own) {
      // A wait has already restored part of the original buffer. Keep
      // that time instead of rushing into the next missing group.
      if (this.trim) {
        const remaining = world.tick * STEP + this.delay - (this.now() - this.zero);
        this.trim = Math.min(this.trim, Math.max(0, remaining));
      }
      if (this.waitAt == null) {
        ++this.stalls;
        this.waitAt = this.now();
      }
      return null;
    }
    if (this.waitAt != null) {
      this.worstWait = Math.max(this.worstWait, this.now() - this.waitAt);
      this.waitAt = null;
    }
    this.budget -= STEP;
    const pair = this.seat ? [f.other, f.own] : [f.own, f.other];
    this.lastConfirmedOther = this.seat ? pair[0] : pair[1];
    if (world.tick % GROUP === 0) this.tape?.record(pair);
    if (pair.some(q => q.flags === RETIRE)) {
      const opponent = pair[0].flags === RETIRE ? 1 : 0;
      const winner = pair[0].flags === pair[1].flags || world.out?.[opponent] ? -1 : opponent;
      this.finish({ winner, reason: "Retirement", tick: world.tick });
      return null;
    }
    // One local timing per verified group, excluding waits and retirement.
    if (world.tick % GROUP === 0) onInput?.(this.zero + i * MS, f.collectedAt, this.now());
    world.step(pair);
    if (world.tick % GROUP === 0) this.frames.delete(i);
    if (world.result) this.finish(world.result);
    else if (world.tick % 400 === 0) {
      const mark = world.stamp();
      this.emit(["check", this.round, world.tick, mark]);
      this.compare(world.tick, mark);
    }
    return pair;
  }
  compare(i, value) {
    if (!this.checks.has(i)) this.checks.set(i, value);
    else if (this.checks.get(i) === value) this.checks.delete(i);
    else this.fail(mismatch);
  }
  finish(result) {
    const stamp = JSON.stringify([this.world.stamp(), result.winner, result.reason]);
    this.phase = "confirm";
    this.expires = this.now() + 3500;
    this.outcome = result;
    this.end = result.tick + "/" + stamp;
    this.emit(["finish", this.round, result.tick, stamp]);
    this.confirm();
  }
  confirm() {
    if (!this.end || !this.otherEnd || this.phase !== "confirm") return;
    if (this.end !== this.otherEnd || this.checks.size) return this.fail(mismatch);
    this.phase = "done";
    this.result = this.outcome;
    this.round++;
    this.frames.clear();
    this.verifiedOther?.clear();
    this.change(this);
  }
}

// Wake for the next 25 ms input slot even if a slow display has no
// frame due. Always recheck the local deadline. Late timers and drawing
// in the same turn can never sample or publish the same slot twice.
export function startInputClock(race, observeHardware, advance) {
  let timer, cancelled = false;
  function arm() {
    const at = race.nextInputAt;
    if (!cancelled && Number.isFinite(at)) timer = setTimeout(wake, Math.max(1, Math.ceil(at - race.now())));
  }
  function wake() {
    if (cancelled || race.phase !== "live") return;
    if (race.nextInputAt <= race.now()) observeHardware?.();
    const before = race.next, now = race.now();
    const lag = race.collectDue(now);
    if (advance && race.next > before) race.bridgeFrame?.(now, lag, advance);
    arm();
  }
  arm();
  return () => { cancelled = true; clearTimeout(timer); };
}
