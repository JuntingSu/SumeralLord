// 共享类型：REST 响应包裹与用户公开信息
import type { ErrorCode } from './constants.js';
import type { MacroDef, TriggerEntryV4, ValueLibraryEntry } from './trigger/model.js';

export interface ApiEnvelope<T = unknown> {
  success: boolean;
  data?: T;
  code?: ErrorCode;
  message?: string;
}

export interface UserPublic {
  id: number;
  username: string;
  matches: number;
  wins: number;
  flag: number;
  /** 当前积分（一位小数；注册默认 100） */
  score: number;
  /** 是否已上传个人皮肤（backend/static/skin/usr_{id}.png 存在） */
  hasSkin: boolean;
}

/** 单玩家单局积分结算明细（match_history.score_changes 数组元素） */
export interface ScoreChangeEntry {
  playerId: number;
  /** 实际结算结果：中途离线者即使队伍获胜也为 lose（见 offline 标记） */
  result: 'win' | 'lose';
  /** 结算时刻离线（断线未重连） */
  offline: boolean;
  oldScore: number;
  delta: number;
  newScore: number;
}

/** 对局结算结果参与者行（GET /api/game/:gameId/result；按 seat 对齐势力） */
export interface GameResultParticipant {
  seat: number;
  playerId: number | null;
  isAI: boolean;
  /** 玩家名（无玩家/AI 为 null） */
  username: string | null;
}

/** 对局结算结果（结算页展示：玩家名 + 全员积分变动；无 match_history 行时接口 404） */
export interface GameResultData {
  gameId: string;
  winners: string[];
  winningTeam: number;
  aborted: boolean;
  scoreChanges: ScoreChangeEntry[];
  participants: GameResultParticipant[];
}

/** 排行榜单行（score/matches 二榜共用） */
export interface LeaderboardEntry {
  id: number;
  username: string;
  flag: number;
  score: number;
  matches: number;
  /** 是否已上传个人皮肤 */
  hasSkin: boolean;
  /** 榜单内为行号 1..100；me 为严格大于计数 + 1（允许并列同名次） */
  rank: number;
}

/** 排行榜响应：Top100 列表 + 当前账号（含 rank，不在榜时按严格大于计数计算） */
export interface LeaderboardResult {
  list: LeaderboardEntry[];
  me: LeaderboardEntry | null;
}

export interface LoginResult {
  token: string;
  user: UserPublic;
}

export interface WsTicketResult {
  ticket: string;
}

// ---------- 地图（对齐 example.json 规范：snake_case 字段 + battlefield 三元组） ----------

/**
 * 地形值：0 平原 1 据点（城市）3 海洋 4 山地 5 虚空。
 * 编码 2（原"王城"）已废弃并保留空缺、不回收复用（防旧图混淆，2026-08-16 迁移）。
 */
export const TERRAIN = {
  PLAIN: 0,
  CITY: 1,
  OCEAN: 3,
  MOUNTAIN: 4,
  VOID: 5,
} as const;

/**
 * battlefield 归属特殊值：128 无主地块；255 特殊中立兵「阻挡」；0 特殊中立兵「野生」。
 * 其余 1..player_num 对应 player_list 中的 seat。
 * 注意：owner 255 与 player_list[].computer 的 255（休闲 AI）是不同字段的取值。
 */
export const TILE_OWNER = {
  EMPTY: 128,
  BLOCKER: 255,
  WILD: 0,
} as const;

/** 地图内嵌玩家定义（初始驻军由 battlefield 中 belongs=seat 且有兵力的地块表达，不存在独立出生点字段） */
export interface MapPlayer {
  name: string;
  team: number;
  /** 电脑难度 {1,2,3,255}，255=休闲（M4：轮到即跳过；1~3 按 255 处理，难度行为 M5+） */
  computer: number;
  /** 行动顺序 */
  seat: number;
  /** 旗帜编号 */
  flag: number;
}

export interface OnlineTimeSettings {
  total_time: number;
  round_time: number;
  time_bonus: number;
}

/** 战场地块：[地形, 归属, 兵力] */
export type BattlefieldTile = [terrain: number, belongs: number, strength: number];

/** 自定义地形槽位：64..255；6..63 保留给未来内置地形，2 继续空缺 */
export const TERRAIN_SLOT_MIN = 64;
export const TERRAIN_SLOT_MAX = 255;

/** 地图对自定义地形素材版本的纯引用；地图文件不写地形定义 */
export interface TerrainRef {
  /** 局内数字槽位，从 64 起连续 */
  slot: number;
  /** 素材 id（历史 t_ + 8 位，或新地形 terrain_ 前缀） */
  asset_id: string;
  /** 钉住的素材版本 */
  version: number;
}

