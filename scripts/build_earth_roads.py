#!/usr/bin/env python3
"""
Builds real-world global road network assets in public/data/ for Terra Strategia Phase 2:
  1. public/data/earth_roads.png (4096x4096 RGB Web Mercator, lossless PNG)
       - R channel: 大路 (Main Highway / Trunk Pass Road)
       - G channel: 小路 / 山间险道 (Mountain Trail / Secondary Highland Byway + historical flanking paths)
       - B channel: Mountain Ruggedness / Pass Mask (0 on flat open plains, 0.45-1.0 in hills/mountains/passes)
  2. public/data/roads_vec.bin (Compact quantized little-endian binary vector polylines)
       - Header: Uint32 magic 0x524F4144 ("ROAD"), Uint32 segmentCount
       - Per segment: Uint8 tier (1=战略大路 on plains, 2=山间小路/险道, 3=关隘主道/山中大路),
                      Uint16 numPoints, numPoints * (Uint16 u_q, Uint16 v_q)

Design rules:
  - Open plains stay clean & uncluttered (only top continental trunk highways as tier=1 with B=0,
    no local/secondary spiderweb clutter so dashed hex edges communicate plain interconnectivity).
  - Mountain ranges, hills, canyons, and passes showcase BOTH bold golden 大路 (tier=3, R+B)
    and dashed amber flanking 小路 (tier=2, G+B).
"""

from __future__ import annotations

import json
import math
import struct
import urllib.request
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
CACHE_DIR = ROOT / ".data_cache"
OUT_DIR = ROOT / "public" / "data"
CACHE_DIR.mkdir(parents=True, exist_ok=True)
OUT_DIR.mkdir(parents=True, exist_ok=True)

NE_ROADS_URL = (
    "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/"
    "geojson/ne_10m_roads.geojson"
)
ROADS_CACHE = CACHE_DIR / "ne_10m_roads.geojson"
DEM_PATH = OUT_DIR / "earth_dem.png"

OUT_SIZE = 4096
HI_SIZE = 8192  # 2x supersampled rasterization for crisp anti-aliased strokes
MAX_MERCATOR_LAT = 85.05112878
EARTH_CIRCUMFERENCE_M = 40075016.686

# Iconic mountain passes used to calibrate local pass ruggedness boost
ICONIC_PASS_POINTS: list[tuple[str, float, float, float]] = [
    # (name, lon, lat, boost_radius_deg)
    ("河西走廊", 100.45, 38.92, 0.65),
    ("嘉峪关", 98.22, 39.80, 0.55),
    ("玉门关", 93.86, 40.35, 0.55),
    ("潼关", 110.28, 34.55, 0.45),
    ("虎牢关", 113.17, 34.81, 0.35),
    ("剑门关", 105.56, 32.22, 0.45),
    ("大散关", 107.07, 34.28, 0.45),
    ("阳平关", 106.03, 33.14, 0.45),
    ("井陉关", 114.08, 38.03, 0.45),
    ("居庸关", 116.07, 40.29, 0.40),
    ("山海关", 119.75, 40.01, 0.40),
    ("开伯尔山口", 71.15, 34.09, 0.50),
    ("布伦纳山口", 11.51, 47.00, 0.50),
    ("圣哥达山口", 8.56, 46.56, 0.50),
    ("维列茨基山口", 23.17, 48.81, 0.45),
    ("达里尔峡谷", 44.63, 42.74, 0.50),
    ("扎格罗斯山口", 46.01, 34.43, 0.50),
    ("温泉关", 22.54, 38.79, 0.35),
]

