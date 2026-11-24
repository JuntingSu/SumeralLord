// 宏编辑器本地校验：共享 MacroDef 校验 + 展示文本引用 + 恰好一次 + 游离符号。
import type { EditorDoc, EditorIssue, MacroMeta } from '../../editor/model/types';
import { countParam, allParamKeys, allSlotNames } from './display';
import type { HoleInfo, SlotInfo, ValueInfo } from './holes';

function issue(
  code: string,
  severity: EditorIssue['severity'],
  message: string,
  extra: Partial<EditorIssue> = {},
): EditorIssue {
  return { code, severity, message, ...extra };
}

export function localIssues(
  _doc: EditorDoc,
  meta: MacroMeta,
  holes: readonly HoleInfo[],
  slots: readonly SlotInfo[],
  values: readonly ValueInfo[],
): EditorIssue[] {
  const out: EditorIssue[] = [];
  const template = meta.display.template;
  const formal = holes.filter((hole) => hole.formal);
  const formalNames = new Set(formal.map((hole) => hole.name));

  for (const hole of formal) {
    const count = countParam(template, hole.name);
    if (count === 0) {
      out.push(
        issue(
          'display.param_missing',
          'warning',
          `参数 ${hole.name} 未出现在展示文本中；每个正式参数应恰好出现一次`,
        ),
      );
    } else if (count > 1) {
      out.push(
        issue(
          'display.param_duplicate',
          'warning',
          `参数 ${hole.name} 在展示文本中出现 ${count} 次；每个正式参数应恰好出现一次`,
        ),
      );
    }
  }

  for (const key of allParamKeys(template)) {
    if (formalNames.has(key)) continue;
    const orphan = holes.find((hole) => hole.name === key && !hole.formal);
    if (orphan) {
      out.push(
        issue(
          'display.param_orphan',
          'error',
          `展示文本引用了游离参数 ${key}；先把它放进宏体，或从展示文本移除`,
        ),
      );
    } else {
      out.push(
        issue('display.param_unknown', 'error', `展示文本引用了不存在的参数 ${key}`),
      );
    }
  }

  const slotNames = new Set(slots.map((slot) => slot.slot.name));
  for (const name of allSlotNames(template)) {
    if (!slotNames.has(name)) {
      out.push(issue('display.slot_unknown', 'error', `展示文本引用了不存在的插槽 ${name}`));
    }
  }

  for (const hole of holes) {
    if (!hole.formal) {
      out.push(
        issue('hole.orphan', 'warning', `参数 ${hole.name} 尚未进入宏体，不会成为对外接口`, {
          code: 'hole.orphan',
        }),
      );
    }
  }

  for (const info of values) {
    if (!info.formal) {
      out.push(issue('value.orphan', 'warning', `值组件 ${info.label} 没有被任何参数引用`));
    }
  }

  // 空展示文本单独提示；与逐参数缺失一起出现时仍保留（用户更容易理解）。
  if (template.every((segment) => segment.kind === 'text' && !segment.text.trim())) {
    out.push(issue('display.empty', 'warning', '展示文本为空；调用方将看不到这个宏的句子'));
  }

  return out;
}

export function mergeIssues(shared: readonly EditorIssue[], local: readonly EditorIssue[]): EditorIssue[] {
  const seen = new Set<string>();
  const out: EditorIssue[] = [];
  for (const entry of [...shared, ...local]) {
    const key = `${entry.code}:${entry.message}:${entry.nodeUid ?? ''}:${entry.paramPath ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
  }
  return out;
}

export function issueCounts(issues: readonly EditorIssue[]): { errors: number; warnings: number } {
  let errors = 0;
  let warnings = 0;
  for (const entry of issues) {
    if (entry.severity === 'error') errors += 1;
    else warnings += 1;
  }
  return { errors, warnings };
}
