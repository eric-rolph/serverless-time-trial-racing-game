// Intelligent Zero-GC Formula Race Engineer & Spoken Cockpit Radio Director.
//
// Features:
//   - Strict 3-tier priority arbitration:
//       * Tier 3 (Safety / Spotter): instantly preempts global anti-spam floor & active TTS
//         (`three_wide`, `car_left`, `car_right`, `yellow_ahead`, `blue_flag`, `damage_box`,
//          `pit_speeding`, `unsafe_hold`, `final_lap`)
//       * Tier 2 (Tactical Racecraft & Milestones): purple sectors, track records, DRS range,
//         defend behind, rival lockup switchback, player front lockup coaching, pit stop grade
//       * Tier 1 (Stint & Thermal Coaching): tires up to temperature, front/rear overheating,
//         clean air in P1
//   - Strict per-category cooldowns (8–25 s on Tier 1/2) + 4.5 s global anti-spam floor
//   - Optional Web Speech API spoken cockpit radio (`speakCue`) with instant P3 cancel,
//     opening/closing radio PTT clicks & sidechain duck hooks, 100% Node/headless/mute safe.
//   - Zero per-frame heap allocations on hot update paths.

export const ENGINEER_PRIORITY = Object.freeze({
  COACHING: 1,
  TACTICAL: 2,
  CRITICAL: 3,
});

const CATEGORY_COOLDOWNS = Object.freeze({
  // Priority 3: Safety & Spotter (preempts 4.5 s global floor)
  three_wide: 3.5,
  car_left: 2.5,
  car_right: 2.5,
  clear_left: 2.0,
  clear_right: 2.0,
  yellow_ahead: 8.0,
  blue_flag: 10.0,
  damage_box: 18.0,
  pit_speeding: 10.0,
  unsafe_hold: 4.0,
  final_lap: 25.0,

  // Priority 2: Tactical Racecraft & Milestones (8–20 s)
  purple_sector: 8.0,
  track_record: 20.0,
  drs_range: 14.0,
  defend_behind: 14.0,
  rival_lockup: 12.0,
  player_lockup: 10.0,
  pit_complete: 10.0,
  overtake: 10.0,

  // Priority 1: Stint & Thermal Coaching (18–25 s)
  tires_ready: 25.0,
  tires_hot: 20.0,
  clean_air: 22.0,
  slipstream: 14.0,
});

const DEFAULT_COOLDOWN_SEC = 12.0;
const GLOBAL_COOLDOWN_SEC = 4.5;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function getSpeechSynth() {
  if (typeof window === "undefined") return null;
  const synth = window.speechSynthesis;
  if (!synth || typeof synth.speak !== "function" || typeof synth.cancel !== "function") return null;
  if (typeof SpeechSynthesisUtterance !== "function") return null;
  return synth;
}

export class RaceEngineerDirector {
  constructor({
    onRadio = null,
    onRadioClick = null,
    onRadioDuck = null,
    voiceEnabled = false,
    globalCooldownSec = GLOBAL_COOLDOWN_SEC,
  } = {}) {
    this.onRadio = onRadio;
    this.onRadioClick = onRadioClick;
    this.onRadioDuck = onRadioDuck;
    this.voiceEnabled = Boolean(voiceEnabled);
    this.globalCooldownSec = Number.isFinite(globalCooldownSec) ? Math.max(0.5, globalCooldownSec) : GLOBAL_COOLDOWN_SEC;

    this.muted = false;
    this.still = false;

    // Pre-allocated cooldown table & scratch output objects (zero GC on hot paths)
    this._catLastTime = Object.create(null);
    const keys = Object.keys(CATEGORY_COOLDOWNS);
    for (let i = 0; i < keys.length; i++) {
      this._catLastTime[keys[i]] = -999;
    }

    this._lastEvent = {
      category: "",
      code: "",
      message: "",
      priority: 1,
      source: "engineer",
      pan: 0,
      timeSec: 0,
    };
    this._clickOpts = {
      code: "",
      source: "engineer",
      pan: 0,
    };

    this._speechToken = 0;
    this._speaking = false;
    this._speakingPriority = 0;
    this._speakWatchdog = null;
    this._spokeInEmit = false;
    this._cachedVoice = null;
    this._voiceResolved = false;

    this.reset();
  }

