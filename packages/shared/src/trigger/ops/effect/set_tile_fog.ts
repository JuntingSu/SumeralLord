// 单地块迷雾（§7.1）。
import type { EffectDef } from '../../model.js';
import { display, notImplementedExecute, p, param, text } from '../spec-helpers.js';

export const setTileFog: EffectDef = {
  op: 'set_tile_fog',
  family: 'effect',
  allowedIn: ['map', 'terrain'],
  params: [
    param('tile', ['tile'], { label: '地块' }),
    param('mode', ['fogMode'], { label: '迷雾模式' }),
  ],
  provides: { unit: true },
  display: display('设置地块迷雾', [
    text('将地块 '),
    p('tile'),
    text(' 的迷雾设为 '),
    p('mode'),
  ]),
  execute: notImplementedExecute('set_tile_fog'),
};
