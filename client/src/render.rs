//! APEX wgpu + winit Cook-Torrance PBR renderer and interactive race app.
//!
//! Physics cadence lives in `game_loop`; this module draws whatever
//! interpolated pose it is handed with `PresentMode::AutoVsync` + 2 ms floor
//! and live aspect ratio (21:9 / 32:9 native). Features:
//!   • Explicit sRGB surface + 4× MSAA color/depth resolve;
//!   • 2048×2048 texel-snapped directional shadow map (5-tap PCF + under-car contact AO);
//!   • Full-screen physical atmospheric sky dome (Rayleigh/Mie, clouds, night stars);
//!   • Dynamic lighting presets (`L`: Golden / Midday / Overcast / Wet / Night) with
//!     wet-asphalt Fresnel puddles & forward night LED headlights;
//!   • Cook-Torrance GGX PBR + clearcoat automotive paint + 2×2 twill carbon weave + AgX;
//!   • Sculpted AR-01 bodywork (multi-station sidepods, tubular FIA Halo, cambered
//!     airfoil wings, beveled tire shoulders, concave multi-spoke wheel rims);
//!   • TRK1 v2 static collision prop batching (tire stacks, Armco, walls);
//!   • Multi-camera seats (`C`: chase / cockpit / bumper), `R` lap restart, focus-pause.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use anyhow::{anyhow, Context, Result};
use bytemuck::{Pod, Zeroable};
use glam::{Mat4, Quat, Vec3};
use winit::application::ApplicationHandler;
use winit::event::{ElementState, KeyEvent, WindowEvent};
use winit::event_loop::{ActiveEventLoop, ControlFlow, EventLoop};
use winit::keyboard::{KeyCode, PhysicalKey};
use winit::window::{Window, WindowId};

use crate::behavior::RuntimeBehaviorCollector;
use crate::ffb::{Ffb, FfbConfig, FfbTelemetry};
use crate::game_loop::{interpolate, GameLoop};
use crate::input::{Control, SelectedInput};
use crate::laplog::LapLog;
use crate::sim::Sim;
use crate::signing::Identity;
use crate::submit::{SessionChallenge, SubmissionProof};
use crate::track::Track;

pub const FOV_Y_RADIANS: f32 = 60.0_f32.to_radians();
pub const Z_NEAR: f32 = 0.1;
pub const Z_FAR: f32 = 4000.0;

const MSAA_SAMPLES: u32 = 4;
const SHADOW_MAP_SIZE: u32 = 2048;
const SHADOW_HALF_EXTENT: f32 = 38.0;
const MIN_FRAME_TIME: Duration = Duration::from_millis(2);

// Kept public for backward compatibility with unit tests and layout helpers.
#[allow(dead_code)]
pub const CHASSIS_HALF: [f32; 3] = [0.95, 0.6, 2.2];
#[allow(dead_code)]
pub const WHEEL_HALF: [f32; 3] = [0.15, 0.3, 0.3];

// APEX PBR palette: linear RGB + material [roughness, metalness, surface_kind, emissive]
const COLOR_RIBBON: [f32; 4] = [0.14, 0.15, 0.17, 1.0];
const MAT_RIBBON: [f32; 4] = [0.84, 0.04, 1.0, 0.0];

const COLOR_TERRAIN: [f32; 4] = [0.11, 0.18, 0.12, 1.0];
const MAT_TERRAIN: [f32; 4] = [0.95, 0.0, 2.0, 0.0];

const COLOR_EDGE: [f32; 4] = [0.88, 0.91, 0.95, 1.0];
const MAT_EDGE: [f32; 4] = [0.55, 0.0, 0.0, 0.22];

const COLOR_KERB_RED: [f32; 4] = [0.78, 0.11, 0.10, 1.0];
const COLOR_KERB_WHITE: [f32; 4] = [0.88, 0.89, 0.90, 1.0];
const MAT_KERB: [f32; 4] = [0.65, 0.02, 0.0, 0.12];

const COLOR_PROP_TIRE: [f32; 4] = [0.048, 0.052, 0.058, 1.0];
const MAT_PROP_TIRE: [f32; 4] = [0.88, 0.02, 0.0, 0.0];

const COLOR_PROP_ARMCO: [f32; 4] = [0.56, 0.60, 0.64, 1.0];
const MAT_PROP_ARMCO: [f32; 4] = [0.34, 0.84, 0.0, 0.0];

const COLOR_PROP_WALL: [f32; 4] = [0.46, 0.47, 0.45, 1.0];
const MAT_PROP_WALL: [f32; 4] = [0.86, 0.02, 0.0, 0.0];

const COLOR_CHASSIS: [f32; 4] = [0.72, 0.048, 0.052, 1.0];
const MAT_CHASSIS: [f32; 4] = [0.16, 0.45, 4.0, 0.0];

const COLOR_CARBON: [f32; 4] = [0.045, 0.052, 0.068, 1.0];
const MAT_CARBON: [f32; 4] = [0.30, 0.34, 5.0, 0.0];

const COLOR_ACCENT: [f32; 4] = [0.09, 0.86, 0.80, 1.0];
const MAT_ACCENT: [f32; 4] = [0.22, 0.48, 4.0, 0.0];

const COLOR_WHEEL: [f32; 4] = [0.032, 0.035, 0.044, 1.0];
const MAT_WHEEL: [f32; 4] = [0.84, 0.04, 0.0, 0.0];

const COLOR_RIM: [f32; 4] = [0.46, 0.50, 0.56, 1.0];
const MAT_RIM: [f32; 4] = [0.20, 0.90, 0.0, 0.0];

// ---------------------------------------------------------------------------
// Lighting presets (L cycles Golden -> Midday -> Overcast -> Wet -> Night)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LightingPreset {
    Golden,
    Midday,
    Overcast,
    Wet,
    Night,
}

impl LightingPreset {
    pub fn next(self) -> Self {
        match self {
            LightingPreset::Golden => LightingPreset::Midday,
            LightingPreset::Midday => LightingPreset::Overcast,
            LightingPreset::Overcast => LightingPreset::Wet,
            LightingPreset::Wet => LightingPreset::Night,
            LightingPreset::Night => LightingPreset::Golden,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            LightingPreset::Golden => "golden",
            LightingPreset::Midday => "midday",
            LightingPreset::Overcast => "overcast",
            LightingPreset::Wet => "wet",
            LightingPreset::Night => "night",
        }
    }

    fn params(self) -> LightingParams {
        match self {
            LightingPreset::Golden => LightingParams {
                sun_dir: Vec3::new(-0.82, -0.26, -0.51).normalize(),
                sun_intensity: 3.5,
                light_color: [1.0, 0.78, 0.48],
                sky_top: [0.06, 0.18, 0.48],
                sky_horizon: [0.88, 0.54, 0.30],
                fog_near: 110.0,
                fog_far: 720.0,
                wetness: 0.0,
                stars: 0.0,
                headlight: 0.0,
                cloud_cover: 0.45,
                sun_disc: 1.0,
                hemi_int: 0.90,
                shadow_str: 0.85,
            },
            LightingPreset::Midday => LightingParams {
                sun_dir: Vec3::new(-0.34, -0.78, -0.52).normalize(),
                sun_intensity: 3.8,
                light_color: [1.0, 0.96, 0.88],
                sky_top: [0.04, 0.20, 0.62],
                sky_horizon: [0.52, 0.72, 0.96],
                fog_near: 140.0,
                fog_far: 920.0,
                wetness: 0.0,
                stars: 0.0,
                headlight: 0.0,
                cloud_cover: 0.38,
                sun_disc: 1.0,
                hemi_int: 0.95,
                shadow_str: 0.88,
            },
            LightingPreset::Overcast => LightingParams {
                sun_dir: Vec3::new(-0.30, -0.76, -0.57).normalize(),
                sun_intensity: 1.05,
                light_color: [0.84, 0.88, 0.94],
                sky_top: [0.18, 0.22, 0.27],
                sky_horizon: [0.46, 0.50, 0.55],
                fog_near: 90.0,
                fog_far: 620.0,
                wetness: 0.0,
                stars: 0.0,
                headlight: 0.15,
                cloud_cover: 0.85,
                sun_disc: 0.0,
                hemi_int: 1.35,
                shadow_str: 0.40,
            },
            LightingPreset::Wet => LightingParams {
                sun_dir: Vec3::new(-0.32, -0.69, -0.65).normalize(),
                sun_intensity: 1.15,
                light_color: [0.76, 0.84, 0.94],
                sky_top: [0.08, 0.12, 0.18],
                sky_horizon: [0.28, 0.35, 0.44],
                fog_near: 64.0,
                fog_far: 540.0,
                wetness: 1.0,
                stars: 0.0,
                headlight: 0.65,
                cloud_cover: 0.92,
                sun_disc: 0.0,
                hemi_int: 1.25,
                shadow_str: 0.45,
            },
            LightingPreset::Night => LightingParams {
                sun_dir: Vec3::new(0.45, -0.35, 0.82).normalize(),
                sun_intensity: 0.58,
                light_color: [0.55, 0.72, 0.98],
                sky_top: [0.004, 0.010, 0.028],
                sky_horizon: [0.028, 0.055, 0.115],
                fog_near: 80.0,
                fog_far: 460.0,
                wetness: 0.0,
                stars: 1.0,
                headlight: 1.0,
                cloud_cover: 0.24,
                sun_disc: 0.0,
                hemi_int: 0.42,
                shadow_str: 0.65,
            },
        }
    }
}

struct LightingParams {
    sun_dir: Vec3,
    sun_intensity: f32,
    light_color: [f32; 3],
    sky_top: [f32; 3],
    sky_horizon: [f32; 3],
    fog_near: f32,
    fog_far: f32,
    wetness: f32,
    stars: f32,
    headlight: f32,
    cloud_cover: f32,
    sun_disc: f32,
    hemi_int: f32,
    shadow_str: f32,
}

// ---------------------------------------------------------------------------
// CPU mesh generation (pure — unit-testable without a GPU)
// ---------------------------------------------------------------------------

#[repr(C)]
#[derive(Debug, Clone, Copy, Pod, Zeroable)]
pub struct Vertex {
    pub pos: [f32; 3],
    pub normal: [f32; 3],
}

#[derive(Debug, Default, Clone)]
pub struct MeshData {
    pub vertices: Vec<Vertex>,
    pub indices: Vec<u32>,
}

impl MeshData {
    fn append_box(&mut self, center: Vec3, half: Vec3) {
        self.append_oriented_box(center, half, Quat::IDENTITY);
    }

    fn append_rotated_box(&mut self, center: Vec3, half: Vec3, yaw: f32) {
        self.append_oriented_box(center, half, Quat::from_rotation_y(yaw));
    }

