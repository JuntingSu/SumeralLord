// 地形规则默认模板：本格用「当前坐标」+ 零偏移表达，提交后必须能通过地形校验。
import { describe, expect, it } from 'vitest';
import type { ComponentNodeObject } from '@dl/shared';
import { validateTerrainRulesV4 } from '@dl/shared';
import { makeDefaultRule } from '../../src/editor/trigger/editor/hosts/TerrainTriggerEditorHost';

function tileOf(node: ComponentNodeObject): ComponentNodeObject {
  const tile = node.params.tile;
  expect(tile?.kind).toBe('value');
  if (tile?.kind !== 'value') throw new Error('missing tile');
  return tile.node as ComponentNodeObject;
}

describe('地形默认规则', () => {
  it('条件与效果的 tile 都是 relative_tile(anchor: self_tile, dqr: 0,0)', () => {
    const rule = makeDefaultRule([]);
    const when = rule.when as ComponentNodeObject;
    expect(when.op).toBe('soldier_enter');
    const relative = tileOf(when);
    expect(relative.op).toBe('relative_tile');
    expect((relative.params.anchor as { node?: ComponentNodeObject }).node?.op).toBe('self_tile');
    expect(relative.params.dqr).toMatchObject({ kind: 'literal', value: { q: 0, r: 0 } });

    const spawn = rule.effects[0] as ComponentNodeObject;
    expect(spawn.op).toBe('spawn_soldier');
    expect(tileOf(spawn).op).toBe('relative_tile');
  });

  it('默认规则零错误', () => {
    expect(validateTerrainRulesV4([makeDefaultRule([])])).toEqual([]);
  });
});
