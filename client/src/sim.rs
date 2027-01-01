//! wasmtime host for sim.wasm — CONTRACTS.md §1. Physics runs ONLY inside the
//! wasm kernel; this module marshals bytes across the boundary and nothing more.

use std::path::Path;

use anyhow::{anyhow, bail, Context, Result};
use wasmtime::{Engine, Instance, Linker, Memory, Module, Store, TypedFunc};

use crate::laplog::{CarSetup, TickRecord};

// §1.3 status bits (full contract set; not all are consumed by the client yet)
#[allow(dead_code)]
pub const STATUS_RUNNING: u32 = 0x0000_0001;
pub const STATUS_LAP_COMPLETE: u32 = 0x0000_0002;
#[allow(dead_code)]
pub const STATUS_OFF_TRACK: u32 = 0x0000_0004;
pub const STATUS_LAP_INVALID: u32 = 0x0000_0008;
pub const STATUS_LIMITS: u32 = 0x0000_0010;
pub const STATUS_ERROR: u32 = 0x8000_0000;

pub const SIM_STATE_SIZE: usize = 200;
pub const EXPECTED_ABI_VERSION: u32 = 1;

/// Per-wheel dynamic state — §1.2 offset 56, 8 f32 per wheel × 4 wheels.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct WheelState {
    pub pos: [f32; 3],
    pub spin_angle: f32,
    pub steer_angle: f32,
    pub susp_compression: f32,
    pub slip_ratio: f32,
    pub slip_angle: f32,
}

/// `SimStateV1` — packed 200-byte struct, §1.2. Copied out of wasm memory
/// every tick; prev+curr kept for render interpolation.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct SimState {
    pub tick: u32,
    pub pos: [f32; 3],
    pub quat: [f32; 4], // (x, y, z, w)
    pub lin_vel: [f32; 3],
    pub ang_vel: [f32; 3],
    pub wheels: [WheelState; 4],
    pub speed: f32,
    pub lap_progress: f32,
    pub checkpoint_mask: u32,
    pub lap_time_ticks: u32,
}

fn f32_at(b: &[u8], off: usize) -> f32 {
    f32::from_le_bytes(b[off..off + 4].try_into().unwrap())
}
fn u32_at(b: &[u8], off: usize) -> u32 {
    u32::from_le_bytes(b[off..off + 4].try_into().unwrap())
}
fn f32x3_at(b: &[u8], off: usize) -> [f32; 3] {
    [f32_at(b, off), f32_at(b, off + 4), f32_at(b, off + 8)]
}

impl SimState {
    /// Decode the packed little-endian struct at the exact §1.2 offsets.
    pub fn from_bytes(b: &[u8; SIM_STATE_SIZE]) -> SimState {
        let mut wheels = [WheelState::default(); 4];
        for (w, wheel) in wheels.iter_mut().enumerate() {
            let base = 56 + w * 32; // 8 f32 per wheel
            *wheel = WheelState {
                pos: f32x3_at(b, base),
                spin_angle: f32_at(b, base + 12),
                steer_angle: f32_at(b, base + 16),
                susp_compression: f32_at(b, base + 20),
                slip_ratio: f32_at(b, base + 24),
                slip_angle: f32_at(b, base + 28),
            };
        }
        SimState {
            tick: u32_at(b, 0),
            pos: f32x3_at(b, 4),
            quat: [f32_at(b, 16), f32_at(b, 20), f32_at(b, 24), f32_at(b, 28)],
            lin_vel: f32x3_at(b, 32),
            ang_vel: f32x3_at(b, 44),
            wheels,
            speed: f32_at(b, 184),
            lap_progress: f32_at(b, 188),
            checkpoint_mask: u32_at(b, 192),
            lap_time_ticks: u32_at(b, 196),
        }
    }
}

/// Abstraction over the stepped sim so the game loop is unit-testable without
/// sim.wasm. The only real implementation is [`Sim`].
pub trait SimBackend {
    fn step(&mut self, rec: TickRecord) -> Result<u32>;
    fn state(&mut self) -> Result<SimState>;
    fn state_hash(&mut self) -> Result<u64>;
    fn lap_time_ticks(&mut self) -> Result<u32>;
}

/// wasmtime 46 uses its own error type that does not interoperate with
/// anyhow's trait bounds; funnel every wasm-boundary error through this.
fn werr(e: wasmtime::Error) -> anyhow::Error {
    anyhow!("wasm error: {e}")
}

