//! sttr-client — native client for the serverless time-trial racing game.
//!
//! Without a subcommand it races on the live circuit, as `race` does.
//!
//! Subcommands:
//!   race    interactive session (wgpu window, wheel/keyboard input)
//!   submit  submit an existing lap.laplog over WebSocket
//!   replay  headless local verification of a lap.laplog through sim.wasm
//!   devices list input devices gilrs can see

mod behavior;
mod ffb;
mod game_loop;
mod input;
mod laplog;
mod live;
mod render;
mod signing;
mod sim;
mod submit;
mod track;

use std::path::PathBuf;

use anyhow::{bail, Context, Result};
use clap::{Args, Parser, Subcommand, ValueEnum};

use crate::input::{
    detect_gamepads, parse_binding, parse_shift_button, Binding, Rim, SelectedInput, WheelConfig, WheelInput,
};
use crate::laplog::LapLog;
use crate::sim::{Sim, SimBackend, STATUS_ERROR, STATUS_LAP_COMPLETE, STATUS_LAP_INVALID, STATUS_LIMITS};
use crate::signing::Identity;
use crate::track::Track;

#[derive(Parser)]
#[command(name = "sttr-client", version, about = "serverless time-trial racing client")]
struct Cli {
    #[command(subcommand)]
    command: Option<Command>,
}

#[derive(Subcommand)]
enum Command {
    /// Drive: open a window, run the sim at 400 Hz, record and sign your lap.
    Race(RaceArgs),
    /// Submit a previously recorded lap.laplog to the leaderboard server.
    Submit(SubmitArgs),
    /// Headless replay of a lap.laplog through sim.wasm (local verification).
    Replay(ReplayArgs),
    /// List input devices visible to gilrs.
    Devices,
}

#[derive(Clone, Copy, PartialEq, Eq, ValueEnum)]
enum InputKind {
    Wheel,
    Keyboard,
}

#[derive(Args)]
struct RaceArgs {
    /// Local track.bin (TRK1) path.
    #[arg(long, conflicts_with = "server")]
    track: Option<PathBuf>,
    /// Server whose circuit, physics and solid objects are fetched at every start [default: the live game].
    #[arg(long)]
    server: Option<String>,
    /// Path to the deterministic physics kernel (the server's own without --track,
    /// ../physics/out/sim.wasm with it).
    #[arg(long)]
    sim_wasm: Option<PathBuf>,
    /// Force an input backend (default: wheel if a gamepad is detected).
    #[arg(long, value_enum)]
    input: Option<InputKind>,
    /// Physical lock-to-lock rotation, Windows driving wheel only. Requires --input wheel.
    #[arg(long, requires = "input", value_parser = clap::value_parser!(u16).range(180..=2520))]
    wheel_range_deg: Option<u16>,
    /// gilrs binding for steering (e.g. leftstickx, rightstickx, leftz).
    #[arg(long, default_value = "leftstickx")]
    steer_axis: String,
    /// gilrs binding for throttle (axis or trigger, e.g. righttrigger2, rightz).
    #[arg(long, default_value = "righttrigger2")]
    throttle_axis: String,
    /// gilrs binding for brake (axis or trigger, e.g. lefttrigger2, leftz).
    #[arg(long, default_value = "lefttrigger2")]
    brake_axis: String,
    /// Upshift paddle (RB). Use a gilrs button such as north, west, south or righttrigger.
    #[arg(long, default_value = "righttrigger", value_parser = parse_shift_button)]
    shift_up_button: gilrs::Button,
    /// Downshift paddle (LB). Q/E also shift down/up in either input mode.
    #[arg(long, default_value = "lefttrigger", value_parser = parse_shift_button)]
    shift_down_button: gilrs::Button,
    /// Display name on the leaderboard (max 24 chars).
    #[arg(long, default_value = "anonymous")]
    name: String,
    /// wss:// submit endpoint [default: the server the circuit came from; none with --track].
    #[arg(long)]
    submit_to: Option<String>,
    /// Keep laps on this computer and submit none.
    #[arg(long, conflicts_with = "submit_to")]
    no_submit: bool,
    /// Where to write the recorded lap.
    #[arg(long, default_value = "lap.laplog")]
    out: PathBuf,
    /// Disable force feedback output (overrides ffb.toml).
    #[arg(long)]
    no_ffb: bool,
}

