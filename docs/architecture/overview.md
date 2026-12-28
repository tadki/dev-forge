# dev-forge 总览（架构现状）

> **源码边界**：`packages/engine/`、`bin/forge`、`bootstrap/`、`console/`、`platforms/`、`tests/`、`.githooks/`
> **关联契约**：[docs/contract.md](../contract.md)
> **关联决策**：[ADR-0003](../adr/0003-adopt-gqt-layered-doc-system.md)（文档体系）；[ADR-0002](../adr/0002-asset-model-v2-files-and-compositions.md)（资产模型）；[ADR-0001](../adr/0001-forge-console-four-layer-plan.md)（console 方案）
> **核对基准**：2026-12-28，共享分支 `4e871a9`。本文只写此刻为真的结构，取舍与沿革见关联决策。

## 1. 职责边界

- **负责**：跨 Harness 的开发工具链框架——hooks 引擎运行时、资产统一取用接口（`forge`）、监控台（forge-console）、幂等安装器（bootstrap / doctor / rollback）、平台契约口子。
- **不负责**：资产内容真源（在独立资产库 dev-forge-assets，本仓 `assets/` 是其 gitignore 嵌套检出）；multica、Claude Code 等宿主平台自身的行为；目标仓库（如 KOL）的业务逻辑。

## 2. 结构与数据流

```mermaid
flowchart LR
  subgraph host["宿主 ~/.claude"]
    settings["settings.json<br/>9 hook 点（绝对路径注册）"]
  end
  subgraph engine["hooks 引擎（packages/engine/）"]
    wrapper["hook-wrapper.sh<br/>审计日志 + 转发"] --> dispatcher["dispatcher.sh<br/>按别名路由"]
    dispatcher --> unified["unified-hook.sh"]
    unified --> engjs["engine.js<br/>规则求值"]
    engjs --> scripts["assets/hooks/scripts/<br/>业务钩子（资产库真源）"]
  end
  rules["assets/hooks/rules-v2.json<br/>+ rules.d/*.json"]
  engjs -.读规则.-> rules
  settings --> wrapper
  engjs --> out["hookSpecificOutput<br/>deny / context / modify"]
```

```mermaid
flowchart LR
  registry["forge-registry.json<br/>ref 注册表"] --> forge["bin/forge<br/>ref → 解析 → 投影 → 校验"]
  assets["assets/（dev-forge-assets 检出）<br/>truth_files 运行闭包"] --> forge
  forge --> proj["~/.local/share/dev-forge/projections/<br/>投影区物化 + .audit.jsonl"]
  proj --> consumer["读 / 写 / 执行<br/>run 里的 {proj} 替换"]
```

```mermaid
flowchart LR
  subgraph scan["采集（console/packages/collectors）"]
    cd["console/collectors.d/*.sh<br/>custom 采集脚本"]
    owned["console/registry.d/owned.yaml<br/>自建资产声明"]
    plat["console/platforms.d/*.yaml<br/>平台契约"]
  end
  scan --> model["packages/schema<br/>标准资产模型 forge-asset/1"]
  model --> server["packages/server<br/>builtin-http API（token + SSE，:7310）"]
  server --> web["apps/web<br/>React 监控台"]
  vers["packages/versioning<br/>组合版本树 / 布局"] --> server
```

读图：三条主链互不依赖——① hooks 链从宿主 settings.json 的 9 个挂载点进入引擎，规则与业务脚本按 `packages/engine/engine-paths.json` 指向的资产库路径（`assets/hooks/`）加载，产出 `hookSpecificOutput` 回宿主；② forge 链按 `forge-registry.json` 的 entry 把资产库真源物化到投影区供消费方调用；③ console 链把扫描所得文件归一成 `forge-asset/1` 记录模型，经 HTTP API 供 Web UI 与外部消费。

## 3. 依赖与红线

