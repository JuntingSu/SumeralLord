// 控件注册表：TypeDef.widget → 编辑器控件 key。UI 层按 key 渲染具体 React 组件。
export interface WidgetDescriptor {
  key: string;
  label: string;
  /** 控件实现类别；React 层据此分派 */
  control: 'toggle' | 'number' | 'text' | 'picker' | 'select' | 'list' | 'none';
}

const REGISTRY = new Map<string, WidgetDescriptor>();

export function registerWidget(descriptor: WidgetDescriptor): void {
  if (REGISTRY.has(descriptor.key)) {
    throw new Error(`重复注册控件：${descriptor.key}`);
  }
  REGISTRY.set(descriptor.key, descriptor);
}

export function getWidget(key: string): WidgetDescriptor | undefined {
  return REGISTRY.get(key);
}

export function listWidgets(): WidgetDescriptor[] {
  return [...REGISTRY.values()];
}

const DEFAULTS: WidgetDescriptor[] = [
  { key: 'toggle', label: '开关', control: 'toggle' },
  { key: 'number', label: '数字', control: 'number' },
  { key: 'text', label: '文本', control: 'text' },
  { key: 'tilePicker', label: '地块', control: 'picker' },
  { key: 'relativeTilePicker', label: '相对偏移', control: 'picker' },
  { key: 'seatPicker', label: '势力', control: 'picker' },
  { key: 'ownerPicker', label: '归属', control: 'picker' },
  { key: 'teamPicker', label: '队伍', control: 'picker' },
  { key: 'flagPicker', label: '旗帜', control: 'picker' },
  { key: 'terrainPicker', label: '地形', control: 'picker' },
  { key: 'triggerPicker', label: '触发器', control: 'picker' },
  { key: 'textPicker', label: '文本', control: 'picker' },
  { key: 'varPicker', label: '变量', control: 'picker' },
  { key: 'statePathPicker', label: '状态路径', control: 'picker' },
  { key: 'valueCidPicker', label: '值引用', control: 'picker' },
  { key: 'positionPicker', label: '方位', control: 'select' },
  { key: 'select', label: '枚举', control: 'select' },
  { key: 'listEditor', label: '列表', control: 'list' },
  { key: 'any', label: '任意', control: 'none' },
  { key: 'none', label: '无', control: 'none' },
];

for (const descriptor of DEFAULTS) registerWidget(descriptor);
