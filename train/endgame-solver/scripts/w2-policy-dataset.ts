// w2-policy-dataset.ts — 把 W2 witness 拆成 action-level 训练组
//
// 每个组 = 一个 ACTION 前缀状态：
//   global: extractW2Features 的排序键值
//   candidates: 合法 MOVE/ATTACK + SWITCH_PHASE(stop)，witness 选中 y=1，其余 y=0
//   f: 动作特征（26 维），与 global 拼接后送 ranker
//
// 用法：
//   tsx w2-policy-dataset.ts --run <dir> --witness <witness.jsonl> --out <policy.jsonl>
import fs from 'node:fs';
import path from 'node:path';
import { hexDistance, isStrongholdTerrain, neighborsOf } from '@dl/shared';
import type { GameState, PlayerIntent } from '@dl/shared';
import { applyIntent } from '@dl/shared';
import { RunFile } from '../lib/runfile.js';
import { childActions } from '../lib/w2/beam.js';
import { extractW2Features } from '../lib/w2/features.js';
import {
  attackPowerOfSoldier,
  canActNow,
  canAttackNextTurn,
  emptyCities,
  enemyStrongholds,
  forceOf,
  geoOf,
  ownStrongholds,
} from '../lib/w2/util.js';

const ACTION_FEATURE_KEYS = [
  'type',
  'from',
  'to',
  'fromTerrain',
  'toTerrain',
  'soldierStrength',
  'soldierLinked',
  'soldierMovement',
  'targetExists',
  'targetStrength',
  'targetLinked',
  'targetIsStronghold',
  'targetOwnerIsD',
  'fromIsDAdjacent',
  'toIsDAdjacent',
  'toIsStronghold',
  'fromIsStronghold',
  'distDFrom',
  'distDTo',
  'distEmptyTo',
  'adjPowerATo',
  'adjPowerDTo',
  'killPowerAtTarget',
  'targetMargin',
  'neighborDCountTo',
  'isStop',
];

interface Args {
  run: string;
  witness: string;
  out: string;
}

function argValue(argv: string[], name: string): string | null {
  const i = argv.indexOf(name);
  if (i >= 0 && i + 1 < argv.length) return argv[i + 1]!;
  const pref = name + '=';
  const hit = argv.find((a) => a.startsWith(pref));
  return hit ? hit.slice(pref.length) : null;
}

function parseArgs(argv: string[]): Args {
  const run = argValue(argv, '--run');
  const witness = argValue(argv, '--witness');
  const out = argValue(argv, '--out');
  if (!run || !witness || !out) {
    console.error('用法: w2-policy-dataset.ts --run <dir> --witness <witness.jsonl> --out <policy.jsonl>');
    process.exit(1);
  }
  return { run, witness, out };
}

interface WitnessRow {
  node: number;
  line: number;
  turn: number;
  seat: number;
  witnesses: Array<{
    intents: PlayerIntent[];
    points: Array<{ tile: number; amount: number }>;
  }>;
}

function intentKey(it: PlayerIntent): string {
  switch (it.intentType) {
    case 'MOVE':
      return `M|${it.from}|${it.to}`;
    case 'ATTACK':
      return `A|${it.from}|${it.to}`;
    case 'ADD_POINT':
      return `P|${it.coordinate}|${it.amount}`;
    case 'SWITCH_PHASE':
      return 'S';
    case 'SURRENDER':
      return 'Q';
  }
}

interface LevelCtx {
  geo: ReturnType<typeof geoOf>;
  dCities: number[];
  emptySet: Set<number>;
  nearestD: number[];
  nearestEmpty: number[];
  adjD: boolean[];
  neighborDCount: number[];
  adjPowerA: number[];
  adjPowerD: number[];
}

