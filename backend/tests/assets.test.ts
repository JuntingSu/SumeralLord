// 素材库 API 测试：创建/版本/发布/社区口径/订阅/引用值/校验/权限。
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import {
  ASSET_SCHEMA_VERSION,
  TERRAIN_RULES_V4_VERSION,
  TRIGGER_COMBO_SCHEMA_VERSION,
  standardReachOffsets,
} from '@dl/shared';
import { buildApp } from '../src/app.js';
import { assetMapRefs, assetVersions, assets, userMaps, users } from '../src/db/schema.js';
import { eq } from 'drizzle-orm';

let app: FastifyInstance;
let dir: string;

/** 地形规则里的 tile 参数：当前坐标 + 轴向偏移（dqr 省略 type，与规范化一致）。 */
const selfOffset = (q: number, r: number) => ({
  kind: 'value',
  node: {
    op: 'relative_tile',
    params: {
      anchor: { kind: 'value', node: { op: 'self_tile', params: {} } },
      dqr: { kind: 'literal', value: { q, r } },
    },
  },
});

/** 构造最小合法 PNG（签名 + IHDR 宽高；解码器只校验这两处） */
function fakePng(w = 192, h = 216): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(25);
  ihdr.writeUInt32BE(13, 0);
  ihdr.write('IHDR', 4, 'ascii');
  ihdr.writeUInt32BE(w, 8);
  ihdr.writeUInt32BE(h, 12);
  return Buffer.concat([sig, ihdr]);
}

const pngDataUrl = (buf: Buffer) => `data:image/png;base64,${buf.toString('base64')}`;

function logic(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema_version: ASSET_SCHEMA_VERSION,
    connectivity: 'NORMAL',
    is_stronghold: false,
    counter: 1,
    inactivity: { enter: 'ocean', contact: null },
    like: null,
    reach_in: standardReachOffsets(),
    reach_out: standardReachOffsets(),
    style: { color: '#4a5d3a', transparent: false },
    rule_schema_version: TERRAIN_RULES_V4_VERSION,
    rules: [],
    ...overrides,
  };
}

function assetPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: '沼泽',
    tags: ['地形', 'PVE'],
    logic: logic(),
    texture: pngDataUrl(fakePng()),
    ...overrides,
  };
}

function mapPayload(title: string): Record<string, unknown> {
  return {
    version: 1,
    title,
    description: 'desc',
    author: '原作者',
    timestamp: '2026-01-01 00:00:00.0',
    row: 2,
    column: 2,
    random_spawn: false,
    cylindrical_map: false,
    fog_mode: false,
    online_time_settings: { total_time: 600, round_time: 60, time_bonus: 0 },
    tags: ['2人', '测试'],
    player_num: 2,
    player_list: [
      { name: '红方', team: 1, computer: 255, seat: 1, flag: 1 },
      { name: '蓝方', team: 2, computer: 255, seat: 2, flag: 2 },
    ],
    battlefield: [
      [0, 1, 1],
      [0, 128, 0],
      [0, 2, 1],
      [0, 128, 0],
    ],
  };
}

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'dl-assets-'));
  app = await buildApp({
    dbPath: path.join(dir, 'test.db'),
    logger: false,
    staticRoot: path.join(dir, 'static'),
  });
});

afterEach(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

async function registerAndLogin(username: string): Promise<{ token: string; userId: number }> {
  await app.inject({
    method: 'POST',
    url: '/api/auth/register',
    payload: { username, password: 'password123' },
  });
  const login = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { username, password: 'password123' },
  });
  const data = login.json().data;
  return { token: data.token as string, userId: data.user.id as number };
}

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

async function createAsset(token: string, payload = assetPayload()): Promise<Record<string, unknown>> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/assets',
    headers: auth(token),
    payload,
  });
  expect(res.statusCode).toBe(200);
  return res.json().data as Record<string, unknown>;
}

async function listAssets(query: string, token?: string): Promise<Record<string, unknown>> {
  const res = await app.inject({
    method: 'GET',
    url: `/api/assets${query}`,
    headers: token ? auth(token) : {},
  });
  expect(res.statusCode).toBe(200);
  return res.json().data as Record<string, unknown>;
}

