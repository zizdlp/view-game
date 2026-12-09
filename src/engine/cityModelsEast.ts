import type { CityType, CultureStyle } from '../types/city';
import { CityKitBuilder, type CityModelKit } from './cityGeoUtils';

type CityKitKey = `${CultureStyle}:${CityType}`;

// ============================================================================
// Color Palettes — 1400 AD Material Fidelity (Sunlit Vertex-Colored Lambert)
// ============================================================================

// East Asian (Ming / Joseon / Muromachi)
const EA_PLINTH = 0x67625b;
const EA_WALL_DARK = 0x767169;
const EA_WALL_BRICK = 0x8e8980;
const EA_WALL_LIGHT = 0xa8a195;
const EA_MARBLE = 0xebe4d6;
const EA_PLASTER = 0xe4dccb;
const EA_VERMILION = 0xb9372b;
const EA_TIMBER = 0x6d472b;
const EA_GOLD_ROOF = 0xe3a92c;
const EA_GOLD_TRIM = 0xf7cf5c;
const EA_SLATE_ROOF = 0x3b4550;
const EA_IRON_ROOF = 0x2b333e;
const EA_KILN_BRICK = 0xa35a3c;
const EA_CRIMSON = 0xcc2c24;
const EA_ORE_DARK = 0x3a3734;
const EA_HULL_WOOD = 0x764c2b;
const EA_SAIL_IVORY = 0xf6ecd3;

// Islamic / MENA (Timurid / Mamluk / Ottoman)
const IS_PLINTH = 0x967b56;
const IS_SANDSTONE = 0xd6bc90;
const IS_OCHRE = 0xc39d6a;
const IS_MUDBRICK = 0xba8d5c;
const IS_LIMESTONE = 0xe7d8b9;
const IS_TURQUOISE = 0x1ea3a0;
const IS_AZURE = 0x23799e;
const IS_CLAY_DOME = 0xc57a49;
const IS_GOLD = 0xf5ca4e;
const IS_IRON = 0x3b4047;
const IS_CRIMSON = 0xb5342a;
const IS_SAFFRON = 0xe0a12d;
const IS_DHOW_WOOD = 0x7c4e2b;
const IS_DHOW_SAIL = 0xf8f0dc;

// Global Other (Vijayanagara / Ayutthaya / Majapahit / Angkor / Inca / Aztec / Benin)
const GL_PLINTH = 0x665f55;
const GL_STONE_DARK = 0x766e62;
const GL_STONE_WARM = 0xa39276;
const GL_STONE_LIGHT = 0xc8b798;
const GL_TERRACOTTA = 0xb56442;
const GL_GOLD = 0xecba39;
const GL_JADE = 0x388e73;
const GL_TEAK = 0x875f39;
const GL_CRIMSON = 0xc43b2c;
const GL_BRONZE = 0xc78d3c;

// Emissive Unlit Glows
const GLOW_PALACE = 0xffdd7e;
const GLOW_EMBER = 0xff6d1c;
const GLOW_FIRE = 0xff992b;
const GLOW_BEACON = 0xffec94;

// ============================================================================
// EAST ASIAN (`east_asian`) — 5 Distinct 1400 AD Archetypes
// ============================================================================

/**
 * 1. east_asian:capital (长安 / 洛阳 / 应天 / 北平)
 * Grand square Ming brick city wall + 4 corner watchtowers + white-marble axial
 * terrace & double-tier swept imperial-gold Imperial Palace Hall + front gatehouse.
 */
function buildEastAsianCapital(): CityModelKit {
  const b = new CityKitBuilder();

  // Grounded square battered stone plinth down to Y = -0.35 (corners stay cleanly inside selection ring)
  b.addPlinth('masonry', 1.22, 0.04, -0.35, EA_PLINTH, 4, Math.PI / 4);

  // Grand square Ming brick curtain wall with front (+Z) ceremonial gate & 4 corner towers
  b.addWallRing('masonry', 0.80, 0.80, 0.22, 0.10, 0.02, EA_WALL_BRICK, {
    shape: 'square',
    gateFrontZ: true,
    cornerTowers: true,
    towerHeight: 0.34,
    towerRadius: 0.085,
    towerColor: EA_WALL_LIGHT,
  });

  // 4 Corner Watchtower roofs (角楼) in classic dark slate
  const corners: Array<[number, number]> = [
    [-0.80, -0.80],
    [0.80, -0.80],
    [-0.80, 0.80],
    [0.80, 0.80],
  ];
  for (const [cx, cz] of corners) {
    b.addCone('roof', cx, 0.36, cz, 0.15, 0.13, 4, EA_SLATE_ROOF, Math.PI / 4);
  }

  // Front Ceremonial Meridian Gatehouse (午门/正阳门 at +Z)
  b.addBox('masonry', 0, 0.23, 0.80, 0.42, 0.14, 0.16, EA_VERMILION);
  b.addPagodaEaveRoof('roof', 0, 0.36, 0.80, 0.56, 0.28, 0.16, EA_GOLD_ROOF, 0, 0.26);
  b.addBox('glow', 0, 0.05, 0.85, 0.16, 0.12, 0.04, GLOW_PALACE);

  // Central White Marble Axial Boulevard (御道)
  b.addBox('masonry', 0, 0.04, 0.38, 0.19, 0.025, 0.72, EA_MARBLE);

  // Two-tier White Marble Palace Terrace (汉白玉须弥座)
  b.addBox('masonry', 0, 0.04, -0.14, 0.94, 0.10, 0.66, EA_MARBLE);
  b.addBox('masonry', 0, 0.14, -0.14, 0.78, 0.09, 0.50, EA_MARBLE);

  // Grand Vermilion Imperial Palace Hall (奉天殿 / 太和殿) with DOUBLE-TIER swept gold eaves
  b.addBox('masonry', 0, 0.23, -0.14, 0.66, 0.22, 0.38, EA_VERMILION);
  b.addPagodaEaveRoof('roof', 0, 0.42, -0.14, 0.90, 0.58, 0.20, EA_GOLD_ROOF, 0, 0.28);
  b.addBox('masonry', 0, 0.56, -0.14, 0.46, 0.14, 0.26, EA_VERMILION);
  b.addPagodaEaveRoof('roof', 0, 0.68, -0.14, 0.70, 0.44, 0.24, EA_GOLD_ROOF, 0, 0.30);

  // Imperial gold roof ridge ornament (正脊鸱吻)
  b.addBox('trim', 0, 0.91, -0.14, 0.28, 0.045, 0.05, EA_GOLD_TRIM);

  // Warm Palace Lantern Glow along front & rear colonnades
  b.addBox('glow', 0, 0.26, 0.06, 0.40, 0.11, 0.03, GLOW_PALACE);
  b.addBox('glow', 0, 0.26, -0.34, 0.34, 0.10, 0.03, GLOW_PALACE);

  // Flanking East & West Vermilion Side Halls (文华/武英殿)
  b.addBox('masonry', -0.54, 0.04, 0.34, 0.22, 0.16, 0.38, EA_VERMILION);
  b.addGableRoof('roof', -0.54, 0.20, 0.34, 0.28, 0.11, 0.42, EA_GOLD_ROOF, 0);
  b.addBox('glow', -0.43, 0.08, 0.34, 0.03, 0.08, 0.18, GLOW_PALACE);

  b.addBox('masonry', 0.54, 0.04, 0.34, 0.22, 0.16, 0.38, EA_VERMILION);
  b.addGableRoof('roof', 0.54, 0.20, 0.34, 0.28, 0.11, 0.42, EA_GOLD_ROOF, 0);
  b.addBox('glow', 0.43, 0.08, 0.34, 0.03, 0.08, 0.18, GLOW_PALACE);

  // Rear Imperial Archive Pavilions
  b.addBox('masonry', -0.50, 0.04, -0.60, 0.34, 0.15, 0.22, EA_WALL_LIGHT);
  b.addGableRoof('roof', -0.50, 0.19, -0.60, 0.26, 0.10, 0.38, EA_SLATE_ROOF, Math.PI / 2);

  b.addBox('masonry', 0.50, 0.04, -0.60, 0.34, 0.15, 0.22, EA_WALL_LIGHT);
  b.addGableRoof('roof', 0.50, 0.19, -0.60, 0.26, 0.10, 0.38, EA_SLATE_ROOF, Math.PI / 2);

  return b.build();
}

/**
 * 2. east_asian:military (大同 / 襄阳 / 潼关 / 山海关)
 * Heavy thick battered grey-stone fortress walls + protruding outer Barbican (瓮城)
 * + towering 3-story square command keep with dark iron-slate swept eaves + crimson banners & signal braziers.
 */
