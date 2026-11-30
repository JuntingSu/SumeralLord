# ACTION phase planner

`action-planner` is an independent training and search environment for one `ACTION` phase. It does not replace `train/il-ppo`, whose contract remains one atomic intent per decision point.

## Semantics

- The input is a complete `GameState` at an `ACTION` boundary.
- Candidate intents are regenerated from the current shadow state after every accepted intent.
- `@dl/shared` `applyIntent` is the only rule authority.
- The output is a replayable sequence of atomic `MOVE` / `ATTACK` / optional final `SWITCH_PHASE` intents.
- If an ordinary action causes the reducer to auto-leave `ACTION`, no synthetic `SWITCH_PHASE` is added.
- Planning may backtrack, but the final sequence is fail-fast replayed before it is returned.
- `SURRENDER` and `ADD_POINT` are outside this planner.

## Search modes

- `first-valid`: dynamic shadow planning with an optional policy.
- `beam`: budgeted breadth/beam search for ordinary positions.
- `exact-small`: state-deduplicated search intended for small oracle positions.

A budget-limited result is marked `diagnostics.searchComplete = false`; it must not be interpreted as proof that omitted states are unreachable. `maxDepth` is enforced in all three modes. If a budget runs out after at least one accepted intent, the plan carries that validated prefix instead of an empty sequence, and the caller decides whether to `SWITCH_PHASE` after it.

`completeAfterBudget` goes one step further for beam/first-valid: when the search is truncated, it rolls the best non-terminal node out to the phase boundary with the policy (no search nodes) and lets that rollout compete with the terminals the search already found, instead of switching the phase early just because the budget ran out. The diagnostics still report `searchComplete = false`; only the search was truncated, not the plan.

## Plan selection

Beam search separates exploration from selection. `frontierValue` decides which partial plans survive (`features`, `continuation`, `learned`); `terminalSelection` decides which finished boundary becomes the output plan (`heuristic` — boundary features plus continuation; `learned` — the value head, with exact results for finished games; `longest` — most intents, a diagnostic control that isolates "play longer" from the value signal). The learned paths need `valueBatch`; the value head is queried once per beam level.

## ADD_POINT continuation

ACTION leaves can be scored by an injected `AddPointContinuationEvaluator`. The default `AllocationPotentialEvaluator` deterministically probes legal allocation plans and replays them through the reducer. It is an interpretable potential estimate, not a claim about a deployed ADD_POINT policy or an optimal teacher.

The evaluator always scores from the seat passed as `evaluate(state, seat)`, falling back to `state.currentSeat` only for convenience. Callers that may hand it a finished state must pass the planning seat: when a game ends, `currentSeat` can already belong to the opponent, and scoring from `currentSeat` inverts the sign of the terminal value.

## Human data

`extract-action-phases.ts` reads original `GAME_START` + `INTENT_BROADCAST` JSONL logs and emits independent JSONL records. Human sequences are behavior demonstrations, not optimal labels. The existing IL/PPO binary cache and checkpoints are intentionally untouched.

## Commands

```bash
npm run typecheck:action-planner -w @dl/train
npm run test:action-planner -w @dl/train
npm run extract:action-planner -w @dl/train -- <logsDir|file> <out.jsonl>
npm run extract:action-teacher -w @dl/train -- <logsDir|file> <out.jsonl> [argmax|sample] [temperature] [maxGames]
python train/action-planner/python/train.py --data <teacher.jsonl> --out <checkpoint.pt>
```

## Controlled experiments

`controlled-compare.ts` and `controlled-action-only.ts` play the planner against `v1` MCTS on the same map and seed with the sides swapped. Both sides allocate `ADD_POINT` through the same `AllocationPotentialEvaluator`, so only the `ACTION` decision differs; a harness that merely switches the `ADD_POINT` phase never spends points, the board starves, and later `ACTION` phases auto-skip for both sides (non-discriminating numbers).

