# 归档登记

本目录存放不再演进的原件。内容只读，与现状文档冲突时以现状文档为准（见[归档规范](../doc-specs/archive.md)）。

| 文件 | 日期 | 来源 | 一句话内容 | 归档理由 | 被谁取代 |
|---|---|---|---|---|---|
| `backup-see1333-20260921T082356Z/` | 2026-09-21 | SEE-1333 | claude-hooks 引擎改造前的旧引擎代码快照（engine.js、rules-v2.json 等 5 文件） | 退役部署位快照，`bootstrap/doctor.sh` 按目录豁免扫描 | `packages/engine/` |
| `hooks-old-20261018T013054Z/` | 2026-10-18 | SEE-1429 Phase 2 | 迁移时整体移档的 claude-hooks 旧树（含其中误带入的 backup-see1333 嵌套副本，与顶层逐字节相同） | 退役部署位快照，doctor.sh 按目录豁免扫描 | `packages/engine/` |
| `ci-setup-report.md` | 2026-10-21 | SEE-1445 | CI 建立排查与配置报告（GitHub API 实证快照，含 2026-12-10 合并约定补注） | 一次性排查报告，全仓零入引用；配置现状以 `.github/workflows/ci.yml` 与 [engineering/ci.md](../engineering/ci.md) 为准 | [../engineering/ci.md](../engineering/ci.md) |
| `toolchain-history-incident-see1449.md` | 2026-10-22 | SEE-1449 | history.json 丢失 2026-10-05..10-10 归因报告（105/210 双机取证） | 一次性事故归因报告，已结案 | 无 |
| `dev-forge-cutover.md` | 2026-10 | SEE-1429 Phase 3 | cutover runbook（真源就位→注册切换→验证→清运行位→删旧物） | 一次性迁移已完成，不可在当前安装重复执行；当前安装/回滚只看根 README Quick start 与 `bootstrap/rollback.sh` | 根 `README.md` |
| `dev-forge-migration-plan.md` | 2026-10 | SEE-1429 | dev-forge 迁移计划（Atlas 正典规格落库版，含 README 重写规格） | 迁移已完成，历史计划原件 | 无 |