/// Packed 48-byte `SimWorldCollider` descriptor (ABI 1.6).
#[allow(dead_code)]
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct WorldCollider {
    pub id: u32,
    pub kind: u16,
    pub material: u16,
    pub pos: [f32; 3],
    pub yaw: f32,
    pub half: [f32; 3],
    pub mass: f32,
    pub break_speed: f32,
    pub deform_max: f32,
}

#[allow(dead_code)]
impl WorldCollider {
    pub const SIZE: usize = 48;

    pub fn to_bytes(&self) -> [u8; Self::SIZE] {
        let mut b = [0u8; Self::SIZE];
        b[0..4].copy_from_slice(&self.id.to_le_bytes());
        b[4..6].copy_from_slice(&self.kind.to_le_bytes());
        b[6..8].copy_from_slice(&self.material.to_le_bytes());
        for (i, v) in self.pos.iter().enumerate() {
            b[8 + i * 4..12 + i * 4].copy_from_slice(&v.to_le_bytes());
        }
        b[20..24].copy_from_slice(&self.yaw.to_le_bytes());
        for (i, v) in self.half.iter().enumerate() {
            b[24 + i * 4..28 + i * 4].copy_from_slice(&v.to_le_bytes());
        }
        b[36..40].copy_from_slice(&self.mass.to_le_bytes());
        b[40..44].copy_from_slice(&self.break_speed.to_le_bytes());
        b[44..48].copy_from_slice(&self.deform_max.to_le_bytes());
        b
    }
}

/// Typed handles to every §1.1 export.
pub struct Sim {
    store: Store<()>,
    memory: Memory,
    blob_ptr: u32,
    blob_cap: usize,
    f_abi_version: TypedFunc<(), u32>,
    f_alloc: TypedFunc<u32, u32>,
    f_load_track: TypedFunc<(u32, u32), i32>,
    f_reset: TypedFunc<(), ()>,
    f_set_setup: Option<TypedFunc<(i32, i32, i32), i32>>,
    f_set_setup3: Option<TypedFunc<u32, i32>>,
    f_step: TypedFunc<(i32, u32, u32, u32), u32>,
    f_replay: TypedFunc<(u32, u32), u32>,
    f_state_ptr: TypedFunc<(), u32>,
    f_state_size: TypedFunc<(), u32>,
    f_state_hash_lo: TypedFunc<(), u32>,
    f_state_hash_hi: TypedFunc<(), u32>,
    f_lap_time_ticks: TypedFunc<(), u32>,
    /// OPTIONAL export (docs/FFB.md): steering rack torque in Nm. Absent on
    /// kernels built before the FFB work — then `ffb_torque()` returns 0.0.
    f_ffb_torque: Option<TypedFunc<(), f32>>,
    /// Engaged gear, available with the sequential gearbox (ABI 1.4).
    f_gear: Option<TypedFunc<(), i32>>,
    /// Optional ABI 1.5 tire grip utilization [0..1+] per wheel (for 400 Hz FFB).
    f_tire_utilization: Option<TypedFunc<u32, f32>>,
    /// Optional ABI 1.7 per-wheel structural damage [0..1] (for FFB wheel thump).
    f_wheel_damage: Option<TypedFunc<u32, f32>>,
    f_tire_flat: Option<TypedFunc<u32, f32>>,
    f_tire_load: Option<TypedFunc<u32, f32>>,
    f_part_flags: Option<TypedFunc<(), u32>>,
    /// Optional ABI 1.6 world-collider registry.
    f_register_colliders: Option<TypedFunc<(u32, u32), i32>>,
}

