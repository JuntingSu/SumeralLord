// params.test.ts — 参数 json 加载/合并/校验单测
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_PARAMS, loadParamsFile } from '../lib/params.js';

function writeParams(obj: unknown): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'params-test-'));
  const file = path.join(dir, 'train-params.json');
  writeFileSync(file, JSON.stringify(obj));
  return file;
}

describe('loadParamsFile', () => {
  it('文件缺失 → 返回默认参数（并规范化 workers）', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'params-test-'));
    const p = loadParamsFile(path.join(dir, 'nope.json'));
    expect(p.gamesPerRound).toBe(DEFAULT_PARAMS.gamesPerRound);
    expect(p.opponentV45Weight).toBe(0.3);
    expect(p.maxRounds).toBe(Infinity); // 0 = 无限
    expect(p.maxSteps).toBe(1000); // 0 = 驱动默认
    expect(p.workers).toBeGreaterThanOrEqual(1); // 0 = 自动
    expect(p.stage).toBeUndefined();
    rmSync(dir, { recursive: true, force: true });
  });

  it('部分覆盖：未出现的字段回退默认', () => {
    const file = writeParams({ gamesPerRound: 50, epochs: 7 });
    const p = loadParamsFile(file);
    expect(p.gamesPerRound).toBe(50);
    expect(p.epochs).toBe(7);
    expect(p.gateGames).toBe(DEFAULT_PARAMS.gateGames);
    expect(p.opponentRuleWeight).toBe(0.1);
    expect(p.stage).toBeUndefined();
    rmSync(path.dirname(file), { recursive: true, force: true });
  });

  it('null 字段回退默认；stage 读取', () => {
    const file = writeParams({ gamesPerRound: null, stage: 'selfplay', tauStart: 8 });
    const p = loadParamsFile(file);
    expect(p.gamesPerRound).toBe(DEFAULT_PARAMS.gamesPerRound);
    expect(p.tauStart).toBe(8);
    expect(p.stage).toBe('selfplay');
    rmSync(path.dirname(file), { recursive: true, force: true });
  });

  it('maxRounds：0 = 无限，>0 = 上限', () => {
    const f1 = writeParams({ maxRounds: 0 });
    expect(loadParamsFile(f1).maxRounds).toBe(Infinity);
    const f2 = writeParams({ maxRounds: 3 });
    expect(loadParamsFile(f2).maxRounds).toBe(3);
    rmSync(path.dirname(f1), { recursive: true, force: true });
    rmSync(path.dirname(f2), { recursive: true, force: true });
  });

  it('maxSteps：0 = 驱动默认 1000，>0 = 上限', () => {
    const f1 = writeParams({ maxSteps: 0 });
    expect(loadParamsFile(f1).maxSteps).toBe(1000);
    const f2 = writeParams({ maxSteps: 400 });
    expect(loadParamsFile(f2).maxSteps).toBe(400);
    rmSync(path.dirname(f1), { recursive: true, force: true });
    rmSync(path.dirname(f2), { recursive: true, force: true });
  });

  it('数值字段类型非法 → 抛错', () => {
    const file = writeParams({ epochs: 'many' });
    expect(() => loadParamsFile(file)).toThrow(/epochs/);
    rmSync(path.dirname(file), { recursive: true, force: true });
  });

  it('权重和 >= 1 → 抛错', () => {
    const file = writeParams({ opponentV45Weight: 0.6, opponentRuleWeight: 0.5 });
    expect(() => loadParamsFile(file)).toThrow(/权重之和/);
    rmSync(path.dirname(file), { recursive: true, force: true });
  });

  it('权重/阈值不在 (0,1) → 抛错', () => {
    const f1 = writeParams({ opponentV45Weight: 0 });
    expect(() => loadParamsFile(f1)).toThrow(/必须 > 0/);
    const f2 = writeParams({ opponentRuleRemoveWinRate: 1.5 });
    expect(() => loadParamsFile(f2)).toThrow(/\(0,1\)/);
    rmSync(path.dirname(f1), { recursive: true, force: true });
    rmSync(path.dirname(f2), { recursive: true, force: true });
  });

  it('stage 非法 → 抛错', () => {
    const file = writeParams({ stage: 'boom' });
    expect(() => loadParamsFile(file)).toThrow(/stage/);
    rmSync(path.dirname(file), { recursive: true, force: true });
  });

  it('非对象 json → 抛错', () => {
    const file = writeParams([1, 2, 3]);
    expect(() => loadParamsFile(file)).toThrow(/格式异常/);
    rmSync(path.dirname(file), { recursive: true, force: true });
  });
});
