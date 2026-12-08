#!/usr/bin/env python3
"""
Builds real-Earth base terrain assets in public/data/ for Terra Strategia:
  1. earth_dem.png    (2048x2048 Web Mercator z=3 stitched AWS Terrarium RGB DEM)
  2. earth_albedo.jpg (2048x2048 Web Mercator reprojected NASA Blue Marble)
  3. earth_biome.png  (2048x2048 Web Mercator RGBA: R=aridity, G=vegetation, B=climate, A=freshwater)
  4. minimap.jpg      (512x384 stylized tactical minimap matching playable lat range)
  5. rivers.json      (Compact vector polylines of major world rivers in Mercator UV space)
"""

import concurrent.futures
import io
import json
import math
import os
import urllib.request
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
CACHE_DIR = ROOT / ".data_cache"
OUT_DIR = ROOT / "public" / "data"
CACHE_DIR.mkdir(parents=True, exist_ok=True)
OUT_DIR.mkdir(parents=True, exist_ok=True)

TERRARIUM_URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
BLUE_MARBLE_URL = "https://raw.githubusercontent.com/turban/webgl-earth/master/images/2_no_clouds_4k.jpg"
NE_BASE = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson"

SIZE = 2048  # 8 x 256 (Web Mercator z=3)


def fetch_bytes(url: str, cache_name: str) -> bytes:
    cache_path = CACHE_DIR / cache_name
    if cache_path.exists() and cache_path.stat().st_size > 0:
        return cache_path.read_bytes()
    req = urllib.request.Request(url, headers={"User-Agent": "TerraStrategia-Builder/1.0"})
    with urllib.request.urlopen(req, timeout=30) as resp:
        data = resp.read()
    cache_path.parent.mkdir(parents=True, exist_ok=True)
    cache_path.write_bytes(data)
    return data


def lonlat_to_mercator_uv(lon_deg: float, lat_deg: float) -> tuple[float, float]:
    lat_c = max(-85.05112878, min(85.05112878, lat_deg))
    u = (lon_deg + 180.0) / 360.0
    lat_rad = math.radians(lat_c)
    v = (1.0 - math.log(math.tan(lat_rad) + 1.0 / math.cos(lat_rad)) / math.pi) * 0.5
    return u, v


def build_dem() -> tuple[Image.Image, np.ndarray]:
    print("[1/5] Downloading & stitching AWS Terrarium z=3 (64 tiles -> 2048x2048)...")
    z = 3
    grid = 1 << z  # 8
    coords = [(x, y) for y in range(grid) for x in range(grid)]

    def fetch_tile(xy: tuple[int, int]) -> tuple[int, int, Image.Image]:
        x, y = xy
        raw = fetch_bytes(TERRARIUM_URL.format(z=z, x=x, y=y), f"terrarium_{z}_{x}_{y}.png")
        img = Image.open(io.BytesIO(raw)).convert("RGB")
        return x, y, img

    stitched = Image.new("RGB", (SIZE, SIZE))
    with concurrent.futures.ThreadPoolExecutor(max_workers=16) as pool:
        for x, y, tile in pool.map(fetch_tile, coords):
            stitched.paste(tile, (x * 256, y * 256))

    dem_out = OUT_DIR / "earth_dem.png"
    stitched.save(dem_out, optimize=True)
    print(f"      Saved {dem_out} ({dem_out.stat().st_size / 1024:.0f} KB)")

    arr = np.asarray(stitched, dtype=np.float32)
    elev_m = (arr[..., 0] * 256.0 + arr[..., 1] + arr[..., 2] / 256.0) - 32768.0
    print(f"      Elevation range: {elev_m.min():.1f}m .. {elev_m.max():.1f}m")
    return stitched, elev_m


