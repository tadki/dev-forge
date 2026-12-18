import { expect, test } from '@playwright/test';

const TOKEN = 'e2e-token-123';

async function login(page: import('@playwright/test').Page): Promise<void> {
  await page.goto('/');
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

test('version tree: list → sync truth → materialize → capture edit → drift → adopt → replay', async ({ page }) => {
  await page.goto('/versions'); // 旧路由 → 重定向 /assets?tab=versions
  await expect(page.locator('.page-head h1')).toContainText('资产');
  await expect(page.locator('.tab.active')).toContainText('版本树');

  // 选择 fixture 资产
  await page.getByRole('button', { name: 'script:demo' }).click();
  // 初始：无版本树 → 同步真源按钮可用
  await page.getByRole('button', { name: '同步真源（assets → truth）' }).click();
  await page.locator('.confirm-card').getByRole('button', { name: '确认执行' }).click();
  await expect(page.getByText('与真源一致').first()).toBeVisible({ timeout: 10_000 });

  // 历史树出现 truth 提交
  await expect(page.getByText('sync: from truth').first()).toBeVisible();
  await expect(page.locator('.badge', { hasText: 'truth' }).first()).toBeVisible();

  // 物化 multica 指针（主平台）
  const mcRow = page.locator('tr', { hasText: 'multica' }).first();
  await mcRow.getByRole('button', { name: '物化' }).click();
  await page.locator('.confirm-card').getByRole('button', { name: '确认执行' }).click();
  await expect(page.getByText(/已物化 multica/)).toBeVisible({ timeout: 10_000 });

  // 外部改动 → 捕获 → 漂移呈现（该平台漂移 + diff 区出现）
  const fs = await import('node:fs');
  const projPath = new URL('./test-results/projections/scripts/demo/demo.sh', import.meta.url).pathname;
  fs.writeFileSync(projPath, '#!/bin/bash\necho edited-by-e2e\n');
  await page.locator('tr', { hasText: 'multica' }).first().getByRole('button', { name: '捕获改动' }).click();
  await page.locator('.confirm-card').getByRole('button', { name: '确认执行' }).click();
  await expect(page.getByText(/漂移（投影 \+1/).first()).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText(/edited-by-e2e/)).toBeVisible();

  // 采纳为真源 → 漂移消失
  await page.locator('tr', { hasText: 'multica' }).first().getByRole('button', { name: '采纳为真源' }).click();
  await page.locator('.confirm-card').getByRole('button', { name: '确认执行' }).click();
  await expect(page.getByText('与真源一致').first()).toBeVisible({ timeout: 10_000 });
});
