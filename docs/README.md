# dev-forge 文档索引

本页是 dev-forge 仓库全部文档的入口：哪篇文档讲什么、归哪一类、按什么规范写。写或改文档之前先读[文档维护指引](doc-maintenance.md)；每一类的写作契约与格式模板在 `doc-specs/`。体系采用 gqt 分层文档标准，见 [ADR-0003](adr/0003-adopt-gqt-layered-doc-system.md)。

## 1. 按问题找文档

| 要做什么 | 读 |
|---|---|
| 了解项目是什么、怎么装 | [`README.md`](../README.md) |
| 知道在本仓什么不能做、改之前读什么 | [`CLAUDE.md`](../CLAUDE.md) |
| 理解模块分层、依赖红线、谁读写什么状态 | [`docs/architecture/overview.md`](architecture/overview.md) 与 `docs/architecture/` 各篇 |
| 查 JSON 结构、CLI 子命令、退出码、写入边界的精确定义 | [`docs/contract.md`](contract.md)（入口）与 `docs/contracts/` 分册 |
| 知道为什么这样设计 | `docs/adr/`，见第 3.4 节 |
| 跑某个任务，或排查报错 | [`docs/runbook/README.md`](runbook/README.md) 及其分册 |
| 参与开发：跑测试、看 CI、加套件 | [`docs/engineering/README.md`](engineering/README.md) |
| 查结构巡检的历史提报与条目状态 | [`docs/ledger/`](ledger/) |
| 写或改任何文档 | [`docs/doc-maintenance.md`](doc-maintenance.md)（维护的单一入口） |

## 2. 文档类别

每篇文档只归属一类，同一类文档遵守同一份规范。

| 类别 | 职责 | 路径 | 语言 | 篇幅上限 | 规范（写作契约 + 格式模板） |
|---|---|---|---|---|---|
| 门面导航 | 项目是什么、怎么装、从哪继续读 | `README.md` | 英文 | ≤150 行且 ≤12KB | [facade.md](doc-specs/facade.md) |
| Agent 护栏 | 本仓禁令与文档路由 | `CLAUDE.md` | 中文 | ≤100 行且 ≤8KB | [guardrails.md](doc-specs/guardrails.md) |
| 架构现状 | 现在的结构、依赖红线、读写权 | `docs/architecture/*.md` | 中文 | 单篇 ≤250 行且 ≤30KB | [architecture.md](doc-specs/architecture.md) |
| 机器契约 | JSON 结构、CLI 子命令、退出码、写入边界 | `docs/contracts/*.md`，入口 `docs/contract.md` | 中文 | 单篇 ≤300 行且 ≤40KB | [machine-contract.md](doc-specs/machine-contract.md) |
| 决策记录 | 为什么这样设计、放弃了什么 | `docs/adr/NNNN-*.md` | 中文 | 单篇 ≤120 行且 ≤12KB | [adr.md](doc-specs/adr.md) |
| 操作指南 | 任务怎么跑通、报错怎么排 | `docs/runbook/*.md` | 英文 | 单篇 ≤200 行且 ≤20KB | [runbook.md](doc-specs/runbook.md) |
| 工程指南 | 怎么参与开发：测试、扩展、CI | `docs/engineering/*.md` | 中文 | 单篇 ≤300 行且 ≤30KB | [engineering-guide.md](doc-specs/engineering-guide.md) |
| 接入模板 | 给接入方拷贝的骨架 | `docs/templates/*` | 中文说明 | 不设 | [adoption-template.md](doc-specs/adoption-template.md) |
| 周期台账 | 巡检 autopilot 的按期落账 | `docs/ledger/<域>/YYYY-MM.md` | 中文 | 不设 | [ledger.md](doc-specs/ledger.md) |
| 文档体系 | 类别、登记、维护方法 | `docs/README.md`、`docs/doc-maintenance.md`、`docs/doc-specs/` | 中文 | 索引 ≤200 行；指引 ≤450 行且 ≤40KB；规范单份 ≤150 行 | [meta.md](doc-specs/meta.md) |

所有类别共同遵守[通用写作契约](doc-specs/_common.md)。KB 按 1000 字节计，用 `wc -c` 量。

## 3. 逐篇登记

状态有三种：**就位**（路径、篇幅、语言符合类别契约）、**待迁移**（需要拆分、改写、移动或去重）、**规划中**（位置已定，文件尚未创建）。本页登记的文档当前全部就位，所以表中省略状态列；出现不符合类别契约的文档时，补上状态列并写明下一步。

