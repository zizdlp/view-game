import { memo } from 'react';
import {
  ArrowUpDown,
  Clock,
  Landmark,
  Mountain,
  Route as RouteIcon,
  Trash2,
  Waves,
  Waypoints,
  X,
} from 'lucide-react';
import { formatLonLat } from '../engine/geo';
import type { ComputedRoute, RouteEndpoint } from '../types/route';

export interface RoutePlannerState {
  active: boolean;
  start: RouteEndpoint | null;
  end: RouteEndpoint | null;
  routes: ComputedRoute[];
  selectedRouteId: string | null;
}

interface RoutePanelProps {
  state: RoutePlannerState;
  hiddenByAtlas: boolean;
  onSelectRoute: (routeId: string) => void;
  onSwapEndpoints: () => void;
  onClear: () => void;
  onClose: () => void;
}

function formatDistanceKm(km: number): string {
  if (km < 10) return `${km.toFixed(1)} km`;
  return `${Math.round(km).toLocaleString('en-US')} km`;
}

export const RoutePanel = memo(function RoutePanel({
  state,
  hiddenByAtlas,
  onSelectRoute,
  onSwapEndpoints,
  onClear,
  onClose,
}: RoutePanelProps) {
  const shouldShow =
    !hiddenByAtlas &&
    (state.active ||
      state.routes.length > 0 ||
      state.start !== null ||
      state.end !== null);

  if (!shouldShow) return null;

  const canSwap = Boolean(state.start && state.end);
  const canClear = Boolean(
    state.start || state.end || state.routes.length > 0
  );

  return (
    <aside
      className="route-panel hud-glass-strong hud-interactive"
      aria-label="两点多路线战略规划面板"
    >
      {/* Header */}
      <div className="route-panel-header">
        <div className="route-panel-title">
          <Waypoints size={14} />
          <span>战略路线规划</span>
          {state.active && <span className="route-mode-pill">选点中</span>}
        </div>
        <div className="route-header-actions">
          <button
            type="button"
            className="route-mini-action"
            onClick={onClear}
            disabled={!canClear}
            title="清空当前起点、终点与路线"
          >
            <Trash2 size={11} />
            <span>清空</span>
          </button>
          <button
            type="button"
            className="inspector-close-btn"
            onClick={onClose}
            title="关闭路线规划 (P)"
            aria-label="关闭路线规划"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {/* Start A & End B Endpoints + Swap Button */}
      <div className="route-endpoints-box">
        <div className="route-endpoints-col">
          <div
            className={`route-endpoint-row${!state.start ? ' waiting' : ''}`}
          >
            <span className="route-dot-a">A</span>
            <div className="route-endpoint-text">
              {state.start ? (
                <>
                  <span className="route-endpoint-label">
                    {state.start.label}
                  </span>
                  <span className="route-endpoint-coords mono">
                    {formatLonLat(state.start.lat, state.start.lon)}
                  </span>
                </>
              ) : (
                <span className="route-endpoint-placeholder">
                  在地图或名城上点选起点 A
                </span>
              )}
            </div>
          </div>

          <div
            className={`route-endpoint-row${
              state.start && !state.end ? ' waiting' : ''
            }`}
          >
            <span className="route-dot-b">B</span>
            <div className="route-endpoint-text">
              {state.end ? (
                <>
                  <span className="route-endpoint-label">
                    {state.end.label}
                  </span>
                  <span className="route-endpoint-coords mono">
                    {formatLonLat(state.end.lat, state.end.lon)}
                  </span>
                </>
              ) : (
                <span className="route-endpoint-placeholder">
                  {state.start
                    ? '再点选终点 B 生成多条可选路线'
                    : '等待选定终点 B'}
                </span>
              )}
            </div>
          </div>
        </div>

        <button
          type="button"
          className="route-swap-btn"
          onClick={onSwapEndpoints}
          disabled={!canSwap}
          title="互换起点 A 与终点 B"
          aria-label="互换起点与终点"
        >
          <ArrowUpDown size={14} />
        </button>
      </div>

      {/* Computed Multi-Route Choice Cards */}
      <div className="route-cards-list">
        {state.routes.length > 0 ? (
          state.routes.map((route, idx) => {
            const selected = state.selectedRouteId === route.id;
            return (
              <button
                key={route.id}
                type="button"
                className={`route-card${selected ? ' selected' : ''}`}
                aria-pressed={selected}
                onClick={() => onSelectRoute(route.id)}
              >
                <span
                  className="route-card-accent"
                  style={{ backgroundColor: route.colorHex }}
                  aria-hidden="true"
                />

                <div className="route-card-top">
                  <div className="route-card-name-group">
                    <span className="route-card-name">
                      路线 {idx + 1} · {route.nameZh}
                    </span>
                    <span
                      className="route-card-badge"
                      style={{
                        color: route.colorHex,
                        backgroundColor: `${route.colorHex}22`,
                        borderColor: `${route.colorHex}66`,
                      }}
                    >
                      {route.badgeZh}
                    </span>
                  </div>
                  {selected && (
                    <span className="route-card-selected-tag">● 已选</span>
                  )}
                </div>

                <div className="route-card-metrics mono">
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                    <RouteIcon size={11} style={{ color: route.colorHex }} />
                    <strong>{formatDistanceKm(route.distanceKm)}</strong>
                  </span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                    <Clock size={11} style={{ color: 'var(--brass)' }} />
                    约 <strong>{Math.max(1, Math.round(route.marchDays))}</strong> 天
                  </span>
                  {route.seaRatio >= 0.2 ? (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                      <Waves size={11} style={{ color: 'var(--accent-cyan)' }} />
                      水路 <strong>{Math.round(route.seaRatio * 100)}%</strong>
                    </span>
                  ) : (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                      <Mountain size={11} style={{ color: 'var(--text-secondary)' }} />
                      最高 <strong>{Math.round(route.maxElevMeters).toLocaleString('en-US')}m</strong>
                    </span>
                  )}
                </div>

                {route.passesZh.length > 0 && (
                  <div className="route-passes-row">
                    {route.passesZh.map((passName) => (
                      <span key={passName} className="route-pass-chip">
                        <Landmark size={9.5} />
                        {passName}
                      </span>
                    ))}
                  </div>
                )}

                <p className="route-card-summary">{route.summaryZh}</p>
              </button>
            );
          })
        ) : (
          <div className="route-empty-guide">
            {!state.start ? (
              <>
                点击地球表面任意位置、3D 城池或城名牌设下<strong>起点 A</strong>，
                <br />
                系统将依据真实山川海拔与海洋推演 2–3 条差异化行军与海运路线。
              </>
            ) : !state.end ? (
              <>
                已锁定起点 <strong>{state.start.label}</strong>，
                <br />
                请继续点选另一座城池或任意坐标作为<strong>终点 B</strong>。
              </>
            ) : (
              <>未能生成有效连接路线，请尝试调整起终点位置。</>
            )}
          </div>
        )}
      </div>

      {state.routes.length > 0 && (
        <div className="atlas-footer">
          <span>点卡片或 3D 路线切换</span>
          <span>再点地图重选起点</span>
        </div>
      )}
    </aside>
  );
});
