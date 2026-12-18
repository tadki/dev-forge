# 开发指南（入口）：测试车道、CI、常用命令

本页是参与 dev-forge 开发的入口：怎么跑测试、测试放哪、CI 怎么组织。与代码不一致时以代码为准。测试与测试纪律的分册见下表；CI 工作流细节见 [ci.md](ci.md)。

| 分册 | 讲什么 |
|---|---|
| [testing.md](testing.md) | 测试车道与套件发现：run_all 约定、EXCLUDED 归因清单、测试编写纪律、各车道的通过判据 |
| [ci.md](ci.md) | CI 工作流：三个 job、draft PR 省量、gqt 复杂度门、必需检查 |

## 测试车道总览

| 车道 | 位置 | 运行方式 |
|---|---|---|
| shell 套件 | `tests/test_*.sh` | `bash tests/run_all.sh`（聚合 runner，glob 自动发现） |
| 规则校验器 | `tests/validator.test.mjs` | `node --test tests/validator.test.mjs` |
| python 套件 | `tests/`（pytest） | `python3 -m pytest tests/ -q`（依赖 `tests/requirements.txt`） |
| console 单元 + API | `console/packages/*`（`*.test.ts` 与源文件共置） | `cd console && npx pnpm@9 test` |
| console E2E | `console/e2e/`（fixture 确定性数据） | `cd console/e2e && npx playwright test` |
| 资产库套件 | `assets/tests/`（assets 树，真源在 dev-forge-assets） | `python3 -m pytest assets/tests/autopilots/ -q` |

## 常用命令

```bash
# 聚合跑全部 shell 套件（含 validator 之外的车道见分册）
bash tests/run_all.sh

# 引擎 P0 + 规则校验器（改 hooks 引擎后的最小验证）
bash tests/test_v2_unified_engine_p0.sh && node --test tests/validator.test.mjs

# console 全链（构建包 → 单测 → web 构建 → E2E）
cd console && npx pnpm@9 install && npx pnpm@9 build && npx pnpm@9 test
```

本地必需检查与合并约定见根 `CLAUDE.md`：`lint`、`engine-tests` 必须通过；本地改动直接 commit 当前分支，远端 main 走 PR。
