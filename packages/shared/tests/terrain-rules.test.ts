// 地形触发器规则：校验、相对坐标工具与变量收集。
import { describe, expect, it } from 'vitest';
import {
  allowedTerrainTileKeys,
  collectTerrainVarIds,
  normalizeRelativeTiles,
  relativeTileKey,
  standardReachOffsets,
  validateTerrainRules,
  stateKindCompatibleWithTerrainParam,
  type TerrainRule,
  type TerrainRuleCondition,
  type TerrainRuleEffect,
} from '../src/index.js';

const ALLOWED = allowedTerrainTileKeys(standardReachOffsets(), standardReachOffsets());

function validRule(overrides: Partial<TerrainRule> = {}): TerrainRule {
  return {
    id: 'r1',
    priority: 10,
    once: false,
    repeatable: false,
    when: {
      op: 'and',
      items: [
        { op: 'soldier_enter' },
        {
          op: 'or',
          items: [
            { op: 'turn_start', turn: 'any' },
            { op: 'phase_start', force: 'player', phase: 'ACTION', turn: 1 },
          ],
        },
        { op: 'not', item: { op: 'var_assert', var_id: 'x', cmp: '>=', value: 0 } },
        {
          op: 'soldier_assert',
          tile: { q: 0, r: 0 },
          attr: 'isLinked',
          cmp: '=',
          value: true,
        },
      ],
    },
    effects: [
      {
        op: 'update_soldier',
        tiles: [{ q: 0, r: 0 }],
        patch: { strength: 2, owner: 1, movement: true },
      },
      {
        op: 'spawn_soldier',
        tiles: [{ q: 1, r: 0 }],
        force: 'next_after_player',
        strength: 1,
        movement: false,
      },
      { op: 'remove_soldier', tiles: [{ q: -1, r: 0 }] },
      { op: 'declare', var_id: 'x', init: 0 },
      { op: 'change', var_id: 'x', operator: '+', param: 1 },
      { op: 'set_tile_fog', tiles: [{ q: 0, r: 1 }], mode: 'flip' },
      { op: 'clear_force', force: 'player' },
      {
        op: 'update_force',
        force: 2,
        patch: {
          name: '怪',
          flag: 'unchanged',
          team: 'unchanged',
          points: 'unchanged',
          computer: 'unchanged',
        },
      },
    ],
    ...overrides,
  };
}

