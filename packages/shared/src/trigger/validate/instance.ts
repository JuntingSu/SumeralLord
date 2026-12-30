// 实例校验（§12.1 第 2/3 层）：类型、activeWhen、patch、list、slot、cid/ref_value。
import { domainContains } from '../domains.js';
import type {
  ComponentDef,
  ComponentFamily,
  ComponentNode,
  ComponentNodeObject,
  LiteralValue,
  MacroDef,
  MacroInstance,
  ParamDef,
  ParamValue,
  ResolvedParams,
  SlotDef,
  TriggerDefV4,
  TriggerEntryV4,
  TriggerMacroInstance,
  TypeEnv,
  TypeId,
  ValidationIssue,
  ValueLibraryEntry,
} from '../model.js';
import {
  declaredTypeOf,
  findParam,
  flattenParamValues,
  inferredValueType,
  inferValueTypeFromShape,
  isAnyValue,
  isParamActive,
} from '../params.js';
import { getComponent } from '../spec/registry.js';
import { isMacroInstance } from '../serialize.js';
import { isComponentMacroDef, isTriggerMacroDef, isTriggerMacroInstance } from '../model.js';
import { gamestateListType, gamestateParamType, gamestateQuantifier } from '../gamestate.js';
import { parseStatePath, stateCompareValues, statePathSupported } from '../state-paths.js';
import { getTypeDef, parseGenericTypeId } from '../types/catalog.js';
import { deriveMacroHoles, validateMacroDef } from '../macro/validate.js';
import { expandTriggerEntries } from '../macro/expand-triggers.js';
import { elementTypeOrSelf, evalTypeExpr } from '../types/expr.js';
import { acceptsType, isAssignable } from '../types/order.js';
import { paramSelectedType } from '../types/param-type.js';
import {
  collectCidRefs,
  collectCidsFromNode,
  collectTriggerCids,
  macroKey,
  makeContext,
  withTriggerIds,
  type CidEntry,
  type CidTable,
  type ContextInput,
  type TriggerValidationContext,
} from './context.js';
import { issue, joinPath, withPathPrefix } from './issues.js';

/** P2 的 v4 地图触发器切片；P4 再并入 MapFullData。 */
export interface TriggerDocumentV4 {
  /** 4 = 纯普通触发器；5 = 含触发器宏实例（写入端在含组合时写 5） */
  trigger_schema_version?: number;
  triggers?: TriggerEntryV4[];
  value_library?: ValueLibraryEntry[];
  macros?: MacroDef[];
}

interface ComponentCheck {
  /** 同一 trigger 作用域的 cid → 输出类型 */
  cidTypes: Record<string, TypeId>;
  /** 当前节点所处的类型位置；值节点必须可赋给它 */
  expected?: TypeId;
  position?: 'root' | 'single' | 'list';
  /** 在 trigger / 值库作用域内校验时，ref_value 的 cid 必须存在 */
  enforceCids?: boolean;
}

const MAX_VALUE_DEPTH = 64;

// ---------- 类型推导 ----------

/**
 * 一次组合里该参数的取值类型：声明直接命中值类型 → 整表；
 * 否则值按元素升格 → 元素类型（T 参数收到 List<T>、List<T> 参数收到 List<List<T>>）。
 */
function paramValueType(param: ParamDef, valueType: TypeId): TypeId {
  const accepted = param.type.kind === 'static' ? param.type.accepted : [];
  if (accepted.some((type) => isAssignable(valueType, type))) return valueType;
  const element = elementTypeOrSelf(valueType);
  if (accepted.some((type) => isAssignable(element, type))) return element;
  return accepted.length > 0 ? element : valueType;
}

function buildTypeEnv(
  def: ComponentDef,
  node: ComponentNodeObject,
  ctx: TriggerValidationContext,
  cidTypes: Record<string, TypeId>,
  depth: number,
): TypeEnv {
  const flat = flattenParamValues(node.params);
  const env: TypeEnv = { types: {}, modes: {}, pathTypes: {}, cidTypes };

  const pathValue = flat.path;
  if (pathValue?.kind === 'literal' && typeof pathValue.value === 'string') {
    const parsed = parseStatePath(pathValue.value);
    if (parsed) {
      env.pathTypes = {
        path: parsed.def.type,
      };
    }
  }

  for (const param of def.params) {
    const value = flat[param.key];
    if (!value) continue;
    if (param.type.kind === 'static') {
      if (value.kind === 'literal') {
        if (Array.isArray(value.value)) {
          const declared = inferredValueType(value, param);
          if (declared) env.types[param.key] = paramValueType(param, declared);
        } else {
          const declared = declaredTypeOf(value, param);
          if (declared) env.types[param.key] = declared;
        }
      } else if (value.kind === 'value') {
        if (isAnyValue(value)) {
          // 通配绑定：类型取槽位元素类型，并记模式供 listFrom 投影使用。
          const selected = paramSelectedType(param);
          const element = selected ? elementTypeOrSelf(selected) : undefined;
          if (element) {
            env.types[param.key] = element;
            env.modes = { ...env.modes, [param.key]: 'any' };
          }
        } else {
          const output = valueTypeOfNode(value.node, ctx, cidTypes, depth + 1);
          if (output) env.types[param.key] = paramValueType(param, output);
        }
      }
    } else {
      const type = evalTypeExpr(param.type.type, env);
      if (type) env.types[param.key] = type;
    }
  }
  return env;
}

function valueTypeOfNode(
  node: ComponentNode,
  ctx: TriggerValidationContext,
  cidTypes: Record<string, TypeId>,
  depth = 0,
): TypeId | undefined {
  if (depth > MAX_VALUE_DEPTH || isMacroInstance(node)) return undefined;
  const def = getComponent('value', node.op);
  if (!def || def.family !== 'value') return undefined;
  const env = buildTypeEnv(def, node, ctx, cidTypes, depth);
  return evalTypeExpr(def.provides.value, env);
}

/**
 * List 槽位的宽松判定：
 * - 空 list_value 的元素类型由槽位决定；
 * - condition_value 的列表投影由内部条件在运行时推导；
 * - 宏 provides 留到展开后校验。
 */
