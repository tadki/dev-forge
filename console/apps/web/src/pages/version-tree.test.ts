import { describe, expect, it } from 'vitest';
import {
  assetDrifts,
  buildTreeRows,
  diffLines,
  driftsOfPlatform,
  groupByKind,
  pointerBadgeTone,
  pointerStatusText,
  pointerSummary,
  type VAssetDetail,
  type VDrift,
} from './version-tree';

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

describe('pointer status with reconcile drift', () => {
  const base = { platform: 'multica', branch: 'projection/multica', hash: null };
  it('未建 + 无漂移 → 未建', () => {
    expect(pointerStatusText({ ...base }, 0)).toBe('未建（待建指针）');
    expect(pointerBadgeTone({ ...base }, 0)).toBe('off');
  });
  it('对账核对漂移 → warn + 计数', () => {
    expect(pointerStatusText({ ...base, hash: 'abc' }, 2)).toContain('核对漂移 2');
    expect(pointerBadgeTone({ ...base, hash: 'abc' }, 2)).toBe('warn');
  });
  it('git 漂移优先展示投影计数', () => {
    const p = { ...base, hash: 'abc', drifted: true, ahead: 1, behind: 0 };
    expect(pointerStatusText(p, 0)).toBe('漂移（投影 +1 / 落后 0）');
  });
});

describe('groupByKind', () => {
  it('按固定 kind 顺序分组，未知 kind 追加在后', () => {
    const rows = [
      { kind: 'agent', assetId: 'agent:b' },
      { kind: 'adapter', assetId: 'adapter:a' },
      { kind: 'weird', assetId: 'weird:z' },
    ];
    expect(groupByKind(rows).map((g) => g.kind)).toEqual(['adapter', 'agent', 'weird']);
    expect(groupByKind(rows)[0].items[0].assetId).toBe('adapter:a');
  });
});

describe('driftsOfPlatform / assetDrifts', () => {
  const drift = (key: string, targets: string[]): VDrift => ({
    key,
    name: key,
    detail: 'd',
    targets,
    diff: [],
    copies: [],
    actions: [],
  });
  const detail = { drifts: [drift('store:agent:x', ['multica']), drift('drift:skill:y', [])] };
  it('按平台过滤', () => {
    expect(driftsOfPlatform(detail, 'multica').map((x) => x.key)).toEqual(['store:agent:x']);
    expect(driftsOfPlatform(detail, 'claude-code')).toEqual([]);
  });
  it('无 targets 的事件归资产级', () => {
    expect(assetDrifts(detail).map((x) => x.key)).toEqual(['drift:skill:y']);
  });
});