    fn append_oriented_box(&mut self, center: Vec3, half: Vec3, rot: Quat) {
        let faces: [(Vec3, Vec3, Vec3); 6] = [
            (Vec3::X, Vec3::Y, Vec3::Z),
            (-Vec3::X, Vec3::Z, Vec3::Y),
            (Vec3::Y, Vec3::Z, Vec3::X),
            (-Vec3::Y, Vec3::X, Vec3::Z),
            (Vec3::Z, Vec3::X, Vec3::Y),
            (-Vec3::Z, Vec3::Y, Vec3::X),
        ];
        for (n, u, v) in faces {
            let base = self.vertices.len() as u32;
            let wn = (rot * n).normalize();
            for (su, sv) in [(-1.0, -1.0), (1.0, -1.0), (1.0, 1.0), (-1.0, 1.0)] {
                let local = (n + u * su + v * sv) * half;
                let p = center + rot * local;
                self.vertices.push(Vertex { pos: p.into(), normal: wn.into() });
            }
            self.indices
                .extend_from_slice(&[base, base + 1, base + 2, base, base + 2, base + 3]);
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn append_offset_loft(
        &mut self,
        fz: f32,
        bz: f32,
        fx: f32,
        bx: f32,
        fw: f32,
        bw: f32,
        f_bot: f32,
        b_bot: f32,
        fh: f32,
        bh: f32,
    ) {
        let f = [
            Vec3::new(fx - fw * 0.5, f_bot, fz),
            Vec3::new(fx + fw * 0.5, f_bot, fz),
            Vec3::new(fx + fw * 0.5, f_bot + fh, fz),
            Vec3::new(fx - fw * 0.5, f_bot + fh, fz),
        ];
        let b = [
            Vec3::new(bx - bw * 0.5, b_bot, bz),
            Vec3::new(bx + bw * 0.5, b_bot, bz),
            Vec3::new(bx + bw * 0.5, b_bot + bh, bz),
            Vec3::new(bx - bw * 0.5, b_bot + bh, bz),
        ];
        let quads = [
            [f[0], f[1], f[2], f[3]],
            [b[1], b[0], b[3], b[2]],
            [f[3], f[2], b[2], b[3]],
            [f[1], f[0], b[0], b[1]],
            [f[1], b[1], b[2], f[2]],
            [f[0], f[3], b[3], b[0]],
        ];
        for [a, bq, c, d] in quads {
            let n = (bq - a).cross(c - a).normalize_or_zero();
            if n.length_squared() < 0.5 {
                continue;
            }
            let base = self.vertices.len() as u32;
            for p in [a, bq, c, d] {
                self.vertices.push(Vertex { pos: p.into(), normal: n.into() });
            }
            self.indices
                .extend_from_slice(&[base, base + 1, base + 2, base, base + 2, base + 3]);
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn append_loft(
        &mut self,
        fz: f32,
        bz: f32,
        fw: f32,
        bw: f32,
        f_bot: f32,
        b_bot: f32,
        fh: f32,
        bh: f32,
    ) {
        self.append_offset_loft(fz, bz, 0.0, 0.0, fw, bw, f_bot, b_bot, fh, bh);
    }

    /// Swept smooth circular tube along a 3D polyline using parallel-transport frames.
    fn append_tube(&mut self, pts: &[Vec3], radius: f32, sides: u32) {
        if pts.len() < 2 || sides < 3 || radius <= 0.0 {
            return;
        }
        let n = pts.len();
        let tau = std::f32::consts::TAU;
        let base_start = self.vertices.len() as u32;

        let mut prev_u = Vec3::ZERO;
        for i in 0..n {
            let tang = if i == 0 {
                (pts[1] - pts[0]).normalize_or_zero()
            } else if i + 1 == n {
                (pts[n - 1] - pts[n - 2]).normalize_or_zero()
            } else {
                let d0 = (pts[i] - pts[i - 1]).normalize_or_zero();
                let d1 = (pts[i + 1] - pts[i]).normalize_or_zero();
                (d0 + d1).normalize_or_zero()
            };
            let t = if tang.length_squared() > 0.5 { tang } else { Vec3::Z };
            let u = if i == 0 {
                let ref_v = if t.y.abs() < 0.9 { Vec3::Y } else { Vec3::X };
                ref_v.cross(t).normalize()
            } else {
                let proj = (prev_u - t * prev_u.dot(t)).normalize_or_zero();
                if proj.length_squared() > 0.5 {
                    proj
                } else {
                    let ref_v = if t.y.abs() < 0.9 { Vec3::Y } else { Vec3::X };
                    ref_v.cross(t).normalize()
                }
            };
            let v = t.cross(u).normalize();
            prev_u = u;

            for k in 0..sides {
                let a = (k as f32 / sides as f32) * tau;
                let (s, c) = a.sin_cos();
                let normal = (u * c + v * s).normalize();
                let pos = pts[i] + normal * radius;
                self.vertices.push(Vertex { pos: pos.into(), normal: normal.into() });
            }
        }

        for i in 0..(n as u32 - 1) {
            let r0 = base_start + i * sides;
            let r1 = base_start + (i + 1) * sides;
            for k in 0..sides {
                let kn = (k + 1) % sides;
                self.indices.extend_from_slice(&[
                    r0 + k,
                    r0 + kn,
                    r1 + kn,
                    r0 + k,
                    r1 + kn,
                    r1 + k,
                ]);
            }
        }
    }

    /// Extruded cambered NACA-profile inverted airfoil wing section with optional sweep.
    #[allow(clippy::too_many_arguments)]
    fn append_airfoil_wing(
        &mut self,
        span_half: f32,
        y_center: f32,
        z_center: f32,
        chord: f32,
        thickness: f32,
        camber: f32,
        pitch_rad: f32,
        sweep: f32,
    ) {
        let us = [0.12_f32, 0.32, 0.58, 0.82, 1.0];
        let mut contour = Vec::with_capacity(11);
        // Leading edge
        contour.push((0.5 * chord, 0.0_f32));
        // Upper surface (leading -> trailing)
        for &u in &us {
            let t_raw = 5.0
                * thickness
                * (0.2969 * u.sqrt() - 0.126 * u - 0.3516 * u * u + 0.2843 * u * u * u
                    - 0.1015 * u * u * u * u)
                    .max(0.0);
            let ht = (t_raw * 0.5).max(0.07 * thickness);
            let yc = -4.0 * camber * u * (1.0 - u);
            let zc = (0.5 - u) * chord;
            contour.push((zc, yc + ht));
        }
        // Lower surface (trailing -> leading)
        for &u in us.iter().rev() {
            let t_raw = 5.0
                * thickness
                * (0.2969 * u.sqrt() - 0.126 * u - 0.3516 * u * u + 0.2843 * u * u * u
                    - 0.1015 * u * u * u * u)
                    .max(0.0);
            let ht = (t_raw * 0.5).max(0.07 * thickness);
            let yc = -4.0 * camber * u * (1.0 - u);
            let zc = (0.5 - u) * chord;
            contour.push((zc, yc - ht));
        }

        let (sp, cp) = pitch_rad.sin_cos();
        let rotated: Vec<(f32, f32)> = contour
            .iter()
            .map(|&(z, y)| (z * cp - y * sp, z * sp + y * cp))
            .collect();

        // Span stations: left tip -> center -> right tip (symmetric sweep)
        let stations = [
            (-span_half, -sweep),
            (0.0_f32, 0.0_f32),
            (span_half, -sweep),
        ];
        let m = rotated.len();
        for seg in 0..2 {
            let (x0, dz0) = stations[seg];
            let (x1, dz1) = stations[seg + 1];
            for k in 0..m {
                let kn = (k + 1) % m;
                let (z_a, y_a) = rotated[k];
                let (z_b, y_b) = rotated[kn];
                let p0 = Vec3::new(x0, y_center + y_a, z_center + z_a + dz0);
                let p1 = Vec3::new(x1, y_center + y_a, z_center + z_a + dz1);
                let p2 = Vec3::new(x1, y_center + y_b, z_center + z_b + dz1);
                let p3 = Vec3::new(x0, y_center + y_b, z_center + z_b + dz0);
                let n = (p1 - p0).cross(p2 - p0).normalize_or_zero();
                if n.length_squared() < 0.5 {
                    continue;
                }
                let base = self.vertices.len() as u32;
                for p in [p0, p1, p2, p3] {
                    self.vertices.push(Vertex { pos: p.into(), normal: n.into() });
                }
                self.indices
                    .extend_from_slice(&[base, base + 1, base + 2, base, base + 2, base + 3]);
            }
        }

        // End-caps at left & right tips
        for (x_tip, dz_tip, nx) in [(-span_half, -sweep, -1.0_f32), (span_half, -sweep, 1.0_f32)] {
            let center_idx = self.vertices.len() as u32;
            let n = [nx, 0.0, 0.0];
            self.vertices.push(Vertex {
                pos: [x_tip, y_center, z_center + dz_tip],
                normal: n,
            });
            for &(z, y) in &rotated {
                self.vertices.push(Vertex {
                    pos: [x_tip, y_center + y, z_center + z + dz_tip],
                    normal: n,
                });
            }
            for k in 0..m as u32 {
                let v1 = center_idx + 1 + k;
                let v2 = center_idx + 1 + ((k + 1) % m as u32);
                if nx > 0.0 {
                    self.indices.extend_from_slice(&[center_idx, v1, v2]);
                } else {
                    self.indices.extend_from_slice(&[center_idx, v2, v1]);
                }
            }
        }
    }
}

/// Track ribbon: two vertices per centerline sample (left/right edge),
/// normals blended toward the sample's `up`. Closes the loop when the ends
/// meet. Lifted slightly along `up` to avoid z-fighting with the terrain.
pub fn build_ribbon(track: &Track) -> MeshData {
    const LIFT: f32 = 0.03;
    let n = track.centerline.len();
    let mut mesh = MeshData::default();
    if n < 2 {
        return mesh;
    }
    for s in &track.centerline {
        let pos = Vec3::from(s.pos);
        let up = Vec3::from(s.up).normalize_or_zero();
        let tangent = Vec3::from(s.tangent).normalize_or_zero();
        let side = tangent.cross(up).normalize_or_zero();
        let half = s.width * 0.5;
        let l = pos - side * half + up * LIFT;
        let r = pos + side * half + up * LIFT;
        mesh.vertices.push(Vertex { pos: l.into(), normal: up.into() });
        mesh.vertices.push(Vertex { pos: r.into(), normal: up.into() });
    }
    let mut quad = |a: u32, b: u32| {
        mesh.indices
            .extend_from_slice(&[2 * a, 2 * a + 1, 2 * b, 2 * b, 2 * a + 1, 2 * b + 1]);
    };
    for i in 0..(n as u32 - 1) {
        quad(i, i + 1);
    }
    let first = Vec3::from(track.centerline[0].pos);
    let last = Vec3::from(track.centerline[n - 1].pos);
    let avg_spacing = {
        let mut d = 0.0;
        for w in track.centerline.windows(2) {
            d += Vec3::from(w[0].pos).distance(Vec3::from(w[1].pos));
        }
        d / (n - 1) as f32
    };
    if last.distance(first) < avg_spacing * 1.5 {
        quad(n as u32 - 1, 0);
    }
    mesh
}

/// Crisp 22 cm white edge lines + start/finish strip floating just above the ribbon.
pub fn build_edge_lines(track: &Track) -> MeshData {
    const LIFT: f32 = 0.048;
    const LINE_W: f32 = 0.22;
    let n = track.centerline.len();
    let mut mesh = MeshData::default();
    if n < 2 {
        return mesh;
    }
    let is_loop = {
        let first = Vec3::from(track.centerline[0].pos);
        let last = Vec3::from(track.centerline[n - 1].pos);
        let spacing = first.distance(Vec3::from(track.centerline[1].pos)).max(0.1);
        last.distance(first) < spacing * 2.0
    };
    for sign in [-1.0_f32, 1.0_f32] {
        let vbase = mesh.vertices.len() as u32;
        for s in &track.centerline {
            let pos = Vec3::from(s.pos);
            let up = Vec3::from(s.up).normalize_or_zero();
            let tangent = Vec3::from(s.tangent).normalize_or_zero();
            let side = tangent.cross(up).normalize_or_zero();
            let half = s.width * 0.5;
            let inner = pos + side * (sign * (half - LINE_W)) + up * LIFT;
            let outer = pos + side * (sign * half) + up * LIFT;
            mesh.vertices.push(Vertex { pos: inner.into(), normal: up.into() });
            mesh.vertices.push(Vertex { pos: outer.into(), normal: up.into() });
        }
        let segs = if is_loop { n } else { n - 1 };
        for i in 0..segs {
            let j = (i + 1) % n;
            let a = vbase + (2 * i) as u32;
            let b = vbase + (2 * j) as u32;
            mesh.indices.extend_from_slice(&[a, a + 1, b, b, a + 1, b + 1]);
        }
    }
    // Start/finish bar at sample 0
    let s0 = &track.centerline[0];
    let p0 = Vec3::from(s0.pos);
    let u0 = Vec3::from(s0.up).normalize_or_zero();
    let t0 = Vec3::from(s0.tangent).normalize_or_zero();
    let sd0 = t0.cross(u0).normalize_or_zero();
    let hw = s0.width * 0.5 - 0.1;
    let base = mesh.vertices.len() as u32;
    for (sx, sz) in [(-hw, -0.7), (hw, -0.7), (hw, 0.7), (-hw, 0.7)] {
        let p = p0 + sd0 * sx + t0 * sz + u0 * (LIFT + 0.006);
        mesh.vertices.push(Vertex { pos: p.into(), normal: u0.into() });
    }
    mesh.indices.extend_from_slice(&[base, base + 1, base + 2, base, base + 2, base + 3]);
    mesh
}

/// Striped FIA apex kerbs along tight corners (|smoothed kappa| > 0.022),
/// sculpted with terrain-conforming outer chamfer, buried foundation skirt,
/// and tapered entry/exit ramps, split into (red_mesh, white_mesh).
pub fn build_kerbs(track: &Track) -> (MeshData, MeshData) {
    let n = track.centerline.len();
    let mut red = MeshData::default();
    let mut white = MeshData::default();
    if n < 8 {
        return (red, white);
    }
    let mut raw = vec![0.0_f32; n];
    for i in 0..n {
        let t1 = track.centerline[i].tangent;
        let t2 = track.centerline[(i + 1) % n].tangent;
        raw[i] = (t1[0] * t2[2] - t1[2] * t2[0]) / 2.5;
    }
    let mut kappa = vec![0.0_f32; n];
    for i in 0..n {
        let mut sum = 0.0;
        for k in -7_isize..=7 {
            let idx = (i as isize + k).rem_euclid(n as isize) as usize;
            sum += raw[idx];
        }
        kappa[i] = sum / 15.0;
    }
    const KERB_KAPPA: f32 = 0.022;
    let has_shoulders = track.terrain_vertices.len() >= n * 4;
    let active: Vec<bool> = kappa.iter().map(|k| k.abs() > KERB_KAPPA).collect();

    // Extract contiguous kerb runs (wrapping around station 0).
    let mut runs: Vec<(usize, usize, bool)> = Vec::new();
    let first_gap = active.iter().position(|&a| !a);
    match first_gap {
        None => runs.push((0, n, true)),
        Some(gap) => {
            let mut run_start: Option<usize> = None;
            for step in 0..=n {
                let idx = (gap + step) % n;
                let on = step < n && active[idx];
                if on && run_start.is_none() {
                    run_start = Some(step);
                } else if !on {
                    if let Some(st) = run_start.take() {
                        let len = step - st;
                        if len >= 2 {
                            runs.push(((gap + st) % n, len, false));
                        }
                    }
                }
            }
        }
    }

    let sample_shoulder = |idx: usize, sign: f32, d_out: f32| -> (Vec3, f32, f32) {
        let s = &track.centerline[idx];
        let pos = Vec3::from(s.pos);
        let up = Vec3::from(s.up).normalize_or_zero();
        let tan = Vec3::from(s.tangent).normalize_or_zero();
        let side = up.cross(tan).normalize_or_zero();
        let hw = s.width * 0.5;
        let road_edge = pos + side * (sign * hw) + up * 0.015;
        if has_shoulders {
            let e_lane = if sign > 0.0 { 2 } else { 1 };
            let o_lane = if sign > 0.0 { 3 } else { 0 };
            let ev = Vec3::from(track.terrain_vertices[idx * 4 + e_lane]);
            let ov = Vec3::from(track.terrain_vertices[idx * 4 + o_lane]);
            let dx = ov.x - ev.x;
            let dz = ov.z - ev.z;
            let span = dx.hypot(dz).max(0.5);
            let ux = dx / span;
            let uz = dz / span;
            let frac = if d_out > 0.0 { (d_out / span).min(1.0) } else { 0.0 };
            let terr_y = if d_out > 0.0 { ev.y + (ov.y - ev.y) * frac } else { road_edge.y };
            (Vec3::new(road_edge.x + ux * d_out, road_edge.y, road_edge.z + uz * d_out), road_edge.y, terr_y)
        } else {
            let p = road_edge + side * (sign * d_out);
            let terr_y = road_edge.y - d_out.max(0.0) * 0.15;
            (p, road_edge.y, terr_y)
        }
    };

    let sample_ring = |idx: usize, sign: f32, w_scale: f32, h_scale: f32| -> [Vec3; 4] {
        let ds = [-0.02_f32, 0.16 * w_scale, 1.04 * w_scale, 1.18 * w_scale];
        let mut ring = [Vec3::ZERO; 4];
        for (p, &d) in ds.iter().enumerate() {
            let (base_p, road_y, terr_y) = sample_shoulder(idx, sign, d);
            let y = match p {
                0 => road_y + 0.002,
                1 => (road_y + 0.042 * h_scale).max(terr_y + 0.025 * h_scale),
                2 => terr_y + 0.036 * h_scale + 0.004,
                _ => road_y.min(terr_y) - 0.14,
            };
            ring[p] = Vec3::new(base_p.x, y, base_p.z);
        }
        ring
    };

    let smooth01 = |t: f32| -> f32 {
        let c = t.clamp(0.0, 1.0);
        c * c * (3.0 - 2.0 * c)
    };

    for sign in [-1.0_f32, 1.0_f32] {
        for &(start, len, closed) in &runs {
            let pad = if closed { 0 } else { 1 };
            let total = len + pad * 2;
            let ramp_span = ((total - 1) as f32 * 0.45).min(2.2).max(1.0);
            let mut rings = Vec::with_capacity(total);
            for k in 0..total {
                let idx = (start + n - pad + k) % n;
                let ramp = if closed {
                    1.0
                } else {
                    let d_end = k.min(total - 1 - k) as f32;
                    smooth01(d_end / ramp_span)
                };
                let w_scale = 0.08 + 0.92 * ramp.powf(0.72);
                rings.push((idx, sample_ring(idx, sign, w_scale, ramp)));
            }
            let segs = if closed { total } else { total - 1 };
            for k in 0..segs {
                let (idx_a, ring_a) = rings[k];
                let (_, ring_b) = rings[(k + 1) % total];
                let target = if idx_a % 2 == 1 { &mut red } else { &mut white };
                for p in 0..3 {
                    let a0 = ring_a[p];
                    let a1 = ring_a[p + 1];
                    let b0 = ring_b[p];
                    let b1 = ring_b[p + 1];
                    let n_raw = if sign > 0.0 {
                        (b0 - a0).cross(a1 - a0)
                    } else {
                        (a1 - a0).cross(b0 - a0)
                    };
                    let normal = n_raw.normalize_or_zero();
                    let base = target.vertices.len() as u32;
                    for pt in [a0, a1, b0, b1] {
                        target.vertices.push(Vertex { pos: pt.into(), normal: normal.into() });
                    }
                    if sign > 0.0 {
                        target.indices.extend_from_slice(&[base, base + 2, base + 1, base + 2, base + 3, base + 1]);
                    } else {
                        target.indices.extend_from_slice(&[base, base + 1, base + 2, base + 2, base + 1, base + 3]);
                    }
                }
            }
        }
    }
    (red, white)
}

/// Returns the vertex index range `[start, end)` of TRK1 physics-only kerb
/// strips inside `terrain_vertices` so visual terrain and ground sampling
/// ignore them and never render grass slices through sculpted FIA kerbs.
fn phys_kerb_vert_range(track: &Track) -> (usize, usize) {
    let n = track.centerline.len();
    let vcount = track.terrain_vertices.len();
    if n < 8 || vcount < n * 4 {
        return (vcount, vcount);
    }
    let has_apron = vcount >= n * 12 + 4;
    let start = if has_apron { n * 12 } else { n * 4 };
    let end = if has_apron { vcount - 4 } else { vcount };
    (start, end)
}

/// Terrain: expand the indexed triangle soup to flat-shaded (face-normal)
/// triangles, skipping physics-only kerb strips embedded in TRK1.
pub fn build_terrain(track: &Track) -> MeshData {
    let mut mesh = MeshData::default();
    let (k_start, k_end) = phys_kerb_vert_range(track);
    for tri in &track.terrain_triangles {
        if tri.iter().any(|&idx| {
            let v = idx as usize;
            v >= k_start && v < k_end
        }) {
            continue;
        }
        let a = Vec3::from(track.terrain_vertices[tri[0] as usize]);
        let b = Vec3::from(track.terrain_vertices[tri[1] as usize]);
        let c = Vec3::from(track.terrain_vertices[tri[2] as usize]);
        let normal = (b - a).cross(c - a).normalize_or_zero();
        let base = mesh.vertices.len() as u32;
        for p in [a, b, c] {
            mesh.vertices.push(Vertex { pos: p.into(), normal: normal.into() });
        }
        mesh.indices.extend_from_slice(&[base, base + 1, base + 2]);
    }
    mesh
}

/// Sample highest terrain surface Y directly under world `(x, z)` for prop footing.
fn sample_terrain_y(track: &Track, x: f32, z: f32) -> Option<f32> {
    let (k_start, k_end) = phys_kerb_vert_range(track);
    let mut best = f32::NEG_INFINITY;
    for tri in &track.terrain_triangles {
        if tri.iter().any(|&idx| {
            let v = idx as usize;
            v >= k_start && v < k_end
        }) {
            continue;
        }
        let a = track.terrain_vertices[tri[0] as usize];
        let b = track.terrain_vertices[tri[1] as usize];
        let c = track.terrain_vertices[tri[2] as usize];
        let e1x = b[0] - a[0];
        let e1z = b[2] - a[2];
        let e2x = c[0] - a[0];
        let e2z = c[2] - a[2];
        let det = e1x * e2z - e1z * e2x;
        if det.abs() < 1e-9 {
            continue;
        }
        let dx = x - a[0];
        let dz = z - a[2];
        let u = (dx * e2z - dz * e2x) / det;
        if !(-1e-5..=1.0 + 1e-5).contains(&u) {
            continue;
        }
        let v = (e1x * dz - e1z * dx) / det;
        if v < -1e-5 || u + v > 1.0 + 1e-5 {
            continue;
        }
        let y = a[1] + u * (b[1] - a[1]) + v * (c[1] - a[1]);
        if y > best {
            best = y;
        }
    }
    if best.is_finite() { Some(best) } else { None }
}

/// Batch TRK1 v2 static collision props into 3 draw-call meshes:
/// `(tire_stacks [kind == 0], armco [kind == 1], walls [kind >= 2])`.
/// Extends tire-stack and concrete-wall footings below sloping terrain so props
/// never float while preserving exact top collision heights.
pub fn build_props(track: &Track) -> (MeshData, MeshData, MeshData) {
    let mut tires = MeshData::default();
    let mut armco = MeshData::default();
    let mut walls = MeshData::default();
    for p in &track.props {
        let mut pos = Vec3::from(p.pos);
        let mut half = Vec3::from(p.half);
        if !pos.is_finite() || !half.is_finite() || !p.yaw.is_finite() || half.min_element() <= 0.0 {
            continue;
        }
        if (p.kind == 0 || p.kind >= 2) && !track.terrain_triangles.is_empty() {
            let along_x = half.x >= half.z;
            let half_long = half.x.max(half.z);
            let (s, c) = p.yaw.sin_cos();
            let dir = if along_x { Vec3::new(c, 0.0, -s) } else { Vec3::new(s, 0.0, c) };
            let top_y = pos.y + half.y;
            let mut min_bot = pos.y - half.y;
            for frac in [-1.0_f32, 0.0, 1.0] {
                let pt = pos + dir * (half_long * frac);
                if let Some(gy) = sample_terrain_y(track, pt.x, pt.z) {
                    min_bot = min_bot.min(gy - 0.08);
                }
            }
            half.y = (top_y - min_bot) * 0.5;
            pos.y = (top_y + min_bot) * 0.5;
        }
        let target = match p.kind {
            0 => &mut tires,
            1 => &mut armco,
            _ => &mut walls,
        };
        target.append_rotated_box(pos, half, p.yaw);
    }
    // The solid things of the world builder: plain boxes as large as what the car hits, trees dark like tyre stacks
    for p in &track.solids {
        let (pos, half) = (Vec3::from(p.pos), Vec3::from(p.half));
        if !pos.is_finite() || !half.is_finite() || !p.yaw.is_finite() || half.min_element() <= 0.0 {
            continue;
        }
        let target = match p.kind {
            0 | 3 => &mut tires,
            1 => &mut armco,
            _ => &mut walls,
        };
        target.append_rotated_box(pos, half, p.yaw);
    }
    (tires, armco, walls)
}

/// Axis-aligned box centered at the origin, 24 verts / 36 indices.
#[cfg(test)]
pub fn build_box(half: [f32; 3]) -> MeshData {
    let mut mesh = MeshData::default();
    mesh.append_box(Vec3::ZERO, Vec3::from(half));
    mesh
}

/// Sculpted 2025 FIA F1 / Super Formula AR-01 painted bodywork:
/// wide-blade droop nose, multi-station tapered downwash sidepods, sculpted
/// engine cover, cambered multi-element front wing flaps & 1.16 m DRS rear wing.
pub fn build_car_body() -> MeshData {
    let mut m = MeshData::default();
    // Multi-station SF-24 wide-blade droop nosecone
    m.append_loft(2.38, 1.98, 0.18, 0.34, -0.055, -0.04, 0.065, 0.13);
    m.append_loft(1.98, 1.42, 0.34, 0.48, -0.04, -0.06, 0.13, 0.24);
    m.append_loft(1.42, 0.76, 0.48, 0.62, -0.06, -0.10, 0.24, 0.38);
    // Tapered engine cover & roll-hoop shroud flowing cleanly into rear tail cone
    m.append_loft(-0.42, -1.16, 0.60, 0.40, -0.10, -0.11, 0.64, 0.46);
    m.append_loft(-1.16, -1.96, 0.40, 0.20, -0.11, -0.09, 0.46, 0.20);
    // Smooth 4-station tapered undercut downwash sidepods + cockpit coaming + wing mirrors
    for s in [-1.0_f32, 1.0_f32] {
        // Sidepod leading shoulder -> mid-pod -> downwash ramp -> tight coke-bottle waist
        m.append_offset_loft(0.62, 0.04, s * 0.49, s * 0.48, 0.40, 0.42, 0.03, 0.01, 0.27, 0.25);
        m.append_offset_loft(0.04, -0.68, s * 0.48, s * 0.40, 0.42, 0.34, 0.01, -0.01, 0.25, 0.21);
        m.append_offset_loft(-0.68, -1.26, s * 0.40, s * 0.28, 0.34, 0.22, -0.01, -0.03, 0.21, 0.16);
        m.append_offset_loft(-1.26, -1.78, s * 0.28, s * 0.16, 0.22, 0.12, -0.03, -0.05, 0.16, 0.11);
        // Sculpted cockpit coaming flanks & aero wing mirrors
        m.append_offset_loft(0.74, -0.34, s * 0.31, s * 0.31, 0.11, 0.11, 0.10, 0.12, 0.24, 0.28);
        m.append_box(Vec3::new(s * 0.54, 0.44, 0.66), Vec3::new(0.10, 0.032, 0.055));
    }
    // Cambered swept front wing upper flaps & DRS rear wing flap + endplates
    m.append_airfoil_wing(0.92, -0.055, 2.02, 0.30, 0.036, 0.055, -0.10, 0.09);
    m.append_airfoil_wing(0.85, -0.005, 1.84, 0.22, 0.030, 0.065, -0.18, 0.08);
    m.append_airfoil_wing(0.76, 0.042, 1.71, 0.16, 0.024, 0.070, -0.25, 0.06);
    m.append_airfoil_wing(0.57, 0.79, -2.02, 0.28, 0.038, 0.075, -0.22, 0.0);
    for s in [-1.0_f32, 1.0_f32] {
        m.append_box(Vec3::new(s * 0.585, 0.58, -1.94), Vec3::new(0.016, 0.28, 0.24));
    }
    m
}

/// Exposed autoclave 2×2 twill carbon-fiber structure (Venturi floor, sidepod undercut
/// skirt, shark fin, curved tubular FIA Halo, cambered mainplane/beam wing, swan-necks & diffuser).
pub fn build_car_carbon() -> MeshData {
    let mut m = MeshData::default();
    // Venturi ground-effect floor & monocoque tub
    m.append_box(Vec3::new(0.0, -0.145, -0.14), Vec3::new(0.76, 0.024, 1.66));
    m.append_loft(0.76, -0.58, 0.62, 0.74, -0.12, -0.14, 0.34, 0.42);
    // Roll-hoop airbox intake + dorsal shark fin
    m.append_box(Vec3::new(0.0, 0.58, -0.46), Vec3::new(0.15, 0.14, 0.26));
    m.append_box(Vec3::new(0.0, 0.56, -1.18), Vec3::new(0.014, 0.19, 0.56));
    // Cambered carbon front wing mainplane, rear wing mainplane & bi-plane beam wing
    m.append_airfoil_wing(0.95, -0.105, 2.16, 0.32, 0.034, 0.045, -0.05, 0.10);
    m.append_airfoil_wing(0.57, 0.60, -1.87, 0.32, 0.040, 0.065, -0.12, 0.0);
    m.append_airfoil_wing(0.55, 0.33, -1.92, 0.22, 0.030, 0.055, -0.16, 0.0);
    // Tubular curved FIA Halo hoop (13-point arch sweeping around cockpit)
    let halo_hoop = [
        Vec3::new(-0.30, 0.54, -0.28),
        Vec3::new(-0.33, 0.66, -0.06),
        Vec3::new(-0.32, 0.72, 0.18),
        Vec3::new(-0.26, 0.74, 0.42),
        Vec3::new(-0.14, 0.74, 0.62),
        Vec3::new(0.0, 0.73, 0.72),
        Vec3::new(0.14, 0.74, 0.62),
        Vec3::new(0.26, 0.74, 0.42),
        Vec3::new(0.32, 0.72, 0.18),
        Vec3::new(0.33, 0.66, -0.06),
        Vec3::new(0.30, 0.54, -0.28),
    ];
    m.append_tube(&halo_hoop, 0.026, 10);
    // Swept central FIA Halo forward pillar
    let halo_pillar = [
        Vec3::new(0.0, 0.34, 0.96),
        Vec3::new(0.0, 0.48, 0.88),
        Vec3::new(0.0, 0.62, 0.80),
        Vec3::new(0.0, 0.73, 0.72),
    ];
    m.append_tube(&halo_pillar, 0.022, 10);
    // Rear diffuser ramp
    m.append_box(Vec3::new(0.0, -0.08, -1.96), Vec3::new(0.52, 0.05, 0.24));
    for s in [-1.0_f32, 1.0_f32] {
        // Sidepod lower carbon undercut floor skirt
        m.append_offset_loft(0.56, -0.95, s * 0.46, s * 0.38, 0.44, 0.34, -0.13, -0.13, 0.16, 0.13);
        // Twin curved swan-neck rear wing pylons
        let swan = [
            Vec3::new(s * 0.065, 0.18, -1.68),
            Vec3::new(s * 0.065, 0.42, -1.78),
            Vec3::new(s * 0.065, 0.63, -1.83),
            Vec3::new(s * 0.065, 0.66, -1.89),
        ];
        m.append_tube(&swan, 0.015, 8);
        // Diffuser vertical strakes
        m.append_box(Vec3::new(s * 0.24, -0.06, -1.98), Vec3::new(0.012, 0.09, 0.24));
        m.append_box(Vec3::new(s * 0.46, -0.06, -1.98), Vec3::new(0.012, 0.09, 0.24));
        // Double-wishbone tubular carbon suspension arms (front & rear)
        m.append_tube(&[Vec3::new(s * 0.24, 0.14, 1.40), Vec3::new(s * 0.74, 0.09, 1.32)], 0.014, 8);
        m.append_tube(&[Vec3::new(s * 0.24, 0.12, 1.18), Vec3::new(s * 0.74, 0.09, 1.32)], 0.014, 8);
        m.append_tube(&[Vec3::new(s * 0.24, -0.08, 1.40), Vec3::new(s * 0.74, -0.09, 1.32)], 0.014, 8);
        m.append_tube(&[Vec3::new(s * 0.24, -0.08, 1.18), Vec3::new(s * 0.74, -0.09, 1.32)], 0.014, 8);
        m.append_tube(&[Vec3::new(s * 0.20, 0.12, -1.18), Vec3::new(s * 0.74, 0.08, -1.32)], 0.014, 8);
        m.append_tube(&[Vec3::new(s * 0.20, 0.10, -1.42), Vec3::new(s * 0.74, 0.08, -1.32)], 0.014, 8);
        m.append_tube(&[Vec3::new(s * 0.20, -0.09, -1.18), Vec3::new(s * 0.74, -0.09, -1.32)], 0.014, 8);
        m.append_tube(&[Vec3::new(s * 0.20, -0.09, -1.42), Vec3::new(s * 0.74, -0.09, -1.32)], 0.014, 8);
    }
    m
}

/// Electric-cyan APEX livery aero pinstripes (nose spine trim, sidepod flow edge,
/// floor wing accent & front wing endplate flash).
pub fn build_car_accent() -> MeshData {
    let mut m = MeshData::default();
    m.append_box(Vec3::new(0.0, 0.02, 2.34), Vec3::new(0.095, 0.014, 0.05));
    m.append_box(Vec3::new(0.0, 0.74, -1.16), Vec3::new(0.016, 0.012, 0.52)); // shark fin crown pin
    for s in [-1.0_f32, 1.0_f32] {
        m.append_box(Vec3::new(s * 0.70, 0.02, -0.25), Vec3::new(0.016, 0.018, 0.78)); // sidepod edge
        m.append_box(Vec3::new(s * 0.76, -0.12, -0.18), Vec3::new(0.014, 0.012, 1.15)); // floor edge
        m.append_box(Vec3::new(s * 0.94, 0.04, 1.98), Vec3::new(0.022, 0.11, 0.24)); // FW endplate
    }
    m
}

/// Racing slick aligned on the X axle with beveled shoulders and curved sidewall bulge.
pub fn build_wheel_mesh(radius: f32, half_width: f32, segs: u32) -> MeshData {
    let mut m = MeshData::default();
    let tau = std::f32::consts::TAU;
    let profile: [(f32, f32); 10] = [
        (-half_width * 0.96, radius * 0.58),
        (-half_width * 1.02, radius * 0.78),
        (-half_width * 0.98, radius * 0.91),
        (-half_width * 0.84, radius * 0.982),
        (-half_width * 0.60, radius),
        (half_width * 0.60, radius),
        (half_width * 0.84, radius * 0.982),
        (half_width * 0.98, radius * 0.91),
        (half_width * 1.02, radius * 0.78),
        (half_width * 0.96, radius * 0.58),
    ];
    let p_len = profile.len();
    let mut p_normals = [(0.0_f32, 1.0_f32); 10];
    for p in 0..p_len {
        let prev = profile[p.saturating_sub(1)];
        let next = profile[(p + 1).min(p_len - 1)];
        let dx = next.0 - prev.0;
        let dr = next.1 - prev.1;
        let len = (dx * dx + dr * dr).sqrt().max(1e-6);
        p_normals[p] = (-dr / len, dx / len);
    }

    let base_rings = m.vertices.len() as u32;
    for p in 0..p_len {
        let (px, pr) = profile[p];
        let (nx, nr) = p_normals[p];
        for i in 0..segs {
            let a = (i as f32 / segs as f32) * tau;
            let (s, c) = a.sin_cos();
            let normal = Vec3::new(nx, s * nr, c * nr).normalize();
            m.vertices.push(Vertex {
                pos: [px, s * pr, c * pr],
                normal: normal.into(),
            });
        }
    }
    for p in 0..(p_len as u32 - 1) {
        let r0 = base_rings + p * segs;
        let r1 = base_rings + (p + 1) * segs;
        for i in 0..segs {
            let in_ = (i + 1) % segs;
            m.indices.extend_from_slice(&[
                r0 + i,
                r1 + i,
                r1 + in_,
                r0 + i,
                r1 + in_,
                r0 + in_,
            ]);
        }
    }

    // Inner sidewall discs behind the rim lip
    let inner_r = radius * 0.58;
    for side in [-1.0_f32, 1.0_f32] {
        let x = side * half_width * 0.96;
        let n = [side, 0.0, 0.0];
        let center = m.vertices.len() as u32;
        m.vertices.push(Vertex { pos: [x, 0.0, 0.0], normal: n });
        for i in 0..=segs {
            let a = (i as f32 / segs as f32) * tau;
            let (s, c) = a.sin_cos();
            m.vertices.push(Vertex { pos: [x, s * inner_r, c * inner_r], normal: n });
        }
        for i in 0..segs {
            let v1 = center + 1 + i;
            let v2 = center + 2 + i;
            if side > 0.0 {
                m.indices.extend_from_slice(&[center, v1, v2]);
            } else {
                m.indices.extend_from_slice(&[center, v2, v1]);
            }
        }
    }
    m
}

/// Concave multi-spoke forged racing wheel rim with outer lip, recessed dish,
/// center-lock hub boss, and 10 radial spokes on both faces.
pub fn build_wheel_rim_mesh(radius: f32, half_width: f32, segs: u32) -> MeshData {
    let mut m = MeshData::default();
    let tau = std::f32::consts::TAU;
    let barrel_w = half_width * 0.98;

    // Outer barrel cylinder
    let base_barrel = m.vertices.len() as u32;
    for i in 0..segs {
        let a = (i as f32 / segs as f32) * tau;
        let (s, c) = a.sin_cos();
        let n = [0.0, s, c];
        m.vertices.push(Vertex { pos: [-barrel_w, s * radius, c * radius], normal: n });
        m.vertices.push(Vertex { pos: [barrel_w, s * radius, c * radius], normal: n });
    }
    for i in 0..segs {
        let in_ = (i + 1) % segs;
        let a = base_barrel + 2 * i;
        let b = base_barrel + 2 * in_;
        m.indices.extend_from_slice(&[a, a + 1, b + 1, a, b + 1, b]);
    }

    let lip_inner = radius * 0.86;
    let hub_r = radius * 0.24;
    let nut_r = radius * 0.13;
    const SPOKES: u32 = 10;

    for side in [-1.0_f32, 1.0_f32] {
        let n = [side, 0.0, 0.0];
        let x_lip = side * barrel_w;
        let x_dish = side * half_width * 0.44;
        let x_hub = side * half_width * 0.68;
        let x_nut = side * half_width * 1.03;

        // Outer rim lip ring
        let ring_base = m.vertices.len() as u32;
        for i in 0..segs {
            let a = (i as f32 / segs as f32) * tau;
            let (s, c) = a.sin_cos();
            m.vertices.push(Vertex { pos: [x_lip, s * radius, c * radius], normal: n });
            m.vertices.push(Vertex { pos: [x_lip, s * lip_inner, c * lip_inner], normal: n });
        }
        for i in 0..segs {
            let in_ = (i + 1) % segs;
            let a = ring_base + 2 * i;
            let b = ring_base + 2 * in_;
            if side > 0.0 {
                m.indices.extend_from_slice(&[a, b, b + 1, a, b + 1, a + 1]);
            } else {
                m.indices.extend_from_slice(&[a, b + 1, b, a, a + 1, b + 1]);
            }
        }

        // Concave inner barrel bevel from lip to recessed dish
        let bevel_base = m.vertices.len() as u32;
        let bevel_n_dir = Vec3::new(side * 0.35, -0.94, 0.0).normalize();
        for i in 0..segs {
            let a = (i as f32 / segs as f32) * tau;
            let (s, c) = a.sin_cos();
            let bn = Vec3::new(bevel_n_dir.x, s * bevel_n_dir.y, c * bevel_n_dir.y).normalize();
            m.vertices.push(Vertex { pos: [x_lip, s * lip_inner, c * lip_inner], normal: bn.into() });
            m.vertices.push(Vertex { pos: [x_dish, s * (lip_inner * 0.90), c * (lip_inner * 0.90)], normal: bn.into() });
        }
        for i in 0..segs {
            let in_ = (i + 1) % segs;
            let a = bevel_base + 2 * i;
            let b = bevel_base + 2 * in_;
            m.indices.extend_from_slice(&[a, a + 1, b + 1, a, b + 1, b]);
        }

        // Recessed concave inner dish backing disc
        let dish_c = m.vertices.len() as u32;
        m.vertices.push(Vertex { pos: [x_dish, 0.0, 0.0], normal: n });
        for i in 0..=segs {
            let a = (i as f32 / segs as f32) * tau;
            let (s, c) = a.sin_cos();
            m.vertices.push(Vertex { pos: [x_dish, s * (lip_inner * 0.90), c * (lip_inner * 0.90)], normal: n });
        }
        for i in 0..segs {
            let v1 = dish_c + 1 + i;
            let v2 = dish_c + 2 + i;
            if side > 0.0 {
                m.indices.extend_from_slice(&[dish_c, v1, v2]);
            } else {
                m.indices.extend_from_slice(&[dish_c, v2, v1]);
            }
        }

        // Hub boss & protruding center-lock wheel nut
        let hub_c = m.vertices.len() as u32;
        m.vertices.push(Vertex { pos: [x_hub, 0.0, 0.0], normal: n });
        for i in 0..=segs {
            let a = (i as f32 / segs as f32) * tau;
            let (s, c) = a.sin_cos();
            m.vertices.push(Vertex { pos: [x_hub, s * hub_r, c * hub_r], normal: n });
        }
        for i in 0..segs {
            let v1 = hub_c + 1 + i;
            let v2 = hub_c + 2 + i;
            if side > 0.0 {
                m.indices.extend_from_slice(&[hub_c, v1, v2]);
            } else {
                m.indices.extend_from_slice(&[hub_c, v2, v1]);
            }
        }
        m.append_box(
            Vec3::new((x_hub + x_nut) * 0.5, 0.0, 0.0),
            Vec3::new((x_nut - x_hub).abs() * 0.5, nut_r * 0.72, nut_r * 0.72),
        );

        // 10 concave radial spokes sweeping from recessed hub to outer rim lip
        let spoke_len = (lip_inner - hub_r * 0.85).max(0.04);
        let dx_dish = x_lip - x_hub;
        let tilt = (dx_dish / spoke_len).atan();
        let mid_r = (lip_inner + hub_r * 0.85) * 0.5;
        let mid_x = (x_lip + x_hub) * 0.5;
        for k in 0..SPOKES {
            let angle = (k as f32 / SPOKES as f32) * tau;
            let (s, c) = angle.sin_cos();
            let center = Vec3::new(mid_x, s * mid_r, c * mid_r);
            let rot = Quat::from_rotation_x(-angle) * Quat::from_rotation_y(tilt);
            m.append_oriented_box(
                center,
                Vec3::new(0.011, 0.013, spoke_len * 0.52),
                rot,
            );
        }
    }
    m
}

// ---------------------------------------------------------------------------
// Multi-seat camera (Chase / Cockpit / Bumper) + speed-reactive FOV
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CameraSeat {
    Chase,
    Cockpit,
    Bumper,
}

impl CameraSeat {
    pub fn next(self) -> CameraSeat {
        match self {
            CameraSeat::Chase => CameraSeat::Cockpit,
            CameraSeat::Cockpit => CameraSeat::Bumper,
            CameraSeat::Bumper => CameraSeat::Chase,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            CameraSeat::Chase => "chase",
            CameraSeat::Cockpit => "cockpit",
            CameraSeat::Bumper => "bumper",
        }
    }
}

pub struct FollowCam {
    pos: Option<Vec3>,
    pub seat: CameraSeat,
    fov_rad: f32,
}

impl FollowCam {
    pub fn new() -> FollowCam {
        FollowCam { pos: None, seat: CameraSeat::Chase, fov_rad: FOV_Y_RADIANS }
    }

    pub fn reset(&mut self) {
        self.pos = None;
        self.fov_rad = FOV_Y_RADIANS;
    }

    pub fn cycle_seat(&mut self) {
        self.seat = self.seat.next();
        self.pos = None;
    }

    pub fn view_and_eye(
        &mut self,
        car_pos: Vec3,
        car_quat: Quat,
        speed_mps: f32,
        dt: f32,
    ) -> (Mat4, Vec3, f32) {
        let dt_c = dt.clamp(0.0, 0.1);
        let speed_frac = (speed_mps / 60.0).clamp(0.0, 1.0);
        let fov_target = match self.seat {
            CameraSeat::Cockpit => (68.0 + 4.0 * speed_frac).to_radians(),
            CameraSeat::Chase | CameraSeat::Bumper => (60.0 + 8.0 * speed_frac).to_radians(),
        };
        let fk = 1.0 - (-dt_c * 3.0).exp();
        self.fov_rad += (fov_target - self.fov_rad) * fk;

        match self.seat {
            CameraSeat::Chase => {
                let forward = car_quat * Vec3::Z;
                let flat = Vec3::new(forward.x, 0.0, forward.z).normalize_or(Vec3::Z);
                let desired = car_pos - flat * 8.6 + Vec3::Y * 3.15;
                let eye = match self.pos {
                    None => desired,
                    Some(p) => {
                        let k = 1.0 - (-dt_c * 5.0).exp();
                        p + (desired - p) * k
                    }
                };
                self.pos = Some(eye);
                (Mat4::look_at_rh(eye, car_pos + Vec3::Y * 1.05, Vec3::Y), eye, self.fov_rad)
            }
            CameraSeat::Cockpit => {
                let eye = car_pos + car_quat * Vec3::new(0.0, 0.94, 0.24);
                let ahead = car_pos + car_quat * Vec3::new(0.0, 0.96, 30.0);
                let up = (car_quat * Vec3::Y).normalize_or(Vec3::Y);
                self.pos = Some(eye);
                (Mat4::look_at_rh(eye, ahead, up), eye, self.fov_rad)
            }
            CameraSeat::Bumper => {
                let eye = car_pos + car_quat * Vec3::new(0.0, 0.36, 2.30);
                let ahead = car_pos + car_quat * Vec3::new(0.0, 0.45, 32.0);
                let up = (car_quat * Vec3::Y).normalize_or(Vec3::Y);
                self.pos = Some(eye);
                (Mat4::look_at_rh(eye, ahead, up), eye, self.fov_rad)
            }
        }
    }
}

// ---------------------------------------------------------------------------
// GPU state (4× MSAA + 2048×2048 directional shadow pass + zero-alloc staging)
// ---------------------------------------------------------------------------

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct GlobalsU {
    view_proj: [[f32; 4]; 4],
    inv_view_proj: [[f32; 4]; 4],
    light_view_proj: [[f32; 4]; 4],
    cam_pos: [f32; 4],
    light_dir: [f32; 4],
    light_color: [f32; 4],
    sky_top: [f32; 4],
    sky_horizon: [f32; 4],
    car_pos_wet: [f32; 4],
    car_fwd_head: [f32; 4],
    env_params: [f32; 4],
}

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct ObjectU {
    model: [[f32; 4]; 4],
    color: [f32; 4],
    material: [f32; 4],
}

const OBJECT_STRIDE: u64 = 256;
const MAX_OBJECTS: usize = 32;

struct GpuMesh {
    vbuf: wgpu::Buffer,
    ibuf: wgpu::Buffer,
    index_count: u32,
}

struct DrawItem {
    mesh: usize,
    model: Mat4,
    color: [f32; 4],
    material: [f32; 4],
    cast_shadow: bool,
}

pub struct Gfx {
    surface: wgpu::Surface<'static>,
    device: wgpu::Device,
    queue: wgpu::Queue,
    config: wgpu::SurfaceConfiguration,
    msaa_view: wgpu::TextureView,
    depth_view: wgpu::TextureView,
    shadow_view: wgpu::TextureView,
    shadow_pipeline: wgpu::RenderPipeline,
    sky_pipeline: wgpu::RenderPipeline,
    pipeline: wgpu::RenderPipeline,
    globals_buf: wgpu::Buffer,
    shadow_globals_bg: wgpu::BindGroup,
    globals_bg: wgpu::BindGroup,
    object_buf: wgpu::Buffer,
    object_bg: wgpu::BindGroup,
    obj_staging: Vec<u8>,
    meshes: Vec<GpuMesh>,
    started: Instant,
}

fn compute_light_view_proj(car_pos: Vec3, sun_dir: Vec3) -> Mat4 {
    let to_sun = (-sun_dir).normalize_or(Vec3::Y);
    let up_ref = if to_sun.y.abs() > 0.98 { Vec3::Z } else { Vec3::Y };
    let light_right = up_ref.cross(to_sun).normalize();
    let light_up = to_sun.cross(light_right).normalize();

    let texel_world = (2.0 * SHADOW_HALF_EXTENT) / SHADOW_MAP_SIZE as f32;
    let snap_x = (car_pos.dot(light_right) / texel_world).floor() * texel_world;
    let snap_y = (car_pos.dot(light_up) / texel_world).floor() * texel_world;
    let center_z = car_pos.dot(to_sun);
    let snapped_center = light_right * snap_x + light_up * snap_y + to_sun * center_z;

    let light_eye = snapped_center + to_sun * 110.0;
    let light_view = Mat4::look_at_rh(light_eye, snapped_center, light_up);
    let light_proj = Mat4::orthographic_rh(
        -SHADOW_HALF_EXTENT,
        SHADOW_HALF_EXTENT,
        -SHADOW_HALF_EXTENT,
        SHADOW_HALF_EXTENT,
        1.0,
        240.0,
    );
    light_proj * light_view
}

impl Gfx {
    pub fn new(window: Arc<Window>, cpu_meshes: &[MeshData]) -> Result<Gfx> {
        pollster::block_on(Self::new_async(window, cpu_meshes))
    }

    async fn new_async(window: Arc<Window>, cpu_meshes: &[MeshData]) -> Result<Gfx> {
        let size = window.inner_size();
        let instance = wgpu::Instance::new(&wgpu::InstanceDescriptor::default());
        let surface = instance
            .create_surface(window.clone())
            .context("creating wgpu surface")?;
        let adapter = instance
            .request_adapter(&wgpu::RequestAdapterOptions {
                power_preference: wgpu::PowerPreference::HighPerformance,
                compatible_surface: Some(&surface),
                force_fallback_adapter: false,
            })
            .await
            .context("no compatible GPU adapter found")?;
        let (device, queue) = adapter
            .request_device(&wgpu::DeviceDescriptor {
                label: Some("sttr-device"),
                ..Default::default()
            })
            .await
            .context("requesting GPU device")?;

        let caps = surface.get_capabilities(&adapter);
        let srgb_format = caps
            .formats
            .iter()
            .copied()
            .find(|f| f.is_srgb())
            .or_else(|| caps.formats.first().copied())
            .ok_or_else(|| anyhow!("surface reports no supported formats"))?;

        let mut config = surface
            .get_default_config(&adapter, size.width.max(1), size.height.max(1))
            .ok_or_else(|| anyhow!("surface not supported by adapter"))?;
        config.format = srgb_format;
        config.present_mode = wgpu::PresentMode::AutoVsync;
        surface.configure(&device, &config);

        let msaa_view = create_msaa_color(&device, config.format, config.width, config.height);
        let depth_view = create_depth(&device, config.width, config.height);
        let (shadow_view, shadow_sampler) = create_shadow_resources(&device);

        let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("sttr-pbr-shader"),
            source: wgpu::ShaderSource::Wgsl(include_str!("shader.wgsl").into()),
        });

        let shadow_globals_layout =
            device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
                label: Some("shadow-globals-layout"),
                entries: &[wgpu::BindGroupLayoutEntry {
                    binding: 0,
                    visibility: wgpu::ShaderStages::VERTEX,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Uniform,
                        has_dynamic_offset: false,
                        min_binding_size: wgpu::BufferSize::new(
                            std::mem::size_of::<GlobalsU>() as u64
                        ),
                    },
                    count: None,
                }],
            });

