// 触发器 v4 模型：类型系统、参数、组件协议、序列化节点与校验结果。
// 设计依据：docs/触发器重构设计-共识版.md §2–§12；版本见 ./version.ts。
//
// 迁移约束：trigger/ 内核只依赖游戏状态的纯类型，不依赖任何旧引擎实现；
// 与旧类型同名的运行态数据统一加 V4 后缀，避免包根 `export *` 冲突。
import type { DomainSourceKey, MapView } from './domains.js';
import type {
  ForceState,
  GameEvent,
  GameState,
  Phase,
  SoldierState,
  TileState,
} from '../game/types.js';
import type { TerrainCatalog } from '../terrain-catalog.js';

// ---------- 基础值 ----------

export interface RelativeTileLiteral {
  q: number;
  r: number;
}

export type LiteralValue =
  | string
  | number
  | boolean
  | null
  | RelativeTileLiteral
  | LiteralValue[];

export type TypeId = string;
export type TypeShape = 'primitive' | 'enum' | 'list' | 'nullable' | 'unit';

// ---------- 类型系统（§2） ----------

export interface TypeEnumValue {
  value: string | number;
  label: string;
  description?: string;
  order?: number;
  group?: string;
}

export interface TypeValidationContext {
  map?: MapView;
  context: 'map' | 'terrain';
}

export interface TypeDef {
  id: TypeId;
  label: string;
  shape: TypeShape;
  /** 直接上位类型；赋值 = 自反传递闭包 */
  supertypes: TypeId[];
  /** list / wildcard / nullable 的元素类型 */
  element?: TypeId;
  /** nullable 类型（目前仅 owner） */
  nullable?: boolean;
  /** enum 的静态值域 */
  values?: TypeEnumValue[];
  /** 动态域来源；与 values 二选一 */
  domainSource?: DomainSourceKey;
  /** 是否可作为 List<T> 的投影元素 */
  enumerable: boolean;
  /** 是否支持大小比较 */
  ordered: boolean;
  runtimeType: 'number' | 'boolean' | 'string' | 'object' | 'array' | 'none';
  /** 字面量槽位的兜底默认值 */
  default?: LiteralValue;
  defaultProvider?: 'static' | 'map' | 'generated';
  /** 编辑器控件 key */
  widget: string;
  /** 是否允许直接输入字面量 */
  literalAllowed: boolean;
  /** 是否需要在保存时做地图上下文存在性校验 */
  requiresMap: boolean;
  validate?: (value: unknown, ctx: TypeValidationContext) => boolean;
}

export type TypeExpr =
  | { kind: 'const'; type: TypeId }
  | { kind: 'param'; key: string }
  | { kind: 'listOf'; of: TypeExpr }
  | { kind: 'if'; test: TypeTest; then: TypeExpr; else: TypeExpr }
  | { kind: 'pathType'; key: string }
  /** ref_value：类型由 cid 表在实例校验期解析 */
  | { kind: 'cid'; key: string }
  /** any_value：类型由填入位置的参数决定（上下文类型） */
  | { kind: 'slotAny' };

export type TypeTest =
  | { kind: 'paramIs'; key: string; type: TypeId }
  | { kind: 'and'; tests: TypeTest[] }
  | { kind: 'not'; test: TypeTest };

export interface TypeEnv {
  /** 参数选中的实际类型（通配绑定记录元素类型） */
  types: Record<string, TypeId>;
  /** 参数模式；绑定通配值时为 'any' */
  modes?: Record<string, 'value' | 'any'>;
  /** path 参数解析出的类型 */
  pathTypes?: Record<string, TypeId>;
  /** ref_value.cid → 目标组件输出类型 */
  cidTypes?: Record<string, TypeId>;
}

// ---------- 参数（§3） ----------

export type ParamTypeSpec =
  | { kind: 'static'; accepted: TypeId[]; defaultType?: TypeId }
  | { kind: 'dynamic'; type: TypeExpr };

