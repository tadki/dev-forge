# 非文件资产纳入版本树：逻辑成员（segments）模型

> Owner 2026-12-18 提出的问题：版本管理目前只覆盖「文件」这一种形态。但相当一部分资产的生产形态不是文件——
> 是平台设置里的文本/配置（multica agent instructions、autopilot 注册配置、endpoint 设置、几行脚本片段）。
> 这些也要纳入统一资产管理体系，并与资产的所有使用面适配。本文给出模型扩展设计。

## 0. 现状盘点：资产内容的三种载体（谁已在版本树里，谁没有）

| 载体 | 真（truth）侧 | 投影（生产）侧 | 版本树 | 对账 |
|---|---|---|—|---|
| **实文件资产**（autopilot 脚本、hook-script、adapter、toolchain…） | assets 仓文件 → truth 分支 | 投影区 workdir 文件（类 2）或平台落点文件（类 1） | ✅ git truth vs projection | 指纹（快筛）+ git |
| **库内容型资产**（skill / instruction） | first-party store 记录的 `payload.content` | 平台落点文件或平台对象 | ⚠️ 部分有（claude-code 落点影子树） | 仅指纹（store-drift） |
| **平台驻留资产**（agent、autopilot-registration、mcp-endpoint、env、hook-registration） | store 记录的字段（`instructions` / `config` 等） | 平台设置文本（multica agent 对象、注册配置） | ❌ 无树 | 仅指纹（store-drift / content-drift） |

第三类的共同点：**生产和真源都不是"一个文件"，而是结构化对象里的字段**。它们占了漂移大头（线上 41 条 store-drift 全在此类）。
它们在版本树里缺席的原因不是技术：`AssetTree` 的成员本来就是 `{treePath, content}` —— **树从来不关心内容是不是真文件**。
缺的只是一个「kind → 逻辑成员」的映射声明，和一个把平台读到的内容也按同一映射转成成员的采集端。

## 1. 三个裁定（回答 Owner 的三个问题）

### 1.1 锚定到类型（kind），不锚定平台 ✅

- **内容结构由 kind 定义**：`contentFieldOf`（agent→instructions、skill/instruction→content）、`contentView`（按 kind 挑内容字段做指纹）、`TRUTH_KINDS`——全部按 kind 分派，平台无关。
- **版本树语义平台无关**：truth vs projection/<platform>，平台只是投影的"地址"（分支名），不是语义。
- 平台只回答「**怎么读、怎么写**」——那是适配器的事（见 1.2）。
- 若锚定平台：每个平台都要复制一份内容映射，新增平台时映射重复且易漂移；而 kind 只增不改。

### 1.2 投影怎么出去 = 适配器问题 ✅（机制已在，缺口在声明）

- `platforms.d/<id>.yaml` 的 `kinds.<kind>.write` 通道已声明三种形态：`file-write`（claude-code）/ `command`（multica CLI，`{platformId}` 从 self/deployment 解析）/ `none+advice`（未适配）。
- 执行器单一实现：`reconcile-action.ts` 的 file-write / command / store-write 执行器 + 备份/dry-run/审计。
- **缺口**：部分 kind 的 write 声明仍是 `none`（autopilot-registration 等），以及版本树操作尚未接到这同一执行器上。
- 适配器契约补全后，"配置到生产" = `resolveWriteChannel(asset) → 通道执行`，版本树重投走同一条路。

### 1.3 漂移校验/扫描 = 扫描器问题 ✅（扫描器已经平台适配，且该适配就是适配器的读半边）

- 扫描的平台适配已存在：采集器（multica CLI 采集器 / claude-code 文件扫描器）+ `platforms.d` 的 `kinds.<kind>.read` 通道（file / api / none）。
- 设计把「读到的内容」规范化为**逻辑成员**（与真源侧同一 kind 映射），由影子/投影采集器 capture 进树。
- 漂移判定统一收敛到 git：`tree.diff(truth, projection/<p>)`。指纹对账（contentFingerprint）降级为**采集层快筛**——不一致才 capture 进树，避免提交噪音。
- 这样扫描器不需要"再做平台适配"：它已经通过 read 通道适配平台；新增的只是「读结果 → 逻辑成员」的规范化（同一个 kind 映射，保证 diff 可比）。

## 2. 模型扩展：逻辑成员（segments）

### 2.1 kind → 逻辑成员映射（唯一新增的 schema 扩展点）