export interface MapFullData {
  /** 由文件名派生（地图文件本身不含 id） */
  id: string;
  version: number;
  title: string;
  description: string;
  author: string;
  /** "YYYY-MM-DD HH:mm:ss.f" 格式字符串，保持此形式 */
  timestamp: string;
  row: number; // 行数（横向线条数）
  column: number; // 列数（纵向格数）
  random_spawn: boolean;
  cylindrical_map: boolean;
  fog_mode: boolean;
  online_time_settings: OnlineTimeSettings;
  tags: string[];
  player_num: number;
  player_list: MapPlayer[];
  /**
   * 线性数组，index 0 = 左下，从左到右、从下到上；每项 [地形, 归属, 兵力]。
   * 归属取值见 TILE_OWNER，其余为 seat；兵力为该地块驻军数。
   */
  battlefield: BattlefieldTile[];
  /** 战役触发器文档版本；4 = 普通触发器，5 = 含触发器宏实例；缺省视为 0/无触发器 */
  trigger_schema_version?: 4 | 5;
  /** 战役触发器条目（普通触发器 / 触发器宏实例）；缺省/空数组 = 普通地图 */
  triggers?: TriggerEntryV4[];
  /** 地图级可复用值组件仓库（不参与 ref_value 解析） */
  value_library?: ValueLibraryEntry[];
  /** 内嵌的 pinned 宏定义 */
  macros?: MacroDef[];
  /** 自定义地形素材引用；缺省/空数组 = 仅内置地形 */
  terrain_refs?: TerrainRef[];
  /** 编辑器专用元数据（触发器文件夹树等）；不参与对局逻辑 */
  editor_meta?: EditorMeta;
}

/** 编辑器触发器文件夹节点（editor_meta.trigger_tree） */
export interface TriggerTreeFolderNode {
  type: 'folder';
  id: string;
  name: string;
  collapsed?: boolean;
  children: TriggerTreeNode[];
}

/** 编辑器触发器叶子节点（editor_meta.trigger_tree） */
export interface TriggerTreeTriggerNode {
  type: 'trigger';
  id: string;
}

export type TriggerTreeNode = TriggerTreeFolderNode | TriggerTreeTriggerNode;

/** 编辑器专用元数据；随地图 JSON 保存，后端校验忽略 */
export interface EditorMeta {
  version: number;
  trigger_tree: TriggerTreeNode[];
}

/**
 * v4 地图形状：P2 起新校验/新编辑器使用；P4 前不改 MapFullData 的公共门禁。
 * 顶层沿用 snake_case，节点内部使用 ComponentNode。
 */
export type MapDataV4 = Omit<MapFullData, 'triggers' | 'trigger_schema_version'> & {
  trigger_schema_version?: 4 | 5;
  triggers?: TriggerEntryV4[];
  /** 地图级可复用值组件仓库；不参与 ref_value 解析 */
  value_library?: ValueLibraryEntry[];
  /** 内嵌的 pinned 宏定义 */
  macros?: MacroDef[];
};

/** 只含触发器字段的 v4 切片（后端校验与测试复用）。 */
export type TriggerMapDataV4 = Pick<
  MapDataV4,
  'trigger_schema_version' | 'triggers' | 'value_library' | 'macros'
>;

/** 地图文件数据：文件内不含 id（由文件名派生），编辑器读写使用该类型 */
export type MapFileData = Omit<MapFullData, 'id'> & { id?: string };

export interface MapMeta {
  id: string;
  title: string;
  author: string;
  description: string;
  playerNum: number;
  row: number;
  column: number;
  tags: string[];
  /** 是否携带战役触发器（列表筛选用，不参与地图内容） */
  hasTriggers?: boolean;
}

/** 地图来源：官方多人库 / 官方 PVE 库 / 社区（个人作品发布）/ 本地临时地图 */
export type MapSource = 'official' | 'pve' | 'community' | 'local';

/** 个人作品/社区地图元数据（文件内容仍按 id 读取） */
export interface UserMapMeta extends MapMeta {
  /** 最近编辑时间（epoch ms） */
  updatedAt: number;
  /** 创建时间（epoch ms） */
  createdAt: number;
  /** 是否已发布到社区索引 */
  published: boolean;
  /** 点赞数（仅社区地图有意义） */
  likes: number;
  /** 发布时间（epoch ms；未发布为 null） */
  publishedAt: number | null;
}

export interface UserMapListResult {
  mapList: UserMapMeta[];
  total: number;
  page: number;
  pageSize: number;
}

