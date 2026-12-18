# 机器 profile（跨机器口子，架构现状）

> **源码边界**：`console/console.config.yaml`（机器本地配置解析点）、`packages/migrate/`（机器 profile 为输入）
> **关联决策**：[ADR-0002](../adr/0002-asset-model-v2-files-and-compositions.md)（资产侧约束的模型前提）
> **核对基准**：2026-12-18。机器 profile 文件本身**未实现**——本页只立结构位置与现行配置分层。

## 1. 原则

```mermaid
flowchart LR
  manifest["资产 manifest.yaml<br/>scope.machines / 逻辑引用"] --> resolve["单一解析点<br/>console.config.yaml（ctx.paths）"]
  profile["机器 profile 文件<br/>（未实现，只留口子）"] -.-> resolve
  resolve --> consumers["采集器 / migrate / 安装器"]
```

读图：本机路径只出现在机器本地配置层；资产与平台契约一律写逻辑引用，由解析点落地。

1. **资产库是单一真源，机器之间不要求同步**：每台机器各自检出 dev-forge 与 dev-forge-assets（或共享真源库的另一份载体），框架不假设机器之间有网络同步。
2. **资产 manifest / 平台契约不写本机绝对路径**：使用逻辑引用（`<assetRoot>`、`<devforge>` 等），由机器 profile 解析。
3. **每台机器一套配法**（profile）：本机有哪些检出、启哪些平台适配器/采集器、跑哪些服务，全部在 profile 里声明；同一份资产在不同机器上可以投影不同子集。

## 2. 现有配置分层（`console/console.config.yaml`）

| 键 | 语义 |
|---|---|
| `home`、`devforge` | 本机仓库位置 |
| `assetRoot` | 资产库检出根（缺省 = `devforge`，未拆库兼容态；已拆库时指向 `assets/`） |
| `machineProfile` | 机器 profile 名（缺省 = 本机默认；profile 文件未实现） |
| `hooksEngineDir` | 钩子引擎机制目录（缺省 = `<devforge>/packages/engine`） |
| `workspaces` | Workspace 注册表（产品域声明：projects（git 为仓库身份）+ residents + services） |
| `multica`、`reports` | multica CLI 调用参数与报告落点 |

规划中的 profile 文件形态（**未实现**，仅示意）：`~/.config/dev-forge/machines/<hostname>.yaml`，声明 `machine / roots{devforge,assetRoot,home} / platforms / collectors / services`。

## 3. 资产侧约束

- 资产 `manifest.yaml` 的 `scope.machines`（可选）声明资产只在哪些机器投影；不写 = 不限。
- 迁移计划（`packages/migrate`）以「机器 profile × 平台适配器能力」为输入，不读本机硬编码路径。
- 跨机器部署/同步能力（可选方向）：后续可加远程适配器（SSH 之类），框架核心不依赖机器间实时同步。

## 4. 现役机器：171（Jerry-Desktop，Windows + WSL2 Ubuntu）CI runner

Popkit-Games org Actions 配额耗尽后，assets 与 KOL 两仓的 CI 落到 171 的 self-hosted runner（2026-12-17 起现役）。

### 现役拓扑

- `assets-wsl-171`（dev-forge-assets）/ `kol-wsl-171`（KingOfLikes-Godot）：**Linux runner 装在 171 的 WSL2 Ubuntu**（`~/actions-runner{,-kol}`，systemd 服务 + `WSLRunnerBoot` 计划任务开机拉起 WSL）。两个仓库的 workflow `runs-on: [self-hosted, linux, x64]`。
- Windows 原生 runner（D:\actions-runner*）已按 Owner 指示全部清除（服务注销、目录与压缩包删除）。

### 已知坑与解法（复现备忘，实测 2026-12-17）

| 坑 | 解法 |
|---|---|
| WSL distro 空闲回收打断 runner | `.wslconfig` `[general] instanceIdleTimeout`（distro 级；`[wsl2] vmIdleTimeout` 是 VM 级，改它没用）设 `-1` 禁用自动关机；开机由 `WSLRunnerBoot` 计划任务（Jerry 身份，`wsl -d Ubuntu --exec true`）拉起 WSL |
| SYSTEM 账户探活不了 per-user distro | 计划任务必须以 Jerry 身份跑 |
| runner broker session 僵尸（GitHub 显示 online 但 job 永远 queued） | `config.sh remove` 后重新 `config.sh` 注册（重启服务无效） |
| Windows 原生 Git Bash 跑不了资产测试套件（/tmp 路径跨不过 node/python 边界、python3 是 Store stub） | 资产测试必须在 Linux 环境 |
| workflow 标签匹配 | `runs-on: [self-hosted, Linux, X64]`（GitHub 规范化大写首字母，匹配不区分大小写） |

- PR 保护：classic protection required contexts 随 workflow job 名走（`assets-ci`/`ruff`）；org ruleset（id 29778421）已加 RepositoryRole(5) `bypass_mode: always`。
- 「跑完就睡」唤醒器：Owner 2026-12-18 裁决暂缓（171 关机期间不决）；当前 runner 常驻（`instanceIdleTimeout=-1`）。

### 本机 105（WSL2 Ubuntu）现役服务（2026-12-16 实测）

| 单元 | 级别 |
|---|---|
| `forge-console.service` | user |
| `forge-console-dev.service` | user（HMR 开发模式，:5173） |
| `grepai-watch-seed.service` | user |
| `multica-telegram-notifier.service` | user |
| `toolchain-start-all.service` | system |

```bash
# 服务活性复核
systemctl --user is-active forge-console forge-console-dev grepai-watch-seed multica-telegram-notifier
systemctl is-active toolchain-start-all
```

## 5. 已知限制

- 机器 profile 文件未实现：多机器声明仍散在 `console.config.yaml`（单机）与各资产 `scope.machines`。
- dev-forge 本仓 CI 在 GitHub 托管 runner（`ci.yml`，ubuntu-latest），不经 171（见 [engineering/ci.md](../engineering/ci.md)）。
