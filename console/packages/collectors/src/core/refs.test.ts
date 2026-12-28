import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Asset, Collection } from '@forge/schema';
import { contentFingerprint } from './store-content.js';
import {
  REF_SLOTS,
  checkRegistryRefs,
  deriveRefRelations,
  refsOfAsset,
  refsOfWrappedContent,
  resolveRef,
} from './refs.js';
import { mergeCollections } from '../store/registry.js';

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'refs-test-'));
  roots.push(root);
  return root;
}

const base = {
  summary: '',
  attach: { level: 'user' as const },
  enforcement: 'derived' as const,
  platforms: ['multica'],
  tags: [],
  enabled: true,
};

function mk(kind: Asset['kind'], name: string, payload: Record<string, unknown>): Asset {
  return {
    ...base,
    id: `${kind}:${name}`,
    kind,
    name,
    source: { collector: 't', path: `/x/${kind}/${name}` },
    payload,
  } as Asset;
}

function putFile(root: string, relPath: string, content: string): void {
  const full = join(root, ...relPath.split('/'));
  mkdirSync(join(full, '..'), { recursive: true });
  writeFileSync(full, content);
}

describe('REF_SLOTS 槽位表', () => {
  it('agent 声明 skills[] 与 mcp.*，新 kind 未登记时为空', () => {
    expect(REF_SLOTS['agent']).toEqual(['skills[]', 'mcp.*']);
    expect(REF_SLOTS['skill'] ?? []).toEqual([]);
    expect(REF_SLOTS['mcp-endpoint'] ?? []).toEqual([]);
  });
});

describe('refsOfAsset 抽槽', () => {
  it('抽取 skills[] 与 mcp.* 中的合法 RefNode，普通配置对象不误判', () => {
    const agent = mk('agent', 'a', {
      skills: [
        { name: 'doc-edit', enabled: true },
        { ref: 'skill:b' },
        { ref: 'skill:a', pin: 'p' },
      ],
      mcp: {
        blender: { ref: 'mcp-endpoint:blender' },
        plain: { command: 'node', args: ['x.js'] },
        nested: { env: { ref: 'skill:nested' } },
      },
    });
    expect(refsOfAsset(agent)).toEqual([
      { ref: 'skill:b' },
      { ref: 'skill:a', pin: 'p' },
      { ref: 'mcp-endpoint:blender' },
    ]);
  });

  it('非法 ref 节点不被当引用（带顶层 ref 键但不过 refNodeSchema）', () => {
    const agent = mk('agent', 'a', {
      skills: [
        { ref: 'bad' },
        { ref: 'Skill:Upper' },
        { ref: 'skill:ok', pin: 123 },
        { ref: 'skill:good' },
      ],
      mcp: {
        broken: { ref: 'oops' },
        good: { ref: 'mcp-endpoint:e' },
      },
    });
    expect(refsOfAsset(agent)).toEqual([{ ref: 'skill:good' }, { ref: 'mcp-endpoint:e' }]);
  });

  it('kind 无槽位（如 skill）返回空，即使内容含 ref 形状对象', () => {
    const skill = mk('skill', 's', { content: 'x', skills: [{ ref: 'skill:s' }], mcp: { a: { ref: 'mcp-endpoint:e' } } });
    expect(refsOfAsset(skill)).toEqual([]);
  });

  it('refsOfWrappedContent 与 refsOfAsset 同一抽槽口径', () => {
    const json = JSON.stringify({
      skills: [{ ref: 'skill:x' }],
      mcp: { e: { ref: 'mcp-endpoint:e', pin: 'abc' } },
    });
    expect(refsOfWrappedContent('agent', json)).toEqual([
      { ref: 'skill:x' },
      { ref: 'mcp-endpoint:e', pin: 'abc' },
    ]);
    expect(refsOfWrappedContent('skill', json)).toEqual([]);
  });
});

describe('resolveRef', () => {
  const target = mk('skill', 's', { content: 'body' });
  const fp = contentFingerprint(target);
  const byId = new Map<string, Asset>([[target.id, target]]);

  it('目标缺失 → dangling', () => {
    expect(resolveRef({ ref: 'skill:missing' }, byId)).toEqual({ status: 'dangling', targetId: 'skill:missing' });
  });

  it('无 pin → floating', () => {
    expect(resolveRef({ ref: 'skill:s' }, byId)).toEqual({ status: 'floating', targetId: 'skill:s' });
  });

  it('pin 等于目标内容指纹 → pin-match', () => {
    expect(resolveRef({ ref: 'skill:s', pin: fp }, byId)).toEqual({ status: 'pin-match', targetId: 'skill:s' });
  });

  it('pin 与目标内容指纹不符 → pin-behind', () => {
    expect(resolveRef({ ref: 'skill:s', pin: '0'.repeat(64) }, byId)).toEqual({
      status: 'pin-behind',
      targetId: 'skill:s',
    });
  });
});

