// 组件注册表与 build 期完整性校验（§4 / §12.1）。
// 单一事实来源：op 定义、display、handler 都在各自文件；这里只汇总与查错。
import type {
  ComponentDef,
  ComponentFamily,
  DisplaySegment,
  ParamDef,
  ValidationIssue,
} from '../model.js';
import { BUILTIN_COMPONENTS } from '../ops/index.js';
import { predicateParams } from '../params.js';
import { validateParamRelation } from '../param-relation.js';
import { getTypeDef, parseGenericTypeId } from '../types/catalog.js';

const REGISTRY = new Map<string, ComponentDef>();

export function componentKey(family: ComponentFamily, op: string): string {
  return `${family}:${op}`;
}

export function registerComponent(def: ComponentDef): void {
  const key = componentKey(def.family, def.op);
  if (REGISTRY.has(key)) throw new Error(`重复注册组件：${key}`);
  REGISTRY.set(key, def);
}

for (const def of BUILTIN_COMPONENTS) registerComponent(def);

export function getComponent(family: ComponentFamily, op: string): ComponentDef | undefined {
  return REGISTRY.get(componentKey(family, op));
}

export function hasComponent(family: ComponentFamily, op: string): boolean {
  return REGISTRY.has(componentKey(family, op));
}

export function allComponents(): ComponentDef[] {
  return [...REGISTRY.values()];
}

export function componentsOf(family: ComponentFamily): ComponentDef[] {
  return allComponents().filter((def) => def.family === family);
}

function issue(code: string, message: string, path?: string): ValidationIssue {
  return { code, message, path, severity: 'error', source: 'spec' };
}

function flattenDisplay(segments: readonly DisplaySegment[], out: DisplaySegment[] = []): DisplaySegment[] {
  for (const segment of segments) {
    out.push(segment);
    if (segment.kind === 'group' || segment.kind === 'firstUse') {
      flattenDisplay(segment.segments, out);
    }
  }
  return out;
}

function validateParam(base: string, param: ParamDef): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const path = `${base}.${param.key}`;

  if (!/^[a-z][a-z0-9_]*$/.test(param.key)) {
    issues.push(issue('trigger.spec.param_key', `${path}: 参数名不合法`, path));
  }

  if (param.type.kind === 'static') {
    const accepted = param.type.accepted;
    if (accepted.length === 0) {
      issues.push(issue('trigger.spec.param_no_type', `${path}: accepted 不能为空`, path));
    } else {
      const chosen = accepted.length > 1 ? param.type.defaultType : accepted[0];
      if (!chosen) {
        issues.push(issue('trigger.spec.param_no_default_type', `${path}: 多类型参数必须指定 defaultType`, path));
      } else {
        if (accepted.length > 1 && !accepted.includes(chosen)) {
          issues.push(issue('trigger.spec.param_default_type', `${path}: defaultType 必须属于 accepted`, path));
        }
        {
          const chosenDef = getTypeDef(chosen);
          const hasDefault = Boolean(
            param.default ||
              param.modifiers?.default ||
              chosenDef?.default !== undefined ||
              chosenDef?.defaultProvider,
          );
          if (!hasDefault) {
            issues.push(issue('trigger.spec.param_default', `${path}: 参数没有可确定的默认值`, path));
          }
        }
      }
    }
  }

  if (param.modifiers) {
    if (param.modifiers.allowed.length === 0) {
      issues.push(issue('trigger.spec.modifier_empty', `${path}: modifiers.allowed 不能为空`, path));
    }
    if (param.modifiers.default && !param.modifiers.allowed.includes(param.modifiers.default)) {
      issues.push(issue('trigger.spec.modifier_default', `${path}: 默认修饰符不在 allowed 中`, path));
    }
  }

  // 同一参数不能同时声明 A 与 List<A>：否则运行期无法判断该整表填入还是逐项升格。
  if (param.type.kind === 'static') {
    const accepted = new Set(param.type.accepted);
    for (const type of accepted) {
      const parsed = parseGenericTypeId(type);
      if (parsed?.kind === 'List' && accepted.has(parsed.element)) {
        issues.push(
          issue(
            'trigger.spec.param_list_conflict',
            `${path}: 参数同时声明了 ${parsed.element} 与 ${type}，列表填入会歧义`,
            path,
          ),
        );
      }
    }
  }

  return issues;
}

/**
 * 参数关系校验：语法、参数存在、不重复、操作数可展开，且覆盖全部可展开参数。
 * 约束来自"严格覆盖"：漏写等于悄悄改变组合语义，必须报错。
 */
function validateRelation(base: string, def: ComponentDef): ValidationIssue[] {
  return validateParamRelation(def.paramRelation, def.params, base);
}

