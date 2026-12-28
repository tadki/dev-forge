import { describe, expect, it } from 'vitest';
import type { Asset } from '@forge/schema';
import { contentFingerprint, kindFileShape, wrappedFiles } from './store-content.js';

const base = {
  id: 'x',
  kind: 'agent',
  name: 'x',
  summary: '',
  attach: { level: 'user' as const },
  enforcement: 'derived' as const,
  platforms: ['claude-code'],
  tags: [],
  enabled: true,
  source: { collector: 't', path: '/x' },
};

function mk(kind: Asset['kind'], payload: Record<string, unknown>): Asset {
  return { ...base, kind, payload, source: { collector: 't', path: `/x/${kind}` } } as Asset;
}

/** 测试侧独立实现的规范序列化（键排序 + 数组原样），作为 canon() 的对照口径 */
function canonical(value: unknown): string {
  if (value === undefined) return 'null';
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const keys = Object.keys(value as Record<string, unknown>).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function jsonMember(asset: Asset, treePath: string): string {
  const member = wrappedFiles(asset).find((f) => f.treePath === treePath);
  if (!member) throw new Error(`missing wrapped member ${treePath}`);
  return member.content;
}

describe('kindFileShape（kind 级包装文件形状，平台无关）', () => {
  it('agent：agent.md（instructions 原文）+ agent.json（contentView）', () => {
    expect(kindFileShape('agent')).toEqual({
      files: [
        { treePath: 'agent.md', from: 'instructions', serialize: 'md' },
        { treePath: 'agent.json', from: 'contentView', serialize: 'json' },
      ],
    });
  });

  it('skill：SKILL.md（content 原文）+ skill.json（contentView）', () => {
    expect(kindFileShape('skill')).toEqual({
      files: [
        { treePath: 'SKILL.md', from: 'content', serialize: 'md' },
        { treePath: 'skill.json', from: 'contentView', serialize: 'json' },
      ],
    });
  });

  it('autopilot-registration / mcp-endpoint：各一个 contentView json', () => {
    expect(kindFileShape('autopilot-registration')).toEqual({
      files: [{ treePath: 'registration.json', from: 'contentView', serialize: 'json' }],
    });
    expect(kindFileShape('mcp-endpoint')).toEqual({
      files: [{ treePath: 'endpoint.json', from: 'contentView', serialize: 'json' }],
    });
  });

  it('未映射 kind（instruction/env/hook-registration/custom 等）返回 null', () => {
    for (const kind of ['instruction', 'env', 'hook-registration', 'hook-rule', 'hook-script', 'custom', 'unknown-kind']) {
      expect(kindFileShape(kind)).toBeNull();
      expect(wrappedFiles(mk(kind as Asset['kind'], { content: 'x' }))).toEqual([]);
    }
  });
});

describe('wrappedFiles：md 成员取正文字段原文', () => {
  it('agent.md === payload.instructions；SKILL.md === payload.content', () => {
    const agent = mk('agent', { instructions: '# 助手\n正文', description: 'd', model: 'm' });
    expect(wrappedFiles(agent).find((f) => f.treePath === 'agent.md')?.content).toBe('# 助手\n正文');

    const skill = mk('skill', { content: '---\nname: s\n---\n正文', files: [{ path: 'a.sh', content: 'echo' }] });
    expect(wrappedFiles(skill).find((f) => f.treePath === 'SKILL.md')?.content).toBe('---\nname: s\n---\n正文');
  });

  it('整组包装文件路径与顺序符合形状', () => {
    expect(wrappedFiles(mk('agent', { instructions: 'i' })).map((f) => f.treePath)).toEqual(['agent.md', 'agent.json']);
    expect(wrappedFiles(mk('skill', { content: 'c' })).map((f) => f.treePath)).toEqual(['SKILL.md', 'skill.json']);
    expect(wrappedFiles(mk('autopilot-registration', { platformId: 'p' })).map((f) => f.treePath)).toEqual(['registration.json']);
    expect(wrappedFiles(mk('mcp-endpoint', { transport: 'http', url: 'https://x' })).map((f) => f.treePath)).toEqual(['endpoint.json']);
  });
});

describe('wrappedFiles：json 成员与 contentFingerprint 锁步', () => {
  it('agent：json === canon(contentView)；volatile 变化两者都不变，内容变化两者都变', () => {
    const fixtures = mk('agent', {
      instructions: 'i1',
      description: 'd',
      model: 'm',
      customEnvKeyCount: 3,
      instructionsHash: 'h1',
      mcpRedacted: true,
      skills: [{ name: 'b' }, { name: 'a' }],
    });
    const volatileChanged = mk('agent', {
      instructions: 'i1',
      description: 'd',
      model: 'm',
      customEnvKeyCount: 26,
      instructionsHash: 'h2',
      mcpRedacted: false,
      skills: [{ name: 'a' }, { name: 'b' }],
    });
    const contentChanged = mk('agent', {
      instructions: 'i1',
      description: 'd2',
      model: 'm',
      customEnvKeyCount: 3,
      instructionsHash: 'h1',
      mcpRedacted: true,
      skills: [{ name: 'b' }, { name: 'a' }],
    });

    const expected = canonical({
      instructions: 'i1',
      description: 'd',
      model: 'm',
      skills: [{ name: 'a' }, { name: 'b' }],
    });
    expect(jsonMember(fixtures, 'agent.json')).toBe(expected);

    expect(jsonMember(volatileChanged, 'agent.json')).toBe(jsonMember(fixtures, 'agent.json'));
    expect(contentFingerprint(volatileChanged)).toBe(contentFingerprint(fixtures));

    expect(jsonMember(contentChanged, 'agent.json')).not.toBe(jsonMember(fixtures, 'agent.json'));
    expect(contentFingerprint(contentChanged)).not.toBe(contentFingerprint(fixtures));
  });

  it('agent：mcpAssignments 纳入 contentView，按 name 排序序列化确定；分配变化进指纹', () => {
    const payload = (assignments: Array<Record<string, unknown>>) => ({
      instructions: 'i1',
      skills: [{ name: 'b' }, { name: 'a' }],
      mcpAssignments: assignments,
    });
    const fixtures = mk('agent', payload([
      { id: 'p2', name: 'zeta', transport: 'http', enabled: false },
      { id: 'p1', name: 'alpha', transport: 'stdio', enabled: true },
    ]));
    const reordered = mk('agent', payload([
      { id: 'p1', name: 'alpha', transport: 'stdio', enabled: true },
      { id: 'p2', name: 'zeta', transport: 'http', enabled: false },
    ]));
    const toggled = mk('agent', payload([
      { id: 'p2', name: 'zeta', transport: 'http', enabled: true },
      { id: 'p1', name: 'alpha', transport: 'stdio', enabled: true },
    ]));

    const expected = canonical({
      instructions: 'i1',
      skills: [{ name: 'a' }, { name: 'b' }],
      mcpAssignments: [
        { id: 'p1', name: 'alpha', transport: 'stdio', enabled: true },
        { id: 'p2', name: 'zeta', transport: 'http', enabled: false },
      ],
    });
    expect(jsonMember(fixtures, 'agent.json')).toBe(expected);
    expect(jsonMember(reordered, 'agent.json')).toBe(expected);
    expect(contentFingerprint(reordered)).toBe(contentFingerprint(fixtures));

    expect(jsonMember(toggled, 'agent.json')).not.toBe(expected);
    expect(contentFingerprint(toggled)).not.toBe(contentFingerprint(fixtures));
  });

  it('skill：json === canon(contentView)；registry/files 顺序变化不漂移，正文变化漂移', () => {
    const fixtures = mk('skill', {
      content: 'c1',
      files: [{ path: 'b.sh', content: 'x' }, { path: 'a.md', content: 'y' }],
      labels: ['z', 'a'],
      registry: { declared: true },
    });
    const volatileChanged = mk('skill', {
      content: 'c1',
      files: [{ path: 'a.md', content: 'y' }, { path: 'b.sh', content: 'x' }],
      labels: ['a', 'z'],
      registry: { declared: false },
    });
    const contentChanged = mk('skill', {
      content: 'c2',
      files: [{ path: 'b.sh', content: 'x' }, { path: 'a.md', content: 'y' }],
      labels: ['z', 'a'],
      registry: { declared: true },
    });

    const expected = canonical({
      content: 'c1',
      files: [{ path: 'a.md', content: 'y' }, { path: 'b.sh', content: 'x' }],
      labels: ['a', 'z'],
    });
    expect(jsonMember(fixtures, 'skill.json')).toBe(expected);

    expect(jsonMember(volatileChanged, 'skill.json')).toBe(jsonMember(fixtures, 'skill.json'));
    expect(contentFingerprint(volatileChanged)).toBe(contentFingerprint(fixtures));

    expect(jsonMember(contentChanged, 'skill.json')).not.toBe(jsonMember(fixtures, 'skill.json'));
    expect(contentFingerprint(contentChanged)).not.toBe(contentFingerprint(fixtures));
  });

  it('autopilot-registration：json === canon(contentView)；运行态字段不漂移，调度定义变化漂移', () => {
    const payload = (cron: string, next: string, extra: Record<string, unknown> = {}) => ({
      platformId: 'ap1',
      description: 'd',
      triggers: [{ id: 't1', kind: 'cron', cron_expression: cron, timezone: 'UTC', enabled: true, next_run_at: next }],
      lastRunAt: '2026-01-01',
      lastRunStatus: 'ok',
      nextRunAt: next,
      workspaceId: 'ws',
      assignee: 'Fronti',
      ...extra,
    });
    const fixtures = mk('autopilot-registration', payload('0 9 * * *', '2026-11-07T09:00'));
    const volatileChanged = mk(
      'autopilot-registration',
      payload('0 9 * * *', '2026-12-01T09:00', { lastRunAt: '2026-12-02', lastRunStatus: 'error', assignee: 'uuid-123' })
    );
    const contentChanged = mk('autopilot-registration', payload('0 10 * * *', '2026-11-07T09:00'));

    const expected = canonical({
      platformId: 'ap1',
      description: 'd',
      triggers: [{ id: 't1', kind: 'cron', cron_expression: '0 9 * * *', timezone: 'UTC', enabled: true }],
    });
    expect(jsonMember(fixtures, 'registration.json')).toBe(expected);

    expect(jsonMember(volatileChanged, 'registration.json')).toBe(jsonMember(fixtures, 'registration.json'));
    expect(contentFingerprint(volatileChanged)).toBe(contentFingerprint(fixtures));

    expect(jsonMember(contentChanged, 'registration.json')).not.toBe(jsonMember(fixtures, 'registration.json'));
    expect(contentFingerprint(contentChanged)).not.toBe(contentFingerprint(fixtures));
  });

  it('mcp-endpoint：json === canon(contentView)；scope/perAgent/脱敏 config 纳入，非内容字段不漂移，连接定义变化漂移', () => {
    const fixtures = mk('mcp-endpoint', {
      transport: 'stdio',
      command: 'cmd',
      args: ['--a'],
      url: 'https://example.test/mcp',
      scope: 'agent-private',
      perAgent: true,
      config: {
        type: 'http',
        url: 'https://example.test/mcp',
        headers: { Authorization: '«redacted»' },
        args: ['-y', 'pkg'],
      },
      name: 'pool-a',
      lastCheckedAt: '2026-01-01',
    });
    const volatileChanged = mk('mcp-endpoint', {
      transport: 'stdio',
      command: 'cmd',
      args: ['--a'],
      url: 'https://example.test/mcp',
      scope: 'agent-private',
      perAgent: true,
      config: {
        type: 'http',
        url: 'https://example.test/mcp',
        headers: { Authorization: '«redacted»' },
        args: ['-y', 'pkg'],
      },
      name: 'pool-b',
      lastCheckedAt: '2026-02-01',
      enabled: false,
    });
    const reorderedConfig = mk('mcp-endpoint', {
      transport: 'stdio',
      command: 'cmd',
      args: ['--a'],
      url: 'https://example.test/mcp',
      scope: 'agent-private',
      perAgent: true,
      config: {
        args: ['-y', 'pkg'],
        headers: { Authorization: '«redacted»' },
        url: 'https://example.test/mcp',
        type: 'http',
      },
      name: 'pool-a',
      lastCheckedAt: '2026-01-01',
    });
    const contentChanged = mk('mcp-endpoint', {
      transport: 'stdio',
      command: 'cmd',
      args: ['--a'],
      url: 'https://example.test/other',
      scope: 'agent-private',
      perAgent: true,
      config: {
        type: 'http',
        url: 'https://example.test/mcp',
        headers: { Authorization: '«redacted»' },
        args: ['-y', 'pkg'],
      },
      name: 'pool-a',
      lastCheckedAt: '2026-01-01',
    });
    const configChanged = mk('mcp-endpoint', {
      transport: 'stdio',
      command: 'cmd',
      args: ['--a'],
      url: 'https://example.test/mcp',
      scope: 'agent-private',
      perAgent: true,
      config: {
        type: 'http',
        url: 'https://example.test/mcp',
        headers: { Authorization: '«rotated»' },
        args: ['-y', 'pkg'],
      },
      name: 'pool-a',
      lastCheckedAt: '2026-01-01',
    });
    const scopeChanged = mk('mcp-endpoint', {
      transport: 'stdio',
      command: 'cmd',
      args: ['--a'],
      url: 'https://example.test/mcp',
      scope: 'claude-file',
      perAgent: true,
      config: {
        headers: { Authorization: '«redacted»' },
        type: 'http',
        url: 'https://example.test/mcp',
        args: ['-y', 'pkg'],
      },
      name: 'pool-a',
      lastCheckedAt: '2026-01-01',
    });

    const expected = canonical({
      transport: 'stdio',
      command: 'cmd',
      args: ['--a'],
      url: 'https://example.test/mcp',
      scope: 'agent-private',
      perAgent: true,
      config: {
        type: 'http',
        url: 'https://example.test/mcp',
        headers: { Authorization: '«redacted»' },
        args: ['-y', 'pkg'],
      },
    });
    expect(jsonMember(fixtures, 'endpoint.json')).toBe(expected);
    expect(jsonMember(reorderedConfig, 'endpoint.json')).toBe(expected);
    expect(contentFingerprint(reorderedConfig)).toBe(contentFingerprint(fixtures));

    expect(jsonMember(volatileChanged, 'endpoint.json')).toBe(jsonMember(fixtures, 'endpoint.json'));
    expect(contentFingerprint(volatileChanged)).toBe(contentFingerprint(fixtures));

    expect(jsonMember(contentChanged, 'endpoint.json')).not.toBe(jsonMember(fixtures, 'endpoint.json'));
    expect(contentFingerprint(contentChanged)).not.toBe(contentFingerprint(fixtures));
    expect(jsonMember(configChanged, 'endpoint.json')).not.toBe(jsonMember(fixtures, 'endpoint.json'));
    expect(contentFingerprint(configChanged)).not.toBe(contentFingerprint(fixtures));
    expect(jsonMember(scopeChanged, 'endpoint.json')).not.toBe(jsonMember(fixtures, 'endpoint.json'));
    expect(contentFingerprint(scopeChanged)).not.toBe(contentFingerprint(fixtures));
  });
});
