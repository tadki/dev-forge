import { describe, expect, it } from 'vitest';
import { extractAgentInstructions, spliceAgentInstructions, multicaCollector } from './multica.js';
import { defaultConfig, makeContext } from '../../index.js';

// 与线上 workdir CLAUDE.md 一致的结构：harness 前段 + instructions + harness 后段
function materialized(instructions: string): string {
  return [
    '<!-- BEGIN MULTICA-RUNTIME (auto-managed; do not edit) -->',
    '# Multica Agent Runtime',
    '',
    'You are a coding agent in the Multica platform. Use the `multica` CLI to interact with the platform.',
    '',
    '## Background Task Safety',
    'harness rules here',
    '',
    '## Agent Identity',
    '**You are: Atlas** (ID: `fac3e3a1-dcda-498d-8613-e8c2811f3ef5`)',
    '',
    instructions,
    '',
    '## Available Commands',
    'Prefer `--output json` for structured data.',
    '',
    '## Skills',
    'harness skills',
    '',
    '<!-- END MULTICA-RUNTIME -->',
    '',
  ].join('\n');
}

describe('extractAgentInstructions', () => {
  it('剥掉 harness 前后段，只留 instructions 原文', () => {
    const instructions = '## 职责\n\n- 编排任务\n\n## 重要约束\n\n- 严禁忽略钩子';
    const body = extractAgentInstructions(materialized(instructions));
    expect(body).toBe(instructions);
    expect(body).not.toContain('Multica Agent Runtime');
    expect(body).not.toContain('Available Commands');
    expect(body).not.toContain('Background Task Safety');
  });

  it('非 multica 文件原样返回', () => {
    expect(extractAgentInstructions('# plain\n\ntext')).toBe('# plain\n\ntext');
  });

  it('空 instructions（identity 后直接 harness）→ 空串', () => {
    expect(extractAgentInstructions(materialized(''))).toBe('');
  });
});

describe('spliceAgentInstructions', () => {
  it('保留 harness 前后段与标记，只替换 instructions', () => {
    const original = materialized('OLD INSTRUCTIONS');
    const next = spliceAgentInstructions(original, 'NEW INSTRUCTIONS');
    expect(next).toContain('<!-- BEGIN MULTICA-RUNTIME');
    expect(next).toContain('## Background Task Safety');
    expect(next).toContain('**You are: Atlas**');
    expect(next).toContain('NEW INSTRUCTIONS');
    expect(next).not.toContain('OLD INSTRUCTIONS');
    expect(next).toContain('## Available Commands');
    expect(next).toContain('## Skills');
    expect(next).toContain('<!-- END MULTICA-RUNTIME -->');
    // 回写后再提取应还原 instructions（闭环）
    expect(extractAgentInstructions(next)).toBe('NEW INSTRUCTIONS');
  });

  it('无标记文件：整体覆盖', () => {
    expect(spliceAgentInstructions('# plain\n', 'X')).toBe('X\n');
  });
});

type ExecResult = { ok: boolean; stdout: string; stderr: string };

const okJson = (value: unknown): ExecResult => ({ ok: true, stdout: JSON.stringify(value), stderr: '' });
const fail: ExecResult = { ok: false, stdout: '', stderr: 'boom' };

function multicaCtx(exec: (args: string[]) => ExecResult) {
  const cfg = defaultConfig({ home: '/tmp/forge-multica-test', devforge: '/tmp/forge-multica-test' });
  const ctx = makeContext(cfg, {
    exec: async (_cmd, args) => exec(args),
  });
  return ctx;
}

const AGENTS = [
  {
    id: 'agent-1',
    name: 'Atlas',
    description: 'lead',
    instructions: 'do things',
    mcp_config: { mcpServers: { local: { command: 'npx' } } },
  },
];

const POOL = [
  { id: 'pool-a-id', name: 'alpha', transport: 'http' },
  { id: 'pool-b-id', name: 'beta', transport: 'stdio' },
];

function routeExec(opts: {
  pool?: ExecResult;
  agents?: ExecResult;
  assignments?: Record<string, ExecResult>;
}) {
  return (args: string[]): ExecResult => {
    if (args[0] === 'workspace' && args[1] === 'mcp' && args[2] === 'list') return opts.pool ?? fail;
    if (args[0] === 'agent' && args[1] === 'list') return opts.agents ?? okJson(AGENTS);
    if (args[0] === 'agent' && args[1] === 'mcp' && args[2] === 'list') return opts.assignments?.[args[3]] ?? fail;
    if (args[0] === 'agent' && args[1] === 'tasks') return okJson([]);
    return fail;
  };
}