function buildEastAsianMilitary(): CityModelKit {
  const b = new CityKitBuilder();

  // Heavy battered stone fortress plinth
  b.addPlinth('masonry', 1.20, 0.06, -0.35, 0x59554f, 4, Math.PI / 4);

  // Thick battered stone fortress perimeter wall + 4 massive bastion corner towers
  b.addWallRing('masonry', 0.74, 0.72, 0.30, 0.15, 0.03, EA_WALL_DARK, {
    shape: 'square',
    gateFrontZ: true,
    cornerTowers: true,
    towerHeight: 0.44,
    towerRadius: 0.12,
    towerColor: 0x66625b,
  });

  // 4 Corner Bastion Watchtower Roofs (dark iron-slate)
  const bastions: Array<[number, number]> = [
    [-0.74, -0.72],
    [0.74, -0.72],
    [-0.74, 0.72],
    [0.74, 0.72],
  ];
  for (const [bx, bz] of bastions) {
    b.addCone('roof', bx, 0.47, bz, 0.20, 0.14, 4, EA_IRON_ROOF, Math.PI / 4);
  }

  // Prominent Protruding Outer Barbican (瓮城 jutting along +Z)
  b.addBox('masonry', 0, -0.35, 0.92, 0.68, 0.41, 0.40, 0x59554f);
  b.addBox('masonry', 0, 0.04, 1.07, 0.64, 0.25, 0.11, EA_WALL_DARK);
  b.addBox('masonry', -0.27, 0.04, 0.91, 0.11, 0.25, 0.34, EA_WALL_DARK);
  b.addBox('masonry', 0.27, 0.04, 0.91, 0.11, 0.25, 0.34, EA_WALL_DARK);
  // Barbican front archer tower (箭楼)
  b.addBox('masonry', 0, 0.29, 1.07, 0.34, 0.15, 0.14, 0x625e57);
  b.addGableRoof('roof', 0, 0.44, 1.07, 0.20, 0.12, 0.42, EA_IRON_ROOF, Math.PI / 2);

  // Towering 3-Story Central Command Keep (镇边楼)
  // Story 1: battered stone citadel plinth
  b.addCylinder('masonry', 0, 0.05, -0.08, 0.45, 0.37, 0.27, 4, 0x646059, Math.PI / 4);
  // Story 2: dark crimson-lacquered timber garrison floor + swept iron-slate eave
  b.addBox('masonry', 0, 0.32, -0.08, 0.48, 0.18, 0.44, 0x863b30);
  b.addPagodaEaveRoof('roof', 0, 0.48, -0.08, 0.70, 0.64, 0.16, EA_IRON_ROOF, 0, 0.25);
  // Story 3: upper command lookout + swept iron-slate crown
  b.addBox('masonry', 0, 0.62, -0.08, 0.32, 0.16, 0.30, 0x863b30);
  b.addPagodaEaveRoof('roof', 0, 0.76, -0.08, 0.54, 0.48, 0.22, EA_IRON_ROOF, 0, 0.28);
  b.addCone('trim', 0, 0.98, -0.08, 0.045, 0.14, 4, EA_GOLD_TRIM, Math.PI / 4);

  // Garrison Barracks inside fortress courtyard
  b.addBox('masonry', -0.44, 0.05, 0.32, 0.24, 0.15, 0.32, EA_WALL_BRICK);
  b.addGableRoof('roof', -0.44, 0.20, 0.32, 0.28, 0.09, 0.35, EA_IRON_ROOF, 0);

  b.addBox('masonry', 0.44, 0.05, 0.32, 0.24, 0.15, 0.32, EA_WALL_BRICK);
  b.addGableRoof('roof', 0.44, 0.20, 0.32, 0.28, 0.09, 0.35, EA_IRON_ROOF, 0);

  // Bold Crimson War Banners (战旗 on barbican & rear bastions)
  const banners: Array<[number, number, number]> = [
    [0.24, 0.29, 1.08],
    [-0.74, 0.47, -0.72],
    [0.74, 0.47, -0.72],
  ];
  for (const [fx, fy, fz] of banners) {
    b.addBox('trim', fx, fy, fz, 0.025, 0.34, 0.025, EA_TIMBER);
    b.addBox('trim', fx + 0.075, fy + 0.19, fz, 0.14, 0.12, 0.02, EA_CRIMSON);
  }

  // Glowing Signal Fire Braziers (烽火 on front bastions, barbican & keep embrasures)
  b.addBox('glow', -0.74, 0.48, 0.72, 0.10, 0.10, 0.10, GLOW_FIRE);
  b.addBox('glow', 0.74, 0.48, 0.72, 0.10, 0.10, 0.10, GLOW_FIRE);
  b.addBox('glow', -0.22, 0.30, 1.07, 0.09, 0.09, 0.09, GLOW_FIRE);
  b.addBox('glow', 0, 0.36, 0.15, 0.24, 0.07, 0.03, GLOW_FIRE);

  return b.build();
}

/**
 * 3. east_asian:commercial (苏州 / 扬州 / 汴梁 / 成都)
 * Bustling Jiangnan white-plaster & dark-slate courtyard merchant blocks + iconic
 * tall slender 5-tier Pagoda (五层宝塔) + lively market square & arched guild drum tower.
 */
function buildEastAsianCommercial(): CityModelKit {
  const b = new CityKitBuilder();

  // Octagonal riverside town plinth
  b.addPlinth('masonry', 1.06, 0.04, -0.35, 0x7d766b, 8);

  // Low canal-side retaining walls along rear & flanks (open bustling front)
  b.addBox('masonry', 0, 0.03, -0.84, 1.32, 0.11, 0.08, EA_WALL_BRICK);
  b.addBox('masonry', -0.84, 0.03, -0.18, 0.08, 0.11, 1.18, EA_WALL_BRICK);

  // ICONIC TALL SLENDER 5-TIER PAGODA (五层宝塔 at x = -0.34, z = -0.20, rises to Y = 1.36!)
  const px = -0.34;
  const pz = -0.20;
  b.addCylinder('masonry', px, 0.04, pz, 0.25, 0.21, 0.10, 4, EA_WALL_LIGHT, Math.PI / 4);

  const pagodaTiers: Array<{ y: number; coreW: number; coreH: number; eaveW: number; eaveH: number }> = [
    { y: 0.14, coreW: 0.26, coreH: 0.15, eaveW: 0.42, eaveH: 0.11 },
    { y: 0.36, coreW: 0.22, coreH: 0.14, eaveW: 0.36, eaveH: 0.10 },
    { y: 0.57, coreW: 0.19, coreH: 0.13, eaveW: 0.31, eaveH: 0.095 },
    { y: 0.77, coreW: 0.16, coreH: 0.12, eaveW: 0.26, eaveH: 0.09 },
    { y: 0.96, coreW: 0.13, coreH: 0.11, eaveW: 0.22, eaveH: 0.11 },
  ];
  for (let i = 0; i < pagodaTiers.length; i++) {
    const t = pagodaTiers[i];
    const bodyColor = i % 2 === 0 ? EA_PLASTER : EA_KILN_BRICK;
    const roofColor = i === pagodaTiers.length - 1 ? EA_GOLD_ROOF : EA_SLATE_ROOF;
    b.addBox('masonry', px, t.y, pz, t.coreW, t.coreH, t.coreW, bodyColor);
    b.addPagodaEaveRoof('roof', px, t.y + t.coreH - 0.02, pz, t.eaveW, t.eaveW, t.eaveH, roofColor, 0, 0.28);
  }
  // Golden Pagoda Spire (塔刹)
  b.addCone('trim', px, 1.16, pz, 0.036, 0.20, 6, EA_GOLD_TRIM);

  // Arched Guild Drum Tower (鼓楼 / 商帮会馆 at x = 0.34, z = -0.24)
  b.addBox('masonry', 0.34, 0.04, -0.24, 0.38, 0.18, 0.32, EA_WALL_BRICK);
  b.addBox('masonry', 0.34, 0.22, -0.24, 0.30, 0.16, 0.24, EA_VERMILION);
  b.addGableRoof('roof', 0.34, 0.38, -0.24, 0.32, 0.14, 0.42, EA_SLATE_ROOF, Math.PI / 2);
  b.addBox('trim', 0.34, 0.51, -0.24, 0.32, 0.035, 0.04, EA_GOLD_TRIM);

  // Central Paved Market Square (市集广场) & Crimson Guild Stalls
  b.addBox('masonry', 0.08, 0.04, 0.26, 0.68, 0.025, 0.56, 0xc9beaa);
  b.addBox('trim', -0.06, 0.065, 0.28, 0.18, 0.09, 0.14, EA_CRIMSON);
  b.addBox('trim', 0.22, 0.065, 0.22, 0.18, 0.09, 0.14, EA_GOLD_ROOF);

  // Bustling White-Plaster & Dark-Tile Courtyard Merchant Houses (粉墙黛瓦)
  const houses: Array<[number, number, number, number, number, number]> = [
    [-0.56, 0.32, 0.26, 0.16, 0.38, 0],
    [0.58, 0.22, 0.28, 0.17, 0.42, 0],
    [-0.28, 0.66, 0.36, 0.15, 0.24, Math.PI / 2],
    [0.36, 0.64, 0.38, 0.15, 0.24, Math.PI / 2],
  ];
  for (const [hx, hz, hw, hh, hd, rot] of houses) {
    b.addBox('masonry', hx, 0.04, hz, hw, hh, hd, EA_PLASTER);
    const roofW = rot === 0 ? hw + 0.06 : hd + 0.06;
    const roofD = rot === 0 ? hd + 0.04 : hw + 0.04;
    b.addGableRoof('roof', hx, 0.04 + hh, hz, roofW, 0.11, roofD, EA_SLATE_ROOF, rot);
  }

  // Warm Market Lantern Windows & Drum Tower Glow
  b.addBox('glow', 0.34, 0.25, -0.11, 0.18, 0.08, 0.03, GLOW_PALACE);
  b.addBox('glow', -0.42, 0.09, 0.32, 0.03, 0.08, 0.16, GLOW_PALACE);
  b.addBox('glow', 0.43, 0.09, 0.22, 0.03, 0.08, 0.18, GLOW_PALACE);

  return b.build();
}