impl Sim {
    /// Load and instantiate sim.wasm. Any WASI (or other) imports the
    /// Emscripten standalone build declares are stubbed with no-op functions
    /// returning default values — the kernel contract forbids it from relying
    /// on them (§1: no time, no rand, no I/O).
    pub fn load(path: &Path) -> Result<Sim> {
        if !path.exists() {
            bail!(
                "sim.wasm not found at '{}'.\n\
                 The physics kernel is built by the physics workstream \
                 (physics/build_wasm.sh -> physics/out/sim.wasm).\n\
                 Build it first, or point --sim-wasm at an existing binary.",
                path.display()
            );
        }
        let engine = Engine::default();
        let module = Module::from_file(&engine, path).map_err(|e| {
            anyhow!("failed to compile wasm module '{}': {e}", path.display())
        })?;

        let mut store = Store::new(&engine, ());
        let mut linker: Linker<()> = Linker::new(&engine);
        // No-op stubs for wasi_snapshot_preview1 (and anything else the
        // standalone-wasm build imports). Funcs return zeroed results, which
        // for WASI means errno SUCCESS.
        linker
            .define_unknown_imports_as_default_values(&mut store, &module)
            .map_err(|e| anyhow!("failed to stub wasm imports: {e}"))?;

        let instance: Instance = linker
            .instantiate(&mut store, &module)
            .map_err(|e| anyhow!("failed to instantiate sim.wasm: {e}"))?;

        let memory = instance
            .get_memory(&mut store, "memory")
            .ok_or_else(|| anyhow!("sim.wasm does not export 'memory'"))?;

        macro_rules! func {
            ($name:literal) => {
                instance.get_typed_func(&mut store, $name).map_err(|e| {
                    anyhow!("sim.wasm missing or mistyped export '{}': {e}", $name)
                })?
            };
        }

        // Optional FFB export — old binaries simply don't have it.
        let f_ffb_torque = instance
            .get_typed_func::<(), f32>(&mut store, "sim_ffb_torque")
            .ok();

        let sim = Sim {
            blob_ptr: 0,
            blob_cap: 0,
            f_abi_version: func!("sim_abi_version"),
            f_alloc: func!("sim_alloc"),
            f_load_track: func!("sim_load_track"),
            f_reset: func!("sim_reset"),
            f_set_setup: instance.get_typed_func(&mut store, "sim_set_setup").ok(),
            f_set_setup3: instance.get_typed_func(&mut store, "sim_set_setup3").ok(),
            f_step: func!("sim_step"),
            f_replay: func!("sim_replay"),
            f_state_ptr: func!("sim_state_ptr"),
            f_state_size: func!("sim_state_size"),
            f_state_hash_lo: func!("sim_state_hash_lo"),
            f_state_hash_hi: func!("sim_state_hash_hi"),
            f_lap_time_ticks: func!("sim_lap_time_ticks"),
            f_ffb_torque,
            f_gear: instance.get_typed_func(&mut store, "sim_gear").ok(),
            f_tire_utilization: instance
                .get_typed_func::<u32, f32>(&mut store, "sim_tire_utilization")
                .ok(),
            f_wheel_damage: instance
                .get_typed_func::<u32, f32>(&mut store, "sim_wheel_damage")
                .ok(),
            f_tire_flat: instance.get_typed_func(&mut store, "sim_tire_flat").ok(),
            f_tire_load: instance.get_typed_func(&mut store, "sim_tire_load").ok(),
            f_part_flags: instance.get_typed_func(&mut store, "sim_part_flags").ok(),
            f_register_colliders: instance
                .get_typed_func(&mut store, "sim_register_colliders")
                .ok(),
            memory,
            store,
        };
        let mut sim = sim;

        let abi = sim.f_abi_version.call(&mut sim.store, ()).map_err(werr)?;
        if abi != EXPECTED_ABI_VERSION {
            bail!("sim.wasm ABI version {abi}, client expects {EXPECTED_ABI_VERSION}");
        }
        let state_size = sim.f_state_size.call(&mut sim.store, ()).map_err(werr)?;
        if state_size as usize != SIM_STATE_SIZE {
            bail!("sim_state_size() = {state_size}, contract says {SIM_STATE_SIZE}");
        }
        Ok(sim)
    }

    /// Copy a host buffer into wasm memory, reusing a persistent allocation
    /// (sim_alloc has no matching free export in ABI v1).
    fn write_blob(&mut self, bytes: &[u8]) -> Result<u32> {
        if bytes.is_empty() {
            return Ok(0);
        }
        if bytes.len() > self.blob_cap {
            let ptr = self
                .f_alloc
                .call(&mut self.store, bytes.len() as u32)
                .map_err(werr)?;
            if ptr == 0 {
                bail!("sim_alloc({}) returned null", bytes.len());
            }
            self.blob_ptr = ptr;
            self.blob_cap = bytes.len();
        }
        self.memory
            .write(&mut self.store, self.blob_ptr as usize, bytes)
            .context("writing blob into wasm memory")?;
        Ok(self.blob_ptr)
    }

