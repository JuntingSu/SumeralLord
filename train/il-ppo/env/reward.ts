// reward.ts — 事件驱动中间奖励 + 终局奖励（il-ppo 奖励函数.md 定稿 + 2026-10-08 修订）
//
// stepReward(env, seat, chain, before)：某拍意图（行动方 seat）的即时奖励，按文档条目逐项累加，
// 返回 { reward, items }（items 便于调参与回归检查；reward 为未缩放原始 shaping 分，β 由调用方
// （ppo-rollout --beta）在写入 .rl 时施加，§5.1/§5.5）。
// terminalReward(env, seat)：终局奖励（win +1000 / loss -1000 / tie 0，原始量级不缩放）。
//
// 2026-10-08 修订：
//  - 移除 REWARD_SCALE（全局不缩放）；终局 ±1000（设计文档 §5.1 修订）；
//  - 「创造威胁」按文档定义精确实现（加点后该兵可达范围内的新敌兵格数）；
//  - 「创造骗点威慑」按文档定义实现（威慑区 = 同时处于 ≥2 我方兵与 ≥1 敌兵可达区域内的地块，
//    加点行为使威慑区扩大 x 格 → 3x）；
//  - 「合理激进/接近据点/消耗反击」的可达距离用棋盘 BFS（邻居图，六邻格）近似；
//  - 「消除威胁」用"割集 tile 相邻敌兵消失"近似；
//  - 兵力差等逐 tile 增量由 chain 事件精确还原（SPAWN/UPDATE/DESPAWN 携带 before/after）。
import type { GameState, GameEvent, PlayerIntent } from '@dl/shared';
import { neighborsOf, isStrongholdTerrain, hexDistance, TERRAIN, TERRAIN_PROPS, isNeutralOwner } from '@dl/shared';
import { moveRange } from './tensorizer.js';
import { ILPPOEnv } from './env.js';
import type { Network } from './networks.js';

// ---------- 奖励常量（文档权重；终局/中间均为原始量级，全局不缩放） ----------
export const REWARD = {
  terminalWin: 1000,
  terminalLoss: -1000,
  attackEneLoss: 0.51, // 敌方兵力差 ×0.51
  attackOwnLoss: 0.5, // 我方兵力差 ×0.5
  attackEneLink: 1, // 敌方连兵减少 ×1
  attackOwnLink: 0.5, // 我方连兵数减少 ×0.5
  captureEmptyStrong: 1,
  aggressive: 1.2, // 合理激进（距离缩短 x 格 ×1.2）
  deadEnd: 20, // 死胡同 -20×兵力
  lazy: 0.4, // 回合末仍有行动力兵 -0.4/个
  counterConsume: 5, // 消耗反击 max{0, def-power-dist}×5
  cutsetWeaken: 3, // 点割集削弱 残集兵数×3
  breakTrade: 3, // 断兵兑换 +3
  cheatPoints: 10, // 骗点 min(攻,防)×10
  strongholdCapture: 1000, // 占领据点 1000+1000×max(0,20-x)
  strongholdNear: 50, // 接近据点 +50
  threatClear: 3, // 消除威胁 残集×3
  breakGen: 0.5, // 断兵生成 +0.5
  wipeThreat: 100, // 灭国威胁 ×100
  wipeConfirm: 1000, // 灭国确定 1000+1000×max(0,20-x)
  respondAttack: 1, // 回应进攻 ×1
  cheatSink: 10, // 被骗点惩罚 ×10
  protectCutset: 10, // 保护割集 ×10
  createThreat: 0.5, // 创造威胁 ×0.5
  createDeterrent: 3, // 创造骗点威慑（威慑区扩大 ×3）
  convertLoss: 1, // 转化失利 -1×点数
  expand: 0.3, // 扩张 +0.3×点数
  keepPoints: 0.1, // 保留点数 +0.1×剩余
  protectStronghold: 1500, // 保护据点 1500×min
} as const;

// ---------- 快照（行动前，rollout 每拍捕获） ----------
export interface BeforeSnapshot {
  phase: 'ACTION' | 'ADD_POINT';
  turn: number;
  ownLinked: number;
  eneLinked: number;
  eneStrongholds: number;
  ownNetworks: Network[];
  eneNetworks: Network[];
  /** 加点阶段：行动前威慑区大小（创造骗点威慑判定用）；行动阶段为 0 */
  deterrence: number;
}

