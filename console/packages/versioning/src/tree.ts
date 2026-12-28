// 资产版本树（Owner 2026-12-18 定案：完全用 git 承载）
// 一个资产 = 一个版本树；多资产共存于同一 bare 仓（每资产一棵 orphan 根 DAG——互不相关，git 原生支持：
// 分支只是 commit 指针，无共同祖先的多棵树共存在同一对象库里完全合法且存储去重）。
//
// 约定（git 概念 → forge 语义）：
//   truth             分支：真源线（= master）——内容来自 assets 仓该资产的 truth_files
//   projection/<pid>  分支：平台指针——该平台当前使用的投影版本
//   commit            资产版本（真源提交 / 投影改动提交 / 外部改动捕获提交）
//   分支 tip 相同      不同平台共用同一份投影
//   git diff truth projection/<pid>   漂移检测
//
// 本包：纯 git 语义操作（execFile 驱动），不碰 registry.d / 审计（那两层归 collectors/server）。
// 目录：bare 仓在 treeRoot/<assetId 安全名>.git（每资产一仓），worktree 由服务端安排（见 layouts）。
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const TRUTH_BRANCH = 'truth';
export const PROJECTION_PREFIX = 'projection/';

export interface VersioningDeps {
  /** bare 仓根目录（每资产一个 <sanitized>.git） */
  treeRoot: string;
  /** 作者身份（git commit 用） */
  author?: string;
  authorEmail?: string;
}

export interface AssetRefSpec {
  /** 资产 id（版本树的键） */
  assetId: string;
  /** 真源文件：相对于 worktree 根的路径 → 在树里的相对路径（内容来自 assets 仓） */
  truthFiles: Array<{ treePath: string; content: Buffer | string }>;
}

export interface TreeCommit {
  hash: string;
  branch: string;
  parents: string[];
  date: string;
  subject: string;
  author: string;
}

/** 任意两分支对比结果（ahead/behind 描述第二个分支相对第一个分支，信息性） */
export interface BranchDiff {
  /** b 领先 a 的提交数（只有 b 有的提交） */
  ahead: number;
  /** b 落后 a 的提交数（只有 a 有的提交） */
  behind: number;
  /** 内容是否有差异（git diff --quiet 口径；提交图分叉但内容一致 → false） */
  drifted: boolean;
}

export interface ProjectionPointer {
  platform: string;
  branch: string;
  hash: string | null;
  /** 与 truth 分支的 diff（漂移量）；null 表示同 tip 或分支不存在 */
  ahead?: number;
  behind?: number;
  drifted?: boolean;
}

export interface TreeOverview {
  assetId: string;
  truthHash: string | null;
  pointers: ProjectionPointer[];
  /** 树内全部分支（含 truth 与 projection/*）：供可视化 */
  branches: Array<{ name: string; hash: string }>;
}

function sanitize(id: string): string {
  return id.replace(/[^a-zA-Z0-9._-]/g, '_');
}

/** 资产 ref → 版本树目录名（单一实现；AssetTree.pathFor 与跨投影对账共用） */
export function treeDirName(assetId: string): string {
  return `${sanitize(assetId)}.git`;
}

export class AssetTree {
  readonly assetId: string;
  readonly gitDir: string;
  private readonly deps: VersioningDeps;

  private constructor(assetId: string, gitDir: string, deps: VersioningDeps) {
    this.assetId = assetId;
    this.gitDir = gitDir;
    this.deps = deps;
  }

  static pathFor(assetId: string, deps: VersioningDeps): string {
    return join(deps.treeRoot, treeDirName(assetId));
  }

  static open(assetId: string, deps: VersioningDeps): AssetTree {
    const gitDir = AssetTree.pathFor(assetId, deps);
    if (!existsSync(join(gitDir, 'HEAD'))) {
      execFileSync('git', ['init', '--bare', '-q', gitDir]);
    }
    return new AssetTree(assetId, gitDir, deps);
  }

  static exists(assetId: string, deps: VersioningDeps): boolean {
    return existsSync(join(AssetTree.pathFor(assetId, deps), 'HEAD'));
  }

