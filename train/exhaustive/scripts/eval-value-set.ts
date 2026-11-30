// eval-value-set.ts — 在固定 value 回归集上评估一个 ONNX 模型（自己视角）。
//
// 指标：符号准确率（全部 / 强标签 |W|>=0.5）、Pearson/Spearman、MAE、按回合与 |W| 分桶，
// 以及材料差基线。可设门槛并在不达标时以非零码退出（CI/训练筛选用）。
// 用法: npx tsx train/exhaustive/scripts/eval-value-set.ts <set.jsonl> <model.onnx> [--min-acc=0.80] [--min-strong-acc=0.90] [--min-early-acc=0.68] [--json=out.json]
import fs from 'node:fs';
import * as ort from 'onnxruntime-node';

const setName = process.argv[2];
const modelFile = process.argv[3];
if (!setName || !modelFile) throw new Error('usage: eval-value-set.ts <set.jsonl> <model.onnx> [--min-acc=] [--min-strong-acc=] [--min-early-acc=] [--json=]');
const arg = (name: string): string | undefined => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : undefined;
};
const minAcc = Number(arg('min-acc') ?? 0.84);
const minStrongAcc = Number(arg('min-strong-acc') ?? 0.92);
const minEarlyAcc = Number(arg('min-early-acc') ?? 0.68);
const jsonOut = arg('json');

interface Row {
  run: string;
  node: number;
  turn: number;
  seat: number;
  src: number;
  lstate: number;
  target: number;
  material: number;
  features: number[];
}

const rows: Row[] = [];
for (const line of fs.readFileSync(setName, 'utf8').split('\n')) {
  if (line.trim()) rows.push(JSON.parse(line) as Row);
}
if (rows.length === 0) throw new Error(`empty set: ${setName}`);

const session = await ort.InferenceSession.create(modelFile, {
  executionProviders: ['cpu'],
  intraOpNumThreads: 1,
  interOpNumThreads: 1,
});
const predictions = new Array<number>(rows.length).fill(0);
const BATCH = 1024;
for (let start = 0; start < rows.length; start += BATCH) {
  const chunk = rows.slice(start, start + BATCH);
  const states = new Float32Array(chunk.length * 21);
  chunk.forEach((row, i) => states.set(row.features, i * 21));
  const output = await session.run({
    states: new ort.Tensor('float32', states, [chunk.length, 21]),
    candidates: new ort.Tensor('float32', new Float32Array(chunk.length * 17), [chunk.length, 1, 17]),
    mask: new ort.Tensor('bool', new Uint8Array(chunk.length), [chunk.length, 1]),
  });
  const values = output.value!.data as Float32Array;
  for (let i = 0; i < chunk.length; i++) predictions[start + i] = values[i] ?? 0;
}

function pearson(xs: number[], ys: number[]): number {
  const m = xs.length;
  if (m < 3) return NaN;
  let sx = 0, sy = 0;
  for (let i = 0; i < m; i++) { sx += xs[i]!; sy += ys[i]!; }
  const mx = sx / m, my = sy / m;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < m; i++) {
    const dx = xs[i]! - mx, dy = ys[i]! - my;
    sxy += dx * dy; sxx += dx * dx; syy += dy * dy;
  }
  const den = Math.sqrt(sxx * syy);
  return den === 0 ? NaN : sxy / den;
}
function ranks(xs: number[]): number[] {
  const idx = xs.map((_, i) => i).sort((a, b) => xs[a]! - xs[b]!);
  const r = new Array<number>(xs.length);
  let i = 0;
  while (i < xs.length) {
    let j = i;
    while (j + 1 < xs.length && xs[idx[j + 1]!]! === xs[idx[i]!]!) j++;
    const avg = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) r[idx[k]!] = avg;
    i = j + 1;
  }
  return r;
}
const targets = rows.map((r) => r.target);
const materials = rows.map((r) => r.material);
const accOf = (p: number[], sel?: (i: number) => boolean): { n: number; acc: number } => {
  let hit = 0, n = 0;
  for (let i = 0; i < p.length; i++) {
    if (sel && !sel(i)) continue;
    n++;
    if (Math.sign(p[i]!) === Math.sign(targets[i]!)) hit++;
  }
  return { n, acc: n ? hit / n : NaN };
};
const strong = (i: number) => Math.abs(targets[i]!) >= 0.5;
const early = (i: number) => rows[i]!.turn <= 4;
const turnBuckets = new Map<string, { n: number; hit: number; mhit: number }>();
const absBuckets = new Map<string, { n: number; hit: number }>();
for (let i = 0; i < rows.length; i++) {
  const t = rows[i]!.turn;
  const tKey = t <= 4 ? '1-4' : t <= 8 ? '5-8' : t <= 12 ? '9-12' : '13+';
  const tb = turnBuckets.get(tKey) ?? { n: 0, hit: 0, mhit: 0 };
  tb.n++;
  if (Math.sign(predictions[i]!) === Math.sign(targets[i]!)) tb.hit++;
  if (Math.sign(materials[i]!) === Math.sign(targets[i]!)) tb.mhit++;
  turnBuckets.set(tKey, tb);
  const a = Math.abs(targets[i]!);
  const aKey = a < 0.3 ? '0.05-0.3' : a < 0.7 ? '0.3-0.7' : '0.7-1';
  const ab = absBuckets.get(aKey) ?? { n: 0, hit: 0 };
  ab.n++;
  if (Math.sign(predictions[i]!) === Math.sign(targets[i]!)) ab.hit++;
  absBuckets.set(aKey, ab);
}
const mae = rows.reduce((sum, row, i) => sum + Math.abs(predictions[i]! - row.target), 0) / rows.length;
const overall = accOf(predictions);
const strongAcc = accOf(predictions, strong);
const earlyAcc = accOf(predictions, early);
const summary = {
  set: setName,
  model: modelFile,
  rows: rows.length,
  runs: [...new Set(rows.map((r) => r.run))],
  signAcc: overall.acc,
  signAccStrong: strongAcc.acc,
  signAccEarly: earlyAcc.acc,
  materialAcc: accOf(materials).acc,
  materialAccStrong: accOf(materials, strong).acc,
  pearson: pearson(predictions, targets),
  spearman: pearson(ranks(predictions), ranks(targets)),
  mae,
  meanPrediction: predictions.reduce((a, b) => a + b, 0) / rows.length,
  meanTarget: targets.reduce((a, b) => a + b, 0) / rows.length,
  byTurn: Object.fromEntries([...turnBuckets.entries()].map(([k, v]) => [k, { n: v.n, valueAcc: v.hit / v.n, materialAcc: v.mhit / v.n }])),
  byAbsW: Object.fromEntries([...absBuckets.entries()].map(([k, v]) => [k, { n: v.n, valueAcc: v.hit / v.n }])),
};
const failures: string[] = [];
if (minAcc > 0 && !(summary.signAcc >= minAcc)) failures.push(`signAcc ${summary.signAcc.toFixed(4)} < ${minAcc}`);
if (minStrongAcc > 0 && !(summary.signAccStrong >= minStrongAcc)) failures.push(`signAccStrong ${summary.signAccStrong.toFixed(4)} < ${minStrongAcc}`);
if (minEarlyAcc > 0 && !(summary.signAccEarly >= minEarlyAcc)) failures.push(`signAccEarly ${summary.signAccEarly.toFixed(4)} < ${minEarlyAcc}`);
const result = { ...summary, gate: { minAcc, minStrongAcc, minEarlyAcc, pass: failures.length === 0, failures } };
if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
if (failures.length > 0) process.exit(1);
