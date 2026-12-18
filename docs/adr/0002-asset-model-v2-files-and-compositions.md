# ADR-0002：资产模型 v2——文件库 + 组合壳，文件不建版本树

- **状态**：Accepted（Owner 2026-12-18 定案与纠正）
- **日期**：2026-12-18
- **关联**：现行条文见 [module-boundaries.md §0](../architecture/module-boundaries.md)；接口见 [contracts/forge-cli.md](../contracts/forge-cli.md)、[contracts/versioning.md](../contracts/versioning.md)

## 背景

2026-12-18 之前草案把「真源」分两套载体：assets 仓文件（文件型资产）与 first-party store JSON 记录（内容型资产，`payload.content/instructions` 承载 platform 对象真源）。Owner 2026-12-18 纠正：这是错的——底层文件本来就是文件，store JSON 里装的内容只是「底层文件」的一个特例。

同日的实证约束：

- 线上 82 棵版本树；41 条 store-drift 全部消费 store 内容型资产（内容型资产的漂移解决路径依赖第二套载体）。
- 闭包断裂事故：`autopilot:version_check` 的成员清单只声明 1 个文件，import 的 `multica_helpers`/`kill_switch` 不在清单 → 投影里没有 → `forge run` 报 `ModuleNotFoundError`（真源目录里文件彼此相邻所以从未暴露）。
- 组合解析器 `composition.ts` 只认 `truth_files` 文件清单，不关心文件内容类型；`AssetTree` 成员 `{treePath, content}` 内容寻址——「脚本+JSON 混合」天然可用（`autopilot:architecture_sweep` 混 sh/py/json）。

## 决策

1. **两层身份**。文件内容身份（sha256 / git blob，assets 仓 git 历史即全部历史）与组合身份（版本树一个 commit，整棵 tree = 一组文件的钉选）。**文件不另建版本树**；对外只 pin 壳版本（`<ref>@<commit>`），不逐文件 pin。
2. **组合 = 人工注册的成员清单**。资产 = `forge-registry.json` 的手工 entry：`truth_files` 必须 ⊇ 脚本 import/source 图（闭包），由 `tests/test_forge_registry_closure.sh` 在 CI 守护（成员存在性 / 闭包覆盖率 / 孤儿 / registry 一致性）。单文件壳是集合大小 1 的特例。
3. **文件是唯一底层，非文件对象包装成文件**：平台设置文本/配置序列化为包装文件（`agent.md`、规范化 `*.json`）进资产库，走同一套组合/树/锚点。**文件语法由 kind 声明**（`kindFileShape`：`treePath`/`from`/`serialize`，md/json/text），平台只回答怎么读怎么写（适配器通道）；`serialize: json` 的规范化与 `contentFingerprint` 的 `canon()` 同源（锁步单测：指纹漂移 ⇔ 文件 diff 非空）。
4. **共享件无特例**：共享 = 同一文件被多条壳的成员清单声明；「被谁引用」由 `fileUsageIndex` 派生，不建共享库对象。一致性锚在文件库，写回库的唯一通道是 adopt；两个壳同时改共享件走三向合并，冲突 409。
5. **`truth` 分支 = 库基线（语义再定义，不改名）**：语义从「真源/master」改为该壳上次与文件库对齐的快照；对账口径 = 组合成员@库 vs 投影。分支名保留（漂移基线 / adopt merge-base / 重投锚点依赖它）。
6. **first-party store 降级为采集缓存 + 指纹快筛**：不再是版本树/漂移的真源；`store-drift` 的漂移语义被树漂移取代，store 记录更新 = 文件被 adopt 后的同步产物。

### 落地路径（分阶段）

| 阶段 | 内容 |
|---|---|
| A · 文件化 | `kindFileShape` 映射 + `canon` 同源锁步单测；store 内容导出为包装文件入资产库 + 补 registry 条目（幂等脚本） |
| B · 适配器补全 | `platforms.d` 补 autopilot-registration / mcp-endpoint / env 等 write 通道；执行器支持对应步骤 |
| C · 采集接线 | 采集器按 `kindFileShape` 序列化平台读结果 → capture（指纹门控）；复用 multica agent list / autopilot list / skill get |
| D · 服务端/UI | versioning 操作接适配器通道；版本树页显示包装文件成员；对账通用区收口 |
| E · store 淡出 | store 降级缓存/快筛；store-drift 条目退役（树漂移取代） |

## 备选方案与否决理由

- **双载体（assets 文件 + store JSON 各为真源）**：Owner 2026-12-18 纠正否决。两套载体意味着两套漂移语义、两套历史与两套写回路径。
- **每文件一棵版本树**：「主脚本 3.0 + helper 1.4 各从自己的树挑」这类拼搭没有组合为它负责，破坏闭包原子性；同时多存第 3 份 blob、多一条要对齐的指针、adopt 三处一致、给「用哪版」两个答案。文件历史 assets 仓已有，组合快照已随组合树钉住。
- **共享库对象**：共享只是「同一文件被多份清单引用」，派生 `fileUsageIndex` 即可，新对象徒增同步面。
- **`truth` 分支改名**：改名牵连漂移基线、adopt merge-base 与重投锚点，收益为零；只改语义定义。

## 后果与代价

- **收益**：一个底层、一套历史；资产版本只有组合一个答案；store-drift 类对账条目成批退役（`store-drift` → 树内漂移，`content-drift` → 跨投影对，`patch-drift`/覆盖类/名册类保留）。
- **代价**：包装文件的格式是 kind 契约的一部分（改格式 = `kindFileShape` 版本变更 + 迁移说明）；store 淡出前两套 id 空间并存。
- **风险与边界**：截断采集（如 instructions >60k 被截断）**禁止** capture/入仓（防截断版本进真源历史）；脱敏字段包装文件即脱敏视图，diff 语义 = 脱敏视图一致并在 UI/诊断注明；多平台部署实例取多数派一致 capture、实例差异列诊断；第三方资产无真源文件不建树（树只管自建）。