function valueProvidesListForSlot(node: ComponentNode, expected: readonly TypeId[]): boolean {
  const target = expected[0];
  if (!target || parseGenericTypeId(target)?.kind !== 'List') return false;
  if (isMacroInstance(node)) return true;
  if (node.op === 'condition_value') return true;
  if (node.op === 'list_value') {
    const items = node.params.items;
    return items?.kind === 'literal' && Array.isArray(items.value) && items.value.length === 0;
  }
  return false;
}

// ---------- 字面量/域检查 ----------

function runtimeTypeMatches(typeId: TypeId, value: LiteralValue): boolean {
  const type = getTypeDef(typeId);
  if (!type) return false;
  if (value === null) {
    return type.nullable === true || type.shape === 'nullable';
  }
  if (type.shape === 'enum') {
    return !!type.values?.some((entry) => entry.value === value);
  }
  switch (type.runtimeType) {
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'string':
      return typeof value === 'string';
    case 'object':
      return (
        typeof value === 'object' &&
        !Array.isArray(value) &&
        Number.isInteger((value as { q?: unknown }).q) &&
        Number.isInteger((value as { r?: unknown }).r)
      );
    case 'array':
      return Array.isArray(value);
    case 'none':
      return false;
  }
}

function domainCheck(
  typeId: TypeId,
  value: LiteralValue,
  param: ParamDef,
  ctx: TriggerValidationContext,
): boolean {
  if (!ctx.map) return true;
  const policy = param.domainPolicy ?? 'inherit';
  if (policy === 'unrestricted' || policy === 'new' || policy === 'existingOrNew') return true;
  return domainContains(typeId, value, { map: ctx.map, typeId });
}

function acceptsAnyType(actual: TypeId, expected: readonly TypeId[]): boolean {
  if (expected.length === 0) return true;
  if (acceptsType(actual, expected)) return true;
  const parsed = parseGenericTypeId(actual);
  if (parsed?.kind === 'List') return acceptsType(parsed.element, expected);
  return false;
}

/** 形状规则：值类型必须是某个声明类型 A 本身，或 A 的列表（List<A>）。 */
function fitsDeclaredShapes(declared: TypeId, expected: readonly TypeId[]): boolean {
  if (expected.length === 0) return true;
  if (expected.some((type) => isAssignable(declared, type))) return true;
  const parsed = parseGenericTypeId(declared);
  return parsed?.kind === 'List'
    ? expected.some((type) => isAssignable(parsed.element, type))
    : false;
}

function expectedTypesOf(param: ParamDef, env: TypeEnv): TypeId[] {
  if (param.type.kind === 'static') return param.type.accepted;
  const type = evalTypeExpr(param.type.type, env);
  return type ? [type] : [];
}

function checkScalar(
  typeId: TypeId,
  value: LiteralValue,
  param: ParamDef,
  ctx: TriggerValidationContext,
  path: string,
): ValidationIssue[] {
  const type = getTypeDef(typeId);
  // 列表（含嵌套 List<List<T>>）：逐元素递归校验，而不是只看外层是不是数组。
  if (type?.shape === 'list') {
    if (!Array.isArray(value)) {
      return [issue('trigger.instance.value_type', `${path}: 值 ${JSON.stringify(value)} 不符合类型 ${typeId}`, path)];
    }
    const element = type.element;
    if (!element) return [];
    const issues: ValidationIssue[] = [];
    value.forEach((item, index) => {
      issues.push(...checkScalar(element, item, param, ctx, joinPath(path, index)));
    });
    return issues;
  }

  const issues: ValidationIssue[] = [];
  if (!runtimeTypeMatches(typeId, value)) {
    issues.push(issue('trigger.instance.value_type', `${path}: 值 ${JSON.stringify(value)} 不符合类型 ${typeId}`, path));
    return issues;
  }
  if (!domainCheck(typeId, value, param, ctx)) {
    issues.push(issue('trigger.instance.value_domain', `${path}: 值 ${JSON.stringify(value)} 不在 ${typeId} 的域内`, path));
  }
  if (type?.validate && !type.validate(value, { map: ctx.map, context: ctx.context })) {
    issues.push(issue('trigger.instance.value_validate', `${path}: 值未通过 ${typeId} 校验`, path));
  }
  return issues;
}
/**
 * 条件节点可能产出的列表类型：由 gamestate 字段的可量化维度决定（不读实例上的任何声明）。
 * 只有 state_assert 直接产列表；and/or 取其子条件列表类型的交集/并集类型。
 */
function conditionOutputListType(node: ComponentNode): TypeId | undefined {
  if (isMacroInstance(node)) return undefined;
  if (node.op === 'state_assert') {
    const path = node.params.path;
    if (path?.kind !== 'literal' || typeof path.value !== 'string') return undefined;
    return gamestateListType(path.value);
  }
  if (node.op === 'and' || node.op === 'or') {
    const raw = node.slots?.items;
    const children = raw ? (Array.isArray(raw) ? raw : [raw]) : [];
    const types = children
      .map((child) => conditionOutputListType(child))
      .filter((type): type is TypeId => !!type);
    if (types.length === 0) return undefined;
    return types.every((type) => type === types[0]) ? types[0] : undefined;
  }
  return undefined;
}

