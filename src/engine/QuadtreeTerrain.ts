import * as THREE from 'three';
import type { Faction1400 } from '../types/faction';
import { TerrainDetailTextureSet, createTerrainDetailTextures } from './detailTextures';
import { FactionOverlayAssets, buildFactionOverlayAssets } from './FactionOverlayBuilder';
import { GLOBE_RADIUS, clamp, mercatorUVToLonLat, sphereNormal } from './geo';
import { RiverSegment, TerrainDataStore } from './TerrainDataStore';
import {
  SharedTerrainUniforms,
  TerrainRenderSettings,
  TileSphereParams,
  createSharedTerrainUniforms,
  createTileTerrainMaterial,
  mapModeToInt,
  updateSharedTerrainUniforms,
  updateTileTerrainUniforms,
} from './terrainShader';

// 48x48 sculpted mesh = 2,597 verts / 4,800 tris per tile for crisp mountain ridges & canyons at 60 FPS
const GRID_SEGMENTS = 48;
const MIN_ZOOM = 2;
const MAX_ZOOM = 11;
const SPLIT_THRESHOLD = 0.54;
const MAX_ACTIVE_TILES = 84;
const EQUATOR_ARC = 2 * Math.PI * GLOBE_RADIUS;

// 16 x 8 coarse spatial chunks for frustum + horizon culled 3D river ribbons
const CHUNK_COLS = 16;
const CHUNK_ROWS = 8;
const TOTAL_CHUNKS = CHUNK_COLS * CHUNK_ROWS;

interface QuadNode extends TileSphereParams {
  z: number;
  x: number;
  y: number;
  dist: number;
  score: number;
}

interface SpatialRiverChunk {
  mesh: THREE.Mesh;
  geometry: THREE.BufferGeometry;
  pointUVs: Float32Array;
  elevAttr: THREE.BufferAttribute;
  uMin: number;
  uMax: number;
  vMin: number;
  vMax: number;
  nx: number;
  ny: number;
  nz: number;
  angularRadius: number;
  baseCenter: THREE.Vector3;
  baseRadius: number;
  dirty: boolean;
}

/**
 * Shared 48x48 surface grid in [0,1]x[0,1] plus 4 outer skirts (aSkirt = 1)
 * with outward CCW winding (matches right-handed ENU +Up outward on the 3D sphere).
 */