`controlled-action-only.ts <games> <turns> <out.jsonl> <model.onnx> [onnx|canonical] [features|continuation|learned] [completeAfterBudget] [applyBudget]` also runs the `canonical` ablation (always take the first canonical candidate) and the `frontierValue` ablation (rank the beam frontier by raw boundary features, continuation leaf value, or the learned value head) to measure whether the trained pointer and the leaf evaluator contribute anything end to end. The JSONL rows record every setting.

`scripts/temp-arena-ab.ts` (diagnostic) plays two `frontierValue` arms against each other with the same policy, budget and ADD_POINT evaluator, which removes the noise of playing separate matches against MCTS.

## Policy and value training

The Python pointer policy consumes the complete current candidate set at every shadow state. It is deliberately separate from `train/il-ppo`'s fixed-cache model and checkpoint format. `v1-selfplay` rows are behavior demonstrations; censored games are down-weighted and are not outcome ground truth.

Each teacher row also carries `value`: the game outcome from that seat's perspective (+1 win / -1 loss / 0 draw, `null` when the replay did not finish). `train.py` optimizes weighted candidate cross-entropy plus a masked MSE on that value (`--value-lambda`). The value head is what `frontierValue: 'learned'` uses through `PlanOptions.valueBatch`, one batched ONNX call per beam level.

`python/data.py` packs rows into preallocated numpy arrays (systematic per-game subsample, candidate cap, float16 candidates) so the full dataset trains inside a 2 GB budget. `python/eval_value.py` and `python/eval_value_boundary.py` check the value head on held-out games and on ACTION boundaries, against a material-advantage baseline.

## ADD_POINT handler (trained)

`lib/addpoint.ts` + `scripts/extract-addpoints.ts` + `python/addpoint_*.py` implement a
phase-level ADD_POINT policy that pairs with the ACTION planner:

- `extract-addpoints.ts` replays original logs and emits one record per ADD_POINT phase:
  31 state features, 26 features per own linked target, and the final per-target amount
  (all ADD_POINT intents merged, canonical order).
- `python/addpoint_data.py` converts the JSONL to `npz` (float16, no 128-candidate cap).
- `python/train_addpoint.py` trains a variable-length pointer model with
  selection BCE + amount-bin CE + value MSE; `eval_addpoint.py` sweeps thresholds and
  compares against uniform / strength / deficit heuristics; `export_addpoint.py` writes ONNX + meta.
- Runtime: `OnnxAddPointPolicy.plan()` (async, model allocation) and
  `HeuristicAddPointEvaluator` (sync, used as the ACTION search continuation).
  `controlled-addpoint-only.ts` mirrors the existing controlled harness with the same ACTION
  policy on both sides and different ADD_POINT policies.

```bash
npx tsx action-planner/scripts/extract-addpoints.ts train/v1/runs/logs-v45v65-argmax addpoints.jsonl 0 1
python -I action-planner/python/addpoint_data.py --jsonl addpoints.jsonl --out addpoints.npz
python -I action-planner/python/train_addpoint.py --data addpoints.npz --out addpoint-bc.pt
python -I action-planner/python/eval_addpoint.py --checkpoint addpoint-bc.pt --data addpoints.npz
python -I action-planner/python/export_addpoint.py --checkpoint addpoint-bc.pt --out addpoint-bc.onnx
```

The shipped `AllocationPotentialEvaluator` is a deterministic potential probe, not an
allocation policy: on 990 real phases it puts the whole budget on a single target in ~93%
of cases, while v1 demonstrations use ~5.4 targets on average. Use the heuristic or the
trained handler when the ADD_POINT decision itself matters.

## ADD_POINT pair handler (search teacher + exposed fill)

The v1 ADD_POINT labels are not used as a teacher. The current route is:

