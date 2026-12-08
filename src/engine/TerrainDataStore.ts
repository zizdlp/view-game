import * as THREE from 'three';
import { EARTH_LANDMARKS } from '../data/landmarks';
import { BiomeId, PassabilityLevel, RoadTier, TerrainInfo } from '../types/terrain';
import {
  WORLD_SIZE,
  clamp,
  haversineKm,
  lonLatToMercatorUV,
  lonLatToWorldXZ,
  metersPerWorldUnitAtLat,
  worldXZToLonLat,
  wrapUnit,
} from './geo';

export interface TileDemLookup {
  texture: THREE.Texture;
  uvOffsetX: number;
  uvOffsetY: number;
  uvScaleX: number;
  uvScaleY: number;
  sourceZoom: number;
}

export interface RiverSegment {
  n: string;
  r: number;
  p: [number, number][];
}

export interface RoadSegment {
  /** 1 = continental trunk artery, 2 = mountain trail (小路), 3 = pass main highway (大路/关隘主道) */
  tier: 1 | 2 | 3;
  /** Interleaved Mercator [u0, v0, u1, v1, ...] */
  uvs: Float32Array;
}

export interface TileUVBounds {
  uMin: number;
  uMax: number;
  vMin: number;
  vMax: number;
}

interface CachedDemTile {
  key: string;
  z: number;
  x: number;
  y: number;
  intKey: number;
  texture: THREE.DataTexture;
  elevs: Float32Array;
  size: number;
  lastUsed: number;
}

interface QueuedTileRequest {
  key: string;
  z: number;
  x: number;
  y: number;
  lastRequestedTick: number;
}

const STREAM_MIN_ZOOM = 4;
const STREAM_MAX_ZOOM = 11;
const MAX_CACHED_TILES = 264;
const MAX_CONCURRENT_LOADS = 8;
const MAX_QUEUE_SIZE = 48;
const FAILED_RETRY_MS = 60_000;
const TILE_PIXEL_SIZE = 256;
const ROAD_TEX_SIZE = 2048;
const ROAD_BIN_MAGIC = 0x524f4144; // "ROAD"

interface BiomeMeta {
  nameZh: string;
  nameEn: string;
  color: string;
}

const BIOME_META: Record<BiomeId, BiomeMeta> = {
  deep_ocean: { nameZh: '深海海域', nameEn: 'Deep Ocean', color: '#0d3659' },
  shallow_sea: { nameZh: '近海陆架', nameEn: 'Shallow Sea', color: '#21738f' },
  river_lake: { nameZh: '江河湖泊', nameEn: 'River & Lake', color: '#2e8bc0' },
  plains: { nameZh: '肥沃平原', nameEn: 'Plains', color: '#6ba353' },
  temperate_forest: { nameZh: '温带林海', nameEn: 'Temperate Forest', color: '#336e3d' },
  rainforest: { nameZh: '热带雨林', nameEn: 'Rainforest', color: '#185730' },
  taiga: { nameZh: '泰加针叶林', nameEn: 'Taiga', color: '#2b5542' },
  steppe: { nameZh: '草原干原', nameEn: 'Steppe', color: '#a5a65c' },
  desert: { nameZh: '大漠沙海', nameEn: 'Desert', color: '#d8b26e' },
  gobi_plateau: { nameZh: '戈壁高原', nameEn: 'Gobi & Plateau', color: '#a78c68' },
  hills: { nameZh: '丘陵高地', nameEn: 'Hills', color: '#8c9458' },
  mountain: { nameZh: '崇山峻岭', nameEn: 'Mountain', color: '#6f645b' },
  alpine_peak: { nameZh: '高山雪峰', nameEn: 'Alpine Peak', color: '#dce6f0' },
  tundra: { nameZh: '极北苔原', nameEn: 'Tundra', color: '#7e9384' },
  polar_ice: { nameZh: '极地冰原', nameEn: 'Polar Ice', color: '#e6f0f8' },
};

let cachedFloatLinearSupport: boolean | null = null;

function probeFloatLinearSupport(): boolean {
  if (cachedFloatLinearSupport !== null) return cachedFloatLinearSupport;
  if (typeof document === 'undefined') {
    cachedFloatLinearSupport = false;
    return false;
  }
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const gl = canvas.getContext('webgl2');
    const supported = Boolean(gl && gl.getExtension('OES_texture_float_linear'));
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    cachedFloatLinearSupport = supported;
    return supported;
  } catch {
    cachedFloatLinearSupport = false;
    return false;
  }
}

function decodeTerrariumToFloat32(rgba: Uint8ClampedArray, width: number, height: number): Float32Array {
  const count = width * height;
  const out = new Float32Array(count);
  for (let i = 0, j = 0; i < count; i++, j += 4) {
    out[i] = rgba[j] * 256 + rgba[j + 1] + rgba[j + 2] * 0.00390625 - 32768;
  }
  return out;
}