function createSharedTileGeometry(segments: number): THREE.BufferGeometry {
  const vertsPerRow = segments + 1;
  const surfaceVertCount = vertsPerRow * vertsPerRow;
  const skirtVertCount = vertsPerRow * 4;
  const totalVerts = surfaceVertCount + skirtVertCount;

  const positions = new Float32Array(totalVerts * 3);
  const skirts = new Float32Array(totalVerts);

  let vIdx = 0;
  for (let iz = 0; iz <= segments; iz++) {
    const v = iz / segments;
    for (let ix = 0; ix <= segments; ix++) {
      const u = ix / segments;
      positions[vIdx * 3] = u;
      positions[vIdx * 3 + 1] = 0;
      positions[vIdx * 3 + 2] = v;
      skirts[vIdx] = 0;
      vIdx++;
    }
  }

  const northSkirtStart = vIdx;
  for (let ix = 0; ix <= segments; ix++) {
    positions[vIdx * 3] = ix / segments;
    positions[vIdx * 3 + 1] = 0;
    positions[vIdx * 3 + 2] = 0;
    skirts[vIdx] = 1;
    vIdx++;
  }

  const southSkirtStart = vIdx;
  for (let ix = 0; ix <= segments; ix++) {
    positions[vIdx * 3] = ix / segments;
    positions[vIdx * 3 + 1] = 0;
    positions[vIdx * 3 + 2] = 1;
    skirts[vIdx] = 1;
    vIdx++;
  }

  const westSkirtStart = vIdx;
  for (let iz = 0; iz <= segments; iz++) {
    positions[vIdx * 3] = 0;
    positions[vIdx * 3 + 1] = 0;
    positions[vIdx * 3 + 2] = iz / segments;
    skirts[vIdx] = 1;
    vIdx++;
  }

  const eastSkirtStart = vIdx;
  for (let iz = 0; iz <= segments; iz++) {
    positions[vIdx * 3] = 1;
    positions[vIdx * 3 + 1] = 0;
    positions[vIdx * 3 + 2] = iz / segments;
    skirts[vIdx] = 1;
    vIdx++;
  }

  const indices = new Uint16Array(segments * segments * 6 + segments * 4 * 6);
  let iIdx = 0;

  for (let iz = 0; iz < segments; iz++) {
    const row0 = iz * vertsPerRow;
    const row1 = (iz + 1) * vertsPerRow;
    for (let ix = 0; ix < segments; ix++) {
      const a = row0 + ix;
      const b = row0 + ix + 1;
      const c = row1 + ix;
      const d = row1 + ix + 1;
      indices[iIdx++] = a;
      indices[iIdx++] = c;
      indices[iIdx++] = b;
      indices[iIdx++] = b;
      indices[iIdx++] = c;
      indices[iIdx++] = d;
    }
  }

  for (let ix = 0; ix < segments; ix++) {
    const top0 = ix;
    const top1 = ix + 1;
    const bot0 = northSkirtStart + ix;
    const bot1 = northSkirtStart + ix + 1;
    indices[iIdx++] = top0;
    indices[iIdx++] = top1;
    indices[iIdx++] = bot0;
    indices[iIdx++] = top1;
    indices[iIdx++] = bot1;
    indices[iIdx++] = bot0;
  }

  const southRow = segments * vertsPerRow;
  for (let ix = 0; ix < segments; ix++) {
    const top0 = southRow + ix;
    const top1 = southRow + ix + 1;
    const bot0 = southSkirtStart + ix;
    const bot1 = southSkirtStart + ix + 1;
    indices[iIdx++] = top0;
    indices[iIdx++] = bot0;
    indices[iIdx++] = top1;
    indices[iIdx++] = top1;
    indices[iIdx++] = bot0;
    indices[iIdx++] = bot1;
  }

  for (let iz = 0; iz < segments; iz++) {
    const top0 = iz * vertsPerRow;
    const top1 = (iz + 1) * vertsPerRow;
    const bot0 = westSkirtStart + iz;
    const bot1 = westSkirtStart + iz + 1;
    indices[iIdx++] = top0;
    indices[iIdx++] = bot0;
    indices[iIdx++] = top1;
    indices[iIdx++] = top1;
    indices[iIdx++] = bot0;
    indices[iIdx++] = bot1;
  }

  for (let iz = 0; iz < segments; iz++) {
    const top0 = iz * vertsPerRow + segments;
    const top1 = (iz + 1) * vertsPerRow + segments;
    const bot0 = eastSkirtStart + iz;
    const bot1 = eastSkirtStart + iz + 1;
    indices[iIdx++] = top0;
    indices[iIdx++] = top1;
    indices[iIdx++] = bot0;
    indices[iIdx++] = top1;
    indices[iIdx++] = bot1;
    indices[iIdx++] = bot0;
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('aSkirt', new THREE.BufferAttribute(skirts, 1));
  geom.setIndex(new THREE.BufferAttribute(indices, 1));
  return geom;
}

function createPolarCapGeometry(isNorth: boolean, lonSegs = 48, latRings = 4): THREE.BufferGeometry {
  const startLat = isNorth ? 84.75 : -84.75;
  const poleLat = isNorth ? 90.0 : -90.0;
  const vertCount = (latRings + 1) * (lonSegs + 1);
  const positions = new Float32Array(vertCount * 3);

  let v = 0;
  for (let r = 0; r <= latRings; r++) {
    const t = r / latRings;
    const latDeg = startLat + (poleLat - startLat) * t;
    for (let s = 0; s <= lonSegs; s++) {
      const lonDeg = (s / lonSegs) * 360 - 180;
      const n = sphereNormal(latDeg, lonDeg);
      positions[v * 3] = n.x;
      positions[v * 3 + 1] = n.y;
      positions[v * 3 + 2] = n.z;
      v++;
    }
  }

  const indices = new Uint16Array(latRings * lonSegs * 6);
  let i = 0;
  const stride = lonSegs + 1;
  for (let r = 0; r < latRings; r++) {
    for (let s = 0; s < lonSegs; s++) {
      const a = r * stride + s;
      const b = a + 1;
      const c = (r + 1) * stride + s;
      const d = c + 1;
      if (isNorth) {
        indices[i++] = a;
        indices[i++] = b;
        indices[i++] = c;
        indices[i++] = b;
        indices[i++] = d;
        indices[i++] = c;
      } else {
        indices[i++] = a;
        indices[i++] = c;
        indices[i++] = b;
        indices[i++] = b;
        indices[i++] = c;
        indices[i++] = d;
      }
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setIndex(new THREE.BufferAttribute(indices, 1));
  return geom;
}

const POLAR_CAP_VERTEX_SHADER = /* glsl */ `
precision highp float;

uniform float uBaseElevM;
uniform float uHeightScale;

varying vec3 vNormal;
varying vec3 vWorldPos;

const float GLOBE_R = ${GLOBE_RADIUS.toFixed(4)};

void main() {
  vec3 n = normalize(position);
  float r = GLOBE_R + max(uBaseElevM, 0.0) * uHeightScale;
  vec3 wp = n * r;
  vNormal = n;
  vWorldPos = wp;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(wp, 1.0);
}
`;

const POLAR_CAP_FRAGMENT_SHADER = /* glsl */ `
precision highp float;

uniform vec3 uSunDir;
uniform vec3 uCamPos;
uniform float uCamAlt;
uniform float uMapMode;
uniform float uIsSouth;

varying vec3 vNormal;
varying vec3 vWorldPos;

vec3 toLinearCap(vec3 c) {
  return pow(max(c, vec3(0.0001)), vec3(2.2));
}

vec3 toSRGBCap(vec3 c) {
  return pow(max(c, vec3(0.0)), vec3(1.0 / 2.2));
}

vec3 acesCap(vec3 x) {
  const float a = 2.51;
  const float b = 0.03;
  const float c = 2.43;
  const float d = 0.59;
  const float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

void main() {
  vec3 N = normalize(vNormal);
  vec3 L = normalize(uSunDir);
  vec3 V = normalize(uCamPos - vWorldPos);
  vec3 H = normalize(L + V);

  float globeDay = clamp((dot(N, L) + 0.32) / 1.32, 0.14, 1.0);
  float diff = clamp(dot(N, L), 0.0, 1.0);
  float wrapDiff = clamp((dot(N, L) + 0.20) / 1.20, 0.0, 1.0);
  float orbitalWeight = smoothstep(14.0, 72.0, uCamAlt);
  float limbFresnel = pow(1.0 - max(dot(N, V), 0.0), 3.4);
  float sunLimb = smoothstep(-0.28, 0.45, dot(N, L));

  if (uMapMode < 0.5) {
    vec3 litLin;
    if (uIsSouth > 0.5) {
      vec3 iceCol = vec3(0.93, 0.96, 0.99);
      vec3 sunLight = vec3(1.22, 1.11, 0.94) * mix(wrapDiff, diff, 0.62) * 0.96;
      vec3 snowAmbient = vec3(0.46, 0.56, 0.69) * (0.42 + 0.58 * globeDay);
      litLin = toLinearCap(iceCol) * (snowAmbient + sunLight);
    } else {
      vec3 oceanCol = mix(vec3(0.045, 0.20, 0.37), vec3(0.020, 0.10, 0.22), 0.30);
      float fresnel = pow(1.0 - max(dot(N, V), 0.0), 4.0);
      float wSpec = pow(max(dot(N, H), 0.0), 32.0) * 0.13 * globeDay;
      litLin = toLinearCap(oceanCol) * (0.28 * globeDay + 0.74 * diff);
      litLin += toLinearCap(vec3(0.28, 0.54, 0.76)) * fresnel * 0.28 * globeDay;
      litLin += vec3(1.0, 0.95, 0.86) * wSpec;
    }
    litLin += vec3(0.18, 0.48, 0.90) * limbFresnel * sunLimb * (0.48 * orbitalWeight + 0.10);
    vec3 litSRGB = toSRGBCap(acesCap(litLin * 1.08));
    float lum = dot(litSRGB, vec3(0.299, 0.587, 0.114));
    litSRGB = clamp(mix(vec3(lum), litSRGB, 1.07), 0.0, 1.0);
    gl_FragColor = vec4(litSRGB, 1.0);
  } else {
    float shade = 0.58 + 0.48 * diff;
    vec3 col;
    if (uIsSouth > 0.5) {
      col = (uMapMode > 1.5 && uMapMode < 2.5)
        ? vec3(0.42, 0.14, 0.16)
        : (uMapMode > 2.5 ? vec3(0.56, 0.45, 0.40) : vec3(0.90, 0.94, 0.97));
    } else {
      col = (uMapMode > 1.5 && uMapMode < 2.5)
        ? vec3(0.05, 0.14, 0.24)
        : (uMapMode > 2.5 ? vec3(0.06, 0.19, 0.36) : vec3(0.05, 0.20, 0.35));
    }
    gl_FragColor = vec4(clamp(col * shade, 0.0, 1.0), 1.0);
  }
}
`;

const ATMOSPHERE_VERTEX_SHADER = /* glsl */ `
precision highp float;
varying vec3 vWorldPos;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const ATMOSPHERE_FRAGMENT_SHADER = /* glsl */ `
precision highp float;

uniform vec3 uCamPos;
uniform vec3 uSunDir;
uniform float uAtmoOpacity;

varying vec3 vWorldPos;

const float GLOBE_R = ${GLOBE_RADIUS.toFixed(4)};
const float ATMO_R = ${(GLOBE_RADIUS * 1.045).toFixed(4)};

void main() {
  if (uAtmoOpacity < 0.01) discard;
  vec3 dir = normalize(vWorldPos - uCamPos);
  float tClosest = max(0.0, -dot(uCamPos, dir));
  vec3 closestPt = uCamPos + dir * tClosest;
  float dMin = length(closestPt);

  float hNorm = clamp((dMin - GLOBE_R * 0.996) / (ATMO_R - GLOBE_R * 0.996), 0.0, 1.0);
  float density = exp(-hNorm * 5.2) * (1.0 - smoothstep(0.65, 1.0, hNorm));
  vec3 limbN = normalize(closestPt);
  float sunLight = smoothstep(-0.35, 0.45, dot(limbN, normalize(uSunDir)));

  vec3 dayAtmo = mix(vec3(0.32, 0.68, 1.0), vec3(0.14, 0.40, 0.88), hNorm);
  vec3 twilight = vec3(0.24, 0.36, 0.62);
  vec3 col = mix(twilight, dayAtmo, sunLight);
  float alpha = density * (0.18 + 0.82 * sunLight) * uAtmoOpacity;
  if (alpha < 0.004) discard;
  gl_FragColor = vec4(col * alpha, alpha);
}
`;

const STARFIELD_VERTEX_SHADER = /* glsl */ `
precision highp float;

attribute float aSize;
attribute vec3 aColor;

uniform float uStarOpacity;

varying vec3 vColor;
varying float vAlpha;

void main() {
  vColor = aColor;
  vAlpha = uStarOpacity;
  gl_PointSize = aSize;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const STARFIELD_FRAGMENT_SHADER = /* glsl */ `
precision highp float;

varying vec3 vColor;
varying float vAlpha;

void main() {
  if (vAlpha < 0.01) discard;
  vec2 c = gl_PointCoord - vec2(0.5);
  float r2 = dot(c, c);
  if (r2 > 0.25) discard;
  float glow = exp(-r2 * 16.0);
  gl_FragColor = vec4(vColor, glow * vAlpha);
}
`;

// Crisp 3D Sphere-Tangent Shimmering Water-Ribbon Rivers (replaces blurry 2048px cyan blobs!)
const SPHERE_RIVER_RIBBON_VERTEX_SHADER = /* glsl */ `
precision highp float;

attribute vec3 aSide;
attribute float aElevM;
attribute vec3 aRiverData; // x = across [-1, 1], y = arcDist, z = rank (1..6)

uniform float uHeightScale;
uniform float uRiverLift;
uniform float uHalfWidth;
uniform float uMaxVisibleRank;

varying float vAcross;
varying float vDist;
varying float vRankAlpha;
varying vec3 vNormal;
varying vec3 vWorldPos;

const float GLOBE_R = ${GLOBE_RADIUS.toFixed(4)};

void main() {
  vec3 n = normalize(position);
  float rank = aRiverData.z;
  // Major continental rivers (rank 1) are wider & majestic; tributaries (rank 6) stay slender
  float rankWidthScale = mix(1.48, 0.50, clamp((rank - 1.0) / 5.0, 0.0, 1.0));
  float r = GLOBE_R + max(aElevM, 0.0) * uHeightScale + uRiverLift;
  vec3 wp = n * r + aSide * (uHalfWidth * rankWidthScale);

  vAcross = aRiverData.x;
  vDist = aRiverData.y;
  vRankAlpha = 1.0 - smoothstep(uMaxVisibleRank - 1.2, uMaxVisibleRank + 0.3, rank);
  vNormal = n;
  vWorldPos = wp;

  gl_Position = projectionMatrix * modelViewMatrix * vec4(wp, 1.0);
}
`;

const SPHERE_RIVER_RIBBON_FRAGMENT_SHADER = /* glsl */ `
precision highp float;

uniform float uTime;
uniform vec3 uSunDir;
uniform vec3 uCamPos;
uniform float uRiverOpacity;
uniform float uIsOverlay;

varying float vAcross;
varying float vDist;
varying float vRankAlpha;
varying vec3 vNormal;
varying vec3 vWorldPos;

void main() {
  float alphaBase = uRiverOpacity * vRankAlpha;
  if (alphaBase < 0.015) discard;

  float absA = abs(vAcross);
  // Soft organic feathered river bank edge (blends cleanly into valleys without harsh sticker seams!)
  float bankAlpha = 1.0 - smoothstep(0.42, 1.0, absA);
  float alpha = alphaBase * bankAlpha;
  if (alpha < 0.02) discard;

  vec3 N = normalize(vNormal);
  vec3 L = normalize(uSunDir);
  vec3 V = normalize(uCamPos - vWorldPos);
  vec3 H = normalize(L + V);

  float globeDay = clamp((dot(N, L) + 0.32) / 1.32, 0.14, 1.0);
  float diff = clamp(dot(N, L), 0.0, 1.0);
  float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.2);
  // Luminous flowing downstream water shimmer & warm sun sparkle
  float flowRipple = 0.5 + 0.5 * sin(vDist * 48.0 - uTime * 2.0 + absA * 3.5);
  float flowFine = 0.5 + 0.5 * sin(vDist * 110.0 - uTime * 2.8 - absA * 5.0);
  float shimmer = (0.06 + 0.08 * flowRipple * flowFine) * (1.0 - absA * 0.6) * globeDay;
  float glint = pow(max(dot(N, H), 0.0), 36.0) * (0.34 + 0.28 * flowRipple) * (1.0 - absA * 0.65) * globeDay;

  vec3 deepWater = uIsOverlay > 0.5 ? vec3(0.18, 0.58, 0.84) : vec3(0.15, 0.48, 0.66);
  vec3 shallowBank = uIsOverlay > 0.5 ? vec3(0.36, 0.78, 0.96) : vec3(0.30, 0.66, 0.78);
  vec3 waterCol = mix(deepWater, shallowBank, smoothstep(0.18, 0.88, absA));
  waterCol = waterCol * (0.48 * globeDay + 0.62 * diff)
           + vec3(0.36, 0.68, 0.86) * fresnel * 0.24 * globeDay
           + vec3(0.45, 0.78, 0.88) * shimmer
           + vec3(1.0, 0.97, 0.88) * glint;

  gl_FragColor = vec4(clamp(waterCol, 0.0, 1.0), alpha);
}
`;

function createStarfield(starCount = 1500, radius = 520): {
  points: THREE.Points;
  geometry: THREE.BufferGeometry;
  material: THREE.ShaderMaterial;
} {
  const positions = new Float32Array(starCount * 3);
  const colors = new Float32Array(starCount * 3);
  const sizes = new Float32Array(starCount);

  let seed = 133791;
  const rand = (): number => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  for (let i = 0; i < starCount; i++) {
    const u = rand();
    const v = rand();
    const theta = u * 2 * Math.PI;
    const phi = Math.acos(2 * v - 1);
    const sinPhi = Math.sin(phi);
    positions[i * 3] = radius * sinPhi * Math.cos(theta);
    positions[i * 3 + 1] = radius * Math.cos(phi);
    positions[i * 3 + 2] = radius * sinPhi * Math.sin(theta);

    const temp = rand();
    const bright = 0.45 + 0.55 * Math.pow(rand(), 1.8);
    if (temp < 0.25) {
      colors[i * 3] = 0.74 * bright;
      colors[i * 3 + 1] = 0.86 * bright;
      colors[i * 3 + 2] = 1.0 * bright;
    } else if (temp < 0.78) {
      colors[i * 3] = 0.94 * bright;
      colors[i * 3 + 1] = 0.95 * bright;
      colors[i * 3 + 2] = 0.98 * bright;
    } else {
      colors[i * 3] = 1.0 * bright;
      colors[i * 3 + 1] = 0.88 * bright;
      colors[i * 3 + 2] = 0.70 * bright;
    }

    sizes[i] = 1.15 + Math.pow(rand(), 3.2) * 2.1;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));
  geometry.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));

  const material = new THREE.ShaderMaterial({
    vertexShader: STARFIELD_VERTEX_SHADER,
    fragmentShader: STARFIELD_FRAGMENT_SHADER,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uStarOpacity: { value: 0.85 },
    },
  });

  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;
  points.renderOrder = -2;
  return { points, geometry, material };
}

