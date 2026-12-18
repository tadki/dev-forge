# dev-forge 工作流与编码规则（Owner 指令）

- **本地改动直接 commit 到当前分支（包括本地 main），不必先建分支或提 PR**。
- **远端（GitHub）main 须经 PR 合入**：本地提交要进远端 main 时，推到共享分支并开 PR；只使用 merge commit，不要求线性历史，开发中不自动跟 main，`lint`、`engine-tests` 必需检查通过，禁止 force-push 与删除；合并须 Owner 批准或已有常驻授权；无授权时 agent 不自行合并。分支落后或有冲突时的收尾同步步骤见资产库 `dev-forge-assets/docs/hooks-implementation-guide.md` §5.1（钩子资产已拆至 Popkit-Games/dev-forge-assets）。
- 提交消息用约定式格式（feat/fix/refactor/docs/test/chore/perf/ci），无归属行。

## 编码规范

- 非万不得已禁止防御性编程，尽可能使用事件驱动。
- 测试脚本必须自包含：每个脚本自带 before_each/after_each 还原其触达的全部全局状态（autoload 单例、user:// 存档、场景树），不得依赖其他脚本的执行顺序或残留状态。
- 测试只写行为断言，禁止源码文本/结构等非行为断言。

## 文档路由

写代码或改文档之前，按下表只读需要的那一两篇；全量清单见 `docs/README.md`（索引）。

| 要做什么 | 先读 |
|---|---|
| 写或改任何文档 | `docs/doc-maintenance.md`（拆解、耦合、自检、交付）；类别规范在 `docs/doc-specs/` |
| 改 forge 注册表、`bin/forge` 行为 | `docs/contracts/forge-cli.md` 与入口 `docs/contract.md` |
| 改模块边界、缓存/投影区读写、引擎接线 | `docs/architecture/overview.md` |
| 做重大取舍或推翻旧设计 | 新增 `docs/adr/NNNN-*.md`，现状文档只留链接 |
| 改测试车道或 CI | `docs/engineering/testing.md`、`docs/engineering/ci.md` |

- 现状类文档只写当前态；文档与代码不一致时以代码为准并回改文档。
- assets 树（dev-forge-assets 嵌套检出）内的文档归资产库管，本仓只链接不复制。
