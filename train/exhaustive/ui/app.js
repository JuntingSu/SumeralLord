'use strict';

// 标注工作台（无框架）。数据来自 /api/meta 与 /api/items；每 3 秒轮询一次。
const $ = (id) => document.getElementById(id);

const R = 26;
const HEX_W = Math.sqrt(3) * R;
const PAD = 16;
const PAGE_LIMIT = 500;
const POLL_MS = 3000;

const TERRAIN = {
  0: { fill: '#2a3441', city: false }, // 平原
  1: { fill: '#3d3624', city: true }, // 据点
  3: { fill: '#123243', city: false }, // 海洋
  4: { fill: '#353535', city: false }, // 山地
  5: { fill: '#0b0b0b', city: false }, // 虚空
};

const SEAT_COLORS = { 1: '#4a90d9', 2: '#d95c5c' };
const FALLBACK = ['#4a90d9', '#d95c5c', '#a371f7', '#3fb950', '#d29922'];
const COLOR_NAMES = ['蓝方', '红方', '紫方', '绿方', '黄方'];
const LABEL_TEXT = { 1: '优', 2: '劣' };

let META = null;
let ITEMS = [];
let IDX = 0;
let COUNTS = null;
let TOTAL = 0;
let BUSY = false;
/** node → 本会话内刚提交的判定（服务端也已落盘，这里只用于即时 UI） */
const VERDICTS = new Map();

function colorOf(owner, seats) {
  if (SEAT_COLORS[owner]) return SEAT_COLORS[owner];
  const i = seats.indexOf(owner);
  return i >= 0 ? FALLBACK[i % FALLBACK.length] : '#8a8a8a';
}

/** 与棋盘同色的称呼（只用于 title/aria-label，不显示 seat 编号） */
function colorNameOf(owner, seats) {
  const i = owner === 1 ? 0 : owner === 2 ? 1 : seats.indexOf(owner);
  return i >= 0 ? COLOR_NAMES[i % COLOR_NAMES.length] : '中立';
}

function hexPoints(cx, cy, r) {
  const pts = [];
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 180) * (60 * i - 30);
    pts.push(`${(cx + r * Math.cos(a)).toFixed(2)},${(cy + r * Math.sin(a)).toFixed(2)}`);
  }
  return pts.join(' ');
}

function renderBoard(item) {
  const b = item.board;
  const seats = Object.keys(b.points).map(Number);
  const rows = b.rows;
  const cols = b.columns;
  const width = PAD * 2 + cols * HEX_W + HEX_W / 2;
  const height = PAD * 2 + (rows - 1) * 1.5 * R + 2 * R;
  const byTile = new Map(b.soldiers.map((s) => [s.tile, s]));
  const parts = [];

  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const i = row * cols + col;
      const cx = PAD + HEX_W / 2 + col * HEX_W + (row % 2 ? HEX_W / 2 : 0);
      const cy = PAD + R + (rows - 1 - row) * 1.5 * R;
      const terr = TERRAIN[b.terrain[i]] ?? TERRAIN[0];
      parts.push(
        `<polygon points="${hexPoints(cx, cy, R - 0.7)}" fill="${terr.fill}" stroke="${
          terr.city ? '#d4a72c' : '#10141a'
        }" stroke-width="${terr.city ? 2 : 1.2}"/>`,
      );
      const s = byTile.get(i);
      if (!s) continue;
      const c = colorOf(s.owner, seats);
      const dash = s.linked ? '' : ' stroke-dasharray="4 3"';
      const op = s.linked ? 0.95 : 0.38;
      parts.push(
        `<polygon points="${hexPoints(cx, cy, (R - 0.7) * 0.8)}" fill="${c}" fill-opacity="${op}" stroke="${c}" stroke-width="1.6"${dash}/>`,
      );
      const fs = String(s.strength).length >= 3 ? R * 0.6 : R * 0.8;
      parts.push(
        `<text x="${cx}" y="${cy}" text-anchor="middle" dominant-baseline="central" font-size="${fs}" font-weight="700" fill="#fff" stroke="#000" stroke-width="0.8" paint-order="stroke">${s.strength}</text>`,
      );
    }
  }

  const svg = $('board');
  svg.setAttribute('viewBox', `0 0 ${width.toFixed(1)} ${height.toFixed(1)}`);
  svg.innerHTML = parts.join('');
}

