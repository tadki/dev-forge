// 投影区采集器（Phase 4 批 2，Owner 2026-12-17 定案）：
// 扫描 ~/.local/share/dev-forge/projections/**（类 2 自建可调用资产投影），
// 与真源（assets/ 内对应文件）比指纹 → drifted 进 diagnostics，走既有裁决（adopt/重投）。
// ref 注册表 = dev-forge 根 forge-registry.json（entries[kind:name].truth_files/proj_rel）。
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
}
interface Registry {
  entries?: Record<string, RegistryEntry>;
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

export const devforgeProjectionsCollector: Collector = {
  name: 'devforge-projections',
  mode: 'interval',
  intervalMs: 60_000,
  watchPaths: (ctx) => [join(ctx.paths.home, '.local', 'share', 'dev-forge', 'projections')],
  async collect(ctx: CollectContext) {
    const assets: Asset[] = [];
    const relations: Relation[] = [];
    const projRoot = join(ctx.paths.home, '.local', 'share', 'dev-forge', 'projections');
    const reg = (await readJson<Registry>(join(ctx.paths.devforge, 'forge-registry.json'))) ?? { entries: {} };

    for (const [ref, e] of Object.entries(reg.entries ?? {})) {
      if (!e.proj_rel || !e.truth_files?.length) continue;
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
            payload: { ref, kind: e.kind ?? 'unknown', drifted, truthPath, truthSha256: tSha, projectionSha256: pSha, run: e.run ?? null },
          })
        );
      }
    }
    return { assets, relations, diagnostics: ctx.diagnostics };
  },
};
