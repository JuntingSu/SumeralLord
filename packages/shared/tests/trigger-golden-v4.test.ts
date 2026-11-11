// P3 黄金对照：v4 场景与 P0 旧引擎快照的事件链 / diff / runtime 逐场景比对。
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { runGoldenScenariosV4 } from './helpers/trigger-golden-v4.js';

interface SnapshotScenario {
  id: string;
  init: { chain: unknown[]; runtime: unknown };
  steps: Array<{
    intent: unknown;
    ok: boolean;
    reason?: string;
    chain?: unknown[];
    diff?: unknown;
    runtime: unknown;
  }>;
}

const snapshot = JSON.parse(
  readFileSync(new URL('./golden/trigger-golden.json', import.meta.url), 'utf8'),
) as { scenarios: SnapshotScenario[] };

const current = runGoldenScenariosV4();

function normalizeChain(chain: readonly unknown[] | undefined): unknown[] {
  return (chain ?? []).map((event) => {
    const record = event as Record<string, unknown>;
    if (record.kind === 'FORCE_UPDATE' && record.patch && typeof record.patch === 'object') {
      const patch = Object.fromEntries(
        Object.entries(record.patch as Record<string, unknown>).filter(([, value]) => value !== 'unchanged'),
      );
      return { ...record, patch };
    }
    return event;
  });
}

function normalizeRuntime(runtime: unknown): unknown {
  if (!runtime) return null;
  const value = runtime as Record<string, unknown>;
  return {
    firedCounts: value.firedCounts ?? {},
    stateWatch: value.stateWatch ?? {},
    intentSeq: value.intentSeq ?? 0,
    turnSeq: value.turnSeq ?? 0,
    nextSerial: value.nextSerial ?? 0,
    transactionSeq: value.transactionSeq ?? 0,
    lastIntentType: value.lastIntentType ?? null,
    visibleTexts: value.visibleTexts ?? {},
    numberVars: value.numberVars ?? {},
    choiceValues: value.choiceValues ?? {},
    pendingChoices: value.pendingChoices ?? {},
    pending: ((value.pending ?? []) as Array<Record<string, unknown>>).map((pending) => ({
      triggerId: pending.triggerId,
      serial: pending.serial,
      dueIntentSeq: pending.dueIntentSeq ?? null,
      dueTurnSeq: pending.dueTurnSeq ?? null,
      dueRound: pending.dueRound ?? null,
      terrain: pending.terrain ?? null,
    })),
  };
}

function normalizeDiff(diff: unknown): unknown {
  if (!diff) return diff;
  const copy = JSON.parse(JSON.stringify(diff)) as Record<string, unknown>;
  copy.triggerRuntime = normalizeRuntime(copy.triggerRuntime);
  return copy;
}

describe('P3 黄金对照', () => {
  it('场景顺序一致', () => {
    expect(current.scenarios.map((scenario) => scenario.id)).toEqual(
      snapshot.scenarios.map((scenario) => scenario.id),
    );
  });

  for (const oldScenario of snapshot.scenarios) {
    it(`${oldScenario.id} 与原引擎一致`, () => {
      const scenario = current.scenarios.find((entry) => entry.id === oldScenario.id);
      if (!scenario) throw new Error(`missing v4 scenario ${oldScenario.id}`);

      expect(normalizeChain(scenario.init.chain)).toEqual(normalizeChain(oldScenario.init.chain));
      expect(normalizeRuntime(scenario.init.runtime)).toEqual(normalizeRuntime(oldScenario.init.runtime));
      expect(scenario.steps).toHaveLength(oldScenario.steps.length);

      oldScenario.steps.forEach((oldStep, index) => {
        const step = scenario.steps[index];
        expect(step.ok, `${oldScenario.id} step ${index} ok`).toBe(oldStep.ok);
        if (!oldStep.ok) {
          expect(step.reason).toBe(oldStep.reason);
          return;
        }
        expect(normalizeChain(step.chain), `${oldScenario.id} step ${index} chain`).toEqual(
          normalizeChain(oldStep.chain),
        );
        expect(normalizeDiff(step.diff), `${oldScenario.id} step ${index} diff`).toEqual(
          normalizeDiff(oldStep.diff),
        );
        expect(normalizeRuntime(step.runtime), `${oldScenario.id} step ${index} runtime`).toEqual(
          normalizeRuntime(oldStep.runtime),
        );
      });
    });
  }
});
