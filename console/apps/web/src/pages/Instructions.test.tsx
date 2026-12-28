import { describe, expect, it } from 'vitest';
import type { AssetLite } from '../types';
import { buildScopeTree, groupByPlatform } from './Instructions';

function asset(over: Partial<AssetLite> & { id: string }): AssetLite {
  return {
    kind: 'instruction',
    name: over.id,
    summary: '',
    attach: { level: 'user' },
    enforcement: 'advisory',
    platforms: ['claude-code'],
    enabled: true,
    source: { collector: 'test', path: '/x' },
    payload: {},
    tags: [],
    ...over,
  };
}

describe('buildScopeTree 作用域树', () => {
  it('未声明 rules 按 payload.group 细分为独立组，平台记在组上', () => {
    const tree = buildScopeTree([
      asset({ id: 'instruction:rules-common-coding-style', payload: { group: 'common' } }),
      asset({ id: 'instruction:rules-zh-coding-style', payload: { group: 'zh' } }),
    ]);
    expect(tree).toHaveLength(2);
    expect(tree.map((g) => g.label)).toEqual(['rules/common', 'rules/zh']);
    expect(tree.every((g) => g.undeclared)).toBe(true);
    expect(tree.every((g) => g.platform === 'claude-code')).toBe(true);
    expect(new Set(tree.map((g) => g.key)).size).toBe(2);
    expect(tree[0].items[0].id).toBe('instruction:rules-common-coding-style');
  });

  it('同一 rules 子目录跨平台分成独立组，平台不互相吞并', () => {
    const tree = buildScopeTree([
      asset({ id: 'instruction:rules-common-agents', platforms: ['claude-code'], payload: { group: 'common' } }),
      asset({ id: 'instruction:rules-codex-common-agents', platforms: ['codex'], payload: { group: 'common' } }),
      asset({ id: 'instruction:rules-multi-hooks', platforms: ['claude-code', 'multica'], payload: { group: 'multi' } }),
    ]);
    expect(tree.map((g) => g.platform).sort()).toEqual(['claude-code', 'claude-code+multica', 'codex']);
  });

  it('groupByPlatform 按平台聚合并统计条目数', () => {
    const tree = buildScopeTree([
      asset({ id: 'instruction:rules-common-a', platforms: ['claude-code'], payload: { group: 'common' } }),
      asset({ id: 'instruction:rules-zh-a', platforms: ['claude-code'], payload: { group: 'zh' } }),
      asset({ id: 'instruction:rules-common-b', platforms: ['codex'], payload: { group: 'common' } }),
    ]);
    const platforms = groupByPlatform(tree.filter((g) => g.undeclared));
    expect(platforms.map((p) => [p.platform, p.count])).toEqual([
      ['claude-code', 2],
      ['codex', 1],
    ]);
    expect(platforms[0].groups.map((g) => g.label)).toEqual(['rules/common', 'rules/zh']);
  });

  it('已声明组排在未声明之前，未声明依赖架组殿后', () => {
    const tree = buildScopeTree([
      asset({ id: 'instruction:rules-common-x', payload: { group: 'common' } }),
      asset({ id: 'instruction:p/CLAUDE.md', attach: { level: 'project', ref: '/mnt/x/king-of-likes' }, payload: { registry: { declared: true } } }),
      asset({ id: 'instruction:user-global', payload: { registry: { declared: true } } }),
    ]);
    const owned = tree.filter((g) => !g.undeclared);
    expect(owned).toHaveLength(2);
    expect(tree[tree.length - 1].label).toBe('rules/common');
    expect(tree.slice(0, 2).every((g) => !g.undeclared)).toBe(true);
  });

  it('项目组按路径末段命名，user 层已声明归入「全局」，缺省（未盖章）= 未声明', () => {
    const tree = buildScopeTree([
      asset({ id: 'instruction:p/CLAUDE.md', attach: { level: 'project', ref: '/mnt/d/GodotProjects/king-of-likes' }, payload: { registry: { declared: true } } }),
      asset({ id: 'instruction:user-global', payload: { registry: { declared: true } } }),
    ]);
    expect(tree.map((g) => g.label)).toContain('项目 · king-of-likes');
    expect(tree.map((g) => g.label)).toContain('全局');
    expect(tree.every((g) => !g.undeclared)).toBe(true);
  });
});