function checkParamValue(
  value: ParamValue,
  param: ParamDef,
  family: ComponentFamily,
  env: TypeEnv,
  ctx: TriggerValidationContext,
  cidTypes: Record<string, TypeId>,
  path: string,
  enforceCids = false,
): ValidationIssue[] {
  const paramPath = joinPath(path, `params.${param.key}`);

  if (value.kind === 'patch' || value.kind === 'args') {
    return [issue('trigger.instance.group_misuse', `${paramPath}: 参数组不能直接出现在这里`, paramPath)];
  }
  if (value.kind === 'modifier') {
    if (!param.modifiers?.allowed.includes(value.modifier)) {
      return [issue('trigger.instance.modifier', `${paramPath}: 不允许修饰符 ${value.modifier}`, paramPath)];
    }
    return [];
  }

  const expected = expectedTypesOf(param, env);

  if (value.kind === 'literal') {
    if (Array.isArray(value.value)) {
      if (param.listable === false) {
        return [issue('trigger.instance.list_not_allowed', `${paramPath}: 该参数不接受列表`, paramPath)];
      }
      // 形状规则：参数声明 T 时只接受 T 或 List<T>（T 本身可以是 List<...>）；
      // 值类型必须是某个声明类型 A 本身，或 A 的列表，其余形状（如标量参数的 List<List<T>>）一律拒绝。
      const target = expected[0];
      const declared = value.type ?? inferValueTypeFromShape(target, value.value);
      if (!declared) {
        // 动态参数类型未知时保持宽松；其余情况说明层数不可能匹配。
        if (!target) return [];
        return [
          issue(
            'trigger.instance.list_shape',
            `${paramPath}: 只能填入声明类型 T 或 List<T>，当前数组层数不匹配`,
            paramPath,
          ),
        ];
      }
      if (!fitsDeclaredShapes(declared, expected)) {
        return [
          issue(
            'trigger.instance.list_shape',
            `${paramPath}: ${declared} 只能填入声明为 T 或 List<T> 的参数`,
            paramPath,
          ),
        ];
      }
      const elementType = elementTypeOrSelf(declared);
      if (!elementType) {
        return [issue('trigger.instance.value_type', `${paramPath}: 无法确定列表元素类型`, paramPath)];
      }
      const issues: ValidationIssue[] = [];
      value.value.forEach((item, index) => {
        issues.push(...checkScalar(elementType, item, param, ctx, joinPath(paramPath, index)));
      });
      return issues;
    }

    const declared = value.type ?? expected[0] ?? paramSelectedType(param);
    if (!declared) {
      return [issue('trigger.instance.value_type', `${paramPath}: 无法确定值的类型`, paramPath)];
    }

    const issues: ValidationIssue[] = [];
    if (expected.length > 0 && !acceptsAnyType(declared, expected)) {
      issues.push(issue('trigger.instance.value_type', `${paramPath}: 类型 ${declared} 不可赋给参数`, paramPath));
    }
    issues.push(...checkScalar(declared, value.value, param, ctx, paramPath));
    return issues;
  }

  // 通配值：只能填条件参数，且必须是标量类型。
  if (isAnyValue(value)) {
    if (family !== 'condition') {
      return [issue('trigger.instance.any_not_condition', `${paramPath}: 通配值只能填入条件参数`, paramPath)];
    }
    if (param.type.kind !== 'static') {
      return [issue('trigger.instance.any_dynamic', `${paramPath}: 通配值不支持动态类型参数`, paramPath)];
    }
    const selected = paramSelectedType(param);
    if (!selected || parseGenericTypeId(selected)?.kind === 'List') {
      return [issue('trigger.instance.any_list', `${paramPath}: 通配值只能填入标量参数`, paramPath)];
    }
    return [];
  }

  // value 组件
  const issues = validateComponentNode(value.node, 'value', ctx, paramPath, {
    cidTypes,
    position: 'single',
    enforceCids,
  });
  const output = valueTypeOfNode(value.node, ctx, cidTypes);
  if (
    output &&
    expected.length > 0 &&
    !acceptsAnyType(output, expected) &&
    !valueProvidesListForSlot(value.node, expected)
  ) {
    issues.push(issue('trigger.instance.value_type', `${paramPath}: 值组件输出 ${output} 不可赋给参数`, paramPath));
  }
  // List 槽：条件通过 condition_value 填进来时，列表元素类型必须与槽位一致。
  const expectedList = expected[0] ? parseGenericTypeId(expected[0]) : null;
  if (!isMacroInstance(value.node) && value.node.op === 'condition_value' && expectedList?.kind === 'List') {
    const inner = value.node.slots?.condition;
    const child = Array.isArray(inner) ? inner[0] : inner;
    const listType = child ? conditionOutputListType(child) : undefined;
    if (listType && listType !== expected[0]) {
      issues.push(
        issue(
          'trigger.instance.list_type',
          `${paramPath}: 条件产出的列表 ${listType} 与槽位 ${expected[0]} 不一致`,
          paramPath,
        ),
      );
    }
  }
  return issues;
}

// ---------- 路径参数 ----------

