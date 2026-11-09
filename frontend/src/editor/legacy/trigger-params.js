// 触发器参数转换与值组件类型判定：纯函数，不依赖 DOM。
export function createTriggerParamHelpers({
  PHASES,
  TERRAINS,
  TERRAIN_ALIASES,
  SCREEN_POSITIONS,
  AI_LEVELS,
}) {
  function convertParam(param, raw, ctx) {
    const v = raw.trim();
    const sentinel = () => {
      if (v === 'any' && param.any) return 'any';
      if (v === 'unchanged' && param.unchanged) return 'unchanged';
      if (v === 'auto' && param.auto) return 'auto';
      if (v === 'flipped' && param.flipped) return 'flipped';
      return undefined;
    };
    const intValue = () => {
      const n = Number(v);
      if (!Number.isInteger(n)) throw new Error(`「${param.label}」需为整数`);
      if (param.min !== undefined && n < param.min) throw new Error(`「${param.label}」不能小于 ${param.min}`);
      if (param.max !== undefined && n > param.max) throw new Error(`「${param.label}」不能大于 ${param.max}`);
      return n;
    };
    const s = sentinel();
    if (s !== undefined) return s;
    switch (param.type) {
      case 'tile': {
        const n = intValue();
        if (n < 0 || n >= ctx.total) throw new Error(`「${param.label}」需为 0..${ctx.total - 1} 的地块序号`);
        return n;
      }
      case 'int':
        return intValue();
      case 'flag':
        return intValue();
      case 'text': {
        if (param.maxLen !== undefined && v.length > param.maxLen) {
          throw new Error(`「${param.label}」不能超过 ${param.maxLen} 个字符`);
        }
        return v;
      }
      case 'force': {
        if (v === 'player') return 'player';
        if (param.spawn && v === 'next_after_player') return 'next_after_player';
        const n = Number(v);
        if (!Number.isInteger(n) || !ctx.seats.has(n)) throw new Error(`「${param.label}」需为现有势力座次或 player`);
        return n;
      }
      case 'seat': {
        const n = Number(v);
        if (!Number.isInteger(n) || !ctx.seats.has(n)) throw new Error(`「${param.label}」需为现有势力座次`);
        return n;
      }
      case 'owner': {
        if (v === 'player' || v === 'any' || v === 'null') return v;
        const n = Number(v);
        if (!Number.isInteger(n) || !ctx.seats.has(n)) {
          throw new Error(`「${param.label}」需为现有势力座次、any（任意）或 null（无主/中立）`);
        }
        return n;
      }
      case 'team': {
        const n = Number(v);
        if (!Number.isInteger(n) || !ctx.teams.has(n)) throw new Error(`「${param.label}」需为地图中已有的队伍编号`);
        return n;
      }
      case 'difficulty': {
        const n = Number(v);
        const allowed = param.values || AI_LEVELS;
        if (!allowed.includes(n)) throw new Error(`「${param.label}」需为 ${allowed.join('/')}`);
        return n;
      }
      case 'trigger': {
        if (v === 'any') return 'any';
        if (!ctx.ids.has(v)) throw new Error(`触发器「${v}」不存在`);
        return v;
      }
      case 'bool': {
        if (v === 'true' || v === '1') return true;
        if (v === 'false' || v === '0') return false;
        throw new Error(`「${param.label}」需为 true/false`);
      }
      case 'phase':
        if (v === 'any') return 'any';
        if (!PHASES.includes(v)) throw new Error(`「${param.label}」需为 ${PHASES.join('/')} 或 any`);
        return v;
      case 'terrain': {
        const n = /^[0-9]+$/.test(v) ? Number(v) : TERRAIN_ALIASES[v];
        if (!TERRAINS.includes(n)) throw new Error(`「${param.label}」需为 0/1/3/4/5 或已引用地形槽位，或 虚空/平原/海洋/山地/据点`);
        return n;
      }
      case 'compare':
        if (!['=', '!=', '>', '<', '>=', '<=', 'changed'].includes(v)) throw new Error('「比较」需为 = / != / > / < / >= / <= / changed');
        return v;
      case 'tileFogMode':
        if (!['fog', 'open', 'global', 'flip'].includes(v)) throw new Error('「迷雾状态」非法');
        return v;
      case 'position':
        if (!SCREEN_POSITIONS.includes(v)) throw new Error(`「${param.label}」需为 ${SCREEN_POSITIONS.join('/')}`);
        return v;
      case 'placement': {
        const [kind, rest] = v.split(':');
        if (kind === 'tile') {
          const n = Number(rest);
          if (!Number.isInteger(n) || n < 0 || n >= ctx.total) {
            throw new Error(`「${param.label}」的地块需为 0..${ctx.total - 1} 的序号`);
          }
          return { kind: 'tile', tile: n };
        }
        if (kind === 'screen') {
          const pos = rest || 'top-right';
          if (!SCREEN_POSITIONS.includes(pos)) throw new Error(`「${param.label}」的屏幕方位非法`);
          return { kind: 'screen', position: pos };
        }
        throw new Error(`「${param.label}」需为 screen:<方位> 或 tile:<序号>`);
      }
      case 'tileList': {
        const arr = v.split(/[,，\s]+/).filter(Boolean).map(Number);
        if (arr.some((n) => !Number.isInteger(n) || n < 0 || n >= ctx.total)) {
          throw new Error(`「${param.label}」需为逗号分隔的地块序号`);
        }
        return arr;
      }
      case 'seatList':
      case 'orderEditor': {
        const arr = v.split(/[,，\s]+/).filter(Boolean).map(Number);
        if (
          arr.length !== ctx.seatCount ||
          arr.some((n) => !ctx.seats.has(n)) ||
          new Set(arr).size !== arr.length
        ) {
          throw new Error(`「${param.label}」需包含全部 ${ctx.seatCount} 个势力座次且不重复`);
        }
        return arr;
      }
      default:
        return v;
    }
  }

  // ---------- 参数引用：条件筛选列表 / gamestate 当前值·前态值 ----------
  const PARAM_REF_KIND = {
    tile: 'tile',
    force: 'seat',
    owner: 'seat',
    trigger: 'trigger',
    phase: 'phase',
    int: 'int',
    flag: 'int',
    bool: 'bool',
    terrain: 'terrain',
    difficulty: 'difficulty',
    textId: 'text',
    varId: 'var',
    tileList: 'tileList',
    seatList: 'seatList',
    orderEditor: 'seatList',
  };

  function refKindOf(node, param) {
    if (!param) return null;
    if (param.type === 'text') {
      if (node.op === 'update_force' && param.key === 'name') return 'textValue';
      if (param.key === 'var_id') return 'var';
      return null;
    }
    if (
      param.type === 'statePath' ||
      param.type === 'stateValue' ||
      param.type === 'textEditor' ||
      param.type === 'placement' ||
      param.type === 'position' ||
      param.type === 'compare' ||
      param.type === 'valueMode' ||
      param.type === 'varValueMode' ||
      param.type === 'operator'
    ) {
      return null;
    }
    return PARAM_REF_KIND[param.type] || null;
  }

  function refFilterType(kind) {
    if (kind === 'intList') return 'int';
    if (kind === 'tile' || kind === 'tileList') return 'tile';
    if (kind === 'seat' || kind === 'owner' || kind === 'seatList') return 'seat';
    if (kind === 'trigger') return 'trigger';
    if (kind === 'text') return 'text';
    if (kind === 'var') return 'var';
    return null;
  }

  function isListRefKind(kind) {
    return kind === 'tileList' || kind === 'seatList' || kind === 'intList';
  }

  /** 状态路径类型能否作为该参数的值（与 shared params.ts 保持一致） */
  function refStateKindOk(stateKind, kind) {
    if (kind === 'int') return ['int', 'terrain', 'difficulty', 'seat', 'owner'].includes(stateKind);
    if (kind === 'tile') return stateKind === 'int';
    if (kind === 'terrain') return stateKind === 'terrain' || stateKind === 'int';
    if (kind === 'difficulty') return stateKind === 'difficulty' || stateKind === 'int';
    if (kind === 'seat' || kind === 'owner') {
      return ['seat', 'owner', 'int'].includes(stateKind);
    }
    if (kind === 'bool') return stateKind === 'bool' || stateKind === 'textVisible';
    if (kind === 'text' || kind === 'textValue') {
      return ['text', 'phase', 'intent'].includes(stateKind);
    }
    if (kind === 'phase') return stateKind === 'phase' || stateKind === 'text';
    if (kind === 'trigger') return stateKind === 'text';
    if (kind === 'var') return stateKind === 'int' || stateKind === 'text';
    return false;
  }

  function pathArgFilterType(key) {
    if (key === 'seat') return 'seat';
    if (key === 'tile') return 'tile';
    if (key === 'trigger') return 'trigger';
    if (key === 'text') return 'text';
    if (key === 'var') return 'var';
    return null;
  }

  function pathArgStateKindOk(stateKind, key) {
    if (key === 'seat') return ['seat', 'owner', 'int'].includes(stateKind);
    if (key === 'tile') return stateKind === 'int';
    return stateKind === 'text';
  }

  return {
    convertParam,
    refKindOf,
    refFilterType,
    isListRefKind,
    refStateKindOk,
    pathArgFilterType,
    pathArgStateKindOk,
  };
}
