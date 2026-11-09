export interface TriggerParamHelperOptions {
  PHASES: string[];
  TERRAINS: number[];
  TERRAIN_ALIASES: Record<string, number>;
  SCREEN_POSITIONS: string[];
  AI_LEVELS: number[];
}

export function createTriggerParamHelpers(opts: TriggerParamHelperOptions): {
  convertParam: (param: { key: string; type: string; label: string; [key: string]: unknown }, raw: string, ctx: unknown) => unknown;
  refKindOf: (node: { op: string }, param: { key: string; type: string } | undefined) => string | null;
  refFilterType: (kind: string | null) => string | null;
  isListRefKind: (kind: string | null) => boolean;
  refStateKindOk: (stateKind: string, kind: string | null) => boolean;
  pathArgFilterType: (key: string) => string | null;
  pathArgStateKindOk: (stateKind: string, key: string) => boolean;
};