        let globals_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("globals-layout"),
            entries: &[
                wgpu::BindGroupLayoutEntry {
                    binding: 0,
                    visibility: wgpu::ShaderStages::VERTEX_FRAGMENT,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Uniform,
                        has_dynamic_offset: false,
                        min_binding_size: wgpu::BufferSize::new(
                            std::mem::size_of::<GlobalsU>() as u64
                        ),
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 1,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Depth,
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 2,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Comparison),
                    count: None,
                },
            ],
        });

        let object_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("object-layout"),
            entries: &[wgpu::BindGroupLayoutEntry {
                binding: 0,
                visibility: wgpu::ShaderStages::VERTEX_FRAGMENT,
                ty: wgpu::BindingType::Buffer {
                    ty: wgpu::BufferBindingType::Uniform,
                    has_dynamic_offset: true,
                    min_binding_size: wgpu::BufferSize::new(std::mem::size_of::<ObjectU>() as u64),
                },
                count: None,
            }],
        });

        let globals_buf = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("globals"),
            size: std::mem::size_of::<GlobalsU>() as u64,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let object_buf = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("objects"),
            size: OBJECT_STRIDE * MAX_OBJECTS as u64,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });

        let shadow_globals_bg = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("shadow-globals-bg"),
            layout: &shadow_globals_layout,
            entries: &[wgpu::BindGroupEntry {
                binding: 0,
                resource: globals_buf.as_entire_binding(),
            }],
        });
        let globals_bg = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("globals-bg"),
            layout: &globals_layout,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: globals_buf.as_entire_binding(),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: wgpu::BindingResource::TextureView(&shadow_view),
                },
                wgpu::BindGroupEntry {
                    binding: 2,
                    resource: wgpu::BindingResource::Sampler(&shadow_sampler),
                },
            ],
        });
        let object_bg = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("object-bg"),
            layout: &object_layout,
            entries: &[wgpu::BindGroupEntry {
                binding: 0,
                resource: wgpu::BindingResource::Buffer(wgpu::BufferBinding {
                    buffer: &object_buf,
                    offset: 0,
                    size: wgpu::BufferSize::new(std::mem::size_of::<ObjectU>() as u64),
                }),
            }],
        });

        let shadow_pipeline_layout =
            device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
                label: Some("shadow-pipeline-layout"),
                bind_group_layouts: &[&shadow_globals_layout, &object_layout],
                push_constant_ranges: &[],
            });
        let shadow_pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("shadow-pipeline"),
            layout: Some(&shadow_pipeline_layout),
            vertex: wgpu::VertexState {
                module: &shader,
                entry_point: Some("vs_shadow"),
                compilation_options: Default::default(),
                buffers: &[wgpu::VertexBufferLayout {
                    array_stride: std::mem::size_of::<Vertex>() as u64,
                    step_mode: wgpu::VertexStepMode::Vertex,
                    attributes: &wgpu::vertex_attr_array![0 => Float32x3],
                }],
            },
            fragment: None,
            primitive: wgpu::PrimitiveState {
                topology: wgpu::PrimitiveTopology::TriangleList,
                cull_mode: None,
                ..Default::default()
            },
            depth_stencil: Some(wgpu::DepthStencilState {
                format: wgpu::TextureFormat::Depth32Float,
                depth_write_enabled: true,
                depth_compare: wgpu::CompareFunction::Less,
                stencil: Default::default(),
                bias: wgpu::DepthBiasState {
                    constant: 2,
                    slope_scale: 2.0,
                    clamp: 0.0,
                },
            }),
            multisample: wgpu::MultisampleState {
                count: 1,
                mask: !0,
                alpha_to_coverage_enabled: false,
            },
            multiview: None,
            cache: None,
        });

        let sky_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("sky-pipeline-layout"),
            bind_group_layouts: &[&globals_layout],
            push_constant_ranges: &[],
        });
        let sky_pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("sky-pipeline"),
            layout: Some(&sky_layout),
            vertex: wgpu::VertexState {
                module: &shader,
                entry_point: Some("vs_sky"),
                compilation_options: Default::default(),
                buffers: &[],
            },
            fragment: Some(wgpu::FragmentState {
                module: &shader,
                entry_point: Some("fs_sky"),
                compilation_options: Default::default(),
                targets: &[Some(wgpu::ColorTargetState {
                    format: config.format,
                    blend: Some(wgpu::BlendState::REPLACE),
                    write_mask: wgpu::ColorWrites::ALL,
                })],
            }),
            primitive: wgpu::PrimitiveState {
                topology: wgpu::PrimitiveTopology::TriangleList,
                cull_mode: None,
                ..Default::default()
            },
            depth_stencil: Some(wgpu::DepthStencilState {
                format: wgpu::TextureFormat::Depth32Float,
                depth_write_enabled: false,
                depth_compare: wgpu::CompareFunction::LessEqual,
                stencil: Default::default(),
                bias: Default::default(),
            }),
            multisample: wgpu::MultisampleState {
                count: MSAA_SAMPLES,
                mask: !0,
                alpha_to_coverage_enabled: false,
            },
            multiview: None,
            cache: None,
        });

        let pipeline_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("sttr-pipeline-layout"),
            bind_group_layouts: &[&globals_layout, &object_layout],
            push_constant_ranges: &[],
        });
        let pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("sttr-pbr-pipeline"),
            layout: Some(&pipeline_layout),
            vertex: wgpu::VertexState {
                module: &shader,
                entry_point: Some("vs_main"),
                compilation_options: Default::default(),
                buffers: &[wgpu::VertexBufferLayout {
                    array_stride: std::mem::size_of::<Vertex>() as u64,
                    step_mode: wgpu::VertexStepMode::Vertex,
                    attributes: &wgpu::vertex_attr_array![0 => Float32x3, 1 => Float32x3],
                }],
            },
            fragment: Some(wgpu::FragmentState {
                module: &shader,
                entry_point: Some("fs_main"),
                compilation_options: Default::default(),
                targets: &[Some(wgpu::ColorTargetState {
                    format: config.format,
                    blend: Some(wgpu::BlendState::REPLACE),
                    write_mask: wgpu::ColorWrites::ALL,
                })],
            }),
            primitive: wgpu::PrimitiveState {
                topology: wgpu::PrimitiveTopology::TriangleList,
                cull_mode: None,
                ..Default::default()
            },
            depth_stencil: Some(wgpu::DepthStencilState {
                format: wgpu::TextureFormat::Depth32Float,
                depth_write_enabled: true,
                depth_compare: wgpu::CompareFunction::Less,
                stencil: Default::default(),
                bias: Default::default(),
            }),
            multisample: wgpu::MultisampleState {
                count: MSAA_SAMPLES,
                mask: !0,
                alpha_to_coverage_enabled: false,
            },
            multiview: None,
            cache: None,
        });

        let meshes = cpu_meshes.iter().map(|m| upload_mesh(&device, m)).collect();

        Ok(Gfx {
            surface,
            device,
            queue,
            config,
            msaa_view,
            depth_view,
            shadow_view,
            shadow_pipeline,
            sky_pipeline,
            pipeline,
            globals_buf,
            shadow_globals_bg,
            globals_bg,
            object_buf,
            object_bg,
            obj_staging: vec![0u8; OBJECT_STRIDE as usize * MAX_OBJECTS],
            meshes,
            started: Instant::now(),
        })
    }

    pub fn resize(&mut self, width: u32, height: u32) {
        if width == 0 || height == 0 {
            return;
        }
        self.config.width = width;
        self.config.height = height;
        self.surface.configure(&self.device, &self.config);
        self.msaa_view = create_msaa_color(&self.device, self.config.format, width, height);
        self.depth_view = create_depth(&self.device, width, height);
    }

    pub fn aspect(&self) -> f32 {
        self.config.width as f32 / self.config.height.max(1) as f32
    }

    #[allow(clippy::too_many_arguments)]
    fn render(
        &mut self,
        view: Mat4,
        eye: Vec3,
        fov_rad: f32,
        car_pos: Vec3,
        car_fwd: Vec3,
        lighting: LightingPreset,
        items: &[DrawItem],
    ) -> Result<()> {
        assert!(items.len() <= MAX_OBJECTS);
        let proj = Mat4::perspective_rh(fov_rad, self.aspect(), Z_NEAR, Z_FAR);
        let vp = proj * view;
        let inv_vp = vp.inverse();
        let t = self.started.elapsed().as_secs_f32();

        let lp = lighting.params();
        let light_vp = compute_light_view_proj(car_pos, lp.sun_dir);
        let fwd_n = car_fwd.normalize_or(Vec3::Z);
        let globals = GlobalsU {
            view_proj: vp.to_cols_array_2d(),
            inv_view_proj: inv_vp.to_cols_array_2d(),
            light_view_proj: light_vp.to_cols_array_2d(),
            cam_pos: [eye.x, eye.y, eye.z, t],
            light_dir: [lp.sun_dir.x, lp.sun_dir.y, lp.sun_dir.z, lp.sun_intensity],
            light_color: [lp.light_color[0], lp.light_color[1], lp.light_color[2], lp.stars],
            sky_top: [lp.sky_top[0], lp.sky_top[1], lp.sky_top[2], lp.fog_near],
            sky_horizon: [lp.sky_horizon[0], lp.sky_horizon[1], lp.sky_horizon[2], lp.fog_far],
            car_pos_wet: [car_pos.x, car_pos.y, car_pos.z, lp.wetness],
            car_fwd_head: [fwd_n.x, fwd_n.y, fwd_n.z, lp.headlight],
            env_params: [lp.cloud_cover, lp.sun_disc, lp.hemi_int, lp.shadow_str],
        };
        self.queue
            .write_buffer(&self.globals_buf, 0, bytemuck::bytes_of(&globals));

        let used_bytes = OBJECT_STRIDE as usize * items.len();
        for (i, item) in items.iter().enumerate() {
            let u = ObjectU {
                model: item.model.to_cols_array_2d(),
                color: item.color,
                material: item.material,
            };
            let off = i * OBJECT_STRIDE as usize;
            self.obj_staging[off..off + std::mem::size_of::<ObjectU>()]
                .copy_from_slice(bytemuck::bytes_of(&u));
        }
        self.queue
            .write_buffer(&self.object_buf, 0, &self.obj_staging[..used_bytes]);

        let frame = match self.surface.get_current_texture() {
            Ok(f) => f,
            Err(wgpu::SurfaceError::Lost | wgpu::SurfaceError::Outdated) => {
                self.surface.configure(&self.device, &self.config);
                self.surface
                    .get_current_texture()
                    .context("surface unrecoverable after reconfigure")?
            }
            Err(e) => return Err(anyhow!("surface error: {e}")),
        };
        let view_tex = frame
            .texture
            .create_view(&wgpu::TextureViewDescriptor::default());

        let mut encoder = self
            .device
            .create_command_encoder(&wgpu::CommandEncoderDescriptor { label: Some("sttr-enc") });

        // 1. Directional 2048×2048 depth-only shadow pass
        {
            let mut spass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("shadow-pass"),
                color_attachments: &[],
                depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                    view: &self.shadow_view,
                    depth_ops: Some(wgpu::Operations {
                        load: wgpu::LoadOp::Clear(1.0),
                        store: wgpu::StoreOp::Store,
                    }),
                    stencil_ops: None,
                }),
                timestamp_writes: None,
                occlusion_query_set: None,
            });
            spass.set_pipeline(&self.shadow_pipeline);
            spass.set_bind_group(0, &self.shadow_globals_bg, &[]);
            for (i, item) in items.iter().enumerate() {
                if !item.cast_shadow {
                    continue;
                }
                let mesh = &self.meshes[item.mesh];
                if mesh.index_count == 0 {
                    continue;
                }
                spass.set_bind_group(1, &self.object_bg, &[(i as u32) * OBJECT_STRIDE as u32]);
                spass.set_vertex_buffer(0, mesh.vbuf.slice(..));
                spass.set_index_buffer(mesh.ibuf.slice(..), wgpu::IndexFormat::Uint32);
                spass.draw_indexed(0..mesh.index_count, 0, 0..1);
            }
        }

        // 2. Main 4× MSAA sky + Cook-Torrance PBR world pass resolved to swapchain
        {
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("main-pass"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &self.msaa_view,
                    resolve_target: Some(&view_tex),
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color {
                            r: 0.04,
                            g: 0.06,
                            b: 0.10,
                            a: 1.0,
                        }),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                    view: &self.depth_view,
                    depth_ops: Some(wgpu::Operations {
                        load: wgpu::LoadOp::Clear(1.0),
                        store: wgpu::StoreOp::Store,
                    }),
                    stencil_ops: None,
                }),
                timestamp_writes: None,
                occlusion_query_set: None,
            });

            // 2a. Physical sky dome pass
            pass.set_pipeline(&self.sky_pipeline);
            pass.set_bind_group(0, &self.globals_bg, &[]);
            pass.draw(0..3, 0..1);

            // 2b. Cook-Torrance PBR world pass
            pass.set_pipeline(&self.pipeline);
            pass.set_bind_group(0, &self.globals_bg, &[]);
            for (i, item) in items.iter().enumerate() {
                let mesh = &self.meshes[item.mesh];
                if mesh.index_count == 0 {
                    continue;
                }
                pass.set_bind_group(1, &self.object_bg, &[(i as u32) * OBJECT_STRIDE as u32]);
                pass.set_vertex_buffer(0, mesh.vbuf.slice(..));
                pass.set_index_buffer(mesh.ibuf.slice(..), wgpu::IndexFormat::Uint32);
                pass.draw_indexed(0..mesh.index_count, 0, 0..1);
            }
        }
        self.queue.submit([encoder.finish()]);
        frame.present();
        Ok(())
    }
}

