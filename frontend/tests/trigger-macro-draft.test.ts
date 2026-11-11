// P6 宏设计器草稿：MacroDef ⇄ 可编辑树 round-trip。
import { describe, expect, it } from 'vitest';
import type { MacroDef } from '@dl/shared';
import { deriveMacroHoles } from '@dl/shared';
import { defaultMacro } from '../src/editor/trigger/macro/design';
import { fromMacro, toMacro } from '../src/editor/trigger/macro/draft';

const guard: MacroDef = {
  id: 'guard',
  schemaVersion: 1,
  version: 1,
  kind: 'fragment',
  family: 'effect',
  slots: [
    { name: 'cond', slotKind: 'condition', cardinality: 'single' },
    { name: 'body', slotKind: 'effect', cardinality: 'list' },
  ],
  body: [
    {
      op: 'if',
      params: { test: { kind: 'slotRef', name: 'cond' } },
      slots: { then: { kind: 'slotRef', name: 'body' } },
    },
  ],
  display: {
    label: 'guard',
    template: [
      { kind: 'text', text: 'guard' },
      { kind: 'text', text: ' ' },
      { kind: 'slot', name: 'cond' },
      { kind: 'text', text: ' ' },
      { kind: 'slot', name: 'body' },
    ],
  },
};

describe('宏设计器草稿', () => {
  it('默认宏 round-trip 保持 body/slots/display', () => {
    const macro = defaultMacro();
    const back = toMacro(fromMacro(macro));
    expect(back.body).toEqual(macro.body);
    expect(back.slots).toEqual(macro.slots);
    expect(back.display).toEqual(macro.display);
    expect(deriveMacroHoles(back).holes).toEqual([{ name: 'text', types: ['string'] }]);
  });

  it('fragment 的 slotRef 与 body 列表保持', () => {
    const back = toMacro(fromMacro(guard));
    expect(back.kind).toBe('fragment');
    expect(back.slots).toEqual(guard.slots);
    expect(back.body).toEqual(guard.body);
    expect(back.display).toEqual(guard.display);
  });
});
