# 框架边界（架构现状）

> **源码边界**：`packages/`、`bin/forge`、`bootstrap/`、`console/`、`platforms/`（本页讲跨模块的框架级边界，子系统内部见 overview 与各篇）
> **关联契约**：[docs/contract.md](../contract.md)
> **关联决策**：[ADR-0002](../adr/0002-asset-model-v2-files-and-compositions.md)
> **核对基准**：2026-12-18，main（`module-contracts` 定稿同日）。本文只写此刻为真的边界，取舍见关联决策。

## 1. 定位

dev-forge 是**跨 Harness 的资产管理与迁移框架**：

- **资产** = 平台无关的「是什么」（skill / instruction / agent / hook-rule / hook-script / autopilot / service / patch / adapter / toolchain 等），真源在资产库（`assets/`，独立 git 仓 dev-forge-assets 的嵌套检出）。
- **平台 / Harness** = 资产的投影目标（Claude Code、multica；Codex 只留适配器口子）。平台是资产的绑定声明，不是资产目录层级。
- **框架** = 模型 + 真源库 + 平台适配层 + 扫描对账 + 迁移引擎 + Console。

## 2. 边界铁律

1. **依赖方向单行道**：资产库依赖框架契约；框架代码与框架测试**绝不**依赖资产内容（一律用合成 fixture）。
2. **资产按类别组织**（资产库 `hooks/`、`autopilots/`、`adapters/`、`services/`、`repo-sync/`、`patches/`、`toolchain/` 等），**适配代码按平台组织**（`console/packages/collectors/src/platforms/claude-code/`、`multica/`；占位 `platforms/codex/`）。
3. **项目 / workspace 是元数据作用域**，不建目录层级（便于跨项目复用与迁移）。
4. **机器差异走机器 profile**（见 [machines.md](machines.md)）：资产 manifest 与平台契约不写本机绝对路径，框架代码经单一解析点（`console.config.yaml` / config 层）拿路径。

## 3. 契约面（版本化的只有这三样）

| 契约 | 位置 | 说明 |
|---|---|---|
| 钩子规则 schema | `packages/engine/validate-rules.js` + 资产库 `hooks/rules-v2.json` 结构 | 规则字段、when ops、action op 类型 |
| 钩子脚本协议 | `packages/engine/unified/unified-hook.sh` / `engine.js` 约定 | stdin payload JSON；退出码语义（`deny_exit_codes`，exit 2 = 阻塞通道）；`${HOOKS_DIR}` 占位 |
| forge-asset schema | `console/packages/schema/`（`forge-asset/1`） | 资产信封、kind 枚举、`platforms` 字段、指纹口径（`hashVersion`，现 4） |

- 框架发 contract tag（如 `engine-v0.1.0`，见 `packages/engine/contract.json`）；**只有契约面变更才升版本**。
- 资产库 `manifest.yaml` 声明需要的契约版本范围。
- 资产版本 = git 提交 + 内容 sha256 指纹，不逐资产 semver。

## 4. 测试三层

| 层 | 位置 | 测什么 | 数据 |
|---|---|---|---|
| 框架单测 | dev-forge `console/**`、`tests/` | 引擎机制、schema、store/overlay/derive/reconcile | 合成 fixture，不读资产库 |
| 契约测试 | dev-forge | 规则 schema、脚本退出码/stdin 协议、forge-asset schema 不变 | fixture |
| 资产测试（含钩子 e2e） | 资产库 `tests/` / `<类别>/<id>/tests/` | 某规则/某业务脚本的实际行为 | 把引擎当外部工具，按 pin ref 检出 dev-forge |

交汇门：资产库 CI 检出 dev-forge @ pin 跑全套；dev-forge CI 拉资产库 main 用引擎 head 跑资产全套；契约测试挡中间。本仓车道与 CI 组织见[工程指南](../engineering/README.md)。

## 5. 仓库布局（现状）

```mermaid
flowchart LR
  subgraph fw["dev-forge（框架仓，本仓跟踪）"]
    bootstrap["bootstrap/<br/>渲染注册"]
    engine["packages/engine"]
    forge["bin/forge + forge-registry.json"]
    console["console/"]
  end
  settings["~/.claude/settings.json<br/>11 挂载点（绝对路径注册）"]
  subgraph assets["dev-forge-assets（assets/ 嵌套检出，独立 git 仓）"]
    hooks["hooks/（规则 + 业务脚本）"]
    rest["autopilots/ adapters/ services/ …"]
  end
  bootstrap --> settings
  settings --> engine
  engine -- "engine-paths.json 声明根" --> hooks
  forge -- "truth_files 闭包" --> rest
  console -- "采集 / 对账 / 版本树" --> assets
```

