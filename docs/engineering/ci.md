# CI 约定：工作流、必需检查与省量规则

本册讲 `.github/workflows/ci.yml` 的组织：三个 job 各管什么、draft PR 省量规则、gqt 复杂度门。与工作流文件不一致时以文件为准（核对基准：2026-12-18，SEE-1736 §SPEC-030 与 SEE-1726 消费 pin 之后）。

## 三个 job

| job | 触发 | 内容 |
|---|---|---|
| `lint` | push main / PR / 手动 | ① `bash -n` 语法检查（`packages/engine`、`bootstrap`、`tests` 下全部 `*.sh`）；② shellcheck `-S warning`（`bootstrap/`）；③ gqt measure complexity gate：`gqt measure complexity . --warn 10 --max 15` |
| `engine-tests` | 同上 | ① 引擎 P0 套件 `tests/test_v2_unified_engine_p0.sh`；② validator `node --test tests/validator.test.mjs`；③ pytest 全量 `python3 -m pytest tests/ -q`；④ 聚合 `bash tests/run_all.sh` |
| `console` | 同上 | ① `pnpm install --frozen-lockfile`；② 构建三个 packages（测试依赖 `@forge/schema` 的 dist 产物）；③ 单元 + API 测试；④ web 构建；⑤ Playwright E2E（fixture 模式） |

## 必需检查与合并约定

- `lint`、`engine-tests` 是必需检查（合并远端 main 的门槛，见根 `CLAUDE.md`）；`console` 同 workflow 运行。
- 本地改动直接 commit 当前分支（含本地 main）；进远端 main 须经 PR，只允许 merge commit，禁止 force-push 与自行合并。

## 仓库端配置（GitHub 实测生效值）

2026-12-10 四仓规则切换（SEE-1725）后的现行仓库设置：

| 项 | 生效值 |
|---|---|
| 合并方式 | 仅 merge commit：`allow_merge_commit=true`、`allow_rebase_merge=false`、squash 关闭 |
| `delete_branch_on_merge` | `true` |
| main 必需检查 | `["engine-tests","lint"]`（check 名必须与实跑 job 名一致；新增或改名 job 时同一提交更新，否则卡合并） |
| main 要求 PR | `true`（0 approvals） |
| force-push / 分支删除 | 服务端均禁止 |
| `enforce_admins` | `false`（仅 branch protection 层；main ruleset 无 bypass actor，不能据此直推 main） |
| 线性历史 | ruleset 不要求（merge commit 语义） |

改动这些设置走 GitHub API / 网页（Owner 权限）；改动后同一提交更新本表与根 `CLAUDE.md` 的合并约定。

## draft PR 省量（SEE-1736 §SPEC-030）

三个 job 全部带同一开关：

```yaml
if: github.event_name != 'pull_request' || !github.event.pull_request.draft
```

- **draft PR**：所有 job 跳过、不计费；转 ready 后及后续推送恢复运行。
- push main、`workflow_dispatch` 不受影响。

## gqt 复杂度门（SEE-1463 §SPEC-009）

- lint job 里以独立 step 运行 `gqt measure complexity . --warn 10 --max 15`，守护复杂度治理回归。
- gqt 安装行 pin git tag：`git+https://github.com/tadki/godot-qa-toolkit.git@v0.4.5`（SEE-1726 消费 pin 升级）。升版 = 改安装行 + 复核阈值，同一提交。
- 阈值语义：`--warn 10` 出警告不拦截，`--max 15` 超限 FAIL。

## 边界

- 本仓 CI 不跑资产库（`assets/`，gitignore）的套件；资产库测试走其自身仓库的流程。
- `run_all.sh` 在 CI 上跑的是 ubuntu-latest 口径：预存漂移以 `EXCLUDED` 归因清单声明（见 [testing.md](testing.md)），残余差异按实际归因后增补或删减清单。
