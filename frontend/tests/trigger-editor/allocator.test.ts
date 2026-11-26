// 载入既有内容时必须续接 uid：否则新节点/新内部触发器会领到重复 id。
// 这是「结构里两个触发器同时高亮、点第二个不切换」的根因。
import { describe, expect, it } from 'vitest';
import {
  createAllocator,
  createSeededAllocator,
  emptyDoc,
} from '../../src/editor/trigger/editor/model/types';
import { createDocAllocator, docIds } from '../../src/editor/trigger/editor/model/nodes';
import type { EditorDoc } from '../../src/editor/trigger/editor/model/types';
import {
  emptyBody,
  emptyTriggerMacroDraft,
} from '../../src/editor/trigger/macro-editor/trigger-mode/session';

describe('uid 分配器续接', () => {
  it('从既有 uid / cid 的最大序号继续', () => {
    const alloc = createSeededAllocator(['n1', 'tb_n7', 'n3'], ['v2', 'v9']);
    expect(alloc.nextUid()).toBe('n8');
    expect(alloc.nextCid()).toBe('v10');
  });

  it('空集合等价于全新分配器', () => {
    const alloc = createSeededAllocator();
    expect(alloc.nextUid()).toBe('n1');
    expect(alloc.nextUid()).toBe('n2');
  });

  it('按文档内容续接，新节点不与既有节点撞车', () => {
    const doc: EditorDoc = { ...emptyDoc(), condition: null };
    const ids = createAllocator();
    doc.values.push({
      kind: 'component',
      family: 'value',
      op: 'self_tile',
      uid: ids.nextUid(),
      cid: ids.nextCid(),
      params: {},
    } as EditorDoc['values'][number]);
    const alloc = createDocAllocator(doc);
    expect(alloc.nextUid()).not.toBe(doc.values[0].uid);
    expect(alloc.nextCid()).not.toBe('v1');
  });

  it('触发器组合：续接后新增的内部触发器不复用已有 uid', () => {
    // 页面里用 createAllocator() 造出的初始草稿
    const init = emptyTriggerMacroDraft(createAllocator(), '演示');
    const first = init.draft.triggers[0];

    // 会话挂载时的续接逻辑（与 useTriggerMacroDraft 一致）
    const uids: string[] = [];
    const cids: string[] = [];
    for (const body of init.draft.triggers) {
      uids.push(body.uid);
      const ids = docIds(body.doc);
      uids.push(...ids.uids);
      cids.push(...ids.cids);
    }
    const alloc = createSeededAllocator(uids, cids);

    const second = emptyBody(alloc, 'T2');
    const third = emptyBody(alloc, 'T3');
    expect(new Set([first.uid, second.uid, third.uid]).size).toBe(3);
  });
});
