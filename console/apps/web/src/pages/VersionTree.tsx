import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { apiGet, apiPost } from '../api';
import { Badge, ConfirmCard, Panel, SectionHeader, SplitDiff } from '../components/ui';
import { ChannelPanel } from '../components/ChannelPanel';
import { RefsPanel } from '../components/RefsPanel';
import {
  buildTreeRows,
  diffLines,
  groupByKind,
  isChannelComposition,
  memberRows,
  pointerStatusText,
  type VAssetDetail,
  type VMemberRow,
} from './version-tree';

/** 成员单元格：rel + 文件类型徽标（md/json）+ 包装资产来源注记（类 2，ADR-0012 决策 5） */
export function MemberFileBadge({ row }: { row: VMemberRow }) {
  return (
    <span className="row" style={{ gap: 4, alignItems: 'center', flexWrap: 'wrap' }}>
      <span className="mono">{row.rel}</span>
      {row.fileKind && <Badge tone="plain" title={`文件类型：${row.fileKind}`}>{row.fileKind}</Badge>}
      {row.wrapper && row.wrapperNote && (
        <span className="dim" title={row.wrapperNote} style={{ fontSize: 'var(--fs-label)' }}>
          {row.wrapperNote}
        </span>
      )}
    </span>
  );
}

interface VAssetList {
  assets: Array<{ assetId: string; kind: string; name: string; declaredPlatforms: string[]; truthFiles: string[] }>;
}