export type ParamModifier = 'unchanged' | 'flipped';

export type ParamDefault =
  | { kind: 'value'; value: LiteralValue }
  | { kind: 'modifier'; modifier: ParamModifier };

export type DomainPolicy = 'inherit' | 'unrestricted' | 'new' | 'existing' | 'existingOrNew';

export type DomainSpec = { kind: 'inherit' } | { kind: 'byPathType'; key: string };

export interface ParamDef {
  key: string;
  label?: string;
  description?: string;
  type: ParamTypeSpec;
  default?: ParamDefault;
  modifiers?: { allowed: ParamModifier[]; default?: ParamModifier };
  /** 默认 true；false 仅用于 placement 这类结构参数 */
  listable?: boolean;
  domainPolicy?: DomainPolicy;
  domain?: DomainSpec;
  /** int/bool 的显示标签 */
  valueLabels?: Record<string, string>;
  widget?: string;
  literalAllowed?: boolean;
  /** true 时 JSON 嵌套到 patch */
  patch?: boolean;
  /**
   * 动态参数组：目前只有 state_assert / state_value 的 args。
   * 组成员由 state path 模板的 params 生成，不参与静态默认值。
   */
  dynamicGroup?: 'pathArgs';
  /** 未激活参数不显示、不序列化、不校验、不进入 TypeEnv */
  activeWhen?: ParamPredicate;
}

export type ParamPredicate =
  | { eq: { param: string; value: LiteralValue } }
  | { in: { param: string; values: LiteralValue[] } }
  | { typeIs: { param: string; type: TypeId } }
  | { present: { param: string } }
  | { and: ParamPredicate[] }
  | { or: ParamPredicate[] }
  | { not: ParamPredicate };

// ---------- 展示 / slot（§4.5） ----------

export type DisplaySegment =
  | { kind: 'text'; text: string }
  | { kind: 'param'; key: string }
  | { kind: 'patch'; keys?: string[]; separator?: string; fallback?: string }
  | { kind: 'list'; key: string; separator?: string; emptyText?: string; max?: number }
  | { kind: 'group'; segments: DisplaySegment[] }
  | { kind: 'slot'; name: string }
  /**
   * 展示期条件：key 的当前值在当前文档里首次出现时才展开 segments。
   * 用于"新建 id vs 引用已有 id"消歧（同一 id 只在第一处展示定义内容）。
   */
  | { kind: 'firstUse'; key: string; segments: DisplaySegment[] };

export interface ComponentDisplay {
  label: string;
  template: DisplaySegment[];
}

export interface SlotDef {
  name: string;
  label?: string;
  slotKind: 'condition' | 'effect';
  cardinality: 'single' | 'list';
  optional?: boolean;
  /** condition slot only；缺省 = 只用 bool */
  listType?: TypeId;
}

// ---------- 已解析参数 / handler 结果（§4.2） ----------

export type ResolvedParam =
  | { kind: 'value'; value: LiteralValue; type?: TypeId }
  | { kind: 'modifier'; modifier: ParamModifier }
  | { kind: 'list'; values: LiteralValue[] }
  /** 通配值（any_value）：不是具体值，由框架按域展开 */
  | { kind: 'any'; type: TypeId };

export type ResolvedParams = Record<string, ResolvedParam>;

export type ValueResult = { ok: true; value: LiteralValue } | { ok: false };

// ---------- 运行时数据（与旧类型同名，统一 V4 后缀） ----------

export type TriggerDelayV4 = {
  amount: number;
  unit: 'intent' | 'turn' | 'round';
};

export type TriggerIntentTypeV4 =
  | 'MOVE'
  | 'ATTACK'
  | 'ADD_POINT'
  | 'SWITCH_PHASE'
  | 'SURRENDER'
  | 'CHOOSE_TEXT';

export type TriggerFilterType = 'int' | 'tile' | 'seat' | 'trigger' | 'text' | 'var';

