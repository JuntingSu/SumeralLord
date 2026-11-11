// 改地形（§7.1）：连线/据点逻辑在 handler 内，不塞进通用 capability。
import type { EffectDef } from '../../model.js';
import { display, notImplementedExecute, p, param, text } from '../spec-helpers.js';

export const setTerrain: EffectDef = {
  op: 'set_terrain',
  family: 'effect',
  allowedIn: ['map'],
  params: [
    param('tile', ['tile'], { label: '地块' }),
    param('terrain', ['terrain'], { label: '地形' }),
  ],
  provides: { unit: true },
  display: display('改地形', [
    text('将地块 '),
    p('tile'),
    text(' 的地形改为 '),
    p('terrain'),
  ]),
  execute: notImplementedExecute('set_terrain'),
};
