// 资产模型 v2 server 面测试：overview members/usage、files@rev 端点、adopt 共享件波及提示
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHandler } from './app.js';
import { SSEBus } from './sse.js';
import type { RegistryState } from '@forge/collectors';

let root = '';
let server: Server;
let base = '';
const A = 'autopilot:a';
const B = 'autopilot:b';

function post(path: string, body: Record<string, unknown>): Promise<Response> {
  return fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'ver-v2-'));
  const devforge = join(root, 'devforge');
  const assets = join(devforge, 'assets');
  mkdirSync(join(assets, 'autopilots', 'lib'), { recursive: true });
  writeFileSync(join(assets, 'autopilots', 'a.py'), 'a-v1\n');
  writeFileSync(join(assets, 'autopilots', 'lib', 'helper.py'), 'helper-v1\n');
  writeFileSync(
    join(devforge, 'forge-registry.json'),
    JSON.stringify({
      entries: {
        [A]: { kind: 'autopilot', name: 'a', truth_files: ['autopilots/a.py', 'autopilots/lib/helper.py'], proj_rel: 'autopilots/a', strip_prefix: 'autopilots/', platforms: ['multica'], primary_platform: 'multica' },
        [B]: { kind: 'autopilot', name: 'b', truth_files: ['autopilots/lib/helper.py'], proj_rel: 'autopilots/b', strip_prefix: 'autopilots/', platforms: ['multica'], primary_platform: 'multica' },
      },
    })
  );
  execFileSync('git', ['init', '-q', assets], { stdio: 'ignore' });
  execFileSync('git', ['-C', assets, 'add', '-A']);
  execFileSync('git', ['-C', assets, '-c', 'user.name=t', '-c', 'user.email=t@l', 'commit', '-q', '-m', 'seed']);

  const state: RegistryState = { assets: [], relations: [], diagnostics: [], collectorStatus: [], lastCollectedAt: '' };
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
    reconcileAction: async () => ({ status: 'gone', ok: false, output: '' }),
    saveAssetContent: async () => ({ status: 'invalid', ok: false, output: '' }),
    versioningDeps: () => ({ devforgeRoot: devforge, home: join(root, 'home'), assetRoot: assets, versioningDeps: { treeRoot: join(root, 'home', '.local', 'share', 'dev-forge', 'versioning') } }),
  } as Parameters<typeof createHandler>[0]);
  server = createServer(handler);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address() as { port: number };
  base = `http://127.0.0.1:${addr.port}`;
  // 建树 + 物化
  expect((await post(`/api/versioning/assets/${encodeURIComponent(A)}/sync-truth`, { confirm: true })).status).toBe(200);
  expect((await post(`/api/versioning/assets/${encodeURIComponent(A)}/materialize`, { confirm: true, platform: 'multica' })).status).toBe(200);
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  rmSync(root, { recursive: true, force: true });
});

describe('asset model v2 server surface', () => {
  it('overview exposes members with baseline hashes and shared usage', async () => {
    const res = await fetch(`${base}/api/versioning/assets/${encodeURIComponent(A)}`);
    const ov = (await res.json()) as { members: Array<{ rel: string; treePath: string; truthSha256: string | null }>; usage: Record<string, { refs: string[]; shared: boolean }> };
    expect(ov.members.map((m) => m.treePath)).toEqual(['a.py', 'lib/helper.py']);
    expect(ov.members.every((m) => typeof m.truthSha256 === 'string')).toBe(true);
    expect(ov.usage['autopilots/lib/helper.py']).toMatchObject({ shared: true });
    expect(ov.usage['autopilots/lib/helper.py']!.refs).toEqual([A, B]);
    expect(ov.usage['autopilots/a.py']!.shared).toBe(false);
  });

  it('files@rev returns member content at a commit; unknown rev/path → 400', async () => {
    const ov = (await (await fetch(`${base}/api/versioning/assets/${encodeURIComponent(A)}`)).json()) as { overview: { truthHash: string } };
    const truth = ov.overview.truthHash;
    const ok = await fetch(`${base}/api/versioning/assets/${encodeURIComponent(A)}?rev=${truth}&path=${encodeURIComponent('lib/helper.py')}`);
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { treePath: string; contentBase64: string };
    expect(Buffer.from(body.contentBase64, 'base64').toString('utf8')).toBe('helper-v1\n');
    const bad = await fetch(`${base}/api/versioning/assets/${encodeURIComponent(A)}?rev=${truth}&path=${encodeURIComponent('nope.py')}`);
    expect(bad.status).toBe(400);
  });

  it('adopt reports shared-file impact (other shells become stale)', async () => {
    // 改投影里的共享件 helper → adopt → 输出含波及提示 B
    writeFileSync(join(root, 'home', '.local', 'share', 'dev-forge', 'projections', 'autopilots', 'a', 'lib', 'helper.py'), 'helper-v2\n');
    const res = await post(`/api/versioning/assets/${encodeURIComponent(A)}/capture`, { confirm: true, platform: 'multica' });
    expect(res.status).toBe(200);
    const adopt = await post(`/api/versioning/assets/${encodeURIComponent(A)}/adopt-truth`, { confirm: true, platform: 'multica' });
    expect(adopt.status).toBe(200);
    const body = (await adopt.json()) as { output: string; impacted?: string[] };
    expect(body.output).toContain('共享件波及');
    expect(body.impacted).toContain(B);
  });
});

describe('asset model v2: closure guards on server ops', () => {
  it('materialize rejects when the projection branch misses a declared member', async () => {
    const C = 'autopilot:c';
    const regPath = join(root, 'devforge', 'forge-registry.json');
    const reg = JSON.parse(readFileSync(regPath, 'utf8'));
    reg.entries[C] = { kind: 'autopilot', truth_files: ['autopilots/a.py'], proj_rel: 'autopilots/c', strip_prefix: 'autopilots/', platforms: ['multica'], primary_platform: 'multica' };
    writeFileSync(regPath, JSON.stringify(reg));
    expect((await post(`/api/versioning/assets/${encodeURIComponent(C)}/sync-truth`, { confirm: true })).status).toBe(200);
    // 旧布局（单成员）完整 → 物化成功
    expect((await post(`/api/versioning/assets/${encodeURIComponent(C)}/materialize`, { confirm: true, platform: 'multica' })).status).toBe(200);
    // registry 扩成 2 成员，分支里没有 → 物化必须显式拒绝
    reg.entries[C].truth_files = ['autopilots/a.py', 'autopilots/lib/helper.py'];
    writeFileSync(regPath, JSON.stringify(reg));
    const res = await post(`/api/versioning/assets/${encodeURIComponent(C)}/materialize`, { confirm: true, platform: 'multica' });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain('缺少成员');
  });
});
