import { describe, expect, it } from 'vitest';
import { buildTreeRows, diffLines, pointerSummary, type VAssetDetail } from './version-tree';

const detail: VAssetDetail = {
  assetId: 'script:demo',
  kind: 'script',
  name: 'demo',
  declaredPlatforms: ['multica', 'claude-code'],
  overview: {
    assetId: 'script:demo',
    truthHash: 'c3',
    pointers: [
      { platform: 'multica', branch: 'projection/multica', hash: 'c3', drifted: false, ahead: 0, behind: 0 },
      { platform: 'claude-code', branch: 'projection/claude-code', hash: 'c1', drifted: true, ahead: 0, behind: 1 },
    ],
    branches: [],
  },
  commits: [
    { hash: 'c3', parents: ['c2'], date: '2026-12-18', subject: 'adopt: from projection' },
    { hash: 'c2', parents: ['c1'], date: '2026-12-17', subject: 'capture: external change [m]demo.sh' },
    { hash: 'c1', parents: [], date: '2026-12-16', subject: 'sync: from truth' },
  ],
  diff: '-v1\n+adopted\n',
};

describe('buildTreeRows', () => {
  it('merges commits newest-first and marks pointers on their tip nodes', () => {
    const rows = buildTreeRows(detail);
    expect(rows.map((r) => r.hash)).toEqual(['c3', 'c2', 'c1']);
    expect(rows[0]).toMatchObject({ isTruth: true, branches: ['truth', 'projection/multica'], platforms: ['multica'] });
    expect(rows[2]).toMatchObject({ branches: ['projection/claude-code'], platforms: ['claude-code'], drifted: true });
    expect(rows[1].branches).toEqual([]);
  });

  it('dedupes the same commit referenced by several branches (shared projection)', () => {
    const shared: VAssetDetail = {
      ...detail,
      overview: {
        ...detail.overview,
        pointers: [
          { platform: 'multica', branch: 'projection/multica', hash: 'c3', drifted: false },
          { platform: 'claude-code', branch: 'projection/claude-code', hash: 'c3', drifted: false },
        ],
      },
    };
    const rows = buildTreeRows(shared);
    expect(rows.filter((r) => r.hash === 'c3')).toHaveLength(1);
    expect(rows[0].platforms.sort()).toEqual(['claude-code', 'multica']);
  });
});

describe('pointerSummary', () => {
  it('describes unbuilt, in-sync, and drifted pointers', () => {
    expect(pointerSummary({ platform: 'x', branch: 'projection/x', hash: null })).toContain('未建');
    expect(pointerSummary({ platform: 'x', branch: 'projection/x', hash: 'h', drifted: false })).toBe('与真源一致');
    expect(pointerSummary({ platform: 'x', branch: 'projection/x', hash: 'h', drifted: true, ahead: 2, behind: 1 })).toContain('+2');
  });
});

describe('diffLines', () => {
  it('splits diff text into non-empty lines', () => {
    expect(diffLines('-a\n+b\n')).toEqual(['-a', '+b']);
  });
});
