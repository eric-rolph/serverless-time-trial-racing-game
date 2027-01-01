//! TRK1 track parser — CONTRACTS.md §8 (v1 to v3). Rendering use only: the kernel
//! parses the same blob itself inside sim.wasm; we never feed it parsed data.
//!
//! ```text
//! offset  size  field
//! 0       4     magic "STRK"
//! 4       2     version = 1 | 2 | 3
//! 6       2     checkpoint_count C
//! 8       8     seed (u64)
//! 16      4     centerline sample count S
//! 20      4     terrain vertex count V
//! 24      4     terrain triangle count T
//! 28      40·S  centerline: pos f32[3], up f32[3], tangent f32[3], width f32
//! 28+40S  4·C   checkpoint sample indices (u32, ascending)
//! …       12·V  terrain vertices f32[3]
//! …       12·T  triangle indices u32[3]
//! …       12    spawn pose: position index u32, yaw f32, reserved f32
//! (v2 and v3)
//! …       4     prop_count P (0..=4096)
//! …       36·P  prop records: kind u16, _pad u16, pos f32[3], yaw f32, half f32[3], _reserved u32
//! (v3 only)
//! …             chunks: magic u32, length u32, bytes — the kernel's business (surface, tyres)
//! ```

use crate::laplog::fnv1a64;

pub const MAGIC: [u8; 4] = *b"STRK";
pub const VERSION: u16 = 1;
pub const VERSION_V2: u16 = 2;
pub const VERSION_V3: u16 = 3;
pub const MAX_SAMPLES: u32 = 1_000_000;
pub const MAX_VERTICES: u32 = 4_000_000;
pub const MAX_TRIANGLES: u32 = 8_000_000;
pub const MAX_CHECKPOINTS: usize = 32;
pub const MAX_PROPS: u32 = 4096;
const PROP_RECORD_LEN: usize = 36;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CenterlineSample {
    pub pos: [f32; 3],
    pub up: [f32; 3],
    pub tangent: [f32; 3],
    pub width: f32,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TrackProp {
    pub kind: u16,
    pub pos: [f32; 3],
    pub yaw: f32,
    pub half: [f32; 3],
}

#[derive(Debug, Clone, PartialEq)]
pub struct Track {
    pub seed: u64,
    pub centerline: Vec<CenterlineSample>,
    /// Indices into `centerline`, ascending.
    pub checkpoints: Vec<u32>,
    pub terrain_vertices: Vec<[f32; 3]>,
    pub terrain_triangles: Vec<[u32; 3]>,
    /// Index into `centerline` of the spawn position.
    pub spawn_pos_index: u32,
    pub spawn_yaw: f32,
    /// Static collision props (TRK1 v2; empty for v1).
    pub props: Vec<TrackProp>,
    /// What else is solid beside the road (live.rs); empty until `add_solids`.
    pub solids: Vec<TrackProp>,
    /// FNV-1a-64 of the exact track.bin bytes (LAPLOG track_hash).
    pub hash: u64,
}

#[derive(Debug, PartialEq, Eq)]
pub enum TrackError {
    TooShort,
    BadMagic,
    BadVersion(u16),
    BadCounts,
    Truncated { need: usize, have: usize },
    CheckpointOutOfRange { index: u32, samples: u32 },
    TriangleOutOfRange { index: u32, vertices: u32 },
    SpawnOutOfRange { index: u32, samples: u32 },
}

impl std::fmt::Display for TrackError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            TrackError::TooShort => write!(f, "track blob too short for header"),
            TrackError::BadMagic => write!(f, "bad magic (expected \"STRK\")"),
            TrackError::BadVersion(v) => write!(f, "unsupported TRK version {v}"),
            TrackError::BadCounts => write!(f, "track section counts exceed limits"),
            TrackError::Truncated { need, have } => {
                write!(f, "track blob truncated: need {need} bytes, have {have}")
            }
            TrackError::CheckpointOutOfRange { index, samples } => {
                write!(f, "checkpoint index {index} out of range ({samples} samples)")
            }
            TrackError::TriangleOutOfRange { index, vertices } => {
                write!(f, "triangle vertex index {index} out of range ({vertices} vertices)")
            }
            TrackError::SpawnOutOfRange { index, samples } => {
                write!(f, "spawn index {index} out of range ({samples} samples)")
            }
        }
    }
}