/** 单个组件的完整性校验；测试与 build 都走这里。 */
export function validateComponent(def: ComponentDef): ValidationIssue[] {
  const base = `${def.family}:${def.op}`;
  const issues: ValidationIssue[] = [];

  if (!/^[a-z][a-zA-Z0-9_]*$/.test(def.op)) {
    issues.push(issue('trigger.spec.op_name', `${base}: op 名不合法`, base));
  }
  if (def.allowedIn.length === 0) {
    issues.push(issue('trigger.spec.allowed_in', `${base}: allowedIn 不能为空`, base));
  }
  if (!def.display.label) {
    issues.push(issue('trigger.spec.display_label', `${base}: display.label 必填`, base));
  }

  const paramByKey = new Map<string, ParamDef>();
  for (const param of def.params) {
    if (paramByKey.has(param.key)) {
      issues.push(issue('trigger.spec.param_duplicate', `${base}.${param.key}: 参数重复`, `${base}.${param.key}`));
      continue;
    }
    paramByKey.set(param.key, param);
    issues.push(...validateParam(base, param));
  }
  issues.push(...validateRelation(base, def));

  const slotByName = new Map<string, { name: string }>();
  const slotUsage = new Map<string, number>();
  const displayedParams = new Set<string>();
  for (const segment of flattenDisplay(def.display.template)) {
    if (segment.kind === 'param' || segment.kind === 'list') {
      displayedParams.add(segment.key);
      if (!paramByKey.has(segment.key)) {
        issues.push(issue('trigger.spec.display_key', `${base}: display 引用不存在参数 ${segment.key}`, `${base}.display`));
      }
    } else if (segment.kind === 'patch') {
      const keys = segment.keys ?? def.params.filter((param) => param.patch).map((param) => param.key);
      for (const key of keys) {
        displayedParams.add(key);
        const param = paramByKey.get(key);
        if (!param) {
          issues.push(issue('trigger.spec.display_key', `${base}: patch 引用不存在参数 ${key}`, `${base}.display`));
        } else if (!param.patch) {
          issues.push(issue('trigger.spec.patch_param', `${base}: 参数 ${key} 未声明 patch`, `${base}.display`));
        }
      }
    } else if (segment.kind === 'slot') {
      slotUsage.set(segment.name, (slotUsage.get(segment.name) ?? 0) + 1);
    }
  }

  // 反向覆盖：非动态组参数必须出现在模板里，否则句子式卡片上既看不到也改不了。
  for (const param of def.params) {
    if (param.dynamicGroup || displayedParams.has(param.key)) continue;
    issues.push(
      issue('trigger.spec.display_coverage', `${base}: 参数 ${param.key} 未出现在 display 模板`, `${base}.display`),
    );
  }

  for (const slot of def.slots ?? []) {
    if (slotByName.has(slot.name)) {
      issues.push(issue('trigger.spec.slot_duplicate', `${base}: slot ${slot.name} 重复`, `${base}.slot`));
      continue;
    }
    slotByName.set(slot.name, slot);
    const count = slotUsage.get(slot.name) ?? 0;
    if (count !== 1) {
      issues.push(issue('trigger.spec.slot_usage', `${base}: slot ${slot.name} 在模板中出现 ${count} 次`, `${base}.slot`));
    }
    if (def.family === 'condition' && slot.slotKind !== 'condition') {
      issues.push(issue('trigger.spec.slot_kind', `${base}: 条件组件只能声明 condition slot`, `${base}.slot`));
    }
    if (def.family === 'effect' && slot.slotKind !== 'effect') {
      issues.push(issue('trigger.spec.slot_kind', `${base}: 效果组件只能声明 effect slot`, `${base}.slot`));
    }
  }
  for (const [name] of slotUsage) {
    if (!slotByName.has(name)) {
      issues.push(issue('trigger.spec.slot_unknown', `${base}: 模板引用未声明的 slot ${name}`, `${base}.slot`));
    }
  }

  if (def.family === 'condition') {
    if (typeof def.evaluate !== 'function') {
      issues.push(issue('trigger.spec.handler', `${base}: 缺少 evaluate`, base));
    }
    if (def.listFrom) {
      const key = typeof def.listFrom === 'string' ? def.listFrom : def.listFrom.arg;
      const param = paramByKey.get(key);
      if (!param) {
        issues.push(issue('trigger.spec.list_from', `${base}: listFrom 指向不存在的参数 ${key}`, base));
      } else if (param.listable === false) {
        issues.push(issue('trigger.spec.list_from', `${base}: listFrom 不能指向 listable:false 的参数 ${key}`, base));
      }
    }
  } else if (def.family === 'effect') {
    if (typeof def.execute !== 'function') {
      issues.push(issue('trigger.spec.handler', `${base}: 缺少 execute`, base));
    }
  } else {
    if (typeof def.resolve !== 'function') {
      issues.push(issue('trigger.spec.handler', `${base}: 缺少 resolve`, base));
    }
    if (!def.provides?.value) {
      issues.push(issue('trigger.spec.provides', `${base}: 值组件缺少 provides.value`, base));
    }
  }

  // activeWhen 依赖必须存在且无环
  const dependencies = new Map<string, string[]>();
  for (const param of def.params) {
    if (param.activeWhen) dependencies.set(param.key, predicateParams(param.activeWhen));
  }
  const visiting = new Set<string>();
  const done = new Set<string>();
  let cycleReported = false;
  const visit = (key: string): boolean => {
    if (done.has(key)) return false;
    if (visiting.has(key)) return true;
    visiting.add(key);
    for (const dep of dependencies.get(key) ?? []) {
      if (!paramByKey.has(dep)) {
        issues.push(issue('trigger.spec.active_when_missing', `${base}.${key}: activeWhen 引用不存在参数 ${dep}`, `${base}.${key}`));
        continue;
      }
      if (visit(dep)) return true;
    }
    visiting.delete(key);
    done.add(key);
    return false;
  };
  for (const key of dependencies.keys()) {
    if (cycleReported) break;
    if (visit(key)) {
      issues.push(issue('trigger.spec.active_when_cycle', `${base}: activeWhen 依赖存在环`, `${base}.${key}`));
      cycleReported = true;
    }
  }

  return issues;
}

export function validateRegistry(): ValidationIssue[] {
  return allComponents().flatMap(validateComponent);
}

export function assertRegistryValid(): void {
  const issues = validateRegistry();
  if (issues.length > 0) {
    const detail = issues.slice(0, 10).map((item) => `${item.path ?? '-'}: ${item.message}`).join('\n');
    throw new Error(`触发器组件注册表不完整（${issues.length} 项）：\n${detail}`);
  }
}
