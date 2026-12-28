import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { PLATFORM_IDS } from '@forge/schema';
import {
  loadPlatforms,
  hooksDefIssue,
  platformHooksIssue,
  hooksCompletenessIssues,
  type PlatformDef,
} from './contract.js';

/** 仓库真实声明（console/platforms.d） */
const repoDir = join(import.meta.dirname, '..', '..', '..', 'platforms.d');
const fixtureDir = join(tmpdir(), `forge-hooks-contract-${Date.now()}`);

const FULL_HOOKS = {
  host: { path: '~/.host/settings.json', format: 'json' },
  events: { PreToolUse: 'PreToolUse' },
  payload: { protocol: 'p', response: 'r' },
  installer: { renderer: 'x', script: 'y' },
  channel: { idempotent: 'z', hostFileTruth: false },
};

const yamlWithHooks = (id: string, hooksYaml: string): string =>
  `id: ${id}\nhooks:\n${hooksYaml}`;

const FULL_HOOKS_YAML = [
  '  host: { path: "~/.host/settings.json", format: json }',
  '  events: { PreToolUse: PreToolUse }',
  '  payload: { protocol: p, response: r }',
  '  installer: { renderer: x, script: y }',
  '  channel: { idempotent: z, hostFileTruth: false }',
].join('\n');

