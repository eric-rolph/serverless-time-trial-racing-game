//! LAPLOG v1, v2 and v3 serialization — CONTRACTS.md §3, little-endian throughout.
//!
//! ```text
//! offset      size  field
//! 0           4     magic "STLG"
//! 4           2     version = 1 (stock), 2 (explicit setup) or 3 (setup and live controls)
//! 6           2     tick_rate = 400
//! 8           8     track_hash (FNV-1a-64 of exact track.bin bytes)
//! 16          4     tick_count N (1 ≤ N ≤ 72000)
//! 20          8·N   tick records { i16 steer, u16 throttle, u16 brake, u16 flags }
//! 20+8N       S     v1: S=0. v2: S=4 { i8 wing, i8 bias, i8 gearing, 0 }, v3: S=12
//! 20+8N+S     8     final_state_hash
//! 28+8N+S     4     claimed_lap_ticks
//! ```

pub const MAGIC: [u8; 4] = *b"STLG";
const STOCK_VERSION: u16 = 1;
const SETUP_VERSION: u16 = 2;
const SETUP_LEN: usize = 4;
const CONTROLS_VERSION: u16 = 3;
pub const SETUP3_LEN: usize = 12;
pub const TICK_RATE: u16 = 400;
pub const MAX_TICKS: u32 = 72_000;
pub const HEADER_LEN: usize = 20;
pub const TRAILER_LEN: usize = 12;
pub const TICK_RECORD_LEN: usize = 8;

/// FNV-1a 64-bit hash. Used for track hashes (CONTRACTS.md §3/§8).
pub fn fnv1a64(bytes: &[u8]) -> u64 {
    const OFFSET_BASIS: u64 = 0xcbf2_9ce4_8422_2325;
    const PRIME: u64 = 0x0000_0100_0000_01b3;
    let mut h = OFFSET_BASIS;
    for &b in bytes {
        h ^= b as u64;
        h = h.wrapping_mul(PRIME);
    }
    h
}

/// One quantized 400 Hz input tick — CONTRACTS.md §2.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct TickRecord {
    pub steer: i16,
    pub throttle: u16,
    pub brake: u16,
    pub flags: u16,
}

impl TickRecord {
    pub fn to_bytes(self) -> [u8; TICK_RECORD_LEN] {
        let mut b = [0u8; TICK_RECORD_LEN];
        b[0..2].copy_from_slice(&self.steer.to_le_bytes());
        b[2..4].copy_from_slice(&self.throttle.to_le_bytes());
        b[4..6].copy_from_slice(&self.brake.to_le_bytes());
        b[6..8].copy_from_slice(&self.flags.to_le_bytes());
        b
    }

    pub fn from_bytes(b: &[u8]) -> TickRecord {
        TickRecord {
            steer: i16::from_le_bytes([b[0], b[1]]),
            throttle: u16::from_le_bytes([b[2], b[3]]),
            brake: u16::from_le_bytes([b[4], b[5]]),
            flags: u16::from_le_bytes([b[6], b[7]]),
        }
    }
}

/// Signed adjustments from the stock setup, as in public/js/car-setup.js.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CarSetup {
    pub wing: i8,
    pub bias: i8,
    pub gearing: i8,
}

#[derive(Debug, Clone, PartialEq)]
pub struct LapLog {
    pub track_hash: u64,
    pub ticks: Vec<TickRecord>,
    /// None preserves a v1 log byte-for-byte. Some(all zeros) is still v2.
    pub setup: Option<CarSetup>,
    /// The twelve setup bytes of a v3 log, exactly as signed; the kernel checks them.
    pub setup3: Option<[u8; SETUP3_LEN]>,
    pub final_state_hash: u64,
    pub claimed_lap_ticks: u32,
}

#[derive(Debug, PartialEq, Eq)]
pub enum LapLogError {
    TooShort,
    BadMagic,
    BadVersion(u16),
    BadTickRate(u16),
    BadTickCount(u32),
    BadSetup,
    LengthMismatch { expected: usize, actual: usize },
    ReservedFlags(u16),
}

