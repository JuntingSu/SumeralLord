// P6 宏资产编辑辅助：默认宏、JSON ⇄ MacroDef、v2 逻辑封装与校验。
import type { MacroDef, TriggerMacroLogic } from '@dl/shared';
import { validateMacroDef } from '@dl/shared';

export function defaultMacro(): MacroDef {
  return {
    id: 'macro',
    schemaVersion: 1,
    version: 1,
    kind: 'component',
    family: 'effect',
    slots: [],
    body: {
      op: 'show_text',
      params: {
        text_id: { kind: 'literal', value: 'macro_text' },
        text: { kind: 'hole', name: 'text' },
        placement: { kind: 'literal', type: 'position', value: 2 },
      },
    },
    display: {
      label: '显示提示',
      template: [
        { kind: 'text', text: '显示提示' },
        { kind: 'text', text: '：' },
        { kind: 'param', key: 'text' },
      ],
    },
  };
}

export function serializeMacro(macro: MacroDef): string {
  return JSON.stringify(macro, null, 2);
}

export function parseMacroJson(text: string): { macro: MacroDef | null; issues: string[] } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return { macro: null, issues: [`JSON 解析失败：${error instanceof Error ? error.message : String(error)}`] };
  }
  if (!raw || typeof raw !== 'object') return { macro: null, issues: ['宏定义必须是对象'] };
  const macro = raw as MacroDef;
  const issues = validateMacroDef(macro).map(
    (issue) => `${issue.message}${issue.path ? `（${issue.path}）` : ''}`,
  );
  return { macro: issues.length === 0 ? macro : null, issues };
}

export function toMacroLogic(macro: MacroDef): TriggerMacroLogic {
  return { schema_version: 2, macro };
}
