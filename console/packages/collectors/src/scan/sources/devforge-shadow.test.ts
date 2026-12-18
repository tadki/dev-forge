import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Asset } from '@forge/schema';
import { makeContext } from '../../core/types.js';
import { defaultConfig } from '../../core/config.js';
import { devforgeShadowCollector } from './devforge-shadow.js';

function mkAsset(file: string, id = 'skill:demo', over: Partial<Asset> = {}): Asset {
  return {
    id,
    kind: 'skill',
    name: id.split(':')[1] ?? id,
    summary: '',
    attach: { level: 'user' },
    enforcement: 'enforced',
    platforms: ['claude-code'],
    provenance: 'first-party',
    tags: [],
    enabled: true,
    source: { collector: 'claude-global', path: file, sha256: 'abc' },
    payload: { content: readFileSync(file, 'utf8') },
    ...over,
  };
}

function setup(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'shadow-collector-'));
  const home = join(root, 'home');
  const devforge = join(root, 'devforge');
  mkdirSync(devforge, { recursive: true });
  const assets: Asset[] = [];
  for (const [rel, content] of Object.entries(files)) {
    const p = join(root, rel);
    mkdirSync(join(p, '..'), { recursive: true });
    writeFileSync(p, content);
    assets.push(mkAsset(p, `skill:${rel.replace(/[^a-z0-9]+/gi, '-')}`));
  }
  const cfg = defaultConfig({ home, devforge });
  const ctx = makeContext(cfg);
  return { root, cfg, ctx, assets };
}

describe('devforge-shadow collector (class-1 platform落点影子)', () => {
  it('creates per-asset version trees with a claude-code shadow baseline, from scanned assets', async () => {
    const env = setup({ 'platform/skill-a/SKILL.md': 'body a', 'platform/skill-b/SKILL.md': 'body b' });
    const res = await devforgeShadowCollector.collect({ ...env.ctx, shadowAssets: () => env.assets } as never);
    const summary = res.assets.find((a) => a.id === 'custom:shadow-summary');
    expect(summary).toBeTruthy();
    expect((summary!.payload as { baselines: number }).baselines).toBe(2);
    // 每资产一棵树（skill-...\.git）
    const { AssetTree } = await import('../../../../versioning/dist/index.js');
    const trees = env.assets.map((a) => AssetTree.pathFor(a.id, { treeRoot: env.ctx.paths.versioningRoot }));
    for (const t of trees) expect(readFileSync(join(t, 'HEAD'), 'utf8').trim()).toBe('ref: refs/heads/master');
    const first = AssetTree.open(env.assets[0].id, { treeRoot: env.ctx.paths.versioningRoot });
    expect(first.tip('projection/claude-code')).toBeTruthy();
    rmSync(env.root, { recursive: true, force: true });
  });

  it('captures external platform edits into the shadow branch on subsequent scans', async () => {
    const env = setup({ 'platform/skill-a/SKILL.md': 'body a' });
    await devforgeShadowCollector.collect({ ...env.ctx, shadowAssets: () => env.assets } as never);
    writeFileSync(env.assets[0].source.path, 'body a EDITED outside');
    const res = await devforgeShadowCollector.collect({ ...env.ctx, shadowAssets: () => env.assets } as never);
    const summary = res.assets.find((a) => a.id === 'custom:shadow-summary')!;
    expect((summary.payload as { captured: number }).captured).toBe(1);
    expect(res.diagnostics.some((d) => d.message.includes('[shadow]') && d.message.includes('skill:'))).toBe(true);
    rmSync(env.root, { recursive: true, force: true });
  });

  it('ignores third-party assets, non-absolute paths and non-claude-code platforms', async () => {
    const env = setup({ 'platform/skill-a/SKILL.md': 'a' });
    const third = mkAsset(env.assets[0].source.path, 'skill:third', { provenance: 'third-party' });
    const uri = { ...mkAsset(env.assets[0].source.path, 'skill:remote', { platforms: ['multica'] }), source: { collector: 'multica', path: 'multica://skills/x' } };
    const res = await devforgeShadowCollector.collect({ ...env.ctx, shadowAssets: () => [third, uri] } as never);
    const summary = res.assets.find((a) => a.id === 'custom:shadow-summary')!;
    expect((summary.payload as { considered: number }).considered).toBe(0);
    rmSync(env.root, { recursive: true, force: true });
  });
});
