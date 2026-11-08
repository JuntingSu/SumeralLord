import { describe, expect, it } from 'vitest';
import { STATE_PATH_DEFS, TRIGGER_INTENT_TYPES } from '@dl/shared';
import StatePaths from '../src/editor/legacy/statepaths';

const SP = StatePaths as unknown as {
  DEFS: typeof STATE_PATH_DEFS;
  INTENTS: readonly string[];
  parse: (path: string) => { def: { template: string }; args: Record<string, string> } | null;
  fill: (template: string, args: Record<string, string>) => string;
  validatePath: (path: string, ctx: unknown) => boolean;
  validateKindValue: (kind: string, value: unknown, ctx: unknown, nullable?: boolean) => boolean;
  validateText: (text: string, ctx: unknown) => boolean;
};

const ctx = {
  total: 10,
  seats: new Set([1, 2]),
  ids: new Set(['t1']),
  texts: new Set(['text_01']),
  vars: new Set(['v1']),
};

describe('legacy statepaths 适配 shared', () => {
  it('DEFS/INTENTS 直接来自 shared', () => {
    expect(SP.DEFS).toBe(STATE_PATH_DEFS);
    expect([...SP.INTENTS]).toEqual([...TRIGGER_INTENT_TYPES]);
  });

  it('parse/fill/validate 与 shared 语义一致', () => {
    const parsed = SP.parse('gamestate.tiles.3.terrain');
    expect(parsed?.def.template).toBe('gamestate.tiles.{tile}.terrain');
    expect(parsed?.args.tile).toBe('3');
    expect(SP.fill('gamestate.tiles.{tile}.terrain', { tile: '3' })).toBe(
      'gamestate.tiles.3.terrain',
    );
    expect(SP.validatePath('gamestate.tiles.3.terrain', ctx)).toBe(true);
    expect(SP.validatePath('gamestate.tiles.99.terrain', ctx)).toBe(false);
    expect(SP.validatePath('gamestate.vars.v1', ctx)).toBe(true);
    expect(SP.validatePath('gamestate.vars.missing', ctx)).toBe(false);
    expect(SP.validateKindValue('terrain', 0, ctx)).toBe(true);
    expect(SP.validateKindValue('terrain', 2, ctx)).toBe(false);
    expect(SP.validateKindValue('owner', null, ctx, true)).toBe(true);
    expect(SP.validateText('值 {gamestate.tiles.1.terrain}', ctx)).toBe(true);
    expect(SP.validateText('值 {gamestate.tiles.99.terrain}', ctx)).toBe(false);
  });
});
