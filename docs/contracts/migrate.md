# 迁移与声明契约（@forge/migrate 与 declare）

> **入口**：CLI `bin/forge`（投影执行）；HTTP `POST /api/migrate/{plan,apply,rollback}`、`POST /api/declare`；Console 页 `/migrate`、资产页文件切片（未声明行「声明」动作）
>
> **源码入口**：`console/packages/migrate/src/`（plan / apply / rollback）；`console/packages/collectors/src/scan/declare.ts`（declare 确认单纯逻辑）；`console/packages/server/src/declare-action.ts`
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

## 2. 声明动作（declare，ADR-0011）

目标：对未声明文件/资产生成 registry.d 声明（truthId）→ 下轮采集 overlay 盖 declared 归属（替代手改 `registry.d`）。

```
未声明文件/资产 → POST /api/declare（confirm 门）→ 追加 registry.d 条目 → 重采后 declared 盖章
```

- `POST /api/declare`：目标二选一——`assetId` = 单条目 `match: { ids: [assetId] }`（精确认领，truthId 缺省从 id 的 name 段派生）；`path` = 按文件整领 `match: { pathPrefix: <精确路径> }`（认领该文件当前与未来全部段记录，truthId 缺省从 basename 派生，platforms 缺省 = 该路径下记录平台并集）。
- **confirm 门 + 备份 + 写后读回校验 + 失败回滚**；assetId/path 必须在当前采集 state 中存在（否则 409/400）。
- 孤儿检测为 WARN 级：孤儿 = `declaredBy` 指向不存在的账本条目（规则改名/删除），处置 = 修订或删除声明，不是错误（批 G 决定 5，见 [ADR-0002](../adr/0002-asset-model-v2-files-and-compositions.md)）。

## 3. 写入边界

- apply / declare 的文件写入走共享原语（备份 `.forge-bak-<ts>` 后写）；store 写入统一 `writeStoreRecord` 规范化入口。
- 4 处写侧调用方（reconcile-action / asset-content-action / declare-action / migrate-apply）共用同一备份与执行原语；declare 的 registry 追加是「文本拼接 + 校验回滚」特例，备份仍走同一原语（见 [module-boundaries.md §1.3](../architecture/module-boundaries.md)）。
- 全部写动作过 confirm 门；dry-run / rollback 语义见上。

## 4. 维护脚本（@forge/migrate）

`console/packages/migrate/package.json` 暴露两个脚本（先构建 `@forge` 包：`cd console && npx pnpm@9 build`）：

| 脚本 | 签名 | 语义 |
|---|---|---|
| `export-wrapped` | `--store-dir <dir> --assets-root <dir> --registry <forge-registry.json> [--dry-run]` | 选材：first-party store 中 `registry.declared === true`、kind 在 `kindFileShape`、`payload.scope !== 'pool'`、非 `claude-global`/`claude-projects` 文件形态来源（`mcp-endpoint` 例外）的资产；按 `wrappedFiles` 写 `assets/{agents,skills,registrations,endpoints}/<name>/…` 并补 `forge-registry.json` entry（含推导 `refs`，无 `proj_rel`）。幂等：同内容记 `unchanged`；已有 entry 与生成值不同 → 该资产不写文件不动 entry，记 `conflicts` |
| `refs-gate` | `--registry <forge-registry.json> --assets-root <dir>` | refs 闭包门禁（`checkRegistryRefs`）：包装文件过 `wrappedFileSchema`；内容引用 ⊆ `entry.refs`；每个 ref 目标存在于 entries 且目标 kind 匹配前缀；自引用与引用环 FAIL |

- 输出：stdout 单个 JSON。`export-wrapped`：`{written, unchanged, entriesAdded, entriesSkipped, conflicts}`（`--dry-run` 只算不写）；`refs-gate`：`{ok, fails}`。
- 失败与退出码：参数缺失 → stderr 打 `usage:`，exit `1`；`refs-gate` 有 FAIL 项 → 仍输出 `{ok:false,fails}` 到 stdout，exit `1`。
