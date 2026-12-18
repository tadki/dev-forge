# forge 统一取用接口（Phase 4 第一批交付，2026-12-17）

## 交付物

| 项 | 位置 | 状态 |
|---|---|---|
| forge CLI | `bin/forge`（symlink 到 `~/.local/bin/forge`） | ✅ resolve/get/sync/run/status/list |
| ref 注册表 | `forge-registry.json`（dev-forge 根） | ✅ 7 条（adapter/autopilot×4/toolchain/script） |
| 投影区 | `~/.local/share/dev-forge/projections/` | ✅ 布局：`<proj_rel>/<peel_rel>`（strip_prefix 维持资产内相对层级） |
| 审计 | `~/.local/share/dev-forge/projections/.audit.jsonl` | ✅ sync/run 落行 |
| 投影区采集器 | `console/packages/collectors/src/scan/sources/devforge-projections.ts` | ✅ 17 资产 in-sync，drift 进 diagnostics |
| autopilot 描述改引用式 | 平台侧 6 条（02ecd802/7f54ea39/5a40f7e4/cc0e3567/a08b4ae1/4669e3e9） | ✅ 已改，02ecd802 触发验证通过（并发现/修复 SEE-1759 truth_root 问题） |

## 使用

```bash
forge list                          # 已注册 ref
forge resolve <ref>                 # ref → 投影路径 + 真源指纹
forge status <ref>                  # drifted?
forge sync <ref>                    # 真源 → 投影区（重物化）
forge get <ref>                     # 内容模式信封
forge run <ref> [-- args...]        # 解析→校验→执行（stale 自动重物化）
```

## 投影区布局约定（事故校准后）

- `proj_rel` 必须是目录；投影内文件路径 = `$PROJ_ROOT/<proj_rel>/<truth_rel 去掉 strip_prefix>`
- 单文件 ref 也要有自己的目录（`adapter/hindsight-mcp-remote/…`）
- 删/重建投影区后必须对所有 ref 重跑 `forge sync`（2026-12-17 hindsight 桥断链教训）
- multica workspace 共享 MCP 库的 hindsight 条目现在指向：
  `~/.local/share/dev-forge/projections/adapter/hindsight-mcp-remote/hindsight-mcp-remote.py`

## 进度总账（2026-12-17 session 收尾，继续工作从这里读）

整体计划（Phase 0–4）已全部落地到生产：Phase 0 盘点/冻结 → Phase 1 框架内重排 → Phase 2 钩子架构/内容分离（资产库试点）→ Phase 3 其余资产迁出 → Phase 4 统一接口 + 版本管理 + HTTP 面。生产未断（钩子 firelog 正常、forge-console 7310 200、toolchain-start-all active、hindsight 桥在线）。

### 已完成（代码在 main，生产已生效）

- [x] 框架/资产双仓布局：框架留 `dev-forge/`（console/、packages/engine/、bootstrap/、bin/forge、docs/），资产嵌套 `dev-forge/assets/` 独立 git 仓（整合进母仓工作区、母仓 gitignore）
- [x] 资产库迁 org `Popkit-Games/dev-forge-assets`（独立 ruleset 29778421 + classic protection；remote URL 已换）
- [x] 钩子架构/内容分离：引擎 `packages/engine/`（contract tag `engine-v0.1.0`），内容 `assets/hooks/`；`engine-paths.json` 机器本地配 rulesDir/scriptsDir/repoRegistry
- [x] repo-sync 双轨：dev-forge 与 forge-assets 各自注册（enabled:false）、互不干扰（隔离不变量测试 `assets/tests/repo-sync/test_nested_repo_isolation_invariants.py`）
- [x] forge CLI 全部子命令：`list/resolve/get[@<hash>]/set[+audit]/sync/run/status/adopt/history`（`bin/forge`，`~/.local/bin/forge`）
- [x] 投影区 `~/.local/share/dev-forge/projections/`（布局 `<proj_rel>/<peel_rel>`，`.audit.jsonl` 审计）
- [x] 投影线版本历史：`~/.local/share/dev-forge/projection-git/<ref>.git` bare 线，set/sync 有变化即提交；`get <ref>@<hash>` 取历史版
- [x] adopt 闭环：`forge adopt` 写资产库真源提交（含投影线指针）→ 自动重 sync；已实弹验证（commit 727b634 → 回滚 fec01fd）
- [x] HTTP 面（forge-console）：`GET /api/forge/assets/:ref`、`GET .../history`、`POST .../sync`、`POST .../adopt`（confirm:true 门），`server/src/forge-refs.ts`；`ReadWritePaths` 含 `%h/.local/share/dev-forge`；live 验证过（信封/历史/sync/adopt/404/确认门）
- [x] `devforge-projections` 采集器（console scan sources）：扫描投影区 vs 真源 sha256 对账，drift 进 diagnostics（17 资产 in-sync）
- [x] 6 条 autopilot 平台描述改引用式 `forge run autopilot:<ref>`（02ecd802 触发验证通过）
- [x] hindsight 桥恢复：multica workspace 共享 MCP 条目指向投影区路径；事故教训（删投影区后必须全量 `forge sync`）写入本文件
- [x] 跨机器口子：`console.config.yaml` 加 `assetRoot`/`machineProfile` 字段（默认值兼容）；`docs/refactor/machines.md`
- [x] 171 CI runner（WSL Linux 双仓，workflow 切 self-hosted；Windows runner 全清）→ 详见 machines.md

