# platforms/codex —— 平台占位（Phase 4 口子，不实现）

> 架构约定（docs/architecture/framework-boundaries.md §2）：资产按类别组织，适配代码按平台组织；
> Codex 只留口子，不实现。本目录是那口子的物理占位。

## 位置约定

- **平台契约 YAML**：物理拆库后各平台契约迁到 `platforms/<id>/`（当前在 `console/platforms.d/*.yaml`）。
- **适配代码**：将来落在 `console/packages/collectors/src/platforms/codex/`（对齐 claude-code / multica 布局）。
- **新平台注册三件套**（照 multica 的先例，见 `console/platforms.d/claude-code.yaml` 头注）：
  1. `console/packages/schema/src/schema.ts` 的 `PLATFORM_IDS` 扩 `'codex'`，并同步
     `console/packages/collectors/src/platforms/contract.ts` 的 `DEFAULT_PLATFORMS`（锁步单测兜底）
  2. `console/platforms.d/codex.yaml` 平台契约（从本目录模板复制），至少声明顶层 `hooks` 段——五槽位
     `host`/`events`/`payload`/`installer`/`channel` 或显式 `unsupported` + 原因（完整性门禁
     `hooksCompletenessIssues` 覆盖 `PLATFORM_IDS`）
  3. 采集器给资产声明该平台 id（`packages/platforms/codex/` 适配层 + 采集器）

## 能力矩阵模板（codex.yaml）

见同目录 [`codex.yaml`](./codex.yaml) —— `applicable: false` 骨架：每个 kind 带适用性占位与 note，
未来接入时按 Codex 实际能力逐 kind 打开（discovery/read/write 通道齐备后才写进 platforms.d 正式生效）。
