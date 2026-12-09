export type CityType = 'capital' | 'military' | 'commercial' | 'industrial' | 'port';

export type CultureStyle =
  | 'east_asian'
  | 'european_west'
  | 'european_med'
  | 'islamic_mena'
  | 'global_other';

export type CityRegion = 'east_asia' | 'europe' | 'world';

export type CityTier = 1 | 2 | 3;

export interface HistoricalCity {
  id: string;
  nameZh: string;
  modernNameZh?: string;
  nameEn: string;
  region: CityRegion;
  culture: CultureStyle;
  type: CityType;
  tier: CityTier;
  lat: number;
  lon: number;
  faction1400Zh: string;
  population1400k: number;
  specialtyZh: string;
  summaryZh: string;
  seaHeadingDeg?: number;
}

export interface CityTypeMeta {
  id: CityType;
  labelZh: string;
  shortZh: string;
  labelEn: string;
  color: string;
  accentBg: string;
  iconGlyph: string;
  descriptionZh: string;
}

export const CITY_TYPE_META: Record<CityType, CityTypeMeta> = {
  capital: {
    id: 'capital',
    labelZh: '帝都王城',
    shortZh: '帝都',
    labelEn: 'Imperial Capital',
    color: '#f2c75c',
    accentBg: 'rgba(242, 199, 92, 0.18)',
    iconGlyph: '★',
    descriptionZh: '王朝政权中枢与宫阙皇城，统摄四方军政礼制',
  },
  military: {
    id: 'military',
    labelZh: '军事重镇',
    shortZh: '军镇',
    labelEn: 'Fortress City',
    color: '#e06c5c',
    accentBg: 'rgba(224, 108, 92, 0.18)',
    iconGlyph: '⚔',
    descriptionZh: '控扼山川要道与边疆防线的坚城军府',
  },
  commercial: {
    id: 'commercial',
    labelZh: '商贸都会',
    shortZh: '商都',
    labelEn: 'Trade Metropolis',
    color: '#5cc894',
    accentBg: 'rgba(92, 200, 148, 0.18)',
    iconGlyph: '◈',
    descriptionZh: '丝路、运河与金融行会云集的商旅财赋重城',
  },
  industrial: {
    id: 'industrial',
    labelZh: '工坊重城',
    shortZh: '工坊',
    labelEn: 'Craft & Industry',
    color: '#e6984c',
    accentBg: 'rgba(230, 152, 76, 0.18)',
    iconGlyph: '⚒',
    descriptionZh: '官窑瓷冶、甲胄锻造、丝棉织造与矿冶手工业枢纽',
  },
  port: {
    id: 'port',
    labelZh: '海港通商',
    shortZh: '海港',
    labelEn: 'Maritime Port',
    color: '#52b6e8',
    accentBg: 'rgba(82, 182, 232, 0.18)',
    iconGlyph: '⚓',
    descriptionZh: '控扼海道、停泊商舶与水师舰队的远洋大港',
  },
};

export interface CultureStyleMeta {
  id: CultureStyle;
  labelZh: string;
  labelEn: string;
  color: string;
}

export const CULTURE_STYLE_META: Record<CultureStyle, CultureStyleMeta> = {
  east_asian: {
    id: 'east_asian',
    labelZh: '东亚飞檐建筑群',
    labelEn: 'East Asian',
    color: '#d96b43',
  },
  european_west: {
    id: 'european_west',
    labelZh: '西欧哥特石堡群',
    labelEn: 'Western European',
    color: '#7da1c4',
  },
  european_med: {
    id: 'european_med',
    labelZh: '地中海红瓦穹顶群',
    labelEn: 'Mediterranean',
    color: '#d88955',
  },
  islamic_mena: {
    id: 'islamic_mena',
    labelZh: '伊斯兰穹顶宣礼群',
    labelEn: 'Islamic & MENA',
    color: '#46a89a',
  },
  global_other: {
    id: 'global_other',
    labelZh: '世界古文明城邦',
    labelEn: 'World Civilizations',
    color: '#c79c52',
  },
};

export const CITY_REGION_LABELS: Record<CityRegion, string> = {
  east_asia: '东亚',
  europe: '欧洲',
  world: '亚非美诸国',
};
