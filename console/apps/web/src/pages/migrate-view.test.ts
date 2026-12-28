import { describe, expect, it } from 'vitest';
import { ACTION_LABEL, defaultTruthId, planRows, type MPlan } from './migrate-view';

const plan: MPlan = {
  id: 'multica-abc123',
  targetPlatform: 'multica',
  createdAt: '2026-12-18T00:00:00Z',
  summary: { create: 1, update: 1, skip: 0, unsupported: 1, total: 3 },
  items: [
    { assetId: 'skill:a', kind: 'skill', action: 'update', diff: [{ left: 'x', right: 'y', kind: 'del' }], steps: [{ type: 'command', cmd: ['multica', 'skill', 'update', 'pid-1'] }] },
    { assetId: 'skill:b', kind: 'skill', action: 'create', steps: [{ type: 'command', cmd: ['multica', 'skill', 'update', 'pid-2'] }] },
    { assetId: 'skill:c', kind: 'skill', action: 'unsupported', reason: '缺 platformId', steps: [] },
  ],
};

describe('planRows', () => {
  it('maps plan items to view rows with step labels and diff flags', () => {
    const rows = planRows(plan);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ assetId: 'skill:a', action: 'update', hasDiff: true });
    expect(rows[0].stepText).toContain('multica');
    expect(rows[2].stepText).toBe('—');
    expect(rows[2].reason).toContain('platformId');
  });
});

describe('ACTION_LABEL / defaultTruthId', () => {
  it('labels actions and derives declared truthId defaults', () => {
    expect(ACTION_LABEL.update).toBe('更新');
    expect(defaultTruthId('skill:My Cool_Skill!')).toBe('My-Cool_Skill');
    expect(defaultTruthId('weird')).toBe('weird');
  });
});