function checkPathArgs(
  node: ComponentNodeObject,
  def: ComponentDef,
  flat: Record<string, ParamValue>,
  ctx: TriggerValidationContext,
  cidTypes: Record<string, TypeId>,
  path: string,
  enforceCids = false,
): ValidationIssue[] {
  const argsParam = findParam(def, 'args');
  if (!argsParam?.dynamicGroup) return [];

  const pathValue = flat.path;
  if (pathValue?.kind !== 'literal' || typeof pathValue.value !== 'string') {
    return [issue('trigger.instance.path_missing', `${path}: 缺少 path`, joinPath(path, 'params.path'))];
  }
  const parsed = parseStatePath(pathValue.value);
  if (!parsed) {
    return [issue('trigger.instance.path_unknown', `${path}: 未知状态路径 ${pathValue.value}`, joinPath(path, 'params.path'))];
  }
  if (!statePathSupported(parsed.def)) {
    return [issue('trigger.instance.path_nullable', `${path}: 该可空路径暂不支持`, joinPath(path, 'params.path'))];
  }

  const issues: ValidationIssue[] = [];
  const argsPath = joinPath(path, 'params.args');
  const argsValue = node.params.args;
  const quantifier = gamestateQuantifier(parsed.def);

  // 比较算子按值类型裁剪：与编辑器选项共用 stateCompareValues。
  const cmp = flat.cmp;
  if (def.op === 'state_assert' && cmp?.kind === 'literal' && typeof cmp.value === 'string') {
    const allowed = stateCompareValues(parsed.def.type);
    if (!allowed.includes(cmp.value)) {
      issues.push(
        issue(
          'trigger.instance.cmp_kind',
          `${path}: ${parsed.def.label} 只允许比较 ${allowed.join(' / ')}`,
          joinPath(path, 'params.cmp'),
        ),
      );
    }
  }

  if (!argsValue) {
    if (parsed.def.params.length > 0) {
      issues.push(issue('trigger.instance.args_missing', `${argsPath}: 缺少路径参数`, argsPath));
    }
    return issues;
  }
  if (argsValue.kind !== 'args') {
    issues.push(issue('trigger.instance.args_shape', `${argsPath}: 路径参数必须是 args 组`, argsPath));
    return issues;
  }

  const expectedKeys = new Set(parsed.def.params.map((param) => param.name));
  for (const key of Object.keys(argsValue.fields)) {
    if (!expectedKeys.has(key)) {
      issues.push(issue('trigger.instance.args_unknown', `${argsPath}.${key}: 路径没有该参数`, joinPath(argsPath, key)));
    }
  }
  for (const key of expectedKeys) {
    const value = argsValue.fields[key];
    const argPath = joinPath(argsPath, key);
    if (!value) {
      issues.push(issue('trigger.instance.args_missing', `${argPath}: 缺少路径参数`, argPath));
      continue;
    }
    const expectedType = gamestateParamType(parsed.def, key);
    if (!expectedType) {
      issues.push(issue('trigger.instance.args_unknown', `${argPath}: 字段未声明该参数类型`, argPath));
      continue;
    }
    if (value.kind === 'value' && isAnyValue(value)) {
      // 通配只在字段声明的可量化维度上有意义；state_value 没有列表输出，一律不允许。
      if (def.op !== 'state_assert' || quantifier?.name !== key) {
        issues.push(
          issue(
            'trigger.instance.any_arg_not_quantifiable',
            `${argPath}: 只有可量化维度（${quantifier?.name ?? '无'}）能选“任意”`,
            argPath,
          ),
        );
      }
      continue;
    }
    if (value.kind === 'literal') {
      if (Array.isArray(value.value)) {
        issues.push(
          issue('trigger.instance.args_list', `${argPath}: 路径参数不支持列表`, argPath),
        );
        continue;
      }
      const declared = value.type ?? expectedType;
      if (!isAssignable(declared, expectedType)) {
        issues.push(issue('trigger.instance.args_type', `${argPath}: 类型 ${declared} 不可赋给 ${expectedType}`, argPath));
        continue;
      }
      issues.push(...checkScalar(declared, value.value, argsParam, ctx, argPath));
    } else if (value.kind === 'value') {
      issues.push(...validateComponentNode(value.node, 'value', ctx, argPath, { cidTypes, position: 'single', enforceCids }));
      const output = valueTypeOfNode(value.node, ctx, cidTypes);
      if (output && !isAssignable(output, expectedType)) {
        issues.push(issue('trigger.instance.args_type', `${argPath}: 输出 ${output} 不可赋给 ${expectedType}`, argPath));
      }
    } else {
      issues.push(issue('trigger.instance.args_type', `${argPath}: 路径参数必须是字面量或值组件`, argPath));
    }
  }

  return issues;
}

// ---------- 语义校验 ----------

function toResolvedParams(def: ComponentDef, flat: Record<string, ParamValue>): ResolvedParams {
  const values: ResolvedParams = {};
  for (const [key, value] of Object.entries(flat)) {
    if (value.kind === 'value' && isAnyValue(value)) {
      const param = findParam(def, key);
      const selected = param ? paramSelectedType(param) : undefined;
      const element = selected ? elementTypeOrSelf(selected) : undefined;
      if (element) values[key] = { kind: 'any', type: element };
      continue;
    }
    if (value.kind === 'literal') {
      if (Array.isArray(value.value)) values[key] = { kind: 'list', values: value.value };
      else values[key] = { kind: 'value', value: value.value };
    } else if (value.kind === 'modifier') {
      values[key] = value;
    }
  }
  return values;
}

function runSemantic(
  def: ComponentDef,
  flat: Record<string, ParamValue>,
  env: TypeEnv,
  ctx: TriggerValidationContext,
  path: string,
): ValidationIssue[] {
  if (!def.validateSemantic) return [];
  const result = def.validateSemantic({
    values: toResolvedParams(def, flat),
    types: env.types,
    map: ctx.map,
    context: ctx.context,
  });
  return withPathPrefix(result.errors ?? [], joinPath(path, 'params'));
}

// ---------- slot ----------

function validateSlots(
  def: ComponentDef,
  node: ComponentNodeObject,
  ctx: TriggerValidationContext,
  cidTypes: Record<string, TypeId>,
  path: string,
  enforceCids = false,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const slots = def.slots ?? [];
  const declared = new Map<string, SlotDef>(slots.map((slot) => [slot.name, slot]));
  for (const key of Object.keys(node.slots ?? {})) {
    if (!declared.has(key)) {
      issues.push(issue('trigger.instance.slot_unknown', `${path}: 未声明的 slot ${key}`, joinPath(path, `slots.${key}`)));
    }
  }
  for (const slot of slots) {
    const value = node.slots?.[slot.name];
    const slotPath = joinPath(path, `slots.${slot.name}`);
    if (value === undefined) {
      if (!slot.optional) {
        issues.push(issue('trigger.instance.slot_missing', `${slotPath}: 必填 slot 缺失`, slotPath));
      }
      continue;
    }
    if (slot.cardinality === 'list') {
      if (!Array.isArray(value)) {
        issues.push(issue('trigger.instance.slot_cardinality', `${slotPath}: 需要列表`, slotPath));
        continue;
      }
      value.forEach((child, index) => {
        issues.push(
          ...validateComponentNode(child, slot.slotKind, ctx, joinPath(slotPath, index), {
            cidTypes,
            position: 'list',
            enforceCids,
          }),
        );
      });
    } else {
      if (Array.isArray(value)) {
        issues.push(issue('trigger.instance.slot_cardinality', `${slotPath}: 需要单个组件`, slotPath));
        continue;
      }
      issues.push(
        ...validateComponentNode(value, slot.slotKind, ctx, slotPath, {
          cidTypes,
          position: 'single',
          enforceCids,
        }),
      );
    }
  }
  return issues;
}

// ---------- 宏实例 ----------

