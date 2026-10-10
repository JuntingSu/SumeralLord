// format.ts — il-ppo 观测格式契约 v3（TS 张量化 ↔ Python 加载的唯一契约）
//
// v3 变更（2026-10-09 改进方案定稿）：
//  - 双候选池（行动 A / 加点 P），候选特征统一 CAND_DIM=23（A 池 19 有效 + 4 恒 0，P 池 23 有效）
//  - 删 gate/amount 头：META_GATE 删除；amount 为 P 池候选参数（二进制档位）
//  - AMOUNT_BINS = {1,2,4,8,16,32}（唯一二进制分解，每兵每档至多一次）
//  - 删除 AMOUNT_ALLOWED_IL_IDX（无允许集概念）、GATE_MARGIN（无 gate 头）
//  - 设计要点（沿袭）：空间平面统一 padding 15×17；数值归一化 [0,1] 量化 uint8；
//    token 类通道固定容量溢出计数兜底；二进制逐拍定长存储。

// ---------- 固定空间尺寸 ----------
export const PAD_ROWS = 15;
export const PAD_COLS = 17;
export const PAD_TILES = PAD_ROWS * PAD_COLS;

// ---------- 各通道维度（与模型 python/model.py 的配置一一对应） ----------
export const SCALAR_DIM = 32;
export const FORCE_CAP = 8; // 势力 token 容量（2~8）
export const FORCE_DIM = 8; // 每势力 token 特征数
export const NET_CAP = 4; // 连兵网络 token 容量
export const NET_FEATURES = 133; // 基础 5 + 割集 16×4（坐标×3+残集）+ 据点距离 64
export const SPATIAL_CHANNELS = 18;
export const EVENT_CAP = 16; // 最近事件数
export const EVENT_DIM = 22; // 每事件特征数
export const PREV_DIM = 12; // 前动作特征数
export const CAND_CAP = 128; // 候选容量（A/P 两池各自独立 128）
// 候选特征统一维度：A 池 19 有效（基础 12 − to坐标1 + direction6 + turn + 打击力），
// P 池 23 有效（基础 + amount 6 one-hot + 已用标记 + 敌兵距/敌据点距/开放性 + turn）。
// 两池布局不同但张量统一 23 维（A 池后 4 维恒 0），cache 定长记录。
export const CAND_DIM = 23;

// ---------- amount 档位（v3：二进制倍增，覆盖 1~63 任意整数的唯一分解） ----------
export const AMOUNT_BINS = [1, 2, 4, 8, 16, 32] as const;
export const AMOUNT_BIN_COUNT = AMOUNT_BINS.length;

// ---------- 六方向（统一轴向序，与行奇偶无关；偶/奇行 deltas→方向查表见 tensorizer） ----------
export const DIR_COUNT = 6;

// ---------- 候选 kind 值（cand[0]） ----------
// 0 = MOVE（目标空），0.5 = ATTACK（目标有兵）——均来自 (from,to) 行动候选，解码时按 to 目标判定
// 1 = ADD_POINT 组合候选；2 = SWITCH 槽（两池末尾，其余字段全零）

// 事件类型枚举（对应 reducer GameEvent kind 全集，顺序即 one-hot 索引）
export const EVENT_KINDS = [
  'MOVE',
  'ATTACK',
  'SURRENDER',
  'SWITCH_PHASE',
  'END_TURN',
  'INIT',
  'ADD_POINT',
  'SPAWN',
  'UPDATE',
  'DESPAWN',
  'REJOIN',
  'BREAK',
  'BREAK_JUDGE',
  'FORCE_CLEAR',
  'VICTORY',
] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

