import * as THREE from 'three';
import { MapMode } from '../types/terrain';
import { TerrainDetailTextureSet } from './detailTextures';
import { GLOBE_RADIUS } from './geo';
import { TerrainDataStore, TileDemLookup } from './TerrainDataStore';

export interface TerrainRenderSettings {
  mapMode: MapMode;
  showHex: boolean;
  hexSpacingWorld: number;
  sunDir: THREE.Vector3;
  hoverMercUV: THREE.Vector2;
  selectedMercUV: THREE.Vector2;
  hasHover: boolean;
  hasSelected: boolean;
  cameraPos: THREE.Vector3;
  fogColor: THREE.Color;
  showFactions?: boolean;
  factionOpacity?: number;
  highlightedFactionNumId?: number;
}

export interface FactionTexturePair {
  maskTexture: THREE.Texture;
  paletteTexture: THREE.Texture;
}

export interface SharedTerrainUniforms {
  uTime: { value: number };
  uHeightScale: { value: number };
  uDemIsFloat: { value: number };
  uMapMode: { value: number };
  uShowHex: { value: number };
  uHexSpacing: { value: number };
  uSunDir: { value: THREE.Vector3 };
  uHoverMercUV: { value: THREE.Vector2 };
  uSelectedMercUV: { value: THREE.Vector2 };
  uHasHover: { value: number };
  uHasSelected: { value: number };
  uCamPos: { value: THREE.Vector3 };
  uCamAlt: { value: number };
  uFogColor: { value: THREE.Color };
  uShowFactions: { value: number };
  uFactionOpacity: { value: number };
  uHighlightFactionId: { value: number };
  uBiomeTex: { value: THREE.Texture };
  uAlbedoTex: { value: THREE.Texture };
  uRockDetailTex: { value: THREE.Texture };
  uForestDetailTex: { value: THREE.Texture };
  uDesertDetailTex: { value: THREE.Texture };
  uPlainsDetailTex: { value: THREE.Texture };
  uFactionMaskTex: { value: THREE.Texture };
  uFactionPaletteTex: { value: THREE.Texture };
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
uniform float uDemIsFloat;

float decodeTerrarium(vec3 rgb) {
  return dot(rgb, vec3(65280.0, 255.0, 0.99609375)) - 32768.0;
}

float sampleDemBilinearRGB(sampler2D demTex, vec2 uv, float texSize) {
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

float sampleDem(sampler2D demTex, vec2 uv, float texSize) {
  if (uDemIsFloat > 0.5) {
    return texture2D(demTex, uv).r;
  }
  return sampleDemBilinearRGB(demTex, uv, texSize);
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

  // Cancellation-free Float64-RTE spherical delta from tile center (zero Z11 jitter)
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

  float elevM = sampleDem(uDemTex, demUV, uDemTexSize);
  float skirtDrop = max(uTileArcSize * 0.044, 0.006);
  float dispR = max(elevM, 0.0) * uHeightScale - aSkirt * skirtDrop;

  vec3 localPos = GLOBE_R * dN + sphereN * dispR;

  vWorldPos = uTileCenter + localPos;
  vSphereNormal = sphereN;
  vMercUV = mercUV;
  vDemUV = demUV;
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
uniform float uHexSpacing;
uniform vec3 uSunDir;
uniform vec2 uHoverMercUV;
uniform vec2 uSelectedMercUV;
uniform float uHasHover;
uniform float uHasSelected;
uniform vec3 uCamPos;
uniform float uCamAlt;
uniform vec3 uFogColor;
uniform float uShowFactions;
uniform float uFactionOpacity;
uniform float uHighlightFactionId;

uniform sampler2D uDemTex;
uniform float uDemTexSize;
uniform float uDemWorldPx;
uniform sampler2D uBiomeTex;
uniform sampler2D uAlbedoTex;
uniform sampler2D uRockDetailTex;
uniform sampler2D uForestDetailTex;
uniform sampler2D uDesertDetailTex;
uniform sampler2D uPlainsDetailTex;
uniform sampler2D uFactionMaskTex;
uniform sampler2D uFactionPaletteTex;

varying vec3 vWorldPos;
varying vec3 vSphereNormal;
varying vec2 vMercUV;
varying vec2 vDemUV;
varying float vSkirt;

${COMMON_DEM_GLSL}

const float EQUATOR_WORLD = 400.3017359; // 2 * PI * 63.71

// Rotation matrix (~37 deg) to break periodic tiling across dual detail octaves
const mat2 DETAIL_ROT = mat2(0.80, -0.60, 0.60, 0.80);
const mat2 DETAIL_ROT_INV = mat2(0.80, 0.60, -0.60, 0.80);

// --- Dual-Octave Anti-Tiling PBR Detail Sampler ---
// Samples a 512x512 seamless normal+AO texture at 2 non-commensurate rotated frequencies
// scaled continuously by log2(uCamAlt) so detail stays razor-sharp from 100km down to 1km
// with ZERO visible grid tiling!
// Returns vec3(normalOffsetEast, normalOffsetSouth, aoOrVariation[0..1]).
vec3 sampleDetailOctave(sampler2D tex, vec2 pWorld, float scaleA, float scaleB, float blendW) {
  vec4 sA = texture2D(tex, pWorld * scaleA);
  vec4 sB = texture2D(tex, (DETAIL_ROT * pWorld) * scaleB + vec2(0.37, 0.71));

  vec2 nA = sA.rg * 2.0 - 1.0;
  vec2 nB = DETAIL_ROT_INV * (sB.rg * 2.0 - 1.0);

  vec2 nBlend = mix(nA, nB, blendW);
  float aBlend = mix(sA.a, sB.a, blendW);
  return vec3(nBlend, aBlend);
}

// --- Clean Dateline-Seamless Pointy-Top Hex Lattice ---
void evalHexSimple(vec2 mercUV, float sUV, out vec2 centerUV, out float edgeDist) {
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

  float hexDist = max(d.x, max(abs(rel.x * 0.5 + rel.y * 0.8660254), abs(-rel.x * 0.5 + rel.y * 0.8660254)));
  edgeDist = max(0.0, (0.8660254 - hexDist) / 0.8660254);
}

// --- Color space & ACES Filmic Tone Map ---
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
    vec3 shallow = vec3(0.18, 0.50, 0.64);
    vec3 mid = vec3(0.09, 0.28, 0.47);
    vec3 deep = vec3(0.04, 0.12, 0.26);
    vec3 c1 = mix(shallow, mid, smoothstep(0.0, 1200.0, depth));
    return mix(c1, deep, smoothstep(1200.0, 5000.0, depth));
  }
  vec3 c0 = vec3(0.19, 0.48, 0.30);
  vec3 c1 = vec3(0.43, 0.63, 0.34);
  vec3 c2 = vec3(0.80, 0.71, 0.38);
  vec3 c3 = vec3(0.79, 0.48, 0.26);
  vec3 c4 = vec3(0.56, 0.29, 0.22);
  vec3 c5 = vec3(0.55, 0.52, 0.60);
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
  if (elev > 0.0 && fw >= 0.68 && slopeDeg < 2.2) return vec3(0.18, 0.56, 0.76);
  if (elev <= 0.0) {
    return elev < -220.0 ? vec3(0.05, 0.20, 0.35) : vec3(0.13, 0.46, 0.58);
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
  // Per-pixel DEM height + central differences (5 hardware R32F fetches)
  float texStep = 1.0 / uDemTexSize;
  float eC = sampleDem(uDemTex, vDemUV, uDemTexSize);
  float eL = sampleDem(uDemTex, vDemUV + vec2(-texStep, 0.0), uDemTexSize);
  float eR = sampleDem(uDemTex, vDemUV + vec2( texStep, 0.0), uDemTexSize);
  float eU = sampleDem(uDemTex, vDemUV + vec2(0.0, -texStep), uDemTexSize);
  float eD = sampleDem(uDemTex, vDemUV + vec2(0.0,  texStep), uDemTexSize);

  // Spherical radial normal & local right-handed ENU tangent basis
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

  // True physical scale-compensated slope (degrees)
  float gxC = (eR - eL) / (2.0 * pxMeters);
  float gzC = (eD - eU) / (2.0 * pxMeters);
  float gCentral = length(vec2(gxC, gzC));
  float gx1 = max(abs(eC - eL), abs(eC - eR)) / pxMeters;
  float gz1 = max(abs(eC - eU), abs(eC - eD)) / pxMeters;
  float gOne = length(vec2(gx1, gz1));
  float rawGrad = max(gCentral, 0.72 * gOne);
  float scaleBoost = max(1.0, pow(max(pxMeters / 80.0, 0.001), 0.34));
  float tacticalSlopeDeg = degrees(atan(rawGrad * scaleBoost));

  // Local DEM Laplacian curvature: negative = concave valley, positive = sharp convex ridge
  float avgN = 0.25 * (eL + eR + eU + eD);
  float curvature = (eC - avgN) / max(pxMeters * 0.070, 12.0);
  float valleyAO = clamp(1.0 + clamp(curvature, -0.42, 0.34) * 0.88, 0.68, 1.16);

  // Sample Earth biome channels
  vec4 biome = texture2D(uBiomeTex, vMercUV);
  float arid = biome.r;
  float veg = biome.g;
  float clim = biome.b;
  float fw = biome.a;

  // Sharp DEM-driven coastline transition
  float coastBand = clamp(pxMeters * 0.00065, 1.2, 14.0);
  float landMask = smoothstep(-coastBand, coastBand * 0.45, eC);

  // Strictly eliminate blurry 2048px river smudges at close zoom!
  // Keep biome.a ONLY for true inland lakes:
  // (a) 4-tap diagonal erosion keeps massive lakes (Baikal/Great Lakes/Caspian) while killing 1-2px raster rivers,
  // (b) mirrorFlatLake restores mid-size alpine/plateau lakes (Qinghai, Namtso, Geneva, Tahoe) with razor-sharp
  //     DEM-carved shorelines (water surfaces are ~0.0° flat in Z6-Z11 DEMs, unlike sloped river floodplains!).
  float flatLakeMask = smoothstep(0.70, 0.84, fw) * (1.0 - smoothstep(0.8, 1.8, tacticalSlopeDeg)) * landMask;
  if (fw > 0.58 && uCamAlt < 24.0) {
    float fw1 = texture2D(uBiomeTex, vMercUV + vec2( 0.0014,  0.0014)).a;
    float fw2 = texture2D(uBiomeTex, vMercUV + vec2(-0.0014,  0.0014)).a;
    float fw3 = texture2D(uBiomeTex, vMercUV + vec2( 0.0014, -0.0014)).a;
    float fw4 = texture2D(uBiomeTex, vMercUV + vec2(-0.0014, -0.0014)).a;
    float minFw = min(min(fw1, fw2), min(fw3, fw4));
    float closeErode = 1.0 - smoothstep(10.0, 24.0, uCamAlt);
    float erodedLake = flatLakeMask * mix(1.0, smoothstep(0.35, 0.60, minFw), closeErode);
    float mirrorFlatLake = smoothstep(0.62, 0.80, fw) * (1.0 - smoothstep(0.08, 0.24, tacticalSlopeDeg)) * landMask;
    flatLakeMask = max(erodedLake, mirrorFlatLake);
  }
  float orbitalRiverMask = smoothstep(22.0, 48.0, uCamAlt)
                         * smoothstep(0.50, 0.82, fw)
                         * (1.0 - smoothstep(1.6, 5.2, tacticalSlopeDeg))
                         * landMask;
  float lakeWaterMask = max(flatLakeMask, orbitalRiverMask * 0.82);

  // Camera view geometry
  vec3 toCam = uCamPos - vWorldPos;
  float camDist = length(toCam);
  vec3 V = toCam / max(camDist, 0.0001);
  vec3 L = normalize(uSunDir);

  // Unconditional derivatives before any non-uniform branches
  float fwElev = fwidth(eC);
  float surfaceMask = step(vSkirt, 0.05);

  vec3 finalSRGB = vec3(0.0);

  if (uMapMode < 0.5) {
    // =========================================================================
    // MODE 0: AAA CIVILIZATION VII x TOTAL WAR PAINTERLY PBR SPHERICAL EARTH
    // =========================================================================
    float globeDay = clamp((dot(U, L) + 0.32) / 1.32, 0.14, 1.0);
    vec3 H = normalize(L + V);
    float fineFade = 1.0 - smoothstep(2.0, 26.0, camDist);

    // Continuous C1-smooth parity-alternating Shepard detail cascade (ZERO zoom pops, razor-sharp 100km -> 1km!)
    // Even octaves (0,2,4,6,8) always sample unrotated pWorld; odd octaves (1,3,5,7) always sample rotated pWorld.
    // Each octave only changes its integer level at the exact instant its blend weight hits 0.0!
    vec2 pWorld = vMercUV * EQUATOR_WORLD;
    float logOct = clamp(log2(max(uCamAlt, 0.08) / 0.12), 0.0, 7.6);
    float evenOct = floor((logOct + 1.0) * 0.5) * 2.0;
    float oddOct = floor(logOct * 0.5) * 2.0 + 1.0;
    float triW = abs(fract(logOct * 0.5) * 2.0 - 1.0); // 1.0 at even integer, 0.0 at odd integer
    float detailBlend = smoothstep(0.0, 1.0, 1.0 - triW); // weight of oddOct (0 at even, 1 at odd)
    float detailScaleA = 1.0 / (0.038 * pow(2.0, evenOct));
    float detailScaleB = 1.0 / (0.038 * pow(2.0, oddOct));
    float detailStrength = 1.0 - smoothstep(55.0, 155.0, uCamAlt);

    // 1) Land PBR Shading (skipped completely on ocean pixels!)
    vec3 landLin = vec3(0.0);
    if (landMask > 0.001) {
      vec3 nasaAlbedo = texture2D(uAlbedoTex, vMercUV).rgb;

      // DEM-sharpened biome weights: concave valleys are lusher, sharp convex ridges more exposed!
      float valleyLush = clamp(-curvature * 0.45, 0.0, 0.25);
      float ridgeExpose = clamp(curvature * 0.55, 0.0, 0.35);
      float vegSharp = clamp(veg + valleyLush * (1.0 - arid) - ridgeExpose * 0.22, 0.0, 1.0);

      float wForest = smoothstep(0.35, 0.52, vegSharp) * (1.0 - smoothstep(0.12, 0.26, arid));
      float wRainforest = smoothstep(0.66, 0.84, clim) * smoothstep(0.39, 0.54, vegSharp) * (1.0 - smoothstep(0.08, 0.22, arid));
      float wTaiga = (1.0 - smoothstep(0.16, 0.33, clim)) * smoothstep(0.18, 0.34, vegSharp);
      float wTundra = (1.0 - smoothstep(0.11, 0.20, clim)) * (1.0 - smoothstep(0.18, 0.32, vegSharp));
      float wIce = (1.0 - smoothstep(0.055, 0.105, clim)) * (1.0 - smoothstep(0.04, 0.12, vegSharp));
      float wSteppe = smoothstep(0.28, 0.56, arid) * smoothstep(0.04, 0.18, vegSharp);
      float wDesert = smoothstep(0.52, 0.70, arid) * (1.0 - smoothstep(0.04, 0.11, vegSharp));
      float wGobi = wDesert * clamp(smoothstep(1050.0, 1750.0, eC) + (1.0 - smoothstep(0.38, 0.52, clim)) * 0.65, 0.0, 1.0);

      float forestAny = clamp(max(wForest, max(wRainforest, wTaiga)), 0.0, 1.0);
      float desertAny = clamp(max(wDesert, wGobi * 0.7), 0.0, 1.0);
      float rockMask = smoothstep(8.0, 19.5, tacticalSlopeDeg + ridgeExpose * 6.0);
      rockMask = max(rockMask, smoothstep(2300.0, 3800.0, eC) * smoothstep(3.5, 11.5, tacticalSlopeDeg) * 0.82);

      // Sample ONLY the active 512x512 seamless PBR detail textures for this biome!
      vec3 plainsDet = vec3(0.0, 0.0, 0.5);
      vec3 forestDet = vec3(0.0, 0.0, 0.5);
      vec3 desertDet = vec3(0.0, 0.0, 0.5);
      vec3 rockDet = vec3(0.0, 0.0, 0.5);

      if (detailStrength > 0.01) {
        if (forestAny < 0.992 && desertAny < 0.992 && rockMask < 0.992) {
          plainsDet = sampleDetailOctave(uPlainsDetailTex, pWorld, detailScaleA * 0.85, detailScaleB * 0.85, detailBlend);
        }
        if (forestAny > 0.004) {
          // Slightly higher frequency for lush distinct overhead tree-crown clusters!
          forestDet = sampleDetailOctave(uForestDetailTex, pWorld, detailScaleA * 1.25, detailScaleB * 1.25, detailBlend);
        }
        if (desertAny > 0.004) {
          desertDet = sampleDetailOctave(uDesertDetailTex, pWorld, detailScaleA * 0.78, detailScaleB * 0.78, detailBlend);
        }
        if (rockMask > 0.004) {
          rockDet = sampleDetailOctave(uRockDetailTex, pWorld, detailScaleA * 1.05, detailScaleB * 1.05, detailBlend);
        }
      }

      // Painterly Civilization VII / Total War biome color palette
      // Plains: rich velvety warm olive-emerald with sunlit pastoral meadow-wheat relief!
      float meadowTone = smoothstep(0.24, 0.78, plainsDet.z);
      vec3 plainsCol = mix(vec3(0.27, 0.43, 0.20), vec3(0.55, 0.62, 0.33), meadowTone);
      plainsCol = mix(plainsCol, vec3(0.24, 0.44, 0.21), valleyLush * 0.65);

      // Forests: lush sunlit canopy crown tops vs deep verdant woodland shade!
      float crownLit = smoothstep(0.18, 0.88, forestDet.z);
      vec3 tempForestCol = mix(vec3(0.12, 0.28, 0.16), vec3(0.28, 0.48, 0.24), crownLit);
      vec3 rainforestCol = mix(vec3(0.06, 0.22, 0.12), vec3(0.17, 0.42, 0.21), crownLit);
      vec3 taigaCol = mix(vec3(0.11, 0.23, 0.19), vec3(0.23, 0.38, 0.30), crownLit);

      // Steppe, Gobi & Tundra: warm weathered painterly earth tones
      vec3 steppeCol = mix(vec3(0.50, 0.51, 0.27), vec3(0.70, 0.64, 0.37), meadowTone);
      vec3 gobiCol = mix(vec3(0.55, 0.46, 0.35), vec3(0.68, 0.57, 0.43), mix(meadowTone, desertDet.z, 0.55));
      vec3 tundraCol = mix(vec3(0.44, 0.51, 0.45), vec3(0.56, 0.60, 0.53), meadowTone);
      vec3 iceCol = vec3(0.90, 0.94, 0.98);

      // Deserts: silky sculpted golden-ochre & warm apricot wind-carved dunes!
      float redWarmth = clamp((nasaAlbedo.r - nasaAlbedo.b) * 1.45, 0.0, 1.0);
      vec3 desertSlip = mix(vec3(0.68, 0.51, 0.30), vec3(0.64, 0.40, 0.24), redWarmth * 0.48);
      vec3 desertCrest = mix(vec3(0.88, 0.76, 0.51), vec3(0.85, 0.60, 0.38), redWarmth * 0.48);
      vec3 desertCol = mix(desertSlip, desertCrest, smoothstep(0.22, 0.88, desertDet.z));

      vec3 landCol = plainsCol;
      landCol = mix(landCol, tempForestCol, wForest);
      landCol = mix(landCol, rainforestCol, wRainforest);
      landCol = mix(landCol, taigaCol, wTaiga);
      landCol = mix(landCol, steppeCol, wSteppe);
      landCol = mix(landCol, desertCol, wDesert);
      landCol = mix(landCol, gobiCol, wGobi);
      landCol = mix(landCol, tundraCol, wTundra);
      landCol = mix(landCol, iceCol, wIce);

      // Blend ~22% authentic NASA Blue Marble continental color character
      vec3 nasaBoost = clamp((nasaAlbedo - 0.5) * 1.12 + 0.5, 0.0, 1.0);
      landCol = mix(landCol, nasaBoost, 0.22 * (1.0 - wIce * 0.75) * (1.0 - forestAny * 0.35));

      // Crisp 0m DEM coastal beach (golden sand on flat coasts, dark cliff on steep coasts!)
      float beachBand = (1.0 - smoothstep(2.0, max(22.0, coastBand * 2.2), eC)) * (1.0 - wIce);
      float flatCoast = 1.0 - smoothstep(2.5, 6.5, tacticalSlopeDeg);
      vec3 sandBeachCol = vec3(0.82, 0.74, 0.56);
      landCol = mix(landCol, sandBeachCol, beachBand * flatCoast * 0.72);
      // Dark rocky sea cliff where steep terrain meets the ocean
      rockMask = max(rockMask, beachBand * (1.0 - flatCoast) * 0.75);

      // Sharp Stratified Alpine Granite & Basalt Cliffs (driven by rockDetailTex!)
      float strataBand = 0.5 + 0.5 * sin(eC * 0.024 + rockDet.z * 3.2);
      vec3 rockCrevice = vec3(0.24, 0.23, 0.24);
      vec3 rockGranite = mix(vec3(0.48, 0.45, 0.41), vec3(0.56, 0.54, 0.51), strataBand);
      // Higher alpine stone shifts subtly cooler slate-grey
      rockGranite = mix(rockGranite, vec3(0.46, 0.49, 0.54), smoothstep(2400.0, 4600.0, eC) * 0.45);
      vec3 rockCol = mix(rockCrevice, rockGranite, smoothstep(0.14, 0.85, rockDet.z));
      landCol = mix(landCol, rockCol, rockMask * (1.0 - wIce * 0.65));

      // Calibrated Rain-Shadow & Curvature-Sharpened Alpine Snowline
      float plateauRainShadow = smoothstep(0.24, 0.38, arid) * (1.0 - smoothstep(5.5, 14.0, tacticalSlopeDeg)) * 1050.0;
      float snowLine = 880.0 + clim * 4300.0 + arid * 4200.0 + plateauRainShadow - ridgeExpose * 280.0 + (plainsDet.z - 0.5) * 260.0;
      float snowMask = smoothstep(snowLine - 220.0, snowLine + 440.0, eC);
      // Sheer rock cliffs shed snow cleanly so sharp granite ridges poke through snowy peaks!
      snowMask *= 1.0 - smoothstep(26.0, 44.0, tacticalSlopeDeg) * 0.42;
      snowMask = clamp(max(snowMask, wIce), 0.0, 1.0);
      vec3 snowCol = vec3(0.95, 0.97, 1.00);
      landCol = mix(landCol, snowCol, snowMask);

      // Combine PBR Detail Tangent Normals cleanly into 3D Spherical ENU Surface Normal!
      vec2 detailN2 = plainsDet.xy * (0.52 * (1.0 - forestAny) * (1.0 - desertAny));
      detailN2 = mix(detailN2, forestDet.xy * 0.68, forestAny);
      detailN2 = mix(detailN2, desertDet.xy * 0.58, desertAny * (1.0 - forestAny));
      detailN2 = mix(detailN2, rockDet.xy * 0.78, rockMask);
      // Smooth snow softens underlying rock micro-normal slightly while retaining crisp wind drifts
      detailN2 *= (1.0 - snowMask * 0.52) * detailStrength;

      vec3 surfaceN = normalize(N + E * detailN2.x - No * detailN2.y);

      // Combined Detail Micro-AO (velvety meadows, deep tree-canopy gaps & rock crevices!)
      float plainsMask = (1.0 - forestAny) * (1.0 - desertAny) * (1.0 - rockMask);
      float detailAO = 1.0;
      detailAO = mix(detailAO, 0.82 + 0.32 * meadowTone, plainsMask * detailStrength * 0.78);
      detailAO = mix(detailAO, 0.64 + 0.46 * forestDet.z, forestAny * detailStrength * 0.85);
      detailAO = mix(detailAO, 0.62 + 0.48 * rockDet.z, rockMask * detailStrength * 0.88);
      detailAO = mix(detailAO, 0.82 + 0.24 * desertDet.z, desertAny * (1.0 - rockMask) * detailStrength * 0.75);
      detailAO = mix(detailAO, 1.0, snowMask * 0.75);
      float totalAO = clamp(valleyAO * detailAO, 0.52, 1.18);

      // Painterly Civ VII / Total War Lighting:
      // Warm golden raking sunlight + luminous cerulean sky shadows + subtle warm earth bounce!
      float NdotL = dot(surfaceN, L);
      float diff = clamp(NdotL, 0.0, 1.0);
      float wrapDiff = clamp((NdotL + 0.20) / 1.20, 0.0, 1.0);
      vec3 sunKey = vec3(1.22, 1.11, 0.94) * mix(wrapDiff, diff, 0.62) * 0.96;

      float skyUp = 0.5 + 0.5 * dot(surfaceN, U);
      // Cool cerulean-slate sky fill in shadowed valleys (prevents dead grey/black shadows!)
      vec3 skyShadow = mix(vec3(0.19, 0.27, 0.40), vec3(0.36, 0.45, 0.56), skyUp);
      // Subtle warm earth bounce on sunlit undersides
      vec3 warmBounce = vec3(0.10, 0.08, 0.06) * (1.0 - skyUp) * diff;
      // Snow shadows glow painterly cool glacier-blue!
      vec3 snowAmbient = mix(vec3(0.30, 0.45, 0.66), vec3(0.52, 0.62, 0.74), skyUp);
      vec3 ambientFill = (mix(skyShadow, snowAmbient, snowMask * 0.78) + warmBounce) * totalAO * (0.42 + 0.58 * globeDay);

      landLin = toLinear(landCol) * (ambientFill + sunKey * (0.68 + 0.32 * totalAO));

      // Subtle PBR Specular: crystalline glint on alpine snow & crisp sheen on wet granite cliffs
      float specPow = mix(22.0, 56.0, snowMask);
      float specStr = mix(0.015, 0.20, snowMask) + rockMask * (1.0 - snowMask) * 0.045;
      specStr *= (1.0 - desertAny * 0.65) * (1.0 - forestAny * 0.6);
      landLin += vec3(1.0, 0.97, 0.92) * pow(max(dot(surfaceN, H), 0.0), specPow) * specStr * diff;

      // Crisp Flat Inland Lakes (Qinghai, Baikal, Great Lakes) + Orbital River Hint
      if (lakeWaterMask > 0.01) {
        vec3 spL = U * 63.71;
        float lw1 = cos(dot(spL * 24.0, vec3(0.72, 0.41, 0.56)) + uTime * 1.1);
        float lw2 = cos(dot(spL * 38.0, vec3(-0.46, 0.78, -0.42)) - uTime * 0.9);
        float lAmp = mix(0.004, 0.018, fineFade);
        vec3 lakeN = normalize(U + E * ((lw1 - lw2) * lAmp) + No * ((lw1 + lw2) * lAmp));
        float lDiff = clamp(dot(lakeN, L), 0.0, 1.0);
        float lFresnel = pow(1.0 - max(dot(lakeN, V), 0.0), 4.0);
        float lSpec = pow(max(dot(lakeN, H), 0.0), 64.0) * 0.24;
        vec3 lakeCol = mix(vec3(0.08, 0.34, 0.50), vec3(0.16, 0.50, 0.64), 0.4 + 0.6 * lDiff);
        vec3 lakeLin = toLinear(lakeCol) * (0.36 * globeDay + 0.74 * lDiff)
                     + toLinear(vec3(0.28, 0.54, 0.74)) * lFresnel * 0.24 * globeDay
                     + vec3(1.0, 0.96, 0.90) * lSpec;
        landLin = mix(landLin, lakeLin, lakeWaterMask * 0.94);
      }
      // 1400 AD Faction Sphere-of-Influence Overlay Mask (CK3 / EU4 / Civ VII style!)
      // Clipped strictly to exact Z11 coastlines & outside lakes, preserving full 3D mountain hillshade!
      if (uShowFactions > 0.5 && uFactionOpacity > 0.01 && lakeWaterMask < 0.55) {
        vec4 fm = texture2D(uFactionMaskTex, vMercUV);
        float fId = floor(fm.r * 255.0 + 0.5);
        if (fId > 0.5 && fm.a > 0.5) {
          vec3 fColSRGB = texture2D(uFactionPaletteTex, vec2((fId + 0.5) / 64.0, 0.5)).rgb;
          vec3 fColLin = toLinear(fColSRGB);

          // Manual bilinear smooth on border glow (G) & crisp frontier outline (B) only near borders (<5% pixels)
          float glowBand = fm.g;
          float borderLine = fm.b;
          if (glowBand > 0.01 || borderLine > 0.01) {
            vec2 fCoord = vMercUV * 2048.0 - 0.5;
            vec2 fi0 = floor(fCoord);
            vec2 ff = fract(fCoord);
            float inv2k = 1.0 / 2048.0;
            float fx0 = mod(fi0.x + 2048.0, 2048.0);
            float fx1 = mod(fi0.x + 1.0 + 2048.0, 2048.0);
            float fy0 = clamp(fi0.y, 0.0, 2047.0);
            float fy1 = clamp(fi0.y + 1.0, 0.0, 2047.0);
            vec2 gb00 = texture2D(uFactionMaskTex, (vec2(fx0, fy0) + 0.5) * inv2k).gb;
            vec2 gb10 = texture2D(uFactionMaskTex, (vec2(fx1, fy0) + 0.5) * inv2k).gb;
            vec2 gb01 = texture2D(uFactionMaskTex, (vec2(fx0, fy1) + 0.5) * inv2k).gb;
            vec2 gb11 = texture2D(uFactionMaskTex, (vec2(fx1, fy1) + 0.5) * inv2k).gb;
            vec2 gbSmooth = mix(mix(gb00, gb10, ff.x), mix(gb01, gb11, ff.x), ff.y);
            glowBand = gbSmooth.x;
            borderLine = gbSmooth.y;
          }

          // Highlight boost if player selected/hovered this empire in 1400 Factions Atlas
          float hasHL = step(0.5, uHighlightFactionId);
          float isMatch = 1.0 - step(0.5, abs(fId - uHighlightFactionId));
          float hlMult = mix(1.0, mix(0.48, 1.48, isMatch), hasHL);

          // Gently ease interior tint when diving ultra-close onto Z11 cities so PBR rocks/meadows shine
          float closeEase = mix(0.68, 1.0, smoothstep(1.5, 14.0, uCamAlt));
          float op = clamp(uFactionOpacity * hlMult, 0.0, 1.25);

          // Preserve 3D mountain hillshade & valley AO right underneath the imperial territory tint!
          float reliefLum = clamp(dot(landLin, vec3(0.299, 0.587, 0.114)) * 2.15, 0.18, 1.45);
          vec3 tintedRelief = fColLin * reliefLum;

          float interiorW = clamp(0.17 * op * closeEase, 0.0, 0.34);
          float innerGlowW = clamp(glowBand * 0.42 * op, 0.0, 0.68);
          vec3 borderHue = mix(fColLin * 0.42, vec3(0.95, 0.78, 0.36), isMatch * hasHL * 0.55 + 0.18);
          float borderW = clamp(borderLine * 0.80 * clamp(uFactionOpacity * 1.25, 0.0, 1.0) * mix(1.0, mix(0.60, 1.35, isMatch), hasHL), 0.0, 0.90);

          float landClean = (1.0 - lakeWaterMask);
          landLin = mix(landLin, tintedRelief, interiorW * landClean);
          landLin = mix(landLin, mix(tintedRelief, fColLin * (0.45 + 0.55 * globeDay), 0.42), innerGlowW * landClean);
          landLin = mix(landLin, borderHue * (0.35 + 0.75 * globeDay), borderW * landClean);
        }
      }
    }

    // 2) Jewel-Like Bathymetric Ocean (silky animated dual-layer swells, turquoise shelves, crisp surf)
    vec3 waterLin = vec3(0.0);
    if (landMask < 0.999) {
      float depth = max(0.0, -eC);
      vec3 cShore = vec3(0.18, 0.58, 0.64);   // crystal turquoise shallows
      vec3 cShelf = vec3(0.09, 0.38, 0.54);   // Mediterranean cerulean
      vec3 cBasin = vec3(0.045, 0.20, 0.37);  // royal sapphire basin
      vec3 cAbyss = vec3(0.020, 0.10, 0.22);  // deep indigo abyss

      vec3 oceanCol = mix(cShore, cShelf, smoothstep(0.0, 160.0, depth));
      oceanCol = mix(oceanCol, cBasin, smoothstep(160.0, 1500.0, depth));
      oceanCol = mix(oceanCol, cAbyss, smoothstep(1500.0, 4600.0, depth));

      vec3 sp = U * 63.71;
      float wFreq = mix(8.0, 32.0, fineFade);
      float s1 = cos(dot(sp * wFreq, vec3(0.68, 0.44, 0.58)) + uTime * 0.95);
      float s2 = cos(dot(sp * (wFreq * 1.53), vec3(-0.52, 0.71, -0.47)) - uTime * 1.15);
      float s3 = cos(dot(sp * (wFreq * 2.27), vec3(0.35, -0.62, 0.70)) + uTime * 1.45);
      float waveAmp = mix(0.004, 0.024, fineFade);
      vec3 waterN = normalize(U + E * ((s1 * 0.80 - s2 * 0.36 + s3 * 0.20) * waveAmp)
                                + No * ((s1 * 0.48 + s2 * 0.60 - s3 * 0.34) * waveAmp));

      float wDiff = clamp(dot(waterN, L), 0.0, 1.0);
      float fresnel = pow(1.0 - max(dot(waterN, V), 0.0), 4.0);
      float wSpecBroad = pow(max(dot(waterN, H), 0.0), 32.0) * 0.13 * globeDay;
      float wSpecTight = pow(max(dot(waterN, H), 0.0), 96.0) * (0.10 + 0.14 * fineFade) * globeDay;

      float deepBasinMask = smoothstep(220.0, 1400.0, depth);
      vec3 seaFloorN = normalize(U - E * (gxC * 2.0) + No * (gzC * 2.0));
      float seaFloorSlope = mix(1.0, clamp(dot(seaFloorN, L), 0.86, 1.08), deepBasinMask);

      waterLin = toLinear(oceanCol) * (0.28 * globeDay + 0.74 * wDiff) * seaFloorSlope;
      waterLin += toLinear(vec3(0.28, 0.54, 0.76)) * fresnel * 0.28 * globeDay;
      waterLin += vec3(1.0, 0.95, 0.86) * (wSpecBroad + wSpecTight);

      // Delicate crisp coastal surf right at 0m contour
      float foamWidth = clamp(coastBand * 0.68, 1.0, 4.5);
      float shoreEdge = exp(-pow(depth / foamWidth, 2.0)) * (1.0 - landMask);
      if (shoreEdge > 0.015) {
        float surfBreak = 0.60 + 0.40 * sin(dot(sp * 42.0, vec3(0.6, 0.5, 0.62)) - uTime * 1.4);
        float foam = shoreEdge * surfBreak * 0.30 * globeDay;
        waterLin = mix(waterLin, vec3(0.84, 0.93, 0.96), foam);
      }
    }

    vec3 litLin = mix(waterLin, landLin, landMask);

    // Subtle Rayleigh atmospheric limb scatter from orbital/mid altitude
    float orbitalWeight = smoothstep(14.0, 72.0, uCamAlt);
    float limbFresnel = pow(1.0 - max(dot(U, V), 0.0), 3.4);
    float sunLimb = smoothstep(-0.28, 0.45, dot(U, L));
    litLin += vec3(0.18, 0.48, 0.90) * limbFresnel * sunLimb * (0.48 * orbitalWeight + 0.10);

    // ACES Filmic Tone Map + subtle painterly saturation lift + Total War aerial perspective haze
    vec3 litSRGB = toSRGB(acesToneMap(litLin * 1.08));
    float lum = dot(litSRGB, vec3(0.299, 0.587, 0.114));
    litSRGB = clamp(mix(vec3(lum), litSRGB, 1.07), 0.0, 1.0);

    float lowAltHaze = 1.0 - smoothstep(14.0, 52.0, uCamAlt);
    float fogStart = max(uCamAlt * 1.85, 3.6);
    float fogEnd = max(uCamAlt * 11.0, 44.0);
    float fogFactor = smoothstep(fogStart, fogEnd, camDist) * 0.46 * lowAltHaze;
    vec3 fogSRGB = toSRGB(uFogColor);
    finalSRGB = mix(litSRGB, fogSRGB, clamp(fogFactor, 0.0, 0.58));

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
    } else if (lakeWaterMask > 0.45) {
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
    if (lakeWaterMask > 0.35) {
      hypCol = mix(hypCol, vec3(0.16, 0.52, 0.74), lakeWaterMask * 0.85);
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
  // REFINED UNIFORM GAME HEX GRID (Civ VII / Humankind style — zero neighbor DEM fetches!)
  // ===========================================================================
  float orbitalHexFade = 1.0 - smoothstep(42.0, 92.0, uCamAlt);

  if (uShowHex > 0.5 && orbitalHexFade > 0.005) {
    float hexCols = max(14.0, floor(EQUATOR_WORLD / max(uHexSpacing, 0.015) + 0.5));
    float sUV = 1.0 / hexCols;

    vec2 centerA;
    float edgeDist;
    evalHexSimple(vMercUV, sUV, centerA, edgeDist);

    float pxEdge = max(fwidth(edgeDist), 0.00015);
    float aaEdge = max(pxEdge * 1.25, 0.00022);
    float horizonFade = smoothstep(0.14, 0.38, max(dot(U, V), 0.0));
    float hexFade = surfaceMask
                  * orbitalHexFade
                  * horizonFade
                  * (1.0 - smoothstep(0.24, 0.55, pxEdge));

    // Crisp uniform ~1.4px antique-ivory/gold game hex outline (subtle, never noisy!)
    float lineW = min(0.016, pxEdge * 1.15);
    float lineStroke = 1.0 - smoothstep(lineW, lineW + aaEdge, edgeDist);
    float bgLum = dot(finalSRGB, vec3(0.299, 0.587, 0.114));
    vec3 hexCol = mix(vec3(0.96, 0.91, 0.76), vec3(0.30, 0.25, 0.18), smoothstep(0.55, 0.80, bgLum));
    float hexAlpha = (uMapMode < 0.5 ? 0.26 : 0.36) * mix(0.60, 1.0, landMask);
    finalSRGB = mix(finalSRGB, hexCol, lineStroke * hexFade * hexAlpha);

    // Crisp hover hex highlight
    if (uHasHover > 0.5 && hexFade > 0.01) {
      vec2 hCenter;
      float hEdge;
      evalHexSimple(uHoverMercUV, sUV, hCenter, hEdge);
      vec2 dC = vec2(mod(centerA.x - hCenter.x + 0.5, 1.0) - 0.5, centerA.y - hCenter.y);
      if (length(dC) < sUV * 0.25) {
        float hW = min(0.036, pxEdge * 2.6);
        float hBorder = 1.0 - smoothstep(hW, hW + aaEdge * 1.4, edgeDist);
        float hFill = mix(0.05, 0.12, smoothstep(0.0015, 0.008, pxEdge));
        finalSRGB = mix(finalSRGB, vec3(0.78, 0.95, 1.0), (hFill + hBorder * 0.58) * surfaceMask * orbitalHexFade);
      }
    }

    // Crisp golden selected hex highlight
    if (uHasSelected > 0.5 && hexFade > 0.01) {
      vec2 sCenter;
      float sEdge;
      evalHexSimple(uSelectedMercUV, sUV, sCenter, sEdge);
      vec2 dC = vec2(mod(centerA.x - sCenter.x + 0.5, 1.0) - 0.5, centerA.y - sCenter.y);
      if (length(dC) < sUV * 0.25) {
        float pulse = 0.82 + 0.18 * sin(uTime * 3.0);
        float sW = min(0.048, pxEdge * 3.4);
        float sBorder = 1.0 - smoothstep(sW, sW + aaEdge * 1.5, edgeDist);
        float sFill = mix(0.07, 0.15, smoothstep(0.0015, 0.008, pxEdge));
        finalSRGB = mix(finalSRGB, vec3(1.0, 0.84, 0.34), (sFill + sBorder * 0.76) * pulse * surfaceMask * orbitalHexFade);
      }
    }
  } else {
    // =========================================================================
    // TACTICAL TARGETING RETICLES (when Hex Grid is off or in Orbital Space View)
    // =========================================================================
    float ringScale = clamp(camDist * 0.013, 0.008, 2.0);

    if (uHasHover > 0.5) {
      vec2 dUV = vec2(mod(vMercUV.x - uHoverMercUV.x + 0.5, 1.0) - 0.5, vMercUV.y - uHoverMercUV.y);
      float d = length(dUV) * EQUATOR_WORLD * cosLat;
      float r = ringScale * 0.76;
      float w = max(r * 0.12, fwidth(d) * 1.35);
      float ring = 1.0 - smoothstep(w * 0.4, w * 1.4, abs(d - r));
      float fill = (1.0 - smoothstep(0.0, r, d)) * 0.12;
      finalSRGB = mix(finalSRGB, vec3(0.80, 0.96, 1.0), clamp(ring * 0.65 + fill, 0.0, 0.82) * surfaceMask);
    }

    if (uHasSelected > 0.5) {
      vec2 dUV = vec2(mod(vMercUV.x - uSelectedMercUV.x + 0.5, 1.0) - 0.5, vMercUV.y - uSelectedMercUV.y);
      float d = length(dUV) * EQUATOR_WORLD * cosLat;
      float pulse = 1.0 + 0.08 * sin(uTime * 3.2);
      float rOuter = ringScale * 1.10 * pulse;
      float rInner = ringScale * 0.40;
      float fwD = fwidth(d);
      float wOuter = max(rOuter * 0.11, fwD * 1.4);
      float wInner = max(rInner * 0.18, fwD * 1.25);
      float outerRing = 1.0 - smoothstep(wOuter * 0.4, wOuter * 1.4, abs(d - rOuter));
      float innerRing = 1.0 - smoothstep(wInner * 0.4, wInner * 1.4, abs(d - rInner));
      float glow = (1.0 - smoothstep(0.0, rOuter, d)) * 0.18;
      finalSRGB = mix(finalSRGB, vec3(1.0, 0.83, 0.30), clamp(max(outerRing, innerRing) * 0.90 + glow, 0.0, 0.94) * surfaceMask);
    }
  }

  gl_FragColor = vec4(finalSRGB, 1.0);
}
`;

let _fallbackMaskTex: THREE.DataTexture | null = null;
let _fallbackPaletteTex: THREE.DataTexture | null = null;

function getFallbackFactionTextures(): FactionTexturePair {
  if (!_fallbackMaskTex) {
    _fallbackMaskTex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1, THREE.RGBAFormat);
    _fallbackMaskTex.flipY = false;
    _fallbackMaskTex.minFilter = THREE.NearestFilter;
    _fallbackMaskTex.magFilter = THREE.NearestFilter;
    _fallbackMaskTex.generateMipmaps = false;
    _fallbackMaskTex.colorSpace = THREE.NoColorSpace;
    _fallbackMaskTex.needsUpdate = true;
  }
  if (!_fallbackPaletteTex) {
    _fallbackPaletteTex = new THREE.DataTexture(new Uint8Array(64 * 4), 64, 1, THREE.RGBAFormat);
    _fallbackPaletteTex.flipY = false;
    _fallbackPaletteTex.minFilter = THREE.NearestFilter;
    _fallbackPaletteTex.magFilter = THREE.NearestFilter;
    _fallbackPaletteTex.generateMipmaps = false;
    _fallbackPaletteTex.colorSpace = THREE.NoColorSpace;
    _fallbackPaletteTex.needsUpdate = true;
  }
  return { maskTexture: _fallbackMaskTex, paletteTexture: _fallbackPaletteTex };
}

export function createSharedTerrainUniforms(
  store: TerrainDataStore,
  details: TerrainDetailTextureSet,
  factions?: FactionTexturePair
): SharedTerrainUniforms {
  const factionTex = factions ?? getFallbackFactionTextures();
  return {
    uTime: { value: 0 },
    uHeightScale: { value: 0.0001 },
    uDemIsFloat: { value: store.demIsFloat ? 1 : 0 },
    uMapMode: { value: 0 },
    uShowHex: { value: 0 },
    uHexSpacing: { value: 0.48 },
    uSunDir: { value: new THREE.Vector3(0.55, 0.65, 0.52).normalize() },
    uHoverMercUV: { value: new THREE.Vector2(0.5, 0.5) },
    uSelectedMercUV: { value: new THREE.Vector2(0.5, 0.5) },
    uHasHover: { value: 0 },
    uHasSelected: { value: 0 },
    uCamPos: { value: new THREE.Vector3(0, 120, 180) },
    uCamAlt: { value: 168 },
    uFogColor: { value: new THREE.Color(0x0c1726) },
    uShowFactions: { value: 0 },
    uFactionOpacity: { value: 0.68 },
    uHighlightFactionId: { value: 0 },
    uBiomeTex: { value: store.getSafeBiomeTexture() },
    uAlbedoTex: { value: store.getSafeAlbedoTexture() },
    uRockDetailTex: { value: details.rockDetailTex },
    uForestDetailTex: { value: details.forestDetailTex },
    uDesertDetailTex: { value: details.desertDetailTex },
    uPlainsDetailTex: { value: details.plainsDetailTex },
    uFactionMaskTex: { value: factionTex.maskTexture },
    uFactionPaletteTex: { value: factionTex.paletteTexture },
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
  shared.uDemIsFloat.value = store.demIsFloat ? 1 : 0;
  shared.uMapMode.value = mapModeToInt(settings.mapMode);
  shared.uShowHex.value = settings.showHex ? 1 : 0;
  shared.uHexSpacing.value = Math.max(settings.hexSpacingWorld, 0.015);
  shared.uSunDir.value.copy(settings.sunDir).normalize();
  shared.uHoverMercUV.value.copy(settings.hoverMercUV);
  shared.uSelectedMercUV.value.copy(settings.selectedMercUV);
  shared.uHasHover.value = settings.hasHover ? 1 : 0;
  shared.uHasSelected.value = settings.hasSelected ? 1 : 0;
  shared.uCamPos.value.copy(settings.cameraPos);
  shared.uCamAlt.value = Math.max(cameraAltitude, 0.05);
  shared.uFogColor.value.copy(settings.fogColor);
  shared.uShowFactions.value = settings.showFactions ? 1 : 0;
  shared.uFactionOpacity.value = settings.factionOpacity ?? 0.68;
  shared.uHighlightFactionId.value = settings.highlightedFactionNumId ?? 0;
  shared.uBiomeTex.value = store.getSafeBiomeTexture();
  shared.uAlbedoTex.value = store.getSafeAlbedoTexture();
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
      uTime: shared.uTime,
      uHeightScale: shared.uHeightScale,
      uDemIsFloat: shared.uDemIsFloat,
      uMapMode: shared.uMapMode,
      uShowHex: shared.uShowHex,
      uHexSpacing: shared.uHexSpacing,
      uSunDir: shared.uSunDir,
      uHoverMercUV: shared.uHoverMercUV,
      uSelectedMercUV: shared.uSelectedMercUV,
      uHasHover: shared.uHasHover,
      uHasSelected: shared.uHasSelected,
      uCamPos: shared.uCamPos,
      uCamAlt: shared.uCamAlt,
      uFogColor: shared.uFogColor,
      uShowFactions: shared.uShowFactions,
      uFactionOpacity: shared.uFactionOpacity,
      uHighlightFactionId: shared.uHighlightFactionId,
      uBiomeTex: shared.uBiomeTex,
      uAlbedoTex: shared.uAlbedoTex,
      uRockDetailTex: shared.uRockDetailTex,
      uForestDetailTex: shared.uForestDetailTex,
      uDesertDetailTex: shared.uDesertDetailTex,
      uPlainsDetailTex: shared.uPlainsDetailTex,
      uFactionMaskTex: shared.uFactionMaskTex,
      uFactionPaletteTex: shared.uFactionPaletteTex,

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

export function createTerrainMaterial(
  store: TerrainDataStore,
  details: TerrainDetailTextureSet
): THREE.ShaderMaterial {
  const shared = createSharedTerrainUniforms(store, details);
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
