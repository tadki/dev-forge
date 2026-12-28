# ADR-0013：资产引用模型——内容内引用 + 派生索引 + refs 闭包

- **状态**：Accepted（Owner 2026-12-28 定案）
- **日期**：2026-12-28
- **关联**：[ADR-0002](0002-asset-model-v2-files-and-compositions.md)、[ADR-0008](0008-segments-file-wrapping.md)、[ADR-0012](0012-asset-three-classes.md)

## 背景

资产间使用关系已真实存在：agent 使用 skill（库中一份真源、多 agent 复用）、agent 使用 mcp-endpoint 等。类 2/类 3 资产底层不是（纯）文件，文件级共享（同一文件被多组合 `truth_files` 声明）表达不了「资产用资产」。现网已有半成品 relations 边机制（`Relation{from,to,type}`，类型含 `references`）。2026-12-28 Owner 裁决：按**资产层面**做引用（不做文件层面替代），默认浮动 + 显式 pin。

## 决策

1. **内容内引用为一等机制**：引用写在资产正文（包装文件）的 per-kind 类型化槽位里（如 agent 的 `skills[]`、`mcp`）；节点形状 `{ ref: "<kind>:<name>", pin?: "<sha>", overrides?: {...} }`。引用声明在消费方，不建独立引用对象/引用表。
2. **派生索引**：扫描内容引用节点派生 `relations`（复用既有 Relation 底座，`type:'references'`）：谁引用谁、pin vs 最新、落后标记。与 `fileUsageIndex` 同为派生（真源在内容）。
3. **registry `refs:` 闭包**：`forge-registry.json` entry 增可选 `refs` 字段（资产级闭包，类比 `truth_files` 之于文件闭包）；CI 门禁校验：内容引用 ⊆ refs、目标存在、kind 匹配；断链检查与波及分析消费它。
4. **pin 策略**：默认浮动（跟最新）+ 显式 pin；浮动引用在 UI 标「落后 N 版」。
5. **per-kind 内容 schema**：zod 校验包装文件形状（必填槽位存在）与引用合法性（ref 存在、kind 匹配、pin 有效），进 CI。
6. **物化解析**：写通道/物化按 pin（或最新）resolve ref 取内容；解析器单一实现（TS），门禁消费其 JSON 输出，不写第二份解析器。

## 备选方案与否决理由

- **只做文件级共享**：类 2/3 资产底层非文件，表达不了 agent↔skill。
- **独立引用对象/引用表**：与 ADR-0002 否决共享库对象同理——引用声明在消费方，不再造第三套要同步的东西。
- **默认 pin**：上游每次更新需手工追版，成本高；显式 pin 留给需要锁版本的引用。

## 后果与代价

- **收益**：资产使用关系可追踪（版本、断链、波及）；引用正交于三分类；复用 relations 底座无重复实现。
- **代价与约束**：refs 闭包随内容引用维护（门禁兜底）；overrides 增加物化解析复杂度；落后提示依赖采集周期。
