import { memo, useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import {
  BookOpen,
  ChevronDown,
  ChevronUp,
  Map as MapIcon,
} from 'lucide-react';
import {
  PLAYABLE_V_MAX,
  PLAYABLE_V_MIN,
  clamp,
  formatLonLat,
  lonLatToMercatorUV,
  mercatorUVToLonLat,
  wrapUnit,
} from '../engine/geo';
import type {
  EngineTelemetry,
  MapMode,
  ReconPin,
  TerrainInfo,
} from '../types/terrain';

interface MinimapProps {
  mapMode: MapMode;
  telemetry: EngineTelemetry | null;
  reconPins: ReconPin[];
  selectedTerrain: TerrainInfo | null;
  onNavigate: (lat: number, lon: number) => void;
}

interface ViewportRect {
  leftPct: number;
  widthPct: number;
  topPct: number;
  heightPct: number;
}

const V_SPAN = PLAYABLE_V_MAX - PLAYABLE_V_MIN;

function computeViewportRects(
  bounds: EngineTelemetry['viewportBounds'] | undefined
): ViewportRect[] {
  if (!bounds) return [];

  const topRaw = clamp(((bounds.vMin - PLAYABLE_V_MIN) / V_SPAN) * 100, 0, 100);
  const bottomRaw = clamp(((bounds.vMax - PLAYABLE_V_MIN) / V_SPAN) * 100, 0, 100);
  const rawH = Math.max(0, bottomRaw - topRaw);
  const heightPct = Math.max(3.2, rawH);
  const topPct = clamp(
    rawH < 3.2 ? (topRaw + bottomRaw) * 0.5 - heightPct * 0.5 : topRaw,
    0,
    100 - heightPct
  );

  let spanU = bounds.uMax - bounds.uMin;
  if (spanU < 0) {
    spanU = 1 - bounds.uMin + bounds.uMax;
  }

  if (spanU >= 0.992) {
    return [{ leftPct: 0, widthPct: 100, topPct, heightPct }];
  }

  const minSpan = 0.024;
  let startU: number;
  let effectiveSpan: number;

  if (spanU < minSpan) {
    const centerU = wrapUnit(bounds.uMin + spanU * 0.5);
    startU = wrapUnit(centerU - minSpan * 0.5);
    effectiveSpan = minSpan;
  } else {
    startU = wrapUnit(bounds.uMin);
    effectiveSpan = spanU;
  }

  const endU = startU + effectiveSpan;
  if (endU <= 1) {
    return [
      {
        leftPct: startU * 100,
        widthPct: effectiveSpan * 100,
        topPct,
        heightPct,
      },
    ];
  }

  return [
    {
      leftPct: startU * 100,
      widthPct: (1 - startU) * 100,
      topPct,
      heightPct,
    },
    {
      leftPct: 0,
      widthPct: (endU - 1) * 100,
      topPct,
      heightPct,
    },
  ];
}

function latLonToMinimapPct(
  lat: number,
  lon: number
): { leftPct: number; topPct: number } {
  const { u, v } = lonLatToMercatorUV(lon, lat);
  return {
    leftPct: u * 100,
    topPct: clamp(((v - PLAYABLE_V_MIN) / V_SPAN) * 100, 0, 100),
  };
}

const PASSABILITY_LEGEND = [
  { color: '#38c482', label: '装甲畅通平原' },
  { color: '#9bc254', label: '丘陵缓坡带' },
  { color: '#ee9f36', label: '险峻关隘设防带' },
  { color: '#c84640', label: '绝壁雪峰天险' },
  { color: '#245d8a', label: '海洋与水域' },
];

const HEX_ROAD_LEGEND: { lineClass: string; label: string }[] = [
  { lineClass: 'hex-plain', label: '虚线边 · 平原直接互联' },
  { lineClass: 'hex-river', label: '蓝色实线边 · 大江大河阻隔' },
  { lineClass: 'hex-mountain', label: '红铜实线边 · 高山险阻' },
  { lineClass: 'road-main', label: '金色实线 · 山中大路/关隘官道' },
  { lineClass: 'road-trail', label: '琥珀虚线 · 山间小路/轻兵险道' },
];

const BIOME_LEGEND = [
  { color: '#6ba353', label: '平原' },
  { color: '#336e3d', label: '温带林' },
  { color: '#185730', label: '热带雨林' },
  { color: '#2b5542', label: '泰加林' },
  { color: '#a5a65c', label: '草原' },
  { color: '#d8b26e', label: '沙漠' },
  { color: '#a78c68', label: '戈壁高原' },
  { color: '#8c9458', label: '丘陵' },
  { color: '#6f645b', label: '山地' },
  { color: '#dce6f0', label: '雪峰' },
  { color: '#7e9384', label: '苔原' },
  { color: '#e6f0f8', label: '冰原' },
  { color: '#2e8bc0', label: '江河湖泊' },
  { color: '#0d3659', label: '海洋' },
];

const NATURAL_LEGEND = [
  { color: '#edf3fa', label: '高海拔雪线' },
  { color: '#7c746b', label: '山岳与岩壁' },
  { color: '#457948', label: '平原与林海' },
  { color: '#d5b270', label: '大漠与沙丘' },
  { color: '#1f648e', label: '浅海与深海' },
  { color: '#53b7e0', label: '主要水系' },
];

const MODE_TITLES: Record<MapMode, string> = {
  natural: '自然地貌图例',
  biome: '地貌分类图例',
  passability: '关隘通行热图',
  elevation: '海拔高程图例',
};

export const Minimap = memo(function Minimap({
  mapMode,
  telemetry,
  reconPins,
  selectedTerrain,
  onNavigate,
}: MinimapProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [showLegend, setShowLegend] = useState(false);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);
  const lastNavTimeRef = useRef(0);

  // Automatically reveal tactical legend when switching to analytical map modes
  useEffect(() => {
    setShowLegend(mapMode !== 'natural');
  }, [mapMode]);

  const viewportRects = useMemo(
    () => computeViewportRects(telemetry?.viewportBounds),
    [telemetry?.viewportBounds]
  );

  const selectedPos = useMemo(() => {
    if (!selectedTerrain) return null;
    return latLonToMinimapPct(selectedTerrain.lat, selectedTerrain.lon);
  }, [selectedTerrain]);

  const navigateFromPointer = (clientX: number, clientY: number, force = false) => {
    const el = boxRef.current;
    if (!el) return;
    const now = performance.now();
    if (!force && now - lastNavTimeRef.current < 42) return;
    lastNavTimeRef.current = now;

    const rect = el.getBoundingClientRect();
    const nx = clamp((clientX - rect.left) / rect.width, 0, 1);
    const ny = clamp((clientY - rect.top) / rect.height, 0, 1);

    const u = nx;
    const v = PLAYABLE_V_MIN + ny * V_SPAN;
    const { lat, lon } = mercatorUVToLonLat(u, v);
    onNavigate(lat, lon);
  };

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    draggingRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    navigateFromPointer(e.clientX, e.clientY, true);
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    navigateFromPointer(e.clientX, e.clientY, false);
  };

  const handlePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  return (
    <div className="minimap-stack">
      {/* Expandable Adaptive Map Legend */}
      {showLegend && (
        <section
          className="legend-card hud-glass hud-interactive"
          aria-label={MODE_TITLES[mapMode]}
        >
          <div className="legend-header">
            <span>{MODE_TITLES[mapMode]}</span>
            <button
              type="button"
              className="minimap-mini-btn"
              onClick={() => setShowLegend(false)}
              title="收起图例"
            >
              收起
            </button>
          </div>

          {mapMode === 'passability' && (
            <>
              <div className="legend-list">
                {PASSABILITY_LEGEND.map((item) => (
                  <div key={item.label} className="legend-item">
                    <span
                      className="legend-swatch"
                      style={{ backgroundColor: item.color }}
                    />
                    <span>{item.label}</span>
                  </div>
                ))}
              </div>
              <div className="legend-subsection">
                <span className="legend-subhead">六角格边线与山道通行</span>
                <div className="legend-list">
                  {HEX_ROAD_LEGEND.map((item) => (
                    <div key={item.label} className="legend-item">
                      <span className={`legend-line ${item.lineClass}`} />
                      <span>{item.label}</span>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}

          {mapMode === 'biome' && (
            <div className="legend-grid">
              {BIOME_LEGEND.map((item) => (
                <div key={item.label} className="legend-item">
                  <span
                    className="legend-swatch"
                    style={{ backgroundColor: item.color }}
                  />
                  <span>{item.label}</span>
                </div>
              ))}
            </div>
          )}

          {mapMode === 'elevation' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <div
                className="legend-gradient-bar"
                style={{
                  background:
                    'linear-gradient(90deg, #0b2242 0%, #2779ab 24%, #4e9855 34%, #c9bd62 54%, #b57742 74%, #7b4b38 88%, #f1f6fb 100%)',
                }}
              />
              <div className="legend-gradient-ticks mono">
                <span>海沟</span>
                <span>浅海</span>
                <span>平原</span>
                <span>高原</span>
                <span>雪山</span>
              </div>
            </div>
          )}

          {mapMode === 'natural' && (
            <>
              <div className="legend-grid">
                {NATURAL_LEGEND.map((item) => (
                  <div key={item.label} className="legend-item">
                    <span
                      className="legend-swatch"
                      style={{ backgroundColor: item.color }}
                    />
                    <span>{item.label}</span>
                  </div>
                ))}
              </div>
              <div className="legend-subsection">
                <span className="legend-subhead">六角格边线与山道图例</span>
                <div className="legend-list">
                  {HEX_ROAD_LEGEND.map((item) => (
                    <div key={item.label} className="legend-item">
                      <span className={`legend-line ${item.lineClass}`} />
                      <span>{item.label}</span>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </section>
      )}

      {/* Sleek Collapsible Minimap Card */}
      <section
        className="minimap-card hud-glass hud-interactive"
        aria-label="全球战略缩略图"
      >
        <div className="minimap-header">
          <div className="minimap-title">
            <MapIcon size={13} />
            <span>战略缩略图</span>
          </div>
          <div className="minimap-actions">
            <button
              type="button"
              className={`minimap-mini-btn${showLegend ? ' active' : ''}`}
              onClick={() => setShowLegend((v) => !v)}
              title="展开/收起当前地图模式图例"
            >
              <BookOpen size={11} />
              <span>图例</span>
            </button>
            <button
              type="button"
              className="minimap-mini-btn"
              onClick={() => setCollapsed((v) => !v)}
              title={collapsed ? '展开缩略图' : '收起缩略图'}
              aria-label={collapsed ? '展开缩略图' : '收起缩略图'}
            >
              {collapsed ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
            </button>
          </div>
        </div>

        {!collapsed && (
          <>
            <div
              ref={boxRef}
              className="minimap-viewport-box"
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              title="点击或拖拽快速跳转全球视野"
            >
              <img
                src="/data/minimap.jpg"
                alt="全球地形缩略图"
                className="minimap-img"
                draggable={false}
              />
              <div className="minimap-grid-overlay" aria-hidden="true" />

              {/* Recon Pass Pin Diamonds */}
              {reconPins.map((pin) => {
                const pos = latLonToMinimapPct(pin.lat, pin.lon);
                return (
                  <span
                    key={pin.id}
                    className="minimap-pin-dot"
                    style={{
                      left: `${pos.leftPct}%`,
                      top: `${pos.topPct}%`,
                    }}
                  />
                );
              })}

              {/* Selected Terrain Pip */}
              {selectedPos && (
                <span
                  className="minimap-selected-dot"
                  style={{
                    left: `${selectedPos.leftPct}%`,
                    top: `${selectedPos.topPct}%`,
                  }}
                />
              )}

              {/* Live Golden Camera Viewport Box (handles 180° wrap cleanly) */}
              {viewportRects.map((r, idx) => (
                <div
                  key={idx}
                  className="minimap-cam-rect"
                  style={{
                    left: `${r.leftPct}%`,
                    top: `${r.topPct}%`,
                    width: `${r.widthPct}%`,
                    height: `${r.heightPct}%`,
                  }}
                />
              ))}
            </div>

            <div className="minimap-footer mono">
              <span>
                {telemetry
                  ? formatLonLat(telemetry.centerLat, telemetry.centerLon)
                  : '30.00°N, 92.00°E'}
              </span>
              <span>点击跳转</span>
            </div>
          </>
        )}
      </section>
    </div>
  );
});
