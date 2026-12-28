import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Asset } from '@forge/schema';
import type { RegistryState } from '@forge/collectors';
import { buildMigrateInputs, executeMigrate } from './migrate-action.js';

function mk(id: string, kind: Asset['kind'], over: Partial<Asset> = {}): Asset {
  const { payload, ...rest } = over;
  return {
    id,
    kind,
    name: id.slice(id.indexOf(':') + 1),
    summary: '',
    attach: { level: 'user' },
    enforcement: 'enforced',
    platforms: ['claude-code'],
    tags: [],
    enabled: true,
    source: { collector: 'test', path: `/tmp/skills/${id.split(':')[1]}/SKILL.md` },
    // 缺省 = registry.d 已声明（declared 是唯一归属标签，ADR-0011）；payload 覆盖浅合并保留盖章
    payload: { content: `body of ${id}`, registry: { declared: true }, ...payload },
    ...rest,
  };
}

function stateWith(assets: Asset[]): RegistryState {
  return { assets, relations: [], diagnostics: [], collectorStatus: [], lastCollectedAt: '' };
}

/** 未声明变体：剥掉 registry 盖章（ADR-0011：declared 是唯一归属标签） */
function undeclared(a: Asset): Asset {
  const payload = { ...(a.payload as Record<string, unknown>) };
  delete payload.registry;
  return { ...a, payload };
}

describe('buildMigrateInputs', () => {
  it('builds source lites and target state by normalized-name matching across platforms', () => {
    const state = stateWith([
      mk('skill:local-one', 'skill', { name: 'Local One', platforms: ['claude-code'], payload: { content: 'v1' } }),
      mk('skill:remote-one', 'skill', {
        name: 'local-one',
        platforms: ['multica'],
        source: { collector: 'multica', path: 'multica://skills/r1' },
        payload: { content: 'old', platformId: 'pid-r1' },
      }),
    ]);
    const inputs = buildMigrateInputs(state, 'multica');
    expect(inputs.assets.map((a) => a.id)).toEqual(['skill:local-one']);
    expect(inputs.assets[0].content).toBe('v1');
    expect(inputs.target['skill:local-one']).toMatchObject({ content: 'old', platformId: 'pid-r1' });
  });

  it('excludes undeclared sources and assets already on the target platform', () => {
    const state = stateWith([
      undeclared(mk('skill:undeclared', 'skill')),
      mk('skill:already-there', 'skill', { platforms: ['claude-code', 'multica'] }),
      mk('skill:source-only', 'skill'),
    ]);
    const inputs = buildMigrateInputs(state, 'multica');
    expect(inputs.assets.map((a) => a.id)).toEqual(['skill:source-only']);
  });

  it('honours an explicit asset-id filter', () => {
    const state = stateWith([mk('skill:a', 'skill'), mk('skill:b', 'skill')]);
    const inputs = buildMigrateInputs(state, 'multica', ['skill:b']);
    expect(inputs.assets.map((a) => a.id)).toEqual(['skill:b']);
  });
});

describe('executeMigrate', () => {
  it('plan: returns a plan with update action and command step for a matched multica skill', async () => {
    const state = stateWith([
      mk('skill:local-one', 'skill', { name: 'Local One', payload: { content: 'v1' } }),
      mk('skill:remote-one', 'skill', { name: 'Local One', platforms: ['multica'], payload: { content: 'old', platformId: 'pid-r1' } }),
    ]);
    const r = await executeMigrate({ op: 'plan', targetPlatform: 'multica' }, { state, auditDir: '/tmp/unused-audit' });
    expect(r.status).toBe('ok');
    expect(r.plan!.items[0].action).toBe('update');
    const step = r.plan!.items[0].steps[0] as { type: string; cmd: string[] };
    expect(step.type).toBe('command');
    expect(step.cmd).toContain('pid-r1');
  });

  it('apply: requires confirm, dry-run does not exec, real apply writes an audit receipt and rollback works', async () => {
    const auditDir = mkdtempSync(join(tmpdir(), 'migrate-audit-'));
    const state = stateWith([
      mk('skill:local-one', 'skill', { name: 'Local One', payload: { content: 'v1' } }),
      mk('skill:remote-one', 'skill', { name: 'Local One', platforms: ['multica'], payload: { content: 'old', platformId: 'pid-r1' } }),
    ]);
    const noConfirm = await executeMigrate({ op: 'apply', targetPlatform: 'multica' }, { state, auditDir, exec: async () => ({ ok: true, stdout: '', stderr: '' }) });
    expect(noConfirm.status).toBe('invalid');

    const dry = await executeMigrate({ op: 'apply', targetPlatform: 'multica', confirm: true, dryRun: true }, { state, auditDir, exec: async () => ({ ok: true, stdout: '', stderr: '' }) });
    expect(dry.ok).toBe(true);
    expect(dry.result!.dryRun).toBe(true);

    let execCalled = false;
    const real = await executeMigrate(
      { op: 'apply', targetPlatform: 'multica', confirm: true },
      { state, auditDir, exec: async () => { execCalled = true; return { ok: true, stdout: 'updated', stderr: '' }; } }
    );
    expect(real.ok).toBe(true);
    expect(execCalled).toBe(true);
    expect(real.result!.auditId).toBeTruthy();

    const rb = await executeMigrate({ op: 'rollback', auditId: real.result!.auditId, confirm: true }, { state, auditDir });
    expect(rb.ok).toBe(true);
    rmSync(auditDir, { recursive: true, force: true });
  });

  it('rejects unknown ops and apply without targetPlatform', async () => {
    const state = stateWith([]);
    expect((await executeMigrate({ op: 'plan' }, { state, auditDir: '/tmp/x' })).status).toBe('invalid');
    expect((await executeMigrate({ op: 'nope' as never, targetPlatform: 'multica' }, { state, auditDir: '/tmp/x' })).status).toBe('invalid');
  });
});

