# console 契约（forge-asset/1、作用域模型与 API 面）

> **入口**：采集器输出契约 `forge-asset/1`；HTTP API（builtin-http，token + SSE）
>
> **源码入口**：`console/packages/schema/src/schema.ts`（zod schema 即契约，`asset.schema.json` 随包发布）；`console/packages/server/src/`
>
> 架构现状见 [architecture/console.md](../architecture/console.md)；模块 owns 见 [module-boundaries.md](../architecture/module-boundaries.md)；导航见 [docs/contract.md](../contract.md)。
>
> 实现与本文冲突时以代码为准并回改本文。

## 1. 采集器输出信封（`forge-asset/1`）

采集器（内置 TS 模块或 `console/collectors.d/` 外部可执行文件）输出单个契约 JSON：

```jsonc
{
  "collectedAt": "<ISO 时间戳>",
  "assets":     [ /* Asset[] */ ],
  "relations":  [ /* Relation[] */ ],
  "diagnostics": [ { "level": "warn", "message": "…", "path": "…" } ]
}
```

外部采集器约定：可执行文件，参数 `--config <path>`，stdout 一个契约 JSON；退出码非 0 = 该采集器整体失败（记 diagnostics，不影响其他采集器）；超时 30s。REST 兜底推送：`POST /api/custom/assets`（同 schema 校验）。

## 2. Asset 结构（关键字段，完整定义以 `schema.ts` 为准）

| 字段 | 类型 | 语义 |
|---|---|---|
| `id` | `<kind>:<域内稳定键>` | 全仓唯一身份 |
| `kind` | 见第 3 节枚举 | 资产类别 |
| `name` / `summary` / `tags` / `owner` / `enabled` | 基本元数据 | 展示与过滤 |
| `attach` | `{ level: user\|workspace\|project\|agent\|platform, ref? }` | 定义在哪（挂载点） |
| `applies` | `{ workspaces?, projects?, agents: { include?, except? }?, origin: native\|overlay? }` | 生效域细化；缺省 = 自挂载点向下全量继承 |
| `enforcement` | `enforced \| advisory \| derived` | 强制力 |
| `platforms` | `claude-code \| multica`（`PLATFORM_IDS`） | 当前生效平台 |
| `meta` | `{ owner, lifecycle: stable\|experimental\|deprecated, criticality: high\|medium\|low, runtime: claude-code\|multica\|both\|standalone }` | 通用 metadata 词汇表；registry.d 声明盖章写入 |

归属唯一标签 = `payload.registry.declared`（registry.d overlay 命中盖章，附 `declaredBy`；未命中 = 未声明 = 外部，无中间态。ADR-0011：provenance 字段已退役，扫描器不带归属语义）。
| `source` | `{ collector, path, locator, sha256, … }` | 溯源（「不用查源码」的依据）；sha256 兼作漂移分组 |
| `payload` | kind 专属 | 见 `payloadSchemas` |
| `state` | `applied \| drifted \| stale \| unverified` | 投影/声明状态 |

指纹口径：`hashVersion`（现 `4`，`console/packages/collectors/src/store/first-party-store.ts:97`）。

### Relation 类型

`mounts / references / schedules / runs-as / derived-from / gates`（`RELATION_TYPES`）。

## 3. kind 枚举（实测 `ASSET_KINDS`）

`agent`、`instruction`、`skill`、`hook-registration`、`hook-rule`、`hook-script`、`service`、`autopilot-registration`、`autopilot-script`、`adapter`、`patch`、`mcp-endpoint`、`project`、`env`、`custom`。

- `deployment` 不在枚举内：部署运行态折入 agent `payload.deployments`；`report` 不是 kind（工具链产出挂 custom 观测桶）。
- `autopilot` 拆二：registration = multica 平台注册项（multica:// 源），script = 本地脚本/配置/评审巡逻。
- `patch` = 我们对第三方文件的修改，以 patch 资产名义注册为自建；payload 记录应用事实基线 + drift 状态。
- `env` 只存脱敏值（`valueRedacted`）。

## 4. 作用域模型（scope lattice）

