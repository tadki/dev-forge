// 投影区采集器（Phase 4 批 2 → 批 5 升级，Owner 2026-12-18 语义）：
// 扫描投影区（类 2 自建可调用资产投影）+ 资产版本树（truth/projection 分支）：
// - 指纹层：投影文件 vs 真源文件 sha256 对比（既有行为，产出 projection 观测资产）
// - 版本树层（新增）：树存在时 truth 自动同步（内容无变化不产生提交）+ 外部改动捕获进投影分支
//   + 漂移计数进 payload.treeDrift 与 warn 诊断 → 走裁决（adopt / 重投）
// ref 注册表 = forge-registry.json（entries[kind:name].truth_files/proj_rel/platforms）。
// 树操作经 @forge/versioning（dynamic import：库路径保持在 collector 包内测试可用，构建时外置）。
import type { Asset, Relation } from '@forge/schema';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { readJson } from '../../core/util.js';
import { asset, exemptSource, type CollectContext, type Collector } from '../../core/types.js';

interface RegistryEntry {
  kind?: string;
  name?: string;
  truth_files?: string[];
  proj_rel?: string;
  strip_prefix?: string;
  run?: string;
  platforms?: string[];
  primary_platform?: string;
}
interface Registry {
  entries?: Record<string, RegistryEntry>;
}

interface AssetTreeLike {
  exists(assetId: string, deps: { treeRoot: string }): boolean;
}
interface VersioningCore {
  AssetTree: AssetTreeLike & {
    open(assetId: string, deps: { treeRoot: string }): {
      syncTruth(files: Array<{ treePath: string; content: Buffer | string }>, message: string): string | null;
      captureExternalChanges?(...args: never[]): never;
      tip(branch: string): string | null;
      drift(platform: string): { ahead: number; behind: number; drifted: boolean } | null;
    };
  };
  captureExternalChanges: (tree: unknown, platform: string, dir: string) => { changed: boolean; hash: string | null };
  worktreePathFor: (projRel: string, platform: string, primary: string) => string;
}

let cachedVersioning: VersioningCore | null = null;
async function loadVersioning(): Promise<VersioningCore | null> {
  if (cachedVersioning) return cachedVersioning;
  try {
    // 构建后：@forge/versioning（server 依赖）；源码单测：相对路径（collectors 不依赖 versioning 包）
    const mod = await import(/* @vite-ignore */ '@forge/versioning').catch(() =>
      import(/* @vite-ignore */ '../../../../versioning/dist/index.js')
    );
    cachedVersioning = mod as unknown as VersioningCore;
    return cachedVersioning;
  } catch {
    return null;
  }
}

function fileSha256(path: string): string | null {
  if (!existsSync(path) || !statSync(path).isFile()) return null;
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function peelRel(entry: RegistryEntry, rel: string): string {
  const strip = entry.strip_prefix ?? '';
  if (strip && rel.startsWith(strip)) return rel.slice(strip.length);
  return rel.split('/').pop() ?? rel;
}

/** 版本树层扫描：每资产树的 truth 同步 + 指针外部改动捕获 + 漂移计数（树不存在 → 跳过） */
async function scanTree(
  ctx: CollectContext,
  ref: string,
  e: RegistryEntry,
  projRoot: string
): Promise<{ treeDrift: Record<string, { ahead: number; behind: number; drifted: boolean }>; notes: string[] } | null> {
  const v = await loadVersioning();
  if (!v) return null;
  const deps = { treeRoot: ctx.paths.versioningRoot };
  if (!v.AssetTree.exists(ref, deps)) return null;
  const tree = v.AssetTree.open(ref, deps);
  const files = (e.truth_files ?? [])
    .map((rel) => ({ treePath: peelRel(e, rel), abs: join(ctx.paths.assetRoot, rel) }))
    .filter((f) => existsSync(f.abs))
    .map((f) => ({ treePath: f.treePath, content: readFileSync(f.abs) }));
  if (files.length > 0) {
    const before = tree.tip('truth');
    tree.syncTruth(files, `sync: from truth assets@${assetRev(ctx.paths.assetRoot)}`);
    if (tree.tip('truth') !== before) {
      /* truth 前进：记录（新版本）——不刷屏，仅一次提交 */
    }
  }
  const platforms = e.platforms ?? [];
  const primary = e.primary_platform ?? platforms[0];
  const treeDrift: Record<string, { ahead: number; behind: number; drifted: boolean }> = {};
  const notes: string[] = [];
  for (const p of platforms) {
    // 指针不存在则不建（树版本管理归用户操作/forge sync；扫描只观测漂移）
    if (!primary || !tree.tip(`projection/${p}`)) continue;
    const dir = join(projRoot, v.worktreePathFor(e.proj_rel ?? '', p, primary));
    if (e.proj_rel && existsSync(dir)) {
      const cap = v.captureExternalChanges(tree, p, dir);
      if (cap.changed) notes.push(`${ref}: ${p} 外部改动已捕获 → projection/${p} @ ${cap.hash?.slice(0, 10)}`);
    }
    const d = tree.drift(p);
    if (d) treeDrift[p] = d;
  }
  return { treeDrift, notes };
}

function assetRev(assetRoot: string): string {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { execFileSync } = require('node:child_process') as typeof import('node:child_process');
    return execFileSync('git', ['-C', assetRoot, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] }).trim();
  } catch {
    return 'no-commit';
  }
}

