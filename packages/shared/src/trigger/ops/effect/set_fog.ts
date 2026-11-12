// 迷雾覆盖（§7.1）：enabled 支持 flipped / unchanged。
import type { EffectDef } from '../../model.js';
import { listValues } from '../helpers.js';
import { display, listParam, listSegment, p, param, text } from '../spec-helpers.js';

export const setFog: EffectDef = {
  op: 'set_fog',
  family: 'effect',
  allowedIn: ['map'],
  params: [
    param('enabled', ['bool'], {
      label: '迷雾',
      modifiers: { allowed: ['flipped', 'unchanged'], default: 'unchanged' },
    }),
    listParam('reveal', 'tile', { label: '显示地块' }),
    listParam('hide', 'tile', { label: '隐藏地块' }),
  ],
  provides: { unit: true },
  display: display('设置迷雾', [
    text('迷雾 '),
    p('enabled'),
    text('，显示 '),
    listSegment('reveal', { emptyText: '无' }),
    text('，隐藏 '),
    listSegment('hide', { emptyText: '无' }),
  ]),
  execute(ctx, params) {
    const enabledParam = params.enabled;
    let enabled: boolean | undefined;
    if (enabledParam?.kind === 'value' && typeof enabledParam.value === 'boolean') {
      enabled = enabledParam.value;
    } else if (enabledParam?.kind === 'modifier' && enabledParam.modifier === 'flipped') {
      enabled = !(ctx.state.fogOverrides?.enabled ?? false);
    }

    const reveal = listValues(params.reveal).filter((value): value is number => typeof value === 'number');
    const hide = listValues(params.hide).filter((value): value is number => typeof value === 'number');
    ctx.setFog({ enabled, reveal, hide });
  },
};

export default setFog;
