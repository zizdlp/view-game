import * as THREE from 'three';
import { MapMode } from '../types/terrain';
import { GLOBE_RADIUS } from './geo';
import { TerrainDataStore, TileDemLookup } from './TerrainDataStore';

export interface TerrainRenderSettings {
  mapMode: MapMode;
  showHex: boolean;
  showRoads: boolean;
  hexSpacingWorld: number;
  sunDir: THREE.Vector3;
  hoverMercUV: THREE.Vector2;
  selectedMercUV: THREE.Vector2;
  hasHover: boolean;
  hasSelected: boolean;
  cameraPos: THREE.Vector3;
  fogColor: THREE.Color;
}

export interface SharedTerrainUniforms {
  uTime: { value: number };
  uHeightScale: { value: number };
  uMapMode: { value: number };
  uShowHex: { value: number };
  uShowRoads: { value: number };
  uHexSpacing: { value: number };
  uSunDir: { value: THREE.Vector3 };
  uHoverMercUV: { value: THREE.Vector2 };
  uSelectedMercUV: { value: THREE.Vector2 };
  uHasHover: { value: number };
  uHasSelected: { value: number };
  uCamPos: { value: THREE.Vector3 };
  uCamAlt: { value: number };
  uFogColor: { value: THREE.Color };
  uBaseDemTex: { value: THREE.Texture };
  uBiomeTex: { value: THREE.Texture };
  uAlbedoTex: { value: THREE.Texture };
  uRoadsTex: { value: THREE.Texture };
}

export function mapModeToInt(mode: MapMode): number {
  switch (mode) {
    case 'natural':
      return 0;
    case 'biome':
      return 1;
    case 'passability':
      return 2;
    case 'elevation':
      return 3;
  }
}

const COMMON_DEM_GLSL = /* glsl */ `
float decodeTerrarium(vec3 rgb) {
  return dot(rgb, vec3(65280.0, 255.0, 0.99609375)) - 32768.0;
}

float sampleDemBilinear(sampler2D demTex, vec2 uv, float texSize) {
  vec2 coord = uv * texSize - 0.5;
  vec2 i0 = floor(coord);
  vec2 f = fract(coord);
  vec2 maxIdx = vec2(texSize - 1.0);
  float wrapX = step(1024.0, texSize);

  float x0 = mix(clamp(i0.x, 0.0, maxIdx.x), mod(i0.x + texSize, texSize), wrapX);
  float x1 = mix(clamp(i0.x + 1.0, 0.0, maxIdx.x), mod(i0.x + 1.0 + texSize, texSize), wrapX);
  float y0 = clamp(i0.y, 0.0, maxIdx.y);
  float y1 = clamp(i0.y + 1.0, 0.0, maxIdx.y);

  float invSize = 1.0 / texSize;
  float h00 = decodeTerrarium(texture2D(demTex, (vec2(x0, y0) + 0.5) * invSize).rgb);
  float h10 = decodeTerrarium(texture2D(demTex, (vec2(x1, y0) + 0.5) * invSize).rgb);
  float h01 = decodeTerrarium(texture2D(demTex, (vec2(x0, y1) + 0.5) * invSize).rgb);
  float h11 = decodeTerrarium(texture2D(demTex, (vec2(x1, y1) + 0.5) * invSize).rgb);

  float hx0 = mix(h00, h10, f.x);
  float hx1 = mix(h01, h11, f.x);
  return mix(hx0, hx1, f.y);
}
`;

const TERRAIN_VERTEX_SHADER = /* glsl */ `
precision highp float;

attribute float aSkirt;

uniform vec4 uTileUvRect;
uniform vec3 uTileCenter;
uniform vec2 uCenterSinCosLon;
uniform vec2 uCenterSinCosLat;
uniform float uCenterYMerc;
uniform float uCenterSinhY;
uniform float uTileArcSize;
uniform sampler2D uDemTex;
uniform vec4 uDemUvRect;
uniform float uDemTexSize;
uniform float uHeightScale;

varying vec3 vWorldPos;
varying vec3 vSphereNormal;
varying vec2 vMercUV;
varying vec2 vDemUV;
varying float vElevM;
varying float vSkirt;

${COMMON_DEM_GLSL}

const float PI = 3.14159265359;
const float GLOBE_R = ${GLOBE_RADIUS.toFixed(4)};

float sinhExact(float x) {
  if (abs(x) < 0.08) {
    float x2 = x * x;
    return x * (1.0 + x2 * (0.16666667 + x2 * 0.008333333));
  }
  float e = exp(clamp(x, -8.0, 8.0));
  return 0.5 * (e - 1.0 / e);
}

float coshSafe(float x) {
  float e = exp(clamp(x, -8.0, 8.0));
  return 0.5 * (e + 1.0 / e);
}

void main() {
  vec2 localUV = position.xz;
  vec2 mercUV = uTileUvRect.xy + localUV * uTileUvRect.zw;
  vec2 demUV = uDemUvRect.xy + localUV * uDemUvRect.zw;

  // Cancellation-free Float64-RTE spherical delta from tile center (zero Z11 jitter!)
  float dLon = (localUV.x - 0.5) * uTileUvRect.z * (2.0 * PI);
  float dY = -2.0 * PI * (localUV.y - 0.5) * uTileUvRect.w;
  float yMerc = uCenterYMerc + dY;
  float yMid = uCenterYMerc + 0.5 * dY;

  float sinhY = sinhExact(yMerc);
  float dLatNum = 2.0 * coshSafe(yMid) * sinhExact(0.5 * dY);
  float dLatDen = 1.0 + sinhY * uCenterSinhY;
  float dLat = atan(dLatNum, max(dLatDen, 0.0001));

  float sLon = uCenterSinCosLon.x;
  float cLon = uCenterSinCosLon.y;
  float sLat = uCenterSinCosLat.x;
  float cLat = uCenterSinCosLat.y;

  float sHalfLon = sin(0.5 * dLon);
  float cm1Lon = -2.0 * sHalfLon * sHalfLon;
  float sDLon = sin(dLon);
  float dSinLon = cLon * sDLon + sLon * cm1Lon;
  float dCosLon = -sLon * sDLon + cLon * cm1Lon;

  float sHalfLat = sin(0.5 * dLat);
  float cm1Lat = -2.0 * sHalfLat * sHalfLat;
  float sDLat = sin(dLat);
  float dSinLat = cLat * sDLat + sLat * cm1Lat;
  float dCosLat = -sLat * sDLat + cLat * cm1Lat;

  vec3 dN = vec3(
    cLat * dSinLon + dCosLat * (sLon + dSinLon),
    dSinLat,
    cLat * dCosLon + dCosLat * (cLon + dCosLon)
  );
  vec3 centerN = vec3(cLat * sLon, sLat, cLat * cLon);
  vec3 sphereN = normalize(centerN + dN);

  float elevM = sampleDemBilinear(uDemTex, demUV, uDemTexSize);
  float skirtDrop = max(uTileArcSize * 0.044, 0.006);
  float dispR = max(elevM, 0.0) * uHeightScale - aSkirt * skirtDrop;

  // Vertex position relative to mesh.position = uTileCenter (Float64 RTE in modelViewMatrix!)
  vec3 localPos = GLOBE_R * dN + sphereN * dispR;

  vWorldPos = uTileCenter + localPos;
  vSphereNormal = sphereN;
  vMercUV = mercUV;
  vDemUV = demUV;
  vElevM = elevM;
  vSkirt = aSkirt;

  gl_Position = projectionMatrix * modelViewMatrix * vec4(localPos, 1.0);
}
`;

