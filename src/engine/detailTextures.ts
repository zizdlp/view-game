import * as THREE from 'three';

export interface TerrainDetailTextureSet {
  rockDetailTex: THREE.DataTexture;
  forestDetailTex: THREE.DataTexture;
  desertDetailTex: THREE.DataTexture;
  plainsDetailTex: THREE.DataTexture;
  dispose: () => void;
}

const TEX_SIZE = 512;
const TWO_PI = Math.PI * 2;

function hashInt2(ix: number, iy: number, seed: number): number {
  let h = (ix * 374761393 + iy * 668265263 + seed * 1442695041) | 0;
  h = ((h ^ (h >>> 13)) * 1274126177) | 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * C2-continuous periodic 2D value noise (power-of-two period `freq` for 100% seamless tiling).
 */
function periodicNoise(u: number, v: number, freq: number, seed: number): number {
  const mask = freq - 1;
  const x = u * freq;
  const y = v * freq;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;

  // Quintic smoothstep for C2-smooth derivatives (zero grid creases in normal maps)
  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const uy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);

  const ix0 = x0 & mask;
  const iy0 = y0 & mask;
  const ix1 = (ix0 + 1) & mask;
  const iy1 = (iy0 + 1) & mask;

  const a = hashInt2(ix0, iy0, seed);
  const b = hashInt2(ix1, iy0, seed);
  const c = hashInt2(ix0, iy1, seed);
  const d = hashInt2(ix1, iy1, seed);

  const ab = a + (b - a) * ux;
  const cd = c + (d - c) * ux;
  return ab + (cd - ab) * uy;
}

function periodicFbm(
  u: number,
  v: number,
  baseFreq: number,
  octaves: number,
  seed: number
): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let freq = baseFreq;
  for (let o = 0; o < octaves; o++) {
    sum += amp * periodicNoise(u, v, freq, seed + o * 97);
    norm += amp;
    amp *= 0.5;
    freq <<= 1;
  }
  return sum / norm;
}

function periodicRidgedFbm(
  u: number,
  v: number,
  baseFreq: number,
  octaves: number,
  seed: number
): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let freq = baseFreq;
  for (let o = 0; o < octaves; o++) {
    const n = periodicNoise(u, v, freq, seed + o * 131);
    const r = 1 - Math.abs(n * 2 - 1);
    sum += amp * r * r;
    norm += amp;
    amp *= 0.52;
    freq <<= 1;
  }
  return sum / norm;
}

/**
 * Convert a seamless periodic heightfield (512x512 Float32Array) + alpha channel into a
 * tangent-space normal + AO RGBA DataTexture with mipmaps & 8x anisotropy.
 */
function buildNormalDataTexture(
  heights: Float32Array,
  alphaChannel: Float32Array,
  size: number,
  normalStrength: number
): THREE.DataTexture {
  const mask = size - 1;
  const rgba = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y++) {
    const yUp = (y - 1) & mask;
    const yDn = (y + 1) & mask;
    const row = y * size;
    const rowUp = yUp * size;
    const rowDn = yDn * size;

    for (let x = 0; x < size; x++) {
      const xLt = (x - 1) & mask;
      const xRt = (x + 1) & mask;

      // Sobel 3x3 gradient for crisp artifact-free micro-normals
      const tl = heights[rowUp + xLt];
      const t = heights[rowUp + x];
      const tr = heights[rowUp + xRt];
      const l = heights[row + xLt];
      const r = heights[row + xRt];
      const bl = heights[rowDn + xLt];
      const b = heights[rowDn + x];
      const br = heights[rowDn + xRt];

      const gx = (tr + 2 * r + br - (tl + 2 * l + bl)) * 0.25 * normalStrength;
      const gy = (bl + 2 * b + br - (tl + 2 * t + tr)) * 0.25 * normalStrength;

      let nx = -gx;
      let ny = -gy;
      const invLen = 1 / Math.sqrt(nx * nx + ny * ny + 1.0);
      nx *= invLen;
      ny *= invLen;
      const nz = invLen;

      const idx = (row + x) * 4;
      const rVal = (nx * 0.5 + 0.5) * 255;
      const gVal = (ny * 0.5 + 0.5) * 255;
      const bVal = (nz * 0.5 + 0.5) * 255;
      const aVal = alphaChannel[row + x] * 255;
      rgba[idx] = rVal <= 0 ? 0 : rVal >= 255 ? 255 : (rVal + 0.5) | 0;
      rgba[idx + 1] = gVal <= 0 ? 0 : gVal >= 255 ? 255 : (gVal + 0.5) | 0;
      rgba[idx + 2] = bVal <= 0 ? 0 : bVal >= 255 ? 255 : (bVal + 0.5) | 0;
      rgba[idx + 3] = aVal <= 0 ? 0 : aVal >= 255 ? 255 : (aVal + 0.5) | 0;
    }
  }

  const tex = new THREE.DataTexture(rgba, size, size, THREE.RGBAFormat);
  tex.flipY = false;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 8;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * 1) Rock / Alpine Cliff Detail (512x512):
 *    Sharp fractured granite facets, folded sedimentary cliff strata, and deep talus crevices.
 */
