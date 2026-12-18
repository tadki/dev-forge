# dev-forge 框架 / 资产盘点（Phase 0 冻结基线 2026-12-16）

> 口径：`git ls-files` 计数的 tracked 文件；分类按「框架（留 dev-forge）/ 资产（迁 dev-forge-assets）/ 测试 / 文档 / 配置」。  
> 迁移去向见各表「去向」列，目标布局见 [`architecture.md`](./architecture.md)。

## 1. 总览

| 顶层路径 | tracked 文件 | 性质 | 去向 |
|---|---:|---|---|
| `console/` | 146 | **框架**（资产管理与 Console） | 留 dev-forge（内部重排为 packages/*） |
| `claude-hooks/` | 31 | 机制 = 框架；内容 = 资产 | 机制 → `packages/engine/`；内容 → 资产库 `hooks/` |
| `bootstrap/` | 5 | 框架安装器（hooks 挂载注册） | 留 dev-forge |
| `autopilots/` | 26 | **资产**（multica 平台对象 + 评审模板） | 资产库 `autopilots/` |
| `adapters/` | 16 | **资产**（胶水脚本） | 资产库 `adapters/` |
| `launch/` | 11 | **资产**（服务定义：systemd/launchd 模板 + 启动脚本） | 资产库 `services/` |
| `repo-sync/` | 6 | **资产**（同步服务 + 注册表） | 资产库 `repo-sync/` |
| `toolchain/` | 5 | **资产**（日检 + hybrid_search 旁路） | 资产库 `toolchain/` |
| `patches/` | 2 | **资产**（本地补丁脚本 + state） | 资产库 `patches/` |
| `scripts/` | 1 | **资产**（`reconcile-working-branch.sh`） | 资产库 `scripts/` |
| `tests/` | 187 | 混合：机制测试（留）+ 资产测试（走） | 见 §3 |
| `docs/` | 47 | 混合：框架方案 + 资产文档 + 台账/归档 | 见 §4 |
| `.grepai/` `.github/` `.githooks/` `.coveragerc` `.gitignore` `README.md` `CLAUDE.md` | 8 | 仓库自身配置/CI | 留 dev-forge（CI 随拆分重写；`.coveragerc` 随 pytest 测试走） |

## 2. 框架部分（留 dev-forge）

### 2.1 `console/`（146）

| 路径 | 文件数 | 现状职责 | Phase 1 去向 |
|---|---:|---|---|
| `console/packages/schema/` | 7 | forge-asset/1 契约：zod schema + JSON Schema + 类型 | `packages/core/` |
| `console/packages/collectors/src/` 非 collectors/ 子目录部分 | ~34 | 引擎内核：`config.ts` `registry.ts` `overlay.ts` `derive.ts` `effective.ts` `first-party-store.ts` `store-content.ts` `projection-links.ts` `reconcile.ts` `projection-links.ts` `platforms.ts` `materialized-instructions.ts` `redact.ts` `git-history.ts` `line-diff.ts` `split-diff.ts` `util.ts` `types.ts` `external.ts` `index.ts` `cli.ts` | `core/`（纯逻辑）、`store/`（store/overlay/derive/registry 相关）、`scan/`（reconcile/快照/采集调度）、`platforms/`（平台契约类型与默认值） |
| `console/packages/collectors/src/collectors/` | 21 | 按来源/平台的采集器（`claude-global` `claude-projects` `multica` `devforge-hooks` `devforge-autopilots` `devforge-adapters` `devforge-patches` `devforge-launch` `services` `sessions` `health` `devforge-firelog` + 测试 + fixture） | 按平台归属拆到 `platforms/claude-code/`、`platforms/multica/`；devforge 自身域采集器归 `scan/` 或 `platforms/`（按采集根 `assetRoot`） |
| `console/packages/server/` | 19 | API/engine/actions/静态托管 | 留 `packages/server/`（ExecStart 路径不变） |
| `console/apps/web/` | 41 | Web UI 11 页 | 迁 `apps/console/`（Phase 1 可选；保持构建产物路径 `console/apps/web/dist` 稳定） |
| `console/e2e/` | 7 | Playwright E2E（fixture 采集器） | 随 web 走 |
| `console/platforms.d/*.yaml` | 2 | 平台契约（claude-code、multica） | 留框架 `platforms/`（或保持 `console/platforms.d` 到 Phase 3 再迁） |
| `console/registry.d/owned.yaml` | 1 | 自建资产台账（**数据**，含 7 处 `/home/jerry/tools/dev-forge/...` pathPrefix） | 留 dev-forge 作为真源库/台账数据；pathPrefix 随资产搬出改为 `<assetRoot>` 语义 |
| `console/collectors.d/` | 3 | 外部采集器投放目录 | 留 `plugins/collectors.d/`（`plugins/` 改名可延后） |
| `console/deploy/forge-console.service` | 2 | 部署单元模板 | 留 dev-forge |

`console.config.yaml` 是**机器本地配置**（`home`/`devforge`/workspace 项目路径），已加 `assetRoot`/`machineProfile`/`hooksEngineDir` 可选字段（见 `machines.md`）。

### 2.2 `claude-hooks/`（31）架构 / 内容切分

| 文件 | 性质 | 去向 |
|---|---|---|
| `hook-wrapper.sh`、`dispatcher.sh` | 机制（入口层/路由层） | 框架 `packages/engine/` |
| `unified/unified-hook.sh`、`unified/engine.js`、`unified/when-ops.js` | 机制（v2 引擎） | 框架 `packages/engine/unified/` |
| `validate-rules.js` | 机制（规则 schema 校验器） | 框架 `packages/engine/` |
| `scripts/lib/hook-fire-path.lib.sh` | 机制（firelog 单源） | 框架 `packages/engine/scripts/lib/`（entry 依赖） |
| `unified/state/`（7497 个 `.hook-fired-*` 哨兵，gitignored） | 运行态 | 切换时迁到新 `HOOK_STATE_DIR` |
| `unified/rules-v2.json` + `unified/rules.d/*.json`（6 文件） | **内容**（hook-rule 资产） | 资产库 `hooks/<id>/rules*` |
| `unified/repos.json` | **内容**（规则仓库门控注册表） | 资产库 `hooks/<id>/` |
| `scripts/*.sh`（14 个业务脚本）+ `scripts/lib/{read-stdin.lib.sh,gitlink-probe.sh,godot-mcp-launch-path.lib.sh}` | **内容**（hook-script 资产） | 资产库 `hooks/<id>/scripts/` |

### 2.3 `bootstrap/`（5）

`bootstrap.sh` / `doctor.sh` / `rollback.sh` / `registry-patch.js` / `hooks-registration.json` —— 框架安装器：把引擎挂载点渲染进 `~/.claude/settings.json`（备份 + 幂等校验 + 回滚）。拆库后 `hooks-registration.json` 的 `runtime_artifacts` 需按「机制 + 资产库内容」两处根渲染。**留 dev-forge**。

## 3. 测试切分（`tests/` 187）

| 类别 | 文件数（约） | 例子 | 去向 |
|---|---:|---|---|
| 钩子机制测试 | ~10 | `test_v2_unified_engine_p0.sh`、`validator.test.mjs`、`test_hooks_5_1_registration.sh`、`test_hooks_architecture_see188.sh`、`test_see1330_*`/`test_see1516_*` 等引擎/契约类 | dev-forge `tests/`（机制 + 契约） |
| 钩子业务脚本测试 | ~80 | `test_push_guard_*`、`test_mention_check_*`（15）、`test_atlas_taskflow_*`（15）、`test_auto_pr_*`（5）、`test_stop_guard_*`、`test_taskstop_*`、`test_grepai_*`（3）、`test_repo_checkout_*`（13，env 排除）、`test_gdformat_*` 等 | 资产库 `hooks/<id>/tests/`（按脚本归属） |
| autopilots 测试 | 18 + 21 `test_build_review_prompt_*` 等 | `tests/autopilots/`、`test_version_check_*`、`test_build_review_prompt_*` | 资产库 `autopilots/<id>/tests/` |
| adapters 测试 | 13 | `tests/adapters/`、`test_upgrade_multica_selfhost_*`、`test_workspace_env_check_adapter.sh` | 资产库 `adapters/<id>/tests/` |
| repo-sync 测试 | 21 | `tests/repo-sync/` | 资产库 `repo-sync/<id>/tests/` |
| toolchain 测试 | 17 | `test_toolchain_daily_check_*`、`test_toolchain_start_*` | 资产库 `toolchain/<id>/tests/` |
| launch/健康/其它 | 其余 | `test_platforms_*`（console 侧已有单测）等 | 逐文件判定 |

切分规则：**测谁跟谁走**——测引擎机制/规则 schema/脚本框架契约 → 框架；测某条规则或某业务脚本 → 资产库（引擎按 pin ref 安装为外部工具）。`tests/run_all.sh` 拆成两份：框架机制 runner（留 dev-forge CI）+ 资产 runner（资产库 CI）。

## 4. 文档切分（`docs/` 47）

| 路径 | 性质 | 去向 |
|---|---|---|
| `docs/harness-console-plan.md` | 框架设计文档 | 留 dev-forge `docs/` |
| `docs/refactor/*.md` | 本次重构文档 | 留 dev-forge `docs/refactor/` |
| `docs/hooks-implementation-guide.md`、`hooks-usage-rules.md`、`hooks-v2-migration-map.md` | 钩子使用/迁移指南（资产文档，但指南含引擎机制说明，先随资产库搬） | 资产库 `docs/`（Phase 2） |
| `docs/autopilots.md` | multica autopilot 定义与流程 | 资产库 `docs/`（Phase 3） |
| `docs/archive/`（33） | 历史钩子备份快照 | 资产库 `docs/archive/` |
| `docs/ledger/repo-structure/`（5） | 仓库结构周检台账 | 留 dev-forge（记 dev-forge 历史） |
| `docs/dev-forge-migration-plan.md`、`dev-forge-cutover.md`、`ci-setup-report.md`、`toolchain-history-incident-see1449.md` | 历史记录 | 留 `docs/archive/` 或原地（Phase 3 整理） |

## 5. 生产接线清单（搬运时必须同步改）

| 接线 | 当前值 | 影响阶段 |
|---|---|---|
| `~/.claude/settings.json` 11 时点 hooks command | `/home/jerry/tools/dev-forge/claude-hooks/hook-wrapper.sh <Event> unified-hook` | Phase 2（引擎迁 `packages/engine/` 时经 `bootstrap.sh` 改注册，不手改） |
| `engine.js` 配置发现 | `__dirname/rules-v2.json`；`rules.d/` 同级；`HOOKS_DIR = dirname(dirname(configFile))`；`repos.json` 锚 `__dirname`；`HOOK_STATE_DIR ?? __dirname/state` | Phase 1（加 `HOOKS_RULES_DIR`/`HOOKS_SCRIPTS_DIR`/`HOOK_REPO_REGISTRY`/`HOOK_STATE_DIR` 配置化） |
| `forge-console.service`（user） | WorkingDirectory/ExecStart=`%h/tools/dev-forge/console/...`；`ReadWritePaths=%h/tools/dev-forge`（另含 grepai/gqt/.claude/multica_workspaces）/mnt/d | Phase 3（加 `%h/tools/dev-forge-assets`） |
| `console.config.yaml` | `devforge: /home/jerry/tools/dev-forge`；workspace projects 5 条路径 | Phase 0 加可选字段；Phase 3 `assetRoot:` 指向资产库 |
| 采集器根路径 | `devforge-*` 5 个采集器 `join(ctx.paths.devforge, ...)`；`services` 读 `repo-sync/repos.d`；`claude-projects` 读 project 路径 | Phase 1 改 `ctx.paths.assetRoot`（默认 = devforge） |
| `registry.d/owned.yaml` | 7 处 `/home/jerry/tools/dev-forge/...` pathPrefix | Phase 2/3 随搬出改指资产库（或 `<assetRoot>` 前缀规则） |
| `platforms.d/claude-code.yaml` / `multica.yaml` | `<devforge>/claude-hooks`、`<devforge>/autopilots`、`<devforge>/patches` 等 | Phase 2/3 改指资产库对应目录 |
| `launch/systemd/toolchain-start-all.service`（system） | ExecStart=`/home/jerry/tools/dev-forge/launch/toolchain-start.sh`；`EnvironmentFile=/home/jerry/.config/dev-forge/toolchain.env` | Phase 3（`launch/` 搬出时改 ExecStart + daemon-reload + 验证） |
| `repo-sync/repos.d/*.json`（4） | `devforge`（enabled false）、`kol`、`gqt`、`godot-mcp` 绝对路径 | Phase 3 随 `repo-sync/` 搬出，落点改资产库；`devforge` 条目含义重定 |
| `~/.config/systemd/user/`（4 个 unit） | forge-console、forge-console-dev、grepai-watch-seed、multica-telegram-notifier | Phase 3：`multica-telegram-notifier` 的 ExecStart 在 `adapters/`，搬出时改；grepai-watch 的 `--project dev-forge` 视需要加 `dev-forge-assets` |
| multica 平台 autopilot（7 active：`4669e3e9` 仓库结构周检、`cc0e3567` 工具链半周检、`a08b4ae1` 架构半周检、`02ecd802` 工具链日检、`5a40f7e4` 架构日检、`7f54ea39` Multica 更新、`5513ff4d` 扫描补 issue） | description/instructions 写死 `dev-forge/autopilots/...` 检出路径 | Phase 3 改平台描述（两次调度之间切换 + 手动触发验证） |
| `toolchain/toolchain_daily_check.py` | `CANONICAL_LAUNCH_DIR_REL` 等 launcher/canonical 判据 | Phase 3 随 `launch/` 换根同步改 |
| `patches/hindsight-local-mods.state.json` | `applierPath` 记录 `/home/jerry/tools/dev-forge/patches/...` | Phase 3 搬出后更新 state/重放判定 |
| CI `.github/workflows/ci.yml` | lint globs（`claude-hooks bootstrap launch adapters autopilots tests`）、engine-tests、console | Phase 2/3 改为框架 CI；资产库另建 CI |
| `repo-sync/repos.d/devforge.json` | 跟踪 `tadki/dev-forge` `enabled:false` | Phase 3 含义重定（dev-forge 走 PR 合入） |
| `claude-hooks/unified/repos.json` | push-guard 仓库注册表（devforge/kol/gqt/godot-mcp） | Phase 2 随 `repos.json` 进资产库；新资产库仓如需本地防护，按需登记 |

## 6. 硬编码路径反推（`git grep /home/jerry/tools/dev-forge`，15 个 tracked 文件）

- 框架配置/声明：`console/console.config.yaml`、`console/registry.d/owned.yaml`（7 处）
- 测试/fixture：`console/packages/collectors/src/overlay.test.ts`（6）、`console/e2e/fixtures.config.yaml`、`console/e2e/fixtures/core.json`、`console/e2e/fixtures/registry.d/owned.yaml`、`console/e2e/console.spec.ts`、`console/packages/collectors/src/collectors/services.test.ts`
- 资产内路径：`repo-sync/repos.d/devforge.json`、`patches/hindsight-local-mods.state.json`、`launch/systemd/toolchain-start-all.service`
- 文档：`README.md`、`docs/dev-forge-migration-plan.md`、`docs/harness-console-plan.md`、`docs/hooks-implementation-guide.md`

## 7. 生产基线（2026-12-16T14:08Z，全流程对照）

见 [`baseline.md`](./baseline.md)。