1. Round 1: deterministic defense-deficit coverage.
2. Round 2: pair model over `(linked soldier → target tile)` candidates. `x` is a
   single-source shortest-path cost (enter cost = enemy strength, or 0 for friendly, +1).
   A soldier gets at most one target; the model chooses `extra ∈ [0,4]` on top of
   `base = max(0, x - strength)`.
3. Round 3: `exposedFill` spends any remaining points on front-line/adjacent/open linked
   soldiers (round-robin over the top 4 priorities).

Training signal is a 1.5-ply search teacher: opponent plays one ACTION phase with the
action planner, then our side plays its next ACTION phase; the plan with the best
resulting position wins. One opponent ACTION phase alone is too myopic (6-13 vs the
defense heuristic); the 1.5-ply version is the gate that works.

```bash
npx tsx action-planner/scripts/generate-addpoint-teacher.ts train/v1/runs/logs-v45v65-argmax teacher-pairs.jsonl 20 500 0 1
python -I action-planner/python/addpoint_pair_data.py --jsonl teacher-pairs.jsonl --out teacher-pairs.npz
python -I action-planner/python/train_addpoint_pair.py --data teacher-pairs.npz --out addpoint-pair.pt
python -I action-planner/python/export_addpoint_pair.py --checkpoint addpoint-pair.pt --out addpoint-pair.onnx
npx tsx action-planner/scripts/controlled-addpoint-only.ts 40 60 out.jsonl addpoint-bc.onnx beam heuristic pair action-pointer-v2.onnx
```

Pilot result (40 games, same action policy on both sides): pair model + exposed fill
**27-9-4** against the full defense/attack/fill heuristic. Ablations: fill-only 10-9-1
(20 games), pair-only without fill 6-12-2 (20 games), teacher itself 16-4 (20 games).
Artifacts and the full metric summary are in `runs/addpoint/pair-summary.json`.

### v3 distillation (per-soldier one target + skip)

v3 replaces the independent pair BCE with a **per-soldier listwise softmax**:

- each linked soldier has a group of `(target, extra 0..4)` candidates plus one **skip** candidate;
- the teacher's final strength `F` makes every target with `x ∈ [F-4, F]` an **acceptable** label,
  so equivalent targets are not penalized;
- loss = `logsumexp(all candidates) - logsumexp(acceptable candidates)` + extra CE on the chosen target;
- round 1 defense and round 3 exposed fill stay deterministic; only round 2 is learned.

Data: 11,558 teacher phases / 602 games / 2.19M candidates (from 8 parallel generators).
Training: `train_addpoint_pair_v3.py` (target-phase oversampling, target-group weighting,
optional group-relative features). Runtime: `addpoint-pair-onnx.ts` appends the skip candidate
and applies per-soldier argmax; no sigmoid threshold.

Pilot results (same action planner on both sides):

| opponent | games | result |
|---|---|---|
| defense/attack/fill heuristic | 40 | 28-10-2 |
| v45 30 sims @3000/4 | 40 | 15-24-1 |
| v45 30 sims @6000/6 | 80 | **39-39-2** |

The v3 student is at parity with v45 at the higher action budget; group-relative features
did not change the 40-game result (19-19-2). `addpoint-pair-v3.pt/.onnx` and the full
summary are in `runs/addpoint/`.

v3 final note (2026-11-30): the best distilled checkpoint is the **11,558-phase, 23-dim,
20-epoch** model (`addpoint-pair-v3.pt/.onnx`). It is 39-39-2 in 80 games against v45
30 sims at 6000/6 (parity) and 28-10-2 against the defense/attack/fill heuristic.
Adding a second 12k batch (23.5k phases, 27-dim relative features) regressed to 34-44-2;
40 epochs / hidden 160 regressed to 17-23/40. The teacher itself is 7-3 in 10 games at
6000/6, so the remaining gap is distillation fidelity (target accuracy ~26-30%), not data
volume. The runtime supports both 23-dim and 27-dim checkpoints.
