import * as THREE from 'three';
import { EARTH_LANDMARKS } from '../data/landmarks';
import type { ComputedRoute, RouteEndpoint, RoutePoint, RouteProfile } from '../types/route';
import {
  clamp,
  EARTH_CIRCUMFERENCE_M,
  haversineKm,
  lonLatToMercatorUV,
  mercatorUVToLonLat,
  wrapUnit,
} from './geo';
import type { TerrainDataStore } from './TerrainDataStore';

const EARTH_CIRC_KM = EARTH_CIRCUMFERENCE_M / 1000;
const DEG_TO_RAD = Math.PI / 180;
const SQRT2 = Math.SQRT2;
const INF = 1e30;

// 8-connected neighbor offsets
const DIR_X = [1, -1, 0, 0, 1, -1, 1, -1];
const DIR_Y = [0, 0, 1, -1, 1, 1, -1, -1];
const DIR_DIAG = [false, false, false, false, true, true, true, true];

// Pre-filter strategic passes & straits once for fast route chokepoint matching
const PASS_AND_STRAIT_LANDMARKS = EARTH_LANDMARKS.filter(
  (lm) => lm.category === 'pass' || lm.category === 'strait'
);

interface BiomeBufferView {
  data: Uint8Array | Uint8ClampedArray;
  width: number;
  height: number;
}

interface RawUVPoint {
  u: number;
  v: number;
}

interface PlanningGrid {
  cols: number;
  rows: number;
  count: number;
  uMin: number;
  uMax: number;
  vMin: number;
  vMax: number;
  duCell: number;
  dvCell: number;
  sx: number;
  sy: number;
  ex: number;
  ey: number;
  startIdx: number;
  endIdx: number;
  directDistKm: number;
  gridDistCells: number;
  seaCellCount: number;
  rowLat: Float64Array;
  rowCosLat: Float64Array;
  rowStepKmX: Float64Array;
  rowStepKmY: Float64Array;
  rowScaleBoost: Float64Array;
  elev: Float32Array;
  slopeDeg: Float32Array;
  aridity: Float32Array;
  vegetation: Float32Array;
  climate: Float32Array;
  freshwater: Float32Array;
  isSea: Uint8Array;
  heavyLandFactor: Float32Array;
  lightLandFactor: Float32Array;
  bypassLandFactor: Float32Array;
  maritimeFactor: Float32Array;
}

interface SearchCostProfile {
  cellFactor: Float32Array;
  seaEdgeClimbWeight: number;
  landClimbKmPer1000m: number;
  shoreTransitionKm: number;
  minHeuristicFactor: number;
  allowHarborEndpoints: boolean;
  penaltyField: Float32Array | null;
}

class BinaryMinHeap {
  private nodes: Int32Array;
  private keys: Float32Array;
  size = 0;

  constructor(initialCapacity = 16384) {
    this.nodes = new Int32Array(initialCapacity);
    this.keys = new Float32Array(initialCapacity);
  }

  reset(): void {
    this.size = 0;
  }

  private grow(): void {
    const nextCap = this.nodes.length * 2;
    const nextNodes = new Int32Array(nextCap);
    const nextKeys = new Float32Array(nextCap);
    nextNodes.set(this.nodes);
    nextKeys.set(this.keys);
    this.nodes = nextNodes;
    this.keys = nextKeys;
  }

  push(node: number, key: number): void {
    if (this.size >= this.nodes.length) {
      this.grow();
    }
    let idx = this.size++;
    const nodes = this.nodes;
    const keys = this.keys;
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (keys[parent] <= key) break;
      nodes[idx] = nodes[parent];
      keys[idx] = keys[parent];
      idx = parent;
    }
    nodes[idx] = node;
    keys[idx] = key;
  }

  pop(): number {
    const nodes = this.nodes;
    const keys = this.keys;
    const top = nodes[0];
    const lastIdx = --this.size;
    if (lastIdx > 0) {
      const lastNode = nodes[lastIdx];
      const lastKey = keys[lastIdx];
      let idx = 0;
      const half = lastIdx >> 1;
      while (idx < half) {
        let child = (idx << 1) + 1;
        const right = child + 1;
        if (right < lastIdx && keys[right] < keys[child]) {
          child = right;
        }
        if (lastKey <= keys[child]) break;
        nodes[idx] = nodes[child];
        keys[idx] = keys[child];
        idx = child;
      }
      nodes[idx] = lastNode;
      keys[idx] = lastKey;
    }
    return top;
  }
}

// Reusable scratch buffers for single-threaded synchronous pathfinding (zero GC churn)
let scratchCapacity = 0;
let scratchG = new Float32Array(0);
let scratchParent = new Int32Array(0);
let scratchClosed = new Uint8Array(0);
let scratchDist = new Float32Array(0);
let scratchPenalty = new Float32Array(0);
const sharedHeap = new BinaryMinHeap(32768);

function ensureScratch(count: number): void {
  if (count <= scratchCapacity) return;
  const cap = Math.max(count, 16384);
  scratchCapacity = cap;
  scratchG = new Float32Array(cap);
  scratchParent = new Int32Array(cap);
  scratchClosed = new Uint8Array(cap);
  scratchDist = new Float32Array(cap);
  scratchPenalty = new Float32Array(cap);
}

function extractBiomeBuffer(store: TerrainDataStore): BiomeBufferView | null {
  const tex = store.biomeTexture;
  if (!(tex instanceof THREE.DataTexture)) return null;
  const img = tex.image as
    | { data?: Uint8Array | Uint8ClampedArray; width?: number; height?: number }
    | undefined;
  if (
    !img ||
    !img.data ||
    typeof img.width !== 'number' ||
    typeof img.height !== 'number' ||
    img.width <= 1 ||
    img.height <= 1
  ) {
    return null;
  }
  return {
    data: img.data,
    width: img.width,
    height: img.height,
  };
}

function sampleBiomeFast(
  biome: BiomeBufferView | null,
  u: number,
  v: number
): { aridity: number; vegetation: number; climate: number; freshwater: number } {
  if (!biome) {
    return { aridity: 0, vegetation: 0.3, climate: 0.5, freshwater: 0 };
  }
  const uw = wrapUnit(u);
  const vc = clamp(v, 0.0001, 0.9999);
  const x = Math.min(biome.width - 1, Math.floor(uw * biome.width));
  const y = Math.min(biome.height - 1, Math.floor(vc * biome.height));
  const off = (y * biome.width + x) * 4;
  const d = biome.data;
  const inv255 = 1 / 255;
  return {
    aridity: d[off] * inv255,
    vegetation: d[off + 1] * inv255,
    climate: d[off + 2] * inv255,
    freshwater: d[off + 3] * inv255,
  };
}

