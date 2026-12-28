# ADR-0007：版本树只给组合资产 + 文件层漂移归对账（Asset Model 收敛）

- **状态**：Accepted（Owner 2026-12-18 裁决）
- **日期**：2026-12-18
- **关联**：决策背景见 [ADR-0002](0002-asset-model-v2-files-and-compositions.md)；现行条文见 [module-boundaries.md §0](../architecture/module-boundaries.md)；契约见 [contracts/versioning.md](../contracts/versioning.md)；实现 `console/packages/server/src/versioning-action.ts`

## 背景

实现里出现「同一文件两个资产 id、两个机制各建一条树」：`adapter:hindsight-mcp-remote`（registry 组合，有成员）与 `adapter:hindsight-mcp-remote.py`（`devforge-adapters` 用文件名输出，且 `devforge-shadow` 按采集资产 id 给 72 个 first-party claude-code 落点建了 106 棵文件树）。同时 `owned.yaml` 的 `kind: custom` 覆盖把采集 id 改写成 `custom:upgrade-multica-selfhost.sh` 与组合 key `adapter:...` 脱节 → 对账报 `ledger-orphan`。Owner 明确：**文件是文件、资产是资产**（资产 = 人工注册的组合 = 闭包文件清单 + 每文件指纹）；采集器不能决定资产怎么组合；声明只有一层（对文件）。

## 决策

1. **版本树只认 registry 组合**：`listVersioningAssets` 仅返回 `forge-registry.json` 的 entries；`versioningAssetOverview` 非组合返回 null（404）。成员 = truth_files 闭包 + 每成员在各 rev 的指纹（truthSha/指针 sha）。
2. **文件不建版本树**：`devforge-shadow` 改为平台落点观测（只算 sha256/诊断，不 `AssetTree.open`/`captureShadow`）；`devforge-projections` 只发 diagnostics 不产 `custom:projection-*` 观测资产。线上 72 棵非组合文件树删除（仅保留 11 棵组合树）。
3. **对账 = 非组合资产文件层差异**（store-drift/content-drift + 声明覆盖 + 名册）——不在版本树锚定；版本树 = 组合资产版本视图。
4. **id 一致**：`owned.yaml` 的 `devforge-multica-selfhost` 去掉 `kind: custom` 覆盖（保留 match+sha256+platforms），id 保持 `adapter:...` 与组合 key 一致；清掉旧 `custom:upgrade-multica-selfhost.sh` 孤儿名册记录。
5. **声明只盖文件**：未声明扫描产物（如第三方 Claude skills）不进 assets 仓、不是资产；底层文件有统一「文件」切片视图（`/assets?tab=files`）。

## 备选方案与否决理由

- **保留文件级树（shadow 影子链）**：与 Asset Model「文件不需要自己的树」冲突；一文件两 id 两树造成重复；已否决。
- **文件树加 `file:` 命名空间隔离**：仍违背「树只给组合」；且没有消费方。
- **两个 id 并存（registry+collector 双列）**：用户明确要求「只有一个」。

## 后果与代价

- **收益**：版本树列表从 117 → 11 个组合；同一文件只有组合一个名字；对账/版本树边界干净；store 无孤儿。
- **代价与约束**：类 1 平台落点文件的历史（删 shadow 树后）当前只剩内容级指纹（对账），版本链待 segments 阶段「包装文件进 assets 仓」补齐；`devforge-shadow` 降为观测，不再有 capture 提交。