# Curated iconic mountain pass MAIN arteries (tier=3, R+B) to guarantee continuous
# pass-throat connectivity where Natural Earth has minor gaps or offsets.
CURATED_PASS_MAIN_ROADS: list[tuple[str, list[tuple[float, float]]]] = [
    (
        "河西走廊-嘉峪关-玉门关丝路主干",
        [
            (103.83, 36.06),  # 兰州
            (102.86, 37.20),  # 乌鞘岭
            (102.64, 37.93),  # 武威
            (101.60, 38.45),  # 永昌
            (100.45, 38.92),  # 张掖
            (99.45, 39.38),   # 高台
            (98.50, 39.74),   # 酒泉
            (98.22, 39.80),   # 嘉峪关
            (97.04, 40.28),   # 玉门
            (95.78, 40.52),   # 瓜州
            (94.66, 40.14),   # 敦煌
            (93.86, 40.35),   # 玉门关
            (93.15, 40.55),   # 西域古道西延
        ],
    ),
    (
        "函谷关-潼关-渭南关中咽喉主道",
        [
            (111.20, 34.78),  # 三门峡
            (110.89, 34.63),  # 函谷关/灵宝
            (110.55, 34.57),  # 阌乡
            (110.28, 34.55),  # 潼关
            (110.09, 34.52),  # 华阴
            (109.76, 34.51),  # 华州
            (109.50, 34.50),  # 渭南
        ],
    ),
    (
        "剑门关-阳平关-汉中秦蜀金牛主道",
        [
            (107.02, 33.07),  # 汉中
            (106.66, 33.15),  # 勉县
            (106.28, 33.16),  # 宁强北
            (106.03, 33.14),  # 阳平关
            (106.25, 32.83),  # 宁强/七盘关
            (105.84, 32.44),  # 广元
            (105.68, 32.30),  # 昭化
            (105.56, 32.22),  # 剑门关
            (105.45, 32.04),  # 剑阁
            (105.18, 31.76),  # 梓潼
            (104.74, 31.47),  # 绵阳
        ],
    ),
    (
        "大散关陈仓主道",
        [
            (107.15, 34.36),  # 宝鸡
            (107.07, 34.28),  # 大散关
            (106.92, 34.08),  # 秦岭梁
            (106.52, 33.91),  # 凤县
            (106.15, 33.33),  # 略阳
            (106.03, 33.14),  # 阳平关
        ],
    ),
    (
        "虎牢关洛阳东咽喉",
        [
            (113.40, 34.79),  # 荥阳
            (113.17, 34.81),  # 虎牢关
            (112.97, 34.76),  # 巩义
            (112.74, 34.72),  # 偃师
            (112.45, 34.66),  # 洛阳
        ],
    ),
    (
        "井陉关太行主道",
        [
            (114.32, 38.07),  # 鹿泉
            (114.15, 38.03),  # 井陉
            (114.08, 38.03),  # 井陉关(土门/娘子关)
            (113.86, 37.96),  # 娘子关
            (113.58, 37.86),  # 阳泉
            (113.12, 37.89),  # 寿阳
        ],
    ),
    (
        "居庸关燕山主道",
        [
            (116.22, 40.22),  # 昌平南口
            (116.07, 40.29),  # 居庸关
            (116.01, 40.35),  # 八达岭
            (115.79, 40.40),  # 怀来
            (115.52, 40.41),  # 沙城
        ],
    ),
    (
        "山海关辽西走廊主道",
        [
            (119.52, 39.93),  # 秦皇岛
            (119.75, 40.01),  # 山海关
            (120.04, 40.18),  # 绥中
            (120.34, 40.34),  # 兴城
        ],
    ),
    (
        "布伦纳山口阿尔卑斯主干",
        [
            (11.39, 47.27),  # Innsbruck
            (11.46, 47.13),  # Matrei
            (11.51, 47.00),  # Brenner Pass
            (11.44, 46.89),  # Sterzing
            (11.65, 46.72),  # Brixen
            (11.35, 46.50),  # Bolzano
        ],
    ),
    (
        "圣哥达山口阿尔卑斯主干",
        [
            (8.64, 46.88),  # Altdorf
            (8.59, 46.63),  # Andermatt
            (8.56, 46.56),  # Gotthard Pass
            (8.61, 46.53),  # Airolo
            (8.80, 46.48),  # Faido
            (9.02, 46.19),  # Bellinzona
        ],
    ),
    (
        "维列茨基山口喀尔巴阡主干",
        [
            (22.72, 48.44),  # Mukachevo
            (22.99, 48.55),  # Svaliava
            (23.17, 48.81),  # Verecke Pass
            (23.45, 49.04),  # Skole
            (23.85, 49.26),  # Stryi
        ],
    ),
    (
        "开伯尔山口主干",
        [
            (70.45, 34.43),  # Jalalabad
            (70.87, 34.23),  # Torkham
            (71.15, 34.09),  # Khyber Pass
            (71.35, 34.00),  # Jamrud
            (71.56, 34.01),  # Peshawar
        ],
    ),
    (
        "达里尔峡谷格鲁吉亚军道",
        [
            (44.68, 43.02),  # Vladikavkaz
            (44.63, 42.74),  # Darial Gorge
            (44.64, 42.66),  # Stepantsminda
            (44.46, 42.50),  # Jvari Pass
            (44.69, 42.35),  # Pasanauri
            (44.78, 41.84),  # Mtskheta
        ],
    ),
    (
        "扎格罗斯帕伊塔克山口主干",
        [
            (45.40, 34.34),  # Khanaqin
            (45.86, 34.46),  # Sarpol-e Zahab
            (46.01, 34.43),  # Paitaq / Zagros Pass
            (46.25, 34.27),  # Kerend
            (46.53, 34.11),  # Eslamabad
            (47.07, 34.31),  # Kermanshah
        ],
    ),
]

