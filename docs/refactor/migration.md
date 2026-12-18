# 迁移引擎与扫描收编接口草案（Phase 4 口子）

## 资产统一取用接口（Owner 2026-12-17 定案 v2）

外部（脚本/平台任务/其他机器）取用资产只走统一接口，**不 import 内部路径**——内部存储与版本管理由框架演进，接口稳定。

### 两类投影（Owner 2026-12-17 定案）

| | 类 1：平台原生落点投影 | 类 2：自建可调用资产投影 |
|---|---|---|
| 物化位置 | 平台固定位置（`~/.claude/...`、multica 对象、workdir） | 自建投影区 `~/.local/share/dev-forge/projections/<kind>/<id>/` |
| 谁读它 | 平台运行时自己读 | 外部经 `forge` 接口读（`forge get/resolve/run`） |
| 谁改它 | 平台/人直接改 | `forge set` 写投影（审计），也可被人直接改 |
| 扫描器比对 | 采集器读平台落点 → 指纹 vs 真源 | 采集器读投影区 → 指纹 vs 真源 |
| 冲突裁决 | store-drift → adopt / 重投（既有机制） | 同一套（既有机制） |

**四个共同定案**（Owner 2026-12-17 拍板）：
1. 投影**统一可读可写**，不分只读/可写两类；冲突一律交既有裁决层（adopt / 重投），不设旁路。
2. 投影区：`~/.local/share/dev-forge/projections/`（机器本地、不进 git、每台机器各自物化），坐标 `projection://<kind>/<id>/...`。
3. 调用入口：本机 PATH 的 `forge` CLI（多机跨调用后续走 HTTP `/api/assets/:ref`）。
4. 6 条 autopilot 平台描述本轮改成 `forge run autopilot:<id>` 引用式。

### CLI 契约（`packages/forge-cli`，bin 为 `forge`）

```
forge resolve <ref>            # 位置模式：返回投影区绝对路径 + sha256 + stale 标记（JSON 或 --format text）
forge get <ref>                # 内容模式：返回标准信封（content + fingerprint + provenance），不含内部路径
forge set <ref> [--file F|-]   # 写投影区（+ 审计行）；不自动改真源 → 由扫描器产生 store-drift 裁决
forge sync <ref>               # 真源 → 投影区（物化/重投；= reconcile 的「以真源为准重投」执行器）
forge run <ref> [-- args...]   # 解析 → 指纹校验 → 执行（类 2 可调用资产；审计）
forge list [--kind K]          # 列出可调用资产（ref / kind / 描述）
```

- `ref`：`<kind>:<name>`（如 `autopilot:architecture_sweep`）或资产 id；解析链 = 台账声明 → 真源库副本 → 投影区。
- 审计：`~/.local/share/dev-forge/projections/.audit.jsonl`（谁/何时/ref/sha256/action）。
- 版本槽：`forge get <ref>@<hash>` 取历史版；`GET /api/assets/:ref/versions` 后续加，接口形状不变。

### 扫描器对接

- projection 区新增采集器（或 `devforge-projections`）→ 读 `~/.local/share/dev-forge/projections/**` 文件 → 与真源库副本比指纹 → 走既有 `store-drift` 裁决（adopt/重投）。
- `projection-links` 坐标类型新增 `projection://`。


外部（脚本/平台任务/其他机器）取用资产只走统一接口，**不 import 内部路径**——内部存储与版本管理由框架演进，接口稳定：

- **CLI**：`forge get <ref>`（内容模式）与 `forge resolve <ref>`（位置模式）；`ref` = 资产 id / `kind:name` / 平台 URI 别名；
- **HTTP**：`GET /api/assets/:ref`（现"单资产取数、库优先"接口正式化为对外契约，Bearer 同 console）。
- **两种消费模式**（Owner 2026-12-17 追加）：
  - **内容模式**：返回标准信封（内容 + 指纹 + provenance），给"读内容"的调用方；
  - **位置模式**：返回该资产本机**投影位路径**——脚本类资产（hooks/autopilot 执行件）默认此模式：投影常驻本机、低延迟直调，接口负责解析与指纹校验，不代理内容流。