def build_mercator_albedo() -> tuple[Image.Image, np.ndarray]:
    print("[2/5] Downloading & reprojecting NASA Blue Marble 4K -> Web Mercator 2048x2048...")
    raw = fetch_bytes(BLUE_MARBLE_URL, "blue_marble_4k.jpg")
    src_img = Image.open(io.BytesIO(raw)).convert("RGB")
    src = np.asarray(src_img, dtype=np.float32)
    src_h, src_w, _ = src.shape

    # Vectorized Mercator -> Equirectangular mapping
    py = (np.arange(SIZE, dtype=np.float64) + 0.5) / SIZE
    lat_rad = np.arctan(np.sinh(np.pi * (1.0 - 2.0 * py)))  # [-85.05°, +85.05°] in radians
    # Equirectangular row: top = +pi/2, bottom = -pi/2
    ey = (0.5 - lat_rad / np.pi) * src_h - 0.5
    ey = np.clip(ey, 0.0, src_h - 1.001)

    px = (np.arange(SIZE, dtype=np.float64) + 0.5) / SIZE
    ex = px * src_w - 0.5
    ex = np.mod(ex, src_w)

    y0 = np.floor(ey).astype(np.int32)
    y1 = np.minimum(y0 + 1, src_h - 1)
    wy = (ey - y0).astype(np.float32)[:, None, None]

    x0 = np.floor(ex).astype(np.int32) % src_w
    x1 = (x0 + 1) % src_w
    wx = (ex - np.floor(ex)).astype(np.float32)[None, :, None]

    c00 = src[y0[:, None], x0[None, :]]
    c10 = src[y0[:, None], x1[None, :]]
    c01 = src[y1[:, None], x0[None, :]]
    c11 = src[y1[:, None], x1[None, :]]

    out = (c00 * (1.0 - wx) + c10 * wx) * (1.0 - wy) + (c01 * (1.0 - wx) + c11 * wx) * wy
    out_u8 = np.clip(out, 0, 255).astype(np.uint8)
    albedo_img = Image.fromarray(out_u8, mode="RGB")

    albedo_path = OUT_DIR / "earth_albedo.jpg"
    albedo_img.save(albedo_path, quality=88, optimize=True)
    print(f"      Saved {albedo_path} ({albedo_path.stat().st_size / 1024:.0f} KB)")
    return albedo_img, out / 255.0


def rasterize_geojson_polygons(geojson: dict, size: int) -> np.ndarray:
    img = Image.new("L", (size, size), 0)
    draw = ImageDraw.Draw(img)

    def draw_ring(ring: list[list[float]], fill: int) -> None:
        if len(ring) < 3:
            return
        pts = []
        for lon, lat in ring:
            u, v = lonlat_to_mercator_uv(lon, lat)
            pts.append((u * size, v * size))
        draw.polygon(pts, fill=fill)

    for feat in geojson.get("features", []):
        geom = feat.get("geometry")
        if not geom:
            continue
        gtype = geom.get("type")
        coords = geom.get("coordinates", [])
        if gtype == "Polygon":
            if coords:
                draw_ring(coords[0], 255)
        elif gtype == "MultiPolygon":
            for poly in coords:
                if poly:
                    draw_ring(poly[0], 255)
    return np.asarray(img, dtype=np.float32) / 255.0


