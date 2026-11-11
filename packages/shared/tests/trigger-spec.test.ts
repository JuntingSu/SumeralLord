// P2 契约：49 个 op spec 完整、默认实例可通过形式校验、已知语义错误符合预期。
import { describe, expect, it } from 'vitest';
import {
  allComponents,
  assertRegistryValid,
  componentsOf,
  defaultComponentNode,
  makeContext,
  validateComponentNode,
  validateRegistry,
} from '../src/trigger/index.js';
import type { ComponentDef, ValidationIssue } from '../src/trigger/index.js';
import { DEMO_MAP_VIEW } from './fixtures/trigger-v4/demo.js';

const generateId = (kind: 'text' | 'var') => `${kind}_1`;

const mapContext = makeContext({
  context: 'map',
  map: DEMO_MAP_VIEW,
  textIds: ['text_1'],
  varIds: ['var_1'],
});

const terrainContext = makeContext({
  context: 'terrain',
  map: DEMO_MAP_VIEW,
  textIds: ['text_1'],
  varIds: ['var_1'],
  anchor: 12,
});

function defaultIssues(def: ComponentDef): ValidationIssue[] {
  const context = def.allowedIn.includes('map') ? mapContext : terrainContext;
  const instance = defaultComponentNode(def, {
    map: DEMO_MAP_VIEW,
    context: context.context,
    generateId,
  });
  return validateComponentNode(instance, def.family, context, def.op, {
    cidTypes: { v1: 'int' },
    enforceCids: true,
  });
}

function formalErrors(def: ComponentDef): ValidationIssue[] {
  return defaultIssues(def).filter(
    (item) => item.severity === 'error' && item.source !== 'semantic',
  );
}

describe('op spec 完整性', () => {
  it('49 个组件：13 条件 / 20 效果 / 16 值', () => {
    expect(allComponents()).toHaveLength(49);
    expect(componentsOf('condition')).toHaveLength(13);
    expect(componentsOf('effect')).toHaveLength(20);
    expect(componentsOf('value')).toHaveLength(16);
    expect(validateRegistry()).toEqual([]);
    expect(() => assertRegistryValid()).not.toThrow();
  });

  it('每个 op 的默认实例通过形式校验', () => {
    for (const def of allComponents()) {
      const issues = formalErrors(def);
      expect(issues, `${def.family}:${def.op} → ${JSON.stringify(issues, null, 2)}`).toEqual([]);
    }
  });

  it('已知语义错误按预期返回', () => {
    const byOp = (family: string, op: string) =>
      allComponents().find((def) => def.family === family && def.op === op) as ComponentDef;
    const codes = (def: ComponentDef) =>
      defaultIssues(def)
        .filter((item) => item.source === 'semantic')
        .map((item) => item.code);

    expect(codes(byOp('effect', 'update_soldier'))).toContain('trigger.update_soldier_no_change');
    expect(codes(byOp('effect', 'update_force'))).toContain('trigger.update_force_no_change');
    expect(codes(byOp('effect', 'set_turn_order'))).toContain('trigger.turn_order_permutation');
    expect(codes(byOp('effect', 'show_choice_text'))).toContain('trigger.options_empty');
  });
});
