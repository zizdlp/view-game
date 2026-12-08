import * as THREE from 'three';
import { MapMode } from '../types/terrain';
import { TerrainDataStore, TileDemLookup } from './TerrainDataStore';

export interface TerrainRenderSettings {
  mapMode: MapMode;
  showHex: boolean;
  hexSpacingWorld: number;
  sunDir: THREE.Vector3;
  hoverWorldXZ: THREE.Vector2;
  selectedWorldXZ: THREE.Vector2;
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
  uHexSpacing: { value: number };
  uSunDir: { value: THREE.Vector3 };
  uHoverXZ: { value: THREE.Vector2 };
  uSelectedXZ: { value: THREE.Vector2 };
  uHasHover: { value: number };
  uHasSelected: { value: number };
  uCamPos: { value: THREE.Vector3 };
  uFogColor: { value: THREE.Color };
  uBiomeTex: { value: THREE.Texture };
  uAlbedoTex: { value: THREE.Texture };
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
  // AWS Terrarium RGB encoding: (R*256 + G + B/256) - 32768
  // Texture values are normalized [0,1] from 8-bit channels
  return dot(rgb, vec3(65280.0, 255.0, 0.99609375)) - 32768.0;
}

float sampleDemBilinear(sampler2D demTex, vec2 uv, float texSize) {
  vec2 coord = uv * texSize - 0.5;
  vec2 i0 = floor(coord);
  vec2 f = fract(coord);
  vec2 maxIdx = vec2(texSize - 1.0);
  // Base global DEM (2048px) wraps seamlessly horizontally across dateline;
  // individual 256px streamed tiles clamp cleanly to tile edges.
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

uniform vec2 uTileOrigin;
uniform float uTileSize;
uniform float uWrapOffset;
uniform sampler2D uDemTex;
uniform vec4 uDemUvRect;
uniform float uDemTexSize;
uniform float uHeightScale;

varying vec3 vWorldPos;
varying vec2 vMercUV;
varying vec2 vTileUV;
varying vec2 vDemUV;
varying float vElevM;
varying float vSkirt;

${COMMON_DEM_GLSL}

void main() {
  vec2 localUV = position.xz;
  vec2 baseWorldXZ = uTileOrigin + localUV * uTileSize;
  vec2 mercUV = (baseWorldXZ + 128.0) / 256.0;
  vec2 demUV = uDemUvRect.xy + localUV * uDemUvRect.zw;

  float elevM = sampleDemBilinear(uDemTex, demUV, uDemTexSize);
  float dispY = max(elevM, 0.0) * uHeightScale;

  // Drop skirt vertices below tile edges to seal all inter-LOD cracks cleanly
  float skirtDrop = max(uTileSize * 0.048, 0.028);
  dispY -= aSkirt * skirtDrop;

  vec3 worldPos = vec3(baseWorldXZ.x + uWrapOffset, dispY, baseWorldXZ.y);

  vWorldPos = worldPos;
  vMercUV = mercUV;
  vTileUV = localUV;
  vDemUV = demUV;
  vElevM = elevM;
  vSkirt = aSkirt;

  gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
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
uniform vec2 uHoverXZ;
uniform vec2 uSelectedXZ;
uniform float uHasHover;
uniform float uHasSelected;
uniform vec3 uCamPos;
uniform vec3 uFogColor;

uniform sampler2D uDemTex;
uniform vec4 uDemUvRect;
uniform float uDemTexSize;
uniform float uDemWorldPx;
uniform float uTileZoom;
uniform float uWrapOffset;
uniform sampler2D uBiomeTex;
uniform sampler2D uAlbedoTex;

varying vec3 vWorldPos;
varying vec2 vMercUV;
varying vec2 vTileUV;
varying vec2 vDemUV;
varying float vElevM;
varying float vSkirt;

${COMMON_DEM_GLSL}

// --- Fast Procedural Noise (seamless world space) ---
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

// --- Exact Pointy-Top Hexagonal Grid Helper ---
// Returns vec4(hexCenterX, hexCenterZ, edgeDistInHexUnits, hexIdHash)
vec4 hexMetrics(vec2 worldXZ, float spacing) {
  float s = max(spacing, 0.005);
  // Pointy-top hex radius R such that center-to-center spacing = s = sqrt(3)*R
  float R = s / 1.7320508;
  vec2 p = worldXZ / R;

  // World -> fractional axial (q, r)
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

  // Axial center back to world space
  vec2 center = vec2(
    1.7320508 * (rq + rr * 0.5),
    1.5 * rr
  ) * R;

  // Local point relative to hex center in normalized hex units (apothem = 0.5*sqrt(3)*R)
  vec2 d = abs((worldXZ - center) / R);
  // Pointy-top hex SDF: vertical flat sides at d.x = sqrt(3)/2,
  // angled flat sides with normals (±1/2, ±sqrt(3)/2) at distance sqrt(3)/2
  float hexDist = max(d.x * 0.5 + d.y * 0.8660254, d.x);
  // Boundary is at hexDist = 0.8660254; normalize so edgeDist = 0 at border, 1 at center
  float edgeDist = max(0.0, (0.8660254 - hexDist) / 0.8660254);

  return vec4(center, edgeDist, hash21(vec2(rq, rr)));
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

// --- Hypsometric Elevation Palette (Mode 3) ---
vec3 hypsometricColor(float elev) {
  if (elev <= 0.0) {
    float depth = -elev;
    vec3 shallow = vec3(0.18, 0.48, 0.62);
    vec3 mid = vec3(0.09, 0.27, 0.46);
    vec3 deep = vec3(0.04, 0.12, 0.26);
    vec3 c1 = mix(shallow, mid, smoothstep(0.0, 1200.0, depth));
    return mix(c1, deep, smoothstep(1200.0, 5000.0, depth));
  }
  vec3 c0 = vec3(0.18, 0.49, 0.30);  // 0m valley green
  vec3 c1 = vec3(0.42, 0.65, 0.33);  // 250m lowland chartreuse
  vec3 c2 = vec3(0.81, 0.72, 0.37);  // 750m ochre
  vec3 c3 = vec3(0.80, 0.48, 0.25);  // 1500m terracotta
  vec3 c4 = vec3(0.56, 0.28, 0.21);  // 2600m mountain umber
  vec3 c5 = vec3(0.55, 0.51, 0.59);  // 4000m high alpine slate
  vec3 c6 = vec3(0.95, 0.97, 0.99);  // 5600m+ glacial summit

  vec3 col = mix(c0, c1, smoothstep(0.0, 250.0, elev));
  col = mix(col, c2, smoothstep(250.0, 750.0, elev));
  col = mix(col, c3, smoothstep(750.0, 1500.0, elev));
  col = mix(col, c4, smoothstep(1500.0, 2600.0, elev));
  col = mix(col, c5, smoothstep(2600.0, 4000.0, elev));
  col = mix(col, c6, smoothstep(4000.0, 5600.0, elev));
  return col;
}

// --- High-Contrast Biome Classification Palette (Mode 1) ---
vec3 classifyBiomeColor(
  float elev,
  float slopeDeg,
  float arid,
  float veg,
  float clim,
  float fw,
  float absSinLat
) {
  if (fw >= 0.52 && slopeDeg < 6.5) return vec3(0.18, 0.55, 0.75); // river_lake
  if (elev <= 0.0) {
    return elev < -220.0 ? vec3(0.05, 0.20, 0.35) : vec3(0.13, 0.45, 0.56);
  }
  if ((clim < 0.085 && veg < 0.08) || (absSinLat > 0.961 && elev > 600.0 && veg < 0.08)) {
    return vec3(0.90, 0.94, 0.97); // polar_ice
  }
  float plateauRainShadow = smoothstep(0.24, 0.38, arid) * (1.0 - smoothstep(5.5, 14.0, slopeDeg)) * 1050.0;
  float snowLine = 880.0 + clim * 4300.0 + arid * 4200.0 + plateauRainShadow;
  if (elev >= snowLine + 240.0 || (elev >= snowLine - 60.0 && slopeDeg >= 10.0)) {
    return vec3(0.86, 0.90, 0.94); // alpine_peak
  }
  if (slopeDeg >= 11.5 || (elev >= 2350.0 && slopeDeg >= 5.5) || (elev >= 3450.0 && arid < 0.30)) {
    return vec3(0.45, 0.40, 0.36); // mountain
  }
  if (slopeDeg >= 4.5 || (elev >= 950.0 && slopeDeg >= 2.8 && arid < 0.45)) {
    return vec3(0.57, 0.60, 0.35); // hills
  }
  if (clim < 0.175 && veg < 0.28) return vec3(0.50, 0.58, 0.53); // tundra
  if (clim < 0.305 && veg >= 0.22) return vec3(0.17, 0.35, 0.27); // taiga
  if (clim >= 0.72 && veg >= 0.44 && arid < 0.16) return vec3(0.09, 0.36, 0.19); // rainforest
  if (arid >= 0.32 && veg < 0.12 && (elev >= 1250.0 || (arid < 0.70 && clim < 0.45 && veg < 0.06))) {
    return vec3(0.67, 0.56, 0.42); // gobi_plateau
  }
  if (arid >= 0.58 && veg < 0.075 && (clim >= 0.46 || arid >= 0.73)) {
    return vec3(0.86, 0.71, 0.43); // desert
  }
  if (arid >= 0.34 && veg < 0.24) return vec3(0.66, 0.67, 0.36); // steppe
  if (veg >= 0.43 && arid < 0.20) return vec3(0.21, 0.45, 0.25); // temperate_forest
  return vec3(0.43, 0.66, 0.33); // plains
}

void main() {
  // Per-pixel bilinear Terrarium DEM height + finite differences
  float texStep = 1.0 / uDemTexSize;
  float eC = sampleDemBilinear(uDemTex, vDemUV, uDemTexSize);
  float eL = sampleDemBilinear(uDemTex, vDemUV + vec2(-texStep, 0.0), uDemTexSize);
  float eR = sampleDemBilinear(uDemTex, vDemUV + vec2( texStep, 0.0), uDemTexSize);
  float eU = sampleDemBilinear(uDemTex, vDemUV + vec2(0.0, -texStep), uDemTexSize);
  float eD = sampleDemBilinear(uDemTex, vDemUV + vec2(0.0,  texStep), uDemTexSize);

  // Exact Mercator latitude cos(lat) & sin(lat) without tanh()
  float sinhArg = 3.14159265 * (1.0 - 2.0 * clamp(vMercUV.y, 0.001, 0.999));
  float expS = exp(clamp(sinhArg, -6.0, 6.0));
  float sinhVal = 0.5 * (expS - 1.0 / expS);
  float invHyp = 1.0 / sqrt(1.0 + sinhVal * sinhVal);
  float cosLat = max(0.15, invHyp);
  float absSinLat = abs(sinhVal) * invHyp;

  // Physical pixel size in meters & world units at this DEM source zoom
  float pxMeters = (40075016.686 * cosLat) / max(uDemWorldPx, 256.0);
  float pxWorld = 256.0 / max(uDemWorldPx, 256.0);

  // Exact 3D geometric surface normal matching displaced mesh
  float dYdx = (max(eR, 0.0) - max(eL, 0.0)) * uHeightScale / (2.0 * pxWorld);
  float dYdz = (max(eD, 0.0) - max(eU, 0.0)) * uHeightScale / (2.0 * pxWorld);
  vec3 N = normalize(vec3(-dYdx, 1.0, -dYdz));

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

  // Sample Earth biome channels & NASA Blue Marble albedo
  vec4 biome = texture2D(uBiomeTex, vMercUV);
  float arid = biome.r;
  float veg = biome.g;
  float clim = biome.b;
  float fw = biome.a;
  vec3 nasaAlbedo = texture2D(uAlbedoTex, vMercUV).rgb;

  // Sharp zoom-adaptive coastline transition & slope-gated freshwater mask
  // (flatWaterGate prevents coarse 2048px river rasters from climbing steep canyon cliffs at Z7-Z11)
  float coastBand = clamp(pxMeters * 0.00075, 1.4, 16.0);
  float landMask = smoothstep(-coastBand, coastBand * 0.45, eC);
  float flatWaterGate = 1.0 - smoothstep(1.6, 5.8, tacticalSlopeDeg);
  float riverMask = smoothstep(0.46, 0.80, fw) * landMask * flatWaterGate;

  // Camera view geometry
  vec3 toCam = uCamPos - vWorldPos;
  float camDist = length(toCam);
  vec3 V = toCam / max(camDist, 0.0001);
  vec3 L = normalize(uSunDir);

  // Continuous world coordinates for seamless procedural micro-detail
  vec2 baseWorldXZ = vec2(vWorldPos.x - uWrapOffset, vWorldPos.z);
  float detailFade = 1.0 - smoothstep(12.0, 75.0, camDist);
  float fineFade = 1.0 - smoothstep(1.2, 16.0, camDist);

  float nMacro = fbm3(baseWorldXZ * 0.65);
  float nMid = fbm3(baseWorldXZ * 4.2);
  float nFine = vnoise(baseWorldXZ * 26.0);

  // Unconditional screen-space elevation derivative (avoids non-uniform branch fwidth artifacts)
  float fwElev = fwidth(eC);
  float surfaceMask = step(vSkirt, 0.05);

  vec3 finalSRGB = vec3(0.0);

  if (uMapMode < 0.5) {
    // =========================================================================
    // MODE 0: AAA GRAND-STRATEGY NATURAL EARTH
    // =========================================================================

    // 1) Rich stylized-natural base biome blending
    vec3 plainsCol = mix(vec3(0.39, 0.58, 0.29), vec3(0.52, 0.66, 0.35), nMacro);
    vec3 tempForestCol = mix(vec3(0.17, 0.38, 0.21), vec3(0.24, 0.46, 0.26), nMid);
    vec3 rainforestCol = mix(vec3(0.08, 0.31, 0.16), vec3(0.14, 0.40, 0.20), nMid);
    vec3 taigaCol = mix(vec3(0.15, 0.30, 0.23), vec3(0.21, 0.36, 0.27), nMacro);
    vec3 steppeCol = mix(vec3(0.59, 0.60, 0.34), vec3(0.71, 0.64, 0.39), nMacro);
    vec3 gobiCol = mix(vec3(0.62, 0.51, 0.38), vec3(0.71, 0.59, 0.44), nMid);
    vec3 tundraCol = mix(vec3(0.47, 0.54, 0.47), vec3(0.58, 0.61, 0.54), nMacro);
    vec3 iceCol = mix(vec3(0.84, 0.90, 0.95), vec3(0.95, 0.97, 0.99), nMacro);

    // Desert with subtle Sahara/Outback warmth + procedural wind-rippled sand dunes
    float dunePhase = dot(baseWorldXZ * 9.5, vec2(0.84, 0.54)) + nMacro * 5.2;
    float duneRipple = 0.5 + 0.5 * sin(dunePhase + sin(dunePhase * 0.5) * 0.7);
    float redWarmth = clamp((nasaAlbedo.r - nasaAlbedo.b) * 1.4, 0.0, 1.0);
    vec3 desertLight = mix(vec3(0.86, 0.74, 0.49), vec3(0.82, 0.58, 0.36), redWarmth * 0.45);
    vec3 desertShadow = mix(vec3(0.72, 0.56, 0.34), vec3(0.66, 0.42, 0.25), redWarmth * 0.45);
    vec3 desertCol = mix(desertShadow, desertLight, mix(0.5, duneRipple, 0.48 * detailFade + 0.18));

    // Smooth biome composition from Earth channels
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

    // Subtle canopy & meadow organic variation when zoomed in
    float canopyTex = (nMid - 0.5) * 0.14 + (nFine - 0.5) * 0.08 * fineFade;
    landCol *= 1.0 + canopyTex * (0.45 + 0.55 * detailFade);

    // Blend ~28% real NASA Blue Marble albedo for genuine continental color fidelity
    vec3 nasaBoost = clamp((nasaAlbedo - 0.5) * 1.15 + 0.5, 0.0, 1.0);
    landCol = mix(landCol, nasaBoost, 0.28 * (1.0 - wIce * 0.7));

    // 2) Slope-driven craggy rock cliff faces with subtle geological strata
    float rockMask = smoothstep(7.2, 19.5, tacticalSlopeDeg);
    rockMask = max(rockMask, smoothstep(2400.0, 3800.0, eC) * smoothstep(3.5, 11.0, tacticalSlopeDeg) * 0.78);
    float strata = 0.5 + 0.5 * sin(eC * 0.022 + nMid * 4.5);
    vec3 rockDark = vec3(0.31, 0.28, 0.26);
    vec3 rockWarm = vec3(0.49, 0.44, 0.39);
    vec3 rockCol = mix(rockDark, rockWarm, 0.35 + 0.45 * strata + 0.20 * nFine);
    // High alpine slate shifts slightly cooler grey
    rockCol = mix(rockCol, vec3(0.42, 0.44, 0.47), smoothstep(2600.0, 4800.0, eC) * 0.45);
    landCol = mix(landCol, rockCol, rockMask * (1.0 - wIce * 0.6));

    // 3) Elevation + latitude + aridity rain-shadow snowline
    // Keeps flat arid Tibetan plateau floor textured ochre/slate while Alps (>2400m),
    // Qilian ridges, Kunlun & Himalayas gleam with crisp alpine snowcaps!
    float plateauRainShadow = smoothstep(0.24, 0.38, arid) * (1.0 - smoothstep(5.5, 14.0, tacticalSlopeDeg)) * 1050.0;
    float snowLine = 880.0 + clim * 4300.0 + arid * 4200.0 + plateauRainShadow + (nMacro - 0.5) * 300.0;
    float snowMask = smoothstep(snowLine - 260.0, snowLine + 520.0, eC);
    // Gently expose dark craggy granite only on sheerest near-vertical walls (>28°)
    snowMask *= 1.0 - smoothstep(28.0, 48.0, tacticalSlopeDeg) * 0.34;
    snowMask = clamp(max(snowMask, wIce), 0.0, 1.0);
    vec3 snowCol = vec3(0.93, 0.96, 0.99);
    landCol = mix(landCol, snowCol, snowMask);

    // 4) Micro-bump normal perturbation for dunes, rock crags, and forest canopy
    vec3 surfaceN = N;
    if (detailFade > 0.01) {
      float eps = 0.03;
      float d1 = fbm3((baseWorldXZ + vec2(eps, 0.0)) * 8.5) - fbm3((baseWorldXZ - vec2(eps, 0.0)) * 8.5);
      float d2 = fbm3((baseWorldXZ + vec2(0.0, eps)) * 8.5) - fbm3((baseWorldXZ - vec2(0.0, eps)) * 8.5);
      float bumpAmt = (rockMask * 0.30 + wDesert * 0.14 + (wForest + wRainforest) * 0.12) * detailFade;
      // Add directional sand dune normal ripple in deserts
      float duneGrad = cos(dunePhase) * wDesert * (1.0 - rockMask) * 0.18 * detailFade;
      surfaceN = normalize(N + vec3(d1 * bumpAmt + duneGrad * 0.84, 0.0, d2 * bumpAmt + duneGrad * 0.54));
    }

    // 5) Land directional hillshading + hemisphere sky ambient + valley AO
    float NdotL = dot(surfaceN, L);
    float diff = clamp(NdotL, 0.0, 1.0);
    float wrapDiff = clamp((NdotL + 0.22) / 1.22, 0.0, 1.0);
    // Warm sunlight key + cool azure sky bounce in shadowed slopes
    vec3 sunLight = vec3(1.18, 1.11, 0.98) * mix(wrapDiff, diff, 0.55) * 0.92;
    float skyUp = 0.5 + 0.5 * surfaceN.y;
    vec3 ambientSky = mix(vec3(0.18, 0.23, 0.32), vec3(0.35, 0.42, 0.50), skyUp) * valleyAO;
    // Cool-blue shadows on snowcaps for authentic alpine brilliance
    vec3 snowAmbient = mix(vec3(0.32, 0.44, 0.62), vec3(0.52, 0.60, 0.70), skyUp);
    ambientSky = mix(ambientSky, snowAmbient, snowMask * 0.75);

    vec3 landLin = toLinear(landCol) * (ambientSky + sunLight * (0.72 + 0.28 * valleyAO));

    // Crisp subtle specular sheen on snow & alpine ice
    vec3 H = normalize(L + V);
    float specPow = mix(18.0, 42.0, snowMask);
    float specStr = mix(0.02, 0.18, snowMask) * (1.0 - wDesert * 0.7);
    landLin += vec3(1.0, 0.97, 0.92) * pow(max(dot(surfaceN, H), 0.0), specPow) * specStr * diff;

    // 6) Freshwater lakes & flat valley rivers (slope-gated biome alpha channel)
    if (riverMask > 0.01) {
      float rw1 = cos(dot(baseWorldXZ * 42.0, vec2(0.85, 0.52)) + uTime * 1.2);
      float rw2 = cos(dot(baseWorldXZ * 61.0, vec2(-0.48, 0.88)) - uTime * 1.0);
      float rAmp = mix(0.005, 0.022, fineFade);
      vec3 riverN = normalize(vec3((rw1 - rw2) * rAmp, 1.0, (rw1 + rw2) * rAmp));
      float rDiff = clamp(dot(riverN, L), 0.0, 1.0);
      float rSpec = pow(max(dot(riverN, H), 0.0), 48.0) * 0.16;
      vec3 riverCol = mix(vec3(0.08, 0.31, 0.47), vec3(0.14, 0.44, 0.59), 0.45 + 0.55 * rDiff);
      vec3 riverLin = toLinear(riverCol) * (0.44 + 0.72 * rDiff) + vec3(0.92, 0.96, 1.0) * rSpec;
      landLin = mix(landLin, riverLin, riverMask * 0.90);
    }

    // 7) Bathymetric Ocean (elev <= 0): silky wave sheen, zero blocky noise or shelf grid moiré
    vec3 waterLin = vec3(0.0);
    if (landMask < 0.999) {
      float depth = max(0.0, -eC);
      vec3 cShore = vec3(0.18, 0.55, 0.62);   // turquoise shallows
      vec3 cShelf = vec3(0.10, 0.37, 0.52);   // cerulean continental shelf
      vec3 cBasin = vec3(0.05, 0.21, 0.37);   // deep royal cobalt
      vec3 cAbyss = vec3(0.025, 0.11, 0.23);  // abyssal trench

      vec3 oceanCol = mix(cShore, cShelf, smoothstep(0.0, 180.0, depth));
      oceanCol = mix(oceanCol, cBasin, smoothstep(180.0, 1600.0, depth));
      oceanCol = mix(oceanCol, cAbyss, smoothstep(1600.0, 4800.0, depth));

      // Smooth multi-directional trigonometric wave normal (distance-attenuated, zero blocky cells)
      float wFreq = mix(24.0, 68.0, fineFade);
      float s1 = cos(dot(baseWorldXZ * wFreq, vec2(0.86, 0.51)) + uTime * 0.95);
      float s2 = cos(dot(baseWorldXZ * (wFreq * 1.47), vec2(-0.42, 0.91)) - uTime * 1.15);
      float s3 = cos(dot(baseWorldXZ * (wFreq * 2.13), vec2(0.31, -0.95)) + uTime * 1.45);
      float waveAmp = mix(0.004, 0.024, fineFade);
      vec3 waterN = normalize(vec3(
        (s1 * 0.86 - s2 * 0.27 + s3 * 0.12) * waveAmp,
        1.0,
        (s1 * 0.51 + s2 * 0.59 - s3 * 0.38) * waveAmp
      ));

      float wDiff = clamp(dot(waterN, L), 0.0, 1.0);
      float fresnel = pow(1.0 - max(dot(waterN, V), 0.0), 4.0);
      float wSpecBroad = pow(max(dot(waterN, H), 0.0), 28.0) * 0.12;
      float wSpecTight = pow(max(dot(waterN, H), 0.0), 84.0) * (0.09 + 0.11 * fineFade);

      // Gentle seabed bathymetry shading only in deep ocean basins (avoids shallow-shelf quantization grid)
      float deepBasinMask = smoothstep(220.0, 1400.0, depth);
      float seaFloorSlope = mix(
        1.0,
        clamp(dot(normalize(vec3(-gxC * 2.2, 1.0, -gzC * 2.2)), L), 0.84, 1.10),
        deepBasinMask
      );

      waterLin = toLinear(oceanCol) * (0.38 + 0.68 * wDiff) * seaFloorSlope;
      waterLin += toLinear(vec3(0.24, 0.45, 0.62)) * fresnel * 0.22;
      waterLin += vec3(1.0, 0.95, 0.88) * (wSpecBroad + wSpecTight);

      // Subtle organic shoreline foam restricted tightly to the 0m coastal contour
      float foamWidth = clamp(coastBand * 0.72, 1.2, 5.0);
      float shoreEdge = exp(-pow(depth / foamWidth, 2.0)) * (1.0 - landMask);
      float foamOrganic = 0.55 + 0.45 * fbm3(baseWorldXZ * 4.5 + vec2(uTime * 0.04, -uTime * 0.03));
      float foam = shoreEdge * foamOrganic * 0.24;
      waterLin = mix(waterLin, vec3(0.80, 0.89, 0.93), foam);
    }

    vec3 litLin = mix(waterLin, landLin, landMask);

    // Tone-map lit terrain to sRGB, then blend seamlessly into renderer backdrop fogColor
    vec3 litSRGB = toSRGB(acesToneMap(litLin * 1.08));
    float camAlt = max(uCamPos.y, 0.05);
    float fogStart = max(camAlt * 1.65, 3.5);
    float fogEnd = max(camAlt * 10.5, 42.0);
    float fogFactor = smoothstep(fogStart, fogEnd, camDist) * mix(0.55, 0.16, smoothstep(8.0, 70.0, camAlt));
    vec3 fogSRGB = toSRGB(uFogColor);
    finalSRGB = mix(litSRGB, fogSRGB, clamp(fogFactor, 0.0, 0.72));

  } else if (uMapMode < 1.5) {
    // =========================================================================
    // MODE 1: HIGH-CONTRAST GRAND-STRATEGY BIOME MAP
    // =========================================================================
    vec3 bioCol = classifyBiomeColor(eC, tacticalSlopeDeg, arid, veg, clim, fw, absSinLat);
    float hill = clamp(dot(N, L), 0.0, 1.0);
    float shade = mix(0.62 + 0.44 * hill, 0.56 + 0.58 * hill, landMask) * mix(1.0, valleyAO, landMask * 0.75);
    vec3 col = bioCol * shade;
    // Crisp dark coastal shoreline ink outline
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
      passCol = vec3(0.16, 0.52, 0.74); // river crossing barrier
    } else {
      bool isPolarIce = (clim < 0.085 && veg < 0.08);
      if (isPolarIce || tacticalSlopeDeg >= 21.0 || eC >= 4450.0) {
        // Impassable sheer cliffs / >4450m alpine barriers -> crimson-charcoal
        float severity = clamp((tacticalSlopeDeg - 21.0) / 18.0 + max(0.0, eC - 4450.0) / 2200.0, 0.0, 1.0);
        passCol = mix(vec3(0.66, 0.18, 0.19), vec3(0.28, 0.09, 0.12), severity);
      } else if (tacticalSlopeDeg >= 9.0) {
        // Prime 关隘 chokepoint ridges & mountain passes (9°–21°) -> glowing tactical amber-gold
        float t = smoothstep(9.0, 20.5, tacticalSlopeDeg);
        passCol = mix(vec3(0.88, 0.62, 0.15), vec3(0.98, 0.78, 0.24), t);
      } else if (tacticalSlopeDeg >= 4.5) {
        // Rolling hills / rough maneuver -> chartreuse-olive
        float t = smoothstep(4.5, 9.0, tacticalSlopeDeg);
        passCol = mix(vec3(0.47, 0.67, 0.25), vec3(0.66, 0.65, 0.22), t);
      } else {
        // Open maneuver plains -> crisp emerald (slightly desaturated in dense jungle/desert)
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

    // Subtle topographic 500m contour lines on mountains to highlight saddles/passes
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
    // MODE 3: HYPSOMETRIC ELEVATION + TOPOGRAPHIC CONTOUR LINES
    // =========================================================================
    vec3 hypCol = hypsometricColor(eC);
    if (riverMask > 0.35) {
      hypCol = mix(hypCol, vec3(0.16, 0.52, 0.74), riverMask * 0.85);
    }
    float hill = clamp(dot(N, L), 0.0, 1.0);
    float shade = (0.58 + 0.54 * hill) * mix(1.0, valleyAO, landMask * 0.8);
    vec3 col = hypCol * shade;

    // Adaptive crisp anti-aliased contour lines (no moiré at global zoom!)
    float camAlt = max(uCamPos.y, 0.05);
    float minorStep = camAlt < 1.8 ? 100.0 : (camAlt < 10.0 ? 250.0 : 500.0);
    float majorStep = minorStep * 4.0;

    if (landMask > 0.45) {
      float mPhase = eC / minorStep;
      float mFw = max(fwElev / minorStep, 0.001);
      float mLine = (1.0 - smoothstep(0.0, 1.25, abs(fract(mPhase - 0.5) - 0.5) / mFw));
      // Fade out minor contours where slopes are too dense (prevents dark aliasing blobs)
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
  // GPU SDF HEXAGONAL GRID OVERLAY (when uShowHex > 0.5, uniform control flow)
  // ===========================================================================
  if (uShowHex > 0.5) {
    vec4 hm = hexMetrics(vWorldPos.xz, uHexSpacing);
    float edgeDist = hm.z;
    float fwEdge = max(fwidth(edgeDist), 0.006);
    float lineWidth = 0.022;
    float hexLine = 1.0 - smoothstep(lineWidth, lineWidth + fwEdge * 1.45, edgeDist);
    float hexShadow = 1.0 - smoothstep(lineWidth + 0.015, lineWidth + 0.015 + fwEdge * 2.2, edgeDist);

    // Distance fade so distant horizon never aliases
    float hexFade = surfaceMask
                  * (1.0 - smoothstep(uHexSpacing * 28.0, uHexSpacing * 72.0, camDist))
                  * (1.0 - smoothstep(0.22, 0.52, fwEdge));
    float baseAlpha = uMapMode < 0.5 ? 0.34 : 0.46;

    // Dual-tone shadow + crisp parchment/gold hex stroke for legibility over snow & ocean
    finalSRGB = mix(finalSRGB, vec3(0.05, 0.07, 0.10), hexShadow * hexFade * baseAlpha * 0.55);
    finalSRGB = mix(finalSRGB, vec3(0.95, 0.90, 0.74), hexLine * hexFade * baseAlpha);

    // Highlight hovered hex cell
    if (uHasHover > 0.5) {
      float hDx = mod(hm.x - uHoverXZ.x + 128.0, 256.0) - 128.0;
      vec2 hoverUnwrapped = vec2(hm.x - hDx, uHoverXZ.y);
      vec4 hoverHex = hexMetrics(hoverUnwrapped, uHexSpacing);
      if (length(hm.xy - hoverHex.xy) < uHexSpacing * 0.25) {
        float hBorder = 1.0 - smoothstep(0.04, 0.04 + fwEdge * 2.0, edgeDist);
        finalSRGB = mix(finalSRGB, vec3(0.75, 0.95, 1.0), (0.14 + hBorder * 0.52) * surfaceMask);
      }
    }

    // Highlight selected hex cell
    if (uHasSelected > 0.5) {
      float sDx = mod(hm.x - uSelectedXZ.x + 128.0, 256.0) - 128.0;
      vec2 selUnwrapped = vec2(hm.x - sDx, uSelectedXZ.y);
      vec4 selHex = hexMetrics(selUnwrapped, uHexSpacing);
      if (length(hm.xy - selHex.xy) < uHexSpacing * 0.25) {
        float pulse = 0.80 + 0.20 * sin(uTime * 3.2);
        float sBorder = 1.0 - smoothstep(0.06, 0.06 + fwEdge * 2.2, edgeDist);
        finalSRGB = mix(finalSRGB, vec3(1.0, 0.82, 0.28), (0.18 + sBorder * 0.72) * pulse * surfaceMask);
      }
    }
  } else {
    // =========================================================================
    // TACTICAL TARGETING RETICLES (when Hex Grid is off, uniform control flow)
    // =========================================================================
    float ringScale = clamp(camDist * 0.014, 0.008, 1.35);

    if (uHasHover > 0.5) {
      float dx = mod(vWorldPos.x - uHoverXZ.x + 128.0, 256.0) - 128.0;
      float dz = vWorldPos.z - uHoverXZ.y;
      float d = length(vec2(dx, dz));
      float r = ringScale * 0.78;
      float w = max(r * 0.14, fwidth(d) * 1.4);
      float ring = 1.0 - smoothstep(w * 0.4, w * 1.4, abs(d - r));
      float fill = (1.0 - smoothstep(0.0, r, d)) * 0.14;
      finalSRGB = mix(finalSRGB, vec3(0.76, 0.95, 1.0), clamp(ring * 0.68 + fill, 0.0, 0.85) * surfaceMask);
    }

    if (uHasSelected > 0.5) {
      float dx = mod(vWorldPos.x - uSelectedXZ.x + 128.0, 256.0) - 128.0;
      float dz = vWorldPos.z - uSelectedXZ.y;
      float d = length(vec2(dx, dz));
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
    uShowHex: { value: 0 },
    uHexSpacing: { value: 0.5 },
    uSunDir: { value: new THREE.Vector3(0.55, 0.65, 0.52).normalize() },
    uHoverXZ: { value: new THREE.Vector2(0, 0) },
    uSelectedXZ: { value: new THREE.Vector2(0, 0) },
    uHasHover: { value: 0 },
    uHasSelected: { value: 0 },
    uCamPos: { value: new THREE.Vector3(0, 20, 20) },
    uFogColor: { value: new THREE.Color(0x0c1726) },
    uBiomeTex: { value: store.getSafeBiomeTexture() },
    uAlbedoTex: { value: store.getSafeAlbedoTexture() },
  };
}

export function updateSharedTerrainUniforms(
  shared: SharedTerrainUniforms,
  timeSec: number,
  heightScale: number,
  settings: TerrainRenderSettings,
  store: TerrainDataStore
): void {
  shared.uTime.value = timeSec;
  shared.uHeightScale.value = heightScale;
  shared.uMapMode.value = mapModeToInt(settings.mapMode);
  shared.uShowHex.value = settings.showHex ? 1 : 0;
  shared.uHexSpacing.value = Math.max(settings.hexSpacingWorld, 0.005);
  shared.uSunDir.value.copy(settings.sunDir).normalize();
  shared.uHoverXZ.value.copy(settings.hoverWorldXZ);
  shared.uSelectedXZ.value.copy(settings.selectedWorldXZ);
  shared.uHasHover.value = settings.hasHover ? 1 : 0;
  shared.uHasSelected.value = settings.hasSelected ? 1 : 0;
  shared.uCamPos.value.copy(settings.cameraPos);
  shared.uFogColor.value.copy(settings.fogColor);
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
      // Shared references updated once per frame
      uTime: shared.uTime,
      uHeightScale: shared.uHeightScale,
      uMapMode: shared.uMapMode,
      uShowHex: shared.uShowHex,
      uHexSpacing: shared.uHexSpacing,
      uSunDir: shared.uSunDir,
      uHoverXZ: shared.uHoverXZ,
      uSelectedXZ: shared.uSelectedXZ,
      uHasHover: shared.uHasHover,
      uHasSelected: shared.uHasSelected,
      uCamPos: shared.uCamPos,
      uFogColor: shared.uFogColor,
      uBiomeTex: shared.uBiomeTex,
      uAlbedoTex: shared.uAlbedoTex,

      // Per-tile independent uniforms
      uTileOrigin: { value: new THREE.Vector2(0, 0) },
      uTileSize: { value: 64 },
      uWrapOffset: { value: 0 },
      uDemTex: { value: baseDem },
      uDemUvRect: { value: new THREE.Vector4(0, 0, 1, 1) },
      uDemTexSize: { value: 2048 },
      uDemWorldPx: { value: 2048 },
      uTileZoom: { value: 2 },
    },
  });
}

export function createTerrainMaterial(store: TerrainDataStore): THREE.ShaderMaterial {
  const shared = createSharedTerrainUniforms(store);
  return createTileTerrainMaterial(shared, store);
}

export function updateTileTerrainUniforms(
  material: THREE.ShaderMaterial,
  originX: number,
  originZ: number,
  tileSize: number,
  wrapOffset: number,
  tileZoom: number,
  dem: TileDemLookup
): void {
  const u = material.uniforms;
  (u.uTileOrigin.value as THREE.Vector2).set(originX, originZ);
  u.uTileSize.value = tileSize;
  u.uWrapOffset.value = wrapOffset;
  u.uDemTex.value = dem.texture;
  (u.uDemUvRect.value as THREE.Vector4).set(
    dem.uvOffsetX,
    dem.uvOffsetY,
    dem.uvScaleX,
    dem.uvScaleY
  );
  const img = dem.texture.image as { width?: number } | undefined;
  const texSize = img && typeof img.width === 'number' && img.width > 1 ? img.width : dem.sourceZoom <= 3 ? 2048 : 256;
  u.uDemTexSize.value = texSize;
  u.uDemWorldPx.value = dem.sourceZoom <= 3 ? 2048 : 256 * (1 << dem.sourceZoom);
  u.uTileZoom.value = tileZoom;
}
