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

**库真源边界（`TRUTH_KINDS`，`console/packages/collectors/src/core/store-content.ts`）**：`instruction`、`skill`、`agent`、`hook-rule`、`hook-script`、`service`、`adapter`、`patch`、`mcp-endpoint`、`project`、`custom`、`autopilot-script`、`autopilot-registration`。`env` 与 `hook-registration` 不在其中：只观测、永不入真源（first-party store / 版本树 truth 线）。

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

**MCP 作用域**（`mcp-endpoint` `payload.scope`）：`pool`（multica 工作区 MCP 池子，`multica workspace mcp list` 只观测不可真源）| `agent-private`（per-agent 私有 endpoint，`agent list` 的 `mcp_config` 脱敏视图）| `claude-file`（`.mcp.json` 脱敏视图）。池子与 per-agent 的分配开关归 agent 内容 `payload.mcpAssignments`（`multica agent mcp list` 采集）。

**Effective Harness 合并语义**（沿轴就近、按 kind 定则）：instructions = 拼接（multica 前导 + agent.instructions + 项目 CLAUDE.md）；skills/MCP = 并集；model/env = 就近覆盖（agent > project > workspace > user）。

## 5. HTTP API 面（实测路由）

| 域 | 端点 |
|---|---|
| 总览/资产/图 | `GET /api/overview`、`GET /api/assets`（`?kind=&q=&declared=&workspace=&attach=`）、`GET /api/assets/:id`、`GET /api/graph`、`GET /api/effective`（有效 harness 解析）、`GET /api/workspaces`、`GET /api/platforms`、`GET /api/refs`（引用索引，见 §9） |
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

## 8. 包装文件（`kindFileShape` / `wrappedFiles`）

类 2 平台对象资产按 kind 包装成文件成员（唯一实现 `console/packages/collectors/src/core/store-content.ts`；导出与采集捕获共用）：

| kind | 包装成员（`treePath`） | 来源 |
|---|---|---|
| `agent` | `agent.md` + `agent.json` | `payload.instructions`（md）；`contentView`（json，含 `mcpAssignments`） |
| `skill` | `SKILL.md` + `skill.json` | `payload.content`（md）；`contentView`（json） |
| `autopilot-registration` | `registration.json` | `contentView`（json） |
| `mcp-endpoint` | `endpoint.json` | `contentView`（json，含 `transport`/`command`/`args`/`url`/`scope`/`perAgent`/`config`） |

- json 序列化用 `canon()`，与 `contentFingerprint` 同源；`contentView` 是确定性内容视图（顺序归一、剔除运行态字段）。
- 成员目录 `assets/{agents,skills,registrations,endpoints}/<name>/`；包装 kind entry 无 `proj_rel`（见 [forge-cli.md](forge-cli.md) §1）。
- 采集捕获：`devforge-projections` 对包装 entry 读 `assets/` 包装文件同步 `truth` 分支（闭包缺成员则跳过基线），对当前采集资产按 `wrappedFiles` 经 `captureFiles` 写 `projection/<platform>`；采集内容含截断标记 `…(截断)`（multica agent instructions 超 60k）时禁止 capture 并出 warn。采集资产由引擎经 `ctx.shadowAssets` 注入上一轮 `state.assets`（一轮滞后）。

## 9. 资产引用（`refs`）

- 引用节点（`refNodeSchema`）：对象含 `ref`（匹配 `^[a-z][a-z0-9-]*:[A-Za-z0-9._/-]+$`），可选 `pin`（目标内容指纹）、`overrides`；引用槽位表 `REF_SLOTS`：`agent` = `skills[]`、`mcp.*`（数组元素/映射值带顶层 `ref` 键的按引用节点解析）。包装文件内容 schema 由 `wrappedFileSchema(kind)` 提供（`agent`/`skill`/`autopilot-registration`/`mcp-endpoint`，`looseObject`）。
- 派生索引：`deriveRefRelations` 从资产引用节点派生 `type:'references'` 的 `Relation`（剔除自引用、去重），并入采集 `relations`；`/api/graph` 消费同一底座。
- `GET /api/refs` 响应：`{ index: [{ from, to, pin?, status }], inbound: { [assetId]: from[] } }`。`status` 枚举：`dangling`（目标资产不存在）| `pin-match`（`pin === contentFingerprint(target)`）| `pin-behind`（有 pin 但指纹不等）| `floating`（无 pin）。自引用不入索引；`inbound` 值按 from 排序。
- registry 门禁（`checkRegistryRefs`，脚本 `refs-gate` 见 [migrate.md](migrate.md) §4，测试 `tests/test_forge_refs_closure.sh`）：每个包装文件过 `wrappedFileSchema`；内容引用 ⊆ `entry.refs`；每个 ref 目标存在于 entries 且目标 `kind` 与 ref 前缀一致；自引用与引用环（DFS）FAIL。

