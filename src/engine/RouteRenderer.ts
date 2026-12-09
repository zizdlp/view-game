import * as THREE from 'three';
import type { ComputedRoute, RouteEndpoint } from '../types/route';
import {
  clamp,
  elevationToWorldY,
  getENUFrame,
  GLOBE_RADIUS,
  haversineKm,
  lerp,
  lonLatToMercatorUV,
  sphereNormal,
  wrapUnit,
} from './geo';
import type { TerrainDataStore } from './TerrainDataStore';

const ROUTE_RIBBON_VERTEX_SHADER = /* glsl */ `
attribute vec3 aNormal;
attribute vec3 aSideDir;
attribute vec2 aUv;
attribute float aProgress;

uniform float uWidthPerDist;
uniform float uMinHalfWidth;
uniform float uMaxHalfWidth;
uniform float uLiftPerDist;
uniform float uMinLift;
uniform float uMaxLift;
uniform float uActive;

varying vec2 vUv;
varying float vProgress;
varying float vHorizonDot;

void main() {
  float camDist = length(cameraPosition - position);

  // Perspective-consistent screen ribbon width & z-fighting-free radial lift
  float halfWidth = clamp(camDist * uWidthPerDist, uMinHalfWidth, uMaxHalfWidth);
  halfWidth *= mix(0.66, 1.08, uActive);

  float lift = clamp(camDist * uLiftPerDist, uMinLift, uMaxLift);
  lift *= mix(0.76, 1.32, uActive);

  vec3 displaced = position + aNormal * lift + aSideDir * halfWidth;

  vec3 viewDir = normalize(cameraPosition - displaced);
  vHorizonDot = dot(aNormal, viewDir);

  vUv = aUv;
  vProgress = aProgress;

  gl_Position = projectionMatrix * modelViewMatrix * vec4(displaced, 1.0);
}
`;

const ROUTE_RIBBON_FRAGMENT_SHADER = /* glsl */ `
uniform vec3 uColor;
uniform float uTime;
uniform float uActive;
uniform float uPatternPeriod;

varying vec2 vUv;
varying float vProgress;
varying float vHorizonDot;

void main() {
  float across = (vUv.x - 0.5) * 2.0;
  float absX = abs(across);

  // Cleanly fade grazing fragments at the planetary horizon limb
  float limbFade = smoothstep(-0.04, 0.12, vHorizonDot);
  if (limbFade <= 0.005) discard;

  float period = max(uPatternPeriod, 0.004);
  float arcCoord = vUv.y / period;

  if (uActive > 0.5) {
    // Active selected route: crisp dark outline casing + bright core + animated A -> B chevrons
    float outerAlpha = 1.0 - smoothstep(0.84, 1.0, absX);
    float coreMask = 1.0 - smoothstep(0.56, 0.68, absX);
    float innerHot = 1.0 - smoothstep(0.0, 0.34, absX);

    // Directional chevron arrow pointing along +vUv.y (Start A -> End B)
    float chevPhase = fract(arcCoord + absX * 0.48 - uTime * 1.25);
    float chevLead = smoothstep(0.32, 0.64, chevPhase) * (1.0 - smoothstep(0.64, 0.78, chevPhase));
    float chevTail = smoothstep(0.08, 0.62, chevPhase) * 0.32;
    float chevGlow = (chevLead * 0.92 + chevTail) * (1.0 - smoothstep(0.46, 0.64, absX));

    // Gentle traveling pulse wave along route length A -> B
    float flowWave = 0.5 + 0.5 * sin(vProgress * 22.0 - uTime * 3.0);
    float waveBoost = mix(0.92, 1.14, flowWave);

    vec3 darkCasing = vec3(0.06, 0.07, 0.10);
    vec3 coreColor = uColor * waveBoost;
    vec3 hotTint = mix(uColor, vec3(1.0, 0.98, 0.90), 0.72);
    vec3 litCore = mix(coreColor, hotTint, innerHot * 0.36 + chevGlow * 0.74);

    vec3 finalRgb = mix(darkCasing, litCore, coreMask);
    float rimGlow = smoothstep(0.76, 0.92, absX) * (1.0 - smoothstep(0.92, 1.0, absX));
    finalRgb += uColor * rimGlow * 0.34;

    float alpha = outerAlpha * mix(0.92, 0.98, coreMask) * limbFade;
    gl_FragColor = vec4(finalRgb, alpha);
  } else {
    // Unselected alternative routes: semi-translucent dashed ribbon for effortless comparison
    float dashPhase = fract(arcCoord * 0.92 - uTime * 0.24);
    float dashMask = smoothstep(0.04, 0.12, dashPhase) * (1.0 - smoothstep(0.58, 0.66, dashPhase));
    if (dashMask <= 0.01) discard;

    float outerAlpha = 1.0 - smoothstep(0.82, 1.0, absX);
    float coreMask = 1.0 - smoothstep(0.54, 0.70, absX);

    vec3 darkCasing = vec3(0.07, 0.09, 0.13);
    vec3 softCore = mix(uColor, vec3(0.92, 0.95, 1.0), 0.14);
    vec3 finalRgb = mix(darkCasing, softCore, coreMask);

    float alpha = outerAlpha * dashMask * mix(0.48, 0.64, coreMask) * limbFade;
    gl_FragColor = vec4(finalRgb, alpha);
  }
}
`;

