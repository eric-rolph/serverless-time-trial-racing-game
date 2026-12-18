#!/usr/bin/env python3
"""Fetch real 30m GIS DEM elevation tiles (AWS Mapzen Terrarium / Copernicus-SRTM)
and bake compact 360-degree panoramic polar heightfields + high-res geological
normal & curvature/slope/AO maps for the APEX circuits.

Real-world sites (all open public DEM via s3.amazonaws.com/elevation-tiles-prod):
  - alpine (Summit Crest): Italian Dolomites, Cortina d'Ampezzo basin
                           46.5405 N, 12.1357 E (Tofane, Cristallo, Sorapis, Croda da Lago)
  - eifel  (Falcon Park):  Eifel Highlands, Nurburgring / Hohe Acht, Germany
                           50.3356 N, 6.9475 E
  - moab   (Copper Ridge): Castle Valley / Moab Red Rock Country, Utah, USA
                           38.6380 N, -109.4120 W (Castleton Tower, Parriott Mesa, Porcupine Rim)

Outputs per site into worker/public/textures/gis/:
  - <site>_dem.bin   : Compact binary header (magic 'GDM1', cols u16, rows u16,
                       minH f32, maxH f32, rInner f32, rOuter f32) + cols*rows u16 heights
  - <site>_norm.webp : 2048x512 tangent-space DEM normal map (captures fine 30m gullies/aretes)
  - <site>_geo.webp  : 2048x512 packed geological channels:
                       R = slope [0..1] (0=flat, 1=vertical cliff)
                       G = concavity/couloir mask [0..1] (>0.5 concave snow-catching gullies)
                       B = sky-view horizon ambient occlusion [0..1] (darkens deep valleys)
"""

import io
import math
import os
import struct
import sys
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
from PIL import Image

REPO = Path(__file__).resolve().parent.parent
OUT_DIR = REPO / "worker" / "public" / "textures" / "gis"
CACHE_DIR = REPO / "tools" / ".gis_tile_cache"

# Real-world panoramic basins with dramatic 360-degree topography
SITES = {
    "alpine": {
        "title": "Dolomites (Cortina d'Ampezzo, Italy)",
        "lat": 46.5405,
        "lon": 12.1357,
        "zoom": 12,
        "real_r_min_m": 3200.0,
        "real_r_max_m": 16800.0,
        "scene_r_in_offset": 165.0,  # authentic alpine valley setback beyond circuit
        "scene_r_out_offset": 1360.0,
        "height_exag": 1.05,         # true-to-life 10-20 deg alpine skyline angles
        "max_scene_h": 235.0,
        "valley_pct": 3.0,
    },
    "eifel": {
        "title": "Vosges / Munster Valley Highlands (France/Germany)",
        "lat": 48.0405,
        "lon": 7.1360,
        "zoom": 12,
        "real_r_min_m": 2400.0,
        "real_r_max_m": 14800.0,
        "scene_r_in_offset": 155.0,
        "scene_r_out_offset": 1240.0,
        "height_exag": 1.18,
        "max_scene_h": 142.0,
        "valley_pct": 4.0,
    },
    "moab": {
        "title": "Sedona & Oak Creek Red Rock Mesas (Arizona, USA)",
        "lat": 34.8697,
        "lon": -111.7610,
        "zoom": 12,
        "real_r_min_m": 2200.0,
        "real_r_max_m": 15000.0,
        "scene_r_in_offset": 155.0,
        "scene_r_out_offset": 1280.0,
        "height_exag": 1.42,
        "max_scene_h": 215.0,
        "valley_pct": 4.0,
    },
}

MESH_COLS = 768
MESH_ROWS = 64
TEX_W = 2048
TEX_H = 512


def latlon_to_tile_xy(lat: float, lon: float, z: int) -> tuple[float, float]:
    n = 2.0 ** z
    x = (lon + 180.0) / 360.0 * n
    lat_r = math.radians(lat)
    y = (1.0 - math.asinh(math.tan(lat_r)) / math.pi) * 0.5 * n
    return x, y


def fetch_tile(z: int, x: int, y: int) -> np.ndarray:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    cache_path = CACHE_DIR / f"{z}_{x}_{y}.png"
    if cache_path.exists():
        data = cache_path.read_bytes()
    else:
        url = f"https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
        req = urllib.request.Request(url, headers={"User-Agent": "apex-gis-builder/1.0"})
        with urllib.request.urlopen(req, timeout=20) as resp:
            data = resp.read()
        cache_path.write_bytes(data)
    arr = np.asarray(Image.open(io.BytesIO(data)).convert("RGB"), dtype=np.float32)
    return (arr[:, :, 0] * 256.0 + arr[:, :, 1] + arr[:, :, 2] / 256.0) - 32768.0


