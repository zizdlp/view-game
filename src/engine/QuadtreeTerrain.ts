import * as THREE from 'three';
import { GLOBE_RADIUS, clamp, mercatorUVToLonLat, sphereNormal } from './geo';
import { RiverSegment, RoadSegment, TerrainDataStore } from './TerrainDataStore';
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

// 32x32 grid = 1,221 verts / 2,176 tris per tile (4x lighter than 64x64; fragment shader computes per-pixel DEM normals!)
const GRID_SEGMENTS = 32;
const MIN_ZOOM = 2;
const MAX_ZOOM = 11;
const SPLIT_THRESHOLD = 0.56;
const MAX_ACTIVE_TILES = 76;
const EQUATOR_ARC = 2 * Math.PI * GLOBE_RADIUS;

// 16 x 8 coarse spatial chunks for frustum + horizon culling & incremental zero-stutter re-elevation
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

interface ChunkVectorSubMesh {
  kind: 'river' | 'road1' | 'road2' | 'road3';
  isRibbon: boolean;
  object: THREE.Object3D;
  geometry: THREE.BufferGeometry;
  pointUVs: Float32Array;
  elevAttr: THREE.BufferAttribute;
}

interface SpatialVectorChunk {
  group: THREE.Group;
  subMeshes: ChunkVectorSubMesh[];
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
 * Shared 32x32 surface grid in [0,1]x[0,1] plus 4 outer skirts (aSkirt = 1)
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

  float globeDay = clamp((dot(N, L) + 0.35) / 1.35, 0.16, 1.0);
  float diff = clamp(dot(N, L), 0.0, 1.0);
  float wrapDiff = clamp((dot(N, L) + 0.22) / 1.22, 0.0, 1.0);
  float orbitalWeight = smoothstep(14.0, 72.0, uCamAlt);
  float limbFresnel = pow(1.0 - max(dot(N, V), 0.0), 3.4);
  float sunLimb = smoothstep(-0.28, 0.45, dot(N, L));