- **响应信封**：`id / kind / name / content? / projectionPath? / sha256 / hashVersion / provenance / platforms / syncedAt / stale`；**不含真源内部路径**。
- **真源不外露（Owner 裁定方向）**：外部永远只接触投影；接口本质是**投影管理接口**。
  - **投影统一可读可写**（Owner 2026-12-17 定案，不分只读/可写两类）：任何投影被外部改动 = 合法状态变化；
  - 投影 ↔ 真源冲突不设特殊通道，统一交既有**裁决层**：采集发现漂移 → reconcile 差异项 → 二选一（「以投影为准采纳进真源」/「以真源为准重投投影」），已有动作与安全语义（confirm/409/dry-run/备份）全部复用。
- **解析链（框架内部）**：ref → projection-links（truthId↔投影坐标）→ 台账声明 → 真源副本物化新投影；四级由管理端算，外部不可见。
- **版本管理留槽**：`GET /api/assets/:ref/versions` + `forge get ref@<hash>`；接口形状不变。
- **落点**：`packages/server` 契约端点 + `packages/` CLI `get/resolve` 子命令；实现排 Phase 4（与 migrate MVP 同批）。


> 本次只落接口与文档，不实现。目标：把资产从真源库按平台能力矩阵投影到目标 Harness（Claude Code ↔ multica 先行，Codex 只留口子）。

## `packages/migrate/` 接口草案

```ts
export interface MigrationRequest {
  /** 选中的真源资产 id 集合，或按 kind / 项目 / 标签筛选 */
  assets: string[];
  targetPlatform: 'claude-code' | 'multica';
  /** dry-run 只出计划不落盘 */
  dryRun?: boolean;
}

export interface MigrationPlanItem {
  assetId: string;
  kind: string;
  action: 'create' | 'update' | 'skip' | 'unsupported' | 'needs-override';
  reason?: string;
  diff?: SplitRow[];
  steps: WriteStep[]; // 复用 scan/reconcile 的步骤模型
}

export interface MigrationPlan {
  id: string;
  targetPlatform: string;
  items: MigrationPlanItem[];
  createdAt: string;
}

export interface MigrationApplyResult {
  auditId: string;
  ok: boolean;
  results: Array<{ assetId: string; ok: boolean; output?: string }>;
  /** 回滚所需备份引用 */
  backups: string[];
}
```

- `apply(plan)`：逐资产执行（备份 → 写 → 校验），写审计回执；`rollback(auditId)` 按回执回退。
- 现有 `reconcile` 的 `WriteStep`（`file-write` / `command` / `store-write` / `registry-edit`）逐步收敛为本引擎的步骤执行器，备份/回滚/审计单一实现。
- Claude↔multica MVP 的 kind 清单（按 `platforms.d/*.yaml` 能力矩阵确定）：
  - 首批：`skill`、`instruction`、`agent`、`autopilot-registration`/`autopilot-script`（仅 multica 侧写）。
  - 只读/不适用：`service`、`mcp-endpoint`、`env`（`write: none`，仅给建议）。
  - hook-rule / hook-script：先按 `claude-code` 文件写回，multica 侧 `applicable: false`。

## 扫描收编流程（scan 子系统口子）

目标：平台扫描发现未归属/未声明资产时提供「登记为候选 → 确认归属 → 建 truthId → 入库」通道（现在只能手改 `registry.d`）。

```
scan(platform) → candidates[] → 人工/策略 confirm → create manifest + store record → truthId
```

占位位置：`packages/scan/` 下留 `intake.ts`（空实现 + 类型）与 Console 入口占位；本次不接 UI。

## 平台能力矩阵（每平台一份，本次先列 claude-code / multica）

