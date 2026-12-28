// 迁移引擎服务端接线（Phase 4 批 6）：@forge/migrate 的 plan/apply/rollback 挂到 HTTP 面。
// 输入组装：源资产 = 已声明（declared，ADR-0011 唯一归属标签）、有正文、platforms 含源平台、
// 不在目标平台（目标平台上的同名资产是「目标侧现状」而非迁移源）；
// 目标状态 = 平台侧同名资产（规范化名匹配）的 content + platformId。
// 步骤永远服务端生成（plan 内含），客户端只提交 op/targetPlatform/assets/confirm。
import { join } from 'node:path';
import {
  buildMigrationPlan,
  applyPlan,
  rollback,
  type MigrateAssetLite,
  type MigrationPlan,
  type MigrationTargetState,
} from '@forge/migrate';
import type { RegistryState } from '@forge/collectors';
import { isDeclared } from './declared.js';

const MIGRATABLE_KINDS = new Set(['skill', 'instruction', 'agent']);

const norm = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '');

function contentFieldOf(kind: string): string | undefined {
  if (kind === 'agent') return 'instructions';
  if (kind === 'skill' || kind === 'instruction') return 'content';
  return undefined;
}

export interface MigrateInputs {
  assets: MigrateAssetLite[];
  target: MigrationTargetState;
}

/** 源资产 × 目标侧现状（按目标平台组装；assets 过滤可选） */
export function buildMigrateInputs(state: RegistryState, targetPlatform: string, assetIds?: string[]): MigrateInputs {
  const filter = assetIds && assetIds.length > 0 ? new Set(assetIds) : null;
  const onTarget = new Map<string, { content?: string; platformId?: string }>();
  for (const a of state.assets) {
    if (!a.platforms.includes(targetPlatform)) continue;
    const field = contentFieldOf(a.kind);
    if (!field) continue;
    const content = (a.payload as Record<string, unknown>)[field];
    const platformId = (a.payload as { platformId?: string }).platformId;
    onTarget.set(norm(a.name), {
      ...(typeof content === 'string' ? { content } : {}),
      ...(platformId ? { platformId } : {}),
    });
  }
  const assets: MigrateAssetLite[] = [];
  for (const a of state.assets) {
    if (!isDeclared(a)) continue;
    if (!MIGRATABLE_KINDS.has(a.kind)) continue;
    if (a.platforms.includes(targetPlatform)) continue; // 已在目标平台的不做迁移源
    const field = contentFieldOf(a.kind);
    if (!field) continue;
    const content = (a.payload as Record<string, unknown>)[field];
    if (filter && !filter.has(a.id)) continue;
    assets.push({
      id: a.id,
      kind: a.kind,
      name: a.name,
      platforms: [...a.platforms],
      path: a.source.path,
      ...(typeof content === 'string' ? { content } : {}),
    });
  }
  // 每个源资产带目标侧现状（同名匹配）
  const target: MigrationTargetState = {};
  for (const a of assets) {
    const hit = onTarget.get(norm(a.name));
    if (hit) target[a.id] = hit;
  }
  return { assets, target };
}

export interface MigrateExecDeps {
  state: RegistryState;
  auditDir: string;
  exec?: (cmd: string[], timeoutMs: number) => Promise<{ ok: boolean; stdout: string; stderr: string }>;
}

export interface MigrateOpInput {
  op: 'plan' | 'apply' | 'rollback';
  targetPlatform?: string;
  assets?: string[];
  confirm?: boolean;
  dryRun?: boolean;
  auditId?: string;
}

export interface MigrateResult {
  status: 'ok' | 'invalid' | 'not-found';
  ok: boolean;
  output: string;
  plan?: MigrationPlan;
  result?: Awaited<ReturnType<typeof applyPlan>>;
}

export async function executeMigrate(input: MigrateOpInput, deps: MigrateExecDeps): Promise<MigrateResult> {
  if (input.op === 'rollback') {
    if (input.confirm !== true) return { status: 'invalid', ok: false, output: '写操作需要显式确认：confirm=true' };
    if (!input.auditId) return { status: 'invalid', ok: false, output: 'auditId 必填' };
    const r = await rollback(input.auditId, { auditDir: deps.auditDir });
    return { status: r.ok ? 'ok' : 'invalid', ok: r.ok, output: r.output, result: r as never };
  }
  const tp = (input.targetPlatform ?? '').trim();
  if (!tp || !['claude-code', 'multica'].includes(tp)) {
    return { status: 'invalid', ok: false, output: 'targetPlatform 必填（claude-code | multica）' };
  }
  const { assets, target } = buildMigrateInputs(deps.state, tp, input.assets);
  const plan = buildMigrationPlan(
    { assets, targetPlatform: tp as 'claude-code' | 'multica' },
    { target }
  );
  if (input.op === 'plan') {
    return { status: 'ok', ok: true, output: `计划 ${plan.id}：${plan.summary.total} 项（create ${plan.summary.create} / update ${plan.summary.update} / skip ${plan.summary.skip} / unsupported ${plan.summary.unsupported}）`, plan };
  }
  // apply
  if (input.confirm !== true) return { status: 'invalid', ok: false, output: '写操作需要显式确认：confirm=true' };
  const result = await applyPlan(plan, {
    content: (assetId) => {
      const a = deps.state.assets.find((x) => x.id === assetId);
      if (!a) return null;
      const field = contentFieldOf(a.kind);
      const v = field ? (a.payload as Record<string, unknown>)[field] : undefined;
      return typeof v === 'string' ? v : null;
    },
    exec: deps.exec ?? (async () => ({ ok: false, stdout: '', stderr: 'exec 未配置' })),
    auditDir: deps.auditDir,
    dryRun: input.dryRun === true,
  });
  return {
    status: 'ok',
    ok: result.ok,
    output: `${result.dryRun ? '[dry-run] ' : ''}迁移 ${result.ok ? '完成' : '中断'}：${result.results.filter((x) => x.ok).length}/${result.results.length} 成功（auditId=${result.auditId}）`,
    plan,
    result,
  };
}

export function migrateAuditDir(devforgeRoot: string): string {
  return join(devforgeRoot, 'console', 'state', 'migrate-audit');
}
