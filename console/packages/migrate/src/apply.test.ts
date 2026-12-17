import { describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_PLATFORMS } from '@forge/collectors';
import { buildMigrationPlan, type MigrateAssetLite } from './plan.js';
import { applyPlan, rollback } from './apply.js';

function lite(id: string, kind: string, over: Partial<MigrateAssetLite> = {}): MigrateAssetLite {
  return {
    id,
    kind,
    name: id.slice(id.indexOf(':') + 1),
    platforms: ['claude-code'],
    path: `/tmp/migrate-test/${id.replace(':', '-')}.md`,
    content: 'body',
    ...over,
  };
}

describe('applyPlan', () => {
  it('executes file-write steps: resolves content, backs up existing target, writes file, records audit', async () => {
    const root = mkdtempSync(join(tmpdir(), 'migrate-apply-'));
    const auditDir = join(root, 'audit');
    writeFileSync('/tmp/migrate-test/existing.md', 'old content');

    const assets = [lite('skill:alpha', 'skill', { content: 'new content', path: '/tmp/migrate-test/existing.md' })];
    const plan = buildMigrationPlan({ assets, targetPlatform: 'claude-code' }, { platforms: DEFAULT_PLATFORMS, target: { 'skill:alpha': { content: 'old content' } } });

    const executed: string[][] = [];
    const result = await applyPlan(plan, {
      content: (assetId) => (assetId === 'skill:alpha' ? 'new content' : null),
      exec: async (cmd) => {
        executed.push(cmd);
        return { ok: true, stdout: 'ok', stderr: '' };
      },
      auditDir,
    });

    expect(result.ok).toBe(true);
    expect(readFileSync('/tmp/migrate-test/existing.md', 'utf8')).toBe('new content');
    expect(result.backups).toHaveLength(1);
    expect(existsSync(result.backups[0].backup)).toBe(true);
    expect(readFileSync(result.backups[0].backup, 'utf8')).toBe('old content');
    // 审计回执落盘
    const files = readdirSync(auditDir);
    expect(files.some((f) => f.endsWith('.json'))).toBe(true);
    rmSync(root, { recursive: true, force: true });
  });

  it('executes command steps through the injected exec with {content} resolved', async () => {
    const root = mkdtempSync(join(tmpdir(), 'migrate-apply-'));
    const auditDir = join(root, 'audit');
    const assets = [lite('skill:a', 'skill', { platforms: ['multica'], content: 'NEW' })];
    const plan = buildMigrationPlan(
      { assets, targetPlatform: 'multica' },
      { platforms: DEFAULT_PLATFORMS, target: { 'skill:a': { content: 'OLD' } }, platformIds: { 'skill:a': 'pid-1' } }
    );
    let received: { cmd: string[]; content: string } | null = null;
    const result = await applyPlan(plan, {
      content: () => 'NEW',
      exec: async (cmd) => {
        received = { cmd, content: cmd[cmd.length - 1] };
        return { ok: true, stdout: 'updated', stderr: '' };
      },
      auditDir,
    });

    expect(result.ok).toBe(true);
    expect(received).not.toBeNull();
    expect(received!.cmd.slice(0, 4)).toEqual(['multica', 'skill', 'update', 'pid-1']);
    expect(received!.content).toBe('NEW');
    rmSync(root, { recursive: true, force: true });
  });

  it('stops at first failing step, records partial results, still writes the audit receipt', async () => {
    const root = mkdtempSync(join(tmpdir(), 'migrate-apply-'));
    const auditDir = join(root, 'audit');
    writeFileSync('/tmp/migrate-test/fail.md', 'before');
    const assets = [lite('skill:a', 'skill', { content: 'v1', path: '/tmp/migrate-test/fail.md' })];
    const plan = buildMigrationPlan({ assets, targetPlatform: 'claude-code' }, { platforms: DEFAULT_PLATFORMS, target: {} });
    // 内容解析失败 → file-write 无法执行
    const result = await applyPlan(plan, {
      content: () => null,
      exec: async () => ({ ok: true, stdout: '', stderr: '' }),
      auditDir,
    });
    expect(result.ok).toBe(false);
    expect(result.results[0].ok).toBe(false);
    expect(result.results[0].output).toContain('内容不可用');
    expect(readdirSync(auditDir).length).toBe(1);
    rmSync(root, { recursive: true, force: true });
  });

  it('dry-run plans without side effects and writes no audit', async () => {
    const root = mkdtempSync(join(tmpdir(), 'migrate-apply-'));
    const auditDir = join(root, 'audit');
    writeFileSync('/tmp/migrate-test/dry.md', 'orig');
    const assets = [lite('skill:a', 'skill', { content: 'v2', path: '/tmp/migrate-test/dry.md' })];
    const plan = buildMigrationPlan({ assets, targetPlatform: 'claude-code' }, { platforms: DEFAULT_PLATFORMS, target: { 'skill:a': { content: 'orig' } } });
    const result = await applyPlan(plan, {
      content: () => 'v2',
      exec: async () => ({ ok: true, stdout: '', stderr: '' }),
      auditDir,
      dryRun: true,
    });
    expect(result.ok).toBe(true);
    expect(readFileSync('/tmp/migrate-test/dry.md', 'utf8')).toBe('orig');
    expect(existsSync(auditDir)).toBe(false);
    expect(result.results[0].output).toContain('dry-run');
    rmSync(root, { recursive: true, force: true });
  });

  it('skips items without steps and reports them as skipped (not executed)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'migrate-apply-'));
    const auditDir = join(root, 'audit');
    const assets = [lite('skill:same', 'skill', { content: 'same' })];
    const plan = buildMigrationPlan({ assets, targetPlatform: 'claude-code' }, { platforms: DEFAULT_PLATFORMS, target: { 'skill:same': { content: 'same' } } });
    let execCalls = 0;
    const result = await applyPlan(plan, {
      content: () => 'same',
      exec: async () => {
        execCalls++;
        return { ok: true, stdout: '', stderr: '' };
      },
      auditDir,
    });
    expect(result.ok).toBe(true);
    expect(execCalls).toBe(0);
    expect(result.results).toHaveLength(1);
    expect(result.results[0].output).toContain('skip');
    rmSync(root, { recursive: true, force: true });
  });
});

