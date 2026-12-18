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
const REF = 'script:demo';
const PRIMARY = 'multica';

const serverPkg = () => join(root, 'devforge');

function assetsRev(): string {
  return execFileSync('git', ['-C', join(root, 'devforge', 'assets'), 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'ver-endpoints-'));
  const devforge = join(root, 'devforge');
  mkdirSync(join(devforge, 'assets'), { recursive: true });
  writeFileSync(join(devforge, 'assets', 'demo.sh'), 'v1\n');
  writeFileSync(
    join(devforge, 'forge-registry.json'),
    JSON.stringify({
      entries: {
        [REF]: {
          kind: 'script',
          name: 'demo',
          truth_files: ['demo.sh'],
          proj_rel: 'scripts/demo',
          platforms: ['multica', 'claude-code'],
          primary_platform: PRIMARY,
        },
      },
    })
  );
  const assets = join(devforge, 'assets');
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
    toggleHookRule: async () => ({ status: 'invalid', ok: false, output: '' }),
    storeRecords: () => new Map(),
    projectionLinks: () => [],
    forgeDeps: () => ({ devforgeRoot: devforge, home: join(root, 'home') }),
    versioningDeps: () => ({
      devforgeRoot: join(root, 'devforge'),
      home: join(root, 'home'),
      versioningDeps: { treeRoot: join(root, 'home', '.local', 'share', 'dev-forge', 'versioning') },
    }),
  });
  server = createServer((req, res) => void handler(req, res));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterAll(() => {
  server.close();
  rmSync(root, { recursive: true, force: true });
});

const enc = encodeURIComponent;

async function getJson(path: string): Promise<{ status: number; body: any }> {
  const res = await fetch(base + path);
  return { status: res.status, body: await res.json() };
}

async function postJson(path: string, body: unknown): Promise<{ status: number; body: any }> {
  const res = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
}

function projDir(platform: string): string {
  const rel = platform === PRIMARY ? 'scripts/demo' : `scripts/demo@${platform}`;
  return join(root, 'home', '.local', 'share', 'dev-forge', 'projections', rel);
}