function getChunkIndex(u: number, v: number): number {
  const cx = clamp(Math.floor(u * CHUNK_COLS), 0, CHUNK_COLS - 1);
  const cy = clamp(Math.floor(v * CHUNK_ROWS), 0, CHUNK_ROWS - 1);
  return cy * CHUNK_COLS + cx;
}

/**
 * Lightweight 2-pass Chaikin corner-cutting smoother for 1:10M river polylines.
 * Turns sharp straight segments into graceful meandering curves while preserving endpoints
 * and antimeridian seam splits.
 */
function smoothRiverPolyline(pts: [number, number][], passes = 2): [number, number][] {
  let curr = pts;
  for (let pass = 0; pass < passes; pass++) {
    if (curr.length < 3) break;
    const next: [number, number][] = [];
    next.push(curr[0]);
    for (let i = 0; i < curr.length - 1; i++) {
      const a = curr[i];
      const b = curr[i + 1];
      if (Math.abs(b[0] - a[0]) >= 0.5) {
        // Antimeridian jump: keep exact endpoints on both sides of the break
        next.push(a);
        next.push(b);
        continue;
      }
      next.push([0.75 * a[0] + 0.25 * b[0], 0.75 * a[1] + 0.25 * b[1]]);
      next.push([0.25 * a[0] + 0.75 * b[0], 0.25 * a[1] + 0.75 * b[1]]);
    }
    next.push(curr[curr.length - 1]);
    curr = next;
  }
  return curr;
}

