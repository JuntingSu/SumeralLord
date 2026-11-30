// annotation-view.test.ts — 工作台视图：读请求 / 写 human / unable / 不可修改 / 坏行 / 分页 / 增量
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { TERRAIN } from '@dl/shared';
import { RunStore, type RunMeta } from '../lib/store.js';
import { DEFAULT_PARAMS } from '../lib/params.js';
import { AnnotationView } from '../lib/annotation/view.js';
import { soldier, state1v1 } from './helpers.js';

const P = TERRAIN.PLAIN;
const C = TERRAIN.CITY;
const dirs: string[] = [];

afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

function makeRun(): string {
  const rootState = state1v1({
    rows: 1,
    columns: 4,
    tiles: [
      { terrain: C, soldier: soldier(1, 5, true) },
      { terrain: P, soldier: soldier(2, 3, false) },
      { terrain: P },
      { terrain: C, soldier: soldier(1, 2, true) },
    ],
    currentSeat: 2,
    phase: 'ACTION',
    points: [3, 0],
  });
  const meta: RunMeta = {
    v: 1,
    run: 'annot-test',
    map: { path: 'map', rows: 1, columns: 4, seats: [1, 2] },
    engine: { rules: 'rules-v2' },
    identity: { v: 1, pointsMax: 1024, hash: 'sha256-128' },
    score: { v: 1, kind: 'doom+ratio' },
    search: { ...DEFAULT_PARAMS, N: 2 },
    rootId: 0,
    rootState,
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'annot-view-'));
  dirs.push(dir);
  const store = RunStore.create(dir, meta);
  store.emit({ k: 'req', node: 0, turn: 1, state: '', at: new Date().toISOString() });
  store.close();
  return dir;
}

function events(dir: string): Array<Record<string, unknown>> {
  return fs
    .readFileSync(path.join(dir, 'events.jsonl'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .flatMap((l) => {
      try {
        return [JSON.parse(l) as Record<string, unknown>];
      } catch {
        return [];
      }
    });
}

const terrain = [C, P, P, C];

describe('AnnotationView', () => {
  it('列出待标注局面，并给出视角方的棋盘', () => {
    const view = new AnnotationView(makeRun(), terrain);
    const snap = view.snapshot(false);

    expect(snap.counts).toEqual({ total: 1, pending: 1, labeled: 0, unable: 0, closed: 0 });
    expect(snap.items).toHaveLength(1);

    const item = snap.items[0]!;
    expect(item.node).toBe(0);
    expect(item.status).toBe('pending');
    expect(item.label).toBeNull();
    expect(item.board.mover).toBe(1); // currentSeat=2 → 刚行动方为 1
    expect(item.board.currentSeat).toBe(2);
    expect(item.board.points).toEqual({ '1': 3, '2': 0 });
    expect(item.board.soldiers).toHaveLength(3);
  });

  it('提交「优」写入 human 事件，局面离池且不可修改', () => {
    const dir = makeRun();
    const view = new AnnotationView(dir, terrain);
    view.submit(0, '优', 'tester');

    expect(view.counts()).toEqual({ total: 1, pending: 0, labeled: 1, unable: 0, closed: 0 });
    expect(view.snapshot(false).items).toHaveLength(0);
    expect(view.snapshot(true).items[0]).toMatchObject({ node: 0, status: 'labeled', label: 1 });

    expect(events(dir).some((e) => e.k === 'human' && e.node === 0 && e.v === 1 && e.by === 'tester')).toBe(true);
    expect(() => view.submit(0, '劣', 'tester')).toThrow(/不可修改/);
  });

  it('提交「无法评价」写入 unable 事件，状态为废弃', () => {
    const dir = makeRun();
    const view = new AnnotationView(dir, terrain);
    view.submit(0, '无法评价', 'tester');

    expect(view.counts()).toEqual({ total: 1, pending: 0, labeled: 0, unable: 1, closed: 0 });
    expect(view.snapshot(true).items[0]).toMatchObject({ node: 0, status: 'unable', label: null });
    expect(events(dir).some((e) => e.k === 'unable' && e.node === 0)).toBe(true);
  });

  it('未知节点拒绝提交；新实例能读到已标注状态', () => {
    const dir = makeRun();
    const view = new AnnotationView(dir, terrain);
    expect(() => view.submit(99, '优', 'tester')).toThrow(/未知局面/);

    view.submit(0, '劣', 'tester');
    const reopened = new AnnotationView(dir, terrain);
    expect(reopened.snapshot(true).items[0]).toMatchObject({ node: 0, status: 'labeled', label: 2 });
  });

  it('运行目录缺 meta 时返回错误而不是抛异常', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'annot-view-empty-'));
    dirs.push(dir);
    const view = new AnnotationView(dir, terrain);
    const snap = view.snapshot(false);
    expect(snap.error).toBeTruthy();
    expect(view.meta().error).toBeTruthy();
    expect(snap.items).toHaveLength(0);
  });

  it('events.jsonl 末尾有半行时仍可用，且后续提交不黏连', () => {
    const dir = makeRun();
    fs.appendFileSync(path.join(dir, 'events.jsonl'), '{"k":"human","node":0,"v":1');

    const view = new AnnotationView(dir, terrain);
    const snap = view.snapshot(false);
    expect(snap.error).toBeUndefined();
    expect(snap.counts.pending).toBe(1);

    view.submit(0, '优', 'tester');
    expect(view.counts()).toMatchObject({ pending: 0, labeled: 1 });
    expect(events(dir).some((e) => e.k === 'human' && e.node === 0 && e.v === 1 && e.by === 'tester')).toBe(true);
  });

  it('分页：limit/offset 只影响 items，total/counts 是全量', () => {
    const dir = makeRun();
    const view = new AnnotationView(dir, terrain);
    const p0 = view.snapshot(false, 1, 0);
    expect(p0.items).toHaveLength(1);
    expect(p0.total).toBe(1);
    const p1 = view.snapshot(false, 1, 1);
    expect(p1.items).toHaveLength(0);
    expect(p1.total).toBe(1);
    expect(p1.counts.pending).toBe(1);
  });

  it('外部写入的 human 事件会被增量 tail 看到（不重开图）', () => {
    const dir = makeRun();
    const view = new AnnotationView(dir, terrain);
    expect(view.counts().pending).toBe(1);

    fs.appendFileSync(
      path.join(dir, 'events.jsonl'),
      JSON.stringify({ k: 'human', node: 0, v: 2, by: 'other', at: new Date().toISOString() }) + '\n',
    );

    expect(view.counts()).toEqual({ total: 1, pending: 0, labeled: 1, unable: 0, closed: 0 });
    expect(view.snapshot(true).items[0]).toMatchObject({ node: 0, status: 'labeled', label: 2 });
  });
});
