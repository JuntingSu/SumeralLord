// 运行时地形目录：把内置地形属性与地图引用的自定义地形逻辑统一成一套行为查询。
// 自定义地形以素材版本为单位，地图只存 terrain_refs；对局开始时解析为 terrain_defs。
import type { BuiltinTerrainKind, TerrainInactivityKind, TerrainLogic } from './assets.js';
import { TERRAIN, type MapFullData } from './types.js';
import { TERRAIN_PROPS, type Connectivity } from './game/constants.js';
import type { BoardGeometry } from './game/coord.js';
import { neighborsOf } from './game/coord.js';
import { axialOf, hexDistance } from './game/distance.js';

/** 对局运行时解析后的地形定义（不写入地图文件） */
export interface TerrainRuntimeDef {
  slot: number;
  asset_id: string;
  version: number;
  name: string;
  author: string;
  logic: TerrainLogic;
  textureUrl: string | null;
  previewUrl: string | null;
}

/** 地形是否带触发规则（v4 组件规则） */
export function hasTerrainRules(defs: readonly TerrainRuntimeDef[] | undefined): boolean {
  return defs?.some((def) => def.logic.rules.length > 0) ?? false;
}

/** 带运行时地形解析结果的地图（服务端下发/前端 initState 使用） */
export type MapWithTerrain = MapFullData & { terrain_defs?: TerrainRuntimeDef[] };

/** 统一地形行为：内置与自定义都通过该结构查询 */
export interface TerrainBehavior {
  terrain: number;
  name: string;
  connectivity: Connectivity;
  isStronghold: boolean;
  counter: number;
  /** null = 使用 reach_in/reach_out（自定义地形） */
  moveDistance: number | null;
  /** 目标地形允许从哪些相对位置进入（源相对目标） */
  reachIn: ReadonlySet<string> | null;
  /** 站在源地形上可走向哪些相对位置（目标相对源） */
  reachOut: ReadonlySet<string> | null;
  /** 进入失活的前缀地形（T-进入失活）；null = 无 */
  enterInactivity: TerrainInactivityKind | null;
  /** 接触失活的前缀地形（T-接触失活）；null = 无 */
  contactInactivity: TerrainInactivityKind | null;
  /** 失活判定时等同的基础地形；出发格与到达格都使用 */
  like: BuiltinTerrainKind | null;
  color: string | null;
  transparent: boolean;
  custom: boolean;
}

const BUILTIN_KIND: Record<number, BuiltinTerrainKind> = {
  [TERRAIN.PLAIN]: 'plain',
  [TERRAIN.CITY]: 'city',
  [TERRAIN.OCEAN]: 'ocean',
  [TERRAIN.MOUNTAIN]: 'mountain',
  [TERRAIN.VOID]: 'void',
};

/** 内置地形的失活前缀（与规则 v2 §3 对齐） */
const BUILTIN_ENTER_INACTIVITY: Record<number, TerrainInactivityKind | null> = {
  [TERRAIN.PLAIN]: 'ocean',
  [TERRAIN.CITY]: 'ocean',
  [TERRAIN.OCEAN]: null,
  [TERRAIN.MOUNTAIN]: null,
  [TERRAIN.VOID]: null,
};

const BUILTIN_CONTACT_INACTIVITY: Record<number, TerrainInactivityKind | null> = {
  [TERRAIN.PLAIN]: null,
  [TERRAIN.CITY]: 'any',
  [TERRAIN.OCEAN]: null,
  [TERRAIN.MOUNTAIN]: null,
  [TERRAIN.VOID]: null,
};

const BUILTIN_BEHAVIORS: Record<number, TerrainBehavior> = {};
for (const key of Object.keys(TERRAIN_PROPS)) {
  const terrain = Number(key);
  const props = TERRAIN_PROPS[terrain];
  BUILTIN_BEHAVIORS[terrain] = {
    terrain,
    name: props.name,
    connectivity: props.connectivity,
    isStronghold: props.isStronghold,
    counter: props.counter,
    moveDistance: props.moveDistance,
    reachIn: null,
    reachOut: null,
    enterInactivity: BUILTIN_ENTER_INACTIVITY[terrain] ?? null,
    contactInactivity: BUILTIN_CONTACT_INACTIVITY[terrain] ?? null,
    like: null,
    color: null,
    transparent: terrain === TERRAIN.VOID,
    custom: false,
  };
}

