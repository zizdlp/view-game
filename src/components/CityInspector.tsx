import { memo, useMemo } from 'react';
import {
  Anchor,
  Building2,
  Coins,
  Crown,
  Flame,
  Search,
  Shield,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import { formatLonLat } from '../engine/geo';
import { CITY_TYPE_META, CULTURE_STYLE_META } from '../types/city';
import type { CityTier, CityType, HistoricalCity } from '../types/city';

interface CityInspectorProps {
  city: HistoricalCity | null;
  onClose: () => void;
  onInspectCloseUp: (cityId: string) => void;
  onSetRoutePoint: (slot: 'start' | 'end', cityId: string) => void;
}

function getCityTypeIcon(type: CityType) {
  switch (type) {
    case 'capital':
      return Crown;
    case 'military':
      return Shield;
    case 'commercial':
      return Coins;
    case 'industrial':
      return Flame;
    case 'port':
      return Anchor;
  }
}

function formatPopulation1400(popK: number): string {
  if (popK < 10) {
    return `约 ${Math.round(popK * 1000).toLocaleString('en-US')} 人`;
  }
  const wan = popK / 10;
  if (wan >= 10) {
    return `约 ${Math.round(wan).toLocaleString('en-US')} 万人`;
  }
  return `约 ${wan.toFixed(1).replace(/\.0$/, '')} 万人`;
}

function formatTierStars(tier: CityTier): string {
  if (tier === 1) return '★★★ 一级名都';
  if (tier === 2) return '★★ 区域重镇';
  return '★ 地方名城';
}

interface CityProfileScores {
  defense: number;
  commerce: number;
  craft: number;
  maritime: number;
}

function computeCityProfile(city: HistoricalCity): CityProfileScores {
  const tierBonus = city.tier === 1 ? 10 : city.tier === 2 ? 3 : -5;
  const popBonus = Math.min(8, Math.round(Math.log10(Math.max(10, city.population1400k)) * 3.5));
  const coastalBonus = city.seaHeadingDeg !== undefined ? 18 : 0;

  let base: CityProfileScores;
  switch (city.type) {
    case 'capital':
      base = { defense: 80, commerce: 78, craft: 70, maritime: 32 + coastalBonus };
      break;
    case 'military':
      base = { defense: 88, commerce: 42, craft: 48, maritime: 24 + coastalBonus };
      break;
    case 'commercial':
      base = { defense: 56, commerce: 86, craft: 66, maritime: 42 + coastalBonus };
      break;
    case 'industrial':
      base = { defense: 54, commerce: 70, craft: 88, maritime: 30 + coastalBonus };
      break;
    case 'port':
      base = { defense: 62, commerce: 80, craft: 58, maritime: 88 };
      break;
  }

  const clampScore = (v: number) => Math.max(18, Math.min(99, Math.round(v)));

  return {
    defense: clampScore(base.defense + tierBonus),
    commerce: clampScore(base.commerce + tierBonus + Math.round(popBonus * 0.5)),
    craft: clampScore(base.craft + Math.round(tierBonus * 0.7)),
    maritime: clampScore(base.maritime + Math.round(tierBonus * 0.5)),
  };
}

export const CityInspector = memo(function CityInspector({
  city,
  onClose,
  onInspectCloseUp,
  onSetRoutePoint,
}: CityInspectorProps) {
  const profile = useMemo(
    () => (city ? computeCityProfile(city) : null),
    [city]
  );

  if (!city || !profile) return null;

  const typeMeta = CITY_TYPE_META[city.type];
  const cultureMeta = CULTURE_STYLE_META[city.culture];
  const TypeIcon = getCityTypeIcon(city.type);
  const showModern =
    Boolean(city.modernNameZh) && city.modernNameZh !== city.nameZh;

  return (
    <aside
      className="inspector-panel hud-glass-strong hud-interactive"
      aria-label="1400年城池档案面板"
    >
      {/* Header */}
      <div className="inspector-header">
        <div className="inspector-title-row">
          <span
            className="city-archetype-emblem"
            style={{
              backgroundColor: typeMeta.accentBg,
              borderColor: typeMeta.color,
              color: typeMeta.color,
            }}
            aria-hidden="true"
          >
            <TypeIcon size={19} strokeWidth={2.1} />
          </span>
          <div className="inspector-title-text">
            <h2 className="inspector-biome-zh">
              {city.nameZh}
              {showModern && (
                <span className="city-modern-tag">(今{city.modernNameZh})</span>
              )}
            </h2>
            <span className="inspector-biome-en">{city.nameEn}</span>
          </div>
        </div>
        <button
          type="button"
          className="inspector-close-btn"
          onClick={onClose}
          title="关闭城池档案 (Esc)"
          aria-label="关闭城池档案"
        >
          <X size={15} />
        </button>
      </div>

      {/* Faction, Tier Stars & Coordinates */}
      <div className="inspector-meta-bar">
        <span className="meta-chip region">1400年 · {city.faction1400Zh}</span>
        <span className="meta-chip" style={{ color: 'var(--brass-bright)' }}>
          {formatTierStars(city.tier)}
        </span>
        <span className="meta-chip mono">
          {formatLonLat(city.lat, city.lon)}
        </span>
      </div>

      {/* Scrollable Body */}
      <div className="inspector-body">
        {/* Functional Archetype & Cultural Architecture Badges */}
        <div className="city-badges-row">
          <div className="city-tag-card">
            <TypeIcon
              size={14}
              style={{ color: typeMeta.color, flexShrink: 0 }}
            />
            <div className="city-tag-text">
              <span className="city-tag-k">城池职能</span>
              <span className="city-tag-v" style={{ color: typeMeta.color }}>
                {typeMeta.labelZh}
              </span>
            </div>
          </div>

          <div className="city-tag-card">
            <Building2
              size={14}
              style={{ color: cultureMeta.color, flexShrink: 0 }}
            />
            <div className="city-tag-text">
              <span className="city-tag-k">建筑风貌</span>
              <span className="city-tag-v">{cultureMeta.labelZh}</span>
            </div>
          </div>
        </div>

        {/* Population & Core Specialty */}
        <div className="metric-pair">
          <div className="metric-card">
            <span className="metric-label">
              <Users size={12} style={{ color: 'var(--brass)' }} />
              1400年估算人口
            </span>
            <span className="metric-value" style={{ fontSize: 15 }}>
              {formatPopulation1400(city.population1400k)}
            </span>
          </div>

          <div className="metric-card">
            <span className="metric-label">
              <Sparkles size={12} style={{ color: 'var(--brass)' }} />
              核心特产与职能
            </span>
            <span
              style={{
                fontSize: 12.5,
                fontWeight: 600,
                color: 'var(--text-primary)',
                lineHeight: 1.35,
              }}
            >
              {city.specialtyZh}
            </span>
          </div>
        </div>

        {/* Historical & Strategic Brief */}
        <section className="inspector-section">
          <div className="section-heading">
            <span>1400年历史与战略纪要</span>
          </div>
          <div className="city-summary-card">{city.summaryZh}</div>
        </section>

        {/* 4-Axis City Profile Bars */}
        <section className="inspector-section">
          <div className="section-heading">
            <span>城池格局评估</span>
            <span
              style={{
                fontSize: 10,
                color: 'var(--text-muted)',
                fontWeight: 400,
              }}
            >
              {typeMeta.shortZh} · T{city.tier}
            </span>
          </div>

          <div className="city-profile-bars">
            <div className="city-bar-row">
              <span className="yield-label">
                <Shield size={11} style={{ color: '#e86b6b' }} />
                城防
              </span>
              <div className="yield-track">
                <div
                  className="city-bar-fill defense"
                  style={{ width: `${profile.defense}%` }}
                />
              </div>
              <span className="yield-val">{profile.defense}</span>
            </div>

            <div className="city-bar-row">
              <span className="yield-label">
                <Coins size={11} style={{ color: '#f5cb69' }} />
                商贸
              </span>
              <div className="yield-track">
                <div
                  className="city-bar-fill commerce"
                  style={{ width: `${profile.commerce}%` }}
                />
              </div>
              <span className="yield-val">{profile.commerce}</span>
            </div>

            <div className="city-bar-row">
              <span className="yield-label">
                <Flame size={11} style={{ color: '#f29452' }} />
                工艺
              </span>
              <div className="yield-track">
                <div
                  className="city-bar-fill craft"
                  style={{ width: `${profile.craft}%` }}
                />
              </div>
              <span className="yield-val">{profile.craft}</span>
            </div>

            <div className="city-bar-row">
              <span className="yield-label">
                <Anchor size={11} style={{ color: '#5ed0f2' }} />
                海运
              </span>
              <div className="yield-track">
                <div
                  className="city-bar-fill maritime"
                  style={{ width: `${profile.maritime}%` }}
                />
              </div>
              <span className="yield-val">{profile.maritime}</span>
            </div>
          </div>
        </section>

        {/* Quick Route Endpoints A / B */}
        <div className="city-route-actions">
          <button
            type="button"
            className="city-route-btn start"
            onClick={() => onSetRoutePoint('start', city.id)}
            title={`将 ${city.nameZh} 设为多路线规划起点 A`}
          >
            <span className="route-dot-a">A</span>
            <span>设为起点 A</span>
          </button>
          <button
            type="button"
            className="city-route-btn end"
            onClick={() => onSetRoutePoint('end', city.id)}
            title={`将 ${city.nameZh} 设为多路线规划终点 B`}
          >
            <span className="route-dot-b">B</span>
            <span>设为终点 B</span>
          </button>
        </div>

        {/* Action Button: Close-up 3D City Inspection */}
        <button
          type="button"
          className="pin-action-btn"
          onClick={() => onInspectCloseUp(city.id)}
        >
          <Search size={14} />
          <span>拉近细览 3D 城貌</span>
        </button>
      </div>
    </aside>
  );
});
