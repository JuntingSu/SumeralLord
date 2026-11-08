/**
 * 触发器编辑器 E2E 基线。
 * 需要后端与前端 dev server 已启动：
 *   NL_E2E_BASE=http://127.0.0.1:4097
 *   NL_E2E_API=http://127.0.0.1:4096
 *   NL_E2E_BROWSER=可执行文件路径（默认 Edge）
 */
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const BASE = process.env.NL_E2E_BASE || 'http://127.0.0.1:4097';
const API = process.env.NL_E2E_API || 'http://127.0.0.1:4096';
const USER = process.env.NL_E2E_USER || 'nl_editor_test';
const PASS = process.env.NL_E2E_PASS || 'test123456';
const BROWSER =
  process.env.NL_E2E_BROWSER ||
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';

async function auth() {
  let res = await fetch(`${API}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: USER, password: PASS }),
  });
  let body = await res.json();
  if (!body.success) {
    await fetch(`${API}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: USER, password: PASS }),
    });
    res = await fetch(`${API}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: USER, password: PASS }),
    });
    body = await res.json();
  }
  assert.ok(body.success, '登录失败');
  return body.data;
}

async function main() {
  const { token, user } = await auth();
  const browser = await chromium.launch({ executablePath: BROWSER, headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(([t, u]) => {
    localStorage.setItem('dl_token', t);
    localStorage.setItem('dl_user', JSON.stringify(u));
  }, [token, user]);

  try {
    await page.goto(`${BASE}/newmapeditor`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(1200);
    await page.locator('.tabs button[data-tab="triggers"]').click();

    // 1. 创建并提交一个触发器
    await page.locator('#btn-trg-create').click();
    await page.locator('.tws-trigger[data-trigger-id="trigger_01"] .tws-mini', { hasText: '编辑' }).click();
    await page.selectOption('#trg-kind', 'condition');
    await page.selectOption('#trg-op', 'turn_start');
    await page.locator('#btn-trg-add').click();
    await page.selectOption('#trg-kind', 'effect');
    await page.selectOption('#trg-op', 'remove_soldier');
    await page.locator('#btn-trg-add').click();
    await page.locator('input[data-param-key="tile"]').last().fill('1');
    await page.locator('#btn-trg-submit').click();
    await page.waitForTimeout(300);
    assert.match(await page.locator('#status').textContent(), /已提交触发器/);

    // 2. 文件夹
    const before = await page.locator('.tws-folder').count();
    await page.locator('#btn-trg-folder').click();
    assert.equal(await page.locator('.tws-folder').count(), before + 1);

    // 3. 第二个触发器 + 触发器吸附
    await page.locator('#btn-trg-create').click();
    await page.locator('.tws-trigger[data-trigger-id="trigger_02"] .tws-mini', { hasText: '编辑' }).click();
    await page.selectOption('#trg-kind', 'condition');
    await page.selectOption('#trg-op', 'trigger_fired');
    await page.locator('#btn-trg-add').click();
    await page.locator('button[data-pick-kind="list.trigger"]').first().click();
    assert.equal(
      await page.locator('#trigger-list').evaluate((el) => el.classList.contains('pick-zone')),
      true,
    );
    await page.locator('.tws-trigger[data-trigger-id="trigger_01"]').click();
    assert.equal(await page.locator('.tws-param[data-param-type="trigger"] select').first().inputValue(), 'trigger_01');

    // 3b. 文件夹拖拽
    const folderBefore = await page.locator('.tws-folder').count();
    await page.locator('#btn-trg-folder').click();
    const folder = page.locator('.tws-folder').last();
    const folderId = await folder.getAttribute('data-folder-id');
    await page.locator('.tws-trigger[data-trigger-id="trigger_01"]').dragTo(folder);
    await page.waitForTimeout(300);
    assert.equal(
      await page.locator(`.tws-folder-children[data-folder-id="${folderId}"] .tws-trigger[data-trigger-id="trigger_01"]`).count(),
      1,
    );
    assert.equal(await page.locator('.tws-folder').count(), folderBefore + 1);

    // 3c. 所有 op 均可渲染
    await page.locator('#btn-trg-cancel').click();
    await page.locator('#btn-trg-create').click();
    const allOpsId = await page.locator('.tws-trigger').last().getAttribute('data-trigger-id');
    await page.locator(`.tws-trigger[data-trigger-id="${allOpsId}"] .tws-mini`, { hasText: '编辑' }).click();
    const ops = {
      condition: ['and','or','not','tile_owner_changed','force_gone','state_assert','phase_start','phase_end','turn_start','trigger_fired'],
      effect: ['spawn_soldier','update_soldier','remove_soldier','set_terrain','update_force','clear_force','transfer_control','set_turn_order','set_fog','set_tile_fog','show_text','show_choice_text','hide_text','declare','change','insert_move_intent','insert_attack_intent','insert_add_point_intent','end_game'],
    };
    for (const kind of ['condition', 'effect']) {
      await page.selectOption('#trg-kind', kind);
      for (const op of ops[kind]) {
        await page.selectOption('#trg-op', op);
        await page.locator('#btn-trg-add').click();
      }
    }
    assert.equal(await page.locator('.tws-comp').count(), 29);
    await page.locator('#btn-trg-cancel').click();
    await page.locator('#btn-trg-create').click();
    const valueId = await page.locator('.tws-trigger').last().getAttribute('data-trigger-id');
    await page.locator(`.tws-trigger[data-trigger-id="${valueId}"] .tws-mini`, { hasText: '编辑' }).click();
    await page.selectOption('#trg-kind', 'effect');
    await page.selectOption('#trg-op', 'spawn_soldier');
    await page.locator('#btn-trg-add').click();

    // 3d. 顶部“值”类别与游离值
    assert.deepEqual(await page.locator('#trg-kind option').allTextContents(), ['条件', '效果', '值']);
    await page.selectOption('#trg-kind', 'value');
    assert.ok((await page.locator('#trg-op option').allTextContents()).includes('当前值'));
    await page.locator('#btn-trg-add').click();
    assert.equal(await page.locator('.tws-dialog').isVisible(), true);
    await page.locator('.tws-dialog .tws-mini', { hasText: '×' }).click();
    assert.equal(await page.locator('.tws-free-chip').count(), 1);
    await page.locator('.tws-free-chip .tws-mini').click();
    assert.equal(await page.locator('.tws-free-chip').count(), 0);

    // 4. 值组件弹窗
    await page.locator('.tws-param[data-param-type="force"] .tws-mini', { hasText: 'ƒ' }).first().click();
    assert.equal(await page.locator('.tws-dialog').isVisible(), true);
    await page.locator('.tws-dialog .tws-mini', { hasText: '×' }).click();

    assert.deepEqual(errors, [], `页面错误: ${errors.join(' | ')}`);
    console.log('✅ trigger E2E passed');
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error('❌ trigger E2E failed:', err);
  process.exit(1);
});
