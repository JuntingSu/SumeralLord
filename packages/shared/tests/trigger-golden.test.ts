// P0 黄金输出：冻结当前触发器引擎的事务链、差分与运行时快照。
// P3 新引擎必须对同一组场景产出相同结果。
import { describe, expect, it } from 'vitest';
import { GOLDEN_SCENARIOS, runGoldenScenarios, serializeGolden } from './helpers/trigger-golden.js';

describe('trigger golden baseline', () => {
  it('matches the frozen engine output', async () => {
    const actual = serializeGolden(runGoldenScenarios(GOLDEN_SCENARIOS));
    await expect(actual).toMatchFileSnapshot('./golden/trigger-golden.json');
  });
});
