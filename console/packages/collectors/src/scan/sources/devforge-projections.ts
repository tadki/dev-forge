// 投影区采集器（资产模型 v2，Owner 2026-12-18 语义）：
// 扫描投影区（类 2 自建可调用资产投影）+ 资产版本树（truth 库基线 / projection 分支）：
// - 漂移判定单一来源 = 版本树 tree.drift（truth vs projection/<p>，git 口径，tree.ts:328）。
//   sha256 只作观测标注（source.sha256 / payload.truthSha256 / payload.projectionSha256），
//   不参与 drifted 判定（模块契约 §1.2：扫描器不自产对比结论，docs/refactor/module-contracts.md）。
// - capture 钩子（树存在时）：truth（库基线）自动同步（内容无变化不产生提交）+ 外部改动捕获进投影分支
//   + 漂移计数进 payload.treeDrift 与 warn 诊断 → 走裁决（adopt / 重投）。
// - 无版本树的 ref：扫描不建树、不自产对比结论 → 观测资产 drifted = null（未判定），无漂移 warn；
//   G4 缺失信号保留（registry 成员库中缺失 / 投影未物化 → 显式 warn；是文件存在性信号，不是内容对比）。
// - 共享件：组合成员被多个组合声明（usedBy>1）时，分叉 warn 附 adopt 波及面提示。
// - 边界契约：组合解析归 store/composition（单一实现）；树操作归 @forge/versioning；
//   扫描层只做簿记写（syncTruth / captureExternalChanges），不做仲裁（adopt/replay/指针移动）。
import type { Asset, Relation } from '@forge/schema';
import { AssetTree, captureExternalChanges, worktreePathFor } from '@forge/versioning';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { readJson } from '../../core/util.js';
import { asset, exemptSource, type CollectContext, type Collector } from '../../core/types.js';
import { fileUsageIndex, memberFileSet, peelMember, type CompositionEntry } from '../../store/composition.js';

interface Registry {
  entries?: Record<string, CompositionEntry>;
}

type TreeDrift = Record<string, { ahead: number; behind: number; drifted: boolean }>;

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
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { execFileSync } = require('node:child_process') as typeof import('node:child_process');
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

/** 观测资产 custom:projection-<ref>-<file>：drifted / tags 判定取树；sha256 仅作标注 */
function observationAsset(o: MemberObservation): Asset {
  const verdict = o.treeInfo === null ? 'notree' : o.drifted ? 'drifted' : 'insync';
  const shaNote = `projection=${o.pSha.slice(0, 12)} member@lib=${o.tSha.slice(0, 12)}`;
  const summary =
    o.treeInfo === null ? `无版本树（未判定） · ${shaNote}` : `${o.drifted ? 'DRIFTED' : 'in-sync'} · ${shaNote}`;
  return asset({
    id: `custom:projection-${o.ref.replaceAll(':', '-')}-${(o.rel.split('/').pop() ?? o.rel).replaceAll('.', '-')}`,
    kind: 'custom',
    name: `投影 · ${o.ref} · ${o.rel.split('/').pop() ?? o.rel}`,
    summary,
    attach: { level: 'user' },
    enforcement: 'derived',
    platforms: [],
    provenance: 'first-party',
    tags: ['projection', 'devforge', verdict],
    source: exemptSource('devforge-projections', o.projFile, { sha256: o.pSha, locator: `truth:${o.truthPath}` }),
    payload: {
      ref: o.ref,
      kind: o.entry.kind ?? 'unknown',
      drifted: o.drifted,
      truthPath: o.truthPath,
      truthSha256: o.tSha,
      projectionSha256: o.pSha,
      run: o.entry.run ?? null,
      usedBy: o.refs.length,
      shared: o.refs.length > 1,
      usage: o.refs,
      ...(o.treeInfo ? { treeDrift: o.treeInfo.treeDrift } : {}),
    },
  });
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
    const assets: Asset[] = [];
    const relations: Relation[] = [];
    const projRoot = ctx.paths.projectionsRoot;
    const reg = (await readJson<Registry>(ctx.paths.forgeRegistry)) ?? { entries: {} };
    const usage = fileUsageIndex(reg.entries ?? {});

    for (const [ref, e] of Object.entries(reg.entries ?? {})) {
      if (!e.proj_rel || !e.truth_files?.length) continue;
      let treeInfo: ReturnType<typeof scanTree> = null;
      try {
        treeInfo = scanTree(ctx, ref, e, projRoot);
        for (const note of treeInfo?.notes ?? []) ctx.diagnostics.push({ level: 'info', message: `[projection-tree] ${note}` });
        for (const [p, d] of Object.entries(treeInfo?.treeDrift ?? {})) {
          if (d.drifted) {
            ctx.diagnostics.push({
              level: 'warn',
              message: `[projection] ${ref} 投影分支 projection/${p} 与库基线分叉（+${d.ahead} / -${d.behind}）——裁决：重投对齐 或 采纳为库基线`,
              path: join(projRoot, e.proj_rel),
            });
          }
        }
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
        assets.push(observationAsset(obs));
      }
    }
    return { assets, relations, diagnostics: ctx.diagnostics };
  },
};
