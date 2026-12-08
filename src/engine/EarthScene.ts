import * as THREE from 'three';
import { EARTH_LANDMARKS } from '../data/landmarks';
import type {
  EarthLandmark,
  EngineTelemetry,
  HexGridScale,
  MapMode,
  ReconPin,
  TerrainInfo,
} from '../types/terrain';
import {
  clamp,
  EARTH_CIRCUMFERENCE_M,
  elevationToWorldY,
  HALF_WORLD,
  lerp,
  lonLatToWorldXZ,
  metersPerWorldUnitAtLat,
  PLAYABLE_V_MAX,
  PLAYABLE_V_MIN,
  WORLD_SIZE,
  worldXZToLonLat,
  worldXZToMercatorUV,
  wrapUnit,
  wrapWorldX,
} from './geo';
import { QuadtreeTerrain } from './QuadtreeTerrain';
import { TerrainDataStore } from './TerrainDataStore';
import type { TerrainRenderSettings } from './terrainShader';

export interface ProjectedLabel {
  id: string;
  x: number;
  y: number;
  visible: boolean;
  opacity: number;
}

export interface EarthSceneCallbacks {
  onLoaded?: () => void;
  onLoadError?: (msg: string) => void;
  onHoverTerrain?: (info: TerrainInfo | null) => void;
  onSelectTerrain?: (info: TerrainInfo | null) => void;
  onTelemetry?: (telemetry: EngineTelemetry) => void;
  onProjectLabels?: (landmarks: ProjectedLabel[], pins: ProjectedLabel[]) => void;
}

// Camera & world bounds
const MIN_ALT = 0.065;
const MAX_ALT = 145.0;
const MIN_PITCH_DEG = 22.0;
const MAX_PITCH_DEG = 86.0;
const CAMERA_FOV_DEG = 45.0;
const CAMERA_FOV_RAD = (CAMERA_FOV_DEG * Math.PI) / 180;
const TAN_HALF_FOV = Math.tan(CAMERA_FOV_RAD * 0.5);

const PLAYABLE_Z_MIN = PLAYABLE_V_MIN * WORLD_SIZE - HALF_WORLD;
const PLAYABLE_Z_MAX = PLAYABLE_V_MAX * WORLD_SIZE - HALF_WORLD;
const PICK_V_MIN = PLAYABLE_V_MIN - 0.05;
const PICK_V_MAX = PLAYABLE_V_MAX + 0.05;
const REF_METERS_PER_WORLD_UNIT = (EARTH_CIRCUMFERENCE_M * 0.82) / WORLD_SIZE;

// Screen-space label de-overlap & HUD safe zones (px)
const LABEL_DEOVERLAP_DX = 112;
const LABEL_DEOVERLAP_DY = 30;
const HUD_TOP_CULL_Y = 64;
const HUD_TOP_FADE_Y = 82;
const HUD_BOTTOM_CULL_MARGIN = 92;
const HUD_BOTTOM_FADE_MARGIN = 112;
const HUD_MINIMAP_CULL_X = 256;
const HUD_MINIMAP_FADE_X = 276;
const HUD_MINIMAP_CULL_MARGIN = 248;
const HUD_MINIMAP_FADE_MARGIN = 266;

// Initial dramatic sunlit East-Asia / Eurasian overview
const INITIAL_LAT = 33.5;
const INITIAL_LON = 103.5;
const INITIAL_ALT = 22.0;
const INITIAL_PITCH_DEG = 45.0;
const INITIAL_YAW_DEG = -6.0;

// Timing & interaction tuning
const FLY_DURATION_SEC = 0.9;
const CLICK_MAX_DRAG_PX = 5;
const HOVER_INTERVAL_MS = 45;
const TELEMETRY_INTERVAL_MS = 100;
const RAYMARCH_STEPS = 28;
const RAYMARCH_REFINE_STEPS = 6;

interface LandmarkCacheEntry {
  landmark: EarthLandmark;
  canonicalX: number;
  canonicalZ: number;
  u: number;
  v: number;
  isPass: boolean;
  priority: number;
}

interface LabelCandidate {
  index: number;
  priority: number;
  score: number;
}

interface ScreenBox {
  x: number;
  y: number;
}

interface ReconBeaconEntry {
  pin: ReconPin;
  canonicalX: number;
  canonicalZ: number;
  u: number;
  v: number;
  group: THREE.Group;
  diamond: THREE.Mesh;
  pulseRing: THREE.Mesh;
  phase: number;
  lastScale: number;
}

interface FlyAnimation {
  elapsed: number;
  duration: number;
  startX: number;
  endX: number;
  startZ: number;
  endZ: number;
  startLogAlt: number;
  endLogAlt: number;
  arcLogBoost: number;
  startPitch: number;
  endPitch: number;
  startYaw: number;
  endYaw: number;
}

type DragMode = 'none' | 'pan' | 'orbit';

function nearestWrappedX(canonicalX: number, referenceX: number): number {
  let dx = canonicalX - referenceX;
  while (dx > HALF_WORLD) dx -= WORLD_SIZE;
  while (dx < -HALF_WORLD) dx += WORLD_SIZE;
  return referenceX + dx;
}

function shortestWrapDeltaX(fromX: number, toX: number): number {
  let dx = wrapWorldX(toX) - wrapWorldX(fromX);
  if (dx > HALF_WORLD) dx -= WORLD_SIZE;
  if (dx < -HALF_WORLD) dx += WORLD_SIZE;
  return dx;
}

function normalizeAngleDeg(deg: number): number {
  let a = ((deg + 180) % 360 + 360) % 360 - 180;
  if (a === -180) a = 180;
  return a;
}

function shortestAngleDeltaDeg(fromDeg: number, toDeg: number): number {
  return ((((toDeg - fromDeg + 180) % 360) + 360) % 360) - 180;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge0 === edge1) return x < edge0 ? 0 : 1;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return target.isContentEditable;
}

/**
 * Steeper-exponent adaptive vertical relief curve:
 * - Canyon / 关隘 zoom (alt=0.08–0.95): ~1.4×–2.5× natural sculptural valleys (zero vertical spikes)
 * - Regional theater (alt=4.8–22): ~6×–12.5× readable mountain chains & corridors
 * - Planetary orbit (alt=118–140): ~24.5×–26× unmistakable heroic Himalayas & Andes
 */
function computeSceneHeightScale(cameraAltitude: number, userReliefMultiplier: number): number {
  const minAlt = 0.08;
  const maxAlt = 140.0;
  const logMin = Math.log2(minAlt);
  const logMax = Math.log2(maxAlt);
  const t = clamp(
    (Math.log2(Math.max(cameraAltitude, minAlt)) - logMin) / (logMax - logMin),
    0,
    1
  );
  const exaggeration = lerp(1.4, 26.0, Math.pow(t, 2.8));
  return (exaggeration * userReliefMultiplier) / REF_METERS_PER_WORLD_UNIT;
}

function getLandmarkPriority(category: EarthLandmark['category']): number {
  if (category === 'pass' || category === 'strait') return 3;
  if (category === 'mountain') return 2;
  return 1;
}

export class EarthScene {
  private readonly container: HTMLElement;
  private readonly callbacks: EarthSceneCallbacks;

  // Three.js core
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private renderer: THREE.WebGLRenderer | null = null;
  private readonly sunLight: THREE.DirectionalLight;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly bgColor = new THREE.Color(0x1f3954);
  private readonly fogLowNatural = new THREE.Color(0x7497b3);
  private readonly fogMidNatural = new THREE.Color(0x2a4866);
  private readonly fogHighNatural = new THREE.Color(0x0c1929);
  private readonly fogLowOverlay = new THREE.Color(0x25384b);
  private readonly fogHighOverlay = new THREE.Color(0x0b1521);

  // Terrain engine
  private store: TerrainDataStore | null = null;
  private quadtree: QuadtreeTerrain | null = null;

  // Render settings & user controls state
  private mapMode: MapMode = 'natural';
  private reliefMultiplier = 1.0;
  private sunAzimuthDeg = 315;
  private showHex = false;
  private hexScale: HexGridScale = 'auto';
  private showLandmarks = true;
  private showPasses = true;

  private readonly renderSettings: TerrainRenderSettings;

  // Camera state (damped goal -> current)
  private currX: number;
  private currZ: number;
  private currTargetY = 0;
  private currAlt = INITIAL_ALT;
  private currPitchDeg = INITIAL_PITCH_DEG;
  private currYawDeg = INITIAL_YAW_DEG;