# Curated historical flanking MOUNTAIN TRAILS (tier=2, G+B) so every major mountain
# system visibly offers both bold main pass arteries (大路) and flanking small trails (小路).
CURATED_FLANKING_TRAILS: list[tuple[str, list[tuple[float, float]]]] = [
    (
        "阴平道 (邓艾偷渡蜀道小路)",
        [
            (104.68, 32.94),  # 文县
            (104.76, 32.72),  # 碧口/阴平桥
            (104.88, 32.55),  # 摩天岭
            (105.05, 32.42),  # 唐家河/青溪
            (105.18, 32.24),  # 青川
            (104.96, 31.98),  # 平武南/江油关
            (104.74, 31.78),  # 江油
        ],
    ),
    (
        "子午谷 (秦岭险道)",
        [
            (108.90, 34.04),  # 子午镇
            (108.78, 33.80),  # 子午峪
            (108.55, 33.55),  # 秦岭分水岭
            (108.31, 33.31),  # 宁陕
            (108.15, 33.05),  # 石泉
            (107.75, 33.18),  # 西乡/洋县
            (107.30, 33.15),  # 城固
        ],
    ),
    (
        "褒斜道 (秦岭栈道小路)",
        [
            (107.74, 34.22),  # 斜谷口(眉县)
            (107.52, 34.03),  # 桃川
            (107.31, 33.90),  # 太白
            (107.12, 33.72),  # 江口
            (106.94, 33.55),  # 留坝
            (106.92, 33.30),  # 褒谷
            (107.02, 33.08),  # 汉中
        ],
    ),
    (
        "傥骆道 (秦岭中路小道)",
        [
            (108.21, 34.12),  # 周至骆谷
            (108.10, 33.90),  # 老县城
            (107.98, 33.65),  # 佛坪
            (107.82, 33.42),  # 华阳
            (107.55, 33.22),  # 洋县傥谷
        ],
    ),
    (
        "武关古道 (秦楚险道)",
        [
            (109.32, 34.15),  # 蓝田
            (109.65, 33.95),  # 牧护关
            (109.94, 33.86),  # 商洛
            (110.33, 33.69),  # 丹凤
            (110.65, 33.66),  # 武关
            (111.05, 33.52),  # 商南
            (111.48, 33.30),  # 西峡
        ],
    ),
    (
        "太行八陉-轵关陉",
        [
            (112.58, 35.08),  # 济源
            (112.22, 35.14),  # 邵原
            (111.82, 35.24),  # 垣曲
        ],
    ),
    (
        "太行八陉-太行陉/白陉",
        [
            (112.94, 35.09),  # 沁阳
            (112.88, 35.30),  # 天井关
            (112.85, 35.50),  # 晋城
            (113.05, 35.80),  # 高平
            (113.11, 36.19),  # 长治
        ],
    ),
    (
        "太行八陉-滏口陉",
        [
            (114.22, 36.44),  # 峰峰/磁县
            (113.95, 36.50),  # 涉县东
            (113.68, 36.56),  # 涉县
            (113.38, 36.52),  # 黎城
            (113.12, 36.22),  # 长治
        ],
    ),
    (
        "太行八陉-飞狐陉/蒲阴陉",
        [
            (114.57, 39.84),  # 蔚县
            (114.68, 39.55),  # 飞狐峪
            (114.70, 39.35),  # 涞源
            (115.05, 39.40),  # 紫荆关
            (115.49, 39.35),  # 易县
        ],
    ),
    (
        "祁连扁都口古道 (霍去病/丝路南翼小道)",
        [
            (100.82, 38.43),  # 民乐
            (100.92, 38.20),  # 扁都口
            (100.96, 37.98),  # 峨堡
            (101.25, 37.72),  # 祁连山谷
            (101.62, 37.38),  # 门源
            (101.78, 36.63),  # 西宁
        ],
    ),
    (
        "阿尔卑斯-大圣伯纳德山口小道",
        [
            (7.07, 46.10),  # Martigny
            (7.17, 45.87),  # Great St. Bernard Pass
            (7.32, 45.74),  # Aosta
        ],
    ),
    (
        "阿尔卑斯-辛普朗山口小道",
        [
            (7.99, 46.31),  # Brig
            (8.03, 46.25),  # Simplon Pass
            (8.29, 46.12),  # Domodossola
        ],
    ),
    (
        "阿尔卑斯-斯泰尔维奥山口小道",
        [
            (10.37, 46.47),  # Bormio
            (10.45, 46.53),  # Stelvio Pass
            (10.59, 46.62),  # Prato
        ],
    ),
    (
        "阿尔卑斯-蒙塞尼山道",
        [
            (6.67, 45.20),  # Modane
            (6.90, 45.26),  # Mont Cenis Pass
            (7.05, 45.14),  # Susa
        ],
    ),
    (
        "喀尔巴阡-亚布卢尼察小道",
        [
            (24.20, 48.05),  # Rakhiv
            (24.44, 48.31),  # Yablunytsia Pass
            (24.55, 48.45),  # Yaremche
        ],
    ),
    (
        "高加索-马米松山口小道",
        [
            (44.22, 43.04),  # Alagir
            (43.80, 42.70),  # Mamison Pass
            (43.44, 42.58),  # Oni
        ],
    ),
    (
        "兴都库什-萨朗山道",
        [
            (69.17, 35.01),  # Charikar
            (69.04, 35.31),  # Salang Pass
            (68.71, 36.13),  # Baghlan
        ],
    ),
    (
        "扎格罗斯-波斯门古道",
        [
            (51.59, 30.67),  # Yasuj
            (51.30, 30.72),  # Persian Gates (Tang-e Meyran)
            (50.80, 30.65),  # Basht
            (50.24, 30.60),  # Behbahan
        ],
    ),
]