const TERRAIN_FRAGMENT_SHADER = /* glsl */ `
precision highp float;

uniform float uTime;
uniform float uHeightScale;
uniform float uMapMode;
uniform float uShowHex;
uniform float uShowRoads;
uniform float uHexSpacing;
uniform vec3 uSunDir;
uniform vec2 uHoverMercUV;
uniform vec2 uSelectedMercUV;
uniform float uHasHover;
uniform float uHasSelected;
uniform vec3 uCamPos;
uniform float uCamAlt;
uniform vec3 uFogColor;

uniform sampler2D uDemTex;
uniform float uDemTexSize;
uniform float uDemWorldPx;
uniform sampler2D uBaseDemTex;
uniform sampler2D uBiomeTex;
uniform sampler2D uAlbedoTex;
uniform sampler2D uRoadsTex;

varying vec3 vWorldPos;
varying vec3 vSphereNormal;
varying vec2 vMercUV;
varying vec2 vDemUV;
varying float vElevM;
varying float vSkirt;

${COMMON_DEM_GLSL}

const float EQUATOR_WORLD = 400.3017359; // 2 * PI * 63.71

// --- Fast Procedural Noise ---
float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float fbm3(vec2 p) {
  float v = 0.0;
  float amp = 0.5;
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 3; i++) {
    v += amp * vnoise(p);
    p = rot * p * 2.03 + vec2(17.1, 31.7);
    amp *= 0.5;
  }
  return v;
}

// --- Exact Dateline-Seamless Pointy-Top Hex Lattice in Conformal Mercator UV ---
// Returns hex center (uv), normalized edgeDist [0..1], closest edge normal (edgeN),
// and symmetric tangent coordinate along that edge (edgeT in [-0.5, 0.5]).
void evalHexCell(
  vec2 mercUV,
  float sUV,
  out vec2 centerUV,
  out float edgeDist,
  out vec2 edgeN,
  out float edgeT
) {
  float R = sUV / 1.7320508;
  vec2 p = mercUV / R;

  float q = (0.57735027 * p.x - 0.33333333 * p.y);
  float r = (0.66666667 * p.y);
  float c = -q - r;

  float rq = floor(q + 0.5);
  float rr = floor(r + 0.5);
  float rc = floor(c + 0.5);

  float dq = abs(rq - q);
  float dr = abs(rr - r);
  float dc = abs(rc - c);

  if (dq > dr && dq > dc) {
    rq = -rr - rc;
  } else if (dr > dc) {
    rr = -rq - rc;
  }

  centerUV = vec2(1.7320508 * (rq + rr * 0.5), 1.5 * rr) * R;
  vec2 rel = (mercUV - centerUV) / R;
  vec2 d = abs(rel);

  // Pointy-top hex boundary distance across 3 symmetry axes (boundary at sqrt(3)/2 = 0.8660254)
  float dVert = d.x;
  float dDiagA = abs(rel.x * 0.5 + rel.y * 0.8660254);
  float dDiagB = abs(-rel.x * 0.5 + rel.y * 0.8660254);
  float hexDist = max(dVert, max(dDiagA, dDiagB));
  edgeDist = max(0.0, (0.8660254 - hexDist) / 0.8660254);

  // Identify exact outward unit normal of the closest of the 6 hex edges
  if (dVert >= dDiagA && dVert >= dDiagB) {
    edgeN = vec2(rel.x >= 0.0 ? 1.0 : -1.0, 0.0);
  } else if (dDiagA >= dDiagB) {
    float sgn = (rel.x * 0.5 + rel.y * 0.8660254) >= 0.0 ? 1.0 : -1.0;
    edgeN = vec2(0.5, 0.8660254) * sgn;
  } else {
    float sgn = (-rel.x * 0.5 + rel.y * 0.8660254) >= 0.0 ? 1.0 : -1.0;
    edgeN = vec2(-0.5, 0.8660254) * sgn;
  }

  // Symmetric tangent coordinate along the closest hex side (each side has length R -> [-0.5, 0.5])
  vec2 edgeTan = vec2(-edgeN.y, edgeN.x);
  edgeT = dot(rel, edgeTan);
}

// --- Color space helpers ---
vec3 toLinear(vec3 c) {
  return pow(max(c, vec3(0.0001)), vec3(2.2));
}

vec3 toSRGB(vec3 c) {
  return pow(max(c, vec3(0.0)), vec3(1.0 / 2.2));
}

vec3 acesToneMap(vec3 x) {
  const float a = 2.51;
  const float b = 0.03;
  const float c = 2.43;
  const float d = 0.59;
  const float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

vec3 hypsometricColor(float elev) {
  if (elev <= 0.0) {
    float depth = -elev;
    vec3 shallow = vec3(0.18, 0.48, 0.62);
    vec3 mid = vec3(0.09, 0.27, 0.46);
    vec3 deep = vec3(0.04, 0.12, 0.26);
    vec3 c1 = mix(shallow, mid, smoothstep(0.0, 1200.0, depth));
    return mix(c1, deep, smoothstep(1200.0, 5000.0, depth));
  }
  vec3 c0 = vec3(0.18, 0.49, 0.30);
  vec3 c1 = vec3(0.42, 0.65, 0.33);
  vec3 c2 = vec3(0.81, 0.72, 0.37);
  vec3 c3 = vec3(0.80, 0.48, 0.25);
  vec3 c4 = vec3(0.56, 0.28, 0.21);
  vec3 c5 = vec3(0.55, 0.51, 0.59);
  vec3 c6 = vec3(0.95, 0.97, 0.99);

  vec3 col = mix(c0, c1, smoothstep(0.0, 250.0, elev));
  col = mix(col, c2, smoothstep(250.0, 750.0, elev));
  col = mix(col, c3, smoothstep(750.0, 1500.0, elev));
  col = mix(col, c4, smoothstep(1500.0, 2600.0, elev));
  col = mix(col, c5, smoothstep(2600.0, 4000.0, elev));
  col = mix(col, c6, smoothstep(4000.0, 5600.0, elev));
  return col;
}

vec3 classifyBiomeColor(
  float elev,
  float slopeDeg,
  float arid,
  float veg,
  float clim,
  float fw,
  float absSinLat
) {
  if (fw >= 0.52 && slopeDeg < 6.5) return vec3(0.18, 0.55, 0.75);
  if (elev <= 0.0) {
    return elev < -220.0 ? vec3(0.05, 0.20, 0.35) : vec3(0.13, 0.45, 0.56);
  }
  if ((clim < 0.085 && veg < 0.08) || (absSinLat > 0.961 && elev > 600.0 && veg < 0.08)) {
    return vec3(0.90, 0.94, 0.97);
  }
  float plateauRainShadow = smoothstep(0.24, 0.38, arid) * (1.0 - smoothstep(5.5, 14.0, slopeDeg)) * 1050.0;
  float snowLine = 880.0 + clim * 4300.0 + arid * 4200.0 + plateauRainShadow;
  if (elev >= snowLine + 240.0 || (elev >= snowLine - 60.0 && slopeDeg >= 10.0)) {
    return vec3(0.86, 0.90, 0.94);
  }
  if (slopeDeg >= 11.5 || (elev >= 2350.0 && slopeDeg >= 5.5) || (elev >= 3450.0 && arid < 0.30)) {
    return vec3(0.45, 0.40, 0.36);
  }
  if (slopeDeg >= 4.5 || (elev >= 950.0 && slopeDeg >= 2.8 && arid < 0.45)) {
    return vec3(0.57, 0.60, 0.35);
  }
  if (clim < 0.175 && veg < 0.28) return vec3(0.50, 0.58, 0.53);
  if (clim < 0.305 && veg >= 0.22) return vec3(0.17, 0.35, 0.27);
  if (clim >= 0.72 && veg >= 0.44 && arid < 0.16) return vec3(0.09, 0.36, 0.19);
  if (arid >= 0.32 && veg < 0.12 && (elev >= 1250.0 || (arid < 0.70 && clim < 0.45 && veg < 0.06))) {
    return vec3(0.67, 0.56, 0.42);
  }
  if (arid >= 0.58 && veg < 0.075 && (clim >= 0.46 || arid >= 0.73)) {
    return vec3(0.86, 0.71, 0.43);
  }
  if (arid >= 0.34 && veg < 0.24) return vec3(0.66, 0.67, 0.36);
  if (veg >= 0.43 && arid < 0.20) return vec3(0.21, 0.45, 0.25);
  return vec3(0.43, 0.66, 0.33);
}

void main() {
  // Per-pixel bilinear Terrarium DEM height + finite differences
  float texStep = 1.0 / uDemTexSize;
  float eC = sampleDemBilinear(uDemTex, vDemUV, uDemTexSize);
  float eL = sampleDemBilinear(uDemTex, vDemUV + vec2(-texStep, 0.0), uDemTexSize);
  float eR = sampleDemBilinear(uDemTex, vDemUV + vec2( texStep, 0.0), uDemTexSize);
  float eU = sampleDemBilinear(uDemTex, vDemUV + vec2(0.0, -texStep), uDemTexSize);
  float eD = sampleDemBilinear(uDemTex, vDemUV + vec2(0.0,  texStep), uDemTexSize);

  // Spherical radial normal & local right-handed ENU frame
  vec3 U = normalize(vSphereNormal);
  float cosLat = max(0.15, sqrt(max(0.0, 1.0 - U.y * U.y)));
  float absSinLat = abs(U.y);
  vec2 horizXZ = vec2(U.z, -U.x);
  float horizLen = length(horizXZ);
  vec3 E = horizLen > 0.0001 ? vec3(horizXZ.x / horizLen, 0.0, horizXZ.y / horizLen) : vec3(1.0, 0.0, 0.0);
  vec3 No = cross(U, E);

  // Physical pixel size in meters & sphere world units (1 unit = 100,000 m)
  float pxMeters = (40075016.686 * cosLat) / max(uDemWorldPx, 256.0);
  float pxWorld = pxMeters / 100000.0;

  // Exact 3D displaced sphere-space surface normal
  float dRdE = (max(eR, 0.0) - max(eL, 0.0)) * uHeightScale / (2.0 * pxWorld);
  float dRdN = (max(eU, 0.0) - max(eD, 0.0)) * uHeightScale / (2.0 * pxWorld);
  vec3 N = normalize(U - E * dRdE - No * dRdN);

  // Scale-compensated true physical slope (degrees) matching TerrainDataStore.ts
  float gxC = (eR - eL) / (2.0 * pxMeters);
  float gzC = (eD - eU) / (2.0 * pxMeters);
  float gCentral = length(vec2(gxC, gzC));
  float gx1 = max(abs(eC - eL), abs(eC - eR)) / pxMeters;
  float gz1 = max(abs(eC - eU), abs(eC - eD)) / pxMeters;
  float gOne = length(vec2(gx1, gz1));
  float rawGrad = max(gCentral, 0.72 * gOne);
  float scaleBoost = max(1.0, pow(max(pxMeters / 80.0, 0.001), 0.34));
  float tacticalSlopeDeg = degrees(atan(rawGrad * scaleBoost));

  // Valley / ridge cavity ambient occlusion from DEM curvature
  float avgN = 0.25 * (eL + eR + eU + eD);
  float curvature = (eC - avgN) / max(pxMeters * 0.075, 14.0);
  float valleyAO = clamp(1.0 + clamp(curvature, -0.38, 0.30) * 0.82, 0.70, 1.14);

  // Sample Earth biome, NASA Blue Marble albedo, and real-world Roads textures
  vec4 biome = texture2D(uBiomeTex, vMercUV);
  float arid = biome.r;
  float veg = biome.g;
  float clim = biome.b;
  float fw = biome.a;
  vec3 nasaAlbedo = texture2D(uAlbedoTex, vMercUV).rgb;
  vec3 roadTex = texture2D(uRoadsTex, vMercUV).rgb;

  // Sharp zoom-adaptive coastline & slope-gated freshwater mask
  float coastBand = clamp(pxMeters * 0.00075, 1.4, 16.0);
  float landMask = smoothstep(-coastBand, coastBand * 0.45, eC);
  float flatWaterGate = 1.0 - smoothstep(1.6, 5.8, tacticalSlopeDeg);
  float riverMask = smoothstep(0.46, 0.80, fw) * landMask * flatWaterGate;

  // Camera view geometry
  vec3 toCam = uCamPos - vWorldPos;
  float camDist = length(toCam);
  vec3 V = toCam / max(camDist, 0.0001);
  vec3 L = normalize(uSunDir);

  // Seamless noise coordinates in Mercator space scaled to world-equivalent density
  vec2 pNoise = vMercUV * 256.0;
  float detailFade = 1.0 - smoothstep(14.0, 95.0, camDist);
  float fineFade = 1.0 - smoothstep(1.5, 20.0, camDist);

  float nMacro = fbm3(pNoise * 0.65);
  float nMid = fbm3(pNoise * 4.2);
  float nFine = vnoise(pNoise * 26.0);

  // Unconditional derivatives before any non-uniform branches
  float fwElev = fwidth(eC);
  float surfaceMask = step(vSkirt, 0.05);

  vec3 finalSRGB = vec3(0.0);

  if (uMapMode < 0.5) {
    // =========================================================================
    // MODE 0: AAA GRAND-STRATEGY NATURAL SPHERICAL EARTH
    // =========================================================================
    vec3 plainsCol = mix(vec3(0.39, 0.58, 0.29), vec3(0.52, 0.66, 0.35), nMacro);
    vec3 tempForestCol = mix(vec3(0.17, 0.38, 0.21), vec3(0.24, 0.46, 0.26), nMid);
    vec3 rainforestCol = mix(vec3(0.08, 0.31, 0.16), vec3(0.14, 0.40, 0.20), nMid);
    vec3 taigaCol = mix(vec3(0.15, 0.30, 0.23), vec3(0.21, 0.36, 0.27), nMacro);
    vec3 steppeCol = mix(vec3(0.59, 0.60, 0.34), vec3(0.71, 0.64, 0.39), nMacro);
    vec3 gobiCol = mix(vec3(0.62, 0.51, 0.38), vec3(0.71, 0.59, 0.44), nMid);
    vec3 tundraCol = mix(vec3(0.47, 0.54, 0.47), vec3(0.58, 0.61, 0.54), nMacro);
    vec3 iceCol = mix(vec3(0.84, 0.90, 0.95), vec3(0.95, 0.97, 0.99), nMacro);

    float dunePhase = dot(pNoise * 9.5, vec2(0.84, 0.54)) + nMacro * 5.2;
    float duneRipple = 0.5 + 0.5 * sin(dunePhase + sin(dunePhase * 0.5) * 0.7);
    float redWarmth = clamp((nasaAlbedo.r - nasaAlbedo.b) * 1.4, 0.0, 1.0);
    vec3 desertLight = mix(vec3(0.86, 0.74, 0.49), vec3(0.82, 0.58, 0.36), redWarmth * 0.45);
    vec3 desertShadow = mix(vec3(0.72, 0.56, 0.34), vec3(0.66, 0.42, 0.25), redWarmth * 0.45);
    vec3 desertCol = mix(desertShadow, desertLight, mix(0.5, duneRipple, 0.48 * detailFade + 0.18));

    float wForest = smoothstep(0.36, 0.52, veg) * (1.0 - smoothstep(0.12, 0.26, arid));
    float wRainforest = smoothstep(0.66, 0.84, clim) * smoothstep(0.40, 0.55, veg) * (1.0 - smoothstep(0.08, 0.22, arid));
    float wTaiga = (1.0 - smoothstep(0.16, 0.33, clim)) * smoothstep(0.18, 0.34, veg);
    float wTundra = (1.0 - smoothstep(0.11, 0.20, clim)) * (1.0 - smoothstep(0.18, 0.32, veg));
    float wIce = (1.0 - smoothstep(0.055, 0.105, clim)) * (1.0 - smoothstep(0.04, 0.12, veg));
    float wSteppe = smoothstep(0.28, 0.56, arid) * smoothstep(0.04, 0.18, veg);
    float wDesert = smoothstep(0.52, 0.70, arid) * (1.0 - smoothstep(0.04, 0.11, veg));
    float wGobi = wDesert * clamp(smoothstep(1050.0, 1750.0, eC) + (1.0 - smoothstep(0.38, 0.52, clim)) * 0.65, 0.0, 1.0);

    vec3 landCol = plainsCol;
    landCol = mix(landCol, tempForestCol, wForest);
    landCol = mix(landCol, rainforestCol, wRainforest);
    landCol = mix(landCol, taigaCol, wTaiga);
    landCol = mix(landCol, steppeCol, wSteppe);
    landCol = mix(landCol, desertCol, wDesert);
    landCol = mix(landCol, gobiCol, wGobi);
    landCol = mix(landCol, tundraCol, wTundra);
    landCol = mix(landCol, iceCol, wIce);

    float canopyTex = (nMid - 0.5) * 0.14 + (nFine - 0.5) * 0.08 * fineFade;
    landCol *= 1.0 + canopyTex * (0.45 + 0.55 * detailFade);

    vec3 nasaBoost = clamp((nasaAlbedo - 0.5) * 1.15 + 0.5, 0.0, 1.0);
    landCol = mix(landCol, nasaBoost, 0.28 * (1.0 - wIce * 0.7));

    // Exposed rock cliffs with strata
    float rockMask = smoothstep(7.2, 19.5, tacticalSlopeDeg);
    rockMask = max(rockMask, smoothstep(2400.0, 3800.0, eC) * smoothstep(3.5, 11.0, tacticalSlopeDeg) * 0.78);
    float strata = 0.5 + 0.5 * sin(eC * 0.022 + nMid * 4.5);
    vec3 rockDark = vec3(0.31, 0.28, 0.26);
    vec3 rockWarm = vec3(0.49, 0.44, 0.39);
    vec3 rockCol = mix(rockDark, rockWarm, 0.35 + 0.45 * strata + 0.20 * nFine);
    rockCol = mix(rockCol, vec3(0.42, 0.44, 0.47), smoothstep(2600.0, 4800.0, eC) * 0.45);
    landCol = mix(landCol, rockCol, rockMask * (1.0 - wIce * 0.6));

    // Calibrated rain-shadow & climate snowline
    float plateauRainShadow = smoothstep(0.24, 0.38, arid) * (1.0 - smoothstep(5.5, 14.0, tacticalSlopeDeg)) * 1050.0;
    float snowLine = 880.0 + clim * 4300.0 + arid * 4200.0 + plateauRainShadow + (nMacro - 0.5) * 300.0;
    float snowMask = smoothstep(snowLine - 260.0, snowLine + 520.0, eC);
    snowMask *= 1.0 - smoothstep(28.0, 48.0, tacticalSlopeDeg) * 0.34;
    snowMask = clamp(max(snowMask, wIce), 0.0, 1.0);
    vec3 snowCol = vec3(0.93, 0.96, 0.99);
    landCol = mix(landCol, snowCol, snowMask);

    // Micro-bump normal perturbation in local ENU tangent plane
    vec3 surfaceN = N;
    if (detailFade > 0.01) {
      float eps = 0.03;
      float d1 = fbm3((pNoise + vec2(eps, 0.0)) * 8.5) - fbm3((pNoise - vec2(eps, 0.0)) * 8.5);
      float d2 = fbm3((pNoise + vec2(0.0, eps)) * 8.5) - fbm3((pNoise - vec2(0.0, eps)) * 8.5);
      float bumpAmt = (rockMask * 0.28 + wDesert * 0.14 + (wForest + wRainforest) * 0.12) * detailFade;
      float duneGrad = cos(dunePhase) * wDesert * (1.0 - rockMask) * 0.16 * detailFade;
      surfaceN = normalize(N + E * (d1 * bumpAmt + duneGrad * 0.84) - No * (d2 * bumpAmt + duneGrad * 0.54));
    }

    // Spherical day/terminator + directional terrain hillshading
    float globeDay = clamp((dot(U, L) + 0.35) / 1.35, 0.16, 1.0);
    float NdotL = dot(surfaceN, L);
    float diff = clamp(NdotL, 0.0, 1.0);
    float wrapDiff = clamp((NdotL + 0.22) / 1.22, 0.0, 1.0);
    vec3 sunLight = vec3(1.18, 1.11, 0.98) * mix(wrapDiff, diff, 0.55) * 0.94;
    float skyUp = 0.5 + 0.5 * dot(surfaceN, U);
    vec3 ambientSky = mix(vec3(0.16, 0.22, 0.32), vec3(0.34, 0.41, 0.50), skyUp) * valleyAO * (0.45 + 0.55 * globeDay);
    vec3 snowAmbient = mix(vec3(0.30, 0.42, 0.60), vec3(0.50, 0.58, 0.68), skyUp) * (0.45 + 0.55 * globeDay);
    ambientSky = mix(ambientSky, snowAmbient, snowMask * 0.75);

    vec3 landLin = toLinear(landCol) * (ambientSky + sunLight * (0.72 + 0.28 * valleyAO));

    vec3 H = normalize(L + V);
    float specPow = mix(18.0, 42.0, snowMask);
    float specStr = mix(0.02, 0.16, snowMask) * (1.0 - wDesert * 0.7);
    landLin += vec3(1.0, 0.97, 0.92) * pow(max(dot(surfaceN, H), 0.0), specPow) * specStr * diff;

    // Slope-gated flat freshwater lakes & valley rivers
    if (riverMask > 0.01) {
      float rw1 = cos(dot(pNoise * 42.0, vec2(0.85, 0.52)) + uTime * 1.2);
      float rw2 = cos(dot(pNoise * 61.0, vec2(-0.48, 0.88)) - uTime * 1.0);
      float rAmp = mix(0.005, 0.020, fineFade);
      vec3 riverN = normalize(U + E * ((rw1 - rw2) * rAmp) + No * ((rw1 + rw2) * rAmp));
      float rDiff = clamp(dot(riverN, L), 0.0, 1.0);
      float rSpec = pow(max(dot(riverN, H), 0.0), 48.0) * 0.16;
      vec3 riverCol = mix(vec3(0.08, 0.31, 0.47), vec3(0.14, 0.44, 0.59), 0.45 + 0.55 * rDiff);
      vec3 riverLin = toLinear(riverCol) * (0.42 + 0.74 * rDiff) + vec3(0.92, 0.96, 1.0) * rSpec;
      landLin = mix(landLin, riverLin, riverMask * 0.90);
    }

    // Silky Bathymetric Ocean on 3D Sphere (3D seamless wave swells, zero grid moiré)
    vec3 waterLin = vec3(0.0);
    if (landMask < 0.999) {
      float depth = max(0.0, -eC);
      vec3 cShore = vec3(0.18, 0.55, 0.62);
      vec3 cShelf = vec3(0.10, 0.37, 0.52);
      vec3 cBasin = vec3(0.05, 0.21, 0.37);
      vec3 cAbyss = vec3(0.025, 0.11, 0.23);

      vec3 oceanCol = mix(cShore, cShelf, smoothstep(0.0, 180.0, depth));
      oceanCol = mix(oceanCol, cBasin, smoothstep(180.0, 1600.0, depth));
      oceanCol = mix(oceanCol, cAbyss, smoothstep(1600.0, 4800.0, depth));

      vec3 sp = U * 63.71;
      float wFreq = mix(8.0, 26.0, fineFade);
      float s1 = cos(dot(sp * wFreq, vec3(0.68, 0.44, 0.58)) + uTime * 0.95);
      float s2 = cos(dot(sp * (wFreq * 1.47), vec3(-0.52, 0.71, -0.47)) - uTime * 1.15);
      float s3 = cos(dot(sp * (wFreq * 2.13), vec3(0.35, -0.62, 0.70)) + uTime * 1.45);
      float waveAmp = mix(0.004, 0.022, fineFade);
      vec3 waterN = normalize(U + E * ((s1 * 0.82 - s2 * 0.34 + s3 * 0.18) * waveAmp)
                                + No * ((s1 * 0.48 + s2 * 0.62 - s3 * 0.35) * waveAmp));

      float wDiff = clamp(dot(waterN, L), 0.0, 1.0);
      float fresnel = pow(1.0 - max(dot(waterN, V), 0.0), 4.0);
      float wSpecBroad = pow(max(dot(waterN, H), 0.0), 28.0) * 0.12 * globeDay;
      float wSpecTight = pow(max(dot(waterN, H), 0.0), 84.0) * (0.09 + 0.11 * fineFade) * globeDay;

      float deepBasinMask = smoothstep(220.0, 1400.0, depth);
      vec3 seaFloorN = normalize(U - E * (gxC * 2.2) + No * (gzC * 2.2));
      float seaFloorSlope = mix(1.0, clamp(dot(seaFloorN, L), 0.84, 1.10), deepBasinMask);

      waterLin = toLinear(oceanCol) * (0.28 * globeDay + 0.74 * wDiff) * seaFloorSlope;
      waterLin += toLinear(vec3(0.24, 0.46, 0.65)) * fresnel * 0.24 * globeDay;
      waterLin += vec3(1.0, 0.95, 0.88) * (wSpecBroad + wSpecTight);

      float foamWidth = clamp(coastBand * 0.72, 1.2, 5.0);
      float shoreEdge = exp(-pow(depth / foamWidth, 2.0)) * (1.0 - landMask);
      float foamOrganic = 0.55 + 0.45 * fbm3(pNoise * 4.5 + vec2(uTime * 0.04, -uTime * 0.03));
      float foam = shoreEdge * foamOrganic * 0.24 * globeDay;
      waterLin = mix(waterLin, vec3(0.80, 0.89, 0.93), foam);
    }

    vec3 litLin = mix(waterLin, landLin, landMask);

    // Subtle Rayleigh atmospheric limb scatter when viewing curved Earth from mid/orbital altitude
    float orbitalWeight = smoothstep(14.0, 72.0, uCamAlt);
    float limbFresnel = pow(1.0 - max(dot(U, V), 0.0), 3.4);
    float sunLimb = smoothstep(-0.28, 0.45, dot(U, L));
    litLin += vec3(0.18, 0.46, 0.88) * limbFresnel * sunLimb * (0.48 * orbitalWeight + 0.10);

    // Tone-map to sRGB, then blend tactical valley aerial perspective haze at low altitudes
    vec3 litSRGB = toSRGB(acesToneMap(litLin * 1.08));
    float lowAltHaze = 1.0 - smoothstep(12.0, 48.0, uCamAlt);
    float fogStart = max(uCamAlt * 1.75, 3.2);
    float fogEnd = max(uCamAlt * 10.5, 40.0);
    float fogFactor = smoothstep(fogStart, fogEnd, camDist) * 0.48 * lowAltHaze;
    vec3 fogSRGB = toSRGB(uFogColor);
    finalSRGB = mix(litSRGB, fogSRGB, clamp(fogFactor, 0.0, 0.62));

  } else if (uMapMode < 1.5) {
    // =========================================================================
    // MODE 1: HIGH-CONTRAST GRAND-STRATEGY BIOME MAP
    // =========================================================================
    vec3 bioCol = classifyBiomeColor(eC, tacticalSlopeDeg, arid, veg, clim, fw, absSinLat);
    float hill = clamp(dot(N, L), 0.0, 1.0);
    float shade = mix(0.60 + 0.46 * hill, 0.54 + 0.60 * hill, landMask) * mix(1.0, valleyAO, landMask * 0.75);
    vec3 col = bioCol * shade;
    float coastEdge = landMask * (1.0 - landMask) * 4.0;
    col = mix(col, vec3(0.06, 0.12, 0.18), coastEdge * 0.65);
    finalSRGB = clamp(col, 0.0, 1.0);

  } else if (uMapMode < 2.5) {
    // =========================================================================
    // MODE 2: MILITARY PASSABILITY / 关隘通行 (GPU REAL-TIME)
    // =========================================================================
    vec3 passCol;
    if (landMask < 0.5) {
      float shallow = 1.0 - smoothstep(0.0, 220.0, max(0.0, -eC));
      passCol = mix(vec3(0.05, 0.14, 0.24), vec3(0.10, 0.26, 0.39), shallow);
    } else if (riverMask > 0.42) {
      passCol = vec3(0.16, 0.52, 0.74);
    } else {
      bool isPolarIce = (clim < 0.085 && veg < 0.08);
      if (isPolarIce || tacticalSlopeDeg >= 21.0 || eC >= 4450.0) {
        float severity = clamp((tacticalSlopeDeg - 21.0) / 18.0 + max(0.0, eC - 4450.0) / 2200.0, 0.0, 1.0);
        passCol = mix(vec3(0.66, 0.18, 0.19), vec3(0.28, 0.09, 0.12), severity);
      } else if (tacticalSlopeDeg >= 9.0) {
        float t = smoothstep(9.0, 20.5, tacticalSlopeDeg);
        passCol = mix(vec3(0.88, 0.62, 0.15), vec3(0.98, 0.78, 0.24), t);
      } else if (tacticalSlopeDeg >= 4.5) {
        float t = smoothstep(4.5, 9.0, tacticalSlopeDeg);
        passCol = mix(vec3(0.47, 0.67, 0.25), vec3(0.66, 0.65, 0.22), t);
      } else {
        float roughSlow = clamp(
          smoothstep(0.66, 0.84, clim) * smoothstep(0.42, 0.55, veg) * 0.55 +
          smoothstep(0.62, 0.76, arid) * (1.0 - smoothstep(0.04, 0.10, veg)) * 0.40,
          0.0,
          0.65
        );
        passCol = mix(vec3(0.16, 0.63, 0.36), vec3(0.46, 0.58, 0.28), roughSlow);
      }
    }

    float hill = clamp(dot(N, L), 0.0, 1.0);
    float shade = (0.56 + 0.56 * hill) * mix(1.0, valleyAO, landMask * 0.85);
    vec3 col = passCol * shade;

    if (landMask > 0.5 && eC > 400.0) {
      float cPhase = eC / 500.0;
      float cFw = max(fwElev / 500.0, 0.002);
      float cDist = abs(fract(cPhase - 0.5) - 0.5) / cFw;
      float cLine = (1.0 - smoothstep(0.0, 1.35, cDist)) * (1.0 - smoothstep(0.20, 0.52, cFw)) * 0.22;
      col = mix(col, vec3(0.08, 0.07, 0.05), cLine);
    }

    float coastEdge = landMask * (1.0 - landMask) * 4.0;
    col = mix(col, vec3(0.75, 0.88, 0.96), coastEdge * 0.55);
    finalSRGB = clamp(col, 0.0, 1.0);

  } else {
    // =========================================================================
    // MODE 3: HYPSOMETRIC ELEVATION + ADAPTIVE TOPOGRAPHIC CONTOURS
    // =========================================================================
    vec3 hypCol = hypsometricColor(eC);
    if (riverMask > 0.35) {
      hypCol = mix(hypCol, vec3(0.16, 0.52, 0.74), riverMask * 0.85);
    }
    float hill = clamp(dot(N, L), 0.0, 1.0);
    float shade = (0.58 + 0.54 * hill) * mix(1.0, valleyAO, landMask * 0.8);
    vec3 col = hypCol * shade;

    float minorStep = uCamAlt < 3.0 ? 100.0 : (uCamAlt < 16.0 ? 250.0 : 500.0);
    float majorStep = minorStep * 4.0;

    if (landMask > 0.45) {
      float mPhase = eC / minorStep;
      float mFw = max(fwElev / minorStep, 0.001);
      float mLine = (1.0 - smoothstep(0.0, 1.25, abs(fract(mPhase - 0.5) - 0.5) / mFw));
      mLine *= (1.0 - smoothstep(0.16, 0.42, mFw)) * 0.24;

      float jPhase = eC / majorStep;
      float jFw = max(fwElev / majorStep, 0.001);
      float jLine = (1.0 - smoothstep(0.0, 1.45, abs(fract(jPhase - 0.5) - 0.5) / jFw));
      jLine *= (1.0 - smoothstep(0.22, 0.55, jFw)) * 0.52;

      col = mix(col, vec3(0.10, 0.09, 0.08), max(mLine, jLine));
    }

    float coastEdge = landMask * (1.0 - landMask) * 4.0;
    col = mix(col, vec3(0.05, 0.10, 0.16), coastEdge * 0.75);
    finalSRGB = clamp(col, 0.0, 1.0);
  }

  // ===========================================================================
  // ORBITAL-ONLY RASTER ROAD SHIMMER (regional & close-up use crisp 3D ribbon quads!)
  // ===========================================================================
  if (uShowRoads > 0.5) {
    float rMain = roadTex.r;
    float rMtnMask = roadTex.b;
    // Fade raster roads completely out below alt ~36 so regional/canyon views NEVER show
    // thick raster paint blobs; only keep a crisp tight golden thread at planetary space scale
    float orbitalRasterFade = smoothstep(38.0, 96.0, uCamAlt) * (1.0 - smoothstep(135.0, 200.0, uCamAlt) * 0.30);
    float maskAll = landMask * surfaceMask * orbitalRasterFade;

    if (maskAll > 0.01) {
      bool isPassMode = (uMapMode > 1.5 && uMapMode < 2.5);
      float mtnCore = smoothstep(0.66, 0.94, rMain) * smoothstep(0.35, 0.80, rMtnMask);
      vec3 mainRoadCol = isPassMode ? vec3(1.0, 0.94, 0.46) : vec3(0.96, 0.80, 0.38);
      finalSRGB = mix(finalSRGB, mainRoadCol, mtnCore * maskAll * (isPassMode ? 0.52 : 0.38));
    }
  }

  // ===========================================================================
  // SMART PASSABILITY-AWARE GPU SDF HEX GRID (uShowHex > 0.5)
  //   - Plain <-> Plain: light DASHED LINE (虚线 = directly interconnected)
  //   - Great River barrier: SOLID AZURE LINE (蓝色实线)
  //   - Mountain/Cliff wall: BOLD SOLID CRIMSON-BRONZE LINE (红铜实线)
  //     (opened by glowing gold notch for 大路 or amber dash for 小路!)
  //   - Coastline: SOLID DEEP-TEAL LINE
  // ===========================================================================
  float orbitalHexFade = 1.0 - smoothstep(42.0, 92.0, uCamAlt);

  if (uShowHex > 0.5 && orbitalHexFade > 0.005) {
    float hexCols = max(14.0, floor(EQUATOR_WORLD / max(uHexSpacing, 0.015) + 0.5));
    float sUV = 1.0 / hexCols;

    vec2 centerA;
    float edgeDist;
    vec2 edgeN;
    float edgeT;
    evalHexCell(vMercUV, sUV, centerA, edgeDist, edgeN, edgeT);

    // Unconditional derivative before per-pixel border branch
    float fwEdge = max(fwidth(edgeDist), 0.006);
    float horizonFade = smoothstep(0.14, 0.38, max(dot(U, V), 0.0));
    float hexFade = surfaceMask
                  * orbitalHexFade
                  * horizonFade
                  * (1.0 - smoothstep(0.24, 0.55, fwEdge));

    if (edgeDist < 0.17 && hexFade > 0.01) {
      vec2 centerB = vec2(fract(centerA.x + edgeN.x * sUV), clamp(centerA.y + edgeN.y * sUV, 0.001, 0.999));
      vec2 midAB = vec2(fract(centerA.x + edgeN.x * (0.5 * sUV)), clamp(centerA.y + edgeN.y * (0.5 * sUV), 0.001, 0.999));
      vec2 wrapCenterA = vec2(fract(centerA.x), clamp(centerA.y, 0.001, 0.999));

      // Tile-boundary-free global DEM + biome + roads sampling for exact symmetric hex-edge classification
      float elevA = sampleDemBilinear(uBaseDemTex, wrapCenterA, 2048.0);
      float elevB = sampleDemBilinear(uBaseDemTex, centerB, 2048.0);
      float elevMid = sampleDemBilinear(uBaseDemTex, midAB, 2048.0);
      vec4 bioMid = texture2D(uBiomeTex, midAB);
      vec3 roadMid = texture2D(uRoadsTex, midAB).rgb;

      float hexMeters = sUV * 40075016.686 * cosLat;
      float elevDiff = abs(elevA - elevB);
      float interHexGrad = (elevDiff / max(hexMeters, 200.0)) * max(1.0, pow(max(hexMeters / 220.0, 0.001), 0.30));
      float edgeBarrierSlope = max(degrees(atan(interHexGrad)), tacticalSlopeDeg);

      bool aWater = (elevA <= 0.0);
      bool bWater = (elevB <= 0.0);
      bool bothOcean = aWater && bWater && (eC <= 0.0);
      bool isCoast = (aWater != bWater);
      bool isMountainWall = !bothOcean && !isCoast && (
        edgeBarrierSlope >= 9.5 ||
        elevMid >= 4200.0 ||
        (max(elevA, elevB) >= 2200.0 && elevDiff >= 300.0)
      );
      float fwEdgeVal = max(bioMid.a, fw);
      bool isRiverBarrier = !bothOcean && !isCoast && !isMountainWall && (fwEdgeVal >= 0.46) && (edgeBarrierSlope < 8.5);

      // Symmetric 3-dash pattern along hex side (clean gap at vertices)
      float dashPhase = fract(abs(edgeT) * 3.0 + 0.25);
      float plainDash = 1.0 - smoothstep(0.50, 0.62, dashPhase);
      float trailDash = 1.0 - smoothstep(0.42, 0.56, fract(abs(edgeT) * 5.0 + 0.25));

      vec3 edgeCol = vec3(0.95, 0.91, 0.78);
      float edgeAlpha = 0.44;
      float edgeWidth = 0.020;
      float pattern = 1.0;
      float useCasing = 0.0;

      if (bothOcean) {
        edgeCol = vec3(0.56, 0.78, 0.92);
        edgeAlpha = 0.18;
        edgeWidth = 0.016;
        pattern = plainDash;
      } else if (isCoast) {
        edgeCol = vec3(0.20, 0.70, 0.80);
        edgeAlpha = 0.72;
        edgeWidth = 0.026;
        pattern = 1.0;
        useCasing = 1.0;
      } else if (isMountainWall) {
        // Require tight center-aligned road crossing at edge midpoint (no wide-halo yellow "Y" vertex stars!)
        if (uShowRoads > 0.5 && roadMid.r >= 0.56) {
          // 大路 pass breach: clean subtle antique-gold dashed opening (3D gold ribbon road cuts right through!)
          edgeCol = vec3(0.96, 0.82, 0.42);
          edgeAlpha = 0.70;
          edgeWidth = 0.022;
          pattern = plainDash;
        } else if (uShowRoads > 0.5 && roadMid.g >= 0.54) {
          // 小路 flanking trail breach: fine warm-amber short dashes
          edgeCol = vec3(0.92, 0.65, 0.28);
          edgeAlpha = 0.62;
          edgeWidth = 0.018;
          pattern = trailDash;
        } else {
          // Impassable mountain/cliff wall: bold solid crimson-bronze barrier with crisp dark casing
          edgeCol = vec3(0.78, 0.24, 0.18);
          edgeAlpha = 0.84;
          edgeWidth = 0.032;
          pattern = 1.0;
          useCasing = 1.0;
        }
      } else if (isRiverBarrier) {
        // Great river barrier between plain hexes: crisp solid azure-cyan line with subtle dark casing
        edgeCol = vec3(0.24, 0.80, 1.0);
        edgeAlpha = 0.84;
        edgeWidth = 0.028;
        pattern = 1.0;
        useCasing = 1.0;
      } else {
        // Open Plain <-> Plain: single crisp DASHED line (no double "railroad track" outer casing!)
        // Adapts stroke tone smoothly to bright sand vs lush green plains for clean readability
        float bgLum = dot(finalSRGB, vec3(0.299, 0.587, 0.114));
        vec3 darkInk = vec3(0.28, 0.22, 0.14);
        vec3 lightParchment = vec3(0.95, 0.91, 0.76);
        edgeCol = mix(lightParchment, darkInk, smoothstep(0.38, 0.58, bgLum));
        edgeAlpha = uMapMode < 0.5 ? 0.44 : 0.52;
        edgeWidth = 0.020;
        pattern = plainDash;
      }

      float lineStroke = (1.0 - smoothstep(edgeWidth, edgeWidth + fwEdge * 1.45, edgeDist)) * pattern;
      if (useCasing > 0.5) {
        float casingStroke = (1.0 - smoothstep(edgeWidth + 0.014, edgeWidth + 0.014 + fwEdge * 2.0, edgeDist)) * pattern;
        finalSRGB = mix(finalSRGB, vec3(0.05, 0.06, 0.09), casingStroke * hexFade * edgeAlpha * 0.50);
      }
      finalSRGB = mix(finalSRGB, edgeCol, lineStroke * hexFade * edgeAlpha);
    }

    // Highlight hovered hex cell
    if (uHasHover > 0.5 && hexFade > 0.01) {
      vec2 hCenter;
      float hEdge;
      vec2 hN;
      float hT;
      evalHexCell(uHoverMercUV, sUV, hCenter, hEdge, hN, hT);
      vec2 dC = vec2(mod(centerA.x - hCenter.x + 0.5, 1.0) - 0.5, centerA.y - hCenter.y);
      if (length(dC) < sUV * 0.25) {
        float hBorder = 1.0 - smoothstep(0.042, 0.042 + fwEdge * 2.0, edgeDist);
        finalSRGB = mix(finalSRGB, vec3(0.75, 0.95, 1.0), (0.14 + hBorder * 0.56) * surfaceMask * orbitalHexFade);
      }
    }

    // Highlight selected hex cell
    if (uHasSelected > 0.5 && hexFade > 0.01) {
      vec2 sCenter;
      float sEdge;
      vec2 sN;
      float sT;
      evalHexCell(uSelectedMercUV, sUV, sCenter, sEdge, sN, sT);
      vec2 dC = vec2(mod(centerA.x - sCenter.x + 0.5, 1.0) - 0.5, centerA.y - sCenter.y);
      if (length(dC) < sUV * 0.25) {
        float pulse = 0.80 + 0.20 * sin(uTime * 3.2);
        float sBorder = 1.0 - smoothstep(0.06, 0.06 + fwEdge * 2.2, edgeDist);
        finalSRGB = mix(finalSRGB, vec3(1.0, 0.82, 0.28), (0.18 + sBorder * 0.74) * pulse * surfaceMask * orbitalHexFade);
      }
    }
  } else {
    // =========================================================================
    // TACTICAL TARGETING RETICLES (when Hex Grid is off or in Orbital Space View)
    // =========================================================================
    float ringScale = clamp(camDist * 0.014, 0.008, 2.2);

    if (uHasHover > 0.5) {
      vec2 dUV = vec2(mod(vMercUV.x - uHoverMercUV.x + 0.5, 1.0) - 0.5, vMercUV.y - uHoverMercUV.y);
      float d = length(dUV) * EQUATOR_WORLD * cosLat;
      float r = ringScale * 0.78;
      float w = max(r * 0.14, fwidth(d) * 1.4);
      float ring = 1.0 - smoothstep(w * 0.4, w * 1.4, abs(d - r));
      float fill = (1.0 - smoothstep(0.0, r, d)) * 0.14;
      finalSRGB = mix(finalSRGB, vec3(0.76, 0.95, 1.0), clamp(ring * 0.68 + fill, 0.0, 0.85) * surfaceMask);
    }

    if (uHasSelected > 0.5) {
      vec2 dUV = vec2(mod(vMercUV.x - uSelectedMercUV.x + 0.5, 1.0) - 0.5, vMercUV.y - uSelectedMercUV.y);
      float d = length(dUV) * EQUATOR_WORLD * cosLat;
      float pulse = 1.0 + 0.09 * sin(uTime * 3.4);
      float rOuter = ringScale * 1.12 * pulse;
      float rInner = ringScale * 0.42;
      float fwD = fwidth(d);
      float wOuter = max(rOuter * 0.12, fwD * 1.5);
      float wInner = max(rInner * 0.20, fwD * 1.3);
      float outerRing = 1.0 - smoothstep(wOuter * 0.4, wOuter * 1.4, abs(d - rOuter));
      float innerRing = 1.0 - smoothstep(wInner * 0.4, wInner * 1.4, abs(d - rInner));
      float glow = (1.0 - smoothstep(0.0, rOuter, d)) * 0.20;
      finalSRGB = mix(finalSRGB, vec3(1.0, 0.81, 0.24), clamp(max(outerRing, innerRing) * 0.92 + glow, 0.0, 0.95) * surfaceMask);
    }
  }

  gl_FragColor = vec4(finalSRGB, 1.0);
}
`;