export interface TriggerFilterListV4 {
  type: TriggerFilterType;
  values: Array<number | string>;
}

export interface TriggerTileDeltaV4 {
  index: number;
  before: TileState;
  after: TileState;
}

export interface TriggerForceDeltaV4 {
  seat: number;
  before: ForceState;
  after: ForceState;
}

/** 一个步骤（意图或单个触发器执行）造成的实际变化 */
export interface TriggerDeltaV4 {
  before: GameState;
  after: GameState;
  tiles: TriggerTileDeltaV4[];
  forces: TriggerForceDeltaV4[];
}

export type WorldTransitionKindV4 = 'PHASE_START' | 'PHASE_END' | 'TURN_CHANGE' | 'TURN_START';

export interface WorldTransitionV4 {
  kind: WorldTransitionKindV4;
  seat: number;
  phase: Phase;
  turn: number;
  eventIndex: number;
}

export interface PendingTriggerV4 {
  triggerId: string;
  /** 确定性排序用 */
  serial: number;
  dueIntentSeq?: number;
  dueTurnSeq?: number;
  dueRound?: number;
  /** 排期时冻结的筛选列表（键为组件树路径 / cid） */
  filterBindings?: Record<string, TriggerFilterListV4>;
  /** 排期时冻结的布尔测试 */
  boolBindings?: Record<string, boolean>;
  /** 排期时冻结的前态标量 */
  preStateValues?: Record<string, unknown>;
  /** 排期时冻结的 cid → 值 / 条件结果 */
  frozen?: Record<string, ValueResult>;
  /** 地形实例本格；普通地图触发器缺省 */
  selfTile?: number;
  /** 地形实例元数据；普通地图触发器缺省 */
  terrain?: { slot: number; tile: number; rule_id: string };
}

export interface TriggerRuntimeV4 {
  schemaVersion: number;
  firedCounts: Record<string, number>;
  stateWatch: Record<string, boolean>;
  pending: PendingTriggerV4[];
  intentSeq: number;
  turnSeq: number;
  nextSerial: number;
  transactionSeq: number;
  lastIntentType?: TriggerIntentTypeV4;
  visibleTexts?: Record<string, boolean>;
  numberVars?: Record<string, number>;
  choiceValues?: Record<string, number>;
  pendingChoices?: Record<string, number>;
}

export type InsertedIntentSpec =
  | { kind: 'move' | 'attack'; force: number; from: number; to: number }
  | { kind: 'add_point'; force: number; coordinate: number; amount: number };

export interface ConsensusEntry {
  payload: unknown;
  nodeSeat: number;
}

export interface ForcePatch {
  name?: string;
  flag?: number;
  team?: number;
  points?: number;
  computer?: number;
}

export type TextPlacementV4 =
  | { kind: 'position'; position: number }
  | { kind: 'tile'; tile: number };

// ---------- Handler contexts（§4.3） ----------

export interface EffectContext {
  readonly state: GameState;
  readonly terrain: TerrainCatalog;
  /** 地形实例本格（terrain.tile）；普通地图触发器为 undefined */
  readonly selfTile?: number;

  emit(event: GameEvent): void;
  markTileDirty(index: number): void;
  markForceDirty(seat: number): void;

  /** 生成兵；已有兵由 host 先清除 */
  spawn(tile: number, soldier: SoldierState): void;
  despawn(tile: number): void;
  updateSoldier(tile: number, patch: Partial<SoldierState>): void;
  clearForce(seat: number, opts: { checkStronghold: boolean; reason: string }): void;

  runInsertedIntent(effect: InsertedIntentSpec): TriggerDeltaV4 | null;
  pushConsensus(entry: ConsensusEntry): void;
  pushIntentDelta(delta: TriggerDeltaV4): void;

