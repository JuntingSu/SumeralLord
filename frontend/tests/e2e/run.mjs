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
    await page.goto(`${BASE}/mapeditor`, { waitUntil: 'domcontentloaded', timeout: 60000 });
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
    // trigger 参数已改为自绘枚举按钮（老版交互），取按钮上的当前值文本。
    assert.equal(
      (
        await page
          .locator('.tws-param[data-param-type="trigger"] .tws-val')
          .first()
          .textContent()
      )?.trim(),
      'trigger_01',
    );

    // 3b. 文件夹拖拽
    const folderBefore = await page.locator('.tws-folder').count();
    await page.locator('#btn-trg-folder').click();
    const folder = page.locator('.tws-folder').last();
    const folderId = await folder.getAttribute('data-folder-id');
    await page.locator('.tws-trigger[data-trigger-id="trigger_01"] .tws-trigger-main').dragTo(folder);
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
      condition: ['and','or','not','if','tile_owner_changed','force_gone','state_assert','phase_start','phase_end','turn_start','trigger_fired'],
      effect: ['spawn_soldier','update_soldier','remove_soldier','set_terrain','update_force','clear_force','transfer_control','set_turn_order','set_fog','set_tile_fog','show_text','show_choice_text','hide_text','declare','change','insert_move_intent','insert_attack_intent','insert_add_point_intent','end_game','if'],
    };
    for (const kind of ['condition', 'effect']) {
      await page.selectOption('#trg-kind', kind);
      for (const op of ops[kind]) {
        await page.selectOption('#trg-op', op);
        await page.locator('#btn-trg-add').click();
      }
    }
    assert.equal(await page.locator('.tws-comp').count(), 31);
    const groupBox = await page
      .locator('.tws-comp[data-op="and"] .tws-children')
      .first()
      .evaluate((el) => {
        const cs = getComputedStyle(el);
        return { marginLeft: cs.marginLeft, paddingLeft: cs.paddingLeft };
      });
    assert.deepEqual(groupBox, { marginLeft: '18px', paddingLeft: '12px' });
    await page.locator('#btn-trg-cancel').click();
    await page.locator('#btn-trg-create').click();
    const valueId = await page.locator('.tws-trigger').last().getAttribute('data-trigger-id');
    await page.locator(`.tws-trigger[data-trigger-id="${valueId}"] .tws-mini`, { hasText: '编辑' }).click();
    await page.selectOption('#trg-kind', 'effect');
    await page.selectOption('#trg-op', 'spawn_soldier');
    await page.locator('#btn-trg-add').click();
    // 枚举参数是老版自绘按钮（.tws-select），文字槽 + 箭头。
    const compact = await page
      .locator('.tws-comp[data-op="spawn_soldier"] .tws-param[data-param-key="movement"] .tws-select')
      .first()
      .evaluate((el) => ({
        pw: Number(getComputedStyle(el).getPropertyValue('--pw')),
        width: el.getBoundingClientRect().width,
      }));
    assert.ok(compact.pw >= 2 && compact.pw <= 6, `下拉栏宽度应为 2..6 字符: ${compact.pw}`);
    assert.ok(compact.width <= 6 * 12 + 35, `下拉栏宽度上限: ${compact.width}`);
    assert.ok(compact.width >= compact.pw * 12 + 25, `下拉栏宽度必须容下当前文字: ${compact.width}`);
    // 原生 select 的箭头+内边距固定吃 34px，宽度必须在此之上留余量，否则文字被省略号截断。
    const nativeSelect = await page
      .locator('.tws-arm-head select.tws-input')
      .first()
      .evaluate((el) => {
        const cs = getComputedStyle(el);
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
        const text = el.selectedOptions[0]?.textContent || '';
        return {
          pw: Number(cs.getPropertyValue('--pw')),
          width: el.getBoundingClientRect().width,
          textW: ctx.measureText(text).width,
        };
      });
    assert.ok(nativeSelect.pw >= 2, `原生下拉也应写入 --pw: ${nativeSelect.pw}`);
    assert.ok(
      nativeSelect.width >= nativeSelect.textW + 34,
      `原生下拉宽度必须容下文字: ${nativeSelect.width} vs ${nativeSelect.textW}`,
    );
    await page.locator('.tws-comp[data-op="spawn_soldier"] input[data-param-key="tile"]').fill('1');
    assert.ok(
      ['平原', '据点', '海洋', '山地', '虚空'].includes(
        (await page.locator('.tws-comp[data-op="spawn_soldier"] .tws-tile-terrain').textContent()).trim(),
      ),
    );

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

    // 4. 游离值拖入参数后覆盖输入框，并外显参数种类
    await page.selectOption('#trg-kind', 'value');
    await page.locator('#btn-trg-add').click();
    await page.locator('.tws-dialog .tws-field select').nth(1).selectOption('gamestate.turn');
    await page.locator('.tws-dialog .tws-primary', { hasText: '确定' }).click();
    await page.locator('.tws-free-chip').dragTo(page.locator('.tws-param[data-param-key="strength"]'));
    await page.waitForTimeout(200);
    assert.equal(await page.locator('.tws-free-chip').count(), 0);
    assert.equal(
      await page.locator('.tws-param[data-param-key="strength"] .tws-value-chip').textContent(),
      '当前值·整数',
    );
    assert.equal(await page.locator('.tws-param[data-param-key="strength"] input').count(), 0);

    // 5. 断言预期值：无来源下拉，值组件可从游离值拖入
    await page.selectOption('#trg-kind', 'condition');
    await page.selectOption('#trg-op', 'state_assert');
    await page.locator('#btn-trg-add').click();
    const assertCard = page.locator('.tws-comp[data-op="state_assert"]');
    await assertCard.locator('.tws-path select').selectOption('gamestate.tiles.{tile}.soldier.strength');
    assert.equal(await assertCard.locator('[data-param-key="value"] input').count(), 1);
    assert.equal(await assertCard.locator('button', { hasText: '值组件' }).count(), 0);
    assert.equal(await assertCard.locator('button[data-pick-kind="board.strength"]').count(), 1);
    assert.equal(await assertCard.locator('select').count(), 2);
    await page.selectOption('#trg-kind', 'value');
    await page.locator('#btn-trg-add').click();
    await page.locator('.tws-dialog .tws-field select').nth(1).selectOption('gamestate.turn');
    await page.locator('.tws-dialog .tws-primary', { hasText: '确定' }).click();
    const assertValueRow = assertCard.locator('.tws-row').filter({ has: page.locator('[data-param-key="value"]') });
    await page.locator('.tws-free-chip').dragTo(assertValueRow);
    await page.waitForTimeout(200);
    assert.equal(await assertCard.locator('[data-param-key="value"]').count(), 0);
    assert.equal(await assertCard.locator('.tws-value-chip').textContent(), '当前值·整数');

    // 5b. 条件列表值编辑：完整断言语句、参数填写、地形名称映射
    await page.selectOption('#trg-kind', 'value');
    await page.locator('#btn-trg-add').click();
    const freeDialog = page.locator('.tws-dialog');
    await freeDialog.locator('.tws-field select').first().selectOption('assert');
    const assertEditor = freeDialog.locator('.tws-assert-editor');
    await assertEditor.locator('[data-assert-path]').selectOption('gamestate.tiles.{tile}.terrain');
    assert.equal((await assertEditor.locator('.tws-assert-preview').textContent()).trim(), '断言：地块地形：任意=平原');
    assert.equal(await assertEditor.locator('[data-assert-value] select option:checked').textContent(), '平原');
    await assertEditor.locator('[data-assert-filter-mode]').selectOption('literal');
    await assertEditor.locator('[data-param-key="assert.tile"]').fill('2');
    assert.equal((await assertEditor.locator('.tws-assert-preview').textContent()).trim(), '断言：地块地形：2=平原');
    await assertEditor.locator('[data-assert-value] select').selectOption('1');
    assert.equal((await assertEditor.locator('.tws-assert-preview').textContent()).trim(), '断言：地块地形：2=据点');
    await assertEditor.locator('[data-assert-filter-mode]').selectOption('list');
    assert.equal((await assertEditor.locator('.tws-assert-preview').textContent()).trim(), '断言：地块地形：任意=据点');
    await freeDialog.locator('.tws-primary', { hasText: '确定' }).click();
    assert.equal(await page.locator('.tws-free-chip').count(), 1);
    await page.locator('.tws-free-chip').dragTo(page.locator('.tws-param[data-param-key="tile"]').first());
    await page.waitForTimeout(200);
    assert.equal(await page.locator('.tws-free-chip').count(), 0);
    assert.equal(
      await page.locator('.tws-param[data-param-key="tile"] .tws-value-chip').first().textContent(),
      '条件列表·地块',
    );
    await page.locator('.tws-param[data-param-key="tile"] .tws-value-chip').first().click();
    await page.locator('.tws-dialog .tws-assert-editor').waitFor({ state: 'visible' });
    assert.equal(
      (await page.locator('.tws-dialog .tws-assert-preview').textContent()).trim(),
      '断言：地块地形：任意=据点',
    );
    await page.locator('.tws-dialog .tws-mini', { hasText: '×' }).click();

    // 6. 选项文本只在文本编辑器内纵向显示
    await page.selectOption('#trg-kind', 'effect');
    await page.selectOption('#trg-op', 'show_choice_text');
    await page.locator('#btn-trg-add').click();
    const choiceCard = page.locator('.tws-comp[data-op="show_choice_text"]');
    assert.equal(await choiceCard.locator('.tws-choice-editor').count(), 0);
    await choiceCard.locator('button[data-param-key="text"]').click();
    const choiceEditor = page.locator('.tws-dialog .tws-choice-editor');
    assert.equal(await choiceEditor.isVisible(), true);
    assert.equal(
      await choiceEditor.evaluate((el) => getComputedStyle(el).flexDirection),
      'column',
    );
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
