import { readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { editRegistryPlatforms, spliceAgentInstructions } from '@forge/collectors';
import {
  clipOutput,
  resolveContent,
  rewriteStoreRecord,
  runCommandWithContent,
  trashStoreRecord,
  writeFileWithBackup,
} from '@forge/collectors';
import type { RegistryState, ReconcileItem, StoreRecord, WriteStep } from '@forge/collectors';

export interface ExecResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

export interface ReconcileExecDeps {
  exec: (cmd: string, args: string[], timeoutMs: number) => Promise<ExecResult>;
  dryRun?: boolean;
  /** 库目录（store-write 采纳动作必需） */
  storeDir?: string;
  /** 库内真源副本（ContentRef.from='store' 时解析内容用） */
  storeRecords?: Map<string, StoreRecord>;
}

export interface ReconcileActionResult {
  /** ok=执行成功；invalid=动作 id 不存在或不可执行（4xx）；failed=执行中断（200 + ok:false） */
  status: 'ok' | 'invalid' | 'failed';
  ok: boolean;
  output: string;
  steps: WriteStep[];
}

const COMMAND_TIMEOUT_MS = 60_000;
const OUTPUT_LIMIT = 800;

/** 兼容旧导出名：内容解析已迁至共享原语 resolveContent（platforms/executors.ts） */
export const resolveReconcileContent = resolveContent;

/** 可写路径白名单：当前 state 里已登记的资产源路径 + 物化样本路径（客户端无法注入路径） */
function writablePaths(state: RegistryState): Set<string> {
  const out = new Set<string>();
  for (const a of state.assets) if (isAbsolute(a.source.path)) out.add(a.source.path);
  const samplesAsset = state.assets.find((a) => a.id === 'custom:multica-materialized-instructions');
  const samples = ((samplesAsset?.payload as { samples?: Array<{ path: string }> } | undefined)?.samples) ?? [];
  for (const s of samples) if (isAbsolute(s.path)) out.add(s.path);
  return out;
}

function clip(text: string): string {
  return clipOutput(text, OUTPUT_LIMIT);
}

async function runFileWrite(step: Extract<WriteStep, { type: 'file-write' }>, state: RegistryState, deps: ReconcileExecDeps): Promise<string> {
  if (!writablePaths(state).has(step.path)) {
    throw new Error(`拒绝写入：${step.path} 不是当前采集到的资产路径`);
  }
  const content = resolveContent(step.contentFrom, state, deps.storeRecords);
  if (content === null) throw new Error(`内容不可用：${step.contentFrom.assetId} 的 ${step.contentFrom.field} 为空（from=${step.contentFrom.from ?? 'state'}）`);
  let finalContent = content;
  if (step.preserveMulticaPrefix) {
    // 保留 multica harness 前后段，只替换嵌入的 instructions 块
    const existing = await readFile(step.path, 'utf8').catch(() => '');
    finalContent = spliceAgentInstructions(existing, content);
  }
  if (deps.dryRun) return `[dry-run] 将写入 ${step.path}（${Buffer.byteLength(finalContent)} 字节）`;
  const backup = await writeFileWithBackup(step.path, finalContent);
  const backupNote = backup ? `，原文件备份 ${backup}` : '（新建文件，无需备份）';
  return `已写入 ${step.path}（${Buffer.byteLength(finalContent)} 字节${backupNote}）`;
}

/** 采纳生产：以当前采集资产重写库内副本（原语先备份旧记录） */
async function runStoreWrite(step: Extract<WriteStep, { type: 'store-write' }>, state: RegistryState, deps: ReconcileExecDeps): Promise<string> {
  if (!deps.storeDir) throw new Error('storeDir 未配置，无法写库');
  const asset = state.assets.find((a) => a.id === step.assetId);
  if (!asset) throw new Error(`资产不在当前采集中：${step.assetId}`);
  if (deps.dryRun) return `[dry-run] 将以生产内容重写库内副本 ${step.assetId}（指纹重算）`;
  const backupName = await rewriteStoreRecord(deps.storeDir, asset, deps.storeRecords?.get(step.assetId));
  const backupNote = backupName ? `，旧副本备份 ${backupName}` : '';
  return `已采纳生产进库：${step.assetId}（指纹重算${backupNote}）`;
}

/** 孤儿裁决：清空名册记录（备份到 .trash 后删除，可回捞） */
async function runStoreDelete(step: Extract<WriteStep, { type: 'store-delete' }>, deps: ReconcileExecDeps): Promise<string> {
  if (!deps.storeDir) throw new Error('storeDir 未配置，无法清册');
  if (deps.dryRun) return `[dry-run] 将删除库内记录 ${step.assetId}（备份到 .trash）`;
  const trashName = await trashStoreRecord(deps.storeDir, step.assetId);
  if (!trashName) return `库记录不存在（已清）：${step.assetId}`;
  return `已清名册：${step.assetId}（旧记录备份 ${trashName}）`;
}

async function runCommand(step: Extract<WriteStep, { type: 'command' }>, state: RegistryState, deps: ReconcileExecDeps): Promise<string> {
  const content = step.contentFrom ? resolveContent(step.contentFrom, state, deps.storeRecords) : null;
  const r = await runCommandWithContent(step.cmd, content, { exec: deps.exec, timeoutMs: COMMAND_TIMEOUT_MS, dryRun: deps.dryRun });
  if (!r.executed) return `[dry-run] ${r.display}`;
  const tail = clip(`${r.stdout}${r.stderr}`);
  if (!r.ok) throw new Error(`命令失败：${r.display}${tail ? `\n${tail}` : ''}`);
  return `已执行 ${r.display}${tail ? `\n${tail}` : ''}`;
}

/**
 * 执行对账动作。item/actionId 由调用端从服务端重算的报告里解析，steps 不来自客户端。
 * 逐步骤执行，任一步失败即停并回报已执行内容。
 */
export async function executeReconcileAction(
  item: ReconcileItem,
  actionId: string,
  state: RegistryState,
  deps: ReconcileExecDeps
): Promise<ReconcileActionResult> {
  const action = item.actions.find((a) => a.id === actionId);
  if (!action) return { status: 'invalid', ok: false, output: `动作不存在：${actionId}`, steps: [] };
  if (!action.executable) {
    return { status: 'invalid', ok: false, output: action.note ?? '该方向没有安全的自动执行路径，请按提示手动处理', steps: [] };
  }
  const lines: string[] = [];
  for (const step of action.steps) {
    try {
      if (step.type === 'registry-edit') {
        if (deps.dryRun) {
          lines.push(`[dry-run] registry-edit ${step.op} ${step.platform} → ${step.entryId}（${step.file}）`);
        } else {
          const next = await editRegistryPlatforms(step.file, step.entryId, step.op, step.platform);
          lines.push(`已更新 ${step.file}：${step.entryId}.platforms = [${next.join(', ')}]`);
        }
      } else if (step.type === 'file-write') {
        lines.push(await runFileWrite(step, state, deps));
      } else if (step.type === 'store-write') {
        lines.push(await runStoreWrite(step, state, deps));
      } else if (step.type === 'store-delete') {
        lines.push(await runStoreDelete(step, deps));
      } else {
        lines.push(await runCommand(step, state, deps));
      }
    } catch (e) {
      return { status: 'failed', ok: false, output: clip([...lines, `失败：${String(e)}`].join('\n')), steps: action.steps };
    }
  }
  return { status: 'ok', ok: true, output: clip(lines.join('\n')), steps: action.steps };
}