#[derive(Args)]
struct SubmitArgs {
    /// lap.laplog file to submit.
    laplog: PathBuf,
    /// wss:// submit endpoint (CONTRACTS.md §5).
    #[arg(long)]
    to: String,
    /// Display name on the leaderboard (max 24 chars).
    #[arg(long, default_value = "anonymous")]
    name: String,
}

#[derive(Args)]
struct ReplayArgs {
    /// lap.laplog file to replay.
    laplog: PathBuf,
    /// The exact track.bin the lap was driven on.
    #[arg(long)]
    track: PathBuf,
    /// Path to the deterministic physics kernel.
    #[arg(long, default_value = "../physics/out/sim.wasm")]
    sim_wasm: PathBuf,
    /// The circuit's solid objects ({server}/native/<track hash>.world), as the referee has them.
    #[arg(long)]
    world: Option<PathBuf>,
}

fn main() {
    let cli = Cli::parse();
    // Started without anything, as with a double click: the live circuit with the usual settings
    let command = cli.command.unwrap_or_else(|| match Cli::parse_from(["sttr-client", "race"]).command {
        Some(race) => race,
        None => unreachable!("race is a command"),
    });
    let result = match command {
        Command::Race(args) => cmd_race(args),
        Command::Submit(args) => cmd_submit(args),
        Command::Replay(args) => cmd_replay(args),
        Command::Devices => cmd_devices(),
    };
    if let Err(e) = result {
        eprintln!("error: {e:#}");
        std::process::exit(1);
    }
}

// ---------------------------------------------------------------------------

fn select_input(args: &RaceArgs) -> Result<SelectedInput> {
    let mut config = WheelConfig {
        steer: parse_binding(&args.steer_axis)
            .with_context(|| format!("unknown --steer-axis '{}'", args.steer_axis))?,
        throttle: parse_binding(&args.throttle_axis)
            .with_context(|| format!("unknown --throttle-axis '{}'", args.throttle_axis))?,
        brake: parse_binding(&args.brake_axis)
            .with_context(|| format!("unknown --brake-axis '{}'", args.brake_axis))?,
        shift_up: Some(args.shift_up_button),
        shift_down: Some(args.shift_down_button),
        ..WheelConfig::default()
    };

    if let Some(degrees) = args.wheel_range_deg {
        if args.input != Some(InputKind::Wheel) {
            bail!("--wheel-range-deg requires --input wheel");
        }
        config.rim = Some(Rim { degrees, product: ffb::driving_product()? });
    }

    if args.input != Some(InputKind::Keyboard) {
        let axes = [config.steer, config.throttle, config.brake];
        if config.shift_up == config.shift_down {
            bail!("choose distinct --shift-up-button and --shift-down-button values");
        }
        // Existing custom pedal bindings take priority over default bumpers.
        for (direction, binding) in [("up", &mut config.shift_up), ("down", &mut config.shift_down)] {
            if binding.is_some_and(|button| axes.contains(&Binding::Button(button))) {
                eprintln!("shift {direction} button already drives an axis, use Q/E or remap --shift-{direction}-button");
                *binding = None;
            }
        }
    }
    println!("shifting: Q/E down/up (LB/RB on a standard pad by default)");

    const KEYBOARD_HELP: &str = "WASD/arrows drive, hold Shift for fine control, Space for handbrake";
    match args.input {
        Some(InputKind::Wheel) => {
            let w = WheelInput::new(config).map_err(|e| anyhow::anyhow!(e))?;
            println!("input: wheel/gamepad (forced)");
            Ok(SelectedInput::new(Some(w)))
        }
        Some(InputKind::Keyboard) => {
            println!("input: keyboard (forced) — {KEYBOARD_HELP}");
            Ok(SelectedInput::new(None))
        }
        None => {
            let pads = detect_gamepads();
            if pads.is_empty() {
                println!("input: keyboard (no gamepad detected) — {KEYBOARD_HELP}");
                Ok(SelectedInput::new(None))
            } else {
                println!("input: wheel/gamepad (detected: {})", pads.join(", "));
                match WheelInput::new(config) {
                    Ok(w) => Ok(SelectedInput::new(Some(w))),
                    Err(e) => {
                        eprintln!("wheel init failed ({e}); falling back to keyboard — {KEYBOARD_HELP}");
                        Ok(SelectedInput::new(None))
                    }
                }
            }
        }
    }
}

