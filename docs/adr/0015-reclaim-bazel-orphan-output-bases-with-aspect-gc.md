# ADR-0015：Bazel 孤儿输出目录回收改采 Aspect CLI 的 `aspect gc`（严格孤儿策略），不自写脚本

- **状态**：Accepted（Owner 裁决 2027-01-01）
- **日期**：2027-01-01
- **关联**：SEE-1843（Multica issue），源头事故见 SEE-1838；PR：Popkit-Games/dev-forge-assets#24、tadki/dev-forge#163；操作手册见 [dev-forge-assets/docs/bazel-orphan-gc.md](https://github.com/Popkit-Games/dev-forge-assets/blob/main/docs/bazel-orphan-gc.md)

## 背景

- **输出目录只增不减**。Bazel 按工作区路径的 md5 为每个跑过它的工作区建一个输出目录。工作区目录删掉后，输出目录一直留着，Bazel 里没有任何东西回收它（`aspect gc --help`，v2026.52.3：nothing in Bazel collects it）。
- **一个目录很大**。跑过 gqt 全量测试的工作区约 180 万个 inode，其中约 96% 是测试目标的 runfiles 符号链接树。
- **来源不断**。Multica 每个任务的工作区（任务结束即删），以及各 agent 在 `/tmp` 的导出树与隔离副本，都会留下孤儿。
- **事故**。2027-01-01 当天 28 个工作区各跑了一遍全量测试，根分区（约 6710 万个 inode）的空闲 inode 在 18:35 降到 0，SEE-1838 的一条基线因此作废约 1 小时。当天 19:50 盘点，57 个输出目录里 39 个是孤儿。
- **手写名单出过事**。同日 19:18，一次手写 76 个目标的 `rm -rf` 把 9 个在用的输出目录也包了进去，被终止前已经删掉 1 个。

以上数据来自 SEE-1843 的只读调查记录，时间均为北京时间。

## 决策

Owner 裁决（2027-01-01，SEE-1843 评论 `01a2d12d`、`01a2d138`）：有现成的就用现成的，不自写回收脚本；安装与配置按官方文档来。

1. **工具**：Aspect CLI 的 `aspect gc`。本机 v2026.52.3，用官方安装脚本安装，与 Bazel 8.9.0 并存。
2. **严格孤儿策略**。回收命令固定为 `aspect gc --force --output json --base-max-idle-days 0 --download-cache-max-idle-days 0`，只回收「工作区已不存在、且闲置满 1 小时」的输出目录。`--base-max-idle-days 0` 关掉「工作区还在但 30 天没用也回收」的默认规则，`--download-cache-max-idle-days 0` 让它不碰下载缓存，宽限保持官方默认的 1 小时。永不按哈希点名目录，不带 `--all`。
3. **调度**。本仓不写 crontab、不改 systemd unit，所以没有采用官方文档的 nightly cron，而是由 `services/toolchain-start.sh` 每次激活时幂等拉起一个循环（资产仓 `scripts/bazel_orphan_gc_loop.py`），默认每小时一轮。循环在调用 `aspect gc` 之前先确认 `/mnt/d` 是真实挂载点，否则整轮跳过。

## 备选方案与否决理由

- **自写四判据脚本**（原计划）：判据和测试都要自己养；Owner 裁决有现成的用现成的。
- **Bazel 原生办法**：自动回收只覆盖 install base、磁盘缓存和仓库缓存，不覆盖输出目录；`bazel clean --expunge` 必须进到工作区里才能跑，而孤儿的工作区已经没了；`--max_idle_secs` 只让服务进程退出，不删目录；`--delete_output_base_on_shutdown` 在 8.9.0 里没有，也不分孤儿与在用。
- **`aspect gc` 的默认参数**：会连「工作区还在、只是 30 天没跑」的目录一起回收，超出「只回收孤儿」的范围。
- **调小宽限**（`--orphan-grace-hours 0`）：刚删又在同一路径重建的工作区会丢掉构建结果。
- **按哈希点名或手写名单**：点名即删，不看任何状态，正是 19:18 事故的形态。

## 后果与代价

- **收益**：根因有了自动回收，不用自己维护一套判据。2027-01-01 20:58–21:41 用同一条命令一次性回收 40 个孤儿，根分区 inode 占用从 88% 降到 65%（SEE-1843 评论 `01a2d189-0baf`）。
- **代价与约束**：
  - 宿主多了一个外部工具依赖（Aspect CLI），要安装并跟进升级。
  - 判断孤儿的依据是「工作区路径还在不在」，盘没挂时盘上的工作区会被当成不存在。定时循环有挂载前置检查，手动跑没有。
  - 目录里没有工作区信息的输出目录（`undetermined`）不会被自动回收。2027-01-01 清理后本机留下 2 个，合计 145 个 inode；Owner 2027-01-02 裁定：确认没用就直接删。
  - 单次 `aspect gc` 可能耗时数十分钟，中途打断会留下 `.gc-trash-*` 残体。
  - 生产检出的更新与循环的激活都要 Owner 授权，合入 `main` 不等于生效。
