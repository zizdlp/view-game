import type { CityType, CultureStyle } from '../types/city';
import { CityKitBuilder, type CityModelKit, type KitBucket } from './cityGeoUtils';

/**
 * Palette constants for 1400 AD Western/Central European (Gothic stone, slate & Hanseatic brick)
 * and Mediterranean/Italian/Byzantine (travertine, Carrara marble & warm terracotta) cities.
 */
const WEST_PALETTE = {
  plinth: 0x67635c,
  plinthDark: 0x5c5750,
  quay: 0x868076,
  stoneBright: 0xcbc4b6,
  stoneMid: 0xb6afa1,
  stoneDark: 0x9c9588,
  plasterCream: 0xe3d6be,
  plasterOchre: 0xd9be8a,
  brickRed: 0xa84c38,
  brickDark: 0x8f4232,
  slateDeep: 0x293645,
  slateNavy: 0x344456,
  slateMid: 0x455566,
  roofCrimson: 0xa23d31,
  roofRust: 0xb85e38,
  roofOchre: 0xc67f3d,
  gold: 0xf4cc58,
  crimsonBanner: 0xc92b2b,
  timber: 0x5d4028,
  sailCream: 0xf5ecd6,
  windowWarm: 0xffcf6a,
  windowAmber: 0xffad3b,
  fireGlow: 0xff6b1c,
  emberGlow: 0xffa62e,
  beaconGlow: 0xffe872,
  lighthouseWhite: 0xede7da,
  lighthouseStripe: 0xb8372c,
} as const;

const MED_PALETTE = {
  plinth: 0x8f8574,
  plinthDark: 0x7c7365,
  travertineBright: 0xe7dac2,
  travertineMid: 0xd8c8ac,
  travertineDark: 0xc2b193,
  marbleWhite: 0xf4eee2,
  marbleGreen: 0x536b5c,
  brickWarm: 0xc46d4c,
  brickDeep: 0xb55939,
  terracotta: 0xc95c36,
  terracottaBright: 0xd97343,
  terracottaDeep: 0xb44b2d,
  venetianPink: 0xecd9c5,
  gold: 0xf5cb56,
  crimsonBanner: 0xc92d29,
  timber: 0x5e4028,
  aqueductWater: 0x4c8ca8,
  sailWarm: 0xf7eed8,
  sailOchre: 0xf2e1be,
  windowWarm: 0xffd270,
  torchGlow: 0xff7f24,
  forgeGlow: 0xff6518,
  emberGlow: 0xffab32,
  beaconGlow: 0xffe975,
} as const;

/**
 * Connect two XZ points with a crisp wall/mole segment oriented seamlessly along the segment vector.
 * Uses local Z along (dx, dz) so `thickness` is perpendicular width and `len` is exact span.
 */
function addWallSegment(
  b: CityKitBuilder,
  bucket: KitBucket,
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  yBottom: number,
  height: number,
  thickness: number,
  colorHex: number
): void {
  const dx = x1 - x0;
  const dz = z1 - z0;
  const len = Math.hypot(dx, dz);
  if (len < 1e-4) return;
  const rotY = Math.atan2(dx, dz);
  b.addBox(
    bucket,
    (x0 + x1) * 0.5,
    yBottom,
    (z0 + z1) * 0.5,
    thickness,
    height,
    len + thickness * 0.42,
    colorHex,
    rotY
  );
}

/**
 * Add a pitched-roof medieval/Renaissance house with crisp eave overhang.
 */
function addHouse(
  b: CityKitBuilder,
  x: number,
  yBottom: number,
  z: number,
  w: number,
  h: number,
  d: number,
  roofH: number,
  wallColor: number,
  roofColor: number,
  rotY = 0
): void {
  b.addBox('masonry', x, yBottom, z, w, h, d, wallColor, rotY);
  b.addGableRoof('roof', x, yBottom + h, z, w * 1.12, roofH, d * 1.08, roofColor, rotY);
}

/**
 * Add a compact gilded Gothic/Byzantine cross finial atop a spire or lantern.
 */
function addGoldCross(
  b: CityKitBuilder,
  x: number,
  yBottom: number,
  z: number,
  height: number,
  colorHex: number
): void {
  const stem = Math.max(0.014, height * 0.16);
  b.addBox('trim', x, yBottom, z, stem, height, stem, colorHex);
  b.addBox('trim', x, yBottom + height * 0.54, z, height * 0.66, stem * 1.05, stem, colorHex);
}

/**
 * Add a vertical flagpole with a bold streaming heraldic pennant.
 */
function addBanner(
  b: CityKitBuilder,
  x: number,
  yBottom: number,
  z: number,
  poleH: number,
  flagColor: number,
  poleColor: number = WEST_PALETTE.timber,
  rotY = 0
): void {
  const c = Math.cos(rotY);
  const s = Math.sin(rotY);
  const flagLen = poleH * 0.58;
  const flagH = poleH * 0.28;
  b.addBox('trim', x, yBottom, z, 0.018, poleH, 0.018, poleColor, rotY);
  b.addBox(
    'trim',
    x + (flagLen * 0.5) * c,
    yBottom + poleH - flagH * 1.08,
    z - (flagLen * 0.5) * s,
    flagLen,
    flagH,
    0.016,
    flagColor,
    rotY
  );
}

/**
 * Build a regular N-sided curtain wall centered at (0,0) with a flat face centered dead-on `+Z`.
 * Returns the vertex positions `(x, z)` so corner/drum towers can be placed with exact alignment.
 */
function addPolygonalCurtainWall(
  b: CityKitBuilder,
  sides: number,
  radius: number,
  yBottom: number,
  height: number,
  thickness: number,
  wallColor: number,
  gateFrontZ: boolean
): Array<[number, number]> {
  const step = (Math.PI * 2) / sides;
  const verts: Array<[number, number]> = [];
  for (let i = 0; i < sides; i++) {
    const a = (i + 0.5) * step;
    verts.push([Math.sin(a) * radius, Math.cos(a) * radius]);
  }

  for (let i = 0; i < sides; i++) {
    const [x0, z0] = verts[(i + sides - 1) % sides];
    const [x1, z1] = verts[i];
    // Segment i === 0 spans from -step/2 to +step/2, centered dead-on +Z!
    if (i === 0 && gateFrontZ) {
      // Leave gateway arch opening with elevated lintel bridge
      const len = Math.hypot(x1 - x0, z1 - z0);
      b.addBox(
        'masonry',
        0,
        yBottom + height * 0.58,
        (z0 + z1) * 0.5,
        len + thickness * 0.25,
        height * 0.42,
        thickness * 1.18,
        wallColor
      );
      continue;
    }
    addWallSegment(b, 'masonry', x0, z0, x1, z1, yBottom, height, thickness, wallColor);
  }
  return verts;
}

// ============================================================================
// 1. WESTERN & CENTRAL EUROPEAN (`european_west`) — 5 DISTINCT ARCHITECTURAL KITS
// ============================================================================

