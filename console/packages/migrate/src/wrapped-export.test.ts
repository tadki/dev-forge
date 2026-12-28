import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { wrappedFiles } from '@forge/collectors';
import type { Asset } from '@forge/schema';
import { exportWrapped } from './wrapped-export.js';

const roots: string[] = [];

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'wrapped-export-'));
  roots.push(root);
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function makeAsset(id: string, kind: string, payload: Record<string, unknown>, over: Partial<Asset> = {}): Asset {
  return {
    id,
    kind,
    name: id.slice(id.indexOf(':') + 1),
    summary: '',
    attach: { level: 'user' },
    enforcement: 'advisory',
    platforms: ['multica', 'claude-code'],
    tags: [],
    enabled: true,
    source: { type: 'platform', path: `platform://${id}`, sha256: '0'.repeat(64) },
    payload,
    ...over,
  } as Asset;
}

function putRecord(storeDir: string, fileName: string, asset: Asset): void {
  mkdirSync(storeDir, { recursive: true });
  const record = { id: asset.id, kind: asset.kind, name: asset.name, asset };
  writeFileSync(join(storeDir, fileName), JSON.stringify(record, null, 2));
}

function setup(): { storeDir: string; assetsRoot: string; registryPath: string } {
  const root = tempRoot();
  return {
    storeDir: join(root, 'store'),
    assetsRoot: join(root, 'assets'),
    registryPath: join(root, 'forge-registry.json'),
  };
}

function readJson(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
}

