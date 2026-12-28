# ADR-0006：资产页四切片——版本树 / 平台 / 注册表 / 文件 收进同一页 + 对账归注册表切片

- **状态**：Accepted（Owner 2026-12-18 裁决；文件切片的分组/过滤口径被 ADR-0011 收编——按文件坐标去重，已声明/未声明两过滤）
- **日期**：2026-12-18
- **关联**：现状见 [architecture/console.md](../architecture/console.md) §2；运行手册见 `console/README.md`；实现 `console/apps/web/src/pages/{Assets,Files,VersionTree,Platforms,Registry}.tsx`

## 背景

前端版本树、平台、注册表三页是同一批资产的三种切片（按版本 / 按平台 / 按归属），导航并列造成重复感；平台对账（store-drift/content-drift）原在注册表标签，与版本树内容对比语义重叠。2026-12-18 Owner 指出：这三个都是同一批资产的视图，应集中一页用标签切换。

## 决策

1. **`/assets` 单页四切片**（`?tab=` 落 URL）：`versions` 版本树（组合资产：registry entry，左右布局左列表按 kind 分组）、`platforms` 平台（契约 + 各平台资产 + 未归类）、`registry` 注册表（归属/注册管理/自建清单 + **平台对账区**）、`files` 文件（**所有扫描器扫出来的文件并集**，底层文件层，按采集器分组，自建已声明/未声明/外部过滤）。旧路由 `/versions` `/platforms` `/registry` 重定向到对应标签。
2. **对账回到注册表切片**：平台对账区（非组合资产的差异视图）挂注册表标签底部；版本树只显示组合资产版本（tree.drift + members）。组合资产版本差异归树，非组合靠对账（指纹）看差异 — 边界干净。
3. **版本树只认组合**：`listVersioningAssets` = registry entries only（非组合 404）；对账条目不再锚定进版本树（`anchored` 字段移除）；删 `custom:projection-*` 投影观测资产（不是组合、无消费者）。
4. **文件切片**：`/assets?tab=files` = 所有扫描器产出并集（分组/过滤/搜索），**不是资产**（资产 = 人工注册组合）。

## 备选方案与否决理由

- **保留三页并列**：重复视图，用户混淆（Owner 裁决合并）。
- **对账漂移锚定到版本树指针**（前一轮实现）：与 Asset Model 冲突——非组合资产不在版本树页。
- **把 files 塞进注册表/平台页**：文件是独立维度（扫描产物），单列标签更清楚。

## 后果与代价

- **收益**：一个页面看全部资产切片；对账和版本树边界清晰；底层文件有独立入口。
- **代价与约束**：`ReconcilePanel` 挂载移回 Registry 切片；e2e 路由更新；旧链接重定向。
