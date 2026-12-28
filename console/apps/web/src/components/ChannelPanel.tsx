import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiGet, apiPost } from '../api';
import type { AssetLite, ReconcileAction, ReconcileItem, ReconcileReport } from '../types';
import { Badge, ConfirmCard, SectionHeader } from './ui';

/** 安装器 verify 观测记录（custom:devforge-hook-registration-verify · payload.registrationVerify） */
export interface RegistrationVerify {
  ok: boolean;
  missing?: string[];
  stale?: string[];
  error?: string;
  settingsPath?: string;
  manifestPath?: string;
  scriptPath?: string;
  engineDir?: string;
}

export interface ChannelPanelViewProps {
  verify: RegistrationVerify | null;
  driftItems: ReconcileItem[];
  onAskMerge?: (item: ReconcileItem, action: ReconcileAction) => void;
  /** 落点观测文件切片链接（默认跳 /assets?tab=files&q=路径） */
  fileHref?: (path: string) => string;
}

function defaultFileHref(path: string): string {
  return `/assets?tab=files&q=${encodeURIComponent(path)}`;
}

function MergeButton({
  item,
  onAskMerge,
}: {
  item: ReconcileItem;
  onAskMerge?: (item: ReconcileItem, action: ReconcileAction) => void;
}) {
  const action = item.actions.find((a) => a.id === 'reapply') ?? item.actions[0];
  if (!action) return null;
  return (
    <button
      className="btn small btn-mint"
      title={action.note ?? action.label}
      onClick={() => onAskMerge?.(item, action)}
    >
      {action.label}
    </button>
  );
}

/**
 * 类 3 段级通道面板（ADR-0011 / ADR-0012 决策 5 呈现层，纯展示）：
 * verify 状态（ok / missing / stale / 路径）+ 漂移条目（reconcile 消费）+ 落点观测指针 + ADR 口径注释。
 */
export function ChannelPanelView({ verify, driftItems, onAskMerge, fileHref = defaultFileHref }: ChannelPanelViewProps) {
  const pointed = verify
    ? [
        ['落点 settings', verify.settingsPath],
        ['清单 manifest', verify.manifestPath],
        ['安装器 script', verify.scriptPath],
      ].filter((entry): entry is [string, string] => Boolean(entry[1]))
    : [];
  return (
    <section>
      <SectionHeader no="04" title="生效通道" en="CHANNEL" />
      {verify === null && <div className="dim">未采集到 verify 记录</div>}
      {verify !== null && (
        <>
          <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <span className="mono dim">verify</span>
            <Badge tone={verify.ok ? 'ok' : 'warn'}>{verify.ok ? 'verify OK' : 'verify 未通过'}</Badge>
            {driftItems.length === 0 ? (
              <Badge tone="ok">无漂移 · 通过</Badge>
            ) : (
              <Badge tone="warn">漂移条目 · {driftItems.length}</Badge>
            )}
          </div>
          {verify.error && (
            <div className="mono dim" style={{ fontSize: 'var(--fs-label)', marginTop: 4 }}>{verify.error}</div>
          )}
          {(verify.missing?.length ?? 0) > 0 && (
            <div className="mono" style={{ fontSize: 'var(--fs-label)', marginTop: 4 }}>
              <Badge tone="bad">缺失 {verify.missing!.length}</Badge> {verify.missing!.join('、')}
            </div>
          )}
          {(verify.stale?.length ?? 0) > 0 && (
            <div className="mono" style={{ fontSize: 'var(--fs-label)', marginTop: 4 }}>
              <Badge tone="warn">过期 {verify.stale!.length}</Badge> {verify.stale!.join('、')}
            </div>
          )}
          {driftItems.map((item) => (
            <div key={item.key} className="row" style={{ gap: 8, alignItems: 'center', marginTop: 6, flexWrap: 'wrap' }}>
              <span className="mono">{item.name}</span>
              {item.detail && <span className="dim" style={{ fontSize: 'var(--fs-l1)' }}>{item.detail}</span>}
              <MergeButton item={item} onAskMerge={onAskMerge} />
            </div>
          ))}
          {pointed.length > 0 && (
            <div style={{ marginTop: 6, fontSize: 'var(--fs-label)' }}>
              {pointed.map(([label, path]) => (
                <div key={label} className="row" style={{ gap: 6, alignItems: 'center' }}>
                  <span className="dim">{label}</span>
                  <span className="mono">{path}</span>
                  {label.startsWith('落点') && (
                    <a href={fileHref(path)} title="跳转文件切片（观测）">文件切片</a>
                  )}
                </div>
              ))}
            </div>
          )}
        </>
      )}
      <div className="dim" style={{ fontSize: 'var(--fs-label)', marginTop: 6 }}>
        ADR-0011：自建面 = 清单 + 安装器；宿主文件永不真源，只观测。
      </div>
    </section>
  );
}

