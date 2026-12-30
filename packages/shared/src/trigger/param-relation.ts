// 参数关系 DSL：描述多个参数同时为列表时如何组合成一次 handler 调用。
//
//   expr := term ('+' term)*        加号：按下标配对（zip），长度取最短，长的一侧截断
//   term := atom ('*' atom)*        乘号：笛卡尔积，左侧变化慢、右侧变化快
//   atom := param | '(' expr ')'    参数名即 ParamDef.key
//
// 取值规则：列表按元素逐项展开；标量/修饰符/Any 视为长度 1 的列表参与配对；
// 空列表与失败的值组件不产生任何组合。缺省（未声明 paramRelation）= 全笛卡尔积。
import type { ComponentDef, ParamDef, ValidationIssue } from './model.js';
import { issue } from './validate/issues.js';

export type ParamRelationNode =
  | { kind: 'param'; key: string }
  | { kind: 'product'; items: ParamRelationNode[] }
  | { kind: 'zip'; items: ParamRelationNode[] };

export class ParamRelationError extends Error {
  constructor(
    message: string,
    readonly position: number,
    readonly text: string,
  ) {
    super(`${message}（位置 ${position}：${text}）`);
    this.name = 'ParamRelationError';
  }
}

const KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*/;

/** 解析关系式；语法错误抛 ParamRelationError（spec 校验会转成 issue）。 */
export function parseParamRelation(text: string): ParamRelationNode {
  let pos = 0;

  const fail = (message: string): never => {
    throw new ParamRelationError(message, pos, text);
  };

  const skipWs = (): void => {
    while (pos < text.length && /\s/.test(text[pos])) pos += 1;
  };

  const parseKey = (): string => {
    skipWs();
    const match = KEY_RE.exec(text.slice(pos));
    if (!match) fail('需要参数名');
    pos += match![0].length;
    return match![0];
  };

  const parseAtom = (): ParamRelationNode => {
    skipWs();
    if (text[pos] === '(') {
      pos += 1;
      const inner = parseExpr();
      skipWs();
      if (text[pos] !== ')') fail('缺少右括号');
      pos += 1;
      return inner;
    }
    return { kind: 'param', key: parseKey() };
  };

  const parseTerm = (): ParamRelationNode => {
    let node = parseAtom();
    for (;;) {
      skipWs();
      if (text[pos] !== '*') return node;
      pos += 1;
      const right = parseAtom();
      node =
        node.kind === 'product'
          ? { kind: 'product', items: [...node.items, right] }
          : { kind: 'product', items: [node, right] };
    }
  };

  const parseExpr = (): ParamRelationNode => {
    let node = parseTerm();
    for (;;) {
      skipWs();
      if (text[pos] !== '+') return node;
      pos += 1;
      const right = parseTerm();
      node = node.kind === 'zip' ? { kind: 'zip', items: [...node.items, right] } : { kind: 'zip', items: [node, right] };
    }
  };

  if (!text.trim()) throw new ParamRelationError('参数关系不能为空', 0, text);
  const tree = parseExpr();
  skipWs();
  if (pos < text.length) fail(`无法识别的字符 ${text[pos]}`);
  return tree;
}

/** 关系式引用的参数名（按出现顺序，可能重复）。 */
export function collectParamRelationKeys(node: ParamRelationNode, out: string[] = []): string[] {
  if (node.kind === 'param') {
    out.push(node.key);
  } else {
    for (const item of node.items) collectParamRelationKeys(item, out);
  }
  return out;
}

/**
 * 可展开参数：静态类型、非动态组、允许列表。
 * 声明类型不限——声明 List<T> 的参数也能收到 List<List<T>> 并逐项升格，
 * 所以所有这类参数都必须出现在关系式里（严格覆盖）。
 */
export function isExpandableParam(param: ParamDef): boolean {
  if (param.type.kind !== 'static' || param.dynamicGroup) return false;
  return param.listable !== false;
}

/** 关系式必须覆盖的参数集合。 */
export function expandableParams(def: ComponentDef): ParamDef[] {
  return def.params.filter(isExpandableParam);
}

/**
 * 关系式校验：语法、参数存在、不重复、操作数可展开，且严格覆盖全部可展开参数。
 * 只依赖参数表，供 spec 自检与后续宏编辑器的关系编辑模块共用。
 */
export function validateParamRelation(
  text: string | undefined,
  params: readonly ParamDef[],
  base: string,
  path = `${base}.relation`,
): ValidationIssue[] {
  if (text === undefined) return [];

  let tree: ParamRelationNode;
  try {
    tree = parseParamRelation(text);
  } catch (error) {
    const detail = error instanceof ParamRelationError ? error.message : String(error);
    return [issue('trigger.spec.relation_syntax', `${base}: 参数关系无法解析（${detail}）`, path, 'spec')];
  }

  const paramByKey = new Map(params.map((param) => [param.key, param]));
  const issues: ValidationIssue[] = [];
  const seen = new Set<string>();
  for (const key of collectParamRelationKeys(tree)) {
    if (seen.has(key)) {
      issues.push(issue('trigger.spec.relation_duplicate', `${base}: 参数 ${key} 在关系式中出现多次`, path, 'spec'));
      continue;
    }
    seen.add(key);
    const param = paramByKey.get(key);
    if (!param) {
      issues.push(issue('trigger.spec.relation_key', `${base}: 关系式引用不存在参数 ${key}`, path, 'spec'));
      continue;
    }
    if (!isExpandableParam(param)) {
      issues.push(
        issue(
          'trigger.spec.relation_operand',
          `${base}: 参数 ${key} 不可展开（动态组 / listable:false / 整表 List<T>）`,
          path,
          'spec',
        ),
      );
    }
  }

  for (const param of params) {
    if (!isExpandableParam(param) || seen.has(param.key)) continue;
    issues.push(
      issue('trigger.spec.relation_coverage', `${base}: 可展开参数 ${param.key} 未出现在关系式中`, path, 'spec'),
    );
  }
  return issues;
}