impl std::fmt::Display for LapLogError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            LapLogError::TooShort => write!(f, "laplog too short for header"),
            LapLogError::BadMagic => write!(f, "bad magic (expected \"STLG\")"),
            LapLogError::BadVersion(v) => write!(f, "unsupported laplog version {v}"),
            LapLogError::BadTickRate(r) => write!(f, "unexpected tick rate {r} (expected 400)"),
            LapLogError::BadTickCount(n) => write!(f, "tick count {n} out of range 1..=72000"),
            LapLogError::BadSetup => write!(f, "invalid car setup or nonzero reserved byte"),
            LapLogError::LengthMismatch { expected, actual } => {
                write!(f, "laplog length mismatch: expected {expected} bytes, got {actual}")
            }
            LapLogError::ReservedFlags(flags) => {
                write!(f, "reserved tick flag bits set ({flags:#06x})")
            }
        }
    }
}

impl std::error::Error for LapLogError {}

impl LapLog {
    pub fn serialized_len(&self) -> usize {
        HEADER_LEN + TICK_RECORD_LEN * self.ticks.len() + TRAILER_LEN
            + if self.setup3.is_some() { SETUP3_LEN } else if self.setup.is_some() { SETUP_LEN } else { 0 }
    }

    /// Serialize to the exact §3 byte layout.
    pub fn serialize(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(self.serialized_len());
        out.extend_from_slice(&MAGIC);
        let version = if self.setup3.is_some() {
            CONTROLS_VERSION
        } else if self.setup.is_some() {
            SETUP_VERSION
        } else {
            STOCK_VERSION
        };
        out.extend_from_slice(&version.to_le_bytes());
        out.extend_from_slice(&TICK_RATE.to_le_bytes());
        out.extend_from_slice(&self.track_hash.to_le_bytes());
        out.extend_from_slice(&(self.ticks.len() as u32).to_le_bytes());
        for t in &self.ticks {
            out.extend_from_slice(&t.to_bytes());
        }
        if let Some(s) = self.setup3 {
            out.extend_from_slice(&s);
        } else if let Some(s) = self.setup {
            out.extend_from_slice(&[s.wing as u8, s.bias as u8, s.gearing as u8, 0]);
        }
        out.extend_from_slice(&self.final_state_hash.to_le_bytes());
        out.extend_from_slice(&self.claimed_lap_ticks.to_le_bytes());
        out
    }

