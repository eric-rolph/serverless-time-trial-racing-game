import { RaceReplayRecorder } from "./replay.js";
import { LocalRaceFrames } from "./local-race-motion.js";
import { RoadPasses } from "./road-state.js";
import { RoadTape } from "./road-tape.js";

// Contact rulings can take six seconds. Keep the approach as well as the
// decision, then a few seconds for the consequence. 364 frames includes the
// recorder's sample tolerance. Eight nine-car body buffers cost 1,703,520
// bytes. Their optional contact and pedal data adds at most 896,896 bytes.
const BEFORE = 8, AFTER = 4, LIMIT = 8;
const CLIP_FRAMES = (BEFORE + AFTER) * RaceReplayRecorder.SAMPLE_HZ + 4;
const HARD_CONTACT = 9.6; // approach speed in m/s, matching the grid's heavy incident threshold

function decisionInfo(d, cars) {
  const player = d.who === "player";
  return {
    kind: "decision", at: d.timeSec, lap: d.lap,
    focus: player ? -1 : cars.findIndex((c) => c.id === d.who),
    description: (player ? "" : d.name + " · ") + d.text,
    priority: d.seconds ? (player ? 6 : 4) : (player ? 2 : 1),
  };
}

/** The normal rolling replay, with a small in-memory archive for a solo grid.
 * The shared lap and online recordings never allocate the archive. */
export class LocalRaceRecorder extends LocalRaceFrames {
  _slots = [];
  _due = Infinity;
  road = new RoadPasses(); // where the rivals drove, as the kernel was told
  roadTape = new RoadTape(); // how the road looked
  roadPicture = null;        // the picture it is painted with, if the page has one

  reset() {
    super.reset();
    this.road.reset();
    this.roadTape.reset();
    this._due = Infinity;
    this._reserve();
    for (const slot of this._slots) {
      slot.recording.reset();
      slot.event = null;
    }
  }

  _reserve() {
    if (!this._slots.length) this._slots = Array.from({ length: LIMIT }, () => ({ recording: new LocalRaceFrames(CLIP_FRAMES) }));
  }

  recordFrame(time, player, rivals, state, sim, input, rim) {
    if (!super.recordFrame(time, player, rivals, state, sim, input, rim)) return false;
    if (time >= this._due) this._capture(time);
    this.roadTape.record(time, this.roadPicture, this._watchable);
    return true;
  }

  /** The times a replay can show: the rolling tail and the clips, also those that are still to be cut. */
  _watchable = () => {
    const all = [[this.getStartTime(), Infinity]];
    for (const { event } of this._slots) if (event) all.push([event.at - BEFORE, event.at + AFTER]);
    return all;
  };

  decision(d, cars) {
    this._mark(decisionInfo(d, cars));
  }

  contact(at, lap, code, speed) {
    this._mark({ kind: "contact", at, lap, focus: -1, description: "Contact with " + code,
      priority: speed >= HARD_CONTACT ? 5 : 3 });
  }

  impact(at, lap, hit) {
    // Types 0–2 are tyres, fencing and walls. Ignore detached parts,
    // secondary strikes by loose debris and light touches.
    if (hit.colliderKind < 0 || hit.colliderKind > 2 || (hit.flags & 0x10) || hit.approachSpeed < HARD_CONTACT) return;
    this._mark({ kind: "barrier", at, lap, focus: -1, description: "Barrier impact", priority: 5 });
  }

  retirement(at, lap, code, index, engine) {
    this._mark({ kind: "retirement", at, lap, focus: index,
      description: code + (engine ? " · Engine failure" : " · Retired"), priority: 3 });
  }

  _mark(event) {
    if (!Number.isFinite(event.at) || event.at < 0) return;
    this._reserve();
    let target = null;
    for (const slot of this._slots) {
      const prev = slot.event;
      // Several consecutive contact reports during one impact need one clip.
      if (prev && prev.kind === event.kind && prev.focus === event.focus && Math.abs(prev.at - event.at) < 2) {
        if (prev.priority >= event.priority) return;
        target = slot;
        break;
      }
      if (!target || !prev || (target.event && prev.priority < target.event.priority)) target = slot;
    }
    // Keep the first of equally important moments. Recent incidents can
    // always be watched in the rolling tail as long as it still covers them.
    if (!target || (target.event && target.event.priority >= event.priority)) return;
    target.event = event;
    target.recording.reset();
    this._due = Math.min(this._due, event.at + AFTER);
  }

  _capture(time) {
    this._due = Infinity;
    for (const { event, recording } of this._slots) {
      if (!event || recording.getFrameCount()) continue;
      const end = event.at + AFTER;
      if (end <= time) recording.copyWindow(this, event.at - BEFORE, end);
      else this._due = Math.min(this._due, end);
    }
  }

  _clip(at) {
    if (!Number.isFinite(at) || at < 0) return null;
    // Also serve a decision that shares a clip, or is still on the tail.
    // Allow a fractional frame at the flag, as rulings round to tenths.
    let best = null;
    for (let i = -1; i < this._slots.length; i++) {
      const recording = i < 0 ? this : this._slots[i].recording;
      if (recording.getFrameCount() < 2) continue;
      const startTime = Math.max(at - BEFORE, recording.getStartTime());
      const endTime = Math.min(at + AFTER, recording.getEndTime());
      if (at < startTime - 0.1 || at > endTime + 0.1 || endTime - startTime < 0.1) continue;
      if (!best || endTime - startTime > best.endTime - best.startTime) best = { recording, startTime, endTime };
    }
    return best;
  }

  results(decisions, cars) {
    // A race can end before the four seconds of post-roll have elapsed.
    this._capture(Infinity);
    const rows = decisions.map((d) => decisionInfo(d, cars));
    for (const { event } of this._slots) {
      if (event && event.kind !== "decision") rows.push({ ...event });
    }
    for (const row of rows) row.clip = this._clip(row.at);
    return rows.filter((row) => row.clip || row.kind === "decision").sort((a, b) => a.at - b.at);
  }
}

export function raceTime(at) {
  return Math.floor(at / 60) + ":" + String(Math.floor(at % 60)).padStart(2, "0");
}

/** Keep all the stewards' text even when a clip didn't make the cut. */
export function incidentList(rows, open) {
  const box = document.createElement("details"), list = document.createElement("ul");
  box.className = "stewardList";
  const count = rows.filter((row) => row.clip).length;
  const summary = document.createElement("summary");
  summary.textContent = rows.some(row => row.kind === "decision") ? "Stewards & incidents" : "Incidents";
  if (count) summary.textContent += " · " + count + (count === 1 ? " replay" : " replays");
  box.open = rows.length <= 3;
  box.append(summary, list);
  for (const row of rows) {
    const li = document.createElement("li");
    const text = document.createElement("span");
    text.textContent = (row.lap > 0 ? "Lap " + row.lap + " · " : "") + row.description;
    li.append(text);
    if (row.clip) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = "Replay " + raceTime(row.at);
      button.setAttribute("aria-label", button.textContent + " · " + text.textContent);
      button.onclick = () => open(row);
      li.append(button);
    } else {
      li.append(Object.assign(document.createElement("small"), { textContent: "No replay" }));
    }
    list.append(li);
  }
  return box;
}
