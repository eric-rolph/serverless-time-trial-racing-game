// The spare front-row seat is driven locally. It never joins the peer
// input exchange. The local replay stores the commands it actually used.
import { TICK_RATE } from "./sim.js";
import { RACE_REVISION, THREE_LAP_REVISION, raceLaps, raceTicks } from "./online-format.js";
import { RETIRE } from "./online-pedals.js";
import { ClubDriver } from "./club-driver.js";
import { onlineGridSlot } from "./online-grid-layout.js";

export function practiceDriver(track, count) {
  const driver = new ClubDriver(track, 1);
  driver.lane = Math.round(100 * onlineGridSlot(track, 1, count).lat);
  return driver;
}

const GROUP = 10, STEP = 1000 / TICK_RATE, PERIOD = GROUP * STEP;
const retire = Object.freeze({ steer: 0, throttle: 0, brake: 0, flags: RETIRE });
const stopped = Object.freeze({ steer: 0, throttle: 0, brake: 65535, flags: 0 });

// A local grid uses OnlineWorld, the same raw command recording and the
// same fixed sampling deadlines as a duel. There is no connection, peer
// clock or peer verification. A practice finish stays in this dialog.
export class GridPractice {
  constructor({ event, sample, change, cars = 2, laps = 1, now = () => performance.now() }) {
    this.event = event;
    this.sample = sample;
    this.change = change;
    this.cars = cars === 4 ? 4 : 2;
    this.revision = laps === 3 ? THREE_LAP_REVISION : RACE_REVISION;
    this.now = now;
    this.practice = true;
    this.seat = 0;
    this.phase = "lobby";
    this.round = 1;
    this.testTimes = [];
    this.stalls = this.worstWait = this.delay = this.rtt = 0;
  }

  get laps() { return raceLaps(this.revision); }
  get remaining() { return this.zero - this.now(); }
  get nextInputAt() {
    return this.phase === "live" && this.next < raceTicks(this.revision) / GROUP
      ? this.zero + this.next * PERIOD : Infinity;
  }

  ready(world) {
    if (this.phase !== "lobby" && this.phase !== "done") return;
    if (world.sims.length !== this.cars || world.revision !== this.revision || world.tick !== 0)
      return this.fail("Could not set up the practice grid.");
    this.world = world;
    this.driver = practiceDriver(world.track, this.cars);
    this.queue = [];
    this.next = this.budget = 0;
    this.retiring = false;
    this.latest = this.pair = this.result = null;
    this.zero = this.now() + 3200;
    this.phase = "lights";
    this.change(this);
  }

  pause() {
    if (this.phase !== "live" && this.phase !== "lights") return;
    this.resumePhase = this.phase;
    this.pausedAt = this.now();
    // Blur can reach us before the next draw or timer. Keep a partial
    // command already on the tape, but never play a backlog of held
    // throttle after the driver has let go during the interruption.
    if (this.phase === "live" && this.pausedAt - this.zero - this.world.tick * STEP >= PERIOD) {
      this.zero = this.pausedAt - this.world.tick * STEP;
      this.next = Math.ceil(this.world.tick / GROUP);
      this.queue.length = this.budget = 0;
      this.latest = null;
    }
    this.phase = "paused";
    this.change(this);
  }

  resume() {
    if (this.phase !== "paused") return;
    const held = Math.max(0, this.now() - this.pausedAt);
    this.zero += held;
    // Commands sampled just before pause still own their slots. Move
    // their clocks with the start and exclude the interruption.
    for (const q of this.queue) {
      q.at += held;
      q.collected += held;
    }
    this.phase = this.resumePhase;
    // Resume an existing tape. Announcing lights would make a fresh one.
    if (this.phase === "live") this.change(this);
  }

  collectDue(now = this.now()) {
    if (this.phase !== "live") return;
    const lag = now - this.zero - this.world.tick * STEP;
    // A local grid can wait for the driver. After a suspension, cut
    // only unplayed commands. Finish a partial group with the inputs
    // already on tape. Never race through a corner to catch up.
    if (lag > 700) return this.pause();
    while (this.nextInputAt <= now) {
      const at = this.nextInputAt;
      const latest = at + PERIOD > now;
      this.latest = this.sample(PERIOD / 1000, at, latest);
      this.queue.push({ command: this.latest, at, collected: this.now() });
      this.next++;
    }
    return lag;
  }

  pump() {
    const now = this.now();
    if (this.phase === "lights" && now >= this.zero) {
      this.phase = "live";
      this.change(this);
    }
    const lag = this.collectDue(now);
    if (this.phase !== "live") return;
    // Match solo driving's 100-tick ceiling. At <10 fps a 100 ms
    // budget used to accumulate delay on every draw until the grid
    // paused. Skip whole, unplayed input slots on a slow draw only.
    // Keep a partial command on the tape, the newest controls and
    // the real timestamps of every surviving sample. A timer wake
    // alone must never hide a genuine suspension from collectDue.
    // The clock has no samples past the time limit. Never skip past
    // the last command that can actually be driven.
    const due = Math.min(lag, (raceTicks(this.revision) - this.world.tick) * STEP);
    const skip = Math.max(0, Math.ceil((due - 250) / PERIOD));
    if (skip) {
      this.zero += skip * PERIOD;
      this.queue.splice(0, skip);
      this.next -= skip;
    }
    this.budget = due - skip * PERIOD;
  }

  step(onInput) {
    if (this.phase !== "live" || !(this.budget >= STEP)) return null;
    const world = this.world;
    if (world.tick % GROUP === 0) {
      const issued = this.queue.shift();
      if (!issued) return null;
      // Once the only human is eliminated there is no reason to sit
      // through another lap. Record an ordinary retirement on the next
      // command boundary so that the replay can verify the whole prefix.
      const ending = this.retiring || world.out[0];
      if (!world.out[1]) this.driver.decide(world);
      this.pair = [ending ? retire : issued.command, world.out[1] ? stopped : this.driver];
      this.tape?.record(this.pair);
      if (ending) {
        this.finish({ winner: world.out[1] ? -1 : 1, reason: "Retirement", tick: world.tick });
        return null;
      }
      onInput?.(issued.at, issued.collected, this.now());
    }
    this.budget -= STEP;
    world.step(this.pair);
    if (world.result) this.finish(world.result);
    return this.pair;
  }

  finish(result) {
    this.result = result;
    this.round++;
    this.phase = "done";
    this.change(this);
  }

  fail(message) {
    if (this.phase === "done" || this.phase === "void") return;
    this.error = message;
    this.phase = "void";
    this.change(this);
  }
}