describe('versioning HTTP: sync truth / pointers / materialize / capture / replay / adopt', () => {
  it('GET /api/versioning/assets lists registry assets with pointers', async () => {
    const r = await getJson('/api/versioning/assets');
    expect(r.status).toBe(200);
    const asset = r.body.assets.find((a: { assetId: string }) => a.assetId === REF);
    expect(asset).toBeTruthy();
    expect(asset.declaredPlatforms).toEqual(['multica', 'claude-code']);
  });

  it('POST sync-truth: reads truth_files from assets repo into truth branch; creates pointers for declared platforms', async () => {
    const r = await postJson(`/api/versioning/assets/${enc(REF)}/sync-truth`, { confirm: true });
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
    expect(r.body.truthHash).toBeTruthy();
    expect(r.body.pointers.map((p: { platform: string }) => p.platform).sort()).toEqual(['claude-code', 'multica']);
  });

  it('POST materialize: writes the primary platform pointer to the canonical coordinate and others to @platform', async () => {
    const rMc = await postJson(`/api/versioning/assets/${enc(REF)}/materialize`, { platform: 'multica', confirm: true });
    expect(rMc.status).toBe(200);
    expect(readFileSync(join(projDir('multica'), 'demo.sh'), 'utf8')).toBe('v1\n');
    const rCc = await postJson(`/api/versioning/assets/${enc(REF)}/materialize`, { platform: 'claude-code', confirm: true });
    expect(rCc.status).toBe(200);
    expect(readFileSync(join(projDir('claude-code'), 'demo.sh'), 'utf8')).toBe('v1\n');
  });

  it('POST capture: external edit in multica projection becomes a projection commit → overview shows drift on multica only', async () => {
    writeFileSync(join(projDir('multica'), 'demo.sh'), 'v1-edited\n');
    const cap = await postJson(`/api/versioning/assets/${enc(REF)}/capture`, { platform: 'multica', confirm: true });
    expect(cap.status).toBe(200);
    expect(cap.body.changed).toBe(true);

    const ov = await getJson(`/api/versioning/assets/${enc(REF)}`);
    expect(ov.status).toBe(200);
    const mc = ov.body.overview.pointers.find((p: { platform: string }) => p.platform === 'multica');
    const cc = ov.body.overview.pointers.find((p: { platform: string }) => p.platform === 'claude-code');
    expect(mc.drifted).toBe(true);
    expect(mc.ahead).toBe(1);
    expect(cc.drifted).toBe(false);
    expect(ov.body.overview.truthHash).toBeTruthy();
    // 树含提交历史（供前端历史树）
    expect(ov.body.commits.length).toBeGreaterThanOrEqual(2);
    expect(ov.body.diff).toContain('v1-edited');
  });

  it('POST replay: move the multica pointer to a historical commit and materialize it', async () => {
    const ov = await getJson(`/api/versioning/assets/${enc(REF)}`);
    const truthHash = ov.body.overview.truthHash as string;
    const rep = await postJson(`/api/versioning/assets/${enc(REF)}/replay`, { platform: 'multica', hash: truthHash, confirm: true });
    expect(rep.status).toBe(200);
    expect(rep.body.ok).toBe(true);
    const mat = await postJson(`/api/versioning/assets/${enc(REF)}/materialize`, { platform: 'multica', confirm: true });
    expect(mat.status).toBe(200);
    expect(readFileSync(join(projDir('multica'), 'demo.sh'), 'utf8')).toBe('v1\n');
  });

  it('POST adopt-truth: adopts the projection content into assets repo truth files (precise add) and resets pointer to truth', async () => {
    // 重新制造一个 multica 侧改动
    writeFileSync(join(projDir('multica'), 'demo.sh'), 'adopted-v2\n');
    await postJson(`/api/versioning/assets/${enc(REF)}/capture`, { platform: 'multica', confirm: true });
    // 额外的未提交杂项在 assets 仓里：adopt 不得把它卷进提交（精准 add 断言）
    writeFileSync(join(root, 'devforge', 'assets', 'unrelated.txt'), 'junk');
    const before = assetsRev();
    const r = await postJson(`/api/versioning/assets/${enc(REF)}/adopt-truth`, { platform: 'multica', confirm: true });
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
    // assets 仓真源文件更新
    expect(readFileSync(join(root, 'devforge', 'assets', 'demo.sh'), 'utf8')).toBe('adopted-v2\n');
    // assets 仓只提交了 truth_files（unrelated.txt 仍 untracked）
    const status = execFileSync('git', ['-C', join(root, 'devforge', 'assets'), 'status', '--porcelain'], { encoding: 'utf8' });
    expect(status).toContain('?? unrelated.txt');
    expect(assetsRev()).not.toBe(before);
    // 树：truth 分支前进，multica 指针回到 truth（无漂移）
    const ov = await getJson(`/api/versioning/assets/${enc(REF)}`);
    expect(ov.body.overview.pointers.find((p: { platform: string }) => p.platform === 'multica').drifted).toBe(false);
  });

  it('write endpoints require confirm:true (400) and unknown asset → 404', async () => {
    const noConfirm = await postJson(`/api/versioning/assets/${enc(REF)}/sync-truth`, {});
    expect(noConfirm.status).toBe(400);
    const ghost = await getJson('/api/versioning/assets/script%3Aghost');
    expect(ghost.status).toBe(404);
  });

  it('POST delete-pointer removes the projection branch and its worktree', async () => {
    const del = await postJson(`/api/versioning/assets/${enc(REF)}/delete-pointer`, { platform: 'claude-code', confirm: true });
    expect(del.status).toBe(200);
    expect(del.body.ok).toBe(true);
    const ov = await getJson(`/api/versioning/assets/${enc(REF)}`);
    expect(ov.body.overview.pointers.find((p: { platform: string }) => p.platform === 'claude-code').hash).toBeNull();
  });
});

