import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiGet, apiPost } from '../api';
import type { AssetLite } from '../types';
import { Badge, Panel } from '../components/ui';
import { fileRows, fileStats, type FileRow } from './files-view';

/** 文件标签页（资产页切片）：所有扫描器扫出来的文件并集（底层文件层）— 按文件坐标去重（一文件一行），可按已声明/未声明筛选；
 * 未声明行提供 declare 动作（ADR-0011：intake 收编退役为声明动作） */
export function FilesPage() {
  const q = useQuery({
    queryKey: ['assets', 'files-all'],
    queryFn: () => apiGet<{ total: number; assets: AssetLite[] }>('/api/assets'),
  });
  const qc = useQueryClient();
  const [filter, setFilter] = useState<'all' | 'declared' | 'undeclared'>('all');
  const [params] = useSearchParams();
  const [qtext, setQtext] = useState(() => params.get('q') ?? '');
  const [notice, setNotice] = useState('');

  const declare = useMutation({
    mutationFn: (path: string) => apiPost<{ ok: boolean; truthId?: string; output: string }>('/api/declare', { path, confirm: true }),
    onSuccess: (r) => {
      setNotice(r.output);
      void qc.invalidateQueries({ queryKey: ['assets', 'files-all'] });
    },
    onError: (e: unknown) => setNotice(String(e)),
  });

  const onDeclare = (r: FileRow) => {
    const ok = window.confirm(`声明该文件为自建？（生成 registry.d 单文件条目，pathPrefix 整领）\n${r.path}`);
    if (ok) declare.mutate(r.path);
  };

  const rows = useMemo(() => fileRows(q.data?.assets ?? []), [q.data]);
  const stats = useMemo(() => fileStats(rows), [rows]);
  const visible = useMemo(() => {
    let list = rows;
    if (filter === 'declared') list = list.filter((r) => r.declared);
    if (filter === 'undeclared') list = list.filter((r) => !r.declared);
    if (qtext.trim()) {
      const t = qtext.trim().toLowerCase();
      list = list.filter((r) => `${r.path} ${r.kinds} ${r.collectors.join(' ')}`.toLowerCase().includes(t));
    }
    return list;
  }, [rows, filter, qtext]);

  return (
    <div>
      <div className="page-head" style={{ marginBottom: 'var(--sp-2)' }}>
        <div>
          <h2>文件</h2>
          <div className="sub tagline">
            FILES · 扫描器扫出来的全部文件（底层文件层，不是资产）· 共 {stats.total} · 已声明 {stats.declared} · 未声明 {stats.undeclared}
          </div>
        </div>
      </div>

      <Panel>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 8, alignItems: 'center' }}>
          {(
            [
              ['all', `全部 ${stats.total}`],
              ['declared', `已声明 ${stats.declared}`],
              ['undeclared', `未声明 ${stats.undeclared}`],
            ] as const
          ).map(([k, label]) => (
            <button key={k} className={`btn small ${filter === k ? 'btn-mint' : 'btn-ghost'}`} onClick={() => setFilter(k)}>
              {label}
            </button>
          ))}
          <input
            className="search"
            placeholder="搜索路径 / 类型 / 采集器…"
            value={qtext}
            onChange={(e) => setQtext(e.target.value)}
            style={{ marginLeft: 'auto', minWidth: 220 }}
          />
        </div>
        {q.isLoading && <span className="dim">加载中…</span>}
        {visible.length === 0 && !q.isLoading && <div className="dim">（无文件）</div>}
        {visible.map((r) => (
          <FileRowView key={r.path} r={r} onDeclare={() => onDeclare(r)} declaring={declare.isPending} />
        ))}
        {notice && <div className="dim mt mono" style={{ fontSize: 'var(--fs-label)' }}>{notice}</div>}
      </Panel>
    </div>
  );
}

function FileRowView({ r, onDeclare, declaring }: { r: FileRow; onDeclare: () => void; declaring: boolean }) {
  return (
    <div
      className="row"
      style={{ gap: 8, alignItems: 'center', padding: '3px 4px', borderBottom: '1px solid var(--khaki)', fontSize: 'var(--fs-l1)' }}
    >
      <span className="mono" style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={r.path}>
        {r.path}
      </span>
      <Badge tone="plain">{r.kinds}</Badge>
      <span className="mono dim" style={{ fontSize: 'var(--fs-label)' }}>{r.collectors.join(' · ')}</span>
      {r.declared ? (
        <Badge tone="ok">自建</Badge>
      ) : (
        <>
          <Badge tone="warn">未声明</Badge>
          <button className="btn small btn-mint" disabled={declaring} onClick={onDeclare} title="生成 registry.d 单文件条目（pathPrefix 整领），重采后整行翻绿">
            声明
          </button>
        </>
      )}
    </div>
  );
}