impl std::error::Error for TrackError {}

/// Little-endian byte cursor.
struct Cursor<'a> {
    data: &'a [u8],
    off: usize,
}

impl<'a> Cursor<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8], TrackError> {
        if self.off + n > self.data.len() {
            return Err(TrackError::Truncated { need: self.off + n, have: self.data.len() });
        }
        let s = &self.data[self.off..self.off + n];
        self.off += n;
        Ok(s)
    }
    fn u16(&mut self) -> Result<u16, TrackError> {
        Ok(u16::from_le_bytes(self.take(2)?.try_into().unwrap()))
    }
    fn u32(&mut self) -> Result<u32, TrackError> {
        Ok(u32::from_le_bytes(self.take(4)?.try_into().unwrap()))
    }
    fn u64(&mut self) -> Result<u64, TrackError> {
        Ok(u64::from_le_bytes(self.take(8)?.try_into().unwrap()))
    }
    fn f32(&mut self) -> Result<f32, TrackError> {
        Ok(f32::from_le_bytes(self.take(4)?.try_into().unwrap()))
    }
    fn f32x3(&mut self) -> Result<[f32; 3], TrackError> {
        Ok([self.f32()?, self.f32()?, self.f32()?])
    }
}

impl Track {
    /// Take over the packed world objects, so that whatever stops the car is also drawn. Those that
    /// repeat a prop of the file are left out.
    pub fn add_solids(&mut self, packed: &[u8]) {
        let f = |r: &[u8], at: usize| f32::from_le_bytes(r[at..at + 4].try_into().unwrap());
        let f3 = |r: &[u8], at: usize| [f(r, at), f(r, at + 4), f(r, at + 8)];
        for r in packed.chunks_exact(48) {
            let solid = TrackProp {
                kind: u16::from_le_bytes([r[4], r[5]]),
                pos: f3(r, 8),
                yaw: f(r, 20),
                half: f3(r, 24),
            };
            let drawn = |p: &TrackProp| {
                p.kind == solid.kind && (0..3).all(|i| (p.pos[i] - solid.pos[i]).abs() < 0.3)
            };
            if !self.props.iter().any(drawn) {
                self.solids.push(solid);
            }
        }
    }

