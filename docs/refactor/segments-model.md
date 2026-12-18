# 非文件资产纳入版本树：文件是唯一底层，非文件对象「包装成文件」

> Owner 2026-12-18 的纠正：first-party store JSON **不能**当作单独一套载体。底层文件本来就是**文件**——
> 文件里可能是脚本，也可能是 JSON 记录；一套资产也可以"文件 + 记录"混合。现在要增加的是**底层文件的类型**：
> 把那些没法脚本化、不是文件形式存在的东西（平台设置里的文本/配置）**包装成文件**，走同一套 assets 仓 + 版本树。
> 原则不变：**所有资产都纳入统一资产管理体系，并与资产的所有使用面适配**。

## 0. 纠正上一版

模块边界与 owns 的核查基准见 [module-contracts.md](./module-contracts.md)。

上一版把"真源"分成两套载体（assets 仓文件 / store JSON 记录），**这是错的**：
- 现在 store 记录的 `asset.payload.content/instructions` 字段承载着内容型资产的真源内容，它其实是"底层文件"的一个特例——只是恰好躺在 store JSON 里；
- 正确的模型只有**一个底层**：`assets/` 仓里的文件（脚本、JSON、Markdown、YAML…），资产 = 文件组合 + 声明；
- store JSON 是**过渡/缓存形态**，不是另一套载体——它的内容要"文件化"进 assets 仓。

## 1. 盘点：非文件对象的全量（按"它在生产里是什么形态"分）

| 生产形态 | 代表资产（线上数） | 真源现状 | 文件化 |
|---|---|---|---|
| **平台设置文本** | agent instructions（8） | store payload.instructions | ✅ 一文本=一文件 `agent.md`（指令文本 + 配置 JSON 可混合） |
| **平台设置结构化字段** | autopilot-registration（10）、mcp-endpoint（8）、env、hook-registration（11） | store payload 字段 + contentView | ✅ 序列化为 `*.json`（规范化 JSON，键排序、剔除 volatile） |
| **跨平台副本** | skill（35 + multica 副本） | store content + files[] | ✅ SKILL.md 本来就是文件；multica 侧是平台对象文本 |
| **指令文档** | instruction（5 自建） | store content | ✅ 本来就落盘 CLAUDE.md 文件 |
| 文件型（对照） | autopilot-script、hook-script、adapter、toolchain | assets 仓文件（truth_files） | 已在版本树 |

**共同点**：生产形态不是文件，但**内容可以无损序列化为文件**。
`instructions` → `agent.md`；配置字段 → 规范化 `*.json`。这就是"把外部一类没办法脚本化的东西包装成文件"。

## 2. 模型：文件即底层（Foundation）

```
assets 仓（唯一真源底层，git 历史）
  assets/autopilots/version_check.py                ← 脚本文件
  assets/autopilots/configs/kol.json                ← JSON 记录（混合组合，现例）
  assets/agents/fronti/agent.md                     ← 平台设置文本包装成文件
  assets/autopilots/regions/<id>/registration.json  ← 平台对象包装成文件
        │ 组合（forge-registry.json：truth_files 文件清单）
        ▼ 每个资产一棵版本树：truth / projection/<platform>
  适配器（platforms.d read/write 通道，按 kind × platform 声明）
        投影 = 把文件「还原」成生产形态：
          agent.md → multica agent update <id> --instructions
          registration.json → multica autopilot 写通道
        采集 = 把生产形态「序列化」回同构文件：
          multica agent list → instructions 文本 → agent.md
        ▼
  漂移 = 同一棵树的 git diff（truth vs projection/<platform>）
```

### 2.1 文件形态由 kind 声明（不按平台）

