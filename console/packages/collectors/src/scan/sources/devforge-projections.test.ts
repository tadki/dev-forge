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
  async function makeTree(env: ReturnType<typeof mkEnv>, truthText = 'v1', projectionText = truthText) {
    const { AssetTree } = await import('../../../../versioning/src/tree.js');
    const { materialize } = await import('../../../../versioning/src/layouts.js');
    const t = AssetTree.open('script:demo', { treeRoot: join(env.home, '.local', 'share', 'dev-forge', 'versioning') });
    t.syncTruth([{ treePath: 'demo.sh', content: truthText }], 'sync: v1');
    t.resetProjectionToTruth('claude-code');
    if (projectionText !== truthText) {
      t.commitProjection('claude-code', [{ treePath: 'demo.sh', content: projectionText }], 'set: edit');
    }
    materialize(t, 'claude-code', env.proj);
    return t;
  }

  it('reports an in-sync projection asset when the version tree agrees with truth', async () => {
    const env = mkEnv('v1');
    await makeTree(env);
    const res = await devforgeProjectionsCollector.collect(makeContext(env.cfg));
    expect(res.assets).toHaveLength(1);
    expect(res.assets[0].payload).toMatchObject({ ref: 'script:demo', drifted: false });
    expect(res.assets[0].tags).toContain('insync');
    rmSync(env.root, { recursive: true, force: true });
  });

  it('without a version tree, sha256 annotation is kept but no drift verdict is fabricated by the scanner', async () => {
    const env = mkEnv('v1');
    writeFileSync(join(env.proj, 'demo.sh'), 'external-edit');
    const res = await devforgeProjectionsCollector.collect(makeContext(env.cfg));
    expect(res.assets).toHaveLength(1);
    expect(res.assets[0].payload).toMatchObject({ ref: 'script:demo', drifted: null });
    expect(res.assets[0].tags).toContain('notree');
    expect((res.assets[0].source as { sha256?: string }).sha256).toBeTruthy();
    expect((res.assets[0].payload as { projectionSha256?: string; truthSha256?: string }).projectionSha256).not.toBe(
      (res.assets[0].payload as { truthSha256?: string }).truthSha256
    );
    expect(res.diagnostics.some((d) => d.level === 'warn' && d.message.includes('[projection]'))).toBe(false);
    rmSync(env.root, { recursive: true, force: true });
  });

  it('detects drift from the version tree and emits a warn diagnostic (verdict: sync or adopt)', async () => {
    const env = mkEnv('v1');
    const t = await makeTree(env, 'v1', 'v2-projection');
    const res = await devforgeProjectionsCollector.collect(makeContext(env.cfg));
    expect(res.assets[0].payload).toMatchObject({ ref: 'script:demo', drifted: true });
    expect(res.assets[0].tags).toContain('drifted');
    const payload = res.assets[0].payload as { treeDrift?: Record<string, unknown> };
    expect(payload.treeDrift).toBeDefined();
    expect(payload.treeDrift!['claude-code']).toMatchObject({ ahead: 1, behind: 0, drifted: true });
    expect(res.diagnostics.some((d) => d.level === 'warn' && d.message.includes('projection/claude-code'))).toBe(true);
    expect(t.tip('truth')).not.toBeNull();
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

  it('marks shared members in payload and warns about adopt impact when the tree reports drift', async () => {
    const env = mkMulti();
    const { AssetTree } = await import('../../../../versioning/src/tree.js');
    const { materialize } = await import('../../../../versioning/src/layouts.js');
    const t = AssetTree.open('autopilot:a', { treeRoot: join(env.home, '.local', 'share', 'dev-forge', 'versioning') });
    t.syncTruth([{ treePath: 'a.py', content: 'a\n' }, { treePath: 'helper.py', content: 'h\n' }], 'sync: v1');
    t.resetProjectionToTruth('multica');
    materialize(t, 'multica', env.projA);
    writeFileSync(join(env.projA, 'helper.py'), 'h-edited\n'); // a 投影改了共享件
    const res = await devforgeProjectionsCollector.collect(makeContext(env.cfg));
    const helperAsset = res.assets.find((x) => (x.payload as { ref: string; truthSha256: string | null }).ref === 'autopilot:a' && (x.payload as { truthPath: string }).truthPath.endsWith('helper.py'));
    expect(helperAsset).toBeDefined();
    expect(helperAsset!.payload).toMatchObject({ shared: true, usedBy: 2, drifted: true });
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

describe('asset model v2: capture & stale chains', () => {
  function mkTreeEnv() {
    const root = mkdtempSync(join(tmpdir(), 'proj-chain-'));
    const home = join(root, 'home');
    const devforge = join(root, 'devforge');
    mkdirSync(join(devforge, 'autopilots'), { recursive: true });
    writeFileSync(join(devforge, 'autopilots', 'a.py'), 'a-v1\n');
    writeFileSync(join(devforge, 'autopilots', 'helper.py'), 'h-v1\n');
    writeFileSync(
      join(devforge, 'forge-registry.json'),
      JSON.stringify({
        entries: {
          'autopilot:a': { kind: 'autopilot', truth_files: ['autopilots/a.py', 'autopilots/helper.py'], proj_rel: 'autopilots/a', strip_prefix: 'autopilots/', platforms: ['multica'], primary_platform: 'multica' },
          'autopilot:b': { kind: 'autopilot', truth_files: ['autopilots/helper.py'], proj_rel: 'autopilots/b', strip_prefix: 'autopilots/', platforms: ['multica'], primary_platform: 'multica' },
        },
      })
    );
    const projA = join(home, '.local', 'share', 'dev-forge', 'projections', 'autopilots', 'a');
    const projB = join(home, '.local', 'share', 'dev-forge', 'projections', 'autopilots', 'b');
    mkdirSync(projA, { recursive: true });
    mkdirSync(projB, { recursive: true });
    writeFileSync(join(projA, 'a.py'), 'a-v1\n');
    writeFileSync(join(projA, 'helper.py'), 'h-v1\n');
    writeFileSync(join(projB, 'helper.py'), 'h-v1\n');
    return { root, home, devforge, cfg: defaultConfig({ home, devforge }), projA, projB, devforge };
  }

  it('external projection edit is captured into the projection branch by the scan tick (write path)', async () => {
    const env = mkTreeEnv();
    const { AssetTree } = await import('../../../../versioning/src/tree.js');
    const { materialize } = await import('../../../../versioning/src/layouts.js');
    const t = AssetTree.open('autopilot:a', { treeRoot: join(env.home, '.local', 'share', 'dev-forge', 'versioning') });
    t.syncTruth([
      { treePath: 'a.py', content: 'a-v1\n' },
      { treePath: 'helper.py', content: 'h-v1\n' },
    ], 'sync: v1');
    t.resetProjectionToTruth('multica');
    materialize(t, 'multica', env.projA);
    // 外部直接改投影文件
    writeFileSync(join(env.projA, 'helper.py'), 'h-external\n');
    await devforgeProjectionsCollector.collect(makeContext(env.cfg));
    // 捕获 = 投影分支 tip 前进（写入版本管理），且 diff truth..projection 可见
    const after = t.tip('projection/multica');
    const base = t.tip('truth');
    expect(after).not.toBeNull();
    expect(after).not.toBe(base);
    const content = t.readFile('projection/multica', 'helper.py');
    expect(content?.toString()).toBe('h-external\n');
    // 重复扫描不刷屏：无新改动 → tip 不再前进
    const before2 = t.tip('projection/multica');
    await devforgeProjectionsCollector.collect(makeContext(env.cfg));
    expect(t.tip('projection/multica')).toBe(before2);
    rmSync(env.root, { recursive: true, force: true });
  });

  it('skips baseline sync when members are missing from store (never writes a partial baseline)', async () => {
    const env = mkTreeEnv();
    const { AssetTree } = await import('../../../../versioning/src/tree.js');
    const t = AssetTree.open('autopilot:a', { treeRoot: join(env.home, '.local', 'share', 'dev-forge', 'versioning') });
    t.syncTruth([{ treePath: 'a.py', content: 'a-v1\n' }, { treePath: 'helper.py', content: 'h-v1\n' }], 'sync: v1');
    const before = t.tip('truth');
    // 库里删掉一个成员 → 扫描 tick 不得用残缺闭包覆盖基线
    rmSync(join(env.devforge, 'autopilots', 'helper.py'), { force: true });
    const res = await devforgeProjectionsCollector.collect(makeContext(env.cfg));
    expect(t.tip('truth')).toBe(before);
    expect(res.diagnostics.some((d) => d.message.includes('跳过缺失成员'))).toBe(true);
    rmSync(env.root, { recursive: true, force: true });
  });

  it('shared-file change in truth marks the other shell drifted at next scan (adopt impact closes the loop)', async () => {
    const env = mkTreeEnv();
    const { AssetTree } = await import('../../../../versioning/src/tree.js');
    const { materialize } = await import('../../../../versioning/src/layouts.js');
    // 两壳各自建树并物化（投影分支 = h-v1）
    const ta = AssetTree.open('autopilot:a', { treeRoot: join(env.home, '.local', 'share', 'dev-forge', 'versioning') });
    ta.syncTruth([{ treePath: 'a.py', content: 'a-v1\n' }, { treePath: 'helper.py', content: 'h-v1\n' }], 'sync: v1');
    ta.resetProjectionToTruth('multica');
    materialize(ta, 'multica', env.projA);
    const tb = AssetTree.open('autopilot:b', { treeRoot: join(env.home, '.local', 'share', 'dev-forge', 'versioning') });
    tb.syncTruth([{ treePath: 'helper.py', content: 'h-v1\n' }], 'sync: v1');
    tb.resetProjectionToTruth('multica');
    materialize(tb, 'multica', env.projB);
    // adopt 已把共享件 helper 推进真源（库 v2），b 壳投影还是 v1 → b 下次扫描必须报 drifted
    writeFileSync(join(env.devforge, 'autopilots', 'helper.py'), 'h-v2\n');
    const res = await devforgeProjectionsCollector.collect(makeContext(env.cfg));
    const bAsset = res.assets.find((x) => (x.payload as { ref?: string; truthPath?: string }).ref === 'autopilot:b' && (x.payload as { truthPath?: string }).truthPath?.endsWith('helper.py'));
    expect(bAsset).toBeDefined();
    expect((bAsset!.payload as { drifted: boolean | null }).drifted).toBe(true);
    expect(res.diagnostics.some((d) => d.level === 'warn' && d.message.includes('autopilot:b') && d.message.includes('分叉') && d.message.includes('共享件'))).toBe(true);
    rmSync(env.root, { recursive: true, force: true });
  });
});
