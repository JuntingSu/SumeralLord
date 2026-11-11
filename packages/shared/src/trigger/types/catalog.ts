// 类型目录（§2.2）：23 个具名类型 + List/Any/Nullable 构造子。
// 约束：类型 id 稳定；新增类型 additive，重命名/删除必须 bump 地图 schema。
import type { DomainSourceKey } from '../domains.js';
import type { LiteralValue, TypeDef, TypeEnumValue, TypeId } from '../model.js';

type TypeInput = Omit<Partial<TypeDef>, 'id' | 'label' | 'shape'> &
  Pick<TypeDef, 'id' | 'label' | 'shape'>;

function def(input: TypeInput): TypeDef {
  return {
    supertypes: [],
    enumerable: false,
    ordered: false,
    runtimeType: 'number',
    widget: 'text',
    literalAllowed: true,
    requiresMap: false,
    ...input,
  };
}

function enumValues(values: Array<[string | number, string]>): TypeEnumValue[] {
  return values.map(([value, label], index) => ({ value, label, order: index }));
}

const PHASE_VALUES = enumValues([
  ['PREPARE', '准备'],
  ['ACTION', '行动'],
  ['ADD_POINT', '加点'],
  ['END', '结束'],
]);

const DIFFICULTY_VALUES = enumValues([
  [1, '简单'],
  [2, '普通'],
  [3, '困难'],
  [255, '休闲'],
]);

const POSITION_VALUES = enumValues([
  [1, '上'],
  [2, '右上'],
  [3, '右'],
  [4, '右下'],
  [5, '下'],
  [6, '左下'],
  [7, '左'],
  [8, '左上'],
  [9, '中'],
]);

const FOG_MODE_VALUES = enumValues([
  ['fog', '强制迷雾'],
  ['open', '强制开放'],
  ['global', '跟随全局'],
  ['flip', '取反'],
]);

const OPERATOR_VALUES = enumValues([
  ['+', '+'],
  ['-', '-'],
  ['*', '*'],
  ['/', '/'],
  ['=', '='],
]);

const COMPARE_VALUES = enumValues([
  ['=', '='],
  ['!=', '!='],
  ['>', '>'],
  ['<', '<'],
  ['>=', '>='],
  ['<=', '<='],
  ['changed', '变化'],
]);

const INTENT_TYPE_VALUES = enumValues([
  ['MOVE', '移动'],
  ['ATTACK', '进攻'],
  ['ADD_POINT', '加点'],
  ['SWITCH_PHASE', '切换阶段'],
  ['SURRENDER', '投降'],
  ['CHOOSE_TEXT', '选择文本'],
]);

const STATE_AT_VALUES = enumValues([
  ['current', '当前'],
  ['before', '前态'],
]);

