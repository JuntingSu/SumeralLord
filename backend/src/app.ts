import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import { openDb } from './db/client.js';
import { TicketService } from './auth/ticket.js';
import { BotSessionService } from './ws/botSession.js';
import { AiBotManager } from './ai-bot/manager.js';
import { MapCatalog } from './maps/catalog.js';
import { UserMapStore } from './maps/userMaps.js';
import { config } from './config.js';
import { RoomManager } from './room/manager.js';
import { GameManager } from './game/manager.js';
import { WsGateway } from './ws/gateway.js';
import { users } from './db/schema.js';
import { eq } from 'drizzle-orm';
import { authRoutes } from './api/auth.js';
import { roomRoutes } from './api/rooms.js';
import { mapRoutes } from './api/maps.js';
import { pveRoutes } from './api/pve.js';
import { gameRoutes } from './api/game.js';
import { userRoutes } from './api/users.js';
import { leaderboardRoutes } from './api/leaderboard.js';
import { demoRoutes } from './api/demo.js';
import { userMapRoutes } from './api/userMaps.js';
import { assetRoutes } from './api/assets.js';
import { AssetStore } from './assets/store.js';
import { ok } from './utils/respond.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface BuildAppOptions {
  dbPath?: string;
  logger?: boolean;
  ticketTtlMs?: number;
  staticRoot?: string;
  /** 个人皮肤目录（默认 staticRoot/skin）；测试可指向临时目录，避免并发写同一路径 */
  skinDir?: string;
  /** 个人作品地图目录（默认 staticRoot/user-maps） */
  userMapsDir?: string;
  /** 素材贴图目录（默认 staticRoot/assets；测试可指向临时目录） */
  assetsDir?: string;
  /** 个人作品数量上限（默认 200；测试可注入小值） */
  userMapMaxPerUser?: number;
  authRate?: { registerPerMin?: number; loginPerMin?: number };
  roomOpts?: { idleMs?: number; sweepIntervalMs?: number; gameHardCapMs?: number; gameOverRetainMs?: number };
  mapsReloadMs?: number;
  /** PVE 地图目录自动重扫间隔（测试可注入；默认 config.pveMapsReloadMs） */
  pveMapsReloadMs?: number;
  /** PVE 普通 AI 权重文件路径（测试可注入；默认 config.aiWeightsPath） */
  pveWeightsPath?: string;
  /** PVE 存档大小上限（测试可注入；默认 config.pveSaveMaxBytes） */
  pveSaveMaxBytes?: number;
  /** AI 子进程管理配置（测试可注入 enabled:false / bootDir / onOutput） */
  aiBotOpts?: import('./ai-bot/manager.js').AiBotManagerOptions;
  /** WS 网关心跳节奏（测试可注入短间隔） */
  gatewayOpts?: import('./ws/gateway.js').WsGatewayOptions;
}