def build_freshwater_and_rivers() -> np.ndarray:
    print("[3/5] Downloading Natural Earth 50m lakes & rivers...")
    lakes_raw = fetch_bytes(f"{NE_BASE}/ne_50m_lakes.geojson", "ne_50m_lakes.geojson")
    rivers_raw = fetch_bytes(
        f"{NE_BASE}/ne_50m_rivers_lake_centerlines.geojson",
        "ne_50m_rivers_lake_centerlines.geojson",
    )
    lakes_gj = json.loads(lakes_raw)
    rivers_gj = json.loads(rivers_raw)

    # Render at 2x resolution (4096) and downsample for crisp anti-aliased masks
    hi = SIZE * 2
    water_img = Image.new("L", (hi, hi), 0)
    draw = ImageDraw.Draw(water_img)

    # Lakes (Caspian Sea, Great Lakes, Lake Baikal, Lake Victoria, Qinghai Lake, etc.)
    for feat in lakes_gj.get("features", []):
        geom = feat.get("geometry")
        if not geom:
            continue
        gtype = geom.get("type")
        coords = geom.get("coordinates", [])
        polys = [coords] if gtype == "Polygon" else coords if gtype == "MultiPolygon" else []
        for poly in polys:
            if not poly or len(poly[0]) < 3:
                continue
            pts = [(lonlat_to_mercator_uv(lon, lat)[0] * hi, lonlat_to_mercator_uv(lon, lat)[1] * hi) for lon, lat in poly[0]]
            draw.polygon(pts, fill=255)
            # Punch lake islands if any
            for hole in poly[1:]:
                if len(hole) >= 3:
                    hpts = [(lonlat_to_mercator_uv(lon, lat)[0] * hi, lonlat_to_mercator_uv(lon, lat)[1] * hi) for lon, lat in hole]
                    draw.polygon(hpts, fill=0)

    # Rivers (rasterized onto freshwater channel AND exported as compact vector JSON)
    vector_rivers = []
    for feat in rivers_gj.get("features", []):
        props = feat.get("properties") or {}
        geom = feat.get("geometry")
        if not geom:
            continue
        rank = props.get("scalerank", 6)
        if rank is None:
            rank = 6
        rank = int(rank)
        name = props.get("name") or props.get("name_en") or ""
        gtype = geom.get("type")
        coords = geom.get("coordinates", [])
        lines = [coords] if gtype == "LineString" else coords if gtype == "MultiLineString" else []

        # Line width in 4096px space based on scalerank (major rivers slightly thicker)
        width = 5 if rank <= 2 else 4 if rank <= 4 else 3 if rank <= 6 else 2
        val = 235 if rank <= 3 else 205 if rank <= 5 else 175

        for line in lines:
            if len(line) < 2:
                continue
            pts_px = []
            pts_uv = []
            for lon, lat in line:
                u, v = lonlat_to_mercator_uv(lon, lat)
                pts_px.append((u * hi, v * hi))
                if rank <= 6:
                    pts_uv.append([round(u, 5), round(v, 5)])
            draw.line(pts_px, fill=val, width=width, joint="curve")
            if rank <= 6 and len(pts_uv) >= 2:
                # Simplify tiny segments slightly for compactness
                simplified = [pts_uv[0]]
                for p in pts_uv[1:-1]:
                    dx = p[0] - simplified[-1][0]
                    dy = p[1] - simplified[-1][1]
                    if dx * dx + dy * dy >= 0.00055 * 0.00055:
                        simplified.append(p)
                simplified.append(pts_uv[-1])
                if len(simplified) >= 2:
                    vector_rivers.append({"n": name, "r": rank, "p": simplified})

    rivers_json_path = OUT_DIR / "rivers.json"
    with open(rivers_json_path, "w", encoding="utf-8") as f:
        json.dump(vector_rivers, f, separators=(",", ":"))
    print(f"      Saved {rivers_json_path} ({len(vector_rivers)} segments, {rivers_json_path.stat().st_size / 1024:.0f} KB)")

    water_resized = water_img.resize((SIZE, SIZE), Image.Resampling.LANCZOS)
    return np.asarray(water_resized, dtype=np.float32) / 255.0


