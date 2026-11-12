// 窄化转换值组件（§2.3 / §5.6）：失败返回 { ok:false }；list 由框架逐项映射并丢弃失败元素。
import type { LiteralValue, TypeId, ValueContext, ValueDef, ValueResult } from '../../model.js';
import { display, p, param, text } from '../spec-helpers.js';

interface AsSpec {
  op: string;
  source: TypeId;
  target: TypeId;
  label: string;
}

const AS_SPECS: AsSpec[] = [
  { op: 'as_tile', source: 'int', target: 'tile', label: '地块' },
  { op: 'as_seat', source: 'int', target: 'seat', label: '势力' },
  { op: 'as_terrain', source: 'int', target: 'terrain', label: '地形' },
  { op: 'as_difficulty', source: 'int', target: 'difficulty', label: 'AI 难度' },
  { op: 'as_position', source: 'int', target: 'position', label: '方位' },
  { op: 'as_phase', source: 'string', target: 'phase', label: '阶段' },
  { op: 'as_triggerId', source: 'string', target: 'triggerId', label: '触发器' },
  { op: 'as_textId', source: 'string', target: 'textId', label: '文本' },
  { op: 'as_varId', source: 'string', target: 'varId', label: '变量' },
];

const PHASES = new Set(['PREPARE', 'ACTION', 'ADD_POINT', 'END']);

function convert(op: string, value: LiteralValue, ctx: ValueContext): ValueResult {
  const state = ctx.state;
  switch (op) {
    case 'as_tile': {
      const total = state.rows * state.columns;
      return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < total
        ? { ok: true, value }
        : { ok: false };
    }
    case 'as_seat':
      return typeof value === 'number' && state.forces.some((force) => force.seat === value && force.exists)
        ? { ok: true, value }
        : { ok: false };
    case 'as_terrain':
      return typeof value === 'number' && ctx.terrainCatalog?.behaviorOf(value) !== undefined
        ? { ok: true, value }
        : { ok: false };
    case 'as_difficulty':
      return typeof value === 'number' && [1, 2, 3, 255].includes(value)
        ? { ok: true, value }
        : { ok: false };
    case 'as_position':
      return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 9
        ? { ok: true, value }
        : { ok: false };
    case 'as_phase':
      return typeof value === 'string' && PHASES.has(value) ? { ok: true, value } : { ok: false };
    case 'as_triggerId':
      if (typeof value !== 'string') return { ok: false };
      return ctx.triggerIds && !ctx.triggerIds.includes(value) ? { ok: false } : { ok: true, value };
    case 'as_textId':
    case 'as_varId':
      return typeof value === 'string' && value.length > 0 ? { ok: true, value } : { ok: false };
    default:
      return { ok: false };
  }
}

function sourceValue(params: Record<string, { kind: string; value?: LiteralValue }>): LiteralValue | undefined {
  const source = params.source;
  return source?.kind === 'value' ? source.value : undefined;
}

export const asValueComponents: ValueDef[] = AS_SPECS.map((spec) => ({
  op: spec.op,
  family: 'value',
  allowedIn: ['map', 'terrain'],
  params: [param('source', [spec.source], { label: '来源' })],
  provides: { value: { kind: 'const', type: spec.target } },
  display: display(`转为${spec.label}`, [text('将 '), p('source'), text(` 转为${spec.label}`)]),
  resolve(ctx, params) {
    const value = sourceValue(params);
    if (value === undefined) return { ok: false };
    return convert(spec.op, value, ctx);
  },
}));

export default asValueComponents;