export function captureBefore(env: ILPPOEnv, seat: number): BeforeSnapshot {
  const networks = env.networks();
  return {
    phase: env.state.phase as 'ACTION' | 'ADD_POINT',
    turn: env.state.turn,
    ownLinked: linkedCount(env.state, seat),
    eneLinked: linkedCount(env.state, otherSeat(env.state, seat)),
    eneStrongholds: strongholdCount(env.state, otherSeat(env.state, seat)),
    ownNetworks: networks.filter((n) => n.owner === seat),
    eneNetworks: networks.filter((n) => n.owner !== seat),
    deterrence: env.state.phase === 'ADD_POINT' ? deterrenceSize(env.state, env, seat) : 0,
  };
}

/** 威慑区：同时处于 ≥2 个我方兵与 ≥1 个敌兵可达区域内的地块数（奖励函数.md「威慑」定义） */
export function deterrenceSize(state: GameState, env: ILPPOEnv, seat: number): number {
  const n = state.tiles.length;
  const mine = new Int32Array(n);
  const enemy = new Int32Array(n);
  const fill = (owner: number, arr: Int32Array): void => {
    for (let i = 0; i < n; i++) {
      const s = state.tiles[i].soldier;
      if (!s || s.owner !== owner || isNeutralOwner(owner)) continue;
      const range = moveRange(state, env.geo, i, true, env.neighbors);
      if (!range) continue;
      for (const t of range) arr[t]++;
    }
  };
  fill(seat, mine);
  fill(otherSeat(state, seat), enemy);
  let c = 0;
  for (let i = 0; i < n; i++) if (mine[i] >= 2 && enemy[i] >= 1) c++;
  return c;
}

// ---------- 基础统计 ----------
function otherSeat(state: GameState, seat: number): number {
  return state.forces.find((f) => f.exists && f.alive && f.seat !== seat)?.seat ?? -1;
}

function linkedCount(state: GameState, seat: number): number {
  let c = 0;
  for (const t of state.tiles) if (t.soldier && t.soldier.owner === seat && t.soldier.isLinked) c++;
  return c;
}

function strongholdCount(state: GameState, seat: number): number {
  let c = 0;
  for (const t of state.tiles) if (t.soldier && t.soldier.owner === seat && isStrongholdTerrain(t.terrain)) c++;
  return c;
}

/** chain 事件逐 tile 还原操作前兵力（tile 首次被事件触及时的值；未触及 = 当前状态） */
function beforeStrength(state: GameState, chain: GameEvent[], tile: number): number {
  for (const ev of chain) {
    if (ev.kind === 'UPDATE' && ev.tile === tile) return ev.before.strength;
    if (ev.kind === 'DESPAWN' && ev.tile === tile) return ev.soldier.strength;
    if (ev.kind === 'SPAWN' && ev.tile === tile) return 0;
  }
  return state.tiles[tile]?.soldier?.strength ?? 0;
}

/** 全敌兵多源 BFS：distToEnemy[tile] = tile 到最近敌兵格距（六邻格，-1 不可达） */
function distToEnemy(state: GameState, env: ILPPOEnv, seat: number): Int32Array {
  const n = state.tiles.length;
  const dist = new Int32Array(n).fill(-1);
  const queue: number[] = [];
  for (let i = 0; i < n; i++) {
    const s = state.tiles[i].soldier;
    if (s && s.owner !== seat) {
      dist[i] = 0;
      queue.push(i);
    }
  }
  let head = 0;
  while (head < queue.length) {
    const cur = queue[head++];
    for (const nb of env.neighbors[cur]) {
      if (dist[nb] < 0 && TERRAIN_PROPS[state.tiles[nb].terrain]?.moveDistance > 0) {
        dist[nb] = dist[cur] + 1;
        queue.push(nb);
      }
    }
  }
  return dist;
}