function generateRockDetailTexture(): THREE.DataTexture {
  const n = TEX_SIZE * TEX_SIZE;
  const heights = new Float32Array(n);
  const ao = new Float32Array(n);
  const invSize = 1 / TEX_SIZE;

  for (let y = 0; y < TEX_SIZE; y++) {
    const v = y * invSize;
    const row = y * TEX_SIZE;
    for (let x = 0; x < TEX_SIZE; x++) {
      const u = x * invSize;

      const warpU = (periodicFbm(u, v, 4, 2, 11) - 0.5) * 0.08;
      const warpV = (periodicFbm(u, v, 4, 2, 23) - 0.5) * 0.08;
      const wu = (u + warpU + 1) % 1;
      const wv = (v + warpV + 1) % 1;

      const ridgeMacro = periodicRidgedFbm(wu, wv, 8, 4, 37);
      const fractures = periodicRidgedFbm(u, v, 16, 3, 73);
      // Folded geological bedding ledges (seamless integer harmonic 8 along v)
      const strataPhase = (v * 8 + warpV * 6 + ridgeMacro * 0.45) * TWO_PI;
      const strataLedge = 0.5 + 0.5 * Math.sin(strataPhase + 0.35 * Math.sin(strataPhase * 2));
      const fineGranite = periodicNoise(u, v, 128, 109);

      const h =
        ridgeMacro * 0.44 +
        fractures * 0.24 +
        strataLedge * 0.22 +
        fineGranite * 0.10;

      heights[row + x] = h;
      // Emphasize deep rock cracks & sharp sunlit edges in A channel
      const crevice = Math.max(0, Math.min(1, 0.14 + h * 0.92 - (1 - fractures) * 0.18));
      ao[row + x] = crevice;
    }
  }

  return buildNormalDataTexture(heights, ao, TEX_SIZE, 2.8);
}

/**
 * 2) Forest Canopy Detail (512x512):
 *    Two-tier overlapping billowy tree-crown domes (16x16 emergent + 32x32 understory)
 *    with scalloped foliage edges — Civ VII / Total War overhead woodland feel!
 */