function computeLandHeavyFactor(
  elev: number,
  slope: number,
  aridity: number,
  vegetation: number,
  climate: number,
  freshwater: number
): number {
  let factor = 1.0;

  // Slope penalty: flat plains cheap, > 8 deg heavily penalized, > 18 deg extreme
  if (slope > 3.0) {
    if (slope <= 8.0) {
      const t = (slope - 3.0) / 5.0;
      factor += t * t * 0.9;
    } else if (slope <= 18.0) {
      const t = (slope - 8.0) / 10.0;
      factor += 0.9 + Math.pow(t, 1.85) * 5.2;
    } else {
      factor += 6.1 + (slope - 18.0) * 1.45;
    }
  }

  // Altitude penalty: strongly guides heavy armies into low mountain saddles (Brenner, Tongguan, Jianmen)
  // and severely penalizes > 4200m alpine/plateau barriers
  if (elev > 1000) {
    if (elev <= 2400) {
      const t = (elev - 1000) / 1400;
      factor += Math.pow(t, 1.55) * 2.15;
    } else if (elev <= 4200) {
      const t = (elev - 2400) / 1800;
      factor += 2.15 + Math.pow(t, 1.85) * 5.2;
    } else {
      factor += 7.35 + ((elev - 4200) / 400) * 6.0;
    }
  }

  // Biome friction: desert attrition (steers armies along Hexi Corridor / Fertile Crescent oases),
  // dense rainforest, polar ice
  if (climate < 0.09 && vegetation < 0.085) {
    factor += 7.5; // Polar ice
  } else if (aridity > 0.45 && vegetation < 0.14) {
    factor += Math.pow((aridity - 0.45) / 0.55, 1.25) * 2.4; // Arid desert & deep Gobi logistics penalty
  } else if (climate > 0.72 && vegetation > 0.44 && aridity < 0.16) {
    factor += 0.85; // Dense tropical rainforest
  } else if (elev > 0 && elev < 650 && slope < 3.8 && freshwater > 0.12 && freshwater < 0.72) {
    factor = Math.max(0.92, factor - 0.08); // Fertile river valley preference
  }

  return factor;
}

function computeLandLightFactor(
  elev: number,
  slope: number,
  aridity: number,
  vegetation: number,
  climate: number
): number {
  // Light infantry / mountain raiders: halves steep slope & elevation penalties!
  let factor = 1.0;

  if (slope > 4.0) {
    if (slope <= 10.0) {
      const t = (slope - 4.0) / 6.0;
      factor += t * t * 0.42;
    } else if (slope <= 20.0) {
      const t = (slope - 10.0) / 10.0;
      factor += 0.42 + Math.pow(t, 1.7) * 2.15;
    } else {
      factor += 2.57 + (slope - 20.0) * 0.65;
    }
  }

  if (elev > 1500) {
    if (elev <= 3200) {
      const t = (elev - 1500) / 1700;
      factor += Math.pow(t, 1.5) * 0.45;
    } else if (elev <= 4800) {
      const t = (elev - 3200) / 1600;
      factor += 0.45 + Math.pow(t, 1.75) * 1.95;
    } else {
      factor += 2.4 + ((elev - 4800) / 500) * 2.8;
    }
  }

  if (climate < 0.09 && vegetation < 0.085) {
    factor += 4.5;
  } else if (aridity > 0.58 && vegetation < 0.13) {
    factor += (aridity - 0.54) * 1.1;
  } else if (climate > 0.72 && vegetation > 0.44 && aridity < 0.16) {
    factor += 0.55;
  }

  return factor;
}

