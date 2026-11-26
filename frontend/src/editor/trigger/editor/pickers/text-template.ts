// 文本 picker 的纯数据推导：字段清单 / 参数默认值 / token 拼装 / token 预览。
// 参数行的控件、域与拾取器一律交给参数槽，这里只负责"gamestate 字段 → token"这条线。
import type {
  GamestateGroup,
  LiteralValue,
  MapView,
  StateTextTokenInfo,
  TypeId,
} from '@dl/shared';
import {
  findGamestateField,
  gamestateSupported,
  getTypeDef,
  statePathOptions,
  statePathArgTypes,
  stateTextToken,
  typeDefault,
} from '@dl/shared';
import type { EditorContext, EditorParam } from '../model/types';

export interface TextFieldArg {
  /** 模板里的占位名，如 seat */
  name: string;
  /** 参数行标题（按类型取中文名） */
  label: string;
  type: TypeId;
}

export interface TextFieldOption {
  /** 路径模板，如 gamestate.forces.{seat}.name */
  template: string;
  label: string;
  group: GamestateGroup;
  args: TextFieldArg[];
}

export const TEXT_GROUP_LABELS: Record<GamestateGroup, string> = {
  global: '全局',
  force: '势力',
  tile: '地块',
  fog: '迷雾',
  trigger: '触发器',
  text: '文本',
  var: '变量',
};

/** 可插入文本的 gamestate 字段（与路径选择器同一份注册表，white list 一致）。 */
export function buildTextFields(): TextFieldOption[] {
  const fields: TextFieldOption[] = [];
  for (const option of statePathOptions()) {
    const template = String(option.value);
    const def = findGamestateField(template);
    if (!def || !gamestateSupported(def)) continue;
    const argTypes = statePathArgTypes(template) ?? {};
    fields.push({
      template,
      label: def.label,
      group: def.group,
      args: def.params.map((param) => ({
        name: param.name,
        label: getTypeDef(param.type)?.label ?? param.name,
        type: argTypes[param.name] ?? param.type,
      })),
    });
  }
  return fields;
}

/** 字段参数的初始字面量：与 state_assert 的动态参数默认值同一套推导。 */
export function initialTextArgs(
  field: TextFieldOption,
  context: EditorContext,
  mapView: MapView | null,
): Record<string, EditorParam> {
  const values: Record<string, EditorParam> = {};
  for (const arg of field.args) {
    const value = typeDefault(arg.type, {
      map: mapView ?? undefined,
      context: context === 'terrain' ? 'terrain' : 'map',
    });
    if (value !== undefined) values[arg.name] = { kind: 'literal', type: arg.type, value };
  }
  return values;
}

/** 参数值 → token 里的文本段；空值/非字面量表示"还不能生成"。 */
export function argText(value: EditorParam | undefined): string | null {
  if (!value || value.kind !== 'literal') return null;
  return literalText(value.value);
}

function literalText(value: LiteralValue): string | null {
  if (typeof value === 'string') return value.trim() === '' ? null : value;
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : null;
  return null;
}

/** 字段 + 参数值 → 可插入的 `{gamestate...}` token；参数没填全返回 null。 */
export function buildTextToken(
  field: TextFieldOption | undefined,
  args: Record<string, EditorParam | undefined>,
): string | null {
  if (!field) return null;
  const texts: Record<string, string> = {};
  for (const arg of field.args) {
    const text = argText(args[arg.name]);
    if (text === null) return null;
    texts[arg.name] = text;
  }
  return stateTextToken(field.template, texts);
}

/** 预览条里每个 token 的一句话说明。 */
export function textTokenLabel(info: StateTextTokenInfo): string {
  if (!info.valid || !info.def) return '未知路径';
  const args = info.def.params
    .map((param) => `${param.name} ${info.args[param.name] ?? '?'}`)
    .join(' · ');
  return args ? `${info.def.label}（${args}）` : info.def.label;
}