见 `console/platforms.d/claude-code.yaml` 与 `multica.yaml` 现有 `kinds.<kind>.write` 声明；将来在 `packages/platforms/<id>/capabilities.ts` 里以类型化矩阵呈现（`applicable / native / emulated / read-only / none`）。

## 版本管理（Owner 2026-12-17 提上日程：借 Git 做）

### 三条独立的版本线

| 线 | 载体 | 记录什么 | 谁写 |
|---|---|---|---|
| **真源线** | 资产库 `assets/` 的 git（`Popkit-Games/dev-forge-assets`） | 真源内容的每次变更 | 人类/资产维护：改 `assets/` 并 commit；或裁决 adopt |
| **投影线**（逐投影） | 每个投影位自己的 git 工作树/提交 | 该投影位每次内容变化（采集器扫描出新版本即记录） | 扫描/同步器自动提交（"自动记录新版本"），外部直接改文件也会被下次扫描收录 |
| **裁决线** | 真源线里的"采纳"记录 + 投影线里的"重投"记录 | 采纳时两线如何接续 | 裁决动作（adopt / 重投） |

**两类投影都走投影线**：类 1 原生落点（如 `~/.claude/...`）在落点旁建影子 git（如 `<proj>/.git` 或集中 `~/.local/share/dev-forge/projection-git/<id>.git` + worktree），类 2 投影区 `~/.local/share/dev-forge/projections/<kind>/<id>/` 本身就是 git 工作树。**"根要不要进真源"是两条线**：投影线永不自动进真源线；进真源只能经裁决（adopt）。

### 关键问题：投影历经 N 次版本后，被采纳为真源，怎么接上？

场景：真源停在 v3；投影位被外部改了 3 次（v3→p4→p5→p6），投影线记录了 p4/p5/p6。此时裁决「以投影为准采纳」：

1. **采纳动作 = 把投影当前内容（p6）写成真源线的一个新提交**（`adopt: <asset> from <projection> @ <sha>`），真源线得到 v4 = p6 的内容；**不**把 p6 的提交父链硬接进真源线（两线历史语义不同，硬接会产生假血缘）。
2. **中间版本（p4、p5）不丢**：投影线保留完整 p4/p5/p6 提交；真源线的 v4 提交正文记录 `absorbed-from: <projection-line-ref> p6` 指针，需要追溯时 `git show` 投影线历史即可。默认不把 p4/p5 逐个灌进真源线（避免把"投影位的临时改动"误当正式版本）；如果要"把投影的整条历史导入真源线"，另给 `--replay-history` 选项（逐提交 cherry-pick，冲突时人处理）。
3. **采纳后投影线被"重锚"**：投影线打一个 `synced-to-truth:<真源v4 sha>` 标签/记录，此后投影线的后续提交（p7…）相对 v4 计算增量；扫描器用 `投影当前内容 vs 真源 v4` 判 stale，而不再跟 v3 比。
4. **反向（重投）**：真源 v4 改了 → `forge sync` 把真源当前内容写进投影区（投影线同样记一个 commit `sync: from truth v5`），不算冲突。
5. **并发/多次采纳**：若采纳时真源已前进（比如真源 v4 与 v3 分叉）→ 不直接覆盖，进入三向裁决（base=两线共同祖先的共同指纹 / ours=真源 / theirs=投影），解决后同样生成新的真源提交 + 重锚。这是 **merge 语义**，不是 fast-forward。
6. **冲突态本身**：projection-links 里投影位处于 `drifted` 时，扫描器每次发现新内容都追加投影线提交（不丢历史）；裁决后 resolve 到 `synced` 并写入锚点。
7. **只在投影线变更时落 git 提交**（不是每次扫描）：采集器对投影内容算指纹，**指纹变化才 commit**，否则静默（避免 watcher 刷屏）。
8. **跨机器**：每台机器有自己的投影线（本地 git），跨机器的投影线不合并（机器互不干扰原则）；真源线是唯一共享的。

### 落地对象（最小实现）