function validateMacroInstance(
  node: MacroInstance,
  family: ComponentFamily,
  ctx: TriggerValidationContext,
  path: string,
  check: ComponentCheck,
): ValidationIssue[] {
  if (ctx.context === 'terrain') {
    return [issue('trigger.instance.macro_terrain', `${path}: 地形规则禁用宏`, path)];
  }
  const macro = ctx.macros.get(macroKey(node.macroId, node.version));
  if (!macro) {
    return [issue('trigger.instance.macro_missing', `${path}: 缺少宏 ${node.macroId}@${node.version}`, path)];
  }
  if (!isComponentMacroDef(macro)) {
    return [issue('trigger.instance.macro_kind', `${path}: 触发器宏 ${macro.id}@${macro.version} 只能作为触发器条目使用`, path)];
  }
  const issues: ValidationIssue[] = [];
  if (macro.family !== family) {
    issues.push(issue('trigger.instance.macro_family', `${path}: 宏 ${macro.id} 属于 ${macro.family}`, path));
  }
  if (macro.kind === 'fragment' && check.position === 'single') {
    issues.push(issue('trigger.instance.macro_shape', `${path}: fragment 宏不能放在单组件位置`, path));
  }
  for (const key of Object.keys(node.slots ?? {})) {
    if (!macro.slots.some((slot) => slot.name === key)) {
      issues.push(issue('trigger.instance.macro_slot_unknown', `${path}: 宏没有 slot ${key}`, joinPath(path, `slots.${key}`)));
    }
  }
  for (const slot of macro.slots) {
    const value = node.slots?.[slot.name];
    if (value === undefined) {
      if (!slot.optional) {
        issues.push(issue('trigger.instance.macro_slot_missing', `${path}: 宏 slot ${slot.name} 缺失`, path));
      }
      continue;
    }
    const slotPath = joinPath(path, `slots.${slot.name}`);
    const children = Array.isArray(value) ? value : [value];
    const childPosition = slot.cardinality === 'list' ? 'list' : 'single';
    children.forEach((child, index) => {
      issues.push(
        ...validateComponentNode(child, slot.slotKind, ctx, joinPath(slotPath, index), {
          cidTypes: check.cidTypes,
          position: childPosition,
          enforceCids: check.enforceCids,
        }),
      );
    });
  }
  return issues;
}

// ---------- 组件节点 ----------

export function validateComponentNode(
  node: ComponentNode,
  family: ComponentFamily,
  ctx: TriggerValidationContext,
  path: string,
  check: ComponentCheck,
): ValidationIssue[] {
  if (isMacroInstance(node)) return validateMacroInstance(node, family, ctx, path, check);

  const def = getComponent(family, node.op);
  if (!def) {
    return [issue('trigger.instance.op_unknown', `${path}: 未知 ${family} 组件 ${node.op}`, path)];
  }
  const issues: ValidationIssue[] = [];
  if (!def.allowedIn.includes(ctx.context)) {
    issues.push(issue('trigger.instance.op_context', `${path}: ${node.op} 不能用于 ${ctx.context}`, path));
  }
  // 旧字段：投影已由 gamestate 字段声明决定，实例不再允许自带 listFromArg。
  if ((node as unknown as Record<string, unknown>).listFromArg !== undefined) {
    issues.push(
      issue('trigger.instance.legacy_field', `${path}: listFromArg 已移除，列表投影由 gamestate 字段决定`, path),
    );
  }

  const flat = flattenParamValues(node.params);
  const declaredKeys = new Set(def.params.map((param) => param.key));
  for (const key of Object.keys(node.params)) {
    if (key === 'patch' || key === 'args') continue;
    if (!declaredKeys.has(key)) {
      issues.push(issue('trigger.instance.param_unknown', `${path}: ${node.op} 没有参数 ${key}`, joinPath(path, `params.${key}`)));
    }
  }
  const hasPatchParams = def.params.some((param) => param.patch);
  const hasArgGroup = def.params.some((param) => param.dynamicGroup);
  if (node.params.patch && !hasPatchParams) {
    issues.push(issue('trigger.instance.param_unknown', `${path}: ${node.op} 没有 patch 组`, joinPath(path, 'params.patch')));
  }
  if (node.params.args && !hasArgGroup) {
    issues.push(issue('trigger.instance.param_unknown', `${path}: ${node.op} 没有 args 组`, joinPath(path, 'params.args')));
  }

  if (def.op === 'ref_value' && check.enforceCids) {
    const cid = flat.cid;
    if (cid?.kind === 'literal' && typeof cid.value === 'string' && !check.cidTypes[cid.value]) {
      issues.push(
        issue('trigger.instance.cid_missing', `${path}: cid ${cid.value} 不存在`, joinPath(path, 'params.cid')),
      );
    }
  }

  const env = buildTypeEnv(def, node, ctx, check.cidTypes, 0);

  for (const param of def.params) {
    const value = flat[param.key];
    const active = isParamActive(param, def, flat);
    if (!active) {
      if (value) {
        issues.push(issue('trigger.instance.param_inactive', `${path}: 参数 ${param.key} 当前未激活`, joinPath(path, `params.${param.key}`)));
      }
      continue;
    }
    if (param.dynamicGroup) continue;
    if (!value) {
      issues.push(issue('trigger.instance.param_missing', `${path}: 参数 ${param.key} 缺失`, joinPath(path, `params.${param.key}`)));
      continue;
    }
    issues.push(...checkParamValue(value, param, def.family, env, ctx, check.cidTypes, path, check.enforceCids));
  }

  issues.push(...checkPathArgs(node, def, flat, ctx, check.cidTypes, path, check.enforceCids));
  issues.push(...validateSlots(def, node, ctx, check.cidTypes, path, check.enforceCids));
  issues.push(...runSemantic(def, flat, env, ctx, path));

  if (check.expected && family === 'value') {
    const output = valueTypeOfNode(node, ctx, check.cidTypes);
    if (
      output &&
      !acceptsAnyType(output, [check.expected]) &&
      !valueProvidesListForSlot(node, [check.expected])
    ) {
      issues.push(issue('trigger.instance.value_type', `${path}: 输出 ${output} 不可赋给 ${check.expected}`, path));
    }
  }

  return issues;
}

// ---------- cid / ref_value ----------

function computeCidTypes(
  table: CidTable,
  ctx: TriggerValidationContext,
): { types: Record<string, TypeId>; issues: ValidationIssue[] } {
  const types: Record<string, TypeId> = {};
  const issues: ValidationIssue[] = [];
  const visiting = new Set<string>();

  const resolve = (cid: string): TypeId | undefined => {
    if (types[cid]) return types[cid];
    if (visiting.has(cid)) return undefined;
    const entry = table.entries.get(cid);
    if (!entry) return undefined;
    visiting.add(cid);
    for (const ref of collectCidRefs(entry.node, entry.path)) resolve(ref.cid);
    const valueDef = getComponent('value', entry.node.op);
    const conditionDef = getComponent('condition', entry.node.op);
    let type: TypeId | undefined;
    if (conditionDef?.family === 'condition') type = 'bool';
    else if (valueDef?.family === 'value') type = valueTypeOfNode(entry.node, ctx, types);
    visiting.delete(cid);
    if (type) types[cid] = type;
    return type;
  };

  for (const cid of table.entries.keys()) resolve(cid);
  return { types, issues };
}