fn create_msaa_color(
    device: &wgpu::Device,
    format: wgpu::TextureFormat,
    width: u32,
    height: u32,
) -> wgpu::TextureView {
    device
        .create_texture(&wgpu::TextureDescriptor {
            label: Some("msaa-color"),
            size: wgpu::Extent3d { width, height, depth_or_array_layers: 1 },
            mip_level_count: 1,
            sample_count: MSAA_SAMPLES,
            dimension: wgpu::TextureDimension::D2,
            format,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT,
            view_formats: &[],
        })
        .create_view(&wgpu::TextureViewDescriptor::default())
}

fn create_depth(device: &wgpu::Device, width: u32, height: u32) -> wgpu::TextureView {
    device
        .create_texture(&wgpu::TextureDescriptor {
            label: Some("depth"),
            size: wgpu::Extent3d { width, height, depth_or_array_layers: 1 },
            mip_level_count: 1,
            sample_count: MSAA_SAMPLES,
            dimension: wgpu::TextureDimension::D2,
            format: wgpu::TextureFormat::Depth32Float,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT,
            view_formats: &[],
        })
        .create_view(&wgpu::TextureViewDescriptor::default())
}

fn create_shadow_resources(device: &wgpu::Device) -> (wgpu::TextureView, wgpu::Sampler) {
    let view = device
        .create_texture(&wgpu::TextureDescriptor {
            label: Some("shadow-map"),
            size: wgpu::Extent3d {
                width: SHADOW_MAP_SIZE,
                height: SHADOW_MAP_SIZE,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: wgpu::TextureFormat::Depth32Float,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING,
            view_formats: &[],
        })
        .create_view(&wgpu::TextureViewDescriptor::default());
    let sampler = device.create_sampler(&wgpu::SamplerDescriptor {
        label: Some("shadow-sampler"),
        address_mode_u: wgpu::AddressMode::ClampToEdge,
        address_mode_v: wgpu::AddressMode::ClampToEdge,
        address_mode_w: wgpu::AddressMode::ClampToEdge,
        mag_filter: wgpu::FilterMode::Linear,
        min_filter: wgpu::FilterMode::Linear,
        mipmap_filter: wgpu::FilterMode::Nearest,
        compare: Some(wgpu::CompareFunction::LessEqual),
        ..Default::default()
    });
    (view, sampler)
}

fn upload_mesh(device: &wgpu::Device, mesh: &MeshData) -> GpuMesh {
    use wgpu::util::DeviceExt;
    let empty_v = [0u8; std::mem::size_of::<Vertex>()];
    let empty_i = [0u8; 4];
    let v_bytes = if mesh.vertices.is_empty() {
        &empty_v[..]
    } else {
        bytemuck::cast_slice(&mesh.vertices)
    };
    let i_bytes = if mesh.indices.is_empty() {
        &empty_i[..]
    } else {
        bytemuck::cast_slice(&mesh.indices)
    };
    let vbuf = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
        label: Some("vbuf"),
        contents: v_bytes,
        usage: wgpu::BufferUsages::VERTEX,
    });
    let ibuf = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
        label: Some("ibuf"),
        contents: i_bytes,
        usage: wgpu::BufferUsages::INDEX,
    });
    GpuMesh { vbuf, ibuf, index_count: mesh.indices.len() as u32 }
}