describe('exportWrapped', () => {
  it('selects only declared assets with a mapped kind, skipping bak files and directories', async () => {
    const { storeDir, assetsRoot, registryPath } = setup();
    writeFileSync(registryPath, JSON.stringify({ entries: {} }, null, 2) + '\n');
    putRecord(storeDir, 'agent_atlas-11111111.json', makeAsset('agent:atlas', 'agent', {
      instructions: 'be helpful',
      registry: { declared: true },
    }));
    putRecord(storeDir, 'agent_ghost-22222222.json', makeAsset('agent:ghost', 'agent', {
      instructions: 'not declared',
      registry: { declared: false },
    }));
    putRecord(storeDir, 'instruction_claude-33333333.json', makeAsset('instruction:claude', 'instruction', {
      content: 'memory',
      registry: { declared: true },
    }));
    putRecord(storeDir, 'agent_atlas-11111111.forge-bak.json', makeAsset('agent:atlas', 'agent', {
      instructions: 'bak',
      registry: { declared: true },
    }));
    mkdirSync(join(storeDir, 'sub'), { recursive: true });
    writeFileSync(
      join(storeDir, 'sub', 'agent_nested-44444444.json'),
      JSON.stringify({ id: 'agent:nested', kind: 'agent', asset: makeAsset('agent:nested', 'agent', { instructions: 'nested', registry: { declared: true } }) })
    );

    const report = await exportWrapped({ storeDir, assetsRoot, registryPath });

    expect(report.written).toEqual(['agents/atlas/agent.md', 'agents/atlas/agent.json']);
    expect(report.unchanged).toEqual([]);
    expect(report.entriesAdded).toEqual(['agent:atlas']);
    expect(existsSync(join(assetsRoot, 'agents', 'ghost'))).toBe(false);
    expect(existsSync(join(assetsRoot, 'agents', 'nested'))).toBe(false);
    expect(existsSync(join(assetsRoot, 'instructions'))).toBe(false);
  });

  it('writes all four wrapped kinds at their directories with wrappedFiles content', async () => {
    const { storeDir, assetsRoot, registryPath } = setup();
    writeFileSync(registryPath, JSON.stringify({ entries: {} }, null, 2) + '\n');
    const agent = makeAsset('agent:atlas', 'agent', {
      instructions: '# Atlas',
      description: 'helper',
      model: 'sonnet',
      registry: { declared: true },
    });
    const skill = makeAsset('skill:review', 'skill', {
      content: '# Skill',
      command: '/review',
      registry: { declared: true },
    });
    const registration = makeAsset('autopilot-registration:sweep', 'autopilot-registration', {
      platformId: 'plat-1',
      description: 'daily sweep',
      triggers: [{ id: 't2', cron_expression: '0 2 * * *' }, { id: 't1', cron_expression: '0 1 * * *' }],
      registry: { declared: true },
    }, { name: 'sweep' });
    const endpoint = makeAsset('mcp-endpoint:multica-atlas-blender', 'mcp-endpoint', {
      transport: 'stdio',
      command: 'npx',
      args: ['blender-mcp'],
      registry: { declared: true },
    });
    putRecord(storeDir, 'agent_atlas-11111111.json', agent);
    putRecord(storeDir, 'skill_review-22222222.json', skill);
    putRecord(storeDir, 'autopilot_sweep-33333333.json', registration);
    putRecord(storeDir, 'mcp_blender-44444444.json', endpoint);

    const report = await exportWrapped({ storeDir, assetsRoot, registryPath });

    const expectations: Array<[Asset, string[]]> = [
      [agent, ['agents/atlas/agent.md', 'agents/atlas/agent.json']],
      [skill, ['skills/review/SKILL.md', 'skills/review/skill.json']],
      [registration, ['registrations/sweep/registration.json']],
      [endpoint, ['endpoints/multica-atlas-blender/endpoint.json']],
    ];
    for (const [asset, paths] of expectations) {
      const files = wrappedFiles(asset);
      expect(files.map((f) => f.treePath)).toEqual(paths.map((p) => p.slice(p.lastIndexOf('/') + 1)));
      for (const file of files) {
        const full = paths.find((p) => p.endsWith(`/${file.treePath}`))!;
        expect(readFileSync(join(assetsRoot, full), 'utf8')).toBe(file.content);
      }
    }
    expect(report.written).toEqual(expect.arrayContaining(expectations.flatMap(([, paths]) => paths)));
    expect(report.entriesAdded.sort()).toEqual(
      ['agent:atlas', 'autopilot-registration:sweep', 'mcp-endpoint:multica-atlas-blender', 'skill:review'].sort()
    );
  });

  it('adds registry entries with kind, name, truth_files and optional platforms, without proj_rel', async () => {
    const { storeDir, assetsRoot, registryPath } = setup();
    writeFileSync(registryPath, JSON.stringify({ _comment: 'keep me', entries: {} }, null, 2) + '\n');
    putRecord(storeDir, 'agent_atlas-11111111.json', makeAsset('agent:atlas', 'agent', {
      instructions: 'hi',
      registry: { declared: true },
    }, { name: 'Atlas Agent', platforms: ['multica', 'claude-code'] }));
    putRecord(storeDir, 'mcp_blender-22222222.json', makeAsset('mcp-endpoint:multica-atlas-blender', 'mcp-endpoint', {
      transport: 'http',
      url: 'http://***',
      registry: { declared: true },
    }, { name: 'Blender MCP', platforms: [] }));

    await exportWrapped({ storeDir, assetsRoot, registryPath });

    const raw = readFileSync(registryPath, 'utf8');
    expect(raw.endsWith('\n')).toBe(true);
    expect(raw).toBe(JSON.stringify(JSON.parse(raw), null, 2) + '\n');
    const reg = readJson(registryPath) as { _comment: string; entries: Record<string, Record<string, unknown>> };
    expect(reg._comment).toBe('keep me');
    expect(reg.entries['agent:atlas']).toEqual({
      kind: 'agent',
      name: 'Atlas Agent',
      truth_files: ['agents/atlas/agent.md', 'agents/atlas/agent.json'],
      platforms: ['multica', 'claude-code'],
    });
    expect(reg.entries['mcp-endpoint:multica-atlas-blender']).toEqual({
      kind: 'mcp-endpoint',
      name: 'Blender MCP',
      truth_files: ['endpoints/multica-atlas-blender/endpoint.json'],
    });
    expect(reg.entries['agent:atlas']).not.toHaveProperty('proj_rel');
    expect(reg.entries['mcp-endpoint:multica-atlas-blender']).not.toHaveProperty('platforms');
  });

  it('is idempotent on a second run and rewrites only changed files', async () => {
    const { storeDir, assetsRoot, registryPath } = setup();
    writeFileSync(registryPath, JSON.stringify({ entries: {} }, null, 2) + '\n');
    putRecord(storeDir, 'agent_atlas-11111111.json', makeAsset('agent:atlas', 'agent', {
      instructions: 'v1',
      registry: { declared: true },
    }));
    putRecord(storeDir, 'mcp_ep-22222222.json', makeAsset('mcp-endpoint:ep', 'mcp-endpoint', {
      transport: 'stdio',
      registry: { declared: true },
    }));

    const first = await exportWrapped({ storeDir, assetsRoot, registryPath });
    expect(first.written).toHaveLength(3);
    expect(first.entriesAdded).toHaveLength(2);
    const regAfterFirst = readFileSync(registryPath, 'utf8');
    const mdAfterFirst = readFileSync(join(assetsRoot, 'agents/atlas/agent.md'), 'utf8');
    const jsonAfterFirst = readFileSync(join(assetsRoot, 'agents/atlas/agent.json'), 'utf8');

    const second = await exportWrapped({ storeDir, assetsRoot, registryPath });
    expect(second.written).toEqual([]);
    expect(second.unchanged.sort()).toEqual([
      'agents/atlas/agent.json',
      'agents/atlas/agent.md',
      'endpoints/ep/endpoint.json',
    ].sort());
    expect(second.entriesAdded).toEqual([]);
    expect(second.entriesSkipped.sort()).toEqual(['agent:atlas', 'mcp-endpoint:ep']);
    expect(second.conflicts).toEqual([]);
    expect(readFileSync(registryPath, 'utf8')).toBe(regAfterFirst);
    expect(readFileSync(join(assetsRoot, 'agents/atlas/agent.md'), 'utf8')).toBe(mdAfterFirst);
    expect(readFileSync(join(assetsRoot, 'agents/atlas/agent.json'), 'utf8')).toBe(jsonAfterFirst);

    // 内容变化只重写变化文件
    putRecord(storeDir, 'agent_atlas-11111111.json', makeAsset('agent:atlas', 'agent', {
      instructions: 'v2',
      registry: { declared: true },
    }));
    const third = await exportWrapped({ storeDir, assetsRoot, registryPath });
    expect(third.written.sort()).toEqual(['agents/atlas/agent.json', 'agents/atlas/agent.md'].sort());
    expect(third.unchanged).toEqual(['endpoints/ep/endpoint.json']);
    expect(readFileSync(join(assetsRoot, 'agents/atlas/agent.md'), 'utf8')).toBe('v2');
  });

  it('dryRun reports planned actions without writing files or registry', async () => {
    const { storeDir, assetsRoot, registryPath } = setup();
    const originalRegistry = JSON.stringify({ entries: {} }, null, 2) + '\n';
    writeFileSync(registryPath, originalRegistry);
    putRecord(storeDir, 'agent_atlas-11111111.json', makeAsset('agent:atlas', 'agent', {
      instructions: 'hello',
      registry: { declared: true },
    }));

    const report = await exportWrapped({ storeDir, assetsRoot, registryPath, dryRun: true });

    expect(report.written).toEqual(['agents/atlas/agent.md', 'agents/atlas/agent.json']);
    expect(report.entriesAdded).toEqual(['agent:atlas']);
    expect(report.entriesSkipped).toEqual([]);
    expect(report.conflicts).toEqual([]);
    expect(existsSync(assetsRoot)).toBe(false);
    expect(readFileSync(registryPath, 'utf8')).toBe(originalRegistry);
  });

  it('reports registry conflicts without overwriting existing entries', async () => {
    const { storeDir, assetsRoot, registryPath } = setup();
    const existingEntry = {
      kind: 'agent',
      name: 'Legacy Atlas',
      truth_files: ['agents/legacy/agent.md'],
      proj_rel: 'legacy/atlas',
    };
    writeFileSync(
      registryPath,
      JSON.stringify({ entries: { 'agent:atlas': existingEntry } }, null, 2) + '\n'
    );
    putRecord(storeDir, 'agent_atlas-11111111.json', makeAsset('agent:atlas', 'agent', {
      instructions: 'hello',
      registry: { declared: true },
    }));
    putRecord(storeDir, 'skill_review-22222222.json', makeAsset('skill:review', 'skill', {
      content: 'body',
      registry: { declared: true },
    }, { name: 'Review Skill' }));

    const report = await exportWrapped({ storeDir, assetsRoot, registryPath });

    expect(report.conflicts).toEqual(['agent:atlas']);
    expect(report.entriesSkipped).toEqual([]);
    expect(report.entriesAdded).toEqual(['skill:review']);
    const reg = readJson(registryPath) as { entries: Record<string, unknown> };
    expect(reg.entries['agent:atlas']).toEqual(existingEntry);
    expect(reg.entries['skill:review']).toEqual({
      kind: 'skill',
      name: 'Review Skill',
      truth_files: ['skills/review/SKILL.md', 'skills/review/skill.json'],
      platforms: ['multica', 'claude-code'],
    });
    // 包装文件仍按 store 内容写出
    expect(readFileSync(join(assetsRoot, 'agents/atlas/agent.md'), 'utf8')).toBe('hello');
  });
});
