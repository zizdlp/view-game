import * as THREE from 'three';
import { HALF_WORLD, WORLD_SIZE } from './geo';
import { TerrainDataStore } from './TerrainDataStore';
import {
  SharedTerrainUniforms,
  TerrainRenderSettings,
  createSharedTerrainUniforms,
  createTileTerrainMaterial,
  mapModeToInt,
  updateSharedTerrainUniforms,
  updateTileTerrainUniforms,
} from './terrainShader';

const GRID_SEGMENTS = 64;
const MIN_ZOOM = 2;
const MAX_ZOOM = 11;
const SPLIT_THRESHOLD = 0.52;
const MAX_ACTIVE_TILES = 116;

interface QuadNode {
  z: number;
  x: number;
  y: number;
  wrapOffset: number;
  originX: number;
  originZ: number;
  tileSize: number;
  dist: number;
  score: number;
}

/**
 * Build shared 64x64 surface grid in [0,1]x[0,1] plus 4 outer skirts (aSkirt = 1)
 * with outward CCW triangle winding so every LOD boundary has zero cracks.
 */
function createSharedTileGeometry(segments: number): THREE.BufferGeometry {
  const vertsPerRow = segments + 1;
  const surfaceVertCount = vertsPerRow * vertsPerRow;
  const skirtVertCount = vertsPerRow * 4;
  const totalVerts = surfaceVertCount + skirtVertCount;

  const positions = new Float32Array(totalVerts * 3);
  const skirts = new Float32Array(totalVerts);

  // Surface vertices
  let vIdx = 0;
  for (let iz = 0; iz <= segments; iz++) {
    const v = iz / segments;
    for (let ix = 0; ix <= segments; ix++) {
      const u = ix / segments;
      positions[vIdx * 3] = u;
      positions[vIdx * 3 + 1] = 0;
      positions[vIdx * 3 + 2] = v;
      skirts[vIdx] = 0;
      vIdx++;
    }
  }

  // Skirt vertices along the 4 edges
  const northSkirtStart = vIdx;
  for (let ix = 0; ix <= segments; ix++) {
    positions[vIdx * 3] = ix / segments;
    positions[vIdx * 3 + 1] = 0;
    positions[vIdx * 3 + 2] = 0;
    skirts[vIdx] = 1;
    vIdx++;
  }

  const southSkirtStart = vIdx;
  for (let ix = 0; ix <= segments; ix++) {
    positions[vIdx * 3] = ix / segments;
    positions[vIdx * 3 + 1] = 0;
    positions[vIdx * 3 + 2] = 1;
    skirts[vIdx] = 1;
    vIdx++;
  }

  const westSkirtStart = vIdx;
  for (let iz = 0; iz <= segments; iz++) {
    positions[vIdx * 3] = 0;
    positions[vIdx * 3 + 1] = 0;
    positions[vIdx * 3 + 2] = iz / segments;
    skirts[vIdx] = 1;
    vIdx++;
  }

  const eastSkirtStart = vIdx;
  for (let iz = 0; iz <= segments; iz++) {
    positions[vIdx * 3] = 1;
    positions[vIdx * 3 + 1] = 0;
    positions[vIdx * 3 + 2] = iz / segments;
    skirts[vIdx] = 1;
    vIdx++;
  }

  const surfaceIndexCount = segments * segments * 6;
  const skirtIndexCount = segments * 4 * 6;
  const indices = new Uint32Array(surfaceIndexCount + skirtIndexCount);
  let iIdx = 0;

  // Surface quads (CCW facing +Y)
  for (let iz = 0; iz < segments; iz++) {
    const row0 = iz * vertsPerRow;
    const row1 = (iz + 1) * vertsPerRow;
    for (let ix = 0; ix < segments; ix++) {
      const a = row0 + ix;
      const b = row0 + ix + 1;
      const c = row1 + ix;
      const d = row1 + ix + 1;
      indices[iIdx++] = a;
      indices[iIdx++] = c;
      indices[iIdx++] = b;
      indices[iIdx++] = b;
      indices[iIdx++] = c;
      indices[iIdx++] = d;
    }
  }

  // North skirt (z=0, outward facing -Z)
  for (let ix = 0; ix < segments; ix++) {
    const top0 = ix;
    const top1 = ix + 1;
    const bot0 = northSkirtStart + ix;
    const bot1 = northSkirtStart + ix + 1;
    indices[iIdx++] = top0;
    indices[iIdx++] = top1;
    indices[iIdx++] = bot0;
    indices[iIdx++] = top1;
    indices[iIdx++] = bot1;
    indices[iIdx++] = bot0;
  }

  // South skirt (z=1, outward facing +Z)
  const southRow = segments * vertsPerRow;
  for (let ix = 0; ix < segments; ix++) {
    const top0 = southRow + ix;
    const top1 = southRow + ix + 1;
    const bot0 = southSkirtStart + ix;
    const bot1 = southSkirtStart + ix + 1;
    indices[iIdx++] = top0;
    indices[iIdx++] = bot0;
    indices[iIdx++] = top1;
    indices[iIdx++] = top1;
    indices[iIdx++] = bot0;
    indices[iIdx++] = bot1;
  }

  // West skirt (x=0, outward facing -X)
  for (let iz = 0; iz < segments; iz++) {
    const top0 = iz * vertsPerRow;
    const top1 = (iz + 1) * vertsPerRow;
    const bot0 = westSkirtStart + iz;
    const bot1 = westSkirtStart + iz + 1;
    indices[iIdx++] = top0;
    indices[iIdx++] = bot0;
    indices[iIdx++] = top1;
    indices[iIdx++] = top1;
    indices[iIdx++] = bot0;
    indices[iIdx++] = bot1;
  }

  // East skirt (x=1, outward facing +X)
  for (let iz = 0; iz < segments; iz++) {
    const top0 = iz * vertsPerRow + segments;
    const top1 = (iz + 1) * vertsPerRow + segments;
    const bot0 = eastSkirtStart + iz;
    const bot1 = eastSkirtStart + iz + 1;
    indices[iIdx++] = top0;
    indices[iIdx++] = top1;
    indices[iIdx++] = bot0;
    indices[iIdx++] = top1;
    indices[iIdx++] = bot1;
    indices[iIdx++] = bot0;
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('aSkirt', new THREE.BufferAttribute(skirts, 1));
  geom.setIndex(new THREE.BufferAttribute(indices, 1));
  return geom;
}

const RIVER_VERTEX_SHADER = /* glsl */ `
precision highp float;

attribute float aElevM;
attribute float aRank;

uniform float uHeightScale;
uniform float uRiverLift;
uniform float uMaxVisibleRank;

varying float vRankAlpha;

void main() {
  float y = max(aElevM, 0.0) * uHeightScale + uRiverLift;
  vec3 displaced = vec3(position.x, y, position.z);
  vRankAlpha = 1.0 - smoothstep(uMaxVisibleRank - 1.2, uMaxVisibleRank + 0.2, aRank);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(displaced, 1.0);
}
`;

const RIVER_FRAGMENT_SHADER = /* glsl */ `
precision highp float;

uniform vec3 uRiverColor;
uniform float uRiverOpacity;

varying float vRankAlpha;

void main() {
  float alpha = uRiverOpacity * vRankAlpha;
  if (alpha < 0.02) discard;
  gl_FragColor = vec4(uRiverColor, alpha);
}
`;

export class QuadtreeTerrain {
  readonly group: THREE.Group;

  private readonly store: TerrainDataStore;
  private readonly sharedGeometry: THREE.BufferGeometry;
  private readonly sharedUniforms: SharedTerrainUniforms;
  private readonly meshPool: THREE.Mesh[] = [];

  // Reusable per-frame scratch buffers (zero GC pressure)
  private readonly projScreenMatrix = new THREE.Matrix4();
  private readonly frustum = new THREE.Frustum();
  private readonly nodeBox = new THREE.Box3();
  private readonly closestPt = new THREE.Vector3();
  private readonly activeNodes: QuadNode[] = [];

  // 3D draped continental vector river lines (3 wrap copies)
  private riverGeometry: THREE.BufferGeometry | null = null;
  private riverMaterial: THREE.ShaderMaterial | null = null;
  private riverLines: THREE.LineSegments[] = [];
  private riverUVs: Float32Array | null = null;
  private riverElevAttr: THREE.BufferAttribute | null = null;
  private lastRiverRefreshTiles = -1;
  private lastRiverRefreshTime = -10;
  private riversInitialized = false;

  private readonly riverColorNatural = new THREE.Color(0x287ea8);
  private readonly riverColorOverlay = new THREE.Color(0x47bcf0);

  constructor(store: TerrainDataStore) {
    this.store = store;
    this.group = new THREE.Group();
    this.group.name = 'QuadtreeTerrainGroup';

    this.sharedGeometry = createSharedTileGeometry(GRID_SEGMENTS);
    this.sharedUniforms = createSharedTerrainUniforms(store);

    // Pre-warm initial pool of 48 tiles (grows lazily up to MAX_ACTIVE_TILES)
    for (let i = 0; i < 48; i++) {
      this.allocatePooledMesh();
    }

    this.tryBuildRivers();
  }

  private allocatePooledMesh(): THREE.Mesh {
    const mat = createTileTerrainMaterial(this.sharedUniforms, this.store);
    const mesh = new THREE.Mesh(this.sharedGeometry, mat);
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    mesh.visible = false;
    this.meshPool.push(mesh);
    this.group.add(mesh);
    return mesh;
  }

  private tryBuildRivers(): void {
    if (this.riversInitialized || this.store.rivers.length === 0) return;
    this.riversInitialized = true;

    // Count valid non-dateline-crossing line segments
    let segCount = 0;
    for (let i = 0; i < this.store.rivers.length; i++) {
      const pts = this.store.rivers[i].p;
      for (let j = 0; j < pts.length - 1; j++) {
        if (Math.abs(pts[j + 1][0] - pts[j][0]) < 0.5) {
          segCount++;
        }
      }
    }
    if (segCount === 0) return;

    const positions = new Float32Array(segCount * 2 * 3);
    const uvs = new Float32Array(segCount * 2 * 2);
    const elevs = new Float32Array(segCount * 2);
    const ranks = new Float32Array(segCount * 2);

    let v = 0;
    for (let i = 0; i < this.store.rivers.length; i++) {
      const seg = this.store.rivers[i];
      const pts = seg.p;
      const rank = seg.r;
      for (let j = 0; j < pts.length - 1; j++) {
        const [u0, v0] = pts[j];
        const [u1, v1] = pts[j + 1];
        if (Math.abs(u1 - u0) >= 0.5) continue;

        const x0 = u0 * WORLD_SIZE - HALF_WORLD;
        const z0 = v0 * WORLD_SIZE - HALF_WORLD;
        const x1 = u1 * WORLD_SIZE - HALF_WORLD;
        const z1 = v1 * WORLD_SIZE - HALF_WORLD;

        const e0 = this.store.sampleElevationMeters(u0, v0).elev;
        const e1 = this.store.sampleElevationMeters(u1, v1).elev;

        positions[v * 3] = x0;
        positions[v * 3 + 1] = 0;
        positions[v * 3 + 2] = z0;
        uvs[v * 2] = u0;
        uvs[v * 2 + 1] = v0;
        elevs[v] = e0;
        ranks[v] = rank;
        v++;

        positions[v * 3] = x1;
        positions[v * 3 + 1] = 0;
        positions[v * 3 + 2] = z1;
        uvs[v * 2] = u1;
        uvs[v * 2 + 1] = v1;
        elevs[v] = e1;
        ranks[v] = rank;
        v++;
      }
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const elevAttr = new THREE.BufferAttribute(elevs, 1);
    geom.setAttribute('aElevM', elevAttr);
    geom.setAttribute('aRank', new THREE.BufferAttribute(ranks, 1));
    this.riverGeometry = geom;
    this.riverUVs = uvs;
    this.riverElevAttr = elevAttr;
    this.lastRiverRefreshTiles = this.store.getCacheStats().cachedTiles;

    const mat = new THREE.ShaderMaterial({
      vertexShader: RIVER_VERTEX_SHADER,
      fragmentShader: RIVER_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      uniforms: {
        uHeightScale: { value: 0.0001 },
        uRiverLift: { value: 0.02 },
        uMaxVisibleRank: { value: 4.5 },
        uRiverColor: { value: this.riverColorNatural.clone() },
        uRiverOpacity: { value: 0.55 },
      },
    });
    this.riverMaterial = mat;

    for (let w = -1; w <= 1; w++) {
      const lines = new THREE.LineSegments(geom, mat);
      lines.frustumCulled = false;
      lines.renderOrder = 2;
      lines.position.set(w * WORLD_SIZE, 0, 0);
      this.riverLines.push(lines);
      this.group.add(lines);
    }
  }

  private evaluateNode(
    z: number,
    x: number,
    y: number,
    wrapOffset: number,
    maxTerrainY: number,
    camPos: THREE.Vector3
  ): QuadNode | null {
    const tileSize = WORLD_SIZE / (1 << z);
    const originX = x * tileSize - HALF_WORLD;
    const originZ = y * tileSize - HALF_WORLD;

    const minX = originX + wrapOffset;
    const maxX = minX + tileSize;
    const minZ = originZ;
    const maxZ = originZ + tileSize;
    const minY = -Math.max(tileSize * 0.055, 0.04);

    this.nodeBox.min.set(minX, minY, minZ);
    this.nodeBox.max.set(maxX, maxTerrainY, maxZ);

    if (!this.frustum.intersectsBox(this.nodeBox)) {
      return null;
    }

    this.nodeBox.clampPoint(camPos, this.closestPt);
    const dist = Math.max(this.closestPt.distanceTo(camPos), 0.001);
    const score = tileSize / dist;

    return {
      z,
      x,
      y,
      wrapOffset,
      originX,
      originZ,
      tileSize,
      dist,
      score,
    };
  }

  update(
    camera: THREE.PerspectiveCamera,
    targetWorldX: number,
    timeSec: number,
    heightScale: number,
    settings: TerrainRenderSettings
  ): { visibleTiles: number; maxTileZoom: number } {
    this.tryBuildRivers();

    // Update global shared uniforms ONCE for all pooled tile materials
    updateSharedTerrainUniforms(this.sharedUniforms, timeSec, heightScale, settings, this.store);

    // Build exact view-projection frustum
    camera.updateMatrixWorld();
    this.projScreenMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.projScreenMatrix);

    const camPos = camera.position;
    const maxTerrainY = Math.max(9200 * heightScale, 0.5);
    const baseWrap = Math.round(targetWorldX / WORLD_SIZE) * WORLD_SIZE;

    // Seed best-first LOD queue with visible z=2 root tiles across 3 horizontal world wraps
    this.activeNodes.length = 0;
    const rootGrid = 1 << MIN_ZOOM; // 4x4

    for (let wrapIdx = -1; wrapIdx <= 1; wrapIdx++) {
      const wrapOffset = baseWrap + wrapIdx * WORLD_SIZE;
      for (let ry = 0; ry < rootGrid; ry++) {
        for (let rx = 0; rx < rootGrid; rx++) {
          const node = this.evaluateNode(MIN_ZOOM, rx, ry, wrapOffset, maxTerrainY, camPos);
          if (node) {
            this.activeNodes.push(node);
          }
        }
      }
    }

    // Best-first subdivision: always refines the highest screen-space error tile first
    while (this.activeNodes.length + 3 <= MAX_ACTIVE_TILES) {
      let bestIdx = -1;
      let bestScore = SPLIT_THRESHOLD;

      for (let i = 0; i < this.activeNodes.length; i++) {
        const node = this.activeNodes[i];
        if (node.z < MAX_ZOOM && node.score > bestScore) {
          bestScore = node.score;
          bestIdx = i;
        }
      }

      if (bestIdx === -1) break;

      const parent = this.activeNodes[bestIdx];
      // Fast swap-remove
      const last = this.activeNodes.pop()!;
      if (bestIdx < this.activeNodes.length) {
        this.activeNodes[bestIdx] = last;
      }

      const childZ = parent.z + 1;
      const baseX = parent.x * 2;
      const baseY = parent.y * 2;

      for (let dy = 0; dy < 2; dy++) {
        for (let dx = 0; dx < 2; dx++) {
          const child = this.evaluateNode(
            childZ,
            baseX + dx,
            baseY + dy,
            parent.wrapOffset,
            maxTerrainY,
            camPos
          );
          if (child) {
            this.activeNodes.push(child);
          }
        }
      }
    }

    // Sort front-to-back for optimal GPU early-Z rejection
    this.activeNodes.sort((a, b) => a.dist - b.dist);

    const visibleCount = this.activeNodes.length;
    while (this.meshPool.length < visibleCount) {
      this.allocatePooledMesh();
    }

    let maxTileZoom = 3;
    for (let i = 0; i < visibleCount; i++) {
      const node = this.activeNodes[i];
      const dem = this.store.getTileDem(node.z, node.x, node.y, true);
      if (dem.sourceZoom > maxTileZoom) {
        maxTileZoom = dem.sourceZoom;
      }

      const mesh = this.meshPool[i];
      updateTileTerrainUniforms(
        mesh.material as THREE.ShaderMaterial,
        node.originX,
        node.originZ,
        node.tileSize,
        node.wrapOffset,
        node.z,
        dem
      );
      mesh.visible = true;
    }

    for (let i = visibleCount; i < this.meshPool.length; i++) {
      this.meshPool[i].visible = false;
    }

    // Update 3D draped vector rivers; lazily re-sample elevation when higher-res DEM tiles arrive
    // so rivers hug Z7-Z11 valley floors cleanly without blurry cliff blobs
    if (this.riverMaterial && this.riverLines.length === 3) {
      const camAlt = Math.max(camPos.y, 0.05);
      const cachedNow = this.store.getCacheStats().cachedTiles;
      if (
        this.riverUVs &&
        this.riverElevAttr &&
        cachedNow !== this.lastRiverRefreshTiles &&
        timeSec - this.lastRiverRefreshTime > 0.9
      ) {
        this.lastRiverRefreshTiles = cachedNow;
        this.lastRiverRefreshTime = timeSec;
        const arr = this.riverElevAttr.array as Float32Array;
        const uvs = this.riverUVs;
        for (let i = 0; i < arr.length; i++) {
          arr[i] = this.store.sampleElevationMeters(uvs[i * 2], uvs[i * 2 + 1]).elev;
        }
        this.riverElevAttr.needsUpdate = true;
      }

      const riverFadeIn = THREE.MathUtils.smoothstep(camAlt, 0.45, 2.4);
      const isOverlay = mapModeToInt(settings.mapMode) > 0;
      const opacity = riverFadeIn * (isOverlay ? 0.68 : 0.56);

      this.riverMaterial.uniforms.uHeightScale.value = heightScale;
      this.riverMaterial.uniforms.uRiverLift.value = Math.max(0.004, camAlt * 0.0018);
      this.riverMaterial.uniforms.uMaxVisibleRank.value =
        camAlt > 65 ? 3.2 : camAlt > 22 ? 4.8 : 6.4;
      (this.riverMaterial.uniforms.uRiverColor.value as THREE.Color).copy(
        isOverlay ? this.riverColorOverlay : this.riverColorNatural
      );
      this.riverMaterial.uniforms.uRiverOpacity.value = opacity;

      const showRivers = opacity > 0.02;
      for (let idx = 0; idx < 3; idx++) {
        const line = this.riverLines[idx];
        line.visible = showRivers;
        line.position.x = baseWrap + (idx - 1) * WORLD_SIZE;
      }
    }

    return {
      visibleTiles: visibleCount,
      maxTileZoom,
    };
  }

  dispose(): void {
    for (let i = 0; i < this.meshPool.length; i++) {
      const mesh = this.meshPool[i];
      (mesh.material as THREE.Material).dispose();
      this.group.remove(mesh);
    }
    this.meshPool.length = 0;
    this.sharedGeometry.dispose();

    for (let i = 0; i < this.riverLines.length; i++) {
      this.group.remove(this.riverLines[i]);
    }
    this.riverLines.length = 0;
    this.riverGeometry?.dispose();
    this.riverMaterial?.dispose();
    this.riverGeometry = null;
    this.riverMaterial = null;
    this.riverUVs = null;
    this.riverElevAttr = null;
  }
}
