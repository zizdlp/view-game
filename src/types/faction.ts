export type FactionRegion = 'east_asia' | 'europe' | 'world';

export interface Faction1400 {
  id: string;
  numericId: number;       // 1..60 (0 reserved for unaligned)
  nameZh: string;          // e.g. "大明帝国", "帖木儿帝国", "神圣罗马帝国", "法兰西王国"
  shortNameZh: string;     // e.g. "大明", "帖木儿", "神罗", "法兰西"
  nameEn: string;
  region: FactionRegion;
  colorHex: string;        // Rich heraldic imperial color (e.g. '#c83e37')
  capitalZh: string;
  labelLat: number;        // Visual center for cartographic realm title
  labelLon: number;
  focusAlt: number;        // Recommended camera altitude when clicking realm
  eraNoteZh: string;       // Concise 1400 AD historical summary
  /** One or more geographic polygons as arrays of [lon, lat] rings (handles exclaves/islands cleanly!) */
  polygons: Array<Array<[number, number]>>;
}

export const FACTION_REGION_LABELS: Record<FactionRegion, string> = {
  east_asia: '东亚',
  europe: '欧洲',
  world: '亚非美诸国',
};
