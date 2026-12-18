import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { apiGet } from '../api';
import type { AssetLite } from '../types';
import { Badge, Panel } from '../components/ui';
import { fileGroups, fileRows, fileStats, type FileRow } from './files-view';

/** 文件标签页（资产页切片）：所有扫描器扫出来的文件并集（底层文件层）— 按采集器分组，可按自建/外部/未声明筛选 */
export function FilesPage() {
  const q = useQuery({
    queryKey: ['assets', 'files-all'],
    queryFn: () => apiGet<{ total: number; assets: AssetLite[] }>('/api/assets'),
  });
  const [filter, setFilter] = useState<'all' | 'declared' | 'third' | 'undeclared'>('all');
  const [qtext, setQtext] = useState('');

  const rows = useMemo(() => fileRows(q.data?.assets ?? []), [q.data]);
  const stats = useMemo(() => fileStats(rows), [rows]);
  const visible = useMemo(() => {
    let list = rows;
    if (filter === 'declared') list = list.filter((r) => r.declared);
    if (filter === 'third') list = list.filter((r) => r.provenance === 'third-party');
    if (filter === 'undeclared') list = list.filter((r) => !r.declared && r.provenance !== 'third-party');
    if (qtext.trim()) {
      const t = qtext.trim().toLowerCase();
      list = list.filter((r) => `${r.path} ${r.assetId} ${r.collector} ${r.kind}`.toLowerCase().includes(t));
    }
    return list;
  }, [rows, filter, qtext]);
  const groups = useMemo(() => fileGroups(visible), [visible]);

  return (
    <div>
      <div className="page-head" style={{ marginBottom: 'var(--sp-2)' }}>
        <div>
          <h2>文件</h2>
          <div className="sub tagline">
            FILES · 扫描器扫出来的全部文件（底层文件层，不是资产）· 共 {stats.total} · 自建已声明 {stats.declared} · 未声明 {stats.undeclared}
          </div>
        </div>
      </div>

      <Panel>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 8, alignItems: 'center' }}>
          {(
            [
              ['all', `全部 ${stats.total}`],
              ['declared', `自建已声明 ${stats.declared}`],
              ['undeclared', `未声明 ${stats.undeclared}`],
              ['third', `外部 ${rows.filter((r) => r.provenance === 'third-party').length}`],
            ] as const
          ).map(([k, label]) => (
            <button key={k} className={`btn small ${filter === k ? 'btn-mint' : 'btn-ghost'}`} onClick={() => setFilter(k)}>
              {label}
            </button>
          ))}
          <input
            className="search"
            placeholder="搜索路径 / 资产 / 采集器…"
            value={qtext}
            onChange={(e) => setQtext(e.target.value)}
            style={{ marginLeft: 'auto', minWidth: 220 }}
          />
        </div>
        {q.isLoading && <span className="dim">加载中…</span>}
        {groups.length === 0 && !q.isLoading && <div className="dim">（无文件）</div>}
        {groups.map((g) => (
          <div key={g.collector} style={{ marginBottom: 12 }}>
            <div className="row" style={{ gap: 6, alignItems: 'center', padding: '4px 2px', borderBottom: '1px solid var(--khaki)' }}>
              <span className="mono" style={{ fontWeight: 700, fontSize: 'var(--fs-l1)' }}>{g.collector}</span>
              <Badge tone="off">{g.rows.length}</Badge>
            </div>
            {g.rows.map((r) => (
              <FileRowView key={r.assetId} r={r} />
            ))}
          </div>
        ))}
      </Panel>
    </div>
  );
}

function FileRowView({ r }: { r: FileRow }) {
  const isThird = r.provenance === 'third-party';
  return (
    <div
      className="row"
      style={{ gap: 8, alignItems: 'center', padding: '3px 4px', borderBottom: '1px solid var(--khaki)', fontSize: 'var(--fs-l1)' }}
    >
      <span className="mono" style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={r.path}>
        {r.path}
      </span>
      <Badge tone="plain">{r.kind}</Badge>
      {r.platforms.length > 0 ? (
        <span className="mono dim" style={{ fontSize: 'var(--fs-label)' }}>{r.platforms.join(' · ')}</span>
      ) : (
        <span className="dim">—</span>
      )}
      {isThird ? <Badge tone="off">外部</Badge> : r.declared ? <Badge tone="ok">自建</Badge> : <Badge tone="warn">未声明</Badge>}
    </div>
  );
}
