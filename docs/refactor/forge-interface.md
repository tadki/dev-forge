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

### 剩余（Phase 4 批 5+ 与口子实现，按优先级）

- [ ] **迁移引擎接 HTTP/UI**：`packages/migrate` 尚未接 server（无 /api/migrate/* 端点）；`applyPlan` 的 exec 为注入式，接 server 需白名单 + confirm 门
- [ ] **adopt 接续/重锚自动化**：投影线 `synced-to-truth:<v4sha>` 记录已实现（adopt 写投影线指针），真源分叉时三向裁决（merge 语义）未实现
- [ ] **Console 收编/迁移 UI**（迁移向导页占位；intake 已有 HTTP 面可接）
- [ ] **dev-forge 仓库是否迁 org**（当前仍在 tadki/dev-forge，Owner 未决）
- [ ] **「跑完就睡」WSL 唤醒器**（可选）：需 171 上放只读 Actions token 的轮询器；当前常驻在线模式运行中（细节见 machines.md）

### 关键读入顺序（继续工作时）

1. `docs/refactor/architecture.md`（边界/契约）
2. `docs/refactor/forge-interface.md`（本文件：接口/进度）
3. `docs/refactor/migration.md`（迁移/版本管理设计）
4. `docs/refactor/machines.md`（机器 profile + 171 runner）
5. `docs/refactor/baseline.md`（生产基线快照）
