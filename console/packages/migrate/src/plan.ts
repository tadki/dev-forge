// 迁移引擎 MVP · 计划层（Phase 4 批 4；设计见 docs/refactor/migration.md「packages/migrate 接口草案」）：
// 输入：选中的真源资产（lite，正文随 content 字段带出）+ 目标平台 + 目标侧现状（target map + platformId 表）。
// 输出：MigrationPlan（纯对象，不碰磁盘、不执行命令）——apply 层只认 plan 里的 steps。
//
// 动作判定（按平台能力矩阵 / platforms.d 的 write 通道）：
// - 未知平台 / kind 不适用（applicable:false，reason = note）/ write.type='none'（reason = advice）→ unsupported
// - file-write 通道：目标侧无内容 → create（写 a.path）；同内容 → skip；不同 → update（带 splitDiff）
// - command 通道：platformId 缺失 → unsupported（目标侧无对象时 reason 指明「平台对象不存在」；
//   有对象缺 id 时指明「未找到 platformId」）；有 id → update/create + {platformId} 已代入的 command
// WriteStep 复用 collectors scan/reconcile 的步骤模型（file-write/command），执行端同构。
import { createHash } from 'node:crypto';
import {
  DEFAULT_PLATFORMS,
  splitDiff,
  type PlatformDef,
  type SplitRow,
  type WriteStep,
} from '@forge/collectors';

/** 迁移输入：真源资产的最小视图（由 server 从采集 state / store 组装） */
export interface MigrateAssetLite {
  id: string;
  kind: string;
  name: string;
  /** 资产自身 platforms 声明（迁移方向按 targetPlatform 单侧解析，不影响判定；保留供 UI 展示） */
  platforms: string[];
  /** 资产源路径（file-write 步骤的落点：claude-code 侧直接写这个路径） */
  path: string;
  /** 迁移正文（skill/instruction → content；agent → instructions） */
  content?: string;
  /** 调用方快捷：目标侧已有内容（等价于 target[assetId].content） */
  targetContent?: string;
}

export interface MigrationRequest {
  assets: MigrateAssetLite[];
  targetPlatform: 'claude-code' | 'multica';
}

export type MigrationAction = 'create' | 'update' | 'skip' | 'unsupported';

export interface MigrationPlanItem {
  assetId: string;
  kind: string;
  action: MigrationAction;
  reason?: string;
  /** update 动作且两侧有文本时提供：left=目标侧现状 / right=迁移内容 */
  diff?: SplitRow[];
  steps: WriteStep[];
}

export interface MigrationPlan {
  /** 确定性 id（同输入同 id；server 端用于幂等/缓存） */
  id: string;
  targetPlatform: string;
  items: MigrationPlanItem[];
  createdAt: string;
  summary: Record<MigrationAction, number> & { total: number };
}

/** 目标侧现状：assetId → { content?, platformId? }（platformId 为平台对象 id，command 通道代入） */
export interface MigrationTargetState {
  [assetId: string]: { content?: string; platformId?: string };
}

export interface PlanDeps {
  platforms?: PlatformDef[];
  target: MigrationTargetState;
  /** assetId → platformId（优先于 target[assetId].platformId；调用方从平台清单解析） */
  platformIds?: Record<string, string>;
  now?: Date;
}

const CONTENT_FIELDS: Record<string, 'content' | 'instructions'> = {
  skill: 'content',
  instruction: 'content',
  agent: 'instructions',
};

function planId(platform: string, items: MigrationPlanItem[]): string {
  const h = createHash('sha256')
    .update(platform)
    .update('|')
    .update(items.map((i) => `${i.assetId}:${i.action}:${i.steps.length}`).join(';'))
    .digest('hex');
  return `${platform}-${h.slice(0, 12)}`;
}

function unsupported(item: Omit<MigrationPlanItem, 'action' | 'steps'>, reason: string): MigrationPlanItem {
  return { ...item, action: 'unsupported', reason, steps: [] };
}

