# forge 取用接口契约（`forge-registry.json` 与 `bin/forge`）

> **入口**：`bin/forge`（CLI 域，`~/.local/bin/forge` 符号链接）；注册表文件 `forge-registry.json`（仓库根）
>
> **源码入口**：`bin/forge::resolve_ref`；闭包守护 `tests/test_forge_registry_closure.sh` + `tests/registry_closure_check.py`
>
> 全部分册的导航见入口 [docs/contract.md](../contract.md)。
>
> 实现与本文冲突时以代码为准并回改本文。

## 1. 注册表结构

`forge-registry.json` 顶层两键：

| 键 | 类型 | 语义 |
|---|---|---|
| `_comment` | string | 资产模型 v2 的口径说明（唯一事实源即本文件注释 + 本文） |
| `entries` | object | ref → entry 映射；ref 格式 `<kind>:<name>`（如 `adapter:hindsight-mcp-remote`） |

entry 字段（实测 2026-12-28；共 74 条 = 11 条文件组合 entry + 63 条包装 kind entry：`agent` 8、`skill` 36（仅 multica 副本）、`autopilot-registration` 11、`mcp-endpoint` 8；Claude Code 文件域 skill 不包装）：

| 字段 | 必填 | 类型 | 语义 |
|---|---|---|---|
| `kind` | 是 | 枚举：`adapter` / `autopilot` / `toolchain` / `hook` / `script`，包装 kind：`agent` / `skill` / `autopilot-registration` / `mcp-endpoint` | 资产类别 |
| `name` | 是 | string | 人读名 |
| `truth_files` | 是 | string[] | 运行闭包成员清单，相对 `assets/` 根；必须 ⊇ 脚本 import/source 图；同一文件可被多条 entry 声明（合法共享） |
| `refs` | 否 | string[] | 资产级引用闭包（ADR-0013）：须 ⊇ 包装文件内容引用槽位中的 ref；每个 ref 须在 entries 存在且目标 kind 与 ref 前缀一致（门禁 `refs-gate` 校验） |
| `proj_rel` | 是（包装 kind `agent` / `skill` / `autopilot-registration` / `mcp-endpoint` 不适用，可缺省） | string | 投影区相对路径，必须是目录；非主平台物化在 `proj_rel@<platform>` |
| `platforms` | 否 | string[] | 适用的平台 id；缺省 = 平台无关 |
| `primary_platform` | 否 | string | 主平台；非主平台以 `proj_rel@<platform>` 区分物化 |
| `run` | 否 | string | 执行命令模板，`{proj}` 替换为投影根 |
| `strip_prefix` | 否 | string | 物化时剥离的真源路径前缀 |

- 包装 kind entry 无 `proj_rel`：成员文件位于 `assets/{agents,skills,registrations,endpoints}/<name>/` 下（`agent` = `agent.md` + `agent.json`、`skill` = `SKILL.md` + `skill.json`、`autopilot-registration` = `registration.json`、`mcp-endpoint` = `endpoint.json`；形状定义见 [contracts/console.md](console.md) §8）。

## 2. `bin/forge` 子命令面

| 子命令 | 签名 | 语义 |
|---|---|---|
| `resolve` | `forge resolve <ref>[@<platform>]` | 解析 ref → `{kind,name,truth,projection,run}` JSON |
| `get` | `forge get <ref>[@<rev>[:<treePath>]] \| lib:<rel>[@<rev>]` | 按 ref/版本/树路径取内容 |
| `tree` | `forge tree <ref>` | ref 的版本树 |
| `set` | `forge set <ref> [--file F\|-]` | 写回内容 |
| `sync` | `forge sync <ref>` | 真源 → 投影区对账 |
| `run` | `forge run <ref>[@<platform>] [-- args...]` | 物化后执行 `run` 模板 |
| `status` | `forge status <ref>` | 投影区状态（指纹校验） |
| `history` | `forge history <ref> [--limit N]` | ref 历史 |
| `adopt` | `forge adopt <ref>` | 认可当前投影 |
| `list` | `forge list` | 列 entries |

## 3. 环境变量与写入边界

| 变量 | 默认 | 语义 |
|---|---|---|
| `DEVFORGE_ROOT` | `/home/jerry/tools/dev-forge` | 本仓检出根 |
| `FORGE_ASSETS_ROOT` | `$DEVFORGE_ROOT/assets` | 真源根（资产库检出） |
| `FORGE_PROJECTIONS_ROOT` | `~/.local/share/dev-forge/projections` | 投影区根 |

