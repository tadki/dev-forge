import { describe, expect, it } from 'vitest';
import { DEFAULT_PLATFORMS } from '@forge/collectors';
import { buildMigrationPlan, type MigrateAssetLite } from './plan.js';

function lite(id: string, kind: string, over: Partial<MigrateAssetLite> = {}): MigrateAssetLite {
  return {
    id,
    kind,
    name: id.slice(id.indexOf(':') + 1),
    platforms: ['claude-code'],
    path: `/tmp/proj/${id.split(':').pop()}.md`,
    content: 'body',
    ...over,
  };
}

const CLIENT_ID = 'c0ffee00-0000-4000-8000-000000000001';

describe('buildMigrationPlan', () => {
  it('plans create/update/skip per target state and exposes a stable plan id + summary', () => {
    const assets = [
      lite('skill:alpha', 'skill'),
      lite('skill:beta', 'skill'),
      lite('skill:gamma', 'skill', { targetContent: 'body' }),
    ];
    const plan = buildMigrationPlan(
      { assets, targetPlatform: 'multica' },
      {
        platforms: DEFAULT_PLATFORMS,
        now: new Date('2026-12-17T00:00:00Z'),
        target: {
          'skill:alpha': { content: 'old body', platformId: 'pid-alpha' },
          'skill:gamma': { content: 'body', platformId: 'pid-gamma' },
        },
      }
    );
    expect(plan.targetPlatform).toBe('multica');
    expect(plan.createdAt).toBe('2026-12-17T00:00:00.000Z');
    expect(plan.id).toMatch(/^[a-z0-9-]+$/);
    const byId = Object.fromEntries(plan.items.map((i) => [i.assetId, i]));
    expect(byId['skill:alpha'].action).toBe('update');
    // command 通道只能更新已存在的平台对象：目标侧无对象（无 platformId）→ unsupported（先在平台侧创建）
    expect(byId['skill:beta'].action).toBe('unsupported');
    expect(byId['skill:beta'].reason).toContain('平台对象不存在');
    expect(byId['skill:beta'].steps).toEqual([]);
    expect(byId['skill:gamma'].action).toBe('skip');
    expect(plan.summary).toMatchObject({ total: 3, create: 0, update: 1, skip: 1, unsupported: 1 });
  });

  it('produces an update diff for changed content (splitDiff rows)', () => {
    const assets = [lite('skill:alpha', 'skill', { content: 'line one\nline two' })];
    const plan = buildMigrationPlan(
      { assets, targetPlatform: 'multica' },
      { platforms: DEFAULT_PLATFORMS, target: { 'skill:alpha': { content: 'line one\nline X', platformId: 'pid-alpha' } } }
    );
    const item = plan.items[0];
    expect(item.action).toBe('update');
    expect(item.diff).toBeDefined();
    expect(item.diff!.some((r) => r.kind === 'add' && r.right === 'line two')).toBe(true);
    expect(item.diff!.some((r) => r.kind === 'del' && r.left === 'line X')).toBe(true);
  });

  it('marks kinds the target platform does not support as unsupported with a reason', () => {
    const assets = [lite('skill:alpha', 'skill'), lite('hook-rule:deny-all', 'hook-rule')];
    const plan = buildMigrationPlan({ assets, targetPlatform: 'multica' }, { platforms: DEFAULT_PLATFORMS, target: {} });
    const hook = plan.items.find((i) => i.assetId === 'hook-rule:deny-all')!;
    expect(hook.action).toBe('unsupported');
    expect(hook.reason).toBeTruthy();
    expect(hook.steps).toEqual([]);
  });

  it('marks kinds without a write channel (agent instructions) as unsupported', () => {
    const assets = [lite('agent:fronti', 'agent', { platforms: ['claude-code'], content: 'instructions' })];
    const plan = buildMigrationPlan({ assets, targetPlatform: 'multica' }, { platforms: DEFAULT_PLATFORMS, target: {} });
    expect(plan.items[0].action).toBe('unsupported');
    expect(plan.items[0].reason).toContain('platformId');
  });

  it('requires platformId resolution for command-channel kinds', () => {
    const assets = [
      lite('skill:alpha', 'skill', { platforms: ['multica'], content: 'new body' }),
    ];
    const noId = buildMigrationPlan({ assets, targetPlatform: 'multica' }, { platforms: DEFAULT_PLATFORMS, target: { 'skill:alpha': { content: 'old' } } });
    expect(noId.items[0].action).toBe('unsupported');

    const withId = buildMigrationPlan(
      { assets, targetPlatform: 'multica' },
      { platforms: DEFAULT_PLATFORMS, target: { 'skill:alpha': { content: 'old' } }, platformIds: { 'skill:alpha': CLIENT_ID } }
    );
    expect(withId.items[0].action).toBe('update');
    expect(withId.items[0].steps[0]).toMatchObject({ type: 'command' });
    expect((withId.items[0].steps[0] as { cmd: string[] }).cmd).toContain(CLIENT_ID);
  });

  it('skip action carries no steps and no diff', () => {
    const assets = [lite('skill:gamma', 'skill', { content: 'same' })];
    const plan = buildMigrationPlan({ assets, targetPlatform: 'multica' }, { platforms: DEFAULT_PLATFORMS, target: { 'skill:gamma': { content: 'same', platformId: 'pid-g' } } });
    expect(plan.items[0].action).toBe('skip');
    expect(plan.items[0].steps).toEqual([]);
    expect(plan.items[0].diff).toBeUndefined();
  });

  it('empty asset list yields an empty plan (never throws)', () => {
    const plan = buildMigrationPlan({ assets: [], targetPlatform: 'claude-code' }, { platforms: DEFAULT_PLATFORMS, target: {} });
    expect(plan.items).toEqual([]);
    expect(plan.summary.total).toBe(0);
  });

  it('claude-code target plans file-write steps anchored at the asset path', () => {
    const assets = [lite('skill:alpha', 'skill', { content: 'fresh' })];
    const plan = buildMigrationPlan({ assets, targetPlatform: 'claude-code' }, { platforms: DEFAULT_PLATFORMS, target: {} });
    expect(plan.items[0].action).toBe('create');
    expect(plan.items[0].steps[0]).toMatchObject({ type: 'file-write', path: '/tmp/proj/alpha.md' });
  });

  it('the same inputs build the same plan id (deterministic)', () => {
    const args = [{ assets: [lite('skill:a', 'skill')], targetPlatform: 'claude-code' as const }, { platforms: DEFAULT_PLATFORMS, target: {}, now: new Date('2026-12-17T01:02:03Z') }] as const;
    const p1 = buildMigrationPlan(...args);
    const p2 = buildMigrationPlan(...args);
    expect(p1.id).toBe(p2.id);
  });
});
