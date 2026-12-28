import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { apiGet } from '../api';
import type { PlatformsView } from '../types';
import { assetTabFromSearch, ASSET_TABS, type AssetTab } from './assets-view';
import { VersionTreePage } from './VersionTree';
import { PlatformsPage } from './Platforms';
import { RegistryPage } from './Registry';
import { FilesPage } from './Files';

function tabCount(tab: AssetTab, platforms?: PlatformsView): string {
  if (!platforms) return '';
  if (tab === 'platforms') return platforms.unadapted.assetCount > 0 ? String(platforms.unadapted.assetCount) : '';
  return '';
}

/**
 * 资产页：三个「同一批资产、不同切片」的视图收在一个页面，标签切换，?tab= 落 URL：
 *  - 版本树（按资产版本看：truth/指针/历史/漂移 + 平台对账左右对照）
 *  - 平台（按平台看：契约 + 该平台资产 + 未归类）
 *  - 注册表（看登记情况：已声明/未声明统计 + 注册管理 + 已声明清单）
 *  - 文件（所有扫描器扫出来的文件并集：底层文件层，不是资产）
 */
export function AssetsPage() {
  const [params, setParams] = useSearchParams();
  const tab = assetTabFromSearch(params.get('tab'));
  const platforms = useQuery({ queryKey: ['platforms'], queryFn: () => apiGet<PlatformsView>('/api/platforms') });

  const setTab = (next: AssetTab) => {
    const p = new URLSearchParams(params);
    p.set('tab', next);
    setParams(p, { replace: true });
  };

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
      <div className="page-head">
        <div>
          <h1>资产</h1>
          <div className="sub tagline">ASSETS · 同一批资产的不同切片：版本树（按版本）/ 平台（按平台）/ 注册表（按归属）</div>
        </div>
      </div>
      <div className="tabs" style={{ marginBottom: 'var(--sp-3)' }}>
        {ASSET_TABS.map((t) => (
          <button key={t.id} className={`tab ${tab === t.id ? 'active' : ''}`} onClick={() => setTab(t.id)}>
            {t.label}
            {tabCount(t.id, platforms.data) && <span className="dim"> {tabCount(t.id, platforms.data)}</span>}
          </button>
        ))}
      </div>
      {tab === 'versions' && <VersionTreePage />}
      {tab === 'platforms' && <PlatformsPage />}
      {tab === 'registry' && <RegistryPage />}
      {tab === 'files' && <FilesPage />}
    </div>
  );
}
