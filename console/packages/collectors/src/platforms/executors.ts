// 写执行原语（Owner 2026-12-18 契约 docs/refactor/module-contracts.md）：
// 备份→写文件 / {content} 代入→执行命令 / store 重写与清册——4 处调用方（reconcile-action / asset-content-action /
// declare-action / migrate apply）不再各自实现备份与命令代入；安全校验（白名单、preserveMulticaPrefix、dry-run 语义）仍在调用方。
import { copyFile, mkdir, rename, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { Asset } from '@forge/schema';
import type { ContentRef } from '../scan/reconcile.js';
import type { RegistryState } from '../store/registry.js';
import type { StoreRecord } from '../store/first-party-store.js';
import { writeStoreRecord, storeFileName } from '../store/first-party-store.js';

/** 输出截断（执行器共用的展示限宽：超限截断加 …） */
export function clipOutput(text: string, limit: number): string {
  const trimmed = text.trim();
  return trimmed.length <= limit ? trimmed : `${trimmed.slice(0, limit)}…`;
}

/**
 * 备份→写文件原语：目标存在 → 先 copyFile 到 `.forge-bak-<ts>` 再写入；目标不存在 → 建父目录后新建。
 * 返回备份路径（null = 新建文件）。copyFile 失败不阻断写入（沿用原 reconcile/asset-content 的容错语义）。
 */
export async function writeFileWithBackup(path: string, content: string): Promise<string | null> {
  if (existsSync(path)) {
    let backup: string | null = `${path}.forge-bak-${Date.now()}`;
    try {
      await copyFile(path, backup);
    } catch {
      backup = null;
    }
    await writeFile(path, content, 'utf8');
    return backup;
  }
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content, 'utf8');
  return null;
}

/** 从当前 state 的资产 payload（默认）或库内副本（from='store'）解析同步内容（服务端唯一内容来源） */
export function resolveContent(ref: ContentRef, state: RegistryState, storeRecords?: Map<string, StoreRecord>): string | null {
  const asset = ref.from === 'store' ? storeRecords?.get(ref.assetId)?.asset : state.assets.find((a) => a.id === ref.assetId);
  if (!asset) return null;
  const payload = asset.payload as Record<string, unknown>;
  if (ref.field === 'content' || ref.field === 'instructions') {
    // autopilot-registration 无 payload.content，可写正文是 payload.description（defaultContentField 归一到 'content'）
    const key = ref.field === 'content' && asset.kind === 'autopilot-registration' ? 'description' : ref.field;
    const value = payload[key];
    return typeof value === 'string' ? value : null;
  }
  const samples = (payload.samples as Array<{ agent: string; body: string }> | undefined) ?? [];
  const sample = samples.find((s) => ref.agent && s.agent.toLowerCase() === ref.agent.toLowerCase());
  return sample?.body ?? null;
}

export interface CommandDeps {
  exec: (cmd: string, args: string[], timeoutMs: number) => Promise<{ ok: boolean; stdout: string; stderr: string }>;
  timeoutMs?: number;
  dryRun?: boolean;
}

/** 命令执行结果：argv = {content} 已代入；display = 掩码展示串（{content} 位置显示 <N 字符>） */
export interface CommandOutcome {
  argv: string[];
  display: string;
  /** false = dry-run（未执行，ok 恒 true） */
  executed: boolean;
  ok: boolean;
  stdout: string;
  stderr: string;
}

/**
 * 命令执行原语：argv 里的 '{content}' 占位替换为 content 后执行；dry-run 只回显掩码命令。
 * 存在 {content} 占位但 content 为 null → throw '命令内容占位 {content} 无法解析'。
 */
export async function runCommandWithContent(cmd: string[], content: string | null, deps: CommandDeps): Promise<CommandOutcome> {
  const argv = cmd.map((arg) => {
    if (arg !== '{content}') return arg;
    if (content === null) throw new Error('命令内容占位 {content} 无法解析');
    return content;
  });
  const display = [cmd[0], ...cmd.slice(1).map((arg, i) => (arg === '{content}' ? `<${argv[i + 1].length} 字符>` : arg))].join(' ');
  const r = deps.dryRun ? { ok: true, stdout: '', stderr: '' } : await deps.exec(argv[0], argv.slice(1), deps.timeoutMs ?? 60_000);
  return { argv, display, executed: !deps.dryRun, ok: r.ok, stdout: r.stdout, stderr: r.stderr };
}

/** 库内真源副本重写（writeStoreRecord 前先备份旧记录文件）；返回备份文件名（null = 无旧记录） */
export async function rewriteStoreRecord(storeDir: string, asset: Asset, prev?: StoreRecord): Promise<string | null> {
  const target = join(storeDir, storeFileName(asset.id));
  let backupName: string | null = null;
  if (existsSync(target)) {
    const backup = `${target}.forge-bak-${Date.now()}`;
    await copyFile(target, backup);
    backupName = basename(backup);
  }
  await writeStoreRecord(storeDir, asset, prev);
  return backupName;
}

/** 孤儿裁决：清空名册记录（备份到 .trash 后删除，可回捞）；返回 .trash 内备份名（null = 记录本来不存在） */
export async function trashStoreRecord(storeDir: string, assetId: string): Promise<string | null> {
  const target = join(storeDir, storeFileName(assetId));
  if (!existsSync(target)) return null;
  const trashDir = join(storeDir, '.trash');
  await mkdir(trashDir, { recursive: true });
  const trash = join(trashDir, `${basename(target)}.bak-${Date.now()}`);
  await rename(target, trash);
  return basename(trash);
}