// ---------------------------------------------------------------------------
// Race application (winit event loop driver)
// ---------------------------------------------------------------------------

pub struct RaceContext {
    pub sim: Sim,
    pub track: Track,
    pub input: SelectedInput,
    pub name: String,
    pub submit_to: Option<String>,
    pub out_path: PathBuf,
    pub ffb: FfbConfig,
}

const MESH_RIBBON: usize = 0;
const MESH_TERRAIN: usize = 1;
const MESH_EDGES: usize = 2;
const MESH_KERB_RED: usize = 3;
const MESH_KERB_WHITE: usize = 4;
const MESH_PROP_TIRES: usize = 5;
const MESH_PROP_ARMCO: usize = 6;
const MESH_PROP_WALLS: usize = 7;
const MESH_CAR_BODY: usize = 8;
const MESH_CAR_CARBON: usize = 9;
const MESH_CAR_ACCENT: usize = 10;
const MESH_WHEEL_TIRE: usize = 11;
const MESH_WHEEL_RIM: usize = 12;

const SESSION_ATTACH_WINDOW_TICKS: usize = 800; // 2.0 s at 400 Hz (within MIN_WALL_RATIO = 0.94 & 5 s server tolerance)
const INITIAL_SESSION_FETCH_TIMEOUT: Duration = Duration::from_millis(1500);