### 已完成（Phase 4 批 4，2026-12-17 晚，代码在 main）

- [x] **`GET /api/forge/assets/:ref/versions`**：投影线版本列表（newest-first，每版附主文件内容 sha256 + limit≤200；`?limit=`）；`forge get ref@hash` / `history?content=` 读历史版
- [x] **收编流程（intake）MVP**：`scan/intake.ts`（buildIntakeCandidates/confirmIntake/appendDeclaration）+ `POST /api/intake/confirm`（confirm 门 + 备份 + 写后读回校验 + 失败回滚）/ `GET /api/intake/candidates`；观测 kind（custom/project/service/env）不进候选
- [x] **迁移引擎 MVP**（`console/packages/migrate`，@forge/migrate）：plan（platforms.d 能力矩阵判 create/update/skip/unsupported + splitDiff）/ apply（备份→写/exec→审计回执；dry-run 零副作用）/ rollback（逆序还原/删新建；command 不可自动回滚）；模块 e2e 全周期钉死
- [x] **codex 平台占位**：`platforms/codex/{README.md,codex.yaml}`（全 kind applicable:false + 能力矩阵模板 + 三件套步骤）
- [x] pnpm-lock 增加 packages/migrate importer（CI frozen-lockfile）

### 剩余（2026-12-18 凌晨收官——计划内工作全部完成）

- [x] 迁移引擎接 HTTP/UI：/api/migrate/{plan,apply,rollback} + /migrate 向导页 + /intake 收编页（批 6）
- [x] adopt 三向裁决 merge 语义：merge-base 判型（fast-forward/nothing/three-way）+ merge-tree
  自动合成 + 冲突 409 不落盘（批 5/6）
- [x] Console 收编/迁移 UI：/versions 版本树页 + /migrate + /intake（批 5/6）
- [x] codex 平台占位（platforms/codex/，批 4）
- [x] 类 1 影子采集器 devforge-shadow（批 7：72 落点资产逐树影子基线，live 实测 79 树）
- [x] forge CLI 树集成（get@hash 读树 + tree 子命令，批 6）
- [x] dev-forge 仓库不迁 org（Owner 2026-12-18 裁决）
- [ ] 「跑完就睡」唤醒器（Owner 裁决：暂缓，171 关机期间不决；恢复在线模式即维持现状）

### 关键读入顺序（继续工作时）

1. `docs/refactor/architecture.md`（边界/契约）
2. `docs/refactor/forge-interface.md`（本文件：接口/进度）
3. `docs/refactor/migration.md`（迁移/版本管理设计）
4. `docs/refactor/machines.md`（机器 profile + 171 runner）
5. `docs/refactor/baseline.md`（生产基线快照）

## 进行中：批 5（2026-12-18 夜，Owner 已睡、授权 CI 绿则合并）

### Owner 裁决（2026-12-18）

- **PR #141 已合并**（ec78abc，merge commit），shared/forge-phase4-batch4 已删
- **dev-forge 本仓不迁 org**（保持 tadki/dev-forge）
- **171 已关机；「跑完就睡」不做，留待后面决策**；工作期间用本地等价 CI 闸口代替 171 runner（bash -n / shellcheck / pytest / run_all / 各包 build+test / web build+e2e）
- **持续工作授权**：做完一批 commit 一批；CI 等价闸口绿了我可直接合并 PR（不必等醒）
- **资产版本树语义（git 模型）**：引擎能完全操作投影（新增/删除/修改；类1 平台落点 + 类2 自建投影）；
  被操作后的投影有 git 版本管理；能被扫描器发现并与真源比对，让用户抉择是否替换真源。
  **真源 = master，投影 = 其他分支**；每个声明平台一个指针（分支）；不同平台可共用同一份投影（同 tip）。
  模型选择：**每资产一棵 orphan 根 DAG、多资产共存同一 bare 仓（git 原生支持无共同祖先分支）**。
  **版本树仓不进任何 canonical 仓**（`~/.local/share/dev-forge/versioning/<assetId>.git`），
  adopt 写 assets 仓时只精准 add truth_files（`add -A` 是隐患，CLI 收敛批修）。
