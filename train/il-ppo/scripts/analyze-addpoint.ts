// analyze-addpoint.ts — v1 加点行为分析：加点位置是否偏向连兵网络的"开放区域"
//
// 对 v1 日志重放，在每个 ADD_POINT 决策点记录：
//   v1 实际选择的坐标特征 + 该决策点全部可选连兵坐标的特征均值（随机加点基线）
// 特征：
//   openNeighbors  六邻格中可扩展格数（空地形且非全断）——连兵网络的"开放区域"代理
//   eneDist        到最近敌方兵/据点的结构距离（不可达记 99）
//   ownStrongDist  到最近己方据点的结构距离
//   strength       加点前该位置兵力（堆叠度）
// 输出：v1 选择 vs 基线均值对比；v1 选择在可选集合中的"开放性排名分位"（>0.5 = 偏好开放）
//
// 用法：npx tsx il-ppo/scripts/analyze-addpoint.ts [--dir ../../v1/runs/logs] [--max-games 100] [--from 4461]
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { neighborsOf, isFullBreak, isHalf, isStrongholdTerrain } from '@dl/shared';
import { ILPPOEnv, parseLogText } from '../env/env.js';

function get(key: string): string | undefined {
  const i = process.argv.indexOf(`--${key}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const TRAIN_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const srcDir = get('dir') ?? path.join(TRAIN_ROOT, 'v1', 'runs', 'logs');
const maxGames = Number(get('max-games') ?? '100');
const fromGame = Number(get('from') ?? '4461');

interface Feat {
  open: number;
  openable: boolean; // 进攻转化能力：存在"非友兵且地形非全断/半断"的邻格
  eneDist: number;
  ownStrongDist: number;
  strength: number;
}

interface Agg {
  picked: Feat;
  baseOpen: number;
  baseEne: number;
  baseStrong: number;
  baseOpenable: number; // 可选集合中开放性=true 的比例
  openPct: number; // v1 选择位置在可选集合中按 open 升序的百分位
  amount: number;
}

function main(): void {
  const files = readdirSync(srcDir)
    .filter((f) => /^game-(\d+)\.jsonl$/.test(f))
    .map((f) => parseInt(f.match(/^game-(\d+)/)![1], 10))
    .filter((n) => n >= fromGame)
    .sort((a, b) => a - b)
    .slice(0, maxGames);

  const samples: Agg[] = [];
  let games = 0;
  for (const n of files) {
    const parsed = parseLogText(readFileSync(path.join(srcDir, `game-${String(n).padStart(6, '0')}.jsonl`), 'utf8'));
    if (!parsed) continue;
    const env = ILPPOEnv.fromParsed(parsed);
    games++;
    for (const item of parsed.intents) {
      if (env.state.phase !== 'ADD_POINT') {
        env.step(item.intent, item.fromSeat);
        continue;
      }
      const me = env.state.currentSeat;
      if (item.intent.intentType !== 'ADD_POINT') {
        env.step(item.intent, item.fromSeat);
        continue;
      }
      // 可选集合：己方连兵
      const options: number[] = [];
      for (let i = 0; i < env.state.tiles.length; i++) {
        const s = env.state.tiles[i].soldier;
        if (s && s.owner === me && s.isLinked) options.push(i);
      }
      if (options.length === 0) {
        env.step(item.intent, item.fromSeat);
        continue;
      }
      const feat = (tile: number): Feat => {
        let open = 0;
        let openable = false;
        for (const nb of neighborsOf(tile, env.geo)) {
          const t = env.state.tiles[nb];
          const connClosed = isFullBreak(t.terrain) || isHalf(t.terrain);
          if (!t.soldier && !connClosed) open++;
          // 进攻转化能力：存在"非友兵且地形非全断/半断"的邻格（敌兵可攻/空地可进）
          if (!connClosed && (!t.soldier || t.soldier.owner !== me)) openable = true;
        }
        let ene = 99;
        let ownStrong = 99;
        const distRow = env.structure.dist[tile];
        if (distRow) {
          for (let j = 0; j < env.state.tiles.length; j++) {
            if (distRow[j] < 0) continue;
            const sj = env.state.tiles[j].soldier;
            const isStrong = isStrongholdTerrain(env.state.tiles[j].terrain);
            if (sj && sj.owner !== me) ene = Math.min(ene, distRow[j]);
            else if (!sj && isStrong) ene = Math.min(ene, distRow[j]); // 空据点（可占/敌占）
            if (isStrong && (!sj || sj.owner === me)) ownStrong = Math.min(ownStrong, distRow[j]);
          }
        }
        const str = env.state.tiles[tile].soldier?.strength ?? 0;
        return { open, openable, eneDist: ene, ownStrongDist: ownStrong, strength: str };
      };
      const picked = feat(item.intent.coordinate);
      // 基线：可选集合特征均值 + 开放性分位
      let bOpen = 0, bEne = 0, bStrong = 0, bOpenable = 0;
      const opens: number[] = [];
      for (const o of options) {
        const f = feat(o);
        bOpen += f.open; bEne += f.eneDist; bStrong += f.ownStrongDist;
        bOpenable += f.openable ? 1 : 0;
        opens.push(f.open);
      }
      const k = options.length;
      opens.sort((a, b) => a - b);
      const openPct = k > 1 ? opens.indexOf(picked.open) / (k - 1) : 0.5;
      samples.push({
        picked, baseOpen: bOpen / k, baseEne: bEne / k, baseStrong: bStrong / k,
        baseOpenable: bOpenable / k, openPct, amount: item.intent.amount,
      });
      env.step(item.intent, item.fromSeat);
    }
  }

  if (samples.length === 0) {
    console.log('无 ADD_POINT 样本');
    return;
  }
  const avg = (arr: number[]): number => arr.reduce((a, b) => a + b, 0) / arr.length;
  const pickedOpen = avg(samples.map((s) => s.picked.open));
  const baseOpen = avg(samples.map((s) => s.baseOpen));
  const pickedEne = avg(samples.map((s) => s.picked.eneDist));
  const baseEne = avg(samples.map((s) => s.baseEne));
  const pickedStrong = avg(samples.map((s) => s.picked.ownStrongDist));
  const baseStrong = avg(samples.map((s) => s.baseStrong));
  const pickedStr = avg(samples.map((s) => s.picked.strength));
  const openPct = avg(samples.map((s) => s.openPct));
  const pickedOpenable = samples.filter((s) => s.picked.openable).length / samples.length;
  const baseOpenable = avg(samples.map((s) => s.baseOpenable));
  const amount = avg(samples.map((s) => s.amount));
  // amount 与开放性相关性（粗略分桶：高开放 vs 低开放）
  const hiOpen = samples.filter((s) => s.openPct >= 0.5).map((s) => s.amount);
  const loOpen = samples.filter((s) => s.openPct < 0.5).map((s) => s.amount);

  console.log(`[analyze] 局数=${games} 加点样本=${samples.length}`);
  console.log('============================================');
  console.log(`v1 选择位置 平均开放邻格数 : ${pickedOpen.toFixed(3)}   vs 随机基线 ${baseOpen.toFixed(3)}`);
  console.log(`v1 选择位置 开放性(布尔)   : ${(pickedOpenable * 100).toFixed(1)}% vs 随机基线 ${(baseOpenable * 100).toFixed(1)}%`);
  console.log(`v1 选择位置 平均敌距(结构) : ${pickedEne.toFixed(3)}   vs 随机基线 ${baseEne.toFixed(3)}`);
  console.log(`v1 选择位置 平均己据距离   : ${pickedStrong.toFixed(3)}   vs 随机基线 ${baseStrong.toFixed(3)}`);
  console.log(`v1 选择位置 平均原兵力     : ${pickedStr.toFixed(3)}`);
  console.log(`v1 选择位置 开放性排名分位 : ${(openPct * 100).toFixed(1)}%（>50 = 偏好开放区域）`);
  console.log(`v1 平均加点量             : ${amount.toFixed(2)}`);
  if (hiOpen.length > 0 && loOpen.length > 0) {
    console.log(`高开放位加点量均值 ${avg(hiOpen).toFixed(2)}（n=${hiOpen.length}） vs 低开放位 ${avg(loOpen).toFixed(2)}（n=${loOpen.length}）`);
  }
  console.log('============================================');
  console.log('解读：开放邻格数显著高于基线 + 分位 >50 → v1 确实偏好开放区域加点');
}

main();