### 3.1 门面与护栏

| 文档 | 讲什么 |
|---|---|
| [`README.md`](../README.md) | 项目门面：定位、能力、入口树、快速上手、文档导航 |
| [`CLAUDE.md`](../CLAUDE.md) | 分支与合并纪律、编码规范、文档路由 |

### 3.2 架构现状

| 文档 | 讲什么 |
|---|---|
| [`docs/architecture/overview.md`](architecture/overview.md) | 全局三条主链、模块边界、依赖红线、关键状态读写矩阵 |
| [`docs/architecture/framework-boundaries.md`](architecture/framework-boundaries.md) | 框架边界铁律、契约面、测试三层、双仓布局、钩子架构/内容分离机制 |
| [`docs/architecture/module-boundaries.md`](architecture/module-boundaries.md) | 模块边界契约与核查清单（Owner 2026-12-18 定稿；owns 矩阵、数据流锚点、重复地图、核查清单） |
| [`docs/architecture/machines.md`](architecture/machines.md) | 机器 profile 口子、console.config 配置分层、171 CI runner 现状与坑 |
| [`docs/architecture/console.md`](architecture/console.md) | forge-console 四层结构、动作面、安全边界、设计系统、运行部署指针 |

### 3.3 机器契约

入口是 [`docs/contract.md`](contract.md)：调用形态、分册导航、deferred 登记。

| 分册 | 管什么 |
|---|---|
| [`contracts/forge-cli.md`](contracts/forge-cli.md) | `forge-registry.json` entry schema、`bin/forge` 子命令面、两类投影、响应信封、投影区布局与同步纪律、forge HTTP 面 |
| [`contracts/versioning.md`](contracts/versioning.md) | 组合版本树（git 语义映射、truth=库基线、物化布局、adopt 三向裁决、消费方矩阵） |
| [`contracts/migrate.md`](contracts/migrate.md) | 迁移引擎 plan/apply/rollback、declare 声明动作、写入边界与共享原语 |
| [`contracts/console.md`](contracts/console.md) | `forge-asset/1` 信封与 Asset 字段、kind 枚举、scope lattice、Effective 合并语义、API 面与采集器契约 |

### 3.4 决策记录

| 编号 | 标题 |
|---|---|
| [ADR-0001](adr/0001-forge-console-four-layer-plan.md) | forge-console 四层解耦方案与演进（裁决 2026-11-02，补录 2026-12-18；provenance 双标签口径被 ADR-0011 收编） |
| [ADR-0002](adr/0002-asset-model-v2-files-and-compositions.md) | 资产模型 v2：文件库 + 组合壳，文件不建版本树 |
| [ADR-0003](adr/0003-adopt-gqt-layered-doc-system.md) | 采用 gqt 分层文档体系（补录：初版为十一类含归档，ADR-0004 撤销归档后为十类） |
| [ADR-0004](adr/0004-drop-archive-category.md) | 撤销「归档」类别——拆净即删，不设 docs/archive/ |
| [ADR-0005](adr/0005-adapter-per-platform-read-write.md) | 平台适配器统一——per-platform 读写收口 + 写执行原语共享 |
| [ADR-0006](adr/0006-asset-page-four-slices.md) | 资产页四切片（版本树/平台/注册表/文件）+ 对账归注册表切片（文件切片口径被 ADR-0011 收编） |
| [ADR-0007](adr/0007-version-tree-registry-only.md) | 版本树只给组合资产 + 文件层漂移归对账（Asset Model 收敛） |
| [ADR-0008](adr/0008-segments-file-wrapping.md) | 非文件资产包装成文件（segments / kindFileShape） |
| [ADR-0009](adr/0009-three-dimension-model.md) | 三维正交模型——扫描锚位置 / 归属靠声明 / 版本分两线（归属标签口径被 ADR-0011 收编） |
| [ADR-0010](adr/0010-reconcile-versioning-unified-base.md) | 对账与版本管理统一基座——Git 为核心，杜绝重复对比/重复写入 |
| [ADR-0011](adr/0011-provenance-retirement-declared-only.md) | provenance 退役——声明唯一归属，扫描纯化为观测，段改动走清单+通道 |
| [ADR-0012](adr/0012-asset-three-classes.md) | 资产三分类——文件组合 / 平台对象包装 / 段级通道生效 |
| [ADR-0013](adr/0013-asset-references.md) | 资产引用模型——内容内引用 + 派生索引 + refs 闭包 |
| [ADR-0014](adr/0014-platform-adaptation-framework.md) | 平台适配框架——变/不变分离 + 适配契约 schema + 完整性门禁 |
| [ADR-0015](adr/0015-reclaim-bazel-orphan-output-bases-with-aspect-gc.md) | Bazel 孤儿输出目录回收改采 Aspect CLI 的 `aspect gc`（严格孤儿策略），不自写脚本 |

