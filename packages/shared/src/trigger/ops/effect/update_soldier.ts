// 更新兵（§7.1）：patch 至少一项非 unchanged。
import type { EffectDef } from '../../model.js';
import { display, notImplementedExecute, p, patchParam, patchSegment, param, text } from '../spec-helpers.js';

export const updateSoldier: EffectDef = {
  op: 'update_soldier',
  family: 'effect',
  allowedIn: ['map', 'terrain'],
  params: [
    param('tile', ['tile'], { label: '地块' }),
    patchParam('strength', ['int'], { label: '兵力' }),
    patchParam('owner', ['seat'], { label: '归属' }),
    patchParam('movement', ['bool'], { label: '可移动' }),
  ],
  provides: { unit: true },
  display: display('更新兵', [
    text('更新地块 '),
    p('tile'),
    text(' 的兵：'),
    patchSegment(['strength', 'owner', 'movement'], 'strength'),
  ]),
  validateSemantic({ values }) {
    const unchanged = (key: string) => {
      const value = values[key];
      return !value || (value.kind === 'modifier' && value.modifier === 'unchanged');
    };
    if (unchanged('strength') && unchanged('owner') && unchanged('movement')) {
      return {
        errors: [
          {
            code: 'trigger.update_soldier_no_change',
            message: '至少需要修改一项兵力/归属/移动力',
            severity: 'error',
            source: 'semantic',
          },
        ],
      };
    }
    return {};
  },
  execute: notImplementedExecute('update_soldier'),
};
