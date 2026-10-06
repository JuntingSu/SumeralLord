// paths.ts — v3 目录布局：预训练产物在 v3/runs/，图池/验收图池在 train 根共享
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const v3Root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const trainRoot = path.join(v3Root, '..');

export const V3_ROOT = v3Root;
export const TRAIN_ROOT = trainRoot;
export const MAPS_DIR = path.join(trainRoot, 'maps');
export const EVAL_MAPS_DIR = path.join(trainRoot, 'eval-maps');
export const RUNS_DIR = path.join(v3Root, 'runs');
export const PRETRAIN_DIR = path.join(RUNS_DIR, 'pretrain');
export const V1_ACTIONS_DIR = path.join(PRETRAIN_DIR, 'v1-actions');
export const HUMAN_ADDPT_DIR = path.join(PRETRAIN_DIR, 'human-addpt');
export const V1_VALUES_DIR = path.join(PRETRAIN_DIR, 'v1-values');
export const WEIGHTS_DIR = path.join(RUNS_DIR, 'weights');
/** 人类标注数据（工作台读写；unlabeled 采样产物不入库） */
export const HUMAN_DATA_DIR = path.join(v3Root, 'human', 'data', 'addpoint');
export const UNLABELED_DIR = path.join(HUMAN_DATA_DIR, 'unlabeled');
export const LABELED_DIR = path.join(HUMAN_DATA_DIR, 'labeled');
/** v1 基准权重（v45，验收基准） */
export const V1_V45_WEIGHTS = path.join(trainRoot, 'v1', 'runs', 'weights', 'v45.json');
