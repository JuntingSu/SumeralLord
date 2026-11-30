// ADD_POINT 阶段：提取、特征、标签。
// 规则权威仍是 @dl/shared 的 applyIntent；本文件只做只读回放与观测构造。
import {
  applyIntent,
  hexDistance,
  initState,
  isNeutralOwner,
  isStrongholdTerrain,
  neighborsOf,
  TERRAIN,
} from '@dl/shared';
import type { BoardGeometry, GameState, PlayerIntent } from '@dl/shared';
import { parseLogText } from '../../il-ppo/env/env.js';
import type { ParsedLogData, ReplayIntent } from '../../il-ppo/env/env.js';

// ---------- 类型 ----------

export type AddPointIntent = Extract<PlayerIntent, { intentType: 'ADD_POINT' | 'SWITCH_PHASE' }>;

export interface TargetInfo {
  tile: number;
  strength: number;
  isStronghold: boolean;
  coastal: boolean;
  openness: boolean;
  neighborCount: number;
  adjacentHostiles: number;
  adjacentHostilePower: number;
  adjacentHostileMaxStrength: number;
  adjacentEmptyPassable: number;
  adjacentFriendly: number;
  /** max(0, 邻接敌方进攻力之和 − 兵力 + 1)：补到“打不动”所需点数 */
  defenseDeficit: number;
  /** max(0, 邻接敌方最大兵力 − (进攻力) + 1)：补到“能打出”所需点数 */
  attackThreshold: number;
  nearestHostile: number;
  nearestEnemyStronghold: number;
  nearestOwnStronghold: number;
  threatened: boolean;
  frontline: boolean;
  strongholdThreatened: boolean;
}

export interface AddPointPhaseContext {
  state: GameState;
  seat: number;
  geo: BoardGeometry;
  points: number;
  targets: number[];
  targetInfo: TargetInfo[];
  hostileTiles: number[];
  enemySeats: number[];
  enemySoldiers: number;
  enemyStrength: number;
  enemyLinked: number;
  enemyStrongholds: number[];
  ownStrongholds: number[];
  ownSoldiers: number;
  ownStrength: number;
  ownLinked: number;
  emptyTiles: number;
  totalTiles: number;
  minSeat: number;
}

export interface AddPointPhaseExample {
  gameId: string;
  mapId: string;
  phaseIndex: number;
  seat: number;
  turn: number;
  pointsAtStart: number;
  startState: GameState;
  endState: GameState;
  targetTiles: number[];
  amounts: number[];
  rawIntents: AddPointIntent[];
  leftover: number;
  complete: boolean;
  value: number | null;
  rejected?: { intentIndex: number; reason: string; intent: PlayerIntent };
}

// ---------- 金额档位（0 表示不加） ----------

export const AMOUNT_BINS = [
  0, 1, 2, 3, 4, 5, 6, 8, 10, 12, 16, 20, 24, 32, 40, 48, 64, 96, 128,
] as const;
export const AMOUNT_BIN_COUNT = AMOUNT_BINS.length;

const r3 = (value: number): number => Math.round(value * 1000) / 1000;
const clamp01 = (value: number): number => Math.max(0, Math.min(1, value));

function sameTeam(state: GameState, a: number, b: number): boolean {
  if (isNeutralOwner(a) || isNeutralOwner(b)) return false;
  const fa = state.forces.find((force) => force.seat === a);
  const fb = state.forces.find((force) => force.seat === b);
  return !!fa && !!fb && fa.team === fb.team;
}

function powerOf(soldier: { isLinked: boolean; strength: number }): number {
  return soldier.isLinked ? soldier.strength - 1 : soldier.strength;
}

function isOpenTerrain(terrain: number): boolean {
  return terrain === TERRAIN.PLAIN || terrain === TERRAIN.CITY;
}

// ---------- 阶段上下文 / 特征 ----------

