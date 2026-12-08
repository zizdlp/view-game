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
  computeSphereHeightScale,
  elevationToWorldY,
  getENUFrame,
  GLOBE_RADIUS,
  lerp,
  lonLatToMercatorUV,
  METERS_PER_WORLD_UNIT,
  PLAYABLE_V_MAX,
  PLAYABLE_V_MIN,
  sphereNormal,
  spherePosToLonLat,
  wrapUnit,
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

// Camera bounds on the GLOBE_RADIUS = 63.71 sphere (1 unit = 100 km)
const MIN_ALT = 0.07;
const MAX_ALT = 215.0;
const MIN_PITCH_DEG = 22.0;
const MAX_PITCH_DEG = 88.0;
const MAX_TARGET_LAT = 82.0;
const CAMERA_FOV_DEG = 45.0;
const CAMERA_FOV_RAD = (CAMERA_FOV_DEG * Math.PI) / 180;
const TAN_HALF_FOV = Math.tan(CAMERA_FOV_RAD * 0.5);
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

// Initial orbital 3D globe view (matches THEATER_PRESETS[0] 地球全景)
const INITIAL_LAT = 30.0;
const INITIAL_LON = 92.0;
const INITIAL_ALT = 168.0;
const INITIAL_PITCH_DEG = 88.0;
const INITIAL_YAW_DEG = 0.0;

// Timing & ray-march precision
const FLY_DURATION_SEC = 0.95;
const CLICK_MAX_DRAG_PX = 5;
const HOVER_INTERVAL_MS = 45;
const TELEMETRY_INTERVAL_MS = 100;
const RAYMARCH_STEPS = 32;
const RAYMARCH_REFINE_STEPS = 7;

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

interface LandmarkCacheEntry {
  landmark: EarthLandmark;
  u: number;
  v: number;
  normal: THREE.Vector3;
  orientation: THREE.Quaternion;
  isPass: boolean;
  isPassFortress: boolean;
  priority: number;
}

interface PassFortressEntry {
  landmarkIndex: number;
  landmark: EarthLandmark;
  u: number;
  v: number;
  normal: THREE.Vector3;
  group: THREE.Group;
  gem: THREE.Mesh;
  ring: THREE.Mesh;
  phase: number;
  lastScale: number;
  visible: boolean;
}