interface RouteRibbonRecord {
  route: ComputedRoute;
  mesh: THREE.Mesh;
  geometry: THREE.BufferGeometry;
  material: THREE.ShaderMaterial;
  totalArcLen: number;
  pickPoints: Float32Array;
  pickNormals: Float32Array;
  pickCount: number;
}

interface EndpointBeaconRig {
  root: THREE.Group;
  pulseRing: THREE.Mesh;
  pulseMat: THREE.MeshBasicMaterial;
  crystal: THREE.Mesh;
  orbitRing: THREE.Mesh | null;
  beam: THREE.Mesh;
  endpoint: RouteEndpoint | null;
  u: number;
  v: number;
  normal: THREE.Vector3;
  orientation: THREE.Quaternion;
  cachedSurfaceR: number;
  cachedDataRev: number;
  cachedHeightScale: number;
}

function buildSurfaceQuaternion(latDeg: number, lonDeg: number): THREE.Quaternion {
  const enu = getENUFrame(latDeg, lonDeg);
  const east = new THREE.Vector3(enu.east.x, enu.east.y, enu.east.z);
  const up = new THREE.Vector3(enu.up.x, enu.up.y, enu.up.z);
  const south = new THREE.Vector3(-enu.north.x, -enu.north.y, -enu.north.z);
  const basis = new THREE.Matrix4().makeBasis(east, up, south);
  return new THREE.Quaternion().setFromRotationMatrix(basis);
}

export class RouteRenderer {
  readonly group: THREE.Group;

  private readonly store: TerrainDataStore;
  private readonly ribbonsGroup: THREE.Group;
  private readonly beaconsGroup: THREE.Group;

  private routes: ComputedRoute[] = [];
  private activeRouteId: string | null = null;
  private ribbonRecords: RouteRibbonRecord[] = [];
  private ribbonsDirty = false;
  private lastBuiltDataRev = -1;
  private lastBuiltHeightScale = -1;

  private startRig: EndpointBeaconRig;
  private endRig: EndpointBeaconRig;
  private sharedDisposables: Array<{ dispose: () => void }> = [];

  // Reusable math temporaries (zero per-frame allocations)
  private readonly tmpCamDir = new THREE.Vector3();
  private readonly tmpWorldPos = new THREE.Vector3();
  private readonly tmpP0 = new THREE.Vector3();
  private readonly tmpP1 = new THREE.Vector3();
  private readonly tmpOnRay = new THREE.Vector3();
  private readonly tmpOnSeg = new THREE.Vector3();
  private readonly tmpDelta = new THREE.Vector3();

  private disposed = false;

  constructor(store: TerrainDataStore) {
    this.store = store;
    this.group = new THREE.Group();
    this.group.name = 'RouteRendererGroup';

    this.ribbonsGroup = new THREE.Group();
    this.ribbonsGroup.name = 'RouteRibbons';
    this.group.add(this.ribbonsGroup);

    this.beaconsGroup = new THREE.Group();
    this.beaconsGroup.name = 'RouteEndpointBeacons';
    this.group.add(this.beaconsGroup);

    this.startRig = this.createEndpointBeaconRig('start');
    this.endRig = this.createEndpointBeaconRig('end');
    this.beaconsGroup.add(this.startRig.root);
    this.beaconsGroup.add(this.endRig.root);
  }

