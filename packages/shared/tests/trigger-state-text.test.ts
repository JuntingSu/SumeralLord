// 文本 gamestate token：路径模板 + 参数 → 可插入 token；文本 token 反解析。
import { describe, expect, it } from 'vitest';
import { parseStateTextTokens, stateTextToken } from '../src/trigger/index.js';

describe('stateTextToken', () => {
  it('无参数模板直接包花括号', () => {
    expect(stateTextToken('gamestate.turn', {})).toBe('{gamestate.turn}');
  });

  it('参数模板按值填充', () => {
    expect(stateTextToken('gamestate.forces.{seat}.name', { seat: '2' })).toBe(
      '{gamestate.forces.2.name}',
    );
    expect(stateTextToken('gamestate.tiles.{tile}.soldier.strength', { tile: '12' })).toBe(
      '{gamestate.tiles.12.soldier.strength}',
    );
    expect(stateTextToken('gamestate.triggerRuntime.firedCounts.{trigger}', { trigger: 't:1' })).toBe(
      '{gamestate.triggerRuntime.firedCounts.t:1}',
    );
  });
});

describe('parseStateTextTokens', () => {
  it('解析出路径、字段与参数', () => {
    const tokens = parseStateTextTokens('第 {gamestate.turn} 回合，{gamestate.forces.2.name}');
    expect(tokens.map((token) => token.path)).toEqual([
      'gamestate.turn',
      'gamestate.forces.2.name',
    ]);
    expect(tokens[0].def?.label).toBe('当前回合');
    expect(tokens[1].args).toEqual({ seat: '2' });
    expect(tokens.every((token) => token.valid)).toBe(true);
  });

  it('未知路径与非白名单 nullable 字段标为非法', () => {
    const tokens = parseStateTextTokens('{gamestate.nope} {gamestate.tiles.0.soldier.strength}');
    expect(tokens[0]).toMatchObject({ def: null, valid: false });
    expect(tokens[1].path).toBe('gamestate.tiles.0.soldier.strength');
    expect(tokens[1].valid).toBe(false);
  });

  it('普通花括号文本不算变量', () => {
    expect(parseStateTextTokens('{普通} 文本')).toEqual([]);
  });
});
