import { memo, useMemo, useState } from 'react';
import {
  Anchor,
  Castle,
  Coins,
  Crown,
  Flag,
  Flame,
  ScrollText,
  Search,
  Shield,
  X,
} from 'lucide-react';
import { ALL_CITIES } from '../data/cities';
import { FACTIONS_1400 } from '../data/factions1400';
import { CITY_TYPE_META } from '../types/city';
import type { CityRegion, CityType, HistoricalCity } from '../types/city';

interface CityAtlasDrawerProps {
  open: boolean;
  selectedCityId: string | null;
  cityTypeFilter: CityType | 'all';
  showFactions: boolean;
  highlightedFactionId: string | null;
  onCityTypeFilterChange: (filter: CityType | 'all') => void;
  onSelectCity: (city: HistoricalCity) => void;
  onHighlightFaction: (factionId: string | null) => void;
  onFlyToFaction: (factionId: string) => void;
  onToggleFactions: () => void;
  onClose: () => void;
}

type AtlasTab = 'cities' | 'factions';

const REGION_TABS: { value: CityRegion | 'all'; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'east_asia', label: '东方东亚' },
  { value: 'europe', label: '欧洲' },
  { value: 'world', label: '丝路世界' },
];

const TYPE_FILTERS: { value: CityType | 'all'; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'capital', label: '帝都' },
  { value: 'military', label: '军事' },
  { value: 'commercial', label: '商业' },
  { value: 'industrial', label: '工业' },
  { value: 'port', label: '海港' },
];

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

function formatPopShort(popK: number): string {
  if (popK < 10) return `${Math.round(popK * 1000)}人`;
  const wan = popK / 10;
  return wan >= 10
    ? `${Math.round(wan)}万`
    : `${wan.toFixed(1).replace(/\.0$/, '')}万`;
}

