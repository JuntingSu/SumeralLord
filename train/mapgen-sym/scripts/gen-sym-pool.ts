// gen-sym-pool.ts — 一次性批量生成对称训练地图池：随机尺寸 + 随机对称方案，直接输出到 train/maps/
//
// 用法（train 目录下）：
//   npm run gen-sym-pool -w @dl/train            # 默认 100 张 → train/maps/
//   npm run gen-sym-pool -w @dl/train -- --count 50 --out-dir ../temp/out
//
// 每张图：行 ∈ {9,11,13}、列 ∈ {9,11,13,15,17} 均匀随机，对称方案 center/axis 各半随机；
// 文件名即地图 id：sym-map-001.json ~ sym-map-100.json（前缀 sym-map- 与既有 map-* 图池不冲突）。
// 脚本只负责生成文件，不做入库/登记。
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  generateSymMap,
  SYM_COLUMN_RANGE,
  SYM_ROW_RANGE,
  type SymmetryMode,
} from '../lib/mapgen-sym.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
/** 默认输出目录：train/maps（脚本自行给出路径） */
const DEFAULT_OUT_DIR = path.join(__dirname, '..', '..', 'maps');

function argValue(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

/** [min, max] 内均匀取奇数（min/max 均为奇数） */
function oddIn(min: number, max: number): number {
  return min + 2 * Math.floor(Math.random() * ((max - min) / 2 + 1));
}

function main(): void {
  const countArg = argValue('--count');
  const count = Number(countArg ?? 100);
  const outDir = argValue('--out-dir') ?? DEFAULT_OUT_DIR;
  if (!Number.isInteger(count) || count < 1) {
    console.error(`--count 必须是正整数，收到 "${countArg}"`);
    process.exit(1);
  }

  mkdirSync(outDir, { recursive: true });
  const sizeCount = new Map<string, number>();
  const symCount = { center: 0, axis: 0 };
  for (let i = 1; i <= count; i++) {
    const row = oddIn(SYM_ROW_RANGE.min, SYM_ROW_RANGE.max);
    const column = oddIn(SYM_COLUMN_RANGE.min, SYM_COLUMN_RANGE.max);
    const symmetry: SymmetryMode = Math.random() < 0.5 ? 'center' : 'axis';
    symCount[symmetry]++;
    const id = `sym-map-${String(i).padStart(3, '0')}`;
    const { map } = generateSymMap({ row, column, symmetry, id });
    writeFileSync(path.join(outDir, `${id}.json`), JSON.stringify(map));
    sizeCount.set(`${row}x${column}`, (sizeCount.get(`${row}x${column}`) ?? 0) + 1);
  }

  console.log(`已生成 ${count} 张对称训练地图 → ${outDir}`);
  console.log(`对称方案分布: center ${symCount.center} 张 / axis ${symCount.axis} 张`);
  console.log('尺寸分布:');
  for (const [k, v] of [...sizeCount.entries()].sort()) {
    console.log(`  ${k}: ${v} 张`);
  }
}

main();