/** 具名类型表；List/Any/Nullable 由 getTypeDef 动态构造。 */
export const NAMED_TYPES: Readonly<Record<TypeId, TypeDef>> = {
  bool: def({
    id: 'bool',
    label: '布尔',
    shape: 'primitive',
    enumerable: true,
    runtimeType: 'boolean',
    default: false,
    widget: 'toggle',
  }),
  int: def({
    id: 'int',
    label: '整数',
    shape: 'primitive',
    ordered: true,
    runtimeType: 'number',
    default: 0,
    widget: 'number',
  }),
  string: def({
    id: 'string',
    label: '文本',
    shape: 'primitive',
    runtimeType: 'string',
    default: '',
    widget: 'text',
  }),
  tile: def({
    id: 'tile',
    label: '地块',
    shape: 'primitive',
    supertypes: ['int'],
    enumerable: true,
    ordered: true,
    runtimeType: 'number',
    default: 0,
    defaultProvider: 'map',
    domainSource: 'map.tiles',
    widget: 'tilePicker',
    requiresMap: true,
  }),
  relativeTile: def({
    id: 'relativeTile',
    label: '相对地块',
    shape: 'primitive',
    supertypes: ['tile'],
    runtimeType: 'object',
    default: { q: 0, r: 0 },
    widget: 'relativeTilePicker',
  }),
  seat: def({
    id: 'seat',
    label: '势力',
    shape: 'primitive',
    supertypes: ['int', 'owner'],
    enumerable: true,
    ordered: true,
    runtimeType: 'number',
    defaultProvider: 'map',
    domainSource: 'map.seats',
    widget: 'seatPicker',
    requiresMap: true,
  }),
  owner: def({
    id: 'owner',
    label: '归属',
    shape: 'primitive',
    nullable: true,
    enumerable: true,
    runtimeType: 'number',
    default: null,
    defaultProvider: 'map',
    domainSource: 'map.owners',
    widget: 'ownerPicker',
    requiresMap: true,
  }),
  team: def({
    id: 'team',
    label: '队伍',
    shape: 'primitive',
    supertypes: ['int'],
    enumerable: true,
    ordered: true,
    runtimeType: 'number',
    defaultProvider: 'map',
    domainSource: 'map.teams',
    widget: 'teamPicker',
    requiresMap: true,
  }),
  flag: def({
    id: 'flag',
    label: '旗帜',
    shape: 'primitive',
    supertypes: ['int'],
    enumerable: true,
    ordered: true,
    runtimeType: 'number',
    default: 0,
    defaultProvider: 'map',
    domainSource: 'map.flags',
    widget: 'flagPicker',
    requiresMap: true,
  }),
  terrain: def({
    id: 'terrain',
    label: '地形',
    shape: 'primitive',
    supertypes: ['int'],
    enumerable: true,
    ordered: true,
    runtimeType: 'number',
    defaultProvider: 'map',
    domainSource: 'map.terrains',
    widget: 'terrainPicker',
    requiresMap: true,
  }),
  difficulty: def({
    id: 'difficulty',
    label: 'AI 难度',
    shape: 'enum',
    supertypes: ['int'],
    enumerable: true,
    ordered: true,
    runtimeType: 'number',
    values: DIFFICULTY_VALUES,
    default: 2,
    widget: 'select',
  }),
  phase: def({
    id: 'phase',
    label: '阶段',
    shape: 'enum',
    supertypes: ['string'],
    enumerable: true,
    runtimeType: 'string',
    values: PHASE_VALUES,
    default: 'PREPARE',
    widget: 'select',
  }),
  triggerId: def({
    id: 'triggerId',
    label: '触发器',
    shape: 'primitive',
    supertypes: ['string'],
    enumerable: true,
    runtimeType: 'string',
    defaultProvider: 'map',
    domainSource: 'map.triggers',
    widget: 'triggerPicker',
    requiresMap: true,
  }),
  textId: def({
    id: 'textId',
    label: '文本',
    shape: 'primitive',
    supertypes: ['string'],
    enumerable: true,
    runtimeType: 'string',
    defaultProvider: 'generated',
    domainSource: 'map.texts',
    widget: 'textPicker',
    requiresMap: true,
  }),
  varId: def({
    id: 'varId',
    label: '变量',
    shape: 'primitive',
    supertypes: ['string'],
    enumerable: true,
    runtimeType: 'string',
    defaultProvider: 'generated',
    domainSource: 'map.vars',
    widget: 'varPicker',
    requiresMap: true,
  }),
  statePath: def({
    id: 'statePath',
    label: '状态路径',
    shape: 'primitive',
    runtimeType: 'string',
    default: 'gamestate.turn',
    domainSource: 'gamestate.paths',
    widget: 'statePathPicker',
    literalAllowed: false,
  }),
  valueCid: def({
    id: 'valueCid',
    label: '值引用',
    shape: 'primitive',
    runtimeType: 'string',
    defaultProvider: 'map',
    domainSource: 'editor.valueCids',
    widget: 'valueCidPicker',
    literalAllowed: false,
  }),
  position: def({
    id: 'position',
    label: '方位',
    shape: 'enum',
    supertypes: ['int'],
    enumerable: true,
    runtimeType: 'number',
    values: POSITION_VALUES,
    default: 2,
    widget: 'positionPicker',
  }),
  fogMode: def({
    id: 'fogMode',
    label: '迷雾模式',
    shape: 'enum',
    supertypes: ['string'],
    enumerable: true,
    runtimeType: 'string',
    values: FOG_MODE_VALUES,
    default: 'fog',
    widget: 'select',
  }),
  operator: def({
    id: 'operator',
    label: '运算符',
    shape: 'enum',
    supertypes: ['string'],
    enumerable: true,
    runtimeType: 'string',
    values: OPERATOR_VALUES,
    default: '+',
    widget: 'select',
  }),
  compare: def({
    id: 'compare',
    label: '比较',
    shape: 'enum',
    supertypes: ['string'],
    enumerable: true,
    runtimeType: 'string',
    values: COMPARE_VALUES,
    default: '=',
    widget: 'select',
  }),
  intentType: def({
    id: 'intentType',
    label: '意图类型',
    shape: 'enum',
    supertypes: ['string'],
    enumerable: true,
    runtimeType: 'string',
    values: INTENT_TYPE_VALUES,
    default: 'MOVE',
    widget: 'select',
  }),
  stateAt: def({
    id: 'stateAt',
    label: '取值时点',
    shape: 'enum',
    supertypes: ['string'],
    enumerable: true,
    runtimeType: 'string',
    values: STATE_AT_VALUES,
    default: 'current',
    widget: 'select',
  }),
  unit: def({
    id: 'unit',
    label: '无返回值',
    shape: 'unit',
    runtimeType: 'none',
    widget: 'none',
    literalAllowed: false,
  }),
};