def ensure_roads_geojson() -> dict:
    if not ROADS_CACHE.exists() or ROADS_CACHE.stat().st_size == 0:
        print(f"Downloading {NE_ROADS_URL} ...")
        req = urllib.request.Request(
            NE_ROADS_URL, headers={"User-Agent": "TerraStrategia-RoadBuilder/2.0"}
        )
        with urllib.request.urlopen(req, timeout=90) as resp:
            ROADS_CACHE.write_bytes(resp.read())
    print(f"Loaded {ROADS_CACHE.name} ({ROADS_CACHE.stat().st_size / 1e6:.2f} MB)")
    return json.loads(ROADS_CACHE.read_bytes())


def lonlat_to_uv(lon_deg: float, lat_deg: float) -> tuple[float, float]:
    lat_c = max(-MAX_MERCATOR_LAT, min(MAX_MERCATOR_LAT, lat_deg))
    u = ((lon_deg + 180.0) / 360.0) % 1.0
    lat_rad = math.radians(lat_c)
    v = (1.0 - math.log(math.tan(lat_rad) + 1.0 / math.cos(lat_rad)) / math.pi) * 0.5
    return u, max(0.0, min(1.0, v))


def local_relief_2d(arr: np.ndarray, radius: int) -> np.ndarray:
    """Fast local (max - min) elevation relief with horizontal wrap & vertical edge pad."""
    h, w = arr.shape
    padded = np.pad(arr, ((radius, radius), (0, 0)), mode="edge")
    padded = np.pad(padded, ((0, 0), (radius, radius)), mode="wrap")
    mx = np.full((h, w), -1e9, dtype=np.float32)
    mn = np.full((h, w), 1e9, dtype=np.float32)
    for dy in range(-radius, radius + 1):
        y0 = radius + dy
        for dx in range(-radius, radius + 1):
            x0 = radius + dx
            sl = padded[y0 : y0 + h, x0 : x0 + w]
            mx = np.maximum(mx, sl)
            mn = np.minimum(mn, sl)
    return mx - mn


def compute_ruggedness_field() -> tuple[np.ndarray, np.ndarray]:
    """
    Computes continuous mountain/hill/pass ruggedness field [0, 1] from earth_dem.png (2048x2048).
    Returns:
      - rugged_2048: float32 (2048, 2048) in [0, 1]
      - rugged_4096: float32 (4096, 4096) in [0, 1]
    Calibrated so every major flat open plain scores 0.00 and mountain ranges / passes score 0.50-1.00.
    """
    print("[1/4] Computing mountain/pass ruggedness field from earth_dem.png ...")
    dem_img = Image.open(DEM_PATH).convert("RGB")
    arr = np.asarray(dem_img, dtype=np.float32)
    elev_m = (arr[..., 0] * 256.0 + arr[..., 1] + arr[..., 2] / 256.0) - 32768.0
    h, w = elev_m.shape
    land = np.maximum(elev_m, 0.0)

    py = (np.arange(h, dtype=np.float32) + 0.5) / h
    lat_rad = np.arctan(np.sinh(np.pi * (1.0 - 2.0 * py)))
    cos_lat = np.maximum(0.08, np.cos(lat_rad))
    m_per_px = (EARTH_CIRCUMFERENCE_M * cos_lat / w)[:, None]

    # Wrapped horizontal gradient + vertical gradient
    gx = (np.roll(land, -1, axis=1) - np.roll(land, 1, axis=1)) * 0.5
    gy = np.gradient(land, axis=0)
    slope_deg = np.degrees(np.arctan(np.hypot(gx, gy) / m_per_px))

    # 3x3 (~45 km) local relief keeps basin floors (Chengdu, Xi'an, Po Valley, North China Plain)
    # pristine (0.00) while sharply isolating mountain walls, ridges, and passes.
    rel3 = local_relief_2d(land, 1)

    rel_score = np.clip((rel3 - 260.0) / 480.0, 0.0, 1.0)
    slope_score = np.clip((slope_deg - 0.34) / 1.05, 0.0, 1.0)
    elev_score = np.clip((land - 1050.0) / 1200.0, 0.0, 1.0) * np.clip(
        (rel3 - 100.0) / 220.0, 0.0, 1.0
    )
    rugged = np.clip(np.maximum(np.maximum(rel_score, slope_score), elev_score), 0.0, 1.0)

    # Localized soft Gaussian boost around iconic narrow passes (e.g., Shanhaiguan, Jianmen, Yumenguan)
    yy, xx = np.ogrid[:h, :w]
    for _, lon, lat, r_deg in ICONIC_PASS_POINTS:
        u, v = lonlat_to_uv(lon, lat)
        cx = u * w
        cy = v * h
        rad_px = max(2.5, (r_deg / 360.0) * w)
        x0 = max(0, int(cx - rad_px * 2.0))
        x1 = min(w, int(cx + rad_px * 2.0) + 1)
        y0 = max(0, int(cy - rad_px * 2.0))
        y1 = min(h, int(cy + rad_px * 2.0) + 1)
        dx = xx[0, x0:x1] - cx
        dy = yy[y0:y1, 0] - cy
        d2 = (dx[None, :] ** 2 + dy[:, None] ** 2) / (rad_px * rad_px)
        boost = 0.88 * np.exp(-0.5 * d2)
        rugged[y0:y1, x0:x1] = np.maximum(rugged[y0:y1, x0:x1], boost)

    # Slight smoothing so foothill transitions are clean without leaking onto basin floors
    rugged_img = Image.fromarray(np.clip(rugged * 255.0, 0, 255).astype(np.uint8))
    rugged_smooth = rugged_img.filter(ImageFilter.GaussianBlur(radius=0.6))
    rugged_2048 = np.asarray(rugged_smooth, dtype=np.float32) / 255.0
    rugged_4096 = (
        np.asarray(
            rugged_smooth.resize((OUT_SIZE, OUT_SIZE), Image.Resampling.BILINEAR),
            dtype=np.float32,
        )
        / 255.0
    )
    return rugged_2048, rugged_4096


