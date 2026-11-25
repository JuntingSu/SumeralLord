// 当前坐标（§5.7）：地形规则自身所在的地块。
// 地形规则按实例编译时 anchor = terrain.tile；写入地图后即"该地形所属坐标"。
import type { ValueDef } from '../../model.js';
import { display, text } from '../spec-helpers.js';

export const selfTile: ValueDef = {
  op: 'self_tile',
  family: 'value',
  allowedIn: ['terrain'],
  params: [],
  provides: { value: { kind: 'const', type: 'tile' } },
  display: display('当前坐标', [text('当前坐标')]),
  resolve(ctx) {
    const tile = ctx.selfTile;
    return typeof tile === 'number' && Number.isInteger(tile)
      ? { ok: true, value: tile }
      : { ok: false };
  },
};

export default selfTile;