export async function buildApp(opts: BuildAppOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({ logger: opts.logger ?? true });
  const { db, sqlite } = openDb(opts.dbPath);
  const tickets = new TicketService(opts.ticketTtlMs);
  const botSessions = new BotSessionService();
  const maps = new MapCatalog();
  const pveMaps = new MapCatalog({ quiet: true });
  const games = new GameManager(undefined, db);
  const aiBots = new AiBotManager(botSessions, opts.aiBotOpts);
  // 房间状态事件 → WS 网关广播（网关在下方创建后开始生效）
  let gatewayRef: WsGateway | null = null;
  const rooms = new RoomManager({
    ...opts.roomOpts,
    onEvent: (event) => gatewayRef?.publish(event),
    // 房间玩家列表战绩（积分/胜场/对局数）：序列化时实时读库，保证对局结算后即时刷新
    statsOf: (userId) => {
      const row = db.select().from(users).where(eq(users.id, userId)).get();
      return row ? { score: row.score, wins: row.wins, matches: row.matches } : { score: 0, wins: 0, matches: 0 };
    },
  });
  app.decorate('db', db);
  app.decorate('tickets', tickets);
  app.decorate('botSessions', botSessions);
  app.decorate('aiBots', aiBots);
  app.decorate('rooms', rooms);
  app.decorate('maps', maps);
  app.decorate('pveMaps', pveMaps);
  app.decorate('games', games);

  await app.register(cors, { origin: true });

  const staticRoot = opts.staticRoot ?? path.join(__dirname, '../static');
  app.decorate('mapsDir', path.join(staticRoot, 'maps'));
  app.decorate('mapsUncensoredDir', path.join(staticRoot, 'maps-uncensored'));
  app.decorate('skinDir', opts.skinDir ?? path.join(staticRoot, 'skin'));
  app.decorate('pveMapsDir', path.join(staticRoot, 'pve_maps'));
  /** 演示回放目录（backend/static/demo；本地生成，不入库） */
  app.decorate('demoDir', path.join(staticRoot, 'demo'));
  app.decorate('pveWeightsPath', opts.pveWeightsPath ?? config.aiWeightsPath);
  app.decorate('pveSaveMaxBytes', opts.pveSaveMaxBytes ?? config.pveSaveMaxBytes);
  app.decorate('pveMapsReloadMs', opts.pveMapsReloadMs ?? config.pveMapsReloadMs);
  // 个人作品：文件与索引分离；草稿不允许通过 /static 直接访问，只能走鉴权 API。
  const userMapsDir = opts.userMapsDir ?? path.join(staticRoot, 'user-maps');
  const userMaps = new UserMapStore({
    db,
    dir: userMapsDir,
    maxPerUser: opts.userMapMaxPerUser,
  });
  app.decorate('userMapsDir', userMapsDir);
  app.decorate('userMaps', userMaps);
  // 素材库：贴图放 static/assets/<assetId>/v<version>.png，由 /static/** 直接托管。
  const assetsDir = opts.assetsDir ?? path.join(staticRoot, 'assets');
  const assetStore = new AssetStore({ db, dir: assetsDir });
  app.decorate('assetsDir', assetsDir);
  app.decorate('assets', assetStore);
  app.addHook('onRequest', async (request, reply) => {
    if (request.url.startsWith('/static/user-maps/')) {
      return reply.status(404).send({ success: false, code: 'MAP_NOT_FOUND', message: '地图不存在' });
    }
  });
  // PVE 地图目录懒加载：首次 /api/pve/maps 或 /random 时才扫描（避免 buildApp/测试解析上千张图）
  pveMaps.setDir(path.join(staticRoot, 'pve_maps'));
  if (existsSync(staticRoot)) {
    await app.register(fastifyStatic, { root: staticRoot, prefix: '/static/' });
    maps.loadFromDir(path.join(staticRoot, 'maps'));
    maps.startAutoReload(opts.mapsReloadMs ?? config.mapsReloadMs);
  }

  // 独立地图编辑器（repo 根目录 mapeditor/）：作为主程序子页面托管，
  // 使编辑器与主程序同源（同端口），可从大厅直接进入。
  // 二次注册需 decorateReply:false，避免 sendFile 装饰器重复声明。
  const mapeditorRoot = path.join(__dirname, '../../mapeditor');
  if (existsSync(mapeditorRoot)) {
    await app.register(fastifyStatic, { root: mapeditorRoot, prefix: '/mapeditor/', decorateReply: false });
  }

  app.get('/api/health', async (_request, reply) => ok(reply, { status: 'ok' }));

  await app.register(authRoutes, {
    registerPerMin: opts.authRate?.registerPerMin,
    loginPerMin: opts.authRate?.loginPerMin,
  });
  await app.register(roomRoutes);
  await app.register(mapRoutes);
  await app.register(pveRoutes);
  await app.register(gameRoutes);
  await app.register(userRoutes);
  await app.register(leaderboardRoutes);
  await app.register(demoRoutes);
  await app.register(userMapRoutes);
  await app.register(assetRoutes);

  gatewayRef = new WsGateway(app, rooms, games, tickets, botSessions, aiBots, app.log, opts.gatewayOpts);

  app.addHook('onClose', async () => {
    gatewayRef?.close();
    aiBots.dispose();
    botSessions.dispose();
    tickets.dispose();
    rooms.dispose();
    games.dispose();
    maps.dispose();
    pveMaps.dispose();
    sqlite.close();
  });

  return app;
}
