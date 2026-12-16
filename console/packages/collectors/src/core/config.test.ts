import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defaultConfig, loadConfig } from './config.js';

describe('defaultConfig', () => {
  it('derives assetRoot and hooksEngineDir from devforge (未拆库兼容态)', () => {
    const cfg = defaultConfig({ home: '/h', devforge: '/h/tools/dev-forge' });
    expect(cfg.assetRoot).toBe('/h/tools/dev-forge');
    expect(cfg.hooksEngineDir).toBe('/h/tools/dev-forge/packages/engine');
    expect(cfg.machineProfile).toBeUndefined();
  });
});

describe('loadConfig 拆库口子字段', () => {
  let dir = '';
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'forge-config-'));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('未声明口子字段时派生默认值（assetRoot=devforge）', async () => {
    const p = join(dir, 'a.yaml');
    await writeFile(p, 'home: /h\ndevforge: /h/tools/dev-forge\nworkspaces: []\n');
    const cfg = await loadConfig(p);
    expect(cfg.assetRoot).toBe('/h/tools/dev-forge');
    expect(cfg.hooksEngineDir).toBe('/h/tools/dev-forge/packages/engine');
  });

  it('显式 assetRoot / machineProfile / hooksEngineDir 生效并解析 ~', async () => {
    const p = join(dir, 'b.yaml');
    await writeFile(
      p,
      [
        'home: /h',
        'devforge: /h/tools/dev-forge',
        'assetRoot: ~/tools/dev-forge-assets',
        'machineProfile: wsl-105',
        'hooksEngineDir: ~/tools/dev-forge/packages/engine',
        'workspaces: []',
      ].join('\n')
    );
    const cfg = await loadConfig(p);
    expect(cfg.assetRoot).toBe('/h/tools/dev-forge-assets');
    expect(cfg.machineProfile).toBe('wsl-105');
    expect(cfg.hooksEngineDir).toBe('/h/tools/dev-forge/packages/engine');
  });

  it('hooksEngineDir 缺省时跟随显式 devforge 派生', async () => {
    const p = join(dir, 'c.yaml');
    await writeFile(p, 'home: /h\ndevforge: /h/tools/different-forge\nworkspaces: []\n');
    const cfg = await loadConfig(p);
    expect(cfg.assetRoot).toBe('/h/tools/different-forge');
    expect(cfg.hooksEngineDir).toBe('/h/tools/different-forge/packages/engine');
  });
});
