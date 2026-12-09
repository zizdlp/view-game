import * as THREE from 'three';
import { ALL_CITIES } from '../data/cities';
import type { CityRegion, CityTier, CityType, CultureStyle, HistoricalCity } from '../types/city';
import { CityModelKit, disposeCityModelKit } from './cityGeoUtils';
import { buildEastAndIslamicCityKits } from './cityModelsEast';
import { buildEuropeCityKits } from './cityModelsEurope';
import { GLOBE_RADIUS, clamp, getENUFrame, lonLatToMercatorUV } from './geo';
import type { TerrainDataStore } from './TerrainDataStore';

export interface VisibleCityAnchor {
  city: HistoricalCity;
  worldPos: THREE.Vector3;
  radius: number;
  fade: number;
}

type KitKey = `${CultureStyle}:${CityType}`;

interface CityRuntimeEntry {
  city: HistoricalCity;
  kitKey: KitKey;
  u: number;
  v: number;
  east: THREE.Vector3;
  north: THREE.Vector3;
  up: THREE.Vector3;
  // Base orthonormal orientation matrix columns (X, Y=up, Z=front/seaward) computed from heading
  basisX: THREE.Vector3;
  basisZ: THREE.Vector3;
  headingRad: number;
  elevM: number;
  worldPos: THREE.Vector3;
  // Last rendered frame values (for fast picking & hover/selection rings)
  lastVisible: boolean;
  lastRadius: number;
  lastFade: number;
}

interface KitInstancedGroup {
  kitKey: KitKey;
  kit: CityModelKit;
  entries: CityRuntimeEntry[];
  masonryMesh: THREE.InstancedMesh;
  roofMesh: THREE.InstancedMesh;
  trimMesh: THREE.InstancedMesh;
  glowMesh: THREE.InstancedMesh;
}

function hashString(s: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return (h >>> 0) / 4294967296;
}

function tierFactor(tier: CityTier): number {
  if (tier === 1) return 1.32;
  if (tier === 2) return 1.0;
  return 0.78;
}

function tierFade(tier: CityTier, alt: number, isSelected: boolean): number {
  if (isSelected) {
    return alt <= 125 ? 1.0 : 0.0;
  }
  if (tier === 1) {
    if (alt > 76) return 0;
    return THREE.MathUtils.smoothstep(76 - alt, 0, 16);
  }
  if (tier === 2) {
    if (alt > 35) return 0;
    return THREE.MathUtils.smoothstep(35 - alt, 0, 11);
  }
  if (alt > 16) return 0;
  return THREE.MathUtils.smoothstep(16 - alt, 0, 6);
}

