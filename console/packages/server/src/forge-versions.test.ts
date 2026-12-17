import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHandler } from './app.js';
import { SSEBus } from './sse.js';
import { forgeVersions } from './forge-refs.js';
import type { RegistryState } from '@forge/collectors';

const REF = 'script:demo';
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

let root = '';
let server: Server;
let base = '';
const bareRepo = () => join(root, 'home', '.local', 'share', 'dev-forge', 'projection-git', 'script--demo.git');

function commitToLine(content: string, msg: string): string {
  const gdir = bareRepo();
  const wt = mkdtempSync(join(root, 'wt-'));
  writeFileSync(join(wt, 'demo.sh'), content);
  const env = { ...process.env, GIT_DIR: gdir, GIT_WORK_TREE: wt };
  execFileSync('git', ['add', '-A'], { env });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@l', 'commit', '-q', '-m', msg], { env });
  rmSync(wt, { recursive: true, force: true });
  return execFileSync('git', ['rev-parse', 'HEAD'], { env, encoding: 'utf8' }).trim();
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'forge-versions-'));
  mkdirSync(join(root, 'devforge', 'assets'), { recursive: true });
  mkdirSync(join(root, 'home'), { recursive: true });
  writeFileSync(join(root, 'devforge', 'assets', 'demo.sh'), 'echo v1\n');
  writeFileSync(
    join(root, 'devforge', 'forge-registry.json'),
    JSON.stringify({ entries: { [REF]: { kind: 'script', name: 'demo', truth_files: ['demo.sh'], proj_rel: 'scripts/demo', run: 'bash {proj}/demo.sh' } } })
  );
  execFileSync('git', ['init', '-q', '--bare', bareRepo()]);
  commitToLine('echo v1\n', 'sync: from truth (aaaa)');
  commitToLine('echo v2\n', 'set: external write (bbbb)');
  commitToLine('echo v3\n', 'adopt: from projection');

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
    forgeDeps: () => ({ devforgeRoot: join(root, 'devforge'), home: join(root, 'home') }),
  });
  server = createServer((req, res) => void handler(req, res));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterAll(() => {
  server.close();
  rmSync(root, { recursive: true, force: true });
});

describe('GET /api/forge/assets/:ref/versions', () => {
  it('lists projection-line commits newest-first with per-version content sha256', async () => {
    const res = await fetch(`${base}/api/forge/assets/${encodeURIComponent(REF)}/versions`);
    const body = (await res.json()) as { ref: string; versions: Array<{ hash: string; date: string; subject: string; sha256: string }> };

    expect(res.status).toBe(200);
    expect(body.ref).toBe(REF);
    expect(body.versions).toHaveLength(3);
    expect(body.versions.map((v) => v.subject)).toEqual(['adopt: from projection', 'set: external write (bbbb)', 'sync: from truth (aaaa)']);
    expect(body.versions.map((v) => v.sha256)).toEqual([sha('echo v3\n'), sha('echo v2\n'), sha('echo v1\n')]);
    expect(body.versions[0].hash).toMatch(/^[0-9a-f]{40}$/);
    expect(body.versions[0].date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('honours limit and clamps bad values to the default', async () => {
    const two = await fetch(`${base}/api/forge/assets/${encodeURIComponent(REF)}/versions?limit=2`);
    expect(((await two.json()) as { versions: unknown[] }).versions).toHaveLength(2);

    const bogus = await fetch(`${base}/api/forge/assets/${encodeURIComponent(REF)}/versions?limit=abc`);
    expect(((await bogus.json()) as { versions: unknown[] }).versions).toHaveLength(3);
  });

  it('returns an empty list when the ref has no projection-line history', () => {
    const deps = { devforgeRoot: join(root, 'devforge'), home: join(root, 'home') };
    const versions = forgeVersions('script:unregistered', deps);
    expect(versions).toEqual([]);
  });

  it('rejects an unknown ref with 404', async () => {
    const res = await fetch(`${base}/api/forge/assets/script%3Aghost/versions`);
    expect(res.status).toBe(404);
  });

  it('version hash from /versions is readable through the existing history?content= endpoint', async () => {
    const list = (await (await fetch(`${base}/api/forge/assets/${encodeURIComponent(REF)}/versions`)).json()) as {
      versions: Array<{ hash: string }>;
    };
    const oldest = list.versions[list.versions.length - 1].hash;
    const res = await fetch(`${base}/api/forge/assets/${encodeURIComponent(REF)}/history?content=${oldest}`);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { content: string }).content).toBe('echo v1\n');
  });
});
