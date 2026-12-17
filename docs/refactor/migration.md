# 迁移引擎与扫描收编接口草案（Phase 4 口子）

## 资产统一取用接口（Owner 2026-12-17 提案）

外部（脚本/平台任务/其他机器）取用资产只走统一接口，**不 import 内部路径**——内部存储与版本管理由框架演进，接口稳定：

- **CLI**：`forge get <ref>`（内容模式）与 `forge resolve <ref>`（位置模式）；`ref` = 资产 id / `kind:name` / 平台 URI 别名；
- **HTTP**：`GET /api/assets/:ref`（现"单资产取数、库优先"接口正式化为对外契约，Bearer 同 console）。
- **两种消费模式**（Owner 2026-12-17 追加）：
  - **内容模式**：返回标准信封（内容 + 指纹 + provenance），给"读内容"的调用方；
  - **位置模式**：返回该资产本机**投影位路径**——脚本类资产（hooks/autopilot 执行件）默认此模式：投影常驻本机、低延迟直调，接口负责解析与指纹校验，不代理内容流。
- **响应信封**：`id / kind / name / content? / projectionPath? / sha256 / hashVersion / provenance / platforms / syncedAt / stale`；**不含真源内部路径**。
- **真源不外露（Owner 裁定方向）**：外部永远只接触投影；接口本质是**投影管理接口**。
  - **投影统一可读可写**（Owner 2026-12-17 定案，不分只读/可写两类）：任何投影被外部改动 = 合法状态变化；
  - 投影 ↔ 真源冲突不设特殊通道，统一交既有**裁决层**：采集发现漂移 → reconcile 差异项 → 二选一（「以投影为准采纳进真源」/「以真源为准重投投影」），已有动作与安全语义（confirm/409/dry-run/备份）全部复用。
- **解析链（框架内部）**：ref → projection-links（truthId↔投影坐标）→ 台账声明 → 真源副本物化新投影；四级由管理端算，外部不可见。
- **版本管理留槽**：`GET /api/assets/:ref/versions` + `forge get ref@<hash>`；接口形状不变。
- **落点**：`packages/server` 契约端点 + `packages/` CLI `get/resolve` 子命令；实现排 Phase 4（与 migrate MVP 同批）。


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