function buildLevelCtx(state: GameState, seat: number, dSeat: number): LevelCtx {
  const geo = geoOf(state);
  const dCities = enemyStrongholds(state, seat);
  const empties = emptyCities(state);
  const emptySet = new Set(empties);
  const n = state.tiles.length;
  const nearestD = new Array<number>(n).fill(99);
  const nearestEmpty = new Array<number>(n).fill(99);
  const adjD = new Array<boolean>(n).fill(false);
  const neighborDCount = new Array<number>(n).fill(0);
  const adjPowerA = new Array<number>(n).fill(0);
  const adjPowerD = new Array<number>(n).fill(0);

  for (let i = 0; i < n; i++) {
    for (const c of dCities) {
      const d = hexDistance(i, c, geo);
      if (d < nearestD[i]!) nearestD[i] = d;
      if (d === 1) adjD[i] = true;
    }
    for (const e of empties) {
      const d = hexDistance(i, e, geo);
      if (d < nearestEmpty[i]!) nearestEmpty[i] = d;
    }
    for (const nb of neighborsOf(i, geo)) {
      if (dCities.includes(nb)) neighborDCount[i]! += 1;
      const s = state.tiles[nb].soldier;
      if (!s) continue;
      if (s.owner === seat && canAttackNextTurn(s)) adjPowerA[i]! += attackPowerOfSoldier(s);
      if (s.owner === dSeat && canAttackNextTurn(s)) adjPowerD[i]! += attackPowerOfSoldier(s);
    }
  }
  return { geo, dCities, emptySet, nearestD, nearestEmpty, adjD, neighborDCount, adjPowerA, adjPowerD };
}

function actionFeatures(
  state: GameState,
  seat: number,
  dSeat: number,
  intent: PlayerIntent,
  ctx: LevelCtx,
): number[] {
  const isStop = intent.intentType === 'SWITCH_PHASE';
  const isMove = intent.intentType === 'MOVE';
  const isAttack = intent.intentType === 'ATTACK';
  const from = isMove || isAttack ? intent.from : -1;
  const to = isMove || isAttack ? intent.to : -1;
  const fromTile = from >= 0 ? state.tiles[from]! : null;
  const toTile = to >= 0 ? state.tiles[to]! : null;
  const soldier = fromTile?.soldier ?? null;
  const target = toTile?.soldier ?? null;
  const terrainOf = (t: number | null) => (t === null || t < 0 ? 0 : state.tiles[t]!.terrain);
  const distOf = (arr: number[], t: number | null) => (t === null || t < 0 ? 9 : Math.min(8, arr[t]!));
  const targetIsD = !!target && target.owner === dSeat;

  let killPower = 0;
  if (isAttack && toTile && target) {
    for (const nb of neighborsOf(to, ctx.geo)) {
      const s = state.tiles[nb].soldier;
      if (s && s.owner === seat && canActNow(s)) killPower += attackPowerOfSoldier(s);
    }
  }
  const targetMargin = target && targetIsD && toTile ? (killPower - target.strength) / 20 : 0;

  return [
    isStop ? 2 : isAttack ? 1 : 0,
    from >= 0 ? from / 81 : 0,
    to >= 0 ? to / 81 : 0,
    terrainOf(from) / 5,
    terrainOf(to) / 5,
    (soldier?.strength ?? 0) / 20,
    soldier?.isLinked ? 1 : 0,
    soldier?.hasMovement ? 1 : 0,
    target ? 1 : 0,
    (target?.strength ?? 0) / 20,
    target?.isLinked ? 1 : 0,
    toTile && targetIsD ? 1 : 0,
    targetIsD ? 1 : 0,
    from >= 0 && ctx.adjD[from] ? 1 : 0,
    to >= 0 && ctx.adjD[to] ? 1 : 0,
    toTile && isStrongholdTerrain(toTile.terrain) ? 1 : 0,
    fromTile && isStrongholdTerrain(fromTile.terrain) ? 1 : 0,
    distOf(ctx.nearestD, from) / 9,
    distOf(ctx.nearestD, to) / 9,
    distOf(ctx.nearestEmpty, to) / 9,
    to >= 0 ? ctx.adjPowerA[to]! / 20 : 0,
    to >= 0 ? ctx.adjPowerD[to]! / 20 : 0,
    killPower / 20,
    targetMargin,
    to >= 0 ? ctx.neighborDCount[to]! / 6 : 0,
    isStop ? 1 : 0,
  ];
}