function generateForestDetailTexture(): THREE.DataTexture {
  const n = TEX_SIZE * TEX_SIZE;
  const heights = new Float32Array(n);
  const ao = new Float32Array(n);
  const invSize = 1 / TEX_SIZE;

  const makeGrid = (g: number, seed: number): Float32Array => {
    const arr = new Float32Array(g * g * 3); // jitterX, jitterY, invRadSq
    for (let cy = 0; cy < g; cy++) {
      for (let cx = 0; cx < g; cx++) {
        const idx = (cy * g + cx) * 3;
        arr[idx] = 0.14 + hashInt2(cx, cy, seed) * 0.72;
        arr[idx + 1] = 0.14 + hashInt2(cx, cy, seed + 41) * 0.72;
        const rad = 0.56 + hashInt2(cx, cy, seed + 83) * 0.32;
        arr[idx + 2] = 1 / (rad * rad);
      }
    }
    return arr;
  };

  const g1 = 16;
  const g2 = 32;
  const mask1 = g1 - 1;
  const mask2 = g2 - 1;
  const cells1 = makeGrid(g1, 211);
  const cells2 = makeGrid(g2, 307);

  const sampleCanopyLayer = (
    u: number,
    v: number,
    g: number,
    mask: number,
    cells: Float32Array
  ): number => {
    const gx = u * g;
    const gy = v * g;
    const bx = gx | 0;
    const by = gy | 0;
    let maxDomeSq = 0;

    for (let dy = -1; dy <= 1; dy++) {
      const cy = (by + dy) & mask;
      const rowOff = cy * g;
      const pyBase = by + dy;
      for (let dx = -1; dx <= 1; dx++) {
        const cx = (bx + dx) & mask;
        const idx = (rowOff + cx) * 3;
        const ddx = gx - (bx + dx + cells[idx]);
        const ddy = gy - (pyBase + cells[idx + 1]);
        const domeSq = 1.0 - (ddx * ddx + ddy * ddy) * cells[idx + 2];
        if (domeSq > maxDomeSq) maxDomeSq = domeSq;
      }
    }
    return maxDomeSq > 0 ? Math.sqrt(maxDomeSq) : 0;
  };

  for (let y = 0; y < TEX_SIZE; y++) {
    const v = y * invSize;
    const row = y * TEX_SIZE;
    for (let x = 0; x < TEX_SIZE; x++) {
      const u = x * invSize;
      const domeBig = sampleCanopyLayer(u, v, g1, mask1, cells1);
      const domeSmall = sampleCanopyLayer(u, v, g2, mask2, cells2);
      const leafScallop = periodicNoise(u, v, 64, 419);
      const microTwig = periodicNoise(u, v, 128, 463);

      const canopy = Math.max(domeBig, domeSmall * 0.78);
      const h = canopy * (0.84 + 0.16 * leafScallop) + microTwig * 0.06;
      heights[row + x] = h;
      // Sunlit crown tips vs deep shaded forest floor gaps
      ao[row + x] = Math.max(0.08, Math.min(1.0, 0.10 + canopy * 0.85 + (leafScallop - 0.5) * 0.12));
    }
  }

  return buildNormalDataTexture(heights, ao, TEX_SIZE, 2.5);
}

/**
 * 3) Desert Sand Dunes Detail (512x512):
 *    Asymmetric wind-carved transverse dunes + secondary wind ripples catching low sunlight.
 */
function generateDesertDetailTexture(): THREE.DataTexture {
  const n = TEX_SIZE * TEX_SIZE;
  const heights = new Float32Array(n);
  const ao = new Float32Array(n);
  const invSize = 1 / TEX_SIZE;

  for (let y = 0; y < TEX_SIZE; y++) {
    const v = y * invSize;
    const row = y * TEX_SIZE;
    for (let x = 0; x < TEX_SIZE; x++) {
      const u = x * invSize;

      const drift = (periodicFbm(u, v, 4, 3, 521) - 0.5) * 1.45;
      // Seamless diagonal periodic harmonics (6, 4) & (12, 8)
      const phase1 = (u * 6 + v * 4) * TWO_PI + drift * 2.1;
      // Asymmetric sawtooth-like dune profile (smooth windward slope, crisp leeward slip-face!)
      const rawWave = Math.sin(phase1 + 0.42 * Math.sin(phase1));
      const crestSharp = 1 - Math.abs(rawWave);
      const dune1 = 0.5 + 0.34 * rawWave + 0.16 * crestSharp * crestSharp;

      // Secondary wind ripples crossing gently
      const phase2 = (u * 20 + v * 12) * TWO_PI + drift * 3.4;
      const ripple = 0.5 + 0.5 * Math.sin(phase2 + 0.25 * Math.sin(phase2));

      const fineSand = periodicNoise(u, v, 128, 577);

      const h = dune1 * 0.74 + ripple * 0.18 + fineSand * 0.08;
      heights[row + x] = h;
      ao[row + x] = Math.max(0.18, Math.min(1.0, 0.28 + dune1 * 0.56 + ripple * 0.14));
    }
  }

  return buildNormalDataTexture(heights, ao, TEX_SIZE, 2.3);
}

