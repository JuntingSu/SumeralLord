import { describe, expect, it } from 'vitest';
import { createTriggerModel, type TriggerDraftNode } from '../src/editor/legacy/trigger-model';
import { createTriggerBuild } from '../src/editor/legacy/trigger-build';
import { createTriggerParamHelpers } from '../src/editor/legacy/trigger-params';

const PHASES = ['PREPARE', 'ACTION', 'ADD_POINT', 'END'];
const TERRAINS = [0, 1, 3, 4, 5];
const AI_LEVELS = [1, 2, 3, 255];

function makeEnv() {
  let uid = 1;
  let cid = 1;
  const state = {
    editing: {
      id: 'trigger_01',
      isNew: true,
      priority: 0,
      onceMode: 'once' as const,
      delay: null as null | { amount: number; unit: 'intent' | 'turn' | 'round' },
      src: undefined as Record<string, unknown> | undefined,
    },
    cond: [] as TriggerDraftNode[],
    eff: [] as TriggerDraftNode[],
    free: [] as TriggerDraftNode[],
  };
  const map = {
    row: 5,
    column: 5,
    player_list: [
      { seat: 1, name: 'A', team: 1 },
      { seat: 2, name: 'B', team: 2 },
    ],
    triggers: [] as Array<Record<string, unknown>>,
  };
  const params = createTriggerParamHelpers({
    PHASES,
    TERRAINS,
    TERRAIN_ALIASES: { 虚空: 5, 平原: 0, 海洋: 3, 山地: 4, 据点: 1 },
    SCREEN_POSITIONS: [
      'top',
      'center',
      'bottom',
      'left',
      'right',
      'top-left',
      'top-right',
      'bottom-left',
      'bottom-right',
    ],
    AI_LEVELS,
  });
  const model = createTriggerModel({
    getState: () => state,
    getMap: () => map,
    nextUid: () => uid++,
    nextCid: () => `c${cid++}`,
    registerCid: () => undefined,
    patchParamsOf: (def: { params?: Array<{ patch?: boolean }> } | null) =>
      (def?.params || []).filter((p) => p.patch),
    patchDefaultValue: (p: { unchanged?: boolean; def?: string }) => (p.unchanged ? 'unchanged' : (p.def ?? '')),
    specialPathComponent: (path: string) => ({ mode: 'state', path }),
  });
  const mapStateCtx = () => ({
    total: map.row * map.column,
    seats: [...map.player_list].sort((a, b) => a.seat - b.seat),
    ids: (map.triggers || []).map((t) => String(t.id)),
    texts: [...model.collectTextIds()],
    vars: [...model.collectVarIds()],
  });
  const defaultPathArg = (
    kind: string,
    ctx: { seats: Array<{ seat: number }>; texts?: string[]; vars?: string[]; ids?: string[] },
  ) => {
    if (kind === 'seat') return ctx.seats.length ? String(ctx.seats[0].seat) : 'player';
    if (kind === 'tile') return '0';
    if (kind === 'int') return '0';
    if (kind === 'text') return ctx.texts?.[0] ?? '';
    if (kind === 'var') return ctx.vars?.[0] ?? '';
    return ctx.ids?.[0] ?? '';
  };
  const build = createTriggerBuild({
    getState: () => state,
    getMap: () => map,
    convertParam: params.convertParam,
    refKindOf: params.refKindOf,
    refFilterType: params.refFilterType,
    isListRefKind: params.isListRefKind,
    refStateKindOk: params.refStateKindOk,
    pathArgFilterType: params.pathArgFilterType,
    mapStateCtx,
    defaultPathArg,
    specialPathComponent: (path: string) => ({ mode: 'state', path }),
    specialComponentPath: () => null,
    findTextDefinition: model.findTextDefinition,
    findChoiceTextDefinition: model.findChoiceTextDefinition,
    encodePlacement: model.encodePlacement,
    collectTextIds: model.collectTextIds,
    collectVarIds: model.collectVarIds,
    PHASES,
    TERRAINS,
    AI_LEVELS,
  });
  return { state, map, model, build, params };
}