  private trackDisposable<T extends { dispose: () => void }>(item: T): T {
    this.sharedDisposables.push(item);
    return item;
  }

  private createEndpointBeaconRig(kind: 'start' | 'end'): EndpointBeaconRig {
    const isStart = kind === 'start';
    const root = new THREE.Group();
    root.name = isStart ? 'RouteStartBeaconA' : 'RouteEndBeaconB';
    root.visible = false;

    const primaryHex = isStart ? 0x34d399 : 0xf43f5e; // Emerald for A, Crimson for B
    const emissiveHex = isStart ? 0x10b981 : 0xe11d48;
    const goldHex = 0xf4c55c;
    const spireHex = isStart ? 0xe5be68 : 0xd96b52;

    // Ground plinth anchored slightly below Y=0 so beacon never floats on steep hills
    const baseGeo = this.trackDisposable(new THREE.CylinderGeometry(0.42, 0.58, 0.28, 12));
    const baseMat = this.trackDisposable(
      new THREE.MeshStandardMaterial({
        color: goldHex,
        emissive: 0x5c4110,
        emissiveIntensity: 0.45,
        roughness: 0.36,
        metalness: 0.55,
      })
    );
    const baseMesh = new THREE.Mesh(baseGeo, baseMat);
    baseMesh.position.y = -0.02;
    baseMesh.renderOrder = 17;
    root.add(baseMesh);

    // Inner bright collar ring
    const collarGeo = this.trackDisposable(new THREE.RingGeometry(0.45, 0.57, 28));
    collarGeo.rotateX(-Math.PI * 0.5);
    const collarMat = this.trackDisposable(
      new THREE.MeshBasicMaterial({
        color: goldHex,
        transparent: true,
        opacity: 0.92,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    const collarMesh = new THREE.Mesh(collarGeo, collarMat);
    collarMesh.position.y = 0.06;
    collarMesh.renderOrder = 17;
    root.add(collarMesh);

    // Pulsing ground halo ring (emerald-gold for A, crimson-gold target for B)
    const pulseGeo = this.trackDisposable(
      new THREE.RingGeometry(isStart ? 0.62 : 0.68, isStart ? 0.94 : 1.02, 32)
    );
    pulseGeo.rotateX(-Math.PI * 0.5);
    const pulseMat = this.trackDisposable(
      new THREE.MeshBasicMaterial({
        color: primaryHex,
        transparent: true,
        opacity: 0.78,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    const pulseRing = new THREE.Mesh(pulseGeo, pulseMat);
    pulseRing.position.y = 0.05;
    pulseRing.renderOrder = 17;
    root.add(pulseRing);

    // Upright tapered hexagonal spire
    const spireGeo = this.trackDisposable(new THREE.CylinderGeometry(0.055, 0.21, 1.38, 6));
    const spireMat = this.trackDisposable(
      new THREE.MeshStandardMaterial({
        color: spireHex,
        emissive: isStart ? 0x1b4d38 : 0x5e1824,
        emissiveIntensity: 0.52,
        roughness: 0.32,
        metalness: 0.52,
      })
    );
    const spireMesh = new THREE.Mesh(spireGeo, spireMat);
    spireMesh.position.y = 0.74;
    spireMesh.renderOrder = 18;
    root.add(spireMesh);

    // Floating luminous diamond finial crystal
    const crystalGeo = this.trackDisposable(new THREE.OctahedronGeometry(0.32, 0));
    const crystalMat = this.trackDisposable(
      new THREE.MeshStandardMaterial({
        color: primaryHex,
        emissive: emissiveHex,
        emissiveIntensity: 0.95,
        roughness: 0.22,
        metalness: 0.25,
      })
    );
    const crystal = new THREE.Mesh(crystalGeo, crystalMat);
    crystal.position.y = 1.78;
    crystal.renderOrder = 19;
    root.add(crystal);

    // Target B gets a tilted rotating gold reticle torus around its crimson crystal
    let orbitRing: THREE.Mesh | null = null;
    if (!isStart) {
      const orbitGeo = this.trackDisposable(new THREE.TorusGeometry(0.48, 0.045, 8, 28));
      const orbitMat = this.trackDisposable(
        new THREE.MeshBasicMaterial({
          color: goldHex,
          transparent: true,
          opacity: 0.92,
        })
      );
      orbitRing = new THREE.Mesh(orbitGeo, orbitMat);
      orbitRing.position.y = 1.78;
      orbitRing.rotation.x = Math.PI * 0.32;
      orbitRing.renderOrder = 19;
      root.add(orbitRing);
    }

    // Translucent vertical light-beam pillar so A & B read cleanly from orbital space
    const beamGeo = this.trackDisposable(new THREE.CylinderGeometry(0.03, 0.28, 3.3, 12, 1, true));
    const beamMat = this.trackDisposable(
      new THREE.MeshBasicMaterial({
        color: primaryHex,
        transparent: true,
        opacity: 0.22,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      })
    );
    const beam = new THREE.Mesh(beamGeo, beamMat);
    beam.position.y = 1.85;
    beam.renderOrder = 18;
    root.add(beam);

    return {
      root,
      pulseRing,
      pulseMat,
      crystal,
      orbitRing,
      beam,
      endpoint: null,
      u: 0,
      v: 0,
      normal: new THREE.Vector3(0, 1, 0),
      orientation: new THREE.Quaternion(),
      cachedSurfaceR: GLOBE_RADIUS,
      cachedDataRev: -1,
      cachedHeightScale: -1,
    };
  }

  private configureBeaconRig(rig: EndpointBeaconRig, endpoint: RouteEndpoint | null): void {
    rig.endpoint = endpoint;
    if (!endpoint) {
      rig.root.visible = false;
      return;
    }
    const uv = lonLatToMercatorUV(endpoint.lon, endpoint.lat);
    const n = sphereNormal(endpoint.lat, endpoint.lon);
    rig.u = uv.u;
    rig.v = uv.v;
    rig.normal.set(n.x, n.y, n.z);
    rig.orientation.copy(buildSurfaceQuaternion(endpoint.lat, endpoint.lon));
    rig.cachedDataRev = -1;
    rig.cachedHeightScale = -1;
  }

  setEndpoints(start: RouteEndpoint | null, end: RouteEndpoint | null): void {
    if (this.disposed) return;
    this.configureBeaconRig(this.startRig, start);
    this.configureBeaconRig(this.endRig, end);
  }

  setRoutes(routes: ComputedRoute[], activeRouteId: string | null): void {
    if (this.disposed) return;
    this.routes = routes;
    this.activeRouteId =
      activeRouteId && routes.some((r) => r.id === activeRouteId)
        ? activeRouteId
        : routes.length > 0
          ? routes[0].id
          : null;
    this.ribbonsDirty = true;
    if (routes.length === 0) {
      this.clearRibbonMeshes();
    }
  }

  setActiveRouteId(activeRouteId: string | null): void {
    if (this.disposed) return;
    this.activeRouteId = activeRouteId;
    this.syncRibbonActiveStates();
  }

  private clearRibbonMeshes(): void {
    for (let i = 0; i < this.ribbonRecords.length; i++) {
      const rec = this.ribbonRecords[i];
      this.ribbonsGroup.remove(rec.mesh);
      rec.geometry.dispose();
      rec.material.dispose();
    }
    this.ribbonRecords = [];
  }

  private syncRibbonActiveStates(): void {
    for (let i = 0; i < this.ribbonRecords.length; i++) {
      const rec = this.ribbonRecords[i];
      const isActive = rec.route.id === this.activeRouteId;
      rec.material.uniforms.uActive.value = isActive ? 1.0 : 0.0;
      rec.mesh.renderOrder = isActive ? 16 : 14;
    }
  }

  private sampleClearedSurfaceRadius(u: number, v: number, heightScale: number, ringUV: number): number {
    const centerElev = this.store.sampleElevationMeters(u, v).elev;
    if (ringUV <= 0) {
      return GLOBE_RADIUS + elevationToWorldY(centerElev, heightScale);
    }
    const maxNear = Math.max(
      centerElev,
      this.store.sampleElevationMeters(wrapUnit(u + ringUV), v).elev,
      this.store.sampleElevationMeters(wrapUnit(u - ringUV), v).elev,
      this.store.sampleElevationMeters(u, clamp(v + ringUV, 0.001, 0.999)).elev,
      this.store.sampleElevationMeters(u, clamp(v - ringUV, 0.001, 0.999)).elev
    );
    const cleared = lerp(centerElev, maxNear, 0.62);
    return GLOBE_RADIUS + elevationToWorldY(cleared, heightScale);
  }

  private rebuildRibbonMeshes(heightScale: number, dataRev: number): void {
    this.clearRibbonMeshes();
    this.lastBuiltDataRev = dataRev;
    this.lastBuiltHeightScale = heightScale;
    this.ribbonsDirty = false;

    for (let r = 0; r < this.routes.length; r++) {
      const route = this.routes[r];
      if (route.points.length < 2) continue;

      const rec = this.buildSingleRouteRibbon(route, heightScale);
      if (!rec) continue;
      this.ribbonsGroup.add(rec.mesh);
      this.ribbonRecords.push(rec);
    }

    this.syncRibbonActiveStates();
  }

  private buildSingleRouteRibbon(
    route: ComputedRoute,
    heightScale: number
  ): RouteRibbonRecord | null {
    const src = route.points;
    if (src.length < 2) return null;

    // Subdivide long spans along great-circle-like interpolation so sphere curvature & relief stay tight
    const maxSegKm = clamp(route.distanceKm / 120, 4, 65);
    const dense: Array<{ lat: number; lon: number }> = [{ lat: src[0].lat, lon: src[0].lon }];

    for (let i = 1; i < src.length; i++) {
      const a = src[i - 1];
      const b = src[i];
      const segKm = haversineKm(a.lat, a.lon, b.lat, b.lon);
      const steps = segKm > maxSegKm ? Math.min(8, Math.ceil(segKm / maxSegKm)) : 1;

      // Shortest-arc longitude delta across antimeridian ±180°
      let dLon = b.lon - a.lon;
      if (dLon > 180) dLon -= 360;
      if (dLon < -180) dLon += 360;

      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        let lon = a.lon + dLon * t;
        if (lon > 180) lon -= 360;
        if (lon < -180) lon += 360;
        dense.push({
          lat: a.lat + (b.lat - a.lat) * t,
          lon,
        });
      }
    }

    const n = dense.length;
    if (n < 2) return null;

    const ringUV = clamp(route.distanceKm / 260000, 0.00004, 0.00042);

    const centers = new Float32Array(n * 3);
    const normals = new Float32Array(n * 3);
    const arcLens = new Float32Array(n);

    for (let i = 0; i < n; i++) {
      const p = dense[i];
      const uv = lonLatToMercatorUV(p.lon, p.lat);
      const sn = sphereNormal(p.lat, p.lon);
      const r = this.sampleClearedSurfaceRadius(uv.u, uv.v, heightScale, ringUV);

      const off = i * 3;
      normals[off] = sn.x;
      normals[off + 1] = sn.y;
      normals[off + 2] = sn.z;

      centers[off] = sn.x * r;
      centers[off + 1] = sn.y * r;
      centers[off + 2] = sn.z * r;

      if (i > 0) {
        const prevOff = (i - 1) * 3;
        const dx = centers[off] - centers[prevOff];
        const dy = centers[off + 1] - centers[prevOff + 1];
        const dz = centers[off + 2] - centers[prevOff + 2];
        arcLens[i] = arcLens[i - 1] + Math.hypot(dx, dy, dz);
      }
    }

    const totalArcLen = Math.max(arcLens[n - 1], 1e-5);

    // Extruded ribbon attributes (2 vertices per centerline sample: left & right edges)
    const vertCount = n * 2;
    const positions = new Float32Array(vertCount * 3);
    const aNormals = new Float32Array(vertCount * 3);
    const aSideDirs = new Float32Array(vertCount * 3);
    const aUvs = new Float32Array(vertCount * 2);
    const aProgress = new Float32Array(vertCount);

    const vN = new THREE.Vector3();
    const vTin = new THREE.Vector3();
    const vTout = new THREE.Vector3();
    const vSin = new THREE.Vector3();
    const vSout = new THREE.Vector3();
    const vSide = new THREE.Vector3();

    const projectTangent = (ax: number, ay: number, az: number, bx: number, by: number, bz: number, normal: THREE.Vector3, out: THREE.Vector3): boolean => {
      out.set(bx - ax, by - ay, bz - az);
      const dotN = out.dot(normal);
      out.addScaledVector(normal, -dotN);
      const len = out.length();
      if (len < 1e-8) return false;
      out.divideScalar(len);
      return true;
    };

    for (let i = 0; i < n; i++) {
      const off = i * 3;
      const cx = centers[off];
      const cy = centers[off + 1];
      const cz = centers[off + 2];
      vN.set(normals[off], normals[off + 1], normals[off + 2]);

      const hasIn =
        i > 0 &&
        projectTangent(
          centers[off - 3],
          centers[off - 2],
          centers[off - 1],
          cx,
          cy,
          cz,
          vN,
          vTin
        );
      const hasOut =
        i < n - 1 &&
        projectTangent(
          cx,
          cy,
          cz,
          centers[off + 3],
          centers[off + 4],
          centers[off + 5],
          vN,
          vTout
        );

      if (hasIn && hasOut) {
        vSin.crossVectors(vTin, vN).normalize();
        vSout.crossVectors(vTout, vN).normalize();
        vSide.copy(vSin).add(vSout);
        if (vSide.lengthSq() < 1e-6) {
          vSide.copy(vSout);
        } else {
          vSide.normalize();
          const miterCos = Math.max(vSide.dot(vSout), 0.65);
          const miterScale = clamp(1 / miterCos, 1.0, 1.42);
          vSide.multiplyScalar(miterScale);
        }
      } else if (hasOut) {
        vSide.crossVectors(vTout, vN).normalize();
      } else if (hasIn) {
        vSide.crossVectors(vTin, vN).normalize();
      } else {
        // Fallback arbitrary tangent orthogonal to normal
        vSide.set(1, 0, 0);
        if (Math.abs(vN.x) > 0.9) vSide.set(0, 0, 1);
        vSide.cross(vN).normalize();
      }

      const vL = i * 2;
      const vR = vL + 1;
      const pL = vL * 3;
      const pR = vR * 3;

      positions[pL] = cx;
      positions[pL + 1] = cy;
      positions[pL + 2] = cz;
      positions[pR] = cx;
      positions[pR + 1] = cy;
      positions[pR + 2] = cz;

      aNormals[pL] = vN.x;
      aNormals[pL + 1] = vN.y;
      aNormals[pL + 2] = vN.z;
      aNormals[pR] = vN.x;
      aNormals[pR + 1] = vN.y;
      aNormals[pR + 2] = vN.z;

      aSideDirs[pL] = -vSide.x;
      aSideDirs[pL + 1] = -vSide.y;
      aSideDirs[pL + 2] = -vSide.z;
      aSideDirs[pR] = vSide.x;
      aSideDirs[pR + 1] = vSide.y;
      aSideDirs[pR + 2] = vSide.z;

      const arc = arcLens[i];
      aUvs[vL * 2] = 0;
      aUvs[vL * 2 + 1] = arc;
      aUvs[vR * 2] = 1;
      aUvs[vR * 2 + 1] = arc;

      const prog = arc / totalArcLen;
      aProgress[vL] = prog;
      aProgress[vR] = prog;
    }

    const segCount = n - 1;
    const indices =
      vertCount > 65535 ? new Uint32Array(segCount * 6) : new Uint16Array(segCount * 6);
    for (let i = 0; i < segCount; i++) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      const idxOff = i * 6;
      indices[idxOff] = a;
      indices[idxOff + 1] = b;
      indices[idxOff + 2] = c;
      indices[idxOff + 3] = b;
      indices[idxOff + 4] = d;
      indices[idxOff + 5] = c;
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('aNormal', new THREE.BufferAttribute(aNormals, 3));
    geometry.setAttribute('aSideDir', new THREE.BufferAttribute(aSideDirs, 3));
    geometry.setAttribute('aUv', new THREE.BufferAttribute(aUvs, 2));
    geometry.setAttribute('aProgress', new THREE.BufferAttribute(aProgress, 1));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));

    const isActive = route.id === this.activeRouteId;
    const material = new THREE.ShaderMaterial({
      vertexShader: ROUTE_RIBBON_VERTEX_SHADER,
      fragmentShader: ROUTE_RIBBON_FRAGMENT_SHADER,
      uniforms: {
        uColor: { value: new THREE.Color(route.colorHex) },
        uTime: { value: 0 },
        uActive: { value: isActive ? 1.0 : 0.0 },
        uWidthPerDist: { value: 0.0046 },
        uMinHalfWidth: { value: 0.0018 },
        uMaxHalfWidth: { value: 0.46 },
        uLiftPerDist: { value: 0.0029 },
        uMinLift: { value: 0.0014 },
        uMaxLift: { value: 0.3 },
        uPatternPeriod: { value: 0.65 },
      },
      transparent: true,
      depthTest: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });

    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = `RouteRibbon_${route.id}`;
    mesh.frustumCulled = false;
    mesh.renderOrder = isActive ? 16 : 14;

    return {
      route,
      mesh,
      geometry,
      material,
      totalArcLen,
      pickPoints: centers,
      pickNormals: normals,
      pickCount: n,
    };
  }

  private updateBeaconRig(
    rig: EndpointBeaconRig,
    camera: THREE.PerspectiveCamera,
    camDir: THREE.Vector3,
    minHorizonDot: number,
    heightScale: number,
    dataRev: number,
    timeSec: number,
    phaseOffset: number
  ): void {
    if (!rig.endpoint) {
      rig.root.visible = false;
      return;
    }

    if (rig.normal.dot(camDir) < minHorizonDot) {
      rig.root.visible = false;
      return;
    }

    // Lazily refresh surface elevation only when DEM tiles stream in or heightScale shifts noticeably
    const heightRelDelta =
      rig.cachedHeightScale > 0
        ? Math.abs(heightScale - rig.cachedHeightScale) / rig.cachedHeightScale
        : 1;
    if (rig.cachedDataRev !== dataRev || heightRelDelta > 0.012) {
      rig.cachedSurfaceR = this.sampleClearedSurfaceRadius(rig.u, rig.v, heightScale, 0.00012);
      rig.cachedDataRev = dataRev;
      rig.cachedHeightScale = heightScale;
    }

    this.tmpWorldPos.copy(rig.normal).multiplyScalar(rig.cachedSurfaceR);
    const camDist = camera.position.distanceTo(this.tmpWorldPos);
    const scale = clamp(camDist * 0.022, 0.011, 1.48);

    rig.root.visible = true;
    rig.root.position.copy(this.tmpWorldPos).addScaledVector(rig.normal, scale * 0.04);
    rig.root.quaternion.copy(rig.orientation);
    rig.root.scale.setScalar(scale);

    // Subtle pulsing ground halo & rotating floating crystal
    const pulse = (Math.sin(timeSec * 2.6 + phaseOffset) + 1) * 0.5;
    const ringScale = 0.94 + pulse * 0.28;
    rig.pulseRing.scale.set(ringScale, ringScale, 1);
    rig.pulseMat.opacity = 0.48 + (1 - pulse) * 0.36;

    rig.crystal.position.y = 1.76 + Math.sin(timeSec * 2.3 + phaseOffset) * 0.09;
    rig.crystal.rotation.y = timeSec * 1.45 + phaseOffset;

    if (rig.orbitRing) {
      rig.orbitRing.position.y = rig.crystal.position.y;
      rig.orbitRing.rotation.z = -timeSec * 1.15;
    }
  }

  update(
    camera: THREE.PerspectiveCamera,
    cameraAltitude: number,
    heightScale: number,
    timeSec: number
  ): void {
    if (this.disposed) return;

    const dataRev = this.store.getDataRevision();
    const heightRelDelta =
      this.lastBuiltHeightScale > 0
        ? Math.abs(heightScale - this.lastBuiltHeightScale) / this.lastBuiltHeightScale
        : 1;

    if (
      this.routes.length > 0 &&
      (this.ribbonsDirty || this.lastBuiltDataRev !== dataRev || heightRelDelta > 0.018)
    ) {
      this.rebuildRibbonMeshes(heightScale, dataRev);
    }

    // Update shader uniforms for animated marching chevrons & zoom-adapted pattern scale
    const basePeriod = clamp(cameraAltitude * 0.036, 0.012, 2.7);
    for (let i = 0; i < this.ribbonRecords.length; i++) {
      const rec = this.ribbonRecords[i];
      const uniforms = rec.material.uniforms;
      uniforms.uTime.value = timeSec;
      uniforms.uPatternPeriod.value = Math.min(basePeriod, Math.max(rec.totalArcLen * 0.28, 0.012));
    }

    // Update Start A & End B upright 3D beacons
    const camR = camera.position.length();
    this.tmpCamDir.copy(camera.position).divideScalar(Math.max(camR, 1e-6));
    const cosHorizon = GLOBE_RADIUS / Math.max(camR, GLOBE_RADIUS + 0.001);
    const minHorizonDot = Math.max(-0.04, cosHorizon - 0.05);

    this.updateBeaconRig(
      this.startRig,
      camera,
      this.tmpCamDir,
      minHorizonDot,
      heightScale,
      dataRev,
      timeSec,
      0
    );
    this.updateBeaconRig(
      this.endRig,
      camera,
      this.tmpCamDir,
      minHorizonDot,
      heightScale,
      dataRev,
      timeSec,
      1.7
    );
  }

  /**
   * Picks the closest visible 3D route ribbon hit by `ray` so clicking directly on an
   * alternative route on the 3D globe switches the active route effortlessly.
   */
  pickRoute(ray: THREE.Ray, cameraAltitude: number): string | null {
    if (this.disposed || this.ribbonRecords.length === 0) return null;

    const camR = ray.origin.length();
    this.tmpCamDir.copy(ray.origin).divideScalar(Math.max(camR, 1e-6));
    const cosHorizon = GLOBE_RADIUS / Math.max(camR, GLOBE_RADIUS + 0.001);
    const minHorizonDot = Math.max(-0.04, cosHorizon - 0.05);

    let bestRouteId: string | null = null;
    let bestScore = Infinity;

    for (let r = 0; r < this.ribbonRecords.length; r++) {
      const rec = this.ribbonRecords[r];
      const pts = rec.pickPoints;
      const norms = rec.pickNormals;
      const count = rec.pickCount;
      if (count < 2) continue;

      const isActive = rec.route.id === this.activeRouteId;
      let routeMinNormDist = Infinity;

      for (let i = 0; i < count - 1; i++) {
        const o0 = i * 3;
        const o1 = o0 + 3;

        // Skip segments hidden on the far side of the Earth
        const midNx = 0.5 * (norms[o0] + norms[o1]);
        const midNy = 0.5 * (norms[o0 + 1] + norms[o1 + 1]);
        const midNz = 0.5 * (norms[o0 + 2] + norms[o1 + 2]);
        const dotH =
          midNx * this.tmpCamDir.x + midNy * this.tmpCamDir.y + midNz * this.tmpCamDir.z;
        if (dotH < minHorizonDot) continue;

        this.tmpP0.set(pts[o0], pts[o0 + 1], pts[o0 + 2]);
        this.tmpP1.set(pts[o1], pts[o1 + 1], pts[o1 + 2]);

        const distSq = ray.distanceSqToSegment(
          this.tmpP0,
          this.tmpP1,
          this.tmpOnRay,
          this.tmpOnSeg
        );

        // Ignore points behind the camera ray origin
        this.tmpDelta.subVectors(this.tmpOnRay, ray.origin);
        if (this.tmpDelta.dot(ray.direction) <= 0) continue;

        const distFromCam = ray.origin.distanceTo(this.tmpOnSeg);
        // Generous screen-consistent click corridor (~14–18px around ribbon centerline)
        const hitRadius = clamp(
          Math.max(distFromCam * 0.0155, cameraAltitude * 0.0085),
          0.007,
          2.2
        );
        if (distSq > hitRadius * hitRadius) continue;

        const normDist = Math.sqrt(distSq) / hitRadius;
        if (normDist < routeMinNormDist) {
          routeMinNormDist = normDist;
        }
      }

      if (routeMinNormDist <= 1.0) {
        // Gentle tie-breaker favoring unselected routes at exact intersections so clicking
        // near a split lets players switch cleanly to an alternative route
        const score = isActive ? routeMinNormDist * 1.12 : routeMinNormDist;
        if (score < bestScore) {
          bestScore = score;
          bestRouteId = rec.route.id;
        }
      }
    }

    return bestRouteId;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearRibbonMeshes();
    this.routes = [];
    this.activeRouteId = null;

    for (let i = 0; i < this.sharedDisposables.length; i++) {
      this.sharedDisposables[i].dispose();
    }
    this.sharedDisposables = [];

    this.beaconsGroup.remove(this.startRig.root);
    this.beaconsGroup.remove(this.endRig.root);
  }
}
