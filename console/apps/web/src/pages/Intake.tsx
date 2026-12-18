import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { apiGet, apiPost } from '../api';
import { Badge, Panel, SectionHeader } from '../components/ui';
import { defaultTruthId } from './migrate-view';

interface Candidate {
  key: string;
  assetId: string;
  kind: string;
  name: string;
  sourcePath: string;
  platforms: string[];
  reason: string;
}

/** 收编页（intake MVP）：候选资产 → 确认归属（truthId）→ 追加 registry.d 声明 → 重采后声明生效 */
export function IntakePage() {
  const qc = useQueryClient();
  const [truthIds, setTruthIds] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState('');

  const list = useQuery({ queryKey: ['intake'], queryFn: () => apiGet<{ candidates: Candidate[] }>('/api/intake/candidates') });
  const confirm = useMutation({
    mutationFn: (v: { key: string; truthId: string }) =>
      apiPost<{ ok: boolean; truthId: string; output: string }>('/api/intake/confirm', { key: v.key, truthId: v.truthId, confirm: true }),
    onSuccess: (r) => {
      setNotice(r.output);
      void qc.invalidateQueries({ queryKey: ['intake'] });
    },
    onError: (e: unknown) => setNotice(String(e)),
  });

  const candidates = list.data?.candidates ?? [];

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>收编</h1>
          <div className="sub tagline">INTAKE · 未声明的自建资产 → 确认归属 → 建 truthId</div>
        </div>
      </div>

      <SectionHeader no="01" title="候选资产" en="CANDIDATES" />
      <Panel>
        {candidates.length === 0 && <span className="dim">{list.isLoading ? '加载中…' : '没有待收编的候选（所有自建资产都已声明）'}</span>}
        {candidates.length > 0 && (
          <table className="tbl">
            <thead>
              <tr>
                <th>资产</th>
                <th>类型</th>
                <th>平台</th>
                <th>原因</th>
                <th>truthId</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {candidates.map((c) => {
                const tid = truthIds[c.key] ?? defaultTruthId(c.assetId);
                return (
                  <tr key={c.key}>
                    <td className="mono">{c.assetId}</td>
                    <td>{c.kind}</td>
                    <td className="row" style={{ gap: 4 }}>
                      {c.platforms.map((p) => (
                        <Badge key={p} tone="plain">{p}</Badge>
                      ))}
                    </td>
                    <td className="dim" style={{ fontSize: 'var(--fs-label)' }}>{c.reason}</td>
                    <td>
                      <input
                        className="search"
                        style={{ width: 160 }}
                        value={tid}
                        onChange={(e) => setTruthIds({ ...truthIds, [c.key]: e.target.value })}
                      />
                    </td>
                    <td>
                      <button
                        className="btn small btn-mint"
                        disabled={confirm.isPending}
                        onClick={() => confirm.mutate({ key: c.key, truthId: tid })}
                      >
                        确认收编
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {notice && <div className="dim mt mono" style={{ fontSize: 'var(--fs-label)' }}>{notice}</div>}
      </Panel>
    </div>
  );
}
