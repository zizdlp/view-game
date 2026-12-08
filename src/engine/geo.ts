export const WORLD_SIZE = 256;
export const HALF_WORLD = WORLD_SIZE * 0.5;
export const EARTH_CIRCUMFERENCE_M = 40075016.686;
export const MAX_MERCATOR_LAT = 85.05112878;

// Playable Mercator v bounds (roughly +79°N to -72°S)
export const PLAYABLE_V_MIN = 0.085;
export const PLAYABLE_V_MAX = 0.865;

// Locked 3D Spherical Globe constants (1 world unit = 100 km)
export const GLOBE_RADIUS = 63.71;
export const EARTH_RADIUS_M = 6371008.8;
export const METERS_PER_WORLD_UNIT = 100000;

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface ENUFrame {
  east: Vec3;
  north: Vec3;
  up: Vec3;
}

export function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function wrapUnit(u: number): number {
  return ((u % 1) + 1) % 1;
}

export function wrapWorldX(x: number): number {
  const shifted = x + HALF_WORLD;
  return (((shifted % WORLD_SIZE) + WORLD_SIZE) % WORLD_SIZE) - HALF_WORLD;
}

export function lonLatToMercatorUV(lonDeg: number, latDeg: number): { u: number; v: number } {
  const lat = clamp(latDeg, -MAX_MERCATOR_LAT, MAX_MERCATOR_LAT);
  const u = wrapUnit((lonDeg + 180) / 360);
  const latRad = (lat * Math.PI) / 180;
  const v = (1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) * 0.5;
  return { u, v: clamp(v, 0, 1) };
}

export function mercatorUVToLonLat(u: number, v: number): { lon: number; lat: number } {
  const uw = wrapUnit(u);
  const vc = clamp(v, 0.0001, 0.9999);
  const lon = uw * 360 - 180;
  const latRad = Math.atan(Math.sinh(Math.PI * (1 - 2 * vc)));
  const lat = (latRad * 180) / Math.PI;
  return { lon, lat };
}

export function lonLatToWorldXZ(lonDeg: number, latDeg: number): { x: number; z: number } {
  const { u, v } = lonLatToMercatorUV(lonDeg, latDeg);
  return {
    x: u * WORLD_SIZE - HALF_WORLD,
    z: v * WORLD_SIZE - HALF_WORLD,
  };
}

export function worldXZToMercatorUV(x: number, z: number): { u: number; v: number } {
  const u = wrapUnit((x + HALF_WORLD) / WORLD_SIZE);
  const v = clamp((z + HALF_WORLD) / WORLD_SIZE, 0.0001, 0.9999);
  return { u, v };
}

export function worldXZToLonLat(x: number, z: number): { lon: number; lat: number } {
  const { u, v } = worldXZToMercatorUV(x, z);
  return mercatorUVToLonLat(u, v);
}

/**
 * Logarithmic adaptive vertical exaggeration so Earth's mountains look:
 * - Heroic & unmistakable from planetary orbit (alt ~120 -> ~40x true scale)
 * - Naturally proportioned & dramatic inside mountain passes/gorges (alt ~0.1 -> ~2.2x true scale)
 *
 * Returns `heightScale` in world units per meter of elevation:
 *   worldY = max(elevationMeters, 0) * heightScale
 */
export function computeAdaptiveHeightScale(cameraAltitude: number, userReliefMultiplier: number): number {
  const minAlt = 0.08;
  const maxAlt = 140.0;
  const logMin = Math.log2(minAlt);
  const logMax = Math.log2(maxAlt);
  const t = clamp((Math.log2(Math.max(cameraAltitude, minAlt)) - logMin) / (logMax - logMin), 0, 1);

  // Smoothly interpolate vertical exaggeration from 2.2x at canyon zoom to 42x at global zoom
  const exaggeration = lerp(2.2, 42.0, Math.pow(t, 1.2));
  // Reference meters per world unit at mid-latitude (~35°): ~128,000 m/unit
  const refMetersPerWorldUnit = EARTH_CIRCUMFERENCE_M * 0.82 / WORLD_SIZE;
  return (exaggeration * userReliefMultiplier) / refMetersPerWorldUnit;
}

/**
 * Convert raw elevation in meters to 3D world Y coordinate.
 * Land rises continuously above Y=0; ocean surface stays flat at Y=0 (depth shaded in fragment shader).
 */
