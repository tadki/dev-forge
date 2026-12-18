// 文件标签页纯逻辑（可测）：扫描器扫出来的全部文件并集 → 按 collector 分组 + 分类统计。
// 文件层（底层文件）：扫描器按平台位置读回来的东西（路径 / 平台对象 URI / 派生观测）；
// 与「资产」不同——资产是人工注册的组合（registry entry），文件只是扫描产物，声明是为自己文件盖戳。
import type { AssetLite } from '../types';

export interface FileRow {
  assetId: string;
  path: string;
  collector: string;
  /** 自建（被 registry.d 声明认领过的文件） */
  declared: boolean;
  provenance: 'first-party' | 'third-party';
  kind: string;
  platforms: string[];
  sha?: string;
}

/** 扫描器产出（asset 列表）→ 文件层行：path 缺省用 devforge://uri，sha 取 source.sha256 */
export function fileRows(assets: AssetLite[]): FileRow[] {
  return assets
    .map((a) => ({
      assetId: a.id,
      path: a.source.path || a.id,
      collector: a.source.collector,
      declared: (a.payload as { registry?: { declared?: boolean } } | undefined)?.registry?.declared === true,
      provenance: a.provenance,
      kind: a.kind,
      platforms: a.platforms,
      sha: a.source.sha256,
    }))
    .sort((x, y) => {
      if (x.collector !== y.collector) return x.collector.localeCompare(y.collector);
      return x.path.localeCompare(y.path);
    });
}

export interface FileGroup {
  collector: string;
  rows: FileRow[];
}

/** 按采集器分组（组内已按 path 排序） */
export function fileGroups(rows: FileRow[]): FileGroup[] {
  const by = new Map<string, FileRow[]>();
  for (const r of rows) by.set(r.collector, [...(by.get(r.collector) ?? []), r]);
  return [...by.entries()]
    .map(([collector, rs]) => ({ collector, rows: rs }))
    .sort((a, b) => a.collector.localeCompare(b.collector));
}

/** 自建声明统计：declared / undeclared 计数 */
export function fileStats(rows: FileRow[]): { total: number; declared: number; undeclared: number } {
  const declared = rows.filter((r) => r.declared).length;
  return { total: rows.length, declared, undeclared: rows.length - declared };
}
