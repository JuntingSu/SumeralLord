// 编辑器地图数据操作：对齐 MapFullData；battlefield 一维，index 0 = 左下。
import type { BattlefieldTile, MapFileData, MapPlayer } from '@dl/shared';
import { TILE_OWNER } from './constants';

const pad = (n: number, l = 2): string => String(n).padStart(l, '0');

/** "YYYY-MM-DD HH:mm:ss.fffffff"（7 位小数秒，与官方地图一致） */
export function nowTimestamp(): string {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(
    d.getMinutes(),
  )}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}0000`;
}

export function newEmptyTile(): BattlefieldTile {
  return [0, TILE_OWNER.EMPTY, 0];
}

/** 随机地图 id：map_ + 8 位随机小写字母数字 */
export function randomId(): string {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let s = '';
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    const arr = crypto.getRandomValues(new Uint8Array(8));
    for (const b of arr) s += chars[b % chars.length];
  } else {
    for (let i = 0; i < 8; i += 1) s += chars[Math.floor(Math.random() * chars.length)];
  }
  return `map_${s}`;
}

/** 当前登录用户名（主程序 localStorage 的 dl_user；未登录返回 ''） */
export function loggedInUsername(): string {
  try {
    if (typeof localStorage === 'undefined') return '';
    const u = JSON.parse(localStorage.getItem('dl_user') || 'null') as { username?: unknown } | null;
    return u && typeof u.username === 'string' ? u.username : '';
  } catch {
    return '';
  }
}

/** 作者默认值：登录用户名；未登录回退 'Unknown' */
export function defaultAuthor(username?: string | null): string {
  return username || loggedInUsername() || 'Unknown';
}

/** 新建默认地图：全平原无主，不生成初始驻军 */
export function createDefaultMap(row: number, column: number, playerNum: number): MapFileData {
  const map: MapFileData = {
    version: 1,
    title: '新地图',
    description: '',
    author: 'Unknown',
    timestamp: nowTimestamp(),
    row,
    column,
    random_spawn: false,
    cylindrical_map: false,
    fog_mode: false,
    online_time_settings: { total_time: 600, round_time: 60, time_bonus: 0 },
    tags: [],
    player_num: playerNum,
    player_list: [],
    battlefield: [],
  };
  for (let i = 0; i < playerNum; i += 1) {
    map.player_list.push({ name: `玩家${i + 1}`, team: i + 1, computer: 255, seat: i + 1, flag: i + 1 });
  }
  const total = row * column;
  for (let i = 0; i < total; i += 1) map.battlefield.push(newEmptyTile());
  return map;
}

/** battlefield → 二维 grid[r][c]（grid[0] = 底行） */
export function toGrid(map: MapFileData): BattlefieldTile[][] {
  const grid: BattlefieldTile[][] = [];
  for (let r = 0; r < map.row; r += 1) {
    grid.push(map.battlefield.slice(r * map.column, (r + 1) * map.column));
  }
  return grid;
}

export function fromGrid(grid: BattlefieldTile[][], row: number, column: number): BattlefieldTile[] {
  const flat: BattlefieldTile[] = [];
  for (let r = 0; r < row; r += 1) for (let c = 0; c < column; c += 1) flat.push(grid[r][c]);
  return flat;
}

/** 四边扩缩行列。delta {top,bottom,left,right}，正=增，负=减（受 64 限制） */
export function resizeMap(
  map: MapFileData,
  delta: { top?: number; bottom?: number; left?: number; right?: number },
): void {
  let { top = 0, bottom = 0, left = 0, right = 0 } = delta;
  const grid = toGrid(map);
  const rowCap = 64;
  const colCap = 64;
  while (bottom > 0 && grid.length < rowCap) {
    grid.unshift(Array.from({ length: map.column }, () => newEmptyTile()));
    bottom -= 1;
  }
  while (bottom < 0 && grid.length > 1) {
    grid.shift();
    bottom += 1;
  }
  while (top > 0 && grid.length < rowCap) {
    grid.push(Array.from({ length: map.column }, () => newEmptyTile()));
    top -= 1;
  }
  while (top < 0 && grid.length > 1) {
    grid.pop();
    top += 1;
  }
  while (left > 0 && grid[0].length < colCap) {
    grid.forEach((row) => row.unshift(newEmptyTile()));
    left -= 1;
  }
  while (left < 0 && grid[0].length > 1) {
    grid.forEach((row) => row.shift());
    left += 1;
  }
  while (right > 0 && grid[0].length < colCap) {
    grid.forEach((row) => row.push(newEmptyTile()));
    right -= 1;
  }
  while (right < 0 && grid[0].length > 1) {
    grid.forEach((row) => row.pop());
    right += 1;
  }
  map.row = grid.length;
  map.column = grid[0].length;
  map.battlefield = fromGrid(grid, map.row, map.column);
}

/** 删除势力：该 seat 格归无主清兵；更高 seat 整体 -1；player_list 同步 */
export function removePlayer(map: MapFileData, seat: number): void {
  const idx = map.player_list.findIndex((p) => p.seat === seat);
  if (idx < 0) return;
  map.player_list.splice(idx, 1);
  for (const t of map.battlefield) {
    if (t[1] === seat) {
      t[1] = TILE_OWNER.EMPTY;
      t[2] = 0;
    } else if (t[1] > seat && t[1] <= 127) {
      t[1] -= 1;
    }
  }
  for (const p of map.player_list) if (p.seat > seat) p.seat -= 1;
  map.player_num = map.player_list.length;
}

/** 新增势力：分配最小可用 seat 与最小可用 flag */
export function addPlayer(map: MapFileData): MapPlayer {
  const seats = new Set(map.player_list.map((p) => p.seat));
  let seat = 1;
  while (seats.has(seat)) seat += 1;
  const flags = new Set(map.player_list.map((p) => p.flag));
  let flag = 1;
  while (flags.has(flag)) flag += 1;
  const player: MapPlayer = { name: `玩家${seat}`, team: seat, computer: 255, seat, flag };
  map.player_list.push(player);
  map.player_num = map.player_list.length;
  return player;
}

/** 调整势力座次：把 seat=fromSeat 移到 toSeat，中间势力顺移，战场归属同步重映射 */
export function movePlayerSeat(map: MapFileData, fromSeat: number, toSeat: number): void {
  const n = map.player_list.length;
  if (n < 2) return;
  const target = Math.max(1, Math.min(n, toSeat));
  if (fromSeat === target) return;
  const moved = map.player_list.find((p) => p.seat === fromSeat);
  if (!moved) return;
  const dir = fromSeat < target ? 1 : -1;
  for (const p of map.player_list) {
    if (p.seat === fromSeat) continue;
    if (dir === 1 && p.seat > fromSeat && p.seat <= target) p.seat -= 1;
    else if (dir === -1 && p.seat < fromSeat && p.seat >= target) p.seat += 1;
  }
  moved.seat = target;
  for (const tile of map.battlefield) {
    const o = tile[1];
    if (o < 1 || o > 127) continue;
    let ns = o;
    if (o === fromSeat) ns = target;
    else if (dir === 1 && o > fromSeat && o <= target) ns = o - 1;
    else if (dir === -1 && o < fromSeat && o >= target) ns = o + 1;
    if (ns !== o) tile[1] = ns;
  }
}

/** 序列化（剔除 id 字段——地图文件内不含 id；terrain_defs 是运行时数据） */
export function serialize(map: MapFileData): MapFileData {
  const copy = JSON.parse(JSON.stringify(map)) as MapFileData & { terrain_defs?: unknown };
  delete copy.id;
  delete copy.terrain_defs;
  return copy;
}

/** 深拷贝，供撤销栈使用 */
export function cloneMap(map: MapFileData): MapFileData {
  return JSON.parse(JSON.stringify(map)) as MapFileData;
}