function createDemTexture(
  rgba: Uint8ClampedArray,
  elevs: Float32Array,
  width: number,
  height: number,
  isBase: boolean,
  useFloat: boolean
): THREE.DataTexture {
  if (useFloat) {
    const tex = new THREE.DataTexture(elevs, width, height, THREE.RedFormat, THREE.FloatType);
    tex.flipY = false;
    tex.generateMipmaps = false;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.wrapS = isBase ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.colorSpace = THREE.NoColorSpace;
    tex.needsUpdate = true;
    return tex;
  }

  const tex = new THREE.DataTexture(rgba, width, height, THREE.RGBAFormat);
  tex.flipY = false;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.wrapS = isBase ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * Decode an 8-bit RGB/RGBA non-interlaced PNG directly into UNPREMULTIPLIED RGBA bytes.
 * Avoids HTMLCanvasElement 2D premultiplication which zeros RGB channels wherever A=0
 * (critical for earth_biome.png where A=freshwater is 0 across ~98% of land!).
 */
async function decodePngRgbaUnpremultiplied(
  url: string
): Promise<{ pixels: Uint8ClampedArray; width: number; height: number }> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to fetch PNG: ${url} (${res.status})`);
  }
  const buf = await res.arrayBuffer();
  const bytes = new Uint8Array(buf);
  const view = new DataView(buf);

  if (
    bytes.length < 33 ||
    bytes[0] !== 0x89 ||
    bytes[1] !== 0x50 ||
    bytes[2] !== 0x4e ||
    bytes[3] !== 0x47
  ) {
    throw new Error(`Invalid PNG signature: ${url}`);
  }

  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idatChunks: Uint8Array[] = [];
  let totalIdatLen = 0;

  let offset = 8;
  while (offset + 8 <= bytes.length) {
    const length = view.getUint32(offset, false);
    const type0 = bytes[offset + 4];
    const type1 = bytes[offset + 5];
    const type2 = bytes[offset + 6];
    const type3 = bytes[offset + 7];
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd > bytes.length) break;

    if (type0 === 0x49 && type1 === 0x48 && type2 === 0x44 && type3 === 0x52) {
      width = view.getUint32(dataStart, false);
      height = view.getUint32(dataStart + 4, false);
      bitDepth = bytes[dataStart + 8];
      colorType = bytes[dataStart + 9];
      interlace = bytes[dataStart + 12];
    } else if (type0 === 0x49 && type1 === 0x44 && type2 === 0x41 && type3 === 0x54) {
      const slice = bytes.subarray(dataStart, dataEnd);
      idatChunks.push(slice);
      totalIdatLen += slice.length;
    } else if (type0 === 0x49 && type1 === 0x45 && type2 === 0x4e && type3 === 0x44) {
      break;
    }
    offset = dataEnd + 4;
  }

  if (
    width === 0 ||
    height === 0 ||
    bitDepth !== 8 ||
    interlace !== 0 ||
    (colorType !== 6 && colorType !== 2)
  ) {
    throw new Error(
      `Unsupported PNG format in ${url}: ${width}x${height} depth=${bitDepth} type=${colorType} interlace=${interlace}`
    );
  }

  const compressed = new Uint8Array(totalIdatLen);
  let pos = 0;
  for (let i = 0; i < idatChunks.length; i++) {
    compressed.set(idatChunks[i], pos);
    pos += idatChunks[i].length;
  }

  const decompressedBuf = await new Response(
    new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate'))
  ).arrayBuffer();
  const raw = new Uint8Array(decompressedBuf);

  const bpp = colorType === 6 ? 4 : 3;
  const rowBytes = width * bpp;
  const stride = rowBytes + 1;
  const reconstructed = new Uint8Array(height * rowBytes);

  for (let y = 0; y < height; y++) {
    const srcRow = y * stride;
    const dstRow = y * rowBytes;
    const prevRow = (y - 1) * rowBytes;
    const filter = raw[srcRow];

    if (filter === 0) {
      reconstructed.set(raw.subarray(srcRow + 1, srcRow + 1 + rowBytes), dstRow);
    } else if (filter === 1) {
      for (let x = 0; x < rowBytes; x++) {
        const a = x >= bpp ? reconstructed[dstRow + x - bpp] : 0;
        reconstructed[dstRow + x] = (raw[srcRow + 1 + x] + a) & 0xff;
      }
    } else if (filter === 2) {
      for (let x = 0; x < rowBytes; x++) {
        const b = y > 0 ? reconstructed[prevRow + x] : 0;
        reconstructed[dstRow + x] = (raw[srcRow + 1 + x] + b) & 0xff;
      }
    } else if (filter === 3) {
      for (let x = 0; x < rowBytes; x++) {
        const a = x >= bpp ? reconstructed[dstRow + x - bpp] : 0;
        const b = y > 0 ? reconstructed[prevRow + x] : 0;
        reconstructed[dstRow + x] = (raw[srcRow + 1 + x] + ((a + b) >> 1)) & 0xff;
      }
    } else if (filter === 4) {
      for (let x = 0; x < rowBytes; x++) {
        const a = x >= bpp ? reconstructed[dstRow + x - bpp] : 0;
        const b = y > 0 ? reconstructed[prevRow + x] : 0;
        const c = x >= bpp && y > 0 ? reconstructed[prevRow + x - bpp] : 0;
        reconstructed[dstRow + x] = (raw[srcRow + 1 + x] + paethPredictor(a, b, c)) & 0xff;
      }
    } else {
      throw new Error(`Unknown PNG filter type ${filter} at row ${y} in ${url}`);
    }
  }

  if (colorType === 6) {
    return {
      pixels: new Uint8ClampedArray(
        reconstructed.buffer,
        reconstructed.byteOffset,
        reconstructed.byteLength
      ),
      width,
      height,
    };
  }

  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0, j = 0; i < reconstructed.length; i += 3, j += 4) {
    rgba[j] = reconstructed[i];
    rgba[j + 1] = reconstructed[i + 1];
    rgba[j + 2] = reconstructed[i + 2];
    rgba[j + 3] = 255;
  }
  return { pixels: rgba, width, height };
}

function parseRoadsBinary(buf: ArrayBuffer): RoadSegment[] {
  if (buf.byteLength < 8) return [];
  const view = new DataView(buf);
  const magic = view.getUint32(0, true);
  if (magic !== ROAD_BIN_MAGIC) {
    return [];
  }
  const segCount = view.getUint32(4, true);
  const segments: RoadSegment[] = [];
  let offset = 8;

  for (let i = 0; i < segCount; i++) {
    if (offset + 3 > buf.byteLength) break;
    const rawTier = view.getUint8(offset);
    const numPts = view.getUint16(offset + 1, true);
    offset += 3;

    const bytesNeeded = numPts * 4;
    if (offset + bytesNeeded > buf.byteLength) break;

    if (numPts >= 2) {
      const uvs = new Float32Array(numPts * 2);
      for (let j = 0; j < numPts; j++) {
        uvs[j * 2] = view.getUint16(offset, true) / 65535;
        uvs[j * 2 + 1] = view.getUint16(offset + 2, true) / 65535;
        offset += 4;
      }
      const tier: 1 | 2 | 3 = rawTier === 3 ? 3 : rawTier === 2 ? 2 : 1;
      segments.push({ tier, uvs });
    } else {
      offset += bytesNeeded;
    }
  }

  return segments;
}

function loadImage(url: string, crossOrigin?: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (crossOrigin) {
      img.crossOrigin = crossOrigin;
    }
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load image: ${url}`));
    img.src = url;
  });
}

function extractImagePixels(
  img: HTMLImageElement,
  targetCanvas?: HTMLCanvasElement,
  targetCtx?: CanvasRenderingContext2D | null,
  forcedWidth?: number,
  forcedHeight?: number
): { pixels: Uint8ClampedArray; width: number; height: number } {
  const width = forcedWidth ?? (img.naturalWidth || img.width);
  const height = forcedHeight ?? (img.naturalHeight || img.height);
  const canvas = targetCanvas ?? document.createElement('canvas');
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const ctx = targetCtx ?? canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    throw new Error('Could not acquire 2D canvas context for terrain asset decoding');
  }
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);
  // getImageData() already allocates a fresh owned Uint8ClampedArray — zero redundant copy!
  const imageData = ctx.getImageData(0, 0, width, height);
  return {
    pixels: imageData.data,
    width,
    height,
  };
}

