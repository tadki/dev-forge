import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeProjectsCollector } from './claude-projects.js';
import { defaultConfig, makeContext } from '../../index.js';
import type { WorkspaceDef } from '../../core/config.js';

let root = '';

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'forge-claude-projects-'));
  const alpha = join(root, 'ws-a', 'proj-alpha');
  await mkdir(join(alpha, '.claude', 'hooks'), { recursive: true });
  await mkdir(join(alpha, '.claude', 'skills', 'demo-skill'), { recursive: true });
  await mkdir(join(alpha, '.claude', 'agents'), { recursive: true });
  await writeFile(join(alpha, 'CLAUDE.md'), '# Alpha\n\n项目说明。\n');
  await writeFile(join(alpha, '.claude', 'hooks', 'guard.sh'), '#!/bin/bash\n');
  await writeFile(join(alpha, '.claude', 'skills', 'demo-skill', 'SKILL.md'), '---\ndescription: demo\n---\nbody\n');
  await writeFile(join(alpha, '.claude', 'agents', 'worker.md'), '---\nname: worker\ndescription: does work\n---\nbody\n');
  await writeFile(join(alpha, '.mcp.json'), JSON.stringify({ mcpServers: { grepai: { command: 'npx', args: ['grepai'] } } }));
  await writeFile(
    join(alpha, '.claude', 'settings.json'),
    JSON.stringify({ env: { ANTHROPIC_MODEL: 'claude-sonnet-4-6', MY_API_KEY: 'sk-abcdefghijklmnopqrstuvwx' } })
  );
  await writeFile(join(alpha, '.claude', 'settings.local.json'), JSON.stringify({ env: { DEBUG_FLAG: '1' } }));
  const bare = join(root, 'ws-b', 'proj-bare');
  await mkdir(bare, { recursive: true });
  // 未注册目录：即使带完整 harness 痕迹也不应产出资产
  const stray = join(root, 'stray', 'proj-stray');
  await mkdir(stray, { recursive: true });
  await writeFile(join(stray, 'CLAUDE.md'), '# Stray\n');
});