export type UserMapSort =
  | 'recent'
  | 'oldest'
  | 'title_asc'
  | 'title_desc'
  | 'author_asc'
  | 'author_desc'
  | 'popular';

export interface MapLikeResult {
  likes: number;
  liked: boolean;
}

export interface MapLikeStatus extends MapLikeResult {}

export interface MapPreview {
  row: number;
  column: number;
  battlefield: BattlefieldTile[];
}

// ---------- 房间 ----------

export type RoomPlayerState = 'unready' | 'prepared' | 'spectating' | 'in_game' | 'offline';

export interface RoomPlayer {
  id: number;
  username: string;
  flag: number;
  /** 是否已上传个人皮肤（头像展示用） */
  hasSkin: boolean;
  state: RoomPlayerState;
  joinedAt: number;
  /** 是否已连接房间 WS（false = 离线显示） */
  online: boolean;
  /** 当前积分（一位小数；与 users.score 同步） */
  score: number;
  /** 计入对局数的对局中获胜场数（users.wins） */
  wins: number;
  /** 计入对局数的对局数（users.matches） */
  matches: number;
}

export interface RoomForce {
  seat: number;
  team: number;
  name: string;
  flag: number;
  playerId: number | null;
  /** 房主指定的 AI 难度（1/2/3/255；null=未指定，开局按地图默认 computer）；指定后该势力 AI 专属、玩家不可选取 */
  aiLevel: number | null;
}

export interface RoomTimeSettings {
  stepTime: number;
  gameTime: number;
  additionalTime: number;
}

export interface RoomData {
  id: string;
  name: string;
  hostId: number;
  hasPassword: boolean;
  allowSpectate: boolean;
  fogMode: boolean;
  randomSpawn: boolean;
  /** 开启后，开局时无玩家扮演的势力由 AI 接管（难度取地图 player_list[].computer）；关闭则开局删除其所有兵 */
  aiTakeover: boolean;
  /** 开启后，对局初始化时势力旗帜替换为扮演玩家的个人皮肤（未上传皮肤则保持原旗帜） */
  usePersonalSkin: boolean;
  /**
   * 开启后：房间不再使用所选地图，势力重置为两个（先手 seat1 / 后手 seat2），
   * 开局时由服务器现场生成一张随机对称 1v1 地图作为本局地图（UI 上隐藏地图预览/地图信息与更换地图）。
   */
  random1v1Map: boolean;
  mapId: string;
  mapTitle: string;
  /** 地图来源：官方多人库或社区已发布地图 */
  mapSource: 'official' | 'community';
  playerNum: number; // maxPlayers，来自地图
  timeSettings: RoomTimeSettings;
  /** game_over：对局已结束，结算展示保留期（超时由 idleSweeper 回落 waiting） */
  status: 'waiting' | 'in_game' | 'game_over';
  players: RoomPlayer[];
  forces: RoomForce[];
}

export interface RoomListItem {
  id: string;
  name: string;
  currentPlayers: number; // 非观战人数
  spectatorCount: number;
  maxPlayers: number;
  status: 'waiting' | 'in_game' | 'game_over';
  hasPassword: boolean;
  allowSpectate: boolean;
}

export interface CreateRoomResult {
  roomId: string;
  room: RoomData;
}

export interface JoinRoomResult {
  room: RoomData;
  gameId?: string; // 仅 in_game 房间观战加入时返回（BM4+）
}

export interface MapListResult {
  mapList: MapMeta[];
}

/** 对局记录（BM7a/BM7b：战绩与回放列表；match_history 行） */
export interface MatchRecord {
  gameId: string;
  roomId: string;
  startedAt: number;
  finishedAt: number;
  /** 胜方 playerId 字符串数组（共识中止时为空） */
  winners: string[];
  winningTeam: number;
  /** 参战者快照 [{ seat, playerId, isAI }] */
  participants: Array<{ seat: number; playerId: number | null; isAI: boolean }>;
  /** 本局积分结算明细（每人一项；平局/旧记录为 []） */
  scoreChanges: ScoreChangeEntry[];
  /** 共识中止（不结算） */
  aborted: boolean;
}

/** 对局日志（BM7a 回放数据源：GAME_START 首行 + 对局流分页） */
export interface GameLogResult {
  /** 开局负载（旧对局 JSONL 无 GAME_START 首行时为 null → 不可回放） */
  start: import('./protocol.js').GameStartMsg | null;
  events: Array<Record<string, unknown>>;
  /** 0 = 无更多 */
  nextCursor: number;
}
