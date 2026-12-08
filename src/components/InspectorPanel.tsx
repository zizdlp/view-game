import { memo, useMemo } from 'react';
import {
  X,
  Mountain,
  TrendingUp,
  Shield,
  Route,
  Zap,
  AlertTriangle,
  Wheat,
  Hammer,
  Gem,
  MapPin,
  Trash2,
  Navigation,
  Crosshair,
  Flag,
} from 'lucide-react';
import { formatLonLat } from '../engine/geo';
import type {
  PassabilityLevel,
  ReconPin,
  RoadTier,
  TerrainInfo,
} from '../types/terrain';

interface InspectorPanelProps {
  terrain: TerrainInfo | null;
  reconPins: ReconPin[];
  onClose: () => void;
  onAddPin: (terrain: TerrainInfo) => void;
  onRemovePin: (id: string) => void;
  onFlyToPin: (pin: ReconPin) => void;
}

const PASS_LABELS: Record<PassabilityLevel, string> = {
  fast: '畅通',
  normal: '正常',
  slow: '缓慢',
  chokepoint: '险阻',
  impassable: '不可通行',
};

const GRADE_TITLES: Record<TerrainInfo['chokepointGrade'], string> = {
  S: '天险要塞 · 顶级关隘',
  A: '险峻隘口 · 优良设防带',
  B: '高地河防 · 战术依托',
  C: '复杂地形 · 迟滞防线',
  '-': '开阔通道 / 天然屏障',
};

const ROAD_FALLBACK_LABELS: Record<RoadTier, string> = {
  pass_road: '关隘主道',
  main_road: '战略大路',
  small_trail: '山间小路',
  none: '平原直通(无路)',
};

function getRoadDisplayName(terrain: TerrainInfo): string {
  if (terrain.roadTier === 'none') {
    if (terrain.infantryPass === 'fast' && terrain.armorPass === 'fast') {
      return '平原直通 (无路)';
    }
    return terrain.roadNameZh || '无道路';
  }
  return terrain.roadNameZh || ROAD_FALLBACK_LABELS[terrain.roadTier];
}

function getRoadTacticalNote(terrain: TerrainInfo): string {
  switch (terrain.roadTier) {
    case 'pass_road':
      return '关隘主道贯通险峻群山 · 大军与重装甲可沿官道通行，扼守此处即可封锁整条山脉孔道。';
    case 'main_road':
      return '战略大路贯通 · 适合主力军团高速机动与后勤补给线铺设。';
    case 'small_trail':
      return '山间小路 / 险道 · 仅限轻装步兵奇袭穿插，重装甲部队难以展开。';
    case 'none':
    default:
      if (terrain.navalPassable) {
        return '开阔水域航道 · 舰队自由通航，无陆上道路。';
      }
      if (terrain.infantryPass === 'fast' && terrain.armorPass === 'fast') {
        return '平原开阔无阻 · 六角格虚线边直接互联，各兵种可自由展开推进。';
      }
      if (terrain.infantryPass === 'impassable') {
        return '绝壁雪岭无路可通 · 形成红铜实线天然屏障，仅能绕行关隘大路或险峻小路。';
      }
      return '野外无建制道路 · 部队行军与补给受实际地形坡度制约。';
  }
}

function formatElevation(meters: number): string {
  const rounded = Math.round(meters);
  const sign = rounded >= 0 ? '+' : '-';
  return `${sign}${Math.abs(rounded).toLocaleString('en-US')} m`;
}

function formatMoveCost(terrain: TerrainInfo): string {
  if (
    !Number.isFinite(terrain.moveCost) ||
    terrain.moveCost >= 90 ||
    (terrain.infantryPass === 'impassable' && !terrain.navalPassable)
  ) {
    return '不可通行';
  }
  return `${Number(terrain.moveCost.toFixed(1))}×`;
}

