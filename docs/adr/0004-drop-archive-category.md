# ADR-0004：撤销「归档」类别——拆净即删，不设 docs/archive/

- **状态**：Accepted（Owner 2026-12-18 裁决）
- **日期**：2026-12-18
- **关联**：[ADR-0003](0003-adopt-gqt-layered-doc-system.md)（其中「归档」类别与 D-002 存量处置被本决策取代）；现行规则见 [doc-maintenance.md §4.2](../doc-maintenance.md)

## 背景

ADR-0003 采用 gqt 体系时设「归档」类别（`docs/archive/`，登记表 + 原件冻结）。实践暴露两个问题：

1. **重复文本污染嵌入索引**：grepai 对仓库文本做语义嵌入，archive 里的原件与拆入现状/决策文档的内容大面积同文，干扰检索效果。Owner 裁决「确认拆干净的东西直接删掉，免得重复」。
2. **原件价值有限**：剩余原件逐份核验（ci-setup-report、dev-forge-cutover、toolchain-history-incident、baseline、inventory、dev-forge-migration-plan）——除三处持久事实（GitHub 仓库端配置、105 本机现役服务、「测谁跟谁走」测试归属规则）已拆入 [engineering/ci.md](../engineering/ci.md)、[machines.md](../architecture/machines.md)、[testing.md](../engineering/testing.md) 外，其余均为一次性排查叙事、过程流水或已完成迁移的执行记录。

## 决策

1. **撤销「归档」类别**：类别表回到十类（门面导航、Agent 护栏、架构现状、机器契约、决策记录、操作指南、工程指南、接入模板、周期台账、文档体系）；`docs/archive/` 目录整体删除。
2. **历史内容的去向改为二选一**（[doc-maintenance.md §4.2](../doc-maintenance.md)）：一次设计取舍 → 决策记录；过程流水、已拆净的原件、一次性数据快照 → 直接删除，考古走 git 历史。
3. git 提交历史是本仓唯一的档案层；不为考古保留仓内冻结副本。
4. 周期台账与决策记录是仅有的两类「写历史」文档（见通用写作契约第 3 条的豁免）。

## 备选方案与否决理由

- **保留归档目录 + 登记表**（gqt 原口径）：重复文本污染嵌入索引；且本仓历史件经逐份核验无一具备「原件考古价值高于 git 历史」的情形。
- **原件移仓外保存**：无此安排，且违背「git 历史即档案」的单一来源。

## 后果与代价

- **收益**：检索无重复文本；docs/ 全部为在役内容，无冻结区。
- **代价**：考古依赖 git 命令（`git log` / `git show <rev>:<path>`）；决策记录成为唯一的「为什么」载体，取舍必须及时落 ADR。
- **风险**：删除动作不可逆（对工作树而言），依赖提交历史的完整性——本仓禁 force-push 的既有纪律（`CLAUDE.md`）是该前提的守卫。