function buildPlanningGrid(
  store: TerrainDataStore,
  start: RouteEndpoint,
  end: RouteEndpoint,
  directDistKm: number
): PlanningGrid {
  const uv0 = lonLatToMercatorUV(start.lon, start.lat);
  const uv1 = lonLatToMercatorUV(end.lon, end.lat);

  // Clean antimeridian ±180° shortest-arc UV unwrapping
  let du = uv1.u - uv0.u;
  if (du > 0.5) du -= 1.0;
  if (du < -0.5) du += 1.0;

  const startU = uv0.u;
  const endU = uv0.u + du;
  const startV = clamp(uv0.v, 0.04, 0.96);
  const endV = clamp(uv1.v, 0.04, 0.96);

  const spanU = Math.abs(du);
  const spanV = Math.abs(endV - startV);
  const chordUV = Math.hypot(spanU, spanV);

  // Generous ~40% lateral margin so routes can swing around mountain ranges & peninsulas
  const margin = clamp(chordUV * 0.42, 0.00022, 0.22);
  const maxMarginU = Math.max(0.01, (0.98 - spanU) * 0.5);
  const marginU = Math.min(margin, maxMarginU);

  const uMin = Math.min(startU, endU) - marginU;
  const uMax = Math.max(startU, endU) + marginU;
  const vMin = clamp(Math.min(startV, endV) - margin, 0.04, 0.94);
  const vMax = clamp(Math.max(startV, endV) + margin, 0.06, 0.96);

  const boxU = Math.max(uMax - uMin, 1e-5);
  const boxV = Math.max(vMax - vMin, 1e-5);

  // Isotropic-ish ~104x104 adaptive grid (~10,800 nodes total)
  const aspect = clamp(boxU / boxV, 0.68, 1.48);
  const cols = clamp(Math.round(104 * Math.sqrt(aspect)), 84, 126);
  const rows = clamp(Math.round(104 / Math.sqrt(aspect)), 84, 126);
  const count = cols * rows;

  const duCell = boxU / (cols - 1);
  const dvCell = boxV / (rows - 1);

  const sx = clamp(Math.round((startU - uMin) / duCell), 0, cols - 1);
  const sy = clamp(Math.round((startV - vMin) / dvCell), 0, rows - 1);
  const ex = clamp(Math.round((endU - uMin) / duCell), 0, cols - 1);
  const ey = clamp(Math.round((endV - vMin) / dvCell), 0, rows - 1);

  const rowLat = new Float64Array(rows);
  const rowCosLat = new Float64Array(rows);
  const rowStepKmX = new Float64Array(rows);
  const rowStepKmY = new Float64Array(rows);
  const rowScaleBoost = new Float64Array(rows);

  for (let cy = 0; cy < rows; cy++) {
    const v = vMin + cy * dvCell;
    const lat = mercatorUVToLonLat(0.5, v).lat;
    const cosLat = Math.max(0.09, Math.cos(lat * DEG_TO_RAD));
    rowLat[cy] = lat;
    rowCosLat[cy] = cosLat;
    rowStepKmX[cy] = duCell * EARTH_CIRC_KM * cosLat;
    rowStepKmY[cy] = dvCell * EARTH_CIRC_KM * cosLat;
    const avgMeters = Math.max(60, 0.5 * (rowStepKmX[cy] + rowStepKmY[cy]) * 1000);
    rowScaleBoost[cy] = Math.max(1.0, Math.pow(avgMeters / 80.0, 0.34));
  }

  const elev = new Float32Array(count);
  const slopeDeg = new Float32Array(count);
  const aridity = new Float32Array(count);
  const vegetation = new Float32Array(count);
  const climate = new Float32Array(count);
  const freshwater = new Float32Array(count);
  const isSea = new Uint8Array(count);

  const biomeBuf = extractBiomeBuffer(store);
  let seaCellCount = 0;

  for (let cy = 0; cy < rows; cy++) {
    const v = vMin + cy * dvCell;
    const rowOff = cy * cols;
    for (let cx = 0; cx < cols; cx++) {
      const u = uMin + cx * duCell;
      const idx = rowOff + cx;
      const e = store.sampleElevationMeters(u, v).elev;
      elev[idx] = e;
      if (e <= 0) {
        isSea[idx] = 1;
        seaCellCount++;
      }
      const b = sampleBiomeFast(biomeBuf, u, v);
      aridity[idx] = b.aridity;
      vegetation[idx] = b.vegetation;
      climate[idx] = b.climate;
      freshwater[idx] = b.freshwater;
    }
  }

  const heavyLandFactor = new Float32Array(count);
  const lightLandFactor = new Float32Array(count);
  const bypassLandFactor = new Float32Array(count);
  const maritimeFactor = new Float32Array(count);

  // Compute grid-derived scale-boosted slopes & precomputed cost multipliers
  for (let cy = 0; cy < rows; cy++) {
    const rowOff = cy * cols;
    const stepMx = Math.max(100, rowStepKmX[cy] * 1000);
    const stepMy = Math.max(100, rowStepKmY[cy] * 1000);
    const boost = rowScaleBoost[cy];
    const cyUp = cy > 0 ? cy - 1 : 0;
    const cyDn = cy < rows - 1 ? cy + 1 : rows - 1;
    const upOff = cyUp * cols;
    const dnOff = cyDn * cols;

    for (let cx = 0; cx < cols; cx++) {
      const idx = rowOff + cx;
      const e = elev[idx];

      if (isSea[idx]) {
        slopeDeg[idx] = 0;
        // Land routes treat sea as expensive (shallow coastal straits slightly cheaper than deep ocean)
        const deepSea = e < -250;
        heavyLandFactor[idx] = deepSea ? 7.8 : 5.6;
        lightLandFactor[idx] = deepSea ? 7.2 : 5.1;
        bypassLandFactor[idx] = deepSea ? 8.2 : 5.9;
        // Maritime route sails fast (~110 km/day vs ~28 km/day -> ~0.33x cost)
        maritimeFactor[idx] = deepSea ? 0.36 : 0.32;
        continue;
      }

      const cxL = cx > 0 ? cx - 1 : 0;
      const cxR = cx < cols - 1 ? cx + 1 : cols - 1;
      const eL = Math.max(0, elev[rowOff + cxL]);
      const eR = Math.max(0, elev[rowOff + cxR]);
      const eU = Math.max(0, elev[upOff + cx]);
      const eD = Math.max(0, elev[dnOff + cx]);

      const gxC = (eR - eL) / ((cxR - cxL || 1) * stepMx);
      const gyC = (eD - eU) / ((cyDn - cyUp || 1) * stepMy);
      const gCentral = Math.hypot(gxC, gyC);

      const gx1 = Math.max(Math.abs(e - eL), Math.abs(e - eR)) / stepMx;
      const gy1 = Math.max(Math.abs(e - eU), Math.abs(e - eD)) / stepMy;
      const gOne = Math.hypot(gx1, gy1);

      const rawGrad = Math.max(gCentral, 0.72 * gOne);
      const sDeg = Math.atan(rawGrad * boost) * (180 / Math.PI);
      slopeDeg[idx] = sDeg;

      const hf = computeLandHeavyFactor(
        e,
        sDeg,
        aridity[idx],
        vegetation[idx],
        climate[idx],
        freshwater[idx]
      );
      const lf = computeLandLightFactor(e, sDeg, aridity[idx], vegetation[idx], climate[idx]);
      heavyLandFactor[idx] = hf;
      lightLandFactor[idx] = lf;
      bypassLandFactor[idx] = 0.62 * hf + 0.38 * lf;
      maritimeFactor[idx] = 0.85 * hf + 0.15 * lf;
    }
  }

  return {
    cols,
    rows,
    count,
    uMin,
    uMax,
    vMin,
    vMax,
    duCell,
    dvCell,
    sx,
    sy,
    ex,
    ey,
    startIdx: sy * cols + sx,
    endIdx: ey * cols + ex,
    directDistKm,
    gridDistCells: Math.hypot(ex - sx, ey - sy),
    seaCellCount,
    rowLat,
    rowCosLat,
    rowStepKmX,
    rowStepKmY,
    rowScaleBoost,
    elev,
    slopeDeg,
    aridity,
    vegetation,
    climate,
    freshwater,
    isSea,
    heavyLandFactor,
    lightLandFactor,
    bypassLandFactor,
    maritimeFactor,
  };
}

/**
 * 8-connected Binary-Heap A* on the precomputed local-to-continental UV grid.
 * Returns array of grid cell indices from startIdx -> endIdx, or null if unreachable.
 */
