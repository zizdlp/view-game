import * as THREE from 'three';

/**
 * Shared 4-bucket GPU-instanced 3D city model kit.
 * Coordinate convention (LOCKED across all builders & CityRenderer):
 * - Centered at (0, 0, 0), ground level at Y = 0, +Y = UP, +Z = Front / Seaward axis.
 * - Footprint radius ~1.0 (scaled dynamically by tier & camera altitude in CityRenderer).
 * - Foundation plinths extend down to Y = -0.35 so cities sit solidly on 3D slopes with zero floating edges.
 */
export interface CityModelKit {
  /** Walls, keeps, halls, chimneys, harbor quays, ship hulls (vertex-colored). */
  masonry: THREE.BufferGeometry;
  /** Swept eaves, Gothic spires, Renaissance/Islamic domes, roofs, sails (vertex-colored). */
  roof: THREE.BufferGeometry;
  /** Gold finials, banners, metallic/wood trim, ship masts (vertex-colored). */
  trim: THREE.BufferGeometry;
  /** Warm palace windows, furnace embers, lighthouse lanterns, braziers (unlit emissive vertex-colored). */
  glow: THREE.BufferGeometry;
}

export type KitBucket = keyof CityModelKit;

export type ShipStyle = 'junk' | 'cog' | 'galley' | 'dhow';

export interface WallRingOptions {
  /** Perimeter silhouette: 'square' (Ming/Roman), 'octagon' (bastion/castle), or 'circle' (hill fort). */
  shape?: 'square' | 'octagon' | 'circle';
  /** Leave a clear front gateway opening centered on the +Z wall face. */
  gateFrontZ?: boolean;
  /** Omit the front (+Z) wall entirely (ideal for coastal ports opening toward the sea!). */
  openFrontZ?: boolean;
  /** Add raised crenellations / merlons along the wall tops. */
  crenels?: boolean;
  /** Add heavier bastion corner towers. */
  cornerTowers?: boolean;
  towerHeight?: number;
  towerRadius?: number;
  towerColor?: number;
  rotY?: number;
}

interface BucketAccum {
  positions: number[];
  normals: number[];
  colors: number[];
}

const _tmpColor = new THREE.Color();

function createBucket(): BucketAccum {
  return { positions: [], normals: [], colors: [] };
}

function finalizeBucket(acc: BucketAccum): THREE.BufferGeometry {
  const geom = new THREE.BufferGeometry();
  if (acc.positions.length === 0) {
    // Non-empty degenerate fallback triangle buried inside foundation plinth so InstancedMesh never breaks
    geom.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([0, -0.35, 0, 0.0001, -0.35, 0, 0, -0.35, 0.0001], 3)
    );
    geom.setAttribute('normal', new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0], 3));
    geom.setAttribute('color', new THREE.Float32BufferAttribute([1, 1, 1, 1, 1, 1, 1, 1, 1], 3));
    geom.computeBoundingSphere();
    return geom;
  }

  geom.setAttribute('position', new THREE.Float32BufferAttribute(acc.positions, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(acc.normals, 3));
  geom.setAttribute('color', new THREE.Float32BufferAttribute(acc.colors, 3));
  geom.computeBoundingSphere();
  return geom;
}

/**
 * Compute total triangle count across all 4 buckets of a CityModelKit.
 */
export function getKitTriangleCount(kit: CityModelKit): number {
  const count = (g: THREE.BufferGeometry): number => {
    const pos = g.getAttribute('position');
    return pos ? Math.floor(pos.count / 3) : 0;
  };
  return count(kit.masonry) + count(kit.roof) + count(kit.trim) + count(kit.glow);
}

/**
 * Dispose all 4 BufferGeometries inside a CityModelKit.
 */
export function disposeCityModelKit(kit: CityModelKit): void {
  kit.masonry.dispose();
  kit.roof.dispose();
  kit.trim.dispose();
  kit.glow.dispose();
}