describe('deriveRefRelations', () => {
  it('为有引用的资产产出 references 边，去重并剔除自引用', () => {
    const agent = mk('agent', 'a', {
      skills: [{ ref: 'skill:s' }, { ref: 'skill:s' }, { ref: 'agent:a' }],
      mcp: { e: { ref: 'mcp-endpoint:e' } },
    });
    const other = mk('agent', 'b', { skills: [{ name: 'doc-edit' }] });
    const skill = mk('skill', 's', { content: 'body' });
    expect(deriveRefRelations([agent, other, skill])).toEqual([
      { from: 'agent:a', to: 'skill:s', type: 'references' },
      { from: 'agent:a', to: 'mcp-endpoint:e', type: 'references' },
    ]);
  });
});

describe('mergeCollections 并入派生引用 relations', () => {
  it('保留既有 relations 并去重并入派生 edges', () => {
    const agent = mk('agent', 'a', {
      skills: [{ ref: 'skill:s' }, { ref: 'skill:s' }],
      mcp: { e: { ref: 'mcp-endpoint:e' } },
    });
    const collection: Collection = {
      collector: 'test',
      collectedAt: '2026-12-28T00:00:00Z',
      assets: [agent],
      relations: [
        { from: 'agent:a', to: 'skill:s', type: 'references' },
        { from: 'project:p', to: 'service:s', type: 'references' },
      ],
      diagnostics: [],
    };
    const merged = mergeCollections([collection]);
    expect(merged.relations).toEqual([
      { from: 'agent:a', to: 'skill:s', type: 'references' },
      { from: 'project:p', to: 'service:s', type: 'references' },
      { from: 'agent:a', to: 'mcp-endpoint:e', type: 'references' },
    ]);
  });
});

