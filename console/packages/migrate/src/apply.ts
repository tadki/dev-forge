// 迁移引擎 MVP · 执行层（Phase 4 批 4）：
// applyPlan(plan, deps)：按 plan.items 逐步骤执行（file-write 备份→写；command 代入 {content} 后 exec），
//   任一步失败即停（此前步骤的产出保留，备份全部记录 → 可 rollback）；
//   dry-run 不落盘不执行不写审计。审计回执 = auditDir/<auditId>.json（含全部备份引用，回滚凭据）。
// rollback(auditId, deps)：按回执逆序恢复备份；无备份（新建文件）→ 删除；command 步骤不可自动回滚（回执注明）。
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { WriteStep } from '@forge/collectors';
import type { MigrationPlan } from './plan.js';

export interface ApplyDeps {
  /** WriteStep.contentFrom 的内容解析（服务端唯一内容来源，客户端不可注入内容） */
  content: (assetId: string, field: string) => string | null;
  exec: (cmd: string[], timeoutMs: number) => Promise<{ ok: boolean; stdout: string; stderr: string }>;
  /** 审计回执目录（机器本地，如 ~/.local/share/dev-forge/migrate-audit/） */
  auditDir: string;
  dryRun?: boolean;
  timeoutMs?: number;
  now?: () => Date;
}

export interface ApplyBackupRef {
  /** 写入目标 */
  path: string;
  /** 备份文件路径；null = 目标原本不存在（新建），回滚时删除 */
  backup: string | null;
}

export interface MigrationApplyResult {
  auditId: string;
  planId: string;
  targetPlatform: string;
  ok: boolean;
  dryRun: boolean;
  results: Array<{ assetId: string; ok: boolean; output: string }>;
  backups: ApplyBackupRef[];
  /** 不可自动回滚的步骤类型（command）计数，rollback 时提示 */
  irreversibleSteps: number;
}

export interface RollbackResult {
  ok: boolean;
  output: string;
  restored: number;
  deleted: number;
  irreversible: number;
}

const CMD_TIMEOUT_MS = 60_000;
const OUTPUT_LIMIT = 400;

function clip(text: string): string {
  const t = text.trim();
  return t.length <= OUTPUT_LIMIT ? t : `${t.slice(0, OUTPUT_LIMIT)}…`;
}

interface AuditRecord {
  auditId: string;
  planId: string;
  targetPlatform: string;
  startedAt: string;
  finishedAt: string;
  ok: boolean;
  results: MigrationApplyResult['results'];
  backups: ApplyBackupRef[];
  irreversibleSteps: number;
  rolledBackAt?: string;
}

async function runStep(
  step: WriteStep,
  deps: ApplyDeps,
  dryRun: boolean,
  backups: ApplyBackupRef[]
): Promise<string> {
  if (step.type === 'file-write') {
    const content = deps.content(step.contentFrom.assetId, step.contentFrom.field);
    if (content === null) throw new Error(`内容不可用：${step.contentFrom.assetId} 的 ${step.contentFrom.field} 为空`);
    if (dryRun) return `[dry-run] 将写入 ${step.path}（${Buffer.byteLength(content)} 字节）`;
    let backup: string | null = null;
    if (existsSync(step.path)) {
      backup = `${step.path}.forge-bak-${Date.now()}`;
      await copyFile(step.path, backup);
    } else {
      await mkdir(dirname(step.path), { recursive: true });
    }
    await writeFile(step.path, content, 'utf8');
    backups.push({ path: step.path, backup });
    return `已写入 ${step.path}（${Buffer.byteLength(content)} 字节${backup ? `，原文件备份 ${backup}` : '，新建文件'}）`;
  }
  if (step.type === 'command') {
    const resolved = step.cmd.map((arg) => {
      if (arg !== '{content}') return arg;
      if (!step.contentFrom) throw new Error('命令内容占位 {content} 无 contentFrom 可解析');
      const c = deps.content(step.contentFrom.assetId, step.contentFrom.field);
      if (c === null) throw new Error(`命令内容占位 {content} 无法解析：${step.contentFrom.assetId}.${step.contentFrom.field}`);
      return c;
    });
    const displayArgs = resolved.slice(1).map((arg, i) => (step.cmd[i + 1] === '{content}' ? `<${arg.length} 字符>` : arg));
    const display = clip([resolved[0], ...displayArgs].join(' '));
    if (dryRun) return `[dry-run] ${display}`;
    const r = await deps.exec(resolved, deps.timeoutMs ?? CMD_TIMEOUT_MS);
    if (!r.ok) throw new Error(`命令失败：${display}${r.stdout || r.stderr ? `\n${clip(`${r.stdout}${r.stderr}`)}` : ''}`);
    return `已执行 ${display}${r.stdout ? `\n${clip(r.stdout)}` : ''}`;
  }
  throw new Error(`不支持的步骤类型：${(step as { type: string }).type}`);
}

