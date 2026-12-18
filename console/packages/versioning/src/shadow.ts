// 类 1 平台落点影子 git：平台文件不移动；把平台落点文件按指纹变化提交到 projection/<platform> 分支。
// 基线：投影分支缺失时以平台当前内容建 shadow baseline 提交（记「平台侧当前是什么」）；
// 之后每次扫描：内容有变化 → 捕获提交（msg 带 [m]/[a]/[d] 标记）。
import { existsSync, readFileSync, statSync } from 'node:fs';
import type { AssetTree } from './tree.js';

export interface ShadowMapping {
  /** 平台落点绝对路径（如 ~/.claude/skills/x/SKILL.md） */
  platformPath: string;
  /** 版本树内路径（资产内相对路径） */
  treePath: string;
}

export interface ShadowResult {
  changed: boolean;
  hash: string | null;
  changedFiles: string[];
}

function fileContent(path: string): Buffer | null {
  if (!existsSync(path) || !statSync(path).isFile()) return null;
  return readFileSync(path);
}

/** 平台落点 → 投影分支影子捕获（不移动文件；真实落点就是物化位） */
export function captureShadow(tree: AssetTree, platform: string, mappings: ShadowMapping[]): ShadowResult {
  const branch = `projection/${platform}`;
  const files: Array<{ treePath: string; content: Buffer | string }> = [];
  const changed: string[] = [];
  const marks: string[] = [];
  const tipFiles = tree.tip(branch) !== null ? tree.readTree(branch) : null;

  for (const m of mappings) {
    const cur = fileContent(m.platformPath);
    const known = tipFiles?.get(m.treePath) ?? null;
    if (cur === null) {
      if (known !== null) {
        changed.push(m.treePath); // 平台侧文件被删
        marks.push(`[d]${m.treePath}`);
      }
      continue; // 平台侧缺失且分支无记录 → 不计入
    }
    if (!known || !known.equals(cur)) {
      changed.push(m.treePath);
      marks.push(known ? `[m]${m.treePath}` : `[a]${m.treePath}`);
    }
  }
  if (changed.length === 0) return { changed: false, hash: null, changedFiles: [] };

  // 全量文件集：变化文件用平台现内容；未变化的已跟踪文件保持原内容
  for (const m of mappings) {
    const cur = fileContent(m.platformPath);
    if (cur !== null) {
      const inChanged = changed.includes(m.treePath);
      const known = tipFiles?.get(m.treePath);
      if (inChanged || !known) files.push({ treePath: m.treePath, content: cur });
      else files.push({ treePath: m.treePath, content: known });
    }
  }
  const msg = changedFilesMsg(marks, tipFiles === null);
  const hash = tree.commitProjection(platform, files, msg);
  return { changed: true, hash, changedFiles: changed };
}

function changedFilesMsg(marks: string[], isBaseline: boolean): string {
  if (isBaseline) return `shadow baseline: platform落点当前内容（${marks.join(' ')}）`;
  return `capture: shadow ${marks.join(' ')}`;
}