  // 效果专用受控写入口
  updateForce(seat: number, patch: ForcePatch): void;
  transferControl(aiLevel: number): void;
  setTurnOrder(order: number[]): void;
  setFog(opts: { enabled?: boolean; reveal?: number[]; hide?: number[] }): void;
  setTileFog(tile: number, mode: 'fog' | 'open' | 'global' | 'flip'): void;
  /** 只写地形与 TERRAIN_CHANGE/dirty；连线/据点逻辑由 handler 处理 */
  setTerrainTile(tile: number, terrain: number): void;
  /** 重新计算地块连断关系（对应旧引擎 rejoinEvent） */
  rejoin(tile: number): void;
  showText(opts: { textId: string; text: string; placement: TextPlacementV4 }): void;
  showChoiceText(opts: {
    textId: string;
    text: string;
    placement: TextPlacementV4;
    options: string[];
  }): void;
  hideText(textId: string): void;
  declareVar(varId: string, init: number): void;
  changeVar(varId: string, operator: string, value: number): void;
  endGame(winningTeam: number): void;
}

export interface ConditionContext {
  readonly state: GameState;
  readonly beforeState: GameState;
  readonly delta?: TriggerDeltaV4;
  readonly transition?: WorldTransitionV4;
  readonly mode: 'producer' | 'consumer';
  /** 地形实例本格（terrain.tile）；普通地图触发器为 undefined */
  readonly selfTile?: number;
  /** 本步骤内已触发的 trigger id（trigger_fired） */
  readonly fired?: ReadonlySet<string>;
}

export interface ValueContext {
  readonly state: GameState;
  readonly beforeState: GameState;
  readonly typeEnv: TypeEnv;
  /** 地形实例本格（terrain.tile）；普通地图触发器为 undefined */
  readonly selfTile?: number;
  /** ref_value 的 cid 解析 */
  readonly resolveCid?: (cid: string) => ValueResult;
  /** as_triggerId 等转换的运行时域 */
  readonly triggerIds?: readonly string[];
  readonly terrainCatalog?: TerrainCatalog;
}

// ---------- 语义校验（§3.3） ----------

export type ValidationSeverity = 'error' | 'warning' | 'hint';

export type ValidationSource = 'spec' | 'instance' | 'semantic' | 'context' | 'runtime';

export interface ValidationIssue {
  code: string;
  message: string;
  /** triggers[i].effects[j].params.x / cid:.. / macro:foo@3 / slot:body */
  path?: string;
  severity: ValidationSeverity;
  source: ValidationSource;
}

export interface SemanticHint {
  min?: number;
  max?: number;
  maxLen?: number;
  minItems?: number;
  maxItems?: number;
  nonEmpty?: boolean;
  pattern?: string;
  options?: LiteralValue[];
}

export interface SemanticResult {
  errors?: ValidationIssue[];
  hints?: Record<string, SemanticHint>;
}

export interface SemanticContext {
  values: ResolvedParams;
  types: Record<string, TypeId>;
  map?: MapView;
  context: 'map' | 'terrain';
}

export type ValidateSemantic = (ctx: SemanticContext) => SemanticResult;

// ---------- 组件定义（§4.2） ----------

export type ComponentFamily = 'condition' | 'effect' | 'value';

export type AllowedIn = 'map' | 'terrain';

export interface ComponentDefBase {
  op: string;
  family: ComponentFamily;
  allowedIn: AllowedIn[];
  params: ParamDef[];
  /** 结构节点 / condition_value 的 slot 声明 */
  slots?: SlotDef[];
  /**
   * 参数组合关系（DSL）：`*` 笛卡尔积、`+` 按下标配对、括号分组，如 'a + b*c + d'。
   * 缺省 = 全笛卡尔积；声明时必须覆盖所有可展开参数（见 param-relation.ts）。
   */
  paramRelation?: string;
  display: ComponentDisplay;
  validateSemantic?: ValidateSemantic;
}

export interface EffectDef extends ComponentDefBase {
  family: 'effect';
  provides: { unit: true };
  execute: (ctx: EffectContext, params: ResolvedParams) => void;
}

