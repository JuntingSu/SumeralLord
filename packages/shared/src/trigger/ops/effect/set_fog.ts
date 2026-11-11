// 迷雾覆盖（§7.1）：enabled 支持 flipped / unchanged。
import type { EffectDef } from '../../model.js';
import { display, listParam, listSegment, notImplementedExecute, p, param, text } from '../spec-helpers.js';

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
  execute: notImplementedExecute('set_fog'),
};
