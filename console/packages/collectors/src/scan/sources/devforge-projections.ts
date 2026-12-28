// 投影区采集器（资产模型 v2，Owner 2026-12-18 语义）：
// 扫描投影区（类 2 自建可调用资产投影）+ 资产版本树（truth 库基线 / projection 分支）：
// - 引用 Asset Model：扫描器产出 = 观测/诊断，**不产出「资产」**（资产只能是人工注册的组合 registry entry；
//   投影文件是资产生效的方式，不是资产）。本采集器只发 diagnostics（缺失/未物化/漂移）并做树簿记写，不 push asset。
// - 漂移判定单一来源 = 版本树 tree.drift（truth vs projection/<p>，git 口径，tree.ts:328）。
// - capture 钩子（树存在时）：truth（库基线）自动同步（内容无变化不产生提交）+ 外部改动捕获进投影分支
//   + 漂移计数进 payload.treeDrift 与 warn 诊断 → 走裁决（adopt / 重投）。
// - 无版本树的 ref：扫描不建树、不自产对比结论（无漂移 warn）；
//   G4 缺失信号保留（registry 成员库中缺失 / 投影未物化 → 显式 warn；是文件存在性信号，不是内容对比）。
// - 共享件：组合成员被多个组合声明（usedBy>1）时，分叉 warn 附 adopt 波及面提示。
// - 边界契约：组合解析归 store/composition（单一实现）；树操作归 @forge/versioning；
//   扫描层只做簿记写（syncTruth / captureExternalChanges），不做仲裁（adopt/replay/指针移动）。
import type { Asset, Relation } from '@forge/schema';
import { AssetTree, captureExternalChanges, captureFiles, worktreePathFor } from '@forge/versioning';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { readJson } from '../../core/util.js';
import { type CollectContext, type Collector } from '../../core/types.js';
import { kindFileShape, wrappedFiles } from '../../core/store-content.js';
import { TRUNCATION_MARK } from '../../platforms/multica/multica.js';
import { fileUsageIndex, memberFileSet, peelMember, type CompositionEntry } from '../../store/composition.js';

interface Registry {
  entries?: Record<string, CompositionEntry>;
}

type TreeDrift = Record<string, { ahead: number; behind: number; drifted: boolean }>;

interface ProjectionsCtx extends CollectContext {
  /** 采集轮资产注入（engine 经既有注入点传上一轮 state.assets；测试注入本轮采集资产） */
  shadowAssets?: () => Asset[];
}

/** 包装 kind 目录（ADR-0008/0012 类 2；即使 kind 未在 kindFileShape 映射也按目录识别） */
const WRAPPER_DIR_PREFIXES = ['agents/', 'skills/', 'registrations/', 'endpoints/'];

/** 包装 kind entry：kindFileShape 已映射，或 truth_files 落在包装目录下 */
function isWrappedEntry(e: CompositionEntry): boolean {
  if (e.kind && kindFileShape(e.kind) !== null) return true;
  return (e.truth_files ?? []).some((rel) => WRAPPER_DIR_PREFIXES.some((dir) => rel.startsWith(dir)));
}

/** 截断守卫：multica agent instructions 带截断标记 → 禁止 capture（防截断版本进历史） */
function isTruncatedAgent(asset: Asset): boolean {
  if (asset.kind !== 'agent') return false;
  const instructions = (asset.payload as { instructions?: unknown }).instructions;
  return typeof instructions === 'string' && instructions.includes(TRUNCATION_MARK);
}

/** 类 2 包装资产树扫描：truth ← assets 包装文件；projection/<p> ← 本轮采集资产（wrappedFiles 内存捕获） */
function scanWrappedTree(
  ctx: CollectContext,
  ref: string,
  e: CompositionEntry,
  roundAssets: Asset[]
): { treeDrift: TreeDrift; notes: string[] } {
  const tree = AssetTree.open(ref, { treeRoot: ctx.paths.versioningRoot });
  const missing: string[] = [];
  const files = memberFileSet(e, ctx.paths.assetRoot, { onMissing: (rel) => missing.push(rel) }).map(
    ({ treePath, content }) => ({ treePath, content })
  );
  const notes: string[] = [];
  if (missing.length > 0) {
    // 闭包不完整 → 不同步基线（防止用残缺成员集覆盖库基线），只记 note
    notes.push(`${ref}: 库基线同步跳过缺失成员 ${missing.join(', ')}（组合闭包不完整，不写残缺基线）`);
  } else if (files.length > 0) {
    tree.syncTruth(files, `sync: from truth assets@${assetRev(ctx.paths.assetRoot)}`);
  }
  const treeDrift: TreeDrift = {};
  for (const p of e.platforms ?? []) {
    const asset = roundAssets.find((a) => a.id === ref && a.platforms.includes(p));
    if (asset) {
      if (isTruncatedAgent(asset)) {
        ctx.diagnostics.push({
          level: 'warn',
          message: `[projection] ${ref} 采集内容被截断（${TRUNCATION_MARK}）——禁止 capture 到 projection/${p}`,
          path: asset.source.path,
        });
      } else {
        const wrapped = wrappedFiles(asset);
        if (wrapped.length > 0) {
          const hash = captureFiles(
            tree,
            p,
            wrapped,
            `capture: ${asset.kind} wrapped from collected assets@${assetRev(ctx.paths.assetRoot)}`
          );
          if (hash) notes.push(`${ref}: ${p} 包装资产已捕获 → projection/${p} @ ${hash.slice(0, 10)}`);
        }
      }
    }
    const d = tree.drift(p);
    if (d) treeDrift[p] = d;
  }
  return { treeDrift, notes };
}