/**
 * 1) european_west:capital (Paris / London / Prague / Vienna / Krakow)
 * Octagonal stone curtain wall with conical-roofed round towers, soaring twin-spire
 * Gothic Cathedral (steep slate navy nave + gleaming gold crosses + stained-glass glow),
 * royal palace hall & dense steep-roofed townhouses.
 */
function buildWestCapital(): CityModelKit {
  const b = new CityKitBuilder();
  const P = WEST_PALETTE;

  // Grounded granite foundation plinth down to Y = -0.35
  b.addPlinth('masonry', 0.98, 0.04, -0.35, P.plinth, 8, Math.PI / 8);

  // Octagonal stone city curtain wall with front (+Z) royal gateway
  const verts = addPolygonalCurtainWall(b, 8, 0.89, 0.02, 0.19, 0.072, P.stoneMid, true);

  // 6 conical-roofed round wall towers: twin front gate towers + 4 perimeter flank/rear towers
  const towerIndices = [0, 7, 1, 3, 4, 6];
  for (const idx of towerIndices) {
    const [tx, tz] = verts[idx];
    const isGate = idx === 0 || idx === 7;
    const tr = isGate ? 0.095 : 0.082;
    const th = isGate ? 0.30 : 0.25;
    b.addCylinder('masonry', tx, 0.02, tz, tr, tr * 0.94, th, 6, P.stoneDark);
    b.addCone('roof', tx, 0.02 + th, tz, tr * 1.24, isGate ? 0.19 : 0.16, 6, P.slateNavy);
  }

  // HERO LANDMARK: Twin-Spire Gothic Cathedral (slightly north of center, facing +Z)
  const cx = 0;
  const cz = -0.05;
  // Main stone nave & apse
  b.addBox('masonry', cx, 0.04, cz, 0.28, 0.34, 0.58, P.stoneBright);
  // Cruciform transept wings
  b.addBox('masonry', cx, 0.04, cz - 0.04, 0.50, 0.30, 0.17, P.stoneBright);
  // Steep navy-charcoal slate nave & transept roofs
  b.addGableRoof('roof', cx, 0.38, cz, 0.31, 0.24, 0.60, P.slateNavy, 0);
  b.addGableRoof('roof', cx, 0.34, cz - 0.04, 0.19, 0.20, 0.52, P.slateNavy, Math.PI * 0.5);
  // Slender Gothic crossing fleche spire
  b.addCone('roof', cx, 0.56, cz - 0.04, 0.045, 0.30, 4, P.slateDeep, Math.PI * 0.25);

  // Twin Westwork Gothic Bell Towers flanking +Z cathedral facade
  for (const side of [-1, 1]) {
    const tx = cx + side * 0.135;
    const tz = cz + 0.24;
    b.addBox('masonry', tx, 0.04, tz, 0.145, 0.56, 0.145, P.stoneBright);
    b.addCone('roof', tx, 0.60, tz, 0.108, 0.50, 4, P.slateDeep, Math.PI * 0.25);
    addGoldCross(b, tx, 1.09, tz, 0.11, P.gold);
  }

  // Warm stained-glass rose window (+Z facade) & nave lancet glow
  b.addBox('glow', cx, 0.26, cz + 0.295, 0.11, 0.11, 0.025, P.windowWarm);
  b.addBox('glow', cx + 0.145, 0.16, cz - 0.05, 0.02, 0.14, 0.34, P.windowAmber);
  b.addBox('glow', cx - 0.145, 0.16, cz - 0.05, 0.02, 0.14, 0.34, P.windowAmber);

  // Royal Palace Hall (west-north inner bailey) + royal banner
  addHouse(b, -0.44, 0.04, -0.26, 0.28, 0.21, 0.22, 0.15, P.plasterCream, P.slateMid, 0.22);
  addBanner(b, -0.44, 0.39, -0.26, 0.18, P.crimsonBanner);

  // Dense steep-roofed medieval townhouses clustered around cathedral
  addHouse(b, 0.44, 0.04, -0.26, 0.22, 0.17, 0.20, 0.15, P.plasterOchre, P.roofCrimson, -0.25);
  addHouse(b, 0.48, 0.04, 0.18, 0.20, 0.16, 0.22, 0.14, P.plasterCream, P.roofRust, 0.15);
  addHouse(b, -0.47, 0.04, 0.20, 0.21, 0.16, 0.20, 0.14, P.plasterOchre, P.roofCrimson, -0.18);
  addHouse(b, 0.28, 0.04, -0.53, 0.20, 0.15, 0.18, 0.13, P.brickRed, P.roofOchre, 0.1);
  addHouse(b, -0.26, 0.04, -0.53, 0.20, 0.15, 0.18, 0.13, P.plasterCream, P.roofRust, -0.12);

  return b.build();
}

/**
 * 2) european_west:military (Malbork / Carcassonne / Calais / York)
 * Concentric medieval stone castle: thick hexagonal outer curtain wall with 6 cylindrical
 * drum towers, fortified barbican gatehouse (+Z), inner bailey wall, towering central
 * square Norman stone Keep with battlement crown, heraldic crimson banners & watchfire braziers!
 */
function buildWestMilitary(): CityModelKit {
  const b = new CityKitBuilder();
  const P = WEST_PALETTE;

  // Rugged raised fortress bedrock plinth down to Y = -0.35
  b.addPlinth('masonry', 0.98, 0.06, -0.35, P.plinthDark, 8, Math.PI / 8);

  // Thick outer concentric curtain wall (6 sides, flat front +Z face)
  const verts = addPolygonalCurtainWall(b, 6, 0.87, 0.03, 0.24, 0.088, P.stoneMid, true);

  // 6 heavy cylindrical drum towers around the outer curtain wall
  for (let i = 0; i < 6; i++) {
    const [tx, tz] = verts[i];
    const isFront = i === 0 || i === 5;
    const th = isFront ? 0.36 : 0.32;
    b.addCylinder('masonry', tx, 0.03, tz, 0.125, 0.118, th, 6, P.stoneDark);
    if (!isFront) {
      // Steep slate conical roofs on flank & rear drum towers (Carcassonne / Malbork style)
      b.addCone('roof', tx, 0.03 + th, tz, 0.145, 0.18, 6, P.slateDeep);
    } else {
      // Front drum towers crowned with blazing watchfire braziers
      b.addBox('glow', tx, 0.03 + th, tz, 0.075, 0.065, 0.075, P.fireGlow);
    }
  }

  // Fortified Barbican Gatehouse protruding forward at +Z
  b.addBox('masonry', -0.14, 0.03, 0.88, 0.13, 0.34, 0.22, P.stoneBright);
  b.addBox('masonry', 0.14, 0.03, 0.88, 0.13, 0.34, 0.22, P.stoneBright);
  b.addBox('masonry', 0, 0.21, 0.88, 0.38, 0.15, 0.18, P.stoneMid);
  // Barbican crimson banner & glowing gatehouse brazier
  addBanner(b, -0.14, 0.37, 0.90, 0.20, P.crimsonBanner);
  b.addBox('glow', 0.14, 0.37, 0.90, 0.06, 0.055, 0.06, P.fireGlow);

  // Inner concentric bailey curtain wall surrounding the keep
  b.addWallRing('masonry', 0.45, 0.43, 0.26, 0.065, 0.05, P.stoneMid, {
    shape: 'square',
    gateFrontZ: true,
  });

  // HERO LANDMARK: Towering Central Square Norman Stone Keep (Donjon)
  const kx = 0;
  const kz = -0.05;
  b.addBox('masonry', kx, 0.05, kz, 0.38, 0.68, 0.38, P.stoneBright);
  // 4 corner turret buttresses rising into the battlement crown
  const cOff = 0.175;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      b.addBox('masonry', kx + sx * cOff, 0.05, kz + sz * cOff, 0.11, 0.79, 0.11, P.stoneMid);
    }
  }
  // Battlement crown parapet merlons & recessed slate keep roof
  b.addBox('masonry', kx, 0.73, kz + 0.17, 0.24, 0.065, 0.05, P.stoneBright);
  b.addBox('masonry', kx, 0.73, kz - 0.17, 0.24, 0.065, 0.05, P.stoneBright);
  b.addGableRoof('roof', kx, 0.71, kz, 0.28, 0.13, 0.28, P.slateNavy);

  // Grand heraldic crimson keep banner & glowing guardroom slits
  addBanner(b, kx + 0.175, 0.84, kz + 0.175, 0.27, P.crimsonBanner);
  addBanner(b, kx - 0.175, 0.84, kz - 0.175, 0.22, P.crimsonBanner, P.timber, Math.PI * 0.2);
  b.addBox('glow', kx, 0.46, kz + 0.195, 0.08, 0.10, 0.02, P.windowAmber);

  return b.build();
}

