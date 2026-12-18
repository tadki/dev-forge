import { describe, expect, it } from 'vitest';
import type { AssetLite } from '../types';
import { fileRows, fileStats } from './files-view';

function mkAsset(id: string, collector: string, path: string, over: Partial<AssetLite> = {}): AssetLite {
  return {
    id,
    kind: 'skill',
    name: id,
    summary: '',
    attach: { level: 'user' },
    enforcement: 'enforced',
    platforms: ['claude-code'],
    tags: [],
    enabled: true,
    source: { collector, path },
    payload: {},
    ...over,
  } as AssetLite;
}

describe('fileRows 按文件坐标去重', () => {
  it('同一 path 的多条记录折叠为一行，collectors 去重排序，kinds 摘要首现顺序带 ×N', () => {
    const rows = fileRows([
      mkAsset('hook-registration:a1', 'claude-global', '/e2e/settings.json', { kind: 'hook-registration' }),
      mkAsset('hook-registration:a2', 'claude-global', '/e2e/settings.json', { kind: 'hook-registration' }),
      mkAsset('custom:b1', 'claude-global', '/e2e/settings.json', { kind: 'custom' }),
      mkAsset('env:c1', 'other-collector', '/e2e/settings.json', { kind: 'env' }),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0].path).toBe('/e2e/settings.json');
    expect(rows[0].collectors).toEqual(['claude-global', 'other-collector']);
    expect(rows[0].kinds).toBe('hook-registration×2 · custom · env');
    expect(rows[0].assetIds).toEqual(['hook-registration:a1', 'hook-registration:a2', 'custom:b1', 'env:c1']);
  });

  it('行按 path 字典序排序', () => {
    const rows = fileRows([
      mkAsset('skill:b', 'claude-global', '/a/b.md'),
      mkAsset('skill:a', 'claude-global', '/a/a.md'),
      mkAsset('agent:x', 'multica', 'multica://agents/x'),
    ]);
    expect(rows.map((r) => r.path)).toEqual(['/a/a.md', '/a/b.md', 'multica://agents/x']);
  });

  it('declared 取该路径任一记录 declared=true 的并集', () => {
    const rows = fileRows([
      mkAsset('hook-registration:a1', 'c', '/f.json', { kind: 'hook-registration', payload: { registry: { declared: true } } }),
      mkAsset('custom:b1', 'c', '/f.json', { kind: 'custom' }),
      mkAsset('skill:s1', 'c', '/s.md', { payload: { registry: { declared: false } } }),
    ]);
    expect(rows.map((r) => r.declared)).toEqual([true, false]);
  });

  it('排除 registry:unmatched- 合成诊断记录（不是文件）', () => {
    const rows = fileRows([
      mkAsset('registry:unmatched-ghost-entry', 'registry-overlay', '/e2e/owned.yaml', { kind: 'custom' }),
      mkAsset('skill:a', 'claude-global', '/a.md'),
    ]);
    expect(rows.map((r) => r.path)).toEqual(['/a.md']);
  });

  it('sha 取该路径任一记录的 source.sha256；path 缺省回退 asset id', () => {
    const rows = fileRows([
      mkAsset('custom:b1', 'c', '/f.json'),
      mkAsset('custom:b2', 'c', '/f.json', { source: { collector: 'c', path: '/f.json', sha256: 'abc123' } }),
      mkAsset('derived:x', 'c', '', { source: { collector: 'c', path: '' } } as Partial<AssetLite>),
    ]);
    expect(rows.map((r) => r.path)).toEqual(['/f.json', 'derived:x']);
    expect(rows[0].sha).toBe('abc123');
  });
});

describe('fileStats 按唯一文件计数', () => {
  const rows = fileRows([
    mkAsset('s:a', 'claude-global', '/a', { payload: { registry: { declared: true } } }),
    mkAsset('s:b', 'claude-global', '/b'),
    mkAsset('m:x', 'multica', 'multica://x'),
  ]);
  it('counts declared vs undeclared over deduped files', () => {
    expect(rows).toHaveLength(3);
    expect(fileStats(rows)).toEqual({ total: 3, declared: 1, undeclared: 2 });
  });
});
