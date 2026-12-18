# 机器契约入口

本仓机器面（CLI、JSON 结构、API、hooks 协议）的契约入口：调用形态、分册导航、deferred 登记。各域的写作规范见[机器契约规范](doc-specs/machine-contract.md)。

实现与任何分册冲突时以代码为准并回改文档。

## 1. 调用形态

本仓的机器面是三类，不共用一个输出信封：

1. **CLI**：`bin/forge`（资产统一取用）。人类可读 stderr + 少量 JSON 输出；错误 exit `1`。
2. **JSON 结构**：`forge-registry.json`（注册表 schema）、hooks 引擎的 `hookSpecificOutput` 与 `contract.json`（`{"version":1,"hooksEngine":"0.1.0"}`）、console 的资产模型 `forge-asset/1`。
3. **HTTP**：console builtin-http API（token + SSE，默认 `127.0.0.1:7310`）。

## 2. 分册导航

| 分册 | 管什么 |
|---|---|
| [contracts/registry.md](contracts/registry.md) | `forge-registry.json` 的 entry schema、`bin/forge` 子命令面、环境变量与写入边界 |

## 3. deferred 登记

以下域已有真源或占位，分册待立（规划中）：

| 域 | 当前真源 / 占位 | 分册落点 |
|---|---|---|
| hooks 引擎协议（9 挂载点、fail-open、`hookSpecificOutput`、规则挂载） | 资产库 `assets/docs/hooks-implementation-guide.md`、`hooks-usage-rules.md`（assets 树，gitignore；仓外权威）；`packages/engine/contract.json` | `docs/contracts/hooks-engine.md`（立分册时以仓内实现为准，与资产库指南互指） |
| console 资产模型与 API（`forge-asset/1`、采集器输出、server 路由） | `console/README.md`、`console/packages/schema/`、`docs/refactor/module-contracts.md` | `docs/contracts/console.md` |
| 平台契约（`console/platforms.d/*.yaml`、平台注册三件套） | `console/platforms.d/*.yaml` 头注、`platforms/codex/README.md` | `docs/contracts/platforms.md` |
| forge 取用接口设计约束 | `docs/refactor/migration.md`、`docs/refactor/forge-interface.md`（在役设计集） | 并入 [contracts/registry.md](contracts/registry.md) 或拆分册 |