function makeCandidates(
  state: GameState,
  seat: number,
  dSeat: number,
  ctx: LevelCtx,
): Array<{ intent: PlayerIntent; key: string; f: number[] }> {
  const intents = [...childActions(state, seat), { intentType: 'SWITCH_PHASE' as const }];
  const out: Array<{ intent: PlayerIntent; key: string; f: number[] }> = [];
  const seen = new Set<string>();
  for (const intent of intents) {
    const key = intentKey(intent);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ intent, key, f: actionFeatures(state, seat, dSeat, intent, ctx) });
  }
  return out;
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const run = new RunFile(args.run);
  const rows = fs
    .readFileSync(path.resolve(args.witness), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as WitnessRow);

  const outPath = path.resolve(args.out);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const fd = fs.openSync(outPath, 'w');
  let groups = 0;
  let candidatesTotal = 0;
  let skipped = 0;
  const started = Date.now();

  for (const row of rows) {
    let state: GameState;
    try {
      state = run.stateOf(row.node);
    } catch {
      skipped++;
      continue;
    }
    if (state.finished || state.phase !== 'ACTION') continue;
    const seat = state.currentSeat;
    const dSeat = state.forces.find((f) => f.exists && f.alive && f.seat !== seat)?.seat;
    if (dSeat === undefined) continue;

    for (const w of row.witnesses) {
      let cur = state;
      let step = 0;
      let ok = true;
      for (const intent of w.intents) {
        if (cur.currentSeat !== seat || cur.phase !== 'ACTION') {
          ok = false;
          break;
        }
        const ctx = buildLevelCtx(cur, seat, dSeat);
        const globalObj = extractW2Features(cur, seat, dSeat);
        const globalKeys = Object.keys(globalObj).sort();
        const global = globalKeys.map((k) => globalObj[k] ?? 0);
        const cands = makeCandidates(cur, seat, dSeat, ctx);
        const key = intentKey(intent);
        let chosenIdx = cands.findIndex((c) => c.key === key);
        if (chosenIdx < 0) {
          cands.push({ intent, key, f: actionFeatures(cur, seat, dSeat, intent, ctx) });
          chosenIdx = cands.length - 1;
        }
        fs.writeSync(
          fd,
          JSON.stringify({
            node: row.node,
            line: row.line,
            turn: row.turn,
            seat,
            step,
            globalKeys,
            actionKeys: ACTION_FEATURE_KEYS,
            global,
            candidates: cands.map((c, i) => ({ y: i === chosenIdx ? 1 : 0, f: c.f })),
          }) + '\n',
        );
        groups++;
        candidatesTotal += cands.length;
        const next = applyIntent(cur, { actor: { kind: 'PLAYER', seat }, intent });
        if (!next.ok) {
          ok = false;
          break;
        }
        cur = next.state;
        step++;
      }
      if (!ok) continue;
      if (cur.currentSeat === seat && cur.phase === 'ACTION') {
        // witness 结束但 ACTION 未结束 → 选择 stop
        const ctx = buildLevelCtx(cur, seat, dSeat);
        const globalObj = extractW2Features(cur, seat, dSeat);
        const globalKeys = Object.keys(globalObj).sort();
        const global = globalKeys.map((k) => globalObj[k] ?? 0);
        const cands = makeCandidates(cur, seat, dSeat, ctx);
        const stopIdx = cands.findIndex((c) => c.key === 'S');
        fs.writeSync(
          fd,
          JSON.stringify({
            node: row.node,
            line: row.line,
            turn: row.turn,
            seat,
            step,
            globalKeys,
            actionKeys: ACTION_FEATURE_KEYS,
            global,
            candidates: cands.map((c, i) => ({ y: i === stopIdx ? 1 : 0, f: c.f })),
          }) + '\n',
        );
        groups++;
        candidatesTotal += cands.length;
      }
    }
  }

  fs.fsyncSync(fd);
  fs.closeSync(fd);
  console.log(
    JSON.stringify({
      run: args.run,
      witnessFile: args.witness,
      groups,
      candidates: candidatesTotal,
      avgCandidates: candidatesTotal / Math.max(groups, 1),
      skipped,
      elapsedMs: Date.now() - started,
      out: outPath,
    }),
  );
}

main();