  get speaking() {
    return this._speaking;
  }

  reset() {
    const keys = Object.keys(this._catLastTime);
    for (let i = 0; i < keys.length; i++) {
      this._catLastTime[keys[i]] = -999;
    }
    this._lastEmitTime = -999;
    this._lastUpdateTime = -1;

    // Sustained-condition debounce accumulators & stint latches
    this._lockLeftHold = 0;
    this._lockRightHold = 0;
    this._frontHotHold = 0;
    this._rearHotHold = 0;
    this._cleanAirHold = 0;
    this._sawColdTires = false;
    this._tiresWarmAnnounced = false;
    this._damageBoxLatched = false;
    this._unsafeHoldLatched = false;
    this._prevRivalLockCode = "";

    this.cancelSpeech();
  }

  setVoiceEnabled(enabled) {
    this.voiceEnabled = Boolean(enabled);
    if (!this.voiceEnabled) this.cancelSpeech();
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    if (this.muted) this.cancelSpeech();
  }

  setStill(still) {
    this.still = Boolean(still);
    if (this.still) this.cancelSpeech();
  }

  /** Safely cancel any in-flight browser speechSynthesis cue and release sidechain ducking. */
  cancelSpeech() {
    if (this._speakWatchdog !== null) {
      clearTimeout(this._speakWatchdog);
      this._speakWatchdog = null;
    }
    this._speechToken++;
    const wasSpeaking = this._speaking;
    this._speaking = false;
    this._speakingPriority = 0;
    const synth = getSpeechSynth();
    if (synth) {
      try { synth.cancel(); } catch { /* ignore headless/browser quirks */ }
    }
    if (wasSpeaking) {
      this.onRadioDuck?.(false);
    }
  }

  /**
   * Core zero-GC radio event arbiter.
   * Priority 3 instantly preempts the 4.5 s global anti-spam floor and active speechSynthesis.
   * Returns pre-allocated event object if emitted, or `null` if suppressed by cooldown.
   */
  emit(category, message, priority = ENGINEER_PRIORITY.COACHING, timeSec = 0, opts = null) {
    if (!category || !message) return null;
    const t = Number.isFinite(timeSec) ? timeSec : 0;
    const prio = priority >= 3 ? 3 : priority === 2 ? 2 : 1;

    // Per-category cooldown gate (8–25 s on Tier 1/2; tight safety cadence on Tier 3)
    const catCd = CATEGORY_COOLDOWNS[category] ?? DEFAULT_COOLDOWN_SEC;
    const prevCatT = this._catLastTime[category];
    if (prevCatT !== undefined && (t - prevCatT) < catCd) {
      return null;
    }

    // Global 4.5 s anti-spam floor (instantly preempted by Priority-3 safety/spotter alerts!)
    if (prio < 3 && (t - this._lastEmitTime) < this.globalCooldownSec) {
      return null;
    }

    this._catLastTime[category] = t;
    this._lastEmitTime = t;

    const pan = (opts && Number.isFinite(opts.pan))
      ? clamp(opts.pan, -0.9, 0.9)
      : (category === "car_left" || category === "clear_left" ? -0.82
        : category === "car_right" || category === "clear_right" ? 0.82 : 0);
    const source = (opts && typeof opts.source === "string" && opts.source)
      ? opts.source
      : (prio === 3 && (category === "three_wide" || category === "car_left" || category === "car_right"
          || category === "clear_left" || category === "clear_right" || category === "yellow_ahead"
          || category === "blue_flag") ? "spotter" : "engineer");

    const ev = this._lastEvent;
    ev.category = category;
    ev.code = category;
    ev.message = message;
    ev.priority = prio;
    ev.source = source;
    ev.pan = pan;
    ev.timeSec = t;

    this._spokeInEmit = false;
    this.onRadio?.(message, source, ev);

    if (!this._spokeInEmit && this.voiceEnabled && !this.muted && !this.still) {
      this.speakCue(message, prio, ev);
    }

    return ev;
  }

