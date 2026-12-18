import { describe, expect, it } from 'vitest';
import type { ReconcileItem } from '../types';
import { humanizeReconcileStep, RECONCILE_LABEL, reconcileExpandable, reconcileTypeCounts } from './reconcile-view';

function item(partial: Partial<ReconcileItem>): ReconcileItem {
  return {
    key: 'store:agent:fronti',
    type: 'store-drift',
    severity: 'warn',
    platform: 'multica',
    name: 'Fronti',
    detail: 'd',
    copies: [],
    diff: [],
    actions: [],
    ...partial,
  } as ReconcileItem;
}

describe('reconcile labels', () => {
  it('labels every reconcile type', () => {
    expect(RECONCILE_LABEL['store-drift']).toBe('库与生产分叉');
    expect(RECONCILE_LABEL['ledger-orphan']).toBe('名册孤儿记录');
  });
});

describe('humanizeReconcileStep', () => {
  it('renders command, file-write, store-write steps as readable text', () => {
    expect(humanizeReconcileStep({ type: 'command', cmd: ['multica', 'agent'] } as never)).toContain('multica agent');
    expect(humanizeReconcileStep({ type: 'file-write', path: '/a/b' } as never)).toContain('/a/b');
    expect(humanizeReconcileStep({ type: 'store-write', assetId: 'agent:fronti' } as never)).toContain('agent:fronti');
  });
});

describe('reconcileTypeCounts', () => {
  it('counts by type, descending', () => {
    const counts = reconcileTypeCounts([
      item({ type: 'store-drift' }),
      item({ type: 'store-drift' }),
      item({ type: 'ledger-orphan' }),
    ]);
    expect(counts).toEqual([
      { type: 'store-drift', n: 2 },
      { type: 'ledger-orphan', n: 1 },
    ]);
  });
});

describe('reconcileExpandable', () => {
  it('is false when detail, diff and copies are all empty', () => {
    expect(reconcileExpandable(item({ detail: '', diff: [], copies: [] }))).toBe(false);
  });
  it('is true when the item carries a diff', () => {
    expect(reconcileExpandable(item({ diff: ['-a', '+b'] }))).toBe(true);
  });
});