export const InspectorPanel = memo(function InspectorPanel({
  terrain,
  reconPins,
  onClose,
  onAddPin,
  onRemovePin,
  onFlyToPin,
}: InspectorPanelProps) {
  const existingPin = useMemo(() => {
    if (!terrain) return null;
    return (
      reconPins.find(
        (p) =>
          Math.abs(p.lat - terrain.lat) < 0.025 &&
          Math.abs(p.lon - terrain.lon) < 0.025
      ) ?? null
    );
  }, [terrain, reconPins]);

  if (!terrain) {
    if (reconPins.length === 0) return null;
    return (
      <button
        type="button"
        className="floating-pins-badge hud-glass hud-interactive"
        title="跳转到最近标记的关隘规划点"
        onClick={() => onFlyToPin(reconPins[reconPins.length - 1])}
      >
        <Flag size={13} />
        <span>关隘规划点</span>
        <span className="recon-pin-grade mono">{reconPins.length}</span>
      </button>
    );
  }

  const maxYieldScale = Math.max(
    5,
    Math.ceil(
      Math.max(
        terrain.yields.food,
        terrain.yields.production,
        terrain.yields.strategic
      ) / 5
    ) * 5
  );

  const foodPct = Math.min(100, (terrain.yields.food / maxYieldScale) * 100);
  const prodPct = Math.min(
    100,
    (terrain.yields.production / maxYieldScale) * 100
  );
  const stratPct = Math.min(
    100,
    (terrain.yields.strategic / maxYieldScale) * 100
  );

  const slopeClass =
    terrain.slopeDegrees >= 21
      ? 'cliff'
      : terrain.slopeDegrees >= 9
        ? 'steep'
        : '';

  const gradeClass =
    terrain.chokepointGrade === '-'
      ? 'grade-none'
      : `grade-${terrain.chokepointGrade}`;

  const defSign = terrain.defenseBonus > 0 ? '+' : '';
  const isPassRoadChokepoint =
    terrain.roadTier === 'pass_road' ||
    (terrain.roadTier !== 'none' && terrain.chokepointGrade === 'S');
  const isTrailFlank =
    terrain.roadTier === 'small_trail' &&
    (terrain.chokepointGrade === 'S' || terrain.chokepointGrade === 'A');

  return (
    <aside
      className="inspector-panel hud-glass-strong hud-interactive"
      aria-label="地貌战略侦察面板"
    >
      {/* Header */}
      <div className="inspector-header">
        <div className="inspector-title-row">
          <span
            className="inspector-biome-swatch"
            style={{ backgroundColor: terrain.biomeColor }}
          />
          <div className="inspector-title-text">
            <h2 className="inspector-biome-zh">{terrain.biomeNameZh}</h2>
            <span className="inspector-biome-en">{terrain.biomeNameEn}</span>
          </div>
        </div>
        <button
          type="button"
          className="inspector-close-btn"
          onClick={onClose}
          title="关闭侦察面板 (Esc)"
          aria-label="关闭侦察面板"
        >
          <X size={15} />
        </button>
      </div>

      {/* Region, Coordinates & DEM Resolution */}
      <div className="inspector-meta-bar">
        {terrain.nearestRegion && (
          <span className="meta-chip region">
            <Crosshair size={10} />
            {terrain.nearestRegion}
          </span>
        )}
        <span className="meta-chip mono">
          {formatLonLat(terrain.lat, terrain.lon)}
        </span>
        <span className="meta-chip dem mono">DEM Z{terrain.demZoom}</span>
      </div>

      {/* Scrollable Body */}
      <div className="inspector-body">
        {/* Relief Metrics */}
        <div className="metric-pair">
          <div className="metric-card">
            <span className="metric-label">
              <Mountain size={12} style={{ color: 'var(--brass)' }} />
              真实海拔
            </span>
            <span
              className={`metric-value${terrain.elevationMeters < 0 ? ' sea' : ''}`}
            >
              {formatElevation(terrain.elevationMeters)}
            </span>
          </div>

          <div className="metric-card">
            <span className="metric-label">
              <TrendingUp size={12} style={{ color: 'var(--brass)' }} />
              地形坡度
            </span>
            <span className={`metric-value ${slopeClass}`}>
              {terrain.slopeDegrees.toFixed(1)}°
            </span>
          </div>
        </div>

        {/* Road Traffic & Mountain Pass Situation */}
        <section className="inspector-section">
          <div className="section-heading">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <Route size={12} />
              道路交通与关隘态势
            </span>
          </div>

          <div
            className={`road-status-card${
              isPassRoadChokepoint ? ' pass-highlight' : ''
            }`}
          >
            <div className="road-status-row">
              <span className={`road-badge ${terrain.roadTier}`}>
                <Route size={11} />
                {getRoadDisplayName(terrain)}
              </span>

              {terrain.roadSpeedBonus > 0 && (
                <span className="road-speed-pill mono">
                  <Zap size={10} />
                  行军加速 +{Math.round(terrain.roadSpeedBonus)}%
                </span>
              )}
            </div>

            <p className="road-tactical-note">{getRoadTacticalNote(terrain)}</p>

            {isPassRoadChokepoint && (
              <div className="road-chokepoint-callout">
                <AlertTriangle size={13} style={{ flexShrink: 0, marginTop: 1 }} />
                <span>
                  {terrain.chokepointGrade === 'S'
                    ? 'S 级天险关隘：真实道路穿行两侧陡峭山壁，筑关设防即可一夫当关锁死全线！'
                    : '山地关隘主道：天然山脉与道路交汇咽喉，全军必经之战略要冲。'}
                </span>
              </div>
            )}

            {!isPassRoadChokepoint && isTrailFlank && (
              <div className="road-chokepoint-callout">
                <AlertTriangle size={13} style={{ flexShrink: 0, marginTop: 1 }} />
                <span>
                  轻兵偷渡险道：虽非大军官道，但轻装步兵可借此奇袭包抄，需派兵警戒！
                </span>
              </div>
            )}
          </div>
        </section>

        {/* Military Passability & Defense */}
        <section className="inspector-section">
          <div className="section-heading">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <Shield size={12} />
              军事通行与防御评估
            </span>
            <span style={{ fontSize: 10, color: 'var(--text-muted)', fontWeight: 400 }}>
              战略推演预览
            </span>
          </div>

          <div className="passability-grid">
            <div className="pass-unit-card">
              <span className="pass-unit-name">步兵 / 山地师</span>
              <span className={`pass-badge ${terrain.infantryPass}`}>
                {PASS_LABELS[terrain.infantryPass]}
              </span>
            </div>
            <div className="pass-unit-card">
              <span className="pass-unit-name">装甲 / 机械化</span>
              <span className={`pass-badge ${terrain.armorPass}`}>
                {PASS_LABELS[terrain.armorPass]}
              </span>
            </div>
            <div className="pass-unit-card">
              <span className="pass-unit-name">海军 / 舰队</span>
              <span
                className={`pass-badge ${
                  terrain.navalPassable ? 'naval-yes' : 'naval-no'
                }`}
              >
                {terrain.navalPassable ? '可通航' : '陆地'}
              </span>
            </div>
          </div>

          <div className="combat-stats-row">
            <div className="combat-stat-pill">
              <span>移动消耗</span>
              <strong>{formatMoveCost(terrain)}</strong>
            </div>
            <div className="combat-stat-pill defense">
              <span>防御加成</span>
              <strong>
                {defSign}
                {Math.round(terrain.defenseBonus)}%
              </strong>
            </div>
          </div>
        </section>

        {/* Chokepoint Grade */}
        <section className="inspector-section">
          <div className="section-heading">
            <span>关隘设防评级</span>
          </div>
          <div className="chokepoint-card">
            <div className={`grade-emblem ${gradeClass}`}>
              {terrain.chokepointGrade}
            </div>
            <div className="chokepoint-text">
              <span className="chokepoint-title">
                {GRADE_TITLES[terrain.chokepointGrade]}
              </span>
              <p className="chokepoint-hint">{terrain.chokepointHint}</p>
            </div>
          </div>
        </section>

        {/* Natural Yields */}
        <section className="inspector-section">
          <div className="section-heading">
            <span>自然产出潜力</span>
          </div>
          <div className="yields-list">
            <div className="yield-row">
              <span className="yield-label">
                <Wheat size={11} style={{ color: 'var(--accent-emerald)' }} />
                粮食
              </span>
              <div className="yield-track">
                <div
                  className="yield-fill food"
                  style={{ width: `${foodPct}%` }}
                />
              </div>
              <span className="yield-val">{terrain.yields.food}</span>
            </div>

            <div className="yield-row">
              <span className="yield-label">
                <Hammer size={11} style={{ color: 'var(--accent-amber)' }} />
                工业
              </span>
              <div className="yield-track">
                <div
                  className="yield-fill production"
                  style={{ width: `${prodPct}%` }}
                />
              </div>
              <span className="yield-val">{terrain.yields.production}</span>
            </div>

            <div className="yield-row">
              <span className="yield-label">
                <Gem size={11} style={{ color: 'var(--accent-cyan)' }} />
                战略矿产
              </span>
              <div className="yield-track">
                <div
                  className="yield-fill strategic"
                  style={{ width: `${stratPct}%` }}
                />
              </div>
              <span className="yield-val">{terrain.yields.strategic}</span>
            </div>
          </div>
        </section>

        {/* Action Button: Mark as Recon Pass Pin */}
        <button
          type="button"
          className={`pin-action-btn${existingPin ? ' pinned' : ''}`}
          onClick={() => {
            if (existingPin) {
              onRemovePin(existingPin.id);
            } else {
              onAddPin(terrain);
            }
          }}
        >
          <MapPin size={15} />
          <span>
            {existingPin ? '移除此处关隘规划点' : '标记为关隘规划点'}
          </span>
        </button>

        {/* Saved Recon Pins List */}
        {reconPins.length > 0 && (
          <section className="inspector-section">
            <div className="hud-divider-h" />
            <div className="section-heading" style={{ marginTop: 2 }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <Flag size={12} />
                已标记关隘规划点 ({reconPins.length})
              </span>
            </div>

            <div className="recon-pins-list">
              {reconPins.map((pin) => (
                <div key={pin.id} className="recon-pin-item">
                  <button
                    type="button"
                    className="recon-pin-fly"
                    title="飞往并侦察该规划点"
                    onClick={() => onFlyToPin(pin)}
                  >
                    <span className="recon-pin-grade">{pin.grade}</span>
                    <div className="recon-pin-info">
                      <span className="recon-pin-name">{pin.name}</span>
                      <span className="recon-pin-sub mono">
                        {formatElevation(pin.elevationMeters)} ·{' '}
                        {pin.slopeDegrees.toFixed(1)}°
                      </span>
                    </div>
                    <Navigation
                      size={12}
                      style={{ color: 'var(--brass)', flexShrink: 0 }}
                    />
                  </button>
                  <button
                    type="button"
                    className="recon-pin-del"
                    title="删除该规划点"
                    aria-label={`删除规划点 ${pin.name}`}
                    onClick={() => onRemovePin(pin.id)}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
    </aside>
  );
});
