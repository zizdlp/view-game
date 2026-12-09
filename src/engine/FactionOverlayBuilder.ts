import * as THREE from 'three';
import { FACTIONS_1400, FACTION_BY_NUM } from '../data/factions1400';
import type { Faction1400 } from '../types/faction';
import { clamp, lonLatToMercatorUV } from './geo';

const MASK_SIZE = 2048;
const PALETTE_SIZE = 64;

// Chamfer (2, 3) quasi-Euclidean inner distance transform parameters:
//   d = 2  -> 1.0 px inside border (sharp frontier core)
//   d = 3  -> 1.5 px diagonal border corner
//   d = 4  -> 2.0 px soft frontier shoulder
//   d = 16 -> 8.0 px (inner glow decays smoothly to 0 across 7 px inward)
const CHAMFER_ORTHO = 2;
const CHAMFER_DIAG = 3;
const MAX_CHAMFER = 16;

const GLOW_LUT = new Uint8Array(MAX_CHAMFER + 1);
const BORDER_LUT = new Uint8Array(MAX_CHAMFER + 1);

for (let d = CHAMFER_ORTHO; d <= MAX_CHAMFER; d++) {
  const t = (MAX_CHAMFER - d) / (MAX_CHAMFER - CHAMFER_ORTHO);
  GLOW_LUT[d] = Math.round(255 * Math.pow(t, 1.35));
}
BORDER_LUT[2] = 255;
BORDER_LUT[3] = 185;
BORDER_LUT[4] = 120;

export interface FactionOverlayAssets {
  maskTexture: THREE.DataTexture;    // 2048x2048 RGBA, flipY=false, NearestFilter, NoColorSpace:
                                     //   R = numericId (0..60)
                                     //   G = soft inner border-band glow (0..255, thick ~6-8px inside every land frontier — EU4/CK3 look!)
                                     //   B = crisp 1-2px frontier border outline (0..255)
                                     //   A = 255 if inside any faction, 0 if unaligned
  paletteTexture: THREE.DataTexture; // 64x1 RGBA, NearestFilter, NoColorSpace: RGB = heraldic color per numericId!
  sampleFactionAtLonLat(lon: number, lat: number): Faction1400 | null;
  dispose(): void;
}

function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.startsWith('#') ? hex.slice(1) : hex;
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    return [r & 0xff, g & 0xff, b & 0xff];
  }
  const num = parseInt(clean.slice(0, 6), 16);
  if (Number.isNaN(num)) return [180, 150, 96];
  return [(num >> 16) & 0xff, (num >> 8) & 0xff, num & 0xff];
}

/**
 * Exact half-open scanline polygon rasterizer directly into `idGrid` (`Uint8Array`).
 * Produces 100% crisp integer faction IDs with ZERO anti-aliasing corruption.
 */
function rasterizeRingToGrid(
  ring: Array<[number, number]>,
  numericId: number,
  idGrid: Uint8Array,
  scratchX: Float64Array,
  scratchY: Float64Array,
  intersections: Float64Array,
): { minY: number; maxY: number } {
  const n = ring.length;
  if (n < 3) {
    return { minY: MASK_SIZE, maxY: -1 };
  }

  let minY = MASK_SIZE;
  let maxY = -1;

  for (let i = 0; i < n; i++) {
    const [lon, lat] = ring[i];
    const { u, v } = lonLatToMercatorUV(lon, lat);
    const px = u * MASK_SIZE;
    const py = v * MASK_SIZE;
    scratchX[i] = px;
    scratchY[i] = py;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
  }

  const yStart = Math.max(0, Math.floor(minY));
  const yEnd = Math.min(MASK_SIZE - 1, Math.ceil(maxY));
  if (yStart > yEnd) {
    return { minY: MASK_SIZE, maxY: -1 };
  }

  for (let y = yStart; y <= yEnd; y++) {
    const sy = y + 0.5;
    let count = 0;

    for (let i = 0, j = n - 1; i < n; j = i++) {
      const y0 = scratchY[j];
      const y1 = scratchY[i];
      if ((y0 <= sy && y1 > sy) || (y1 <= sy && y0 > sy)) {
        const x0 = scratchX[j];
        const x1 = scratchX[i];
        // Canonical top-to-bottom edge orientation guarantees bit-identical
        // intersections on shared borders traversed in opposite directions.
        const ix =
          y0 < y1
            ? x0 + ((sy - y0) / (y1 - y0)) * (x1 - x0)
            : x1 + ((sy - y1) / (y0 - y1)) * (x0 - x1);

        // Insertion sort into preallocated intersections buffer
        let pos = count;
        while (pos > 0 && intersections[pos - 1] > ix) {
          intersections[pos] = intersections[pos - 1];
          pos--;
        }
        intersections[pos] = ix;
        count++;
      }
    }

    const rowOffset = y * MASK_SIZE;
    for (let k = 0; k + 1 < count; k += 2) {
      const xStart = Math.max(0, Math.ceil(intersections[k] - 0.5));
      const xEnd = Math.min(MASK_SIZE - 1, Math.floor(intersections[k + 1] - 0.5));
      if (xStart <= xEnd) {
        idGrid.fill(numericId, rowOffset + xStart, rowOffset + xEnd + 1);
      }
    }
  }

  return { minY: yStart, maxY: yEnd };
}