/**
 * 3) european_west:commercial (Bruges / Augsburg / Cologne / Frankfurt)
 * Tall stepped-gable Flemish/Hanseatic Cloth Hall (Guildhall) & soaring Belfry clocktower
 * with gilded spire, ringed by warm crimson/ochre pitched-roof merchant houses around
 * an open bustling market square!
 */
function buildWestCommercial(): CityModelKit {
  const b = new CityKitBuilder();
  const P = WEST_PALETTE;

  // Grounded town cobble plinth & open central market plaza slab
  b.addPlinth('masonry', 0.97, 0.04, -0.35, P.plinth, 8, Math.PI / 8);
  b.addBox('masonry', 0, 0.04, 0.16, 0.86, 0.025, 0.76, P.stoneBright);

  // HERO LANDMARK: Flemish/Hanseatic Stepped-Gable Guildhall & Towering Belfry Clocktower
  const gx = 0;
  const gz = -0.32;
  // Wide Cloth Hall (stone arcade base + brick upper story)
  b.addBox('masonry', gx, 0.04, gz, 0.72, 0.12, 0.28, P.stoneBright);
  b.addBox('masonry', gx, 0.16, gz, 0.70, 0.17, 0.26, P.brickRed);
  b.addGableRoof('roof', gx, 0.33, gz, 0.29, 0.18, 0.72, P.slateNavy, Math.PI * 0.5);
  // Iconic Flemish stepped-gable silhouettes framing both ends of the Guildhall
  for (const side of [-1, 1]) {
    b.addBox('masonry', gx + side * 0.355, 0.33, gz, 0.04, 0.13, 0.18, P.brickRed);
    b.addBox('masonry', gx + side * 0.355, 0.46, gz, 0.04, 0.08, 0.09, P.stoneBright);
  }

  // Soaring central Belfry Clocktower rising from the Cloth Hall
  b.addBox('masonry', gx, 0.04, gz + 0.03, 0.22, 0.60, 0.22, P.stoneBright);
  // Octagonal belfry lantern stage
  b.addCylinder('masonry', gx, 0.64, gz + 0.03, 0.13, 0.12, 0.20, 8, P.plasterCream);
  // Steep slate belfry spire crowned with gleaming gilded spire finial
  b.addCone('roof', gx, 0.84, gz + 0.03, 0.125, 0.28, 8, P.slateDeep);
  b.addCone('trim', gx, 1.07, gz + 0.03, 0.045, 0.19, 6, P.gold);
  // Gilded clock dial facing the market square (+Z) & glowing 4-sided belfry chamber windows
  b.addBox('trim', gx, 0.47, gz + 0.148, 0.11, 0.11, 0.02, P.gold);
  b.addBox('glow', gx, 0.69, gz + 0.03, 0.265, 0.095, 0.075, P.windowWarm);
  b.addBox('glow', gx, 0.69, gz + 0.03, 0.075, 0.095, 0.265, P.windowWarm);

  // Market Square centerpiece (market cross/fountain) + 3 colorful awning merchant stalls
  b.addCylinder('masonry', 0, 0.06, 0.20, 0.08, 0.055, 0.12, 6, P.stoneMid);
  addGoldCross(b, 0, 0.18, 0.20, 0.11, P.gold);
  const stalls: Array<[number, number, number, number]> = [
    [-0.22, 0.16, P.roofCrimson, 0.12],
    [0.22, 0.18, P.roofOchre, -0.14],
    [0.02, 0.46, P.slateMid, Math.PI * 0.5],
  ];
  for (const [sx, sz, col, rot] of stalls) {
    b.addBox('trim', sx, 0.06, sz, 0.14, 0.06, 0.10, P.timber, rot);
    b.addGableRoof('roof', sx, 0.12, sz, 0.18, 0.065, 0.14, col, rot);
  }

  // Ring of 8 warm crimson/ochre pitched-roof merchant houses framing the open square
  const houses: Array<[number, number, number, number, number, number, number, number, number]> = [
    [-0.58, -0.12, 0.22, 0.22, 0.24, 0.16, P.plasterCream, P.roofCrimson, Math.PI * 0.5],
    [-0.60, 0.20, 0.22, 0.20, 0.22, 0.15, P.plasterOchre, P.roofOchre, Math.PI * 0.45],
    [-0.44, 0.54, 0.24, 0.18, 0.20, 0.14, P.brickRed, P.roofRust, 0.25],
    [0.58, -0.12, 0.22, 0.23, 0.24, 0.16, P.plasterOchre, P.roofRust, -Math.PI * 0.5],
    [0.60, 0.20, 0.22, 0.19, 0.22, 0.15, P.plasterCream, P.roofCrimson, -Math.PI * 0.45],
    [0.44, 0.54, 0.24, 0.18, 0.20, 0.14, P.plasterOchre, P.roofOchre, -0.25],
    [-0.52, -0.46, 0.22, 0.19, 0.20, 0.14, P.plasterCream, P.roofCrimson, 0.2],
    [0.52, -0.46, 0.22, 0.19, 0.20, 0.14, P.brickRed, P.roofOchre, -0.2],
  ];
  for (const [hx, hz, w, h, d, rh, wc, rc, rot] of houses) {
    addHouse(b, hx, 0.04, hz, w, h, d, rh, wc, rc, rot);
  }

  // Warm merchant tavern & guildhall shopfront windows facing the square
  b.addBox('glow', -0.22, 0.08, gz + 0.145, 0.12, 0.065, 0.02, P.windowWarm);
  b.addBox('glow', 0.22, 0.08, gz + 0.145, 0.12, 0.065, 0.02, P.windowWarm);
  b.addBox('glow', -0.485, 0.10, 0.18, 0.02, 0.07, 0.14, P.windowAmber);
  b.addBox('glow', 0.485, 0.10, 0.18, 0.02, 0.07, 0.14, P.windowAmber);

  return b.build();
}

