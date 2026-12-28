import { useQuery } from '@tanstack/react-query';
import { apiGet } from '../api';
import { Badge, SectionHeader, type BadgeTone } from './ui';

export type RefStatus = 'dangling' | 'pin-match' | 'pin-behind' | 'floating';

export interface RefEdge {
  from: string;
  to: string;
  pin?: string;
  status: RefStatus;
}

export interface RefsIndex {
  index: RefEdge[];
  inbound: Record<string, string[]>;
}

const REF_STATUS_VIEW: Record<RefStatus, { label: string; tone: BadgeTone }> = {
  'pin-match': { label: 'pin-match', tone: 'ok' },
  floating: { label: 'floating', tone: 'plain' },
  'pin-behind': { label: '落后', tone: 'warn' },
  dangling: { label: 'dangling', tone: 'bad' },
};

/** 引用区块（纯展示）：该资产被哪些资产引用 + 引用状态徽标（ADR-0013） */
export function RefsPanelView({ entries }: { entries: RefEdge[] }) {
  return (
    <section>
      <SectionHeader no="05" title="引用" en="REFERENCES" />
      {entries.length === 0 && <div className="dim">暂无资产引用此资产</div>}
      {entries.map((e, i) => {
        const view = REF_STATUS_VIEW[e.status];
        return (
          <div key={`${e.from}:${e.to}:${e.pin ?? ''}:${i}`} className="row" style={{ gap: 8, alignItems: 'center', padding: '3px 0', flexWrap: 'wrap' }}>
            <span className="mono">{e.from}</span>
            {e.pin && (
              <span className="mono dim" title={e.pin} style={{ fontSize: 'var(--fs-label)' }}>
                pin {e.pin.slice(0, 10)}
              </span>
            )}
            <Badge tone={view.tone} title={e.status}>{view.label}</Badge>
          </div>
        );
      })}
    </section>
  );
}

/** 引用区块容器：GET /api/refs，按当前资产筛出入站引用（to === assetId） */
export function RefsPanel({ assetId }: { assetId: string }) {
  const q = useQuery({ queryKey: ['refs'], queryFn: () => apiGet<RefsIndex>('/api/refs') });
  if (q.isLoading) return <div className="dim">引用加载中…</div>;
  if (q.isError) return <div className="dim">引用加载失败：{String(q.error)}</div>;
  const entries = (q.data?.index ?? []).filter((e) => e.to === assetId);
  return <RefsPanelView entries={entries} />;
}