export function buildAddPointContext(state: GameState, seat: number): AddPointPhaseContext {
  const geo: BoardGeometry = { rows: state.rows, columns: state.columns, cylindrical: state.cylindrical };
  const targets: number[] = [];
  const ownStrongholds: number[] = [];
  const enemyStrongholds: number[] = [];
  const hostileTiles: number[] = [];
  const enemySeats = state.forces
    .filter((force) => force.exists && force.alive && force.seat !== seat)
    .map((force) => force.seat);

  let ownSoldiers = 0;
  let ownStrength = 0;
  let ownLinked = 0;
  let enemySoldiers = 0;
  let enemyStrength = 0;
  let enemyLinked = 0;
  let emptyTiles = 0;

  for (let i = 0; i < state.tiles.length; i++) {
    const tile = state.tiles[i];
    const soldier = tile.soldier;
    if (!soldier) {
      emptyTiles++;
      continue;
    }
    const own = soldier.owner === seat;
    const enemy = enemySeats.includes(soldier.owner);
    if (own) {
      ownSoldiers++;
      ownStrength += soldier.strength;
      if (soldier.isLinked) {
        ownLinked++;
        targets.push(i);
        if (isStrongholdTerrain(tile.terrain)) ownStrongholds.push(i);
      }
    } else {
      hostileTiles.push(i);
      if (enemy) {
        enemySoldiers++;
        enemyStrength += soldier.strength;
        if (soldier.isLinked) enemyLinked++;
        if (isStrongholdTerrain(tile.terrain)) enemyStrongholds.push(i);
      }
    }
  }

  const force = state.forces.find((item) => item.seat === seat);
  const points = force?.points ?? 0;
  const minSeat = state.forces.filter((item) => item.exists).map((item) => item.seat).sort((a, b) => a - b)[0] ?? seat;

  const targetInfo: TargetInfo[] = targets.map((tile) => {
    const soldier = state.tiles[tile].soldier!;
    const neighbors = neighborsOf(tile, geo);
    let adjacentHostiles = 0;
    let adjacentHostilePower = 0;
    let adjacentHostileMaxStrength = 0;
    let adjacentEmptyPassable = 0;
    let adjacentFriendly = 0;
    let openness = false;
    let coastal = false;
    for (const n of neighbors) {
      const terrain = state.tiles[n].terrain;
      if (terrain === TERRAIN.OCEAN) coastal = true;
      const other = state.tiles[n].soldier;
      if (!other) {
        if (isOpenTerrain(terrain)) {
          adjacentEmptyPassable++;
          openness = true;
        }
        continue;
      }
      if (sameTeam(state, seat, other.owner)) {
        adjacentFriendly++;
        continue;
      }
      adjacentHostiles++;
      adjacentHostilePower += powerOf(other);
      adjacentHostileMaxStrength = Math.max(adjacentHostileMaxStrength, other.strength);
      if (isOpenTerrain(terrain)) openness = true;
    }
    let nearestHostile = 99;
    for (const hostile of hostileTiles) {
      const d = hexDistance(tile, hostile, geo);
      if (d < nearestHostile) nearestHostile = d;
    }
    let nearestEnemyStronghold = 99;
    for (const stronghold of enemyStrongholds) {
      const d = hexDistance(tile, stronghold, geo);
      if (d < nearestEnemyStronghold) nearestEnemyStronghold = d;
    }
    let nearestOwnStronghold = 99;
    for (const stronghold of ownStrongholds) {
      const d = hexDistance(tile, stronghold, geo);
      if (d < nearestOwnStronghold) nearestOwnStronghold = d;
    }
    const defenseDeficit = Math.max(0, adjacentHostilePower - soldier.strength + 1);
    const attackThreshold = Math.max(0, adjacentHostileMaxStrength - powerOf(soldier) + 1);
    const isStronghold = isStrongholdTerrain(state.tiles[tile].terrain);
    return {
      tile,
      strength: soldier.strength,
      isStronghold,
      coastal,
      openness,
      neighborCount: neighbors.length,
      adjacentHostiles,
      adjacentHostilePower,
      adjacentHostileMaxStrength,
      adjacentEmptyPassable,
      adjacentFriendly,
      defenseDeficit,
      attackThreshold,
      nearestHostile,
      nearestEnemyStronghold,
      nearestOwnStronghold,
      threatened: defenseDeficit > 0,
      frontline: nearestHostile <= 2,
      strongholdThreatened: isStronghold && defenseDeficit > 0,
    };
  });

  return {
    state,
    seat,
    geo,
    points,
    targets,
    targetInfo,
    hostileTiles,
    enemySeats,
    enemySoldiers,
    enemyStrength,
    enemyLinked,
    enemyStrongholds,
    ownStrongholds,
    ownSoldiers,
    ownStrength,
    ownLinked,
    emptyTiles,
    totalTiles: state.tiles.length,
    minSeat,
  };
}

