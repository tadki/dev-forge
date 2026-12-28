import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AssetTree } from './tree.js';
import { captureExternalChanges, captureFiles, materialize, worktreePathFor } from './layouts.js';

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'layouts-'));
  const deps = { treeRoot: join(root, 'trees') };
  const t = AssetTree.open('autopilot:demo', deps);
  t.syncTruth(
    [
      { treePath: 'run.sh', content: 'v1' },
      { treePath: 'lib/u.sh', content: 'u1' },
    ],
    'sync: v1'
  );
  return { root, deps, t };
}

describe('worktreePathFor', () => {
  it('primary platform materializes at the canonical proj_rel; others at @platform', () => {
    expect(worktreePathFor('autopilots/demo', 'multica', 'multica')).toBe('autopilots/demo');
    expect(worktreePathFor('autopilots/demo', 'claude-code', 'multica')).toBe('autopilots/demo@claude-code');
  });
});

describe('materialize', () => {
  it('writes branch content into a fresh dir (nested paths included)', () => {
    const { root, deps, t } = setup();
    t.resetProjectionToTruth('multica');
    const dir = join(root, 'proj');
    materialize(t, 'multica', dir);
    expect(readFileSync(join(dir, 'run.sh'), 'utf8')).toBe('v1');
    expect(readFileSync(join(dir, 'lib/u.sh'), 'utf8')).toBe('u1');
    rmSync(root, { recursive: true, force: true });
  });

  it('is idempotent and overwrites stale content; untracked junk is preserved', () => {
    const { root, deps, t } = setup();
    t.resetProjectionToTruth('multica');
    const dir = join(root, 'proj');
    materialize(t, 'multica', dir);
    mkdirSync(join(dir, '__pycache__'), { recursive: true });
    writeFileSync(join(dir, '__pycache__/x.pyc'), 'junk');
    writeFileSync(join(dir, 'run.sh'), 'stale');
    materialize(t, 'multica', dir);
    expect(readFileSync(join(dir, 'run.sh'), 'utf8')).toBe('v1');
    expect(existsSync(join(dir, '__pycache__/x.pyc'))).toBe(true);
    rmSync(root, { recursive: true, force: true });
  });

  it('materializing a divergent pointer writes that pointer content, not truth', () => {
    const { root, deps, t } = setup();
    t.resetProjectionToTruth('claude-code');
    t.commitProjection('claude-code', [{ treePath: 'run.sh', content: 'claude variant' }], 'set: edit');
    const dir = join(root, 'proj@claude-code');
    materialize(t, 'claude-code', dir);
    expect(readFileSync(join(dir, 'run.sh'), 'utf8')).toBe('claude variant');
    rmSync(root, { recursive: true, force: true });
  });
});

describe('captureExternalChanges', () => {
  it('commits worktree drift to the projection branch (external edit detected by fingerprint)', () => {
    const { root, deps, t } = setup();
    t.resetProjectionToTruth('claude-code');
    const dir = join(root, 'proj');
    materialize(t, 'claude-code', dir);
    writeFileSync(join(dir, 'run.sh'), 'hand-edited');
    const r = captureExternalChanges(t, 'claude-code', dir);
    expect(r.changed).toBe(true);
    expect(r.hash).toBeTruthy();
    expect(t.readFile(TRUTH_BRANCH_, 'run.sh')!.toString()).toBe('v1');
    expect(t.readFile('projection/claude-code', 'run.sh')!.toString()).toBe('hand-edited');
    rmSync(root, { recursive: true, force: true });
  });

  it('no-op when worktree matches the branch tip (no spam commits)', () => {
    const { root, deps, t } = setup();
    t.resetProjectionToTruth('claude-code');
    const dir = join(root, 'proj');
    materialize(t, 'claude-code', dir);
    const r = captureExternalChanges(t, 'claude-code', dir);
    expect(r.changed).toBe(false);
    rmSync(root, { recursive: true, force: true });
  });

  it('captures deletion of a tracked file too (delete = 修改的一部分)', () => {
    const { root, deps, t } = setup();
    t.resetProjectionToTruth('claude-code');
    const dir = join(root, 'proj');
    materialize(t, 'claude-code', dir);
    rmSync(join(dir, 'lib/u.sh'));
    const r = captureExternalChanges(t, 'claude-code', dir);
    expect(r.changed).toBe(true);
    expect(t.readFile('projection/claude-code', 'lib/u.sh')).toBeNull();
    rmSync(root, { recursive: true, force: true });
  });

  it('creates a new file edit is captured (new = 新增)', () => {
    const { root, deps, t } = setup();
    t.resetProjectionToTruth('claude-code');
    const dir = join(root, 'proj');
    materialize(t, 'claude-code', dir);
    writeFileSync(join(dir, 'extra.sh'), 'new file');
    const r = captureExternalChanges(t, 'claude-code', dir);
    expect(r.changed).toBe(true);
    expect(t.readFile('projection/claude-code', 'extra.sh')!.toString()).toBe('new file');
    rmSync(root, { recursive: true, force: true });
  });
});