export interface ConditionDef extends ComponentDefBase {
  family: 'condition';
  provides: { bool: true };
  /** 叶子条件的列表投影参数（结构节点用 gamestate 声明，不用此字段） */
  listFrom?: string | { arg: string };
  evaluate: (ctx: ConditionContext, params: ResolvedParams) => boolean;
}

export interface ValueDef extends ComponentDefBase {
  family: 'value';
  provides: { value: TypeExpr };
  resolve: (ctx: ValueContext, params: ResolvedParams) => ValueResult;
}

export type ComponentDef = ConditionDef | EffectDef | ValueDef;

// ---------- 序列化节点（§10.1） ----------

export interface ComponentNodeObject {
  op: string;
  cid?: string;
  params: Record<string, ParamValue>;
  slots?: Record<string, ComponentNode | ComponentNode[] | undefined>;
}

export type ParamValue =
  | { kind: 'literal'; type?: TypeId; value: LiteralValue }
  | { kind: 'value'; node: ComponentNode }
  | { kind: 'modifier'; modifier: ParamModifier }
  /** patch 参数组：JSON 里嵌套在 params.patch 下 */
  | { kind: 'patch'; fields: Record<string, ParamValue> }
  /** 动态路径参数组：JSON 里嵌套在 params.args 下 */
  | { kind: 'args'; fields: Record<string, ParamValue> };

export type ComponentNode = ComponentNodeObject | MacroInstance;

export interface ValueLibraryEntry {
  cid: string;
  node: ComponentNode;
}

export interface TriggerDefV4 {
  /** 稳定唯一 id；禁止用数组下标 */
  id: string;
  /** 越大越先执行；缺省 0 */
  priority?: number;
  /** 每局最多触发一次 */
  once?: boolean;
  /** 同一事务内允许重复触发；缺省 false */
  repeatable?: boolean;
  when: ComponentNode;
  delay?: TriggerDelayV4;
  effects: ComponentNode[];
  /**
   * trigger 作用域组件表（裁决 3）：cid → 组件（值 / 条件）。
   * ref_value 只解析本表 + 组件树内的 cid，不跨 trigger。
   */
  components?: ValueLibraryEntry[];
  /** 内部：地形实例触发器元数据；仅运行时编译产生，不写入地图 JSON */
  terrain?: { slot: number; tile: number; rule_id: string };
}

// ---------- 宏（§8） ----------

export type MacroKind = 'component' | 'fragment' | 'trigger';

/** 组件宏：body 是组件树（component 单根 / fragment 列表）。 */
export interface ComponentMacroDef {
  id: string;
  schemaVersion: number;
  version: number;
  kind: 'component' | 'fragment';
  family: ComponentFamily;
  slots: SlotDef[];
  /** hole 类型交集 >1 时的默认类型 */
  holeDefaults?: Record<string, TypeId>;
  /** component: 单根；fragment: 列表 */
  body: MacroBodyNode | MacroBodyNode[];
  display: ComponentDisplay;
}

/** 触发器宏的展示模板：实例编辑区条件区 / 效果区各渲染一段。 */
export interface TriggerMacroDisplay {
  label: string;
  /** 条件区：hole = 参数、condition slot = 拖放位 */
  when: DisplaySegment[];
  /** 效果区：hole = 参数、effect slot = 拖放位 */
  then: DisplaySegment[];
}

/** 触发器宏内部的一个完整触发器（局部 id + 完整触发器属性 + 宏体节点）。 */
export interface TriggerMacroBody {
  /** 组合内局部 id；不得包含实例前缀分隔符 '/' */
  id: string;
  priority?: number;
  once?: boolean;
  repeatable?: boolean;
  delay?: TriggerDelayV4;
  /** 整段条件可被条件 slot 占位 */
  when: TriggerMacroEntry;
  /** 条目可被效果 slot 占位 */
  effects: TriggerMacroEntry[];
  /** trigger 作用域值组件（cid 只在本内部触发器内解析） */
  components?: Array<{ cid: string; node: MacroBodyNode }>;
}