function strengthOf(board, seat) {
  let sum = 0;
  for (const s of board.soldiers) if (s.owner === seat) sum += s.strength;
  return sum;
}

function renderSeats(item) {
  const b = item.board;
  const seats = Object.keys(b.points).map(Number).sort((a, b) => a - b);
  const mover = b.mover;
  const html = seats
    .map((seat) => {
      const str = strengthOf(b, seat);
      const pts = b.points[seat] ?? 0;
      const isMover = seat === mover;
      const role = isMover ? '刚行动' : seat === b.currentSeat ? '待行动' : '';
      const color = colorOf(seat, seats);
      const name = colorNameOf(seat, seats);
      return `<div class="seat-card${isMover ? ' is-mover' : ''}">
        <div class="seat-badge" style="background:${color}" title="${name}" aria-label="${name}"></div>
        <div class="seat-nums">
          <div><b>${str}</b><small>兵力</small></div>
          <div><b>${pts}</b><small>可支配点数</small></div>
        </div>
        <div class="seat-role${isMover ? ' mover' : ''}">${role}</div>
      </div>`;
    })
    .join('');
  $('seats').innerHTML = html;
}

function renderPrompt(item) {
  const b = item.board;
  const phase = b.phase === 'ADD_POINT' ? '加点阶段' : '行动阶段';
  const seats = Object.keys(b.points).map(Number).sort((a, z) => a - z);
  const color = colorOf(b.mover, seats);
  const name = colorNameOf(b.mover, seats);
  $('prompt').innerHTML =
    `<span class="chip" style="--c:${color}" title="${name}" aria-label="${name}"></span>` +
    ` 的回合操作结束时的局面` +
    `<span class="muted" style="font-weight:400"> · node ${item.node} · 第 ${item.turn} 回合 · ${phase}</span>`;
}

function renderVerdict(item) {
  const el = $('verdict');
  const local = VERDICTS.get(item.node);
  const pending = item.status === 'pending';

  if (pending && !local) {
    el.className = 'verdict muted';
    el.textContent = '未标注';
  } else if (local === '无法评价' || item.status === 'unable') {
    el.className = 'verdict unable';
    el.textContent = '无法评价（该局面已废弃）';
  } else if (item.status === 'closed') {
    el.className = 'verdict closed';
    el.textContent = '已关闭';
  } else {
    const text = local && local !== '无法评价' ? local : LABEL_TEXT[item.label] ?? '—';
    el.className = `verdict ${text === '优' ? 'good' : 'bad'}`;
    el.textContent = `已标注：${text}`;
  }
}

function renderProgress() {
  const pending = COUNTS ? COUNTS.pending : ITEMS.filter((i) => i.status === 'pending').length;
  const total = COUNTS ? COUNTS.total : ITEMS.length;
  const decided = COUNTS ? COUNTS.total - COUNTS.pending : 0;
  const loaded = ITEMS.length;
  $('progress').textContent =
    `${pending} 待标注 · 已标注 ${decided} · 共 ${total}` + (loaded !== pending ? ` · 已加载 ${loaded}` : '');
  $('pos').textContent = ITEMS.length ? `${IDX + 1} / ${ITEMS.length}` : '—';
}

function renderNav() {
  const has = ITEMS.length > 0;
  $('btn-prev').disabled = !has || IDX <= 0;
  $('btn-next').disabled = !has || IDX >= ITEMS.length - 1;
}

