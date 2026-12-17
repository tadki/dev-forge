import { describe, expect, it } from 'vitest';
import { defaultConfig } from './config.js';
import { makeContext } from './types.js';

describe('makeContext 资产根（拆库口子）', () => {
  it('未显式配置 assetRoot 时回落 devforge（未拆库兼容态）', () => {
    const cfg = { ...defaultConfig({ home: '/h', devforge: '/h/tools/dev-forge' }), assetRoot: undefined };
    const ctx = makeContext(cfg);
    expect(ctx.paths.assetRoot).toBe('/h/tools/dev-forge');
  });

  it('显式 assetRoot 生效（采集器资产扫描根改指资产库）', () => {
    const cfg = { ...defaultConfig({ home: '/h', devforge: '/h/tools/dev-forge' }), assetRoot: '/h/tools/dev-forge-assets' };
    const ctx = makeContext(cfg);
    expect(ctx.paths.assetRoot).toBe('/h/tools/dev-forge-assets');
    expect(ctx.paths.devforge).toBe('/h/tools/dev-forge');
  });
});