  private goalX: number;
  private goalZ: number;
  private goalAlt = INITIAL_ALT;
  private goalPitchDeg = INITIAL_PITCH_DEG;
  private goalYawDeg = INITIAL_YAW_DEG;

  private currentHeightScale = computeSceneHeightScale(INITIAL_ALT, 1.0);
  private flyAnim: FlyAnimation | null = null;

  // Viewport & animation loop
  private viewportWidth = 1;
  private viewportHeight = 1;
  private resizeObserver: ResizeObserver | null = null;
  private rafId: number | null = null;
  private startPerfMs = 0;
  private lastFrameMs = 0;
  private fpsSmoothed = 60;
  private lastTelemetryMs = -TELEMETRY_INTERVAL_MS;
  private lastTileStats = { visibleTiles: 0, maxTileZoom: 3 };
  private initialized = false;
  private disposed = false;

  // Input state
  private dragMode: DragMode = 'none';
  private activePointerId: number | null = null;
  private pointerDownX = 0;
  private pointerDownY = 0;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private maxDragDistSq = 0;
  private pointerInside = false;
  private pointerClientX = 0;
  private pointerClientY = 0;
  private hoverDirty = false;
  private lastHoverSampleMs = 0;
  private readonly keysDown = new Set<string>();

  // Hover & selection state (canonical wrapped X in [-HALF_WORLD, HALF_WORLD])
  private hoverCanonicalXZ: { x: number; z: number } | null = null;
  private selectedCanonicalXZ: { x: number; z: number } | null = null;
  private selectedLastDemZoom = -1;

  // 3D Recon Pass Beacons
  private readonly beaconGroup = new THREE.Group();
  private reconPins: ReconPin[] = [];
  private beaconEntries: ReconBeaconEntry[] = [];
  private readonly beaconRingGeo: THREE.RingGeometry;
  private readonly beaconPulseGeo: THREE.RingGeometry;
  private readonly beaconPillarGeo: THREE.CylinderGeometry;
  private readonly beaconDiamondGeo: THREE.OctahedronGeometry;
  private readonly beaconRingMat: THREE.MeshBasicMaterial;
  private readonly beaconPulseMat: THREE.MeshBasicMaterial;
  private readonly beaconPillarMat: THREE.MeshBasicMaterial;
  private readonly beaconDiamondMatS: THREE.MeshStandardMaterial;
  private readonly beaconDiamondMatA: THREE.MeshStandardMaterial;
  private readonly beaconDiamondMatDefault: THREE.MeshStandardMaterial;

  // Precomputed landmarks & reusable projection buffers
  private readonly landmarkEntries: LandmarkCacheEntry[];
  private readonly projectedLandmarks: ProjectedLabel[];
  private projectedPins: ProjectedLabel[] = [];
  private readonly placedLabelBoxes: ScreenBox[] = [];
  private readonly landmarkCandidates: LabelCandidate[] = [];

  // Reusable math scratchpad (zero GC pressure in hot loop)
  private readonly raycaster = new THREE.Raycaster();
  private readonly tmpNdc = new THREE.Vector2();
  private readonly tmpVec3 = new THREE.Vector3();
  private readonly tmpCamForward = new THREE.Vector3();
  private readonly tmpToPoint = new THREE.Vector3();

