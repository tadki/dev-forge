import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AssetTree, TRUTH_BRANCH, PROJECTION_PREFIX } from './tree.js';

function tmpRoot(): { root: string; deps: { treeRoot: string } } {
  const root = mkdtempSync(join(tmpdir(), 'versioning-'));
  return { root, deps: { treeRoot: join(root, 'trees') } };
}

describe('AssetTree: git-backed per-asset version tree', () => {
  it('syncTruth creates an orphan-root truth branch; re-sync with same content is a no-op', () => {
    const { root, deps } = tmpRoot();
    const t = AssetTree.open('script:demo', deps);
    const h1 = t.syncTruth([{ treePath: 'demo.sh', content: 'echo v1\n' }], 'sync: v1');
    expect(h1).toBeTruthy();
    expect(t.tip(TRUTH_BRANCH)).toBe(h1);
    expect(t.log(TRUTH_BRANCH)[0]).toMatchObject({ hash: h1, parents: [], subject: 'sync: v1' });

    const h2 = t.syncTruth([{ treePath: 'demo.sh', content: 'echo v1\n' }], 'sync: v1 again');
    expect(h2).toBeNull(); // 内容无变化 → 不产生空提交
    expect(t.tip(TRUTH_BRANCH)).toBe(h1);
    rmSync(root, { recursive: true, force: true });
  });

  it('syncTruth with changed content appends a commit; log is newest-first', () => {
    const { root, deps } = tmpRoot();
    const t = AssetTree.open('script:demo', deps);
    const h1 = t.syncTruth([{ treePath: 'demo.sh', content: 'v1' }], 'sync: v1')!;
    const h2 = t.syncTruth([{ treePath: 'demo.sh', content: 'v2' }], 'sync: v2')!;
    expect(h2).not.toBe(h1);
    const log = t.log(TRUTH_BRANCH);
    expect(log.map((c) => c.subject)).toEqual(['sync: v2', 'sync: v1']);
    expect(log[0].parents).toEqual([h1]);
    rmSync(root, { recursive: true, force: true });
  });

  it('projection branches fork from truth and drift reports ahead/behind', () => {
    const { root, deps } = tmpRoot();
    const t = AssetTree.open('script:demo', deps);
    t.syncTruth([{ treePath: 'demo.sh', content: 'v1' }], 'sync: v1');

    // 投影 = 真源（同 tip）：无漂移
    t.resetProjectionToTruth('claude-code');
    expect(t.drift('claude-code')).toMatchObject({ ahead: 0, behind: 0, drifted: false });

    // 投影改动 → ahead 1
    t.commitProjection('claude-code', [{ treePath: 'demo.sh', content: 'proj-v1' }], 'set: external write');
    expect(t.drift('claude-code')).toMatchObject({ ahead: 1, behind: 0, drifted: true });

    // 真源前进 → behind 1（投影落后）
    t.syncTruth([{ treePath: 'demo.sh', content: 'v2' }], 'sync: v2');
    expect(t.drift('claude-code')).toMatchObject({ ahead: 1, behind: 1, drifted: true });
    rmSync(root, { recursive: true, force: true });
  });

  it('two platforms sharing a projection = two branches at the same tip; diverged = different tips', () => {
    const { root, deps } = tmpRoot();
    const t = AssetTree.open('skill:demo', deps);
    t.syncTruth([{ treePath: 'SKILL.md', content: 'skill v1' }], 'sync: v1');
    t.resetProjectionToTruth('claude-code');
    t.resetProjectionToTruth('multica');
    const overview = t.overview(['claude-code', 'multica']);
    expect(overview.pointers.map((p) => [p.platform, p.hash])).toEqual([
      ['claude-code', overview.truthHash],
      ['multica', overview.truthHash],
    ]);
    expect(overview.pointers.every((p) => p.drifted === false)).toBe(true);

    // multica 独立改动 → 两平台指针分叉
    t.commitProjection('multica', [{ treePath: 'SKILL.md', content: 'multica version' }], 'set: multica edit');
    const after = t.overview(['claude-code', 'multica']);
    expect(after.pointers.find((p) => p.platform === 'multica')!.drifted).toBe(true);
    expect(after.pointers.find((p) => p.platform === 'claude-code')!.drifted).toBe(false);
    rmSync(root, { recursive: true, force: true });
  });

  it('setBranchToCommit replays a historical version (pointer rewind)', () => {
    const { root, deps } = tmpRoot();
    const t = AssetTree.open('script:demo', deps);
    const v1 = t.syncTruth([{ treePath: 'demo.sh', content: 'v1' }], 'sync: v1')!;
    t.syncTruth([{ treePath: 'demo.sh', content: 'v2' }], 'sync: v2');
    t.setBranchToCommit(TRUTH_BRANCH, v1);
    expect(t.tip(TRUTH_BRANCH)).toBe(v1);
    expect(t.readFile(TRUTH_BRANCH, 'demo.sh')!.toString()).toBe('v1');
    rmSync(root, { recursive: true, force: true });
  });

  it('deleteProjection removes the platform branch; overview marks it absent', () => {
    const { root, deps } = tmpRoot();
    const t = AssetTree.open('script:demo', deps);
    t.syncTruth([{ treePath: 'demo.sh', content: 'v1' }], 'sync: v1');
    t.resetProjectionToTruth('claude-code');
    expect(t.tip(`${PROJECTION_PREFIX}claude-code`)).toBeTruthy();
    expect(t.deleteProjection('claude-code')).toBe(true);
    expect(t.tip(`${PROJECTION_PREFIX}claude-code`)).toBeNull();
    expect(t.deleteProjection('claude-code')).toBe(false); // 已删 → false
    rmSync(root, { recursive: true, force: true });
  });

  it('multiple independent asset trees coexist in the same treeRoot dir; histories never mix', () => {
    const { root, deps } = tmpRoot();
    const a = AssetTree.open('script:a', deps);
    const b = AssetTree.open('script:b', deps);
    a.syncTruth([{ treePath: 'a.sh', content: 'a' }], 'sync: a');
    b.syncTruth([{ treePath: 'b.sh', content: 'b' }], 'sync: b');
    expect(a.log(TRUTH_BRANCH).map((c) => c.subject)).toEqual(['sync: a']);
    expect(b.log(TRUTH_BRANCH).map((c) => c.subject)).toEqual(['sync: b']);
    // 两棵树的根提交无共同祖先（orphan root 各管各的树）
    expect(a.tip(TRUTH_BRANCH)).not.toBe(b.tip(TRUTH_BRANCH));
    rmSync(root, { recursive: true, force: true });
  });

  it('readTree returns the full file set of a revision (multi-file asset)', () => {
    const { root, deps } = tmpRoot();
    const t = AssetTree.open('autopilot:demo', deps);
    t.syncTruth(
      [
        { treePath: 'lib/util.sh', content: 'u1' },
        { treePath: 'run.sh', content: 'r1' },
      ],
      'sync: two files'
    );
    const files = t.readTree(TRUTH_BRANCH);
    expect([...files.keys()].sort()).toEqual(['lib/util.sh', 'run.sh']);
    expect(files.get('run.sh')!.toString()).toBe('r1');
    rmSync(root, { recursive: true, force: true });
  });

  it('drift is content-based: same tree on diverged commit graph is NOT drifted', () => {
    const { root, deps } = tmpRoot();
    const t = AssetTree.open('script:same', deps);
    t.syncTruth([{ treePath: 'demo.sh', content: 'v1' }], 'sync: v1');
    t.resetProjectionToTruth('claude-code');
    // truth 前进到 v2；投影侧捕获出同内容（v2）的提交 → 提交图分叉但内容一致
    t.syncTruth([{ treePath: 'demo.sh', content: 'v2' }], 'sync: v2');
    t.commitProjection('claude-code', [{ treePath: 'demo.sh', content: 'v2' }], 'capture: external change');
    const d = t.drift('claude-code');
    expect(d).not.toBeNull();
    expect(d!.ahead + d!.behind).toBeGreaterThan(0); // 提交图确实分叉
    expect(d!.drifted).toBe(false); // 但内容一致 → 不算漂移
    // 内容真不同 → drifted
    t.commitProjection('claude-code', [{ treePath: 'demo.sh', content: 'v3-variant' }], 'capture: real change');
    expect(t.drift('claude-code')!.drifted).toBe(true);
    rmSync(root, { recursive: true, force: true });
  });

  it('mergeBase finds the common ancestor and mergeTrees auto-merges disjoint changes', () => {
    const { root, deps } = tmpRoot();
    const t = AssetTree.open('script:merge', deps);
    const v1 = t.syncTruth([{ treePath: 'a.sh', content: 'a1' }, { treePath: 'b.sh', content: 'b1' }], 'sync: v1')!;
    t.resetProjectionToTruth('claude-code');
    // 投影改 b
    t.commitProjection('claude-code', [{ treePath: 'a.sh', content: 'a1' }, { treePath: 'b.sh', content: 'b-proj' }], 'set: edit b');
    // 真源改 a
    t.syncTruth([{ treePath: 'a.sh', content: 'a-truth' }, { treePath: 'b.sh', content: 'b1' }], 'sync: v2');
    expect(t.mergeBase('truth', 'projection/claude-code')).toBe(v1);
    const m = t.mergeTrees('truth', 'projection/claude-code');
    expect(m.clean).toBe(true);
    const merged = t.readTreeObject(m.treeHash);
    expect(merged.get('a.sh')!.toString()).toBe('a-truth');
    expect(merged.get('b.sh')!.toString()).toBe('b-proj');
    rmSync(root, { recursive: true, force: true });
  });

  it('mergeTrees reports conflicted files when both sides change the same line', () => {
    const { root, deps } = tmpRoot();
    const t = AssetTree.open('script:conflict', deps);
    t.syncTruth([{ treePath: 'a.sh', content: 'line1\nline2\n' }], 'sync: v1');
    t.resetProjectionToTruth('claude-code');
    t.commitProjection('claude-code', [{ treePath: 'a.sh', content: 'line1-PROJ\nline2\n' }], 'set: edit');
    t.syncTruth([{ treePath: 'a.sh', content: 'line1-TRUTH\nline2\n' }], 'sync: v2');
    const m = t.mergeTrees('truth', 'projection/claude-code');
    expect(m.clean).toBe(false);
    expect(m.conflictedFiles).toContain('a.sh');
    rmSync(root, { recursive: true, force: true });
  });

  it('diff between truth and a projection shows the textual change', () => {
    const { root, deps } = tmpRoot();
    const t = AssetTree.open('script:demo', deps);
    t.syncTruth([{ treePath: 'demo.sh', content: 'line1\nline2\n' }], 'sync: v1');
    t.resetProjectionToTruth('claude-code');
    t.commitProjection('claude-code', [{ treePath: 'demo.sh', content: 'line1\nlineX\n' }], 'set: edit');
    const d = t.diff(TRUTH_BRANCH, `${PROJECTION_PREFIX}claude-code`);
    expect(d).toContain('-line2');
    expect(d).toContain('+lineX');
    rmSync(root, { recursive: true, force: true });
  });

  it('branchDiff compares any two branches: content difference → drifted, counts a/b divergence', () => {
    const { root, deps } = tmpRoot();
    const t = AssetTree.open('skill:cross', deps);
    t.syncTruth([{ treePath: 'SKILL.md', content: 'v1' }], 'sync: v1');
    t.resetProjectionToTruth('claude-code');
    t.resetProjectionToTruth('multica');
    expect(t.branchDiff(`${PROJECTION_PREFIX}claude-code`, `${PROJECTION_PREFIX}multica`)).toMatchObject({
      ahead: 0,
      behind: 0,
      drifted: false,
    });

    t.commitProjection('claude-code', [{ treePath: 'SKILL.md', content: 'cc version' }], 'set: cc edit');
    t.commitProjection('multica', [{ treePath: 'SKILL.md', content: 'multica version' }], 'set: multica edit');
    const d = t.branchDiff(`${PROJECTION_PREFIX}claude-code`, `${PROJECTION_PREFIX}multica`);
    expect(d).not.toBeNull();
    expect(d!.drifted).toBe(true);
    expect(d!.ahead).toBeGreaterThan(0);
    expect(d!.behind).toBeGreaterThan(0);
    rmSync(root, { recursive: true, force: true });
  });

  it('branchDiff is content-based across projections: same content on diverged commits → not drifted', () => {
    const { root, deps } = tmpRoot();
    const t = AssetTree.open('skill:same-content', deps);
    t.syncTruth([{ treePath: 'SKILL.md', content: 'v1' }], 'sync: v1');
    t.resetProjectionToTruth('claude-code');
    t.resetProjectionToTruth('multica');
    t.commitProjection('claude-code', [{ treePath: 'SKILL.md', content: 'v2' }], 'capture: cc edit');
    t.commitProjection('multica', [{ treePath: 'SKILL.md', content: 'v2' }], 'capture: multica edit');
    const d = t.branchDiff(`${PROJECTION_PREFIX}claude-code`, `${PROJECTION_PREFIX}multica`);
    expect(d).not.toBeNull();
    expect(d!.ahead + d!.behind).toBeGreaterThan(0); // 提交图分叉
    expect(d!.drifted).toBe(false); // 内容一致
    rmSync(root, { recursive: true, force: true });
  });

  it('branchDiff returns null when either branch is missing', () => {
    const { root, deps } = tmpRoot();
    const t = AssetTree.open('skill:missing', deps);
    t.syncTruth([{ treePath: 'SKILL.md', content: 'v1' }], 'sync: v1');
    t.resetProjectionToTruth('claude-code');
    expect(t.branchDiff(TRUTH_BRANCH, `${PROJECTION_PREFIX}multica`)).toBeNull();
    expect(t.branchDiff(`${PROJECTION_PREFIX}multica`, TRUTH_BRANCH)).toBeNull();
    expect(t.branchDiff('nope', `${PROJECTION_PREFIX}claude-code`)).toBeNull();
    rmSync(root, { recursive: true, force: true });
  });
});
