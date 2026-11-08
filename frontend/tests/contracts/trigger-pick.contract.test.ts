import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CATALOG } from '../../src/editor/legacy/catalog';
import {
  PICK_KIND_LABELS,
  boardPickValue,
  pickZoneOf,
  resolvePickKind,
  ruleOf,
  type PickKind,
} from '../../src/editor/trigger/pick-rules';

const fixturePath = fileURLToPath(new URL('../fixtures/trigger-pick.rules.json', import.meta.url));
const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as {
  paramRules: Record<string, PickKind>;
  zones: Record<PickKind, string>;
  expected: Array<{ stateKind: string; path: string; kind: PickKind }>;
  pathArgs: Array<{ key: string; kind: PickKind }>;
  placement: Array<{ placement: string; kind: PickKind }>;
};

const allParamTypes = [...new Set([...CATALOG.condition, ...CATALOG.effect].flatMap((d) => (d.params || []).map((p) => p.type)))];

describe('触发器吸附规则契约', () => {
  it('目录里的每个参数类型都有显式规则', () => {
    for (const type of allParamTypes) {
      expect(fixture.paramRules[type], `缺少 ${type} 的吸附规则`).toBeDefined();
      expect(resolvePickKind({ role: 'param', paramType: type })).toBe(fixture.paramRules[type]);
    }
  });

  it('每个 PickKind 的区域固定', () => {
    for (const [kind, zone] of Object.entries(fixture.zones) as Array<[PickKind, string]>) {
      expect(pickZoneOf(kind), kind).toBe(zone);
      expect(ruleOf(kind).zone).toBe(zone);
    }
  });

  it('state_assert 预期值映射', () => {
    for (const item of fixture.expected) {
      expect(resolvePickKind({ role: 'expected', stateKind: item.stateKind, path: item.path })).toBe(
        item.kind,
      );
    }
  });

  it('状态路径参数映射', () => {
    for (const item of fixture.pathArgs) {
      expect(resolvePickKind({ role: 'pathArg', key: item.key })).toBe(item.kind);
    }
  });

  it('placement 映射', () => {
    for (const item of fixture.placement) {
      expect(resolvePickKind({ role: 'placement', placement: item.placement as 'tile' | 'screen' })).toBe(
        item.kind,
      );
    }
  });

  it('棋盘取值', () => {
    const tile: [number, number, number] = [3, 1, 7];
    expect(boardPickValue('board.tile', tile, 12)).toBe(12);
    expect(boardPickValue('board.terrain', tile, 12)).toBe(3);
    expect(boardPickValue('board.strength', tile, 12)).toBe(7);
    expect(boardPickValue('list.force', tile, 12)).toBeNull();
    expect(boardPickValue('board.tile', undefined, 12)).toBeNull();
  });

  it('每个 PickKind 都有提示文案', () => {
    for (const kind of Object.keys(fixture.zones) as PickKind[]) {
      expect(PICK_KIND_LABELS[kind]).toBeDefined();
    }
  });
});