/** 平台指针：真源/投影指针 + 动作 */
function PointerSection({ d, setPending }: { d: VAssetDetail; setPending: (v: string) => void }) {
  const mat = (op: string, platform: string, hash?: string) => setPending(JSON.stringify({ op, platform, hash }));
  return (
    <section>
      <SectionHeader no="02" title="平台指针" en="POINTERS" />
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>平台</th>
              <th>指针位置</th>
              <th>状态</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {d.overview.pointers.map((p) => (
              <tr key={p.platform}>
                <td className="mono">{p.platform}</td>
                <td className="mono dim">{p.hash ? p.hash.slice(0, 10) : '—'}</td>
                <td>
                  <Badge tone={p.hash == null ? 'off' : p.drifted ? 'warn' : 'ok'}>{pointerStatusText(p)}</Badge>
                </td>
                <td className="row" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center', padding: '4px 6px' }}>
                  <button className="btn small btn-ghost" onClick={() => mat('materialize', p.platform)}>
                    物化
                  </button>
                  <button className="btn small btn-ghost" onClick={() => mat('capture', p.platform)}>
                    捕获改动
                  </button>
                  {p.drifted && (
                    <button className="btn small btn-mint" onClick={() => mat('adopt-truth', p.platform)}>
                      采纳为真源
                    </button>
                  )}
                  {p.hash && (
                    <button className="btn small btn-ghost" onClick={() => mat('delete-pointer', p.platform)}>
                      删除投影
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** 历史树：版本提交表（含回拨）+ 成员一致性 + 漂移 diff */
function HistorySection({
  d,
  rows,
  selected,
  setPending,
}: {
  d: VAssetDetail;
  rows: ReturnType<typeof buildTreeRows>;
  selected: string;
  setPending: (v: string) => void;
}) {
  return (
    <section>
      <SectionHeader no="03" title="历史树" en="HISTORY" />
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>版本</th>
              <th>日期</th>
              <th>提交</th>
              <th>分支/指针</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.hash}>
                <td className="mono">
                  {r.short}
                  {r.isTruth && <Badge tone="ok" style={{ marginLeft: 6 }}>truth</Badge>}
                  {r.drifted && <Badge tone="warn" style={{ marginLeft: 6 }}>漂移</Badge>}
                </td>
                <td className="mono dim">{r.date}</td>
                <td>{r.subject}</td>
                <td className="row" style={{ gap: 4, flexWrap: 'wrap', alignItems: 'center', padding: '4px 6px' }}>
                  {r.branches.map((b) => (
                    <Badge key={b} tone="plain">{b}</Badge>
                  ))}
                  {d.overview.pointers.map((p) => (
                    <button
                      key={`${p.platform}-replay-${r.hash}`}
                      className="btn small btn-ghost"
                      title={`把 ${p.platform} 指针回拨到此版本（物化后生效）`}
                      onClick={() => setPending(JSON.stringify({ op: 'replay', platform: p.platform, hash: r.hash }))}
                    >
                      {p.platform}→此版
                    </button>
                  ))}
                </td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={4} className="dim">还没有版本树（先「同步真源」建树）</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {d.members && d.members.length > 0 && (
        <>
          <div className="mono dim mt" style={{ fontSize: 'var(--fs-label)' }}>成员 MEMBERS · {d.members.length} · 闭包文件在各 rev 的指纹</div>
          <div className="table-wrap" style={{ marginTop: 4 }}>
            <table className="table">
              <thead>
                <tr><th>成员</th><th>truth 指纹</th><th>一致性</th><th>共享</th></tr>
              </thead>
              <tbody>
                {memberRows(d.members, d.usage ?? {}, selected, d.kind).map((r) => (
                  <tr key={r.rel}>
                    <td><MemberFileBadge row={r} /></td>
                    <td className="mono dim" style={{ fontSize: 'var(--fs-label)' }}>{r.short}</td>
                    <td><Badge tone={r.consistent ? 'ok' : 'warn'}>{r.consistent ? '一致' : '漂移'}</Badge></td>
                    <td>{r.shared ? <Badge tone="plain">共享 · {r.sharedWith.join(', ')}</Badge> : <span className="dim">—</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {d.diff && (
        <>
          <div className="mono dim mt" style={{ fontSize: 'var(--fs-label)' }}>漂移左右对照 DRIFT DIFF · truth 库基线 ↔ 漂移投影</div>
          <div style={{ maxHeight: 320, overflow: 'auto', border: '1px dashed var(--khaki)' }}>
            <SplitDiff lines={diffLines(d.diff)} leftLabel="库基线 truth" rightLabel="漂移投影" />
          </div>
        </>
      )}
    </section>
  );
}

/** 资产版本树切片（资产页默认标签）：**只认组合资产**（registry entries）— 资产 × 平台指针 × 历史树 */
export function VersionTreePage() {
  const qc = useQueryClient();
  const [selected, setSelected] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const list = useQuery({ queryKey: ['versioning', 'assets'], queryFn: () => apiGet<VAssetList>('/api/versioning/assets') });
  const detail = useQuery({
    queryKey: ['versioning', 'asset', selected],
    queryFn: () => apiGet<VAssetDetail>(`/api/versioning/assets/${encodeURIComponent(selected!)}`),
    enabled: !!selected,
  });

  const invalidate = () => void qc.invalidateQueries({ queryKey: ['versioning'] });
  const act = useMutation({
    mutationFn: (v: { op: string; platform?: string; hash?: string }) =>
      apiPost<{ ok: boolean; output: string }>(`/api/versioning/assets/${encodeURIComponent(selected!)}/${v.op}`, {
        confirm: true,
        platform: v.platform,
        hash: v.hash,
      }),
    onSuccess: (r) => {
      setNotice(r.output);
      setPending(null);
      invalidate();
    },
    onError: (e: unknown) => {
      setNotice(String(e));
      setPending(null);
    },
  });

  const d = detail.data;
  const rows = d ? buildTreeRows(d) : [];
  const groups = groupByKind(list.data?.assets ?? []);

  return (
    <div>
      <Panel>
        {/* 左：按 kind 分类的组合资产列表；右：指针 + 历史树 */}
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(280px, 320px) minmax(0, 1fr)', gap: 'var(--sp-4)', alignItems: 'start' }}>
          <div style={{ maxHeight: 'calc(100vh - 200px)', overflowY: 'auto' }}>
            {list.isLoading && <span className="dim">加载中…</span>}
            {groups.map((g) => (
              <div key={g.kind} style={{ marginBottom: 10 }}>
                <div className="row" style={{ gap: 6, alignItems: 'center', padding: '4px 2px', borderBottom: '1px solid var(--khaki)' }}>
                  <span className="mono" style={{ fontWeight: 700, fontSize: 'var(--fs-l1)' }}>{g.kind}</span>
                  <Badge tone="off">{g.items.length}</Badge>
                </div>
                {g.items.map((a) => {
                  const active = selected === a.assetId;
                  return (
                    <button
                      key={a.assetId}
                      className="row"
                      onClick={() => {
                        setSelected(a.assetId);
                        setNotice(null);
                      }}
                      style={{
                        width: '100%',
                        textAlign: 'left',
                        gap: 6,
                        alignItems: 'center',
                        padding: '4px 6px',
                        border: 'none',
                        borderBottom: '1px solid var(--khaki)',
                        borderLeft: active ? '3px solid var(--accent)' : '3px solid transparent',
                        background: active ? 'var(--cream)' : 'transparent',
                        cursor: 'pointer',
                        fontWeight: active ? 700 : 400,
                      }}
                    >
                      <span className="mono" style={{ fontSize: 'var(--fs-l1)', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {a.assetId}
                      </span>
                      {a.declaredPlatforms.length > 0 && (
                        <Badge tone="plain" title={`声明平台：${a.declaredPlatforms.join(', ')}`}>{a.declaredPlatforms.length}◉</Badge>
                      )}
                    </button>
                  );
                })}
              </div>
            ))}
            {!list.isLoading && groups.length === 0 && <div className="dim">（无组合资产）</div>}
          </div>

          <div style={{ minWidth: 0 }}>
            {!d && (
              <div className="dim" style={{ padding: 'var(--sp-3)' }}>
                从左侧选择一个组合资产查看版本树与指针
              </div>
            )}
            {d && (
              <>
                <div className="row" style={{ gap: 8, marginBottom: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  <span className="mono" style={{ fontWeight: 700 }}>{d.name}</span>
                  <Badge tone="plain">{d.assetId}</Badge>
                  <Badge tone="plain">{d.kind}</Badge>
                </div>
                <PointerSection d={d} setPending={setPending} />
                <div className="row mt" style={{ gap: 8, flexWrap: 'wrap' }}>
                  <button className="btn small" onClick={() => setPending(JSON.stringify({ op: 'sync-truth' }))}>
                    同步真源（assets → truth）
                  </button>
                  <button className="btn small btn-ghost" onClick={() => invalidate()}>
                    刷新
                  </button>
                </div>
                {notice && <div className="dim mt mono" style={{ fontSize: 'var(--fs-label)' }}>{notice}</div>}
                <HistorySection d={d} rows={rows} selected={selected ?? ''} setPending={setPending} />
                {isChannelComposition(d.assetId, d.members) && (
                  <div className="mt">
                    <ChannelPanel />
                  </div>
                )}
                <div className="mt">
                  <RefsPanel assetId={d.assetId} />
                </div>
              </>
            )}
          </div>
        </div>
      </Panel>

      {pending && (
        <ConfirmCard
          title={`确认 ${JSON.parse(pending).op}`}
          en={JSON.parse(pending).platform ? `${selected} · ${JSON.parse(pending).platform}` : selected ?? ''}
          body={<span className="mono">{pending}</span>}
          danger={/delete|replay|adopt|sync/.test(JSON.parse(pending).op)}
          onConfirm={() => act.mutate(JSON.parse(pending))}
          onCancel={() => setPending(null)}
        />
      )}
    </div>
  );
}