    pub fn parse(bytes: &[u8]) -> Result<Track, TrackError> {
        if bytes.len() < 28 {
            return Err(TrackError::TooShort);
        }
        let mut c = Cursor { data: bytes, off: 0 };
        if c.take(4)? != MAGIC {
            return Err(TrackError::BadMagic);
        }
        let version = c.u16()?;
        if !(VERSION..=VERSION_V3).contains(&version) {
            return Err(TrackError::BadVersion(version));
        }
        let checkpoint_count = c.u16()? as usize;
        let seed = c.u64()?;
        let sample_count = c.u32()?;
        let vertex_count = c.u32()?;
        let triangle_count = c.u32()?;

        if sample_count > MAX_SAMPLES
            || vertex_count > MAX_VERTICES
            || triangle_count > MAX_TRIANGLES
            || checkpoint_count > MAX_CHECKPOINTS
        {
            return Err(TrackError::BadCounts);
        }
        let s_bytes = (sample_count as usize).checked_mul(40).ok_or(TrackError::BadCounts)?;
        let c_bytes = checkpoint_count.checked_mul(4).ok_or(TrackError::BadCounts)?;
        let v_bytes = (vertex_count as usize).checked_mul(12).ok_or(TrackError::BadCounts)?;
        let t_bytes = (triangle_count as usize).checked_mul(12).ok_or(TrackError::BadCounts)?;
        let v1_need = 28usize
            .checked_add(s_bytes)
            .and_then(|n| n.checked_add(c_bytes))
            .and_then(|n| n.checked_add(v_bytes))
            .and_then(|n| n.checked_add(t_bytes))
            .and_then(|n| n.checked_add(12))
            .ok_or(TrackError::BadCounts)?;
        if v1_need > bytes.len() {
            return Err(TrackError::Truncated { need: v1_need, have: bytes.len() });
        }

        let mut centerline = Vec::with_capacity(sample_count as usize);
        for _ in 0..sample_count {
            centerline.push(CenterlineSample {
                pos: c.f32x3()?,
                up: c.f32x3()?,
                tangent: c.f32x3()?,
                width: c.f32()?,
            });
        }

        let mut checkpoints = Vec::with_capacity(checkpoint_count);
        for _ in 0..checkpoint_count {
            let idx = c.u32()?;
            if idx >= sample_count {
                return Err(TrackError::CheckpointOutOfRange { index: idx, samples: sample_count });
            }
            checkpoints.push(idx);
        }

        let mut terrain_vertices = Vec::with_capacity(vertex_count as usize);
        for _ in 0..vertex_count {
            terrain_vertices.push(c.f32x3()?);
        }

        let mut terrain_triangles = Vec::with_capacity(triangle_count as usize);
        for _ in 0..triangle_count {
            let tri = [c.u32()?, c.u32()?, c.u32()?];
            for &i in &tri {
                if i >= vertex_count {
                    return Err(TrackError::TriangleOutOfRange { index: i, vertices: vertex_count });
                }
            }
            terrain_triangles.push(tri);
        }

        let spawn_pos_index = c.u32()?;
        let spawn_yaw = c.f32()?;
        let _reserved = c.f32()?;
        if spawn_pos_index >= sample_count {
            return Err(TrackError::SpawnOutOfRange { index: spawn_pos_index, samples: sample_count });
        }

        let props = if version >= VERSION_V2 {
            let prop_count = c.u32()?;
            if prop_count > MAX_PROPS {
                return Err(TrackError::BadCounts);
            }
            let need = c
                .off
                .checked_add((prop_count as usize) * PROP_RECORD_LEN)
                .ok_or(TrackError::BadCounts)?;
            if need > bytes.len() {
                return Err(TrackError::Truncated { need, have: bytes.len() });
            }
            let mut props = Vec::with_capacity(prop_count as usize);
            for _ in 0..prop_count {
                let kind = c.u16()?;
                let _pad = c.u16()?;
                let pos = c.f32x3()?;
                let yaw = c.f32()?;
                let half = c.f32x3()?;
                let _reserved = c.u32()?;
                props.push(TrackProp { kind, pos, yaw, half });
            }
            props
        } else {
            Vec::new()
        };

        Ok(Track {
            seed,
            centerline,
            checkpoints,
            terrain_vertices,
            terrain_triangles,
            spawn_pos_index,
            spawn_yaw,
            props,
            solids: Vec::new(),
            hash: fnv1a64(bytes),
        })
    }
}