function validateCidGraph(table: CidTable): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const deps = new Map<string, string[]>();
  for (const entry of table.entries.values()) {
    const refs = collectCidRefs(entry.node, entry.path);
    const list: string[] = [];
    for (const ref of refs) {
      if (!table.entries.has(ref.cid)) {
        issues.push(issue('trigger.instance.cid_missing', `${ref.path}: 引用的 cid ${ref.cid} 不存在`, ref.path));
      }
      if (ref.cid === entry.cid) {
        issues.push(issue('trigger.instance.cid_self', `${ref.path}: cid 不能引用自身`, ref.path));
      }
      list.push(ref.cid);
    }
    deps.set(entry.cid, list);
  }

  const visiting = new Set<string>();
  const done = new Set<string>();
  const visit = (cid: string): boolean => {
    if (done.has(cid)) return false;
    if (visiting.has(cid)) return true;
    visiting.add(cid);
    for (const dep of deps.get(cid) ?? []) {
      if (visit(dep)) return true;
    }
    visiting.delete(cid);
    done.add(cid);
    return false;
  };
  for (const cid of deps.keys()) {
    if (visit(cid)) {
      const entry = table.entries.get(cid);
      issues.push(issue('trigger.instance.cid_cycle', `${entry?.path ?? cid}: ref_value 存在环`, entry?.path));
      break;
    }
  }
  return issues;
}

// ---------- 触发器 ----------

function validateTriggerHeader(trigger: TriggerDefV4, ctx: TriggerValidationContext): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (typeof trigger.id !== 'string' || trigger.id.length === 0) {
    issues.push(issue('trigger.instance.id', `${trigger.id}: 触发器 id 必填`, trigger.id));
  }
  if (trigger.terrain && ctx.context === 'map') {
    issues.push(issue('trigger.instance.terrain_field', `${trigger.id}: 地图 JSON 不允许 terrain 字段`, `${trigger.id}.terrain`));
  }
  if (trigger.priority !== undefined && (!Number.isInteger(trigger.priority) || trigger.priority < 0)) {
    issues.push(issue('trigger.instance.priority', `${trigger.id}: priority 必须是非负整数`, `${trigger.id}.priority`));
  }
  if (trigger.once !== undefined && typeof trigger.once !== 'boolean') {
    issues.push(issue('trigger.instance.once', `${trigger.id}: once 必须是布尔`, `${trigger.id}.once`));
  }
  if (trigger.repeatable !== undefined && typeof trigger.repeatable !== 'boolean') {
    issues.push(issue('trigger.instance.repeatable', `${trigger.id}: repeatable 必须是布尔`, `${trigger.id}.repeatable`));
  }
  if (trigger.delay) {
    if (!Number.isInteger(trigger.delay.amount) || trigger.delay.amount < 0) {
      issues.push(issue('trigger.instance.delay', `${trigger.id}: delay.amount 必须是非负整数`, `${trigger.id}.delay`));
    }
    if (!['intent', 'turn', 'round'].includes(trigger.delay.unit)) {
      issues.push(issue('trigger.instance.delay', `${trigger.id}: delay.unit 不合法`, `${trigger.id}.delay`));
    }
  }
  return issues;
}

function validateTriggerContextRefs(trigger: TriggerDefV4, ctx: TriggerValidationContext): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const visit = (node: ComponentNode, path: string): void => {
    if (isMacroInstance(node)) return;
    if (node.op === 'hide_text') {
      const id = node.params.text_id;
      if (ctx.textIds && id?.kind === 'literal' && typeof id.value === 'string' && !ctx.textIds.has(id.value)) {
        issues.push(issue('trigger.instance.text_missing', `${path}: 文本 ${id.value} 未定义`, joinPath(path, 'params.text_id')));
      }
    }
    if (node.op === 'change') {
      const id = node.params.var_id;
      if (ctx.varIds && id?.kind === 'literal' && typeof id.value === 'string' && !ctx.varIds.has(id.value)) {
        issues.push(issue('trigger.instance.var_missing', `${path}: 变量 ${id.value} 未声明`, joinPath(path, 'params.var_id')));
      }
    }
    if (node.op === 'trigger_fired') {
      const id = node.params.trigger_id;
      if (id?.kind === 'literal' && typeof id.value === 'string') {
        if (id.value === trigger.id) {
          issues.push(issue('trigger.instance.trigger_self', `${path}: 不能引用自身`, joinPath(path, 'params.trigger_id')));
        } else if (ctx.triggerIds.size > 0 && !ctx.triggerIds.has(id.value)) {
          issues.push(issue('trigger.instance.trigger_missing', `${path}: 触发器 ${id.value} 不存在`, joinPath(path, 'params.trigger_id')));
        }
      }
    }
  };
  walkTriggerNodes(trigger, visit);
  return issues;
}

function walkTriggerNodes(trigger: TriggerDefV4, visit: (node: ComponentNode, path: string) => void): void {
  const walk = (node: ComponentNode, path: string): void => {
    visit(node, path);
    if (isMacroInstance(node)) {
      for (const [key, value] of Object.entries(node.params)) {
        if (value.kind === 'value') walk(value.node, joinPath(path, `params.${key}`));
      }
      for (const [key, value] of Object.entries(node.slots ?? {})) {
        if (Array.isArray(value)) value.forEach((child, index) => walk(child, joinPath(path, `slots.${key}.${index}`)));
        else if (value) walk(value, joinPath(path, `slots.${key}`));
      }
      return;
    }
    for (const [key, value] of Object.entries(node.params)) {
      if (value.kind === 'value') walk(value.node, joinPath(path, `params.${key}`));
      else if (value.kind === 'patch' || value.kind === 'args') {
        for (const [innerKey, inner] of Object.entries(value.fields)) {
          if (inner.kind === 'value') walk(inner.node, joinPath(path, `params.${key}.${innerKey}`));
        }
      }
    }
    for (const [key, value] of Object.entries(node.slots ?? {})) {
      if (Array.isArray(value)) value.forEach((child, index) => walk(child, joinPath(path, `slots.${key}.${index}`)));
      else if (value) walk(value, joinPath(path, `slots.${key}`));
    }
  };
  walk(trigger.when, joinPath(trigger.id, 'when'));
  trigger.effects.forEach((effect, index) => walk(effect, joinPath(trigger.id, `effects.${index}`)));
  for (const entry of trigger.components ?? []) {
    walk(entry.node, joinPath(trigger.id, `components.${entry.cid}`));
  }
}