  /** Route an AIRaceManager.pollSpotterEvent() result through Priority-3 preemption & TTS. */
  submitSpotterEvent(spotEv, timeSec = null) {
    if (!spotEv || !spotEv.code) return null;
    const t = Number.isFinite(timeSec) ? timeSec : (Number.isFinite(spotEv.timeSec) ? spotEv.timeSec : 0);
    const code = spotEv.code;
    const isCritical = code === "three_wide" || code === "car_left" || code === "car_right"
      || code === "yellow_ahead" || code === "blue_flag" || code === "final_lap";
    const prio = isCritical ? ENGINEER_PRIORITY.CRITICAL : ENGINEER_PRIORITY.TACTICAL;
    const msg = spotEv.message || spotEv.text || "";
    const click = this._clickOpts;
    click.code = code;
    click.source = code === "final_lap" ? "engineer" : "spotter";
    click.pan = (code === "car_left" || code === "clear_left") ? -0.82
      : (code === "car_right" || code === "clear_right") ? 0.82 : 0;
    return this.emit(code, msg, prio, t, click);
  }

  /** Tier 2 milestone: announce a Purple session-best sector. */
  notifySector(sectorIdx, state, timeSec = 0) {
    if (state !== 3) return null;
    const n = (sectorIdx | 0) + 1;
    if (n < 1 || n > 3) return null;
    return this.emit("purple_sector", `Purple Sector ${n}!`, ENGINEER_PRIORITY.TACTICAL, timeSec);
  }

  /** Tier 2 milestone: announce a new track record lap. */
  notifyTrackRecord(timeSec = 0) {
    return this.emit("track_record", "New track record — mega lap!", ENGINEER_PRIORITY.TACTICAL, timeSec);
  }

  /** Tier 3 safety alert: pit-lane entry speeding infringement. */
  notifyPitSpeeding(speedKmh = 90, timeSec = 0) {
    const kmh = Math.round(Number.isFinite(speedKmh) ? speedKmh : 90);
    return this.emit(
      "pit_speeding",
      `Speeding in the pit lane at ${kmh} km/h — watch the limiter line!`,
      ENGINEER_PRIORITY.CRITICAL,
      timeSec,
    );
  }

  /** Tier 2 pit feedback: announce completed stop time & stop-mark precision grade. */
  notifyPitComplete(pitSnap, timeSec = 0) {
    this._tiresWarmAnnounced = false;
    this._sawColdTires = true;
    this._damageBoxLatched = false;
    const dur = Number.isFinite(pitSnap?.serviceDuration) ? pitSnap.serviceDuration.toFixed(2) : "2.50";
    const grade = pitSnap?.stopPrecisionGrade || "good";
    let msg;
    if (grade === "pinpoint") {
      msg = `${dur}s pinpoint stop — push on the out-lap!`;
    } else if (grade === "long") {
      msg = `${dur}s stop — slightly long on the marks, push now!`;
    } else {
      msg = `${dur}s clean stop — bring the fresh slicks up to temperature.`;
    }
    return this.emit("pit_complete", msg, ENGINEER_PRIORITY.TACTICAL, timeSec);
  }

