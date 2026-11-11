// P5.1 草稿模型：ComponentNode ⇄ Draft、uid/cid、树操作、触发器转换。
import { describe, expect, it } from 'vitest';
import type { ComponentNodeObject, TriggerDefV4 } from '@dl/shared';
import {
  cloneDraft,
  collectDraftCids,
  collectDrafts,
  fromComponent,
  fromTriggerDef,
  isDraftMacro,
  removeDraftComponent,
  toComponent,
  toTriggerDef,
  type DraftIds,
} from '../src/editor/trigger/model/draft';

function ids(): DraftIds {
  let uid = 1;
  let cid = 1;
  return {
    nextUid: () => uid++,
    nextCid: () => `c${cid++}`,
  };
}

const condition: ComponentNodeObject = {
  op: 'if',
  cid: 'c1',
  params: { test: { kind: 'literal', value: true } },
  slots: {
    then: {
      op: 'turn_start',
      params: { turn: { kind: 'literal', type: 'int', value: 1 } },
    },
    else: {
      op: 'state_assert',
      params: {
        path: { kind: 'literal', value: 'gamestate.turn' },
        cmp: { kind: 'literal', value: '=' },
        value: { kind: 'literal', value: 0 },
      },
    },
  },
};

const spawn: ComponentNodeObject = {
  op: 'spawn_soldier',
  cid: 'c2',
  params: {
    tile: { kind: 'literal', value: 0 },
    force: {
      kind: 'value',
      node: { op: 'ref_value', params: { cid: { kind: 'literal', value: 'c1' } } },
    },
    strength: { kind: 'literal', value: 1 },
    movement: { kind: 'literal', value: false },
  },
};

describe('草稿模型', () => {
  it('ComponentNode ⇄ Draft round-trip', () => {
    const generator = ids();
    expect(toComponent(fromComponent(condition, generator))).toEqual(condition);
    expect(toComponent(fromComponent(spawn, generator))).toEqual(spawn);
  });

  it('uid 唯一，cid 收集完整', () => {
    const generator = ids();
    const draft = fromComponent(condition, generator);
    const map = collectDrafts([draft]);
    expect(map.size).toBe(3);
    expect(new Set([...map.keys()]).size).toBe(3);
    expect([...collectDraftCids([draft])]).toEqual(['c1']);
    expect(isDraftMacro(draft)).toBe(false);
  });

  it('删除槽位子节点', () => {
    const generator = ids();
    const draft = fromComponent(condition, generator);
    const nodes = [...collectDrafts([draft]).values()];
    const thenNode = nodes.find((node) => !isDraftMacro(node) && node.op === 'turn_start');
    if (!thenNode) throw new Error('missing then');
    const next = removeDraftComponent([draft], thenNode.uid);
    expect(next).toHaveLength(1);
    const root = next[0];
    if (isDraftMacro(root)) throw new Error('unexpected macro');
    expect(root.slots?.then).toBeUndefined();
  });

  it('复制重映射 cid 与 ref_value 引用', () => {
    const selfRef: ComponentNodeObject = {
      op: 'ref_value',
      cid: 'c1',
      params: { cid: { kind: 'literal', value: 'c1' } },
    };
    const generator = ids();
    const draft = fromComponent(selfRef, generator);
    const clone = cloneDraft(draft, { nextUid: () => 50, nextCid: () => 'c2' }, true);
    if (isDraftMacro(clone)) throw new Error('unexpected macro');
    expect(clone.cid).toBe('c2');
    expect(clone.params.cid).toEqual({ kind: 'literal', value: 'c2' });

    const remapped = cloneDraft(draft, { nextUid: () => 99, nextCid: () => 'c9' }, true);
    if (isDraftMacro(remapped)) throw new Error('unexpected macro');
    expect(remapped.cid).toBe('c9');
    expect(remapped.params.cid).toEqual({ kind: 'literal', value: 'c9' });
  });

  it('TriggerDef ⇄ Draft round-trip', () => {
    const def: TriggerDefV4 = {
      id: 't',
      priority: 2,
      once: true,
      repeatable: false,
      when: condition,
      effects: [spawn],
      delay: { amount: 1, unit: 'intent' },
      components: [{ cid: 'c1', node: { op: 'current_player', params: {} } }],
    };
    const generator = ids();
    const draft = fromTriggerDef(def, generator);
    expect(draft.components).toHaveLength(1);
    expect(toTriggerDef(draft)).toEqual(def);
  });
});