export function builtinTerrainKind(terrain: number): BuiltinTerrainKind | null {
  return BUILTIN_KIND[terrain] ?? null;
}

function offsetKey(dq: number, dr: number): string {
  return `${dq},${dr}`;
}

function offsetSet(offsets: readonly { dq: number; dr: number }[] | undefined): ReadonlySet<string> {
  const set = new Set<string>();
  for (const offset of offsets ?? []) set.add(offsetKey(offset.dq, offset.dr));
  return set;
}

function behaviorFromDef(def: TerrainRuntimeDef): TerrainBehavior {
  const logic = def.logic;
  return {
    terrain: def.slot,
    name: def.name,
    connectivity: logic.connectivity,
    isStronghold: logic.is_stronghold,
    counter: logic.counter,
    moveDistance: null,
    reachIn: offsetSet(logic.reach_in),
    reachOut: offsetSet(logic.reach_out),
    enterInactivity: logic.inactivity.enter,
    contactInactivity: logic.inactivity.contact,
    like: logic.like,
    color: logic.style.color,
    transparent: logic.style.transparent,
    custom: true,
  };
}

export class TerrainCatalog {
  private readonly behaviors = new Map<number, TerrainBehavior>();

  constructor(defs: readonly TerrainRuntimeDef[] = []) {
    for (const def of defs) {
      this.behaviors.set(def.slot, behaviorFromDef(def));
    }
  }

  static fromMap(map: MapWithTerrain): TerrainCatalog {
    return new TerrainCatalog(map.terrain_defs ?? []);
  }

  behaviorOf(terrain: number): TerrainBehavior | undefined {
    return this.behaviors.get(terrain) ?? BUILTIN_BEHAVIORS[terrain];
  }

  isCustom(terrain: number): boolean {
    return this.behaviors.has(terrain);
  }

  isFullBreak(terrain: number): boolean {
    return this.behaviorOf(terrain)?.connectivity === 'FULL_BREAK';
  }

  isHalf(terrain: number): boolean {
    return this.behaviorOf(terrain)?.connectivity === 'HALF';
  }

  isFullLink(terrain: number): boolean {
    return this.behaviorOf(terrain)?.connectivity === 'FULL_LINK';
  }

  isStronghold(terrain: number): boolean {
    return this.behaviorOf(terrain)?.isStronghold === true;
  }

  counterOf(terrain: number): number {
    return this.behaviorOf(terrain)?.counter ?? 0;
  }

  nameOf(terrain: number): string {
    return this.behaviorOf(terrain)?.name ?? String(terrain);
  }

  /**
   * 地形在失活判定中的有效基础地形：内置地形用自身，自定义地形用 like。
   * 出发格与到达格共用该口径。
   */
  kindOf(terrain: number): BuiltinTerrainKind | null {
    const behavior = this.behaviorOf(terrain);
    if (!behavior) return null;
    if (behavior.custom) return behavior.like;
    return builtinTerrainKind(terrain);
  }

  /** 保留旧名：出发地形的有效基础地形。 */
  sourceKind(terrain: number): BuiltinTerrainKind | null {
    return this.kindOf(terrain);
  }

  /**
   * 目标地形的失活前缀是否匹配出发/到达地形（T 为空时 any 仍触发）。
   * like 对出发格与到达格都生效。
   */
  matchesInactivityFrom(
    kind: TerrainInactivityKind | null,
    sourceTerrain: number,
    targetTerrain?: number,
  ): boolean {
    if (kind === null) return false;
    if (kind === 'any') return true;
    if (this.kindOf(sourceTerrain) === kind) return true;
    return targetTerrain !== undefined && this.kindOf(targetTerrain) === kind;
  }