  constructor(container: HTMLElement, callbacks: EarthSceneCallbacks) {
    this.container = container;
    this.callbacks = callbacks;

    const initialXZ = lonLatToWorldXZ(INITIAL_LON, INITIAL_LAT);
    this.currX = wrapWorldX(initialXZ.x);
    this.currZ = clamp(initialXZ.z, PLAYABLE_Z_MIN, PLAYABLE_Z_MAX);
    this.goalX = this.currX;
    this.goalZ = this.currZ;

    this.scene = new THREE.Scene();
    this.scene.background = this.bgColor;

    this.viewportWidth = Math.max(1, container.clientWidth || window.innerWidth || 1280);
    this.viewportHeight = Math.max(1, container.clientHeight || window.innerHeight || 720);

    this.camera = new THREE.PerspectiveCamera(
      CAMERA_FOV_DEG,
      this.viewportWidth / this.viewportHeight,
      0.1,
      500
    );

    // Subtle lights for 3D recon beacon crystals
    this.hemiLight = new THREE.HemisphereLight(0xdce8f7, 0x3b4859, 0.75);
    this.sunLight = new THREE.DirectionalLight(0xfff4df, 1.35);
    this.scene.add(this.hemiLight);
    this.scene.add(this.sunLight);

    this.beaconGroup.name = 'recon-beacons';
    this.beaconGroup.frustumCulled = false;
    this.scene.add(this.beaconGroup);

    // Shared beacon geometries & materials (elevated clearance to stand proudly above rugged passes)
    this.beaconRingGeo = new THREE.RingGeometry(0.2, 0.28, 24);
    this.beaconRingGeo.rotateX(-Math.PI * 0.5);
    this.beaconPulseGeo = new THREE.RingGeometry(0.3, 0.35, 24);
    this.beaconPulseGeo.rotateX(-Math.PI * 0.5);
    this.beaconPillarGeo = new THREE.CylinderGeometry(0.022, 0.048, 1.65, 10, 1, true);
    this.beaconPillarGeo.translate(0, 0.825, 0);
    this.beaconDiamondGeo = new THREE.OctahedronGeometry(0.19, 0);
    this.beaconDiamondGeo.scale(0.88, 1.5, 0.88);

    this.beaconRingMat = new THREE.MeshBasicMaterial({
      color: 0xf2c567,
      transparent: true,
      opacity: 0.88,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.beaconPulseMat = new THREE.MeshBasicMaterial({
      color: 0xffe29a,
      transparent: true,
      opacity: 0.5,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.beaconPillarMat = new THREE.MeshBasicMaterial({
      color: 0xf9d57e,
      transparent: true,
      opacity: 0.88,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.beaconDiamondMatS = new THREE.MeshStandardMaterial({
      color: 0xffe07d,
      emissive: 0xd49424,
      emissiveIntensity: 0.55,
      metalness: 0.65,
      roughness: 0.2,
    });
    this.beaconDiamondMatA = new THREE.MeshStandardMaterial({
      color: 0xf5be62,
      emissive: 0xb8741c,
      emissiveIntensity: 0.45,
      metalness: 0.55,
      roughness: 0.28,
    });
    this.beaconDiamondMatDefault = new THREE.MeshStandardMaterial({
      color: 0xe3ca8e,
      emissive: 0x8f7438,
      emissiveIntensity: 0.38,
      metalness: 0.45,
      roughness: 0.35,
    });

    this.renderSettings = {
      mapMode: this.mapMode,
      showHex: this.showHex,
      hexSpacingWorld: this.computeHexSpacingWorld(this.currAlt),
      sunDir: new THREE.Vector3(),
      hoverWorldXZ: new THREE.Vector2(),
      selectedWorldXZ: new THREE.Vector2(),
      hasHover: false,
      hasSelected: false,
      cameraPos: new THREE.Vector3(),
      fogColor: this.bgColor.clone(),
    };
    this.updateSunDirection();
    this.updateAtmosphereColors();

    // Precompute landmark spatial coordinates & output projection buffer
    this.landmarkEntries = EARTH_LANDMARKS.map((landmark) => {
      const xz = lonLatToWorldXZ(landmark.lon, landmark.lat);
      const canonicalX = wrapWorldX(xz.x);
      const canonicalZ = clamp(xz.z, PLAYABLE_Z_MIN, PLAYABLE_Z_MAX);
      const uv = worldXZToMercatorUV(canonicalX, canonicalZ);
      return {
        landmark,
        canonicalX,
        canonicalZ,
        u: uv.u,
        v: uv.v,
        isPass: landmark.category === 'pass' || landmark.category === 'strait',
        priority: getLandmarkPriority(landmark.category),
      };
    });

    this.projectedLandmarks = this.landmarkEntries.map((entry) => ({
      id: entry.landmark.id,
      x: 0,
      y: 0,
      visible: false,
      opacity: 0,
    }));
  }

  public async init(): Promise<void> {
    if (this.disposed || this.initialized) return;

    try {
      this.renderer = new THREE.WebGLRenderer({
        antialias: true,
        powerPreference: 'high-performance',
        alpha: false,
        stencil: false,
        depth: true,
      });
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      this.renderer.outputColorSpace = THREE.SRGBColorSpace;

      const canvas = this.renderer.domElement;
      canvas.style.display = 'block';
      canvas.style.width = '100%';
      canvas.style.height = '100%';
      canvas.style.touchAction = 'none';
      canvas.style.userSelect = 'none';
      canvas.style.outline = 'none';
      this.container.appendChild(canvas);

      this.handleResize(true);
      this.attachEvents();

      const store = new TerrainDataStore();
      this.store = store;
      await store.loadBaseAssets();

      if (this.disposed) {
        store.dispose();
        return;
      }

      this.quadtree = new QuadtreeTerrain(store);
      this.scene.add(this.quadtree.group);

      // Snap initial target elevation so frame 1 is perfectly grounded
      this.currentHeightScale = computeSceneHeightScale(this.currAlt, this.reliefMultiplier);
      const uv = worldXZToMercatorUV(this.currX, this.currZ);
      const initElev = store.sampleElevationMeters(uv.u, uv.v).elev;
      this.currTargetY = elevationToWorldY(initElev, this.currentHeightScale);

      // Sync any recon pins passed before init finished
      this.rebuildBeacons();

      this.initialized = true;
      this.startPerfMs = performance.now();
      this.lastFrameMs = this.startPerfMs;

      // Render one synchronous frame before revealing scene
      this.stepAndRender(this.startPerfMs, 0.016);
      this.callbacks.onLoaded?.();

      this.rafId = window.requestAnimationFrame(this.onAnimationFrame);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.callbacks.onLoadError?.(msg);
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    this.detachEvents();
    this.clearBeacons();

    if (this.quadtree) {
      this.scene.remove(this.quadtree.group);
      this.quadtree.dispose();
      this.quadtree = null;
    }

    if (this.store) {
      this.store.dispose();
      this.store = null;
    }

    this.beaconRingGeo.dispose();
    this.beaconPulseGeo.dispose();
    this.beaconPillarGeo.dispose();
    this.beaconDiamondGeo.dispose();
    this.beaconRingMat.dispose();
    this.beaconPulseMat.dispose();
    this.beaconPillarMat.dispose();
    this.beaconDiamondMatS.dispose();
    this.beaconDiamondMatA.dispose();
    this.beaconDiamondMatDefault.dispose();

    if (this.renderer) {
      const canvas = this.renderer.domElement;
      if (canvas.parentElement === this.container) {
        this.container.removeChild(canvas);
      }
      this.renderer.dispose();
      this.renderer = null;
    }
  }

  public setMapMode(mode: MapMode): void {
    this.mapMode = mode;
    this.renderSettings.mapMode = mode;
    this.updateAtmosphereColors();
  }

  public setReliefMultiplier(v: number): void {
    this.reliefMultiplier = clamp(v, 0.25, 4.0);
  }

  public setSunAzimuth(deg: number): void {
    this.sunAzimuthDeg = ((deg % 360) + 360) % 360;
    this.updateSunDirection();
  }

  public setShowHex(v: boolean): void {
    this.showHex = v;
    this.renderSettings.showHex = v;
  }

  public setHexScale(scale: HexGridScale): void {
    this.hexScale = scale;
  }

  public setShowLandmarks(v: boolean): void {
    this.showLandmarks = v;
  }

  public setShowPasses(v: boolean): void {
    this.showPasses = v;
  }

  public setReconPins(pins: ReconPin[]): void {
    this.reconPins = pins.slice();
    this.rebuildBeacons();
  }

  public flyTo(target: {
    lat: number;
    lon: number;
    altitude?: number;
    pitchDeg?: number;
    yawDeg?: number;
  }): void {
    const xz = lonLatToWorldXZ(target.lon, target.lat);
    const targetZ = clamp(xz.z, PLAYABLE_Z_MIN, PLAYABLE_Z_MAX);
    const deltaX = shortestWrapDeltaX(this.currX, xz.x);
    const endX = this.currX + deltaX;

    const endAlt = clamp(target.altitude ?? this.goalAlt, MIN_ALT, MAX_ALT);
    const endPitch = clamp(target.pitchDeg ?? this.goalPitchDeg, MIN_PITCH_DEG, MAX_PITCH_DEG);
    const desiredYaw = target.yawDeg ?? this.goalYawDeg;
    const endYaw = this.currYawDeg + shortestAngleDeltaDeg(this.currYawDeg, desiredYaw);

    const startLogAlt = Math.log(Math.max(this.currAlt, MIN_ALT));
    const endLogAlt = Math.log(Math.max(endAlt, MIN_ALT));

    // Gentle orbital lift arc only for large cross-continental jumps while zoomed in
    const horizDist = Math.hypot(deltaX, targetZ - this.currZ);
    const maxEndAlt = Math.max(this.currAlt, endAlt);
    let arcLogBoost = 0;
    if (horizDist > maxEndAlt * 2.5) {
      const idealPeakAlt = clamp(horizDist * 0.42, maxEndAlt, MAX_ALT * 0.85);
      const midLog = 0.5 * (startLogAlt + endLogAlt);
      arcLogBoost = Math.max(0, Math.log(idealPeakAlt) - midLog) * 0.55;
    }

    this.flyAnim = {
      elapsed: 0,
      duration: FLY_DURATION_SEC,
      startX: this.currX,
      endX,
      startZ: this.currZ,
      endZ: targetZ,
      startLogAlt,
      endLogAlt,
      arcLogBoost,
      startPitch: this.currPitchDeg,
      endPitch,
      startYaw: this.currYawDeg,
      endYaw,
    };

    // Keep goals aligned in case animation is cancelled mid-flight
    this.goalX = endX;
    this.goalZ = targetZ;
    this.goalAlt = endAlt;
    this.goalPitchDeg = endPitch;
    this.goalYawDeg = endYaw;
  }

  public togglePitchPreset(): void {
    this.cancelFlyTo();
    this.goalPitchDeg = this.goalPitchDeg > 64 ? 40 : 82;
  }

  public resetNorth(): void {
    this.cancelFlyTo();
    this.goalYawDeg = this.currYawDeg + shortestAngleDeltaDeg(this.currYawDeg, 0);
  }

  public zoomBy(factor: number): void {
    if (!Number.isFinite(factor) || factor <= 0) return;
    this.cancelFlyTo();
    this.goalAlt = clamp(this.goalAlt * factor, MIN_ALT, MAX_ALT);
  }

  public selectAtLatLon(lat: number, lon: number): void {
    const xz = lonLatToWorldXZ(lon, lat);
    const canonicalX = wrapWorldX(xz.x);
    const canonicalZ = clamp(xz.z, PLAYABLE_Z_MIN, PLAYABLE_Z_MAX);

    this.selectedCanonicalXZ = { x: canonicalX, z: canonicalZ };
    this.renderSettings.selectedWorldXZ.set(
      nearestWrappedX(canonicalX, this.currX),
      canonicalZ
    );
    this.renderSettings.hasSelected = true;

    if (this.store) {
      const info = this.store.sampleTerrainInfo(canonicalX, canonicalZ);
      this.selectedLastDemZoom = info.demZoom;
      this.callbacks.onSelectTerrain?.(info);
    }
  }

  public clearSelection(): void {
    this.selectedCanonicalXZ = null;
    this.selectedLastDemZoom = -1;
    this.renderSettings.hasSelected = false;
    this.callbacks.onSelectTerrain?.(null);
  }

  // ==================== INTERNAL ANIMATION LOOP ====================

  private readonly onAnimationFrame = (nowMs: number): void => {
    if (this.disposed) return;

    const rawDt = (nowMs - this.lastFrameMs) * 0.001;
    this.lastFrameMs = nowMs;
    const dt = clamp(rawDt > 0 ? rawDt : 0.016, 0.001, 0.05);

    if (rawDt > 0.0005) {
      const instFps = 1 / rawDt;
      this.fpsSmoothed = lerp(this.fpsSmoothed, clamp(instFps, 1, 240), 0.12);
    }

    this.stepAndRender(nowMs, dt);
    this.rafId = window.requestAnimationFrame(this.onAnimationFrame);
  };

  private stepAndRender(nowMs: number, dt: number): void {
    if (!this.renderer || !this.store || !this.quadtree) return;

    const timeSec = (nowMs - this.startPerfMs) * 0.001;

    // 1. Apply held keyboard controls & update camera smoothing / flyTo
    this.applyKeyboardInput(dt);
    this.updateCameraMotion(dt);

    // 2. Adaptive vertical relief exaggeration & grounded target elevation
    this.currentHeightScale = computeSceneHeightScale(this.currAlt, this.reliefMultiplier);
    const centerUV = worldXZToMercatorUV(this.currX, this.currZ);
    const centerElev = this.store.sampleElevationMeters(centerUV.u, centerUV.v).elev;
    const desiredTargetY = elevationToWorldY(centerElev, this.currentHeightScale);
    const targetYLerp = 1 - Math.exp(-12 * dt);
    this.currTargetY = lerp(this.currTargetY, desiredTargetY, targetYLerp);

    // 3. Position camera from spherical offset (altitude, pitchDeg, yawDeg) + terrain clearance
    this.applyCameraTransform();

    // 4. Update atmosphere, hex grid spacing, hover/selection wrapped coordinates
    this.updateAtmosphereColors();
    this.renderSettings.hexSpacingWorld = this.computeHexSpacingWorld(this.currAlt);
    this.renderSettings.cameraPos.copy(this.camera.position);

    if (this.hoverCanonicalXZ) {
      this.renderSettings.hoverWorldXZ.set(
        nearestWrappedX(this.hoverCanonicalXZ.x, this.currX),
        this.hoverCanonicalXZ.z
      );
      this.renderSettings.hasHover = true;
    } else {
      this.renderSettings.hasHover = false;
    }

    if (this.selectedCanonicalXZ) {
      this.renderSettings.selectedWorldXZ.set(
        nearestWrappedX(this.selectedCanonicalXZ.x, this.currX),
        this.selectedCanonicalXZ.z
      );
      this.renderSettings.hasSelected = true;
    } else {
      this.renderSettings.hasSelected = false;
    }

    // 5. Update Quadtree LOD terrain & 3D recon pass beacons
    this.lastTileStats = this.quadtree.update(
      this.camera,
      this.currX,
      timeSec,
      this.currentHeightScale,
      this.renderSettings
    );
    this.updateBeacons(timeSec);

    // 6. Render WebGL frame
    this.renderer.render(this.scene, this.camera);

    // 7. 60fps imperative screen-space label projection
    this.projectAllLabels();

    // 8. Throttled hover ray-march sampling (~22Hz)
    if (
      this.pointerInside &&
      this.dragMode === 'none' &&
      this.hoverDirty &&
      nowMs - this.lastHoverSampleMs >= HOVER_INTERVAL_MS
    ) {
      this.sampleHoverAtPointer();
      this.lastHoverSampleMs = nowMs;
      this.hoverDirty = false;
    }

    // 9. Throttled telemetry (~10Hz) + auto-refresh selected terrain if higher-res DEM tile loaded
    if (nowMs - this.lastTelemetryMs >= TELEMETRY_INTERVAL_MS) {
      this.lastTelemetryMs = nowMs;
      this.emitTelemetry();
      this.refreshSelectionIfDemUpgraded();
    }
  }

  private updateCameraMotion(dt: number): void {
    if (this.flyAnim) {
      this.flyAnim.elapsed += dt;
      const rawT = clamp(this.flyAnim.elapsed / this.flyAnim.duration, 0, 1);
      // Cubic ease-out: 1 - (1 - t)^3
      const ease = 1 - Math.pow(1 - rawT, 3);

      this.currX = lerp(this.flyAnim.startX, this.flyAnim.endX, ease);
      this.currZ = clamp(lerp(this.flyAnim.startZ, this.flyAnim.endZ, ease), PLAYABLE_Z_MIN, PLAYABLE_Z_MAX);
      const logAlt =
        lerp(this.flyAnim.startLogAlt, this.flyAnim.endLogAlt, ease) +
        Math.sin(Math.PI * rawT) * this.flyAnim.arcLogBoost;
      this.currAlt = clamp(Math.exp(logAlt), MIN_ALT, MAX_ALT);
      this.currPitchDeg = clamp(
        lerp(this.flyAnim.startPitch, this.flyAnim.endPitch, ease),
        MIN_PITCH_DEG,
        MAX_PITCH_DEG
      );
      this.currYawDeg = lerp(this.flyAnim.startYaw, this.flyAnim.endYaw, ease);

      this.goalX = this.currX;
      this.goalZ = this.currZ;
      this.goalAlt = this.currAlt;
      this.goalPitchDeg = this.currPitchDeg;
      this.goalYawDeg = this.currYawDeg;
      if (this.pointerInside) {
        this.hoverDirty = true;
      }

      if (rawT >= 1) {
        this.flyAnim = null;
      }
    } else {
      // Smooth damped interpolation (tighter during active pointer drag)
      const posFactor = 1 - Math.exp(-(this.dragMode === 'pan' ? 28 : 14) * dt);
      const rotFactor = 1 - Math.exp(-(this.dragMode === 'orbit' ? 26 : 13) * dt);
      const altFactor = 1 - Math.exp(-14 * dt);

      this.currX = lerp(this.currX, this.goalX, posFactor);
      this.currZ = clamp(lerp(this.currZ, this.goalZ, posFactor), PLAYABLE_Z_MIN, PLAYABLE_Z_MAX);
      this.goalZ = clamp(this.goalZ, PLAYABLE_Z_MIN, PLAYABLE_Z_MAX);

      // Log-space altitude damping feels uniform across 2,200x zoom range
      const currLog = Math.log(Math.max(this.currAlt, MIN_ALT));
      const goalLog = Math.log(Math.max(this.goalAlt, MIN_ALT));
      this.currAlt = clamp(Math.exp(lerp(currLog, goalLog, altFactor)), MIN_ALT, MAX_ALT);

      this.currPitchDeg = clamp(
        lerp(this.currPitchDeg, this.goalPitchDeg, rotFactor),
        MIN_PITCH_DEG,
        MAX_PITCH_DEG
      );
      this.currYawDeg = lerp(this.currYawDeg, this.goalYawDeg, rotFactor);
    }

    // Seamless horizontal world wrap in [-HALF_WORLD, HALF_WORLD]
    while (this.currX > HALF_WORLD) {
      this.currX -= WORLD_SIZE;
      this.goalX -= WORLD_SIZE;
      if (this.flyAnim) {
        this.flyAnim.startX -= WORLD_SIZE;
        this.flyAnim.endX -= WORLD_SIZE;
      }
    }
    while (this.currX < -HALF_WORLD) {
      this.currX += WORLD_SIZE;
      this.goalX += WORLD_SIZE;
      if (this.flyAnim) {
        this.flyAnim.startX += WORLD_SIZE;
        this.flyAnim.endX += WORLD_SIZE;
      }
    }

    // Keep yaw angles bounded cleanly when idle
    if (!this.flyAnim && Math.abs(this.currYawDeg - this.goalYawDeg) < 0.01) {
      const normalized = normalizeAngleDeg(this.currYawDeg);
      this.currYawDeg = normalized;
      this.goalYawDeg = normalized;
    }
  }

  private applyCameraTransform(): void {
    const pitchRad = (this.currPitchDeg * Math.PI) / 180;
    const yawRad = (this.currYawDeg * Math.PI) / 180;

    const horizDist = this.currAlt * Math.cos(pitchRad);
    const vertOffset = this.currAlt * Math.sin(pitchRad);

    const camX = this.currX + horizDist * Math.sin(yawRad);
    const camZ = this.currZ + horizDist * Math.cos(yawRad);
    let camY = this.currTargetY + vertOffset;

    // Prevent camera from ever clipping inside high mountain ridges behind the target
    if (this.store) {
      const camUV = worldXZToMercatorUV(camX, camZ);
      const camGroundElev = this.store.sampleElevationMeters(camUV.u, camUV.v).elev;
      const camGroundY = elevationToWorldY(camGroundElev, this.currentHeightScale);
      const minClearance = Math.max(0.014, this.currAlt * 0.08);
      if (camY < camGroundY + minClearance) {
        camY = camGroundY + minClearance;
      }
    }

    this.camera.position.set(camX, camY, camZ);
    this.camera.lookAt(this.currX, this.currTargetY, this.currZ);

    // Dynamic near / far clip planes prevent z-fighting at 关隘 canyon zoom and horizon clipping at orbit
    const desiredNear = clamp(this.currAlt * 0.012, 0.0005, 1.0);
    const desiredFar = Math.max(this.currAlt * 18.0, 28.0);
    if (
      Math.abs(desiredNear - this.camera.near) > desiredNear * 0.005 ||
      Math.abs(desiredFar - this.camera.far) > desiredFar * 0.005
    ) {
      this.camera.near = desiredNear;
      this.camera.far = desiredFar;
      this.camera.updateProjectionMatrix();
    }

    this.camera.updateMatrixWorld();
  }

  private cancelFlyTo(): void {
    if (!this.flyAnim) return;
    this.flyAnim = null;
    this.goalX = this.currX;
    this.goalZ = this.currZ;
    this.goalAlt = this.currAlt;
    this.goalPitchDeg = this.currPitchDeg;
    this.goalYawDeg = this.currYawDeg;
  }

  private updateSunDirection(): void {
    // Compass azimuth: 0°=North(-Z), 90°=East(+X), 180°=South(+Z), 270°=West(-X), 315°=Northwest
    const azRad = (this.sunAzimuthDeg * Math.PI) / 180;
    const elRad = (38 * Math.PI) / 180;
    const cosEl = Math.cos(elRad);
    const sx = Math.sin(azRad) * cosEl;
    const sy = Math.sin(elRad);
    const sz = -Math.cos(azRad) * cosEl;
    this.renderSettings.sunDir.set(sx, sy, sz).normalize();
    this.sunLight.position.set(sx * 100, sy * 100, sz * 100);
  }

  private updateAtmosphereColors(): void {
    const tAlt = clamp(
      (Math.log2(Math.max(this.currAlt, 0.5)) - Math.log2(0.5)) /
        (Math.log2(95) - Math.log2(0.5)),
      0,
      1
    );

    if (this.mapMode === 'natural') {
      if (tAlt < 0.55) {
        this.bgColor.copy(this.fogLowNatural).lerp(this.fogMidNatural, tAlt / 0.55);
      } else {
        this.bgColor.copy(this.fogMidNatural).lerp(this.fogHighNatural, (tAlt - 0.55) / 0.45);
      }
    } else {
      this.bgColor.copy(this.fogLowOverlay).lerp(this.fogHighOverlay, tAlt);
    }

    this.renderSettings.fogColor.copy(this.bgColor);
  }

  private computeHexSpacingWorld(altitude: number): number {
    switch (this.hexScale) {
      case 'strategic':
        return 1.6;
      case 'operational':
        return 0.45;
      case 'tactical':
        return 0.12;
      case 'auto':
      default: {
        // Clean powers of 2 adapting seamlessly from ~2km canyon tactical hexes up to ~500km theater hexes
        const raw = altitude * 0.072;
        const exp = clamp(Math.round(Math.log2(Math.max(raw, 0.001))), -6, 2);
        return Math.pow(2, exp);
      }
    }
  }

  // ==================== EXACT 3D TERRAIN RAY-MARCHING PICKER ====================

  private pickTerrainAtClient(clientX: number, clientY: number): { x: number; y: number; z: number } | null {
    if (!this.renderer || !this.store) return null;

    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;

    const rx = (clientX - rect.left) / rect.width;
    const ry = (clientY - rect.top) / rect.height;
    if (rx < 0 || rx > 1 || ry < 0 || ry > 1) return null;

    this.tmpNdc.set(rx * 2 - 1, -(ry * 2 - 1));
    this.raycaster.setFromCamera(this.tmpNdc, this.camera);

    const origin = this.raycaster.ray.origin;
    const dir = this.raycaster.ray.direction;

    const yMin = 0;
    const yMax = Math.max(9200 * this.currentHeightScale, 0.02);

    let tStart: number;
    let tEnd: number;
    let hitsOceanPlane = false;

    if (Math.abs(dir.y) < 1e-6) {
      if (origin.y < yMin || origin.y > yMax) return null;
      tStart = 0.0001;
      tEnd = Math.min(this.camera.far, this.currAlt * 8.0);
    } else {
      const tTop = (yMax - origin.y) / dir.y;
      const tBottom = (yMin - origin.y) / dir.y;
      const tEnter = Math.min(tTop, tBottom);
      const tExit = Math.max(tTop, tBottom);
      if (tExit <= 0) return null;
      tStart = Math.max(0.0001, tEnter);
      tEnd = Math.min(tExit, this.camera.far, tStart + this.currAlt * 7.5);
      hitsOceanPlane = dir.y < 0 && tBottom <= tEnd && tBottom >= tStart;
    }

    if (tStart >= tEnd) return null;

    const sampleY = (wx: number, wz: number): number => {
      const uv = worldXZToMercatorUV(wx, wz);
      const elev = this.store!.sampleElevationMeters(uv.u, uv.v).elev;
      return elevationToWorldY(elev, this.currentHeightScale);
    };

    const isInPlayableZ = (wz: number): boolean => {
      const v = (wz + HALF_WORLD) / WORLD_SIZE;
      return v >= PICK_V_MIN && v <= PICK_V_MAX;
    };

    // Check entry point directly in case camera is very close to a ridge
    const startX = origin.x + dir.x * tStart;
    const startY = origin.y + dir.y * tStart;
    const startZ = origin.z + dir.z * tStart;
    const startH = sampleY(startX, startZ);
    if (startY <= startH) {
      if (!isInPlayableZ(startZ)) return null;
      return { x: startX, y: startH, z: startZ };
    }

    const step = (tEnd - tStart) / RAYMARCH_STEPS;
    let prevT = tStart;

    for (let i = 1; i <= RAYMARCH_STEPS; i++) {
      const t = tStart + step * i;
      const px = origin.x + dir.x * t;
      const py = origin.y + dir.y * t;
      const pz = origin.z + dir.z * t;
      const h = sampleY(px, pz);

      if (py <= h) {
        // Binary refinement across [prevT, t]
        let lo = prevT;
        let hi = t;
        for (let b = 0; b < RAYMARCH_REFINE_STEPS; b++) {
          const mid = 0.5 * (lo + hi);
          const mx = origin.x + dir.x * mid;
          const my = origin.y + dir.y * mid;
          const mz = origin.z + dir.z * mid;
          if (my <= sampleY(mx, mz)) {
            hi = mid;
          } else {
            lo = mid;
          }
        }
        const hitT = 0.5 * (lo + hi);
        const hx = origin.x + dir.x * hitT;
        const hz = origin.z + dir.z * hitT;
        if (!isInPlayableZ(hz)) return null;
        return { x: hx, y: sampleY(hx, hz), z: hz };
      }

      prevT = t;
    }

    // Fallback: ray reached ocean plane y=0 cleanly without intersecting elevated land
    if (hitsOceanPlane) {
      const hx = origin.x + dir.x * tEnd;
      const hz = origin.z + dir.z * tEnd;
      if (isInPlayableZ(hz)) {
        return { x: hx, y: 0, z: hz };
      }
    }

    return null;
  }

  private sampleHoverAtPointer(): void {
    if (!this.store) return;
    const hit = this.pickTerrainAtClient(this.pointerClientX, this.pointerClientY);
    if (!hit) {
      if (this.hoverCanonicalXZ !== null) {
        this.hoverCanonicalXZ = null;
        this.callbacks.onHoverTerrain?.(null);
      }
      return;
    }

    const canonicalX = wrapWorldX(hit.x);
    const canonicalZ = clamp(hit.z, PLAYABLE_Z_MIN, PLAYABLE_Z_MAX);
    this.hoverCanonicalXZ = { x: canonicalX, z: canonicalZ };
    const info = this.store.sampleTerrainInfo(canonicalX, canonicalZ);
    this.callbacks.onHoverTerrain?.(info);
  }

  private refreshSelectionIfDemUpgraded(): void {
    if (!this.store || !this.selectedCanonicalXZ) return;
    const uv = worldXZToMercatorUV(this.selectedCanonicalXZ.x, this.selectedCanonicalXZ.z);
    const sample = this.store.sampleElevationMeters(uv.u, uv.v);
    if (sample.zoom !== this.selectedLastDemZoom) {
      const info = this.store.sampleTerrainInfo(
        this.selectedCanonicalXZ.x,
        this.selectedCanonicalXZ.z
      );
      this.selectedLastDemZoom = info.demZoom;
      this.callbacks.onSelectTerrain?.(info);
    }
  }

  // ==================== 3D RECON PASS BEACONS ====================

  private clearBeacons(): void {
    for (const entry of this.beaconEntries) {
      this.beaconGroup.remove(entry.group);
    }
    this.beaconEntries = [];
    this.projectedPins = [];
  }

  private rebuildBeacons(): void {
    this.clearBeacons();

    this.beaconEntries = this.reconPins.map((pin, idx) => {
      const xz = lonLatToWorldXZ(pin.lon, pin.lat);
      const canonicalX = wrapWorldX(xz.x);
      const canonicalZ = clamp(xz.z, PLAYABLE_Z_MIN, PLAYABLE_Z_MAX);
      const uv = worldXZToMercatorUV(canonicalX, canonicalZ);

      const group = new THREE.Group();
      group.frustumCulled = false;

      const baseRing = new THREE.Mesh(this.beaconRingGeo, this.beaconRingMat);
      baseRing.position.y = 0.02;
      baseRing.renderOrder = 10;

      const pulseRing = new THREE.Mesh(this.beaconPulseGeo, this.beaconPulseMat);
      pulseRing.position.y = 0.025;
      pulseRing.renderOrder = 10;

      const pillar = new THREE.Mesh(this.beaconPillarGeo, this.beaconPillarMat);
      pillar.renderOrder = 11;

      const diamondMat =
        pin.grade === 'S'
          ? this.beaconDiamondMatS
          : pin.grade === 'A'
            ? this.beaconDiamondMatA
            : this.beaconDiamondMatDefault;
      const diamond = new THREE.Mesh(this.beaconDiamondGeo, diamondMat);
      diamond.position.y = 1.92;
      diamond.renderOrder = 12;

      group.add(baseRing, pulseRing, pillar, diamond);
      this.beaconGroup.add(group);

      return {
        pin,
        canonicalX,
        canonicalZ,
        u: uv.u,
        v: uv.v,
        group,
        diamond,
        pulseRing,
        phase: idx * 1.15,
        lastScale: 0.1,
      };
    });

    this.projectedPins = this.reconPins.map((pin) => ({
      id: pin.id,
      x: 0,
      y: 0,
      visible: false,
      opacity: 0,
    }));
  }

  private updateBeacons(timeSec: number): void {
    if (!this.store || this.beaconEntries.length === 0) return;

    const ringOffsetUV = clamp(this.currAlt * 0.0001, 0.00004, 0.0008);

    for (let i = 0; i < this.beaconEntries.length; i++) {
      const entry = this.beaconEntries[i];
      const wx = nearestWrappedX(entry.canonicalX, this.currX);
      const centerElev = this.store.sampleElevationMeters(entry.u, entry.v).elev;
      // Sample immediate surroundings so beacon base clears steep ridge micro-relief
      const nearElev = Math.max(
        centerElev,
        this.store.sampleElevationMeters(wrapUnit(entry.u + ringOffsetUV), entry.v).elev,
        this.store.sampleElevationMeters(wrapUnit(entry.u - ringOffsetUV), entry.v).elev,
        this.store.sampleElevationMeters(entry.u, clamp(entry.v + ringOffsetUV, 0.001, 0.999)).elev,
        this.store.sampleElevationMeters(entry.u, clamp(entry.v - ringOffsetUV, 0.001, 0.999)).elev
      );
      const groundY = elevationToWorldY(
        lerp(centerElev, nearElev, 0.65),
        this.currentHeightScale
      );

      entry.group.position.set(wx, groundY, entry.canonicalZ);
      const dist = this.camera.position.distanceTo(entry.group.position);
      const scale = clamp(dist * 0.044, 0.012, 3.0);
      entry.group.position.y = groundY + scale * 0.1;
      entry.group.scale.setScalar(scale);
      entry.lastScale = scale;

      entry.diamond.rotation.y = timeSec * 1.35 + entry.phase;
      entry.diamond.position.y = 1.92 + Math.sin(timeSec * 2.5 + entry.phase) * 0.1;

      const pulse = 1.0 + 0.35 * ((Math.sin(timeSec * 2.2 + entry.phase) + 1) * 0.5);
      entry.pulseRing.scale.setScalar(pulse);
    }
  }

  // ==================== 60FPS SCREEN-SPACE LABEL PROJECTION ====================

  private computeHudSafeZoneFade(sx: number, sy: number, height: number): number {
    if (sy <= HUD_TOP_CULL_Y || sy >= height - HUD_BOTTOM_CULL_MARGIN) {
      return 0;
    }
    if (sx <= HUD_MINIMAP_CULL_X && sy >= height - HUD_MINIMAP_CULL_MARGIN) {
      return 0;
    }

    const topFade = smoothstep(HUD_TOP_CULL_Y, HUD_TOP_FADE_Y, sy);
    const bottomFade =
      1 - smoothstep(height - HUD_BOTTOM_FADE_MARGIN, height - HUD_BOTTOM_CULL_MARGIN, sy);
    const miniFadeX = smoothstep(HUD_MINIMAP_CULL_X, HUD_MINIMAP_FADE_X, sx);
    const miniFadeY =
      1 - smoothstep(height - HUD_MINIMAP_FADE_MARGIN, height - HUD_MINIMAP_CULL_MARGIN, sy);
    const miniFade = Math.max(miniFadeX, miniFadeY);

    return topFade * bottomFade * miniFade;
  }

  private projectAllLabels(): void {
    if (!this.callbacks.onProjectLabels || !this.store) return;

    const width = this.viewportWidth;
    const height = this.viewportHeight;
    this.camera.getWorldDirection(this.tmpCamForward);

    this.placedLabelBoxes.length = 0;
    this.landmarkCandidates.length = 0;

    // 1. Project user Recon Pins first (highest display priority) above their 3D beacon crystal tip
    for (let i = 0; i < this.beaconEntries.length; i++) {
      const entry = this.beaconEntries[i];
      const out = this.projectedPins[i];

      const wx = entry.group.position.x;
      const wy = entry.group.position.y + entry.lastScale * 2.38;
      const wz = entry.group.position.z;

      this.tmpVec3.set(wx, wy, wz);
      this.tmpToPoint.subVectors(this.tmpVec3, this.camera.position);

      if (this.tmpToPoint.dot(this.tmpCamForward) <= 0) {
        out.visible = false;
        out.opacity = 0;
        continue;
      }

      this.tmpVec3.project(this.camera);
      if (this.tmpVec3.z < -1 || this.tmpVec3.z > 1) {
        out.visible = false;
        out.opacity = 0;
        continue;
      }

      const sx = (this.tmpVec3.x * 0.5 + 0.5) * width;
      const sy = (-this.tmpVec3.y * 0.5 + 0.5) * height;
      if (sx < -80 || sx > width + 80 || sy < -40 || sy > height + 40) {
        out.visible = false;
        out.opacity = 0;
        continue;
      }

      const hudFade = this.computeHudSafeZoneFade(sx, sy, height);
      if (hudFade < 0.03) {
        out.visible = false;
        out.opacity = 0;
        continue;
      }

      out.x = sx;
      out.y = sy;
      out.visible = true;
      out.opacity = hudFade;
      this.placedLabelBoxes.push({ x: sx, y: sy });
    }

    // 2. Project Earth landmarks & strategic passes into candidate list
    for (let i = 0; i < this.landmarkEntries.length; i++) {
      const entry = this.landmarkEntries[i];
      const out = this.projectedLandmarks[i];
      const lm = entry.landmark;

      if (entry.isPass ? !this.showPasses : !this.showLandmarks) {
        out.visible = false;
        out.opacity = 0;
        continue;
      }

      if (this.currAlt < lm.minAlt * 0.72 || this.currAlt > lm.maxAlt * 1.25) {
        out.visible = false;
        out.opacity = 0;
        continue;
      }

      const fadeIn = smoothstep(lm.minAlt * 0.72, lm.minAlt * 1.05, this.currAlt);
      const fadeOut = 1 - smoothstep(lm.maxAlt * 0.82, lm.maxAlt * 1.25, this.currAlt);
      let opacity = fadeIn * fadeOut;

      if (opacity < 0.02) {
        out.visible = false;
        out.opacity = 0;
        continue;
      }

      const wx = nearestWrappedX(entry.canonicalX, this.currX);
      const elev = this.store.sampleElevationMeters(entry.u, entry.v).elev;
      const groundY = elevationToWorldY(elev, this.currentHeightScale);
      const liftY =
        entry.isPass || lm.category === 'mountain'
          ? Math.min(this.currAlt * 0.014, 0.3)
          : Math.min(this.currAlt * 0.008, 0.18);

      this.tmpVec3.set(wx, groundY + liftY, entry.canonicalZ);
      this.tmpToPoint.subVectors(this.tmpVec3, this.camera.position);

      // Cull points behind camera plane
      if (this.tmpToPoint.dot(this.tmpCamForward) <= 0) {
        out.visible = false;
        out.opacity = 0;
        continue;
      }

      // Softly fade labels jammed near the far horizon at low pitch angles
      const dist = this.tmpToPoint.length();
      const horizonFade = 1 - smoothstep(this.currAlt * 3.6, this.currAlt * 6.0, dist);
      opacity *= horizonFade;
      if (opacity < 0.02) {
        out.visible = false;
        out.opacity = 0;
        continue;
      }

      this.tmpVec3.project(this.camera);
      if (this.tmpVec3.z < -1 || this.tmpVec3.z > 1) {
        out.visible = false;
        out.opacity = 0;
        continue;
      }

      const sx = (this.tmpVec3.x * 0.5 + 0.5) * width;
      const sy = (-this.tmpVec3.y * 0.5 + 0.5) * height;
      if (sx < 24 || sx > width - 24 || sy < HUD_TOP_CULL_Y || sy > height - HUD_BOTTOM_CULL_MARGIN) {
        out.visible = false;
        out.opacity = 0;
        continue;
      }

      const hudFade = this.computeHudSafeZoneFade(sx, sy, height);
      opacity *= hudFade;
      if (opacity < 0.03) {
        out.visible = false;
        out.opacity = 0;
        continue;
      }

      out.x = sx;
      out.y = sy;
      out.visible = true;
      out.opacity = opacity;

      this.landmarkCandidates.push({
        index: i,
        priority: entry.priority,
        score: opacity - dist / Math.max(this.currAlt * 20, 0.1),
      });
    }

    // 3. Priority-ordered screen-space de-overlap (ReconPins > pass/strait > mountain > plain/etc.)
    this.landmarkCandidates.sort((a, b) => {
      if (b.priority !== a.priority) return b.priority - a.priority;
      if (Math.abs(b.score - a.score) > 0.02) return b.score - a.score;
      return a.index - b.index;
    });

    for (let i = 0; i < this.landmarkCandidates.length; i++) {
      const out = this.projectedLandmarks[this.landmarkCandidates[i].index];
      let collides = false;

      for (let j = 0; j < this.placedLabelBoxes.length; j++) {
        const box = this.placedLabelBoxes[j];
        if (
          Math.abs(out.x - box.x) < LABEL_DEOVERLAP_DX &&
          Math.abs(out.y - box.y) < LABEL_DEOVERLAP_DY
        ) {
          collides = true;
          break;
        }
      }

      if (collides) {
        out.visible = false;
        out.opacity = 0;
      } else {
        this.placedLabelBoxes.push({ x: out.x, y: out.y });
      }
    }

    this.callbacks.onProjectLabels(this.projectedLandmarks, this.projectedPins);
  }

  // ==================== TELEMETRY & MINIMAP VIEWPORT BOUNDS ====================

  private emitTelemetry(): void {
    if (!this.callbacks.onTelemetry || !this.store) return;

    const cacheStats = this.store.getCacheStats();
    const { lat: centerLat, lon: centerLon } = worldXZToLonLat(this.currX, this.currZ);
    const metersPerWU = metersPerWorldUnitAtLat(centerLat);
    const worldUnitsPerPx = (2 * this.currAlt * TAN_HALF_FOV) / Math.max(1, this.viewportHeight);
    const scaleMetersPerPx = worldUnitsPerPx * metersPerWU;
    const hexSpacingKm = (this.renderSettings.hexSpacingWorld * metersPerWU) / 1000;
    const viewportBounds = this.computeViewportBounds();

    this.callbacks.onTelemetry({
      fps: Math.round(this.fpsSmoothed),
      visibleTiles: this.lastTileStats.visibleTiles,
      maxTileZoom: this.lastTileStats.maxTileZoom,
      activeLoads: cacheStats.activeLoads,
      cachedTiles: cacheStats.cachedTiles,
      cameraAlt: this.currAlt,
      cameraPitchDeg: this.currPitchDeg,
      cameraYawDeg: normalizeAngleDeg(this.currYawDeg),
      centerLat,
      centerLon,
      scaleMetersPerPx,
      hexSpacingKm,
      viewportBounds,
    });
  }

  private computeViewportBounds(): {
    uMin: number;
    uMax: number;
    vMin: number;
    vMax: number;
  } {
    const sampleNdcCoords: [number, number][] = [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
      [0, 1],
      [0, -1],
    ];

    const maxProjDist = Math.min(this.camera.far, this.currAlt * 4.2);
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;

    for (let i = 0; i < sampleNdcCoords.length; i++) {
      const [nx, ny] = sampleNdcCoords[i];
      this.tmpNdc.set(nx, ny);
      this.raycaster.setFromCamera(this.tmpNdc, this.camera);
      const origin = this.raycaster.ray.origin;
      const dir = this.raycaster.ray.direction;

      let px: number;
      let pz: number;
      if (dir.y < -0.05) {
        const t = clamp((this.currTargetY - origin.y) / dir.y, 0.001, maxProjDist);
        px = origin.x + dir.x * t;
        pz = origin.z + dir.z * t;
      } else {
        const horizLen = Math.hypot(dir.x, dir.z) || 1;
        px = origin.x + (dir.x / horizLen) * maxProjDist;
        pz = origin.z + (dir.z / horizLen) * maxProjDist;
      }

      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (pz < minZ) minZ = pz;
      if (pz > maxZ) maxZ = pz;
    }

    const spanU = clamp((maxX - minX) / WORLD_SIZE, 0.001, 1.0);
    const uMin = wrapUnit((minX + HALF_WORLD) / WORLD_SIZE);
    const uMax = uMin + spanU;

    const vMin = clamp((minZ + HALF_WORLD) / WORLD_SIZE, PLAYABLE_V_MIN, PLAYABLE_V_MAX);
    const vMax = clamp((maxZ + HALF_WORLD) / WORLD_SIZE, PLAYABLE_V_MIN, PLAYABLE_V_MAX);

    return {
      uMin,
      uMax,
      vMin: Math.min(vMin, vMax),
      vMax: Math.max(vMin, vMax),
    };
  }

  // ==================== INPUT & EVENT HANDLERS ====================

  private attachEvents(): void {
    const canvas = this.renderer?.domElement;
    if (!canvas) return;

    canvas.addEventListener('pointerdown', this.onPointerDown);
    canvas.addEventListener('pointermove', this.onPointerMove);
    canvas.addEventListener('pointerup', this.onPointerUp);
    canvas.addEventListener('pointercancel', this.onPointerUp);
    canvas.addEventListener('pointerleave', this.onPointerLeave);
    canvas.addEventListener('wheel', this.onWheel, { passive: false });
    canvas.addEventListener('contextmenu', this.onContextMenu);

    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onWindowBlur);
    window.addEventListener('resize', this.onWindowResize);

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.handleResize(false));
      this.resizeObserver.observe(this.container);
    }
  }

  private detachEvents(): void {
    const canvas = this.renderer?.domElement;
    if (canvas) {
      canvas.removeEventListener('pointerdown', this.onPointerDown);
      canvas.removeEventListener('pointermove', this.onPointerMove);
      canvas.removeEventListener('pointerup', this.onPointerUp);
      canvas.removeEventListener('pointercancel', this.onPointerUp);
      canvas.removeEventListener('pointerleave', this.onPointerLeave);
      canvas.removeEventListener('wheel', this.onWheel);
      canvas.removeEventListener('contextmenu', this.onContextMenu);
    }

    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onWindowBlur);
    window.removeEventListener('resize', this.onWindowResize);

    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
  }

  private readonly onWindowResize = (): void => {
    this.handleResize(false);
  };

  private readonly handleResize = (force = false): void => {
    if (!this.renderer) return;
    const width = Math.max(1, this.container.clientWidth || window.innerWidth || 1);
    const height = Math.max(1, this.container.clientHeight || window.innerHeight || 1);
    if (!force && width === this.viewportWidth && height === this.viewportHeight) return;

    this.viewportWidth = width;
    this.viewportHeight = height;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height, false);
  };

  private readonly onContextMenu = (e: MouseEvent): void => {
    e.preventDefault();
  };

  private readonly onPointerDown = (e: PointerEvent): void => {
    if (!e.isPrimary) return;
    const canvas = this.renderer?.domElement;
    if (!canvas) return;

    this.cancelFlyTo();
    this.activePointerId = e.pointerId;
    this.pointerDownX = e.clientX;
    this.pointerDownY = e.clientY;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
    this.maxDragDistSq = 0;

    if (e.button === 2 || e.button === 1 || (e.button === 0 && e.shiftKey)) {
      this.dragMode = 'orbit';
      canvas.style.cursor = 'grabbing';
    } else if (e.button === 0) {
      this.dragMode = 'pan';
      canvas.style.cursor = 'grabbing';
    } else {
      this.dragMode = 'none';
      return;
    }

    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events without active pointer
    }
  };

  private readonly onPointerMove = (e: PointerEvent): void => {
    if (!e.isPrimary) return;

    this.pointerInside = true;
    this.pointerClientX = e.clientX;
    this.pointerClientY = e.clientY;

    if (this.dragMode === 'none' || e.pointerId !== this.activePointerId) {
      this.hoverDirty = true;
      return;
    }

    const dx = e.clientX - this.lastPointerX;
    const dy = e.clientY - this.lastPointerY;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;

    const totalDx = e.clientX - this.pointerDownX;
    const totalDy = e.clientY - this.pointerDownY;
    const distSq = totalDx * totalDx + totalDy * totalDy;
    if (distSq > this.maxDragDistSq) {
      this.maxDragDistSq = distSq;
    }

    if (this.dragMode === 'pan') {
      const pitchRad = (this.currPitchDeg * Math.PI) / 180;
      const yawRad = (this.currYawDeg * Math.PI) / 180;
      const worldPerPx = (2 * this.currAlt * TAN_HALF_FOV) / Math.max(1, this.viewportHeight);

      // Right vector on XZ plane: (cos(yaw), -sin(yaw)); Forward (North at yaw=0): (-sin(yaw), -cos(yaw))
      const rightX = Math.cos(yawRad);
      const rightZ = -Math.sin(yawRad);
      const fwdX = -Math.sin(yawRad);
      const fwdZ = -Math.cos(yawRad);

      const sinPitch = Math.max(0.35, Math.sin(pitchRad));
      const panRight = -dx * worldPerPx;
      const panFwd = (dy * worldPerPx) / sinPitch;

      this.goalX += rightX * panRight + fwdX * panFwd;
      this.goalZ = clamp(
        this.goalZ + rightZ * panRight + fwdZ * panFwd,
        PLAYABLE_Z_MIN,
        PLAYABLE_Z_MAX
      );
    } else if (this.dragMode === 'orbit') {
      this.goalYawDeg -= dx * 0.28;
      this.goalPitchDeg = clamp(this.goalPitchDeg + dy * 0.24, MIN_PITCH_DEG, MAX_PITCH_DEG);
    }
  };

  private readonly onPointerUp = (e: PointerEvent): void => {
    if (e.pointerId !== this.activePointerId) return;

    const canvas = this.renderer?.domElement;
    if (canvas) {
      canvas.style.cursor = 'default';
      try {
        if (canvas.hasPointerCapture(e.pointerId)) {
          canvas.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore if already released
      }
    }

    const wasPan = this.dragMode === 'pan';
    const wasClick =
      e.type === 'pointerup' &&
      wasPan &&
      this.maxDragDistSq < CLICK_MAX_DRAG_PX * CLICK_MAX_DRAG_PX;

    this.dragMode = 'none';
    this.activePointerId = null;

    if (wasClick && this.store) {
      const hit = this.pickTerrainAtClient(e.clientX, e.clientY);
      if (hit) {
        const canonicalX = wrapWorldX(hit.x);
        const canonicalZ = clamp(hit.z, PLAYABLE_Z_MIN, PLAYABLE_Z_MAX);
        this.selectedCanonicalXZ = { x: canonicalX, z: canonicalZ };
        const info = this.store.sampleTerrainInfo(canonicalX, canonicalZ);
        this.selectedLastDemZoom = info.demZoom;
        this.callbacks.onSelectTerrain?.(info);
      }
    }

    this.hoverDirty = true;
  };

  private readonly onPointerLeave = (): void => {
    this.pointerInside = false;
    this.hoverDirty = false;
    if (this.hoverCanonicalXZ !== null) {
      this.hoverCanonicalXZ = null;
      this.callbacks.onHoverTerrain?.(null);
    }
  };

  private readonly onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    this.cancelFlyTo();

    const rawDelta = e.deltaMode === 1 ? e.deltaY * 18 : e.deltaMode === 2 ? e.deltaY * 240 : e.deltaY;
    const clampedDelta = clamp(rawDelta, -180, 180);
    const zoomFactor = Math.exp(clampedDelta * 0.00145);

    const oldAlt = this.goalAlt;
    const newAlt = clamp(oldAlt * zoomFactor, MIN_ALT, MAX_ALT);
    const ratio = newAlt / Math.max(oldAlt, 1e-6);
    this.goalAlt = newAlt;

    // Anchor zoom smoothly toward the cursor's 3D terrain hit point
    const hit = this.pickTerrainAtClient(e.clientX, e.clientY);
    if (hit && Math.abs(ratio - 1) > 1e-4) {
      const hitX = nearestWrappedX(wrapWorldX(hit.x), this.goalX);
      const hitZ = clamp(hit.z, PLAYABLE_Z_MIN, PLAYABLE_Z_MAX);

      let dx = hitX - this.goalX;
      let dz = hitZ - this.goalZ;
      const dist = Math.hypot(dx, dz);
      const maxPullDist = oldAlt * 3.2;
      if (dist > maxPullDist && dist > 1e-6) {
        const s = maxPullDist / dist;
        dx *= s;
        dz *= s;
      }

      // Full cursor lock when zooming in, gentler pullback when zooming out
      const pullWeight = ratio < 1 ? 1 - ratio : (1 - ratio) * 0.35;
      this.goalX += dx * pullWeight;
      this.goalZ = clamp(this.goalZ + dz * pullWeight, PLAYABLE_Z_MIN, PLAYABLE_Z_MAX);
    }

    this.pointerClientX = e.clientX;
    this.pointerClientY = e.clientY;
    this.hoverDirty = true;
  };

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (isEditableTarget(e.target) || isEditableTarget(document.activeElement)) return;

    switch (e.code) {
      case 'KeyW':
      case 'KeyA':
      case 'KeyS':
      case 'KeyD':
      case 'ArrowUp':
      case 'ArrowDown':
      case 'ArrowLeft':
      case 'ArrowRight':
      case 'KeyQ':
      case 'KeyE':
      case 'Equal':
      case 'NumpadAdd':
      case 'Minus':
      case 'NumpadSubtract':
        this.keysDown.add(e.code);
        this.cancelFlyTo();
        break;
      default:
        break;
    }
  };