  private git(args: string[], opts: { cwd?: string; env?: Record<string, string>; input?: Buffer | string } = {}): string {
    const env = {
      ...process.env,
      GIT_DIR: this.gitDir,
      GIT_AUTHOR_NAME: this.deps.author ?? 'forge',
      GIT_AUTHOR_EMAIL: this.deps.authorEmail ?? 'forge@local',
      GIT_COMMITTER_NAME: this.deps.author ?? 'forge',
      GIT_COMMITTER_EMAIL: this.deps.authorEmail ?? 'forge@local',
      ...opts.env,
    };
    return execFileSync('git', args, { encoding: 'utf8', env, cwd: opts.cwd, input: opts.input as never, maxBuffer: 64 * 1024 * 1024, stdio: ['pipe', 'pipe', 'ignore'] });
  }

  /** 分支是否存在 */
  hasBranch(name: string): boolean {
    try {
      this.git(['rev-parse', '--verify', '-q', `refs/heads/${name}`]);
      return true;
    } catch {
      return false;
    }
  }

  /** 分支 tip hash（不存在 → null） */
  tip(name: string): string | null {
    try {
      return this.git(['rev-parse', '--verify', `refs/heads/${name}`]).trim();
    } catch {
      return null;
    }
  }

  /** 列出分支 → hash */
  branches(): Array<{ name: string; hash: string }> {
    const out = this.git(['for-each-ref', '--format=%(refname:short) %(objectname)', 'refs/heads']);
    return out
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        const [name, hash] = l.split(' ');
        return { name, hash };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** 把一组文件写成 tree 对象（临时 worktree + GIT_INDEX_FILE；对象目录指向 bare 仓） */
  private writeTree(files: Array<{ treePath: string; content: Buffer | string }>): string {
    // staging 目录落在 treeRoot 下（systemd ProtectSystem=strict 时 /tmp 只读；treeRoot 在可写区）
    mkdirSync(this.deps.treeRoot, { recursive: true });
    const tmp = mkdtempSync(join(this.deps.treeRoot, '.wt-'));
    const wt = join(tmp, 'wt');
    try {
      // 临时工作树只是 staging 区：GIT_OBJECT_DIRECTORY 指向 bare 仓的对象库，tree/blob 才落在树里
      const env = {
        ...process.env,
        GIT_OBJECT_DIRECTORY: join(this.gitDir, 'objects'),
        GIT_ALTERNATE_OBJECT_DIRECTORIES: '',
        GIT_INDEX_FILE: join(tmp, 'index'),
        GIT_AUTHOR_NAME: this.deps.author ?? 'forge',
        GIT_AUTHOR_EMAIL: this.deps.authorEmail ?? 'forge@local',
        GIT_COMMITTER_NAME: this.deps.author ?? 'forge',
        GIT_COMMITTER_EMAIL: this.deps.authorEmail ?? 'forge@local',
      };
      execFileSync('git', ['init', '-q', wt], { stdio: 'ignore' });
      for (const f of files) {
        const dest = join(wt, f.treePath);
        mkdirSync(join(dest, '..'), { recursive: true });
        writeFileSync(dest, f.content);
      }
      execFileSync('git', ['-c', 'core.bare=false', 'add', '-A'], { env, cwd: wt, stdio: 'pipe' });
      return execFileSync('git', ['write-tree'], { env, cwd: wt, encoding: 'utf8' }).trim();
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }

  /** 写一个 commit（tree = 文件集合；parent 可空=根提交） */
  private commitFiles(
    files: Array<{ treePath: string; content: Buffer | string }>,
    branch: string,
    message: string,
    parents: Array<string | null | undefined>,
    date?: string
  ): string | null {
    const tree = this.writeTree(files);
    const existingTip = this.tip(branch);
    if (existingTip) {
      const existingTree = this.git(['rev-parse', `${branch}^{tree}`]).trim();
      if (existingTree === tree) return null; // 内容无变化 → 不产生空提交
    }
    const args = ['commit-tree', tree, '-m', message];
    for (const p of parents) if (p) args.push('-p', p);
    const env: Record<string, string> = {};
    if (date) {
      env.GIT_AUTHOR_DATE = date;
      env.GIT_COMMITTER_DATE = date;
    }
    const commit = this.git(args, { env }).trim();
    this.git(['update-ref', `refs/heads/${branch}`, commit]);
    return commit;
  }

  /** 同步真源：truth 分支 ← 文件集合（内容无变化不产生提交） */
  syncTruth(files: AssetRefSpec['truthFiles'], message: string, date?: string): string | null {
    return this.commitFiles(files, TRUTH_BRANCH, message, [this.tip(TRUTH_BRANCH)], date);
  }

  /** 写投影分支（projection/<platform>），父提交 = 该分支 tip（或 truth tip 作为分叉点） */
  commitProjection(
    platform: string,
    files: Array<{ treePath: string; content: Buffer | string }>,
    message: string,
    date?: string,
    base?: string | null
  ): string | null {
    const branch = `${PROJECTION_PREFIX}${platform}`;
    const cur = this.tip(branch);
    const parent = cur ?? base ?? this.tip(TRUTH_BRANCH);
    return this.commitFiles(files, branch, message, [parent], date);
  }

  /** 从真源物化：投影分支指向 truth tip（同 tip = 与真源一致）；不产生提交，仅移动指针 */
  resetProjectionToTruth(platform: string): string | null {
    const branch = `${PROJECTION_PREFIX}${platform}`;
    const truthTip = this.tip(TRUTH_BRANCH);
    if (!truthTip) return null;
    this.git(['update-ref', `refs/heads/${branch}`, truthTip]);
    return truthTip;
  }

  /** 指针（分支）回拨到指定 commit（历史版本） */
  setBranchToCommit(branch: string, hash: string): void {
    this.git(['update-ref', `refs/heads/${branch}`, hash]);
  }

  /** 删除投影（分支删除；该平台退回未物化态） */
  deleteProjection(platform: string): boolean {
    const branch = `${PROJECTION_PREFIX}${platform}`;
    if (!this.hasBranch(branch)) return false;
    this.git(['update-ref', '-d', `refs/heads/${branch}`]);
    return true;
  }

  /** 取某分支（或 commit）的树内容 → { 相对路径: Buffer } */
  readTree(rev: string): Map<string, Buffer> {
    const out = new Map<string, Buffer>();
    const list = this.git(['ls-tree', '-r', '-z', rev]);
    for (const entry of list.split('\0').filter(Boolean)) {
      const tab = entry.indexOf('\t');
      const meta = entry.slice(0, tab).split(' ');
      const path = entry.slice(tab + 1);
      if (meta[1] !== 'blob') continue;
      out.set(path, execFileSync('git', ['cat-file', 'blob', meta[2]], { env: { ...process.env, GIT_DIR: this.gitDir }, maxBuffer: 64 * 1024 * 1024 }));
    }
    return out;
  }

  /** 某 rev 的单个文件内容（Buffer；不存在 → null） */
  readFile(rev: string, treePath: string): Buffer | null {
    try {
      return execFileSync('git', ['show', `${rev}:${treePath}`], { env: { ...process.env, GIT_DIR: this.gitDir }, maxBuffer: 64 * 1024 * 1024 });
    } catch {
      return null;
    }
  }

  /** 校验 commit 属于本树（返回规范化 full hash；不存在/不可达 → null） */
  findCommit(hash: string): string | null {
    try {
      const full = this.git(['rev-parse', '--verify', '-q', hash]).trim();
      if (!/^[0-9a-f]{40}$/.test(full)) return null;
      const reach = this.git(['rev-list', '--all']).split('\n').map((x) => x.trim());
      return reach.includes(full) ? full : null;
    } catch {
      return null;
    }
  }

  /** 分支历史（newest-first）；rev 可以是分支名或 '--all' */
  log(rev: string, limit = 50): TreeCommit[] {
    if (rev !== '--all' && !this.hasBranch(rev)) return [];
    const out = this.git(['log', rev, `--pretty=format:%H%x1f%P%x1f%cs%x1f%an%x1f%s`, '-n', String(limit)]);
    return out
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [hash, parents, date, author, subject] = line.split('\x1f');
        return { hash, branch: rev, parents: parents ? parents.split(' ') : [], date, author, subject };
      });
  }

