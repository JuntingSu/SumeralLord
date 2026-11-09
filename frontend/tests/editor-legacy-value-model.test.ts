import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import ValueEditor from '../src/editor/legacy/valueeditor';

const require = createRequire(import.meta.url);
const Legacy = require('../../mapeditor/js/valueeditor.js') as Record<string, (v: unknown) => unknown>;

const Current = ValueEditor as unknown as Record<string, (v: unknown) => unknown>;

const SAMPLES: unknown[] = [
  { ref: 'c1' },
  { gamestate: 'gamestate.vars.v1' },
  { gamestate: 'gamestate.tiles.3.terrain' },
  { gamestate: 'gamestate.tiles.{tile}.terrain', args: { tile: { gamestate: 'gamestate.vars.v1' } } },
  { list: [1, 2, 3] },
  { assert: { path: 'gamestate.tiles.{tile}.terrain', cmp: '=', value: 0, args: { tile: { any: true } } } },
  { any: true },
];

describe('legacy valueeditor 纯模型与旧文件一致', () => {
  it('DSL → 组件 → DSL 对拍', () => {
    for (const sample of SAMPLES) {
      const next = Current.refToComponent(sample);
      const legacy = Legacy.refToComponent(sample);
      expect(next).toEqual(legacy);
      if (JSON.stringify(sample) !== JSON.stringify({ any: true })) {
        expect(Current.componentToRef(next)).toEqual(Legacy.componentToRef(legacy));
      }
    }
  });

  it('参数转换/深度/列表判定对拍', () => {
    for (const sample of SAMPLES) {
      expect(Current.argToComponent(sample)).toEqual(Legacy.argToComponent(sample));
      expect(Current.componentToArg(Current.argToComponent(sample))).toEqual(
        Legacy.componentToArg(Legacy.argToComponent(sample)),
      );
      expect(Current.isComponent(sample)).toBe(Legacy.isComponent(sample));
      expect(Current.depth(sample)).toBe(Legacy.depth(sample));
      expect(Current.isList(sample)).toBe(Legacy.isList(sample));
    }
  });
});
