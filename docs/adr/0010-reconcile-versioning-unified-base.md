# ADR-0010：对账与版本管理统一基座——Git 为核心，杜绝重复对比/重复写入

- **状态**：Accepted（Owner 2026-12-18 裁决）
- **日期**：2026-12-18
- **关联**：现行条文见 [module-boundaries.md](../architecture/module-boundaries.md) §1、§4（重复地图+核查清单）；[ADR-0005](0005-adapter-per-platform-read-write.md)、[ADR-0007](0007-version-tree-registry-only.md)

## 背景

对账模块（scan/reconcile.ts）与版本树都在回答「同一资产的副本哪里不一致」：store-drift = 库副本 vs 采集；content-drift = 平台 vs workdir；树 = truth vs projection 分支。同一事实被两套机制各判一遍（relatedKeys 互链）。Owner：「对账模块历史上是为了看清以投影为增源还是真源投射过去…你再看一看，找重复，用一个统一基座」。

## 决策

1. **统一基座 = 版本树（AssetTree）**：同一资产任意两副本的「一致？差在哪？谁领先」只在树内（git diff / merge-base，任意分支对）；**对账只 owns 非内容段**：声明覆盖（missing/undeclared/uncovered）、名册完整性（ledger-*）、patch-drift（运营修复项，基线 vs 外部文件不进树）。
2. **数据流单一路径**（禁重复）：
   - 对比/合并/谁领先：只在树内（跨投影 projection/<a> vs projection/<b> 基座待补）；
   - 指纹：唯一用途 = capture 门控 + store 同步幂等（原来 4 处各自算 → 收敛）；
   - 写生产不写树：写 = adapter.planWrite → 共享原语（executors.ts）→ 生产 → 下轮扫描 capture 收编（同内容 no-op）；
   - 扫描器只读 + capture：不得自产对比结论（devforge-projections 的 sha256 指纹层已改源 tree.drift）。
3. **对账条目退役映射**：store-drift → truth vs projection/<p>；content-drift → 跨投影对；patch-drift/覆盖/名册保留。
4. **写面同基座**：写执行原语共享（4 份备份实现 → 1 个原语）；store 重写规范。
5. **核查清单**（module-boundaries §4，7 条）：新对比是否复用树、新写入是否走原语、写生产是否未直接写树、扫描器是否只读+capture、kindFileShape 是否声明、声明是否在扫描之后、是否引入注册钩子（应无）。

## 备选方案与否决理由

- **维持两套对比（指纹对账 + 树）**：同一事实两判，重复（Owner 多次要求去重）。
- **合并为一个大模块（版本管理吸收对账）**：声明覆盖/名册对账不属版本树，保留独立。

## 后果与代价

- **收益**：重复机制收敛到共同基座；写面去重（4 份备份/3 套执行器 → 共享原语）；边界可审计（核查清单）。
- **代价与约束**：对账内容对比条目待 segments 阶段退役（当前仍并存）；跨投影对比待补。