  /** 全树提交（所有分支可达的去重提交，newest-first；供历史树可视化） */
  allCommits(limit = 200): TreeCommit[] {
    return this.log('--all', limit);
  }

  /** 两分支的 merge-base（共同祖先；无共同祖先 → null） */
  mergeBase(a: string, b: string): string | null {
    try {
      return this.git(['merge-base', a, b]).trim() || null;
    } catch {
      return null;
    }
  }

  /**
   * 三向合并（git merge-tree --write-tree，git 2.38+）：返回 { clean, treeHash?, conflictedFiles? }。
   * 不落 ref、不动工作树——由调用方决定怎么用结果（adopt 采纳走这条路）。
   */
  mergeTrees(a: string, b: string): { clean: boolean; treeHash: string; conflictedFiles: string[] } {
    // git merge-tree --write-tree 退出码：0=干净，1=冲突；输出：首行 tree hash，随后冲突文件清单（--name-only）
    let out = '';
    let code = 0;
    try {
      out = this.git(['merge-tree', '--write-tree', '--name-only', a, b]);
    } catch (e) {
      const err = e as { stdout?: string; status?: number };
      out = String(err.stdout ?? '');
      code = typeof err.status === 'number' ? err.status : 1;
    }
    const lines = out.split('\n').filter(Boolean);
    const treeHash = lines[0]?.trim() ?? '';
    if (code === 0) return { clean: true, treeHash, conflictedFiles: [] };
    // 冲突输出：首行 tree，空行分隔后是文件名（git 文档：conflicted file info 段）
    const conflictedFiles = lines.slice(1).filter((l) => !l.startsWith('Auto-merging') && !l.startsWith('CONFLICT'));
    return { clean: false, treeHash, conflictedFiles };
  }

