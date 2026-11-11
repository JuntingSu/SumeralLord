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

export interface ForcePatch {
  name?: string;
  flag?: number;
  team?: number;
  points?: number;
  computer?: number;
}

/** placement 的运行时形态；由 reducer host 映射到旧事件类型。 */
export type TextPlacementV4 =
  | { kind: 'position'; position: number }
  | { kind: 'tile'; tile: number };

/**
 * 效果 host：在 model 的能力之外补齐效果所需的受控写入口，
 * 保证 handler 不直接改 GameState。
 */
export interface TriggerHost extends EffectContext {
  updateForce(seat: number, patch: ForcePatch): void;
  transferControl(aiLevel: number): void;
  setTurnOrder(order: number[]): void;
  setFog(opts: { enabled?: boolean; reveal?: number[]; hide?: number[] }): void;
  setTileFog(tile: number, mode: 'fog' | 'open' | 'global' | 'flip'): void;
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
  anchor?: number;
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
  anchor?: number;
  priority: number;
  once: boolean;
  repeatable: boolean;
  delay?: TriggerDelayV4;
  terrain?: { slot: number; tile: number; rule_id: string };
}
