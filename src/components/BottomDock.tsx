import { memo, useMemo } from 'react';
import {
  Globe,
  Layers,
  ShieldAlert,
  Mountain,
  Hexagon,
  Castle,
  Flag,
  Waypoints,
  Tag,
  Landmark,
  Box,
  Compass,
  Plus,
  Minus,
} from 'lucide-react';
import { formatLonLat } from '../engine/geo';
import { CITY_TYPE_META } from '../types/city';
import type { HistoricalCity } from '../types/city';
import type {
  EngineTelemetry,
  MapMode,
  TerrainInfo,
} from '../types/terrain';

interface BottomDockProps {
  mapMode: MapMode;
  showHex: boolean;
  showCities: boolean;
  showFactions: boolean;
  routeMode: boolean;
  hasRoutes: boolean;
  showLandmarks: boolean;
  showPasses: boolean;
  hoverTerrain: TerrainInfo | null;
  hoveredCity: HistoricalCity | null;
  telemetry: EngineTelemetry | null;
  onMapModeChange: (mode: MapMode) => void;
  onToggleHex: () => void;
  onToggleCities: () => void;
  onToggleFactions: () => void;
  onToggleRouteMode: () => void;
  onToggleLandmarks: () => void;
  onTogglePasses: () => void;
  onTogglePitchPreset: () => void;
  onResetNorth: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
}

const MAP_MODES: {
  id: MapMode;
  label: string;
  hotkey: string;
  title: string;
  Icon: typeof Globe;
}[] = [
  {
    id: 'natural',
    label: '自然地貌',
    hotkey: '1',
    title: '真实3D自然地貌与光影渲染 (快捷键 1)',
    Icon: Globe,
  },
  {
    id: 'biome',
    label: '地貌分类',
    hotkey: '2',
    title: '大战略生态与地貌分区视图 (快捷键 2)',
    Icon: Layers,
  },
  {
    id: 'passability',
    label: '关隘通行',
    hotkey: '3',
    title: '基于真实坡度与海拔的军事通行与关隘设防热图 (快捷键 3)',
    Icon: ShieldAlert,
  },
  {
    id: 'elevation',
    label: '海拔等高',
    hotkey: '4',
    title: '分层设色高程与等高线视图 (快捷键 4)',
    Icon: Mountain,
  },
];

const SCALE_CANDIDATES_M = [
  200,
  500,
  1_000,
  2_000,
  5_000,
  10_000,
  25_000,
  50_000,
  100_000,
  250_000,
  500_000,
  1_000_000,
  2_000_000,
  5_000_000,
];

function computeScaleBar(metersPerPx: number | undefined): {
  label: string;
  widthPx: number;
} {
  if (!metersPerPx || !Number.isFinite(metersPerPx) || metersPerPx <= 0) {
    return { label: '250 km', widthPx: 92 };
  }

  let bestMeters = SCALE_CANDIDATES_M[0];
  let bestScore = Number.POSITIVE_INFINITY;

  for (const distM of SCALE_CANDIDATES_M) {
    const px = distM / metersPerPx;
    const inRange = px >= 60 && px <= 140;
    const score = Math.abs(px - 96) + (inRange ? 0 : 1000);
    if (score < bestScore) {
      bestScore = score;
      bestMeters = distM;
    }
  }

  const rawPx = bestMeters / metersPerPx;
  const widthPx = Math.max(58, Math.min(142, Math.round(rawPx)));
  const label =
    bestMeters >= 1000
      ? `${(bestMeters / 1000).toLocaleString('en-US')} km`
      : `${bestMeters} m`;

  return { label, widthPx };
}

function formatElevation(meters: number): string {
  const rounded = Math.round(meters);
  const sign = rounded >= 0 ? '+' : '-';
  return `${sign}${Math.abs(rounded).toLocaleString('en-US')} m`;
}

function formatHexSpacing(km: number | undefined): string {
  if (!km || !Number.isFinite(km) || km <= 0) return '—';
  if (km >= 10) return `${Math.round(km).toLocaleString('en-US')} km`;
  if (km >= 1) return `${km.toFixed(1)} km`;
  return `${Math.round(km * 1000)} m`;
}