export const CityAtlasDrawer = memo(function CityAtlasDrawer({
  open,
  selectedCityId,
  cityTypeFilter,
  showFactions,
  highlightedFactionId,
  onCityTypeFilterChange,
  onSelectCity,
  onHighlightFaction,
  onFlyToFaction,
  onToggleFactions,
  onClose,
}: CityAtlasDrawerProps) {
  const [activeTab, setActiveTab] = useState<AtlasTab>('cities');
  const [regionFilter, setRegionFilter] = useState<CityRegion | 'all'>('all');
  const [query, setQuery] = useState('');

  const counts = useMemo(() => {
    let eastAsia = 0;
    let europe = 0;
    let world = 0;
    for (let i = 0; i < ALL_CITIES.length; i++) {
      const r = ALL_CITIES[i].region;
      if (r === 'east_asia') eastAsia++;
      else if (r === 'europe') europe++;
      else world++;
    }
    return { eastAsia, europe, world, total: ALL_CITIES.length };
  }, []);

  const filteredCities = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = ALL_CITIES.filter((c) => {
      if (regionFilter !== 'all' && c.region !== regionFilter) return false;
      if (cityTypeFilter !== 'all' && c.type !== cityTypeFilter) return false;
      if (!q) return true;
      return (
        c.nameZh.toLowerCase().includes(q) ||
        (c.modernNameZh?.toLowerCase().includes(q) ?? false) ||
        c.nameEn.toLowerCase().includes(q) ||
        c.faction1400Zh.toLowerCase().includes(q) ||
        c.specialtyZh.toLowerCase().includes(q) ||
        CITY_TYPE_META[c.type].labelZh.includes(q)
      );
    });

    list.sort((a, b) => {
      if (a.tier !== b.tier) return a.tier - b.tier;
      if (a.population1400k !== b.population1400k) {
        return b.population1400k - a.population1400k;
      }
      return a.nameZh.localeCompare(b.nameZh, 'zh-CN');
    });
    return list;
  }, [regionFilter, cityTypeFilter, query]);

  const filteredFactions = useMemo(() => {
    const q = query.trim().toLowerCase();
    return FACTIONS_1400.filter((f) => {
      if (regionFilter !== 'all' && f.region !== regionFilter) return false;
      if (!q) return true;
      return (
        f.nameZh.toLowerCase().includes(q) ||
        f.shortNameZh.toLowerCase().includes(q) ||
        f.nameEn.toLowerCase().includes(q) ||
        f.capitalZh.toLowerCase().includes(q) ||
        f.eraNoteZh.toLowerCase().includes(q)
      );
    });
  }, [regionFilter, query]);

  if (!open) return null;

  return (
    <aside
      className="city-atlas-drawer hud-glass-strong hud-interactive"
      aria-label="1400年全球名城志与势力图谱"
      onMouseLeave={() => {
        if (activeTab === 'factions') {
          onHighlightFaction(null);
        }
      }}
    >
      {/* Header */}
      <div className="atlas-header">
        <div className="atlas-title-wrap">
          <div className="atlas-title">
            <ScrollText size={14} />
            <span>名城志 · 1400</span>
          </div>
          <span className="atlas-stats-sub mono">
            {counts.total} 城 · 东亚 {counts.eastAsia} · 欧洲 {counts.europe} ·
            世界 {counts.world}
          </span>
        </div>
        <button
          type="button"
          className="inspector-close-btn"
          onClick={() => {
            onHighlightFaction(null);
            onClose();
          }}
          title="收起名城志"
          aria-label="收起名城志"
        >
          <X size={14} />
        </button>
      </div>

      {/* Primary Mode Switch: 1400 名城 | 1400 势力 */}
      <div className="atlas-mode-switch" role="tablist" aria-label="名城与势力切换">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'cities'}
          className={`atlas-mode-btn${activeTab === 'cities' ? ' active' : ''}`}
          onClick={() => {
            setActiveTab('cities');
            onHighlightFaction(null);
          }}
        >
          <Castle size={12} />
          <span>1400 名城 ({counts.total})</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'factions'}
          className={`atlas-mode-btn${activeTab === 'factions' ? ' active' : ''}`}
          onClick={() => setActiveTab('factions')}
        >
          <Flag size={12} />
          <span>1400 势力 ({FACTIONS_1400.length})</span>
        </button>
      </div>

      {/* Search + Region Tabs + Type Filter Pills */}
      <div className="atlas-controls">
        <div className="atlas-search-wrap">
          <Search size={13} className="atlas-search-icon" />
          <input
            type="text"
            className="atlas-search-input"
            placeholder={
              activeTab === 'cities'
                ? '搜城名、今名、势力或特产（如 长安、景德镇、威尼斯）'
                : '搜 1400 年势力或都城（如 大明、帖木儿、神罗、法兰西）'
            }
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label={activeTab === 'cities' ? '搜索1400年名城' : '搜索1400年势力'}
          />
          {query && (
            <button
              type="button"
              className="atlas-search-clear"
              onClick={() => setQuery('')}
              aria-label="清空搜索"
            >
              <X size={12} />
            </button>
          )}
        </div>

        <div className="atlas-region-tabs" role="tablist" aria-label="区域筛选">
          {REGION_TABS.map((tab) => (
            <button
              key={tab.value}
              type="button"
              role="tab"
              aria-selected={regionFilter === tab.value}
              className={`atlas-tab-btn${regionFilter === tab.value ? ' active' : ''}`}
              onClick={() => setRegionFilter(tab.value)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {activeTab === 'cities' && (
          <div
            className="atlas-type-pills"
            role="group"
            aria-label="城池类型筛选（同步3D地图）"
          >
            {TYPE_FILTERS.map((f) => {
              const active = cityTypeFilter === f.value;
              const meta = f.value === 'all' ? null : CITY_TYPE_META[f.value];
              return (
                <button
                  key={f.value}
                  type="button"
                  className={`atlas-type-pill${active ? ' active' : ''}`}
                  aria-pressed={active}
                  onClick={() => onCityTypeFilterChange(f.value)}
                >
                  {meta && (
                    <span
                      className="city-label-dot"
                      style={{
                        backgroundColor: meta.color,
                        color: meta.color,
                        width: 6,
                        height: 6,
                      }}
                    />
                  )}
                  <span>{f.label}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Scrollable Directory List */}
      <div className="atlas-list">
        {activeTab === 'cities' ? (
          filteredCities.length === 0 ? (
            <div className="atlas-empty">未找到符合条件的 1400 年城池</div>
          ) : (
            filteredCities.map((city) => {
              const meta = CITY_TYPE_META[city.type];
              const Icon = getCityTypeIcon(city.type);
              const selected = selectedCityId === city.id;
              const showModern =
                Boolean(city.modernNameZh) && city.modernNameZh !== city.nameZh;

              return (
                <button
                  key={city.id}
                  type="button"
                  className={`atlas-city-row${selected ? ' selected' : ''}`}
                  onClick={() => onSelectCity(city)}
                >
                  <div className="atlas-row-main">
                    <span
                      className="atlas-row-icon"
                      style={{
                        backgroundColor: meta.accentBg,
                        borderColor: `${meta.color}66`,
                        color: meta.color,
                      }}
                    >
                      <Icon size={12} />
                    </span>
                    <div className="atlas-row-text">
                      <div className="atlas-row-name-line">
                        <span className="atlas-row-name">{city.nameZh}</span>
                        {showModern && (
                          <span className="atlas-row-modern">
                            (今{city.modernNameZh})
                          </span>
                        )}
                      </div>
                      <span className="atlas-row-meta">
                        {city.faction1400Zh} · {city.specialtyZh}
                      </span>
                    </div>
                  </div>

                  <div className="atlas-row-right">
                    <span className="atlas-tier-stars">
                      {'★'.repeat(4 - city.tier)}
                    </span>
                    <span className="atlas-row-pop mono">
                      {formatPopShort(city.population1400k)}
                    </span>
                  </div>
                </button>
              );
            })
          )
        ) : filteredFactions.length === 0 ? (
          <div className="atlas-empty">未找到符合条件的 1400 年政权势力</div>
        ) : (
          filteredFactions.map((faction) => {
            const isHighlighted = highlightedFactionId === faction.id;
            return (
              <button
                key={faction.id}
                type="button"
                className={`atlas-faction-row${isHighlighted ? ' highlighted' : ''}`}
                onMouseEnter={() => onHighlightFaction(faction.id)}
                onMouseLeave={() => onHighlightFaction(null)}
                onClick={() => onFlyToFaction(faction.id)}
                title={`${faction.nameZh} (${faction.nameEn}) — ${faction.eraNoteZh}`}
              >
                <span
                  className="atlas-faction-bar"
                  style={{ backgroundColor: faction.colorHex }}
                  aria-hidden="true"
                />
                <span
                  className="atlas-faction-swatch"
                  style={{ backgroundColor: faction.colorHex }}
                  aria-hidden="true"
                />
                <div className="atlas-faction-body">
                  <div className="atlas-faction-top">
                    <span className="atlas-faction-name">{faction.nameZh}</span>
                    <span className="atlas-faction-cap">
                      都 · {faction.capitalZh}
                    </span>
                  </div>
                  <span className="atlas-faction-note">{faction.eraNoteZh}</span>
                </div>
              </button>
            );
          })
        )}
      </div>

      <div className="atlas-footer mono">
        {activeTab === 'cities' ? (
          <>
            <span>匹配 {filteredCities.length} 城</span>
            <span>
              {cityTypeFilter === 'all'
                ? '3D 全部显示'
                : `3D 仅显${CITY_TYPE_META[cityTypeFilter].shortZh}`}
            </span>
          </>
        ) : (
          <>
            <span>悬停高亮疆域 · 点击飞往</span>
            <button
              type="button"
              className={`minimap-mini-btn${showFactions ? ' active' : ''}`}
              onClick={onToggleFactions}
            >
              遮罩 {showFactions ? '开' : '关'}
            </button>
          </>
        )}
      </div>
    </aside>
  );
});