- 写入边界：只写投影区根及其下的 `.audit.jsonl`；审计行结构 `{"ts","action","ref","sha256","detail"}`（UTC ISO 时间戳，只追加）。
- 失败语义：注册表缺失、`jq` 缺失、ref 未注册等错误走 `die`——stderr 输出 `[forge] ERROR: <原因>`，exit `1`，无结构化输出。
- 新增资产 = 在 `entries` 落一条 entry；闭包覆盖与孤儿检测由 `tests/test_forge_registry_closure.sh` 守护，漏声明 `truth_files` 会 FAIL。

## 4. 取用接口（Owner 2026-12-17 定案 v2）

外部（脚本 / 平台任务 / 其他机器）取用资产只走统一接口，**不 import 内部路径**——内部存储与版本管理由框架演进，接口稳定。接口本质是**投影管理接口**：外部永远只接触投影，不含真源内部路径。

### 两类投影

| | 类 1：平台原生落点投影 | 类 2：自建可调用资产投影 |
|---|---|---|
| 物化位置 | 平台固定位置（`~/.claude/...`、multica 对象、workdir） | 投影区 `~/.local/share/dev-forge/projections/<proj_rel>/` |
| 谁读它 | 平台运行时自己读 | 外部经 `forge` 接口读（`get/resolve/run`） |
| 谁改它 | 平台/人直接改 | `forge set` 写投影（审计），也可被人直接改 |
| 扫描器比对 | 对账指纹（store-drift/content-drift；devforge-shadow 只观测落点，不建文件树） | 投影区采集器 + 版本树 tree.drift（truth vs projection 分支） |
| 冲突裁决 | 统一交裁决层（adopt / 重投），不设旁路 | 同左 |

- **投影统一可读可写**（不分只读/可写两类）：任何投影被外部改动 = 合法状态变化。
- **解析链（框架内部，外部不可见）**：ref → projection-links（truthId↔投影坐标）→ 台账声明 → 真源副本物化投影。
- 类 1（hooks）引擎经 `engine-paths.json` 直读资产库 = 框架内部消费，不经本接口（见 [ADR-0002](../adr/0002-asset-model-v2-files-and-compositions.md)）。

### 两种消费模式

- **内容模式** `forge get <ref>`：返回标准信封（content + fingerprint），给「读内容」的调用方。
- **位置模式** `forge resolve <ref>`：返回该资产本机投影位路径——脚本类资产默认此模式：投影常驻本机、低延迟直调，接口负责解析与指纹校验，不代理内容流。

### 响应信封

`id / kind / name / content? / projectionPath? / sha256 / hashVersion / platforms / syncedAt / stale`——**不含真源内部路径**。版本槽：`forge get <ref>@<hash>` 取历史版（版本树语义见 [versioning.md](versioning.md)）。

## 5. 投影区布局与同步纪律

- 投影路径 = `$FORGE_PROJECTIONS_ROOT/<proj_rel>/…`；`proj_rel` **必须是目录**（单文件 ref 也自有目录），文件在目录内保持 `truth_files` 去掉 `strip_prefix` 后的相对结构。
- 非主平台物化在 `<proj_rel>@<platform>`。
- 类 2 包装资产（包装 kind entry）不物化投影目录：版本树 `truth` 分支 ← `assets/` 包装文件，`projection/<platform>` 分支 ← 采集到的包装资产快照（`wrappedFiles` + `captureFiles`，见 [contracts/versioning.md](versioning.md) §2）。
- **教训（2026-12-17 hindsight 桥断链）**：投影区文件被清理后，指向投影位坐标的外部引用即断链。`forge sync` 是重物化的唯一入口；**删除/重建投影区后必须对所有已注册 ref 重跑 `forge sync`**。
- 审计：`$FORGE_PROJECTIONS_ROOT/.audit.jsonl`（ts / action / ref / sha256 / detail，只追加）；set/sync/adopt 落行。

## 6. HTTP 面（forge-console 内）

| 端点 | 语义 |
|---|---|
| `GET /api/forge/assets/:ref` | 内容信封（同 CLI 内容模式） |
| `GET /api/forge/assets/:ref/history` | 投影线历史 |
| `GET /api/forge/assets/:ref/versions` | 版本列表（newest-first，附主文件 sha256，`?limit≤200`） |
| `POST /api/forge/assets/:ref/sync` | 真源 → 投影区重物化 |
| `POST /api/forge/assets/:ref/adopt` | 投影采纳进真源（confirm 门） |

实现：`console/packages/server/src/forge-refs.ts`；服务单元 `ReadWritePaths` 含 `%h/.local/share/dev-forge`。