- 其他未 address 事项按我推荐处理（批 5 顺序：版本树核心 → server → UI → CLI/扫描器收敛 → adopt 三向）。

### 批 5 计划与进度（继续从这里读）

1. [x] 设计落盘：`migration.md`「资产版本树 = git」节（git 概念映射 + 与两仓 git 边界）
2. [x] 核心包 `console/packages/versioning`（@forge/versioning）：
   - [x] `src/tree.ts` AssetTree（orphan root truth 分支 + projection/<pid> 分支）
   - [x] `src/layouts.ts`（worktree 路径约定/物化/外部改动捕获）
   - [x] 模块 e2e：sync→双平台指针→手改捕获→漂移→重投→采纳→回拨→删投影 全周期（19/19 测试）
3. [x] server HTTP 面 `/api/versioning/*`（8 项操作 + confirm 门；versioning-endpoints.test.ts 8 用例）
4. [x] Console 前端版本树页 `/versions`（资产 × 指针 × 历史树 + 操作）+ e2e（fixtures 隔离，全链条 1 用例）
5. [x] 扫描器收敛：devforge-projections 采集器版本树感知（truth 同步 + 外部改动捕获进投影分支 + treeDrift payload/诊断）
6. [x] forge CLI 收敛：adopt 精准 add + 修复 changed 丢管道子 shell 真 bug（实弹验证 commit 落盘）
7. [x] adopt 三向裁决（merge 语义）：merge-base 判 fast-forward / nothing-to-adopt / three-way；
   git merge-tree --write-tree 自动合成单侧改动，双侧冲突 409 + 冲突文件清单（真源不落盘）
8. [x] 本地等价 CI 全绿（bash -n / shellcheck / pytest / run_all / validator / 五包+web 单测 /
   web build / e2e 27/27）→ PR #142 CI 三项绿 → 合并（fa77562）→ 重新部署（平台双契约、7 资产树、/versions 200）
9. [x] 线上实弹：7 资产全部 sync-truth 建树（assets@17f138a）；修 ProtectSystem=strict 下
   /tmp 只读（staging 改 treeRoot）；修 assetsRoot 默认值误指框架仓；修 claude-code.yaml 存量语法错
10. [x] 事故与防线：e2e 非 git assetsRoot → adopt 误提交进母仓（已 rebase 剔除）→ adopt 守卫
    （assetsRoot 的 git toplevel 必须 === assetsRoot）+ e2e 真源独立 git 仓

### 批 6（2026-12-18 凌晨，已完成，见后文合并记录）

- [x] migrate 引擎接 HTTP：POST /api/migrate/{plan,apply,rollback}（plan 只读 / apply confirm 门 + dryRun / rollback auditId）+ 7 用例
- [x] Console 迁移向导页 /migrate + 收编页 /intake（Nav 入口；e2e 2 用例）
- [x] forge CLI 树集成：`forge get ref@hash` 优先读版本树（回落旧投影线）+ `forge tree <ref>`；
  tests/test_forge_cli_versioning.sh 4 用例（run_all 自动纳入）
- [x] 类 1 影子 git 核心：`@forge/versioning` captureShadow（不移动平台文件；baseline/capture/dedup）
- [x] 类 1 采集器接线（批 7）：devforge-shadow 采集器——扫描 first-party claude-code 绝对路径落点 →
  每资产一棵树 + shadow baseline/外部改动捕获（live：68 棵树基线落盘）；custom:shadow-summary 汇总
- 本地闸口：单测 27/177/128/18/22/47 + e2e 29/29 + bash -n/shellcheck/validator 全绿

### 本地等价 CI 闸口（代替 171 runner）

- `bash -n` 全部 .sh；shellcheck -S warning（bootstrap launch adapters）；pytest tests/；bash tests/run_all.sh；
  node --test tests/validator.test.mjs；bash tests/test_v2_unified_engine_p0.sh
- console：各包 tsc build + vitest（schema/collectors/server/migrate/versioning）；web build（vite）；e2e（fixture 模式）
- 注意：本机没有 pnpm 全局二进制（pnpm 不在 PATH），用各包 `node_modules/.bin` 或 `node node_modules/vitest/vitest.mjs`；
  lockfile 更新用 `npx pnpm@9.15.9 install --lockfile-only`

## 资产模型 v2 落地记录（2026-12-18，批 A–G 全部落地）

> 等价闸口：run_all ALL GREEN（含新闭包闸口）+ schema 27 / versioning 22 / collectors 189 / migrate 18 / server 131 + web build + e2e 29/29；生产实弹：version_check run --dry-run 通过、overview members/usage、files@rev、投影 3 文件齐。