def load_dem_mosaic(lat: float, lon: float, z: int, radius_m: float):
    """Download a square mosaic of Terrarium DEM tiles covering radius_m around (lat, lon)."""
    meters_per_px = 156543.03392 * math.cos(math.radians(lat)) / (2.0 ** z)
    meters_per_tile = meters_per_px * 256.0
    half_tiles = int(math.ceil((radius_m * 1.12) / meters_per_tile))

    cx, cy = latlon_to_tile_xy(lat, lon, z)
    tx0 = int(math.floor(cx)) - half_tiles
    tx1 = int(math.floor(cx)) + half_tiles
    ty0 = int(math.floor(cy)) - half_tiles
    ty1 = int(math.floor(cy)) + half_tiles

    coords = [(tx, ty) for ty in range(ty0, ty1 + 1) for tx in range(tx0, tx1 + 1)]
    with ThreadPoolExecutor(max_workers=8) as pool:
        tiles = list(pool.map(lambda c: fetch_tile(z, c[0], c[1]), coords))

    nx = tx1 - tx0 + 1
    ny = ty1 - ty0 + 1
    mosaic = np.zeros((ny * 256, nx * 256), dtype=np.float32)
    for (tx, ty), tile in zip(coords, tiles):
        ix = tx - tx0
        iy = ty - ty0
        mosaic[iy * 256 : (iy + 1) * 256, ix * 256 : (ix + 1) * 256] = tile

    # Center pixel coordinates inside mosaic
    center_px_x = (cx - tx0) * 256.0
    center_px_y = (cy - ty0) * 256.0
    return mosaic, center_px_x, center_px_y, meters_per_px


def sample_bilinear(grid: np.ndarray, px: np.ndarray, py: np.ndarray) -> np.ndarray:
    h, w = grid.shape
    px = np.clip(px, 0.0, w - 1.001)
    py = np.clip(py, 0.0, h - 1.001)
    x0 = np.floor(px).astype(np.int32)
    y0 = np.floor(py).astype(np.int32)
    fx = px - x0
    fy = py - y0
    v00 = grid[y0, x0]
    v10 = grid[y0, x0 + 1]
    v01 = grid[y0 + 1, x0]
    v11 = grid[y0 + 1, x0 + 1]
    return (v00 * (1.0 - fx) + v10 * fx) * (1.0 - fy) + (v01 * (1.0 - fx) + v11 * fx) * fy


