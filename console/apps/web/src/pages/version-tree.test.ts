import { describe, expect, it } from 'vitest';
import {
  buildTreeRows,
  diffLines,
  groupByKind,
  isChannelComposition,
  pointerBadgeTone,
  pointerStatusText,
  pointerSummary,
  type VAssetDetail,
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

describe('pointer status (git drift)', () => {
  const base = { platform: 'multica', branch: 'projection/multica', hash: null };
  it('未建 → 未建', () => {
    expect(pointerStatusText({ ...base })).toBe('未建（待建指针）');
    expect(pointerBadgeTone({ ...base })).toBe('off');
  });
  it('git 漂移 → warn + 投影计数', () => {
    const p = { ...base, hash: 'abc', drifted: true, ahead: 1, behind: 0 };
    expect(pointerStatusText(p)).toBe('漂移（投影 +1 / 落后 0）');
    expect(pointerBadgeTone(p)).toBe('warn');
  });
  it('一致 → ok', () => {
    expect(pointerStatusText({ ...base, hash: 'abc' })).toBe('与真源一致');
    expect(pointerBadgeTone({ ...base, hash: 'abc' })).toBe('ok');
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

describe('isChannelComposition（类 3 判定）', () => {
  it('组合 ref 为 hook:* 时判为通道组合', () => {
    expect(isChannelComposition('hook:devforge-hooks', [])).toBe(true);
  });

  it('成员含 hooks-registration.json 时判为通道组合', () => {
    const members = [{ rel: 'bootstrap/hooks-registration.json', treePath: 'hooks-registration.json', truthSha256: 't', pointers: {} }];
    expect(isChannelComposition('toolchain:devforge', members)).toBe(true);
  });

  it('普通文件组合不是通道组合', () => {
    const members = [{ rel: 'demo.sh', treePath: 'demo.sh', truthSha256: 't', pointers: {} }];
    expect(isChannelComposition('script:demo', members)).toBe(false);
  });
});
