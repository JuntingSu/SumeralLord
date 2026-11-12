// 隐藏文本（§7.1）：text_id 必须已存在。
import type { EffectDef } from '../../model.js';
import { asString } from '../helpers.js';
import { display, p, param, text } from '../spec-helpers.js';

export const hideText: EffectDef = {
  op: 'hide_text',
  family: 'effect',
  allowedIn: ['map'],
  params: [param('text_id', ['textId'], { label: '文本 id', domainPolicy: 'existing' })],
  provides: { unit: true },
  display: display('隐藏文本', [text('隐藏文本 '), p('text_id')]),
  execute(ctx, params) {
    const textId = asString(params.text_id);
    if (textId === null) return;
    ctx.hideText(textId);
  },
};

export default hideText;