export function createSharedTerrainUniforms(store: TerrainDataStore): SharedTerrainUniforms {
  return {
    uTime: { value: 0 },
    uHeightScale: { value: 0.0001 },
    uMapMode: { value: 0 },
    uShowHex: { value: 1 },
    uShowRoads: { value: 1 },
    uHexSpacing: { value: 0.5 },
    uSunDir: { value: new THREE.Vector3(0.55, 0.65, 0.52).normalize() },
    uHoverMercUV: { value: new THREE.Vector2(0.5, 0.5) },
    uSelectedMercUV: { value: new THREE.Vector2(0.5, 0.5) },
    uHasHover: { value: 0 },
    uHasSelected: { value: 0 },
    uCamPos: { value: new THREE.Vector3(0, 120, 180) },
    uCamAlt: { value: 168 },
    uFogColor: { value: new THREE.Color(0x0c1726) },
    uBaseDemTex: { value: store.getSafeBaseDemTexture() },
    uBiomeTex: { value: store.getSafeBiomeTexture() },
    uAlbedoTex: { value: store.getSafeAlbedoTexture() },
    uRoadsTex: { value: store.getSafeRoadsTexture() },
  };
}

export function updateSharedTerrainUniforms(
  shared: SharedTerrainUniforms,
  timeSec: number,
  heightScale: number,
  cameraAltitude: number,
  settings: TerrainRenderSettings,
  store: TerrainDataStore
): void {
  shared.uTime.value = timeSec;
  shared.uHeightScale.value = heightScale;
  shared.uMapMode.value = mapModeToInt(settings.mapMode);
  shared.uShowHex.value = settings.showHex ? 1 : 0;
  shared.uShowRoads.value = settings.showRoads ? 1 : 0;
  shared.uHexSpacing.value = Math.max(settings.hexSpacingWorld, 0.015);
  shared.uSunDir.value.copy(settings.sunDir).normalize();
  shared.uHoverMercUV.value.copy(settings.hoverMercUV);
  shared.uSelectedMercUV.value.copy(settings.selectedMercUV);
  shared.uHasHover.value = settings.hasHover ? 1 : 0;
  shared.uHasSelected.value = settings.hasSelected ? 1 : 0;
  shared.uCamPos.value.copy(settings.cameraPos);
  shared.uCamAlt.value = Math.max(cameraAltitude, 0.05);
  shared.uFogColor.value.copy(settings.fogColor);
  shared.uBaseDemTex.value = store.getSafeBaseDemTexture();
  shared.uBiomeTex.value = store.getSafeBiomeTexture();
  shared.uAlbedoTex.value = store.getSafeAlbedoTexture();
  shared.uRoadsTex.value = store.getSafeRoadsTexture();
}

