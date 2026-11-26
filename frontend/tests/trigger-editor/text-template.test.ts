// 文本 picker 的纯逻辑：字段清单、参数默认值、token 拼装与预览文案。
import { describe, expect, it } from 'vitest';
import type { MapView } from '@dl/shared';
import { parseStateTextTokens } from '@dl/shared';
import type { EditorParam } from '../../src/editor/trigger/editor/model/types';
import {
  buildTextFields,
  buildTextToken,
  initialTextArgs,
  textTokenLabel,
} from '../../src/editor/trigger/editor/pickers/text-template';

const stubMap = {
  seats: () => [{ value: 2, label: 'P2 曹操' }],
  tiles: () => [{ value: 5, label: '(5)' }],
  containsTile: (tile: number) => Number.isInteger(tile) && tile >= 0 && tile < 20,
} as unknown as MapView;

function fieldOf(template: string) {
  const found = buildTextFields().find((entry) => entry.template === template);
  if (!found) throw new Error(`缺少字段 ${template}`);
  return found;
}

function literal(type: string, value: unknown): EditorParam {
  return { kind: 'literal', type, value } as EditorParam;
}

describe('buildTextFields', () => {
  it('覆盖所有非空白的 gamestate 字段并带上分组与参数类型', () => {
    const fields = buildTextFields();
    expect(fields.length).toBeGreaterThan(10);
    expect(fieldOf('gamestate.turn')).toMatchObject({ label: '当前回合', group: 'global', args: [] });

    const points = fieldOf('gamestate.forces.{seat}.points');
    expect(points.group).toBe('force');
    expect(points.args).toEqual([{ name: 'seat', label: '势力', type: 'seat' }]);
  });

  it('nullable 白名单外的字段不出现', () => {
    const templates = buildTextFields().map((entry) => entry.template);
    expect(templates).not.toContain('gamestate.controlledSeat');
    expect(templates).not.toContain('gamestate.tiles.{tile}.soldier.strength');
  });
});

describe('initialTextArgs', () => {
  it('按类型默认值给出参数（有地图时取第一个域值）', () => {
    const args = initialTextArgs(fieldOf('gamestate.tiles.{tile}.terrain'), 'map', stubMap);
    expect(args.tile).toEqual({ kind: 'literal', type: 'tile', value: 0 });
  });

  it('无地图时不臆造参数', () => {
    expect(initialTextArgs(fieldOf('gamestate.forces.{seat}.points'), 'macro', null)).toEqual({});
  });
});

describe('buildTextToken', () => {
  it('无参数模板直接包花括号', () => {
    expect(buildTextToken(fieldOf('gamestate.turn'), {})).toBe('{gamestate.turn}');
  });

  it('参数值填进路径', () => {
    expect(
      buildTextToken(fieldOf('gamestate.forces.{seat}.points'), { seat: literal('seat', 2) }),
    ).toBe('{gamestate.forces.2.points}');
  });

  it('参数缺失或空串时不给 token', () => {
    const field = fieldOf('gamestate.forces.{seat}.points');
    expect(buildTextToken(field, {})).toBeNull();
    expect(buildTextToken(field, { seat: literal('seat', '') })).toBeNull();
    // 值组件/参数洞写不进静态文本
    expect(
      buildTextToken(field, { seat: { kind: 'hole', name: 'who' } as EditorParam }),
    ).toBeNull();
  });
});

describe('textTokenLabel', () => {
  it('合法 token 显示字段名与参数', () => {
    const [token] = parseStateTextTokens('{gamestate.forces.2.points}');
    expect(textTokenLabel(token)).toBe('势力点数（seat 2）');
  });

  it('未知路径给出提示', () => {
    const [token] = parseStateTextTokens('{gamestate.nope}');
    expect(textTokenLabel(token)).toBe('未知路径');
  });
});
