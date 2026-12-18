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

describe('asset model v2: closure signals', () => {
  function mkMulti() {
    const root = mkdtempSync(join(tmpdir(), 'proj-v2-'));
    const home = join(root, 'home');
    const devforge = join(root, 'devforge');
    mkdirSync(join(devforge, 'autopilots'), { recursive: true });
    writeFileSync(join(devforge, 'autopilots', 'a.py'), 'a\n');
    writeFileSync(join(devforge, 'autopilots', 'helper.py'), 'h\n');
    writeFileSync(
      join(devforge, 'forge-registry.json'),
      JSON.stringify({
        entries: {
          'autopilot:a': { kind: 'autopilot', truth_files: ['autopilots/a.py', 'autopilots/helper.py'], proj_rel: 'autopilots/a', strip_prefix: 'autopilots/', platforms: ['multica'] },
          'autopilot:b': { kind: 'autopilot', truth_files: ['autopilots/helper.py'], proj_rel: 'autopilots/b', strip_prefix: 'autopilots/', platforms: ['multica'] },
        },
      })
    );
    const projA = join(home, '.local', 'share', 'dev-forge', 'projections', 'autopilots', 'a');
    const projB = join(home, '.local', 'share', 'dev-forge', 'projections', 'autopilots', 'b');
    mkdirSync(projA, { recursive: true });
    mkdirSync(projB, { recursive: true });
    writeFileSync(join(projA, 'a.py'), 'a\n');
    writeFileSync(join(projA, 'helper.py'), 'h\n');
    writeFileSync(join(projB, 'helper.py'), 'h\n');
    const cfg = defaultConfig({ home, devforge });
    return { root, home, devforge, cfg, projA, projB };
  }

  it('flags missing member when a projected closure file is absent from projection', async () => {
    const env = mkMulti();
    // 删掉 a 投影里的 helper.py（未物化）
    execFileSync('rm', ['-f', join(env.projA, 'helper.py')]);
    const res = await devforgeProjectionsCollector.collect(makeContext(env.cfg));
    expect(res.diagnostics.some((d) => d.level === 'warn' && d.message.includes('未物化') && d.message.includes('helper.py'))).toBe(true);
    rmSync(env.root, { recursive: true, force: true });
  });

  it('marks shared members in payload and warns about adopt impact for shared drift', async () => {
    const env = mkMulti();
    writeFileSync(join(env.projA, 'helper.py'), 'h-edited\n'); // a 投影改了共享件
    const res = await devforgeProjectionsCollector.collect(makeContext(env.cfg));
    const helperAsset = res.assets.find((x) => (x.payload as { ref: string; truthSha256: string | null }).ref === 'autopilot:a' && (x.payload as { truthPath: string }).truthPath.endsWith('helper.py'));
    expect(helperAsset).toBeDefined();
    expect(helperAsset!.payload).toMatchObject({ shared: true, usedBy: 2 });
    expect(res.diagnostics.some((d) => d.level === 'warn' && d.message.includes('共享件') && d.message.includes('autopilot:b'))).toBe(true);
    rmSync(env.root, { recursive: true, force: true });
  });
});

describe('asset model v2: store-missing signal', () => {
  it('warns when a declared member is missing from the assets store', async () => {
    const root = mkdtempSync(join(tmpdir(), 'proj-storemiss-'));
    const home = join(root, 'home');
    const devforge = join(root, 'devforge');
    mkdirSync(join(devforge, 'autopilots'), { recursive: true });
    writeFileSync(join(devforge, 'autopilots', 'a.py'), 'a\n');
    writeFileSync(
      join(devforge, 'forge-registry.json'),
      JSON.stringify({ entries: { 'autopilot:a': { truth_files: ['autopilots/a.py', 'autopilots/gone.py'], proj_rel: 'autopilots/a', strip_prefix: 'autopilots/' } } })
    );
    const proj = join(home, '.local', 'share', 'dev-forge', 'projections', 'autopilots', 'a');
    mkdirSync(proj, { recursive: true });
    writeFileSync(join(proj, 'a.py'), 'a\n');
    const res = await devforgeProjectionsCollector.collect(makeContext(defaultConfig({ home, devforge })));
    expect(res.diagnostics.some((d) => d.level === 'warn' && d.message.includes('库中缺失') && d.message.includes('gone.py'))).toBe(true);
    rmSync(root, { recursive: true, force: true });
  });
});
