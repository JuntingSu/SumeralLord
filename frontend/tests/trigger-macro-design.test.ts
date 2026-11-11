// P6.5 宏资产编辑辅助：默认宏、JSON 校验与 v2 逻辑封装。
import { describe, expect, it } from 'vitest';
import { deriveMacroHoles } from '@dl/shared';
import {
  defaultMacro,
  parseMacroJson,
  serializeMacro,
  toMacroLogic,
} from '../src/editor/trigger/macro/design';

describe('宏资产编辑辅助', () => {
  it('默认宏合法且 hole 可推导', () => {
    const macro = defaultMacro();
    const parsed = parseMacroJson(serializeMacro(macro));
    expect(parsed.issues).toEqual([]);
    expect(parsed.macro?.id).toBe('macro');
    expect(deriveMacroHoles(macro).holes).toEqual([{ name: 'text', types: ['string'] }]);
  });

  it('JSON 解析失败与校验错误可读', () => {
    expect(parseMacroJson('{').issues[0]).toContain('JSON 解析失败');
    const broken = { ...defaultMacro(), display: { label: '', template: [] } };
    const parsed = parseMacroJson(JSON.stringify(broken));
    expect(parsed.macro).toBeNull();
    expect(parsed.issues.some((issue) => issue.includes('display.label'))).toBe(true);
  });

  it('封装为 v2 asset logic', () => {
    expect(toMacroLogic(defaultMacro())).toMatchObject({
      schema_version: 2,
      macro: { id: 'macro' },
    });
  });
});
