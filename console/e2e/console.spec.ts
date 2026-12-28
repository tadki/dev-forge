import { expect, test } from '@playwright/test';

const TOKEN = 'e2e-token-123';

async function login(page: import('@playwright/test').Page): Promise<void> {
  await page.goto('/');
  // 竞等：门（未认证）或数据页（token 已在 localStorage）——首轮 fetch 未完成前两者都可能出现
  await Promise.race([
    page.locator('.gate').waitFor({ timeout: 15_000 }),
    page.locator('.page-head h2').first().waitFor({ timeout: 15_000 }),
  ]);
  if (await page.locator('.gate').count()) {
    await page.locator('.gate-input').fill(TOKEN);
    await page.getByRole('button', { name: '进入' }).click();
    await page.locator('.page-head h2').first().waitFor({ timeout: 15_000 });
  }
}

test.beforeEach(async ({ page }) => {
  await login(page);
});

test('token gate: wrong token rejected, right token enters', async ({ page }) => {
  await page.context().clearCookies();
  await page.evaluate(() => localStorage.removeItem('forge_token'));
  await page.goto('/');
  await page.locator('.gate').waitFor({ timeout: 15_000 });
  await page.locator('.gate-input').fill('wrong-token');
  await page.getByRole('button', { name: '进入' }).click();
  await expect(page.getByText('令牌无效')).toBeVisible();
  await page.locator('.gate-input').fill(TOKEN);
  await page.getByRole('button', { name: '进入' }).click();
  await page.locator('.page-head h2').first().waitFor({ timeout: 15_000 });
  await expect(page.locator('.topbar')).toBeVisible();
});

test('overview: health banner, stats, activity', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.banner-title').first()).toContainText('GREEN');
  await expect(page.locator('.stat').first()).toBeVisible();
  await expect(page.getByText('最近活动', { exact: false })).toBeVisible();
  await expect(page.getByText('deny', { exact: false }).first()).toBeVisible();
});

test('nav: all pages render with header', async ({ page }) => {
  const routes: Array<[string, string]> = [
    ['/projects', '项目'],
    ['/instructions', '指令库'],
    ['/skills', '技能'],
    ['/hooks', '钩子'],
    ['/agents', '智能体'],
    ['/services', '服务'],
    ['/autopilots', '巡逻'],
    ['/graph', '关系图'],
    ['/custom', '其他资产'],
    ['/effective', '有效 HARNESS'],
    ['/assets', '资产'],
    ['/assets?tab=platforms', '平台'],
    ['/assets?tab=registry', '注册表'],
    ['/assets?tab=files', '文件'],
  ];
  for (const [route, head] of routes) {
    await page.goto(route);
    await expect(page.locator('.page-head h1, .page-head h2').last(), `route ${route}`).toContainText(head, { timeout: 10_000 });
  }
});

test('agents: anatomy with instructions, gates, mcp', async ({ page }) => {
  await page.goto('/agents');
  await expect(page.getByText('自建 AGENTS')).toBeVisible();
  await expect(page.locator('.card', { hasText: 'Fronti' })).toBeVisible();
  await page.locator('.card', { hasText: 'Fronti' }).click();
  await expect(page.getByText('agent-fronti[1m]').first()).toBeVisible();
  await expect(page.getByText('你是 KOL 的前端实现 agent', { exact: false })).toBeVisible();
  await expect(page.getByText('/code-review')).toBeVisible();
  await expect(page.getByText('hindsight').first()).toBeVisible();
  // 规则门控：Fronti 无 include 命中 → 0 条
  await expect(page.getByText('规则门控')).toBeVisible();
});

test('agents: revy shows gated rule', async ({ page }) => {
  await page.goto('/agents');
  await page.locator('.card', { hasText: 'Revy' }).click();
  await expect(page.getByText('revy-testing-skill-check')).toBeVisible();
});

