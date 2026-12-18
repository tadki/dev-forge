import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Asset } from '@forge/schema';
import { createHandler } from './app.js';
import { SSEBus } from './sse.js';
import type { RegistryState, StoreRecord } from '@forge/collectors';
import { DEFAULT_PLATFORMS } from '@forge/collectors';

function mk(id: string, kind: Asset['kind'], over: Partial<Asset> = {}): Asset {
  return {
    id,
    kind,
    name: id.split(':')[1] ?? id,
    summary: '',
    attach: { level: 'user' },
    enforcement: 'enforced',
    platforms: ['claude-code'],
    tags: [],
    enabled: true,
    source: { collector: 'test', path: `/tmp/${id}` },
    payload: {},
    ...over,
  };
}

const state: RegistryState = {
  assets: [
    mk('project:king-of-likes', 'project', {
      attach: { level: 'project', ref: '/mnt/d/GodotProjects/king-of-likes' },
      payload: { path: '/mnt/d/GodotProjects/king-of-likes', workspace: 'kol' },
    }),
    mk('agent:fronti', 'agent', {
      name: 'Fronti',
      payload: { model: 'agent-fronti[1m]', instructions: 'You are Fronti' },
    }),
    mk('instruction:king-of-likes/CLAUDE.md', 'instruction', {
      attach: { level: 'project', ref: '/mnt/d/GodotProjects/king-of-likes' },
      payload: { basename: 'CLAUDE.md', lines: 144, content: '# KOL\nlong content...', contentHash: 'aaaa1111' },
    }),
    mk('hook-rule:push-guard-master-gate', 'hook-rule', {
      payload: { whenHuman: '工具 Bash 且 命令(当前) ~git push', actions: [{ op: 'deny' }], registry: { declared: true } },
    }),
    mk('custom:toolchain-latest', 'custom', { payload: { health: 'GREEN', generatedAt: '2026-11-03T04:00:00+08:00', redlineCount: 0 } }),
    mk('skill:ecc-deep-research', 'skill'),
    mk('skill:user-editable', 'skill', {
      name: 'editable',
      payload: { content: 'original body' },
    }),
    mk('skill:store-only', 'skill', {
      name: 'store-only',
      payload: { content: 'collected body' },
    }),
    mk('service:systemd-grepai-watch.service', 'service', {
      name: 'grepai-watch',
      platforms: [],
      source: { collector: 'test', path: 'systemd://user/grepai-watch.service', platform: 'none' },
      payload: { scope: 'user', active: 'active', registry: { declared: true } },
    }),
    mk('service:systemd-external-thing.service', 'service', {
      name: 'external-thing',
      platforms: [],
      source: { collector: 'test', path: 'systemd://user/external-thing.service', platform: 'none' },
      payload: { scope: 'user', active: 'active' },
    }),
    mk('service:systemd-toolchain-start-all.service', 'service', {
      name: 'toolchain-start-all',
      platforms: [],
      source: { collector: 'test', path: 'systemd://system/toolchain-start-all.service', platform: 'none' },
      payload: { scope: 'system', active: 'active', registry: { declared: true } },
    }),
    mk('service:repo-sync-gqt', 'service', {
      name: 'repo-sync · gqt',
      source: { collector: 'test', path: '/tmp/repo-sync/repos.d/gqt.json' },
      payload: { active: 'dead', config: { enabled: true }, registry: { declared: true } },
    }),
    mk('service:repo-sync-devforge', 'service', {
      name: 'repo-sync · devforge',
      source: { collector: 'test', path: '/tmp/repo-sync/repos.d/devforge.json' },
      payload: { active: 'disabled', config: { enabled: false }, registry: { declared: true } },
    }),
  ],
  relations: [{ from: 'hook-rule:push-guard-master-gate', to: 'hook-script:x.sh', type: 'mounts' }],
  diagnostics: [],
  collectorStatus: [{ name: 'test', mode: 'watch', ok: true, ms: 5, assets: 6 }],
  lastCollectedAt: '2026-11-03T00:00:00Z',
};

const TOKEN = 'test-token-abc';
const actionLog: Array<{ unit: string; action: string }> = [];
const ruleToggles: Array<{ name: string; enabled: boolean }> = [];
let server: Server;
let base = '';
let declareRoot = '';
let declareOwnedYaml = '';

