import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { appendDeclaration, confirmDeclare } from './declare.js';
import type { RegistryEntry } from '../store/overlay.js';

function entry(id: string, ids: string[]): RegistryEntry {
  return { id, match: { ids }, file: '/tmp/owned.yaml' };
}

describe('confirmDeclare（assetId 模式：单文件条目 match.ids）', () => {
  const entriesList: RegistryEntry[] = [];

  it('generates a valid, parseable registry entry with truthId and match.ids', () => {
    const r = confirmDeclare({ truthId: 'my-skill' }, { assetId: 'skill:loose-one', kind: 'skill', platforms: ['claude-code'] }, entriesList);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.declaration.id).toBe('my-skill');
    // YAML 片段能被 yaml 解析成单条 entry（不会污染后续条目）
    const parsed = parse(`entries:\n${r.declaration.yaml}`) as { entries: Array<Record<string, unknown>> };
    expect(parsed.entries).toHaveLength(1);
    expect(parsed.entries[0]).toMatchObject({ id: 'my-skill', match: { ids: ['skill:loose-one'] }, platforms: ['claude-code'] });
  });

  it('defaults truthId from the asset id name segment when omitted', () => {
    const r = confirmDeclare({}, { assetId: 'skill:loose-one', kind: 'skill', platforms: ['claude-code'] }, []);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.declaration.id).toBe('loose-one');
  });

  it('rejects an already-taken truthId', () => {
    const r = confirmDeclare({ truthId: 'existing' }, { assetId: 'skill:loose-one' }, [entry('existing', ['x'])]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('已被占用');
  });

  it('rejects an invalid truthId', () => {
    const r = confirmDeclare({ truthId: 'bad id/with space!' }, { assetId: 'skill:loose-one' }, []);
    expect(r.ok).toBe(false);
  });

  it('rejects a target with neither or both of assetId/path', () => {
    expect(confirmDeclare({ truthId: 'x' }, {}, []).ok).toBe(false);
    expect(confirmDeclare({ truthId: 'x' }, { assetId: 'skill:a', path: '/tmp/a' }, []).ok).toBe(false);
  });

  it('keeps kind override and platforms override when given, and omits platforms when empty', () => {
    const r1 = confirmDeclare(
      { truthId: 'k1', kind: 'instruction', platforms: ['multica'], meta: { owner: 'jerry' } },
      { assetId: 'skill:loose-one', kind: 'skill', platforms: ['claude-code'] },
      []
    );
    expect(r1.ok).toBe(true);
    if (r1.ok) expect(r1.declaration.entry).toMatchObject({ kind: 'instruction', platforms: ['multica'], meta: { owner: 'jerry' } });
    const r2 = confirmDeclare({ truthId: 'k2', platforms: [] }, { assetId: 'skill:loose-one', kind: 'skill', platforms: ['claude-code'] }, []);
    expect(r2.ok).toBe(true);
    if (r2.ok) expect('platforms' in r2.declaration.entry).toBe(false);
  });

  it('omits the kind key when confirm.kind matches the target kind (no override)', () => {
    const r = confirmDeclare({ truthId: 'k3', kind: 'skill' }, { assetId: 'skill:loose-one', kind: 'skill', platforms: ['claude-code'] }, []);
    expect(r.ok).toBe(true);
    if (r.ok) expect('kind' in r.declaration.entry).toBe(false);
  });
});

describe('confirmDeclare（path 模式：按文件整领 match.pathPrefix）', () => {
  it('generates a pathPrefix entry claiming the whole file (current and future records)', () => {
    const r = confirmDeclare({ truthId: 'host-file' }, { path: '/home/jerry/.claude/settings.json', platforms: ['claude-code'] }, []);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const parsed = parse(`entries:\n${r.declaration.yaml}`) as { entries: Array<Record<string, unknown>> };
    expect(parsed.entries[0]).toMatchObject({ id: 'host-file', match: { pathPrefix: '/home/jerry/.claude/settings.json' } });
    expect('kind' in parsed.entries[0]).toBe(false);
  });

  it('defaults truthId from the path basename', () => {
    const r = confirmDeclare({}, { path: '/home/jerry/.claude/settings.json' }, []);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.declaration.id).toBe('settings.json');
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