function runGridAStar(grid: PlanningGrid, profile: SearchCostProfile): Int32Array | null {
  const {
    cols,
    rows,
    count,
    ex,
    ey,
    startIdx,
    endIdx,
    duCell,
    dvCell,
    rowCosLat,
    rowStepKmX,
    rowStepKmY,
    elev,
    isSea,
  } = grid;

  ensureScratch(count);
  const gScore = scratchG;
  const parent = scratchParent;
  const closed = scratchClosed;

  for (let i = 0; i < count; i++) {
    gScore[i] = INF;
    parent[i] = -1;
    closed[i] = 0;
  }

  sharedHeap.reset();
  gScore[startIdx] = 0;

  const endCosLat = rowCosLat[ey];
  const duEarth = duCell * EARTH_CIRC_KM;
  const dvEarth = dvCell * EARTH_CIRC_KM;
  const minH = profile.minHeuristicFactor;
  const cellFactor = profile.cellFactor;
  const penField = profile.penaltyField;
  const climbWeight = profile.landClimbKmPer1000m * 0.001;
  const shoreCost = profile.shoreTransitionKm;
  const harborStart = profile.allowHarborEndpoints && elev[startIdx] > -65;
  const harborEnd = profile.allowHarborEndpoints && elev[endIdx] > -65;

  const startCosMin = Math.min(rowCosLat[grid.sy], endCosLat);
  const startH =
    Math.hypot(Math.abs(grid.sx - ex) * duEarth * startCosMin, Math.abs(grid.sy - ey) * dvEarth * startCosMin) *
    minH;
  sharedHeap.push(startIdx, startH);

  let found = false;

  while (sharedHeap.size > 0) {
    const curr = sharedHeap.pop();
    if (closed[curr]) continue;
    closed[curr] = 1;

    if (curr === endIdx) {
      found = true;
      break;
    }

    const cx = curr % cols;
    const cy = (curr - cx) / cols;
    const gCurr = gScore[curr];
    const currSea = isSea[curr];
    const currElev = elev[curr];
    const currFac = cellFactor[curr];
    const currPen = penField ? penField[curr] : 1.0;
    const stepX = rowStepKmX[cy];
    const stepY = rowStepKmY[cy];

    for (let d = 0; d < 8; d++) {
      const nx = cx + DIR_X[d];
      const ny = cy + DIR_Y[d];
      if (nx < 0 || nx >= cols || ny < 0 || ny >= rows) continue;

      const next = ny * cols + nx;
      if (closed[next]) continue;

      // Exact local Mercator metric step distance in km
      let distKm: number;
      if (DIR_DIAG[d]) {
        const avgX = 0.5 * (stepX + rowStepKmX[ny]);
        const avgY = 0.5 * (stepY + rowStepKmY[ny]);
        distKm = Math.hypot(avgX, avgY);
      } else if (DIR_X[d] !== 0) {
        distKm = stepX;
      } else {
        distKm = 0.5 * (stepY + rowStepKmY[ny]);
      }

      const nextSea = isSea[next];
      const nextElev = elev[next];
      const avgFactor = 0.5 * (currFac + cellFactor[next]);
      const avgPenalty = penField ? 0.5 * (currPen + penField[next]) : 1.0;

      let stepCost = distKm * avgFactor * avgPenalty;

      // Land vertical climb energy cost
      if (!currSea && !nextSea) {
        const dElev = Math.abs(nextElev - currElev);
        stepCost += dElev * climbWeight * avgPenalty;
      }

      // Shoreline embark/disembark transition cost (prevents coastal jitter)
      if (currSea !== nextSea) {
        const skipStart = curr === startIdx && harborStart;
        const skipEnd = next === endIdx && harborEnd;
        if (!skipStart && !skipEnd) {
          stepCost += shoreCost;
        }
      }

      const tentativeG = gCurr + stepCost;
      if (tentativeG < gScore[next]) {
        gScore[next] = tentativeG;
        parent[next] = curr;

        // Admissible geodesic lower bound heuristic
        const cosMin = Math.min(rowCosLat[ny], endCosLat);
        const hDx = Math.abs(nx - ex) * duEarth * cosMin;
        const hDy = Math.abs(ny - ey) * dvEarth * cosMin;
        const h = Math.hypot(hDx, hDy) * minH;
        sharedHeap.push(next, tentativeG + h);
      }
    }
  }

  if (!found) return null;

  // Reconstruct cell index chain
  let len = 0;
  let cur = endIdx;
  while (cur !== -1) {
    len++;
    cur = parent[cur];
  }
  const chain = new Int32Array(len);
  cur = endIdx;
  for (let i = len - 1; i >= 0; i--) {
    chain[i] = cur;
    cur = parent[cur];
  }
  return chain;
}

/**
 * Builds a smooth spatial corridor repulsion field around the interior (12%..88%)
 * of one or more existing routes using an O(N) 2-pass Chamfer distance transform.
 */
function buildCorridorPenaltyField(
  grid: PlanningGrid,
  chains: Int32Array[],
  radiusCells: number,
  maxMultiplier: number,
  seaOnlyMultiplier = 1.0
): Float32Array {
  const { cols, rows, count } = grid;
  ensureScratch(count);
  const dist = scratchDist;
  const penalty = scratchPenalty;

  for (let i = 0; i < count; i++) {
    dist[i] = 1e6;
  }

  // Seed interior cells (excluding 12% near Start A and 12% near End B)
  for (let c = 0; c < chains.length; c++) {
    const chain = chains[c];
    const n = chain.length;
    if (n < 5) continue;
    const iStart = Math.max(1, Math.floor(n * 0.12));
    const iEnd = Math.min(n - 2, Math.ceil(n * 0.88));
    for (let i = iStart; i <= iEnd; i++) {
      dist[chain[i]] = 0;
    }
  }

  // Forward pass (top-left -> bottom-right)
  for (let cy = 0; cy < rows; cy++) {
    const rowOff = cy * cols;
    const prevOff = (cy - 1) * cols;
    for (let cx = 0; cx < cols; cx++) {
      const idx = rowOff + cx;
      let d = dist[idx];
      if (d === 0) continue;
      if (cx > 0) {
        const cand = dist[idx - 1] + 1.0;
        if (cand < d) d = cand;
      }
      if (cy > 0) {
        const candU = dist[prevOff + cx] + 1.0;
        if (candU < d) d = candU;
        if (cx > 0) {
          const candUL = dist[prevOff + cx - 1] + SQRT2;
          if (candUL < d) d = candUL;
        }
        if (cx < cols - 1) {
          const candUR = dist[prevOff + cx + 1] + SQRT2;
          if (candUR < d) d = candUR;
        }
      }
      dist[idx] = d;
    }
  }

  // Backward pass (bottom-right -> top-left)
  for (let cy = rows - 1; cy >= 0; cy--) {
    const rowOff = cy * cols;
    const nextOff = (cy + 1) * cols;
    for (let cx = cols - 1; cx >= 0; cx--) {
      const idx = rowOff + cx;
      let d = dist[idx];
      if (d === 0) continue;
      if (cx < cols - 1) {
        const cand = dist[idx + 1] + 1.0;
        if (cand < d) d = cand;
      }
      if (cy < rows - 1) {
        const candD = dist[nextOff + cx] + 1.0;
        if (candD < d) d = candD;
        if (cx > 0) {
          const candDL = dist[nextOff + cx - 1] + SQRT2;
          if (candDL < d) d = candDL;
        }
        if (cx < cols - 1) {
          const candDR = dist[nextOff + cx + 1] + SQRT2;
          if (candDR < d) d = candDR;
        }
      }
      dist[idx] = d;
    }
  }

  const r = Math.max(2, radiusCells);
  const coreR = r * 0.42;
  const spanR = Math.max(1, r - coreR);

  for (let i = 0; i < count; i++) {
    const d = dist[i];
    if (d >= r) {
      penalty[i] = 1.0;
    } else if (d <= coreR) {
      penalty[i] = seaOnlyMultiplier > 1.0 && !grid.isSea[i] ? 1.0 : maxMultiplier;
    } else {
      const t = 1 - (d - coreR) / spanR;
      const smooth = t * t * (3 - 2 * t);
      const mult = 1.0 + (maxMultiplier - 1.0) * smooth;
      penalty[i] = seaOnlyMultiplier > 1.0 && !grid.isSea[i] ? 1.0 : mult;
    }
  }

  return penalty;
}

/**
 * Convert grid cell chain into smoothed, terrain-guarded UV polyline with exact endpoints.
 */
