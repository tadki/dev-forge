// 模块级 e2e（Owner 2026-12-17：完整模块用 e2e 钉死）——迁移引擎全周期：
// plan → apply（写文件/备份）→ 重 apply（skip 幂等）→ 改内容重 plan/apply（update）→ rollback（还原）
// → 重复 rollback 拒绝。全程真实临时目录 + 假 exec，不触真源/平台。
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_PLATFORMS } from '@forge/collectors';
import { buildMigrationPlan, applyPlan, rollback, type MigrateAssetLite } from './index.js';

let root = '';
let auditDir = '';

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'migrate-e2e-'));
  auditDir = join(root, 'audit');
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

function lite(id: string, over: Partial<MigrateAssetLite> = {}): MigrateAssetLite {
  return {
    id,
    kind: 'skill',
    name: id.slice(id.indexOf(':') + 1),
    platforms: ['claude-code'],
    path: join(root, id.replace(':', '-')),
    content: 'v1-body',
    ...over,
  };
}

describe('migrate module e2e: plan → apply → skip → update → rollback', () => {
  it('runs the full lifecycle with real files and audit receipts', async () => {
    const targetA = join(root, 'skill-alpha');
    // —— 1) create：目标侧没有 alpha/beta；agent kind 在 claude-code 适用
    const lites = [
      lite('skill:alpha', { content: 'alpha body v1' }),
      lite('skill:beta', { content: 'beta body v1' }),
      { ...lite('agent:fronti', { content: 'instructions body' }), kind: 'agent' },
    ];
    const plan1 = buildMigrationPlan({ assets: lites, targetPlatform: 'claude-code' }, { platforms: DEFAULT_PLATFORMS, target: {}, now: new Date('2026-12-17T00:00:00Z') });
    expect(plan1.summary).toMatchObject({ total: 3, create: 3, update: 0, skip: 0, unsupported: 0 });

    const r1 = await applyPlan(plan1, { content: (id) => (lites.find((l) => l.id === id)?.content ?? null), exec: async () => ({ ok: true, stdout: '', stderr: '' }), auditDir });
    expect(r1.ok).toBe(true);
    expect(readFileSync(targetA, 'utf8')).toBe('alpha body v1');
    // 新建文件无备份
    expect(r1.backups.every((b) => b.backup === null)).toBe(true);
    // 审计回执 1 份
    expect(readdirSync(auditDir)).toHaveLength(1);

    // —— 2) 幂等：同样内容重新 plan → 全部 skip；apply 零副作用、零新文件
    const plan2 = buildMigrationPlan({ assets: lites, targetPlatform: 'claude-code' }, { platforms: DEFAULT_PLATFORMS, target: Object.fromEntries(lites.map((l) => [l.id, { content: l.content }])), now: new Date('2026-12-17T00:01:00Z') });
    expect(plan2.summary.skip).toBe(3);
    const r2 = await applyPlan(plan2, { content: () => null, exec: async () => ({ ok: true, stdout: '', stderr: '' }), auditDir });
    expect(r2.ok).toBe(true);
    expect(readdirSync(auditDir)).toHaveLength(2); // skip 也留回执（无审计的执行不存在）

    // —— 3) update：alpha 改内容 → plan=update → apply 覆盖 + 备份旧版
    const changed = [lite('skill:alpha', { content: 'alpha body v2' })];
    const plan3 = buildMigrationPlan(
      { assets: changed, targetPlatform: 'claude-code' },
      { platforms: DEFAULT_PLATFORMS, target: { 'skill:alpha': { content: 'alpha body v1' } }, now: new Date('2026-12-17T00:02:00Z') }
    );
    expect(plan3.items[0].action).toBe('update');
    const r3 = await applyPlan(plan3, { content: () => 'alpha body v2', exec: async () => ({ ok: true, stdout: '', stderr: '' }), auditDir });
    expect(r3.ok).toBe(true);
    expect(readFileSync(targetA, 'utf8')).toBe('alpha body v2');
    expect(r3.backups).toHaveLength(1);
    expect(r3.backups[0].backup).not.toBeNull();
    expect(readFileSync(r3.backups[0].backup!, 'utf8')).toBe('alpha body v1');

    // —— 4) rollback：v2 → v1 还原；回执标记 rolledBackAt；重复回滚拒绝
    const rb = await rollback(r3.auditId, { auditDir });
    expect(rb.ok).toBe(true);
    expect(rb.restored).toBe(1);
    expect(readFileSync(targetA, 'utf8')).toBe('alpha body v1');
    const receipt = JSON.parse(readFileSync(join(auditDir, `${r3.auditId}.json`), 'utf8')) as { rolledBackAt?: string };
    expect(receipt.rolledBackAt).toBeTruthy();
    const rb2 = await rollback(r3.auditId, { auditDir });
    expect(rb2.ok).toBe(false);
    expect(rb2.output).toContain('拒绝重复回滚');
  });

  it('rolls back newly created files by deleting them (create-then-revert leaves no trace)', async () => {
    const target = join(root, 'skill-fresh');
    expect(existsSync(target)).toBe(false);
    const plan = buildMigrationPlan(
      { assets: [lite('skill:fresh', { content: 'fresh body' })], targetPlatform: 'claude-code' },
      { platforms: DEFAULT_PLATFORMS, target: {} }
    );
    const applied = await applyPlan(plan, { content: () => 'fresh body', exec: async () => ({ ok: true, stdout: '', stderr: '' }), auditDir });
    expect(applied.ok).toBe(true);
    expect(existsSync(target)).toBe(true);

    const rb = await rollback(applied.auditId, { auditDir });
    expect(rb.ok).toBe(true);
    expect(rb.deleted).toBe(1);
    expect(existsSync(target)).toBe(false);
  });
});
