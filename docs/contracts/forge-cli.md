# forge 注册表契约（`forge-registry.json`）

> **入口**：`bin/forge`（CLI 域）；注册表文件 `forge-registry.json`（仓库根）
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

entry 字段（实测 2026-12-18，11 条 entry）：

| 字段 | 必填 | 类型 | 语义 |
|---|---|---|---|
| `kind` | 是 | 枚举：`adapter` / `autopilot` / `toolchain` / `hook` / `script` | 资产类别 |
| `name` | 是 | string | 人读名 |
| `truth_files` | 是 | string[] | 运行闭包成员清单，相对 `assets/` 根；必须 ⊇ 脚本 import/source 图；同一文件可被多条 entry 声明（合法共享） |
| `proj_rel` | 是 | string | 投影区相对路径，必须是目录；非主平台物化在 `proj_rel@<platform>` |
| `platforms` | 否 | string[] | 适用的平台 id；缺省 = 平台无关 |
| `primary_platform` | 否 | string | 主平台；非主平台以 `proj_rel@<platform>` 区分物化 |
| `run` | 否 | string | 执行命令模板，`{proj}` 替换为投影根 |
| `strip_prefix` | 否 | string | 物化时剥离的真源路径前缀 |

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

## 4. 关联文档

- 取用接口的设计约束与投影区形态：`docs/refactor/migration.md`「资产统一取用接口 v2」（在役设计集，收尾后并入本目录）。
- 已交付接口说明：`docs/refactor/forge-interface.md`（待迁移至本目录）。