function smoothAndSampleRoutePoints(
  store: TerrainDataStore,
  grid: PlanningGrid,
  chain: Int32Array,
  start: RouteEndpoint,
  end: RouteEndpoint,
  isMaritimeProfile: boolean
): RoutePoint[] {
  const { cols, uMin, vMin, duCell, dvCell } = grid;
  const startUV = lonLatToMercatorUV(start.lon, start.lat);
  const endUVRaw = lonLatToMercatorUV(end.lon, end.lat);
  let endU = endUVRaw.u;
  if (endU - startUV.u > 0.5) endU -= 1.0;
  if (endU - startUV.u < -0.5) endU += 1.0;

  // Initial UV polyline from A* chain, pinned cleanly to exact endpoints
  let pts: RawUVPoint[] = new Array(chain.length);
  for (let i = 0; i < chain.length; i++) {
    const idx = chain[i];
    const cx = idx % cols;
    const cy = (idx - cx) / cols;
    pts[i] = {
      u: uMin + cx * duCell,
      v: vMin + cy * dvCell,
    };
  }
  pts[0] = { u: startUV.u, v: startUV.v };
  pts[pts.length - 1] = { u: endU, v: endUVRaw.v };

  // Two lightweight Chaikin smoothing passes with land/ocean boundary guardrails
  for (let pass = 0; pass < 2; pass++) {
    if (pts.length < 3) break;
    const next: RawUVPoint[] = [pts[0]];

    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const eA = store.sampleElevationMeters(a.u, a.v).elev;
      const eB = store.sampleElevationMeters(b.u, b.v).elev;
      const bothLand = eA > 2 && eB > 2;
      const bothSea = eA <= -2 && eB <= -2;

      const qU = 0.75 * a.u + 0.25 * b.u;
      const qV = clamp(0.75 * a.v + 0.25 * b.v, 0.02, 0.98);
      const rU = 0.25 * a.u + 0.75 * b.u;
      const rV = clamp(0.25 * a.v + 0.75 * b.v, 0.02, 0.98);

      const guardPoint = (candU: number, candV: number, anchor: RawUVPoint): RawUVPoint => {
        const eC = store.sampleElevationMeters(candU, candV).elev;
        // Prevent land routes from smoothing across open ocean bays
        if (bothLand && eC <= -12) {
          return anchor;
        }
        // Prevent maritime sea legs from smoothing across peninsulas
        if (isMaritimeProfile && bothSea && eC > 20) {
          return anchor;
        }
        return { u: candU, v: candV };
      };

      if (i > 0) {
        next.push(guardPoint(qU, qV, a));
      }
      if (i < pts.length - 2) {
        next.push(guardPoint(rU, rV, b));
      }
    }

    next.push(pts[pts.length - 1]);
    pts = next;
  }

  // Convert to lat/lon & decimate/subdivide cleanly to ~50..190 well-spaced points
  const geoRaw: Array<{ lat: number; lon: number; u: number; v: number }> = pts.map((p) => {
    const ll = mercatorUVToLonLat(p.u, p.v);
    return { lat: ll.lat, lon: ll.lon, u: p.u, v: p.v };
  });
  geoRaw[0] = { lat: start.lat, lon: start.lon, u: startUV.u, v: startUV.v };
  geoRaw[geoRaw.length - 1] = { lat: end.lat, lon: end.lon, u: endU, v: endUVRaw.v };

  // Compute cumulative arc length to resample cleanly without losing corners
  const totalApproxKm = (() => {
    let sum = 0;
    for (let i = 1; i < geoRaw.length; i++) {
      sum += haversineKm(geoRaw[i - 1].lat, geoRaw[i - 1].lon, geoRaw[i].lat, geoRaw[i].lon);
    }
    return sum;
  })();

  const minSegKm = clamp(totalApproxKm / 175, 0.4, 38);
  const maxSegKm = clamp(totalApproxKm / 42, 6, 145);

  const filtered: Array<{ lat: number; lon: number; u: number; v: number }> = [geoRaw[0]];
  let accumKm = 0;

  for (let i = 1; i < geoRaw.length - 1; i++) {
    const prev = filtered[filtered.length - 1];
    const curr = geoRaw[i];
    const segKm = haversineKm(prev.lat, prev.lon, curr.lat, curr.lon);
    accumKm += segKm;
    if (accumKm >= minSegKm) {
      // Subdivide very long chords so spherical ribbon curvature stays glued to Earth
      if (segKm > maxSegKm) {
        const steps = Math.ceil(segKm / maxSegKm);
        for (let s = 1; s < steps; s++) {
          const t = s / steps;
          const su = prev.u + (curr.u - prev.u) * t;
          const sv = prev.v + (curr.v - prev.v) * t;
          const ll = mercatorUVToLonLat(su, sv);
          filtered.push({ lat: ll.lat, lon: ll.lon, u: su, v: sv });
        }
      }
      filtered.push(curr);
      accumKm = 0;
    }
  }

  const last = geoRaw[geoRaw.length - 1];
  const prevEnd = filtered[filtered.length - 1];
  const tailKm = haversineKm(prevEnd.lat, prevEnd.lon, last.lat, last.lon);
  if (tailKm > maxSegKm) {
    const steps = Math.ceil(tailKm / maxSegKm);
    for (let s = 1; s < steps; s++) {
      const t = s / steps;
      const su = prevEnd.u + (last.u - prevEnd.u) * t;
      const sv = prevEnd.v + (last.v - prevEnd.v) * t;
      const ll = mercatorUVToLonLat(su, sv);
      filtered.push({ lat: ll.lat, lon: ll.lon, u: su, v: sv });
    }
  }
  filtered.push(last);

  // Sample exact final elevation & water flag for every output point
  const out: RoutePoint[] = new Array(filtered.length);
  for (let i = 0; i < filtered.length; i++) {
    const p = filtered[i];
    const e = store.sampleElevationMeters(p.u, p.v).elev;
    out[i] = {
      lat: p.lat,
      lon: p.lon,
      elev: Math.round(e),
      isSea: e <= 0,
    };
  }
  return out;
}

/**
 * Computes fraction (0..1) of pathB's interior points (12%..88%) that fall within
 * `thresholdKm` of any point on pathA.
 */
function computePathOverlapRatio(
  pathA: RoutePoint[],
  pathB: RoutePoint[],
  thresholdKm: number
): number {
  const nB = pathB.length;
  const nA = pathA.length;
  if (nB < 4 || nA < 2) return 1;

  const iStart = Math.max(1, Math.floor(nB * 0.12));
  const iEnd = Math.min(nB - 2, Math.ceil(nB * 0.88));
  if (iEnd < iStart) return 1;

  // Stride pathA lightly if huge so pairwise check stays < 0.2 ms
  const strideA = nA > 90 ? 2 : 1;
  let totalChecked = 0;
  let overlapped = 0;

  for (let i = iStart; i <= iEnd; i++) {
    const pb = pathB[i];
    totalChecked++;
    let near = false;
    for (let j = 0; j < nA; j += strideA) {
      const pa = pathA[j];
      // Fast lat bounding pre-check (~111 km per degree)
      if (Math.abs(pa.lat - pb.lat) * 111.2 > thresholdKm) continue;
      if (haversineKm(pb.lat, pb.lon, pa.lat, pa.lon) <= thresholdKm) {
        near = true;
        break;
      }
    }
    if (near) overlapped++;
  }

  return totalChecked > 0 ? overlapped / totalChecked : 1;
}

