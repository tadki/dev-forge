// 投影物化层（Owner 2026-12-18 语义）：
// - worktreePathFor：主平台指针物化在既有坐标 <proj_rel>/（消费方路径不变）；其余平台各自物化在
//   <proj_rel>@<platformId>/（多平台可共用同一份投影 = 多分支同 tip 时内容一致，目录仍各自成套）；
// - materialize：把分支 tip 内容写进目录（覆盖陈旧、保留运行残留如 __pycache__——不做 clean checkout）；
// - captureExternalChanges：目录被外部直接改（新增/修改/删除）→ 指纹变化才提交到投影分支
//   （migration.md「指纹变了才 commit，避免 watcher 刷屏」）；之后 truth..projection 的 diff 即漂移项。
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import type { AssetTree } from './tree.js';

/** 类 2 投影区忽略清单（运行残留不进版本树） */
const IGNORE_PATTERNS: RegExp[] = [/^__pycache__($|\/)/, /\.pyc$/, /(^|\/)\.audit\.jsonl$/, /(^|\/)\.DS_Store$/];

export function worktreePathFor(projRel: string, platform: string, primaryPlatform: string): string {
  return platform === primaryPlatform ? projRel : `${projRel}@${platform}`;
}

function ignored(rel: string): boolean {
  const norm = rel.split(sep).join('/');
  return IGNORE_PATTERNS.some((re) => re.test(norm));
}

/** 递归列出目录下的文件（相对路径，应用忽略清单；目录不存在 → 空数组） */
function walkFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  const visit = (abs: string) => {
    for (const name of readdirSync(abs)) {
      const p = join(abs, name);
      const rel = relative(dir, p);
      if (ignored(rel)) continue;
      if (statSync(p).isDirectory()) visit(p);
      else out.push(rel.split(sep).join('/'));
    }
  };
  visit(dir);
  return out.sort();
}

/** 把分支 tip 的全部文件写入目录（覆盖陈旧；不删除目录里的多余文件）。返回写入文件数。 */
export function materialize(tree: AssetTree, platform: string, dir: string): number {
  const branch = `projection/${platform}`;
  if (tree.tip(branch) === null) {
    throw new Error(`投影分支不存在：${branch}（先为该平台建立指针）`);
  }
  const files = tree.readTree(branch);
  for (const [rel, content] of files) {
    const dest = join(dir, rel);
    mkdirSync(join(dest, '..'), { recursive: true });
    writeFileSync(dest, content);
  }
  return files.size;
}

/** 删除投影目录（该平台退回未物化态；目录不存在 → false） */
export function removeWorktree(dir: string): boolean {
  if (!existsSync(dir)) return false;
  rmSync(dir, { recursive: true, force: true });
  return true;
}

export interface CaptureResult {
  changed: boolean;
  /** 提交 hash（changed=false 时为 null） */
  hash: string | null;
  changedFiles: string[];
}

/** 内存文件成员（类 2 包装资产投影捕获的入参形状） */
export interface CaptureFile {
  treePath: string;
  content: Buffer | string;
}

/**
 * 内存文件捕获：把一组内存文件快照与 projection/<platform> 分支当前内容比较。
 * 无差异 → 返回 null 不产生提交；有差异 → 以该快照提交到投影分支（提交/空提交门控复用
 * commitProjection → commitFiles 单一实现，不另写 git 逻辑）。
 */
export function captureFiles(
  tree: AssetTree,
  platform: string,
  files: CaptureFile[],
  message?: string
): string | null {
  return tree.commitProjection(platform, files, message ?? `capture: ${platform} snapshot`);
}

/**
 * 外部改动捕获：目录内容 vs 投影分支 tip。
 * - 修改/新增：目录里的文件内容与 tip 不同（或 tip 没有）→ 纳入提交
 * - 删除：tip 有而目录没有（且目录存在）→ 从提交中剔除
 * 全部纳入后一次性提交（msg 带 [m]/[a]/[d] 标记），返回提交 hash。
 * 分支不存在 → { changed:false }（未物化态不捕获）。
 */
export function captureExternalChanges(tree: AssetTree, platform: string, dir: string): CaptureResult {
  const branch = `projection/${platform}`;
  if (tree.tip(branch) === null) return { changed: false, hash: null, changedFiles: [] };

  const tipFiles = tree.readTree(branch);
  const dirFiles = walkFiles(dir);
  const dirSet = new Set(dirFiles);
  const files: Array<{ treePath: string; content: Buffer | string }> = [];
  const changed: string[] = [];
  const marks: string[] = [];

  for (const rel of dirFiles) {
    const work = readFileSync(join(dir, rel));
    const known = tipFiles.get(rel);
    if (!known) {
      files.push({ treePath: rel, content: work });
      changed.push(rel);
      marks.push(`[a]${rel}`);
    } else if (!known.equals(work)) {
      files.push({ treePath: rel, content: work });
      changed.push(rel);
      marks.push(`[m]${rel}`);
    }
  }
  for (const [rel] of tipFiles) {
    if (!dirSet.has(rel)) {
      changed.push(rel);
      marks.push(`[d]${rel}`);
    }
  }
  if (changed.length === 0) return { changed: false, hash: null, changedFiles: [] };

  // 未变化的已跟踪文件保持原内容一起提交（commitProjection 的树 = 全量文件集）
  for (const [rel, content] of tipFiles) {
    if (dirSet.has(rel) && !changed.includes(rel)) files.push({ treePath: rel, content });
  }
  const hash = tree.commitProjection(platform, files, `capture: external change ${marks.join(' ')}`);
  return { changed: true, hash, changedFiles: changed };
}
