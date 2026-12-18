# 测试约定：测试车道、套件发现与编写纪律

本册讲 dev-forge 的测试车道、runner 发现规则与**不可妥协的编写纪律**。相关的 CI 组织见 [ci.md](ci.md)；常用命令汇总见 [README.md](README.md)。与代码不一致时以代码为准。

## 测试车道

dev-forge 的测试分四条车道，各跑各的，不互相依赖：

| 车道 | 位置 | 特征 |
|---|---|---|
| shell 套件 | `tests/test_*.sh` | 每个套件自成一测试，覆盖 hooks 引擎、bootstrap / doctor / registry-patch、forge 注册表闭包等 |
| 规则校验器 | `tests/validator.test.mjs` | Node 内置测试跑 `packages/engine/validate-rules.js` |
| python 套件 | `tests/`（`test_*.py`、`autopilots/` 等） | pytest，依赖 `tests/requirements.txt`；跨模块 e2e（registry-patch、multica daemon 等） |
| console 套件 | `console/packages/*`、`console/e2e/` | vitest 单元 + API 测试（`*.test.ts` 与源文件共置）；Playwright E2E 走 fixture 确定性数据 |

资产库（dev-forge-assets，gitignore 嵌套检出）的套件在 `assets/tests/`，真源在资产库，不在本仓跟踪范围。

## run_all 发现规则与排除清单

`tests/run_all.sh` 是 shell 套件的聚合 runner，约定固定如下：

- **自动发现**：按 glob `tests/test_*.sh` 发现套件，不硬编码枚举清单。
- **永久黑名单**：`*_live_*.sh` 为依赖真实平台的脚本（multica CLI / 真实 hook 链），runner 永久跳过（对齐 pytest `requires_daemon` 标记，`-m 'not requires_daemon'`）。
- **EXCLUDED 排除清单**：预存漂移显式声明，不静默跳过。条目 = 套件文件名（子串匹配）+ 机器可 grep 的归因标签 `env:<簇>`（如 `env:multica-cli`、`env:pwd-firelog-daemon`、`env:real-global-hooks`）。排除清单属于 CI 口径——收敛后应移除条目而非长期潜伏；条目增删要写明归因依据。
- **输出约定**：发现套件数与被排除套件逐行打印（`EXCLUDED` 行保留）；套件 FAIL 时直出该套件输出尾段（`tail -40`）供 CI 归因，最后汇总退出码。

```bash
# 聚合跑全部 shell 套件；通过时目标是退出码 0，仅剩预存的 EXCLUDED 行
bash tests/run_all.sh

# 单跑一个套件（改到对应被测对象时）
bash tests/test_forge_registry_closure.sh
```

## 编写纪律

**归属规则「测谁跟谁走」**：测引擎机制、规则 schema、框架契约的测试落本仓 `tests/`；测某条规则或某业务脚本实际行为的测试落资产库（引擎按 pin ref 作为外部工具安装）——不把资产测试留在框架仓。

以下纪律对新增和修改的全部自动化测试生效（Owner 规则；根 `CLAUDE.md` 同款）：

- **自包含**：每个脚本自带 `before_each` / `after_each` 还原其触达的全部全局状态（autoload 单例、`user://` 存档、场景树、临时目录），不得依赖其他脚本的执行顺序或残留状态。
- **只断言行为**：禁止源码文本 / 文件结构等非行为断言；文档排版、源码存在性这类不得当测试对象。
- **共置**：测试文件与源文件共置（console 的 `*.test.ts` 同目录），跨组件 shell 套件落 `tests/`。
- **临时目录**：使用 `mkdtemp` 创建，不写死 `/tmp` 路径。
- **不得规避**：不得删除测试、放宽断言或静默排除失败；失败先归因再修，不把 FAIL 变成黑名单条目。
- **真源还原**：验证期间对真源做的临时改动结束后恢复到与 git 一致（字节级）。

## 通过判据

| 检查 | 命令 | 通过条件 |
|---|---|---|
| shell 聚合 | `bash tests/run_all.sh` | 退出码 0；无 `FAIL` 行，仅剩 EXCLUDED 声明行 |
| 引擎 P0 | `bash tests/test_v2_unified_engine_p0.sh` | 退出码 0 |
| 规则校验器 | `node --test tests/validator.test.mjs` | 全绿 |
| python 套件 | `python3 -m pytest tests/ -q` | 退出码 0（需 `pip install -r tests/requirements.txt`） |
| console 单元 + API | `cd console && npx pnpm@9 test` | 退出码 0（先 `npx pnpm@9 build` 构件 `@forge/schema` 产物） |
| console E2E | `cd console/e2e && npx playwright test` | 退出码 0（fixture 模式，确定性数据） |

数字（套件数等）随代码演进，不写死在本册；需要时以 runner 实际输出为准。

## 边界

- 依赖真实平台（multica CLI、真实 `~/.claude` 全局链、宿主 hook daemon）的断言不在 CI 车道上，进了 EXCLUDED 或 `*_live_*`；新增这类套件先按 `env:<簇>` 归因入清单。
- 资产库 `assets/tests/` 的真源在 dev-forge-assets 库，本仓不维护、不保证可在无资产库检出时运行。