/**
 * Build GPU-ready 2048x2048 faction mask texture, 64x1 heraldic palette texture,
 * and O(1) CPU faction sampler for all 1400 AD realms.
 */
export function buildFactionOverlayAssets(): FactionOverlayAssets {
  const totalPixels = MASK_SIZE * MASK_SIZE;
  const idGrid = new Uint8Array(totalPixels);

  // Determine maximum vertex count for zero-allocation rasterization scratch buffers
  let maxVerts = 64;
  for (let f = 0; f < FACTIONS_1400.length; f++) {
    const polys = FACTIONS_1400[f].polygons;
    for (let p = 0; p < polys.length; p++) {
      if (polys[p].length > maxVerts) maxVerts = polys[p].length;
    }
  }

  const scratchX = new Float64Array(maxVerts);
  const scratchY = new Float64Array(maxVerts);
  const intersections = new Float64Array(maxVerts);

  let activeMinY = MASK_SIZE;
  let activeMaxY = -1;

  // 1) Crisp scanline fill of all 1400 AD faction polygons in priority order
  for (let f = 0; f < FACTIONS_1400.length; f++) {
    const faction = FACTIONS_1400[f];
    const numId = faction.numericId & 0xff;
    const polys = faction.polygons;
    for (let p = 0; p < polys.length; p++) {
      const bounds = rasterizeRingToGrid(
        polys[p],
        numId,
        idGrid,
        scratchX,
        scratchY,
        intersections,
      );
      if (bounds.minY < activeMinY) activeMinY = bounds.minY;
      if (bounds.maxY > activeMaxY) activeMaxY = bounds.maxY;
    }
  }

  // 2) Quasi-Euclidean 2-pass Chamfer (2, 3) inner border distance transform
  //    Bounded strictly to active latitude rows for minimal startup latency.
  const maskData = new Uint8Array(totalPixels * 4);

  if (activeMinY <= activeMaxY) {
    const distGrid = new Uint8Array(totalPixels);
    const yMin = activeMinY;
    const yMax = activeMaxY;

    // 2a) Seed exact 8-connected boundary pixels:
    //     4-neighbor mismatch -> 2 (1.0 px), diagonal-only mismatch -> 3 (1.5 px).
    //     Any interior pixel with dist === MAX_CHAMFER has ALL 8 neighbors in the
    //     exact same faction, so Chamfer relaxation never leaks across borders.
    for (let y = yMin; y <= yMax; y++) {
      const row = y * MASK_SIZE;
      const rowUp = y > 0 ? row - MASK_SIZE : row;
      const rowDn = y < MASK_SIZE - 1 ? row + MASK_SIZE : row;

      for (let x = 0; x < MASK_SIZE; x++) {
        const idx = row + x;
        const id = idGrid[idx];
        if (id === 0) continue;

        const xm = x === 0 ? MASK_SIZE - 1 : x - 1;
        const xp = x === MASK_SIZE - 1 ? 0 : x + 1;

        if (
          idGrid[row + xm] !== id ||
          idGrid[row + xp] !== id ||
          idGrid[rowUp + x] !== id ||
          idGrid[rowDn + x] !== id
        ) {
          distGrid[idx] = CHAMFER_ORTHO;
        } else if (
          idGrid[rowUp + xm] !== id ||
          idGrid[rowUp + xp] !== id ||
          idGrid[rowDn + xm] !== id ||
          idGrid[rowDn + xp] !== id
        ) {
          distGrid[idx] = CHAMFER_DIAG;
        } else {
          distGrid[idx] = MAX_CHAMFER;
        }
      }
    }

    // 2b) Forward Chamfer pass (top-to-bottom, left-to-right)
    for (let y = yMin; y <= yMax; y++) {
      const row = y * MASK_SIZE;
      const rowUp = y > 0 ? row - MASK_SIZE : row;

      for (let x = 0; x < MASK_SIZE; x++) {
        const idx = row + x;
        let d = distGrid[idx];
        if (d <= CHAMFER_DIAG) continue;

        const xm = x === 0 ? MASK_SIZE - 1 : x - 1;
        const xp = x === MASK_SIZE - 1 ? 0 : x + 1;

        let c = distGrid[row + xm] + CHAMFER_ORTHO;
        if (c < d) d = c;
        c = distGrid[rowUp + x] + CHAMFER_ORTHO;
        if (c < d) d = c;
        c = distGrid[rowUp + xm] + CHAMFER_DIAG;
        if (c < d) d = c;
        c = distGrid[rowUp + xp] + CHAMFER_DIAG;
        if (c < d) d = c;

        distGrid[idx] = d;
      }
    }

    // 2c) Backward Chamfer pass (bottom-to-top, right-to-left)
    for (let y = yMax; y >= yMin; y--) {
      const row = y * MASK_SIZE;
      const rowDn = y < MASK_SIZE - 1 ? row + MASK_SIZE : row;

      for (let x = MASK_SIZE - 1; x >= 0; x--) {
        const idx = row + x;
        let d = distGrid[idx];
        if (d <= CHAMFER_DIAG) continue;

        const xm = x === 0 ? MASK_SIZE - 1 : x - 1;
        const xp = x === MASK_SIZE - 1 ? 0 : x + 1;

        let c = distGrid[row + xp] + CHAMFER_ORTHO;
        if (c < d) d = c;
        c = distGrid[rowDn + x] + CHAMFER_ORTHO;
        if (c < d) d = c;
        c = distGrid[rowDn + xm] + CHAMFER_DIAG;
        if (c < d) d = c;
        c = distGrid[rowDn + xp] + CHAMFER_DIAG;
        if (c < d) d = c;

        distGrid[idx] = d;
      }
    }

    // 2d) Pack RGBA channels via precomputed LUTs
    for (let y = yMin; y <= yMax; y++) {
      const row = y * MASK_SIZE;
      for (let x = 0; x < MASK_SIZE; x++) {
        const idx = row + x;
        const id = idGrid[idx];
        if (id === 0) continue;

        const d = distGrid[idx];
        const out = idx << 2;
        maskData[out] = id;
        maskData[out + 1] = GLOW_LUT[d];
        maskData[out + 2] = BORDER_LUT[d];
        maskData[out + 3] = 255;
      }
    }
  }

  // 3) Build 2048x2048 RGBA mask DataTexture
  const maskTexture = new THREE.DataTexture(
    maskData,
    MASK_SIZE,
    MASK_SIZE,
    THREE.RGBAFormat,
    THREE.UnsignedByteType,
  );
  maskTexture.flipY = false;
  maskTexture.premultiplyAlpha = false;
  maskTexture.generateMipmaps = false;
  maskTexture.minFilter = THREE.NearestFilter;
  maskTexture.magFilter = THREE.NearestFilter;
  maskTexture.wrapS = THREE.RepeatWrapping;
  maskTexture.wrapT = THREE.ClampToEdgeWrapping;
  maskTexture.colorSpace = THREE.NoColorSpace;
  maskTexture.needsUpdate = true;

  // 4) Build 64x1 RGBA heraldic palette DataTexture (raw sRGB; shader linearizes)
  const paletteData = new Uint8Array(PALETTE_SIZE * 4);
  for (let f = 0; f < FACTIONS_1400.length; f++) {
    const faction = FACTIONS_1400[f];
    const numId = faction.numericId;
    if (numId <= 0 || numId >= PALETTE_SIZE) continue;
    const [r, g, b] = parseHexRgb(faction.colorHex);
    const offset = numId << 2;
    paletteData[offset] = r;
    paletteData[offset + 1] = g;
    paletteData[offset + 2] = b;
    paletteData[offset + 3] = 255;
  }

  const paletteTexture = new THREE.DataTexture(
    paletteData,
    PALETTE_SIZE,
    1,
    THREE.RGBAFormat,
    THREE.UnsignedByteType,
  );
  paletteTexture.flipY = false;
  paletteTexture.premultiplyAlpha = false;
  paletteTexture.generateMipmaps = false;
  paletteTexture.minFilter = THREE.NearestFilter;
  paletteTexture.magFilter = THREE.NearestFilter;
  paletteTexture.wrapS = THREE.ClampToEdgeWrapping;
  paletteTexture.wrapT = THREE.ClampToEdgeWrapping;
  paletteTexture.colorSpace = THREE.NoColorSpace;
  paletteTexture.needsUpdate = true;

  function sampleFactionAtLonLat(lon: number, lat: number): Faction1400 | null {
    const { u, v } = lonLatToMercatorUV(lon, lat);
    const x = ((Math.floor(u * MASK_SIZE) % MASK_SIZE) + MASK_SIZE) % MASK_SIZE;
    const y = clamp(Math.floor(v * MASK_SIZE), 0, MASK_SIZE - 1);
    const id = idGrid[y * MASK_SIZE + x];
    return id > 0 ? (FACTION_BY_NUM.get(id) ?? null) : null;
  }

  function dispose(): void {
    maskTexture.dispose();
    paletteTexture.dispose();
  }

  return {
    maskTexture,
    paletteTexture,
    sampleFactionAtLonLat,
    dispose,
  };
}
