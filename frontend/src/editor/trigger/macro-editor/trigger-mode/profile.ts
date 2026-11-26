// 触发器组合内部单个触发器的五区编辑 profile：允许 hole / slotRef / 组件宏，校验走整包宏。
import type { TriggerMacroDef } from '@dl/shared';
import { getComponent, validateMacroDef } from '@dl/shared';
import type { EditorProfile, PickerHost } from '../../editor/model/profile';
import type { EditorDoc, EditorIssue } from '../../editor/model/types';

export interface TriggerBodyProfileOptions {
  pickers: PickerHost;
  localId: string;
  /** 用当前 doc 代入整包草稿后组装宏；失败返回 null */
  buildMacro: (doc: EditorDoc) => TriggerMacroDef | null;
  buildError: string;
}

const ALL_FAMILIES = ['condition', 'effect', 'value'] as const;

export function createTriggerBodyProfile(options: TriggerBodyProfileOptions): EditorProfile {
  return {
    context: 'macro',
    families: [...ALL_FAMILIES],
    showConditionArea: true,
    showEffectArea: true,
    showValueBody: false,
    allowMacros: true,
    allowHole: true,
    allowSlotRef: true,
    allowNestedMacros: true,
    isOpAllowed: (family, op) => getComponent(family, op)?.allowedIn.includes('map') ?? false,
    pickers: options.pickers,
    validate: (doc): EditorIssue[] => {
      const macro = options.buildMacro(doc);
      if (!macro) {
        return options.buildError
          ? [
              {
                code: 'editor.combo_build',
                severity: 'error',
                message: options.buildError,
                global: true,
              },
            ]
          : [];
      }
      const own = `triggers.${options.localId}`;
      return validateMacroDef(macro)
        .filter(
          (issue) => !issue.path || issue.path === own || issue.path.startsWith(`${own}.`) ||
            (!issue.message.includes('triggers.') && issue.severity === 'error'),
        )
        .map((issue) => ({
          code: issue.code,
          severity: issue.severity === 'error' ? ('error' as const) : ('warning' as const),
          message: issue.message,
          global: true,
        }));
    },
    serialize: (doc) => {
      const macro = options.buildMacro(doc);
      if (!macro) throw new Error('触发器组合组装失败');
      const body = macro.triggers.find((entry) => entry.id === options.localId);
      if (!body) throw new Error(`找不到内部触发器 ${options.localId}`);
      return body;
    },
  };
}
