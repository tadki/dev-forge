import { describe, expect, it } from 'vitest';
import type { AssetLite } from '../types';
import { fileGroups, fileRows, fileStats } from './files-view';

function mkAsset(id: string, collector: string, path: string, over: Partial<AssetLite> = {}): AssetLite {
  return {
    id,
    kind: 'skill',
    name: id,
    summary: '',
    attach: { level: 'user' },
    enforcement: 'enforced',
    platforms: ['claude-code'],
    provenance: 'first-party',
    tags: [],
    enabled: true,
    source: { collector, path },
    payload: {},
    ...over,
  } as AssetLite;
}

describe('fileRows', () => {
  it('maps assets to path rows, sorted by collector then path', () => {
    const rows = fileRows([
      mkAsset('skill:b', 'claude-global', '/a/b.md'),
      mkAsset('skill:a', 'claude-global', '/a/a.md'),
      mkAsset('agent:x', 'multica', 'multica://agents/x', { platforms: ['multica'] }),
    ]);
    expect(rows.map((r) => r.path)).toEqual(['/a/a.md', '/a/b.md', 'multica://agents/x']);
    expect(rows[2]).toMatchObject({ collector: 'multica', platforms: ['multica'] });
  });

  it('marks declared only when registry stamp says declared=true', () => {
    const rows = fileRows([
      mkAsset('skill:a', 'claude-global', '/a.md', { payload: { registry: { declared: true } } }),
      mkAsset('skill:b', 'claude-global', '/b.md', { payload: { registry: { declared: false } }, provenance: 'third-party' }),
      mkAsset('skill:c', 'claude-global', '/c.md'),
    ]);
    expect(rows.map((r) => r.declared)).toEqual([true, false, false]);
  });

  it('falls back to asset id when path is empty', () => {
    const rows = fileRows([mkAsset('x:1', 'col', '', { source: { collector: 'col', path: '' } } as Partial<AssetLite>)]);
    expect(rows[0].path).toBe('x:1');
  });
});

describe('fileGroups / fileStats', () => {
  const rows = fileRows([
    mkAsset('s:a', 'claude-global', '/a', { payload: { registry: { declared: true } } }),
    mkAsset('s:b', 'claude-global', '/b'),
    mkAsset('m:x', 'multica', 'multica://x'),
  ]);
  it('groups by collector', () => {
    expect(fileGroups(rows).map((g) => [g.collector, g.rows.length])).toEqual([
      ['claude-global', 2],
      ['multica', 1],
    ]);
  });
  it('counts declared vs undeclared', () => {
    expect(fileStats(rows)).toEqual({ total: 3, declared: 1, undeclared: 2 });
  });
});
