// The AI race report is local to this result screen. Capture discrete
// events on the race clock. Keep neither the live standings pool nor any
// driver name, user key, network address or radio transcript.
import { driverWheelIndices } from "./telemetry.js";
import { StandingStart } from "./standing-start.js";

const ms = value => Number.isFinite(value) ? Math.round(value) : null;
const duration = value => value > 0 ? ms(value) : null;
const tyre = code => ["S", "M", "H", "W"].includes(code) ? code : null;
const percent = fraction => Number.isFinite(fraction) ?
  Math.min(100, Math.max(0, Math.round(10000 * fraction) / 100)) : null;

function reading(race, sim, state) {
  const corners = driverWheelIndices(state);
  const life = i => race.tyreWearRate > 0 ? percent(1 - sim.tireWear(i)) : null;
  return {
    atMs: ms(race.raceElapsedMs), compound: tyre(race.wet ? "W" : race.playerCompound),
    tyreLifePct: { FL: life(corners[0]), FR: life(corners[1]), RL: life(corners[2]), RR: life(corners[3]) },
    batteryPct: percent(sim.energy()),
  };
}

const decisions = race => race.stewards.list().map(({ who, reason, seconds, timeSec, lap }) => ({
  driver: who, lap, reason, seconds, atMs: ms(timeSec * 1000),
}));

export class RaceReport {
  reset() {
    this.laps = [];
    this.start = new StandingStart();
    this.services = [];
    this.pending = null;
    this.closed = false;
    this.frozenDecisions = null;
    this.stoppedAtMs = null;
    this.suspensions = [];
  }

  lap(race, sim, state, number, time, flag = false) {
    if (this.closed || !this.laps) return;
    if (number > (this.laps.at(-1)?.number ?? 0) && time > 0) {
      this.laps.push({ number, lapMs: duration(time), ...reading(race, sim, state) });
    }
    if (flag) this.closed = true;
  }

  box(race, sim, state) {
    if (!this.closed && this.services && !this.pending) {
      this.pending = { lap: race.playerLap, before: reading(race, sim, state) };
    }
  }

  /** `worn`: the set that went on has been used before; the simulation tells its wear only once the car rolls. */
  release(race, sim, state, snap, worn = 0) {
    if (this.closed || !this.pending) return;
    const after = reading(race, sim, state);
    if (worn) for (const k in after.tyreLifePct) after.tyreLifePct[k] = percent(1 - worn);
    this.services.push({ ...this.pending, after,
      workMs: duration(snap.serviceDuration * 1000), holdMs: ms(Math.max(0, snap.stoppedSeconds - snap.serviceDuration) * 1000) });
    this.pending = null;
  }

  redFlag(race) {
    // The order freezes now, even if a service ends while cars slow down.
    this.closed = true;
    this.frozenDecisions ??= decisions(race);
    this.stoppedAtMs ??= ms(race.raceElapsedMs);
  }

  /** The race goes on after all, from a new start in lap `lap`. */
  resume(lap) {
    this.suspensions.push({ restartLap: lap, atMs: this.stoppedAtMs });
    this.closed = false;
    this.frozenDecisions = this.stoppedAtMs = this.pending = null;
  }

  finish(race, rows, event, red, season) {
    this.closed = true;
    return {
      format: "apex-ai-race-v1", event, wet: race.wet, redFlag: Boolean(red), scheduledLaps: race.scheduledLaps ?? race.totalLaps,
      pitRules: race.rule ? { kind: race.rule.kind, stops: race.rule.stops, named: race.rule.named } : null,
      stoppedAtMs: this.stoppedAtMs ?? null, suspensions: this.suspensions ?? [],
      start: this.start?.report() ?? null,
      laps: this.laps ?? [], services: this.services ?? [], interruptedService: this.pending ?? null,
      classification: rows.map(r => ({
        driver: r.isPlayer ? "player" : r.id, position: r.pos, grid: Number.isInteger(r.gridSlot) ? r.gridSlot + 1 : null,
        completedLaps: r.lapsDone, bestLapMs: duration(r.bestLapMs), finishTimeMs: duration(r.finishTimeMs),
        // The crossing time is also the replay reference. Keep it intact
        // when a steward changes the classified result.
        classifiedTimeMs: !red && !r.retired && r.finishTimeMs > 0
          ? duration(r.finishTimeMs + 1000 * (r.penaltySec ?? 0)) : null,
        retired: Boolean(r.retired), stops: r.pitStops, penaltySec: r.penaltySec ?? 0, compound: tyre(r.compound),
        disqualified: Boolean(r.disqualified), ruling: r.ruling || null, tyres: (r.sets ?? []).map(({ kind, lap }) => ({ compound: kind, fromLap: lap })),
      })),
      decisions: this.frozenDecisions ?? decisions(race),
      season: season ? { number: season.view.season, round: season.round, counted: season.counted,
        bestRoundPoints: season.points, position: season.view.place, triesLeft: season.triesLeft } : null,
    };
  }
}
