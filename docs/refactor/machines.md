# 跨机器口子（机器 profile）

> 本次**只留结构位置**，不实现多机器同步或跨机管理；当务之急是把 Claude Code 与 multica 两个平台适配好。

## 原则

1. **资产库是单一真源，机器之间不要求同步**：每台机器各自检出 `dev-forge` 与 `dev-forge-assets`（或共享真源库的另一份载体），框架不假设机器之间有网络同步。
2. **资产 manifest / 平台契约不写本机绝对路径**：使用逻辑引用（`<assetRoot>`、`<devforge>`、`<project:kol>` 等），由机器 profile 解析。
3. **每台机器一套配法**（profile）：本机有哪些检出、启哪些平台适配器/采集器、跑哪些服务，全部在 profile 里声明；同一份资产在不同机器上可以投影不同子集。

## 现有配置分层（Phase 0 起）

- `console/console.config.yaml`（**机器本地配置**）：
  - `home`、`devforge`：本机仓库位置（沿用）。
  - `assetRoot`（新增，可选，默认 `devforge`）：资产库检出位置；Phase 1 起采集器经统一的 `ctx.paths.assetRoot` 取根。
  - `machineProfile`（新增，可选）：将来指向机器 profile 文件（`~/.config/dev-forge/machines/<hostname>.yaml` 或仓内 `machines/`）；当前缺省 = 本机。
  - `hooksEngineDir`（新增，可选）：钩子引擎机制目录（默认 `devforge/claude-hooks`）。
- 未来 profile 文件示意（未实现）：

```yaml
# ~/.config/dev-forge/machines/wsl-105.yaml
machine: wsl-105
roots:
  devforge: /home/jerry/tools/dev-forge
  assetRoot: /home/jerry/tools/dev-forge/assets
  home: /home/jerry
platforms: [claude-code, multica]
collectors: [claude-global, claude-projects, multica, devforge-hooks, ...]
services: [forge-console, toolchain-start-all, grepai-watch-seed]
```

## 资产侧约束

- `manifest.yaml` 的 `scope.machines`（可选）声明资产只在哪些机器投影；不写 = 不限。
- 迁移计划（`packages/migrate`）以「机器 profile × 平台适配器能力」为输入，不读本机硬编码路径。
- 跨机器部署/同步能力（可选方向）：后续可加远程适配器（SSH 之类），但框架核心不依赖机器间实时同步。

## 171（Jerry-Desktop，Windows + WSL2 Ubuntu）CI runner 记录（2026-12-17）

Popkit-Games org Actions 配额耗尽后，CI 落到 171 的 self-hosted runner。

### 现役拓扑

- `assets-wsl-171`（dev-forge-assets）/ `kol-wsl-171`（KingOfLikes-Godot）：**Linux runner 装在 171 的 WSL2 Ubuntu**（`~/actions-runner{,-kol}`，systemd 服务 + `WSLRunnerBoot` 计划任务开机拉起 WSL）。两个仓库的 workflow `runs-on: [self-hosted, linux, x64]`。
- Windows 原生 runner（D:\actions-runner*）已按 Owner 指示全部清除（服务注销、D 盘目录/zip/tar.gz 删除）。

### 171 WSL runner 的坑与解法（复现步骤备忘）

1. **WSL distro 空闲回收**：`[general] instanceIdleTimeout`（.wslconfig，默认 **15s**）控制 distro 级回收；`[wsl2] vmIdleTimeout` 是整个 VM 的，改它没用。已设 `-1`（禁用自动关机）→ runner 常驻在线。机器重启后靠 `WSLRunnerBoot` 计划任务（Jerry 身份，`wsl -d Ubuntu --exec true`）拉起 WSL，systemd 自动启动 runner 服务。
2. **SYSTEM 账户访问不了 Jerry 的 distro**（per-user 注册），SYSTEM 上下文的 wsl.exe 探活无效；计划任务必须以 Jerry 身份跑。
3. **WSL 频繁回收会把 runner 的 broker session 打成僵尸**：GitHub 侧显示 online 但任务永不分发（重启服务无效，唯一解法是 `config.sh remove` + 重新 `config.sh` 注册）。若再遇到「online 但 job 永远 queued」，直接重注册。
4. Windows 原生 Git Bash 跑不了 assets 测试套件（/tmp 路径穿不过 node/python 边界、python3 是 Store stub、python3 -m pytest 无 python3）——**资产测试必须在 Linux 环境**，Windows runner 21/56 失败是环境差异，不是代码问题。
5. assets CI workflow：`runs-on: [self-hosted, Linux, X64]`（GitHub 会把注册标签规范化为大写首字母，匹配不区分大小写）。
6. PR 保护：classic protection required contexts 随 workflow job 名走（`assets-ci`/`ruff`）；org ruleset（id 29778421）已加 RepositoryRole(5) `bypass_mode: always`（admin merge 用）。

### 跑完就睡（可选后续）

「跑完就睡、来任务自动醒」需要 Windows 侧常驻唤醒器（workflow_job queued 事件 → `wsl -d Ubuntu` � machines.md 唤醒）。当前选择是 runner 帓驻（instanceIdleTimeout=-1），如需节能模式再实现唤醒器。
