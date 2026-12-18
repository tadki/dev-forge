// 迁移向导页纯逻辑（可测）：plan → 视图行分组 + 摘要
export interface MPlanItem {
  assetId: string;
  kind: string;
  action: 'create' | 'update' | 'skip' | 'unsupported';
  reason?: string;
  diff?: Array<{ left: string | null; right: string | null; kind: string }>;
  steps: Array<Record<string, unknown>>;
}

export interface MPlan {
  id: string;
  targetPlatform: string;
  items: MPlanItem[];
  createdAt: string;
  summary: { create: number; update: number; skip: number; unsupported: number; total: number };
}

export interface MigrateRow {
  assetId: string;
  kind: string;
  action: MPlanItem['action'];
  reason?: string;
  hasDiff: boolean;
  stepText: string;
}

export function planRows(plan: MPlan): MigrateRow[] {
  return plan.items.map((i) => ({
    assetId: i.assetId,
    kind: i.kind,
    action: i.action,
    ...(i.reason ? { reason: i.reason } : {}),
    hasDiff: Array.isArray(i.diff) && i.diff.length > 0,
    stepText: i.steps.length === 0 ? '—' : stepLabel(i.steps[0]),
  }));
}

function stepLabel(step: Record<string, unknown>): string {
  const type = String(step.type ?? '');
  if (type === 'file-write') return `写 ${String(step.path ?? '')}`;
  if (type === 'command') return `命令 ${((step.cmd as string[]) ?? []).slice(0, 3).join(' ')}…`;
  return type;
}

export const ACTION_LABEL: Record<MPlanItem['action'], string> = {
  create: '新建',
  update: '更新',
  skip: '一致跳过',
  unsupported: '不支持',
};

/** 收编候选 → 表单默认 truthId（资产 name 段归一化） */
export function defaultTruthId(assetId: string): string {
  const tail = assetId.slice(assetId.indexOf(':') + 1);
  return tail.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'intake';
}