读图：框架对资产库的全部接触都经声明根（`engine-paths.json`、`forge-registry.json`、`console.config.yaml assetRoot`），无未声明路径依赖；安装器把引擎挂载点以绝对路径渲染进宿主 settings。

```
dev-forge/（框架仓，本仓）
├─ packages/
│  ├─ schema/      # @forge/schema：forge-asset/1 契约
│  ├─ collectors/  # @forge/collectors：src/{core,store,scan,platforms} 包内分层
│  ├─ engine/      # 钩子引擎机制：hook-wrapper/dispatcher/unified + validate-rules + state
│  ├─ server/      # HTTP API + SSE + 静态托管
│  ├─ versioning/  # @forge/versioning：组合资产版本树（纯 git 语义）
│  └─ migrate/     # @forge/migrate：批量投影 plan/apply/rollback/审计
├─ apps/web → console/apps/web   # React Web UI（console workspace 内）
├─ bin/forge      # 资产统一取用 CLI（注册表 forge-registry.json）
├─ platforms/     # 平台契约口子（codex 占位；正式契约在 console/platforms.d/*.yaml）
├─ bootstrap/     # 安装器（hooks 挂载注册、doctor、rollback、registry-patch）
└─ docs/          # 本文档体系
```

```
dev-forge-assets/（资产库，检出在本仓 assets/，外层 gitignore，独立 git 仓）
├─ hooks/<id>/        # rules-v2.json + rules.d/ + repos.json + scripts/ + manifest.yaml
├─ autopilots/<id>/   # 巡逻脚本 + configs + review-prompts（含 ledger 与 review-state.json）
├─ adapters/ services/ repo-sync/ patches/ toolchain/ scripts/
├─ tests/             # 资产测试
└─ docs/              # hooks 指南、autopilots.md
```

- 资产目录结构规范与 `manifest.yaml` 契约的真源在资产库（dev-forge-assets）；框架消费面摘要：manifest 最小字段 `id / kind / owner / lifecycle / criticality / platforms / requires`，可选 `scope: { machines: [...] }`、`dependsOn`。
- 资产库检出在 `assets/`：外层 `.gitignore` 忽略（不跟踪、不 submodule、不钉 SHA）；逻辑两仓，物理收纳一处。

## 6. 钩子「架构 / 内容」分离（现行机制）

引擎的规则与脚本真源在资产库 `hooks/`，机制在 `packages/engine/`，经**可配置根**接线（`engine.js:54` 解析顺序 = 环境变量 > 引擎目录 `engine-paths.json`（`HOOKS_CONFIG_FILE` 可覆写）> 现行默认）：

| 配置键 / 环境变量 | 语义 | 缺省 |
|---|---|---|
| `rulesDir` / `HOOKS_RULES_DIR` | 规则文件根（`rules.d/` 相对它加载） | 引擎同目录 |
| `scriptsDir` / `HOOKS_SCRIPTS_DIR` | `${HOOKS_DIR}` 解析目标（业务脚本根） | `configFile` 上两级 |
| `repoRegistry` / `HOOK_REPO_REGISTRY` | `repo` op 的仓库注册表路径 | 规则根下 `repos.json` |
| `stateDir` / `HOOK_STATE_DIR` | one_shot 哨兵目录；主根 = 部署位 `state/`（读+写权威落点） | 引擎同目录 `state/` |

- `bootstrap/bootstrap.sh` 安装时把资产根写入 `packages/engine/engine-paths.json`（机器本地，不入库，示例见 `engine-paths.example.json`）；`~/.claude/settings.json` 的 command 仍指向 `packages/engine/hook-wrapper.sh`。
- 实测注册链：`~/.claude/settings.json` 11 个挂载点全部指向本仓 wrapper（2026-12-18 实测，doctor 14 PASS）。
- 切换时迁移引擎 `state/` 到新 `stateDir`，避免 one_shot 当天重新触发。

## 7. 迁移引擎

`console/packages/migrate/`（@forge/migrate）已交付 plan/apply/rollback/审计回执，接口契约见 [docs/contracts/migrate.md](../contracts/migrate.md)。

## 8. 已知限制

- 两个 id 空间并存（store assetId 与 forge ref），统一留待后续（见 [module-boundaries.md](module-boundaries.md) §5）。
- 跨投影对比（`projection/<a>` vs `projection/<b>`）基座待补（`tree.ts:328` 现只算 truth vs 单投影）。
