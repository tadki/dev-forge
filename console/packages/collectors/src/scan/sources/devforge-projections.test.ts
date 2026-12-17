import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeContext } from '../../core/types.js';
import { defaultConfig } from '../../core/config.js';
import { devforgeProjectionsCollector } from './devforge-projections.js';

function mkEnv(truthText: string) {
  const root = mkdtempSync(join(tmpdir(), 'proj-collector-'));
  const home = join(root, 'home');
  const devforge = join(root, 'devforge');
  mkdirSync(join(devforge, 'scripts'), { recursive: true });
  writeFileSync(join(devforge, 'scripts', 'demo.sh'), truthText);
  writeFileSync(
    join(devforge, 'forge-registry.json'),
    JSON.stringify({ entries: { 'script:demo': { kind: 'script', name: 'demo', truth_files: ['scripts/demo.sh'], proj_rel: 'scripts/demo', platforms: ['claude-code'] } } })
  );
  const proj = join(home, '.local', 'share', 'dev-forge', 'projections', 'scripts', 'demo');
  mkdirSync(proj, { recursive: true });
  writeFileSync(join(proj, 'demo.sh'), truthText);
  const cfg = defaultConfig({ home, devforge });
  return { root, home, devforge, cfg, proj };
}

describe('devforge-projections collector', () => {
  it('reports in-sync projection asset', async () => {
    const env = mkEnv('v1');
    const ctx = makeContext(env.cfg);
    const res = await devforgeProjectionsCollector.collect(ctx);
    expect(res.assets).toHaveLength(1);
    expect(res.assets[0].payload).toMatchObject({ ref: 'script:demo', drifted: false });
    expect(res.assets[0].tags).toContain('insync');
    rmSync(env.root, { recursive: true, force: true });
  });

  it('detects drift from truth and emits a warn diagnostic (verdict: sync or adopt)', async () => {
    const env = mkEnv('v1');
    writeFileSync(join(env.proj, 'demo.sh'), 'external-edit');
    const ctx = makeContext(env.cfg);
    const res = await devforgeProjectionsCollector.collect(ctx);
    expect(res.assets[0].payload).toMatchObject({ ref: 'script:demo', drifted: true });
    expect(res.assets[0].tags).toContain('drifted');
    expect(res.diagnostics.some((d) => d.level === 'warn' && d.message.includes('[projection]'))).toBe(true);
    rmSync(env.root, { recursive: true, force: true });
  });

  it('tree-aware: when the asset has a git version tree, reports branch drift too', async () => {
    const env = mkEnv('v1');
    // 建版本树：truth + projection/claude-code 分支，投影分支内容与 truth 不同
    const { AssetTree } = await import('../../../../versioning/src/tree.js');
    const { materialize } = await import('../../../../versioning/src/layouts.js');
    const t = AssetTree.open('script:demo', { treeRoot: join(env.home, '.local', 'share', 'dev-forge', 'versioning') });
    t.syncTruth([{ treePath: 'demo.sh', content: 'v1' }], 'sync: v1');
    t.resetProjectionToTruth('claude-code');
    t.commitProjection('claude-code', [{ treePath: 'demo.sh', content: 'v2-projection' }], 'set: edit');
    // 投影目录与投影分支一致（扫描器不会误捕「外部改动」）
    materialize(t, 'claude-code', env.proj);

    const ctx = makeContext(env.cfg);
    const res = await devforgeProjectionsCollector.collect(ctx);
    const payload = res.assets[0].payload as { shortcut?: string; treeDrift?: Record<string, unknown> };
    expect(payload.treeDrift).toBeDefined();
    expect(payload.treeDrift!['claude-code']).toMatchObject({ ahead: 1, behind: 0, drifted: true });
    expect(res.diagnostics.some((d) => d.message.includes('projection/claude-code'))).toBe(true);
    rmSync(env.root, { recursive: true, force: true });
  });
});