- 投影线 git 目录：`~/.local/share/dev-forge/projection-git/<assetId>.git`（bare）+ 工作树 `~/.local/share/dev-forge/projections/<kind>/<id>/`（类 2）；类 1 的落点只做"影子 git"（bare 库 + `git --work-tree=<落点>` 提交），不移动平台文件。
- 采集/扫描钩子：指纹变了 → `projection-git commit`（author=`scanner`）；同步 → `commit author=syncer`；采纳 → 真源线 commit + 投影线打锚点。
- `forge history <ref>`：列投影线提交；`forge get <ref>@<hash>` 取投影线历史版本、`@truth:<hash>` 取真源历史版本。
- 审计 `.audit.jsonl` 继续记动作级流水（谁调了 set/sync/adopt）。

### 投影区布局约定（Phase 4 v1 实现，2026-12-17 事故校准）

- 投影区路径：`~/.local/share/dev-forge/projections/<proj_rel>/…`，其中 `proj_rel` **必须是目录**（每资产一个目录），文件在目录内保持 `truth_files` 的相对路径结构（如 `adapter/hindsight-mcp-remote/adapters/hindsight-mcp-remote.py`）。
- **教训（2026-12-17）**：投影区文件被清理后 multica 共享库指向的坐标即断链。约定：`forge sync` 是重物化的唯一入口；**删除/重建投影区后必须对所有已注册 ref 重跑 `forge sync`**；投影区的完整性校验纳入采集器（Phase 4 批 2）。

## 资产版本树 = git（Owner 2026-12-18 定案语义）

> Owner 语义：引擎应能**完全操作投影**（新增/删除/修改，覆盖类 1 平台落点与类 2 自建投影）；
> 被操作后的投影有 git 基础的版本管理；投影能被扫描器发现并与真源比对，让用户抉择是否替换真源。
> 版本管理概念与 git 一致：**真源 = master，投影 = 其他分支**；每个已声明平台一个指针（分支）指向
> 版本树的某个 commit；不同平台可用同一份投影（多分支同 tip）或不同投影（分支各异）。
> 结论：**内容与版本管理可以完全用 git 承载**；声明归属与审计不归 git（见下）。

### 映射表（git 概念 → forge 语义）

| git 概念 | forge 语义 |
|---|---|
| bare 仓 `versioning/<assetId>.git` | 一个资产的版本树 |
| `truth` 分支 | 真源线（= master；内容由 assets 仓该资产文件同步而来） |
| `projection/<platformId>` 分支 | 平台指针：该平台当前使用的投影版本 |
| 分支 tip 相同的多条 `projection/*` | 不同平台共用同一份投影 |
| commit | 资产版本（真源提交 / 投影改动提交 / 外部改动捕获提交） |
| `git diff truth..projection/<p>` | 漂移检测（扫描器口径） |
| worktree 物化 | 类 2 投影区目录 / 类 1 平台落点（影子 git，不移动平台文件） |
| `git merge`（三向） | adopt 三向裁决（真源分叉时；待实现） |
| reset 分支到历史 commit | 可视化「指针回拨」（版本回滚） |
| 删除分支 | 删除投影（该平台退回未物化态） |

**git 不承载的部分**（仍归既有层）：
- **声明归属**：资产声明适配了哪些平台 = registry.d / platforms.d（指针数量 = 声明平台数，引擎按声明建指针）；
- **审计流水**：`.audit.jsonl`（谁/何时做了什么）；
- **跨机真源共享**：真源线仍以 assets 仓为唯一共享真源；每台机器的版本树是机器本地的（真源分支是镜像）。

### 物化布局（类 2）

- 主指针（资产声明的第一个平台）物化在既有坐标 `projections/<proj_rel>/`——multica 配置、`forge run`
  等既有消费方路径不变；
- 其余平台指针各自物化在 `projections/<proj_rel>@<platformId>/`；
- 类 1 平台落点：影子 git（`GIT_WORK_TREE=<平台路径>` 提交，不移动平台文件）；实际物化走平台写通道。