function createHighlightRing(colorHex: number, opacity: number): {
  mesh: THREE.Mesh;
  geometry: THREE.RingGeometry;
  material: THREE.MeshBasicMaterial;
} {
  // Ring lies in local XZ plane (+Y up) to match city ENU transform
  const geometry = new THREE.RingGeometry(1.06, 1.32, 36);
  geometry.rotateX(-Math.PI * 0.5);
  const material = new THREE.MeshBasicMaterial({
    color: colorHex,
    transparent: true,
    opacity,
    side: THREE.DoubleSide,
    depthWrite: false,
    depthTest: true,
    toneMapped: false,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.matrixAutoUpdate = false;
  mesh.visible = false;
  mesh.renderOrder = 3;
  return { mesh, geometry, material };
}

export class CityRenderer {
  readonly group: THREE.Group;

  private readonly store: TerrainDataStore;
  private readonly kitsMap: Partial<Record<KitKey, CityModelKit>> = {};
  private readonly kitGroups: KitInstancedGroup[] = [];
  private readonly entries: CityRuntimeEntry[] = [];
  private readonly entryById = new Map<string, CityRuntimeEntry>();

  // 4 shared lightweight materials across all 25 architectural kits
  private readonly masonryMat: THREE.MeshLambertMaterial;
  private readonly roofMat: THREE.MeshLambertMaterial;
  private readonly trimMat: THREE.MeshLambertMaterial;
  private readonly glowMat: THREE.MeshBasicMaterial;

  // Selection & hover ground rings
  private readonly selectedRing: {
    mesh: THREE.Mesh;
    geometry: THREE.RingGeometry;
    material: THREE.MeshBasicMaterial;
  };
  private readonly hoveredRing: {
    mesh: THREE.Mesh;
    geometry: THREE.RingGeometry;
    material: THREE.MeshBasicMaterial;
  };

  private visible = true;
  private typeFilter: CityType | 'all' = 'all';
  private regionFilter: CityRegion | 'all' = 'all';
  private selectedCityId: string | null = null;
  private hoveredCityId: string | null = null;

  private demInitialized = false;
  private cachedDataRevision = -1;
  private cachedHeightScaleKey = -1;

  // Zero-GC reusable frame scratch objects
  private readonly projScreenMatrix = new THREE.Matrix4();
  private readonly frustum = new THREE.Frustum();
  private readonly tempSphere = new THREE.Sphere();
  private readonly tempMat4 = new THREE.Matrix4();
  private readonly tempCenter = new THREE.Vector3();
  private readonly tempClosest = new THREE.Vector3();
  private readonly visibleAnchors: VisibleCityAnchor[] = [];

  constructor(store: TerrainDataStore) {
    this.store = store;
    this.group = new THREE.Group();
    this.group.name = 'HistoricalCities1400Group';

    this.masonryMat = new THREE.MeshLambertMaterial({
      vertexColors: true,
      emissive: new THREE.Color(0x28211a),
      emissiveIntensity: 0.34,
    });
    this.roofMat = new THREE.MeshLambertMaterial({
      vertexColors: true,
      emissive: new THREE.Color(0x221b14),
      emissiveIntensity: 0.28,
    });
    this.trimMat = new THREE.MeshLambertMaterial({
      vertexColors: true,
      emissive: new THREE.Color(0x3a2e16),
      emissiveIntensity: 0.42,
    });
    this.glowMat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      toneMapped: false,
    });

    // Assemble all 25 cultural x functional 3D city model kits
    const eastIslamicKits = buildEastAndIslamicCityKits();
    const europeKits = buildEuropeCityKits();
    Object.assign(this.kitsMap, eastIslamicKits, europeKits);

    const fallbackKit =
      this.kitsMap['east_asian:capital'] ??
      this.kitsMap['european_west:capital'] ??
      Object.values(this.kitsMap)[0];

    // Group cities by (culture, type) kit
    const grouped = new Map<KitKey, CityRuntimeEntry[]>();

    for (let i = 0; i < ALL_CITIES.length; i++) {
      const city = ALL_CITIES[i];
      const kitKey: KitKey = `${city.culture}:${city.type}`;
      const { u, v } = lonLatToMercatorUV(city.lon, city.lat);
      const enu = getENUFrame(city.lat, city.lon);

      const east = new THREE.Vector3(enu.east.x, enu.east.y, enu.east.z);
      const north = new THREE.Vector3(enu.north.x, enu.north.y, enu.north.z);
      const up = new THREE.Vector3(enu.up.x, enu.up.y, enu.up.z);

      // Default heading: explicit seaHeadingDeg if set, otherwise classic South-facing (180°) with gentle organic variation
      let headingDeg: number;
      if (typeof city.seaHeadingDeg === 'number' && Number.isFinite(city.seaHeadingDeg)) {
        headingDeg = city.seaHeadingDeg;
      } else {
        const jitter = (hashString(city.id) - 0.5) * (city.type === 'capital' ? 28 : 68);
        headingDeg = 180 + jitter;
      }

      const entry: CityRuntimeEntry = {
        city,
        kitKey,
        u,
        v,
        east,
        north,
        up,
        basisX: new THREE.Vector3(),
        basisZ: new THREE.Vector3(),
        headingRad: (headingDeg * Math.PI) / 180,
        elevM: 0,
        worldPos: up.clone().multiplyScalar(GLOBE_RADIUS),
        lastVisible: false,
        lastRadius: 0,
        lastFade: 0,
      };
      this.computeBasisFromHeading(entry);

      this.entries.push(entry);
      this.entryById.set(city.id, entry);

      let list = grouped.get(kitKey);
      if (!list) {
        list = [];
        grouped.set(kitKey, list);
      }
      list.push(entry);
    }

    // Build 4 InstancedMeshes per non-empty kit group
    for (const [kitKey, list] of grouped.entries()) {
      const kit = this.kitsMap[kitKey] ?? fallbackKit;
      if (!kit || list.length === 0) continue;

      const count = list.length;
      const makeInstanced = (
        geom: THREE.BufferGeometry,
        mat: THREE.Material,
        renderOrder: number
      ): THREE.InstancedMesh => {
        const mesh = new THREE.InstancedMesh(geom, mat, count);
        mesh.count = 0;
        mesh.visible = false;
        mesh.frustumCulled = false;
        mesh.renderOrder = renderOrder;
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        this.group.add(mesh);
        return mesh;
      };

      const masonryMesh = makeInstanced(kit.masonry, this.masonryMat, 1);
      const roofMesh = makeInstanced(kit.roof, this.roofMat, 1);
      const trimMesh = makeInstanced(kit.trim, this.trimMat, 1);
      const glowMesh = makeInstanced(kit.glow, this.glowMat, 2);

      this.kitGroups.push({
        kitKey,
        kit,
        entries: list,
        masonryMesh,
        roofMesh,
        trimMesh,
        glowMesh,
      });
    }

    // Ground highlight rings for selected & hovered cities
    this.selectedRing = createHighlightRing(0xffd466, 0.88);
    this.hoveredRing = createHighlightRing(0x9be8ff, 0.65);
    this.group.add(this.selectedRing.mesh, this.hoveredRing.mesh);
  }

  /**
   * Compute right-handed ENU orientation axes (basisX, up, basisZ) from entry.headingRad.
   * Compass convention: 0 = North, +PI/2 = East, PI = South, 3PI/2 = West.
   * Guarantees det([basisX, up, basisZ]) = +1 (basisX x up = basisZ).
   */
  private computeBasisFromHeading(entry: CityRuntimeEntry): void {
    const ch = Math.cos(entry.headingRad);
    const sh = Math.sin(entry.headingRad);
    // Z_axis (+Z front/seaward) = N * cos(h) + E * sin(h)
    entry.basisZ
      .set(
        entry.north.x * ch + entry.east.x * sh,
        entry.north.y * ch + entry.east.y * sh,
        entry.north.z * ch + entry.east.z * sh
      )
      .normalize();
    // X_axis = up x Z_axis = -E * cos(h) + N * sin(h)
    entry.basisX
      .set(
        -entry.east.x * ch + entry.north.x * sh,
        -entry.east.y * ch + entry.north.y * sh,
        -entry.east.z * ch + entry.north.z * sh
      )
      .normalize();
  }

  /**
   * Auto-detect open-sea compass direction for coastal ports without explicit seaHeadingDeg
   * by sampling DEM across 16 compass directions at 12 km, 24 km, and 42 km radii.
   */
  private detectSeaHeadingRad(lat: number, lon: number): number | null {
    const cosLat = Math.max(0.2, Math.cos((lat * Math.PI) / 180));
    const radiiKm = [12, 24, 42];
    const radiusWeights = [3.0, 2.2, 1.5];

    let sumSin = 0;
    let sumCos = 0;
    let totalW = 0;

    for (let k = 0; k < 16; k++) {
      const h = (k / 16) * Math.PI * 2;
      const sinH = Math.sin(h);
      const cosH = Math.cos(h);
      let dirScore = 0;

      for (let ri = 0; ri < radiiKm.length; ri++) {
        const rKm = radiiKm[ri];
        const sLat = clamp(lat + (rKm / 111.32) * cosH, -84, 84);
        const sLon = lon + (rKm / (111.32 * cosLat)) * sinH;
        const { u, v } = lonLatToMercatorUV(sLon, sLat);
        const elev = this.store.sampleElevationMeters(u, v).elev;

        if (elev <= 0) {
          const depthBonus = clamp(-elev / 320, 0, 1) * 0.55;
          dirScore += radiusWeights[ri] * (1 + depthBonus);
        } else if (elev < 14) {
          dirScore += radiusWeights[ri] * 0.12;
        }
      }

      if (dirScore > 0) {
        sumSin += dirScore * sinH;
        sumCos += dirScore * cosH;
        totalW += dirScore;
      }
    }

    if (totalW < 0.8 || Math.hypot(sumSin, sumCos) < 0.15) {
      return null;
    }
    return Math.atan2(sumSin, sumCos);
  }

  /**
   * Call once after `store.loadBaseAssets()` finishes so every city samples real Earth DEM
   * elevation and coastal ports automatically aim their breakwaters & ships straight out to sea!
   */
  initAfterDemLoaded(): void {
    this.demInitialized = true;
    for (let i = 0; i < this.entries.length; i++) {
      const entry = this.entries[i];
      entry.elevM = this.store.sampleElevationMeters(entry.u, entry.v).elev;

      if (
        entry.city.type === 'port' &&
        (typeof entry.city.seaHeadingDeg !== 'number' || !Number.isFinite(entry.city.seaHeadingDeg))
      ) {
        const autoHeading = this.detectSeaHeadingRad(entry.city.lat, entry.city.lon);
        if (autoHeading !== null) {
          entry.headingRad = autoHeading;
          this.computeBasisFromHeading(entry);
        }
      }
    }
    this.cachedDataRevision = this.store.getDataRevision();
    this.cachedHeightScaleKey = -1; // force worldPos refresh on next update
  }

  setVisible(v: boolean): void {
    this.visible = v;
    this.group.visible = v;
    if (!v) {
      this.visibleAnchors.length = 0;
      this.selectedRing.mesh.visible = false;
      this.hoveredRing.mesh.visible = false;
    }
  }

  setTypeFilter(filter: CityType | 'all'): void {
    this.typeFilter = filter;
  }

  setRegionFilter(filter: CityRegion | 'all'): void {
    this.regionFilter = filter;
  }

  setSelectedCityId(id: string | null): void {
    this.selectedCityId = id;
  }

  setHoveredCityId(id: string | null): void {
    this.hoveredCityId = id;
  }

  private refreshElevationsIfNeeded(heightScale: number): void {
    const rev = this.store.getDataRevision();
    const hsKey = Math.round(heightScale * 1e6);

    const demChanged = rev !== this.cachedDataRevision;
    const scaleChanged = hsKey !== this.cachedHeightScaleKey;

    if (!demChanged && !scaleChanged) return;

    if (demChanged) {
      for (let i = 0; i < this.entries.length; i++) {
        const e = this.entries[i];
        e.elevM = this.store.sampleElevationMeters(e.u, e.v).elev;
      }
      this.cachedDataRevision = rev;
    }

    for (let i = 0; i < this.entries.length; i++) {
      const e = this.entries[i];
      // Ports & low coastal cities sit cleanly at >= 0m sea level
      const dispR = GLOBE_RADIUS + Math.max(e.elevM, 0) * heightScale;
      e.worldPos.set(e.up.x * dispR, e.up.y * dispR, e.up.z * dispR);
    }
    this.cachedHeightScaleKey = hsKey;
  }

  private writeCityMatrix(entry: CityRuntimeEntry, scale: number, out: THREE.Matrix4): void {
    const bx = entry.basisX;
    const by = entry.up;
    const bz = entry.basisZ;
    const p = entry.worldPos;
    const m = out.elements;
    // Column-major 4x4 affine transform [bx*s, by*s, bz*s, p]
    m[0] = bx.x * scale;
    m[1] = bx.y * scale;
    m[2] = bx.z * scale;
    m[3] = 0;
    m[4] = by.x * scale;
    m[5] = by.y * scale;
    m[6] = by.z * scale;
    m[7] = 0;
    m[8] = bz.x * scale;
    m[9] = bz.y * scale;
    m[10] = bz.z * scale;
    m[11] = 0;
    m[12] = p.x;
    m[13] = p.y;
    m[14] = p.z;
    m[15] = 1;
  }

  update(
    camera: THREE.PerspectiveCamera,
    cameraAltitude: number,
    heightScale: number,
    timeSec: number
  ): { visibleCities: number } {
    if (!this.visible) {
      this.visibleAnchors.length = 0;
      return { visibleCities: 0 };
    }

    if (!this.demInitialized && this.store.baseDemTexture !== null) {
      this.initAfterDemLoaded();
    }

    this.refreshElevationsIfNeeded(heightScale);

    const safeAlt = Math.max(cameraAltitude, 0.05);
    // Smooth world scale: ~7.6 km realistic footprint at deep canyon zoom up to crisp continental miniatures
    const baseScale = clamp(safeAlt * 0.022, 0.038, 0.62);

    camera.updateMatrixWorld();
    this.projScreenMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.projScreenMatrix);

    const camPos = camera.position;
    const camDistOrigin = Math.max(camPos.length(), GLOBE_RADIUS + 0.01);
    const invCamDist = 1 / camDistOrigin;
    const camDirX = camPos.x * invCamDist;
    const camDirY = camPos.y * invCamDist;
    const camDirZ = camPos.z * invCamDist;
    const horizonAng = Math.acos(clamp(GLOBE_RADIUS / camDistOrigin, -1, 1));
    const minHorizonCos = Math.cos(Math.min(Math.PI, horizonAng + 0.08));

    this.visibleAnchors.length = 0;
    let totalVisible = 0;

    let selectedEntry: CityRuntimeEntry | null = null;
    let hoveredEntry: CityRuntimeEntry | null = null;

    for (let g = 0; g < this.kitGroups.length; g++) {
      const grp = this.kitGroups[g];
      const list = grp.entries;
      let instCount = 0;

      for (let i = 0; i < list.length; i++) {
        const entry = list[i];
        const city = entry.city;
        entry.lastVisible = false;

        const isSelected = city.id === this.selectedCityId;
        const isHovered = city.id === this.hoveredCityId;

        if (!isSelected) {
          if (this.typeFilter !== 'all' && city.type !== this.typeFilter) continue;
          if (this.regionFilter !== 'all' && city.region !== this.regionFilter) continue;
        }

        const fade = tierFade(city.tier, safeAlt, isSelected);
        if (fade <= 0.008) continue;

        // Back-face horizon cull on sphere
        const dotCam = entry.up.x * camDirX + entry.up.y * camDirY + entry.up.z * camDirZ;
        if (dotCam < minHorizonCos) continue;

        const highlightBoost = isSelected ? 1.12 : isHovered ? 1.06 : 1.0;
        const scale = baseScale * tierFactor(city.tier) * (0.38 + 0.62 * fade) * highlightBoost;

        // Frustum cull with generous bounding sphere covering spires & breakwaters
        this.tempSphere.center.copy(entry.worldPos);
        this.tempSphere.radius = scale * 1.65;
        if (!this.frustum.intersectsSphere(this.tempSphere)) continue;

        this.writeCityMatrix(entry, scale, this.tempMat4);
        grp.masonryMesh.setMatrixAt(instCount, this.tempMat4);
        grp.roofMesh.setMatrixAt(instCount, this.tempMat4);
        grp.trimMesh.setMatrixAt(instCount, this.tempMat4);
        grp.glowMesh.setMatrixAt(instCount, this.tempMat4);
        instCount++;

        entry.lastVisible = true;
        entry.lastRadius = scale;
        entry.lastFade = fade;

        this.visibleAnchors.push({
          city,
          worldPos: entry.worldPos,
          radius: scale,
          fade,
        });

        if (isSelected) selectedEntry = entry;
        if (isHovered && !isSelected) hoveredEntry = entry;
      }

      grp.masonryMesh.count = instCount;
      grp.roofMesh.count = instCount;
      grp.trimMesh.count = instCount;
      grp.glowMesh.count = instCount;

      const hasAny = instCount > 0;
      grp.masonryMesh.visible = hasAny;
      grp.roofMesh.visible = hasAny;
      grp.trimMesh.visible = hasAny;
      grp.glowMesh.visible = hasAny;

      if (hasAny) {
        grp.masonryMesh.instanceMatrix.needsUpdate = true;
        grp.roofMesh.instanceMatrix.needsUpdate = true;
        grp.trimMesh.instanceMatrix.needsUpdate = true;
        grp.glowMesh.instanceMatrix.needsUpdate = true;
        totalVisible += instCount;
      }
    }

    // Update golden selection ring & pale-cyan hover ring upright on sphere surface
    if (selectedEntry) {
      const pulse = 1.0 + 0.06 * Math.sin(timeSec * 3.2);
      const ringScale = selectedEntry.lastRadius * pulse;
      const lift = Math.max(0.008, selectedEntry.lastRadius * 0.08);
      this.writeCityMatrix(selectedEntry, ringScale, this.tempMat4);
      this.tempMat4.elements[12] += selectedEntry.up.x * lift;
      this.tempMat4.elements[13] += selectedEntry.up.y * lift;
      this.tempMat4.elements[14] += selectedEntry.up.z * lift;
      this.selectedRing.mesh.matrix.copy(this.tempMat4);
      this.selectedRing.mesh.matrixWorldNeedsUpdate = true;
      this.selectedRing.mesh.visible = true;
    } else {
      this.selectedRing.mesh.visible = false;
    }

    if (hoveredEntry) {
      const ringScale = hoveredEntry.lastRadius * 1.02;
      const lift = Math.max(0.006, hoveredEntry.lastRadius * 0.06);
      this.writeCityMatrix(hoveredEntry, ringScale, this.tempMat4);
      this.tempMat4.elements[12] += hoveredEntry.up.x * lift;
      this.tempMat4.elements[13] += hoveredEntry.up.y * lift;
      this.tempMat4.elements[14] += hoveredEntry.up.z * lift;
      this.hoveredRing.mesh.matrix.copy(this.tempMat4);
      this.hoveredRing.mesh.matrixWorldNeedsUpdate = true;
      this.hoveredRing.mesh.visible = true;
    } else {
      this.hoveredRing.mesh.visible = false;
    }

    return { visibleCities: totalVisible };
  }

  /**
   * Fast ray-sphere picking over currently visible cities (prefers closest foreground city).
   */
  pickCity(
    ray: THREE.Ray,
    _camera: THREE.PerspectiveCamera,
    cameraAltitude: number
  ): HistoricalCity | null {
    if (!this.visible || this.visibleAnchors.length === 0) return null;

    const minPickR = Math.max(0.035, cameraAltitude * 0.016);
    let bestCity: HistoricalCity | null = null;
    let bestScore = Infinity;

    for (let i = 0; i < this.visibleAnchors.length; i++) {
      const anchor = this.visibleAnchors[i];
      const entry = this.entryById.get(anchor.city.id);
      if (!entry || !entry.lastVisible) continue;

      // Center pick sphere slightly above ground so tall spires/keeps & footprints pick effortlessly
      const lift = anchor.radius * 0.42;
      this.tempCenter.set(
        entry.worldPos.x + entry.up.x * lift,
        entry.worldPos.y + entry.up.y * lift,
        entry.worldPos.z + entry.up.z * lift
      );

      const pickR = Math.max(anchor.radius * 1.18, minPickR);
      const t = ray.direction.dot(this.tempClosest.subVectors(this.tempCenter, ray.origin));
      if (t <= 0) continue;

      const distSq = ray.distanceSqToPoint(this.tempCenter);
      if (distSq <= pickR * pickR) {
        // Tie-break closely aligned cities by distance to camera + perpendicular accuracy
        const score = t + Math.sqrt(distSq) * 2.5;
        if (score < bestScore) {
          bestScore = score;
          bestCity = anchor.city;
        }
      }
    }

    return bestCity;
  }

  getCityWorldPos(cityId: string, out: THREE.Vector3): boolean {
    const entry = this.entryById.get(cityId);
    if (!entry) return false;
    out.copy(entry.worldPos);
    return true;
  }

  getVisibleCityAnchors(): VisibleCityAnchor[] {
    return this.visibleAnchors;
  }

  dispose(): void {
    const disposedKits = new Set<CityModelKit>();
    for (let i = 0; i < this.kitGroups.length; i++) {
      const grp = this.kitGroups[i];
      this.group.remove(grp.masonryMesh, grp.roofMesh, grp.trimMesh, grp.glowMesh);
      grp.masonryMesh.dispose();
      grp.roofMesh.dispose();
      grp.trimMesh.dispose();
      grp.glowMesh.dispose();
      if (!disposedKits.has(grp.kit)) {
        disposedKits.add(grp.kit);
        disposeCityModelKit(grp.kit);
      }
    }
    this.kitGroups.length = 0;

    // Also dispose any unused kit in kitsMap
    for (const kit of Object.values(this.kitsMap)) {
      if (kit && !disposedKits.has(kit)) {
        disposedKits.add(kit);
        disposeCityModelKit(kit);
      }
    }

    this.masonryMat.dispose();
    this.roofMat.dispose();
    this.trimMat.dispose();
    this.glowMat.dispose();

    this.group.remove(this.selectedRing.mesh, this.hoveredRing.mesh);
    this.selectedRing.geometry.dispose();
    this.selectedRing.material.dispose();
    this.hoveredRing.geometry.dispose();
    this.hoveredRing.material.dispose();
  }
}