def build_biome_map(elev_m: np.ndarray, albedo: np.ndarray, freshwater: np.ndarray) -> np.ndarray:
    print("[4/5] Classifying real-Earth biomes (aridity, vegetation, climate, freshwater)...")
    # Latitude per row in degrees
    py = (np.arange(SIZE, dtype=np.float32) + 0.5) / SIZE
    lat_deg = np.degrees(np.arctan(np.sinh(np.pi * (1.0 - 2.0 * py))))
    abs_lat = np.abs(lat_deg)[:, None]  # (SIZE, 1)
    lat_grid = np.broadcast_to(lat_deg[:, None], (SIZE, SIZE))
    abs_lat_grid = np.broadcast_to(abs_lat, (SIZE, SIZE))

    r = albedo[..., 0]
    g = albedo[..., 1]
    b = albedo[..., 2]

    lum = 0.299 * r + 0.587 * g + 0.114 * b
    cmax = np.maximum(np.maximum(r, g), b)
    cmin = np.minimum(np.minimum(r, g), b)
    sat = np.where(cmax > 1e-4, (cmax - cmin) / np.maximum(cmax, 1e-4), 0.0)

    # 1) Polar Ice / Snow sheet detection from NASA Blue Marble (Greenland, Antarctica, Arctic glaciers)
    ice_from_color = np.clip((lum - 0.60) / 0.22, 0.0, 1.0) * np.clip((0.24 - sat) / 0.14, 0.0, 1.0)
    polar_boost = np.clip((abs_lat_grid - 58.0) / 14.0, 0.0, 1.0)
    # Antarctica is mostly ice sheet south of -63 deg; Greenland interior is bright white
    ice_mask = np.clip(ice_from_color * (0.35 + 0.65 * polar_boost) + np.clip((-lat_grid - 65.0) / 6.0, 0.0, 1.0) * 0.85, 0.0, 1.0)
    # High-mountain snow peaks (>4800m in tropics, >3200m in temperate) are handled dynamically by shader,
    # so keep ice_mask focused on real ice sheets & polar caps!
    ice_mask = np.where(abs_lat_grid < 54.0, ice_mask * 0.15, ice_mask)

    # 2) Aridity / Desertness index (Sahara, Arabia, Taklamakan, Gobi, Outback, Kalahari, Atacama, SW US)
    # In Blue Marble, deserts have R > G > B, warm tan/sand/ochre color, medium-high brightness, low greenness
    warmth = np.clip((r - b) * 3.2, 0.0, 1.0)
    red_over_green = np.clip((r - g + 0.015) * 6.5, 0.0, 1.0)
    sand_bright = np.clip((lum - 0.26) / 0.34, 0.0, 1.0)
    # Suppress desert classification at extreme high polar latitudes (tundra/ice isn't sand desert)
    lat_desert_gate = np.clip((56.0 - abs_lat_grid) / 10.0, 0.0, 1.0)
    aridity = np.clip(
        (0.50 * red_over_green + 0.35 * warmth + 0.30 * sand_bright - 0.15) * lat_desert_gate,
        0.0,
        1.0,
    )
    # Boost classic high-brightness sand seas (Sahara, Rub al Khali, Taklamakan, Outback)
    bright_sand = np.clip((r - 0.50) * 3.5, 0.0, 1.0) * np.clip((r - b - 0.10) * 4.5, 0.0, 1.0) * lat_desert_gate
    aridity = np.clip(np.maximum(aridity, 0.62 + 0.38 * bright_sand) * np.where(bright_sand > 0.05, 1.0, 0.0) + aridity * np.where(bright_sand <= 0.05, 1.0, 0.0), 0.0, 1.0)
    aridity = aridity * (1.0 - ice_mask)

    # 3) Vegetation density index (0 = barren/ice/sand, 0.45 = plains/grassland, 0.78 = forest/taiga, 1.0 = rainforest)
    # In Blue Marble, dense forests (Amazon, Congo, Siberia, S. China, Europe) are DARK GREEN (low lum, G > R*0.92, G > B)
    green_excess = np.clip((g - 0.5 * (r + b) + 0.04) * 5.2, 0.0, 1.0)
    dark_canopy = np.clip((0.40 - lum) / 0.26, 0.0, 1.0) * np.clip((g - b + 0.02) * 5.0, 0.0, 1.0)
    veg_raw = 0.52 * green_excess + 0.48 * dark_canopy
    # Smoothly map: arid areas have very low veg; lush dark areas have high veg; medium green areas are plains/meadows
    vegetation = np.clip(veg_raw * (1.0 - 0.88 * np.power(aridity, 1.3)) * (1.0 - ice_mask), 0.0, 1.0)
    # Boost equatorial rainforest (Amazon, Congo, SE Asia) when humid & dark green
    tropical_zone = np.clip((23.0 - abs_lat_grid) / 10.0, 0.0, 1.0)
    vegetation = np.clip(vegetation + 0.22 * tropical_zone * dark_canopy * (1.0 - aridity), 0.0, 1.0)
    # Dampen vegetation above 4400m (Tibetan plateau / high Andes are alpine steppe/rock, not lush forest!)
    high_alt_damp = np.clip((elev_m - 3600.0) / 1600.0, 0.0, 1.0)
    vegetation = vegetation * (1.0 - 0.75 * high_alt_damp)
    aridity = np.clip(aridity + 0.28 * high_alt_damp * (1.0 - ice_mask) * np.clip((48.0 - abs_lat_grid) / 15.0, 0.0, 1.0), 0.0, 1.0)

    # 4) Climate / Thermal index (0.0 = Polar Ice Sheet, 0.20 = Tundra, 0.42 = Boreal, 0.65 = Temperate, 0.95 = Tropical)
    base_temp = np.clip(1.0 - (abs_lat_grid / 74.0) ** 1.25, 0.08, 1.0)
    # Elevation lapse rate (~6.5°C per 1000m) cools plateaus slightly in climate channel
    elev_cool = np.clip(np.maximum(elev_m, 0.0) / 9500.0, 0.0, 0.45)
    climate = np.clip(base_temp - elev_cool * 0.45, 0.12, 1.0)
    # Polar ice sheets push climate into [0.0, 0.10]
    climate = climate * (1.0 - ice_mask) + 0.03 * ice_mask

    # Ocean pixels: zero out land channels cleanly (elevation <= 0 is water unless inland depression like Caspian/Dead Sea)
    # Note: Caspian Sea is at -28m and is in lakes geojson (freshwater > 0.5)!
    # Keep aridity/veg/climate smoothly diffused near coasts so bilinear interpolation across coastlines never turns black!
    biome_rgba = np.stack([
        np.clip(aridity * 255.0, 0, 255).astype(np.uint8),
        np.clip(vegetation * 255.0, 0, 255).astype(np.uint8),
        np.clip(climate * 255.0, 0, 255).astype(np.uint8),
        np.clip(freshwater * 255.0, 0, 255).astype(np.uint8),
    ], axis=-1)

    biome_img = Image.fromarray(biome_rgba, mode="RGBA")
    biome_path = OUT_DIR / "earth_biome.png"
    biome_img.save(biome_path, optimize=True)
    print(f"      Saved {biome_path} ({biome_path.stat().st_size / 1024:.0f} KB)")

    # Print diagnostic verification at famous real-world locations!
    test_points = [
        ("撒哈拉沙漠 (Sahara)", 10.0, 23.0),
        ("塔克拉玛干 (Taklamakan)", 83.0, 39.0),
        ("戈壁沙漠 (Gobi)", 105.0, 43.0),
        ("华北平原 (N China Plain)", 116.0, 36.5),
        ("四川盆地 (Sichuan Basin)", 105.0, 30.5),
        ("秦岭山脉 (Qinling)", 108.0, 33.8),
        ("喜马拉雅 (Himalayas)", 86.9, 28.0),
        ("青藏高原 (Tibetan Plateau)", 89.0, 33.0),
        ("河西走廊 (Hexi Corridor)", 100.4, 38.9),
        ("亚马孙雨林 (Amazon)", -62.0, -3.5),
        ("刚果雨林 (Congo)", 22.0, 0.5),
        ("西伯利亚泰加林 (Siberia)", 105.0, 61.0),
        ("欧洲平原 (European Plain)", 16.0, 52.0),
        ("阿尔卑斯山 (Alps)", 10.0, 46.6),
        ("澳大利亚内陆 (Outback)", 132.0, -24.0),
        ("格陵兰冰盖 (Greenland)", -42.0, 72.0),
    ]
    print("      Biome calibration check:")
    for name, lon, lat in test_points:
        u, v = lonlat_to_mercator_uv(lon, lat)
        px = min(SIZE - 1, max(0, int(u * SIZE)))
        py_i = min(SIZE - 1, max(0, int(v * SIZE)))
        print(
            f"        {name:26s} elev={elev_m[py_i, px]:7.0f}m  "
            f"arid={aridity[py_i, px]:.2f}  veg={vegetation[py_i, px]:.2f}  clim={climate[py_i, px]:.2f}"
        )

    return biome_rgba