  /**
   * Zero-GC per-frame live telemetry evaluator for proactive damage calls, tactical racecraft,
   * lockup coaching, and stint/thermal updates. Emits at most one callout per call.
   */
  update(timeSec, tel) {
    if (!tel) return null;
    const t = Number.isFinite(timeSec) ? timeSec : 0;
    const dt = (this._lastUpdateTime >= 0 && t > this._lastUpdateTime)
      ? clamp(t - this._lastUpdateTime, 0, 0.25)
      : 0.016;
    this._lastUpdateTime = t;

    const speed = Number.isFinite(tel.speed) ? tel.speed : 0;
    const inPit = Boolean(tel.inPit);
    const inRace = Boolean(tel.inRace);

    // Track sustained lockups & tire thermals cleanly
    const flLock = Boolean(tel.frontLeftLock);
    const frLock = Boolean(tel.frontRightLock);
    this._lockLeftHold = (flLock && speed > 16) ? this._lockLeftHold + dt : 0;
    this._lockRightHold = (frLock && speed > 16) ? this._lockRightHold + dt : 0;

    const tFL = Number.isFinite(tel.tireTempFL) ? tel.tireTempFL : (Number.isFinite(tel.frontTireTemp) ? tel.frontTireTemp : 82);
    const tFR = Number.isFinite(tel.tireTempFR) ? tel.tireTempFR : tFL;
    const tRL = Number.isFinite(tel.tireTempRL) ? tel.tireTempRL : (Number.isFinite(tel.rearTireTemp) ? tel.rearTireTemp : 82);
    const tRR = Number.isFinite(tel.tireTempRR) ? tel.tireTempRR : tRL;
    const frontAvg = 0.5 * (tFL + tFR);
    const rearAvg = 0.5 * (tRL + tRR);
    const allAvg = 0.5 * (frontAvg + rearAvg);

    if (allAvg < 70) this._sawColdTires = true;
    const hotThresh = tel.wet ? 90 : 108;
    this._frontHotHold = (!inPit && speed > 22 && frontAvg > hotThresh) ? this._frontHotHold + dt : 0;
    this._rearHotHold = (!inPit && speed > 22 && rearAvg > hotThresh) ? this._rearHotHold + dt : 0;

    // --- PRIORITY 3: Proactive Safety & Pit-Hold Calls ---
    if (tel.unsafeReleaseHold) {
      if (!this._unsafeHoldLatched) {
        this._unsafeHoldLatched = true;
        return this.emit("unsafe_hold", "Hold — fast-lane traffic!", ENGINEER_PRIORITY.CRITICAL, t);
      }
      return null;
    }
    this._unsafeHoldLatched = false;

    const frontDmg = Number.isFinite(tel.frontWingDamage) ? tel.frontWingDamage : 0;
    const totalDmg = Number.isFinite(tel.damage) ? tel.damage : 0;
    const partFlags = Number.isFinite(tel.partFlags) ? tel.partFlags : 0;
    const heavyDamage = !inPit && (frontDmg >= 0.45 || totalDmg >= 0.42 || (partFlags & 0x07) !== 0);
    if (heavyDamage) {
      if (!this._damageBoxLatched) {
        this._damageBoxLatched = true;
        const dmgMsg = (frontDmg >= 0.35 || (partFlags & 0x01) !== 0)
          ? "Box this lap — heavy front wing damage!"
          : "Box this lap — heavy structural damage!";
        return this.emit("damage_box", dmgMsg, ENGINEER_PRIORITY.CRITICAL, t);
      }
    } else if (totalDmg < 0.12 && partFlags === 0) {
      this._damageBoxLatched = false;
    }

    if (inPit || speed < 10) return null;

    // --- PRIORITY 2: Tactical Racecraft & Lockup Coaching ---
    if (inRace) {
      // Rival locked up ahead -> take the switchback!
      if (tel.rivalLockupAhead && tel.rivalLockupCode) {
        const rCode = tel.rivalLockupCode;
        if (rCode !== this._prevRivalLockCode) {
          this._prevRivalLockCode = rCode;
          const ev = this.emit(
            "rival_lockup",
            `${rCode} locked up ahead — take the switchback!`,
            ENGINEER_PRIORITY.TACTICAL,
            t,
          );
          if (ev) return ev;
        }
      } else {
        this._prevRivalLockCode = "";
      }

      // DRS range callout ("Gap to XXX 0.7s — DRS range!")
      const gapAhead = Number.isFinite(tel.gapAheadSec) ? tel.gapAheadSec : Infinity;
      if (tel.drsEligible && gapAhead > 0.05 && gapAhead < 1.0 && tel.aheadCode && (tel.raceElapsedSec ?? 20) > 10) {
        const ev = this.emit(
          "drs_range",
          `Gap to ${tel.aheadCode} ${gapAhead.toFixed(1)}s — DRS range!`,
          ENGINEER_PRIORITY.TACTICAL,
          t,
        );
        if (ev) return ev;
      }

      // Rival closing right behind ("XXX 0.5s behind — defend the inside")
      const gapBehind = Number.isFinite(tel.gapBehindSec) ? tel.gapBehindSec : Infinity;
      if (gapBehind > 0.05 && gapBehind <= 0.65 && tel.behindCode && (tel.raceElapsedSec ?? 20) > 12) {
        const ev = this.emit(
          "defend_behind",
          `${tel.behindCode} ${gapBehind.toFixed(1)}s behind — defend the inside`,
          ENGINEER_PRIORITY.TACTICAL,
          t,
        );
        if (ev) return ev;
      }
    }

    // Player front-wheel brake lockup coaching
    if (this._lockLeftHold >= 0.16 || this._lockRightHold >= 0.16) {
      const sideLabel = (this._lockLeftHold >= 0.16 && this._lockRightHold >= 0.16)
        ? "fronts"
        : (this._lockLeftHold >= 0.16 ? "front-left" : "front-right");
      const ev = this.emit(
        "player_lockup",
        `Lockup ${sideLabel} — ease initial brake pressure`,
        ENGINEER_PRIORITY.TACTICAL,
        t,
      );
      if (ev) return ev;
    }

    // --- PRIORITY 1: Stint & Thermal Coaching ---
    const warmTarget = tel.wet ? 68 : 78;
    if (this._sawColdTires && !this._tiresWarmAnnounced && allAvg >= warmTarget && (tel.raceElapsedSec ?? 20) > 10) {
      this._tiresWarmAnnounced = true;
      const ev = this.emit(
        "tires_ready",
        "Tires up to temperature — push now",
        ENGINEER_PRIORITY.COACHING,
        t,
      );
      if (ev) return ev;
    }

    if (this._frontHotHold >= 1.6) {
      const ev = this.emit(
        "tires_hot",
        "Fronts overheating — smooth turn-in",
        ENGINEER_PRIORITY.COACHING,
        t,
      );
      if (ev) return ev;
    } else if (this._rearHotHold >= 1.6) {
      const ev = this.emit(
        "tires_hot",
        "Rears overheating — gentle on throttle exits",
        ENGINEER_PRIORITY.COACHING,
        t,
      );
      if (ev) return ev;
    }

    // Clean air in P1
    const gapBehindP1 = Number.isFinite(tel.gapBehindSec) ? tel.gapBehindSec : 0;
    if (inRace && tel.playerPos === 1 && gapBehindP1 > 1.8 && (tel.raceElapsedSec ?? 0) > 22) {
      this._cleanAirHold += dt;
      if (this._cleanAirHold >= 3.0) {
        const ev = this.emit("clean_air", "Clean air in P1", ENGINEER_PRIORITY.COACHING, t);
        if (ev) {
          this._cleanAirHold = 0;
          return ev;
        }
      }
    } else {
      this._cleanAirHold = 0;
    }

    return null;
  }

