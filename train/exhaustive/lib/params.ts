// params.ts — 枚举参数（设计文档 §8）
export interface Params {
  /** 回合上限；局面 turn > N 时不再展开 */
  N: number;
  /** 本层最多保留的合格局面数 */
  capPos: number;
  /** 本层最多随机尝试次数 */
  capDraw: number;
  /** greedy 线每回合抽样数 */
  K: number;
  /** 点数码值上限（超出报错）。N=20 时理论收入上限约 1620，故留到 2048 */
  pointsMax: number;
  /** 单个工作项最多抽几批（每批 capPos 个候选）；每批没找到优就用新锚点再抽一批 */
  capRounds: number;
  /** 前 N 回合不接收「递推假设」标签（终端/打分/人工的确定结论不受限） */
  hypothesisSkipTurns: number;
  /** 任意时刻 score > autoJudgeHigh → 判优；score < autoJudgeLow → 判劣（非对称） */
  autoJudgeHigh: number;
  autoJudgeLow: number;
  /** 撞到回合上限 N 且代判未命中：request = 请求人工；abandon = 标未定义并放弃该路径 */
  onLimit: 'request' | 'abandon';
  /** 全局线数预算（累计 line 事件数）；0 = 不限。达到后不再产生新线 */
  maxLines: number;
  /**
   * 「找更高分走法」：对指定标签的节点，抽样出行动方回合末打分高于某条线的走法，
   * 建成子局面并连边。0 = 关闭。
   */
  winMoves: number;
  /** 在哪种标签的节点上做：bad = 行动方占优（数据视角：刚走完的一方输）；good = 数据视角的优 */
  winMovesOn: 'bad' | 'good';
  /** 门槛：parent = 高于该节点自身打分；high = 高于 autoJudgeHigh */
  winMovesBar: 'parent' | 'high';
  /** 只处理 turn ∈ [from, to] 的节点 */
  winMovesFrom: number;
  winMovesTo: number;
  /** 每个节点最多抽几次 */
  winMovesSamples: number;
  /** 全局最多补出多少个子局面（0 = 不限），防止节点数失控 */
  winMovesBudget: number;
  /** 单回合意图数保护上限 */
  maxIntentsPerTurn: number;
  /** 运行随机种子 */
  seed: number;
}

export const DEFAULT_PARAMS: Params = {
  N: 12,
  capPos: 1000,
  capDraw: 20000,
  K: 10,
  pointsMax: 2048,
  capRounds: 20,
  hypothesisSkipTurns: 4,
  autoJudgeHigh: 0.4,
  autoJudgeLow: -0.05,
  onLimit: 'abandon',
  maxLines: 1_000_000,
  winMoves: 0,
  winMovesOn: 'bad',
  winMovesBar: 'parent',
  winMovesFrom: 0,
  winMovesTo: 12,
  winMovesSamples: 64,
  winMovesBudget: 1_000_000,
  maxIntentsPerTurn: 500,
  seed: 1,
};