export const devforgeProjectionsCollector: Collector = {
  name: 'devforge-projections',
  mode: 'interval',
  intervalMs: 60_000,
  watchPaths: (ctx) => [ctx.paths.projectionsRoot],
  async collect(ctx: CollectContext) {
    const assets: Asset[] = [];
    const relations: Relation[] = [];
    const projRoot = ctx.paths.projectionsRoot;
    const reg = (await readJson<Registry>(ctx.paths.forgeRegistry)) ?? { entries: {} };

    for (const [ref, e] of Object.entries(reg.entries ?? {})) {
      if (!e.proj_rel || !e.truth_files?.length) continue;
      let treeInfo: Awaited<ReturnType<typeof scanTree>> = null;
      try {
        treeInfo = await scanTree(ctx, ref, e, projRoot);
        for (const note of treeInfo?.notes ?? []) ctx.diagnostics.push({ level: 'info', message: `[projection-tree] ${note}` });
        for (const [p, d] of Object.entries(treeInfo?.treeDrift ?? {})) {
          if (d.drifted) {
            ctx.diagnostics.push({
              level: 'warn',
              message: `[projection] ${ref} 投影分支 projection/${p} 与真源分叉（+${d.ahead} / -${d.behind}）——裁决：重投对齐 或 采纳为真源`,
              path: join(projRoot, e.proj_rel),
            });
          }
        }
      } catch (err) {
        ctx.diagnostics.push({ level: 'warn', message: `[projection-tree] ${ref} 版本树扫描失败：${String(err).slice(0, 200)}` });
      }
      for (const rel of e.truth_files) {
        const projFile = join(projRoot, e.proj_rel, peelRel(e, rel));
        const pSha = fileSha256(projFile);
        if (pSha === null) continue; // 未物化 → 不产资产（forge sync 后出现）
        const truthPath = join(ctx.paths.assetRoot, rel);
        const tSha = fileSha256(truthPath);
        const drifted = tSha !== null && tSha !== pSha;
        if (drifted) {
          ctx.diagnostics.push({
            level: 'warn',
            message: `[projection] ${ref} 投影与真源指纹不一致（projection=${pSha.slice(0, 12)} truth=${(tSha ?? '').slice(0, 12)}）——裁决：forge sync 重投 或 采纳进真源`,
            path: projFile,
          });
        }
        assets.push(
          asset({
            id: `custom:projection-${ref.replaceAll(':', '-')}-${(rel.split('/').pop() ?? rel).replaceAll('.', '-')}`,
            kind: 'custom',
            name: `投影 · ${ref} · ${rel.split('/').pop() ?? rel}`,
            summary: `${drifted ? 'DRIFTED' : 'in-sync'} · projection=${pSha.slice(0, 12)} truth=${(tSha ?? 'absent').slice(0, 12)}`,
            attach: { level: 'user' },
            enforcement: 'derived',
            platforms: [],
            provenance: 'first-party',
            tags: ['projection', 'devforge', drifted ? 'drifted' : 'insync'],
            source: exemptSource('devforge-projections', projFile, { sha256: pSha, locator: `truth:${truthPath}` }),
            payload: {
              ref,
              kind: e.kind ?? 'unknown',
              drifted,
              truthPath,
              truthSha256: tSha,
              projectionSha256: pSha,
              run: e.run ?? null,
              ...(treeInfo ? { treeDrift: treeInfo.treeDrift } : {}),
            },
          })
        );
      }
    }
    return { assets, relations, diagnostics: ctx.diagnostics };
  },
};
