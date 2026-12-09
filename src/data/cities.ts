import type {
  CityRegion,
  CityTier,
  CityType,
  CultureStyle,
  HistoricalCity,
} from '../types/city';
import { CITIES_EAST_ASIA } from './citiesEastAsia';
import { CITIES_EUROPE } from './citiesEurope';
import { CITIES_WORLD } from './citiesWorld';

export { CITIES_EAST_ASIA, CITIES_EUROPE, CITIES_WORLD };

export const ALL_CITIES: HistoricalCity[] = [
  ...CITIES_EAST_ASIA,
  ...CITIES_EUROPE,
  ...CITIES_WORLD,
];

export const CITY_BY_ID: Map<string, HistoricalCity> = new Map(
  ALL_CITIES.map((city) => [city.id, city]),
);

function countByType(cities: HistoricalCity[]): Record<CityType, number> {
  const counts: Record<CityType, number> = {
    capital: 0,
    military: 0,
    commercial: 0,
    industrial: 0,
    port: 0,
  };
  for (const city of cities) {
    counts[city.type] += 1;
  }
  return counts;
}

function countByCulture(cities: HistoricalCity[]): Record<CultureStyle, number> {
  const counts: Record<CultureStyle, number> = {
    east_asian: 0,
    european_west: 0,
    european_med: 0,
    islamic_mena: 0,
    global_other: 0,
  };
  for (const city of cities) {
    counts[city.culture] += 1;
  }
  return counts;
}

function countByTier(cities: HistoricalCity[]): Record<CityTier, number> {
  const counts: Record<CityTier, number> = {
    1: 0,
    2: 0,
    3: 0,
  };
  for (const city of cities) {
    counts[city.tier] += 1;
  }
  return counts;
}

export interface CityCountSummary {
  eastAsia: number;
  europe: number;
  world: number;
  total: number;
  byType: Record<CityType, number>;
  byCulture: Record<CultureStyle, number>;
  byTier: Record<CityTier, number>;
}

export const CITY_COUNTS: CityCountSummary = {
  eastAsia: CITIES_EAST_ASIA.length,
  europe: CITIES_EUROPE.length,
  world: CITIES_WORLD.length,
  total: ALL_CITIES.length,
  byType: countByType(ALL_CITIES),
  byCulture: countByCulture(ALL_CITIES),
  byTier: countByTier(ALL_CITIES),
};

export function getCitiesByRegion(region: CityRegion | 'all'): HistoricalCity[] {
  if (region === 'all') return ALL_CITIES;
  if (region === 'east_asia') return CITIES_EAST_ASIA;
  if (region === 'europe') return CITIES_EUROPE;
  return CITIES_WORLD;
}