def split_antimeridian(coords: list[list[float]]) -> list[list[tuple[float, float]]]:
    """Splits a lon/lat polyline into UV runs whenever longitude jumps across +-180 deg."""
    if len(coords) < 2:
        return []
    runs: list[list[tuple[float, float]]] = []
    cur: list[tuple[float, float]] = []
    prev_lon: float | None = None
    for pt in coords:
        lon, lat = float(pt[0]), float(pt[1])
        if abs(lat) > 84.8:
            if len(cur) >= 2:
                runs.append(cur)
            cur = []
            prev_lon = None
            continue
        if prev_lon is not None and abs(lon - prev_lon) > 180.0:
            if len(cur) >= 2:
                runs.append(cur)
            cur = []
        cur.append(lonlat_to_uv(lon, lat))
        prev_lon = lon
    if len(cur) >= 2:
        runs.append(cur)
    return runs


def subdivide_uv(pts: list[tuple[float, float]], max_step: float = 0.0014) -> list[tuple[float, float]]:
    """Subdivides long UV segments so mountain ruggedness transitions are sampled accurately."""
    out = [pts[0]]
    for i in range(1, len(pts)):
        x0, y0 = pts[i - 1]
        x1, y1 = pts[i]
        d = math.hypot(x1 - x0, y1 - y0)
        if d > max_step:
            n = int(math.ceil(d / max_step))
            for k in range(1, n):
                t = k / n
                out.append((x0 + (x1 - x0) * t, y0 + (y1 - y0) * t))
        out.append((x1, y1))
    return out


def douglas_peucker(pts: list[tuple[float, float]], eps: float) -> list[tuple[float, float]]:
    """Iterative Douglas-Peucker polyline simplification in UV space."""
    n = len(pts)
    if n <= 2:
        return pts
    eps_sq = eps * eps
    keep = [False] * n
    keep[0] = True
    keep[-1] = True
    stack = [(0, n - 1)]
    while stack:
        i0, i1 = stack.pop()
        if i1 <= i0 + 1:
            continue
        x0, y0 = pts[i0]
        x1, y1 = pts[i1]
        dx = x1 - x0
        dy = y1 - y0
        len_sq = dx * dx + dy * dy
        max_d2 = -1.0
        max_idx = -1
        for i in range(i0 + 1, i1):
            px, py = pts[i]
            if len_sq <= 1e-18:
                d2 = (px - x0) ** 2 + (py - y0) ** 2
            else:
                t = ((px - x0) * dx + (py - y0) * dy) / len_sq
                if t < 0.0:
                    qx, qy = x0, y0
                elif t > 1.0:
                    qx, qy = x1, y1
                else:
                    qx, qy = x0 + t * dx, y0 + t * dy
                d2 = (px - qx) ** 2 + (py - qy) ** 2
            if d2 > max_d2:
                max_d2 = d2
                max_idx = i
        if max_d2 > eps_sq and max_idx >= 0:
            keep[max_idx] = True
            stack.append((i0, max_idx))
            stack.append((max_idx, i1))
    return [pts[i] for i in range(n) if keep[i]]


def sample_rugged_polyline(
    pts: list[tuple[float, float]], rugged_2048: np.ndarray
) -> list[float]:
    h, w = rugged_2048.shape
    vals: list[float] = []
    for u, v in pts:
        ix = int(u * w) % w
        iy = max(0, min(h - 1, int(v * h)))
        vals.append(float(rugged_2048[iy, ix]))
    if len(vals) >= 3:
        smoothed = [vals[0]]
        for i in range(1, len(vals) - 1):
            smoothed.append(0.25 * vals[i - 1] + 0.50 * vals[i] + 0.25 * vals[i + 1])
        smoothed.append(vals[-1])
        return smoothed
    return vals


def split_by_ruggedness(
    pts: list[tuple[float, float]],
    rvals: list[float],
    thresh: float = 0.20,
) -> list[tuple[bool, list[tuple[float, float]]]]:
    """
    Splits a polyline into contiguous (is_mountain, sub_pts) runs with 1-vertex overlap
    so roads stay seamlessly connected across plain<->mountain boundaries.
    """
    if len(pts) < 2:
        return []
    flags = [r >= thresh for r in rvals]
    # Remove single-vertex flicker inside a run
    if len(flags) >= 3:
        for i in range(1, len(flags) - 1):
            if flags[i - 1] == flags[i + 1] and flags[i] != flags[i - 1]:
                flags[i] = flags[i - 1]

    runs: list[tuple[bool, list[tuple[float, float]]]] = []
    cur_flag = flags[0]
    cur_pts = [pts[0]]
    for i in range(1, len(pts)):
        cur_pts.append(pts[i])
        if flags[i] != cur_flag:
            if len(cur_pts) >= 2:
                runs.append((cur_flag, cur_pts))
            cur_flag = flags[i]
            cur_pts = [pts[i]]
    if len(cur_pts) >= 2:
        runs.append((cur_flag, cur_pts))
    return runs