/**
 * 4. east_asian:industrial (景德镇 / 佛山 / 松江 / 遵化)
 * Authentic 1400 AD proto-industry: stepped Dragon Kiln (龙窑) tunnels, 3 tall tapered
 * brick foundry/kiln chimneys with glowing orange furnace mouths & embers, timber sheds,
 * stacked ore/clay yards & wooden waterwheel mill.
 */
function buildEastAsianIndustrial(): CityModelKit {
  const b = new CityKitBuilder();

  // Soot-darkened industrial yard plinth
  b.addPlinth('masonry', 1.06, 0.04, -0.35, 0x5f574f, 8);

  // Low rear brick foundry wall
  b.addBox('masonry', -0.18, 0.04, -0.82, 1.10, 0.14, 0.09, EA_WALL_DARK);

  // 3 TALL TAPERED BRICK KILN / FOUNDRY CHIMNEYS (Unmistakable industrial skyline!)
  const chimneys: Array<[number, number, number, number]> = [
    [-0.30, -0.28, 0.90, 0.11], // Tallest main blast-furnace chimney (top Y ~ 1.14)
    [0.06, -0.40, 0.74, 0.095], // Secondary kiln chimney (top Y ~ 0.96)
    [-0.56, 0.08, 0.64, 0.085], // Iron forge chimney (top Y ~ 0.84)
  ];
  for (let i = 0; i < chimneys.length; i++) {
    const [cx, cz, ch, cr] = chimneys[i];
    // Heavy brick furnace chamber base
    b.addBox('masonry', cx, 0.04, cz, cr * 2.5, 0.20, cr * 2.5, EA_KILN_BRICK);
    // Tapered brick chimney stack
    b.addCylinder('masonry', cx, 0.24, cz, cr, cr * 0.64, ch, 6, EA_KILN_BRICK);
    // Glowing orange-amber furnace stoke mouth at base
    b.addBox('glow', cx, 0.07, cz + cr * 1.28, cr * 1.2, 0.10, 0.03, GLOW_EMBER);
    // Glowing ember crown on top of the two tallest stacks
    if (i < 2) {
      b.addBox('glow', cx, 0.23 + ch, cz, cr * 0.95, 0.045, cr * 0.95, GLOW_EMBER);
    }
  }
  // Iron reinforcement collar on main chimney
  b.addBox('trim', -0.30, 0.72, -0.28, 0.19, 0.04, 0.19, EA_IRON_ROOF);

  // STEPPED DRAGON KILN TUNNEL (龙窑 climbing along x = +0.42 from z = +0.34 back to z = -0.50)
  for (let k = 0; k < 4; k++) {
    const kz = 0.28 - k * 0.24;
    const ky = 0.04 + k * 0.055;
    b.addBox('masonry', 0.42, 0.04, kz, 0.30, 0.15 + k * 0.055, 0.22, EA_KILN_BRICK);
    b.addGableRoof('roof', 0.42, ky + 0.15, kz, 0.34, 0.09, 0.24, EA_SLATE_ROOF, 0);
  }
  // Dragon kiln glowing fire-box vents
  b.addBox('glow', 0.42, 0.07, 0.40, 0.14, 0.10, 0.03, GLOW_EMBER);
  b.addBox('glow', 0.26, 0.12, -0.08, 0.03, 0.08, 0.16, GLOW_EMBER);

  // Long Timber Foundry & Ceramic Workshop Sheds
  b.addBox('masonry', -0.30, 0.04, 0.44, 0.56, 0.15, 0.26, EA_TIMBER);
  b.addGableRoof('roof', -0.30, 0.19, 0.44, 0.30, 0.11, 0.62, EA_SLATE_ROOF, Math.PI / 2);
  b.addBox('glow', -0.30, 0.08, 0.58, 0.24, 0.07, 0.03, GLOW_FIRE);

  // Cross-wing Porcelain/Textile Drying Hall
  b.addBox('masonry', -0.02, 0.04, 0.04, 0.34, 0.14, 0.24, EA_PLASTER);
  b.addGableRoof('roof', -0.02, 0.18, 0.04, 0.28, 0.10, 0.38, EA_KILN_BRICK, Math.PI / 2);

  // Waterwheel Mill House (水碓 / 水车作坊 at x = 0.62, z = 0.46)
  b.addBox('masonry', 0.56, 0.04, 0.52, 0.24, 0.17, 0.26, EA_TIMBER);
  b.addGableRoof('roof', 0.56, 0.21, 0.52, 0.28, 0.10, 0.28, EA_SLATE_ROOF, 0);
  // Vertical wooden waterwheel paddles on side of mill
  b.addBox('trim', 0.70, 0.06, 0.52, 0.045, 0.22, 0.045, EA_GOLD_ROOF);
  b.addBox('trim', 0.70, 0.15, 0.52, 0.045, 0.045, 0.22, EA_GOLD_ROOF);

  // Stacked Dark Iron-Ore / Coal Mounds & Clay Yards
  b.addCone('masonry', 0.12, 0.04, 0.66, 0.14, 0.14, 6, EA_ORE_DARK);
  b.addCone('masonry', 0.32, 0.04, 0.72, 0.11, 0.11, 6, EA_ORE_DARK);
  b.addBox('trim', -0.58, 0.04, 0.64, 0.16, 0.09, 0.14, EA_KILN_BRICK);

  return b.build();
}

/**
 * 5. east_asian:port (泉州 / 广州 / 明州 / 太仓 / 堺港)
 * Fortified coastal wall on back half (-Z), stone quay & curved stone breakwater jutting
 * seaward (+Z), slender coastal beacon pagoda/lighthouse with bright golden lantern,
 * waterfront customs warehouses, and 2 Ming Baochuan / Junk sailing ships moored along +Z.
 */
function buildEastAsianPort(): CityModelKit {
  const b = new CityKitBuilder();

  // Landward coastal foundation plinth
  b.addPlinth('masonry', 1.00, 0.04, -0.35, EA_PLINTH, 8);

  // Fortified coastal city wall wrapping the back (-Z) landward half
  b.addBox('masonry', 0, 0.02, -0.82, 1.48, 0.22, 0.11, EA_WALL_BRICK);
  b.addBox('masonry', -0.74, 0.02, -0.34, 0.11, 0.22, 1.06, EA_WALL_BRICK);
  b.addBox('masonry', 0.74, 0.02, -0.34, 0.11, 0.22, 1.06, EA_WALL_BRICK);
  // Twin rear coastal watchtowers
  b.addBox('masonry', -0.74, 0.02, -0.82, 0.20, 0.32, 0.20, EA_WALL_LIGHT);
  b.addCone('roof', -0.74, 0.34, -0.82, 0.15, 0.11, 4, EA_SLATE_ROOF, Math.PI / 4);
  b.addBox('masonry', 0.74, 0.02, -0.82, 0.20, 0.32, 0.20, EA_WALL_LIGHT);
  b.addCone('roof', 0.74, 0.34, -0.82, 0.15, 0.11, 4, EA_SLATE_ROOF, Math.PI / 4);

  // Heavy Stone Harbor Quay & Curved Seaward Breakwater Mole (sunk to -0.35!)
  b.addBox('masonry', 0, -0.35, 0.20, 1.56, 0.42, 0.32, 0x878075);
  // Left curved stone breakwater jutting boldly along +Z & curving inward to shelter harbor
  b.addBox('masonry', -0.68, -0.35, 0.56, 0.20, 0.42, 0.56, 0x7c766b, 0.08);
  b.addBox('masonry', -0.52, -0.35, 0.88, 0.44, 0.41, 0.18, 0x7c766b, -0.38);
  // Right stone/timber mooring pier & central loading jetty
  b.addBox('masonry', 0.56, -0.35, 0.58, 0.18, 0.41, 0.54, EA_TIMBER);
  b.addBox('masonry', -0.06, -0.35, 0.52, 0.14, 0.40, 0.42, EA_TIMBER);

  // TALL SLENDER COASTAL BEACON PAGODA / LIGHTHOUSE (at breakwater elbow)
  const lx = -0.66;
  const lz = 0.64;
  b.addCylinder('masonry', lx, 0.05, lz, 0.17, 0.135, 0.36, 6, EA_WALL_LIGHT);
  b.addCylinder('masonry', lx, 0.41, lz, 0.135, 0.105, 0.34, 6, EA_PLASTER);
  b.addCylinder('glow', lx, 0.75, lz, 0.105, 0.105, 0.16, 6, GLOW_BEACON);
  b.addPagodaEaveRoof('roof', lx, 0.90, lz, 0.32, 0.32, 0.16, EA_SLATE_ROOF, 0, 0.28);
  b.addCone('trim', lx, 1.06, lz, 0.035, 0.11, 4, EA_GOLD_TRIM, Math.PI / 4);

  // Maritime Customs Pavilion (市舶司) & Waterfront Warehouses
  b.addBox('masonry', 0.04, 0.05, -0.26, 0.44, 0.20, 0.30, EA_VERMILION);
  b.addPagodaEaveRoof('roof', 0.04, 0.24, -0.26, 0.62, 0.44, 0.18, EA_SLATE_ROOF, 0, 0.26);
  b.addBox('glow', 0.04, 0.09, -0.10, 0.22, 0.09, 0.03, GLOW_PALACE);

  b.addBox('masonry', -0.44, 0.05, -0.26, 0.26, 0.15, 0.38, EA_PLASTER);
  b.addGableRoof('roof', -0.44, 0.20, -0.26, 0.30, 0.10, 0.42, EA_SLATE_ROOF, 0);

  b.addBox('masonry', 0.48, 0.05, -0.24, 0.26, 0.15, 0.40, EA_PLASTER);
  b.addGableRoof('roof', 0.48, 0.20, -0.24, 0.30, 0.10, 0.44, EA_KILN_BRICK, 0);

  // 2 Wooden Ming Baochuan / Junk Sailing Ships moored along +Z piers facing seaward!
  b.addShip(0.24, -0.02, 0.68, 0.29, 0.14, EA_HULL_WOOD, EA_SAIL_IVORY, 'junk');
  b.addShip(-0.18, -0.02, 0.92, 0.24, -0.22, EA_HULL_WOOD, EA_SAIL_IVORY, 'junk');

  return b.build();
}

