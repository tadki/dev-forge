// 类 1 平台落点观测采集器（按 Asset Model 修正 2026-12-18）：
// 文件的版本历史在真源库 / assets 仓（文件做"可引用的身份"），文件不建版本树；
// 本采集器只观测落点（considered + 内容指纹），不建树、不产"资产版本变动"。
// 落点文件的漂移由对账（指纹 / store-drift）呈现。
import type { Asset, Relation } from '@forge/schema';
import { sha256 } from '../../core/util.js';
import type { CollectContext, Collector } from '../../core/types.js';

interface ShadowCtx extends CollectContext {
  /** 参与影子的平台落点资产（engine 注入；缺省 = 全量 first-party claude-code 内容型资产） */
  shadowAssets?: () => Asset[];
}

/** 参与影子条件：自建 + 绝对路径落点 + 内容可读 + 平台含 claude-code */
function eligible(a: Asset): boolean {
  return (
    (a.payload as { registry?: { declared?: boolean } }).registry?.declared === true &&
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
    const sctx = ctx as ShadowCtx;
    const candidates = (sctx.shadowAssets?.() ?? []).filter(eligible);
    const details: Array<{ assetId: string; hash: string | null; changed: boolean }> = [];
    for (const a of candidates) {
      // 文件层只观测、不建树：文件没有独立版本树（Asset Model：文件级历史在 assets 仓 / 真源库；
      // 资产版本树只给组合）。落点文件变动由对账（指纹/store-drift）呈现，不由扫描器造资产级漂移。
      const content = (a.payload as { content?: unknown }).content;
      const hash = typeof content === 'string' ? sha256(content) : null;
      details.push({ assetId: a.id, hash, changed: false });
    }
    assets.push(
      {
        id: 'custom:shadow-summary',
        kind: 'custom',
        name: '影子采集 · 平台落点观测',
        summary: `considered=${candidates.length}`,
        attach: { level: 'user' },
        enforcement: 'derived',
        platforms: [],
        tags: ['shadow', 'devforge', 'versioning'],
        enabled: true,
        source: { collector: 'devforge-shadow', path: 'devforge://shadow-summary', platform: 'none' },
        payload: { considered: candidates.length, details: details.slice(0, 50) },
      } as Asset
    );
    return { assets, relations, diagnostics: ctx.diagnostics };
  },
};
