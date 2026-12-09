export type RouteProfile = 'main_army' | 'flank_shortcut' | 'maritime' | 'wide_bypass';

export interface RouteEndpoint {
  lat: number;
  lon: number;
  label: string;         // City name if city selected, else region/coord label
  cityId?: string;
}

export interface RoutePoint {
  lat: number;
  lon: number;
  elev: number;
  isSea: boolean;
}

export interface ComputedRoute {
  id: string;            // e.g. 'route-1', 'route-2', 'route-3'
  profile: RouteProfile;
  nameZh: string;        // e.g. '主力坦途', '山地捷径', '海陆航线', '侧翼迂回'
  badgeZh: string;       // e.g. '重兵/辎重推荐', '轻兵奇袭', '水师/商船', '避险绕行'
  colorHex: string;      // e.g. '#f2c15a' (gold), '#e8834a' (amber), '#38bdf8' (azure), '#4ade80' (emerald)
  points: Array<{ lat: number; lon: number; elev: number; isSea: boolean }>;
  distanceKm: number;
  marchDays: number;     // Realistic 1400 AD travel days (e.g. ~28 km/day on plains, slower in mountains/desert, ~110 km/day by sail)
  maxElevMeters: number;
  maxSlopeDeg: number;
  seaRatio: number;      // 0..1 fraction of route over water
  passesZh: string[];    // Notable passes/straits from EARTH_LANDMARKS traversed nearby
  summaryZh: string;     // Short tactical assessment
}
