# 迁移与收编契约（@forge/migrate 与 intake）

> **入口**：CLI `bin/forge`（投影执行）；HTTP `POST /api/migrate/{plan,apply,rollback}`、`GET /api/intake/candidates`、`POST /api/intake/confirm`；Console 页 `/migrate`、`/intake`
>
> **源码入口**：`console/packages/migrate/src/`（plan / apply / rollback）；`console/packages/collectors/src/scan/intake.ts`
>
> 投影与解析链见 [forge-cli.md](forge-cli.md)；能力矩阵真源 `console/platforms.d/*.yaml`；导航见 [docs/contract.md](../contract.md)。
>
> 实现与本文冲突时以代码为准并回改本文。

## 1. 迁移引擎（@forge/migrate）

把资产从真源按平台能力矩阵投影到目标平台（Claude Code ↔ multica 先行，Codex 只留口子）。

### 请求与计划（TS 接口）

```ts
interface MigrationRequest {
  assets: string[];              // 选中的真源资产 id 集合
  targetPlatform: 'claude-code' | 'multica';
  dryRun?: boolean;              // dry-run 只出计划不落盘
}
interface MigrationPlanItem {
  assetId: string;
  kind: string;
  action: 'create' | 'update' | 'skip' | 'unsupported' | 'needs-override';
  reason?: string;
  diff?: SplitRow[];
  steps: WriteStep[];            // 复用 scan/reconcile 的步骤模型
}
interface MigrationApplyResult {
  auditId: string;
  ok: boolean;
  results: Array<{ assetId: string; ok: boolean; output?: string }>;
  backups: string[];             // 回滚所需备份引用
}
```

- `plan`：只读，按 `platforms.d` 能力矩阵判 create/update/skip/unsupported + splitDiff。
- `apply`：逐资产执行（备份 → 写 → 校验），写审计回执；**confirm 门 + dryRun 零副作用**。
- `rollback(auditId)`：按回执逆序还原 / 删新建；command 步骤不可自动回滚（显式标注）。
- 步骤执行器与对账动作共用共享原语（`platforms/executors.ts`：`writeFileWithBackup` / `runCommandWithContent` / `resolveContent`），备份/回滚/审计单一实现。

### kind 清单（按能力矩阵确定）

- 首批可写：`skill`、`instruction`、`agent`、`autopilot-registration` / `autopilot-script`（multica 侧）。
- 只读/不适用：`service`、`mcp-endpoint`、`env`（`write: none`，仅给建议）。
- `hook-rule` / `hook-script`：claude-code 文件写回；multica 侧 `applicable: false`。

## 2. 收编流程（intake）

目标：平台扫描发现未归属/未声明资产时，提供「登记为候选 → 确认归属 → 建 truthId → 入库」通道（替代手改 `registry.d`）。

```
scan(platform) → candidates[] → 人工/策略 confirm → create manifest + store record → truthId
```

- `GET /api/intake/candidates`：收编候选清单（观测 kind：custom / project / service / env **不进候选**）。
- `POST /api/intake/confirm`：**confirm 门 + 备份 + 写后读回校验 + 失败回滚**；追加 registry 声明并落盘。
- 孤儿检测为 WARN 级：孤儿清单 = intake 收编候选，不是错误（批 G 决定 5，见 [ADR-0002](../adr/0002-asset-model-v2-files-and-compositions.md)）。

## 3. 写入边界

- apply / intake 的文件写入走共享原语（备份 `.forge-bak-<ts>` 后写）；store 写入统一 `writeStoreRecord` 规范化入口。
- 4 处写侧调用方（reconcile-action / asset-content-action / intake-action / migrate-apply）共用同一备份与执行原语；intake 的 registry 追加是「文本拼接 + 校验回滚」特例，备份仍走同一原语（见 [module-boundaries.md §1.3](../architecture/module-boundaries.md)）。
- 全部写动作过 confirm 门；dry-run / rollback 语义见上。