describe('地形触发器规则校验', () => {
  it('接受包含全部条件/效果的合法规则', () => {
    expect(validateTerrainRules([validRule()], { allowedTiles: ALLOWED })).toBeNull();
  });

  it('接受空规则列表', () => {
    expect(validateTerrainRules([], { allowedTiles: ALLOWED })).toBeNull();
  });

  it('拒绝重复 id、空效果与未知 op', () => {
    expect(
      validateTerrainRules([validRule(), validRule()], { allowedTiles: ALLOWED }),
    ).not.toBeNull();
    expect(
      validateTerrainRules([validRule({ effects: [] })], { allowedTiles: ALLOWED }),
    ).not.toBeNull();
    expect(
      validateTerrainRules(
        [validRule({ when: { op: 'mystery' } as never })],
        { allowedTiles: ALLOWED },
      ),
    ).not.toBeNull();
    expect(
      validateTerrainRules(
        [validRule({ effects: [{ op: 'mystery' } as never] })],
        { allowedTiles: ALLOWED },
      ),
    ).not.toBeNull();
  });

  it('拒绝非法阶段、变量与兵断言', () => {
    expect(
      validateTerrainRules(
        [
          validRule({
            when: { op: 'phase_end', force: 'any', phase: 'FLY' as never, turn: 'any' },
          }),
        ],
        { allowedTiles: ALLOWED },
      ),
    ).not.toBeNull();
    expect(
      validateTerrainRules(
        [
          validRule({
            when: { op: 'var_assert', var_id: '', cmp: '=', value: 0 },
          }),
        ],
        { allowedTiles: ALLOWED },
      ),
    ).not.toBeNull();
    expect(
      validateTerrainRules(
        [
          validRule({
            when: {
              op: 'soldier_assert',
              tile: { q: 0, r: 0 },
              attr: 'hasMovement',
              cmp: '>',
              value: true,
            } as never,
          }),
        ],
        { allowedTiles: ALLOWED },
      ),
    ).not.toBeNull();
  });

  it('拒绝不在本格/出入邻居内的相对坐标与重复目标', () => {
    const outside: TerrainRule = validRule({
      effects: [{ op: 'remove_soldier', tiles: [{ q: 2, r: 0 }] }],
    });
    expect(validateTerrainRules([outside], { allowedTiles: ALLOWED })).not.toBeNull();

    const duplicate: TerrainRule = validRule({
      effects: [
        { op: 'remove_soldier', tiles: [{ q: 0, r: 0 }, { q: 0, r: 0 }] },
      ],
    });
    expect(validateTerrainRules([duplicate], { allowedTiles: ALLOWED })).not.toBeNull();

    expect(
      validateTerrainRules(
        [
          validRule({
            when: {
              op: 'soldier_assert',
              tile: { q: 3, r: 0 },
              attr: 'strength',
              cmp: '=',
              value: 1,
            },
          }),
        ],
        { allowedTiles: ALLOWED },
      ),
    ).not.toBeNull();
  });

  it('拒绝无实际修改的 patch 与非法效果参数', () => {
    expect(
      validateTerrainRules(
        [
          validRule({
            effects: [
              {
                op: 'update_soldier',
                tiles: [{ q: 0, r: 0 }],
                patch: { strength: 'unchanged', owner: 'unchanged', movement: 'unchanged' },
              },
            ],
          }),
        ],
        { allowedTiles: ALLOWED },
      ),
    ).not.toBeNull();
    expect(
      validateTerrainRules(
        [
          validRule({
            effects: [
              {
                op: 'spawn_soldier',
                tiles: [{ q: 0, r: 0 }],
                force: 'any' as never,
                strength: 0,
                movement: true,
              },
            ],
          }),
        ],
        { allowedTiles: ALLOWED },
      ),
    ).not.toBeNull();
    expect(
      validateTerrainRules(
        [
          validRule({
            effects: [{ op: 'change', var_id: 'x', operator: '%' as never, param: 1 }],
          }),
        ],
        { allowedTiles: ALLOWED },
      ),
    ).not.toBeNull();
    expect(
      validateTerrainRules(
        [
          validRule({
            effects: [{ op: 'set_tile_fog', tiles: [{ q: 0, r: 0 }], mode: 'x' as never }],
          }),
        ],
        { allowedTiles: ALLOWED },
      ),
    ).not.toBeNull();
    expect(
      validateTerrainRules(
        [
          validRule({
            effects: [
              {
                op: 'update_force',
                force: 'player',
                patch: {
                  name: 'unchanged',
                  flag: 'unchanged',
                  team: 'unchanged',
                  points: 'unchanged',
                  computer: 'unchanged',
                },
              },
            ],
          }),
        ],
        { allowedTiles: ALLOWED },
      ),
    ).not.toBeNull();
  });

  it('拒绝非法延迟、超深条件与超量规则', () => {
    expect(
      validateTerrainRules(
        [validRule({ delay: { amount: 0, unit: 'turn' } })],
        { allowedTiles: ALLOWED },
      ),
    ).not.toBeNull();

    let nested: TerrainRuleCondition = { op: 'soldier_enter' };
    for (let i = 0; i < 6; i++) nested = { op: 'not', item: nested };
    expect(
      validateTerrainRules([validRule({ when: nested })], { allowedTiles: ALLOWED }),
    ).not.toBeNull();

    const many = Array.from({ length: 65 }, (_, i) => validRule({ id: `r${i}` }));
    expect(validateTerrainRules(many, { allowedTiles: ALLOWED })).not.toBeNull();
  });
});