### 3.5 操作指南

| 分册 | 讲什么 |
|---|---|
| [`runbook/README.md`](runbook/README.md) | runbook 索引、通用约定（服务活性判定、token 文件边界） |
| [`console/README.md`](../console/README.md) | forge-console 运行手册（构建、部署、LAN 访问、HMR；中文，随组件走，此处指针） |

### 3.6 工程指南

| 文档 | 讲什么 |
|---|---|
| [`docs/engineering/README.md`](engineering/README.md) | 入口：测试车道总览、常用命令、必需检查 |
| [`docs/engineering/testing.md`](engineering/testing.md) | run_all 发现规则、EXCLUDED 归因清单、编写纪律、各车道通过判据 |
| [`docs/engineering/ci.md`](engineering/ci.md) | CI 三 job、draft PR 省量、gqt 复杂度门与 pin |

### 3.7 接入模板

暂无。规范见 [adoption-template.md](doc-specs/adoption-template.md)；将来落 `docs/templates/`。新平台能力矩阵骨架现随代码走（见第 4 节）。

### 3.8 周期台账

| 位置 | 讲什么 |
|---|---|
| [`docs/ledger/repo-structure/`](ledger/) | 仓库结构周检台账，按月落账 `YYYY-MM.md`（2026-08 起 5 期）；落点与周检模板（资产库 `repo_structure_review_prompt.md`）绑定，不得改路径 |
| 资产库 `assets/autopilots/review-prompts/architecture/ledger/` | 架构日检台账（assets 树内；与本页互指，统一落点待 Owner 裁决，台账条目 `ba6c350ed1`） |
| 资产库 `assets/autopilots/review-prompts/toolchain/ledger/` | 工具链周检台账（assets 树内；与本页互指，同上） |

### 3.9 文档体系

| 文档 | 讲什么 |
|---|---|
| [`docs/README.md`](README.md) | 本索引 |
| [`docs/doc-maintenance.md`](doc-maintenance.md) | 文档维护指引：维护者入口表、短路径、全流程六步、耦合检查、自检、交付、例行维护 |
| `docs/doc-specs/*.md` | 通用写作契约一份，类别规范十份；入口 [\_common.md](doc-specs/_common.md) |

## 4. 不属于本文档体系的文本资产

| 资产 | 性质 | 归谁管 |
|---|---|---|
| `assets/` 整树 | dev-forge-assets 库的 gitignore 嵌套检出（hooks 内容、autopilots、adapters、services、toolchain、docs、tests） | 资产库自己的文档体系；本仓只链接（如根 README 的 hooks-implementation-guide 链接） |
| `console/README.md`、`console/collectors.d/README.md` | 组件运行手册与说明，随代码走 | console 组件；runbook 索引互指 |
| `console/platforms.d/*.yaml`、`console/registry.d/owned.yaml` | 平台契约与归属声明的真源文件，契约语义在文件头注 | 机器面；分册规划见 [`docs/contract.md`](contract.md) 第 3 节 |
| `console/packages/schema/` | `forge-asset/1` schema 定义 | schema 是事实源；契约分册与之对齐 |
| `platforms/codex/README.md` + `codex.yaml` | 平台口子说明与能力矩阵骨架（接入模板性质），随代码走 | platforms 组件 |
| `.githooks/README.md` | 本仓 git hooks 约定说明 | 随代码走 |
| `packages/engine/engine-paths.json`、`forge-registry.json`、`packages/engine/contract.json` | 机器面真源文件 | 契约分册与它们对齐；`forge-registry.json` 见 [`contracts/forge-cli.md`](contracts/forge-cli.md) |
| `.github/workflows/ci.yml` | CI 工作流真源 | 事实源；说明见 [`docs/engineering/ci.md`](engineering/ci.md) |

## 5. 登记规则

- 新增、移动、改名文档，或改变文档的类别，同一提交更新第 3 节。
- `docs/` 下每篇文档都必须在登记表里。没登记的就是孤儿文档，发现即补登或归位。
- 状态只取三种值之一；状态变化时写明下一步。
- 登记表只写位置、类别、状态与一句话内容，不写正文。
