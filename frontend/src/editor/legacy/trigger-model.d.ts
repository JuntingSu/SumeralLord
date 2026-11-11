export interface TriggerDraftNode {
  uid: number;
  cid: string;
  kind: 'condition' | 'effect';
  op: string;
  params: Record<string, string>;
  children: TriggerDraftNode[];
  elseChildren?: TriggerDraftNode[];
  patchKey?: string;
  refs?: Record<string, unknown>;
  filterArgs?: Record<string, unknown>;
  specialValues?: Record<string, unknown>;
  textIdOrigin?: string;
  choiceOptions?: string[];
}

export function createTriggerModel(deps: Record<string, unknown>): {
  newNode: (op: string, kind: 'condition' | 'effect') => TriggerDraftNode;
  padSeq: (n: number) => string;
  nextTriggerId: () => string;
  collectTextIds: () => Set<string>;
  collectVarIds: () => Set<string>;
  nextTextId: () => string;
  findTextDefinition: (textId: unknown, excludeNode?: TriggerDraftNode) => unknown;
  findChoiceTextDefinition: (textId: unknown, excludeNode?: TriggerDraftNode) => unknown;
  encodePlacement: (placement: unknown) => string;
  dslToNode: (obj: unknown, kind?: 'condition' | 'effect') => TriggerDraftNode;
  walk: (list: TriggerDraftNode[], fn: (node: TriggerDraftNode, list: TriggerDraftNode[], index: number) => boolean) => boolean;
  findEntry: (uid: number) => { node: TriggerDraftNode; list: TriggerDraftNode[]; index: number } | null;
  isAncestor: (uid: number, node: TriggerDraftNode) => boolean;
};
