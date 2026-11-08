import { createTriggerBuild } from '../../src/editor/legacy/trigger-build';
import { createTriggerModel, type TriggerDraftNode } from '../../src/editor/legacy/trigger-model';
import { createTriggerParamHelpers } from '../../src/editor/legacy/trigger-params';

export const PHASES = ['PREPARE', 'ACTION', 'ADD_POINT', 'END'];
export const TERRAINS = [0, 1, 3, 4, 5];
export const AI_LEVELS = [1, 2, 3, 255];

export function makeTriggerEnv() {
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
    triggers: [
      {
        id: 't1',
        effects: [{ op: 'declare', var_id: 'v1' }],
      },
    ] as Array<Record<string, unknown>>,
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
