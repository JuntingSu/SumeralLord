// 地块归属变化（§6.2）：变化类叶子，tile 支持 Any<tile>，from/to 支持 Any<owner>。
import type { ConditionDef } from '../../model.js';
import { anyParam, display, notImplementedEvaluate, p, text } from '../spec-helpers.js';

export const tileOwnerChanged: ConditionDef = {
  op: 'tile_owner_changed',
  family: 'condition',
  allowedIn: ['map'],
  params: [
    anyParam('tile', 'tile', { label: '地块' }),
    anyParam('from', 'owner', { label: '原归属' }),
    anyParam('to', 'owner', { label: '新归属' }),
  ],
  provides: { bool: true },
  listFrom: 'tile',
  display: display('地块归属变化', [
    text('地块 '),
    p('tile'),
    text(' 的归属从 '),
    p('from'),
    text(' 变为 '),
    p('to'),
  ]),
  evaluate: notImplementedEvaluate('tile_owner_changed'),
};