export function validateTrigger(trigger: TriggerDefV4, ctx: TriggerValidationContext): ValidationIssue[] {
  const issues = validateTriggerHeader(trigger, ctx);
  const cidTable = collectTriggerCids(trigger);
  issues.push(...cidTable.issues);
  issues.push(...validateCidGraph(cidTable));
  const { types } = computeCidTypes(cidTable, ctx);

  const check: ComponentCheck = { cidTypes: types, position: 'root', enforceCids: true };
  issues.push(...validateComponentNode(trigger.when, 'condition', ctx, joinPath(trigger.id, 'when'), check));
  trigger.effects.forEach((effect, index) => {
    issues.push(
      ...validateComponentNode(effect, 'effect', ctx, joinPath(trigger.id, `effects.${index}`), {
        cidTypes: types,
        position: 'list',
        enforceCids: true,
      }),
    );
  });

  for (const entry of trigger.components ?? []) {
    const componentPath = joinPath(trigger.id, `components.${entry.cid}`);
    const nodeCid = isMacroInstance(entry.node) ? undefined : entry.node.cid;
    if (nodeCid && nodeCid !== entry.cid) {
      issues.push(
        issue('trigger.instance.cid_mismatch', `${componentPath}: 节点 cid 与表项 cid 不一致`, componentPath),
      );
    }
    let family: 'condition' | 'value' | undefined;
    if (isMacroInstance(entry.node)) {
      const macro = ctx.macros.get(macroKey(entry.node.macroId, entry.node.version));
      if (macro && isComponentMacroDef(macro) && macro.family !== 'effect') family = macro.family;
    } else if (getComponent('condition', entry.node.op)) {
      family = 'condition';
    } else if (getComponent('value', entry.node.op)) {
      family = 'value';
    }
    if (!family) {
      issues.push(
        issue('trigger.instance.component_family', `${componentPath}: 组件表只能存放值 / 条件组件`, componentPath),
      );
      continue;
    }
    issues.push(
      ...validateComponentNode(entry.node, family, ctx, componentPath, {
        cidTypes: types,
        position: 'single',
        enforceCids: true,
      }),
    );
  }
  issues.push(...validateTriggerContextRefs(trigger, ctx));
  return issues;
}

// ---------- 触发器宏实例 ----------

function collectRefValueInParam(value: ParamValue, out: string[]): void {
  if (value.kind === 'value') {
    collectRefValueInNode(value.node, out);
  } else if (value.kind === 'patch' || value.kind === 'args') {
    for (const inner of Object.values(value.fields)) collectRefValueInParam(inner, out);
  }
}

function collectRefValueInNode(node: ComponentNode, out: string[]): void {
  if (isMacroInstance(node)) {
    for (const value of Object.values(node.params)) collectRefValueInParam(value, out);
    for (const slot of Object.values(node.slots ?? {})) {
      if (Array.isArray(slot)) slot.forEach((child) => collectRefValueInNode(child, out));
      else if (slot) collectRefValueInNode(slot, out);
    }
    return;
  }
  if (node.op === 'ref_value') out.push(node.cid ?? 'ref_value');
  for (const value of Object.values(node.params)) collectRefValueInParam(value, out);
  for (const slot of Object.values(node.slots ?? {})) {
    if (Array.isArray(slot)) slot.forEach((child) => collectRefValueInNode(child, out));
    else if (slot) collectRefValueInNode(slot, out);
  }
}

export function validateTriggerMacroInstance(
  instance: TriggerMacroInstance,
  ctx: TriggerValidationContext,
): ValidationIssue[] {
  if (ctx.context === 'terrain') {
    return [issue('trigger.instance.macro_terrain', `${instance.id}: 地形规则禁用触发器宏`, instance.id)];
  }
  const issues: ValidationIssue[] = [];
  if (typeof instance.id !== 'string' || instance.id.length === 0 || instance.id.length > 64) {
    issues.push(issue('trigger.instance.macro_id', `${instance.id}: 组合实例 id 必填且 ≤64`, instance.id));
  }
  if (instance.id.includes('/')) {
    issues.push(issue('trigger.instance.macro_id', `${instance.id}: 组合实例 id 不能包含 '/'`, instance.id));
  }
  const macro = ctx.macros.get(macroKey(instance.macroId, instance.version));
  if (!macro) {
    issues.push(
      issue('trigger.instance.macro_missing', `${instance.id}: 缺少组合宏 ${instance.macroId}@${instance.version}`, instance.id),
    );
    return issues;
  }
  if (!isTriggerMacroDef(macro)) {
    issues.push(issue('trigger.instance.macro_kind', `${instance.id}: ${macro.id}@${macro.version} 不是触发器宏`, instance.id));
    return issues;
  }
  const holes = deriveMacroHoles(macro, macro.dependencies ?? []);
  const holeNames = new Set(holes.holes.map((hole) => hole.name));
  for (const key of Object.keys(instance.params)) {
    if (!holeNames.has(key)) {
      issues.push(
        issue('trigger.instance.macro_param_unknown', `${instance.id}: 组合宏没有参数洞 ${key}`, joinPath(instance.id, `params.${key}`)),
      );
    }
  }
  for (const hole of holes.holes) {
    if (instance.params[hole.name] === undefined) {
      issues.push(
        issue('trigger.instance.macro_param_missing', `${instance.id}: 参数洞 ${hole.name} 未填`, joinPath(instance.id, `params.${hole.name}`)),
      );
    }
  }
  // cid 是 trigger 作用域，实例参数注入到多个内部触发器时无法判定作用域
  const refs: string[] = [];
  for (const value of Object.values(instance.params)) collectRefValueInParam(value, refs);
  for (const slot of Object.values(instance.slots ?? {})) {
    if (Array.isArray(slot)) slot.forEach((child) => collectRefValueInNode(child, refs));
    else if (slot) collectRefValueInNode(slot, refs);
  }
  if (refs.length > 0) {
    issues.push(
      issue(
        'trigger.instance.macro_ref_value',
        `${instance.id}: 组合参数 / 插槽内不允许使用 ref_value（cid 是触发器作用域，请改用值组件或组合参数）`,
        instance.id,
      ),
    );
  }
  for (const key of Object.keys(instance.slots ?? {})) {
    if (!macro.slots.some((slot) => slot.name === key)) {
      issues.push(
        issue('trigger.instance.macro_slot_unknown', `${instance.id}: 组合宏没有 slot ${key}`, joinPath(instance.id, `slots.${key}`)),
      );
    }
  }
  for (const slot of macro.slots) {
    const value = instance.slots?.[slot.name];
    if (value === undefined) {
      if (!slot.optional) {
        issues.push(
          issue('trigger.instance.macro_slot_missing', `${instance.id}: 组合宏 slot ${slot.name} 未填`, joinPath(instance.id, `slots.${slot.name}`)),
        );
      }
      continue;
    }
    const slotPath = joinPath(instance.id, `slots.${slot.name}`);
    const children = Array.isArray(value) ? value : [value];
    const position = slot.cardinality === 'list' ? 'list' : 'single';
    children.forEach((child, index) => {
      issues.push(
        ...validateComponentNode(child, slot.slotKind, ctx, joinPath(slotPath, index), {
          cidTypes: {},
          position,
          enforceCids: false,
        }),
      );
    });
  }
  return issues;
}

