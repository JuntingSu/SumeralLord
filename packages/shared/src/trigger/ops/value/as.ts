// 窄化转换值组件（§2.3 / §5.6）：失败返回 { ok:false }，由框架按空 list 处理。
import type { TypeId, ValueDef } from '../../model.js';
import { display, notImplementedResolve, p, param, text } from '../spec-helpers.js';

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

export const asValueComponents: ValueDef[] = AS_SPECS.map((spec) => ({
  op: spec.op,
  family: 'value',
  allowedIn: ['map', 'terrain'],
  params: [param('source', [spec.source], { label: '来源' })],
  provides: { value: { kind: 'const', type: spec.target } },
  display: display(`转为${spec.label}`, [text('将 '), p('source'), text(` 转为${spec.label}`)]),
  resolve: notImplementedResolve(spec.op),
}));