  _pickVoice(synth) {
    if (this._voiceResolved) return this._cachedVoice;
    if (typeof synth.getVoices !== "function") return null;
    const voices = synth.getVoices();
    if (!voices || voices.length === 0) return null;
    this._voiceResolved = true;
    let best = null;
    for (let i = 0; i < voices.length; i++) {
      const v = voices[i];
      const lang = (v.lang || "").toLowerCase();
      if (!lang.startsWith("en")) continue;
      if (!best) best = v;
      // Prefer crisp UK/US motorsport-engineer English voices when present
      if (lang.startsWith("en-gb") || /daniel|george|ryan|arthur|alex|david|guy/i.test(v.name || "")) {
        best = v;
        break;
      }
    }
    this._cachedVoice = best;
    return best;
  }

  /**
   * Optional spoken cockpit radio voice via `window.speechSynthesis`.
   * Strictly guarded for Node/headless/muted/still; Priority-3 cues cancel active TTS immediately
   * and fire opening/closing radio PTT clicks + audio sidechain duck cleanly.
   */
  speakCue(text, priority = ENGINEER_PRIORITY.COACHING, opts = null) {
    this._spokeInEmit = true;
    if (!text || this.muted || this.still || !this.voiceEnabled) return false;
    const synth = getSpeechSynth();
    if (!synth) return false;

    const prio = priority >= 3 ? 3 : priority === 2 ? 2 : 1;
    if (this._speaking) {
      if (prio >= 3 || prio > this._speakingPriority) {
        if (this._speakWatchdog !== null) {
          clearTimeout(this._speakWatchdog);
          this._speakWatchdog = null;
        }
        try { synth.cancel(); } catch { /* ignore */ }
      } else {
        return false;
      }
    }

    const token = ++this._speechToken;
    this._speaking = true;
    this._speakingPriority = prio;

    const click = this._clickOpts;
    click.code = (opts && typeof opts.code === "string" && opts.code) ? opts.code : "engineer";
    click.source = (opts && typeof opts.source === "string" && opts.source) ? opts.source : "engineer";
    click.pan = (opts && Number.isFinite(opts.pan)) ? clamp(opts.pan, -0.9, 0.9) : 0;

    try {
      const textStr = String(text);
      const utter = new SpeechSynthesisUtterance(textStr);
      utter.rate = 1.18;
      utter.pitch = 0.96;
      utter.volume = 0.92;
      utter.lang = "en-US";
      const voice = this._pickVoice(synth);
      if (voice) utter.voice = voice;

      const finish = () => {
        if (this._speechToken !== token) return;
        if (this._speakWatchdog !== null) {
          clearTimeout(this._speakWatchdog);
          this._speakWatchdog = null;
        }
        this._speaking = false;
        this._speakingPriority = 0;
        this.onRadioDuck?.(false);
        this.onRadioClick?.(false, click);
      };

      utter.onstart = () => {
        if (this._speechToken !== token) return;
        this.onRadioDuck?.(true);
      };
      utter.onend = finish;
      utter.onerror = finish;

      if (this._speakWatchdog !== null) {
        clearTimeout(this._speakWatchdog);
        this._speakWatchdog = null;
      }
      // Safety watchdog against Chrome's speechSynthesis onend stall deadlocking -3.5 dB ducking
      this._speakWatchdog = setTimeout(() => {
        this._speakWatchdog = null;
        try { window.speechSynthesis?.cancel(); } catch { /* ignore */ }
        finish();
      }, Math.max(4500, Math.min(9000, textStr.length * 110 + 1800)));

      this.onRadioDuck?.(true);
      this.onRadioClick?.(true, click);
      synth.speak(utter);
      return true;
    } catch {
      if (this._speechToken === token) {
        if (this._speakWatchdog !== null) {
          clearTimeout(this._speakWatchdog);
          this._speakWatchdog = null;
        }
        this._speaking = false;
        this._speakingPriority = 0;
        this.onRadioDuck?.(false);
      }
      return false;
    }
  }
}
