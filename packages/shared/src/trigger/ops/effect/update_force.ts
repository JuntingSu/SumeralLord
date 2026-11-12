// 更新势力（§7.1）：patch 至少一项非 unchanged；flag 用 unrestricted 域。
import type { EffectDef } from '../../model.js';
import { asInt, asString } from '../helpers.js';
import { display, p, patchParam, patchSegment, param, text } from '../spec-helpers.js';

export const updateForce: EffectDef = {
  op: 'update_force',
  family: 'effect',
  allowedIn: ['map', 'terrain'],
  params: [
    param('force', ['seat'], { label: '势力' }),
    patchParam('name', ['string'], { label: '名称' }),
    patchParam('flag', ['int'], { label: '旗帜', domainPolicy: 'unrestricted' }),
    patchParam('team', ['int'], { label: '队伍' }),
    patchParam('points', ['int'], { label: '点数' }),
    patchParam('computer', ['difficulty'], { label: 'AI 难度' }),
  ],
  provides: { unit: true },
  display: display('更新势力', [
    text('更新势力 '),
    p('force'),
    text('：'),
    patchSegment(['name', 'flag', 'team', 'points', 'computer'], 'name'),
  ]),
  validateSemantic({ values }) {
    const keys = ['name', 'flag', 'team', 'points', 'computer'];
    const unchanged = (key: string) => {
      const value = values[key];
      return !value || (value.kind === 'modifier' && value.modifier === 'unchanged');
    };
    if (keys.every(unchanged)) {
      return {
        errors: [
          {
            code: 'trigger.update_force_no_change',
            message: '至少需要修改一项势力属性',
            severity: 'error',
            source: 'semantic',
          },
        ],
      };
    }
    return {};
  },
  execute(ctx, params) {
    const seat = asInt(params.force);
    if (seat === null) return;
    if (!ctx.state.forces.some((force) => force.seat === seat)) return;

    const patch: { name?: string; flag?: number; team?: number; points?: number; computer?: number } = {};
    const name = asString(params.name);
    if (name !== null) patch.name = name;
    const flag = asInt(params.flag);
    if (flag !== null) patch.flag = flag;
    const team = asInt(params.team);
    if (team !== null) patch.team = team;
    const points = asInt(params.points);
    if (points !== null) patch.points = points;
    const computer = asInt(params.computer);
    if (computer !== null) patch.computer = computer;
    if (Object.keys(patch).length === 0) return;
    ctx.updateForce(seat, patch);
  },
};

export default updateForce;