/** 阶段级特征：只依赖加点入口局面，不含目标顺序。 */
export function addPointStateFeatures(ctx: AddPointPhaseContext): number[] {
  const { state, seat, points, targets, targetInfo } = ctx;
  const threatened = targetInfo.filter((info) => info.threatened).length;
  const strongholdThreatened = targetInfo.filter((info) => info.strongholdThreatened).length;
  const sumAdjacentPower = targetInfo.reduce((sum, info) => sum + info.adjacentHostilePower, 0);
  const maxAdjacentPower = targetInfo.reduce((sum, info) => Math.max(sum, info.adjacentHostilePower), 0);
  const minTargetStrength = targetInfo.reduce((min, info) => Math.min(min, info.strength), 999);
  const maxTargetStrength = targetInfo.reduce((max, info) => Math.max(max, info.strength), 0);
  const nearestHostile = targetInfo.reduce((min, info) => Math.min(min, info.nearestHostile), 99);
  const nearestEnemyStronghold = targetInfo.reduce((min, info) => Math.min(min, info.nearestEnemyStronghold), 99);
  return [
    r3(state.rows / 32),
    r3(state.columns / 32),
    state.cylindrical ? 1 : 0,
    r3(Math.min(1, state.turn / 60)),
    state.currentSeat === seat ? 1 : 0,
    state.currentSeat === ctx.minSeat ? 1 : 0,
    r3(Math.min(1, points / 128)),
    r3(Math.min(1, points / Math.max(1, targets.length) / 16)),
    r3(Math.min(1, targets.length / 100)),
    r3(Math.min(1, ctx.ownSoldiers / 100)),
    r3(Math.min(1, ctx.ownStrength / 400)),
    r3(Math.min(1, ctx.ownLinked / 100)),
    r3(Math.min(1, ctx.ownStrongholds.length / 20)),
    r3(Math.min(1, ctx.enemySoldiers / 100)),
    r3(Math.min(1, ctx.enemyStrength / 400)),
    r3(Math.min(1, ctx.enemyLinked / 100)),
    r3(Math.min(1, ctx.enemyStrongholds.length / 20)),
    r3(ctx.emptyTiles / Math.max(1, ctx.totalTiles)),
    r3(Math.min(1, threatened / 50)),
    r3(Math.min(1, strongholdThreatened / 20)),
    r3(Math.min(1, sumAdjacentPower / 200)),
    r3(Math.min(1, maxAdjacentPower / 100)),
    r3(Math.min(1, nearestHostile / 20)),
    r3(Math.min(1, nearestEnemyStronghold / 20)),
    r3(Math.min(1, minTargetStrength / 100)),
    r3(Math.min(1, maxTargetStrength / 100)),
    r3(Math.min(1, ctx.ownStrongholds.length / Math.max(1, targets.length + 1))),
    r3(Math.min(1, ctx.enemySeats.length / 8)),
    r3(Math.min(1, state.turn / 16)),
    r3(Math.min(1, points / Math.max(1, targets.length + 1) / 8)),
    1, // phase = ADD_POINT
  ];
}