/** 敌据点多源 BFS（含兵据点） */
function distToEnemyStronghold(state: GameState, env: ILPPOEnv, seat: number): Int32Array {
  const n = state.tiles.length;
  const dist = new Int32Array(n).fill(-1);
  const queue: number[] = [];
  for (let i = 0; i < n; i++) {
    const s = state.tiles[i].soldier;
    if (s && s.owner !== seat && isStrongholdTerrain(state.tiles[i].terrain)) {
      dist[i] = 0;
      queue.push(i);
    }
  }
  let head = 0;
  while (head < queue.length) {
    const cur = queue[head++];
    for (const nb of env.neighbors[cur]) {
      if (dist[nb] < 0) {
        dist[nb] = dist[cur] + 1;
        queue.push(nb);
      }
    }
  }
  return dist;
}

/** 割集归属：tile 是否属于某网络的某个割集（任一） */
function cutsetContaining(networks: Network[], tile: number): Array<{ residual: number }> {
  const out: Array<{ residual: number }> = [];
  for (const nw of networks) {
    for (const cs of nw.cutSets) {
      if (cs.removed.includes(tile)) out.push({ residual: cs.residual });
    }
  }
  return out;
}

/** 相邻敌兵威胁：tile 邻格中可攻击我方的敌兵（有移动力、兵力>1） */
function adjacentThreats(state: GameState, env: ILPPOEnv, tile: number, mySeat: number): Array<{ strength: number }> {
  const out: Array<{ strength: number }> = [];
  for (const nb of env.neighbors[tile]) {
    const s = state.tiles[nb].soldier;
    if (s && s.owner !== mySeat && s.hasMovement && !(s.isLinked && s.strength === 1)) {
      out.push({ strength: s.isLinked ? s.strength - 1 : s.strength });
    }
  }
  return out;
}

function isDeadEnd(state: GameState, env: ILPPOEnv, tile: number, mySeat: number): boolean {
  for (const nb of env.neighbors[tile]) {
    const terr = TERRAIN_PROPS[state.tiles[nb].terrain];
    if (terr?.connectivity === 'FULL_BREAK') continue;
    const s = state.tiles[nb].soldier;
    if (!s || s.owner === mySeat) continue;
    return false; // 邻格有敌兵（非死胡同）
  }
  return true;
}

// ---------- 主入口 ----------
export interface StepRewardResult {
  reward: number;
  items: Record<string, number>;
}