// ============================================================================
// ISLAMIC / MENA (`islamic_mena`) — 5 Distinct 1400 AD Archetypes
// ============================================================================

/**
 * 6. islamic_mena:capital (撒马尔罕 / 开罗 / 布尔萨 / 德里)
 * Sun-baked sandstone walls, monumental turquoise-glazed central onion dome flanked by
 * 4 slender turquoise-capped minarets, tall arched palace iwan & warm golden courtyard glow.
 */
function buildIslamicCapital(): CityModelKit {
  const b = new CityKitBuilder();

  // Sun-baked sandstone foundation plinth
  b.addPlinth('masonry', 1.08, 0.04, -0.35, IS_PLINTH, 8);

  // Sandstone perimeter walls with front (+Z) portal gate & corner towers
  b.addWallRing('masonry', 0.86, 0.86, 0.21, 0.10, 0.02, IS_SANDSTONE, {
    shape: 'square',
    gateFrontZ: true,
    cornerTowers: true,
    towerHeight: 0.30,
    towerRadius: 0.085,
    towerColor: IS_OCHRE,
  });

  // Central Imperial Mosque-Palace Sanctuary
  b.addBox('masonry', 0, 0.04, -0.10, 0.72, 0.30, 0.66, IS_LIMESTONE);

  // Tall Arched Palace Pishtaq / Iwan Portal facing +Z
  b.addBox('masonry', -0.18, 0.04, 0.27, 0.14, 0.44, 0.12, IS_SANDSTONE);
  b.addBox('masonry', 0.18, 0.04, 0.27, 0.14, 0.44, 0.12, IS_SANDSTONE);
  b.addBox('masonry', 0, 0.34, 0.27, 0.50, 0.16, 0.12, IS_SANDSTONE);
  b.addBox('trim', 0, 0.46, 0.28, 0.52, 0.045, 0.13, IS_AZURE);
  b.addBox('glow', 0, 0.06, 0.24, 0.22, 0.26, 0.04, GLOW_PALACE);

  // High Azure-Tiled Drum & MONUMENTAL TURQUOISE ONION DOME (Samarkand Registan!)
  b.addCylinder('masonry', 0, 0.34, -0.12, 0.30, 0.29, 0.16, 8, IS_AZURE);
  b.addDome('roof', 0, 0.50, -0.12, 0.33, 0.44, 10, IS_TURQUOISE, 0.34);
  b.addCone('trim', 0, 0.93, -0.12, 0.035, 0.16, 5, IS_GOLD);

  // 4 SLENDER TURQUOISE-CAPPED MINARETS framing the sanctuary
  const minarets: Array<[number, number, number]> = [
    [-0.46, 0.26, 0.84],
    [0.46, 0.26, 0.84],
    [-0.46, -0.46, 0.76],
    [0.46, -0.46, 0.76],
  ];
  for (const [mx, mz, mh] of minarets) {
    b.addCylinder('masonry', mx, 0.04, mz, 0.075, 0.056, mh, 6, IS_LIMESTONE);
    b.addCone('roof', mx, 0.04 + mh, mz, 0.068, 0.14, 6, IS_TURQUOISE);
    b.addCone('trim', mx, 0.18 + mh, mz, 0.018, 0.07, 4, IS_GOLD);
  }

  // Flanking Palace Madrasa Wings & Warm Courtyard Lanterns
  b.addBox('masonry', -0.58, 0.04, 0.54, 0.28, 0.16, 0.32, IS_SANDSTONE);
  b.addBox('masonry', 0.58, 0.04, 0.54, 0.28, 0.16, 0.32, IS_SANDSTONE);
  b.addBox('glow', -0.43, 0.08, 0.54, 0.03, 0.09, 0.16, GLOW_PALACE);
  b.addBox('glow', 0.43, 0.08, 0.54, 0.03, 0.09, 0.16, GLOW_PALACE);

  return b.build();
}

/**
 * 7. islamic_mena:military (阿勒颇 / 阿德里安堡 / 格拉纳达 / 喀布尔)
 * Massive stepped ochre-stone Kasbah citadel with crenellated towers, thick octagonal
 * perimeter ramparts, iron-trimmed gatehouse & fiery brazier beacons.
 */
function buildIslamicMilitary(): CityModelKit {
  const b = new CityKitBuilder();

  // Elevated desert rock citadel plinth
  b.addPlinth('masonry', 1.08, 0.08, -0.35, 0x8b6e49, 8);

  // Thick Octagonal Perimeter Rampart with centered +Z front gateway (rotY = -PI/8 centers +Z face!)
  b.addWallRing('masonry', 0.86, 0.86, 0.26, 0.14, 0.04, IS_OCHRE, {
    shape: 'octagon',
    gateFrontZ: true,
    rotY: -Math.PI / 8,
  });

  // 4 Heavy Perimeter Bastion Drum Towers on diagonals
  const drumAngles = [Math.PI * 0.25, Math.PI * 0.75, Math.PI * 1.25, Math.PI * 1.75];
  for (const ang of drumAngles) {
    const tx = Math.sin(ang) * 0.86;
    const tz = Math.cos(ang) * 0.86;
    b.addCylinder('masonry', tx, 0.04, tz, 0.145, 0.135, 0.40, 6, IS_SANDSTONE);
  }

  // Iron-Trimmed Fortified Gatehouse flanking +Z entrance
  b.addBox('masonry', -0.24, 0.04, 0.82, 0.18, 0.42, 0.20, IS_SANDSTONE);
  b.addBox('masonry', 0.24, 0.04, 0.82, 0.18, 0.42, 0.20, IS_SANDSTONE);
  b.addBox('trim', 0, 0.06, 0.86, 0.26, 0.20, 0.06, IS_IRON);

  // MASSIVE STEPPED INNER KASBAH CITADEL
  // Tier 1 stepped citadel mound
  b.addCylinder('masonry', 0, 0.06, -0.06, 0.58, 0.50, 0.22, 8, IS_PLINTH, Math.PI / 8);
  // Tier 2 main Kasbah fortress keep
  b.addBox('masonry', 0, 0.28, -0.06, 0.56, 0.30, 0.52, IS_OCHRE);

  // Crenellated Corner Turrets & Merlons crowning the Kasbah keep
  const keepTurrets: Array<[number, number]> = [
    [-0.26, -0.30],
    [0.26, -0.30],
    [-0.26, 0.18],
    [0.26, 0.18],
  ];
  for (const [kx, kz] of keepTurrets) {
    b.addBox('masonry', kx, 0.54, kz, 0.14, 0.14, 0.14, IS_SANDSTONE);
  }
  // Mid-wall crenellation merlons
  b.addBox('masonry', 0, 0.58, 0.18, 0.14, 0.07, 0.07, IS_SANDSTONE);
  b.addBox('masonry', 0, 0.58, -0.30, 0.14, 0.07, 0.07, IS_SANDSTONE);
  b.addBox('masonry', -0.26, 0.58, -0.06, 0.07, 0.07, 0.14, IS_SANDSTONE);
  b.addBox('masonry', 0.26, 0.58, -0.06, 0.07, 0.07, 0.14, IS_SANDSTONE);

  // Upper Citadel Watchtower, Clay-Domed Command Pavilion & War Banner
  b.addBox('masonry', 0, 0.58, -0.08, 0.26, 0.25, 0.26, IS_LIMESTONE);
  b.addBox('trim', 0, 0.83, -0.08, 0.28, 0.04, 0.28, IS_IRON);
  b.addDome('roof', 0, 0.87, -0.08, 0.12, 0.15, 6, IS_CLAY_DOME, 0.22);
  b.addCone('roof', -0.24, 0.46, 0.82, 0.11, 0.09, 6, IS_CLAY_DOME);
  b.addCone('roof', 0.24, 0.46, 0.82, 0.11, 0.09, 6, IS_CLAY_DOME);
  b.addBox('trim', 0.11, 0.87, -0.08, 0.025, 0.28, 0.025, IS_IRON);
  b.addBox('trim', 0.19, 1.00, -0.08, 0.15, 0.11, 0.02, IS_CRIMSON);

  // Fiery Watchfire Braziers (gatehouse bastions + keep)
  b.addBox('glow', -0.24, 0.55, 0.82, 0.08, 0.08, 0.08, GLOW_FIRE);
  b.addBox('glow', 0.24, 0.55, 0.82, 0.08, 0.08, 0.08, GLOW_FIRE);
  b.addBox('glow', -0.10, 0.87, -0.08, 0.08, 0.08, 0.08, GLOW_FIRE);
  b.addBox('glow', 0, 0.36, 0.21, 0.22, 0.08, 0.03, GLOW_FIRE);

  return b.build();
}