def uv_to_px_hi(pts: list[tuple[float, float]]) -> list[tuple[float, float]]:
    return [(u * HI_SIZE, v * HI_SIZE) for u, v in pts]


def uv_to_px_out(pts: list[tuple[float, float]]) -> list[tuple[float, float]]:
    return [(u * OUT_SIZE, v * OUT_SIZE) for u, v in pts]


def smoothstep(edge0: float, edge1: float, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - edge0) / (edge1 - edge0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def build_roads() -> None:
    gj = ensure_roads_geojson()
    rugged_2048, rugged_4096 = compute_ruggedness_field()

    print("[2/4] Classifying global roads (大路 / 山间小路 / 平原干道) & rasterizing at 8192px ...")
    img_r_hi = Image.new("L", (HI_SIZE, HI_SIZE), 0)
    img_g_hi = Image.new("L", (HI_SIZE, HI_SIZE), 0)
    draw_r = ImageDraw.Draw(img_r_hi)
    draw_g = ImageDraw.Draw(img_g_hi)

    # Extra ruggedness boost canvas for curated iconic pass roads & historical mountain trails
    img_boost_out = Image.new("L", (OUT_SIZE, OUT_SIZE), 0)
    draw_boost = ImageDraw.Draw(img_boost_out)

    # Vector segments: list of (tier, [(u, v), ...])
    #   tier 1 = 战略大路 (clean continental trunk highways on flat/gentle plains)
    #   tier 2 = 山间小路 / 险道 (secondary highland roads & historical flanking trails in rugged terrain)
    #   tier 3 = 关隘主道 / 山中大路 (main highways cutting through hills/mountains/passes)
    vec_segments: list[tuple[int, list[tuple[float, float]]]] = []

    skipped_ferry = 0
    skipped_plain_sub = 0
    raw_lines = 0

    for feat in gj.get("features", []):
        props = feat.get("properties") or {}
        rtype = str(props.get("type") or "")
        fcla = str(props.get("featurecla") or "")
        if "ferry" in rtype.lower() or "ferry" in fcla.lower():
            skipped_ferry += 1
            continue

        geom = feat.get("geometry")
        if not geom:
            continue
        gtype = geom.get("type")
        coords = geom.get("coordinates") or []
        if gtype == "LineString":
            lines = [coords]
        elif gtype == "MultiLineString":
            lines = coords
        else:
            continue

        sr = props.get("scalerank")
        sr = int(sr) if sr is not None else 9
        exp = int(props.get("expressway") or 0)

        # 大路 (Main Highway / Trunk Pass Road):
        is_main = (
            rtype in ("Major Highway", "Beltway", "Bypass")
            or exp == 1
            or (sr <= 5 and rtype != "Track")
        )
        # On flat open plains, keep ONLY premier continental trunk highways (sr <= 3)
        # so open plains stay pristine & uncluttered (dashed hex edges show plain passability).
        is_plain_trunk = sr <= 3 and rtype != "Track"

        for raw_ln in lines:
            if len(raw_ln) < 2:
                continue
            raw_lines += 1
            for uv_run in split_antimeridian(raw_ln):
                sub_pts = subdivide_uv(uv_run, max_step=0.0014)
                rvals = sample_rugged_polyline(sub_pts, rugged_2048)
                split_runs = split_by_ruggedness(sub_pts, rvals, thresh=0.22)

                for is_mtn, seg_pts in split_runs:
                    if is_mtn:
                        if is_main:
                            # 山中大路 / 关隘主道 (R channel bold + tier 3)
                            draw_r.line(uv_to_px_hi(seg_pts), fill=255, width=6, joint="curve")
                            simp = douglas_peucker(seg_pts, eps=0.000035)
                            if len(simp) >= 2:
                                vec_segments.append((3, simp))
                        else:
                            # 山间小路 / 险道 (G channel crisp + tier 2)
                            draw_g.line(uv_to_px_hi(seg_pts), fill=240, width=4, joint="curve")
                            simp = douglas_peucker(seg_pts, eps=0.000045)
                            if len(simp) >= 2:
                                vec_segments.append((2, simp))
                    else:
                        if is_plain_trunk:
                            # Clean premier continental trunk artery on open plain (R channel subtle + tier 1, B=0)
                            draw_r.line(uv_to_px_hi(seg_pts), fill=195, width=3, joint="curve")
                            simp = douglas_peucker(seg_pts, eps=0.00010)
                            if len(simp) >= 2:
                                vec_segments.append((1, simp))
                        else:
                            skipped_plain_sub += 1

    # Add curated iconic pass MAIN arteries (tier=3, R+B)
    for _, lonlat_pts in CURATED_PASS_MAIN_ROADS:
        uv_pts = [lonlat_to_uv(lon, lat) for lon, lat in lonlat_pts]
        draw_r.line(uv_to_px_hi(uv_pts), fill=255, width=7, joint="curve")
        draw_boost.line(uv_to_px_out(uv_pts), fill=235, width=6, joint="curve")
        vec_segments.append((3, uv_pts))

    # Add curated historical flanking MOUNTAIN TRAILS (tier=2, G+B)
    for _, lonlat_pts in CURATED_FLANKING_TRAILS:
        uv_pts = [lonlat_to_uv(lon, lat) for lon, lat in lonlat_pts]
        draw_g.line(uv_to_px_hi(uv_pts), fill=250, width=5, joint="curve")
        draw_boost.line(uv_to_px_out(uv_pts), fill=215, width=5, joint="curve")
        vec_segments.append((2, uv_pts))

    print(
        f"      Processed {raw_lines} Natural Earth lines (skipped {skipped_ferry} ferries, "
        f"{skipped_plain_sub} flat-plain local segments to keep plains clean)"
    )

    # [3/4] Downsample R & G to 4096x4096 and compose RGB earth_roads.png
    print("[3/4] Compositing anti-aliased 4096x4096 public/data/earth_roads.png ...")
    r_4096 = (
        np.asarray(img_r_hi.resize((OUT_SIZE, OUT_SIZE), Image.Resampling.LANCZOS), dtype=np.float32)
        / 255.0
    )
    g_4096 = (
        np.asarray(img_g_hi.resize((OUT_SIZE, OUT_SIZE), Image.Resampling.LANCZOS), dtype=np.float32)
        / 255.0
    )
    boost_4096 = np.asarray(img_boost_out, dtype=np.float32) / 255.0
    rugged_final = np.maximum(rugged_4096, boost_4096)

    # Suppress tiny Lanczos ringing noise (< 0.02) for crisp edges & tight PNG compression
    r_clean = np.where(r_4096 > 0.025, np.clip(r_4096 * 1.15, 0.0, 1.0), 0.0)
    g_clean = np.where(g_4096 > 0.025, np.clip(g_4096 * 1.15, 0.0, 1.0), 0.0)

    # B channel = mountain/pass ruggedness mask strictly on road pixels:
    #   0 on flat open plains (rugged <= 0.18), 0.45-1.0 in hills/mountains/passes!
    any_road = np.maximum(r_clean, g_clean)
    road_support = np.clip(any_road * 1.45, 0.0, 1.0)
    mtn_weight = smoothstep(0.18, 0.54, rugged_final)
    b_clean = np.where(any_road > 0.025, road_support * mtn_weight, 0.0)

    rgb = np.stack(
        [
            np.clip(r_clean * 255.0, 0, 255).astype(np.uint8),
            np.clip(g_clean * 255.0, 0, 255).astype(np.uint8),
            np.clip(b_clean * 255.0, 0, 255).astype(np.uint8),
        ],
        axis=-1,
    )
    roads_png_path = OUT_DIR / "earth_roads.png"
    Image.fromarray(rgb).save(roads_png_path, optimize=True)
    print(
        f"      Saved {roads_png_path} ({roads_png_path.stat().st_size / 1e6:.2f} MB, "
        f"{OUT_SIZE}x{OUT_SIZE} RGB)"
    )

    # [4/4] Write compact little-endian binary vector polylines: public/data/roads_vec.bin
    print("[4/4] Writing compact quantized binary public/data/roads_vec.bin ...")
    # Sort segments by tier (1 -> 2 -> 3) for cache-friendly tier batching on GPU
    vec_segments.sort(key=lambda item: item[0])

    tier_counts = {1: 0, 2: 0, 3: 0}
    tier_pts = {1: 0, 2: 0, 3: 0}

    buf = bytearray()
    buf += struct.pack("<II", 0x524F4144, len(vec_segments))
    for tier, pts in vec_segments:
        n_pts = min(len(pts), 65535)
        tier_counts[tier] += 1
        tier_pts[tier] += n_pts
        buf += struct.pack("<BH", tier, n_pts)
        for u, v in pts[:n_pts]:
            uq = max(0, min(65535, int(round(u * 65535.0))))
            vq = max(0, min(65535, int(round(v * 65535.0))))
            buf += struct.pack("<HH", uq, vq)

    vec_bin_path = OUT_DIR / "roads_vec.bin"
    vec_bin_path.write_bytes(buf)
    print(
        f"      Saved {vec_bin_path} ({vec_bin_path.stat().st_size / 1e6:.2f} MB, "
        f"{len(vec_segments)} segments)"
    )
    print(
        f"      Tier breakdown: "
        f"tier1(平原战略大路)={tier_counts[1]} ({tier_pts[1]} pts) | "
        f"tier2(山间小路)={tier_counts[2]} ({tier_pts[2]} pts) | "
        f"tier3(关隘山中大路)={tier_counts[3]} ({tier_pts[3]} pts)"
    )

    # Verification round-trip + regional coverage check
    verify_outputs(roads_png_path, vec_bin_path, rgb, vec_segments)


def verify_outputs(
    png_path: Path,
    bin_path: Path,
    rgb: np.ndarray,
    vec_segments: list[tuple[int, list[tuple[float, float]]]],
) -> None:
    print("\n=== Verification: Binary Header & Global Coverage Checks ===")
    raw = bin_path.read_bytes()
    magic, count = struct.unpack_from("<II", raw, 0)
    assert magic == 0x524F4144, f"Bad magic: {hex(magic)}"
    assert count == len(vec_segments), f"Count mismatch: {count} vs {len(vec_segments)}"
    offset = 8
    for _ in range(count):
        tier, n_pts = struct.unpack_from("<BH", raw, offset)
        assert tier in (1, 2, 3) and n_pts >= 2
        offset += 3 + n_pts * 4
    assert offset == len(raw), f"Byte length mismatch: {offset} vs {len(raw)}"
    print(f"  Binary decode OK: magic=0x{magic:08X} ('ROAD'), segments={count}, bytes={len(raw):,}")

    # Pre-index segment bounding boxes in UV for fast regional vector checks
    seg_uv_pts: list[tuple[int, float, float, float, float, list[tuple[float, float]]]] = []
    for tier, pts in vec_segments:
        us = [p[0] for p in pts]
        vs = [p[1] for p in pts]
        seg_uv_pts.append((tier, min(us), max(us), min(vs), max(vs), pts))

    def check_spot(name: str, lon: float, lat: float, radius_px: int = 8) -> None:
        u, v = lonlat_to_uv(lon, lat)
        cx = int(u * OUT_SIZE) % OUT_SIZE
        cy = max(0, min(OUT_SIZE - 1, int(v * OUT_SIZE)))
        x0 = max(0, cx - radius_px)
        x1 = min(OUT_SIZE, cx + radius_px + 1)
        y0 = max(0, cy - radius_px)
        y1 = min(OUT_SIZE, cy + radius_px + 1)
        patch = rgb[y0:y1, x0:x1]
        r_max = int(patch[..., 0].max())
        g_max = int(patch[..., 1].max())
        b_max = int(patch[..., 2].max())
        r_mean = float(patch[..., 0].mean())
        g_mean = float(patch[..., 1].mean())

        du = radius_px / OUT_SIZE
        t_hits = {1: 0, 2: 0, 3: 0}
        for tier, u0, u1, v0, v1, pts in seg_uv_pts:
            if u0 - du <= u <= u1 + du and v0 - du <= v <= v1 + du:
                if any(abs(pu - u) <= du and abs(pv - v) <= du for pu, pv in pts):
                    t_hits[tier] += 1
        print(
            f"  {name:20s}  PNG max(R={r_max:3d}, G={g_max:3d}, B={b_max:3d}) "
            f"mean(R={r_mean:4.1f}, G={g_mean:4.1f})  "
            f"vec[T1={t_hits[1]:2d}, T2={t_hits[2]:2d}, T3={t_hits[3]:2d}]"
        )

    print("  -- Open Plains (expect clean plain: B=0, G=0, T2=0, sparse T1 only) --")
    for spot in [
        ("华北平原(衡水)", 115.67, 37.74),
        ("四川盆地(成都)", 104.07, 30.67),
        ("四川盆地(南充)", 106.08, 30.80),
        ("关中平原(西安)", 108.94, 34.26),
        ("波河平原(米兰)", 9.19, 45.46),
        ("欧洲平原(波兹南)", 16.93, 52.41),
        ("东欧平原(沃罗涅日)", 39.20, 51.67),
        ("美洲大平原(堪萨斯)", -98.00, 38.50),
        ("恒河平原(勒克瑙)", 80.95, 26.85),
    ]:
        check_spot(*spot, radius_px=5)

    print("  -- Mountain Passes & Trails (expect strong R+B/T3 大路 & G+B/T2 小路) --")
    for spot in [
        ("潼关", 110.28, 34.55),
        ("虎牢关", 113.17, 34.81),
        ("剑门关", 105.56, 32.22),
        ("阴平道(摩天岭)", 104.88, 32.55),
        ("子午谷(秦岭)", 108.55, 33.55),
        ("大散关", 107.07, 34.28),
        ("阳平关", 106.03, 33.14),
        ("河西走廊(张掖)", 100.45, 38.92),
        ("嘉峪关", 98.22, 39.80),
        ("玉门关", 93.86, 40.35),
        ("井陉关(太行)", 114.08, 38.03),
        ("居庸关", 116.07, 40.29),
        ("山海关", 119.75, 40.01),
        ("布伦纳山口(阿尔卑斯)", 11.51, 47.00),
        ("圣哥达山口(阿尔卑斯)", 8.56, 46.56),
        ("维列茨基山口", 23.17, 48.81),
        ("开伯尔山口", 71.15, 34.09),
        ("达里尔峡谷(高加索)", 44.63, 42.74),
        ("扎格罗斯山口", 46.01, 34.43),
        ("温泉关", 22.54, 38.79),
    ]:
        check_spot(*spot, radius_px=8)


if __name__ == "__main__":
    build_roads()