fn spawn_session_fetch(
    submit_to: &Option<String>,
    slot: &Arc<Mutex<Option<SessionChallenge>>>,
) {
    if let Some(url) = submit_to.clone() {
        let slot = Arc::clone(slot);
        std::thread::spawn(move || {
            if let Ok(ch) = crate::submit::fetch_session_blocking(&url) {
                if let Ok(mut guard) = slot.lock() {
                    *guard = Some(ch);
                }
            }
        });
    }
}

/// Perform a bounded initial `/api/session` fetch so Lap 1 has a fresh token
/// before tick 0. If the server responds slower than `timeout`, the background
/// thread leaves the token in `pending` for adoption within the attach window.
fn fetch_initial_session(
    submit_to: &Option<String>,
    pending: &Arc<Mutex<Option<SessionChallenge>>>,
    timeout: Duration,
) -> Option<SessionChallenge> {
    let url = submit_to.clone()?;
    let (tx, rx) = std::sync::mpsc::channel::<()>();
    let pending_bg = Arc::clone(pending);
    std::thread::spawn(move || {
        if let Ok(ch) = crate::submit::fetch_session_blocking(&url) {
            if let Ok(mut guard) = pending_bg.lock() {
                *guard = Some(ch);
            }
        }
        let _ = tx.send(());
    });
    let _ = rx.recv_timeout(timeout);
    pending.lock().ok().and_then(|mut guard| guard.take())
}

struct LapSessionState {
    pending: Arc<Mutex<Option<SessionChallenge>>>,
    active: Option<SessionChallenge>,
    snapshotted: bool,
}

impl LapSessionState {
    fn new(
        initial: Option<SessionChallenge>,
        pending: Arc<Mutex<Option<SessionChallenge>>>,
    ) -> Self {
        let snapshotted = initial.is_some();
        Self { pending, active: initial, snapshotted }
    }

    fn pending(&self) -> &Arc<Mutex<Option<SessionChallenge>>> {
        &self.pending
    }

    /// Adopt a pending session token while inside `SESSION_ATTACH_WINDOW_TICKS`
    /// and lock out late arrivals once attached or past the window.
    fn try_attach(&mut self, log_len: usize) {
        if !self.snapshotted && self.active.is_none() && log_len <= SESSION_ATTACH_WINDOW_TICKS {
            if let Ok(mut guard) = self.pending.lock() {
                if let Some(ch) = guard.take() {
                    self.active = Some(ch);
                    self.snapshotted = true;
                }
            }
        }
        if self.active.is_some() || log_len > SESSION_ATTACH_WINDOW_TICKS {
            self.snapshotted = true;
        }
    }

    /// Prepare session state for `KeyR` lap restart. Retains an unconsumed
    /// active session on an unsubmitted lap; otherwise adopts any prefetched
    /// `pending` token and returns `true` only if a new fetch is needed.
    fn on_restart(&mut self, lap_completed: bool) -> bool {
        if !lap_completed && self.active.is_some() {
            self.snapshotted = true;
            return false;
        }
        self.active = None;
        self.snapshotted = false;
        if let Ok(mut guard) = self.pending.lock() {
            if let Some(ch) = guard.take() {
                self.active = Some(ch);
                self.snapshotted = true;
                return false;
            }
        }
        true
    }

    fn take_active(&mut self) -> Option<SessionChallenge> {
        self.snapshotted = true;
        self.active.take()
    }
}

struct RaceApp {
    ctx: RaceContext,
    game: GameLoop,
    cam: FollowCam,
    lighting: LightingPreset,
    window: Option<Arc<Window>>,
    gfx: Option<Gfx>,
    ffb: Option<Ffb>,
    fatal: Option<anyhow::Error>,
    paused: bool,
    last_render: Option<Instant>,
    last_physics_frame: Option<Instant>,
    last_title: Option<Instant>,
    lap_result: Option<u32>,
    behavior: RuntimeBehaviorCollector,
    prev_cp_mask: u32,
    prev_log_len: usize,
    session: LapSessionState,
    submit_handles: Vec<JoinHandle<()>>,
    draw_items: Vec<DrawItem>,
}

impl RaceApp {
    fn fail(&mut self, event_loop: &ActiveEventLoop, err: anyhow::Error) {
        eprintln!("fatal: {err:#}");
        self.fatal = Some(err);
        event_loop.exit();
    }

    fn restart_lap(&mut self) -> Result<()> {
        use crate::sim::SimBackend;
        let lap_completed = self.lap_result.is_some();
        self.ctx.sim.reset()?;
        let initial = self.ctx.sim.state()?;
        self.game.reset(initial);
        self.behavior.reset();
        self.prev_cp_mask = initial.checkpoint_mask;
        self.prev_log_len = 0;
        self.lap_result = None;
        self.last_physics_frame = None;
        self.cam.reset();
        self.ctx.input.keyboard.clear();
        if let Some(ffb) = &mut self.ffb {
            ffb.release();
        }
        if self.session.on_restart(lap_completed) {
            spawn_session_fetch(&self.ctx.submit_to, self.session.pending());
        }
        println!("lap reset (R)");
        Ok(())
    }

    fn on_key(&mut self, event_loop: &ActiveEventLoop, event: &KeyEvent) {
        let PhysicalKey::Code(code) = event.physical_key else { return };
        let pressed = event.state == ElementState::Pressed;
        if code == KeyCode::Escape && pressed {
            event_loop.exit();
            return;
        }
        if code == KeyCode::KeyC && pressed && !event.repeat {
            self.cam.cycle_seat();
            return;
        }
        if code == KeyCode::KeyL && pressed && !event.repeat {
            self.lighting = self.lighting.next();
            println!("lighting preset: {}", self.lighting.label());
            return;
        }
        if code == KeyCode::KeyR && pressed && !event.repeat {
            if let Err(e) = self.restart_lap() {
                self.fail(event_loop, e);
            }
            return;
        }
        let control = match code {
            KeyCode::KeyA | KeyCode::ArrowLeft => Some(Control::SteerLeft),
            KeyCode::KeyD | KeyCode::ArrowRight => Some(Control::SteerRight),
            KeyCode::KeyW | KeyCode::ArrowUp => Some(Control::Throttle),
            KeyCode::KeyS | KeyCode::ArrowDown => Some(Control::Brake),
            KeyCode::Space => Some(Control::Handbrake),
            KeyCode::ShiftLeft => Some(Control::FineLeft),
            KeyCode::ShiftRight => Some(Control::FineRight),
            KeyCode::KeyE => Some(Control::ShiftUp),
            KeyCode::KeyQ => Some(Control::ShiftDown),
            _ => None,
        };
        if let Some(c) = control {
            self.ctx.input.keyboard.set_control(c, pressed);
            if !event.repeat && self.lap_result.is_none() && !self.paused {
                self.behavior.record_key_event(c as u32, pressed, Instant::now());
            }
        }
    }