**五层轴**：`User`（本机全局）→ `Workspace`（产品域）→ `Project`（仓库检出/worktree）→ `Agent` → `Session/Task`（运行态）。每个 kind × 轴的格子取四值之一：

| 符号 | 语义 |
|---|---|
| ● | 可配置·强制（运行时真会按它门控） |
| ◐ | 可配置·仅约定（只记元数据不强制；经 `origin: overlay` 登记） |
| ◇ | 派生（作用域 = 文件位置或宿主关系，「放置即配置」） |
| — | 无意义 |

**不变量**（六条，摘现行有效的）：

1. 挂载 ≠ 生效：`attach` 与 `applies` 分离，两层都展示。
2. 位置型资产（CLAUDE.md、`.mcp.json`、subagent 目录）没有作用域配置——作用域就是文件位置，UI 只显示派生结果。
3. ● 与 ◐ 必须分栏标注（诚实显示强制力）。
4. Agent 的 workspace 关系是「住宿」（residence）：只用于分组与上卷，永不门控。
5. Session/Task 层是「实例」不是「资产」：运行态投影挂在资产详情下，不进资产列表。
6. hook 条件语言单向投影：编写权留在 rules JSON，console 只把引擎字段（`on` / `agents` / `one_shot.ids` / `when`）翻译成格子展示；`when.command/tool/content` 是触发条件不是作用域。「声明 vs 强制」偏差提示是一等公民功能（引擎已有 `repo`/`cwd` op 使声明与强制合一）。

**Workspace 注册表**（`console.config.yaml`，语义 Owner 2026-11-05 定）：所有 harness 同属一个 workspace（当前只登记 `jerry`）；成员 project 为注册制（`git` 为仓库身份、`path` 为本地主仓位置、`harnesses` 声明 harness 构成）；`scanRoots` 全量扫描已废除。

**Effective Harness 合并语义**（沿轴就近、按 kind 定则）：instructions = 拼接（multica 前导 + agent.instructions + 项目 CLAUDE.md）；skills/MCP = 并集；model/env = 就近覆盖（agent > project > workspace > user）。

## 5. HTTP API 面（实测路由）

| 域 | 端点 |
|---|---|
| 总览/资产/图 | `GET /api/overview`、`GET /api/assets`（`?kind=&q=&declared=&workspace=&attach=`）、`GET /api/assets/:id`、`GET /api/graph`、`GET /api/effective`（有效 harness 解析）、`GET /api/workspaces`、`GET /api/platforms` |
| 事件 | `GET /api/events`（SSE：资产变更 / firelog tail / 报告更新） |
| 对账动作 | `GET/POST /api/reconcile`、`POST /api/reconcile/actions`（confirm 门） |
| 服务动作 | `POST /api/services/actions`（confirm 门） |
| 规则开关 | `POST /api/hooks/rules/toggle` |
| 兜底推送 | `POST /api/custom/assets` |
| 版本树 | `/api/versioning/assets`（清单只列 registry 组合）、`/api/versioning/assets/:id/…`（见 [versioning.md](versioning.md)） |
| 迁移 | `POST /api/migrate/{plan,apply,rollback}`（见 [migrate.md](migrate.md)） |
| 声明 | `POST /api/declare`（confirm 门；assetId = 单条目 `match.ids`，path = 按文件整领 `match.pathPrefix`；见 [migrate.md](migrate.md)） |
| forge | `/api/forge/assets/:ref[/history|/versions]`、`POST …/sync`、`POST …/adopt`（见 [forge-cli.md](forge-cli.md)） |

## 6. 注册中心行为

校验（zod + JSON Schema 双验）→ 脱敏（token/PAT/key/password 正则集，命中即 `valueRedacted`）→ 按 `source.sha256` 分组漂移检测（同 id 多副本内容分叉 → drift 告警）→ 合并内存库 → 原子写 `console/registry.snapshot.json`。刷新策略由采集器声明（watch / interval / on-request）；SSE 推增量。

## 7. 未实施与已知边界

- `.forge.yaml` 项目内声明式接入：未实施。
- SQLite 资产历史：未实施。
- Windows 侧 harness（`/mnt/c`）：只登记存在性，不采集。
- console 自身也会被 `services` 采集器看见，但不自改注册（bootstrap/doctor 归安装器管）。