function detectPassesAlongRoute(points: RoutePoint[], distanceKm: number): string[] {
  const radiusKm = clamp(distanceKm * 0.045, 22, 95);
  const hits: Array<{ name: string; orderIdx: number; minDist: number }> = [];

  for (let k = 0; k < PASS_AND_STRAIT_LANDMARKS.length; k++) {
    const lm = PASS_AND_STRAIT_LANDMARKS[k];
    let bestDist = Infinity;
    let bestIdx = 0;

    for (let i = 0; i < points.length; i++) {
      const p = points[i];
      if (Math.abs(p.lat - lm.lat) * 111.2 > radiusKm + 80) continue;
      const d = haversineKm(lm.lat, lm.lon, p.lat, p.lon);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
      // Also check midpoint to next vertex so long segments don't skip narrow passes
      if (i + 1 < points.length) {
        const p2 = points[i + 1];
        const midLat = 0.5 * (p.lat + p2.lat);
        let dLon = p2.lon - p.lon;
        if (dLon > 180) dLon -= 360;
        if (dLon < -180) dLon += 360;
        let midLon = p.lon + 0.5 * dLon;
        if (midLon > 180) midLon -= 360;
        if (midLon < -180) midLon += 360;
        const dm = haversineKm(lm.lat, lm.lon, midLat, midLon);
        if (dm < bestDist) {
          bestDist = dm;
          bestIdx = i;
        }
      }
    }

    if (bestDist <= radiusKm) {
      hits.push({ name: lm.nameZh, orderIdx: bestIdx, minDist: bestDist });
    }
  }

  // Sort along route traversal order (start -> end)
  hits.sort((a, b) => a.orderIdx - b.orderIdx || a.minDist - b.minDist);

  const unique: string[] = [];
  for (let i = 0; i < hits.length && unique.length < 5; i++) {
    if (!unique.includes(hits[i].name)) {
      unique.push(hits[i].name);
    }
  }
  return unique;
}

function sampleGridMetricAtPoint(
  grid: PlanningGrid,
  lat: number,
  lon: number
): { slopeDeg: number; aridity: number; vegetation: number; climate: number } {
  const uv = lonLatToMercatorUV(lon, lat);
  const uMid = 0.5 * (grid.uMin + grid.uMax);
  let u = uv.u;
  // Unwrap u into [uMin, uMax] window cleanly even across the ±180° antimeridian
  while (u - uMid > 0.5) u -= 1.0;
  while (u - uMid < -0.5) u += 1.0;
  const cx = clamp(Math.round((u - grid.uMin) / grid.duCell), 0, grid.cols - 1);
  const cy = clamp(Math.round((uv.v - grid.vMin) / grid.dvCell), 0, grid.rows - 1);
  const idx = cy * grid.cols + cx;
  return {
    slopeDeg: grid.slopeDeg[idx],
    aridity: grid.aridity[idx],
    vegetation: grid.vegetation[idx],
    climate: grid.climate[idx],
  };
}

function finalizeComputedRoute(
  id: string,
  profile: RouteProfile,
  nameZh: string,
  badgeZh: string,
  colorHex: string,
  points: RoutePoint[],
  grid: PlanningGrid,
  bothDeepSea: boolean
): ComputedRoute {
  let distanceKm = 0;
  let seaDistKm = 0;
  let maxElevMeters = 0;
  let maxSlopeDeg = 0;
  let totalDays = 0;
  let portTransitions = 0;

  const baseLandSpeedKmPerDay =
    profile === 'flank_shortcut' ? 35 : profile === 'maritime' ? 30 : 28;
  const seaSpeedKmPerDay = profile === 'flank_shortcut' ? 125 : 110;

  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (p.elev > maxElevMeters) {
      maxElevMeters = p.elev;
    }
    const gm = sampleGridMetricAtPoint(grid, p.lat, p.lon);
    if (!p.isSea && gm.slopeDeg > maxSlopeDeg) {
      maxSlopeDeg = gm.slopeDeg;
    }

    if (i === 0) continue;
    const prev = points[i - 1];
    const segKm = haversineKm(prev.lat, prev.lon, p.lat, p.lon);
    distanceKm += segKm;

    const segIsSea = p.isSea && prev.isSea;
    const isTransition = p.isSea !== prev.isSea;

    if (isTransition) {
      portTransitions++;
      seaDistKm += segKm * 0.5;
      totalDays += segKm / ((baseLandSpeedKmPerDay + seaSpeedKmPerDay) * 0.5);
    } else if (segIsSea) {
      seaDistKm += segKm;
      totalDays += segKm / seaSpeedKmPerDay;
    } else {
      const avgElev = 0.5 * (Math.max(0, prev.elev) + Math.max(0, p.elev));
      const dElev = Math.abs(p.elev - prev.elev);
      const rawSegSlope =
        segKm > 0.1
          ? Math.atan((dElev / (segKm * 1000)) * Math.max(1.0, Math.pow((segKm * 1000) / 80, 0.3))) *
            (180 / Math.PI)
          : 0;
      const effSlope = Math.max(gm.slopeDeg, rawSegSlope);
      if (effSlope > maxSlopeDeg) {
        maxSlopeDeg = effSlope;
      }

      let speedMult = 1.0;
      if (effSlope >= 18) {
        speedMult *= 0.28;
      } else if (effSlope >= 10) {
        speedMult *= 0.46;
      } else if (effSlope >= 4.5) {
        speedMult *= 0.7;
      }

      if (avgElev > 2400) {
        speedMult *= clamp(1.0 - (avgElev - 2400) / 5200, 0.42, 1.0);
      }
      if (gm.climate < 0.09 && gm.vegetation < 0.085) {
        speedMult *= 0.35;
      } else if (gm.aridity > 0.55 && gm.vegetation < 0.14) {
        speedMult *= 0.66;
      } else if (gm.climate > 0.72 && gm.vegetation > 0.44 && gm.aridity < 0.16) {
        speedMult *= 0.58;
      }

      totalDays += segKm / Math.max(6, baseLandSpeedKmPerDay * speedMult);
    }
  }

  // Port embark/disembark staging overhead
  if (portTransitions > 0 && !bothDeepSea) {
    totalDays += Math.min(portTransitions, 4) * 0.65;
  }

  const roundedDistKm =
    distanceKm < 20 ? Math.round(distanceKm * 10) / 10 : Math.round(distanceKm);
  const roundedDays =
    totalDays < 10
      ? Math.max(0.5, Math.round(totalDays * 10) / 10)
      : Math.max(1, Math.round(totalDays));
  const seaRatio = clamp(distanceKm > 1e-4 ? seaDistKm / distanceKm : 0, 0, 1);
  const roundedSlope = Math.round(maxSlopeDeg * 10) / 10;
  const passesZh = detectPassesAlongRoute(points, distanceKm);

  const summaryZh = buildTacticalSummary(
    profile,
    passesZh,
    maxElevMeters,
    roundedSlope,
    seaRatio,
    bothDeepSea
  );

  return {
    id,
    profile,
    nameZh,
    badgeZh,
    colorHex,
    points,
    distanceKm: roundedDistKm,
    marchDays: roundedDays,
    maxElevMeters: Math.round(maxElevMeters),
    maxSlopeDeg: roundedSlope,
    seaRatio: Math.round(seaRatio * 100) / 100,
    passesZh,
    summaryZh,
  };
}