describe('hooks 适配契约（ADR-0014）', () => {
  beforeAll(async () => {
    await mkdir(fixtureDir, { recursive: true });
  });

  afterAll(async () => {
    await rm(fixtureDir, { recursive: true, force: true });
  });

  it('真实 platforms.d：两平台均通过校验，hooks 段保留并进入加载结果', async () => {
    const { platforms, diagnostics } = await loadPlatforms(repoDir);
    expect(diagnostics).toEqual([]);
    const cc = platforms.find((p) => p.id === 'claude-code');
    const mc = platforms.find((p) => p.id === 'multica');
    // 引擎事件白名单（packages/engine/validate-rules.js HOOK_POINTS）1:1 映射
    expect(cc?.hooks).toEqual({
      host: { path: '~/.claude/settings.json', format: 'json' },
      events: {
        PreToolUse: 'PreToolUse',
        PostToolUse: 'PostToolUse',
        SessionStart: 'SessionStart',
        SessionEnd: 'SessionEnd',
        Stop: 'Stop',
        SubagentStop: 'SubagentStop',
        UserPromptSubmit: 'UserPromptSubmit',
        Notification: 'Notification',
        PreCompact: 'PreCompact',
        PostCompact: 'PostCompact',
        PermissionRequest: 'PermissionRequest',
      },
      payload: { protocol: 'claude-code-hook-json', response: 'hookSpecificOutput' },
      installer: { renderer: 'registry-patch-json', script: 'bootstrap/registry-patch.js' },
      channel: { idempotent: 'ownership-block-replace', hostFileTruth: false },
    });
    expect(mc?.hooks).toEqual({ unsupported: 'multica 平台无 hooks 设置与挂载入口（Owner 2026-11-11）' });
  });

  it('完备性门禁：PLATFORM_IDS 每个平台要么五槽位齐全，要么显式 unsupported+reason', async () => {
    const { platforms } = await loadPlatforms(repoDir);
    expect(hooksCompletenessIssues(platforms, PLATFORM_IDS)).toEqual([]);
    for (const id of PLATFORM_IDS) {
      const def = platforms.find((p) => p.id === id);
      expect(platformHooksIssue(def ?? {})).toBeNull();
      if (id === 'claude-code') {
        expect(def?.hooks && 'unsupported' in def.hooks).toBe(false);
        expect(def?.hooks).toMatchObject({ host: expect.any(Object), events: expect.any(Object) });
      } else {
        expect(def?.hooks && 'unsupported' in def.hooks).toBe(true);
      }
    }
  });

  it('完备性门禁 FAIL 场景：缺 hooks 段 / 平台未声明 / 缺任一槽位', async () => {
    const { platforms } = await loadPlatforms(repoDir);
    // 缺 hooks 段
    const stripped = platforms.map((p) => (p.id === 'multica' ? { id: p.id, label: p.label, kinds: p.kinds } : p));
    const missingHooks = hooksCompletenessIssues(stripped, PLATFORM_IDS);
    expect(missingHooks).toHaveLength(1);
    expect(missingHooks[0]).toContain('multica');
    expect(missingHooks[0]).toContain('hooks');
    // 平台在 platforms.d 未声明
    const withoutMultica = platforms.filter((p) => p.id !== 'multica');
    const missingPlatform = hooksCompletenessIssues(withoutMultica, PLATFORM_IDS);
    expect(missingPlatform).toHaveLength(1);
    expect(missingPlatform[0]).toContain('multica');
    // 缺任一槽位均 FAIL
    for (const slot of ['host', 'events', 'payload', 'installer', 'channel'] as const) {
      const hooks: Record<string, unknown> = structuredClone(FULL_HOOKS);
      delete hooks[slot];
      expect(platformHooksIssue({ hooks } as unknown as PlatformDef)).toContain(slot);
    }
  });

  it('运行期形状校验：合法完整 / 合法 unsupported 通过并保留 hooks 段', async () => {
    const dir = join(fixtureDir, 'valid');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'a.yaml'), yamlWithHooks('full-fixture', `${FULL_HOOKS_YAML}\n`));
    await writeFile(join(dir, 'b.yaml'), yamlWithHooks('unsup-fixture', '  unsupported: "无 hooks 入口"\n'));
    const { platforms, diagnostics } = await loadPlatforms(dir);
    expect(diagnostics).toEqual([]);
    expect(platforms.map((p) => p.id)).toEqual(['full-fixture', 'unsup-fixture']);
    expect(platforms[0].hooks).toEqual(FULL_HOOKS);
    expect(platforms[1].hooks).toEqual({ unsupported: '无 hooks 入口' });
  });

  it('运行期形状校验：负样本（缺槽位 / 子字段为空 / unsupported 无 reason / 五槽位与 unsupported 并存 / 两者都缺）被拒', async () => {
    const dir = join(fixtureDir, 'bad');
    await mkdir(dir, { recursive: true });
    const cases: Array<[string, string]> = [
      ['missing-slot', `${FULL_HOOKS_YAML.split('\n').slice(1).join('\n')}\n`], // 缺 host
      ['empty-subfield', FULL_HOOKS_YAML.replace('path: "~/.host/settings.json"', 'path: ""') + '\n'],
      ['bad-events', FULL_HOOKS_YAML.replace('events: { PreToolUse: PreToolUse }', 'events: {}') + '\n'],
      ['unsupported-no-reason', '  unsupported: ""\n'],
      ['unsupported-blank-reason', '  unsupported: "   "\n'],
      ['mixed', `  unsupported: "不支持"\n${FULL_HOOKS_YAML}\n`],
      ['both-missing', '  {}\n'],
    ];
    for (const [name, hooksYaml] of cases) {
      await writeFile(join(dir, `${name}.yaml`), yamlWithHooks(`bad-${name}`, hooksYaml));
    }
    const { platforms, diagnostics } = await loadPlatforms(dir);
    // 坏文件全部跳过：无有效平台时 loadPlatforms 回退默认平台
    expect(platforms.some((p) => p.id.startsWith('bad-'))).toBe(false);
    expect(diagnostics).toHaveLength(cases.length);
    expect(diagnostics.every((d) => d.level === 'error' && d.message.includes('结构违规'))).toBe(true);
    // 每个负样本单独对应一个诊断
    for (const [name] of cases) {
      expect(diagnostics.some((d) => d.path?.endsWith(`${name}.yaml`))).toBe(true);
    }
    // hooksDefIssue 直接调用口径一致
    expect(hooksDefIssue({ unsupported: '不支持', host: FULL_HOOKS.host })).toContain('不得同时');
    expect(hooksDefIssue({})).toContain('缺失');
  });
});