// ---------- 每拍元数据（int16，二进制尾部；v3：gate 删除，索引重排） ----------
export const META_DIM = 6;
export const META_CAND_IDX = 0; // 标签候选槽位（valid=1 时有效；行动拍=A 池槽、加点拍=P 池槽）
export const META_VALID = 1; // 标签是否在候选集内（1/0）
export const META_SEG_BOUNDARY = 2; // 1 = 本拍是新段第一拍（阶段边界，LSTM 重置）
export const META_PHASE = 3; // 0=ACTION 1=ADD_POINT
export const META_SEAT = 4; // 本拍行动座次
export const META_GAE_CUT = 5; // 1 = 本拍是事件切口后的新段第一拍（仅切 GAE，LSTM 不重置；§5.2）

// ---------- 每拍字节数 ----------
export const BYTES_PER_RECORD =
  (SCALAR_DIM +
    FORCE_CAP * FORCE_DIM +
    NET_CAP * NET_FEATURES +
    SPATIAL_CHANNELS * PAD_TILES +
    EVENT_CAP * EVENT_DIM +
    PREV_DIM +
    CAND_CAP * CAND_DIM) *
    1 + // uint8
  META_DIM * 2; // int16

export const IL_CACHE_MAGIC = 'V4ILCACHE';
export const IL_CACHE_VERSION = 3; // v3：双候选池 CAND_DIM 12→23 + META_DIM 8→6（2026-10-09）
export const RECORDS_PER_FILE = 200_000; // 每 cache 文件拍数

// ---------- 归一化工具（TS 侧：值 → [0,1]） ----------
export const normStrength = (s: number): number => Math.min(Math.max(s, 0), 64) / 64;
export const normTile = (t: number): number => Math.min(Math.max(t, 0), PAD_TILES - 1) / PAD_TILES;
export const normDist = (d: number): number => Math.min(Math.max(d, 0), 16) / 16;
export const normPoints = (p: number): number => Math.min(Math.max(p, 0), 64) / 64;
export const normCounter = (c: number): number => Math.min(Math.max(c, 0), 3) / 3;
export const normTurn = (t: number): number => Math.min(Math.max(t, 0), 100) / 100;
export const normSeat = (s: number): number => Math.min(Math.max(s, 0), 127) / 127;
export const normCount = (c: number): number => Math.min(Math.max(c, 0), 64) / 64;
export const normTerrain = (t: number): number => Math.min(Math.max(t, 0), 4) / 4;

/** [0,1] → uint8 */
export const q = (v: number): number => Math.round(Math.min(Math.max(v, 0), 1) * 255);

// ---------- 二进制缓存文件读写 ----------
// 文件布局：header(64B) + records(RECORDS_PER_FILE 或更少) + 拍数(int32)
// header: magic(10B) + version(u16) + recordBytes(u32) + rows(u16) + cols(u16) + reserved

export interface IlCacheHeader {
  version: number;
  recordBytes: number;
  rows: number;
  cols: number;
  records: number;
}

export const HEADER_BYTES = 64;

export function encodeHeader(h: IlCacheHeader): Buffer {
  const buf = Buffer.alloc(HEADER_BYTES);
  buf.write(IL_CACHE_MAGIC, 0, 'utf8');
  buf.writeUInt16LE(h.version, 12);
  buf.writeUInt32LE(h.recordBytes, 16);
  buf.writeUInt16LE(h.rows, 20);
  buf.writeUInt16LE(h.cols, 22);
  buf.writeUInt32LE(h.records, 24);
  return buf;
}

export function decodeHeader(buf: Buffer): IlCacheHeader {
  if (buf.length < HEADER_BYTES) throw new Error('cache header 截断');
  const magic = buf.toString('utf8', 0, 10);
  if (magic !== IL_CACHE_MAGIC) throw new Error(`cache magic 不符: ${magic}`);
  const version = buf.readUInt16LE(12);
  if (version !== IL_CACHE_VERSION) throw new Error(`cache 版本不符: ${version}`);
  return {
    version,
    recordBytes: buf.readUInt32LE(16),
    rows: buf.readUInt16LE(20),
    cols: buf.readUInt16LE(22),
    records: buf.readUInt32LE(24),
  };
}