| 模块 | 允许依赖 | 严禁依赖 | 依据 |
|---|---|---|---|
| 引擎求值层（`unified/engine.js`） | `assets/hooks/` 规则与脚本（经 `engine-paths.json` 声明） | 硬编码机器路径、项目路径；宿主 fail-open 被绕过 | 实测 `engine-paths.json`；`tests/test_v2_unified_engine_p0.sh` |
| `bin/forge` | `forge-registry.json` + `assets/` 真源 + 投影区 | 绕过注册表直取 assets 内部路径（「不 import 内部路径」，[contracts/forge-cli.md](../contracts/forge-cli.md)） | `tests/test_forge_registry_closure.sh` + `tests/registry_closure_check.py` 守护闭包覆盖与孤儿 |
| console 采集器 | `packages/schema`（`@forge/schema`）产物 | 采集器自产对比结论（对比判定只来自树的差集，见 [module-boundaries.md §1.2](module-boundaries.md)） | 源码注释锚点 `devforge-projections.ts:5` |
| 平台契约 | `console/platforms.d/*.yaml` 唯一真源 | 采集器内嵌平台清单与 `platforms.d` 脱同步；`PLATFORM_IDS` 平台缺 hooks 适配段或显式 unsupported | 锁步单测（`DEFAULT_PLATFORMS` ↔ `platforms.d`；`hooksCompletenessIssues` 覆盖 `PLATFORM_IDS`，见 `platforms/codex/README.md` 三件套） |
| 安装器（`bootstrap/`） | 本仓检出绝对路径注册 | cp 式部署拷贝（拷贝件脱离真源，漂移不可对账） | `tests/run_all.sh` EXCLUDED 注记 `env:retired-installer` |
| 任意模块 | — | `assets/` 内未在注册表或 `engine-paths.json` 声明的路径 | `tests/test_forge_registry_closure.sh` |

## 4. 关键状态与副作用

| 读写目标 | 操作 | 生命周期与清理 |
|---|---|---|
| `~/.claude/settings.json` hooks 段 | `bootstrap.sh` 写（9 挂载点、先备份） | `rollback.sh` 从备份恢复；`doctor.sh` 复检 |
| `packages/engine/unified/state/`（gitignore） | 引擎写一次性抑制状态 | 按 issue/run 作用域，多 agent 会话互不抑制 |
| `~/.local/share/dev-forge/projections/` + `.audit.jsonl` | `bin/forge` 物化与审计追加 | 投影区可整体重建；审计只追加 |
| `console/state/` | console 运行态（first-party、projection-links） | 随 console 部署；不入 git |
| `~/.config/forge-console/env` | 部署时写 token（0600，不进 git） | 常驻服务读取 |
| `console/registry.snapshot.json` | 采集产物快照 | 随采集刷新 |
| `assets/` | 只读真源（本仓视角） | 由资产库自身的检出/同步流程管理，gitignore 不跟踪 |

## 5. 测试与 CI 布局

- `tests/`：shell 套件（`tests/run_all.sh` 按 `test_*.sh` glob 发现，`EXCLUDED` 带归因标签）、规则校验器（`node --test tests/validator.test.mjs`）、pytest 套件、forge 注册表闭包守护。
- `console/`：vitest 单元 + API 测试、Playwright E2E（fixture 确定性数据）。
- CI（`.github/workflows/ci.yml`）三 job：`lint`（bash -n + shellcheck + gqt measure complexity gate）、`engine-tests`（P0 套件 + validator + pytest + run_all）、`console`（构建 + 单测 + E2E）；draft PR 全部跳过。详见[工程指南](../engineering/README.md)。

## 6. 已知限制

- 三本周期台账分居两树（本仓 `docs/ledger/repo-structure/` 与资产库 `assets/autopilots/review-prompts/*/ledger/`），统一落点待 Owner 裁决（台账条目 `ba6c350ed1`）。
- `console/collectors.d/.assets/` 内的污染快照在库（台账条目 `64058a9551`，open）。
- `assets/` 为 gitignore 嵌套检出：克隆本仓后须单独检出资产库，引擎与 forge 才可用。
- 两个 id 空间并存（见 [module-boundaries.md §5](module-boundaries.md)）。