fn cmd_race(args: RaceArgs) -> Result<()> {
    if args.name.chars().count() > 24 {
        bail!("--name must be at most 24 characters (CONTRACTS.md §5)");
    }
    // A local circuit, or whatever the server drives today: the referee judges with exactly these files
    let (track_bytes, world, sim_path, mut submit_to) = match &args.track {
        Some(path) => (
            std::fs::read(path).with_context(|| format!("reading track '{}'", path.display()))?,
            None,
            args.sim_wasm.clone().unwrap_or_else(|| PathBuf::from("../physics/out/sim.wasm")),
            args.submit_to.clone(),
        ),
        None => {
            let server = args.server.as_deref().unwrap_or(live::SERVER);
            let files = live::fetch(server)?;
            // Without the server, or with another physics, no lap can count
            let counts = files.fresh && files.world.is_some() && args.sim_wasm.is_none();
            let submit = counts.then(|| args.submit_to.clone().unwrap_or_else(|| live::submit_url(server)));
            if !counts {
                eprintln!("practice only: laps of this session are not submitted");
            }
            (files.track, files.world, args.sim_wasm.clone().unwrap_or(files.sim), submit)
        }
    };
    if args.no_submit {
        submit_to = None;
    }
    let mut track = Track::parse(&track_bytes).map_err(|e| anyhow::anyhow!("bad track: {e}"))?;
    println!(
        "track: hash {:016x}, {} centerline samples, {} checkpoints, {} terrain tris, {} props",
        track.hash,
        track.centerline.len(),
        track.checkpoints.len(),
        track.terrain_triangles.len(),
        track.props.len()
    );

    let mut sim = Sim::load(&sim_path)?;
    sim.load_track(&track_bytes)?;
    if let Some(world) = &world {
        println!("solid objects: {}", sim.register_world(world)?);
        track.add_solids(world);
    }
    sim.reset()?;
    println!("sim.wasm loaded from '{}'", sim_path.display());

    let input = select_input(&args)?;

    // FFB config from the OS config dir (written on first run); --no-ffb wins.
    let mut ffb_config = ffb::FfbConfig::load_or_create_default();
    if args.no_ffb {
        ffb_config.enabled = false;
    }

    render::run_race(render::RaceContext {
        sim,
        track,
        input,
        name: args.name,
        submit_to,
        out_path: args.out,
        ffb: ffb_config,
    })
}

fn cmd_submit(args: SubmitArgs) -> Result<()> {
    if args.name.chars().count() > 24 {
        bail!("--name must be at most 24 characters (CONTRACTS.md §5)");
    }
    let bytes = std::fs::read(&args.laplog)
        .with_context(|| format!("reading '{}'", args.laplog.display()))?;
    // Validate before sending; the exact on-disk bytes are what gets signed.
    let log = LapLog::deserialize(&bytes).map_err(|e| anyhow::anyhow!("invalid laplog: {e}"))?;
    println!(
        "lap: {} ticks ({:.3} s), track {:016x}, final hash {:016x}",
        log.ticks.len(),
        log.claimed_lap_ticks as f64 * game_loop::DT,
        log.track_hash,
        log.final_state_hash
    );

    let identity = Identity::load_or_generate()?;
    let sig = identity.sign_laplog(&bytes);
    let outcome = submit::submit_blocking(
        &args.to,
        &identity.public_key_bytes(),
        &sig,
        &args.name,
        &bytes,
        None,
    )?;
    println!("server verdict: {outcome}");
    if outcome.status == submit::SubmitStatus::Rejected {
        std::process::exit(2);
    }
    Ok(())
}