describe('rollback', () => {
  it('restores the original file from the recorded backup', async () => {
    const root = mkdtempSync(join(tmpdir(), 'migrate-rb-'));
    const auditDir = join(root, 'audit');
    writeFileSync('/tmp/migrate-test/rb.md', 'original');
    const assets = [lite('skill:x', 'skill', { content: 'changed', path: '/tmp/migrate-test/rb.md' })];
    const plan = buildMigrationPlan({ assets, targetPlatform: 'claude-code' }, { platforms: DEFAULT_PLATFORMS, target: { 'skill:x': { content: 'original' } } });
    const applied = await applyPlan(plan, {
      content: () => 'changed',
      exec: async () => ({ ok: true, stdout: '', stderr: '' }),
      auditDir,
    });
    expect(applied.ok).toBe(true);
    expect(readFileSync('/tmp/migrate-test/rb.md', 'utf8')).toBe('changed');

    const rb = await rollback(applied.auditId, { auditDir });
    expect(rb.ok).toBe(true);
    expect(readFileSync('/tmp/migrate-test/rb.md', 'utf8')).toBe('original');
    rmSync(root, { recursive: true, force: true });
  });

  it('deletes files that were newly created (no backup) on rollback', async () => {
    const root = mkdtempSync(join(tmpdir(), 'migrate-rb-'));
    const auditDir = join(root, 'audit');
    const assets = [lite('skill:new', 'skill', { content: 'fresh' })];
    const plan = buildMigrationPlan({ assets, targetPlatform: 'claude-code' }, { platforms: DEFAULT_PLATFORMS, target: {} });
    const applied = await applyPlan(plan, {
      content: () => 'fresh',
      exec: async () => ({ ok: true, stdout: '', stderr: '' }),
      auditDir,
    });
    expect(applied.ok).toBe(true);
    expect(existsSync('/tmp/migrate-test/skill-new.md')).toBe(true);
    const rb = await rollback(applied.auditId, { auditDir });
    expect(rb.ok).toBe(true);
    expect(existsSync('/tmp/migrate-test/skill-new.md')).toBe(false);
    rmSync(root, { recursive: true, force: true });
  });
});
