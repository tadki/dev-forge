# 归档登记

本目录存放不再演进的原件。内容只读，与现状文档冲突时以现状文档为准（见[归档规范](../doc-specs/archive.md)）。

| 文件 | 日期 | 来源 | 一句话内容 | 归档理由 | 被谁取代 |
|---|---|---|---|---|---|
| `ci-setup-report.md` | 2026-10-21 | SEE-1445 | CI 建立排查与配置报告（GitHub API 实证快照，含 2026-12-10 合并约定补注） | 一次性排查报告，全仓零入引用；配置现状以 `.github/workflows/ci.yml` 与 [engineering/ci.md](../engineering/ci.md) 为准 | [../engineering/ci.md](../engineering/ci.md) |
| `toolchain-history-incident-see1449.md` | 2026-10-22 | SEE-1449 | history.json 丢失 2026-10-05..10-10 归因报告（105/210 双机取证） | 一次性事故归因报告，已结案 | 无 |
| `dev-forge-cutover.md` | 2026-10 | SEE-1429 Phase 3 | cutover runbook（真源就位→注册切换→验证→清运行位→删旧物） | 一次性迁移已完成，不可在当前安装重复执行；当前安装/回滚只看根 README Quick start 与 `bootstrap/rollback.sh` | 根 `README.md` |
| `dev-forge-migration-plan.md` | 2026-10 | SEE-1429 | dev-forge 迁移计划（Atlas 正典规格落库版，含 README 重写规格） | 迁移已完成，历史计划原件 | 无 |
| `baseline-20261216.md` | 2026-12-16 | 框架重构 Phase 0 | 生产基线快照（原 `docs/refactor/baseline.md`，含 Phase 2 切换后补记） | 冻结基线原件，重构已收尾 | [../architecture/overview.md](../architecture/overview.md) |
| `inventory-20261216.md` | 2026-12-16 | 框架重构 Phase 0 | 冻结盘点（框架/资产/测试/文档/配置去向，原 `docs/refactor/inventory.md`） | 冻结盘点原件，迁移决策已执行完毕 | [../architecture/framework-boundaries.md](../architecture/framework-boundaries.md) |

已删除件：`backup-see1333-20260921T082356Z/` 与 `hooks-old-20261018T013054Z/`（claude-hooks 旧引擎两棵退役代码快照，含其中逐字节相同的嵌套副本）于 2026-12-18 经 Owner 批准删除——删除前经 `bootstrap/doctor.sh` 14 PASS 实证 `packages/engine/` 替换链在役；考古走 git 历史（嵌套副本两树同对象 `1d86949b38`）。

已删除并分解件（Owner 2026-12-18 裁决：确认拆净即删，避免重复文本干扰嵌入索引）：`harness-console-plan.md`（拆入 [ADR-0003](../adr/0003-forge-console-four-layer-plan.md)、[architecture/console.md](../architecture/console.md)、[contracts/console.md](../contracts/console.md)）、`forge-interface.md` 原稿（拆入 [contracts/](../contracts/forge-cli.md) 三册）、`asset-model.html`（四张图条文已并入 [ADR-0002](../adr/0002-asset-model-v2-files-and-compositions.md) 与 [module-boundaries.md](../architecture/module-boundaries.md)）。同批删除的 `docs/refactor/` 四篇（architecture/segments-model/machines/migration）同此口径。