    fn frame(&mut self) -> Result<()> {
        if let Some(prev) = self.last_render {
            let elapsed = prev.elapsed();
            if elapsed < MIN_FRAME_TIME {
                std::thread::sleep(MIN_FRAME_TIME - elapsed);
            }
        }

        let now = Instant::now();
        let rdt = self
            .last_render
            .map(|l| now.duration_since(l).as_secs_f32())
            .unwrap_or(1.0 / 60.0);
        self.last_render = Some(now);

        let pose = if self.paused {
            if let Some(ffb) = &mut self.ffb {
                ffb.release();
            }
            interpolate(&self.game.prev, &self.game.curr, 0.0)
        } else {
            self.session.try_attach(self.game.log.len());

            let active = self.lap_result.is_none();
            let mut output = self.ffb.as_mut().filter(|f| f.connected() && active);
            let calibrated = self.ctx.input.rim_product().is_some();
            let fr = self.game.frame_with_rec(
                &mut self.ctx.sim,
                &self.ctx.input,
                |sim, state, rec, rim_travel| {
                    if let Some(ffb) = &mut output {
                        // No independent wheel input on unplug or keyboard takeover.
                        if calibrated && rim_travel.is_none() {
                            ffb.release();
                            return;
                        }
                        let w = &state.wheels;
                        let front_util =
                            0.5 * (sim.tire_utilization(0) + sim.tire_utilization(1));
                        let steer_norm = f32::from(rec.steer) / 32767.0;
                        let wheel_damage: [f32; 4] = std::array::from_fn(|i| sim.wheel_damage(i as u32));
                        let flat_spot: [f32; 4] = std::array::from_fn(|i| sim.tire_flat(i as u32));
                        let flags = sim.part_flags();
                        let wheel_load = std::array::from_fn(|i| {
                            if flags & (1 << (10 + i)) == 0 && (wheel_damage[i] > 0.01 || flat_spot[i] > 0.01) {
                                sim.tire_load(i as u32)
                            } else {
                                0.0
                            }
                        });
                        ffb.sample_telemetry(FfbTelemetry {
                            torque_nm: sim.ffb_torque(),
                            speed_mps: state.speed,
                            steer_norm,
                            raw_steer: rim_travel.unwrap_or(steer_norm),
                            yaw_rate: state.ang_vel[1],
                            brake_norm: f32::from(rec.brake) / 65535.0,
                            susp_comp: [
                                w[0].susp_compression,
                                w[1].susp_compression,
                                w[2].susp_compression,
                                w[3].susp_compression,
                            ],
                            slip_angle: [
                                w[0].slip_angle,
                                w[1].slip_angle,
                                w[2].slip_angle,
                                w[3].slip_angle,
                            ],
                            front_slip_ratio: [w[0].slip_ratio, w[1].slip_ratio],
                            front_util,
                            gear: sim.gear().unwrap_or(0),
                            wheel_damage,
                            flat_spot,
                            wheel_load,
                            wheel_spin: std::array::from_fn(|i| w[i].spin_angle),
                        });
                    }
                },
            )?;

            self.session.try_attach(self.game.log.len());

            let after_step = Instant::now();
            if self.lap_result.is_none() && fr.ticks_run > 0 {
                let phys_dt_ms = self
                    .last_physics_frame
                    .map(|l| after_step.saturating_duration_since(l).as_secs_f64() * 1000.0)
                    .unwrap_or(rdt as f64 * 1000.0);
                self.last_physics_frame = Some(after_step);

                self.behavior.begin_lap_if_needed(after_step);
                let new_len = self.game.log.len();
                if new_len > self.prev_log_len {
                    for rec in &self.game.log[self.prev_log_len..new_len] {
                        self.behavior.record_tick(rec.steer);
                    }
                    self.prev_log_len = new_len;
                }
                let cp = self.game.curr.checkpoint_mask;
                if cp & !self.prev_cp_mask != 0 {
                    self.behavior.record_sector(new_len as u32, after_step);
                    self.prev_cp_mask = cp;
                }
                self.behavior.record_frame(phys_dt_ms, fr.ticks_run);
            }

            if let Some(ffb) = &mut self.ffb {
                if !active || fr.lap_just_completed || rdt > 0.1 {
                    ffb.release();
                } else {
                    ffb.flush(after_step);
                }
            }
            if fr.lap_just_completed {
                self.on_lap_complete()?;
            }

            interpolate(&self.game.prev, &self.game.curr, fr.alpha)
        };

        let car_pos = Vec3::from(pose.pos);
        let car_quat =
            Quat::from_xyzw(pose.quat[0], pose.quat[1], pose.quat[2], pose.quat[3]).normalize();
        let car_fwd = car_quat * Vec3::Z;
        let (view, eye, fov_rad) = self.cam.view_and_eye(car_pos, car_quat, pose.speed, rdt);

        let car_model = Mat4::from_rotation_translation(car_quat, car_pos);
        self.draw_items.clear();
        self.draw_items.push(DrawItem {
            mesh: MESH_RIBBON,
            model: Mat4::IDENTITY,
            color: COLOR_RIBBON,
            material: MAT_RIBBON,
            cast_shadow: false,
        });
        self.draw_items.push(DrawItem {
            mesh: MESH_TERRAIN,
            model: Mat4::IDENTITY,
            color: COLOR_TERRAIN,
            material: MAT_TERRAIN,
            cast_shadow: false,
        });
        self.draw_items.push(DrawItem {
            mesh: MESH_EDGES,
            model: Mat4::IDENTITY,
            color: COLOR_EDGE,
            material: MAT_EDGE,
            cast_shadow: false,
        });
        self.draw_items.push(DrawItem {
            mesh: MESH_KERB_RED,
            model: Mat4::IDENTITY,
            color: COLOR_KERB_RED,
            material: MAT_KERB,
            cast_shadow: false,
        });
        self.draw_items.push(DrawItem {
            mesh: MESH_KERB_WHITE,
            model: Mat4::IDENTITY,
            color: COLOR_KERB_WHITE,
            material: MAT_KERB,
            cast_shadow: false,
        });
        self.draw_items.push(DrawItem {
            mesh: MESH_PROP_TIRES,
            model: Mat4::IDENTITY,
            color: COLOR_PROP_TIRE,
            material: MAT_PROP_TIRE,
            cast_shadow: true,
        });
        self.draw_items.push(DrawItem {
            mesh: MESH_PROP_ARMCO,
            model: Mat4::IDENTITY,
            color: COLOR_PROP_ARMCO,
            material: MAT_PROP_ARMCO,
            cast_shadow: true,
        });
        self.draw_items.push(DrawItem {
            mesh: MESH_PROP_WALLS,
            model: Mat4::IDENTITY,
            color: COLOR_PROP_WALL,
            material: MAT_PROP_WALL,
            cast_shadow: true,
        });
        self.draw_items.push(DrawItem {
            mesh: MESH_CAR_BODY,
            model: car_model,
            color: COLOR_CHASSIS,
            material: MAT_CHASSIS,
            cast_shadow: true,
        });
        self.draw_items.push(DrawItem {
            mesh: MESH_CAR_CARBON,
            model: car_model,
            color: COLOR_CARBON,
            material: MAT_CARBON,
            cast_shadow: true,
        });
        self.draw_items.push(DrawItem {
            mesh: MESH_CAR_ACCENT,
            model: car_model,
            color: COLOR_ACCENT,
            material: MAT_ACCENT,
            cast_shadow: true,
        });
        for w in &pose.wheels {
            let rot = car_quat
                * Quat::from_rotation_y(w.steer_angle)
                * Quat::from_rotation_x(w.spin_angle);
            let wm = Mat4::from_rotation_translation(rot, Vec3::from(w.pos));
            self.draw_items.push(DrawItem {
                mesh: MESH_WHEEL_TIRE,
                model: wm,
                color: COLOR_WHEEL,
                material: MAT_WHEEL,
                cast_shadow: true,
            });
            self.draw_items.push(DrawItem {
                mesh: MESH_WHEEL_RIM,
                model: wm,
                color: COLOR_RIM,
                material: MAT_RIM,
                cast_shadow: true,
            });
        }

        if let Some(gfx) = &mut self.gfx {
            gfx.render(view, eye, fov_rad, car_pos, car_fwd, self.lighting, &self.draw_items)?;
        }

        if self
            .last_title
            .map_or(true, |t| now.duration_since(t) > Duration::from_millis(200))
        {
            self.last_title = Some(now);
            if let Some(win) = &self.window {
                let kmh = pose.speed * 3.6;
                let seat = self.cam.seat.label();
                let light = self.lighting.label();
                let paused_tag = if self.paused { " [PAUSED]" } else { "" };
                let gear = match self.ctx.sim.gear() {
                    Some(0) => "R · ".to_string(),
                    Some(g) => format!("{g} · "),
                    None => String::new(),
                };
                let title = match self.lap_result {
                    Some(ticks) => format!(
                        "sttr-client [APEX]{paused_tag} — LAP {:.3}s — {gear}{:.0} km/h — cam:{seat} (C) · {light} (L) · (R) restart",
                        ticks as f64 * crate::game_loop::DT,
                        kmh
                    ),
                    None => format!(
                        "sttr-client [APEX]{paused_tag} — {gear}{:.0} km/h — lap {:.0}% — cam:{seat} (C) · {light} (L) · (R) restart",
                        kmh,
                        pose.lap_progress * 100.0
                    ),
                };
                win.set_title(&title);
            }
        }
        Ok(())
    }

    fn on_lap_complete(&mut self) -> Result<()> {
        use crate::sim::SimBackend;

        let final_state_hash = self.ctx.sim.state_hash()?;
        let claimed_lap_ticks = self.ctx.sim.lap_time_ticks()?;
        self.lap_result = Some(claimed_lap_ticks);

        let lap_secs = claimed_lap_ticks as f64 * crate::game_loop::DT;
        println!("LAP COMPLETE: {lap_secs:.3} s ({claimed_lap_ticks} ticks)");
        println!("final state hash: {final_state_hash:016x}");

        let log_len = self.game.log.len();
        let log = LapLog {
            track_hash: self.ctx.track.hash,
            ticks: self.game.log.clone(),
            setup3: None,
            setup: None, // the native grid currently runs stock and records LAPLOG v1
            final_state_hash,
            claimed_lap_ticks,
        };
        let bytes = log.serialize();
        std::fs::write(&self.ctx.out_path, &bytes)
            .with_context(|| format!("writing '{}'", self.ctx.out_path.display()))?;
        println!("wrote {} ({} bytes)", self.ctx.out_path.display(), bytes.len());

        let identity = Identity::load_or_generate()?;
        let sig = identity.sign_laplog(&bytes);
        let pubkey = identity.public_key_bytes();

        let sess = self.session.take_active();
        let behavior_payload = self.behavior.finalize(
            &bytes,
            log_len as u32,
            sess.as_ref().map(|s| s.sid.clone()),
            Instant::now(),
        );
        let behavior_json = serde_json::to_string(&behavior_payload)
            .context("serializing RuntimeBehaviorV1")?;
        let behavior_sig = identity.sign_behavior(behavior_json.as_bytes());
        let proof = SubmissionProof {
            session_token: sess.map(|s| s.token),
            behavior_json: Some(behavior_json),
            behavior_sig: Some(behavior_sig),
        };

        // Prefetch a fresh session token for the next lap (KeyR).
        spawn_session_fetch(&self.ctx.submit_to, self.session.pending());

        if claimed_lap_ticks as usize != log_len {
            eprintln!(
                "refusing to submit: claimed_lap_ticks ({claimed_lap_ticks}) != recorded tick count ({log_len}); press R to restart"
            );
        } else if let Some(url) = self.ctx.submit_to.clone() {
            let name = self.ctx.name.clone();
            self.submit_handles.retain(|h| !h.is_finished());
            let handle = std::thread::spawn(move || {
                println!("submitting to {url} …");
                match crate::submit::submit_blocking(&url, &pubkey, &sig, &name, &bytes, Some(&proof)) {
                    Ok(outcome) => println!("server verdict: {outcome}"),
                    Err(e) => eprintln!("submit failed: {e:#}"),
                }
            });
            self.submit_handles.push(handle);
        } else {
            println!("(no --submit-to given; lap saved locally only)");
        }
        Ok(())
    }
}

impl ApplicationHandler for RaceApp {
    fn resumed(&mut self, event_loop: &ActiveEventLoop) {
        if self.window.is_some() {
            return;
        }
        let attrs = Window::default_attributes()
            .with_title("sttr-client [APEX]")
            .with_inner_size(winit::dpi::LogicalSize::new(1600.0, 900.0));
        let window = match event_loop.create_window(attrs) {
            Ok(w) => Arc::new(w),
            Err(e) => return self.fail(event_loop, anyhow!("window creation failed: {e}")),
        };

        let (kerb_red, kerb_white) = build_kerbs(&self.ctx.track);
        let (prop_tires, prop_armco, prop_walls) = build_props(&self.ctx.track);
        let cpu_meshes = [
            build_ribbon(&self.ctx.track),
            build_terrain(&self.ctx.track),
            build_edge_lines(&self.ctx.track),
            kerb_red,
            kerb_white,
            prop_tires,
            prop_armco,
            prop_walls,
            build_car_body(),
            build_car_carbon(),
            build_car_accent(),
            build_wheel_mesh(0.33, 0.15, 28),
            build_wheel_rim_mesh(0.205, 0.156, 24),
        ];
        match Gfx::new(window.clone(), &cpu_meshes) {
            Ok(g) => self.gfx = Some(g),
            Err(e) => return self.fail(event_loop, e),
        }
        self.ffb = Some(Ffb::new(self.ctx.ffb.clone(), &window, self.ctx.input.rim_product()));
        window.request_redraw();
        self.window = Some(window);
    }