describe('地形 id 与作者动态', () => {
  it('可手动指定 terrain_ 前缀 id；重复与超长拒绝', async () => {
    const alice = await registerAndLogin('alice');
    const customId = 'terrain_custom_id_1234';
    const data = await createAsset(alice.token, assetPayload({ id: customId }));
    expect(data.id).toBe(customId);
    expect(String(data.iconUrl)).toBe(`/static/assets/${customId}/v1.png`);
    const file = await app.inject({ method: 'GET', url: String(data.iconUrl) });
    expect(file.statusCode).toBe(200);

    const duplicate = await app.inject({
      method: 'POST',
      url: '/api/assets',
      headers: auth(alice.token),
      payload: assetPayload({ id: customId }),
    });
    expect(duplicate.statusCode).toBe(409);

    const tooLong = await app.inject({
      method: 'POST',
      url: '/api/assets',
      headers: auth(alice.token),
      payload: assetPayload({ id: `terrain_${'a'.repeat(25)}` }),
    });
    expect(tooLong.statusCode).toBe(400);

    const legacyPrefix = await app.inject({
      method: 'POST',
      url: '/api/assets',
      headers: auth(alice.token),
      payload: assetPayload({ id: 't_custom123' }),
    });
    expect(legacyPrefix.statusCode).toBe(400);
  });

  it('未发布可改 id；发布后拒绝', async () => {
    const alice = await registerAndLogin('alice');
    const data = await createAsset(alice.token, assetPayload({ id: 'terrain_rename_me' }));
    const nextId = 'terrain_renamed_ok';
    const renamed = await app.inject({
      method: 'POST',
      url: `/api/assets/${data.id}/rename`,
      headers: auth(alice.token),
      payload: { id: nextId },
    });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json().data.id).toBe(nextId);
    const file = await app.inject({
      method: 'GET',
      url: `/static/assets/${nextId}/v1.png`,
    });
    expect(file.statusCode).toBe(200);
    const oldDetail = await app.inject({
      method: 'GET',
      url: `/api/assets/${data.id}`,
      headers: auth(alice.token),
    });
    expect(oldDetail.statusCode).toBe(404);

    const published = await app.inject({
      method: 'POST',
      url: `/api/assets/${nextId}/publish`,
      headers: auth(alice.token),
    });
    expect(published.statusCode).toBe(200);
    const rejected = await app.inject({
      method: 'POST',
      url: `/api/assets/${nextId}/rename`,
      headers: auth(alice.token),
      payload: { id: 'terrain_after_publish' },
    });
    expect(rejected.statusCode).toBe(409);
  });

  it('作者跟随当前用户名（详情与列表）', async () => {
    const alice = await registerAndLogin('alice');
    const data = await createAsset(alice.token);
    app.db
      .update(users)
      .set({ username: 'alice_renamed' })
      .where(eq(users.id, alice.userId))
      .run();
    const detail = await app.inject({
      method: 'GET',
      url: `/api/assets/${data.id}`,
      headers: auth(alice.token),
    });
    expect(detail.json().data.author).toBe('alice_renamed');
    const list = await listAssets('?scope=mine', alice.token);
    const items = list.assetList as Array<Record<string, unknown>>;
    expect(items.find((item) => item.id === data.id)?.author).toBe('alice_renamed');
  });
});

describe('素材创建与读取', () => {
  it('创建地形素材：v1 未发布，作者快照正确，贴图可访问', async () => {
    const alice = await registerAndLogin('alice');
    const data = await createAsset(alice.token);
    expect(data.kind).toBe('terrain');
    expect(data.ownerId).toBe(alice.userId);
    expect(data.name).toBe('沼泽');
    expect(data.author).toBe('alice');
    expect(data.version).toBe(1);
    expect(data.published).toBe(false);
    expect(data.hasPublished).toBe(false);
    expect(data.latestPublishedVersion).toBeNull();
    expect(data.referenceCount).toBe(0);
    expect(data.subscribed).toBe(false);
    expect(String(data.iconUrl)).toMatch(/^\/static\/assets\/terrain_[a-z0-9]{8}\/v1\.png$/);

    const file = await app.inject({ method: 'GET', url: String(data.iconUrl) });
    expect(file.statusCode).toBe(200);
    expect(file.rawPayload.subarray(0, 8)).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );
  });

  it('无贴图也能保存草稿，但不能发布', async () => {
    const alice = await registerAndLogin('alice');
    const data = await createAsset(alice.token, assetPayload({ texture: null }));
    expect(data.iconUrl).toBeNull();

    const publish = await app.inject({
      method: 'POST',
      url: `/api/assets/${data.id}/publish`,
      headers: auth(alice.token),
    });
    expect(publish.statusCode).toBe(400);
    expect(publish.json().code).toBe('INVALID_PARAMS');
  });

  it('详情：owner 看当前未发布版本；其他人 404', async () => {
    const alice = await registerAndLogin('alice');
    const bob = await registerAndLogin('bob');
    const data = await createAsset(alice.token);

    const owner = await app.inject({
      method: 'GET',
      url: `/api/assets/${data.id}`,
      headers: auth(alice.token),
    });
    expect(owner.statusCode).toBe(200);
    expect(owner.json().data.version).toBe(1);

    const other = await app.inject({
      method: 'GET',
      url: `/api/assets/${data.id}`,
      headers: auth(bob.token),
    });
    expect(other.statusCode).toBe(404);
  });
});

describe('列表与筛选', () => {
  it('我的素材包含未发布；按名称/tag 搜索；kind 筛选；分页', async () => {
    const alice = await registerAndLogin('alice');
    await createAsset(alice.token, assetPayload({ name: '沼泽', tags: ['毒'] }));
    await createAsset(alice.token, assetPayload({ name: '要塞', tags: ['防御'] }));

    const all = await listAssets('?scope=mine', alice.token);
    expect(all.total).toBe(2);

    const searchName = await listAssets(`?scope=mine&search=${encodeURIComponent('沼泽')}`, alice.token);
    expect(searchName.total).toBe(1);
    expect((searchName.assetList as Array<{ name: string }>)[0].name).toBe('沼泽');

    const searchTag = await listAssets(`?scope=mine&search=${encodeURIComponent('防御')}`, alice.token);
    expect(searchTag.total).toBe(1);

    const noCombo = await listAssets('?scope=mine&kind=trigger_combo', alice.token);
    expect(noCombo.total).toBe(0);

    const page = await listAssets('?scope=mine&pageSize=1', alice.token);
    expect(page.total).toBe(2);
    expect((page.assetList as unknown[]).length).toBe(1);
  });

  it('未登录不能读取我的/订阅列表', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/assets?scope=mine' });
    expect(res.statusCode).toBe(401);
  });
});