export const BottomDock = memo(function BottomDock({
  mapMode,
  showHex,
  showCities,
  showFactions,
  routeMode,
  hasRoutes,
  showLandmarks,
  showPasses,
  hoverTerrain,
  hoveredCity,
  telemetry,
  onMapModeChange,
  onToggleHex,
  onToggleCities,
  onToggleFactions,
  onToggleRouteMode,
  onToggleLandmarks,
  onTogglePasses,
  onTogglePitchPreset,
  onResetNorth,
  onZoomIn,
  onZoomOut,
}: BottomDockProps) {
  const scaleBar = useMemo(
    () => computeScaleBar(telemetry?.scaleMetersPerPx),
    [telemetry?.scaleMetersPerPx]
  );

  const isTopDown = (telemetry?.cameraPitchDeg ?? 45) > 68;
  const yawDeg = telemetry?.cameraYawDeg ?? 0;

  return (
    <div className="bottom-dock-stack">
      {/* Live Cursor Telemetry + Real-Time Dynamic Scale Bar */}
      <div className="telemetry-strip hud-interactive">
        <div className="telemetry-cursor-group">
          {hoveredCity && (
            <span className="telemetry-city-pill">
              <span
                className="telemetry-city-dot"
                style={{ backgroundColor: CITY_TYPE_META[hoveredCity.type].color }}
              />
              <span>{hoveredCity.nameZh}</span>
              <span className="telemetry-city-sub">
                · {CITY_TYPE_META[hoveredCity.type].shortZh} ·{' '}
                {hoveredCity.faction1400Zh}
              </span>
            </span>
          )}
          {hoverTerrain ? (
            <>
              <span
                className="telemetry-swatch"
                style={{ backgroundColor: hoverTerrain.biomeColor }}
              />
              <span className="telemetry-biome">{hoverTerrain.biomeNameZh}</span>
              <span
                className={`telemetry-metric mono ${
                  hoverTerrain.elevationMeters >= 0 ? 'elev-land' : 'elev-sea'
                }`}
              >
                海拔 <strong>{formatElevation(hoverTerrain.elevationMeters)}</strong>
              </span>
              <span className="telemetry-metric mono">
                坡度 <strong>{hoverTerrain.slopeDegrees.toFixed(1)}°</strong>
              </span>
              <span className="telemetry-coords mono">
                {formatLonLat(hoverTerrain.lat, hoverTerrain.lon)}
              </span>
            </>
          ) : (
            <span className="telemetry-coords mono">
              {telemetry
                ? `视野中心 · ${formatLonLat(telemetry.centerLat, telemetry.centerLon)}`
                : '移动光标探测真实海拔与地形坡度'}
            </span>
          )}
        </div>

        <div className="hud-divider-v" style={{ height: 15 }} aria-hidden="true" />

        <div className="scale-bar-group">
          <div className="scale-bar-visual" title="当前纬度动态比例尺">
            <span className="scale-bar-label mono">{scaleBar.label}</span>
            <div
              className="scale-bar-bracket"
              style={{ width: `${scaleBar.widthPx}px` }}
            />
          </div>

          {showHex && telemetry && (
            <span
              className="hex-size-chip mono"
              title="当前战略六角格对边间距"
            >
              <Hexagon size={10} />
              ≈ {formatHexSpacing(telemetry.hexSpacingKm)}
            </span>
          )}
        </div>
      </div>

      {/* Main Grand-Strategy Command Dock */}
      <div
        className="command-dock hud-glass hud-interactive"
        role="toolbar"
        aria-label="地图模式与视角控制"
      >
        <div className="dock-mode-group" role="group" aria-label="地图视图模式">
          {MAP_MODES.map(({ id, label, hotkey, title, Icon }) => {
            const active = mapMode === id;
            return (
              <button
                key={id}
                type="button"
                className={`mode-btn${active ? ' active' : ''}`}
                title={title}
                aria-pressed={active}
                onClick={() => onMapModeChange(id)}
              >
                <Icon size={14} />
                <span>{label}</span>
                <span className="mode-hotkey">{hotkey}</span>
              </button>
            );
          })}
        </div>

        <div className="hud-divider-v" aria-hidden="true" />

        <div className="dock-tools-group">
          <button
            type="button"
            className={`dock-tool-btn${showHex ? ' active' : ''}`}
            title="切换战略六角格网格 (快捷键 H)"
            aria-pressed={showHex}
            onClick={onToggleHex}
          >
            <Hexagon size={14} />
            <span>六角格</span>
          </button>

          <button
            type="button"
            className={`dock-tool-btn${showCities ? ' active' : ''}`}
            title="显示/隐藏 1400 年 3D 城池与名城标牌 (快捷键 C)"
            aria-pressed={showCities}
            onClick={onToggleCities}
          >
            <Castle size={14} />
            <span>城池</span>
          </button>

          <button
            type="button"
            className={`dock-tool-btn${showFactions ? ' active' : ''}`}
            title="显示/隐藏 1400 年历史势力范围遮罩图层与疆域国号 (快捷键 F)"
            aria-pressed={showFactions}
            onClick={onToggleFactions}
          >
            <Flag size={13} />
            <span>势力</span>
          </button>

          <button
            type="button"
            className={`dock-tool-btn${routeMode || hasRoutes ? ' active' : ''}`}
            title="两点多路线战略规划：点选两地生成多条行军/海运路线 (快捷键 P)"
            aria-pressed={routeMode}
            onClick={onToggleRouteMode}
          >
            <Waypoints size={14} />
            <span>路线</span>
          </button>

          <button
            type="button"
            className={`dock-tool-btn${showLandmarks ? ' active' : ''}`}
            title="显示/隐藏山脉、平原、沙漠与林海地名"
            aria-pressed={showLandmarks}
            onClick={onToggleLandmarks}
          >
            <Tag size={14} />
            <span>地名</span>
          </button>

          <button
            type="button"
            className={`dock-tool-btn${showPasses ? ' active' : ''}`}
            title="显示/隐藏战略关隘与海峡标牌"
            aria-pressed={showPasses}
            onClick={onTogglePasses}
          >
            <Landmark size={14} />
            <span>关隘</span>
          </button>
        </div>

        <div className="hud-divider-v" aria-hidden="true" />

        <div className="dock-tools-group">
          <button
            type="button"
            className="dock-tool-btn"
            title="切换 3D 斜视与 2D 战略俯视 (快捷键 V)"
            onClick={onTogglePitchPreset}
          >
            <Box size={14} />
            <span>{isTopDown ? '2D' : '3D'}</span>
          </button>

          <button
            type="button"
            className="dock-tool-btn"
            title="重置视角指北 (快捷键 R)"
            onClick={onResetNorth}
          >
            <Compass
              size={14}
              className="compass-needle"
              style={{ transform: `rotate(${-yawDeg}deg)` }}
            />
            <span>指北</span>
          </button>

          <button
            type="button"
            className="dock-tool-btn compact-icon"
            title="放大视角"
            aria-label="放大视角"
            onClick={onZoomIn}
          >
            <Plus size={14} />
          </button>

          <button
            type="button"
            className="dock-tool-btn compact-icon"
            title="缩小视角"
            aria-label="缩小视角"
            onClick={onZoomOut}
          >
            <Minus size={14} />
          </button>
        </div>
      </div>
    </div>
  );
});