```ts
// core/store-content.ts（与 contentFieldOf / contentView 同处归档）
export interface KindFileShape {
  files: Array<{
    treePath: string;                    // 例：agent.md / agent.json
    from: 'content' | 'instructions' | 'contentView' | `payload.${string}`;
    serialize: 'md' | 'json' | 'text';   // 文件语法（json = contentView 规范化）
  }>;
}
export function kindFileShape(kind: string): KindFileShape | null;  // null = 纯文件 kind（照旧）
```

| kind | 包装成的文件 | 内容源 | 文件语法 |
|---|---|---|---|
| agent | `agent.md`（+ 可选 `agent.json` 放 model/skills/mcp 引用等） | instructions（+ contentView） | md（+ json） |
| skill | `SKILL.md` + `files/<name>`（已登记附带文件） | content + files[] | 实文件 |
| instruction | `<basename>.md` | content | md |
| autopilot-registration | `registration.json` | contentView | json |
| mcp-endpoint | `endpoint.json` | contentView | json |
| env / hook-registration | `settings.json` | contentView | json |
| 文件型 kind | null（不动） | — | — |

- **文件语法**（md/json/text）回答"怎么把内容变成文件"；**通道**（怎么放到生产）回答"怎么还原"——两件事分开。
- `serialize: json` 的规范化必须与 `contentFingerprint` 的 `canon()` 同源：**指纹漂移 ⇔ 文件 diff 非空**（锁步单测）。
- 混合组合天然支持：一个资产的 `truth_files` 既有 `.py` 又有 `.json`——同一套组合/树/锚点，无新类型（现例：`toolchain:daily_check` 只有 1 文件；`autopilot:architecture_sweep` 混着 sh/py/json）。

### 2.2 现有框架（S 框架）承接：`truth_files` 本来就是"文件清单"

- 组合解析（`composition.ts`）只看 `truth_files` 列表 → peel 出 treePath → 读文件；**从不关心文件里是脚本还是 JSON**。
- 版本树（@forge/versioning）成员是 `{treePath, content}` 内容寻址；**零改动**。
- registry / 对账锚点 / 用量索引（fileUsageIndex）无需按"载体"分叉——载体只有一个：文件。

### 2.3 与 first-party store 的关系：降级为"采集缓存 + 指纹快筛"，不再是真源

- store 记录保留为**采集缓存 + 快筛输入**（create-only 语义不变），但**不是**版本树/漂移的真源；
- 真源 = assets 仓里的包装文件（git 历史即资产历史）；新资产入库路径：扫描发现 → 包装成文件 → commit 进 assets 仓 → 进组合/树；
- store-drift 的语义被树漂移取代：store 记录更新 = 文件被 adopt 后的同步产物，不再单独作为漂移源；
- 迁移：现有 store 记录的 `content/instructions` → 一次性导出为包装文件写入 assets 仓 + 补 registry 条目（Phase A，幂等脚本）。

## 3. 生产侧对接：适配器读/写通道（已经是"文件 ↔ 对象"的桥）

适配器按 **kind × platform** 声明（platforms.d，已有机制）：

```yaml
# console/platforms.d/multica.yaml（示意）
kinds:
  agent:
    read:  { how: cli, cmd: [multica, agent, list] }    # 生产 → 序列化为 agent.md
    write: { type: command, cmd: [multica, agent, update, '{platformId}', --instructions] }  # 文件 → 生产
  autopilot-registration:
    read:  { cmd: [multica, autopilot, list] }
    write: ← 现为 none，需补（multica autopilot 写通道）
  mcp-endpoint:
    read: agent list mcp_config 展开（脱敏）              # 脱敏语义进文件 → diff = 脱敏视图
    write: ← 现为 none，需补
```

- 同一份包装文件，投影到不同平台用各自通道还原：`agent.md` 在 multica 走 `agent update`，在 claude-code 走 file-write（workdir CLAUDE.md）。
- tree 分支按平台（projection/<platform>）记录各平台的还原/采集结果——与现有投影语义完全一致。

## 4. 版本树与扫描

