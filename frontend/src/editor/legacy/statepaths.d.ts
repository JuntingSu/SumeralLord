export interface LegacyStatePathDef {
  template: string;
  label: string;
  group: string;
  kind: string;
  params: readonly string[];
  nullable?: boolean;
}

declare const StatePaths: {
  GROUPS: Record<string, string>;
  DEFS: LegacyStatePathDef[];
  INTENTS: readonly string[];
  INTENT_LABELS: Record<string, string>;
  parse: (path: string) => { def: LegacyStatePathDef; args: Record<string, string> } | null;
  fill: (template: string, args: Record<string, string>) => string;
  validatePath: (path: string, ctx: unknown) => boolean;
  validateValue: (path: string, value: unknown, ctx: unknown) => boolean;
  validateKindValue: (kind: string, value: unknown, ctx: unknown, nullable?: boolean) => boolean;
  tokens: (text: string) => string[];
  validateText: (text: string, ctx: unknown) => boolean;
};

export default StatePaths;