function createFallbackDemTexture(useFloat: boolean): THREE.DataTexture {
  if (useFloat) {
    const data = new Float32Array([0]);
    const tex = new THREE.DataTexture(data, 1, 1, THREE.RedFormat, THREE.FloatType);
    tex.flipY = false;
    tex.generateMipmaps = false;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.colorSpace = THREE.NoColorSpace;
    tex.needsUpdate = true;
    return tex;
  }
  const data = new Uint8Array([128, 0, 0, 255]);
  const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
  tex.flipY = false;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createFallbackColorTexture(r: number, g: number, b: number, a: number): THREE.DataTexture {
  const data = new Uint8Array([r, g, b, a]);
  const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
  tex.flipY = false;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export class TerrainDataStore {
  readonly demIsFloat: boolean;

  baseDemTexture: THREE.Texture | null = null;
  biomeTexture: THREE.Texture | null = null;
  albedoTexture: THREE.Texture | null = null;
  roadsTexture: THREE.Texture | null = null;
  rivers: RiverSegment[] = [];
  roadSegments: RoadSegment[] = [];

  private fallbackDemTexture: THREE.DataTexture;
  private fallbackBiomeTexture: THREE.DataTexture;
  private fallbackAlbedoTexture: THREE.DataTexture;
  private fallbackRoadsTexture: THREE.DataTexture;

  private baseDemElevs: Float32Array | null = null;
  private baseDemWidth = 0;
  private baseDemHeight = 0;

  private biomePixels: Uint8ClampedArray | null = null;
  private biomeWidth = 0;
  private biomeHeight = 0;

  private roadsPixels: Uint8ClampedArray | null = null;
  private roadsWidth = 0;
  private roadsHeight = 0;

  private tileCache = new Map<string, CachedDemTile>();
  private zoomMaps: Array<Map<number, CachedDemTile>> = Array.from(
    { length: STREAM_MAX_ZOOM + 1 },
    () => new Map<number, CachedDemTile>()
  );
  private maxCachedZoom = 3;

  private inFlight = new Set<string>();
  private queue = new Map<string, QueuedTileRequest>();
  private failedAt = new Map<string, number>();

  private lruTick = 0;
  private requestTick = 0;
  private dataRevision = 0;
  private recentlyLoadedBounds: TileUVBounds[] = [];
  private disposed = false;

  private tileCanvas: HTMLCanvasElement | null = null;
  private tileCtx: CanvasRenderingContext2D | null = null;

  constructor() {
    this.demIsFloat = probeFloatLinearSupport();
    this.fallbackDemTexture = createFallbackDemTexture(this.demIsFloat);
    this.fallbackBiomeTexture = createFallbackColorTexture(0, 76, 128, 0);
    this.fallbackAlbedoTexture = createFallbackColorTexture(28, 68, 96, 255);
    this.fallbackRoadsTexture = createFallbackColorTexture(0, 0, 0, 255);
  }

  getDataRevision(): number {
    return this.dataRevision;
  }

  consumeRecentlyLoadedTiles(): TileUVBounds[] {
    if (this.recentlyLoadedBounds.length === 0) return [];
    const out = this.recentlyLoadedBounds;
    this.recentlyLoadedBounds = [];
    return out;
  }

  getSafeBaseDemTexture(): THREE.Texture {
    return this.baseDemTexture ?? this.fallbackDemTexture;
  }

  getSafeBiomeTexture(): THREE.Texture {
    return this.biomeTexture ?? this.fallbackBiomeTexture;
  }

  getSafeAlbedoTexture(): THREE.Texture {
    return this.albedoTexture ?? this.fallbackAlbedoTexture;
  }

  getSafeRoadsTexture(): THREE.Texture {
    return this.roadsTexture ?? this.fallbackRoadsTexture;
  }

  async loadBaseAssets(): Promise<void> {
    const [demImg, biomeDecoded, albedoImg, riversJson, roadsImg, roadsBin] = await Promise.all([
      loadImage('/data/earth_dem.png'),
      decodePngRgbaUnpremultiplied('/data/earth_biome.png'),
      loadImage('/data/earth_albedo.jpg'),
      fetch('/data/rivers.json').then(async (res) => {
        if (!res.ok) throw new Error(`Failed to fetch rivers.json (${res.status})`);
        return (await res.json()) as RiverSegment[];
      }),
      loadImage('/data/earth_roads.png').catch(() => null),
      fetch('/data/roads_vec.bin')
        .then(async (res) => (res.ok ? await res.arrayBuffer() : null))
        .catch(() => null),
    ]);

    if (this.disposed) return;

    const demDecoded = extractImagePixels(demImg);
    this.baseDemWidth = demDecoded.width;
    this.baseDemHeight = demDecoded.height;
    this.baseDemElevs = decodeTerrariumToFloat32(
      demDecoded.pixels,
      this.baseDemWidth,
      this.baseDemHeight
    );
    this.baseDemTexture = createDemTexture(
      demDecoded.pixels,
      this.baseDemElevs,
      this.baseDemWidth,
      this.baseDemHeight,
      true,
      this.demIsFloat
    );

    // Raw unpremultiplied RGBA bytes for BOTH CPU sampling and GPU DataTexture
    this.biomePixels = biomeDecoded.pixels;
    this.biomeWidth = biomeDecoded.width;
    this.biomeHeight = biomeDecoded.height;

    const biomeTex = new THREE.DataTexture(
      this.biomePixels,
      this.biomeWidth,
      this.biomeHeight,
      THREE.RGBAFormat
    );
    biomeTex.flipY = false;
    biomeTex.premultiplyAlpha = false;
    biomeTex.generateMipmaps = true;
    biomeTex.minFilter = THREE.LinearMipmapLinearFilter;
    biomeTex.magFilter = THREE.LinearFilter;
    biomeTex.wrapS = THREE.RepeatWrapping;
    biomeTex.wrapT = THREE.ClampToEdgeWrapping;
    biomeTex.colorSpace = THREE.NoColorSpace;
    biomeTex.needsUpdate = true;
    this.biomeTexture = biomeTex;

    const albedoTex = new THREE.Texture(albedoImg);
    albedoTex.flipY = false;
    albedoTex.generateMipmaps = true;
    albedoTex.minFilter = THREE.LinearMipmapLinearFilter;
    albedoTex.magFilter = THREE.LinearFilter;
    albedoTex.wrapS = THREE.RepeatWrapping;
    albedoTex.wrapT = THREE.ClampToEdgeWrapping;
    albedoTex.colorSpace = THREE.NoColorSpace;
    albedoTex.needsUpdate = true;
    this.albedoTexture = albedoTex;

    if (roadsImg) {
      // Downscale to 2048x2048 once and share between CPU & GPU (~16MB VRAM vs ~85MB for 4096+mips)
      const roadsDecoded = extractImagePixels(
        roadsImg,
        undefined,
        undefined,
        ROAD_TEX_SIZE,
        ROAD_TEX_SIZE
      );
      this.roadsPixels = roadsDecoded.pixels;
      this.roadsWidth = roadsDecoded.width;
      this.roadsHeight = roadsDecoded.height;

      const roadsTex = new THREE.DataTexture(
        this.roadsPixels,
        this.roadsWidth,
        this.roadsHeight,
        THREE.RGBAFormat
      );
      roadsTex.flipY = false;
      roadsTex.generateMipmaps = false;
      roadsTex.minFilter = THREE.LinearFilter;
      roadsTex.magFilter = THREE.LinearFilter;
      roadsTex.wrapS = THREE.RepeatWrapping;
      roadsTex.wrapT = THREE.ClampToEdgeWrapping;
      roadsTex.colorSpace = THREE.NoColorSpace;
      roadsTex.needsUpdate = true;
      this.roadsTexture = roadsTex;
    }

    this.rivers = Array.isArray(riversJson) ? riversJson : [];
    this.roadSegments = roadsBin ? parseRoadsBinary(roadsBin) : [];
    this.dataRevision++;

    this.tileCanvas = document.createElement('canvas');
    this.tileCanvas.width = TILE_PIXEL_SIZE;
    this.tileCanvas.height = TILE_PIXEL_SIZE;
    this.tileCtx = this.tileCanvas.getContext('2d', { willReadFrequently: true });
  }

  getTileDem(z: number, x: number, y: number, requestLoad: boolean): TileDemLookup {
    const n = 1 << z;
    const wx = ((x % n) + n) % n;
    const wy = clamp(y, 0, n - 1);

    const baseTex = this.getSafeBaseDemTexture();

    if (z <= 3) {
      const scale = 1 / n;
      return {
        texture: baseTex,
        uvOffsetX: wx * scale,
        uvOffsetY: wy * scale,
        uvScaleX: scale,
        uvScaleY: scale,
        sourceZoom: 3,
      };
    }

    const targetZ = Math.min(z, STREAM_MAX_ZOOM);
    const shiftToTarget = z - targetZ;
    const tx = wx >> shiftToTarget;
    const ty = wy >> shiftToTarget;
    const targetIntKey = ty * (1 << targetZ) + tx;

    const exact = this.zoomMaps[targetZ].get(targetIntKey);
    if (exact) {
      exact.lastUsed = ++this.lruTick;
      const subScale = 1 / (1 << shiftToTarget);
      const uvOffsetX = (wx - (tx << shiftToTarget)) * subScale;
      const uvOffsetY = (wy - (ty << shiftToTarget)) * subScale;
      return {
        texture: exact.texture,
        uvOffsetX,
        uvOffsetY,
        uvScaleX: subScale,
        uvScaleY: subScale,
        sourceZoom: targetZ,
      };
    }

    if (requestLoad && !this.disposed) {
      this.enqueueTileLoad(targetZ, tx, ty);
    }

    for (let az = targetZ - 1; az >= STREAM_MIN_ZOOM; az--) {
      const shift = z - az;
      const ax = wx >> shift;
      const ay = wy >> shift;
      const ancestor = this.zoomMaps[az].get(ay * (1 << az) + ax);
      if (ancestor) {
        ancestor.lastUsed = ++this.lruTick;
        const subScale = 1 / (1 << shift);
        const uvOffsetX = (wx - (ax << shift)) * subScale;
        const uvOffsetY = (wy - (ay << shift)) * subScale;
        return {
          texture: ancestor.texture,
          uvOffsetX,
          uvOffsetY,
          uvScaleX: subScale,
          uvScaleY: subScale,
          sourceZoom: az,
        };
      }
    }

    const scale = 1 / n;
    return {
      texture: baseTex,
      uvOffsetX: wx * scale,
      uvOffsetY: wy * scale,
      uvScaleX: scale,
      uvScaleY: scale,
      sourceZoom: 3,
    };
  }

  private enqueueTileLoad(z: number, x: number, y: number): void {
    const key = `${z}/${x}/${y}`;
    if (this.tileCache.has(key) || this.inFlight.has(key)) return;

    const failedTimestamp = this.failedAt.get(key);
    if (failedTimestamp !== undefined && Date.now() - failedTimestamp < FAILED_RETRY_MS) {
      return;
    }

    const tick = ++this.requestTick;
    const existing = this.queue.get(key);
    if (existing) {
      existing.lastRequestedTick = tick;
    } else {
      this.queue.set(key, { key, z, x, y, lastRequestedTick: tick });
      if (this.queue.size > MAX_QUEUE_SIZE) {
        let stalestKey: string | null = null;
        let stalestTick = Infinity;
        for (const [k, req] of this.queue) {
          if (req.lastRequestedTick < stalestTick) {
            stalestTick = req.lastRequestedTick;
            stalestKey = k;
          }
        }
        if (stalestKey) this.queue.delete(stalestKey);
      }
    }

    this.pumpQueue();
  }

  private pumpQueue(): void {
    if (this.disposed) return;

    while (this.inFlight.size < MAX_CONCURRENT_LOADS && this.queue.size > 0) {
      let best: QueuedTileRequest | null = null;
      for (const req of this.queue.values()) {
        if (
          !best ||
          req.lastRequestedTick > best.lastRequestedTick ||
          (req.lastRequestedTick === best.lastRequestedTick && req.z < best.z)
        ) {
          best = req;
        }
      }
      if (!best) break;

      this.queue.delete(best.key);
      if (this.tileCache.has(best.key) || this.inFlight.has(best.key)) continue;

      this.startTileLoad(best);
    }
  }

  private startTileLoad(req: QueuedTileRequest): void {
    const { key, z, x, y } = req;
    this.inFlight.add(key);
    const url = `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;

    loadImage(url, 'anonymous')
      .then((img) => {
        if (this.disposed) return;
        const decoded = extractImagePixels(img, this.tileCanvas ?? undefined, this.tileCtx);
        const elevs = decodeTerrariumToFloat32(decoded.pixels, decoded.width, decoded.height);
        const tex = createDemTexture(
          decoded.pixels,
          elevs,
          decoded.width,
          decoded.height,
          false,
          this.demIsFloat
        );

        const n = 1 << z;
        const intKey = y * n + x;
        const entry: CachedDemTile = {
          key,
          z,
          x,
          y,
          intKey,
          texture: tex,
          elevs,
          size: decoded.width,
          lastUsed: ++this.lruTick,
        };

        this.tileCache.set(key, entry);
        this.zoomMaps[z].set(intKey, entry);
        if (z > this.maxCachedZoom) {
          this.maxCachedZoom = z;
        }
        this.failedAt.delete(key);
        this.dataRevision++;
        const invN = 1 / n;
        this.recentlyLoadedBounds.push({
          uMin: x * invN,
          uMax: (x + 1) * invN,
          vMin: y * invN,
          vMax: (y + 1) * invN,
        });
        this.evictIfNeeded();
      })
      .catch(() => {
        if (!this.disposed) {
          this.failedAt.set(key, Date.now());
        }
      })
      .finally(() => {
        this.inFlight.delete(key);
        if (!this.disposed) {
          this.pumpQueue();
        }
      });
  }

  private evictIfNeeded(): void {
    if (this.tileCache.size <= MAX_CACHED_TILES) return;

    while (this.tileCache.size > MAX_CACHED_TILES) {
      let oldest: CachedDemTile | null = null;
      for (const tile of this.tileCache.values()) {
        if (!oldest || tile.lastUsed < oldest.lastUsed) {
          oldest = tile;
        }
      }
      if (!oldest) break;
      this.tileCache.delete(oldest.key);
      this.zoomMaps[oldest.z].delete(oldest.intKey);
      oldest.texture.dispose();
    }

    let maxZ = 3;
    for (let z = STREAM_MAX_ZOOM; z >= STREAM_MIN_ZOOM; z--) {
      if (this.zoomMaps[z].size > 0) {
        maxZ = z;
        break;
      }
    }
    this.maxCachedZoom = maxZ;
  }

  private sampleFloatBufferBilinear(
    elevs: Float32Array,
    width: number,
    height: number,
    u: number,
    v: number,
    wrapX: boolean
  ): number {
    const fx = u * width - 0.5;
    const fy = v * height - 0.5;
    const x0Raw = Math.floor(fx);
    const y0Raw = Math.floor(fy);
    const tx = fx - x0Raw;
    const ty = fy - y0Raw;

    const maxX = width - 1;
    const maxY = height - 1;

    const x0 = wrapX ? ((x0Raw % width) + width) % width : clamp(x0Raw, 0, maxX);
    const x1 = wrapX ? (((x0Raw + 1) % width) + width) % width : clamp(x0Raw + 1, 0, maxX);
    const y0 = clamp(y0Raw, 0, maxY);
    const y1 = clamp(y0Raw + 1, 0, maxY);

    const row0 = y0 * width;
    const row1 = y1 * width;
    const h00 = elevs[row0 + x0];
    const h10 = elevs[row0 + x1];
    const h01 = elevs[row1 + x0];
    const h11 = elevs[row1 + x1];

    const hx0 = h00 + (h10 - h00) * tx;
    const hx1 = h01 + (h11 - h01) * tx;
    return hx0 + (hx1 - hx0) * ty;
  }

  sampleElevationMeters(u: number, v: number): { elev: number; zoom: number } {
    const uw = wrapUnit(u);
    const vc = clamp(v, 0.00001, 0.99999);

    for (let z = this.maxCachedZoom; z >= STREAM_MIN_ZOOM; z--) {
      const zMap = this.zoomMaps[z];
      if (zMap.size === 0) continue;
      const n = 1 << z;
      const fx = uw * n;
      const fy = vc * n;
      const tx = Math.floor(fx) % n;
      const ty = clamp(Math.floor(fy), 0, n - 1);
      const tile = zMap.get(ty * n + tx);
      if (tile) {
        const lu = fx - tx;
        const lv = fy - ty;
        const elev = this.sampleFloatBufferBilinear(
          tile.elevs,
          tile.size,
          tile.size,
          lu,
          lv,
          false
        );
        return { elev, zoom: z };
      }
    }

    if (this.baseDemElevs && this.baseDemWidth > 0 && this.baseDemHeight > 0) {
      const elev = this.sampleFloatBufferBilinear(
        this.baseDemElevs,
        this.baseDemWidth,
        this.baseDemHeight,
        uw,
        vc,
        true
      );
      return { elev, zoom: 3 };
    }

    return { elev: 0, zoom: 3 };
  }

  private sampleBiomeChannels(u: number, v: number): {
    aridity: number;
    vegetation: number;
    climate: number;
    freshwater: number;
  } {
    if (!this.biomePixels || this.biomeWidth === 0 || this.biomeHeight === 0) {
      return { aridity: 0, vegetation: 0.3, climate: 0.5, freshwater: 0 };
    }

    const uw = wrapUnit(u);
    const vc = clamp(v, 0.00001, 0.99999);
    const w = this.biomeWidth;
    const h = this.biomeHeight;

    const fx = uw * w - 0.5;
    const fy = vc * h - 0.5;
    const x0Raw = Math.floor(fx);
    const y0Raw = Math.floor(fy);
    const tx = fx - x0Raw;
    const ty = fy - y0Raw;

    const x0 = ((x0Raw % w) + w) % w;
    const x1 = (((x0Raw + 1) % w) + w) % w;
    const y0 = clamp(y0Raw, 0, h - 1);
    const y1 = clamp(y0Raw + 1, 0, h - 1);

    const i00 = (y0 * w + x0) * 4;
    const i10 = (y0 * w + x1) * 4;
    const i01 = (y1 * w + x0) * 4;
    const i11 = (y1 * w + x1) * 4;
    const px = this.biomePixels;

    const bilerp = (ch: number): number => {
      const v00 = px[i00 + ch];
      const v10 = px[i10 + ch];
      const v01 = px[i01 + ch];
      const v11 = px[i11 + ch];
      const vx0 = v00 + (v10 - v00) * tx;
      const vx1 = v01 + (v11 - v01) * tx;
      return (vx0 + (vx1 - vx0) * ty) / 255;
    };

    return {
      aridity: bilerp(0),
      vegetation: bilerp(1),
      climate: bilerp(2),
      freshwater: bilerp(3),
    };
  }

  sampleRoadChannels(u: number, v: number): { mainRoad: number; smallTrail: number; mtnMask: number } {
    if (!this.roadsPixels || this.roadsWidth === 0 || this.roadsHeight === 0) {
      return { mainRoad: 0, smallTrail: 0, mtnMask: 0 };
    }
    const uw = wrapUnit(u);
    const vc = clamp(v, 0.00001, 0.99999);
    const w = this.roadsWidth;
    const h = this.roadsHeight;
    const cx = Math.floor(uw * w) % w;
    const cy = clamp(Math.floor(vc * h), 0, h - 1);
    const px = this.roadsPixels;

    let maxR = 0;
    let maxG = 0;
    let maxB = 0;
    for (let dy = -1; dy <= 1; dy++) {
      const y = clamp(cy + dy, 0, h - 1);
      for (let dx = -1; dx <= 1; dx++) {
        const x = (cx + dx + w) % w;
        const idx = (y * w + x) * 4;
        const weight = dx === 0 && dy === 0 ? 1.0 : 0.78;
        const r = px[idx] * weight;
        const g = px[idx + 1] * weight;
        const b = px[idx + 2] * weight;
        if (r > maxR) maxR = r;
        if (g > maxG) maxG = g;
        if (b > maxB) maxB = b;
      }
    }

    return {
      mainRoad: maxR / 255,
      smallTrail: maxG / 255,
      mtnMask: maxB / 255,
    };
  }

  sampleTerrainInfo(worldX: number, worldZ: number): TerrainInfo {
    const { lat, lon } = worldXZToLonLat(worldX, worldZ);
    return this.sampleTerrainInfoLatLon(lat, lon);
  }

  sampleTerrainInfoLatLon(lat: number, lon: number): TerrainInfo {
    const { u, v } = lonLatToMercatorUV(lon, lat);
    const { x: worldX, z: worldZ } = lonLatToWorldXZ(lon, lat);

    const centerSample = this.sampleElevationMeters(u, v);
    const elev = centerSample.elev;
    const zoom = centerSample.zoom;
    const { aridity, vegetation, climate, freshwater } = this.sampleBiomeChannels(u, v);
    const { mainRoad, smallTrail, mtnMask } = this.sampleRoadChannels(u, v);

    const worldPx = 256 * (1 << Math.max(3, zoom));
    const stepUV = 1 / worldPx;
    const eL = this.sampleElevationMeters(u - stepUV, v).elev;
    const eR = this.sampleElevationMeters(u + stepUV, v).elev;
    const eU = this.sampleElevationMeters(u, clamp(v - stepUV, 0.0001, 0.9999)).elev;
    const eD = this.sampleElevationMeters(u, clamp(v + stepUV, 0.0001, 0.9999)).elev;

    const pxMeters = (WORLD_SIZE * metersPerWorldUnitAtLat(lat)) / worldPx;
    const gxC = (eR - eL) / (2 * pxMeters);
    const gzC = (eD - eU) / (2 * pxMeters);
    const gCentral = Math.hypot(gxC, gzC);

    const gx1 = Math.max(Math.abs(elev - eL), Math.abs(elev - eR)) / pxMeters;
    const gz1 = Math.max(Math.abs(elev - eU), Math.abs(elev - eD)) / pxMeters;
    const gOne = Math.hypot(gx1, gz1);

    const rawGrad = Math.max(gCentral, 0.72 * gOne);
    const scaleBoost = Math.max(1.0, Math.pow(pxMeters / 80.0, 0.34));
    const slopeDegrees = Math.atan(rawGrad * scaleBoost) * (180 / Math.PI);

    const biomeId = this.classifyBiome(
      elev,
      slopeDegrees,
      aridity,
      vegetation,
      climate,
      freshwater,
      lat
    );
    const meta = BIOME_META[biomeId];

    const { nearestRegion, nearestPassDistKm, nearestPassName } = this.findNearestLandmark(
      lat,
      lon
    );

    const { roadTier, roadNameZh, roadSpeedBonus } = this.classifyRoad(
      biomeId,
      elev,
      slopeDegrees,
      mainRoad,
      smallTrail,
      mtnMask,
      nearestPassDistKm
    );

    const { infantryPass, armorPass, navalPassable, moveCost, defenseBonus } =
      this.computeMilitaryMetrics(biomeId, elev, slopeDegrees, freshwater, roadTier, roadSpeedBonus);

    const { chokepointGrade, chokepointHint } = this.evaluateChokepoint(
      u,
      v,
      elev,
      slopeDegrees,
      biomeId,
      freshwater,
      infantryPass,
      roadTier,
      worldPx,
      nearestPassDistKm,
      nearestPassName
    );

    const yields = this.computeYields(biomeId, freshwater, chokepointGrade);

    return {
      lat,
      lon,
      worldX,
      worldZ,
      elevationMeters: Math.round(elev),
      slopeDegrees: Math.round(slopeDegrees * 10) / 10,
      aridity: Math.round(aridity * 100) / 100,
      vegetation: Math.round(vegetation * 100) / 100,
      climate: Math.round(climate * 100) / 100,
      freshwater: Math.round(freshwater * 100) / 100,
      biomeId,
      biomeNameZh: meta.nameZh,
      biomeNameEn: meta.nameEn,
      biomeColor: meta.color,
      roadTier,
      roadNameZh,
      roadSpeedBonus,
      infantryPass,
      armorPass,
      navalPassable,
      moveCost,
      defenseBonus,
      chokepointGrade,
      chokepointHint,
      yields,
      nearestRegion,
      demZoom: zoom,
    };
  }

  private classifyRoad(
    biomeId: BiomeId,
    elev: number,
    slopeDeg: number,
    mainRoad: number,
    smallTrail: number,
    mtnMask: number,
    nearestPassDistKm: number
  ): { roadTier: RoadTier; roadNameZh: string; roadSpeedBonus: number } {
    if (biomeId === 'deep_ocean' || biomeId === 'shallow_sea') {
      return { roadTier: 'none', roadNameZh: '无陆路', roadSpeedBonus: 0 };
    }

    const isRugged =
      mtnMask >= 0.30 ||
      slopeDeg >= 4.5 ||
      elev >= 1350 ||
      biomeId === 'mountain' ||
      biomeId === 'hills' ||
      biomeId === 'alpine_peak';

    if (mainRoad >= 0.25 && (isRugged || nearestPassDistKm < 45)) {
      return { roadTier: 'pass_road', roadNameZh: '关隘主道', roadSpeedBonus: 45 };
    }
    if (mainRoad >= 0.28) {
      return { roadTier: 'main_road', roadNameZh: '战略大路', roadSpeedBonus: 55 };
    }
    if (smallTrail >= 0.24 && (isRugged || mtnMask >= 0.22)) {
      return { roadTier: 'small_trail', roadNameZh: '山间小路', roadSpeedBonus: 30 };
    }
    if (biomeId === 'plains' || biomeId === 'steppe') {
      return { roadTier: 'none', roadNameZh: '平原直通(无路)', roadSpeedBonus: 0 };
    }
    return { roadTier: 'none', roadNameZh: '无道路', roadSpeedBonus: 0 };
  }

  private classifyBiome(
    elev: number,
    slopeDeg: number,
    aridity: number,
    vegetation: number,
    climate: number,
    freshwater: number,
    lat: number
  ): BiomeId {
    if (freshwater >= 0.52 && slopeDeg < 6.5) {
      return 'river_lake';
    }
    if (elev <= 0) {
      return elev < -220 ? 'deep_ocean' : 'shallow_sea';
    }
    if (
      (climate < 0.085 && vegetation < 0.08) ||
      (Math.abs(lat) > 74 && elev > 600 && vegetation < 0.08)
    ) {
      return 'polar_ice';
    }

    const aridT = clamp((aridity - 0.24) / (0.38 - 0.24), 0, 1);
    const flatT = 1 - clamp((slopeDeg - 5.5) / (14.0 - 5.5), 0, 1);
    const plateauRainShadow =
      aridT * aridT * (3 - 2 * aridT) * flatT * flatT * (3 - 2 * flatT) * 1050;
    const snowLine = 880 + climate * 4300 + aridity * 4200 + plateauRainShadow;
    if (elev >= snowLine + 240 || (elev >= snowLine - 60 && slopeDeg >= 10.0)) {
      return 'alpine_peak';
    }
    if (slopeDeg >= 11.5 || (elev >= 2350 && slopeDeg >= 5.5) || (elev >= 3450 && aridity < 0.30)) {
      return 'mountain';
    }
    if (slopeDeg >= 4.5 || (elev >= 950 && slopeDeg >= 2.8 && aridity < 0.45)) {
      return 'hills';
    }
    if (climate < 0.175 && vegetation < 0.28) {
      return 'tundra';
    }
    if (climate < 0.305 && vegetation >= 0.22) {
      return 'taiga';
    }
    if (climate >= 0.72 && vegetation >= 0.44 && aridity < 0.16) {
      return 'rainforest';
    }
    if (
      aridity >= 0.32 &&
      vegetation < 0.12 &&
      (elev >= 1250 || (aridity < 0.70 && climate < 0.45 && vegetation < 0.06))
    ) {
      return 'gobi_plateau';
    }
    if (aridity >= 0.58 && vegetation < 0.075 && (climate >= 0.46 || aridity >= 0.73)) {
      return 'desert';
    }
    if (aridity >= 0.34 && vegetation < 0.24) {
      return 'steppe';
    }
    if (vegetation >= 0.43 && aridity < 0.20) {
      return 'temperate_forest';
    }
    return 'plains';
  }

  private computeMilitaryMetrics(
    biomeId: BiomeId,
    elev: number,
    slopeDeg: number,
    freshwater: number,
    roadTier: RoadTier,
    roadSpeedBonus: number
  ): {
    infantryPass: PassabilityLevel;
    armorPass: PassabilityLevel;
    navalPassable: boolean;
    moveCost: number;
    defenseBonus: number;
  } {
    if (biomeId === 'deep_ocean' || biomeId === 'shallow_sea') {
      return {
        infantryPass: 'impassable',
        armorPass: 'impassable',
        navalPassable: true,
        moveCost: 1.0,
        defenseBonus: 0,
      };
    }

    const applyRoadMove = (base: number): number => {
      if (roadSpeedBonus <= 0) return base;
      return Math.round(Math.max(0.6, base * (1 - roadSpeedBonus / 100)) * 10) / 10;
    };

    if (biomeId === 'river_lake') {
      const bridged = roadTier === 'main_road' || roadTier === 'pass_road';
      return {
        infantryPass: bridged ? 'normal' : 'slow',
        armorPass: bridged ? 'chokepoint' : 'impassable',
        navalPassable: elev < 25,
        moveCost: bridged ? 1.4 : 2.6,
        defenseBonus: 35,
      };
    }

    if (roadTier === 'pass_road') {
      return {
        infantryPass: 'chokepoint',
        armorPass: slopeDeg >= 24 ? 'slow' : 'chokepoint',
        navalPassable: false,
        moveCost: applyRoadMove(2.4),
        defenseBonus: slopeDeg >= 10 ? 60 : 40,
      };
    }

    if (roadTier === 'small_trail') {
      return {
        infantryPass: 'chokepoint',
        armorPass:
          slopeDeg >= 9.0 || biomeId === 'mountain' || biomeId === 'alpine_peak'
            ? 'impassable'
            : 'slow',
        navalPassable: false,
        moveCost: applyRoadMove(2.8),
        defenseBonus: slopeDeg >= 10 ? 55 : 35,
      };
    }

    if (biomeId === 'polar_ice' || slopeDeg >= 21.0 || elev >= 4550) {
      return {
        infantryPass: 'impassable',
        armorPass: 'impassable',
        navalPassable: false,
        moveCost: 99,
        defenseBonus: 80,
      };
    }

    if (slopeDeg >= 9.0 || biomeId === 'mountain' || biomeId === 'alpine_peak') {
      return {
        infantryPass: 'chokepoint',
        armorPass: slopeDeg >= 14.0 || elev >= 3400 ? 'impassable' : 'chokepoint',
        navalPassable: false,
        moveCost: 3.2,
        defenseBonus: 55,
      };
    }

    if (biomeId === 'hills' || slopeDeg >= 4.5) {
      return {
        infantryPass: 'normal',
        armorPass: 'slow',
        navalPassable: false,
        moveCost: applyRoadMove(1.8),
        defenseBonus: 30,
      };
    }

    const riverBonus = freshwater >= 0.35 && slopeDeg < 7.0 ? 15 : 0;

    switch (biomeId) {
      case 'rainforest':
        return {
          infantryPass: 'slow',
          armorPass: roadTier === 'main_road' ? 'slow' : 'chokepoint',
          navalPassable: false,
          moveCost: applyRoadMove(2.5),
          defenseBonus: 30 + riverBonus,
        };
      case 'taiga':
      case 'temperate_forest':
        return {
          infantryPass: 'normal',
          armorPass: roadTier === 'main_road' ? 'normal' : 'slow',
          navalPassable: false,
          moveCost: applyRoadMove(1.6),
          defenseBonus: 25 + riverBonus,
        };
      case 'desert':
      case 'gobi_plateau':
      case 'tundra':
        return {
          infantryPass: roadTier === 'main_road' ? 'normal' : 'slow',
          armorPass: roadTier === 'main_road' ? 'normal' : 'slow',
          navalPassable: false,
          moveCost: applyRoadMove(1.9),
          defenseBonus: 10 + riverBonus,
        };
      case 'steppe':
        return {
          infantryPass: 'fast',
          armorPass: 'fast',
          navalPassable: false,
          moveCost: applyRoadMove(1.1),
          defenseBonus: 5 + riverBonus,
        };
      case 'plains':
      default:
        return {
          infantryPass: 'fast',
          armorPass: 'fast',
          navalPassable: false,
          moveCost: applyRoadMove(1.0),
          defenseBonus: riverBonus,
        };
    }
  }

  private evaluateChokepoint(
    u: number,
    v: number,
    elev: number,
    slopeDeg: number,
    biomeId: BiomeId,
    freshwater: number,
    infantryPass: PassabilityLevel,
    roadTier: RoadTier,
    worldPx: number,
    nearestPassDistKm: number,
    nearestPassName: string | null
  ): { chokepointGrade: 'S' | 'A' | 'B' | 'C' | '-'; chokepointHint: string } {
    if (biomeId === 'deep_ocean') {
      return { chokepointGrade: '-', chokepointHint: '深海大洋 · 远洋舰队机动航道' };
    }
    if (biomeId === 'shallow_sea') {
      if (nearestPassDistKm < 65 && nearestPassName) {
        return {
          chokepointGrade: 'S',
          chokepointHint: `S级海上咽喉（临近${nearestPassName}）· 封锁即可锁死海峡航运与两栖通道`,
        };
      }
      return { chokepointGrade: 'C', chokepointHint: '浅海近岸 · 可部署海岸炮台与两栖登陆防御' };
    }
    if (infantryPass === 'impassable') {
      return {
        chokepointGrade: '-',
        chokepointHint: '绝壁天险 / 极高雪岭 · 无道路不可直越，天然侧翼屏障',
      };
    }

    const ringUV = clamp(Math.max(2.5 / 2048, 6.0 / worldPx), 0.00015, 0.0022);
    const eN = this.sampleElevationMeters(u, clamp(v - ringUV, 0.0001, 0.9999)).elev;
    const eS = this.sampleElevationMeters(u, clamp(v + ringUV, 0.0001, 0.9999)).elev;
    const eE = this.sampleElevationMeters(u + ringUV, v).elev;
    const eW = this.sampleElevationMeters(u - ringUV, v).elev;
    const eNE = this.sampleElevationMeters(u + ringUV * 0.71, clamp(v - ringUV * 0.71, 0.0001, 0.9999)).elev;
    const eSW = this.sampleElevationMeters(u - ringUV * 0.71, clamp(v + ringUV * 0.71, 0.0001, 0.9999)).elev;
    const eNW = this.sampleElevationMeters(u - ringUV * 0.71, clamp(v - ringUV * 0.71, 0.0001, 0.9999)).elev;
    const eSE = this.sampleElevationMeters(u + ringUV * 0.71, clamp(v + ringUV * 0.71, 0.0001, 0.9999)).elev;

    const dualFlank = Math.max(
      Math.min(eN - elev, eS - elev),
      Math.min(eE - elev, eW - elev),
      Math.min(eNE - elev, eSW - elev),
      Math.min(eNW - elev, eSE - elev)
    );
    const maxPeakFlank = Math.max(eN, eS, eE, eW, eNE, eSW, eNW, eSE) - elev;
    const minNeighborElev = Math.min(eN, eS, eE, eW, eNE, eSW, eNW, eSE);
    const hasWaterPinch = (minNeighborElev <= 0 || freshwater >= 0.35) && maxPeakFlank >= 260;

    if (
      (roadTier === 'pass_road' &&
        (dualFlank >= 160 || maxPeakFlank >= 240 || slopeDeg >= 6.5 || nearestPassDistKm < 60)) ||
      (nearestPassDistKm < 45 && nearestPassName) ||
      dualFlank >= 320 ||
      hasWaterPinch ||
      (slopeDeg >= 10.5 && slopeDeg < 20.5 && maxPeakFlank >= 380)
    ) {
      const tag = nearestPassDistKm < 60 && nearestPassName ? `（${nearestPassName}要冲）` : '';
      const roadNote =
        roadTier === 'pass_road'
          ? '关隘大路穿行于险峰夹道之间，筑城扼守可锁死主力咽喉'
          : '两翼绝壁夹峙或依山临水，一夫当关万夫莫开';
      return {
        chokepointGrade: 'S',
        chokepointHint: `S级关隘天险${tag} · ${roadNote}`,
      };
    }

    if (roadTier === 'small_trail') {
      return {
        chokepointGrade: 'A',
        chokepointHint: 'A级山间险道小路 · 仅限轻步兵奇袭穿插，重装甲受阻，宜设伏兵哨卡',
      };
    }

    if (
      (slopeDeg >= 9.0 && slopeDeg < 21.0) ||
      dualFlank >= 160 ||
      (freshwater >= 0.48 && maxPeakFlank >= 140)
    ) {
      return {
        chokepointGrade: 'A',
        chokepointHint: 'A级战略隘口 · 地形逼仄且装甲展开困难，极佳前线要塞选址',
      };
    }

    if (slopeDeg >= 4.5 || biomeId === 'hills' || biomeId === 'river_lake') {
      return {
        chokepointGrade: 'B',
        chokepointHint: 'B级高地/河防 · 具备天然防御加成，大江河谷与丘陵适宜构筑防线',
      };
    }

    if (
      biomeId === 'temperate_forest' ||
      biomeId === 'rainforest' ||
      biomeId === 'taiga' ||
      biomeId === 'desert' ||
      biomeId === 'gobi_plateau'
    ) {
      return {
        chokepointGrade: 'C',
        chokepointHint: 'C级复杂地形 · 拖滞敌军行军与补给，但仍需防备迂回包抄',
      };
    }

    return {
      chokepointGrade: '-',
      chokepointHint: '开阔平原直通区 · 相邻六角格虚线互联，利于主力装甲展开会战',
    };
  }

  private computeYields(
    biomeId: BiomeId,
    freshwater: number,
    grade: 'S' | 'A' | 'B' | 'C' | '-'
  ): { food: number; production: number; strategic: number } {
    const strategicBase =
      grade === 'S' ? 5 : grade === 'A' ? 4 : grade === 'B' ? 3 : grade === 'C' ? 2 : 1;
    const riverFood = freshwater >= 0.25 ? 1 : 0;

    switch (biomeId) {
      case 'plains':
        return { food: Math.min(5, 4 + riverFood), production: 2, strategic: strategicBase };
      case 'river_lake':
        return { food: 4, production: 2, strategic: Math.max(3, strategicBase) };
      case 'temperate_forest':
        return { food: 2 + riverFood, production: 4, strategic: strategicBase };
      case 'hills':
        return { food: 1 + riverFood, production: 4, strategic: Math.max(3, strategicBase) };
      case 'mountain':
        return { food: 0, production: 3, strategic: Math.max(4, strategicBase) };
      case 'alpine_peak':
        return { food: 0, production: 2, strategic: 4 };
      case 'steppe':
        return { food: 2, production: 2, strategic: strategicBase };
      case 'rainforest':
        return { food: 2, production: 3, strategic: strategicBase };
      case 'taiga':
        return { food: 1, production: 3, strategic: strategicBase };
      case 'desert':
        return { food: 0, production: 1, strategic: strategicBase };
      case 'gobi_plateau':
        return { food: 1, production: 2, strategic: Math.max(2, strategicBase) };
      case 'tundra':
        return { food: 1, production: 1, strategic: strategicBase };
      case 'polar_ice':
        return { food: 0, production: 0, strategic: 1 };
      case 'shallow_sea':
        return { food: 2, production: 1, strategic: Math.max(2, strategicBase) };
      case 'deep_ocean':
      default:
        return { food: 1, production: 0, strategic: 1 };
    }
  }

  private findNearestLandmark(
    lat: number,
    lon: number
  ): { nearestRegion: string | null; nearestPassDistKm: number; nearestPassName: string | null } {
    let bestScore = Infinity;
    let bestName: string | null = null;
    let nearestPassDistKm = Infinity;
    let nearestPassName: string | null = null;

    for (let i = 0; i < EARTH_LANDMARKS.length; i++) {
      const lm = EARTH_LANDMARKS[i];
      const dist = haversineKm(lat, lon, lm.lat, lm.lon);

      if ((lm.category === 'pass' || lm.category === 'strait') && dist < nearestPassDistKm) {
        nearestPassDistKm = dist;
        nearestPassName = lm.nameZh;
      }

      const maxRadius =
        lm.category === 'pass' || lm.category === 'strait'
          ? 140
          : lm.category === 'desert' || lm.category === 'forest'
            ? 920
            : 560;

      if (dist <= maxRadius) {
        const priorityWeight = lm.category === 'pass' || lm.category === 'strait' ? 0.65 : 1.0;
        const score = (dist / maxRadius) * priorityWeight;
        if (score < bestScore) {
          bestScore = score;
          bestName = lm.nameZh;
        }
      }
    }

    return { nearestRegion: bestName, nearestPassDistKm, nearestPassName };
  }

  getCacheStats(): { activeLoads: number; cachedTiles: number } {
    return {
      activeLoads: this.inFlight.size,
      cachedTiles: this.tileCache.size,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.queue.clear();
    this.inFlight.clear();
    this.failedAt.clear();
    this.recentlyLoadedBounds = [];

    for (const tile of this.tileCache.values()) {
      tile.texture.dispose();
    }
    this.tileCache.clear();
    for (const zMap of this.zoomMaps) {
      zMap.clear();
    }

    this.baseDemTexture?.dispose();
    this.biomeTexture?.dispose();
    this.albedoTexture?.dispose();
    this.roadsTexture?.dispose();
    this.fallbackDemTexture.dispose();
    this.fallbackBiomeTexture.dispose();
    this.fallbackAlbedoTexture.dispose();
    this.fallbackRoadsTexture.dispose();

    this.baseDemTexture = null;
    this.biomeTexture = null;
    this.albedoTexture = null;
    this.roadsTexture = null;
    this.baseDemElevs = null;
    this.biomePixels = null;
    this.roadsPixels = null;
    this.roadSegments = [];
    this.tileCanvas = null;
    this.tileCtx = null;
  }
}
