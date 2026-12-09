import { useCallback, useEffect, useRef, useState } from 'react';
import { Compass, RotateCcw } from 'lucide-react';
import { EarthScene } from './engine/EarthScene';
import { TopBar } from './components/TopBar';
import type { QualityMode } from './components/TopBar';
import { BottomDock } from './components/BottomDock';
import { Minimap } from './components/Minimap';
import { InspectorPanel } from './components/InspectorPanel';
import { CityInspector } from './components/CityInspector';
import { CityAtlasDrawer } from './components/CityAtlasDrawer';
import { RoutePanel } from './components/RoutePanel';
import type { RoutePlannerState } from './components/RoutePanel';
import { MapLabelsOverlay } from './components/MapLabelsOverlay';
import type { MapLabelsOverlayHandle } from './components/MapLabelsOverlay';
import type { CityType, HistoricalCity } from './types/city';
import type {
  EarthLandmark,
  EngineTelemetry,
  HexGridScale,
  MapMode,
  ReconPin,
  TerrainInfo,
  TheaterPreset,
} from './types/terrain';

export default function App() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<EarthScene | null>(null);
  const labelsRef = useRef<MapLabelsOverlayHandle | null>(null);

  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retrySeed, setRetrySeed] = useState(0);

  const [mapMode, setMapMode] = useState<MapMode>('natural');
  const [reliefMultiplier, setReliefMultiplier] = useState(1.0);
  const [sunAzimuth, setSunAzimuth] = useState(308);
  const [showHex, setShowHex] = useState(false);
  const [showCities, setShowCities] = useState(true);
  const [showFactions, setShowFactions] = useState(true);
  const [factionOpacity, setFactionOpacity] = useState(0.68);
  const [highlightedFactionId, setHighlightedFactionId] = useState<string | null>(
    null
  );
  const [cityTypeFilter, setCityTypeFilter] = useState<CityType | 'all'>('all');
  const [atlasOpen, setAtlasOpen] = useState(false);
  const [hexScale, setHexScale] = useState<HexGridScale>('auto');
  const [qualityMode, setQualityMode] = useState<QualityMode>('high');
  const [showLandmarks, setShowLandmarks] = useState(true);
  const [showPasses, setShowPasses] = useState(true);
  const [activeTheaterId, setActiveTheaterId] = useState<string | null>('global');

  const [hoverTerrain, setHoverTerrain] = useState<TerrainInfo | null>(null);
  const [selectedTerrain, setSelectedTerrain] = useState<TerrainInfo | null>(null);
  const [hoveredCity, setHoveredCity] = useState<HistoricalCity | null>(null);
  const [selectedCity, setSelectedCity] = useState<HistoricalCity | null>(null);
  const [routeState, setRouteState] = useState<RoutePlannerState>({
    active: false,
    start: null,
    end: null,
    routes: [],
    selectedRouteId: null,
  });
  const routeStateRef = useRef<RoutePlannerState>(routeState);
  routeStateRef.current = routeState;
  const [telemetry, setTelemetry] = useState<EngineTelemetry | null>(null);
  const [reconPins, setReconPins] = useState<ReconPin[]>([]);

  // Mount & initialize 3D EarthScene engine
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let cancelled = false;
    setLoaded(false);
    setLoadError(null);

    let scene: EarthScene | null = null;
    try {
      scene = new EarthScene(container, {
        onLoaded: () => {
          if (!cancelled) {
            setLoaded(true);
            setLoadError(null);
          }
        },
        onLoadError: (msg) => {
          if (!cancelled) {
            setLoadError(msg);
          }
        },
        onHoverTerrain: (info) => {
          if (!cancelled) {
            setHoverTerrain(info);
          }
        },
        onSelectTerrain: (info) => {
          if (!cancelled) {
            setSelectedTerrain(info);
            if (info) {
              setSelectedCity(null);
            }
          }
        },
        onHoverCity: (city) => {
          if (!cancelled) {
            setHoveredCity(city);
          }
        },
        onSelectCity: (city) => {
          if (!cancelled) {
            setSelectedCity(city);
            if (city) {
              setSelectedTerrain(null);
            }
          }
        },
        onRouteStateChange: (nextRouteState) => {
          if (!cancelled) {
            setRouteState(nextRouteState);
          }
        },
        onTelemetry: (t) => {
          if (!cancelled) {
            setTelemetry(t);
          }
        },
        onProjectLabels: (landmarks, pins, cities, factions) => {
          if (!cancelled) {
            labelsRef.current?.updatePositions(landmarks, pins, cities, factions);
          }
        },
      });

      sceneRef.current = scene;

      scene.init().catch((err: unknown) => {
        if (!cancelled) {
          setLoadError(
            err instanceof Error ? err.message : '无法初始化 WebGL 3D 地形引擎'
          );
        }
      });
    } catch (err: unknown) {
      setLoadError(
        err instanceof Error ? err.message : '无法创建 WebGL 渲染上下文'
      );
    }

    return () => {
      cancelled = true;
      sceneRef.current = null;
      scene?.dispose();
    };
  }, [retrySeed]);

  // Keep engine state synchronized with React controls
  useEffect(() => {
    sceneRef.current?.setMapMode(mapMode);
  }, [mapMode, loaded]);

  useEffect(() => {
    sceneRef.current?.setReliefMultiplier(reliefMultiplier);
  }, [reliefMultiplier, loaded]);

  useEffect(() => {
    sceneRef.current?.setSunAzimuth(sunAzimuth);
  }, [sunAzimuth, loaded]);

  useEffect(() => {
    sceneRef.current?.setShowHex(showHex);
  }, [showHex, loaded]);

  useEffect(() => {
    sceneRef.current?.setShowCities(showCities);
  }, [showCities, loaded]);

  useEffect(() => {
    sceneRef.current?.setShowFactions(showFactions);
  }, [showFactions, loaded]);

  useEffect(() => {
    sceneRef.current?.setFactionOpacity(factionOpacity);
  }, [factionOpacity, loaded]);

  useEffect(() => {
    sceneRef.current?.setHighlightedFactionId(highlightedFactionId);
  }, [highlightedFactionId, loaded]);

  useEffect(() => {
    sceneRef.current?.setCityTypeFilter(cityTypeFilter);
  }, [cityTypeFilter, loaded]);

  useEffect(() => {
    sceneRef.current?.setHexScale(hexScale);
  }, [hexScale, loaded]);

  useEffect(() => {
    sceneRef.current?.setQualityMode(qualityMode);
  }, [qualityMode, loaded]);

  useEffect(() => {
    sceneRef.current?.setShowLandmarks(showLandmarks);
  }, [showLandmarks, loaded]);

  useEffect(() => {
    sceneRef.current?.setShowPasses(showPasses);
  }, [showPasses, loaded]);

  useEffect(() => {
    sceneRef.current?.setReconPins(reconPins);
  }, [reconPins, loaded]);

  // Global keyboard shortcuts (1-4, H, C, V, R, Escape)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      switch (e.key) {
        case '1':
          setMapMode('natural');
          break;
        case '2':
          setMapMode('biome');
          break;
        case '3':
          setMapMode('passability');
          break;
        case '4':
          setMapMode('elevation');
          break;
        case 'h':
        case 'H':
          setShowHex((v) => !v);
          break;
        case 'c':
        case 'C':
          setShowCities((v) => !v);
          break;
        case 'f':
        case 'F':
          setShowFactions((v) => !v);
          break;
        case 'p':
        case 'P': {
          const next = !routeStateRef.current.active;
          if (next) setAtlasOpen(false);
          sceneRef.current?.setRouteMode(next);
          break;
        }
        case 'v':
        case 'V':
          sceneRef.current?.togglePitchPreset();
          break;
        case 'r':
        case 'R':
          sceneRef.current?.resetNorth();
          break;
        case 'Escape':
          setSelectedTerrain(null);
          setSelectedCity(null);
          setHighlightedFactionId(null);
          sceneRef.current?.clearSelection();
          sceneRef.current?.selectCity(null);
          if (routeStateRef.current.active) {
            sceneRef.current?.setRouteMode(false);
          }
          break;
        default:
          break;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const handleSelectTheater = useCallback((preset: TheaterPreset) => {
    setActiveTheaterId(preset.id);
    sceneRef.current?.flyTo({
      lat: preset.lat,
      lon: preset.lon,
      altitude: preset.altitude,
      pitchDeg: preset.pitchDeg,
      yawDeg: preset.yawDeg,
    });
  }, []);

  const handleSelectLandmark = useCallback((lm: EarthLandmark) => {
    setActiveTheaterId(null);
    setSelectedCity(null);
    sceneRef.current?.selectCity(null);
    sceneRef.current?.flyTo({
      lat: lm.lat,
      lon: lm.lon,
      altitude: lm.focusAlt,
      pitchDeg: lm.focusPitchDeg,
      yawDeg: lm.focusYawDeg,
    });
    sceneRef.current?.selectAtLatLon(lm.lat, lm.lon);
  }, []);

  const handleFlyToCityById = useCallback((cityId: string) => {
    setActiveTheaterId(null);
    setShowCities(true);
    sceneRef.current?.setShowCities(true);
    sceneRef.current?.flyToCity(cityId);
  }, []);

  const handleClickCityLabel = useCallback(
    (cityId: string) => {
      const rs = routeStateRef.current;
      if (rs.active) {
        const slot: 'start' | 'end' =
          !rs.start || (rs.start && rs.end) ? 'start' : 'end';
        setSelectedCity(null);
        sceneRef.current?.selectCity(null);
        sceneRef.current?.setRoutePointFromCity(slot, cityId);
        return;
      }
      handleFlyToCityById(cityId);
    },
    [handleFlyToCityById]
  );

  const handleSelectCityFromAtlas = useCallback(
    (city: HistoricalCity) => {
      const rs = routeStateRef.current;
      if (rs.active) {
        const slot: 'start' | 'end' =
          !rs.start || (rs.start && rs.end) ? 'start' : 'end';
        setSelectedCity(null);
        sceneRef.current?.selectCity(null);
        sceneRef.current?.setRoutePointFromCity(slot, city.id);
        if (slot === 'end') {
          setAtlasOpen(false);
        }
        return;
      }
      handleFlyToCityById(city.id);
    },
    [handleFlyToCityById]
  );

  const handleSetRoutePointFromCity = useCallback(
    (slot: 'start' | 'end', cityId: string) => {
      setAtlasOpen(false);
      setSelectedCity(null);
      sceneRef.current?.selectCity(null);
      sceneRef.current?.setRouteMode(true);
      sceneRef.current?.setRoutePointFromCity(slot, cityId);
    },
    []
  );

  const handleToggleRouteMode = useCallback(() => {
    const next = !routeStateRef.current.active;
    if (next) {
      setAtlasOpen(false);
    }
    sceneRef.current?.setRouteMode(next);
  }, []);

  const handleSelectRoute = useCallback((routeId: string) => {
    sceneRef.current?.selectRoute(routeId);
  }, []);

  const handleSwapRouteEndpoints = useCallback(() => {
    sceneRef.current?.swapRouteEndpoints();
  }, []);

  const handleClearRoutes = useCallback(() => {
    sceneRef.current?.clearRoutes();
  }, []);

  const handleCloseRoutePanel = useCallback(() => {
    sceneRef.current?.clearRoutes();
    sceneRef.current?.setRouteMode(false);
  }, []);

  const handleCloseCityInspector = useCallback(() => {
    setSelectedCity(null);
    sceneRef.current?.selectCity(null);
  }, []);

  const handleMinimapNavigate = useCallback((lat: number, lon: number) => {
    setActiveTheaterId(null);
    sceneRef.current?.flyTo({ lat, lon });
  }, []);

  const handleCloseInspector = useCallback(() => {
    setSelectedTerrain(null);
    sceneRef.current?.clearSelection();
  }, []);

  const handleAddReconPin = useCallback((terrain: TerrainInfo) => {
    setReconPins((prev) => {
      const idx = prev.length + 1;
      const baseName = terrain.nearestRegion
        ? /[关口峡走廊]$/.test(terrain.nearestRegion)
          ? `${terrain.nearestRegion}要塞`
          : `${terrain.nearestRegion}·关隘`
        : `${terrain.biomeNameZh}要冲`;
      const existingCount = prev.filter((p) =>
        p.name.startsWith(baseName)
      ).length;
      const name =
        existingCount > 0 ? `${baseName} #${existingCount + 1}` : baseName;

      const pin: ReconPin = {
        id: `recon_${Date.now()}_${idx}`,
        name,
        lat: terrain.lat,
        lon: terrain.lon,
        elevationMeters: terrain.elevationMeters,
        slopeDegrees: terrain.slopeDegrees,
        grade: terrain.chokepointGrade,
      };
      return [...prev, pin];
    });
  }, []);

  const handleRemoveReconPin = useCallback((id: string) => {
    setReconPins((prev) => prev.filter((p) => p.id !== id));
  }, []);

  const handleFlyToPin = useCallback((pin: ReconPin) => {
    setActiveTheaterId(null);
    setSelectedCity(null);
    sceneRef.current?.selectCity(null);
    sceneRef.current?.flyTo({
      lat: pin.lat,
      lon: pin.lon,
      altitude: 1.65,
      pitchDeg: 35,
    });
    sceneRef.current?.selectAtLatLon(pin.lat, pin.lon);
  }, []);

  const handleToggleHex = useCallback(() => {
    setShowHex((v) => !v);
  }, []);

  const handleToggleCities = useCallback(() => {
    setShowCities((v) => !v);
  }, []);

  const handleToggleFactions = useCallback(() => {
    setShowFactions((v) => !v);
  }, []);

  const handleFlyToFaction = useCallback((factionId: string) => {
    setActiveTheaterId(null);
    setShowFactions(true);
    setHighlightedFactionId(factionId);
    sceneRef.current?.setShowFactions(true);
    sceneRef.current?.flyToFaction(factionId);
  }, []);

  const handleToggleAtlas = useCallback(() => {
    setAtlasOpen((v) => !v);
  }, []);

  const handleCloseAtlas = useCallback(() => {
    setAtlasOpen(false);
  }, []);

  const handleToggleLandmarks = useCallback(() => {
    setShowLandmarks((v) => !v);
  }, []);

  const handleTogglePasses = useCallback(() => {
    setShowPasses((v) => !v);
  }, []);

  const handleTogglePitchPreset = useCallback(() => {
    sceneRef.current?.togglePitchPreset();
  }, []);

  const handleResetNorth = useCallback(() => {
    sceneRef.current?.resetNorth();
  }, []);

  const handleZoomIn = useCallback(() => {
    sceneRef.current?.zoomBy(0.72);
  }, []);

  const handleZoomOut = useCallback(() => {
    sceneRef.current?.zoomBy(1.38);
  }, []);

  return (
    <div className="app-shell">
      {/* Full-Bleed 3D Real-Earth WebGL Canvas */}
      <div ref={containerRef} className="earth-canvas-host" />

      {/* Subtle Framing Vignette */}
      <div className="viewport-vignette" aria-hidden="true" />

      {/* 60 FPS Imperative Map Labels, 1400 AD Cities, Factions & Pass Shields Overlay */}
      <MapLabelsOverlay
        ref={labelsRef}
        reconPins={reconPins}
        selectedCityId={selectedCity?.id ?? null}
        highlightedFactionId={highlightedFactionId}
        onSelectLandmark={handleSelectLandmark}
        onSelectPin={handleFlyToPin}
        onSelectCity={handleClickCityLabel}
      />

      {/* Grand-Strategy Obsidian & Brass HUD Layer */}
      <div className="hud-layer">
        <TopBar
          activeTheaterId={activeTheaterId}
          maxTileZoom={telemetry?.maxTileZoom ?? 3}
          activeLoads={telemetry?.activeLoads ?? 0}
          fps={telemetry ? Math.round(telemetry.fps) : 60}
          visibleTiles={telemetry?.visibleTiles ?? 0}
          cachedTiles={telemetry?.cachedTiles ?? 0}
          reliefMultiplier={reliefMultiplier}
          sunAzimuth={sunAzimuth}
          factionOpacity={factionOpacity}
          hexScale={hexScale}
          qualityMode={qualityMode}
          atlasOpen={atlasOpen}
          hasActiveCityFilter={cityTypeFilter !== 'all'}
          onToggleAtlas={handleToggleAtlas}
          onSelectTheater={handleSelectTheater}
          onReliefChange={setReliefMultiplier}
          onSunAzimuthChange={setSunAzimuth}
          onFactionOpacityChange={setFactionOpacity}
          onHexScaleChange={setHexScale}
          onQualityModeChange={setQualityMode}
        />

        <CityAtlasDrawer
          open={atlasOpen}
          selectedCityId={selectedCity?.id ?? null}
          cityTypeFilter={cityTypeFilter}
          showFactions={showFactions}
          highlightedFactionId={highlightedFactionId}
          onCityTypeFilterChange={setCityTypeFilter}
          onSelectCity={handleSelectCityFromAtlas}
          onHighlightFaction={setHighlightedFactionId}
          onFlyToFaction={handleFlyToFaction}
          onToggleFactions={handleToggleFactions}
          onClose={handleCloseAtlas}
        />

        <RoutePanel
          state={routeState}
          hiddenByAtlas={atlasOpen}
          onSelectRoute={handleSelectRoute}
          onSwapEndpoints={handleSwapRouteEndpoints}
          onClear={handleClearRoutes}
          onClose={handleCloseRoutePanel}
        />

        <Minimap
          mapMode={mapMode}
          telemetry={telemetry}
          reconPins={reconPins}
          selectedTerrain={selectedTerrain}
          onNavigate={handleMinimapNavigate}
        />

        <BottomDock
          mapMode={mapMode}
          showHex={showHex}
          showCities={showCities}
          showFactions={showFactions}
          routeMode={routeState.active}
          hasRoutes={routeState.routes.length > 0}
          showLandmarks={showLandmarks}
          showPasses={showPasses}
          hoverTerrain={hoverTerrain}
          hoveredCity={hoveredCity}
          telemetry={telemetry}
          onMapModeChange={setMapMode}
          onToggleHex={handleToggleHex}
          onToggleCities={handleToggleCities}
          onToggleFactions={handleToggleFactions}
          onToggleRouteMode={handleToggleRouteMode}
          onToggleLandmarks={handleToggleLandmarks}
          onTogglePasses={handleTogglePasses}
          onTogglePitchPreset={handleTogglePitchPreset}
          onResetNorth={handleResetNorth}
          onZoomIn={handleZoomIn}
          onZoomOut={handleZoomOut}
        />

        {selectedCity ? (
          <CityInspector
            city={selectedCity}
            onClose={handleCloseCityInspector}
            onInspectCloseUp={handleFlyToCityById}
            onSetRoutePoint={handleSetRoutePointFromCity}
          />
        ) : (
          <InspectorPanel
            terrain={selectedTerrain}
            reconPins={reconPins}
            onClose={handleCloseInspector}
            onAddPin={handleAddReconPin}
            onRemovePin={handleRemoveReconPin}
            onFlyToPin={handleFlyToPin}
          />
        )}
      </div>

      {/* Smooth Cartographic Loading Curtain */}
      <div
        className={`loading-overlay${loaded || loadError ? ' hidden' : ''}`}
        aria-live="polite"
      >
        <div className="loading-crest" aria-hidden="true">
          <div className="loading-ring" />
          <Compass size={26} style={{ color: 'var(--brass-bright)' }} />
        </div>
        <div className="loading-title">山河纪</div>
        <div className="loading-sub">
          TERRA STRATEGIA · 正在加载 1400 年真实地球 3D 高程、地貌与名城…
        </div>
      </div>

      {/* Graceful Error Overlay if WebGL / Base Assets Fail */}
      {loadError && (
        <div className="error-overlay" role="alert">
          <div className="error-card hud-glass-strong">
            <h2>地形引擎初始化失败</h2>
            <p>{loadError}</p>
            <button
              type="button"
              className="pin-action-btn"
              onClick={() => setRetrySeed((s) => s + 1)}
            >
              <RotateCcw size={14} />
              <span>重新加载地球引擎</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