- **文件形态锚定 kind；平台只回答怎么读怎么写**（通道）。
- 扫描器 = 采集器 + 适配器 read 通道 → 按 kindFileShape 序列化回同构文件 → capture 进 `projection/<platform>`（指纹门控，避免提交噪音）；
- 漂移 = `git diff(truth, projection/<platform>)` → 版本树指针区呈现（上一轮已做漂移锚定，规则不变）；
- 扫描器不需要"再做平台适配"：read 通道就是它的平台适配；新增的只是「读结果 → 包装文件」的规范化（同一个 kind 映射，保证 diff 可比）。

## 5. 使用面适配（宗旨：所有使用面）

| 使用面 | 统一后 |
|---|---|
| assets 仓 / 版本树 API | 全部资产（包装文件也在仓里/树里，同一套 API） |
| 平台物化（投影） | file-write / command 通道（补全现为 none 的 kind） |
| 对账漂移 | 树 diff（统一到版本树指针区；store-drift 条目退役） |
| 控制台 | 注册表/平台/版本树三切片不变，数据源统一到树 |
| forge CLI/HTTP 信封 | content + fingerprint 形状不变（content = 包装文件内容投影；`forge get ref@hash` 读树历史） |
| 迁移引擎 migrate | 读真源包装文件（原读 store content），判定逻辑不变 |

## 6. 分阶段落地

| 阶段 | 内容 | 验收 |
|---|---|---|
| A · 文件化 | `kindFileShape` 映射 + `canon` 同源锁步单测；store 内容导出为包装文件入 assets 仓 + 补 registry 条目（幂等脚本） | 单测 + 导出幂等 |
| B · 适配器补全 | platforms.d 补 autopilot-registration / mcp-endpoint / env 等的 write 通道；执行器支持对应步骤 | 逐通道 e2e |
| C · 采集接线 | 采集器把平台读结果按 kindFileShape 序列化 → capture（指纹门控）；复用 multica agent list / autopilot list / skill get | 采集单测 + agent:fronti 建树 |
| D · 服务端/UI | versioning 操作接适配器通道（adopt/重投同执行器）；版本树页显示包装文件成员（md/json 徽标）；对账通用区收口 | server 单测 + e2e |
| E · store 淡出 | store 降级为缓存/快筛；store-drift 条目退役（树漂移取代）；文档更新 | e2e 全绿 |

## 7. 边界与风险

- **截断采集**（multica instructions >60k → `…(截断)`）：截断内容**禁止** capture/入仓（防截断版本进真源历史）。
- **脱敏字段**（mcp-endpoint mcp_config）：包装文件即脱敏视图 → diff 语义 = "脱敏视图一致"，UI/诊断注明。
- **多平台部署实例**（platformIdFrom=deployment）：树按平台建分支；同平台多实例取多数派一致 capture + 实例差异列诊断。
- **第三方资产**：无真源文件 → 不建树（版本树只管自建）。
- **文件格式演进**：包装文件格式是 kind 契约的一部分（改格式 = kindFileShape 版本变更 + 迁移说明）；文件内不带运行时 volatile 字段（contentView 规范口径）。

## 8. 已核实事实（防设计空转）

- `composition.ts` 组合解析只认 `truth_files` 文件清单（peel/用量/缺失），**不关心文件内容类型** → "脚本+JSON 混合"天然可用（现例 `autopilot:architecture_sweep` 混 sh/py/json）。
- `AssetTree` 成员 `{treePath, content}` 内容寻址 → 树层零改动。
- `contentFingerprint` / `contentView` / `contentFieldOf` 已按 kind 分派 → 文件形态映射的同一处归档。
- multica 采集器已有平台文本采样先例（`custom:multica-materialized-instructions` samples.body）。
- reconcile 执行器（file-write/command/store-write）带备份/dry-run/审计，重投/采纳直接复用。
- 现状：线上 82 棵树；41 条 store-drift 全部消费 store 内容型资产（本设计将其改为包装文件真源）。
