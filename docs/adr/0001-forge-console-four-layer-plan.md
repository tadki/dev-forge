# ADR-0001：forge-console 四层解耦方案与演进

- **状态**：Accepted（方案 2026-11-02 立稿、M0+M1 已实施上线；2026-12-18 依 Owner 指令整理为决策记录，原方案稿删除；决策 2 的 provenance 双标签口径被 ADR-0011 收编——归属唯一标签 = declared，自建/依赖架边界语义保留）
- **日期**：2026-11-02（摸底基准），2026-11-03（M0+M1 上线）
- **关联**：现状见 [architecture/console.md](../architecture/console.md)；契约见 [contracts/console.md](../contracts/console.md)；模块 owns 见 [module-boundaries.md](../architecture/module-boundaries.md)

## 背景

2026-11-02 对本机（WSL 105）实盘摸底发现：harness 体系资产（agents / 指令 / hooks / skills / 服务 / autopilots）约一半已是 JSON 数据（rules、repos.d、registration manifest、toolchain-reports、multica API），另一半散在 markdown、脚本常量与平台侧调度里；同名资产存在版本漂移（KOL 家族 CLAUDE.md 多副本分叉、规则互相矛盾）。不查源码无法回答「harness 里有什么、挂在哪、谁在跑、健康吗」。

## 决策

1. **四层解耦**：采集器（Collectors）→ 标准资产模型（`forge-asset/1`）→ 只读 API（token + SSE）→ Web UI（React）。新增监控域 = 新增一个采集器（内置模块 / `collectors.d/` 外部脚本 / REST 推送三选一），其余层零改动；采集器崩溃不影响其余（诊断进 diagnostics，不进资产流）；未知 kind 落通用渲染器兜底。
2. **provenance 边界**：主清单只收自建 infra（`first-party`）；平台自带与第三方内容标 `third-party` 归入依赖架（仍采集——它们真实影响 effective harness，但不进主清单、不参与迁移、UI 默认折叠）。自建配置作用于第三方组件时，配置本身算自建。
3. **只读优先，动作走确认门**：首期全部端点无副作用；后续演进出的动作面（reconcile 动作、versioning 操作、migrate apply/rollback、intake confirm）一律带 confirm 门 + 备份 + 审计，不自动应用。
4. **作用域 lattice**：五层轴（User → Workspace → Project → Agent → Session/Task），每个 kind × 轴的格子取四值（●可配置强制 / ◐可配置仅约定 / ◇派生 / —无意义）；位置型资产没有作用域配置；Session 层是实例不是资产；挂载（attach）与生效细化（applies）分离。
5. **hook 条件语言单向投影，不重构引擎**：编写权留在 rules JSON，console 把引擎字段翻译成 lattice 展示；「声明 vs 强制」偏差提示是一等公民功能。后续已落地引擎 `repo`/`cwd` 条件 op，使 push-guard 类规则的声明与强制合一。
6. **Effective Harness 合成语义**（沿轴就近、按 kind 定则）：instructions = 拼接；skills/MCP = 并集；model/env = 就近覆盖（agent > project > workspace > user）。
7. **Workspace 语义**（Owner 2026-11-05）：所有 harness 同属一个 workspace（jerry / Jerry's Forge）；各仓库是隶属于它的项目。注册制：`console.config.yaml` 的 `workspaces` 声明成员 project（git 为仓库身份），scanRoots 全量扫描废除。
8. **设计系统**：KOL 形制移植（Neo-Brutalism × 打字机档案 · 方案 E 紫调夜幕），色板/字号/间距/阴影全部 tokens 化（`apps/web/src/styles/tokens.css` 为唯一色板源，禁散值 hex），无组件库。

## 演进与取代关系

| 方案原设计 | 现状 |
|---|---|
| 内置采集器 12 个 | 14 个（autopilot 拆为 registration/script，`report` 退役为观测视图、`deployment` 折入 agent payload、新增 `patch`） |
| hooks 数据源在 `claude-hooks/` | 资产拆库至 `assets/hooks/`（引擎在 `packages/engine/`）；挂载点 9 → 11 |
| M2/M3 迁移与动作（终极愿景） | Phase 4 以 `@forge/migrate`（plan/apply/rollback）、`@forge/versioning`（组合版本树）、intake（收编）、forge CLI/HTTP 面实现，语义经 [ADR-0002](0002-asset-model-v2-files-and-compositions.md) 重定义 |
| 逐页清单（§7.2）/ API 逐条（§5） | 现状页面与 API 面以 [contracts/console.md](../contracts/console.md) 与 `console/packages/server/src/` 为准，方案稿不再维护 |

## 备选方案与否决理由

- **只做静态文档/报告**：漂移是持续状态，静态稿必然滞后；无 API 则脚本与 agent 无法消费同一份事实。
- **为 console 重构 hooks 引擎作用域**：引擎已有更细的条件 DSL，单向投影展示即可；需要仓库级强制时扩引擎 op（已做），不在 console 造第二套作用域。
- **组件库 UI**：KOL 形制是强定制 CSS，组件库只会帮倒忙。
- **Windows 侧 harness 全量采集**：首期只登记存在性，采集通道（/mnt/c）成本高收益低，M1 后再定。

## 后果与代价

- **收益**：一屏可答「有什么/挂在哪/谁在跑/健康吗」；漂移检测成为一等能力（KOL 家族 CLAUDE.md 漂移组实证）；同一份资产模型直接成为迁移 dry-run 与 Phase 4 版本管理的基座。
- **代价**：multica CLI JSON 无契约保证（采集器带 schema 宽容层 + 升级后 smoke）；firelog 高频写用轮询 + offset 增量；服务曾跑在独立 worktree（现已在主检出 systemd 常驻，见 `console/README.md`）。
- **风险**：漂移告警需区分「预期分叉（worktree）」与「意外漂移」，否则告警疲劳。
