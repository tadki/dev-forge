import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import type { Asset } from '@forge/schema';
import { appendDeclaration, buildIntakeCandidates, confirmIntake } from './intake.js';
import type { RegistryEntry } from '../store/overlay.js';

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
    source: { collector: 'test', path: `/tmp/${id}`, sha256: 'abc123' },
    payload: {},
    ...over,
  };
}

function entry(id: string, ids: string[]): RegistryEntry {
  return { id, match: { ids }, file: '/tmp/owned.yaml' };
}

describe('buildIntakeCandidates', () => {
  it('collects first-party truth-kind assets that no registry entry matches', () => {
    const assets = [
      mk('skill:loose-one', 'skill'),
      mk('agent:loose-two', 'agent', { platforms: ['multica'] }),
    ];
    const c = buildIntakeCandidates(assets, []);
    expect(c.map((x) => x.key)).toEqual(['agent:loose-two', 'skill:loose-one']);
    expect(c[0]).toMatchObject({ kind: 'agent', platforms: ['multica'], sha256: 'abc123', sourcePath: '/tmp/agent:loose-two' });
    expect(c[1].reason).toContain('undeclared');
  });

  it('excludes assets already matched by a registry entry (any entry, even meta-only)', () => {
    const assets = [mk('skill:covered', 'skill'), mk('skill:free', 'skill')];
    const c = buildIntakeCandidates(assets, [entry('some-owned', ['skill:covered'])]);
    expect(c.map((x) => x.key)).toEqual(['skill:free']);
  });

  it('excludes third-party, observational kinds and assets without platform ownership', () => {
    const assets = [
      mk('skill:third-party', 'skill', { provenance: 'third-party' }),
      mk('custom:toolchain-latest', 'custom'),
      mk('project:kol', 'project'),
      mk('service:systemd-foo', 'service', { platforms: [] }),
      mk('adapter:a', 'adapter', { platforms: [], source: { collector: 't', path: '/tmp/a', platform: 'none' } }),
      mk('registry:unmatched-zzz', 'custom'),
      mk('env:claude-global-settings', 'env'),
      mk('skill:eligible', 'skill'),
    ];
    const c = buildIntakeCandidates(assets, []);
    expect(c.map((x) => x.key)).toEqual(['skill:eligible']);
  });

  it('labels declared-but-uncovered assets differently from undeclared ones', () => {
    const a = mk('skill:odd', 'skill', { payload: { registry: { declared: true } } });
    const c = buildIntakeCandidates([a], []);
    expect(c[0].reason).toContain('declared');
    expect(c[0].reason).not.toContain('undeclared');
  });
});

describe('confirmIntake', () => {
  const assets = [mk('skill:loose-one', 'skill')];
  const cand = buildIntakeCandidates(assets, [])[0];

  it('generates a valid, parseable registry entry with truthId and match.ids', () => {
    const r = confirmIntake({ key: cand.key, truthId: 'my-skill' }, cand, assets, []);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.declaration.id).toBe('my-skill');
    // YAML 片段能被 yaml 解析成单条 entry（不会污染后续条目）
    const parsed = parse(`entries:\n${r.declaration.yaml}`) as { entries: Array<Record<string, unknown>> };
    expect(parsed.entries).toHaveLength(1);
    expect(parsed.entries[0]).toMatchObject({ id: 'my-skill', match: { ids: ['skill:loose-one'] }, platforms: ['claude-code'] });
  });

  it('defaults truthId from the asset name when omitted', () => {
    const r = confirmIntake({ key: cand.key } as never, cand, assets, []);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.declaration.id).toBe('loose-one');
  });

  it('rejects an already-taken truthId', () => {
    const r = confirmIntake({ key: cand.key, truthId: 'existing' }, cand, assets, [entry('existing', ['x'])]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('已被占用');
  });

  it('rejects an invalid truthId', () => {
    const r = confirmIntake({ key: cand.key, truthId: 'bad id/with space!' }, cand, assets, []);
    expect(r.ok).toBe(false);
  });

  it('rejects a candidate that is gone from the current collection', () => {
    const r = confirmIntake({ key: 'skill:ghost', truthId: 'ghost' }, { ...cand, key: 'skill:ghost', assetId: 'skill:ghost' }, assets, []);
    expect(r.ok).toBe(false);
  });

  it('keeps kind override and platforms override when given, and omits platforms when empty', () => {
    const r1 = confirmIntake({ key: cand.key, truthId: 'k1', kind: 'instruction', platforms: ['multica'], meta: { owner: 'jerry' } }, cand, assets, []);
    expect(r1.ok).toBe(true);
    if (r1.ok) expect(r1.declaration.entry).toMatchObject({ kind: 'instruction', platforms: ['multica'], meta: { owner: 'jerry' } });
    const r2 = confirmIntake({ key: cand.key, truthId: 'k2', platforms: [] }, cand, assets, []);
    expect(r2.ok).toBe(true);
    if (r2.ok) expect('platforms' in r2.declaration.entry).toBe(false);
  });
});

describe('appendDeclaration', () => {
  it('appends a declaration fragment to an entries-style registry file', () => {
    const base = 'entries:\n  - id: x\n    match: { ids: [a] }\n';
    const r = appendDeclaration(base, '  - id: y\n    match: { ids: [b] }\n');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const parsed = parse(r.text) as { entries: Array<{ id: string }> };
    expect(parsed.entries.map((e) => e.id)).toEqual(['x', 'y']);
  });

  it('adds a trailing newline if the file lacks one', () => {
    const r = appendDeclaration('entries:\n  - id: x\n    match: { ids: [a] }', '  - id: y\n    match: { ids: [b] }\n');
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.text).toContain('a] }\n  - id: y');
  });

  it('refuses files without a top-level entries list', () => {
    const r = appendDeclaration('not: a registry\n', '  - id: y\n');
    expect(r.ok).toBe(false);
  });
});