describe('checkRegistryRefs', () => {
  it('内容引用全部声明且目标存在、kind 匹配 → 通过', () => {
    const root = tempRoot();
    putFile(
      root,
      'agents/a/agent.json',
      JSON.stringify({
        skills: [{ ref: 'skill:s' }],
        mcp: { blender: { ref: 'mcp-endpoint:e' } },
      })
    );
    putFile(root, 'agents/a/agent.md', '# A');
    putFile(root, 'skills/s/skill.json', '{}');
    putFile(root, 'endpoints/e/endpoint.json', '{}');
    const fails = checkRegistryRefs(
      {
        'agent:a': {
          kind: 'agent',
          truth_files: ['agents/a/agent.md', 'agents/a/agent.json'],
          refs: ['skill:s', 'mcp-endpoint:e'],
        },
        'skill:s': { kind: 'skill', truth_files: ['skills/s/skill.json'] },
        'mcp-endpoint:e': { kind: 'mcp-endpoint', truth_files: ['endpoints/e/endpoint.json'] },
      },
      root
    );
    expect(fails).toEqual([]);
  });

  it('内容引用未声明进 entry.refs → FAIL 列出缺失 ref', () => {
    const root = tempRoot();
    putFile(
      root,
      'agents/a/agent.json',
      JSON.stringify({ skills: [{ ref: 'skill:s' }, { ref: 'skill:t' }] })
    );
    putFile(root, 'skills/s/skill.json', '{}');
    putFile(root, 'skills/t/skill.json', '{}');
    const fails = checkRegistryRefs(
      {
        'agent:a': {
          kind: 'agent',
          truth_files: ['agents/a/agent.json'],
          refs: ['skill:s'],
        },
        'skill:s': { kind: 'skill', truth_files: ['skills/s/skill.json'] },
        'skill:t': { kind: 'skill', truth_files: ['skills/t/skill.json'] },
      },
      root
    );
    expect(fails).toHaveLength(1);
    expect(fails[0]).toContain('agent:a');
    expect(fails[0]).toContain('skill:t');
    expect(fails[0]).not.toContain('skill:s');
  });

  it('refs 缺省视为空集 → 有内容引用则 FAIL', () => {
    const root = tempRoot();
    putFile(root, 'agents/a/agent.json', JSON.stringify({ skills: [{ ref: 'skill:s' }] }));
    putFile(root, 'skills/s/skill.json', '{}');
    const fails = checkRegistryRefs(
      {
        'agent:a': { kind: 'agent', truth_files: ['agents/a/agent.json'] },
        'skill:s': { kind: 'skill', truth_files: ['skills/s/skill.json'] },
      },
      root
    );
    expect(fails).toHaveLength(1);
    expect(fails[0]).toContain('skill:s');
  });

  it('refs 目标在 entries 中不存在 → FAIL', () => {
    const root = tempRoot();
    putFile(root, 'agents/a/agent.json', JSON.stringify({ skills: [{ ref: 'skill:ghost' }] }));
    const fails = checkRegistryRefs(
      {
        'agent:a': {
          kind: 'agent',
          truth_files: ['agents/a/agent.json'],
          refs: ['skill:ghost'],
        },
      },
      root
    );
    expect(fails).toHaveLength(1);
    expect(fails[0]).toContain('skill:ghost');
    expect(fails[0]).toMatch(/not found|不存在/);
  });

  it('refs 目标 kind 与 ref 前缀不匹配 → FAIL', () => {
    const root = tempRoot();
    putFile(root, 'agents/a/agent.json', JSON.stringify({ skills: [{ ref: 'skill:s' }] }));
    const fails = checkRegistryRefs(
      {
        'agent:a': {
          kind: 'agent',
          truth_files: ['agents/a/agent.json'],
          refs: ['skill:s'],
        },
        'skill:s': { kind: 'mcp-endpoint', truth_files: [] },
      },
      root
    );
    expect(fails).toHaveLength(1);
    expect(fails[0]).toContain('skill:s');
    expect(fails[0]).toMatch(/kind/i);
  });

  it('truth_files 包装 JSON 无法读或解析 → FAIL', () => {
    const root = tempRoot();
    putFile(root, 'agents/bad/agent.json', '{not-json');
    const fails = checkRegistryRefs(
      {
        'agent:missing': { kind: 'agent', truth_files: ['agents/missing/agent.json'] },
        'agent:bad': { kind: 'agent', truth_files: ['agents/bad/agent.json'] },
      },
      root
    );
    expect(fails.some((f) => f.includes('agent:missing') && f.includes('agents/missing/agent.json'))).toBe(true);
    expect(fails.some((f) => f.includes('agent:bad') && f.includes('agents/bad/agent.json'))).toBe(true);
    expect(fails).toHaveLength(2);
  });

  it('无引用无 refs 的 entry 通过（含无槽位 kind 与非 json truth_files）', () => {
    const root = tempRoot();
    putFile(root, 'skills/s/skill.json', JSON.stringify({ content: 'x', skills: [{ ref: 'skill:s' }] }));
    putFile(root, 'agents/m/agent.json', JSON.stringify({ instructions: 'hi', skills: [{ name: 'doc-edit' }] }));
    const fails = checkRegistryRefs(
      {
        'skill:s': { kind: 'skill', truth_files: ['skills/s/skill.json'] },
        'agent:m': { kind: 'agent', truth_files: ['agents/m/agent.json'] },
        'hook:one': { kind: 'adapter', truth_files: ['adapters/one.sh'] },
      },
      root
    );
    expect(fails).toEqual([]);
  });

  it('包装 JSON truth 文件 schema 校验：坏 ref 节点 → FAIL（列出问题路径/信息）', () => {
    const root = tempRoot();
    putFile(root, 'agents/a/agent.json', JSON.stringify({ skills: [{ ref: 'BAD REF' }] }));
    const fails = checkRegistryRefs(
      {
        'agent:a': { kind: 'agent', truth_files: ['agents/a/agent.json'] },
      },
      root
    );
    expect(fails).toHaveLength(1);
    expect(fails[0]).toContain('agent:a');
    expect(fails[0]).toContain('agent.json');
    expect(fails[0]).toMatch(/schema/i);
    expect(fails[0]).toContain('skills');
  });

  it('entry.refs 含自身 id → FAIL（自引用）', () => {
    const root = tempRoot();
    putFile(root, 'agents/a/agent.json', '{}');
    const fails = checkRegistryRefs(
      {
        'agent:a': { kind: 'agent', truth_files: ['agents/a/agent.json'], refs: ['agent:a'] },
      },
      root
    );
    expect(fails).toHaveLength(1);
    expect(fails[0]).toContain('agent:a');
    expect(fails[0]).toMatch(/self/i);
  });

  it('内容引用指向自身 id → FAIL（自引用）', () => {
    const root = tempRoot();
    putFile(root, 'agents/a/agent.json', JSON.stringify({ skills: [{ ref: 'agent:a' }] }));
    const fails = checkRegistryRefs(
      {
        'agent:a': { kind: 'agent', truth_files: ['agents/a/agent.json'] },
      },
      root
    );
    expect(fails.some((f) => /self/i.test(f) && f.includes('agent:a'))).toBe(true);
  });

  it('refs 依赖图有环 → FAIL（列出环路径）', () => {
    const root = tempRoot();
    putFile(root, 'agents/a/agent.json', '{}');
    putFile(root, 'agents/b/agent.json', '{}');
    const fails = checkRegistryRefs(
      {
        'agent:a': { kind: 'agent', truth_files: ['agents/a/agent.json'], refs: ['agent:b'] },
        'agent:b': { kind: 'agent', truth_files: ['agents/b/agent.json'], refs: ['agent:a'] },
      },
      root
    );
    const cycleFails = fails.filter((f) => /cycle/i.test(f));
    expect(cycleFails).toHaveLength(1);
    expect(cycleFails[0]).toContain('agent:a');
    expect(cycleFails[0]).toContain('agent:b');
    expect(cycleFails[0]).toContain('->');
  });
});