### 落点

- 引擎核心：`console/packages/versioning/`（@forge/versioning，纯 git 语义，execFile 驱动）；
- HTTP 面：`/api/versioning/:assetId/...`（树总览/同步真源/提交投影/指针回拨/删除投影/物化，写操作 confirm 门）；
- 前端：Console 版本树页（资产 × 指针 × 历史树可视化 + 便捷操作）；
- 扫描器（批 6）：devforge-projections 升级为「worktree 指纹变化 → 提交投影分支 + diff truth → 漂移项」；
- forge CLI 收敛到同一套树（批 6）。

### 与两仓 git 的边界（Owner 2026-12-18 追问：会不会打架）

**不打架——版本树仓物理上在两个 canonical 仓之外**：
- 树仓位置：`~/.local/share/dev-forge/versioning/<assetId>.git`（机器本地状态区）；
- dev-forge 仓（框架）与 assets 仓（真源）的工作树里**不出现任何嵌套 .git**（对照既有先例：assets/
  嵌套检出靠 .gitignore + 独立仓解决；版本树连检出都不需要——bare 仓 + 服务端物化 worktree）；
- 引擎所有 git 调用显式 `GIT_DIR`/`GIT_INDEX_FILE`，不依赖 cwd，不会被外层仓发现或干扰。

**唯一的写接触点：adopt（用户裁决「以投影替换真源」）→ assets 仓 commit**：
- 只 `git -C assets add <该资产的 truth_files>`（精准路径），绝不 `add -A`（现有 bin/forge adopt 的
  `add -A` 是隐患：会把仓内无关未提交内容卷进采纳提交——CLI 收敛批必须修）；
- assets 仓进远端仍走既有 PR 规则；版本树 truth 分支 commit message 记 `assets@<rev>` 溯源；
- 并发：server 单进程内树操作天然串行；assets 仓的普通人工提交与本引擎互不感知（真源线冲突
  由既有 store-drift/adopt 裁决语义吸收）。

## 资产模型 v2：文件库 + 组合壳（Owner 2026-12-18 定案）

> 配套图：`docs/refactor/asset-model.html`（四张图：两层身份 / 文件不需要版本树 / 闭包断裂事故 / 修改归属）。

**一句话**：在 assets 文件库上套一层"资产壳"（组合）；版本管理做在壳层；文件的历史与版本 = assets 仓自带。

### 两层身份

| 层 | 是什么 | 载体 | 给谁看 |
|---|---|---|---|
| 文件内容身份 | 文件内容本身 | sha256 / git blob（assets 仓；`git log -- <path>` 即全部历史） | 内部存储 |
| 组合身份（资产版本） | 一组（文件, 内容）的钉选 + 入口 | 版本树一个 commit（整棵 tree） | 调用方 / 平台指针 |

- 单文件壳 = 集合大小 1 的特例（hook-script_*.sh.git 等已有）；多文件壳不需要新模型。
- **文件不另建版本树**：内容历史在 assets 仓；每个壳的快照已随组合树钉住；再给文件一棵树只会多存一份 blob、多一条要对齐的指针，并打开"主脚本 v3 + helper v4"这类没人测过的逐文件拼搭（破坏闭包原子性）。
- **对外契约**：调用方只 pin 壳版本（`<ref>@<commit>`），不逐文件 pin。

### 闭包 = 成员清单

- 壳的 `truth_files` = **运行闭包成员清单**：必须 ⊇ 脚本 import / source 图。sync 把闭包整体物化进投影；脚本保持 `$SCRIPT_DIR` 相对引用，运行时零 forge 依赖。
- 由 `tests/test_forge_registry_closure.sh` 在 CI 守护（成员存在性 / 闭包覆盖率 / 孤儿检测 / registry 一致性）。
- 事故实证（2026-12-18）：`autopilot:version_check` 曾只声明 1 个文件，import 的 `multica_helpers` / `kill_switch` 不在清单 → `forge run` 得 `ModuleNotFoundError`（真源目录里都在一起所以从未暴露）。

