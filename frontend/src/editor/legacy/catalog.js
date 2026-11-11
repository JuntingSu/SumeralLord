export const P = (key, type, label, opts = {}) => ({
    key,
    type,
    label,
    def: opts.def,
    any: !!opts.any,
    unchanged: !!opts.unchanged,
    auto: !!opts.auto,
    flipped: !!opts.flipped,
    patch: !!opts.patch,
    spawn: !!opts.spawn,
    min: opts.min,
    max: opts.max,
    maxLen: opts.maxLen,
    values: opts.values,
    placeholder: opts.placeholder,
  });

export const CATALOG = {
    condition: [
      { op: 'and', group: true, label: '全部满足' },
      { op: 'or', group: true, label: '任一满足' },
      { op: 'not', group: true, single: true, label: '不满足' },
      {
        op: 'if', label: '条件分支',
        text: '如果 {test}',
        branches: { then: 'condition', else: 'condition' },
        params: [P('test', 'bool', '条件', { def: 'true' })],
      },
      {
        op: 'tile_owner_changed', label: '地块归属变化',
        text: '地块 {tile} 归属由 {from} 变为 {to}',
        params: [
          P('tile', 'tile', '地块', { any: true }),
          P('from', 'owner', '原归属', { def: 'any', any: true }),
          P('to', 'owner', '新归属', { any: true }),
        ],
      },
      {
        op: 'force_gone', label: '势力消失',
        text: '势力 {force} 消失',
        params: [P('force', 'force', '势力', { any: true, def: 'any' })],
      },
      {
        op: 'state_assert', label: '断言',
        text: '断言 {path} {cmp} {value_mode} {value} {value_ref}',
        params: [
          P('path', 'statePath', '变量'),
          P('cmp', 'compare', '比较', { def: '=' }),
          P('value_mode', 'valueMode', '预期值来源', { def: 'literal' }),
          P('value', 'stateValue', '预期值'),
          P('value_ref', 'statePath', '预期值变量'),
        ],
      },
      {
        op: 'phase_start', label: '阶段开始',
        text: '势力 {force} 的 {phase} 阶段开始，回合 {turn}',
        params: [
          P('force', 'force', '势力', { any: true, def: 'any' }),
          P('phase', 'phase', '阶段', { any: true, def: 'any' }),
          P('turn', 'int', '回合', { any: true, def: 'any', min: 1 }),
        ],
      },
      {
        op: 'phase_end', label: '阶段结束',
        text: '势力 {force} 的 {phase} 阶段结束，回合 {turn}',
        params: [
          P('force', 'force', '势力', { any: true, def: 'any' }),
          P('phase', 'phase', '阶段', { any: true, def: 'any' }),
          P('turn', 'int', '回合', { any: true, def: 'any', min: 1 }),
        ],
      },
      {
        op: 'turn_start', label: '回合开始',
        text: '第 {turn} 回合开始',
        params: [P('turn', 'int', '回合', { any: true, def: 'any', min: 1 })],
      },
      {
        op: 'trigger_fired', label: '触发器连锁',
        text: '连锁自触发器 {trigger_id}',
        params: [P('trigger_id', 'trigger', '触发器', { any: true, def: 'any' })],
      },
    ],
    effect: [
      {
        op: 'spawn_soldier', label: '生成兵',
        text: '在地块 {tile} 为 {force} 生成 {strength} 兵（移动 {movement}）',
        params: [
          P('tile', 'tile', '地块'),
          P('force', 'force', '势力', { spawn: true }),
          P('strength', 'int', '兵力', { min: 1 }),
          P('movement', 'bool', '移动', { def: 'false' }),
        ],
      },
      {
        op: 'update_soldier', label: '修改兵',
        text: '修改地块 {tile} 的兵 {patch_key} {patch_value}',
        params: [
          P('tile', 'tile', '地块'),
          P('strength', 'int', '兵力', { patch: true, unchanged: true, def: 'unchanged', min: 0 }),
          P('owner', 'seat', '归属', { patch: true, unchanged: true, def: 'unchanged' }),
          P('movement', 'bool', '移动', { patch: true, unchanged: true, def: 'unchanged' }),
        ],
      },
      {
        op: 'remove_soldier', label: '移除兵',
        text: '移除地块 {tile} 的兵',
        params: [P('tile', 'tile', '地块')],
      },
      {
        op: 'set_terrain', label: '修改地形',
        text: '把地块 {tile} 的地形改为 {terrain}',
        params: [P('tile', 'tile', '地块'), P('terrain', 'terrain', '地形')],
      },
      {
        op: 'update_force', label: '修改势力',
        text: '修改势力 {force} {patch_key} {patch_value}',
        params: [
          P('force', 'force', '势力'),
          P('name', 'text', '名称', { patch: true, unchanged: true, def: 'unchanged', maxLen: 64 }),
          P('flag', 'flag', '旗帜', { patch: true, unchanged: true, def: 'unchanged' }),
          P('team', 'team', '队伍', { patch: true, unchanged: true, def: 'unchanged' }),
          P('points', 'int', '加点', { patch: true, unchanged: true, def: 'unchanged', min: 0 }),
          P('computer', 'difficulty', '难度', { patch: true, unchanged: true, def: 'unchanged' }),
        ],
      },
      {
        op: 'clear_force', label: '清除势力',
        text: '清除势力 {force}',
        params: [P('force', 'force', '势力')],
      },
      {
        op: 'transfer_control', label: '转移控制权',
        text: '把玩家势力控制权交给新建 AI，AI 难度 {ai_level}',
        params: [P('ai_level', 'difficulty', 'AI 难度', { values: [1, 2, 255] })],
      },
      {
        op: 'set_turn_order', label: '设置行动顺序',
        text: '设置行动顺序为 {order}',
        params: [P('order', 'orderEditor', '座次顺序')],
      },
      {
        op: 'set_fog', label: '设置迷雾',
        text: '设置迷雾：{enabled}',
        params: [
          P('enabled', 'bool', '开关', { flipped: true, unchanged: true, def: 'unchanged' }),
        ],
      },
      {
        op: 'set_tile_fog', label: '设置迷雾地块',
        text: '地块 {tile} 迷雾：{mode}',
        params: [
          P('tile', 'tile', '地块'),
          P('mode', 'tileFogMode', '迷雾状态', { def: 'fog' }),
        ],
      },
      {
        op: 'show_text', label: '显示文本',
        text: '文本ID：{text_id}，内容：{text}（位置 {placement}）',
        params: [
          P('text_id', 'textId', '文本ID', { maxLen: 64, placeholder: '指定文本 id 或点触发器拾取' }),
          P('text', 'textEditor', '内容', { maxLen: 4000 }),
          P('placement', 'placement', '位置', { def: 'screen:top-right' }),
        ],
      },
      {
        op: 'show_choice_text', label: '显示选项文本',
        text: '文本ID：{text_id}，内容：{text}（位置 {placement}）',
        params: [
          P('text_id', 'textId', '文本ID', { maxLen: 64, placeholder: '指定文本 id 或点触发器拾取' }),
          P('text', 'textEditor', '内容', { maxLen: 4000 }),
          P('placement', 'placement', '位置', { def: 'screen:top-right' }),
        ],
      },
      {
        op: 'hide_text', label: '隐藏文本',
        text: '隐藏 {text_id}',
        params: [P('text_id', 'textId', '文本ID', { maxLen: 64, placeholder: '指定文本 id 或点触发器拾取' })],
      },
      {
        op: 'declare', label: '设置数字变量',
        text: '设置数字变量 ID {var_id} 值 {init} {init_mode} {init_ref}',
        params: [
          P('var_id', 'text', 'ID', { maxLen: 64, placeholder: '变量 id' }),
          P('init', 'int', '值'),
          P('init_mode', 'varValueMode', '输入方式', { def: 'literal' }),
          P('init_ref', 'statePath', '变量'),
        ],
      },
      {
        op: 'change', label: '修改数字变量',
        text: '修改数字变量 ID {var_id} {operator} {param} {param_mode} {param_ref}',
        params: [
          P('var_id', 'varId', 'ID', { maxLen: 64, placeholder: '变量 id 或点触发器拾取' }),
          P('operator', 'operator', '运算符', { def: '+' }),
          P('param', 'int', '值'),
          P('param_mode', 'varValueMode', '输入方式', { def: 'literal' }),
          P('param_ref', 'statePath', '变量'),
        ],
      },
      {
        op: 'insert_move_intent', label: '插入移动意图',
        text: '让 {force} 把地块 {from} 的兵移动到 {to}',
        params: [P('force', 'force', '势力'), P('from', 'tile', '起点'), P('to', 'tile', '终点')],
      },
      {
        op: 'insert_attack_intent', label: '插入进攻意图',
        text: '让 {force} 从地块 {from} 进攻 {to}',
        params: [P('force', 'force', '势力'), P('from', 'tile', '起点'), P('to', 'tile', '终点')],
      },
      {
        op: 'insert_add_point_intent', label: '插入加点意图',
        text: '让 {force} 在地块 {coordinate} 加点 {amount}',
        params: [P('force', 'force', '势力'), P('coordinate', 'tile', '地块'), P('amount', 'int', '点数', { min: 1 })],
      },
      {
        op: 'end_game', label: '结束游戏',
        text: '游戏结束，获胜队伍 {winning_team}',
        params: [P('winning_team', 'team', '获胜队伍')],
      },
      {
        op: 'if', label: '条件效果',
        text: '如果 {test}',
        branches: { then: 'effect', else: 'effect' },
        params: [P('test', 'bool', '条件', { def: 'true' })],
      },
    ],
  };

  /** 可创建为游离组件的值类型 */
export const FREE_VALUE_OPTIONS = [
    { mode: 'state', label: '当前值' },
    { mode: 'before', label: '前态值' },
    { mode: 'variable', label: '变量' },
    { mode: 'condition', label: '引用值' },
    { mode: 'boolRef', label: '布尔引用' },
    { mode: 'boolCond', label: '内联条件' },
    { mode: 'list', label: '列表值' },
    { mode: 'assert', label: '条件列表值' },
    { mode: 'any', label: '任意' },
  ];

for (const kind of ['condition', 'effect']) {
  for (const def of CATALOG[kind]) def.kind = kind;
}

export function defOf(kind, op) {
  return (CATALOG[kind] || []).find((d) => d.op === op) || null;
}

export function defOfOp(op) {
  return defOf('condition', op) || defOf('effect', op);
}