describe('发布与社区口径', () => {
  it('发布后进入社区；取消发布后社区回退到 404', async () => {
    const alice = await registerAndLogin('alice');
    const data = await createAsset(alice.token);
    const id = String(data.id);

    const publish = await app.inject({
      method: 'POST',
      url: `/api/assets/${id}/publish`,
      headers: auth(alice.token),
    });
    expect(publish.statusCode).toBe(200);
    expect(publish.json().data.published).toBe(true);

    const community = await listAssets('?scope=community');
    expect(community.total).toBe(1);

    const anonymousDetail = await app.inject({ method: 'GET', url: `/api/assets/${id}` });
    expect(anonymousDetail.statusCode).toBe(200);

    const unpublish = await app.inject({
      method: 'POST',
      url: `/api/assets/${id}/unpublish`,
      headers: auth(alice.token),
    });
    expect(unpublish.statusCode).toBe(200);
    expect((await listAssets('?scope=community')).total).toBe(0);
    expect((await app.inject({ method: 'GET', url: `/api/assets/${id}` })).statusCode).toBe(404);
  });

  it('新版本自动未发布；社区展示最新已发布版本；发布后切换', async () => {
    const alice = await registerAndLogin('alice');
    const v1 = await createAsset(alice.token, assetPayload({ name: '沼泽 v1' }));
    const id = String(v1.id);
    await app.inject({
      method: 'POST',
      url: `/api/assets/${id}/publish`,
      headers: auth(alice.token),
    });

    const versionRes = await app.inject({
      method: 'POST',
      url: `/api/assets/${id}/versions`,
      headers: auth(alice.token),
      payload: assetPayload({ name: '沼泽 v2', texture: undefined }),
    });
    expect(versionRes.statusCode).toBe(200);
    const v2 = versionRes.json().data;
    expect(v2.version).toBe(2);
    expect(v2.published).toBe(false);
    expect(v2.latestPublishedVersion).toBe(1);
    expect(String(v2.iconUrl)).toMatch(/\/v2\.png$/);

    // 社区仍展示 v1（最新已发布）
    const community = await listAssets('?scope=community');
    expect((community.assetList as Array<{ version: number; name: string }>)[0].version).toBe(1);
    expect((community.assetList as Array<{ version: number; name: string }>)[0].name).toBe('沼泽 v1');

    // owner 看当前 v2
    const owner = await app.inject({
      method: 'GET',
      url: `/api/assets/${id}`,
      headers: auth(alice.token),
    });
    expect(owner.json().data.version).toBe(2);
    expect(owner.json().data.versions.map((v: { version: number }) => v.version)).toEqual([2, 1]);

    // 发布 v2 → 社区切到 v2
    await app.inject({
      method: 'POST',
      url: `/api/assets/${id}/publish`,
      headers: auth(alice.token),
    });
    const community2 = await listAssets('?scope=community');
    expect((community2.assetList as Array<{ version: number }>)[0].version).toBe(2);
  });

  it('新版本省略 texture 时继承上一版贴图；显式 null 则不继承', async () => {
    const alice = await registerAndLogin('alice');
    const v1 = await createAsset(alice.token);
    const id = String(v1.id);

    const v2Res = await app.inject({
      method: 'POST',
      url: `/api/assets/${id}/versions`,
      headers: auth(alice.token),
      payload: assetPayload({ texture: undefined }),
    });
    expect(v2Res.statusCode).toBe(200);
    const v2 = v2Res.json().data;
    expect(String(v2.iconUrl)).toMatch(/\/v2\.png$/);
    expect((await app.inject({ method: 'GET', url: String(v2.iconUrl) })).statusCode).toBe(200);

    const v3Res = await app.inject({
      method: 'POST',
      url: `/api/assets/${id}/versions`,
      headers: auth(alice.token),
      payload: assetPayload({ texture: null }),
    });
    expect(v3Res.statusCode).toBe(200);
    expect(v3Res.json().data.iconUrl).toBeNull();
  });
});

