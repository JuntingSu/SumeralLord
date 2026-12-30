// 任意值：通配值，无参数；类型由填入位置的参数决定（上下文类型）。
// 只能填入条件参数：运行期解析为 { kind: 'any', type: 槽位元素类型 }，由框架按域展开。
import type { ValueDef } from '../../model.js';
import { display, text } from '../spec-helpers.js';

export const anyValue: ValueDef = {
  op: 'any_value',
  family: 'value',
  allowedIn: ['map', 'terrain'],
  params: [],
  provides: { value: { kind: 'slotAny' } },
  display: display('任意', [text('任意')]),
  // 通配没有实际值，解析阶段短路，不会走到这里。
  resolve: () => ({ ok: false }),
};

export default anyValue;
