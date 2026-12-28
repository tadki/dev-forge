# 模块边界契约（核查基准）

> Owner 2026-12-18 定稿。本文件是**后续开发的核查基准**：做完任何改动，照着 §4 核查清单审计一遍。
> 核心原则：**Git 为核心**——版本树是唯一对比/合并/历史基座；一个东西不扫多遍做同样的事；写面同样用共同基座。
> 语义背景见 [ADR-0002](../adr/0002-asset-model-v2-files-and-compositions.md)（三维模型、声明后果族、平台落点闭环、对账条目退役映射的决策由来）。
> 代码锚点行号对应 2026-12-18 的 main；函数名/路径优先于行号。

## §0 文件 / 资产（Asset Model 定稿，2026-12-18 复核）

> **文件只做「可引用的身份」（sha），版本树留给「组合快照」；
> 文件已有内容级历史，不再需要第二份。** 决策与配图说明见 [ADR-0002](../adr/0002-asset-model-v2-files-and-compositions.md)，下列条文以该定稿为准。

- **文件（底层文件）= 扫描面扫出来的东西**（脚本 / JSON / Markdown / 平台配置的文件化产物）。
  文件有指纹（sha256）与内容级历史（assets 仓 git 或真源库）；**文件不建版本树**，文件的变动
  （对账 / store-drift / content-drift）叫**文件身份漂移**，不是「资产版本变动」。
- **声明只有一层：对文件的声明**（`registry.d` 的 `match` → 哪些文件是自建的）。盖过戳的 = 自建**文件**，
  不是「自建资产」。采集器不能决定资产怎么组合。
- **资产 = 人手工注册的组合**（`forge-registry.json` 的 entry）：成员文件清单（truth_files 闭包）+ 每个成员
  的版本指纹（truthSha / 各平台指针的 sha）。**所有资产都是我们自己手工打包的组合**。
- **版本树 = 组合资产的版本**（`@forge/versioning` 的 `<组合 id>.git`：truth = 成员闭包快照，`projection/<platform>` = 平台指针）。
  版本树**只给组合**（列表只认 registry entries；非组合 id 查不到）。
- **投影出去的必须是资产**（生效单位是资产）：平台落点的文件/配置是资产的投影，不是文件投影。
- **两个版本层的边界**：资产版本管理（组合树，人工/仲裁：sync-truth / adopt / replay）与
  文件层（指纹 + 内容级历史，自动：对账呈现漂移 → 裁决）各自独立，互不替代。

### §0.1 资产三分类（ADR-0012，2026-12-28）

按「真源承载 × 生效通道」切分，三类互斥且穷尽：

| 类 | 真源 | 生效通道 | 现行例子 |
|---|---|---|---|
| 类 1 · 文件组合资产 | assets 仓真文件 + 组合树 | 文件投影（file-write / forge sync） | autopilot-script、hook-rule/hook-script、adapter |
| 类 2 · 平台对象资产 | 包装文件（kindFileShape，ADR-0008）+ 组合树 | 适配器通道（读=序列化、写=还原） | agent、autopilot-registration、mcp-endpoint（per-agent/claude-file）、skill（multica 副本） |
| 类 3 · 段级（通道生效）资产 | 自建面=文件组合（清单+安装器） | 安装器 verify/merge；落点共享宿主文件永不声明、不进树 | hook-registration（settings.json 挂载段）、patch（applier） |

判定规则：真源=自有文件 → 类 1/2（按生产形态）；真源=共享文件中的段 → 类 3；非内容（秘密/运行态/观测/第三方未声明文件）→ 排除。资产引用（内容内引用 + registry refs 闭包）见 [ADR-0013](../adr/0013-asset-references.md)；平台适配框架见 [ADR-0014](../adr/0014-platform-adaptation-framework.md)。

## §1 模块清单与 owns

