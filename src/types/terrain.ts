export type MapMode = 'natural' | 'biome' | 'passability' | 'elevation';

export type HexGridScale = 'auto' | 'strategic' | 'operational' | 'tactical';

export type BiomeId =
  | 'deep_ocean'
  | 'shallow_sea'
  | 'river_lake'
  | 'plains'
  | 'temperate_forest'
  | 'rainforest'
  | 'taiga'
  | 'steppe'
  | 'desert'
  | 'gobi_plateau'
  | 'hills'
  | 'mountain'
  | 'alpine_peak'
  | 'tundra'
  | 'polar_ice';

export type PassabilityLevel = 'fast' | 'normal' | 'slow' | 'chokepoint' | 'impassable';

export type RoadTier = 'none' | 'main_road' | 'small_trail' | 'pass_road';

export interface TerrainInfo {
  lat: number;
  lon: number;
  worldX: number;
  worldZ: number;
  elevationMeters: number;
  slopeDegrees: number;
  aridity: number;
  vegetation: number;
  climate: number;
  freshwater: number;
  biomeId: BiomeId;
  biomeNameZh: string;
  biomeNameEn: string;
  biomeColor: string;
  roadTier: RoadTier;
  roadNameZh: string;
  roadSpeedBonus: number;
  infantryPass: PassabilityLevel;
  armorPass: PassabilityLevel;
  navalPassable: boolean;
  moveCost: number;
  defenseBonus: number;
  chokepointGrade: 'S' | 'A' | 'B' | 'C' | '-';
  chokepointHint: string;
  yields: {
    food: number;
    production: number;
    strategic: number;
  };
  nearestRegion: string | null;
  demZoom: number;
}

export type LandmarkCategory = 'mountain' | 'plain' | 'desert' | 'plateau' | 'forest' | 'pass' | 'strait';

export interface EarthLandmark {
  id: string;
  nameZh: string;
  nameEn: string;
  category: LandmarkCategory;
  lat: number;
  lon: number;
  /** Minimum camera altitude (smaller = closer) or max altitude where visible */
  minAlt: number;
  maxAlt: number;
  /** Recommended inspection altitude when clicked */
  focusAlt: number;
  focusPitchDeg?: number;
  focusYawDeg?: number;
  subtitle?: string;
}

export interface TheaterPreset {
  id: string;
  nameZh: string;
  subtitle: string;
  lat: number;
  lon: number;
  altitude: number;
  pitchDeg: number;
  yawDeg: number;
}

export interface ReconPin {
  id: string;
  name: string;
  lat: number;
  lon: number;
  elevationMeters: number;
  slopeDegrees: number;
  grade: 'S' | 'A' | 'B' | 'C' | '-';
}

export interface EngineTelemetry {
  fps: number;
  visibleTiles: number;
  maxTileZoom: number;
  activeLoads: number;
  cachedTiles: number;
  cameraAlt: number;
  cameraPitchDeg: number;
  cameraYawDeg: number;
  centerLat: number;
  centerLon: number;
  scaleMetersPerPx: number;
  hexSpacingKm: number;
  viewportBounds: {
    uMin: number;
    uMax: number;
    vMin: number;
    vMax: number;
  };
}