/**
 * 4) european_west:industrial (Nuremberg / Liege / Ghent / Solingen / Kutna Hora / Falun)
 * Authentic 1400 AD European foundry/mining/textile hub: 3 tall tapered stone blast-furnace
 * & foundry chimneys, glowing fiery orange forge windows & slag-hearth glow, long steep-roofed
 * timber-and-brick workshop halls, and a classic stone windmill tower with canvas sails!
 */
function buildWestIndustrial(): CityModelKit {
  const b = new CityKitBuilder();
  const P = WEST_PALETTE;

  // Grounded slag-and-cobble foundry plinth down to Y = -0.35
  b.addPlinth('masonry', 0.98, 0.04, -0.35, P.plinthDark, 8, Math.PI / 8);

  // HERO FEATURE 1: 3 Tall Tapered Stone Blast-Furnace / Foundry Chimneys
  const chimneys: Array<[number, number, number, number, number, number]> = [
    [-0.18, -0.22, 0.24, 0.105, 0.74, P.stoneDark],  // Tall hero blast furnace
    [0.16, -0.38, 0.20, 0.09, 0.64, P.brickDark],    // Brick foundry chimney
    [-0.46, 0.04, 0.18, 0.08, 0.54, P.stoneMid],     // West smithy stack
  ];
  for (const [fx, fz, baseW, rBot, stackH, stackCol] of chimneys) {
    // Heavy stone kiln/furnace hearth base
    b.addBox('masonry', fx, 0.04, fz, baseW, 0.24, baseW, P.stoneDark);
    // Tapered cylindrical chimney stack
    b.addCylinder('masonry', fx, 0.28, fz, rBot, rBot * 0.52, stackH, 6, stackCol);
    // Fiery molten hearth opening (+Z face) & glowing chimney crown embers
    b.addBox('glow', fx, 0.06, fz + baseW * 0.505, baseW * 0.46, 0.11, 0.025, P.fireGlow);
    b.addBox('glow', fx, 0.28 + stackH - 0.01, fz, rBot * 0.72, 0.035, rBot * 0.72, P.emberGlow);
  }

  // HERO FEATURE 2: Classic European Stone Windmill Tower with 4 Crossed Canvas Sails (East flank)
  const wx = 0.52;
  const wz = 0.18;
  b.addCylinder('masonry', wx, 0.04, wz, 0.18, 0.125, 0.44, 8, P.stoneBright);
  b.addCone('roof', wx, 0.48, wz, 0.148, 0.17, 8, P.slateDeep);
  // Forward sail hub (+Z side of cap) + crisp vertical & horizontal timber spars + cream canvas blades
  const hubZ = wz + 0.155;
  const hubY = 0.45;
  b.addBox('trim', wx, hubY - 0.03, hubZ - 0.015, 0.06, 0.06, 0.06, P.timber);
  // Vertical & horizontal crossing oak spars
  b.addBox('trim', wx, hubY - 0.25, hubZ + 0.01, 0.025, 0.50, 0.022, P.timber);
  b.addBox('trim', wx, hubY - 0.012, hubZ + 0.01, 0.50, 0.025, 0.022, P.timber);
  // 4 cream sailcloth lattice paddles offset beside each spar
  b.addBox('roof', wx + 0.038, hubY + 0.04, hubZ + 0.015, 0.065, 0.20, 0.014, P.sailCream);
  b.addBox('roof', wx - 0.038, hubY - 0.24, hubZ + 0.015, 0.065, 0.20, 0.014, P.sailCream);
  b.addBox('roof', wx + 0.14, hubY - 0.065, hubZ + 0.015, 0.20, 0.065, 0.014, P.sailCream);
  b.addBox('roof', wx - 0.14, hubY + 0.005, hubZ + 0.015, 0.20, 0.065, 0.014, P.sailCream);

  // HERO FEATURE 3: Long Steep-Roofed Timber-and-Brick Workshop & Foundry Halls
  // Main central-front forge hall (ridge running along X)
  addHouse(b, -0.06, 0.04, 0.28, 0.26, 0.21, 0.62, 0.17, P.brickRed, P.slateNavy, Math.PI * 0.5);
  // Timber beam fascia strip & 3 glowing fiery forge windows along +Z facade
  b.addBox('trim', -0.06, 0.19, 0.415, 0.62, 0.028, 0.022, P.timber);
  for (const gx of [-0.24, -0.06, 0.12]) {
    b.addBox('glow', gx, 0.07, 0.418, 0.095, 0.09, 0.022, P.fireGlow);
  }

  // Secondary guild craft / textile workshop hall (north-east)
  addHouse(b, 0.44, 0.04, -0.26, 0.30, 0.19, 0.24, 0.15, P.plasterCream, P.roofRust, -0.18);
  b.addBox('glow', 0.42, 0.08, -0.13, 0.10, 0.07, 0.02, P.emberGlow, -0.18);

  // Open glowing slag-hearth pit & timber ore shed (south-west yard)
  addHouse(b, -0.54, 0.04, 0.40, 0.22, 0.14, 0.20, 0.12, P.plasterOchre, P.slateMid, 0.32);
  b.addBox('glow', -0.32, 0.04, 0.58, 0.18, 0.045, 0.14, P.fireGlow);
  b.addCone('masonry', -0.56, 0.04, -0.34, 0.14, 0.14, 6, P.plinthDark);

  return b.build();
}

/**
 * 5) european_west:port (Lubeck / Hamburg / Danzig / Antwerp / Lisbon)
 * Fortified Hanseatic brick-gabled waterfront warehouses (-Z), heavy stone harbor quay
 * & curved stone breakwater mole extending +Z seaward, tall round white-stone coastal
 * Lighthouse with bright golden lantern, and 2 square-rigged Hanseatic Cog ships moored along +Z!
 */