def build_minimap(elev_m: np.ndarray, albedo: np.ndarray, freshwater: np.ndarray) -> None:
    print("[5/5] Generating stylized tactical minimap...")
    # Playable Mercator v range roughly [0.08, 0.88] -> ~lat +80° to -75°
    h_img = np.zeros((SIZE, SIZE, 3), dtype=np.float32)

    is_ocean = (elev_m <= 0.0) & (freshwater < 0.3)
    depth = np.clip(-elev_m / 5500.0, 0.0, 1.0)
    shelf = np.clip(1.0 - (-elev_m / 450.0), 0.0, 1.0)

    # Ocean colors: rich tactical navy + turquoise shelf
    ocean_r = 0.06 + 0.08 * shelf - 0.03 * depth
    ocean_g = 0.14 + 0.18 * shelf - 0.06 * depth
    ocean_b = 0.24 + 0.20 * shelf - 0.08 * depth

    # Subtle hillshade from DEM gradient
    gy, gx = np.gradient(np.maximum(elev_m, 0.0))
    shade = np.clip(1.0 + (-gx * 0.6 - gy * 0.6) / 1400.0, 0.62, 1.28)
    elev_tint = np.clip(elev_m / 6200.0, 0.0, 1.0)

    land_r = np.clip(albedo[..., 0] * 1.05 * shade + elev_tint * 0.20, 0.0, 1.0)
    land_g = np.clip(albedo[..., 1] * 1.05 * shade + elev_tint * 0.18, 0.0, 1.0)
    land_b = np.clip(albedo[..., 2] * 1.02 * shade + elev_tint * 0.20, 0.0, 1.0)

    h_img[..., 0] = np.where(is_ocean, ocean_r, land_r)
    h_img[..., 1] = np.where(is_ocean, ocean_g, land_g)
    h_img[..., 2] = np.where(is_ocean, ocean_b, land_b)

    # Blend lakes/rivers subtly
    fw = np.clip(freshwater * 0.85, 0.0, 1.0)
    h_img[..., 0] = h_img[..., 0] * (1.0 - fw) + 0.12 * fw
    h_img[..., 1] = h_img[..., 1] * (1.0 - fw) + 0.36 * fw
    h_img[..., 2] = h_img[..., 2] * (1.0 - fw) + 0.52 * fw

    mm = Image.fromarray(np.clip(h_img * 255.0, 0, 255).astype(np.uint8), mode="RGB")
    mm = mm.resize((512, 512), Image.Resampling.LANCZOS)
    mm_path = OUT_DIR / "minimap.jpg"
    mm.save(mm_path, quality=86, optimize=True)
    print(f"      Saved {mm_path} ({mm_path.stat().st_size / 1024:.0f} KB)")


def main() -> None:
    _, elev_m = build_dem()
    _, albedo = build_mercator_albedo()
    freshwater = build_freshwater_and_rivers()
    build_biome_map(elev_m, albedo, freshwater)
    build_minimap(elev_m, albedo, freshwater)
    print("All real-Earth assets built successfully in public/data/!")


if __name__ == "__main__":
    main()
