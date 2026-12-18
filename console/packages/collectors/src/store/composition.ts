// 组合解析器（资产模型 v2 边界契约 · 层 2，单一实现）：
//   registry 声明（forge-registry.json）→ 组合解析（成员 peel / 投影坐标 / 用量索引 / 缺失成员显式报告）
// server（仲裁面）与采集器（扫描面）共用本模块；@forge/versioning 只管纯树操作；本项目不做树写、仲裁、审计。
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { worktreePathFor } from '@forge/versioning';

/** 组合（资产壳）声明：truth_files = 运行闭包成员清单（相对 assets 根） */
export interface CompositionEntry {
  kind?: string;
  name?: string;
  truth_files?: string[];
  proj_rel?: string;
  strip_prefix?: string;
  run?: string;
  platforms?: string[];
  primary_platform?: string;
}

export interface CompositionRegistry {
  entries?: Record<string, CompositionEntry>;
}

export interface CompositionMember {
  /** 相对 assets 根的路径（= 文件内容身份 'lib:<rel>'） */
  rel: string;
  /** 树内相对路径（peel 后：truth_files 去掉 strip_prefix，否则取 basename） */
  treePath: string;
  /** 绝对路径（assets 根 + rel） */
  abs: string;
}

export interface ResolvedComposition {
  ref: string;
  kind: string;
  name: string;
  members: CompositionMember[];
  /** 投影目录相对路径（必须是目录语义）；可能为空 = truth only */
  projRel: string | null;
  platforms: string[];
  primary: string | null;
  run: string | null;
}

/** 加载 registry（读不到 → 空表；调用方按需报错） */
export function loadCompositionRegistry(path: string): Record<string, CompositionEntry> {
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as CompositionRegistry;
    return raw.entries ?? {};
  } catch {
    return {};
  }
}

/** 成员文件在树内的相对路径：strip_prefix 去掉 → 保持资产内相对层级；否则取 basename */
export function peelMember(entry: CompositionEntry, rel: string): string {
  const strip = entry.strip_prefix ?? '';
  if (strip && rel.startsWith(strip)) return rel.slice(strip.length);
  return rel.split('/').pop() ?? rel;
}

export function declaredPlatforms(entry: CompositionEntry): string[] {
  return entry.platforms ?? [];
}

export function primaryPlatform(entry: CompositionEntry): string | null {
  return entry.primary_platform ?? declaredPlatforms(entry)[0] ?? null;
}

/** 投影物化目录：主平台 <projRoot>/<proj_rel>；其余平台 <projRoot>/<proj_rel>@<platform>（坐标规则只在 versioning 一处） */
export function projectionDirFor(projRoot: string, projRel: string, platform: string, primary: string): string {
  return join(projRoot, worktreePathFor(projRel, platform, primary));
}

export function resolveComposition(ref: string, entry: CompositionEntry, assetsRoot: string): ResolvedComposition {
  return {
    ref,
    kind: entry.kind ?? 'unknown',
    name: entry.name ?? ref,
    members: (entry.truth_files ?? []).map((rel) => ({
      rel,
      treePath: peelMember(entry, rel),
      abs: join(assetsRoot, rel),
    })),
    projRel: entry.proj_rel ?? null,
    platforms: declaredPlatforms(entry),
    primary: primaryPlatform(entry),
    run: entry.run ?? null,
  };
}

/** 缺失成员策略：server 注入 throw（报错列出缺失清单）；扫描器注入收集（warn 诊断） */
export interface MemberFileSetOptions {
  onMissing: (rel: string) => void;
}

/** 成员文件集（treePath → 内容）：缺失成员逐个回调 onMissing，绝不静默过滤 */
export function memberFileSet(
  entry: CompositionEntry,
  assetsRoot: string,
  opts: MemberFileSetOptions
): Array<{ treePath: string; rel: string; content: Buffer }> {
  const out: Array<{ treePath: string; rel: string; content: Buffer }> = [];
  for (const rel of entry.truth_files ?? []) {
    const abs = join(assetsRoot, rel);
    if (!existsSync(abs)) {
      opts.onMissing(rel);
      continue;
    }
    out.push({ treePath: peelMember(entry, rel), rel, content: readFileSync(abs) });
  }
  return out;
}

/**
 * 派生用量索引：成员 rel → 声明它的 ref 列表（出现在多处即共享件；不手写、不维护）。
 * 孤儿检测 = asset-like 文件 ∉ 本索引 keys。
 */
export function fileUsageIndex(registry: Record<string, CompositionEntry>): Map<string, string[]> {
  const index = new Map<string, string[]>();
  for (const [ref, entry] of Object.entries(registry)) {
    for (const rel of entry.truth_files ?? []) {
      const list = index.get(rel);
      if (list) {
        if (!list.includes(ref)) list.push(ref);
      } else {
        index.set(rel, [ref]);
      }
    }
  }
  return index;
}

/** 组合成员集合内某成员是否为共享件（被 >1 个组合声明） */
export function isSharedMember(index: Map<string, string[]>, rel: string): boolean {
  return (index.get(rel) ?? []).length > 1;
}
