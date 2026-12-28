import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Asset } from '@forge/schema';
import { clipOutput, resolveContent, rewriteStoreRecord, runCommandWithContent, trashStoreRecord, writeFileWithBackup } from './executors.js';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'forge-executors-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const mkAsset = (id: string): Asset => ({
  id,
  kind: 'skill',
  name: id,
  summary: '',
  attach: { level: 'user' },
  enforcement: 'enforced',
  platforms: [],

  tags: [],
  enabled: true,
  source: { collector: 'test', path: `/tmp/${id}` },
  payload: { content: 'body' },
});

describe('writeFileWithBackup', () => {
  it('已有文件：先备份 .forge-bak-<ts> 再写入，返回备份路径', async () => {
    const target = join(dir, 'a.md');
    await writeFile(target, 'old', 'utf8');
    const backup = await writeFileWithBackup(target, 'new');
    expect(backup?.startsWith(`${target}.forge-bak-`)).toBe(true);
    expect(await readFile(target, 'utf8')).toBe('new');
    expect(await readFile(backup!, 'utf8')).toBe('old');
  });
  it('新建文件：建父目录写入，无备份', async () => {
    const target = join(dir, 'sub', 'nested', 'b.md');
    expect(await writeFileWithBackup(target, 'fresh')).toBeNull();
    expect(await readFile(target, 'utf8')).toBe('fresh');
  });
});

describe('runCommandWithContent', () => {
  it('{content} 代入 argv，display 掩码不泄露内容；调用 exec', async () => {
    const calls: string[][] = [];
    const r = await runCommandWithContent(
      ['multica', 'agent', 'update', 'f1', '--instructions', '{content}'],
      'SECRET BODY',
      { exec: async (c, a) => (calls.push([c, ...a]), { ok: true, stdout: 'ok', stderr: '' }) }
    );
    expect(calls[0]).toEqual(['multica', 'agent', 'update', 'f1', '--instructions', 'SECRET BODY']);
    expect(r.display).toBe('multica agent update f1 --instructions <11 字符>');
    expect(r.executed).toBe(true);
    expect(r.ok).toBe(true);
  });
  it('dry-run：不调用 exec，executed=false', async () => {
    let called = 0;
    const r = await runCommandWithContent(['x', '{content}'], 'abc', { dryRun: true, exec: async () => (called++, { ok: true, stdout: '', stderr: '' }) });
    expect(called).toBe(0);
    expect(r.executed).toBe(false);
    expect(r.argv).toEqual(['x', 'abc']);
  });
  it('有 {content} 占位而内容为 null → 抛错', async () => {
    await expect(runCommandWithContent(['x', '{content}'], null, { exec: async () => ({ ok: true, stdout: '', stderr: '' }) })).rejects.toThrow('无法解析');
  });
});

describe('resolveContent', () => {
  it('autopilot-registration 的 content 槽位映射到 payload.description；其余 kind 仍读 payload[field]', () => {
    const ap: Asset = {
      ...mkAsset('autopilot-registration:multica-abc'),
      kind: 'autopilot-registration',
      payload: { platformId: 'ap-1', description: '巡逻描述' },
    };
    const state = { assets: [ap] } as unknown as Parameters<typeof resolveContent>[1];
    expect(resolveContent({ assetId: ap.id, field: 'content' }, state)).toBe('巡逻描述');
    const skill = mkAsset('skill:s');
    const state2 = { assets: [skill] } as unknown as Parameters<typeof resolveContent>[1];
    expect(resolveContent({ assetId: skill.id, field: 'content' }, state2)).toBe('body');
  });
});

describe('clipOutput / store 原语', () => {
  it('clipOutput 超限截断加 …', () => {
    expect(clipOutput('  hi  ', 10)).toBe('hi');
    expect(clipOutput('abcdef', 3)).toBe('abc…');
  });
  it('rewriteStoreRecord：无旧记录不备份；已有记录备份后重写', async () => {
    const a = mkAsset('skill:s');
    expect(await rewriteStoreRecord(dir, a)).toBeNull();
    const backup = await rewriteStoreRecord(dir, a);
    expect(backup).toMatch(/^skill_s-[0-9a-f]+\.json\.forge-bak-\d+$/);
    expect((await readdir(dir)).filter((f) => f.includes('.forge-bak-'))).toHaveLength(1);
  });
  it('trashStoreRecord：记录不存在返回 null；存在则移入 .trash 并返回备份名', async () => {
    const a = mkAsset('skill:gone');
    expect(await trashStoreRecord(dir, a.id)).toBeNull();
    await rewriteStoreRecord(dir, a);
    const name = await trashStoreRecord(dir, a.id);
    expect(name).toMatch(/^skill_gone-[0-9a-f]+\.json\.bak-\d+$/);
    expect(existsSync(join(dir, '.trash', name!))).toBe(true);
  });
});
