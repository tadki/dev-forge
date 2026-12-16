# 迁移引擎与扫描收编接口草案（Phase 4 口子）

> 本次只落接口与文档，不实现。目标：把资产从真源库按平台能力矩阵投影到目标 Harness（Claude Code ↔ multica 先行，Codex 只留口子）。

## `packages/migrate/` 接口草案

```ts
export interface MigrationRequest {
  /** 选中的真源资产 id 集合，或按 kind / 项目 / 标签筛选 */
  assets: string[];
  targetPlatform: 'claude-code' | 'multica';
  /** dry-run 只出计划不落盘 */
  dryRun?: boolean;
}

export interface MigrationPlanItem {
  assetId: string;
  kind: string;
  action: 'create' | 'update' | 'skip' | 'unsupported' | 'needs-override';
  reason?: string;
  diff?: SplitRow[];
  steps: WriteStep[]; // 复用 scan/reconcile 的步骤模型
}

export interface MigrationPlan {
  id: string;
  targetPlatform: string;
  items: MigrationPlanItem[];
  createdAt: string;
}

export interface MigrationApplyResult {
  auditId: string;
  ok: boolean;
  results: Array<{ assetId: string; ok: boolean; output?: string }>;
  /** 回滚所需备份引用 */
  backups: string[];
}
```

- `apply(plan)`：逐资产执行（备份 → 写 → 校验），写审计回执；`rollback(auditId)` 按回执回退。
- 现有 `reconcile` 的 `WriteStep`（`file-write` / `command` / `store-write` / `registry-edit`）逐步收敛为本引擎的步骤执行器，备份/回滚/审计单一实现。
- Claude↔multica MVP 的 kind 清单（按 `platforms.d/*.yaml` 能力矩阵确定）：
  - 首批：`skill`、`instruction`、`agent`、`autopilot-registration`/`autopilot-script`（仅 multica 侧写）。
  - 只读/不适用：`service`、`mcp-endpoint`、`env`（`write: none`，仅给建议）。
  - hook-rule / hook-script：先按 `claude-code` 文件写回，multica 侧 `applicable: false`。

## 扫描收编流程（scan 子系统口子）

目标：平台扫描发现未归属/未声明资产时提供「登记为候选 → 确认归属 → 建 truthId → 入库」通道（现在只能手改 `registry.d`）。

```
scan(platform) → candidates[] → 人工/策略 confirm → create manifest + store record → truthId
```

占位位置：`packages/scan/` 下留 `intake.ts`（空实现 + 类型）与 Console 入口占位；本次不接 UI。

## 平台能力矩阵（每平台一份，本次先列 claude-code / multica）

见 `console/platforms.d/claude-code.yaml` 与 `multica.yaml` 现有 `kinds.<kind>.write` 声明；将来在 `packages/platforms/<id>/capabilities.ts` 里以类型化矩阵呈现（`applicable / native / emulated / read-only / none`）。