beforeAll(async () => {
  const sse = new SSEBus();
  const pushed: Asset[] = [];
  declareRoot = mkdtempSync(join(tmpdir(), 'forge-declare-route-'));
  declareOwnedYaml = join(declareRoot, 'owned.yaml');
  writeFileSync(declareOwnedYaml, '# 声明路由测试夹具\nentries:\n');
  const handler = createHandler({
    getState: () => state,
    token: TOKEN,
    sse,
    declareRegistryFile: () => declareOwnedYaml,
    workspaces: () => [
      { id: 'kol', name: 'King of Likes', projects: [{ path: '/mnt/d/GodotProjects/king-of-likes', harnesses: ['claude'] }], residents: ['Fronti'] },
      { id: 'devforge', name: 'dev-forge 工具链', projects: [] },
    ],
    pushAssets: (a) => pushed.push(...a),
    platforms: () => DEFAULT_PLATFORMS,
    registryEntries: () => [
      { id: 'devforge-hooks-engine', match: { idPrefix: 'hook-rule:' }, platforms: ['claude-code'], file: '/tmp/owned.yaml' },
      { id: 'devforge-adapters', match: { pathPrefix: '/tmp/adapters/' }, file: '/tmp/owned.yaml' }, // 跨平台胶水脚本：不声明平台（Owner 2026-11-11）
      { id: 'hindsight-integration', match: { pathPrefix: '/home/jerry/.hindsight/' }, platforms: ['claude-code'], file: '/tmp/owned.yaml' },
      { id: 'devforge-autopilots', match: { pathPrefix: '/tmp/autopilots/' }, platforms: ['multica'], file: '/tmp/owned.yaml' },
    ],
    serviceAction: async (unit, action) => {
      actionLog.push({ unit, action });
      if (unit === 'repo-sync-devforge' && action !== 'stop') {
        const detail = 'launcher stderr '.repeat(40);
        return { ok: false, output: `repo-sync-devforge 已手动停用（enabled=false），拒绝 ${action}；${detail}请检查 journalctl --user --since '-5 min'` };
      }
      return { ok: true, output: `fake ${action} ${unit}` };
    },
    toggleHookRule: async (name, enabled) => {
      ruleToggles.push({ name, enabled });
      return name === 'missing-rule'
        ? { status: 'invalid', ok: false, output: `规则不存在：${name}` }
        : { status: 'ok', ok: true, output: `${name} → ${enabled ? 'enabled' : 'disabled'}` };
    },
    projectionLinks: () => [],
    storeRecords: () => {
      // 镜像当前采集（生产=投影，库随采集收敛）；store-only 钉死分歧内容模拟漂移
      const m = new Map<string, StoreRecord>();
      for (const a of state.assets) {
        if (a.kind !== 'skill') continue;
        const diverged = a.id === 'skill:store-only';
        m.set(a.id, {
          id: a.id,
          kind: a.kind,
          name: a.name,
          savedAt: '2026-11-01T00:00:00Z',
          updatedAt: '2026-11-01T00:00:00Z',
          hashVersion: 2,
          hash: diverged ? 'storeonlyhash' : 'mirrorhash',
          asset: diverged ? { ...a, payload: { content: 'store body' } } : a,
        });
      }
      return m;
    },
    getReconcileReport: () => ({
      generatedAt: '2026-11-05T00:00:00Z',
      items: [
        {
          key: 'undeclared:demo:multica',
          type: 'undeclared-platform' as const,
          severity: 'warn' as const,
          platform: 'multica',
          entryId: 'demo',
          name: 'demo',
          detail: '资产实际出现在 multica，但声明未包含该平台',
          copies: [],
          actions: [{ id: 'adopt', direction: 'platform-to-local' as const, label: '采纳现状', executable: true, steps: [{ type: 'registry-edit', file: '/tmp/owned.yaml', entryId: 'demo', op: 'add-platform', platform: 'multica' }] }],
        },
      ],
      summary: { missing: 0, undeclared: 1, drift: 0, uncovered: 0, total: 1 },
    }),
    reconcileAction: async (key, actionId) => {
      actionLog.push({ unit: `reconcile:${key}:${actionId}`, action: 'run' });
      if (key === 'vanished') return { status: 'gone' as const, ok: false, output: '' };
      if (actionId === 'nope') return { status: 'invalid' as const, ok: false, output: `动作不存在：${actionId}` };
      return { status: 'ok' as const, ok: true, output: `已更新 /tmp/owned.yaml：demo.platforms = [claude-code, multica]` };
    },
    saveAssetContent: async (assetId, content, file) => {
      actionLog.push({ unit: `save:${assetId}`, action: `${content.length}${file ? `:${file}` : ''}` });
      if (assetId === 'skill:ghost') return { status: 'invalid' as const, ok: false, output: `资产不在当前采集中：${assetId}` };
      return { status: 'ok' as const, ok: true, output: `已写入（${content.length} 字符${file ? ` · ${file}` : ''}）` };
    },
  });
  server = createServer((req, res) => void handler(req, res));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterAll(() => {
  server.close();
  rmSync(declareRoot, { recursive: true, force: true });
});

async function get(path: string, token?: string): Promise<{ status: number; body: any }> {
  const res = await fetch(base + path, { headers: token ? { authorization: `Bearer ${token}` } : {} });
  return { status: res.status, body: await res.json() };
}

describe('auth', () => {
  it('healthz is public', async () => {
    const r = await get('/healthz');
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
  });
  it('api requires token', async () => {
    const r = await get('/api/overview');
    expect(r.status).toBe(401);
  });
  it('token via query param works', async () => {
    const r = await get('/api/overview?token=' + TOKEN);
    expect(r.status).toBe(200);
  });
  it('wrong token rejected', async () => {
    const r = await get('/api/overview', 'wrong');
    expect(r.status).toBe(401);
  });
});

describe('api endpoints', () => {
  it('workspaces returns the registration registry with defaults for optional fields', async () => {
    const { status, body } = await get('/api/workspaces', TOKEN);
    expect(status).toBe(200);
    expect(body.workspaces).toHaveLength(2);
    expect(body.workspaces[0]).toEqual({
      id: 'kol',
      name: 'King of Likes',
      projects: [{ path: '/mnt/d/GodotProjects/king-of-likes', harnesses: ['claude'] }],
      residents: ['Fronti'],
    });
    expect(body.workspaces[1].residents).toEqual([]);
  });

  it('overview aggregates counts, health', async () => {
    const r = await get('/api/overview', TOKEN);
    expect(r.body.total).toBe(13);
    expect(r.body.counts['hook-rule']).toBe(1);
    // ADR-0011：declared 是唯一归属标签——夹具 5 条盖章（hook-rule + systemd 服务 ×4）
    expect(r.body.declaredTotal).toBe(5);
    expect(r.body.health.status).toBe('GREEN');
  });

  it('assets list filters by kind and strips heavy payload fields', async () => {
    const r = await get('/api/assets?kind=instruction', TOKEN);
    expect(r.body.assets).toHaveLength(1);
    expect(r.body.assets[0].payload.content).toBeUndefined();
    const full = await get('/api/assets/' + encodeURIComponent('instruction:king-of-likes/CLAUDE.md'), TOKEN);
    expect(full.body.asset.payload.content).toContain('# KOL');
    expect(full.body.relations).toBeDefined();
  });

  it('assets search by q', async () => {
    const r = await get('/api/assets?q=push-guard', TOKEN);
    expect(r.body.assets.some((a: Asset) => a.id.includes('push-guard'))).toBe(true);
  });

  it('declared filter separates the undeclared shelf', async () => {
    const declared = await get('/api/assets?declared=true', TOKEN);
    expect(declared.body.assets.map((a: Asset) => a.id).sort()).toEqual([
      'hook-rule:push-guard-master-gate',
      'service:repo-sync-devforge',
      'service:repo-sync-gqt',
      'service:systemd-grepai-watch.service',
      'service:systemd-toolchain-start-all.service',
    ]);
    const undeclared = await get('/api/assets?declared=false', TOKEN);
    expect(undeclared.body.assets.length).toBeGreaterThan(0);
    expect(undeclared.body.assets.every((a: Asset) => (a.payload as { registry?: { declared?: boolean } }).registry?.declared !== true)).toBe(true);
    expect(undeclared.body.assets.some((a: Asset) => a.id === 'skill:ecc-deep-research')).toBe(true);
  });

  it('graph returns nodes with declared flag and cross-referenced edges only', async () => {
    const r = await get('/api/graph?kind=hook-rule', TOKEN);
    expect(r.body.nodes).toHaveLength(1);
    expect(r.body.nodes[0]).toMatchObject({ id: 'hook-rule:push-guard-master-gate', declared: true });
    expect(r.body.nodes[0]).not.toHaveProperty('provenance');
    expect(r.body.edges).toHaveLength(0); // hook-script:x.sh 被过滤后不再连边
    const mixed = await get('/api/graph', TOKEN);
    const undeclaredNode = mixed.body.nodes.find((n: { id: string }) => n.id === 'skill:ecc-deep-research');
    expect(undeclaredNode.declared).toBe(false);
  });

  it('effective resolves project + agent', async () => {
    const r = await get('/api/effective?project=king-of-likes&agent=Fronti', TOKEN);
    expect(r.body.project.workspace).toBe('kol');
    expect(r.body.agent.name).toBe('Fronti');
    expect(r.body.sections).toHaveLength(5);
  });

  it('platforms returns contract × live assets with unadapted bucket', async () => {
    const r = await get('/api/platforms', TOKEN);
    const ids = r.body.platforms.map((p: { id: string }) => p.id);
    expect(ids).toContain('claude-code');
    expect(ids).toContain('multica');
    const multica = r.body.platforms.find((p: { id: string }) => p.id === 'multica');
    const agentRow = multica.kinds.find((k: { kind: string }) => k.kind === 'agent');
    expect(agentRow.discovery).toMatchObject({ mode: 'scan', how: 'cli', cmd: ['multica', 'agent', 'list'] });
    expect(agentRow.read).toMatchObject({ how: 'api', cmd: ['multica', 'agent', 'list'] });
    expect(agentRow.write.type).toBe('command');
    const cc = r.body.platforms.find((p: { id: string }) => p.id === 'claude-code');
    expect(cc.totalAssets).toBe(10); // 14 资产 - 4 个无平台声明（3 systemd 探针 + store-only 无声明）- 1 个仅声明 multica
    expect(cc.kinds.find((k: { kind: string }) => k.kind === 'instruction').discovery.paths).toContain('<project>/CLAUDE.md');
    expect(cc.kinds.find((k: { kind: string }) => k.kind === 'instruction').read).toEqual({ how: 'file' });
    // 声明式发现：盖章条目 id 与条目内的 platforms 声明一起带出（页面可追溯归属链）
    const ccRule = cc.kinds.find((k: { kind: string }) => k.kind === 'hook-rule');
    expect(ccRule.discovery.registry).toBe('devforge-hooks-engine');
    expect(ccRule.registryPlatforms).toEqual(['claude-code']);
    // 已声明数：全量计数（不受清单截断影响；ADR-0011 归属唯一标签 = payload.registry.declared）
    expect(ccRule.declaredAssetCount).toBeGreaterThan(0);
    expect(ccRule.declaredAssetCount).toBeLessThanOrEqual(ccRule.assetCount);
    expect(r.body.unadapted.assetCount).toBe(3);
    expect(r.body.unadapted.kinds[0].kind).toBe('service');
    expect(r.body.declaredCount).toBe(10); // 唯一声明资产：cc 10（含库内注册的 store-only）；deployment fixture 已移除
    expect(Array.isArray(r.body.diagnostics)).toBe(true);
    expect(typeof r.body.generatedAt).toBe('string');
    for (const p of r.body.platforms as { kinds: { assets: Record<string, unknown>[] }[] }[]) {
      for (const k of p.kinds) {
        for (const a of k.assets) {
          expect(a).not.toHaveProperty('payload');
          expect(a).not.toHaveProperty('instructions');
          expect(a).not.toHaveProperty('content');
        }
      }
    }
  });

  it('custom push validates schema', async () => {
    const bad = await fetch(base + '/api/custom/assets', {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ assets: [{ id: 'x', kind: 'nope' }] }),
    });
    expect(bad.status).toBe(422);

    const good = await fetch(base + '/api/custom/assets', {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        collectedAt: new Date().toISOString(),
        assets: [
          {
            id: 'custom:my-thing',
            kind: 'custom',
            name: 'my-thing',
            attach: { level: 'user' },
            enforcement: 'advisory',
            source: { collector: 'push', path: '/tmp/x' },
          },
        ],
      }),
    });
    expect(good.status).toBe(201);
    expect((await good.json()).accepted).toBe(1);
  });

  it('service actions: only declared user units', async () => {
    const post = (body: unknown) =>
      fetch(base + '/api/services/actions', {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    expect((await post({ unit: 'no-such.service', action: 'stop' })).status).toBe(404);
    expect((await post({ unit: 'external-thing.service', action: 'stop' })).status).toBe(403); // 外部
    expect((await post({ unit: 'toolchain-start-all.service', action: 'stop' })).status).toBe(403); // system 级
    expect((await post({ unit: 'grepai-watch.service', action: 'zzz' })).status).toBe(400); // 非法动作
    const ok = await post({ unit: 'grepai-watch.service', action: 'stop' });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ ok: true, unit: 'grepai-watch.service', action: 'stop' });
    expect(actionLog.at(-1)).toEqual({ unit: 'grepai-watch.service', action: 'stop' });

    const repoSync = await post({ unit: 'repo-sync-gqt', action: 'start' });
    expect(repoSync.status).toBe(200);
    expect(await repoSync.json()).toMatchObject({ ok: true, unit: 'repo-sync-gqt', action: 'start' });
    expect(actionLog.at(-1)).toEqual({ unit: 'repo-sync-gqt', action: 'start' });

    const denied = await post({ unit: 'repo-sync-devforge', action: 'start' });
    expect(denied.status).toBe(200);
    const deniedBody = await denied.json();
    expect(deniedBody).toMatchObject({ ok: false, unit: 'repo-sync-devforge', action: 'start' });
    expect(deniedBody.output).toContain('enabled=false');
    expect(deniedBody.output).toContain("journalctl --user --since '-5 min'");
    expect(deniedBody.output.length).toBeLessThanOrEqual(400);
  });

  it('hooks rules toggle: 启停走 deps 并回传状态；不存在 404、参数非法 400', async () => {
    const post = (body: unknown) =>
      fetch(base + '/api/hooks/rules/toggle', {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    const ok = await post({ name: 'push-guard-master-gate', enabled: false });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ ok: true, name: 'push-guard-master-gate', enabled: false });
    expect(ruleToggles.at(-1)).toEqual({ name: 'push-guard-master-gate', enabled: false });

    expect((await post({ name: 'missing-rule', enabled: true })).status).toBe(404);
    expect((await post({ name: 'x' })).status).toBe(400); // enabled 缺失
    expect((await post({ name: '', enabled: true })).status).toBe(400); // name 为空
  });

  it('单资产 GET 真源库优先：内容型返回库记录正文+漂移标记；非内容型回落采集快照', async () => {
    const r = await get('/api/assets/skill%3Astore-only', TOKEN);
    expect(r.status).toBe(200);
    expect((r.body.asset as { payload: { content: string } }).payload.content).toBe('store body');
    expect(r.body.truth).toMatchObject({ source: 'store', drift: true });

    const svc = await get('/api/assets/service%3Asystemd-grepai-watch.service', TOKEN);
    expect(svc.status).toBe(200);
    expect(svc.body.truth).toEqual({ source: 'collected' });
  });

  it('reconcile: 报告可读、写操作必须 confirm、gone 409、invalid 400', async () => {
    const report = await get('/api/reconcile', TOKEN);
    expect(report.status).toBe(200);
    expect(report.body.summary.total).toBe(1);
    expect(report.body.items[0].actions[0].steps[0].type).toBe('registry-edit');

    const post = (body: unknown) =>
      fetch(base + '/api/reconcile/actions', {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });

    expect((await post({ key: 'undeclared:demo:multica', actionId: 'adopt' })).status).toBe(400); // 缺 confirm
    expect((await post({ key: 'undeclared:demo:multica', actionId: 'nope', confirm: true })).status).toBe(400); // 动作不存在
    expect((await post({ key: 'vanished', actionId: 'adopt', confirm: true })).status).toBe(409); // 对账项已变化
    const ok = await post({ key: 'undeclared:demo:multica', actionId: 'adopt', confirm: true });
    expect(ok.status).toBe(200);
    const okBody = await ok.json();
    expect(okBody.ok).toBe(true);
    expect(okBody.output).toContain('platforms');
    expect(actionLog.at(-1)).toEqual({ unit: 'reconcile:undeclared:demo:multica:adopt', action: 'run' });
  });

  it('skill content save: confirm/content 校验、invalid 400、成功 200', async () => {
    const post = (body: unknown, assetId = 'skill:user-editable') =>
      fetch(base + `/api/assets/${assetId}/content`, {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });

    expect((await post({ content: 'x' })).status).toBe(400); // 缺 confirm
    expect((await post({ confirm: true })).status).toBe(400); // 缺 content
    expect((await post({ confirm: true, content: '' })).status).toBe(400); // 空 content
    expect((await post({ confirm: true, content: 'x'.repeat(200_001) })).status).toBe(400); // 超上限
    expect((await post({ confirm: true, content: 'x' }, 'skill:ghost')).status).toBe(400); // invalid（资产不在采集中）

    const ok = await post({ confirm: true, content: 'edited body' });
    expect(ok.status).toBe(200);
    const okBody = await ok.json();
    expect(okBody).toMatchObject({ ok: true, assetId: 'skill:user-editable' });
    expect(okBody.output).toContain('edited body'.length.toString());
    expect(actionLog.at(-1)).toEqual({ unit: 'save:skill:user-editable', action: `${'edited body'.length}` });

    // GET 详情路由不受 /content 路由影响
    const detail = await get(`/api/assets/${encodeURIComponent('skill:user-editable')}`, TOKEN);
    expect(detail.status).toBe(200);
    expect(detail.body.asset.payload.content).toBe('original body');

    // 附带文件编辑：file 参数透传
    const aux = await post({ confirm: true, content: 'new aux', file: 'usage.md' });
    expect(aux.status).toBe(200);
    expect((await aux.json()).output).toContain('usage.md');
    expect(actionLog.at(-1)).toEqual({ unit: 'save:skill:user-editable', action: `${'new aux'.length}:usage.md` });
    expect((await post({ confirm: true, content: 'x', file: '' })).status).toBe(400); // file 空串

    // 非法 URI 编码 → 400（客户端错误），不是 500
    expect((await post({ confirm: true, content: 'x' }, '%')).status).toBe(400);
    expect((await get('/api/assets/%', TOKEN)).status).toBe(400);
  });

  it('POST /api/declare: confirm 门、assetId 模式追加声明并触发重采', async () => {
    const post = (body: unknown) =>
      fetch(base + '/api/declare', {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    expect((await post({ assetId: 'skill:ecc-deep-research', truthId: 'ecc-research' })).status).toBe(400); // 缺 confirm

    const ok = await post({ assetId: 'skill:ecc-deep-research', truthId: 'ecc-research', meta: { owner: 'jerry' }, confirm: true });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ ok: true, truthId: 'ecc-research' });
    const text = readFileSync(declareOwnedYaml, 'utf8');
    expect(text).toContain('id: "ecc-research"');
    expect(text).toContain('ids: ["skill:ecc-deep-research"]');
    expect(text).toContain('meta: { owner: "jerry" }');
    // 追加的条目能被真实 registry 加载读回（schema 合法、无诊断）
    const { loadRegistryEntries } = await import('@forge/collectors');
    const loaded = await loadRegistryEntries(declareRoot);
    expect(loaded.entries.some((e) => e.id === 'ecc-research')).toBe(true);
    expect(loaded.diagnostics).toHaveLength(0);
  });

  it('POST /api/declare: path 模式生成 pathPrefix 条目；path 不存在 400、assetId 不存在 409', async () => {
    const post = (body: unknown) =>
      fetch(base + '/api/declare', {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    const badPath = await post({ path: '/tmp/never-collected.md', confirm: true });
    expect(badPath.status).toBe(400);
    expect(String((await badPath.json()).error)).toContain('path 不在当前采集中');

    const ghost = await post({ assetId: 'skill:ghost', truthId: 'ghost', confirm: true });
    expect(ghost.status).toBe(409);

    const ok = await post({ path: '/tmp/instruction:king-of-likes/CLAUDE.md', truthId: 'kol-claude-md', confirm: true });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ ok: true, truthId: 'kol-claude-md' });
    const text = readFileSync(declareOwnedYaml, 'utf8');
    expect(text).toContain('pathPrefix: "/tmp/instruction:king-of-likes/CLAUDE.md"');
    const backups = readdirSync(declareRoot).filter((f) => f.startsWith('owned.yaml.forge-bak-'));
    expect(backups.length).toBeGreaterThanOrEqual(1);
  });

  it('unknown path 404s as json', async () => {
    const r = await get('/api/nope', TOKEN);
    expect(r.status).toBe(404);
  });
});
