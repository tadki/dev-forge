import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { apiGet, apiPost } from '../api';
import type { ReconcileAction } from '../types';
import { Badge, ConfirmCard, Panel, SectionHeader, SplitDiff } from '../components/ui';
import { ReconcilePanel } from './reconcile-panel';
import { DIRECTION_LABEL, humanizeReconcileStep } from './reconcile-view';
import {
  assetDrifts,
  buildTreeRows,
  diffLines,
  driftsOfPlatform,
  groupByKind,
  memberRows,
  pointerBadgeTone,
  pointerStatusText,
  type VAssetDetail,
  type VDrift,
} from './version-tree';

interface VAssetList {
  assets: Array<{ assetId: string; kind: string; name: string; declaredPlatforms: string[]; truthFiles: string[]; driftCount?: number }>;
}

/** 漂移事件的左右对照 diff + 动作（动作走 /api/reconcile/actions，确认卡在页面级） */
function DriftBody({
  drift,
  onAsk,
  busyKey,
}: {
  drift: VDrift;
  onAsk: (d: VDrift, a: ReconcileAction) => void;
  busyKey: string;
}) {
  const hasDiff = drift.diff.length > 0 && drift.diff[0] !== '(一致)' && drift.diff[0] !== '(无差异)';
  const isStore = drift.key.startsWith('store:');
  return (
    <div style={{ marginTop: 'var(--sp-2)' }}>
      <div className="dim" style={{ fontSize: 'var(--fs-l1)', marginBottom: 4 }}>{drift.detail}</div>
      {drift.relatedKeys && drift.relatedKeys.length > 0 && (
        <div className="dim" style={{ fontSize: 'var(--fs-label)', marginBottom: 4 }}>
          关联差异：{drift.relatedKeys.join(' · ')}
        </div>
      )}
      {drift.copies.map((c) => (
        <div key={`${c.assetId}:${c.path}`} className="mono dim" style={{ fontSize: 'var(--fs-label)' }}>
          {c.path || c.assetId}
          {c.sha ? ` · ${String(c.sha).slice(0, 12)}` : ''}
          {c.platforms.length > 0 ? ` · ${c.platforms.join('+')}` : ''}
        </div>
      ))}
      {hasDiff && (
        <div style={{ margin: '6px 0 0', padding: '6px 8px', maxHeight: drift.splitRows ? 320 : 220, overflow: 'auto', border: '1px dashed var(--khaki)' }}>
          <SplitDiff rows={drift.splitRows} lines={drift.diff} leftLabel={isStore ? '库内真源' : '基准侧'} rightLabel={isStore ? '生产实测' : '对比侧'} />
        </div>
      )}
      <div className="row mt" style={{ gap: 6, flexWrap: 'wrap' }}>
        {drift.actions.map((a) => {
          const busy = busyKey === `${drift.key}:${a.id}`;
          const cls = a.executable ? (a.direction === 'platform-to-local' ? 'btn-amber' : 'btn-mint') : 'btn-ghost';
          return (
            <button key={a.id} className={`btn small ${cls}`} disabled={busy} title={!a.executable ? a.note : DIRECTION_LABEL[a.direction]} onClick={() => onAsk(drift, a)}>
              {a.direction === 'platform-to-local' ? '⇠' : '⇢'} {busy ? '执行中…' : a.label}
              {!busy && !a.executable ? ' ·手动' : ''}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** 资产版本树切片（资产页默认标签）：资产 × 平台指针 × 历史树 + 平台对账区（左右对照 diff 迁自注册表页） */
export function VersionTreePage() {
  const qc = useQueryClient();
  const [selected, setSelected] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pendingReconcile, setPendingReconcile] = useState<{ key: string; action: ReconcileAction } | null>(null);
  const [busyKey, setBusyKey] = useState('');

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

  const askReconcile = (drift: VDrift, action: ReconcileAction) => {
    if (!action.executable) {
      setNotice(action.note ?? '该方向没有安全的自动执行路径，请手动处理。');
      return;
    }
    setPendingReconcile({ key: drift.key, action });
  };

  const runReconcile = async (key: string, action: ReconcileAction) => {
    setBusyKey(`${key}:${action.id}`);
    try {
      const r = await apiPost<{ ok: boolean; output: string }>('/api/reconcile/actions', { key, actionId: action.id, confirm: true });
      setNotice(`${action.label}：${r.output || '(无输出)'}`);
      void qc.invalidateQueries({ queryKey: ['reconcile'] });
      void qc.invalidateQueries({ queryKey: ['versioning'] });
      void qc.invalidateQueries({ queryKey: ['assets'] });
    } catch (e) {
      setNotice(String(e));
    } finally {
      setBusyKey('');
    }
  };

  const d = detail.data;
  const rows = d ? buildTreeRows(d) : [];
  const selectedAsset = list.data?.assets.find((a) => a.assetId === selected);
  const groups = groupByKind(list.data?.assets ?? []);

  return (
    <div>
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(280px, 320px) minmax(0, 1fr)', gap: 'var(--sp-4)', alignItems: 'start' }}>
        {/* 左栏：按 kind 分类的资产列表（sticky） */}
        <div style={{ position: 'sticky', top: 0 }}>
          <Panel title="资产" en={`ASSETS · ${list.data?.assets.length ?? 0}`} style={{ maxHeight: 'calc(100vh - 140px)', overflowY: 'auto' }}>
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
                      {(a.driftCount ?? 0) > 0 && (
                        <Badge tone="warn" title={`${a.driftCount} 项漂移`}>⇅ {a.driftCount}</Badge>
                      )}
                      {a.declaredPlatforms.length > 0 && (
                        <Badge tone="plain" title={`声明平台：${a.declaredPlatforms.join(', ')}`}>{a.declaredPlatforms.length}◉</Badge>
                      )}
                    </button>
                  );
                })}
              </div>
            ))}
            {!list.isLoading && groups.length === 0 && <div className="dim">（无资产）</div>}
          </Panel>
        </div>

        {/* 右栏：选中资产详情 */}
        <div style={{ minWidth: 0 }}>
          {!d && (
            <Panel>
              <div className="dim">从左侧选择一个资产查看版本树与指针</div>
            </Panel>
          )}
          {d && (
            <>
              <SectionHeader no="01" title="平台指针" en="POINTERS" />
          <Panel title={`${d.name} · ${d.assetId}`} en={d.kind}>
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
                      <Badge tone={pointerBadgeTone(p, driftsOfPlatform(d, p.platform).length)}>
                        {pointerStatusText(p, driftsOfPlatform(d, p.platform).length)}
                      </Badge>
                    </td>
                    <td className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                      {!d.shadowOnly && (<>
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
                      </>)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {/* 对账锚定的漂移事件：逐平台挂在指针表下方（带左右对照 diff + 动作） */}
            {d.overview.pointers.map((p) => {
              const drifts = driftsOfPlatform(d, p.platform);
              if (drifts.length === 0) return null;
              return (
                <div key={`drift-${p.platform}`} style={{ marginTop: 'var(--sp-3)' }}>
                  <div className="mono dim" style={{ fontSize: 'var(--fs-label)', marginBottom: 4 }}>
                    {p.platform} · 漂移对照（库内真源 ↔ 生产实测）· {drifts.length}
                  </div>
                  {drifts.map((dr) => (
                    <div key={dr.key} className="panel-flat" style={{ marginBottom: 6, padding: '6px 10px' }}>
                      <div className="row" style={{ gap: 8, alignItems: 'center', marginBottom: 2 }}>
                        <Badge tone="warn">漂移</Badge>
                        <span className="mono" style={{ fontWeight: 600 }}>{dr.name}</span>
                        <span className="mono dim" style={{ fontSize: 'var(--fs-label)' }}>{dr.key}</span>
                      </div>
                      <DriftBody drift={dr} onAsk={askReconcile} busyKey={busyKey} />
                    </div>
                  ))}
                </div>
              );
            })}
            {assetDrifts(d).length > 0 && (
              <div style={{ marginTop: 'var(--sp-3)' }}>
                <div className="mono dim" style={{ fontSize: 'var(--fs-label)', marginBottom: 4 }}>资产级漂移 · {assetDrifts(d).length}</div>
                {assetDrifts(d).map((dr) => (
                  <div key={dr.key} className="panel-flat" style={{ marginBottom: 6, padding: '6px 10px' }}>
                    <DriftBody drift={dr} onAsk={askReconcile} busyKey={busyKey} />
                  </div>
                ))}
              </div>
            )}
            {!d.shadowOnly && (
            <div className="row mt" style={{ gap: 8, flexWrap: 'wrap' }}>
              <button className="btn small" onClick={() => setPending(JSON.stringify({ op: 'sync-truth' }))}>
                同步真源（assets → truth）
              </button>
              <button className="btn small btn-ghost" onClick={() => invalidate()}>
                刷新
              </button>
            </div>
            )}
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
        </div>
      </div>

      <div style={{ marginTop: 'var(--sp-4)' }}>
        <ReconcilePanel />
      </div>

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
      {pendingReconcile && (
        <ConfirmCard
          title={`确认 · ${pendingReconcile.action.label}`}
          en={`${selected} · ${DIRECTION_LABEL[pendingReconcile.action.direction]}`}
          danger={pendingReconcile.action.direction === 'platform-to-local'}
          onCancel={() => setPendingReconcile(null)}
          onConfirm={() => {
            const p = pendingReconcile;
            setPendingReconcile(null);
            void runReconcile(p.key, p.action);
          }}
          body={
            <>
              <div className="mt">
                动作：<span className="mono">{pendingReconcile.action.label}</span>（{DIRECTION_LABEL[pendingReconcile.action.direction]}）
              </div>
              <div className="confirm-steps">
                {pendingReconcile.action.steps.length > 0
                  ? pendingReconcile.action.steps.map((s, i) => <div key={i}>· {humanizeReconcileStep(s)}</div>)
                  : '（无自动步骤）'}
              </div>
              <div className="dim mt">写操作会先备份目标文件，执行后可回滚。Esc 取消。</div>
            </>
          }
        />
      )}
    </div>
  );
}
