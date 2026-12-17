# CI 省量：draft PR 跳过（SEE-1736 §SPEC-030 推广，2026-12-17）

`ci.yml` 的全部 3 个 job（lint / engine-tests / console）带
`if: github.event_name != 'pull_request' || !github.event.pull_request.draft`：

- **draft PR**：所有 job 跳过、不计费。
- **ready PR**：转 ready 时及之后每次推送（synchronize）正常执行。
- **push（main）/ workflow_dispatch**：条件对非 PR 事件恒真，行为不变。

合并约定沿用本仓现状：仅 merge commit（SEE-1725 补注），合并时**不要删除源分支**。