export const TYPE_IDS: readonly TypeId[] = Object.keys(NAMED_TYPES);

export type GenericKind = 'List' | 'Any' | 'Nullable';

export interface ParsedGenericTypeId {
  kind: GenericKind;
  element: TypeId;
}

/** 解析 List<T> / Any<T> / Nullable<T>；非泛型返回 null。 */
export function parseGenericTypeId(id: TypeId): ParsedGenericTypeId | null {
  const match = /^(List|Any|Nullable)<(.+)>$/.exec(id);
  if (!match) return null;
  return { kind: match[1] as GenericKind, element: match[2] };
}

export function listOf(element: TypeId): TypeId {
  return `List<${element}>`;
}

export function anyOf(element: TypeId): TypeId {
  return `Any<${element}>`;
}

export function nullableOf(element: TypeId): TypeId {
  return `Nullable<${element}>`;
}

const GENERIC_CACHE = new Map<TypeId, TypeDef>();

function genericDef(id: TypeId, kind: GenericKind, element: TypeId): TypeDef {
  const elementDef = getTypeDef(element);
  const elementLabel = elementDef?.label ?? element;
  if (kind === 'List') {
    return def({
      id,
      label: `${elementLabel}列表`,
      shape: 'list',
      element,
      runtimeType: 'array',
      default: [],
      widget: 'listEditor',
      requiresMap: elementDef?.requiresMap ?? false,
    });
  }
  if (kind === 'Any') {
    return def({
      id,
      label: `任意${elementLabel}`,
      shape: 'wildcard',
      element,
      runtimeType: 'none',
      widget: 'any',
      literalAllowed: false,
      requiresMap: elementDef?.requiresMap ?? false,
    });
  }
  return def({
    id,
    label: `${elementLabel}（可空）`,
    shape: 'nullable',
    element,
    nullable: true,
    runtimeType: elementDef?.runtimeType ?? 'number',
    default: null,
    widget: 'none',
    requiresMap: elementDef?.requiresMap ?? false,
  });
}

/** 具名类型直接返回；List/Any/Nullable 按元素类型构造并缓存。 */
export function getTypeDef(id: TypeId): TypeDef | undefined {
  const named = NAMED_TYPES[id];
  if (named) return named;
  const cached = GENERIC_CACHE.get(id);
  if (cached) return cached;
  const parsed = parseGenericTypeId(id);
  if (!parsed) return undefined;
  const elementDef = getTypeDef(parsed.element);
  if (!elementDef) return undefined;
  const created = genericDef(id, parsed.kind, parsed.element);
  GENERIC_CACHE.set(id, created);
  return created;
}

export function isKnownType(id: TypeId): boolean {
  return getTypeDef(id) !== undefined;
}

/** 类型目录完整性：build 期调用；返回空数组表示通过。 */
export function validateTypeCatalog(hasDomainSource: (key: DomainSourceKey) => boolean): string[] {
  const issues: string[] = [];

  for (const [key, type] of Object.entries(NAMED_TYPES)) {
    if (type.id !== key) issues.push(`type ${key}: id 不一致（${type.id}）`);
    for (const supertype of type.supertypes) {
      if (!NAMED_TYPES[supertype]) issues.push(`type ${key}: 上位类型 ${supertype} 不存在`);
    }
    if (type.shape === 'enum') {
      if (!type.values || type.values.length === 0) issues.push(`type ${key}: 枚举缺少 values`);
      if (type.domainSource) issues.push(`type ${key}: 枚举不能同时声明 domainSource`);
    } else if (type.values) {
      issues.push(`type ${key}: 非枚举类型不能声明 values`);
    }
    if (type.domainSource && !hasDomainSource(type.domainSource)) {
      issues.push(`type ${key}: domainSource ${type.domainSource} 没有 resolver`);
    }
    if (type.shape === 'unit' && (type.runtimeType !== 'none' || type.literalAllowed)) {
      issues.push(`type ${key}: unit 必须是 none 且禁止字面量`);
    }
  }

  // 上位类型必须无环
  const visiting = new Set<TypeId>();
  const done = new Set<TypeId>();
  const visit = (id: TypeId): boolean => {
    if (done.has(id)) return false;
    if (visiting.has(id)) return true;
    visiting.add(id);
    for (const supertype of NAMED_TYPES[id]?.supertypes ?? []) {
      if (visit(supertype)) return true;
    }
    visiting.delete(id);
    done.add(id);
    return false;
  };
  for (const id of Object.keys(NAMED_TYPES)) {
    if (visit(id)) {
      issues.push(`type ${id}: 上位类型存在环`);
      break;
    }
  }

  return issues;
}

/** 默认值兜底：只用于测试与编辑器预览，不参与运行时。 */
export function typeLiteralDefault(typeId: TypeId): LiteralValue | undefined {
  return getTypeDef(typeId)?.default;
}