export function stepReward(env: ILPPOEnv, seat: number, chain: GameEvent[], before: BeforeSnapshot): StepRewardResult {
  const state = env.state;
  const r: StepRewardResult = { reward: 0, items: {} };
  const add = (k: string, v: number): void => {
    if (v === 0) return;
    r.reward += v;
    r.items[k] = (r.items[k] ?? 0) + v;
  };

  // 惰性惩罚（我方回合结束，仍有行动力兵）
  for (const ev of chain) {
    if (ev.kind === 'END_TURN' && ev.fromSeat === seat) {
      let lazy = 0;
      for (const t of state.tiles) {
        const s = t.soldier;
        if (s && s.owner === seat && s.hasMovement) lazy += REWARD.lazy;
      }
      add('lazy', -lazy);
    }
  }

  if (before.phase === 'ACTION') {
    const dEne = distToEnemy(state, env, seat);
    const dStrong = distToEnemyStronghold(state, env, seat);

    for (const ev of chain) {
      if (ev.kind === 'MOVE') {
        const { from, to } = ev;
        const moved = state.tiles[to].soldier;
        // 死胡同：移动后周围无空格/敌兵
        if (moved && moved.owner === seat && isDeadEnd(state, env, to, seat)) {
          add('deadEnd', -REWARD.deadEnd * moved.strength);
        }
        // 合理激进：操作兵到最近敌兵距离缩短 x 格
        const dBefore = dEne[from] >= 0 ? dEne[from] : 9;
        const dAfter = dEne[to] >= 0 ? dEne[to] : 9;
        const shrink = dBefore - dAfter;
        if (shrink > 0) add('aggressive', REWARD.aggressive * shrink);
        // 接近据点：移动到敌据点邻格
        if (dStrong[to] === 1) add('strongholdNear', REWARD.strongholdNear);
      }
      if (ev.kind === 'ATTACK') {
        const { from, to } = ev;
        const attBefore = beforeStrength(state, chain, from);
        const defBefore = beforeStrength(state, chain, to);
        const attAfter = state.tiles[from]?.soldier?.strength ?? 0;
        const defAfter = state.tiles[to]?.soldier?.strength ?? 0;
        // ① 进攻奖励 A：兵力差 + 连兵减少
        const eneLoss = Math.max(0, defBefore - defAfter);
        const ownLoss = Math.max(0, attBefore - attAfter);
        add('attackEneLoss', REWARD.attackEneLoss * eneLoss);
        add('attackOwnLoss', -REWARD.attackOwnLoss * ownLoss);
        const eneLinkDrop = Math.max(0, before.eneLinked - linkedCount(state, otherSeat(state, seat)));
        const ownLinkDrop = Math.max(0, before.ownLinked - linkedCount(state, seat));
        add('attackEneLink', REWARD.attackEneLink * eneLinkDrop);
        add('attackOwnLink', -REWARD.attackOwnLink * ownLinkDrop);
        // 占领空据点（tile 为据点）
        if (isStrongholdTerrain(state.tiles[to].terrain)) add('captureEmptyStrong', REWARD.captureEmptyStrong);
        // 合理激进（进攻同样缩短距离）
        const dBefore = dEne[from] >= 0 ? dEne[from] : 9;
        const dAfter = dEne[to] >= 0 ? dEne[to] : 9;
        const shrink = dBefore - dAfter;
        if (shrink > 0) add('aggressive', REWARD.aggressive * shrink);
        // 接近据点
        if (dStrong[to] === 1) add('strongholdNear', REWARD.strongholdNear);
        // ② 战术执行 S
        const power = Math.max(0, attBefore - 1); // 连兵攻击力 = 兵力-1（近似，断兵 = 兵力）
        const defCounterBefore = chain.find((e) => e.kind === 'DESPAWN' && e.tile === to) as
          | { kind: 'DESPAWN'; soldier: { counter: number } }
          | undefined;
        const counter0 = defCounterBefore ? defCounterBefore.soldier.counter === 0 : state.tiles[to]?.soldier?.counter === 0;
        // 骗点奖励：无反击敌兵
        if (counter0) add('cheatPoints', REWARD.cheatPoints * Math.min(power, defBefore));
        // 消耗反击：进攻失败但防守兵在我方可达内
        if (defAfter > 0) {
          const dDef = dEne[to]; // 到最近我方兵距离（敌兵为源）
          const reach = dDef >= 0 ? dDef : 9;
          if (reach <= 2) {
            const v = Math.max(0, defBefore - power - reach);
            add('counterConsume', REWARD.counterConsume * v);
          }
        }
        // 点割集削弱：攻击敌方断兵且该兵属点割集
        const defUnlinked = chain.some((e) => e.kind === 'DESPAWN' && e.tile === to && !e.soldier.isLinked);
        if (defUnlinked) {
          const cs = cutsetContaining(before.eneNetworks, to);
          for (const c of cs) add('cutsetWeaken', REWARD.cutsetWeaken * c.residual);
        }
        // 断兵兑换：敌方断兵被消灭且未生成新断兵
        if (defUnlinked && !chain.some((e) => e.kind === 'SPAWN' && !e.soldier.isLinked)) {
          add('breakTrade', REWARD.breakTrade);
        }
      }
      // 断兵生成：海洋断兵
      for (const ev of chain) {
        if (ev.kind === 'SPAWN' && ev.soldier.owner === seat && !ev.soldier.isLinked) {
          if (state.tiles[ev.tile]?.terrain === TERRAIN.OCEAN) add('breakGen', REWARD.breakGen);
        }
      }
    }

    // ③ 据点威胁 T：占领据点（据点数减少）
    const eneNow = strongholdCount(state, otherSeat(state, seat));
    if (eneNow < before.eneStrongholds) {
      add('strongholdCapture', REWARD.strongholdCapture + REWARD.strongholdCapture * Math.max(0, 20 - before.turn));
    }
    // ④ 防守 D：消除威胁（我方割集 tile 邻格敌兵消失）
    for (const nw of before.ownNetworks) {
      for (const cs of nw.cutSets) {
        for (const t of cs.removed) {
          const hadThreat = env.neighbors[t].some((nb) => {
            const s = state.tiles[nb].soldier;
            return s && s.owner !== seat && s.hasMovement;
          });
          const killedAdj = chain.some((e) => e.kind === 'DESPAWN' && e.tile !== t && env.neighbors[t].includes(e.tile));
          if (!hadThreat && killedAdj) add('threatClear', REWARD.threatClear * cs.residual);
        }
      }
    }
  } else {
    // ---------- ADD_POINT 阶段 ----------
    for (const ev of chain) {
      if (ev.kind !== 'ADD_POINT') continue;
      const { coordinate: tile, amount } = ev;
      const ownAfter = state.tiles[tile]?.soldier?.strength ?? 0;
      const threats = adjacentThreats(state, env, tile, seat);
      const totalGap = threats.reduce((s, t) => s + Math.max(0, t.strength - ownAfter), 0);
      // 转化失利：周围均友军/全断
      if (isDeadEnd(state, env, tile, seat) && threats.length === 0) {
        add('convertLoss', -REWARD.convertLoss * amount);
      }
      // 灭国威胁/确定：邻敌据点且兵力超据点兵
      for (const nb of env.neighbors[tile]) {
        const s = state.tiles[nb].soldier;
        if (!s || s.owner === seat || !isStrongholdTerrain(state.tiles[nb].terrain)) continue;
        const x = ownAfter - s.strength;
        if (x > 0) {
          add('wipeThreat', REWARD.wipeThreat * x);
          if (x > linkedCount(state, otherSeat(state, seat))) {
            add('wipeConfirm', REWARD.wipeConfirm + REWARD.wipeConfirm * Math.max(0, 20 - before.turn));
          }
        }
      }
      // 回应进攻（唯一威胁）/ 被骗点（任意威胁）
      if (threats.length === 1) {
        add('respondAttack', REWARD.respondAttack * Math.min(totalGap, amount));
      }
      if (threats.length >= 1) {
        add('cheatSink', -REWARD.cheatSink * Math.min(totalGap, amount));
      }
      // 保护割集 / 保护据点
      if (threats.length >= 1 && cutsetContaining(before.ownNetworks, tile).length > 0) {
        add('protectCutset', REWARD.protectCutset * Math.min(totalGap, amount));
      }
      if (threats.length >= 1 && isStrongholdTerrain(state.tiles[tile].terrain)) {
        add('protectStronghold', REWARD.protectStronghold * Math.min(totalGap, amount));
      }
      // 创造威胁（精确实现）：加点后该兵可达范围内新出现的敌兵格数（奖励函数.md 条目 6）
      {
        const reachAfter = moveRange(state, env.geo, tile, true, env.neighbors);
        const reachBefore = moveRange(state, env.geo, tile, true, env.neighbors, Math.max(1, ownAfter - amount));
        const enemyIn = (range: number[] | null): number => {
          if (!range) return 0;
          let c = 0;
          for (const t of range) {
            const s = state.tiles[t].soldier;
            if (s && s.owner !== seat && !isNeutralOwner(s.owner)) c++;
          }
          return c;
        };
        const newEnemies = Math.max(0, enemyIn(reachAfter) - enemyIn(reachBefore));
        if (newEnemies > 0) add('createThreat', REWARD.createThreat * newEnemies);
      }
      // 创造骗点威慑（精确实现）：加点使威慑区扩大 x 格 → 3x（奖励函数.md 条目 7）
      {
        const x = deterrenceSize(state, env, seat) - before.deterrence;
        if (x > 0) add('createDeterrent', REWARD.createDeterrent * x);
      }
      // 扩张：加点后邻格有空位
      if (env.neighbors[tile].some((nb) => !state.tiles[nb].soldier)) {
        add('expand', REWARD.expand * amount);
      }
    }
    // 保留点数：ADD_POINT 阶段切换（主动或被 reducer 自动切）时剩余点数
    for (const ev of chain) {
      if (ev.kind === 'SWITCH_PHASE' && ev.seat === seat && ev.from === 'ADD_POINT') {
        const pts = state.forces.find((f) => f.seat === seat)?.points ?? 0;
        if (pts > 0) add('keepPoints', REWARD.keepPoints * pts);
      }
    }
  }

  return r;
}

/** 终局奖励（含强制终结裁定，原始量级不缩放）：win +1000 / loss -1000 / tie 0 */
export function terminalReward(env: ILPPOEnv, seat: number): number {
  const fe = env.forcedEnd();
  const res = fe ?? env.result();
  if (!res) return 0;
  if (res.tie) return 0;
  return res.winningSeat === seat ? REWARD.terminalWin : REWARD.terminalLoss;
}

export { hexDistance };
