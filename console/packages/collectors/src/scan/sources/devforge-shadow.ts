// 类 1 平台落点影子采集器（批 7，Owner 2026-12-18 语义）：
// 扫描到的自建平台落点资产（first-party、绝对路径、claude-code 平台）→ 每资产一棵版本树 →
// captureShadow 把落点内容/外部改动提交到 projection/claude-code 分支（不移动平台文件）。
// 产出：一张 custom:shadow-summary 汇总资产（considered/baselines/captured 计数 + 明细），
// 捕获到外部改动时出 info 诊断（不刷屏：指纹无变化静默）。
import type { Asset, Relation } from '@forge/schema';
import { basename } from 'node:path';
import type { CollectContext, Collector } from '../../core/types.js';
import type { ShadowMapping } from '@forge/versioning';

interface ShadowCtx extends CollectContext {
  /** 参与影子的平台落点资产（engine 注入；缺省 = 全量 first-party claude-code 内容型资产） */
  shadowAssets?: () => Asset[];
}

let versioning: typeof import('@forge/versioning') | null = null;
async function v(): Promise<typeof import('@forge/versioning') | null> {
  if (versioning) return versioning;
  try {
    versioning = await import('@forge/versioning');
    return versioning;
  } catch {
    return null;
  }
}

/** 参与影子条件：自建 + 绝对路径落点 + 内容可读 + 平台含 claude-code */
function eligible(a: Asset): boolean {
  return (
    a.provenance === 'first-party' &&
    a.source.path.startsWith('/') &&
    a.platforms.includes('claude-code') &&
    !a.id.startsWith('custom:') &&
    !a.id.startsWith('registry:')
  );
}

export const devforgeShadowCollector: Collector = {
  name: 'devforge-shadow',
  mode: 'interval',
  intervalMs: 120_000,
  watchPaths: () => [],
  async collect(ctx: CollectContext) {
    const assets: Asset[] = [];
    const relations: Relation[] = [];
    const core = await v();
    if (!core) {
      ctx.diagnostics.push({ level: 'warn', message: '[shadow] @forge/versioning 不可用，影子采集跳过' });
      return { assets, relations, diagnostics: ctx.diagnostics };
    }
    const sctx = ctx as ShadowCtx;
    const candidates = (sctx.shadowAssets?.() ?? []).filter(eligible);
    let baselines = 0;
    let captured = 0;
    const details: Array<{ assetId: string; changed: boolean; hash: string | null }> = [];

    for (const a of candidates) {
      try {
        const tree = core.AssetTree.open(a.id, { treeRoot: ctx.paths.versioningRoot });
        const mapping: ShadowMapping[] = [
          { platformPath: a.source.path, treePath: basename(a.source.path) },
        ];
        // 真源同步（store 副本内容若在 payload 里，以其为 truth 基准；否则以落点当前内容）
        const content = (a.payload as { content?: unknown }).content;
        const treePath = basename(a.source.path);
        if (typeof content === 'string') {
          tree.syncTruth([{ treePath, content }], `sync: from store ${a.id}`);
        }
        const before = tree.tip('projection/claude-code');
        const r = core.captureShadow(tree, 'claude-code', mapping);
        if (r.changed && before === null) baselines++;
        else if (r.changed) captured++;
        details.push({ assetId: a.id, changed: r.changed, hash: r.hash });
        if (r.changed && before !== null) {
          ctx.diagnostics.push({ level: 'info', message: `[shadow] ${a.id} 平台落点改动已捕获 → projection/claude-code @ ${r.hash?.slice(0, 10)}` });
        }
      } catch (e) {
        ctx.diagnostics.push({ level: 'warn', message: `[shadow] ${a.id} 影子失败：${String(e).slice(0, 150)}` });
      }
    }

    assets.push(
      {
        id: 'custom:shadow-summary',
        kind: 'custom',
        name: '影子采集 · 平台落点版本',
        summary: `considered=${candidates.length} baselines=${baselines} captured=${captured}`,
        attach: { level: 'user' },
        enforcement: 'derived',
        platforms: [],
        provenance: 'first-party',
        tags: ['shadow', 'devforge', 'versioning'],
        enabled: true,
        source: { collector: 'devforge-shadow', path: 'devforge://shadow-summary', platform: 'none' },
        payload: { considered: candidates.length, baselines, captured, details: details.slice(0, 50) },
      } as Asset
    );
    return { assets, relations, diagnostics: ctx.diagnostics };
  },
};
