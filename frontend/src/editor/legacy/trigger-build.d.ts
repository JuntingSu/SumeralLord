export function createTriggerBuild(deps: Record<string, unknown>): {
  ctxOf: (map: unknown) => unknown;
  buildNodeRefs: (node: unknown, def: unknown, ctx: unknown) => Record<string, unknown>;
  buildLeaf: (node: unknown, ctx: unknown) => Record<string, unknown>;
  buildEffect: (node: unknown, ctx: unknown) => Record<string, unknown>;
  buildCondition: (node: unknown, ctx: unknown) => Record<string, unknown>;
  buildTrigger: () => Record<string, unknown>;
  collectEditorConditions: () => unknown[];
  editorConditionFilterType: (node: unknown, seen?: Set<number>) => string | null;
  conditionCandidates: (type: string) => unknown[];
  allConditionCandidates: () => unknown[];
  boolConditionCandidates: () => unknown[];
  collectTextIdRenames: () => Map<string, string>;
  renameTextToken: (text: string, renames: Map<string, string>) => string;
  applyTextIdRenamesToCondition: (cond: unknown, renames: Map<string, string>) => void;
  applyTextIdRenamesToEffect: (effect: unknown, renames: Map<string, string>) => void;
  applyTextIdRenamesToTrigger: (trigger: unknown, renames: Map<string, string>) => void;
};
