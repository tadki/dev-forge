// 文件标签页纯逻辑（可测）：扫描器扫出来的全部文件并集 → 按文件坐标（source.path）去重 + 分类统计。
// 文件层（底层文件）：扫描器按平台位置读回来的东西（路径 / 平台对象 URI / 派生观测）；
// 与「资产」不同——资产是人工注册的组合（registry entry），文件只是扫描产物，声明是为自己文件盖戳。
// 去重口径（ADR-0011 决策 5）：一文件一行（同文件 N 条段级记录折叠为一行）；registry:unmatched-*
// 合成诊断不是文件，不进文件层（未匹配声明只在注册表切片呈现）。
import type { AssetLite } from '../types';

export interface FileRow {
  path: string;
  /** 扫到该文件的采集器（去重排序） */
  collectors: string[];
  /** kind 构成摘要：如 "hook-registration×14 · env · custom×2"（计数 >1 才带 ×N） */
  kinds: string;
  /** 文件级 declared = 该路径任一记录 declared（过渡口径：声明按资产盖，文件级取并集） */
  declared: boolean;
  /** 组成该文件行的记录 id（段级记录仍各自存在，供 hooks/effective/声明匹配使用） */
  assetIds: string[];
  sha?: string;
}

/** 归属判定与后端同态：payload.registry.declared === true（ADR-0011，缺省 = 未声明） */
function isDeclared(a: AssetLite): boolean {
  return (a.payload as { registry?: { declared?: boolean } } | undefined)?.registry?.declared === true;
}

/** kind 列表 → 构成摘要：去重计数，首现顺序，计数 >1 才带 ×N */
function kindSummary(kinds: string[]): string {
  const counts = new Map<string, number>();
  for (const k of kinds) counts.set(k, (counts.get(k) ?? 0) + 1);
  return [...counts.entries()].map(([k, n]) => (n > 1 ? `${k}×${n}` : k)).join(' · ');
}

/** 扫描器产出（asset 列表）→ 文件层行：按 source.path 聚合（一文件一行），按 path 字典序 */
export function fileRows(assets: AssetLite[]): FileRow[] {
  const byPath = new Map<string, AssetLite[]>();
  for (const a of assets) {
    if (a.id.startsWith('registry:unmatched-')) continue;
    const path = a.source.path || a.id;
    byPath.set(path, [...(byPath.get(path) ?? []), a]);
  }
  return [...byPath.entries()]
    .map(([path, records]) => ({
      path,
      collectors: [...new Set(records.map((r) => r.source.collector))].sort(),
      kinds: kindSummary(records.map((r) => r.kind)),
      declared: records.some(isDeclared),
      assetIds: records.map((r) => r.id),
      sha: records.find((r) => r.source.sha256 !== undefined)?.source.sha256,
    }))
    .sort((x, y) => x.path.localeCompare(y.path));
}

/** 已声明/未声明统计：按唯一文件计数 */
export function fileStats(rows: FileRow[]): { total: number; declared: number; undeclared: number } {
  const declared = rows.filter((r) => r.declared).length;
  return { total: rows.length, declared, undeclared: rows.length - declared };
}
