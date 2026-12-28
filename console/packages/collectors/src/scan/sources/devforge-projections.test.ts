import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Asset } from '@forge/schema';
import { makeContext } from '../../core/types.js';
import { defaultConfig } from '../../core/config.js';
import { wrappedFiles } from '../../core/store-content.js';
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

  it('emits no projection assets (projections are not assets); in-sync tree produces no drift warn', async () => {
    const env = mkEnv('v1');
    await makeTree(env);
    const res = await devforgeProjectionsCollector.collect(makeContext(env.cfg));
    expect(res.assets).toHaveLength(0);
    expect(res.diagnostics.some((d) => d.level === 'warn' && d.message.includes('分叉'))).toBe(false);
    rmSync(env.root, { recursive: true, force: true });
  });

  it('without a version tree, scanner fabricates no drift verdict and emits no assets', async () => {
    const env = mkEnv('v1');
    writeFileSync(join(env.proj, 'demo.sh'), 'external-edit');
    const res = await devforgeProjectionsCollector.collect(makeContext(env.cfg));
    expect(res.assets).toHaveLength(0);
    expect(res.diagnostics.some((d) => d.level === 'warn' && d.message.includes('[projection]'))).toBe(false);
    rmSync(env.root, { recursive: true, force: true });
  });

  it('detects drift from the version tree and emits a warn diagnostic (verdict: sync or adopt)', async () => {
    const env = mkEnv('v1');
    const t = await makeTree(env, 'v1', 'v2-projection');
    const res = await devforgeProjectionsCollector.collect(makeContext(env.cfg));
    expect(res.assets).toHaveLength(0);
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

  it('warns about adopt impact for shared members when the tree reports drift', async () => {
    const env = mkMulti();
    const { AssetTree } = await import('../../../../versioning/src/tree.js');
    const { materialize } = await import('../../../../versioning/src/layouts.js');
    const t = AssetTree.open('autopilot:a', { treeRoot: join(env.home, '.local', 'share', 'dev-forge', 'versioning') });
    t.syncTruth([{ treePath: 'a.py', content: 'a\n' }, { treePath: 'helper.py', content: 'h\n' }], 'sync: v1');
    t.resetProjectionToTruth('multica');
    materialize(t, 'multica', env.projA);
    writeFileSync(join(env.projA, 'helper.py'), 'h-edited\n'); // a 投影改了共享件
    const res = await devforgeProjectionsCollector.collect(makeContext(env.cfg));
    expect(res.assets).toHaveLength(0);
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
    expect(res.assets).toHaveLength(0);
    expect(res.diagnostics.some((d) => d.level === 'warn' && d.message.includes('autopilot:b') && d.message.includes('分叉') && d.message.includes('共享件'))).toBe(true);
    rmSync(env.root, { recursive: true, force: true });
  });

  it('truth sync commit subject pins assets HEAD sha (not no-commit)', async () => {
    const env = mkEnv('v1');
    const { AssetTree } = await import('../../../../versioning/src/tree.js');
    const { materialize } = await import('../../../../versioning/src/layouts.js');
    const treeRoot = join(env.home, '.local', 'share', 'dev-forge', 'versioning');
    const t = AssetTree.open('script:demo', { treeRoot });
    t.syncTruth([{ treePath: 'demo.sh', content: 'v1' }], 'sync: v1');
    t.resetProjectionToTruth('claude-code');
    materialize(t, 'claude-code', env.proj);
    execFileSync('git', ['init', '-q'], { cwd: env.devforge });
    execFileSync('git', ['add', '-A'], { cwd: env.devforge });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@l', 'commit', '-qm', 'assets init'], { cwd: env.devforge });
    const sha = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: env.devforge, encoding: 'utf8' }).trim();
    writeFileSync(join(env.devforge, 'scripts', 'demo.sh'), 'v2');
    await devforgeProjectionsCollector.collect(makeContext(env.cfg));
    expect(t.log('truth', 1)[0]?.subject).toBe(`sync: from truth assets@${sha}`);
    rmSync(env.root, { recursive: true, force: true });
  });
});

