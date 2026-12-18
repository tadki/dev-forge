# ADR-0005：平台适配器统一——per-platform 读写收口 + 写执行原语共享

- **状态**：Accepted（Owner 2026-12-18 裁决）
- **日期**：2026-12-18
- **关联**：现行条文见 [module-boundaries.md](../architecture/module-boundaries.md) §1、[contracts/versioning.md](../contracts/versioning.md)；实现 `console/packages/collectors/src/platforms/{adapter,plan,executors}.ts`

## 背景

读/写两条通路散在四处：读在采集器（`platforms/multica/multica.ts`、`platforms/claude-code/*.ts`、`devforge-*`），写通道声明在 `platforms.d/*.yaml`（read 声明只做校验+展示，无人执行），写执行器在 `server/src/reconcile-action.ts`、`asset-content-action.ts`、`migrate/src/apply.ts`、`intake-action.ts` 各一份；`reconcile.ts` 里还硬编码 `multica agent update` 两处。同一平台「怎么读、怎么写」散在 YAML、采集器、执行器、迁移四处。

## 决策

1. **per-platform 适配器**：`platforms/adapter.ts` 的 `PlatformAdapter { id, read(ctx), planWrite(asset, opts), planFileWrite(asset, file, opts) }`；静态注册表 `getAdapter(id)` 与 `DEFAULT_PLATFORMS` 一一对应（锁步测试）。read 委托对应采集器；write 规划委托共享 `planWrite/planFileWrite`。
2. **YAML 保留为声明、adapter 执行**：通道知识只存一份（`platforms.d/*.yaml` 的 `kinds.<kind>.read/write/fileWrite` + `DEFAULT_PLATFORMS` 锁步），`plan.ts` 是唯一执行声明者；命令模板与 YAML 逐字锁步。
3. **写执行原语共享**：`platforms/executors.ts` 提供 `writeFileWithBackup`、`runCommandWithContent`、`resolveContent`、`rewriteStoreRecord`、`trashStoreRecord`、`clipOutput`；四处调用方改调原语（备份 `.forge-bak-<ts>` 一份实现）；安全编排（白名单、dry-run、审计回执）留各自调用方。
4. `scan/reconcile.ts` 的动作步骤改走 `adapter.planWrite`（policy：`contentFromState: 'store'`）；命令不再硬编码。

## 备选方案与否决理由

- **声明并入 adapter 代码、YAML 退役**：平台页契约展示与锁步测试依赖 YAML，改动面更大；保留声明层更稳。
- **完全合并为一个 applyWrite（统一审计）**：审计/回滚语义（migrate）与 dry-run 各有差异，合并风险高；提取步骤原语已去重。
- **维持现状双轨**：重复声明问题依旧。

## 后果与代价

- **收益**：改平台读/写只改一处（`platforms/<id>/` + YAML）；写执行去重（4 份备份 → 1 个原语）。
- **代价与约束**：`adapter.ts` 与 `plan.ts` 分层（避免 contract ← adapter ← reconcile 循环）；`writeFileWithBackup` 备份失败 fail-closed（原 reconcile 容错）；migrate 三态判定仍在其 plan.ts（未并入 adapter）。
