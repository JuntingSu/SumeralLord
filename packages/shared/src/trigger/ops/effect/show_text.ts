// 显示文本（§7.1）：text_id 可复用或新建，placement 为 position/tile 二选一。
import type { EffectDef } from '../../model.js';
import { asString, placementOf } from '../helpers.js';
import { display, firstUse, multiParam, p, param, text } from '../spec-helpers.js';

export const showText: EffectDef = {
  op: 'show_text',
  family: 'effect',
  allowedIn: ['map'],
  params: [
    param('text_id', ['textId'], { label: '文本 id', domainPolicy: 'existingOrNew' }),
    param('text', ['string'], { label: '内容' }),
    multiParam('placement', ['position', 'tile'], 'position', { label: '位置', listable: false }),
  ],
  provides: { unit: true },
  display: display('显示文本', [
    text('在 '),
    p('placement'),
    text(' 显示id为'),
    p('text_id'),
    text('的文本'),
    // 首次出现 = 这里新建文本；之后的同 id 都是引用，不再展示内容。
    firstUse('text_id', [p('text')]),
  ]),
  validateSemantic({ values }) {
    const content = values.text;
    if (content?.kind === 'value' && typeof content.value === 'string' && content.value.length > 200) {
      return {
        errors: [
          {
            code: 'trigger.text_too_long',
            message: '文本长度不能超过 200',
            path: 'text',
            severity: 'error',
            source: 'semantic',
          },
        ],
      };
    }
    return {};
  },
  execute(ctx, params) {
    const textId = asString(params.text_id);
    const content = asString(params.text);
    const placement = placementOf(params.placement);
    if (textId === null || content === null || !placement) return;
    ctx.showText({ textId, text: content, placement });
  },
};

export default showText;