function buildTacticalSummary(
  profile: RouteProfile,
  passesZh: string[],
  maxElevMeters: number,
  maxSlopeDeg: number,
  seaRatio: number,
  bothDeepSea: boolean
): string {
  const passPrefix =
    passesZh.length > 0 ? `途经${passesZh.slice(0, 2).join('、')}，` : '';

  if (bothDeepSea) {
    if (profile === 'maritime') {
      return `${passPrefix}沿最短大圆海域主航道直航，风向海况平稳，适合主力舰队与商船编队。`;
    }
    if (profile === 'flank_shortcut') {
      return `${passPrefix}借偏翼海道机动穿插，可避开正面巡弋水师，适合快船突袭。`;
    }
    return `${passPrefix}大弧度远海迂回航线，航程略增但隐蔽性强，利于护航避险。`;
  }

  if (profile === 'maritime') {
    const seaPct = Math.round(seaRatio * 100);
    return `${passPrefix}海程占比约 ${seaPct}%，依托沿岸良港与顺风海道快速转运兵员辎重，需防海况与敌方水师封锁。`;
  }

  if (profile === 'main_army') {
    if (seaRatio >= 0.15) {
      return `${passPrefix}陆海接力推进，择窄海峡渡海接驳，兼顾大军建制与补给线安全。`;
    }
    if (maxElevMeters < 900 && maxSlopeDeg < 7.5) {
      return `${passPrefix}全程河谷平原坦途，坡缓路畅，最利于重兵主力展开与粮草车队随行。`;
    }
    return `${passPrefix}循低缓山口与河谷通道行进，避开险峻雪峰绝壁，是重兵远征最稳妥主道。`;
  }

  if (profile === 'flank_shortcut') {
    if (maxElevMeters >= 1400 || maxSlopeDeg >= 9.5) {
      return `${passPrefix}翻越山地崎岖小径（最高 ${Math.round(maxElevMeters)}m），坡险难行但直插腹地，宜轻兵奇袭包抄。`;
    }
    return `${passPrefix}避开正面主干道与要塞防线，借侧翼快线轻骑奔袭，出奇制胜。`;
  }

  // wide_bypass
  return `${passPrefix}大范围绕避主副两条走廊，虽路程较长但受阻风险低，适宜侧翼战略迂回或避险转进。`;
}

function buildTrivialRoute(
  store: TerrainDataStore,
  start: RouteEndpoint,
  end: RouteEndpoint,
  directDistKm: number
): ComputedRoute {
  const uv0 = lonLatToMercatorUV(start.lon, start.lat);
  const uv1 = lonLatToMercatorUV(end.lon, end.lat);
  const e0 = Math.round(store.sampleElevationMeters(uv0.u, uv0.v).elev);
  const e1 = Math.round(store.sampleElevationMeters(uv1.u, uv1.v).elev);
  const sea0 = e0 <= 0;
  const sea1 = e1 <= 0;
  const seaRatio = sea0 && sea1 ? 1 : sea0 || sea1 ? 0.5 : 0;
  return {
    id: 'route-1',
    profile: sea0 && sea1 ? 'maritime' : 'main_army',
    nameZh: sea0 && sea1 ? '近海短航' : '主力坦途',
    badgeZh: sea0 && sea1 ? '水师/商船' : '重兵/辎重推荐',
    colorHex: sea0 && sea1 ? '#38bdf8' : '#f4c55c',
    points: [
      { lat: start.lat, lon: start.lon, elev: e0, isSea: sea0 },
      { lat: end.lat, lon: end.lon, elev: e1, isSea: sea1 },
    ],
    distanceKm: Math.round(directDistKm * 10) / 10,
    marchDays: Math.max(0.5, Math.round((directDistKm / 28) * 10) / 10),
    maxElevMeters: Math.max(0, e0, e1),
    maxSlopeDeg: 0,
    seaRatio,
    passesZh: [],
    summaryZh: '起终点相距极近，可直接短途机动衔接。',
  };
}

/**
 * Computes 2–3 genuinely distinct, geographically realistic 1400 AD connecting routes
 * over the real DEM / slope / biome / ocean grid in < 45 ms total.
 */