describe('versioning HTTP: three-way adopt (merge semantics)', () => {
  // 独立夹具：新资产 triple:demo —— 造真分叉（truth 改了 A；投影改了 B）+ 真冲突（双边改同一行）
  let root2 = '';
  let base2 = '';
  let server2: Server;
  const REF2 = 'script:triple';

  beforeAll(async () => {
    root2 = mkdtempSync(join(tmpdir(), 'ver-3way-'));
    const devforge = join(root2, 'devforge');
    mkdirSync(join(devforge, 'assets'), { recursive: true });
    writeFileSync(join(devforge, 'assets', 'a.sh'), 'line1\nline2\n');
    writeFileSync(join(devforge, 'assets', 'b.txt'), 'b-orig\n');
    writeFileSync(
      join(devforge, 'forge-registry.json'),
      JSON.stringify({
        entries: {
          [REF2]: {
            kind: 'script',
            name: 'triple',
            truth_files: ['a.sh', 'b.txt'],
            proj_rel: 'scripts/triple',
            platforms: ['claude-code'],
            primary_platform: 'claude-code',
          },
        },
      })
    );
    const assets = join(devforge, 'assets');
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
      toggleHookRule: async () => ({ status: 'invalid', ok: false, output: '' }),
      storeRecords: () => new Map(),
      projectionLinks: () => [],
      forgeDeps: () => ({ devforgeRoot: devforge, home: join(root2, 'home') }),
      versioningDeps: () => ({
        devforgeRoot: devforge,
        home: join(root2, 'home'),
        versioningDeps: { treeRoot: join(root2, 'home', '.local', 'share', 'dev-forge', 'versioning') },
      }),
    });
    server2 = createServer((req, res) => void handler(req, res));
    await new Promise<void>((r) => server2.listen(0, '127.0.0.1', r));
    base2 = `http://127.0.0.1:${(server2.address() as { port: number }).port}`;
  });

  afterAll(() => {
    server2.close();
    rmSync(root2, { recursive: true, force: true });
  });

  async function post2(path: string, body: unknown): Promise<{ status: number; body: any }> {
    const res = await fetch(base2 + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  }

  it('auto-merges when truth and projection changed disjoint files (three-way, no conflict)', async () => {
    // 1) 初始化树 + 物化
    expect((await post2(`/api/versioning/assets/${enc(REF2)}/sync-truth`, { confirm: true })).status).toBe(200);
    await post2(`/api/versioning/assets/${enc(REF2)}/materialize`, { platform: 'claude-code', confirm: true });
    // 2) 投影改 b.txt（捕获）
    const projDir = join(root2, 'home', '.local', 'share', 'dev-forge', 'projections', 'scripts', 'triple');
    writeFileSync(join(projDir, 'b.txt'), 'b-projection-change\n');
    await post2(`/api/versioning/assets/${enc(REF2)}/capture`, { platform: 'claude-code', confirm: true });
    // 3) 真源（assets 仓）改 a.sh 并 sync-truth → truth 与投影分叉（不同文件）
    writeFileSync(join(root2, 'devforge', 'assets', 'a.sh'), 'line1-CHANGED\nline2\n');
    execFileSync('git', ['-C', join(root2, 'devforge', 'assets'), '-c', 'user.name=t', '-c', 'user.email=t@l', 'commit', '-qam', 'truth edit']);
    await post2(`/api/versioning/assets/${enc(REF2)}/sync-truth`, { confirm: true });
    // 4) adopt-truth：三向合并自动合成（a.sh 取真源新版 + b.txt 取投影改动）
    const r = await post2(`/api/versioning/assets/${enc(REF2)}/adopt-truth`, { platform: 'claude-code', confirm: true });
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
    expect(r.body.merge).toBe('three-way');
    expect(readFileSync(join(root2, 'devforge', 'assets', 'a.sh'), 'utf8')).toBe('line1-CHANGED\nline2\n');
    expect(readFileSync(join(root2, 'devforge', 'assets', 'b.txt'), 'utf8')).toBe('b-projection-change\n');
    // 采纳后无漂移
    const ov = await (await fetch(`${base2}/api/versioning/assets/${enc(REF2)}`)).json();
    expect(ov.overview.pointers[0].drifted).toBe(false);
  });

  it('reports a conflict when both sides changed the same line (no silent overwrite)', async () => {
    // 继续在已合并的树上：真源与投影同时改 a.sh 第一行 → 冲突
    await post2(`/api/versioning/assets/${enc(REF2)}/materialize`, { platform: 'claude-code', confirm: true });
    const projDir = join(root2, 'home', '.local', 'share', 'dev-forge', 'projections', 'scripts', 'triple');
    writeFileSync(join(projDir, 'a.sh'), 'line1-PROJECTION\nline2\n');
    await post2(`/api/versioning/assets/${enc(REF2)}/capture`, { platform: 'claude-code', confirm: true });
    writeFileSync(join(root2, 'devforge', 'assets', 'a.sh'), 'line1-TRUTH\nline2\n');
    execFileSync('git', ['-C', join(root2, 'devforge', 'assets'), '-c', 'user.name=t', '-c', 'user.email=t@l', 'commit', '-qam', 'truth edit 2']);
    await post2(`/api/versioning/assets/${enc(REF2)}/sync-truth`, { confirm: true });

    const r = await post2(`/api/versioning/assets/${enc(REF2)}/adopt-truth`, { platform: 'claude-code', confirm: true });
    expect(r.status).toBe(409);
    expect(r.body.conflict).toBe(true);
    expect(r.body.conflictedFiles).toContain('a.sh');
    // 真源文件未被覆盖（冲突时不落盘）
    expect(readFileSync(join(root2, 'devforge', 'assets', 'a.sh'), 'utf8')).toBe('line1-TRUTH\nline2\n');
  });
});


