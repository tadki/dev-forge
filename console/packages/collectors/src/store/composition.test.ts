import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  loadCompositionRegistry,
  peelMember,
  resolveComposition,
  projectionDirFor,
  memberFileSet,
  fileUsageIndex,
  isSharedMember,
  declaredPlatforms,
  primaryPlatform,
  type CompositionEntry,
} from './composition.js';

function mkFixture() {
  const root = mkdtempSync(join(tmpdir(), 'composition-'));
  const assets = join(root, 'assets');
  const home = join(root, 'home');
  mkdirSync(join(assets, 'autopilots', 'lib'), { recursive: true });
  mkdirSync(join(home, '.local', 'share', 'dev-forge', 'projections'), { recursive: true });
  writeFileSync(join(assets, 'autopilots', 'main.py'), 'print(1)\n');
  writeFileSync(join(assets, 'autopilots', 'lib', 'helper.py'), 'h=1\n');
  writeFileSync(
    join(root, 'registry.json'),
    JSON.stringify({
      entries: {
        'autopilot:a': {
          kind: 'autopilot',
          truth_files: ['autopilots/main.py', 'autopilots/lib/helper.py'],
          proj_rel: 'autopilots/a',
          strip_prefix: 'autopilots/',
          run: 'python3 {proj}/main.py',
          platforms: ['multica', 'claude-code'],
          primary_platform: 'multica',
        },
        'autopilot:b': {
          kind: 'autopilot',
          truth_files: ['autopilots/lib/helper.py'],
          proj_rel: 'autopilots/b',
        },
        'toolchain:solo': {
          kind: 'toolchain',
          truth_files: ['toolchain/solo.py'],
          proj_rel: 'toolchain/solo',
        },
      },
    })
  );
  return { root, assets, home, registryPath: join(root, 'registry.json') };
}

describe('composition resolver', () => {
  it('loads registry entries; unreadable file → empty map', () => {
    const f = mkFixture();
    try {
      expect(Object.keys(loadCompositionRegistry(f.registryPath))).toEqual(
        expect.arrayContaining(['autopilot:a', 'autopilot:b', 'toolchain:solo'])
      );
      expect(loadCompositionRegistry(join(f.root, 'nope.json'))).toEqual({});
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  it('peelMember: strip_prefix keeps intra-projection hierarchy; otherwise basename', () => {
    const withStrip: CompositionEntry = { strip_prefix: 'autopilots/' };
    const without: CompositionEntry = {};
    expect(peelMember(withStrip, 'autopilots/lib/helper.py')).toBe('lib/helper.py');
    expect(peelMember(without, 'autopilots/main.py')).toBe('main.py');
  });

  it('resolveComposition: members/coords/defaults', () => {
    const f = mkFixture();
    try {
      const reg = loadCompositionRegistry(f.registryPath);
      const c = resolveComposition('autopilot:a', reg['autopilot:a']!, f.assets);
      expect(c.members.map((m) => m.rel)).toEqual(['autopilots/main.py', 'autopilots/lib/helper.py']);
      expect(c.members[1]!.treePath).toBe('lib/helper.py');
      expect(c.members[0]!.abs).toBe(join(f.assets, 'autopilots/main.py'));
      expect(c.primary).toBe('multica');
      expect(c.platforms).toEqual(['multica', 'claude-code']);
      expect(c.run).toBe('python3 {proj}/main.py');
      const solo = resolveComposition('toolchain:solo', reg['toolchain:solo']!, f.assets);
      expect(solo.primary).toBeNull();
      expect(solo.platforms).toEqual([]);
      expect(solo.run).toBeNull();
      expect(declaredPlatforms(solo)).toEqual([]);
      expect(primaryPlatform(solo)).toBeNull();
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  it('projectionDirFor: primary = proj_rel; non-primary = proj_rel@platform（worktreePathFor 同口径）', () => {
    const f = mkFixture();
    try {
      const projRoot = join(f.home, '.local', 'share', 'dev-forge', 'projections');
      expect(projectionDirFor(projRoot, 'autopilots/a', 'multica', 'multica')).toBe(join(projRoot, 'autopilots/a'));
      expect(projectionDirFor(projRoot, 'autopilots/a', 'claude-code', 'multica')).toBe(join(projRoot, 'autopilots/a@claude-code'));
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  it('memberFileSet: returns present members, reports every missing member via onMissing (never silent)', () => {
    const f = mkFixture();
    try {
      const reg = loadCompositionRegistry(f.registryPath);
      const missing: string[] = [];
      const files = memberFileSet(reg['autopilot:a']!, f.assets, { onMissing: (rel) => missing.push(rel) });
      expect(files.map((x) => x.treePath)).toEqual(['main.py', 'lib/helper.py']);
      expect(missing).toEqual([]);

      const gone: string[] = [];
      const partial = memberFileSet({ truth_files: ['autopilots/main.py', 'toolchain/gone.py'] }, f.assets, {
        onMissing: (rel) => gone.push(rel),
      });
      expect(partial.map((x) => x.treePath)).toEqual(['main.py']);
      expect(gone).toEqual(['toolchain/gone.py']);
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  it('fileUsageIndex derives sharing from declarations; isSharedMember reflects count', () => {
    const f = mkFixture();
    try {
      const reg = loadCompositionRegistry(f.registryPath);
      const idx = fileUsageIndex(reg);
      expect(idx.get('autopilots/lib/helper.py')).toEqual(['autopilot:a', 'autopilot:b']);
      expect(idx.get('autopilots/main.py')).toEqual(['autopilot:a']);
      expect(idx.get('toolchain/solo.py')).toEqual(['toolchain:solo']);
      expect(isSharedMember(idx, 'autopilots/lib/helper.py')).toBe(true);
      expect(isSharedMember(idx, 'autopilots/main.py')).toBe(false);
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });
});