/**
 * Clean procedural architectural mesh builder for 1400 AD 3D city kits.
 *
 * IMPORTANT Y CONVENTION:
 * Every primitive method takes `yBottom` (the bottom/base Y coordinate of the piece)
 * so stacking roofs on walls (`yBottom = wallHeight`) and sinking plinths (`yBottom = -0.35`)
 * is always exact and intuitive!
 */
export class CityKitBuilder {
  private readonly buckets: Record<KitBucket, BucketAccum> = {
    masonry: createBucket(),
    roof: createBucket(),
    trim: createBucket(),
    glow: createBucket(),
  };

  /**
   * Push one outward-wound triangle (a -> b -> c CCW when viewed from outside) with crisp flat normal.
   */
  private pushTri(
    bucket: KitBucket,
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    cx: number,
    cy: number,
    cz: number,
    r: number,
    g: number,
    b: number
  ): void {
    const ux = bx - ax;
    const uy = by - ay;
    const uz = bz - az;
    const vx = cx - ax;
    const vy = cy - ay;
    const vz = cz - az;
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-8) return;
    nx /= len;
    ny /= len;
    nz /= len;

    const acc = this.buckets[bucket];
    acc.positions.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    acc.normals.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
    acc.colors.push(r, g, b, r, g, b, r, g, b);
  }

  /**
   * Push a CCW outward quad (p0 -> p1 -> p2 -> p3) as 2 triangles.
   */
  private pushQuad(
    bucket: KitBucket,
    p0x: number,
    p0y: number,
    p0z: number,
    p1x: number,
    p1y: number,
    p1z: number,
    p2x: number,
    p2y: number,
    p2z: number,
    p3x: number,
    p3y: number,
    p3z: number,
    r: number,
    g: number,
    b: number
  ): void {
    this.pushTri(bucket, p0x, p0y, p0z, p1x, p1y, p1z, p2x, p2y, p2z, r, g, b);
    this.pushTri(bucket, p0x, p0y, p0z, p2x, p2y, p2z, p3x, p3y, p3z, r, g, b);
  }

  private unpackColor(colorHex: number): [number, number, number] {
    _tmpColor.setHex(colorHex);
    return [_tmpColor.r, _tmpColor.g, _tmpColor.b];
  }

  /**
   * Add a solid rectangular prism with bottom face at `yBottom` and top face at `yBottom + sy`.
   */
  addBox(
    bucket: KitBucket,
    x: number,
    yBottom: number,
    z: number,
    sx: number,
    sy: number,
    sz: number,
    colorHex: number,
    rotY = 0
  ): this {
    const [r, g, b] = this.unpackColor(colorHex);
    const hx = sx * 0.5;
    const hz = sz * 0.5;
    const y0 = yBottom;
    const y1 = yBottom + sy;
    const c = Math.cos(rotY);
    const s = Math.sin(rotY);

    const tx = (lx: number, lz: number): number => x + lx * c + lz * s;
    const tz = (lx: number, lz: number): number => z - lx * s + lz * c;

    // 4 bottom corners & 4 top corners
    const x00 = tx(-hx, -hz), z00 = tz(-hx, -hz);
    const x10 = tx(hx, -hz), z10 = tz(hx, -hz);
    const x11 = tx(hx, hz), z11 = tz(hx, hz);
    const x01 = tx(-hx, hz), z01 = tz(-hx, hz);

    // Top (+Y)
    this.pushQuad(bucket, x01, y1, z01, x11, y1, z11, x10, y1, z10, x00, y1, z00, r, g, b);
    // Front (+Z)
    this.pushQuad(bucket, x01, y0, z01, x11, y0, z11, x11, y1, z11, x01, y1, z01, r, g, b);
    // Back (-Z)
    this.pushQuad(bucket, x10, y0, z10, x00, y0, z00, x00, y1, z00, x10, y1, z10, r, g, b);
    // Right (+X)
    this.pushQuad(bucket, x11, y0, z11, x10, y0, z10, x10, y1, z10, x11, y1, z11, r, g, b);
    // Left (-X)
    this.pushQuad(bucket, x00, y0, z00, x01, y0, z01, x01, y1, z01, x00, y1, z00, r, g, b);
    return this;
  }

  /**
   * Add a tapered cylinder / prism (bottom at `yBottom`, top at `yBottom + height`).
   * Works for round towers (`segments = 10..12`), octagonal pagodas (`8`), chimneys, or frustum pyramids (`4`, `rotY = Math.PI/4`).
   */
  addCylinder(
    bucket: KitBucket,
    x: number,
    yBottom: number,
    z: number,
    radiusBottom: number,
    radiusTop: number,
    height: number,
    segments: number,
    colorHex: number,
    rotY = 0
  ): this {
    const [r, g, b] = this.unpackColor(colorHex);
    const segs = Math.max(3, Math.floor(segments));
    const y0 = yBottom;
    const y1 = yBottom + height;

    for (let i = 0; i < segs; i++) {
      const a0 = rotY + (i / segs) * Math.PI * 2;
      const a1 = rotY + ((i + 1) / segs) * Math.PI * 2;
      const c0 = Math.cos(a0), s0 = Math.sin(a0);
      const c1 = Math.cos(a1), s1 = Math.sin(a1);

      const bx0 = x + c0 * radiusBottom, bz0 = z + s0 * radiusBottom;
      const bx1 = x + c1 * radiusBottom, bz1 = z + s1 * radiusBottom;
      const tx0 = x + c0 * radiusTop, tz0 = z + s0 * radiusTop;
      const tx1 = x + c1 * radiusTop, tz1 = z + s1 * radiusTop;

      // Outward CCW side face (angle increases clockwise around +Y in XZ? Check: (cos a, 0, sin a):
      // a=0 -> +X, a=PI/2 -> +Z, so from outside +X looking inward, +Z is to the LEFT -> p0->p1 goes clockwise!
      // Therefore outward CCW is bx1 -> bx0 -> tx0 -> tx1!)
      this.pushQuad(bucket, bx1, y0, bz1, bx0, y0, bz0, tx0, y1, tz0, tx1, y1, tz1, r, g, b);

      // Top cap (+Y)
      if (radiusTop > 1e-4) {
        this.pushTri(bucket, x, y1, z, tx1, y1, tz1, tx0, y1, tz0, r, g, b);
      }
    }
    return this;
  }

  /**
   * Add a cone / spire with circular or polygonal base at `yBottom` and apex at `yBottom + height`.
   */
  addCone(
    bucket: KitBucket,
    x: number,
    yBottom: number,
    z: number,
    radius: number,
    height: number,
    segments: number,
    colorHex: number,
    rotY = 0
  ): this {
    const [r, g, b] = this.unpackColor(colorHex);
    const segs = Math.max(3, Math.floor(segments));
    const y0 = yBottom;
    const y1 = yBottom + height;

    for (let i = 0; i < segs; i++) {
      const a0 = rotY + (i / segs) * Math.PI * 2;
      const a1 = rotY + ((i + 1) / segs) * Math.PI * 2;
      const bx0 = x + Math.cos(a0) * radius;
      const bz0 = z + Math.sin(a0) * radius;
      const bx1 = x + Math.cos(a1) * radius;
      const bz1 = z + Math.sin(a1) * radius;

      this.pushTri(bucket, bx1, y0, bz1, bx0, y0, bz0, x, y1, z, r, g, b);
    }
    return this;
  }

  /**
   * Add a sculpted hemispherical, Renaissance ribbed, or Islamic onion dome (base at `yBottom`).
   * - `onionFactor = 0`: classic smooth hemispherical / Renaissance dome.
   * - `onionFactor = 0.22..0.38`: bulbous Timurid / Islamic onion dome with pointed ogee crown!
   */
  addDome(
    bucket: KitBucket,
    x: number,
    yBottom: number,
    z: number,
    radius: number,
    height: number,
    segments: number,
    colorHex: number,
    onionFactor = 0
  ): this {
    const [r, g, b] = this.unpackColor(colorHex);
    const segs = Math.max(6, Math.floor(segments));
    const rings = onionFactor > 0.01 ? 5 : 4;

    const ringProfile = (t: number): { rad: number; y: number } => {
      if (onionFactor > 0.01) {
        // Bulbous lower belly swelling slightly past base radius, then sweeping into a crisp ogee point
        const baseArch = Math.sin((1 - t) * Math.PI * 0.5);
        const swell = Math.sin(t * Math.PI) * onionFactor * (1 - t * 0.6);
        const ogeeTaper = t > 0.65 ? Math.pow(1 - (t - 0.65) / 0.35, 1.35) : 1.0;
        const rad = radius * Math.max(0, (baseArch + swell) * (t > 0.65 ? Math.min(1, ogeeTaper * 1.35) : 1));
        const y = yBottom + height * Math.pow(t, 0.88);
        return { rad: t >= 0.999 ? 0 : rad, y };
      }
      const phi = t * Math.PI * 0.5;
      return {
        rad: t >= 0.999 ? 0 : radius * Math.cos(phi),
        y: yBottom + height * Math.sin(phi),
      };
    };

    for (let ri = 0; ri < rings; ri++) {
      const p0 = ringProfile(ri / rings);
      const p1 = ringProfile((ri + 1) / rings);

      for (let i = 0; i < segs; i++) {
        const a0 = (i / segs) * Math.PI * 2;
        const a1 = ((i + 1) / segs) * Math.PI * 2;
        const c0 = Math.cos(a0), s0 = Math.sin(a0);
        const c1 = Math.cos(a1), s1 = Math.sin(a1);

        const x00 = x + c0 * p0.rad, z00 = z + s0 * p0.rad;
        const x10 = x + c1 * p0.rad, z10 = z + s1 * p0.rad;
        const x01 = x + c0 * p1.rad, z01 = z + s0 * p1.rad;
        const x11 = x + c1 * p1.rad, z11 = z + s1 * p1.rad;

        if (p1.rad < 1e-4) {
          this.pushTri(bucket, x10, p0.y, z10, x00, p0.y, z00, x, p1.y, z, r, g, b);
        } else {
          this.pushQuad(bucket, x10, p0.y, z10, x00, p0.y, z00, x01, p1.y, z01, x11, p1.y, z11, r, g, b);
        }
      }
    }
    return this;
  }

  /**
   * Add a pitched European gable roof (triangular prism, ridge running along local Z axis by default).
   */
  addGableRoof(
    bucket: KitBucket,
    x: number,
    yBottom: number,
    z: number,
    width: number,
    height: number,
    depth: number,
    colorHex: number,
    rotY = 0
  ): this {
    const [r, g, b] = this.unpackColor(colorHex);
    const hx = width * 0.5;
    const hz = depth * 0.5;
    const y0 = yBottom;
    const y1 = yBottom + height;
    const c = Math.cos(rotY);
    const s = Math.sin(rotY);

    const tx = (lx: number, lz: number): number => x + lx * c + lz * s;
    const tz = (lx: number, lz: number): number => z - lx * s + lz * c;

    const flx = tx(-hx, hz), flz = tz(-hx, hz);
    const frx = tx(hx, hz), frz = tz(hx, hz);
    const blx = tx(-hx, -hz), blz = tz(-hx, -hz);
    const brx = tx(hx, -hz), brz = tz(hx, -hz);
    const rfx = tx(0, hz), rfz = tz(0, hz);
    const rbx = tx(0, -hz), rbz = tz(0, -hz);

    // Front gable (+Z)
    this.pushTri(bucket, flx, y0, flz, frx, y0, frz, rfx, y1, rfz, r, g, b);
    // Back gable (-Z)
    this.pushTri(bucket, brx, y0, brz, blx, y0, blz, rbx, y1, rbz, r, g, b);
    // Right slope (+X)
    this.pushQuad(bucket, frx, y0, frz, brx, y0, brz, rbx, y1, rbz, rfx, y1, rfz, r, g, b);
    // Left slope (-X)
    this.pushQuad(bucket, blx, y0, blz, flx, y0, flz, rfx, y1, rfz, rbx, y1, rbz, r, g, b);
    return this;
  }

  /**
   * Add an authentic East Asian concave swept hip-and-gable roof with flared upturned eaves (飞檐翘角)!
   * Base eave sits at `yBottom`, ridge crown rises to `yBottom + height`.
   * Ridge runs along local X (wider side) when `widthBottom >= depthBottom`.
   */
  addPagodaEaveRoof(
    bucket: KitBucket,
    x: number,
    yBottom: number,
    z: number,
    widthBottom: number,
    depthBottom: number,
    height: number,
    colorHex: number,
    rotY = 0,
    flare = 0.22
  ): this {
    const [r, g, b] = this.unpackColor(colorHex);
    const c = Math.cos(rotY);
    const s = Math.sin(rotY);
    const tx = (lx: number, lz: number): number => x + lx * c + lz * s;
    const tz = (lx: number, lz: number): number => z - lx * s + lz * c;

    // 3 vertical tiers forming the unmistakable concave Chinese roof curve + upturned corner eaves
    const hw0 = widthBottom * 0.5;
    const hd0 = depthBottom * 0.5;
    const hw1 = hw0 * 0.72;
    const hd1 = hd0 * 0.72;
    const hw2 = hw0 * 0.44;
    const hd2 = hd0 * 0.44;
    const ridgeHalfX = Math.max(0.01, (widthBottom - depthBottom) * 0.34);
    const ridgeHalfZ = Math.max(0.01, (depthBottom - widthBottom) * 0.34);

    // Subtle upturned outer corners (飞檐翘角!)
    const cornerLift = height * flare;
    const yEaveMid = yBottom;
    const yEaveCorner = yBottom + cornerLift;
    const yMid1 = yBottom + height * 0.34;
    const yMid2 = yBottom + height * 0.72;
    const yTop = yBottom + height;

    // Helper for a 4-corner ring with distinct corner vs edge-midpoint Y (gives genuine curved upturned corners!)
    const buildRing = (
      hw: number,
      hd: number,
      yCorner: number,
      yEdge: number
    ): Array<[number, number, number]> => [
      [tx(-hw, hd), yCorner, tz(-hw, hd)],   // 0: FL corner
      [tx(0, hd), yEdge, tz(0, hd)],         // 1: F mid
      [tx(hw, hd), yCorner, tz(hw, hd)],     // 2: FR corner
      [tx(hw, 0), yEdge, tz(hw, 0)],         // 3: R mid
      [tx(hw, -hd), yCorner, tz(hw, -hd)],   // 4: BR corner
      [tx(0, -hd), yEdge, tz(0, -hd)],       // 5: B mid
      [tx(-hw, -hd), yCorner, tz(-hw, -hd)], // 6: BL corner
      [tx(-hw, 0), yEdge, tz(-hw, 0)],       // 7: L mid
    ];

    const r0 = buildRing(hw0, hd0, yEaveCorner, yEaveMid);
    const r1 = buildRing(hw1, hd1, yMid1 + cornerLift * 0.2, yMid1);
    const r2 = buildRing(hw2, hd2, yMid2, yMid2);
    const r3 = buildRing(ridgeHalfX, ridgeHalfZ, yTop, yTop);

    const stitchRings = (
      lo: Array<[number, number, number]>,
      hi: Array<[number, number, number]>
    ): void => {
      for (let i = 0; i < 8; i++) {
        const j = (i + 1) & 7;
        const a = lo[i];
        const bPt = lo[j];
        const cPt = hi[j];
        const dPt = hi[i];
        // Note ring walks FL(0) -> F(1) -> FR(2) -> R(3) -> BR(4) -> B(5) -> BL(6) -> L(7),
        // which is CCW around +Y from outside! So a -> bPt -> cPt -> dPt faces outward!
        this.pushQuad(
          bucket,
          a[0], a[1], a[2],
          bPt[0], bPt[1], bPt[2],
          cPt[0], cPt[1], cPt[2],
          dPt[0], dPt[1], dPt[2],
          r, g, b
        );
      }
    };

    stitchRings(r0, r1);
    stitchRings(r1, r2);
    stitchRings(r2, r3);

    // Top ridge cap
    const topL = r3[7];
    const topR = r3[3];
    const topF = r3[1];
    const topB = r3[5];
    this.pushQuad(
      bucket,
      topL[0], topL[1], topL[2],
      topF[0], topF[1], topF[2],
      topR[0], topR[1], topR[2],
      topB[0], topB[1], topB[2],
      r, g, b
    );
    return this;
  }

  /**
   * Add a grounded foundation plinth extending down to `bottomY` (default `-0.35`)
   * so cities sit solidly on steep mountain slopes with ZERO floating corners.
   */
  addPlinth(
    bucket: KitBucket,
    radius: number,
    topY = 0.04,
    bottomY = -0.35,
    colorHex = 0x7b7265,
    segments = 8,
    rotY = Math.PI / 8
  ): this {
    return this.addCylinder(
      bucket,
      0,
      bottomY,
      0,
      radius * 1.12,
      radius,
      topY - bottomY,
      segments,
      colorHex,
      rotY
    );
  }

  /**
   * Add a fortified city wall ring around `(0, 0)` with optional front gateway, open harbor side,
   * crenellations, and heavy corner bastion towers.
   */
  addWallRing(
    bucket: KitBucket,
    radiusX: number,
    radiusZ: number,
    height: number,
    thickness: number,
    yBottom: number,
    colorHex: number,
    opts: WallRingOptions = {}
  ): this {
    const shape = opts.shape ?? 'square';
    const rotY = opts.rotY ?? 0;
    const towerColor = opts.towerColor ?? colorHex;
    const towerH = opts.towerHeight ?? height * 1.48;
    const towerR = opts.towerRadius ?? thickness * 1.15;

    if (shape === 'square') {
      const c = Math.cos(rotY);
      const s = Math.sin(rotY);
      const tx = (lx: number, lz: number): number => lx * c + lz * s;
      const tz = (lx: number, lz: number): number => -lx * s + lz * c;

      const fullW = radiusX * 2 + thickness;
      const fullD = radiusZ * 2 + thickness;

      // Back (-Z), Left (-X), Right (+X) walls
      this.addBox(bucket, tx(0, -radiusZ), yBottom, tz(0, -radiusZ), fullW, height, thickness, colorHex, rotY);
      this.addBox(bucket, tx(-radiusX, 0), yBottom, tz(-radiusX, 0), thickness, height, fullD, colorHex, rotY);
      this.addBox(bucket, tx(radiusX, 0), yBottom, tz(radiusX, 0), thickness, height, fullD, colorHex, rotY);

      // Front (+Z) wall
      if (!opts.openFrontZ) {
        if (opts.gateFrontZ) {
          const wingW = radiusX * 0.72;
          const offX = radiusX - wingW * 0.5 + thickness * 0.25;
          this.addBox(bucket, tx(-offX, radiusZ), yBottom, tz(-offX, radiusZ), wingW, height, thickness, colorHex, rotY);
          this.addBox(bucket, tx(offX, radiusZ), yBottom, tz(offX, radiusZ), wingW, height, thickness, colorHex, rotY);
          // Gate lintel bridge
          this.addBox(
            bucket,
            tx(0, radiusZ),
            yBottom + height * 0.62,
            tz(0, radiusZ),
            radiusX * 0.62,
            height * 0.38,
            thickness * 1.12,
            colorHex,
            rotY
          );
        } else {
          this.addBox(bucket, tx(0, radiusZ), yBottom, tz(0, radiusZ), fullW, height, thickness, colorHex, rotY);
        }
      }

      // Optional merlons / crenellations along wall crest
      if (opts.crenels) {
        const mH = height * 0.18;
        const mW = thickness * 0.9;
        const steps = 4;
        for (let i = 0; i < steps; i++) {
          const frac = -0.68 + (i / (steps - 1)) * 1.36;
          this.addBox(bucket, tx(frac * radiusX, -radiusZ), yBottom + height, tz(frac * radiusX, -radiusZ), mW, mH, thickness * 0.6, colorHex, rotY);
          this.addBox(bucket, tx(-radiusX, frac * radiusZ), yBottom + height, tz(-radiusX, frac * radiusZ), thickness * 0.6, mH, mW, colorHex, rotY);
          this.addBox(bucket, tx(radiusX, frac * radiusZ), yBottom + height, tz(radiusX, frac * radiusZ), thickness * 0.6, mH, mW, colorHex, rotY);
          if (!opts.openFrontZ && (!opts.gateFrontZ || Math.abs(frac) > 0.3)) {
            this.addBox(bucket, tx(frac * radiusX, radiusZ), yBottom + height, tz(frac * radiusX, radiusZ), mW, mH, thickness * 0.6, colorHex, rotY);
          }
        }
      }

      if (opts.cornerTowers) {
        const corners: Array<[number, number]> = [
          [-radiusX, -radiusZ],
          [radiusX, -radiusZ],
          [-radiusX, radiusZ],
          [radiusX, radiusZ],
        ];
        for (const [cx, cz] of corners) {
          this.addBox(
            bucket,
            tx(cx, cz),
            yBottom,
            tz(cx, cz),
            towerR * 1.85,
            towerH,
            towerR * 1.85,
            towerColor,
            rotY
          );
        }
      }
      return this;
    }

    // Octagonal or circular ring built from crisp straight curtain segments
    const sides = shape === 'octagon' ? 8 : 10;
    for (let i = 0; i < sides; i++) {
      const a0 = rotY + (i / sides) * Math.PI * 2;
      const a1 = rotY + ((i + 1) / sides) * Math.PI * 2;
      const midA = (a0 + a1) * 0.5;
      const mx = Math.sin(midA) * radiusX;
      const mz = Math.cos(midA) * radiusZ;

      // Skip front (+Z) segment when openFrontZ or gateFrontZ
      if ((opts.openFrontZ || opts.gateFrontZ) && mz > radiusZ * 0.72 && Math.abs(mx) < radiusX * 0.45) {
        if (opts.gateFrontZ && !opts.openFrontZ) {
          this.addBox(
            bucket,
            mx,
            yBottom + height * 0.58,
            mz,
            (2 * Math.PI * radiusX) / sides,
            height * 0.42,
            thickness * 1.15,
            colorHex,
            midA
          );
        }
        continue;
      }

      const x0 = Math.sin(a0) * radiusX;
      const z0 = Math.cos(a0) * radiusZ;
      const x1 = Math.sin(a1) * radiusX;
      const z1 = Math.cos(a1) * radiusZ;
      const segLen = Math.hypot(x1 - x0, z1 - z0) + thickness * 0.35;
      const segAngle = Math.atan2(x1 - x0, z1 - z0) + Math.PI * 0.5;

      this.addBox(bucket, mx, yBottom, mz, segLen, height, thickness, colorHex, segAngle);

      if (opts.cornerTowers && (i % 2 === 0 || shape === 'octagon')) {
        this.addCylinder(bucket, x0, yBottom, z0, towerR, towerR * 0.92, towerH, 6, towerColor, a0);
      }
    }
    return this;
  }

  /**
   * Add a 1400 AD medieval sailing vessel oriented with bow pointing along `+Z` (rotatable via `rotY`).
   * Automatically routes hull -> `masonry`, mast/yards -> `trim`, and distinctive sails -> `roof`.
   */
  addShip(
    x: number,
    yWater: number,
    z: number,
    scale = 0.24,
    rotY = 0,
    hullColor = 0x6b4528,
    sailColor = 0xf4ead2,
    style: ShipStyle = 'junk'
  ): this {
    const c = Math.cos(rotY);
    const s = Math.sin(rotY);
    const tx = (lx: number, lz: number): number => x + lx * c + lz * s;
    const tz = (lx: number, lz: number): number => z - lx * s + lz * c;

    const L = scale * 1.65;
    const W = scale * 0.52;
    const H = scale * 0.30;

    // Hull body + raised stern castle (-Z) + pointed prow (+Z)
    this.addBox('masonry', tx(0, 0), yWater, tz(0, 0), W, H, L * 0.72, hullColor, rotY);
    this.addBox('masonry', tx(0, -L * 0.34), yWater + H * 0.4, tz(0, -L * 0.34), W * 0.94, H * 0.95, L * 0.32, hullColor, rotY);
    this.addGableRoof('masonry', tx(0, L * 0.42), yWater, tz(0, L * 0.42), W * 0.88, H * 0.9, L * 0.28, hullColor, rotY);

    // Main mast
    const mastH = scale * 1.38;
    const mastR = scale * 0.045;
    this.addCylinder('trim', tx(0, L * 0.04), yWater + H * 0.85, tz(0, L * 0.04), mastR, mastR * 0.7, mastH, 5, 0x4b311d, rotY);

    if (style === 'junk') {
      // Ming Baochuan / Chinese Junk: wide ribbed batten main sail + smaller fore-sail!
      this.addBox('roof', tx(0, L * 0.08), yWater + H + mastH * 0.14, tz(0, L * 0.08), W * 1.42, mastH * 0.68, scale * 0.06, sailColor, rotY);
      this.addCylinder('trim', tx(0, L * 0.34), yWater + H * 0.8, tz(0, L * 0.34), mastR * 0.8, mastR * 0.6, mastH * 0.72, 4, 0x4b311d, rotY);
      this.addBox('roof', tx(0, L * 0.36), yWater + H + mastH * 0.14, tz(0, L * 0.36), W * 0.95, mastH * 0.46, scale * 0.05, sailColor, rotY);
    } else if (style === 'dhow' || style === 'galley') {
      // Mediterranean Galley / Arab Dhow: sweeping triangular lateen sail!
      const [sr, sg, sb] = this.unpackColor(sailColor);
      const p0x = tx(0, -L * 0.30), p0y = yWater + H + mastH * 0.22, p0z = tz(0, -L * 0.30);
      const p1x = tx(0, L * 0.42), p1y = yWater + H + mastH * 0.26, p1z = tz(0, L * 0.42);
      const p2x = tx(W * 0.22, -L * 0.05), p2y = yWater + H + mastH * 0.96, p2z = tz(W * 0.22, -L * 0.05);
      // Double-sided crisp lateen sail
      this.pushTri('roof', p0x, p0y, p0z, p1x, p1y, p1z, p2x, p2y, p2z, sr, sg, sb);
      this.pushTri('roof', p1x, p1y, p1z, p0x, p0y, p0z, p2x, p2y, p2z, sr, sg, sb);
    } else {
      // Northern European Hanseatic Cog: proud square billowing sail + crow's nest!
      this.addBox('roof', tx(0, L * 0.09), yWater + H + mastH * 0.20, tz(0, L * 0.09), W * 1.55, mastH * 0.60, scale * 0.08, sailColor, rotY);
      this.addCylinder('trim', tx(0, L * 0.04), yWater + H + mastH * 0.82, tz(0, L * 0.04), scale * 0.14, scale * 0.17, scale * 0.12, 6, 0x5c3e26, rotY);
    }
    return this;
  }

  /**
   * Build the final 4-bucket GPU-ready CityModelKit.
   */
  build(): CityModelKit {
    return {
      masonry: finalizeBucket(this.buckets.masonry),
      roof: finalizeBucket(this.buckets.roof),
      trim: finalizeBucket(this.buckets.trim),
      glow: finalizeBucket(this.buckets.glow),
    };
  }
}
