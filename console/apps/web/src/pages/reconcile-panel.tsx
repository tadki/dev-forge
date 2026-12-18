import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { apiGet, apiPost } from '../api';
import type { ReconcileAction, ReconcileItem, ReconcileReport } from '../types';
import { Badge, ConfirmCard, Panel, SplitDiff } from '../components/ui';
import { DIRECTION_LABEL, RECONCILE_LABEL, reconcileExpandable, reconcileTypeCounts, humanizeReconcileStep } from './reconcile-view';

/** 对账项左右对照的列标签：来源不同（库/物化/技能副本）标签不同 */
function diffLabels(item: ReconcileItem): { left: string; right: string } {
  const k = item.key;
  if (k.startsWith('store:')) return { left: '库内真源', right: '生产实测' };
  if (k.startsWith('drift:multica:')) return { left: 'multica 平台', right: '物化 workdir' };
  if (k.startsWith('drift:skill:')) return { left: 'multica 副本', right: '本地副本' };
  return { left: '基准侧', right: '对比侧' };
}

/** 对账项详情：说明 + 副本清单 + 左右对照 diff（SplitDiff，全文 LCS 对齐） */
function ReconcileItemDetail({ item }: { item: ReconcileItem }) {
  const hasDiff = item.diff && item.diff.length > 0 && item.diff[0] !== '(一致)' && item.diff[0] !== '(无差异)';
  const { left, right } = diffLabels(item);
  return (
    <div style={{ padding: '4px 0 8px 14px' }}>
      {item.detail && <div className="dim" style={{ fontSize: 'var(--fs-l1)' }}>{item.detail}</div>}
      {item.relatedKeys && item.relatedKeys.length > 0 && (
        <div className="dim" style={{ fontSize: 'var(--fs-label)' }}>关联差异：{item.relatedKeys.join(' · ')}</div>
      )}
      {item.copies?.map((c) => (
        <div key={`${c.assetId}:${c.path}`} className="mono dim" style={{ fontSize: 'var(--fs-label)' }}>
          {c.path || c.assetId}
          {c.sha ? ` · ${String(c.sha).slice(0, 12)}` : ''}
          {c.platforms.length > 0 ? ` · ${c.platforms.join('+')}` : ''}
        </div>
      ))}
      {hasDiff && (
        <div
          style={{
            margin: '6px 0 0',
            padding: '6px 8px',
            maxHeight: item.splitRows ? 320 : 220,
            overflow: 'auto',
            border: '1px dashed var(--khaki)',
          }}
        >
          <SplitDiff rows={item.splitRows} lines={item.diff} leftLabel={left} rightLabel={right} />
        </div>
      )}
    </div>
  );
}

/** 对账项动作按钮行（确认卡在父级统一弹出） */
function ReconcileActions({
  item,
  busyKey,
  onAsk,
}: {
  item: ReconcileItem;
  busyKey: string;
  onAsk: (item: ReconcileItem, action: ReconcileAction) => void;
}) {
  return (
    <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginLeft: 'auto' }} onClick={(e) => e.stopPropagation()}>
      {item.actions.map((a) => {
        const busy = busyKey === `${item.key}:${a.id}`;
        return (
          <button
            key={a.id}
            className={`btn small ${a.executable ? (a.direction === 'platform-to-local' ? 'btn-amber' : 'btn-mint') : 'btn-ghost'}`}
            disabled={busy}
            title={!a.executable ? a.note : DIRECTION_LABEL[a.direction]}
            onClick={() => onAsk(item, a)}
          >
            {a.direction === 'platform-to-local' ? '⇠' : '⇢'} {busy ? '执行中…' : a.label}
            {!busy && !a.executable ? ' ·手动' : ''}
          </button>
        );
      })}
    </div>
  );
}

/** 对账条目行：折叠态一行摘要（类型/名称/平台/动作），点击展开详情（含左右对照 diff） */
function ReconcileRow({
  item,
  expanded,
  onToggle,
  busyKey,
  onAsk,
}: {
  item: ReconcileItem;
  expanded: boolean;
  onToggle: () => void;
  busyKey: string;
  onAsk: (item: ReconcileItem, action: ReconcileAction) => void;
}) {
  const expandable = reconcileExpandable(item);
  return (
    <div className="panel-flat" style={{ marginBottom: 6, padding: '6px 10px' }}>
      <div
        className="row"
        style={{ gap: 8, cursor: expandable ? 'pointer' : undefined, alignItems: 'center' }}
        onClick={expandable ? onToggle : undefined}
      >
        <span className="mono dim" style={{ fontSize: 'var(--fs-label)', minWidth: 14 }}>{expandable ? (expanded ? '▾' : '▸') : '·'}</span>
        <Badge tone="warn">{RECONCILE_LABEL[item.type]}</Badge>
        <span className="mono" style={{ fontWeight: 600 }}>{item.name}</span>
        <span className="mono dim" style={{ fontSize: 'var(--fs-label)' }}>{item.platform} · {item.key}</span>
        <ReconcileActions item={item} busyKey={busyKey} onAsk={onAsk} />
      </div>
      {expanded && <ReconcileItemDetail item={item} />}
    </div>
  );
}

/**
 * 平台对账面板 · 按平台切片（版本树页内「平台对账」区）：
 * 只展示 item.platform === 当前平台 的对账项；左右对照 diff 折叠在行内点击展开。
 */
