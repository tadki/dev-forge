import { describe, expect, it } from 'vitest';
import type { Asset } from '@forge/schema';
import { DEFAULT_PLATFORMS } from './contract.js';
import { defaultContentField, planWrite } from './plan.js';

function mkAsset(
  id: string,
  kind: Asset['kind'],
  payload: Record<string, unknown>,
  platforms: string[],
  path = 'multica://test/x'
): Asset {
  return {
    id,
    kind,
    name: id.split(':')[1] ?? id,
    summary: '',
    attach: { level: 'platform' },
    enforcement: 'enforced',
    platforms,
    tags: [],
    enabled: true,
    source: { collector: 'test', path },
    payload,
  };
}

describe('planWrite 写通道规划', () => {
  it('autopilot-registration：command 通道产出可执行 WriteStep（platformId 代入，内容取 description）', () => {
    const asset = mkAsset('autopilot-registration:multica-abc', 'autopilot-registration', { platformId: 'ap-1', description: '巡逻描述' }, [
      'multica',
    ]);
    expect(defaultContentField('autopilot-registration')).toBe('content');
    const plan = planWrite(asset);
    expect(plan).toMatchObject({ type: 'command', executable: true });
    expect(plan?.steps).toEqual([
      {
        type: 'command',
        cmd: ['multica', 'autopilot', 'update', 'ap-1', '--description', '{content}'],
        note: 'multica 平台 写通道',
        contentFrom: { assetId: 'autopilot-registration:multica-abc', field: 'content' },
      },
    ]);
  });

  it('autopilot-registration 缺 platformId：由 resolveWriteChannel 降级为不可执行 none（带建议）', () => {
    const asset = mkAsset('autopilot-registration:multica-abc', 'autopilot-registration', { description: 'd' }, ['multica']);
    const plan = planWrite(asset);
    expect(plan).toMatchObject({ type: 'none', executable: false });
    expect(plan?.note).toContain('platformId');
  });

  it('mcp-endpoint：scope 命中按作用域 advice，缺省落回默认 write（与 DEFAULT_PLATFORMS 一致）', () => {
    const pool = mkAsset('mcp-endpoint:m1', 'mcp-endpoint', { scope: 'pool' }, ['multica'], 'multica://agents/a');
    const def = mkAsset('mcp-endpoint:m2', 'mcp-endpoint', {}, ['multica'], 'multica://agents/a');
    expect(planWrite(pool)).toMatchObject({ type: 'none', executable: false, note: expect.stringContaining('write-only') });
    expect(planWrite(def)).toMatchObject({ type: 'none', executable: false, note: 'per-agent MCP 配置含密钥（已脱敏），请在平台侧修改' });
    expect(DEFAULT_PLATFORMS.find((p) => p.id === 'multica')?.kinds?.['mcp-endpoint']?.scopeField).toBe('scope');
  });
});