function buildWestPort(): CityModelKit {
  const b = new CityKitBuilder();
  const P = WEST_PALETTE;

  // Grounded landward stone foundation (-Z) + heavy stone harbor quay apron (down to Y = -0.35)
  b.addCylinder('masonry', 0, -0.35, -0.28, 0.90, 0.82, 0.39, 8, P.plinth, Math.PI / 8);
  b.addBox('masonry', 0, -0.35, 0.02, 1.38, 0.39, 0.36, P.quay);

  // Curved stone breakwater mole extending boldly +Z seaward from west quay (rooted to Y = -0.35)
  addWallSegment(b, 'masonry', -0.62, 0.14, -0.66, 0.62, -0.35, 0.44, 0.14, P.quay);
  addWallSegment(b, 'masonry', -0.66, 0.62, -0.24, 0.94, -0.35, 0.44, 0.14, P.quay);
  // Seaward breakwater parapet wall along outer edge
  addWallSegment(b, 'masonry', -0.67, 0.18, -0.70, 0.62, 0.09, 0.08, 0.05, P.stoneMid);

  // HERO LANDMARK: Tall Round White-Stone Coastal Lighthouse on seaward breakwater head
  const lx = -0.22;
  const lz = 0.94;
  b.addCylinder('masonry', lx, -0.35, lz, 0.18, 0.15, 0.44, 8, P.stoneDark);
  b.addCylinder('masonry', lx, 0.09, lz, 0.135, 0.09, 0.64, 8, P.lighthouseWhite);
  b.addCylinder('masonry', lx, 0.37, lz, 0.118, 0.11, 0.11, 8, P.lighthouseStripe);
  // Bright golden lighthouse lantern room & steep slate cap
  b.addCylinder('glow', lx, 0.73, lz, 0.082, 0.082, 0.13, 6, P.beaconGlow);
  b.addCone('roof', lx, 0.86, lz, 0.105, 0.15, 8, P.slateDeep);

  // Fortified Hanseatic brick-gabled Kontor waterfront warehouses lining the quay (-Z)
  addHouse(b, -0.50, 0.04, -0.22, 0.21, 0.22, 0.28, 0.17, P.brickRed, P.slateNavy, 0);
  addHouse(b, -0.22, 0.04, -0.22, 0.22, 0.25, 0.30, 0.19, P.plasterOchre, P.roofCrimson, 0);
  addHouse(b, 0.22, 0.04, -0.22, 0.22, 0.24, 0.28, 0.18, P.brickRed, P.slateMid, 0);
  addHouse(b, 0.50, 0.04, -0.22, 0.21, 0.20, 0.26, 0.16, P.plasterCream, P.roofRust, 0);

  // Iconic Lubeck Holstentor-style Twin-Tower Hanseatic Brick Sea Gate (center-rear)
  b.addBox('masonry', 0, 0.04, -0.58, 0.24, 0.25, 0.20, P.brickRed);
  for (const side of [-1, 1]) {
    b.addCylinder('masonry', side * 0.15, 0.04, -0.56, 0.105, 0.10, 0.36, 6, P.brickRed);
    b.addCone('roof', side * 0.15, 0.40, -0.56, 0.125, 0.26, 6, P.slateDeep);
  }
  // Flanking rear merchant houses & warm harbor warehouse window glow
  addHouse(b, -0.44, 0.04, -0.56, 0.22, 0.17, 0.20, 0.14, P.plasterCream, P.roofCrimson, 0.2);
  addHouse(b, 0.44, 0.04, -0.56, 0.22, 0.17, 0.20, 0.14, P.brickDark, P.roofOchre, -0.2);
  b.addBox('glow', -0.22, 0.09, -0.065, 0.10, 0.07, 0.02, P.windowWarm);
  b.addBox('glow', 0.22, 0.09, -0.075, 0.10, 0.07, 0.02, P.windowWarm);

  // Heavy wooden harbor piers projecting +Z into the basin
  b.addBox('trim', 0.14, -0.10, 0.42, 0.10, 0.14, 0.48, P.timber);
  b.addBox('trim', 0.58, -0.10, 0.36, 0.10, 0.14, 0.38, P.timber);

  // 2 Square-Rigged Hanseatic Cog Ships moored along +Z
  b.addShip(0.36, -0.02, 0.56, 0.27, 0.22, 0x6b4528, P.sailCream, 'cog');
  b.addShip(0.56, -0.02, 0.96, 0.24, -0.35, 0x764d2d, P.sailCream, 'cog');

  return b.build();
}

// ============================================================================
// 2. MEDITERRANEAN / ITALIAN / BYZANTINE (`european_med`) — 5 ARCHITECTURAL KITS
// ============================================================================

/**
 * 6) european_med:capital (Rome / Constantinople)
 * Warm cream-travertine stone walls, monumental terracotta/gold ribbed Renaissance or
 * Byzantine Dome with lantern cupola + tall slender square Campanile bell tower,
 * marble basilica hall & warm terracotta-roofed villas!
 */
function buildMedCapital(): CityModelKit {
  const b = new CityKitBuilder();
  const P = MED_PALETTE;

  // Warm Mediterranean limestone acropolis plinth down to Y = -0.35
  b.addPlinth('masonry', 0.98, 0.05, -0.35, P.plinth, 8, Math.PI / 8);

  // Warm cream-travertine octagonal city walls with front triumphal gate
  const verts = addPolygonalCurtainWall(b, 8, 0.89, 0.02, 0.17, 0.072, P.travertineMid, true);
  // 4 square travertine corner towers with shallow terracotta pyramidal roofs
  for (const idx of [0, 7, 3, 4]) {
    const [tx, tz] = verts[idx];
    b.addBox('masonry', tx, 0.02, tz, 0.16, 0.26, 0.16, P.travertineBright);
    b.addCone('roof', tx, 0.28, tz, 0.13, 0.10, 4, P.terracotta, Math.PI * 0.25);
  }

  // HERO LANDMARK 1: Monumental Terracotta & Gold Dome over Marble Basilica
  const dx = -0.08;
  const dz = -0.08;
  // Sunlit marble basilica hall + Byzantine cross-wings
  b.addBox('masonry', dx, 0.05, dz, 0.44, 0.25, 0.56, P.marbleWhite);
  b.addBox('masonry', dx, 0.05, dz - 0.04, 0.62, 0.22, 0.26, P.travertineBright);
  b.addGableRoof('roof', dx, 0.30, dz + 0.14, 0.46, 0.11, 0.28, P.terracotta);
  // Tall octagonal marble drum beneath the dome
  b.addCylinder('masonry', dx, 0.28, dz - 0.05, 0.255, 0.245, 0.18, 10, P.marbleWhite);
  // Colossal terracotta Renaissance/Byzantine dome
  b.addDome('roof', dx, 0.45, dz - 0.05, 0.27, 0.35, 10, P.terracotta, 0);
  // Marble cupola lantern + gleaming golden dome cap & cross
  b.addCylinder('masonry', dx, 0.78, dz - 0.05, 0.08, 0.075, 0.13, 6, P.marbleWhite);
  b.addCone('trim', dx, 0.91, dz - 0.05, 0.09, 0.13, 6, P.gold);
  addGoldCross(b, dx, 1.03, dz - 0.05, 0.11, P.gold);
  // Warm golden clerestory lantern ring & basilica portal glow
  b.addBox('glow', dx, 0.11, dz + 0.285, 0.14, 0.12, 0.025, P.windowWarm);
  b.addCylinder('glow', dx, 0.80, dz - 0.05, 0.085, 0.082, 0.085, 6, P.windowWarm);

  // HERO LANDMARK 2: Tall Slender Square Campanile Bell Tower (framing the dome!)
  const cx = 0.36;
  const cz = 0.18;
  b.addBox('masonry', cx, 0.05, cz, 0.15, 0.82, 0.15, P.travertineBright);
  // Glowing arched belfry openings visible on all 4 facades of the Campanile
  b.addBox('glow', cx, 0.74, cz, 0.162, 0.095, 0.072, P.windowWarm);
  b.addBox('glow', cx, 0.74, cz, 0.072, 0.095, 0.162, P.windowWarm);
  b.addCone('roof', cx, 0.87, cz, 0.122, 0.21, 4, P.terracottaBright, Math.PI * 0.25);
  b.addCone('trim', cx, 1.07, cz, 0.032, 0.09, 4, P.gold, Math.PI * 0.25);

  // Warm terracotta-roofed Mediterranean villas clustered inside the walls
  addHouse(b, -0.49, 0.05, 0.22, 0.24, 0.15, 0.22, 0.09, P.travertineBright, P.terracottaBright, 0.2);
  addHouse(b, -0.48, 0.05, -0.34, 0.24, 0.16, 0.20, 0.09, P.venetianPink, P.terracotta, -0.15);
  addHouse(b, 0.42, 0.05, -0.34, 0.26, 0.16, 0.22, 0.09, P.travertineBright, P.terracottaDeep, 0.18);
  addHouse(b, 0.12, 0.05, -0.56, 0.26, 0.15, 0.18, 0.09, P.travertineMid, P.terracottaBright, 0.05);

  return b.build();
}