```ts
/** 每个内容型 kind 的"逻辑成员"：payload 字段 → 树内虚拟文件。与 contentFieldOf/TRUTH_KINDS 同处声明。 */
export interface ContentSegment {
  treePath: string;                      // 树内路径（虚拟文件，不必落盘）
  field: string;                         // payload 字段；'.' = 内容视图整体（contentView JSON）
  lang?: 'markdown' | 'json' | 'text';   // 展示用
}
export function contentSegments(kind: string): ContentSegment[] | null;  // null = 纯文件 kind，无逻辑成员
```

示例映射（放在 `core/store-content.ts`，紧邻 contentFieldOf / contentView）：

| kind | 逻辑成员 | 来源字段 | 生产形态 · 读/写通道现状 |
|---|---|---|---|
| agent | `agent.md` ← `instructions` | instructions 文本 | read: agent list JSON（已有）· write: `multica agent update`（已有） |
| skill | `SKILL.md` ← `content`（+ 实文件 files[]） | content 文本 | read: `multica skill get --with-content`（已有）· write: `multica skill update`（已有） |
| instruction | `instruction.md` ← `content` | content 文本 | read: 落点文件 / CLI；write: file-write / command |
| autopilot-registration | `registration.json` ← 内容视图 | contentView JSON | read: `multica autopilot list`（已有）· write: **none → 需补适配** |
| mcp-endpoint | `endpoint.json` ← 内容视图 | contentView JSON | read: agent list mcp_config（已有）· write: none → 需补适配 |
| env / hook-registration | `settings.json` ← 内容视图 | contentView JSON | read: 落点文件（已有）· write: file-write（已有） |
| 文件型 kind（autopilot-script/hook-script/adapter/toolchain） | 无 segments（null） | — | 维持 truth_files 文件语义，不变 |

规则：
- **映射只有 kind 一份**，平台无关；新 kind 必须声明 segments 或显式 null。
- 文件型 kind 的 truth_files（组合闭包）语义不变；segments 只服务"库内容型/平台驻留"资产。
- `field: '.'` 表示整个内容视图（contentView JSON）——非文本字段型 kind 的兜底，正好复用指纹用的同一个视图函数，保证「指纹说漂移 ⇔ diff 有输出」的一致性。

#### 1.1.1 为什么不用 forge-registry.json 逐资产声明 segments

- registry 是**组合壳**的清单（truth_files 文件闭包），管的是类 2 投影；segments 服务的是**库内容型**资产（真源 = store � registry）。
- 两类资产的真源载体本来就不同（assets 仓文件 vs store 记录），映射归属也应不同：组合的成员清单归 registry；内容映射归 kind schema。
- 逐资产声明会在 299 个资产上重复同一映射，且新资产忘了声明就漏管。
- kind 级映射天然覆盖全部 TRUTH_KINDS，配合"新 kind 必须声明"的 schema 约束，零遗漏。

### 2.2 树内布局与操作语义（全部复用既有机制）

以 `agent:fronti` 为例：

```
agent_fronti.git
├── truth                 分支 tip：agent.md = store 记录 payload.instructions
└── projection/multica    分支 tip：agent.md = 平台读到的 instructions 采集文本
```

| 版本树操作 | 既有机制 | segments 侧的接线 |
|---|---| server 端点 |
|---|---|---|
| sync-truth | `tree.syncTruth([{treePath, content}])` | store 记录 → segments → syncTruth（"真源 = store"本来就是 Owner 模型） |
| capture | `captureShadow(tree, p, mapping)` | 平台读通道结果 → segments → commitProjection（指纹变了才提交） only when fingerprint differs |
| adopt（投影→真源） | `runStoreWrite`（reconcile 既有执行器） | 树投影内容 → 重写 store 记录字段（备份/审计复用） |
| 重投（真源→投影） | `resolveWriteChannel` + file-write/command 写通道 | store 内容 → 通道执行（= reconcile 的 push 执行器） |
| replay/删除指针/历史/diff | 不变 | 不变 |

- 树层（@forge/versioning）**零改动**：`AssetRefSpec = {treePath, content}` 从第一天起就是内容寻址，不是文件寻址。
- 物化（materialize 到 workdir）只对有 proj_rel 的组合有意义；segments 资产无 proj_rel，物化操作对它们隐藏（UI 已按 shadowOnly 隐藏）。

### 2.3 采集端接线（扫描器侧的唯一改动）

- 新采集器 `devforge-segments`（或并入 devforge-shadow）：对每个 store-truth 资产：
  1. 基线：store 记录 → segments → `syncTruth`（内容无变化不产生提交）；
  2. 快筛：`contentFingerprint(store) vs contentFingerprint(采集侧)` 一致 → 跳过 capture；
  3. 指纹不一致 → 平台侧内容（采集 payload 字段）→ segments → `commitProjection(platform, …)`。
