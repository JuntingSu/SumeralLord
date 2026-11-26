// 内置 picker：只提供"如何产出字面量"，主输入框由参数槽按类型渲染。
// 每个 picker 声明产出类型、列表能力与适用范围；同参数位多候选时由参数槽的 "…" 菜单列出。
import { offsetFromTile, parseGenericTypeId } from '@dl/shared';
import { nodeCid } from '../model/nodes';
import { nodeSummary } from '../model/summary';
import type { RelativeTile } from '../model/profile';
import { requestPicker } from './modal-service';
import { registerPicker, type PickerEnv } from './registry';

/** 相对偏移的锚点：取同节点的 anchor 参数（页面元素值）。 */
function anchorOf(env: PickerEnv): number | undefined {
  const sibling = env.literalOf('anchor');
  return typeof sibling === 'number' && Number.isInteger(sibling) ? sibling : undefined;
}

function offsetOf(value: unknown): RelativeTile | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const q = (value as { q?: unknown }).q;
  const r = (value as { r?: unknown }).r;
  if (!Number.isInteger(q) || !Number.isInteger(r)) return null;
  return { q: Number(q), r: Number(r) };
}

registerPicker({
  id: 'builtin.tile',
  label: '棋盘拾取',
  hint: '在地图上点击地块',
  produces: ['tile'],
  list: 'never',
  scopes: ['map'],
  priority: 10,
  run(env) {
    return env.pickers.pickTile();
  },
});

registerPicker({
  id: 'builtin.relativeTile.board',
  label: '相对棋盘',
  hint: '在六边形盘面上点选偏移',
  produces: ['relativeTile'],
  list: 'optional',
  scopes: 'any',
  priority: 20,
  async run(env) {
    const multiple = parseGenericTypeId(env.typeId)?.kind === 'List';
    const current = multiple
      ? (Array.isArray(env.current) ? env.current : [])
          .map((item) => offsetOf(item))
          .filter((item): item is RelativeTile => item !== null)
      : offsetOf(env.current);
    const next = await env.pickers.pickRelativeTile({
      showMap: !!env.mapView,
      anchor: anchorOf(env),
      value: current,
      multiple,
    });
    if (next === null) return null;
    return Array.isArray(next)
      ? next.map((item) => ({ q: item.q, r: item.r }))
      : { q: next.q, r: next.r };
  },
});

registerPicker({
  id: 'builtin.relativeTile.map',
  label: '地图点击',
  hint: '在地图上点选地块，按锚点反推偏移',
  produces: ['relativeTile'],
  list: 'never',
  scopes: ['map'],
  priority: 30,
  available(env) {
    return !!env.mapView && typeof env.mapView.geometry === 'function' && anchorOf(env) !== undefined;
  },
  async run(env) {
    const anchor = anchorOf(env);
    const geo = env.mapView?.geometry();
    if (anchor === undefined || !geo) return null;
    const tile = await env.pickers.pickTile();
    if (tile === null) return null;
    return offsetFromTile(anchor, tile, geo);
  },
});

registerPicker({
  id: 'builtin.relativeTile.offset',
  label: '偏移数值',
  hint: '直接填写 Δq / Δr',
  produces: ['relativeTile'],
  list: 'never',
  scopes: 'any',
  priority: 10,
  async run(env) {
    const value = await requestPicker({
      kind: 'offset',
      title: '相对偏移',
      value: offsetOf(env.current),
      anchor: anchorOf(env),
    });
    return (value as RelativeTile | null) ?? null;
  },
});

registerPicker({
  id: 'builtin.valueCid',
  label: '值引用',
  hint: '选择已有 cid',
  produces: ['valueCid'],
  list: 'never',
  scopes: 'any',
  async run(env) {
    const options = env.doc.values
      .filter((node) => !!nodeCid(node))
      .map((node) => {
        const cid = nodeCid(node) as string;
        return { value: cid, label: `${cid} ${nodeSummary(env.doc, node)}` };
      });
    if (options.length === 0) return null;
    const picked = await requestPicker({
      kind: 'list',
      title: '值引用',
      options,
      value: typeof env.current === 'string' ? env.current : undefined,
    });
    return typeof picked === 'string' ? picked : null;
  },
});

registerPicker({
  id: 'builtin.textTemplate',
  label: '文本编辑器',
  hint: '编辑文本并插入 gamestate 变量',
  produces: ['string'],
  list: 'never',
  scopes: 'any',
  priority: 10,
  async run(env) {
    const value = typeof env.current === 'string' ? env.current : '';
    const picked = await requestPicker({ kind: 'text', title: '编辑文本', value });
    return typeof picked === 'string' ? picked : null;
  },
});
