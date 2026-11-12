// 宏实例草稿：hole 默认值、实例结构、与 ComponentNode 的 round-trip。
import { describe, expect, it } from 'vitest';
import type { MacroDef } from '@dl/shared';
import { deriveMacroHoles } from '@dl/shared';
import {
  fromComponent,
  toComponent,
  type DraftIds,
} from '../src/editor/trigger/model/draft';
import { createMacroDraft } from '../src/editor/trigger/model/macro-draft';

function makeIds(): DraftIds {
  let uid = 1;
  return { nextUid: () => uid++, nextCid: () => `c${uid}` };
}

function hintMacro(overrides: Partial<MacroDef> = {}): MacroDef {
  return {
    id: 'spawn_at',
    schemaVersion: 1,
    version: 3,
    kind: 'component',
    family: 'effect',
    slots: [],
    body: {
      op: 'spawn_soldier',
      params: {
        tile: { kind: 'hole', name: 'target' },
        force: { kind: 'literal', value: 1 },
        strength: { kind: 'literal', value: 1 },
        movement: { kind: 'literal', value: false },
      },
    },
    display: { label: '在目标生成兵', template: [{ kind: 'text', text: '生成兵' }] },
    ...overrides,
  };
}

describe('宏实例草稿', () => {
  it('hole 生成默认字面量，版本 pin 固定', () => {
    const macro = hintMacro();
    expect(deriveMacroHoles(macro).holes).toEqual([{ name: 'target', types: ['tile'] }]);
    const draft = createMacroDraft(macro, makeIds(), { context: 'map' });
    expect(draft).toMatchObject({ kind: 'macro', macroId: 'spawn_at', version: 3 });
    expect(draft.params.target).toMatchObject({ kind: 'literal', type: 'tile', value: 0 });
  });

  it('instance ⇄ ComponentNode round-trip', () => {
    const draft = createMacroDraft(hintMacro(), makeIds());
    const node = toComponent(draft);
    expect(node).toMatchObject({ kind: 'macro', macroId: 'spawn_at', version: 3 });
    const back = fromComponent(node, makeIds());
    expect(back).toMatchObject({ kind: 'macro', macroId: 'spawn_at', version: 3 });
    expect(toComponent(back as typeof draft)).toEqual(node);
  });

  it('多类型 hole 使用 holeDefaults', () => {
    const macro = hintMacro({
      body: {
        op: 'show_text',
        params: {
          text_id: { kind: 'literal', value: 'hint' },
          text: { kind: 'literal', value: '提示' },
          placement: { kind: 'hole', name: 'where' },
        },
      },
      holeDefaults: { where: 'tile' },
    });
    expect(deriveMacroHoles(macro).holes).toEqual([
      { name: 'where', types: ['position', 'tile'] },
    ]);
    const draft = createMacroDraft(macro, makeIds());
    expect(draft.params.where).toMatchObject({ kind: 'literal', type: 'tile' });
  });
});