afterAll(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

function ctxFor(workspaces: WorkspaceDef[]) {
  const cfg = { ...defaultConfig({ home: root, devforge: root }), workspaces };
  return makeContext(cfg);
}

describe('claude-projects collector（注册制 + harness 声明制）', () => {
  it('只为注册路径产出资产，workspace 归属来自注册而非路径匹配', async () => {
    const ctx = ctxFor([
      { id: 'wsa', name: 'WS A', projects: [{ path: join(root, 'ws-a', 'proj-alpha'), harnesses: ['claude'] }] },
    ]);
    const r = await claudeProjectsCollector.collect(ctx);
    const proj = r.assets.find((a) => a.id === 'project:proj-alpha');
    expect(proj).toBeDefined();
    expect(proj!.payload).toMatchObject({
      path: join(root, 'ws-a', 'proj-alpha'),
      workspace: 'wsa',
      workspaceName: 'WS A',
      harnesses: ['claude'],
      hasClaudeMd: true,
      hooksScripts: 1,
      mcpServers: ['grepai'],
    });
    expect(proj!.applies?.workspaces).toEqual(['wsa']);
    // 声明了 claude → 解析 harness 目录内容
    expect(r.assets.some((a) => a.id === 'instruction:proj-alpha/CLAUDE.md')).toBe(true);
    expect(r.assets.some((a) => a.id === 'skill:project-proj-alpha-demo-skill')).toBe(true);
    expect(r.assets.some((a) => a.id === 'agent:worker')).toBe(true);
    expect(r.assets.find((a) => a.id === 'agent:worker')?.payload).toMatchObject({ subagent: true, project: 'proj-alpha' });

    expect(r.assets.some((a) => a.id === 'hook-script:project-proj-alpha-guard.sh')).toBe(true);
    expect(r.assets.some((a) => a.id === 'mcp-endpoint:project-proj-alpha-grepai')).toBe(true);
    expect(r.assets.find((a) => a.id === 'mcp-endpoint:project-proj-alpha-grepai')!.payload).toMatchObject({
      transport: 'stdio',
      scope: 'claude-file',
    });
    // 项目级 env：settings.json 与 settings.local.json 分层各出一条，敏感值脱敏
    const envShared = r.assets.find((a) => a.id === 'env:project-proj-alpha-settings.json');
    expect(envShared).toBeDefined();
    expect(envShared!.payload).toMatchObject({ count: 2, values: { ANTHROPIC_MODEL: 'claude-sonnet-4-6', MY_API_KEY: '«redacted»' } });
    expect(envShared!.attach).toMatchObject({ level: 'project', ref: join(root, 'ws-a', 'proj-alpha') });
    expect(envShared!.applies?.workspaces).toEqual(['wsa']);
    const envLocal = r.assets.find((a) => a.id === 'env:project-proj-alpha-settings.local.json');
    expect(envLocal).toBeDefined();
    expect(envLocal!.payload).toMatchObject({ count: 1, values: { DEBUG_FLAG: '1' } });
    // 磁盘上存在但未注册的目录不产出任何资产
    expect(r.assets.some((a) => a.source.path.includes('proj-stray'))).toBe(false);
  });

  it('未声明 harness → 只出项目资产，不解析 harness 目录内容', async () => {
    const ctx = ctxFor([
      { id: 'wsa', name: 'WS A', projects: [{ path: join(root, 'ws-a', 'proj-alpha'), harnesses: [] }] },
    ]);
    const r = await claudeProjectsCollector.collect(ctx);
    const proj = r.assets.find((a) => a.id === 'project:proj-alpha');
    expect(proj).toBeDefined();
    expect(proj!.payload).toMatchObject({ workspace: 'wsa', harnesses: [], hasClaudeMd: false, mcpServers: [] });
    expect(r.assets.filter((a) => a.kind !== 'project')).toHaveLength(0);
  });

  it('注册即项目：无 harness 痕迹的注册目录也产出资产', async () => {
    const ctx = ctxFor([{ id: 'wsb', name: 'WS B', projects: [{ path: join(root, 'ws-b', 'proj-bare'), harnesses: ['claude'] }] }]);
    const r = await claudeProjectsCollector.collect(ctx);
    const proj = r.assets.find((a) => a.id === 'project:proj-bare');
    expect(proj).toBeDefined();
    expect(proj!.payload).toMatchObject({ workspace: 'wsb', harnesses: ['claude'], hasClaudeMd: false, hooksScripts: 0 });
    expect(r.assets.filter((a) => a.kind !== 'project')).toHaveLength(0);
  });

  it('注册路径不存在 → missing 资产 + warn 诊断', async () => {
    const missing = join(root, 'gone', 'proj-missing');
    const ctx = ctxFor([{ id: 'wsc', name: 'WS C', projects: [{ path: missing, harnesses: ['claude'] }] }]);
    const r = await claudeProjectsCollector.collect(ctx);
    const proj = r.assets.find((a) => a.id === 'project:proj-missing');
    expect(proj).toBeDefined();
    expect(proj!.payload).toMatchObject({ path: missing, workspace: 'wsc', harnesses: ['claude'], missing: true });
    expect(r.diagnostics.some((d) => d.level === 'warn' && d.message.includes('proj-missing'))).toBe(true);
  });

  it('同一路径注册到两个 workspace → 首个胜出 + warn 诊断', async () => {
    const dup = join(root, 'ws-a', 'proj-alpha');
    const ctx = ctxFor([
      { id: 'first', name: 'First', projects: [{ path: dup, harnesses: ['claude'] }] },
      { id: 'second', name: 'Second', projects: [{ path: dup, harnesses: ['claude'] }] },
    ]);
    const r = await claudeProjectsCollector.collect(ctx);
    const projs = r.assets.filter((a) => a.id === 'project:proj-alpha');
    expect(projs).toHaveLength(1);
    expect(projs[0].payload).toMatchObject({ workspace: 'first' });
    expect(r.diagnostics.some((d) => d.level === 'warn' && d.message.includes('重复注册'))).toBe(true);
  });

  it('声明 git → git 是仓库身份：payload 透传，同 git 不同路径去重（首个胜出）', async () => {
    const gitUrl = 'https://github.com/tadki/same-repo.git';
    const ctx = ctxFor([
      { id: 'wsa', name: 'WS A', projects: [{ git: gitUrl, path: join(root, 'ws-a', 'proj-alpha'), harnesses: ['claude'] }] },
      { id: 'wsz', name: 'WS Z', projects: [{ git: gitUrl, path: join(root, 'ws-b', 'proj-bare'), harnesses: ['claude'] }] },
    ]);
    const r = await claudeProjectsCollector.collect(ctx);
    const projs = r.assets.filter((a) => a.kind === 'project');
    expect(projs).toHaveLength(1);
    expect(projs[0].payload).toMatchObject({ git: gitUrl, workspace: 'wsa' });
    expect(r.diagnostics.some((d) => d.level === 'warn' && d.message.includes('仓库身份重复注册'))).toBe(true);
  });

  it('未声明 git → 自动探测 origin remote 作为仓库身份', async () => {
    const repo = join(root, 'ws-git', 'proj-git');
    await mkdir(repo, { recursive: true });
    await writeFile(join(repo, 'CLAUDE.md'), '# Git\n');
    execFileSync('git', ['-C', repo, 'init', '-q']);
    execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', 'https://github.com/tadki/detected-repo.git']);
    const ctx = ctxFor([{ id: 'wsg', name: 'WS G', projects: [{ path: repo, harnesses: ['claude'] }] }]);
    const r = await claudeProjectsCollector.collect(ctx);
    const proj = r.assets.find((a) => a.id === 'project:proj-git');
    expect(proj).toBeDefined();
    expect(proj!.payload).toMatchObject({ git: 'https://github.com/tadki/detected-repo.git' });
  });

  it('watchPaths 返回注册路径且不产生诊断副作用', () => {
    const p = join(root, 'ws-a', 'proj-alpha');
    const ctx = ctxFor([{ id: 'wsa', name: 'WS A', projects: [{ path: p, harnesses: [] }, { path: `${p}/`, harnesses: [] }] }]);
    const paths = claudeProjectsCollector.watchPaths!(ctx);
    expect(paths).toEqual([p]);
    expect(ctx.diagnostics).toHaveLength(0);
  });
});
