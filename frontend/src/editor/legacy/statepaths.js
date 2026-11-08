// gamestate 路径表：直接复用 @dl/shared，不再维护编辑器副本。
// 保留旧版 StatePaths 的 API 形状，供 legacy/scripteditor.js 与 valueeditor.js 原样调用。
import {
  STATE_PATH_DEFS,
  TRIGGER_INTENT_TYPES,
  fillStatePath,
  parseStatePath,
  stateTextTokens,
  validateStatePath,
  validateStateText,
  validateStateValueKind,
} from '@dl/shared';

const GROUPS = {
  global: '全局',
  force: '势力',
  tile: '地块',
  fog: '迷雾',
  trigger: '触发器',
  text: '文本',
  var: '变量',
};

const INTENT_LABELS = {
  MOVE: '移动',
  ATTACK: '进攻',
  ADD_POINT: '加点',
  SWITCH_PHASE: '切换阶段',
  SURRENDER: '投降',
  CHOOSE_TEXT: '选择选项',
};

const StatePaths = {
  GROUPS,
  DEFS: STATE_PATH_DEFS,
  INTENTS: TRIGGER_INTENT_TYPES,
  INTENT_LABELS,
  parse: parseStatePath,
  fill: fillStatePath,
  validatePath: validateStatePath,
  validateValue(path, value, ctx) {
    const parsed = parseStatePath(String(path || ''));
    return parsed
      ? validateStateValueKind(parsed.def.kind, value, ctx, !!parsed.def.nullable)
      : false;
  },
  validateKindValue: validateStateValueKind,
  tokens: stateTextTokens,
  validateText: validateStateText,
};

export default StatePaths;