## 10. 平台契约（`platforms.d/*.yaml`）扩展

- **顶层 `hooks` 适配契约**（ADR-0014）：二选一——五槽位齐全 `host{path,format}`、`events`（非空映射：规则事件 → 宿主钩子点）、`payload{protocol,response}`、`installer{renderer,script}`、`channel{idempotent,hostFileTruth}`；或 `unsupported` + 非空原因。不得混杂。加载逐文件结构校验（坏文件出 `[platforms]` 诊断并跳过）；完整性门禁 `hooksCompletenessIssues(platforms, PLATFORM_IDS)` 要求每个平台 id 都有完整 hooks 段或显式 unsupported。现网：`claude-code` 五槽位（`host`: `~/.claude/settings.json` / `json`；`events`: `PreToolUse`、`PostToolUse`、`SessionStart`、`SessionEnd`、`Stop`、`SubagentStop`、`UserPromptSubmit`、`Notification`、`PreCompact`、`PostCompact`、`PermissionRequest` 一一映射；`payload`: `claude-code-hook-json` / `hookSpecificOutput`；`installer`: `registry-patch-json` / `bootstrap/registry-patch.js`；`channel`: `ownership-block-replace` / `hostFileTruth:false`）；`multica` 显式 `unsupported`（无 hooks 设置与挂载入口）。
- **按作用域写通道**：`kinds.<kind>.scopeField`（payload 中判别字段名）+ `writeByScope`（键为作用域取值 → `PlatformWrite`）；`resolveWriteChannel` 先取 `payload[scopeField]` 命中项，缺省/未知作用域落回 `write`。`writeByScope` 须配 `scopeField`；`applicable:false` 时不得声明二者。
- **`mcp-endpoint`**：`payload.scope` 三值 `pool` / `agent-private` / `claude-file`；两平台均声明 `scopeField: scope` + 三 scope 的 `writeByScope`（当前均为 `type: none` 附 advice）。池子仅观测（`multica workspace mcp list`，仅 `name`/`transport`/`id`，不声明、不入真源、不导出）；per-agent 私有 endpoint 脱敏读、物化禁自动、平台改动走 adopt 回流；`.mcp.json` 属 `claude-file`。
- **`autopilot-registration`**（multica）：写通道 `command`，`multica autopilot update {platformId} --description {content}`（`platformIdFrom: self`）；正文取 `payload.description`（`defaultContentField` 归一到 `content`，`resolveContent` 按 kind 映射）。

## 11. 对账扩展（跨投影 content-drift 与 class 3 通道条目）

- **跨投影 `content-drift`**：`buildReconcileReport` 接受 `versioningRoot`；对 registry entry / 采集资产 id 对应的版本树，若存在 ≥2 个 `projection/<platform>` 分支，用 `tree.branchDiff(a, b)` 两两对比（单一实现），`drifted` 为真产出 `content-drift` 条目（key `drift:projection:<assetId>:<platformA>:<platformB>`，无自动动作）；无版本树或单投影跳过。
- **`hook-registration-drift`**：`custom:devforge-hook-registration-verify` 的 `payload.registrationVerify.ok === false` 时产出，附动作 `reapply`（`node <scriptPath> merge --settings <settingsPath> --manifest <manifestPath> --global-hooks <engineDir>`）；类 3 宿主文件只观测、不进树。
- 采集提示：`devforge-hooks` 遇未知平台 `harness` 值发 warn 诊断并过滤；`multica` 的 `agent mcp list` / `workspace mcp list` 不可用时各发 warn 诊断。