interface ReconBeaconEntry {
  pin: ReconPin;
  u: number;
  v: number;
  normal: THREE.Vector3;
  group: THREE.Group;
  diamond: THREE.Mesh;
  pulseRing: THREE.Mesh;
  phase: number;
  lastScale: number;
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

interface FlyAnimation {
  elapsed: number;
  duration: number;
  startLat: number;
  endLat: number;
  startLon: number;
  endLon: number;
  startLogAlt: number;
  endLogAlt: number;
  arcLogBoost: number;
  startPitch: number;
  endPitch: number;
  startYaw: number;
  endYaw: number;
}

interface SpherePickResult {
  lat: number;
  lon: number;
  u: number;
  v: number;
  x: number;
  y: number;
  z: number;
}

type DragMode = 'none' | 'pan' | 'orbit';

function normalizeAngleDeg(deg: number): number {
  let a = (((deg + 180) % 360) + 360) % 360 - 180;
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

function getLandmarkPriority(category: EarthLandmark['category']): number {
  if (category === 'pass' || category === 'strait') return 3;
  if (category === 'mountain') return 2;
  return 1;
}

function buildSurfaceQuaternion(latDeg: number, lonDeg: number, yawDeg = 0): THREE.Quaternion {
  const enu = getENUFrame(latDeg, lonDeg);
  const east = new THREE.Vector3(enu.east.x, enu.east.y, enu.east.z);
  const up = new THREE.Vector3(enu.up.x, enu.up.y, enu.up.z);
  const south = new THREE.Vector3(-enu.north.x, -enu.north.y, -enu.north.z);
  // Right-handed basis: east (+X) × up (+Y) = -north = south (+Z)
  const basis = new THREE.Matrix4().makeBasis(east, up, south);
  const q = new THREE.Quaternion().setFromRotationMatrix(basis);
  if (yawDeg !== 0) {
    const spin = new THREE.Quaternion().setFromAxisAngle(
      new THREE.Vector3(0, 1, 0),
      yawDeg * DEG_TO_RAD
    );
    q.multiply(spin);
  }
  return q;
}

function intersectRaySphere(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  radius: number
): { hit: boolean; t0: number; t1: number } {
  const b = ox * dx + oy * dy + oz * dz;
  const c = ox * ox + oy * oy + oz * oz - radius * radius;
  const disc = b * b - c;
  if (disc < 0) {
    return { hit: false, t0: 0, t1: 0 };
  }
  const s = Math.sqrt(disc);
  return { hit: true, t0: -b - s, t1: -b + s };
}

export class EarthScene {
  private readonly container: HTMLElement;
  private readonly callbacks: EarthSceneCallbacks;

  // Three.js core
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private renderer: THREE.WebGLRenderer | null = null;
  private readonly ambientLight: THREE.AmbientLight;
  private readonly sunLight: THREE.DirectionalLight;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly bgColor = new THREE.Color(0x040810);
  private readonly fogCanyonNatural = new THREE.Color(0x6d90ae);
  private readonly fogRegionalNatural = new THREE.Color(0x1b334d);
  private readonly fogSpace = new THREE.Color(0x040810);
  private readonly fogLowOverlay = new THREE.Color(0x1f3245);

  // Terrain engine
  private store: TerrainDataStore | null = null;
  private quadtree: QuadtreeTerrain | null = null;

  // Render settings & user control state
  private mapMode: MapMode = 'natural';
  private reliefMultiplier = 1.0;
  private sunAzimuthDeg = 315;
  private showHex = true;
  private showRoads = true;
  private hexScale: HexGridScale = 'auto';
  private showLandmarks = true;
  private showPasses = true;

  private readonly renderSettings: TerrainRenderSettings;

  // Spherical camera state (damped goal -> current)
  private currLat = INITIAL_LAT;
  private currLon = INITIAL_LON;
  private currTargetElevY = 0;
  private currAlt = INITIAL_ALT;
  private currPitchDeg = INITIAL_PITCH_DEG;
  private currYawDeg = INITIAL_YAW_DEG;

  private goalLat = INITIAL_LAT;
  private goalLon = INITIAL_LON;
  private goalAlt = INITIAL_ALT;
  private goalPitchDeg = INITIAL_PITCH_DEG;
  private goalYawDeg = INITIAL_YAW_DEG;

  private currentHeightScale = computeSphereHeightScale(INITIAL_ALT, 1.0);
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

  // Hover & selection state (in lat/lon + Mercator UV)
  private hoverLocation: { lat: number; lon: number; u: number; v: number } | null = null;
  private selectedLocation: { lat: number; lon: number; u: number; v: number } | null = null;
  private selectedLastDemZoom = -1;

  // 3D Sculptural 关隘 Fortress Gates & User Recon Beacons
  private readonly passFortressGroup = new THREE.Group();
  private readonly beaconGroup = new THREE.Group();
  private readonly passFortresses: PassFortressEntry[] = [];
  private readonly passFortressByLandmarkIndex = new Map<number, PassFortressEntry>();
  private reconPins: ReconPin[] = [];
  private beaconEntries: ReconBeaconEntry[] = [];

  // Shared 3D fortress & beacon geometries/materials
  private readonly fortWingGeo: THREE.BoxGeometry;
  private readonly fortLintelGeo: THREE.BoxGeometry;
  private readonly fortParapetGeo: THREE.BoxGeometry;
  private readonly fortTowerGeo: THREE.BoxGeometry;
  private readonly fortRoofGeo: THREE.ConeGeometry;
  private readonly fortCenterRoofGeo: THREE.ConeGeometry;
  private readonly fortBaseRingGeo: THREE.RingGeometry;
  private readonly fortPulseRingGeo: THREE.RingGeometry;
  private readonly fortSpireGeo: THREE.CylinderGeometry;
  private readonly fortGemGeo: THREE.OctahedronGeometry;
  private readonly beaconPillarGeo: THREE.CylinderGeometry;
  private readonly beaconDiamondGeo: THREE.OctahedronGeometry;

  private readonly fortStoneMat: THREE.MeshStandardMaterial;
  private readonly fortRoofMat: THREE.MeshStandardMaterial;
  private readonly fortGoldStoneMat: THREE.MeshStandardMaterial;
  private readonly fortGoldRoofMat: THREE.MeshStandardMaterial;
  private readonly fortPassRingMat: THREE.MeshBasicMaterial;
  private readonly fortPassSpireMat: THREE.MeshBasicMaterial;
  private readonly fortPassGemMat: THREE.MeshStandardMaterial;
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
  private readonly tmpVec3B = new THREE.Vector3();
  private readonly tmpCamDir = new THREE.Vector3();
  private readonly tmpCamForward = new THREE.Vector3();
  private readonly tmpToPoint = new THREE.Vector3();

  constructor(container: HTMLElement, callbacks: EarthSceneCallbacks) {
    this.container = container;
    this.callbacks = callbacks;

    this.scene = new THREE.Scene();
    this.scene.background = this.bgColor;

    this.viewportWidth = Math.max(1, container.clientWidth || window.innerWidth || 1280);
    this.viewportHeight = Math.max(1, container.clientHeight || window.innerHeight || 720);

    this.camera = new THREE.PerspectiveCamera(
      CAMERA_FOV_DEG,
      this.viewportWidth / this.viewportHeight,
      1.0,
      1800
    );

    // Omnidirectional + sunlit lighting for 3D fortress gates & golden beacon crystals
    this.ambientLight = new THREE.AmbientLight(0xe4edf8, 0.72);
    this.hemiLight = new THREE.HemisphereLight(0xf5f8ff, 0x806f58, 0.95);
    this.sunLight = new THREE.DirectionalLight(0xfff4df, 1.6);
    this.scene.add(this.ambientLight);
    this.scene.add(this.hemiLight);
    this.scene.add(this.sunLight);

    this.passFortressGroup.name = 'pass-fortresses';
    this.passFortressGroup.frustumCulled = false;
    this.beaconGroup.name = 'recon-beacons';
    this.beaconGroup.frustumCulled = false;
    this.scene.add(this.passFortressGroup);
    this.scene.add(this.beaconGroup);

    // Shared sculptural 关隘 Fortress Gate geometries
    this.fortWingGeo = new THREE.BoxGeometry(0.32, 0.36, 0.25);
    this.fortLintelGeo = new THREE.BoxGeometry(0.42, 0.18, 0.22);
    this.fortParapetGeo = new THREE.BoxGeometry(0.98, 0.08, 0.28);
    this.fortTowerGeo = new THREE.BoxGeometry(0.24, 0.44, 0.24);
    this.fortRoofGeo = new THREE.ConeGeometry(0.21, 0.18, 4);
    this.fortRoofGeo.rotateY(Math.PI * 0.25);
    this.fortCenterRoofGeo = new THREE.ConeGeometry(0.25, 0.17, 4);
    this.fortCenterRoofGeo.rotateY(Math.PI * 0.25);

    this.fortBaseRingGeo = new THREE.RingGeometry(0.46, 0.56, 28);
    this.fortBaseRingGeo.rotateX(-Math.PI * 0.5);
    this.fortPulseRingGeo = new THREE.RingGeometry(0.60, 0.67, 28);
    this.fortPulseRingGeo.rotateX(-Math.PI * 0.5);

    this.fortSpireGeo = new THREE.CylinderGeometry(0.018, 0.042, 0.68, 8, 1, true);
    this.fortSpireGeo.translate(0, 0.34, 0);
    this.fortGemGeo = new THREE.OctahedronGeometry(0.15, 0);
    this.fortGemGeo.scale(0.88, 1.45, 0.88);

    this.beaconPillarGeo = new THREE.CylinderGeometry(0.024, 0.052, 1.55, 10, 1, true);
    this.beaconPillarGeo.translate(0, 0.775, 0);
    this.beaconDiamondGeo = new THREE.OctahedronGeometry(0.21, 0);
    this.beaconDiamondGeo.scale(0.88, 1.52, 0.88);

    // Fortress & beacon materials (low metalness without envMap so stone & gold read crisply lit from all angles)
    this.fortStoneMat = new THREE.MeshStandardMaterial({
      color: 0xd2c0a4,
      emissive: 0x4a3d2b,
      emissiveIntensity: 0.48,
      metalness: 0.06,
      roughness: 0.72,
    });
    this.fortRoofMat = new THREE.MeshStandardMaterial({
      color: 0xe6b85c,
      emissive: 0x6e4a16,
      emissiveIntensity: 0.52,
      metalness: 0.16,
      roughness: 0.38,
    });
    this.fortGoldStoneMat = new THREE.MeshStandardMaterial({
      color: 0xe3ca94,
      emissive: 0x664818,
      emissiveIntensity: 0.52,
      metalness: 0.12,
      roughness: 0.5,
    });
    this.fortGoldRoofMat = new THREE.MeshStandardMaterial({
      color: 0xffe285,
      emissive: 0xc98a1c,
      emissiveIntensity: 0.62,
      metalness: 0.18,
      roughness: 0.3,
    });
    this.fortPassRingMat = new THREE.MeshBasicMaterial({
      color: 0xf2c66d,
      transparent: true,
      opacity: 0.78,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.fortPassSpireMat = new THREE.MeshBasicMaterial({
      color: 0xfad47a,
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.fortPassGemMat = new THREE.MeshStandardMaterial({
      color: 0xffe494,
      emissive: 0xe09a24,
      emissiveIntensity: 0.72,
      metalness: 0.18,
      roughness: 0.24,
    });
    this.beaconRingMat = new THREE.MeshBasicMaterial({
      color: 0xffd16b,
      transparent: true,
      opacity: 0.92,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.beaconPulseMat = new THREE.MeshBasicMaterial({
      color: 0xffe6a3,
      transparent: true,
      opacity: 0.56,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.beaconPillarMat = new THREE.MeshBasicMaterial({
      color: 0xffdc80,
      transparent: true,
      opacity: 0.9,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.beaconDiamondMatS = new THREE.MeshStandardMaterial({
      color: 0xffe994,
      emissive: 0xe8a422,
      emissiveIntensity: 0.82,
      metalness: 0.18,
      roughness: 0.22,
    });
    this.beaconDiamondMatA = new THREE.MeshStandardMaterial({
      color: 0xffcf75,
      emissive: 0xcc821e,
      emissiveIntensity: 0.68,
      metalness: 0.16,
      roughness: 0.28,
    });
    this.beaconDiamondMatDefault = new THREE.MeshStandardMaterial({
      color: 0xf0d89c,
      emissive: 0xa68238,
      emissiveIntensity: 0.55,
      metalness: 0.14,
      roughness: 0.34,
    });

    this.renderSettings = {
      mapMode: this.mapMode,
      showHex: this.showHex,
      showRoads: this.showRoads,
      hexSpacingWorld: this.computeHexSpacingWorld(this.currAlt),
      sunDir: new THREE.Vector3(),
      hoverMercUV: new THREE.Vector2(),
      selectedMercUV: new THREE.Vector2(),
      hasHover: false,
      hasSelected: false,
      cameraPos: new THREE.Vector3(),
      fogColor: this.bgColor.clone(),
    };
    this.updateSunDirection();
    this.updateAtmosphereColors();

    // Precompute landmark sphere normals, ENU orientations & output projection buffers
    this.landmarkEntries = EARTH_LANDMARKS.map((landmark) => {
      const uv = lonLatToMercatorUV(landmark.lon, landmark.lat);
      const n = sphereNormal(landmark.lat, landmark.lon);
      const isPass = landmark.category === 'pass' || landmark.category === 'strait';
      const isPassFortress = landmark.category === 'pass';
      return {
        landmark,
        u: uv.u,
        v: uv.v,
        normal: new THREE.Vector3(n.x, n.y, n.z),
        orientation: buildSurfaceQuaternion(
          landmark.lat,
          landmark.lon,
          landmark.focusYawDeg ?? 0
        ),
        isPass,
        isPassFortress,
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

    this.buildPassFortresses();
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

      // Snap initial surface elevation so frame 1 is grounded cleanly
      this.currentHeightScale = computeSphereHeightScale(this.currAlt, this.reliefMultiplier);
      const uv = lonLatToMercatorUV(this.currLon, this.currLat);
      const initElev = store.sampleElevationMeters(uv.u, uv.v).elev;
      this.currTargetElevY = elevationToWorldY(initElev, this.currentHeightScale);

      // Sync any user recon pins supplied before init completed
      this.rebuildBeacons();

      this.initialized = true;
      this.startPerfMs = performance.now();
      this.lastFrameMs = this.startPerfMs;

      // Render one synchronous frame before revealing the globe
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
    for (const entry of this.passFortresses) {
      this.passFortressGroup.remove(entry.group);
    }
    this.passFortresses.length = 0;
    this.passFortressByLandmarkIndex.clear();

    if (this.quadtree) {
      this.scene.remove(this.quadtree.group);
      this.quadtree.dispose();
      this.quadtree = null;
    }

    if (this.store) {
      this.store.dispose();
      this.store = null;
    }

    this.fortWingGeo.dispose();
    this.fortLintelGeo.dispose();
    this.fortParapetGeo.dispose();
    this.fortTowerGeo.dispose();
    this.fortRoofGeo.dispose();
    this.fortCenterRoofGeo.dispose();
    this.fortBaseRingGeo.dispose();
    this.fortPulseRingGeo.dispose();
    this.fortSpireGeo.dispose();
    this.fortGemGeo.dispose();
    this.beaconPillarGeo.dispose();
    this.beaconDiamondGeo.dispose();

    this.fortStoneMat.dispose();
    this.fortRoofMat.dispose();
    this.fortGoldStoneMat.dispose();
    this.fortGoldRoofMat.dispose();
    this.fortPassRingMat.dispose();
    this.fortPassSpireMat.dispose();
    this.fortPassGemMat.dispose();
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

  public setShowRoads(v: boolean): void {
    this.showRoads = v;
    this.renderSettings.showRoads = v;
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
    const endLat = clamp(target.lat, -MAX_TARGET_LAT, MAX_TARGET_LAT);
    const deltaLon = shortestAngleDeltaDeg(this.currLon, target.lon);
    const endLon = this.currLon + deltaLon;

    const endAlt = clamp(target.altitude ?? this.goalAlt, MIN_ALT, MAX_ALT);
    const endPitch = clamp(target.pitchDeg ?? this.goalPitchDeg, MIN_PITCH_DEG, MAX_PITCH_DEG);
    const desiredYaw = target.yawDeg ?? this.goalYawDeg;
    const endYaw = this.currYawDeg + shortestAngleDeltaDeg(this.currYawDeg, desiredYaw);

    const startLogAlt = Math.log(Math.max(this.currAlt, MIN_ALT));
    const endLogAlt = Math.log(Math.max(endAlt, MIN_ALT));

    // Gentle orbital swoop arc for long intercontinental flights while zoomed in
    const avgLatRad = ((this.currLat + endLat) * 0.5) * DEG_TO_RAD;
    const angularDistRad = Math.hypot(
      (endLat - this.currLat) * DEG_TO_RAD,
      deltaLon * DEG_TO_RAD * Math.max(0.2, Math.cos(avgLatRad))
    );
    const arcWorldDist = angularDistRad * GLOBE_RADIUS;
    const maxEndAlt = Math.max(this.currAlt, endAlt);
    let arcLogBoost = 0;
    if (arcWorldDist > maxEndAlt * 2.4) {
      const idealPeakAlt = clamp(arcWorldDist * 0.55, maxEndAlt, MAX_ALT * 0.85);
      const midLog = 0.5 * (startLogAlt + endLogAlt);
      arcLogBoost = Math.max(0, Math.log(idealPeakAlt) - midLog) * 0.6;
    }

    this.flyAnim = {
      elapsed: 0,
      duration: FLY_DURATION_SEC,
      startLat: this.currLat,
      endLat,
      startLon: this.currLon,
      endLon,
      startLogAlt,
      endLogAlt,
      arcLogBoost,
      startPitch: this.currPitchDeg,
      endPitch,
      startYaw: this.currYawDeg,
      endYaw,
    };

    this.goalLat = endLat;
    this.goalLon = endLon;
    this.goalAlt = endAlt;
    this.goalPitchDeg = endPitch;
    this.goalYawDeg = endYaw;
  }

  public togglePitchPreset(): void {
    this.cancelFlyTo();
    const effPitch = this.getEffectivePitchDeg(this.goalPitchDeg, this.goalAlt);
    if (effPitch > 64) {
      this.goalPitchDeg = 38;
      // If currently high in orbital space where pitch is auto-leveled, smoothly descend to regional tilt
      if (this.goalAlt > 44) {
        this.goalAlt = 28;
      }
    } else {
      this.goalPitchDeg = 86;
    }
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
    const clampedLat = clamp(lat, -MAX_TARGET_LAT, MAX_TARGET_LAT);
    const normLon = normalizeAngleDeg(lon);
    const uv = lonLatToMercatorUV(normLon, clampedLat);

    this.selectedLocation = { lat: clampedLat, lon: normLon, u: uv.u, v: uv.v };
    this.renderSettings.selectedMercUV.set(uv.u, uv.v);
    this.renderSettings.hasSelected = true;

    if (this.store) {
      const info = this.store.sampleTerrainInfoLatLon(clampedLat, normLon);
      this.selectedLastDemZoom = info.demZoom;
      this.callbacks.onSelectTerrain?.(info);
    }
  }

  public clearSelection(): void {
    this.selectedLocation = null;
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

    // 1. Apply held keyboard controls & update spherical camera damping / flyTo
    this.applyKeyboardInput(dt);
    this.updateCameraMotion(dt);

    // 2. Adaptive spherical radial exaggeration & grounded target elevation
    this.currentHeightScale = computeSphereHeightScale(this.currAlt, this.reliefMultiplier);
    const centerUV = lonLatToMercatorUV(this.currLon, this.currLat);
    const centerElev = this.store.sampleElevationMeters(centerUV.u, centerUV.v).elev;
    const desiredTargetElevY = elevationToWorldY(centerElev, this.currentHeightScale);
    const targetYLerp = 1 - Math.exp(-12 * dt);
    this.currTargetElevY = lerp(this.currTargetElevY, desiredTargetElevY, targetYLerp);

    // 3. Position camera using zero-gimbal-lock local ENU tangent frame
    this.applyCameraTransform();

    // 4. Update directional sunlit globe lighting, space-to-atmosphere sky, hex spacing, UV picks
    this.updateSunDirection();
    this.updateAtmosphereColors();
    this.renderSettings.hexSpacingWorld = this.computeHexSpacingWorld(this.currAlt);
    this.renderSettings.cameraPos.copy(this.camera.position);

    if (this.hoverLocation) {
      this.renderSettings.hoverMercUV.set(this.hoverLocation.u, this.hoverLocation.v);
      this.renderSettings.hasHover = true;
    } else {
      this.renderSettings.hasHover = false;
    }

    if (this.selectedLocation) {
      this.renderSettings.selectedMercUV.set(this.selectedLocation.u, this.selectedLocation.v);
      this.renderSettings.hasSelected = true;
    } else {
      this.renderSettings.hasSelected = false;
    }

    // 5. Update Spherical Quadtree LOD terrain, 3D Pass Fortress Gates & User Recon Beacons
    this.lastTileStats = this.quadtree.update(
      this.camera,
      this.currAlt,
      { lon: this.currLon, lat: this.currLat },
      timeSec,
      this.currentHeightScale,
      this.renderSettings
    );
    this.updatePassFortresses(timeSec);
    this.updateBeacons(timeSec);

    // 6. Render WebGL frame
    this.renderer.render(this.scene, this.camera);

    // 7. 60fps horizon-occluded, priority de-overlapped screen-space label projection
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

  private getEffectivePitchDeg(pitchDeg: number, altitude: number): number {
    // Auto-leveling orbital pitch: smoothly raise minimum pitch toward 88° as camera climbs into space
    const orbitalT = smoothstep(38.0, 125.0, altitude);
    const minPitch = lerp(MIN_PITCH_DEG, MAX_PITCH_DEG, orbitalT);
    return clamp(Math.max(pitchDeg, minPitch), MIN_PITCH_DEG, MAX_PITCH_DEG);
  }

  private updateCameraMotion(dt: number): void {
    if (this.flyAnim) {
      this.flyAnim.elapsed += dt;
      const rawT = clamp(this.flyAnim.elapsed / this.flyAnim.duration, 0, 1);
      const ease = 1 - Math.pow(1 - rawT, 3);

      this.currLat = clamp(
        lerp(this.flyAnim.startLat, this.flyAnim.endLat, ease),
        -MAX_TARGET_LAT,
        MAX_TARGET_LAT
      );
      this.currLon = lerp(this.flyAnim.startLon, this.flyAnim.endLon, ease);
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

      this.goalLat = this.currLat;
      this.goalLon = this.currLon;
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
      const posFactor = 1 - Math.exp(-(this.dragMode === 'pan' ? 28 : 14) * dt);
      const rotFactor = 1 - Math.exp(-(this.dragMode === 'orbit' ? 26 : 13) * dt);
      const altFactor = 1 - Math.exp(-14 * dt);

      this.goalLat = clamp(this.goalLat, -MAX_TARGET_LAT, MAX_TARGET_LAT);
      this.currLat = clamp(lerp(this.currLat, this.goalLat, posFactor), -MAX_TARGET_LAT, MAX_TARGET_LAT);
      this.currLon = lerp(this.currLon, this.goalLon, posFactor);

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

    // Seamless 360° longitude wrap across ±180° dateline
    while (this.currLon > 180) {
      this.currLon -= 360;
      this.goalLon -= 360;
      if (this.flyAnim) {
        this.flyAnim.startLon -= 360;
        this.flyAnim.endLon -= 360;
      }
    }
    while (this.currLon < -180) {
      this.currLon += 360;
      this.goalLon += 360;
      if (this.flyAnim) {
        this.flyAnim.startLon += 360;
        this.flyAnim.endLon += 360;
      }
    }

    if (!this.flyAnim && Math.abs(this.currYawDeg - this.goalYawDeg) < 0.01) {
      const normalized = normalizeAngleDeg(this.currYawDeg);
      this.currYawDeg = normalized;
      this.goalYawDeg = normalized;
    }
  }

  private applyCameraTransform(): void {
    const enu = getENUFrame(this.currLat, this.currLon);
    const effPitchDeg = this.getEffectivePitchDeg(this.currPitchDeg, this.currAlt);
    const pitchRad = effPitchDeg * DEG_TO_RAD;
    const yawRad = this.currYawDeg * DEG_TO_RAD;

    const cosYaw = Math.cos(yawRad);
    const sinYaw = Math.sin(yawRad);
    const cosPitch = Math.cos(pitchRad);
    const sinPitch = Math.sin(pitchRad);

    // Local ground surface target P on sphere
    const groundR = GLOBE_RADIUS + this.currTargetElevY;
    const px = enu.up.x * groundR;
    const py = enu.up.y * groundR;
    const pz = enu.up.z * groundR;

    // Local tangent forward direction: fwd = north * cos(yaw) + east * sin(yaw)
    const fwdX = enu.north.x * cosYaw + enu.east.x * sinYaw;
    const fwdY = enu.north.y * cosYaw + enu.east.y * sinYaw;
    const fwdZ = enu.north.z * cosYaw + enu.east.z * sinYaw;

    // Camera position: P + up * (alt * sin(pitch)) - fwd * (alt * cos(pitch))
    const upDist = this.currAlt * sinPitch;
    const backDist = this.currAlt * cosPitch;
    let camX = px + enu.up.x * upDist - fwdX * backDist;
    let camY = py + enu.up.y * upDist - fwdY * backDist;
    let camZ = pz + enu.up.z * upDist - fwdZ * backDist;

    // Prevent camera from ever clipping inside steep mountain ridges behind the target
    if (this.store) {
      const camGeo = spherePosToLonLat(camX, camY, camZ);
      const camUV = lonLatToMercatorUV(camGeo.lon, camGeo.lat);
      const camGroundElev = this.store.sampleElevationMeters(camUV.u, camUV.v).elev;
      const minCamR =
        GLOBE_RADIUS +
        elevationToWorldY(camGroundElev, this.currentHeightScale) +
        Math.max(0.014, this.currAlt * 0.06);
      if (camGeo.radius < minCamR && camGeo.radius > 1e-6) {
        const push = minCamR / camGeo.radius;
        camX *= push;
        camY *= push;
        camZ *= push;
      }
    }

    // Exact gimbal-lock-free camera up perpendicular to view ray from 22° all the way to 90°
    const camUpX = enu.up.x * cosPitch + fwdX * sinPitch;
    const camUpY = enu.up.y * cosPitch + fwdY * sinPitch;
    const camUpZ = enu.up.z * cosPitch + fwdZ * sinPitch;

    this.camera.position.set(camX, camY, camZ);
    this.camera.up.set(camUpX, camUpY, camUpZ).normalize();
    this.camera.lookAt(px, py, pz);

    // Dynamic near / far clip planes: razor-sharp at Z11 canyons, full globe + starfield (r=520) in orbit
    const desiredNear = clamp(this.currAlt * 0.008, 0.0005, 2.0);
    const starSpaceBlend = smoothstep(8.0, 35.0, this.currAlt);
    const localFar = Math.max(this.currAlt * 14.0 + 28.0, 40.0);
    const orbitalFar = Math.max(this.currAlt * 6.0 + 700.0, 860.0);
    const desiredFar = lerp(localFar, orbitalFar, starSpaceBlend);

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
    this.goalLat = this.currLat;
    this.goalLon = this.currLon;
    this.goalAlt = this.currAlt;
    this.goalPitchDeg = this.currPitchDeg;
    this.goalYawDeg = this.currYawDeg;
  }

  private updateSunDirection(): void {
    // Compute directional sunlight in target's local ENU frame so every continent is vividly lit
    // from the chosen cartographic azimuth (default 315° NW) while globe limbs show natural terminator shading.
    const enu = getENUFrame(this.currLat, this.currLon);
    const azRad = this.sunAzimuthDeg * DEG_TO_RAD;
    const orbitalT = smoothstep(18.0, 120.0, this.currAlt);
    const elRad = lerp(38.0, 48.0, orbitalT) * DEG_TO_RAD;
    const cosEl = Math.cos(elRad);
    const sinEl = Math.sin(elRad);
    const eastW = Math.sin(azRad) * cosEl;
    const northW = Math.cos(azRad) * cosEl;

    const sx = enu.east.x * eastW + enu.north.x * northW + enu.up.x * sinEl;
    const sy = enu.east.y * eastW + enu.north.y * northW + enu.up.y * sinEl;
    const sz = enu.east.z * eastW + enu.north.z * northW + enu.up.z * sinEl;

    this.renderSettings.sunDir.set(sx, sy, sz).normalize();
    this.sunLight.position.copy(this.renderSettings.sunDir).multiplyScalar(320);
    // Align hemisphere sky-up with target's local sphere normal so fortresses are evenly lit at every latitude
    this.hemiLight.position.set(enu.up.x * 200, enu.up.y * 200, enu.up.z * 200);
  }

  private updateAtmosphereColors(): void {
    // Smooth orbital ascent transition: sunlit alpine sky at canyon zoom -> deep cosmic space in orbit
    const tAlt = clamp(
      (Math.log2(Math.max(this.currAlt, 0.7)) - Math.log2(0.7)) /
        (Math.log2(52.0) - Math.log2(0.7)),
      0,
      1
    );

    if (this.mapMode === 'natural') {
      if (tAlt < 0.55) {
        this.bgColor.copy(this.fogCanyonNatural).lerp(this.fogRegionalNatural, tAlt / 0.55);
      } else {
        this.bgColor.copy(this.fogRegionalNatural).lerp(this.fogSpace, (tAlt - 0.55) / 0.45);
      }
    } else {
      this.bgColor.copy(this.fogLowOverlay).lerp(this.fogSpace, tAlt);
    }

    this.renderSettings.fogColor.copy(this.bgColor);
  }

  private computeHexSpacingWorld(altitude: number): number {
    // World units at equator on GLOBE_RADIUS = 63.71 (1 unit = 100 km -> hexSpacingKm = world * 100 * cos(lat))
    switch (this.hexScale) {
      case 'strategic':
        return 2.4;
      case 'operational':
        return 0.72;
      case 'tactical':
        return 0.18;
      case 'auto':
      default: {
        const raw = altitude * 0.085;
        const exp = clamp(Math.round(Math.log2(Math.max(raw, 0.001))), -5, 3);
        return Math.pow(2, exp);
      }
    }
  }

  // ==================== EXACT 3D SPHERE TERRAIN RAY-MARCHING PICKER ====================

  private pickSphereTerrainAtClient(clientX: number, clientY: number): SpherePickResult | null {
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

    const rMin = GLOBE_RADIUS;
    const rMax = GLOBE_RADIUS + Math.max(9200 * this.currentHeightScale, 0.02);

    const outer = intersectRaySphere(origin.x, origin.y, origin.z, dir.x, dir.y, dir.z, rMax);
    if (!outer.hit || outer.t1 <= 0) {
      return null;
    }

    const tStart = Math.max(0.0001, outer.t0);
    const inner = intersectRaySphere(origin.x, origin.y, origin.z, dir.x, dir.y, dir.z, rMin);

    let tEnd: number;
    let hitsSeaSphere = false;
    if (inner.hit && inner.t0 > 0) {
      tEnd = Math.min(inner.t0, this.camera.far);
      hitsSeaSphere = inner.t0 <= this.camera.far && inner.t0 >= tStart;
    } else {
      tEnd = Math.min(outer.t1, this.camera.far);
    }

    tEnd = Math.min(tEnd, tStart + Math.max(this.currAlt * 10.0, GLOBE_RADIUS * 2.5));
    if (tStart >= tEnd) return null;

    const sampleAtT = (t: number) => {
      const px = origin.x + dir.x * t;
      const py = origin.y + dir.y * t;
      const pz = origin.z + dir.z * t;
      const geo = spherePosToLonLat(px, py, pz);
      const uv = lonLatToMercatorUV(geo.lon, geo.lat);
      const elev = this.store!.sampleElevationMeters(uv.u, uv.v).elev;
      const surfaceR = GLOBE_RADIUS + elevationToWorldY(elev, this.currentHeightScale);
      return { px, py, pz, lat: geo.lat, lon: geo.lon, radius: geo.radius, surfaceR, u: uv.u, v: uv.v };
    };

    const startSample = sampleAtT(tStart);
    if (startSample.radius <= startSample.surfaceR) {
      return {
        lat: startSample.lat,
        lon: startSample.lon,
        u: startSample.u,
        v: startSample.v,
        x: startSample.px,
        y: startSample.py,
        z: startSample.pz,
      };
    }

    const step = (tEnd - tStart) / RAYMARCH_STEPS;
    let prevT = tStart;

    for (let i = 1; i <= RAYMARCH_STEPS; i++) {
      const t = tStart + step * i;
      const s = sampleAtT(t);
      if (s.radius <= s.surfaceR) {
        let lo = prevT;
        let hi = t;
        for (let b = 0; b < RAYMARCH_REFINE_STEPS; b++) {
          const mid = 0.5 * (lo + hi);
          const ms = sampleAtT(mid);
          if (ms.radius <= ms.surfaceR) {
            hi = mid;
          } else {
            lo = mid;
          }
        }
        const hit = sampleAtT(0.5 * (lo + hi));
        return {
          lat: hit.lat,
          lon: hit.lon,
          u: hit.u,
          v: hit.v,
          x: hit.px,
          y: hit.py,
          z: hit.pz,
        };
      }
      prevT = t;
    }

    if (hitsSeaSphere) {
      const sea = sampleAtT(tEnd);
      return {
        lat: sea.lat,
        lon: sea.lon,
        u: sea.u,
        v: sea.v,
        x: sea.px,
        y: sea.py,
        z: sea.pz,
      };
    }

    return null;
  }

  private sampleHoverAtPointer(): void {
    if (!this.store) return;
    const hit = this.pickSphereTerrainAtClient(this.pointerClientX, this.pointerClientY);
    if (!hit) {
      if (this.hoverLocation !== null) {
        this.hoverLocation = null;
        this.callbacks.onHoverTerrain?.(null);
      }
      return;
    }

    this.hoverLocation = { lat: hit.lat, lon: hit.lon, u: hit.u, v: hit.v };
    const info = this.store.sampleTerrainInfoLatLon(hit.lat, hit.lon);
    this.callbacks.onHoverTerrain?.(info);
  }

  private refreshSelectionIfDemUpgraded(): void {
    if (!this.store || !this.selectedLocation) return;
    const sample = this.store.sampleElevationMeters(this.selectedLocation.u, this.selectedLocation.v);
    if (sample.zoom !== this.selectedLastDemZoom) {
      const info = this.store.sampleTerrainInfoLatLon(
        this.selectedLocation.lat,
        this.selectedLocation.lon
      );
      this.selectedLastDemZoom = info.demZoom;
      this.callbacks.onSelectTerrain?.(info);
    }
  }

  // ==================== 3D SCULPTURAL 关隘 FORTRESS GATES & RECON BEACONS ====================

  private createFortressStructure(
    stoneMat: THREE.Material,
    roofMat: THREE.Material
  ): THREE.Group {
    const group = new THREE.Group();
    group.frustumCulled = false;

    // Left & right flanking stone bastion wings framing the pass road arch
    const leftWing = new THREE.Mesh(this.fortWingGeo, stoneMat);
    leftWing.position.set(-0.33, 0.18, 0);
    leftWing.renderOrder = 10;

    const rightWing = new THREE.Mesh(this.fortWingGeo, stoneMat);
    rightWing.position.set(0.33, 0.18, 0);
    rightWing.renderOrder = 10;

    // Overhead gatehouse lintel arch spanning the mountain road
    const lintel = new THREE.Mesh(this.fortLintelGeo, stoneMat);
    lintel.position.set(0, 0.31, 0);
    lintel.renderOrder = 10;

    // Crenellated wall walk parapet
    const parapet = new THREE.Mesh(this.fortParapetGeo, stoneMat);
    parapet.position.set(0, 0.43, 0);
    parapet.renderOrder = 10;

    // Twin corner watchtowers
    const leftTower = new THREE.Mesh(this.fortTowerGeo, stoneMat);
    leftTower.position.set(-0.35, 0.56, 0);
    leftTower.renderOrder = 10;

    const rightTower = new THREE.Mesh(this.fortTowerGeo, stoneMat);
    rightTower.position.set(0.35, 0.56, 0);
    rightTower.renderOrder = 10;

    // Swept antique-bronze watchtower & central gatehouse roofs
    const leftRoof = new THREE.Mesh(this.fortRoofGeo, roofMat);
    leftRoof.position.set(-0.35, 0.86, 0);
    leftRoof.renderOrder = 11;

    const rightRoof = new THREE.Mesh(this.fortRoofGeo, roofMat);
    rightRoof.position.set(0.35, 0.86, 0);
    rightRoof.renderOrder = 11;

    const centerRoof = new THREE.Mesh(this.fortCenterRoofGeo, roofMat);
    centerRoof.position.set(0, 0.56, 0);
    centerRoof.renderOrder = 11;

    group.add(
      leftWing,
      rightWing,
      lintel,
      parapet,
      leftTower,
      rightTower,
      leftRoof,
      rightRoof,
      centerRoof
    );

    return group;
  }

  private buildPassFortresses(): void {
    let passIdx = 0;
    for (let i = 0; i < this.landmarkEntries.length; i++) {
      const entry = this.landmarkEntries[i];
      if (!entry.isPassFortress) continue;

      const group = this.createFortressStructure(this.fortStoneMat, this.fortRoofMat);
      group.quaternion.copy(entry.orientation);

      const ring = new THREE.Mesh(this.fortBaseRingGeo, this.fortPassRingMat);
      ring.position.y = 0.03;
      ring.renderOrder = 9;

      const spire = new THREE.Mesh(this.fortSpireGeo, this.fortPassSpireMat);
      spire.position.y = 0.62;
      spire.renderOrder = 11;

      const gem = new THREE.Mesh(this.fortGemGeo, this.fortPassGemMat);
      gem.position.y = 1.44;
      gem.renderOrder = 12;

      group.add(ring, spire, gem);
      group.visible = false;
      this.passFortressGroup.add(group);

      const fort: PassFortressEntry = {
        landmarkIndex: i,
        landmark: entry.landmark,
        u: entry.u,
        v: entry.v,
        normal: entry.normal,
        group,
        gem,
        ring,
        phase: passIdx * 0.9,
        lastScale: 0.05,
        visible: false,
      };
      this.passFortresses.push(fort);
      this.passFortressByLandmarkIndex.set(i, fort);
      passIdx++;
    }
  }

  private sampleClearedRadius(u: number, v: number): number {
    if (!this.store) return GLOBE_RADIUS;
    const ringOffsetUV = clamp(this.currAlt * 0.00008, 0.00003, 0.0006);
    const centerElev = this.store.sampleElevationMeters(u, v).elev;
    const nearElev = Math.max(
      centerElev,
      this.store.sampleElevationMeters(wrapUnit(u + ringOffsetUV), v).elev,
      this.store.sampleElevationMeters(wrapUnit(u - ringOffsetUV), v).elev,
      this.store.sampleElevationMeters(u, clamp(v + ringOffsetUV, 0.001, 0.999)).elev,
      this.store.sampleElevationMeters(u, clamp(v - ringOffsetUV, 0.001, 0.999)).elev
    );
    return GLOBE_RADIUS + elevationToWorldY(lerp(centerElev, nearElev, 0.6), this.currentHeightScale);
  }

  private updatePassFortresses(timeSec: number): void {
    if (!this.store) return;

    this.passFortressGroup.visible = this.showPasses;
    if (!this.showPasses) {
      for (let i = 0; i < this.passFortresses.length; i++) {
        this.passFortresses[i].visible = false;
      }
      return;
    }

    const camR = this.camera.position.length();
    this.tmpCamDir.copy(this.camera.position).divideScalar(Math.max(camR, 1e-6));
    const cosHorizon = GLOBE_RADIUS / Math.max(camR, GLOBE_RADIUS + 0.001);
    const minDot = Math.max(-0.02, cosHorizon - 0.04);

    for (let i = 0; i < this.passFortresses.length; i++) {
      const fort = this.passFortresses[i];
      const maxFortAlt = Math.min(fort.landmark.maxAlt * 1.15, 58.0);
      const visibleByAlt = this.currAlt <= maxFortAlt;
      const onFrontHemisphere = fort.normal.dot(this.tmpCamDir) >= minDot;

      if (!visibleByAlt || !onFrontHemisphere) {
        fort.group.visible = false;
        fort.visible = false;
        continue;
      }

      const surfaceR = this.sampleClearedRadius(fort.u, fort.v);
      this.tmpVec3.copy(fort.normal).multiplyScalar(surfaceR);
      const dist = this.camera.position.distanceTo(this.tmpVec3);

      // Smoothly shrink in as you descend past maxFortAlt so fortresses never pop abruptly
      const altFade = 1 - smoothstep(maxFortAlt * 0.72, maxFortAlt, this.currAlt);
      const baseScale = clamp(dist * 0.022, 0.012, 0.95) * Math.max(0.2, altFade);

      fort.group.position.copy(fort.normal).multiplyScalar(surfaceR + baseScale * 0.04);
      fort.group.scale.setScalar(baseScale);
      fort.group.visible = true;
      fort.visible = true;
      fort.lastScale = baseScale;

      fort.gem.rotation.y = timeSec * 1.15 + fort.phase;
      fort.gem.position.y = 1.44 + Math.sin(timeSec * 2.1 + fort.phase) * 0.06;
      const ringPulse = 1.0 + 0.14 * ((Math.sin(timeSec * 1.8 + fort.phase) + 1) * 0.5);
      fort.ring.scale.setScalar(ringPulse);
    }
  }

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
      const uv = lonLatToMercatorUV(pin.lon, pin.lat);
      const n = sphereNormal(pin.lat, pin.lon);
      const normal = new THREE.Vector3(n.x, n.y, n.z);

      const group = this.createFortressStructure(
        this.fortGoldStoneMat,
        this.fortGoldRoofMat
      );
      group.quaternion.copy(buildSurfaceQuaternion(pin.lat, pin.lon, 0));

      const baseRing = new THREE.Mesh(this.fortBaseRingGeo, this.beaconRingMat);
      baseRing.position.y = 0.03;
      baseRing.renderOrder = 10;

      const pulseRing = new THREE.Mesh(this.fortPulseRingGeo, this.beaconPulseMat);
      pulseRing.position.y = 0.035;
      pulseRing.renderOrder = 10;

      const pillar = new THREE.Mesh(this.beaconPillarGeo, this.beaconPillarMat);
      pillar.position.y = 0.56;
      pillar.renderOrder = 11;

      const diamondMat =
        pin.grade === 'S'
          ? this.beaconDiamondMatS
          : pin.grade === 'A'
            ? this.beaconDiamondMatA
            : this.beaconDiamondMatDefault;
      const diamond = new THREE.Mesh(this.beaconDiamondGeo, diamondMat);
      diamond.position.y = 2.34;
      diamond.renderOrder = 12;

      group.add(baseRing, pulseRing, pillar, diamond);
      this.beaconGroup.add(group);

      return {
        pin,
        u: uv.u,
        v: uv.v,
        normal,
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

    const camR = this.camera.position.length();
    this.tmpCamDir.copy(this.camera.position).divideScalar(Math.max(camR, 1e-6));
    const cosHorizon = GLOBE_RADIUS / Math.max(camR, GLOBE_RADIUS + 0.001);
    const minDot = Math.max(-0.02, cosHorizon - 0.04);

    for (let i = 0; i < this.beaconEntries.length; i++) {
      const entry = this.beaconEntries[i];
      if (entry.normal.dot(this.tmpCamDir) < minDot) {
        entry.group.visible = false;
        continue;
      }

      const surfaceR = this.sampleClearedRadius(entry.u, entry.v);
      this.tmpVec3.copy(entry.normal).multiplyScalar(surfaceR);
      const dist = this.camera.position.distanceTo(this.tmpVec3);
      const scale = clamp(dist * 0.032, 0.015, 2.2);

      entry.group.position.copy(entry.normal).multiplyScalar(surfaceR + scale * 0.06);
      entry.group.scale.setScalar(scale);
      entry.group.visible = true;
      entry.lastScale = scale;

      entry.diamond.rotation.y = timeSec * 1.4 + entry.phase;
      entry.diamond.position.y = 2.34 + Math.sin(timeSec * 2.5 + entry.phase) * 0.1;

      const pulse = 1.0 + 0.32 * ((Math.sin(timeSec * 2.2 + entry.phase) + 1) * 0.5);
      entry.pulseRing.scale.setScalar(pulse);
    }
  }

  // ==================== 60FPS HORIZON-OCCLUDED SCREEN-SPACE LABEL PROJECTION ====================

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

    const camR = this.camera.position.length();
    this.tmpCamDir.copy(this.camera.position).divideScalar(Math.max(camR, 1e-6));
    const cosHorizon = GLOBE_RADIUS / Math.max(camR, GLOBE_RADIUS + 0.001);
    const minHorizonDot = Math.max(-0.02, cosHorizon - 0.025);
    const applyLimbFade = this.currAlt >= 15.0;
    const limbFadeEnd = Math.min(0.985, minHorizonDot + 0.08);

    this.placedLabelBoxes.length = 0;
    this.landmarkCandidates.length = 0;

    // 1. Project user Recon Pins first (highest priority) above their golden fortress crystal tip
    for (let i = 0; i < this.beaconEntries.length; i++) {
      const entry = this.beaconEntries[i];
      const out = this.projectedPins[i];

      const hemiDot = entry.normal.dot(this.tmpCamDir);
      if (!entry.group.visible || hemiDot < minHorizonDot) {
        out.visible = false;
        out.opacity = 0;
        continue;
      }

      const limbFade = applyLimbFade ? smoothstep(minHorizonDot, limbFadeEnd, hemiDot) : 1.0;
      this.tmpVec3
        .copy(entry.group.position)
        .addScaledVector(entry.normal, entry.lastScale * 2.85);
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
      const opacity = hudFade * limbFade;
      if (opacity < 0.03) {
        out.visible = false;
        out.opacity = 0;
        continue;
      }

      out.x = sx;
      out.y = sy;
      out.visible = true;
      out.opacity = opacity;
      this.placedLabelBoxes.push({ x: sx, y: sy });
    }

    // 2. Project Earth landmarks & strategic passes with strict horizon occlusion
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

      // Horizon backface culling — never project labels from the far side of Earth!
      const hemiDot = entry.normal.dot(this.tmpCamDir);
      if (hemiDot < minHorizonDot) {
        out.visible = false;
        out.opacity = 0;
        continue;
      }

      const fadeIn = smoothstep(lm.minAlt * 0.72, lm.minAlt * 1.05, this.currAlt);
      const fadeOut = 1 - smoothstep(lm.maxAlt * 0.82, lm.maxAlt * 1.25, this.currAlt);
      const limbFade = applyLimbFade ? smoothstep(minHorizonDot, limbFadeEnd, hemiDot) : 1.0;
      let opacity = fadeIn * fadeOut * limbFade;

      if (opacity < 0.02) {
        out.visible = false;
        out.opacity = 0;
        continue;
      }

      const fort = this.passFortressByLandmarkIndex.get(i);
      if (fort && fort.visible) {
        this.tmpVec3
          .copy(fort.group.position)
          .addScaledVector(fort.normal, fort.lastScale * 1.85);
      } else {
        const elev = this.store.sampleElevationMeters(entry.u, entry.v).elev;
        const radialLift =
          entry.isPass || lm.category === 'mountain'
            ? Math.min(this.currAlt * 0.014, 0.35)
            : Math.min(this.currAlt * 0.008, 0.2);
        const r = GLOBE_RADIUS + elevationToWorldY(elev, this.currentHeightScale) + radialLift;
        this.tmpVec3.copy(entry.normal).multiplyScalar(r);
      }

      this.tmpToPoint.subVectors(this.tmpVec3, this.camera.position);
      if (this.tmpToPoint.dot(this.tmpCamForward) <= 0) {
        out.visible = false;
        out.opacity = 0;
        continue;
      }

      // Gently fade distant horizon clutter when tilted low on the tactical plane
      const dist = this.tmpToPoint.length();
      if (this.currAlt < 45) {
        const horizonFade = 1 - smoothstep(this.currAlt * 3.6, this.currAlt * 6.2, dist);
        opacity *= horizonFade;
        if (opacity < 0.02) {
          out.visible = false;
          out.opacity = 0;
          continue;
        }
      }

      this.tmpVec3.project(this.camera);
      if (this.tmpVec3.z < -1 || this.tmpVec3.z > 1) {
        out.visible = false;
        out.opacity = 0;
        continue;
      }

      const sx = (this.tmpVec3.x * 0.5 + 0.5) * width;
      const sy = (-this.tmpVec3.y * 0.5 + 0.5) * height;
      if (
        sx < 24 ||
        sx > width - 24 ||
        sy < HUD_TOP_CULL_Y ||
        sy > height - HUD_BOTTOM_CULL_MARGIN
      ) {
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

  // ==================== TELEMETRY & SPHERICAL MINIMAP VIEWPORT BOUNDS ====================

  private emitTelemetry(): void {
    if (!this.callbacks.onTelemetry || !this.store) return;

    const cacheStats = this.store.getCacheStats();
    const centerLat = this.currLat;
    const centerLon = normalizeAngleDeg(this.currLon);
    const worldUnitsPerPx = (2 * this.currAlt * TAN_HALF_FOV) / Math.max(1, this.viewportHeight);
    // True 3D sphere has uniform metric scale everywhere (1 world unit = 100 km)
    const scaleMetersPerPx = worldUnitsPerPx * METERS_PER_WORLD_UNIT;
    const cosLat = Math.max(0.15, Math.cos(centerLat * DEG_TO_RAD));
    const hexSpacingKm = this.renderSettings.hexSpacingWorld * 100 * cosLat;
    const viewportBounds = this.computeViewportBounds();

    this.callbacks.onTelemetry({
      fps: Math.round(this.fpsSmoothed),
      visibleTiles: this.lastTileStats.visibleTiles,
      maxTileZoom: this.lastTileStats.maxTileZoom,
      activeLoads: cacheStats.activeLoads,
      cachedTiles: cacheStats.cachedTiles,
      cameraAlt: this.currAlt,
      cameraPitchDeg: this.getEffectivePitchDeg(this.currPitchDeg, this.currAlt),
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
    const sampleNdc: [number, number][] = [
      [-1, -1],
      [0, -1],
      [1, -1],
      [1, 0],
      [1, 1],
      [0, 1],
      [-1, 1],
      [-1, 0],
    ];

    const camR = this.camera.position.length();
    this.tmpCamDir.copy(this.camera.position).divideScalar(Math.max(camR, 1e-6));
    const horizonRad = Math.acos(clamp(GLOBE_RADIUS / Math.max(camR, GLOBE_RADIUS + 0.001), 0, 1));
    const sinH = Math.sin(horizonRad);
    const cosH = Math.cos(horizonRad);

    let minDLon = 0;
    let maxDLon = 0;
    let minV = Infinity;
    let maxV = -Infinity;

    for (let i = 0; i < sampleNdc.length; i++) {
      const [nx, ny] = sampleNdc[i];
      this.tmpNdc.set(nx, ny);
      this.raycaster.setFromCamera(this.tmpNdc, this.camera);
      const origin = this.raycaster.ray.origin;
      const dir = this.raycaster.ray.direction;

      const hit = intersectRaySphere(
        origin.x,
        origin.y,
        origin.z,
        dir.x,
        dir.y,
        dir.z,
        GLOBE_RADIUS
      );

      let px: number;
      let py: number;
      let pz: number;

      if (hit.hit && hit.t0 > 0) {
        px = origin.x + dir.x * hit.t0;
        py = origin.y + dir.y * hit.t0;
        pz = origin.z + dir.z * hit.t0;
      } else {
        // Ray missed globe into starry space -> snap onto the Earth's geometric horizon limb in that direction
        const tClosest = Math.max(0, -(origin.x * dir.x + origin.y * dir.y + origin.z * dir.z));
        this.tmpVec3.set(
          origin.x + dir.x * tClosest,
          origin.y + dir.y * tClosest,
          origin.z + dir.z * tClosest
        );
        // Project orthogonal to camDir
        const proj = this.tmpVec3.dot(this.tmpCamDir);
        this.tmpVec3B.copy(this.tmpVec3).addScaledVector(this.tmpCamDir, -proj);
        const len = this.tmpVec3B.length();
        if (len > 1e-6) {
          this.tmpVec3B.divideScalar(len);
        } else {
          this.tmpVec3B.set(1, 0, 0);
        }
        px = (this.tmpCamDir.x * cosH + this.tmpVec3B.x * sinH) * GLOBE_RADIUS;
        py = (this.tmpCamDir.y * cosH + this.tmpVec3B.y * sinH) * GLOBE_RADIUS;
        pz = (this.tmpCamDir.z * cosH + this.tmpVec3B.z * sinH) * GLOBE_RADIUS;
      }

      const geo = spherePosToLonLat(px, py, pz);
      const uv = lonLatToMercatorUV(geo.lon, geo.lat);
      if (uv.v < minV) minV = uv.v;
      if (uv.v > maxV) maxV = uv.v;

      // Avoid antipodal ±180° longitude jump when an orbital ray crosses over a pole
      const crossesPoleAntipode = Math.abs(geo.lat) > 74 && Math.abs(this.currLat) < 62 && ny !== 0;
      if (!crossesPoleAntipode) {
        const dLon = shortestAngleDeltaDeg(this.currLon, geo.lon);
        if (dLon < minDLon) minDLon = dLon;
        if (dLon > maxDLon) maxDLon = dLon;
      }
    }

    // If either geographic pole sits inside the camera's visible spherical horizon, extend v to playable pole
    const horizonDeg = horizonRad * RAD_TO_DEG;
    if (this.currLat + horizonDeg >= 82 && this.currAlt > 40) {
      minV = PLAYABLE_V_MIN;
    }
    if (this.currLat - horizonDeg <= -82 && this.currAlt > 40) {
      maxV = PLAYABLE_V_MAX;
    }

    const spanU = clamp((maxDLon - minDLon) / 360, 0.002, 1.0);
    const startLon = normalizeAngleDeg(this.currLon + minDLon);
    const uMin = wrapUnit((startLon + 180) / 360);
    const uMax = uMin + spanU;

    const vMin = clamp(minV, PLAYABLE_V_MIN, PLAYABLE_V_MAX);
    const vMax = clamp(maxV, PLAYABLE_V_MIN, PLAYABLE_V_MAX);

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

  private applyTangentPan(panRightWorld: number, panFwdWorld: number): void {
    const yawRad = this.currYawDeg * DEG_TO_RAD;
    const cosYaw = Math.cos(yawRad);
    const sinYaw = Math.sin(yawRad);

    // screenRight = east*cos(yaw) - north*sin(yaw); fwd = north*cos(yaw) + east*sin(yaw)
    const eastWorld = panRightWorld * cosYaw + panFwdWorld * sinYaw;
    const northWorld = -panRightWorld * sinYaw + panFwdWorld * cosYaw;

    const dLatDeg = (northWorld / GLOBE_RADIUS) * RAD_TO_DEG;
    const cosLat = Math.max(0.14, Math.cos(this.goalLat * DEG_TO_RAD));
    const dLonDeg = (eastWorld / (GLOBE_RADIUS * cosLat)) * RAD_TO_DEG;

    this.goalLat = clamp(this.goalLat + dLatDeg, -MAX_TARGET_LAT, MAX_TARGET_LAT);
    this.goalLon += dLonDeg;
  }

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
      const effPitchRad = this.getEffectivePitchDeg(this.currPitchDeg, this.currAlt) * DEG_TO_RAD;
      const worldPerPx = (2 * this.currAlt * TAN_HALF_FOV) / Math.max(1, this.viewportHeight);
      const sinPitch = Math.max(0.35, Math.sin(effPitchRad));

      const panRight = -dx * worldPerPx;
      const panFwd = (dy * worldPerPx) / sinPitch;
      this.applyTangentPan(panRight, panFwd);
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
      const hit = this.pickSphereTerrainAtClient(e.clientX, e.clientY);
      if (hit) {
        this.selectedLocation = { lat: hit.lat, lon: hit.lon, u: hit.u, v: hit.v };
        const info = this.store.sampleTerrainInfoLatLon(hit.lat, hit.lon);
        this.selectedLastDemZoom = info.demZoom;
        this.callbacks.onSelectTerrain?.(info);
      }
    }

    this.hoverDirty = true;
  };

  private readonly onPointerLeave = (): void => {
    this.pointerInside = false;
    this.hoverDirty = false;
    if (this.hoverLocation !== null) {
      this.hoverLocation = null;
      this.callbacks.onHoverTerrain?.(null);
    }
  };

  private readonly onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    this.cancelFlyTo();

    const rawDelta =
      e.deltaMode === 1 ? e.deltaY * 18 : e.deltaMode === 2 ? e.deltaY * 240 : e.deltaY;
    const clampedDelta = clamp(rawDelta, -180, 180);
    const zoomFactor = Math.exp(clampedDelta * 0.00145);

    const oldAlt = this.goalAlt;
    const newAlt = clamp(oldAlt * zoomFactor, MIN_ALT, MAX_ALT);
    const ratio = newAlt / Math.max(oldAlt, 1e-6);
    this.goalAlt = newAlt;

    // Anchor zoom smoothly toward the cursor's exact 3D sphere hit point
    const hit = this.pickSphereTerrainAtClient(e.clientX, e.clientY);
    if (hit && Math.abs(ratio - 1) > 1e-4) {
      let dLat = hit.lat - this.goalLat;
      let dLon = shortestAngleDeltaDeg(this.goalLon, hit.lon);

      const maxPullDeg = clamp((oldAlt / GLOBE_RADIUS) * RAD_TO_DEG * 2.2, 0.25, 65);
      const angDist = Math.hypot(dLat, dLon);
      if (angDist > maxPullDeg && angDist > 1e-6) {
        const s = maxPullDeg / angDist;
        dLat *= s;
        dLon *= s;
      }

      const pullWeight = ratio < 1 ? 1 - ratio : (1 - ratio) * 0.25;
      this.goalLat = clamp(this.goalLat + dLat * pullWeight, -MAX_TARGET_LAT, MAX_TARGET_LAT);
      this.goalLon += dLon * pullWeight;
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

      const panSpeed = Math.min(this.currAlt * 1.1, GLOBE_RADIUS * 1.15) * dt;
      this.applyTangentPan(moveRight * panSpeed, moveFwd * panSpeed);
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
