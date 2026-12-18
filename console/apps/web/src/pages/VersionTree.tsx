import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { apiGet, apiPost } from '../api';
import { Badge, ConfirmCard, Panel, SectionHeader, SplitDiff } from '../components/ui';
import { ReconcilePanel } from './reconcile-panel';
import { buildTreeRows, diffLines, memberRows, pointerSummary, type VAssetDetail } from './version-tree';

interface VAssetList {
  assets: Array<{ assetId: string; kind: string; name: string; declaredPlatforms: string[]; truthFiles: string[] }>;
}

/** 资产版本树切片（资产页默认标签）：资产 × 平台指针 × 历史树 + 平台对账区（左右对照 diff 迁自注册表页） */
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
  const selectedAsset = list.data?.assets.find((a) => a.assetId === selected);

  return (
    <div>
      <ReconcilePanel />

      <SectionHeader no="01" title="资产" en="ASSETS" />
      <Panel>
        <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
          {(list.data?.assets ?? []).map((a) => (
            <button
              key={a.assetId}
              className={`btn small ${selected === a.assetId ? 'btn-mint' : 'btn-ghost'}`}
              onClick={() => {
                setSelected(a.assetId);
                setNotice(null);
              }}
              title={`kind ${a.kind} · 平台 ${a.declaredPlatforms.join(', ') || '—'}`}
            >
              {a.assetId}
            </button>
          ))}
          {list.isLoading && <span className="dim">加载中…</span>}
        </div>
      </Panel>

      {d && (
        <>
          <SectionHeader no="02" title="平台指针" en="POINTERS" />
          <Panel title={d.assetId} en={d.kind}>
            <div className="row" style={{ flexWrap: 'wrap', gap: 8, marginBottom: 8 }}>
              {selectedAsset?.declaredPlatforms.map((p) => (
                <Badge key={p} tone="plain">{p}</Badge>
              ))}
              {(!selectedAsset || selectedAsset.declaredPlatforms.length === 0) && <span className="dim">未声明平台（无指针）</span>}
            </div>
            <table className="tbl">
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
                      <Badge tone={p.hash == null ? 'off' : p.drifted ? 'warn' : 'ok'}>{pointerSummary(p)}</Badge>
                    </td>
                    <td className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                      <button className="btn small btn-ghost" onClick={() => setPending(JSON.stringify({ op: 'materialize', platform: p.platform }))}>
                        物化
                      </button>
                      <button className="btn small btn-ghost" onClick={() => setPending(JSON.stringify({ op: 'capture', platform: p.platform }))}>
                        捕获改动
                      </button>
                      {p.drifted && (
                        <button className="btn small btn-mint" onClick={() => setPending(JSON.stringify({ op: 'adopt-truth', platform: p.platform }))}>
                          采纳为真源
                        </button>
                      )}
                      {p.hash && (
                        <button className="btn small btn-ghost" onClick={() => setPending(JSON.stringify({ op: 'delete-pointer', platform: p.platform }))}>
                          删除投影
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="row mt" style={{ gap: 8, flexWrap: 'wrap' }}>
              <button className="btn small" onClick={() => setPending(JSON.stringify({ op: 'sync-truth' }))}>
                同步真源（assets → truth）
              </button>
              <button className="btn small btn-ghost" onClick={() => invalidate()}>
                刷新
              </button>
            </div>
            {notice && <div className="dim mt mono" style={{ fontSize: 'var(--fs-label)' }}>{notice}</div>}
          </Panel>

          <SectionHeader no="03" title="历史树" en="HISTORY" />
          <Panel>
            <table className="tbl">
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
                    <td className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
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
            {d.members && d.members.length > 0 && (
              <>
                <div className="dim mt" style={{ fontSize: 'var(--fs-label)' }}>成员（{d.members.length}）· 一致性 = 各平台指针指纹 vs truth</div>
                <table className="tbl">
                  <thead>
                    <tr><th>成员</th><th>truth 指纹</th><th>一致性</th><th>共享</th></tr>
                  </thead>
                  <tbody>
                    {memberRows(d.members, d.usage ?? {}, selected ?? '').map((r) => (
                      <tr key={r.rel}>
                        <td className="mono">{r.rel}</td>
                        <td className="mono dim" style={{ fontSize: 'var(--fs-label)' }}>{r.short}</td>
                        <td><Badge tone={r.consistent ? 'ok' : 'warn'}>{r.consistent ? '一致' : '漂移'}</Badge></td>
                        <td>{r.shared ? <Badge tone="plain">共享 · {r.sharedWith.join(', ')}</Badge> : <span className="dim">—</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
            {d.diff && (
              <>
                <div className="dim mt" style={{ fontSize: 'var(--fs-label)' }}>漂移左右对照（truth 库基线 ↔ 漂移投影）</div>
                <div style={{ maxHeight: 320, overflow: 'auto', border: '1px dashed var(--khaki)' }}>
                  <SplitDiff lines={diffLines(d.diff)} leftLabel="库基线 truth" rightLabel="漂移投影" />
                </div>
              </>
            )}
          </Panel>
        </>
      )}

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