describe('versioning HTTP: adopt repo-topology guard', () => {
  it('rejects adopt when assets root is not an independent git repo', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ver-guard-'));
    const devforge = join(root, 'devforge');
    mkdirSync(join(devforge, 'assets'), { recursive: true });
    writeFileSync(join(devforge, 'assets', 'a.sh'), 'v1\n');
    writeFileSync(
      join(devforge, 'forge-registry.json'),
      JSON.stringify({ entries: { 'script:g': { kind: 'script', name: 'g', truth_files: ['a.sh'], proj_rel: 'scripts/g', platforms: ['claude-code'], primary_platform: 'claude-code' } } })
    );
    execFileSync('git', ['init', '-q', devforge], { stdio: 'ignore' });
    execFileSync('git', ['-C', devforge, 'add', '-A']);
    execFileSync('git', ['-C', devforge, '-c', 'user.name=t', '-c', 'user.email=t@l', 'commit', '-q', '-m', 'parent seed']);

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
      reconcileAction: async () => ({ status: 'gone' as const, ok: false, output: '' }),
      saveAssetContent: async () => ({ status: 'invalid' as const, ok: false, output: '' }),
      toggleHookRule: async () => ({ status: 'invalid' as const, ok: false, output: '' }),
      storeRecords: () => new Map(),
      projectionLinks: () => [],
      forgeDeps: () => ({ devforgeRoot: devforge, home: join(root, 'home') }),
      versioningDeps: () => ({
        devforgeRoot: devforge,
        home: join(root, 'home'),
        versioningDeps: { treeRoot: join(root, 'home', '.local', 'share', 'dev-forge', 'versioning') },
      }),
    });
    const srv = createServer((req, res) => void handler(req, res));
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const b = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
    const pj = (path: string, body: unknown) =>
      fetch(b + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() }));

    await pj('/api/versioning/assets/script%3Ag/sync-truth', { confirm: true });
    await pj('/api/versioning/assets/script%3Ag/materialize', { platform: 'claude-code', confirm: true });
    const proj = join(root, 'home', '.local', 'share', 'dev-forge', 'projections', 'scripts', 'g');
    writeFileSync(join(proj, 'a.sh'), 'edited\n');
    await pj('/api/versioning/assets/script%3Ag/capture', { platform: 'claude-code', confirm: true });
    const r = await pj('/api/versioning/assets/script%3Ag/adopt-truth', { platform: 'claude-code', confirm: true });

    expect(r.status).toBe(400);
    expect(String(r.body.error)).toContain('不是独立 git 仓');
    const log = execFileSync('git', ['-C', devforge, 'log', '--oneline'], { encoding: 'utf8' });
    expect(log).not.toContain('adopt:');
    srv.close();
    rmSync(root, { recursive: true, force: true });
  });
});