export function validateTriggerList(
  entries: readonly TriggerEntryV4[],
  ctx: TriggerValidationContext,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (seen.has(entry.id)) {
      issues.push(issue('trigger.instance.id_duplicate', `触发器 id ${entry.id} 重复`, entry.id));
    }
    seen.add(entry.id);
  }
  for (const entry of entries) {
    if (isTriggerMacroInstance(entry)) issues.push(...validateTriggerMacroInstance(entry, ctx));
  }

  const expansion = expandTriggerEntries(entries, ctx.macros);
  issues.push(...expansion.issues);

  // 展开后的完整 id 集合参与域校验与自身重复检测
  const expandedSeen = new Set<string>();
  for (const entry of entries) expandedSeen.add(entry.id);
  for (const trigger of expansion.triggers) {
    if (expandedSeen.has(trigger.id) && !seen.has(trigger.id) && !trigger.id.includes('/')) {
      issues.push(issue('trigger.instance.id_duplicate', `触发器 id ${trigger.id} 与组合展开结果冲突`, trigger.id));
    }
    expandedSeen.add(trigger.id);
  }
  const withIds = withTriggerIds(ctx, expandedSeen);
  for (const trigger of expansion.triggers) {
    issues.push(...validateTrigger(trigger, withIds));
  }
  return issues;
}

// ---------- 文档 ----------

function validateLibraryEntry(
  entry: ValueLibraryEntry,
  ctx: TriggerValidationContext,
): ValidationIssue[] {
  const path = joinPath('value_library', entry.cid);
  const issues: ValidationIssue[] = [];
  if (!entry.cid) issues.push(issue('trigger.instance.library_cid', `${path}: 缺少 cid`, path));
  if (!isMacroInstance(entry.node) && !getComponent('value', entry.node.op)) {
    issues.push(issue('trigger.instance.library_family', `${path}: 值库只能存放值组件`, path));
  }
  const table = collectCidsFromNode(entry.node, path);
  issues.push(...table.issues);
  issues.push(...validateCidGraph(table));
  const { types } = computeCidTypes(table, ctx);
  issues.push(
    ...validateComponentNode(entry.node, 'value', ctx, path, {
      cidTypes: types,
      position: 'single',
      enforceCids: true,
    }),
  );
  return issues;
}

function validateMacros(macros: readonly MacroDef[]): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const seen = new Set<string>();
  for (const macro of macros) {
    const key = macroKey(macro.id, macro.version);
    if (seen.has(key)) issues.push(issue('trigger.instance.macro_duplicate', `宏 ${key} 重复`, key));
    seen.add(key);
    issues.push(...validateMacroDef(macro));
  }
  return issues;
}

export function validateDocumentV4(
  doc: TriggerDocumentV4,
  input: ContextInput = {},
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const triggers = doc.triggers ?? [];

  const hasMacroInstances = triggers.some((entry) => isTriggerMacroInstance(entry));
  const version = doc.trigger_schema_version;
  if (triggers.length > 0 && version !== 4 && version !== 5) {
    issues.push(
      issue(
        'trigger.instance.schema_version',
        `触发器地图必须使用 trigger_schema_version = 4 或 5（当前 ${String(version)}）`,
        'trigger_schema_version',
        'instance',
      ),
    );
    // 旧版形状无法按 v4 结构继续校验
    return issues;
  }
  if (hasMacroInstances && version !== 5) {
    issues.push(
      issue(
        'trigger.instance.schema_version',
        `含触发器宏实例的地图必须使用 trigger_schema_version = 5（当前 ${String(version)}）`,
        'trigger_schema_version',
        'instance',
      ),
    );
  }

  const base = withTriggerIds(makeContext(input), triggers.map((entry) => entry.id));
  issues.push(...validateMacros(doc.macros ?? []));
  const ctx = { ...base, macros: makeContext({ ...input, macros: doc.macros }).macros };

  const libraryCids = new Set<string>();
  for (const entry of doc.value_library ?? []) {
    if (libraryCids.has(entry.cid)) {
      issues.push(issue('trigger.instance.library_cid_duplicate', `值库 cid ${entry.cid} 重复`, entry.cid));
    }
    libraryCids.add(entry.cid);
    issues.push(...validateLibraryEntry(entry, ctx));
  }

  issues.push(...validateTriggerList(triggers, ctx));
  return issues;
}

export type { CidEntry, CidTable };
