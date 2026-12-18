# 机器契约入口

本仓机器面（CLI、JSON 结构、API、hooks 协议）的契约入口：调用形态、分册导航、deferred 登记。各域的写作规范见[机器契约规范](doc-specs/machine-contract.md)。

实现与任何分册冲突时以代码为准并回改文档。

## 1. 调用形态

本仓的机器面是三类，不共用一个输出信封：

1. **CLI**：`bin/forge`（资产统一取用）。人类可读 stderr + 结构化输出；错误 exit `1`（stderr `[forge] ERROR: <原因>`，无 JSON）。
2. **JSON 结构**：`forge-registry.json`（注册表 schema）、hooks 引擎的 `hookSpecificOutput` 与 `contract.json`（`{"version":1,"hooksEngine":"0.1.0"}`）、console 的资产模型 `forge-asset/1`。
3. **HTTP**：console builtin-http API（token + SSE，默认端口 7310；动作面全部 confirm 门）。

## 2. 分册导航

| 分册 | 管什么 |
|---|---|
| [contracts/forge-cli.md](contracts/forge-cli.md) | `forge-registry.json` entry schema、`bin/forge` 子命令面、两类投影、响应信封、投影区布局与同步纪律、forge HTTP 面 |
| [contracts/versioning.md](contracts/versioning.md) | 组合版本树（git 语义映射、truth=库基线、物化布局、adopt 三向裁决、消费方矩阵） |
| [contracts/migrate.md](contracts/migrate.md) | 迁移引擎 plan/apply/rollback、declare 声明动作、写入边界与共享原语 |
| [contracts/console.md](contracts/console.md) | `forge-asset/1` 信封与 Asset 字段、kind 枚举、scope lattice、Effective 合并语义、API 面与采集器契约 |

## 3. deferred 登记

以下域已有真源或占位，分册待立（规划中）：

| 域 | 当前真源 / 占位 | 分册落点 |
|---|---|---|
| hooks 引擎协议（11 挂载点、fail-open、`hookSpecificOutput`、规则挂载与可配置根） | 资产库 `assets/docs/hooks-implementation-guide.md`、`hooks-usage-rules.md`（assets 树，gitignore；仓外权威）；`packages/engine/contract.json`；引擎机制见 [architecture/framework-boundaries.md](architecture/framework-boundaries.md) §6 | `docs/contracts/hooks-engine.md`（立分册时以仓内实现为准，与资产库指南互指） |
| 平台契约（`console/platforms.d/*.yaml`、平台注册三件套） | `console/platforms.d/*.yaml` 头注、`platforms/codex/README.md` | `docs/contracts/platforms.md` |
