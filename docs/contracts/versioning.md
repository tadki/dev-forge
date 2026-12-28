# 组合版本树契约（@forge/versioning）

> **入口**：server HTTP `/api/versioning/*` 与 `bin/forge` 树子命令（`tree` / `get ref@<hash>` / `history` / `adopt`）
>
> **源码入口**：`console/packages/versioning/src/tree.ts`（AssetTree）；服务端动作 `console/packages/server/src/versioning-action.ts`
>
> 公共信封与投影区布局见 [forge-cli.md](forge-cli.md)；全部分册导航见 [docs/contract.md](../contract.md)。
>
> 实现与本文冲突时以代码为准并回改本文。

## 1. 资产版本树 = git（Owner 2026-12-18 定案语义）

引擎能完全操作投影（新增/删除/修改，覆盖类 1 平台落点与类 2 自建投影）；被操作后的投影有 git 版本管理；投影能被扫描器发现并与真源比对，由用户裁决是否替换真源。**真源线 = `truth` 分支，投影 = `projection/<platform>` 分支**；每个已声明平台一个指针（分支），不同平台可同 tip（共用同一份投影）或各异。

### git 概念 → forge 语义映射

| git 概念 | forge 语义 |
|---|---|
| bare 仓 `versioning/<assetId>.git` | 一个资产的版本树 |
| `truth` 分支 | **库基线**：该组合上次与文件库对齐的快照（ADR-0002 语义再定义；分支名不改） |
| `projection/<platformId>` 分支 | 平台指针：该平台当前使用的投影版本 |
| 多条 `projection/*` 同 tip | 不同平台共用同一份投影 |
| commit | 组合版本（真源同步 / 投影改动 / 外部改动捕获） |
| `git diff truth..projection/<p>` | 漂移检测（扫描器口径，`tree.drift`） |
| `tree.branchDiff(a, b)`（`git diff --quiet a b` + `rev-list --left-right --count a...b`） | 任意两分支对比（drifted = 内容差异；ahead/behind 为 b 相对 a 的提交计数）：`drift` = truth vs projection/<p>，跨投影 = projection/<a> vs projection/<b> |
| worktree 物化 | 类 2 投影区目录（类 1 平台落点不建文件树：文件层历史在 assets 仓/真源库） |
| `git merge`（三向） | adopt 三向裁决（真源分叉时） |
| reset 分支到历史 commit | 指针回拨（版本回滚） |
| 删除分支 | 删除投影（该平台退回未物化态） |

**git 不承载的部分**：声明归属（registry.d / asset.platforms）、审计流水（`.audit.jsonl`）、跨机真源共享（真源线仍以 assets 仓为唯一共享真源；版本树是机器本地的，truth 分支是镜像）。

## 2. 物化布局

- **类 2**：主指针（资产声明的第一个平台）物化在既有坐标 `projections/<proj_rel>/`（multica 配置、`forge run` 等消费方路径不变）；其余平台指针物化在 `projections/<proj_rel>@<platformId>/`。
- **类 1 平台落点**：不建文件级树（Asset Model：树只给组合；落点文件变动由对账指纹呈现）；物化走平台写通道。
- **类 2 包装资产**：`truth` 分支 ← `assets/` 包装文件（`syncTruth`）；`projection/<platform>` 分支 ← 采集到的包装资产快照（`wrappedFiles` 渲染 → `captureFiles` 提交，无差异不提交；采集内容带截断标记时禁 capture 并出 warn）；不物化投影区目录。
- **树仓位置**：`~/.local/share/dev-forge/versioning/<assetId>.git`（机器本地状态区）——在 dev-forge 与 assets 两个 canonical 仓**之外**，两仓工作树不出现嵌套 `.git`；引擎所有 git 调用显式 `GIT_DIR`/`GIT_INDEX_FILE`，不依赖 cwd。

## 3. adopt（唯一的真源写接触点）

- 语义：用户裁决「以投影替换真源」→ assets 仓 commit；`truth` 分支 commit message 记 `assets@<rev>` 溯源。
- **只 `git -C assets add <该组合的 truth_files>` 精准路径，绝不 `add -A`**（会把仓内无关未提交内容卷进采纳提交）。
- adopt 守卫：assetsRoot 的 git toplevel 必须 === assetsRoot（防误提交进框架仓）。
- 三向裁决：merge-base 判型（fast-forward / nothing-to-adopt / three-way）→ `git merge-tree` 自动合成单侧改动；双侧冲突 409 + 冲突文件清单，真源不落盘。
- adopt 后自动重 sync（真源 → 投影区重物化）。

## 4. 边界契约（四层）

```
registry 声明（forge-registry.json）            ← 数据契约
   ↓
组合解析器 composition resolver（单一实现）      ← @forge/collectors/src/store/composition.ts
   │                                          职责：加载 registry、解析成员（peel）、投影坐标、
   │                                          文件用量索引、缺失成员显式报告；不做树写操作/仲裁/审计
   ↓
@forge/versioning（纯树操作）                   ← 纯 git 语义，execFile 驱动
   ↓
fs（投影区 / assets 库 / 版本树仓）             ← 状态契约
```

| 消费方 | 允许 | 不允许 |
|---|---|---|
| 扫描层（采集器） | 簿记写：syncTruth + captureExternalChanges / captureFiles（仅组合资产）；产出诊断；不产出资产（投影观测不是资产） | 仲裁（adopt/replay/指针移动/删指针）、物化、审计 |
| server（HTTP 面） | 仲裁操作（confirm 门）：sync-truth / materialize / capture / replay / adopt-truth / delete-pointer | 绕过 confirm 门 |
| CLI（bin/forge） | 镜像 resolver 规则（peel / 坐标 / 缺失=报错） | 自造坐标规则 |
| 引擎（hooks 类 1） | 框架内部直读库（engine-paths.json） | — |

## 5. 已知限制

- 两个 id 空间并存（store assetId 与 forge ref），统一留待后续（见 [module-boundaries.md](../architecture/module-boundaries.md) §5）。
