// display 模板渲染与字面量格式化：句子模板只在一处，UI 不拼字符串。
import type { ComponentDisplay, DisplaySegment, LiteralValue, TypeId } from '@dl/shared';
import { getTypeDef, parseGenericTypeId } from '@dl/shared';

export interface DisplayResolver {
  param(key: string): string;
  list(key: string): string;
  patch(keys?: string[], fallback?: string): string;
  slot(name: string): string;
  /** 展示期条件：key 的值是否在当前文档首次出现；缺省 true（无文档上下文时展开）。 */
  firstUse?(key: string): boolean;
}

function formatSegment(segment: DisplaySegment, resolver: DisplayResolver): string {
  switch (segment.kind) {
    case 'text':
      return segment.text;
    case 'param':
      return resolver.param(segment.key);
    case 'list':
      return resolver.list(segment.key);
    case 'patch':
      return resolver.patch(segment.keys, segment.fallback);
    case 'slot':
      return resolver.slot(segment.name);
    case 'firstUse':
      return resolver.firstUse?.(segment.key) === false
        ? ''
        : segment.segments.map((inner) => formatSegment(inner, resolver)).join('');
    case 'group':
      return segment.segments.map((inner) => formatSegment(inner, resolver)).join('');
  }
}

export function formatDisplay(display: ComponentDisplay, resolver: DisplayResolver): string {
  return display.template.map((segment) => formatSegment(segment, resolver)).join('');
}

/** 字面量展示：枚举 label、布尔、列表、Any、空值。 */
export function formatLiteral(typeId: TypeId | undefined, value: LiteralValue): string {
  if (value === null) return '无';
  if (Array.isArray(value)) {
    const element = typeId ? parseGenericTypeId(typeId)?.element : undefined;
    return value.map((item) => formatLiteral(element, item)).join('、');
  }
  if (typeof value === 'boolean') return value ? '是' : '否';
  if (
    typeId === 'relativeTile' &&
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value)
  ) {
    const q = (value as { q?: unknown }).q;
    const r = (value as { r?: unknown }).r;
    if (Number.isInteger(q) && Number.isInteger(r)) {
      const qs = Number(q) > 0 ? `+${q}` : String(q);
      const rs = Number(r) > 0 ? `+${r}` : String(r);
      return `Δ${qs}, ${rs}`;
    }
  }
  const type = typeId ? getTypeDef(typeId) : undefined;
  if (type?.shape === 'wildcard') return '任意';
  const enumValue = type?.values?.find((entry) => entry.value === value);
  if (enumValue) return enumValue.label;
  return String(value);
}