/**
 * 7) european_med:military (Rhodes / Belgrade / Verona)
 * Heavy angled Mediterranean stone bastion citadel: thick sun-bleached limestone walls,
 * 4 angled corner bastions, protruding triangular outer ravelin (+Z), squat fortress keep,
 * crimson pennants & glowing rampart torches!
 */
function buildMedMilitary(): CityModelKit {
  const b = new CityKitBuilder();
  const P = MED_PALETTE;

  // Massive sun-bleached rocky limestone citadel plinth down to Y = -0.35
  b.addPlinth('masonry', 1.0, 0.06, -0.35, P.plinth, 8, Math.PI / 8);

  // Thick polygonal sun-bleached limestone curtain wall (6 sides)
  const verts = addPolygonalCurtainWall(b, 6, 0.78, 0.03, 0.25, 0.115, P.travertineMid, true);

  // 4 Heavy Angled Corner Bastions jutting outward at the flanks & rear
  for (const idx of [0, 1, 2, 3, 4, 5]) {
    const [vx, vz] = verts[idx];
    const isFlank = idx === 1 || idx === 4;
    // Outward-pointing polygonal bastion earworks
    const rot = Math.atan2(vx, vz);
    const bSize = isFlank ? 0.24 : 0.20;
    b.addBox('masonry', vx * 1.06, 0.03, vz * 1.06, bSize, 0.28, bSize, P.travertineBright, rot + Math.PI * 0.25);
  }

  // HERO FEATURE 1: Protruding Triangular Arrowhead Outer Ravelin guarding the +Z gate!
  // 3-sided tapered limestone prism with rotY = Math.PI/2 points its prow dead-straight +Z!
  b.addCylinder('masonry', 0, -0.35, 0.86, 0.30, 0.26, 0.58, 3, P.travertineBright, Math.PI * 0.5);
  // Stone causeway bridge connecting ravelin to main citadel gate
  b.addBox('masonry', 0, 0.03, 0.68, 0.16, 0.16, 0.24, P.travertineDark);

  // HERO FEATURE 2: Squat Massive Mediterranean Fortress Keep (Grand Master Palace / Citadel)
  const kx = 0;
  const kz = -0.08;
  b.addBox('masonry', kx, 0.06, kz, 0.56, 0.36, 0.44, P.travertineBright);
  // Heavy overhanging machicolated stone cornice
  b.addBox('masonry', kx, 0.40, kz, 0.60, 0.065, 0.48, P.travertineDark);
  // Squat upper citadel command watchtower & low terracotta roof
  b.addBox('masonry', kx, 0.46, kz - 0.03, 0.28, 0.24, 0.26, P.travertineBright);
  b.addGableRoof('roof', kx, 0.70, kz - 0.03, 0.26, 0.09, 0.24, P.terracotta);

  // Flanking garrison stone casemates inside the bailey
  addHouse(b, -0.42, 0.06, 0.18, 0.20, 0.14, 0.26, 0.07, P.travertineMid, P.terracottaDeep, 0.25);
  addHouse(b, 0.42, 0.06, 0.18, 0.20, 0.14, 0.26, 0.07, P.travertineMid, P.terracottaDeep, -0.25);

  // Crimson Mediterranean citadel pennants
  addBanner(b, kx + 0.12, 0.70, kz + 0.08, 0.26, P.crimsonBanner, P.timber, 0.1);
  addBanner(b, -0.42, 0.31, 0.72, 0.20, P.crimsonBanner, P.timber, -0.2);
  addBanner(b, 0.42, 0.31, 0.72, 0.20, P.crimsonBanner, P.timber, 0.2);

  // Glowing rampart torches & ravelin watchfire
  b.addBox('glow', 0, 0.23, 1.03, 0.065, 0.065, 0.065, P.torchGlow);
  b.addBox('glow', -0.44, 0.31, 0.68, 0.06, 0.06, 0.06, P.torchGlow);
  b.addBox('glow', 0.44, 0.31, 0.68, 0.06, 0.06, 0.06, P.torchGlow);
  b.addBox('glow', kx, 0.22, kz + 0.225, 0.10, 0.09, 0.02, P.windowWarm);

  return b.build();
}

/**
 * 8) european_med:commercial (Florence / Bologna / Siena)
 * Iconic tall Tuscan civic Palazzo tower (Palazzo Vecchio / Torre del Mangia style)
 * + sunlit octagonal Carrara marble Baptistery dome + warm terracotta-roofed merchant
 * loggias & banking palazzi around an open sunlit piazza!
 */
