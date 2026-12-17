import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Asset } from '@forge/schema';
import { createHandler } from './app.js';
import { SSEBus } from './sse.js';
import type { RegistryState } from '@forge/collectors';

function mk(id: string, kind: Asset['kind'], over: Partial<Asset> = {}): Asset {
  return {
    id,
    kind,
    name: id.slice(id.indexOf(':') + 1),
    summary: '',
    attach: { level: 'user' },
    enforcement: 'enforced',
    platforms: ['claude-code'],
    provenance: 'first-party',
    tags: [],
    enabled: true,
    source: { collector: 'test', path: `/tmp/${id}`, sha256: 'a'.repeat(64) },
    payload: {},
    ...over,
  };
}

const OWNED_HEADER = `# 自建资产注册表（测试夹具）\nentries:\n  - id: already-owned\n    match: { ids: ["skill:covered"] }\n`;

let root = '';
let server: Server;
let base = '';
let ownedYaml = '';
let afterActionCalls = 0;

const state: RegistryState = {
  assets: [
    mk('skill:covered', 'skill'),
    mk('skill:loose', 'skill'),
    mk('agent:loose-agent', 'agent', { platforms: ['multica'] }),
    mk('custom:observation', 'custom'),
    mk('skill:third', 'skill', { provenance: 'third-party' }),
  ],
  relations: [],
  diagnostics: [],
  collectorStatus: [],
  lastCollectedAt: '',
};

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'forge-intake-'));
  ownedYaml = join(root, 'owned.yaml');
  writeFileSync(ownedYaml, OWNED_HEADER);

  const handler = createHandler({
    getState: () => state,
    token: null,
    sse: new SSEBus(),
    workspaces: () => [],
    pushAssets: () => undefined,
    platforms: () => [],
    registryEntries: () => [{ id: 'already-owned', match: { ids: ['skill:covered'] }, file: ownedYaml }],
    registryFile: () => ownedYaml,
    serviceAction: async () => ({ ok: true, output: '' }),
    getReconcileReport: () => ({ generatedAt: '', items: [], summary: { missing: 0, undeclared: 0, drift: 0, store: 0, patch: 0, uncovered: 0, total: 0 } }),
    reconcileAction: async () => ({ status: 'gone', ok: false, output: '' }),
    saveAssetContent: async () => ({ status: 'invalid', ok: false, output: '' }),
    toggleHookRule: async () => ({ status: 'invalid', ok: false, output: '' }),
    storeRecords: () => new Map(),
    projectionLinks: () => [],
    onAfterAction: () => {
      afterActionCalls++;
    },
  });
  server = createServer((req, res) => void handler(req, res));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterAll(() => {
  server.close();
  rmSync(root, { recursive: true, force: true });
});

async function post(path: string, body: unknown): Promise<{ status: number; body: any }> {
  const res = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
}

describe('GET /api/intake/candidates', () => {
  it('lists undeclared first-party assets, excluding entry-covered / observational / third-party ones', async () => {
    const res = await fetch(`${base}/api/intake/candidates`);
    const body = (await res.json()) as { candidates: Array<{ key: string; reason: string }> };
    expect(res.status).toBe(200);
    expect(body.candidates.map((c) => c.key)).toEqual(['agent:loose-agent', 'skill:loose']);
    expect(body.candidates[0].reason).toBeTruthy();
  });
});

describe('POST /api/intake/confirm', () => {
  it('requires confirm:true', async () => {
    const r = await post('/api/intake/confirm', { key: 'skill:loose', truthId: 'loose-skill' });
    expect(r.status).toBe(400);
    expect(String(r.body.error)).toContain('confirm');
  });

  it('appends the declaration to the registry file and triggers recollect', async () => {
    afterActionCalls = 0;
    const r = await post('/api/intake/confirm', { key: 'skill:loose', truthId: 'loose-skill', meta: { owner: 'jerry' }, confirm: true });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, truthId: 'loose-skill' });
    const text = readFileSync(ownedYaml, 'utf8');
    expect(text).toContain('  - id: "loose-skill"');
    expect(text).toContain('ids: ["skill:loose"]');
    expect(text).toContain('platforms: [claude-code]');
    expect(text).toContain('meta: { owner: "jerry" }');
    expect(afterActionCalls).toBe(1);
  });

  it('appended entry survives a real registry load (schema-valid, parseable)', async () => {
    // 上一条写入后，这里用真实 loadRegistryEntries 读整个文件验证声明确实落进 entries
    const { loadRegistryEntries } = await import('@forge/collectors');
    const loaded = await loadRegistryEntries(root);
    expect(loaded.entries.some((e) => e.id === 'loose-skill' && e.match.ids?.includes('skill:loose'))).toBe(true);
    expect(loaded.diagnostics).toHaveLength(0);
  });

  it('rejects a duplicate truthId and leaves the file untouched', async () => {
    const before = readFileSync(ownedYaml, 'utf8');
    // 已有 entry（registryEntries 静态注入）：同 id 必须拒绝
    const r = await post('/api/intake/confirm', { key: 'agent:loose-agent', truthId: 'already-owned', confirm: true });
    expect(r.status).toBe(400);
    expect(String(r.body.error)).toContain('已被占用');
    expect(readFileSync(ownedYaml, 'utf8')).toBe(before);
  });

  it('409s when the candidate key is unknown or no longer undeclared', async () => {
    const r = await post('/api/intake/confirm', { key: 'skill:covered', truthId: 'covered', confirm: true });
    expect(r.status).toBe(409);
  });

  it('rolls the file back when post-write verification fails', async () => {
    const before = readFileSync(ownedYaml, 'utf8');
    // 直接打动作层：verify 注入为恒 false 模拟「写入后读不回」
    const { executeIntakeConfirm } = await import('./intake-action.js');
    const result = await executeIntakeConfirm(
      { key: 'agent:loose-agent', truthId: 'rollback-test', confirm: true },
      {
        assets: state.assets,
        entries: [{ id: 'already-owned', match: { ids: ['skill:covered'] }, file: ownedYaml }],
        registryFile: ownedYaml,
        verify: async () => false,
      }
    );
    expect(result.status).toBe('failed');
    expect(result.ok).toBe(false);
    expect(readFileSync(ownedYaml, 'utf8')).toBe(before);
  });

  it('writes a backup before modifying the registry file', async () => {
    const r = await post('/api/intake/confirm', { key: 'agent:loose-agent', truthId: 'agent-loose', confirm: true });
    expect(r.status).toBe(200);
    const backups = readdirSync(root).filter((f) => f.startsWith('owned.yaml.forge-bak-'));
    expect(backups.length).toBeGreaterThanOrEqual(1);
    expect(existsSync(ownedYaml)).toBe(true);
  });
});