/**
 * 8. islamic_mena:commercial (布哈拉 / 大不里士 / 廷巴克图 / 设拉子)
 * Grand vaulted Caravanserai courtyard & multi-domed Bazaar, tall Kalyan-style central
 * brick minaret spire, dense warm mudbrick merchant quarters & glowing souk lanterns.
 */
function buildIslamicCommercial(): CityModelKit {
  const b = new CityKitBuilder();

  // Warm desert town plinth
  b.addPlinth('masonry', 1.06, 0.04, -0.35, 0x997850, 8);

  // Vaulted Caravanserai Courtyard Arcade Enclosure
  b.addBox('masonry', 0, 0.04, -0.44, 1.18, 0.22, 0.36, IS_SANDSTONE); // Rear main bazaar hall
  b.addBox('masonry', -0.58, 0.04, 0.08, 0.24, 0.19, 0.82, IS_MUDBRICK); // West arcade wing
  b.addBox('masonry', 0.58, 0.04, 0.08, 0.24, 0.19, 0.82, IS_MUDBRICK);  // East arcade wing
  b.addBox('masonry', -0.42, 0.04, 0.58, 0.38, 0.18, 0.18, IS_SANDSTONE); // Front left wing
  b.addBox('masonry', 0.42, 0.04, 0.58, 0.38, 0.18, 0.18, IS_SANDSTONE);  // Front right wing

  // Grand Arched Caravanserai Portal (+Z)
  b.addBox('masonry', 0, 0.04, 0.62, 0.42, 0.32, 0.18, IS_LIMESTONE);
  b.addBox('trim', 0, 0.34, 0.63, 0.44, 0.045, 0.19, IS_AZURE);
  b.addBox('glow', 0, 0.06, 0.72, 0.18, 0.18, 0.03, GLOW_PALACE);

  // MULTI-DOMED COVERED BAZAAR (5 sunlit sandstone/terracotta souk domes!)
  b.addDome('roof', 0, 0.26, -0.44, 0.24, 0.22, 8, IS_CLAY_DOME, 0);
  b.addDome('roof', -0.36, 0.26, -0.44, 0.16, 0.15, 6, IS_SANDSTONE, 0);
  b.addDome('roof', 0.36, 0.26, -0.44, 0.16, 0.15, 6, IS_SANDSTONE, 0);
  b.addDome('roof', -0.58, 0.23, 0.06, 0.14, 0.13, 6, IS_CLAY_DOME, 0);
  b.addDome('roof', 0.58, 0.23, 0.06, 0.14, 0.13, 6, IS_CLAY_DOME, 0);

  // TALL SLENDER CENTRAL BRICK MINARET SPIRE (Kalyan-style at x = -0.18, z = -0.06, rises to Y = 1.24!)
  const mx = -0.18;
  const mz = -0.04;
  b.addCylinder('masonry', mx, 0.04, mz, 0.13, 0.085, 0.88, 8, IS_MUDBRICK);
  b.addCylinder('trim', mx, 0.80, mz, 0.115, 0.115, 0.11, 8, IS_TURQUOISE);
  b.addCylinder('glow', mx, 0.91, mz, 0.082, 0.082, 0.11, 6, GLOW_PALACE);
  b.addCone('roof', mx, 1.02, mz, 0.095, 0.18, 6, IS_TURQUOISE);

  // Dense Mudbrick Merchant Quarters & Colorful Courtyard Spice Stalls
  b.addBox('masonry', 0.24, 0.04, 0.06, 0.26, 0.14, 0.26, IS_MUDBRICK);
  b.addBox('masonry', -0.52, 0.04, 0.72, 0.28, 0.13, 0.22, IS_MUDBRICK);
  b.addBox('masonry', 0.52, 0.04, 0.72, 0.28, 0.13, 0.22, IS_MUDBRICK);
  b.addBox('trim', 0.16, 0.04, 0.34, 0.18, 0.08, 0.14, IS_CRIMSON);
  b.addBox('trim', -0.18, 0.04, 0.36, 0.18, 0.08, 0.14, IS_SAFFRON);

  // Warm Courtyard Souk Lanterns
  b.addBox('glow', 0, 0.08, -0.25, 0.22, 0.09, 0.03, GLOW_PALACE);
  b.addBox('glow', 0.45, 0.08, 0.08, 0.03, 0.08, 0.18, GLOW_PALACE);

  return b.build();
}

/**
 * 9. islamic_mena:industrial (大马士革 / 伊斯法罕 / 摩苏尔 / 伊兹尼克)
 * Domed glass & Damascus-steel foundry halls, twin tall mudbrick smelting chimneys,
 * glowing forge hearths & vibrant dye-vat / textile workshop court.
 */
function buildIslamicIndustrial(): CityModelKit {
  const b = new CityKitBuilder();

  // Warm adobe-stone foundry plinth
  b.addPlinth('masonry', 1.05, 0.04, -0.35, 0x896c4a, 8);

  // TWIN TALL MUDBRICK SMELTING CHIMNEYS (rises to Y = 1.16 & Y = 1.00!)
  // Chimney 1 (main Damascus steel smelter)
  b.addBox('masonry', -0.34, 0.04, -0.28, 0.30, 0.22, 0.30, IS_MUDBRICK);
  b.addCylinder('masonry', -0.34, 0.26, -0.28, 0.125, 0.075, 0.88, 8, IS_MUDBRICK);
  b.addBox('trim', -0.34, 0.78, -0.28, 0.20, 0.045, 0.20, IS_IRON);
  b.addBox('glow', -0.34, 0.07, -0.12, 0.14, 0.11, 0.03, GLOW_EMBER);
  b.addBox('glow', -0.34, 1.13, -0.28, 0.11, 0.045, 0.11, GLOW_EMBER);

  // Chimney 2 (glass/ceramic smelter)
  b.addBox('masonry', 0.06, 0.04, -0.42, 0.26, 0.20, 0.26, IS_OCHRE);
  b.addCylinder('masonry', 0.06, 0.24, -0.42, 0.11, 0.068, 0.74, 8, IS_OCHRE);
  b.addBox('glow', 0.06, 0.07, -0.28, 0.12, 0.10, 0.03, GLOW_EMBER);
  b.addBox('glow', 0.06, 0.97, -0.42, 0.095, 0.04, 0.095, GLOW_EMBER);

  // 2 DOMED GLASS & METAL FOUNDRY HALLS
  // Hall 1 (East metalworks hall)
  b.addBox('masonry', 0.46, 0.04, -0.14, 0.42, 0.22, 0.44, IS_SANDSTONE);
  b.addDome('roof', 0.46, 0.26, -0.14, 0.21, 0.20, 6, IS_CLAY_DOME, 0);
  b.addBox('glow', 0.46, 0.07, 0.09, 0.18, 0.10, 0.03, GLOW_EMBER);

  // Hall 2 (West glass/tile kiln hall)
  b.addBox('masonry', -0.48, 0.04, 0.22, 0.38, 0.20, 0.38, IS_SANDSTONE);
  b.addDome('roof', -0.48, 0.24, 0.22, 0.19, 0.18, 6, IS_CLAY_DOME, 0);
  b.addBox('glow', -0.48, 0.07, 0.42, 0.16, 0.10, 0.03, GLOW_FIRE);

  // DYE-VAT & TEXTILE WORKSHOP COURT (iconic Fez / Isfahan / Damascus pigment vats!)
  b.addBox('masonry', 0.22, 0.04, 0.46, 0.62, 0.06, 0.44, IS_LIMESTONE);
  b.addBox('trim', 0.06, 0.10, 0.36, 0.16, 0.045, 0.14, IS_AZURE);
  b.addBox('trim', 0.32, 0.10, 0.36, 0.16, 0.045, 0.14, IS_SAFFRON);
  b.addBox('trim', 0.06, 0.10, 0.56, 0.16, 0.045, 0.14, IS_CRIMSON);
  b.addBox('trim', 0.32, 0.10, 0.56, 0.16, 0.045, 0.14, IS_TURQUOISE);

  // Workshop Shed & Stacked Ore / Clay Yard
  b.addBox('masonry', -0.22, 0.04, 0.62, 0.34, 0.15, 0.22, IS_MUDBRICK);
  b.addBox('masonry', 0.68, 0.04, 0.42, 0.22, 0.16, 0.36, IS_OCHRE);
  b.addBox('masonry', -0.06, 0.04, -0.78, 1.04, 0.14, 0.09, IS_OCHRE);
  b.addCone('masonry', -0.60, 0.04, 0.66, 0.12, 0.12, 6, IS_IRON);

  return b.build();
}

/**
 * 10. islamic_mena:port (亚历山大 / 霍尔木兹 / 亚丁 / 马斯喀特 / 突尼斯)
 * Sunlit limestone harbor wall + iconic 3-tier Pharos-style lighthouse with blazing
 * golden flame + arched waterfront warehouse quay + 2 lateen-sail Arab Dhow ships facing +Z.
 */
