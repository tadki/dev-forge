# ADR-0012：资产三分类——文件组合 / 平台对象包装 / 段级通道生效

- **状态**：Accepted（Owner 2026-12-28 定案）
- **日期**：2026-12-28
- **关联**：[ADR-0002](0002-asset-model-v2-files-and-compositions.md)、[ADR-0008](0008-segments-file-wrapping.md)、[ADR-0009](0009-three-dimension-model.md)、[ADR-0011](0011-provenance-retirement-declared-only.md)、[ADR-0013](0013-asset-references.md)、[ADR-0014](0014-platform-adaptation-framework.md)；现行条文见 [module-boundaries.md §0](../architecture/module-boundaries.md)

## 背景

资产模型 v2（ADR-0002/0008）只完整落地了类 1（文件组合）；平台对象（agent、autopilot-registration、mcp-endpoint 等）与共享宿主文件内的段（settings.json hooks 挂载）长期挂在对账/观测层，无统一归类。2026-12-28 Owner 复盘：按「真源承载 × 生效通道」切，资产分为三类且互斥穷尽；同日实测裁决边界：multica 工作区 MCP 池子 12 条、配置 write-only 不可读；per-agent 私有 endpoint（`agent.mcp_config`）与池子分配叠加、同名自有条目优先。

## 决策

1. **三分类（按真源承载 × 生效通道）**：
   - **类 1 · 文件组合资产**：真源 = assets 仓真文件，生效 = 文件投影（file-write / forge sync）。
   - **类 2 · 平台对象资产**：生产形态是平台对象字段，可无损序列化为包装文件（kindFileShape，ADR-0008 路线）；包装后真源/组合树/物化与类 1 同一底层。
   - **类 3 · 段级（通道生效）资产**：自建面 = 文件组合（清单+安装器），落点 = 多主人共享宿主文件内的段；宿主文件永不声明、永不进树；生效通道 = 安装器 verify/merge 单一实现（ADR-0011 决策 7/9）。
   - **判定规则**：真源=自有文件 → 类 1/2（按生产形态）；真源=共享文件中的段 → 类 3；非内容（秘密/运行态/观测/第三方未声明文件）→ 排除，不入资产体系。
2. **类 2 边界裁决**：instruction 按生产形态归类（CC 侧 CLAUDE.md 文件=类 1，multica 侧 agent instructions=类 2）；env 排除（只观测，永不入真源；未来若需自动物化走类 3 范式）；mcp-endpoint 脱敏视图包装、物化手工；**每包装资产一条 registry entry**。
3. **MCP 模型**：multica 工作区池子（`multica workspace mcp list`，仅 name/transport/id）只观测不可真源；per-agent 私有 endpoint 为独立类 2 资产（同名不同内容各自成资产），脱敏读、物化禁自动、平台改动走 adopt 回流；池子分配关系（server+enabled）归 agent 资产内容（`multica agent mcp list` 读、`agent mcp add/remove/enable/disable` 写）；Claude `.mcp.json` = claude 平台文件资产。
4. **同平台多通道**：通道按 `(kind × platform × scope)` 判别字段解析（仿 `platformBasisField` 先例）；multica 下 mcp-endpoint 真源通道只有 per-agent 一条。
5. **UI**：类 2 复用版本树（加 md/json 徽标+包装来源注记）；类 3 建通道面板（自建面树复用 + verify 状态 / 漂移条目 / 重跑安装器动作 / 落点观测链接）。

## 备选方案与否决理由

- **平台对象与段级合成一类「非文件资产」**：真源承载与生效通道都不同（包装文件进树 vs 共享宿主文件永不进树），合并会让树与通道语义浑浊。
- **段级资产包装成段文件 + 组合壳**：ADR-0011 决策 7 已否决（防复议）。
- **池子 endpoint 也建真源树**：配置 write-only 不可读，拿不到可比内容。
- **池子分配与 per-agent endpoint 合并为同一种资产**：读写通道不同，且同名跨 agent 内容可完全不同，须各自成资产。

## 后果与代价

- **收益**：三类 MECE 覆盖现网记录（266 条盘点见 ADR 讨论记录）；类 2/3 各有底座与门禁；MCP/per-agent 语义对齐平台实际。
- **代价与约束**：类 2 落地依赖 ADR-0008 阶段 A–E；类 3 多平台依赖适配框架（ADR-0014）；env 永不入库是硬边界。
