#!/usr/bin/env python3
"""Pack track.json into the TRK1 binary format (docs/CONTRACTS.md §8).

Little-endian throughout. Prints the FNV-1a-64 track hash (the identity used in
LAPLOG headers, KV keys, and URLs).

Usage: python pack_track.py ../assets/tracks/dev/track.json
"""

from __future__ import annotations

import argparse
import json
import pathlib
import struct

FNV_OFFSET = 0xCBF29CE484222325
FNV_PRIME = 0x100000001B3
TRX1_MAGIC = 0x31585254  # "TRX1"
TRX1_MAX = 262144


def fnv1a64(data: bytes) -> int:
    h = FNV_OFFSET
    for b in data:
        h ^= b
        h = (h * FNV_PRIME) & 0xFFFFFFFFFFFFFFFF
    return h


def pack(track: dict) -> bytes:
    cl = track["centerline"]
    pos, up, tan, width = cl["pos"], cl["up"], cl["tangent"], cl["width"]
    verts = track["terrain"]["vertices"]
    tris = track["terrain"]["triangles"]
    checkpoints = track["checkpoints"]
    props = track.get("props")
    s, v, t, c = len(pos), len(verts), len(tris), len(checkpoints)
    # Version 3 is version 2 with a list of chunks behind the props (CONTRACTS §8). A track asks for it with
    # "surface": {"features": [...]}; the map itself is laid out here, from the track, by surface_map.py.
    surface = track.get("surface")
    if surface and props is None:
        raise SystemExit("a surface map needs a v2 track with props")
    version = 3 if surface else 2 if props is not None else 1

    out = bytearray()
    out += b"STRK"
    out += struct.pack("<HH", version, c)
    out += struct.pack("<Q", track["seed"] & 0xFFFFFFFFFFFFFFFF)
    out += struct.pack("<III", s, v, t)
    for i in range(s):
        out += struct.pack("<10f", *pos[i], *up[i], *tan[i], width[i])
    out += struct.pack(f"<{c}I", *checkpoints)
    for vert in verts:
        out += struct.pack("<3f", *vert)
    for tri in tris:
        out += struct.pack("<3I", *tri)
    out += struct.pack("<Iff", track["spawn"]["index"], track["spawn"]["yaw"], 0.0)
    if version >= 2:
        # TRK1 v2 props (CONTRACTS §8): 36-byte records, little-endian:
        # type u16, _pad u16, pos f32[3], yaw f32, half f32[3], reserved u32.
        if len(props) > 4096:
            raise SystemExit(f"prop_count {len(props)} exceeds the 4096 cap")
        out += struct.pack("<I", len(props))
        for p in props:
            out += struct.pack("<HH3ff3fI", p["type"], 0, *p["pos"], p["yaw"],
                               *p["half"], 0)
    ext = track.get("ext")
    if surface and ext is None:
        # A circuit without a TRX1 chunk takes its landscape from the hash of its file, and version 3 is another
        # file: write down the landscape its version 2 bytes had, for the game and for the map.
        import surface_map
        v2 = bytes(out[:4]) + struct.pack("<H", 2) + bytes(out[6:])
        ext = dict(v=1, biome=surface_map.landscape(v2, s))
        track = {**track, "ext": ext}
    if ext is not None:
        # TRX1 chunk (CONTRACTS §8): magic u32, length u32, JSON padded with spaces to 4 bytes.
        if version < 2:
            raise SystemExit("a TRX1 chunk needs a v2 track")
        text = json.dumps(ext, separators=(",", ":"), allow_nan=False).encode("utf-8")
        text += b" " * (-len(text) % 4)
        if len(text) > TRX1_MAX:
            raise SystemExit(f"TRX1 chunk of {len(text)} bytes exceeds {TRX1_MAX}")
        out += struct.pack("<II", TRX1_MAGIC, len(text)) + text
    if surface:
        import surface_map
        out += surface_map.chunk(track, surface_map.feature_bits(surface.get("features", ["surface"])))
    return bytes(out)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("track_json", type=pathlib.Path)
    ap.add_argument("--out", type=pathlib.Path, default=None)
    args = ap.parse_args()

    track = json.loads(args.track_json.read_text(encoding="utf-8"))
    blob = pack(track)
    out = args.out or args.track_json.with_name("track.bin")
    out.write_bytes(blob)

    h = fnv1a64(blob)
    meta = {
        "track_hash": f"{h:016x}",
        "seed": track["seed"],
        "bytes": len(blob),
        "sample_count": track["sample_count"],
        "length_m": track["length_m"],
    }
    if track.get("surface"):
        meta["version"] = 3
        meta["features"] = sorted(track["surface"].get("features", ["surface"]))
    if "ext" in track:
        meta.update({k: track["ext"][k] for k in ("name", "character", "biome")})
        meta.update({k: track["circuit"][k] for k in ("variant", "quality", "remarkable", "signature") if k in track.get("circuit", {})})
    out.with_name("track.meta.json").write_text(json.dumps(meta, indent=2), encoding="utf-8")
    print(f"packed {len(blob)} bytes -> {out}  track_hash={h:016x}")


if __name__ == "__main__":
    main()