function buildIslamicPort(): CityModelKit {
  const b = new CityKitBuilder();

  // Sunlit coastal limestone plinth
  b.addPlinth('masonry', 1.00, 0.04, -0.35, 0x9b8869, 8);

  // Sunlit Limestone Harbor Wall wrapping back half (-Z)
  b.addBox('masonry', 0, 0.02, -0.82, 1.48, 0.22, 0.11, IS_LIMESTONE);
  b.addBox('masonry', -0.74, 0.02, -0.34, 0.11, 0.22, 1.06, IS_LIMESTONE);
  b.addBox('masonry', 0.74, 0.02, -0.34, 0.11, 0.22, 1.06, IS_LIMESTONE);
  // Corner bastion towers with crenellated caps
  b.addBox('masonry', -0.74, 0.02, -0.82, 0.22, 0.34, 0.22, IS_SANDSTONE);
  b.addBox('masonry', 0.74, 0.02, -0.82, 0.22, 0.34, 0.22, IS_SANDSTONE);
  b.addBox('trim', -0.74, 0.36, -0.82, 0.24, 0.04, 0.24, IS_TURQUOISE);
  b.addBox('trim', 0.74, 0.36, -0.82, 0.24, 0.04, 0.24, IS_TURQUOISE);

  // Waterfront Limestone Quay & Seaward Pharos Mole (sunk to -0.35!)
  b.addBox('masonry', 0, -0.35, 0.20, 1.54, 0.42, 0.34, IS_LIMESTONE);
  b.addBox('masonry', -0.60, -0.35, 0.56, 0.24, 0.42, 0.54, IS_SANDSTONE);
  b.addBox('masonry', 0.56, -0.35, 0.56, 0.18, 0.41, 0.50, IS_SANDSTONE);

  // ICONIC 3-TIERED PHAROS-STYLE LIGHTHOUSE (at x = -0.60, z = 0.68, rises to Y = 1.30!)
  const lx = -0.60;
  const lz = 0.68;
  // Tier 1: battered square limestone base
  b.addCylinder('masonry', lx, 0.05, lz, 0.22, 0.175, 0.40, 4, IS_LIMESTONE, Math.PI / 4);
  // Tier 2: octagonal shaft
  b.addCylinder('masonry', lx, 0.45, lz, 0.145, 0.125, 0.36, 8, IS_SANDSTONE);
  // Balcony gallery trim
  b.addCylinder('trim', lx, 0.79, lz, 0.155, 0.155, 0.055, 8, IS_TURQUOISE);
  // Tier 3: blazing golden beacon lantern chamber
  b.addCylinder('glow', lx, 0.845, lz, 0.11, 0.11, 0.22, 8, GLOW_BEACON);
  // Crowned turquoise cupola & golden finial
  b.addDome('roof', lx, 1.06, lz, 0.125, 0.16, 6, IS_TURQUOISE, 0.18);
  b.addCone('trim', lx, 1.22, lz, 0.028, 0.09, 4, IS_GOLD);

  // Arched Waterfront Warehouse Quay & Domed Harbor Mosque
  b.addBox('masonry', 0.08, 0.05, -0.24, 0.44, 0.22, 0.36, IS_LIMESTONE);
  b.addDome('roof', 0.08, 0.27, -0.24, 0.20, 0.20, 6, IS_TURQUOISE, 0);
  b.addBox('glow', 0.08, 0.08, -0.05, 0.24, 0.10, 0.03, GLOW_PALACE);

  b.addBox('masonry', -0.44, 0.05, -0.26, 0.28, 0.17, 0.38, IS_SANDSTONE);
  b.addGableRoof('roof', -0.44, 0.22, -0.26, 0.30, 0.09, 0.40, IS_CLAY_DOME, 0);

  b.addBox('masonry', 0.50, 0.05, -0.24, 0.26, 0.17, 0.40, IS_SANDSTONE);
  b.addGableRoof('roof', 0.50, 0.22, -0.24, 0.28, 0.09, 0.42, IS_CLAY_DOME, 0);
  b.addBox('glow', 0.50, 0.08, -0.03, 0.14, 0.09, 0.03, GLOW_PALACE);

  // 2 Graceful Lateen-Sail Arab Dhow Ships moored along +Z facing seaward!
  b.addShip(0.18, -0.02, 0.68, 0.29, 0.12, IS_DHOW_WOOD, IS_DHOW_SAIL, 'dhow');
  b.addShip(-0.16, -0.02, 0.92, 0.24, -0.24, IS_DHOW_WOOD, IS_DHOW_SAIL, 'dhow');

  return b.build();
}

// ============================================================================
// GLOBAL OTHER (`global_other`) — 5 Distinct 1400 AD Archetypes
// ============================================================================

/**
 * 11. global_other:capital (毗奢耶那伽罗 / 阿尤陀耶 / 吴哥 / 满者伯夷 / 特诺奇蒂特兰 / 库斯科)
 * Monumental 4-tier stepped stone temple-pyramid crowned by a gilded stupa-spire sanctuary
 * on a terraced stone ceremonial plaza with warm ceremonial braziers.
 */
function buildGlobalCapital(): CityModelKit {
  const b = new CityKitBuilder();

  // Wide monolithic square terraced stone plinth (corners cleanly inside selection ring)
  b.addPlinth('masonry', 1.22, 0.04, -0.35, GL_PLINTH, 4, Math.PI / 4);

  // Outer Ceremonial Stone Balustrade Wall with front (+Z) Gopuram Gateway
  b.addBox('masonry', 0, 0.04, -0.80, 1.64, 0.14, 0.09, GL_STONE_DARK);
  b.addBox('masonry', -0.80, 0.04, 0, 0.09, 0.14, 1.64, GL_STONE_DARK);
  b.addBox('masonry', 0.80, 0.04, 0, 0.09, 0.14, 1.64, GL_STONE_DARK);
  b.addBox('masonry', -0.52, 0.04, 0.80, 0.60, 0.14, 0.09, GL_STONE_DARK);
  b.addBox('masonry', 0.52, 0.04, 0.80, 0.60, 0.14, 0.09, GL_STONE_DARK);
  // Twin ceremonial front gateway pylons
  b.addBox('masonry', -0.22, 0.04, 0.80, 0.16, 0.26, 0.16, GL_STONE_WARM);
  b.addCone('roof', -0.22, 0.30, 0.80, 0.11, 0.12, 4, GL_GOLD, Math.PI / 4);
  b.addBox('masonry', 0.22, 0.04, 0.80, 0.16, 0.26, 0.16, GL_STONE_WARM);
  b.addCone('roof', 0.22, 0.30, 0.80, 0.11, 0.12, 4, GL_GOLD, Math.PI / 4);

  // MONUMENTAL 4-TIER STEPPED STONE TEMPLE-PYRAMID
  b.addBox('masonry', 0, 0.04, -0.06, 1.14, 0.14, 1.06, GL_STONE_WARM);
  b.addBox('masonry', 0, 0.18, -0.06, 0.88, 0.15, 0.82, GL_STONE_LIGHT);
  b.addBox('masonry', 0, 0.33, -0.06, 0.64, 0.15, 0.60, GL_STONE_WARM);
  b.addBox('masonry', 0, 0.48, -0.06, 0.44, 0.14, 0.42, GL_STONE_LIGHT);

  // Grand Axial Ceremonial Stairway descending +Z face
  b.addBox('masonry', 0, 0.04, 0.52, 0.24, 0.15, 0.22, GL_STONE_LIGHT);
  b.addBox('masonry', 0, 0.18, 0.38, 0.20, 0.16, 0.20, GL_STONE_WARM);
  b.addBox('masonry', 0, 0.33, 0.25, 0.18, 0.16, 0.18, GL_STONE_LIGHT);

  // GILDED STUPA-SPIRE PALACE SANCTUARY (crowning the summit to Y = 1.24!)
  b.addBox('masonry', 0, 0.62, -0.06, 0.30, 0.18, 0.28, GL_TERRACOTTA);
  b.addBox('trim', 0, 0.79, -0.06, 0.34, 0.04, 0.32, GL_JADE);
  b.addCylinder('roof', 0, 0.83, -0.06, 0.19, 0.11, 0.16, 8, GL_GOLD);
  b.addCone('roof', 0, 0.99, -0.06, 0.11, 0.26, 8, GL_GOLD);
  b.addBox('glow', 0, 0.64, 0.09, 0.12, 0.12, 0.03, GLOW_PALACE);

  // 4 Corner Lotus-Shrine Turrets on Tier 1 terrace
  const shrines: Array<[number, number]> = [
    [-0.45, -0.45],
    [0.45, -0.45],
    [-0.45, 0.34],
    [0.45, 0.34],
  ];
  for (const [sx, sz] of shrines) {
    b.addBox('masonry', sx, 0.18, sz, 0.16, 0.18, 0.16, GL_TERRACOTTA);
    b.addCone('roof', sx, 0.36, sz, 0.11, 0.16, 4, GL_GOLD, Math.PI / 4);
  }

  // 4 Warm Ceremonial Fire Braziers flanking staircase & plaza
  b.addBox('glow', -0.22, 0.20, 0.56, 0.08, 0.09, 0.08, GLOW_FIRE);
  b.addBox('glow', 0.22, 0.20, 0.56, 0.08, 0.09, 0.08, GLOW_FIRE);
  b.addBox('glow', -0.66, 0.18, 0.68, 0.08, 0.09, 0.08, GLOW_FIRE);
  b.addBox('glow', 0.66, 0.18, 0.68, 0.08, 0.09, 0.08, GLOW_FIRE);

  return b.build();
}

