import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Asset } from '@forge/schema';
import { DEFAULT_PLATFORMS, resolveWriteChannel, type PlatformDef, type PlatformWrite } from './contract.js';
import { getAdapter, manualApplyNote, registeredAdapters, type PlatformAdapter } from './adapter.js';
import { defaultConfig } from '../core/config.js';
import { makeContext } from '../core/types.js';

function mkAsset(id: string, kind: Asset['kind'], path: string, payload: Record<string, unknown>, platforms: string[]): Asset {
  return {
    id,
    kind,
    name: id.split(':')[1] ?? id,
    summary: '',
    attach: { level: 'platform' },
    enforcement: 'enforced',
    platforms,

    tags: [],
    enabled: true,
    source: { collector: 'test', path },
    payload,
  };
}

const tmpDirs: string[] = [];
async function tmp(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'forge-adapter-'));
  tmpDirs.push(d);
  return d;
}
afterEach(async () => {
  for (const d of tmpDirs.splice(0)) await rm(d, { recursive: true, force: true });
});

/** 每个已注册适配器：planWrite 生成的 command 步骤与 YAML write 声明逐字一致（锁步） */
function lockstepCommandRows(adapter: PlatformAdapter, def: PlatformDef): Array<{ kind: string; declared: string[]; planned: string[] }> {
  const rows: Array<{ kind: string; declared: string[]; planned: string[] }> = [];
  for (const [kind, kd] of Object.entries(def.kinds ?? {})) {
    const write = kd.write as PlatformWrite | undefined;
    if (write?.type !== 'command') continue;
    const payload = write.platformIdFrom === 'deployment' ? { deployments: [{ platformId: 'pid-x' }] } : { platformId: 'pid-x' };
    const a = mkAsset(`${kind}:lockstep`, kind as Asset['kind'], `${def.id}://lockstep`, payload, [adapter.id]);
    const plan = adapter.planWrite(a, { platforms: [def] });
    const argv = plan?.steps[0]?.type === 'command' ? plan.steps[0].cmd.join(' ') : '';
    // 计划输出是已代入 platformId 的可执行 argv：还原占位后须与 YAML 模板逐字一致
    rows.push({ kind, declared: write.cmd.join(' '), planned: argv.replaceAll('pid-x', '{platformId}') });
  }
  return rows;
}