/**
 * 类 3 通道面板容器：已有端点取 verify 观测记录（/api/assets?kind=custom）与对账条目（/api/reconcile），
 * 「重跑安装器 merge」复用 reconcile action 触发与 ConfirmCard 确认流程。
 */
export function ChannelPanel() {
  const qc = useQueryClient();
  const [pending, setPending] = useState<{ item: ReconcileItem; action: ReconcileAction } | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  const custom = useQuery({
    queryKey: ['assets', 'custom'],
    queryFn: () => apiGet<{ assets: AssetLite[] }>('/api/assets?kind=custom'),
  });
  const reconcile = useQuery({
    queryKey: ['reconcile'],
    queryFn: () => apiGet<ReconcileReport>('/api/reconcile'),
  });

  const verifyAsset = custom.data?.assets.find((a) => a.id === 'custom:devforge-hook-registration-verify');
  const verify = (verifyAsset?.payload?.registrationVerify as RegistrationVerify | undefined) ?? null;
  const driftItems = (reconcile.data?.items ?? []).filter((item) => item.type === 'hook-registration-drift');

  const act = useMutation({
    mutationFn: (v: { key: string; actionId: string }) =>
      apiPost<{ ok: boolean; output: string }>('/api/reconcile/actions', { ...v, confirm: true }),
    onSuccess: (r) => {
      setResult({ ok: r.ok, text: r.output || '(无输出)' });
      void qc.invalidateQueries({ queryKey: ['reconcile'] });
      void qc.invalidateQueries({ queryKey: ['assets', 'custom'] });
      void qc.invalidateQueries({ queryKey: ['versioning'] });
    },
    onError: (e: unknown) => setResult({ ok: false, text: String(e) }),
  });

  return (
    <>
      <ChannelPanelView verify={verify} driftItems={driftItems} onAskMerge={(item, action) => setPending({ item, action })} />
      {result && (
        <div className="panel-flat" style={{ marginTop: 6 }}>
          <Badge tone={result.ok ? 'ok' : 'bad'}>{result.ok ? '已执行' : '失败'}</Badge>
          <pre style={{ whiteSpace: 'pre-wrap', margin: '6px 0 0', fontSize: 'var(--fs-l1)', fontFamily: 'var(--font-mono)' }}>{result.text}</pre>
        </div>
      )}
      {pending && (
        <ConfirmCard
          title={`确认 · ${pending.item.name}`}
          en={`${pending.item.platform} · ${pending.action.label}`}
          body={
            <>
              <div className="dim">{pending.item.detail}</div>
              <div className="confirm-steps">
                {pending.action.steps.map((s, i) => (
                  <div key={i}>· {s.type === 'command' ? `执行命令 ${(s.cmd as string[] | undefined)?.join(' ') ?? ''}` : s.type}</div>
                ))}
              </div>
              <div className="dim mt">写操作会先备份目标文件，执行后可回滚。Esc 取消。</div>
            </>
          }
          onCancel={() => setPending(null)}
          onConfirm={() => {
            const { item, action } = pending;
            setPending(null);
            act.mutate({ key: item.key, actionId: action.id });
          }}
        />
      )}
    </>
  );
}
