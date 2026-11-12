// 设置行动顺序（§7.1）：必须是座次排列，不能重复。
import type { EffectDef } from '../../model.js';
import { listValues } from '../helpers.js';
import { display, listParam, listSegment, text } from '../spec-helpers.js';

export const setTurnOrder: EffectDef = {
  op: 'set_turn_order',
  family: 'effect',
  allowedIn: ['map'],
  params: [listParam('order', 'seat', { label: '行动顺序' })],
  provides: { unit: true },
  display: display('设置行动顺序', [text('设置行动顺序：'), listSegment('order')]),
  validateSemantic({ values, map }) {
    const order = values.order;
    if (order?.kind !== 'list') return {};
    const seats = order.values.filter((value): value is number => typeof value === 'number');
    if (seats.length !== order.values.length) {
      return {
        errors: [
          {
            code: 'trigger.turn_order_type',
            message: '行动顺序只能包含座次',
            path: 'order',
            severity: 'error',
            source: 'semantic',
          },
        ],
      };
    }
    if (new Set(seats).size !== seats.length) {
      return {
        errors: [
          {
            code: 'trigger.turn_order_duplicate',
            message: '行动顺序不能重复',
            path: 'order',
            severity: 'error',
            source: 'semantic',
          },
        ],
      };
    }
    if (map) {
      const expected = new Set(
        map.seats().map((option) => option.value).filter((value): value is number => typeof value === 'number'),
      );
      if (seats.length !== expected.size || seats.some((seat) => !expected.has(seat))) {
        return {
          errors: [
            {
              code: 'trigger.turn_order_permutation',
              message: '行动顺序必须是全部座次的一个排列',
              path: 'order',
              severity: 'error',
              source: 'semantic',
            },
          ],
        };
      }
    }
    return {};
  },
  execute(ctx, params) {
    const order = listValues(params.order).filter((value): value is number => typeof value === 'number');
    if (order.length === 0) return;
    ctx.setTurnOrder(order);
  },
};

export default setTurnOrder;