describe('versioning HTTP: list = registry ∪ treeRoot shadow trees', () => {
  it('lists collected assets whose trees live in treeRoot (non-registry) and skips unknown tree dirs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ver-list-'));
    const devforge = join(dir, 'devforge');
    mkdirSync(join(devforge, 'assets'), { recursive: true });
    writeFileSync(join(devforge, 'assets', 'demo.sh'), 'v1\n');
    writeFileSync(
      join(devforge, 'forge-registry.json'),
      JSON.stringify({ entries: { 'script:demo': { kind: 'script', name: 'demo', truth_files: ['demo.sh'], proj_rel: 'scripts/demo', platforms: ['multica'], primary_platform: 'multica' } } })
    );
    const treeRoot = join(dir, 'home', '.local', 'share', 'dev-forge', 'versioning');
    // 影子树的目录名 = sanitize(assetId)：'skill:user-recall' → 'skill_user-recall'
    const { AssetTree } = await import('@forge/versioning');
    const deps = { treeRoot };
    const shadow = AssetTree.open('skill:user-recall', deps);
    shadow.syncTruth([{ treePath: 'SKILL.md', content: 'hi\n' }], 'sync: from store skill:user-recall');
    shadow.commitProjection('claude-code', [{ treePath: 'SKILL.md', content: 'hi\n' }], 'base');
    // 无对应采集资产的孤儿树目录 → 不列
    AssetTree.open('hook:ghost', deps).syncTruth([{ treePath: 'a', content: 'x' }], 'sync');

    const state: RegistryState = {
      assets: [{ id: 'skill:user-recall' } as never],
      relations: [],
      diagnostics: [],
      collectorStatus: [],
      lastCollectedAt: '',
    };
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
      toggleHookRule: async () => ({ status: 'invalid', ok: false, output: '' }),
      storeRecords: () => new Map(),
      projectionLinks: () => [],
      forgeDeps: () => ({ devforgeRoot: devforge, home: join(dir, 'home') }),
      versioningDeps: () => ({ devforgeRoot: devforge, home: join(dir, 'home'), versioningDeps: { treeRoot } }),
    });
    const srv = createServer((req, res) => void handler(req, res));
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const b = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
    const list = (await (await fetch(`${b}/api/versioning/assets`)).json()) as { assets: Array<{ assetId: string; kind: string; declaredPlatforms: string[] }> };
    expect(list.assets.map((a) => a.assetId)).toEqual(['script:demo', 'skill:user-recall']);
    const shadowRow = list.assets.find((a) => a.assetId === 'skill:user-recall')!;
    expect(shadowRow.kind).toBe('skill');
    const ov = (await (await fetch(`${b}/api/versioning/assets/${encodeURIComponent('skill:user-recall')}`)).json()) as {
      shadowOnly: boolean;
      overview: { pointers: Array<{ platform: string; hash: string | null }> };
    };
    expect(ov.shadowOnly).toBe(true);
    expect(ov.overview.pointers.map((p) => p.platform)).toEqual(['claude-code']);
    expect(ov.overview.pointers[0].hash).toBeTruthy();
    srv.close();
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('versioning HTTP: reconcile store-drift anchors onto asset detail', () => {
  it('attaches store-drift items to the asset (drifts) and marks them anchored in /api/reconcile', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ver-drift-'));
    const devforge = join(dir, 'devforge');
    mkdirSync(join(devforge, 'assets'), { recursive: true });
    writeFileSync(join(devforge, 'assets', 'demo.sh'), 'v1\n');
    writeFileSync(
      join(devforge, 'forge-registry.json'),
      JSON.stringify({ entries: { 'script:demo': { kind: 'script', name: 'demo', truth_files: ['demo.sh'], proj_rel: 'scripts/demo', platforms: ['multica'], primary_platform: 'multica' } } })
    );
    const treeRoot = join(dir, 'home', '.local', 'share', 'dev-forge', 'versioning');
    const state: RegistryState = {
      assets: [
        { id: 'script:demo', kind: 'script', name: 'demo', platforms: ['multica'] } as never,
        { id: 'agent:fronti', kind: 'agent', name: 'Fronti', platforms: ['multica'] } as never,
      ],
      relations: [],
      diagnostics: [],
      collectorStatus: [],
      lastCollectedAt: '',
    };
    const driftItem = {
      key: 'store:agent:fronti',
      type: 'store-drift',
      severity: 'warn' as const,
      platform: 'multica',
      name: 'Fronti',
      detail: '库内真源与生产实测分叉（aaaa vs bbbb）',
      diff: ['- old', '+ new'],
      copies: [],
      actions: [],
      relatedKeys: ['drift:multica:fronti'],
    };
    const otherItem = {
      key: 'drift:multica:fronti',
      type: 'content-drift',
      severity: 'warn' as const,
      platform: 'multica',
      name: 'Fronti · instructions',
      detail: '平台 instructions 与物化 workdir CLAUDE.md 不一致',
      copies: [],
      actions: [],
    };
    const handler = createHandler({
      getState: () => state,
      token: null,
      sse: new SSEBus(),
      workspaces: () => [],
      pushAssets: () => undefined,
      platforms: () => [],
      registryEntries: () => [],
      serviceAction: async () => ({ ok: true, output: '' }),
      getReconcileReport: () => ({
        generatedAt: '',
        items: [driftItem, otherItem],
        summary: { missing: 0, undeclared: 0, drift: 1, store: 1, patch: 0, uncovered: 0, total: 2 },
      }),
      reconcileAction: async () => ({ status: 'gone', ok: false, output: '' }),
      saveAssetContent: async () => ({ status: 'invalid', ok: false, output: '' }),
      toggleHookRule: async () => ({ status: 'invalid', ok: false, output: '' }),
      storeRecords: () => new Map(),
      projectionLinks: () => [],
      forgeDeps: () => ({ devforgeRoot: devforge, home: join(dir, 'home') }),
      versioningDeps: () => ({ devforgeRoot: devforge, home: join(dir, 'home'), versioningDeps: { treeRoot } }),
    });
    const srv = createServer((req, res) => void handler(req, res));
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const b = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;

    const list = (await (await fetch(`${b}/api/versioning/assets`)).json()) as { assets: Array<{ assetId: string }> };
    expect(list.assets.map((a) => a.assetId)).toContain('agent:fronti');

    const ov = (await (await fetch(`${b}/api/versioning/assets/${encodeURIComponent('agent:fronti')}`)).json()) as {
      drifts: Array<{ key: string; targets: string[]; diff: string[]; relatedKeys?: string[] }>;
      declaredPlatforms: string[];
      overview: { pointers: Array<{ platform: string; hash: string | null }> };
    };
    expect(ov.drifts.map((d) => d.key)).toEqual(['store:agent:fronti']);
    expect(ov.drifts[0].targets).toEqual(['multica']);
    expect(ov.drifts[0].diff).toEqual(['- old', '+ new']);
    expect(ov.overview.pointers.map((p) => p.platform)).toEqual(['multica']);

    const rc = (await (await fetch(`${b}/api/reconcile`)).json()) as {
      items: Array<{ key: string; anchored: boolean }>;
    };
    expect(rc.items.find((i) => i.key === 'store:agent:fronti')!.anchored).toBe(true);
    expect(rc.items.find((i) => i.key === 'drift:multica:fronti')!.anchored).toBe(false);

    srv.close();
    rmSync(dir, { recursive: true, force: true });
  });
});