export class QuadtreeTerrain {
  readonly group: THREE.Group;

  private readonly store: TerrainDataStore;
  private readonly detailTextures: TerrainDetailTextureSet;
  private readonly factionAssets: FactionOverlayAssets;
  private readonly sharedGeometry: THREE.BufferGeometry;
  private readonly sharedUniforms: SharedTerrainUniforms;
  private readonly meshPool: THREE.Mesh[] = [];

  private readonly northCapMesh: THREE.Mesh;
  private readonly southCapMesh: THREE.Mesh;
  private readonly northCapGeom: THREE.BufferGeometry;
  private readonly southCapGeom: THREE.BufferGeometry;
  private readonly northCapMat: THREE.ShaderMaterial;
  private readonly southCapMat: THREE.ShaderMaterial;

  private readonly atmoMesh: THREE.Mesh;
  private readonly atmoGeom: THREE.SphereGeometry;
  private readonly atmoMat: THREE.ShaderMaterial;

  private readonly starPoints: THREE.Points;
  private readonly starGeom: THREE.BufferGeometry;
  private readonly starMat: THREE.ShaderMaterial;

  // Spatially chunked 3D shimmering water-ribbon rivers (cleanly culled, zero road clutter!)
  private readonly riverMaterial: THREE.ShaderMaterial;
  private readonly riverChunks: SpatialRiverChunk[] = [];
  private riversInitialized = false;
  private pendingDirtyVisibleCount = 0;

  // Scratch math objects (zero GC per frame)
  private readonly projScreenMatrix = new THREE.Matrix4();
  private readonly frustum = new THREE.Frustum();
  private readonly nodeBox = new THREE.Box3();
  private readonly closestPt = new THREE.Vector3();
  private readonly tempSphere = new THREE.Sphere();
  private readonly activeNodes: QuadNode[] = [];