/** 组合宏：body 是触发器列表；对内提供 hole / 条件 slot / 效果 slot。 */
export interface TriggerMacroDef {
  id: string;
  schemaVersion: number;
  version: number;
  kind: 'trigger';
  slots: SlotDef[];
  /** hole 类型交集 >1 时的默认类型 */
  holeDefaults?: Record<string, TypeId>;
  triggers: TriggerMacroBody[];
  display: TriggerMacroDisplay;
  /** 内嵌 pinned 组件宏依赖；导入地图时一并写入 map.macros */
  dependencies?: ComponentMacroDef[];
}

export type MacroDef = ComponentMacroDef | TriggerMacroDef;

export function isTriggerMacroDef(macro: MacroDef): macro is TriggerMacroDef {
  return macro.kind === 'trigger';
}

export function isComponentMacroDef(macro: MacroDef): macro is ComponentMacroDef {
  return macro.kind === 'component' || macro.kind === 'fragment';
}

/** 宏体里的条件/效果条目：组件、嵌套组件宏实例，或整段槽引用。 */
export type TriggerMacroEntry = MacroBodyNode | MacroSlotRef;

export interface MacroSlotRef {
  kind: 'slotRef';
  name: string;
}

export interface MacroBodyNodeObject {
  op: string;
  cid?: string;
  params: Record<string, MacroParamValue>;
  slots?: Record<string, MacroSlotValue>;
}

/** 宏体里嵌套的组件宏实例：参数位允许 hole / slotRef，交给触发器级展开器替换。 */
export interface MacroBodyMacroNode {
  kind: 'macro';
  macroId: string;
  version: number;
  cid?: string;
  params: Record<string, MacroParamValue>;
  slots?: Record<string, MacroSlotValue>;
}

export type MacroBodyNode = MacroBodyNodeObject | MacroBodyMacroNode;

export type MacroParamValue =
  | { kind: 'literal'; type?: TypeId; value: LiteralValue }
  | { kind: 'value'; node: MacroBodyNode }
  | { kind: 'modifier'; modifier: ParamModifier }
  | { kind: 'hole'; name: string }
  | { kind: 'slotRef'; name: string }
  /** patch 组：与 ParamValue.patch 对齐，宏 body 内可嵌套值/洞 */
  | { kind: 'patch'; fields: Record<string, MacroParamValue> }
  /** 动态路径参数组：与 ParamValue.args 对齐 */
  | { kind: 'args'; fields: Record<string, MacroParamValue> };

export type MacroSlotValue =
  | MacroBodyNode
  | MacroBodyNode[]
  | { kind: 'slotRef'; name: string };

export interface MacroInstance {
  kind: 'macro';
  macroId: string;
  version: number;
  params: Record<string, ParamValue>;
  slots?: Record<string, ComponentNode | ComponentNode[] | undefined>;
}

/**
 * 触发器级宏实例：map.triggers 的一个条目。
 * 对外就是一个触发器（一行列表、一个 id、一个顺序位），对内展平成 N 个普通触发器。
 */
export interface TriggerMacroInstance {
  kind: 'triggerMacro';
  /** 对外 id；同时作为内部 id / 文本 / 变量的命名空间前缀 */
  id: string;
  macroId: string;
  version: number;
  params: Record<string, ParamValue>;
  slots?: Record<string, ComponentNode | ComponentNode[] | undefined>;
}

/** 地图触发器列表条目：普通触发器 或 触发器宏实例。 */
export type TriggerEntryV4 = TriggerDefV4 | TriggerMacroInstance;

export function isTriggerMacroInstance(entry: TriggerEntryV4): entry is TriggerMacroInstance {
  return 'kind' in entry && entry.kind === 'triggerMacro';
}