export function elevationToWorldY(elevationMeters: number, heightScale: number): number {
  if (elevationMeters <= 0) return 0;
  return elevationMeters * heightScale;
}

/**
 * Meters per world unit at a given latitude (Web Mercator scale distortion factor cos(lat)).
 */
export function metersPerWorldUnitAtLat(latDeg: number): number {
  const cosLat = Math.max(0.15, Math.cos((latDeg * Math.PI) / 180));
  return (EARTH_CIRCUMFERENCE_M * cosLat) / WORLD_SIZE;
}

/**
 * Haversine great-circle distance in km between two lat/lon points.
 */
export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function formatLonLat(lat: number, lon: number): string {
  const ns = lat >= 0 ? 'N' : 'S';
  const ew = lon >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(2)}°${ns}, ${Math.abs(lon).toFixed(2)}°${ew}`;
}

// ============================================================================
// 3D SPHERICAL GLOBE MATH (Right-Handed Y-Up, 1 world unit = 100 km)
// +Y = North Pole (lat +90°)
// +Z = Prime Meridian Equator (lat 0°, lon 0°)
// +X = 90°E Equator (lat 0°, lon +90°)
// ============================================================================

export function sphereNormal(latDeg: number, lonDeg: number): Vec3 {
  const latRad = (latDeg * Math.PI) / 180;
  const lonRad = (lonDeg * Math.PI) / 180;
  const cosLat = Math.cos(latRad);
  return {
    x: cosLat * Math.sin(lonRad),
    y: Math.sin(latRad),
    z: cosLat * Math.cos(lonRad),
  };
}

export function lonLatToSpherePos(
  lonDeg: number,
  latDeg: number,
  radius: number = GLOBE_RADIUS,
): Vec3 {
  const n = sphereNormal(latDeg, lonDeg);
  return {
    x: n.x * radius,
    y: n.y * radius,
    z: n.z * radius,
  };
}

export function mercatorUVToSpherePos(
  u: number,
  v: number,
  radius: number = GLOBE_RADIUS,
): Vec3 {
  const { lon, lat } = mercatorUVToLonLat(u, v);
  return lonLatToSpherePos(lon, lat, radius);
}

export function spherePosToLonLat(
  x: number,
  y: number,
  z: number,
): { lon: number; lat: number; radius: number } {
  const radius = Math.hypot(x, y, z);
  if (radius <= 1e-12) {
    return { lon: 0, lat: 0, radius: 0 };
  }
  const lat = (Math.asin(clamp(y / radius, -1, 1)) * 180) / Math.PI;
  const lon = (Math.atan2(x, z) * 180) / Math.PI;
  return { lon, lat, radius };
}

/**
 * Right-handed orthonormal local East-North-Up (ENU) tangent basis at (latDeg, lonDeg),
 * satisfying east x north = up.
 */
export function getENUFrame(latDeg: number, lonDeg: number): ENUFrame {
  const latRad = (latDeg * Math.PI) / 180;
  const lonRad = (lonDeg * Math.PI) / 180;
  const sinLat = Math.sin(latRad);
  const cosLat = Math.cos(latRad);
  const sinLon = Math.sin(lonRad);
  const cosLon = Math.cos(lonRad);
  return {
    east: { x: cosLon, y: 0, z: -sinLon },
    north: { x: -sinLat * sinLon, y: cosLat, z: -sinLat * cosLon },
    up: { x: cosLat * sinLon, y: sinLat, z: cosLat * cosLon },
  };
}

/**
 * Adaptive radial vertical exaggeration on the GLOBE_RADIUS = 63.71 sphere (1 unit = 100 km).
 * Returns world units per meter of elevation:
 *   radialDisplacement = max(elevationMeters, 0) * computeSphereHeightScale(alt, relief)
 */
export function computeSphereHeightScale(
  cameraAltitude: number,
  userReliefMultiplier: number,
): number {
  const minAlt = 0.08;
  const maxAlt = 190.0;
  const logMin = Math.log2(minAlt);
  const logMax = Math.log2(maxAlt);
  const t = clamp(
    (Math.log2(Math.max(cameraAltitude, minAlt)) - logMin) / (logMax - logMin),
    0,
    1,
  );
  const exaggeration = lerp(1.5, 22.0, Math.pow(t, 2.35));
  return (exaggeration * userReliefMultiplier) / METERS_PER_WORLD_UNIT;
}