    /// Register collidable / destructible world objects (ABI 1.6; no-op on
    /// older binaries without `sim_register_colliders`).
    #[allow(dead_code)]
    pub fn register_colliders(&mut self, colliders: &[WorldCollider]) -> Result<i32> {
        let Some(f_reg) = self.f_register_colliders.clone() else {
            return Ok(0);
        };
        if colliders.is_empty() {
            return f_reg.call(&mut self.store, (0, 0)).map_err(werr);
        }
        let count = colliders.len().min(4096);
        let mut blob = Vec::with_capacity(count * WorldCollider::SIZE);
        for c in &colliders[..count] {
            blob.extend_from_slice(&c.to_bytes());
        }
        let ptr = self.write_blob(&blob)?;
        let rc = f_reg
            .call(&mut self.store, (ptr, count as u32))
            .map_err(werr)?;
        if rc < 0 {
            bail!("sim_register_colliders rejected colliders (rc = {rc})");
        }
        Ok(rc)
    }

    /// A buffer of its own that stays as it is, for bytes the kernel may still read while it drives.
    fn place(&mut self, bytes: &[u8]) -> Result<u32> {
        let ptr = self.f_alloc.call(&mut self.store, bytes.len() as u32).map_err(werr)?;
        if ptr == 0 {
            bail!("sim_alloc({}) returned null", bytes.len());
        }
        self.memory
            .write(&mut self.store, ptr as usize, bytes)
            .context("writing into wasm memory")?;
        Ok(ptr)
    }

    /// The solid things beside the road, packed by the game's own world builder (48 bytes each).
    /// The referee drives with the same bytes, so a lap that touches one of them still matches.
    pub fn register_world(&mut self, packed: &[u8]) -> Result<u32> {
        if packed.is_empty() || packed.len() % WorldCollider::SIZE != 0 {
            bail!("the circuit's list of solid objects has a wrong length ({})", packed.len());
        }
        let register = self.f_register_colliders.clone().context("this kernel knows no solid objects")?;
        let count = (packed.len() / WorldCollider::SIZE) as u32;
        let ptr = self.place(packed)?;
        let rc = register.call(&mut self.store, (ptr, count)).map_err(werr)?;
        if rc < 0 {
            bail!("sim_register_colliders rejected the solid objects (rc = {rc})");
        }
        Ok(count)
    }

    /// Load the exact track.bin bytes (TRK1) into the kernel.
    pub fn load_track(&mut self, track_bytes: &[u8]) -> Result<()> {
        let ptr = self.place(track_bytes)?;
        let rc = self
            .f_load_track
            .call(&mut self.store, (ptr, track_bytes.len() as u32))
            .map_err(werr)?;
        if rc != 0 {
            bail!("sim_load_track rejected track blob (rc = {rc})");
        }
        Ok(())
    }

    /// Car to spawn pose, tick = 0.
    pub fn reset(&mut self) -> Result<()> {
        self.f_reset.call(&mut self.store, ()).map_err(werr)
    }

    /// A v2 log must have its setup applied between the reset and the first tick.
    pub fn set_setup(&mut self, setup: CarSetup) -> Result<()> {
        let f = self.f_set_setup.as_ref().context("LAPLOG v2 requires sim_set_setup")?;
        let args = (i32::from(setup.wing), i32::from(setup.bias), i32::from(setup.gearing));
        if f.call(&mut self.store, args).map_err(werr)? != 1 {
            bail!("physics kernel rejected the recorded car setup");
        }
        Ok(())
    }

    /// The same for the twelve signed bytes of a v3 log.
    pub fn set_setup3(&mut self, setup: &[u8; 12]) -> Result<()> {
        let f = self.f_set_setup3.clone().context("LAPLOG v3 requires sim_set_setup3")?;
        let ptr = self.write_blob(setup)?;
        if f.call(&mut self.store, ptr).map_err(werr)? != 1 {
            bail!("physics kernel rejected the recorded car setup");
        }
        Ok(())
    }

    /// One 400 Hz tick with quantized inputs (§2); returns status bits (§1.3).
    pub fn step_quantized(&mut self, steer: i16, throttle: u16, brake: u16, flags: u16) -> Result<u32> {
        self.f_step
            .call(
                &mut self.store,
                (steer as i32, throttle as u32, brake as u32, flags as u32),
            )
            .map_err(werr)
    }