  /** 从源地块出发能否到达目标地块（移动/进攻共用） */
  canReach(
    fromIndex: number,
    toIndex: number,
    terrainAt: (index: number) => number,
    geo: BoardGeometry,
  ): boolean {
    if (fromIndex === toIndex) return false;
    const fromTerrain = terrainAt(fromIndex);
    const toTerrain = terrainAt(toIndex);
    const fromBehavior = this.behaviorOf(fromTerrain);
    const toBehavior = this.behaviorOf(toTerrain);
    if (!fromBehavior || !toBehavior) return false;
    // 全断目标不可存在兵、不可通过（与内置山地/虚空一致）
    if (toBehavior.connectivity === 'FULL_BREAK') return false;

    const fromAxial = axialOf(fromIndex, geo);
    const toAxial = axialOf(toIndex, geo);
    const dqOut = toAxial.q - fromAxial.q;
    const drOut = toAxial.r - fromAxial.r;
    const dqIn = fromAxial.q - toAxial.q;
    const drIn = fromAxial.r - toAxial.r;

    const contains = (set: ReadonlySet<string> | null, dq: number, dr: number): boolean => {
      if (!set) return false;
      if (set.has(offsetKey(dq, dr))) return true;
      if (geo.cylindrical && geo.columns > 0) {
        // 水平环绕一周 = q ± columns；reach 集合按轴向存储，需要检查等价表示
        if (set.has(offsetKey(dq + geo.columns, dr))) return true;
        if (set.has(offsetKey(dq - geo.columns, dr))) return true;
      }
      return false;
    };

    const fromCustom = fromBehavior.custom;
    const toCustom = toBehavior.custom;
    if (fromCustom && contains(fromBehavior.reachOut, dqOut, drOut)) return true;
    if (toCustom && contains(toBehavior.reachIn, dqIn, drIn)) return true;
    if (!fromCustom && !toCustom) {
      return hexDistance(fromIndex, toIndex, geo) <= (toBehavior.moveDistance ?? 0);
    }
    return false;
  }

  /**
   * 从源地块可见的所有地块（迷雾/高亮用，不复用移动可达判定）。
   * 标准六邻始终可见（含全断山地），自定义 reach 额外扩展视野。
   */
  visibleTiles(
    fromIndex: number,
    terrainAt: (index: number) => number,
    geo: BoardGeometry,
  ): number[] {
    const out = new Set<number>(neighborsOf(fromIndex, geo));
    const fromBehavior = this.behaviorOf(terrainAt(fromIndex));
    if (!fromBehavior) return [...out];
    const fromAxial = axialOf(fromIndex, geo);
    const contains = (set: ReadonlySet<string> | null, dq: number, dr: number): boolean => {
      if (!set) return false;
      if (set.has(offsetKey(dq, dr))) return true;
      if (geo.cylindrical && geo.columns > 0) {
        if (set.has(offsetKey(dq + geo.columns, dr))) return true;
        if (set.has(offsetKey(dq - geo.columns, dr))) return true;
      }
      return false;
    };
    const total = geo.rows * geo.columns;
    for (let i = 0; i < total; i += 1) {
      if (i === fromIndex) continue;
      const toBehavior = this.behaviorOf(terrainAt(i));
      if (!toBehavior) continue;
      const toAxial = axialOf(i, geo);
      const dqOut = toAxial.q - fromAxial.q;
      const drOut = toAxial.r - fromAxial.r;
      const dqIn = fromAxial.q - toAxial.q;
      const drIn = fromAxial.r - toAxial.r;
      if (fromBehavior.custom && contains(fromBehavior.reachOut, dqOut, drOut)) {
        out.add(i);
      } else if (toBehavior.custom && contains(toBehavior.reachIn, dqIn, drIn)) {
        out.add(i);
      }
    }
    return [...out];
  }

  /**
   * 从源地块可到达的所有地块（AI/高亮用）。
   * 自定义地形允许跳跃，因此不能只枚举六邻；地图规模 ≤64×64，按全盘过滤。
   */
  reachableTiles(
    fromIndex: number,
    terrainAt: (index: number) => number,
    geo: BoardGeometry,
  ): number[] {
    const out: number[] = [];
    const total = geo.rows * geo.columns;
    for (let i = 0; i < total; i += 1) {
      if (this.canReach(fromIndex, i, terrainAt, geo)) out.push(i);
    }
    return out;
  }
}
