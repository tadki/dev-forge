# dev-forge 框架边界与目标架构（Phase 0 冻结）

## 1. 定位

dev-forge 是**跨 Harness 的资产管理与迁移框架**：

- **资产** = 平台无关的「是什么」（skill / instruction / agent / hook-rule / hook-script / autopilot / service / patch / adapter / toolchain 等），是真源。
- **平台 / Harness** = 资产的投影目标（Claude Code、multica；未来 Codex 只留适配器口子）。平台是资产的绑定声明，不是资产目录层级。
- **框架** = 模型 + 真源库 + 平台适配层 + 扫描对账 + 迁移引擎 + Console。

## 2. 边界铁律

1. **依赖方向单行道**：资产库依赖框架契约；框架代码与框架测试**绝不**依赖资产内容（一律用合成 fixture）。
2. **资产按类别组织**（`hooks/`、`autopilots/`、`adapters/`、`services/`、`repo-sync/`、`patches/`、`toolchain/`、`skills/`、`instructions/`、`agents/`），**适配代码按平台组织**（`packages/platforms/claude-code/`、`packages/platforms/multica/`、占位 `platforms/codex/`）。
3. **项目 / workspace 是元数据作用域**，不建目录层级（便于跨项目复用与迁移）。
4. **机器差异走机器 profile**（见 [`machines.md`](./machines.md)）：资产 manifest 与平台契约不写本机绝对路径，框架代码经单一解析点（`console.config.yaml` / config 层）拿路径。

## 3. 契约面（版本化的只有这三样）

| 契约 | 当前位置 | 说明 |
|---|---|---|
| 钩子规则 schema | `claude-hooks/validate-rules.js` + `rules-v2.json` 结构 | 规则字段、when ops、action op 类型 |
| 钩子脚本协议 | `unified-hook.sh`/`engine.js` 约定 | stdin payload JSON；退出码语义（`deny_exit_codes`，exit 2 = 阻塞通道）；`${HOOKS_DIR}` 占位 |
| forge-asset schema | `console/packages/schema/`（`forge-asset/1`） | 资产信封、kind 枚举、`platforms` 字段、指纹口径（hashVersion 4） |

- 框架发 semver tag（如 `engine-v0.1.0`）；**只有契约面变更才升版本**。
- 资产库 `manifest.yaml` 声明需要的契约版本范围（如 `requires: { hooks-engine: ">=3" }`）。
- 资产版本 = git 提交 + 内容 sha256 指纹（真源库现口径），不逐资产 semver。

## 4. 测试三层

| 层 | 位置 | 测什么 | 数据 |
|---|---|---|---|
| 框架单测 | dev-forge `console/**`、`tests/`（机制部分） | 引擎机制、schema、store/overlay/derive/reconcile | 合成 fixture，不读资产库 |
| 契约测试 | dev-forge | 规则 schema、脚本退出码/stdin 协议、forge-asset schema 不变 | fixture |
| 资产测试（含钩子 e2e） | 资产库 `tests/` / `<类别>/<id>/tests/` | 某规则/某业务脚本的实际行为 | 把引擎当外部工具，按 pin ref 检出 dev-forge |

交汇门：资产库 CI 检出 dev-forge @ pin 跑全套；dev-forge CI 定时（每晚）拉资产库 main 用引擎 head 跑资产全套；契约测试挡中间。

## 5. 目标布局

### dev-forge（框架，`~/tools/dev-forge`）

