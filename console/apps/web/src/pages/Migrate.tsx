import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { apiPost } from '../api';
import { Badge, ConfirmCard, Panel, SectionHeader } from '../components/ui';
import { ACTION_LABEL, planRows, type MPlan } from './migrate-view';

interface MigrateResponse {
  ok: boolean;
  output: string;
  plan?: MPlan;
  result?: { auditId: string; ok: boolean; dryRun: boolean; results: Array<{ assetId: string; ok: boolean; output: string }> };
}

/** 迁移向导页：选目标平台 → plan（dry-run 视图）→ apply（confirm 门；可 dry-run）→ rollback */
export function MigratePage() {
  const qc = useQueryClient();
  const [target, setTarget] = useState<'multica' | 'claude-code'>('multica');
  const [plan, setPlan] = useState<MPlan | null>(null);
  const [output, setOutput] = useState('');
  const [auditId, setAuditId] = useState('');
  const [pending, setPending] = useState<string | null>(null);

  const act = useMutation({
    mutationFn: (v: { op: string; body: Record<string, unknown> }) => apiPost<MigrateResponse>(`/api/migrate/${v.op}`, v.body),
    onSuccess: (r, v) => {
      setOutput(r.output + (r.result ? '\n' + r.result.results.map((x) => `${x.ok ? '✓' : '✗'} ${x.assetId}: ${x.output}`).join('\n') : ''));
      if (r.plan) setPlan(r.plan);
      if (r.result?.auditId) setAuditId(r.result.auditId);
      setPending(null);
      void qc.invalidateQueries({ queryKey: ['overview'] });
      void v; 
    },
    onError: (e: unknown) => {
      setOutput(String(e));
      setPending(null);
    },
  });

  const rows = plan ? planRows(plan) : [];

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>迁移向导</h1>
          <div className="sub tagline">MIGRATE · 真源资产 → 目标平台（plan → apply → rollback）</div>
        </div>
      </div>

      <SectionHeader no="01" title="目标平台" en="TARGET" />
      <Panel>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <select className="search" value={target} onChange={(e) => setTarget(e.target.value as typeof target)}>
            <option value="multica">multica</option>
            <option value="claude-code">claude-code</option>
          </select>
          <button
            className="btn small btn-mint"
            onClick={() => act.mutate({ op: 'plan', body: { targetPlatform: target } })}
          >
            生成计划（只读）
          </button>
          <button
            className="btn small"
            disabled={!plan}
            onClick={() => setPending(JSON.stringify({ op: 'apply', dryRun: true }))}
          >
            Apply（dry-run）
          </button>
          <button className="btn small" disabled={!plan} onClick={() => setPending(JSON.stringify({ op: 'apply' }))}>
            Apply（执行）
          </button>
          {auditId && (
            <button className="btn small btn-ghost" onClick={() => setPending(JSON.stringify({ op: 'rollback' }))}>
              回滚上次 apply
            </button>
          )}
        </div>
        {output && (
          <pre className="mono mt" style={{ fontSize: 'var(--fs-label)', whiteSpace: 'pre-wrap', maxHeight: 200, overflow: 'auto' }}>
            {output}
          </pre>
        )}
      </Panel>

      {plan && (
        <>
          <SectionHeader no="02" title={`计划 · ${plan.id}`} en="PLAN" />
          <Panel
            actions={
              <span className="dim" style={{ fontSize: 'var(--fs-label)' }}>
                新建 {plan.summary.create} · 更新 {plan.summary.update} · 跳过 {plan.summary.skip} · 不支持 {plan.summary.unsupported}
              </span>
            }
          >
            <table className="tbl">
              <thead>
                <tr>
                  <th>资产</th>
                  <th>类型</th>
                  <th>动作</th>
                  <th>步骤</th>
                  <th>说明</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.assetId}>
                    <td className="mono">{r.assetId}</td>
                    <td>{r.kind}</td>
                    <td>
                      <Badge tone={r.action === 'update' ? 'warn' : r.action === 'skip' ? 'off' : r.action === 'unsupported' ? 'bad' : 'ok'}>
                        {ACTION_LABEL[r.action]}
                      </Badge>
                      {r.hasDiff && <Badge tone="plain" style={{ marginLeft: 4 }}>diff</Badge>}
                    </td>
                    <td className="mono dim" style={{ fontSize: 'var(--fs-label)' }}>{r.stepText}</td>
                    <td className="dim" style={{ fontSize: 'var(--fs-label)' }}>{r.reason ?? ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Panel>
        </>
      )}

      {pending && (
        <ConfirmCard
          title={`确认 ${JSON.parse(pending).op}`}
          en={JSON.parse(pending).dryRun ? 'dry-run（不落盘）' : `目标 ${target}`}
          body={<span className="mono">{pending}</span>}
          danger={!JSON.parse(pending).dryRun}
          onConfirm={() => {
            const p = JSON.parse(pending) as { op: string; dryRun?: boolean };
            if (p.op === 'rollback') act.mutate({ op: 'rollback', body: { auditId, confirm: true } });
            else act.mutate({ op: 'apply', body: { targetPlatform: target, confirm: true, ...(p.dryRun ? { dryRun: true } : {}) } });
          }}
          onCancel={() => setPending(null)}
        />
      )}
    </div>
  );
}