test('instructions: tree, render, source', async ({ page }) => {
  await page.goto('/instructions');
  await expect(page.getByText('作用域树').first()).toBeVisible();
  await page.locator('.tree-node', { hasText: 'king-of-likes/CLAUDE.md' }).first().click();
  await expect(page.getByText('EffectManager').first()).toBeVisible(); // markdown 渲染
  await page.getByRole('button', { name: '源码' }).click();
  await expect(page.locator('pre.code').first()).toContainText('# 基础规范');
});

test('hooks: harness badge, rules table, firelog', async ({ page }) => {
  await page.goto('/hooks');
  // 链路条已收敛为「已生效 HARNESS」Badge（tooltip 内为挂载链路）
  await expect(page.getByText('已生效 HARNESS')).toBeVisible();
  await expect(page.getByText('Claude Code').first()).toBeVisible();
  await expect(page.getByText('revy-testing-skill-check')).toBeVisible();
  await expect(page.getByText('REPO 门控')).toBeVisible();
  await expect(page.locator('tr', { hasText: 'revy-testing-skill-check' }).getByText('kol', { exact: true })).toBeVisible();
  // DENY 徽标限定在规则表内：筛选下拉的 <option> 也含 DENY 文本但不可见
  await expect(page.locator('tr', { hasText: 'revy-testing-skill-check' }).getByText('DENY')).toBeVisible();
  await expect(page.getByText('FIRE LOG', { exact: false })).toBeVisible();
});

test('services: tree and detail', async ({ page }) => {
  await page.goto('/services');
  await expect(page.getByText('toolchain-start-all').first()).toBeVisible();
  await page.locator('tr').filter({ has: page.getByText('toolchain-start-all', { exact: true }) }).first().click();
  await expect(page.getByText('/bin/bash -l /home/jerry/tools/dev-forge/launch/toolchain-start.sh')).toBeVisible();
  await expect(page.getByText('#333').first()).toBeVisible();
});

test('autopilots: table with cron + triggers detail', async ({ page }) => {
  await page.goto('/autopilots');
  await expect(page.getByText('*/10 * * * *').first()).toBeVisible();
  await expect(page.getByText('Refacty').first()).toBeVisible();
  await expect(page.getByText('Asia/Hong_Kong').first()).toBeVisible();
});

test('skills: declared vs undeclared tabs', async ({ page }) => {
  await page.goto('/skills');
  await expect(page.getByText('/recall').first()).toBeVisible();
  await expect(page.getByText('deep-research').first()).not.toBeVisible();
  // 搜索框：进页默认聚焦；过滤可收窄清单
  const search = page.getByLabel('技能筛选');
  await expect(search).toBeVisible();
  await expect(search).toBeFocused();
  await search.fill('nomatch-zzz');
  await expect(page.getByText('/recall').first()).not.toBeVisible();
  await search.fill('');
  await expect(page.getByText('/recall').first()).toBeVisible();
  await page.getByRole('button', { name: '未声明 UNDECLARED' }).click();
  await expect(page.getByText('deep-research').first()).toBeVisible();
});

test('skills: source inline edit, undo, save-and-sync (dry-run: library first, then file)', async ({ page }) => {
  await page.goto('/skills');
  await page.locator('.tree-node', { hasText: '/recall' }).first().click();
  await page.locator('.panel .tab', { hasText: '源码' }).first().click();
  const editor = page.locator('textarea').first();
  await expect(editor).toBeVisible();
  // 未编辑时保存禁用；编辑后可用；撤销恢复原文
  const save = page.getByRole('button', { name: /保存并同步/ });
  await expect(save).toBeDisabled();
  await editor.fill('# recall\n\nedited body\n');
  await expect(save).toBeEnabled();
  await page.getByRole('button', { name: /撤销/ }).click();
  await expect(editor).toHaveValue(/召回长期记忆/);
  // 保存（e2e 服务为 DRY-RUN）：先库内真源，后本地文件写入
  await editor.fill('# recall\n\ndry-run body\n');
  await save.click();
  await expect(page.getByText('已同步')).toBeVisible();
  await expect(page.locator('pre').filter({ hasText: '库内真源' })).toBeVisible();
  await expect(page.locator('pre').filter({ hasText: '[dry-run] 将写入' })).toBeVisible();
});