    /// Parse and validate a §3 blob. Rejects bad magic/version/rate/count and
    /// any length that does not match its version exactly.
    pub fn deserialize(bytes: &[u8]) -> Result<LapLog, LapLogError> {
        if bytes.len() < HEADER_LEN + TRAILER_LEN {
            return Err(LapLogError::TooShort);
        }
        if bytes[0..4] != MAGIC {
            return Err(LapLogError::BadMagic);
        }
        let version = u16::from_le_bytes([bytes[4], bytes[5]]);
        let setup_len = match version {
            STOCK_VERSION => 0,
            SETUP_VERSION => SETUP_LEN,
            CONTROLS_VERSION => SETUP3_LEN,
            _ => return Err(LapLogError::BadVersion(version)),
        };
        let tick_rate = u16::from_le_bytes([bytes[6], bytes[7]]);
        if tick_rate != TICK_RATE {
            return Err(LapLogError::BadTickRate(tick_rate));
        }
        let track_hash = u64::from_le_bytes(bytes[8..16].try_into().unwrap());
        let n = u32::from_le_bytes(bytes[16..20].try_into().unwrap());
        if n == 0 || n > MAX_TICKS {
            return Err(LapLogError::BadTickCount(n));
        }
        let end = HEADER_LEN + TICK_RECORD_LEN * n as usize;
        let toff = end + setup_len;
        let expected = toff + TRAILER_LEN;
        if bytes.len() != expected {
            return Err(LapLogError::LengthMismatch { expected, actual: bytes.len() });
        }
        let setup = if version == SETUP_VERSION {
            let wing = bytes[end] as i8;
            let bias = bytes[end + 1] as i8;
            let gearing = bytes[end + 2] as i8;
            if !(-3..=3).contains(&wing) || !(-4..=4).contains(&bias)
                || !(-3..=3).contains(&gearing) || bytes[end + 3] != 0
            {
                return Err(LapLogError::BadSetup);
            }
            Some(CarSetup { wing, bias, gearing })
        } else {
            None
        };
        let setup3 = (version == CONTROLS_VERSION).then(|| bytes[end..toff].try_into().unwrap());
        if setup3.is_some() && bytes[toff - 1] != 0 {
            return Err(LapLogError::BadSetup);
        }
        // Only a v3 log may carry a live control command in bits 8 to 12 (§2).
        let allowed = if setup3.is_some() { 0x1f1f } else { 0x001f };
        let mut ticks = Vec::with_capacity(n as usize);
        for i in 0..n as usize {
            let off = HEADER_LEN + i * TICK_RECORD_LEN;
            let rec = TickRecord::from_bytes(&bytes[off..off + TICK_RECORD_LEN]);
            if (rec.flags & !allowed) != 0 {
                return Err(LapLogError::ReservedFlags(rec.flags));
            }
            ticks.push(rec);
        }
        let final_state_hash = u64::from_le_bytes(bytes[toff..toff + 8].try_into().unwrap());
        let claimed_lap_ticks = u32::from_le_bytes(bytes[toff + 8..toff + 12].try_into().unwrap());
        Ok(LapLog { track_hash, ticks, setup, setup3, final_state_hash, claimed_lap_ticks })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fnv1a64_known_vector() {
        // Well-known FNV-1a-64 test vector, also pinned by the task contract.
        assert_eq!(fnv1a64(b"hello"), 0xa430d84680aabd0b);
        // Empty input = offset basis.
        assert_eq!(fnv1a64(b""), 0xcbf29ce484222325);
    }

    fn three_tick_log() -> LapLog {
        LapLog {
            setup3: None,
            track_hash: 0x1122334455667788,
            setup: None,
            ticks: vec![
                TickRecord { steer: -32767, throttle: 0, brake: 65535, flags: 1 },
                TickRecord { steer: 0, throttle: 32768, brake: 0, flags: 0 },
                TickRecord { steer: 32767, throttle: 65535, brake: 258, flags: 0 },
            ],
            final_state_hash: 0xAABBCCDDEEFF0011,
            claimed_lap_ticks: 12345,
        }
    }

    #[test]
    fn serialize_byte_exact_layout() {
        let log = three_tick_log();
        let b = log.serialize();
        assert_eq!(b.len(), 20 + 8 * 3 + 12);

        // magic "STLG" as bytes S,T,L,G
        assert_eq!(&b[0..4], b"STLG");
        assert_eq!(&b[0..4], &[0x53, 0x54, 0x4C, 0x47]);
        // version = 1 LE
        assert_eq!(&b[4..6], &[0x01, 0x00]);
        // tick_rate = 400 LE (0x0190)
        assert_eq!(&b[6..8], &[0x90, 0x01]);
        // track_hash LE
        assert_eq!(&b[8..16], &[0x88, 0x77, 0x66, 0x55, 0x44, 0x33, 0x22, 0x11]);
        // tick_count = 3 LE
        assert_eq!(&b[16..20], &[0x03, 0x00, 0x00, 0x00]);

        // tick 0: steer -32767 = 0x8001 LE, throttle 0, brake 0xFFFF, flags 1
        assert_eq!(&b[20..28], &[0x01, 0x80, 0x00, 0x00, 0xFF, 0xFF, 0x01, 0x00]);
        // tick 1: steer 0, throttle 32768 = 0x8000 LE, brake 0, flags 0
        assert_eq!(&b[28..36], &[0x00, 0x00, 0x00, 0x80, 0x00, 0x00, 0x00, 0x00]);
        // tick 2: steer 32767 = 0x7FFF, throttle 0xFFFF, brake 258 = 0x0102, flags 0
        assert_eq!(&b[36..44], &[0xFF, 0x7F, 0xFF, 0xFF, 0x02, 0x01, 0x00, 0x00]);

        // final_state_hash at 20 + 8*3 = 44, LE
        assert_eq!(&b[44..52], &[0x11, 0x00, 0xFF, 0xEE, 0xDD, 0xCC, 0xBB, 0xAA]);
        // claimed_lap_ticks at 52, 12345 = 0x3039 LE
        assert_eq!(&b[52..56], &[0x39, 0x30, 0x00, 0x00]);
    }

    #[test]
    fn roundtrip() {
        let log = three_tick_log();
        let parsed = LapLog::deserialize(&log.serialize()).unwrap();
        assert_eq!(parsed, log);
    }

    #[test]
    fn v2_keeps_tick_offsets_and_signed_detents() {
        let stock = three_tick_log().serialize();
        for setup in [
            CarSetup { wing: -3, bias: 4, gearing: -3 },
            CarSetup { wing: 3, bias: -4, gearing: 3 },
            CarSetup { wing: 0, bias: 0, gearing: 0 },
        ] {
            let mut bytes = stock.clone();
            bytes[4] = 2;
            bytes.splice(44..44, [setup.wing as u8, setup.bias as u8, setup.gearing as u8, 0]);
            let log = LapLog::deserialize(&bytes).unwrap();
            assert_eq!(log.setup, Some(setup));
            assert_eq!(log.ticks, three_tick_log().ticks);
            assert_eq!(log.final_state_hash, three_tick_log().final_state_hash);
            assert_eq!(log.serialize(), bytes);
        }
    }

    #[test]
    fn v3_keeps_its_setup_as_signed_and_alone_carries_live_controls() {
        let mut bytes = three_tick_log().serialize();
        bytes[4] = 3;
        let setup = [1, 255, 2, 3, 4, 0, 1, 255, 0, 2, 0, 0];
        bytes.splice(44..44, setup);
        bytes[27] = 0x12; // a command in bits 8 to 12 of the first tick
        let log = LapLog::deserialize(&bytes).unwrap();
        assert_eq!((log.setup, log.setup3), (None, Some(setup)));
        assert_eq!(log.serialize(), bytes);
        bytes[55] = 1; // the reserved byte
        assert_eq!(LapLog::deserialize(&bytes), Err(LapLogError::BadSetup));

        let mut stock = three_tick_log().serialize();
        stock[27] = 0x12;
        assert!(matches!(LapLog::deserialize(&stock), Err(LapLogError::ReservedFlags(_))));
    }

    #[test]
    fn v2_rejects_out_of_range_or_truncated_setup() {
        let mut bytes = three_tick_log().serialize();
        bytes[4] = 2;
        assert!(matches!(LapLog::deserialize(&bytes), Err(LapLogError::LengthMismatch { .. })));
        bytes.splice(44..44, [0u8; 4]);
        for (offset, value) in [(44, 4), (44, 252), (45, 5), (45, 251), (46, 128), (46, 4), (47, 1)] {
            bytes[offset] = value;
            assert_eq!(LapLog::deserialize(&bytes), Err(LapLogError::BadSetup));
            bytes[offset] = 0;
        }
    }

    #[test]
    fn rejects_malformed() {
        let log = three_tick_log();
        let good = log.serialize();

        let mut bad_magic = good.clone();
        bad_magic[0] = b'X';
        assert_eq!(LapLog::deserialize(&bad_magic), Err(LapLogError::BadMagic));

        let mut bad_version = good.clone();
        bad_version[4] = 4;
        assert_eq!(LapLog::deserialize(&bad_version), Err(LapLogError::BadVersion(4)));

        let mut bad_rate = good.clone();
        bad_rate[6..8].copy_from_slice(&500u16.to_le_bytes());
        assert_eq!(LapLog::deserialize(&bad_rate), Err(LapLogError::BadTickRate(500)));

        // truncated: drop last byte
        let truncated = &good[..good.len() - 1];
        assert!(matches!(
            LapLog::deserialize(truncated),
            Err(LapLogError::LengthMismatch { .. })
        ));

        // zero ticks
        let mut zero = good.clone();
        zero[16..20].copy_from_slice(&0u32.to_le_bytes());
        assert_eq!(LapLog::deserialize(&zero), Err(LapLogError::BadTickCount(0)));

        assert_eq!(LapLog::deserialize(&[]), Err(LapLogError::TooShort));
    }

    #[test]
    fn rejects_reserved_flag_bits() {
        // Bits 3 and 4 are active aero and electric deployment on both versions.
        let mut valid = three_tick_log();
        valid.ticks[0].flags = 0x001f;
        assert_eq!(LapLog::deserialize(&valid.serialize()), Ok(valid));

        for bad_flags in [0x0020u16, 0x0040, 0x8000, 0xFFFF] {
            let mut bad = three_tick_log();
            bad.ticks[1].flags = bad_flags;
            assert_eq!(
                LapLog::deserialize(&bad.serialize()),
                Err(LapLogError::ReservedFlags(bad_flags))
            );
        }
    }
}