describe('legacy 触发器构建（判定不变）', () => {
  it('基础条件 + 效果生成 TriggerDef', () => {
    const { state, map, model, build } = makeEnv();
    const cond = model.newNode('turn_start', 'condition');
    cond.params.turn = 'any';
    const eff = model.newNode('remove_soldier', 'effect');
    eff.params.tile = '2';
    state.cond = [cond];
    state.eff = [eff];
    const trigger = build.buildTrigger();
    expect(trigger).toMatchObject({
      id: 'trigger_01',
      priority: 0,
      once: true,
      repeatable: false,
      when: { op: 'turn_start', turn: 'any' },
      effects: [{ op: 'remove_soldier', tile: 2 }],
    });
    expect(map.triggers).toEqual([]);
  });

  it('state_assert 模板/args/字面量', () => {
    const { state, model, build } = makeEnv();
    const cond = model.newNode('state_assert', 'condition');
    cond.params.path = 'gamestate.tiles.{tile}.terrain';
    cond.params.cmp = '=';
    cond.params.value_mode = 'literal';
    cond.params.value = '0';
    cond.filterArgs = { tile: '3' };
    const eff = model.newNode('remove_soldier', 'effect');
    eff.params.tile = '4';
    state.cond = [cond];
    state.eff = [eff];
    expect(build.buildTrigger().when).toMatchObject({
      op: 'state_assert',
      path: 'gamestate.tiles.{tile}.terrain',
      args: { tile: 3 },
      cmp: '=',
      value: 0,
    });
  });

  it('state_assert changed 不带预期值', () => {
    const { state, model, build } = makeEnv();
    const cond = model.newNode('state_assert', 'condition');
    cond.params.path = 'gamestate.turn';
    cond.params.cmp = 'changed';
    const eff = model.newNode('remove_soldier', 'effect');
    eff.params.tile = '1';
    state.cond = [cond];
    state.eff = [eff];
    const when = build.buildTrigger().when as Record<string, unknown>;
    expect(when.cmp).toBe('changed');
    expect('value' in when).toBe(false);
    expect('value_ref' in when).toBe(false);
  });

  it('patch 效果至少一项，其余 unchanged', () => {
    const { state, model, build } = makeEnv();
    const cond = model.newNode('turn_start', 'condition');
    const eff = model.newNode('update_soldier', 'effect');
    eff.params.tile = '2';
    eff.patchKey = 'strength';
    eff.params.strength = '7';
    state.cond = [cond];
    state.eff = [eff];
    const effect = (build.buildTrigger().effects as Array<Record<string, unknown>>)[0];
    expect(effect.patch).toEqual({ strength: 7, owner: 'unchanged', movement: 'unchanged' });
  });

  it('缺参报旧版错误文案', () => {
    const { state, model, build } = makeEnv();
    const cond = model.newNode('turn_start', 'condition');
    const eff = model.newNode('remove_soldier', 'effect');
    state.cond = [cond];
    state.eff = [eff];
    expect(() => build.buildTrigger()).toThrow('请填写「地块」');
  });

  it('保留 src 未知字段并删除 class', () => {
    const { state, model, build } = makeEnv();
    state.editing.src = { id: 'trigger_01', class: 'old', custom: 1 };
    const cond = model.newNode('turn_start', 'condition');
    const eff = model.newNode('remove_soldier', 'effect');
    eff.params.tile = '2';
    state.cond = [cond];
    state.eff = [eff];
    const trigger = build.buildTrigger();
    expect(trigger.custom).toBe(1);
    expect('class' in trigger).toBe(false);
  });

  it('文本 id 改名同步引用', () => {
    const { state, model, build } = makeEnv();
    const text = model.newNode('show_text', 'effect');
    text.textIdOrigin = 'text_01';
    text.params.text_id = 'text_02';
    state.eff = [text];
    const renames = build.collectTextIdRenames();
    expect(renames.get('text_01')).toBe('text_02');
    const other = {
      when: { op: 'state_assert', path: 'gamestate.texts.text_01.visible', cmp: '=' },
      effects: [{ op: 'hide_text', text_id: 'text_01' }],
    };
    build.applyTextIdRenamesToTrigger(other, renames);
    expect((other.when as Record<string, unknown>).path).toBe('gamestate.texts.text_02.visible');
    expect((other.effects[0] as Record<string, unknown>).text_id).toBe('text_02');
    expect(build.renameTextToken('{gamestate.texts.text_01.option}', renames)).toBe(
      '{gamestate.texts.text_02.option}',
    );
  });
});