function buildMedCommercial(): CityModelKit {
  const b = new CityKitBuilder();
  const P = MED_PALETTE;

  // Grounded Tuscan limestone town plinth + pale sunlit stone piazza paving
  b.addPlinth('masonry', 0.98, 0.04, -0.35, P.plinth, 8, Math.PI / 8);
  b.addBox('masonry', 0, 0.04, 0.14, 0.92, 0.025, 0.80, P.travertineBright);

  // HERO LANDMARK 1: Palazzo Vecchio-style Tuscan Civic Palazzo & Overhanging Tower
  const px = -0.26;
  const pz = -0.24;
  b.addBox('masonry', px, 0.04, pz, 0.48, 0.34, 0.34, P.travertineMid);
  // Overhanging crenellated Palazzo cornice
  b.addBox('masonry', px, 0.36, pz, 0.52, 0.055, 0.38, P.travertineDark);
  // Soaring slender civic watchtower rising from the Palazzo front edge
  const tx = px + 0.12;
  const tz = pz + 0.08;
  b.addBox('masonry', tx, 0.38, tz, 0.145, 0.68, 0.145, P.travertineBright);
  // Signature corbeled overhanging gallery box near summit
  b.addBox('masonry', tx, 1.02, tz, 0.21, 0.08, 0.21, P.travertineMid);
  // Open glowing belfry lantern + shallow terracotta cap + gold finial
  b.addBox('glow', tx, 1.10, tz, 0.11, 0.09, 0.11, P.windowWarm);
  b.addCone('roof', tx, 1.19, tz, 0.11, 0.11, 4, P.terracotta, Math.PI * 0.25);
  b.addCone('trim', tx, 1.29, tz, 0.026, 0.08, 4, P.gold, Math.PI * 0.25);
  // Crimson Florentine civic banner on Palazzo corner
  addBanner(b, px - 0.20, 0.42, pz + 0.14, 0.20, P.crimsonBanner);

  // HERO LANDMARK 2: Sunlit Octagonal Carrara Marble Baptistery Dome (opposite piazza!)
  const bx = 0.36;
  const bz = -0.16;
  b.addCylinder('masonry', bx, 0.04, bz, 0.23, 0.225, 0.26, 8, P.marbleWhite);
  // Classic Florentine dark-green marble cornice inlay band
  b.addCylinder('masonry', bx, 0.28, bz, 0.238, 0.238, 0.045, 8, P.marbleGreen);
  // Crisp octagonal terracotta/white pyramidal baptistery roof & marble lantern
  b.addCone('roof', bx, 0.325, bz, 0.242, 0.19, 8, P.terracottaBright);
  b.addCylinder('masonry', bx, 0.49, bz, 0.06, 0.055, 0.09, 6, P.marbleWhite);
  b.addCone('trim', bx, 0.58, bz, 0.055, 0.07, 4, P.gold);

  // Secondary Tuscan/Bolognese merchant clan tower (east-south piazza edge)
  b.addBox('masonry', 0.52, 0.04, 0.34, 0.125, 0.56, 0.125, P.brickWarm);
  b.addCone('roof', 0.52, 0.60, 0.34, 0.10, 0.09, 4, P.terracottaDeep, Math.PI * 0.25);

  // Central marble piazza fountain
  b.addCylinder('masonry', 0.04, 0.06, 0.18, 0.09, 0.06, 0.11, 6, P.marbleWhite);

  // Warm terracotta-roofed merchant loggias & banking palazzi framing the piazza
  addHouse(b, -0.58, 0.04, 0.16, 0.22, 0.20, 0.34, 0.09, P.travertineBright, P.terracotta, 0.08);
  addHouse(b, -0.32, 0.04, 0.58, 0.22, 0.18, 0.36, 0.09, P.venetianPink, P.terracottaBright, Math.PI * 0.48);
  addHouse(b, 0.22, 0.04, 0.58, 0.22, 0.19, 0.34, 0.09, P.travertineBright, P.terracotta, -Math.PI * 0.48);
  addHouse(b, 0.60, 0.04, -0.46, 0.24, 0.18, 0.24, 0.09, P.travertineMid, P.terracottaDeep, -0.2);
  addHouse(b, -0.56, 0.04, -0.50, 0.24, 0.17, 0.22, 0.09, P.venetianPink, P.terracottaBright, 0.22);
  addHouse(b, 0.08, 0.04, -0.58, 0.20, 0.18, 0.30, 0.09, P.travertineBright, P.terracotta, Math.PI * 0.5);

  // Warm sunlit merchant loggia arcade glows around piazza
  b.addBox('glow', px, 0.10, pz + 0.175, 0.24, 0.08, 0.02, P.windowWarm);
  b.addBox('glow', -0.465, 0.09, 0.16, 0.02, 0.075, 0.18, P.windowWarm);
  b.addBox('glow', 0.22, 0.09, 0.465, 0.18, 0.075, 0.02, P.windowWarm);

  return b.build();
}

/**
 * 9) european_med:industrial (Milan / Brescia / Lucca)
 * Vaulted stone Lombard armory & furnace halls, twin brick/terracotta smelting chimneys
 * with bright orange forge glow, stacked stone workshops & multi-pier watermill aqueduct arch!
 */
function buildMedIndustrial(): CityModelKit {
  const b = new CityKitBuilder();
  const P = MED_PALETTE;

  // Grounded warm Lombard cobblestone & river-terrace plinth down to Y = -0.35
  b.addPlinth('masonry', 0.98, 0.04, -0.35, P.plinthDark, 8, Math.PI / 8);

  // HERO FEATURE 1: Vaulted Stone Lombard Armory & Casting Hall (west-center)
  const ax = -0.22;
  const az = 0.06;
  b.addBox('masonry', ax, 0.04, az, 0.54, 0.26, 0.32, P.travertineMid);
  b.addGableRoof('roof', ax, 0.30, az, 0.34, 0.13, 0.58, P.terracottaDeep, Math.PI * 0.5);
  // Heavy stone exterior vault buttresses
  b.addBox('masonry', ax - 0.16, 0.04, az + 0.17, 0.07, 0.23, 0.07, P.travertineDark);
  b.addBox('masonry', ax + 0.16, 0.04, az + 0.17, 0.07, 0.23, 0.07, P.travertineDark);
  // Blazing orange forge furnace portals along +Z face
  b.addBox('glow', ax, 0.06, az + 0.168, 0.15, 0.12, 0.025, P.forgeGlow);
  b.addBox('glow', ax - 0.275, 0.07, az, 0.022, 0.10, 0.14, P.emberGlow);

  // HERO FEATURE 2: Twin Brick/Terracotta Smelting Chimneys with Fiery Glow
  const smelters: Array<[number, number, number, number, number]> = [
    [-0.36, -0.34, 0.24, 0.102, 0.74], // Tall hero brick smelter
    [-0.02, -0.40, 0.22, 0.09, 0.62],  // Twin smelter stack
  ];
  for (const [sx, sz, baseW, rBot, stackH] of smelters) {
    b.addBox('masonry', sx, 0.04, sz, baseW, 0.24, baseW, P.travertineDark);
    b.addCylinder('masonry', sx, 0.28, sz, rBot, rBot * 0.54, stackH, 8, P.brickDeep);
    // Fiery orange hearth arch & glowing stack embers
    b.addBox('glow', sx, 0.06, sz + baseW * 0.505, baseW * 0.48, 0.11, 0.025, P.forgeGlow);
    b.addBox('glow', sx, 0.28 + stackH - 0.01, sz, rBot * 0.72, 0.04, rBot * 0.72, P.emberGlow);
  }

  // HERO FEATURE 3: Roman/Lombard Stone Watermill Aqueduct Arch (+X / +Z flank)
  const aqZ = 0.42;
  for (const px of [0.06, 0.28, 0.50, 0.72]) {
    b.addBox('masonry', px, 0.04, aqZ, 0.095, 0.40, 0.11, P.travertineBright);
  }
  // Continuous top stone aqueduct deck & bright blue water flume channel
  b.addBox('masonry', 0.39, 0.44, aqZ, 0.78, 0.075, 0.125, P.travertineBright);
  b.addBox('trim', 0.39, 0.515, aqZ, 0.74, 0.022, 0.065, P.aqueductWater);
  // Attached stone watermill house & wooden waterwheel directly beneath the aqueduct
  addHouse(b, 0.30, 0.04, 0.18, 0.24, 0.19, 0.20, 0.09, P.travertineMid, P.terracotta);
  // Timber waterwheel mounted on the mill wall facing the aqueduct flume
  b.addBox('trim', 0.30, 0.07, 0.295, 0.18, 0.032, 0.035, P.timber);
  b.addBox('trim', 0.30, 0.05, 0.295, 0.032, 0.18, 0.035, P.timber);

  // Stacked Stone Workshops (north-east & south-west)
  b.addBox('masonry', 0.44, 0.04, -0.26, 0.34, 0.16, 0.28, P.travertineBright);
  addHouse(b, 0.44, 0.20, -0.26, 0.26, 0.15, 0.22, 0.09, P.brickWarm, P.terracottaBright, 0.08);
  b.addBox('glow', 0.44, 0.08, -0.115, 0.12, 0.07, 0.02, P.emberGlow);

  addHouse(b, -0.52, 0.04, 0.42, 0.24, 0.15, 0.22, 0.08, P.travertineMid, P.terracotta, 0.25);
  b.addBox('glow', -0.49, 0.07, 0.53, 0.11, 0.06, 0.02, P.forgeGlow, 0.25);

  return b.build();
}

