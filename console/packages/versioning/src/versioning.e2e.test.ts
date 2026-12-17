// 模块级 e2e（Owner 2026-12-18：功能链条用 e2e 钉死）——资产版本树全生命周期：
// 真源同步 → 双平台指针物化 → 外部手改捕获 → 漂移呈现 → 指针回拨历史版 → 物化跟随 → 删除投影退回未物化
// → 多资产共存互不串线。全程真实 git（临时 bare 仓 + 临时目录）。
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AssetTree, TRUTH_BRANCH } from './tree.js';
import { captureExternalChanges, materialize, removeWorktree, worktreePathFor } from './layouts.js';

let root = '';
let deps: { treeRoot: string };
const PROJ_REL = 'scripts/demo';

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'versioning-e2e-'));
  deps = { treeRoot: join(root, 'trees') };
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('versioning e2e: truth → pointers → capture → drift → replay → delete', () => {
  it('runs the full projection lifecycle for a two-platform asset', () => {
    const t = AssetTree.open('script:demo', deps);
    const primary = 'multica';

    // —— 1) 真源同步（v1），双平台指针建立并物化（主平台用既有坐标）
    const v1 = t.syncTruth([{ treePath: 'demo.sh', content: 'v1' }], 'sync: from truth assets@a1b2c3')!;
    for (const p of ['multica', 'claude-code']) t.resetProjectionToTruth(p);
    const dirMc = join(root, worktreePathFor(PROJ_REL, 'multica', primary));
    const dirCc = join(root, worktreePathFor(PROJ_REL, 'claude-code', primary));
    materialize(t, 'multica', dirMc);
    materialize(t, 'claude-code', dirCc);
    expect(readFileSync(join(dirMc, 'demo.sh'), 'utf8')).toBe('v1');
    expect(readFileSync(join(dirCc, 'demo.sh'), 'utf8')).toBe('v1');
    expect(t.overview(['multica', 'claude-code']).pointers.every((p) => p.drifted === false)).toBe(true);

    // —— 2) multica 侧手改（外部改动）→ 捕获进投影分支 → 该平台漂移、claude-code 不动
    writeFileSync(join(dirMc, 'demo.sh'), 'hand edit by multica');
    const cap = captureExternalChanges(t, 'multica', dirMc);
    expect(cap.changed).toBe(true);
    expect(t.drift('multica')).toMatchObject({ ahead: 1, behind: 0, drifted: true });
    expect(t.drift('claude-code')!.drifted).toBe(false);
    // 真源文件未被投影改动污染
    expect(t.readFile(TRUTH_BRANCH, 'demo.sh')!.toString()).toBe('v1');

    // —— 3) 重投（以真源为准）→ 指针回 truth tip，物化对齐，漂移清零
    t.resetProjectionToTruth('multica');
    materialize(t, 'multica', dirMc);
    expect(readFileSync(join(dirMc, 'demo.sh'), 'utf8')).toBe('v1');
    expect(t.drift('multica')!.drifted).toBe(false);

    // —— 4) 采纳（以投影为准）：外部改动变成真源新提交 v2（assets 仓回写由服务端做，这里验证树语义）
    writeFileSync(join(dirMc, 'demo.sh'), 'adopted edit');
    captureExternalChanges(t, 'multica', dirMc);
    const adopted = t.readFile('projection/multica', 'demo.sh')!.toString();
    const v2 = t.syncTruth([{ treePath: 'demo.sh', content: adopted }], 'adopt: script:demo from projection')!;
    expect(t.diff(TRUTH_BRANCH, 'projection/multica')).toBe('');
    // claude-code 现在落后真源 1 版（扫描器会报）
    expect(t.drift('claude-code')).toMatchObject({ behind: 1, drifted: true });

    // —— 5) 指针回拨历史版（v1）→ 物化跟随 → 与真源漂移
    t.setBranchToCommit('projection/claude-code', v1);
    materialize(t, 'claude-code', dirCc);
    expect(readFileSync(join(dirCc, 'demo.sh'), 'utf8')).toBe('v1');
    expect(t.drift('claude-code')).toMatchObject({ ahead: 0, behind: 1, drifted: true });

    // —— 6) 删除投影 → 未物化态（分支消失；物化目录可清）
    expect(t.deleteProjection('claude-code')).toBe(true);
    removeWorktree(dirCc);
    expect(existsSync(dirCc)).toBe(false);
    expect(t.overview(['multica', 'claude-code']).pointers.find((p) => p.platform === 'claude-code')!.hash).toBeNull();

    // —— 7) 历史树完整：v1 → v2 两次真源提交 + 捕获提交全部可查
    const commits = t.allCommits(50);
    expect(commits.map((c) => c.subject)).toContain('sync: from truth assets@a1b2c3');
    expect(commits.map((c) => c.subject)).toContain('adopt: script:demo from projection');
    void v2;
  });

  it('two different assets keep independent histories in the same treeRoot (no cross-contamination)', () => {
    const a = AssetTree.open('adapter:hindsight-mcp-remote', deps);
    const b = AssetTree.open('autopilot:architecture_sweep', deps);
    a.syncTruth([{ treePath: 'hindsight-mcp-remote.py', content: 'bridge v1' }], 'sync: bridge');
    b.syncTruth(
      [
        { treePath: 'sweep.sh', content: 's1' },
        { treePath: 'lib/common_env.sh', content: 'c1' },
      ],
      'sync: sweep'
    );
    expect(a.allCommits().every((c) => !c.subject.includes('sweep'))).toBe(true);
    expect(b.allCommits().every((c) => !c.subject.includes('bridge'))).toBe(true);
    expect(a.readFile(TRUTH_BRANCH, 'lib/common_env.sh')).toBeNull();
    expect(b.readFile(TRUTH_BRANCH, 'sweep.sh')!.toString()).toBe('s1');
  });
});