import { createServer, type Server } from 'node:http';
import { SSEBus } from './sse.js';
import { createHandler } from './app.js';

describe('migrate HTTP endpoints', () => {
  it('plan is read-only; apply needs confirm; rollback needs auditId; unknown op 400', async () => {
    const state = stateWith([
      mk('skill:local-one', 'skill', { name: 'Local One', payload: { content: 'v1' } }),
      mk('skill:remote-one', 'skill', { name: 'Local One', platforms: ['multica'], payload: { content: 'old', platformId: 'pid-r1' } }),
    ]);
    const auditDir = mkdtempSync(join(tmpdir(), 'migrate-http-'));
    const execs: string[][] = [];
    const handler = createHandler({
      getState: () => state,
      token: null,
      sse: new SSEBus(),
      workspaces: () => [],
      pushAssets: () => undefined,
      platforms: () => [],
      registryEntries: () => [],
      serviceAction: async () => ({ ok: true, output: '' }),
      getReconcileReport: () => ({ generatedAt: '', items: [], summary: { missing: 0, undeclared: 0, drift: 0, store: 0, patch: 0, uncovered: 0, total: 0 } }),
      reconcileAction: async () => ({ status: 'gone' as const, ok: false, output: '' }),
      saveAssetContent: async () => ({ status: 'invalid' as const, ok: false, output: '' }),
      toggleHookRule: async () => ({ status: 'invalid' as const, ok: false, output: '' }),
      storeRecords: () => new Map(),
      projectionLinks: () => [],
      migrateAction: async (input) =>
        executeMigrate(input as never, {
          state,
          auditDir,
          exec: async (cmd) => {
            execs.push(cmd);
            return { ok: true, stdout: 'updated', stderr: '' };
          },
        }),
    });
    const srv: Server = createServer((req, res) => void handler(req, res));
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const b = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
    const post = (path: string, body: unknown) =>
      fetch(b + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() }));

    const plan = await post('/api/migrate/plan', { targetPlatform: 'multica' });
    expect(plan.status).toBe(200);
    expect(plan.body.plan.items[0].action).toBe('update');

    const noConfirm = await post('/api/migrate/apply', { targetPlatform: 'multica' });
    expect(noConfirm.status).toBe(400);
    expect(execs).toHaveLength(0);

    const dry = await post('/api/migrate/apply', { targetPlatform: 'multica', confirm: true, dryRun: true });
    expect(dry.status).toBe(200);
    expect(execs).toHaveLength(0);

    const real = await post('/api/migrate/apply', { targetPlatform: 'multica', confirm: true });
    expect(real.status).toBe(200);
    expect(execs.length).toBeGreaterThan(0);
    const auditId = real.body.result.auditId as string;

    const rb = await post('/api/migrate/rollback', { auditId, confirm: true });
    expect(rb.status).toBe(200);
    expect(rb.body.ok).toBe(true);

    const bad = await post('/api/migrate/plan', { targetPlatform: 'hermes' });
    expect(bad.status).toBe(400);
    srv.close();
    rmSync(auditDir, { recursive: true, force: true });
  });
});
