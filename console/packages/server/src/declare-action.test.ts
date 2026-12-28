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
    mk('skill:shared-record-a', 'skill', { source: { collector: 'test', path: '/tmp/shared-file.json', sha256: 'b'.repeat(64) } }),
    mk('skill:shared-record-b', 'skill', { platforms: ['multica'], source: { collector: 'test', path: '/tmp/shared-file.json', sha256: 'b'.repeat(64) } }),
  ],
  relations: [],
  diagnostics: [],
  collectorStatus: [],
  lastCollectedAt: '',
};

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'forge-declare-'));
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
    declareRegistryFile: () => ownedYaml,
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

describe('POST /api/declare（assetId 模式）', () => {
  it('requires confirm:true', async () => {
    const r = await post('/api/declare', { assetId: 'skill:loose', truthId: 'loose-skill' });
    expect(r.status).toBe(400);
    expect(String(r.body.error)).toContain('confirm');
  });

  it('rejects a request with both or neither of assetId/path', async () => {
    expect((await post('/api/declare', { confirm: true })).status).toBe(400);
    const both = await post('/api/declare', { assetId: 'skill:loose', path: '/tmp/skill:loose', confirm: true });
    expect(both.status).toBe(400);
    expect(String(both.body.error)).toContain('二选一');
  });

  it('appends the declaration to the registry file and triggers recollect', async () => {
    afterActionCalls = 0;
    const r = await post('/api/declare', { assetId: 'skill:loose', truthId: 'loose-skill', meta: { owner: 'jerry' }, confirm: true });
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

  it('defaults truthId from the asset id name segment', async () => {
    const r = await post('/api/declare', { assetId: 'agent:loose-agent', confirm: true });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, truthId: 'loose-agent' });
  });

  it('rejects a duplicate truthId and leaves the file untouched', async () => {
    const before = readFileSync(ownedYaml, 'utf8');
    // 已有 entry（registryEntries 静态注入）：同 id 必须拒绝
    const r = await post('/api/declare', { assetId: 'skill:covered', truthId: 'already-owned', confirm: true });
    expect(r.status).toBe(400);
    expect(String(r.body.error)).toContain('已被占用');
    expect(readFileSync(ownedYaml, 'utf8')).toBe(before);
  });

  it('409s when the assetId is missing from the current collection', async () => {
    const r = await post('/api/declare', { assetId: 'skill:ghost', truthId: 'ghost', confirm: true });
    expect(r.status).toBe(409);
  });

  it('rolls the file back when post-write verification fails', async () => {
    const before = readFileSync(ownedYaml, 'utf8');
    // 直接打动作层：verify 注入为恒 false 模拟「写入后读不回」
    const { executeDeclare } = await import('./declare-action.js');
    const result = await executeDeclare(
      { assetId: 'skill:loose', truthId: 'rollback-test', confirm: true },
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
    const r = await post('/api/declare', { assetId: 'skill:covered', truthId: 'covered-again', confirm: true });
    expect(r.status).toBe(200);
    const backups = readdirSync(root).filter((f) => f.startsWith('owned.yaml.forge-bak-'));
    expect(backups.length).toBeGreaterThanOrEqual(1);
    expect(existsSync(ownedYaml)).toBe(true);
  });
});

describe('POST /api/declare（path 模式：按文件整领）', () => {
  it('appends a pathPrefix entry claiming the whole file, platforms unioned across records', async () => {
    const r = await post('/api/declare', { path: '/tmp/shared-file.json', confirm: true });
    expect(r.status).toBe(200);
    const body = r.body;
    expect(body.ok).toBe(true);
    expect(body.truthId).toBe('shared-file.json'); // basename 派生
    const text = readFileSync(ownedYaml, 'utf8');
    expect(text).toContain('pathPrefix: "/tmp/shared-file.json"');
    expect(text).toContain('platforms: [claude-code, multica]');
    // 追加条目能被真实 registry 加载读回
    const { loadRegistryEntries } = await import('@forge/collectors');
    const loaded = await loadRegistryEntries(root);
    const entry = loaded.entries.find((e) => e.id === 'shared-file.json');
    expect(entry?.match.pathPrefix).toBe('/tmp/shared-file.json');
    expect(loaded.diagnostics).toHaveLength(0);
  });

  it('rejects a path that is not in the current collection', async () => {
    const r = await post('/api/declare', { path: '/tmp/never-collected.md', confirm: true });
    expect(r.status).toBe(400);
    expect(String(r.body.error)).toContain('path 不在当前采集中');
  });
});
