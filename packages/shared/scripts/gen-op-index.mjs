// 生成触发器 op 汇总入口：扫描 ops/{condition,effect,value} 下的单文件定义，
// 产出静态 import 与 BUILTIN_COMPONENTS，供 Node（tsx）与浏览器（Vite）共用。
//
// 约定：每个 op 文件必须 `export default` 一个 ComponentDef，或 ComponentDef[]（如 value/as.ts）。
// 新增 op 只需在对应目录加文件；本脚本由 pretest/pretypecheck/predev 自动执行。
//
// 用法：
//   node scripts/gen-op-index.mjs           写入 ops/generated.ts
//   node scripts/gen-op-index.mjs --check   只校验生成结果是否最新
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const opsDir = path.resolve(__dirname, '..', 'src', 'trigger', 'ops');
const outFile = path.join(opsDir, 'generated.ts');
const FAMILIES = ['condition', 'effect', 'value'];

// 仅用于保持既有注册顺序（影响 UI 选项顺序与默认 slot 子组件），不参与“是否注册”。
// 新 op 不写在这里也会自动注册，排在已知项之后（按文件名排序）。
const LEGACY_ORDER = {
  condition: [
    'andCondition',
    'orCondition',
    'notCondition',
    'ifCondition',
    'tileOwnerChanged',
    'forceGone',
    'stateAssert',
    'phaseStart',
    'phaseEnd',
    'turnStart',
    'triggerFired',
    'soldierEnter',
    'soldierLeave',
  ],
  effect: [
    'spawnSoldier',
    'updateSoldier',
    'removeSoldier',
    'setTerrain',
    'updateForce',
    'clearForce',
    'transferControl',
    'setTurnOrder',
    'setFog',
    'setTileFog',
    'showText',
    'showChoiceText',
    'hideText',
    'declareVar',
    'changeVar',
    'endGame',
    'insertMoveIntent',
    'insertAttackIntent',
    'insertAddPointIntent',
    'ifEffect',
  ],
  value: [
    'stateValue',
    'variableValue',
    'conditionValue',
    'listValue',
    'currentPlayer',
    'nextAfterPlayer',
    'asValueComponents',
    'refValue',
  ],
};

function fail(message) {
  console.error(`gen-op-index: ${message}`);
  process.exit(1);
}

function readOpFile(family, name) {
  const file = path.join(opsDir, family, name);
  const text = readFileSync(file, 'utf8');
  const defaultMatch = text.match(/export default\s+([A-Za-z_$][\w$]*)\s*;/);
  if (!defaultMatch) {
    fail(`${path.relative(process.cwd(), file)} 缺少 \`export default <identifier>;\``);
  }
  const identifier = defaultMatch[1];
  const familyMatch = text.match(/family:\s*['"]([^'"]+)['"]/);
  if (familyMatch && familyMatch[1] !== family) {
    fail(`${path.relative(process.cwd(), file)} 的 family 是 ${familyMatch[1]}，但位于 ${family}/`);
  }
  const isArray = new RegExp(`export const ${identifier}\\s*:\\s*[^=]*\\[\\]`).test(text);
  return {
    family,
    name,
    rel: `./${family}/${name.replace(/\.ts$/, '.js')}`,
    identifier,
    isArray,
  };
}

function listOpFiles() {
  const files = [];
  const seen = new Set();
  for (const family of FAMILIES) {
    const dir = path.join(opsDir, family);
    let names;
    try {
      names = readdirSync(dir);
    } catch {
      fail(`缺少目录 ${path.relative(process.cwd(), dir)}`);
    }
    for (const name of names.filter((entry) => entry.endsWith('.ts') && !entry.startsWith('_')).sort()) {
      const op = readOpFile(family, name);
      if (seen.has(op.identifier)) {
        fail(`默认导出标识符重复：${op.identifier}（${family}/${name}）`);
      }
      seen.add(op.identifier);
      files.push(op);
    }
  }
  return files;
}

function sortFiles(files) {
  const orderIndex = new Map();
  for (const family of FAMILIES) {
    (LEGACY_ORDER[family] ?? []).forEach((identifier, index) => {
      orderIndex.set(identifier, index);
    });
  }
  return files.sort((a, b) => {
    const familyDelta = FAMILIES.indexOf(a.family) - FAMILIES.indexOf(b.family);
    if (familyDelta !== 0) return familyDelta;
    const ai = orderIndex.get(a.identifier);
    const bi = orderIndex.get(b.identifier);
    if (ai !== undefined && bi !== undefined) return ai - bi;
    if (ai !== undefined) return -1;
    if (bi !== undefined) return 1;
    return a.name.localeCompare(b.name);
  });
}

function render(files) {
  const lines = [];
  lines.push('// 由 scripts/gen-op-index.mjs 自动生成，请勿手改。');
  lines.push("import type { ComponentDef } from '../model.js';");
  for (const file of files) {
    lines.push(`import ${file.identifier} from '${file.rel}';`);
  }
  lines.push('');
  lines.push('export const BUILTIN_COMPONENTS: readonly ComponentDef[] = [');
  for (const file of files) {
    lines.push(file.isArray ? `  ...${file.identifier},` : `  ${file.identifier},`);
  }
  lines.push('];');
  lines.push('');
  return lines.join('\n');
}

const content = render(sortFiles(listOpFiles()));

function normalizeNewlines(text) {
  return text.replace(/\r\n/g, '\n');
}

if (process.argv.includes('--check')) {
  let existing = '';
  try {
    existing = readFileSync(outFile, 'utf8');
  } catch {
    fail(`${path.relative(process.cwd(), outFile)} 不存在，请先运行 npm run gen:ops`);
  }
  if (normalizeNewlines(existing) !== content) {
    fail('ops/generated.ts 已过期；请运行 npm run gen:ops 后提交生成结果');
  }
} else {
  writeFileSync(outFile, content);
}