describe('asset model v2: wrapped kind capture (Phase C3)', () => {
  function mkAgent(instructions: string): Asset {
    return {
      id: 'agent:archi',
      kind: 'agent',
      name: 'archi',
      summary: '',
      attach: { level: 'user' },
      enforcement: 'enforced',
      platforms: ['multica'],
      tags: [],
      enabled: true,
      source: { collector: 'multica', path: 'multica://agents/a1' },
      payload: {
        instructions,
        description: 'demo agent',
        model: 'sonnet',
        thinkingLevel: 'high',
        skills: [],
        disabledRuntimeSkills: [],
        mcp: {},
        customArgs: [],
      },
    } as Asset;
  }

  function mkWrappedEnv(initial: Asset, wrappedDir: string) {
    const root = mkdtempSync(join(tmpdir(), 'proj-wrapped-'));
    const home = join(root, 'home');
    const devforge = join(root, 'devforge');
    mkdirSync(join(devforge, wrappedDir), { recursive: true });
    const files = wrappedFiles(initial);
    for (const f of files) writeFileSync(join(devforge, wrappedDir, f.treePath), f.content);
    const entry = {
      kind: initial.kind,
      name: initial.name,
      truth_files: files.map((f) => `${wrappedDir}/${f.treePath}`),
      platforms: ['multica'],
    };
    writeFileSync(
      join(devforge, 'forge-registry.json'),
      JSON.stringify({ entries: { [initial.id]: entry } })
    );
    const cfg = defaultConfig({ home, devforge });
    const treeRoot = join(home, '.local', 'share', 'dev-forge', 'versioning');
    return { root, home, devforge, cfg, treeRoot };
  }

  function collectWith(env: ReturnType<typeof mkWrappedEnv>, assets: Asset[]) {
    return devforgeProjectionsCollector.collect({
      ...makeContext(env.cfg),
      shadowAssets: () => assets,
    } as never);
  }

  it('establishes truth + projection branches, captures payload changes, and stays idempotent', async () => {
    const env = mkWrappedEnv(mkAgent('v1 instructions'), 'agents/archi');
    const { AssetTree } = await import('../../../../versioning/src/tree.js');
    const t = AssetTree.open('agent:archi', { treeRoot: env.treeRoot });

    await collectWith(env, [mkAgent('v1 instructions')]);
    expect(t.tip('truth')).not.toBeNull();
    expect(t.tip('projection/multica')).not.toBeNull();
    expect(t.readFile('truth', 'agent.md')!.toString()).toBe('v1 instructions');
    expect(t.readFile('projection/multica', 'agent.md')!.toString()).toBe('v1 instructions');

    const truthBefore = t.tip('truth');
    const projBefore = t.tip('projection/multica');
    await collectWith(env, [mkAgent('v2 instructions')]);
    expect(t.tip('truth')).toBe(truthBefore);
    expect(t.tip('projection/multica')).not.toBe(projBefore);
    expect(t.readFile('projection/multica', 'agent.md')!.toString()).toBe('v2 instructions');
    expect(t.readFile('truth', 'agent.md')!.toString()).toBe('v1 instructions');

    const projAfter = t.tip('projection/multica');
    await collectWith(env, [mkAgent('v2 instructions')]);
    expect(t.tip('projection/multica')).toBe(projAfter);
    rmSync(env.root, { recursive: true, force: true });
  });

  it('skips truth baseline sync with a note when a wrapper member is missing from assets', async () => {
    const env = mkWrappedEnv(mkAgent('v1 instructions'), 'agents/archi');
    const { AssetTree } = await import('../../../../versioning/src/tree.js');
    const t = AssetTree.open('agent:archi', { treeRoot: env.treeRoot });
    t.syncTruth(
      wrappedFiles(mkAgent('v1 instructions')).map((f) => ({ treePath: f.treePath, content: f.content })),
      'sync: v1'
    );
    const before = t.tip('truth');
    rmSync(join(env.devforge, 'agents', 'archi', 'agent.json'));

    const res = await collectWith(env, [mkAgent('v1 instructions')]);
    expect(t.tip('truth')).toBe(before);
    expect(res.diagnostics.some((d) => d.message.includes('跳过缺失成员') && d.message.includes('agent.json'))).toBe(true);
    rmSync(env.root, { recursive: true, force: true });
  });

  it('refuses to capture truncated multica agent instructions and emits a warn diagnostic', async () => {
    const env = mkWrappedEnv(mkAgent('v1 instructions'), 'agents/archi');
    const { AssetTree } = await import('../../../../versioning/src/tree.js');
    const t = AssetTree.open('agent:archi', { treeRoot: env.treeRoot });
    const truncated = mkAgent('head\n…(截断)');

    const res = await collectWith(env, [truncated]);
    expect(t.tip('truth')).not.toBeNull();
    expect(t.tip('projection/multica')).toBeNull();
    expect(res.diagnostics.some((d) => d.level === 'warn' && d.message.includes('截断') && d.message.includes('projection/multica'))).toBe(true);
    rmSync(env.root, { recursive: true, force: true });
  });

  it('captures redacted mcp-endpoint wrapped view normally', async () => {
    const endpoint = {
      id: 'mcp-endpoint:multica-archi-demo',
      kind: 'mcp-endpoint',
      name: 'demo',
      summary: '',
      attach: { level: 'agent', ref: 'archi' },
      enforcement: 'enforced',
      platforms: ['multica'],
      tags: [],
      enabled: true,
      source: { collector: 'multica', path: 'multica://agents/a1' },
      payload: {
        transport: 'stdio',
        command: 'npx',
        args: ['demo-mcp'],
        config: { env: { API_KEY: '«redacted»' } },
        perAgent: true,
      },
    } as Asset;
    const env = mkWrappedEnv(endpoint, 'endpoints/multica-archi-demo');
    const { AssetTree } = await import('../../../../versioning/src/tree.js');
    const t = AssetTree.open('mcp-endpoint:multica-archi-demo', { treeRoot: env.treeRoot });

    const res = await collectWith(env, [endpoint]);
    expect(t.tip('projection/multica')).not.toBeNull();
    expect(t.readFile('projection/multica', 'endpoint.json')!.toString()).toBe(
      wrappedFiles(endpoint)[0].content
    );
    expect(res.diagnostics.some((d) => d.level === 'warn')).toBe(false);
    rmSync(env.root, { recursive: true, force: true });
  });
});