describe('地形规则当前值 refs', () => {
  const withWhen = (when: TerrainRuleCondition) => validRule({ when });
  const withEffect = (effect: TerrainRuleEffect) => validRule({ effects: [effect] });
  const ok = (rule: TerrainRule) => validateTerrainRules([rule], { allowedTiles: ALLOWED });

  it('接受条件标量参数的当前值', () => {
    expect(
      ok(withWhen({ op: 'turn_start', turn: 0, refs: { turn: { gamestate: 'gamestate.turn' } } })),
    ).toBeNull();
    expect(
      ok(
        withWhen({
          op: 'phase_start',
          force: 'bad' as never,
          phase: 'bad' as never,
          turn: 0,
          refs: {
            force: { gamestate: 'gamestate.currentSeat' },
            phase: { gamestate: 'gamestate.phase' },
            turn: { gamestate: 'gamestate.turn' },
          },
        }),
      ),
    ).toBeNull();
    expect(
      ok(
        withWhen({
          op: 'var_assert',
          var_id: 'x',
          cmp: '=',
          value: 0,
          refs: { value: { gamestate: 'gamestate.turn' } },
        }),
      ),
    ).toBeNull();
    expect(
      ok(
        withWhen({
          op: 'soldier_assert',
          tile: { q: 0, r: 0 },
          attr: 'strength',
          cmp: '=',
          value: 0,
          refs: {
            value: {
              gamestate: 'gamestate.tiles.{tile}.soldier.strength',
              args: { tile: { q: 1, r: 0 } },
            },
          },
        }),
      ),
    ).toBeNull();
    expect(
      ok(
        withWhen({
          op: 'soldier_assert',
          tile: { q: 0, r: 0 },
          attr: 'hasMovement',
          cmp: '=',
          value: false,
          refs: {
            value: {
              gamestate: 'gamestate.tiles.{tile}.soldier.hasMovement',
              args: { tile: { q: 0, r: 0 } },
            },
          },
        }),
      ),
    ).toBeNull();
  });

  it('接受效果标量参数的当前值，并允许字面量非法', () => {
    expect(
      ok(
        withEffect({
          op: 'update_soldier',
          tiles: [{ q: 0, r: 0 }],
          patch: { strength: 'unchanged', owner: 'unchanged', movement: 'unchanged' },
          refs: { strength: { gamestate: 'gamestate.turn' } },
        }),
      ),
    ).toBeNull();
    expect(
      ok(
        withEffect({
          op: 'spawn_soldier',
          tiles: [{ q: 0, r: 0 }],
          force: 'bad' as never,
          strength: 0,
          movement: 'bad' as never,
          refs: {
            force: { gamestate: 'gamestate.currentSeat' },
            strength: { gamestate: 'gamestate.turn' },
            movement: { gamestate: 'gamestate.finished' },
          },
        }),
      ),
    ).toBeNull();
    expect(
      ok(withEffect({ op: 'declare', var_id: 'x', init: 0, refs: { init: { gamestate: 'gamestate.turn' } } })),
    ).toBeNull();
    expect(
      ok(
        withEffect({
          op: 'change',
          var_id: 'x',
          operator: '+',
          param: 0,
          refs: { param: { gamestate: 'gamestate.turn' } },
        }),
      ),
    ).toBeNull();
    expect(
      ok(withEffect({ op: 'clear_force', force: 'bad' as never, refs: { force: { gamestate: 'gamestate.currentSeat' } } })),
    ).toBeNull();
    expect(
      ok(
        withEffect({
          op: 'update_force',
          force: 'bad' as never,
          patch: {
            name: 'unchanged',
            flag: 'unchanged',
            team: 'unchanged',
            points: 'unchanged',
            computer: 'unchanged',
          },
          refs: {
            force: { gamestate: 'gamestate.currentSeat' },
            points: { gamestate: 'gamestate.turn' },
            name: { gamestate: 'gamestate.forces.{seat}.name', args: { seat: 1 } },
          },
        }),
      ),
    ).toBeNull();
  });

  it('拒绝不支持当前值的参数与类型不匹配', () => {
    expect(
      ok(withEffect({ op: 'remove_soldier', tiles: [{ q: 0, r: 0 }], refs: { tiles: { gamestate: 'gamestate.turn' } } })),
    ).not.toBeNull();
    expect(
      ok(withWhen({ op: 'soldier_enter', refs: { value: { gamestate: 'gamestate.turn' } } })),
    ).not.toBeNull();
    expect(
      ok(withWhen({ op: 'turn_start', turn: 'any', refs: { turn: { gamestate: 'gamestate.phase' } } })),
    ).not.toBeNull();
    expect(
      ok(
        withWhen({
          op: 'soldier_assert',
          tile: { q: 0, r: 0 },
          attr: 'isLinked',
          cmp: '=',
          value: true,
          refs: { value: { gamestate: 'gamestate.turn' } },
        }),
      ),
    ).not.toBeNull();
    expect(
      ok(
        withEffect({
          op: 'update_force',
          force: 'player',
          patch: { name: 'unchanged', flag: 'unchanged', team: 'unchanged', points: 0, computer: 'unchanged' },
          refs: { name: { gamestate: 'gamestate.turn' } },
        }),
      ),
    ).not.toBeNull();
    expect(
      ok(withEffect({ op: 'set_tile_fog', tiles: [{ q: 0, r: 0 }], mode: 'fog', refs: { mode: { gamestate: 'gamestate.turn' } } })),
    ).not.toBeNull();
  });

  it('当前值中的地块参数必须使用 qr 且在本格/出入邻居内', () => {
    const base = (ref: unknown) =>
      withWhen({
        op: 'soldier_assert',
        tile: { q: 0, r: 0 },
        attr: 'strength',
        cmp: '=',
        value: 0,
        refs: { value: ref as never },
      });

    expect(ok(base({ gamestate: 'gamestate.tiles.0.soldier.strength' }))).not.toBeNull();
    expect(ok(base({ gamestate: 'gamestate.tiles.{tile}.soldier.strength' }))).not.toBeNull();
    expect(
      ok(
        base({
          gamestate: 'gamestate.tiles.{tile}.soldier.strength',
          args: { tile: { q: 2, r: 0 } },
        }),
      ),
    ).not.toBeNull();
    expect(
      ok(
        base({
          gamestate: 'gamestate.tiles.{tile}.soldier.strength',
          args: { tile: { any: true } },
        }),
      ),
    ).not.toBeNull();
    expect(
      ok(
        base({
          gamestate: 'gamestate.tiles.{tile}.soldier.strength',
          args: { tile: { q: 1, r: 0 }, seat: 1 },
        }),
      ),
    ).not.toBeNull();
  });

  it('状态类型与参数种类的兼容映射', () => {
    expect(stateKindCompatibleWithTerrainParam('int', 'int')).toBe(true);
    expect(stateKindCompatibleWithTerrainParam('phase', 'int')).toBe(false);
    expect(stateKindCompatibleWithTerrainParam('bool', 'bool')).toBe(true);
    expect(stateKindCompatibleWithTerrainParam('seat', 'force')).toBe(true);
    expect(stateKindCompatibleWithTerrainParam('phase', 'phase')).toBe(true);
    expect(stateKindCompatibleWithTerrainParam('text', 'text')).toBe(true);
    expect(stateKindCompatibleWithTerrainParam('difficulty', 'difficulty')).toBe(true);
  });
});