    /// Replay a full tick log inside the kernel at max speed (§1.1 sim_replay).
    /// Records are the same 8-byte layout as LAPLOG §3.
    pub fn replay(&mut self, ticks: &[TickRecord]) -> Result<u32> {
        let mut blob = Vec::with_capacity(ticks.len() * 8);
        for t in ticks {
            blob.extend_from_slice(&t.to_bytes());
        }
        let ptr = self.write_blob(&blob)?;
        self.f_replay
            .call(&mut self.store, (ptr, ticks.len() as u32))
            .map_err(werr)
    }

    fn read_state(&mut self) -> Result<SimState> {
        let ptr = self.f_state_ptr.call(&mut self.store, ()).map_err(werr)? as usize;
        let mut buf = [0u8; SIM_STATE_SIZE];
        self.memory
            .read(&self.store, ptr, &mut buf)
            .context("reading SimStateV1 from wasm memory")?;
        Ok(SimState::from_bytes(&buf))
    }

    /// Steering rack torque in Nm for force feedback (docs/FFB.md). Returns
    /// 0.0 when the loaded kernel predates the `sim_ffb_torque` export or the
    /// call traps — FFB is best-effort and must never take the sim down.
    pub fn ffb_torque(&mut self) -> f32 {
        match &self.f_ffb_torque {
            Some(f) => f.call(&mut self.store, ()).unwrap_or(0.0),
            None => 0.0,
        }
    }

    pub fn gear(&mut self) -> Option<i32> {
        self.f_gear.as_ref()?.call(&mut self.store, ()).ok()
    }

    pub fn tire_utilization(&mut self, wheel: u32) -> f32 {
        match &self.f_tire_utilization {
            Some(f) => f.call(&mut self.store, wheel).unwrap_or(0.0),
            None => 0.0,
        }
    }

    pub fn wheel_damage(&mut self, wheel: u32) -> f32 {
        match &self.f_wheel_damage {
            Some(f) => f.call(&mut self.store, wheel).unwrap_or(0.0),
            None => 0.0,
        }
    }

    /// Optional readouts. Without measured normal force the wheel cannot
    /// transmit a periodic impact. Older kernels still supply rack torque.
    pub fn tire_flat(&mut self, wheel: u32) -> f32 {
        match &self.f_tire_flat {
            Some(f) => f.call(&mut self.store, wheel).unwrap_or(0.0),
            None => 0.0,
        }
    }

    pub fn tire_load(&mut self, wheel: u32) -> f32 {
        match &self.f_tire_load {
            Some(f) => f.call(&mut self.store, wheel).unwrap_or(0.0),
            None => 0.0,
        }
    }

    pub fn part_flags(&mut self) -> u32 {
        match &self.f_part_flags {
            Some(f) => f.call(&mut self.store, ()).unwrap_or(0),
            None => 0,
        }
    }

    fn read_state_hash(&mut self) -> Result<u64> {
        let lo = self.f_state_hash_lo.call(&mut self.store, ()).map_err(werr)? as u64;
        let hi = self.f_state_hash_hi.call(&mut self.store, ()).map_err(werr)? as u64;
        Ok((hi << 32) | lo)
    }
}

