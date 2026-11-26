// 展示期"首次出现"：同一 id 只在第一处算定义，其余算引用。
import { describe, expect, it } from 'vitest';
import type { TriggerDefV4 } from '@dl/shared';
import {
  emptyDoc,
  type EditorDoc,
  type EditorNode,
} from '../../src/editor/trigger/editor/model/types';
import {
  collectTriggerTextIds,
  firstLiteralOwners,
  isFirstLiteralUse,
} from '../../src/editor/trigger/editor/model/first-use';

function showText(uid: string, textId: string | undefined, text = ''): EditorNode {
  return {
    kind: 'component',
    uid,
    family: 'effect',
    op: 'show_text',
    params: {
      text_id:
        textId === undefined
          ? { kind: 'hole', name: 'tid' }
          : { kind: 'literal', type: 'textId', value: textId },
      text: { kind: 'literal', type: 'string', value: text },
    },
    slots: {},
  };
}

function docWith(effects: EditorNode[], condition: EditorNode | null = null): EditorDoc {
  return { ...emptyDoc(), condition, effects };
}

describe('firstLiteralOwners', () => {
  it('按文档顺序记录每个 id 的首次出现节点', () => {
    const doc = docWith([showText('e1', 'welcome'), showText('e2', 'welcome'), showText('e3', 'other')]);
    const owners = firstLiteralOwners(doc, 'text_id');
    expect(owners.get('welcome')).toBe('e1');
    expect(owners.get('other')).toBe('e3');
    expect(isFirstLiteralUse(doc, doc.effects[0], 'text_id')).toBe(true);
    expect(isFirstLiteralUse(doc, doc.effects[1], 'text_id')).toBe(false);
  });

  it('条件区先于效果区', () => {
    const doc = docWith([showText('e1', 'welcome')], showText('c1', 'welcome'));
    expect(firstLiteralOwners(doc, 'text_id').get('welcome')).toBe('c1');
    expect(isFirstLiteralUse(doc, doc.effects[0], 'text_id')).toBe(false);
  });

  it('槽位子节点就地展开，先父后子', () => {
    const branch: EditorNode = {
      kind: 'component',
      uid: 'if1',
      family: 'condition',
      op: 'if',
      params: {},
      slots: { then: showText('n1', 'nested') },
    };
    const doc = docWith([branch, showText('e2', 'nested')]);
    expect(firstLiteralOwners(doc, 'text_id').get('nested')).toBe('n1');
    expect(isFirstLiteralUse(doc, doc.effects[1], 'text_id')).toBe(false);
  });

  it('非字面量与空 id 不参与判定', () => {
    const doc = docWith([showText('e1', undefined), showText('e2', '')]);
    expect(firstLiteralOwners(doc, 'text_id').size).toBe(0);
    // 还没填 id：按"定义"展示，内容参数才填得了
    expect(isFirstLiteralUse(doc, doc.effects[0], 'text_id')).toBe(true);
    expect(isFirstLiteralUse(doc, doc.effects[1], 'text_id')).toBe(true);
  });

  it('同一 doc 复用缓存，不影响结果', () => {
    const doc = docWith([showText('e1', 'welcome'), showText('e2', 'welcome')]);
    const first = firstLiteralOwners(doc, 'text_id');
    expect(firstLiteralOwners(doc, 'text_id')).toBe(first);
  });

  it('命名空间前缀里已声明过：本文档首次出现也算引用', () => {
    const doc = docWith([showText('e1', 'welcome')]);
    const node = doc.effects[0];
    expect(isFirstLiteralUse(doc, node, 'text_id')).toBe(true);
    expect(isFirstLiteralUse(doc, node, 'text_id', new Set(['welcome']))).toBe(false);
    expect(isFirstLiteralUse(doc, node, 'text_id', new Set(['other']))).toBe(true);
  });
});

describe('collectTriggerTextIds', () => {
  it('按 when → effects（含槽位子节点）收集文本 id', () => {
    const trigger = {
      id: 't1',
      when: { op: 'turn_start', params: {} },
      effects: [
        { op: 'show_text', params: { text_id: { kind: 'literal', value: 'welcome' } } },
        {
          op: 'if',
          params: {},
          slots: {
            then: {
              op: 'show_choice_text',
              params: { text_id: { kind: 'literal', value: 'choice' } },
            },
          },
        },
        // 非字面量 / 空串不计数
        { op: 'show_text', params: { text_id: { kind: 'literal', value: '' } } },
      ],
    } as unknown as TriggerDefV4;
    expect([...collectTriggerTextIds(trigger)]).toEqual(['welcome', 'choice']);
  });
});
