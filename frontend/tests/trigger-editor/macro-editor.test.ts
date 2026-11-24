// 宏编辑器模型：patch/args 往返、展示文本恰好一次、游离洞。
import { describe, expect, it } from 'vitest';
import type { MacroDef } from '@dl/shared';
import { fromMacroDef } from '../../src/editor/trigger/editor/model/from-shared';
import { buildMacroDef } from '../../src/editor/trigger/editor/model/to-shared';
import { createAllocator } from '../../src/editor/trigger/editor/model/types';
import { deriveHoles } from '../../src/editor/trigger/macro-editor/model/holes';
import { localIssues } from '../../src/editor/trigger/macro-editor/model/validation';

const patchMacro: MacroDef = {
  id: 'weaken',
  schemaVersion: 1,
  version: 1,
  kind: 'component',
  family: 'effect',
  slots: [],
  body: {
    op: 'update_soldier',
    params: {
      tile: { kind: 'literal', type: 'tile', value: 3 },
      patch: {
        kind: 'patch',
        fields: { strength: { kind: 'hole', name: 's' } },
      },
    },
  },
  display: {
    label: '削弱守军',
    template: [
      { kind: 'text', text: '兵力改为 ' },
      { kind: 'param', key: 's' },
    ],
  },
};

const argsMacro: MacroDef = {
  id: 'assert-points',
  schemaVersion: 1,
  version: 1,
  kind: 'component',
  family: 'condition',
  slots: [],
  body: {
    op: 'state_assert',
    params: {
      path: { kind: 'literal', value: 'gamestate.forces.{seat}.points' },
      args: {
        kind: 'args',
        fields: { seat: { kind: 'hole', name: 'who' } },
      },
      cmp: { kind: 'literal', value: 'gte' },
      value: { kind: 'literal', type: 'int', value: 3 },
    },
    listFromArg: 'seat',
  },
  display: {
    label: '点数断言',
    template: [
      { kind: 'text', text: '座次 ' },
      { kind: 'param', key: 'who' },
      { kind: 'text', text: ' 点数足够' },
    ],
  },
};

describe('macro editor model', () => {
  it('patch 宏 from/build 往返保留 patch hole', () => {
    const parsed = fromMacroDef(patchMacro, createAllocator());
    const rebuilt = buildMacroDef(parsed.doc, parsed.meta);
    expect(rebuilt.body).toMatchObject({
      op: 'update_soldier',
      params: { patch: { kind: 'patch', fields: { strength: { kind: 'hole', name: 's' } } } },
    });
    expect(deriveHoles(parsed.doc, parsed.meta)).toEqual([
      expect.objectContaining({ name: 's', type: 'int', formal: true }),
    ]);
  });

  it('args 宏 from/build 往返保留 args hole 与 listFromArg', () => {
    const parsed = fromMacroDef(argsMacro, createAllocator());
    const rebuilt = buildMacroDef(parsed.doc, parsed.meta);
    expect(rebuilt.body).toMatchObject({
      op: 'state_assert',
      listFromArg: 'seat',
      params: { args: { kind: 'args', fields: { seat: { kind: 'hole', name: 'who' } } } },
    });
    expect(deriveHoles(parsed.doc, parsed.meta)[0]).toMatchObject({
      name: 'who',
      type: 'seat',
      formal: true,
    });
  });

  it('展示文本缺参数与重复参数都给 warning，游离洞不许被展示引用', () => {
    const parsed = fromMacroDef(patchMacro, createAllocator());
    const missing = localIssues(
      parsed.doc,
      { ...parsed.meta, display: { ...parsed.meta.display, template: [{ kind: 'text', text: '没有参数' }] } },
      deriveHoles(parsed.doc, parsed.meta),
      [],
      [],
    );
    expect(missing.some((issue) => issue.code === 'display.param_missing' && issue.severity === 'warning')).toBe(true);

    const duplicate = localIssues(
      parsed.doc,
      {
        ...parsed.meta,
        display: {
          ...parsed.meta.display,
          template: [
            { kind: 'param', key: 's' },
            { kind: 'text', text: ' / ' },
            { kind: 'param', key: 's' },
          ],
        },
      },
      deriveHoles(parsed.doc, parsed.meta),
      [],
      [],
    );
    expect(duplicate.some((issue) => issue.code === 'display.param_duplicate' && issue.severity === 'warning')).toBe(true);

    const orphan = localIssues(
      parsed.doc,
      {
        ...parsed.meta,
        display: { ...parsed.meta.display, template: [{ kind: 'param', key: '参数9' }] },
      },
      [...deriveHoles(parsed.doc, parsed.meta), { name: '参数9', types: [], occurrences: [], formal: false }],
      [],
      [],
    );
    expect(orphan.some((issue) => issue.code === 'display.param_orphan' && issue.severity === 'error')).toBe(true);
  });
});
