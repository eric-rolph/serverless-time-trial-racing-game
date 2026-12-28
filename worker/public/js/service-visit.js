import { WheelWork } from "./pit-work-timing.js";

export const JACK_DROP_LEAD = .25;

// Hosted physics can run the same ticks repeatedly. Only the presented
// driver advances these cues. Keep the visit number and tool progress
// outside the reconciled world, including through a rewind into the lane.
export class HostedServiceVisit {
  constructor() {
    this.work = new WheelWork();
    this.reset();
  }

  reset() {
    this.pit = null;
    this.visit = -1;
    this.dropped = false;
    this.inLane = false;
    this.leftLane = false;
  }

  present(pit, s, cockpit, audio, haptics) {
    if (pit !== this.pit) {
      this.reset();
      this.pit = pit;
    }
    // The car can leave the speed limit zone while the box is still
    // showing GO. Clear it on the actual return to track.
    this.leftLane = this.inLane && s.state === "track";
    this.inLane = s.state !== "track";
    const serving = s.state === "servicing";
    if (!serving && !(s.state === "released" && s.servicedThisVisit)) return null;

    // PitLaneManager increments pitVisits on completion. If a slow frame
    // skipped the drop, release the same car once on the first GO frame.
    const visit = serving ? s.pitVisits : s.pitVisits - 1;
    if (visit < this.visit || visit < 0) return null;
    if (visit > this.visit) {
      this.visit = visit;
      this.work.reset();
      // Joining at the exit or midway through a repair must not replay
      // an old lift. Only schedule the jacks while they are rising.
      this.dropped = !serving;
      if (serving && s.serviceElapsed < .095)
        audio.playPitService(s.serviceDuration, cockpit, true, true);
    }
    if (this.dropped) return null;
    if (!serving || (!s.unsafeReleaseHold && s.serviceElapsed >= s.serviceDuration - JACK_DROP_LEAD)) {
      this.dropped = true;
      audio.playPitDrop(cockpit);
      haptics.triggerPulse?.(.72, .30, 85);
      return null;
    }
    return this.work;
  }
}