```
dev-forge/
├─ packages/
│  ├─ schema/    # 框架契约包（@forge/schema）：forge-asset/1
│  ├─ collectors/# 引擎一致性包（@forge/collectors）：按层分目录（Phase 1 落地）
│  │  ├─ core/      # 契约类型、配置、身份/指纹、纯逻辑（line-diff/split-diff/redact/git-history/derive/effective）
│  │  ├─ store/     # 真源库 + 台账：first-party-store、overlay、registry、projection-links
│  │  ├─ scan/      # 扫描与对账：reconcile、external；sources/ = dev-forge 自身域采集器与观测采集器
│  │  └─ platforms/ # 适配层：contract.ts（平台契约）、claude-code/、multica/（各平台采集器与物化）
│  ├─ engine/    # （Phase 2 落位）钩子引擎机制：wrapper/dispatcher/unified-hook.sh/engine.js/when-ops.js/validate-rules.js + state
│  ├─ server/    # HTTP API + SSE + 静态托管（ExecStart 路径保持 console/packages/server/dist/index.js 不变）
│  └─ migrate/   # （Phase 4 口子）迁移引擎：plan/apply/rollback/audit
├─ apps/console/ # Web UI
├─ platforms/    # （Phase 3 末/物理拆库后）平台契约 YAML
├─ plugins/      # （Phase 3 末）外部采集器（原 collectors.d）
├─ bootstrap/    # 安装器（hooks 挂载注册、doctor、rollback）
└─ docs/

> **Phase 1 落地口径（Owner 2026-12-16 审核过的降险调整）**：先采用「包内目录分层」
> （`packages/collectors/src/{core,store,scan,platforms}`，`@forge/collectors` 作为对外门面），
> 不立即拆成多个 pnpm 包——server/e2e 的 import 与 CI 构建链在物理拆库（Phase 2/3）时再动，
> 降低单次改动面。概念边界与测试三层不受影响；引擎物理落位 `packages/engine/` 放在
> Phase 2 生产切换（bootstrap 重新注册）时执行，避免 Phase 1 触碰线上挂载路径。
```

### dev-forge-assets（资产库，`~/tools/dev-forge/assets`，独立私有仓，嵌套在 dev-forge 检出内）

> **落点约定（Owner 2026-12-17）**：资产库检出在 dev-forge 检出内的 `assets/` 目录，
> 外层 git 通过 `.gitignore` 忽略 `assets/`（不跟踪、不 submodule、不钉 SHA）；`assets/`
> 自身是独立 git 仓（远端 `Popkit-Games/dev-forge-assets`），历史、CI、测试各自独立。
> 物理收纳一处、逻辑两仓——资产目录结构规范见下文"资产目录契约"。

```
dev-forge-assets/
├─ hooks/<id>/        # rules-v2.json + rules.d/ + repos.json + scripts/ + manifest.yaml
├─ autopilots/<id>/   # 巡逻脚本 + configs + review-prompts（含 ledger 与 review-state.json）
├─ adapters/<id>/
├─ services/<id>/     # launch/：systemd/launchd 模板 + toolchain-start.sh
├─ repo-sync/<id>/    # daemon + repos.d
├─ patches/<id>/
├─ toolchain/<id>/
├─ scripts/<id>/
├─ tests/             # 资产测试（钩子 e2e、业务脚本测试）
└─ docs/              # hooks 指南、autopilots.md、archive
```

每个资产目录 `manifest.yaml` 最小字段：`id / kind / owner / lifecycle / criticality / platforms / requires`；可选 `scope: { machines: [...] }`、`dependsOn`。

## 6. 钩子「架构 / 内容」分离（Phase 1–2 实现）

- 引擎加可配置根，全部默认值保持现行行为（兼容旧布局）：
  - `HOOKS_RULES_DIR`：规则文件所在根（默认 `__dirname`）；`rules.d/` 相对它加载。
  - `HOOKS_SCRIPTS_DIR`：`${HOOKS_DIR}` 解析目标（默认 `dirname(dirname(configFile))`，即现行布局）。
  - `HOOK_REPO_REGISTRY`：`repos.json` 路径（默认 `__dirname/repos.json`）。
  - `HOOK_STATE_DIR`：one_shot 哨兵目录（默认 `__dirname/state`，已有）。
- `bootstrap/bootstrap.sh` 渲染挂载点时，把资产根（`assetRoot`）以环境变量/包装参数注入 wrapper，wrapper 再 export 给引擎；`~/.claude/settings.json` 的 command 仍指向 `hook-wrapper.sh`。
- 切换时迁移 `claude-hooks/unified/state/` 到新 `HOOK_STATE_DIR`，避免 one_shot 当天重新触发。

## 7. 迁移引擎（Phase 4 口子）

`packages/migrate/` 接口草案见 [`migration.md`](./migration.md)；本次只落空模块 + 文档，不实现。