  constructor(store: TerrainDataStore) {
    this.store = store;
    this.group = new THREE.Group();
    this.group.name = 'SphericalQuadtreeGlobeGroup';

    this.detailTextures = createTerrainDetailTextures();
    this.factionAssets = buildFactionOverlayAssets();
    this.sharedGeometry = createSharedTileGeometry(GRID_SEGMENTS);
    this.sharedUniforms = createSharedTerrainUniforms(store, this.detailTextures, this.factionAssets);

    for (let i = 0; i < 44; i++) {
      this.allocatePooledMesh();
    }

    // North & South Polar Caps
    this.northCapGeom = createPolarCapGeometry(true);
    this.northCapMat = new THREE.ShaderMaterial({
      vertexShader: POLAR_CAP_VERTEX_SHADER,
      fragmentShader: POLAR_CAP_FRAGMENT_SHADER,
      side: THREE.FrontSide,
      uniforms: {
        uBaseElevM: { value: 0 },
        uHeightScale: this.sharedUniforms.uHeightScale,
        uSunDir: this.sharedUniforms.uSunDir,
        uCamPos: this.sharedUniforms.uCamPos,
        uCamAlt: this.sharedUniforms.uCamAlt,
        uMapMode: this.sharedUniforms.uMapMode,
        uIsSouth: { value: 0 },
      },
    });
    this.northCapMesh = new THREE.Mesh(this.northCapGeom, this.northCapMat);
    this.northCapMesh.frustumCulled = false;
    this.group.add(this.northCapMesh);

    this.southCapGeom = createPolarCapGeometry(false);
    this.southCapMat = new THREE.ShaderMaterial({
      vertexShader: POLAR_CAP_VERTEX_SHADER,
      fragmentShader: POLAR_CAP_FRAGMENT_SHADER,
      side: THREE.FrontSide,
      uniforms: {
        uBaseElevM: { value: 2450 },
        uHeightScale: this.sharedUniforms.uHeightScale,
        uSunDir: this.sharedUniforms.uSunDir,
        uCamPos: this.sharedUniforms.uCamPos,
        uCamAlt: this.sharedUniforms.uCamAlt,
        uMapMode: this.sharedUniforms.uMapMode,
        uIsSouth: { value: 1 },
      },
    });
    this.southCapMesh = new THREE.Mesh(this.southCapGeom, this.southCapMat);
    this.southCapMesh.frustumCulled = false;
    this.group.add(this.southCapMesh);

    // Rayleigh Atmospheric Rim Halo
    this.atmoGeom = new THREE.SphereGeometry(GLOBE_RADIUS * 1.045, 64, 40);
    this.atmoMat = new THREE.ShaderMaterial({
      vertexShader: ATMOSPHERE_VERTEX_SHADER,
      fragmentShader: ATMOSPHERE_FRAGMENT_SHADER,
      side: THREE.BackSide,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uCamPos: this.sharedUniforms.uCamPos,
        uSunDir: this.sharedUniforms.uSunDir,
        uAtmoOpacity: { value: 0.9 },
      },
    });
    this.atmoMesh = new THREE.Mesh(this.atmoGeom, this.atmoMat);
    this.atmoMesh.frustumCulled = false;
    this.atmoMesh.renderOrder = 4;
    this.group.add(this.atmoMesh);

    // Deep-Space Starfield
    const stars = createStarfield(1500, 520);
    this.starPoints = stars.points;
    this.starGeom = stars.geometry;
    this.starMat = stars.material;
    this.group.add(this.starPoints);

    // Shared Shimmering 3D Water-Ribbon Material for all spatial river chunks
    this.riverMaterial = new THREE.ShaderMaterial({
      vertexShader: SPHERE_RIVER_RIBBON_VERTEX_SHADER,
      fragmentShader: SPHERE_RIVER_RIBBON_FRAGMENT_SHADER,
      side: THREE.DoubleSide,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
      uniforms: {
        uTime: this.sharedUniforms.uTime,
        uSunDir: this.sharedUniforms.uSunDir,
        uCamPos: this.sharedUniforms.uCamPos,
        uHeightScale: this.sharedUniforms.uHeightScale,
        uRiverLift: { value: 0.008 },
        uHalfWidth: { value: 0.015 },
        uMaxVisibleRank: { value: 4.5 },
        uRiverOpacity: { value: 0.85 },
        uIsOverlay: { value: 0 },
      },
    });