/** 目标级特征：每兵一行，顺序 = ctx.targets 顺序。 */
export function addPointTargetFeatures(ctx: AddPointPhaseContext, info: TargetInfo): number[] {
  const { state, points, targetInfo } = ctx;
  const adjacentPower = info.adjacentHostilePower;
  return [
    r3(info.tile / Math.max(1, state.tiles.length - 1)),
    state.tiles[info.tile].terrain === TERRAIN.PLAIN ? 1 : 0,
    state.tiles[info.tile].terrain === TERRAIN.CITY ? 1 : 0,
    state.tiles[info.tile].terrain !== TERRAIN.PLAIN && state.tiles[info.tile].terrain !== TERRAIN.CITY ? 1 : 0,
    r3(Math.min(1, info.strength / 100)),
    info.isStronghold ? 1 : 0,
    info.coastal ? 1 : 0,
    r3(info.neighborCount / 6),
    info.openness ? 1 : 0,
    r3(Math.min(1, info.nearestHostile / 20)),
    r3(Math.min(1, info.nearestEnemyStronghold / 20)),
    r3(Math.min(1, info.nearestOwnStronghold / 20)),
    r3(Math.min(1, info.adjacentHostiles / 6)),
    r3(Math.min(1, info.adjacentHostilePower / 100)),
    r3(Math.min(1, info.adjacentHostileMaxStrength / 100)),
    r3(Math.min(1, info.defenseDeficit / 100)),
    r3(Math.min(1, info.attackThreshold / 100)),
    r3(Math.min(1, info.adjacentEmptyPassable / 6)),
    r3(Math.min(1, info.adjacentFriendly / 6)),
    info.threatened ? 1 : 0,
    info.frontline ? 1 : 0,
    info.strongholdThreatened ? 1 : 0,
    r3(clamp01(info.strength / (adjacentPower + 1))),
    r3(Math.min(1, points / 128)),
    r3(Math.min(1, points / Math.max(1, targetInfo.length) / 16)),
    1, // 该兵可加点（连兵）
  ];
}

export const ADD_POINT_TARGET_DIM = 26;

// ---------- 标签 / 解码 ----------

/** 把 ADD_POINT 意图序列合并成“每兵最终拿到几点”。 */
export function allocationOfIntents(
  startState: GameState,
  seat: number,
  intents: readonly AddPointIntent[],
): Map<number, number> {
  const out = new Map<number, number>();
  for (const intent of intents) {
    if (intent.intentType !== 'ADD_POINT') continue;
    out.set(intent.coordinate, (out.get(intent.coordinate) ?? 0) + intent.amount);
  }
  void startState;
  void seat;
  return out;
}

/** 只生成 ADD_POINT 意图（不加 SWITCH），坐标升序，总额不超过 points。 */
export function allocationToAddIntents(amounts: ReadonlyMap<number, number>, points: number): AddPointIntent[] {
  const intents: AddPointIntent[] = [];
  let spent = 0;
  const tiles = [...amounts.keys()].sort((a, b) => a - b);
  for (const tile of tiles) {
    const amount = amounts.get(tile) ?? 0;
    if (amount <= 0) continue;
    const use = Math.min(amount, points - spent);
    if (use <= 0) break;
    intents.push({ intentType: 'ADD_POINT', coordinate: tile, amount: use });
    spent += use;
  }
  return intents;
}

/** 把每兵分配量解码为可重放的意图序列：每兵一条 ADD_POINT，坐标升序；有点数剩余则追加 SWITCH。 */
export function allocationToIntents(amounts: ReadonlyMap<number, number>, points: number): AddPointIntent[] {
  const intents = allocationToAddIntents(amounts, points);
  const spent = intents.reduce((sum, intent) => sum + (intent.intentType === 'ADD_POINT' ? intent.amount : 0), 0);
  if (spent < points) intents.push({ intentType: 'SWITCH_PHASE' });
  return intents;
}

export function amountToBin(amount: number): number {
  let best = 0;
  let bestDiff = Infinity;
  for (let i = 0; i < AMOUNT_BINS.length; i++) {
    const diff = Math.abs(AMOUNT_BINS[i] - amount);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = i;
    }
  }
  return best;
}

// ---------- 回放提取 ----------

function outcomeValue(state: GameState, seat: number): number | null {
  if (!state.finished || state.winningTeam === null) return null;
  if (state.winningTeam < 0) return 0;
  const force = state.forces.find((item) => item.seat === seat);
  if (!force) return null;
  return force.team === state.winningTeam ? 1 : -1;
}

interface ActiveAddPoint {
  gameId: string;
  mapId: string;
  phaseIndex: number;
  seat: number;
  turn: number;
  startState: GameState;
  pointsAtStart: number;
  targetTiles: number[];
  rawIntents: AddPointIntent[];
}

function isAddPointIntent(intent: PlayerIntent): intent is AddPointIntent {
  return intent.intentType === 'ADD_POINT' || intent.intentType === 'SWITCH_PHASE';
}

