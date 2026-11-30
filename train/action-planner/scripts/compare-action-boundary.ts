import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { applyIntent } from '@dl/shared';
import type { GameState, PlayerIntent } from '@dl/shared';
import { extractActionPhasesFromText } from '../lib/replay.js';
import { OnnxActionPolicy } from '../lib/onnx-policy.js';
import { planAction } from '../lib/search.js';
import { isActionTerminal } from '../lib/reducer.js';
import { MapPool } from '../../v1/lib/pool.js';
import { loadWeightRange } from '../../v1/lib/weights.js';
import { MAPS_DIR, WEIGHTS_DIR } from '../../v1/lib/paths.js';
import { mctsDecide } from '../../v1/lib/mcts.js';
import type { TeWeights } from '../../v1/lib/eval.js';

interface BoundaryRun {
  kind: 'new' | 'baseline';
  ok: boolean;
  rejects: string[];
  intents: number;
  terminal: boolean;
  terminalPhase: string;
  terminalSeat: number;
  terminalTurn: number;
  strength: number;
  linked: number;
  strongholds: number;
  explicitSwitches: number;
  autoSkip: boolean;
}

function boardSummary(state: GameState, seat: number): Pick<BoundaryRun, 'strength' | 'linked' | 'strongholds'> {
  let strength = 0;
  let linked = 0;
  let strongholds = 0;
  for (const tile of state.tiles) {
    const soldier = tile.soldier;
    if (!soldier || soldier.owner !== seat) continue;
    strength += soldier.strength;
    if (soldier.isLinked) linked++;
    if (tile.terrain === 1) strongholds++;
  }
  return { strength, linked, strongholds };
}

function replay(start: GameState, intents: PlayerIntent[]): BoundaryRun {
  const seat = start.currentSeat;
  let state = start;
  const rejects: string[] = [];
  let explicitSwitches = 0;
  let autoSkip = false;
  for (const intent of intents) {
    if (isActionTerminal(state, seat)) break;
    const beforePhase = state.phase;
    const result = applyIntent(state, { actor: { kind: 'PLAYER', seat }, intent });
    if (!result.ok) {
      rejects.push(result.reason);
      break;
    }
    state = result.state;
    if (intent.intentType === 'SWITCH_PHASE') explicitSwitches++;
    if (beforePhase === 'ACTION' && state.phase !== 'ACTION' && intent.intentType !== 'SWITCH_PHASE') autoSkip = true;
  }
  const summary = boardSummary(state, seat);
  return {
    kind: 'new',
    ok: rejects.length === 0 && isActionTerminal(state, seat),
    rejects,
    intents: intents.length,
    terminal: isActionTerminal(state, seat),
    terminalPhase: state.phase,
    terminalSeat: state.currentSeat,
    terminalTurn: state.turn,
    ...summary,
    explicitSwitches,
    autoSkip,
  };
}

async function main(): Promise<void> {
  const input = process.argv[2] ?? 'v1/runs/logs-v45v65-argmax';
  const output = process.argv[3] ?? 'action-planner/action-boundary-compare.jsonl';
  const maxGames = Number(process.argv[4] ?? 32);
  const maxPhases = Number(process.argv[5] ?? 128);
  const modelFile = process.argv[6] ?? 'action-planner/action-pointer-v1.onnx';
  const policy = await OnnxActionPolicy.load(modelFile);
  const weights = loadWeightRange(WEIGHTS_DIR, 65, 65)[0].weights as TeWeights;
  const files = readdirSync(input).filter((name) => /^game-.*\.jsonl$/.test(name)).sort().slice(0, maxGames);
  const rows: Array<{ game: string; phaseIndex: number; seat: number; oldLength: number; new: BoundaryRun; baseline: BoundaryRun }> = [];
  for (const file of files) {
    const examples = extractActionPhasesFromText(readFileSync(path.join(input, file), 'utf8')) ?? [];
    for (const example of examples) {
      if (rows.length >= maxPhases) break;
      const newPlan = await planAction(example.startState, {
        mode: 'beam',
        beamWidth: 4,
        policy: (observation) => policy.choose(observation),
        budget: { maxDepth: 100, maxNodes: 200, maxApplyCalls: 800 },
      });
      const baseline = mctsDecide(example.startState, example.seat, weights, {
        simulations: 30,
        mode: 'argmax',
        temperature: 0,
        turnPlan: { action: { candidates: 3, maxChainsPerOrigin: 2, maxLeaves: 30, maxApplies: 3000 } },
      });
      const newRun = replay(example.startState, newPlan.intents);
      const baselineRun = replay(example.startState, baseline.plan.actionIntents);
      newRun.kind = 'new';
      baselineRun.kind = 'baseline';
      rows.push({ game: file, phaseIndex: example.phaseIndex, seat: example.seat, oldLength: example.rawIntents.length, new: newRun, baseline: baselineRun });
    }
    if (rows.length >= maxPhases) break;
  }
  writeFileSync(output, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`);
  process.stdout.write(JSON.stringify({ files: files.length, phases: rows.length, output }) + '\n');
}

void main();
