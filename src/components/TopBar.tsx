import { memo, useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import {
  Compass,
  Flag,
  Gauge,
  Loader2,
  ScrollText,
  SlidersHorizontal,
  Sun,
  Mountain,
  Hexagon,
  X,
} from 'lucide-react';
import { THEATER_PRESETS } from '../data/landmarks';
import type { HexGridScale, TheaterPreset } from '../types/terrain';

export type QualityMode = 'balanced' | 'high';

interface TopBarProps {
  activeTheaterId: string | null;
  maxTileZoom: number;
  activeLoads: number;
  fps: number;
  visibleTiles: number;
  cachedTiles: number;
  reliefMultiplier: number;
  sunAzimuth: number;
  factionOpacity: number;
  hexScale: HexGridScale;
  qualityMode: QualityMode;
  atlasOpen: boolean;
  hasActiveCityFilter: boolean;
  onToggleAtlas: () => void;
  onSelectTheater: (preset: TheaterPreset) => void;
  onReliefChange: (v: number) => void;
  onSunAzimuthChange: (deg: number) => void;
  onFactionOpacityChange: (v: number) => void;
  onHexScaleChange: (scale: HexGridScale) => void;
  onQualityModeChange: (mode: QualityMode) => void;
}

const HEX_SCALE_OPTIONS: { value: HexGridScale; label: string }[] = [
  { value: 'auto', label: '自动' },
  { value: 'strategic', label: '战区' },
  { value: 'operational', label: '战役' },
  { value: 'tactical', label: '关隘' },
];

const QUALITY_OPTIONS: { value: QualityMode; label: string }[] = [
  { value: 'balanced', label: '标准流畅' },
  { value: 'high', label: '高清画质' },
];

function azimuthToDirectionZh(deg: number): string {
  const dirs = ['正北', '东北', '正东', '东南', '正南', '西南', '正西', '西北'];
  const idx = Math.round((((deg % 360) + 360) % 360) / 45) % 8;
  return dirs[idx];
}

export const TopBar = memo(function TopBar({
  activeTheaterId,
  maxTileZoom,
  activeLoads,
  fps,
  visibleTiles,
  cachedTiles,
  reliefMultiplier,
  sunAzimuth,
  factionOpacity,
  hexScale,
  qualityMode,
  atlasOpen,
  hasActiveCityFilter,
  onToggleAtlas,
  onSelectTheater,
  onReliefChange,
  onSunAzimuthChange,
  onFactionOpacityChange,
  onHexScaleChange,
  onQualityModeChange,
}: TopBarProps) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const toggleBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!settingsOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (
        popoverRef.current?.contains(target) ||
        toggleBtnRef.current?.contains(target)
      ) {
        return;
      }
      setSettingsOpen(false);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSettingsOpen(false);
    };
    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [settingsOpen]);

  const maxZoom = maxTileZoom;

  const reliefPct = `${(((reliefMultiplier - 0.5) / 2.0) * 100).toFixed(1)}%`;
  const sunPct = `${((sunAzimuth / 360) * 100).toFixed(1)}%`;
  const factionOpacityPct = `${(((factionOpacity - 0.15) / 0.85) * 100).toFixed(1)}%`;

  return (
    <>
      <header className="topbar-wrap hud-glass hud-interactive">
        {/* Left: Brand Emblem */}
        <div className="topbar-brand">
          <div className="brand-emblem" aria-hidden="true">
            <Compass size={16} strokeWidth={2} />
          </div>
          <div className="brand-text">
            <span className="brand-title">山河纪</span>
            <span className="brand-subtitle">1400年 · 3D战略沙盘</span>
          </div>
        </div>

        <div className="hud-divider-v" aria-hidden="true" />

        {/* Center: Theater Quick-Jump Pills */}
        <nav className="topbar-theaters" aria-label="战区快速跳转">
          {THEATER_PRESETS.map((preset) => {
            const isActive = activeTheaterId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                className={`theater-pill${isActive ? ' active' : ''}`}
                title={`${preset.nameZh} — ${preset.subtitle}`}
                onClick={() => onSelectTheater(preset)}
              >
                {preset.nameZh}
              </button>
            );
          })}
        </nav>

        <div className="hud-divider-v" aria-hidden="true" />

        {/* Right: City Atlas + DEM LOD Status + Settings Toggle */}
        <div className="topbar-right">
          <button
            type="button"
            className={`atlas-trigger-btn${atlasOpen ? ' active' : ''}`}
            onClick={onToggleAtlas}
            title="打开 1400 年全球名城志与城池筛选"
            aria-expanded={atlasOpen}
          >
            <ScrollText size={13} />
            <span>名城志 (1400)</span>
            {hasActiveCityFilter && (
              <span className="atlas-filter-dot" aria-hidden="true" />
            )}
          </button>

          <div
            className="dem-status-pill mono"
            title={`高程瓦片层级 Z${maxZoom} · 可见瓦片 ${visibleTiles} · 缓存 ${cachedTiles}${
              activeLoads > 0 ? ` · 加载中 ${activeLoads}` : ''
            }`}
          >
            {activeLoads > 0 ? (
              <Loader2 size={12} className="dem-spinner" />
            ) : (
              <span className="dem-dot" />
            )}
            <span className="dem-zoom-tag">DEM Z{maxZoom}</span>
            <span style={{ opacity: 0.32 }}>|</span>
            <span className="dem-fps-tag">{Math.round(fps)} FPS</span>
          </div>

          <button
            ref={toggleBtnRef}
            type="button"
            className={`icon-btn${settingsOpen ? ' active' : ''}`}
            onClick={() => setSettingsOpen((v) => !v)}
            title="地貌与光影设置"
            aria-expanded={settingsOpen}
          >
            <SlidersHorizontal size={14} />
            <span>设置</span>
          </button>
        </div>
      </header>

      {/* Floating Settings Popover */}
      {settingsOpen && (
        <aside
          ref={popoverRef}
          className="settings-popover hud-glass-strong hud-interactive"
          aria-label="地貌与光影设置"
        >
          <div className="settings-header">
            <span className="settings-title">地貌与推演设置</span>
            <button
              type="button"
              className="inspector-close-btn"
              onClick={() => setSettingsOpen(false)}
              title="关闭设置"
            >
              <X size={14} />
            </button>
          </div>

          <div className="hud-divider-h" />

          {/* Relief Multiplier */}
          <div className="settings-group">
            <div className="settings-label-row">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Mountain size={13} style={{ color: 'var(--brass)' }} />
                地形起伏倍率
              </span>
              <span className="settings-value-badge mono">
                {reliefMultiplier.toFixed(1)}×
                {Math.abs(reliefMultiplier - 1.0) > 0.01 && (
                  <button
                    type="button"
                    className="settings-reset-link"
                    onClick={() => onReliefChange(1.0)}
                  >
                    重置
                  </button>
                )}
              </span>
            </div>
            <input
              type="range"
              className="brass-slider"
              min={0.5}
              max={2.5}
              step={0.1}
              value={reliefMultiplier}
              style={{ '--slider-pct': reliefPct } as CSSProperties}
              onChange={(e) => onReliefChange(parseFloat(e.target.value))}
            />
          </div>

          {/* Sun Azimuth */}
          <div className="settings-group">
            <div className="settings-label-row">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Sun size={13} style={{ color: 'var(--brass)' }} />
                日照方位角
              </span>
              <span className="settings-value-badge mono">
                {Math.round(sunAzimuth)}° {azimuthToDirectionZh(sunAzimuth)}
                {Math.round(sunAzimuth) !== 308 && (
                  <button
                    type="button"
                    className="settings-reset-link"
                    onClick={() => onSunAzimuthChange(308)}
                  >
                    重置
                  </button>
                )}
              </span>
            </div>
            <input
              type="range"
              className="brass-slider"
              min={0}
              max={360}
              step={4}
              value={sunAzimuth}
              style={{ '--slider-pct': sunPct } as CSSProperties}
              onChange={(e) => onSunAzimuthChange(parseFloat(e.target.value))}
            />
          </div>

          {/* Faction Territory Mask Opacity */}
          <div className="settings-group">
            <div className="settings-label-row">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Flag size={13} style={{ color: 'var(--brass)' }} />
                势力遮罩透明度
              </span>
              <span className="settings-value-badge mono">
                {Math.round(factionOpacity * 100)}%
                {Math.round(factionOpacity * 100) !== 68 && (
                  <button
                    type="button"
                    className="settings-reset-link"
                    onClick={() => onFactionOpacityChange(0.68)}
                  >
                    重置
                  </button>
                )}
              </span>
            </div>
            <input
              type="range"
              className="brass-slider"
              min={0.15}
              max={1.0}
              step={0.05}
              value={factionOpacity}
              style={{ '--slider-pct': factionOpacityPct } as CSSProperties}
              onChange={(e) => onFactionOpacityChange(parseFloat(e.target.value))}
            />
          </div>

          {/* Hex Grid Scale */}
          <div className="settings-group">
            <div className="settings-label-row">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Hexagon size={13} style={{ color: 'var(--brass)' }} />
                六角格尺度
              </span>
              <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                战术推演网格
              </span>
            </div>
            <div className="segmented-control" role="radiogroup" aria-label="六角格尺度">
              {HEX_SCALE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={hexScale === opt.value}
                  className={`segmented-btn${hexScale === opt.value ? ' active' : ''}`}
                  onClick={() => onHexScaleChange(opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Render Quality Mode */}
          <div className="settings-group">
            <div className="settings-label-row">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Gauge size={13} style={{ color: 'var(--brass)' }} />
                渲染质量
              </span>
              <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                {qualityMode === 'high' ? '原生高清 · 抗锯齿细节' : '流畅优先 · 动态分辨率'}
              </span>
            </div>
            <div
              className="segmented-control two-col"
              role="radiogroup"
              aria-label="渲染质量"
            >
              {QUALITY_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={qualityMode === opt.value}
                  className={`segmented-btn${qualityMode === opt.value ? ' active' : ''}`}
                  onClick={() => onQualityModeChange(opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="hud-divider-h" />

          {/* Controls Cheat-sheet */}
          <div className="settings-group">
            <span style={{ fontSize: 11, color: 'var(--brass)', fontWeight: 600 }}>
              操控与快捷键
            </span>
            <div className="controls-cheatsheet">
              <div className="cheat-item">
                <span className="cheat-kbd">左键拖拽</span>
                <span>旋转地球</span>
              </div>
              <div className="cheat-item">
                <span className="cheat-kbd">滚轮缩放</span>
                <span>渐变为平面战场</span>
              </div>
              <div className="cheat-item">
                <span className="cheat-kbd">右键/Shift</span>
                <span>俯仰与航向</span>
              </div>
              <div className="cheat-item">
                <span className="cheat-kbd">WASD</span>
                <span>视角移动</span>
              </div>
              <div className="cheat-item">
                <span className="cheat-kbd">1-4</span>
                <span>切换视图</span>
              </div>
              <div className="cheat-item">
                <span className="cheat-kbd">C / F / P</span>
                <span>城池 / 势力 / 路线</span>
              </div>
              <div className="cheat-item">
                <span className="cheat-kbd">H / V / R</span>
                <span>六角 / 俯仰 / 指北</span>
              </div>
              <div className="cheat-item">
                <span className="cheat-kbd">左键点击</span>
                <span>侦察地貌</span>
              </div>
            </div>
          </div>
        </aside>
      )}
    </>
  );
});