impl SimBackend for Sim {
    fn step(&mut self, rec: TickRecord) -> Result<u32> {
        self.step_quantized(rec.steer, rec.throttle, rec.brake, rec.flags)
    }
    fn state(&mut self) -> Result<SimState> {
        self.read_state()
    }
    fn state_hash(&mut self) -> Result<u64> {
        self.read_state_hash()
    }
    fn lap_time_ticks(&mut self) -> Result<u32> {
        self.f_lap_time_ticks.call(&mut self.store, ()).map_err(werr)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::game_loop::{GameLoop, DT_NANOS};
    use crate::input::{Control, SelectedInput};

    fn keyboard_launch() -> Result<(Sim, GameLoop, SelectedInput)> {
        let mut sim = Sim::load(Path::new("../assets/practice/ar01.wasm"))?;
        sim.load_track(&std::fs::read("../assets/tracks/week-902651/track.bin")?)?;
        sim.reset()?;
        let input = SelectedInput::new(None);
        let mut game = GameLoop::new(sim.state()?);
        input.keyboard.set_control(Control::Brake, true);
        for _ in 0..4 {
            game.advance_ns(100 * DT_NANOS, &mut sim, &input)?;
        }
        input.keyboard.set_control(Control::Brake, false);
        input.keyboard.set_control(Control::Throttle, true);
        while game.curr.speed * 3.6 < 80.0 {
            assert!(game.curr.tick < 4000, "unable to reach 80 km/h");
            game.advance_ns(DT_NANOS, &mut sim, &input)?;
        }
        Ok((sim, game, input))
    }

    #[test]
    fn replay_applies_setup_only_on_the_grid() -> Result<()> {
        let mut sim = Sim::load(Path::new("../assets/practice/ar01.wasm"))?;
        sim.load_track(&std::fs::read("../assets/tracks/club/track.bin")?)?;
        let setup = CarSetup { wing: -2, bias: 3, gearing: 2 };
        let ticks = vec![TickRecord { throttle: 45000, ..Default::default() }; 800];
        sim.reset()?;
        sim.set_setup(setup)?;
        sim.replay(&ticks)?;
        let tuned = sim.state_hash()?;
        assert!(sim.set_setup(setup).is_err());
        sim.reset()?;
        sim.replay(&ticks)?;
        assert_ne!(sim.state_hash()?, tuned);
        sim.reset()?;
        sim.set_setup(setup)?;
        sim.replay(&ticks)?;
        assert_eq!(sim.state_hash()?, tuned);
        Ok(())
    }

    #[test]
    fn keyboard_tap_changes_heading_without_hard_turn_in() -> Result<()> {
        let (mut sim, mut game, input) = keyboard_launch()?;
        // Summit Crest starts on a straight along +X. A 50 ms left tap
        // at 80 km/h should produce a small, positive yaw correction.
        let start = game.curr;
        input.keyboard.set_control(Control::SteerLeft, true);
        game.advance_ns(20 * DT_NANOS, &mut sim, &input)?;
        let angle = game.curr.wheels[0].steer_angle + game.curr.wheels[1].steer_angle;
        let degrees = (angle * 0.5).to_degrees();
        assert!((0.2..1.0).contains(&degrees), "road angle {degrees}°");
        assert!(game.curr.ang_vel[1] > 0.0);
        input.keyboard.set_control(Control::SteerLeft, false);
        game.advance_ns(40 * DT_NANOS, &mut sim, &input)?;
        assert_eq!(game.log.last().unwrap().steer, 0);
        game.advance_ns(100 * DT_NANOS, &mut sim, &input)?;
        let lateral = start.pos[2] - game.curr.pos[2];
        eprintln!("80 km/h, 50 ms tap: {degrees:.3}° road angle, {lateral:.3} m left after 400 ms");
        assert!((0.001..0.15).contains(&lateral), "lateral travel {lateral} m");
        Ok(())
    }

    #[test]
    fn keyboard_stops_without_front_lock_and_replays_exactly() -> Result<()> {
        let (mut sim, mut game, input) = keyboard_launch()?;
        let start = game.curr;
        input.keyboard.set_control(Control::Throttle, false);
        input.keyboard.set_control(Control::Brake, true);
        let mut peak_slip = 0.0_f32;
        while game.curr.speed * 3.6 > 1.0 {
            assert!(game.curr.tick - start.tick < 2400, "failed to stop");
            game.advance_ns(DT_NANOS, &mut sim, &input)?;
            if game.curr.speed * 3.6 >= 12.0 {
                for tire in &game.curr.wheels[..2] {
                    peak_slip = peak_slip.max(-tire.slip_ratio);
                }
            }
        }
        let distance = game.curr.pos[0] - start.pos[0];
        let launch = (start.tick - 400) as f32 / 400.0;
        eprintln!("80 km/h after {launch:.3} s, stop {distance:.2} m, peak front slip {peak_slip:.3}");
        // A careful foot needs 27 m from 100 km/h (docs/DYNAMICS.md), so 17 m from 80; the key adds its ramp.
        assert!((16.0..23.0).contains(&distance), "stopping distance {distance} m");
        assert!((0.07..0.4).contains(&peak_slip), "front braking slip {peak_slip}");
        let hash = sim.state_hash()?;
        sim.reset()?;
        sim.replay(&game.log)?;
        assert_eq!(sim.state_hash()?, hash);
        Ok(())
    }

    #[test]
    #[ignore = "requires a built physics/out/sim.wasm"]
    fn held_shifts_engage_once_and_replay() -> Result<()> {
        let mut sim = Sim::load(Path::new("../physics/out/sim.wasm"))?;
        sim.load_track(&std::fs::read("../assets/tracks/week-902651/track.bin")?)?;
        sim.reset()?;
        let input = SelectedInput::new(None);
        let mut game = GameLoop::new(sim.state()?);
        for (key, delay, from, to) in [(Control::ShiftUp, 28, 1, 2), (Control::ShiftDown, 48, 2, 1)] {
            input.keyboard.set_control(key, true);
            game.advance_ns(delay * DT_NANOS, &mut sim, &input)?;
            assert_eq!(sim.gear(), Some(from));
            game.advance_ns(DT_NANOS, &mut sim, &input)?;
            assert_eq!(sim.gear(), Some(to));
            game.advance_ns(100 * DT_NANOS, &mut sim, &input)?;
            assert_eq!(sim.gear(), Some(to), "a held key must not retrigger");
            input.keyboard.set_control(key, false);
            game.advance_ns(DT_NANOS, &mut sim, &input)?;
        }

        let hash = sim.state_hash()?;
        sim.reset()?;
        sim.replay(&game.log)?;
        assert_eq!(sim.state_hash()?, hash);
        Ok(())
    }

    /// Craft a 200-byte SimStateV1 buffer and check every field decodes from
    /// its exact contract offset.
    #[test]
    fn sim_state_decodes_at_exact_offsets() {
        let mut b = [0u8; SIM_STATE_SIZE];
        b[0..4].copy_from_slice(&7u32.to_le_bytes()); // tick
        b[4..8].copy_from_slice(&1.5f32.to_le_bytes()); // pos.x
        b[8..12].copy_from_slice(&2.5f32.to_le_bytes()); // pos.y
        b[12..16].copy_from_slice(&(-3.0f32).to_le_bytes()); // pos.z
        // quat (x,y,z,w) at 16
        for (i, v) in [0.0f32, 0.0, 0.0, 1.0].iter().enumerate() {
            b[16 + i * 4..20 + i * 4].copy_from_slice(&v.to_le_bytes());
        }
        b[32..36].copy_from_slice(&10.0f32.to_le_bytes()); // lin_vel.x
        b[44..48].copy_from_slice(&0.5f32.to_le_bytes()); // ang_vel.x

        // wheel 0 starts at 56; wheel 3 at 56 + 3*32 = 152
        b[56..60].copy_from_slice(&(-0.9f32).to_le_bytes()); // wheel0 pos.x
        b[68..72].copy_from_slice(&6.28f32.to_le_bytes()); // wheel0 spin_angle (56+12)
        b[72..76].copy_from_slice(&0.3f32.to_le_bytes()); // wheel0 steer_angle (56+16)
        b[152..156].copy_from_slice(&9.0f32.to_le_bytes()); // wheel3 pos.x
        b[176..180].copy_from_slice(&0.11f32.to_le_bytes()); // wheel3 slip_ratio (152+24)
        b[180..184].copy_from_slice(&0.22f32.to_le_bytes()); // wheel3 slip_angle (152+28)

        b[184..188].copy_from_slice(&42.0f32.to_le_bytes()); // speed
        b[188..192].copy_from_slice(&0.75f32.to_le_bytes()); // lap progress
        b[192..196].copy_from_slice(&0b1011u32.to_le_bytes()); // checkpoint mask
        b[196..200].copy_from_slice(&33400u32.to_le_bytes()); // lap_time_ticks

        let s = SimState::from_bytes(&b);
        assert_eq!(s.tick, 7);
        assert_eq!(s.pos, [1.5, 2.5, -3.0]);
        assert_eq!(s.quat, [0.0, 0.0, 0.0, 1.0]);
        assert_eq!(s.lin_vel, [10.0, 0.0, 0.0]);
        assert_eq!(s.ang_vel, [0.5, 0.0, 0.0]);
        assert_eq!(s.wheels[0].pos[0], -0.9);
        assert_eq!(s.wheels[0].spin_angle, 6.28);
        assert_eq!(s.wheels[0].steer_angle, 0.3);
        assert_eq!(s.wheels[3].pos[0], 9.0);
        assert_eq!(s.wheels[3].slip_ratio, 0.11);
        assert_eq!(s.wheels[3].slip_angle, 0.22);
        assert_eq!(s.speed, 42.0);
        assert_eq!(s.lap_progress, 0.75);
        assert_eq!(s.checkpoint_mask, 0b1011);
        assert_eq!(s.lap_time_ticks, 33400);
    }

    #[test]
    fn missing_wasm_gives_clear_error() {
        let msg = match Sim::load(Path::new("definitely/not/a/real/sim.wasm")) {
            Ok(_) => panic!("load unexpectedly succeeded"),
            Err(err) => format!("{err}"),
        };
        assert!(msg.contains("sim.wasm not found"), "unhelpful error: {msg}");
        assert!(msg.contains("--sim-wasm"), "should mention the CLI flag: {msg}");
    }

    #[test]
    fn write_blob_reuses_allocation_for_equal_or_smaller_blobs() -> Result<()> {
        let mut sim = Sim::load(Path::new("../assets/practice/ar01.wasm"))?;
        let track = std::fs::read("../assets/tracks/week-902651/track.bin")?;

        let ptr1 = sim.write_blob(&track)?;
        assert_ne!(ptr1, 0);
        let cap1 = sim.blob_cap;
        assert_eq!(cap1, track.len());

        // Equal size and smaller blobs reuse the exact same WASM heap allocation
        let ptr2 = sim.write_blob(&track)?;
        assert_eq!(ptr2, ptr1);
        let ptr3 = sim.write_blob(&track[..128])?;
        assert_eq!(ptr3, ptr1);
        assert_eq!(sim.blob_cap, cap1);

        // Strictly larger blob allocates a bigger buffer and updates blob_cap
        let mut larger = track.clone();
        larger.extend_from_slice(&[0u8; 64]);
        let ptr4 = sim.write_blob(&larger)?;
        assert_ne!(ptr4, ptr1);
        assert_eq!(sim.blob_cap, larger.len());

        // Repeated load_track calls never advance blob_ptr
        for _ in 0..8 {
            sim.load_track(&track)?;
        }
        assert_eq!(sim.blob_ptr, ptr4);
        Ok(())
    }

    #[test]
    fn world_collider_serializes_48_bytes_at_exact_abi_offsets() {
        let c = WorldCollider {
            id: 42,
            kind: 6,
            material: 5,
            pos: [1.5, 2.5, -3.25],
            yaw: 0.75,
            half: [0.12, 0.28, 0.12],
            mass: 8.0,
            break_speed: 3.0,
            deform_max: 0.35,
        };
        let b = c.to_bytes();
        assert_eq!(b.len(), 48);
        assert_eq!(u32::from_le_bytes(b[0..4].try_into().unwrap()), 42);
        assert_eq!(u16::from_le_bytes(b[4..6].try_into().unwrap()), 6);
        assert_eq!(u16::from_le_bytes(b[6..8].try_into().unwrap()), 5);
        assert_eq!(f32::from_le_bytes(b[8..12].try_into().unwrap()), 1.5);
        assert_eq!(f32::from_le_bytes(b[12..16].try_into().unwrap()), 2.5);
        assert_eq!(f32::from_le_bytes(b[16..20].try_into().unwrap()), -3.25);
        assert_eq!(f32::from_le_bytes(b[20..24].try_into().unwrap()), 0.75);
        assert_eq!(f32::from_le_bytes(b[24..28].try_into().unwrap()), 0.12);
        assert_eq!(f32::from_le_bytes(b[28..32].try_into().unwrap()), 0.28);
        assert_eq!(f32::from_le_bytes(b[32..36].try_into().unwrap()), 0.12);
        assert_eq!(f32::from_le_bytes(b[36..40].try_into().unwrap()), 8.0);
        assert_eq!(f32::from_le_bytes(b[40..44].try_into().unwrap()), 3.0);
        assert_eq!(f32::from_le_bytes(b[44..48].try_into().unwrap()), 0.35);
    }

    #[test]
    fn register_colliders_binds_world_colliders_cleanly() -> Result<()> {
        let mut sim = Sim::load(Path::new("../assets/practice/ar01.wasm"))?;
        sim.load_track(&std::fs::read("../assets/tracks/week-902651/track.bin")?)?;
        let colliders = [WorldCollider {
            id: 1,
            kind: 5,
            material: 5,
            pos: [25.0, 1.0, 0.0],
            yaw: 0.0,
            half: [1.0, 1.0, 0.2],
            mass: 4.0,
            break_speed: 2.0,
            deform_max: 0.0,
        }];
        let rc = sim.register_colliders(&colliders)?;
        assert!(rc >= 0);
        sim.reset()?;
        Ok(())
    }
}