export function createTileTerrainMaterial(
  shared: SharedTerrainUniforms,
  store: TerrainDataStore
): THREE.ShaderMaterial {
  const baseDem = store.getSafeBaseDemTexture();
  return new THREE.ShaderMaterial({
    vertexShader: TERRAIN_VERTEX_SHADER,
    fragmentShader: TERRAIN_FRAGMENT_SHADER,
    side: THREE.FrontSide,
    depthWrite: true,
    depthTest: true,
    uniforms: {
      // Shared global uniforms
      uTime: shared.uTime,
      uHeightScale: shared.uHeightScale,
      uMapMode: shared.uMapMode,
      uShowHex: shared.uShowHex,
      uShowRoads: shared.uShowRoads,
      uHexSpacing: shared.uHexSpacing,
      uSunDir: shared.uSunDir,
      uHoverMercUV: shared.uHoverMercUV,
      uSelectedMercUV: shared.uSelectedMercUV,
      uHasHover: shared.uHasHover,
      uHasSelected: shared.uHasSelected,
      uCamPos: shared.uCamPos,
      uCamAlt: shared.uCamAlt,
      uFogColor: shared.uFogColor,
      uBaseDemTex: shared.uBaseDemTex,
      uBiomeTex: shared.uBiomeTex,
      uAlbedoTex: shared.uAlbedoTex,
      uRoadsTex: shared.uRoadsTex,

      // Per-tile independent spherical RTE uniforms
      uTileUvRect: { value: new THREE.Vector4(0, 0, 0.25, 0.25) },
      uTileCenter: { value: new THREE.Vector3(0, 0, GLOBE_RADIUS) },
      uCenterSinCosLon: { value: new THREE.Vector2(0, 1) },
      uCenterSinCosLat: { value: new THREE.Vector2(0, 1) },
      uCenterYMerc: { value: 0 },
      uCenterSinhY: { value: 0 },
      uTileArcSize: { value: 100 },
      uDemTex: { value: baseDem },
      uDemUvRect: { value: new THREE.Vector4(0, 0, 1, 1) },
      uDemTexSize: { value: 2048 },
      uDemWorldPx: { value: 2048 },
    },
  });
}

