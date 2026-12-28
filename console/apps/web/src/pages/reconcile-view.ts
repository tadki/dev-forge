// 平台对账纯逻辑（可测）：类型/方向标签、执行步骤人话、类型计数。视图（reconcile-panel.tsx）只做渲染。
import type { ReconcileAction, ReconcileItem } from '../types';

export const RECONCILE_LABEL: Record<ReconcileItem['type'], string> = {
  'missing-on-platform': '声明未落地',
  'undeclared-platform': '未声明平台',
  'content-drift': '内容漂移',
  'store-drift': '库与生产分叉',
  'patch-drift': '补丁漂移',
  'hook-registration-drift': 'Hooks 注册漂移',
  'uncovered-assets': '未纳入对账',
  'ledger-orphan': '名册孤儿记录',
  'ledger-dangling': 'declaredBy 悬空',
  'ledger-unregistered': '声明未入册',
};

export const DIRECTION_LABEL: Record<ReconcileAction['direction'], string> = {
  'platform-to-local': '平台 → 本地',
  'local-to-platform': '本地 → 平台',
};

/** 动作执行步骤 → 人话（服务端 steps 结构的展示层） */
export function humanizeReconcileStep(step: ReconcileAction['steps'][number]): string {
  if (step.type === 'registry-edit') {
    const s = step as { op?: string; platform?: string; entryId?: string };
    return `改 registry.d · ${s.entryId}: ${s.op === 'add-platform' ? '声明 +' : '移除声明 '}${s.platform}`;
  }
  if (step.type === 'file-write') {
    const s = step as { path?: string; contentFrom?: { from?: string } };
    const fromStore = s.contentFrom?.from === 'store' ? '（内容取自库内副本）' : '';
    return `写文件 ${String(s.path)}（先备份原文件）${fromStore}`;
  }
  if (step.type === 'command') {
    const s = step as { cmd?: string[] };
    return `执行命令 ${(s.cmd ?? []).join(' ')}`;
  }
  if (step.type === 'store-write') {
    const s = step as { assetId?: string };
    return `采纳生产进库：重写 ${String(s.assetId)} 副本（先备份旧副本）`;
  }
  if (step.type === 'store-delete') {
    const s = step as { assetId?: string };
    return `清空名册记录 ${String(s.assetId)}（旧记录备份到 .trash，可回捞）`;
  }
  return step.type;
}

/** 按类型计数（warning strip 的分布徽标；数量降序） */
export function reconcileTypeCounts(items: ReconcileItem[]): Array<{ type: ReconcileItem['type']; n: number }> {
  const m = new Map<ReconcileItem['type'], number>();
  for (const it of items) m.set(it.type, (m.get(it.type) ?? 0) + 1);
  return [...m.entries()].map(([type, n]) => ({ type, n })).sort((a, b) => b.n - a.n);
}

/** 对账条目行是否携带可看内容（detail/diff/copies 有其一即可展开） */
export function reconcileExpandable(item: ReconcileItem): boolean {
  return Boolean(item.detail || (item.diff && item.diff.length > 0) || (item.copies && item.copies.length > 0));
}
