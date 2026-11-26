// 选项文本（§7.1）：options 非空、长度受限。
import type { EffectDef } from '../../model.js';
import { asString, listValues, placementOf } from '../helpers.js';
import { display, firstUse, listParam, listSegment, multiParam, p, param, text } from '../spec-helpers.js';

export const showChoiceText: EffectDef = {
  op: 'show_choice_text',
  family: 'effect',
  allowedIn: ['map'],
  params: [
    param('text_id', ['textId'], { label: '文本 id', domainPolicy: 'existingOrNew' }),
    param('text', ['string'], { label: '内容' }),
    multiParam('placement', ['position', 'tile'], 'position', { label: '位置', listable: false }),
    listParam('options', 'string', { label: '选项' }),
  ],
  provides: { unit: true },
  display: display('显示选项文本', [
    text('在 '),
    p('placement'),
    text(' 显示id为'),
    p('text_id'),
    text('的文本'),
    // 首次出现 = 这里新建文本；之后的同 id 都是引用，不再展示内容。
    firstUse('text_id', [p('text')]),
    text('［'),
    listSegment('options'),
    text('］'),
  ]),
  validateSemantic({ values }) {
    const errors = [];
    const content = values.text;
    if (content?.kind === 'value' && typeof content.value === 'string' && content.value.length > 200) {
      errors.push({
        code: 'trigger.text_too_long',
        message: '文本长度不能超过 200',
        path: 'text',
        severity: 'error' as const,
        source: 'semantic' as const,
      });
    }
    const options = values.options;
    if (options?.kind === 'list') {
      if (options.values.length === 0) {
        errors.push({
          code: 'trigger.options_empty',
          message: '选项不能为空',
          path: 'options',
          severity: 'error' as const,
          source: 'semantic' as const,
        });
      }
      if (options.values.length > 8) {
        errors.push({
          code: 'trigger.options_too_many',
          message: '选项最多 8 个',
          path: 'options',
          severity: 'error' as const,
          source: 'semantic' as const,
        });
      }
      options.values.forEach((value, index) => {
        if (typeof value !== 'string' || value.length === 0 || value.length > 50) {
          errors.push({
            code: 'trigger.option_invalid',
            message: '每个选项必须是 1–50 字',
            path: `options.${index}`,
            severity: 'error' as const,
            source: 'semantic' as const,
          });
        }
      });
    }
    return { errors };
  },
  execute(ctx, params) {
    const textId = asString(params.text_id);
    const content = asString(params.text);
    const placement = placementOf(params.placement);
    const options = listValues(params.options).filter((value): value is string => typeof value === 'string');
    if (textId === null || content === null || !placement) return;
    ctx.showChoiceText({ textId, text: content, placement, options });
  },
};

export default showChoiceText;
