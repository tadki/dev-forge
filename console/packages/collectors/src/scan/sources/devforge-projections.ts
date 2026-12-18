// 投影区采集器（资产模型 v2，Owner 2026-12-18 语义）：
// 扫描投影区（类 2 自建可调用资产投影）+ 资产版本树（truth 库基线 / projection 分支）：
// - 指纹层：组合成员@库 vs 投影 sha256 对比（产出 projection 观测资产；payload 带 usedBy/shared 支持共享件波及提示）
// - 版本树层：树存在时 truth（库基线）自动同步（内容无变化不产生提交）+ 外部改动捕获进投影分支
//   + 漂移计数进 payload.treeDrift 与 warn 诊断 → 走裁决（adopt / 重投）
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
): { treeDrift: Record<string, { ahead: number; behind: number; drifted: boolean }>; notes: string[] } | null {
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
  const treeDrift: Record<string, { ahead: number; behind: number; drifted: boolean }> = {};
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
      for (const rel of e.truth_files) {
        const projFile = join(projRoot, e.proj_rel, peelMember(e, rel));
        const pSha = fileSha256(projFile);
        const truthPath = join(ctx.paths.assetRoot, rel);
        const tSha = fileSha256(truthPath);
        if (tSha === null) {
          // store-missing 信号：registry 成员在库中缺失（清单指向不存在的文件）——先于投影缺失判断
          ctx.diagnostics.push({
            level: 'warn',
            message: `[projection] ${ref} registry 成员在库中缺失：${rel}——补齐 assets 仓或修正 forge-registry.json`,
            path: truthPath,
          });
          continue;
        }
        if (pSha === null) {
          // 缺失信号（G4）：库里有但投影没有（成员未物化）→ 断链风险，显式告警而非静默
          ctx.diagnostics.push({
            level: 'warn',
            message: `[projection] ${ref} 组合成员未物化：${peelMember(e, rel)}（投影缺文件）——forge sync ${ref} 重物化`,
            path: projFile,
          });
          continue;
        }
        const drifted = tSha !== pSha;
        const refs = usage.get(rel) ?? [ref];
        const shared = refs.length > 1;
        if (drifted) {
          let msg = `[projection] ${ref} 组合成员@库 vs 投影不一致（projection=${pSha.slice(0, 12)} member@lib=${(tSha ?? 'absent').slice(0, 12)}）——裁决：forge sync 重投 或 采纳进库`;
          if (shared) {
            const others = refs.filter((r) => r !== ref);
            msg += `。共享件：另被 ${others.length} 个组合声明（${others.join(', ')}），adopt 波及他们`;
          }
          ctx.diagnostics.push({ level: 'warn', message: msg, path: projFile });
        }
        assets.push(
          asset({
            id: `custom:projection-${ref.replaceAll(':', '-')}-${(rel.split('/').pop() ?? rel).replaceAll('.', '-')}`,
            kind: 'custom',
            name: `投影 · ${ref} · ${rel.split('/').pop() ?? rel}`,
            summary: `${drifted ? 'DRIFTED' : 'in-sync'} · projection=${pSha.slice(0, 12)} member@lib=${(tSha ?? 'absent').slice(0, 12)}`,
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
              usedBy: refs.length,
              shared,
              usage: refs,
              ...(treeInfo ? { treeDrift: treeInfo.treeDrift } : {}),
            },
          })
        );
      }
    }
    return { assets, relations, diagnostics: ctx.diagnostics };
  },
};
