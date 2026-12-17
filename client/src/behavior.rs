//! Passive runtime behavioral telemetry collector for the native Rust client
//! (docs/DECISIONS.md ADR-009, docs/CONTRACTS.md §§5-6).
//!
//! Mirrors the browser `RuntimeBehaviorCollector` schema bit-for-bit so the
//! Cloudflare Worker referee applies identical verification to both clients.

use std::collections::HashMap;
use std::time::Instant;

use serde::{Deserialize, Serialize};

use crate::game_loop::DT;
use crate::laplog::fnv1a64;

const SUBHUMAN_DWELL_MS: f64 = 22.0;

fn round2(x: f64) -> f64 {
    (x * 100.0).round() / 100.0
}

fn round3(x: f64) -> f64 {
    (x * 1000.0).round() / 1000.0
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeBehaviorV1 {
    pub v: u32,
    pub client: String,
    pub input_mode: String,
    pub log_hash: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    pub sim_ticks: u32,
    pub sim_duration_ms: f64,
    pub wall_duration_ms: f64,
    pub pause_duration_ms: f64,
    pub focus_loss_count: u32,
    pub sector_wall_ms: Vec<f64>,
    pub sector_sim_ms: Vec<f64>,
    pub frame_count: u32,
    pub frame_dt_mean_ms: f64,
    pub frame_dt_std_ms: f64,
    pub max_tick_batch: u32,
    pub single_tick_frame_ratio: f64,
    pub raw_input_events: u32,
    pub untrusted_event_count: u32,
    pub unique_pad_timestamps: u32,
    pub key_press_count: u32,
    pub key_dwell_min_ms: f64,
    pub key_dwell_mean_ms: f64,
    pub key_dwell_cv: f64,
    pub sub_human_tap_count: u32,
    pub raw_steer_changes: u32,
}

pub struct RuntimeBehaviorCollector {
    is_analog: bool,
    active: bool,
    lap_start: Option<Instant>,
    pause_start: Option<Instant>,
    pause_duration_ms: f64,
    sector_pause_ms: f64,
    sector_start: Option<Instant>,
    sector_start_ticks: u32,
    focus_loss_count: u32,
    sector_wall_ms: Vec<f64>,
    sector_sim_ms: Vec<f64>,

    frame_count: u32,
    frame_dt_mean: f64,
    frame_dt_m2: f64,
    max_tick_batch: u32,
    single_tick_frames: u32,

    raw_input_events: u32,
    unique_pad_timestamps: u32,
    key_down_at: HashMap<u32, Instant>,
    key_press_count: u32,
    key_dwell_min_ms: f64,
    key_dwell_mean: f64,
    key_dwell_m2: f64,
    sub_human_tap_count: u32,

    raw_steer_changes: u32,
    last_steer: Option<i16>,
}

impl RuntimeBehaviorCollector {
    pub fn new(is_analog: bool) -> Self {
        Self {
            is_analog,
            active: false,
            lap_start: None,
            pause_start: None,
            pause_duration_ms: 0.0,
            sector_pause_ms: 0.0,
            sector_start: None,
            sector_start_ticks: 0,
            focus_loss_count: 0,
            sector_wall_ms: Vec::new(),
            sector_sim_ms: Vec::new(),
            frame_count: 0,
            frame_dt_mean: 0.0,
            frame_dt_m2: 0.0,
            max_tick_batch: 0,
            single_tick_frames: 0,
            raw_input_events: 0,
            unique_pad_timestamps: 0,
            key_down_at: HashMap::new(),
            key_press_count: 0,
            key_dwell_min_ms: f64::INFINITY,
            key_dwell_mean: 0.0,
            key_dwell_m2: 0.0,
            sub_human_tap_count: 0,
            raw_steer_changes: 0,
            last_steer: None,
        }
    }

    pub fn reset(&mut self) {
        let is_analog = self.is_analog;
        *self = Self::new(is_analog);
    }

    pub fn begin_lap_if_needed(&mut self, now: Instant) {
        if self.active {
            return;
        }
        self.active = true;
        self.lap_start = Some(now);
        self.sector_start = Some(now);
        self.sector_start_ticks = 0;
        self.pause_start = None;
        self.pause_duration_ms = 0.0;
        self.sector_pause_ms = 0.0;
    }

    pub fn on_pause_start(&mut self, now: Instant) {
        if !self.active || self.pause_start.is_some() {
            return;
        }
        self.pause_start = Some(now);
        self.key_down_at.clear();
    }

    pub fn on_pause_end(&mut self, now: Instant) {
        if !self.active {
            return;
        }
        if let Some(start) = self.pause_start.take() {
            let delta = now.saturating_duration_since(start).as_secs_f64() * 1000.0;
            self.pause_duration_ms += delta;
            self.sector_pause_ms += delta;
        }
    }

    pub fn on_focus_loss(&mut self) {
        if !self.active {
            return;
        }
        self.focus_loss_count += 1;
        self.key_down_at.clear();
    }

    pub fn record_frame(&mut self, dt_ms: f64, ticks_this_frame: u32) {
        if !self.active || ticks_this_frame == 0 || !dt_ms.is_finite() || dt_ms < 0.0 {
            return;
        }
        self.frame_count += 1;
        let delta = dt_ms - self.frame_dt_mean;
        self.frame_dt_mean += delta / self.frame_count as f64;
        self.frame_dt_m2 += delta * (dt_ms - self.frame_dt_mean);
        if ticks_this_frame > self.max_tick_batch {
            self.max_tick_batch = ticks_this_frame;
        }
        if ticks_this_frame == 1 {
            self.single_tick_frames += 1;
        }
    }

    pub fn record_key_event(&mut self, key_id: u32, down: bool, now: Instant) {
        if self.pause_start.is_some() {
            return;
        }
        if !self.active {
            if down {
                self.begin_lap_if_needed(now);
            } else {
                return;
            }
        }
        self.raw_input_events += 1;
        if down {
            self.key_down_at.entry(key_id).or_insert(now);
            return;
        }
        let Some(start) = self.key_down_at.remove(&key_id) else { return };
        let dwell_ms = now.saturating_duration_since(start).as_secs_f64() * 1000.0;
        if !dwell_ms.is_finite() || dwell_ms > 60_000.0 {
            return;
        }
        self.key_press_count += 1;
        if dwell_ms < self.key_dwell_min_ms {
            self.key_dwell_min_ms = dwell_ms;
        }
        if dwell_ms < SUBHUMAN_DWELL_MS {
            self.sub_human_tap_count += 1;
        }
        let d = dwell_ms - self.key_dwell_mean;
        self.key_dwell_mean += d / self.key_press_count as f64;
        self.key_dwell_m2 += d * (dwell_ms - self.key_dwell_mean);
    }

    pub fn record_tick(&mut self, steer: i16) {
        if !self.active {
            return;
        }
        if let Some(prev) = self.last_steer {
            if steer != prev {
                self.raw_steer_changes += 1;
                if self.is_analog {
                    self.unique_pad_timestamps += 1;
                }
            }
        }
        self.last_steer = Some(steer);
    }

    pub fn record_sector(&mut self, total_sim_ticks: u32, now: Instant) {
        if !self.active {
            return;
        }
        let sim_ticks = total_sim_ticks.saturating_sub(self.sector_start_ticks);
        let raw_wall_ms = self
            .sector_start
            .map(|s| now.saturating_duration_since(s).as_secs_f64() * 1000.0)
            .unwrap_or(0.0);
        let wall_ms = (raw_wall_ms - self.sector_pause_ms).max(0.0);
        if self.sector_wall_ms.len() < 16 {
            self.sector_wall_ms.push(round2(wall_ms));
            self.sector_sim_ms.push(round2(sim_ticks as f64 * DT * 1000.0));
        }
        self.sector_start = Some(now);
        self.sector_start_ticks = total_sim_ticks;
        self.sector_pause_ms = 0.0;
    }

    pub fn finalize(
        &mut self,
        log_bytes: &[u8],
        sim_ticks: u32,
        session_id: Option<String>,
        now: Instant,
    ) -> RuntimeBehaviorV1 {
        self.on_pause_end(now);
        if self.active && sim_ticks > self.sector_start_ticks {
            self.record_sector(sim_ticks, now);
        }
        let wall_duration_ms = self
            .lap_start
            .map(|s| now.saturating_duration_since(s).as_secs_f64() * 1000.0)
            .unwrap_or(0.0);
        let frame_dt_std_ms = if self.frame_count > 1 {
            (self.frame_dt_m2 / (self.frame_count - 1) as f64).max(0.0).sqrt()
        } else {
            0.0
        };
        let dwell_std = if self.key_press_count > 1 {
            (self.key_dwell_m2 / (self.key_press_count - 1) as f64).max(0.0).sqrt()
        } else {
            0.0
        };
        let key_dwell_cv = if self.key_dwell_mean > 1e-6 {
            dwell_std / self.key_dwell_mean
        } else {
            0.0
        };
        let log_hash = format!("{:016x}", fnv1a64(log_bytes));
        self.active = false;

        RuntimeBehaviorV1 {
            v: 1,
            client: "native".to_string(),
            input_mode: if self.is_analog { "analog" } else { "keyboard" }.to_string(),
            log_hash,
            session_id,
            sim_ticks,
            sim_duration_ms: round2(sim_ticks as f64 * DT * 1000.0),
            wall_duration_ms: round2(wall_duration_ms),
            pause_duration_ms: round2(self.pause_duration_ms),
            focus_loss_count: self.focus_loss_count,
            sector_wall_ms: self.sector_wall_ms.clone(),
            sector_sim_ms: self.sector_sim_ms.clone(),
            frame_count: self.frame_count,
            frame_dt_mean_ms: round3(self.frame_dt_mean),
            frame_dt_std_ms: round3(frame_dt_std_ms),
            max_tick_batch: self.max_tick_batch,
            single_tick_frame_ratio: if self.frame_count > 0 {
                round3(self.single_tick_frames as f64 / self.frame_count as f64)
            } else {
                0.0
            },
            raw_input_events: self.raw_input_events,
            untrusted_event_count: 0,
            unique_pad_timestamps: self.unique_pad_timestamps,
            key_press_count: self.key_press_count,
            key_dwell_min_ms: if self.key_dwell_min_ms.is_finite() {
                round2(self.key_dwell_min_ms)
            } else {
                0.0
            },
            key_dwell_mean_ms: round2(self.key_dwell_mean),
            key_dwell_cv: round3(key_dwell_cv),
            sub_human_tap_count: self.sub_human_tap_count,
            raw_steer_changes: self.raw_steer_changes,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn serializes_camel_case_schema_and_log_hash() {
        let t0 = Instant::now();
        let mut c = RuntimeBehaviorCollector::new(false);
        c.begin_lap_if_needed(t0);
        // Simulate natural human key taps (95ms, 140ms) and varying frame timings
        c.record_key_event(1, true, t0 + Duration::from_millis(10));
        c.record_key_event(1, false, t0 + Duration::from_millis(105));
        c.record_key_event(2, true, t0 + Duration::from_millis(200));
        c.record_key_event(2, false, t0 + Duration::from_millis(340));
        c.record_frame(16.4, 6);
        c.record_frame(17.1, 7);
        c.record_frame(16.2, 6);
        c.record_tick(0);
        c.record_tick(1200);
        c.record_sector(100, t0 + Duration::from_millis(250));

        let log_bytes = b"STLG-sample-log";
        let payload = c.finalize(
            log_bytes,
            200,
            Some("sid-123".to_string()),
            t0 + Duration::from_millis(500),
        );
        let json = serde_json::to_string(&payload).unwrap();
        assert!(json.contains("\"inputMode\":\"keyboard\""));
        assert!(json.contains("\"client\":\"native\""));
        assert!(json.contains("\"sessionId\":\"sid-123\""));
        assert_eq!(payload.log_hash, format!("{:016x}", fnv1a64(log_bytes)));
        assert_eq!(payload.key_press_count, 2);
        assert_eq!(payload.sub_human_tap_count, 0);
        assert!(payload.frame_dt_std_ms > 0.1);
        assert_eq!(payload.sector_sim_ms, vec![250.0, 250.0]);
    }

    #[test]
    fn counts_subhuman_key_taps() {
        let t0 = Instant::now();
        let mut c = RuntimeBehaviorCollector::new(false);
        c.begin_lap_if_needed(t0);
        for i in 0..10u64 {
            let start = t0 + Duration::from_millis(i * 40);
            c.record_key_event(0, true, start);
            c.record_key_event(0, false, start + Duration::from_millis(8));
        }
        let payload = c.finalize(b"abc", 400, None, t0 + Duration::from_millis(1000));
        assert_eq!(payload.key_press_count, 10);
        assert_eq!(payload.sub_human_tap_count, 10);
        assert!((payload.key_dwell_min_ms - 8.0).abs() < 0.1);
    }

    #[test]
    fn accumulates_pause_subtracts_from_sectors_and_resets() {
        let t0 = Instant::now();
        let mut c = RuntimeBehaviorCollector::new(false);
        // Key down before tick 1 must start the lap so first-corner holds aren't dropped.
        c.record_key_event(1, true, t0);
        c.record_key_event(1, false, t0 + Duration::from_millis(120));

        // Pause for 400 ms mid-sector 1
        c.on_focus_loss();
        c.on_pause_start(t0 + Duration::from_millis(150));
        c.on_pause_end(t0 + Duration::from_millis(550));
        c.record_sector(100, t0 + Duration::from_millis(650));

        // Sector 2 runs 250 ms cleanly without pause
        let payload = c.finalize(b"lap1", 200, Some("s1".into()), t0 + Duration::from_millis(900));
        assert_eq!(payload.key_press_count, 1);
        assert!((payload.key_dwell_min_ms - 120.0).abs() < 0.1);
        assert_eq!(payload.focus_loss_count, 1);
        assert!((payload.pause_duration_ms - 400.0).abs() < 0.1);
        assert!((payload.wall_duration_ms - 900.0).abs() < 0.1);
        assert_eq!(payload.sector_wall_ms.len(), 2);
        assert!((payload.sector_wall_ms[0] - 250.0).abs() < 0.1);
        assert!((payload.sector_wall_ms[1] - 250.0).abs() < 0.1);

        // Reset must clear everything for the next lap while preserving input_mode.
        c.reset();
        let t1 = t0 + Duration::from_secs(5);
        c.begin_lap_if_needed(t1);
        let p2 = c.finalize(b"lap2", 40, Some("s2".into()), t1 + Duration::from_millis(100));
        assert_eq!(p2.input_mode, "keyboard");
        assert_eq!(p2.focus_loss_count, 0);
        assert_eq!(p2.pause_duration_ms, 0.0);
        assert_eq!(p2.key_press_count, 0);
        assert_eq!(p2.sector_wall_ms, vec![100.0]);
    }
}