/** 逐项执行计划；跳过无步骤项（skip/unsupported 报告原因）；失败即停，审计回执总是落盘（dry-run 除外）。 */
export async function applyPlan(plan: MigrationPlan, deps: ApplyDeps): Promise<MigrationApplyResult> {
  const dryRun = deps.dryRun === true;
  const now = () => (deps.now ? deps.now() : new Date());
  const auditId = `${now().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`;
  const results: MigrationApplyResult['results'] = [];
  const backups: ApplyBackupRef[] = [];
  let irreversibleSteps = 0;
  let aborted = false;

  for (const item of plan.items) {
    if (item.steps.length === 0) {
      const reason = item.action === 'skip'
        ? 'skip：目标侧内容一致，无需迁移'
        : `unsupported：${item.reason ?? '无可用写通道'}`;
      results.push({ assetId: item.assetId, ok: true, output: reason });
      continue;
    }
    if (aborted) continue;
    for (const step of item.steps) {
      try {
        const output = await runStep(step, deps, dryRun, backups);
        if (step.type === 'command') irreversibleSteps++;
        results.push({ assetId: item.assetId, ok: true, output });
      } catch (e) {
        results.push({ assetId: item.assetId, ok: false, output: clip(`失败：${String(e)}`) });
        aborted = true;
        break;
      }
    }
  }

  const ok = !aborted;
  if (!dryRun) {
    const record: AuditRecord = {
      auditId,
      planId: plan.id,
      targetPlatform: plan.targetPlatform,
      startedAt: now().toISOString(),
      finishedAt: now().toISOString(),
      ok,
      results,
      backups,
      irreversibleSteps,
    };
    await mkdir(deps.auditDir, { recursive: true });
    await writeFile(join(deps.auditDir, `${auditId}.json`), JSON.stringify(record, null, 2), 'utf8');
  }
  return {
    auditId,
    planId: plan.id,
    targetPlatform: plan.targetPlatform,
    ok,
    dryRun,
    results,
    backups,
    irreversibleSteps,
  };
}

/** 按审计回执回滚：逆序恢复备份 / 删除新建文件；command 步骤不可自动回滚（仅提示）。 */
export async function rollback(auditId: string, deps: { auditDir: string }): Promise<RollbackResult> {
  const file = join(deps.auditDir, `${auditId}.json`);
  let record: AuditRecord;
  try {
    record = JSON.parse(await readFile(file, 'utf8')) as AuditRecord;
  } catch {
    return { ok: false, output: `审计回执不存在或不可读：${auditId}`, restored: 0, deleted: 0, irreversible: 0 };
  }
  if (record.rolledBackAt) {
    return { ok: false, output: `该回执已回滚过（${record.rolledBackAt}），拒绝重复回滚`, restored: 0, deleted: 0, irreversible: record.irreversibleSteps };
  }
  let restored = 0;
  let deleted = 0;
  for (const b of [...record.backups].reverse()) {
    try {
      if (b.backup && existsSync(b.backup)) {
        await copyFile(b.backup, b.path);
        restored++;
      } else if (existsSync(b.path)) {
        await rm(b.path, { force: true });
        deleted++;
      }
    } catch {
      /* 单文件恢复失败不中断整体回滚，计数如实报告 */
    }
  }
  record.rolledBackAt = new Date().toISOString();
  await writeFile(file, JSON.stringify(record, null, 2), 'utf8');
  const irreversible = record.irreversibleSteps;
  return {
    ok: true,
    output: `回滚完成：恢复 ${restored} 个文件，删除 ${deleted} 个新建文件${irreversible > 0 ? `；${irreversible} 个平台命令步骤不可自动回滚（如需请手动在平台侧恢复）` : ''}`,
    restored,
    deleted,
    irreversible,
  };
}