| 模块 | owns | 不 owns |
|---|---|---|
| **扫描面**（adapter.read / collectors） | 按位置读回现状（平台域 + 自有领地）；capture 钩子（簿记写：sync-truth 基线 + 外部改动 capture，指纹门控） | 归属判定、对比结论、仲裁 |
| **声明面**（registry.d + asset.platforms） | 认领（自建/第三方）、支持平台、meta 盖章 | 读/写 |
| **版本树**（@forge/versioning + versioning-action） | **组合资产**的版本：truth ← sync-truth（成员闭包快照；类 2 为 assets 包装文件），projection/\<p\> ← capture / captureFiles（包装资产快照），adopt 三向合并；同一组合任意两副本：一致？/差在哪/**谁领先**（git diff / merge-base）；成员指纹（truthSha/指针 sha） | 文件层漂移、声明覆盖 |
| **对账**（scan/reconcile.ts） | 非组合资产的差异视图（文件层：store-drift / content-drift / patch-drift）+ 声明覆盖（missing-on-platform / undeclared-platform / uncovered-assets）+ 名册完整性（ledger-*） | 组合资产版本差异（归版本树） |
| **适配器**（platforms.d 声明 + adapter 执行） | 读（平台→文件/内容）/写（文件/内容→平台实时生效）的通道规划与执行 | 对比、仲裁、归属判定 |
| **写执行原语**（executors.ts） | 备份→写文件、{content} 代入→执行命令、store 重写、白名单校验 | 树操作 |
| **迁移**（@forge/migrate） | 批量投影规划（create/update/skip 三态）、审计回执与回滚 | 单资产裁决 |
| **采集 state**（engine / RegistryState） | 每轮采集产物：asset 列表 + 声明盖戳 + reconcile 报告 + 诊断 | 不产生独立判定（reconcile 报告 = 对账模块产出，capture = 版本树钩子） |
| **控制台**（console/apps/web） | 只读视图（资产页四切片：版本树 / 平台 / 注册表 / 文件 + 对账列表）；动作按钮发出 confirm 请求 | 不产生判定 |
| **forge 接口**（CLI/HTTP 信封） | 对外稳定契约（content + fingerprint；`forge get ref@hash` 读树历史） | 不暴露内部路径 |

**单一路径规则（禁重复）**：

- 对比/合并/谁领先：只在树内（`tree.branchDiff` 单一实现覆盖 truth vs projection/\<p\> 与跨投影 projection/\<a\> vs projection/\<b\>）
- 指纹：唯一合法用途 = capture 门控 + store 同步幂等（现 4 处各自算 → 收敛，见 §4）
- 写生产不写树：写 = adapter(planWrite) → 共享原语 → 生产 → 下轮扫描 capture 收编（同内容 no-op）
- 扫描器只读 + capture：不得自产对比结论（devforge-projections 的 sha256 指纹层诊断必须改源 tree.drift，见 §1.2）
- 声明 → 下一轮采集按标签过滤自动发生：无注册钩子、无"注册即执行"

### §1.1 采集器清单（扫描面构成）

内置 14 个（`console/packages/collectors/src/index.ts:17` `builtinCollectors`）+ 外部 `console/collectors.d/`（可执行文件 stdout 输出 `forge-asset/1` 契约 JSON，超时 30s）：

- **平台域**：`multicaCollector`（agent list / skill get --with-content / autopilot list / workdir CLAUDE.md 采样 / runtime list）、`claudeGlobalCollector`（~/.claude 配置域）、`claudeProjectsCollector`（项目注册路径）
- **自有领地**：`devforge-adapters` / `devforge-autopilots` / `devforge-firelog` / `devforge-hooks` / `devforge-launch` / `devforge-patches` / `devforge-projections`（投影区观测 + 树簿记 capture）/ `devforge-shadow`（平台落点观测，不建树）
- **系统观测**：`services`（systemd 探针）、`health`（日检报告）、`sessions`（会话总览）

所有采集器输出统一进 `state.assets`；归属由 overlay（`console/packages/collectors/src/store/overlay.ts`，registry.d 盖戳）在采集后判定，采集器不自判归属。

### §1.2 投影观测不是资产（Asset Model 修正 2026-12-18）

`devforge-projections` 原先产出 `custom:projection-<ref>-<file>` 一条条"观测资产"——把组合成员的投影 sha vs 真源 sha 塞进 `kind: custom` 的资产列表。
**这违反 Asset Model**：资产只能是人工注册的组合（registry entry）；投影文件是资产生效的方式、不是资产；而且这些信息与组合版本树的 `tree.drift` + `members` 完全重复、无任何消费者。

处置：采集器**不再 push asset**，只发 diagnostics（缺失 / 未物化 / 树漂移 warn），树簿记写（syncTruth / captureExternalChanges）保留。
漂移判定单一来源 = 版本树 `tree.drift`（`tree.ts:328`）；G4 缺失信号（tSha/pSha null）保留为独立存在性 warn。

### §1.3 写侧调用方全清单（4 份备份实现 · 3 套执行器 · 3 处 store 写入）

| 位置 | 备份 | 执行 | 备注 |
|---|---|---|---|
| `console/packages/server/src/reconcile-action.ts` | `.forge-bak-<ts>`（:75，store 写另 :96） | `runFileWrite` / `runCommand` / `runStoreWrite` / `runStoreDelete`（:62-137） | 对账动作统一入口；**`writeStoreRecord` :102** |
| `console/packages/server/src/asset-content-action.ts` | `.forge-bak-<ts>`（:293） | 自己 exec + writeFile（:300-330 区间） | 技能编辑保存；**`writeStoreRecord` :322** |
| `console/packages/server/src/declare-action.ts` | `.forge-bak-<stamp>` | 追加 registry + 读回校验 + 失败回滚 | 声明落盘（ADR-0011） |
| `console/packages/migrate/src/apply.ts` | `.forge-bak-<ts>`（:84） | runStep / applyPlan / rollback / 审计回执（:72-190） | 批量迁移 |

去重后在 `platforms/executors.ts` 提供：`writeFileWithBackup`（4 处共用）、`runCommandWithContent`（3 处共用）、`resolveContent`（原 `resolveReconcileContent`）、`writeStoreRecord` 调用规范化（reconcile / asset-content 2 处）。declare 的 registry 追加是"文本拼接 + 校验回滚"特例，保留自己的逻辑，但备份走同一原语。

## §2 数据流图（带代码锚点）

```
① 读（每轮采集 engine.collectNow，console/packages/server/src/engine.ts:171；interval 90s）
  adapter.read / collectors ──→ 采集 state.assets（payload + source.sha256）
        │                        │
        │ 声明匹配（overlay 盖 registry.declared=true，store/overlay.ts）：declared 唯一归属标签（ADR-0011）
        ▼                        ▼
  ① 采集清单（注册表/平台页/对账）   ② capture（devforge-shadow / devforge-projections 内嵌钩子）
                                   └→ tree.syncTruth（真源基线：assets 仓/包装文件 → truth 分支，无变化不提交，tree.ts:197）
                                   └→ tree.captureExternalChanges / captureShadow / captureFiles（指纹门控 / 包装资产快照 → projection/<platform> 分支）
② 版本（@forge/versioning：tree.ts；动作：server/src/versioning-action.ts）
  truth ──sync-truth──← assets 仓 / （segments 后）包装文件
  projection/<p> ──capture──← 本轮采集读到的新版本
  对比 = tree.branchDiff（truth vs projection/<p> 与跨投影 projection/<a> vs projection/<b>，单一实现）｜ tree.diff / mergeBase
  仲裁 = adopt-truth（versioningAdoptTruth，versioning-action.ts:463，三向 mergeTrees）｜ replay（versioningReplay :443）｜ 删除投影
③ 写（人确认；confirm 门）
  树内当前内容 → adapter.planWrite（通道 = PlatformDef/YAML read/write）→ plan（WriteStep[]）
  → 共享原语 executors（备份→写文件 / {content}代入→执行命令 / store-write）→ 生产
  → 下轮扫描 capture 收编（写生产不写树）
④ 对账（独立于树；每轮由 state 重算，scan/reconcile.ts）
  声明 × 采集实际 → missing-on-platform / undeclared-platform / uncovered-assets
  规则层 × 名册层 → ledger-orphan / ledger-dangling / ledger-unregistered（reconcile.ts:163-199）
  patch 基线 × 外部文件现状 → patch-drift（reconcile.ts:343）
⑤ 视图
  采集 state + tree overview（tree.ts:355）+ reconcile → 控制台资产页四切片（版本树 / 平台 / 注册表 / 文件）
  forge CLI/HTTP 信封（server/src/forge-refs.ts）← 库内容/树历史
```

## §3 边界契约（判定归属 + 单一路径）

- **三维模型**：扫描锚位置 / 归属靠声明（声明 = 认领 = 有真源 → 版本树/库/对账/迁移/UI 后果族）/ 版本分两线（真源线不走扫描；投影线扫描 = 感知器）。
- **声明后果族 + 平台落点闭环**：声明 → push 配置到平台 → 平台扫描读到 → 认领 → capture 持续感知。
- **对账条目退役映射**：
  - `store-drift` → truth vs projection/\<p\>（树内漂移，`tree.drift`）
  - `content-drift` → 跨投影对（projection/\<a\> vs projection/\<b\>，经 `tree.branchDiff`；同名副本/物化样本类仍由对账产出）
  - 保留：`patch-drift` / 覆盖类（missing-on-platform 等）/ 名册类（ledger-*）
- **触发模型**：`engine.ts:201` `syncFirstPartyStore` 在采集轮内；声明命中只是标签，下一轮采集触发该做的。

## §4 重复地图与核查清单（审计用）

| 重复 | 位置 | 去重去向 |
|---|---|---|
| 组合同对文件比两次（git drift + 手搓 sha256） | `devforge-projections.ts` 同采集器内（`scanTree` 的 `tree.drift` vs 指纹层 `fileSha256(projFile) vs fileSha256(truthPath)`） | 诊断结论改源 `tree.drift`；保留 G4 缺失信号（§1.2） |
| 副本对比 N 遍 | `reconcile.ts`（store-drift / content-drift 的同名副本与物化样本对比；跨投影对已走 `tree.branchDiff`）vs 树 | segments 落地后退役剩余对比条目（§3 映射） |
| 指纹 4 处各算 | reconcile（`contentFingerprint` :237）/ first-party-store（`first-party-store.ts:150`）/ multica `instructionsHash`（`multica.ts:170`）/ projections（`fileSha256`） | 收敛为 capture 门控 + store 幂等 |
| 备份实现 4 份 | reconcile-action / asset-content-action / declare-action / migrate-apply | 共享原语 `writeFileWithBackup` |
| 执行器 3 套 | reconcile-action / migrate-apply / asset-content-action | `executors.ts` 共享原语 |
| 写生产 vs 写树 | — | 单一路径：写生产 → capture 收编，禁双写 |

**核查清单**（未来任何改动照此自查）：

- [ ] 新对比是否复用树（而不是新增指纹/自算 diff）？
- [ ] 新写入是否走共享原语（而不是自带备份/白名单）？
- [ ] 写生产是否未直接写树（capture 单一路径）？
- [ ] 扫描器是否只读 + capture（未自产对比结论）？
- [ ] 新 kind 是否声明了 kindFileShape（segments 阶段）+ 读写通道？
- [ ] 声明/归属语义是否仍在扫描之后？
- [ ] 是否引入了注册事件钩子（应无）？
- [ ] 文件层（采集物）是否被当成资产/建了版本树（应无：树只给 registry 组合）？
- [ ] 新增「资产」是否经人手工注册为组合（registry entry）？

## §5 已知限制

- **两个 id 空间并存**（批 G 决定 2，2026-12-18）：store assetId（shadow 树，如 `hook-script_*.sh.git`）与 forge ref（类 2 组合树）并行，统一留待后续；孤儿检测因此是 WARN 级（孤儿 = declaredBy 悬空诊断，处置走修订/删除声明——ADR-0011，不是错误）。
- **类 1 直读库**：hooks 引擎经 `engine-paths.json` 直读资产库 = 框架内部消费，不经 forge 接口；类 1 平台落点继续 shadow 版本树（批 G 决定 1）。