/**
 * 12. global_other:military (基多 / 蒲甘 / 康提 / 古尔伯加 / 拉利贝拉)
 * Terraced polygonal stone highland fortress & heavy bastion towers with battered
 * central citadel keep, crimson war standards & glowing highland watchfires.
 */
function buildGlobalMilitary(): CityModelKit {
  const b = new CityKitBuilder();

  // High rocky polygonal highland plinth
  b.addPlinth('masonry', 1.08, 0.08, -0.35, 0x59534b, 8);

  // Outer Polygonal Stone Rampart with centered +Z front gateway
  b.addWallRing('masonry', 0.86, 0.86, 0.25, 0.14, 0.04, GL_STONE_DARK, {
    shape: 'octagon',
    gateFrontZ: true,
    rotY: -Math.PI / 8,
  });

  // 4 Massive Battered Polygonal Corner Bastions
  const bastionAngles = [Math.PI * 0.25, Math.PI * 0.75, Math.PI * 1.25, Math.PI * 1.75];
  for (const ang of bastionAngles) {
    const bx = Math.sin(ang) * 0.86;
    const bz = Math.cos(ang) * 0.86;
    b.addCylinder('masonry', bx, 0.04, bz, 0.17, 0.135, 0.42, 6, GL_STONE_WARM);
  }

  // Twin Polygonal Front Gateway Towers (+Z)
  b.addBox('masonry', -0.23, 0.04, 0.82, 0.18, 0.38, 0.20, GL_STONE_WARM);
  b.addBox('masonry', 0.23, 0.04, 0.82, 0.18, 0.38, 0.20, GL_STONE_WARM);
  b.addBox('masonry', 0, 0.24, 0.82, 0.30, 0.14, 0.18, GL_STONE_DARK);

  // Elevated Inner Terraced Highland Stone Citadel
  b.addCylinder('masonry', 0, 0.06, -0.05, 0.58, 0.50, 0.22, 8, GL_STONE_WARM, Math.PI / 8);

  // Inner Citadel Curtain Parapet Walls
  b.addBox('masonry', 0, 0.26, -0.44, 0.64, 0.18, 0.10, GL_STONE_DARK);
  b.addBox('masonry', -0.44, 0.26, -0.05, 0.10, 0.18, 0.68, GL_STONE_DARK);
  b.addBox('masonry', 0.44, 0.26, -0.05, 0.10, 0.18, 0.68, GL_STONE_DARK);
  b.addBox('masonry', 0, 0.26, 0.34, 0.64, 0.18, 0.10, GL_STONE_DARK);

  // Central Battered Highland Fortress Keep (rises to Y = 0.94)
  b.addCylinder('masonry', 0, 0.26, -0.06, 0.34, 0.26, 0.34, 4, GL_STONE_LIGHT, Math.PI / 4);
  b.addBox('masonry', 0, 0.60, -0.06, 0.32, 0.22, 0.30, GL_TERRACOTTA);
  b.addGableRoof('roof', 0, 0.82, -0.06, 0.36, 0.14, 0.34, GL_TEAK, Math.PI / 2);

  // Heavy Stone Battlement Blocks crowning the inner bastion
  b.addBox('masonry', -0.42, 0.44, 0.32, 0.14, 0.10, 0.14, GL_STONE_LIGHT);
  b.addBox('masonry', 0.42, 0.44, 0.32, 0.14, 0.10, 0.14, GL_STONE_LIGHT);
  b.addBox('masonry', -0.42, 0.44, -0.42, 0.14, 0.10, 0.14, GL_STONE_LIGHT);
  b.addBox('masonry', 0.42, 0.44, -0.42, 0.14, 0.10, 0.14, GL_STONE_LIGHT);

  // Crimson Royal War Standards
  b.addBox('trim', -0.23, 0.42, 0.82, 0.025, 0.28, 0.025, GL_TEAK);
  b.addBox('trim', -0.15, 0.56, 0.82, 0.14, 0.11, 0.02, GL_CRIMSON);
  b.addBox('trim', 0.23, 0.42, 0.82, 0.025, 0.28, 0.025, GL_TEAK);
  b.addBox('trim', 0.31, 0.56, 0.82, 0.14, 0.11, 0.02, GL_CRIMSON);

  // Blazing Highland Watchfire Braziers
  b.addBox('glow', -0.42, 0.54, 0.32, 0.09, 0.09, 0.09, GLOW_FIRE);
  b.addBox('glow', 0.42, 0.54, 0.32, 0.09, 0.09, 0.09, GLOW_FIRE);
  b.addBox('glow', 0, 0.65, 0.10, 0.16, 0.08, 0.03, GLOW_FIRE);

  return b.build();
}

/**
 * 13. global_other:commercial (昌昌 / 玛雅潘 / 特斯科科 / 大津巴布韦 / 卡霍基亚)
 * Open stepped plaza market, slender gilded shrine stupa-spire & bustling terraced quarters
 * with vibrant market canopies & warm plaza torches.
 */
function buildGlobalCommercial(): CityModelKit {
  const b = new CityKitBuilder();

  // Terraced stone market plinth
  b.addPlinth('masonry', 1.06, 0.04, -0.35, GL_PLINTH, 8);

  // Wide Stepped Ceremonial Market Plaza
  b.addBox('masonry', 0, 0.04, 0.08, 1.38, 0.07, 1.24, GL_STONE_LIGHT);

  // ICONIC GILDED SHRINE SPIRE / MARKET STUPA (at x = -0.34, z = -0.26, rises to Y = 1.12!)
  const sx = -0.34;
  const sz = -0.26;
  b.addBox('masonry', sx, 0.11, sz, 0.46, 0.10, 0.46, GL_STONE_WARM);
  b.addBox('masonry', sx, 0.21, sz, 0.34, 0.09, 0.34, GL_STONE_LIGHT);
  b.addCylinder('masonry', sx, 0.30, sz, 0.18, 0.15, 0.22, 8, GL_TERRACOTTA);
  b.addDome('roof', sx, 0.52, sz, 0.175, 0.20, 8, GL_GOLD, 0);
  b.addCone('trim', sx, 0.71, sz, 0.072, 0.38, 6, GL_GOLD);

  // Terraced Merchant Guild Pavilion (x = 0.36, z = -0.30)
  b.addBox('masonry', 0.36, 0.11, -0.30, 0.50, 0.09, 0.38, GL_STONE_WARM);
  b.addBox('masonry', 0.36, 0.20, -0.30, 0.40, 0.18, 0.28, GL_TERRACOTTA);
  b.addGableRoof('roof', 0.36, 0.38, -0.30, 0.34, 0.13, 0.46, GL_TEAK, Math.PI / 2);
  b.addBox('trim', 0.36, 0.50, -0.30, 0.34, 0.035, 0.04, GL_GOLD);
  b.addBox('glow', 0.36, 0.23, -0.15, 0.20, 0.09, 0.03, GLOW_PALACE);

  // Bustling Terraced Merchant Houses flanking the open plaza
  b.addBox('masonry', -0.60, 0.11, 0.26, 0.26, 0.15, 0.42, GL_STONE_WARM);
  b.addGableRoof('roof', -0.60, 0.26, 0.26, 0.30, 0.09, 0.44, GL_TERRACOTTA, 0);

  b.addBox('masonry', 0.60, 0.11, 0.24, 0.26, 0.16, 0.44, GL_STONE_WARM);
  b.addGableRoof('roof', 0.60, 0.27, 0.24, 0.30, 0.09, 0.46, GL_TEAK, 0);

  b.addBox('masonry', -0.34, 0.11, 0.66, 0.36, 0.13, 0.22, GL_TERRACOTTA);
  b.addGableRoof('roof', -0.34, 0.24, 0.66, 0.24, 0.08, 0.38, GL_TEAK, Math.PI / 2);

  b.addBox('masonry', 0.36, 0.11, 0.64, 0.36, 0.14, 0.24, GL_STONE_WARM);
  b.addGableRoof('roof', 0.36, 0.25, 0.64, 0.26, 0.08, 0.38, GL_TERRACOTTA, Math.PI / 2);

  // Vibrant Market Canopies in Central Plaza
  b.addBox('trim', -0.10, 0.11, 0.24, 0.18, 0.09, 0.14, GL_CRIMSON);
  b.addBox('trim', 0.18, 0.11, 0.20, 0.18, 0.09, 0.14, GL_JADE);
  b.addBox('trim', 0.04, 0.11, 0.46, 0.20, 0.08, 0.14, GL_GOLD);

  // Warm Ceremonial Market Torches
  b.addBox('glow', -0.34, 0.34, -0.08, 0.10, 0.09, 0.03, GLOW_PALACE);
  b.addBox('glow', -0.45, 0.14, 0.26, 0.03, 0.08, 0.14, GLOW_PALACE);
  b.addBox('glow', 0.45, 0.14, 0.24, 0.03, 0.08, 0.16, GLOW_PALACE);

  return b.build();
}

/**
 * 14. global_other:industrial (贝宁城 / 坎奇普兰 / 达卡 / 索纳尔冈)
 * Terraced stone craft workshops, bronze-casting beehive kilns & central smelter chimney
 * with glowing furnace vents, molten bronze casting pit & textile sheds.
 */