function warnTreeDrift(ctx: CollectContext, ref: string, treeDrift: TreeDrift, path?: string): void {
  for (const [p, d] of Object.entries(treeDrift)) {
    if (!d.drifted) continue;
    ctx.diagnostics.push({
      level: 'warn',
      message: `[projection] ${ref} 投影分支 projection/${p} 与库基线分叉（+${d.ahead} / -${d.behind}）——裁决：重投对齐 或 采纳为库基线`,
      ...(path ? { path } : {}),
    });
  }
}

function fileSha256(path: string): string | null {
  if (!existsSync(path) || !statSync(path).isFile()) return null;
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

/** 版本树层扫描：库基线同步（缺失成员显式记 note）+ 指针外部改动捕获 + 漂移计数（树不存在 → 跳过） */
function scanTree(
  ctx: CollectContext,
  ref: string,
  e: CompositionEntry,
  projRoot: string
): { treeDrift: TreeDrift; notes: string[] } | null {
  const deps = { treeRoot: ctx.paths.versioningRoot };
  if (!AssetTree.exists(ref, deps)) return null;
  const tree = AssetTree.open(ref, deps);
  const missing: string[] = [];
  const files = memberFileSet(e, ctx.paths.assetRoot, { onMissing: (rel) => missing.push(rel) }).map(
    ({ treePath, content }) => ({ treePath, content })
  );
  const notes: string[] = [];
  if (missing.length > 0) {
    // 闭包不完整 → 不同步基线（防止用残缺成员集覆盖库基线），只记 note
    notes.push(`${ref}: 库基线同步跳过缺失成员 ${missing.join(', ')}（组合闭包不完整，不写残缺基线）`);
  } else if (files.length > 0) {
    tree.syncTruth(files, `sync: from truth assets@${assetRev(ctx.paths.assetRoot)}`);
  }
  const platforms = e.platforms ?? [];
  const primary = e.primary_platform ?? platforms[0];
  const treeDrift: TreeDrift = {};
  for (const p of platforms) {
    // 指针不存在则不建（版本管理归用户/仲裁操作；扫描只观测漂移）
    if (!primary || !tree.tip(`projection/${p}`)) continue;
    const dir = join(projRoot, worktreePathFor(e.proj_rel ?? '', p, primary));
    if (e.proj_rel && existsSync(dir)) {
      const cap = captureExternalChanges(tree, p, dir);
      if (cap.changed) notes.push(`${ref}: ${p} 外部改动已捕获 → projection/${p} @ ${cap.hash?.slice(0, 10)}`);
    }
    const d = tree.drift(p);
    if (d) treeDrift[p] = d;
  }
  return { treeDrift, notes };
}

function assetRev(assetRoot: string): string {
  try {
    return execFileSync('git', ['-C', assetRoot, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] }).trim();
  } catch {
    return 'no-commit';
  }
}

/** G4 缺失信号：registry 成员在库中缺失（清单指向不存在的文件）→ 显式 warn */
function warnStoreMissing(ctx: CollectContext, ref: string, rel: string, truthPath: string): void {
  ctx.diagnostics.push({
    level: 'warn',
    message: `[projection] ${ref} registry 成员在库中缺失：${rel}——补齐 assets 仓或修正 forge-registry.json`,
    path: truthPath,
  });
}

/** G4 缺失信号：库里有但投影没有（成员未物化）→ 断链风险，显式告警而非静默 */
function warnUnmaterialized(ctx: CollectContext, ref: string, treePath: string, projFile: string): void {
  ctx.diagnostics.push({
    level: 'warn',
    message: `[projection] ${ref} 组合成员未物化：${treePath}（投影缺文件）——forge sync ${ref} 重物化`,
    path: projFile,
  });
}