/**
 * 10) european_med:port (Venice / Genoa / Naples / Barcelona / Ragusa)
 * Iconic Mediterranean fortified horseshoe harbor jutting +Z seaward with twin stone
 * harbor chain towers flanking the entrance, warm Venetian Arsenal covered boat-sheds,
 * glowing harbor beacon, and 2 Mediterranean Carrack/Galley ships moored along +Z!
 */
function buildMedPort(): CityModelKit {
  const b = new CityKitBuilder();
  const P = MED_PALETTE;

  // Grounded Mediterranean landward foundation (-Z) + broad travertine quay promenade
  b.addCylinder('masonry', 0, -0.35, -0.30, 0.90, 0.82, 0.39, 8, P.plinth, Math.PI / 8);
  b.addBox('masonry', 0, -0.35, -0.02, 1.44, 0.39, 0.34, P.travertineMid);

  // HERO FEATURE 1: Fortified Horseshoe Harbor Moles jutting +Z seaward (rooted to Y = -0.35)
  // West harbor arm curving outward and hooking toward the entrance
  addWallSegment(b, 'masonry', -0.66, 0.08, -0.68, 0.56, -0.35, 0.44, 0.14, P.travertineMid);
  addWallSegment(b, 'masonry', -0.68, 0.56, -0.34, 0.88, -0.35, 0.44, 0.14, P.travertineMid);
  // East harbor arm mirroring symmetrically to form the iconic horseshoe harbor
  addWallSegment(b, 'masonry', 0.66, 0.08, 0.68, 0.56, -0.35, 0.44, 0.14, P.travertineMid);
  addWallSegment(b, 'masonry', 0.68, 0.56, 0.34, 0.88, -0.35, 0.44, 0.14, P.travertineMid);

  // TWIN STONE HARBOR CHAIN TOWERS flanking the horseshoe harbor mouth (+Z)
  // West Chain Tower (with crimson Venetian pennant)
  b.addCylinder('masonry', -0.32, -0.35, 0.88, 0.15, 0.135, 0.44, 8, P.travertineDark);
  b.addCylinder('masonry', -0.32, 0.09, 0.88, 0.125, 0.11, 0.48, 8, P.travertineBright);
  b.addCone('roof', -0.32, 0.57, 0.88, 0.135, 0.13, 8, P.terracotta);
  addBanner(b, -0.32, 0.69, 0.88, 0.19, P.crimsonBanner);

  // East Chain & Harbor Beacon Tower (bright golden Mediterranean lantern!)
  b.addCylinder('masonry', 0.32, -0.35, 0.88, 0.155, 0.14, 0.44, 8, P.travertineDark);
  b.addCylinder('masonry', 0.32, 0.09, 0.88, 0.13, 0.11, 0.56, 8, P.marbleWhite);
  b.addCylinder('glow', 0.32, 0.65, 0.88, 0.088, 0.088, 0.13, 6, P.beaconGlow);
  b.addCone('roof', 0.32, 0.78, 0.88, 0.11, 0.13, 6, P.terracottaBright);

  // HERO FEATURE 2: Warm Venetian Arsenal Covered Boat-Sheds lining the inner basin
  addHouse(b, -0.36, 0.04, -0.18, 0.28, 0.17, 0.32, 0.10, P.brickWarm, P.terracotta, 0);
  addHouse(b, 0.36, 0.04, -0.18, 0.28, 0.17, 0.32, 0.10, P.brickWarm, P.terracottaBright, 0);
  b.addBox('glow', -0.36, 0.06, -0.015, 0.14, 0.09, 0.02, P.windowWarm);
  b.addBox('glow', 0.36, 0.06, -0.015, 0.14, 0.09, 0.02, P.windowWarm);

  // Doge's Waterfront Palace & Venetian Campanile Watchtower (center-back)
  b.addBox('masonry', 0, 0.04, -0.52, 0.52, 0.26, 0.28, P.venetianPink);
  b.addGableRoof('roof', 0, 0.30, -0.52, 0.30, 0.10, 0.54, P.terracotta, Math.PI * 0.5);
  b.addBox('glow', 0, 0.10, -0.375, 0.24, 0.08, 0.02, P.windowWarm);
  // Slender Venetian bell tower rising behind the Arsenal
  b.addBox('masonry', 0.16, 0.04, -0.46, 0.13, 0.64, 0.13, P.travertineBright);
  b.addCone('roof', 0.16, 0.68, -0.46, 0.105, 0.16, 4, P.terracottaBright, Math.PI * 0.25);
  b.addCone('trim', 0.16, 0.83, -0.46, 0.028, 0.08, 4, P.gold, Math.PI * 0.25);

  // Warm flanking terracotta waterfront townhouses
  addHouse(b, -0.54, 0.04, -0.50, 0.22, 0.16, 0.22, 0.09, P.travertineBright, P.terracottaDeep, 0.22);
  addHouse(b, 0.54, 0.04, -0.50, 0.22, 0.16, 0.22, 0.09, P.travertineBright, P.terracotta, -0.22);

  // HERO FEATURE 3: 2 Mediterranean Galley / Carrack Ships moored inside & entering along +Z
  // Lateen-rigged Venetian War/Merchant Galley moored inside the horseshoe basin
  b.addShip(-0.08, -0.02, 0.42, 0.28, 0.18, 0x694226, P.sailWarm, 'galley');
  // Tall Mediterranean Carrack sailing out between the twin harbor chain towers
  b.addShip(0.03, -0.02, 1.04, 0.25, -0.14, 0x73492a, P.sailOchre, 'cog');

  return b.build();
}

/**
 * Build all 10 Western/Central European (`european_west`) and Mediterranean/Byzantine (`european_med`)
 * 1400 AD 3D architectural city model kits.
 */
export function buildEuropeCityKits(): Partial<Record<`${CultureStyle}:${CityType}`, CityModelKit>> {
  return {
    'european_west:capital': buildWestCapital(),
    'european_west:military': buildWestMilitary(),
    'european_west:commercial': buildWestCommercial(),
    'european_west:industrial': buildWestIndustrial(),
    'european_west:port': buildWestPort(),
    'european_med:capital': buildMedCapital(),
    'european_med:military': buildMedMilitary(),
    'european_med:commercial': buildMedCommercial(),
    'european_med:industrial': buildMedIndustrial(),
    'european_med:port': buildMedPort(),
  };
}