describe('multica 池子与分配关系采集', () => {
  it('workspace mcp list → 每条一条池子 mcp-endpoint 观测记录（scope: pool）', async () => {
    const ctx = multicaCtx(routeExec({ pool: okJson(POOL) }));
    const r = await multicaCollector.collect(ctx);
    const poolAssets = r.assets.filter((a) => a.id.startsWith('mcp-endpoint:multica-pool-'));
    expect(poolAssets.map((a) => a.id).sort()).toEqual([
      'mcp-endpoint:multica-pool-alpha',
      'mcp-endpoint:multica-pool-beta',
    ]);
    const alpha = poolAssets.find((a) => a.id === 'mcp-endpoint:multica-pool-alpha')!;
    expect(alpha.kind).toBe('mcp-endpoint');
    expect(alpha.platforms).toEqual(['multica']);
    expect(alpha.payload).toEqual({ transport: 'http', scope: 'pool' });
    expect(alpha.source).toMatchObject({ collector: 'multica', path: 'multica://workspace/mcp/pool-a-id' });
  });

  it('per-agent 私有 mcp-endpoint 标 scope: agent-private', async () => {
    const ctx = multicaCtx(routeExec({ pool: okJson(POOL) }));
    const r = await multicaCollector.collect(ctx);
    const ep = r.assets.find((a) => a.id === 'mcp-endpoint:multica-atlas-local');
    expect(ep).toBeDefined();
    expect(ep!.payload).toMatchObject({ transport: 'stdio', scope: 'agent-private', perAgent: true });
  });

  it('agent mcp list → 写入 agent payload.mcpAssignments（enabled 映射 + 按 name 排序）', async () => {
    const ctx = multicaCtx(
      routeExec({
        pool: okJson(POOL),
        assignments: {
          'agent-1': okJson([
            { id: 'p-b', name: 'zeta', transport: 'http', status: 'disabled' },
            { id: 'p-a', name: 'alpha', transport: 'stdio', status: 'enabled' },
            { id: 'p-c', name: 'mid', status: 'enabled' },
          ]),
        },
      })
    );
    const r = await multicaCollector.collect(ctx);
    const agent = r.assets.find((a) => a.id === 'agent:atlas')!;
    expect((agent.payload as { mcpAssignments: unknown }).mcpAssignments).toEqual([
      { id: 'p-a', name: 'alpha', transport: 'stdio', enabled: true },
      { id: 'p-c', name: 'mid', enabled: true },
      { id: 'p-b', name: 'zeta', transport: 'http', enabled: false },
    ]);
  });

  it('agent mcp list 实况布尔 enabled 字段也映射为 enabled 布尔', async () => {
    const ctx = multicaCtx(
      routeExec({
        pool: okJson(POOL),
        assignments: {
          'agent-1': okJson([
            { id: 'p-b', name: 'beta', transport: 'stdio', enabled: false },
            { id: 'p-a', name: 'alpha', transport: 'http', enabled: true },
          ]),
        },
      })
    );
    const r = await multicaCollector.collect(ctx);
    const agent = r.assets.find((a) => a.id === 'agent:atlas')!;
    expect((agent.payload as { mcpAssignments: unknown }).mcpAssignments).toEqual([
      { id: 'p-a', name: 'alpha', transport: 'http', enabled: true },
      { id: 'p-b', name: 'beta', transport: 'stdio', enabled: false },
    ]);
  });

  it('workspace mcp list 失败 → warn 诊断，不中断其他采集', async () => {
    const ctx = multicaCtx(
      routeExec({
        pool: fail,
        assignments: { 'agent-1': okJson([{ id: 'p-a', name: 'alpha', transport: 'stdio', status: 'enabled' }]) },
      })
    );
    const r = await multicaCollector.collect(ctx);
    expect(r.assets.some((a) => a.id.startsWith('mcp-endpoint:multica-pool-'))).toBe(false);
    expect(r.diagnostics.some((d) => d.level === 'warn' && d.message.includes('workspace mcp list'))).toBe(true);
    const agent = r.assets.find((a) => a.id === 'agent:atlas');
    expect(agent).toBeDefined();
    expect((agent!.payload as { mcpAssignments: unknown }).mcpAssignments).toEqual([
      { id: 'p-a', name: 'alpha', transport: 'stdio', enabled: true },
    ]);
  });

  it('某个 agent 的 mcp list 失败 → warn 诊断、该 agent 缺 mcpAssignments，其他 agent 与整体采集不受影响', async () => {
    const ctx = multicaCtx(
      routeExec({
        pool: okJson(POOL),
        agents: okJson([
          { id: 'agent-1', name: 'Atlas', instructions: 'a' },
          { id: 'agent-2', name: 'Fronti', instructions: 'b' },
        ]),
        assignments: {
          'agent-1': fail,
          'agent-2': okJson([{ id: 'p-a', name: 'alpha', transport: 'stdio', status: 'enabled' }]),
        },
      })
    );
    const r = await multicaCollector.collect(ctx);
    expect(r.diagnostics.some((d) => d.level === 'warn' && d.message.includes('Atlas') && d.message.includes('agent mcp list'))).toBe(true);
    const atlas = r.assets.find((a) => a.id === 'agent:atlas')!;
    expect(atlas).toBeDefined();
    expect(atlas.payload).not.toHaveProperty('mcpAssignments');
    const fronti = r.assets.find((a) => a.id === 'agent:fronti')!;
    expect((fronti.payload as { mcpAssignments: unknown }).mcpAssignments).toEqual([
      { id: 'p-a', name: 'alpha', transport: 'stdio', enabled: true },
    ]);
  });
});