  private readonly onKeyUp = (e: KeyboardEvent): void => {
    this.keysDown.delete(e.code);
  };

  private readonly onWindowBlur = (): void => {
    this.keysDown.clear();
    this.dragMode = 'none';
    this.activePointerId = null;
  };

  private applyKeyboardInput(dt: number): void {
    if (this.keysDown.size === 0) return;

    let moveRight = 0;
    let moveFwd = 0;

    if (this.keysDown.has('KeyW') || this.keysDown.has('ArrowUp')) moveFwd += 1;
    if (this.keysDown.has('KeyS') || this.keysDown.has('ArrowDown')) moveFwd -= 1;
    if (this.keysDown.has('KeyD') || this.keysDown.has('ArrowRight')) moveRight += 1;
    if (this.keysDown.has('KeyA') || this.keysDown.has('ArrowLeft')) moveRight -= 1;

    if (moveRight !== 0 || moveFwd !== 0) {
      const len = Math.hypot(moveRight, moveFwd);
      moveRight /= len;
      moveFwd /= len;

      const yawRad = (this.currYawDeg * Math.PI) / 180;
      const rightX = Math.cos(yawRad);
      const rightZ = -Math.sin(yawRad);
      const fwdX = -Math.sin(yawRad);
      const fwdZ = -Math.cos(yawRad);

      const panSpeed = this.currAlt * 1.15 * dt;
      this.goalX += (rightX * moveRight + fwdX * moveFwd) * panSpeed;
      this.goalZ = clamp(
        this.goalZ + (rightZ * moveRight + fwdZ * moveFwd) * panSpeed,
        PLAYABLE_Z_MIN,
        PLAYABLE_Z_MAX
      );
      this.hoverDirty = true;
    }

    if (this.keysDown.has('KeyQ')) {
      this.goalYawDeg -= 75 * dt;
    }
    if (this.keysDown.has('KeyE')) {
      this.goalYawDeg += 75 * dt;
    }
    if (this.keysDown.has('Equal') || this.keysDown.has('NumpadAdd')) {
      this.goalAlt = clamp(this.goalAlt * Math.exp(-1.55 * dt), MIN_ALT, MAX_ALT);
      this.hoverDirty = true;
    }
    if (this.keysDown.has('Minus') || this.keysDown.has('NumpadSubtract')) {
      this.goalAlt = clamp(this.goalAlt * Math.exp(1.55 * dt), MIN_ALT, MAX_ALT);
      this.hoverDirty = true;
    }
  }
}
