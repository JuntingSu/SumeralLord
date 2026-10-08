// gen-sym-map.ts — 生成一张中心对称/轴对称训练地图（JSON 输出）
//
// 用法（train 目录下）：
//   npm run gen-sym-map -w @dl/train                         # 默认：长(行)11 x 宽(列)13，中心对称，JSON 打印到 stdout
//   npm run gen-sym-map -w @dl/train -- 11 13 axis           # 位置参数：长(行) 宽(列) 对称方案
//   npm run gen-sym-map -w @dl/train -- --rows 11 --columns 13 --symmetry center --out maps/sym-map-001.json
//
// 尺寸范围：长(行) ∈ {9,11,13}、宽(列) ∈ {9,11,13,15,17}（长宽必须为奇数）
// 对称方案：center（中心对称，180° 旋转）/ axis（轴对称，左右镜像）
import { basename } from 'node:path';
import { writeFileSync } from 'node:fs';
import { generateSymMap, type SymmetryMode } from '../lib/mapgen-sym.js';

function argValue(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function usage(): void {
  console.error(
    '用法: gen-sym-map [长(行) 宽(列) 对称方案] [--rows N] [--columns N] [--symmetry center|axis] [--id ID] [--out 文件]',
  );
  console.error('默认: 长11 宽13 center；--out 缺省时 JSON 打印到 stdout');
}

function main(): void {
  const positional = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  const rows = Number(argValue('--rows') ?? positional[0] ?? 11);
  const columns = Number(argValue('--columns') ?? positional[1] ?? 13);
  const symmetryArg = argValue('--symmetry') ?? positional[2] ?? 'center';
  const id = argValue('--id');
  const out = argValue('--out');

  if (Number.isNaN(rows) || Number.isNaN(columns)) {
    console.error('长(行)/宽(列) 必须是数字');
    usage();
    process.exit(1);
  }
  if (symmetryArg !== 'center' && symmetryArg !== 'axis') {
    console.error(`对称方案必须是 center 或 axis，收到 "${symmetryArg}"`);
    usage();
    process.exit(1);
  }
  const symmetry = symmetryArg as SymmetryMode;

  const mapId = id ?? (out ? basename(out, '.json') : 'sym-map');
  const { map, spawnDistance } = generateSymMap({ row: rows, column: columns, symmetry, id: mapId });

  if (out) {
    writeFileSync(out, JSON.stringify(map));
    console.log(`已生成 ${map.row}x${map.column} ${symmetry} 对称训练地图 → ${out}（出生据点距离 ${spawnDistance}）`);
  } else {
    process.stdout.write(JSON.stringify(map));
  }
}

main();
