import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { Asset } from '@forge/schema';
import { contentFingerprint, type RegistryState } from '@forge/collectors';
import { createHandler } from './app.js';
import { SSEBus } from './sse.js';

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

const target = mk('skill:recall', 'skill', { payload: { content: 'recall body' } });
const pinMatch = contentFingerprint(target);

const state: RegistryState = {
  assets: [
    target,
    mk('agent:matching', 'agent', {
      payload: { instructions: '# matching', skills: [{ ref: 'skill:recall', pin: pinMatch }] },
    }),
    mk('agent:floating', 'agent', {
      payload: { instructions: '# floating', skills: [{ ref: 'skill:recall' }] },
    }),
    mk('agent:behind', 'agent', {
      payload: { instructions: '# behind', skills: [{ ref: 'skill:recall', pin: 'stale-pin-value' }] },
    }),
    mk('agent:dangling', 'agent', {
      payload: { instructions: '# dangling', skills: [{ ref: 'skill:missing' }] },
    }),
  ],
  relations: [],
  diagnostics: [],
  collectorStatus: [],
  lastCollectedAt: '',
};

let server: Server;
let base = '';

beforeAll(async () => {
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
    forgeDeps: () => ({ devforgeRoot: '/tmp/devforge', home: '/tmp/home' }),
  });
  server = createServer((req, res) => void handler(req, res));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterAll(() => {
  server.close();
});

interface RefIndexEntry {
  from: string;
  to: string;
  pin?: string;
  status: string;
}

describe('GET /api/refs', () => {
  it('derives ref index statuses (pin-match / floating / pin-behind / dangling) and inbound map', async () => {
    const res = await fetch(`${base}/api/refs`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { index: RefIndexEntry[]; inbound: Record<string, string[]> };
    const byFrom = new Map(body.index.map((e) => [e.from, e]));

    expect(byFrom.get('agent:matching')).toMatchObject({ to: 'skill:recall', pin: pinMatch, status: 'pin-match' });
    expect(byFrom.get('agent:floating')).toMatchObject({ to: 'skill:recall', status: 'floating' });
    expect(byFrom.get('agent:floating')).not.toHaveProperty('pin');
    expect(byFrom.get('agent:behind')).toMatchObject({ to: 'skill:recall', pin: 'stale-pin-value', status: 'pin-behind' });
    expect(byFrom.get('agent:dangling')).toMatchObject({ to: 'skill:missing', status: 'dangling' });

    expect(body.inbound['skill:recall']).toEqual(['agent:behind', 'agent:floating', 'agent:matching']);
    expect(body.inbound['skill:missing']).toEqual(['agent:dangling']);
  });
});