    this.tryBuildRiverChunks();
  }

  hasPendingReElevation(): boolean {
    return this.pendingDirtyVisibleCount > 0;
  }

  sampleFactionAtLonLat(lon: number, lat: number): Faction1400 | null {
    return this.factionAssets.sampleFactionAtLonLat(lon, lat);
  }

  private allocatePooledMesh(): THREE.Mesh {
    const mat = createTileTerrainMaterial(this.sharedUniforms, this.store);
    const mesh = new THREE.Mesh(this.sharedGeometry, mat);
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    mesh.visible = false;
    this.meshPool.push(mesh);
    this.group.add(mesh);
    return mesh;
  }

  private tryBuildRiverChunks(): void {
    if (this.riversInitialized || this.store.rivers.length === 0) return;
    this.riversInitialized = true;

    const buckets: RiverSegment[][] = Array.from({ length: TOTAL_CHUNKS }, () => []);
    for (let i = 0; i < this.store.rivers.length; i++) {
      const seg = this.store.rivers[i];
      if (seg.p.length < 2) continue;
      const mid = seg.p[seg.p.length >> 1];
      buckets[getChunkIndex(mid[0], mid[1])].push({
        n: seg.n,
        r: seg.r,
        p: smoothRiverPolyline(seg.p, 2),
      });
    }

    for (let c = 0; c < TOTAL_CHUNKS; c++) {
      const segs = buckets[c];
      if (segs.length === 0) continue;

      let totalPts = 0;
      let totalQuads = 0;
      for (let i = 0; i < segs.length; i++) {
        const pts = segs[i].p;
        if (pts.length < 2) continue;
        totalPts += pts.length;
        for (let j = 0; j < pts.length - 1; j++) {
          if (Math.abs(pts[j + 1][0] - pts[j][0]) < 0.5) totalQuads++;
        }
      }
      if (totalPts === 0 || totalQuads === 0) continue;

      const vertCount = totalPts * 2;
      const positions = new Float32Array(vertCount * 3);
      const sides = new Float32Array(vertCount * 3);
      const elevs = new Float32Array(vertCount);
      const riverData = new Float32Array(vertCount * 3);
      const pointUVs = new Float32Array(totalPts * 2);
      const indices =
        vertCount < 65535 ? new Uint16Array(totalQuads * 6) : new Uint32Array(totalQuads * 6);

      let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      let sumNx = 0, sumNy = 0, sumNz = 0;

      let ptOffset = 0;
      let iIdx = 0;

      for (let i = 0; i < segs.length; i++) {
        const seg = segs[i];
        const pts = seg.p;
        const rank = seg.r;
        const nPts = pts.length;
        if (nPts < 2) continue;

        const nxs = new Float32Array(nPts);
        const nys = new Float32Array(nPts);
        const nzs = new Float32Array(nPts);
        const dists = new Float32Array(nPts);

        for (let j = 0; j < nPts; j++) {
          const [u, v] = pts[j];
          const ll = mercatorUVToLonLat(u, v);
          const n = sphereNormal(ll.lat, ll.lon);
          nxs[j] = n.x;
          nys[j] = n.y;
          nzs[j] = n.z;

          if (u < uMin) uMin = u;
          if (u > uMax) uMax = u;
          if (v < vMin) vMin = v;
          if (v > vMax) vMax = v;
          const px = n.x * GLOBE_RADIUS;
          const py = n.y * GLOBE_RADIUS;
          const pz = n.z * GLOBE_RADIUS;
          if (px < minX) minX = px;
          if (px > maxX) maxX = px;
          if (py < minY) minY = py;
          if (py > maxY) maxY = py;
          if (pz < minZ) minZ = pz;
          if (pz > maxZ) maxZ = pz;
          sumNx += n.x;
          sumNy += n.y;
          sumNz += n.z;

          if (j > 0) {
            if (Math.abs(u - pts[j - 1][0]) < 0.5) {
              const chord =
                Math.hypot(n.x - nxs[j - 1], n.y - nys[j - 1], n.z - nzs[j - 1]) * GLOBE_RADIUS;
              dists[j] = dists[j - 1] + chord;
            } else {
              dists[j] = 0;
            }
          }
        }

        const basePt = ptOffset;
        for (let j = 0; j < nPts; j++) {
          const [u, v] = pts[j];
          const nx = nxs[j];
          const ny = nys[j];
          const nz = nzs[j];

          let tx = 0, ty = 0, tz = 0;
          if (j > 0 && Math.abs(u - pts[j - 1][0]) < 0.5) {
            const dx = nx - nxs[j - 1], dy = ny - nys[j - 1], dz = nz - nzs[j - 1];
            const len = Math.hypot(dx, dy, dz);
            if (len > 1e-8) { tx += dx / len; ty += dy / len; tz += dz / len; }
          }
          if (j < nPts - 1 && Math.abs(pts[j + 1][0] - u) < 0.5) {
            const dx = nxs[j + 1] - nx, dy = nys[j + 1] - ny, dz = nzs[j + 1] - nz;
            const len = Math.hypot(dx, dy, dz);
            if (len > 1e-8) { tx += dx / len; ty += dy / len; tz += dz / len; }
          }

          let sx = ny * tz - nz * ty;
          let sy = nz * tx - nx * tz;
          let sz = nx * ty - ny * tx;
          const sLen = Math.hypot(sx, sy, sz);
          if (sLen > 1e-8) {
            sx /= sLen; sy /= sLen; sz /= sLen;
          } else {
            sx = nz; sy = 0; sz = -nx;
            const fLen = Math.hypot(sx, sy, sz) || 1;
            sx /= fLen; sz /= fLen;
          }

          const elev = this.store.sampleElevationMeters(u, v).elev;
          const pIdx = ptOffset;
          pointUVs[pIdx * 2] = u;
          pointUVs[pIdx * 2 + 1] = v;

          const vL = pIdx * 2;
          const vR = vL + 1;

          positions[vL * 3] = nx; positions[vL * 3 + 1] = ny; positions[vL * 3 + 2] = nz;
          sides[vL * 3] = -sx; sides[vL * 3 + 1] = -sy; sides[vL * 3 + 2] = -sz;
          elevs[vL] = elev;
          riverData[vL * 3] = -1; riverData[vL * 3 + 1] = dists[j]; riverData[vL * 3 + 2] = rank;

          positions[vR * 3] = nx; positions[vR * 3 + 1] = ny; positions[vR * 3 + 2] = nz;
          sides[vR * 3] = sx; sides[vR * 3 + 1] = sy; sides[vR * 3 + 2] = sz;
          elevs[vR] = elev;
          riverData[vR * 3] = 1; riverData[vR * 3 + 1] = dists[j]; riverData[vR * 3 + 2] = rank;

          ptOffset++;
        }

        for (let j = 0; j < nPts - 1; j++) {
          if (Math.abs(pts[j + 1][0] - pts[j][0]) >= 0.5) continue;
          const l0 = (basePt + j) * 2;
          const r0 = l0 + 1;
          const l1 = l0 + 2;
          const r1 = l0 + 3;
          indices[iIdx++] = l0;
          indices[iIdx++] = l1;
          indices[iIdx++] = r0;
          indices[iIdx++] = r0;
          indices[iIdx++] = l1;
          indices[iIdx++] = r1;
        }
      }

      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geom.setAttribute('aSide', new THREE.BufferAttribute(sides, 3));
      const elevAttr = new THREE.BufferAttribute(elevs, 1);
      geom.setAttribute('aElevM', elevAttr);
      geom.setAttribute('aRiverData', new THREE.BufferAttribute(riverData, 3));
      geom.setIndex(new THREE.BufferAttribute(indices, 1));

      const mesh = new THREE.Mesh(geom, this.riverMaterial);
      mesh.frustumCulled = false;
      mesh.renderOrder = 2;
      this.group.add(mesh);

      const baseCenter = new THREE.Vector3(
        (minX + maxX) * 0.5,
        (minY + maxY) * 0.5,
        (minZ + maxZ) * 0.5
      );
      const baseRadius = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) * 0.5;
      const nLen = Math.hypot(sumNx, sumNy, sumNz) || 1;
      const angularRadius = Math.min(
        Math.PI * 0.5,
        Math.asin(clamp(baseRadius / GLOBE_RADIUS, 0, 1)) + 0.08
      );

      this.riverChunks.push({
        mesh,
        geometry: geom,
        pointUVs,
        elevAttr,
        uMin,
        uMax,
        vMin,
        vMax,
        nx: sumNx / nLen,
        ny: sumNy / nLen,
        nz: sumNz / nLen,
        angularRadius,
        baseCenter,
        baseRadius,
        dirty: false,
      });
    }
  }

  private refreshSingleRiverChunk(chunk: SpatialRiverChunk): void {
    const arr = chunk.elevAttr.array as Float32Array;
    const uvs = chunk.pointUVs;
    const nPts = uvs.length >> 1;
    for (let i = 0; i < nPts; i++) {
      const e = this.store.sampleElevationMeters(uvs[i * 2], uvs[i * 2 + 1]).elev;
      arr[i * 2] = e;
      arr[i * 2 + 1] = e;
    }
    chunk.elevAttr.needsUpdate = true;
    chunk.dirty = false;
  }

  private evaluateNode(
    z: number,
    x: number,
    y: number,
    maxTerrainY: number,
    camPos: THREE.Vector3,
    camDirX: number,
    camDirY: number,
    camDirZ: number,
    horizonAng: number
  ): QuadNode | null {
    const nTiles = 1 << z;
    const uvSpan = 1 / nTiles;
    const u0 = x * uvSpan;
    const v0 = y * uvSpan;
    const uC = u0 + uvSpan * 0.5;
    const vC = v0 + uvSpan * 0.5;

    const lonC = (uC * 2 - 1) * Math.PI;
    const yMercC = Math.PI * (1 - 2 * vC);
    const sinhYC = Math.sinh(yMercC);
    const latC = Math.atan(sinhYC);

    const sinLonC = Math.sin(lonC);
    const cosLonC = Math.cos(lonC);
    const sinLatC = Math.sin(latC);
    const cosLatC = Math.cos(latC);

    const nxC = cosLatC * sinLonC;
    const nyC = sinLatC;
    const nzC = cosLatC * cosLonC;

    const tileArcSize = (EQUATOR_ARC * Math.max(0.2, cosLatC)) / nTiles;

    const patchHalfAng = Math.min(Math.PI * 0.5, (tileArcSize * 0.9) / GLOBE_RADIUS);
    const maxVisAng = horizonAng + patchHalfAng + 0.16;
    if (maxVisAng < Math.PI) {
      const dotCam = nxC * camDirX + nyC * camDirY + nzC * camDirZ;
      if (dotCam < Math.cos(maxVisAng)) {
        return null;
      }
    }

    const lon0 = (u0 * 2 - 1) * Math.PI;
    const lon1 = ((u0 + uvSpan) * 2 - 1) * Math.PI;
    const lat0 = Math.atan(Math.sinh(Math.PI * (1 - 2 * v0)));
    const lat1 = Math.atan(Math.sinh(Math.PI * (1 - 2 * (v0 + uvSpan))));

    const sLons0 = Math.sin(lon0), cLons0 = Math.cos(lon0);
    const sLons2 = Math.sin(lon1), cLons2 = Math.cos(lon1);
    const sLats0 = Math.sin(lat0), cLats0 = Math.cos(lat0);
    const sLats2 = Math.sin(lat1), cLats2 = Math.cos(lat1);

    const skirtDrop = Math.max(tileArcSize * 0.044, 0.006);
    const rMin = GLOBE_RADIUS - skirtDrop;
    const rMax = GLOBE_RADIUS + maxTerrainY;

    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

    for (let li = 0; li < 3; li++) {
      const sLat = li === 0 ? sLats0 : li === 1 ? sinLatC : sLats2;
      const cLat = li === 0 ? cLats0 : li === 1 ? cosLatC : cLats2;
      for (let lj = 0; lj < 3; lj++) {
        const sLon = lj === 0 ? sLons0 : lj === 1 ? sinLonC : sLons2;
        const cLon = lj === 0 ? cLons0 : lj === 1 ? cosLonC : cLons2;
        const nx = cLat * sLon;
        const ny = sLat;
        const nz = cLat * cLon;

        const xA = nx * rMin, yA = ny * rMin, zA = nz * rMin;
        const xB = nx * rMax, yB = ny * rMax, zB = nz * rMax;

        if (xA < minX) minX = xA;
        if (xA > maxX) maxX = xA;
        if (yA < minY) minY = yA;
        if (yA > maxY) maxY = yA;
        if (zA < minZ) minZ = zA;
        if (zA > maxZ) maxZ = zA;

        if (xB < minX) minX = xB;
        if (xB > maxX) maxX = xB;
        if (yB < minY) minY = yB;
        if (yB > maxY) maxY = yB;
        if (zB < minZ) minZ = zB;
        if (zB > maxZ) maxZ = zB;
      }
    }

    this.nodeBox.min.set(minX, minY, minZ);
    this.nodeBox.max.set(maxX, maxY, maxZ);

    if (!this.frustum.intersectsBox(this.nodeBox)) {
      return null;
    }

    this.nodeBox.clampPoint(camPos, this.closestPt);
    const dist = Math.max(this.closestPt.distanceTo(camPos), 0.001);
    const score = tileArcSize / dist;

    return {
      z,
      x,
      y,
      u0,
      v0,
      uvSpan,
      centerX: nxC * GLOBE_RADIUS,
      centerY: nyC * GLOBE_RADIUS,
      centerZ: nzC * GLOBE_RADIUS,
      sinLonC,
      cosLonC,
      sinLatC,
      cosLatC,
      yMercC,
      sinhYC,
      tileArcSize,
      dist,
      score,
    };
  }

  update(
    camera: THREE.PerspectiveCamera,
    cameraAltitude: number,
    _targetLonLat: { lon: number; lat: number },
    timeSec: number,
    heightScale: number,
    settings: TerrainRenderSettings
  ): { visibleTiles: number; maxTileZoom: number } {
    this.tryBuildRiverChunks();

    const safeAlt = Math.max(cameraAltitude, 0.05);

    updateSharedTerrainUniforms(
      this.sharedUniforms,
      timeSec,
      heightScale,
      safeAlt,
      settings,
      this.store
    );

    const modeInt = mapModeToInt(settings.mapMode);
    const isNatural = modeInt === 0;
    const isOverlay = modeInt > 0;

    this.atmoMat.uniforms.uAtmoOpacity.value =
      THREE.MathUtils.smoothstep(safeAlt, 10.0, 42.0) * (isNatural ? 0.92 : 0.45);
    this.atmoMesh.visible = this.atmoMat.uniforms.uAtmoOpacity.value > 0.01;

    this.starMat.uniforms.uStarOpacity.value = THREE.MathUtils.smoothstep(safeAlt, 20.0, 72.0) * 0.92;
    this.starPoints.visible = this.starMat.uniforms.uStarOpacity.value > 0.01;

    camera.updateMatrixWorld();
    this.projScreenMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.projScreenMatrix);

    const camPos = camera.position;
    const camDistOrigin = Math.max(camPos.length(), GLOBE_RADIUS + 0.01);
    const invCamDist = 1 / camDistOrigin;
    const camDirX = camPos.x * invCamDist;
    const camDirY = camPos.y * invCamDist;
    const camDirZ = camPos.z * invCamDist;
    const horizonAng = Math.acos(clamp(GLOBE_RADIUS / camDistOrigin, -1, 1));

    const maxTerrainY = Math.max(9200 * heightScale, 0.25);

    this.activeNodes.length = 0;
    const rootGrid = 1 << MIN_ZOOM;

    for (let ry = 0; ry < rootGrid; ry++) {
      for (let rx = 0; rx < rootGrid; rx++) {
        const node = this.evaluateNode(
          MIN_ZOOM,
          rx,
          ry,
          maxTerrainY,
          camPos,
          camDirX,
          camDirY,
          camDirZ,
          horizonAng
        );
        if (node) this.activeNodes.push(node);
      }
    }

    while (this.activeNodes.length + 3 <= MAX_ACTIVE_TILES) {
      let bestIdx = -1;
      let bestScore = SPLIT_THRESHOLD;

      for (let i = 0; i < this.activeNodes.length; i++) {
        const node = this.activeNodes[i];
        if (node.z < MAX_ZOOM && node.score > bestScore) {
          bestScore = node.score;
          bestIdx = i;
        }
      }

      if (bestIdx === -1) break;

      const parent = this.activeNodes[bestIdx];
      const last = this.activeNodes.pop()!;
      if (bestIdx < this.activeNodes.length) {
        this.activeNodes[bestIdx] = last;
      }

      const childZ = parent.z + 1;
      const baseX = parent.x * 2;
      const baseY = parent.y * 2;

      for (let dy = 0; dy < 2; dy++) {
        for (let dx = 0; dx < 2; dx++) {
          const child = this.evaluateNode(
            childZ,
            baseX + dx,
            baseY + dy,
            maxTerrainY,
            camPos,
            camDirX,
            camDirY,
            camDirZ,
            horizonAng
          );
          if (child) this.activeNodes.push(child);
        }
      }
    }

    this.activeNodes.sort((a, b) => a.dist - b.dist);

    const visibleCount = this.activeNodes.length;
    while (this.meshPool.length < visibleCount) {
      this.allocatePooledMesh();
    }

    let maxTileZoom = 3;
    for (let i = 0; i < visibleCount; i++) {
      const node = this.activeNodes[i];
      const dem = this.store.getTileDem(node.z, node.x, node.y, true);
      if (dem.sourceZoom > maxTileZoom) {
        maxTileZoom = dem.sourceZoom;
      }

      const mesh = this.meshPool[i];
      mesh.position.set(node.centerX, node.centerY, node.centerZ);
      mesh.updateMatrix();
      updateTileTerrainUniforms(mesh.material as THREE.ShaderMaterial, node, dem);
      mesh.visible = true;
    }

    for (let i = visibleCount; i < this.meshPool.length; i++) {
      this.meshPool[i].visible = false;
    }

    // Mark ONLY river chunks overlapping newly loaded DEM tiles dirty
    const newlyLoaded = this.store.consumeRecentlyLoadedTiles();
    if (newlyLoaded.length > 0 && this.riverChunks.length > 0) {
      for (let t = 0; t < newlyLoaded.length; t++) {
        const b = newlyLoaded[t];
        for (let c = 0; c < this.riverChunks.length; c++) {
          const ch = this.riverChunks[c];
          if (ch.dirty) continue;
          if (ch.uMax >= b.uMin && ch.uMin <= b.uMax && ch.vMax >= b.vMin && ch.vMin <= b.vMax) {
            ch.dirty = true;
          }
        }
      }
    }

    // Update shimmering 3D river ribbon uniforms
    const riverOp =
      (0.62 + 0.32 * (1 - THREE.MathUtils.smoothstep(safeAlt, 22, 130))) * (isOverlay ? 0.94 : 0.90);
    this.riverMaterial.uniforms.uRiverLift.value = Math.max(0.00055, safeAlt * 0.0014);
    this.riverMaterial.uniforms.uHalfWidth.value = clamp(safeAlt * 0.0024, 0.0026, 0.082);
    this.riverMaterial.uniforms.uMaxVisibleRank.value =
      safeAlt > 85 ? 3.2 : safeAlt > 28 ? 4.8 : 6.4;
    this.riverMaterial.uniforms.uRiverOpacity.value = riverOp;
    this.riverMaterial.uniforms.uIsOverlay.value = isOverlay ? 1.0 : 0.0;

    // Frustum + horizon cull river chunks & refresh at most 1 visible dirty chunk per frame (<0.3ms!)
    let bestDirtyChunk: SpatialRiverChunk | null = null;
    let bestDirtyDistSq = Infinity;
    let visibleDirtyCount = 0;

    for (let c = 0; c < this.riverChunks.length; c++) {
      const ch = this.riverChunks[c];
      const maxVisAng = horizonAng + ch.angularRadius + 0.14;
      if (maxVisAng < Math.PI) {
        const dotCam = ch.nx * camDirX + ch.ny * camDirY + ch.nz * camDirZ;
        if (dotCam < Math.cos(maxVisAng)) {
          ch.mesh.visible = false;
          continue;
        }
      }

      this.tempSphere.center.copy(ch.baseCenter);
      this.tempSphere.radius = ch.baseRadius + maxTerrainY + 0.35;
      if (!this.frustum.intersectsSphere(this.tempSphere)) {
        ch.mesh.visible = false;
        continue;
      }

      ch.mesh.visible = riverOp > 0.02;

      if (ch.dirty) {
        visibleDirtyCount++;
        const dSq = camPos.distanceToSquared(ch.baseCenter);
        if (dSq < bestDirtyDistSq) {
          bestDirtyDistSq = dSq;
          bestDirtyChunk = ch;
        }
      }
    }

    if (bestDirtyChunk) {
      this.refreshSingleRiverChunk(bestDirtyChunk);
      visibleDirtyCount--;
    }
    this.pendingDirtyVisibleCount = visibleDirtyCount;

    return {
      visibleTiles: visibleCount,
      maxTileZoom,
    };
  }

  dispose(): void {
    for (let i = 0; i < this.meshPool.length; i++) {
      const mesh = this.meshPool[i];
      (mesh.material as THREE.Material).dispose();
      this.group.remove(mesh);
    }
    this.meshPool.length = 0;
    this.sharedGeometry.dispose();
    this.detailTextures.dispose();
    this.factionAssets.dispose();

    this.group.remove(this.northCapMesh, this.southCapMesh, this.atmoMesh, this.starPoints);
    this.northCapGeom.dispose();
    this.southCapGeom.dispose();
    this.northCapMat.dispose();
    this.southCapMat.dispose();
    this.atmoGeom.dispose();
    this.atmoMat.dispose();
    this.starGeom.dispose();
    this.starMat.dispose();

    for (let c = 0; c < this.riverChunks.length; c++) {
      const ch = this.riverChunks[c];
      this.group.remove(ch.mesh);
      ch.geometry.dispose();
    }
    this.riverChunks.length = 0;
    this.riverMaterial.dispose();
  }
}