  if (uMapMode < 0.5) {
    vec3 litLin;
    if (uIsSouth > 0.5) {
      vec3 iceCol = vec3(0.91, 0.95, 0.98);
      vec3 sunLight = vec3(1.18, 1.11, 0.98) * mix(wrapDiff, diff, 0.55) * 0.94;
      vec3 snowAmbient = vec3(0.45, 0.54, 0.66) * (0.45 + 0.55 * globeDay);
      litLin = toLinearCap(iceCol) * (snowAmbient + sunLight);
    } else {
      vec3 oceanCol = mix(vec3(0.05, 0.21, 0.37), vec3(0.025, 0.11, 0.23), 0.30);
      float fresnel = pow(1.0 - max(dot(N, V), 0.0), 4.0);
      float wSpec = pow(max(dot(N, H), 0.0), 28.0) * 0.12 * globeDay;
      litLin = toLinearCap(oceanCol) * (0.28 * globeDay + 0.74 * diff);
      litLin += toLinearCap(vec3(0.24, 0.46, 0.65)) * fresnel * 0.24 * globeDay;
      litLin += vec3(1.0, 0.95, 0.88) * wSpec;
    }
    litLin += vec3(0.18, 0.46, 0.88) * limbFresnel * sunLimb * (0.48 * orbitalWeight + 0.10);
    gl_FragColor = vec4(toSRGBCap(acesCap(litLin * 1.08)), 1.0);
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

const SPHERE_RIVER_VERTEX_SHADER = /* glsl */ `
precision highp float;

attribute float aElevM;
attribute float aRank;

uniform float uHeightScale;
uniform float uRiverLift;
uniform float uMaxVisibleRank;

varying float vRankAlpha;

const float GLOBE_R = ${GLOBE_RADIUS.toFixed(4)};

void main() {
  vec3 n = normalize(position);
  float r = GLOBE_R + max(aElevM, 0.0) * uHeightScale + uRiverLift;
  vRankAlpha = 1.0 - smoothstep(uMaxVisibleRank - 1.2, uMaxVisibleRank + 0.2, aRank);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(n * r, 1.0);
}
`;

const SPHERE_RIVER_FRAGMENT_SHADER = /* glsl */ `
precision highp float;

uniform vec3 uRiverColor;
uniform float uRiverOpacity;

varying float vRankAlpha;

void main() {
  float alpha = uRiverOpacity * vRankAlpha;
  if (alpha < 0.02) discard;
  gl_FragColor = vec4(uRiverColor, alpha);
}
`;

const SPHERE_ROAD_LINE_VERTEX_SHADER = /* glsl */ `
precision highp float;

attribute float aElevM;

uniform float uHeightScale;
uniform float uRoadLift;

const float GLOBE_R = ${GLOBE_RADIUS.toFixed(4)};

void main() {
  vec3 n = normalize(position);
  float r = GLOBE_R + max(aElevM, 0.0) * uHeightScale + uRoadLift;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(n * r, 1.0);
}
`;

const SPHERE_ROAD_LINE_FRAGMENT_SHADER = /* glsl */ `
precision highp float;

uniform vec3 uRoadColor;
uniform float uRoadOpacity;

void main() {
  if (uRoadOpacity < 0.015) discard;
  gl_FragColor = vec4(uRoadColor, uRoadOpacity);
}
`;

const SPHERE_ROAD_RIBBON_VERTEX_SHADER = /* glsl */ `
precision highp float;

attribute vec3 aSide;
attribute float aElevM;
attribute vec2 aRibbon;

uniform float uHeightScale;
uniform float uRoadLift;
uniform float uHalfWidth;

varying float vAcross;
varying float vDist;

const float GLOBE_R = ${GLOBE_RADIUS.toFixed(4)};

void main() {
  vec3 n = normalize(position);
  float r = GLOBE_R + max(aElevM, 0.0) * uHeightScale + uRoadLift;
  vec3 wp = n * r + aSide * uHalfWidth;
  vAcross = aRibbon.x;
  vDist = aRibbon.y;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(wp, 1.0);
}
`;

const SPHERE_ROAD_RIBBON_FRAGMENT_SHADER = /* glsl */ `
precision highp float;

uniform vec3 uRoadColor;
uniform vec3 uCasingColor;
uniform float uRoadOpacity;
uniform float uDashed;
uniform float uDashPeriod;

varying float vAcross;
varying float vDist;

void main() {
  if (uRoadOpacity < 0.015) discard;

  float absA = abs(vAcross);
  float fwA = max(fwidth(absA), 0.08);
  float outerAlpha = 1.0 - smoothstep(1.0 - fwA * 1.15, 1.0, absA);

  float dashMask = 1.0;
  if (uDashed > 0.5) {
    float p = vDist / max(uDashPeriod, 0.005);
    float fwP = clamp(fwidth(p), 0.02, 0.22);
    float phase = fract(p);
    dashMask = smoothstep(0.0, fwP * 1.1, phase) * (1.0 - smoothstep(0.55 - fwP * 1.1, 0.55 + fwP * 0.4, phase));
  }

  float coreMask = 1.0 - smoothstep(0.54 - fwA * 0.8, 0.68 + fwA * 0.5, absA);
  float centerSheen = 1.0 + (1.0 - absA) * 0.14;
  vec3 col = mix(uCasingColor, clamp(uRoadColor * centerSheen, 0.0, 1.0), coreMask);

  float alpha = outerAlpha * dashMask * uRoadOpacity;
  if (alpha < 0.02) discard;
  gl_FragColor = vec4(col, alpha);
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

export class QuadtreeTerrain {
  readonly group: THREE.Group;

  private readonly store: TerrainDataStore;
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

  // Shared vector overlay materials (4 shader programs shared across all spatial chunks!)
  private readonly riverMaterial: THREE.ShaderMaterial;
  private readonly roadTier1Material: THREE.ShaderMaterial;
  private readonly roadTier2Material: THREE.ShaderMaterial;
  private readonly roadTier3Material: THREE.ShaderMaterial;

  // Spatially chunked roads & rivers (12x6 lon/lat grid, frustum+horizon culled, incremental re-elevation!)
  private readonly vectorChunks: SpatialVectorChunk[] = [];
  private vectorsInitialized = false;
  private pendingDirtyVisibleCount = 0;

  // Scratch math objects (zero GC per frame)
  private readonly projScreenMatrix = new THREE.Matrix4();
  private readonly frustum = new THREE.Frustum();
  private readonly nodeBox = new THREE.Box3();
  private readonly closestPt = new THREE.Vector3();
  private readonly tempSphere = new THREE.Sphere();
  private readonly activeNodes: QuadNode[] = [];

  private readonly riverColorNatural = new THREE.Color(0x2884b4);
  private readonly riverColorOverlay = new THREE.Color(0x47c0f5);
  private readonly roadPassNatural = new THREE.Color(0xf6c958);
  private readonly roadPassMode = new THREE.Color(0xfff066);
  private readonly roadPassCasing = new THREE.Color(0x2b1c0c);
  private readonly roadTrailNatural = new THREE.Color(0xec9c44);
  private readonly roadTrailMode = new THREE.Color(0xffb547);
  private readonly roadTrailCasing = new THREE.Color(0x301d0e);
  private readonly roadPlainColor = new THREE.Color(0xd8c394);

  constructor(store: TerrainDataStore) {
    this.store = store;
    this.group = new THREE.Group();
    this.group.name = 'SphericalQuadtreeGlobeGroup';

    this.sharedGeometry = createSharedTileGeometry(GRID_SEGMENTS);
    this.sharedUniforms = createSharedTerrainUniforms(store);

    for (let i = 0; i < 40; i++) {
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

    // Shared materials for all spatially chunked vector layers
    this.riverMaterial = new THREE.ShaderMaterial({
      vertexShader: SPHERE_RIVER_VERTEX_SHADER,
      fragmentShader: SPHERE_RIVER_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      uniforms: {
        uHeightScale: { value: 0.0001 },
        uRiverLift: { value: 0.015 },
        uMaxVisibleRank: { value: 4.5 },
        uRiverColor: { value: this.riverColorNatural.clone() },
        uRiverOpacity: { value: 0.55 },
      },
    });

    this.roadTier1Material = new THREE.ShaderMaterial({
      vertexShader: SPHERE_ROAD_LINE_VERTEX_SHADER,
      fragmentShader: SPHERE_ROAD_LINE_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      uniforms: {
        uHeightScale: { value: 0.0001 },
        uRoadLift: { value: 0.02 },
        uRoadColor: { value: this.roadPlainColor.clone() },
        uRoadOpacity: { value: 0.20 },
      },
    });

    this.roadTier2Material = new THREE.ShaderMaterial({
      vertexShader: SPHERE_ROAD_RIBBON_VERTEX_SHADER,
      fragmentShader: SPHERE_ROAD_RIBBON_FRAGMENT_SHADER,
      side: THREE.DoubleSide,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      uniforms: {
        uHeightScale: { value: 0.0001 },
        uRoadLift: { value: 0.02 },
        uHalfWidth: { value: 0.015 },
        uRoadColor: { value: this.roadTrailNatural.clone() },
        uCasingColor: { value: this.roadTrailCasing.clone() },
        uRoadOpacity: { value: 0.80 },
        uDashed: { value: 1.0 },
        uDashPeriod: { value: 0.12 },
      },
    });

    this.roadTier3Material = new THREE.ShaderMaterial({
      vertexShader: SPHERE_ROAD_RIBBON_VERTEX_SHADER,
      fragmentShader: SPHERE_ROAD_RIBBON_FRAGMENT_SHADER,
      side: THREE.DoubleSide,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      uniforms: {
        uHeightScale: { value: 0.0001 },
        uRoadLift: { value: 0.02 },
        uHalfWidth: { value: 0.022 },
        uRoadColor: { value: this.roadPassNatural.clone() },
        uCasingColor: { value: this.roadPassCasing.clone() },
        uRoadOpacity: { value: 0.94 },
        uDashed: { value: 0.0 },
        uDashPeriod: { value: 0.12 },
      },
    });

    this.tryBuildVectorChunks();
  }

  hasPendingReElevation(): boolean {
    return this.pendingDirtyVisibleCount > 0;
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

  /**
   * Partition all global rivers & roads (tiers 1/2/3) into 12x6 spatial sphere chunks
   * so >90% of off-screen & far-hemisphere road triangles are culled every frame,
   * and DEM elevation refreshes update only overlapping visible chunks (<1ms/frame).
   */
  private tryBuildVectorChunks(): void {
    if (
      this.vectorsInitialized ||
      (this.store.rivers.length === 0 && this.store.roadSegments.length === 0)
    ) {
      return;
    }
    this.vectorsInitialized = true;

    const bucketRivers: RiverSegment[][] = Array.from({ length: TOTAL_CHUNKS }, () => []);
    const bucketRoads1: RoadSegment[][] = Array.from({ length: TOTAL_CHUNKS }, () => []);
    const bucketRoads2: RoadSegment[][] = Array.from({ length: TOTAL_CHUNKS }, () => []);
    const bucketRoads3: RoadSegment[][] = Array.from({ length: TOTAL_CHUNKS }, () => []);

    for (let i = 0; i < this.store.rivers.length; i++) {
      const seg = this.store.rivers[i];
      if (seg.p.length < 2) continue;
      const mid = seg.p[seg.p.length >> 1];
      bucketRivers[getChunkIndex(mid[0], mid[1])].push(seg);
    }

    for (let i = 0; i < this.store.roadSegments.length; i++) {
      const seg = this.store.roadSegments[i];
      const nPts = seg.uvs.length >> 1;
      if (nPts < 2) continue;
      const midIdx = (nPts >> 1) * 2;
      const idx = getChunkIndex(seg.uvs[midIdx], seg.uvs[midIdx + 1]);
      if (seg.tier === 3) bucketRoads3[idx].push(seg);
      else if (seg.tier === 2) bucketRoads2[idx].push(seg);
      else bucketRoads1[idx].push(seg);
    }

    for (let c = 0; c < TOTAL_CHUNKS; c++) {
      const rSegs = bucketRivers[c];
      const t1Segs = bucketRoads1[c];
      const t2Segs = bucketRoads2[c];
      const t3Segs = bucketRoads3[c];
      if (rSegs.length === 0 && t1Segs.length === 0 && t2Segs.length === 0 && t3Segs.length === 0) {
        continue;
      }

      const chunkGroup = new THREE.Group();
      chunkGroup.frustumCulled = false;

      const subMeshes: ChunkVectorSubMesh[] = [];
      const bounds = {
        uMin: Infinity,
        uMax: -Infinity,
        vMin: Infinity,
        vMax: -Infinity,
        minX: Infinity,
        minY: Infinity,
        minZ: Infinity,
        maxX: -Infinity,
        maxY: -Infinity,
        maxZ: -Infinity,
        sumNx: 0,
        sumNy: 0,
        sumNz: 0,
        count: 0,
      };

      const expandBounds = (u: number, v: number, nx: number, ny: number, nz: number) => {
        if (u < bounds.uMin) bounds.uMin = u;
        if (u > bounds.uMax) bounds.uMax = u;
        if (v < bounds.vMin) bounds.vMin = v;
        if (v > bounds.vMax) bounds.vMax = v;
        const px = nx * GLOBE_RADIUS;
        const py = ny * GLOBE_RADIUS;
        const pz = nz * GLOBE_RADIUS;
        if (px < bounds.minX) bounds.minX = px;
        if (px > bounds.maxX) bounds.maxX = px;
        if (py < bounds.minY) bounds.minY = py;
        if (py > bounds.maxY) bounds.maxY = py;
        if (pz < bounds.minZ) bounds.minZ = pz;
        if (pz > bounds.maxZ) bounds.maxZ = pz;
        bounds.sumNx += nx;
        bounds.sumNy += ny;
        bounds.sumNz += nz;
        bounds.count++;
      };

      const riverSub = this.buildChunkRivers(rSegs, expandBounds);
      if (riverSub) {
        subMeshes.push(riverSub);
        chunkGroup.add(riverSub.object);
      }

      const r1Sub = this.buildChunkRoadLines(t1Segs, expandBounds);
      if (r1Sub) {
        subMeshes.push(r1Sub);
        chunkGroup.add(r1Sub.object);
      }

      const r2Sub = this.buildChunkRoadRibbon(t2Segs, 2, expandBounds);
      if (r2Sub) {
        subMeshes.push(r2Sub);
        chunkGroup.add(r2Sub.object);
      }

      const r3Sub = this.buildChunkRoadRibbon(t3Segs, 3, expandBounds);
      if (r3Sub) {
        subMeshes.push(r3Sub);
        chunkGroup.add(r3Sub.object);
      }

      if (subMeshes.length === 0 || bounds.count === 0) continue;

      const baseCenter = new THREE.Vector3(
        (bounds.minX + bounds.maxX) * 0.5,
        (bounds.minY + bounds.maxY) * 0.5,
        (bounds.minZ + bounds.maxZ) * 0.5
      );
      const baseRadius =
        Math.hypot(
          bounds.maxX - bounds.minX,
          bounds.maxY - bounds.minY,
          bounds.maxZ - bounds.minZ
        ) * 0.5;

      const nLen = Math.hypot(bounds.sumNx, bounds.sumNy, bounds.sumNz) || 1;
      const nx = bounds.sumNx / nLen;
      const ny = bounds.sumNy / nLen;
      const nz = bounds.sumNz / nLen;
      // Conservative angular radius on sphere for horizon culling
      const angularRadius = Math.min(
        Math.PI * 0.5,
        Math.asin(clamp(baseRadius / GLOBE_RADIUS, 0, 1)) + 0.08
      );

      this.group.add(chunkGroup);
      this.vectorChunks.push({
        group: chunkGroup,
        subMeshes,
        uMin: bounds.uMin,
        uMax: bounds.uMax,
        vMin: bounds.vMin,
        vMax: bounds.vMax,
        nx,
        ny,
        nz,
        angularRadius,
        baseCenter,
        baseRadius,
        dirty: false,
      });
    }
  }

  private buildChunkRivers(
    segs: RiverSegment[],
    expandBounds: (u: number, v: number, nx: number, ny: number, nz: number) => void
  ): ChunkVectorSubMesh | null {
    let segCount = 0;
    for (let i = 0; i < segs.length; i++) {
      const pts = segs[i].p;
      for (let j = 0; j < pts.length - 1; j++) {
        if (Math.abs(pts[j + 1][0] - pts[j][0]) < 0.5) segCount++;
      }
    }
    if (segCount === 0) return null;

    const positions = new Float32Array(segCount * 2 * 3);
    const pointUVs = new Float32Array(segCount * 2 * 2);
    const elevs = new Float32Array(segCount * 2);
    const ranks = new Float32Array(segCount * 2);

    let v = 0;
    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i];
      const pts = seg.p;
      const rank = seg.r;
      for (let j = 0; j < pts.length - 1; j++) {
        const [u0, v0] = pts[j];
        const [u1, v1] = pts[j + 1];
        if (Math.abs(u1 - u0) >= 0.5) continue;

        const ll0 = mercatorUVToLonLat(u0, v0);
        const ll1 = mercatorUVToLonLat(u1, v1);
        const n0 = sphereNormal(ll0.lat, ll0.lon);
        const n1 = sphereNormal(ll1.lat, ll1.lon);
        const e0 = this.store.sampleElevationMeters(u0, v0).elev;
        const e1 = this.store.sampleElevationMeters(u1, v1).elev;

        expandBounds(u0, v0, n0.x, n0.y, n0.z);
        expandBounds(u1, v1, n1.x, n1.y, n1.z);

        positions[v * 3] = n0.x;
        positions[v * 3 + 1] = n0.y;
        positions[v * 3 + 2] = n0.z;
        pointUVs[v * 2] = u0;
        pointUVs[v * 2 + 1] = v0;
        elevs[v] = e0;
        ranks[v] = rank;
        v++;

        positions[v * 3] = n1.x;
        positions[v * 3 + 1] = n1.y;
        positions[v * 3 + 2] = n1.z;
        pointUVs[v * 2] = u1;
        pointUVs[v * 2 + 1] = v1;
        elevs[v] = e1;
        ranks[v] = rank;
        v++;
      }
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const elevAttr = new THREE.BufferAttribute(elevs, 1);
    geom.setAttribute('aElevM', elevAttr);
    geom.setAttribute('aRank', new THREE.BufferAttribute(ranks, 1));

    const lines = new THREE.LineSegments(geom, this.riverMaterial);
    lines.frustumCulled = false;
    lines.renderOrder = 2;

    return {
      kind: 'river',
      isRibbon: false,
      object: lines,
      geometry: geom,
      pointUVs,
      elevAttr,
    };
  }

  private buildChunkRoadLines(
    segs: RoadSegment[],
    expandBounds: (u: number, v: number, nx: number, ny: number, nz: number) => void
  ): ChunkVectorSubMesh | null {
    let segCount = 0;
    for (let i = 0; i < segs.length; i++) {
      const arr = segs[i].uvs;
      const nPts = arr.length >> 1;
      for (let j = 0; j < nPts - 1; j++) {
        if (Math.abs(arr[(j + 1) * 2] - arr[j * 2]) < 0.5) segCount++;
      }
    }
    if (segCount === 0) return null;

    const positions = new Float32Array(segCount * 2 * 3);
    const pointUVs = new Float32Array(segCount * 2 * 2);
    const elevs = new Float32Array(segCount * 2);

    let v = 0;
    for (let i = 0; i < segs.length; i++) {
      const arr = segs[i].uvs;
      const nPts = arr.length >> 1;

      let prevU = arr[0];
      let prevV = arr[1];
      let prevLL = mercatorUVToLonLat(prevU, prevV);
      let prevN = sphereNormal(prevLL.lat, prevLL.lon);
      let prevE = this.store.sampleElevationMeters(prevU, prevV).elev;

      for (let j = 1; j < nPts; j++) {
        const curU = arr[j * 2];
        const curV = arr[j * 2 + 1];
        const curLL = mercatorUVToLonLat(curU, curV);
        const curN = sphereNormal(curLL.lat, curLL.lon);
        const curE = this.store.sampleElevationMeters(curU, curV).elev;

        if (Math.abs(curU - prevU) < 0.5) {
          expandBounds(prevU, prevV, prevN.x, prevN.y, prevN.z);
          expandBounds(curU, curV, curN.x, curN.y, curN.z);

          positions[v * 3] = prevN.x;
          positions[v * 3 + 1] = prevN.y;
          positions[v * 3 + 2] = prevN.z;
          pointUVs[v * 2] = prevU;
          pointUVs[v * 2 + 1] = prevV;
          elevs[v] = prevE;
          v++;

          positions[v * 3] = curN.x;
          positions[v * 3 + 1] = curN.y;
          positions[v * 3 + 2] = curN.z;
          pointUVs[v * 2] = curU;
          pointUVs[v * 2 + 1] = curV;
          elevs[v] = curE;
          v++;
        }

        prevU = curU;
        prevV = curV;
        prevLL = curLL;
        prevN = curN;
        prevE = curE;
      }
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const elevAttr = new THREE.BufferAttribute(elevs, 1);
    geom.setAttribute('aElevM', elevAttr);

    const lines = new THREE.LineSegments(geom, this.roadTier1Material);
    lines.frustumCulled = false;
    lines.renderOrder = 2;

    return {
      kind: 'road1',
      isRibbon: false,
      object: lines,
      geometry: geom,
      pointUVs,
      elevAttr,
    };
  }

  private buildChunkRoadRibbon(
    segs: RoadSegment[],
    tier: 2 | 3,
    expandBounds: (u: number, v: number, nx: number, ny: number, nz: number) => void
  ): ChunkVectorSubMesh | null {
    let totalPts = 0;
    let totalQuads = 0;
    for (let i = 0; i < segs.length; i++) {
      const arr = segs[i].uvs;
      const nPts = arr.length >> 1;
      if (nPts < 2) continue;
      totalPts += nPts;
      for (let j = 0; j < nPts - 1; j++) {
        if (Math.abs(arr[(j + 1) * 2] - arr[j * 2]) < 0.5) totalQuads++;
      }
    }
    if (totalPts === 0 || totalQuads === 0) return null;

    const vertCount = totalPts * 2;
    const positions = new Float32Array(vertCount * 3);
    const sides = new Float32Array(vertCount * 3);
    const elevs = new Float32Array(vertCount);
    const ribbons = new Float32Array(vertCount * 2);
    const pointUVs = new Float32Array(totalPts * 2);
    const indices =
      vertCount < 65535 ? new Uint16Array(totalQuads * 6) : new Uint32Array(totalQuads * 6);

    let ptOffset = 0;
    let iIdx = 0;

    for (let i = 0; i < segs.length; i++) {
      const arr = segs[i].uvs;
      const nPts = arr.length >> 1;
      if (nPts < 2) continue;

      const nxs = new Float32Array(nPts);
      const nys = new Float32Array(nPts);
      const nzs = new Float32Array(nPts);
      const dists = new Float32Array(nPts);

      for (let j = 0; j < nPts; j++) {
        const u = arr[j * 2];
        const v = arr[j * 2 + 1];
        const ll = mercatorUVToLonLat(u, v);
        const n = sphereNormal(ll.lat, ll.lon);
        nxs[j] = n.x;
        nys[j] = n.y;
        nzs[j] = n.z;
        expandBounds(u, v, n.x, n.y, n.z);

        if (j > 0) {
          if (Math.abs(u - arr[(j - 1) * 2]) < 0.5) {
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
        const u = arr[j * 2];
        const v = arr[j * 2 + 1];
        const nx = nxs[j];
        const ny = nys[j];
        const nz = nzs[j];

        let tx = 0;
        let ty = 0;
        let tz = 0;
        if (j > 0 && Math.abs(u - arr[(j - 1) * 2]) < 0.5) {
          const dx = nx - nxs[j - 1];
          const dy = ny - nys[j - 1];
          const dz = nz - nzs[j - 1];
          const len = Math.hypot(dx, dy, dz);
          if (len > 1e-8) {
            tx += dx / len;
            ty += dy / len;
            tz += dz / len;
          }
        }
        if (j < nPts - 1 && Math.abs(arr[(j + 1) * 2] - u) < 0.5) {
          const dx = nxs[j + 1] - nx;
          const dy = nys[j + 1] - ny;
          const dz = nzs[j + 1] - nz;
          const len = Math.hypot(dx, dy, dz);
          if (len > 1e-8) {
            tx += dx / len;
            ty += dy / len;
            tz += dz / len;
          }
        }

        let sx = ny * tz - nz * ty;
        let sy = nz * tx - nx * tz;
        let sz = nx * ty - ny * tx;
        const sLen = Math.hypot(sx, sy, sz);
        if (sLen > 1e-8) {
          sx /= sLen;
          sy /= sLen;
          sz /= sLen;
        } else {
          sx = nz;
          sy = 0;
          sz = -nx;
          const fLen = Math.hypot(sx, sy, sz) || 1;
          sx /= fLen;
          sz /= fLen;
        }

        const elev = this.store.sampleElevationMeters(u, v).elev;
        const pIdx = ptOffset;
        pointUVs[pIdx * 2] = u;
        pointUVs[pIdx * 2 + 1] = v;

        const vL = pIdx * 2;
        const vR = vL + 1;

        positions[vL * 3] = nx;
        positions[vL * 3 + 1] = ny;
        positions[vL * 3 + 2] = nz;
        sides[vL * 3] = -sx;
        sides[vL * 3 + 1] = -sy;
        sides[vL * 3 + 2] = -sz;
        elevs[vL] = elev;
        ribbons[vL * 2] = -1;
        ribbons[vL * 2 + 1] = dists[j];

        positions[vR * 3] = nx;
        positions[vR * 3 + 1] = ny;
        positions[vR * 3 + 2] = nz;
        sides[vR * 3] = sx;
        sides[vR * 3 + 1] = sy;
        sides[vR * 3 + 2] = sz;
        elevs[vR] = elev;
        ribbons[vR * 2] = 1;
        ribbons[vR * 2 + 1] = dists[j];

        ptOffset++;
      }

      for (let j = 0; j < nPts - 1; j++) {
        if (Math.abs(arr[(j + 1) * 2] - arr[j * 2]) >= 0.5) continue;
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
    geom.setAttribute('aRibbon', new THREE.BufferAttribute(ribbons, 2));
    geom.setIndex(new THREE.BufferAttribute(indices, 1));

    const mat = tier === 3 ? this.roadTier3Material : this.roadTier2Material;
    const mesh = new THREE.Mesh(geom, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = tier === 3 ? 3 : 2;

    return {
      kind: tier === 3 ? 'road3' : 'road2',
      isRibbon: true,
      object: mesh,
      geometry: geom,
      pointUVs,
      elevAttr,
    };
  }

  private refreshSingleChunkElevations(chunk: SpatialVectorChunk): void {
    for (let s = 0; s < chunk.subMeshes.length; s++) {
      const sub = chunk.subMeshes[s];
      const arr = sub.elevAttr.array as Float32Array;
      const uvs = sub.pointUVs;
      if (sub.isRibbon) {
        const nPts = uvs.length >> 1;
        for (let i = 0; i < nPts; i++) {
          const e = this.store.sampleElevationMeters(uvs[i * 2], uvs[i * 2 + 1]).elev;
          arr[i * 2] = e;
          arr[i * 2 + 1] = e;
        }
      } else {
        for (let i = 0; i < arr.length; i++) {
          arr[i] = this.store.sampleElevationMeters(uvs[i * 2], uvs[i * 2 + 1]).elev;
        }
      }
      sub.elevAttr.needsUpdate = true;
    }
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

    // Fast 3D Horizon Backface Culling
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
    this.tryBuildVectorChunks();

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
    const isPassMode = modeInt === 2;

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

    // Best-first spherical quadtree traversal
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

    // Mark ONLY spatial vector chunks overlapping newly loaded high-res DEM tiles dirty
    const newlyLoaded = this.store.consumeRecentlyLoadedTiles();
    if (newlyLoaded.length > 0 && this.vectorChunks.length > 0) {
      for (let t = 0; t < newlyLoaded.length; t++) {
        const b = newlyLoaded[t];
        for (let c = 0; c < this.vectorChunks.length; c++) {
          const ch = this.vectorChunks[c];
          if (ch.dirty) continue;
          if (ch.uMax >= b.uMin && ch.uMin <= b.uMax && ch.vMax >= b.vMin && ch.vMin <= b.vMax) {
            ch.dirty = true;
          }
        }
      }
    }

    // Update the 4 shared road/river shader materials ONCE per frame
    const riverFade = THREE.MathUtils.smoothstep(safeAlt, 0.4, 2.2);
    const riverOp = riverFade * (isOverlay ? 0.68 : 0.56);
    const showRivers = riverOp > 0.02;
    this.riverMaterial.uniforms.uHeightScale.value = heightScale;
    this.riverMaterial.uniforms.uRiverLift.value = Math.max(0.003, safeAlt * 0.0014);
    this.riverMaterial.uniforms.uMaxVisibleRank.value =
      safeAlt > 85 ? 3.2 : safeAlt > 28 ? 4.8 : 6.4;
    (this.riverMaterial.uniforms.uRiverColor.value as THREE.Color).copy(
      isOverlay ? this.riverColorOverlay : this.riverColorNatural
    );
    this.riverMaterial.uniforms.uRiverOpacity.value = riverOp;

    const roadLiftBase = Math.max(0.005, safeAlt * 0.0020);
    const plainFade =
      THREE.MathUtils.smoothstep(safeAlt, 3.5, 22.0) *
      (1 - THREE.MathUtils.smoothstep(safeAlt, 90, 175) * 0.5);
    const road1Op = settings.showRoads ? plainFade * (isPassMode ? 0.28 : 0.20) : 0;
    const showRoad1 = road1Op > 0.02;
    this.roadTier1Material.uniforms.uHeightScale.value = heightScale;
    this.roadTier1Material.uniforms.uRoadLift.value = roadLiftBase;
    (this.roadTier1Material.uniforms.uRoadColor.value as THREE.Color).copy(this.roadPlainColor);
    this.roadTier1Material.uniforms.uRoadOpacity.value = road1Op;

    const trailFade = 1 - THREE.MathUtils.smoothstep(safeAlt, 26, 66);
    const road2Op = settings.showRoads ? trailFade * (isPassMode ? 0.90 : 0.80) : 0;
    const showRoad2 = road2Op > 0.02;
    this.roadTier2Material.uniforms.uHeightScale.value = heightScale;
    this.roadTier2Material.uniforms.uRoadLift.value = roadLiftBase;
    this.roadTier2Material.uniforms.uHalfWidth.value = clamp(safeAlt * 0.0013, 0.0012, 0.085);
    (this.roadTier2Material.uniforms.uRoadColor.value as THREE.Color).copy(
      isPassMode ? this.roadTrailMode : this.roadTrailNatural
    );
    this.roadTier2Material.uniforms.uRoadOpacity.value = road2Op;
    this.roadTier2Material.uniforms.uDashPeriod.value = clamp(safeAlt * 0.019, 0.012, 0.52);

    const road3Op = settings.showRoads
      ? (0.62 + 0.34 * (1 - THREE.MathUtils.smoothstep(safeAlt, 36, 165))) *
        (isPassMode ? 1.0 : 0.94)
      : 0;
    const showRoad3 = road3Op > 0.02;
    this.roadTier3Material.uniforms.uHeightScale.value = heightScale;
    this.roadTier3Material.uniforms.uRoadLift.value = roadLiftBase + 0.002;
    this.roadTier3Material.uniforms.uHalfWidth.value = clamp(safeAlt * 0.0021, 0.0018, 0.16);
    (this.roadTier3Material.uniforms.uRoadColor.value as THREE.Color).copy(
      isPassMode ? this.roadPassMode : this.roadPassNatural
    );
    this.roadTier3Material.uniforms.uRoadOpacity.value = road3Op;

    // Frustum + horizon cull spatial chunks & pick AT MOST 1 closest visible dirty chunk to re-elevate (<1ms/frame!)
    let bestDirtyChunk: SpatialVectorChunk | null = null;
    let bestDirtyDistSq = Infinity;
    let visibleDirtyCount = 0;

    for (let c = 0; c < this.vectorChunks.length; c++) {
      const ch = this.vectorChunks[c];
      const maxVisAng = horizonAng + ch.angularRadius + 0.14;
      if (maxVisAng < Math.PI) {
        const dotCam = ch.nx * camDirX + ch.ny * camDirY + ch.nz * camDirZ;
        if (dotCam < Math.cos(maxVisAng)) {
          ch.group.visible = false;
          continue;
        }
      }

      this.tempSphere.center.copy(ch.baseCenter);
      this.tempSphere.radius = ch.baseRadius + maxTerrainY + 0.4;
      if (!this.frustum.intersectsSphere(this.tempSphere)) {
        ch.group.visible = false;
        continue;
      }

      ch.group.visible = true;
      for (let s = 0; s < ch.subMeshes.length; s++) {
        const sub = ch.subMeshes[s];
        if (sub.kind === 'river') sub.object.visible = showRivers;
        else if (sub.kind === 'road1') sub.object.visible = showRoad1;
        else if (sub.kind === 'road2') sub.object.visible = showRoad2;
        else sub.object.visible = showRoad3;
      }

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
      this.refreshSingleChunkElevations(bestDirtyChunk);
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

    this.group.remove(this.northCapMesh, this.southCapMesh, this.atmoMesh, this.starPoints);
    this.northCapGeom.dispose();
    this.southCapGeom.dispose();
    this.northCapMat.dispose();
    this.southCapMat.dispose();
    this.atmoGeom.dispose();
    this.atmoMat.dispose();
    this.starGeom.dispose();
    this.starMat.dispose();

    for (let c = 0; c < this.vectorChunks.length; c++) {
      const ch = this.vectorChunks[c];
      for (let s = 0; s < ch.subMeshes.length; s++) {
        ch.subMeshes[s].geometry.dispose();
      }
      this.group.remove(ch.group);
    }
    this.vectorChunks.length = 0;

    this.riverMaterial.dispose();
    this.roadTier1Material.dispose();
    this.roadTier2Material.dispose();
    this.roadTier3Material.dispose();
  }
}