function finalize(
  active: ActiveAddPoint,
  endState: GameState,
  complete: boolean,
  value: number | null,
  rejected?: AddPointPhaseExample['rejected'],
): AddPointPhaseExample {
  const allocation = allocationOfIntents(active.startState, active.seat, active.rawIntents);
  const forceEnd = endState.forces.find((item) => item.seat === active.seat);
  return {
    gameId: active.gameId,
    mapId: active.mapId,
    phaseIndex: active.phaseIndex,
    seat: active.seat,
    turn: active.turn,
    pointsAtStart: active.pointsAtStart,
    startState: active.startState,
    endState,
    targetTiles: active.targetTiles,
    amounts: active.targetTiles.map((tile) => allocation.get(tile) ?? 0),
    rawIntents: [...active.rawIntents],
    leftover: forceEnd?.points ?? 0,
    complete,
    value,
    rejected,
  };
}

export interface AddPointExtraction {
  examples: AddPointPhaseExample[];
  finalState: GameState;
}

/** 用权威 reducer 重建 ADD_POINT 阶段段。 */
export function extractAddPointPhasesWithFinal(parsed: ParsedLogData): AddPointExtraction {
  const initialized = initState({
    map: parsed.start.map,
    seatAssignments: parsed.start.seatAssignments,
    spawnAssignments: parsed.start.spawnAssignments,
    seed: parsed.start.seed,
    timeSettings: parsed.start.timeSettings,
  });
  let state = initialized.state;
  const out: AddPointPhaseExample[] = [];
  const gameId = parsed.start.gameId ?? '';
  const mapId = parsed.start.map.id;
  let phaseIndex = 0;
  let active: ActiveAddPoint | null = null;

  const openIfNeeded = (): void => {
    if (active || state.finished || state.phase !== 'ADD_POINT') return;
    const force = state.forces.find((item) => item.seat === state.currentSeat);
    const targetTiles: number[] = [];
    for (let i = 0; i < state.tiles.length; i++) {
      const soldier = state.tiles[i].soldier;
      if (soldier && soldier.owner === state.currentSeat && soldier.isLinked) targetTiles.push(i);
    }
    active = {
      gameId,
      mapId,
      phaseIndex,
      seat: state.currentSeat,
      turn: state.turn,
      startState: state,
      pointsAtStart: force?.points ?? 0,
      targetTiles,
      rawIntents: [],
    };
  };

  const closeIfNeeded = (next: GameState, value: number | null): void => {
    const current = active as ActiveAddPoint | null;
    if (!current) return;
    if (!next.finished && next.phase === 'ADD_POINT' && next.currentSeat === current.seat) return;
    out.push(finalize(current, next, true, value));
    active = null;
    phaseIndex++;
  };

  // 开局可能直接处于 ADD_POINT（无兵可动 autoSkip）
  openIfNeeded();

  for (let intentIndex = 0; intentIndex < parsed.intents.length; intentIndex++) {
    const item: ReplayIntent = parsed.intents[intentIndex];
    const result = applyIntent(state, {
      actor: { kind: 'PLAYER', seat: item.fromSeat },
      intent: item.intent,
    });
    if (!result.ok) {
      const current = active as ActiveAddPoint | null;
      if (current) {
        out.push(finalize(current, state, false, outcomeValue(state, current.seat), {
          intentIndex,
          reason: result.reason,
          intent: item.intent,
        }));
        active = null;
        phaseIndex++;
        openIfNeeded();
      }
      continue;
    }
    const current = active as ActiveAddPoint | null;
    if (current && item.fromSeat === current.seat && isAddPointIntent(item.intent)) {
      current.rawIntents.push(item.intent);
    }
    state = result.state;
    closeIfNeeded(state, outcomeValue(state, current?.seat ?? 0));
    openIfNeeded();
    if (state.finished) break;
  }

  const finalActive = active as ActiveAddPoint | null;
  if (finalActive) out.push(finalize(finalActive, state, false, outcomeValue(state, finalActive.seat)));
  // 加点阶段永远不是终局阶段（灭国/胜利都发生在 ACTION），因此逐阶段 close 时拿不到胜负；
  // 回放结束后用最终局面统一回填该局所有加点阶段的 value。
  for (const example of out) example.value = outcomeValue(state, example.seat);
  return { examples: out, finalState: state };
}

export function extractAddPointPhasesFromText(text: string): AddPointPhaseExample[] | null {
  const parsed = parseLogText(text);
  return parsed ? extractAddPointPhasesWithFinal(parsed).examples : null;
}