    fn window_event(&mut self, event_loop: &ActiveEventLoop, _id: WindowId, event: WindowEvent) {
        match event {
            WindowEvent::CloseRequested => event_loop.exit(),
            WindowEvent::Resized(size) => {
                if let Some(gfx) = &mut self.gfx {
                    gfx.resize(size.width, size.height);
                }
                if let Some(w) = &self.window {
                    w.request_redraw();
                }
            }
            WindowEvent::Focused(false) => {
                if !self.paused {
                    self.paused = true;
                    self.last_title = None;
                    self.ctx.input.set_paused(true);
                    self.ctx.input.keyboard.clear();
                    self.game.pause();
                    self.last_physics_frame = None;
                    let now = Instant::now();
                    self.behavior.on_focus_loss();
                    self.behavior.on_pause_start(now);
                    if let Some(ffb) = &mut self.ffb {
                        ffb.release();
                    }
                    if let Some(w) = &self.window {
                        w.request_redraw();
                    }
                }
            }
            WindowEvent::Focused(true) => {
                if self.paused {
                    self.paused = false;
                    self.last_title = None;
                    self.ctx.input.set_paused(false);
                    self.game.pause();
                    self.last_render = None;
                    self.last_physics_frame = None;
                    self.behavior.on_pause_end(Instant::now());
                    if let Some(w) = &self.window {
                        w.request_redraw();
                    }
                }
            }
            WindowEvent::KeyboardInput { event, .. } => self.on_key(event_loop, &event),
            WindowEvent::RedrawRequested => {
                if let Err(e) = self.frame() {
                    return self.fail(event_loop, e);
                }
                if !self.paused {
                    if let Some(w) = &self.window {
                        w.request_redraw();
                    }
                }
            }
            _ => {}
        }
    }
}

pub fn run_race(mut ctx: RaceContext) -> Result<()> {
    use crate::sim::SimBackend;
    let initial = ctx.sim.state()?;

    let event_loop = EventLoop::new().context("creating event loop")?;
    event_loop.set_control_flow(ControlFlow::Wait);

    let is_analog = ctx.input.is_analog();
    let pending_session: Arc<Mutex<Option<SessionChallenge>>> = Arc::new(Mutex::new(None));
    let initial_session = fetch_initial_session(
        &ctx.submit_to,
        &pending_session,
        INITIAL_SESSION_FETCH_TIMEOUT,
    );
    let session = LapSessionState::new(initial_session, pending_session);

    let mut app = RaceApp {
        ctx,
        game: GameLoop::new(initial),
        cam: FollowCam::new(),
        lighting: LightingPreset::Golden,
        window: None,
        gfx: None,
        ffb: None,
        fatal: None,
        paused: false,
        last_render: None,
        last_physics_frame: None,
        last_title: None,
        lap_result: None,
        behavior: RuntimeBehaviorCollector::new(is_analog),
        prev_cp_mask: initial.checkpoint_mask,
        prev_log_len: 0,
        session,
        submit_handles: Vec::new(),
        draw_items: Vec::with_capacity(MAX_OBJECTS),
    };
    event_loop.run_app(&mut app).context("event loop error")?;
    for handle in app.submit_handles.drain(..) {
        let _ = handle.join();
    }
    if let Some(e) = app.fatal.take() {
        return Err(e);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::track::{Track, TrackProp};

    fn track() -> Track {
        Track::parse(&crate::track::synthetic_track_bytes()).unwrap()
    }

    #[test]
    fn ribbon_has_two_verts_per_sample() {
        let t = track();
        let m = build_ribbon(&t);
        assert_eq!(m.vertices.len(), t.centerline.len() * 2);
        assert_eq!(m.indices.len(), 2 * 6);
        let l = Vec3::from(m.vertices[0].pos);
        let r = Vec3::from(m.vertices[1].pos);
        assert!((l.distance(r) - 8.0).abs() < 1e-4);
        assert!(m.indices.iter().all(|&i| (i as usize) < m.vertices.len()));
    }

    #[test]
    fn terrain_is_flat_shaded_triangles() {
        let t = track();
        let m = build_terrain(&t);
        assert_eq!(m.vertices.len(), t.terrain_triangles.len() * 3);
        assert_eq!(m.indices.len(), t.terrain_triangles.len() * 3);
        let n = Vec3::from(m.vertices[0].normal);
        assert!((n.abs() - Vec3::Y).length() < 1e-5, "normal = {n:?}");
    }

    #[test]
    fn box_mesh_shape() {
        let m = build_box([1.0, 2.0, 3.0]);
        assert_eq!(m.vertices.len(), 24);
        assert_eq!(m.indices.len(), 36);
        for v in &m.vertices {
            assert!(v.pos[0].abs() <= 1.0 + 1e-6);
            assert!(v.pos[1].abs() <= 2.0 + 1e-6);
            assert!(v.pos[2].abs() <= 3.0 + 1e-6);
            let n = Vec3::from(v.normal);
            assert!((n.length() - 1.0).abs() < 1e-6);
        }
    }

    #[test]
    fn sculpted_car_and_wheel_meshes_have_valid_indices_and_normals() {
        for mesh in [
            build_car_body(),
            build_car_carbon(),
            build_car_accent(),
            build_wheel_mesh(0.33, 0.15, 18),
            build_wheel_rim_mesh(0.205, 0.156, 20),
            build_edge_lines(&track()),
        ] {
            assert!(!mesh.vertices.is_empty());
            assert!(!mesh.indices.is_empty());
            assert!(mesh.indices.iter().all(|&i| (i as usize) < mesh.vertices.len()));
            for v in &mesh.vertices {
                let n = Vec3::from(v.normal);
                assert!((n.length() - 1.0).abs() < 1e-4, "unnormalized normal: {n:?}");
            }
        }
    }

    #[test]
    fn everything_solid_is_drawn_once() {
        let mut t = track();
        t.props = vec![TrackProp { kind: 1, pos: [15.0, 0.4, -4.0], yaw: -0.7, half: [0.18, 0.45, 3.0] }];
        let record = |kind: u16, pos: [f32; 3]| {
            let (mass, break_speed, deform_max) = (0.0, 0.0, 0.0);
            crate::sim::WorldCollider { id: 0, kind, material: 1, pos, yaw: 0.3, half: [0.5, 1.0, 0.5], mass, break_speed, deform_max }
                .to_bytes()
        };
        // The barrier of the file again, a tree, a bollard and another barrier
        let world = [record(1, [15.1, 0.4, -4.0]), record(3, [30.0, 4.0, 1.0]), record(6, [31.0, 0.3, 1.0]), record(1, [40.0, 0.4, 1.0])];
        t.add_solids(&world.concat());
        let (tires, armco, walls) = build_props(&t);
        assert_eq!([tires, armco, walls].map(|m| m.vertices.len()), [24, 2 * 24, 24]);
    }

    #[test]
    fn props_batch_by_kind_with_valid_rotated_normals() {
        let mut t = track();
        t.props = vec![
            TrackProp { kind: 0, pos: [5.0, 0.5, 2.0], yaw: 0.4, half: [0.6, 0.5, 1.8] },
            TrackProp { kind: 0, pos: [10.0, 0.5, 2.0], yaw: 1.1, half: [0.6, 0.5, 1.8] },
            TrackProp { kind: 1, pos: [15.0, 0.4, -4.0], yaw: -0.7, half: [0.18, 0.45, 3.0] },
            TrackProp { kind: 2, pos: [20.0, 1.0, 6.0], yaw: 0.0, half: [0.4, 1.0, 4.0] },
            TrackProp { kind: 7, pos: [25.0, 1.0, 6.0], yaw: 2.2, half: [0.4, 1.0, 4.0] },
        ];
        let (tires, armco, walls) = build_props(&t);
        assert_eq!(tires.vertices.len(), 2 * 24);
        assert_eq!(armco.vertices.len(), 24);
        assert_eq!(walls.vertices.len(), 2 * 24);
        for m in [&tires, &armco, &walls] {
            assert!(m.indices.iter().all(|&i| (i as usize) < m.vertices.len()));
            for v in &m.vertices {
                let n = Vec3::from(v.normal);
                assert!((n.length() - 1.0).abs() < 1e-5, "unnormalized prop normal: {n:?}");
            }
        }
    }

    #[test]
    fn lighting_presets_cycle_through_all_five_modes() {
        let mut p = LightingPreset::Golden;
        let expected = [
            LightingPreset::Midday,
            LightingPreset::Overcast,
            LightingPreset::Wet,
            LightingPreset::Night,
            LightingPreset::Golden,
        ];
        for e in expected {
            p = p.next();
            assert_eq!(p, e);
        }
    }

    #[test]
    fn camera_seats_cycle_and_widen_fov_with_speed() {
        let mut cam = FollowCam::new();
        assert_eq!(cam.seat, CameraSeat::Chase);
        let (_, _, fov_slow) = cam.view_and_eye(Vec3::ZERO, Quat::IDENTITY, 0.0, 0.5);
        let (_, _, fov_fast) = cam.view_and_eye(Vec3::ZERO, Quat::IDENTITY, 60.0, 0.5);
        assert!(fov_fast > fov_slow);
        cam.cycle_seat();
        assert_eq!(cam.seat, CameraSeat::Cockpit);
        cam.cycle_seat();
        assert_eq!(cam.seat, CameraSeat::Bumper);
        cam.cycle_seat();
        assert_eq!(cam.seat, CameraSeat::Chase);
    }

    #[test]
    fn wgsl_shader_compiles_cleanly_on_gpu() {
        let instance = wgpu::Instance::default();
        let Some(adapter) = pollster::block_on(instance.request_adapter(&wgpu::RequestAdapterOptions::default())).ok() else {
            return; // headless CI without GPU adapter
        };
        let Ok((device, _queue)) = pollster::block_on(adapter.request_device(&wgpu::DeviceDescriptor::default())) else {
            return;
        };
        device.push_error_scope(wgpu::ErrorFilter::Validation);
        let _module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("shader-validation-test"),
            source: wgpu::ShaderSource::Wgsl(include_str!("shader.wgsl").into()),
        });
        let err = pollster::block_on(device.pop_error_scope());
        assert!(err.is_none(), "WGSL validation error: {err:?}");
    }

    #[test]
    fn wheel_rim_spokes_dish_outward_from_hub_to_lip() {
        let radius = 0.205_f32;
        let half_width = 0.156_f32;
        let segs = 24_u32;
        let mesh = build_wheel_rim_mesh(radius, half_width, segs);

        let lip_inner = radius * 0.86;
        let hub_r = radius * 0.24;
        let mid_r = (lip_inner + hub_r * 0.85) * 0.5;

        let barrel_verts = (2 * segs) as usize;
        let per_side = (mesh.vertices.len() - barrel_verts) / 2;
        assert_eq!(barrel_verts + 2 * per_side, mesh.vertices.len());

        let spoke_verts_per_side = 10 * 24;
        let neg_spokes = &mesh.vertices[barrel_verts + per_side - spoke_verts_per_side..barrel_verts + per_side];
        let pos_spokes = &mesh.vertices[mesh.vertices.len() - spoke_verts_per_side..];

        for (label, side_spokes) in [("neg", neg_spokes), ("pos", pos_spokes)] {
            for (k, spoke) in side_spokes.chunks_exact(24).enumerate() {
                let mut inner_max_abs_x = 0.0_f32;
                let mut outer_min_abs_x = f32::INFINITY;
                let mut inner_count = 0usize;
                let mut outer_count = 0usize;
                for v in spoke {
                    let r = (v.pos[1] * v.pos[1] + v.pos[2] * v.pos[2]).sqrt();
                    let ax = v.pos[0].abs();
                    if r < mid_r {
                        inner_max_abs_x = inner_max_abs_x.max(ax);
                        inner_count += 1;
                    } else {
                        outer_min_abs_x = outer_min_abs_x.min(ax);
                        outer_count += 1;
                    }
                }
                assert_eq!(inner_count, 12, "{label} spoke {k} inner vertex count");
                assert_eq!(outer_count, 12, "{label} spoke {k} outer vertex count");
                assert!(
                    outer_min_abs_x > inner_max_abs_x,
                    "{label} spoke {k}: outer |x| ({outer_min_abs_x}) should exceed inner |x| ({inner_max_abs_x})"
                );
            }
        }
    }

    fn fake_session(id: &str) -> SessionChallenge {
        SessionChallenge {
            token: format!("tok-{id}"),
            sid: format!("sid-{id}"),
        }
    }

    #[test]
    fn session_token_arriving_within_attach_window_is_adopted() {
        let pending = Arc::new(Mutex::new(None));
        let mut sess = LapSessionState::new(None, Arc::clone(&pending));

        sess.try_attach(0);
        assert!(sess.active.is_none());
        assert!(!sess.snapshotted);

        // Token arrives ~30 ms into lap (tick 12 at 400 Hz)
        *pending.lock().unwrap() = Some(fake_session("lap1"));
        sess.try_attach(12);
        assert_eq!(sess.active.as_ref().map(|s| s.sid.as_str()), Some("sid-lap1"));
        assert!(sess.snapshotted);
        assert!(pending.lock().unwrap().is_none());

        // Subsequent arrivals must never overwrite the active session
        *pending.lock().unwrap() = Some(fake_session("late-overwrite"));
        sess.try_attach(24);
        assert_eq!(sess.active.as_ref().map(|s| s.sid.as_str()), Some("sid-lap1"));
    }

    #[test]
    fn session_token_arriving_after_attach_window_is_not_attached() {
        let pending = Arc::new(Mutex::new(None));
        let mut sess = LapSessionState::new(None, Arc::clone(&pending));

        sess.try_attach(SESSION_ATTACH_WINDOW_TICKS);
        assert!(!sess.snapshotted);

        // Token arriving after tick 800 (2.0 s) is rejected and left in pending
        *pending.lock().unwrap() = Some(fake_session("late"));
        sess.try_attach(SESSION_ATTACH_WINDOW_TICKS + 1);
        assert!(sess.snapshotted);
        assert!(sess.active.is_none());
        assert_eq!(
            pending.lock().unwrap().as_ref().map(|s| s.sid.as_str()),
            Some("sid-late")
        );

        sess.try_attach(850);
        assert!(sess.active.is_none());
    }

    #[test]
    fn restart_retains_unsubmitted_session_and_reuses_prefetched_after_completion() {
        let pending = Arc::new(Mutex::new(None));
        let mut sess = LapSessionState::new(Some(fake_session("lap1")), Arc::clone(&pending));

        // Restarting an unsubmitted lap retains active_session without refetching
        assert!(!sess.on_restart(false));
        assert_eq!(sess.active.as_ref().map(|s| s.sid.as_str()), Some("sid-lap1"));

        // Completing the lap consumes active_session and prefetches lap2 into pending
        let submitted = sess.take_active().expect("active session");
        assert_eq!(submitted.sid, "sid-lap1");
        *pending.lock().unwrap() = Some(fake_session("lap2"));

        // Restarting after completion reuses prefetched pending_session without refetching
        assert!(!sess.on_restart(true));
        assert_eq!(sess.active.as_ref().map(|s| s.sid.as_str()), Some("sid-lap2"));
        assert!(sess.snapshotted);
        assert!(pending.lock().unwrap().is_none());

        // Restarting after completion with empty pending requests a fresh fetch
        let _ = sess.take_active();
        assert!(sess.on_restart(true));
        assert!(sess.active.is_none());
        assert!(!sess.snapshotted);
    }
}