#[cfg(test)]
pub(crate) fn synthetic_track_bytes() -> Vec<u8> {
    // 3 centerline samples, 1 checkpoint, 3 terrain vertices, 1 triangle.
    let mut b = Vec::new();
    b.extend_from_slice(b"STRK");
    b.extend_from_slice(&1u16.to_le_bytes()); // version
    b.extend_from_slice(&1u16.to_le_bytes()); // checkpoint_count
    b.extend_from_slice(&0xDEADBEEFu64.to_le_bytes()); // seed
    b.extend_from_slice(&3u32.to_le_bytes()); // S
    b.extend_from_slice(&3u32.to_le_bytes()); // V
    b.extend_from_slice(&1u32.to_le_bytes()); // T
    for i in 0..3u32 {
        let x = i as f32 * 10.0;
        for v in [x, 0.0, 0.5 * x] {
            b.extend_from_slice(&v.to_le_bytes()); // pos
        }
        for v in [0.0f32, 1.0, 0.0] {
            b.extend_from_slice(&v.to_le_bytes()); // up
        }
        for v in [1.0f32, 0.0, 0.0] {
            b.extend_from_slice(&v.to_le_bytes()); // tangent
        }
        b.extend_from_slice(&8.0f32.to_le_bytes()); // width
    }
    b.extend_from_slice(&2u32.to_le_bytes()); // checkpoint at sample 2
    for v in [[0.0f32, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 0.0, 1.0]] {
        for c in v {
            b.extend_from_slice(&c.to_le_bytes());
        }
    }
    for i in [0u32, 1, 2] {
        b.extend_from_slice(&i.to_le_bytes());
    }
    b.extend_from_slice(&1u32.to_le_bytes()); // spawn index
    b.extend_from_slice(&0.25f32.to_le_bytes()); // yaw
    b.extend_from_slice(&0.0f32.to_le_bytes()); // reserved
    b
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_synthetic_track() {
        let bytes = synthetic_track_bytes();
        let t = Track::parse(&bytes).unwrap();
        assert_eq!(t.seed, 0xDEADBEEF);
        assert_eq!(t.centerline.len(), 3);
        assert_eq!(t.centerline[1].pos, [10.0, 0.0, 5.0]);
        assert_eq!(t.centerline[0].up, [0.0, 1.0, 0.0]);
        assert_eq!(t.centerline[2].tangent, [1.0, 0.0, 0.0]);
        assert_eq!(t.centerline[0].width, 8.0);
        assert_eq!(t.checkpoints, vec![2]);
        assert_eq!(t.terrain_vertices.len(), 3);
        assert_eq!(t.terrain_triangles, vec![[0, 1, 2]]);
        assert_eq!(t.spawn_pos_index, 1);
        assert!((t.spawn_yaw - 0.25).abs() < 1e-6);
        assert!(t.props.is_empty());
        assert_eq!(t.hash, fnv1a64(&bytes));
    }

    #[test]
    fn parses_synthetic_v2_props_and_preserves_full_hash() {
        let mut bytes = synthetic_track_bytes();
        bytes[4..6].copy_from_slice(&2u16.to_le_bytes()); // version = 2
        let expected = vec![
            TrackProp { kind: 0, pos: [12.0, 0.5, -6.0], yaw: 0.5, half: [0.8, 0.5, 2.0] },
            TrackProp { kind: 1, pos: [24.0, 0.4, 7.5], yaw: -1.25, half: [0.2, 0.45, 4.0] },
            TrackProp { kind: 2, pos: [-5.0, 1.0, 3.0], yaw: 0.0, half: [0.5, 1.0, 5.0] },
        ];
        bytes.extend_from_slice(&(expected.len() as u32).to_le_bytes());
        for p in &expected {
            bytes.extend_from_slice(&p.kind.to_le_bytes());
            bytes.extend_from_slice(&0u16.to_le_bytes()); // _pad
            for v in p.pos {
                bytes.extend_from_slice(&v.to_le_bytes());
            }
            bytes.extend_from_slice(&p.yaw.to_le_bytes());
            for v in p.half {
                bytes.extend_from_slice(&v.to_le_bytes());
            }
            bytes.extend_from_slice(&0u32.to_le_bytes()); // _reserved
        }

        let t = Track::parse(&bytes).unwrap();
        assert_eq!(t.props, expected);
        assert_eq!(t.hash, fnv1a64(&bytes));
    }

    #[test]
    fn rejects_truncated_v2_and_oversized_prop_count() {
        // v2 header with missing prop_count
        let mut missing_count = synthetic_track_bytes();
        missing_count[4..6].copy_from_slice(&2u16.to_le_bytes());
        assert!(matches!(
            Track::parse(&missing_count),
            Err(TrackError::Truncated { .. })
        ));

        // v2 claiming 2 props but only 1 record present
        let mut trunc_props = missing_count.clone();
        trunc_props.extend_from_slice(&2u32.to_le_bytes());
        trunc_props.extend_from_slice(&[0u8; 36]);
        assert!(matches!(
            Track::parse(&trunc_props),
            Err(TrackError::Truncated { .. })
        ));

        // v2 with prop_count > 4096
        let mut too_many = missing_count;
        too_many.extend_from_slice(&(MAX_PROPS + 1).to_le_bytes());
        assert_eq!(Track::parse(&too_many), Err(TrackError::BadCounts));
    }

    #[test]
    fn parses_real_repo_tracks_if_present() {
        let manifest = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        for rel in [
            "../assets/tracks/week-902651/track.bin",
            "../assets/tracks/club/track.bin",
            "../assets/tracks/gp/track.bin",
        ] {
            let path = manifest.join(rel);
            if !path.exists() {
                continue;
            }
            let bytes = std::fs::read(&path).expect("read track.bin");
            let t = Track::parse(&bytes).unwrap_or_else(|e| panic!("failed to parse {rel}: {e}"));
            assert!(!t.centerline.is_empty(), "{rel} has empty centerline");
            assert!(!t.terrain_triangles.is_empty(), "{rel} has empty terrain");
            assert_eq!(t.hash, fnv1a64(&bytes), "{rel} hash mismatch");
        }
    }

    #[test]
    fn reads_v3_and_leaves_its_chunks_to_the_kernel() {
        let mut bytes = synthetic_track_bytes();
        bytes[4..6].copy_from_slice(&3u16.to_le_bytes());
        bytes.extend_from_slice(&0u32.to_le_bytes()); // no props
        bytes.extend_from_slice(b"SRF1");
        bytes.extend_from_slice(&8u32.to_le_bytes());
        bytes.extend_from_slice(&[1, 0, 0, 0, 95, 0, 0, 0]);
        let t = Track::parse(&bytes).expect("v3 should parse");
        assert_eq!(t.centerline.len(), 3);
        assert_eq!(t.hash, fnv1a64(&bytes));
    }

    #[test]
    fn rejects_bad_magic_and_version() {
        let mut bytes = synthetic_track_bytes();
        bytes[0] = b'X';
        assert_eq!(Track::parse(&bytes), Err(TrackError::BadMagic));

        let mut bytes = synthetic_track_bytes();
        bytes[4] = 9;
        assert_eq!(Track::parse(&bytes), Err(TrackError::BadVersion(9)));
    }

    #[test]
    fn rejects_truncation_and_bad_indices() {
        let bytes = synthetic_track_bytes();
        assert!(matches!(
            Track::parse(&bytes[..bytes.len() - 4]),
            Err(TrackError::Truncated { .. })
        ));

        // checkpoint index out of range (offset 28 + 40*3 = 148)
        let mut bad = synthetic_track_bytes();
        bad[148..152].copy_from_slice(&99u32.to_le_bytes());
        assert_eq!(
            Track::parse(&bad),
            Err(TrackError::CheckpointOutOfRange { index: 99, samples: 3 })
        );
    }

    fn header_only_bytes(c: u16, s: u32, v: u32, t: u32) -> Vec<u8> {
        let mut b = Vec::with_capacity(28);
        b.extend_from_slice(b"STRK");
        b.extend_from_slice(&1u16.to_le_bytes());
        b.extend_from_slice(&c.to_le_bytes());
        b.extend_from_slice(&0u64.to_le_bytes());
        b.extend_from_slice(&s.to_le_bytes());
        b.extend_from_slice(&v.to_le_bytes());
        b.extend_from_slice(&t.to_le_bytes());
        assert_eq!(b.len(), 28);
        b
    }

    #[test]
    fn rejects_adversarial_v1_header_counts_without_oom() {
        assert_eq!(
            Track::parse(&header_only_bytes(0, u32::MAX, 0, 0)),
            Err(TrackError::BadCounts)
        );
        assert_eq!(
            Track::parse(&header_only_bytes(0, MAX_SAMPLES + 1, 0, 0)),
            Err(TrackError::BadCounts)
        );
        assert_eq!(
            Track::parse(&header_only_bytes(0, 3, MAX_VERTICES + 1, 0)),
            Err(TrackError::BadCounts)
        );
        assert_eq!(
            Track::parse(&header_only_bytes(0, 3, 3, MAX_TRIANGLES + 1)),
            Err(TrackError::BadCounts)
        );
        assert_eq!(
            Track::parse(&header_only_bytes((MAX_CHECKPOINTS + 1) as u16, 3, 3, 1)),
            Err(TrackError::BadCounts)
        );
    }

    #[test]
    fn rejects_valid_count_truncated_v1_header_before_alloc() {
        let hdr = header_only_bytes(4, 1000, 2000, 1000);
        let expected_need = 28 + 40 * 1000 + 4 * 4 + 12 * 2000 + 12 * 1000 + 12;
        assert_eq!(
            Track::parse(&hdr),
            Err(TrackError::Truncated { need: expected_need, have: 28 })
        );
    }
}
