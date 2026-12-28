# ADR-0008：非文件资产包装成文件（segments / kindFileShape）——统一纳入版本树

- **状态**：Proposed（设计定稿，实现待排期：segments 阶段 A–E；映射表 hook-registration 条目被 ADR-0011 收编、env 条目被 ADR-0012 排除、mcp-endpoint 口径被 ADR-0012 细化）
- **日期**：2026-12-18
- **关联**：现行条文见 [module-boundaries.md §0](../architecture/module-boundaries.md)；决策背景 [ADR-0002](0002-asset-model-v2-files-and-compositions.md)；

## 背景

版本管理只覆盖文件型资产；平台设置类资产（multica agent instructions、autopilot 注册配置、mcp-endpoint 设置）生产形态不是文件（是平台对象字段），只在 store 指纹对账，没有树。Owner：**底层只有文件一种**，非文件对象要「包装成文件」（agent.md / registration.json）进 assets 仓，走同一套组合/树/锚点；文件语法由 kind 决定，平台只回答怎么读写（适配器通道）。

## 决策

1. **kindFileShape**（kind 级映射，不按平台）：每个内容型 kind 声明包装文件（`agent` → `agent.md` + 可选 `agent.json`；`autopilot-registration` → `registration.json`；`skill` → `SKILL.md` + files[]；`instruction` → `<basename>.md`）。`serialize: json` 的规范化与 `contentFingerprint` 的 `canon()` 同源（锁步单测：指纹漂移 ⇔ 文件 diff 非空）。
2. **store 降级为采集缓存 + 指纹快筛**（不再是版本树/漂移真源）：新资产入库路径 = 扫描发现 → 包装成文件 → commit 进 assets 仓 → 进组合/树。存量 store 内容导出为包装文件（幂等脚本）。
3. **采集接线**：adapter.read 读到平台配置 → 按 kindFileShape 序列化 → capture 进 `projection/<platform>`（指纹门控，截断采集禁止入仓）。
4. **对账对比条目退役映射**：store-drift → truth vs projection/<p>；content-drift → 跨投影 projection/<a> vs projection/<b>（基座需补跨投影 drift，`tree.ts:328` 现只算 truth vs 单投影）；patch-drift/覆盖/名册保留。
5. **分阶段落地**：A 文件化（kindFileShape+canon 锁步+导出）→ B 适配器补写通道（autopilot-registration/mcp-endpoint/env 现为 none）→ C 采集接线 → D 服务端/UI → E store 淡出。

## 备选方案与否决理由

- **store JSON 当第二套真源载体**：Owner 纠正否决（两套载体=两套漂移语义/历史/写回路径）。
- **每 kind 的平台特判**：映射只有 kind 一份，平台无关；锚平台会造成平台复制映射。
- **继续用指纹对账而不建包装文件**：无法形成版本链、无法回答「谁领先」。

## 后果与代价

- **收益**：所有资产纳入统一版本树；平台设置类有文件级历史；对账对比收口到树。
- **代价与约束**：包装文件格式是 kind 契约（改格式 = kindFileShape 版本变更）；截断/脱敏字段语义需在 UI/诊断注明；多平台部署实例取多数派一致 capture。