describe('订阅', () => {
  it('不能订阅自己的素材', async () => {
    const alice = await registerAndLogin('alice');
    const asset = await createAsset(alice.token);
    await app.inject({
      method: 'POST',
      url: `/api/assets/${asset.id as string}/publish`,
      headers: auth(alice.token),
    });
    const res = await app.inject({
      method: 'POST',
      url: `/api/assets/${asset.id as string}/subscribe`,
      headers: auth(alice.token),
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('FORBIDDEN');
  });

  it('只能订阅已发布版本；发布新版本后提示可更新；更新/取消订阅', async () => {
    const alice = await registerAndLogin('alice');
    const bob = await registerAndLogin('bob');
    const v1 = await createAsset(alice.token);
    const id = String(v1.id);

    // 未发布不能订阅
    const beforePublish = await app.inject({
      method: 'POST',
      url: `/api/assets/${id}/subscribe`,
      headers: auth(bob.token),
    });
    expect(beforePublish.statusCode).toBe(409);
    expect(beforePublish.json().code).toBe('ASSET_NOT_PUBLISHED');

    await app.inject({
      method: 'POST',
      url: `/api/assets/${id}/publish`,
      headers: auth(alice.token),
    });
    const subscribe = await app.inject({
      method: 'POST',
      url: `/api/assets/${id}/subscribe`,
      headers: auth(bob.token),
    });
    expect(subscribe.statusCode).toBe(200);
    expect(subscribe.json().data.subscribed).toBe(true);
    expect(subscribe.json().data.subscribedVersion).toBe(1);
    expect(subscribe.json().data.hasNewerVersion).toBe(false);

    // 作者保存 v2（未发布）→ 订阅仍 v1，不提示
    await app.inject({
      method: 'POST',
      url: `/api/assets/${id}/versions`,
      headers: auth(alice.token),
      payload: assetPayload({ texture: undefined }),
    });
    const subscribedPending = await listAssets('?scope=subscribed', bob.token);
    expect((subscribedPending.assetList as Array<{ version: number; hasNewerVersion: boolean }>)[0].version).toBe(1);
    expect(
      (subscribedPending.assetList as Array<{ version: number; hasNewerVersion: boolean }>)[0]
        .hasNewerVersion,
    ).toBe(false);

    // 发布 v2 → 提示可更新
    await app.inject({
      method: 'POST',
      url: `/api/assets/${id}/publish`,
      headers: auth(alice.token),
    });
    const subscribedNewer = await listAssets('?scope=subscribed', bob.token);
    const item = (subscribedNewer.assetList as Array<{
      version: number;
      hasNewerVersion: boolean;
      latestPublishedVersion: number;
    }>)[0];
    expect(item.version).toBe(1);
    expect(item.hasNewerVersion).toBe(true);
    expect(item.latestPublishedVersion).toBe(2);

    // 更新订阅到最新已发布版本
    const update = await app.inject({
      method: 'POST',
      url: `/api/assets/${id}/subscribe`,
      headers: auth(bob.token),
    });
    expect(update.json().data.subscribedVersion).toBe(2);
    expect(update.json().data.hasNewerVersion).toBe(false);

    // 取消订阅
    const remove = await app.inject({
      method: 'DELETE',
      url: `/api/assets/${id}/subscribe`,
      headers: auth(bob.token),
    });
    expect(remove.statusCode).toBe(200);
    expect(remove.json().data.subscribed).toBe(false);
    expect((await listAssets('?scope=subscribed', bob.token)).total).toBe(0);
  });
});

describe('权限与引用值', () => {
  it('非 owner 不能新建版本/发布/取消发布', async () => {
    const alice = await registerAndLogin('alice');
    const bob = await registerAndLogin('bob');
    const data = await createAsset(alice.token);
    const id = String(data.id);

    for (const [method, url] of [
      ['POST', `/api/assets/${id}/versions`],
      ['POST', `/api/assets/${id}/publish`],
      ['POST', `/api/assets/${id}/unpublish`],
    ] as const) {
      const res = await app.inject({
        method,
        url,
        headers: auth(bob.token),
        payload: method === 'POST' && url.endsWith('/versions') ? assetPayload() : undefined,
      });
      expect(res.statusCode).toBe(403);
    }
  });

  it('引用值按条目统计，只算已发布地图', async () => {
    const alice = await registerAndLogin('alice');
    const data = await createAsset(alice.token);
    const id = String(data.id);
    const now = Date.now();
    const mapRow = (mapId: string, published: number) => ({
      id: mapId,
      userId: alice.userId,
      fileName: `${mapId}.json`,
      title: mapId,
      author: 'alice',
      description: '',
      tags: '[]',
      playerNum: 2,
      row: 2,
      column: 2,
      hasTriggers: 0,
      published,
      publishedAt: published ? now : null,
      likes: 0,
      createdAt: now,
      updatedAt: now,
    });
    app.db.insert(userMaps).values([mapRow('um_pub0001', 1), mapRow('um_priv001', 0)]).run();
    app.db.insert(assetMapRefs).values([
      { mapId: 'um_pub0001', slot: 64, assetId: id, version: 1 },
      { mapId: 'um_pub0001', slot: 65, assetId: id, version: 1 },
      { mapId: 'um_priv001', slot: 64, assetId: id, version: 1 },
    ]).run();

    const detail = await app.inject({
      method: 'GET',
      url: `/api/assets/${id}`,
      headers: auth(alice.token),
    });
    expect(detail.json().data.referenceCount).toBe(2);
  });
});

describe('like 与旧数据兼容', () => {
  it('like 随创建/详情持久化', async () => {
    const alice = await registerAndLogin('alice');
    const data = await createAsset(alice.token, assetPayload({ logic: logic({ like: 'ocean' }) }));
    const detail = await app.inject({
      method: 'GET',
      url: `/api/assets/${data.id}`,
      headers: auth(alice.token),
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().data.logic.like).toBe('ocean');
  });

  it('接受非空 v4 地形规则并随详情回读', async () => {
    const alice = await registerAndLogin('alice');
    const rules = [
      {
        id: 'r1',
        when: {
          op: 'soldier_enter',
          params: { tile: selfOffset(0, 0) },
        },
        effects: [
          {
            op: 'update_soldier',
            params: {
              tile: selfOffset(0, 0),
              patch: {
                kind: 'patch',
                fields: {
                  strength: { kind: 'literal', type: 'int', value: 2 },
                  owner: { kind: 'modifier', modifier: 'unchanged' },
                  movement: { kind: 'modifier', modifier: 'unchanged' },
                },
              },
            },
          },
        ],
      },
    ];
    const created = await createAsset(alice.token, assetPayload({ logic: logic({ rules }) }));
    const res = await app.inject({
      method: 'GET',
      url: `/api/assets/${created.id as string}`,
      headers: auth(alice.token),
    });
    expect(res.statusCode).toBe(200);
    const echo = res.json().data.logic.rules;
    expect(echo).toHaveLength(1);
    expect(echo[0].id).toBe('r1');
    expect(echo[0].when).toEqual({
      op: 'soldier_enter',
      params: { tile: selfOffset(0, 0) },
    });
    expect(echo[0].effects[0].op).toBe('update_soldier');
  });

  it('旧规则版本的地形详情返回 logic=null，不抛 500', async () => {
    const alice = await registerAndLogin('alice');
    const now = Date.now();
    const oldLogic = {
      schema_version: 1,
      connectivity: 'NORMAL',
      is_stronghold: false,
      counter: 1,
      inactivity: { enter: { from: ['ocean'] }, contact: false },
      reach_in: [{ dq: 1, dr: 0 }],
      reach_out: [{ dq: 1, dr: 0 }],
      style: { color: '#4a5d3a', transparent: false },
      rule_schema_version: 1,
      rules: [],
    };
    app.db
      .insert(assets)
      .values({
        id: 't_migrate1',
        ownerId: alice.userId,
        kind: 'terrain',
        author: 'alice',
        createdAt: now,
      })
      .run();
    app.db
      .insert(assetVersions)
      .values({
        assetId: 't_migrate1',
        version: 1,
        name: '旧地形',
        tags: '[]',
        logic: JSON.stringify(oldLogic),
        textureFile: null,
        previewFile: null,
        published: 0,
        updatedAt: now,
      })
      .run();

    const res = await app.inject({
      method: 'GET',
      url: '/api/assets/t_migrate1',
      headers: auth(alice.token),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.logic).toBeNull();
  });
});

describe('输入校验', () => {
  it('拒绝非法地形逻辑与非法贴图', async () => {
    const alice = await registerAndLogin('alice');
    const cases: Array<Record<string, unknown>> = [
      assetPayload({ name: '' }),
      assetPayload({ tags: ['a', 'a'] }),
      assetPayload({ logic: logic({ reach_in: [{ dq: 0, dr: 0 }] }) }),
      assetPayload({ logic: logic({ reach_in: [{ dq: 7, dr: 0 }] }) }),
      assetPayload({ logic: logic({ reach_in: [{ dq: 1, dr: 0 }, { dq: 1, dr: 0 }] }) }),
      assetPayload({ logic: logic({ connectivity: 'FULL_BREAK', is_stronghold: true, counter: 0 }) }),
      assetPayload({ logic: logic({ inactivity: { enter: 'swamp', contact: null } }) }),
      assetPayload({ logic: logic({ inactivity: { enter: ['ocean'], contact: null } }) }),
      assetPayload({ logic: logic({ like: 'any' }) }),
      assetPayload({ logic: logic({ rules: [{}] }) }),
      assetPayload({ texture: 'not-a-png' }),
    ];
    for (const payload of cases) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/assets',
        headers: auth(alice.token),
        payload,
      });
      expect(res.statusCode).toBe(400);
    }
    expect((await listAssets('?scope=mine', alice.token)).total).toBe(0);
  });
});

describe('创意工坊', () => {
  it('混合列表、类型筛选、热度排序、搜索与订阅状态', async () => {
    const alice = await registerAndLogin('alice');
    const bob = await registerAndLogin('bob');

    const asset = await createAsset(alice.token, assetPayload({ name: '工坊地形' }));
    const assetId = asset.id as string;
    await app.inject({
      method: 'POST',
      url: `/api/assets/${assetId}/publish`,
      headers: auth(alice.token),
    });

    const mapRes = await app.inject({
      method: 'POST',
      url: '/api/user-maps',
      headers: auth(alice.token),
      payload: { map: mapPayload('工坊地图') },
    });
    const mapId = mapRes.json().data.id as string;
    await app.inject({
      method: 'POST',
      url: `/api/user-maps/${mapId}/publish`,
      headers: auth(alice.token),
    });
    app.db
      .insert(assetMapRefs)
      .values([
        { mapId, slot: 0, assetId, version: 1 },
        { mapId, slot: 1, assetId, version: 1 },
      ])
      .run();
    await app.inject({
      method: 'POST',
      url: `/api/community/maps/${mapId}/like`,
      headers: auth(bob.token),
    });
    await app.inject({
      method: 'POST',
      url: `/api/assets/${assetId}/subscribe`,
      headers: auth(bob.token),
    });

    const all = await app.inject({
      method: 'GET',
      url: '/api/community/works?type=all&sort=heat',
      headers: auth(bob.token),
    });
    expect(all.statusCode).toBe(200);
    const data = all.json().data;
    expect(data.total).toBe(2);
    expect(data.workList[0]).toMatchObject({
      type: 'terrain',
      id: assetId,
      title: '工坊地形',
      heat: 2,
      referenceCount: 2,
      ownerId: alice.userId,
      subscribed: true,
    });
    expect(data.workList[1]).toMatchObject({
      type: 'map',
      id: mapId,
      title: '工坊地图',
      heat: 1,
      likes: 1,
      playerNum: 2,
      row: 2,
      column: 2,
    });

    const terrain = await app.inject({
      method: 'GET',
      url: '/api/community/works?type=terrain',
      headers: auth(bob.token),
    });
    expect(terrain.json().data.total).toBe(1);
    expect(terrain.json().data.workList[0].type).toBe('terrain');

    const maps = await app.inject({
      method: 'GET',
      url: '/api/community/works?type=map',
      headers: auth(bob.token),
    });
    expect(maps.json().data.total).toBe(1);
    expect(maps.json().data.workList[0].type).toBe('map');

    const searched = await app.inject({
      method: 'GET',
      url: `/api/community/works?search=${encodeURIComponent('地图')}`,
      headers: auth(bob.token),
    });
    expect(searched.json().data.total).toBe(1);
    expect(searched.json().data.workList[0].title).toBe('工坊地图');

    const paged = await app.inject({
      method: 'GET',
      url: '/api/community/works?page=1&pageSize=1',
      headers: auth(bob.token),
    });
    expect(paged.json().data.total).toBe(2);
    expect(paged.json().data.workList).toHaveLength(1);
  });
});

describe('地形引用：版本详情、批量、解析、地图同步与发布门禁', () => {
  it('按精确版本读取；批量查询返回 items/missing；resolve 支持 owner 草稿', async () => {
    const alice = await registerAndLogin('alice');
    const asset = await createAsset(alice.token);
    const assetId = asset.id as string;

    const versioned = await app.inject({
      method: 'GET',
      url: `/api/assets/${assetId}?version=1`,
      headers: auth(alice.token),
    });
    expect(versioned.statusCode).toBe(200);
    expect(versioned.json().data.version).toBe(1);

    const batch = await app.inject({
      method: 'POST',
      url: '/api/assets/batch',
      headers: auth(alice.token),
      payload: {
        refs: [
          { id: assetId, version: 1 },
          { id: assetId, version: 99 },
        ],
      },
    });
    expect(batch.statusCode).toBe(200);
    expect(batch.json().data.items).toHaveLength(2);
    expect(batch.json().data.items[0].name).toBe('沼泽');
    expect(batch.json().data.items[1]).toBeNull();
    expect(batch.json().data.missing).toEqual([{ id: assetId, version: 99 }]);

    const anonymous = await app.inject({
      method: 'POST',
      url: '/api/assets/resolve',
      payload: { refs: [{ slot: 64, asset_id: assetId, version: 1 }] },
    });
    expect(anonymous.statusCode).toBe(200);
    expect(anonymous.json().data.defs).toHaveLength(0);
    expect(anonymous.json().data.missing[0].reason).toBe('unpublished');

    const owner = await app.inject({
      method: 'POST',
      url: '/api/assets/resolve',
      headers: auth(alice.token),
      payload: { refs: [{ slot: 64, asset_id: assetId, version: 1 }], allowDrafts: true },
    });
    expect(owner.statusCode).toBe(200);
    expect(owner.json().data.defs).toHaveLength(1);
    expect(owner.json().data.defs[0].slot).toBe(64);
    expect(owner.json().data.missing).toHaveLength(0);
  });

  it('个人地图保存同步 asset_map_refs；发布拒绝未发布引用；已引用版本不可取消发布', async () => {
    const alice = await registerAndLogin('alice');
    const asset = await createAsset(alice.token);
    const assetId = asset.id as string;

    const map = mapPayload('引用地形');
    map.terrain_refs = [{ slot: 64, asset_id: assetId, version: 1 }];
    (map.battlefield as number[][])[0] = [64, 1, 1];

    const created = await app.inject({
      method: 'POST',
      url: '/api/user-maps',
      headers: auth(alice.token),
      payload: { map },
    });
    expect(created.statusCode).toBe(200);
    const mapId = created.json().data.id as string;
    expect(
      app.db.select().from(assetMapRefs).all().filter((r) => r.mapId === mapId),
    ).toHaveLength(1);

    const rejected = await app.inject({
      method: 'POST',
      url: `/api/user-maps/${mapId}/publish`,
      headers: auth(alice.token),
    });
    expect(rejected.statusCode).toBe(409);
    expect(rejected.json().code).toBe('ASSET_NOT_PUBLISHED');

    const publishedAsset = await app.inject({
      method: 'POST',
      url: `/api/assets/${assetId}/publish`,
      headers: auth(alice.token),
    });
    expect(publishedAsset.statusCode).toBe(200);
    const published = await app.inject({
      method: 'POST',
      url: `/api/user-maps/${mapId}/publish`,
      headers: auth(alice.token),
    });
    expect(published.statusCode).toBe(200);

    const unpublish = await app.inject({
      method: 'POST',
      url: `/api/assets/${assetId}/unpublish`,
      headers: auth(alice.token),
    });
    expect(unpublish.statusCode).toBe(409);
  });
});

// ---------- 触发器组合 ----------

function comboLogic(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema_version: TRIGGER_COMBO_SCHEMA_VERSION,
    combo_kind: 'condition',
    component_name: '地块地形断言',
    description: '地形 x 为平原',
    params: [{ id: 'p1', name: 'x', type: 'tile' }],
    fragment: {
      kind: 'condition',
      nodes: [
        {
          uid: 1,
          cid: 'c1',
          kind: 'condition',
          op: 'state_assert',
          children: [],
          params: {
            path: 'gamestate.tiles.{tile}.terrain',
            cmp: '=',
            value: '0',
            value_mode: 'literal',
            tile: '3',
          },
          refs: { tile: { mode: 'param', paramId: 'p1' } },
        },
      ],
    },
    input: [
      { type: 'text', text: '地形 ' },
      { type: 'param', paramId: 'p1' },
      { type: 'text', text: ' 为平原' },
    ],
    ...overrides,
  };
}

function comboPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: 'trigger_combo',
    name: '地形断言组合',
    tags: ['组合'],
    logic: comboLogic(),
    ...overrides,
  };
}

async function createCombo(
  token: string,
  payload = comboPayload(),
): Promise<Record<string, unknown>> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/assets',
    headers: auth(token),
    payload,
  });
  expect(res.statusCode).toBe(200);
  return res.json().data as Record<string, unknown>;
}

function macroLogic(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema_version: 2,
    macro: {
      id: 'hint',
      schemaVersion: 1,
      version: 1,
      kind: 'component',
      family: 'effect',
      slots: [],
      body: {
        op: 'show_text',
        params: {
          text_id: { kind: 'literal', value: 'hint' },
          text: { kind: 'literal', value: '提示' },
          placement: { kind: 'literal', type: 'position', value: 2 },
        },
      },
      display: { label: '显示提示', template: [{ kind: 'text', text: '提示' }] },
      ...overrides,
    },
  };
}

function macroPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: 'trigger_combo',
    name: '宏提示',
    tags: ['宏'],
    logic: macroLogic(),
    ...overrides,
  };
}

describe('触发器组合素材', () => {
  it('创建组合：v1 未发布、逻辑回读、默认图标、暴露槽清除字面值', async () => {
    const alice = await registerAndLogin('alice');
    const data = await createCombo(alice.token);
    expect(data.kind).toBe('trigger_combo');
    expect(data.ownerId).toBe(alice.userId);
    expect(data.author).toBe('alice');
    expect(data.version).toBe(1);
    expect(data.published).toBe(false);
    expect(data.iconUrl).toBe('/static/combo-default.svg');
    expect(data.previewUrl).toBe('/static/combo-default.svg');
    expect(data.macroId).toBeUndefined();

    const logic = data.logic as Record<string, unknown>;
    expect(logic.combo_kind).toBe('condition');
    const node = (logic.fragment as Record<string, unknown>).nodes as Array<Record<string, unknown>>;
    const params = node[0].params as Record<string, unknown>;
    expect(params.tile).toBeUndefined();
    expect(node[0].refs).toEqual({ tile: { mode: 'param', paramId: 'p1' } });
  });

  it('新版本 + 发布 + 社区列表 + kind 过滤', async () => {
    const alice = await registerAndLogin('alice');
    const created = await createCombo(alice.token, macroPayload());
    const id = created.id as string;

    const versionRes = await app.inject({
      method: 'POST',
      url: `/api/assets/${id}/versions`,
      headers: auth(alice.token),
      payload: macroPayload({ name: '宏提示 v2' }),
    });
    expect(versionRes.statusCode).toBe(200);
    expect(versionRes.json().data.version).toBe(2);
    expect(versionRes.json().data.published).toBe(false);

    const publishRes = await app.inject({
      method: 'POST',
      url: `/api/assets/${id}/publish`,
      headers: auth(alice.token),
    });
    expect(publishRes.statusCode).toBe(200);
    expect(publishRes.json().data.published).toBe(true);

    const mine = await listAssets('?scope=mine&kind=trigger_combo', alice.token);
    expect(mine.total).toBe(1);
    const terrain = await listAssets('?scope=mine&kind=terrain', alice.token);
    expect(terrain.total).toBe(0);
    const community = await listAssets('?scope=community&kind=trigger_combo');
    expect(community.total).toBe(1);
    expect((community.assetList as Array<Record<string, unknown>>)[0].kind).toBe('trigger_combo');

    const detail = await app.inject({ method: 'GET', url: `/api/assets/${id}` });
    expect(detail.statusCode).toBe(200);
    expect((detail.json().data.logic as Record<string, unknown>).schema_version).toBe(2);
  });

  it('列表/详情暴露 v2 宏元数据', async () => {
    const alice = await registerAndLogin('alice');
    const created = await createCombo(alice.token, macroPayload());
    expect(created.macroFamily).toBe('effect');
    expect(created.macroId).toBe('hint');
    expect(created.macroLabel).toBe('显示提示');

    const mine = await listAssets('?scope=mine&kind=trigger_combo', alice.token);
    const item = (mine.assetList as Array<Record<string, unknown>>)[0];
    expect(item.macroFamily).toBe('effect');
    expect(item.macroId).toBe('hint');
    expect(item.macroLabel).toBe('显示提示');
  });

  it('旧 combo（logic v1）不再出现在我的素材与创意工坊', async () => {
    const alice = await registerAndLogin('alice');
    const created = await createCombo(alice.token);
    const id = created.id as string;
    const publish = await app.inject({
      method: 'POST',
      url: `/api/assets/${id}/publish`,
      headers: auth(alice.token),
    });
    expect(publish.statusCode).toBe(200);

    const mine = await listAssets('?scope=mine&kind=trigger_combo', alice.token);
    expect(mine.total).toBe(0);
    const community = await listAssets('?scope=community&kind=trigger_combo');
    expect(community.total).toBe(0);

    // 详情仍可读，便于作者查看旧资产
    const detail = await app.inject({ method: 'GET', url: `/api/assets/${id}` });
    expect(detail.statusCode).toBe(200);
    expect((detail.json().data.logic as Record<string, unknown>).schema_version).toBe(1);
  });

  it('未使用的暴露参数阻止发布', async () => {
    const alice = await registerAndLogin('alice');
    const logic = comboLogic();
    (logic.params as Array<Record<string, unknown>>).push({
      id: 'p2',
      name: 'y',
      type: 'force',
    });
    const created = await createCombo(alice.token, comboPayload({ logic }));
    const res = await app.inject({
      method: 'POST',
      url: `/api/assets/${created.id as string}/publish`,
      headers: auth(alice.token),
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toContain('尚未在第一区使用');
  });

  it('非法组合 payload 返回 400', async () => {
    const alice = await registerAndLogin('alice');
    const badName = await app.inject({
      method: 'POST',
      url: '/api/assets',
      headers: auth(alice.token),
      payload: comboPayload({ name: '' }),
    });
    expect(badName.statusCode).toBe(400);
    const badLogic = await app.inject({
      method: 'POST',
      url: '/api/assets',
      headers: auth(alice.token),
      payload: comboPayload({ logic: { ...comboLogic(), schema_version: 99 } }),
    });
    expect(badLogic.statusCode).toBe(400);
  });

  it('组合附图：4:3 PNG、新版本继承/替换、错误尺寸拒绝', async () => {
    const alice = await registerAndLogin('alice');
    const preview = pngDataUrl(fakePng(480, 360));
    const created = await createCombo(alice.token, comboPayload({ preview }));
    expect(created.iconUrl).toBe('/static/combo-default.svg');
    expect(created.previewUrl).toBe(`/static/assets/${created.id as string}/v1_preview.png`);
    const file = await app.inject({ method: 'GET', url: String(created.previewUrl) });
    expect(file.statusCode).toBe(200);
    expect(file.rawPayload.subarray(0, 8)).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );

    // 省略 preview → 沿用上一版附图
    const v2 = await app.inject({
      method: 'POST',
      url: `/api/assets/${created.id as string}/versions`,
      headers: auth(alice.token),
      payload: comboPayload({ name: '组合 v2' }),
    });
    expect(v2.statusCode).toBe(200);
    expect(v2.json().data.previewUrl).toBe(
      `/static/assets/${created.id as string}/v2_preview.png`,
    );

    // 上传新附图
    const v3 = await app.inject({
      method: 'POST',
      url: `/api/assets/${created.id as string}/versions`,
      headers: auth(alice.token),
      payload: comboPayload({ name: '组合 v3', preview }),
    });
    expect(v3.statusCode).toBe(200);
    expect(v3.json().data.previewUrl).toBe(
      `/static/assets/${created.id as string}/v3_preview.png`,
    );

    // 尺寸不是 480×360 时拒绝
    const bad = await app.inject({
      method: 'POST',
      url: '/api/assets',
      headers: auth(alice.token),
      payload: comboPayload({ preview: pngDataUrl(fakePng(192, 216)) }),
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().message).toContain('480×360');
  });

  it('非本人不能创建新版本/发布', async () => {
    const alice = await registerAndLogin('alice');
    const bob = await registerAndLogin('bob');
    const created = await createCombo(alice.token);
    const id = created.id as string;
    const versionRes = await app.inject({
      method: 'POST',
      url: `/api/assets/${id}/versions`,
      headers: auth(bob.token),
      payload: comboPayload(),
    });
    expect(versionRes.statusCode).toBe(403);
    const publishRes = await app.inject({
      method: 'POST',
      url: `/api/assets/${id}/publish`,
      headers: auth(bob.token),
    });
    expect(publishRes.statusCode).toBe(403);
  });

  it('宏资产 v2：创建、回读与发布', async () => {
    const alice = await registerAndLogin('alice');
    const macroLogic = {
      schema_version: 2,
      macro: {
        id: 'hint',
        schemaVersion: 1,
        version: 1,
        kind: 'component',
        family: 'effect',
        slots: [],
        body: {
          op: 'show_text',
          params: {
            text_id: { kind: 'literal', value: 'hint' },
            text: { kind: 'literal', value: '提示' },
            placement: { kind: 'literal', type: 'position', value: 2 },
          },
        },
        display: { label: '显示提示', template: [{ kind: 'text', text: '提示' }] },
      },
    };
    const res = await app.inject({
      method: 'POST',
      url: '/api/assets',
      headers: auth(alice.token),
      payload: { kind: 'trigger_combo', name: '宏提示', logic: macroLogic },
    });
    expect(res.statusCode).toBe(200);
    const data = res.json().data as Record<string, unknown>;
    expect((data.logic as Record<string, unknown>).schema_version).toBe(2);
    expect(
      ((data.logic as Record<string, unknown>).macro as Record<string, unknown>).id,
    ).toBe('hint');

    const publish = await app.inject({
      method: 'POST',
      url: `/api/assets/${data.id as string}/publish`,
      headers: auth(alice.token),
    });
    expect(publish.statusCode).toBe(200);
    expect(publish.json().data.published).toBe(true);
  });
});