describe('PlatformAdapter 注册表', () => {
  it('getAdapter 返回 multica / claude-code；与 DEFAULT_PLATFORMS 一一对应；未知 id = undefined', () => {
    expect(getAdapter('multica')?.id).toBe('multica');
    expect(getAdapter('claude-code')?.id).toBe('claude-code');
    expect(getAdapter('no-such-platform')).toBeUndefined();
    expect(registeredAdapters().map((a) => a.id)).toEqual(DEFAULT_PLATFORMS.map((p) => p.id));
  });

  it('planWrite 对 YAML 通道命令模板 == YAML write.cmd（锁步）：每个 command 声明都有对应且输出一致', () => {
    const rows = DEFAULT_PLATFORMS.flatMap((def) => {
      const adapter = getAdapter(def.id)!;
      return lockstepCommandRows(adapter, def);
    });
    // 真实声明覆盖：multica skill / agent / autopilot-registration 三处 command 写通道
    expect(rows.map((r) => r.kind).sort()).toEqual(['agent', 'autopilot-registration', 'skill']);
    expect(rows.find((r) => r.kind === 'agent')?.planned).toContain('multica agent update {platformId} --instructions {content}');
    expect(rows.find((r) => r.kind === 'autopilot-registration')?.planned).toBe(
      'multica autopilot update {platformId} --description {content}'
    );
    for (const r of rows) expect(r.planned).toBe(r.declared);
  });

  it('planFileWrite：附带文件 command 通道 == YAML fileWrite.cmd（{filePath} 代入）；file-write 平台派生技能目录内路径', () => {
    const defs: PlatformDef[] = [
      {
        id: 'multica',
        label: 'multica',
        kinds: {
          skill: {
            discovery: { mode: 'scan', how: 'cli', cmd: ['multica', 'skill', 'list'] },
            fileWrite: { type: 'command', cmd: ['multica', 'skill', 'files', 'upsert', '{platformId}', '--path', '{filePath}', '--content', '{content}'], platformIdFrom: 'self' },
          },
        },
      },
      {
        id: 'claude-code',
        kinds: { skill: { discovery: { mode: 'scan', how: 'file', paths: ['~/.claude/skills/*/SKILL.md'] }, read: { how: 'file' }, write: { type: 'file-write' } } },
      },
    ];
    const adapter = getAdapter('multica')!;
    const remote = mkAsset('skill:s', 'skill', 'multica://skills/s', { platformId: 'sr-1' }, ['multica']);
    const plan = adapter.planFileWrite(remote, 'checklist.md', { platforms: defs });
    const step = plan?.steps[0];
    expect(step?.type === 'command' && step.cmd).toEqual(['multica', 'skill', 'files', 'upsert', 'sr-1', '--path', 'checklist.md', '--content', '{content}']);
    // 缺 platformId：不可执行，note 给出占位模板
    const noPid = adapter.planFileWrite(mkAsset('skill:n', 'skill', 'multica://skills/n', {}, ['multica']), 'a.md', {
      platforms: defs,
      missingPlatformIdNote: '未找到 platformId，需手动执行（${ARGV}）',
    });
    expect(noPid?.executable).toBe(false);
    expect(noPid?.note).toContain('{platformId}');

    const ccAdapter = getAdapter('claude-code')!;
    const local = mkAsset('skill:l', 'skill', '/tmp/skills/demo/SKILL.md', { content: 'x' }, ['claude-code']);
    const derived = ccAdapter.planFileWrite(local, 'usage.md', { platforms: defs });
    expect(derived?.steps[0]).toMatchObject({ type: 'file-write', path: '/tmp/skills/demo/usage.md' });
  });

  it('platformId 解析 self/deployment 与原 resolveWriteChannel 等价（真实声明逐 kind 逐形态回归）', () => {
    const cases: Array<[Asset['kind'], string, Record<string, unknown>, string]> = [
      ['skill', 'multica', { platformId: 'sk-1' }, 'multica://skills/x'],
      ['skill', 'multica', {}, 'multica://skills/x'],
      ['agent', 'multica', { deployments: [{ platform: 'multica' }, { platformId: 'dep-7' }] }, 'multica://agents/x'],
      ['agent', 'multica', { platformId: 'self-ignored' }, 'multica://agents/x'],
      ['agent', 'claude-code', {}, '/tmp/x/CLAUDE.md'],
    ];
    for (const [kind, platform, payload, path] of cases) {
      const a = mkAsset(`${kind}:${platform}`, kind, path, payload, [platform]);
      const viaContract = resolveWriteChannel(a, DEFAULT_PLATFORMS);
      const viaAdapter = getAdapter(platform)!.planWrite(a);
      expect(viaAdapter === undefined).toBe(viaContract === undefined);
      expect(viaAdapter?.type ?? 'none').toBe(viaContract?.write.type ?? 'none');
      if (viaContract?.write.type === 'command') {
        const argv = viaContract.write.cmd.map((c) => (c === '{platformId}' ? (viaContract.platformId ?? '{platformId}') : c));
        expect(viaAdapter?.steps[0]).toMatchObject({ type: 'command', cmd: argv });
      }
      if (viaContract?.write.type === 'file-write') {
        expect(viaAdapter?.steps[0]).toMatchObject({ type: 'file-write', path: a.source.path });
      }
    }
  });

  it('少一个平台 adapter 就锁步失败语义：注册表恰覆盖 DEFAULT_PLATFORMS 的每个 id', () => {
    const ids = new Set(registeredAdapters().map((a) => a.id));
    for (const p of DEFAULT_PLATFORMS) expect(ids.has(p.id)).toBe(true);
    expect(ids.size).toBe(DEFAULT_PLATFORMS.length);
  });

  it('manualApplyNote：声明未落地的 instruction 给出以 YAML 为准的手动建议（含示例资产路径）', () => {
    const ex = mkAsset('instruction:x', 'instruction', '/tmp/x/CLAUDE.md', {}, ['multica']);
    const note = manualApplyNote('multica', ex, DEFAULT_PLATFORMS);
    expect(note).toContain('multica agent update <AGENT_ID> --instructions');
    expect(note).toContain('/tmp/x/CLAUDE.md');
    const generic = manualApplyNote('multica', mkAsset('skill:x', 'skill', 'multica://s', { platformId: 'p' }, ['multica']), DEFAULT_PLATFORMS);
    expect(generic).toContain('无通用自动应用路径');
  });

  it('read：multica 委托 multicaCollector；claude-code = 两个文件采集器合并（空目录不外溢）', async () => {
    const home = await tmp();
    const ctx = makeContext(defaultConfig({ home, devforge: join(home, 'devforge') }), {
      exec: async () => ({ ok: false, stdout: '', stderr: '' }),
    });
    const m = await getAdapter('multica')!.read(ctx);
    expect(m.assets).toEqual([]);
    const cc = await getAdapter('claude-code')!.read(ctx);
    expect(Array.isArray(cc.assets)).toBe(true);
    expect(Array.isArray(cc.relations)).toBe(true);
    expect(Array.isArray(cc.diagnostics)).toBe(true);
  });
});
