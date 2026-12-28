// 资产页纯逻辑（可测）：URL tab 参数解析与标签定义。
export type AssetTab = 'versions' | 'platforms' | 'registry' | 'files';

/** 标签栏定义（id ↔ 显示文案）；顺序 = 页内顺序 */
export const ASSET_TABS: Array<{ id: AssetTab; label: string }> = [
  { id: 'versions', label: '版本树 VERSIONS' },
  { id: 'platforms', label: '平台 PLATFORMS' },
  { id: 'registry', label: '注册表 REGISTRY' },
  { id: 'files', label: '文件 FILES' },
];

/** ?tab= 解析：缺省/未知 → versions（默认切片 = 版本树，Owner 2026-12-18） */
export function assetTabFromSearch(v: string | null): AssetTab {
  return v === 'platforms' || v === 'registry' || v === 'files' ? v : 'versions';
}
