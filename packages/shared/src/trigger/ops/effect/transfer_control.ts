// 控制权转移（§7.1）：难度只允许 1/2/255。
import type { EffectDef } from '../../model.js';
import { asInt } from '../helpers.js';
import { display, p, param, text } from '../spec-helpers.js';

export const transferControl: EffectDef = {
  op: 'transfer_control',
  family: 'effect',
  allowedIn: ['map'],
  params: [param('ai_level', ['difficulty'], { label: 'AI 难度' })],
  provides: { unit: true },
  display: display('转移控制权', [text('将控制权移交给 AI（难度 '), p('ai_level'), text('）')]),
  validateSemantic({ values }) {
    const level = values.ai_level;
    if (level?.kind === 'value' && typeof level.value === 'number' && ![1, 2, 255].includes(level.value)) {
      return {
        errors: [
          {
            code: 'trigger.transfer_control_level',
            message: 'AI 难度只能是 1、2 或 255',
            path: 'ai_level',
            severity: 'error',
            source: 'semantic',
          },
        ],
      };
    }
    return {};
  },
  execute(ctx, params) {
    const level = asInt(params.ai_level);
    if (level === null) return;
    ctx.transferControl(level);
  },
};

export default transferControl;