test('skills: auxiliary file edit uses platform fileWrite channel (dry-run upsert)', async ({ page }) => {
  await page.goto('/skills');
  await page.locator('.tree-node', { hasText: '/code-review' }).first().click();
  await page.locator('.panel .tab', { hasText: '源码' }).first().click();
  // 附带文件也可编辑：FILES 侧栏切到 checklist.md
  await page.locator('.tree-node', { hasText: 'checklist.md' }).first().click();
  const editor = page.locator('textarea').first();
  await expect(editor).toBeVisible();
  await expect(editor).toHaveValue(/变更范围/);
  await editor.fill('# checklist\n\n- [ ] 变更范围与回滚\n');
  await page.getByRole('button', { name: /保存并同步/ }).click();
  await expect(page.getByText('已同步')).toBeVisible();
  // multica 附带文件走 fileWrite 声明通道：skill files upsert
  const out = page.locator('pre').filter({ hasText: 'files' });
  await expect(out).toBeVisible();
  await expect(out).toContainText('multica skill files upsert sr-1 --path checklist.md');
});

test('projects: single project card, git identity, harness badge, workspace grouping', async ({ page }) => {
  await page.goto('/projects');
  await expect(page.locator('tr', { hasText: 'king-of-likes' }).first()).toBeVisible();
  await expect(page.getByText('king-of-likes').first()).toBeVisible();
  await expect(page.getByText('godot_mcp').first()).toBeVisible();
  await expect(page.getByText('tadki/KingOfLikes-Godot').first()).toBeVisible();
  await expect(page.getByText('tadki/godot-mcp').first()).toBeVisible();
  await expect(page.getByText('CLAUDE', { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Jerry's Forge").first()).toBeVisible();
});

test('platforms: platform rail + kind list, detail pane on the right', async ({ page }) => {
  await page.goto('/assets?tab=platforms');
  await expect(page.locator('.page-head h2')).toContainText('平台');
  // 左栏：所有已适配平台
  await expect(page.locator('.platform-item').filter({ hasText: 'Claude Code（本地文件系统）' })).toBeVisible();
  const multicaItem = page.locator('.platform-item').filter({ hasText: 'multica 平台' });
  await expect(multicaItem).toBeVisible();
  // 默认平台（claude-code）：契约列表全 15 kind（deployment 已退役折入 agent payload.deployments），默认详情在右侧（agent）
  await expect(page.locator('.kind-item')).toHaveCount(15);
  await expect(page.getByText('CC subagent 定义文件').first()).toBeVisible();
  // 不适用 kind 仍在契约列表：adapter applicable:false → 「不适用」徽标（Platforms.tsx 的 notApplicable 路径）
  await expect(page.locator('.kind-item').filter({ hasText: 'adapter' })).toContainText('不适用');
  // 切到 multica：列表单行 + 右侧详情（默认 agent：读/写命令 + 资产）
  await multicaItem.click();
  await expect(page.getByText('multica agent list').first()).toBeVisible();
  await expect(page.getByText('multica agent update {platformId} --instructions {content}').first()).toBeVisible();
  await expect(page.getByText('发现命令').first()).toBeVisible();
  await expect(page.getByText('读取命令').first()).toBeVisible();
  await expect(page.getByText('Fronti').first()).toBeVisible(); // agent 详情含资产清单
  // 点选 skill 契约 → 右侧详情切换（detailCmd + platformId 来源）
  await page.locator('.kind-item').filter({ hasText: 'skill' }).first().click();
  await expect(page.getByText('multica skill get {id} --with-content').first()).toBeVisible();
  await expect(page.getByText('multica skill update {platformId} --content {content}').first()).toBeVisible();
  await expect(page.getByText('platformId ← self').first()).toBeVisible();
  // 左栏标签切换：未归类资产 tab 列出无平台声明命中的资产（fixture 仅自建日检报告），选中后右侧显示明细
  await page.locator('.tab', { hasText: '未归类资产' }).click();
  await expect(page.getByText('/e2e/toolchain-reports/latest.json').first()).toBeVisible();
  await page.locator('.unclassified-item').first().click();
  await expect(page.getByText('未归类资产明细').first()).toBeVisible();
});

test('graph: nodes render and inspector works', async ({ page }) => {
  await page.goto('/graph');
  await expect(page.getByRole('img')).toBeVisible(); // 关系图 svg（顶栏 logo 也是 svg，不能用裸 locator('svg')）
  await page.locator('svg g', { hasText: 'Fronti' }).first().click();
  await expect(page.getByText('关联边')).toBeVisible();
});

test('effective: resolve project + agent', async ({ page }) => {
  await page.goto('/effective');
  await page.locator('.page-actions select').first().waitFor({ state: 'visible', timeout: 10_000 });
  await page.locator('.page-actions select option[value="king-of-likes"]').first().waitFor({ state: 'attached', timeout: 10_000 });
  await page.locator('.page-actions select').first().selectOption('king-of-likes');
  await page.locator('.page-actions select option[value="Fronti"]').first().waitFor({ state: 'attached', timeout: 10_000 });
  await page.locator('.page-actions select').nth(1).selectOption('Fronti');
  await expect(page.locator('.sect').first()).toBeVisible();
  await expect(page.getByText('项目 CLAUDE.md').first()).toBeVisible();
  await expect(page.getByText('解析上下文').first()).toBeVisible();
});

test('custom: REST push accepted and appears', async ({ page }) => {
  await page.goto('/custom');
  await page.locator('textarea').fill(
    JSON.stringify({
      collectedAt: new Date().toISOString(),
      assets: [
        {
          id: 'custom:e2e-pushed',
          kind: 'custom',
          name: 'e2e-pushed',
          attach: { level: 'user' },
          enforcement: 'advisory',
          source: { collector: 'push', path: '/e2e/push' },
          payload: { hello: 'world' },
        },
      ],
    })
  );
  await page.getByRole('button', { name: '提交' }).click();
  await expect(page.getByText('接受 1 个资产')).toBeVisible();
});

test('services: OWN badge on declared name', async ({ page }) => {
  await page.goto('/services');
  const grepaiRow = page.locator('tr', { hasText: 'grepai-watch' }).first();
  await expect(grepaiRow.getByText('OWN', { exact: true }).first()).toBeVisible();
});

test('registry: mgmt section shows declared stats and unmatched', async ({ page }) => {
  await page.goto('/assets?tab=registry');
  await expect(page.getByText('注册管理').first()).toBeVisible();
  await expect(page.getByText('未匹配声明').first()).toBeVisible();
  // 「未登记」中间态随 provenance 退役（ADR-0011）：面板不再存在
  await expect(page.getByText('未登记的自建资产')).toHaveCount(0);
  await expect(page.getByText('未登记清单')).toHaveCount(0);
});

test('registry: reconcile section lists drift and executes dry-run after confirm', async ({ page }) => {
  await page.goto('/assets?tab=registry');
  // 对账区回到注册表切片：非组合资产的差异（指纹/声明/名册）在此显示
  const driftRow = page.locator('.panel-flat').filter({ hasText: 'drift:multica:fronti' }).first();
  await expect(driftRow).toBeVisible();
  await driftRow.getByText('drift:multica:fronti').click(); // 点 key 文本展开（避开行内动作按钮）
  await expect(page.locator('.split-diff-row').first()).toBeVisible(); // 全文对照 diff（SplitDiff 两列）
  await expect(page.getByRole('button', { name: /以 agent instructions 为准/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /以物化 CLAUDE.md 为准/ })).toBeVisible();

  // 写操作必须先过页内确认卡；dry-run 服务端只回显计划
  await page.getByRole('button', { name: /以物化 CLAUDE.md 为准/ }).click();
  const confirm = page.locator('.confirm-card');
  await expect(confirm).toBeVisible();
  await expect(confirm.getByText('执行命令', { exact: false }).first()).toBeVisible();
  await confirm.getByRole('button', { name: '确认执行', exact: true }).click();
  await expect(page.getByText('multica agent update fronti-1', { exact: false }).first()).toBeVisible();

  // 取消确认 → 卡片关闭，不发请求
  await page.getByRole('button', { name: /以 agent instructions 为准/ }).click();
  const cancelCard = page.locator('.confirm-card');
  await expect(cancelCard).toBeVisible();
  await cancelCard.getByRole('button', { name: '取消', exact: true }).click();
  await expect(cancelCard).not.toBeVisible();
});

test('registry: store drift（库 vs 生产）adopt/push 双向 dry-run', async ({ page }) => {
  await page.goto('/assets?tab=registry');
  // start.mjs 预置了 agent:fronti 的 v2 库内副本（hash 与 fixture 生产指纹不符）→ store-drift
  const panel = page.locator('.panel-flat').filter({ hasText: 'store:agent:fronti' }).first();
  await expect(panel).toBeVisible();
  await panel.getByText('store:agent:fronti').click(); // 点 key 文本展开（避开行内动作按钮）
  await expect(panel.getByText('库内真源与生产实测分叉', { exact: false })).toBeVisible();
  await expect(panel.getByText('关联差异', { exact: false })).toBeVisible(); // relatedKeys → drift:multica:fronti
  await expect(panel.getByRole('button', { name: /以生产为准/ })).toBeVisible();
  await expect(panel.getByRole('button', { name: /以库为准/ })).toBeVisible();

  // push（以库为准）→ dry-run 回显 multica 命令，platformId 从 deployment 解析
  await panel.getByRole('button', { name: /以库为准/ }).click();
  const pushCard = page.locator('.confirm-card');
  await expect(pushCard).toBeVisible();
  await pushCard.getByRole('button', { name: '确认执行', exact: true }).click();
  await expect(page.getByText('multica agent update fronti-1 --instructions', { exact: false }).first()).toBeVisible();

  // adopt（以生产为准）→ 页内确认卡 → dry-run 只回显重写库副本，不落盘
  // 放最后：push 动作后整轮重采由 fixture 重建采集态，store-drift 瞬时消失再回来 → 等卡片重新出现
  await expect(panel).toBeVisible({ timeout: 10000 });
  await panel.getByRole('button', { name: /以生产为准/ }).click();
  const adoptCard = page.locator('.confirm-card');
  await expect(adoptCard).toBeVisible();
  await adoptCard.getByRole('button', { name: '确认执行', exact: true }).click();
  await expect(page.getByText('重写库内副本', { exact: false }).first()).toBeVisible();
});

test('registry: stats table + declared inventory', async ({ page }) => {
  await page.goto('/assets?tab=registry');
  await expect(page.getByText('统计表').first()).toBeVisible();
  await expect(page.getByText('已声明清单').filter({ visible: true }).first()).toBeVisible();
  await expect(page.locator('.table').getByText('hook-rule').first()).toBeVisible();
  await expect(page.locator('.table').getByText('revy-testing-skill-check').first()).toBeVisible(); // 已声明清单含规则
  await expect(page.getByText('未声明', { exact: false }).first()).toBeVisible(); // 统计表有未声明列
});

test('files: scanner-produced files deduped by path, declared/undeclared filters', async ({ page }) => {
  await page.goto('/assets?tab=files');
  await expect(page.locator('.page-head h2')).toContainText('文件');
  // 同一 path 多条记录去重为一行：rules-v2.json 承载 2 条 hook-rule 记录
  await expect(page.locator('span[title="/e2e/rules-v2.json"]')).toHaveCount(1);
  const rulesRow = page.locator('.row').filter({ hasText: '/e2e/rules-v2.json' });
  await expect(rulesRow.getByText('hook-rule×2')).toBeVisible(); // kind 构成摘要
  await expect(rulesRow.getByText('自建')).toBeVisible(); // 路径任一记录 declared → 整行自建
  // settings.json 一行且永远未声明（ADR-0011 决策 7）；行上有「声明」按钮（只读断言，不点击）
  const settingsRow = page.locator('.row').filter({ hasText: '/e2e/settings.json' });
  await expect(settingsRow.getByText('未声明')).toBeVisible();
  await expect(settingsRow.getByRole('button', { name: '声明' })).toBeVisible();
  // 两过滤按钮；已声明过滤下 settings.json 行消失，未声明过滤下唯一
  await expect(page.getByRole('button', { name: /全部 \d+/ })).toBeVisible();
  await page.getByRole('button', { name: /已声明 \d+/ }).click();
  await expect(page.locator('span[title="/e2e/settings.json"]')).toHaveCount(0);
  await page.getByRole('button', { name: /未声明 \d+/ }).click();
  await expect(page.locator('span[title="/e2e/settings.json"]')).toHaveCount(1);
});

test('services: EXT badge on undeclared, toggle only on declared user units', async ({ page }) => {
  await page.goto('/services');
  await expect(page.getByText('EXT', { exact: true }).first()).toBeVisible();
  const extRow = page.locator('tr', { hasText: 'external-agent' });
  await expect(extRow.locator('.badge-off', { hasText: '开关' })).toBeVisible();
  const grepaiRow = page.locator('tr', { hasText: 'grepai-watch' });
  await expect(grepaiRow.locator('button', { hasText: '■ 停止' })).toBeVisible();
  // system 级禁用
  const sysRow = page.locator('tr', { hasText: 'toolchain-start-all' });
  await expect(sysRow.getByText('system 级需 root')).toBeVisible();
});

test('services: disabled repo-sync is neutral and has no start/restart', async ({ page }) => {
  await page.goto('/services');
  const disabled = page.locator('tr', { hasText: 'repo-sync · devforge' }).first();
  await expect(disabled.getByText('disabled', { exact: true })).toBeVisible();
  await expect(disabled.getByText('false', { exact: true })).toBeVisible();
  await expect(disabled.getByText('已手动停用（enabled=false）')).toBeVisible();
  await expect(disabled.locator('.badge-off').first()).toBeVisible();
  await expect(disabled.locator('button')).toHaveCount(0);

  const dead = page.locator('tr', { hasText: 'repo-sync · gqt' }).first();
  await expect(dead.getByText('dead', { exact: true })).toBeVisible();
  await expect(dead.getByRole('button', { name: '▶ 启动' })).toBeVisible();
  await expect(dead.getByRole('button', { name: '↻' })).toBeVisible();
  await dead.getByRole('button', { name: '▶ 启动' }).click();
  const startCard = page.locator('.confirm-card');
  await expect(startCard).toBeVisible();
  await startCard.getByRole('button', { name: '确认执行', exact: true }).click();
  await expect(dead.getByText('start ✓')).toBeVisible({ timeout: 10_000 });

  const active = page.locator('tr', { hasText: 'repo-sync · kol' }).first();
  await expect(active.getByText('active', { exact: true })).toBeVisible();
  await expect(active.getByRole('button', { name: '■ 停止' })).toBeVisible();
  await expect(active.getByRole('button', { name: '↻' })).toBeVisible();
});

test('services: dry-run stop returns ok message', async ({ page }) => {
  await page.goto('/services');
  const grepaiRow = page.locator('tr', { hasText: 'grepai-watch' });
  await grepaiRow.locator('button', { hasText: '■ 停止' }).click();
  const stopCard = page.locator('.confirm-card');
  await expect(stopCard).toBeVisible();
  await stopCard.getByRole('button', { name: '确认执行', exact: true }).click();
  await expect(grepaiRow.getByText('stop ✓').first()).toBeVisible({ timeout: 10_000 });
});

test('sse indicator eventually connected', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText('SSE ●')).toBeVisible({ timeout: 15_000 });
});