  /** 取 tree hash 的完整文件表（mergetree 结果用；类似 readTree，rev 是 tree 对象） */
  readTreeObject(treeHash: string): Map<string, Buffer> {
    return this.readTree(treeHash);
  }

  /**
   * 任意两分支对比（单一实现，覆盖 truth vs projection 与跨投影 projection/<a> vs projection/<b>）：
   * 任一分支不存在 → null；drifted = 内容 diff 非空（git diff --quiet 同口径）；
   * ahead/behind 为提交图计数（描述 b 相对 a：b 领先 / b 落后），仅信息展示用。
   */
  branchDiff(a: string, b: string): BranchDiff | null {
    if (!this.hasBranch(a) || !this.hasBranch(b)) return null;
    const out = this.git(['rev-list', '--left-right', '--count', `${a}...${b}`]).trim();
    // left = 只有 a 有的提交（b 落后），right = 只有 b 有的提交（b 领先）
    const [behind, ahead] = out.split(/\s+/).map(Number);
    // 漂移 = 内容差异（git diff 无输出即内容一致）；ahead/behind 只是提交图计数（信息展示用）。
    // 场景：投影捕获的同内容提交（capture 后真源已采纳）→ 提交图分叉但内容一致 → 不算漂移。
    let drifted: boolean;
    try {
      this.git(['diff', '--quiet', a, b]);
      drifted = false;
    } catch {
      drifted = true; // git diff --quiet 有差异时以 1 退出
    }
    return { ahead, behind, drifted };
  }

  /** truth → projection 的漂移（ahead=投影领先 / behind=落后；无分支 → null） */
  drift(platform: string): BranchDiff | null {
    return this.branchDiff(TRUTH_BRANCH, `${PROJECTION_PREFIX}${platform}`);
  }

  /** 两个 rev 间的 textual diff（unified，供 UI 展示与漂移说明） */
  diff(a: string, b: string): string {
    try {
      return this.git(['diff', a, b]);
    } catch {
      return '';
    }
  }

  /** 总览：truth tip + 每个 projection 指针 + 漂移 */
  overview(platforms: string[]): TreeOverview {
    const truthHash = this.tip(TRUTH_BRANCH);
    const present = this.branches()
      .filter((b) => b.name.startsWith(PROJECTION_PREFIX))
      .map((b) => b.name.slice(PROJECTION_PREFIX.length));
    const all = [...new Set([...platforms, ...present])].sort();
    const pointers = all.map((platform) => {
      const branch = `${PROJECTION_PREFIX}${platform}`;
      const hash = this.tip(branch);
      const d = this.drift(platform);
      return {
        platform,
        branch,
        hash,
        ahead: d?.ahead,
        behind: d?.behind,
        drifted: d?.drifted,
      };
    });
    return { assetId: this.assetId, truthHash, pointers, branches: this.branches() };
  }
}
