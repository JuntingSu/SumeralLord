// P3 运行时上下文：host 能力、编译后的触发器、求值服务注入。
// 通过 RuntimeServices 注入 value/condition/effect 求值，避免模块循环依赖。
import type { GameState } from '../../game/types.js';
import type { TerrainCatalog } from '../../terrain-catalog.js';
import type {
  ComponentNode,
  ComponentNodeObject,
  EffectContext,
  LiteralValue,
  TriggerDefV4,
  TriggerDelayV4,
  TriggerDeltaV4,
  TypeId,
  ValueResult,
  WorldTransitionV4,
} from '../model.js';

export type ConditionMode = 'producer' | 'consumer';

export interface ConditionResult {
  bool: boolean;
  /** 当前条件投影出的列表；同一实例最多一个 T */
  list?: { type: TypeId; values: LiteralValue[] };
}

/** 效果 host：能力定义在 model 的 EffectContext，reducer 提供实现。 */
export type TriggerHost = EffectContext;

export interface RuntimeServices {
  evaluateValue(node: ComponentNode, ctx: TriggerEvalContext, expected?: TypeId): ValueResult;
  evaluateCondition(
    node: ComponentNode,
    ctx: TriggerEvalContext,
    mode?: ConditionMode,
  ): ConditionResult;
  executeEffects(effects: readonly ComponentNode[], ctx: TriggerEvalContext): void;
}

export interface TriggerEvalContext {
  state: GameState;
  beforeState: GameState;
  delta?: TriggerDeltaV4;
  transition?: WorldTransitionV4;
  /** 本步骤内已触发的 trigger id */
  fired?: ReadonlySet<string>;
  host: TriggerHost;
  terrain: TerrainCatalog;
  /** 地形实例本格（terrain.tile）；普通地图触发器为 undefined */
  selfTile?: number;
  mode: ConditionMode;
  /** trigger 作用域 cid → 组件节点 */
  cidTable: ReadonlyMap<string, ComponentNode>;
  triggerIds: readonly string[];
  services: RuntimeServices;
  /** 延时执行时冻结的 cid 值（排期时求值） */
  frozen?: ReadonlyMap<string, ValueResult>;
  /** 单次求值内的 ref_value 缓存 */
  valueCache: Map<string, ValueResult>;
  /** ref_value 链的环保护 */
  refStack: Set<string>;
}

/** 加载期编译结果：只做结构规范化与 cid 表，不展开宏（P6）。 */
export interface CompiledTrigger {
  source: TriggerDefV4;
  when: ComponentNodeObject;
  effects: ComponentNodeObject[];
  cidTable: Map<string, ComponentNode>;
  /** 地形实例本格（terrain.tile）；普通地图触发器为 undefined */
  selfTile?: number;
  priority: number;
  once: boolean;
  repeatable: boolean;
  delay?: TriggerDelayV4;
  terrain?: { slot: number; tile: number; rule_id: string };
}