export function computeMultiRoutes(
  store: TerrainDataStore,
  start: RouteEndpoint,
  end: RouteEndpoint
): ComputedRoute[] {
  const directDistKm = haversineKm(start.lat, start.lon, end.lat, end.lon);
  if (directDistKm < 1.5) {
    return [buildTrivialRoute(store, start, end, directDistKm)];
  }

  const grid = buildPlanningGrid(store, start, end, directDistKm);
  const bothDeepSea = grid.elev[grid.startIdx] < -60 && grid.elev[grid.endIdx] < -60;
  const hasMeaningfulWater = grid.seaCellCount >= Math.max(12, grid.count * 0.025);
  const overlapThresholdKm = clamp(directDistKm * 0.06, 12, 185);

  const results: ComputedRoute[] = [];
  const acceptedChains: Int32Array[] = [];
  const acceptedPointSets: RoutePoint[][] = [];

  // ------------------------------------------------------------------
  // ROUTE 1: Main Army (主力坦途, #f4c55c) or Primary Ocean Lane if both deep sea
  // ------------------------------------------------------------------
  const r1Profile: SearchCostProfile = bothDeepSea
    ? {
        cellFactor: grid.maritimeFactor,
        seaEdgeClimbWeight: 0,
        landClimbKmPer1000m: 8,
        shoreTransitionKm: clamp(directDistKm * 0.08, 25, 140),
        minHeuristicFactor: 0.31,
        allowHarborEndpoints: true,
        penaltyField: null,
      }
    : {
        cellFactor: grid.heavyLandFactor,
        seaEdgeClimbWeight: 0,
        landClimbKmPer1000m: 12.5,
        shoreTransitionKm: clamp(directDistKm * 0.14, 48, 240),
        minHeuristicFactor: 0.9,
        allowHarborEndpoints: true,
        penaltyField: null,
      };

  const chain1 = runGridAStar(grid, r1Profile);
  if (!chain1) {
    return [buildTrivialRoute(store, start, end, directDistKm)];
  }

  const pts1 = smoothAndSampleRoutePoints(store, grid, chain1, start, end, bothDeepSea);
  const route1 = finalizeComputedRoute(
    'route-1',
    bothDeepSea ? 'maritime' : 'main_army',
    bothDeepSea ? '远洋主航线' : '主力坦途',
    bothDeepSea ? '水师/商船主道' : '重兵/辎重推荐',
    bothDeepSea ? '#38bdf8' : '#f4c55c',
    pts1,
    grid,
    bothDeepSea
  );
  results.push(route1);
  acceptedChains.push(chain1);
  acceptedPointSets.push(pts1);

  // ------------------------------------------------------------------
  // ROUTE 2: Flank Shortcut (山地捷径 / 侧翼快线, #ef8a47)
  // Corridor repulsion (2.8x, retry 4.5x if too similar) + halved mountain penalty
  // ------------------------------------------------------------------
  const baseRadius = clamp(Math.round(grid.gridDistCells * 0.16), 5, 15);
  let bestChain2: Int32Array | null = null;
  let bestPts2: RoutePoint[] | null = null;
  let bestOverlap12 = 1.0;

  const r2Attempts = [
    { radius: baseRadius, mult: 2.8 },
    { radius: clamp(Math.round(grid.gridDistCells * 0.24), 7, 22), mult: 4.6 },
  ];

  for (let a = 0; a < r2Attempts.length; a++) {
    const attempt = r2Attempts[a];
    const penalty2 = buildCorridorPenaltyField(grid, [chain1], attempt.radius, attempt.mult);
    const chain2 = runGridAStar(grid, {
      cellFactor: bothDeepSea ? grid.maritimeFactor : grid.lightLandFactor,
      seaEdgeClimbWeight: 0,
      landClimbKmPer1000m: 5.5,
      shoreTransitionKm: bothDeepSea
        ? clamp(directDistKm * 0.08, 25, 140)
        : clamp(directDistKm * 0.12, 42, 210),
      minHeuristicFactor: bothDeepSea ? 0.31 : 0.9,
      allowHarborEndpoints: true,
      penaltyField: penalty2,
    });

    if (!chain2) continue;
    const pts2 = smoothAndSampleRoutePoints(store, grid, chain2, start, end, bothDeepSea);
    const ov = computePathOverlapRatio(pts1, pts2, overlapThresholdKm);
    if (ov < bestOverlap12) {
      bestOverlap12 = ov;
      bestChain2 = chain2;
      bestPts2 = pts2;
    }
    if (ov <= 0.66) break;
  }

  if (bestChain2 && bestPts2 && bestOverlap12 <= 0.8) {
    const provisional = finalizeComputedRoute(
      `route-${results.length + 1}`,
      'flank_shortcut',
      bothDeepSea ? '偏翼快航' : '山地捷径',
      bothDeepSea ? '快船奇袭' : '轻兵奇袭',
      '#ef8a47',
      bestPts2,
      grid,
      bothDeepSea
    );
    // Use evocative naming based on real terrain traversed
    if (!bothDeepSea && provisional.maxElevMeters < 1150 && provisional.maxSlopeDeg < 8.5) {
      provisional.nameZh = '侧翼快线';
      provisional.badgeZh = '轻骑奇袭';
    }
    results.push(provisional);
    acceptedChains.push(bestChain2);
    acceptedPointSets.push(bestPts2);
  }

  // ------------------------------------------------------------------
  // ROUTE 3: Maritime Combined Route (海陆航线, #38bdf8) OR Wide Bypass (远翼迂回, #52d692)
  // ------------------------------------------------------------------
  let addedRoute3 = false;

  if (!bothDeepSea && hasMeaningfulWater) {
    // If Route 1 already used lots of water (island-to-island), mildly discourage exact overlap
    const seaPenalty =
      route1.seaRatio >= 0.45
        ? buildCorridorPenaltyField(
            grid,
            acceptedChains,
            clamp(Math.round(grid.gridDistCells * 0.14), 4, 13),
            1.65,
            1.65
          )
        : null;

    const chainSea = runGridAStar(grid, {
      cellFactor: grid.maritimeFactor,
      seaEdgeClimbWeight: 0,
      landClimbKmPer1000m: 10.5,
      shoreTransitionKm: clamp(directDistKm * 0.065, 22, 130),
      minHeuristicFactor: 0.3,
      allowHarborEndpoints: true,
      penaltyField: seaPenalty,
    });

    if (chainSea) {
      const ptsSea = smoothAndSampleRoutePoints(store, grid, chainSea, start, end, true);
      const seaCandidate = finalizeComputedRoute(
        `route-${results.length + 1}`,
        'maritime',
        '海陆航线',
        '水师/商船',
        '#38bdf8',
        ptsSea,
        grid,
        false
      );

      let maxOv = 0;
      for (let i = 0; i < acceptedPointSets.length; i++) {
        const ov = computePathOverlapRatio(acceptedPointSets[i], ptsSea, overlapThresholdKm);
        if (ov > maxOv) maxOv = ov;
      }

      if (seaCandidate.seaRatio >= 0.18 && maxOv <= 0.78) {
        results.push(seaCandidate);
        acceptedChains.push(chainSea);
        acceptedPointSets.push(ptsSea);
        addedRoute3 = true;
      }
    }
  }

  if (!addedRoute3) {
    // Compute 3rd distinct wide strategic bypass penalizing BOTH Route 1 & Route 2 corridors
    let bestChain3: Int32Array | null = null;
    let bestPts3: RoutePoint[] | null = null;
    let bestMaxOv3 = 1.0;

    const r3Attempts = [
      { radius: clamp(Math.round(grid.gridDistCells * 0.19), 6, 17), mult: 3.1 },
      { radius: clamp(Math.round(grid.gridDistCells * 0.27), 8, 24), mult: 5.4 },
    ];

    for (let a = 0; a < r3Attempts.length; a++) {
      const attempt = r3Attempts[a];
      const penalty3 = buildCorridorPenaltyField(
        grid,
        acceptedChains,
        attempt.radius,
        attempt.mult
      );
      const chain3 = runGridAStar(grid, {
        cellFactor: bothDeepSea ? grid.maritimeFactor : grid.bypassLandFactor,
        seaEdgeClimbWeight: 0,
        landClimbKmPer1000m: 9.0,
        shoreTransitionKm: bothDeepSea
          ? clamp(directDistKm * 0.08, 25, 140)
          : clamp(directDistKm * 0.14, 48, 240),
        minHeuristicFactor: bothDeepSea ? 0.31 : 0.9,
        allowHarborEndpoints: true,
        penaltyField: penalty3,
      });

      if (!chain3) continue;
      const pts3 = smoothAndSampleRoutePoints(store, grid, chain3, start, end, bothDeepSea);

      let maxOv = 0;
      for (let i = 0; i < acceptedPointSets.length; i++) {
        const ov = computePathOverlapRatio(acceptedPointSets[i], pts3, overlapThresholdKm);
        if (ov > maxOv) maxOv = ov;
      }

      if (maxOv < bestMaxOv3) {
        bestMaxOv3 = maxOv;
        bestChain3 = chain3;
        bestPts3 = pts3;
      }
      if (maxOv <= 0.65) break;
    }

    if (bestChain3 && bestPts3 && bestMaxOv3 <= 0.8) {
      const route3 = finalizeComputedRoute(
        `route-${results.length + 1}`,
        'wide_bypass',
        bothDeepSea ? '远海迂回' : '远翼迂回',
        bothDeepSea ? '避敌绕航' : '避险绕行',
        '#52d692',
        bestPts3,
        grid,
        bothDeepSea
      );
      results.push(route3);
    }
  }

  return results;
}