function render() {
  const item = ITEMS[IDX];
  const empty = !item;
  $('empty').hidden = !empty;
  $('board').style.display = empty ? 'none' : '';

  if (item) {
    renderPrompt(item);
    renderBoard(item);
    renderSeats(item);
    renderVerdict(item);
  } else {
    $('prompt').textContent = '—';
    $('seats').innerHTML = '';
    $('verdict').textContent = '';
  }

  const pending = !!item && item.status === 'pending';
  $('btn-good').disabled = !pending || BUSY;
  $('btn-bad').disabled = !pending || BUSY;
  $('btn-unable').disabled = !pending || BUSY;
  renderNav();
  renderProgress();
}

function advanceToPending() {
  for (let step = 1; step <= ITEMS.length; step++) {
    const j = (IDX + step) % ITEMS.length;
    if (ITEMS[j].status === 'pending') {
      IDX = j;
      return;
    }
  }
}

async function submit(verdict) {
  const item = ITEMS[IDX];
  if (!item || item.status !== 'pending' || BUSY) return;

  BUSY = true;
  render();

  try {
    const res = await fetch('/api/label', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ node: item.node, verdict }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      $('verdict').className = 'verdict bad';
      $('verdict').textContent = body.error ?? '提交失败';
      BUSY = false;
      render();
      return;
    }
    item.status = verdict === '无法评价' ? 'unable' : 'labeled';
    item.label = verdict === '无法评价' ? null : verdict === '优' ? 1 : 2;
    VERDICTS.set(item.node, verdict);
    if (COUNTS) {
      COUNTS.pending = Math.max(0, COUNTS.pending - 1);
      if (verdict === '无法评价') COUNTS.unable++;
      else COUNTS.labeled++;
    }
    advanceToPending();
  } catch (err) {
    $('verdict').className = 'verdict bad';
    $('verdict').textContent = `提交异常：${err.message ?? err}`;
  } finally {
    BUSY = false;
    render();
    void pull();
  }
}

function move(delta) {
  if (!ITEMS.length) return;
  IDX = Math.max(0, Math.min(ITEMS.length - 1, IDX + delta));
  render();
}

/** 拉取待标注页；保持当前节点不变（若它仍在列表里） */
async function pull() {
  if (BUSY) return;
  try {
    const data = await fetch(`/api/items?limit=${PAGE_LIMIT}`).then((r) => r.json());
    if (data.error) {
      $('meta').textContent = `run ${META?.run ?? '?'} · ${data.error}`;
    }
    COUNTS = data.counts ?? null;
    TOTAL = typeof data.total === 'number' ? data.total : 0;
    const prevNode = ITEMS[IDX]?.node;
    const next = Array.isArray(data.items) ? data.items : [];
    ITEMS = next;
    const found = prevNode === undefined ? -1 : ITEMS.findIndex((x) => x.node === prevNode);
    if (found >= 0) IDX = found;
    else {
      IDX = Math.min(IDX, Math.max(0, ITEMS.length - 1));
      advanceToPending();
    }
    render();
  } catch {
    // 轮询失败静默，下一次再试
  }
}

async function boot() {
  try {
    META = await fetch('/api/meta').then((r) => r.json());
    const tail = META.error ? ` · ${META.error}` : '';
    $('meta').textContent = `run ${META.run} · ${META.map.rows}×${META.map.columns}${tail}`;
    await pull();
    window.setInterval(() => void pull(), POLL_MS);
  } catch (err) {
    $('meta').textContent = `加载失败：${err.message ?? err}`;
  }
}

$('btn-good').addEventListener('click', () => submit('优'));
$('btn-bad').addEventListener('click', () => submit('劣'));
$('btn-unable').addEventListener('click', () => submit('无法评价'));
$('btn-prev').addEventListener('click', () => move(-1));
$('btn-next').addEventListener('click', () => move(1));

window.addEventListener('keydown', (e) => {
  if (e.repeat) return;
  if (e.key === '1') submit('优');
  else if (e.key === '2') submit('劣');
  else if (e.key === '3') submit('无法评价');
  else if (e.key === 'ArrowLeft') {
    e.preventDefault();
    move(-1);
  } else if (e.key === 'ArrowRight') {
    e.preventDefault();
    move(1);
  }
});

void boot();