def smoothstep(edge0: float, edge1: float, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - edge0) / (edge1 - edge0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def build_polar_dem(mosaic, cx, cy, m_per_px, cfg, cols: int, rows: int, ref_r_base: float = 280.0):
    """Sample real GIS mosaic in 360-degree polar (azimuth, radial) coordinates,
    converting real-world elevations into physically proportioned scene heights
    with seamless valley-floor skirts at inner and outer edges."""
    u = np.arange(cols, dtype=np.float32) / float(cols)  # [0, 1) periodic azimuth
    # Non-linear radial spacing: denser near foreground foothills, wider toward high distant peaks
    v = np.linspace(0.0, 1.0, rows, dtype=np.float32)
    r_frac = v ** 1.18
    real_r = cfg["real_r_min_m"] + r_frac * (cfg["real_r_max_m"] - cfg["real_r_min_m"])
    scene_r = (ref_r_base + cfg["scene_r_in_offset"]) + r_frac * (cfg["scene_r_out_offset"] - cfg["scene_r_in_offset"])

    theta = u[None, :] * (2.0 * math.pi)
    px = cx + (np.cos(theta) * real_r[:, None]) / m_per_px
    py = cy + (np.sin(theta) * real_r[:, None]) / m_per_px
    raw_elev = sample_bilinear(mosaic, px, py)  # shape (rows, cols)

    # Valley floor reference: low percentile across basin so surrounding 360-degree topography stays continuous
    valley_elev = float(np.percentile(raw_elev, cfg.get("valley_pct", 3.5)))
    rel_elev = np.maximum(0.0, raw_elev - valley_elev)

    # Preserve authentic angular elevation (tan(alpha) = rel_elev / real_r) mapped onto scene_r
    ang_ratio = scene_r[:, None] / real_r[:, None]
    scene_h = rel_elev * ang_ratio * cfg["height_exag"]

    # Scale smoothly if peak exceeds ceiling while keeping all real geological proportions
    p995 = float(np.percentile(scene_h, 99.6))
    if p995 > cfg["max_scene_h"]:
        scene_h *= cfg["max_scene_h"] / p995

    # Soft foothill merge into flat valley floor at inner edge (v in [0..0.11])
    # and clean distant horizon taper at very back edge (v in [0.95..1.0]) so back skirt stays grounded
    inner_blend = smoothstep(0.0, 0.11, v)[:, None]
    outer_skirt = 1.0 - smoothstep(0.95, 1.0, v)[:, None]
    scene_h = scene_h * inner_blend * (0.28 + 0.72 * outer_skirt)
    # Force exact inner row slightly below groundY and outer row down below horizon
    scene_h[0, :] = -3.5
    scene_h[-1, :] = -12.0
    return scene_h, raw_elev, scene_r, real_r


def compute_geo_maps(scene_h: np.ndarray, scene_r: np.ndarray):
    """Compute crisp tangent-space normal map + packed geological masks (slope, concavity, AO)
    directly from the high-res 2048x512 polar GIS elevation field."""
    rows, cols = scene_h.shape
    # Physical step sizes along azimuth (periodic X) and radial (clamped Y)
    dtheta = (2.0 * math.pi) / float(cols)
    dx_m = np.maximum(1.0, scene_r[:, None] * dtheta)
    dr_m = np.gradient(scene_r)[:, None]
    dr_m = np.maximum(1.0, dr_m)

    # Periodic central difference along azimuth (axis=1), Sobel-weighted along radial (axis=0)
    h_l = np.roll(scene_h, 1, axis=1)
    h_r = np.roll(scene_h, -1, axis=1)
    dh_du = (h_r - h_l) / (2.0 * dx_m)

    h_pad = np.pad(scene_h, ((1, 1), (0, 0)), mode="edge")
    dh_dv = (h_pad[2:, :] - h_pad[:-2, :]) / (2.0 * dr_m)

    # Crisp geological relief normals so real 30m couloirs, spurs & cliff scarps cast sharp sunlight/shadow facets
    relief = 2.15
    nx = -dh_du * relief
    ny = -dh_dv * relief
    nz = np.ones_like(nx)
    inv_len = 1.0 / np.sqrt(nx * nx + ny * ny + nz * nz)
    nx *= inv_len
    ny *= inv_len
    nz *= inv_len

    # OpenGL tangent-space normal map (R=+U azimuth, G=+V radial, B=+Up)
    norm_rgb = np.empty((rows, cols, 3), dtype=np.uint8)
    norm_rgb[:, :, 0] = np.clip((nx * 0.5 + 0.5) * 255.0, 0, 255).astype(np.uint8)
    norm_rgb[:, :, 1] = np.clip((ny * 0.5 + 0.5) * 255.0, 0, 255).astype(np.uint8)
    norm_rgb[:, :, 2] = np.clip((nz * 0.5 + 0.5) * 255.0, 0, 255).astype(np.uint8)

    # 1. True physical slope [0..1] (0 = flat meadow, 1 = vertical rock face)
    grad_mag = np.sqrt(dh_du * dh_du + dh_dv * dh_dv)
    slope = np.clip(np.arctan(grad_mag) / (math.pi * 0.42), 0.0, 1.0)

    # 2. Multi-scale Laplacian concavity / couloir mask (positive = concave snow-catching chute/cirque,
    #    negative = sharp convex wind-scoured rock arête / spur)
    def box_blur_periodic(img, r_x, r_y):
        out = img.copy()
        if r_x > 0:
            acc = np.zeros_like(out)
            for k in range(-r_x, r_x + 1):
                acc += np.roll(out, k, axis=1)
            out = acc / float(2 * r_x + 1)
        if r_y > 0:
            pad = np.pad(out, ((r_y, r_y), (0, 0)), mode="edge")
            acc = np.zeros_like(out)
            for k in range(2 * r_y + 1):
                acc += pad[k : k + rows, :]
            out = acc / float(2 * r_y + 1)
        return out

    blur_fine = box_blur_periodic(scene_h, 3, 2)
    blur_med = box_blur_periodic(scene_h, 9, 5)
    blur_wide = box_blur_periodic(scene_h, 22, 10)
    # Positive where surrounding terrain is HIGHER than pixel -> concave couloir / bowl!
    concavity = (blur_fine - scene_h) * 0.14 + (blur_med - scene_h) * 0.075 + (blur_wide - scene_h) * 0.035
    concavity_01 = np.clip(0.5 + concavity * 0.65, 0.0, 1.0)

    # 3. Directional horizon / sky-view ambient occlusion (deep valleys & shadowed cirques darken naturally)
    max_elev_angle = np.zeros_like(scene_h)
    for step_u, step_v in [(4, 0), (-4, 0), (10, 0), (-10, 0), (0, 3), (0, -3), (0, 8), (0, -8),
                           (6, 4), (-6, 4), (6, -4), (-6, -4), (16, 6), (-16, 6)]:
        shifted = np.roll(scene_h, step_u, axis=1)
        if step_v > 0:
            shifted = np.pad(shifted, ((0, step_v), (0, 0)), mode="edge")[step_v:, :]
        elif step_v < 0:
            shifted = np.pad(shifted, ((-step_v, 0), (0, 0)), mode="edge")[:rows, :]
        dist_m = np.sqrt((step_u * dx_m) ** 2 + (step_v * dr_m) ** 2)
        ang = np.maximum(0.0, (shifted - scene_h) / np.maximum(1.0, dist_m))
        max_elev_angle += np.arctan(ang)
    ao = np.clip(1.0 - (max_elev_angle / 14.0) * 1.45, 0.16, 1.0)

    geo_rgb = np.empty((rows, cols, 3), dtype=np.uint8)
    geo_rgb[:, :, 0] = np.clip(slope * 255.0, 0, 255).astype(np.uint8)
    geo_rgb[:, :, 1] = np.clip(concavity_01 * 255.0, 0, 255).astype(np.uint8)
    geo_rgb[:, :, 2] = np.clip(ao * 255.0, 0, 255).astype(np.uint8)
    return norm_rgb, geo_rgb


def save_dem_binary(path: Path, scene_h: np.ndarray, cfg: dict):
    rows, cols = scene_h.shape
    min_h = float(scene_h.min())
    max_h = float(scene_h.max())
    span = max(1e-3, max_h - min_h)
    q = np.clip(np.round((scene_h - min_h) / span * 65535.0), 0, 65535).astype("<u2")
    header = struct.pack(
        "<4sHHffff",
        b"GDM1",
        cols,
        rows,
        min_h,
        max_h,
        float(cfg["scene_r_in_offset"]),
        float(cfg["scene_r_out_offset"]),
    )
    path.write_bytes(header + q.tobytes())


def main():
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    preview_panels = []
    for name, cfg in SITES.items():
        print(f"Fetching real 30m GIS DEM for {name}: {cfg['title']} ({cfg['lat']}, {cfg['lon']})...")
        mosaic, cx, cy, m_per_px = load_dem_mosaic(cfg["lat"], cfg["lon"], cfg["zoom"], cfg["real_r_max_m"])
        print(f"  mosaic={mosaic.shape}, m/px={m_per_px:.2f}, raw elev=[{mosaic.min():.0f}m, {mosaic.max():.0f}m]")

        mesh_h, _, _, _ = build_polar_dem(mosaic, cx, cy, m_per_px, cfg, MESH_COLS, MESH_ROWS)
        tex_h, _, tex_r, _ = build_polar_dem(mosaic, cx, cy, m_per_px, cfg, TEX_W, TEX_H)
        norm_rgb, geo_rgb = compute_geo_maps(tex_h, tex_r)

        dem_path = OUT_DIR / f"{name}_dem.bin"
        norm_path = OUT_DIR / f"{name}_norm.webp"
        geo_path = OUT_DIR / f"{name}_geo.webp"

        save_dem_binary(dem_path, mesh_h, cfg)
        Image.fromarray(norm_rgb, mode="RGB").save(norm_path, format="WEBP", quality=86, method=5)
        Image.fromarray(geo_rgb, mode="RGB").save(geo_path, format="WEBP", quality=84, method=5)

        print(
            f"  saved: {dem_path.name} ({dem_path.stat().st_size // 1024} KB), "
            f"{norm_path.name} ({norm_path.stat().st_size // 1024} KB), "
            f"{geo_path.name} ({geo_path.stat().st_size // 1024} KB) | "
            f"scene_h=[{mesh_h.min():.1f}m, {mesh_h.max():.1f}m]"
        )

        # Quick shaded relief preview strip (sun from upper-left) for visual inspection
        n_f = norm_rgb.astype(np.float32) / 127.5 - 1.0
        sun = np.array([0.62, 0.35, 0.70], dtype=np.float32)
        sun /= np.linalg.norm(sun)
        hill = np.clip(n_f[:, :, 0] * sun[0] + n_f[:, :, 1] * sun[1] + n_f[:, :, 2] * sun[2], 0.12, 1.0)
        ao = geo_rgb[:, :, 2].astype(np.float32) / 255.0
        shaded = np.clip(hill * ao * 255.0, 0, 255).astype(np.uint8)
        preview_panels.append(Image.fromarray(shaded, mode="L").resize((1200, 300), Image.Resampling.BILINEAR))

    if len(sys.argv) > 1:
        preview_path = Path(sys.argv[1])
        preview_path.parent.mkdir(parents=True, exist_ok=True)
        sheet = Image.new("L", (1200, 300 * len(preview_panels)))
        for idx, panel in enumerate(preview_panels):
            sheet.paste(panel, (0, idx * 300))
        sheet.save(preview_path, quality=92)
        print(f"Wrote shaded relief contact sheet -> {preview_path}")


if __name__ == "__main__":
    main()