/**
 * 4) Plains / Velvety Meadow & Pastoral Detail (512x512):
 *    Painterly rolling loam micro-relief & refined subtle fertile meadow tonal shifts
 *    (zero TV-static noise!).
 */
function generatePlainsDetailTexture(): THREE.DataTexture {
  const n = TEX_SIZE * TEX_SIZE;
  const heights = new Float32Array(n);
  const ao = new Float32Array(n);
  const invSize = 1 / TEX_SIZE;

  // Soft Voronoi-like pastoral meadow patches (8x8 periodic) for subtle organic richness
  const g = 8;
  const mask = g - 1;
  const sites = new Float32Array(g * g * 3);
  for (let cy = 0; cy < g; cy++) {
    for (let cx = 0; cx < g; cx++) {
      const idx = (cy * g + cx) * 3;
      sites[idx] = 0.2 + hashInt2(cx, cy, 641) * 0.6;
      sites[idx + 1] = 0.2 + hashInt2(cx, cy, 677) * 0.6;
      sites[idx + 2] = hashInt2(cx, cy, 709); // gentle tonal value
    }
  }

  for (let y = 0; y < TEX_SIZE; y++) {
    const v = y * invSize;
    const row = y * TEX_SIZE;
    for (let x = 0; x < TEX_SIZE; x++) {
      const u = x * invSize;

      const rolling = periodicFbm(u, v, 8, 3, 733);
      const grassBrush = periodicNoise(u, v, 64, 769);

      // Softly blended meadow patch tone (smooth C2 polynomial kernel, never harsh grid edges)
      const gx = u * g;
      const gy = v * g;
      const bx = gx | 0;
      const by = gy | 0;
      let wSum = 0;
      let toneSum = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const cy = (by + dy) & mask;
        const rowOff = cy * g;
        const pyBase = by + dy;
        for (let dx = -1; dx <= 1; dx++) {
          const cx = (bx + dx) & mask;
          const idx = (rowOff + cx) * 3;
          const ddx = gx - (bx + dx + sites[idx]);
          const ddy = gy - (pyBase + sites[idx + 1]);
          const t = 1.0 - (ddx * ddx + ddy * ddy) * 0.58;
          if (t > 0) {
            const w = t * t * t;
            wSum += w;
            toneSum += w * sites[idx + 2];
          }
        }
      }
      const meadowPatch = wSum > 1e-5 ? toneSum / wSum : 0.5;

      heights[row + x] = rolling * 0.68 + grassBrush * 0.22 + meadowPatch * 0.10;
      ao[row + x] = Math.max(
        0.25,
        Math.min(0.95, 0.42 + (meadowPatch - 0.5) * 0.34 + (rolling - 0.5) * 0.26 + (grassBrush - 0.5) * 0.10)
      );
    }
  }

  return buildNormalDataTexture(heights, ao, TEX_SIZE, 0.95);
}

export function createTerrainDetailTextures(): TerrainDetailTextureSet {
  const rockDetailTex = generateRockDetailTexture();
  const forestDetailTex = generateForestDetailTexture();
  const desertDetailTex = generateDesertDetailTexture();
  const plainsDetailTex = generatePlainsDetailTexture();

  return {
    rockDetailTex,
    forestDetailTex,
    desertDetailTex,
    plainsDetailTex,
    dispose: () => {
      rockDetailTex.dispose();
      forestDetailTex.dispose();
      desertDetailTex.dispose();
      plainsDetailTex.dispose();
    },
  };
}