describe('captureFiles', () => {
  it('commits in-memory files to projection/<platform> and leaves truth untouched', () => {
    const { root, deps, t } = setup();
    t.resetProjectionToTruth('multica');
    const hash = captureFiles(t, 'multica', [
      { treePath: 'agent.md', content: '# v2' },
      { treePath: 'agent.json', content: '{"model":"m"}' },
    ], 'capture: agent v2');
    expect(hash).toBeTruthy();
    expect(t.tip('projection/multica')).toBe(hash);
    expect(t.readFile('projection/multica', 'agent.md')!.toString()).toBe('# v2');
    expect(t.readFile('projection/multica', 'agent.json')!.toString()).toBe('{"model":"m"}');
    expect(t.readFile(TRUTH_BRANCH_, 'run.sh')!.toString()).toBe('v1');
    const log = t.log('projection/multica', 1);
    expect(log[0].subject).toBe('capture: agent v2');
    rmSync(root, { recursive: true, force: true });
  });

  it('returns null without a commit when files match the projection branch tip', () => {
    const { root, deps, t } = setup();
    t.resetProjectionToTruth('multica');
    const first = captureFiles(t, 'multica', [{ treePath: 'agent.md', content: '# same' }], 'capture: v1');
    expect(first).toBeTruthy();
    const tip = t.tip('projection/multica');
    const logLen = t.log('projection/multica', 10).length;
    const second = captureFiles(t, 'multica', [{ treePath: 'agent.md', content: '# same' }], 'capture: again');
    expect(second).toBeNull();
    expect(t.tip('projection/multica')).toBe(tip);
    expect(t.log('projection/multica', 10)).toHaveLength(logLen);
    rmSync(root, { recursive: true, force: true });
  });

  it('is a no-op when files equal the existing projection content (reset-to-truth tip)', () => {
    const { root, deps, t } = setup();
    t.resetProjectionToTruth('multica');
    const before = t.tip('projection/multica');
    const hash = captureFiles(t, 'multica', [
      { treePath: 'run.sh', content: 'v1' },
      { treePath: 'lib/u.sh', content: 'u1' },
    ]);
    expect(hash).toBeNull();
    expect(t.tip('projection/multica')).toBe(before);
    rmSync(root, { recursive: true, force: true });
  });

  it('creates the projection branch when absent (snapshot diff vs missing branch)', () => {
    const { root, deps, t } = setup();
    expect(t.tip('projection/multica')).toBeNull();
    const hash = captureFiles(t, 'multica', [{ treePath: 'agent.md', content: '# new' }]);
    expect(hash).toBeTruthy();
    expect(t.tip('projection/multica')).toBe(hash);
    expect(t.readFile('projection/multica', 'agent.md')!.toString()).toBe('# new');
    rmSync(root, { recursive: true, force: true });
  });
});

const TRUTH_BRANCH_ = 'truth';