/**
 * 构建迁移计划（纯函数）。逐资产：
 * 1. 目标平台 kind 契约：applicable / write 通道类型
 * 2. 内容比较：目标侧无 → create；同 → skip；异 → update（splitDiff，left=目标侧/right=迁移内容）
 * 3. 写通道：file-write 直写 a.path；command 代入 platformId 后出 {content} 占位命令
 *   （{content} 由执行端用 contentFrom 解析——与 reconcile 执行器同语义）
 */
export function buildMigrationPlan(req: MigrationRequest, deps: PlanDeps): MigrationPlan {
  const platforms = deps.platforms ?? DEFAULT_PLATFORMS;
  const platform = platforms.find((p) => p.id === req.targetPlatform);
  const items: MigrationPlanItem[] = [];

  for (const a of req.assets) {
    if (!platform) {
      items.push(unsupported({ assetId: a.id, kind: a.kind }, `未知目标平台：${req.targetPlatform}`));
      continue;
    }
    const kindDef = platform.kinds?.[a.kind];
    const existing = deps.target[a.id];
    const targetContent = existing?.content ?? a.targetContent;

    if (!kindDef || kindDef.applicable === false) {
      items.push(unsupported({ assetId: a.id, kind: a.kind }, kindDef?.note ?? `平台 ${platform.id} 未声明 kind ${a.kind}`));
      continue;
    }
    const contentField = CONTENT_FIELDS[a.kind] ?? 'content';
    const content = a.content;
    if (kindDef.write?.type === 'none') {
      items.push(unsupported({ assetId: a.id, kind: a.kind }, kindDef.write.advice));
      continue;
    }
    if (content === undefined) {
      items.push(unsupported({ assetId: a.id, kind: a.kind }, '资产缺迁移正文（content/instructions 为空）'));
      continue;
    }

    // 目标侧现状：无对象 → create；同内容 → skip；异内容 → update（diff）
    const isCreate = targetContent === undefined;
    if (!isCreate && content === targetContent) {
      items.push({ assetId: a.id, kind: a.kind, action: 'skip', steps: [] });
      continue;
    }
    const action: MigrationAction = isCreate ? 'create' : 'update';
    const diffPart = action === 'update' ? { diff: splitDiff(targetContent!, content) } : {};

    const write = kindDef.write!;
    if (write.type === 'command') {
      const pid = deps.platformIds?.[a.id] ?? existing?.platformId;
      if (!pid) {
        items.push(unsupported(
          { assetId: a.id, kind: a.kind },
          `未找到 platformId（${write.platformIdFrom ?? 'self'}）——${isCreate ? '平台对象不存在（写通道仅支持更新，需先在平台侧创建）' : '需在平台侧确认对象 id 后重试'}`
        ));
        continue;
      }
      const cmd = write.cmd.map((arg) => (arg === '{platformId}' ? pid : arg));
      items.push({
        assetId: a.id,
        kind: a.kind,
        action,
        ...diffPart,
        steps: [{ type: 'command', cmd, note: `${platform.label ?? platform.id} 写通道`, contentFrom: { assetId: a.id, field: contentField } }],
      });
      continue;
    }
    // file-write 通道（无 platformId 依赖）
    items.push({
      assetId: a.id,
      kind: a.kind,
      action,
      ...diffPart,
      steps: [{ type: 'file-write', path: a.path, contentFrom: { assetId: a.id, field: contentField } }],
    });
  }

  const summary = {
    create: items.filter((i) => i.action === 'create').length,
    update: items.filter((i) => i.action === 'update').length,
    skip: items.filter((i) => i.action === 'skip').length,
    unsupported: items.filter((i) => i.action === 'unsupported').length,
    total: items.length,
  };
  return {
    id: planId(req.targetPlatform, items),
    targetPlatform: req.targetPlatform,
    items,
    createdAt: (deps.now ?? new Date()).toISOString(),
    summary,
  };
}
