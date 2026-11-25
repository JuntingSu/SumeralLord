// 相对坐标（§5.7）：显式锚点 + 轴向偏移 → 地块，是 relativeTile → tile 的唯一转换器。
// 偏移列表经框架逐项升格；越界按空值处理（滚筒地图列越界按列环绕）。
import type { LiteralValue, ValueDef } from '../../model.js';
import { tileFromOffset } from '../../../game/relative.js';
import { asInt, asLiteral } from '../helpers.js';
import { display, p, param, text } from '../spec-helpers.js';

function asOffset(value: LiteralValue | undefined): { q: number; r: number } | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const q = (value as { q?: unknown }).q;
  const r = (value as { r?: unknown }).r;
  if (!Number.isInteger(q) || !Number.isInteger(r)) return null;
  return { q: Number(q), r: Number(r) };
}

export const relativeTileValue: ValueDef = {
  op: 'relative_tile',
  family: 'value',
  allowedIn: ['map', 'terrain'],
  params: [
    param('anchor', ['tile'], { label: '锚点', description: '目标地块；地形规则请用「当前坐标」' }),
    param('dqr', ['relativeTile'], { label: '相对偏移', description: '轴向偏移 (Δq, Δr)' }),
  ],
  provides: { value: { kind: 'const', type: 'tile' } },
  display: display('相对坐标', [text('相对'), p('anchor'), p('dqr'), text('的地块')]),
  resolve(ctx, params) {
    const anchor = asInt(params.anchor);
    const offset = asOffset(asLiteral(params.dqr));
    if (anchor === null || !offset) return { ok: false };
    const tile = tileFromOffset(anchor, offset, {
      rows: ctx.state.rows,
      columns: ctx.state.columns,
      cylindrical: ctx.state.cylindrical,
    });
    return tile === null ? { ok: false } : { ok: true, value: tile };
  },
};

export default relativeTileValue;
