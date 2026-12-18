# dev-forge 工作流与编码规则（Owner 指令）

- **本地改动直接 commit 到当前分支（包括本地 main），不必先建分支或提 PR**。
- **远端（GitHub）main 须经 PR 合入**：本地提交要进远端 main 时，推到共享分支并开 PR；只使用 merge commit，不要求线性历史，开发中不自动跟 main，`lint`、`engine-tests` 必需检查通过，禁止 force-push 与删除；合并须 Owner 批准或已有常驻授权；无授权时 agent 不自行合并。分支落后或有冲突时的收尾同步步骤见资产库 `dev-forge-assets/docs/hooks-implementation-guide.md` §5.1（钩子资产已拆至 Popkit-Games/dev-forge-assets）。
- 提交消息用约定式格式（feat/fix/refactor/docs/test/chore/perf/ci），无归属行。

## 编码规范

- 非万不得已禁止防御性编程，尽可能使用事件驱动。
- 测试脚本必须自包含：每个脚本自带 before_each/after_each 还原其触达的全部全局状态（autoload 单例、user:// 存档、场景树），不得依赖其他脚本的执行顺序或残留状态。
- 测试只写行为断言，禁止源码文本/结构等非行为断言。