export function createTerrainMaterial(store: TerrainDataStore): THREE.ShaderMaterial {
  const shared = createSharedTerrainUniforms(store);
  return createTileTerrainMaterial(shared, store);
}

export interface TileSphereParams {
  u0: number;
  v0: number;
  uvSpan: number;
  centerX: number;
  centerY: number;
  centerZ: number;
  sinLonC: number;
  cosLonC: number;
  sinLatC: number;
  cosLatC: number;
  yMercC: number;
  sinhYC: number;
  tileArcSize: number;
}

export function updateTileTerrainUniforms(
  material: THREE.ShaderMaterial,
  tile: TileSphereParams,
  dem: TileDemLookup
): void {
  const u = material.uniforms;
  (u.uTileUvRect.value as THREE.Vector4).set(tile.u0, tile.v0, tile.uvSpan, tile.uvSpan);
  (u.uTileCenter.value as THREE.Vector3).set(tile.centerX, tile.centerY, tile.centerZ);
  (u.uCenterSinCosLon.value as THREE.Vector2).set(tile.sinLonC, tile.cosLonC);
  (u.uCenterSinCosLat.value as THREE.Vector2).set(tile.sinLatC, tile.cosLatC);
  u.uCenterYMerc.value = tile.yMercC;
  u.uCenterSinhY.value = tile.sinhYC;
  u.uTileArcSize.value = tile.tileArcSize;
  u.uDemTex.value = dem.texture;
  (u.uDemUvRect.value as THREE.Vector4).set(
    dem.uvOffsetX,
    dem.uvOffsetY,
    dem.uvScaleX,
    dem.uvScaleY
  );
  const img = dem.texture.image as { width?: number } | undefined;
  const texSize =
    img && typeof img.width === 'number' && img.width > 1
      ? img.width
      : dem.sourceZoom <= 3
        ? 2048
        : 256;
  u.uDemTexSize.value = texSize;
  u.uDemWorldPx.value = dem.sourceZoom <= 3 ? 2048 : 256 * (1 << dem.sourceZoom);
}
