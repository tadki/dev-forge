import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { apiGet } from '../api';
import type { AssetLite } from '../types';
import { Badge, Chip, DataTable, Panel, SectionHeader } from '../components/ui';
import { KIND_ORDER } from '../kinds';
import { ReconcilePanel } from './reconcile-panel';


interface StatRow {
  id: string;
  kind: string;
  own: number;
  ext: number;
  levels: string;
  controllable: string;
}

/** 归属判定与后端同态：payload.registry.declared === true（ADR-0011，缺省 = 未声明） */
function isDeclared(a: AssetLite): boolean {
  return (a.payload as { registry?: { declared?: boolean } }).registry?.declared === true;
}

export function RegistryPage() {
  const all = useQuery({
    queryKey: ['assets', 'registry-all'],
    queryFn: () => apiGet<{ assets: AssetLite[] }>('/api/assets'),
  });
  const [kindFilter, setKindFilter] = useState('');
  const assets = all.data?.assets ?? [];
 const stats = useMemo<StatRow[]>(() => {
    return KIND_ORDER.filter((k) => assets.some((a) => a.kind === k)).map((kind) => {
      const list = assets.filter((a) => a.kind === kind);
      const own = list.filter(isDeclared);
      const ext = list.length - own.length;
      const lv = new Map<string, number>();
      for (const a of list) lv.set(a.attach.level, (lv.get(a.attach.level) ?? 0) + 1);
      const controllable = list.filter(
        (a) => a.kind === 'service' && isDeclared(a) && (a.payload as { scope?: string }).scope === 'user'
      ).length;
      return {
        id: kind,
        kind,
        own: own.length,
        ext,
        levels: [...lv.entries()].map(([l, n]) => `${l}:${n}`).join(' · ') || '—',
        controllable: kind === 'service' ? `${controllable} 个 user 级可启停` : '—',
      };
    });
  }, [assets]);

  const ownList = useMemo(
    () => assets.filter((a) => isDeclared(a) && (!kindFilter || a.kind === kindFilter)),
    [assets, kindFilter]
  );
  const totalOwn = assets.filter(isDeclared).length;
  const totalUndeclared = assets.length - totalOwn;

  return (
    <div>
      <div className="page-head" style={{ marginBottom: 'var(--sp-2)' }}>
        <div>
          <h2>注册表</h2>
          <div className="sub tagline">REGISTRY · 已声明 {totalOwn} · 未声明 {totalUndeclared} · 追溯"这是我们的还是外部的"</div>
        </div>
        <div className="page-actions">
          <select className="search" value={kindFilter} onChange={(e) => setKindFilter(e.target.value)}>
            <option value="">全部类型（已声明清单）</option>
            {KIND_ORDER.map((k) => (
              <option key={k} value={k}>{k}</option>
            ))}
          </select>
        </div>
      </div>

      <Panel title="统计表" en={`BY KIND × DECLARED · ${assets.length} 总量`}>
        <DataTable
          rows={stats}
          cols={[
            { key: 'kind', head: '类型 KIND', render: (r) => <span className="mono">{r.kind}</span> },
            { key: 'own', head: '已声明 DECLARED', render: (r) => <Badge tone="ok">◆ {r.own}</Badge> },
            { key: 'ext', head: '未声明 UNDECLARED', render: (r) => (r.ext > 0 ? <Badge tone="off">◇ {r.ext}</Badge> : <span className="dim">0</span>) },
            { key: 'levels', head: '挂载层级分布', render: (r) => <span className="mono dim">{r.levels}</span> },
            { key: 'ctl', head: '启停能力', render: (r) => <span className="dim">{r.controllable}</span> },
          ]}
        />
      </Panel>

      <div className="grid grid-2">
        <Panel title="已登记" en="DECLARED">
          <div className="num" style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--fs-d1)' }}>
            {assets.filter(isDeclared).length}
          </div>
          <div className="dim" style={{ fontSize: 'var(--fs-l1)' }}>声明命中（meta 已盖戳）</div>
        </Panel>
        <Panel title="未匹配声明" en="UNMATCHED">
          <div className="num" style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--fs-d1)', color: 'var(--gray)' }}>
            {assets.filter((a) => a.id.startsWith('registry:unmatched-')).length}
          </div>
          <div className="dim" style={{ fontSize: 'var(--fs-l1)' }}>声明了但没采到（检查 match）</div>
        </Panel>
      </div>
      <SectionHeader no="01" title="注册管理" en={`REGISTRY MGMT · 声明 console/registry.d/owned.yaml`} />

            <SectionHeader no="02" title="已声明清单" en={`DECLARED INVENTORY · ${ownList.length}`} />
          <DataTable
            rows={ownList}
            cols={[
              { key: 'kind', head: '类型', render: (r) => <span className="mono">{r.kind}</span> },
              { key: 'name', head: '名称', render: (r) => <span className="mono">{r.name}</span> },
              { key: 'attach', head: '挂载', render: (r) => <span className="mono dim">{r.attach.level}{r.attach.ref ? ` · ${String(r.attach.ref).split('/').pop()}` : ''}</span> },
              { key: 'on', head: '启用', render: (r) => <Badge tone={r.enabled ? 'ok' : 'off'}>{r.enabled ? '●' : '○'}</Badge> },
              { key: 'en', head: '强制力', render: (r) => <span className="dim">{r.enforcement}</span> },
              {
                key: 'meta',
                head: 'META',
                render: (r) => (
                  <span className="row" style={{ gap: 2 }}>
                    {r.meta?.category && <Chip>{r.meta.category}</Chip>}
                    {r.meta?.lifecycle && <Chip>{r.meta.lifecycle}</Chip>}
                    {r.meta?.criticality && <Chip>{r.meta.criticality}</Chip>}
                    {r.meta?.runtime && <Chip>{r.meta.runtime}</Chip>}
                  </span>
                ),
              },
              { key: 'src', head: '源', render: (r) => <span className="mono dim" style={{ fontSize: 'var(--fs-label)' }}>{r.source.path}</span> },
            ]}
          />

      {/* 平台对账：非组合资产的差异（指纹/声明/名册）；组合资产的版本差异在版本树标签 */}
      <div style={{ marginTop: 'var(--sp-4)' }}>
        <ReconcilePanel />
      </div>
    </div>
  );
}