- 语义与边界契约见 `docs/refactor/migration.md`「资产模型 v2」节；配图 `docs/refactor/asset-model.html`。
- 批 A：`autopilot:version_check` 闭包补全（+multica_helpers.py / kill_switch.py / strip_prefix，已 sync 验证 run --dry-run 通过）；收编孤儿 `toolchain:mcp_state_relocate`、`toolchain:hybrid_search`、`hook:declaration`（声明即归属，树在首次 sync-truth 时建）。
- 批 B：组合解析器 `@forge/collectors/src/store/composition.ts` 单一实现（server / collector 共用）；缺失成员显式化；collectors 静态 import @forge/versioning。
- 批 C：CLI 文件/平台维度（`get ref@hash[:path]`、`get lib:<rel>[@rev]`、`resolve/run ref@platform`、`list --files`）。
- 批 D：overview 成员/用量 + `GET /api/versioning/assets/:id/files` + adopt 共享件波及提示。
- 批 E：扫描器诊断文案（组合成员@库 vs 投影 / 库基线）+ missing-member / store-missing / shared-drift 信号 + payload `usedBy`/`shared`。
- 批 F：`tests/test_forge_registry_closure.sh`（成员存在性 / 闭包覆盖率 / 孤儿 / registry 一致性），进 run_all。

## 迁移完整性审计（2026-12-18 午，Owner 指令）

> 结论：**迁移完毕，生产链路健康**。审计中修了 2 个 bug + 1 个前端补齐项。

### ① 资产盘点与入库
- assets 仓 10 类目录 ×93 文件；registry 10 ref 全部 in-sync（审计时发现 3 个新收编 ref 未同步，
  已 `forge sync` 补齐并全部建树）；store 190 记录；版本树 79+10=89 棵（影子 68 + 组合 10 + 旧投影线 3）
- 未覆盖文件（adapters/telegram 包、hooks/scripts、patches、services、repo-sync 等）= 两个 id 空间
  的既有现实（批 G 决定 2/5：孤儿清单 = intake 候选，不是错误）

### ② 平台投影合理性
- 类 1：devforge-shadow 72 落点资产逐树影子基线（68 分支），平台文件不动；类 2：10 ref 投影全 in-sync
- multica 侧 6 条 `forge run` autopilot 全部 in-sync；hindsight 桥投影与真源 byte-identical
- autopilot d655880c（local repo check）已暂停 + 引用已删脚本（描述自带失效守卫）——清理候选，需 Owner 裁决

### ③ 生产入口命令实测
- `forge list/resolve/status/sync/get/run` 全部实测通过；**审计发现并修复 `forge get` 存量 jq bug**
  （`.to_entries[]` 字段访问→null，改为内置函数 `to_entries[]`——此前对任何 ref 都抛错）
- 从真实 agent workdir（multica_workspaces/...）实测 `forge status/run/resolve` 全通
- multica Agent 侧「forge 命令无效」问题：本机 workdir 场景已验证可用（Owner/并行会话今早修复
  = 资产模型 v2 批 A–G，含 version_check 闭包拆雷 + 组合解析器单一实现 + closure 闸口）
- HTTP 面抽检 4 端点 200；从 agent workdir 的 login-shell 场景 forge 全通（~/.local/bin 符号链接）

### ④ 前端适配检查（实弹 Playwright 探针 + 修复）
- /versions 页：资产列表/指针/历史树/操作实弹验证（adapter 双平台指针、hook:declaration 9 成员）
- 发现前端未展示批 D 的 members/usage（批 G 决定 UI deferred）→ **本次补齐**：成员表（一致性
  = 各平台指针指纹 vs truth；共享 badge + 波及 ref 清单）+ 2 用例；实弹验证 hook:declaration
  9 成员全一致 + 共享 badge
- /migrate /intake /registry /platforms 实弹 200 + 内容断言通过

### 审计修复清单
1. `forge get` jq 表达式 bug（存量，审计发现）——`to_entries[]` 函数形式修复
2. `AssetTree.drift` 漂移判定：提交图计数 → git diff 内容判定（capture-then-adopt 场景不误报）
3. 前端 members/usage 表（批 G deferred 项补齐）+ 实弹验证

### 遗留清理候选（需 Owner 裁决）
- autopilot d655880c（local repo check）：**Owner 2026-12-18 裁决已删除**（multica autopilot delete 成功；剩 10 条）
- `toolchain:hybrid_search`（grepai hybrid 搜索 sidecar）：**Owner 2026-12-18 裁决已退役**（独立 Hybrid MCP 已并入 grepai 自带的 `grepai_search`，SEE-1763；本仓删 registry 条目与 README 段落，dev-forge-assets 同步删除 `toolchain/hybrid_search/`；registry 剩 9 ref）
- 4669e3e9（repo structure review）模板未进 registry（可注册为组合资产纳版本管理）——可选