- multica agent 侧的读结果已有先例：`custom:multica-materialized-instructions` 采样资产就是"平台文本→内容"的规范化载体（每 agent 一条 body）。把它从 reconcile 专用的采样资产升级为 segments 采集的正式读结果；采样资产可保留为快筛输入或退役并入（Phase B 定）。
- claude-code 落点文件型资产（hook-rule 等）维持既有文件影子树，不换轨。

###  segments 采集器只覆盖「库内容型 + 平台驻留」两类。
### 2.4 reconcile 收口（完成上一轮统一的最后一公里）

- 树漂移（git diff truth↔projection/<p>）取代 store-drift / content-drift 条目：漂移只在版本树指针区出现一次。
- reconcile 通用区只剩：missing-on-platform / undeclared-platform / uncovered-assets / ledger-*（声明与名册层，无内容对比）。
- /api/reconcile 的 anchored 标记扩展到 segments 资产的漂移（本轮已按 copies.assetId 锚定，规则不变）。
- 指纹快筛继续作为诊断，加锁步单测：「指纹说漂移 ⇔ git diff 有输出」。

### 2.5 使用面适配（Owner 宗旨：所有使用面）
### 2.5 使用面适配（Owner 宗旨：所有使用面）

- `forge get/resolve/run` 信封不变（content + fingerprint + stale 来自树/库，接口形状不变——migration.md「版本管理留槽」兑现）。
- 平台页/对账页读树数据；版本树页是唯一漂移对照面。
- 迁移引擎（@forge/migrate plan）的输入从"库内容"换成"树真源 tip 内容"，判定逻辑不变。

## 3. 分阶段落地

| 阶段 | 内容 | 验收 |
|---|---|---|
| A（schema） | `contentSegments(kind)` + 各 kind 映射表 + 锁步单测（指纹漂移 ⇔ segments diff 非空） | vitest |
| B（采集端） | devforge-segments 采集器：store→truth、平台读→projection capture（快筛门控） | 采集单测 + 本地实测 agent:fronti 建树 |
| C（服务端） | versioning ops 接 store/平台通道（sync-truth/capture/adopt/重投走单一执行器）；drifts 锚定切换到树漂移 | server 单测 + e2e |
| D（UI） | 版本树页 segments 成员展示（虚拟文件徽标）；对账通用区收口 | e2e |
| E（适配器补全） | platforms.d 补 autopilot-registration / mcp-endpoint / env 等的 write 通道声明 + 执行器支持 | 逐通道 e2e |

## 4. 边界与风险

- **双重真源问题**：segments 资产的 truth = store 记录；组合资产的 truth = assets 仓文件。两类各自成立，不混。store 记录本身是磁盘上的 JSON 文件（`first-party/*.json`），其变更历史已在 store 的 create-only + adopt 语义里；树的历史补充"平台侧演进"这条线。
- **截断采集**：multica agent instructions >60k 采集截断（`…(截断)`）→ 截断内容**禁止** capture 进树（防止截断版本进入历史）；快筛跳过并在诊断里显式说明。这与 reconcile 现有的截断守卫同源。
- **多平台部署实例**：agent 的 platformIdFrom=deployment 时一个资产多 platformId。树的分支按平台建模；同平台多实例（fronti-1、fronti-2）默认取多数派一致内容做 capture，实例间差异列诊断（Phase B 定默认值）。
- **脱敏采集的 kind**：mcp-endpoint 的 mcp_config 采集时已脱敏——投影内容是脱敏文本，diff 语义 = "脱敏视图一致"；诊断注明该语义。autopilot-registration 的配置在 `multica autopilot list` JSON 里已有采集声明。
- **第三方资产**：无 store 记录 → 不建树，不进版本树（版本树只管自建，Owner 已定）。

## 4.1 已核实的关键事实（防设计空转）

- `AssetTree` 成员 = `{treePath, content}` 从第一天就是内容寻址——树层零改动。
- materialized-instructions 先例：multica 采集器把平台文本采样成 `custom:multica-materialized-instructions` 的 body 字段——"平台文本→内容"通道已存在。
- resolveWriteChannel 已支持 self/deployment 两种 platformId 来源（agent deployments 折入）。
- reconcile 的 file-write/command/store-write 扫执行器带备份/dry-run/审计，segments 的 adopt/push 直接复用。
- e2e fixture 已有 agent:fronti store 记录 + drift:multica:fronti 用例，Phase B/C 有现成钉子。
- 线上：82 棵树、116 资产在版本树清单、41 条 store-drift 将被树漂移取代。