fn cmd_replay(args: ReplayArgs) -> Result<()> {
    let bytes = std::fs::read(&args.laplog)
        .with_context(|| format!("reading '{}'", args.laplog.display()))?;
    let log = LapLog::deserialize(&bytes).map_err(|e| anyhow::anyhow!("invalid laplog: {e}"))?;

    let track_bytes = std::fs::read(&args.track)
        .with_context(|| format!("reading track '{}'", args.track.display()))?;
    let track_hash = laplog::fnv1a64(&track_bytes);
    if track_hash != log.track_hash {
        bail!(
            "track mismatch: laplog was recorded on {:016x}, '{}' hashes to {track_hash:016x}",
            log.track_hash,
            args.track.display()
        );
    }

    let mut sim = Sim::load(&args.sim_wasm)?;
    sim.load_track(&track_bytes)?;
    if let Some(path) = &args.world {
        sim.register_world(&std::fs::read(path).with_context(|| format!("reading '{}'", path.display()))?)?;
    }
    sim.reset()?;
    if let Some(setup) = &log.setup3 {
        sim.set_setup3(setup)?;
    } else if let Some(setup) = log.setup {
        sim.set_setup(setup)?;
    }

    println!("replaying {} ticks …", log.ticks.len());
    let started = std::time::Instant::now();
    let status = sim.replay(&log.ticks)?;
    let elapsed = started.elapsed();

    let final_hash = sim.state_hash()?;
    let lap_ticks = sim.lap_time_ticks()?;

    println!("replay finished in {:.1} ms", elapsed.as_secs_f64() * 1000.0);
    println!("status bits:      {status:#010x}");
    println!("final state hash: {final_hash:016x} (logged {:016x})", log.final_state_hash);
    println!(
        "lap time:         {lap_ticks} ticks = {:.3} s (claimed {} ticks)",
        lap_ticks as f64 * game_loop::DT,
        log.claimed_lap_ticks
    );

    let hash_ok = final_hash == log.final_state_hash;
    let ticks_ok = lap_ticks == log.claimed_lap_ticks && lap_ticks as usize == log.ticks.len();
    let complete = status & STATUS_LAP_COMPLETE != 0;
    let invalid = status & (STATUS_LAP_INVALID | STATUS_LIMITS | STATUS_ERROR) != 0;

    if hash_ok && ticks_ok && complete && !invalid {
        println!("VERDICT: MATCH — this lap replays deterministically");
        Ok(())
    } else {
        if !hash_ok {
            eprintln!("MISMATCH: final state hash differs");
        }
        if !ticks_ok {
            eprintln!("MISMATCH: lap tick count differs");
        }
        if !complete {
            eprintln!("MISMATCH: replay did not reach LAP_COMPLETE");
        }
        if invalid {
            eprintln!("MISMATCH: replay flagged LAP_INVALID/LIMITS/ERROR");
        }
        std::process::exit(3);
    }
}

fn cmd_devices() -> Result<()> {
    let pads = detect_gamepads();
    if pads.is_empty() {
        println!("no gamepads/wheels detected by gilrs");
        println!("(on Windows, gilrs sees XInput devices; DirectInput-only wheels may not appear)");
    } else {
        println!("detected {} device(s):", pads.len());
        for p in &pads {
            println!("  - {p}");
        }
    }
    Ok(())
}
