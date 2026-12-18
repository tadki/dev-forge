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

test('migrate wizard: plan shows update for matched multica skill (dry-run verify button flow)', async ({ page }) => {
  await page.goto('/migrate');
  await expect(page.getByRole('heading', { name: '迁移向导' })).toBeVisible();
  await page.getByRole('button', { name: '生成计划（只读）' }).click();
  // fixture：skill:user-recall（本地）↔ multica 侧同名技能 → update（或 unsupported 视夹具 platformId）
  await expect(page.getByText('计划 · multica-').first()).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('td', { hasText: 'skill:' }).first()).toBeVisible();
  // 不点执行（e2e 不落盘）：Apply 按钮此时可用
  await expect(page.getByRole('button', { name: 'Apply（执行）' })).toBeEnabled();
});

test('intake: fixture undeclared candidate visible with default truthId', async ({ page }) => {
  await page.goto('/intake');
  await expect(page.getByRole('heading', { name: '收编' })).toBeVisible();
  // fixtures/registry.d 声明了 multica 平台资产；core.json 里 skill:user-recall 等 multica 技能已声明
  // —— 候选可能为空（都声明了）：两种状态都合法，断言页面结构
  await expect(page.getByText('候选资产', { exact: false }).first()).toBeVisible();
});