### 共享件无特例

- 共享 = 同一文件被多条壳的成员清单声明（如 `autopilots/multica_helpers.py` 同属 architecture_sweep 与 version_check）。"被谁引用"从清单**派生**（`fileUsageIndex`），不维护独立共享库。
- 一致性锚在文件库：库上一份，各壳树里的 truth 分支只是派生快照。写回库的唯一通道是 adopt；两个壳同时改同一共享件时 adopt 走三向合并，冲突 409。
- 修改共享件副本的语义 = 该壳临时用变体 → adopt 后波及所有声明它的壳（扫描器给"共享件"提示，由人裁决）。

### `truth` 分支 = 库基线（语义再定义）

- 分支名保留（机制必需：漂移基线、adopt 三向 merge-base、重投锚点）；语义从"真源/master"改为"**库基线**"= 该壳上次与文件库对齐的快照。"真源=master"的说法退役；分支不改名。
- 对账口径：**组合成员@库 vs 投影**（不再是"真源 vs 投影"）。
- 扫描层新信号：missing-member（投影缺成员 → `forge sync <ref>`）/ store-missing（registry 成员在库中缺失）/ shared-drift（共享件漂移 → adopt 波及提示）。
- 投影线（`projection-git`，set/sync/adopt 记账）与版本树分工：投影线 = 投影位本地历史；版本树 = 组合版本权威。

### 边界契约（四层）

```
registry 声明（forge-registry.json）            ← 数据契约
   ↓
组合解析器 composition resolver（单一实现）      ← @forge/collectors/src/store/composition.ts
   ↓                                        职责：加载 registry、解析成员（peel）、投影坐标、
@forge/versioning（纯树操作）                  文件用量索引、缺失成员显式报告
   ↓                                        不做：树写操作、仲裁、审计
fs（投影区 / assets 库 / 版本树仓）             ← 状态契约
```

| 消费方 | 允许 | 不允许 |
|---|---|---|
| 扫描层（采集器） | 簿记写：syncTruth + captureExternalChanges / captureShadow；产出诊断 | 仲裁（adopt/replay/指针移动/删指针）、物化、审计 |
| server（HTTP 面） | 仲裁操作（confirm 门）：sync-truth / materialize / capture / replay / adopt-truth / delete-pointer | 绕过 confirm 门 |
| CLI（bin/forge） | 镜像 resolver 规则（peel / 坐标 / 缺失=报错） | 自造坐标规则 |
| 引擎（hooks 类 1） | 框架内部直读库（engine-paths.json） | — |

- 类 1（hooks）：引擎经 engine-paths.json 直读库 = 框架内部消费，不改；类 1 平台落点继续 shadow 版本树。
- 两个 id 空间（store assetId vs forge ref）现状并存，统一留待后续。

### 决定记录（批 G，2026-12-18）

1. **类 1（hooks）engine-paths 直读库**：框架内部消费，不经 forge 接口；类 1 平台落点继续 shadow 版本树。不改。
2. **两个 id 空间并存**：store assetId（shadow 树，如 hook-script_*.sh.git）与 forge ref（类 2 组合树）并行；统一留待后续。
3. **投影线 vs 版本树**：投影线（projection-git，set/sync/adopt 记账）= 投影位本地历史；版本树 = 组合版本权威（truth 库基线 + projection/<p> 指针）。
4. **truth 分支不改名**：机制必需（漂移基线 / adopt merge-base / 重投锚点）；"真源=master"措辞退役，语义 = 库基线。
5. **孤儿检测 = WARN 级**：forge-registry 只声明"类 2 可调用"组合，其余文件由 store 侧采集器跟踪（对应第 2 条的两个 id 空间现实）；孤儿清单 = intake 收编候选，不是错误。
6. **UI（VersionTree 页成员/共享 badge）**：deferred（HTTP 面已具备 members/usage/files@rev，UI 增量小步后补）。
