# ADR-0014：平台适配框架——变/不变分离 + 适配契约 schema + 完整性门禁

- **状态**：Accepted（Owner 2026-12-28 定案）
- **日期**：2026-12-28
- **关联**：[ADR-0005](0005-adapter-per-platform-read-write.md)、[ADR-0011](0011-provenance-retirement-declared-only.md)、[ADR-0012](0012-asset-three-classes.md)；现行条文见 [module-boundaries.md §0](../architecture/module-boundaries.md)

## 背景

类 3 资产跨平台适配（如 Codex 接入 hooks）目前靠人记住「每个平台要补哪些」，缺机械校验，出问题后才发现漏配。现网 hooks 链路：规则（平台无关）+ 脚本 + 挂载清单 + 安装器 `registry-patch.js`（只认 Claude Code settings.json 形状）+ wrapper 吃 Claude Code hook payload / `hookSpecificOutput` 协议。2026-11-11 曾决定暂不做其他 harness 适配层，致 payload 协议适配层缺位。Owner 2026-12-28 定案：把变的部分收进 schema，让适配完整性可校验。

## 决策

1. **变/不变分离**：不变面 = 规则语义（when 树）、脚本逻辑、引擎核心；变动面 = 平台适配契约，全部进 `platforms.d/<id>.yaml` 的 per-platform 适配段（hooks 块）：
   - `host`：宿主文件路径 + 格式（如 `~/.claude/settings.json`，JSON）；
   - `events`：我们的规则事件 → 宿主钩子点映射；
   - `payload`：宿主怎么调我们、我们怎么回的协议；
   - `installer`：renderer 与所有权块切分；
   - `channel`：生效通道的幂等/归属语义。
2. **完整性门禁**：CI 锁步测试——规则 `harness` 出现的平台，其适配契约必须所有槽位填满，或显式标 `unsupported` 并写原因。
3. **payload 协议适配层**：作为 wrapper/引擎边界的适配层立项，接口与设计落文档；**实现待确定接 Codex 时开**（本轮只设计不实现）。
4. **适配成本序（Codex）**：payload 协议适配层 > 安装器 renderer > 清单平台段 > 规则 harness 字段。

## 备选方案与否决理由

- **只写文档清单不建 schema**：无法机械校验完整性，漏配到事故才发现。
- **现在完整实现 payload 适配层**：无第二平台落地需求，先定接口，避免空转。
- **把事件映射写进规则**：规则将绑定平台，违背不变面平台无关原则。

## 后果与代价

- **收益**：新平台接入可机械校验完整性；规则/脚本不再被平台细节污染；适配缺口在 CI 暴露。
- **代价与约束**：platforms.d 增字段与锁步测试；payload 适配层实现时 wrapper/引擎需支持协议分派。