export function ReconcilePanel({ platform }: { platform?: string }) {
  const qc = useQueryClient();
  const rc = useQuery({ queryKey: ['reconcile'], queryFn: () => apiGet<ReconcileReport>('/api/reconcile') });
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [busyKey, setBusyKey] = useState('');
  const [actionResult, setActionResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, setPending] = useState<{ item: ReconcileItem; action: ReconcileAction } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // 切平台 → 折叠态与结果提示随切片重置（同一面板复用，不残留上一平台的展开项）
  useEffect(() => {
    setExpanded(new Set());
    setActionResult(null);
    setPending(null);
    setNotice(null);
  }, [platform]);

  if (rc.isLoading) return <div className="dim">加载中…</div>;
  if (rc.isError) return <div className="dim">对账报告加载失败：{String(rc.error)}</div>;
  // 锚定到资产版本树指针区的漂移条目（store-drift / content-drift / patch-drift）由版本树渲染，此处只留通用条目
  const all = (rc.data?.items ?? []).filter((it) => !it.anchored);
  const items = platform ? all.filter((it) => it.platform === platform) : all;
  const counts = reconcileTypeCounts(items);

  function ask(item: ReconcileItem, action: ReconcileAction) {
    if (!action.executable) {
      setNotice(action.note ?? '该方向没有安全的自动执行路径，请手动处理。');
      return;
    }
    setPending({ item, action });
  }

  async function run(item: ReconcileItem, action: ReconcileAction) {
    setBusyKey(`${item.key}:${action.id}`);
    setActionResult(null);
    try {
      const r = await apiPost<{ ok: boolean; output: string }>('/api/reconcile/actions', { key: item.key, actionId: action.id, confirm: true });
      setActionResult({ ok: r.ok, text: `${item.name} · ${action.label}\n${r.output || '(无输出)'}` });
      void qc.invalidateQueries({ queryKey: ['reconcile'] });
      void qc.invalidateQueries({ queryKey: ['assets'] });
      void qc.invalidateQueries({ queryKey: ['overview'] });
    } catch (e) {
      setActionResult({ ok: false, text: String(e) });
    } finally {
      setBusyKey('');
    }
  }

  function toggle(key: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  const totalAnchored = (rc.data?.items ?? []).length - all.length;

  return (
    <>
      {items.length > 0 && (
        <Panel
          title="平台对账"
          en={`RECONCILE · 其余条目（版本树指针区已含漂移对照 ${totalAnchored} 项）· ${items.length} 项待确认`}
          style={{ marginBottom: 'var(--sp-2)' }}
        >
          <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
            {counts.map((c) => (
              <Badge key={c.type} tone="warn" title={`${RECONCILE_LABEL[c.type]} ${c.n}`}>
                {RECONCILE_LABEL[c.type]} {c.n}
              </Badge>
            ))}
          </div>
          {items.map((it) => (
            <ReconcileRow
              key={it.key}
              item={it}
              expanded={expanded.has(it.key)}
              onToggle={() => toggle(it.key)}
              busyKey={busyKey}
              onAsk={ask}
            />
          ))}
        </Panel>
      )}
      {items.length === 0 && (
        <div className="dim" style={{ fontSize: 'var(--fs-l1)', marginBottom: 'var(--sp-2)' }}>
          {totalAnchored > 0
            ? `其余对账项为空；${totalAnchored} 项漂移已归入资产版本树指针区`
            : '其余对账项为空'}
        </div>
      )}
      {actionResult && (
        <div className="panel-flat" style={{ marginBottom: 'var(--sp-2)' }}>
          <span className="row" style={{ gap: 8 }}>
            <Badge tone={actionResult.ok ? 'ok' : 'bad'}>{actionResult.ok ? '已执行' : '失败'}</Badge>
          </span>
          <pre style={{ whiteSpace: 'pre-wrap', margin: '6px 0 0', fontSize: 'var(--fs-l1)', fontFamily: 'var(--font-mono)' }}>{actionResult.text}</pre>
        </div>
      )}
      {pending && (
        <ConfirmCard
          title={`确认 · ${RECONCILE_LABEL[pending.item.type]}`}
          en={`${pending.item.platform} · ${pending.action.label}`}
          danger={pending.action.direction === 'platform-to-local'}
          onCancel={() => setPending(null)}
          onConfirm={() => {
            const { item, action } = pending;
            setPending(null);
            void run(item, action);
          }}
          body={
            <>
              <div className="dim">{pending.item.detail}</div>
              <div className="mt">
                动作：<span className="mono">{pending.action.label}</span>（{DIRECTION_LABEL[pending.action.direction]}）
              </div>
              <div className="confirm-steps">
                {pending.action.steps.length > 0
                  ? pending.action.steps.map((s, i) => <div key={i}>· {humanizeReconcileStep(s)}</div>)
                  : '（无自动步骤）'}
              </div>
              <div className="dim mt">写操作会先备份目标文件，执行后可回滚。Esc 取消。</div>
            </>
          }
        />
      )}
      {notice && (
        <ConfirmCard
          notice
          title="无法自动执行"
          en="MANUAL"
          confirmLabel="知道了"
          onCancel={() => setNotice(null)}
          body={<div style={{ whiteSpace: 'pre-wrap' }}>{notice}</div>}
        />
      )}
    </>
  );
}