describe('相对坐标工具', () => {
  it('allowedTerrainTileKeys 包含本格与入/出邻居', () => {
    const allowed = allowedTerrainTileKeys([{ dq: 1, dr: 0 }], [{ dq: 0, dr: -1 }]);
    expect([...allowed].sort()).toEqual(['0,0', '0,-1', '1,0'].sort());
    expect(allowed.has('0,0')).toBe(true);
  });

  it('normalizeRelativeTiles 去重并按 (q,r) 排序', () => {
    expect(
      normalizeRelativeTiles([
        { q: 1, r: 0 },
        { q: -1, r: 1 },
        { q: 1, r: 0 },
        { q: 0, r: 0 },
      ]),
    ).toEqual([
      { q: -1, r: 1 },
      { q: 0, r: 0 },
      { q: 1, r: 0 },
    ]);
    expect(relativeTileKey({ q: 2, r: -3 })).toBe('2,-3');
  });

  it('collectTerrainVarIds 汇总并排序声明的变量', () => {
    const rules = [
      validRule({ id: 'a', effects: [{ op: 'declare', var_id: 'b', init: 0 }] }),
      validRule({ id: 'c', effects: [{ op: 'change', var_id: 'a', operator: '+', param: 1 }] }),
    ];
    expect(collectTerrainVarIds(rules)).toEqual(['a', 'b']);
  });
});