function buildGlobalIndustrial(): CityModelKit {
  const b = new CityKitBuilder();

  // Stepped dark stone workshop plinth
  b.addPlinth('masonry', 1.05, 0.04, -0.35, GL_PLINTH, 8);

  // Elevated rear stone craft terrace
  b.addBox('masonry', 0, 0.04, -0.28, 1.32, 0.12, 0.66, GL_STONE_WARM);

  // CENTRAL TALL BRONZE-SMELTER STACK (x = -0.18, z = -0.30, rises to Y = 0.98!)
  b.addBox('masonry', -0.18, 0.16, -0.30, 0.30, 0.18, 0.30, GL_TERRACOTTA);
  b.addCylinder('masonry', -0.18, 0.34, -0.30, 0.13, 0.075, 0.62, 8, GL_TERRACOTTA);
  b.addBox('glow', -0.18, 0.18, -0.14, 0.14, 0.11, 0.03, GLOW_EMBER);
  b.addBox('glow', -0.18, 0.95, -0.30, 0.10, 0.045, 0.10, GLOW_EMBER);

  // 2 BEEHIVE BRONZE-CASTING & CERAMIC KILNS (glowing furnace vents!)
  // Kiln 1 (East terrace)
  b.addCylinder('masonry', 0.36, 0.16, -0.26, 0.20, 0.18, 0.16, 6, GL_TERRACOTTA);
  b.addDome('roof', 0.36, 0.32, -0.26, 0.185, 0.22, 6, GL_TERRACOTTA, 0);
  b.addBox('glow', 0.36, 0.19, -0.07, 0.12, 0.10, 0.03, GLOW_EMBER);

  // Kiln 2 (West foundry yard)
  b.addCylinder('masonry', -0.54, 0.04, 0.08, 0.19, 0.17, 0.18, 6, GL_TERRACOTTA);
  b.addDome('roof', -0.54, 0.22, 0.08, 0.175, 0.20, 6, GL_TERRACOTTA, 0);
  b.addBox('glow', -0.54, 0.07, 0.26, 0.12, 0.10, 0.03, GLOW_EMBER);

  // Terraced Stone & Teakwood Craft / Silk-Weaving Workshops
  b.addBox('masonry', -0.36, 0.04, 0.54, 0.44, 0.15, 0.24, GL_STONE_LIGHT);
  b.addGableRoof('roof', -0.36, 0.19, 0.54, 0.28, 0.10, 0.48, GL_TEAK, Math.PI / 2);

  b.addBox('masonry', 0.54, 0.04, 0.32, 0.26, 0.16, 0.44, GL_STONE_WARM);
  b.addGableRoof('roof', 0.54, 0.20, 0.32, 0.30, 0.10, 0.48, GL_TEAK, 0);
  b.addBox('glow', 0.40, 0.08, 0.32, 0.03, 0.08, 0.16, GLOW_FIRE);

  // Molten Bronze Casting Pit & Gleaming Bronze/Ore Yard
  b.addBox('glow', 0.10, 0.06, 0.36, 0.24, 0.04, 0.18, GLOW_EMBER);
  b.addBox('trim', 0.16, 0.04, 0.62, 0.20, 0.09, 0.14, GL_BRONZE);
  b.addBox('trim', -0.06, 0.04, 0.64, 0.14, 0.08, 0.12, GL_GOLD);
  b.addCone('masonry', -0.64, 0.04, 0.56, 0.13, 0.13, 6, GL_STONE_DARK);

  // Low rear retaining wall
  b.addBox('masonry', 0, 0.16, -0.58, 1.24, 0.12, 0.08, GL_STONE_DARK);

  return b.build();
}

/**
 * 15. global_other:port (马六甲 / 卡利卡特 / 果阿 / 基尔瓦 / 淡马锡 / 巨港)
 * Stone seawall & wooden pile jetties striding seaward (+Z), coastal watchtower beacon,
 * pitched teakwood spice warehouses & moored trading junk + lateen spice proa/dhow.
 */
function buildGlobalPort(): CityModelKit {
  const b = new CityKitBuilder();

  // Coastal stone plinth
  b.addPlinth('masonry', 1.00, 0.04, -0.35, GL_PLINTH, 8);

  // Coastal Stone Seawall along harbor front & low rear stone stockade
  b.addBox('masonry', 0, -0.35, 0.14, 1.56, 0.43, 0.26, GL_STONE_WARM);
  b.addBox('masonry', 0, 0.04, -0.80, 1.36, 0.16, 0.10, GL_STONE_DARK);
  b.addBox('masonry', 0.72, 0.04, -0.34, 0.10, 0.16, 0.96, GL_STONE_DARK);

  // WOODEN PILE JETTIES (高脚木栈桥 striding seaward along +Z, pilings sunk to -0.35!)
  // Left spice jetty
  b.addBox('masonry', -0.38, 0.02, 0.54, 0.18, 0.06, 0.62, GL_TEAK);
  b.addBox('masonry', -0.38, -0.35, 0.42, 0.12, 0.37, 0.08, 0x5c3f24);
  b.addBox('masonry', -0.38, -0.35, 0.74, 0.12, 0.37, 0.08, 0x5c3f24);

  // Right trading jetty
  b.addBox('masonry', 0.46, 0.02, 0.50, 0.18, 0.06, 0.56, GL_TEAK);
  b.addBox('masonry', 0.46, -0.35, 0.40, 0.12, 0.37, 0.08, 0x5c3f24);
  b.addBox('masonry', 0.46, -0.35, 0.68, 0.12, 0.37, 0.08, 0x5c3f24);

  // Central cross-landing wharf
  b.addBox('masonry', 0.04, -0.35, 0.34, 0.68, 0.41, 0.16, GL_TEAK);

  // COASTAL WATCHTOWER BEACON (at x = -0.60, z = 0.26, rises to Y = 1.14!)
  const bx = -0.60;
  const bz = 0.26;
  b.addCylinder('masonry', bx, 0.04, bz, 0.18, 0.145, 0.48, 6, GL_STONE_LIGHT);
  b.addBox('masonry', bx, 0.52, bz, 0.24, 0.18, 0.24, GL_TERRACOTTA);
  b.addBox('glow', bx, 0.70, bz, 0.17, 0.16, 0.17, GLOW_BEACON);
  // Twin-tiered tropical pyramidal spire roof
  b.addCone('roof', bx, 0.85, bz, 0.22, 0.14, 4, GL_TEAK, Math.PI / 4);
  b.addCone('roof', bx, 0.96, bz, 0.13, 0.14, 4, GL_GOLD, Math.PI / 4);
  b.addCone('trim', bx, 1.09, bz, 0.03, 0.08, 4, GL_GOLD, Math.PI / 4);

  // Sultan's Harbor Pavilion & Teakwood Spice Warehouses
  b.addBox('masonry', 0.06, 0.05, -0.26, 0.42, 0.18, 0.30, GL_TERRACOTTA);
  b.addGableRoof('roof', 0.06, 0.23, -0.26, 0.36, 0.12, 0.48, GL_TEAK, Math.PI / 2);
  b.addGableRoof('roof', 0.06, 0.32, -0.26, 0.22, 0.10, 0.32, GL_GOLD, Math.PI / 2);
  b.addBox('trim', 0.06, 0.41, -0.26, 0.24, 0.035, 0.04, GL_GOLD);
  b.addBox('glow', 0.06, 0.08, -0.10, 0.20, 0.09, 0.03, GLOW_PALACE);

  // Waterfront Spice Warehouses
  b.addBox('masonry', -0.44, 0.05, -0.34, 0.28, 0.15, 0.36, GL_STONE_WARM);
  b.addGableRoof('roof', -0.44, 0.20, -0.34, 0.32, 0.11, 0.40, GL_TEAK, 0);

  b.addBox('masonry', 0.48, 0.05, -0.26, 0.28, 0.15, 0.42, GL_STONE_WARM);
  b.addGableRoof('roof', 0.48, 0.20, -0.26, 0.32, 0.11, 0.46, GL_TERRACOTTA, 0);

  // Moored Trading Junk & Spice Proa / Dhow facing seaward (+Z)!
  b.addShip(0.04, -0.02, 0.78, 0.27, 0.12, GL_TEAK, EA_SAIL_IVORY, 'junk');
  b.addShip(0.46, -0.02, 0.94, 0.24, -0.24, IS_DHOW_WOOD, IS_DHOW_SAIL, 'dhow');

  return b.build();
}

// ============================================================================
// Public Export — All 15 East Asian, Islamic/MENA & Global 1400 AD City Kits
// ============================================================================

export function buildEastAndIslamicCityKits(): Partial<Record<CityKitKey, CityModelKit>> {
  return {
    'east_asian:capital': buildEastAsianCapital(),
    'east_asian:military': buildEastAsianMilitary(),
    'east_asian:commercial': buildEastAsianCommercial(),
    'east_asian:industrial': buildEastAsianIndustrial(),
    'east_asian:port': buildEastAsianPort(),

    'islamic_mena:capital': buildIslamicCapital(),
    'islamic_mena:military': buildIslamicMilitary(),
    'islamic_mena:commercial': buildIslamicCommercial(),
    'islamic_mena:industrial': buildIslamicIndustrial(),
    'islamic_mena:port': buildIslamicPort(),

    'global_other:capital': buildGlobalCapital(),
    'global_other:military': buildGlobalMilitary(),
    'global_other:commercial': buildGlobalCommercial(),
    'global_other:industrial': buildGlobalIndustrial(),
    'global_other:port': buildGlobalPort(),
  };
}
