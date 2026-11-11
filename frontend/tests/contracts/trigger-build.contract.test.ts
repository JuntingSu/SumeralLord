import { describe, expect, it } from 'vitest';
import { CATALOG, defOf, type CatalogParam } from '../../src/editor/legacy/catalog';
import { makeTriggerEnv } from '../helpers/trigger-env';

function sampleValue(param: CatalogParam, patch = false): string {
  if (patch) {
    if (param.type === 'bool') return 'true';
    if (param.type === 'difficulty') return String((param.values || [1])[0]);
    if (param.type === 'text') return 'X';
    return String(Math.max(param.min ?? 1, 1));
  }
  if (param.values?.length) return String(param.values[0]);
  if (param.def !== undefined && param.def !== '' && param.def !== 'unchanged') return param.def;
  switch (param.type) {
    case 'tile':
      return '1';
    case 'int':
      return String(Math.max(param.min ?? 1, 1));
    case 'flag':
      return '1';
    case 'text':
      return 'hello';
    case 'force':
      return '1';
    case 'seat':
      return '1';
    case 'owner':
      return '1';
    case 'team':
      return '1';
    case 'difficulty':
      return '1';
    case 'trigger':
      return 't1';
    case 'bool':
      return 'true';
    case 'phase':
      return 'ACTION';
    case 'terrain':
      return '0';
    case 'compare':
      return '=';
    case 'tileFogMode':
      return 'fog';
    case 'position':
      return 'top';
    case 'placement':
      return 'screen:top-right';
    case 'tileList':
      return '1, 2';
    case 'seatList':
    case 'orderEditor':
      return '1, 2';
    case 'statePath':
      return 'gamestate.turn';
    case 'stateValue':
      return '1';
    case 'valueMode':
    case 'varValueMode':
      return 'literal';
    case 'operator':
      return '+';
    case 'textId':
      return 'text_01';
    case 'varId':
      return 'v1';
    case 'textEditor':
      return 'hello';
    default:
      return '1';
  }
}

function fillNode(defOp: string, kind: 'condition' | 'effect') {
  const env = makeTriggerEnv();
  const def = defOf(kind, defOp);
  if (!def) throw new Error(`未知 op ${defOp}`);
  const node = env.model.newNode(def.op, kind);
  for (const p of def.params || []) {
    if (p.patch) continue;
    node.params[p.key] = sampleValue(p);
  }
  // 特殊字段
  if (def.op === 'state_assert') {
    node.params.path = 'gamestate.turn';
    node.params.cmp = '=';
    node.params.value_mode = 'literal';
    node.params.value = '1';
    node.filterArgs = {};
  }
  if (def.op === 'declare') {
    node.params.var_id = 'v1';
    node.params.init = '1';
    node.params.init_mode = 'literal';
  }
  if (def.op === 'change') {
    node.params.var_id = 'v1';
    node.params.operator = '+';
    node.params.param = '1';
    node.params.param_mode = 'literal';
  }
  if (def.op === 'show_text' || def.op === 'show_choice_text') {
    node.params.text_id = 'text_01';
    node.params.text = 'hello';
    node.params.placement = 'screen:top-right';
    if (def.op === 'show_choice_text') node.choiceOptions = ['A'];
  }
  if (def.branches) {
    if (kind === 'condition') {
      const child = env.model.newNode('turn_start', 'condition');
      child.params.turn = 'any';
      node.children = [child];
    } else {
      const child = env.model.newNode('remove_soldier', 'effect');
      child.params.tile = '2';
      node.children = [child];
    }
  }
  const patchParams = (def.params || []).filter((p) => p.patch);
  if (patchParams.length) {
    node.patchKey = patchParams[0].key;
    node.params[node.patchKey] = sampleValue(patchParams[0], true);
  }
  return { env, node };
}

describe('所有 op 的构建冒烟契约', () => {
  it.each(CATALOG.condition.filter((d) => !d.group).map((d) => d.op))(
    '条件 op %s 可构建',
    (op) => {
      const { env, node } = fillNode(op, 'condition');
      const effect = env.model.newNode('remove_soldier', 'effect');
      effect.params.tile = '2';
      env.state.cond = [node];
      env.state.eff = [effect];
      const trigger = env.build.buildTrigger();
      expect((trigger.when as Record<string, unknown>).op).toBe(op);
    },
  );

  it.each(CATALOG.effect.map((d) => d.op))('效果 op %s 可构建', (op) => {
    const { env, node } = fillNode(op, 'effect');
    const condition = env.model.newNode('turn_start', 'condition');
    condition.params.turn = 'any';
    env.state.cond = [condition];
    env.state.eff = [node];
    const trigger = env.build.buildTrigger();
    expect((trigger.effects as Array<Record<string, unknown>>)[0].op).toBe(op);
  });

  it('and/or/not 组合可构建', () => {
    for (const op of ['and', 'or'] as const) {
      const env = makeTriggerEnv();
      const group = env.model.newNode(op, 'condition');
      const a = env.model.newNode('turn_start', 'condition');
      const b = env.model.newNode('turn_start', 'condition');
      group.children = [a, b];
      const effect = env.model.newNode('remove_soldier', 'effect');
      effect.params.tile = '1';
      env.state.cond = [group];
      env.state.eff = [effect];
      const when = env.build.buildTrigger().when as Record<string, unknown>;
      expect(when.op).toBe(op);
      expect((when.items as unknown[]).length).toBe(2);
    }

    const env = makeTriggerEnv();
    const group = env.model.newNode('not', 'condition');
    group.children = [env.model.newNode('turn_start', 'condition')];
    const effect = env.model.newNode('remove_soldier', 'effect');
    effect.params.tile = '1';
    env.state.cond = [group];
    env.state.eff = [effect];
    expect((env.build.buildTrigger().when as Record<string, unknown>).op).toBe('not');
  });
});