/** 已物化的组合成员观测：漂移判定只来自 tree.drift（drifted=null 表示该 ref 无版本树，未判定） */
interface MemberObservation {
  ref: string;
  entry: CompositionEntry;
  rel: string;
  projFile: string;
  truthPath: string;
  pSha: string;
  tSha: string;
  drifted: boolean | null;
  driftPlatforms: Array<[string, { ahead: number; behind: number; drifted: boolean }]>;
  treeInfo: ReturnType<typeof scanTree>;
  refs: string[];
}

/** 树分叉 warn：判定来自 tree.drift；共享件附 adopt 波及面提示 */
function warnOnTreeDrift(ctx: CollectContext, o: MemberObservation): void {
  if (!o.drifted) return;
  const detail = o.driftPlatforms.map(([p, d]) => `projection/${p}（+${d.ahead} / -${d.behind}）`).join('、');
  let msg = `[projection] ${o.ref} 组合成员与库基线分叉：${detail}——裁决：重投对齐 或 采纳为库基线`;
  const others = o.refs.filter((r) => r !== o.ref);
  if (others.length > 0) {
    msg += `。共享件：另被 ${others.length} 个组合声明（${others.join(', ')}），adopt 波及他们`;
  }
  ctx.diagnostics.push({ level: 'warn', message: msg, path: o.projFile });
}

export const devforgeProjectionsCollector: Collector = {
  name: 'devforge-projections',
  mode: 'interval',
  intervalMs: 60_000,
  watchPaths: (ctx) => [ctx.paths.projectionsRoot],
  async collect(ctx: CollectContext) {
    const relations: Relation[] = [];
    const projRoot = ctx.paths.projectionsRoot;
    const reg = (await readJson<Registry>(ctx.paths.forgeRegistry)) ?? { entries: {} };
    const usage = fileUsageIndex(reg.entries ?? {});
    const roundAssets = (ctx as ProjectionsCtx).shadowAssets?.() ?? [];

    for (const [ref, e] of Object.entries(reg.entries ?? {})) {
      if (isWrappedEntry(e)) {
        if (!e.truth_files?.length) continue;
        try {
          const info = scanWrappedTree(ctx, ref, e, roundAssets);
          for (const note of info.notes) ctx.diagnostics.push({ level: 'info', message: `[projection-tree] ${note}` });
          warnTreeDrift(ctx, ref, info.treeDrift);
        } catch (err) {
          ctx.diagnostics.push({ level: 'warn', message: `[projection-tree] ${ref} 版本树扫描失败：${String(err).slice(0, 200)}` });
        }
        continue;
      }
      if (!e.proj_rel || !e.truth_files?.length) continue;
      let treeInfo: ReturnType<typeof scanTree> = null;
      try {
        treeInfo = scanTree(ctx, ref, e, projRoot);
        for (const note of treeInfo?.notes ?? []) ctx.diagnostics.push({ level: 'info', message: `[projection-tree] ${note}` });
        warnTreeDrift(ctx, ref, treeInfo?.treeDrift ?? {}, join(projRoot, e.proj_rel));
      } catch (err) {
        ctx.diagnostics.push({ level: 'warn', message: `[projection-tree] ${ref} 版本树扫描失败：${String(err).slice(0, 200)}` });
      }
      // 漂移判定单一路径：版本树 tree.drift（树不存在 → 无判定；扫描不自产对比结论）
      const driftPlatforms = Object.entries(treeInfo?.treeDrift ?? {}).filter(([, d]) => d.drifted);
      for (const rel of e.truth_files) {
        const treePath = peelMember(e, rel);
        const projFile = join(projRoot, e.proj_rel, treePath);
        const truthPath = join(ctx.paths.assetRoot, rel);
        const pSha = fileSha256(projFile);
        const tSha = fileSha256(truthPath);
        if (tSha === null) {
          warnStoreMissing(ctx, ref, rel, truthPath);
          continue;
        }
        if (pSha === null) {
          warnUnmaterialized(ctx, ref, treePath, projFile);
          continue;
        }
        const obs: MemberObservation = {
          ref,
          entry: e,
          rel,
          projFile,
          truthPath,
          pSha,
          tSha,
          drifted: treeInfo === null ? null : driftPlatforms.length > 0,
          driftPlatforms,
          treeInfo,
          refs: usage.get(rel) ?? [ref],
        };
        warnOnTreeDrift(ctx, obs);
      }
    }
    return { assets: [], relations, diagnostics: ctx.diagnostics };
  },
};
