// gamestate 字段注册系统：每条路径自己声明数据来源、值类型、参数与唯一可量化维度。
// 断言的输出类型（bool / List<维度类型>）完全由这里推导，编辑器与实例都不允许修改。
import type { GameState } from '../game/types.js';
import type { TypeId } from './model.js';
import { listOf } from './types/catalog.js';

/** 语义种类：只用于显示与取值校验；类型一律以字段声明的 `type` 为准。 */
export type GamestateKind =
  | 'int'
  | 'bool'
  | 'text'
  | 'phase'
  | 'terrain'
  | 'difficulty'
  | 'seat'
  | 'owner'
  | 'intent'
  | 'textVisible';

export type GamestateGroup = 'global' | 'force' | 'tile' | 'fog' | 'trigger' | 'text' | 'var';

export interface GamestateParamDef {
  /** 模板里的占位名，如 seat */
  name: string;
  /** 参数值的类型 */
  type: TypeId;
  /** 该维度是否可被量化：有且最多一个为 true */
  enumerable: boolean;
}

export interface GamestateFieldDef {
  /** 路径模板，同时是注册表的唯一键 */
  template: string;
  /** 下拉/列表里的显示名 */
  label: string;
  group: GamestateGroup;
  kind: GamestateKind;
  /** 值类型（断言比较对象 / 值组件输出） */
  type: TypeId;
  /** 取值可能为 null */
  nullable?: boolean;
  params: GamestateParamDef[];
  /** 数据来源 */
  get: (state: GameState, args: Record<string, string>) => unknown;
}

/** kind → 声明类型的规范映射；注册期校验两者一致，避免一份数据两套口径。 */
export const GAMESTATE_KIND_TYPES: Readonly<Record<GamestateKind, TypeId>> = {
  int: 'int',
  bool: 'bool',
  text: 'string',
  phase: 'phase',
  terrain: 'terrain',
  difficulty: 'difficulty',
  seat: 'seat',
  owner: 'owner',
  intent: 'intentType',
  textVisible: 'bool',
};

const FIELDS = new Map<string, GamestateFieldDef>();
const ORDER: string[] = [];

export function registerGamestateField(def: GamestateFieldDef): void {
  if (FIELDS.has(def.template)) throw new Error(`gamestate 字段重复：${def.template}`);
  FIELDS.set(def.template, def);
  ORDER.push(def.template);
}

export function findGamestateField(template: string): GamestateFieldDef | undefined {
  return FIELDS.get(template);
}

export function allGamestateFields(): readonly GamestateFieldDef[] {
  return ORDER.map((template) => FIELDS.get(template) as GamestateFieldDef);
}

function resolveField(fieldOrTemplate: GamestateFieldDef | string): GamestateFieldDef | undefined {
  return typeof fieldOrTemplate === 'string' ? findGamestateField(fieldOrTemplate) : fieldOrTemplate;
}

/** nullable 白名单：目前只支持 owner（它本身就是可空 seat）。 */
export function gamestateSupported(def: GamestateFieldDef): boolean {
  return !def.nullable || def.kind === 'owner';
}

export function gamestateValueType(fieldOrTemplate: GamestateFieldDef | string): TypeId | undefined {
  return resolveField(fieldOrTemplate)?.type;
}

export function gamestateArgTypes(
  fieldOrTemplate: GamestateFieldDef | string,
): Record<string, TypeId> | undefined {
  const field = resolveField(fieldOrTemplate);
  if (!field) return undefined;
  const types: Record<string, TypeId> = {};
  for (const param of field.params) types[param.name] = param.type;
  return types;
}

export function gamestateParamType(
  fieldOrTemplate: GamestateFieldDef | string,
  name: string,
): TypeId | undefined {
  return resolveField(fieldOrTemplate)?.params.find((param) => param.name === name)?.type;
}

/** 可量化维度：字段唯一声明为 enumerable 的参数。 */
export function gamestateQuantifier(
  fieldOrTemplate: GamestateFieldDef | string,
): GamestateParamDef | undefined {
  return resolveField(fieldOrTemplate)?.params.find((param) => param.enumerable);
}

/** 量化后产出的列表类型；没有可量化维度则为 undefined。 */
export function gamestateListType(fieldOrTemplate: GamestateFieldDef | string): TypeId | undefined {
  const quantifier = gamestateQuantifier(fieldOrTemplate);
  return quantifier ? listOf(quantifier.type) : undefined;
}

export interface GamestateRegistryIssue {
  code: string;
  message: string;
}

const TOKEN_RE = /\{([a-zA-Z]+)\}/g;

/** 注册表自检：模板/参数/类型一致性。 */
export function validateGamestateRegistry(): GamestateRegistryIssue[] {
  const issues: GamestateRegistryIssue[] = [];
  const seen = new Set<string>();
  for (const field of allGamestateFields()) {
    const base = field.template;
    if (seen.has(field.template)) issues.push({ code: 'gamestate.duplicate', message: `${base}: 模板重复` });
    seen.add(field.template);
    if (!field.label) issues.push({ code: 'gamestate.label', message: `${base}: 缺少显示名` });
    if (!field.type) issues.push({ code: 'gamestate.type', message: `${base}: 缺少值类型` });
    if (field.type !== GAMESTATE_KIND_TYPES[field.kind]) {
      issues.push({
        code: 'gamestate.type_mismatch',
        message: `${base}: kind ${field.kind} 应声明 type ${GAMESTATE_KIND_TYPES[field.kind]}，实际 ${field.type}`,
      });
    }

    const names = field.params.map((param) => param.name);
    if (new Set(names).size !== names.length) {
      issues.push({ code: 'gamestate.param_duplicate', message: `${base}: 参数名重复` });
    }
    const enumerable = field.params.filter((param) => param.enumerable);
    if (enumerable.length > 1) {
      issues.push({ code: 'gamestate.enumerable_many', message: `${base}: 可量化维度最多一个` });
    }

    const tokens = [...field.template.matchAll(TOKEN_RE)].map((match) => match[1]);
    if (tokens.length !== names.length || tokens.some((token, index) => token !== names[index])) {
      issues.push({ code: 'gamestate.param_template', message: `${base}: 声明参数与模板占位不一致` });
    }
  }
  return issues;
}
